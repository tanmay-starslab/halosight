//! Axum HTTP handlers for Wave 39B — CARTA & DS9-Grade 2D Observatory Inspector:
//! - `POST /api/regions/stats` — Exact 2D aperture/region statistics, 64-bin histogram, and radial profile
//! - `POST /api/regions/pv-slice` — Bilinearly interpolated Position-Velocity (PV) slit diagram on 3D IFU cube
//! - `POST /api/regions/ds9-io` — Lossless SAOImage DS9 v4.1 `.reg` parser and serializer
//! - `POST /api/regions/contours` — Pure-Rust Marching-Squares iso-contour extraction (linear / log / σ levels)

use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    io::ifu::IfuCube,
    regions::{
        compute_auto_contour_levels, compute_region_stats, extract_iso_contours, extract_pv_slice,
        format_ds9_regions, parse_ds9_regions, wcs_scale_info, IsoContourLevel, PvSliceResult,
        PvSlit, Region2D, RegionStats, WcsScaleInfo,
    },
};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, OnceLock};
use std::time::Instant;

const MAX_REGION_PIXELS: usize = 2048 * 2048;
const MAX_CONTOUR_PIXELS: usize = 1024 * 1024;
const MAX_CONTOUR_LEVELS: usize = 32;

static DEMO_PV_IFU: OnceLock<Arc<IfuCube>> = OnceLock::new();

fn demo_pv_ifu_cube() -> Arc<IfuCube> {
    Arc::clone(DEMO_PV_IFU.get_or_init(|| Arc::new(IfuCube::demo_muse_halpha())))
}

#[derive(Debug, Deserialize)]
pub struct RegionStatsRequest {
    pub region: Region2D,
    /// Optional inline 2D map data (row-major `y * width + x`, `null` treated as `NaN`).
    #[serde(default)]
    pub data: Option<Vec<Option<f64>>>,
    #[serde(default)]
    pub width: Option<usize>,
    #[serde(default)]
    pub height: Option<usize>,
    /// Optional server-side IFU moment fallback (`ifu_m0` | `ifu_m1` | `ifu_m2`).
    #[serde(default)]
    pub map_source: Option<String>,
    #[serde(default)]
    pub pixel_scale_kpc: Option<f64>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub distance_mpc: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct RegionStatsResponse {
    pub status: &'static str,
    pub width: usize,
    pub height: usize,
    pub region: Region2D,
    pub stats: RegionStats,
    pub wcs: WcsScaleInfo,
    pub elapsed_ms: f64,
}

/// `POST /api/regions/stats` — Compute exact 2D region statistics, 64-bin histogram, and radial profile.
pub async fn regions_stats_handler(
    State(state): State<AppState>,
    Json(req): Json<RegionStatsRequest>,
) -> Response {
    let active_ifu = state.active_ifu.read().ok().and_then(|g| g.clone());
    let res = tokio::task::spawn_blocking(move || -> Result<RegionStatsResponse, String> {
        let t0 = Instant::now();
        let (values, width, height) = if let Some(raw_data) = req.data {
            let w = req.width.unwrap_or(0);
            let h = req.height.unwrap_or(0);
            if w == 0 || h == 0 {
                return Err("Provide positive 'width' and 'height' with 'data'".to_string());
            }
            let total = w
                .checked_mul(h)
                .ok_or_else(|| "Map dimensions overflow".to_string())?;
            if total > MAX_REGION_PIXELS {
                return Err(format!(
                    "Map pixel count {total} exceeds limit {MAX_REGION_PIXELS}"
                ));
            }
            if raw_data.len() != total {
                return Err(format!(
                    "Map data length {} does not match width*height = {total}",
                    raw_data.len()
                ));
            }
            let vals: Vec<f64> = raw_data
                .into_iter()
                .map(|opt| opt.unwrap_or(f64::NAN))
                .collect();
            (vals, w, h)
        } else {
            let cube = active_ifu.unwrap_or_else(demo_pv_ifu_cube);
            let (m0, m1, m2) =
                cube.compute_moments_raw(cube.default_ch_min, cube.default_ch_max, 2.5);
            let grid = match req
                .map_source
                .as_deref()
                .map(|s| s.trim().to_ascii_lowercase())
                .as_deref()
            {
                Some("ifu_m1") | Some("m1") => m1,
                Some("ifu_m2") | Some("m2") => m2,
                _ => m0,
            };
            (grid, cube.cube.nx, cube.cube.ny)
        };

        let stats = compute_region_stats(&values, width, height, &req.region);
        let z = req.redshift.unwrap_or(0.05);
        let fallback_d = req.distance_mpc.unwrap_or(20.0);
        let wcs = wcs_scale_info(z, fallback_d);

        Ok(RegionStatsResponse {
            status: "ok",
            width,
            height,
            region: req.region,
            stats,
            wcs,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        })
    })
    .await;

    match res {
        Ok(Ok(body)) => (StatusCode::OK, Json(body)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Region stats worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct PvSliceRequest {
    pub slit: PvSlit,
    #[serde(default)]
    pub use_demo_if_unloaded: Option<bool>,
    #[serde(default)]
    pub pixel_scale_kpc: Option<f64>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub ch_min: Option<usize>,
    #[serde(default)]
    pub ch_max: Option<usize>,
}

#[derive(Debug, Serialize)]
pub struct PvSliceResponse {
    pub status: &'static str,
    pub cube_name: String,
    pub source: String,
    pub flux_unit: String,
    pub pv: PvSliceResult,
    pub elapsed_ms: f64,
}

/// `POST /api/regions/pv-slice` — Extract Position-Velocity diagram along an oriented slit on the active 3D IFU cube.
pub async fn regions_pv_slice_handler(
    State(state): State<AppState>,
    Json(req): Json<PvSliceRequest>,
) -> Response {
    let active_ifu = state.active_ifu.read().ok().and_then(|g| g.clone());
    let allow_demo = req.use_demo_if_unloaded.unwrap_or(true);
    let cube = match active_ifu {
        Some(c) => c,
        None if allow_demo => demo_pv_ifu_cube(),
        None => {
            return (
                StatusCode::PRECONDITION_FAILED,
                Json(serde_json::json!({
                    "error": "No IFU datacube loaded. Call POST /api/ifu/load first or set use_demo_if_unloaded=true."
                })),
            )
                .into_response();
        }
    };

    let res = tokio::task::spawn_blocking(move || -> Result<PvSliceResponse, String> {
        let t0 = Instant::now();
        let nx = cube.cube.nx;
        let ny = cube.cube.ny;
        let nz_total = cube.cube.nz;
        let c0 = req
            .ch_min
            .unwrap_or(cube.default_ch_min)
            .min(nz_total.saturating_sub(1));
        let c1 = req
            .ch_max
            .unwrap_or(cube.default_ch_max)
            .min(nz_total.saturating_sub(1))
            .max(c0);
        let nz_slice = c1 - c0 + 1;
        let stride_z = nx * ny;
        let data_slice = &cube.cube.data[c0 * stride_z..(c1 + 1) * stride_z];
        let v_slice = &cube.spectral_axis.velocity_kms[c0..=c1];

        let z = req.redshift.unwrap_or(0.05);
        // Derive physical pixel scale from FITS CDELT if available, otherwise requested or 0.25 kpc/px
        let pix_kpc = req.pixel_scale_kpc.filter(|v| v.is_finite() && *v > 0.0).unwrap_or_else(|| {
            let deg_per_px = cube.cube.cdelt[0].abs();
            if deg_per_px > 0.0 && deg_per_px < 1.0 {
                let arcsec_per_px = deg_per_px * 3600.0;
                let kpc_per_arcsec = cgs_core::regions::wcs_kpc_per_arcsec_or_distance(z, 20.0);
                (arcsec_per_px * kpc_per_arcsec).max(0.01)
            } else {
                0.25
            }
        });

        let pv = extract_pv_slice(data_slice, nx, ny, nz_slice, v_slice, &req.slit, pix_kpc, z)?;
        Ok(PvSliceResponse {
            status: "ok",
            cube_name: cube.name.clone(),
            source: cube.source.clone(),
            flux_unit: if cube.cube.unit.trim().is_empty() {
                "flux".to_string()
            } else {
                cube.cube.unit.clone()
            },
            pv,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        })
    })
    .await;

    match res {
        Ok(Ok(body)) => (StatusCode::OK, Json(body)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("PV slice worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct Ds9IoRequest {
    #[serde(default)]
    pub action: Option<String>,
    #[serde(default)]
    pub ds9_text: Option<String>,
    #[serde(default)]
    pub regions: Option<Vec<Region2D>>,
    #[serde(default)]
    pub coord_frame: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Ds9IoResponse {
    pub status: &'static str,
    pub action: String,
    pub coord_frame: String,
    pub regions: Vec<Region2D>,
    pub ds9_text: String,
}

/// `POST /api/regions/ds9-io` — Parse DS9 `.reg` text into `Vec<Region2D>` or format `Vec<Region2D>` into DS9 `.reg`.
pub async fn regions_ds9_io_handler(Json(req): Json<Ds9IoRequest>) -> Response {
    let inferred = match req
        .action
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("parse") | Some("import") => "parse",
        Some("export") | Some("format") => "export",
        Some(other) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("Unsupported DS9 I/O action '{other}' (expected 'parse' or 'export')")
                })),
            )
                .into_response();
        }
        None => {
            if req.ds9_text.is_some() {
                "parse"
            } else {
                "export"
            }
        }
    };

    if inferred == "parse" {
        let Some(raw) = req.ds9_text.as_deref() else {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "Provide 'ds9_text' when action is 'parse'" })),
            )
                .into_response();
        };
        match parse_ds9_regions(raw) {
            Ok(parsed) => {
                let canonical = format_ds9_regions(&parsed.regions, &parsed.coord_frame);
                (
                    StatusCode::OK,
                    Json(Ds9IoResponse {
                        status: "ok",
                        action: "parse".to_string(),
                        coord_frame: parsed.coord_frame,
                        regions: parsed.regions,
                        ds9_text: canonical,
                    }),
                )
                    .into_response()
            }
            Err(msg) => (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response(),
        }
    } else {
        let regions = req.regions.unwrap_or_default();
        let frame = req
            .coord_frame
            .as_deref()
            .unwrap_or("image")
            .trim()
            .to_ascii_lowercase();
        let ds9_text = format_ds9_regions(&regions, &frame);
        (
            StatusCode::OK,
            Json(Ds9IoResponse {
                status: "ok",
                action: "export".to_string(),
                coord_frame: if frame.is_empty() {
                    "image".to_string()
                } else {
                    frame
                },
                regions,
                ds9_text,
            }),
        )
            .into_response()
    }
}

#[derive(Debug, Deserialize)]
pub struct ContoursRequest {
    /// Optional inline 2D field map (row-major `y * width + x`, `null` treated as `NaN`).
    #[serde(default)]
    pub data: Option<Vec<Option<f64>>>,
    #[serde(default)]
    pub width: Option<usize>,
    #[serde(default)]
    pub height: Option<usize>,
    /// Optional field/source identifier (e.g. `N_HI`, `T`, `SB`, `ifu_m0`, `ifu_m1`, `ifu_m2`).
    #[serde(default)]
    pub map_source: Option<String>,
    /// Explicit contour threshold levels (at most 32 finite values).
    #[serde(default)]
    pub levels: Option<Vec<f64>>,
    /// Automatic level strategy when `levels` is omitted: `"sigma"` (default), `"log"`, or `"linear"`.
    #[serde(default)]
    pub auto_levels: Option<String>,
    /// Number of automatic contour levels (1..=32, default 5 for linear/log, 3 for sigma).
    #[serde(default)]
    pub num_levels: Option<usize>,
    /// Optional NaN-safe Gaussian pre-smoothing sigma in pixels (clamped to `[0.0, 12.0]`).
    #[serde(default)]
    pub smooth_sigma_px: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct ContoursResponse {
    pub status: &'static str,
    pub width: usize,
    pub height: usize,
    pub mode: String,
    pub smooth_sigma_px: f64,
    pub levels: Vec<IsoContourLevel>,
    pub total_polylines: usize,
    pub total_points: usize,
    pub elapsed_ms: f64,
}

/// `POST /api/regions/contours` — Extract Marching-Squares iso-contour polylines for any 2D field map.
pub async fn regions_contours_handler(
    State(state): State<AppState>,
    Json(req): Json<ContoursRequest>,
) -> Response {
    let active_ifu = state.active_ifu.read().ok().and_then(|g| g.clone());
    let res = tokio::task::spawn_blocking(move || -> Result<ContoursResponse, String> {
        let t0 = Instant::now();

        let (grid_f32, width, height) = if let Some(raw_data) = req.data {
            let w = req.width.unwrap_or(0);
            let h = req.height.unwrap_or(0);
            if w < 2 || h < 2 {
                return Err("Provide 'width' >= 2 and 'height' >= 2 with 'data'".to_string());
            }
            let total = w
                .checked_mul(h)
                .ok_or_else(|| "Contour grid dimensions overflow".to_string())?;
            if total > MAX_CONTOUR_PIXELS {
                return Err(format!(
                    "Contour grid pixel count {total} exceeds limit {MAX_CONTOUR_PIXELS}"
                ));
            }
            if raw_data.len() != total {
                return Err(format!(
                    "Contour data length {} does not match width*height = {total}",
                    raw_data.len()
                ));
            }
            let vals: Vec<f32> = raw_data
                .into_iter()
                .map(|opt| opt.map(|v| v as f32).unwrap_or(f32::NAN))
                .collect();
            (vals, w, h)
        } else {
            let cube = active_ifu.unwrap_or_else(demo_pv_ifu_cube);
            let (m0, m1, m2) =
                cube.compute_moments_raw(cube.default_ch_min, cube.default_ch_max, 2.5);
            let grid_f64 = match req
                .map_source
                .as_deref()
                .map(|s| s.trim().to_ascii_lowercase())
                .as_deref()
            {
                Some("ifu_m1") | Some("m1") => m1,
                Some("ifu_m2") | Some("m2") => m2,
                _ => m0,
            };
            let vals: Vec<f32> = grid_f64.into_iter().map(|v| v as f32).collect();
            (vals, cube.cube.nx, cube.cube.ny)
        };

        let smooth_sigma = req
            .smooth_sigma_px
            .filter(|v| v.is_finite())
            .unwrap_or(0.0)
            .clamp(0.0, 12.0);

        let (resolved_levels, mode_label) = if let Some(explicit) = req.levels {
            if explicit.is_empty() {
                return Err("Explicit 'levels' array must not be empty".to_string());
            }
            if explicit.len() > MAX_CONTOUR_LEVELS {
                return Err(format!(
                    "Requested {} contour levels exceeds limit {MAX_CONTOUR_LEVELS}",
                    explicit.len()
                ));
            }
            if explicit.iter().any(|v| !v.is_finite()) {
                return Err("All explicit contour 'levels' must be finite numbers".to_string());
            }
            (explicit, "explicit".to_string())
        } else {
            let raw_mode = req
                .auto_levels
                .as_deref()
                .unwrap_or("sigma")
                .trim()
                .to_ascii_lowercase();
            let mode = match raw_mode.as_str() {
                "sigma" | "log" | "linear" => raw_mode,
                other => {
                    return Err(format!(
                        "Unsupported auto_levels '{other}' (expected 'sigma', 'log', or 'linear')"
                    ));
                }
            };
            let default_count = if mode == "sigma" { 3 } else { 5 };
            let count = req.num_levels.unwrap_or(default_count);
            if count == 0 || count > MAX_CONTOUR_LEVELS {
                return Err(format!(
                    "num_levels {count} must be between 1 and {MAX_CONTOUR_LEVELS}"
                ));
            }
            let auto = compute_auto_contour_levels(&grid_f32, &mode, count);
            (auto, mode)
        };

        let levels = extract_iso_contours(&grid_f32, width, height, &resolved_levels, smooth_sigma);
        let total_polylines: usize = levels.iter().map(|lv| lv.polylines.len()).sum();
        let total_points: usize = levels
            .iter()
            .flat_map(|lv| lv.polylines.iter())
            .map(|p| p.len())
            .sum();

        Ok(ContoursResponse {
            status: "ok",
            width,
            height,
            mode: mode_label,
            smooth_sigma_px: smooth_sigma,
            levels,
            total_polylines,
            total_points,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        })
    })
    .await;

    match res {
        Ok(Ok(body)) => (StatusCode::OK, Json(body)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Contour worker failed: {e}") })),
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
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w39b-regions-test"),
        );
        build_router(state)
    }

    #[tokio::test]
    async fn test_api_regions_stats_circle_and_histogram() {
        let app = test_router();
        let w = 32usize;
        let h = 32usize;
        let mut data = vec![1.0_f64; w * h];
        data[16 * w + 16] = 25.0;
        let body = serde_json::json!({
            "region": { "kind": "circle", "cx": 16.0, "cy": 16.0, "r": 6.0 },
            "data": data,
            "width": w,
            "height": h,
            "redshift": 0.5
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/regions/stats")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["status"], "ok");
        assert!(json["stats"]["pixel_count"].as_u64().unwrap() > 100);
        assert_eq!(json["stats"]["peak_xy"], serde_json::json!([16, 16]));
        assert_eq!(json["stats"]["histogram_64"].as_array().unwrap().len(), 64);
        assert!((json["wcs"]["kpc_per_arcsec"].as_f64().unwrap() - 6.277).abs() < 0.05);
    }

    #[tokio::test]
    async fn test_api_regions_pv_slice_on_demo_muse_disk() {
        let app = test_router();
        // Major axis of demo MUSE H-alpha spiral disk (PA=28 deg, center 32,32)
        let body = serde_json::json!({
            "slit": { "x0": 10.0, "y0": 20.0, "x1": 54.0, "y1": 44.0, "width_px": 3.0 },
            "use_demo_if_unloaded": true,
            "redshift": 0.05
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/regions/pv-slice")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["status"], "ok");
        let n_pos = json["pv"]["n_pos"].as_u64().unwrap() as usize;
        let n_vel = json["pv"]["n_vel"].as_u64().unwrap() as usize;
        assert!(n_pos >= 40);
        assert!(n_vel >= 30);
        assert_eq!(json["pv"]["values"].as_array().unwrap().len(), n_pos * n_vel);
        let centroids = json["pv"]["v_centroid_kms"].as_array().unwrap();
        let valid: Vec<f64> = centroids.iter().filter_map(|v| v.as_f64()).collect();
        assert!(valid.len() >= 10);
        let v_min = valid.iter().copied().fold(f64::INFINITY, f64::min);
        let v_max = valid.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        assert!(
            v_max - v_min > 150.0,
            "PV slit across rotating MUSE disk must span >150 km/s rotation curve, got [{v_min}, {v_max}]"
        );
    }

    #[tokio::test]
    async fn test_api_regions_ds9_io_roundtrip() {
        let app = test_router();
        let export_body = serde_json::json!({
            "action": "export",
            "coord_frame": "image",
            "regions": [
                { "kind": "circle", "cx": 42.0, "cy": 28.0, "r": 12.0 },
                { "kind": "box", "cx": 20.0, "cy": 25.0, "width": 10.0, "height": 6.0, "angle_deg": 45.0 },
                { "kind": "slit", "x0": 5.0, "y0": 10.0, "x1": 55.0, "y1": 40.0, "width_px": 4.0 }
            ]
        });
        let resp_exp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/regions/ds9-io")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(export_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_exp.status(), StatusCode::OK);
        let exp_json: serde_json::Value = serde_json::from_slice(
            &resp_exp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        let ds9_text = exp_json["ds9_text"].as_str().unwrap().to_string();
        assert!(ds9_text.contains("DS9 version 4.1"));
        assert!(ds9_text.contains("circle("));
        assert!(ds9_text.contains("box("));
        assert!(ds9_text.contains("line("));

        let parse_body = serde_json::json!({
            "action": "parse",
            "ds9_text": ds9_text
        });
        let resp_parse = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/regions/ds9-io")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(parse_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_parse.status(), StatusCode::OK);
        let parse_json: serde_json::Value = serde_json::from_slice(
            &resp_parse.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(parse_json["regions"].as_array().unwrap().len(), 3);
        assert_eq!(parse_json["regions"][0]["kind"], "circle");
        assert_eq!(parse_json["regions"][1]["kind"], "box");
        assert_eq!(parse_json["regions"][2]["kind"], "slit");
    }

    #[tokio::test]
    async fn test_api_regions_contours_explicit_and_auto_levels() {
        let app = test_router();
        let w = 32usize;
        let h = 32usize;
        let mut data = vec![0.0_f64; w * h];
        for iy in 0..h {
            for ix in 0..w {
                let dx = ix as f64 + 0.5 - 16.0;
                let dy = iy as f64 + 0.5 - 16.0;
                data[iy * w + ix] = 10.0 * (-(dx * dx + dy * dy) / 36.0).exp();
            }
        }

        // 1. Explicit levels
        let body_explicit = serde_json::json!({
            "data": data,
            "width": w,
            "height": h,
            "levels": [2.0, 5.0, 8.0],
            "smooth_sigma_px": 0.0
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/regions/contours")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body_explicit.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let json: serde_json::Value = serde_json::from_slice(
            &resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(json["status"], "ok");
        assert_eq!(json["mode"], "explicit");
        assert_eq!(json["levels"].as_array().unwrap().len(), 3);
        assert!(json["total_polylines"].as_u64().unwrap() >= 3);
        assert!(json["total_points"].as_u64().unwrap() >= 30);

        // 2. Auto sigma levels on demo IFU map (no inline data)
        let body_sigma = serde_json::json!({
            "map_source": "ifu_m0",
            "auto_levels": "sigma",
            "smooth_sigma_px": 0.8
        });
        let resp_sig = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/regions/contours")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body_sigma.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_sig.status(), StatusCode::OK);
        let sig_json: serde_json::Value = serde_json::from_slice(
            &resp_sig.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(sig_json["mode"], "sigma");
        assert!(sig_json["total_polylines"].as_u64().unwrap() > 0);

        // 3. Reject > MAX_CONTOUR_LEVELS with 400 Bad Request
        let too_many_levels: Vec<f64> = (0..40).map(|i| i as f64).collect();
        let body_bad = serde_json::json!({
            "data": data,
            "width": w,
            "height": h,
            "levels": too_many_levels
        });
        let resp_bad = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/regions/contours")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body_bad.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }
}
