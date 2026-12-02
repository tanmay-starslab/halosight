//! Axum HTTP handlers for SubLink / LHaloTree Merger Tree & Cosmic Assembly History.
//!
//! Exposes:
//! - `POST /api/history/load`
//! - `GET  /api/history/active`

use crate::pyneb_toolkit_api::{run_bounded_command, BoundedCommandError};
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
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::io::AsyncReadExt;

const ALLOWED_TREE_EXTS: &[&str] = &["hdf5", "h5", "json"];
const HISTORY_BRIDGE_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_HISTORY_JSON_BYTES: usize = 32 * 1024 * 1024;
const MAX_HISTORY_STDERR_BYTES: usize = 64 * 1024;

fn sanitized_file_label(path: &Path) -> String {
    path.file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("file")
        .to_string()
}

async fn read_bounded_json_file(path: &Path, max_bytes: usize) -> Result<String, String> {
    let label = sanitized_file_label(path);
    let file = tokio::fs::File::open(path)
        .await
        .map_err(|e| format!("Failed to read '{label}': {e}"))?;
    let mut buf = Vec::new();
    let limit = (max_bytes as u64).saturating_add(1);
    file.take(limit)
        .read_to_end(&mut buf)
        .await
        .map_err(|e| format!("Failed to read '{label}': {e}"))?;
    if buf.len() > max_bytes {
        return Err(format!(
            "Merger tree JSON '{label}' exceeds maximum allowed size ({max_bytes} bytes)"
        ));
    }
    String::from_utf8(buf)
        .map_err(|e| format!("Merger tree JSON '{label}' is not valid UTF-8: {e}"))
}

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

/// Strictly validate a user-supplied merger tree file path against `allowed_roots`
/// (blocks NUL bytes, leading `-`, `..` traversal, and symlink escapes outside `allowed_roots`,
/// expands `~`, canonicalizes, and verifies `.hdf5`/`.h5`/`.json`).
pub fn validate_tree_path_with_roots(
    raw: &str,
    allowed_roots: &[PathBuf],
) -> Result<PathBuf, String> {
    let canonical = crate::security::validate_confined_local_path(raw, allowed_roots, true)?;

    if !canonical.is_file() {
        return Err(format!(
            "Merger tree path '{}' must be a readable file",
            sanitized_file_label(&canonical)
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

/// Strictly validate a user-supplied merger tree file path using the default
/// `security::allowed_data_roots(None, false)`.
pub fn validate_tree_path(raw: &str) -> Result<PathBuf, String> {
    let allowed_roots = crate::security::allowed_data_roots(None, false);
    validate_tree_path_with_roots(raw, &allowed_roots)
}

async fn load_tree_from_hdf5(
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
        let raw = read_bounded_json_file(path, MAX_HISTORY_JSON_BYTES).await?;
        return tokio::task::spawn_blocking(move || parse_sublink_json(&raw))
            .await
            .map_err(|e| format!("Merger tree JSON parse worker failed: {e}"))?;
    }

    let bridge = locate_catalog_bridge_script().ok_or_else(|| {
        "Could not locate scripts/tng_catalog_bridge.py; set CGS_CATALOG_BRIDGE".to_string()
    })?;
    let python = resolve_python_executable();

    let mut args = vec![
        bridge.to_string_lossy().into_owned(),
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

    let output = run_bounded_command(
        &python,
        &args,
        HISTORY_BRIDGE_TIMEOUT,
        MAX_HISTORY_JSON_BYTES,
        MAX_HISTORY_STDERR_BYTES,
    )
    .await
    .map_err(|err| match err {
        BoundedCommandError::Timeout => format!(
            "Merger tree HDF5 bridge timed out after {}s",
            HISTORY_BRIDGE_TIMEOUT.as_secs()
        ),
        BoundedCommandError::Spawn(e) => {
            format!("Failed to launch Python merger-tree HDF5 bridge: {e}")
        }
        BoundedCommandError::Io(e) => {
            format!("Failed reading output from merger-tree HDF5 bridge: {e}")
        }
    })?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Merger tree HDF5 bridge error: {}", err.trim()));
    }
    if output.stdout_truncated {
        return Err(format!(
            "Merger tree HDF5 bridge output exceeded maximum allowed size ({MAX_HISTORY_JSON_BYTES} bytes)"
        ));
    }

    let stdout_str = String::from_utf8(output.stdout)
        .map_err(|e| format!("Non-UTF8 output from tng_catalog_bridge.py: {e}"))?;
    tokio::task::spawn_blocking(move || parse_sublink_json(&stdout_str))
        .await
        .map_err(|e| format!("Merger tree JSON parse worker failed: {e}"))?
}

async fn validate_tree_path_async(
    raw: String,
    allowed_roots: Vec<PathBuf>,
) -> Result<PathBuf, String> {
    tokio::task::spawn_blocking(move || validate_tree_path_with_roots(&raw, &allowed_roots))
        .await
        .map_err(|e| format!("Path validation worker failed: {e}"))?
}

async fn load_history(
    req: &HistoryLoadRequest,
    cache_root: &Path,
) -> Result<AssemblyHistory, String> {
    if let Some(preset) = req
        .demo_preset
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let preset_owned = preset.to_string();
        return tokio::task::spawn_blocking(move || build_demo_assembly_history(&preset_owned))
            .await
            .map_err(|e| format!("Demo assembly history worker failed: {e}"))?;
    }

    let allowed_roots = crate::security::allowed_data_roots(Some(cache_root), false);

    let bh_mergers = match req
        .bh_mergers_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(p) => Some(validate_tree_path_async(p.to_string(), allowed_roots.clone()).await?),
        None => None,
    };

    let bh_details = match req
        .bh_details_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(p) => Some(validate_tree_path_async(p.to_string(), allowed_roots.clone()).await?),
        None => None,
    };

    if let Some(cached) = &req.cached_tng {
        let sim_info = tng_api::validate_sim(&cached.sim)?;
        let snap = tng_api::validate_snap(cached.snap)?;
        let sub_id = tng_api::validate_subhalo_id(cached.subhalo_id)?;
        let dir = tng_api::subhalo_cache_dir(cache_root, sim_info.name, snap, sub_id);
        let mpb_path = dir.join("mpb.hdf5");
        let is_file = tokio::fs::metadata(&mpb_path)
            .await
            .is_ok_and(|m| m.is_file());
        if !is_file {
            return Err(format!(
                "No cached mpb.hdf5 found for {} Snap {} Subhalo {}. Fetch it via TNG Explorer first.",
                sim_info.name, snap, sub_id
            ));
        }
        let mut hist = load_tree_from_hdf5(
            &mpb_path,
            bh_mergers.as_deref(),
            bh_details.as_deref(),
            Some(sub_id as i64),
        )
        .await?;
        hist.meta.sim_name = sim_info.name.to_string();
        return Ok(hist);
    }

    if let Some(raw_path) = req.path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let canonical = validate_tree_path_async(raw_path.to_string(), allowed_roots).await?;
        return load_tree_from_hdf5(
            &canonical,
            bh_mergers.as_deref(),
            bh_details.as_deref(),
            req.subhalo_id,
        )
        .await;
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
    let history = match load_history(&req, &cache_root).await {
        Ok(h) => h,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    match state.active_history.write() {
        Ok(mut guard) => {
            *guard = Some(history.clone());
            (StatusCode::OK, Json(history)).into_response()
        }
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": "Active history lock poisoned" })),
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

    #[test]
    fn validate_tree_path_redacts_host_directory_in_error() {
        let err = validate_tree_path("/nonexistent_secret_dir/alice/missing_tree.hdf5")
            .expect_err("missing file must error");
        assert!(
            !err.contains("nonexistent_secret_dir") && !err.contains("alice"),
            "error must not leak host directory components: {err}"
        );
        assert!(err.contains("missing_tree.hdf5"));
    }

    #[tokio::test]
    async fn read_bounded_json_file_rejects_oversized_payload() {
        let path = std::env::temp_dir().join(format!(
            "cgs-history-bounded-json-{}.json",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::write(&path, "x".repeat(512)).unwrap();
        let err = read_bounded_json_file(&path, 128)
            .await
            .expect_err("oversized JSON file must be rejected");
        assert!(err.contains("exceeds maximum allowed size"));
        assert!(
            !err.contains(&path.parent().unwrap().to_string_lossy().to_string()),
            "oversized JSON error must not leak parent directory: {err}"
        );
        let _ = std::fs::remove_file(&path);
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
            if std::env::var("CGS_REQUIRE_H5").ok().as_deref() == Some("1")
                || matches!(
                    std::env::var("CI")
                        .ok()
                        .as_deref()
                        .map(|s| s.trim().to_ascii_lowercase())
                        .as_deref(),
                    Some("1" | "true")
                )
            {
                panic!("CGS_REQUIRE_H5=1 or CI is set but h5py/numpy not available in {python}");
            }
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

    #[test]
    fn validate_tree_path_with_roots_blocks_outside_root_dash_and_symlink_escape() {
        let base = crate::test_temp::unique_test_dir("cgs-w72e-history-confinement");
        let allowed_dir = base.join("allowed");
        let outside_dir = base.join("outside");
        std::fs::create_dir_all(&allowed_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        let inside_json = allowed_dir.join("tree.json");
        let outside_json = outside_dir.join("secret.json");
        let dash_json = allowed_dir.join("-tree.json");
        std::fs::write(&inside_json, "{}").unwrap();
        std::fs::write(&outside_json, "{}").unwrap();
        std::fs::write(&dash_json, "{}").unwrap();

        let allowed_roots = vec![std::fs::canonicalize(&allowed_dir).unwrap()];
        assert!(validate_tree_path_with_roots(inside_json.to_str().unwrap(), &allowed_roots).is_ok());
        assert!(validate_tree_path_with_roots(outside_json.to_str().unwrap(), &allowed_roots)
            .unwrap_err()
            .contains("outside allowed data roots"));
        assert!(validate_tree_path_with_roots(dash_json.to_str().unwrap(), &allowed_roots)
            .unwrap_err()
            .contains("'-'"));

        #[cfg(unix)]
        {
            let link = allowed_dir.join("escape.json");
            std::os::unix::fs::symlink(&outside_json, &link).unwrap();
            assert!(validate_tree_path_with_roots(link.to_str().unwrap(), &allowed_roots)
                .unwrap_err()
                .contains("outside allowed data roots"));
        }

        let _ = std::fs::remove_dir_all(&base);
    }
}
