//! Axum HTTP handlers for Wave 43B (GitHub Issue #179) — Bayesian Photoionization &
//! MCMC / Nested-Sampling Absorber Inference Lab:
//! - `POST /api/bayesian/infer` (and alias `POST /api/bayes/infer-absorber`):
//!   Goodman & Weare (2010) affine-invariant ensemble MCMC on the CLOUDY c17.03 / FG11 and c23.01 / FG20 grids
//!   with Fumagalli+16 censored upper/lower limit likelihood, 1D/2D corner posteriors,
//!   derived $(\log U, \log L_{\rm cloud}, \log P/k_B)$, posterior predictive ion checks,
//!   and optional inline Skilling nested-sampling Bayes factor.
//! - `POST /api/bayesian/model-compare` (and alias `POST /api/bayes/model-compare`):
//!   4-model Skilling (2004) nested-sampling evidence comparison (`c17/FG11` vs `c23/FG20`
//!   vs 2-Phase PIE+CIE vs Pure CIE).
//! - `GET /api/bayesian/presets` (and alias `GET /api/bayes/presets`):
//!   Built-in COS-Halos / CCC / KODIAQ benchmark absorber systems.
//! - `POST /api/bayesian/export` (and alias `POST /api/bayes/export`):
//!   Export ApJ LaTeX `deluxetable*` or posterior CSV directly from inference input or cached result.

use axum::{
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::bayesian_absorber::{
    builtin_absorber_presets, compare_absorber_models, format_bayesian_apj_latex,
    format_bayesian_csv, infer_absorber, AbsorberPreset, BayesianInferRequest,
    BayesianInferResult, ModelCompareRequest, MAX_BAYESIAN_OBSERVATIONS,
};
use serde::{Deserialize, Serialize};

/// `POST /api/bayesian/infer` & `POST /api/bayes/infer-absorber`
pub async fn bayesian_infer_handler(Json(req): Json<BayesianInferRequest>) -> Response {
    if req.observations.len() > MAX_BAYESIAN_OBSERVATIONS {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Too many ion column-density constraints ({}, maximum allowed is {MAX_BAYESIAN_OBSERVATIONS})",
                    req.observations.len()
                )
            })),
        )
            .into_response();
    }
    let res = tokio::task::spawn_blocking(move || infer_absorber(&req)).await;
    match res {
        Ok(Ok(out)) => Json(out).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Bayesian inference task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/bayesian/model-compare` & `POST /api/bayes/model-compare`
pub async fn bayesian_model_compare_handler(Json(req): Json<ModelCompareRequest>) -> Response {
    if req.observations.len() > MAX_BAYESIAN_OBSERVATIONS {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Too many ion column-density constraints ({}, maximum allowed is {MAX_BAYESIAN_OBSERVATIONS})",
                    req.observations.len()
                )
            })),
        )
            .into_response();
    }
    let res = tokio::task::spawn_blocking(move || compare_absorber_models(&req)).await;
    match res {
        Ok(Ok(out)) => Json(out).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Model comparison task failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Serialize)]
pub struct BayesianPresetsResponse {
    pub count: usize,
    pub presets: Vec<AbsorberPreset>,
}

/// `GET /api/bayesian/presets` & `GET /api/bayes/presets`
pub async fn bayesian_presets_handler() -> Json<BayesianPresetsResponse> {
    let presets = builtin_absorber_presets();
    Json(BayesianPresetsResponse {
        count: presets.len(),
        presets,
    })
}

/// Request payload for `POST /api/bayesian/export` & `POST /api/bayes/export`.
#[derive(Debug, Deserialize)]
pub struct BayesianExportRequest {
    /// Export format: `"latex"` (ApJ `deluxetable*`) or `"csv"` (posterior summary + samples).
    #[serde(default = "default_export_format")]
    pub format: String,
    /// Optional already-computed result to format without re-running MCMC.
    #[serde(default)]
    pub result: Option<BayesianInferResult>,
    /// Optional inference request to execute and export if `result` is not provided.
    #[serde(default)]
    pub infer_request: Option<BayesianInferRequest>,
}

fn default_export_format() -> String {
    "latex".to_string()
}

/// `POST /api/bayesian/export` & `POST /api/bayes/export`
pub async fn bayesian_export_handler(Json(req): Json<BayesianExportRequest>) -> Response {
    let format = req.format.trim().to_ascii_lowercase();
    let res = tokio::task::spawn_blocking(move || -> Result<(String, &'static str, &'static str), String> {
        let inferred = match (req.result, req.infer_request) {
            (Some(r), _) => r,
            (None, Some(ir)) => infer_absorber(&ir)?,
            (None, None) => {
                return Err("Provide either 'result' or 'infer_request' to export".into())
            }
        };
        match format.as_str() {
            "csv" => Ok((
                format_bayesian_csv(&inferred),
                "text/csv; charset=utf-8",
                "cgs_bayesian_posterior.csv",
            )),
            "latex" | "tex" | "apj" => Ok((
                format_bayesian_apj_latex(&inferred),
                "text/plain; charset=utf-8",
                "cgs_bayesian_posterior.tex",
            )),
            other => Err(format!(
                "Unsupported export format '{other}' (expected 'latex' or 'csv')"
            )),
        }
    })
    .await;

    match res {
        Ok(Ok((body, content_type, filename))) => {
            let mut resp = (StatusCode::OK, body).into_response();
            let headers = resp.headers_mut();
            headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
            if let Ok(cd) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
                headers.insert(header::CONTENT_DISPOSITION, cd);
            }
            resp
        }
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Export task failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> axum::Router {
        let state = AppState::new("nonexistent-ui-dir", crate::test_temp::unique_test_dir("cgs-w43b-test"));
        build_router(state)
    }

    #[tokio::test]
    async fn test_api_bayesian_presets_infer_compare_and_export() {
        let app = test_router();

        // 1. GET /api/bayes/presets
        let resp_presets = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/bayes/presets")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_presets.status(), StatusCode::OK);
        let j_presets: serde_json::Value = serde_json::from_slice(
            &resp_presets.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!(j_presets["count"].as_u64().unwrap() >= 4);
        let first_preset = &j_presets["presets"][0];

        // 2. POST /api/bayesian/infer (primary alias) with fast budget
        let infer_payload = serde_json::json!({
            "observations": first_preset["observations"],
            "redshift": first_preset["redshift"],
            "cloudy_model": "c23-fg20",
            "model_kind": "single_phase_pie",
            "n_walkers": 24,
            "n_burn": 80,
            "n_steps": 140,
            "seed": 4301,
            "compute_evidence": true,
            "n_live": 56,
            "system_name": first_preset["name"]
        });

        let resp_infer = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/bayesian/infer")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(infer_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_infer.status(), StatusCode::OK);
        let infer_bytes = resp_infer.into_body().collect().await.unwrap().to_bytes();
        let j_infer: serde_json::Value = serde_json::from_slice(&infer_bytes).unwrap();
        assert_eq!(j_infer["parameters"].as_array().unwrap().len(), 6);
        assert_eq!(j_infer["corner_pairs"].as_array().unwrap().len(), 15);
        assert!(j_infer["evidence_summary"]["delta_ln_z_two_vs_one"].is_number());
        assert!(j_infer["apj_latex"]
            .as_str()
            .unwrap()
            .contains("\\begin{deluxetable*}"));

        // 3. POST /api/bayes/model-compare
        let cmp_payload = serde_json::json!({
            "observations": j_presets["presets"][1]["observations"],
            "redshift": j_presets["presets"][1]["redshift"],
            "n_live": 64,
            "seed": 4309
        });
        let resp_cmp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/bayes/model-compare")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(cmp_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_cmp.status(), StatusCode::OK);
        let j_cmp: serde_json::Value =
            serde_json::from_slice(&resp_cmp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(j_cmp["models"].as_array().unwrap().len(), 4);

        // 4. POST /api/bayes/export (CSV)
        let export_payload = serde_json::json!({
            "format": "csv",
            "result": j_infer
        });
        let resp_exp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/bayes/export")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(export_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_exp.status(), StatusCode::OK);
        let csv_text = String::from_utf8(
            resp_exp
                .into_body()
                .collect()
                .await
                .unwrap()
                .to_bytes()
                .to_vec(),
        )
        .unwrap();
        assert!(csv_text.contains("log_nh,log_z,log_t,log_n_hi,log_u,log_l_kpc"));
    }

    #[tokio::test]
    async fn test_api_bayesian_rejects_invalid_inputs_with_400() {
        let app = test_router();
        let valid_obs = serde_json::json!([
            { "ion": "HI", "log_n": 15.2, "sigma": 0.12, "flag": "detection" }
        ]);

        // 1. Out-of-range redshift (-0.5) -> HTTP 400
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/bayesian/infer")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "observations": valid_obs,
                            "redshift": -0.5,
                            "compute_evidence": false
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // 2. Non-positive sigma (0.0) -> HTTP 400
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/bayesian/infer")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "observations": [
                                { "ion": "HI", "log_n": 15.2, "sigma": 0.0, "flag": "detection" }
                            ],
                            "redshift": 0.2,
                            "compute_evidence": false
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // 3. Inverted priors.log_nh ([0.0, -3.0]) -> HTTP 400
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/bayesian/infer")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "observations": valid_obs,
                            "redshift": 0.2,
                            "priors": { "log_nh": [0.0, -3.0] },
                            "compute_evidence": false
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // 4. Out-of-range redshift on /api/bayes/model-compare -> HTTP 400
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/bayes/model-compare")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "observations": valid_obs,
                            "redshift": 4.0
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }
}
