//! HTTP API handlers for the Wave 87C Multi-Instrument Synthetic IFU Spectroscopy Data-Cube Engine.

use crate::AppState;
use axum::{extract::State, http::StatusCode, response::IntoResponse, Json};
use cgs_core::synthetic_ifu::{
    get_synthetic_ifu_instruments, synthesize_ifu_cube, synthesize_ifu_fits, SyntheticIfuRequest,
};
use std::sync::Arc;

/// Default maximum number of concurrent blocking synthetic IFU cube syntheses per server.
pub const MAX_CONCURRENT_SYNTHETIC_IFU: usize = 4;

/// `GET /api/science/synthetic-ifu/instruments` — list built-in IFU instrument presets
/// (VLT/MUSE WFM, Keck/KCWI Blue Medium, JWST/NIRSpec IFU, XRISM/Resolve).
pub async fn instruments_handler(req_headers: axum::http::HeaderMap) -> impl IntoResponse {
    crate::json_cached_with_etag(
        &req_headers,
        &serde_json::json!({
            "instruments": get_synthetic_ifu_instruments(),
        }),
        "public, max-age=3600",
    )
}

/// `POST /api/science/synthetic-ifu` — synthesize a 3D `(x, y, lambda)` IFU data cube
/// with Gaussian LSF + PSF convolution and photon/read noise, returning 2D moment maps
/// (M0, M1, M2), circular aperture 1D spectrum, flux-conservation diagnostics, and
/// instrument metadata.
pub async fn synthesize_handler(
    State(state): State<AppState>,
    Json(req): Json<SyntheticIfuRequest>,
) -> impl IntoResponse {
    let permit = match Arc::clone(&state.synthetic_ifu_sem).acquire_owned().await {
        Ok(permit) => permit,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "error": "Synthetic IFU concurrency semaphore closed"
                })),
            )
                .into_response();
        }
    };

    match tokio::task::spawn_blocking(move || {
        let _permit = permit;
        synthesize_ifu_cube(&req)
    })
    .await
    {
        Ok(Ok(res)) => match serde_json::to_value(res) {
            Ok(val) => (StatusCode::OK, Json(val)).into_response(),
            Err(err) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "error": format!("Failed to serialize synthetic IFU result: {err}")
                })),
            )
                .into_response(),
        },
        Ok(Err(err)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Synthetic IFU worker failed: {err}")
            })),
        )
            .into_response(),
    }
}

/// `POST /api/science/synthetic-ifu/fits`: synthesize the cube and return it as a FITS 4.0
/// file with a celestial + spectral WCS.
pub async fn fits_handler(
    State(state): State<AppState>,
    Json(req): Json<SyntheticIfuRequest>,
) -> axum::response::Response {
    let permit = match Arc::clone(&state.synthetic_ifu_sem).acquire_owned().await {
        Ok(permit) => permit,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "Synthetic IFU concurrency semaphore closed" })),
            )
                .into_response();
        }
    };
    match tokio::task::spawn_blocking(move || {
        let _permit = permit;
        synthesize_ifu_fits(&req)
    })
    .await
    {
        Ok(Ok((res, bytes))) => {
            let filename = format!("halosight-ifu-{}-z{:.4}.fits", res.instrument.id, res.redshift);
            (
                StatusCode::OK,
                [
                    (axum::http::header::CONTENT_TYPE, "application/fits".to_string()),
                    (
                        axum::http::header::CONTENT_DISPOSITION,
                        format!("attachment; filename=\"{filename}\""),
                    ),
                ],
                bytes,
            )
                .into_response()
        }
        Ok(Err(err)) => (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": err }))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Synthetic IFU worker failed: {err}") })),
        )
            .into_response(),
    }
}

/// Simulation PPV cube request shared by `/api/ifu/load` (`ppv`) and `/api/science/ppv/fits`.
/// The opened snapshot is used.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct PpvCubeRequest {
    pub line: String,
    #[serde(default)]
    pub view: Option<String>,
    /// Full image width in units of the snapshot virial radius (default 2, as the 2D maps).
    #[serde(default)]
    pub width_rvir: Option<f64>,
    #[serde(default)]
    pub n_pix: Option<usize>,
    #[serde(default)]
    pub n_chan: Option<usize>,
    #[serde(default)]
    pub dv_kms: Option<f64>,
    #[serde(default)]
    pub instrument: Option<cgs_core::synthetic_ifu::SyntheticIfuInstrument>,
}

impl PpvCubeRequest {
    pub(crate) fn resolve(
        &self,
        snap: &cgs_core::GasSnapshot,
    ) -> Result<cgs_core::ppv::PpvRequest, String> {
        let width_rvir = self.width_rvir.unwrap_or(2.0);
        if !(width_rvir.is_finite() && (0.01..=20.0).contains(&width_rvir)) {
            return Err("width_rvir must be in [0.01, 20]".to_string());
        }
        let camera = crate::xray_maps_api::resolve_camera(snap, self.view.as_deref(), None, None, None);
        Ok(cgs_core::ppv::PpvRequest {
            line: self.line.clone(),
            camera,
            half_extent_kpc: 0.5 * width_rvir * snap.meta.rvir_kpc.max(1.0),
            depth_kpc: None,
            n_pix: self.n_pix.unwrap_or(64),
            n_chan: self.n_chan.unwrap_or(128),
            dv_kms: self.dv_kms,
            instrument: self.instrument,
        })
    }
}

/// `POST /api/science/ppv/fits`: PPV emission cube of the active snapshot as FITS with WCS.
pub async fn ppv_fits_handler(
    State(state): State<AppState>,
    Json(req): Json<PpvCubeRequest>,
) -> axum::response::Response {
    let loaded = match state.active_snapshot() {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };
    let demo = crate::api_helpers::demo_prefix(&loaded.snapshot);
    let permit = match Arc::clone(&state.synthetic_ifu_sem).acquire_owned().await {
        Ok(permit) => permit,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "Synthetic IFU concurrency semaphore closed" })),
            )
                .into_response();
        }
    };
    let res = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let ppv = req.resolve(&loaded.snapshot)?;
        let cube = cgs_core::ppv::render_ppv_cube(&loaded.snapshot, &ppv)?;
        cgs_core::ppv::ppv_cube_fits(&cube).map(|b| (cube.line_id, cube.redshift, b))
    })
    .await;
    match res {
        Ok(Ok((line, z, bytes))) => {
            let filename = format!("{demo}halosight-ppv-{}-z{z:.4}.fits", line.replace('.', "p"));
            (
                StatusCode::OK,
                [
                    (axum::http::header::CONTENT_TYPE, "application/fits".to_string()),
                    (
                        axum::http::header::CONTENT_DISPOSITION,
                        format!("attachment; filename=\"{filename}\""),
                    ),
                ],
                bytes,
            )
                .into_response()
        }
        Ok(Err(err)) => (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": err }))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("PPV worker failed: {err}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[tokio::test]
    async fn axum_synthetic_ifu_endpoint_contract_and_validation() {
        let state = AppState::new("ui/dist", "/tmp/cgs-synthetic-ifu-test-cache");
        let app = build_router(state);

        // 1. GET /api/science/synthetic-ifu/instruments
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/science/synthetic-ifu/instruments")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let instruments = json["instruments"].as_array().expect("instruments array");
        assert_eq!(instruments.len(), 4);

        // 2. POST /api/science/synthetic-ifu for each of the 4 instruments
        for inst_id in [
            "muse_wfm",
            "kcwi_blue_medium",
            "jwst_nirspec_ifu",
            "xrism_resolve",
        ] {
            let payload = serde_json::json!({
                "instrument": inst_id,
                // NIRSpec high-res gratings start at 8100 A, so H-alpha needs z >~ 0.23.
                "redshift": if inst_id == "jwst_nirspec_ifu" { 0.5 } else { 0.05 },
                "nx": 12,
                "ny": 12,
                "n_wave": 48,
                "include_noise": false
            });
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/science/synthetic-ifu")
                        .header("content-type", "application/json")
                        .body(Body::from(payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "failed for {inst_id}");
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            let out: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(out["instrument"]["id"].as_str().unwrap(), inst_id);
            assert_eq!(out["moments"]["moment0_sb"].as_array().unwrap().len(), 144);
            assert_eq!(
                out["moments"]["moment1_vel_kms"].as_array().unwrap().len(),
                144
            );
            assert_eq!(
                out["moments"]["moment2_disp_kms"].as_array().unwrap().len(),
                144
            );
            assert_eq!(
                out["aperture_spectrum"]["wavelength_a"]
                    .as_array()
                    .unwrap()
                    .len(),
                48
            );
            assert_eq!(
                out["aperture_spectrum"]["flux"].as_array().unwrap().len(),
                48
            );
            assert!(
                out["diagnostics"]["convolution_flux_rel_err"]
                    .as_f64()
                    .unwrap()
                    < 1e-10
            );
        }

        // 3. POST /api/science/synthetic-ifu with out-of-band redshift -> 400
        let bad = serde_json::json!({
            "instrument": "muse_wfm",
            "redshift": 2.0,
            "nx": 12,
            "ny": 12,
            "n_wave": 48
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/science/synthetic-ifu")
                    .header("content-type", "application/json")
                    .body(Body::from(bad.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn axum_synthetic_ifu_fits_download_and_viewer_load() {
        let state = AppState::new("ui/dist", "/tmp/cgs-synthetic-ifu-fits-test-cache");
        let app = build_router(state);
        let synth = serde_json::json!({
            "instrument": "xrism_resolve", "redshift": 0.02, "nx": 6, "ny": 6,
            "n_wave": 32, "include_noise": false
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/science/synthetic-ifu/fits")
                    .header("content-type", "application/json")
                    .body(Body::from(synth.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers()["content-type"], "application/fits");
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let hdr = cgs_core::fits_export::inspect_fits_header(&bytes).expect("valid FITS");
        assert_eq!(hdr.axes, vec![6, 6, 32]);
        assert_eq!(hdr.ctype[2], "WAVE");

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ifu/load")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::json!({ "synthetic": synth }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let out: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(out["metadata"]["nspec"], 32);
        assert_eq!(out["metadata"]["telescope"], "XRISM/Resolve Microcalorimeter");
        assert_eq!(out["metadata"]["redshift"], 0.02);
    }

    #[tokio::test]
    async fn axum_ppv_fits_download_and_viewer_load() {
        let state = AppState::new("ui/dist", "/tmp/cgs-ppv-fits-test-cache").with_demo();
        let app = build_router(state);
        let ppv = serde_json::json!({ "line": "Ha_6563", "n_pix": 16, "n_chan": 48, "dv_kms": 15.0 });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/science/ppv/fits")
                    .header("content-type", "application/json")
                    .body(Body::from(ppv.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let hdr = cgs_core::fits_export::inspect_fits_header(&bytes).expect("valid FITS");
        assert_eq!(hdr.axes, vec![16, 16, 48]);
        assert_eq!(hdr.ctype, vec!["RA---TAN", "DEC--TAN", "WAVE"]);

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ifu/load")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::json!({ "ppv": ppv }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let out: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(out["metadata"]["nspec"], 48);

        // Summed doublets have no exact line profile.
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/science/ppv/fits")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::json!({ "line": "OVI_1032" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn axum_synthetic_ifu_respects_concurrency_semaphore() {
        let state = AppState::new("ui/dist", "/tmp/cgs-synthetic-ifu-sem-test-cache")
            .with_synthetic_ifu_concurrency(1);
        let sem = state.synthetic_ifu_sem.clone();
        let app = build_router(state);

        let held_permit = sem.acquire_owned().await.unwrap();
        let payload = serde_json::json!({
            "instrument": "muse_wfm",
            "redshift": 0.05,
            "nx": 8,
            "ny": 8,
            "n_wave": 32,
            "include_noise": false
        });
        let app_clone = app.clone();
        let mut handle = tokio::spawn(async move {
            app_clone
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/science/synthetic-ifu")
                        .header("content-type", "application/json")
                        .body(Body::from(payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap()
        });

        let timed_out =
            tokio::time::timeout(std::time::Duration::from_millis(60), &mut handle).await;
        assert!(
            timed_out.is_err(),
            "synthetic IFU synthesis completed despite exhausted concurrency semaphore"
        );

        drop(held_permit);
        let resp = handle.await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
    }
}
