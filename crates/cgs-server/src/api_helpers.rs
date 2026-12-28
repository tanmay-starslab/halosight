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

/// Why a route has nothing real to answer with. Demo gas is returned only for a request that names the demo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NoData {
    /// The route reads the opened snapshot and none is open.
    Snapshot,
    /// The request names an object, and this server holds no gas cells under that id.
    Object(String),
    /// The route reads the opened IFU cube and none is open.
    Ifu,
    /// No merger tree is loaded.
    History,
    /// No joined catalogue has the columns the route reads.
    Catalog,
    /// The opened snapshot has no star particles, or too few for this route.
    Stars,
    /// The opened snapshot has stars, and its file records no ages for them.
    StarAges,
    /// The opened snapshot has no black hole particles.
    BlackHoles,
    /// The opened snapshot has no magnetic field.
    Bfield,
    /// The opened snapshot has no star formation rates, or all are zero.
    Sfr,
    /// The opened snapshot has no gas hot enough for X-rays.
    HotGas,
    /// The opened file is a FITS cube: brightness, laid out as cells only to be drawn in 3D.
    NotGas,
}

impl NoData {
    pub fn status(&self) -> StatusCode {
        match self {
            Self::Object(_) => StatusCode::NOT_FOUND,
            Self::Stars | Self::StarAges | Self::BlackHoles | Self::Bfield | Self::Sfr | Self::HotGas | Self::NotGas => StatusCode::UNPROCESSABLE_ENTITY,
            _ => StatusCode::CONFLICT,
        }
    }

    pub fn code(&self) -> &'static str {
        match self {
            Self::Snapshot => "no_snapshot",
            Self::Object(_) => "no_object_cells",
            Self::Ifu => "no_ifu_cube",
            Self::History => "no_history",
            Self::Catalog => "no_catalog",
            Self::Stars => "no_stars",
            Self::StarAges => "no_star_ages",
            Self::BlackHoles => "no_black_holes",
            Self::Bfield => "no_bfield",
            Self::Sfr => "no_sfr",
            Self::HotGas => "no_hot_gas",
            Self::NotGas => "not_gas",
        }
    }

    pub fn body(&self) -> serde_json::Value {
        serde_json::json!({ "error": self.to_string(), "code": self.code() })
    }
}

impl std::fmt::Display for NoData {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Snapshot => f.write_str("No snapshot is open. Open a simulation file first, or choose a demo by name."),
            Self::Object(id) => write!(
                f,
                "This server has no gas cells for '{}'. Open its file first, or choose a demo by name.",
                truncate_error_value(id, 64)
            ),
            Self::Ifu => f.write_str("No IFU cube is open. Open a cube first, or choose the demo cube."),
            Self::History => f.write_str("No merger tree is loaded. Load a tree file first, or choose a demo tree."),
            Self::Catalog => f.write_str("No loaded catalogue has cluster radii and velocities. Load one first, or choose a model cluster."),
            Self::Stars => f.write_str("The open snapshot has too few star particles for this. Open a file with stars, or choose a demo by name."),
            Self::StarAges => f.write_str("The open snapshot does not record the ages of its stars. Open a file with star formation times, or choose a demo by name."),
            Self::BlackHoles => f.write_str("The open snapshot has no black hole particles. Open a file with black holes, or enter the masses yourself."),
            Self::Bfield => f.write_str("The open snapshot has no magnetic field. Open a file with one, or choose a demo by name."),
            Self::Sfr => f.write_str("The open snapshot has no star formation. Open a file with star formation rates, set a rate if this lab takes one, or choose a demo by name."),
            Self::HotGas => f.write_str("The open snapshot has too few cells of hot gas at its centre, or the gas is cooler than 0.8 keV (9e6 K). Open a cluster or group, or choose a model cluster."),
            Self::NotGas => f.write_str("The open FITS cube holds brightness, not gas cells. Open a simulation file for this."),
        }
    }
}

impl IntoResponse for NoData {
    fn into_response(self) -> Response {
        (self.status(), Json(self.body())).into_response()
    }
}

/// An archive did not answer. Its rows and spectra are never replaced by made-up ones.
pub fn archive_unreachable(why: &str) -> Response {
    let error = format!("{why} Try again later, or choose the demo.");
    let body = serde_json::json!({ "error": error, "code": "archive_unreachable" });
    (StatusCode::SERVICE_UNAVAILABLE, Json(body)).into_response()
}

/// Notice, and citation, of the demo rows and demo spectra of the archive tools.
pub const DEMO_ARCHIVE_NOTICE: &str = "Demo: made-up example data, not from the archive";

/// Start of the snapshot name of the demo files of the import dialog.
pub const DEMO_NAME: &str = "Demo: ";

pub fn is_demo(snap: &cgs_core::GasSnapshot) -> bool {
    snap.meta.format == cgs_core::SimFormat::Synthetic || snap.meta.name.starts_with(DEMO_NAME)
}

/// Start of the names of files made from demo gas; empty for real cells.
pub fn demo_prefix(snap: &cgs_core::GasSnapshot) -> &'static str {
    if is_demo(snap) {
        "demo-"
    } else {
        ""
    }
}

/// First line of a CSV made from demo gas; empty for real cells.
pub fn demo_csv_line(snap: &cgs_core::GasSnapshot) -> &'static str {
    if is_demo(snap) {
        "# Demo gas, not a simulation\n"
    } else {
        ""
    }
}

/// The labs draw stand-in stars when a snapshot has fewer than `min`; only a demo may show those.
pub fn need_stars(snap: &cgs_core::GasSnapshot, min: usize) -> Result<(), NoData> {
    if is_demo(snap) || snap.stars.as_ref().is_some_and(|s| s.len() >= min.max(1)) {
        Ok(())
    } else {
        Err(NoData::Stars)
    }
}

/// True when the snapshot has stars and its file records no ages for them.
pub fn no_star_ages(snap: &cgs_core::GasSnapshot) -> bool {
    snap.star_ages_note().is_some()
}

/// Stars with the masses, ages and metallicities that the labs otherwise replace by a scaling relation.
pub fn need_star_populations(snap: &cgs_core::GasSnapshot) -> Result<(), NoData> {
    match &snap.stars {
        _ if is_demo(snap) => Ok(()),
        Some(s) if s.has_phase_space_kinematics() && no_star_ages(snap) => Err(NoData::StarAges),
        Some(s) if s.has_kinematics() => Ok(()),
        _ => Err(NoData::Stars),
    }
}

/// The labs draw a stand-in field when a snapshot has none; only a demo may show it.
pub fn need_bfield(snap: &cgs_core::GasSnapshot) -> Result<(), NoData> {
    if is_demo(snap) || snap.has_bfield() {
        Ok(())
    } else {
        Err(NoData::Bfield)
    }
}

/// Starlight and magnetic layers of a snapshot that holds neither would show gas, or a constant.
pub fn need_field(snap: &cgs_core::GasSnapshot, field: cgs_core::VolumeField) -> Result<(), NoData> {
    match field {
        cgs_core::VolumeField::StarsGri => need_stars(snap, 1),
        cgs_core::VolumeField::Bmag | cgs_core::VolumeField::PlasmaBeta => need_bfield(snap),
        _ => Ok(()),
    }
}

/// A reply with `sfr_estimate` beside its own keys when it shows rates the file does not record.
#[derive(serde::Serialize)]
pub struct WithSfrEstimate<T> {
    #[serde(flatten)]
    pub reply: T,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sfr_estimate: Option<&'static str>,
}

/// The same sentence for a reply whose body is raw voxels.
pub fn insert_sfr_estimate(headers: &mut axum::http::HeaderMap, sfr_estimate: Option<&'static str>) {
    if let Some(note) = sfr_estimate {
        headers.insert("x-cgs-sfr-estimate", axum::http::HeaderValue::from_static(note));
    }
}

/// The labs assume a rate when a snapshot has none; only a demo may show it.
pub fn need_sfr(snap: &cgs_core::GasSnapshot) -> Result<(), NoData> {
    if is_demo(snap) || snap.sfr_msun_yr.iter().any(|&s| s > 0.0) {
        Ok(())
    } else {
        Err(NoData::Sfr)
    }
}

/// Return a sanitized basename label for a filesystem path so API error messages never leak
/// full host directory trees (including Windows paths on Unix hosts) or control characters.
pub fn sanitized_file_label(path: &Path) -> String {
    let raw = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let base = raw.rsplit(['/', '\\']).find(|s| !s.is_empty()).unwrap_or("");
    let cleaned: String = base.chars().filter(|c| !c.is_control()).take(255).collect();
    if cleaned.is_empty() {
        "file".to_string()
    } else {
        cleaned
    }
}

/// Cap user-supplied values echoed inside API error messages so oversize inputs are never
/// reflected verbatim, and strip ASCII/Unicode control characters.
pub fn truncate_error_value(raw: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(raw.len().min(max_chars));
    let mut chars = raw.chars().filter(|c| !c.is_control());
    for c in chars.by_ref().take(max_chars) {
        out.push(c);
    }
    if chars.next().is_some() {
        out.push_str("...");
    }
    out
}

/// Places a bundled `scripts/<name>` may live, in order: `CGS_SCRIPTS_DIR` (set by the desktop app
/// and the container images), then cwd- and source-relative `scripts/` for dev runs.
pub fn script_candidates(name: &str) -> Vec<PathBuf> {
    script_candidates_in(std::env::var_os("CGS_SCRIPTS_DIR"), name)
}

fn script_candidates_in(scripts_dir: Option<std::ffi::OsString>, name: &str) -> Vec<PathBuf> {
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.contains(['/', '\\', '\0'])
        || name.chars().any(char::is_control)
    {
        return Vec::new();
    }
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
            &["-I", "-c", "import time; time.sleep(60)"],
            Duration::from_millis(120),
        )
        .await;
        assert!(timed_out.is_none());
        // The hung child sleeps 60 s: returning in under half that proves the deadline fired
        // (a tight wall-clock bound here flaked on loaded machines, #2776).
        assert!(start.elapsed() < Duration::from_secs(30));

        let missing: Option<ProbeEcho> = probe_python_with_timeout(
            "definitely-nonexistent-cgs-binary-xyz",
            &[],
            Duration::from_millis(200),
        )
        .await;
        assert!(missing.is_none());
    }
}

pub mod cosmo_igm_upstream {

    use crate::AppState;
    use axum::http::StatusCode;
    use axum::response::{IntoResponse, Response};
    use axum::Json;
    use serde::Deserialize;
    use serde_json::{json, Value};
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::process::Stdio;
    use std::time::Duration;
    use tokio::io::AsyncWriteExt;

    /// A probe that runs out of time reports Python as missing. It takes 0.3 s idle and took up to
    /// 6.2 s with 8 busy processes per core.
    pub(crate) const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
    const WORKER_TIMEOUT: Duration = Duration::from_secs(180); // cold import from a network filesystem takes over 60 s
    const MAX_WORKER_STDOUT_BYTES: usize = 8 * 1024 * 1024;

    #[derive(Debug, Clone)]
    pub struct ManagedPackageProbe {
        pub env_group: Option<&'static str>,
        pub python_available: bool,
        pub python_version: Option<String>,
        pub packages: HashMap<String, Option<String>>,
    }

    #[derive(Debug, Deserialize)]
    struct RawProbeOutput {
        python_version: Option<String>,
        packages: HashMap<String, Option<String>>,
    }

    /// Pass Python's `-I` (isolated mode) only when running inside a HaloSight-managed `uv`
    /// virtualenv (`managed_group.is_some()`). When falling back to the host interpreter
    /// (`managed_group.is_none()`), omit `-I` so user site-packages (`pip install --user`,
    /// common on shared/HPC clusters) remain discoverable — matching `envs::isolate_managed_python`,
    /// `backends_api`, and `trident_yt_api::detect_local_engine_status_for_python_async`.
    pub(crate) fn python_isolation_args(managed_group: Option<&str>) -> &'static [&'static str] {
        if managed_group.is_some() {
            &["-I"]
        } else {
            &[]
        }
    }

    /// Probe a set of Python packages inside the toolkit's managed `uv` environment (or the
    /// fallback server interpreter when no managed env is installed yet). Never exposes host paths.
    pub async fn probe_managed_packages(
        state: &AppState,
        toolkit_id: &str,
        package_names: &[&str],
    ) -> ManagedPackageProbe {
        let env_group = crate::envs::group_for_toolkit(toolkit_id);
        let (python_exe, managed_group) = state
            .envs
            .toolkit_python(toolkit_id, crate::resolve_python_executable);

        let names_json = serde_json::to_string(package_names).unwrap_or_else(|_| "[]".to_string());
        let probe_code = format!(
            r#"import importlib.metadata as md, importlib.util as iu, json, sys
names = {names_json}
out = {{}}
for name in names:
    if iu.find_spec(name) is None:
        out[name] = None
        continue
    try:
        out[name] = md.version(name)
    except Exception:
        out[name] = "installed"
ver = f"{{sys.version_info.major}}.{{sys.version_info.minor}}.{{sys.version_info.micro}}"
print(json.dumps({{"python_version": ver, "packages": out}}))"#
        );

        let mut cmd = tokio::process::Command::new(&python_exe);
        cmd.args(python_isolation_args(managed_group))
            .args(["-c", &probe_code])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        crate::upstream_runner::configure_sanitized_python_env(&mut cmd);
        crate::envs::isolate_managed_python(&mut cmd, managed_group);

        let parsed: Option<RawProbeOutput> = match cmd.spawn() {
            Ok(mut child) => {
                let stdout_pipe = child.stdout.take();
                let probe_fut = async {
                    let out = match stdout_pipe {
                        Some(s) => crate::upstream_runner::read_bounded_and_drain(
                            s,
                            crate::pyneb_toolkit_api::TOOLKIT_PROBE_MAX_STDOUT_BYTES,
                        )
                        .await
                        .ok(),
                        None => None,
                    };
                    let status = child.wait().await.ok()?;
                    let (bytes, truncated) = out?;
                    if truncated || !status.success() {
                        return None;
                    }
                    serde_json::from_slice::<RawProbeOutput>(&bytes).ok()
                };
                tokio::time::timeout(PROBE_TIMEOUT, probe_fut)
                    .await
                    .ok()
                    .flatten()
            }
            Err(_) => None,
        };

        match parsed {
            Some(raw) => {
                let safe_ver = raw.python_version.filter(|v| {
                    !v.is_empty()
                        && v.len() <= 32
                        && !v.contains('/')
                        && !v.contains('\\')
                        && !v.chars().any(char::is_control)
                });
                ManagedPackageProbe {
                    env_group,
                    python_available: true,
                    python_version: safe_ver,
                    packages: raw.packages,
                }
            }
            None => ManagedPackageProbe {
                env_group,
                python_available: false,
                python_version: None,
                packages: package_names
                    .iter()
                    .map(|n| ((*n).to_string(), None))
                    .collect(),
            },
        }
    }

    fn locate_worker_script() -> Result<PathBuf, String> {
        if let Ok(override_path) = std::env::var("CGS_UPSTREAM_COSMO_IGM_WORKER") {
            let p = PathBuf::from(override_path);
            if p.is_file() {
                return Ok(p);
            }
        }
        for candidate in crate::api_helpers::script_candidates("upstream_cosmo_igm_worker.py") {
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
        Err(
            "Could not locate scripts/upstream_cosmo_igm_worker.py; set CGS_UPSTREAM_COSMO_IGM_WORKER"
                .to_string(),
        )
    }

    /// Execute the real upstream Python worker for one of the Wave 3a toolkits,
    /// returning `(StatusCode, serde_json::Value)` for callers that inspect or merge the JSON.
    pub async fn run_upstream_cosmo_igm_worker_value(
        state: &AppState,
        toolkit_id: &str,
        payload: Value,
    ) -> (StatusCode, Value) {
        if !payload.is_object() {
            return (
                StatusCode::BAD_REQUEST,
                json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": "Upstream request body must be a JSON object"
                }),
            );
        }

        let script = match locate_worker_script() {
            Ok(p) => p,
            Err(msg) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({
                        "ok": false,
                        "toolkit": toolkit_id,
                        "engine_mode": "analytical_preview",
                        "error": msg
                    }),
                );
            }
        };

        let (python_exe, managed_group) = state
            .envs
            .toolkit_python(toolkit_id, crate::resolve_python_executable);

        let mut cmd = tokio::process::Command::new(&python_exe);
        cmd.args(python_isolation_args(managed_group))
            .arg(&script)
            .args(["--toolkit", toolkit_id])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        crate::upstream_runner::configure_sanitized_python_env(&mut cmd);
        crate::envs::isolate_managed_python(&mut cmd, managed_group);
        crate::security::prepare_isolated_subprocess(&mut cmd);

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let clean = sanitize_worker_stderr(&e.to_string());
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({
                        "ok": false,
                        "toolkit": toolkit_id,
                        "engine_mode": "analytical_preview",
                        "error": format!("Failed to spawn upstream worker for {toolkit_id}: {clean}")
                    }),
                );
            }
        };
        let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());

        let stdin_pipe = child.stdin.take();
        let stdout_pipe = child.stdout.take();
        let stderr_pipe = child.stderr.take();
        let stdin_bytes = serde_json::to_vec(&payload).unwrap_or_else(|_| b"{}".to_vec());

        let io_fut = async {
            let write_fut = async {
                if let Some(mut stdin) = stdin_pipe {
                    let _ = stdin.write_all(&stdin_bytes).await;
                    let _ = stdin.shutdown().await;
                }
            };
            let read_out = async {
                match stdout_pipe {
                    Some(s) => crate::upstream_runner::read_bounded_and_drain(
                        s,
                        MAX_WORKER_STDOUT_BYTES,
                    )
                    .await
                    .unwrap_or_else(|_| (Vec::new(), false)),
                    None => (Vec::new(), false),
                }
            };
            let read_err = async {
                match stderr_pipe {
                    Some(s) => crate::upstream_runner::read_bounded_and_drain(s, 64 * 1024)
                        .await
                        .map(|(b, _)| b)
                        .unwrap_or_default(),
                    None => Vec::new(),
                }
            };
            let (_, (out_buf, out_truncated), err_buf, status) =
                tokio::join!(write_fut, read_out, read_err, child.wait());
            (status, out_buf, out_truncated, err_buf)
        };

        let (status, out_buf, out_truncated, err_buf) =
            match tokio::time::timeout(WORKER_TIMEOUT, io_fut).await {
                Ok((Ok(status), out_buf, out_truncated, err_buf)) => {
                    pg_guard.disarm();
                    (status, out_buf, out_truncated, err_buf)
                }
                Ok((Err(e), _, _, _)) => {
                    pg_guard.disarm();
                    let clean = sanitize_worker_stderr(&e.to_string());
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        json!({
                            "ok": false,
                            "toolkit": toolkit_id,
                            "engine_mode": "analytical_preview",
                            "error": format!("Upstream worker I/O error: {clean}")
                        }),
                    );
                }
                Err(_) => {
                    pg_guard.kill_now();
                    let _ = child.start_kill();
                    let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
                    pg_guard.disarm();
                    return (
                        StatusCode::GATEWAY_TIMEOUT,
                        json!({
                            "ok": false,
                            "toolkit": toolkit_id,
                            "engine_mode": "analytical_preview",
                            "error": format!("Upstream {toolkit_id} worker timed out after {}s", WORKER_TIMEOUT.as_secs())
                        }),
                    );
                }
            };

        if out_truncated || out_buf.len() > MAX_WORKER_STDOUT_BYTES {
            return (
                StatusCode::BAD_GATEWAY,
                json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": "Upstream worker output exceeded 8 MiB limit"
                }),
            );
        }

        let output = std::process::Output {
            status,
            stdout: out_buf,
            stderr: err_buf,
        };
        let parsed: Option<Value> = serde_json::from_slice(&output.stdout).ok();
        if output.status.success() {
            if let Some(mut val) = parsed {
                if let Some(obj) = val.as_object_mut() {
                    obj.insert(
                        "env_group".to_string(),
                        match crate::envs::group_for_toolkit(toolkit_id) {
                            Some(g) => Value::String(g.to_string()),
                            None => Value::Null,
                        },
                    );
                }
                return (StatusCode::OK, val);
            }
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": "Upstream worker returned malformed JSON"
                }),
            );
        }

        if let Some(val) = parsed {
            return (StatusCode::BAD_REQUEST, val);
        }

        let stderr_tail = String::from_utf8_lossy(&output.stderr);
        let sanitized_stderr = sanitize_worker_stderr(&stderr_tail);
        let err_msg = if sanitized_stderr.is_empty() {
            format!("Upstream {toolkit_id} package is not installed in the managed environment")
        } else {
            format!("Upstream {toolkit_id} worker failed: {sanitized_stderr}")
        };
        (
            StatusCode::BAD_REQUEST,
            json!({
                "ok": false,
                "toolkit": toolkit_id,
                "engine_mode": "analytical_preview",
                "error": err_msg
            }),
        )
    }

    /// Resolve whether a toolkit `/run` request should attempt direct upstream Python execution.
    pub fn prefer_upstream_from_request(
        backend_pref: crate::backends_api::BackendExecutionMode,
        raw: &Value,
    ) -> bool {
        // The `/run` middleware has already added `prefer_upstream` for the labs that default to upstream.
        super::toolkit_guard::choose_engine(false, backend_pref, raw)
            != super::toolkit_guard::EngineChoice::Preview
    }

    /// Execute any allowlisted HaloSight Python upstream worker script in the toolkit's
    /// uv-managed environment (`state.envs.toolkit_python`), returning `(StatusCode, Value)`
    /// with `env_group` provenance attached.
    pub async fn run_managed_python_worker_value(
        state: &AppState,
        toolkit_id: &str,
        script_name: &str,
        extra_args: &[&str],
        payload: Value,
    ) -> (StatusCode, Value) {
        let out =
            run_managed_python_worker_inner(state, toolkit_id, script_name, extra_args, payload)
                .await;
        let ok = out.0 == StatusCode::OK && out.1.get("ok").and_then(Value::as_bool) != Some(false);
        if !ok {
            let why = out.1.get("error").and_then(Value::as_str).unwrap_or("upstream worker failed");
            crate::provenance::note_upstream_failure(why);
        }
        out
    }

    /// Put `over` on top of `base`: objects key by key, tables of equal length row by row, anything else whole.
    fn overlay(base: &mut Value, over: Value) {
        match (base, over) {
            (Value::Object(b), Value::Object(o)) => {
                for (k, v) in o {
                    overlay(b.entry(k).or_insert(Value::Null), v);
                }
            }
            (Value::Array(b), Value::Array(o)) if b.len() == o.len() && o.first().is_some_and(Value::is_object) => {
                b.iter_mut().zip(o).for_each(|(b, o)| overlay(b, o));
            }
            (slot, v) => *slot = v,
        }
    }

    /// Solve the built-in model's own problem (`input`) with the lab's package and put its values into `answer`,
    /// the built-in model's answer. What the package does not provide stays, and is named in `builtin_quantities`.
    /// `Err` leaves `answer` as it was, with the reason.
    pub async fn show_package_values(
        state: &AppState,
        slug: &str,
        input: Value,
        answer: &mut Value,
    ) -> Result<(), String> {
        let request = json!({ "lab": slug, "input": input });
        let (status, mut out) = run_managed_python_worker_value(state, slug, "upstream_lab_worker.py", &[], request).await;
        if status != StatusCode::OK || out["engine_mode"] != "upstream" || !out["display"].is_object() {
            let why = out["error"].as_str().unwrap_or("the upstream worker gave no answer");
            return Err(why.to_string());
        }
        let version = out["version"].as_str().unwrap_or("installed").to_string();
        let used = format!("upstream_{} ({version})", out["package"].as_str().unwrap_or(slug));
        overlay(answer, out["display"].take());
        if answer.get("engine").is_some_and(Value::is_string) {
            answer["engine"] = json!(used);
        }
        answer["engine_mode"] = json!("upstream");
        answer["engine_used"] = json!(used);
        answer["upstream_version"] = json!(version);
        answer["env_group"] = out["env_group"].take();
        answer["builtin_quantities"] = out["builtin"].take();
        answer["conventions"] = out["conventions"].take();
        Ok(())
    }

    async fn run_managed_python_worker_inner(
        state: &AppState,
        toolkit_id: &str,
        script_name: &str,
        extra_args: &[&str],
        payload: Value,
    ) -> (StatusCode, Value) {
        if !payload.is_object() {
            return (
                StatusCode::BAD_REQUEST,
                json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": "Upstream request body must be a JSON object"
                }),
            );
        }

        let script = crate::api_helpers::script_candidates(script_name)
            .into_iter()
            .find(|p| p.is_file());
        let Some(script) = script else {
            let safe_script = crate::api_helpers::sanitized_file_label(std::path::Path::new(script_name));
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": format!("Could not locate scripts/{safe_script}")
                }),
            );
        };

        let (python_exe, managed_group) = state
            .envs
            .toolkit_python(toolkit_id, crate::resolve_python_executable);

        let mut cmd = tokio::process::Command::new(&python_exe);
        cmd.args(python_isolation_args(managed_group))
            .arg(&script)
            .args(extra_args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        crate::upstream_runner::configure_sanitized_python_env(&mut cmd);
        crate::envs::isolate_managed_python(&mut cmd, managed_group);
        crate::security::prepare_isolated_subprocess(&mut cmd);

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let clean = sanitize_worker_stderr(&e.to_string());
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({
                        "ok": false,
                        "toolkit": toolkit_id,
                        "engine_mode": "analytical_preview",
                        "error": format!("Failed to spawn upstream worker for {toolkit_id}: {clean}")
                    }),
                );
            }
        };
        let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());

        let stdin_pipe = child.stdin.take();
        let stdout_pipe = child.stdout.take();
        let stderr_pipe = child.stderr.take();
        let stdin_bytes = serde_json::to_vec(&payload).unwrap_or_else(|_| b"{}".to_vec());

        let io_fut = async {
            let write_fut = async {
                if let Some(mut stdin) = stdin_pipe {
                    let _ = stdin.write_all(&stdin_bytes).await;
                    let _ = stdin.shutdown().await;
                }
            };
            let read_out = async {
                match stdout_pipe {
                    Some(s) => crate::upstream_runner::read_bounded_and_drain(
                        s,
                        MAX_WORKER_STDOUT_BYTES,
                    )
                    .await
                    .unwrap_or_else(|_| (Vec::new(), false)),
                    None => (Vec::new(), false),
                }
            };
            let read_err = async {
                match stderr_pipe {
                    Some(s) => crate::upstream_runner::read_bounded_and_drain(s, 64 * 1024)
                        .await
                        .map(|(b, _)| b)
                        .unwrap_or_default(),
                    None => Vec::new(),
                }
            };
            let (_, (out_buf, out_truncated), err_buf, status) =
                tokio::join!(write_fut, read_out, read_err, child.wait());
            (status, out_buf, out_truncated, err_buf)
        };

        // pianistpy's JAX halo takes 166 to 175 s warm; stay under the 300 s HTTP limit.
        let limit = if toolkit_id == "pianistpy" { Duration::from_secs(290) } else { WORKER_TIMEOUT };
        let (status, out_buf, out_truncated, err_buf) =
            match tokio::time::timeout(limit, io_fut).await {
                Ok((Ok(status), out_buf, out_truncated, err_buf)) => {
                    pg_guard.disarm();
                    (status, out_buf, out_truncated, err_buf)
                }
                Ok((Err(e), _, _, _)) => {
                    pg_guard.disarm();
                    let clean = sanitize_worker_stderr(&e.to_string());
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        json!({
                            "ok": false,
                            "toolkit": toolkit_id,
                            "engine_mode": "analytical_preview",
                            "error": format!("Upstream worker I/O error: {clean}")
                        }),
                    );
                }
                Err(_) => {
                    pg_guard.kill_now();
                    let _ = child.start_kill();
                    let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
                    pg_guard.disarm();
                    return (
                        StatusCode::GATEWAY_TIMEOUT,
                        json!({
                            "ok": false,
                            "toolkit": toolkit_id,
                            "engine_mode": "analytical_preview",
                            "error": format!("Upstream {toolkit_id} worker timed out after {}s", limit.as_secs())
                        }),
                    );
                }
            };

        if out_truncated || out_buf.len() > MAX_WORKER_STDOUT_BYTES {
            return (
                StatusCode::BAD_GATEWAY,
                json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": "Upstream worker output exceeded 8 MiB limit"
                }),
            );
        }

        let parsed: Option<Value> = serde_json::from_slice(&out_buf).ok().or_else(|| {
            let text = String::from_utf8_lossy(&out_buf);
            text.lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .and_then(|last| serde_json::from_str::<Value>(last.trim()).ok())
        });

        if status.success() {
            if let Some(mut val) = parsed {
                if let Some(obj) = val.as_object_mut() {
                    obj.insert(
                        "env_group".to_string(),
                        match managed_group.or_else(|| crate::envs::group_for_toolkit(toolkit_id)) {
                            Some(g) => Value::String(g.to_string()),
                            None => Value::Null,
                        },
                    );
                }
                return (StatusCode::OK, val);
            }
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": "Upstream worker returned malformed JSON"
                }),
            );
        }

        if let Some(val) = parsed {
            return (StatusCode::BAD_REQUEST, val);
        }

        let stderr_tail = String::from_utf8_lossy(&err_buf);
        let sanitized_stderr = sanitize_worker_stderr(&stderr_tail);
        let err_msg = if sanitized_stderr.is_empty() {
            format!("Upstream {toolkit_id} package is not installed in the managed environment")
        } else {
            format!("Upstream {toolkit_id} worker failed: {sanitized_stderr}")
        };
        (
            StatusCode::BAD_REQUEST,
            json!({
                "ok": false,
                "toolkit": toolkit_id,
                "engine_mode": "analytical_preview",
                "error": err_msg
            }),
        )
    }

    fn push_sanitized_chars(out: &mut String, out_chars: &mut usize, text: &str) {
        for ch in text.chars() {
            if ch.is_control() {
                continue;
            }
            if *out_chars >= 400 {
                break;
            }
            out.push(ch);
            *out_chars += 1;
        }
    }

    fn is_http_scheme_before(candidate: &str, idx: usize) -> bool {
        let bytes = candidate.as_bytes();
        let scheme_len = if idx >= 6 && bytes[idx - 6..idx].eq_ignore_ascii_case(b"https:") {
            6
        } else if idx >= 5 && bytes[idx - 5..idx].eq_ignore_ascii_case(b"http:") {
            5
        } else {
            return false;
        };
        idx == scheme_len
            || !matches!(
                bytes[idx - scheme_len - 1],
                b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'+' | b'-' | b'.'
            )
    }

    /// Sanitize Python worker stderr so raw host filesystem paths, URL credentials/query
    /// secrets, bearer/API tokens, and control characters are never returned in HTTP payloads.
    pub(crate) fn sanitize_worker_stderr(raw: &str) -> String {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return String::new();
        }
        // Our workers end with "<name>_worker error: <why>", after whatever warnings the package printed. Of a
        // Python traceback keep the exception: the first line after its deeper frames, to the end (the
        // message itself may have more lines, as numpy's import error does).
        let candidate_raw = match (
            trimmed.rsplit_once("_worker error: "),
            trimmed.rsplit_once("Traceback (most recent call last):"),
        ) {
            (Some((_, why)), _) => why.trim(),
            (None, Some((before, frames))) => {
                // Python indents the whole traceback of a failed .pth file.
                // shortcut: that warning is not fatal, but is named when nothing follows it; skip it if a worker ever dies silently.
                let indent = &before[before.trim_end_matches(' ').len()..];
                frames
                    .match_indices('\n')
                    .filter_map(|(i, _)| frames[i + 1..].strip_prefix(indent))
                    .find(|rest| rest.starts_with(|c: char| !c.is_whitespace()))
                    .map_or(trimmed, str::trim_end)
            }
            (None, None) => trimmed,
        };
        // Preserve token boundaries across newlines/tabs before path scanning; strip remaining
        // control characters only while emitting output.
        let normalized: String = candidate_raw
            .chars()
            .map(|c| if c.is_control() && c.is_whitespace() { ' ' } else { c })
            .collect();
        let no_url_secrets = crate::bounded_http::redact_url_substrings(&normalized);
        let redacted = crate::bounded_http::redact_secret_tokens(&no_url_secrets);
        let candidate = redacted.as_str();
        let mut out = String::with_capacity(candidate.len().min(400));
        let mut out_chars = 0usize;
        let mut i = 0;
        let bytes = candidate.as_bytes();
        while i < bytes.len() && out_chars < 400 {
            let Some(ch) = candidate[i..].chars().next() else {
                break;
            };
            let prev_is_delim = i == 0
                || bytes[i - 1].is_ascii_control()
                || matches!(
                    bytes[i - 1],
                    b' ' | b'\t' | b'\n' | b'"' | b'\'' | b'(' | b'[' | b'<' | b'=' | b':' | b',' | b';'
                );
            if i > 0
                && bytes[i - 1] == b':'
                && candidate[i..].starts_with("//")
                && is_http_scheme_before(candidate, i)
            {
                let end = candidate[i..]
                    .find(|c: char| {
                        c.is_whitespace() || matches!(c, '"' | '\'' | ')' | ']' | '>' | ',' | ';')
                    })
                    .map_or(candidate.len(), |off| i + off);
                push_sanitized_chars(&mut out, &mut out_chars, &candidate[i..end]);
                i = end;
                continue;
            }
            if prev_is_delim && ch == '/' {
                let end = candidate[i..]
                    .find(|c: char| {
                        c.is_whitespace() || matches!(c, '"' | '\'' | ')' | ']' | '>' | ',' | ';')
                    })
                    .map_or(candidate.len(), |off| i + off);
                let token = &candidate[i..end];
                if token.matches(['/', '\\']).count() >= 2 {
                    let base = token
                        .rsplit(['/', '\\'])
                        .find(|s| !s.is_empty())
                        .unwrap_or("file");
                    push_sanitized_chars(&mut out, &mut out_chars, base);
                    i = end;
                    continue;
                }
            }
            if prev_is_delim
                && ch.is_ascii_alphabetic()
                && matches!(candidate[i..].get(1..3), Some(":\\") | Some(":/"))
            {
                let end = candidate[i..]
                    .find(|c: char| {
                        c.is_whitespace() || matches!(c, '"' | '\'' | ')' | ']' | '>' | ',' | ';')
                    })
                    .map_or(candidate.len(), |off| i + off);
                let token = &candidate[i..end];
                let base = token
                    .rsplit(['\\', '/'])
                    .find(|s| !s.is_empty())
                    .unwrap_or("file");
                push_sanitized_chars(&mut out, &mut out_chars, base);
                i = end;
                continue;
            }
            if !ch.is_control() {
                out.push(ch);
                out_chars += 1;
            }
            i += ch.len_utf8();
        }
        out
    }

    /// Execute the real upstream Python worker for one of the Wave 3a toolkits.
    pub async fn run_upstream_cosmo_igm_worker(
        state: &AppState,
        toolkit_id: &str,
        payload: Value,
    ) -> Response {
        let (status, val) = run_upstream_cosmo_igm_worker_value(state, toolkit_id, payload).await;
        (status, Json(val)).into_response()
    }

    /// `POST /api/toolkits/colossus/upstream`
    pub async fn colossus_upstream_handler(
        axum::extract::State(state): axum::extract::State<AppState>,
        Json(payload): Json<Value>,
    ) -> Response {
        run_upstream_cosmo_igm_worker(&state, "colossus", payload).await
    }

    /// `POST /api/toolkits/halotools/upstream`
    pub async fn halotools_upstream_handler(
        axum::extract::State(state): axum::extract::State<AppState>,
        Json(payload): Json<Value>,
    ) -> Response {
        run_upstream_cosmo_igm_worker(&state, "halotools", payload).await
    }

    /// `POST /api/toolkits/pyigm/upstream`
    pub async fn pyigm_upstream_handler(
        axum::extract::State(state): axum::extract::State<AppState>,
        Json(payload): Json<Value>,
    ) -> Response {
        run_upstream_cosmo_igm_worker(&state, "pyigm", payload).await
    }

    /// `POST /api/toolkits/camb-class/upstream`
    pub async fn camb_class_upstream_handler(
        axum::extract::State(state): axum::extract::State<AppState>,
        Json(mut payload): Json<Value>,
    ) -> Response {
        match crate::camb_class_toolkit_api::parse_camb_class_payload(payload.clone()) {
            Ok(req) => {
                if let Some(obj) = payload.as_object_mut() {
                    obj.insert("h0".to_string(), json!(req.h0));
                    obj.remove("H0");
                    obj.remove("h");
                }
            }
            Err(msg) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({
                        "ok": false,
                        "toolkit": "camb-class",
                        "engine_mode": "analytical_preview",
                        "error": msg,
                    })),
                )
                    .into_response();
            }
        }
        run_upstream_cosmo_igm_worker(&state, "camb-class", payload).await
    }

    /// `POST /api/toolkits/cigale/upstream`
    pub async fn cigale_upstream_handler(
        axum::extract::State(state): axum::extract::State<AppState>,
        Json(payload): Json<Value>,
    ) -> Response {
        run_upstream_cosmo_igm_worker(&state, "cigale", payload).await
    }

    #[cfg(test)]
    mod tests {
        use crate::{build_router, AppState};
        use axum::body::Body;
        use axum::http::{header, Request, StatusCode};
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        #[tokio::test]
        async fn upstream_endpoints_reject_non_object_payloads_with_analytical_preview_mode() {
            let tmp = std::env::temp_dir().join(format!(
                "cgs-cosmo-igm-upstream-test-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            ));
            let _ = std::fs::create_dir_all(&tmp);
            let state = AppState::new(tmp.clone(), tmp.join("ui"));
            let app = build_router(state);

            for uri in [
                "/api/toolkits/colossus/upstream",
                "/api/toolkits/halotools/upstream",
                "/api/toolkits/pyigm/upstream",
                "/api/toolkits/camb-class/upstream",
                "/api/toolkits/cigale/upstream",
            ] {
                let req = Request::builder()
                    .method("POST")
                    .uri(uri)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("[1,2,3]"))
                    .unwrap();
                let resp = app.clone().oneshot(req).await.unwrap();
                assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "uri={uri}");
                let bytes = resp.into_body().collect().await.unwrap().to_bytes();
                let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                assert_eq!(val["ok"], false);
                assert_eq!(val["engine_mode"], "analytical_preview");
            }

            // Missing-package or invalid-parameter halotools upstream call returns 400 with analytical_preview mode
            let ht_bad = Request::builder()
                .method("POST")
                .uri("/api/toolkits/halotools/upstream")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "redshift": 99.0, "omega_m": 0.31 }).to_string(),
                ))
                .unwrap();
            let ht_resp = app.clone().oneshot(ht_bad).await.unwrap();
            assert_eq!(ht_resp.status(), StatusCode::BAD_REQUEST);
            let ht_bytes = ht_resp.into_body().collect().await.unwrap().to_bytes();
            let ht_val: serde_json::Value = serde_json::from_slice(&ht_bytes).unwrap();
            assert_eq!(ht_val["ok"], false);
            assert_eq!(ht_val["engine_mode"], "analytical_preview");

            // Non-physical or out-of-range camb-class upstream inputs return 400 with clear error
            for (bad_camb, expected_substr) in [
                (serde_json::json!({ "H0": -5 }), "must be positive"),
                (serde_json::json!({ "h0": 0 }), "must be positive"),
                (serde_json::json!({ "h": -0.5 }), "must be positive"),
                (serde_json::json!({ "H0": 5.0 }), "between 45 and 95"),
                (serde_json::json!({ "h0": 250.0 }), "between 45 and 95"),
                (serde_json::json!({ "h": 0.05 }), "between 45 and 95"),
                (serde_json::json!({ "h": 2.5 }), "between 45 and 95"),
                (serde_json::json!({ "h0": 67.4, "h": 0.7 }), "Conflicting"),
                (serde_json::json!({ "l_max": 0 }), "must be positive"),
                (serde_json::json!({ "num_k": 0 }), "must be positive"),
            ] {
                let camb_req = Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/camb-class/upstream")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(bad_camb.to_string()))
                    .unwrap();
                let camb_resp = app.clone().oneshot(camb_req).await.unwrap();
                assert_eq!(camb_resp.status(), StatusCode::BAD_REQUEST, "bad_camb={bad_camb}");
                let camb_bytes = camb_resp.into_body().collect().await.unwrap().to_bytes();
                let camb_val: serde_json::Value = serde_json::from_slice(&camb_bytes).unwrap();
                assert_eq!(camb_val["ok"], false);
                assert!(
                    camb_val["error"]
                        .as_str()
                        .is_some_and(|e| e.contains(expected_substr)),
                    "bad_camb={bad_camb}: {camb_val}"
                );
            }

            let _ = std::fs::remove_dir_all(&tmp);
        }

        #[tokio::test]
        async fn probe_managed_packages_executes_valid_python_and_reports_version() {
            let tmp = std::env::temp_dir().join(format!(
                "cgs-probe-managed-pkgs-test-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            ));
            let _ = std::fs::create_dir_all(&tmp);
            let state = AppState::new(tmp.clone(), tmp.join("ui"));
            let probe = super::probe_managed_packages(
                &state,
                "cigale",
                &["json", "__definitely_missing_halosight_pkg__"],
            )
            .await;
            assert_eq!(probe.env_group, Some("cigale"));
            assert!(
                probe.python_available,
                "probe_managed_packages must execute valid Python without IndentationError"
            );
            let py_ver = probe
                .python_version
                .as_deref()
                .expect("python_version should be populated");
            assert!(
                py_ver.split('.').count() == 3
                    && py_ver.split('.').all(|part| part.parse::<u32>().is_ok()),
                "unexpected python_version: {py_ver}"
            );
            assert!(
                probe
                    .packages
                    .get("json")
                    .and_then(|v| v.as_deref())
                    .is_some(),
                "stdlib json module must be detected as installed"
            );
            assert!(
                probe
                    .packages
                    .get("__definitely_missing_halosight_pkg__")
                    .and_then(|v| v.as_deref())
                    .is_none(),
                "nonexistent package must probe as None"
            );
            let _ = std::fs::remove_dir_all(&tmp);
        }

        #[test]
        fn python_isolation_args_only_isolates_managed_uv_envs() {
            assert_eq!(super::python_isolation_args(Some("cgm")), &["-I"]);
            assert_eq!(super::python_isolation_args(Some("sed")), &["-I"]);
            assert!(super::python_isolation_args(None).is_empty());
        }

        #[test]
        fn sanitize_worker_stderr_strips_traceback_and_host_paths() {
            let tb = concat!(
                "Traceback (most recent call last):\n",
                "  File \"/home/alice/repos/halosight/scripts/upstream_cosmo_igm_worker.py\", line 103, in run_colossus\n",
                "    r_sp = splashback.splashbackRadius(z)\n",
                "ValueError: Either R or M must be passed in /var/tmp/cgs/run/cache.hdf5\n",
            );
            let cleaned = super::sanitize_worker_stderr(tb);
            assert!(!cleaned.contains("/home/alice"));
            assert!(!cleaned.contains("/var/tmp/cgs"));
            assert!(cleaned.contains("ValueError: Either R or M must be passed"));
            assert!(cleaned.contains("cache.hdf5"));
        }
    }
}

/// One source of truth for which engine a toolkit uses, plus input guarding for toolkit runs.
///
/// - [`ENGINE_POLICY`] lists, for each of the 46 canonical toolkits, the Python module its upstream
///   package is imported as and whether a default `Run` (empty body) already tries upstream.
/// - [`engine_view`] turns the policy, the toolkit's backend mode and one managed-env probe into the
///   answer. `GET /api/toolkit-engines`, the `engine` block added to every
///   `GET /api/toolkits/<slug>/status` and the generated `docs/TOOLKIT_ENGINE_STATUS.md` all use it,
///   so they cannot disagree.
/// - [`toolkit_input_guard_middleware`] turns a silent clamp of an out-of-range number into a
///   `400 {"error", "field"}`, the same shape as the typed validation errors.
pub mod toolkit_guard {

    use super::cosmo_igm_upstream::probe_managed_packages;
    use crate::backends_api::BackendExecutionMode;
    use crate::AppState;
    use axum::{
        extract::{Request, State},
        http::{header, Method, StatusCode},
        middleware::Next,
        response::{IntoResponse, Response},
        Json,
    };
    use serde_json::{json, Map, Value};
    use std::time::Duration;

    /// `(slug, python import name, default Run tries upstream)`.
    /// `default_upstream` rows are the labs that try upstream on a default Run, and the `/run` middleware reads the same rows to inject `prefer_upstream`; the flag is re-measured through the server API; the guard test in
    /// `scripts/tests/test_toolkit_matrix.py` compares it with `docs/toolkit_engines_measured.json`.
    pub const ENGINE_POLICY: &[(&str, &str, bool)] = &[
        ("agama", "agama", false),
        ("arepo-sublink", "illustris_python", false),
        ("athena", "athena_read", false),
        ("bagpipes", "bagpipes", true),
        ("camb-class", "camb", true),
        ("cigale", "pcigale", false),
        ("cloudy", "cloudy", false),
        ("colossus", "colossus", true),
        ("dsps", "dsps", true),
        ("eazy-sextractor", "eazy", true),
        ("emcee-dynesty", "emcee", true),
        ("enzo-grackle", "gracklepy", false),
        ("galapy", "galapy", false),
        ("galax", "galax", true),
        ("galfit", "statmorph", true),
        ("galpy-gala", "galpy", true),
        ("gizmo-fire", "gizmo_analysis", false),
        ("grizli", "grizli", false),
        ("halotools", "halotools", true),
        ("halox", "halox", true),
        ("lenstronomy", "lenstronomy", true),
        ("linetools", "linetools", true),
        ("mesa", "mesa_reader", false),
        ("msaexp", "msaexp", false),
        ("phoebe", "phoebe", true),
        ("pianistpy", "pianistpy", false),
        ("powderday", "powderday", false),
        ("ppxf", "ppxf", true),
        ("prospector", "prospect", false),
        ("pyigm", "pyigm", true),
        ("pynbody-tangos", "pynbody", true),
        ("pyneb", "pyneb", true),
        ("radex", "pythonradex", true),
        ("ramses", "osyris", false),
        ("rascas", "rascas", false),
        ("rbcodes", "rbcodes", true),
        ("rebound", "rebound", true),
        ("rockstar", "pynbody", true), // Run measures the halo with pynbody; ytree reads an uploaded tree
        ("skirt", "pts", false),
        ("smart", "smart", false),
        ("swift", "swiftsimio", false),
        ("thor", "thor", false),
        ("trident-yt", "trident", true),
        ("voigtfit", "VoigtFit", true),
        ("vpfit", "vpfit", false),
        ("xspec", "xspec", false),
    ];

    pub fn policy_for(slug: &str) -> Option<(&'static str, &'static str, bool)> {
        ENGINE_POLICY
            .iter()
            .find(|(s, _, _)| *s == slug)
            .map(|(s, m, d)| (*s, *m, *d))
    }

    /// GalaPy reads its SSP tables from `~/.galapy/galapy_database` unless its own config says otherwise.
    fn galapy_ssp_dir_present() -> bool {
        std::env::var_os("HOME").is_some_and(|h| {
            std::path::Path::new(&h).join(".galapy/galapy_database/SSP").is_dir()
        })
    }

    fn env_file_present(var: &str, rel: &str) -> bool {
        std::env::var_os(var).filter(|v| !v.is_empty()).is_some_and(|v| {
            let base = std::path::PathBuf::from(v);
            if rel.is_empty() { base.is_file() } else { base.join(rel).is_file() }
        })
    }

    /// What a lab's upstream `Run` needs besides its Python package and does not have, `None` when
    /// nothing is missing. A `Run` without a file cannot use the snapshot readers, and three SED
    /// packages install without the model data they synthesise from. The status routes, the
    /// provenance line and the upstream-only error all read this one list.
    pub fn missing_requirement(slug: &str) -> Option<&'static str> {
        match slug {
            "arepo-sublink" => Some("an uploaded AREPO or IllustrisTNG HDF5 file"),
            "gizmo-fire" => Some("an uploaded GIZMO HDF5 snapshot"),
            "ramses" => Some("an uploaded RAMSES output"),
            "swift" => Some("an uploaded SWIFT HDF5 snapshot"),
            "mesa" => cgs_core::mesa_toolkit::resolve_mesa_dir()
                .is_none()
                .then_some("a local MESA installation (MESA_DIR)"),
            "dsps" => (!env_file_present("CGS_DSPS_SSP_FILE", "")
                && !env_file_present("DSPS_DRN", "ssp_data_fsps_v3.2_lgmet_age.h5"))
            .then_some("the DSPS SSP template file (CGS_DSPS_SSP_FILE)"),
            "prospector" => (!env_file_present("SPS_HOME", "data/emlines_info.dat"))
                .then_some("the FSPS data files (SPS_HOME)"),
            "galapy" => (!galapy_ssp_dir_present()).then_some("the GalaPy database"),
            _ => None,
        }
    }

    /// Whether a default `Run` (no file, no engine chosen) reaches the upstream package once it is installed.
    pub fn default_run_can_use_upstream(slug: &str) -> bool {
        policy_for(slug).is_some_and(|p| p.2) && missing_requirement(slug).is_none()
    }

    /// Why a lab with a working upstream `Run` does not use it by default.
    pub fn opt_in_reason(slug: &str) -> Option<&'static str> {
        match slug {
            "pianistpy" => Some("upstream pianistpy takes about 3 minutes, so it runs only when asked"),
            "prospector" => Some("upstream prospector runs only when asked"),
            "galapy" => Some("upstream galapy runs only when asked"),
            _ => None,
        }
    }

    /// Other backend ids a toolkit's saved mode may be stored under (its upstream package names); used
    /// when the toolkit's own mode is `auto`.
    pub const MODE_ALIASES: &[(&str, &[&str])] = &[
        ("arepo-sublink", &["illustris_python"]),
        ("cigale", &["pcigale"]),
        ("eazy-sextractor", &["sep"]),
        ("emcee-dynesty", &["emcee", "dynesty"]),
        ("enzo-grackle", &["gracklepy", "pygrackle", "yt"]),
        ("galfit", &["statmorph"]),
        ("galpy-gala", &["galpy", "gala"]),
        ("gizmo-fire", &["gizmo_analysis"]),
        ("halotools", &["halomod"]),
        ("pynbody-tangos", &["pynbody", "tangos"]),
        ("ramses", &["osyris"]),
        ("rockstar", &["ytree"]),
        ("swift", &["swiftsimio"]),
        ("trident-yt", &["trident", "yt"]),
    ];

    /// The saved backend mode of a toolkit: its own unless `auto`, then the first non-`auto` alias.
    /// Every Run handler and the status routes read the mode through this function.
    pub fn backend_mode(state: &AppState, slug: &str) -> BackendExecutionMode {
        let aliases = MODE_ALIASES.iter().find(|(s, _)| *s == slug).map_or(&[][..], |(_, a)| *a);
        std::iter::once(slug)
            .chain(aliases.iter().copied())
            .map(|id| state.backends.mode_for(id))
            .find(|m| *m != BackendExecutionMode::Auto)
            .unwrap_or(BackendExecutionMode::Auto)
    }

    /// What a toolkit's `Run` does about the upstream package.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum EngineChoice {
        /// Built-in engine only.
        Preview,
        /// Try the upstream package, fall back to the built-in engine with a reason.
        TryUpstream,
        /// Upstream or an error (the caller or the backend setting insisted).
        RequireUpstream,
    }

    /// THE decision, used by every toolkit's `Run` handler and by the status routes, so they cannot
    /// disagree: the saved backend mode wins when it is not `auto`; under `auto` the request decides
    /// (`engine_mode`, `prefer_upstream`); with neither, the toolkit's default applies.
    pub fn choose_engine(default_upstream: bool, backend: BackendExecutionMode, request: &Value) -> EngineChoice {
        match backend {
            BackendExecutionMode::Preview => return EngineChoice::Preview,
            BackendExecutionMode::Upstream => return EngineChoice::RequireUpstream,
            BackendExecutionMode::Auto => {}
        }
        let mode = request
            .get("engine_mode")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase());
        let prefer = request.get("prefer_upstream").and_then(Value::as_bool);
        match (mode.as_deref(), prefer) {
            (Some("upstream"), _) => EngineChoice::RequireUpstream,
            (Some("external_bridge" | "external_pyneb" | "python_rbcodes_bridge"), _) => {
                EngineChoice::TryUpstream
            }
            (Some("preview" | "native_rust" | "native_rust_rbcodes"), _) => EngineChoice::Preview,
            (_, Some(true)) => EngineChoice::TryUpstream,
            (_, Some(false)) => EngineChoice::Preview,
            _ if default_upstream => EngineChoice::TryUpstream,
            _ => EngineChoice::Preview,
        }
    }

    /// For handlers whose request carries only a `prefer_upstream` flag.
    pub fn wants_upstream(backend: BackendExecutionMode, prefer_upstream: bool) -> bool {
        choose_engine(false, backend, &json!({ "prefer_upstream": prefer_upstream })) != EngineChoice::Preview
    }

    /// `choose_engine` with the default from [`ENGINE_POLICY`].
    pub fn choose_engine_for(slug: &str, backend: BackendExecutionMode, request: &Value) -> EngineChoice {
        choose_engine(policy_for(slug).is_some_and(|p| p.2), backend, request)
    }

    /// Engine name `Run` reports for this choice when the upstream module does (not) import.
    /// `unavailable` is the Run that insists on upstream and gets an error instead of an answer.
    pub fn engine_for(choice: EngineChoice, importable: bool) -> &'static str {
        match (choice, importable) {
            (EngineChoice::Preview, _) | (EngineChoice::TryUpstream, false) => "builtin_rust",
            (_, true) => "upstream",
            (EngineChoice::RequireUpstream, false) => "unavailable",
        }
    }

    /// The request part of the decision (`engine_mode`, `prefer_upstream`) from a status URL's query,
    /// so a status call can be asked "what would a Run with this body use".
    pub fn request_from_query(query: Option<&str>) -> Value {
        let mut m = Map::new();
        for pair in query.unwrap_or("").split('&') {
            match pair.split_once('=') {
                Some(("engine_mode", v))
                    if !v.is_empty() && v.len() <= 64 && !v.chars().any(char::is_control) =>
                {
                    m.insert("engine_mode".into(), json!(v));
                }
                Some(("prefer_upstream", v)) if v == "true" || v == "false" => {
                    m.insert("prefer_upstream".into(), json!(v == "true"));
                }
                _ => {}
            }
        }
        Value::Object(m)
    }

    /// Engine a default `Run` (empty body) uses, given the backend mode and whether the module imports.
    pub fn default_engine(mode: BackendExecutionMode, default_upstream: bool, importable: bool) -> &'static str {
        engine_for(choose_engine(default_upstream, mode, &Value::Null), importable)
    }

    const MAX_WORKER_TIMEOUT_SECS: u64 = 3600;

    /// Limit for a Python worker whose own work is short, so nearly all of it is interpreter start
    /// and imports. A cold import from a network filesystem takes over 60 s; with 8 busy processes
    /// per core a bare status probe took 6 s (0.3 s idle) and the `yt` imports 54 s (2.2 s idle).
    pub const COLD_START_TIMEOUT_SECS: u64 = 180;

    fn parse_worker_timeout(raw: Option<&str>, default_secs: u64) -> Duration {
        let cap = MAX_WORKER_TIMEOUT_SECS.max(default_secs);
        let secs = raw
            .and_then(|v| v.trim().parse::<u64>().ok())
            .filter(|s| *s > 0)
            .map(|s| s.min(cap))
            .unwrap_or(default_secs);
        Duration::from_secs(secs)
    }

    /// Worker time limit: `CGS_UPSTREAM_WORKER_TIMEOUT_SECS` when set (tests), else `default_secs`,
    /// bounded to avoid misconfiguration creating unbounded waits.
    pub fn worker_timeout(default_secs: u64) -> Duration {
        let raw = std::env::var("CGS_UPSTREAM_WORKER_TIMEOUT_SECS").ok();
        // Unit tests start real Python workers on hosts of any load, so there it is only a hang guard.
        let default_secs = if cfg!(test) { MAX_WORKER_TIMEOUT_SECS } else { default_secs };
        parse_worker_timeout(raw.as_deref(), default_secs)
    }

    /// Start of the `fallback_reason` of a Run that fell back because the worker timed out.
    pub const STILL_STARTING: &str = "Preview: the upstream package was still starting, run again";

    /// `fallback_reason` for a failed upstream attempt. A worker timeout (a cold import) says so and
    /// the answer is marked `retryable` by [`retryable_marker_middleware`].
    pub fn fallback_reason(package: &str, status: StatusCode, msg: &str) -> String {
        if status == StatusCode::GATEWAY_TIMEOUT {
            format!("{STILL_STARTING} ({package}: {msg}).")
        } else {
            crate::provenance::note_upstream_failure(msg);
            format!("Upstream {package} unavailable ({msg}); ran Analytical Preview (Built-in Rust).")
        }
    }

    fn mode_name(mode: BackendExecutionMode) -> &'static str {
        match mode {
            BackendExecutionMode::Auto => "auto",
            BackendExecutionMode::Upstream => "upstream",
            BackendExecutionMode::Preview => "preview",
        }
    }

    /// The engine block for one toolkit, from a probe of the env its `Run` uses.
    pub async fn engine_view(state: &AppState, slug: &str, request: &Value) -> Option<Value> {
        let (slug, module, default_upstream) = policy_for(slug)?;
        // enzo-grackle supports legacy pygrackle fallback alongside primary gracklepy.
        let modules: &[&str] = match slug {
            "enzo-grackle" => &[module, "pygrackle"],
            _ => &[module],
        };
        let probe = probe_managed_packages(state, slug, modules).await;
        let version = modules.iter().find_map(|m| probe.packages.get(*m).cloned().flatten());
        let importable = version.is_some();
        let needs = missing_requirement(slug);
        // MESA's Run executes the MESA_DIR binary; `mesa_reader` only reads uploaded tables.
        let usable = needs.is_none() && (importable || slug == "mesa");
        let mode = backend_mode(state, slug);
        Some(json!({
            "slug": slug,
            "module": module,
            "env_group": probe.env_group,
            "python_available": probe.python_available,
            "upstream_importable": importable,
            "upstream_version": version,
            "backend_mode": mode_name(mode),
            "default_run_tries_upstream": default_upstream,
            "default_engine": engine_for(choose_engine(default_upstream, mode, request), usable),
            "upstream_on_request": if usable { "upstream" } else { "unavailable" },
            "needs": needs,
        }))
    }

    /// `GET /api/toolkit-engines`: the engine block of all 46 toolkits.
    pub async fn engines_handler(State(state): State<AppState>, req: Request) -> Response {
        let request = request_from_query(req.uri().query());
        // `?slug=radex` answers one toolkit (one probe instead of 46).
        let only = req.uri().query().unwrap_or("").split('&').find_map(|p| p.strip_prefix("slug=")).map(str::to_owned);
        let mut rows = Vec::with_capacity(ENGINE_POLICY.len());
        for (slug, _, _) in ENGINE_POLICY {
            if only.as_deref().is_some_and(|o| o != *slug) {
                continue;
            }
            if let Some(v) = engine_view(&state, slug, &request).await {
                rows.push(v);
            }
        }
        Json(json!({ "count": rows.len(), "toolkits": rows })).into_response()
    }

    const MAX_GUARDED_BODY: usize = 4 * 1024 * 1024;

    fn toolkit_slug<'a>(path: &'a str, suffix: &str) -> Option<&'a str> {
        path.strip_prefix("/api/")?
            .strip_prefix("toolkits/")?
            .strip_suffix(suffix)
            .filter(|s| {
                !s.is_empty()
                    && s.len() <= 64
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            })
    }

    /// Adds `engine` to the JSON of `GET /api/toolkits/<slug>/status`.
    pub async fn toolkit_status_engine_middleware(
        State(state): State<AppState>,
        req: Request,
        next: Next,
    ) -> Response {
        let request = request_from_query(req.uri().query());
        let mut req = req;
        let slug = (req.method() == Method::GET)
            .then(|| toolkit_slug(req.uri().path(), "/status").map(str::to_owned))
            .flatten();
        if slug.is_some() {
            // Outside the status cache and changing the body: a cached ETag no longer describes it.
            req.headers_mut().remove(header::IF_NONE_MATCH);
        }
        let resp = next.run(req).await;
        let Some(slug) = slug else { return resp };
        if !resp.status().is_success() {
            return resp;
        }
        let Some(view) = engine_view(&state, &slug, &request).await else {
            return resp;
        };
        let (mut parts, body) = resp.into_parts();
        let Ok(bytes) = axum::body::to_bytes(body, MAX_GUARDED_BODY).await else {
            return (StatusCode::INTERNAL_SERVER_ERROR, "status body too large").into_response();
        };
        match serde_json::from_slice::<Value>(&bytes) {
            Ok(Value::Object(mut map)) => {
                map.insert("engine".into(), view);
                parts.headers.remove(header::CONTENT_LENGTH);
                parts.headers.remove(header::ETAG);
                Response::from_parts(parts, axum::body::Body::from(Value::Object(map).to_string()))
            }
            _ => Response::from_parts(parts, axum::body::Body::from(bytes)),
        }
    }

    /// A number the handler changed far beyond rounding: another sign, or more than `factor` times off.
    fn grossly_changed(sent: f64, kept: f64, factor: f64) -> bool {
        if !sent.is_finite() || !kept.is_finite() || !factor.is_finite() || factor <= 0.0 {
            return true;
        }
        if (sent < 0.0 && kept >= 0.0) || (sent > 0.0 && kept <= 0.0) {
            return true;
        }
        if sent == 0.0 {
            return false;
        }
        if kept == 0.0 {
            return true;
        }
        (kept.abs() / sent.abs()) > factor || (sent.abs() / kept.abs()) > factor
    }

    /// First request number that the response's echoed config shows was silently clamped by far.
    pub fn clamped_field(sent: &Map<String, Value>, resp: &Value) -> Option<(String, f64, f64)> {
        let echoes: Vec<&Map<String, Value>> = ["config", "request", "params", "inputs"]
            .iter()
            .filter_map(|k| resp.get(*k).and_then(Value::as_object))
            .chain(resp.as_object())
            .collect();
        // A toolkit that says in `warnings` that it changed a number (e.g. a coarsened dt) is honest, not
        // silent, but only for a change of up to 10^4 (a dt coarsened to fit the step budget): a number further off, or of the wrong sign, is a 400 either way.
        let warned = |k: &str| {
            resp.get("warnings")
                .and_then(Value::as_array)
                .is_some_and(|w| w.iter().filter_map(Value::as_str).any(|t| t.split(|c: char| !(c.is_alphanumeric() || c == '_')).any(|x| x == k)))
        };
        for (k, v) in sent {
            let Some(s) = v.as_f64() else { continue };
            let factor = if warned(k) { 1.0e4 } else { 10.0 };
            for e in &echoes {
                if let Some(kept) = e.get(k).and_then(Value::as_f64) {
                    // An angle within two turns that was normalised into [0, 360) (PHOEBE omega_deg -10 -> 350) is the same value.
                    if k.ends_with("_deg")
                        && s.is_finite()
                        && kept.is_finite()
                        && s.abs() <= 720.0
                        && (s - kept).rem_euclid(360.0).min((kept - s).rem_euclid(360.0)) < 1e-6
                    {
                        break;
                    }
                    if grossly_changed(s, kept, factor) {
                        return Some((k.clone(), s, kept));
                    }
                    break;
                }
            }
        }
        None
    }

    /// Make a 4xx name the one numeric field the request sent when the handler's message does not.
    fn name_the_field(err: &str, sent: &Map<String, Value>) -> Option<String> {
        let words: Vec<&str> = err.split(|c: char| !(c.is_alphanumeric() || c == '_')).collect();
        if sent.keys().any(|k| words.contains(&k.as_str())) {
            return None;
        }
        let mut nums = sent.iter().filter(|(_, v)| v.is_number()).map(|(k, _)| k);
        match (nums.next(), nums.next()) {
            (Some(k), None) => Some(k.clone()),
            _ => None,
        }
    }

    /// serde's "invalid type: string \"abc\", expected f64" as the field that held the value and what it must be.
    fn wrong_type_field(err: &str, sent: &Map<String, Value>) -> Option<(String, &'static str)> {
        let (got, want) = err.split_once("invalid type: ")?.1.rsplit_once(", expected ")?;
        let mut hits = sent.iter().filter(|(_, v)| match v {
            Value::String(s) => got == format!("string {s:?}"),
            Value::Bool(b) => got == format!("boolean `{b}`"),
            Value::Null => got == "null",
            Value::Array(_) => got == "sequence",
            Value::Object(_) => got == "map",
            Value::Number(n) => got.ends_with(&format!("`{n}`")),
        });
        let (Some((k, _)), None) = (hits.next(), hits.next()) else { return None };
        let word = want.split(|c: char| !c.is_alphanumeric()).next().unwrap_or("");
        Some((k.clone(), match word {
            "f64" | "f32" => "must be a number",
            "usize" | "u8" | "u16" | "u32" | "u64" | "i32" | "i64" => "must be a whole number",
            _ if want.starts_with("a boolean") => "must be true or false",
            _ => "has the wrong type",
        }))
    }

    fn field_error(status: StatusCode, field: &str, msg: &str) -> Response {
        let safe_field = crate::api_helpers::truncate_error_value(field, 64);
        (
            status,
            Json(json!({
                "error": format!("Parameter '{safe_field}': {msg}"),
                "field": safe_field
            })),
        )
            .into_response()
    }

    /// Numbers three toolkits clamp without echoing the value they used, so [`clamped_field`] cannot see
    /// it: `(slug, JSON pointer, min, max)`, the same limits as the kernels.
    const UNECHOED_BOUNDS: &[(&str, &str, f64, f64)] = &[
        ("eazy-sextractor", "/eazy/z_min", 0.0, 14.5),
        ("emcee-dynesty", "/burn_in_frac", 0.10, 0.60),
        ("pynbody-tangos", "/align_radius_kpc", 1.0, 50.0),
    ];

    /// Guards `POST /api/toolkits/<slug>/run`: a number the toolkit clamped by far is a 400 naming the
    /// field, a 4xx without a field name gets one when the request sent a single number, and a body that
    /// is not valid JSON (for example 1e999) never reaches a 200.
    pub async fn toolkit_input_guard_middleware(req: Request, next: Next) -> Response {
        if !(req.method() == Method::POST && toolkit_slug(req.uri().path(), "/run").is_some()) {
            return next.run(req).await;
        }
        let (parts, body) = req.into_parts();
        let Ok(bytes) = axum::body::to_bytes(body, MAX_GUARDED_BODY).await else {
            return (StatusCode::PAYLOAD_TOO_LARGE, Json(json!({ "error": "request body too large" }))).into_response();
        };
        let parsed = serde_json::from_slice::<Value>(&bytes).ok();
        let slug = toolkit_slug(parts.uri.path(), "/run").unwrap_or_default().to_string();
        for (_, ptr, lo, hi) in UNECHOED_BOUNDS.iter().filter(|b| b.0 == slug) {
            let v = parsed.as_ref().and_then(|p| p.pointer(ptr)).and_then(Value::as_f64);
            if v.is_some_and(|v| v < *lo || v > *hi) {
                let field = ptr.rsplit('/').next().unwrap_or(ptr);
                return field_error(StatusCode::BAD_REQUEST, field, &format!("must be between {lo} and {hi}"));
            }
        }
        let sent = parsed.as_ref().and_then(|v| v.as_object().cloned());
        let valid_json = parsed.is_some() || bytes.iter().all(u8::is_ascii_whitespace);
        let resp = next
            .run(Request::from_parts(parts, axum::body::Body::from(bytes)))
            .await;
        if resp.status().is_success() && !valid_json {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "Request body is not valid JSON; numbers must be finite" })),
            )
                .into_response();
        }
        let Some(sent) = sent else { return resp };
        let status = resp.status();
        if !(status.is_client_error() || status == StatusCode::OK && sent.values().any(Value::is_number)) {
            return resp;
        }
        let (rparts, rbody) = resp.into_parts();
        let Ok(rbytes) = axum::body::to_bytes(rbody, 16 * 1024 * 1024).await else {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "toolkit response too large" }))).into_response();
        };
        let rjson = serde_json::from_slice::<Value>(&rbytes).ok();
        if status == StatusCode::OK {
            if let Some((field, got, kept)) = rjson.as_ref().and_then(|v| clamped_field(&sent, v)) {
                return field_error(
                    StatusCode::BAD_REQUEST,
                    &field,
                    &format!("{got} is outside the supported range (the toolkit used {kept})"),
                );
            }
        } else {
            // A handler's {"error"} or an extractor's plain text (which names Rust types, so the
            // message here is rewritten plainly).
            let text = String::from_utf8_lossy(&rbytes).into_owned();
            let err = rjson
                .as_ref()
                .and_then(|v| v.get("error"))
                .and_then(Value::as_str)
                .unwrap_or(&text);
            if let Some((field, msg)) = wrong_type_field(err, &sent) {
                return field_error(status, &field, msg);
            }
            if !sent.values().any(Value::is_number) {
                return Response::from_parts(rparts, axum::body::Body::from(rbytes));
            }
            let words: Vec<&str> = err.split(|c: char| !(c.is_alphanumeric() || c == '_')).collect();
            if let Some(k) = sent.keys().find(|k| words.contains(&k.as_str())) {
                if rjson.is_none() {
                    return field_error(status, k, "the value is not valid for this field");
                }
            } else if let Some(field) = name_the_field(err, &sent) {
                let msg = if rjson.is_none() { "the value is not valid for this field" } else { err };
                return field_error(status, &field, msg);
            }
        }
        Response::from_parts(rparts, axum::body::Body::from(rbytes))
    }

    /// Adds `"retryable": true` to a `POST /api/toolkits/<slug>/run` answer that fell back to the
    /// built-in engine because the upstream worker timed out (see [`fallback_reason`]): the package
    /// was still starting, and asking again will usually reach it.
    pub async fn retryable_marker_middleware(req: Request, next: Next) -> Response {
        let is_run = req.method() == Method::POST && toolkit_slug(req.uri().path(), "/run").is_some();
        let resp = next.run(req).await;
        if !is_run || !resp.status().is_success() {
            return resp;
        }
        let (mut parts, body) = resp.into_parts();
        let Ok(bytes) = axum::body::to_bytes(body, 16 * 1024 * 1024).await else {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "toolkit response too large" }))).into_response();
        };
        let marked = bytes
            .windows(STILL_STARTING.len())
            .any(|w| w == STILL_STARTING.as_bytes())
            .then(|| serde_json::from_slice::<Value>(&bytes).ok())
            .flatten()
            .and_then(|mut v| {
                let hit = v.get("fallback_reason").and_then(Value::as_str).is_some_and(|r| r.starts_with(STILL_STARTING));
                v.as_object_mut().filter(|_| hit)?.insert("retryable".into(), json!(true));
                Some(v.to_string())
            });
        match marked {
            Some(text) => {
                parts.headers.remove(header::CONTENT_LENGTH);
                Response::from_parts(parts, axum::body::Body::from(text))
            }
            None => Response::from_parts(parts, axum::body::Body::from(bytes)),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use serde_json::json;

        #[test]
        fn policy_has_46_unique_slugs() {
            let mut s: Vec<_> = ENGINE_POLICY.iter().map(|p| p.0).collect();
            s.sort();
            s.dedup();
            assert_eq!(s.len(), 46);
        }

        #[test]
        fn default_run_reaches_upstream_only_without_a_missing_file_or_opt_in() {
            for (slug, want) in [("colossus", true), ("pyneb", true), ("swift", false), ("ramses", false), ("pianistpy", false), ("cloudy", false)] {
                assert_eq!(default_run_can_use_upstream(slug), want, "{slug}");
            }
        }

        #[test]
        fn default_engine_follows_mode_and_import() {
            use BackendExecutionMode::*;
            assert_eq!(default_engine(Auto, true, true), "upstream");
            assert_eq!(default_engine(Auto, true, false), "builtin_rust");
            assert_eq!(default_engine(Auto, false, true), "builtin_rust");
            assert_eq!(default_engine(Upstream, false, true), "upstream");
            assert_eq!(default_engine(Upstream, false, false), "unavailable");
            assert_eq!(default_engine(Preview, true, true), "builtin_rust");
        }

        #[test]
        fn a_type_error_names_the_field_in_plain_words() {
            let f = |err: &str, v: Value| wrong_type_field(err, v.as_object().unwrap());
            let e = r#"invalid colossus request payload: invalid type: string "abc", expected f64"#;
            assert_eq!(f(e, json!({"omega_m":"abc","mdef":"200m"})), Some(("omega_m".into(), "must be a number")));
            assert_eq!(f(e, json!({"omega_m":"abc","mdef":"abc"})), None);
            let e = "invalid type: floating point `1.5`, expected usize";
            assert_eq!(f(e, json!({"n_steps":1.5})), Some(("n_steps".into(), "must be a whole number")));
            assert_eq!(f("redshift must be positive", json!({"redshift":-1})), None);
        }

        #[test]
        fn choose_engine_precedence() {
            use BackendExecutionMode::{Auto, Preview as BPreview, Upstream};
            use EngineChoice::{Preview, RequireUpstream, TryUpstream};
            let c = |d, m, r: Value| choose_engine(d, m, &r);
            assert_eq!(c(true, Auto, json!({})), TryUpstream);
            assert_eq!(c(false, Auto, json!({})), Preview);
            assert_eq!(c(true, BPreview, json!({"engine_mode": "upstream"})), Preview);
            assert_eq!(c(false, Upstream, json!({"engine_mode": "preview"})), RequireUpstream);
            assert_eq!(c(true, Auto, json!({"engine_mode": "preview"})), Preview);
            assert_eq!(c(true, Auto, json!({"engine_mode": "preview", "prefer_upstream": true})), Preview);
            assert_eq!(c(true, Auto, json!({"engine_mode": "native_rust", "prefer_upstream": true})), Preview);
            assert_eq!(c(true, Auto, json!({"engine_mode": "native_rust_rbcodes", "prefer_upstream": true})), Preview);
            assert_eq!(c(false, Auto, json!({"engine_mode": "python_rbcodes_bridge"})), TryUpstream);
            assert_eq!(c(false, Auto, json!({"engine_mode": "external_pyneb"})), TryUpstream);
            assert_eq!(c(true, Auto, json!({"prefer_upstream": false})), Preview);
            assert_eq!(c(false, Auto, json!({"prefer_upstream": true})), TryUpstream);
            assert_eq!(c(false, Auto, json!({"engine_mode": "auto", "prefer_upstream": true})), TryUpstream);
            assert_eq!(c(true, Auto, json!({"engine_mode": "auto", "prefer_upstream": false})), Preview);
            assert_eq!(c(false, Auto, json!({"engine_mode": " Upstream "})), RequireUpstream);
            assert_eq!(c(true, Auto, json!({"engine_mode": "auto"})), TryUpstream);
            assert_eq!(request_from_query(Some("engine_mode=preview&prefer_upstream=true")), json!({"engine_mode": "preview", "prefer_upstream": true}));
        }

        #[test]
        fn clamp_detection_ignores_rounding_and_catches_gross_changes() {
            let sent = |v: Value| v.as_object().unwrap().clone();
            let r = json!({"config": {"h0": 45.0, "n": 12, "snr": 100.2}});
            assert!(clamped_field(&sent(json!({"h0": -5})), &r).is_some());
            assert!(clamped_field(&sent(json!({"h0": 1e9})), &r).is_some());
            assert!(clamped_field(&sent(json!({"h0": 44.0})), &r).is_none());
            assert!(clamped_field(&sent(json!({"n": 12.4})), &r).is_none());
            assert!(clamped_field(&sent(json!({"snr": 100.0})), &r).is_none());
            assert!(clamped_field(&sent(json!({"absent": -1})), &r).is_none());
            // A warned change passes only when modest: 1e30 clamped to 5000 with a warning is still a 400.
            let w = json!({"config": {"t_end": 5000.0, "dt": 0.01}, "warnings": ["Requested t_end=1e30 was clamped to 5000.", "Requested dt=0.001 was clamped to 0.01"]});
            assert_eq!(clamped_field(&sent(json!({"t_end": 1e30})), &w).map(|c| c.0).as_deref(), Some("t_end"));
            assert!(clamped_field(&sent(json!({"dt": 0.001})), &w).is_none());
            assert!(clamped_field(&sent(json!({"dt": -1})), &w).is_some());
            let ang = json!({"config": {"omega_deg": 350.0}});
            assert!(clamped_field(&sent(json!({"omega_deg": -10})), &ang).is_none());
            assert!(clamped_field(&sent(json!({"omega_deg": -9000})), &ang).is_some());
            let s = sent(json!({"a": 1, "b": "x"}));
            assert_eq!(name_the_field("invalid value", &s).as_deref(), Some("a"));
            assert!(name_the_field("bad 'a' value", &s).is_none());
            assert!(name_the_field("invalid", &sent(json!({"a": 1, "b": 2}))).is_none());
        }

        #[test]
        fn truncate_error_value_handles_utf8_boundaries_and_control_chars() {
            use crate::api_helpers::truncate_error_value;
            assert_eq!(truncate_error_value("short", 16), "short");
            assert_eq!(truncate_error_value("abcdef", 6), "abcdef");
            assert_eq!(truncate_error_value("abcdefg", 6), "abcdef...");
            assert_eq!(truncate_error_value("αβγδεζη", 4), "αβγδ...");
            assert_eq!(truncate_error_value("αβγδ", 4), "αβγδ");
            assert_eq!(truncate_error_value("ab\x00c\nd\te\x1bf", 6), "abcdef");
            assert_eq!(truncate_error_value("ab\x00c\nd\te\x1bfg", 6), "abcdef...");
            assert_eq!(truncate_error_value("\x00\n\r", 0), "");
            assert_eq!(truncate_error_value("x", 0), "...");
        }

        #[test]
        fn sanitized_file_label_and_script_candidates_reject_paths_and_traversal() {
            use crate::api_helpers::{sanitized_file_label, script_candidates_in};
            use std::path::Path;

            assert_eq!(
                sanitized_file_label(Path::new(r"C:\Users\alice\secret\snap.hdf5")),
                "snap.hdf5"
            );
            assert_eq!(
                sanitized_file_label(Path::new(r"\\server\share\dir\out.fits")),
                "out.fits"
            );
            assert_eq!(sanitized_file_label(Path::new("\n\x00\x1b")), "file");
            let long_utf8 = "λ".repeat(300);
            let labeled = sanitized_file_label(Path::new(&long_utf8));
            assert_eq!(labeled.chars().count(), 255);

            for bad in ["", ".", "..", "../secret.py", "sub/w.py", r"sub\w.py", "w\0.py", "w\n.py"] {
                assert!(
                    script_candidates_in(Some("/opt/hs/scripts".into()), bad).is_empty(),
                    "must reject script name {bad:?}"
                );
            }
        }

        #[test]
        fn sanitize_worker_stderr_redacts_windows_paths_urls_tokens_and_truncates_utf8() {
            use crate::api_helpers::cosmo_igm_upstream::sanitize_worker_stderr;

            let raw = concat!(
                "Error reading [C:\\Users\\alice\\data.hdf5] and ",
                "C:/Users/bob/config.toml and file:///home/carol/private.dat and ",
                "file://C:\\Users\\alice\\win_file.dat via ",
                "https://u:pw@api.example.org/x?api_key=K99&token=T88 ",
                "Authorization: Bearer SECRETJWT\npassword=hunter2 ",
                "Authorization: Basic dXNlcjpwYXNz\n",
                "Worker failed\n/home/alice/private/newline.toml\terror\tC:\\Users\\alice\\tab.toml ",
                "err\x00/home/alice/nul.toml ",
                "postgres://admin:DBSECRET@db.internal/prod redis://:REDISSEC@cache:6379/0 ",
                "hdf5:///home/alice/secret.hdf5"
            );
            let clean = sanitize_worker_stderr(raw);
            for secret in [
                "Users\\alice",
                "Users/bob",
                "/home/carol",
                "/home/alice",
                "u:pw",
                "K99",
                "T88",
                "SECRETJWT",
                "hunter2",
                "dXNlcjpwYXNz",
                "DBSECRET",
                "REDISSEC",
                "\n",
                "\t",
                "\x00",
            ] {
                assert!(!clean.contains(secret), "leaked {secret:?} in {clean:?}");
            }
            assert!(clean.contains("data.hdf5"));
            assert!(clean.contains("config.toml"));
            assert!(clean.contains("private.dat"));
            assert!(clean.contains("win_file.dat"));
            assert!(clean.contains("newline.toml"));
            assert!(clean.contains("tab.toml"));
            assert!(clean.contains("nul.toml"));
            assert!(clean.contains("secret.hdf5"));
            assert!(clean.contains("https://api.example.org/x"));

            let long_utf8 = "δ".repeat(500);
            let truncated = sanitize_worker_stderr(&long_utf8);
            assert_eq!(truncated.chars().count(), 400);
        }

        #[tokio::test]
        async fn toolkit_guard_validates_slugs_queries_timeouts_overflow_and_field_errors() {
            use http_body_util::BodyExt;

            assert_eq!(toolkit_slug("/api/toolkits/camb-class/run", "/run"), Some("camb-class"));
            for bad in [
                "/api/toolkits/../run",
                "/api/toolkits/%2e%2e/run",
                "/api/toolkits/foo\\bar/run",
                "/api/toolkits/foo bar/run",
                "/api/toolkits/foo\nbar/run",
            ] {
                assert_eq!(toolkit_slug(bad, "/run"), None, "must reject {bad:?}");
            }

            let huge_mode = "a".repeat(128);
            let q = format!("engine_mode={huge_mode}&prefer_upstream=TRUE");
            assert_eq!(request_from_query(Some(&q)), json!({}));
            assert_eq!(
                request_from_query(Some("engine_mode=bad\nmode&prefer_upstream=false")),
                json!({"prefer_upstream": false})
            );

            assert_eq!(
                parse_worker_timeout(Some("999999999999"), 180),
                Duration::from_secs(MAX_WORKER_TIMEOUT_SECS)
            );
            assert_eq!(parse_worker_timeout(Some("0"), 180), Duration::from_secs(180));
            // The measured starts behind these two are in their doc comments.
            assert_eq!(COLD_START_TIMEOUT_SECS, 180);
            assert_eq!(super::super::cosmo_igm_upstream::PROBE_TIMEOUT, Duration::from_secs(20));
            assert_eq!(parse_worker_timeout(Some("bad"), 180), Duration::from_secs(180));
            assert_eq!(parse_worker_timeout(Some("45"), 180), Duration::from_secs(45));

            assert!(grossly_changed(1e306, 1e308, 10.0));
            assert!(grossly_changed(f64::NAN, 1.0, 10.0));
            assert!(grossly_changed(1.0, 1.0, f64::NAN));
            assert!(grossly_changed(1.0, 1.0, 0.0));
            assert!(!grossly_changed(0.0, 42.0, 10.0));

            let bad_key = format!("field_{}\n\x1b", "x".repeat(100));
            let resp = field_error(StatusCode::BAD_REQUEST, &bad_key, "bad value");
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let val: Value = serde_json::from_slice(&bytes).unwrap();
            let echoed = val["field"].as_str().unwrap();
            assert!(!echoed.contains('\n') && !echoed.contains('\x1b'));
            assert!(echoed.ends_with("..."));
            assert!(echoed.chars().count() <= 67);
        }
    }
}
