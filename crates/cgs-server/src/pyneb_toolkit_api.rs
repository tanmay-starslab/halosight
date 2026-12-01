//! Dual-Engine server API handlers for the PyNeb Nebular Diagnostics Studio.
//!
//! - `GET  /api/toolkits/pyneb/status`: detects optional local Python `pyneb` installation.
//! - `POST /api/toolkits/pyneb/run`: runs the fast native 5-level Rust solver and, when
//!   `engine_mode == "external_pyneb"` and local `pyneb` is available, executes a bounded,
//!   injection-safe local `pyneb.Diagnostics().getCrossTemDen(...)` cross-check.

use std::time::Duration;

use axum::Json;
use cgs_core::pyneb_toolkit::{
    DensityDiagnostic, PynebEngineMode, PynebExternalEngineStatus, PynebToolkitRequest,
    PynebToolkitResponse, TempDiagnostic, run_pyneb_toolkit,
};
use tokio::process::Command;

/// Bounded timeout for probing local Python / PyNeb availability.
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
/// Bounded timeout for executing a local PyNeb `getCrossTemDen` call.
const RUN_TIMEOUT: Duration = Duration::from_secs(6);

fn resolve_python_bin() -> String {
    if let Ok(py) = std::env::var("CGS_PYTHON") {
        let trimmed = py.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    "python3".to_string()
}

/// Probe whether `pyneb` is importable in the local Python environment.
/// Strictly local subprocess with fixed code and short timeout (zero network/SSRF).
pub async fn probe_local_pyneb() -> PynebExternalEngineStatus {
    let py_bin = resolve_python_bin();
    let mut cmd = Command::new(&py_bin);
    cmd.args([
        "-c",
        "import pyneb as pn; print(getattr(pn, '__version__', 'installed'))",
    ])
    .kill_on_drop(true);

    match tokio::time::timeout(PROBE_TIMEOUT, cmd.output()).await {
        Ok(Ok(out)) if out.status.success() => {
            let ver = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let version = if ver.is_empty() {
                "installed".to_string()
            } else {
                ver
            };
            PynebExternalEngineStatus {
                available: true,
                python_executable: Some(py_bin),
                pyneb_version: Some(version.clone()),
                default_engine: "native_rust".to_string(),
                message: format!(
                    "Local PyNeb {version} detected; both Native Rust and External PyNeb engines are ready."
                ),
            }
        }
        Ok(Ok(_)) => PynebExternalEngineStatus {
            available: false,
            python_executable: Some(py_bin),
            pyneb_version: None,
            default_engine: "native_rust".to_string(),
            message: "Local Python pyneb package is not installed; using native 5-level Rust solver."
                .to_string(),
        },
        Ok(Err(_)) => PynebExternalEngineStatus {
            available: false,
            python_executable: None,
            pyneb_version: None,
            default_engine: "native_rust".to_string(),
            message: "Local Python runtime not found; using native 5-level Rust solver.".to_string(),
        },
        Err(_) => PynebExternalEngineStatus {
            available: false,
            python_executable: Some(py_bin),
            pyneb_version: None,
            default_engine: "native_rust".to_string(),
            message: "Local PyNeb probe timed out; using native 5-level Rust solver.".to_string(),
        },
    }
}

/// Run a bounded local `pyneb.Diagnostics().getCrossTemDen` call using strictly validated
/// CLI arguments (zero shell interpolation, zero user code execution).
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
    .kill_on_drop(true);

    let output = tokio::time::timeout(RUN_TIMEOUT, cmd.output())
        .await
        .map_err(|_| "Local PyNeb execution timed out.".to_string())?
        .map_err(|e| format!("Failed to launch local Python: {e}"))?;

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
        let status = probe_local_pyneb().await;
        if status.available {
            if let Some(py_bin) = status.python_executable.as_deref() {
                match run_local_pyneb_cross_tem_den(py_bin, &req).await {
                    Ok((ext_te, ext_ne)) => {
                        let native_te = response.te_primary_k;
                        let native_ne = response.ne_primary_cm3;
                        response.engine_used = "external_pyneb".to_string();
                        response.te_primary_k = ext_te;
                        response.ne_primary_cm3 = ext_ne;
                        response.log_ne_primary = ext_ne.log10();
                        let ver = status.pyneb_version.as_deref().unwrap_or("local");
                        response.external_engine_note = Some(format!(
                            "Solved primary intersection via local PyNeb {ver} (native Rust delta: dTe = {:+.0} K, dne = {:+.0} cm^-3).",
                            ext_te - native_te,
                            ext_ne - native_ne,
                        ));
                    }
                    Err(reason) => {
                        response.external_engine_note = Some(format!(
                            "{reason} Fell back to native 5-level Rust solver."
                        ));
                    }
                }
            }
        } else {
            response.external_engine_note = Some(status.message);
        }
    }

    Json(response)
}
