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

/// Bounded timeout for probing local Python / PyNeb availability. `import pyneb` alone took
/// 3.1-3.6 s on a loaded node (89C, 2026-12-04), so 3 s made the upstream path unreachable.
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
/// TTL for caching the local Python / PyNeb probe result.
const PROBE_CACHE_TTL: Duration = Duration::from_secs(60);
/// Bounded timeout for executing a local PyNeb `getCrossTemDen` call.
const RUN_TIMEOUT: Duration = Duration::from_secs(20);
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
}

#[derive(Debug, Clone)]
struct ProbeOutcome {
    probe: CachedProbe,
    /// False for transient outcomes (worker-pool busy, timeout) so they never poison `PROBE_CACHE`.
    cacheable: bool,
}

static PROBE_CACHE: OnceLock<Mutex<Option<(Instant, CachedProbe)>>> = OnceLock::new();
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

/// Execute a single bounded local probe of whether `pyneb` is importable.
async fn probe_local_pyneb_uncached(envs: Option<&crate::envs::EnvsManager>) -> ProbeOutcome {
    let (py_bin, group) = resolve_python_bin(envs);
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
                },
                cacheable: false,
            };
        }
    };

    let args: Vec<&str> = if group.is_some() {
        vec![
            "-I",
            "-c",
            "import pyneb as pn; print(getattr(pn, '__version__', 'installed'))",
        ]
    } else {
        vec![
            "-c",
            "import pyneb as pn; print(getattr(pn, '__version__', 'installed'))",
        ]
    };
    match run_bounded_command(
        &py_bin,
        &args,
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
            },
            cacheable: false,
        },
    }
}

async fn resolve_probe_with_cache<F, Fut>(
    cache: &Mutex<Option<(Instant, CachedProbe)>>,
    ttl: Duration,
    probe_fn: F,
) -> CachedProbe
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = ProbeOutcome>,
{
    let mut guard = cache.lock().await;
    if let Some((captured_at, ref cached)) = *guard {
        if captured_at.elapsed() < ttl {
            return cached.clone();
        }
    }
    let outcome = probe_fn().await;
    if outcome.cacheable {
        *guard = Some((Instant::now(), outcome.probe.clone()));
    }
    outcome.probe
}

/// Cached (`OnceLock` + TTL), bounded-timeout local Python `pyneb` probe.
/// Transient failures (worker-pool contention or probe timeout) are not cached so they
/// cannot poison `PROBE_CACHE` for 60 seconds.
async fn probe_local_pyneb_cached(envs: Option<&crate::envs::EnvsManager>) -> CachedProbe {
    let cache = PROBE_CACHE.get_or_init(|| Mutex::new(None));
    resolve_probe_with_cache(cache, PROBE_CACHE_TTL, || probe_local_pyneb_uncached(envs)).await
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
    let args = ["-c", PY_BRIDGE_SCRIPT, t_key, d_key, &t_arg, &d_arg];

    let output = run_bounded_command(
        py_bin,
        &args,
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

    let backend_pref = state.backends.mode_for("pyneb");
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
                match run_local_pyneb_cross_tem_den(py_bin, &req).await {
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
    async fn transient_probe_failure_does_not_poison_cache() {
        let cache = Mutex::new(None);
        let transient = resolve_probe_with_cache(&cache, PROBE_CACHE_TTL, || async {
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

        let healthy = resolve_probe_with_cache(&cache, PROBE_CACHE_TTL, || async {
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
                },
                cacheable: true,
            }
        })
        .await;
        assert!(healthy.status.available);
        assert!(cache.lock().await.is_some());

        // Subsequent call within TTL returns cached healthy result without invoking probe_fn.
        let cached = resolve_probe_with_cache(&cache, PROBE_CACHE_TTL, || async {
            panic!("cacheable probe should have been served from cache");
        })
        .await;
        assert!(cached.status.available);
        assert_eq!(cached.status.pyneb_version.as_deref(), Some("1.1.18"));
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
}
