//! Axum HTTP handlers for SubLink / LHaloTree Merger Tree & Cosmic Assembly History.
//!
//! Exposes:
//! - `POST /api/history/load`
//! - `GET  /api/history/active`

use crate::{resolve_python_executable, tng_api, AppState};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::merger_tree::{
    build_demo_assembly_history, parse_sublink_json, AssemblyHistory,
};
use serde::Deserialize;
use std::path::{Component, Path, PathBuf};

const ALLOWED_TREE_EXTS: &[&str] = &["hdf5", "h5", "json"];

#[derive(Debug, Deserialize)]
pub struct CachedTngTreeRef {
    pub sim: String,
    pub snap: u32,
    pub subhalo_id: u64,
}

#[derive(Debug, Deserialize)]
pub struct HistoryLoadRequest {
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub bh_mergers_path: Option<String>,
    #[serde(default)]
    pub bh_details_path: Option<String>,
    #[serde(default)]
    pub subhalo_id: Option<i64>,
    #[serde(default)]
    pub cached_tng: Option<CachedTngTreeRef>,
    #[serde(default)]
    pub demo_preset: Option<String>,
}

fn locate_catalog_bridge_script() -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("CGS_CATALOG_BRIDGE") {
        let p = PathBuf::from(env_path);
        if p.is_file() {
            return Some(p);
        }
    }
    let candidates = [
        PathBuf::from("scripts/tng_catalog_bridge.py"),
        PathBuf::from("../scripts/tng_catalog_bridge.py"),
        PathBuf::from("../../scripts/tng_catalog_bridge.py"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../scripts/tng_catalog_bridge.py"),
    ];
    candidates.into_iter().find(|c| c.is_file())
}

/// Strictly validate a user-supplied merger tree file path (blocks NUL bytes and `..`
/// traversal components, expands `~`, canonicalizes, and verifies `.hdf5`/`.h5`/`.json`).
pub fn validate_tree_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Merger tree path cannot be empty".to_string());
    }
    if trimmed.contains('\0') {
        return Err("Invalid merger tree path: contains NUL byte".to_string());
    }

    let expanded = if trimmed == "~" {
        let home = std::env::var("HOME").map_err(|_| "HOME environment variable is not set")?;
        PathBuf::from(home)
    } else if let Some(rest) = trimmed.strip_prefix("~/") {
        let home = std::env::var("HOME").map_err(|_| "HOME environment variable is not set")?;
        PathBuf::from(home).join(rest)
    } else {
        PathBuf::from(trimmed)
    };

    for comp in expanded.components() {
        if matches!(comp, Component::ParentDir) {
            return Err("Path traversal ('..') is not permitted in merger tree paths".to_string());
        }
    }

    let canonical = std::fs::canonicalize(&expanded)
        .map_err(|e| format!("Merger tree file '{}' not found: {e}", expanded.display()))?;

    if !canonical.is_file() {
        return Err(format!(
            "Merger tree path '{}' must be a readable file",
            canonical.display()
        ));
    }

    let ext = canonical
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !ALLOWED_TREE_EXTS.contains(&ext.as_str()) {
        return Err(format!(
            "Unsupported merger tree extension '.{ext}'. Supported: .hdf5, .h5, .json"
        ));
    }

    Ok(canonical)
}

fn load_tree_from_hdf5(
    path: &Path,
    bh_mergers_path: Option<&Path>,
    bh_details_path: Option<&Path>,
    subhalo_id: Option<i64>,
) -> Result<AssemblyHistory, String> {
    // Allow direct pre-extracted SubLink JSON payloads too
    if path
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("json"))
    {
        let raw = std::fs::read_to_string(path)
            .map_err(|e| format!("Failed to read '{}': {e}", path.display()))?;
        return parse_sublink_json(&raw);
    }

    let bridge = locate_catalog_bridge_script().ok_or_else(|| {
        "Could not locate scripts/tng_catalog_bridge.py; set CGS_CATALOG_BRIDGE".to_string()
    })?;
    let python = resolve_python_executable();

    let mut args = vec![
        "--extract-tree".to_string(),
        path.to_string_lossy().into_owned(),
    ];
    if let Some(bm) = bh_mergers_path {
        args.push("--bh-mergers".to_string());
        args.push(bm.to_string_lossy().into_owned());
    }
    if let Some(bd) = bh_details_path {
        args.push("--bh-details".to_string());
        args.push(bd.to_string_lossy().into_owned());
    }
    if let Some(sid) = subhalo_id {
        args.push("--subhalo-id".to_string());
        args.push(sid.to_string());
    }

    let output = std::process::Command::new(&python)
        .arg(&bridge)
        .args(&args)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .output()
        .map_err(|e| format!("Failed to launch {python} tng_catalog_bridge.py: {e}"))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Merger tree HDF5 bridge error: {}", err.trim()));
    }

    let stdout_str = String::from_utf8(output.stdout)
        .map_err(|e| format!("Non-UTF8 output from tng_catalog_bridge.py: {e}"))?;
    parse_sublink_json(&stdout_str)
}

fn load_history_blocking(
    req: &HistoryLoadRequest,
    cache_root: &Path,
) -> Result<AssemblyHistory, String> {
    if let Some(preset) = req
        .demo_preset
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return build_demo_assembly_history(preset);
    }

    let bh_mergers = match req
        .bh_mergers_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(p) => Some(validate_tree_path(p)?),
        None => None,
    };

    let bh_details = match req
        .bh_details_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(p) => Some(validate_tree_path(p)?),
        None => None,
    };

    if let Some(cached) = &req.cached_tng {
        let sim_info = tng_api::validate_sim(&cached.sim)?;
        let snap = tng_api::validate_snap(cached.snap)?;
        let sub_id = tng_api::validate_subhalo_id(cached.subhalo_id)?;
        let dir = tng_api::subhalo_cache_dir(cache_root, sim_info.name, snap, sub_id);
        let mpb_path = dir.join("mpb.hdf5");
        if !mpb_path.is_file() {
            return Err(format!(
                "No cached mpb.hdf5 found for {} Snap {} Subhalo {} (expected {}). Fetch it via TNG Explorer first.",
                sim_info.name,
                snap,
                sub_id,
                mpb_path.display()
            ));
        }
        let mut hist = load_tree_from_hdf5(
            &mpb_path,
            bh_mergers.as_deref(),
            bh_details.as_deref(),
            Some(sub_id as i64),
        )?;
        hist.meta.sim_name = sim_info.name.to_string();
        return Ok(hist);
    }

    if let Some(raw_path) = req.path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let canonical = validate_tree_path(raw_path)?;
        return load_tree_from_hdf5(
            &canonical,
            bh_mergers.as_deref(),
            bh_details.as_deref(),
            req.subhalo_id,
        );
    }

    Err(
        "Provide 'path', 'cached_tng', or 'demo_preset' ('mw_starforming' | 'quenched_elliptical' | 'cluster_bcg')"
            .to_string(),
    )
}

/// `POST /api/history/load`
pub async fn history_load_handler(
    State(state): State<AppState>,
    Json(req): Json<HistoryLoadRequest>,
) -> Response {
    let cache_root = state.cache.root().to_path_buf();
    let state_clone = state.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<AssemblyHistory, String> {
        let history = load_history_blocking(&req, &cache_root)?;
        let mut guard = state_clone
            .active_history
            .write()
            .map_err(|_| "Active history lock poisoned".to_string())?;
        *guard = Some(history.clone());
        Ok(history)
    })
    .await;

    match res {
        Ok(Ok(history)) => (StatusCode::OK, Json(history)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("History load worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/history/active` — returns currently loaded [`AssemblyHistory`], auto-initializing
/// `mw_starforming` if none is loaded yet so the UI is never blank.
pub async fn history_active_handler(State(state): State<AppState>) -> Response {
    if let Ok(guard) = state.active_history.read() {
        if let Some(existing) = guard.as_ref() {
            return (StatusCode::OK, Json(existing.clone())).into_response();
        }
    }

    let default_hist = match build_demo_assembly_history("mw_starforming") {
        Ok(h) => h,
        Err(msg) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    if let Ok(mut guard) = state.active_history.write() {
        if guard.is_none() {
            *guard = Some(default_hist.clone());
        } else if let Some(existing) = guard.as_ref() {
            return (StatusCode::OK, Json(existing.clone())).into_response();
        }
    }

    (StatusCode::OK, Json(default_hist)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[test]
    fn validate_tree_path_blocks_traversal_and_nul() {
        assert!(validate_tree_path("").is_err());
        assert!(validate_tree_path("/tmp/../etc/passwd").is_err());
        assert!(validate_tree_path("tree\0.hdf5").is_err());
    }

    #[tokio::test]
    async fn api_history_active_and_demo_presets_work() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-history-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state);

        // 1. GET /api/history/active auto-initializes mw_starforming
        let active_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/history/active")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(active_resp.status(), StatusCode::OK);
        let active_json: serde_json::Value = serde_json::from_slice(
            &active_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(active_json["meta"]["subhalo_id"].as_i64().unwrap(), 488530);
        assert!(!active_json["mpb"].as_array().unwrap().is_empty());
        assert!(!active_json["dag_nodes"].as_array().unwrap().is_empty());

        // 2. POST /api/history/load with quenched_elliptical
        let load_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/history/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"demo_preset":"quenched_elliptical"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(load_resp.status(), StatusCode::OK);
        let load_json: serde_json::Value = serde_json::from_slice(
            &load_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(load_json["meta"]["subhalo_id"].as_i64().unwrap(), 342447);
        assert!(load_json["meta"]["kinetic_switch_z"].as_f64().is_some());
        assert!(load_json["meta"]["quenching_z"].as_f64().is_some());

        // 3. Subsequent GET /api/history/active reflects newly loaded preset
        let active2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/history/active")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(active2.status(), StatusCode::OK);
        let active2_json: serde_json::Value = serde_json::from_slice(
            &active2.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(active2_json["meta"]["subhalo_id"].as_i64().unwrap(), 342447);

        // 4. Path traversal returns 400
        let bad_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/history/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"path":"/tmp/../etc/passwd"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_history_loads_mock_sublink_hdf5_and_cached_tng_mpb() {
        let python = resolve_python_executable();
        // Verify h5py is available in the test Python environment
        let has_h5py = std::process::Command::new(&python)
            .args(["-c", "import h5py, numpy"])
            .status()
            .is_ok_and(|s| s.success());
        if !has_h5py {
            return;
        }

        let tmp = std::env::temp_dir().join(format!(
            "cgs-history-hdf5-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let cached_dir = tmp.join("tng").join("TNG50-1").join("snap_99").join("sub_488530");
        std::fs::create_dir_all(&cached_dir).unwrap();
        let mpb_path = cached_dir.join("mpb.hdf5");
        let full_tree_path = tmp.join("sublink_tree.hdf5");

        let py_gen = format!(
            r#"
import h5py, numpy as np

# 1. Mock cached TNG mpb.hdf5 (MPB only)
with h5py.File({mpb:?}, "w") as f:
    snaps = np.array([99, 78, 50, 33], dtype=np.int16)
    f.create_dataset("SnapNum", data=snaps)
    f.create_dataset("SubhaloID", data=np.array([10, 11, 12, 13], dtype=np.int64))
    f.create_dataset("SubfindID", data=np.array([488530, 488000, 487000, 486000], dtype=np.int64))
    f.create_dataset("FirstProgenitorID", data=np.array([11, 12, 13, -1], dtype=np.int64))
    f.create_dataset("NextProgenitorID", data=np.array([-1, -1, -1, -1], dtype=np.int64))
    f.create_dataset("DescendantID", data=np.array([-1, 10, 11, 12], dtype=np.int64))
    mtype = np.zeros((4, 6), dtype=np.float32)
    mtype[:, 0] = [12.0, 10.0, 8.0, 5.0]
    mtype[:, 4] = [3.5, 2.8, 1.5, 0.5]
    mtype[:, 5] = [0.004, 0.003, 0.001, 0.0005]
    f.create_dataset("SubhaloMassType", data=mtype)
    f.create_dataset("Group_M_Crit200", data=np.array([85.0, 72.0, 45.0, 20.0], dtype=np.float32))
    f.create_dataset("SubhaloSFR", data=np.array([2.5, 4.1, 11.2, 9.5], dtype=np.float32))
    f.create_dataset("SubhaloGasMetallicity", data=np.array([0.015, 0.012, 0.008, 0.004], dtype=np.float32))
    f.create_dataset("SubhaloBHMass", data=np.array([0.004, 0.003, 0.001, 0.0005], dtype=np.float32))
    f.create_dataset("SubhaloBHMdot", data=np.array([0.0002, 0.0005, 0.002, 0.001], dtype=np.float32))

# 2. Mock full multi-branch SubLink tree (1 major wet + 1 minor dry merger)
with h5py.File({tree:?}, "w") as f:
    f.create_dataset("SnapNum", data=np.array([99, 78, 78, 50, 50], dtype=np.int16))
    f.create_dataset("SubhaloID", data=np.array([100, 90, 91, 80, 81], dtype=np.int64))
    f.create_dataset("SubfindID", data=np.array([342447, 342100, 99100, 341000, 88100], dtype=np.int64))
    f.create_dataset("FirstProgenitorID", data=np.array([90, 80, -1, -1, -1], dtype=np.int64))
    f.create_dataset("NextProgenitorID", data=np.array([-1, 91, -1, 81, -1], dtype=np.int64))
    f.create_dataset("DescendantID", data=np.array([-1, 100, 100, 90, 90], dtype=np.int64))
    mtype = np.zeros((5, 6), dtype=np.float32)
    mtype[:, 0] = [5.0, 8.0, 0.1, 9.0, 4.5]
    mtype[:, 4] = [12.0, 8.0, 1.4, 4.0, 1.8]
    mtype[:, 5] = [0.04, 0.025, 0.001, 0.005, 0.001]
    f.create_dataset("SubhaloMassType", data=mtype)
    f.create_dataset("Group_M_Crit200", data=np.array([400.0, 310.0, 45.0, 180.0, 75.0], dtype=np.float32))
    f.create_dataset("SubhaloSFR", data=np.array([0.05, 0.08, 0.01, 25.0, 10.0], dtype=np.float32))
    f.create_dataset("SubhaloGasMetallicity", data=np.array([0.018, 0.016, 0.012, 0.010, 0.007], dtype=np.float32))
    f.create_dataset("SubhaloBHMass", data=np.array([0.04, 0.025, 0.001, 0.005, 0.001], dtype=np.float32))
    f.create_dataset("SubhaloBHMdot", data=np.array([1e-5, 2e-5, 1e-6, 0.015, 0.002], dtype=np.float32))
"#,
            mpb = mpb_path.to_string_lossy(),
            tree = full_tree_path.to_string_lossy(),
        );

        let gen_status = std::process::Command::new(&python)
            .args(["-c", &py_gen])
            .status()
            .unwrap();
        assert!(gen_status.success());

        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state);

        // Test cached_tng load
        let resp1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/history/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"cached_tng":{"sim":"TNG50-1","snap":99,"subhalo_id":488530}}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp1.status(), StatusCode::OK);
        let j1: serde_json::Value =
            serde_json::from_slice(&resp1.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j1["meta"]["sim_name"].as_str().unwrap(), "TNG50-1");
        assert_eq!(j1["mpb"].as_array().unwrap().len(), 4);

        // Test full multi-branch SubLink tree load via path
        let resp2 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/history/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "path": full_tree_path.to_string_lossy() }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        let j2: serde_json::Value =
            serde_json::from_slice(&resp2.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j2["meta"]["n_major_mergers"].as_u64().unwrap(), 1);
        assert_eq!(j2["meta"]["n_minor_mergers"].as_u64().unwrap(), 1);
        assert_eq!(j2["dag_nodes"].as_array().unwrap().len(), 5);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
