//! Cloudy ionization queries, absorption-line kinematics, radial profiles,
//! raycasting, ROI histograms, ray bundles, and Voigt spectrum synthesis handlers.

use crate::{routes_hosted::try_fetch_remote_hf_bytes, AppState, LoadedSnapshot};
use axum::{
    extract::{Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    absorbers::{spice_extract_ions_with_report, Absorber, SpiceConfig},
    diagnostics::{
        flag_compound_ray_anomalies_with_model, flag_sightline_anomalies_with_model,
        spice_non_finite_anomaly, AnomalyFlag, ProvenanceCapsule,
    },
    emissivity::{evaluate_all_emissivities_at_z_with_model, CloudyEmissivitiesResponse},
    io::fits_writer::{format_spectrum_ascii, write_spectrum_fits_1d, SpectrumExportMeta},
    ionization::{
        all_16_ion_densities_with_model, compute_cloudy_ion_ratio_with_model,
        evaluate_all_ion_fractions_with_model, ion_fraction_slice_with_model,
        ionization_model_catalog, CloudyIonFractionsResponse, CloudyIonRatio, CloudyIonSlice,
        IonId, IonizationModel, IonizationModelInfo, ALL_IONS,
    },
    kernel_ray::{EstimatorRecord, GasKernel, RayEstimator},
    kinematics::{
        compute_azimuthal_profile, compute_cog_curves, compute_kinematics,
        compute_kinematics_with_continuum_err, compute_velocity_xcorr, compute_windowed_kinematics,
        decompose_thermal_turbulent, fit_legendre_continuum, ion_atomic_mass_amu,
        AzimuthalProfileResult, CogResponse, ContinuumFitResult, SpectrumKinematics,
        ThermalDecompResult, VelocityXcorrResult, DEFAULT_AZIMUTHAL_BINS,
    },
    profiles::{
        compute_radial_profiles, compute_virial_reference_profile, CoolCoreScorecard,
        HaloReferenceMeta, RadialProfileRequest, RadialProfileSector, RadialShellBin,
        DEFAULT_PROFILE_BINS,
    },
    raycast::{LosSample, MultiMessengerIntegrals, RayCastResult, RaySpec},
    roi::{
        cast_ion_bundle_from_snapshot_with_model, extract_roi_3d_histogram_from_snapshot, RayBundleResult,
        RoiBox, RoiHistogramResult,
    },
    snapshot::GasSnapshot,
    voigt::{
        resolve_lines, synthesize_all_16_ions, synthesize_lines, IonSpectrum, LineDensitySource,
        LineSpectrum, SynthesisConfig,
    },
};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// Set when a raycast handler future is dropped (the client aborted the fetch), so the
/// blocking worker skips its remaining stages instead of running a superseded cast to the end.
/// Relies on hyper dropping the handler when the client disconnects; a buffering reverse proxy
/// that keeps the upstream request open defeats it.
struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

/// Test-only one-shot synchronization gate allowing abort tests to pause the blocking
/// ray-cast worker right before the pre-synthesis cancellation check, abort the handler
/// future deterministically, and await worker exit without sleeps or timing races.
#[cfg(test)]
pub(crate) struct RayCastTestGate {
    pub entered_before_synthesis: Arc<tokio::sync::Notify>,
    pub release_rx: std::sync::Mutex<Option<std::sync::mpsc::Receiver<()>>>,
    pub worker_done: Arc<tokio::sync::Notify>,
    pub synthesis_reached: Arc<AtomicBool>,
}

#[cfg(test)]
struct NotifyOnDrop(Arc<tokio::sync::Notify>);

#[cfg(test)]
impl Drop for NotifyOnDrop {
    fn drop(&mut self) {
        self.0.notify_one();
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudyModelsResponse {
    pub default_model: String,
    pub models: Vec<IonizationModelInfo>,
}

pub(crate) async fn cloudy_models_handler(req_headers: axum::http::HeaderMap) -> Response {
    let payload = CloudyModelsResponse {
        default_model: IonizationModel::default().id().to_string(),
        models: ionization_model_catalog(),
    };
    crate::json_cached_with_etag(&req_headers, &payload, "public, max-age=3600")
}

pub(crate) fn resolve_ionization_model(raw: Option<&str>) -> Result<IonizationModel, Box<Response>> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(IonizationModel::default()),
        Some(s) => IonizationModel::from_name(s).ok_or_else(|| {
            Box::new(
                (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!(
                            "Unknown ionization model '{}'. Supported models: c17-fg11, c23-fg20",
                            crate::api_helpers::truncate_error_value(s, 64)
                        ),
                    })),
                )
                    .into_response(),
            )
        }),
    }
}

/// Parse an optional `hi_model` string (`"snapshot"` default, `"cloudy"` or `"eeos"`).
/// An unknown value is rejected with HTTP 400 rather than silently falling back.
pub(crate) fn resolve_hi_model(raw: Option<&str>) -> Result<cgs_core::HiModel, Box<Response>> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(cgs_core::HiModel::Snapshot),
        Some(s) => cgs_core::HiModel::from_name(s).ok_or_else(|| {
            Box::new(
                (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!(
                            "Unknown hi_model '{}'. Supported values: snapshot, cloudy, eeos",
                            crate::api_helpers::truncate_error_value(s, 64)
                        ),
                    })),
                )
                    .into_response(),
            )
        }),
    }
}

/// Parse the optional `estimator` of a ray request and check that the data supports it: 400 for an
/// unknown name, 422 with the reason for an estimator this data cannot use.
pub(crate) fn resolve_estimator(
    raw: Option<&str>,
    gas_kernel: Option<&GasKernel>,
    fixed_step: bool,
) -> Result<RayEstimator, Box<Response>> {
    let refuse = |status: StatusCode, e: String| {
        Box::new((status, Json(serde_json::json!({ "error": e }))).into_response())
    };
    let estimator = parse_estimator(raw).map_err(|e| refuse(StatusCode::BAD_REQUEST, e))?;
    EstimatorRecord::select(estimator, gas_kernel, fixed_step)
        .map(|_| estimator)
        .map_err(|e| refuse(StatusCode::UNPROCESSABLE_ENTITY, e))
}

pub(crate) fn parse_estimator(raw: Option<&str>) -> Result<RayEstimator, String> {
    raw.map_or(Ok(RayEstimator::Auto), |s| {
        RayEstimator::from_name(&crate::api_helpers::truncate_error_value(s, 64))
    })
}

/// Lines of a ray request, resolved against the line list before any work is done.
pub(crate) type ResolvedLines = Vec<(&'static cgs_core::LineSpec, LineDensitySource)>;

/// Resolve the optional `lines` and `line_list` of a ray request under `model`.
/// `None` when the request names no lines, so its response is what it was before the field
/// existed. A line `model` cannot provide is a 400 with the reason: the model is never switched.
pub(crate) fn resolve_requested_lines(
    lines: Option<&[String]>,
    line_list: Option<&str>,
    model: IonizationModel,
) -> Result<Option<ResolvedLines>, Box<Response>> {
    match resolve_lines(lines.unwrap_or(&[]), line_list, model) {
        Ok(resolved) => Ok(lines.map(|_| resolved)),
        Err(msg) => Err(Box::new(
            (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg }))).into_response(),
        )),
    }
}

/// `line_spectra` of a ray response: every resolved line on the samples the 16 ions used.
pub(crate) fn synthesize_requested_lines(
    lines: Option<&ResolvedLines>,
    model: IonizationModel,
    samples: &[cgs_core::RayCellSample],
    snapshot: &GasSnapshot,
    redshift: f64,
    synthesis: &SynthesisConfig,
    (include_flux_true, include_flux_lsf): (bool, bool),
) -> Option<Vec<LineSpectrum>> {
    let mut spectra = synthesize_lines(lines?, model, samples, Some(snapshot), redshift, synthesis);
    for s in &mut spectra {
        if !include_flux_true {
            s.flux_true.clear();
        }
        if !include_flux_lsf {
            s.flux_lsf.clear();
        }
    }
    Some(spectra)
}

/// Re-evaluate per-cell 16-ion densities and integrated column densities on a completed
/// [`RayCastResult`] when the requested [`IonizationModel`] is not the one the cast used
/// ([`IonizationModel::default`]), e.g. `c17-fg11`.
pub(crate) fn apply_ionization_model_to_raycast(
    rc: &mut RayCastResult,
    snapshot: &GasSnapshot,
    redshift: f64,
    model: IonizationModel,
    hi_model: cgs_core::HiModel,
) {
    if model == IonizationModel::default() {
        return;
    }
    const KPC_TO_CM: f64 = 3.085677581491367e21;
    let mut column_densities_cm2 = [0.0_f64; 16];
    for sample in &mut rc.samples {
        sample.ion_densities = all_16_ion_densities_with_model(
            sample.nh_cm3,
            sample.temp_k,
            sample.z_zsun,
            redshift,
            model,
        );
        snapshot.apply_hi_model(sample.cell_index, &mut sample.ion_densities, hi_model);
        snapshot.apply_tracked_abundances(sample.cell_index, &mut sample.ion_densities);
        let dl_cm = sample.dl_kpc * KPC_TO_CM;
        for (i, col) in column_densities_cm2.iter_mut().enumerate() {
            *col += sample.ion_densities[i] * dl_cm;
        }
    }
    rc.column_densities_cm2 = column_densities_cm2;
}

#[derive(Debug, Deserialize)]
pub(crate) struct CloudyIonLocusQuery {
    ion: String,
    #[serde(default)]
    z: Option<f64>,
    #[serde(default)]
    model: Option<String>,
}

pub(crate) async fn cloudy_ion_locus_handler(Query(q): Query<CloudyIonLocusQuery>) -> Response {
    let model = match resolve_ionization_model(q.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    let z = q.z.unwrap_or(0.0);
    if !z.is_finite() || z < 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Query parameter 'z' must be a finite non-negative number, got {z}"),
            })),
        )
            .into_response();
    }
    match ion_fraction_slice_with_model(&q.ion, z, model) {
        Some(slice) => (StatusCode::OK, Json::<CloudyIonSlice>(slice)).into_response(),
        None => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unknown ion '{}'",
                    crate::api_helpers::truncate_error_value(&q.ion, 64)
                ),
            })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub(crate) struct CloudyIonRatioQuery {
    ion_num: String,
    ion_den: String,
    #[serde(default)]
    z: Option<f64>,
    #[serde(default, alias = "log_z_sun")]
    log_z: Option<f64>,
    #[serde(default)]
    model: Option<String>,
}

pub(crate) async fn cloudy_ion_ratio_handler(Query(q): Query<CloudyIonRatioQuery>) -> Response {
    let model = match resolve_ionization_model(q.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    let z = q.z.unwrap_or(0.0);
    if !z.is_finite() || z < 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Query parameter 'z' must be a finite non-negative number, got {z}"),
            })),
        )
            .into_response();
    }
    let log_z = q.log_z.unwrap_or(-0.5);
    if !log_z.is_finite() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Query parameter 'log_z' must be a finite number, got {log_z}"),
            })),
        )
            .into_response();
    }
    match compute_cloudy_ion_ratio_with_model(&q.ion_num, &q.ion_den, z, log_z, model) {
        Some(ratio) => (StatusCode::OK, Json::<CloudyIonRatio>(ratio)).into_response(),
        None => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unknown ion in ratio '{}/{}'",
                    crate::api_helpers::truncate_error_value(&q.ion_num, 64),
                    crate::api_helpers::truncate_error_value(&q.ion_den, 64)
                ),
            })),
        )
            .into_response(),
    }
}
#[derive(Debug, Deserialize)]
pub(crate) struct CloudyIonFractionsQuery {
    #[serde(default)]
    log_nh: Option<String>,
    #[serde(default)]
    log_t: Option<String>,
    #[serde(default, alias = "log_z_sun")]
    log_z: Option<String>,
    #[serde(default, alias = "redshift")]
    z: Option<String>,
    #[serde(default)]
    model: Option<String>,
}

fn parse_finite_query_f64(
    name: &str,
    raw: Option<&str>,
    default: Option<f64>,
) -> Result<f64, Box<Response>> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        if let Some(d) = default {
            return Ok(d);
        }
        return Err(Box::new(
            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("Missing required numeric query parameter '{name}'"),
                })),
            )
                .into_response(),
        ));
    };
    match s.parse::<f64>() {
        Ok(v) if v.is_finite() => Ok(v),
        _ => Err(Box::new(
            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!(
                        "Query parameter '{name}' must be a finite number, got '{}'",
                        crate::api_helpers::truncate_error_value(s, 64)
                    ),
                })),
            )
                .into_response(),
        )),
    }
}

pub(crate) async fn cloudy_ion_fractions_handler(Query(q): Query<CloudyIonFractionsQuery>) -> Response {
    let model = match resolve_ionization_model(q.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    let log_nh = match parse_finite_query_f64("log_nh", q.log_nh.as_deref(), None) {
        Ok(v) => v,
        Err(resp) => return *resp,
    };
    let log_t = match parse_finite_query_f64("log_t", q.log_t.as_deref(), None) {
        Ok(v) => v,
        Err(resp) => return *resp,
    };
    let log_z = match parse_finite_query_f64("log_z", q.log_z.as_deref(), Some(0.0)) {
        Ok(v) => v,
        Err(resp) => return *resp,
    };
    let z = match parse_finite_query_f64("z", q.z.as_deref(), Some(0.0)) {
        Ok(v) => v,
        Err(resp) => return *resp,
    };
    if z < 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Query parameter 'z' must be a finite non-negative number (>= 0), got {z}")
            })),
        )
            .into_response();
    }

    let res = evaluate_all_ion_fractions_with_model(log_nh, log_t, log_z, z, model);
    (StatusCode::OK, Json::<CloudyIonFractionsResponse>(res)).into_response()
}

#[derive(Debug, Deserialize)]
pub(crate) struct CloudyEmissivitiesQuery {
    #[serde(default)]
    log_nh: Option<String>,
    #[serde(default)]
    log_t: Option<String>,
    #[serde(default, alias = "log_z_sun")]
    log_z: Option<String>,
    #[serde(default)]
    path_kpc: Option<String>,
    #[serde(default, alias = "redshift")]
    z: Option<String>,
    #[serde(default)]
    model: Option<String>,
}

pub(crate) async fn cloudy_emissivities_handler(Query(q): Query<CloudyEmissivitiesQuery>) -> Response {
    // Emission has its own default: the embedded CLOUDY c17.03 emissivity table, the one the
    // SB_<line> maps and volumes evaluate. The ionization default (c23-fg20) is for ion fields.
    let model = match resolve_ionization_model(
        q.model.as_deref().or(Some(IonizationModel::Cloudy17Fg11.id())),
    ) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    let log_nh = match parse_finite_query_f64("log_nh", q.log_nh.as_deref(), Some(-2.5)) {
        Ok(v) => v,
        Err(resp) => return *resp,
    };
    let log_t = match parse_finite_query_f64("log_t", q.log_t.as_deref(), Some(4.5)) {
        Ok(v) => v,
        Err(resp) => return *resp,
    };
    let log_z = match parse_finite_query_f64("log_z", q.log_z.as_deref(), Some(-0.5)) {
        Ok(v) => v,
        Err(resp) => return *resp,
    };
    let path_kpc = match parse_finite_query_f64("path_kpc", q.path_kpc.as_deref(), Some(15.0)) {
        Ok(v) => v,
        Err(resp) => return *resp,
    };
    if path_kpc <= 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Query parameter 'path_kpc' must be a positive finite number (> 0), got {path_kpc}"),
            })),
        )
            .into_response();
    }
    let z = match parse_finite_query_f64("z", q.z.as_deref(), Some(0.0)) {
        Ok(v) => v,
        Err(resp) => return *resp,
    };
    if z < 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Query parameter 'z' must be a non-negative finite number (>= 0), got {z}"),
            })),
        )
            .into_response();
    }

    let res = evaluate_all_emissivities_at_z_with_model(log_nh, log_t, log_z, path_kpc, z, model);
    (StatusCode::OK, Json::<CloudyEmissivitiesResponse>(res)).into_response()
}

#[derive(Debug, Deserialize)]
pub(crate) struct KinematicsCogQuery {
    ion: String,
    #[serde(default)]
    b: Option<String>,
}

pub(crate) async fn kinematics_cog_handler(Query(q): Query<KinematicsCogQuery>) -> Response {
    let b_values: Vec<f64> = match q.b.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None => vec![10.0, 25.0, 50.0],
        Some(raw) => {
            let mut parsed = Vec::new();
            for token in raw.split(',') {
                let tok = token.trim();
                if tok.is_empty() {
                    continue;
                }
                match tok.parse::<f64>() {
                    Ok(v) if v.is_finite() && v > 0.0 && v <= 1000.0 => {
                        if parsed.len() < 12 {
                            parsed.push(v);
                        }
                    }
                    _ => {
                        return (
                            StatusCode::BAD_REQUEST,
                            Json(serde_json::json!({
                                "error": format!(
                                    "Invalid Doppler parameter b token '{}'",
                                    crate::api_helpers::truncate_error_value(tok, 64)
                                ),
                            })),
                        )
                            .into_response();
                    }
                }
            }
            if parsed.is_empty() {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": "Parameter 'b' must contain at least one positive finite value (km/s)",
                    })),
                )
                    .into_response();
            }
            parsed
        }
    };

    let ion = q.ion;
    match tokio::task::spawn_blocking(move || compute_cog_curves(&ion, &b_values)).await {
        Ok(Some(cog)) => (StatusCode::OK, Json::<CogResponse>(cog)).into_response(),
        Ok(None) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "Unknown ion requested for Curve of Growth",
            })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Curve of Growth worker failed: {e}"),
            })),
        )
            .into_response(),
    }
}

const MAX_SPECTRUM_API_PIXELS: usize = 65_536;
/// Upper bound on finite spectrum/broadening magnitudes so `N^2 * x^4` fits in `f64`
/// for `N <= 65_536` (`x <= 1e70` => `N^2 * x^4 <= 4.3e289 < f64::MAX`), preventing
/// squaring or cross-correlation denominator overflow to `Inf`/`NaN`.
const MAX_FINITE_SPECTRUM_VALUE: f64 = 1.0e70;
const MIN_THERMAL_B_KMS: f64 = 1.0e-50;
const MIN_THERMAL_MASS_AMU: f64 = 1.0e-6;
const MAX_THERMAL_MASS_AMU: f64 = 1.0e3;

fn all_bounded_finite(values: &[f64]) -> bool {
    values
        .iter()
        .all(|v| v.is_finite() && v.abs() <= MAX_FINITE_SPECTRUM_VALUE)
}

fn validate_box_size(box_size: Option<f64>) -> Result<(), String> {
    if let Some(b) = box_size {
        if !b.is_finite() || b <= 0.0 {
            return Err(format!("box_size must be a finite positive number, got {b}"));
        }
    }
    Ok(())
}

fn default_xcorr_max_lag_kms() -> f64 {
    250.0
}

#[derive(Debug, Deserialize)]
pub(crate) struct KinematicsXcorrRequest {
    vel_kms: Vec<f64>,
    flux_a: Vec<f64>,
    flux_b: Vec<f64>,
    #[serde(default = "default_xcorr_max_lag_kms")]
    max_lag_kms: f64,
}

pub(crate) async fn kinematics_xcorr_handler(Json(req): Json<KinematicsXcorrRequest>) -> Response {
    if req.vel_kms.len() < 3
        || req.vel_kms.len() != req.flux_a.len()
        || req.vel_kms.len() != req.flux_b.len()
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "vel_kms, flux_a, and flux_b must have equal length >= 3",
            })),
        )
            .into_response();
    }
    if req.vel_kms.len() > MAX_SPECTRUM_API_PIXELS {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Spectrum length exceeds maximum {MAX_SPECTRUM_API_PIXELS} pixels"),
            })),
        )
            .into_response();
    }
    if !req.max_lag_kms.is_finite() || req.max_lag_kms <= 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "max_lag_kms must be a positive finite number",
            })),
        )
            .into_response();
    }
    if !all_bounded_finite(&req.vel_kms)
        || !all_bounded_finite(&req.flux_a)
        || !all_bounded_finite(&req.flux_b)
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "vel_kms, flux_a, and flux_b must contain finite values within [-1e70, 1e70]",
            })),
        )
            .into_response();
    }

    let vel_kms = req.vel_kms;
    let flux_a = req.flux_a;
    let flux_b = req.flux_b;
    let max_lag_kms = req.max_lag_kms;
    match tokio::task::spawn_blocking(move || {
        compute_velocity_xcorr(&vel_kms, &flux_a, &flux_b, max_lag_kms)
    })
    .await
    {
        Ok(res) => (StatusCode::OK, Json::<VelocityXcorrResult>(res)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Velocity cross-correlation worker failed: {e}"),
            })),
        )
            .into_response(),
    }
}

fn default_continuum_degree() -> usize {
    1
}

fn default_continuum_sigma_clip() -> f64 {
    3.0
}

fn default_continuum_max_iter() -> usize {
    5
}

#[derive(Debug, Deserialize)]
pub(crate) struct SpectraContinuumFitRequest {
    vel_kms: Vec<f64>,
    flux: Vec<f64>,
    #[serde(default)]
    flux_err: Vec<f64>,
    #[serde(default)]
    windows: Vec<[f64; 2]>,
    #[serde(default = "default_continuum_degree")]
    degree: usize,
    #[serde(default = "default_continuum_sigma_clip")]
    sigma_clip: f64,
    #[serde(default = "default_continuum_max_iter")]
    max_iter: usize,
    #[serde(default)]
    lambda0_a: Option<f64>,
    #[serde(default)]
    f_osc: Option<f64>,
    #[serde(default)]
    snr: Option<f64>,
    #[serde(default)]
    measure_window: Option<[f64; 2]>,
}

#[derive(Debug, Serialize)]
pub(crate) struct SpectraContinuumFitResponse {
    #[serde(flatten)]
    fit: ContinuumFitResult,
    #[serde(skip_serializing_if = "Option::is_none")]
    kinematics: Option<SpectrumKinematics>,
}

pub(crate) async fn spectra_continuum_fit_handler(
    Json(req): Json<SpectraContinuumFitRequest>,
) -> Response {
    if req.vel_kms.len() < 2 || req.vel_kms.len() != req.flux.len() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "vel_kms and flux must have equal length >= 2",
            })),
        )
            .into_response();
    }
    if req.vel_kms.len() > MAX_SPECTRUM_API_PIXELS {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Spectrum length exceeds maximum {MAX_SPECTRUM_API_PIXELS} pixels"),
            })),
        )
            .into_response();
    }
    if !req.flux_err.is_empty() && req.flux_err.len() != req.vel_kms.len() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "flux_err must either be empty or match vel_kms length",
            })),
        )
            .into_response();
    }
    if req.degree > 4 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "Legendre polynomial degree must be in 0..=4",
            })),
        )
            .into_response();
    }
    if req.max_iter > cgs_core::kinematics::MAX_CONTINUUM_ITER {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "max_iter ({}) exceeds maximum allowed {}",
                    req.max_iter,
                    cgs_core::kinematics::MAX_CONTINUUM_ITER
                ),
            })),
        )
            .into_response();
    }
    if req.windows.len() > cgs_core::kinematics::MAX_CONTINUUM_WINDOWS {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "windows count ({}) exceeds maximum allowed {}",
                    req.windows.len(),
                    cgs_core::kinematics::MAX_CONTINUUM_WINDOWS
                ),
            })),
        )
            .into_response();
    }
    if !req.sigma_clip.is_finite() || req.sigma_clip <= 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "sigma_clip must be a positive finite number",
            })),
        )
            .into_response();
    }
    if !all_bounded_finite(&req.vel_kms)
        || !all_bounded_finite(&req.flux)
        || !all_bounded_finite(&req.flux_err)
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "vel_kms, flux, and flux_err must contain finite values within [-1e70, 1e70]",
            })),
        )
            .into_response();
    }
    if !req
        .windows
        .iter()
        .all(|[a, b]| a.is_finite() && b.is_finite())
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "windows must contain finite velocity bounds",
            })),
        )
            .into_response();
    }
    if let Some(lam) = req.lambda0_a {
        if !lam.is_finite() || lam <= 0.0 {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("lambda0_a must be a positive finite number, got {lam}"),
                })),
            )
                .into_response();
        }
    }
    if let Some(f_osc) = req.f_osc {
        if !f_osc.is_finite() || f_osc <= 0.0 {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("f_osc must be a positive finite number, got {f_osc}"),
                })),
            )
                .into_response();
        }
    }
    if let Some(snr) = req.snr {
        if !snr.is_finite() || snr < 0.0 {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("snr must be a non-negative finite number, got {snr}"),
                })),
            )
                .into_response();
        }
    }
    if let Some([v_lo, v_hi]) = req.measure_window {
        let span = v_hi - v_lo;
        if !v_lo.is_finite() || !v_hi.is_finite() || !span.is_finite() || span.abs() <= f64::EPSILON {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "measure_window must define a finite non-empty velocity interval",
                })),
            )
                .into_response();
        }
    }

    let task = tokio::task::spawn_blocking(move || {
        let windows: Vec<(f64, f64)> = req.windows.iter().map(|&[a, b]| (a, b)).collect();
        let fit = fit_legendre_continuum(
            &req.vel_kms,
            &req.flux,
            &req.flux_err,
            &windows,
            req.degree,
            req.sigma_clip,
            req.max_iter,
        );

        let kinematics = match (req.lambda0_a, req.f_osc) {
            (Some(lam), Some(f_osc))
                if lam.is_finite() && lam > 0.0 && f_osc.is_finite() && f_osc > 0.0 =>
            {
                let snr = req.snr.unwrap_or_else(|| {
                    let mut valid: Vec<f64> = fit
                        .normalized_err
                        .iter()
                        .copied()
                        .filter(|e| e.is_finite() && *e > 0.0)
                        .collect();
                    if valid.is_empty() {
                        25.0
                    } else {
                        valid.sort_by(|a, b| a.total_cmp(b));
                        let med_err = valid[valid.len() / 2];
                        if med_err > 1e-9 {
                            1.0 / med_err
                        } else {
                            1e6
                        }
                    }
                });
                let kin = if let Some([v_lo, v_hi]) = req.measure_window {
                    compute_windowed_kinematics(
                        &req.vel_kms,
                        &fit.normalized_flux,
                        v_lo,
                        v_hi,
                        lam,
                        f_osc,
                        snr,
                        Some(&fit.continuum_rel_err),
                    )
                } else {
                    compute_kinematics_with_continuum_err(
                        &req.vel_kms,
                        &fit.normalized_flux,
                        lam,
                        f_osc,
                        snr,
                        Some(&fit.continuum_rel_err),
                    )
                };
                Some(kin)
            }
            _ => None,
        };

        SpectraContinuumFitResponse { fit, kinematics }
    });

    match task.await {
        Ok(resp) => (StatusCode::OK, Json(resp)).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Continuum fit worker failed: {err}"),
            })),
        )
            .into_response(),
    }
}

fn default_azimuthal_n_bins() -> usize {
    DEFAULT_AZIMUTHAL_BINS
}

#[derive(Debug, Deserialize)]
pub(crate) struct KinematicsAzimuthalRequest {
    az_deg: Vec<f64>,
    log_n: Vec<f64>,
    threshold: f64,
    #[serde(default = "default_azimuthal_n_bins")]
    n_bins: usize,
}

pub(crate) async fn kinematics_azimuthal_handler(Json(req): Json<KinematicsAzimuthalRequest>) -> Response {
    if req.az_deg.len() != req.log_n.len() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "az_deg and log_n must have equal length",
            })),
        )
            .into_response();
    }
    if req.az_deg.len() > MAX_SPECTRUM_API_PIXELS {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Sample count exceeds maximum {MAX_SPECTRUM_API_PIXELS} sightlines"),
            })),
        )
            .into_response();
    }
    if !req.threshold.is_finite() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "threshold must be a finite number",
            })),
        )
            .into_response();
    }
    if req.n_bins == 0 || req.n_bins > 90 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "n_bins must be between 1 and 90",
            })),
        )
            .into_response();
    }
    if !req.az_deg.iter().all(|v| v.is_finite()) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "az_deg must contain finite angles",
            })),
        )
            .into_response();
    }
    if req.log_n.iter().any(|v| v.is_nan() || *v == f64::INFINITY) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "log_n must not contain NaN or +Infinity values",
            })),
        )
            .into_response();
    }

    let az_deg = req.az_deg;
    let log_n = req.log_n;
    let threshold = req.threshold;
    let n_bins = req.n_bins;
    match tokio::task::spawn_blocking(move || {
        compute_azimuthal_profile(&az_deg, &log_n, threshold, n_bins)
    })
    .await
    {
        Ok(res) => (StatusCode::OK, Json::<AzimuthalProfileResult>(res)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Azimuthal profile worker failed: {e}"),
            })),
        )
            .into_response(),
    }
}

const MAX_THERMAL_DECOMP_PAIRS: usize = 512;

#[derive(Debug, Deserialize)]
pub(crate) struct ThermalPairInput {
    #[serde(default)]
    ion_light: Option<String>,
    #[serde(default)]
    ion_heavy: Option<String>,
    #[serde(default)]
    mass_light_amu: Option<f64>,
    #[serde(default)]
    mass_heavy_amu: Option<f64>,
    b_light_kms: f64,
    #[serde(default, alias = "err_b_light")]
    err_b_light_kms: f64,
    b_heavy_kms: f64,
    #[serde(default, alias = "err_b_heavy")]
    err_b_heavy_kms: f64,
    #[serde(default)]
    v_cen_kms: Option<f64>,
    #[serde(default)]
    dv_kms: Option<f64>,
    #[serde(default)]
    label: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub(crate) enum ThermalDecompRequest {
    Batch { pairs: Vec<ThermalPairInput> },
    Single(ThermalPairInput),
}

#[derive(Debug, Serialize)]
struct ThermalPairResponse {
    #[serde(flatten)]
    decomp: ThermalDecompResult,
    #[serde(skip_serializing_if = "Option::is_none")]
    ion_light: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ion_heavy: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    v_cen_kms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dv_kms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
}

#[derive(Debug, Serialize)]
struct ThermalDecompBatchResponse {
    results: Vec<ThermalPairResponse>,
}

fn validate_thermal_mass_amu(
    mass: Option<f64>,
    ion: Option<&str>,
    role: &str,
) -> Result<f64, String> {
    match (mass, ion) {
        (Some(m), _)
            if m.is_finite() && (MIN_THERMAL_MASS_AMU..=MAX_THERMAL_MASS_AMU).contains(&m) =>
        {
            Ok(m)
        }
        (Some(m), _) => Err(format!(
            "mass_{role}_amu must be finite in [1e-6, 1e3], got {m}"
        )),
        (None, Some(name)) => ion_atomic_mass_amu(name).ok_or_else(|| {
            format!(
                "Unknown {role} ion '{}'",
                crate::api_helpers::truncate_error_value(name, 64)
            )
        }),
        (None, None) => Err(format!(
            "Provide either 'ion_{role}' or finite 'mass_{role}_amu' in [1e-6, 1e3]"
        )),
    }
}

fn validate_thermal_b_kms(val: f64, field: &str, allow_zero: bool) -> Result<(), String> {
    let min_val = if allow_zero { 0.0 } else { MIN_THERMAL_B_KMS };
    if !val.is_finite() || val < min_val || val > MAX_FINITE_SPECTRUM_VALUE {
        let range = if allow_zero {
            "[0, 1e70]"
        } else {
            "[1e-50, 1e70]"
        };
        return Err(format!("{field} must be finite in {range}, got {val}"));
    }
    Ok(())
}

fn evaluate_thermal_pair(pair: &ThermalPairInput) -> Result<ThermalPairResponse, String> {
    let m_light =
        validate_thermal_mass_amu(pair.mass_light_amu, pair.ion_light.as_deref(), "light")?;
    let m_heavy =
        validate_thermal_mass_amu(pair.mass_heavy_amu, pair.ion_heavy.as_deref(), "heavy")?;
    if (m_light - m_heavy).abs() <= 1e-6 {
        return Err(
            "Light and heavy species must have distinct atomic masses for thermal/non-thermal decomposition"
                .to_string(),
        );
    }
    validate_thermal_b_kms(pair.b_light_kms, "b_light_kms", false)?;
    validate_thermal_b_kms(pair.b_heavy_kms, "b_heavy_kms", false)?;
    validate_thermal_b_kms(pair.err_b_light_kms, "err_b_light_kms", true)?;
    validate_thermal_b_kms(pair.err_b_heavy_kms, "err_b_heavy_kms", true)?;
    if let Some(v_cen) = pair.v_cen_kms {
        if !v_cen.is_finite() {
            return Err(format!("v_cen_kms must be finite, got {v_cen}"));
        }
    }
    if let Some(dv) = pair.dv_kms {
        if !dv.is_finite() {
            return Err(format!("dv_kms must be finite, got {dv}"));
        }
    }

    let decomp = decompose_thermal_turbulent(
        pair.b_light_kms,
        pair.err_b_light_kms,
        m_light,
        pair.b_heavy_kms,
        pair.err_b_heavy_kms,
        m_heavy,
    );
    Ok(ThermalPairResponse {
        decomp,
        ion_light: pair.ion_light.clone(),
        ion_heavy: pair.ion_heavy.clone(),
        v_cen_kms: pair.v_cen_kms,
        dv_kms: pair.dv_kms,
        label: pair.label.clone(),
    })
}

pub(crate) async fn kinematics_thermal_decomp_handler(Json(req): Json<ThermalDecompRequest>) -> Response {
    match req {
        ThermalDecompRequest::Single(pair) => match evaluate_thermal_pair(&pair) {
            Ok(res) => (StatusCode::OK, Json(res)).into_response(),
            Err(msg) => (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response(),
        },
        ThermalDecompRequest::Batch { pairs } => {
            if pairs.is_empty() {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": "pairs must contain at least one component pair" })),
                )
                    .into_response();
            }
            if pairs.len() > MAX_THERMAL_DECOMP_PAIRS {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!("pairs exceeds maximum batch size of {MAX_THERMAL_DECOMP_PAIRS}")
                    })),
                )
                    .into_response();
            }
            let mut results = Vec::with_capacity(pairs.len());
            for (idx, pair) in pairs.iter().enumerate() {
                match evaluate_thermal_pair(pair) {
                    Ok(r) => results.push(r),
                    Err(msg) => {
                        return (
                            StatusCode::BAD_REQUEST,
                            Json(serde_json::json!({
                                "error": format!("pairs[{idx}]: {msg}")
                            })),
                        )
                            .into_response();
                    }
                }
            }
            (StatusCode::OK, Json(ThermalDecompBatchResponse { results })).into_response()
        }
    }
}

#[derive(Debug, Deserialize)]
pub(crate) struct AnalysisRadialProfilesRequest {
    #[serde(default)]
    n_bins: Option<usize>,
    #[serde(default)]
    r_min_kpc: Option<f64>,
    #[serde(default)]
    r_max_kpc: Option<f64>,
    #[serde(default)]
    sector: Option<RadialProfileSector>,
    #[serde(default)]
    r200c_kpc: Option<f64>,
    #[serde(default)]
    r500c_kpc: Option<f64>,
    #[serde(default)]
    m200c_msun: Option<f64>,
    #[serde(default)]
    mstar_msun: Option<f64>,
    #[serde(default)]
    demo_scale: Option<String>,
    #[serde(default)]
    engine_mode: Option<String>,
    #[serde(default)]
    halo_meta: Option<HaloReferenceMeta>,
}

#[derive(Debug, Serialize, Deserialize)]
struct AnalysisRadialProfilesResponse {
    bins: Vec<RadialShellBin>,
    sector: RadialProfileSector,
    scorecard: CoolCoreScorecard,
    csv: String,
    latex: String,
    source_kind: String,
    snapshot_name: String,
    num_cells: usize,
    elapsed_ms: f64,
    r200c_kpc: f64,
    r500c_kpc: f64,
    m200c_msun: f64,
    redshift: f64,
}

pub(crate) async fn analysis_radial_profiles_handler(
    State(state): State<AppState>,
    Json(req): Json<AnalysisRadialProfilesRequest>,
) -> Response {
    if req.n_bins == Some(0) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "n_bins must be >= 1"
            })),
        )
            .into_response();
    }
    for (name, val) in [
        ("r_min_kpc", req.r_min_kpc),
        ("r_max_kpc", req.r_max_kpc),
        ("r200c_kpc", req.r200c_kpc),
        ("r500c_kpc", req.r500c_kpc),
        ("m200c_msun", req.m200c_msun),
        ("mstar_msun", req.mstar_msun),
    ] {
        if let Some(v) = val {
            if !v.is_finite() || v <= 0.0 {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!("{name} must be a positive finite number, got {v}")
                    })),
                )
                    .into_response();
            }
        }
    }
    if let (Some(rmin), Some(rmax)) = (req.r_min_kpc, req.r_max_kpc) {
        if rmax <= rmin {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "r_min_kpc and r_max_kpc must be positive finite numbers with r_max_kpc > r_min_kpc"
                })),
            )
                .into_response();
        }
    }
    if let Some(ref meta) = req.halo_meta {
        for (name, val) in [
            ("halo_meta.m200c", meta.m200c),
            ("halo_meta.r200c", meta.r200c),
            ("halo_meta.mstar", meta.mstar),
        ] {
            if let Some(v) = val {
                if !v.is_finite() || v <= 0.0 {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({
                            "error": format!("{name} must be a positive finite number, got {v}")
                        })),
                    )
                        .into_response();
                }
            }
        }
        if let Some(z) = meta.redshift {
            if !z.is_finite() || z < 0.0 {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!("halo_meta.redshift must be a non-negative finite number, got {z}")
                    })),
                )
                    .into_response();
            }
        }
    }

    let profile_req = RadialProfileRequest {
        n_bins: req.n_bins.unwrap_or(DEFAULT_PROFILE_BINS),
        r_min_kpc: req.r_min_kpc,
        r_max_kpc: req.r_max_kpc,
        sector: req.sector.unwrap_or_default(),
        r200c_kpc: req.r200c_kpc,
        r500c_kpc: req.r500c_kpc,
        m200c_msun: req.m200c_msun,
        mstar_msun: req.mstar_msun,
    };

    let loaded_opt = state.loaded.read().ok().and_then(|g| g.clone());
    let demo_scale = req.demo_scale.clone();
    let engine_mode = req.engine_mode.clone();
    let halo_meta = req.halo_meta.clone();
    let derived_cache = Arc::clone(&state.derived_cache);

    let prefer_hosted_ref = engine_mode
        .as_deref()
        .is_some_and(|m| m.eq_ignore_ascii_case("hf-cloud"))
        && halo_meta.is_some();

    let cache_query = format!(
        "radial_profiles|bins={}|rmin={:?}|rmax={:?}|sector={:?}|r200={:?}|r500={:?}|m200={:?}|mstar={:?}",
        profile_req.n_bins,
        profile_req.r_min_kpc,
        profile_req.r_max_kpc,
        profile_req.sector,
        profile_req.r200c_kpc,
        profile_req.r500c_kpc,
        profile_req.m200c_msun,
        profile_req.mstar_msun,
    );
    let derived_key = if demo_scale.as_deref().map(str::trim).filter(|s| !s.is_empty()).is_none()
        && !prefer_hosted_ref
    {
        loaded_opt
            .as_ref()
            .map(|l| AppState::derived_cache_key_for_snapshot(l, &cache_query))
    } else {
        None
    };

    let res = tokio::task::spawn_blocking(
        move || -> Result<(AnalysisRadialProfilesResponse, &'static str), String> {
            if let Some(ref key) = derived_key {
                if let Some(cached) = derived_cache.get_json::<AnalysisRadialProfilesResponse>(key) {
                    return Ok((cached, "HIT"));
                }
            }

            let result = if let Some(scale_str) =
                demo_scale.as_deref().map(str::trim).filter(|s| !s.is_empty())
            {
                let snap = GasSnapshot::load_preset(scale_str, Some(48_000)).ok_or_else(|| {
                    format!(
                        "Unsupported demo_scale '{}' (expected cgm, icm, ism, or igm)",
                        crate::api_helpers::truncate_error_value(scale_str, 64)
                    )
                })?;
                compute_radial_profiles(&snap, &profile_req)
            } else if !prefer_hosted_ref {
                if let Some(loaded) = loaded_opt {
                    compute_radial_profiles(&loaded.snapshot, &profile_req)
                } else if let Some(meta) = halo_meta {
                    compute_virial_reference_profile(&meta, &profile_req)
                } else {
                    let meta = HaloReferenceMeta {
                        name: Some("Milky Way CGM Reference".to_string()),
                        scale: Some("CGM".to_string()),
                        m200c: profile_req.m200c_msun,
                        r200c: profile_req.r200c_kpc,
                        mstar: profile_req.mstar_msun,
                        redshift: Some(0.0),
                    };
                    compute_virial_reference_profile(&meta, &profile_req)
                }
            } else if let Some(meta) = halo_meta {
                compute_virial_reference_profile(&meta, &profile_req)
            } else {
                let meta = HaloReferenceMeta {
                    name: Some("Milky Way CGM Reference".to_string()),
                    scale: Some("CGM".to_string()),
                    m200c: profile_req.m200c_msun,
                    r200c: profile_req.r200c_kpc,
                    mstar: profile_req.mstar_msun,
                    redshift: Some(0.0),
                };
                compute_virial_reference_profile(&meta, &profile_req)
            };

            let csv = result.to_csv();
            let latex = result.to_apj_latex();
            let payload = AnalysisRadialProfilesResponse {
                bins: result.bins,
                sector: result.sector,
                scorecard: result.scorecard,
                csv,
                latex,
                source_kind: result.source_kind,
                snapshot_name: result.snapshot_name,
                num_cells: result.num_cells,
                elapsed_ms: result.elapsed_ms,
                r200c_kpc: result.r200c_kpc,
                r500c_kpc: result.r500c_kpc,
                m200c_msun: result.m200c_msun,
                redshift: result.redshift,
            };

            if let Some(ref key) = derived_key {
                let _ = derived_cache.put_json(key, &payload);
            }
            Ok((payload, "MISS"))
        },
    )
    .await;

    match res {
        Ok(Ok((payload, cache_status))) => {
            let mut headers = HeaderMap::new();
            headers.insert(
                "x-cgs-derived-cache",
                HeaderValue::from_static(cache_status),
            );
            (StatusCode::OK, headers, Json(payload)).into_response()
        }
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Radial profile task failed: {err}")
            })),
        )
            .into_response(),
    }
}

fn default_export_format() -> String {
    "fits".to_string()
}

fn default_export_lambda_rest() -> f64 {
    1215.6701
}

fn default_export_resolving_power() -> f64 {
    18_000.0
}

fn default_export_snr() -> f64 {
    25.0
}

#[derive(Debug, Deserialize)]
pub(crate) struct SpectrumExportRequest {
    #[serde(default = "default_export_format")]
    format: String,
    #[serde(default)]
    object: String,
    #[serde(default)]
    ion: String,
    #[serde(default = "default_export_lambda_rest")]
    lambda_rest_a: f64,
    #[serde(default)]
    redshift: f64,
    #[serde(default = "default_export_resolving_power")]
    resolving_power: f64,
    #[serde(default = "default_export_snr")]
    snr: f64,
    /// Turbulent broadening the spectrum was made with [km/s]; written to the header when given.
    #[serde(default)]
    b_turb_kms: Option<f64>,
    /// Estimator id of the sightline the spectrum comes from, written to the file header.
    #[serde(default)]
    estimator: String,
    /// Star-forming gas rule of the reply the spectrum comes from, written to the file header.
    #[serde(default)]
    cold_phase: String,
    vel_kms: Vec<f64>,
    flux: Vec<f64>,
    #[serde(default)]
    error: Vec<f64>,
    #[serde(default)]
    tau: Vec<f64>,
}

fn sanitize_filename_token(raw: &str, fallback: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(48));
    for ch in raw.chars() {
        if out.len() >= 48 {
            break;
        }
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' || ch == '.' {
            out.push(ch);
        } else if ch.is_ascii_whitespace() {
            out.push('_');
        }
    }
    let trimmed = out.trim_matches(['_', '.', '-']);
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

pub(crate) async fn spectrum_export_handler(Json(req): Json<SpectrumExportRequest>) -> Response {
    if req.vel_kms.len() < 2 || req.vel_kms.len() != req.flux.len() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "vel_kms and flux must have equal length >= 2",
            })),
        )
            .into_response();
    }
    if req.vel_kms.len() > MAX_SPECTRUM_API_PIXELS {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Spectrum length exceeds maximum {MAX_SPECTRUM_API_PIXELS} pixels"),
            })),
        )
            .into_response();
    }
    if req.error.len() > MAX_SPECTRUM_API_PIXELS || req.tau.len() > MAX_SPECTRUM_API_PIXELS {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("error/tau length exceeds maximum {MAX_SPECTRUM_API_PIXELS} pixels"),
            })),
        )
            .into_response();
    }
    if !req.lambda_rest_a.is_finite() || req.lambda_rest_a <= 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "lambda_rest_a must be a positive finite number, got {}",
                    req.lambda_rest_a
                ),
            })),
        )
            .into_response();
    }
    if !req.redshift.is_finite() || req.redshift < 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "redshift must be a non-negative finite number, got {}",
                    req.redshift
                ),
            })),
        )
            .into_response();
    }
    if !req.resolving_power.is_finite() || req.resolving_power <= 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "resolving_power must be a positive finite number, got {}",
                    req.resolving_power
                ),
            })),
        )
            .into_response();
    }
    if !req.snr.is_finite() || req.snr < 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("snr must be a non-negative finite number, got {}", req.snr),
            })),
        )
            .into_response();
    }

    let fmt = req.format.trim().to_ascii_lowercase();
    let meta = SpectrumExportMeta {
        object: if req.object.trim().is_empty() {
            "CGS-Sightline".to_string()
        } else {
            req.object.trim().to_string()
        },
        ion: if req.ion.trim().is_empty() {
            "HI_1216".to_string()
        } else {
            req.ion.trim().to_string()
        },
        lambda_rest_a: req.lambda_rest_a,
        redshift: req.redshift,
        resolving_power: req.resolving_power,
        snr: req.snr,
        b_turb_kms: req.b_turb_kms,
        estimator: req.estimator,
        cold_phase: req.cold_phase,
    };
    let obj_tok = sanitize_filename_token(&meta.object, "sightline");
    let ion_tok = sanitize_filename_token(&meta.ion, "ion");

    match fmt.as_str() {
        "fits" => {
            let vel_kms = req.vel_kms;
            let flux = req.flux;
            let error = req.error;
            let tau = req.tau;
            match tokio::task::spawn_blocking(move || {
                write_spectrum_fits_1d(&vel_kms, &flux, &error, &tau, &meta)
            })
            .await
            {
                Ok(Ok(bytes)) => {
                    let mut headers = HeaderMap::new();
                    headers.insert(
                        header::CONTENT_TYPE,
                        HeaderValue::from_static("application/fits"),
                    );
                    let disp = format!("attachment; filename=\"cgs_{obj_tok}_{ion_tok}.fits\"");
                    if let Ok(val) = HeaderValue::from_str(&disp) {
                        headers.insert(header::CONTENT_DISPOSITION, val);
                    }
                    (StatusCode::OK, headers, bytes).into_response()
                }
                Ok(Err(err)) => (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": err.to_string() })),
                )
                    .into_response(),
                Err(e) => (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({
                        "error": format!("Spectrum FITS export worker failed: {e}"),
                    })),
                )
                    .into_response(),
            }
        }
        "ascii" => {
            let vel_kms = req.vel_kms;
            let flux = req.flux;
            let error = req.error;
            let tau = req.tau;
            match tokio::task::spawn_blocking(move || {
                format_spectrum_ascii(&vel_kms, &flux, &error, &tau, &meta)
            })
            .await
            {
                Ok(text) => {
                    let mut headers = HeaderMap::new();
                    headers.insert(
                        header::CONTENT_TYPE,
                        HeaderValue::from_static("text/plain; charset=utf-8"),
                    );
                    let disp = format!("attachment; filename=\"cgs_{obj_tok}_{ion_tok}.dat\"");
                    if let Ok(val) = HeaderValue::from_str(&disp) {
                        headers.insert(header::CONTENT_DISPOSITION, val);
                    }
                    (StatusCode::OK, headers, text).into_response()
                }
                Err(e) => (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({
                        "error": format!("Spectrum ASCII export worker failed: {e}"),
                    })),
                )
                    .into_response(),
            }
        }
        other => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unsupported export format '{}' (expected 'fits' or 'ascii')",
                    crate::api_helpers::truncate_error_value(other, 64)
                ),
            })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize, Default)]
pub(crate) struct RayCastQuery {
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    hi_model: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RayCastApiRequest {
    pub ray: RaySpec,
    #[serde(default)]
    pub synthesis: SynthesisConfig,
    /// If true, include per-cell sightline profiles in JSON response (default true).
    #[serde(default = "default_true")]
    pub include_samples: bool,
    /// If false, omit `flux_true` arrays from each ion spectrum (default true).
    #[serde(default = "default_true")]
    pub include_flux_true: bool,
    /// If false, omit `flux_lsf` arrays from each ion spectrum (default true).
    #[serde(default = "default_true")]
    pub include_flux_lsf: bool,
    /// Optional catalog object identifier for deterministic per-object synthesis.
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    /// Optional CLOUDY ionization grid (`c23-fg20` default, or `c17-fg11`).
    #[serde(default)]
    pub model: Option<String>,
    /// Optional H I neutral-fraction mode (`snapshot` default, `cloudy` or `eeos`).
    #[serde(default)]
    pub hi_model: Option<String>,
    /// Sightline estimator: `auto` (default), `kernel` or `nearest_cell`.
    #[serde(default)]
    pub estimator: Option<String>,
    /// Optional line ids of the line list to synthesise beyond the 16 ions (at most 64).
    #[serde(default)]
    pub lines: Option<Vec<String>>,
    /// Optional line list the ids belong to (`halosight-v1`, the only one).
    #[serde(default)]
    pub line_list: Option<String>,
    /// Optional optical-depth attribution of one ion over a velocity window.
    #[serde(default)]
    pub attribution: Option<AttributionRequest>,
    /// If true, add SPICE absorbers for all ions to the response.
    #[serde(default)]
    pub include_absorbers: bool,
    /// SPICE parameters (SALSA defaults when omitted); sending them implies `include_absorbers`.
    #[serde(default)]
    pub spice: Option<SpiceConfig>,
}

/// Validated SPICE extraction for the `include_absorbers` flag; sending `spice` also opts in.
pub(crate) fn absorbers_for(
    include: bool,
    spice: Option<SpiceConfig>,
) -> Result<Option<SpiceConfig>, Box<Response>> {
    if !include && spice.is_none() {
        return Ok(None);
    }
    let cfg = spice.unwrap_or_default();
    cfg.validate().map_err(|e| {
        Box::new((StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": e }))).into_response())
    })?;
    Ok(Some(cfg))
}

fn default_true() -> bool {
    true
}

/// Clear `flux_true` / `flux_lsf` after kinematics and diagnostics have been computed
/// when the caller opted out of arrays it does not draw.
pub(crate) fn trim_unrequested_flux_arrays(
    spectra: &mut [IonSpectrumWithKinematics],
    include_flux_true: bool,
    include_flux_lsf: bool,
) {
    if include_flux_true && include_flux_lsf {
        return;
    }
    for item in spectra {
        if !include_flux_true {
            item.spectrum.flux_true.clear();
        }
        if !include_flux_lsf {
            item.spectrum.flux_lsf.clear();
        }
    }
}

/// Per-ion synthesized spectrum enriched with exact observational kinematics
/// (`W_r`, `sigma(W_r)`, `dv90`, `v05`, `v95`, `v_centroid`, `log_n_aod`, `saturated`).
#[derive(Debug, Clone, Serialize)]
pub struct IonSpectrumWithKinematics {
    #[serde(flatten)]
    pub spectrum: IonSpectrum,
    pub kinematics: SpectrumKinematics,
}

/// Photon-noise errors use the per-pixel S/N the synthesis drew its noise at
/// ([`SynthesisConfig::snr_pixel_for`]); a noiseless spectrum (`snr` off) reports zero
/// statistical error rather than an error for an S/N that was never applied.
pub(crate) fn attach_kinematics(
    spectra: Vec<IonSpectrum>,
    synthesis: &SynthesisConfig,
) -> Vec<IonSpectrumWithKinematics> {
    spectra
        .into_iter()
        .map(|spectrum| {
            let spec = spectrum.ion.spec();
            let v = &spectrum.velocity_kms;
            let dv = if v.len() > 1 { (v[1] - v[0]).abs() } else { 0.0 };
            let kinematics = compute_kinematics(
                v,
                &spectrum.flux_lsf,
                spec.lambda_a,
                spec.f_osc,
                synthesis.snr_pixel_for(spec.lambda_a, dv).unwrap_or(0.0),
            );
            IonSpectrumWithKinematics {
                spectrum,
                kinematics,
            }
        })
        .collect()
}

/// `data_provenance` value for spectra cast on real simulation cells (loaded snapshot or Hosted Option B bundle).
pub(crate) const DATA_PROVENANCE_SIMULATION_CELLS: &str = "simulation_cells";
/// `data_provenance` value for spectra cast on the procedural object model / demo snapshot (not simulation data).
pub(crate) const DATA_PROVENANCE_PROCEDURAL: &str = "procedural_stand_in";

/// What the spectra were actually cast on, from the snapshot that was used (not from the request shape).
pub(crate) fn data_provenance(synthetic: bool) -> &'static str {
    if synthetic {
        DATA_PROVENANCE_PROCEDURAL
    } else {
        DATA_PROVENANCE_SIMULATION_CELLS
    }
}

#[derive(Debug, Serialize)]
pub struct RayCastApiResponse {
    pub source: String,
    pub snapshot_source: String,
    pub synthetic: bool,
    /// `simulation_cells` or `procedural_stand_in`: what the spectra were cast on.
    pub data_provenance: &'static str,
    pub model: &'static str,
    pub model_label: &'static str,
    /// Where H I comes from (`snapshot_x_HI`, `cloudy_table` or `eeos_sh03_br06`).
    pub hi_source: &'static str,
    /// The star-forming gas rule the cells follow (`GasSnapshot::cold_phase`).
    pub cold_phase: String,
    /// Estimator of the path elements, with the smoothing kernel of particle data.
    pub estimator: EstimatorRecord,
    /// Where metal abundances come from (`tracked_element_fractions` or `solar_scaled_Z`).
    pub abundance_source: &'static str,
    pub raycast_ms: f64,
    pub voigt_ms: f64,
    pub total_ms: f64,
    pub total_nh_cm2: f64,
    pub column_densities_cm2: [f64; 16],
    pub num_cells_intersected: usize,
    pub samples: Vec<cgs_core::RayCellSample>,
    pub los_profile: Vec<LosSample>,
    pub spectra: Vec<IonSpectrumWithKinematics>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provenance: Option<ProvenanceCapsule>,
    /// Set when the snapshot was opened under a cell budget (subsampled cells).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub load_sampling: Option<crate::LoadSampling>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub anomalies: Vec<AnomalyFlag>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub multi_messenger: Option<MultiMessengerIntegrals>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attribution: Option<cgs_core::tau_attribution::TauAttribution>,
    /// Base noise seed actually used, as a decimal string: u64 seeds overflow a JS number.
    pub noise_seed: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub absorbers: Option<Vec<Absorber>>,
    /// One spectrum per requested line, in request order; absent when `lines` was not sent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_spectra: Option<Vec<LineSpectrum>>,
}

pub(crate) async fn resolve_snapshot_for_request(
    state: &AppState,
    object_id: Option<String>,
    scale: Option<String>,
    suite: Option<String>,
    box_size: Option<f64>,
) -> Result<(Arc<LoadedSnapshot>, String), Box<Response>> {
    if let Some(oid) = object_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let loaded = state
            .get_or_build_object_snapshot_async(oid, scale.as_deref(), suite.as_deref(), box_size)
            .await;
        return Ok((loaded, "rust-object-local".to_string()));
    }

    let loaded_opt = state.loaded.read().ok().and_then(|g| g.clone());
    match loaded_opt {
        Some(loaded) => Ok((loaded, "rust-loaded".to_string())),
        None => Err(Box::new(
            (
                StatusCode::PRECONDITION_FAILED,
                Json(serde_json::json!({
                    "error": "No snapshot loaded. Call POST /api/snapshot/open first or pass object_id."
                })),
            )
                .into_response(),
        )),
    }
}

pub(crate) fn validate_ray_spec(ray: &RaySpec) -> Result<(), String> {
    if !ray.origin_kpc.iter().all(|v| v.is_finite()) {
        return Err("ray.origin_kpc must contain finite coordinates".to_string());
    }
    if !ray.direction.iter().all(|v| v.is_finite()) {
        return Err("ray.direction must contain finite components".to_string());
    }
    let dir_norm =
        (ray.direction[0].powi(2) + ray.direction[1].powi(2) + ray.direction[2].powi(2)).sqrt();
    if !dir_norm.is_finite() || dir_norm <= 1e-12 {
        return Err("ray.direction must be non-zero with finite magnitude".to_string());
    }
    if !ray.length_kpc.is_finite() || ray.length_kpc <= 0.0 {
        return Err(format!(
            "ray.length_kpc must be a finite positive number, got {}",
            ray.length_kpc
        ));
    }
    if let Some(step) = ray.step_kpc {
        if !step.is_finite() || step <= 0.0 {
            return Err(format!(
                "ray.step_kpc must be a finite positive number, got {step}"
            ));
        }
    }
    if let Some(n) = ray.num_samples {
        if n == 0 || n > cgs_core::raycast::MAX_FIXED_STEPS {
            return Err(format!(
                "ray.num_samples must be in 1..={}",
                cgs_core::raycast::MAX_FIXED_STEPS
            ));
        }
    }
    if let Some(z) = ray.redshift {
        if !z.is_finite() || z < 0.0 {
            return Err(format!(
                "ray.redshift must be a finite non-negative number, got {z}"
            ));
        }
    }
    Ok(())
}

pub(crate) fn validate_synthesis_config(synth: &SynthesisConfig) -> Result<(), String> {
    if synth.num_pixels == 0 {
        return Err("synthesis.num_pixels must be >= 1".to_string());
    }
    if !synth.v_min_kms.is_finite() || !synth.v_max_kms.is_finite() {
        return Err("synthesis.v_min_kms and synthesis.v_max_kms must be finite".to_string());
    }
    let span = synth.v_max_kms - synth.v_min_kms;
    if !span.is_finite() || synth.v_min_kms >= synth.v_max_kms {
        return Err(format!(
            "synthesis.v_min_kms ({}) must be strictly less than synthesis.v_max_kms ({}) with a finite span",
            synth.v_min_kms, synth.v_max_kms
        ));
    }
    if !synth.b_turb_kms.is_finite() || synth.b_turb_kms < 0.0 {
        return Err(format!(
            "synthesis.b_turb_kms must be a finite non-negative number, got {}",
            synth.b_turb_kms
        ));
    }
    for (name, opt_r) in [
        ("synthesis.resolving_power", synth.resolving_power),
        ("synthesis.resolving_power_euv", synth.resolving_power_euv),
        ("synthesis.resolving_power_xray", synth.resolving_power_xray),
    ] {
        if let Some(r) = opt_r {
            if !r.is_finite() || r <= 0.0 {
                return Err(format!("{name} must be a finite positive number, got {r}"));
            }
        }
    }
    if let Some(snr) = synth.snr {
        if !snr.is_finite() || snr < 0.0 {
            return Err(format!(
                "synthesis.snr must be a finite non-negative number, got {snr}"
            ));
        }
    }
    if !synth.redshift.is_finite() || synth.redshift < 0.0 {
        return Err(format!(
            "synthesis.redshift must be a finite non-negative number, got {}",
            synth.redshift
        ));
    }
    Ok(())
}

pub(crate) fn validate_attribution_request(attr: &AttributionRequest) -> Result<(), String> {
    if !attr.v_lo_kms.is_finite() || !attr.v_hi_kms.is_finite() {
        return Err("attribution.v_lo_kms and attribution.v_hi_kms must be finite".to_string());
    }
    let span = attr.v_hi_kms - attr.v_lo_kms;
    if !span.is_finite() || span.abs() <= f64::EPSILON {
        return Err(format!(
            "attribution.v_lo_kms ({}) and attribution.v_hi_kms ({}) must define a finite non-empty window",
            attr.v_lo_kms, attr.v_hi_kms
        ));
    }
    Ok(())
}

pub(crate) async fn ray_cast_handler(
    State(state): State<AppState>,
    Query(q): Query<RayCastQuery>,
    headers: HeaderMap,
    Json(mut req): Json<RayCastApiRequest>,
) -> Response {
    let bad = |msg: String| {
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response()
    };

    if let Err(msg) = validate_ray_spec(&req.ray) {
        return bad(msg);
    }
    if let Err(msg) = validate_synthesis_config(&req.synthesis) {
        return bad(msg);
    }
    if let Err(msg) = validate_box_size(req.box_size) {
        return bad(msg);
    }
    if let Some(ref attr) = req.attribution {
        if let Err(msg) = validate_attribution_request(attr) {
            return bad(msg);
        }
    }

    // Same upper bound as GET; attribution synthesizes once per cell, so cost scales with n_pix.
    req.synthesis.num_pixels = req.synthesis.num_pixels.min(MAX_NUM_PIXELS);
    let model = match resolve_ionization_model(q.model.as_deref().or(req.model.as_deref())) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    let hi_model = match resolve_hi_model(q.hi_model.as_deref().or(req.hi_model.as_deref())) {
        Ok(h) => h,
        Err(resp) => return *resp,
    };
    let spice = match absorbers_for(req.include_absorbers, req.spice) {
        Ok(s) => s,
        Err(resp) => return *resp,
    };
    let lines =
        match resolve_requested_lines(req.lines.as_deref(), req.line_list.as_deref(), model) {
            Ok(l) => l,
            Err(resp) => return *resp,
        };
    let (loaded, source) = match resolve_snapshot_for_request(
        &state,
        req.object_id,
        req.scale,
        req.suite,
        req.box_size,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let gas_kernel = loaded.snapshot.meta.gas_kernel.as_ref();
    let estimator = match resolve_estimator(req.estimator.as_deref(), gas_kernel, req.ray.step_kpc.is_some()) {
        Ok(e) => e,
        Err(resp) => return *resp,
    };
    let counters = state.counters.clone();
    let load_sampling = state.load_sampling_of(&loaded, false);
    let cancelled = Arc::new(AtomicBool::new(false));
    let _cancel_on_drop = CancelOnDrop(Arc::clone(&cancelled));
    #[cfg(test)]
    let test_gate = state
        .ray_cast_test_gate
        .lock()
        .ok()
        .and_then(|mut g| g.take());
    let res = tokio::task::spawn_blocking(move || {
        #[cfg(test)]
        let _worker_done_guard = test_gate
            .as_ref()
            .map(|g| NotifyOnDrop(Arc::clone(&g.worker_done)));
        if cancelled.load(Ordering::Acquire) {
            return None;
        }
        let t_total = std::time::Instant::now();
        let mut rc: RayCastResult = loaded
            .index
            .cast_ray_with_estimator(&loaded.snapshot, &req.ray, hi_model, estimator);
        if cancelled.load(Ordering::Acquire) {
            return None;
        }
        let z_red = req.ray.redshift.unwrap_or(loaded.snapshot.meta.redshift);
        apply_ionization_model_to_raycast(&mut rc, &loaded.snapshot, z_red, model, hi_model);
        #[cfg(test)]
        if let Some(ref gate) = test_gate {
            gate.entered_before_synthesis.notify_one();
            if let Ok(mut rx_guard) = gate.release_rx.lock() {
                if let Some(rx) = rx_guard.take() {
                    let _ = rx.recv();
                }
            }
        }
        if cancelled.load(Ordering::Acquire) {
            return None;
        }
        #[cfg(test)]
        if let Some(ref gate) = test_gate {
            gate.synthesis_reached.store(true, Ordering::Release);
        }
        let t_voigt = std::time::Instant::now();
        let mut synthesis = req.synthesis.clone();
        if !(synthesis.redshift.is_finite() && synthesis.redshift > 0.0) && z_red.is_finite() && z_red > 0.0 {
            synthesis.redshift = z_red;
        }
        let raw_spectra = synthesize_all_16_ions(&rc.samples, &synthesis);
        let line_spectra = synthesize_requested_lines(
            lines.as_ref(),
            model,
            &rc.samples,
            &loaded.snapshot,
            z_red,
            &synthesis,
            (req.include_flux_true, req.include_flux_lsf),
        );
        let spectra = attach_kinematics(raw_spectra, &synthesis);
        let spec_refs: Vec<&IonSpectrum> = spectra.iter().map(|s| &s.spectrum).collect();
        let kin_refs: Vec<&SpectrumKinematics> =
            spectra.iter().map(|s| &s.kinematics).collect();
        let mut diag = flag_sightline_anomalies_with_model(
            &loaded.snapshot,
            &rc.samples,
            &spec_refs,
            Some(&kin_refs),
            req.ray.redshift,
            model,
        );
        diag.provenance.column_estimator = rc.estimator.id.clone();
        let attribution = req.attribution.as_ref().map(|a| {
            a.run(&rc.samples, &req.synthesis)
        });
        let voigt_ms = t_voigt.elapsed().as_secs_f64() * 1000.0;
        let total_ms = t_total.elapsed().as_secs_f64() * 1000.0;

        counters.set_last_raycast_ms(rc.elapsed_ms);
        counters.set_last_voigt_ms(voigt_ms);
        counters.add_raycasts(1);

        let mut spectra = spectra;
        trim_unrequested_flux_arrays(&mut spectra, req.include_flux_true, req.include_flux_lsf);
        let mut anomalies = diag.anomalies;
        let absorbers = spice.map(|cfg| {
            let report = spice_extract_ions_with_report(&rc.samples, &ALL_IONS, &cfg);
            if let Some(flag) =
                spice_non_finite_anomaly(report.non_finite_cells_skipped, cfg.non_finite_cells)
            {
                anomalies.push(flag);
            }
            report.absorbers
        });
        let snapshot_source = loaded.source.clone();
        let synthetic = loaded.snapshot.meta.format == cgs_core::SimFormat::Synthetic;
        Some(RayCastApiResponse {
            source,
            snapshot_source,
            synthetic,
            data_provenance: data_provenance(synthetic),
            model: model.id(),
            model_label: model.label(),
            hi_source: loaded.snapshot.hi_source_for(hi_model),
            cold_phase: loaded.snapshot.cold_phase(),
            estimator: rc.estimator.clone(),
            abundance_source: loaded.snapshot.abundance_source(),
            raycast_ms: rc.elapsed_ms,
            voigt_ms,
            total_ms,
            total_nh_cm2: rc.total_nh_cm2,
            column_densities_cm2: rc.column_densities_cm2,
            num_cells_intersected: rc.samples.len(),
            absorbers,
            samples: if req.include_samples {
                rc.samples
            } else {
                Vec::new()
            },
            los_profile: rc.los_profile,
            spectra,
            provenance: Some(diag.provenance),
            load_sampling,
            anomalies,
            multi_messenger: Some(rc.multi_messenger),
            attribution,
            noise_seed: req.synthesis.noise_seed.to_string(),
            line_spectra,
        })
    })
    .await;

    match res {
        Ok(Some(payload)) => crate::binary_payload::respond(&headers, payload),
        // Only reachable after the client went away; nobody reads this response.
        Ok(None) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Raycast worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// Request payload for `POST /api/raycast/compound`.
#[derive(Debug, Deserialize)]
pub struct CompoundRayCastApiRequest {
    pub origin_kpc: [f64; 3],
    pub direction: [f64; 3],
    pub total_length_kpc: f64,
    #[serde(default)]
    pub z_start: Option<f64>,
    #[serde(default)]
    pub hubble_flow: bool,
    #[serde(default)]
    pub include_samples: bool,
    #[serde(default)]
    pub include_spectra: bool,
    #[serde(default = "default_true")]
    pub include_flux_true: bool,
    #[serde(default = "default_true")]
    pub include_flux_lsf: bool,
    #[serde(default)]
    pub synthesis: SynthesisConfig,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub hi_model: Option<String>,
    /// Sightline estimator: `auto` (default), `kernel` or `nearest_cell`.
    #[serde(default)]
    pub estimator: Option<String>,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
}

/// JSON response payload for `POST /api/raycast/compound`.
#[derive(Debug, Serialize)]
pub struct CompoundRayCastApiResponse {
    pub source: String,
    pub snapshot_source: String,
    pub synthetic: bool,
    pub model: &'static str,
    pub model_label: &'static str,
    /// Where H I comes from (`snapshot_x_HI`, `cloudy_table` or `eeos_sh03_br06`).
    pub hi_source: &'static str,
    /// The star-forming gas rule the cells follow (`GasSnapshot::cold_phase`).
    pub cold_phase: String,
    /// Estimator of the path elements, with the smoothing kernel of particle data.
    pub estimator: EstimatorRecord,
    /// Where metal abundances come from (`tracked_element_fractions` or `solar_scaled_Z`).
    pub abundance_source: &'static str,
    pub z_start: f64,
    pub z_end: f64,
    pub delta_z: f64,
    pub delta_x: f64,
    pub total_length_kpc: f64,
    pub covered_length_kpc: f64,
    pub box_size_kpc: f64,
    pub box_origin_kpc: [f64; 3],
    /// False for crops, cutouts and object halos: the ray is one chord through the data, never tiled.
    pub periodic: bool,
    pub n_wraps: usize,
    pub hubble_flow: bool,
    /// True when the ray stopped short of the request (lookback horizon or segment cap).
    pub truncated: bool,
    /// Notes on truncation, a refused periodic flag, or `z_start` differing from the snapshot redshift.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    pub segments: Vec<cgs_core::CompoundRaySegment>,
    pub num_cells_intersected: usize,
    pub total_nh_cm2: f64,
    pub column_densities_cm2: [f64; 16],
    pub multi_messenger: cgs_core::MultiMessengerIntegrals,
    pub los_profile: Vec<cgs_core::LosSample>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub samples: Vec<cgs_core::RayCellSample>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub sample_redshifts: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spectra: Option<Vec<IonSpectrumWithKinematics>>,
    /// Same capsule as `/api/ray/cast`, with CLOUDY LUT clamping judged at each sample's `z(s)`.
    pub provenance: ProvenanceCapsule,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub anomalies: Vec<AnomalyFlag>,
    /// Cosmology used for `z(s)`, `delta_x` and the Hubble flow.
    pub cosmology: cgs_core::cosmology::FlatLcdmCosmology,
    pub elapsed_ms: f64,
}

pub(crate) async fn compound_ray_cast_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<RayCastQuery>,
    Json(mut req): Json<CompoundRayCastApiRequest>,
) -> Response {
    let bad = |msg: String| {
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response()
    };

    if !req.origin_kpc.iter().all(|v| v.is_finite()) {
        return bad("origin_kpc must contain finite coordinates".to_string());
    }
    if !req.direction.iter().all(|v| v.is_finite()) {
        return bad("direction must contain finite components".to_string());
    }
    let dir_norm = (req.direction[0].powi(2)
        + req.direction[1].powi(2)
        + req.direction[2].powi(2))
    .sqrt();
    if !dir_norm.is_finite() || dir_norm <= 1e-12 {
        return bad("direction must be non-zero with finite magnitude".to_string());
    }
    if !req.total_length_kpc.is_finite()
        || req.total_length_kpc <= 0.0
        || req.total_length_kpc > 500_000.0
    {
        return bad(format!(
            "total_length_kpc must be finite in (0, 500000], got {}",
            req.total_length_kpc
        ));
    }
    if let Some(z) = req.z_start {
        if !z.is_finite() || !(0.0..=20.0).contains(&z) {
            return bad(format!("z_start must be finite in [0, 20], got {z}"));
        }
    }
    if let Err(msg) = validate_synthesis_config(&req.synthesis) {
        return bad(msg);
    }
    if let Err(msg) = validate_box_size(req.box_size) {
        return bad(msg);
    }

    req.synthesis.num_pixels = req.synthesis.num_pixels.min(MAX_NUM_PIXELS);
    let model = match resolve_ionization_model(q.model.as_deref().or(req.model.as_deref())) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    let hi_model = match resolve_hi_model(q.hi_model.as_deref().or(req.hi_model.as_deref())) {
        Ok(h) => h,
        Err(resp) => return *resp,
    };

    let (loaded, source) = match resolve_snapshot_for_request(
        &state,
        req.object_id,
        req.scale,
        req.suite,
        req.box_size,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let estimator = match resolve_estimator(req.estimator.as_deref(), loaded.snapshot.meta.gas_kernel.as_ref(), false) {
        Ok(e) => e,
        Err(resp) => return *resp,
    };
    const MAX_COMPOUND_SERIALIZED_SAMPLES: usize = 50_000;
    let periodic_box_kpc = cgs_core::raycast::periodic_box_size_kpc(&loaded.snapshot, &loaded.index);
    if !periodic_box_kpc.is_finite() || periodic_box_kpc <= 0.0 {
        return bad("Snapshot has invalid periodic box_size_kpc".to_string());
    }
    let z0 = req.z_start.unwrap_or(loaded.snapshot.meta.redshift).max(0.0);
    let cosmo = loaded.snapshot.meta.cosmology_or_planck18();
    let z_snap = loaded.snapshot.meta.redshift;
    let effective_length_kpc = cgs_core::raycast::effective_compound_ray_length_kpc(
        cosmo,
        z0,
        z_snap,
        req.total_length_kpc,
    );
    let effective_wraps = effective_length_kpc / periodic_box_kpc;
    let periodic =
        cgs_core::raycast::verified_periodic_box(&loaded.snapshot, &loaded.index).is_some();
    if periodic && effective_wraps > cgs_core::raycast::MAX_COMPOUND_RAY_BOX_WRAPS as f64 {
        return bad(format!(
            "effective_length_kpc / box_size_kpc ({effective_wraps:.1}) exceeds maximum allowed {} wraps",
            cgs_core::raycast::MAX_COMPOUND_RAY_BOX_WRAPS
        ));
    }
    // Keep z(s) inside the same [0, 20] range the request accepts for z_start; beyond it the ray
    // runs toward the horizon (z ~ 10^3), far outside every ionization table.
    if periodic {
        let z_end =
            cgs_core::raycast::compound_ray_z_end(cosmo, z0, z_snap, effective_length_kpc);
        if z_end.is_nan() || z_end > 20.0 {
            return bad(format!(
                "the ray would reach z = {z_end:.2}, past z = 20; shorten total_length_kpc or lower z_start"
            ));
        }
    }

    let counters = state.counters.clone();
    let cancelled = Arc::new(AtomicBool::new(false));
    let _cancel_on_drop = CancelOnDrop(Arc::clone(&cancelled));
    let res = tokio::task::spawn_blocking(move || {
        if cancelled.load(Ordering::Acquire) {
            return None;
        }
        let t_total = std::time::Instant::now();
        let mut compound = cgs_core::raycast::cast_compound_periodic_ray_cancellable(
            &loaded.snapshot,
            &loaded.index,
            req.origin_kpc,
            req.direction,
            req.total_length_kpc,
            z0,
            req.hubble_flow,
            estimator,
            Some(&cancelled),
        )?;
        if cancelled.load(Ordering::Acquire) {
            return None;
        }
        if model != IonizationModel::default() || hi_model != cgs_core::HiModel::Snapshot {
            // Re-evaluate per-sample ion densities at each sample's local z(s) under active model
            let mut cols = [0.0_f64; 16];
            for (sample, &z_cell) in compound
                .ray
                .samples
                .iter_mut()
                .zip(compound.sample_redshifts.iter())
            {
                if cancelled.load(Ordering::Acquire) {
                    return None;
                }
                let mut dens = cgs_core::all_16_ion_densities_with_model(
                    sample.nh_cm3,
                    sample.temp_k,
                    sample.z_zsun,
                    z_cell,
                    model,
                );
                loaded.snapshot.apply_hi_model(sample.cell_index, &mut dens, hi_model);
                loaded.snapshot.apply_tracked_abundances(sample.cell_index, &mut dens);
                sample.ion_densities = dens;
                let dl_cm = sample.dl_kpc * 3.085_677_581_491_367e21;
                for i in 0..16 {
                    cols[i] += dens[i] * dl_cm;
                }
            }
            compound.ray.column_densities_cm2 = cols;
        }
        if cancelled.load(Ordering::Acquire) {
            return None;
        }

        let spectra = if req.include_spectra {
            let raw = synthesize_all_16_ions(&compound.ray.samples, &req.synthesis);
            Some(attach_kinematics(raw, &req.synthesis))
        } else {
            None
        };
        let mut diag = {
            let spec_refs: Vec<&IonSpectrum> =
                spectra.iter().flatten().map(|s| &s.spectrum).collect();
            let kin_refs: Vec<&SpectrumKinematics> =
                spectra.iter().flatten().map(|s| &s.kinematics).collect();
            flag_compound_ray_anomalies_with_model(
                &loaded.snapshot,
                &compound.ray.samples,
                &compound.sample_redshifts,
                &spec_refs,
                Some(&kin_refs),
                compound.z_start,
                model,
            )
        };
        diag.provenance.column_estimator = compound.ray.estimator.id.clone();

        let elapsed_ms = t_total.elapsed().as_secs_f64() * 1000.0;
        counters.set_last_raycast_ms(compound.elapsed_ms);
        counters.add_raycasts(1);

        let num_cells_intersected = compound.ray.samples.len();
        let (mut samples, mut sample_redshifts) = if req.include_samples {
            (compound.ray.samples, compound.sample_redshifts)
        } else {
            (Vec::new(), Vec::new())
        };
        if samples.len() > MAX_COMPOUND_SERIALIZED_SAMPLES {
            samples.truncate(MAX_COMPOUND_SERIALIZED_SAMPLES);
            sample_redshifts.truncate(MAX_COMPOUND_SERIALIZED_SAMPLES);
        }

        let snapshot_source = loaded.source.clone();
        let synthetic = loaded.snapshot.meta.format == cgs_core::SimFormat::Synthetic;
        let mut spectra = spectra;
        if let Some(ref mut list) = spectra {
            trim_unrequested_flux_arrays(list, req.include_flux_true, req.include_flux_lsf);
        }
        Some(CompoundRayCastApiResponse {
            source,
            snapshot_source,
            synthetic,
            model: model.id(),
            model_label: model.label(),
            hi_source: loaded.snapshot.hi_source_for(hi_model),
            cold_phase: loaded.snapshot.cold_phase(),
            estimator: compound.ray.estimator.clone(),
            abundance_source: loaded.snapshot.abundance_source(),
            z_start: compound.z_start,
            z_end: compound.z_end,
            delta_z: compound.delta_z,
            delta_x: compound.delta_x,
            total_length_kpc: compound.total_length_kpc,
            covered_length_kpc: compound.covered_length_kpc,
            box_size_kpc: compound.box_size_kpc,
            box_origin_kpc: compound.box_origin_kpc,
            periodic: compound.periodic,
            n_wraps: compound.n_wraps,
            hubble_flow: compound.hubble_flow,
            truncated: compound.truncated,
            warnings: compound.warnings,
            segments: compound.segments,
            num_cells_intersected,
            total_nh_cm2: compound.ray.total_nh_cm2,
            column_densities_cm2: compound.ray.column_densities_cm2,
            multi_messenger: compound.ray.multi_messenger,
            los_profile: compound.ray.los_profile,
            samples,
            sample_redshifts,
            spectra,
            provenance: diag.provenance,
            anomalies: diag.anomalies,
            cosmology: compound.cosmology,
            elapsed_ms,
        })
    })
    .await;

    match res {
        Ok(Some(payload)) => crate::binary_payload::respond(&headers, payload),
        Ok(None) => StatusCode::REQUEST_TIMEOUT.into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Compound raycast worker failed: {e}")
            })),
        )
            .into_response(),
    }
}

fn default_roi_bins() -> usize {
    28
}

fn default_bundle_grid_n() -> usize {
    3
}

fn default_bundle_ion() -> String {
    "OVI".to_string()
}

fn default_bundle_log_n_thresh() -> f64 {
    13.5
}

fn parse_ion_id(raw: &str) -> Option<IonId> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let first_tok = trimmed.split_whitespace().next().unwrap_or(trimmed);
    let compact: String = first_tok
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase();
    let full_compact: String = trimmed
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase();

    for &ion in &ALL_IONS {
        let spec = ion.spec();
        let name_low = spec.name.to_ascii_lowercase();
        let label_compact: String = spec
            .label
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
            .to_ascii_lowercase();
        if compact == name_low || full_compact == name_low || full_compact == label_compact {
            return Some(ion);
        }
    }
    None
}

pub(crate) async fn resolve_snapshot_or_default(
    state: &AppState,
    object_id: Option<String>,
    scale: Option<String>,
    suite: Option<String>,
    box_size: Option<f64>,
) -> Result<(Arc<LoadedSnapshot>, String), Box<Response>> {
    if object_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_some()
    {
        return resolve_snapshot_for_request(state, object_id, scale, suite, box_size).await;
    }
    if let Some(loaded) = state.loaded.read().ok().and_then(|g| g.clone()) {
        return Ok((loaded, "rust-loaded".to_string()));
    }
    resolve_snapshot_for_request(
        state,
        Some("cgm-488530".to_string()),
        scale.or_else(|| Some("CGM".to_string())),
        suite,
        box_size,
    )
    .await
}

/// ROI payload plus where its cells came from. `resolve_snapshot_or_default` never fails (it
/// synthesizes a snapshot for catalog ids and empty servers), so clients gate on `synthetic`.
#[derive(Debug, Serialize)]
pub(crate) struct WithSnapshotProvenance<T: Serialize> {
    #[serde(flatten)]
    pub inner: T,
    pub snapshot_source: String,
    pub synthetic: bool,
}

pub(crate) fn with_snapshot_provenance<T: Serialize>(
    inner: T,
    loaded: &LoadedSnapshot,
) -> WithSnapshotProvenance<T> {
    WithSnapshotProvenance {
        inner,
        snapshot_source: loaded.source.clone(),
        synthetic: loaded.snapshot.meta.format == cgs_core::SimFormat::Synthetic,
    }
}

#[derive(Debug, Deserialize)]
pub struct RoiHistogramApiRequest {
    #[serde(default)]
    pub roi: Option<RoiBox>,
    #[serde(default = "default_roi_bins")]
    pub n_bins: usize,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
}

pub(crate) async fn roi_histogram_handler(
    State(state): State<AppState>,
    Json(req): Json<RoiHistogramApiRequest>,
) -> Response {
    if let Err(msg) = validate_box_size(req.box_size) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response();
    }
    if let Some(ref raw_roi) = req.roi {
        if !raw_roi.is_valid() {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "Invalid ROI box: coordinates and depth fractions must be finite with non-zero area and depth span."
                })),
            )
                .into_response();
        }
    }

    let (loaded, _source) = match resolve_snapshot_or_default(
        &state,
        req.object_id,
        req.scale,
        req.suite,
        req.box_size,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let n_bins = req.n_bins.clamp(4, 128);
    let center = loaded.snapshot.effective_center_kpc();
    let half_default = (loaded.snapshot.effective_half_span_kpc(center) * 0.5).max(1.0);
    let roi = req
        .roi
        .unwrap_or(RoiBox {
            x0_kpc: -half_default,
            y0_kpc: -half_default,
            x1_kpc: half_default,
            y1_kpc: half_default,
            depth_start_frac: 0.0,
            depth_end_frac: 1.0,
        })
        .normalized();

    let res = tokio::task::spawn_blocking(move || {
        let hist: RoiHistogramResult =
            extract_roi_3d_histogram_from_snapshot(&loaded.snapshot, &roi, n_bins);
        with_snapshot_provenance(hist, &loaded)
    })
    .await;

    match res {
        Ok(payload) => (StatusCode::OK, Json(payload)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("ROI histogram worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct RayBundleApiRequest {
    #[serde(default)]
    pub roi: Option<RoiBox>,
    #[serde(default = "default_bundle_grid_n", alias = "nlin")]
    pub grid_n: usize,
    #[serde(default = "default_bundle_ion")]
    pub ion: String,
    #[serde(default = "default_bundle_log_n_thresh")]
    pub log_n_thresh: f64,
    #[serde(default)]
    pub synthesis: Option<SynthesisConfig>,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    /// Optional CLOUDY ionization grid (`c23-fg20` default, or `c17-fg11`).
    #[serde(default)]
    pub model: Option<String>,
}

pub(crate) async fn ray_bundle_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<RayBundleApiRequest>,
) -> Response {
    let Some(ion_id) = parse_ion_id(&req.ion) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unknown ion '{}'. Supported: HI, OI, MgII, FeII, SiII, CII, SiIII, CIII, SiIV, CIV, NV, OVI, NeVIII, OVII, OVIII, FeXVII",
                    crate::api_helpers::truncate_error_value(&req.ion, 64)
                ),
            })),
        )
            .into_response();
    };
    let model = match resolve_ionization_model(req.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    if let Err(msg) = validate_box_size(req.box_size) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response();
    }
    if !req.log_n_thresh.is_finite() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("log_n_thresh must be a finite number, got {}", req.log_n_thresh),
            })),
        )
            .into_response();
    }
    if let Some(ref synth) = req.synthesis {
        if let Err(msg) = validate_synthesis_config(synth) {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    }
    if let Some(ref raw_roi) = req.roi {
        if !raw_roi.is_valid() {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "Invalid ROI box: coordinates and depth fractions must be finite with non-zero area and depth span."
                })),
            )
                .into_response();
        }
    }

    let (loaded, _source) = match resolve_snapshot_or_default(
        &state,
        req.object_id,
        req.scale,
        req.suite,
        req.box_size,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let grid_n = req.grid_n.clamp(1, 12);
    let log_n_thresh = req.log_n_thresh;
    let center = loaded.snapshot.effective_center_kpc();
    let half_default = (loaded.snapshot.effective_half_span_kpc(center) * 0.5).max(1.0);
    let roi = req
        .roi
        .unwrap_or(RoiBox {
            x0_kpc: -half_default,
            y0_kpc: -half_default,
            x1_kpc: half_default,
            y1_kpc: half_default,
            depth_start_frac: 0.0,
            depth_end_frac: 1.0,
        })
        .normalized();
    let mut cfg = req.synthesis.unwrap_or_default();
    cfg.num_pixels = cfg.num_pixels.min(MAX_NUM_PIXELS);
    let counters = state.counters.clone();

    let res = tokio::task::spawn_blocking(move || {
        let bundle: RayBundleResult = cast_ion_bundle_from_snapshot_with_model(
            &loaded.snapshot,
            &loaded.index,
            &roi,
            grid_n,
            ion_id,
            log_n_thresh,
            &cfg,
            model,
        );
        counters.add_raycasts((grid_n * grid_n) as u64);
        with_snapshot_provenance(bundle, &loaded)
    })
    .await;

    match res {
        Ok(payload) => crate::binary_payload::respond(&headers, payload),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Ray bundle worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct SpectrumQueryRequest {
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    #[serde(default = "default_impact_b")]
    pub impact_b: f64,
    #[serde(default = "default_azimuth")]
    pub azimuth_deg: f64,
    #[serde(default = "default_inclination")]
    pub inclination_deg: f64,
    #[serde(default = "default_ray_samples")]
    pub num_samples: usize,
    #[serde(default)]
    pub v_min_kms: Option<f64>,
    #[serde(default)]
    pub v_max_kms: Option<f64>,
    #[serde(default)]
    pub num_pixels: Option<usize>,
    #[serde(default)]
    pub b_turb_kms: Option<f64>,
    #[serde(default)]
    pub resolving_power: Option<f64>,
    #[serde(default)]
    pub lsf: Option<cgs_core::cos_lsf::CosLsf>,
    #[serde(default, alias = "redshift")]
    pub z_obs: Option<f64>,
    #[serde(default)]
    pub snr: Option<f64>,
    #[serde(default)]
    pub run_voigt_fit: Option<bool>,
    #[serde(default = "default_true")]
    pub include_samples: bool,
    #[serde(default = "default_true")]
    pub include_flux_true: bool,
    #[serde(default = "default_true")]
    pub include_flux_lsf: bool,
    #[serde(default)]
    pub remote_hf: Option<bool>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub hi_model: Option<String>,
    /// Sightline estimator: `auto` (default), `kernel` or `nearest_cell`.
    #[serde(default)]
    pub estimator: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SpectrumPostRequest {
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    #[serde(default)]
    pub ray: Option<RaySpec>,
    #[serde(default = "default_impact_b")]
    pub impact_b: f64,
    #[serde(default = "default_azimuth")]
    pub azimuth_deg: f64,
    #[serde(default = "default_inclination")]
    pub inclination_deg: f64,
    #[serde(default = "default_ray_samples")]
    pub num_samples: usize,
    #[serde(default)]
    pub synthesis: Option<SynthesisConfig>,
    #[serde(default = "default_true")]
    pub include_samples: bool,
    #[serde(default = "default_true")]
    pub include_flux_true: bool,
    #[serde(default = "default_true")]
    pub include_flux_lsf: bool,
    #[serde(default)]
    pub remote_hf: Option<bool>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub hi_model: Option<String>,
    /// Sightline estimator: `auto` (default), `kernel` or `nearest_cell`.
    #[serde(default)]
    pub estimator: Option<String>,
    /// Optional optical-depth attribution of one ion over a velocity window. Forces local
    /// synthesis: `remote_hf` is ignored when this is set.
    #[serde(default)]
    pub attribution: Option<AttributionRequest>,
    #[serde(default)]
    pub include_absorbers: bool,
    #[serde(default)]
    pub spice: Option<SpiceConfig>,
}

/// Upper bound on a request's `synthesis.num_pixels` (spectrum, ray cast, ray bundle, Trident load).
pub(crate) const MAX_NUM_PIXELS: usize = 4096;

/// Which ion and velocity window to trace back to ray cells.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AttributionRequest {
    pub ion: cgs_core::IonId,
    pub v_lo_kms: f64,
    pub v_hi_kms: f64,
    /// Also return each top cell's own tau profile over the window (for the cell contribution view).
    #[serde(default)]
    pub cell_profiles: bool,
}

impl AttributionRequest {
    pub(crate) fn run(
        &self,
        samples: &[cgs_core::RayCellSample],
        cfg: &cgs_core::SynthesisConfig,
    ) -> cgs_core::tau_attribution::TauAttribution {
        cgs_core::tau_attribution::attribute_tau_with_profiles(
            self.ion,
            samples,
            cfg,
            self.v_lo_kms,
            self.v_hi_kms,
            self.cell_profiles,
        )
    }
}

#[derive(Debug, Serialize)]
pub struct SpectrumApiResponse {
    pub object_id: String,
    pub scale: String,
    pub suite: String,
    pub box_size_kpc: f64,
    pub source: String,
    pub snapshot_source: String,
    pub synthetic: bool,
    /// `simulation_cells` or `procedural_stand_in`: what the spectra were cast on.
    pub data_provenance: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote_hf_fallback: Option<bool>,
    pub model: &'static str,
    pub model_label: &'static str,
    /// Where H I comes from (`snapshot_x_HI`, `cloudy_table` or `eeos_sh03_br06`).
    pub hi_source: &'static str,
    /// The star-forming gas rule the cells follow (`GasSnapshot::cold_phase`).
    pub cold_phase: String,
    /// Estimator of the path elements, with the smoothing kernel of particle data.
    pub estimator: EstimatorRecord,
    /// Where metal abundances come from (`tracked_element_fractions` or `solar_scaled_Z`).
    pub abundance_source: &'static str,
    pub raycast_ms: f64,
    pub voigt_ms: f64,
    pub total_ms: f64,
    pub total_nh_cm2: f64,
    pub column_densities_cm2: [f64; 16],
    pub num_cells_intersected: usize,
    pub samples: Vec<cgs_core::RayCellSample>,
    pub los_profile: Vec<LosSample>,
    pub spectra: Vec<IonSpectrumWithKinematics>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provenance: Option<ProvenanceCapsule>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub anomalies: Vec<AnomalyFlag>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub multi_messenger: Option<MultiMessengerIntegrals>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attribution: Option<cgs_core::tau_attribution::TauAttribution>,
    /// Base noise seed actually used, as a decimal string: u64 seeds overflow a JS number.
    pub noise_seed: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub absorbers: Option<Vec<Absorber>>,
}

fn default_impact_b() -> f64 {
    0.25
}

fn default_azimuth() -> f64 {
    25.0
}

fn default_inclination() -> f64 {
    60.0
}

fn default_ray_samples() -> usize {
    256
}

/// Default sightline length [kpc]: the per-scale preset (`2 R_vir` for CGM/ICM, one box crossing
/// for ISM/IGM, clamped to the box) when the scale is known and gives a positive length, otherwise
/// the historical `1.1 x box`.
pub(crate) fn default_ray_length_kpc(scale: &str, rvir_kpc: f64, box_size_kpc: f64) -> f64 {
    cgs_core::ScaleLinePreset::from_name(scale)
        .map(|p| p.sightline_length_kpc(rvir_kpc, box_size_kpc))
        .filter(|l| *l > 0.0)
        .unwrap_or_else(|| box_size_kpc.max(2e-3) * 1.1)
}

pub(crate) fn build_ray_from_angles(
    box_size_kpc: f64,
    length_kpc: f64,
    impact_b_frac: f64,
    azimuth_deg: f64,
    inclination_deg: f64,
    num_samples: usize,
) -> RaySpec {
    let phi = azimuth_deg.to_radians();
    let theta = inclination_deg.to_radians();
    let dx = theta.sin() * phi.cos();
    let dy = theta.cos();
    let dz = theta.sin() * phi.sin();

    let (rx, ry, rz) = if dy.abs() > 0.9 {
        (1.0, 0.0, 0.0)
    } else {
        (0.0, 1.0, 0.0)
    };
    let mut px = dy * rz - dz * ry;
    let mut py = dz * rx - dx * rz;
    let mut pz = dx * ry - dy * rx;
    let plen = (px * px + py * py + pz * pz).sqrt().max(1e-9);
    px /= plen;
    py /= plen;
    pz /= plen;

    let half_box = (box_size_kpc * 0.5).max(1e-3);
    let b_kpc = impact_b_frac.clamp(0.0, 1.5) * half_box * 0.85;
    let half_len = 0.5 * length_kpc;

    RaySpec {
        origin_kpc: [
            px * b_kpc - dx * half_len,
            py * b_kpc - dy * half_len,
            pz * b_kpc - dz * half_len,
        ],
        direction: [dx, dy, dz],
        length_kpc: half_len * 2.0,
        num_samples: Some(num_samples.clamp(32, 2048)),
        step_kpc: None,
        redshift: None,
        hubble_flow: false,
    }
}

async fn execute_spectrum_request(
    state: AppState,
    headers: HeaderMap,
    req: SpectrumPostRequest,
) -> Response {
    let bad = |msg: String| {
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response()
    };

    if let Some(ref ray) = req.ray {
        if let Err(msg) = validate_ray_spec(ray) {
            return bad(msg);
        }
    } else {
        if !req.impact_b.is_finite() || req.impact_b < 0.0 {
            return bad(format!(
                "impact_b must be a finite non-negative number, got {}",
                req.impact_b
            ));
        }
        if !req.azimuth_deg.is_finite() {
            return bad(format!(
                "azimuth_deg must be a finite number, got {}",
                req.azimuth_deg
            ));
        }
        if !req.inclination_deg.is_finite() {
            return bad(format!(
                "inclination_deg must be a finite number, got {}",
                req.inclination_deg
            ));
        }
        if req.num_samples == 0 {
            return bad("num_samples must be >= 1".to_string());
        }
    }
    if let Some(ref synth) = req.synthesis {
        if let Err(msg) = validate_synthesis_config(synth) {
            return bad(msg);
        }
    }
    if let Some(ref attr) = req.attribution {
        if let Err(msg) = validate_attribution_request(attr) {
            return bad(msg);
        }
    }
    if let Err(msg) = validate_box_size(req.box_size) {
        return bad(msg);
    }

    let model = match resolve_ionization_model(req.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    let hi_model = match resolve_hi_model(req.hi_model.as_deref()) {
        Ok(h) => h,
        Err(resp) => return *resp,
    };
    let spice = match absorbers_for(req.include_absorbers, req.spice) {
        Ok(s) => s,
        Err(resp) => return *resp,
    };
    let oid = req
        .object_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "cgm-488530".to_string());
    let scale_label = req
        .scale
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "CGM".to_string());
    let suite_label = req
        .suite
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Atlas".to_string());

    // Optional remote HF spectrum fetch if explicitly requested. The precomputed JSON has no
    // attribution, so an attribution request always synthesizes locally.
    let mut remote_hf_fallback = false;
    if req.remote_hf.unwrap_or(false) && req.attribution.is_none() {
        let rel = format!("spectra/{oid}.json");
        if let Some(bytes) = try_fetch_remote_hf_bytes(
            &state,
            Some(&scale_label),
            &rel,
            crate::routes_hosted::MAX_HOSTED_JSON_ASSET_BYTES,
        )
        .await
        {
            if let Ok(mut json_val) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                // Precomputed hosted spectra file: no cells were cast here, so say so explicitly.
                if let Some(obj) = json_val.as_object_mut() {
                    obj.insert(
                        "data_provenance".to_string(),
                        serde_json::Value::String("hosted_precomputed_spectra".to_string()),
                    );
                }
                return crate::binary_payload::respond(&headers, json_val);
            }
        }
        remote_hf_fallback = true;
    }

    let (loaded, source) = match resolve_snapshot_for_request(
        &state,
        Some(oid.clone()),
        Some(scale_label.clone()),
        Some(suite_label.clone()),
        req.box_size,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let box_size_kpc = loaded.snapshot.meta.box_size_kpc;
    let ray = req.ray.unwrap_or_else(|| {
        build_ray_from_angles(
            box_size_kpc,
            default_ray_length_kpc(&scale_label, loaded.snapshot.meta.rvir_kpc, box_size_kpc),
            req.impact_b,
            req.azimuth_deg,
            req.inclination_deg,
            req.num_samples,
        )
    });
    let gas_kernel = loaded.snapshot.meta.gas_kernel.as_ref();
    let estimator = match resolve_estimator(req.estimator.as_deref(), gas_kernel, ray.step_kpc.is_some()) {
        Ok(e) => e,
        Err(resp) => return *resp,
    };
    let mut synthesis = req.synthesis.unwrap_or_default();
    synthesis.num_pixels = synthesis.num_pixels.min(MAX_NUM_PIXELS);
    // Deterministic noise seed per object so repeated calls are bit-reproducible
    synthesis.noise_seed = GasSnapshot::hash_object_seed(&oid, &scale_label, &suite_label);

    let include_samples = req.include_samples;
    let include_flux_true = req.include_flux_true;
    let include_flux_lsf = req.include_flux_lsf;
    let attribution_req = req.attribution.clone();
    let counters = state.counters.clone();
    let cancelled = Arc::new(AtomicBool::new(false));
    let _cancel_on_drop = CancelOnDrop(Arc::clone(&cancelled));
    let res = tokio::task::spawn_blocking(move || {
        if cancelled.load(Ordering::Acquire) {
            return None;
        }
        let t_total = std::time::Instant::now();
        let mut rc: RayCastResult = loaded
            .index
            .cast_ray_with_estimator(&loaded.snapshot, &ray, hi_model, estimator);
        if cancelled.load(Ordering::Acquire) {
            return None;
        }
        let z_red = ray.redshift.unwrap_or(loaded.snapshot.meta.redshift);
        apply_ionization_model_to_raycast(&mut rc, &loaded.snapshot, z_red, model, hi_model);
        if cancelled.load(Ordering::Acquire) {
            return None;
        }
        let t_voigt = std::time::Instant::now();
        let mut synthesis = synthesis;
        if !(synthesis.redshift.is_finite() && synthesis.redshift > 0.0) && z_red.is_finite() && z_red > 0.0 {
            synthesis.redshift = z_red;
        }
        let spectra = attach_kinematics(synthesize_all_16_ions(&rc.samples, &synthesis), &synthesis);
        let spec_refs: Vec<&IonSpectrum> = spectra.iter().map(|s| &s.spectrum).collect();
        let kin_refs: Vec<&SpectrumKinematics> =
            spectra.iter().map(|s| &s.kinematics).collect();
        let mut diag = flag_sightline_anomalies_with_model(
            &loaded.snapshot,
            &rc.samples,
            &spec_refs,
            Some(&kin_refs),
            ray.redshift,
            model,
        );
        diag.provenance.column_estimator = rc.estimator.id.clone();
        let attribution = attribution_req.map(|a| {
            a.run(&rc.samples, &synthesis)
        });
        let voigt_ms = t_voigt.elapsed().as_secs_f64() * 1000.0;
        let total_ms = t_total.elapsed().as_secs_f64() * 1000.0;

        counters.set_last_raycast_ms(rc.elapsed_ms);
        counters.set_last_voigt_ms(voigt_ms);
        counters.add_raycasts(1);

        let mut spectra = spectra;
        trim_unrequested_flux_arrays(&mut spectra, include_flux_true, include_flux_lsf);
        let mut anomalies = diag.anomalies;
        let absorbers = spice.map(|cfg| {
            let report = spice_extract_ions_with_report(&rc.samples, &ALL_IONS, &cfg);
            if let Some(flag) =
                spice_non_finite_anomaly(report.non_finite_cells_skipped, cfg.non_finite_cells)
            {
                anomalies.push(flag);
            }
            report.absorbers
        });
        let snapshot_source = loaded.source.clone();
        let synthetic = loaded.snapshot.meta.format == cgs_core::SimFormat::Synthetic;
        Some(SpectrumApiResponse {
            absorbers,
            object_id: oid,
            scale: scale_label,
            suite: suite_label,
            box_size_kpc,
            source,
            snapshot_source,
            synthetic,
            data_provenance: data_provenance(synthetic),
            remote_hf_fallback: remote_hf_fallback.then_some(true),
            model: model.id(),
            model_label: model.label(),
            hi_source: loaded.snapshot.hi_source_for(hi_model),
            cold_phase: loaded.snapshot.cold_phase(),
            estimator: rc.estimator.clone(),
            abundance_source: loaded.snapshot.abundance_source(),
            raycast_ms: rc.elapsed_ms,
            voigt_ms,
            total_ms,
            total_nh_cm2: rc.total_nh_cm2,
            column_densities_cm2: rc.column_densities_cm2,
            num_cells_intersected: rc.samples.len(),
            samples: if include_samples {
                rc.samples
            } else {
                Vec::new()
            },
            los_profile: rc.los_profile,
            spectra,
            provenance: Some(diag.provenance),
            anomalies,
            multi_messenger: Some(rc.multi_messenger),
            attribution,
            noise_seed: synthesis.noise_seed.to_string(),
        })
    })
    .await;

    match res {
        Ok(Some(payload)) => crate::binary_payload::respond(&headers, payload),
        // Only reachable after the client went away; nobody reads this response.
        Ok(None) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Spectrum worker failed: {e}") })),
        )
            .into_response(),
    }
}

pub(crate) async fn spectrum_get_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<SpectrumQueryRequest>,
) -> Response {
    let bad = |msg: String| {
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response()
    };

    if !q.impact_b.is_finite() || q.impact_b < 0.0 {
        return bad(format!(
            "Query parameter 'impact_b' must be a finite non-negative number, got {}",
            q.impact_b
        ));
    }
    if !q.azimuth_deg.is_finite() {
        return bad(format!(
            "Query parameter 'azimuth_deg' must be finite, got {}",
            q.azimuth_deg
        ));
    }
    if !q.inclination_deg.is_finite() {
        return bad(format!(
            "Query parameter 'inclination_deg' must be finite, got {}",
            q.inclination_deg
        ));
    }
    if q.num_samples == 0 {
        return bad("Query parameter 'num_samples' must be >= 1".to_string());
    }
    if let Err(msg) = validate_box_size(q.box_size) {
        return bad(msg);
    }

    let mut synth = SynthesisConfig::default();
    if let Some(v) = q.v_min_kms {
        synth.v_min_kms = v;
    }
    if let Some(v) = q.v_max_kms {
        synth.v_max_kms = v;
    }
    if let Some(n) = q.num_pixels {
        if n == 0 {
            return bad("Query parameter 'num_pixels' must be >= 1".to_string());
        }
        synth.num_pixels = n.clamp(64, MAX_NUM_PIXELS);
    }
    if let Some(b) = q.b_turb_kms {
        synth.b_turb_kms = b;
    }
    if let Some(r) = q.resolving_power {
        synth.resolving_power = Some(r);
    }
    synth.lsf = q.lsf;
    if let Some(z) = q.z_obs {
        synth.redshift = z;
    }
    if let Some(snr) = q.snr {
        synth.snr = Some(snr);
    }
    if let Some(fit) = q.run_voigt_fit {
        synth.run_voigt_fit = fit;
    }
    if let Err(msg) = validate_synthesis_config(&synth) {
        return bad(msg);
    }

    let req = SpectrumPostRequest {
        object_id: q.object_id,
        scale: q.scale,
        suite: q.suite,
        box_size: q.box_size,
        ray: None,
        impact_b: q.impact_b,
        azimuth_deg: q.azimuth_deg,
        inclination_deg: q.inclination_deg,
        num_samples: q.num_samples,
        synthesis: Some(synth),
        include_samples: q.include_samples,
        include_flux_true: q.include_flux_true,
        include_flux_lsf: q.include_flux_lsf,
        remote_hf: q.remote_hf,
        model: q.model,
        hi_model: q.hi_model,
        estimator: q.estimator,
        attribution: None,
        include_absorbers: false,
        spice: None,
    };
    execute_spectrum_request(state, headers, req).await
}

pub(crate) async fn spectrum_post_handler(
    State(state): State<AppState>,
    Query(q): Query<RayCastQuery>,
    headers: HeaderMap,
    Json(mut req): Json<SpectrumPostRequest>,
) -> Response {
    if q.model.is_some() {
        req.model = q.model;
    }
    if q.hi_model.is_some() {
        req.hi_model = q.hi_model;
    }
    execute_spectrum_request(state, headers, req).await
}

#[cfg(test)]
mod wave72e_contract_tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use tower::ServiceExt;

    fn test_app() -> axum::Router {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w72e-spectra-contracts"),
        );
        build_router(state)
    }

    #[tokio::test]
    async fn spectrum_get_and_post_reject_nan_inf_and_invalid_ray_or_synthesis() {
        let app = test_app();

        // GET /api/spectrum with NaN / Inf / negative impact_b / invalid synthesis
        for uri in [
            "/api/spectrum?impact_b=NaN",
            "/api/spectrum?azimuth_deg=inf",
            "/api/spectrum?inclination_deg=-inf",
            "/api/spectrum?impact_b=-0.2",
            "/api/spectrum?num_samples=0",
            "/api/spectrum?num_pixels=0",
            "/api/spectrum?snr=-5",
            "/api/spectrum?snr=NaN",
            "/api/spectrum?resolving_power=-100",
            "/api/spectrum?b_turb_kms=-1",
            "/api/spectrum?v_min_kms=100&v_max_kms=-100",
            "/api/cloudy/ion-fractions?log_nh=-2.0&log_t=5.0&z=-0.5",
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().method("GET").uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 BAD_REQUEST for GET {uri}"
            );
        }

        // POST /api/spectrum with invalid ray, synthesis, or attribution
        for body in [
            r#"{"ray":{"origin_kpc":[0,0,0],"direction":[0,0,0],"length_kpc":100.0}}"#,
            r#"{"ray":{"origin_kpc":[0,0,0],"direction":[1,0,0],"length_kpc":-10.0}}"#,
            r#"{"ray":{"origin_kpc":[0,0,0],"direction":[1,0,0],"length_kpc":100.0,"redshift":-0.2}}"#,
            r#"{"ray":{"origin_kpc":[0,0,0],"direction":[1,0,0],"length_kpc":100.0,"num_samples":0}}"#,
            r#"{"synthesis":{"v_min_kms":500.0,"v_max_kms":-500.0,"num_pixels":100,"b_turb_kms":5.0,"noise_seed":1,"run_voigt_fit":false}}"#,
            r#"{"synthesis":{"v_min_kms":-500.0,"v_max_kms":500.0,"num_pixels":0,"b_turb_kms":5.0,"noise_seed":1,"run_voigt_fit":false}}"#,
            r#"{"synthesis":{"v_min_kms":-500.0,"v_max_kms":500.0,"num_pixels":100,"b_turb_kms":5.0,"snr":-1.0,"noise_seed":1,"run_voigt_fit":false}}"#,
            r#"{"synthesis":{"v_min_kms":-500.0,"v_max_kms":500.0,"num_pixels":100,"b_turb_kms":5.0,"resolving_power":-10.0,"noise_seed":1,"run_voigt_fit":false}}"#,
            r#"{"attribution":{"ion":"OVI","v_lo_kms":50.0,"v_hi_kms":50.0}}"#,
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/spectrum")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 BAD_REQUEST for POST /api/spectrum body={body}"
            );
        }
    }
}

#[cfg(test)]
mod default_ray_length_tests {
    use super::{build_ray_from_angles, default_ray_length_kpc};

    #[test]
    fn default_ray_length_follows_scale_preset() {
        // CGM / ICM: 2 R_vir, clamped to the box.
        assert_eq!(default_ray_length_kpc("CGM", 250.0, 1000.0), 500.0);
        assert_eq!(default_ray_length_kpc("ICM", 1877.1, 8000.0), 3754.2);
        assert_eq!(default_ray_length_kpc("cgm", 800.0, 1000.0), 1000.0);
        // ISM / IGM: one box crossing.
        assert_eq!(default_ray_length_kpc("IGM", 250.0, 35000.0), 35000.0);
        assert_eq!(default_ray_length_kpc("ISM", 0.025, 0.05), 0.05);
        // CGM without a halo radius falls back to one box crossing.
        assert_eq!(default_ray_length_kpc("CGM", 0.0, 1000.0), 1000.0);
        // Unknown scale keeps the historical 1.1 x box.
        assert!((default_ray_length_kpc("Atlas", 250.0, 1000.0) - 1100.0).abs() < 1e-9);
    }

    #[test]
    fn angle_ray_is_centred_on_closest_approach_with_requested_length() {
        let ray = build_ray_from_angles(1000.0, 500.0, 0.0, 25.0, 60.0, 256);
        assert_eq!(ray.length_kpc, 500.0);
        let mid: Vec<f64> = (0..3)
            .map(|i| ray.origin_kpc[i] + 0.5 * ray.length_kpc * ray.direction[i])
            .collect();
        assert!(mid.iter().all(|m| m.abs() < 1e-9), "{mid:?}");
    }
}

#[cfg(test)]
mod ionization_model_tests {
    use super::*;
    use cgs_core::raycast::SpatialIndex;

    /// Re-evaluating a ray under the other model (c17.03/FG11; the cast itself uses the default,
    /// c23.01/FG20) keeps H I from the snapshot's own x_HI (the same
    /// rule as maps and volumes) and still changes the metal ions.
    #[test]
    fn model_reevaluation_keeps_snapshot_hi() {
        let mut snap = GasSnapshot::load_preset("cgm", Some(20_000)).unwrap();
        snap.meta.format = cgs_core::SimFormat::NumpyNpz;
        snap.x_hi = vec![0.25; snap.len()];
        snap.sfr_msun_yr = vec![0.0; snap.len()]; // no star-forming (cold-phase table) cells
        let index = SpatialIndex::build(&snap);
        let c = snap.effective_center_kpc();
        let spec = RaySpec {
            origin_kpc: [c[0] + 20.0, c[1], c[2] - 200.0],
            direction: [0.0, 0.0, 1.0],
            length_kpc: 400.0,
            step_kpc: None,
            num_samples: None,
            redshift: Some(0.0),
            hubble_flow: false,
        };
        let base = index.cast_ray(&snap, &spec);
        let mut other = base.clone();
        apply_ionization_model_to_raycast(
            &mut other,
            &snap,
            0.0,
            IonizationModel::Cloudy17Fg11,
            cgs_core::HiModel::Snapshot,
        );
        let (hi, ovi) = (IonId::HI.index(), IonId::OVI.index());
        let (n_other, n_base) = (other.column_densities_cm2[hi], base.column_densities_cm2[hi]);
        assert!(n_base > 0.0 && ((n_other - n_base) / n_base).abs() < 1e-12, "{n_other} vs {n_base}");
        assert_ne!(other.column_densities_cm2[ovi], base.column_densities_cm2[ovi]);
        for (a, b) in base.samples.iter().zip(&other.samples) {
            assert_eq!(a.ion_densities[hi], b.ion_densities[hi]);
        }
        // The requested model decides the numbers: c17-fg11 is the c17 table, not the cast's.
        for s in &other.samples {
            let want = cgs_core::ionization::all_16_ion_densities_with_model(
                s.nh_cm3,
                s.temp_k,
                s.z_zsun,
                0.0,
                IonizationModel::Cloudy17Fg11,
            )[ovi];
            assert_eq!(s.ion_densities[ovi].to_bits(), want.to_bits());
        }
        // Asking for the default model is a no-op on a fresh cast.
        let mut same = base.clone();
        apply_ionization_model_to_raycast(
            &mut same,
            &snap,
            0.0,
            IonizationModel::default(),
            cgs_core::HiModel::Snapshot,
        );
        assert_eq!(same.column_densities_cm2, base.column_densities_cm2);
    }

    /// Re-evaluating a ray under c23.01/FG20 keeps the snapshot's tracked element fractions
    /// (#1448): carbon at twice the solar-scaled abundance doubles C IV under either model.
    #[test]
    fn model_reevaluation_keeps_tracked_abundances() {
        let mut base = GasSnapshot::load_preset("cgm", Some(20_000)).unwrap();
        base.meta.format = cgs_core::SimFormat::NumpyNpz;
        base.sfr_msun_yr = vec![0.0; base.len()];
        let mut tracked = base.clone();
        let frac = |ion: IonId, k: f64| -> Vec<f32> {
            let s = ion.spec();
            base.metallicity_zsun
                .iter()
                .map(|&z| (k * s.solar_abundance * z as f64 * (s.mass_amu / 1.00794) * 0.76) as f32)
                .collect()
        };
        tracked.element_abundances = Some(cgs_core::snapshot::ElementAbundances {
            c_frac: frac(IonId::CIV, 2.0),
            n_frac: frac(IonId::NV, 1.0),
            o_frac: frac(IonId::OVI, 1.0),
            ne_frac: frac(IonId::NeVIII, 1.0),
            mg_frac: frac(IonId::MgII, 1.0),
            si_frac: frac(IonId::SiIV, 1.0),
            fe_frac: frac(IonId::FeII, 1.0),
            h_frac: Vec::new(),
        });
        let index = SpatialIndex::build(&base);
        let c = base.effective_center_kpc();
        let spec = RaySpec {
            origin_kpc: [c[0] + 20.0, c[1], c[2] - 200.0],
            direction: [0.0, 0.0, 1.0],
            length_kpc: 400.0,
            step_kpc: None,
            num_samples: None,
            redshift: Some(0.0),
            hubble_flow: false,
        };
        let civ = IonId::CIV.index();
        let mut n0 = index.cast_ray(&base, &spec);
        let mut n1 = index.cast_ray(&tracked, &spec);
        apply_ionization_model_to_raycast(
            &mut n0,
            &base,
            0.0,
            IonizationModel::Cloudy23Fg20,
            cgs_core::HiModel::Snapshot,
        );
        apply_ionization_model_to_raycast(
            &mut n1,
            &tracked,
            0.0,
            IonizationModel::Cloudy23Fg20,
            cgs_core::HiModel::Snapshot,
        );
        let (a, b) = (n0.column_densities_cm2[civ], n1.column_densities_cm2[civ]);
        assert!(a > 0.0 && ((b - 2.0 * a) / b).abs() < 1e-5, "{b} vs 2 x {a}");
        assert_eq!(tracked.abundance_source(), cgs_core::snapshot::ABUNDANCE_SOURCE_TRACKED);
    }

    #[test]
    fn resolve_hi_model_parses_known_values_and_rejects_unknown() {
        assert_eq!(resolve_hi_model(None).unwrap(), cgs_core::HiModel::Snapshot);
        assert_eq!(resolve_hi_model(Some("snapshot")).unwrap(), cgs_core::HiModel::Snapshot);
        assert_eq!(resolve_hi_model(Some("cloudy")).unwrap(), cgs_core::HiModel::Cloudy);
        assert!(resolve_hi_model(Some("bogus")).is_err());
    }
}

#[cfg(test)]
mod kinematics_noise_tests {
    use super::*;

    /// Reported photon-noise errors use the S/N the noise was drawn at, even for unsanitized
    /// R (100 -> 300) and S/N (0.5 -> 1), and a noiseless spectrum reports no statistical error.
    #[test]
    fn kinematics_errors_use_the_drawn_noise() {
        for r in [100.0, 20_000.0] {
            for snr in [0.5, 30.0] {
                let cfg = SynthesisConfig {
                    resolving_power: Some(r),
                    snr: Some(snr),
                    ..SynthesisConfig::default()
                };
                for s in attach_kinematics(synthesize_all_16_ions(&[], &cfg), &cfg) {
                    let sp = &s.spectrum;
                    let spec = sp.ion.spec();
                    let want = compute_kinematics(
                        &sp.velocity_kms,
                        &sp.flux_lsf,
                        spec.lambda_a,
                        spec.f_osc,
                        1.0 / sp.flux_err[0],
                    );
                    let (got, want) = (s.kinematics.ew_err_stat_ma, want.ew_err_stat_ma);
                    assert!(want > 0.0);
                    assert!((got / want - 1.0).abs() < 1e-9, "R={r} snr={snr}: {got} vs {want}");
                }
            }
        }
        let cfg = SynthesisConfig { snr: None, ..SynthesisConfig::default() };
        for s in attach_kinematics(synthesize_all_16_ions(&[], &cfg), &cfg) {
            assert_eq!(s.kinematics.ew_err_stat_ma, 0.0);
            assert_eq!(s.kinematics.log_n_aod_err_stat, 0.0);
        }
    }
}

#[cfg(test)]
mod r4_t4w2_hardening_tests {
    use super::*;
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_app() -> (axum::Router, std::path::PathBuf) {
        let dir = crate::test_temp::unique_test_dir("cgs-r4-t4w2-spectra");
        let state = AppState::new("nonexistent-ui-dir", dir.clone());
        (build_router(state), dir)
    }

    async fn assert_bad_json(resp: axum::response::Response, label: &str) -> serde_json::Value {
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "{label}");
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8(bytes.to_vec()).expect("UTF-8 JSON error body");
        let json: serde_json::Value = serde_json::from_str(&text).expect("valid JSON error");
        let obj = json.as_object().expect("JSON error object");
        assert_eq!(obj.len(), 1, "{label}: {json}");
        assert!(json["error"].as_str().is_some_and(|e| !e.is_empty()), "{label}: {json}");
        json
    }

    async fn post_json(app: &axum::Router, uri: &str, body: serde_json::Value) -> axum::response::Response {
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(uri)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn cloudy_and_cog_reject_invalid_numeric_and_truncate_reflected_errors() {
        let (app, tmp_dir) = test_app();
        let long_tok = "X".repeat(256);

        for uri in [
            format!("/api/cloudy/ion-locus?ion={long_tok}"),
            "/api/cloudy/ion-locus?ion=OVI&z=NaN".to_string(),
            "/api/cloudy/ion-locus?ion=OVI&z=inf".to_string(),
            "/api/cloudy/ion-locus?ion=OVI&z=-0.1".to_string(),
            format!("/api/cloudy/ion-ratio?ion_num={long_tok}&ion_den=CIV"),
            "/api/cloudy/ion-ratio?ion_num=OVI&ion_den=CIV&z=-1".to_string(),
            "/api/cloudy/ion-ratio?ion_num=OVI&ion_den=CIV&z=inf".to_string(),
            "/api/cloudy/ion-ratio?ion_num=OVI&ion_den=CIV&log_z=NaN".to_string(),
            "/api/cloudy/ion-ratio?ion_num=OVI&ion_den=CIV&log_z=-inf".to_string(),
            format!("/api/cloudy/ion-fractions?log_nh={long_tok}&log_t=5.0"),
            "/api/cloudy/ion-fractions?log_nh=NaN&log_t=5.0".to_string(),
            "/api/cloudy/ion-fractions?log_nh=-2.0&log_t=inf".to_string(),
            "/api/cloudy/ion-fractions?log_nh=-2.0&log_t=5.0&log_z=-inf".to_string(),
            "/api/cloudy/ion-fractions?log_nh=-2.0&log_t=5.0&z=-0.1".to_string(),
            "/api/cloudy/emissivities?path_kpc=0".to_string(),
            "/api/cloudy/emissivities?path_kpc=-5".to_string(),
            "/api/cloudy/emissivities?path_kpc=NaN".to_string(),
            "/api/cloudy/emissivities?path_kpc=inf".to_string(),
            "/api/cloudy/emissivities?z=-0.2".to_string(),
            "/api/cloudy/emissivities?z=NaN".to_string(),
            "/api/kinematics/cog?ion=OVI&b=0".to_string(),
            "/api/kinematics/cog?ion=OVI&b=-10".to_string(),
            "/api/kinematics/cog?ion=OVI&b=NaN".to_string(),
            "/api/kinematics/cog?ion=OVI&b=inf".to_string(),
            "/api/kinematics/cog?ion=OVI&b=1001".to_string(),
            format!("/api/kinematics/cog?ion=OVI&b={long_tok}"),
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().method("GET").uri(&uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            let err_json = assert_bad_json(resp, &uri).await;
            let err = err_json["error"].as_str().unwrap();
            assert!(!err.contains(&long_tok), "untruncated reflection for {uri}: {err}");
        }
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn kinematics_profiles_and_export_reject_edge_cases() {
        let (app, tmp_dir) = test_app();
        let long_tok = "Z".repeat(200);
        let vel = vec![-100.0, 0.0, 100.0];
        let flux = vec![1.0, 0.5, 1.0];

        // xcorr overflow / non-positive lag / oversized array
        for body in [
            serde_json::json!({"vel_kms": vel, "flux_a": [-1e308, 0.0, 1e308], "flux_b": flux}),
            serde_json::json!({"vel_kms": vel, "flux_a": [1.0, -1e100, 1.0], "flux_b": [1.0, -1e100, 1.0]}),
            serde_json::json!({"vel_kms": [-1e308, 0.0, 1e308], "flux_a": flux, "flux_b": flux}),
            serde_json::json!({"vel_kms": vel, "flux_a": flux, "flux_b": flux, "max_lag_kms": 0.0}),
            serde_json::json!({"vel_kms": vel, "flux_a": flux, "flux_b": flux, "max_lag_kms": -10.0}),
        ] {
            assert_bad_json(post_json(&app, "/api/kinematics/xcorr", body).await, "xcorr").await;
        }

        // Identical signals at the upper xcorr bound must correlate cleanly (r_max ~ 1.0, aligned = true)
        let xcorr_ok = post_json(
            &app,
            "/api/kinematics/xcorr",
            serde_json::json!({
                "vel_kms": [-100.0, -50.0, 0.0, 50.0, 100.0],
                "flux_a": [1.0, 0.0, -1e70, 0.0, 1.0],
                "flux_b": [1.0, 0.0, -1e70, 0.0, 1.0]
            }),
        )
        .await;
        assert_eq!(xcorr_ok.status(), StatusCode::OK);
        let xcorr_json: serde_json::Value =
            serde_json::from_slice(&xcorr_ok.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(xcorr_json["aligned"], serde_json::json!(true));
        assert!(
            (xcorr_json["r_max"].as_f64().unwrap() - 1.0).abs() < 1e-9,
            "expected r_max ~ 1.0, got {xcorr_json}"
        );

        // continuum-fit invalid wavelength, f_osc, snr, windows, flux_err, measure_window, extreme values
        for body in [
            serde_json::json!({"vel_kms": vel, "flux": flux, "lambda0_a": 0.0, "f_osc": 0.1}),
            serde_json::json!({"vel_kms": vel, "flux": flux, "lambda0_a": -1215.67, "f_osc": 0.1}),
            serde_json::json!({"vel_kms": vel, "flux": flux, "lambda0_a": 1215.67, "f_osc": 0.0}),
            serde_json::json!({"vel_kms": vel, "flux": flux, "lambda0_a": 1215.67, "f_osc": -0.1}),
            serde_json::json!({"vel_kms": vel, "flux": flux, "snr": -1.0}),
            serde_json::json!({"vel_kms": vel, "flux": flux, "flux_err": [0.1, 0.1]}),
            serde_json::json!({"vel_kms": vel, "flux": flux, "flux_err": [0.1, 1e100, 0.1]}),
            serde_json::json!({"vel_kms": vel, "flux": flux, "windows": vec![[-50.0, 50.0]; cgs_core::kinematics::MAX_CONTINUUM_WINDOWS + 1]}),
            serde_json::json!({"vel_kms": vel, "flux": flux, "measure_window": [10.0, 10.0]}),
            serde_json::json!({"vel_kms": vel, "flux": flux, "measure_window": [-1e308, 1e308]}),
            serde_json::json!({"vel_kms": [-1e308, 0.0, 1e308], "flux": flux}),
            serde_json::json!({"vel_kms": vel, "flux": [1.0, 1e308, 1.0]}),
        ] {
            assert_bad_json(
                post_json(&app, "/api/spectra/continuum-fit", body).await,
                "continuum-fit",
            )
            .await;
        }

        // thermal-decomp zero/negative/overflow b-parameter, out-of-range masses, and truncated unknown ion
        for body in [
            serde_json::json!({"ion_light": "HI", "ion_heavy": "OVI", "b_light_kms": 0.0, "b_heavy_kms": 10.0}),
            serde_json::json!({"ion_light": "HI", "ion_heavy": "OVI", "b_light_kms": -5.0, "b_heavy_kms": 10.0}),
            serde_json::json!({"ion_light": "HI", "ion_heavy": "OVI", "b_light_kms": 1e-200, "b_heavy_kms": 1e-201}),
            serde_json::json!({"ion_light": "HI", "ion_heavy": "OVI", "b_light_kms": 1e200, "b_heavy_kms": 10.0}),
            serde_json::json!({"ion_light": "HI", "ion_heavy": "OVI", "b_light_kms": 20.0, "b_heavy_kms": 1e200}),
            serde_json::json!({"ion_light": "HI", "ion_heavy": "OVI", "b_light_kms": 20.0, "b_heavy_kms": 10.0, "err_b_light_kms": -1.0}),
            serde_json::json!({"ion_light": "HI", "ion_heavy": "OVI", "b_light_kms": 20.0, "b_heavy_kms": 10.0, "err_b_heavy_kms": 1e200}),
            serde_json::json!({"mass_light_amu": 1e200, "mass_heavy_amu": 1e201, "b_light_kms": 1e70, "b_heavy_kms": 1e69, "err_b_light_kms": 1.0, "err_b_heavy_kms": 1.0}),
            serde_json::json!({"mass_light_amu": 1e307, "mass_heavy_amu": 2e307, "b_light_kms": 20.0, "b_heavy_kms": 10.0, "err_b_light_kms": 1.0, "err_b_heavy_kms": 1.0}),
            serde_json::json!({"mass_light_amu": 1e-308, "mass_heavy_amu": 16.0, "b_light_kms": 20.0, "b_heavy_kms": 10.0}),
            serde_json::json!({"mass_light_amu": 1001.0, "mass_heavy_amu": 16.0, "b_light_kms": 20.0, "b_heavy_kms": 10.0}),
            serde_json::json!({"ion_light": long_tok, "ion_heavy": "OVI", "b_light_kms": 20.0, "b_heavy_kms": 10.0}),
        ] {
            let err_json = assert_bad_json(
                post_json(&app, "/api/kinematics/thermal-decomp", body).await,
                "thermal-decomp",
            )
            .await;
            assert!(!err_json["error"].as_str().unwrap().contains(&long_tok));
        }

        // Valid extreme-but-bounded thermal-decomp must produce all finite JSON numbers (no null leaks)
        let td_ok = post_json(
            &app,
            "/api/kinematics/thermal-decomp",
            serde_json::json!({
                "mass_light_amu": 1.0,
                "mass_heavy_amu": 1000.0,
                "b_light_kms": 1e70,
                "b_heavy_kms": 1e69,
                "err_b_light_kms": 1e70,
                "err_b_heavy_kms": 1e69
            }),
        )
        .await;
        assert_eq!(td_ok.status(), StatusCode::OK);
        let td_json: serde_json::Value =
            serde_json::from_slice(&td_ok.into_body().collect().await.unwrap().to_bytes()).unwrap();
        for key in [
            "temperature_k",
            "log_t_k",
            "err_log_t",
            "b_th_light_kms",
            "b_th_heavy_kms",
            "b_nt_kms",
            "err_b_nt_kms",
        ] {
            assert!(
                td_json[key].as_f64().is_some_and(|v| v.is_finite()),
                "expected finite {key}, got {td_json}"
            );
        }

        // Non-finite v_cen_kms / dv_kms rejected by evaluate_thermal_pair
        for (v_cen, dv) in [(Some(f64::NAN), None), (None, Some(f64::INFINITY))] {
            let pair = ThermalPairInput {
                ion_light: Some("HI".to_string()),
                ion_heavy: Some("OVI".to_string()),
                mass_light_amu: None,
                mass_heavy_amu: None,
                b_light_kms: 20.0,
                err_b_light_kms: 1.0,
                b_heavy_kms: 10.0,
                err_b_heavy_kms: 1.0,
                v_cen_kms: v_cen,
                dv_kms: dv,
                label: None,
            };
            assert!(evaluate_thermal_pair(&pair).is_err());
        }

        // radial-profiles individual invalid bounds, zero n_bins, bad halo_meta, truncated demo_scale
        for body in [
            serde_json::json!({"n_bins": 0}),
            serde_json::json!({"r_min_kpc": 0.0}),
            serde_json::json!({"r_min_kpc": -5.0}),
            serde_json::json!({"r_max_kpc": 0.0}),
            serde_json::json!({"r200c_kpc": -10.0}),
            serde_json::json!({"r500c_kpc": 0.0}),
            serde_json::json!({"m200c_msun": -1.0}),
            serde_json::json!({"mstar_msun": 0.0}),
            serde_json::json!({"halo_meta": {"redshift": -0.5}}),
            serde_json::json!({"halo_meta": {"r200c": 0.0}}),
            serde_json::json!({"demo_scale": long_tok}),
        ] {
            let err_json = assert_bad_json(
                post_json(&app, "/api/analysis/radial-profiles", body).await,
                "radial-profiles",
            )
            .await;
            assert!(!err_json["error"].as_str().unwrap().contains(&long_tok));
        }

        // spectrum/export invalid wavelength, redshift, R, snr, oversized error/tau, truncated format
        let big_arr = vec![0.0_f64; MAX_SPECTRUM_API_PIXELS + 1];
        for body in [
            serde_json::json!({"vel_kms": vel, "flux": flux, "lambda_rest_a": 0.0}),
            serde_json::json!({"vel_kms": vel, "flux": flux, "lambda_rest_a": -100.0}),
            serde_json::json!({"vel_kms": vel, "flux": flux, "redshift": -0.1}),
            serde_json::json!({"vel_kms": vel, "flux": flux, "resolving_power": 0.0}),
            serde_json::json!({"vel_kms": vel, "flux": flux, "resolving_power": -100.0}),
            serde_json::json!({"vel_kms": vel, "flux": flux, "snr": -1.0}),
            serde_json::json!({"vel_kms": vel, "flux": flux, "error": big_arr}),
            serde_json::json!({"vel_kms": vel, "flux": flux, "tau": big_arr}),
            serde_json::json!({"vel_kms": vel, "flux": flux, "format": long_tok}),
        ] {
            let err_json = assert_bad_json(
                post_json(&app, "/api/spectrum/export", body).await,
                "spectrum/export",
            )
            .await;
            assert!(!err_json["error"].as_str().unwrap().contains(&long_tok));
        }
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn raycast_compound_roi_bundle_and_spectrum_reject_overflow_and_bounds() {
        let (app, tmp_dir) = test_app();
        let long_ion = "Q".repeat(200);

        // /api/ray/cast
        for body in [
            serde_json::json!({"ray": {"origin_kpc": [0, 0, 0], "direction": [1e200, 0, 0], "length_kpc": 100.0}}),
            serde_json::json!({"ray": {"origin_kpc": [0, 0, 0], "direction": [1, 0, 0], "length_kpc": 100.0, "num_samples": 1_000_000}}),
            serde_json::json!({"ray": {"origin_kpc": [0, 0, 0], "direction": [1, 0, 0], "length_kpc": 100.0}, "synthesis": {"v_min_kms": -600.0, "v_max_kms": 600.0, "num_pixels": 64, "b_turb_kms": 5.0, "resolving_power_euv": 0.0, "noise_seed": 1, "run_voigt_fit": false}}),
            serde_json::json!({"ray": {"origin_kpc": [0, 0, 0], "direction": [1, 0, 0], "length_kpc": 100.0}, "synthesis": {"v_min_kms": -600.0, "v_max_kms": 600.0, "num_pixels": 64, "b_turb_kms": 5.0, "resolving_power_xray": -10.0, "noise_seed": 1, "run_voigt_fit": false}}),
            serde_json::json!({"ray": {"origin_kpc": [0, 0, 0], "direction": [1, 0, 0], "length_kpc": 100.0}, "synthesis": {"v_min_kms": -1e308, "v_max_kms": 1e308, "num_pixels": 64, "b_turb_kms": 5.0, "noise_seed": 1, "run_voigt_fit": false}}),
            serde_json::json!({"ray": {"origin_kpc": [0, 0, 0], "direction": [1, 0, 0], "length_kpc": 100.0}, "attribution": {"ion": "OVI", "v_lo_kms": -1e308, "v_hi_kms": 1e308}}),
            serde_json::json!({"ray": {"origin_kpc": [0, 0, 0], "direction": [1, 0, 0], "length_kpc": 100.0}, "box_size": 0.0}),
        ] {
            assert_bad_json(post_json(&app, "/api/ray/cast", body).await, "ray/cast").await;
        }

        // /api/raycast/compound
        for body in [
            serde_json::json!({"origin_kpc": [0, 0, 0], "direction": [1e200, 0, 0], "total_length_kpc": 100.0}),
            serde_json::json!({"origin_kpc": [0, 0, 0], "direction": [1, 0, 0], "total_length_kpc": 100.0, "box_size": -5.0}),
            serde_json::json!({"origin_kpc": [0, 0, 0], "direction": [1, 0, 0], "total_length_kpc": 100.0, "synthesis": {"v_min_kms": -600.0, "v_max_kms": 600.0, "num_pixels": 0, "b_turb_kms": 5.0, "noise_seed": 1, "run_voigt_fit": false}}),
            serde_json::json!({"origin_kpc": [0, 0, 0], "direction": [1, 0, 0], "total_length_kpc": 100.0, "synthesis": {"v_min_kms": -600.0, "v_max_kms": 600.0, "num_pixels": 64, "b_turb_kms": -1.0, "noise_seed": 1, "run_voigt_fit": false}}),
            serde_json::json!({"origin_kpc": [0, 0, 0], "direction": [1, 0, 0], "total_length_kpc": 100.0, "synthesis": {"v_min_kms": -600.0, "v_max_kms": 600.0, "num_pixels": 64, "b_turb_kms": 5.0, "redshift": -0.5, "noise_seed": 1, "run_voigt_fit": false}}),
        ] {
            assert_bad_json(
                post_json(&app, "/api/raycast/compound", body).await,
                "raycast/compound",
            )
            .await;
        }

        // /api/roi/histogram rejects bad box_size and invalid ROI before loading snapshot
        for body in [
            serde_json::json!({"box_size": 0.0}),
            serde_json::json!({"box_size": -10.0}),
            serde_json::json!({"roi": {"x0_kpc": 5.0, "y0_kpc": -5.0, "x1_kpc": 5.0, "y1_kpc": 5.0, "depth_start_frac": 0.0, "depth_end_frac": 1.0}}),
        ] {
            assert_bad_json(
                post_json(&app, "/api/roi/histogram", body).await,
                "roi/histogram",
            )
            .await;
        }

        // /api/ray/bundle rejects invalid synthesis, box_size, and truncates unknown ion
        for body in [
            serde_json::json!({"ion": long_ion}),
            serde_json::json!({"ion": "OVI", "box_size": -1.0}),
            serde_json::json!({"ion": "OVI", "synthesis": {"v_min_kms": -600.0, "v_max_kms": 600.0, "num_pixels": 0, "b_turb_kms": 5.0, "noise_seed": 1, "run_voigt_fit": false}}),
            serde_json::json!({"ion": "OVI", "synthesis": {"v_min_kms": -600.0, "v_max_kms": 600.0, "num_pixels": 64, "b_turb_kms": -2.0, "noise_seed": 1, "run_voigt_fit": false}}),
        ] {
            let err_json = assert_bad_json(
                post_json(&app, "/api/ray/bundle", body).await,
                "ray/bundle",
            )
            .await;
            assert!(!err_json["error"].as_str().unwrap().contains(&long_ion));
        }

        // GET /api/spectrum rejects invalid box_size and redshift
        for uri in [
            "/api/spectrum?box_size=0",
            "/api/spectrum?box_size=-10",
            "/api/spectrum?box_size=NaN",
            "/api/spectrum?z_obs=-0.1",
            "/api/spectrum?z_obs=inf",
            "/api/spectrum?z_obs=NaN",
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().method("GET").uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_bad_json(resp, uri).await;
        }

        // Direct handler checks for JSON-unrepresentable NaN / +Inf while keeping -Inf censored log_n
        let resp_nan_az = kinematics_azimuthal_handler(Json(KinematicsAzimuthalRequest {
            az_deg: vec![f64::NAN, 10.0],
            log_n: vec![13.0, 14.0],
            threshold: 13.5,
            n_bins: 3,
        }))
        .await;
        assert_bad_json(resp_nan_az, "azimuthal NaN az_deg").await;

        let resp_pos_inf_ln = kinematics_azimuthal_handler(Json(KinematicsAzimuthalRequest {
            az_deg: vec![5.0, 10.0],
            log_n: vec![f64::INFINITY, 14.0],
            threshold: 13.5,
            n_bins: 3,
        }))
        .await;
        assert_bad_json(resp_pos_inf_ln, "azimuthal +Inf log_n").await;

        let resp_neg_inf_ln = kinematics_azimuthal_handler(Json(KinematicsAzimuthalRequest {
            az_deg: vec![5.0, 80.0],
            log_n: vec![f64::NEG_INFINITY, 14.5],
            threshold: 13.5,
            n_bins: 2,
        }))
        .await;
        assert_eq!(resp_neg_inf_ln.status(), StatusCode::OK);

        let bundle_tmp_dir = crate::test_temp::unique_test_dir("cgs-r4-t4w2-bundle-nan");
        let state = AppState::new("nonexistent-ui-dir", bundle_tmp_dir.clone());
        let resp_nan_thresh = ray_bundle_handler(
            State(state),
            HeaderMap::new(),
            Json(RayBundleApiRequest {
                roi: None,
                grid_n: 2,
                ion: "OVI".to_string(),
                log_n_thresh: f64::NAN,
                synthesis: None,
                object_id: Some("cgm-488530".to_string()),
                scale: Some("CGM".to_string()),
                suite: None,
                box_size: None,
                model: None,
            }),
        )
        .await;
        assert_bad_json(resp_nan_thresh, "ray_bundle NaN log_n_thresh").await;
        let _ = std::fs::remove_dir_all(&bundle_tmp_dir);
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
