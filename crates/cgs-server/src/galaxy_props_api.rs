//! Axum HTTP handlers for On-the-Fly Stellar Circularities, 3D Axis Ratios,
//! Multi-Model $\mathrm{HI}/\mathrm{H}_2$ Partitioning, and Resolved Kennicutt-Schmidt Lab.
//!
//! Exposes:
//! - `POST /api/analysis/galaxy-kinematics`
//! - `POST /api/analysis/hih2`
//!
//! Automatically joins any loaded IllustrisTNG `stellar_circs` or `hih2_galaxy` catalog rows
//! matching the active `SubfindID` for side-by-side validation.

use crate::{AppState, LoadedSnapshot};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    catalog::{CatalogFamily, JoinedCatalogStore},
    galaxy_props::{compute_galaxy_kinematics, GalaxyKinematicsRequest, GalaxyKinematicsResult},
    hih2::{compute_hih2_and_ks, H2Model, HiH2Request, HiH2Result},
    snapshot::GasSnapshot,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, OnceLock, RwLock};

#[derive(Debug, Default, Deserialize)]
pub struct GalaxyKinematicsApiRequest {
    #[serde(default)]
    pub aperture_kpc: Option<f64>,
    #[serde(default)]
    pub m200c_msun: Option<f64>,
    #[serde(default)]
    pub radial_bins: Option<usize>,
    #[serde(default)]
    pub subhalo_id: Option<i64>,
    #[serde(default)]
    pub fallback_preset: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub struct HiH2ApiRequest {
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub pixel_kpc: Option<f64>,
    #[serde(default)]
    pub max_radius_kpc: Option<f64>,
    #[serde(default)]
    pub subhalo_id: Option<i64>,
    #[serde(default)]
    pub fallback_preset: Option<String>,
}

/// Official TNG `stellar_circs` catalog values matched to the active `SubfindID`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogKinematicsComparison {
    pub subhalo_id: i64,
    pub catalog_name: String,
    pub circ_above_07_frac: Option<f64>,
    pub circ_above_07_minus_below_neg07: Option<f64>,
    pub circ_twice_below_0_frac: Option<f64>,
    pub j_star_kpc_kms: Option<f64>,
    pub b_over_a: Option<f64>,
    pub c_over_a: Option<f64>,
    pub triaxiality: Option<f64>,
}

/// Official TNG `hih2_galaxy` catalog values matched to the active `SubfindID`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogHiH2Comparison {
    pub subhalo_id: i64,
    pub catalog_name: String,
    pub m_hi_msun: Option<f64>,
    pub m_h2_br06_msun: Option<f64>,
    pub m_h2_k13_msun: Option<f64>,
    pub m_h2_gk11_msun: Option<f64>,
    pub m_neutral_h_msun: Option<f64>,
    pub f_h2: Option<f64>,
    pub r_hi_kpc: Option<f64>,
    pub r_h2_kpc: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct GalaxyKinematicsApiResponse {
    #[serde(flatten)]
    pub result: GalaxyKinematicsResult,
    pub source: String,
    pub is_demo_fallback: bool,
    pub detected_subhalo_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub catalog_comparison: Option<CatalogKinematicsComparison>,
    pub csv: String,
}

#[derive(Debug, Serialize)]
pub struct HiH2ApiResponse {
    #[serde(flatten)]
    pub result: HiH2Result,
    pub source: String,
    pub is_demo_fallback: bool,
    pub detected_subhalo_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub catalog_comparison: Option<CatalogHiH2Comparison>,
    pub csv: String,
}

/// Extract a TNG `SubfindID` from a snapshot name or file path (e.g. `cutout_590218.hdf5` -> `590218`).
pub fn extract_subhalo_id(name: &str, source: &str) -> Option<i64> {
    for candidate in [source, name] {
        // Look for explicit markers like cutout_590218, subhalo_590218, #590218, id590218
        let lower = candidate.to_ascii_lowercase();
        for prefix in ["cutout_", "subhalo_", "subfind_", "sh_", "#"] {
            if let Some(pos) = lower.find(prefix) {
                let rest = &candidate[pos + prefix.len()..];
                let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
                if !digits.is_empty() {
                    if let Ok(id) = digits.parse::<i64>() {
                        return Some(id);
                    }
                }
            }
        }
        // Fallback: check stem trailing integer with >= 2 digits
        let stem = std::path::Path::new(candidate)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(candidate);
        let digits: String = stem
            .chars()
            .rev()
            .take_while(|c| c.is_ascii_digit())
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        if digits.len() >= 2 {
            if let Ok(id) = digits.parse::<i64>() {
                return Some(id);
            }
        }
    }
    None
}

fn lookup_catalog_kinematics(
    store: &JoinedCatalogStore,
    subhalo_id: i64,
) -> Option<CatalogKinematicsComparison> {
    let dossier = store.get_subhalo_dossier(subhalo_id)?;
    let group = dossier
        .groups
        .iter()
        .find(|g| g.family == CatalogFamily::TngStellarCircs)?;

    let find_val = |needles: &[&str]| -> Option<f64> {
        for f in &group.fields {
            let k = f
                .key
                .rsplit('.')
                .next()
                .unwrap_or(&f.key)
                .to_ascii_lowercase();
            if needles.iter().any(|n| k == *n) {
                if let Some(v) = f.value {
                    if v.is_finite() {
                        return Some(v);
                    }
                }
            }
        }
        None
    };

    Some(CatalogKinematicsComparison {
        subhalo_id,
        catalog_name: group.table_name.clone(),
        circ_above_07_frac: find_val(&["circabove07frac"]),
        circ_above_07_minus_below_neg07: find_val(&["circabove07minusbelowneg07frac"]),
        circ_twice_below_0_frac: find_val(&["circtwicebelow0frac"]),
        j_star_kpc_kms: find_val(&["specificangmom"]),
        b_over_a: find_val(&["axisratio_b_a", "shape_b_a"]),
        c_over_a: find_val(&["axisratio_c_a", "shape_c_a"]),
        triaxiality: find_val(&["triaxiality"]),
    })
}

fn lookup_catalog_hih2(
    store: &JoinedCatalogStore,
    subhalo_id: i64,
) -> Option<CatalogHiH2Comparison> {
    let dossier = store.get_subhalo_dossier(subhalo_id)?;
    let group = dossier
        .groups
        .iter()
        .find(|g| g.family == CatalogFamily::TngHiH2)?;

    let find_val = |needles: &[&str]| -> Option<f64> {
        for f in &group.fields {
            let k = f
                .key
                .rsplit('.')
                .next()
                .unwrap_or(&f.key)
                .to_ascii_lowercase();
            if needles.iter().any(|n| k == *n) {
                if let Some(v) = f.value {
                    if v.is_finite() {
                        return Some(v);
                    }
                }
            }
        }
        None
    };

    Some(CatalogHiH2Comparison {
        subhalo_id,
        catalog_name: group.table_name.clone(),
        m_hi_msun: find_val(&["m_hi"]),
        m_h2_br06_msun: find_val(&["m_h2_br06"]),
        m_h2_k13_msun: find_val(&["m_h2_k13"]),
        m_h2_gk11_msun: find_val(&["m_h2_gk11"]),
        m_neutral_h_msun: find_val(&["m_neutral_h"]),
        f_h2: find_val(&["f_h2"]),
        r_hi_kpc: find_val(&["r_hi"]),
        r_h2_kpc: find_val(&["r_h2"]),
    })
}

enum SnapshotRef {
    Loaded(Arc<LoadedSnapshot>),
    Demo(Arc<GasSnapshot>),
}

impl SnapshotRef {
    #[inline]
    fn as_snapshot(&self) -> &GasSnapshot {
        match self {
            Self::Loaded(loaded) => &loaded.snapshot,
            Self::Demo(snap) => snap,
        }
    }
}

static FALLBACK_DEMO_CACHE: OnceLock<RwLock<HashMap<&'static str, Arc<GasSnapshot>>>> =
    OnceLock::new();

fn canonical_fallback_preset(raw: Option<&str>) -> &'static str {
    match raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("demo-icm" | "icm") => "demo-icm",
        Some("demo-ism" | "ism") => "demo-ism",
        Some("demo-igm" | "igm") => "demo-igm",
        _ => "demo-cgm",
    }
}

async fn resolve_snapshot_or_demo(
    state: &AppState,
    fallback_preset: Option<&str>,
) -> Result<(SnapshotRef, String, bool), &'static str> {
    if let Ok(guard) = state.loaded.read() {
        if let Some(loaded) = guard.as_ref() {
            return Ok((
                SnapshotRef::Loaded(Arc::clone(loaded)),
                loaded.source.clone(),
                false,
            ));
        }
    }
    let preset = canonical_fallback_preset(fallback_preset);

    let cache = FALLBACK_DEMO_CACHE.get_or_init(|| RwLock::new(HashMap::new()));
    if let Ok(guard) = cache.read() {
        if let Some(cached) = guard.get(preset) {
            return Ok((
                SnapshotRef::Demo(Arc::clone(cached)),
                format!("preset:{preset}"),
                true,
            ));
        }
    }

    let snap = tokio::task::spawn_blocking(move || {
        GasSnapshot::load_preset(preset, Some(24_000))
            .or_else(|| GasSnapshot::load_preset("demo-cgm", Some(24_000)))
    })
    .await
    .map_err(|_| "Fallback preset loader task failed")?
    .ok_or("No active snapshot loaded and fallback preset 'demo-cgm' is unavailable")?;
    let arc_snap = Arc::new(snap);
    if let Ok(mut guard) = cache.write() {
        let entry = guard.entry(preset).or_insert_with(|| Arc::clone(&arc_snap));
        return Ok((
            SnapshotRef::Demo(Arc::clone(entry)),
            format!("preset:{preset}"),
            true,
        ));
    }
    Ok((SnapshotRef::Demo(arc_snap), format!("preset:{preset}"), true))
}

/// `POST /api/analysis/galaxy-kinematics`
pub async fn galaxy_kinematics_handler(
    State(state): State<AppState>,
    Json(req): Json<GalaxyKinematicsApiRequest>,
) -> Response {
    let (snap, source, is_demo_fallback) =
        match resolve_snapshot_or_demo(&state, req.fallback_preset.as_deref()).await {
            Ok(v) => v,
            Err(msg) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": msg })),
                )
                    .into_response();
            }
        };
    let detected_subhalo_id = req
        .subhalo_id
        .or_else(|| extract_subhalo_id(&snap.as_snapshot().meta.name, &source));

    let catalog_comparison = detected_subhalo_id.and_then(|sid| {
        state
            .catalog_store
            .read()
            .ok()
            .and_then(|store| lookup_catalog_kinematics(&store, sid))
    });

    let core_req = GalaxyKinematicsRequest {
        aperture_kpc: req.aperture_kpc,
        m200c_msun: req.m200c_msun,
        radial_bins: req.radial_bins,
    };

    let res = tokio::task::spawn_blocking(move || {
        compute_galaxy_kinematics(snap.as_snapshot(), &core_req)
    })
    .await;

    match res {
        Ok(result) => {
            let csv = result.to_csv();
            Json(GalaxyKinematicsApiResponse {
                result,
                source,
                is_demo_fallback,
                detected_subhalo_id,
                catalog_comparison,
                csv,
            })
            .into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Kinematics worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/analysis/hih2`
pub async fn hih2_handler(
    State(state): State<AppState>,
    Json(req): Json<HiH2ApiRequest>,
) -> Response {
    let model = match req.model.as_deref() {
        Some(raw) => match H2Model::from_name(raw) {
            Some(m) => m,
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!("Unknown H2 model '{}'. Supported: br06, k13, gk11", raw)
                    })),
                )
                    .into_response();
            }
        },
        None => H2Model::Br06,
    };

    let (snap, source, is_demo_fallback) =
        match resolve_snapshot_or_demo(&state, req.fallback_preset.as_deref()).await {
            Ok(v) => v,
            Err(msg) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": msg })),
                )
                    .into_response();
            }
        };
    let detected_subhalo_id = req
        .subhalo_id
        .or_else(|| extract_subhalo_id(&snap.as_snapshot().meta.name, &source));

    let catalog_comparison = detected_subhalo_id.and_then(|sid| {
        state
            .catalog_store
            .read()
            .ok()
            .and_then(|store| lookup_catalog_hih2(&store, sid))
    });

    let pixel_kpc = req.pixel_kpc;
    let max_radius_kpc = req.max_radius_kpc;

    let res = tokio::task::spawn_blocking(move || {
        let snap_ref = snap.as_snapshot();
        // Align face-on HI/H2 projection to the stellar disk frame if stars with kinematics are present
        let (center_override, l_hat_override) = if snap_ref
            .stars
            .as_ref()
            .is_some_and(cgs_core::snapshot::StarParticles::has_kinematics)
        {
            let kin = compute_galaxy_kinematics(snap_ref, &GalaxyKinematicsRequest::default());
            (Some(kin.center_kpc), Some(kin.l_hat))
        } else {
            (None, None)
        };
        compute_hih2_and_ks(
            snap_ref,
            &HiH2Request {
                model,
                pixel_kpc,
                max_radius_kpc,
                center_kpc: center_override,
                l_hat: l_hat_override,
            },
        )
    })
    .await;

    match res {
        Ok(result) => {
            let csv = result.to_csv();
            Json(HiH2ApiResponse {
                result,
                source,
                is_demo_fallback,
                detected_subhalo_id,
                catalog_comparison,
                csv,
            })
            .into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("HI/H2 worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::build_router;
    use axum::body::Body;
    use axum::http::Request;
    use cgs_core::catalog::{build_demo_tng50_bundle, JoinMode, JoinedCatalogStore};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[tokio::test]
    async fn api_galaxy_kinematics_and_hih2_with_catalog_overlay() {
        let state = AppState::new("ui/dist", crate::test_temp::unique_test_dir("cgs-w30b-test-cache"));
        let demo_tables = build_demo_tng50_bundle();
        let first_id = demo_tables[0].row_ids[0];
        let joined = JoinedCatalogStore::join_tables(demo_tables, JoinMode::Left).unwrap();
        *state.catalog_store.write().unwrap() = joined;

        let app = build_router(state);

        // 1. POST /api/analysis/galaxy-kinematics with matched SubfindID
        let req_kin = Request::builder()
            .method("POST")
            .uri("/api/analysis/galaxy-kinematics")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::json!({ "subhalo_id": first_id }).to_string(),
            ))
            .unwrap();
        let resp_kin = app.clone().oneshot(req_kin).await.unwrap();
        assert_eq!(resp_kin.status(), StatusCode::OK);
        let bytes = resp_kin.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["is_demo_fallback"], true);
        assert!(val["circ_above_07_frac"].as_f64().unwrap() > 0.1);
        assert!(val["catalog_comparison"].is_object());
        assert_eq!(val["catalog_comparison"]["subhalo_id"], first_id);

        // 2. POST /api/analysis/hih2 across all 3 models
        for model in ["br06", "k13", "gk11"] {
            let req_h2 = Request::builder()
                .method("POST")
                .uri("/api/analysis/hih2")
                .header("content-type", "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "model": model,
                        "pixel_kpc": 1.0,
                        "subhalo_id": first_id
                    })
                    .to_string(),
                ))
                .unwrap();
            let resp_h2 = app.clone().oneshot(req_h2).await.unwrap();
            assert_eq!(resp_h2.status(), StatusCode::OK);
            let bytes = resp_h2.into_body().collect().await.unwrap().to_bytes();
            let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(val["model"], model);
            assert!(val["mass_conservation_rel_err"].as_f64().unwrap() < 1e-10);
            assert!(val["catalog_comparison"].is_object());
            assert_eq!(val["catalog_comparison"]["subhalo_id"], first_id);
        }

        // 3. Invalid model returns 400
        let req_bad = Request::builder()
            .method("POST")
            .uri("/api/analysis/hih2")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"model":"unknown_model"}"#))
            .unwrap();
        let resp_bad = app.oneshot(req_bad).await.unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }

    #[test]
    fn extract_subhalo_id_from_paths() {
        assert_eq!(
            extract_subhalo_id("cutout_590218", "/scratch/tsingh65/FIRE_FINESST/cutout_590218.hdf5"),
            Some(590218)
        );
        assert_eq!(extract_subhalo_id("TNG50-1 #472", "preset:demo-cgm"), Some(472));
        assert_eq!(extract_subhalo_id("demo-cgm", "preset:demo-cgm"), None);
    }

    #[tokio::test]
    async fn resolve_snapshot_or_demo_shares_loaded_arc_without_cloning() {
        let state = AppState::new("ui/dist", crate::test_temp::unique_test_dir("cgs-w53-53d-test-cache"));
        let snap = GasSnapshot::load_preset("demo-cgm", Some(1_000)).unwrap();
        let snap_ptr_orig = snap.x_kpc.as_ptr();
        let loaded = Arc::new(LoadedSnapshot {
            index: cgs_core::SpatialIndex::build(&snap),
            snapshot: snap,
            source: "test:zero-copy".to_string(),
            version: 0,
        });
        let loaded_arc_ptr = Arc::as_ptr(&loaded);
        *state.loaded.write().unwrap() = Some(loaded);

        let (resolved, source, is_demo) = resolve_snapshot_or_demo(&state, None).await.unwrap();
        assert!(!is_demo);
        assert_eq!(source, "test:zero-copy");
        match &resolved {
            SnapshotRef::Loaded(arc) => {
                assert_eq!(Arc::as_ptr(arc), loaded_arc_ptr);
                assert_eq!(arc.snapshot.x_kpc.as_ptr(), snap_ptr_orig);
            }
            SnapshotRef::Demo(_) => panic!("expected Loaded variant"),
        }
    }

    #[tokio::test]
    async fn resolve_snapshot_or_demo_caches_fallback_preset_arc() {
        let state = AppState::new("ui/dist", crate::test_temp::unique_test_dir("cgs-w55-55b-test-cache"));
        let (first, source1, is_demo1) = resolve_snapshot_or_demo(&state, Some("demo-cgm"))
            .await
            .unwrap();
        let (second, source2, is_demo2) = resolve_snapshot_or_demo(&state, Some("demo-cgm"))
            .await
            .unwrap();
        assert!(is_demo1 && is_demo2);
        assert_eq!(source1, "preset:demo-cgm");
        assert_eq!(source2, "preset:demo-cgm");
        match (&first, &second) {
            (SnapshotRef::Demo(a), SnapshotRef::Demo(b)) => {
                assert_eq!(Arc::as_ptr(a), Arc::as_ptr(b));
                assert_eq!(a.x_kpc.as_ptr(), b.x_kpc.as_ptr());
            }
            _ => panic!("expected Demo variants"),
        }

        // Arbitrary/unknown preset names must canonicalize to demo-cgm and reuse the same Arc
        let (invalid1, src_inv1, _) = resolve_snapshot_or_demo(&state, Some("unknown-preset-a"))
            .await
            .unwrap();
        let (invalid2, src_inv2, _) = resolve_snapshot_or_demo(&state, Some("unknown-preset-b"))
            .await
            .unwrap();
        assert_eq!(src_inv1, "preset:demo-cgm");
        assert_eq!(src_inv2, "preset:demo-cgm");
        match (&first, &invalid1, &invalid2) {
            (SnapshotRef::Demo(base), SnapshotRef::Demo(a), SnapshotRef::Demo(b)) => {
                assert_eq!(Arc::as_ptr(base), Arc::as_ptr(a));
                assert_eq!(Arc::as_ptr(base), Arc::as_ptr(b));
            }
            _ => panic!("expected Demo variants"),
        }
        let cache_len = FALLBACK_DEMO_CACHE
            .get()
            .and_then(|c| c.read().ok().map(|g| g.len()))
            .unwrap_or(0);
        assert!(cache_len <= 4, "cache must remain bounded to the 4 built-in presets");
    }
}
