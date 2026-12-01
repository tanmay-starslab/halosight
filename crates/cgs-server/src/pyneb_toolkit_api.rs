//! Dual-Engine server API handlers for the PyNeb Nebular Diagnostics Studio.
//!
//! - `GET  /api/toolkits/pyneb/status`: cached, bounded-timeout local Python `pyneb` probe
//!   with no raw host filesystem path leakage.
//! - `POST /api/toolkits/pyneb/run`: runs the fast native 5-level Rust solver and, when
//!   `engine_mode == "external_pyneb"` and local `pyneb` is available, executes a bounded,
//!   concurrency-limited, injection-safe local `pyneb.Diagnostics().getCrossTemDen(...)` solve
//!   and recomputes all dependent two-zone temperatures, intersections, abundances, and script
//!   consistently (with clean auto-fallback to `native_rust`).

use std::path::Path;
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use axum::Json;
use cgs_core::pyneb_toolkit::{
    DensityDiagnostic, PynebEngineMode, PynebExternalEngineStatus, PynebToolkitRequest,
    PynebToolkitResponse, TempDiagnostic, run_pyneb_toolkit,
    run_pyneb_toolkit_with_primary_override,
};
use tokio::process::Command;
use tokio::sync::{Mutex, Semaphore};

/// Bounded timeout for probing local Python / PyNeb availability (<= 3s).
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
/// TTL for caching the local Python / PyNeb probe result.
const PROBE_CACHE_TTL: Duration = Duration::from_secs(60);
/// Bounded timeout for executing a local PyNeb `getCrossTemDen` call.
const RUN_TIMEOUT: Duration = Duration::from_secs(6);
/// Maximum concurrent local Python subprocesses to prevent fork exhaustion.
const MAX_CONCURRENT_SUBPROCESSES: usize = 2;
/// Maximum wait to acquire a local subprocess slot before falling back to native Rust.
const SEMAPHORE_WAIT: Duration = Duration::from_millis(1500);

#[derive(Debug, Clone)]
struct CachedProbe {
    status: PynebExternalEngineStatus,
    /// Internal executable path/name kept server-side only (never exposed in HTTP JSON).
    internal_bin: Option<String>,
}

static PROBE_CACHE: OnceLock<Mutex<Option<(Instant, CachedProbe)>>> = OnceLock::new();
static SUBPROCESS_SEMAPHORE: OnceLock<Semaphore> = OnceLock::new();

fn subprocess_semaphore() -> &'static Semaphore {
    SUBPROCESS_SEMAPHORE.get_or_init(|| Semaphore::new(MAX_CONCURRENT_SUBPROCESSES))
}

fn resolve_python_bin() -> String {
    if let Ok(py) = std::env::var("CGS_PYTHON") {
        let trimmed = py.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    "python3".to_string()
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
async fn probe_local_pyneb_uncached() -> CachedProbe {
    let py_bin = resolve_python_bin();
    let py_label = sanitize_executable_label(&py_bin);

    let _permit = match tokio::time::timeout(SEMAPHORE_WAIT, subprocess_semaphore().acquire()).await
    {
        Ok(Ok(permit)) => permit,
        _ => {
            return CachedProbe {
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
            };
        }
    };

    let mut cmd = Command::new(&py_bin);
    cmd.args([
        "-c",
        "import pyneb as pn; print(getattr(pn, '__version__', 'installed'))",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null())
    .kill_on_drop(true);

    match tokio::time::timeout(PROBE_TIMEOUT, cmd.output()).await {
        Ok(Ok(out)) if out.status.success() => {
            let ver = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let version = if ver.is_empty() {
                "installed".to_string()
            } else {
                ver.chars().take(32).collect()
            };
            CachedProbe {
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
            }
        }
        Ok(Ok(_)) => CachedProbe {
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
        Ok(Err(_)) => CachedProbe {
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
        Err(_) => CachedProbe {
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
    }
}

/// Cached (`OnceLock` + TTL), bounded-timeout local Python `pyneb` probe.
async fn probe_local_pyneb_cached() -> CachedProbe {
    let cache = PROBE_CACHE.get_or_init(|| Mutex::new(None));
    let mut guard = cache.lock().await;
    if let Some((captured_at, ref cached)) = *guard {
        if captured_at.elapsed() < PROBE_CACHE_TTL {
            return cached.clone();
        }
    }
    let fresh = probe_local_pyneb_uncached().await;
    *guard = Some((Instant::now(), fresh.clone()));
    fresh
}

/// Probe whether `pyneb` is importable in the local Python environment (cached with TTL).
/// Strictly local subprocess with fixed code and short timeout (zero network/SSRF).
pub async fn probe_local_pyneb() -> PynebExternalEngineStatus {
    probe_local_pyneb_cached().await.status
}

/// Run a bounded, concurrency-limited local `pyneb.Diagnostics().getCrossTemDen` call using
/// strictly validated CLI arguments (zero shell interpolation, zero user code execution).
async fn run_local_pyneb_cross_tem_den(
    py_bin: &str,
    req: &PynebToolkitRequest,
) -> Result<(f64, f64), String> {
    let t_key = req.primary_temp_diag.pyneb_key();
    let d_key = req.primary_density_diag.pyneb_key();
    let t_val = match req.primary_temp_diag {
        TempDiagnostic::Oiii4363_5007 => req.ratio_o3_4363_5007,
        TempDiagnostic::Nii5755_6584 => req.ratio_n2_5755_6584,
    };
    let d_val = match req.primary_density_diag {
        DensityDiagnostic::Sii6716_6731 => 1.0 / req.ratio_s2_6716_6731.clamp(0.1, 2.0),
        DensityDiagnostic::Oii3729_3726 => 1.0 / req.ratio_o2_3729_3726.clamp(0.1, 2.0),
        DensityDiagnostic::Ariv4711_4740 => 1.0 / req.ratio_ar4_4711_4740.clamp(0.05, 2.0),
    };
    if !t_val.is_finite() || t_val <= 0.0 || !d_val.is_finite() || d_val <= 0.0 {
        return Err("Non-finite diagnostic ratio passed to local PyNeb bridge.".to_string());
    }

    let _permit = tokio::time::timeout(SEMAPHORE_WAIT, subprocess_semaphore().acquire())
        .await
        .map_err(|_| "Local PyNeb worker pool is busy.".to_string())?
        .map_err(|_| "Local PyNeb worker pool unavailable.".to_string())?;

    const PY_BRIDGE_SCRIPT: &str = concat!(
        "import json, math, sys, pyneb as pn\n",
        "diags = pn.Diagnostics()\n",
        "tem, den = diags.getCrossTemDen(sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4]))\n",
        "tem_f, den_f = float(tem), float(den)\n",
        "if not (math.isfinite(tem_f) and math.isfinite(den_f) and tem_f > 0 and den_f > 0):\n",
        "    raise ValueError('Non-finite PyNeb solution')\n",
        "print(json.dumps({'te_k': tem_f, 'ne_cm3': den_f}))\n"
    );

    let mut cmd = Command::new(py_bin);
    cmd.args([
        "-c",
        PY_BRIDGE_SCRIPT,
        t_key,
        d_key,
        &format!("{t_val:.8}"),
        &format!("{d_val:.8}"),
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null())
    .kill_on_drop(true);

    let output = tokio::time::timeout(RUN_TIMEOUT, cmd.output())
        .await
        .map_err(|_| "Local PyNeb execution timed out.".to_string())?
        .map_err(|_| "Failed to launch local Python runtime.".to_string())?;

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
pub async fn pyneb_toolkit_status_handler() -> Json<PynebExternalEngineStatus> {
    Json(probe_local_pyneb().await)
}

/// Handler for `POST /api/toolkits/pyneb/run`.
pub async fn pyneb_toolkit_run_handler(
    Json(req): Json<PynebToolkitRequest>,
) -> Json<PynebToolkitResponse> {
    let mut response = run_pyneb_toolkit(&req);

    if req.engine_mode == PynebEngineMode::ExternalPyneb {
        let probe = probe_local_pyneb_cached().await;
        if probe.status.available {
            if let Some(py_bin) = probe.internal_bin.as_deref() {
                match run_local_pyneb_cross_tem_den(py_bin, &req).await {
                    Ok((ext_te, ext_ne)) => {
                        let native_te = response.te_primary_k;
                        let native_ne = response.ne_primary_cm3;
                        let mut ext_response =
                            run_pyneb_toolkit_with_primary_override(&req, Some((ext_te, ext_ne)));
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

    Json(response)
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
}
