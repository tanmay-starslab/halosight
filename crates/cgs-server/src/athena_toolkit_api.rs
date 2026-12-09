//! Axum HTTP handlers for the Athena++ / PLUTO Grid MHD Simulation Studio:
//! - `POST /api/toolkits/athena/run`: Runs the native Rust 1D/2D finite-volume
//!   HLL/HLLD conservative MHD/hydro solver with exact conservation diagnostics
//!   and canonical `athinput`, `pluto.ini`, and BibTeX exporters.
//! - `GET /api/toolkits/athena/status[?refresh=1]`: Cached (60s TTL, bypassable),
//!   bounded-timeout (<= 3s) local Athena++ / PLUTO binary + Python reader probe.
//! - `POST /api/toolkits/athena/upstream`: Executes real upstream `.athdf`/HDF5
//!   reading via `athena_read` or `yt` (in managed `cgm` env) or a real local
//!   `athena`/`athena++`/`pluto` binary when installed.

use crate::envs::isolate_managed_python;
use crate::upstream_runner::{
    allowed_upstream_data_roots, configure_sanitized_python_env, read_bounded_and_drain,
};
use crate::AppState;
use axum::{
    extract::{Query, State},
    http::StatusCode,
    Json,
};
use cgs_core::athena_toolkit::{
    detect_athena_pluto_bridge_with_python, generate_athinput, generate_pluto_ini,
    resolve_athena_exe_candidates, resolve_pluto_exe_candidates, run_athena_studio,
    validate_and_clamp_request, AthenaPlutoBridgeStatus, AthenaProblemPreset, AthenaRunRequest,
    AthenaRunResponse,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::process::Command;

static UPSTREAM_RUN_SEQ: AtomicU64 = AtomicU64::new(1);
const UPSTREAM_EXEC_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Deserialize, Default)]
#[serde(default)]
pub struct AthenaStatusQuery {
    pub refresh: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(default)]
pub struct AthenaUpstreamRequest {
    pub dataset_path: Option<String>,
    pub upload_ref: Option<String>,
    pub field: Option<String>,
    pub engine: Option<String>,
    pub run_config: Option<Value>,
}

fn parse_run_request_with_preset(raw_payload: &Value) -> Result<AthenaRunRequest, String> {
    let override_map = raw_payload
        .as_object()
        .ok_or_else(|| "Athena++/PLUTO run payload must be a JSON object".to_string())?;

    let mut base = if let Some(preset_str) = override_map.get("preset").and_then(|v| v.as_str()) {
        let preset = AthenaProblemPreset::from_str_id(preset_str)
            .ok_or_else(|| format!("Unknown Athena++/PLUTO preset: {preset_str}"))?;
        serde_json::to_value(AthenaRunRequest::from_preset(preset))
            .unwrap_or_else(|_| json!({}))
    } else {
        serde_json::to_value(AthenaRunRequest::default()).unwrap_or_else(|_| json!({}))
    };

    if let Some(base_map) = base.as_object_mut() {
        for (k, v) in override_map {
            if !v.is_null() {
                if k == "preset" {
                    if let Some(p_str) = v.as_str() {
                        if let Some(p) = AthenaProblemPreset::from_str_id(p_str) {
                            base_map.insert(k.clone(), json!(p.id()));
                            continue;
                        }
                    }
                }
                base_map.insert(k.clone(), v.clone());
            }
        }
    }

    serde_json::from_value(base).map_err(|err| format!("Invalid Athena++ request: {err}"))
}

/// Run the Athena++ / PLUTO Grid MHD Simulation Studio (`POST /api/toolkits/athena/run`).
///
/// Accepts JSON matching [`AthenaRunRequest`]. When `preset` is provided, preset defaults
/// are seeded first and any explicitly supplied JSON keys override those defaults.
pub async fn athena_run_handler(
    Json(raw_payload): Json<Value>,
) -> Result<Json<AthenaRunResponse>, (StatusCode, Json<Value>)> {
    let req = parse_run_request_with_preset(&raw_payload)
        .map_err(|msg| (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))))?;

    let result = tokio::task::spawn_blocking(move || run_athena_studio(&req))
        .await
        .map_err(|err| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("Athena++ task failed: {err}") })),
            )
        })?;

    match result {
        Ok(resp) => Ok(Json(resp)),
        Err(msg) => Err((StatusCode::BAD_REQUEST, Json(json!({ "error": msg })))),
    }
}

/// Probe local Athena++ / PLUTO bridge availability (`GET /api/toolkits/athena/status[?refresh=1]`).
pub async fn athena_status_handler(
    State(state): State<AppState>,
    Query(query): Query<AthenaStatusQuery>,
) -> Result<Json<AthenaPlutoBridgeStatus>, (StatusCode, Json<Value>)> {
    let refresh = query
        .refresh
        .as_deref()
        .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"));
    let default_py = crate::backends_api::resolve_python_executable();
    let (yt_py, yt_group) = state
        .envs
        .toolkit_python("yt", crate::backends_api::resolve_python_executable);
    let yt_group_owned = yt_group.map(ToString::to_string);

    let status = tokio::task::spawn_blocking(move || {
        detect_athena_pluto_bridge_with_python(
            Some(&default_py),
            Some(&yt_py),
            yt_group_owned.as_deref(),
            refresh,
        )
    })
    .await
    .map_err(|err| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("Athena++ status probe failed: {err}") })),
        )
    })?;
    Ok(Json(status))
}

fn is_supported_athena_dataset_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .is_some_and(|ext| matches!(ext.as_str(), "athdf" | "hdf5" | "h5"))
}

fn is_valid_upload_segment(seg: &str) -> bool {
    !seg.is_empty()
        && seg != "."
        && seg != ".."
        && !seg.contains('/')
        && !seg.contains('\\')
        && !seg.contains('\0')
        && !seg.starts_with('-')
        && seg
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

fn resolve_confined_athena_dataset(
    state: &AppState,
    upload_ref: Option<&str>,
    dataset_path: Option<&str>,
) -> Result<PathBuf, (StatusCode, Json<Value>)> {
    if let Some(raw_ref) = upload_ref.map(str::trim).filter(|s| !s.is_empty()) {
        let rest = raw_ref.strip_prefix("upload://athena/").ok_or_else(|| {
            (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "Invalid Athena++ upload_ref prefix" })),
            )
        })?;
        let mut parts = rest.split('/');
        let upload_id = parts.next().unwrap_or("");
        let filename = parts.next().unwrap_or("");
        if parts.next().is_some()
            || !is_valid_upload_segment(upload_id)
            || !is_valid_upload_segment(filename)
        {
            return Err((
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "Malformed Athena++ upload_ref" })),
            ));
        }
        let uploads_root = state.cache.root().join("toolkit_uploads").join("athena");
        let canon_root = std::fs::canonicalize(&uploads_root).map_err(|_| {
            (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": "Uploaded Athena++ dataset not found" })),
            )
        })?;
        let candidate = uploads_root.join(upload_id).join(filename);
        let canon = std::fs::canonicalize(&candidate).map_err(|_| {
            (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": "Uploaded Athena++ dataset not found" })),
            )
        })?;
        if !canon.starts_with(&canon_root) || !canon.is_file() || !is_supported_athena_dataset_ext(&canon) {
            return Err((
                StatusCode::FORBIDDEN,
                Json(json!({ "error": "Uploaded file is outside Athena++ upload root or unsupported" })),
            ));
        }
        return Ok(canon);
    }

    let raw_path = dataset_path
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "Missing dataset_path or upload_ref" })),
            )
        })?;
    let roots = allowed_upstream_data_roots(Some(state.cache.root()));
    let canon = crate::security::validate_confined_local_path(raw_path, &roots, true).map_err(
        |msg| {
            let code = if msg.contains("outside allowed data roots") {
                StatusCode::FORBIDDEN
            } else if msg.contains("not found or inaccessible") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            };
            (code, Json(json!({ "error": msg })))
        },
    )?;
    if !canon.is_file() || !is_supported_athena_dataset_ext(&canon) {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Dataset must be a regular .athdf, .hdf5, or .h5 file" })),
        ));
    }
    Ok(canon)
}

const ATHDF_UPSTREAM_READ_SCRIPT: &str = r#"
import importlib.metadata as m
import importlib.util as u
import json
import math
import sys

path = sys.argv[1]
pref = sys.argv[2] if len(sys.argv) > 2 else "auto"
req_field = sys.argv[3] if len(sys.argv) > 3 else "rho"

def _clean(val):
    try:
        f = float(val)
        return f if math.isfinite(f) else 0.0
    except Exception:
        return 0.0

def _ver(mod):
    for name in (mod, mod.replace("_", "-"), mod.lower()):
        try:
            v = m.version(name)
            if v:
                return v
        except Exception:
            pass
    return None

has_athena_read = u.find_spec("athena_read") is not None
has_yt = u.find_spec("yt") is not None

engine = None
if pref == "athena_read" and has_athena_read:
    engine = "athena_read"
elif pref == "yt" and has_yt:
    engine = "yt"
elif pref == "auto":
    if has_athena_read:
        engine = "athena_read"
    elif has_yt:
        engine = "yt"

if engine is None:
    print(json.dumps({
        "ok": False,
        "installed": False,
        "error": f"No Athena++ HDF5 reader installed for mode '{pref}' (need athena_read or yt in managed cgm env)."
    }))
    sys.exit(0)

if engine == "athena_read":
    import athena_read
    import numpy as np
    data = athena_read.athdf(path)
    x1v = np.asarray(data.get("x1v", []), dtype=float)
    x2v = np.asarray(data.get("x2v", []), dtype=float)
    x3v = np.asarray(data.get("x3v", []), dtype=float)
    nx = int(len(x1v))
    ny = int(len(x2v))
    nz = int(len(x3v))
    var_names = [str(k) for k in data.keys() if k not in ("x1v", "x2v", "x3v", "x1f", "x2f", "x3f", "Levels", "LogicalLocations", "Time", "NumCycles", "Coordinates", "RootGridSize", "RootGridX1", "RootGridX2", "RootGridX3", "MeshBlockSize", "NumMeshBlocks", "MaxLevel", "VariableNames", "DatasetNames")]

    def _slice2d(arr):
        if arr is None:
            return None
        a = np.asarray(arr, dtype=float)
        while a.ndim > 2:
            a = a[a.shape[0] // 2]
        if a.ndim == 1:
            a = a[np.newaxis, :]
        return a

    def _downsample2d(a, max_n=96):
        sy = max(1, (a.shape[0] + max_n - 1) // max_n)
        sx = max(1, (a.shape[1] + max_n - 1) // max_n)
        return a[::sy, ::sx]

    rho_2d = _slice2d(data.get("rho"))
    press_2d = _slice2d(data.get("press", data.get("pressure")))
    vx_2d = _slice2d(data.get("vel1"))
    vy_2d = _slice2d(data.get("vel2"))
    bx_2d = _slice2d(data.get("Bcc1"))
    by_2d = _slice2d(data.get("Bcc2"))

    ref_2d = rho_2d if rho_2d is not None else (press_2d if press_2d is not None else _slice2d(data.get(var_names[0]) if var_names else None))
    profile_1d = []
    grid_2d = None
    if ref_2d is not None:
        ref_ds = _downsample2d(ref_2d)
        h_ds, w_ds = ref_ds.shape
        x_vals = np.linspace(_clean(x1v[0]) if nx else 0.0, _clean(x1v[-1]) if nx else 1.0, w_ds)
        mid_j = h_ds // 2
        def _ds_or_zero(a):
            if a is None:
                return np.zeros((h_ds, w_ds), dtype=float)
            d = _downsample2d(a)
            return d[:h_ds, :w_ds]
        r_ds = _ds_or_zero(rho_2d) if rho_2d is not None else ref_ds
        p_ds = _ds_or_zero(press_2d)
        vx_ds = _ds_or_zero(vx_2d)
        vy_ds = _ds_or_zero(vy_2d)
        bx_ds = _ds_or_zero(bx_2d)
        by_ds = _ds_or_zero(by_2d)
        for i in range(w_ds):
            rho_v = max(1e-12, _clean(r_ds[mid_j, i]))
            p_v = max(1e-12, _clean(p_ds[mid_j, i]))
            vx_v = _clean(vx_ds[mid_j, i])
            vy_v = _clean(vy_ds[mid_j, i])
            bx_v = _clean(bx_ds[mid_j, i])
            by_v = _clean(by_ds[mid_j, i])
            b2 = bx_v * bx_v + by_v * by_v
            cs = math.sqrt(max(1e-12, 1.6667 * p_v / rho_v))
            profile_1d.append({
                "x": _clean(x_vals[i]),
                "rho": rho_v,
                "vx": vx_v,
                "vy": vy_v,
                "pressure": p_v,
                "bx": bx_v,
                "by": by_v,
                "mach": math.hypot(vx_v, vy_v) / cs,
                "plasma_beta": (2.0 * p_v / b2) if b2 > 1e-14 else 1e6,
            })
        if h_ds > 1:
            speed_ds = np.hypot(vx_ds, vy_ds)
            bmag_ds = np.hypot(bx_ds, by_ds)
            grid_2d = {
                "nx": int(w_ds),
                "ny": int(h_ds),
                "x_min": _clean(x1v[0]) if nx else 0.0,
                "x_max": _clean(x1v[-1]) if nx else 1.0,
                "y_min": _clean(x2v[0]) if ny else 0.0,
                "y_max": _clean(x2v[-1]) if ny else 1.0,
                "rho": [_clean(v) for v in r_ds.ravel()],
                "pressure": [_clean(v) for v in p_ds.ravel()],
                "speed": [_clean(v) for v in speed_ds.ravel()],
                "b_mag": [_clean(v) for v in bmag_ds.ravel()],
            }

    print(json.dumps({
        "ok": True,
        "installed": True,
        "engine_used": "athena_read",
        "upstream_version": _ver("athena_read") or "installed",
        "metadata": {
            "time_code": _clean(data.get("Time", 0.0)),
            "cycle": int(data.get("NumCycles", 0)) if data.get("NumCycles") is not None else 0,
            "coordinates": str(data.get("Coordinates", "")),
            "nx": nx,
            "ny": ny,
            "nz": nz,
            "variable_names": var_names[:32],
        },
        "profile_1d": profile_1d,
        "grid_2d": grid_2d,
    }))
    sys.exit(0)

# engine == "yt"
import yt
import numpy as np
yt.set_log_level(50)
ds = yt.load(path)
dims = [int(d) for d in ds.domain_dimensions]
nx = max(1, min(96, dims[0]))
ny = max(1, min(96, dims[1])) if len(dims) > 1 else 1
cg = ds.covering_grid(level=0, left_edge=ds.domain_left_edge, dims=[nx, ny, 1])
field_names = [f"{ft}/{fn}" for (ft, fn) in ds.field_list[:32]]

def _yt_arr(cands):
    for f in cands:
        if f in ds.derived_field_list or f in ds.field_list:
            try:
                return np.asarray(cg[f][:, :, 0].v, dtype=float).T
            except Exception:
                continue
    return None

rho_2d = _yt_arr([("athena_pp", "rho"), ("gas", "density"), ("athena", "density")])
p_2d = _yt_arr([("athena_pp", "press"), ("gas", "pressure"), ("athena", "pressure")])
vx_2d = _yt_arr([("athena_pp", "vel1"), ("gas", "velocity_x")])
vy_2d = _yt_arr([("athena_pp", "vel2"), ("gas", "velocity_y")])
bx_2d = _yt_arr([("athena_pp", "Bcc1"), ("gas", "magnetic_field_x")])
by_2d = _yt_arr([("athena_pp", "Bcc2"), ("gas", "magnetic_field_y")])

x_lo = _clean(ds.domain_left_edge[0].v)
x_hi = _clean(ds.domain_right_edge[0].v)
y_lo = _clean(ds.domain_left_edge[1].v) if len(ds.domain_left_edge) > 1 else 0.0
y_hi = _clean(ds.domain_right_edge[1].v) if len(ds.domain_right_edge) > 1 else 1.0
xs = np.linspace(x_lo, x_hi, nx)

def _or_zero(a):
    return a if a is not None else np.zeros((ny, nx), dtype=float)

r_arr = rho_2d if rho_2d is not None else np.ones((ny, nx), dtype=float)
p_arr = _or_zero(p_2d)
vx_arr = _or_zero(vx_2d)
vy_arr = _or_zero(vy_2d)
bx_arr = _or_zero(bx_2d)
by_arr = _or_zero(by_2d)

mid_j = ny // 2
profile_1d = []
for i in range(nx):
    rho_v = max(1e-12, _clean(r_arr[mid_j, i]))
    p_v = max(1e-12, _clean(p_arr[mid_j, i]))
    vx_v = _clean(vx_arr[mid_j, i])
    vy_v = _clean(vy_arr[mid_j, i])
    bx_v = _clean(bx_arr[mid_j, i])
    by_v = _clean(by_arr[mid_j, i])
    b2 = bx_v * bx_v + by_v * by_v
    cs = math.sqrt(max(1e-12, 1.6667 * p_v / rho_v))
    profile_1d.append({
        "x": _clean(xs[i]),
        "rho": rho_v,
        "vx": vx_v,
        "vy": vy_v,
        "pressure": p_v,
        "bx": bx_v,
        "by": by_v,
        "mach": math.hypot(vx_v, vy_v) / cs,
        "plasma_beta": (2.0 * p_v / b2) if b2 > 1e-14 else 1e6,
    })

grid_2d = None
if ny > 1:
    grid_2d = {
        "nx": nx,
        "ny": ny,
        "x_min": x_lo,
        "x_max": x_hi,
        "y_min": y_lo,
        "y_max": y_hi,
        "rho": [_clean(v) for v in r_arr.ravel()],
        "pressure": [_clean(v) for v in p_arr.ravel()],
        "speed": [_clean(v) for v in np.hypot(vx_arr, vy_arr).ravel()],
        "b_mag": [_clean(v) for v in np.hypot(bx_arr, by_arr).ravel()],
    }

print(json.dumps({
    "ok": True,
    "installed": True,
    "engine_used": "yt",
    "upstream_version": _ver("yt") or getattr(yt, "__version__", "installed"),
    "metadata": {
        "time_code": _clean(ds.current_time.v),
        "domain_dimensions": dims,
        "field_list": field_names,
    },
    "profile_1d": profile_1d,
    "grid_2d": grid_2d,
}))
"#;

async fn run_python_athdf_reader(
    py_exe: &str,
    isolate_group: Option<&str>,
    dataset_path: &Path,
    engine_pref: &str,
    field: &str,
) -> Result<Value, (StatusCode, Json<Value>)> {
    let mut cmd = Command::new(py_exe);
    if isolate_group.is_some() {
        cmd.arg("-I");
    }
    cmd.arg("-c")
        .arg(ATHDF_UPSTREAM_READ_SCRIPT)
        .arg(dataset_path)
        .arg(engine_pref)
        .arg(field)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    configure_sanitized_python_env(&mut cmd);
    isolate_managed_python(&mut cmd, isolate_group);
    crate::security::prepare_isolated_subprocess(&mut cmd);

    let mut child = cmd.spawn().map_err(|err| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("Failed to spawn Athena++ reader: {err}") })),
        )
    })?;
    let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let io_fut = async {
        let out_fut = async {
            match stdout_pipe {
                Some(s) => read_bounded_and_drain(s, 4 * 1024 * 1024)
                    .await
                    .unwrap_or_else(|_| (Vec::new(), false)),
                None => (Vec::new(), false),
            }
        };
        let err_fut = async {
            match stderr_pipe {
                Some(s) => read_bounded_and_drain(s, 16 * 1024)
                    .await
                    .map(|(b, _)| b)
                    .unwrap_or_default(),
                None => Vec::new(),
            }
        };
        let ((out_buf, out_trunc), err_buf, status) = tokio::join!(out_fut, err_fut, child.wait());
        (status, out_buf, out_trunc, err_buf)
    };

    let (status, stdout_bytes, out_trunc, stderr_bytes) =
        match tokio::time::timeout(UPSTREAM_EXEC_TIMEOUT, io_fut).await {
            Ok((Ok(st), ob, ot, eb)) => {
                pg_guard.disarm();
                (st, ob, ot, eb)
            }
            Ok((Err(err), _, _, _)) => {
                pg_guard.disarm();
                return Err((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": format!("Upstream reader failed: {err}") })),
                ));
            }
            Err(_) => {
                pg_guard.kill_now();
                let _ = child.start_kill();
                let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
                pg_guard.disarm();
                return Err((
                    StatusCode::GATEWAY_TIMEOUT,
                    Json(json!({ "error": "Athena++ upstream reader timed out after 15s" })),
                ));
            }
        };

    if !status.success() || out_trunc {
        let stderr_tail = String::from_utf8_lossy(&stderr_bytes)
            .lines()
            .last()
            .unwrap_or("")
            .chars()
            .take(240)
            .collect::<String>();
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "ok": false,
                "engine_mode": "analytical_preview",
                "error": if stderr_tail.is_empty() {
                    "Athena++ upstream reader exited with an error".to_string()
                } else {
                    format!("Athena++ upstream reader failed: {stderr_tail}")
                }
            })),
        ));
    }

    let payload: Value = serde_json::from_slice(&stdout_bytes).map_err(|_| {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "ok": false,
                "engine_mode": "analytical_preview",
                "error": "Athena++ upstream reader produced invalid JSON"
            })),
        )
    })?;

    if !payload.get("ok").and_then(Value::as_bool).unwrap_or(false) {
        let msg = payload
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Upstream reader unavailable")
            .to_string();
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "ok": false,
                "engine_mode": "analytical_preview",
                "installed": payload.get("installed").and_then(Value::as_bool).unwrap_or(false),
                "error": msg
            })),
        ));
    }
    Ok(payload)
}

/// Execute the first valid local Athena++ or PLUTO binary candidate on `deck_filename`
/// inside `run_dir`, concurrently draining stdout/stderr to prevent pipe deadlocks and
/// enforcing `UPSTREAM_EXEC_TIMEOUT` with process-group cleanup.
async fn run_confined_mhd_binary(
    candidates: &[String],
    run_dir: &Path,
    deck_filename: &str,
    label: &str,
) -> Result<(bool, Option<i32>), (StatusCode, Json<Value>)> {
    for cand in candidates {
        let Some(resolved) = cgs_core::athena_toolkit::resolve_verified_external_binary(cand)
        else {
            continue;
        };
        let mut cmd = Command::new(&resolved);
        cmd.current_dir(run_dir)
            .arg("-i")
            .arg(deck_filename)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        crate::security::prepare_isolated_subprocess(&mut cmd);
        let Ok(mut child) = cmd.spawn() else {
            continue;
        };
        let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());
        let stdout_pipe = child.stdout.take();
        let stderr_pipe = child.stderr.take();
        let io_fut = async {
            let out_fut = async {
                if let Some(s) = stdout_pipe {
                    let _ = read_bounded_and_drain(s, 64 * 1024).await;
                }
            };
            let err_fut = async {
                if let Some(s) = stderr_pipe {
                    let _ = read_bounded_and_drain(s, 16 * 1024).await;
                }
            };
            let (_, _, status) = tokio::join!(out_fut, err_fut, child.wait());
            status
        };
        match tokio::time::timeout(UPSTREAM_EXEC_TIMEOUT, io_fut).await {
            Ok(Ok(st)) => {
                pg_guard.disarm();
                return Ok((st.success(), st.code()));
            }
            Ok(Err(_)) => {
                pg_guard.disarm();
            }
            Err(_) => {
                pg_guard.kill_now();
                let _ = child.start_kill();
                let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
                pg_guard.disarm();
                return Err((
                    StatusCode::GATEWAY_TIMEOUT,
                    Json(json!({ "error": format!("{label} binary timed out after 15s") })),
                ));
            }
        }
    }
    Ok((false, None))
}

/// Run real upstream `.athdf` reader (`athena_read` / `yt`) or local Athena++/PLUTO binary
/// (`POST /api/toolkits/athena/upstream`).
pub async fn athena_upstream_handler(
    State(state): State<AppState>,
    Json(req): Json<AthenaUpstreamRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let engine_pref = req
        .engine
        .as_deref()
        .unwrap_or("auto")
        .trim()
        .to_ascii_lowercase();
    let field = req.field.as_deref().unwrap_or("rho").trim().to_string();

    let has_dataset = req
        .upload_ref
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty())
        || req
            .dataset_path
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty());

    if has_dataset {
        let path = resolve_confined_athena_dataset(
            &state,
            req.upload_ref.as_deref(),
            req.dataset_path.as_deref(),
        )?;
        let default_py = crate::backends_api::resolve_python_executable();
        let (yt_py, yt_group) = state
            .envs
            .toolkit_python("yt", crate::backends_api::resolve_python_executable);
        let yt_group_owned = yt_group.map(ToString::to_string);

        let default_py_clone = default_py.clone();
        let yt_py_clone = yt_py.clone();
        let yt_group_clone = yt_group_owned.clone();
        let status = tokio::task::spawn_blocking(move || {
            detect_athena_pluto_bridge_with_python(
                Some(&default_py_clone),
                Some(&yt_py_clone),
                yt_group_clone.as_deref(),
                false,
            )
        })
        .await
        .map_err(|err| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("Status probe failed: {err}") })),
            )
        })?;

        let (py_exe, iso_group, reader_arg) = if engine_pref == "yt"
            || (engine_pref == "auto" && !status.athena_read_available && status.yt_available)
        {
            (yt_py, yt_group_owned, "yt")
        } else {
            (
                default_py,
                None,
                if engine_pref == "athena_read" {
                    "athena_read"
                } else {
                    "auto"
                },
            )
        };

        let mut payload =
            run_python_athdf_reader(&py_exe, iso_group.as_deref(), &path, reader_arg, &field)
                .await?;
        if let Some(obj) = payload.as_object_mut() {
            let used = obj
                .get("engine_used")
                .and_then(Value::as_str)
                .unwrap_or("yt")
                .to_string();
            obj.insert("toolkit_id".to_string(), json!("athena"));
            obj.insert("engine_mode".to_string(), json!("upstream"));
            obj.insert("compiled_binary_used".to_string(), json!(false));
            obj.insert(
                "provenance_note".to_string(),
                json!(format!(
                    "Executed real upstream Python .athdf reader ({used}); compiled Athena++/PLUTO binary was not executed."
                )),
            );
            obj.insert(
                "env_group".to_string(),
                if used == "yt" {
                    json!(iso_group)
                } else {
                    Value::Null
                },
            );
        }
        return Ok(Json(payload));
    }

    // No dataset supplied: check if a real Athena++ or PLUTO binary is available.
    let default_py = crate::backends_api::resolve_python_executable();
    let (yt_py, yt_group) = state
        .envs
        .toolkit_python("yt", crate::backends_api::resolve_python_executable);
    let yt_group_owned = yt_group.map(ToString::to_string);
    let status = tokio::task::spawn_blocking(move || {
        detect_athena_pluto_bridge_with_python(
            Some(&default_py),
            Some(&yt_py),
            yt_group_owned.as_deref(),
            false,
        )
    })
    .await
    .map_err(|err| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("Status probe failed: {err}") })),
        )
    })?;

    if (engine_pref == "auto" || engine_pref == "athena") && status.athena_available {
        let run_req = match req.run_config.as_ref() {
            Some(v) => parse_run_request_with_preset(v)
                .map_err(|msg| (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))))?,
            None => AthenaRunRequest::default(),
        };
        let cfg = validate_and_clamp_request(&run_req)
            .map_err(|msg| (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))))?;
        let deck = generate_athinput(&cfg);
        let run_seq = UPSTREAM_RUN_SEQ.fetch_add(1, Ordering::Relaxed);
        let run_dir = state
            .cache
            .root()
            .join("athena_upstream_runs")
            .join(format!("run-{run_seq}"));
        std::fs::create_dir_all(&run_dir).map_err(|err| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("Failed to prepare run dir: {err}") })),
            )
        })?;
        let deck_path = run_dir.join("athinput.mhd");
        std::fs::write(&deck_path, deck.as_bytes()).map_err(|err| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("Failed to write athinput: {err}") })),
            )
        })?;

        let exec_res = run_confined_mhd_binary(
            &resolve_athena_exe_candidates(),
            &run_dir,
            "athinput.mhd",
            "Athena++",
        )
        .await;
        let _ = std::fs::remove_dir_all(&run_dir);
        let (executed, exit_code) = exec_res?;
        if executed {
            return Ok(Json(json!({
                "ok": true,
                "toolkit_id": "athena",
                "engine_mode": "upstream",
                "engine_used": "athena",
                "compiled_binary_used": true,
                "upstream_version": status.athena_version,
                "env_group": null,
                "exit_code": exit_code,
                "provenance_note": "Executed real compiled local Athena++ binary on generated athinput.mhd.",
                "summary": "Executed local Athena++ binary on generated athinput.mhd"
            })));
        }
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "ok": false,
                "engine_mode": "analytical_preview",
                "compiled_binary_used": false,
                "exit_code": exit_code,
                "error": "Local Athena++ binary exited non-zero on generated athinput.mhd"
            })),
        ));
    }

    if (engine_pref == "auto" || engine_pref == "pluto") && status.pluto_available {
        let run_req = match req.run_config.as_ref() {
            Some(v) => parse_run_request_with_preset(v)
                .map_err(|msg| (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))))?,
            None => AthenaRunRequest::default(),
        };
        let cfg = validate_and_clamp_request(&run_req)
            .map_err(|msg| (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))))?;
        let ini = generate_pluto_ini(&cfg);
        let run_seq = UPSTREAM_RUN_SEQ.fetch_add(1, Ordering::Relaxed);
        let run_dir = state
            .cache
            .root()
            .join("athena_upstream_runs")
            .join(format!("pluto-{run_seq}"));
        std::fs::create_dir_all(&run_dir).map_err(|err| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("Failed to prepare PLUTO run dir: {err}") })),
            )
        })?;
        let ini_path = run_dir.join("pluto.ini");
        std::fs::write(&ini_path, ini.as_bytes()).map_err(|err| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("Failed to write pluto.ini: {err}") })),
            )
        })?;

        let exec_res = run_confined_mhd_binary(
            &resolve_pluto_exe_candidates(),
            &run_dir,
            "pluto.ini",
            "PLUTO",
        )
        .await;
        let _ = std::fs::remove_dir_all(&run_dir);
        let (executed, exit_code) = exec_res?;
        if executed {
            return Ok(Json(json!({
                "ok": true,
                "toolkit_id": "athena",
                "engine_mode": "upstream",
                "engine_used": "pluto",
                "compiled_binary_used": true,
                "upstream_version": status.pluto_version,
                "env_group": null,
                "exit_code": exit_code,
                "provenance_note": "Executed real compiled local PLUTO binary on generated pluto.ini.",
                "summary": "Executed local PLUTO binary on generated pluto.ini"
            })));
        }
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "ok": false,
                "engine_mode": "analytical_preview",
                "compiled_binary_used": false,
                "exit_code": exit_code,
                "error": "Local PLUTO binary exited non-zero on generated pluto.ini"
            })),
        ));
    }

    Ok(Json(json!({
        "ok": false,
        "upstream_executed": false,
        "compiled_binary_used": false,
        "toolkit_id": "athena",
        "engine_mode": "analytical_preview",
        "athena_available": status.athena_available,
        "pluto_available": status.pluto_available,
        "athena_read_available": status.athena_read_available,
        "athena_read_version": status.athena_read_version,
        "pypluto_available": status.pypluto_available,
        "pypluto_version": status.pypluto_version,
        "yt_available": status.yt_available,
        "yt_version": status.yt_version,
        "yt_env_group": status.yt_env_group,
        "message": if status.yt_available || status.athena_read_available {
            "Analytical Preview active: upload or specify a .athdf dataset to plot real Athena++ data with yt / athena_read, or configure ATHENA_EXE / PLUTO_EXE."
        } else {
            "Analytical Preview active: no local Athena++/PLUTO binary or .athdf reader detected."
        }
    })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Body,
        http::{header, Request},
        routing::{get, post},
        Router,
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> Router {
        let tmp = crate::test_temp::unique_test_dir("athena-api");
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        Router::new()
            .route("/api/toolkits/athena/run", post(athena_run_handler))
            .route("/api/toolkits/athena/status", get(athena_status_handler))
            .route(
                "/api/toolkits/athena/upstream",
                post(athena_upstream_handler),
            )
            .with_state(state)
    }

    #[tokio::test]
    async fn athena_status_endpoint_returns_safe_bridge_status_and_supports_refresh() {
        let app = test_router();
        for uri in [
            "/api/toolkits/athena/status",
            "/api/toolkits/athena/status?refresh=1",
        ] {
            let req = Request::builder()
                .method("GET")
                .uri(uri)
                .body(Body::empty())
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let raw = String::from_utf8_lossy(&bytes);
            assert!(!raw.contains("/home/") && !raw.contains("/usr/bin/"));
            let val: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(val["toolkit_id"], "athena");
            assert_eq!(val["native_available"], true);
            assert!(val["athena_read_available"].is_boolean());
            assert!(val["pypluto_available"].is_boolean());
            assert!(val["yt_available"].is_boolean());
            assert!(val.get("python_executable").is_none());
        }
    }

    #[tokio::test]
    async fn athena_run_endpoint_executes_all_presets_variants_and_sanitizes_run_name() {
        let app = test_router();

        // 1. 1D Sod Shock Tube with HLL + Minmod
        let req_sod = Request::builder()
            .method("POST")
            .uri("/api/toolkits/athena/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "preset": "sod_shock_tube",
                    "riemann_solver": "hll",
                    "slope_limiter": "minmod",
                    "nx": 128,
                    "run_name": "sod; rm -rf / && $(evil)"
                })
                .to_string(),
            ))
            .unwrap();
        let resp_sod = app.clone().oneshot(req_sod).await.unwrap();
        assert_eq!(resp_sod.status(), StatusCode::OK);
        let val_sod: Value =
            serde_json::from_slice(&resp_sod.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(val_sod["dimensions"], 1);
        assert_eq!(val_sod["diagnostics"]["reached_t_end"], true);
        assert_eq!(val_sod["config"]["riemann_solver"], "hll");
        assert_eq!(val_sod["config"]["slope_limiter"], "minmod");
        assert_eq!(val_sod["config"]["run_name"], "sodrm-rfevil");
        assert!(!val_sod["athinput"].as_str().unwrap().contains("rm -rf"));

        // 2. 1D Brio-Wu MHD preset with HLLD + None limiter
        let req_1d = Request::builder()
            .method("POST")
            .uri("/api/toolkits/athena/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "preset": "brio_wu_mhd",
                    "riemann_solver": "hlld",
                    "slope_limiter": "none",
                    "nx": 128
                })
                .to_string(),
            ))
            .unwrap();
        let resp_1d = app.clone().oneshot(req_1d).await.unwrap();
        assert_eq!(resp_1d.status(), StatusCode::OK);
        let val_1d: Value =
            serde_json::from_slice(&resp_1d.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(val_1d["dimensions"], 1);
        assert_eq!(val_1d["profile_1d"].as_array().unwrap().len(), 128);
        assert_eq!(val_1d["config"]["slope_limiter"], "none");
        assert!(val_1d["diagnostics"]["mass_rel_error"].as_f64().unwrap() < 1e-10);
        assert!(val_1d["athinput"].as_str().unwrap().contains("<hydro>"));
        assert!(val_1d["pluto_ini"].as_str().unwrap().contains("[Solver]"));

        // 3. 2D Sedov-Taylor blast preset
        let req_2d = Request::builder()
            .method("POST")
            .uri("/api/toolkits/athena/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({
                    "preset": "sedov_taylor_blast",
                    "nx": 32,
                    "ny": 32,
                    "t_end": 0.05
                })
                .to_string(),
            ))
            .unwrap();
        let resp_2d = app.clone().oneshot(req_2d).await.unwrap();
        assert_eq!(resp_2d.status(), StatusCode::OK);
        let val_2d: Value =
            serde_json::from_slice(&resp_2d.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(val_2d["dimensions"], 2);
        assert_eq!(val_2d["grid_2d"]["rho"].as_array().unwrap().len(), 1024);

        // 4. Default 2D Kelvin-Helmholtz preset reaches t_end = 0.80 cleanly
        let req_kh = Request::builder()
            .method("POST")
            .uri("/api/toolkits/athena/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({ "preset": "kelvin_helmholtz" }).to_string()))
            .unwrap();
        let resp_kh = app.clone().oneshot(req_kh).await.unwrap();
        assert_eq!(resp_kh.status(), StatusCode::OK);
        let val_kh: Value =
            serde_json::from_slice(&resp_kh.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(val_kh["dimensions"], 2);
        assert_eq!(val_kh["diagnostics"]["reached_t_end"], true);
        assert!(val_kh["diagnostics"]["mass_rel_error"].as_f64().unwrap() < 1e-10);

        // 5. Unknown preset -> 400 BAD_REQUEST
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/athena/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({ "preset": "nonexistent_mhd_case" }).to_string()))
            .unwrap();
        assert_eq!(app.oneshot(bad_req).await.unwrap().status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn athena_run_endpoint_rejects_non_object_and_wrong_type_field_payloads() {
        let app = test_router();
        for body in [
            "null".to_string(),
            "[]".to_string(),
            "\"brio_wu_mhd\"".to_string(),
            "42".to_string(),
            "true".to_string(),
            json!({ "preset": "brio_wu_mhd", "nx": "bad" }).to_string(),
            json!({ "preset": "brio_wu_mhd", "gamma": "abc" }).to_string(),
            json!({ "preset": "brio_wu_mhd", "cfl": true }).to_string(),
            json!({ "preset": "brio_wu_mhd", "max_steps": -5 }).to_string(),
            json!({ "preset": "brio_wu_mhd", "riemann_solver": "invalid_flux" }).to_string(),
        ] {
            let req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/athena/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.clone()))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 BAD_REQUEST for invalid payload {body}"
            );
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let val: Value = serde_json::from_slice(&bytes).unwrap();
            assert!(
                val["error"].as_str().is_some(),
                "expected error message for payload {body}"
            );
        }
    }

    #[tokio::test]
    async fn athena_upstream_endpoint_confines_paths_and_reports_honest_preview_when_uninstalled() {
        let app = test_router();

        // 1. Traversal / outside-root upload_ref -> 400
        let bad_ref = Request::builder()
            .method("POST")
            .uri("/api/toolkits/athena/upstream")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({ "upload_ref": "upload://athena/../../etc/passwd" }).to_string(),
            ))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(bad_ref).await.unwrap().status(),
            StatusCode::BAD_REQUEST
        );

        // 2. Outside allowed roots dataset_path -> 403 FORBIDDEN (e.g. /etc/hosts)
        if Path::new("/etc/hosts").exists() {
            let forbidden = Request::builder()
                .method("POST")
                .uri("/api/toolkits/athena/upstream")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "dataset_path": "/etc/hosts" }).to_string()))
                .unwrap();
            assert_eq!(
                app.clone().oneshot(forbidden).await.unwrap().status(),
                StatusCode::FORBIDDEN
            );
        }

        // 3. Empty upstream probe without dataset returns honest analytical_preview when no binary
        let empty = Request::builder()
            .method("POST")
            .uri("/api/toolkits/athena/upstream")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(json!({}).to_string()))
            .unwrap();
        let resp = app.oneshot(empty).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let val: Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(val["toolkit_id"], "athena");
        assert_eq!(val["compiled_binary_used"], false);
        assert!(matches!(
            val["engine_mode"].as_str(),
            Some("analytical_preview" | "upstream")
        ));

        // 4. Leading-dash dataset_path and leading-dash upload_ref segment -> 400
        let app2 = test_router();
        for bad in [
            json!({ "dataset_path": "-evil.athdf" }),
            json!({ "upload_ref": "upload://athena/-bad/snap.athdf" }),
        ] {
            let req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/athena/upstream")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(bad.to_string()))
                .unwrap();
            assert_eq!(
                app2.clone().oneshot(req).await.unwrap().status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for {bad}"
            );
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn athena_confined_binary_runner_drains_large_stdout_without_pipe_deadlock() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = crate::test_temp::unique_test_dir("athena-bin-drain");
        std::fs::create_dir_all(&tmp).unwrap();
        let fake_bin = tmp.join("fake_athena");
        // Emit >128 KiB to stdout (exceeding the 64 KiB Linux pipe buffer) and exit 0
        std::fs::write(
            &fake_bin,
            "#!/bin/sh\npython3 -c \"import sys; sys.stdout.write('X' * 131072); sys.stderr.write('Y' * 32768)\"\n",
        )
        .unwrap();
        std::fs::set_permissions(&fake_bin, std::fs::Permissions::from_mode(0o755)).unwrap();

        let (executed, code) = run_confined_mhd_binary(
            &[fake_bin.to_string_lossy().into_owned()],
            &tmp,
            "athinput.mhd",
            "Athena++",
        )
        .await
        .expect("large stdout binary must not deadlock or time out");
        assert!(executed);
        assert_eq!(code, Some(0));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
