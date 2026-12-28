//! Axum HTTP handlers for the grizli toolkit:
//! - `GET /api/toolkits/grizli/status`: reports the synthetic Rust forward model and whether
//!   Python `grizli` / `astropy` / `eazy` are installed.
//! - `POST /api/toolkits/grizli/run`:
//!   - When `beams_fits_path` is supplied: confines the `*.beams.fits` path to allowed data
//!     roots and invokes `scripts/upstream_grizli_worker.py` (`multifit.MultiBeam` +
//!     `mb.fit_redshift`), returning `zgrid`/`chi2`/`pdf`, `zbest`, and fitted line fluxes
//!     with `engine_mode = "upstream"`.
//!   - When `beams_fits_path` is absent: runs the synthetic Rust grism forward model with
//!     published GRISMCONF sensitivity curves (`engine_mode = "synthetic_forward_model"`).

use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::grizli_toolkit::{
    detect_local_grizli_bridge_with_python, grizli_presets, run_grizli_toolkit, GrizliLineMap2D,
    GrizliPzPoint, GrizliRedshiftSummary, GrizliToolkitRequest, GrizliToolkitResult,
};
use serde::Deserialize;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::{resolve_python_executable, security, upstream_runner, AppState};

const UPSTREAM_GRIZLI_TIMEOUT_SECS: u64 = 300;
const MAX_WORKER_STDOUT_BYTES: usize = 8 * 1024 * 1024;
const ALLOWED_WORKER_ENV_VARS: &[&str] = &[
    "PATH",
    "HOME",
    "USER",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TMPDIR",
    "TEMP",
    "TMP",
    "VIRTUAL_ENV",
    "CONDA_PREFIX",
    "PYTHONPATH",
    "GRIZLI",
];

#[derive(Debug, Deserialize)]
struct UpstreamGrizliLineFlux {
    line_id: String,
    label: String,
    rest_wave_um: f64,
    in_bandpass: bool,
    flux_1e17: f64,
    flux_err_1e17: f64,
    snr: f64,
}

#[derive(Debug, Deserialize)]
struct UpstreamGrizliOutput {
    #[serde(default)]
    engine_mode: String,
    #[serde(default)]
    grizli_version: Option<String>,
    #[serde(default)]
    beams_file_name: String,
    #[serde(default)]
    grism_names: Vec<String>,
    zbest: f64,
    #[serde(default)]
    z_risk: f64,
    #[serde(default)]
    min_risk: f64,
    #[serde(default)]
    chi2_min: f64,
    #[serde(default)]
    pz_grid: Vec<GrizliPzPoint>,
    #[serde(default)]
    line_fluxes: Vec<UpstreamGrizliLineFlux>,
}

fn resolve_grizli_worker_script() -> Result<PathBuf, String> {
    if let Ok(env_path) = std::env::var("CGS_UPSTREAM_GRIZLI_WORKER") {
        let p = PathBuf::from(env_path.trim());
        if p.is_file() {
            return Ok(std::fs::canonicalize(&p).unwrap_or(p));
        }
    }
    for c in crate::api_helpers::script_candidates("upstream_grizli_worker.py") {
        if c.is_file() {
            return Ok(std::fs::canonicalize(&c).unwrap_or(c));
        }
    }
    Err(
        "Could not locate scripts/upstream_grizli_worker.py; set CGS_UPSTREAM_GRIZLI_WORKER"
            .to_string(),
    )
}

fn interp_cdf_quantile(pts: &[GrizliPzPoint], q: f64, fallback: f64) -> f64 {
    if pts.len() < 2 {
        return fallback;
    }
    let mut cdf = vec![0.0_f64; pts.len()];
    for i in 1..pts.len() {
        cdf[i] = cdf[i - 1]
            + 0.5 * (pts[i].pdf.max(0.0) + pts[i - 1].pdf.max(0.0)) * (pts[i].z - pts[i - 1].z).max(0.0);
    }
    let area = cdf.last().copied().unwrap_or(0.0);
    if area <= 0.0 || !area.is_finite() {
        return fallback;
    }
    for c in &mut cdf {
        *c /= area;
    }
    let idx = cdf.partition_point(|&c| c < q);
    if idx == 0 {
        return pts[0].z;
    }
    if idx >= pts.len() {
        return pts[pts.len() - 1].z;
    }
    let span = cdf[idx] - cdf[idx - 1];
    if span <= 0.0 {
        pts[idx].z
    } else {
        pts[idx - 1].z + (q - cdf[idx - 1]) / span * (pts[idx].z - pts[idx - 1].z)
    }
}

async fn run_upstream_beams(state: &AppState, req: &GrizliToolkitRequest, raw_path: &str) -> Response {
    let t0 = Instant::now();
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": reason })),
        )
            .into_response();
    }

    if !req.z_min.is_finite()
        || !req.z_max.is_finite()
        || req.z_min < 0.0
        || req.z_max > 15.0
        || req.z_max <= req.z_min + 0.05
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "z_min and z_max must be finite with 0 <= z_min, z_max <= 15 and z_max > z_min + 0.05"
            })),
        )
            .into_response();
    }

    let allowed_roots = upstream_runner::allowed_upstream_data_roots(Some(state.cache.root()));
    let canonical = match security::validate_confined_local_path(raw_path, &allowed_roots, true) {
        Ok(p) => p,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let label = security::sanitized_path_label(&canonical);
    let file_name_lower = canonical
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !file_name_lower.ends_with(".beams.fits") {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("'{label}' must be a *.beams.fits file for upstream grizli execution")
            })),
        )
            .into_response();
    }

    match tokio::fs::metadata(&canonical).await {
        Ok(m) if m.is_file() => {}
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("'{label}' is not a readable regular file")
                })),
            )
                .into_response();
        }
    }

    let worker_script = match resolve_grizli_worker_script() {
        Ok(p) => p,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": e })),
            )
                .into_response();
        }
    };

    let (python_exe, env_group) = state
        .envs
        .toolkit_python("grizli", resolve_python_executable);

    let stdin_json = serde_json::json!({
        "beams_fits_path": canonical.to_string_lossy(),
        "z_min": req.z_min,
        "z_max": req.z_max,
        "fcontam": 0.2,
        "min_sens": 0.05,
    })
    .to_string();

    let mut cmd = Command::new(&python_exe);
    cmd.env_clear();
    for key in ALLOWED_WORKER_ENV_VARS {
        if let Ok(val) = std::env::var(key) {
            cmd.env(key, val);
        }
    }
    crate::envs::isolate_managed_python(&mut cmd, env_group);
    cmd.env("PYTHONUNBUFFERED", "1")
        .arg(&worker_script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    crate::security::prepare_isolated_subprocess(&mut cmd);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("failed to spawn grizli worker: {e}") })),
            )
                .into_response();
        }
    };
    let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());

    let stdin_pipe = child.stdin.take();
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let wait_res = tokio::time::timeout(Duration::from_secs(UPSTREAM_GRIZLI_TIMEOUT_SECS), async {
        let write_fut = async {
            if let Some(mut stdin) = stdin_pipe {
                let _ = stdin.write_all(stdin_json.as_bytes()).await;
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
    })
    .await;

    let (status, out_buf, out_truncated, err_buf) = match wait_res {
        Ok((Ok(status), out_buf, out_truncated, err_buf)) => {
            pg_guard.disarm();
            (status, out_buf, out_truncated, err_buf)
        }
        Ok((Err(e), _, _, _)) => {
            pg_guard.disarm();
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("grizli worker wait failed: {e}") })),
            )
                .into_response();
        }
        Err(_) => {
            pg_guard.kill_now();
            let _ = child.start_kill();
            let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
            pg_guard.disarm();
            return (
                StatusCode::GATEWAY_TIMEOUT,
                Json(serde_json::json!({ "error": "upstream grizli worker timed out" })),
            )
                .into_response();
        }
    };

    if out_truncated || out_buf.len() > MAX_WORKER_STDOUT_BYTES {
        return (
            StatusCode::BAD_GATEWAY,
            Json(serde_json::json!({ "error": "upstream grizli worker output exceeded 8 MiB" })),
        )
            .into_response();
    }

    if !status.success() {
        if let Ok(err_val) = serde_json::from_slice::<serde_json::Value>(&out_buf) {
            let code = err_val.get("error_code").and_then(|v| v.as_str()).unwrap_or("");
            let msg = err_val
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("upstream grizli execution failed");
            let http_code = if code == "grizli_not_installed" {
                StatusCode::SERVICE_UNAVAILABLE
            } else {
                StatusCode::UNPROCESSABLE_ENTITY
            };
            return (http_code, Json(serde_json::json!({ "error": msg, "error_code": code })))
                .into_response();
        }
        let why = crate::cosmo_igm_upstream::sanitize_worker_stderr(&String::from_utf8_lossy(&err_buf));
        return (
            StatusCode::BAD_GATEWAY,
            Json(serde_json::json!({
                "error": format!("upstream grizli worker failed: {why}")
            })),
        )
            .into_response();
    }

    let parsed: UpstreamGrizliOutput = match serde_json::from_slice(&out_buf) {
        Ok(p) => p,
        Err(e) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": format!("invalid JSON from grizli worker: {e}") })),
            )
                .into_response();
        }
    };

    let zbest = parsed.zbest;
    let z_p16 = interp_cdf_quantile(&parsed.pz_grid, 0.16, zbest);
    let z_med = interp_cdf_quantile(&parsed.pz_grid, 0.50, zbest);
    let z_p84 = interp_cdf_quantile(&parsed.pz_grid, 0.84, zbest);
    let mut n_lines_in_bandpass = 0usize;
    let mut n_lines_detected = 0usize;
    let line_maps: Vec<GrizliLineMap2D> = parsed
        .line_fluxes
        .into_iter()
        .map(|lf| {
            if lf.in_bandpass {
                n_lines_in_bandpass += 1;
                if lf.snr >= 5.0 {
                    n_lines_detected += 1;
                }
            }
            GrizliLineMap2D {
                line_id: lf.line_id,
                label: lf.label,
                rest_wave_um: lf.rest_wave_um,
                obs_wave_um: lf.rest_wave_um * (1.0 + zbest),
                in_bandpass: lf.in_bandpass,
                flux_input_1e17: 0.0,
                flux_recovered_1e17: lf.flux_1e17,
                morph_aperture_factor: 1.0,
                flux_aperture_corrected_1e17: lf.flux_1e17,
                flux_err_1e17: lf.flux_err_1e17,
                snr: lf.snr,
                ew_rest_angstrom: 0.0,
                r_eff_line_arcsec: 0.0,
                r_eff_cont_arcsec: 0.0,
                r_eff_ratio: 1.0,
                concentration_c: 0.0,
                stamp_size: 0,
                pixel_scale_arcsec: 0.0,
                line_map_2d: Vec::new(),
                continuum_map_2d: Vec::new(),
            }
        })
        .collect();

    let grism_label = if !parsed.grism_names.is_empty() {
        format!(
            "Upstream grizli ({})",
            parsed.grism_names.join(", ")
        )
    } else {
        format!(
            "Upstream grizli {}",
            parsed.grizli_version.as_deref().unwrap_or("")
        )
        .trim()
        .to_string()
    };

    let beam_name = if parsed.beams_file_name.is_empty() {
        label
    } else {
        parsed.beams_file_name
    };
    let run_grizli_py = format!(
        "from grizli import multifit, utils\n\
         mb = multifit.MultiBeam(\"{beam_name}\", fcontam=0.2, psf=True, min_sens=0.05)\n\
         t0 = utils.load_templates(fwhm=1200, line_complexes=True, stars=False, full_line_list=None, alf_template=True)\n\
         fit, fig = mb.fit_redshift(zr=[{:.3}, {:.3}], dz=[0.004, 0.0005], prior=None, fitter=\"nnls\", templates=t0, make_figure=True)\n\
         print(f\"zbest = {{fit['zbest']:.4f}}\")\n",
        req.z_min, req.z_max
    );

    let result = GrizliToolkitResult {
        engine_mode: if parsed.engine_mode.is_empty() {
            "upstream".to_string()
        } else {
            parsed.engine_mode
        },
        preset_id: req.preset_id.clone(),
        grism: req.grism,
        grism_label,
        telescope: "Upstream".to_string(),
        instrument: "grizli MultiBeam".to_string(),
        disperser: parsed.grism_names.join("+"),
        wave_min_um: 0.0,
        wave_max_um: 0.0,
        spectral_r: 0.0,
        dispersion_ang_per_pix: 0.0,
        pixel_scale_arcsec: 0.0,
        psf_fwhm_arcsec: 0.0,
        position_angles_deg: Vec::new(),
        redshift_fit: GrizliRedshiftSummary {
            z_true: zbest,
            z_map: zbest,
            z_med,
            z_p16,
            z_p84,
            z_err_minus: (z_med - z_p16).max(0.0),
            z_err_plus: (z_p84 - z_med).max(0.0),
            dz_over_1pz: 0.0,
            chi2_min: parsed.chi2_min,
            chi2_continuum_only: 0.0,
            delta_chi2: 0.0,
            chi2_red: 0.0,
            z_risk: parsed.z_risk,
            min_risk: parsed.min_risk,
            n_lines_in_bandpass,
            n_lines_detected,
        },
        beams: Vec::new(),
        spectrum_1d: Vec::new(),
        pz_grid: parsed.pz_grid,
        line_maps,
        mean_contam_fraction: 0.0,
        residual_rms: 0.0,
        run_grizli_py,
        bibtex: "@software{Brammer2019grizli,\n  author = {{Brammer}, Gabriel},\n  title = {{Grizli: Grism redshift and line analysis software}},\n  year = 2019,\n  eid = {ascl:1905.001}\n}".to_string(),
        presets: grizli_presets(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    };

    (StatusCode::OK, Json(result)).into_response()
}

/// `GET /api/toolkits/grizli/status`
pub async fn grizli_status_handler(State(state): State<AppState>) -> Response {
    let (python_exe, env_group) = state
        .envs
        .toolkit_python("grizli", resolve_python_executable);
    let isolate_managed = env_group.is_some();
    let res = tokio::task::spawn_blocking(move || {
        detect_local_grizli_bridge_with_python(Some(&python_exe), isolate_managed)
    })
    .await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("grizli bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/grizli/run`
pub async fn grizli_run_handler(
    State(state): State<AppState>,
    Json(req): Json<GrizliToolkitRequest>,
) -> Response {
    let backend_pref = crate::toolkit_guard::backend_mode(&state, "grizli");
    if backend_pref != crate::backends_api::BackendExecutionMode::Preview {
        if let Some(raw_path) = req
            .beams_fits_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return run_upstream_beams(&state, &req, raw_path).await;
        }
    }

    let res = tokio::task::spawn_blocking(move || -> Result<GrizliToolkitResult, String> {
        run_grizli_toolkit(&req)
    })
    .await;

    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("grizli worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[tokio::test]
    async fn api_toolkits_grizli_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-grizli-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/grizli/run with NIRISS GR150R multi-PA preset
        let body_json = serde_json::json!({
            "preset_id": "niriss_glass_z185",
            "grism": "niriss_gr150r",
            "z_true": 1.85,
            "z_min": 0.40,
            "z_max": 3.60,
            "n_z_grid": 140,
            "position_angles_deg": [0.0, 90.0],
            "continuum_mag_ab": 23.4,
            "r_eff_arcsec": 0.24,
            "line_flux_ha_1e17": 14.5,
            "line_flux_oiii_1e17": 18.0,
            "line_flux_oii_1e17": 8.5,
            "contam_strength": 0.85,
            "seed": 42
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/grizli/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["engine_mode"], "synthetic_forward_model");
        assert_eq!(val["preset_id"], "niriss_glass_z185");
        assert_eq!(val["grism"], "niriss_gr150r");
        assert_eq!(val["beams"].as_array().unwrap().len(), 2);
        // Coarse grid plus zoom passes around the chi2 minimum.
        assert!(val["pz_grid"].as_array().unwrap().len() > 140);
        assert_eq!(val["line_maps"].as_array().unwrap().len(), 3);
        let z_map = val["redshift_fit"]["z_map"].as_f64().unwrap();
        assert!((z_map - 1.85).abs() < 0.05);
        assert!(val["run_grizli_py"].as_str().unwrap().contains("grizli"));
        assert!(val["bibtex"].as_str().unwrap().contains("Brammer2019grizli"));

        // 2. Unknown fields are rejected (deny_unknown_fields)
        let unknown_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/grizli/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "unexpected_param": 42 }).to_string(),
            ))
            .unwrap();
        let unknown_resp = app.clone().oneshot(unknown_req).await.unwrap();
        assert_eq!(unknown_resp.status(), StatusCode::UNPROCESSABLE_ENTITY);

        // 3. Invalid requests return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "z_true": -1.0 }),
            serde_json::json!({ "z_min": 3.0, "z_max": 1.0 }),
            serde_json::json!({ "position_angles_deg": [] }),
            serde_json::json!({ "n_z_grid": 5 }),
            serde_json::json!({ "z_true": 5.0, "z_min": 0.4, "z_max": 3.6 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/grizli/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 4. GET /api/toolkits/grizli/status returns native + optional bridge status without host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/grizli/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("grizli"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_grizli_upstream_beams_confines_paths_and_runs_worker() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-grizli-upstream-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let beams_file = tmp.join("glass_00001.beams.fits");
        std::fs::write(&beams_file, b"SIMPLE  =                    T").unwrap();
        let non_beams = tmp.join("not_beams.fits");
        std::fs::write(&non_beams, b"SIMPLE  =                    T").unwrap();

        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. Rejects path outside allowed roots
        let escape_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/grizli/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "beams_fits_path": "/etc/passwd" }).to_string(),
            ))
            .unwrap();
        let escape_resp = app.clone().oneshot(escape_req).await.unwrap();
        assert_eq!(escape_resp.status(), StatusCode::BAD_REQUEST);

        // 2. Rejects confined file without .beams.fits suffix
        let bad_ext_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/grizli/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "beams_fits_path": non_beams.to_string_lossy() }).to_string(),
            ))
            .unwrap();
        let bad_ext_resp = app.clone().oneshot(bad_ext_req).await.unwrap();
        assert_eq!(bad_ext_resp.status(), StatusCode::BAD_REQUEST);

        // 3. Runs confined *.beams.fits through the worker and returns engine_mode = "upstream"
        let mock_worker = tmp.join("mock_grizli_worker.py");
        std::fs::write(
            &mock_worker,
            r#"import json, sys
req = json.loads(sys.stdin.read())
assert req["beams_fits_path"].endswith(".beams.fits")
print(json.dumps({
    "engine_mode": "upstream",
    "grizli_version": "1.14.3",
    "beams_file_name": "glass_00001.beams.fits",
    "n_beams": 2,
    "grism_names": ["GR150R", "GR150C"],
    "zbest": 1.852,
    "z_risk": 1.851,
    "min_risk": 0.0004,
    "chi2_min": 412.5,
    "pz_grid": [
        {"z": 1.84, "chi2": 430.0, "pdf": 0.01, "log_likelihood": -8.75},
        {"z": 1.852, "chi2": 412.5, "pdf": 45.0, "log_likelihood": 0.0},
        {"z": 1.864, "chi2": 432.0, "pdf": 0.01, "log_likelihood": -9.75}
    ],
    "line_fluxes": [
        {"line_id": "Halpha", "label": "H-alpha 6563", "rest_wave_um": 0.6564697, "in_bandpass": True, "flux_1e17": 14.2, "flux_err_1e17": 1.1, "snr": 12.9},
        {"line_id": "OIII_5007", "label": "[OIII] 5007", "rest_wave_um": 0.5008240, "in_bandpass": True, "flux_1e17": 17.8, "flux_err_1e17": 1.3, "snr": 13.7}
    ]
}))
"#,
        )
        .unwrap();
        std::env::set_var("CGS_UPSTREAM_GRIZLI_WORKER", &mock_worker);
        let ok_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/grizli/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "beams_fits_path": beams_file.to_string_lossy(),
                    "z_min": 0.5,
                    "z_max": 3.5
                })
                .to_string(),
            ))
            .unwrap();
        let ok_resp = app.oneshot(ok_req).await.unwrap();
        std::env::remove_var("CGS_UPSTREAM_GRIZLI_WORKER");

        assert_eq!(ok_resp.status(), StatusCode::OK);
        let bytes = ok_resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["engine_mode"], "upstream");
        assert!((val["redshift_fit"]["z_map"].as_f64().unwrap() - 1.852).abs() < 1e-6);
        assert_eq!(val["pz_grid"].as_array().unwrap().len(), 3);
        assert_eq!(val["line_maps"].as_array().unwrap().len(), 2);
        assert_eq!(val["line_maps"][0]["line_id"], "Halpha");
        assert!((val["line_maps"][0]["flux_recovered_1e17"].as_f64().unwrap() - 14.2).abs() < 1e-6);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
