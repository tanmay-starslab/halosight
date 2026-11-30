//! `POST /api/maps/render` and `POST /api/maps/fits`: general temet-style field maps
//! (any field, any weight; column, weighted, slice, max/min IP; face-on, edge-on, axis views).

use crate::xray_maps_api::{resolve_camera, resolve_target_snapshot};
use crate::AppState;
use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::maps::{
    export_field_map_fits, render_field_map, FieldMap, MapField, MapMethod, MapRequest, MapWeight,
    MAX_MAP_PIX,
};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub struct MapRenderRequest {
    #[serde(default)]
    pub field: Option<String>,
    #[serde(default)]
    pub weight: Option<String>,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub view: Option<String>,
    /// Full image width in units of the snapshot virial radius (default 2).
    #[serde(default)]
    pub width_rvir: Option<f64>,
    /// Explicit half-width [kpc]; overrides `width_rvir`.
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    /// LOS depth (or slice thickness) in units of the image width.
    #[serde(default)]
    pub depth_fac: Option<f64>,
    #[serde(default)]
    pub n_pix: Option<usize>,
    /// Forces a demo snapshot (`cgm` or `icm`) even when a snapshot is loaded.
    #[serde(default)]
    pub demo_scale: Option<String>,
    /// Scale of the selected object (`ISM`/`CGM`/`ICM`/`IGM`); picks the demo when nothing is
    /// loaded (`ICM` gives the cluster, everything else the CGM halo).
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub right: Option<[f64; 3]>,
    #[serde(default)]
    pub up: Option<[f64; 3]>,
    #[serde(default)]
    pub los: Option<[f64; 3]>,
}

fn bad_request(msg: String) -> Box<Response> {
    Box::new(
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
    )
}

async fn render(state: &AppState, req: MapRenderRequest) -> Result<FieldMap, Box<Response>> {
    let field_name = req.field.as_deref().unwrap_or("nH");
    let field = MapField::from_name(field_name)
        .ok_or_else(|| bad_request(format!("Unsupported map field '{field_name}'")))?;
    let weight_name = req.weight.as_deref().unwrap_or("mass");
    let weight = MapWeight::from_name(weight_name)
        .ok_or_else(|| bad_request(format!("Unsupported map weight '{weight_name}'")))?;
    let width_rvir = req.width_rvir.unwrap_or(2.0);
    let depth_fac = req.depth_fac.filter(|d| d.is_finite() && *d > 0.0);
    if !(width_rvir.is_finite() && (0.01..=20.0).contains(&width_rvir)) {
        return Err(bad_request("width_rvir must be in [0.01, 20]".to_string()));
    }
    let method_name = req.method.as_deref().unwrap_or("column");
    let active = state.loaded.read().ok().and_then(|g| g.clone());
    let loaded = match (req.demo_scale.as_deref(), active) {
        (None, Some(active)) => active,
        (Some(demo), _) => resolve_target_snapshot(state, Some(demo)).0,
        (None, None) => {
            let icm = req
                .scale
                .as_deref()
                .is_some_and(|s| s.eq_ignore_ascii_case("icm"));
            resolve_target_snapshot(state, Some(if icm { "icm" } else { "cgm" })).0
        }
    };
    let snap_rvir = loaded.snapshot.meta.rvir_kpc;
    let half = req
        .half_extent_kpc
        .filter(|h| h.is_finite() && *h > 0.0)
        .unwrap_or(0.5 * width_rvir * snap_rvir.max(1.0));
    let depth_kpc = depth_fac.map(|f| f * 2.0 * half);
    // Slices default to 10% of the image width.
    let method = MapMethod::from_name(method_name, Some(depth_kpc.unwrap_or(0.2 * half)))
        .ok_or_else(|| bad_request(format!("Unsupported map method '{method_name}'")))?;
    let n_pix = req.n_pix.unwrap_or(256).clamp(16, MAX_MAP_PIX);
    let (view, right, up, los) = (req.view, req.right, req.up, req.los);

    let res = tokio::task::spawn_blocking(move || {
        let camera = resolve_camera(&loaded.snapshot, view.as_deref(), right, up, los);
        let map_req = MapRequest {
            field,
            weight,
            method,
            camera,
            half_extent_kpc: half,
            depth_kpc,
            n_pix,
        };
        render_field_map(&loaded.snapshot, &map_req)
    })
    .await;
    match res {
        Ok(Ok(map)) => Ok(map),
        Ok(Err(msg)) => Err(bad_request(msg)),
        Err(e) => Err(Box::new(
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Map task failed: {e}") })),
            )
                .into_response(),
        )),
    }
}

/// `POST /api/maps/render` returns a [`FieldMap`] as JSON (NaN pixels serialise as `null`).
pub async fn maps_render_handler(
    State(state): State<AppState>,
    Json(req): Json<MapRenderRequest>,
) -> Response {
    match render(&state, req).await {
        Ok(map) => Json(map).into_response(),
        Err(resp) => *resp,
    }
}

/// `POST /api/maps/fits` returns the same map as a 2D FITS/WCS file.
pub async fn maps_fits_handler(
    State(state): State<AppState>,
    Json(req): Json<MapRenderRequest>,
) -> Response {
    let map = match render(&state, req).await {
        Ok(map) => map,
        Err(resp) => return *resp,
    };
    let bytes = export_field_map_fits(&map);
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/fits"),
    );
    let safe: String = format!("cgs_map_{}_{}", map.field, map.method)
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if let Ok(val) = HeaderValue::from_str(&format!("attachment; filename=\"{safe}.fits\"")) {
        headers.insert(header::CONTENT_DISPOSITION, val);
    }
    (StatusCode::OK, headers, bytes).into_response()
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    async fn post(uri: &str, body: serde_json::Value) -> (StatusCode, axum::body::Bytes) {
        let state = AppState::new(
            "nonexistent-ui-dir",
            std::env::temp_dir().join("cgs-maps-test"),
        );
        let resp = build_router(state)
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(uri)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = resp.status();
        (status, resp.into_body().collect().await.unwrap().to_bytes())
    }

    #[tokio::test]
    async fn render_mass_weighted_temperature_edge_on() {
        let (status, bytes) = post(
            "/api/maps/render",
            serde_json::json!({
                "field": "T", "weight": "mass", "method": "weighted",
                "view": "edge", "n_pix": 64, "demo_scale": "cgm"
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["width"], 64);
        assert_eq!(json["view"], "edge");
        assert_eq!(json["log"], true);
        assert_eq!(json["values"].as_array().unwrap().len(), 64 * 64);
        let p99 = json["p99"].as_f64().unwrap();
        assert!((3.0..9.0).contains(&p99), "log T p99 {p99}");
    }

    #[tokio::test]
    async fn defaults_to_the_cgm_demo_unless_the_object_is_a_cluster() {
        let name = |body: serde_json::Value| async move {
            let (status, bytes) = post("/api/maps/render", body).await;
            assert_eq!(status, StatusCode::OK);
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            json["snapshot_name"].as_str().unwrap().to_string()
        };
        let cgm = name(serde_json::json!({ "n_pix": 16, "demo_scale": "cgm" })).await;
        let icm = name(serde_json::json!({ "n_pix": 16, "demo_scale": "icm" })).await;
        assert_ne!(cgm, icm);
        assert_eq!(name(serde_json::json!({ "n_pix": 16 })).await, cgm);
        assert_eq!(
            name(serde_json::json!({ "n_pix": 16, "scale": "CGM" })).await,
            cgm
        );
        assert_eq!(
            name(serde_json::json!({ "n_pix": 16, "scale": "ICM" })).await,
            icm
        );
    }

    #[tokio::test]
    async fn rejects_column_of_intensive_field_and_unknown_field() {
        let (status, _) = post(
            "/api/maps/render",
            serde_json::json!({ "field": "T", "method": "column", "demo_scale": "cgm" }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        let (status, _) = post(
            "/api/maps/render",
            serde_json::json!({ "field": "nope", "demo_scale": "cgm" }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn fits_variant_returns_fits() {
        let (status, bytes) = post(
            "/api/maps/fits",
            serde_json::json!({ "field": "O VI", "n_pix": 32, "demo_scale": "cgm" }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(bytes.len() % 2880, 0);
        assert!(bytes.starts_with(b"SIMPLE"));
    }
}
