//! `POST /api/maps/render`, `POST /api/maps/fits`, and `POST /api/maps/panel-grid`:
//! general temet-style field maps, stellar light g/r/i composites, and synchronized multi-panel grids.

use crate::xray_maps_api::{resolve_camera, resolve_target_snapshot};
use crate::{AppState, LoadedSnapshot};
use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::maps::{
    api_max_map_pix, export_field_map_fits_with, map_mem_budget_bytes,
    plan_map_memory_px, render_field_map_opts, tilt_camera, MAX_SMOOTH_SIGMA_PIX, render_panel_grid, MapOpts, resolve_half_extent_kpc, FieldMap,
    MapField, MapMethod, MapRequest, MapWeight, PanelGridRequest, PanelKind, MAX_BOX_RVIR,
    MAX_MAP_PIX, MAX_PANEL_GRID_PANELS, MIN_BOX_RVIR,
};
use cgs_core::io::{CellRange, HaloCells};
use cgs_core::maps_sky::Projection;
use cgs_core::maps_support::SupportRule;
use cgs_core::particle_maps::{particle_count, star_cells, star_fields, ParticleType, PartQty};
use cgs_core::sph_deposit::Deposition;
use serde::Deserialize;
use std::sync::Arc;

#[derive(Debug, Clone, Default, Deserialize)]
pub struct MapRenderRequest {
    #[serde(default)]
    pub field: Option<String>,
    #[serde(default)]
    pub weight: Option<String>,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub view: Option<String>,
    /// Halo-centric full box width in units of `R_200c` / `meta.rvir_kpc` (`0.05..=20.0`).
    #[serde(default)]
    pub box_rvir: Option<f64>,
    /// Full image width in units of the snapshot virial radius (default 2).
    #[serde(default)]
    pub width_rvir: Option<f64>,
    /// Explicit half-width [kpc]; overrides `width_rvir` when `box_rvir` is unset.
    #[serde(default, alias = "half_width_kpc")]
    pub half_extent_kpc: Option<f64>,
    /// LOS depth (or slice thickness) in units of the image width.
    #[serde(default)]
    pub depth_fac: Option<f64>,
    /// Square side length in pixels: 16 up to `CGS_MAX_MAP_PIX` (default 2048); out of range is rejected.
    #[serde(default)]
    pub n_pix: Option<usize>,
    /// Rectangular output: width and height in pixels (both required together, each 16 up to the
    /// limit); override `n_pix`. Pixels stay square, so `y` spans `n_pix_y / n_pix_x` of the width.
    #[serde(default)]
    pub n_pix_x: Option<usize>,
    #[serde(default)]
    pub n_pix_y: Option<usize>,
    /// Field-of-view width with a unit in `fov_unit` (`rvir`, `kpc`, `pc`, `arcsec`, `arcmin`);
    /// wins over `box_rvir`, `half_extent_kpc` and `width_rvir`. Angles need redshift above 0.
    #[serde(default)]
    pub fov_width: Option<f64>,
    #[serde(default)]
    pub fov_unit: Option<String>,
    /// Absolute LOS depth (or slice thickness) [kpc]; wins over `depth_fac`.
    #[serde(default)]
    pub depth_kpc: Option<f64>,
    /// View direction relative to `view`: azimuth turns about the base line of sight, then
    /// inclination tilts away from it (degrees, defaults 0; `face` + 90 inclination is edge-on).
    #[serde(default)]
    pub inclination_deg: Option<f64>,
    #[serde(default)]
    pub azimuth_deg: Option<f64>,
    /// Shift of the view centre along `[right, up]` or `[right, up, los]` [kpc].
    #[serde(default)]
    pub center_shift_kpc: Option<Vec<f64>>,
    /// `ortho` (default), `equirectangular`, `mollweide` or `azimuthal` (observer at the view centre).
    #[serde(default)]
    pub projection: Option<String>,
    /// Multiplier on every cell's smoothing support (temet `hsmlFac`); default the preset's factor.
    #[serde(default)]
    pub hsml_fac: Option<f64>,
    /// Which support radius `hsml_fac` multiplies: `kernel` (the recorded kernel of particle data,
    /// the default there), `halosight` or `temet` (2 or 2.5 cell radii); see `docs/MAPS_API.md`.
    #[serde(default)]
    pub smoothing_preset: Option<String>,
    /// Gaussian post-smoothing FWHM [kpc] (temet `smoothFWHM`); default 0 = off.
    #[serde(default)]
    pub smooth_fwhm_kpc: Option<f64>,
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
    /// Kernel deposition: `fast` (default), `exact_cubic` or `exact_wendland`.
    #[serde(default)]
    pub deposition: Option<String>,
    /// CLOUDY grid for ion fields (`c23-fg20` default, `c17-fg11`, or an alias).
    #[serde(default)]
    pub model: Option<String>,
    /// Particle type: `gas` (default), `star` or `dm`. Star fields are `mass`, `age`,
    /// `metallicity`, `luminosity` (those the snapshot's star block has); see `/api/maps/limits`.
    #[serde(default)]
    pub particle: Option<String>,
    /// Where the cells come from: `cube` (default: the loaded or demo snapshot), `hosted_cells`
    /// (the real cells of the hosted object `object_id`) or `auto`; see `docs/MAPS_API.md`.
    #[serde(default)]
    pub source: Option<String>,
    /// Hosted object id (as for `/api/hosted/raycast`); needed for `hosted_cells`.
    #[serde(default)]
    pub object_id: Option<String>,
    /// Particle types the client wants; the hosted cells hold gas only.
    #[serde(default)]
    pub particle_types: Option<Vec<String>>,
    /// Which cells to map: `all` (default: every loaded cell), `fof` (the FoF halo) or `subhalo`
    /// (bound to the subhalo at the view centre). The last two need a local group-ordered snapshot with
    /// its group catalogue beside it; without one they answer 422.
    #[serde(default)]
    pub cell_set: Option<String>,
}

fn err_json(status: StatusCode, body: serde_json::Value) -> Box<Response> {
    Box::new((status, Json(body)).into_response())
}

/// Bytes reserved by field maps currently running, so concurrent big maps cannot exceed the budget.
static MAP_BYTES_IN_FLIGHT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub(crate) struct MemReservation(&'static std::sync::atomic::AtomicU64, u64);

impl Drop for MemReservation {
    fn drop(&mut self) {
        self.0.fetch_sub(self.1, std::sync::atomic::Ordering::SeqCst);
    }
}

fn reserve_bytes(
    counter: &'static std::sync::atomic::AtomicU64,
    bytes: u64,
    budget: u64,
) -> Option<MemReservation> {
    use std::sync::atomic::Ordering::SeqCst;
    let mut cur = counter.load(SeqCst);
    loop {
        if cur + bytes > budget {
            return None;
        }
        match counter.compare_exchange_weak(cur, cur + bytes, SeqCst, SeqCst) {
            Ok(_) => return Some(MemReservation(counter, bytes)),
            Err(seen) => cur = seen,
        }
    }
}

pub(crate) fn reserve_map_bytes(bytes: u64, budget: u64) -> Option<MemReservation> {
    reserve_bytes(&MAP_BYTES_IN_FLIGHT, bytes, budget)
}

/// `particle_types` of `GET /api/maps/limits`: what the current snapshot can be mapped as.
fn particle_types_json(snap: Option<&cgs_core::snapshot::GasSnapshot>) -> serde_json::Value {
    let gas = snap.map_or(0, |s| particle_count(s, ParticleType::Gas));
    let stars = snap.map_or(0, |s| particle_count(s, ParticleType::Star));
    let star_fields: Vec<&str> = snap.map_or_else(Vec::new, |s| star_fields(s).iter().map(|q| q.name()).collect());
    let why = |ok: bool, msg: &str| match (ok, snap) {
        (true, _) => serde_json::Value::Null,
        (_, None) => "no gas snapshot is open".into(),
        _ => msg.into(),
    };
    serde_json::json!([
        { "id": "gas", "label": "Gas", "available": gas > 0, "count": gas,
          "reason": why(gas > 0, "this snapshot has no gas cells") },
        { "id": "star", "label": "Stars", "available": stars > 0, "count": stars, "fields": star_fields,
          "reason": why(stars > 0, "this snapshot has no star particles (PartType4)") },
        { "id": "dm", "label": "Dark matter", "available": false, "count": 0,
          "reason": "dark matter particles (PartType1) are not loaded; only gas, stars and black holes are kept" },
    ])
}

/// Field-of-view units accepted by `fov_unit`.
const FOV_UNITS: [&str; 5] = ["rvir", "kpc", "pc", "arcsec", "arcmin"];
const EXPORT_FORMATS: [&str; 3] = ["fits", "png", "npy"];
/// Why a particle map cannot be made from this snapshot, in plain words; `Ok` when it can.
fn check_particles(
    snap: &cgs_core::snapshot::GasSnapshot,
    particle: ParticleType,
    field: MapField,
    weight: MapWeight,
    method: &str,
) -> Result<(), String> {
    match particle {
        ParticleType::Gas => Ok(()),
        ParticleType::Dm => Err(
            "this snapshot has no dark matter particles: PartType1 is not loaded, only gas, stars and black holes are kept"
                .to_string(),
        ),
        ParticleType::Star => {
            let have = star_fields(snap);
            if particle_count(snap, particle) == 0 {
                return Err("this snapshot has no star particles (PartType4)".to_string());
            }
            if let MapField::Particle(q) = field {
                if !have.contains(&q) {
                    return Err(format!("the stars in this snapshot carry no {}", q.name()));
                }
            }
            if matches!(weight, MapWeight::Field(_)) {
                return Err("a gas field cannot weight a star map; use weight mass, volume or none".to_string());
            }
            if weight == MapWeight::Mass && matches!(method, "weighted" | "slice") && !have.contains(&PartQty::Mass) {
                return Err("the stars in this snapshot carry no mass; use weight none or volume".to_string());
            }
            Ok(())
        }
    }
}

const EXTRA_FIELDS: [&str; 7] =
    ["vrad", "vel_los", "velsigma_los", "xray_sb", "xray_hard_sb", "sigma_gas", "sigma_gas_cgs"];

/// Why the FoF and subhalo cell sets cannot be mapped.
const NO_HALO_CELLS: &str = "not available for this data: no group catalogue was read with the loaded snapshot";
const NO_HALO_CELLS_HOSTED: &str = "not available for this data: hosted cells carry no halo membership";
const NO_HALO_CELLS_STARS: &str = "not available for star maps: only gas cells carry halo membership";

/// `cell_sets` of `GET /api/maps/limits`, shaped like `particle_types`.
fn cell_sets_json(n_cells: usize, halo: Option<&HaloCells>) -> serde_json::Value {
    let set = |id: &str, label: &str, cells: Option<(u64, &CellRange)>| {
        let n = cells.map_or(0, |(_, c)| c.range[1] - c.range[0]);
        serde_json::json!({
            "id": id, "label": label, "available": n > 0, "count": n,
            "halo_id": cells.map(|(i, _)| i), "complete": cells.map(|(_, c)| c.complete),
            "reason": match cells {
                None => Some(NO_HALO_CELLS),
                Some(_) if n == 0 => Some("this halo has no loaded gas cells"),
                Some(_) => None,
            },
        })
    };
    serde_json::json!([
        { "id": "all", "label": "All loaded cells", "available": true, "count": n_cells, "reason": null },
        set("fof", "FoF halo", halo.map(|h| (h.group_id, &h.fof))),
        set("subhalo", "Bound to subhalo", halo.map(|h| (h.subhalo_id, &h.subhalo))),
    ])
}

/// The loaded cells of the FoF halo or subhalo, with the label of the map; `Err` is the reason in plain words.
fn halo_cell_range(fof: bool, halo: Option<&HaloCells>) -> Result<([usize; 2], String), &'static str> {
    let h = halo.ok_or(NO_HALO_CELLS)?;
    let (name, id, cells) = if fof { ("FoF halo", h.group_id, &h.fof) } else { ("Subhalo", h.subhalo_id, &h.subhalo) };
    if cells.range[0] >= cells.range[1] {
        return Err("not available for this data: this halo has no loaded gas cells");
    }
    Ok((cells.range, format!("{name} {id}{}", if cells.complete { "" } else { ", partly loaded" })))
}

fn cell_set_unavailable(fof: bool, why: &str) -> Box<Response> {
    let (id, name) = if fof { ("fof", "FoF halo") } else { ("subhalo", "subhalo") };
    err_json(
        StatusCode::UNPROCESSABLE_ENTITY,
        serde_json::json!({
            "error": format!("The {name} cell set is {why}"),
            "code": "cell_set_unavailable",
            "detail": { "requested": id, "available": ["all"] },
        }),
    )
}

/// Cell smoothing presets: the factor on each cell's support `max(2 r_cell, hsml)`. temet's gas
/// default is 2.5 cell radii, which is `hsml_fac` 1.25 here.
const HSML_PRESETS: [(&str, f64); 2] = [("halosight", 1.0), ("temet", 1.25)];
/// Preset of particle data with a kernel record: the support radius its sightlines use.
const KERNEL_PRESET: &str = "kernel";

/// The support rule and factor a request asks for, and whether the recorded kernel is used.
fn resolve_smoothing(
    preset: Option<&str>,
    hsml_fac: Option<f64>,
    recorded: bool,
) -> Result<(SupportRule, f64, bool), String> {
    let (rule, fac) = match preset.map(str::trim).filter(|p| !p.is_empty()) {
        None => (SupportRule::Auto, 1.0),
        Some(KERNEL_PRESET) if recorded => (SupportRule::Auto, 1.0),
        Some(KERNEL_PRESET) => return Err("smoothing_preset kernel needs particle data with a recorded smoothing kernel".into()),
        Some(p) => match HSML_PRESETS.iter().find(|(id, _)| *id == p) {
            Some(&(_, f)) => (SupportRule::Cell, f),
            None => return Err(format!("smoothing_preset must be kernel, halosight or temet, got '{p}'")),
        },
    };
    Ok((rule, hsml_fac.unwrap_or(fac), recorded && rule == SupportRule::Auto))
}

/// `kernel`, `halosight`, `temet` or `custom` for a kernel method; `none` for histo and Voronoi slices.
fn smoothing_preset(method: MapMethod, hsml_fac: f64, kernel: bool) -> &'static str {
    if matches!(method, MapMethod::Histo | MapMethod::HistoMaxIp | MapMethod::HistoMinIp | MapMethod::VoronoiSlice) {
        return "none";
    }
    if kernel {
        return if (hsml_fac - 1.0).abs() < 1e-9 { KERNEL_PRESET } else { "custom" };
    }
    HSML_PRESETS.iter().find(|(_, f)| (f - hsml_fac).abs() < 1e-9).map_or("custom", |(id, _)| id)
}

/// `GET /api/maps/limits`: everything `POST /api/maps/render` and `/api/maps/export` accept, so a
/// client can show exactly the controls this server supports.
pub async fn maps_limits_handler(State(state): State<AppState>) -> Json<serde_json::Value> {
    // the snapshot a render would use now
    let snap = state.active_snapshot().ok();
    let particle_types = particle_types_json(snap.as_ref().map(|s| &s.snapshot));
    Json(serde_json::json!({
        "particle_types": particle_types,
        "min_pix": 16,
        "max_pix": api_max_map_pix(),
        "mem_budget_mb": map_mem_budget_bytes() >> 20,
        "in_flight_mb": MAP_BYTES_IN_FLIGHT.load(std::sync::atomic::Ordering::SeqCst) >> 20,
        "methods": ["column", "weighted", "slice", "maxip", "minip", "maxip_temet", "minip_temet", "histo", "histo_maxip", "histo_minip", "voronoi_slice"],
        "cell_sets": cell_sets_json(
            snap.as_ref().map_or(0, |s| s.snapshot.len()),
            snap.as_ref().and_then(|s| state.halo_cells_of(s)).as_ref(),
        ),
        "depositions": ["fast", "exact_cubic", "exact_wendland"],
        "projections": Projection::NAMES,
        "weights": { "named": ["mass", "volume", "none"], "any_volume_field": true },
        "extra_fields": EXTRA_FIELDS,
        "fov_units": FOV_UNITS,
        "views": ["face", "edge", "xy", "xz", "yz"],
        "export_formats": EXPORT_FORMATS,
        "colormaps": ["inferno", "viridis", "plasma", "magma", "cividis", "coolwarm", "gray"],
        "ranges": {
            "box_rvir": [MIN_BOX_RVIR, MAX_BOX_RVIR],
            "width_rvir": [0.01, 20.0],
            "hsml_fac": {
                "exclusive_min": 0.0, "default": 1.0,
                "presets": HSML_PRESETS.iter().map(|(id, f)| serde_json::json!({ "id": id, "hsml_fac": f })).collect::<Vec<_>>(),
            },
            "smooth_fwhm_kpc": { "min": 0.0, "max_sigma_pix": MAX_SMOOTH_SIGMA_PIX },
            "inclination_deg": [-360.0, 360.0],
            "azimuth_deg": [-360.0, 360.0],
        },
        "capabilities": {
            "rectangular_pixels": true,
            "hsml_fac": true,
            "smoothing_preset": true,
            "smooth_fwhm": true,
            "weight_field": true,
            "inclination_azimuth": true,
            "center_shift": true,
            "fov_units": true,
            "depth": true,
            "voronoi_slice": true,
            "sky_projections": true,
            "export": true,
            "binary_payload": true,
            "async_jobs": true,
            "size_estimate": true,
            "hosted_cells": true,
            "hosted_preflight": true,
            "hosted_cells_bricked": true,
            "histo_extremes": true,
            "temet_extremes": true,
            "gas_surface_density": true,
            "hsml_presets": true,
            "cell_sets": true,
        },
        "hosted_cells": crate::maps_hosted::limits_json(&state),
        "async_jobs": {
            "create": "POST /api/maps/jobs",
            "status": "GET /api/maps/jobs/{id}",
            "cancel": "DELETE /api/maps/jobs/{id}",
            "estimate": "GET /api/maps/estimate",
            "threshold_mpix": crate::maps_jobs::async_threshold_mpix(),
            "hosted_always_async": true,
            "progress": "estimated from elapsed time; no hook in the renderer",
        },
        "notes": {
            "voronoi_slice": "native-cell lookup on the plane through the view centre; not periodic-wrapped",
            "sky_projections": "observer at the view centre; column and weighted only; no smoothing",
            "arcsec_arcmin": "need redshift above 0",
        },
    }))
}

/// Half-width [kpc] of a field of view `width` in `unit` (full width).
fn fov_half_kpc(width: f64, unit: Option<&str>, snap: &cgs_core::snapshot::GasSnapshot) -> Result<f64, String> {
    if !(width.is_finite() && width > 0.0) {
        return Err(format!("fov_width must be finite and above 0, got {width}"));
    }
    let unit = unit.unwrap_or("rvir").trim().to_ascii_lowercase();
    let z = snap.meta.redshift;
    let kpc = match unit.as_str() {
        "rvir" | "r200c" => {
            if !(snap.meta.rvir_kpc.is_finite() && snap.meta.rvir_kpc > 0.0) {
                return Err("this snapshot has no virial radius; use kpc".to_string());
            }
            width * snap.meta.rvir_kpc
        }
        "kpc" => width,
        "pc" => width * 1e-3,
        "arcsec" | "arcmin" => {
            let da_mpc = snap.meta.cosmology_or_planck18().angular_diameter_distance_mpc(z.max(0.0));
            if !(z > 0.0 && da_mpc.is_finite() && da_mpc > 0.0) {
                return Err(format!("{unit} needs a snapshot at redshift above 0 (z = {z})"));
            }
            let arcsec = if unit == "arcsec" { width } else { 60.0 * width };
            arcsec / 206_264.806_247 * da_mpc * 1e3
        }
        _ => return Err(format!("Unsupported fov_unit '{unit}' ({})", FOV_UNITS.join(", "))),
    };
    if !(1e-3..=1e7).contains(&kpc) {
        return Err(format!("field of view of {kpc:.3e} kpc is outside 1e-3 to 1e7 kpc"));
    }
    Ok(0.5 * kpc)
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

/// The opened snapshot, or the demo halo a request names with `demo_scale`.
pub(crate) fn pick_snapshot(
    state: &AppState,
    demo_scale: Option<&str>,
) -> Result<Arc<LoadedSnapshot>, crate::NoData> {
    Ok(resolve_target_snapshot(state, demo_scale)?.0)
}

/// A finished map plus the resolved settings it was made with (echoed into exports).
pub struct Rendered {
    pub map: FieldMap,
    pub settings: serde_json::Value,
    /// Where the cells came from; present when the request carried `source`.
    pub provenance: Option<serde_json::Value>,
}

/// Everything a map depends on: the parsed snapshot, and the request with what the server added to it.
pub(crate) struct MadeFrom {
    /// Weak, so that a kept map neither holds a closed snapshot in memory nor blocks a recentre. Even so it
    /// stops `Arc::get_mut` (`star_hsml::install`), so nothing but the one kept map may hold on to it.
    pub snapshot: std::sync::Weak<LoadedSnapshot>,
    /// `Debug` text: it covers every field, also ones added later, and tells -0 from 0.
    inputs: String,
}

impl MadeFrom {
    pub fn same(&self, other: &MadeFrom) -> bool {
        self.snapshot.ptr_eq(&other.snapshot) && self.inputs == other.inputs
    }
}

/// A map with its `provenance` next to the map keys (one flat JSON object, also in binary form).
#[derive(serde::Serialize)]
pub struct MapWithProvenance<'a> {
    #[serde(flatten)]
    pub map: &'a FieldMap,
    pub hsml_fac: f64,
    /// `kernel` (recorded kernel radius), `halosight` (2 cell radii), `temet` (2.5), `custom`, or
    /// `none` for a method with no kernel.
    pub smoothing_preset: &'a str,
    /// Which cells were mapped (`all`), and what that covers for this data.
    pub cell_set: &'a str,
    pub cell_set_label: &'a str,
    /// Simulation code of the mapped snapshot, as in the `SIMCODE` card.
    pub simcode: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provenance: Option<&'a serde_json::Value>,
}

impl Rendered {
    pub fn view(&self) -> MapWithProvenance<'_> {
        let s = |k: &str| self.settings[k].as_str().unwrap_or("");
        MapWithProvenance {
            map: &self.map,
            hsml_fac: self.settings["hsml_fac"].as_f64().unwrap_or(1.0),
            smoothing_preset: s("smoothing_preset"),
            cell_set: s("cell_set"),
            cell_set_label: s("cell_set_label"),
            simcode: s("simcode"),
            provenance: self.provenance.as_ref(),
        }
    }
}

/// Simulation code of a snapshot, or empty when its file type names none (CGS1, NPZ, yt).
fn simcode_of(format: cgs_core::snapshot::SimFormat) -> &'static str {
    use cgs_core::snapshot::SimFormat as F;
    match format {
        F::CgsBinary | F::NumpyNpz | F::FitsCube | F::YtGeneric => "",
        f => cgs_core::fits_export::fits_simcode_label(f),
    }
}

fn unprocessable(msg: String) -> Box<Response> {
    err_json(StatusCode::UNPROCESSABLE_ENTITY, serde_json::json!({ "error": msg }))
}

async fn render(state: &AppState, req: MapRenderRequest, mode: RenderMode) -> Result<Arc<Rendered>, Box<Response>> {
    match render_inner(state, req, mode).await? {
        Outcome::Done(r, _) => Ok(r),
        Outcome::Planned { .. } => unreachable!("only RenderMode::Plan plans"),
    }
}

/// How `render_inner` treats the memory reservation.
pub(crate) enum RenderMode {
    /// Render now; 503 when other big maps hold the budget (the `/render` behaviour).
    Run,
    /// As `Run`, but answer with this kept map when the request would make the very same one now.
    Save(Arc<crate::maps_jobs::KeptMap>),
    /// Validate and plan only; nothing is rendered or reserved.
    Plan,
    /// Render for a job: wait for the budget instead of answering 503, and give up when the flag is
    /// set. The stages follow a hosted-cell job (download, parse, render, encode).
    Job(Arc<std::sync::atomic::AtomicBool>, Option<Arc<crate::maps_hosted::Stages>>),
}

/// What a planned hosted-cell job will cost besides the render.
#[derive(Clone, Copy, Debug)]
pub(crate) struct HostedPlan {
    pub download_bytes: u64,
    pub n_cells: u64,
}

pub(crate) enum Outcome {
    Done(Arc<Rendered>, MadeFrom),
    Planned { est_bytes: u64, mpix: f64, hosted: Option<HostedPlan> },
}

/// The hosted cells cover a sphere of this radius around the halo centre [kpc].
pub(crate) const CUTOUT_RADIUS_KPC: f64 = 400.0;

fn hosted_err(e: crate::maps_hosted::HostedErr) -> Box<Response> {
    e.into_response()
}

/// A stellar or dark-matter field asked of the gas-only hosted cells.
fn looks_non_gas(field_name: &str) -> bool {
    let f = field_name.trim().to_ascii_lowercase();
    MapField::from_particle_name(&f).is_some() || f.contains("star") || f.contains("stellar") || f == "dm" || f.contains("dark")
}

/// `exact_budget_exceeded` (413) from the core's budget message, for hosted maps.
fn exact_budget_body(msg: &str, nx: usize, ny: usize) -> Option<serde_json::Value> {
    let rest = msg.strip_prefix("Exact 2D deposition work budget exceeded: ")?;
    let evals: u64 = rest.split_whitespace().next()?.parse().ok()?;
    let budget_s = cgs_core::sph_deposit::exact_2d_time_budget_s();
    let estimated_s = cgs_core::sph_deposit::estimate_exact_2d_seconds(evals);
    // `budget` is the time budget expressed as an evaluation count on this pool (deprecated alias for older clients).
    let budget = cgs_core::sph_deposit::exact_2d_eval_budget();
    Some(serde_json::json!({
        "error": msg,
        "code": "exact_budget_exceeded",
        "detail": {
            "pixel_cell_evals": evals, "budget": budget, "estimated_s": estimated_s, "budget_s": budget_s,
            "threads": rayon::current_num_threads(),
            "n_pix_x": nx, "n_pix_y": ny,
            "suggestion": if msg.contains("method maxip or minip") { "maxip_or_minip" } else { "fast" },
        },
    }))
}

pub(crate) async fn render_inner(state: &AppState, req: MapRenderRequest, mut mode: RenderMode) -> Result<Outcome, Box<Response>> {
    let t_req = std::time::Instant::now();
    let particle_name = req.particle.as_deref().unwrap_or("gas");
    let particle = ParticleType::from_name(particle_name).ok_or_else(|| {
        bad_request(format!("Unsupported particle type '{particle_name}' (gas, star, dm)"))
    })?;
    let sel = crate::maps_hosted::select(&req).map_err(hosted_err)?;
    let field_name = req.field.as_deref().unwrap_or(if particle == ParticleType::Gas { "nH" } else { "mass" });
    let field = if particle == ParticleType::Gas {
        MapField::from_name(field_name)
    } else {
        MapField::from_particle_name(field_name)
    }
    .ok_or_else(|| {
        if sel.is_some() && looks_non_gas(field_name) {
            return crate::maps_hosted::HostedErr::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "particle_type_unavailable",
                format!("The hosted cells hold gas only, not '{field_name}'"),
                serde_json::json!({ "requested": field_name, "available": ["gas"] }),
            )
            .into_response();
        }
        bad_request(format!("Unsupported map field '{field_name}' for particle type '{}'", particle.name()))
    })?;
    let weight_name = req.weight.as_deref().unwrap_or("mass");
    let weight = MapWeight::from_name(weight_name)
        .ok_or_else(|| bad_request(format!("Unsupported map weight '{weight_name}'")))?;
    if let Some(b) = req.box_rvir {
        if !(b.is_finite() && (MIN_BOX_RVIR..=MAX_BOX_RVIR).contains(&b)) {
            return Err(bad_request(format!(
                "box_rvir must be in [{MIN_BOX_RVIR}, {MAX_BOX_RVIR}]"
            )));
        }
    }
    let width_rvir = req.width_rvir.unwrap_or(2.0);
    let depth_fac = req.depth_fac.filter(|d| d.is_finite() && *d > 0.0);
    if !(width_rvir.is_finite() && (0.01..=20.0).contains(&width_rvir)) {
        return Err(bad_request("width_rvir must be in [0.01, 20]".to_string()));
    }
    let model = crate::routes_spectra::resolve_ionization_model(req.model.as_deref())?;
    // `Some(true)`: the FoF halo, `Some(false)`: the subhalo
    let halo_set = match req.cell_set.as_deref().map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        None | Some("all") => None,
        Some("fof") => Some(true),
        Some("subhalo") => Some(false),
        Some(other) => return Err(bad_request(format!("Unsupported cell_set '{other}' (all, fof, subhalo)"))),
    };
    let method_name = req.method.as_deref().unwrap_or("column");
    // Where the cells come from. A planned job does not download: it asks the host for the size.
    let mut bundle: Option<crate::maps_hosted::Bundle> = None;
    let mut hosted_plan: Option<HostedPlan> = None;
    // before any download
    if let Some(fof) = halo_set {
        if sel.is_some() {
            return Err(cell_set_unavailable(fof, NO_HALO_CELLS_HOSTED));
        }
        if particle != ParticleType::Gas {
            return Err(cell_set_unavailable(fof, NO_HALO_CELLS_STARS));
        }
    }
    // a bricked pack stands in for a bundle that is too large (or that has no single file)
    let mut bricked: Option<crate::maps_hosted::bricked::PackRef> = None;
    let mut loaded = match &sel {
        None => pick_snapshot(state, req.demo_scale.as_deref()).map_err(|e| Box::new(e.into_response()))?,
        Some(sel) => {
            use crate::maps_hosted as mh;
            let peek = mh::peek_cached(state, sel).await;
            let ready = match (&mode, peek) {
                (RenderMode::Job(_, st), Some(b)) => {
                    if let Some(st) = st {
                        st.skip(0);
                        st.skip(1);
                    }
                    Some(b)
                }
                (_, Some(b)) => Some(b),
                (RenderMode::Job(cancel, stages), None) => match mh::get_bundle(state, sel, stages.as_ref(), Some(cancel)).await {
                    Ok(b) => Some(b),
                    Err(e) => {
                        bricked = Some(mh::bricked::fallback(state, sel, e).await.map_err(hosted_err)?);
                        None
                    }
                },
                (m @ (RenderMode::Plan | RenderMode::Run | RenderMode::Save(_)), None) => {
                    let pf = match mh::preflight_info(state, sel).await {
                        Ok(pf) if pf.bytes > mh::max_inmem_bytes() => Err(mh::too_large_err(&sel.object_id, pf.bytes)),
                        other => other,
                    };
                    match pf {
                        Ok(pf) => {
                            if matches!(m, RenderMode::Plan) {
                                hosted_plan = Some(HostedPlan { download_bytes: if pf.cached { 0 } else { pf.bytes }, n_cells: pf.n_cells });
                                None
                            } else {
                                if !pf.cached && pf.bytes > mh::SYNC_MAX_DOWNLOAD_BYTES {
                                    return Err(hosted_err(mh::use_jobs_err(&sel.object_id, pf.bytes)));
                                }
                                Some(mh::get_bundle(state, sel, None, None).await.map_err(hosted_err)?)
                            }
                        }
                        Err(e) => {
                            bricked = Some(mh::bricked::fallback(state, sel, e).await.map_err(hosted_err)?);
                            None
                        }
                    }
                }
            };
            match ready {
                Some(b) => {
                    hosted_plan = Some(HostedPlan { download_bytes: 0, n_cells: b.info.n_cells });
                    let l = b.loaded.clone();
                    bundle = Some(b);
                    l
                }
                None => match &bricked {
                    Some(pr) => pr.placeholder().map_err(hosted_err)?,
                    // planned, bundle not on this server yet: a demo halo stands in while the settings are checked,
                    // and no value of it is answered
                    None => crate::xray_maps_api::get_demo_snapshot("cgm"),
                },
            }
        }
    };
    let unloaded = sel.is_some() && bundle.is_none() && bricked.is_none();
    let invalid_fov = |m: String| -> Box<Response> {
        crate::maps_hosted::HostedErr::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid_fov", m.clone(), serde_json::json!({ "reason": m })).into_response()
    };
    if field == MapField::Particle(PartQty::Age) && crate::api_helpers::no_star_ages(&loaded.snapshot) {
        return Err(Box::new(crate::NoData::StarAges.into_response()));
    }
    check_particles(&loaded.snapshot, particle, field, weight, method_name).map_err(unprocessable)?;
    let drawn = if let MapField::Cell(f) = field { Some(f) } else { None };
    let weighing = if let MapWeight::Field(f) = weight { Some(f) } else { None };
    for f in drawn.into_iter().chain(weighing).filter(|_| !unloaded) {
        // the stand-in of a bricked pack has no cells yet, its column list says what they hold
        let in_bricks = matches!(f, cgs_core::VolumeField::Bmag | cgs_core::VolumeField::PlasmaBeta)
            && bricked.as_ref().is_some_and(|pr| pr.pack.meta.columns.iter().any(|c| c == "bx"));
        if !in_bricks {
            crate::api_helpers::need_field(&loaded.snapshot, f).map_err(|e| Box::new(e.into_response()))?;
        }
    }
    let mut cell_range = None;
    let mut cell_set_label =
        if sel.is_some() && particle == ParticleType::Gas { "All hosted cells" } else { "All loaded cells" }.to_string();
    if let Some(fof) = halo_set {
        let (range, label) =
            halo_cell_range(fof, state.halo_cells_of(&loaded).as_ref()).map_err(|why| cell_set_unavailable(fof, why))?;
        cell_range = Some(range);
        cell_set_label = label;
    }
    let simcode = simcode_of(loaded.snapshot.meta.format);
    let cell_set = match halo_set {
        None => "all",
        Some(true) => "fof",
        Some(false) => "subhalo",
    };
    let snap_rvir = loaded.snapshot.meta.rvir_kpc;
    let fallback_half = req
        .half_extent_kpc
        .filter(|h| h.is_finite() && *h > 0.0)
        .unwrap_or_else(|| {
            if snap_rvir.is_finite() && snap_rvir > 0.0 {
                0.5 * width_rvir * snap_rvir
            } else if req.width_rvir.is_some()
                && loaded.snapshot.meta.view_extent_kpc().is_finite()
                && loaded.snapshot.meta.view_extent_kpc() > 0.0
            {
                0.5 * width_rvir * (0.5 * loaded.snapshot.meta.view_extent_kpc()).max(1.0)
            } else {
                0.0
            }
        });
    let mut box_rvir = req.box_rvir;
    let half = if unloaded {
        1.0
    } else if let Some(w) = req.fov_width {
        box_rvir = None;
        fov_half_kpc(w, req.fov_unit.as_deref(), &loaded.snapshot)
            .map_err(|m| if sel.is_some() { invalid_fov(m.clone()) } else { unprocessable(m) })?
    } else {
        resolve_half_extent_kpc(&loaded.snapshot, fallback_half, req.box_rvir)
            .map_err(|m| if sel.is_some() { invalid_fov(m.clone()) } else { bad_request(m) })?
    };
    let depth_kpc = match req.depth_kpc {
        Some(d) if d.is_finite() && d > 0.0 => Some(d),
        Some(d) => return Err(unprocessable(format!("depth_kpc must be finite and above 0, got {d}"))),
        None => depth_fac.map(|f| f * 2.0 * half),
    };
    // Slices default to 10% of the image width.
    let method = MapMethod::from_name(method_name, Some(depth_kpc.unwrap_or(0.2 * half)))
        .ok_or_else(|| bad_request(format!("Unsupported map method '{method_name}'")))?;
    let max_pix = if sel.is_some() { crate::maps_hosted::hosted_max_pix() } else { api_max_map_pix() };
    let proj_name = req.projection.as_deref().unwrap_or("ortho");
    let projection = Projection::from_name(proj_name).ok_or_else(|| {
        bad_request(format!("Unsupported projection '{proj_name}' ({})", Projection::NAMES.join(", ")))
    })?;
    let (n_pix, n_pix_y) = match (req.n_pix_x, req.n_pix_y) {
        (Some(x), Some(y)) => (x, y),
        (None, None) => {
            let x = req.n_pix.unwrap_or(256);
            (x, if projection.is_sky() { projection.default_height(x.max(16)) } else { x })
        }
        _ => return Err(unprocessable("n_pix_x and n_pix_y must be given together".to_string())),
    };
    for (name, v) in [("n_pix_x", n_pix), ("n_pix_y", n_pix_y)] {
        if v < 16 {
            return Err(err_json(
                StatusCode::UNPROCESSABLE_ENTITY,
                serde_json::json!({ "error": format!("{name} must be at least 16, got {v}"), "min": 16 }),
            ));
        }
        if v > max_pix {
            let mut body = serde_json::json!({
                "error": format!("{name} {v} exceeds the server limit {max_pix}"),
                "requested": v, "max": max_pix,
                "hint": "ask for fewer pixels, or raise CGS_MAX_MAP_PIX on the server",
            });
            if sel.is_some() {
                body["code"] = "map_too_large".into();
                body["detail"] = serde_json::json!({ "requested": v, "max": max_pix });
            }
            return Err(err_json(StatusCode::PAYLOAD_TOO_LARGE, body));
        }
    }
    let incl = req.inclination_deg.unwrap_or(0.0);
    let azim = req.azimuth_deg.unwrap_or(0.0);
    if !(incl.is_finite() && azim.is_finite()) {
        return Err(unprocessable("inclination_deg and azimuth_deg must be finite".to_string()));
    }
    let mut shift = [0.0f64; 3];
    if let Some(c) = &req.center_shift_kpc {
        if !(c.len() == 2 || c.len() == 3) || !c.iter().all(|v| v.is_finite()) {
            return Err(unprocessable("center_shift_kpc must be 2 or 3 finite numbers [right, up, los]".to_string()));
        }
        shift[..c.len()].copy_from_slice(c);
    }
    // a plan made before the download has no record yet; the render checks it again
    let recorded = particle == ParticleType::Gas
        && (unloaded || loaded.snapshot.meta.gas_kernel.as_ref().is_some_and(|g| g.is_usable()));
    let (support_rule, hsml_fac, kernel_support) =
        resolve_smoothing(req.smoothing_preset.as_deref(), req.hsml_fac, recorded).map_err(unprocessable)?;
    let smooth_fwhm_kpc = req.smooth_fwhm_kpc.unwrap_or(0.0);
    if !(hsml_fac.is_finite() && hsml_fac > 0.0) || !(smooth_fwhm_kpc.is_finite() && smooth_fwhm_kpc >= 0.0) {
        return Err(err_json(
            StatusCode::UNPROCESSABLE_ENTITY,
            serde_json::json!({ "error": "hsml_fac must be finite and > 0, smooth_fwhm_kpc finite and >= 0" }),
        ));
    }
    let budget = map_mem_budget_bytes();
    let threads = rayon::current_num_threads();
    let (gx, gy) = if projection.is_sky() { projection.grid_dims(n_pix, n_pix_y) } else { (n_pix, n_pix_y) };
    let Some((est, max_accumulators)) = plan_map_memory_px(
        (gx as u64) * (gy as u64),
        method,
        field == MapField::VelSigmaLos,
        threads,
        budget,
    ) else {
        return Err(err_json(
            StatusCode::PAYLOAD_TOO_LARGE,
            serde_json::json!({
                "error": format!("a {gx} x {gy} map does not fit the memory budget of {} MB", budget >> 20),
                "requested": n_pix, "budget_mb": budget >> 20,
                "hint": "ask for fewer pixels, or raise CGS_MAP_MEM_MB on the server",
            }),
        ));
    };
    let dep_name = req.deposition.as_deref().unwrap_or("fast");
    let deposition = Deposition::from_name(dep_name).ok_or_else(|| {
        bad_request(format!(
            "Unsupported deposition '{dep_name}' (fast, exact_cubic, exact_wendland)"
        ))
    })?;
    // Where the view lies against the hosted cells (the 400 kpc cutout radius; ISM boxes are far smaller).
    let half_depth_kpc = match method {
        MapMethod::Slice { thickness_kpc } => 0.5 * thickness_kpc.max(0.0),
        _ => depth_kpc.map_or(f64::INFINITY, |d| 0.5 * d),
    };
    let mut outside_bundle = false;
    if sel.is_some() && !unloaded {
        let out_of_region = |half_y: f64| -> Box<Response> {
            crate::maps_hosted::HostedErr::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "out_of_region",
                "The view lies beyond the hosted cells",
                serde_json::json!({
                    "region": "cutout_400kpc", "half_extent_kpc": half, "half_extent_y_kpc": half_y,
                    "center_shift_kpc": shift, "max_radius_kpc": CUTOUT_RADIUS_KPC,
                }),
            )
            .into_response()
        };
        if projection.is_sky() {
            // the observer must sit inside the cells; they end at the cutout edge in every direction
            if shift.iter().map(|c| c * c).sum::<f64>().sqrt() > CUTOUT_RADIUS_KPC {
                return Err(out_of_region(0.0));
            }
        } else {
            let half_y = half * n_pix_y as f64 / n_pix as f64;
            let (wholly, partly) = crate::maps_hosted::footprint_vs_cutout(shift, half, half_y, half_depth_kpc, CUTOUT_RADIUS_KPC);
            if wholly {
                return Err(out_of_region(half_y));
            }
            outside_bundle = partly;
        }
    }
    let (view, right, up, los) = (req.view.clone(), req.right, req.up, req.los);
    // the camera frame; the pack's metadata frames a bricked object exactly as its cells would
    let camera = tilt_camera(resolve_camera(&loaded.snapshot, view.as_deref(), right, up, los), incl, azim);
    // which bricks the view needs, before any download
    let mut brick_plan: Option<(Vec<usize>, u64)> = None;
    if let (Some(pr), Some(sel)) = (&bricked, &sel) {
        let fp = cgs_core::bricked_map::MapFootprint {
            center_kpc: [0.0; 3],
            shift_kpc: shift,
            right: camera.right,
            up: camera.up,
            los: camera.los,
            half_x_kpc: half,
            half_y_kpc: half * n_pix_y as f64 / n_pix as f64,
            half_depth_kpc,
            pix_kpc: 2.0 * half / gx as f64,
            hsml_fac,
            support: support_rule,
            sky: projection.is_sky(),
            voronoi_slice: matches!(method, MapMethod::VoronoiSlice),
        };
        let plan = crate::maps_hosted::bricked::plan(pr, &sel.object_id, &fp).map_err(hosted_err)?;
        if matches!(mode, RenderMode::Run | RenderMode::Save(_)) && plan.1 > crate::maps_hosted::SYNC_MAX_DOWNLOAD_BYTES {
            return Err(hosted_err(crate::maps_hosted::use_jobs_err(&sel.object_id, plan.1)));
        }
        hosted_plan = Some(HostedPlan { download_bytes: plan.1, n_cells: pr.pack.meta.n_cells });
        brick_plan = Some(plan);
    }
    if matches!(mode, RenderMode::Plan) {
        return Ok(Outcome::Planned { est_bytes: est, mpix: (gx as f64) * (gy as f64) / 1e6, hosted: hosted_plan });
    }
    // a map of a budget-thinned local snapshot says so (hosted bundles are never thinned here)
    let load_sampling = if sel.is_some() { None } else { state.load_sampling_of(&loaded, particle == ParticleType::Star) };
    // a bricked view gets its cells below, new ones for each map, so `snapshot` is dead by then and it is never kept
    let made_from = MadeFrom {
        snapshot: Arc::downgrade(&loaded),
        inputs: format!(
            "{:?}",
            (&req, cell_range, &cell_set_label, &load_sampling, bundle.as_ref().map(|b| &b.info.sha256), max_pix, max_accumulators)
        ),
    };
    if let RenderMode::Save(kept) = &mode {
        if kept.made_from.same(&made_from) {
            return Ok(Outcome::Done(kept.map.clone(), made_from));
        }
        // another map: let go of the kept one, its memory may be needed
        mode = RenderMode::Run;
    }
    let reservation = loop {
        if let Some(r) = reserve_map_bytes(est, budget) {
            break r;
        }
        // a map that is only kept gives way to one being made
        if state.kept_map.clear() {
            continue;
        }
        match &mode {
            RenderMode::Job(cancel, _) if !cancel.load(std::sync::atomic::Ordering::SeqCst) => {
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            }
            RenderMode::Job(..) => return Err(err_json(StatusCode::CONFLICT, serde_json::json!({ "error": "cancelled" }))),
            _ => {
                let mut resp = err_json(
                    StatusCode::SERVICE_UNAVAILABLE,
                    serde_json::json!({ "error": "other large maps are running; retry shortly", "estimate_mb": est >> 20 }),
                );
                resp.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from_static("2"));
                return Err(resp);
            }
        }
    };
    let hosted = sel.is_some();
    // bricked cells: range-read the bricks of the view (the stages show it as the download)
    let mut bricked_block: Option<serde_json::Value> = None;
    if let (Some(pr), Some(sel), Some((ids, bytes))) = (&bricked, &sel, &brick_plan) {
        let (stages, cancel) = match &mode {
            RenderMode::Job(c, st) => (st.as_ref(), Some(&**c)),
            _ => (None, None),
        };
        let (b, stats) = crate::maps_hosted::bricked::load(pr, sel, ids, *bytes, stages, cancel).await.map_err(hosted_err)?;
        loaded = b.loaded.clone();
        bricked_block = Some(crate::maps_hosted::bricked::provenance_block(&stats, *bytes));
        bundle = Some(b);
    }
    if let RenderMode::Job(_, Some(st)) = &mode {
        st.begin(2);
    }

    #[cfg(test)]
    state.kept_map.renders.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let res = tokio::task::spawn_blocking(move || {
        // star maps deposit the star particles in the gas snapshot's frame and centre
        let star_view = match particle {
            ParticleType::Star => Some(star_cells(&loaded.snapshot).map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, serde_json::json!({ "error": e })))?),
            _ => None,
        };
        // hosted bundles are in the viz-pack disk frame centred on the halo: the origin is the centre
        let center_kpc = if hosted { Some([0.0; 3]) } else { star_view.is_some().then(|| loaded.snapshot.effective_center_kpc()) };
        let render_snap = star_view.as_ref().unwrap_or(&loaded.snapshot);
        let map_req = MapRequest {
            field,
            weight,
            method,
            camera,
            half_extent_kpc: half,
            box_rvir,
            depth_kpc,
            n_pix,
            deposition,
            model,
        };
        let _held = reservation;
        let opts = MapOpts {
            max_pix,
            hsml_fac,
            support: support_rule,
            smooth_fwhm_kpc,
            max_accumulators: Some(max_accumulators),
            n_pix_y: Some(n_pix_y),
            shift_kpc: shift,
            projection,
            center_kpc,
            cell_range,
        };
        let t_render = std::time::Instant::now();
        let map = render_field_map_opts(render_snap, &map_req, &opts).map_err(|e| {
            match hosted.then(|| exact_budget_body(&e, n_pix, n_pix_y)).flatten() {
                Some(body) => (StatusCode::PAYLOAD_TOO_LARGE, body),
                None => (StatusCode::BAD_REQUEST, serde_json::json!({ "error": e })),
            }
        })?;
        let render_ms = t_render.elapsed().as_millis() as u64;
        // how fine the cells are where the map looks
        let support = hosted.then(|| {
            let view = cgs_core::maps_support::SupportView {
                camera: &camera,
                center_kpc: [0.0; 3],
                shift_kpc: shift,
                half_x_kpc: half,
                half_y_kpc: half * n_pix_y as f64 / n_pix as f64,
                half_depth_kpc,
                hsml_fac,
                support: support_rule,
                all_cells: projection.is_sky(),
            };
            cgs_core::maps_support::cell_support_stats(&loaded.snapshot, &view)
        });
        Ok((map, support, render_ms))
    })
    .await;
    match res {
        Ok(Ok((map, support, render_ms))) => {
            let mut settings = serde_json::json!({
                "particle": particle.name(), "field": map.field, "weight": map.weight, "method": map.method,
                "view": req.view, "projection": map.projection,
                "n_pix_x": map.width, "n_pix_y": map.height,
                "half_extent_kpc": map.half_extent_kpc, "half_extent_y_kpc": map.half_extent_y_kpc,
                "depth_kpc": map.depth_kpc, "hsml_fac": hsml_fac, "smooth_fwhm_kpc": smooth_fwhm_kpc,
                "deposition": map.deposition, "inclination_deg": incl, "azimuth_deg": azim,
                "center_shift_kpc": shift, "model": map.model, "cold_phase": map.cold_phase, "snapshot": map.snapshot_name,
                "redshift": map.redshift, "unit": map.unit, "log": map.log,
                "smoothing_preset": if map.deposition.starts_with("grid_cells") { "none" } else { smoothing_preset(method, hsml_fac, kernel_support) },
                "cell_set": cell_set,
                "cell_set_label": cell_set_label, "simcode": simcode,
            });
            let provenance = match (&sel, &bundle, support) {
                (Some(sel), Some(bundle), Some((n_in_view, support))) => {
                    // pixel size of the output grid; sky maps have none
                    let pixel_kpc = if projection.is_sky() { f64::NAN } else { map.pixel_scale_kpc };
                    Some(crate::maps_hosted::provenance_json(&crate::maps_hosted::ProvenanceInput {
                        selection: sel,
                        bundle,
                        n_in_view,
                        support,
                        pixel_kpc,
                        support_capped_cells: map.support_capped_cells,
                        outside_bundle,
                        deposition: &map.deposition,
                        total_ms: t_req.elapsed().as_millis() as u64,
                        render_ms,
                        bricked: bricked_block,
                    }))
                }
                _ if req.source.is_some() => Some(serde_json::json!({ "source": "server_snapshot" })),
                _ => None,
            };
            let provenance = match (provenance, load_sampling) {
                (p, None) => p,
                (p, Some(ls)) => {
                    let mut p = p.unwrap_or_else(|| serde_json::json!({ "source": "server_snapshot" }));
                    p["load_sampling"] = serde_json::json!(ls);
                    Some(p)
                }
            };
            if let Some(why) = &map.deposition_reason {
                settings["deposition_reason"] = serde_json::json!(why);
            }
            if let Some(p) = &provenance {
                settings["provenance"] = p.clone();
            }
            if let Some(note) = map.sfr_estimate {
                settings["sfr_estimate"] = note.into();
            }
            Ok(Outcome::Done(Arc::new(Rendered { map, settings, provenance }), made_from))
        }
        Ok(Err((status, body))) => Err(err_json(status, body)),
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
    headers: HeaderMap,
    Json(req): Json<MapRenderRequest>,
) -> Response {
    match render(&state, req, RenderMode::Run).await {
        Ok(r) => crate::binary_payload::respond(&headers, r.view()),
        Err(resp) => *resp,
    }
}

fn safe_name(map: &FieldMap, ext: &str) -> String {
    let estimate = map.sfr_estimate.map_or("", |_| cgs_core::SFR_ESTIMATE_FILE);
    let stem: String = format!("cgs_map_{}_{}_{}{estimate}", map.snapshot_name, map.field, map.method)
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '_' })
        .collect();
    format!("attachment; filename=\"{stem}.{ext}\"")
}

/// FITS header cards for a render: the settings plus the hosted-cell provenance cards.
fn fits_cards_for(settings: &serde_json::Value) -> Vec<(String, String)> {
    const CARDS: [(&str, &str); 19] = [
        ("FIELD", "field"), ("WEIGHT", "weight"), ("METHOD", "method"), ("PROJ", "projection"),
        ("NPIXX", "n_pix_x"), ("NPIXY", "n_pix_y"), ("HALFX", "half_extent_kpc"),
        ("HALFY", "half_extent_y_kpc"), ("DEPTH", "depth_kpc"), ("HSMLFAC", "hsml_fac"),
        ("SMOOTH", "smooth_fwhm_kpc"), ("INCL", "inclination_deg"), ("AZIM", "azimuth_deg"),
        ("SHIFT", "center_shift_kpc"), ("CLOUDY", "model"), ("SNAP", "snapshot"),
        ("SMOOTHPR", "smoothing_preset"), ("CELLSET", "cell_set"), ("CELLNAME", "cell_set_label"),
    ];
    let mut cards: Vec<(String, String)> = CARDS
        .iter()
        .map(|(k, j)| {
            let v = &settings[*j];
            (k.to_string(), v.as_str().map_or_else(|| v.to_string(), str::to_string))
        })
        .collect();
    cards.extend(cgs_core::io::fits_writer::long_text_cards("SFGAS", settings["cold_phase"].as_str().unwrap_or("")));
    if let Some(code) = settings["simcode"].as_str().filter(|c| !c.is_empty()) {
        cards.push(("SIMCODE".into(), code.into()));
    }
    if let Some(why) = settings["deposition_reason"].as_str() {
        cards.push(("DEPWHY".into(), why.into()));
    }
    cards.extend(crate::maps_hosted::fits_cards(&settings["provenance"]));
    let ls = &settings["provenance"]["load_sampling"];
    if ls.is_object() {
        cards.push(("SAMPLING".into(), ls["sampling"].as_str().unwrap_or("").into()));
        cards.push(("SUBSAMP".into(), ls["stride_factor"].to_string()));
        cards.push(("RESCALED".into(), if ls["extensive_rescaled"] == true { "T" } else { "F" }.into()));
    }
    cards
}

/// `POST /api/maps/fits` returns the same map as a 2D FITS/WCS file.
pub async fn maps_fits_handler(
    State(state): State<AppState>,
    Json(req): Json<MapRenderRequest>,
) -> Response {
    let r = match render(&state, req, RenderMode::Run).await {
        Ok(r) => r,
        Err(resp) => return *resp,
    };
    let (map, settings) = (&r.map, &r.settings);
    let bytes = export_field_map_fits_with(map, &fits_cards_for(settings));
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/fits"));
    if let Ok(val) = HeaderValue::from_str(&safe_name(map, "fits")) {
        headers.insert(header::CONTENT_DISPOSITION, val);
    }
    (StatusCode::OK, headers, bytes).into_response()
}

/// Body of `POST /api/maps/export`: every render field plus the output choice.
#[derive(Debug, Deserialize)]
pub struct MapExportRequest {
    #[serde(flatten)]
    pub map: MapRenderRequest,
    /// `fits` (all settings as header cards), `png` (colour image, settings in a `tEXt` chunk) or
    /// `npy` (float32, shape `(n_pix_y, n_pix_x)`, row 0 = bottom). Default `png`.
    #[serde(default)]
    pub format: Option<String>,
    /// PNG colour range (default: the map's 5th and 99th percentiles) and colormap.
    #[serde(default)]
    pub vmin: Option<f64>,
    #[serde(default)]
    pub vmax: Option<f64>,
    #[serde(default)]
    pub colormap: Option<String>,
    /// PNG size in pixels (default: the data size); `resample` is `nearest` (default) or `bilinear`.
    #[serde(default)]
    pub raster_width: Option<usize>,
    #[serde(default)]
    pub raster_height: Option<usize>,
    #[serde(default)]
    pub resample: Option<String>,
    /// Id of the map job that made the map on screen: the file is then written from that map, without
    /// rendering it again, while the server still keeps it and it is what a render would give now.
    #[serde(default)]
    pub job: Option<String>,
}

/// Escape to printable ASCII so the settings fit in an HTTP header.
fn ascii_json(v: &serde_json::Value) -> String {
    v.to_string()
        .chars()
        .flat_map(|c| {
            if c.is_ascii() && !c.is_ascii_control() {
                vec![c]
            } else {
                format!("\\u{:04x}", c as u32).chars().collect()
            }
        })
        .collect()
}

/// `POST /api/maps/export`: render and return a FITS, PNG or NPY file at the requested pixel size.
/// The resolved settings travel with every format (FITS cards, PNG `tEXt` `cgs-settings`, and the
/// `X-CGS-Map-Settings` response header).
pub async fn maps_export_handler(
    State(state): State<AppState>,
    Json(req): Json<MapExportRequest>,
) -> Response {
    let format = req.format.as_deref().unwrap_or("png").trim().to_ascii_lowercase();
    if !EXPORT_FORMATS.contains(&format.as_str()) {
        return *bad_request(format!("Unsupported export format '{format}' ({})", EXPORT_FORMATS.join(", ")));
    }
    // Same limit the render itself applies for this source.
    let max_pix = match crate::maps_hosted::select(&req.map) {
        Ok(Some(_)) => crate::maps_hosted::hosted_max_pix(),
        _ => api_max_map_pix(),
    };
    let (rw, rh) = (req.raster_width, req.raster_height);
    for (name, v) in [("raster_width", rw), ("raster_height", rh)] {
        match v {
            Some(v) if v < 16 => return *unprocessable(format!("{name} must be at least 16, got {v}")),
            Some(v) if v > max_pix => {
                return *err_json(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    serde_json::json!({ "error": format!("{name} {v} exceeds the server limit {max_pix}"), "requested": v, "max": max_pix }),
                )
            }
            _ => {}
        }
    }
    let bilinear = match req.resample.as_deref().unwrap_or("nearest") {
        "nearest" => false,
        "bilinear" => true,
        other => return *bad_request(format!("Unsupported resample '{other}' (nearest, bilinear)")),
    };
    let mode = req.job.as_deref().and_then(|id| state.kept_map.get(id)).map_or(RenderMode::Run, RenderMode::Save);
    let r = match render(&state, req.map, mode).await {
        Ok(r) => r,
        Err(resp) => return *resp,
    };
    let (map, settings) = (&r.map, &r.settings);
    let (bytes, ctype, ext) = match format.as_str() {
        "fits" => {
            let cards = fits_cards_for(settings);
            (export_field_map_fits_with(map, &cards), "application/fits", "fits")
        }
        "npy" => (
            cgs_core::maps_export::encode_npy_f32(&map.values, map.width, map.height),
            "application/x-npy",
            "npy",
        ),
        _ => {
            let (ow, oh) = (rw.unwrap_or(map.width), rh.unwrap_or(map.height));
            let vals = cgs_core::maps_export::resample(&map.values, map.width, map.height, ow, oh, bilinear);
            // a flat map (a zoom inside one grid cell) gets the range the app gives it
            let p99 = if map.p99 > map.p5 { map.p99 } else { map.p5 + 1.0 };
            let (vmin, vmax) = (req.vmin.unwrap_or(map.p5), req.vmax.unwrap_or(p99));
            if !(vmin.is_finite() && vmax.is_finite()) || vmin >= vmax {
                return *unprocessable(format!("vmin must be below vmax (got {vmin}, {vmax})"));
            }
            let rgba = cgs_core::maps::colorize_field_map_rgba(&vals, vmin, vmax, req.colormap.as_deref().unwrap_or("inferno"));
            let mut text = settings.clone();
            text["vmin"] = vmin.into();
            text["vmax"] = vmax.into();
            text["raster_px"] = serde_json::json!([ow, oh]);
            (
                cgs_core::maps_export::encode_png_rgba(&rgba, ow, oh, &[("cgs-settings", &ascii_json(&text)), ("Software", "HaloSight")]),
                "image/png",
                "png",
            )
        }
    };
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(ctype));
    if let Ok(val) = HeaderValue::from_str(&safe_name(map, ext)) {
        headers.insert(header::CONTENT_DISPOSITION, val);
    }
    if let Ok(val) = HeaderValue::from_str(&ascii_json(settings)) {
        headers.insert("x-cgs-map-settings", val);
    }
    (StatusCode::OK, headers, bytes).into_response()
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum PanelSpecInput {
    Name(String),
    Detailed(PanelSpecDetailed),
}

#[derive(Debug, Deserialize)]
pub struct PanelSpecDetailed {
    pub field: String,
    #[serde(default)]
    pub weight: Option<String>,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub dust_screen: Option<bool>,
    #[serde(default)]
    pub asinh_q: Option<f64>,
    #[serde(default)]
    pub stretch: Option<f64>,
    #[serde(default)]
    pub minimum: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub struct PanelGridApiRequest {
    pub panels: Vec<PanelSpecInput>,
    #[serde(default, alias = "n_pix")]
    pub resolution: Option<usize>,
    #[serde(default)]
    pub view: Option<String>,
    /// Halo-centric full box width in units of `R_200c` / `meta.rvir_kpc` (`0.05..=20.0`).
    #[serde(default)]
    pub box_rvir: Option<f64>,
    #[serde(default)]
    pub width_rvir: Option<f64>,
    #[serde(default, alias = "half_width_kpc")]
    pub half_extent_kpc: Option<f64>,
    #[serde(default)]
    pub depth_fac: Option<f64>,
    #[serde(default)]
    pub dust_screen: Option<bool>,
    #[serde(default)]
    pub asinh_q: Option<f64>,
    #[serde(default)]
    pub stretch: Option<f64>,
    #[serde(default)]
    pub minimum: Option<f64>,
    #[serde(default)]
    pub demo_scale: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub right: Option<[f64; 3]>,
    #[serde(default)]
    pub up: Option<[f64; 3]>,
    #[serde(default)]
    pub los: Option<[f64; 3]>,
    /// Kernel deposition: `fast` (default), `exact_cubic` or `exact_wendland`.
    #[serde(default)]
    pub deposition: Option<String>,
    /// CLOUDY grid for ion fields (`c23-fg20` default, `c17-fg11`, or an alias).
    #[serde(default)]
    pub model: Option<String>,
}

fn is_stars_gri_name(name: &str) -> bool {
    matches!(
        name.trim().to_ascii_lowercase().replace('-', "_").as_str(),
        "stars_gri" | "stars" | "gri"
    )
}

/// `POST /api/maps/panel-grid` renders up to 6 synchronized panels in parallel via Rayon
/// sharing identical camera, halo-centric `box_rvir`/`half_extent_kpc`, and orientation.
pub async fn maps_panel_grid_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<PanelGridApiRequest>,
) -> Response {
    if req.panels.is_empty() || req.panels.len() > MAX_PANEL_GRID_PANELS {
        return *bad_request(format!(
            "panels must contain 1..={MAX_PANEL_GRID_PANELS} entries, got {}",
            req.panels.len()
        ));
    }
    let resolution = req.resolution.unwrap_or(256);
    if !(16..=MAX_MAP_PIX).contains(&resolution) {
        return *bad_request(format!(
            "resolution must be in [16, {MAX_MAP_PIX}], got {resolution}"
        ));
    }
    if let Some(b) = req.box_rvir {
        if !(b.is_finite() && (MIN_BOX_RVIR..=MAX_BOX_RVIR).contains(&b)) {
            return *bad_request(format!(
                "box_rvir must be in [{MIN_BOX_RVIR}, {MAX_BOX_RVIR}]"
            ));
        }
    }
    let width_rvir = req.width_rvir.unwrap_or(2.0);
    if !(width_rvir.is_finite() && (0.01..=20.0).contains(&width_rvir)) {
        return *bad_request("width_rvir must be in [0.01, 20]".to_string());
    }

    let loaded = match pick_snapshot(&state, req.demo_scale.as_deref()) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };
    let snap_rvir = loaded.snapshot.meta.rvir_kpc;
    let fallback_half = req
        .half_extent_kpc
        .filter(|h| h.is_finite() && *h > 0.0)
        .unwrap_or_else(|| {
            if snap_rvir.is_finite() && snap_rvir > 0.0 {
                0.5 * width_rvir * snap_rvir
            } else if req.width_rvir.is_some()
                && loaded.snapshot.meta.view_extent_kpc().is_finite()
                && loaded.snapshot.meta.view_extent_kpc() > 0.0
            {
                0.5 * width_rvir * (0.5 * loaded.snapshot.meta.view_extent_kpc()).max(1.0)
            } else {
                0.0
            }
        });
    let half = match resolve_half_extent_kpc(&loaded.snapshot, fallback_half, req.box_rvir) {
        Ok(h) => h,
        Err(msg) => return *bad_request(msg),
    };
    let depth_fac = req.depth_fac.filter(|d| d.is_finite() && *d > 0.0);
    let depth_kpc = depth_fac.map(|f| f * 2.0 * half);
    let default_slice = depth_kpc.unwrap_or(0.2 * half);
    let default_dust = req.dust_screen.unwrap_or(false);
    let default_q = req.asinh_q.unwrap_or(8.0);
    let default_stretch = req.stretch.unwrap_or(0.0);
    let default_min = req.minimum.unwrap_or(0.0);

    let mut parsed_panels = Vec::with_capacity(req.panels.len());
    for entry in req.panels {
        let (field_name, weight_opt, method_opt, dust_opt, q_opt, stretch_opt, min_opt) =
            match entry {
                PanelSpecInput::Name(name) => (name, None, None, None, None, None, None),
                PanelSpecInput::Detailed(d) => (
                    d.field,
                    d.weight,
                    d.method,
                    d.dust_screen,
                    d.asinh_q,
                    d.stretch,
                    d.minimum,
                ),
            };
        if is_stars_gri_name(&field_name) {
            parsed_panels.push(PanelKind::StarsGri {
                dust_screen: dust_opt.unwrap_or(default_dust),
                asinh_q: q_opt.unwrap_or(default_q),
                stretch: stretch_opt.unwrap_or(default_stretch),
                minimum: min_opt.unwrap_or(default_min),
            });
        } else {
            let field = match MapField::from_name(&field_name) {
                Some(f) => f,
                None => return *bad_request(format!("Unsupported panel field '{field_name}'")),
            };
            let weight_name = weight_opt.as_deref().unwrap_or("mass");
            let weight = match MapWeight::from_name(weight_name) {
                Some(w) => w,
                None => return *bad_request(format!("Unsupported map weight '{weight_name}'")),
            };
            let method = match method_opt.as_deref() {
                Some(m) => match MapMethod::from_name(m, Some(default_slice)) {
                    Some(parsed) => parsed,
                    None => return *bad_request(format!("Unsupported map method '{m}'")),
                },
                None => field.default_method(),
            };
            parsed_panels.push(PanelKind::Field {
                field,
                weight,
                method,
            });
        }
    }

    let model = match crate::routes_spectra::resolve_ionization_model(req.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    let dep_name = req.deposition.as_deref().unwrap_or("fast");
    let deposition = match Deposition::from_name(dep_name) {
        Some(d) => d,
        None => {
            return *bad_request(format!(
                "Unsupported deposition '{dep_name}' (fast, exact_cubic, exact_wendland)"
            ));
        }
    };
    let loaded = if parsed_panels
        .iter()
        .any(|p| matches!(p, PanelKind::StarsGri { .. }))
    {
        match crate::star_hsml::ensure(&state, loaded).await {
            Ok(l) => l,
            Err(resp) => return *resp,
        }
    } else {
        loaded
    };
    for p in &parsed_panels {
        if let PanelKind::Field { field: MapField::Cell(f), .. } = p {
            if let Err(e) = crate::api_helpers::need_field(&loaded.snapshot, *f) {
                return e.into_response();
            }
        }
    }
    let (view, right, up, los, box_rvir) = (req.view, req.right, req.up, req.los, req.box_rvir);
    let res = tokio::task::spawn_blocking(move || {
        let camera = resolve_camera(&loaded.snapshot, view.as_deref(), right, up, los);
        let grid_req = PanelGridRequest {
            panels: parsed_panels,
            camera,
            half_extent_kpc: half,
            box_rvir,
            depth_kpc,
            resolution,
            deposition,
            model,
        };
        render_panel_grid(&loaded.snapshot, &grid_req)
    })
    .await;

    match res {
        Ok(Ok(grid)) => crate::binary_payload::respond(&headers, grid),
        Ok(Err(msg)) => *bad_request(msg),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Panel grid task failed: {e}") })),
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

    async fn post(uri: &str, body: serde_json::Value) -> (StatusCode, axum::body::Bytes) {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-maps-test"),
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
    async fn the_scale_of_an_object_is_no_request_for_the_demo_of_that_scale() {
        let ask = |body: serde_json::Value| async move {
            let (status, bytes) = post("/api/maps/render", body).await;
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            (status, json)
        };
        let (_, cgm) = ask(serde_json::json!({ "n_pix": 16, "demo_scale": "cgm" })).await;
        let (_, icm) = ask(serde_json::json!({ "n_pix": 16, "demo_scale": "icm" })).await;
        for (demo, name) in [(cgm, "demo-cgm"), (icm, "demo-icm")] {
            assert!(demo["snapshot_name"].as_str().unwrap().starts_with(name), "{demo}");
        }
        for body in [serde_json::json!({ "n_pix": 16 }), serde_json::json!({ "n_pix": 16, "scale": "ICM" })] {
            let (status, json) = ask(body).await;
            assert_eq!((status, &json["code"]), (StatusCode::CONFLICT, &serde_json::json!("no_snapshot")));
        }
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
    async fn exact_deposition_is_selectable_and_validated() {
        let (status, bytes) = post(
            "/api/maps/render",
            serde_json::json!({
                "field": "nH", "method": "column", "n_pix": 32,
                "demo_scale": "cgm", "deposition": "exact_cubic"
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["deposition"], "exact_cubic");
        let (status, _) = post(
            "/api/maps/render",
            serde_json::json!({ "n_pix": 16, "demo_scale": "cgm", "deposition": "nope" }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);

        // FITS provenance: fast omits DEPOSIT card; exact records DEPOSIT = 'exact_cubic'.
        let (status, fast_fits) = post(
            "/api/maps/fits",
            serde_json::json!({ "field": "nH", "method": "column", "n_pix": 16, "demo_scale": "cgm" }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(!String::from_utf8_lossy(&fast_fits[..2880]).contains("DEPOSIT "));

        let (status, exact_fits) = post(
            "/api/maps/fits",
            serde_json::json!({
                "field": "nH", "method": "column", "n_pix": 16,
                "demo_scale": "cgm", "deposition": "exact_cubic"
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(String::from_utf8_lossy(&exact_fits[..2880]).contains("DEPOSIT = 'exact_cubic'"));

        // Panel grid accepts deposition and rejects unknown names.
        let (status, bytes) = post(
            "/api/maps/panel-grid",
            serde_json::json!({
                "panels": ["nH", "T"], "resolution": 16,
                "demo_scale": "cgm", "deposition": "exact_cubic"
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let grid_json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(grid_json["panels"][0]["deposition"], "exact_cubic");
        assert_eq!(grid_json["panels"][1]["deposition"], "exact_cubic");

        let (status, _) = post(
            "/api/maps/panel-grid",
            serde_json::json!({
                "panels": ["nH"], "resolution": 16,
                "demo_scale": "cgm", "deposition": "nope"
            }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);

        // Projections endpoints accept deposition and record FITS provenance.
        let (status, bytes) = post(
            "/api/projections/map",
            serde_json::json!({
                "maps": ["hi_column"], "size": 32,
                "demo_scale": "cgm", "deposition": "exact_cubic"
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let proj_json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(proj_json["deposition"], "exact_cubic");

        let (status, proj_fits) = post(
            "/api/projections/fits",
            serde_json::json!({
                "map": "hi_column", "size": 32,
                "demo_scale": "cgm", "deposition": "exact_wendland"
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(String::from_utf8_lossy(&proj_fits[..2880]).contains("DEPOSIT = 'exact_wendland'"));

        let (status, _) = post(
            "/api/projections/map",
            serde_json::json!({
                "maps": ["hi_column"], "size": 32,
                "demo_scale": "cgm", "deposition": "nope"
            }),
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

    #[tokio::test]
    async fn render_supports_box_rvir_and_rejects_out_of_bounds() {
        let (status, bytes) = post(
            "/api/maps/render",
            serde_json::json!({
                "field": "nH", "box_rvir": 1.5, "n_pix": 32, "demo_scale": "cgm"
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let rvir = json["rvir_kpc"].as_f64().unwrap();
        let half = json["half_extent_kpc"].as_f64().unwrap();
        assert!((half - 0.5 * 1.5 * rvir).abs() < 1e-6, "{half} vs {rvir}");

        let (status_lo, _) = post(
            "/api/maps/render",
            serde_json::json!({ "field": "nH", "box_rvir": 0.01, "demo_scale": "cgm" }),
        )
        .await;
        assert_eq!(status_lo, StatusCode::BAD_REQUEST);

        let (status_hi, _) = post(
            "/api/maps/render",
            serde_json::json!({ "field": "nH", "box_rvir": 25.0, "demo_scale": "cgm" }),
        )
        .await;
        assert_eq!(status_hi, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn panel_grid_renders_six_synchronized_panels() {
        let (status, bytes) = post(
            "/api/maps/panel-grid",
            serde_json::json!({
                "panels": ["nh", "temperature", "metallicity", "xray_sb", "compton_y", "stars_gri"],
                "resolution": 32,
                "box_rvir": 2.0,
                "view": "edge",
                "dust_screen": true,
                "demo_scale": "cgm"
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["width"], 32);
        assert_eq!(json["height"], 32);
        assert_eq!(json["view"], "edge");
        let rvir = json["rvir_kpc"].as_f64().unwrap();
        let half = json["half_extent_kpc"].as_f64().unwrap();
        assert!((half - rvir).abs() < 1e-6, "{half} vs {rvir}");

        let panels = json["panels"].as_array().unwrap();
        assert_eq!(panels.len(), 6);
        assert_eq!(panels[0]["kind"], "field");
        assert_eq!(panels[0]["field"], "nH");
        assert_eq!(panels[3]["kind"], "field");
        assert_eq!(panels[3]["field"], "xray_sb");
        assert_eq!(panels[4]["kind"], "field");
        assert_eq!(panels[4]["field"], "ComptonY");
        assert_eq!(panels[5]["kind"], "stellar_composite");
        assert_eq!(panels[5]["rgba8"].as_array().unwrap().len(), 32 * 32 * 4);
    }

    #[tokio::test]
    async fn panel_grid_rejects_invalid_panel_count_resolution_and_box_rvir() {
        // panels.len() > 6
        let (status, _) = post(
            "/api/maps/panel-grid",
            serde_json::json!({
                "panels": ["nh", "temperature", "metallicity", "xray_sb", "compton_y", "stars_gri", "Pth"],
                "resolution": 32,
                "demo_scale": "cgm"
            }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);

        // panels.len() == 0
        let (status, _) = post(
            "/api/maps/panel-grid",
            serde_json::json!({
                "panels": [],
                "resolution": 32,
                "demo_scale": "cgm"
            }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);

        // resolution > 512
        let (status, _) = post(
            "/api/maps/panel-grid",
            serde_json::json!({
                "panels": ["nh", "temperature"],
                "resolution": 513,
                "demo_scale": "cgm"
            }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);

        // invalid box_rvir (too small and too large)
        let (status, _) = post(
            "/api/maps/panel-grid",
            serde_json::json!({
                "panels": ["nh"],
                "resolution": 32,
                "box_rvir": 0.01,
                "demo_scale": "cgm"
            }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);

        let (status, _) = post(
            "/api/maps/panel-grid",
            serde_json::json!({
                "panels": ["nh"],
                "resolution": 32,
                "box_rvir": 21.0,
                "demo_scale": "cgm"
            }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn maps_render_and_panel_grid_fallback_to_half_box_when_rvir_zero() {
        let mut snap = cgs_core::GasSnapshot::load_preset("cgm", Some(512)).unwrap();
        snap.meta.rvir_kpc = 0.0;
        snap.meta.box_size_kpc = 240.0;
        let idx = cgs_core::raycast::SpatialIndex::build(&snap);
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-maps-rvir0-test"),
        );
        state.set_loaded_snapshot_arc(std::sync::Arc::new(crate::LoadedSnapshot {
            snapshot: snap,
            index: idx,
            source: "rvir-zero-test".to_string(),
            version: 0,
        }));
        let app = build_router(state);

        // /api/maps/render without half_extent_kpc or box_rvir should fall back to 0.5 * box_size_kpc = 120 kpc
        let req = Request::builder()
            .method("POST")
            .uri("/api/maps/render")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "field": "nH",
                    "method": "column",
                    "n_pix": 32,
                    "demo_scale": "active"
                })
                .to_string(),
            ))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let half_ext = json["half_extent_kpc"].as_f64().unwrap();
        assert!(
            (half_ext - 120.0).abs() < 1e-6,
            "expected half_extent_kpc = 120.0 (0.5 * box_size_kpc) when rvir_kpc == 0, got {half_ext}"
        );

        // /api/maps/panel-grid without half_extent_kpc or box_rvir should also resolve to 120 kpc
        let req_grid = Request::builder()
            .method("POST")
            .uri("/api/maps/panel-grid")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "panels": ["nh"],
                    "resolution": 32,
                    "demo_scale": "active"
                })
                .to_string(),
            ))
            .unwrap();
        let resp_grid = app.oneshot(req_grid).await.unwrap();
        assert_eq!(resp_grid.status(), StatusCode::OK);
        let bytes_grid = resp_grid.into_body().collect().await.unwrap().to_bytes();
        let json_grid: serde_json::Value = serde_json::from_slice(&bytes_grid).unwrap();
        let grid_half = json_grid["half_extent_kpc"].as_f64().unwrap();
        assert!(
            (grid_half - 120.0).abs() < 1e-6,
            "expected panel-grid half_extent_kpc = 120.0 when rvir_kpc == 0, got {grid_half}"
        );
    }

    async fn call(method: &str, uri: &str, body: serde_json::Value) -> (StatusCode, axum::http::HeaderMap, axum::body::Bytes) {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-maps-test"),
        );
        let resp = build_router(state)
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(uri)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(if method == "GET" { Body::empty() } else { Body::from(body.to_string()) })
                    .unwrap(),
            )
            .await
            .unwrap();
        let (status, headers) = (resp.status(), resp.headers().clone());
        (status, headers, resp.into_body().collect().await.unwrap().to_bytes())
    }

    fn map_json(b: &[u8]) -> serde_json::Value {
        serde_json::from_slice(b).unwrap()
    }

    /// Gas surface density, histo extremes, the smoothing preset and the cell set over HTTP.
    #[tokio::test]
    async fn temet_options_render_and_say_what_they_used() {
        let render = |b: serde_json::Value| async move {
            let (st, _, body) = call("POST", "/api/maps/render", b).await;
            (st, map_json(&body))
        };
        // the request of the audit: `rho` with `column` answered 400
        let (st, j) = render(serde_json::json!({ "field": "rho", "method": "column", "demo_scale": "cgm", "n_pix": 32 })).await;
        assert_eq!(st, StatusCode::OK, "{j}");
        assert_eq!((j["field"].as_str(), j["unit"].as_str()), (Some("sigma_gas"), Some("log10(Msun kpc^-2)")));
        assert_eq!((j["smoothing_preset"].as_str(), j["hsml_fac"].as_f64()), (Some("halosight"), Some(1.0)));
        assert_eq!((j["cell_set"].as_str(), j["cell_set_label"].as_str()), (Some("all"), Some("All loaded cells")));
        for (body, unit, preset) in [
            (serde_json::json!({ "field": "sigma_gas_cgs", "hsml_fac": 1.25 }), "log10(g cm^-2)", "temet"),
            (serde_json::json!({ "field": "coldens_msunkpc2", "hsml_fac": 1.5 }), "log10(Msun kpc^-2)", "custom"),
            (serde_json::json!({ "field": "T", "method": "histo_maxip", "hsml_fac": 1.25 }), "log10(K)", "none"),
            (serde_json::json!({ "field": "T", "method": "histo_minip", "cell_set": "all" }), "log10(K)", "none"),
        ] {
            let mut b = body.clone();
            b["demo_scale"] = "cgm".into();
            b["n_pix"] = 32.into();
            let (st, j) = render(b).await;
            assert_eq!(st, StatusCode::OK, "{body}: {j}");
            assert_eq!((j["unit"].as_str(), j["smoothing_preset"].as_str()), (Some(unit), Some(preset)), "{body}");
        }
        // a preset by name is the factor by name; `kernel` needs data that records one
        let by = |k: &str, v: serde_json::Value| {
            let mut b = serde_json::json!({ "field": "nH", "demo_scale": "cgm", "n_pix": 32 });
            b[k] = v;
            render(b)
        };
        let ((st, a), (_, b)) = (by("smoothing_preset", "temet".into()).await, by("hsml_fac", 1.25.into()).await);
        assert_eq!((st, a["smoothing_preset"].as_str(), &a["values"]), (StatusCode::OK, Some("temet"), &b["values"]));
        for bad in ["kernel", "gadget"] {
            assert_eq!(by("smoothing_preset", bad.into()).await.0, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
        }
        // the demo halo has no group catalogue: the two halo cell sets say so plainly
        for set in ["fof", "subhalo"] {
            let (st, j) = render(serde_json::json!({ "field": "nH", "demo_scale": "cgm", "n_pix": 32, "cell_set": set })).await;
            assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
            assert_eq!(j["code"], "cell_set_unavailable");
            assert!(j["error"].as_str().unwrap().contains("not available for this data"), "{j}");
            assert_eq!(j["detail"]["available"], serde_json::json!(["all"]));
        }
        // hosted cells never have them, and the answer comes before any download
        let (st, j) = render(serde_json::json!({ "field": "nH", "source": "hosted_cells", "object_id": "488530", "cell_set": "subhalo" })).await;
        assert_eq!((st, j["code"].as_str()), (StatusCode::UNPROCESSABLE_ENTITY, Some("cell_set_unavailable")), "{j}");
        assert!(j["error"].as_str().unwrap().contains("hosted cells"), "{j}");
        for (method, temet_rule) in [("maxip_temet", "maxip"), ("minip_temet", "minip")] {
            let body = |m: &str| serde_json::json!({ "field": "T", "method": m, "demo_scale": "cgm", "n_pix": 32 });
            let ((st, a), (_, b)) = (render(body(method)).await, render(body(temet_rule)).await);
            assert_eq!((st, a["method"].as_str(), a["smoothing_preset"].as_str()), (StatusCode::OK, Some(method), Some("halosight")));
            assert_ne!(a["values"], b["values"], "{method}");
        }
        let (st, _) = render(serde_json::json!({ "field": "nH", "demo_scale": "cgm", "cell_set": "galaxy" })).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        // /limits lists all of it, and every method and extra field it lists is accepted
        let (_, _, b) = call("GET", "/api/maps/limits", serde_json::Value::Null).await;
        let lim = map_json(&b);
        for key in ["histo_extremes", "temet_extremes", "gas_surface_density", "hsml_presets", "cell_sets"] {
            assert_eq!(lim["capabilities"][key], true, "{key}");
        }
        assert_eq!(lim["ranges"]["hsml_fac"]["presets"], serde_json::json!([{ "id": "halosight", "hsml_fac": 1.0 }, { "id": "temet", "hsml_fac": 1.25 }]));
        let sets: Vec<(&str, bool)> = lim["cell_sets"].as_array().unwrap().iter().map(|c| (c["id"].as_str().unwrap(), c["available"].as_bool().unwrap())).collect();
        assert_eq!(sets, [("all", true), ("fof", false), ("subhalo", false)]);
        for m in lim["methods"].as_array().unwrap() {
            assert!(cgs_core::maps::MapMethod::from_name(m.as_str().unwrap(), Some(1.0)).is_some(), "{m}");
        }
        for f in lim["extra_fields"].as_array().unwrap() {
            assert!(super::MapField::from_name(f.as_str().unwrap()).is_some(), "{f}");
        }
        // FITS header says which preset, cell set and simulation code; a container format names no code
        assert_eq!(super::simcode_of(cgs_core::snapshot::SimFormat::GizmoFire), "GIZMO/FIRE");
        assert_eq!(super::simcode_of(cgs_core::snapshot::SimFormat::CgsBinary), "");
        assert!(super::fits_cards_for(&serde_json::json!({ "simcode": "GIZMO/FIRE" })).contains(&("SIMCODE".to_string(), "GIZMO/FIRE".to_string())));
        assert!(!super::fits_cards_for(&serde_json::json!({ "simcode": "" })).iter().any(|(k, _)| k == "SIMCODE"));
        let s = serde_json::json!({ "smoothing_preset": "temet", "cell_set": "all" });
        let cards = super::fits_cards_for(&s);
        assert!(cards.contains(&("SMOOTHPR".to_string(), "temet".to_string())) && cards.contains(&("CELLSET".to_string(), "all".to_string())));
    }

    /// Particle data with a kernel record: its own kernel by default, temet's 2.5 cell radii on request.
    #[test]
    fn smoothing_presets_on_particle_data_keep_their_meaning() {
        use super::{resolve_smoothing, smoothing_preset, MapMethod, SupportRule};
        let of = |preset, fac, recorded| {
            let (rule, fac, kernel) = resolve_smoothing(preset, fac, recorded).unwrap();
            (rule, fac, smoothing_preset(MapMethod::Column, fac, kernel))
        };
        assert_eq!(of(None, None, true), (SupportRule::Auto, 1.0, "kernel"));
        assert_eq!(of(Some("kernel"), None, true), (SupportRule::Auto, 1.0, "kernel"));
        assert_eq!(of(None, Some(1.25), true), (SupportRule::Auto, 1.25, "custom"));
        assert_eq!(of(Some("temet"), None, true), (SupportRule::Cell, 1.25, "temet"));
        assert_eq!(of(Some("temet"), Some(1.25), true), (SupportRule::Cell, 1.25, "temet"));
        assert_eq!(of(Some("halosight"), None, true), (SupportRule::Cell, 1.0, "halosight"));
        assert_eq!(of(None, None, false), (SupportRule::Auto, 1.0, "halosight"));
        assert_eq!(of(None, Some(1.25), false).2, "temet");
    }

    /// A snapshot opened with a group catalogue: the halo sets map exactly their cells, name the halo, and
    /// are dropped when another snapshot is loaded.
    #[tokio::test]
    async fn halo_cell_sets_map_the_cells_of_the_catalogue() {
        let snap = cgs_core::GasSnapshot::load_preset("cgm", Some(4000)).unwrap();
        let n = snap.len();
        let mass = |a: usize, b: usize| snap.mass_msun[a..b].iter().map(|m| *m as f64).sum::<f64>();
        let want = [("all", mass(0, n)), ("fof", mass(100, 2100)), ("subhalo", mass(100, 900))];
        let state = AppState::new("nonexistent-ui-dir", crate::test_temp::unique_test_dir("cgs-maps-cellset"));
        let load = |snap: &cgs_core::GasSnapshot| {
            let index = cgs_core::raycast::SpatialIndex::build(snap);
            state.set_loaded_snapshot_arc(std::sync::Arc::new(crate::LoadedSnapshot { snapshot: snap.clone(), index, source: "t".into(), version: 0 }))
        };
        let version = load(&snap);
        let halo = |n_cells: usize| super::HaloCells {
            group_id: 7,
            subhalo_id: 42,
            n_cells,
            fof: super::CellRange { range: [100, 2100], complete: true },
            subhalo: super::CellRange { range: [100, 900], complete: false },
        };
        state.set_halo_cells(Some(halo(n)));
        let app = build_router(state.clone());
        let send = |method: &'static str, uri: &'static str, body: serde_json::Value| {
            let app = app.clone();
            async move {
                let req = Request::builder().method(method).uri(uri).header(header::CONTENT_TYPE, "application/json");
                let resp = app.oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap();
                let (st, h) = (resp.status(), resp.headers().clone());
                (st, h, resp.into_body().collect().await.unwrap().to_bytes())
            }
        };
        let body = |set: &str| serde_json::json!({ "field": "sigma_gas", "method": "histo", "n_pix": 64, "half_extent_kpc": 2000.0, "cell_set": set });
        let labels = ["All loaded cells", "FoF halo 7", "Subhalo 42, partly loaded"];
        for ((set, m), label) in want.iter().zip(labels) {
            let (st, _, b) = send("POST", "/api/maps/render", body(set)).await;
            let j = map_json(&b);
            assert_eq!(st, StatusCode::OK, "{j}");
            assert_eq!((j["cell_set"].as_str(), j["cell_set_label"].as_str()), (Some(*set), Some(label)));
            let pix2 = j["pixel_scale_kpc"].as_f64().unwrap().powi(2);
            let got: f64 = j["values"].as_array().unwrap().iter().filter_map(|v| v.as_f64()).map(|v| 10f64.powf(v) * pix2).sum();
            assert!((got / m - 1.0).abs() < 1e-5, "{set}: map holds {got} Msun, its cells {m}");
        }
        // exports say which cells they hold
        let mut b = body("fof");
        b["format"] = "fits".into();
        let (st, h, fits) = send("POST", "/api/maps/export", b).await;
        assert_eq!(st, StatusCode::OK);
        assert!(h["x-cgs-map-settings"].to_str().unwrap().contains("FoF halo 7"));
        let text = String::from_utf8_lossy(&fits[..2880 * 2]).to_string();
        assert!(text.contains("CELLSET = 'fof") && text.contains("FoF halo 7"), "{text}");
        let sets = |b: &[u8]| {
            let l = map_json(b);
            l["cell_sets"].as_array().unwrap().iter().map(|c| (c["available"].as_bool().unwrap(), c["count"].as_u64().unwrap())).collect::<Vec<_>>()
        };
        let (_, _, b) = send("GET", "/api/maps/limits", serde_json::Value::Null).await;
        assert_eq!(sets(&b), [(true, n as u64), (true, 2000), (true, 800)]);
        // recentring keeps the cells and their order, so the sets stay
        let (st, _, b) = send("POST", "/api/simulation/recenter", serde_json::json!({})).await;
        assert_eq!(st, StatusCode::OK, "{}", String::from_utf8_lossy(&b));
        assert_ne!(state.loaded.read().unwrap().as_ref().unwrap().version, version);
        assert_eq!(send("POST", "/api/maps/render", body("subhalo")).await.0, StatusCode::OK);
        // another snapshot of the same size must not inherit them
        load(&snap);
        assert_eq!(send("POST", "/api/maps/render", body("subhalo")).await.0, StatusCode::UNPROCESSABLE_ENTITY);
        let (_, _, b) = send("GET", "/api/maps/limits", serde_json::Value::Null).await;
        assert_eq!(sets(&b)[1..], [(false, 0), (false, 0)]);
        // nor may ranges counted over another number of cells be used
        state.set_halo_cells(Some(halo(n + 1)));
        assert_eq!(send("POST", "/api/maps/render", body("subhalo")).await.0, StatusCode::UNPROCESSABLE_ENTITY);
        state.set_halo_cells(Some(halo(n)));
        assert_eq!(send("POST", "/api/maps/render", body("subhalo")).await.0, StatusCode::OK);
    }

    #[tokio::test]
    async fn limits_advertise_every_capability() {
        let (status, _, b) = call("GET", "/api/maps/limits", serde_json::Value::Null).await;
        assert_eq!(status, StatusCode::OK);
        let j = map_json(&b);
        for key in [
            "rectangular_pixels", "hsml_fac", "smooth_fwhm", "weight_field", "inclination_azimuth",
            "center_shift", "fov_units", "depth", "voronoi_slice", "sky_projections", "export",
        ] {
            assert_eq!(j["capabilities"][key], true, "{key}");
        }
        let has = |k: &str, v: &str| j[k].as_array().unwrap().iter().any(|x| x == v);
        for m in ["column", "weighted", "slice", "maxip", "minip", "histo", "voronoi_slice"] {
            assert!(has("methods", m), "{m}");
        }
        for pr in ["ortho", "equirectangular", "mollweide", "azimuthal"] {
            assert!(has("projections", pr));
        }
        for f in ["fits", "png", "npy"] {
            assert!(has("export_formats", f));
        }
        assert!(has("fov_units", "arcsec"));
        assert_eq!(j["min_pix"], 16);
    }

    #[tokio::test]
    async fn rectangular_pixels_and_field_of_view_units() {
        let r = |extra: serde_json::Value| {
            let mut b = serde_json::json!({ "field": "nH", "demo_scale": "cgm" });
            b.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            b
        };
        let (status, _, b) = call("POST", "/api/maps/render", r(serde_json::json!({ "n_pix_x": 48, "n_pix_y": 24, "fov_width": 100.0, "fov_unit": "kpc" }))).await;
        assert_eq!(status, StatusCode::OK);
        let j = map_json(&b);
        assert_eq!((j["width"].as_u64(), j["height"].as_u64()), (Some(48), Some(24)));
        assert_eq!(j["values"].as_array().unwrap().len(), 48 * 24);
        assert_eq!(j["half_extent_kpc"], 50.0);
        assert_eq!(j["half_extent_y_kpc"], 25.0);
        // pc, and rvir against the snapshot virial radius
        let (_, _, b) = call("POST", "/api/maps/render", r(serde_json::json!({ "n_pix": 16, "fov_width": 100000.0, "fov_unit": "pc" }))).await;
        assert_eq!(map_json(&b)["half_extent_kpc"], 50.0);
        let (_, _, b) = call("POST", "/api/maps/render", r(serde_json::json!({ "n_pix": 16, "fov_width": 2.0, "fov_unit": "rvir" }))).await;
        let j = map_json(&b);
        assert!((j["half_extent_kpc"].as_f64().unwrap() - j["rvir_kpc"].as_f64().unwrap()).abs() < 1e-9);
        // guards
        for (extra, want) in [
            (serde_json::json!({ "n_pix_x": 32 }), StatusCode::UNPROCESSABLE_ENTITY),
            (serde_json::json!({ "n_pix_x": 15, "n_pix_y": 32 }), StatusCode::UNPROCESSABLE_ENTITY),
            (serde_json::json!({ "n_pix_x": 32, "n_pix_y": 0 }), StatusCode::UNPROCESSABLE_ENTITY),
            (serde_json::json!({ "n_pix_x": 32, "n_pix_y": 99999 }), StatusCode::PAYLOAD_TOO_LARGE),
            (serde_json::json!({ "n_pix": 16, "fov_width": -1.0 }), StatusCode::UNPROCESSABLE_ENTITY),
            (serde_json::json!({ "n_pix": 16, "fov_width": 5.0, "fov_unit": "furlong" }), StatusCode::UNPROCESSABLE_ENTITY),
            (serde_json::json!({ "n_pix": 16, "fov_width": 5.0, "fov_unit": "arcsec" }), StatusCode::UNPROCESSABLE_ENTITY),
            (serde_json::json!({ "n_pix": 16, "depth_kpc": -3.0 }), StatusCode::UNPROCESSABLE_ENTITY),
            (serde_json::json!({ "n_pix": 16, "center_shift_kpc": [1.0] }), StatusCode::UNPROCESSABLE_ENTITY),
            (serde_json::json!({ "n_pix": 16, "projection": "cube" }), StatusCode::BAD_REQUEST),
            (serde_json::json!({ "n_pix": 16, "projection": "mollweide", "method": "maxip", "field": "T" }), StatusCode::BAD_REQUEST),
        ] {
            let (status, _, b) = call("POST", "/api/maps/render", r(extra.clone())).await;
            assert_eq!(status, want, "{extra}: {}", String::from_utf8_lossy(&b));
        }
    }

    #[tokio::test]
    async fn view_depth_shift_voronoi_and_sky_options_run() {
        let r = |extra: serde_json::Value| {
            let mut b = serde_json::json!({ "n_pix": 32, "demo_scale": "cgm" });
            b.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            b
        };
        let (_, _, base) = call("POST", "/api/maps/render", r(serde_json::json!({ "field": "nH" }))).await;
        let (status, _, tilted) = call("POST", "/api/maps/render", r(serde_json::json!({ "field": "nH", "view": "face", "inclination_deg": 60.0, "azimuth_deg": 30.0, "center_shift_kpc": [5.0, -5.0, 0.0], "depth_kpc": 40.0 }))).await;
        assert_eq!(status, StatusCode::OK);
        assert_ne!(map_json(&base)["values"], map_json(&tilted)["values"]);
        let (status, _, b) = call("POST", "/api/maps/render", r(serde_json::json!({ "field": "T", "method": "voronoi_slice" }))).await;
        assert_eq!(status, StatusCode::OK);
        let j = map_json(&b);
        assert_eq!(j["method"], "voronoi_slice");
        assert!(j["values"].as_array().unwrap().iter().any(|v| v.is_number()));
        for (proj, w, h) in [("equirectangular", 64, 32), ("mollweide", 64, 32), ("azimuthal", 64, 64)] {
            let (status, _, b) = call("POST", "/api/maps/render", r(serde_json::json!({ "field": "nH", "projection": proj, "n_pix": 64 }))).await;
            assert_eq!(status, StatusCode::OK, "{proj}");
            let j = map_json(&b);
            assert_eq!((j["width"].as_u64(), j["height"].as_u64()), (Some(w), Some(h)), "{proj}");
            assert_eq!(j["projection"], proj);
            assert!(j["values"].as_array().unwrap().iter().any(|v| v.is_number()), "{proj} empty");
        }
    }

    #[tokio::test]
    async fn export_gives_fits_png_and_npy_at_the_requested_size() {
        let body = |extra: serde_json::Value| {
            let mut b = serde_json::json!({ "field": "nH", "demo_scale": "cgm", "n_pix_x": 48, "n_pix_y": 24, "hsml_fac": 1.5, "inclination_deg": 20.0 });
            b.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            b
        };
        let (status, h, fits) = call("POST", "/api/maps/export", body(serde_json::json!({ "format": "fits" }))).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(h[header::CONTENT_TYPE], "application/fits");
        let head = String::from_utf8_lossy(&fits[..2880 * 2]).to_string();
        assert!(head.contains("NAXIS1  =                   48") && head.contains("NAXIS2  =                   24"));
        for card in ["PROJ    = 'ortho", "NPIXX   = '48", "NPIXY   = '24", "HSMLFAC = '1.5", "INCL    = '20", "FIELD   = 'nH"] {
            assert!(head.contains(card), "missing {card}");
        }
        assert!(h.get("x-cgs-map-settings").is_some());

        let (status, h, npy) = call("POST", "/api/maps/export", body(serde_json::json!({ "format": "npy" }))).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(&npy[..6], b"\x93NUMPY");
        let hl = u16::from_le_bytes([npy[8], npy[9]]) as usize;
        assert!(std::str::from_utf8(&npy[10..10 + hl]).unwrap().contains("(24, 48)"));
        assert_eq!(npy.len(), 10 + hl + 4 * 48 * 24);
        let settings: serde_json::Value = serde_json::from_str(h["x-cgs-map-settings"].to_str().unwrap()).unwrap();
        assert_eq!(settings["n_pix_x"], 48);

        let (status, h, png) = call("POST", "/api/maps/export", body(serde_json::json!({ "format": "png", "raster_width": 96, "raster_height": 64, "colormap": "viridis" }))).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(h[header::CONTENT_TYPE], "image/png");
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
        assert_eq!(u32::from_be_bytes(png[16..20].try_into().unwrap()), 96);
        assert_eq!(u32::from_be_bytes(png[20..24].try_into().unwrap()), 64);
        assert!(png.windows(12).any(|w| w == b"cgs-settings"));
        // default format is png at the data size
        let (_, _, png) = call("POST", "/api/maps/export", body(serde_json::json!({}))).await;
        assert_eq!(u32::from_be_bytes(png[16..20].try_into().unwrap()), 48);

        for (extra, want) in [
            (serde_json::json!({ "format": "tiff" }), StatusCode::BAD_REQUEST),
            (serde_json::json!({ "raster_width": 8, "raster_height": 64 }), StatusCode::UNPROCESSABLE_ENTITY),
            (serde_json::json!({ "raster_width": 99999, "raster_height": 64 }), StatusCode::PAYLOAD_TOO_LARGE),
            (serde_json::json!({ "vmin": 5.0, "vmax": 1.0 }), StatusCode::UNPROCESSABLE_ENTITY),
            (serde_json::json!({ "resample": "lanczos" }), StatusCode::BAD_REQUEST),
        ] {
            let (status, _, b) = call("POST", "/api/maps/export", body(extra.clone())).await;
            assert_eq!(status, want, "{extra}: {}", String::from_utf8_lossy(&b));
        }
    }
}

#[cfg(test)]
mod reservation_tests {
    use super::*;
    static C: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

    #[test]
    fn concurrent_reservations_respect_budget_and_release() {
        let a = reserve_bytes(&C, 90, 100).expect("first fits");
        assert!(reserve_bytes(&C, 20, 100).is_none(), "second must wait");
        assert!(reserve_bytes(&C, 10, 100).is_some());
        drop(a);
        assert!(reserve_bytes(&C, 100, 100).is_some());
    }

    #[test]
    fn exact_budget_body_uses_unrounded_calibrated_api_values() {
        let evals = 987_654_321_012u64;
        // Deliberately pass mismatched .1-rounded strings to verify we read exact_2d_time_budget_s()
        // and estimate_exact_2d_seconds(evals) directly instead of parsing the sentence.
        let msg = format!(
            "Exact 2D deposition work budget exceeded: {evals} pixel-cell evaluations \
             (estimated 999.9 s on 1 threads, limit 999.9 s; set CGS_MAP_EXACT_BUDGET to change)."
        );
        let body = exact_budget_body(&msg, 256, 128).expect("valid budget message");
        assert_eq!(body["code"], "exact_budget_exceeded");
        assert_eq!(body["detail"]["pixel_cell_evals"], evals);
        assert_eq!(body["detail"]["budget_s"], cgs_core::sph_deposit::exact_2d_time_budget_s());
        assert_eq!(body["detail"]["estimated_s"], cgs_core::sph_deposit::estimate_exact_2d_seconds(evals));
        assert_eq!(body["detail"]["budget"], cgs_core::sph_deposit::exact_2d_eval_budget());
        assert_eq!(body["detail"]["n_pix_x"], 256);
        assert_eq!(body["detail"]["n_pix_y"], 128);
        assert_eq!(body["detail"]["suggestion"], "fast");
        // the temet rule rewords the core message (`maps.rs`), because `fast` has no effect on it
        let core = cgs_core::sph_deposit::check_exact_2d_time_budget(u64::MAX).unwrap_err();
        assert!(core.contains("deposition='fast'"), "{core}");
        let temet = core.replace("deposition='fast'", "method maxip or minip");
        assert_eq!(exact_budget_body(&temet, 256, 128).unwrap()["detail"]["suggestion"], "maxip_or_minip");
    }
}
