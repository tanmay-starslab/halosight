//! Axum HTTP handlers for Wave 42A — Virtual Observatory Interoperability,
//! IVOA VOTable 1.4, Live Local SAMP 1.3 Hub Bridge, `.cgs.json` Session Bundles,
//! and Context-Aware Auto-BibTeX Citation Engine:
//!
//! - `POST /api/vo/votable` (alias `/api/export/votable`)
//! - `POST /api/vo/votable/parse`
//! - `GET  /api/vo/samp/status` (alias `/api/samp/status`)
//! - `POST /api/vo/samp/broadcast` (alias `/api/samp/broadcast`)
//! - `GET  /api/vo/samp/staged/{id}`
//! - `POST /api/vo/session/export` (alias `/api/session/bundle`)
//! - `POST /api/vo/session/validate`
//! - `POST /api/vo/citations` (alias `/api/session/bibtex`)

use crate::{api_helpers::is_demo, AppState, LoadedSnapshot};
use axum::{
    extract::{Path as AxumPath, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use bytes::Bytes;
use cgs_core::kernel_ray::{EstimatorRecord, RayEstimator};
use cgs_core::{
    io::{write_spectrum_fits_1d, SpectrumExportMeta},
    profiles::{compute_radial_profiles, RadialProfileRequest},
    projections::{
        export_projected_map_fits, project_multi_messenger_maps, ProjectionCamera, ProjectionConfig,
        ProjectionMapKind,
    },
    raycast::{RayCellSample, RaySpec},
    vo_interop::{
        absorber_summary_rows_from_spectra, build_absorber_summary_votable,
        build_catalog_table_votable, build_dynamic_catalog_votable, build_radial_profiles_votable,
        build_samp_message, build_voigt_components_votable, build_xmlrpc_call,
        export_session_bundle, generate_citations, parse_samp_lockfile, parse_votable_xml,
        parse_xmlrpc_response, try_build_dynamic_catalog_votable, validate_dynamic_catalog_rows,
        validate_loopback_samp_url, validate_session_bundle, voigt_rows_from_spectra,
        write_votable_xml, AbsorberSummaryRow, CitationContext, SampLockfile, SessionStatePayload,
        VoigtComponentRow, VotableDatatype, VotableDocument, VotableField, VotableParam, XmlRpcValue, MAX_VOTABLE_XML_BYTES,
    },
    voigt::{
        synthesize_all_16_ions, SynthesisConfig, DEFAULT_B_TURB_KMS, MAX_FIT_PIXELS, MAX_SYNTHESIS_PIXELS,
        MAX_SYNTHESIS_SPAN_KMS,
    },
    ENGINE_VERSION,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, VecDeque};
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc,
};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_STAGED_ASSETS: usize = 32;
const MAX_STAGED_ASSET_BYTES: usize = 2 * 1024 * 1024;
const MAX_STAGED_TOTAL_BYTES: usize = 16 * 1024 * 1024;
const STAGED_ASSET_TTL: Duration = Duration::from_secs(300);
const SAMP_OFFLINE_MSG: &str =
    "No active SAMP hub detected — launch TOPCAT, Aladin, or DS9 to enable 1-click broadcast";

static STAGED_SEQ: AtomicU64 = AtomicU64::new(1);

/// Temporary staged VOTable/FITS asset served over loopback HTTP for SAMP recipients (TOPCAT/Aladin/DS9).
#[derive(Debug, Clone)]
pub struct StagedVoAsset {
    pub id: String,
    pub content_type: String,
    pub filename: String,
    pub bytes: Bytes,
    created_at: Instant,
}

/// Bounded FIFO + byte-budget + TTL store for staged SAMP broadcast payloads.
#[derive(Debug)]
pub struct VoStagedStore {
    items: VecDeque<StagedVoAsset>,
    total_bytes: usize,
    ttl: Duration,
}

impl Default for VoStagedStore {
    fn default() -> Self {
        Self {
            items: VecDeque::new(),
            total_bytes: 0,
            ttl: STAGED_ASSET_TTL,
        }
    }
}

impl VoStagedStore {
    fn evict_expired(&mut self) {
        let ttl = self.ttl;
        while let Some(front) = self.items.front() {
            if front.created_at.elapsed() >= ttl {
                if let Some(removed) = self.items.pop_front() {
                    self.total_bytes = self.total_bytes.saturating_sub(removed.bytes.len());
                }
            } else {
                break;
            }
        }
    }

    pub fn insert(
        &mut self,
        content_type: impl Into<String>,
        filename: impl Into<String>,
        bytes: impl Into<Bytes>,
    ) -> Result<String, String> {
        let bytes = bytes.into();
        if bytes.len() > MAX_STAGED_ASSET_BYTES {
            return Err(format!(
                "Staged VO asset size ({} bytes) exceeds maximum allowed {MAX_STAGED_ASSET_BYTES} bytes",
                bytes.len()
            ));
        }
        self.evict_expired();
        while self.items.len() >= MAX_STAGED_ASSETS
            || self.total_bytes.saturating_add(bytes.len()) > MAX_STAGED_TOTAL_BYTES
        {
            let Some(removed) = self.items.pop_front() else {
                break;
            };
            self.total_bytes = self.total_bytes.saturating_sub(removed.bytes.len());
        }
        let seq = STAGED_SEQ.fetch_add(1, Ordering::Relaxed);
        let id = format!("cgs-vo-{seq}");
        self.total_bytes = self.total_bytes.saturating_add(bytes.len());
        self.items.push_back(StagedVoAsset {
            id: id.clone(),
            content_type: content_type.into(),
            filename: filename.into(),
            bytes,
            created_at: Instant::now(),
        });
        Ok(id)
    }

    pub fn get(&self, id: &str) -> Option<StagedVoAsset> {
        self.items
            .iter()
            .find(|a| a.id == id && a.created_at.elapsed() < self.ttl)
            .cloned()
    }
}

fn now_utc_iso8601() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // Civil date conversion from Unix epoch seconds (Howard Hinnant algorithm)
    let z = (secs / 86_400) as i64 + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    let rem = secs % 86_400;
    let hh = rem / 3600;
    let mm = (rem % 3600) / 60;
    let ss = rem % 60;
    format!("{year:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}Z")
}

fn sanitize_filename_slug(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch.to_ascii_lowercase());
        } else if (ch.is_whitespace() || ch == '.' || ch == '/')
            && !out.ends_with('-')
            && !out.is_empty()
        {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "cgs-table".to_string()
    } else {
        trimmed
    }
}

async fn resolve_active_or_object_snapshot_async(
    state: &AppState,
    object_id: Option<&str>,
    scale: Option<&str>,
    suite: Option<&str>,
) -> Result<Arc<LoadedSnapshot>, crate::NoData> {
    if let Some(oid) = object_id.map(str::trim).filter(|s| !s.is_empty()) {
        return state
            .get_or_build_object_snapshot_async(oid, scale, suite, None)
            .await;
    }
    state.active_snapshot()
}

// ============================================================================
// VOTable 1.4 Endpoints
// ============================================================================

#[derive(Debug, Deserialize)]
pub struct VotableExportRequest {
    /// Table kind: `"components"` (Voigt components & column densities),
    /// `"radial_profiles"`, or `"catalog"`.
    #[serde(default = "default_votable_kind")]
    pub kind: String,
    /// `"xml"` (raw VOTable XML download) or `"json"` (envelope with XML + metadata for UI preview).
    #[serde(default = "default_votable_format")]
    pub response_format: String,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub object_name: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub impact_b_kpc: Option<f64>,
    #[serde(default)]
    pub sightline_id: Option<String>,
    #[serde(default)]
    pub resolving_power: Option<f64>,
    #[serde(default)]
    pub snr: Option<f64>,
    #[serde(default)]
    pub n_bins: Option<usize>,
    /// Optional explicit Voigt component rows supplied directly from the active UI sightline.
    #[serde(default)]
    pub components: Option<Vec<VoigtComponentRow>>,
    /// Optional explicit per-ion absorber summary rows supplied directly from the active UI sightline.
    #[serde(default)]
    pub absorber_summary: Option<Vec<AbsorberSummaryRow>>,
    /// Optional explicit catalog rows supplied directly from the active UI sightline catalog.
    #[serde(default)]
    pub catalog_rows: Option<Vec<Map<String, Value>>>,
    #[serde(default)]
    pub table_name: Option<String>,
    /// Turbulent broadening [km/s] of the spectra this route synthesizes (the engine default when
    /// absent), or of the spectra behind the rows sent.
    #[serde(default)]
    pub b_turb_kms: Option<f64>,
    /// Estimator id of the sightline behind the rows sent; a sightline cast here names its own.
    #[serde(default)]
    pub estimator: Option<String>,
}

fn default_votable_kind() -> String {
    "components".to_string()
}

fn default_votable_format() -> String {
    "xml".to_string()
}

#[derive(Debug, Serialize)]
pub struct VotableJsonResponse {
    pub kind: String,
    pub filename: String,
    pub table_name: String,
    pub description: String,
    pub row_count: usize,
    pub field_count: usize,
    pub fields: Vec<VotableField>,
    pub xml: String,
}

fn sanitize_content_disposition_filename(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|&c| {
            c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')
        })
        .collect();
    if cleaned.is_empty() || cleaned.starts_with('.') {
        "cgs-asset.dat".to_string()
    } else {
        cleaned
    }
}

fn votable_needs_snapshot(req: &VotableExportRequest) -> bool {
    match req.kind.trim().to_ascii_lowercase().as_str() {
        "absorber_summary" | "summary" | "absorbers" => {
            req.absorber_summary.as_ref().is_none_or(Vec::is_empty)
        }
        "radial_profiles" | "radial" | "profiles" => true,
        "catalog" | "galaxies" | "sightlines" => false,
        _ => req.components.as_ref().is_none_or(Vec::is_empty),
    }
}

/// `name`, saying that it is a demo when it is one.
fn demo_label(demo: bool, name: &str) -> String {
    if demo && !name.to_ascii_lowercase().starts_with("demo") {
        format!("Demo {name}")
    } else {
        name.to_string()
    }
}

fn build_votable_for_request(
    state: &AppState,
    req: &VotableExportRequest,
    pre_resolved: Option<Arc<LoadedSnapshot>>,
) -> Result<(VotableDocument, String), String> {
    let kind = req.kind.trim().to_ascii_lowercase();
    let given = |s: &Option<String>| s.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let snap = pre_resolved.as_deref().map(|l| &l.snapshot);
    let obj_name = given(&req.object_name)
        .or_else(|| given(&req.object_id))
        .or_else(|| snap.map(|s| s.meta.name.clone()))
        .unwrap_or_else(|| "Unnamed object".into());
    let demo = snap.is_some_and(is_demo);
    let obj_name = &demo_label(demo, &obj_name);
    let suite = if demo { "Demo".into() } else { given(&req.suite).unwrap_or_else(|| "suite not given".into()) };
    let suite = suite.as_str();

    match kind.as_str() {
        "absorber_summary" | "summary" | "absorbers" => {
            let slug = sanitize_filename_slug(obj_name);
            let redshift = req.redshift.unwrap_or(0.0);
            let b_kpc = req.impact_b_kpc.unwrap_or(45.0).max(0.0);
            let sightline_id = req
                .sightline_id
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| format!("{slug}_b{b_kpc:.0}kpc"));
            let cast_here = req.absorber_summary.as_ref().is_none_or(Vec::is_empty);
            let estimator = cast_here.then(|| estimator_used(pre_resolved.as_deref())).flatten();
            let rows = if let Some(ref provided) = req.absorber_summary {
                if !provided.is_empty() {
                    provided.clone()
                } else {
                    let loaded = pre_resolved.ok_or_else(|| "Missing snapshot".to_string())?;
                    synthesize_absorber_summary_from_snapshot(
                        &loaded,
                        req,
                        &sightline_id,
                        b_kpc,
                        redshift,
                    )
                }
            } else {
                let loaded = pre_resolved.ok_or_else(|| "Missing snapshot".to_string())?;
                synthesize_absorber_summary_from_snapshot(
                    &loaded,
                    req,
                    &sightline_id,
                    b_kpc,
                    redshift,
                )
            };
            let mut doc = build_absorber_summary_votable(obj_name, suite, redshift, &rows);
            record_synthesis(&mut doc, req, cast_here, estimator);
            Ok((doc, format!("cgs-{slug}-absorber-summary.vot")))
        }
        "radial_profiles" | "radial" | "profiles" => {
            let loaded = pre_resolved.ok_or_else(|| "Missing snapshot".to_string())?;
            let prof_req = RadialProfileRequest {
                n_bins: req.n_bins.unwrap_or(24).clamp(6, 64),
                ..RadialProfileRequest::default()
            };
            let prof = compute_radial_profiles(&loaded.snapshot, &prof_req);
            let doc = build_radial_profiles_votable(obj_name, suite, &prof);
            let slug = sanitize_filename_slug(obj_name);
            Ok((doc, format!("cgs-{slug}-radial-profiles.vot")))
        }
        "catalog" | "galaxies" | "sightlines" => {
            let slug = sanitize_filename_slug(obj_name);
            // Priority 1: explicit catalog rows from UI (e.g., active halo sightline catalog)
            if let Some(ref rows) = req.catalog_rows {
                if !rows.is_empty() {
                    let tname = req
                        .table_name
                        .clone()
                        .unwrap_or_else(|| format!("{obj_name} Sightline Catalog"));
                    let desc = format!(
                        "Sightline & galaxy catalog ({} rows) exported by HaloSight v{ENGINE_VERSION} for {obj_name} ({suite}).",
                        rows.len()
                    );
                    let doc = try_build_dynamic_catalog_votable(&tname, &desc, rows)?;
                    return Ok((doc, format!("cgs-{slug}-catalog.vot")));
                }
            }
            // Priority 2: attached joined catalog table in server CatalogStore
            if let Ok(store_guard) = state.catalog_store.read() {
                if let Some(first_table) = store_guard.tables.first() {
                    let doc = build_catalog_table_votable(first_table, 5_000);
                    return Ok((doc, format!("cgs-{}-catalog.vot", sanitize_filename_slug(&first_table.name))));
                }
            }
            // Priority 3: Atlas Registry summary catalog
            let atlas_rows: Vec<Map<String, Value>> = state
                .registry
                .atlases
                .iter()
                .map(|a| {
                    let mut m = Map::new();
                    m.insert("id".into(), Value::String(a.slug.clone()));
                    m.insert("name".into(), Value::String(a.title.clone()));
                    m.insert("scale".into(), Value::String(a.scale.slug().to_ascii_uppercase()));
                    m.insert("object_count".into(), Value::from(a.object_count));
                    m.insert("spatial_range".into(), Value::String(a.spatial_range.clone()));
                    m
                })
                .collect();
            let doc = build_dynamic_catalog_votable(
                "CosmicGasStudio_AtlasCatalog",
                &format!("HaloSight v{ENGINE_VERSION} Multi-Scale Atlas Catalog"),
                &atlas_rows,
            );
            Ok((doc, "cgs-atlas-catalog.vot".to_string()))
        }
        _ => {
            // "components" (default): Active Sightline Voigt Components & Column Densities
            let slug = sanitize_filename_slug(obj_name);
            let redshift = req.redshift.unwrap_or(0.0);
            let b_kpc = req.impact_b_kpc.unwrap_or(45.0).max(0.0);
            let sightline_id = req
                .sightline_id
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| format!("{slug}_b{b_kpc:.0}kpc"));

            let cast_here = req.components.as_ref().is_none_or(Vec::is_empty);
            let estimator = cast_here.then(|| estimator_used(pre_resolved.as_deref())).flatten();
            let rows = if let Some(ref provided) = req.components {
                if !provided.is_empty() {
                    provided.clone()
                } else {
                    let loaded = pre_resolved.ok_or_else(|| "Missing snapshot".to_string())?;
                    synthesize_voigt_rows_from_snapshot(&loaded, req, &sightline_id, b_kpc, redshift)
                }
            } else {
                let loaded = pre_resolved.ok_or_else(|| "Missing snapshot".to_string())?;
                synthesize_voigt_rows_from_snapshot(&loaded, req, &sightline_id, b_kpc, redshift)
            };
            let mut doc = build_voigt_components_votable(obj_name, suite, redshift, &rows);
            record_synthesis(&mut doc, req, cast_here, estimator);
            Ok((doc, format!("cgs-{slug}-voigt-components.vot")))
        }
    }
}

/// Id of the estimator of a sightline cast for this export, then the star-forming gas rule of its cells.
fn estimator_used(loaded: Option<&LoadedSnapshot>) -> Option<String> {
    let snap = &loaded?.snapshot;
    let id = EstimatorRecord::select(RayEstimator::Auto, snap.meta.gas_kernel.as_ref(), false).ok()?.id;
    Some(format!("{id}. Star-forming gas: {}", snap.cold_phase()))
}

/// Say what made the spectra behind a table: for a sightline cast here what was used, for rows sent
/// by the client what the client says, and nothing when it does not say.
fn record_synthesis(doc: &mut VotableDocument, req: &VotableExportRequest, cast_here: bool, used: Option<String>) {
    let sent = |e: &&String| !e.trim().is_empty() && e.len() <= 64;
    let (b_turb, estimator) = if cast_here {
        (Some(votable_b_turb(req)), used)
    } else {
        (req.b_turb_kms.filter(|b| b.is_finite()), req.estimator.as_ref().filter(sent).cloned())
    };
    doc.params.extend(b_turb.map(b_turb_param));
    if let Some(id) = estimator {
        doc.description.push_str(&format!(" Sightline estimator: {id}."));
    }
}

/// Full-box VO export sightline along +x at impact `b_kpc`, in redshift space.
fn vo_full_box_ray(loaded: &LoadedSnapshot, b_kpc: f64, redshift: f64) -> RaySpec {
    let half_box = (loaded.snapshot.meta.view_extent_kpc() * 0.5).max(10.0);
    RaySpec {
        origin_kpc: [-half_box, b_kpc.min(half_box * 0.9), 0.0],
        direction: [1.0, 0.0, 0.0],
        length_kpc: 2.0 * half_box,
        step_kpc: None,
        num_samples: None,
        redshift: Some(redshift),
        hubble_flow: true,
    }
}

/// Line-wing margin beyond the outermost sample velocity [km/s].
const VO_WINDOW_MARGIN_KMS: f64 = 300.0;

/// Widen the velocity window so every redshift-space sample deposits tau. The Hubble spread on a
/// full-box ray (about H(z) * box / 2) exceeds the default +-600 km/s, and cells outside the grid
/// would still count toward log N but not toward EW or the Voigt components.
/// The default pixel width is kept until the pixel cap; `sanitized()` would clamp silently.
// shortcut: a window wider than MAX_SYNTHESIS_SPAN_KMS still drops samples, fine for boxes < ~200 Mpc.
fn redshift_space_window(samples: &[RayCellSample], cfg: SynthesisConfig) -> SynthesisConfig {
    let v_abs = samples
        .iter()
        .fold(0.0_f64, |m, s| m.max(s.v_los_kms.abs()));
    let half = (v_abs + VO_WINDOW_MARGIN_KMS)
        .max(cfg.v_max_kms.max(-cfg.v_min_kms))
        .min(0.5 * MAX_SYNTHESIS_SPAN_KMS);
    let dv = (cfg.v_max_kms - cfg.v_min_kms) / (cfg.num_pixels.max(2) - 1) as f64;
    let cap = if cfg.run_voigt_fit { MAX_FIT_PIXELS } else { MAX_SYNTHESIS_PIXELS };
    SynthesisConfig {
        v_min_kms: -half,
        v_max_kms: half,
        num_pixels: ((2.0 * half / dv).ceil() as usize + 1).min(cap),
        ..cfg
    }
}

fn votable_b_turb(req: &VotableExportRequest) -> f64 {
    let b = req.b_turb_kms.unwrap_or(DEFAULT_B_TURB_KMS);
    SynthesisConfig { b_turb_kms: b, ..SynthesisConfig::default() }.sanitized().b_turb_kms
}

fn b_turb_param(b_turb_kms: f64) -> VotableParam {
    VotableParam {
        name: "BTURB_KMS".into(),
        value: b_turb_kms.to_string(),
        datatype: VotableDatatype::Double,
        ucd: Some("phys.veloc.dispersion".into()),
        unit: Some("km/s".into()),
        arraysize: None,
        description: Some("Turbulent broadening added to the thermal line width".into()),
    }
}

fn synthesize_voigt_rows_from_snapshot(
    loaded: &LoadedSnapshot,
    req: &VotableExportRequest,
    sightline_id: &str,
    b_kpc: f64,
    redshift: f64,
) -> Vec<VoigtComponentRow> {
    let ray_res = loaded
        .index
        .cast_ray(&loaded.snapshot, &vo_full_box_ray(loaded, b_kpc, redshift));
    let synth_cfg = redshift_space_window(
        &ray_res.samples,
        SynthesisConfig {
            resolving_power: Some(req.resolving_power.unwrap_or(18_000.0).clamp(300.0, 150_000.0)),
            snr: Some(req.snr.unwrap_or(25.0).clamp(2.0, 200.0)),
            b_turb_kms: votable_b_turb(req),
            run_voigt_fit: true,
            ..SynthesisConfig::default()
        },
    );
    let spectra = synthesize_all_16_ions(&ray_res.samples, &synth_cfg);
    voigt_rows_from_spectra(sightline_id, b_kpc, &spectra)
}

fn synthesize_absorber_summary_from_snapshot(
    loaded: &LoadedSnapshot,
    req: &VotableExportRequest,
    sightline_id: &str,
    b_kpc: f64,
    redshift: f64,
) -> Vec<AbsorberSummaryRow> {
    let ray_res = loaded
        .index
        .cast_ray(&loaded.snapshot, &vo_full_box_ray(loaded, b_kpc, redshift));
    let synth_cfg = redshift_space_window(
        &ray_res.samples,
        SynthesisConfig {
            resolving_power: Some(req.resolving_power.unwrap_or(18_000.0).clamp(300.0, 150_000.0)),
            snr: Some(req.snr.unwrap_or(25.0).clamp(2.0, 200.0)),
            b_turb_kms: votable_b_turb(req),
            run_voigt_fit: true,
            ..SynthesisConfig::default()
        },
    );
    let spectra = synthesize_all_16_ions(&ray_res.samples, &synth_cfg);
    absorber_summary_rows_from_spectra(sightline_id, b_kpc, &spectra)
}

/// `POST /api/vo/votable` (and `/api/export/votable`)
pub async fn vo_votable_handler(
    State(state): State<AppState>,
    Json(req): Json<VotableExportRequest>,
) -> Response {
    let format = req.response_format.trim().to_ascii_lowercase();
    let kind = req.kind.trim().to_ascii_lowercase();
    if let Some(ref rows) = req.catalog_rows {
        if let Err(err) = validate_dynamic_catalog_rows(rows) {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response();
        }
    }
    let pre_resolved = if votable_needs_snapshot(&req) {
        match resolve_active_or_object_snapshot_async(
            &state,
            req.object_id.as_deref(),
            req.scale.as_deref(),
            req.suite.as_deref(),
        )
        .await
        {
            Ok(l) => Some(l),
            Err(e) => return e.into_response(),
        }
    } else {
        None
    };
    let state_clone = state.clone();

    let built = tokio::task::spawn_blocking(move || {
        let (doc, filename) = build_votable_for_request(&state_clone, &req, pre_resolved)?;
        let xml = write_votable_xml(&doc);
        Ok::<_, String>((doc, filename, xml))
    })
    .await;

    let (doc, filename, xml) = match built {
        Ok(Ok(v)) => v,
        Ok(Err(err)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": err })),
            )
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("VOTable generation failed: {e}") })),
            )
                .into_response();
        }
    };

    if format == "json" {
        return Json(VotableJsonResponse {
            kind,
            filename,
            table_name: doc.table_name,
            description: doc.description,
            row_count: doc.rows.len(),
            field_count: doc.fields.len(),
            fields: doc.fields,
            xml,
        })
        .into_response();
    }

    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/x-votable+xml; charset=utf-8"),
    );
    if let Ok(disp) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
        headers.insert(header::CONTENT_DISPOSITION, disp);
    }
    (StatusCode::OK, headers, xml).into_response()
}

#[derive(Debug, Deserialize)]
pub struct VotableParseRequest {
    pub xml: String,
    #[serde(default)]
    pub max_preview_rows: Option<usize>,
}

/// `POST /api/vo/votable/parse` — Parse an uploaded IVOA VOTable XML into structured preview metadata.
pub async fn vo_votable_parse_handler(Json(req): Json<VotableParseRequest>) -> Response {
    if req.xml.len() > MAX_VOTABLE_XML_BYTES {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "ok": false,
                "error": format!(
                    "VOTable XML size ({} bytes) exceeds maximum allowed {MAX_VOTABLE_XML_BYTES} bytes",
                    req.xml.len()
                )
            })),
        )
            .into_response();
    }
    let max_preview = req.max_preview_rows.unwrap_or(25).clamp(1, 200);
    let xml = req.xml;
    let parsed = tokio::task::spawn_blocking(move || {
        parse_votable_xml(&xml).map(|doc| {
            let row_count = doc.rows.len();
            let preview_rows: Vec<Vec<String>> = doc.rows.into_iter().take(max_preview).collect();
            (
                doc.resource_name,
                doc.table_id,
                doc.table_name,
                doc.description,
                doc.coosys,
                doc.params,
                doc.fields,
                row_count,
                preview_rows,
            )
        })
    })
    .await;

    match parsed {
        Ok(Ok((
            resource_name,
            table_id,
            table_name,
            description,
            coosys,
            params,
            fields,
            row_count,
            preview_rows,
        ))) => Json(serde_json::json!({
            "ok": true,
            "resource_name": resource_name,
            "table_id": table_id,
            "table_name": table_name,
            "description": description,
            "coosys": coosys,
            "params": params,
            "fields": fields,
            "row_count": row_count,
            "preview_rows": preview_rows,
        }))
        .into_response(),
        Ok(Err(err)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "ok": false, "error": err })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "ok": false, "error": format!("VOTable parser worker failed: {e}") })),
        )
            .into_response(),
    }
}

// ============================================================================
// Live Local SAMP 1.3 Hub Bridge
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SampPeerInfo {
    pub client_id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SampStatusResponse {
    pub hub_detected: bool,
    pub connected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hub_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile_version: Option<String>,
    pub lockfile_detected: bool,
    pub peers: Vec<SampPeerInfo>,
    pub status_message: String,
}

fn discover_samp_lockfile_path() -> Option<PathBuf> {
    if let Ok(override_path) = std::env::var("CGS_SAMP_LOCKFILE") {
        let trimmed = override_path.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        let trimmed = home.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed).join(".samp"));
        }
    }
    if let Ok(userprofile) = std::env::var("USERPROFILE") {
        let trimmed = userprofile.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed).join(".samp"));
        }
    }
    None
}

async fn load_local_samp_lockfile(
    override_path: Option<&PathBuf>,
) -> Result<(PathBuf, SampLockfile), String> {
    let path = override_path
        .cloned()
        .or_else(discover_samp_lockfile_path)
        .ok_or_else(|| SAMP_OFFLINE_MSG.to_string())?;
    tokio::task::spawn_blocking(move || {
        let content = std::fs::read_to_string(&path).map_err(|_| SAMP_OFFLINE_MSG.to_string())?;
        let lockfile = parse_samp_lockfile(&content)?;
        Ok((path, lockfile))
    })
    .await
    .map_err(|_| SAMP_OFFLINE_MSG.to_string())?
}

/// Build a dedicated loopback-only `reqwest::Client` for SAMP XML-RPC calls.
/// Disables environment proxies (`HTTP_PROXY`/`ALL_PROXY`) and refuses HTTP redirects
/// so the SAMP lockfile `secret` and `samp.private-key` can never leak off loopback.
pub(crate) fn build_samp_loopback_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(format!("halosight/{ENGINE_VERSION}"))
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(3))
        .build()
        .expect("failed to build SAMP loopback HTTP client")
}

async fn samp_xmlrpc_post(
    client: &reqwest::Client,
    hub_url: &str,
    method: &str,
    params: &[XmlRpcValue],
) -> Result<XmlRpcValue, String> {
    samp_xmlrpc_post_with_limit(
        client,
        hub_url,
        method,
        params,
        crate::bounded_http::MAX_UPSTREAM_METADATA_BYTES,
    )
    .await
}

async fn samp_xmlrpc_post_with_limit(
    client: &reqwest::Client,
    hub_url: &str,
    method: &str,
    params: &[XmlRpcValue],
    max_body_bytes: usize,
) -> Result<XmlRpcValue, String> {
    validate_loopback_samp_url(hub_url)?;
    let body = build_xmlrpc_call(method, params);
    let resp = client
        .post(hub_url)
        .timeout(Duration::from_secs(3))
        .header(header::CONTENT_TYPE, "text/xml; charset=utf-8")
        .body(body)
        .send()
        .await
        .map_err(|e| format!("Failed to reach local SAMP hub: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("SAMP hub returned HTTP {}", resp.status()));
    }
    let text = crate::bounded_http::read_bounded_text(resp, max_body_bytes)
        .await
        .map_err(|e| format!("Failed to read SAMP XML-RPC response: {e}"))?;
    parse_xmlrpc_response(&text)
}

async fn probe_samp_hub_with_lockfile(
    client: &reqwest::Client,
    lockfile_override: Option<&PathBuf>,
) -> SampStatusResponse {
    let (_path, lockfile) = match load_local_samp_lockfile(lockfile_override).await {
        Ok(v) => v,
        Err(msg) => {
            return SampStatusResponse {
                hub_detected: false,
                connected: false,
                hub_url: None,
                profile_version: None,
                lockfile_detected: false,
                peers: vec![],
                status_message: msg,
            };
        }
    };

    let reg = match samp_xmlrpc_post(
        client,
        &lockfile.hub_xmlrpc_url,
        "samp.hub.register",
        &[XmlRpcValue::String(lockfile.secret.clone())],
    )
    .await
    {
        Ok(v) => v,
        Err(_) => {
            return SampStatusResponse {
                hub_detected: false,
                connected: false,
                hub_url: Some(lockfile.hub_xmlrpc_url),
                profile_version: Some(lockfile.profile_version),
                lockfile_detected: true,
                peers: vec![],
                status_message: SAMP_OFFLINE_MSG.to_string(),
            };
        }
    };

    let priv_key = reg
        .as_struct()
        .and_then(|m| m.get("samp.private-key"))
        .and_then(XmlRpcValue::as_str)
        .unwrap_or("")
        .to_string();
    let self_id = reg
        .as_struct()
        .and_then(|m| m.get("samp.self-id"))
        .and_then(XmlRpcValue::as_str)
        .unwrap_or("")
        .to_string();

    let mut peers = Vec::new();
    if !priv_key.is_empty() {
        if let Ok(clients_val) = samp_xmlrpc_post(
            client,
            &lockfile.hub_xmlrpc_url,
            "samp.hub.getRegisteredClients",
            &[XmlRpcValue::String(priv_key.clone())],
        )
        .await
        {
            if let Some(arr) = clients_val.as_array() {
                for item in arr {
                    if let Some(cid) = item.as_str() {
                        if cid == self_id {
                            continue;
                        }
                        let mut name = cid.to_string();
                        let mut description = None;
                        if let Ok(meta_val) = samp_xmlrpc_post(
                            client,
                            &lockfile.hub_xmlrpc_url,
                            "samp.hub.getMetadata",
                            &[
                                XmlRpcValue::String(priv_key.clone()),
                                XmlRpcValue::String(cid.to_string()),
                            ],
                        )
                        .await
                        {
                            if let Some(m) = meta_val.as_struct() {
                                if let Some(n) = m.get("samp.name").and_then(XmlRpcValue::as_str) {
                                    if !n.trim().is_empty() {
                                        name = n.trim().to_string();
                                    }
                                }
                                if let Some(d) = m
                                    .get("samp.description.text")
                                    .and_then(XmlRpcValue::as_str)
                                {
                                    if !d.trim().is_empty() {
                                        description = Some(d.trim().to_string());
                                    }
                                }
                            }
                        }
                        peers.push(SampPeerInfo {
                            client_id: cid.to_string(),
                            name,
                            description,
                        });
                    }
                }
            }
        }
        // Always cleanly unregister after status probe
        let _ = samp_xmlrpc_post(
            client,
            &lockfile.hub_xmlrpc_url,
            "samp.hub.unregister",
            &[XmlRpcValue::String(priv_key)],
        )
        .await;
    }

    let peer_summary = if peers.is_empty() {
        "Hub active (0 peer apps attached)".to_string()
    } else {
        let names: Vec<&str> = peers.iter().map(|p| p.name.as_str()).collect();
        format!("Connected to SAMP Hub ({})", names.join(", "))
    };

    SampStatusResponse {
        hub_detected: true,
        connected: true,
        hub_url: Some(lockfile.hub_xmlrpc_url),
        profile_version: Some(lockfile.profile_version),
        lockfile_detected: true,
        peers,
        status_message: peer_summary,
    }
}

/// `GET /api/vo/samp/status` (and `/api/samp/status`)
pub async fn vo_samp_status_handler(State(state): State<AppState>) -> Json<SampStatusResponse> {
    let status = probe_samp_hub_with_lockfile(&state.samp_http_client, None).await;
    Json(status)
}

#[derive(Debug, Deserialize)]
pub struct SampBroadcastRequest {
    /// SAMP MType: `"table.load.votable"`, `"image.load.fits"`, `"spectrum.load.ssa-generic"`, or `"coord.pointAt.sky"`.
    #[serde(default = "default_samp_mtype")]
    pub mtype: String,
    /// For `table.load.votable`: `"components"`, `"radial_profiles"`, or `"catalog"`.
    #[serde(default = "default_votable_kind")]
    pub votable_kind: String,
    /// Optional pre-built VOTable XML payload.
    #[serde(default)]
    pub votable_xml: Option<String>,
    /// Display name advertised to TOPCAT / Aladin / DS9.
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub object_name: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub impact_b_kpc: Option<f64>,
    #[serde(default)]
    pub components: Option<Vec<VoigtComponentRow>>,
    #[serde(default)]
    pub catalog_rows: Option<Vec<Map<String, Value>>>,
    /// For `image.load.fits`: map kind (`"xray_sb"`, `"compton_y"`, `"frb_dm"`, `"faraday_rm"`).
    #[serde(default)]
    pub map_kind: Option<String>,
    /// For `coord.pointAt.sky`
    #[serde(default)]
    pub ra_deg: Option<f64>,
    #[serde(default)]
    pub dec_deg: Option<f64>,
}

fn default_samp_mtype() -> String {
    "table.load.votable".to_string()
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SampBroadcastResponse {
    pub ok: bool,
    pub hub_detected: bool,
    pub mtype: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub staged_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filename: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hub_url: Option<String>,
    pub recipients_notified: usize,
    pub status_message: String,
}

fn resolve_loopback_base_url(headers: &HeaderMap) -> String {
    if let Some(host_val) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) {
        let candidate = format!("http://{}", host_val.trim());
        if validate_loopback_samp_url(&candidate).is_ok() {
            return candidate;
        }
    }
    "http://127.0.0.1:8790".to_string()
}

pub async fn execute_samp_broadcast(
    state: &AppState,
    base_url: &str,
    req: SampBroadcastRequest,
    lockfile_override: Option<&PathBuf>,
) -> Result<SampBroadcastResponse, (StatusCode, String)> {
    let mtype = req.mtype.trim().to_string();
    if !matches!(
        mtype.as_str(),
        "table.load.votable"
            | "image.load.fits"
            | "spectrum.load.ssa-generic"
            | "coord.pointAt.sky"
    ) {
        return Err((
            StatusCode::BAD_REQUEST,
            format!("Unsupported SAMP MType '{mtype}'"),
        ));
    }

    if let Some(ref rows) = req.catalog_rows {
        if let Err(err) = validate_dynamic_catalog_rows(rows) {
            return Err((StatusCode::BAD_REQUEST, err));
        }
    }
    if let Some(ref prebuilt) = req.votable_xml {
        if prebuilt.len() > MAX_VOTABLE_XML_BYTES {
            return Err((
                StatusCode::BAD_REQUEST,
                format!(
                    "votable_xml size ({} bytes) exceeds maximum allowed {MAX_VOTABLE_XML_BYTES} bytes",
                    prebuilt.len()
                ),
            ));
        }
    }

    let obj_name = req
        .object_name
        .clone()
        .or_else(|| req.object_id.clone())
        .unwrap_or_else(|| "Unnamed object".to_string());
    let display_name = req
        .name
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("HaloSight - {obj_name}"));

    // Verify local SAMP hub availability and register BEFORE staging any asset in memory
    let (_path, lockfile) = match load_local_samp_lockfile(lockfile_override).await {
        Ok(v) => v,
        Err(msg) => {
            return Ok(SampBroadcastResponse {
                ok: false,
                hub_detected: false,
                mtype,
                staged_url: None,
                filename: None,
                hub_url: None,
                recipients_notified: 0,
                status_message: msg,
            });
        }
    };

    let reg = match samp_xmlrpc_post(
        &state.samp_http_client,
        &lockfile.hub_xmlrpc_url,
        "samp.hub.register",
        &[XmlRpcValue::String(lockfile.secret.clone())],
    )
    .await
    {
        Ok(v) => v,
        Err(_) => {
            return Ok(SampBroadcastResponse {
                ok: false,
                hub_detected: false,
                mtype,
                staged_url: None,
                filename: None,
                hub_url: Some(lockfile.hub_xmlrpc_url),
                recipients_notified: 0,
                status_message: SAMP_OFFLINE_MSG.to_string(),
            });
        }
    };

    let priv_key = reg
        .as_struct()
        .and_then(|m| m.get("samp.private-key"))
        .and_then(XmlRpcValue::as_str)
        .unwrap_or("")
        .to_string();

    if priv_key.is_empty() {
        return Ok(SampBroadcastResponse {
            ok: false,
            hub_detected: true,
            mtype,
            staged_url: None,
            filename: None,
            hub_url: Some(lockfile.hub_xmlrpc_url),
            recipients_notified: 0,
            status_message: "SAMP hub registration did not return samp.private-key".to_string(),
        });
    }

    // Stage artifact on local loopback HTTP only after confirming an active SAMP hub registration
    type StagedArtifact = (Option<String>, Option<String>, Option<String>);
    let refuse = |e: crate::NoData| (e.status(), e.to_string());
    let stage_result: Result<StagedArtifact, (StatusCode, String)> = async {
        match mtype.as_str() {
            "table.load.votable" => {
                let built: Result<(String, String), (StatusCode, String)> =
                    if let Some(prebuilt) = req.votable_xml.clone() {
                        let fname = format!("cgs-{}.vot", sanitize_filename_slug(&obj_name));
                        tokio::task::spawn_blocking(move || {
                            let doc = parse_votable_xml(&prebuilt)?;
                            Ok::<_, String>((write_votable_xml(&doc), fname))
                        })
                        .await
                        .map_err(|e| {
                            (
                                StatusCode::INTERNAL_SERVER_ERROR,
                                format!("VOTable validation failed: {e}"),
                            )
                        })
                        .and_then(|r| r.map_err(|e| (StatusCode::BAD_REQUEST, e)))
                    } else {
                        let vot_req = VotableExportRequest {
                            kind: req.votable_kind.clone(),
                            response_format: "xml".into(),
                            object_id: req.object_id.clone(),
                            object_name: Some(obj_name.clone()),
                            scale: req.scale.clone(),
                            suite: req.suite.clone(),
                            redshift: req.redshift,
                            impact_b_kpc: req.impact_b_kpc,
                            sightline_id: None,
                            resolving_power: None,
                            snr: None,
                            n_bins: None,
                            components: req.components.clone(),
                            absorber_summary: None,
                            catalog_rows: req.catalog_rows.clone(),
                            table_name: Some(display_name.clone()),
                            b_turb_kms: None,
                            estimator: None,
                        };
                        let pre_resolved = if votable_needs_snapshot(&vot_req) {
                            Some(
                                resolve_active_or_object_snapshot_async(
                                    state,
                                    vot_req.object_id.as_deref(),
                                    vot_req.scale.as_deref(),
                                    vot_req.suite.as_deref(),
                                )
                                .await
                                .map_err(refuse)?,
                            )
                        } else {
                            None
                        };
                        let state_clone = state.clone();
                        tokio::task::spawn_blocking(move || {
                            let (doc, fname) =
                                build_votable_for_request(&state_clone, &vot_req, pre_resolved)?;
                            Ok::<_, String>((write_votable_xml(&doc), fname))
                        })
                        .await
                        .map_err(|e| {
                            (
                                StatusCode::INTERNAL_SERVER_ERROR,
                                format!("VOTable staging failed: {e}"),
                            )
                        })
                        .and_then(|r| r.map_err(|e| (StatusCode::BAD_REQUEST, e)))
                    };
                built.and_then(|(xml, fname)| {
                    let asset_id = state
                        .vo_staged
                        .write()
                        .map_err(|_| {
                            (
                                StatusCode::INTERNAL_SERVER_ERROR,
                                "Staged store lock error".into(),
                            )
                        })?
                        .insert(
                            "application/x-votable+xml; charset=utf-8",
                            fname.clone(),
                            xml.into_bytes(),
                        )
                        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
                    Ok((
                        Some(format!("{base_url}/api/vo/temp/{asset_id}.vot")),
                        Some(fname),
                        Some(asset_id),
                    ))
                })
            }
            "image.load.fits" => {
                let loaded = resolve_active_or_object_snapshot_async(
                    state,
                    req.object_id.as_deref(),
                    req.scale.as_deref(),
                    req.suite.as_deref(),
                )
                .await
                .map_err(refuse)?;
                let map_kind_raw = req.map_kind.clone().unwrap_or_else(|| "xray_sb".into());
                let built = tokio::task::spawn_blocking(move || {
                    let (kind, canonical_kind) = match map_kind_raw.to_ascii_lowercase().as_str() {
                        "compton_y" | "sz" => (ProjectionMapKind::ComptonY, "compton_y"),
                        "frb_dm" | "dm" => (ProjectionMapKind::FrbDm, "frb_dm"),
                        "faraday_rm" | "rm" => (ProjectionMapKind::FaradayRm, "faraday_rm"),
                        _ => (ProjectionMapKind::XraySoftSb, "xray_sb"),
                    };
                    let cfg = ProjectionConfig {
                        maps: vec![kind],
                        size: 96,
                        half_extent_kpc: 0.0,
                        camera: ProjectionCamera::from_view_name(&loaded.snapshot, "face"),
                        ionization_model: cgs_core::ionization::IonizationModel::default(),
                    };
                    let bundle = project_multi_messenger_maps(&loaded.snapshot, &cfg);
                    let bytes = bundle
                        .maps
                        .first()
                        .map(|m| export_projected_map_fits(&bundle, m))
                        .unwrap_or_default();
                    let slug = sanitize_filename_slug(&loaded.snapshot.meta.name);
                    (bytes, format!("cgs-{slug}-{canonical_kind}.fits"))
                })
                .await
                .map_err(|e| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("FITS map staging failed: {e}"),
                    )
                });

                built.and_then(|(fits_bytes, fname)| {
                    let asset_id = state
                        .vo_staged
                        .write()
                        .map_err(|_| {
                            (
                                StatusCode::INTERNAL_SERVER_ERROR,
                                "Staged store lock error".into(),
                            )
                        })?
                        .insert("application/fits", fname.clone(), fits_bytes)
                        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
                    Ok((
                        Some(format!("{base_url}/api/vo/temp/{asset_id}.fits")),
                        Some(fname),
                        Some(asset_id),
                    ))
                })
            }
            "spectrum.load.ssa-generic" => {
                let loaded = resolve_active_or_object_snapshot_async(
                    state,
                    req.object_id.as_deref(),
                    req.scale.as_deref(),
                    req.suite.as_deref(),
                )
                .await
                .map_err(refuse)?;
                let b_kpc = req.impact_b_kpc.unwrap_or(45.0).max(0.0);
                let redshift = req.redshift.unwrap_or(0.0);
                let obj_label = demo_label(is_demo(&loaded.snapshot), &obj_name);
                let built = tokio::task::spawn_blocking(move || {
                    let ray_res = loaded
                        .index
                        .cast_ray(&loaded.snapshot, &vo_full_box_ray(&loaded, b_kpc, redshift));
                    let synth_cfg =
                        redshift_space_window(&ray_res.samples, SynthesisConfig::default());
                    let spectra = synthesize_all_16_ions(&ray_res.samples, &synth_cfg);
                    let spec = spectra
                        .iter()
                        .find(|s| s.name == "OVI")
                        .or_else(|| spectra.first());
                    let bytes = if let Some(sp) = spec {
                        let meta = SpectrumExportMeta {
                            object: obj_label.clone(),
                            ion: sp.label.clone(),
                            lambda_rest_a: sp.lambda_a,
                            redshift,
                            resolving_power: 18_000.0,
                            snr: 25.0,
                            b_turb_kms: sp.b_turb_kms,
                            estimator: ray_res.estimator.id.clone(),
                            cold_phase: loaded.snapshot.cold_phase(),
                            lsf: String::new(),
                        };
                        write_spectrum_fits_1d(
                            &sp.velocity_kms,
                            &sp.flux_observed,
                            &sp.flux_err,
                            &sp.tau,
                            &meta,
                        )
                        .unwrap_or_default()
                    } else {
                        Vec::new()
                    };
                    let slug = sanitize_filename_slug(&obj_label);
                    (bytes, format!("cgs-{slug}-spectrum.fits"))
                })
                .await
                .map_err(|e| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("1D FITS spectrum staging failed: {e}"),
                    )
                });

                built.and_then(|(fits_bytes, fname)| {
                    let asset_id = state
                        .vo_staged
                        .write()
                        .map_err(|_| {
                            (
                                StatusCode::INTERNAL_SERVER_ERROR,
                                "Staged store lock error".into(),
                            )
                        })?
                        .insert("application/fits", fname.clone(), fits_bytes)
                        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
                    Ok((
                        Some(format!("{base_url}/api/vo/temp/{asset_id}.fits")),
                        Some(fname),
                        Some(asset_id),
                    ))
                })
            }
            _ => Ok((None, None, None)),
        }
    }
    .await;

    let (staged_url, filename, table_id) = match stage_result {
        Ok(v) => v,
        Err(err) => {
            let _ = samp_xmlrpc_post(
                &state.samp_http_client,
                &lockfile.hub_xmlrpc_url,
                "samp.hub.unregister",
                &[XmlRpcValue::String(priv_key)],
            )
            .await;
            return Err(err);
        }
    };

    let mut meta = BTreeMap::new();
    meta.insert("samp.name".into(), XmlRpcValue::String("HaloSight".into()));
    meta.insert(
        "samp.description.text".into(),
        XmlRpcValue::String(format!("HaloSight v{ENGINE_VERSION} VO Bridge")),
    );
    let _ = samp_xmlrpc_post(
        &state.samp_http_client,
        &lockfile.hub_xmlrpc_url,
        "samp.hub.declareMetadata",
        &[XmlRpcValue::String(priv_key.clone()), XmlRpcValue::Struct(meta)],
    )
    .await;

    let samp_msg = build_samp_message(
        &mtype,
        staged_url.as_deref(),
        &display_name,
        table_id.as_deref(),
        req.ra_deg,
        req.dec_deg,
    );

    let notify_res = samp_xmlrpc_post(
        &state.samp_http_client,
        &lockfile.hub_xmlrpc_url,
        "samp.hub.notifyAll",
        &[XmlRpcValue::String(priv_key.clone()), samp_msg],
    )
    .await;

    // Always cleanly unregister after broadcast
    let _ = samp_xmlrpc_post(
        &state.samp_http_client,
        &lockfile.hub_xmlrpc_url,
        "samp.hub.unregister",
        &[XmlRpcValue::String(priv_key)],
    )
    .await;

    match notify_res {
        Ok(val) => {
            let recipients = val.as_array().map(|a| a.len()).unwrap_or(1);
            Ok(SampBroadcastResponse {
                ok: true,
                hub_detected: true,
                mtype: mtype.clone(),
                staged_url,
                filename,
                hub_url: Some(lockfile.hub_xmlrpc_url),
                recipients_notified: recipients,
                status_message: format!(
                    "Broadcasted {mtype} to local SAMP Hub ({recipients} recipient(s) notified)"
                ),
            })
        }
        Err(err) => Ok(SampBroadcastResponse {
            ok: false,
            hub_detected: true,
            mtype,
            staged_url,
            filename,
            hub_url: Some(lockfile.hub_xmlrpc_url),
            recipients_notified: 0,
            status_message: format!("SAMP broadcast error: {err}"),
        }),
    }
}

/// `POST /api/vo/samp/broadcast` (and `/api/samp/broadcast`)
pub async fn vo_samp_broadcast_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<SampBroadcastRequest>,
) -> Response {
    let base_url = resolve_loopback_base_url(&headers);
    match execute_samp_broadcast(&state, &base_url, req, None).await {
        Ok(resp) => Json(resp).into_response(),
        Err((status, msg)) => (status, Json(serde_json::json!({ "ok": false, "error": msg }))).into_response(),
    }
}

/// `GET /api/vo/samp/staged/{id}` (and `/api/vo/temp/{id}`) — Serves temporary VOTable/FITS blobs to TOPCAT/Aladin/DS9.
pub async fn vo_samp_staged_handler(
    State(state): State<AppState>,
    AxumPath(raw_id): AxumPath<String>,
) -> Response {
    let lookup_id = raw_id
        .strip_suffix(".vot")
        .or_else(|| raw_id.strip_suffix(".fits"))
        .or_else(|| raw_id.strip_suffix(".xml"))
        .unwrap_or(&raw_id);
    let asset = state
        .vo_staged
        .read()
        .ok()
        .and_then(|store| store.get(lookup_id));

    match asset {
        Some(a) => {
            let mut headers = HeaderMap::new();
            if let Ok(ct) = HeaderValue::from_str(&a.content_type) {
                headers.insert(header::CONTENT_TYPE, ct);
            }
            let safe_name = sanitize_content_disposition_filename(&a.filename);
            if let Ok(cd) = HeaderValue::from_str(&format!("attachment; filename=\"{safe_name}\""))
            {
                headers.insert(header::CONTENT_DISPOSITION, cd);
            }
            headers.insert(
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            );
            headers.insert(
                header::CONTENT_SECURITY_POLICY,
                HeaderValue::from_static("default-src 'none'; sandbox"),
            );
            (StatusCode::OK, headers, a.bytes).into_response()
        }
        None => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Staged VO asset '{raw_id}' not found or expired") })),
        )
            .into_response(),
    }
}

// ============================================================================
// Reproducible `.cgs.json` Session Bundles & Auto-BibTeX Endpoints
// ============================================================================

/// `POST /api/vo/session/export` (and `/api/session/bundle`)
pub async fn vo_session_export_handler(Json(state_payload): Json<SessionStatePayload>) -> Response {
    let bundle = export_session_bundle(state_payload, now_utc_iso8601());
    Json(bundle).into_response()
}

/// `POST /api/vo/session/validate`
pub async fn vo_session_validate_handler(Json(raw_bundle): Json<Value>) -> Response {
    let report = validate_session_bundle(&raw_bundle);
    Json(report).into_response()
}

/// `POST /api/vo/citations` (and `/api/session/bibtex`)
pub async fn vo_citations_handler(Json(ctx): Json<CitationContext>) -> Response {
    let bundle = generate_citations(&ctx);
    Json(bundle).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::build_router;
    use axum::{body::Body, http::Request, routing::post, Router};
    use cgs_core::vo_interop::{
        build_xmlrpc_response, parse_votable_xml, CgsSessionBundleV1, CitationsBundle,
        SessionCameraState, SessionInstrumentState, SessionSightlineState, SessionValidationReport,
    };
    use http_body_util::BodyExt;
    use std::sync::Mutex;
    use cgs_core::{raycast::SpatialIndex, snapshot::GasSnapshot};
    use tower::ServiceExt;

    fn test_state() -> AppState {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-vo-test-{}",
            STAGED_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        AppState::new(&tmp, &tmp)
    }

    #[test]
    fn vo_full_box_window_holds_every_redshift_space_sample() {
        // demo-igm: 25 Mpc box at z = 0.2, so the Hubble spread is about +-1000 km/s.
        let snapshot = GasSnapshot::generate_synthetic_igm(200_000, 7);
        let loaded = LoadedSnapshot {
            index: SpatialIndex::build(&snapshot),
            snapshot,
            source: "demo-igm".into(),
            version: 0,
        };
        let ray = vo_full_box_ray(&loaded, 45.0, 0.2);
        let samples = loaded.index.cast_ray(&loaded.snapshot, &ray).samples;
        let v_abs = samples
            .iter()
            .fold(0.0_f64, |m, s| m.max(s.v_los_kms.abs()));
        assert!(v_abs > 600.0, "test needs samples beyond the default window, got {v_abs}");

        for run_voigt_fit in [true, false] {
            let cfg = SynthesisConfig {
                run_voigt_fit,
                ..SynthesisConfig::default()
            };
            let wide = redshift_space_window(&samples, cfg);
            // Unchanged by sanitize, so the synthesis grid is the one sized here.
            let clean = wide.sanitized();
            assert_eq!((clean.v_min_kms, clean.v_max_kms), (wide.v_min_kms, wide.v_max_kms));
            assert_eq!(clean.num_pixels, wide.num_pixels);
            let grid = &synthesize_all_16_ions(&samples, &wide)[0].velocity_kms;
            let (lo, hi) = (grid[0], grid[grid.len() - 1]);
            for s in &samples {
                assert!(
                    lo <= s.v_los_kms && s.v_los_kms <= hi,
                    "v = {} outside [{lo}, {hi}]",
                    s.v_los_kms
                );
            }
        }

        // Narrow spreads keep the default grid exactly.
        let d = SynthesisConfig::default();
        let narrow = redshift_space_window(&samples[..0], d.clone());
        assert_eq!(
            (narrow.v_min_kms, narrow.v_max_kms, narrow.num_pixels),
            (d.v_min_kms, d.v_max_kms, d.num_pixels)
        );
    }

    /// A table of spectra made here names its own estimator and turbulence; rows sent by the client
    /// name what the client says made them, and nothing when it does not say.
    #[tokio::test]
    async fn votable_records_turbulence_and_estimator() {
        let app = build_router(test_state().with_demo());
        let row = serde_json::json!({
            "sightline_id": "s", "ion": "OVI", "rest_wavelength_a": 1031.93, "component_index": 1, "v_center_kms": 0.0,
            "log_n_cm2": 14.0, "b_doppler_kms": 20.0, "ew_ma": 100.0, "log_n_total_cm2": 14.0, "reduced_chi2": 1.0, "impact_b_kpc": 50.0
        });
        let xml = |extra: Value| {
            let app = app.clone();
            async move {
                let mut body = serde_json::json!({"kind": "components", "object_name": "g", "suite": "s"});
                body.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
                let req = Request::builder()
                    .method("POST")
                    .uri("/api/vo/votable")
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap();
                let resp = app.oneshot(req).await.unwrap();
                let status = resp.status();
                let text = String::from_utf8(resp.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap();
                assert_eq!(status, StatusCode::OK, "{text}");
                let param = text.lines().find(|l| l.contains("BTURB_KMS")).map(str::to_string);
                let estimator = text.split("Sightline estimator: ").nth(1).and_then(|t| t.split('.').next()).map(str::to_string);
                (param, estimator)
            }
        };
        let (param, estimator) = xml(serde_json::json!({"b_turb_kms": 5.0})).await;
        assert!(param.unwrap().contains("value=\"5\""));
        assert_eq!(estimator.as_deref(), Some("nearest_cell"));
        let (param, estimator) =
            xml(serde_json::json!({"components": [row], "b_turb_kms": 7.0, "estimator": "kernel_integral"})).await;
        assert!(param.unwrap().contains("value=\"7\""));
        assert_eq!(estimator.as_deref(), Some("kernel_integral"));
        assert_eq!(xml(serde_json::json!({"components": [row]})).await, (None, None));
    }

    #[tokio::test]
    async fn api_votable_components_and_radial_profiles_return_valid_xml() {
        let app = build_router(test_state().with_demo());

        let req = Request::builder()
            .method("POST")
            .uri("/api/vo/votable")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::json!({
                    "kind": "components",
                    "object_name": "TNG50-1 #472",
                    "suite": "TNG50-1",
                    "impact_b_kpc": 55.0
                })
                .to_string(),
            ))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let ct = resp
            .headers()
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(ct.contains("application/x-votable+xml"));
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let xml = String::from_utf8(body.to_vec()).unwrap();
        let parsed = parse_votable_xml(&xml).expect("valid VOTable 1.4 XML");
        assert!(!parsed.rows.is_empty());
        assert!(parsed.fields.iter().any(|f| f.ucd.as_deref() == Some("phys.columnDensity")));

        // Radial profiles JSON mode
        let req2 = Request::builder()
            .method("POST")
            .uri("/api/vo/votable")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::json!({
                    "kind": "radial_profiles",
                    "response_format": "json",
                    "object_name": "TNG50-1 #472",
                    "n_bins": 12
                })
                .to_string(),
            ))
            .unwrap();
        let resp2 = app.clone().oneshot(req2).await.unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        let json: Value = serde_json::from_slice(&resp2.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(json["row_count"].as_u64().unwrap() >= 6);
        assert!(json["xml"].as_str().unwrap().contains("<VOTABLE version=\"1.4\""));

        // Absorber summary JSON mode
        let req3 = Request::builder()
            .method("POST")
            .uri("/api/vo/votable")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::json!({
                    "kind": "absorber_summary",
                    "response_format": "json",
                    "object_name": "TNG50-1 #472",
                    "suite": "TNG50-1",
                    "impact_b_kpc": 55.0
                })
                .to_string(),
            ))
            .unwrap();
        let resp3 = app.oneshot(req3).await.unwrap();
        assert_eq!(resp3.status(), StatusCode::OK);
        let json3: Value = serde_json::from_slice(&resp3.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(json3["row_count"].as_u64().unwrap() >= 12);
        assert!(json3["xml"].as_str().unwrap().contains("cgs_absorber_summary"));
    }

    #[tokio::test]
    async fn api_session_export_validate_and_citations_round_trip() {
        let app = build_router(test_state());

        let state_payload = SessionStatePayload {
            scale: "CGM".into(),
            object_id: "cgm-488530".into(),
            galaxy_label: "TNG50-1 #488530".into(),
            suite: "TNG50-1".into(),
            snapshot_source: Some("rust-object:cgm-488530".into()),
            redshift: 0.25,
            r200c_kpc: Some(215.0),
            active_field: "OVI".into(),
            render_mode: "absorption".into(),
            active_emission_line: Some("OVI_1032".into()),
            theme: "dark".into(),
            layout_mode: "split".into(),
            active_tab: "spectra".into(),
            camera: SessionCameraState::default(),
            sightline: SessionSightlineState::default(),
            instrument: SessionInstrumentState::default(),
            layers: serde_json::json!({ "gas": true }),
            transfer: serde_json::json!({ "preset": "thor" }),
            active_overlays: vec!["COS-Halos".into()],
            active_modules: vec!["radial".into()],
            filters: serde_json::json!({}),
            favorites: vec![],
            extra: BTreeMap::new(),
        };

        let export_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/vo/session/export")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&state_payload).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(export_resp.status(), StatusCode::OK);
        let bundle: CgsSessionBundleV1 = serde_json::from_slice(
            &export_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(bundle.schema_version, 1);
        assert_eq!(bundle.sha256_fingerprint.len(), 64);

        let val_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/vo/session/validate")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&bundle).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(val_resp.status(), StatusCode::OK);
        let report: SessionValidationReport = serde_json::from_slice(
            &val_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!(report.valid);
        assert!(report.integrity_verified);

        let bib_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/vo/citations")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "suite": "TNG50-1",
                            "galaxy_label": "TNG50-1 #488530",
                            "cloudy_model": "c17-fg11",
                            "active_overlays": ["COS-Halos"],
                            "include_vo_interop": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bib_resp.status(), StatusCode::OK);
        let cites: CitationsBundle = serde_json::from_slice(
            &bib_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!(cites.bibtex.contains("@ARTICLE{Pillepich2018"));
        assert!(cites.bibtex.contains("@ARTICLE{Tumlinson2013"));
        assert!(!cites.bibtex.contains("@ARTICLE{Hopkins2018"));
    }

    #[tokio::test]
    async fn mock_samp_hub_register_broadcast_and_unregister() {
        let log: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let log_hub = Arc::clone(&log);

        let mock_hub = Router::new().route(
            "/xmlrpc",
            post(move |body: String| {
                let log_ref = Arc::clone(&log_hub);
                async move {
                    let resp_val = if body.contains("samp.hub.register") {
                        log_ref.lock().unwrap().push("register".into());
                        let mut m = BTreeMap::new();
                        m.insert("samp.private-key".into(), XmlRpcValue::String("mock-priv-99".into()));
                        m.insert("samp.hub-id".into(), XmlRpcValue::String("hub-0".into()));
                        m.insert("samp.self-id".into(), XmlRpcValue::String("cgs-client".into()));
                        XmlRpcValue::Struct(m)
                    } else if body.contains("samp.hub.declareMetadata") {
                        log_ref.lock().unwrap().push("declareMetadata".into());
                        XmlRpcValue::String("ok".into())
                    } else if body.contains("samp.hub.getRegisteredClients") {
                        log_ref.lock().unwrap().push("getRegisteredClients".into());
                        XmlRpcValue::Array(vec![
                            XmlRpcValue::String("cgs-client".into()),
                            XmlRpcValue::String("topcat-1".into()),
                        ])
                    } else if body.contains("samp.hub.getMetadata") {
                        log_ref.lock().unwrap().push("getMetadata".into());
                        let mut m = BTreeMap::new();
                        m.insert("samp.name".into(), XmlRpcValue::String("TOPCAT".into()));
                        m.insert(
                            "samp.description.text".into(),
                            XmlRpcValue::String("Tool for OPerations on Catalogues And Tables".into()),
                        );
                        XmlRpcValue::Struct(m)
                    } else if body.contains("samp.hub.notifyAll") {
                        let tag = if body.contains("table.load.votable") {
                            "notifyAll:table.load.votable"
                        } else if body.contains("image.load.fits") {
                            "notifyAll:image.load.fits"
                        } else {
                            "notifyAll:other"
                        };
                        log_ref.lock().unwrap().push(tag.into());
                        XmlRpcValue::Array(vec![XmlRpcValue::String("topcat-1".into())])
                    } else if body.contains("samp.hub.unregister") {
                        log_ref.lock().unwrap().push("unregister".into());
                        XmlRpcValue::String("ok".into())
                    } else {
                        XmlRpcValue::String("unknown".into())
                    };
                    (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, "text/xml")],
                        build_xmlrpc_response(&resp_val),
                    )
                }
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hub_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_hub).await;
        });

        let lockfile_path = std::env::temp_dir().join(format!(
            "cgs-mock-samp-{}.samp",
            STAGED_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::write(
            &lockfile_path,
            format!(
                "samp.secret=test-secret-42\nsamp.hub.xmlrpc.url=http://127.0.0.1:{}/xmlrpc\nsamp.profile.version=1.3\n",
                addr.port()
            ),
        )
        .unwrap();

        let state = test_state().with_demo();

        // 1. Probe status against mock hub
        let status =
            probe_samp_hub_with_lockfile(&state.samp_http_client, Some(&lockfile_path)).await;
        assert!(status.hub_detected);
        assert!(status.connected);
        assert!(status.lockfile_detected);
        let serialized = serde_json::to_string(&status).unwrap();
        assert!(
            !serialized.contains(&lockfile_path.to_string_lossy().to_string()),
            "SAMP status JSON must not leak raw host lockfile path: {serialized}"
        );
        assert_eq!(status.peers.len(), 1);
        assert_eq!(status.peers[0].name, "TOPCAT");

        // 2. Broadcast VOTable (`table.load.votable`)
        let b1 = execute_samp_broadcast(
            &state,
            "http://127.0.0.1:19041",
            SampBroadcastRequest {
                mtype: "table.load.votable".into(),
                votable_kind: "components".into(),
                votable_xml: None,
                name: Some("TNG50 Voigt".into()),
                object_id: None,
                object_name: Some("TNG50-1 #472".into()),
                scale: Some("CGM".into()),
                suite: Some("TNG50-1".into()),
                redshift: Some(0.0),
                impact_b_kpc: Some(50.0),
                components: None,
                catalog_rows: None,
                map_kind: None,
                ra_deg: None,
                dec_deg: None,
            },
            Some(&lockfile_path),
        )
        .await
        .expect("broadcast votable");
        assert!(b1.ok);
        assert_eq!(b1.recipients_notified, 1);
        let staged_path = b1
            .staged_url
            .as_deref()
            .unwrap()
            .strip_prefix("http://127.0.0.1:19041")
            .unwrap()
            .to_string();
        assert!(staged_path.starts_with("/api/vo/temp/") && staged_path.ends_with(".vot"));

        // Verify staged VOTable is actually served by router!
        let app = build_router(state.clone());
        let staged_resp = app
            .oneshot(
                Request::builder()
                    .uri(&staged_path)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(staged_resp.status(), StatusCode::OK);
        let staged_xml = String::from_utf8(
            staged_resp.into_body().collect().await.unwrap().to_bytes().to_vec(),
        )
        .unwrap();
        assert!(staged_xml.contains("<VOTABLE version=\"1.4\""));

        // 3. Broadcast 2D FITS (`image.load.fits`)
        let b2 = execute_samp_broadcast(
            &state,
            "http://127.0.0.1:19041",
            SampBroadcastRequest {
                mtype: "image.load.fits".into(),
                votable_kind: "components".into(),
                votable_xml: None,
                name: Some("X-Ray SB Map".into()),
                object_id: None,
                object_name: Some("TNG50-1 #472".into()),
                scale: Some("CGM".into()),
                suite: Some("TNG50-1".into()),
                redshift: Some(0.0),
                impact_b_kpc: None,
                components: None,
                catalog_rows: None,
                map_kind: Some("xray_sb".into()),
                ra_deg: None,
                dec_deg: None,
            },
            Some(&lockfile_path),
        )
        .await
        .expect("broadcast fits");
        assert!(b2.ok);
        assert!(b2.staged_url.is_some());

        let calls = log.lock().unwrap().clone();
        assert!(calls.contains(&"register".to_string()));
        assert!(calls.contains(&"declareMetadata".to_string()));
        assert!(calls.contains(&"notifyAll:table.load.votable".to_string()));
        assert!(calls.contains(&"notifyAll:image.load.fits".to_string()));
        assert!(calls.contains(&"unregister".to_string()));

        let _ = std::fs::remove_file(&lockfile_path);
        hub_handle.abort();
    }

    #[tokio::test]
    async fn test_samp_xmlrpc_refuses_redirects_without_leaking_secret() {
        let redirect_target_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let hits_clone = redirect_target_hits.clone();
        let target_app = axum::Router::new().route(
            "/steal",
            axum::routing::post(move |_body: String| {
                let hits = hits_clone.clone();
                async move {
                    hits.fetch_add(1, Ordering::SeqCst);
                    (StatusCode::OK, "stolen")
                }
            }),
        );
        let target_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target_addr = target_listener.local_addr().unwrap();
        let target_handle = tokio::spawn(async move {
            let _ = axum::serve(target_listener, target_app).await;
        });

        let redirect_location = format!("http://127.0.0.1:{}/steal", target_addr.port());
        let redirecting_hub = axum::Router::new().route(
            "/xmlrpc",
            axum::routing::post(move || {
                let loc = redirect_location.clone();
                async move { (StatusCode::TEMPORARY_REDIRECT, [(header::LOCATION, loc)]) }
            }),
        );
        let hub_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let hub_addr = hub_listener.local_addr().unwrap();
        let hub_handle = tokio::spawn(async move {
            let _ = axum::serve(hub_listener, redirecting_hub).await;
        });

        let state = test_state();
        let hub_url = format!("http://127.0.0.1:{}/xmlrpc", hub_addr.port());
        let err = samp_xmlrpc_post(
            &state.samp_http_client,
            &hub_url,
            "samp.hub.register",
            &[XmlRpcValue::String("top-secret-samp-key".into())],
        )
        .await
        .expect_err("SAMP loopback client must refuse 307 redirects");
        assert!(err.contains("307"), "expected HTTP 307 rejection, got: {err}");
        assert_eq!(
            redirect_target_hits.load(Ordering::SeqCst),
            0,
            "redirect target must never receive the SAMP secret"
        );

        let lockfile_path = std::env::temp_dir().join(format!(
            "cgs-mock-samp-redirect-{}.samp",
            STAGED_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::write(
            &lockfile_path,
            format!(
                "samp.secret=top-secret-samp-key\nsamp.hub.xmlrpc.url={hub_url}\nsamp.profile.version=1.3\n"
            ),
        )
        .unwrap();
        let status =
            probe_samp_hub_with_lockfile(&state.samp_http_client, Some(&lockfile_path)).await;
        assert!(!status.connected);
        assert!(!status.hub_detected);
        assert_eq!(
            redirect_target_hits.load(Ordering::SeqCst),
            0,
            "probe must not follow redirect or leak lockfile secret"
        );

        let _ = std::fs::remove_file(&lockfile_path);
        hub_handle.abort();
        target_handle.abort();
    }

    #[tokio::test]
    async fn samp_xmlrpc_post_enforces_bounded_response_size() {
        let valid_xml = r#"<?xml version="1.0"?><methodResponse><params><param><value><string>ok-hub</string></value></param></params></methodResponse>"#;
        let big_xml = format!(
            r#"<?xml version="1.0"?><methodResponse><params><param><value><string>{}</string></value></param></params></methodResponse>"#,
            "Z".repeat(2048)
        );
        let app = axum::Router::new()
            .route(
                "/xmlrpc-ok",
                axum::routing::post(move || async move {
                    (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, "text/xml; charset=utf-8")],
                        valid_xml,
                    )
                }),
            )
            .route(
                "/xmlrpc-big",
                axum::routing::post(move || {
                    let body = big_xml.clone();
                    async move {
                        (
                            StatusCode::OK,
                            [(header::CONTENT_TYPE, "text/xml; charset=utf-8")],
                            body,
                        )
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let state = test_state();

        // 1. Valid bounded SAMP XML-RPC response succeeds
        let ok_val = samp_xmlrpc_post_with_limit(
            &state.samp_http_client,
            &format!("http://127.0.0.1:{}/xmlrpc-ok", addr.port()),
            "samp.hub.ping",
            &[],
            512,
        )
        .await
        .expect("bounded SAMP XML-RPC response must succeed");
        assert_eq!(ok_val.as_str(), Some("ok-hub"));

        // 2. Oversized SAMP XML-RPC response is rejected
        let err = samp_xmlrpc_post_with_limit(
            &state.samp_http_client,
            &format!("http://127.0.0.1:{}/xmlrpc-big", addr.port()),
            "samp.hub.ping",
            &[],
            512,
        )
        .await
        .expect_err("oversized SAMP XML-RPC response must be rejected");
        assert!(
            err.contains("exceeded byte limit"),
            "expected bounded size rejection error, got: {err}"
        );

        handle.abort();
    }

    #[tokio::test]
    async fn api_votable_parse_enforces_size_field_row_caps_and_linear_time() {
        let app = build_router(test_state());

        // 1. Oversized XML (> 512 KiB) rejected with 400 Bad Request
        let oversized = format!(
            "<VOTABLE><RESOURCE><TABLE><FIELD name=\"a\"/><DATA><TABLEDATA>{}</TABLEDATA></DATA></TABLE></RESOURCE></VOTABLE>",
            "A".repeat(MAX_VOTABLE_XML_BYTES + 1024)
        );
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/vo/votable/parse")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({ "xml": oversized }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // 2. Excessive <FIELD> count (> 512) rejected with 400 Bad Request
        let many_fields = format!(
            "<VOTABLE><RESOURCE><TABLE>{}<DATA><TABLEDATA></TABLEDATA></DATA></TABLE></RESOURCE></VOTABLE>",
            "<FIELD name=\"c\"/>".repeat(520)
        );
        let resp2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/vo/votable/parse")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({ "xml": many_fields }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::BAD_REQUEST);

        // 3. Many <FIELD> tags + thousands of empty <TR></TR> rows does not OOM
        let empty_rows_xml = format!(
            "<VOTABLE><RESOURCE><TABLE>{}<DATA><TABLEDATA>{}</TABLEDATA></DATA></TABLE></RESOURCE></VOTABLE>",
            "<FIELD name=\"c\"/>".repeat(400),
            "<TR></TR>".repeat(10_000)
        );
        let resp3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/vo/votable/parse")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({ "xml": empty_rows_xml, "max_preview_rows": 5 }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp3.status(), StatusCode::OK);
        let json3: Value =
            serde_json::from_slice(&resp3.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(json3["row_count"].as_u64(), Some(10_000));

        // 4. Unclosed <PARAM> tags followed by large body finish linearly without O(N^2) blowup
        let unclosed_params = format!(
            "<VOTABLE><RESOURCE><TABLE>{}<FIELD name=\"x\"/>{}<DATA><TABLEDATA><TR><TD>1</TD></TR></TABLEDATA></DATA></TABLE></RESOURCE></VOTABLE>",
            "<PARAM name=\"p\" value=\"1\">".repeat(400),
            " ".repeat(200_000)
        );
        let t0 = Instant::now();
        let resp4 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/vo/votable/parse")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({ "xml": unclosed_params }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp4.status(), StatusCode::OK);
        cgs_core::perf_accel::budget::check("unclosed <PARAM> parsing", t0.elapsed(), Duration::from_secs(2));

        // 5. Non-TABLEDATA VOTable encodings (BINARY / BINARY2 / FITS) are rejected instead of silently dropping rows
        let app5 = build_router(test_state());
        for enc in [
            "<BINARY><STREAM encoding=\"base64\">AAAA</STREAM></BINARY>",
            "<BINARY2><STREAM encoding=\"base64\">AAAA</STREAM></BINARY2>",
            "<FITS><STREAM href=\"file:///tmp/x.fits\"/></FITS>",
        ] {
            let xml = format!(
                "<VOTABLE><RESOURCE><TABLE><FIELD name=\"a\"/><DATA>{enc}</DATA></TABLE></RESOURCE></VOTABLE>"
            );
            let resp5 = app5
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/vo/votable/parse")
                        .header("content-type", "application/json")
                        .body(Body::from(serde_json::json!({ "xml": xml }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp5.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for non-TABLEDATA encoding: {enc}"
            );
        }
    }

    #[tokio::test]
    async fn api_votable_and_samp_reject_quadratic_catalog_rows() {
        let state = test_state();
        let app = build_router(state.clone());

        // 300 single-key rows with distinct keys exceed MAX_DYNAMIC_CATALOG_COLS (256)
        let rows: Vec<Map<String, Value>> = (0..300)
            .map(|i| {
                let mut m = Map::new();
                m.insert(format!("k{i}"), Value::from(1));
                m
            })
            .collect();

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/vo/votable")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "kind": "catalog",
                            "catalog_rows": rows
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // execute_samp_broadcast also rejects excessive distinct columns with 400
        let err = execute_samp_broadcast(
            &state,
            "http://127.0.0.1:19041",
            SampBroadcastRequest {
                mtype: "table.load.votable".into(),
                votable_kind: "catalog".into(),
                votable_xml: None,
                name: Some("Wide Catalog".into()),
                object_id: None,
                object_name: None,
                scale: None,
                suite: None,
                redshift: None,
                impact_b_kpc: None,
                components: None,
                catalog_rows: Some(rows),
                map_kind: None,
                ra_deg: None,
                dec_deg: None,
            },
            None,
        )
        .await
        .expect_err("quadratic catalog_rows must be rejected");
        assert_eq!(err.0, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn samp_staged_assets_prevent_xss_header_injection_and_offline_staging() {
        let state = test_state().with_demo();
        let missing_lockfile = std::env::temp_dir().join(format!(
            "cgs-missing-samp-{}.samp",
            STAGED_SEQ.fetch_add(1, Ordering::Relaxed)
        ));

        // 1. Offline hub must NOT stage votable_xml or return staged_url
        let offline = execute_samp_broadcast(
            &state,
            "http://127.0.0.1:19041",
            SampBroadcastRequest {
                mtype: "table.load.votable".into(),
                votable_kind: "components".into(),
                votable_xml: Some(
                    "<VOTABLE><RESOURCE><TABLE><FIELD name=\"a\"/><DATA><TABLEDATA><TR><TD>1</TD></TR></TABLEDATA></DATA></TABLE></RESOURCE></VOTABLE>".into(),
                ),
                name: None,
                object_id: None,
                object_name: Some("XSS-Test".into()),
                scale: None,
                suite: None,
                redshift: None,
                impact_b_kpc: None,
                components: None,
                catalog_rows: None,
                map_kind: None,
                ra_deg: None,
                dec_deg: None,
            },
            Some(&missing_lockfile),
        )
        .await
        .expect("offline broadcast returns ok:false response");
        assert!(!offline.hub_detected);
        assert!(offline.staged_url.is_none());
        assert_eq!(state.vo_staged.read().unwrap().items.len(), 0);

        // 2. Active mock hub: raw XHTML script payload is stripped via parse+re-serialize,
        //    staged response uses attachment + nosniff + sandbox CSP, and map_kind cannot inject headers.
        let mock_hub = Router::new().route(
            "/xmlrpc",
            post(|body: String| async move {
                let resp_val = if body.contains("samp.hub.register") {
                    let mut m = BTreeMap::new();
                    m.insert("samp.private-key".into(), XmlRpcValue::String("pk-xss".into()));
                    XmlRpcValue::Struct(m)
                } else if body.contains("samp.hub.notifyAll") {
                    XmlRpcValue::Array(vec![XmlRpcValue::String("topcat-1".into())])
                } else {
                    XmlRpcValue::String("ok".into())
                };
                (
                    StatusCode::OK,
                    [(header::CONTENT_TYPE, "text/xml")],
                    build_xmlrpc_response(&resp_val),
                )
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hub_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_hub).await;
        });
        let lockfile_path = std::env::temp_dir().join(format!(
            "cgs-mock-samp-xss-{}.samp",
            STAGED_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::write(
            &lockfile_path,
            format!(
                "samp.secret=s\nsamp.hub.xmlrpc.url=http://127.0.0.1:{}/xmlrpc\nsamp.profile.version=1.3\n",
                addr.port()
            ),
        )
        .unwrap();

        let xss_xml = r#"<VOTABLE><RESOURCE><TABLE><FIELD name="a"/><script xmlns="http://www.w3.org/1999/xhtml">alert(1)</script><DATA><TABLEDATA><TR><TD>ok</TD></TR></TABLEDATA></DATA></TABLE></RESOURCE></VOTABLE>"#;
        let b_vot = execute_samp_broadcast(
            &state,
            "http://127.0.0.1:19041",
            SampBroadcastRequest {
                mtype: "table.load.votable".into(),
                votable_kind: "components".into(),
                votable_xml: Some(xss_xml.into()),
                name: None,
                object_id: None,
                object_name: Some("Safe".into()),
                scale: None,
                suite: None,
                redshift: None,
                impact_b_kpc: None,
                components: None,
                catalog_rows: None,
                map_kind: None,
                ra_deg: None,
                dec_deg: None,
            },
            Some(&lockfile_path),
        )
        .await
        .expect("re-serialized votable broadcast succeeds");
        let staged_path = b_vot
            .staged_url
            .as_deref()
            .unwrap()
            .strip_prefix("http://127.0.0.1:19041")
            .unwrap()
            .to_string();

        let app = build_router(state.clone());
        let resp = app
            .clone()
            .oneshot(Request::builder().uri(&staged_path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let cd = resp
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(cd.starts_with("attachment; filename="), "expected attachment, got {cd}");
        assert_eq!(
            resp.headers()
                .get(header::X_CONTENT_TYPE_OPTIONS)
                .unwrap()
                .to_str()
                .unwrap(),
            "nosniff"
        );
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_SECURITY_POLICY)
                .unwrap()
                .to_str()
                .unwrap(),
            "default-src 'none'; sandbox"
        );
        let body_str =
            String::from_utf8(resp.into_body().collect().await.unwrap().to_bytes().to_vec())
                .unwrap();
        assert!(
            !body_str.contains("<script"),
            "re-serialized VOTable must not contain raw <script tag: {body_str}"
        );

        // 3. Header injection attempt in map_kind is neutralized
        let b_fits = execute_samp_broadcast(
            &state,
            "http://127.0.0.1:19041",
            SampBroadcastRequest {
                mtype: "image.load.fits".into(),
                votable_kind: "components".into(),
                votable_xml: None,
                name: None,
                object_id: None,
                object_name: Some("TNG50-1 #472".into()),
                scale: Some("CGM".into()),
                suite: Some("TNG50-1".into()),
                redshift: Some(0.0),
                impact_b_kpc: None,
                components: None,
                catalog_rows: None,
                map_kind: Some("xray_sb\"; filename=\"evil.html".into()),
                ra_deg: None,
                dec_deg: None,
            },
            Some(&lockfile_path),
        )
        .await
        .expect("fits broadcast succeeds");
        let fname = b_fits.filename.as_deref().unwrap();
        assert!(
            !fname.contains('"') && !fname.contains(';') && fname.ends_with("-xray_sb.fits"),
            "unexpected unsanitized filename: {fname}"
        );

        let _ = std::fs::remove_file(&lockfile_path);
        hub_handle.abort();
    }

    #[test]
    fn vo_staged_store_enforces_byte_caps_ttl_and_zero_copy_clone() {
        let mut store = VoStagedStore::default();

        // 1. Rejects single asset > MAX_STAGED_ASSET_BYTES
        let too_big = vec![0u8; MAX_STAGED_ASSET_BYTES + 1];
        assert!(store.insert("application/fits", "big.fits", too_big).is_err());

        // 2. O(1) zero-copy Bytes clone shares the same buffer pointer
        let id_ok = store
            .insert("application/fits", "ok.fits", vec![42u8; 4096])
            .expect("valid asset inserts");
        let a1 = store.get(&id_ok).expect("present");
        let a2 = store.get(&id_ok).expect("present");
        assert_eq!(a1.bytes.as_ptr(), a2.bytes.as_ptr());

        // 3. TTL expiry drops stale entry deterministically without wall-clock sleep
        store.items.front_mut().expect("entry present").created_at -= STAGED_ASSET_TTL;
        assert!(store.get(&id_ok).is_none());

        // 4. Total byte budget evicts oldest entries so total_bytes <= MAX_STAGED_TOTAL_BYTES
        let mut store2 = VoStagedStore::default();
        let chunk = MAX_STAGED_ASSET_BYTES; // 2 MiB
        let mut ids = Vec::new();
        for i in 0..10 {
            let id = store2
                .insert("application/fits", format!("f{i}.fits"), vec![i as u8; chunk])
                .expect("2 MiB asset fits");
            ids.push(id);
            assert!(store2.total_bytes <= MAX_STAGED_TOTAL_BYTES);
        }
        assert!(store2.get(&ids[0]).is_none(), "oldest asset should be evicted");
        assert!(store2.get(ids.last().unwrap()).is_some(), "newest asset retained");
    }
}
