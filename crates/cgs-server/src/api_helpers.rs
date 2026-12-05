//! Shared HTTP response builders, path/script utilities, and bounded Python probe helpers
//! used across `cgs-server` API modules.

use crate::pyneb_toolkit_api::{run_bounded_command, TOOLKIT_PROBE_MAX_STDOUT_BYTES};
use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::de::DeserializeOwned;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Build a JSON error response `{ "error": msg }` with the given HTTP status code.
pub fn json_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(serde_json::json!({ "error": msg.into() }))).into_response()
}

/// Build an HTTP `400 Bad Request` JSON error response `{ "error": msg }`.
pub fn bad_request(msg: impl Into<String>) -> Response {
    json_error(StatusCode::BAD_REQUEST, msg)
}

/// Build an HTTP `500 Internal Server Error` JSON error response `{ "error": msg }`.
pub fn internal_error(msg: impl Into<String>) -> Response {
    json_error(StatusCode::INTERNAL_SERVER_ERROR, msg)
}

/// Return a sanitized basename label for a filesystem path so API error messages never leak
/// full host directory trees.
pub fn sanitized_file_label(path: &Path) -> String {
    path.file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("file")
        .to_string()
}

/// Places a bundled `scripts/<name>` may live, in order: `CGS_SCRIPTS_DIR` (set by the desktop app
/// and the container images), then cwd- and source-relative `scripts/` for dev runs.
pub fn script_candidates(name: &str) -> Vec<PathBuf> {
    script_candidates_in(std::env::var_os("CGS_SCRIPTS_DIR"), name)
}

fn script_candidates_in(scripts_dir: Option<std::ffi::OsString>, name: &str) -> Vec<PathBuf> {
    let dirs = [
        PathBuf::from("scripts"),
        PathBuf::from("../scripts"),
        PathBuf::from("../../scripts"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../scripts"),
    ];
    scripts_dir
        .filter(|d| !d.is_empty())
        .map(PathBuf::from)
        .into_iter()
        .chain(dirs)
        .map(|d| d.join(name))
        .collect()
}

/// Locate the bundled `scripts/tng_catalog_bridge.py` helper script from `CGS_CATALOG_BRIDGE`
/// or standard relative/manifest-relative locations.
pub fn locate_catalog_bridge_script() -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("CGS_CATALOG_BRIDGE") {
        let p = PathBuf::from(env_path);
        if p.is_file() {
            return Some(p);
        }
    }
    let candidates = script_candidates("tng_catalog_bridge.py");
    candidates.into_iter().find(|c| c.is_file())
}

/// Execute a read-only local Python probe command with a strict wall-clock timeout and bounded
/// stdout capture, returning raw stdout bytes iff the process succeeds without truncation.
pub async fn probe_python_stdout(
    program: &str,
    args: &[&str],
    timeout: Duration,
) -> Option<Vec<u8>> {
    let output = run_bounded_command(program, args, timeout, TOOLKIT_PROBE_MAX_STDOUT_BYTES, 0)
        .await
        .ok()?;
    if output.stdout_truncated || !output.status.success() {
        return None;
    }
    Some(output.stdout)
}

/// Execute a read-only local Python probe command with a strict wall-clock timeout and parse
/// its stdout as JSON into `T`.
pub async fn probe_python_with_timeout<T: DeserializeOwned>(
    program: &str,
    args: &[&str],
    timeout: Duration,
) -> Option<T> {
    let stdout = probe_python_stdout(program, args, timeout).await?;
    serde_json::from_slice::<T>(&stdout).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;
    use serde::Deserialize;

    async fn response_json(resp: Response) -> (StatusCode, serde_json::Value) {
        let status = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        (status, body)
    }

    #[tokio::test]
    async fn error_builders_emit_expected_status_and_json() {
        let (st, body) = response_json(bad_request("invalid field")).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        assert_eq!(body["error"], "invalid field");

        let (st, body) = response_json(internal_error("worker panicked")).await;
        assert_eq!(st, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(body["error"], "worker panicked");

        let (st, body) = response_json(json_error(StatusCode::CONFLICT, "already exists")).await;
        assert_eq!(st, StatusCode::CONFLICT);
        assert_eq!(body["error"], "already exists");
    }

    #[test]
    fn sanitized_file_label_strips_directory_components() {
        assert_eq!(
            sanitized_file_label(Path::new("/secret/home/user/snapshot_099.hdf5")),
            "snapshot_099.hdf5"
        );
        assert_eq!(sanitized_file_label(Path::new("catalog.csv")), "catalog.csv");
        assert_eq!(sanitized_file_label(Path::new("")), "file");
        assert_eq!(sanitized_file_label(Path::new("/")), "file");
    }

    #[test]
    fn script_candidates_put_the_scripts_dir_first_and_ignore_an_empty_one() {
        let c = script_candidates_in(Some("/opt/hs/scripts".into()), "w.py");
        assert_eq!(c[0], PathBuf::from("/opt/hs/scripts/w.py"));
        assert_eq!(c[1], PathBuf::from("scripts/w.py"));
        assert_eq!(c.len(), 5);
        let none = script_candidates_in(Some("".into()), "w.py");
        assert_eq!(none, script_candidates_in(None, "w.py"));
        assert_eq!(none[0], PathBuf::from("scripts/w.py"));
        assert!(none.iter().all(|p| p.ends_with("w.py")));
    }

    #[test]
    fn locate_catalog_bridge_script_returns_valid_file_if_present() {
        if let Some(path) = locate_catalog_bridge_script() {
            assert!(path.is_file());
            assert_eq!(
                path.file_name().and_then(|s| s.to_str()),
                Some("tng_catalog_bridge.py")
            );
        }
    }

    #[derive(Debug, Deserialize, PartialEq)]
    struct ProbeEcho {
        ok: bool,
    }

    #[tokio::test]
    async fn probe_python_with_timeout_handles_json_and_timeout() {
        let start = std::time::Instant::now();
        let timed_out: Option<ProbeEcho> = probe_python_with_timeout(
            "python3",
            &["-I", "-c", "import time; time.sleep(10)"],
            Duration::from_millis(120),
        )
        .await;
        assert!(timed_out.is_none());
        assert!(start.elapsed() < Duration::from_secs(2));

        let missing: Option<ProbeEcho> = probe_python_with_timeout(
            "definitely-nonexistent-cgs-binary-xyz",
            &[],
            Duration::from_millis(200),
        )
        .await;
        assert!(missing.is_none());
    }
}
