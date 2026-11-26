//! Axum HTTP handlers for Wave 37B: Multi-Epoch Snapshot Time-Series & Evolution Movie Studio.
//!
//! Endpoints:
//! - `POST /api/timeseries/open`: Build & cache a multi-epoch sequence, locked global bounds,
//!   bounded LRU frame cache, and synchronized astrophysical metric track.
//! - `GET /api/timeseries/manifest`: Return active sequence manifest, cache occupancy, locked
//!   bounds, and synchronized metric track.
//! - `POST /api/timeseries/frame`: Return temporally interpolated 2D projection/slice under
//!   locked global bounds + interpolated cosmic time, redshift, and metrics at fractional `t_float`.
//!
//! All heavy numerical compute runs inside `tokio::task::spawn_blocking` + `rayon`.

use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::timeseries::{
    TimeSeriesFrameRequest, TimeSeriesFrameResponse, TimeSeriesManifestResponse,
    TimeSeriesOpenRequest, TimeSeriesSession,
};

/// `POST /api/timeseries/open`
pub async fn timeseries_open_handler(
    State(state): State<AppState>,
    Json(req): Json<TimeSeriesOpenRequest>,
) -> Response {
    let ts_slot = state.active_timeseries.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<TimeSeriesManifestResponse, String> {
        let (session, elapsed_ms) = TimeSeriesSession::open(&req)?;
        let resp = session.manifest_response(elapsed_ms);
        let mut guard = ts_slot
            .write()
            .map_err(|_| "Time-series session lock poisoned".to_string())?;
        *guard = Some(session);
        Ok(resp)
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
            Json(serde_json::json!({ "error": format!("Time-series open worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/timeseries/manifest`
pub async fn timeseries_manifest_handler(State(state): State<AppState>) -> Response {
    let guard = match state.active_timeseries.read() {
        Ok(g) => g,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "Time-series session lock poisoned" })),
            )
                .into_response();
        }
    };
    match guard.as_ref() {
        Some(session) => (StatusCode::OK, Json(session.manifest_response(0.0))).into_response(),
        None => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({
                "error": "No active time-series sequence; call POST /api/timeseries/open first"
            })),
        )
            .into_response(),
    }
}

/// `POST /api/timeseries/frame`
pub async fn timeseries_frame_handler(
    State(state): State<AppState>,
    Json(req): Json<TimeSeriesFrameRequest>,
) -> Response {
    let ts_slot = state.active_timeseries.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<TimeSeriesFrameResponse, String> {
        let mut guard = ts_slot
            .write()
            .map_err(|_| "Time-series session lock poisoned".to_string())?;
        let session = guard.as_mut().ok_or_else(|| {
            "No active time-series sequence; call POST /api/timeseries/open first".to_string()
        })?;
        session.render_interpolated_frame(&req)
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
            Json(serde_json::json!({ "error": format!("Time-series frame worker failed: {e}") })),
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
    async fn api_timeseries_open_manifest_and_frame_end_to_end() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-timeseries-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state);

        // 1. POST /api/timeseries/open (evolving_cgm_outflow, 64x64, cap 6)
        let resp_open = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/timeseries/open")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"demo_preset":"evolving_cgm_outflow","field":"nh","view":"edge","grid_size":64,"max_cached_frames":6}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_open.status(), StatusCode::OK);
        let j_open: serde_json::Value = serde_json::from_slice(
            &resp_open.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(
            j_open["sequence"]["epochs"].as_array().unwrap().len(),
            8
        );
        assert_eq!(j_open["max_cached_frames"].as_u64().unwrap(), 6);
        assert!(j_open["cached_frames"].as_u64().unwrap() <= 6);
        let bounds = j_open["locked_joint_bounds"].as_array().unwrap();
        let lo = bounds[0].as_f64().unwrap();
        let hi = bounds[1].as_f64().unwrap();
        assert!(hi > lo);

        // 2. GET /api/timeseries/manifest
        let resp_man = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/timeseries/manifest")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_man.status(), StatusCode::OK);
        let j_man: serde_json::Value = serde_json::from_slice(
            &resp_man.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(
            j_man["sequence"]["metric_track"]["epochs"]
                .as_array()
                .unwrap()
                .len(),
            8
        );
        assert_eq!(j_man["locked_joint_bounds"][0].as_f64().unwrap(), lo);
        assert_eq!(j_man["locked_joint_bounds"][1].as_f64().unwrap(), hi);

        // 3. POST /api/timeseries/frame at fractional t_float = 3.5 with slice enabled
        let resp_f35 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/timeseries/frame")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"t_float":3.5,"field":"nh","view":"edge","include_slice":true}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_f35.status(), StatusCode::OK);
        let j_f35: serde_json::Value = serde_json::from_slice(
            &resp_f35.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j_f35["epoch_low"].as_u64().unwrap(), 3);
        assert_eq!(j_f35["epoch_high"].as_u64().unwrap(), 4);
        assert!((j_f35["alpha"].as_f64().unwrap() - 0.5).abs() < 1e-6);
        assert_eq!(j_f35["size"].as_u64().unwrap(), 64);
        assert_eq!(j_f35["values"].as_array().unwrap().len(), 64 * 64);
        assert_eq!(j_f35["slice_values"].as_array().unwrap().len(), 64 * 64);
        assert_eq!(j_f35["locked_joint_bounds"][0].as_f64().unwrap(), lo);
        assert_eq!(j_f35["locked_joint_bounds"][1].as_f64().unwrap(), hi);
        assert!(j_f35["cached_frames"].as_u64().unwrap() <= 6);

        // 4. Switch to cluster_merger_shock preset and test O VI field
        let resp_cluster = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/timeseries/open")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"demo_preset":"cluster_merger_shock","field":"temp","view":"face","grid_size":64}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_cluster.status(), StatusCode::OK);
        let j_cl: serde_json::Value = serde_json::from_slice(
            &resp_cluster.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(
            j_cl["sequence"]["demo_preset"].as_str().unwrap(),
            "cluster_merger_shock"
        );
        assert_eq!(j_cl["sequence"]["epochs"].as_array().unwrap().len(), 8);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
