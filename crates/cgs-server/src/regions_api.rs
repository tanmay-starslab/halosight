//! Axum HTTP handlers for Wave 39B — CARTA & DS9-Grade 2D Observatory Inspector:
//! - `POST /api/regions/stats` — Exact 2D aperture/region statistics, 64-bin histogram, and radial profile
//! - `POST /api/regions/pv-slice` — Bilinearly interpolated Position-Velocity (PV) slit diagram on 3D IFU cube
//! - `POST /api/regions/ds9-io` — Lossless SAOImage DS9 v4.1 `.reg` parser and serializer
//! - `POST /api/regions/contours` — Pure-Rust Marching-Squares iso-contour extraction (linear / log / σ levels)

use crate::{
    binary_payload::{FloatBlock, MapBody},
    fits_export_api::deserialize_bounded_optional_vec,
    AppState, NoData,
};
use axum::{
    extract::{FromRequestParts, State},
    http::{request::Parts, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    io::ifu::IfuCube,
    regions::{
        compute_auto_contour_levels, compute_region_stats, compute_region_stats_with, extract_iso_contours,
        extract_pv_slice_with_distance, format_ds9_regions_with_meta, parse_ds9_regions,
        slit_position_angle_deg, wcs_scale_info, Ds9RegionMeta, IsoContourLevel, PvSliceResult,
        PvSlit, Region2D, RegionStats, WcsScaleInfo,
    },
};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, OnceLock};
use std::time::Instant;
use tokio::sync::{Semaphore, SemaphorePermit};

/// The largest map the 2D Maps workspace draws.
const MAX_REGION_PIXELS: usize = 4096 * 4096;
/// Polygon corners times pixels in reach: every pixel is tested against every edge.
const MAX_POLYGON_TESTS: usize = 256 * MAX_REGION_PIXELS;
/// A binary f64 map of [`MAX_REGION_PIXELS`] and its header.
pub const MAX_STATS_BODY_BYTES: usize = MAX_REGION_PIXELS * 8 + 1024 * 1024;
const MAX_CONTOUR_PIXELS: usize = 1024 * 1024;
/// JSON text of a 1024 by 1024 map takes about 20 MB.
pub const MAX_JSON_BODY_BYTES: usize = 32 * 1024 * 1024;
const MAX_CONTOUR_LEVELS: usize = 32;

/// Requests that may hold map pixels at the same time; the others wait without a buffered body.
static MAP_SLOTS: Semaphore = Semaphore::const_new(2);

/// Taken before the body is read. The handler moves it into the worker, which goes on after the
/// page has dropped the request.
pub struct MapSlot(#[allow(dead_code)] SemaphorePermit<'static>);

impl<S: Send + Sync> FromRequestParts<S> for MapSlot {
    type Rejection = StatusCode;

    async fn from_request_parts(_: &mut Parts, _: &S) -> Result<Self, StatusCode> {
        let permit = MAP_SLOTS.acquire().await;
        permit.map(Self).map_err(|_| StatusCode::SERVICE_UNAVAILABLE)
    }
}

/// Map pixels of a request, from its JSON array or its binary block.
enum MapPixels {
    Json(Vec<Option<f64>>),
    Block(FloatBlock),
}

impl MapPixels {
    fn new(data: Option<Vec<Option<f64>>>, block: Option<FloatBlock>) -> Option<Self> {
        block.map(Self::Block).or(data.map(Self::Json))
    }

    fn len(&self) -> usize {
        match self {
            Self::Json(v) => v.len(),
            Self::Block(b) => b.len(),
        }
    }

    #[inline]
    fn get(&self, i: usize) -> f64 {
        match self {
            Self::Json(v) => v[i].unwrap_or(f64::NAN),
            Self::Block(b) => b.get(i),
        }
    }
}

static DEMO_PV_IFU: OnceLock<Arc<IfuCube>> = OnceLock::new();

fn demo_pv_ifu_cube() -> Arc<IfuCube> {
    Arc::clone(DEMO_PV_IFU.get_or_init(|| Arc::new(IfuCube::demo_muse_halpha())))
}

#[derive(Debug, Deserialize)]
pub struct RegionStatsRequest {
    pub region: Region2D,
    /// Optional inline 2D map data (row-major `y * width + x`, `null` treated as `NaN`).
    #[serde(default, deserialize_with = "deserialize_bounded_optional_vec")]
    pub data: Option<Vec<Option<f64>>>,
    #[serde(default)]
    pub width: Option<usize>,
    #[serde(default)]
    pub height: Option<usize>,
    /// `[x, y]` of the first pixel of `data` in the map, when `data` is a window of a larger map.
    /// `region` and the reply stay in map pixels.
    #[serde(default)]
    pub origin: Option<[usize; 2]>,
    /// `[width, height]` of that map (default: `data` is the whole map).
    #[serde(default)]
    pub map_size: Option<[usize; 2]>,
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
    slot: MapSlot,
    MapBody(mut req, block): MapBody<RegionStatsRequest, MAX_JSON_BODY_BYTES>,
) -> Response {
    let active_ifu = state.active_ifu.read().ok().and_then(|g| g.clone());
    let pixels = MapPixels::new(req.data.take(), block);
    if pixels.is_none() && active_ifu.is_none() {
        return NoData::Ifu.into_response();
    }
    let res = tokio::task::spawn_blocking(move || -> Result<RegionStatsResponse, String> {
        let _slot = slot;
        let t0 = Instant::now();
        let check_polygon = |w: usize, h: usize| match &req.region {
            Region2D::Polygon { vertices } => {
                let (ix0, ix1, iy0, iy1) = req.region.pixel_bounds(w, h);
                let area = (ix1 - ix0) * (iy1 - iy0);
                if area.saturating_mul(vertices.len()) > MAX_POLYGON_TESTS {
                    return Err(format!(
                        "The polygon has too many corners ({}) for a region of {area} pixels",
                        vertices.len()
                    ));
                }
                Ok(())
            }
            _ => Ok(()),
        };
        let (stats, width, height) = if let Some(pixels) = pixels {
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
            if pixels.len() != total {
                return Err(format!(
                    "Map data length {} does not match width*height = {total}",
                    pixels.len()
                ));
            }
            let [x0, y0] = req.origin.unwrap_or([0, 0]);
            let [map_w, map_h] = req.map_size.unwrap_or([w, h]);
            if map_w.checked_mul(map_h).is_none_or(|n| n > MAX_REGION_PIXELS) {
                return Err(format!(
                    "Map size {map_w}x{map_h} exceeds limit {MAX_REGION_PIXELS} pixels"
                ));
            }
            let inside = |start: usize, len: usize, size: usize| {
                start.checked_add(len).is_some_and(|end| end <= size)
            };
            if !inside(x0, w, map_w) || !inside(y0, h, map_h) {
                return Err(format!(
                    "Window {w}x{h} at ({x0}, {y0}) is not inside the {map_w}x{map_h} map"
                ));
            }
            let (ix0, ix1, iy0, iy1) = req.region.pixel_bounds(map_w, map_h);
            if ix0 < ix1 && (ix0 < x0 || ix1 > x0 + w || iy0 < y0 || iy1 > y0 + h) {
                return Err(format!(
                    "Window {w}x{h} at ({x0}, {y0}) does not cover the region (x {ix0}..{ix1}, y {iy0}..{iy1})"
                ));
            }
            check_polygon(map_w, map_h)?;
            let stats = compute_region_stats_with(map_w, map_h, &req.region, |ix, iy| {
                pixels.get((iy - y0) * w + ix - x0)
            });
            (stats, map_w, map_h)
        } else {
            let cube = active_ifu.ok_or_else(|| NoData::Ifu.to_string())?;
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
            let (nx, ny) = (cube.cube.nx, cube.cube.ny);
            check_polygon(nx, ny)?;
            (compute_region_stats(&grid, nx, ny, &req.region), nx, ny)
        };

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
    pub distance_mpc: Option<f64>,
    #[serde(default)]
    pub ch_min: Option<usize>,
    #[serde(default)]
    pub ch_max: Option<usize>,
    /// Optional extraction source mode: `"ifu"` (default) or `"snapshot"` (active 3D GasSnapshot).
    #[serde(default)]
    pub source_mode: Option<String>,
    /// Optional 2D map dimensions matching the slit pixel coordinate frame.
    #[serde(default)]
    pub map_width: Option<usize>,
    #[serde(default)]
    pub map_height: Option<usize>,
    /// Projection view (`"xy"`, `"xz"`, `"yz"`) when extracting PV from a 3D GasSnapshot.
    #[serde(default)]
    pub view: Option<String>,
    /// Half-extent [kpc] of the 2D projection map when extracting PV from a 3D GasSnapshot.
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    /// Optional catalog scale (`"CGM"`, `"ICM"`, etc.) matching `/api/maps/render`.
    #[serde(default)]
    pub scale: Option<String>,
    /// Optional demo snapshot override (`"cgm"` or `"icm"`) matching `/api/maps/render`.
    #[serde(default)]
    pub demo_scale: Option<String>,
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

fn resolve_ifu_pixel_scale_kpc(
    cube: &cgs_core::io::fits_loader::FitsCube3D,
    redshift: f64,
    distance_mpc: f64,
) -> f64 {
    let ctype1 = cube.ctype[0].trim().to_ascii_uppercase();
    let ctype2 = cube.ctype[1].trim().to_ascii_uppercase();
    let cunit1 = cube.cunit[0].trim().to_ascii_lowercase();
    let cunit2 = cube.cunit[1].trim().to_ascii_lowercase();

    let physical_kpc_factor = |u: &str| -> Option<f64> {
        match u {
            "kpc" => Some(1.0),
            "pc" => Some(1e-3),
            "mpc" => Some(1e3),
            _ => None,
        }
    };
    let angular_deg_factor = |u: &str| -> Option<f64> {
        match u {
            "arcsec" | "arcsecond" | "arcseconds" | "\"" => Some(1.0 / 3600.0),
            "arcmin" | "arcminute" | "arcminutes" | "'" => Some(1.0 / 60.0),
            "mas" => Some(1.0 / 3_600_000.0),
            "rad" | "radian" | "radians" => Some(180.0 / std::f64::consts::PI),
            "deg" | "degree" | "degrees" => Some(1.0),
            _ => None,
        }
    };

    let kpc1 = physical_kpc_factor(&cunit1);
    let kpc2 = physical_kpc_factor(&cunit2);
    let is_physical = kpc1.is_some()
        || kpc2.is_some()
        || ctype1.starts_with("OFFSET")
        || ctype2.starts_with("OFFSET")
        || ctype1.starts_with("LINEAR")
        || ctype2.starts_with("LINEAR");

    if is_physical {
        let f1 = kpc1.or(kpc2).unwrap_or(1.0);
        let f2 = kpc2.or(kpc1).unwrap_or(1.0);
        let dx = if cube.cdelt[0].is_finite() {
            (cube.cdelt[0] * f1).abs()
        } else {
            0.0
        };
        let dy = if cube.cdelt[1].is_finite() {
            (cube.cdelt[1] * f2).abs()
        } else {
            0.0
        };
        let pix = if dx > 0.0 && dy > 0.0 {
            (dx * dy).sqrt()
        } else {
            dx.max(dy)
        };
        return if pix > 0.0 { pix } else { 0.25 };
    }

    let cdelt1 = cube.cdelt[0];
    let cdelt2 = cube.cdelt[1];
    let explicit_ang1 = angular_deg_factor(&cunit1);
    let explicit_ang2 = angular_deg_factor(&cunit2);
    let has_explicit_unit = explicit_ang1.is_some() || explicit_ang2.is_some();
    let cd1_deg = if cdelt1.is_finite() && cdelt1 != 0.0 {
        let factor = explicit_ang1
            .or(explicit_ang2)
            .unwrap_or(1.0);
        Some((cdelt1 * factor).abs())
    } else {
        None
    };
    let cd2_deg = if cdelt2.is_finite() && cdelt2 != 0.0 {
        let factor = explicit_ang2
            .or(explicit_ang1)
            .unwrap_or(1.0);
        Some((cdelt2 * factor).abs())
    } else {
        None
    };

    let deg_per_px = match (cd1_deg, cd2_deg) {
        (Some(d1), Some(d2)) => (d1 * d2).sqrt(),
        (Some(d1), None) => d1,
        (None, Some(d2)) => d2,
        (None, None) => 0.0,
    };

    // Guard against uncalibrated default headers (CUNIT="", CDELT=1.0)
    if deg_per_px > 0.0 && (has_explicit_unit || deg_per_px < 1.0) {
        let arcsec_per_px = deg_per_px * 3600.0;
        let kpc_per_arcsec =
            cgs_core::regions::wcs_kpc_per_arcsec_or_distance(redshift, distance_mpc);
        (arcsec_per_px * kpc_per_arcsec).max(1e-6)
    } else {
        0.25
    }
}

#[allow(clippy::too_many_arguments)]
fn extract_snapshot_pv_slice(
    snap: &cgs_core::snapshot::GasSnapshot,
    camera: &cgs_core::projections::ProjectionCamera,
    slit: &PvSlit,
    map_w: usize,
    map_h: usize,
    half_extent_kpc: f64,
    redshift: f64,
    fallback_distance_mpc: f64,
) -> Result<PvSliceResult, String> {
    if !slit.x0.is_finite() || !slit.y0.is_finite() || !slit.x1.is_finite() || !slit.y1.is_finite() {
        return Err("PV slit coordinates must be finite".to_string());
    }
    if !half_extent_kpc.is_finite() || half_extent_kpc <= 0.0 {
        return Err("PV half_extent_kpc must be finite and > 0".to_string());
    }
    let mw = map_w.max(1) as f64;
    let mh = map_h.max(1) as f64;
    let dx_px = slit.x1 - slit.x0;
    let dy_px = slit.y1 - slit.y0;
    let length_px = (dx_px * dx_px + dy_px * dy_px).sqrt();
    if !length_px.is_finite() || length_px < 1e-3 {
        return Err("PV slit length must be > 0 pixels".to_string());
    }
    if !slit.width_px.is_finite() || slit.width_px <= 0.0 {
        return Err("PV slit width_px must be finite and > 0".to_string());
    }
    let width_px = slit.width_px.min(256.0);

    // Map [0, map_w] x [0, map_h] (y-up) onto [-half_extent_kpc, +half_extent_kpc]^2
    let px_to_u = |x: f64| ((x / mw) * 2.0 - 1.0) * half_extent_kpc;
    let py_to_v = |y: f64| ((y / mh) * 2.0 - 1.0) * half_extent_kpc;
    let u0 = px_to_u(slit.x0);
    let v0 = py_to_v(slit.y0);
    let u1 = px_to_u(slit.x1);
    let v1 = py_to_v(slit.y1);
    let du = u1 - u0;
    let dv = v1 - v0;
    let length_kpc = (du * du + dv * dv).sqrt();
    if !length_kpc.is_finite() || length_kpc < 1e-6 {
        return Err("PV slit physical length must be > 0 kpc".to_string());
    }
    let tx = du / length_kpc;
    let ty = dv / length_kpc;
    let nx_perp = -ty;
    let ny_perp = tx;

    let pix_kpc = (2.0 * half_extent_kpc) / mw.max(mh);
    let n_pos = ((length_px.round() as usize) + 1).clamp(16, 128);
    let n_vel: usize = 64;
    let ds_kpc = length_kpc / ((n_pos - 1) as f64);

    let center = snap.effective_center_kpc();
    let r = camera.right;
    let u_vec = camera.up;
    let los = camera.los;
    let n_cells = snap.x_kpc.len();

    // Compute mass-weighted bulk LOS velocity and velocity dispersion in a single Rayon-parallel
    // pass using Chan's parallel weighted online variance merge.
    use rayon::prelude::*;
    let min_len = (n_cells / (2 * rayon::current_num_threads().max(1))).max(4096);
    let (m_tot, v_bulk, v_m2) = (0..n_cells)
        .into_par_iter()
        .with_min_len(min_len)
        .fold(
            || (0.0_f64, 0.0_f64, 0.0_f64),
            |(mut m_acc, mut mean, mut m2), i| {
                let m = (snap.mass_msun[i] as f64).max(0.0);
                if !m.is_finite() || m <= 0.0 {
                    return (m_acc, mean, m2);
                }
                let v_los = (snap.vx_kms[i] as f64) * los[0]
                    + (snap.vy_kms[i] as f64) * los[1]
                    + (snap.vz_kms[i] as f64) * los[2];
                if v_los.is_finite() {
                    let m_new = m_acc + m;
                    let delta = v_los - mean;
                    let mean_new = mean + (m / m_new) * delta;
                    m2 += m * delta * (v_los - mean_new);
                    m_acc = m_new;
                    mean = mean_new;
                }
                (m_acc, mean, m2)
            },
        )
        .reduce(
            || (0.0_f64, 0.0_f64, 0.0_f64),
            |(m_a, mean_a, m2_a), (m_b, mean_b, m2_b)| {
                if m_b == 0.0 {
                    return (m_a, mean_a, m2_a);
                }
                if m_a == 0.0 {
                    return (m_b, mean_b, m2_b);
                }
                let m = m_a + m_b;
                let delta = mean_b - mean_a;
                let mean = mean_a + delta * (m_b / m);
                let m2 = m2_a + m2_b + delta * delta * (m_a * m_b / m);
                (m, mean, m2)
            },
        );
    let v_rms = if m_tot > 0.0 {
        (v_m2 / m_tot).max(0.0).sqrt()
    } else {
        150.0
    };
    let v_half = (v_rms * 3.0).clamp(250.0, 1500.0);
    let dv_kms = (2.0 * v_half) / ((n_vel - 1) as f64);
    let velocity_kms: Vec<f64> = (0..n_vel)
        .map(|iv| -v_half + (iv as f64) * dv_kms)
        .collect();

    let half_slit_kpc = (0.5 * width_px * pix_kpc).max(0.75 * pix_kpc);
    let h_max_kpc = 0.12 * half_extent_kpc;
    let h_min_kpc = pix_kpc.min(h_max_kpc);
    let grid_len = n_vel * n_pos;

    // Parallel cell deposition using separable 1D Gaussian weight stack buffers
    // (p_len + v_len exp() calls instead of p_len * v_len) and row-major inner loop.
    let values = (0..n_cells)
        .into_par_iter()
        .with_min_len(min_len)
        .fold(
            || vec![0.0_f64; grid_len],
            |mut acc, i| {
                let m = (snap.mass_msun[i] as f64).max(0.0);
                if !m.is_finite() || m <= 0.0 {
                    return acc;
                }
                let dx = (snap.x_kpc[i] as f64) - center[0];
                let dy = (snap.y_kpc[i] as f64) - center[1];
                let dz = (snap.z_kpc[i] as f64) - center[2];
                let u = dx * r[0] + dy * r[1] + dz * r[2];
                let v = dx * u_vec[0] + dy * u_vec[1] + dz * u_vec[2];

                let du_c = u - u0;
                let dv_c = v - v0;
                let s_kpc = du_c * tx + dv_c * ty;
                let d_perp = (du_c * nx_perp + dv_c * ny_perp).abs();
                if !s_kpc.is_finite() || !d_perp.is_finite() {
                    return acc;
                }

                let raw_hsml = snap.hsml_kpc[i] as f64;
                let h_kpc = if raw_hsml.is_finite() {
                    raw_hsml.clamp(h_min_kpc, h_max_kpc)
                } else {
                    h_min_kpc
                };
                let sigma_perp = half_slit_kpc.max(0.5 * h_kpc);
                if d_perp > 3.0 * sigma_perp {
                    return acc;
                }
                let sigma_s = ds_kpc.max(0.5 * h_kpc);
                if s_kpc < -2.5 * sigma_s || s_kpc > length_kpc + 2.5 * sigma_s {
                    return acc;
                }

                let v_los = (snap.vx_kms[i] as f64) * los[0]
                    + (snap.vy_kms[i] as f64) * los[1]
                    + (snap.vz_kms[i] as f64) * los[2]
                    - v_bulk;
                if !v_los.is_finite() {
                    return acc;
                }
                let temp_k = (snap.temp_k[i] as f64).clamp(1e2, 1e9);
                // Thermal H Doppler broadening sigma_th = sqrt(k_B T / m_p) ~ 0.0908 * sqrt(T) km/s
                let sigma_v = (0.0908 * temp_k.sqrt()).clamp(dv_kms * 0.9, 0.25 * v_half);

                let w_perp = (-0.5 * (d_perp / sigma_perp).powi(2)).exp();
                let base_m_perp = m * w_perp;
                if base_m_perp <= 0.0 {
                    return acc;
                }
                let ip_min = (((s_kpc - 2.5 * sigma_s) / ds_kpc).floor() as isize)
                    .clamp(0, (n_pos - 1) as isize) as usize;
                let ip_max = (((s_kpc + 2.5 * sigma_s) / ds_kpc).ceil() as isize)
                    .clamp(0, (n_pos - 1) as isize) as usize;
                let iv_min = (((v_los - 2.5 * sigma_v + v_half) / dv_kms).floor() as isize)
                    .clamp(0, (n_vel - 1) as isize) as usize;
                let iv_max = (((v_los + 2.5 * sigma_v + v_half) / dv_kms).ceil() as isize)
                    .clamp(0, (n_vel - 1) as isize) as usize;

                let p_len = ip_max - ip_min + 1;
                let v_len = iv_max - iv_min + 1;
                let inv_sigma_s = 1.0 / sigma_s;
                let inv_sigma_v = 1.0 / sigma_v;

                let mut ws_buf = [0.0_f64; 128];
                for (k, slot) in ws_buf.iter_mut().take(p_len).enumerate() {
                    let s_bin = ((ip_min + k) as f64) * ds_kpc;
                    let z_s = (s_bin - s_kpc) * inv_sigma_s;
                    *slot = base_m_perp * (-0.5 * z_s * z_s).exp();
                }

                let mut wv_buf = [0.0_f64; 64];
                for (k, slot) in wv_buf.iter_mut().take(v_len).enumerate() {
                    let v_bin = velocity_kms[iv_min + k];
                    let z_v = (v_bin - v_los) * inv_sigma_v;
                    *slot = (-0.5 * z_v * z_v).exp();
                }

                let ws_slice = &ws_buf[..p_len];
                for (kv, &wv_k) in wv_buf.iter().take(v_len).enumerate() {
                    let row_start = (iv_min + kv) * n_pos + ip_min;
                    let row = &mut acc[row_start..row_start + p_len];
                    for (dst, &ws_k) in row.iter_mut().zip(ws_slice.iter()) {
                        *dst += wv_k * ws_k;
                    }
                }
                acc
            },
        )
        .reduce(
            || vec![0.0_f64; grid_len],
            |mut a, b| {
                for (dst, &src) in a.iter_mut().zip(b.iter()) {
                    *dst += src;
                }
                a
            },
        );

    let mut vmin = f64::INFINITY;
    let mut vmax = f64::NEG_INFINITY;
    for &val in &values {
        if val.is_finite() {
            if val < vmin {
                vmin = val;
            }
            if val > vmax {
                vmax = val;
            }
        }
    }
    if !vmin.is_finite() || !vmax.is_finite() {
        vmin = 0.0;
        vmax = 0.0;
    }

    let mut v_centroid_kms = Vec::with_capacity(n_pos);
    for ip in 0..n_pos {
        let mut w_sum = 0.0_f64;
        let mut vw_sum = 0.0_f64;
        for iv in 0..n_vel {
            let w = values[iv * n_pos + ip];
            if w > 0.0 && w.is_finite() {
                w_sum += w;
                vw_sum += w * velocity_kms[iv];
            }
        }
        v_centroid_kms.push(if w_sum > 1e-12 {
            Some(vw_sum / w_sum)
        } else {
            None
        });
    }

    let kpc_per_arcsec =
        cgs_core::regions::wcs_kpc_per_arcsec_or_distance(redshift, fallback_distance_mpc)
            .max(1e-6);
    let offset_px: Vec<f64> = (0..n_pos)
        .map(|ip| ((ip as f64) / ((n_pos - 1) as f64) - 0.5) * length_px)
        .collect();
    let offset_kpc: Vec<f64> = (0..n_pos)
        .map(|ip| ((ip as f64) / ((n_pos - 1) as f64) - 0.5) * length_kpc)
        .collect();
    let offset_arcsec: Vec<f64> = offset_kpc.iter().map(|&k| k / kpc_per_arcsec).collect();
    let slit_pa_deg = slit_position_angle_deg(slit.x0, slit.y0, slit.x1, slit.y1);

    Ok(PvSliceResult {
        n_pos,
        n_vel,
        offset_px,
        offset_kpc,
        offset_arcsec,
        velocity_kms,
        values,
        v_centroid_kms,
        vmin,
        vmax,
        slit_length_px: length_px,
        slit_length_kpc: length_kpc,
        slit_pa_deg,
        width_px,
    })
}

/// `POST /api/regions/pv-slice` — Extract Position-Velocity diagram along an oriented slit on the active 3D IFU cube or 3D GasSnapshot projection.
pub async fn regions_pv_slice_handler(
    State(state): State<AppState>,
    Json(req): Json<PvSliceRequest>,
) -> Response {
    let is_snapshot_mode = match req.source_mode.as_deref().map(str::trim) {
        Some(m) if m.eq_ignore_ascii_case("snapshot") => true,
        Some(m) if m.eq_ignore_ascii_case("ifu") => false,
        _ => req.view.is_some(),
    };

    if is_snapshot_mode {
        let demo_allowed = req.use_demo_if_unloaded == Some(true);
        let picked = match req.demo_scale.as_deref() {
            Some(d) if req.use_demo_if_unloaded != Some(false) => crate::maps_api::pick_snapshot(&state, Some(d)),
            Some(_) => Err(NoData::Snapshot),
            None => state.active_snapshot().or_else(|e| {
                let icm = req.scale.as_deref().is_some_and(|s| s.eq_ignore_ascii_case("icm"));
                let demo = demo_allowed.then(|| crate::xray_maps_api::get_demo_snapshot(if icm { "icm" } else { "cgm" }));
                demo.ok_or(e)
            }),
        };
        let loaded = match picked {
            Ok(l) => l,
            Err(e) => return e.into_response(),
        };
        let res = tokio::task::spawn_blocking(move || -> Result<PvSliceResponse, String> {
            let t0 = Instant::now();
            let camera = crate::xray_maps_api::resolve_camera(
                &loaded.snapshot,
                req.view.as_deref(),
                None,
                None,
                None,
            );
            let half_kpc = req
                .half_extent_kpc
                .filter(|h| h.is_finite() && *h > 0.0)
                .unwrap_or_else(|| loaded.snapshot.meta.rvir_kpc.max(10.0));
            let map_w = req.map_width.filter(|&w| w > 0).unwrap_or(256);
            let map_h = req.map_height.filter(|&h| h > 0).unwrap_or(256);
            let z = req
                .redshift
                .filter(|z| z.is_finite() && *z >= 0.0)
                .unwrap_or(loaded.snapshot.meta.redshift);
            let distance_mpc = req
                .distance_mpc
                .filter(|d| d.is_finite() && *d > 0.0)
                .unwrap_or(20.0);
            let pv = extract_snapshot_pv_slice(
                &loaded.snapshot,
                &camera,
                &req.slit,
                map_w,
                map_h,
                half_kpc,
                z,
                distance_mpc,
            )?;
            Ok(PvSliceResponse {
                status: "ok",
                cube_name: loaded.snapshot.meta.name.clone(),
                source: format!("snapshot-{}", camera.view_label),
                flux_unit: "Msun / (kpc km/s)".to_string(),
                pv,
                elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            })
        })
        .await;

        return match res {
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
        };
    }

    let active_ifu = state.active_ifu.read().ok().and_then(|g| g.clone());
    let allow_demo = req.use_demo_if_unloaded == Some(true);
    let cube = match active_ifu {
        Some(c) => c,
        None if allow_demo => demo_pv_ifu_cube(),
        None => {
            return (StatusCode::PRECONDITION_FAILED, Json(NoData::Ifu.body())).into_response();
        }
    };

    let res = tokio::task::spawn_blocking(move || -> Result<PvSliceResponse, String> {
        let t0 = Instant::now();
        let nx = cube.cube.nx;
        let ny = cube.cube.ny;
        let nz_total = cube.cube.nz;
        if nx == 0 || ny == 0 || nz_total == 0 {
            return Err("IFU datacube has empty dimensions".to_string());
        }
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
        let stride_z = nx
            .checked_mul(ny)
            .ok_or_else(|| "IFU datacube spatial dimensions overflow".to_string())?;
        let data_start = c0
            .checked_mul(stride_z)
            .ok_or_else(|| "IFU datacube start offset overflow".to_string())?;
        let data_end = c1
            .checked_add(1)
            .and_then(|end_ch| end_ch.checked_mul(stride_z))
            .ok_or_else(|| "IFU datacube end offset overflow".to_string())?;
        let data_slice = cube
            .cube
            .data
            .get(data_start..data_end)
            .ok_or_else(|| "IFU datacube voxel buffer shorter than declared dimensions".to_string())?;
        let v_slice = cube
            .spectral_axis
            .velocity_kms
            .get(c0..=c1)
            .ok_or_else(|| "IFU datacube velocity axis shorter than declared channels".to_string())?;

        let z = req
            .redshift
            .filter(|z| z.is_finite() && *z >= 0.0)
            .or_else(|| cube.redshift.filter(|z| z.is_finite() && *z >= 0.0))
            .unwrap_or(0.05);
        let distance_mpc = req
            .distance_mpc
            .filter(|d| d.is_finite() && *d > 0.0)
            .unwrap_or(20.0);
        // Rescale slit coordinates if the 2D map dimensions differ from the IFU cube spatial grid
        let slit = match (req.map_width.filter(|&w| w > 0), req.map_height.filter(|&h| h > 0)) {
            (Some(mw), Some(mh)) if mw != nx || mh != ny => {
                let sx = (nx as f64) / (mw as f64);
                let sy = (ny as f64) / (mh as f64);
                let dx_m = req.slit.x1 - req.slit.x0;
                let dy_m = req.slit.y1 - req.slit.y0;
                let len_m = (dx_m * dx_m + dy_m * dy_m).sqrt();
                let perp_scale = if len_m > 1e-9 {
                    ((-dy_m / len_m) * sx).hypot((dx_m / len_m) * sy)
                } else {
                    (sx * sy).sqrt()
                };
                PvSlit {
                    x0: req.slit.x0 * sx,
                    y0: req.slit.y0 * sy,
                    x1: req.slit.x1 * sx,
                    y1: req.slit.y1 * sy,
                    width_px: req.slit.width_px * perp_scale,
                }
            }
            _ => req.slit,
        };
        // Derive physical pixel scale from FITS CUNIT/CTYPE/CDELT if available, otherwise requested or 0.25 kpc/px
        let pix_kpc = req
            .pixel_scale_kpc
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or_else(|| resolve_ifu_pixel_scale_kpc(&cube.cube, z, distance_mpc));

        let pv = extract_pv_slice_with_distance(
            data_slice,
            nx,
            ny,
            nz_slice,
            v_slice,
            &slit,
            pix_kpc,
            z,
            distance_mpc,
        )?;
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
    pub metadata: Vec<Ds9RegionMeta>,
    #[serde(default)]
    pub coord_frame: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Ds9IoResponse {
    pub status: &'static str,
    pub action: String,
    pub coord_frame: String,
    pub regions: Vec<Region2D>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub metadata: Vec<Ds9RegionMeta>,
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
                let canonical = format_ds9_regions_with_meta(
                    &parsed.regions,
                    &parsed.metadata,
                    &parsed.coord_frame,
                );
                (
                    StatusCode::OK,
                    Json(Ds9IoResponse {
                        status: "ok",
                        action: "parse".to_string(),
                        coord_frame: parsed.coord_frame,
                        regions: parsed.regions,
                        metadata: parsed.metadata,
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
        let metadata = req.metadata;
        let frame = req
            .coord_frame
            .as_deref()
            .unwrap_or("image")
            .trim()
            .to_ascii_lowercase();
        let ds9_text = format_ds9_regions_with_meta(&regions, &metadata, &frame);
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
                metadata,
                ds9_text,
            }),
        )
            .into_response()
    }
}

#[derive(Debug, Deserialize)]
pub struct ContoursRequest {
    /// Optional inline 2D field map (row-major `y * width + x`, `null` treated as `NaN`).
    #[serde(default, deserialize_with = "deserialize_bounded_optional_vec")]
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
    slot: MapSlot,
    MapBody(mut req, block): MapBody<ContoursRequest, MAX_JSON_BODY_BYTES>,
) -> Response {
    let active_ifu = state.active_ifu.read().ok().and_then(|g| g.clone());
    let pixels = MapPixels::new(req.data.take(), block);
    if pixels.is_none() && active_ifu.is_none() {
        return NoData::Ifu.into_response();
    }
    let res = tokio::task::spawn_blocking(move || -> Result<ContoursResponse, String> {
        let _slot = slot;
        let t0 = Instant::now();

        let (grid_f32, width, height) = if let Some(pixels) = pixels {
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
            if pixels.len() != total {
                return Err(format!(
                    "Contour data length {} does not match width*height = {total}",
                    pixels.len()
                ));
            }
            let vals: Vec<f32> = (0..total).map(|i| pixels.get(i) as f32).collect();
            (vals, w, h)
        } else {
            let cube = active_ifu.ok_or_else(|| NoData::Ifu.to_string())?;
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
    use std::sync::atomic::{AtomicBool, Ordering};
    use tower::ServiceExt;

    fn test_state() -> AppState {
        AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w39b-regions-test"),
        )
    }

    fn test_router() -> axum::Router {
        build_router(test_state())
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

    /// `CGSBIN01` request frame of `head` with `values` as the f32 block `key`.
    fn frame(mut head: serde_json::Value, key: &str, values: &[f32]) -> Vec<u8> {
        head[key] = serde_json::json!({ "$cgsbin": ["f32", 0, values.len()] });
        let mut text = head.to_string().into_bytes();
        text.resize((12 + text.len()).next_multiple_of(8) - 12, b' ');
        let mut out = b"CGSBIN01".to_vec();
        out.extend((text.len() as u32).to_le_bytes());
        out.extend(text);
        out.extend(values.iter().flat_map(|v| v.to_le_bytes()));
        out
    }

    async fn post(uri: &str, mime: &str, body: Vec<u8>) -> (StatusCode, serde_json::Value) {
        let req = Request::post(uri)
            .header(header::CONTENT_TYPE, mime)
            .body(Body::from(body))
            .unwrap();
        let resp = test_router().oneshot(req).await.unwrap();
        let status = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or_default())
    }

    const BIN: &str = crate::binary_payload::MIME;

    #[tokio::test]
    async fn region_stats_of_a_window_equal_those_of_the_whole_map() {
        let n = 512usize;
        let map: Vec<f32> = (0..n * n)
            .map(|i| if i % 97 == 0 { f32::NAN } else { 14.0 + ((i * 7919) % 10_007) as f32 / 1251.0 })
            .collect();
        let whole: Vec<Option<f64>> = map.iter().map(|&v| Some(f64::from(v)).filter(|v| v.is_finite())).collect();
        let (x0, y0, w, h) = (190usize, 200usize, 260usize, 250usize);
        let window: Vec<f32> = (0..w * h).map(|i| map[(y0 + i / w) * n + x0 + i % w]).collect();
        for region in [
            serde_json::json!({ "kind": "circle", "cx": 300.3, "cy": 310.7, "r": 71.9 }),
            serde_json::json!({ "kind": "annulus", "cx": 300.3, "cy": 310.7, "r_inner": 20.1, "r_outer": 80.0 }),
            serde_json::json!({ "kind": "box", "cx": 301.1, "cy": 309.9, "width": 120.0, "height": 61.3, "angle_deg": 33.0 }),
            serde_json::json!({ "kind": "polygon", "vertices": [[210.2, 220.0], [400.7, 260.3], [333.3, 420.1]] }),
            serde_json::json!({ "kind": "slit", "x0": 220.0, "y0": 230.5, "x1": 410.2, "y1": 400.0, "width_px": 7.0 }),
        ] {
            // Two kinds of request for the same map: all of it as JSON, 5 MB, and a binary window.
            let json = serde_json::json!({ "region": region, "data": whole, "width": n, "height": n });
            let (status, all) = post("/api/regions/stats", "application/json", json.to_string().into_bytes()).await;
            assert_eq!(status, StatusCode::OK, "{all}");
            let head = serde_json::json!({
                "region": region, "width": w, "height": h, "origin": [x0, y0], "map_size": [n, n]
            });
            let (status, part) = post("/api/regions/stats", BIN, frame(head, "data", &window)).await;
            assert_eq!(status, StatusCode::OK, "{part}");
            assert!(all["stats"]["finite_count"].as_u64().unwrap() > 1000);
            assert_eq!(all["stats"], part["stats"], "{region}");
            assert_eq!(part["width"], n);
        }
    }

    #[tokio::test]
    async fn region_stats_take_the_largest_map_and_refuse_what_is_wrong() {
        let n = 4096usize;
        let circle = serde_json::json!({ "kind": "circle", "cx": 2000.0, "cy": 2000.0, "r": 9.0 });
        let head = serde_json::json!({ "region": circle, "width": n, "height": n });
        let (status, body) = post("/api/regions/stats", BIN, frame(head, "data", &vec![2.5; n * n])).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["stats"]["mean"], 2.5);

        let small = |extra: serde_json::Value| {
            let mut head = serde_json::json!({ "region": circle, "width": 20, "height": 20 });
            head.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            frame(head, "data", &[1.0; 400])
        };
        for (extra, words) in [
            (serde_json::json!({ "origin": [1995, 1990], "map_size": [n, n] }), "does not cover the region"),
            (serde_json::json!({ "origin": [4090, 1990], "map_size": [n, n] }), "is not inside"),
            (serde_json::json!({ "origin": [usize::MAX, 0], "map_size": [n, n] }), "is not inside"),
            (serde_json::json!({ "map_size": [n, n + 1] }), "exceeds limit"),
            (serde_json::json!({ "width": 21 }), "does not match"),
        ] {
            let (status, body) = post("/api/regions/stats", BIN, small(extra)).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
            assert!(body["error"].as_str().unwrap().contains(words), "{body}");
        }
        let mut corners = vec![[0.0, 0.0]; 257];
        corners.extend([[5000.0, 0.0], [5000.0, 5000.0], [0.0, 5000.0]]);
        let polygon = serde_json::json!({ "kind": "polygon", "vertices": corners });
        let head = serde_json::json!({ "region": polygon, "width": n, "height": n });
        let (status, body) = post("/api/regions/stats", BIN, frame(head, "data", &vec![2.5; n * n])).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert!(body["error"].as_str().unwrap().contains("too many corners"), "{body}");
        let text = vec![b' '; super::MAX_JSON_BODY_BYTES + 1];
        let (status, _) = post("/api/regions/stats", "application/json", text).await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
        let (status, _) = post("/api/regions/stats", BIN, vec![0; super::MAX_STATS_BODY_BYTES + 1]).await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    }

    #[tokio::test]
    async fn map_requests_wait_for_a_slot_before_their_body_is_read() {
        let slots = super::MAP_SLOTS.acquire_many(2).await.unwrap();
        static READ: AtomicBool = AtomicBool::new(false);
        let body = Body::from_stream(futures_util::stream::once(async {
            READ.store(true, Ordering::SeqCst);
            Ok::<_, std::io::Error>(bytes::Bytes::from_static(b"{}"))
        }));
        let req = Request::post("/api/regions/stats")
            .header(header::CONTENT_TYPE, "application/json")
            .body(body)
            .unwrap();
        let waiting = tokio::spawn(test_router().oneshot(req));
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert!(!waiting.is_finished() && !READ.load(Ordering::SeqCst));
        drop(slots);
        assert!(waiting.await.unwrap().unwrap().status().is_client_error());
    }

    #[tokio::test]
    async fn contours_work_up_to_their_pixel_limit() {
        let n = 1024usize;
        let map: Vec<f32> = (0..n * n).map(|i| (i / n) as f32).collect();
        let head = serde_json::json!({ "width": n, "height": n, "levels": [500.0] });
        let (status, body) = post("/api/regions/contours", BIN, frame(head.clone(), "data", &map)).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["total_polylines"], 1);
        let mut json = head;
        json["data"] = serde_json::json!(map.iter().map(|&v| f64::from(v) + 0.123_456_789_012).collect::<Vec<_>>());
        let (status, body) = post("/api/regions/contours", "application/json", json.to_string().into_bytes()).await;
        assert_eq!(status, StatusCode::OK, "{body}");
    }

    #[tokio::test]
    async fn fits_export_takes_the_largest_map() {
        let n = 4096usize;
        let mut map = vec![19.234_568_f32; n * n];
        map[1] = f32::NAN;
        let head = serde_json::json!({ "nx": n, "ny": n, "field": "t" });
        let req = Request::post("/api/export/fits-2d")
            .header(header::CONTENT_TYPE, BIN)
            .body(Body::from(frame(head, "values", &map)))
            .unwrap();
        let resp = test_router().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let fits = resp.into_body().collect().await.unwrap().to_bytes();
        let first: Vec<f32> = fits[fits.len() - (n * n * 4).next_multiple_of(2880)..]
            .chunks(4)
            .take(3)
            .map(|b| f32::from_be_bytes([b[0], b[1], b[2], b[3]]))
            .collect();
        assert!(first[0] == map[0] && first[1].is_nan() && first[2] == map[0], "{first:?}");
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
        let state = test_state();
        *state.active_ifu.write().unwrap() = Some(super::demo_pv_ifu_cube());
        let app = build_router(state);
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

    #[tokio::test]
    async fn test_api_pv_slice_snapshot_256x256_center_slit() {
        let app = test_router();
        let body = serde_json::json!({
            "slit": {
                "x0": 64.0,
                "y0": 128.0,
                "x1": 192.0,
                "y1": 128.0,
                "width_px": 4.0
            },
            "source_mode": "snapshot",
            "map_width": 256,
            "map_height": 256,
            "view": "xz",
            "half_extent_kpc": 200.0,
            "demo_scale": "cgm",
            "redshift": 0.1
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
        let json: serde_json::Value = serde_json::from_slice(
            &resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(json["status"], "ok");
        assert!(json["source"].as_str().unwrap().starts_with("snapshot-"));
        assert!(json["pv"]["vmax"].as_f64().unwrap() > 0.0, "center 256x256 slit on 3D snapshot must return non-zero PV signal");
        let len_kpc = json["pv"]["slit_length_kpc"].as_f64().unwrap();
        assert!((len_kpc - 200.0).abs() < 1e-3, "expected 200 kpc slit length, got {len_kpc}");
    }

    #[tokio::test]
    async fn test_api_pv_slice_snapshot_without_demo_is_refused() {
        // c4 edge-2d-spectra finding 1: a hosted map must never get a PV cut of the demo halo.
        for demo_scale in [Some("cgm"), None] {
            let app = test_router();
            let mut body = serde_json::json!({
                "slit": { "x0": 64.0, "y0": 128.0, "x1": 192.0, "y1": 128.0, "width_px": 4.0 },
                "source_mode": "snapshot",
                "view": "xz",
                "map_width": 256,
                "map_height": 256,
                "use_demo_if_unloaded": false
            });
            if let Some(d) = demo_scale {
                body["demo_scale"] = serde_json::json!(d);
            }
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
            assert_eq!(resp.status(), StatusCode::CONFLICT, "demo_scale = {demo_scale:?}");
        }
    }

    #[tokio::test]
    async fn test_api_pv_slice_ifu_rescales_map_coords() {
        let app = test_router();
        let body = serde_json::json!({
            "slit": {
                "x0": 64.0,
                "y0": 128.0,
                "x1": 192.0,
                "y1": 128.0,
                "width_px": 4.0
            },
            "map_width": 256,
            "map_height": 256,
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
        let json: serde_json::Value = serde_json::from_slice(
            &resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!(json["pv"]["vmax"].as_f64().unwrap() > 0.0, "rescaled 256x256 IFU slit must hit cube center");
    }

    #[test]
    fn test_pv_slice_separable_parallel_matches_scalar_reference() {
        use cgs_core::projections::ProjectionCamera;
        use cgs_core::snapshot::GasSnapshot;

        let snap = GasSnapshot::generate_for_object(
            "cgm-pv-test",
            Some("CGM"),
            Some("TNG50-1"),
            Some(320.0),
            1200,
        );
        let slit = cgs_core::regions::PvSlit {
            x0: 64.0,
            y0: 128.0,
            x1: 192.0,
            y1: 128.0,
            width_px: 4.0,
        };
        let camera = ProjectionCamera::from_view_name(&snap, "xz");
        let map_w = 256usize;
        let map_h = 256usize;
        let half_extent_kpc = 200.0;

        let got = super::extract_snapshot_pv_slice(
            &snap,
            &camera,
            &slit,
            map_w,
            map_h,
            half_extent_kpc,
            0.1,
            20.0,
        )
        .expect("PV slice extraction");

        // Scalar reference mirroring the original 3-pass nested-exp implementation
        let mw = map_w as f64;
        let mh = map_h as f64;
        let u0 = ((slit.x0 / mw) * 2.0 - 1.0) * half_extent_kpc;
        let v0 = ((slit.y0 / mh) * 2.0 - 1.0) * half_extent_kpc;
        let u1 = ((slit.x1 / mw) * 2.0 - 1.0) * half_extent_kpc;
        let v1 = ((slit.y1 / mh) * 2.0 - 1.0) * half_extent_kpc;
        let du = u1 - u0;
        let dv = v1 - v0;
        let length_kpc = (du * du + dv * dv).sqrt();
        let tx = du / length_kpc;
        let ty = dv / length_kpc;
        let nx_perp = -ty;
        let ny_perp = tx;
        let pix_kpc = (2.0 * half_extent_kpc) / mw.max(mh);
        let n_pos = got.n_pos;
        let n_vel = got.n_vel;
        let ds_kpc = length_kpc / ((n_pos - 1) as f64);
        let center = snap.effective_center_kpc();
        let r = camera.right;
        let u_vec = camera.up;
        let los = camera.los;
        let n_cells = snap.x_kpc.len();

        let mut m_tot = 0.0_f64;
        let mut v_sum = 0.0_f64;
        for i in 0..n_cells {
            let m = (snap.mass_msun[i] as f64).max(0.0);
            if !m.is_finite() || m <= 0.0 {
                continue;
            }
            let v_los = (snap.vx_kms[i] as f64) * los[0]
                + (snap.vy_kms[i] as f64) * los[1]
                + (snap.vz_kms[i] as f64) * los[2];
            if v_los.is_finite() {
                m_tot += m;
                v_sum += m * v_los;
            }
        }
        let v_bulk = if m_tot > 0.0 { v_sum / m_tot } else { 0.0 };
        let mut v_var = 0.0_f64;
        for i in 0..n_cells {
            let m = (snap.mass_msun[i] as f64).max(0.0);
            if !m.is_finite() || m <= 0.0 {
                continue;
            }
            let v_los = (snap.vx_kms[i] as f64) * los[0]
                + (snap.vy_kms[i] as f64) * los[1]
                + (snap.vz_kms[i] as f64) * los[2]
                - v_bulk;
            if v_los.is_finite() {
                v_var += m * v_los * v_los;
            }
        }
        let v_rms = if m_tot > 0.0 { (v_var / m_tot).sqrt() } else { 150.0 };
        let v_half = (v_rms * 3.0).clamp(250.0, 1500.0);
        let dv_kms = (2.0 * v_half) / ((n_vel - 1) as f64);
        let velocity_kms: Vec<f64> = (0..n_vel).map(|iv| -v_half + (iv as f64) * dv_kms).collect();
        let half_slit_kpc = (0.5 * slit.width_px * pix_kpc).max(0.75 * pix_kpc);
        let mut expected = vec![0.0_f64; n_vel * n_pos];

        for i in 0..n_cells {
            let m = (snap.mass_msun[i] as f64).max(0.0);
            if !m.is_finite() || m <= 0.0 {
                continue;
            }
            let dx = (snap.x_kpc[i] as f64) - center[0];
            let dy = (snap.y_kpc[i] as f64) - center[1];
            let dz = (snap.z_kpc[i] as f64) - center[2];
            let u = dx * r[0] + dy * r[1] + dz * r[2];
            let v = dx * u_vec[0] + dy * u_vec[1] + dz * u_vec[2];
            let du_c = u - u0;
            let dv_c = v - v0;
            let s_kpc = du_c * tx + dv_c * ty;
            let d_perp = (du_c * nx_perp + dv_c * ny_perp).abs();
            let h_kpc = (snap.hsml_kpc[i] as f64).clamp(pix_kpc, 0.12 * half_extent_kpc);
            let sigma_perp = half_slit_kpc.max(0.5 * h_kpc);
            if d_perp > 3.0 * sigma_perp {
                continue;
            }
            let sigma_s = ds_kpc.max(0.5 * h_kpc);
            if s_kpc < -2.5 * sigma_s || s_kpc > length_kpc + 2.5 * sigma_s {
                continue;
            }
            let v_los = (snap.vx_kms[i] as f64) * los[0]
                + (snap.vy_kms[i] as f64) * los[1]
                + (snap.vz_kms[i] as f64) * los[2]
                - v_bulk;
            if !v_los.is_finite() {
                continue;
            }
            let temp_k = (snap.temp_k[i] as f64).clamp(1e2, 1e9);
            let sigma_v = (0.0908 * temp_k.sqrt()).clamp(dv_kms * 0.9, 0.25 * v_half);
            let w_perp = (-0.5 * (d_perp / sigma_perp).powi(2)).exp();
            let ip_min = (((s_kpc - 2.5 * sigma_s) / ds_kpc).floor() as isize)
                .clamp(0, (n_pos - 1) as isize) as usize;
            let ip_max = (((s_kpc + 2.5 * sigma_s) / ds_kpc).ceil() as isize)
                .clamp(0, (n_pos - 1) as isize) as usize;
            let iv_min = (((v_los - 2.5 * sigma_v + v_half) / dv_kms).floor() as isize)
                .clamp(0, (n_vel - 1) as isize) as usize;
            let iv_max = (((v_los + 2.5 * sigma_v + v_half) / dv_kms).ceil() as isize)
                .clamp(0, (n_vel - 1) as isize) as usize;
            for ip in ip_min..=ip_max {
                let s_bin = (ip as f64) * ds_kpc;
                let ws = (-0.5 * ((s_bin - s_kpc) / sigma_s).powi(2)).exp();
                let base_w = m * w_perp * ws;
                if base_w <= 0.0 {
                    continue;
                }
                for iv in iv_min..=iv_max {
                    let v_bin = velocity_kms[iv];
                    let wv = (-0.5 * ((v_bin - v_los) / sigma_v).powi(2)).exp();
                    expected[iv * n_pos + ip] += base_w * wv;
                }
            }
        }

        assert_eq!(got.values.len(), expected.len());
        let max_val = expected.iter().copied().fold(0.0_f64, f64::max).max(1.0);
        for (idx, (&g, &e)) in got.values.iter().zip(expected.iter()).enumerate() {
            let rel = (g - e).abs() / max_val;
            assert!(
                rel < 1e-11,
                "PV pixel {idx} diverged from scalar reference: got={g} expected={e} rel={rel}"
            );
        }
    }

    #[tokio::test]
    async fn pv_slice_handler_rejects_empty_and_truncated_ifu_cube_without_panicking() {
        use axum::{
            body::Body,
            http::{header, Request, StatusCode},
        };
        use tower::ServiceExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-pv-slice-bounds-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = crate::AppState::new(&tmp, &tmp);

        // 1. Empty nz == 0 cube must return 400 instead of panicking on 0..=0 slice
        let mut empty_cube = super::IfuCube::demo_muse_halpha();
        empty_cube.cube.nz = 0;
        empty_cube.cube.data.clear();
        empty_cube.spectral_axis.velocity_kms.clear();
        *state.active_ifu.write().unwrap() = Some(std::sync::Arc::new(empty_cube));
        let app = crate::build_router(state.clone());
        let body = serde_json::json!({
            "slit": { "x0": 0.0, "y0": 1.0, "x1": 3.0, "y1": 1.0, "width_px": 1.0 }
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
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // 2. Truncated voxel buffer must return 400 instead of panicking on out-of-bounds slice
        let mut truncated_cube = super::IfuCube::demo_muse_halpha();
        truncated_cube.cube.data.truncate(5);
        *state.active_ifu.write().unwrap() = Some(std::sync::Arc::new(truncated_cube));
        let app2 = crate::build_router(state);
        let resp2 = app2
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
        assert_eq!(resp2.status(), StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn test_api_pv_slice_ifu_non_degree_cunit_and_cube_redshift() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-pv-slice-units-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = crate::AppState::new(&tmp, &tmp);

        // 1. CUNIT1 = 'arcsec', CDELT1 = 0.2, cube.redshift = Some(0.5), req.redshift omitted
        let mut arcsec_cube = super::IfuCube::demo_muse_halpha();
        arcsec_cube.cube.cunit[0] = "arcsec".to_string();
        arcsec_cube.cube.cunit[1] = "arcsec".to_string();
        arcsec_cube.cube.cdelt[0] = -0.2;
        arcsec_cube.cube.cdelt[1] = 0.2;
        arcsec_cube.redshift = Some(0.5);
        *state.active_ifu.write().unwrap() = Some(std::sync::Arc::new(arcsec_cube));

        let app = crate::build_router(state.clone());
        let body = serde_json::json!({
            "slit": { "x0": 12.0, "y0": 32.0, "x1": 52.0, "y1": 32.0, "width_px": 2.0 }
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
        let json: serde_json::Value = serde_json::from_slice(
            &resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        let expected_kpc_per_px = 0.2 * cgs_core::regions::wcs_kpc_per_arcsec(0.5);
        let got_len_kpc = json["pv"]["slit_length_kpc"].as_f64().unwrap();
        assert!(
            (got_len_kpc - 40.0 * expected_kpc_per_px).abs() < 1e-3,
            "CUNIT1='arcsec' with cube.redshift=0.5 must yield {:.4} kpc, got {got_len_kpc:.4}",
            40.0 * expected_kpc_per_px
        );

        // 2. CUNIT1 = 'arcsec', CDELT1 = 1.5 (>= 1.0) must NOT fall back to 0.25 kpc/px
        let mut coarse_arcsec = super::IfuCube::demo_muse_halpha();
        coarse_arcsec.cube.cunit[0] = "arcsec".to_string();
        coarse_arcsec.cube.cunit[1] = "arcsec".to_string();
        coarse_arcsec.cube.cdelt[0] = -1.5;
        coarse_arcsec.cube.cdelt[1] = 1.5;
        coarse_arcsec.redshift = Some(0.05);
        *state.active_ifu.write().unwrap() = Some(std::sync::Arc::new(coarse_arcsec));
        let app2 = crate::build_router(state.clone());
        let resp2 = app2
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
        assert_eq!(resp2.status(), StatusCode::OK);
        let json2: serde_json::Value = serde_json::from_slice(
            &resp2.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        let expected_coarse_kpc = 40.0 * 1.5 * cgs_core::regions::wcs_kpc_per_arcsec(0.05);
        assert!(
            (json2["pv"]["slit_length_kpc"].as_f64().unwrap() - expected_coarse_kpc).abs() < 1e-3
        );

        // 3. CUNIT1 = 'kpc', CDELT1 = 0.5 must use physical 0.5 kpc/px directly
        let mut kpc_cube = super::IfuCube::demo_muse_halpha();
        kpc_cube.cube.cunit[0] = "kpc".to_string();
        kpc_cube.cube.cunit[1] = "kpc".to_string();
        kpc_cube.cube.cdelt[0] = 0.5;
        kpc_cube.cube.cdelt[1] = 0.5;
        *state.active_ifu.write().unwrap() = Some(std::sync::Arc::new(kpc_cube));
        let app3 = crate::build_router(state.clone());
        let resp3 = app3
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
        assert_eq!(resp3.status(), StatusCode::OK);
        let json3: serde_json::Value = serde_json::from_slice(
            &resp3.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!((json3["pv"]["slit_length_kpc"].as_f64().unwrap() - 20.0).abs() < 1e-6);

        // 4. Rescaled 256x256 map width_px = 3.0 on 64x64 cube preserves 0.75 cube px without inflating to 1.0
        let rescale_body = serde_json::json!({
            "slit": { "x0": 64.0, "y0": 128.0, "x1": 192.0, "y1": 128.0, "width_px": 3.0 },
            "map_width": 256,
            "map_height": 256
        });
        let app4 = crate::build_router(state);
        let resp4 = app4
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/regions/pv-slice")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(rescale_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp4.status(), StatusCode::OK);
        let json4: serde_json::Value = serde_json::from_slice(
            &resp4.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!((json4["pv"]["width_px"].as_f64().unwrap() - 0.75).abs() < 1e-6);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn test_api_pv_slice_ifu_vs_snapshot_pa_parity_and_snapshot_validation() {
        let app = test_router();
        for slit in [
            serde_json::json!({ "x0": 32.0, "y0": 10.0, "x1": 32.0, "y1": 54.0, "width_px": 2.0 }),
            serde_json::json!({ "x0": 10.0, "y0": 32.0, "x1": 54.0, "y1": 32.0, "width_px": 2.0 }),
            serde_json::json!({ "x0": 10.0, "y0": 20.0, "x1": 54.0, "y1": 44.0, "width_px": 3.0 }),
            serde_json::json!({ "x0": 54.0, "y0": 44.0, "x1": 10.0, "y1": 20.0, "width_px": 3.0 }),
        ] {
            let ifu_body = serde_json::json!({
                "slit": slit,
                "use_demo_if_unloaded": true,
                "map_width": 64,
                "map_height": 64
            });
            let snap_body = serde_json::json!({
                "slit": slit,
                "source_mode": "snapshot",
                "view": "xz",
                "demo_scale": "cgm",
                "map_width": 64,
                "map_height": 64,
                "half_extent_kpc": 200.0
            });
            let r_ifu = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/regions/pv-slice")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(ifu_body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            let r_snap = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/regions/pv-slice")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(snap_body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r_ifu.status(), StatusCode::OK);
            assert_eq!(r_snap.status(), StatusCode::OK);
            let j_ifu: serde_json::Value =
                serde_json::from_slice(&r_ifu.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            let j_snap: serde_json::Value =
                serde_json::from_slice(&r_snap.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            let pa_ifu = j_ifu["pv"]["slit_pa_deg"].as_f64().unwrap();
            let pa_snap = j_snap["pv"]["slit_pa_deg"].as_f64().unwrap();
            assert!(
                (pa_ifu - pa_snap).abs() < 1e-9,
                "IFU PA ({pa_ifu}) and snapshot PA ({pa_snap}) must match for slit {slit}"
            );
        }

        // Snapshot invalid slits (zero-length, width_px=0) must return 400 BAD_REQUEST
        for bad_slit in [
            serde_json::json!({ "x0": 32.0, "y0": 32.0, "x1": 32.0, "y1": 32.0, "width_px": 2.0 }),
            serde_json::json!({ "x0": 10.0, "y0": 20.0, "x1": 50.0, "y1": 40.0, "width_px": 0.0 }),
        ] {
            let bad_body = serde_json::json!({
                "slit": bad_slit,
                "source_mode": "snapshot",
                "view": "xz",
                "demo_scale": "cgm",
                "map_width": 64,
                "map_height": 64
            });
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/regions/pv-slice")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(bad_body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        }
    }

    #[tokio::test]
    async fn test_api_ds9_io_preserves_exclude_color_text_and_sexagesimal() {
        let app = test_router();
        let ds9_input = "\
# Region file format: DS9 version 4.1
fk5
-line(12:21:54.900,+04:28:25.10,12:21:55.100,+04:28:27.30) # line=0 0 width=4.50 color=cyan text={MajorAxis}
";
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/regions/ds9-io")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "action": "parse", "ds9_text": ds9_input }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let json: serde_json::Value = serde_json::from_slice(
            &resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(json["regions"].as_array().unwrap().len(), 1);
        assert_eq!(json["metadata"][0]["exclude"], true);
        assert_eq!(json["metadata"][0]["color"], "cyan");
        assert_eq!(json["metadata"][0]["text"], "MajorAxis");
        assert!(json["ds9_text"].as_str().unwrap().contains("-line("));
    }

    #[tokio::test]
    async fn pv_slice_snapshot_mode_handles_small_map_dimensions_without_clamp_panic() {
        let app = build_router(test_state().with_demo());
        for (mw, mh) in [(1usize, 1usize), (8, 8), (16, 16), (16, 8)] {
            let body = serde_json::json!({
                "source_mode": "snapshot",
                "slit": { "x0": 0.0, "y0": 0.0, "x1": mw as f64, "y1": mh as f64, "width_px": 2.0 },
                "map_width": mw,
                "map_height": mh,
                "half_extent_kpc": 200.0
            });
            let resp = app
                .clone()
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
            assert_eq!(
                resp.status(),
                StatusCode::OK,
                "POST /api/regions/pv-slice with map_width={mw}, map_height={mh} must not panic"
            );
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(json["status"], "ok");
            let n_pos = json["pv"]["n_pos"].as_u64().unwrap() as usize;
            let n_vel = json["pv"]["n_vel"].as_u64().unwrap() as usize;
            let vals = json["pv"]["values"].as_array().unwrap();
            assert_eq!(vals.len(), n_pos * n_vel);
            assert!(
                vals.iter().all(|v| v.as_f64().is_some_and(f64::is_finite)),
                "PV values must all be finite for map_width={mw}, map_height={mh}"
            );
        }
    }
}
