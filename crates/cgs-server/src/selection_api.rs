//! Axum HTTP handlers for Wave 39A (GlueViz-Style Linked Cross-View Brush & Lasso Selection Engine):
//! - `POST /api/selection/evaluate`: Evaluate stacked named subsets + boolean algebra in `rayon`-parallel FP64
//! - `POST /api/selection/mask-volume`: Stream compact `64^3` or `128^3` `u8` 3D GPU occupancy mask volume
//! - `POST /api/selection/export`: Export brushed subset as downloadable CSV or JSON
//!
//! All heavy numerical compute runs inside `tokio::task::spawn_blocking`.

use crate::{AppState, LoadedSnapshot};
use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::selection::{
    evaluate_subsets, evaluate_subsets_with_vel_grid, export_subset_csv, export_subset_json,
    voxelize_subset_mask, IonColumnContribution, LosParcelInput, PerSubsetSummary,
    SubsetIonFluxOverlay, SubsetSpec, SubsetSummary,
};
use cgs_core::snapshot::GasSnapshot;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, OnceLock};
use std::time::Instant;

static DEMO_CGM_FALLBACK: OnceLock<Arc<GasSnapshot>> = OnceLock::new();

fn demo_cgm_snapshot() -> Arc<GasSnapshot> {
    Arc::clone(DEMO_CGM_FALLBACK.get_or_init(|| {
        let mut snap = GasSnapshot::generate_synthetic_cgm(24_000, 42);
        snap.apply_eeos_cold_phase();
        Arc::new(snap)
    }))
}

#[derive(Debug, Clone, Deserialize)]
pub struct SightlinePointInput {
    pub id: Option<String>,
    pub log_nh: Option<f64>,
    pub log_t: Option<f64>,
    pub log_z: Option<f64>,
    pub b_kpc: Option<f64>,
    pub log_n: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SelectionEvaluateRequest {
    #[serde(default)]
    pub subsets: Vec<SubsetSpec>,
    #[serde(default)]
    pub los_parcels: Option<Vec<LosParcelInput>>,
    #[serde(default)]
    pub sightline_points: Option<Vec<SightlinePointInput>>,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size_kpc: Option<f64>,
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub vel_window_kms: Option<f64>,
    #[serde(default)]
    pub profile_pixels: Option<usize>,
    /// Turbulent broadening of the spectrum the overlay is drawn on [km/s]; the engine default when absent.
    #[serde(default)]
    pub b_turb_kms: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SelectionEvaluateResponse {
    pub source_label: String,
    pub is_synthetic_fallback: bool,
    pub half_width_kpc: f64,
    pub combined: SubsetSummary,
    pub per_subset: Vec<PerSubsetSummary>,
    pub ion_contributions: Vec<IonColumnContribution>,
    pub matched_los_indices: Vec<usize>,
    pub matched_sightline_indices: Vec<usize>,
    pub preview_cloud_xyz: Vec<[f32; 3]>,
    pub los_is_reference: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subset_ion_profiles: Option<Vec<SubsetIonFluxOverlay>>,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SelectionMaskVolumeRequest {
    #[serde(default)]
    pub subsets: Vec<SubsetSpec>,
    #[serde(default = "default_mask_dim")]
    pub dim: usize,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size_kpc: Option<f64>,
    #[serde(default)]
    pub preset: Option<String>,
}

fn default_mask_dim() -> usize {
    64
}

#[derive(Debug, Clone, Deserialize)]
pub struct SelectionExportRequest {
    #[serde(default)]
    pub subsets: Vec<SubsetSpec>,
    #[serde(default = "default_export_format")]
    pub format: String,
    #[serde(default = "default_max_export_rows")]
    pub max_rows: usize,
    #[serde(default)]
    pub los_parcels: Option<Vec<LosParcelInput>>,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size_kpc: Option<f64>,
    #[serde(default)]
    pub preset: Option<String>,
}

fn default_export_format() -> String {
    "csv".to_string()
}

fn default_max_export_rows() -> usize {
    50_000
}

enum ResolvedSnapshot {
    Loaded(Arc<LoadedSnapshot>),
    Synthetic(Arc<GasSnapshot>),
}

impl ResolvedSnapshot {
    fn snapshot(&self) -> &GasSnapshot {
        match self {
            Self::Loaded(l) => &l.snapshot,
            Self::Synthetic(s) => s,
        }
    }
}

async fn pre_resolve_selection_object(
    state: &AppState,
    loaded_active: &Option<Arc<LoadedSnapshot>>,
    preset: Option<&str>,
    object_id: Option<&str>,
    scale: Option<&str>,
    suite: Option<&str>,
    box_size_kpc: Option<f64>,
) -> Option<Arc<LoadedSnapshot>> {
    if preset.map(str::trim).is_some_and(|s| !s.is_empty()) || loaded_active.is_some() {
        return None;
    }
    let oid = object_id.map(str::trim).filter(|s| !s.is_empty())?;
    Some(
        state
            .get_or_build_object_snapshot_async(oid, scale, suite, box_size_kpc)
            .await,
    )
}

fn resolve_target_snapshot(
    loaded_active: Option<Arc<LoadedSnapshot>>,
    object_snap: Option<Arc<LoadedSnapshot>>,
    preset: Option<&str>,
    object_id: Option<&str>,
) -> (ResolvedSnapshot, String, bool) {
    if let Some(p) = preset.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(snap) = GasSnapshot::load_preset(p, Some(24_000)) {
            return (
                ResolvedSnapshot::Synthetic(Arc::new(snap)),
                format!("Synthetic Preset ({p})"),
                true,
            );
        }
    }
    if let Some(active) = loaded_active {
        let label = format!("Active Snapshot ({})", active.source);
        return (ResolvedSnapshot::Loaded(active), label, false);
    }
    if let Some(cached) = object_snap {
        let oid = object_id.map(str::trim).unwrap_or("object");
        let label = format!("Hosted Object Model ({oid})");
        return (ResolvedSnapshot::Loaded(cached), label, true);
    }
    (
        ResolvedSnapshot::Synthetic(demo_cgm_snapshot()),
        "Synthetic Demo CGM (no local snapshot loaded)".to_string(),
        true,
    )
}

const MAX_SUBSETS: usize = 32;
const MAX_PREDICATES_PER_SUBSET: usize = 32;
const MAX_LOS_PARCELS: usize = 16_384;
const MAX_SIGHTLINE_POINTS: usize = 16_384;

fn validate_selection_inputs(
    subsets: &[SubsetSpec],
    los_parcels: Option<&[LosParcelInput]>,
    sightline_points: Option<&[SightlinePointInput]>,
) -> Result<(), String> {
    if subsets.len() > MAX_SUBSETS {
        return Err(format!(
            "Too many subsets: {} (maximum {MAX_SUBSETS})",
            subsets.len()
        ));
    }
    for (idx, subset) in subsets.iter().enumerate() {
        if subset.predicates.len() > MAX_PREDICATES_PER_SUBSET {
            return Err(format!(
                "Subset #{idx} has {} predicates (maximum {MAX_PREDICATES_PER_SUBSET})",
                subset.predicates.len()
            ));
        }
    }
    if let Some(parcels) = los_parcels {
        if parcels.len() > MAX_LOS_PARCELS {
            return Err(format!(
                "Too many los_parcels: {} (maximum {MAX_LOS_PARCELS})",
                parcels.len()
            ));
        }
    }
    if let Some(spts) = sightline_points {
        if spts.len() > MAX_SIGHTLINE_POINTS {
            return Err(format!(
                "Too many sightline_points: {} (maximum {MAX_SIGHTLINE_POINTS})",
                spts.len()
            ));
        }
    }
    Ok(())
}

/// `POST /api/selection/evaluate`
pub async fn selection_evaluate_handler(
    State(state): State<AppState>,
    Json(req): Json<SelectionEvaluateRequest>,
) -> Response {
    if let Err(msg) = validate_selection_inputs(
        &req.subsets,
        req.los_parcels.as_deref(),
        req.sightline_points.as_deref(),
    ) {
        return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
            .into_response();
    }
    let loaded = state.loaded.read().ok().and_then(|g| g.clone());
    let object_snap = pre_resolve_selection_object(
        &state,
        &loaded,
        req.preset.as_deref(),
        req.object_id.as_deref(),
        req.scale.as_deref(),
        req.suite.as_deref(),
        req.box_size_kpc,
    )
    .await;

    let res = tokio::task::spawn_blocking(move || -> SelectionEvaluateResponse {
        let t0 = Instant::now();
        let (resolved, source_label, is_synthetic_fallback) = resolve_target_snapshot(
            loaded,
            object_snap,
            req.preset.as_deref(),
            req.object_id.as_deref(),
        );
        let snap = resolved.snapshot();
        let vel_window = req.vel_window_kms.unwrap_or(500.0);
        let profile_pixels = req.profile_pixels.unwrap_or(201);
        let eval = evaluate_subsets_with_vel_grid(
            snap,
            &req.subsets,
            req.los_parcels.as_deref(),
            vel_window,
            profile_pixels,
            req.b_turb_kms.unwrap_or(cgs_core::voigt::DEFAULT_B_TURB_KMS),
        );

        // Also match any supplied catalog sightline points against the subset stack
        let matched_sightline_indices = if let Some(ref spts) = req.sightline_points {
            let as_parcels: Vec<LosParcelInput> = spts
                .iter()
                .map(|p| LosParcelInput {
                    log_nh: p.log_nh.unwrap_or(-3.5),
                    log_t: p.log_t.unwrap_or(5.0),
                    log_z: p.log_z.unwrap_or(-0.5),
                    dl_kpc: 10.0,
                    v_los_kms: 0.0,
                    v_r_kms: 0.0,
                    b_mag_ug: 0.0,
                    radius_kpc: p.b_kpc.unwrap_or(50.0),
                })
                .collect();
            let sl_eval = evaluate_subsets(snap, &req.subsets, Some(&as_parcels));
            sl_eval.matched_los_indices
        } else {
            Vec::new()
        };

        let subset_ion_profiles = if eval.los_is_reference || eval.subset_ion_profiles.is_empty() {
            None
        } else {
            Some(eval.subset_ion_profiles)
        };

        SelectionEvaluateResponse {
            source_label,
            is_synthetic_fallback,
            half_width_kpc: (snap.meta.view_extent_kpc() * 0.5).max(1.0),
            combined: eval.combined,
            per_subset: eval.per_subset,
            ion_contributions: eval.ion_contributions,
            matched_los_indices: eval.matched_los_indices,
            matched_sightline_indices,
            preview_cloud_xyz: eval.preview_cloud_xyz,
            los_is_reference: eval.los_is_reference,
            subset_ion_profiles,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        }
    })
    .await;

    match res {
        Ok(payload) => (StatusCode::OK, Json(payload)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Selection evaluator failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/selection/mask-volume`
pub async fn selection_mask_volume_handler(
    State(state): State<AppState>,
    Json(req): Json<SelectionMaskVolumeRequest>,
) -> Response {
    if let Err(msg) = validate_selection_inputs(&req.subsets, None, None) {
        return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
            .into_response();
    }
    let loaded = state.loaded.read().ok().and_then(|g| g.clone());
    let object_snap = pre_resolve_selection_object(
        &state,
        &loaded,
        req.preset.as_deref(),
        req.object_id.as_deref(),
        req.scale.as_deref(),
        req.suite.as_deref(),
        req.box_size_kpc,
    )
    .await;

    let res = tokio::task::spawn_blocking(move || {
        let (resolved, source_label, _) = resolve_target_snapshot(
            loaded,
            object_snap,
            req.preset.as_deref(),
            req.object_id.as_deref(),
        );
        let snap = resolved.snapshot();
        let eval = evaluate_subsets(snap, &req.subsets, None);
        let mask_vol = voxelize_subset_mask(snap, &eval.selected_mask, req.dim);
        (mask_vol, eval.combined, source_label)
    })
    .await;

    match res {
        Ok((vol, summary, source_label)) => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/octet-stream"),
            );
            let dims_val = format!("{}x{}x{}", vol.dim, vol.dim, vol.dim);
            if let Ok(v) = HeaderValue::from_str(&dims_val) {
                headers.insert("X-CGS-Dims", v);
            }
            if let Ok(v) = HeaderValue::from_str(&summary.cell_count.to_string()) {
                headers.insert("X-CGS-Selected-Cells", v);
            }
            if let Ok(v) = HeaderValue::from_str(&format!("{:.6}", summary.mass_fraction)) {
                headers.insert("X-CGS-Mass-Fraction", v);
            }
            if let Ok(v) = HeaderValue::from_str(&format!("{:.6}", summary.volume_fraction)) {
                headers.insert("X-CGS-Volume-Fraction", v);
            }
            if let Ok(v) = HeaderValue::from_str(&format!("{:.3}", vol.half_width_kpc)) {
                headers.insert("X-CGS-Half-Width-Kpc", v);
            }
            if let Ok(v) = HeaderValue::from_str(&source_label) {
                headers.insert("X-CGS-Source", v);
            }
            (StatusCode::OK, headers, vol.data).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Mask voxelizer failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/selection/export`
pub async fn selection_export_handler(
    State(state): State<AppState>,
    Json(req): Json<SelectionExportRequest>,
) -> Response {
    if let Err(msg) =
        validate_selection_inputs(&req.subsets, req.los_parcels.as_deref(), None)
    {
        return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
            .into_response();
    }
    let loaded = state.loaded.read().ok().and_then(|g| g.clone());
    let object_snap = pre_resolve_selection_object(
        &state,
        &loaded,
        req.preset.as_deref(),
        req.object_id.as_deref(),
        req.scale.as_deref(),
        req.suite.as_deref(),
        req.box_size_kpc,
    )
    .await;
    let fmt = req.format.trim().to_ascii_lowercase();
    let is_json = fmt == "json";

    let res = tokio::task::spawn_blocking(move || {
        let (resolved, source_label, _) = resolve_target_snapshot(
            loaded,
            object_snap,
            req.preset.as_deref(),
            req.object_id.as_deref(),
        );
        let snap = resolved.snapshot();
        let eval = evaluate_subsets(snap, &req.subsets, req.los_parcels.as_deref());
        let max_rows = req.max_rows.clamp(1, 200_000);
        if is_json {
            let body = export_subset_json(snap, &eval, &source_label, max_rows);
            Ok::<_, String>((true, serde_json::to_string_pretty(&body).unwrap_or_default()))
        } else {
            let csv = export_subset_csv(snap, &eval.selected_mask, max_rows);
            Ok::<_, String>((false, csv))
        }
    })
    .await;

    match res {
        Ok(Ok((true, body))) => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json; charset=utf-8"),
            );
            headers.insert(
                header::CONTENT_DISPOSITION,
                HeaderValue::from_static("attachment; filename=\"cgs-subset.json\""),
            );
            (StatusCode::OK, headers, body).into_response()
        }
        Ok(Ok((false, body))) => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/csv; charset=utf-8"),
            );
            headers.insert(
                header::CONTENT_DISPOSITION,
                HeaderValue::from_static("attachment; filename=\"cgs-subset.csv\""),
            );
            (StatusCode::OK, headers, body).into_response()
        }
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Subset export failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[tokio::test]
    async fn api_selection_evaluate_mask_volume_and_export_work() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-selection-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state);

        let payload = serde_json::json!({
            "subsets": [
                {
                    "id": "s1",
                    "name": "Warm-Hot O VI",
                    "color": "#f59e0b",
                    "combine_op": "union",
                    "enabled": true,
                    "predicates": [
                        {
                            "kind": "box2d",
                            "x_field": "log10_nh",
                            "y_field": "log10_t",
                            "x_min": -6.0,
                            "x_max": -1.5,
                            "y_min": 4.8,
                            "y_max": 6.4
                        }
                    ]
                }
            ]
        });

        // 1. POST /api/selection/evaluate
        let resp1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/selection/evaluate")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp1.status(), StatusCode::OK);
        let j1: serde_json::Value =
            serde_json::from_slice(&resp1.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(j1["combined"]["cell_count"].as_u64().unwrap() > 100);
        assert!(j1["combined"]["mass_fraction"].as_f64().unwrap() > 0.0);
        assert!(j1["combined"]["volume_fraction"].as_f64().unwrap() > 0.0);
        assert_eq!(j1["ion_contributions"].as_array().unwrap().len(), 16);
        assert!(!j1["preview_cloud_xyz"].as_array().unwrap().is_empty());
        assert_eq!(j1["los_is_reference"].as_bool(), Some(true));
        assert!(
            j1.get("subset_ion_profiles").is_none() || j1["subset_ion_profiles"].is_null(),
            "synthetic reference chord must omit subset_ion_profiles"
        );

        // 1b. POST /api/selection/evaluate with explicit los_parcels returns exact subset_ion_profiles
        let mut payload_with_los = payload.clone();
        payload_with_los["los_parcels"] = serde_json::json!([
            {
                "log_nh": -3.5,
                "log_t": 5.4,
                "log_z": -0.2,
                "dl_kpc": 15.0,
                "v_los_kms": 0.0,
                "v_r_kms": 0.0,
                "b_mag_ug": 0.5,
                "radius_kpc": 40.0
            }
        ]);
        let resp1b = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/selection/evaluate")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload_with_los.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp1b.status(), StatusCode::OK);
        let j1b: serde_json::Value =
            serde_json::from_slice(&resp1b.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(j1b["los_is_reference"].as_bool(), Some(false));
        let profiles = j1b["subset_ion_profiles"].as_array().unwrap();
        assert_eq!(profiles.len(), 16);
        assert_eq!(profiles[0]["velocity_kms"].as_array().unwrap().len(), 201);
        assert_eq!(profiles[0]["flux_subset"].as_array().unwrap().len(), 201);
        assert_eq!(profiles[0]["tau_subset"].as_array().unwrap().len(), 201);

        // 2. POST /api/selection/mask-volume (64^3 u8 binary)
        let mask_payload = serde_json::json!({
            "subsets": payload["subsets"],
            "dim": 64
        });
        let resp2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/selection/mask-volume")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(mask_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        assert_eq!(
            resp2.headers().get("X-CGS-Dims").and_then(|v| v.to_str().ok()),
            Some("64x64x64")
        );
        let bytes = resp2.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes.len(), 64 * 64 * 64);
        assert!(bytes.iter().any(|&b| b > 0));

        // 3. POST /api/selection/export (CSV + JSON)
        let exp_csv = serde_json::json!({
            "subsets": payload["subsets"],
            "format": "csv",
            "max_rows": 20
        });
        let resp3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/selection/export")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(exp_csv.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp3.status(), StatusCode::OK);
        let csv_txt = String::from_utf8(
            resp3.into_body().collect().await.unwrap().to_bytes().to_vec(),
        )
        .unwrap();
        assert!(csv_txt.starts_with("cell_index,x_kpc,y_kpc,z_kpc"));
        assert_eq!(csv_txt.lines().count(), 21);

        let exp_json = serde_json::json!({
            "subsets": payload["subsets"],
            "format": "json",
            "max_rows": 12
        });
        let resp4 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/selection/export")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(exp_json.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp4.status(), StatusCode::OK);
        let j4: serde_json::Value =
            serde_json::from_slice(&resp4.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j4["rows_exported"].as_u64().unwrap(), 12);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn test_api_selection_rejects_unbounded_subsets_and_parcels() {
        let tmp = std::env::temp_dir().join("cgs-w57-selection-bounds-test");
        let state = AppState::new("nonexistent-ui-dir", tmp.clone());
        let app = build_router(state);

        let make_subset = |idx: usize| {
            serde_json::json!({
                "id": format!("s{idx}"),
                "name": format!("Subset {idx}"),
                "predicates": [],
                "combine_op": "union",
                "enabled": true
            })
        };

        // 1. > 32 subsets rejected across evaluate, mask-volume, and export
        let too_many_subsets: Vec<serde_json::Value> = (0..33).map(make_subset).collect();
        for uri in [
            "/api/selection/evaluate",
            "/api/selection/mask-volume",
            "/api/selection/export",
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({ "subsets": too_many_subsets }).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "{uri} must reject > 32 subsets"
            );
        }

        // 2. > 32 predicates per subset rejected
        let too_many_preds: Vec<serde_json::Value> = (0..33)
            .map(|_| {
                serde_json::json!({
                    "kind": "range1d",
                    "field": "log10_t",
                    "min": 4.0,
                    "max": 6.0
                })
            })
            .collect();
        let resp_pred = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/selection/evaluate")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "subsets": [{
                                "id": "s0",
                                "name": "Too many preds",
                                "predicates": too_many_preds,
                                "combine_op": "union",
                                "enabled": true
                            }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_pred.status(), StatusCode::BAD_REQUEST);

        // 3. > 16384 sightline_points rejected
        let too_many_spts: Vec<serde_json::Value> =
            (0..16_385).map(|_| serde_json::json!({ "log_t": 5.0 })).collect();
        let resp_spts = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/selection/evaluate")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "subsets": [],
                            "sightline_points": too_many_spts
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_spts.status(), StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
