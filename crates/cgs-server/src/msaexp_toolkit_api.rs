//! Axum HTTP handlers for the Dual-Engine msaexp JWST NIRSpec MSA Spectroscopy Studio:
//! - `GET /api/toolkits/msaexp/status`: Dual-Engine local bridge probe reporting native
//!   Rust engine readiness and optional local Python `msaexp` / `astropy` availability.
//! - `POST /api/toolkits/msaexp/run`: Synthesizes/extracts 1D+2D NIRSpec MSA spectra across
//!   PRISM/G140M/G235M/G395M gratings, runs joint B-spline continuum + emission-line template
//!   fitting across `z = 0..15`, and returns `z_spec`, `p(z)`, Balmer decrement `E(B-V)`,
//!   emission-line table, and canonical `run_msaexp.py` + BibTeX exports.

use crate::backends_api::BackendExecutionMode;
use crate::cosmo_igm_upstream::{
    prefer_upstream_from_request, probe_managed_packages, run_managed_python_worker_value,
};
use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::msaexp_toolkit::{
    detect_local_msaexp_bridge, parse_jwst_csv_spectrum, parse_jwst_fits_spectrum,
    run_msaexp_toolkit, try_msaexp_preset_request, MsaexpToolkitRequest, MsaexpToolkitResult,
    NirspecGrating,
};
use cgs_core::voigt_fit::decode_base64;

/// Maximum base64-encoded upload size (~16 MiB raw FITS / `.fits.gz`).
const MAX_MSAEXP_UPLOAD_B64_BYTES: usize = 22 * 1024 * 1024;
/// Maximum CSV/ASCII spectrum text size (16 MiB).
const MAX_MSAEXP_CSV_BYTES: usize = 16 * 1024 * 1024;

fn merge_json_objects(base: &mut serde_json::Value, overlay: serde_json::Value) {
    match (base, overlay) {
        (serde_json::Value::Object(base_map), serde_json::Value::Object(overlay_map)) => {
            for (k, v) in overlay_map {
                if let Some(existing) = base_map.get_mut(&k) {
                    if existing.is_object() && v.is_object() {
                        merge_json_objects(existing, v);
                    } else {
                        *existing = v;
                    }
                } else {
                    base_map.insert(k, v);
                }
            }
        }
        (base_slot, other) => {
            *base_slot = other;
        }
    }
}

struct ParsedMsaexpUpload {
    req: MsaexpToolkitRequest,
    fits_base64: Option<String>,
    csv_text: Option<String>,
}

fn resolve_msaexp_request(mut raw: serde_json::Value) -> Result<ParsedMsaexpUpload, String> {
    if !raw.is_object() {
        return Err("msaexp request body must be a JSON object".to_string());
    }
    let (fits_base64, csv_text, explicit_preset) = if let Some(map) = raw.as_object_mut() {
        let fits_b64 = map
            .remove("fits_base64")
            .and_then(|v| v.as_str().map(|s| s.to_string()))
            .filter(|s| !s.trim().is_empty());
        let csv = map
            .remove("csv_text")
            .and_then(|v| v.as_str().map(|s| s.to_string()))
            .filter(|s| !s.trim().is_empty());
        // Ignore optional display filename and upstream routing control fields
        map.remove("filename");
        map.remove("prefer_upstream");
        map.remove("engine_mode");
        let has_preset = map.contains_key("preset_id");
        (fits_b64, csv, has_preset)
    } else {
        (None, None, false)
    };

    if let Some(ref b64) = fits_base64 {
        if b64.len() > MAX_MSAEXP_UPLOAD_B64_BYTES {
            return Err("uploaded FITS file exceeds 16 MiB limit".to_string());
        }
    }
    if let Some(ref csv) = csv_text {
        if csv.len() > MAX_MSAEXP_CSV_BYTES {
            return Err("uploaded CSV spectrum exceeds 16 MiB limit".to_string());
        }
    }

    let base_req = raw
        .get("preset_id")
        .and_then(|v| v.as_str())
        .and_then(try_msaexp_preset_request)
        .unwrap_or_default();
    let mut merged = serde_json::to_value(base_req)
        .map_err(|e| format!("failed to serialize msaexp preset base: {e}"))?;
    merge_json_objects(&mut merged, raw);
    let mut req = serde_json::from_value::<MsaexpToolkitRequest>(merged)
        .map_err(|e| format!("invalid msaexp request payload: {e}"))?;
    if (fits_base64.is_some() || csv_text.is_some()) && !explicit_preset {
        req.preset_id = "custom".to_string();
    }
    Ok(ParsedMsaexpUpload {
        req,
        fits_base64,
        csv_text,
    })
}

fn msaexp_grating_worker_key(grating: NirspecGrating) -> &'static str {
    match grating {
        NirspecGrating::PrismClear => "prism",
        NirspecGrating::G140mF100lp => "g140m",
        NirspecGrating::G235mF170lp => "g235m",
        NirspecGrating::G395mF290lp => "g395m",
    }
}

fn build_msaexp_upstream_payload(
    req: &MsaexpToolkitRequest,
    payload: &MsaexpToolkitResult,
) -> serde_json::Value {
    let points: Vec<serde_json::Value> = payload
        .spectrum
        .iter()
        .enumerate()
        .map(|(i, pt)| {
            serde_json::json!({
                "label": format!("p{i}"),
                "wave_um": pt.wave_um,
                "flux_ujy": pt.flux_ujy,
                "err_ujy": pt.err_ujy,
            })
        })
        .collect();
    serde_json::json!({
        "engine": "msaexp",
        "data_kind": "spectrum_1d",
        "grating": msaexp_grating_worker_key(req.grating),
        "priors": { "z": [req.z_min, req.z_max] },
        "points": points,
        "strict_upstream": true,
    })
}

fn merge_msaexp_upstream_result(
    payload: &mut MsaexpToolkitResult,
    val: &serde_json::Value,
) -> Option<serde_json::Value> {
    let ver = val
        .get("engine_version")
        .or_else(|| val.get("version"))
        .and_then(|v| v.as_str())
        .unwrap_or("installed");
    let eng_used = format!("upstream_msaexp ({ver})");
    payload.engine_used = eng_used.clone();

    if let Some(z_best) = val
        .get("best_fit")
        .and_then(|bf| bf.get("z"))
        .and_then(|v| v.as_f64())
        .filter(|z| z.is_finite())
    {
        payload.z_spec = z_best;
    }
    if let Some(post) = val
        .get("posterior_summary")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
    {
        if let (Some(p16), Some(p84)) = (
            post.get("p16").and_then(|v| v.as_f64()),
            post.get("p84").and_then(|v| v.as_f64()),
        ) {
            let half_width = 0.5 * (p84 - p16).abs();
            if half_width.is_finite() && half_width > 0.0 {
                payload.z_err = half_width;
            }
        }
    }
    if let Some(chi2) = val.get("chi2").and_then(|v| v.as_f64()).filter(|v| v.is_finite()) {
        payload.chi2_min = chi2;
    }
    if let Some(rchi2) = val
        .get("reduced_chi2")
        .and_then(|v| v.as_f64())
        .filter(|v| v.is_finite())
    {
        payload.reduced_chi2 = rchi2;
    }
    if let Some(dof) = val.get("dof").and_then(|v| v.as_u64()) {
        payload.dof = dof as usize;
    }

    let mut out_val = serde_json::to_value(&*payload).ok()?;
    if let Some(obj) = out_val.as_object_mut() {
        obj.insert("ok".to_string(), serde_json::json!(true));
        obj.insert("engine_mode".to_string(), serde_json::json!("upstream"));
        obj.insert("engine_used".to_string(), serde_json::json!(eng_used));
        obj.insert("upstream_version".to_string(), serde_json::json!(ver));
        if let Some(note) = val.get("provenance_note") {
            obj.insert("provenance_note".to_string(), note.clone());
        }
        if let Some(eg) = val.get("env_group") {
            obj.insert("env_group".to_string(), eg.clone());
        }
    }
    Some(out_val)
}

/// `GET /api/toolkits/msaexp/status`
pub async fn msaexp_status_handler(State(state): State<AppState>) -> Response {
    let managed_probe = probe_managed_packages(&state, "msaexp", &["msaexp", "astropy"]).await;
    let res = tokio::task::spawn_blocking(detect_local_msaexp_bridge).await;
    match res {
        Ok(mut status) => {
            if let Some(ver) = managed_probe
                .packages
                .get("msaexp")
                .and_then(|v| v.as_deref())
            {
                status.python_bridge_available = true;
                status.msaexp_version = Some(ver.to_string());
            }
            if status.astropy_version.is_none() {
                if let Some(ver) = managed_probe
                    .packages
                    .get("astropy")
                    .and_then(|v| v.as_deref())
                {
                    status.astropy_version = Some(ver.to_string());
                }
            }
            (StatusCode::OK, Json(status)).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("msaexp bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/msaexp/run`
pub async fn msaexp_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    let backend_pref = crate::toolkit_guard::backend_mode(&state, "msaexp");
    let prefer_upstream = prefer_upstream_from_request(backend_pref, &raw);
    let parsed = match resolve_msaexp_request(raw) {
        Ok(parsed) => parsed,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };
    let req_for_upstream = parsed.req.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<MsaexpToolkitResult, String> {
        let mut req = parsed.req;
        if let Some(ref b64) = parsed.fits_base64 {
            let bytes = decode_base64(b64)?;
            let (w, f, e) = parse_jwst_fits_spectrum(&bytes)?;
            req.custom_wave_um = Some(w);
            req.custom_flux_ujy = Some(f);
            req.custom_err_ujy = Some(e);
        } else if let Some(ref csv) = parsed.csv_text {
            let (w, f, e) = parse_jwst_csv_spectrum(csv)?;
            req.custom_wave_um = Some(w);
            req.custom_flux_ujy = Some(f);
            req.custom_err_ujy = Some(e);
        }
        run_msaexp_toolkit(&req)
    })
    .await;

    let mut payload = match res {
        Ok(Ok(payload)) => payload,
        Ok(Err(msg)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("msaexp worker failed: {e}") })),
            )
                .into_response();
        }
    };

    if prefer_upstream {
        let up_req = build_msaexp_upstream_payload(&req_for_upstream, &payload);
        let (status, val) = run_managed_python_worker_value(
            &state,
            "msaexp",
            "upstream_sed_worker.py",
            &["--mode", "run"],
            up_req,
        )
        .await;
        if status == StatusCode::OK
            && val.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
        {
            if let Some(out_val) = merge_msaexp_upstream_result(&mut payload, &val) {
                return (StatusCode::OK, Json(out_val)).into_response();
            }
        } else if backend_pref == BackendExecutionMode::Upstream {
            let err_msg = val
                .get("fallback_reason")
                .or_else(|| val.get("error"))
                .and_then(|v| v.as_str())
                .unwrap_or("Backend execution mode for msaexp is set to 'upstream', but upstream msaexp is not installed or could not fit this spectrum.");
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({ "error": err_msg })),
            )
                .into_response();
        }
    }

    match serde_json::to_value(&payload) {
        Ok(mut out_val) => {
            if let Some(obj) = out_val.as_object_mut() {
                obj.insert(
                    "engine_mode".to_string(),
                    serde_json::json!("analytical_preview"),
                );
                obj.insert(
                    "engine_label".to_string(),
                    serde_json::json!("Analytical Preview"),
                );
            }
            (StatusCode::OK, Json(out_val)).into_response()
        }
        Err(_) => (StatusCode::OK, Json(payload)).into_response(),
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
    async fn api_toolkits_msaexp_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-msaexp-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/msaexp/run with G235M Balmer preset (z=2.55 puts H-beta at 1.73 um and H-alpha at 2.33 um)
        let body_json = serde_json::json!({
            "preset_id": "ceers_z2_balmer",
            "grating": "g235m_f170lp",
            "true_redshift": 2.55,
            "z_min": 1.5,
            "z_max": 3.5,
            "snr_continuum": 24.0,
            "continuum_ujy": 1.1,
            "line_strength": 1.8,
            "dust_ebv": 0.35,
            "velocity_disp_kms": 90.0,
            "lsf_scale": 1.25,
            "n_spline": 5,
            "seed": 42
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/msaexp/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "ceers_z2_balmer");
        assert_eq!(val["grating_label"], "G235M/F170LP");
        let z_spec = val["z_spec"].as_f64().unwrap();
        assert!((z_spec - 2.55).abs() < 0.03, "unexpected z_spec={z_spec}");
        assert!(val["spectrum"].as_array().unwrap().len() >= 100);
        assert!(val["pz_curve"].as_array().unwrap().len() >= 50);
        // Extended msaexp line catalog (32 vacuum rest-frame nebular lines including [SII] 6716/6731).
        assert_eq!(val["lines"].as_array().unwrap().len(), 32);
        assert_eq!(val["balmer"]["available"], true);
        assert!(val["balmer"]["ebv_err_mag"].as_f64().unwrap() > 0.0);
        assert_eq!(val["z_quality"], "ok");
        assert!(val["z_err"].as_f64().unwrap() > 0.0);
        assert!(val["run_msaexp_py"]
            .as_str()
            .unwrap()
            .contains("msaexp.spectrum.fit_redshift"));
        assert!(val["bibtex"].as_str().unwrap().contains("Brammer2022msaexp"));

        // 1b. Preset-only JSON payload expands ceers_z2_balmer grating and redshift
        let preset_only_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/msaexp/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset_id": "ceers_z2_balmer" }).to_string(),
            ))
            .unwrap();
        let preset_only_resp = app.clone().oneshot(preset_only_req).await.unwrap();
        assert_eq!(preset_only_resp.status(), StatusCode::OK);
        let po_bytes = preset_only_resp.into_body().collect().await.unwrap().to_bytes();
        let po_val: serde_json::Value = serde_json::from_slice(&po_bytes).unwrap();
        assert_eq!(po_val["preset_id"], "ceers_z2_balmer");
        assert_eq!(po_val["grating_label"], "G235M/F170LP");
        assert!((po_val["z_spec"].as_f64().unwrap() - 2.55).abs() < 0.05);

        // 1c. CSV upload via csv_text field runs custom spectrum fitting
        let mut csv_buf = String::from("wave_um,flux_ujy,err_ujy\n");
        for i in 0..40 {
            csv_buf.push_str(&format!("{:.4},{:.4},{:.4}\n", 1.70 + (i as f64) * 0.03, 0.9, 0.05));
        }
        let csv_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/msaexp/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "grating": "g235m_f170lp",
                    "z_min": 1.5,
                    "z_max": 3.5,
                    "csv_text": csv_buf,
                    "filename": "custom_spec.csv"
                })
                .to_string(),
            ))
            .unwrap();
        let csv_resp = app.clone().oneshot(csv_req).await.unwrap();
        assert_eq!(csv_resp.status(), StatusCode::OK);
        let csv_bytes = csv_resp.into_body().collect().await.unwrap().to_bytes();
        let csv_val: serde_json::Value = serde_json::from_slice(&csv_bytes).unwrap();
        assert_eq!(csv_val["preset_id"], "custom");
        assert_eq!(csv_val["spectrum"].as_array().unwrap().len(), 40);
        assert_eq!(csv_val["trace_2d"]["synthetic_from_1d"], true);

        // 2. Invalid requests return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "true_redshift": 25.0 }),
            serde_json::json!({ "z_min": 8.0, "z_max": 3.0 }),
            serde_json::json!({ "preset_id": "bad\"\nimport os" }),
            serde_json::json!({ "n_spline": 99 }),
            serde_json::json!({
                "grating": "prism_clear",
                "custom_wave_um": (0..20).map(|i| 10.0 + i as f64 * 0.5).collect::<Vec<f64>>(),
                "custom_flux_ujy": vec![1.0; 20],
                "custom_err_ujy": vec![0.1; 20],
            }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/msaexp/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/msaexp/status
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/msaexp/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert!(status_val.get("python_executable").is_none());
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("msaexp"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_msaexp_upstream_routing_and_honest_provenance() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-msaexp-upstream-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. Default run reports explicit analytical_preview mode
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/msaexp/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset_id": "ceers_z2_balmer" }).to_string(),
            ))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let val: serde_json::Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(val["engine_mode"], "analytical_preview");
        assert_eq!(val["engine_label"], "Analytical Preview");

        // 2. prefer_upstream=true in Auto mode succeeds cleanly (upstream if installed, else analytical_preview)
        let req_pref = Request::builder()
            .method("POST")
            .uri("/api/toolkits/msaexp/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset_id": "ceers_z2_balmer", "prefer_upstream": true })
                    .to_string(),
            ))
            .unwrap();
        let resp_pref = app.clone().oneshot(req_pref).await.unwrap();
        assert_eq!(resp_pref.status(), StatusCode::OK);
        let val_pref: serde_json::Value =
            serde_json::from_slice(&resp_pref.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert!(matches!(
            val_pref["engine_mode"].as_str(),
            Some("upstream" | "analytical_preview")
        ));

        // 3. engine_mode="upstream" runs upstream or is an error, never a quiet preview
        let req_eng = Request::builder()
            .method("POST")
            .uri("/api/toolkits/msaexp/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset_id": "ceers_z2_balmer", "engine_mode": "upstream" })
                    .to_string(),
            ))
            .unwrap();
        let resp_eng = app.oneshot(req_eng).await.unwrap();
        let eng_status = resp_eng.status();
        let val_eng: serde_json::Value =
            serde_json::from_slice(&resp_eng.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        if eng_status == StatusCode::OK {
            assert_eq!(val_eng["engine_provenance"]["kind"], "upstream", "{val_eng}");
        } else {
            assert!(eng_status.is_server_error() && val_eng["error"].is_string(), "{eng_status}: {val_eng}");
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
