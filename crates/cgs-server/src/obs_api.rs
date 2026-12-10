//! Axum HTTP handlers for Observational Survey Benchmarks, Custom CSV/TSV Upload,
//! and Quantitative Cross-Match Goodness-of-Fit Statistics.
//!
//! Exposes:
//! - `GET  /api/obs/surveys`
//! - `POST /api/obs/upload`
//! - `POST /api/obs/crossmatch`

use crate::AppState;
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::obs_benchmarks::{
    builtin_obs_surveys, crossmatch_observations_with_meta, filter_survey_points,
    parse_obs_table_with_meta, ObsDomain, ObsSurvey, ObsTableMeta,
};
use serde::{Deserialize, Serialize};

const MAX_CSV_BYTES: usize = 512 * 1024;
const MAX_CUSTOM_SURVEYS: usize = 32;

#[derive(Debug, Serialize)]
pub struct ObsSurveysResponse {
    pub surveys: Vec<ObsSurvey>,
    pub builtin_count: usize,
    pub custom_count: usize,
}

#[derive(Debug, Deserialize)]
pub struct ObsUploadRequest {
    pub name: String,
    pub csv_text: String,
    #[serde(default)]
    pub domain: Option<ObsDomain>,
    #[serde(default)]
    pub x_label: Option<String>,
    #[serde(default)]
    pub y_label: Option<String>,
    #[serde(default)]
    pub x_unit: Option<String>,
    #[serde(default)]
    pub y_unit: Option<String>,
    #[serde(default)]
    pub ion: Option<String>,
    #[serde(default)]
    pub citation: Option<String>,
    #[serde(default)]
    pub redshift_range: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ObsUploadResponse {
    pub survey: ObsSurvey,
}

#[derive(Debug, Deserialize)]
pub struct ObsCrossmatchRequest {
    pub survey_id: String,
    #[serde(default)]
    pub ion: Option<String>,
    #[serde(default)]
    pub sub_sample: Option<String>,
    #[serde(default)]
    pub use_x_alt: bool,
    #[serde(default)]
    pub use_log_y: Option<bool>,
    pub sim_x: Vec<f64>,
    pub sim_y: Vec<f64>,
}

const OBS_SURVEYS_CACHE_CONTROL: &str = "private, no-cache";

/// `GET /api/obs/surveys` — list all 6 built-in literature surveys plus any session custom surveys.
pub async fn obs_surveys_handler(
    State(state): State<AppState>,
    req_headers: HeaderMap,
) -> Response {
    let mut surveys = builtin_obs_surveys();
    let builtin_count = surveys.len();
    let custom = state
        .custom_obs_surveys
        .read()
        .map(|g| g.clone())
        .unwrap_or_default();
    let custom_count = custom.len();
    surveys.extend(custom);
    let payload = ObsSurveysResponse {
        surveys,
        builtin_count,
        custom_count,
    };
    crate::json_sha256_etag_response(&req_headers, &payload, OBS_SURVEYS_CACHE_CONTROL)
}

fn upsert_custom_survey(guard: &mut Vec<ObsSurvey>, mut survey: ObsSurvey) -> ObsSurvey {
    // Avoid colliding with built-in survey IDs before searching custom surveys for replacement
    if builtin_obs_surveys()
        .iter()
        .any(|b| b.id.eq_ignore_ascii_case(&survey.id))
    {
        survey.id = format!("{}_user", survey.id);
    }

    // Ensure unique ID if same name uploaded twice; replace existing custom survey with same ID.
    if let Some(pos) = guard
        .iter()
        .position(|s| s.id.eq_ignore_ascii_case(&survey.id))
    {
        guard[pos] = survey.clone();
    } else {
        if guard.len() >= MAX_CUSTOM_SURVEYS {
            guard.remove(0);
        }
        guard.push(survey.clone());
    }
    survey
}

/// `POST /api/obs/upload` — validate and store a user-uploaded CSV/TSV observational table.
pub async fn obs_upload_handler(
    State(state): State<AppState>,
    Json(req): Json<ObsUploadRequest>,
) -> Response {
    if req.csv_text.len() > MAX_CSV_BYTES {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(serde_json::json!({
                "error": format!("CSV/TSV table exceeds maximum allowed size ({MAX_CSV_BYTES} bytes)")
            })),
        )
            .into_response();
    }

    let meta = ObsTableMeta {
        domain: req.domain,
        x_label: req.x_label,
        y_label: req.y_label,
        x_unit: req.x_unit,
        y_unit: req.y_unit,
        ion: req.ion,
        citation: req.citation,
        redshift_range: req.redshift_range,
    };

    let csv_text = req.csv_text;
    let name = req.name;
    let mut survey =
        match tokio::task::spawn_blocking(move || parse_obs_table_with_meta(&csv_text, &name, &meta))
            .await
        {
            Ok(Ok(s)) => s,
            Ok(Err(msg)) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": msg })),
                )
                    .into_response();
            }
            Err(err) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({
                        "error": format!("CSV/TSV parse worker failed: {err}")
                    })),
                )
                    .into_response();
            }
        };

    if let Ok(mut guard) = state.custom_obs_surveys.write() {
        survey = upsert_custom_survey(&mut guard, survey);
    }

    (StatusCode::OK, Json(ObsUploadResponse { survey })).into_response()
}

/// Hard upper bound on simulation points accepted by `POST /api/obs/crossmatch`.
pub const MAX_OBS_CROSSMATCH_POINTS: usize = 50_000;

/// `POST /api/obs/crossmatch` — compute KS test, asymmetric/limit-aware $\chi^2_\nu$,
/// median offset, MAD scatter, and ApJ LaTeX + BibTeX provenance in Rust.
pub async fn obs_crossmatch_handler(
    State(state): State<AppState>,
    Json(req): Json<ObsCrossmatchRequest>,
) -> Response {
    if req.sim_x.is_empty() || req.sim_y.is_empty() || req.sim_x.len() != req.sim_y.len() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "sim_x and sim_y must be non-empty arrays of equal length"
            })),
        )
            .into_response();
    }
    if req.sim_x.len() > MAX_OBS_CROSSMATCH_POINTS {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Too many simulation points ({}, maximum allowed is {MAX_OBS_CROSSMATCH_POINTS})",
                    req.sim_x.len()
                )
            })),
        )
            .into_response();
    }

    let mut all = builtin_obs_surveys();
    if let Ok(guard) = state.custom_obs_surveys.read() {
        all.extend(guard.iter().cloned());
    }

    let survey = match all
        .into_iter()
        .find(|s| s.id.eq_ignore_ascii_case(req.survey_id.trim()))
    {
        Some(s) => s,
        None => {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({
                    "error": format!("Observational survey '{}' not found", req.survey_id)
                })),
            )
                .into_response();
        }
    };

    let filtered_points =
        filter_survey_points(&survey, req.ion.as_deref(), req.sub_sample.as_deref());
    if filtered_points.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Survey '{}' has no points matching ion={:?}, sub_sample={:?}",
                    survey.name, req.ion, req.sub_sample
                )
            })),
        )
            .into_response();
    }

    let use_log_y = req
        .use_log_y
        .unwrap_or(survey.domain == ObsDomain::IcmProfile);
    let sim_x = req.sim_x;
    let sim_y = req.sim_y;
    let use_x_alt = req.use_x_alt;
    let ion = req.ion;
    let sub_sample = req.sub_sample;

    let res = tokio::task::spawn_blocking(move || {
        crossmatch_observations_with_meta(
            &sim_x,
            &sim_y,
            &filtered_points,
            use_log_y,
            use_x_alt,
            Some(&survey),
            ion.as_deref(),
            sub_sample.as_deref(),
        )
    })
    .await;

    match res {
        Ok(result) => (StatusCode::OK, Json(result)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Observation cross-match task failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_app() -> axum::Router {
        let tmp = crate::test_temp::unique_test_dir("cgs-obs-api-test");
        let state = AppState::new(&tmp, &tmp);
        build_router(state)
    }

    #[tokio::test]
    async fn obs_surveys_upload_and_crossmatch_endpoints() {
        let app = test_app();

        // 1. GET /api/obs/surveys returns all 6 curated built-in surveys
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/obs/surveys")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["builtin_count"], 6);
        assert_eq!(json["custom_count"], 0);
        assert_eq!(json["surveys"].as_array().unwrap().len(), 6);

        // 2. POST /api/obs/upload parses and stores a custom CSV table
        let upload_payload = serde_json::json!({
            "name": "Custom CGM Pilot",
            "csv_text": "b_kpc,log_n,y_err_lo,y_err_hi,limit,ion\n30,14.5,0.1,0.1,=,OVI\n80,14.1,0.15,0.15,<,OVI\n120,13.9,0.12,0.12,=,OVI\n",
            "domain": "cgm_radial",
            "citation": "Pilot Survey 2026"
        });
        let resp_up = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/obs/upload")
                    .header("content-type", "application/json")
                    .body(Body::from(upload_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_up.status(), StatusCode::OK);
        let up_body = resp_up.into_body().collect().await.unwrap().to_bytes();
        let up_json: serde_json::Value = serde_json::from_slice(&up_body).unwrap();
        let custom_id = up_json["survey"]["id"].as_str().unwrap().to_string();
        assert_eq!(up_json["survey"]["points"].as_array().unwrap().len(), 3);

        // 3. POST /api/obs/crossmatch against built-in COS-Halos OVI
        let cm_payload = serde_json::json!({
            "survey_id": "cos_halos",
            "ion": "OVI",
            "sub_sample": "SF",
            "sim_x": [0.1, 0.25, 0.4, 0.6],
            "sim_y": [14.8, 14.55, 14.32, 13.95]
        });
        let resp_cm = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/obs/crossmatch")
                    .header("content-type", "application/json")
                    .body(Body::from(cm_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_cm.status(), StatusCode::OK);
        let cm_body = resp_cm.into_body().collect().await.unwrap().to_bytes();
        let cm_json: serde_json::Value = serde_json::from_slice(&cm_body).unwrap();
        assert!(cm_json["ks_p"].as_f64().unwrap() > 0.2);
        assert!(cm_json["chi2_red"].as_f64().unwrap() < 2.0);
        assert!(cm_json["n_det"].as_u64().unwrap() >= 8);
        assert!(!cm_json["bibtex"].as_str().unwrap().is_empty());
        assert!(!cm_json["latex_row"].as_str().unwrap().is_empty());

        // 4. POST /api/obs/crossmatch against the newly uploaded custom survey
        let cm_custom = serde_json::json!({
            "survey_id": custom_id,
            "ion": "OVI",
            "sim_x": [20.0, 70.0, 130.0],
            "sim_y": [14.55, 14.0, 13.85]
        });
        let resp_cm2 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/obs/crossmatch")
                    .header("content-type", "application/json")
                    .body(Body::from(cm_custom.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_cm2.status(), StatusCode::OK);
        let cm2_body = resp_cm2.into_body().collect().await.unwrap().to_bytes();
        let cm2_json: serde_json::Value = serde_json::from_slice(&cm2_body).unwrap();
        assert_eq!(cm2_json["n_det"], 2);
        assert_eq!(cm2_json["n_limits"], 1);
        assert!((cm2_json["limit_satisfaction_frac"].as_f64().unwrap() - 1.0).abs() < 1e-9);
    }

    #[tokio::test]
    async fn custom_survey_colliding_with_builtin_id_replaces_instead_of_duplicating() {
        // 1. Direct collision with a built-in survey ID ("cos_halos" -> "cos_halos_user")
        //    must replace on second upsert rather than inserting duplicate "cos_halos_user" entries.
        let mut store = Vec::new();
        let mut s = super::builtin_obs_surveys().into_iter().next().unwrap();
        s.id = "cos_halos".to_string();
        s.is_custom = true;
        let first = super::upsert_custom_survey(&mut store, s.clone());
        assert_eq!(first.id, "cos_halos_user");
        let second = super::upsert_custom_survey(&mut store, s);
        assert_eq!(second.id, "cos_halos_user");
        assert_eq!(
            store.len(),
            1,
            "upserting colliding built-in ID twice must replace cos_halos_user, not duplicate it"
        );

        // 2. End-to-end POST /api/obs/upload with same name twice replaces cleanly
        let tmp = std::env::temp_dir().join(format!("cgs_obs_dup_test_{}", std::process::id()));
        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state);

        let payload = serde_json::json!({
            "name": "cos_halos",
            "ion": "OVI",
            "csv_text": "x,y,y_err,limit\n0.2,14.5,0.1,det\n0.5,14.1,0.1,det\n"
        });
        for _ in 0..2 {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/obs/upload")
                        .header("content-type", "application/json")
                        .body(Body::from(payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
        }

        let resp_list = app
            .oneshot(
                Request::builder()
                    .uri("/api/obs/surveys")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_list.status(), StatusCode::OK);
        let list_json: serde_json::Value =
            serde_json::from_slice(&resp_list.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(list_json["custom_count"].as_u64().unwrap(), 1);
    }

    #[tokio::test]
    async fn obs_surveys_handler_supports_rfc9110_etag_304_and_invalidation() {
        use axum::http::header;

        let tmp = crate::test_temp::unique_test_dir("obs-surveys-etag");
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let app = build_router(state);

        // 1. Initial GET -> 200 OK with deterministic strong ETag and non-empty JSON body
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/obs/surveys")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);
        assert_eq!(
            r1.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("private, no-cache")
        );
        assert_eq!(
            r1.headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("MISS")
        );
        let etag1 = r1
            .headers()
            .get(header::ETAG)
            .and_then(|v| v.to_str().ok())
            .expect("GET /api/obs/surveys must emit ETag")
            .to_string();
        assert!(etag1.starts_with('"') && etag1.ends_with('"') && etag1.len() == 34);
        let b1 = r1.into_body().collect().await.unwrap().to_bytes();
        let v1: serde_json::Value = serde_json::from_slice(&b1).unwrap();
        assert_eq!(v1["custom_count"].as_u64(), Some(0));

        // 2. Conditional GET with matching If-None-Match (exact, weak list, *) -> 304 Not Modified
        for inm in [etag1.clone(), format!("\"other\", W/{etag1}"), "*".to_string()] {
            let r_304 = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/obs/surveys")
                        .header(header::IF_NONE_MATCH, inm)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r_304.status(), StatusCode::NOT_MODIFIED);
            assert_eq!(
                r_304.headers().get(header::ETAG).and_then(|v| v.to_str().ok()),
                Some(etag1.as_str())
            );
            assert_eq!(
                r_304
                    .headers()
                    .get(header::CACHE_CONTROL)
                    .and_then(|v| v.to_str().ok()),
                Some("private, no-cache")
            );
            assert_eq!(
                r_304
                    .headers()
                    .get("x-cgs-cache")
                    .and_then(|v| v.to_str().ok()),
                Some("HIT")
            );
            assert!(r_304
                .into_body()
                .collect()
                .await
                .unwrap()
                .to_bytes()
                .is_empty());
        }

        // 3. Conditional GET with non-matching If-None-Match -> 200 OK with full JSON body
        let r_miss = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/obs/surveys")
                    .header(header::IF_NONE_MATCH, "\"stale\"")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_miss.status(), StatusCode::OK);
        assert_eq!(
            r_miss.into_body().collect().await.unwrap().to_bytes(),
            b1
        );

        // 4. Upload a custom survey -> ETag must change so old ETag receives 200 OK
        let upload_payload = serde_json::json!({
            "name": "ETag Test Survey",
            "ion": "OVI",
            "csv_text": "x,y,y_err,limit\n0.2,14.5,0.1,det\n0.5,14.1,0.1,det\n"
        });
        let r_up = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/obs/upload")
                    .header("content-type", "application/json")
                    .body(Body::from(upload_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_up.status(), StatusCode::OK);

        let r_after = app
            .oneshot(
                Request::builder()
                    .uri("/api/obs/surveys")
                    .header(header::IF_NONE_MATCH, &etag1)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_after.status(), StatusCode::OK);
        let etag2 = r_after
            .headers()
            .get(header::ETAG)
            .and_then(|v| v.to_str().ok())
            .expect("updated GET /api/obs/surveys must emit new ETag")
            .to_string();
        assert_ne!(etag1, etag2, "ETag must change after custom survey upload");
        let b_after = r_after.into_body().collect().await.unwrap().to_bytes();
        let v_after: serde_json::Value = serde_json::from_slice(&b_after).unwrap();
        assert_eq!(v_after["custom_count"].as_u64(), Some(1));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
