//! Axum HTTP handlers for Wave 37A:
//! - `POST /api/radio/synchrotron` — 2D Radio Synchrotron Continuum & Polarized Stokes Q/U
//!   (Internal Faraday Depolarization + 2-band spectral index $\alpha_{150}^{1400}$ + $\mathbf{B}_\perp$ quivers)
//! - `POST /api/radio/fits` — Standards-compliant 2D FITS/WCS binary export (`I | Q | U | P | f_pol | alpha | tb`)
//! - `POST /api/radio/hi21cm` — Global HI 21 cm Double-Horned Velocity Profile ($W_{50}/W_{20}$,
//!   exact $M_{\rm HI}$ conservation) + SPARC Baryonic Tully-Fisher Relation (`BTFR`).

use crate::{AppState, LoadedSnapshot};
use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    radio::{
        compute_hi21cm_profile, compute_synchrotron_maps, export_radio_map_fits, format_hi21cm_csv,
        format_radio_apj_latex, generate_demo_radio_disk, generate_demo_radio_icm, CreModel,
        Hi21cmProfileResult, Hi21cmRequest, RadioBand, RadioFitsLayer, SynchrotronMapResult,
        SynchrotronRequest,
    },
    raycast::SpatialIndex,
};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, OnceLock};

const DEMO_RADIO_CELLS: usize = 32_000;

static DEMO_RADIO_DISK_SNAP: OnceLock<Arc<LoadedSnapshot>> = OnceLock::new();
static DEMO_RADIO_ICM_SNAP: OnceLock<Arc<LoadedSnapshot>> = OnceLock::new();

fn get_demo_radio_snapshot(preset: &str) -> Arc<LoadedSnapshot> {
    match preset.trim().to_ascii_lowercase().as_str() {
        "demo_icm_halo" | "icm" | "demo-icm" | "cluster" => {
            Arc::clone(DEMO_RADIO_ICM_SNAP.get_or_init(|| {
                let snap = generate_demo_radio_icm(DEMO_RADIO_CELLS);
                let index = SpatialIndex::build(&snap);
                Arc::new(LoadedSnapshot {
                    snapshot: snap,
                    index,
                    source: "demo_icm_halo".to_string(),
                    version: 0,
                })
            }))
        }
        _ => Arc::clone(DEMO_RADIO_DISK_SNAP.get_or_init(|| {
            let snap = generate_demo_radio_disk(DEMO_RADIO_CELLS);
            let index = SpatialIndex::build(&snap);
            Arc::new(LoadedSnapshot {
                snapshot: snap,
                index,
                source: "demo_cgm_disk".to_string(),
                version: 0,
            })
        })),
    }
}

fn resolve_radio_snapshot(
    state: &AppState,
    source_req: Option<&str>,
) -> Result<(Arc<LoadedSnapshot>, String, Option<f64>), Response> {
    let key = source_req
        .map(|s| s.trim().to_ascii_lowercase().replace('-', "_"))
        .unwrap_or_default();
    match key.as_str() {
        "demo_cgm_disk" | "cgm" | "demo_cgm" | "disk" => {
            Ok((get_demo_radio_snapshot("demo_cgm_disk"), "demo_cgm_disk".to_string(), Some(28.0)))
        }
        "demo_icm_halo" | "icm" | "demo_icm" | "cluster" => {
            Ok((get_demo_radio_snapshot("demo_icm_halo"), "demo_icm_halo".to_string(), Some(720.0)))
        }
        "active" | "" => match state.active_snapshot() {
            Ok(l) => Ok((l, "active".to_string(), None)),
            Err(e) => Err(e.into_response()),
        },
        _ => Err(crate::api_helpers::bad_request(format!(
            "Unknown source '{}'. Use active or demo_cgm_disk, demo_icm_halo",
            crate::api_helpers::truncate_error_value(&key, 64)
        ))),
    }
}

#[derive(Debug, Deserialize)]
pub struct RadioSynchrotronApiRequest {
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub band: Option<String>,
    #[serde(default)]
    pub cre_model: Option<String>,
    #[serde(default)]
    pub eta_cr: Option<f64>,
    #[serde(default)]
    pub zeta_cr: Option<f64>,
    #[serde(default)]
    pub p_index: Option<f64>,
    #[serde(default)]
    pub size: Option<usize>,
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    #[serde(default)]
    pub view: Option<String>,
    #[serde(default)]
    pub distance_mpc: Option<f64>,
    #[serde(default)]
    pub beam_fwhm_arcsec: Option<f64>,
    #[serde(default)]
    pub convolve_beam: Option<bool>,
    #[serde(default)]
    pub enable_aging: Option<bool>,
    #[serde(default)]
    pub quiver_grid: Option<usize>,
    #[serde(default)]
    pub right: Option<[f64; 3]>,
    #[serde(default)]
    pub up: Option<[f64; 3]>,
    #[serde(default)]
    pub los: Option<[f64; 3]>,
}

#[derive(Debug, Serialize)]
pub struct RadioSynchrotronApiResponse {
    pub source: String,
    #[serde(flatten)]
    pub result: SynchrotronMapResult,
    pub apj_latex: String,
}

#[derive(Debug, Deserialize)]
pub struct RadioFitsApiRequest {
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub band: Option<String>,
    #[serde(default)]
    pub layer: Option<String>,
    #[serde(default)]
    pub cre_model: Option<String>,
    #[serde(default)]
    pub p_index: Option<f64>,
    #[serde(default)]
    pub size: Option<usize>,
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    #[serde(default)]
    pub view: Option<String>,
    #[serde(default)]
    pub distance_mpc: Option<f64>,
    #[serde(default)]
    pub convolve_beam: Option<bool>,
    #[serde(default)]
    pub enable_aging: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct RadioHi21cmApiRequest {
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub distance_mpc: Option<f64>,
    #[serde(default)]
    pub inclination_deg: Option<f64>,
    #[serde(default, alias = "dv_kms")]
    pub channel_width_kms: Option<f64>,
    #[serde(default)]
    pub sigma_turb_kms: Option<f64>,
    #[serde(default)]
    pub v_window_kms: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct RadioHi21cmApiResponse {
    pub source: String,
    #[serde(flatten)]
    pub result: Hi21cmProfileResult,
    pub csv: String,
}

fn build_sync_request(
    req: &RadioSynchrotronApiRequest,
    default_half_ext: Option<f64>,
) -> Result<SynchrotronRequest, String> {
    let band = match req.band.as_deref() {
        Some(raw) if !raw.trim().is_empty() => {
            RadioBand::from_name(raw).ok_or_else(|| format!("Unsupported radio band '{raw}'"))?
        }
        _ => RadioBand::VlaMeerkat1400MHz,
    };
    let cre_model = match req.cre_model.as_deref() {
        Some(raw) if !raw.trim().is_empty() => {
            CreModel::from_name(raw).ok_or_else(|| format!("Unsupported CRe model '{raw}'"))?
        }
        _ => CreModel::Equipartition,
    };
    Ok(SynchrotronRequest {
        band,
        cre_model,
        eta_cr: req
            .eta_cr
            .filter(|v| v.is_finite() && *v > 0.0)
            .map(|v| v.clamp(1.0e-4, 10.0))
            .unwrap_or(0.10),
        zeta_cr: req
            .zeta_cr
            .filter(|v| v.is_finite() && *v > 0.0)
            .map(|v| v.clamp(1.0e-5, 1.0))
            .unwrap_or(0.01),
        p_index: req.p_index.unwrap_or(2.2),
        size: req.size.unwrap_or(128).clamp(32, 256),
        half_extent_kpc: req
            .half_extent_kpc
            .or(default_half_ext)
            .filter(|v| v.is_finite() && *v > 0.0)
            .map(|v| v.clamp(0.1, 1.0e5)),
        view: req.view.clone().unwrap_or_else(|| "face".to_string()),
        right: req.right,
        up: req.up,
        los: req.los,
        distance_mpc: req.distance_mpc.unwrap_or(20.0),
        beam_fwhm_arcsec: req.beam_fwhm_arcsec,
        convolve_beam: req.convolve_beam.unwrap_or(true),
        enable_aging: req.enable_aging.unwrap_or(true),
        quiver_grid: req.quiver_grid.unwrap_or(16),
    })
}

/// `POST /api/radio/synchrotron` — Compute calibrated 2D Radio Synchrotron Continuum & Polarized Stokes Q/U maps.
pub async fn radio_synchrotron_handler(
    State(state): State<AppState>,
    Json(req): Json<RadioSynchrotronApiRequest>,
) -> Response {
    let (loaded, source, default_half_ext) = match resolve_radio_snapshot(&state, req.source.as_deref()) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    // without a field the sky would be a map of zeros
    if let Err(e) = crate::api_helpers::need_bfield(&loaded.snapshot) {
        return e.into_response();
    }
    let sync_req = match build_sync_request(&req, default_half_ext) {
        Ok(r) => r,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };

    let res = tokio::task::spawn_blocking(move || {
        let out = compute_synchrotron_maps(&loaded.snapshot, &sync_req);
        let apj_latex = format_radio_apj_latex(&out, None);
        (out, apj_latex)
    })
    .await;

    match res {
        Ok((result, apj_latex)) => Json(RadioSynchrotronApiResponse {
            source,
            result,
            apj_latex,
        })
        .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Synchrotron task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/radio/fits` — Generate & return standards-compliant 2D FITS/WCS binary file for Stokes I/Q/U/P/alpha.
pub async fn radio_fits_handler(
    State(state): State<AppState>,
    Json(req): Json<RadioFitsApiRequest>,
) -> Response {
    let band = match req.band.as_deref() {
        Some(raw) if !raw.trim().is_empty() => match RadioBand::from_name(raw) {
            Some(b) => b,
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": format!("Unsupported radio band '{raw}'") })),
                )
                    .into_response();
            }
        },
        _ => RadioBand::VlaMeerkat1400MHz,
    };

    let layer = match req.layer.as_deref() {
        Some(raw) if !raw.trim().is_empty() => match RadioFitsLayer::from_name(raw) {
            Some(l) => l,
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": format!("Unsupported radio FITS layer '{raw}'") })),
                )
                    .into_response();
            }
        },
        _ => RadioFitsLayer::StokesI,
    };

    let cre_model = match req.cre_model.as_deref() {
        Some(raw) if !raw.trim().is_empty() => match CreModel::from_name(raw) {
            Some(m) => m,
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": format!("Unsupported CRe model '{raw}'") })),
                )
                    .into_response();
            }
        },
        _ => CreModel::Equipartition,
    };

    let (loaded, _source, default_half_ext) = match resolve_radio_snapshot(&state, req.source.as_deref()) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    // without a field the sky would be a map of zeros
    if let Err(e) = crate::api_helpers::need_bfield(&loaded.snapshot) {
        return e.into_response();
    }
    let sync_req = SynchrotronRequest {
        band,
        cre_model,
        p_index: req.p_index.unwrap_or(2.2),
        size: req.size.unwrap_or(128).clamp(32, 256),
        half_extent_kpc: req.half_extent_kpc.or(default_half_ext),
        view: req.view.unwrap_or_else(|| "face".to_string()),
        distance_mpc: req.distance_mpc.unwrap_or(20.0),
        convolve_beam: req.convolve_beam.unwrap_or(true),
        enable_aging: req.enable_aging.unwrap_or(true),
        ..Default::default()
    };

    let demo = crate::api_helpers::demo_prefix(&loaded.snapshot);
    let res = tokio::task::spawn_blocking(move || {
        let out = compute_synchrotron_maps(&loaded.snapshot, &sync_req);
        export_radio_map_fits(&out, layer)
    })
    .await;

    match res {
        Ok(fits_bytes) => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/fits"),
            );
            let filename = format!("{demo}cgs_radio_{}_{}.fits", band.id(), layer.id());
            if let Ok(val) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
                headers.insert(header::CONTENT_DISPOSITION, val);
            }
            (StatusCode::OK, headers, fits_bytes).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Radio FITS export failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/radio/hi21cm` — Compute global HI 21 cm double-horned velocity profile & SPARC BTFR placement.
pub async fn radio_hi21cm_handler(
    State(state): State<AppState>,
    Json(req): Json<RadioHi21cmApiRequest>,
) -> Response {
    let (loaded, source, _default_half_ext) = match resolve_radio_snapshot(&state, req.source.as_deref()) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let hi_req = Hi21cmRequest {
        distance_mpc: req.distance_mpc.unwrap_or(20.0),
        inclination_deg: req.inclination_deg.unwrap_or(60.0),
        channel_width_kms: req.channel_width_kms.unwrap_or(5.0),
        sigma_turb_kms: req.sigma_turb_kms.unwrap_or(8.0),
        v_window_kms: req.v_window_kms,
    };

    let res = tokio::task::spawn_blocking(move || {
        let out = compute_hi21cm_profile(&loaded.snapshot, &hi_req);
        let csv = format_hi21cm_csv(&out);
        (out, csv)
    })
    .await;

    match res {
        Ok((result, csv)) => Json(RadioHi21cmApiResponse { source, result, csv }).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("HI 21 cm synthesis failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use cgs_core::io::fits_loader::parse_fits_cube_from_bytes;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> axum::Router {
        let state = AppState::new("nonexistent-ui-dir", crate::test_temp::unique_test_dir("cgs-w37a-test"));
        build_router(state)
    }

    #[tokio::test]
    async fn test_api_radio_synchrotron_depolarization_across_bands() {
        let app = test_router();
        let req_150 = serde_json::json!({
            "source": "demo_cgm_disk",
            "band": "lofar_150mhz",
            "size": 64
        });
        let resp_150 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/radio/synchrotron")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_150.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_150.status(), StatusCode::OK);
        let bytes_150 = resp_150.into_body().collect().await.unwrap().to_bytes();
        let j150: serde_json::Value = serde_json::from_slice(&bytes_150).unwrap();
        assert_eq!(j150["band"], "lofar_150mhz");
        assert_eq!(j150["size"], 64);
        assert_eq!(j150["stokes_i_jy_beam"].as_array().unwrap().len(), 64 * 64);
        assert!(j150["peak_i_jy_beam"].as_f64().unwrap() > 0.0);
        assert!(!j150["quivers"].as_array().unwrap().is_empty());

        let req_10g = serde_json::json!({
            "source": "demo_cgm_disk",
            "band": "ska_10ghz",
            "size": 64
        });
        let resp_10g = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/radio/synchrotron")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(req_10g.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_10g.status(), StatusCode::OK);
        let bytes_10g = resp_10g.into_body().collect().await.unwrap().to_bytes();
        let j10g: serde_json::Value = serde_json::from_slice(&bytes_10g).unwrap();
        let fpol_150 = j150["mean_fpol"].as_f64().unwrap();
        let fpol_10g = j10g["mean_fpol"].as_f64().unwrap();
        assert!(
            fpol_150 < fpol_10g,
            "expected Faraday depolarization at 150 MHz: {fpol_150} vs 10 GHz {fpol_10g}"
        );
    }

    #[tokio::test]
    async fn test_api_radio_fits_download_roundtrip() {
        let app = test_router();
        let body = serde_json::json!({
            "source": "demo_cgm_disk",
            "band": "vla_meerkat_1400mhz",
            "layer": "stokes_i",
            "size": 64
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/radio/fits")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get(header::CONTENT_TYPE).unwrap(),
            "application/fits"
        );
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes.len() % 2880, 0);
        let cube = parse_fits_cube_from_bytes(&bytes).unwrap();
        assert_eq!((cube.nx, cube.ny, cube.nz), (64, 64, 1));
        assert_eq!(cube.unit, "Jy beam^-1");
        assert!(cube.vmax > 0.0);
    }

    #[tokio::test]
    async fn test_api_radio_hi21cm_inclination_and_btfr() {
        let app = test_router();
        let make_req = |inc: f64| {
            serde_json::json!({
                "source": "demo_cgm_disk",
                "inclination_deg": inc,
                "distance_mpc": 20.0,
                "channel_width_kms": 5.0
            })
        };

        let resp_60 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/radio/hi21cm")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(make_req(60.0).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_60.status(), StatusCode::OK);
        let j60: serde_json::Value =
            serde_json::from_slice(&resp_60.into_body().collect().await.unwrap().to_bytes())
                .unwrap();

        let resp_25 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/radio/hi21cm")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(make_req(25.0).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_25.status(), StatusCode::OK);
        let j25: serde_json::Value =
            serde_json::from_slice(&resp_25.into_body().collect().await.unwrap().to_bytes())
                .unwrap();

        let w50_60 = j60["w50_kms"].as_f64().unwrap();
        let w50_25 = j25["w50_kms"].as_f64().unwrap();
        assert!(
            w50_60 > w50_25 * 1.5,
            "expected W50(60 deg)={w50_60} >> W50(25 deg)={w50_25}"
        );
        let m60 = j60["m_hi_derived_msun"].as_f64().unwrap();
        let m25 = j25["m_hi_derived_msun"].as_f64().unwrap();
        assert!(
            ((m60 - m25) / m60).abs() < 1.0e-5,
            "M_HI must be inclination-invariant: m60={m60} vs m25={m25}"
        );
        assert_eq!(j60["btfr"]["sparc_points"].as_array().unwrap().len(), 40);
        assert!(j60["csv"].as_str().unwrap().contains("v_kms,flux_mjy"));
    }
}
