//! Dual-Engine server API handlers for the PyNeb Nebular Diagnostics Studio.
//!
//! - `GET  /api/toolkits/pyneb/status`: cached, bounded-timeout local Python `pyneb` probe
//!   with no raw host filesystem path leakage.
//! - `POST /api/toolkits/pyneb/run`: runs the fast native 5-level Rust solver and, when
//!   `engine_mode == "external_pyneb"` and local `pyneb` is available, executes a bounded,
//!   concurrency-limited, injection-safe local `pyneb.Diagnostics().getCrossTemDen(...)` solve
//!   and recomputes all dependent two-zone temperatures, intersections, abundances, and script
//!   consistently (with clean auto-fallback to `native_rust`).

use std::ffi::OsStr;
use std::path::Path;
use std::process::{ExitStatus, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::pyneb_toolkit::{
    DensityDiagnostic, PynebEngineMode, PynebExternalEngineStatus, PynebToolkitRequest,
    TempDiagnostic, run_pyneb_toolkit, run_pyneb_toolkit_with_primary_override,
};
use crate::backends_api::BackendExecutionMode;
use crate::AppState;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::{Mutex, Semaphore};

/// Bounded timeout for probing local Python / PyNeb availability.
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);
/// Reads the installed version without importing: `import pyneb` takes 4 s warm and over 30 s the first
/// time on a node, so a probe that imported made the first Runs fall back to the built-in solver.
const PROBE_SCRIPT: &str = "import importlib.metadata as m, importlib.util as u, sys\nif u.find_spec('pyneb') is None: sys.exit(1)\ntry: print(m.version('pyneb'))\nexcept m.PackageNotFoundError: print('installed')";
/// TTL for caching the local Python / PyNeb probe result.
const PROBE_CACHE_TTL: Duration = Duration::from_secs(60);
/// Bounded timeout for executing a local PyNeb `getCrossTemDen` call.
const RUN_TIMEOUT: Duration = Duration::from_secs(180);
/// Maximum stdout bytes buffered for toolkit probe and PyNeb JSON bridge responses (64 KiB).
pub(crate) const TOOLKIT_PROBE_MAX_STDOUT_BYTES: usize = 64 * 1024;
/// Maximum concurrent local Python subprocesses to prevent fork exhaustion.
const MAX_CONCURRENT_SUBPROCESSES: usize = 2;
/// Maximum wait to acquire a local subprocess slot before falling back to native Rust.
const SEMAPHORE_WAIT: Duration = Duration::from_millis(1500);

#[derive(Debug)]
pub(crate) struct BoundedCommandOutput {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    pub stdout_truncated: bool,
    pub stderr: Vec<u8>,
}

#[derive(Debug)]
pub(crate) enum BoundedCommandError {
    Spawn(std::io::Error),
    Io(std::io::Error),
    Timeout,
}

async fn read_bounded_stream<R: tokio::io::AsyncRead + Unpin>(
    mut reader: R,
    limit: usize,
) -> Result<(Vec<u8>, bool), std::io::Error> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        let n = reader.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        let remaining = limit.saturating_sub(buf.len());
        if remaining > 0 {
            let take = n.min(remaining);
            buf.extend_from_slice(&chunk[..take]);
            if n > remaining {
                truncated = true;
            }
        } else {
            truncated = true;
        }
    }
    Ok((buf, truncated))
}

/// Spawn a subprocess with `stdin(null)`, `kill_on_drop(true)`, bounded async stdout/stderr
/// readers, and explicit `child.kill().await` + `child.wait().await` reaping on timeout.
/// Passing `max_stderr_bytes == 0` redirects stderr to `/dev/null`.
pub(crate) async fn run_bounded_command<P: AsRef<OsStr>, S: AsRef<OsStr>>(
    program: P,
    args: &[S],
    timeout: Duration,
    max_stdout_bytes: usize,
    max_stderr_bytes: usize,
) -> Result<BoundedCommandOutput, BoundedCommandError> {
    run_bounded_command_with_python_isolation(
        program,
        args,
        None,
        timeout,
        max_stdout_bytes,
        max_stderr_bytes,
    )
    .await
}

/// Variant of `run_bounded_command` that applies `envs::isolate_managed_python` when `group` is
/// `Some(...)` so managed venv interpreters cannot inherit host `PYTHONPATH` / user-site packages.
async fn run_bounded_command_with_python_isolation<P: AsRef<OsStr>, S: AsRef<OsStr>>(
    program: P,
    args: &[S],
    group: Option<&str>,
    timeout: Duration,
    max_stdout_bytes: usize,
    max_stderr_bytes: usize,
) -> Result<BoundedCommandOutput, BoundedCommandError> {
    let capture_stderr = max_stderr_bytes > 0;
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(if capture_stderr {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .kill_on_drop(true);
    crate::security::prepare_isolated_subprocess(&mut cmd);
    crate::envs::isolate_managed_python(&mut cmd, group);

    let mut child = cmd.spawn().map_err(BoundedCommandError::Spawn)?;
    let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());
    let stdout = child.stdout.take().ok_or_else(|| {
        BoundedCommandError::Io(std::io::Error::other("subprocess stdout pipe unavailable"))
    })?;
    let stderr = if capture_stderr {
        Some(child.stderr.take().ok_or_else(|| {
            BoundedCommandError::Io(std::io::Error::other("subprocess stderr pipe unavailable"))
        })?)
    } else {
        None
    };

    let run_fut = async {
        let stderr_fut = async {
            match stderr {
                Some(pipe) => read_bounded_stream(pipe, max_stderr_bytes).await,
                None => Ok((Vec::new(), false)),
            }
        };
        let (out_res, err_res, status_res) = tokio::join!(
            read_bounded_stream(stdout, max_stdout_bytes),
            stderr_fut,
            child.wait()
        );
        let (stdout_bytes, stdout_truncated) = out_res.map_err(BoundedCommandError::Io)?;
        let (stderr_bytes, _stderr_truncated) = err_res.map_err(BoundedCommandError::Io)?;
        let status = status_res.map_err(BoundedCommandError::Io)?;
        Ok::<_, BoundedCommandError>(BoundedCommandOutput {
            status,
            stdout: stdout_bytes,
            stdout_truncated,
            stderr: stderr_bytes,
        })
    };

    match tokio::time::timeout(timeout, run_fut).await {
        Ok(res) => {
            pg_guard.disarm();
            res
        }
        Err(_) => {
            pg_guard.kill_now();
            let _ = child.kill().await;
            let _ = child.wait().await;
            pg_guard.disarm();
            Err(BoundedCommandError::Timeout)
        }
    }
}

#[derive(Debug, Clone)]
struct CachedProbe {
    status: PynebExternalEngineStatus,
    /// Internal executable path/name kept server-side only (never exposed in HTTP JSON).
    internal_bin: Option<String>,
    /// Managed env group (e.g. `Some("cgm")`) if `internal_bin` came from `EnvsManager`.
    group: Option<&'static str>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ProbeCacheKey {
    py_bin: String,
    group: Option<&'static str>,
}

#[derive(Debug, Clone)]
struct ProbeOutcome {
    probe: CachedProbe,
    /// False for transient outcomes (worker-pool busy, timeout) so they never poison `PROBE_CACHE`.
    cacheable: bool,
}

static PROBE_CACHE: OnceLock<Mutex<Option<(Instant, ProbeCacheKey, CachedProbe)>>> = OnceLock::new();
static SUBPROCESS_SEMAPHORE: OnceLock<Semaphore> = OnceLock::new();

fn subprocess_semaphore() -> &'static Semaphore {
    SUBPROCESS_SEMAPHORE.get_or_init(|| Semaphore::new(MAX_CONCURRENT_SUBPROCESSES))
}

fn resolve_python_bin(envs: Option<&crate::envs::EnvsManager>) -> (String, Option<&'static str>) {
    if let Some(mgr) = envs {
        mgr.toolkit_python("pyneb", crate::resolve_python_executable)
    } else {
        (crate::resolve_python_executable(), None)
    }
}

/// Strip directory components so no raw host filesystem path is leaked in API responses.
fn sanitize_executable_label(raw: &str) -> String {
    let base = Path::new(raw)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("python3");
    let cleaned: String = base
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .take(32)
        .collect();
    if cleaned.is_empty() {
        "python3".to_string()
    } else {
        cleaned
    }
}

/// Execute a single bounded local probe of whether `pyneb` is importable for a resolved
/// `(py_bin, group)` pair.
async fn probe_local_pyneb_uncached_for(py_bin: String, group: Option<&'static str>) -> ProbeOutcome {
    let py_label = sanitize_executable_label(&py_bin);

    let _permit = match tokio::time::timeout(SEMAPHORE_WAIT, subprocess_semaphore().acquire()).await
    {
        Ok(Ok(permit)) => permit,
        _ => {
            return ProbeOutcome {
                probe: CachedProbe {
                    status: PynebExternalEngineStatus {
                        available: false,
                        python_executable: Some(py_label),
                        pyneb_version: None,
                        default_engine: "native_rust".to_string(),
                        message:
                            "Local PyNeb probe skipped while worker pool is busy; using native 5-level Rust solver."
                                .to_string(),
                    },
                    internal_bin: None,
                    group,
                },
                cacheable: false,
            };
        }
    };

    let mut args: Vec<&str> = if group.is_some() { vec!["-I"] } else { vec![] };
    args.extend(["-c", PROBE_SCRIPT]);
    match run_bounded_command_with_python_isolation(
        &py_bin,
        &args,
        group,
        PROBE_TIMEOUT,
        TOOLKIT_PROBE_MAX_STDOUT_BYTES,
        0,
    )
    .await
    {
        Ok(out) if out.status.success() && !out.stdout_truncated => {
            let ver = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let version = if ver.is_empty() {
                "installed".to_string()
            } else {
                ver.chars().take(32).collect()
            };
            ProbeOutcome {
                probe: CachedProbe {
                    status: PynebExternalEngineStatus {
                        available: true,
                        python_executable: Some(py_label),
                        pyneb_version: Some(version.clone()),
                        default_engine: "native_rust".to_string(),
                        message: format!(
                            "Local PyNeb {version} detected; both Native Rust and External PyNeb engines are ready."
                        ),
                    },
                    internal_bin: Some(py_bin),
                    group,
                },
                cacheable: true,
            }
        }
        Ok(_) => ProbeOutcome {
            probe: CachedProbe {
                status: PynebExternalEngineStatus {
                    available: false,
                    python_executable: Some(py_label),
                    pyneb_version: None,
                    default_engine: "native_rust".to_string(),
                    message:
                        "Local Python pyneb package is not installed; using native 5-level Rust solver."
                            .to_string(),
                },
                internal_bin: None,
                group,
            },
            cacheable: true,
        },
        Err(BoundedCommandError::Spawn(_)) => ProbeOutcome {
            probe: CachedProbe {
                status: PynebExternalEngineStatus {
                    available: false,
                    python_executable: None,
                    pyneb_version: None,
                    default_engine: "native_rust".to_string(),
                    message: "Local Python runtime not found; using native 5-level Rust solver."
                        .to_string(),
                },
                internal_bin: None,
                group,
            },
            cacheable: true,
        },
        Err(BoundedCommandError::Timeout) | Err(BoundedCommandError::Io(_)) => ProbeOutcome {
            probe: CachedProbe {
                status: PynebExternalEngineStatus {
                    available: false,
                    python_executable: Some(py_label),
                    pyneb_version: None,
                    default_engine: "native_rust".to_string(),
                    message: "Local PyNeb probe timed out; using native 5-level Rust solver."
                        .to_string(),
                },
                internal_bin: None,
                group,
            },
            cacheable: false,
        },
    }
}

async fn resolve_probe_with_cache<F, Fut>(
    cache: &Mutex<Option<(Instant, ProbeCacheKey, CachedProbe)>>,
    ttl: Duration,
    key: ProbeCacheKey,
    probe_fn: F,
) -> CachedProbe
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = ProbeOutcome>,
{
    let mut guard = cache.lock().await;
    if let Some((captured_at, ref cached_key, ref cached)) = *guard {
        if captured_at.elapsed() < ttl && *cached_key == key {
            return cached.clone();
        }
    }
    let outcome = probe_fn().await;
    if outcome.cacheable {
        *guard = Some((Instant::now(), key, outcome.probe.clone()));
    }
    outcome.probe
}

/// Cached (`OnceLock` + TTL), bounded-timeout local Python `pyneb` probe, keyed on the resolved
/// `(py_bin, group)` so `EnvsManager` installs/removals invalidate the cache immediately.
/// Transient failures (worker-pool contention or probe timeout) are not cached so they
/// cannot poison `PROBE_CACHE` for 60 seconds.
async fn probe_local_pyneb_cached(envs: Option<&crate::envs::EnvsManager>) -> CachedProbe {
    let (py_bin, group) = resolve_python_bin(envs);
    let key = ProbeCacheKey {
        py_bin: py_bin.clone(),
        group,
    };
    let cache = PROBE_CACHE.get_or_init(|| Mutex::new(None));
    resolve_probe_with_cache(cache, PROBE_CACHE_TTL, key, || {
        probe_local_pyneb_uncached_for(py_bin, group)
    })
    .await
}

/// Probe whether `pyneb` is importable in the local Python environment (cached with TTL).
/// Strictly local subprocess with fixed code and short timeout (zero network/SSRF).
pub async fn probe_local_pyneb() -> PynebExternalEngineStatus {
    probe_local_pyneb_cached(None).await.status
}

/// Clamp temperature and density diagnostic ratios identically to the native Rust solver
/// (`cgs_core::pyneb_toolkit::run_pyneb_toolkit_with_primary_override`).
fn clamped_pyneb_cross_tem_den_ratios(req: &PynebToolkitRequest) -> Result<(f64, f64), String> {
    let raw_t = match req.primary_temp_diag {
        TempDiagnostic::Oiii4363_5007 => req.ratio_o3_4363_5007,
        TempDiagnostic::Nii5755_6584 => req.ratio_n2_5755_6584,
    };
    let raw_d = match req.primary_density_diag {
        DensityDiagnostic::Sii6716_6731 => req.ratio_s2_6716_6731,
        DensityDiagnostic::Oii3729_3726 => req.ratio_o2_3729_3726,
        DensityDiagnostic::Ariv4711_4740 => req.ratio_ar4_4711_4740,
    };
    if !raw_t.is_finite() || raw_t <= 0.0 || !raw_d.is_finite() || raw_d <= 0.0 {
        return Err("Non-finite diagnostic ratio passed to local PyNeb bridge.".to_string());
    }
    let t_val = raw_t.clamp(1e-5, 1.0);
    let d_val = match req.primary_density_diag {
        DensityDiagnostic::Sii6716_6731 => 1.0 / raw_d.clamp(0.1, 2.0),
        DensityDiagnostic::Oii3729_3726 => 1.0 / raw_d.clamp(0.1, 2.0),
        DensityDiagnostic::Ariv4711_4740 => 1.0 / raw_d.clamp(0.05, 2.0),
    };
    Ok((t_val, d_val))
}

/// Run a bounded, concurrency-limited local `pyneb.Diagnostics().getCrossTemDen` call using
/// strictly validated CLI arguments (zero shell interpolation, zero user code execution).
async fn run_local_pyneb_cross_tem_den(
    py_bin: &str,
    group: Option<&str>,
    req: &PynebToolkitRequest,
) -> Result<(f64, f64), String> {
    let t_key = req.primary_temp_diag.pyneb_key();
    let d_key = req.primary_density_diag.pyneb_key();
    let (t_val, d_val) = clamped_pyneb_cross_tem_den_ratios(req)?;

    let _permit = tokio::time::timeout(SEMAPHORE_WAIT, subprocess_semaphore().acquire())
        .await
        .map_err(|_| "Local PyNeb worker pool is busy.".to_string())?
        .map_err(|_| "Local PyNeb worker pool unavailable.".to_string())?;

    const PY_BRIDGE_SCRIPT: &str = concat!(
        "import json, math, sys\n",
        "_out = sys.stdout\n",
        "sys.stdout = sys.stderr\n",
        "import pyneb as pn\n",
        "diags = pn.Diagnostics()\n",
        "tem, den = diags.getCrossTemDen(sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4]))\n",
        "tem_f, den_f = float(tem), float(den)\n",
        "if not (math.isfinite(tem_f) and math.isfinite(den_f) and tem_f > 0 and den_f > 0):\n",
        "    raise ValueError('Non-finite PyNeb solution')\n",
        "_out.write(json.dumps({'te_k': tem_f, 'ne_cm3': den_f}, allow_nan=False) + '\\n')\n",
        "_out.flush()\n"
    );

    let t_arg = format!("{t_val:.8}");
    let d_arg = format!("{d_val:.8}");
    let mut args = Vec::with_capacity(7);
    if group.is_some() {
        args.push("-I");
    }
    args.extend(["-c", PY_BRIDGE_SCRIPT, t_key, d_key, &t_arg, &d_arg]);

    let output = run_bounded_command_with_python_isolation(
        py_bin,
        &args,
        group,
        RUN_TIMEOUT,
        TOOLKIT_PROBE_MAX_STDOUT_BYTES,
        0,
    )
    .await
    .map_err(|err| match err {
        BoundedCommandError::Timeout => "Local PyNeb execution timed out.".to_string(),
        BoundedCommandError::Spawn(_) => "Failed to launch local Python runtime.".to_string(),
        BoundedCommandError::Io(_) => "Failed reading output from local PyNeb bridge.".to_string(),
    })?;

    if output.stdout_truncated {
        return Err("Local PyNeb bridge output exceeded maximum allowed size.".to_string());
    }
    if !output.status.success() {
        return Err("Local PyNeb bridge exited with non-zero status.".to_string());
    }

    #[derive(serde::Deserialize)]
    struct BridgeOut {
        te_k: f64,
        ne_cm3: f64,
    }

    let parsed: BridgeOut = serde_json::from_slice(&output.stdout)
        .map_err(|_| "Invalid JSON output from local PyNeb bridge.".to_string())?;
    if !parsed.te_k.is_finite()
        || !parsed.ne_cm3.is_finite()
        || parsed.te_k <= 0.0
        || parsed.ne_cm3 <= 0.0
    {
        return Err("Local PyNeb returned non-finite (Te, ne).".to_string());
    }
    Ok((parsed.te_k, parsed.ne_cm3))
}

/// Handler for `GET /api/toolkits/pyneb/status`.
pub async fn pyneb_toolkit_status_handler(
    State(state): State<AppState>,
) -> Json<PynebExternalEngineStatus> {
    Json(probe_local_pyneb_cached(Some(&state.envs)).await.status)
}

fn validate_pyneb_request(req: &PynebToolkitRequest) -> Result<(), String> {
    if !PynebToolkitRequest::is_known_preset(&req.preset) {
        return Err(format!(
            "Unknown PyNeb preset '{}'; expected one of: orion, izw18, ngc7027, m101_ngc5471, custom",
            req.preset
        ));
    }
    let ratios = [
        ("ratio_o3_4363_5007", req.ratio_o3_4363_5007),
        ("ratio_n2_5755_6584", req.ratio_n2_5755_6584),
        ("ratio_s2_6716_6731", req.ratio_s2_6716_6731),
        ("ratio_o2_3729_3726", req.ratio_o2_3729_3726),
        ("ratio_ar4_4711_4740", req.ratio_ar4_4711_4740),
    ];
    for (name, val) in ratios {
        if !val.is_finite() || val <= 0.0 {
            return Err(format!(
                "Diagnostic line ratio '{name}' must be a finite positive number (> 0), got {val}"
            ));
        }
    }
    let fluxes = [
        ("flux_o3_5007_hb", req.flux_o3_5007_hb),
        ("flux_o2_3727_hb", req.flux_o2_3727_hb),
        ("flux_n2_6584_hb", req.flux_n2_6584_hb),
        ("flux_s2_6724_hb", req.flux_s2_6724_hb),
        ("flux_he2_4686_hb", req.flux_he2_4686_hb),
    ];
    for (name, val) in fluxes {
        if !val.is_finite() || val < 0.0 {
            return Err(format!(
                "Line intensity '{name}' must be a finite non-negative number (>= 0), got {val}"
            ));
        }
    }
    Ok(())
}

/// Handler for `POST /api/toolkits/pyneb/run`.
pub async fn pyneb_toolkit_run_handler(
    State(state): State<AppState>,
    Json(req): Json<PynebToolkitRequest>,
) -> Response {
    if let Err(msg) = validate_pyneb_request(&req) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response();
    }
    let req_native = req.clone();
    let mut response = match tokio::task::spawn_blocking(move || run_pyneb_toolkit(&req_native))
        .await
    {
        Ok(res) => res,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("PyNeb toolkit worker failed: {e}") })),
            )
                .into_response();
        }
    };

    let backend_pref = crate::toolkit_guard::backend_mode(&state, "pyneb");
    let use_external = match backend_pref {
        BackendExecutionMode::Preview => false,
        BackendExecutionMode::Upstream => true,
        BackendExecutionMode::Auto => req.engine_mode == PynebEngineMode::ExternalPyneb,
    };

    if backend_pref == BackendExecutionMode::Preview
        && req.engine_mode == PynebEngineMode::ExternalPyneb
    {
        response.external_engine_note = Some(
            "Scientific Backends preference for pyneb is set to Fast Preview; ran native 5-level Rust solver."
                .to_string(),
        );
    }

    if use_external {
        let probe = probe_local_pyneb_cached(Some(&state.envs)).await;
        if probe.status.available {
            if let Some(py_bin) = probe.internal_bin.as_deref() {
                match run_local_pyneb_cross_tem_den(py_bin, probe.group, &req).await {
                    Ok((ext_te, ext_ne)) => {
                        let native_te = response.te_primary_k;
                        let native_ne = response.ne_primary_cm3;
                        let req_ext = req.clone();
                        let mut ext_response = match tokio::task::spawn_blocking(move || {
                            run_pyneb_toolkit_with_primary_override(&req_ext, Some((ext_te, ext_ne)))
                        })
                        .await
                        {
                            Ok(res) => res,
                            Err(e) => {
                                return (
                                    StatusCode::INTERNAL_SERVER_ERROR,
                                    Json(serde_json::json!({
                                        "error": format!("PyNeb external override worker failed: {e}")
                                    })),
                                )
                                    .into_response();
                            }
                        };
                        ext_response.engine_used = "external_pyneb".to_string();
                        ext_response.upstream_version = probe.status.pyneb_version.clone();
                        let ver = probe.status.pyneb_version.as_deref().unwrap_or("local");
                        ext_response.external_engine_note = Some(format!(
                            "Solved primary intersection via local PyNeb {ver} and recomputed dependent abundances (native Rust delta: dTe = {:+.0} K, dne = {:+.0} cm^-3).",
                            ext_response.te_primary_k - native_te,
                            ext_response.ne_primary_cm3 - native_ne,
                        ));
                        response = ext_response;
                    }
                    Err(reason) => {
                        response.external_engine_note = Some(format!(
                            "{reason} Fell back to native 5-level Rust solver."
                        ));
                    }
                }
            }
        } else {
            response.external_engine_note = Some(probe.status.message);
        }
    }

    (StatusCode::OK, Json(response)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_executable_label_strips_host_filesystem_paths() {
        assert_eq!(sanitize_executable_label("/usr/bin/python3.11"), "python3.11");
        assert_eq!(
            sanitize_executable_label("/home/alice/.venv/bin/python3"),
            "python3"
        );
        assert_eq!(sanitize_executable_label("python3"), "python3");
        assert_eq!(sanitize_executable_label(""), "python3");
    }

    #[tokio::test]
    async fn probe_reads_the_version_without_importing_the_package() {
        let dir = crate::test_temp::unique_test_dir("pyneb-probe-no-import");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("pyneb.py"), "raise SystemExit('imported')\n").unwrap();
        let info = dir.join("pyneb-9.9.9.dist-info");
        std::fs::create_dir_all(&info).unwrap();
        std::fs::write(info.join("METADATA"), "Metadata-Version: 2.1\nName: pyneb\nVersion: 9.9.9\n").unwrap();
        let script = format!("import sys; sys.path.insert(0, {:?})\n{PROBE_SCRIPT}", dir.to_str().unwrap());
        let python = crate::resolve_python_executable();
        let run = |s: String| {
            let python = python.clone();
            async move { run_bounded_command(&python, &["-c", s.as_str()], PROBE_TIMEOUT, 4096, 4096).await.unwrap() }
        };
        let out = run(script.clone()).await;
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "9.9.9", "{}", String::from_utf8_lossy(&out.stderr));
        let missing = run(script.replace("pyneb", "pyneb_nosuchpackage")).await;
        assert!(!missing.status.success());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn transient_probe_failure_does_not_poison_cache() {
        let cache = Mutex::new(None);
        let key = ProbeCacheKey {
            py_bin: "python3".to_string(),
            group: None,
        };
        let transient = resolve_probe_with_cache(&cache, PROBE_CACHE_TTL, key.clone(), || async {
            ProbeOutcome {
                probe: CachedProbe {
                    status: PynebExternalEngineStatus {
                        available: false,
                        python_executable: Some("python3".to_string()),
                        pyneb_version: None,
                        default_engine: "native_rust".to_string(),
                        message: "Local PyNeb probe skipped while worker pool is busy".to_string(),
                    },
                    internal_bin: None,
                    group: None,
                },
                cacheable: false,
            }
        })
        .await;
        assert!(!transient.status.available);
        assert!(
            cache.lock().await.is_none(),
            "transient busy/timeout probe must not populate PROBE_CACHE"
        );

        let healthy = resolve_probe_with_cache(&cache, PROBE_CACHE_TTL, key.clone(), || async {
            ProbeOutcome {
                probe: CachedProbe {
                    status: PynebExternalEngineStatus {
                        available: true,
                        python_executable: Some("python3".to_string()),
                        pyneb_version: Some("1.1.18".to_string()),
                        default_engine: "native_rust".to_string(),
                        message: "ready".to_string(),
                    },
                    internal_bin: Some("python3".to_string()),
                    group: None,
                },
                cacheable: true,
            }
        })
        .await;
        assert!(healthy.status.available);
        assert!(cache.lock().await.is_some());

        // Subsequent call within TTL and same key returns cached healthy result without invoking probe_fn.
        let cached = resolve_probe_with_cache(&cache, PROBE_CACHE_TTL, key, || async {
            panic!("cacheable probe should have been served from cache");
        })
        .await;
        assert!(cached.status.available);
        assert_eq!(cached.status.pyneb_version.as_deref(), Some("1.1.18"));
    }

    #[tokio::test]
    async fn probe_cache_invalidates_when_resolved_python_or_group_changes() {
        let cache = Mutex::new(None);
        let host_key = ProbeCacheKey {
            py_bin: "/usr/bin/python3".to_string(),
            group: None,
        };
        let cgm_key = ProbeCacheKey {
            py_bin: "/tmp/envs/cgm/bin/python".to_string(),
            group: Some("cgm"),
        };

        let first = resolve_probe_with_cache(&cache, PROBE_CACHE_TTL, host_key.clone(), || async {
            ProbeOutcome {
                probe: CachedProbe {
                    status: PynebExternalEngineStatus {
                        available: false,
                        python_executable: Some("python3".to_string()),
                        pyneb_version: None,
                        default_engine: "native_rust".to_string(),
                        message: "not installed on host".to_string(),
                    },
                    internal_bin: None,
                    group: None,
                },
                cacheable: true,
            }
        })
        .await;
        assert!(!first.status.available);

        // Switching to a managed cgm env must immediately invalidate the host cache entry.
        let managed = resolve_probe_with_cache(&cache, PROBE_CACHE_TTL, cgm_key.clone(), || async {
            ProbeOutcome {
                probe: CachedProbe {
                    status: PynebExternalEngineStatus {
                        available: true,
                        python_executable: Some("python".to_string()),
                        pyneb_version: Some("1.1.24".to_string()),
                        default_engine: "native_rust".to_string(),
                        message: "managed cgm pyneb ready".to_string(),
                    },
                    internal_bin: Some("/tmp/envs/cgm/bin/python".to_string()),
                    group: Some("cgm"),
                },
                cacheable: true,
            }
        })
        .await;
        assert!(managed.status.available);
        assert_eq!(managed.group, Some("cgm"));
        assert_eq!(managed.status.pyneb_version.as_deref(), Some("1.1.24"));

        // Removing the managed cgm env (falling back to host_key) must invalidate again.
        let removed = resolve_probe_with_cache(&cache, PROBE_CACHE_TTL, host_key, || async {
            ProbeOutcome {
                probe: CachedProbe {
                    status: PynebExternalEngineStatus {
                        available: false,
                        python_executable: Some("python3".to_string()),
                        pyneb_version: None,
                        default_engine: "native_rust".to_string(),
                        message: "removed".to_string(),
                    },
                    internal_bin: None,
                    group: None,
                },
                cacheable: true,
            }
        })
        .await;
        assert!(!removed.status.available);
        assert_eq!(removed.group, None);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn run_local_pyneb_cross_tem_den_passes_isolated_flag_and_parses_bridge_json() {
        use std::os::unix::fs::PermissionsExt;

        let dir = crate::test_temp::unique_test_dir("cgs-r26-pyneb-mock-bridge");
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let mock_py = dir.join("mock_python.py");
        let script = r#"#!/usr/bin/env python3
import json, os, sys

# Expect: -I -c <PY_BRIDGE_SCRIPT> <t_key> <d_key> <t_val> <d_val>
assert sys.argv[1] == "-I", f"expected -I for managed env, got {sys.argv}"
assert sys.argv[2] == "-c", f"expected -c, got {sys.argv}"
assert os.environ.get("PYTHONNOUSERSITE") == "1", "expected PYTHONNOUSERSITE=1"
assert "PYTHONPATH" not in os.environ, "expected PYTHONPATH removed"
t_key, d_key = sys.argv[4], sys.argv[5]
t_val, d_val = float(sys.argv[6]), float(sys.argv[7])
assert t_key == "[OIII] 4363/5007", f"unexpected t_key {t_key}"
assert d_key == "[ArIV] 4740/4711", f"unexpected d_key {d_key}"
assert abs(t_val - 0.0175) < 1e-6, f"unexpected t_val {t_val}"
assert abs(d_val - (1.0 / 0.58)) < 1e-5, f"unexpected d_val {d_val}"
sys.stdout.write(json.dumps({"te_k": 14320.5, "ne_cm3": 42500.0}) + "\n")
"#;
        std::fs::write(&mock_py, script).expect("write mock python");
        let mut perms = std::fs::metadata(&mock_py).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&mock_py, perms).unwrap();

        let req = PynebToolkitRequest::preset("ngc7027");
        let (te, ne) = run_local_pyneb_cross_tem_den(
            mock_py.to_str().unwrap(),
            Some("cgm"),
            &req,
        )
        .await
        .expect("mock isolated PyNeb bridge should succeed");
        assert!((te - 14_320.5).abs() < 1e-6);
        assert!((ne - 42_500.0).abs() < 1e-6);
    }

    #[tokio::test]
    async fn run_bounded_command_enforces_stdout_cap_and_timeout() {
        let out = run_bounded_command(
            "python3",
            &["-c", "print('A' * 4096)"],
            Duration::from_secs(3),
            128,
            0,
        )
        .await
        .expect("bounded python stdout command should succeed");
        assert!(out.status.success());
        assert_eq!(out.stdout.len(), 128);
        assert!(out.stdout_truncated);

        let err = run_bounded_command(
            "python3",
            &["-c", "import time; time.sleep(5)"],
            Duration::from_millis(120),
            1024,
            0,
        )
        .await
        .expect_err("hung subprocess must time out and be killed");
        assert!(matches!(err, BoundedCommandError::Timeout));
    }

    #[test]
    fn pyneb_cross_tem_den_ratios_clamp_temperature_ratio_to_native_bounds() {
        let high = PynebToolkitRequest {
            primary_temp_diag: TempDiagnostic::Oiii4363_5007,
            ratio_o3_4363_5007: 2.5,
            ..Default::default()
        };
        let (t_high, _) =
            clamped_pyneb_cross_tem_den_ratios(&high).expect("finite positive ratio should clamp");
        assert!((t_high - 1.0).abs() < 1e-12);

        let low = PynebToolkitRequest {
            primary_temp_diag: TempDiagnostic::Nii5755_6584,
            ratio_n2_5755_6584: 1e-8,
            ..Default::default()
        };
        let (t_low, _) =
            clamped_pyneb_cross_tem_den_ratios(&low).expect("small positive ratio should clamp");
        assert!((t_low - 1e-5).abs() < 1e-12);

        let mut bad = PynebToolkitRequest {
            ratio_o3_4363_5007: f64::NAN,
            ..Default::default()
        };
        assert!(clamped_pyneb_cross_tem_den_ratios(&bad).is_err());

        bad.ratio_o3_4363_5007 = -0.01;
        assert!(clamped_pyneb_cross_tem_den_ratios(&bad).is_err());
    }

    #[tokio::test]
    async fn pyneb_run_handler_rejects_invalid_ratios_and_fluxes_with_400() {
        use axum::body::Body;
        use axum::http::Request;
        use tower::ServiceExt;

        let state = crate::AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w72e-pyneb-test"),
        );
        let app = crate::build_router(state);

        for bad_body in [
            r#"{"preset": "not_a_real_nebula"}"#,
            r#"{"ratio_o3_4363_5007": 0.0}"#,
            r#"{"ratio_n2_5755_6584": -0.02}"#,
            r#"{"ratio_s2_6716_6731": -1.0}"#,
            r#"{"ratio_o2_3729_3726": 0.0}"#,
            r#"{"ratio_ar4_4711_4740": -0.5}"#,
            r#"{"flux_o3_5007_hb": -1.0}"#,
            r#"{"flux_he2_4686_hb": -0.1}"#,
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/pyneb/run")
                        .header("content-type", "application/json")
                        .body(Body::from(bad_body))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for body {bad_body}"
            );
        }
    }

    #[tokio::test]
    async fn pyneb_run_handler_applies_partial_preset_and_backend_execution_modes() {
        use axum::body::Body;
        use axum::http::Request;
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let state = crate::AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-r26-pyneb-preset-modes"),
        );
        let app = crate::build_router(state.clone());

        // 1. Partial preset payload {"preset": "izw18"} must use I Zw 18 physics (Te > 15,000 K)
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/pyneb/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset": "izw18"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: cgs_core::pyneb_toolkit::PynebToolkitResponse =
            serde_json::from_slice(&bytes).unwrap();
        assert_eq!(parsed.preset, "izw18");
        assert!(
            parsed.te_primary_k > 15_000.0,
            "expected I Zw 18 Te > 15,000 K, got {}",
            parsed.te_primary_k
        );

        // 2. BackendExecutionMode::Preview overrides engine_mode: external_pyneb
        let set_preview = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"id": "pyneb", "mode": "preview"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(set_preview.status(), StatusCode::OK);
        let resp_preview = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/pyneb/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset": "orion", "engine_mode": "external_pyneb"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_preview.status(), StatusCode::OK);
        let bytes_preview = resp_preview.into_body().collect().await.unwrap().to_bytes();
        let parsed_preview: cgs_core::pyneb_toolkit::PynebToolkitResponse =
            serde_json::from_slice(&bytes_preview).unwrap();
        assert_eq!(parsed_preview.engine_used, "native_rust");
        assert!(
            parsed_preview
                .external_engine_note
                .as_deref()
                .unwrap_or("")
                .contains("Fast Preview"),
            "Preview mode should explain Fast Preview override"
        );

        // 3. BackendExecutionMode::Upstream forces upstream probe/attempt even when engine_mode is native_rust
        let set_upstream = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"id": "pyneb", "mode": "upstream"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(set_upstream.status(), StatusCode::OK);
        let resp_upstream = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/pyneb/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset": "orion", "engine_mode": "native_rust"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        // PyNeb is there: upstream. It is not: an error that names it, never a native answer.
        let upstream_status = resp_upstream.status();
        let bytes_upstream = resp_upstream.into_body().collect().await.unwrap().to_bytes();
        let up: serde_json::Value = serde_json::from_slice(&bytes_upstream).unwrap();
        if upstream_status == StatusCode::OK {
            assert_eq!(up["engine_provenance"]["kind"], "upstream", "{up}");
        } else {
            assert_eq!(upstream_status, StatusCode::SERVICE_UNAVAILABLE);
            assert!(up["error"].as_str().unwrap().contains("pyneb"), "{up}");
        }

        // 4. Reset to auto and verify prefer_upstream: true and engine_mode: "upstream" are accepted (never 422)
        let _ = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"id": "pyneb", "mode": "auto"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        for body in [
            r#"{"preset": "orion", "prefer_upstream": true}"#,
            r#"{"preset": "orion", "prefer_upstream": true, "engine_mode": "upstream"}"#,
        ] {
            let r = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/pyneb/run")
                        .header("content-type", "application/json")
                        .body(Body::from(body))
                        .unwrap(),
                )
                .await
                .unwrap();
            if body.contains("engine_mode") && r.status() == StatusCode::SERVICE_UNAVAILABLE {
                continue; // upstream insisted on and PyNeb is not installed here
            }
            assert_eq!(r.status(), StatusCode::OK, "expected 200 for {body}");
            let bytes = r.into_body().collect().await.unwrap().to_bytes();
            let parsed: cgs_core::pyneb_toolkit::PynebToolkitResponse =
                serde_json::from_slice(&bytes).unwrap();
            assert!(
                parsed.external_engine_note.is_some(),
                "prefer_upstream request {body} must attempt PyNeb or explain fallback"
            );
        }
    }
}
