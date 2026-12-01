//! Axum HTTP handlers for the Broadband SED Bayesian MCMC Fitter Lab:
//! - `POST /api/sed-fitter/run`: run Affine-Invariant Ensemble MCMC on observed broadband photometry
//! - `GET /api/sed-fitter/presets`: built-in galaxy presets + filter catalog

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::sed_fitter::{
    builtin_broadband_filters, builtin_sed_presets, run_sed_mcmc, BroadbandFilter,
    SedFitterRequest, SedPresetSpec,
};
use serde::Serialize;

/// `POST /api/sed-fitter/run`
pub async fn sed_fitter_run_handler(Json(req): Json<SedFitterRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || run_sed_mcmc(&req)).await;
    match res {
        Ok(Ok(out)) => Json(out).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("SED MCMC task failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Serialize)]
pub struct SedFitterPresetsResponse {
    pub presets: Vec<SedPresetSpec>,
    pub filters: Vec<BroadbandFilter>,
}

/// `GET /api/sed-fitter/presets`
pub async fn sed_fitter_presets_handler(req_headers: axum::http::HeaderMap) -> Response {
    let payload = SedFitterPresetsResponse {
        presets: builtin_sed_presets(),
        filters: builtin_broadband_filters(),
    };
    crate::json_cached_with_etag(&req_headers, &payload, "public, max-age=3600")
}
