//! Axum HTTP handlers for SubLink / LHaloTree Merger Tree & Cosmic Assembly History.
//!
//! Exposes:
//! - `POST /api/history/load`
//! - `GET  /api/history/active`

use crate::api_helpers::cosmo_igm_upstream::sanitize_worker_stderr;
use crate::api_helpers::{
    bad_request, internal_error, locate_catalog_bridge_script, sanitized_file_label,
    truncate_error_value,
};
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
use serde::de::{DeserializeSeed, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::Deserialize;
use std::fmt;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::io::AsyncReadExt;

const ALLOWED_TREE_EXTS: &[&str] = &["hdf5", "h5", "json"];
const HISTORY_BRIDGE_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_HISTORY_JSON_BYTES: usize = 32 * 1024 * 1024;
/// Upper bound on merger-tree JSON nodes accepted by `cgs-server` (2x `tng_catalog_bridge.py`'s
/// default 8,000-node cap) to prevent pathological compact JSON payloads from causing unbounded
/// memory growth inside `parse_sublink_json`.
const MAX_HISTORY_NODES: usize = 16_384;
const MAX_HISTORY_STDERR_BYTES: usize = 64 * 1024;
const MAX_DEMO_PRESET_CHARS: usize = 64;
const MAX_HISTORY_ERROR_EXT_CHARS: usize = 24;
const TOO_MANY_NODES_SENTINEL: &str = "__CGS_HISTORY_TOO_MANY_NODES__";

struct BoundedNodesSeq {
    max_nodes: usize,
}

impl<'de> DeserializeSeed<'de> for BoundedNodesSeq {
    type Value = ();

    fn deserialize<D>(self, deserializer: D) -> Result<Self::Value, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        struct SeqCounter {
            max_nodes: usize,
        }

        impl<'de> Visitor<'de> for SeqCounter {
            type Value = ();

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a sequence of merger-tree nodes")
            }

            fn visit_seq<A>(self, mut seq: A) -> Result<Self::Value, A::Error>
            where
                A: SeqAccess<'de>,
            {
                let mut count = 0usize;
                while seq.next_element::<IgnoredAny>()?.is_some() {
                    count += 1;
                    if count > self.max_nodes {
                        return Err(serde::de::Error::custom(TOO_MANY_NODES_SENTINEL));
                    }
                }
                Ok(())
            }
        }

        deserializer.deserialize_seq(SeqCounter {
            max_nodes: self.max_nodes,
        })
    }
}

struct NodeCountProbe {
    max_nodes: usize,
}

impl<'de> DeserializeSeed<'de> for NodeCountProbe {
    type Value = ();

    fn deserialize<D>(self, deserializer: D) -> Result<Self::Value, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        struct TopLevelVisitor {
            max_nodes: usize,
        }

        impl<'de> Visitor<'de> for TopLevelVisitor {
            type Value = ();

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a SubLink merger-tree JSON object")
            }

            fn visit_map<A>(self, mut map: A) -> Result<Self::Value, A::Error>
            where
                A: MapAccess<'de>,
            {
                while let Some(key) = map.next_key::<std::borrow::Cow<'de, str>>()? {
                    if key == "nodes" {
                        map.next_value_seed(BoundedNodesSeq {
                            max_nodes: self.max_nodes,
                        })?;
                    } else {
                        map.next_value::<IgnoredAny>()?;
                    }
                }
                Ok(())
            }
        }

        deserializer.deserialize_map(TopLevelVisitor {
            max_nodes: self.max_nodes,
        })
    }
}

/// Pre-scan a SubLink JSON payload in O(1) memory and reject it early if any `"nodes"` array
/// exceeds `max_nodes`. Other malformed shapes fall through to `parse_sublink_json` so its
/// standard validation error messages are preserved.
fn check_sublink_node_count(raw: &str, max_nodes: usize) -> Result<(), String> {
    let mut de = serde_json::Deserializer::from_str(raw);
    match (NodeCountProbe { max_nodes }).deserialize(&mut de) {
        Ok(()) => Ok(()),
        Err(err) if err.to_string().contains(TOO_MANY_NODES_SENTINEL) => Err(format!(
            "Merger tree JSON exceeds maximum allowed node count ({max_nodes})"
        )),
        Err(_) => Ok(()),
    }
}

/// Validate size, non-emptiness, and node count bounds before delegating to `parse_sublink_json`.
pub(crate) fn parse_bounded_sublink_json(
    raw: &str,
    max_nodes: usize,
) -> Result<AssemblyHistory, String> {
    if raw.trim().is_empty() {
        return Err("Merger tree JSON payload is empty".to_string());
    }
    if raw.len() > MAX_HISTORY_JSON_BYTES {
        return Err(format!(
            "Merger tree JSON exceeds maximum allowed size ({MAX_HISTORY_JSON_BYTES} bytes)"
        ));
    }
    check_sublink_node_count(raw, max_nodes)?;
    parse_sublink_json(raw)
}

async fn read_bounded_json_file(path: &Path, max_bytes: usize) -> Result<String, String> {
    let label = sanitized_file_label(path);
    let file = match tokio::fs::File::open(path).await {
        Ok(file) => file,
        Err(e) => {
            // Windows fails File::open on directories with AccessDenied before fstat can run.
            if tokio::fs::metadata(path)
                .await
                .is_ok_and(|meta| !meta.is_file())
            {
                return Err(format!("Merger tree JSON '{label}' must be a regular file"));
            }
            return Err(format!("Failed to read '{label}': {e}"));
        }
    };
    let meta = file
        .metadata()
        .await
        .map_err(|e| format!("Failed to inspect '{label}': {e}"))?;
    if !meta.is_file() {
        return Err(format!("Merger tree JSON '{label}' must be a regular file"));
    }
    if meta.len() == 0 {
        return Err(format!("Merger tree JSON '{label}' is empty"));
    }
    if meta.len() > max_bytes as u64 {
        return Err(format!(
            "Merger tree JSON '{label}' exceeds maximum allowed size ({max_bytes} bytes)"
        ));
    }
    let mut buf = Vec::new();
    let limit = (max_bytes as u64).saturating_add(1);
    file.take(limit)
        .read_to_end(&mut buf)
        .await
        .map_err(|e| format!("Failed to read '{label}': {e}"))?;
    if buf.is_empty() {
        return Err(format!("Merger tree JSON '{label}' is empty"));
    }
    if buf.len() > max_bytes {
        return Err(format!(
            "Merger tree JSON '{label}' exceeds maximum allowed size ({max_bytes} bytes)"
        ));
    }
    let text = String::from_utf8(buf)
        .map_err(|e| format!("Merger tree JSON '{label}' is not valid UTF-8: {e}"))?;
    if text.trim().is_empty() {
        return Err(format!("Merger tree JSON '{label}' is empty"));
    }
    Ok(text)
}

fn validate_demo_preset(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.chars().count() > MAX_DEMO_PRESET_CHARS {
        return Err(format!(
            "Invalid demo preset '{}': exceeds maximum length ({MAX_DEMO_PRESET_CHARS} chars)",
            truncate_error_value(trimmed, MAX_DEMO_PRESET_CHARS)
        ));
    }
    if trimmed.contains('\0')
        || trimmed.chars().any(char::is_control)
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
    {
        return Err(
            "Invalid demo preset. Supported presets: 'mw_starforming', 'quenched_elliptical', 'cluster_bcg'"
                .to_string(),
        );
    }
    Ok(trimmed.to_string())
}

fn validate_optional_subhalo_id(subhalo_id: Option<i64>) -> Result<Option<i64>, String> {
    if let Some(sid) = subhalo_id {
        if sid < 0 {
            return Err("Invalid subhalo_id: must be non-negative".to_string());
        }
    }
    Ok(subhalo_id)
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

/// Strictly validate a user-supplied merger tree file path against `allowed_roots`
/// (blocks NUL bytes, leading `-`, `..` traversal, and symlink escapes outside `allowed_roots`,
/// expands `~`, canonicalizes, and verifies `.hdf5`/`.h5`/`.json`).
pub fn validate_tree_path_with_roots(
    raw: &str,
    allowed_roots: &[PathBuf],
) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.chars().any(|c| c != '\0' && c.is_control()) {
        return Err("Invalid path: control characters are not permitted".to_string());
    }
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
            "Unsupported merger tree extension '.{}'. Supported: .hdf5, .h5, .json",
            truncate_error_value(&ext, MAX_HISTORY_ERROR_EXT_CHARS)
        ));
    }

    Ok(canonical)
}

fn validate_cached_tng_mpb_path(
    cache_root: &Path,
    sim_name: &str,
    snap: u32,
    sub_id: u64,
) -> Result<PathBuf, String> {
    let dir = tng_api::subhalo_cache_dir(cache_root, sim_name, snap, sub_id);
    let mpb_path = dir.join("mpb.hdf5");
    let not_found_msg = || {
        format!(
            "No cached mpb.hdf5 found for {sim_name} Snap {snap} Subhalo {sub_id}. Fetch it via TNG Explorer first."
        )
    };
    if let Err(err) = std::fs::symlink_metadata(&mpb_path) {
        return if err.kind() == std::io::ErrorKind::NotFound {
            Err(not_found_msg())
        } else {
            Err(format!("Cached merger tree 'mpb.hdf5' is inaccessible: {err}"))
        };
    }
    let canon_cache_root = std::fs::canonicalize(cache_root).map_err(|_| not_found_msg())?;
    let canonical =
        crate::security::validate_existing_path_confined(&mpb_path, &[canon_cache_root], true)?;
    if !canonical.is_file() {
        return Err("Cached merger tree 'mpb.hdf5' must be a readable file".to_string());
    }
    let ext = canonical
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !ALLOWED_TREE_EXTS.contains(&ext.as_str()) {
        return Err(format!(
            "Unsupported cached merger tree extension '.{}'. Supported: .hdf5, .h5, .json",
            truncate_error_value(&ext, MAX_HISTORY_ERROR_EXT_CHARS)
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
        return tokio::task::spawn_blocking(move || {
            parse_bounded_sublink_json(&raw, MAX_HISTORY_NODES)
        })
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
        let sanitized = sanitize_worker_stderr(&err);
        return if sanitized.is_empty() {
            Err("Merger tree HDF5 bridge failed".to_string())
        } else {
            Err(format!("Merger tree HDF5 bridge error: {sanitized}"))
        };
    }
    if output.stdout_truncated {
        return Err(format!(
            "Merger tree HDF5 bridge output exceeded maximum allowed size ({MAX_HISTORY_JSON_BYTES} bytes)"
        ));
    }

    let stdout_str = String::from_utf8(output.stdout)
        .map_err(|e| format!("Non-UTF8 output from tng_catalog_bridge.py: {e}"))?;
    tokio::task::spawn_blocking(move || {
        parse_bounded_sublink_json(&stdout_str, MAX_HISTORY_NODES)
    })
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

async fn validate_cached_tng_mpb_path_async(
    cache_root: PathBuf,
    sim_name: &'static str,
    snap: u32,
    sub_id: u64,
) -> Result<PathBuf, String> {
    tokio::task::spawn_blocking(move || {
        validate_cached_tng_mpb_path(&cache_root, sim_name, snap, sub_id)
    })
    .await
    .map_err(|e| format!("Cached path validation worker failed: {e}"))?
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
        let preset_owned = validate_demo_preset(preset)?;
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
        let mpb_path = validate_cached_tng_mpb_path_async(
            cache_root.to_path_buf(),
            sim_info.name,
            snap,
            sub_id,
        )
        .await?;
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
        let subhalo_id = validate_optional_subhalo_id(req.subhalo_id)?;
        let canonical = validate_tree_path_async(raw_path.to_string(), allowed_roots).await?;
        return load_tree_from_hdf5(
            &canonical,
            bh_mergers.as_deref(),
            bh_details.as_deref(),
            subhalo_id,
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
            return bad_request(msg);
        }
    };

    match state.active_history.write() {
        Ok(mut guard) => {
            *guard = Some(history.clone());
            (StatusCode::OK, Json(history)).into_response()
        }
        Err(_) => internal_error("Active history lock poisoned"),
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
            return internal_error(msg);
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

    fn minimal_valid_sublink_json() -> String {
        serde_json::json!({
            "source_kind": "sublink",
            "sim_name": "TNG50-1",
            "root_subhalo_id": 10,
            "nodes": [
                {
                    "subhalo_id": 10,
                    "subfind_id": 42,
                    "snap_num": 99,
                    "first_progenitor_id": 11,
                    "descendant_id": -1,
                    "mstar_msun": 1.0e10,
                    "mgas_msun": 2.0e9
                },
                {
                    "subhalo_id": 11,
                    "subfind_id": 41,
                    "snap_num": 90,
                    "first_progenitor_id": -1,
                    "descendant_id": 10,
                    "mstar_msun": 8.0e9,
                    "mgas_msun": 3.0e9
                }
            ]
        })
        .to_string()
    }

    #[test]
    fn validate_tree_path_with_roots_handles_control_chars_dirs_and_extensions() {
        let base = crate::test_temp::unique_test_dir("cgs-r7-history-path-edges");
        let allowed_dir = base.join("allowed");
        let sub_dir = allowed_dir.join("subdir.json");
        std::fs::create_dir_all(&sub_dir).unwrap();

        let txt_file = allowed_dir.join("notes.txt");
        let no_ext_file = allowed_dir.join("tree");
        let long_ext_file = allowed_dir.join(format!("tree.{}", "a".repeat(80)));
        let upper_json = allowed_dir.join("TREE.JSON");
        let h5_file = allowed_dir.join("tree.h5");
        let hdf5_file = allowed_dir.join("tree.hdf5");
        for f in [&txt_file, &no_ext_file, &long_ext_file, &upper_json, &h5_file, &hdf5_file] {
            std::fs::write(f, "{}").unwrap();
        }
        let roots = vec![std::fs::canonicalize(&allowed_dir).unwrap()];

        assert!(validate_tree_path_with_roots("   ", &roots).is_err());
        assert!(validate_tree_path_with_roots("../tree.json", &roots).is_err());
        assert!(validate_tree_path_with_roots("a/../b.json", &roots).is_err());
        assert!(validate_tree_path_with_roots("tree\0.json", &roots)
            .unwrap_err()
            .contains("NUL"));
        assert!(validate_tree_path_with_roots("tree\n.json", &roots)
            .unwrap_err()
            .contains("control"));
        assert!(validate_tree_path_with_roots("tree\t.json", &roots)
            .unwrap_err()
            .contains("control"));
        assert!(validate_tree_path_with_roots("tree\x1b.json", &roots)
            .unwrap_err()
            .contains("control"));
        assert!(validate_tree_path_with_roots(sub_dir.to_str().unwrap(), &roots)
            .unwrap_err()
            .contains("readable file"));
        assert!(validate_tree_path_with_roots(txt_file.to_str().unwrap(), &roots)
            .unwrap_err()
            .contains("Unsupported merger tree extension"));
        assert!(validate_tree_path_with_roots(no_ext_file.to_str().unwrap(), &roots)
            .unwrap_err()
            .contains("Unsupported merger tree extension"));
        let long_ext_err =
            validate_tree_path_with_roots(long_ext_file.to_str().unwrap(), &roots).unwrap_err();
        assert!(long_ext_err.contains("..."), "expected truncated ext: {long_ext_err}");
        assert!(long_ext_err.len() < 120, "long ext error not bounded: {long_ext_err}");

        assert!(validate_tree_path_with_roots(upper_json.to_str().unwrap(), &roots).is_ok());
        assert!(validate_tree_path_with_roots(h5_file.to_str().unwrap(), &roots).is_ok());
        assert!(validate_tree_path_with_roots(hdf5_file.to_str().unwrap(), &roots).is_ok());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn validate_demo_preset_and_subhalo_id_enforce_bounds() {
        assert!(validate_demo_preset("mw_starforming").is_ok());
        assert!(validate_demo_preset("  QUENCHED_ELLIPTICAL  ").is_ok());
        assert!(validate_demo_preset("cluster_bcg").is_ok());
        assert!(validate_demo_preset("mw\0starforming").is_err());
        assert!(validate_demo_preset("mw\nstarforming").is_err());
        assert!(validate_demo_preset("../mw_starforming").is_err());
        assert!(validate_demo_preset("mw/starforming").is_err());
        assert!(validate_demo_preset("mw\\starforming").is_err());
        let long_preset = "p".repeat(500);
        let err = validate_demo_preset(&long_preset).unwrap_err();
        assert!(err.contains("exceeds maximum length"));
        assert!(!err.contains(&long_preset));

        assert_eq!(validate_optional_subhalo_id(None).unwrap(), None);
        assert_eq!(validate_optional_subhalo_id(Some(0)).unwrap(), Some(0));
        assert_eq!(
            validate_optional_subhalo_id(Some(10_000_000_000_000_000)).unwrap(),
            Some(10_000_000_000_000_000)
        );
        assert!(validate_optional_subhalo_id(Some(-1)).is_err());
        assert!(validate_optional_subhalo_id(Some(i64::MIN)).is_err());
    }

    #[test]
    fn validate_cached_tng_mpb_path_confines_symlinks_and_dirs() {
        let base = crate::test_temp::unique_test_dir("cgs-r7-history-cached-tng");
        let cache_root = base.join("cache");
        let outside = base.join("outside");
        let sub_dir = cache_root
            .join("tng")
            .join("TNG50-1")
            .join("snap_99")
            .join("sub_488530");
        std::fs::create_dir_all(&sub_dir).unwrap();
        std::fs::create_dir_all(&outside).unwrap();

        // Missing file -> friendly not-found message
        let missing = validate_cached_tng_mpb_path(&cache_root, "TNG50-1", 99, 488530).unwrap_err();
        assert!(missing.contains("No cached mpb.hdf5 found"), "{missing}");

        // Directory named mpb.hdf5 -> rejected
        let mpb_path = sub_dir.join("mpb.hdf5");
        std::fs::create_dir_all(&mpb_path).unwrap();
        let dir_err = validate_cached_tng_mpb_path(&cache_root, "TNG50-1", 99, 488530).unwrap_err();
        assert!(dir_err.contains("readable file"), "{dir_err}");
        std::fs::remove_dir_all(&mpb_path).unwrap();

        #[cfg(unix)]
        {
            let secret = outside.join("secret.hdf5");
            std::fs::write(&secret, "secret").unwrap();
            std::os::unix::fs::symlink(&secret, &mpb_path).unwrap();
            let esc_err =
                validate_cached_tng_mpb_path(&cache_root, "TNG50-1", 99, 488530).unwrap_err();
            assert!(esc_err.contains("outside allowed data roots"), "{esc_err}");
            std::fs::remove_file(&mpb_path).unwrap();

            // Broken symlink -> rejected
            std::os::unix::fs::symlink(outside.join("nonexistent.hdf5"), &mpb_path).unwrap();
            let broken_err =
                validate_cached_tng_mpb_path(&cache_root, "TNG50-1", 99, 488530).unwrap_err();
            assert!(broken_err.contains("not found or inaccessible"), "{broken_err}");
            std::fs::remove_file(&mpb_path).unwrap();

            // Inside-root symlink to disallowed extension -> rejected
            let wrong_ext = cache_root.join("other.txt");
            std::fs::write(&wrong_ext, "hi").unwrap();
            std::os::unix::fs::symlink(&wrong_ext, &mpb_path).unwrap();
            let ext_err =
                validate_cached_tng_mpb_path(&cache_root, "TNG50-1", 99, 488530).unwrap_err();
            assert!(ext_err.contains("Unsupported cached merger tree extension"), "{ext_err}");
            std::fs::remove_file(&mpb_path).unwrap();
        }

        // Valid regular file inside cache root -> accepted
        std::fs::write(&mpb_path, "hdf5").unwrap();
        assert!(validate_cached_tng_mpb_path(&cache_root, "TNG50-1", 99, 488530).is_ok());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn read_bounded_json_file_handles_empty_dir_and_invalid_utf8() {
        let base = crate::test_temp::unique_test_dir("cgs-r7-history-read-edges");
        std::fs::create_dir_all(&base).unwrap();

        let dir_err = read_bounded_json_file(&base, 1024).await.unwrap_err();
        assert!(dir_err.contains("regular file"), "{dir_err}");

        let empty_path = base.join("empty.json");
        std::fs::write(&empty_path, "").unwrap();
        let empty_err = read_bounded_json_file(&empty_path, 1024).await.unwrap_err();
        assert!(empty_err.contains("empty"), "{empty_err}");

        let ws_path = base.join("ws.json");
        std::fs::write(&ws_path, "   \n\t  ").unwrap();
        let ws_err = read_bounded_json_file(&ws_path, 1024).await.unwrap_err();
        assert!(ws_err.contains("empty"), "{ws_err}");

        let bad_utf8 = base.join("bad_utf8.json");
        std::fs::write(&bad_utf8, [0xffu8, 0xfe, 0x00, 0x80]).unwrap();
        let utf8_err = read_bounded_json_file(&bad_utf8, 1024).await.unwrap_err();
        assert!(utf8_err.contains("not valid UTF-8"), "{utf8_err}");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn parse_bounded_sublink_json_handles_corrupt_truncated_and_excess_nodes() {
        assert!(parse_bounded_sublink_json("", 10)
            .unwrap_err()
            .contains("empty"));
        assert!(parse_bounded_sublink_json("   \n ", 10)
            .unwrap_err()
            .contains("empty"));

        for bad in [
            r#"{"nodes":[{"subhalo_id":1"#,
            "null",
            "[]",
            "{}",
            r#"{"nodes":[]}"#,
            r#"{"nodes":"oops"}"#,
            r#"{"nodes":{}}"#,
        ] {
            assert!(
                parse_bounded_sublink_json(bad, 10).is_err(),
                "expected error for malformed input: {bad}"
            );
        }

        // Deeply nested JSON must not overflow the stack
        let deep = format!("{}{}", "[".repeat(200), "]".repeat(200));
        assert!(parse_bounded_sublink_json(&deep, 10).is_err());

        // Excess nodes rejected early (including duplicate keys and escaped key name)
        let eleven_nodes = format!(
            r#"{{"nodes":[{}]}}"#,
            (0..11)
                .map(|i| format!(r#"{{"subhalo_id":{i},"snap_num":99}}"#))
                .collect::<Vec<_>>()
                .join(",")
        );
        assert!(parse_bounded_sublink_json(&eleven_nodes, 10)
            .unwrap_err()
            .contains("maximum allowed node count"));

        let dup_key = format!(
            r#"{{"nodes":[],"nodes":[{}]}}"#,
            (0..11).map(|_| "null").collect::<Vec<_>>().join(",")
        );
        assert!(parse_bounded_sublink_json(&dup_key, 10)
            .unwrap_err()
            .contains("maximum allowed node count"));

        let escaped_key = format!(
            r#"{{"\u006eodes":[{}]}}"#,
            (0..11).map(|_| "null").collect::<Vec<_>>().join(",")
        );
        assert!(parse_bounded_sublink_json(&escaped_key, 10)
            .unwrap_err()
            .contains("maximum allowed node count"));

        // Valid JSON within limit succeeds
        let hist = parse_bounded_sublink_json(&minimal_valid_sublink_json(), 10).unwrap();
        assert_eq!(hist.meta.subhalo_id, 42);
        assert_eq!(hist.mpb.len(), 2);
    }

    #[test]
    fn bridge_stderr_sanitizer_strips_host_paths_from_tracebacks() {
        let tb = "Traceback (most recent call last):\n  File \"/secret/home/alice/scripts/tng_catalog_bridge.py\", line 967, in extract_merger_tree\nFileNotFoundError: Merger tree HDF5 file not found: /secret/home/alice/data/tree.hdf5\n";
        let sanitized = sanitize_worker_stderr(tb);
        assert!(!sanitized.contains("/secret/home/alice"), "{sanitized}");
        assert!(sanitized.contains("tree.hdf5"), "{sanitized}");
    }

    #[tokio::test]
    async fn api_history_rejects_bad_ids_corrupt_json_and_preserves_valid_state() {
        let tmp = crate::test_temp::unique_test_dir("cgs-r7-history-http-edges");
        let outside = crate::test_temp::unique_test_dir("cgs-r7-history-http-outside");
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::create_dir_all(&outside).unwrap();

        let valid_json_path = tmp.join("valid_tree.json");
        let corrupt_json_path = tmp.join("corrupt_tree.json");
        let empty_json_path = tmp.join("empty_tree.json");
        std::fs::write(&valid_json_path, minimal_valid_sublink_json()).unwrap();
        std::fs::write(&corrupt_json_path, r#"{"nodes":[{"subhalo_id":1"#).unwrap();
        std::fs::write(&empty_json_path, "").unwrap();

        #[cfg(unix)]
        {
            let sub_dir = tmp
                .join("tng")
                .join("TNG50-1")
                .join("snap_99")
                .join("sub_488530");
            std::fs::create_dir_all(&sub_dir).unwrap();
            let secret = outside.join("secret.hdf5");
            std::fs::write(&secret, "secret").unwrap();
            std::os::unix::fs::symlink(&secret, sub_dir.join("mpb.hdf5")).unwrap();
        }

        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state.clone());

        let post = |body: String| {
            let app = app.clone();
            async move {
                let resp = app
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri("/api/history/load")
                            .header(header::CONTENT_TYPE, "application/json")
                            .body(Body::from(body))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                let status = resp.status();
                let bytes = resp.into_body().collect().await.unwrap().to_bytes();
                let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or_default();
                (status, json)
            }
        };

        // 1. Valid local SubLink JSON loads cleanly and updates active history
        let (st, ok_json) = post(
            serde_json::json!({ "path": valid_json_path.to_string_lossy() }).to_string(),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{ok_json}");
        assert_eq!(ok_json["meta"]["subhalo_id"], 42);

        // 2. Empty, corrupt, negative subhalo_id, bad IDs, malformed JSON all return 4xx JSON
        let bad_payloads = vec![
            "{}".to_string(),
            "{not json".to_string(),
            serde_json::json!({ "path": corrupt_json_path.to_string_lossy() }).to_string(),
            serde_json::json!({ "path": empty_json_path.to_string_lossy() }).to_string(),
            serde_json::json!({ "path": valid_json_path.to_string_lossy(), "subhalo_id": -1 }).to_string(),
            serde_json::json!({ "path": valid_json_path.to_string_lossy(), "bh_mergers_path": "../etc/passwd" }).to_string(),
            serde_json::json!({ "path": valid_json_path.to_string_lossy(), "bh_details_path": "bad\0.hdf5" }).to_string(),
            serde_json::json!({ "cached_tng": { "sim": "", "snap": 99, "subhalo_id": 1 } }).to_string(),
            serde_json::json!({ "cached_tng": { "sim": "../TNG50-1", "snap": 99, "subhalo_id": 1 } }).to_string(),
            serde_json::json!({ "cached_tng": { "sim": "TNG50/1", "snap": 99, "subhalo_id": 1 } }).to_string(),
            serde_json::json!({ "cached_tng": { "sim": "TNG50\u{0000}-1", "snap": 99, "subhalo_id": 1 } }).to_string(),
            serde_json::json!({ "cached_tng": { "sim": "TNG50-1", "snap": 100, "subhalo_id": 1 } }).to_string(),
            serde_json::json!({ "cached_tng": { "sim": "TNG50-1", "snap": 99, "subhalo_id": 100_000_001u64 } }).to_string(),
            serde_json::json!({ "demo_preset": "../mw_starforming" }).to_string(),
            serde_json::json!({ "demo_preset": "mw\u{0000}starforming" }).to_string(),
            serde_json::json!({ "demo_preset": "x".repeat(500) }).to_string(),
        ];
        for payload in bad_payloads {
            let (st, err_json) = post(payload.clone()).await;
            assert!(
                st.is_client_error(),
                "expected 4xx for {payload}, got {st}: {err_json}"
            );
            let msg = err_json["error"].as_str().expect("missing error string");
            assert!(!msg.contains(&"x".repeat(200)), "error echoed raw long payload: {msg}");
        }

        // 3. Cached TNG symlink escape returns 400 JSON
        #[cfg(unix)]
        {
            let (st, esc_json) = post(
                r#"{"cached_tng":{"sim":"TNG50-1","snap":99,"subhalo_id":488530}}"#.to_string(),
            )
            .await;
            assert_eq!(st, StatusCode::BAD_REQUEST, "{esc_json}");
            assert!(esc_json["error"]
                .as_str()
                .unwrap_or_default()
                .contains("outside allowed data roots"));
        }

        // 4. Oversized body (>2 MiB) returns 413 JSON
        let huge = format!(r#"{{"demo_preset":"{}"}}"#, "a".repeat(3 * 1024 * 1024));
        let (st, huge_json) = post(huge).await;
        assert_eq!(st, StatusCode::PAYLOAD_TOO_LARGE, "{huge_json}");
        assert!(huge_json["error"].is_string());

        // 5. Prior valid active history was NOT corrupted by failed loads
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
        assert_eq!(active_json["meta"]["subhalo_id"], 42);

        // 6. Poisoned RwLock degrades safely without panicking
        let poisoned_state = AppState::new(&tmp, &tmp);
        let lock_clone = poisoned_state.active_history.clone();
        let _ = std::thread::spawn(move || {
            let _guard = lock_clone.write().unwrap();
            panic!("intentional test poison");
        })
        .join();
        let poisoned_app = build_router(poisoned_state);
        let p_active = poisoned_app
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
        assert_eq!(p_active.status(), StatusCode::OK);
        let p_load = poisoned_app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/history/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"demo_preset":"mw_starforming"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(p_load.status(), StatusCode::INTERNAL_SERVER_ERROR);

        let _ = std::fs::remove_dir_all(&tmp);
        let _ = std::fs::remove_dir_all(&outside);
    }
}
