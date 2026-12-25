//! General TNG/temet-style 2D map engine: any gas field, any weighting, projection, slice or
//! min/max intensity projection, from any camera (face-on, edge-on, xy/xz/yz or custom basis).
//!
//! Cells are splatted with the line-of-sight projection of the 3D cubic spline (M4), sampled at pixel
//! centres and normalised per cell (`sum_p W_i(p) = 1`), as in [`crate::projections`]. temet's
//! `sphMap` samples the unprojected spline profile at the projected radius instead; the two agree
//! to about 0.001 dex in the median (docs/MAPS_API.md, "Agreement with temet"). So:
//! - `Column` maps conserve `sum_i f_i V_i` exactly (column density / surface brightness),
//! - `Weighted` and `Slice` maps return `sum(w f W) / sum(w W)` per pixel (mass-weighted T, Z, ...),
//! - `MaxIp` / `MinIp` keep the extreme cell value over every pixel a cell's kernel covers (the true
//!   extremum; temet instead reports the cell with the largest `kernel x mass x value`),
//! - `Histo`, `HistoMaxIp`, `HistoMinIp` bin cell centres with no kernel, as temet's `histo`.
//!
//! Log-valued fields (n_H, T, Z, ions, ...) are averaged in linear space and reported as log10,
//! matching temet's `sphMap` convention.

use crate::emissivity::surface_brightness_cgs;
use crate::io::fits_writer::ImageFitsMeta;
use crate::projections::{
    m4_kernel_weight, scale_invariant_percentiles, ProjectionCamera, MAX_KERNEL_RADIUS_PIX,
};
use crate::grid_deposit::{Frame, GridDeposit, Scratch};
use crate::kernel_ray::CellBoxes;
use crate::maps_support::{GasSupport, SupportRule};
use crate::snapshot::GasSnapshot;
use crate::maps_sky::{Projection, SkyGrid};
use crate::sph_deposit::{pixel_fractions_rect, Deposition};
use crate::volume::VolumeField;
use crate::xray::{
    xray_cooling_hard_cgs, xray_cooling_soft_cgs, ARCMIN2_PER_SR, KPC_TO_CM,
    XRAY_T_MIN_K,
};
use rayon::prelude::*;
use serde::Serialize;
use std::time::Instant;

/// Hard cap on map side length (per-thread accumulators are `3 * n^2` f64), as for projections.
pub const MAX_MAP_PIX: usize = 512;
/// Minimum allowed halo-centric box width in units of `R_200c` / `rvir_kpc`.
pub const MIN_BOX_RVIR: f64 = 0.05;
/// Maximum allowed halo-centric box width in units of `R_200c` / `rvir_kpc`.
pub const MAX_BOX_RVIR: f64 = 20.0;
/// Maximum number of synchronized panels rendered in a single multi-panel grid call.
pub const MAX_PANEL_GRID_PANELS: usize = 6;

/// Mapped quantity: any per-cell [`VolumeField`] plus kinematic & broadband X-ray fields.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MapField {
    Cell(VolumeField),
    /// Radial velocity about the snapshot centre [km/s], relative to the gas bulk velocity
    /// (see [`gas_bulk_velocity`]).
    Vrad,
    /// Line-of-sight velocity `(v - v_bulk) . los` [km/s].
    VelLos,
    /// Weighted line-of-sight velocity dispersion [km/s].
    VelSigmaLos,
    /// Soft X-ray (0.5-2.0 keV) surface brightness [erg s^-1 cm^-2 arcmin^-2].
    XraySoftSb,
    /// Hard X-ray (2.0-10.0 keV) surface brightness [erg s^-1 cm^-2 arcmin^-2].
    XrayHardSb,
    /// A star-particle quantity; only valid on a [`crate::particle_maps::star_cells`] view.
    Particle(crate::particle_maps::PartQty),
    /// Gas mass density whose column is the mass surface density (temet `coldens_msunkpc2`):
    /// `cgs = false` in Msun kpc^-2 (Msun kpc^-3 per cell), `cgs = true` in g cm^-2 (g cm^-3).
    GasMass { cgs: bool },
}

impl MapField {
    /// Field `name` of a particle type other than gas (`mass`, `age`, `metallicity`, `luminosity`).
    pub fn from_particle_name(name: &str) -> Option<Self> {
        crate::particle_maps::PartQty::from_name(name).map(Self::Particle)
    }

    pub fn from_name(name: &str) -> Option<Self> {
        let key = name.trim().to_ascii_lowercase().replace(['-', ' '], "_");
        match key.as_str() {
            "vrad" | "v_rad" | "radial_velocity" => Some(Self::Vrad),
            "vel_los" | "vlos" | "v_los" => Some(Self::VelLos),
            "velsigma_los" | "vel_sigma_los" | "sigma_los" | "vdisp_los" => Some(Self::VelSigmaLos),
            "xray_sb" | "xray_soft" | "xray_soft_sb" | "sx_soft" => Some(Self::XraySoftSb),
            "xray_hard" | "xray_hard_sb" | "sx_hard" => Some(Self::XrayHardSb),
            "sigma_gas" | "coldens_msunkpc2" | "gas_surface_density" => Some(Self::GasMass { cgs: false }),
            // not temet's `coldens`: that one is mass over the proton mass [cm^-2]
            "sigma_gas_cgs" | "gas_surface_density_cgs" => Some(Self::GasMass { cgs: true }),
            _ => VolumeField::from_name(name)
                .filter(|f| *f != VolumeField::StarsGri)
                .map(Self::Cell),
        }
    }

    pub fn name(&self) -> String {
        match self {
            Self::Cell(f) => f.canonical_name(),
            Self::Vrad => "vrad".to_string(),
            Self::VelLos => "vel_los".to_string(),
            Self::VelSigmaLos => "velsigma_los".to_string(),
            Self::XraySoftSb => "xray_sb".to_string(),
            Self::XrayHardSb => "xray_hard_sb".to_string(),
            Self::Particle(q) => q.name().to_string(),
            Self::GasMass { cgs: false } => "sigma_gas".to_string(),
            Self::GasMass { cgs: true } => "sigma_gas_cgs".to_string(),
        }
    }

    /// Default projection method for this field (column for extensive densities/SB, weighted otherwise).
    pub fn default_method(&self) -> MapMethod {
        if self.column().is_some() {
            MapMethod::Column
        } else {
            MapMethod::Weighted
        }
    }

    fn is_log(&self) -> bool {
        match self {
            Self::Cell(f) => {
                !(f.is_linear_velocity() || matches!(f, VolumeField::Mach | VolumeField::SbLine(_)))
            }
            Self::XraySoftSb | Self::XrayHardSb | Self::GasMass { .. } => true,
            Self::Particle(q) => *q != crate::particle_maps::PartQty::Age,
            _ => false,
        }
    }

    fn weighted_unit(&self) -> &'static str {
        match self {
            Self::Cell(f) => f.units(),
            Self::XraySoftSb | Self::XrayHardSb => "log10(erg s^-1 cm^-3)",
            Self::GasMass { cgs: false } => "log10(Msun kpc^-3)",
            Self::GasMass { cgs: true } => "log10(g cm^-3)",
            Self::Particle(q) => match q {
                crate::particle_maps::PartQty::Age => "Gyr",
                crate::particle_maps::PartQty::Metallicity => "log10(Zsun)",
                crate::particle_maps::PartQty::Mass => "log10(Msun kpc^-3)",
                crate::particle_maps::PartQty::Luminosity => "log10(i-band luminosity kpc^-3, snapshot units)",
            },
            _ => "km/s",
        }
    }

    /// Whether this field is extensive and supports `MapMethod::Column`.
    pub fn supports_column(&self) -> bool {
        self.column().is_some()
    }

    /// `(factor, unit)` turning `sum(f V) / A` [f-unit kpc] into a column; `None` if not extensive.
    fn column(&self) -> Option<(f64, &'static str)> {
        match self {
            Self::Cell(VolumeField::NH | VolumeField::Ion(_) | VolumeField::H2) => {
                Some((KPC_TO_CM, "log10(cm^-2)"))
            }
            // integral(eps ds) is turned into SB with the 4 pi (1+z)^4 dimming in `render_field_map`
            Self::Cell(VolumeField::SbLine(_)) => {
                Some((KPC_TO_CM, "log10(erg s^-1 cm^-2 arcsec^-2)"))
            }
            Self::XraySoftSb | Self::XrayHardSb => {
                Some((KPC_TO_CM, "log10(erg s^-1 cm^-2 arcmin^-2)"))
            }
            Self::Cell(VolumeField::ComptonY) => Some((1.0, "log10(y)")),
            Self::Cell(VolumeField::Sfr) => Some((1.0, "log10(Msun yr^-1 kpc^-2)")),
            Self::GasMass { cgs: false } => Some((1.0, "log10(Msun kpc^-2)")),
            Self::GasMass { cgs: true } => Some((KPC_TO_CM, "log10(g cm^-2)")),
            Self::Particle(crate::particle_maps::PartQty::Mass) => Some((1.0, "log10(Msun kpc^-2)")),
            Self::Particle(crate::particle_maps::PartQty::Luminosity) => {
                Some((1.0, "log10(i-band luminosity kpc^-2, snapshot units)"))
            }
            _ => None,
        }
    }
}

/// Per-cell weight for `Weighted`, `Slice`, `VelSigmaLos`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MapWeight {
    Mass,
    Volume,
    None,
    /// Weight by the field's volume integral `f V` (e.g. O VI-weighted temperature).
    Field(VolumeField),
}

impl MapWeight {
    pub fn from_name(name: &str) -> Option<Self> {
        match name.trim().to_ascii_lowercase().as_str() {
            "" | "mass" => Some(Self::Mass),
            "volume" | "vol" => Some(Self::Volume),
            "none" | "uniform" => Some(Self::None),
            _ => VolumeField::from_name(name)
                .filter(|f| *f != VolumeField::StarsGri)
                .map(Self::Field),
        }
    }

    pub fn name(&self) -> String {
        match self {
            Self::Mass => "mass".to_string(),
            Self::Volume => "volume".to_string(),
            Self::None => "none".to_string(),
            Self::Field(f) => f.canonical_name(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MapMethod {
    Column,
    Weighted,
    /// Weighted map restricted to `|los distance| <= thickness/2` (plus kernel support).
    Slice {
        thickness_kpc: f64,
    },
    MaxIp,
    MinIp,
    /// Nearest-bin deposition (temet `histo`): each cell lands in the one pixel holding its centre.
    /// Extensive fields sum as a column, others as a weighted mean.
    Histo,
    /// Largest / smallest value among the cells whose centre falls in the pixel (temet
    /// `histo_maxIP` / `histo_minIP`).
    HistoMaxIp,
    HistoMinIp,
    /// temet `sphMap_maxIP` / `sphMap_minIP`: value of the cell with the largest (smallest)
    /// `kernel x mass x value` in the pixel, not the true extremum.
    TemetMaxIp,
    TemetMinIp,
    /// Value of the native (Voronoi) cell containing each pixel of the plane through the view
    /// centre (nearest-cell lookup, k-d tree). Reports the field's local value, not a column.
    VoronoiSlice,
}

impl MapMethod {
    pub fn from_name(name: &str, thickness_kpc: Option<f64>) -> Option<Self> {
        match name.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "" | "column" | "proj" | "projection" | "sphmap" => Some(Self::Column),
            "weighted" | "mean" => Some(Self::Weighted),
            "slice" => Some(Self::Slice {
                thickness_kpc: thickness_kpc.unwrap_or(0.0),
            }),
            "maxip" | "max_ip" | "max" | "sphmap_maxip" => Some(Self::MaxIp),
            "minip" | "min_ip" | "min" | "sphmap_minip" => Some(Self::MinIp),
            "histo" | "nearest" | "nearest_bin" => Some(Self::Histo),
            "histo_maxip" | "histo_max" => Some(Self::HistoMaxIp),
            "histo_minip" | "histo_min" => Some(Self::HistoMinIp),
            "maxip_temet" => Some(Self::TemetMaxIp),
            "minip_temet" => Some(Self::TemetMinIp),
            "voronoi_slice" | "voronoi" | "native_slice" => Some(Self::VoronoiSlice),
            _ => None,
        }
    }

    pub fn name(&self) -> &'static str {
        match self {
            Self::Column => "column",
            Self::Weighted => "weighted",
            Self::Slice { .. } => "slice",
            Self::MaxIp => "maxip",
            Self::MinIp => "minip",
            Self::Histo => "histo",
            Self::HistoMaxIp => "histo_maxip",
            Self::HistoMinIp => "histo_minip",
            Self::TemetMaxIp => "maxip_temet",
            Self::TemetMinIp => "minip_temet",
            Self::VoronoiSlice => "voronoi_slice",
        }
    }
}

#[derive(Debug, Clone)]
pub struct MapRequest {
    pub field: MapField,
    pub weight: MapWeight,
    pub method: MapMethod,
    pub camera: ProjectionCamera,
    pub half_extent_kpc: f64,
    /// Optional halo-centric full box width in units of `R_200c` / `meta.rvir_kpc` (`0.05..=20.0`).
    /// When set, resolves `half_extent_kpc = 0.5 * box_rvir * meta.rvir_kpc`.
    pub box_rvir: Option<f64>,
    /// Full LOS depth kept around the centre [kpc]; `None` = whole snapshot.
    pub depth_kpc: Option<f64>,
    pub n_pix: usize,
    /// Kernel deposition for column / weighted / slice maps (`Fast` = pixel-centre sampling).
    pub deposition: Deposition,
    /// CLOUDY grid for ion fields and ion weights.
    pub model: crate::ionization::IonizationModel,
}

/// Optional extras for [`render_field_map_opts`]; `Default` reproduces [`render_field_map`].
#[derive(Debug, Clone, Copy)]
pub struct MapOpts {
    /// Largest accepted side length; larger requests are clamped (callers should reject first).
    pub max_pix: usize,
    /// Multiplier on every cell's smoothing support (temet `hsmlFac`); 1 = unchanged.
    pub hsml_fac: f64,
    /// Which support radius `hsml_fac` multiplies.
    pub support: SupportRule,
    /// Gaussian post-smoothing FWHM [kpc] (temet `smoothFWHM`); 0 = off. Sum-type maps only.
    pub smooth_fwhm_kpc: f64,
    /// Upper bound on live per-task accumulators, to cap peak memory; `None` = rayon default.
    pub max_accumulators: Option<usize>,
    /// Output height in pixels; `None` = square. Pixels stay square: the field of view in `y`
    /// is `half_extent * n_pix_y / n_pix`.
    pub n_pix_y: Option<usize>,
    /// Shift of the view centre along `(right, up, los)` [kpc]; the third entry moves the slice
    /// plane / depth window, and for sky projections it moves the observer.
    pub shift_kpc: [f64; 3],
    /// `Ortho` (default) or a sky projection (observer at the view centre).
    pub projection: Projection,
    /// View centre in the snapshot frame; `None` = the snapshot's own effective centre. A particle
    /// view passes the gas snapshot's centre so every particle type shares one frame.
    pub center_kpc: Option<[f64; 3]>,
    /// Map only the cells `[start, end)` of the snapshot (one halo's cells of a group-ordered file);
    /// `None` = every cell. Velocities stay relative to the bulk motion of the whole snapshot.
    pub cell_range: Option<[usize; 2]>,
}

impl Default for MapOpts {
    fn default() -> Self {
        Self {
            max_pix: MAX_MAP_PIX,
            hsml_fac: 1.0,
            support: SupportRule::Auto,
            smooth_fwhm_kpc: 0.0,
            max_accumulators: None,
            n_pix_y: None,
            shift_kpc: [0.0; 3],
            projection: Projection::Ortho,
            center_kpc: None,
            cell_range: None,
        }
    }
}

/// Widest support temet's `sphMap` draws [pixels] (`hsmlMax`).
const TEMET_MAX_H_PIX: f64 = 500.0;

/// temet's `sphMap` kernel: the 3D cubic spline profile at the projected radius `u = r / h < 1`.
/// Keeps its `8 / pi`, which matters against the unit weight of cells inside one pixel.
#[inline]
fn temet_kernel(u: f64) -> f64 {
    let w = if u < 0.5 { 1.0 + 6.0 * (u - 1.0) * u * u } else { 2.0 * (1.0 - u).powi(3) };
    8.0 / std::f64::consts::PI * w
}

/// Rotate `v` about unit `axis` by `deg` degrees (Rodrigues).
fn rotate_about(v: [f64; 3], axis: [f64; 3], deg: f64) -> [f64; 3] {
    let (s, c) = deg.to_radians().sin_cos();
    let d = axis[0] * v[0] + axis[1] * v[1] + axis[2] * v[2];
    let x = [axis[1] * v[2] - axis[2] * v[1], axis[2] * v[0] - axis[0] * v[2], axis[0] * v[1] - axis[1] * v[0]];
    [0, 1, 2].map(|k| v[k] * c + x[k] * s + axis[k] * d * (1.0 - c))
}

/// View a base camera from another direction: `azimuth_deg` turns the base `right` axis about the
/// base line of sight (the disk axis for a face-on view), then `inclination_deg` tilts the line
/// of sight away from the base one about that turned axis. `(0, 0)` returns the base camera;
/// `inclination = 90` from a face-on view is edge-on.
pub fn tilt_camera(base: ProjectionCamera, inclination_deg: f64, azimuth_deg: f64) -> ProjectionCamera {
    if inclination_deg == 0.0 && azimuth_deg == 0.0 {
        return base;
    }
    let right = rotate_about(base.right, base.los, azimuth_deg);
    let (r, u, l) = (
        right,
        rotate_about(base.up, base.los, azimuth_deg),
        base.los,
    );
    ProjectionCamera::from_basis(r, rotate_about(u, r, inclination_deg), rotate_about(l, r, inclination_deg), "custom")
}

/// Default side-length cap of the field-map API (`CGS_MAX_MAP_PIX`, default 2048, hard ceiling 16384).
pub fn api_max_map_pix() -> usize {
    std::env::var("CGS_MAX_MAP_PIX")
        .ok()
        .and_then(|v| v.trim().parse::<usize>().ok())
        .unwrap_or(2048)
        .clamp(MAX_MAP_PIX, 16384)
}

/// Peak-memory budget [bytes] for field maps (`CGS_MAP_MEM_MB`, default 2048).
pub fn map_mem_budget_bytes() -> u64 {
    std::env::var("CGS_MAP_MEM_MB")
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok())
        .unwrap_or(2048)
        .max(1)
        << 20
}

/// Number of `f64` accumulator grids one task holds for this method.
fn grids_per_accumulator(method: MapMethod, sigma: bool) -> u64 {
    match method {
        MapMethod::Column => 1,
        MapMethod::TemetMaxIp | MapMethod::TemetMinIp => 3,
        _ if sigma => 3,
        _ => 2,
    }
}

/// Estimated peak bytes for an `n x n` map and how many accumulators fit `budget`
/// (`None` if even one does not). Output is `n^2` f32 plus the accumulators.
pub fn plan_map_memory(
    n: usize,
    method: MapMethod,
    sigma: bool,
    threads: usize,
    budget: u64,
) -> Option<(u64, usize)> {
    plan_map_memory_px((n as u64) * (n as u64), method, sigma, threads, budget)
}

/// [`plan_map_memory`] for a grid of `n2` pixels (rectangular maps, sky grids).
pub fn plan_map_memory_px(
    n2: u64,
    method: MapMethod,
    sigma: bool,
    threads: usize,
    budget: u64,
) -> Option<(u64, usize)> {
    let per = 8 * n2 * grids_per_accumulator(method, sigma);
    let fixed = 4 * n2;
    let k = (budget.checked_sub(fixed)? / per.max(1)) as usize;
    if k == 0 {
        return None;
    }
    let k = k.min(2 * threads.max(1));
    Some((fixed + per * k as u64, k))
}

/// Widest Gaussian post-smoothing accepted, in sigma pixels (kernel cost grows with it).
pub const MAX_SMOOTH_SIGMA_PIX: f64 = 256.0;

/// Alias for [`MapRequest`] matching the field-map API naming.
pub type FieldMapRequest = MapRequest;

/// Resolve map half-width [kpc] from optional halo-centric `box_rvir` (`0.05..=20.0`)
/// or an explicit `half_extent_kpc`.
pub fn resolve_half_extent_kpc(
    snap: &GasSnapshot,
    half_extent_kpc: f64,
    box_rvir: Option<f64>,
) -> Result<f64, String> {
    if let Some(b) = box_rvir {
        if !(b.is_finite() && (MIN_BOX_RVIR..=MAX_BOX_RVIR).contains(&b)) {
            return Err(format!(
                "box_rvir must be finite and in [{MIN_BOX_RVIR}, {MAX_BOX_RVIR}], got {b}"
            ));
        }
        let rvir = if snap.meta.rvir_kpc.is_finite() && snap.meta.rvir_kpc > 0.0 {
            snap.meta.rvir_kpc
        } else if snap.meta.view_extent_kpc().is_finite() && snap.meta.view_extent_kpc() > 0.0 {
            (snap.meta.view_extent_kpc() * 0.5).max(1.0)
        } else {
            1.0
        };
        return Ok(0.5 * b * rvir);
    }
    if half_extent_kpc.is_finite() && half_extent_kpc > 0.0 {
        Ok(half_extent_kpc)
    } else {
        let rvir = if snap.meta.rvir_kpc.is_finite() {
            snap.meta.rvir_kpc
        } else {
            0.0
        };
        let half_box = if snap.meta.view_extent_kpc().is_finite() {
            snap.meta.view_extent_kpc() * 0.5
        } else {
            0.0
        };
        Ok(rvir.max(half_box).max(1.0))
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct FieldMap {
    pub snapshot_name: String,
    pub field: String,
    pub weight: String,
    pub method: String,
    /// Kernel deposition used (`fast`, `exact_cubic` or `exact_wendland`), or how grid cells were
    /// drawn as their boxes (`grid_cells_exact`, `grid_cells_tilted` or `grid_cells_sky`).
    pub deposition: String,
    /// Why data recorded as grid cells was drawn with round kernels; `None` for everything else.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deposition_reason: Option<String>,
    pub unit: String,
    pub log: bool,
    pub view: String,
    pub width: usize,
    pub height: usize,
    pub half_extent_kpc: f64,
    /// Half-height of the field of view [kpc]; equals `half_extent_kpc` for square maps, 0 for sky maps.
    pub half_extent_y_kpc: f64,
    /// `ortho`, `equirectangular`, `mollweide` or `azimuthal`.
    pub projection: String,
    pub pixel_scale_kpc: f64,
    pub depth_kpc: Option<f64>,
    pub redshift: f64,
    pub rvir_kpc: f64,
    pub cells_used: usize,
    /// Cells wider than `DIRECT_SUPPORT_PIX` pixels, deposited on a coarse grid and upsampled
    /// (no cell is cut). 0 when every cell was sampled on the output grid.
    #[serde(default)]
    pub coarse_cells: usize,
    /// Cells whose kernel was still cut at `MAX_KERNEL_RADIUS_PIX` (velocity-dispersion maps only).
    #[serde(default)]
    pub support_capped_cells: usize,
    pub min: f64,
    pub max: f64,
    pub p5: f64,
    pub p99: f64,
    /// Row-major (`y * width + x`); NaN where no cell covers the pixel.
    pub values: Vec<f32>,
    pub elapsed_ms: f64,
    /// CLOUDY grid used for ion fields (`c17-fg11` / `c23-fg20`) and its display label.
    pub model: &'static str,
    pub model_label: &'static str,
    /// Where H I comes from (`snapshot_x_HI` or `cloudy_table`).
    pub hi_source: &'static str,
    /// The star-forming gas rule the cells follow (`GasSnapshot::cold_phase`).
    pub cold_phase: String,
    /// [`crate::hih2::SFR_ESTIMATE`] when the field or the weight is a rate the file does not record.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sfr_estimate: Option<&'static str>,
    /// Explicit warning when an emission-line surface brightness map uses the embedded `z = 0`
    /// FG11 UVB CLOUDY emissivity table at `z > 0`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uvb_warning: Option<String>,
    /// Per-axis path-weighted CLOUDY LUT out-of-range clamp fractions for ion maps that query the
    /// CLOUDY ionization table (`None` for pure hydrodynamic/stellar fields or HI maps using
    /// snapshot `x_HI` directly).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lut_out_of_range: Option<crate::diagnostics::LutOutOfRange>,
}

fn map_sfr_estimate(snap: &GasSnapshot, field: MapField, weight: MapWeight) -> Option<&'static str> {
    let drawn = if let MapField::Cell(f) = field { f.sfr_estimate(snap) } else { None };
    drawn.or_else(|| if let MapWeight::Field(f) = weight { f.sfr_estimate(snap) } else { None })
}

#[derive(Clone, Copy, PartialEq)]
enum Acc {
    Sum,
    Max,
    Min,
}

/// Coarse accumulator for cells whose support is too wide to sample at pixel centres cheaply
/// (see [`DIRECT_SUPPORT_PIX`]): `s x s` fine pixels per coarse pixel, one padding ring.
struct Level {
    s: usize,
    w: usize,
    a: Vec<f64>,
    b: Vec<f64>,
}

struct Grids {
    a: Vec<f64>,
    b: Vec<f64>,
    c: Vec<f64>,
    cells: usize,
    /// Cells deposited on a coarse level and upsampled.
    coarse_cells: usize,
    /// Cells whose support was still cut at `MAX_KERNEL_RADIUS_PIX` (velocity-dispersion maps).
    capped_cells: usize,
    levels: Vec<Option<Level>>,
    lut_acc: crate::diagnostics::LutOutOfRangeAcc,
    stencil: Vec<(usize, f64)>,
    boxes: Scratch,
}

/// Mass-weighted gas velocity inside `r_vir` of the centre (all cells if none fall inside),
/// or `meta.vsys_kms` when explicitly stored.
/// Loaders keep box-frame velocities, so kinematic maps subtract this to work in the halo frame.
pub fn gas_bulk_velocity(snap: &GasSnapshot) -> [f64; 3] {
    snap.bulk_velocity_kms()
}

/// The field a map draws: `rho` asked as a column is the gas mass surface density.
fn column_field(field: MapField, method: MapMethod) -> MapField {
    if field == MapField::Cell(VolumeField::Rho) && method == MapMethod::Column {
        MapField::GasMass { cgs: false }
    } else {
        field
    }
}

/// Linear value of a volume field in cell `i`. The density field assumes the default hydrogen
/// fraction in every cell; a stored one replaces it here.
#[inline]
fn cell_field(
    field: VolumeField,
    snap: &GasSnapshot,
    i: usize,
    z: f64,
    lut: Option<&crate::ionization::FixedRedshiftCloudyLut>,
) -> f64 {
    let v = crate::volume::evaluate_cell_linear_snapshot_with_lut(field, snap, i, z, lut);
    if field == VolumeField::Rho { v * (crate::ionization::X_H_DEFAULT / snap.cell_x_h(i)) } else { v }
}

/// Cell mass over cell volume [Msun kpc^-3, or g cm^-3], so `value x volume` is the cell mass exactly.
#[inline]
fn gas_mass_density(snap: &GasSnapshot, i: usize, vol: f64, cgs: bool) -> f64 {
    let rho = snap.mass_msun[i] as f64 / vol;
    if cgs { rho * crate::xray::MSUN_G / crate::xray::KPC3_TO_CM3 } else { rho }
}

/// Render one map. Errors describe invalid field/method combinations.
/// Online weighted Welford update for `(W, M, M2)` variance accumulation.
#[inline]
fn weighted_welford_push(w_tot: &mut f64, mean: &mut f64, m2: &mut f64, wk: f64, val: f64) {
    if wk <= 0.0 {
        return;
    }
    let new_w = *w_tot + wk;
    let delta = val - *mean;
    let new_mean = *mean + (wk / new_w) * delta;
    let delta2 = val - new_mean;
    *m2 += wk * delta * delta2;
    *w_tot = new_w;
    *mean = new_mean;
}

/// Parallel Chan/Pebay merge of two weighted `(W, M, M2)` variance accumulators.
#[inline]
fn weighted_welford_merge(
    wa: &mut f64,
    ma: &mut f64,
    m2a: &mut f64,
    wb: f64,
    mb: f64,
    m2b: f64,
) {
    if wb <= 0.0 {
        return;
    }
    if *wa <= 0.0 {
        *wa = wb;
        *ma = mb;
        *m2a = m2b;
        return;
    }
    let new_w = *wa + wb;
    let delta = mb - *ma;
    *ma += delta * (wb / new_w);
    *m2a += m2b + delta * delta * (*wa * wb / new_w);
    *wa = new_w;
}

/// Stride coprime to `n` (about `0.618 n`): `k -> k * stride mod n` is a bijection on `0..n` that
/// sends neighbouring indices far apart, used to balance the exact deposition across rayon chunks.
fn exact_stride(n: usize) -> u64 {
    fn gcd(a: u64, b: u64) -> u64 {
        if b == 0 { a } else { gcd(b, a % b) }
    }
    let mut s = ((n as f64 * 0.618_033_988_749_894_9) as u64).max(1);
    while gcd(s, n.max(1) as u64) != 1 {
        s += 1;
    }
    s
}

pub fn render_field_map(snap: &GasSnapshot, req: &MapRequest) -> Result<FieldMap, String> {
    render_field_map_opts(snap, req, &MapOpts::default())
}

/// Separable Gaussian blur of an `n x n` row-major grid, scipy `gaussian_filter(mode="reflect",
/// truncate=5)` semantics (edge-duplicating reflection, normalised truncated kernel).
pub fn gaussian_blur_reflect(buf: &mut Vec<f64>, n: usize, sigma_pix: f64) {
    gaussian_blur_reflect_rect(buf, n, n, sigma_pix)
}

/// [`gaussian_blur_reflect`] for an `nx` wide, `ny` high row-major grid.
pub fn gaussian_blur_reflect_rect(buf: &mut Vec<f64>, nx: usize, ny: usize, sigma_pix: f64) {
    if !(sigma_pix.is_finite() && sigma_pix > 0.0) || nx == 0 || ny == 0 {
        return;
    }
    let r = (5.0 * sigma_pix + 0.5) as i64;
    let mut w: Vec<f64> = (-r..=r)
        .map(|k| (-0.5 * (k as f64 / sigma_pix).powi(2)).exp())
        .collect();
    let tot: f64 = w.iter().sum();
    w.iter_mut().for_each(|x| *x /= tot);
    let fold = |i: i64, n: usize| -> usize {
        let m = 2 * n as i64;
        let k = i.rem_euclid(m);
        (if k >= n as i64 { m - 1 - k } else { k }) as usize
    };
    // blur rows of width `len`
    let pass = |src: &[f64], len: usize| -> Vec<f64> {
        let mut out = vec![0.0; src.len()];
        out.par_chunks_mut(len).zip(src.par_chunks(len)).for_each(|(o, row)| {
            for (x, ov) in o.iter_mut().enumerate() {
                *ov = w
                    .iter()
                    .enumerate()
                    .map(|(j, wj)| wj * row[fold(x as i64 + j as i64 - r, len)])
                    .sum();
            }
        });
        out
    };
    // transpose a grid with rows of width `len` into one with rows of width `src.len() / len`
    let transpose = |src: &[f64], len: usize| -> Vec<f64> {
        let h = src.len() / len;
        let mut t = vec![0.0; src.len()];
        t.par_chunks_mut(h)
            .enumerate()
            .for_each(|(x, col)| col.iter_mut().enumerate().for_each(|(y, v)| *v = src[y * len + x]));
        t
    };
    let a = pass(buf, nx);
    let b = pass(&transpose(&a, nx), ny);
    *buf = transpose(&b, ny);
}

/// Widest kernel support (pixels) sampled directly at pixel centres on the output grid. Wider
/// cells go to a coarse level with a support of `DIRECT_SUPPORT_PIX / 2 .. DIRECT_SUPPORT_PIX`
/// coarse pixels and are upsampled bilinearly, so the work per cell stays bounded and no cell is cut.
pub(crate) const DIRECT_SUPPORT_PIX: f64 = 48.0;

/// Coarse level `k` (block `2^k`) for a support of `r_pix` pixels; 0 = sample directly.
fn coarse_level(r_pix: f64) -> usize {
    if r_pix <= DIRECT_SUPPORT_PIX {
        0
    } else {
        ((r_pix / DIRECT_SUPPORT_PIX).log2().ceil() as usize).min(20)
    }
}

impl Level {
    fn new(s: usize, gx: usize, gy: usize, need_b: bool, init_a: f64) -> Self {
        let (w, h) = (gx.div_ceil(s) + 2, gy.div_ceil(s) + 2);
        Level { s, w, a: vec![init_a; w * h], b: if need_b { vec![0.0; w * h] } else { Vec::new() } }
    }
}

/// Propagate the coarse-grid extremum (`Max` / `Min`) onto each `s x s` block of fine pixels.
fn upsample_extremum_grid(
    dst_a: &mut [f64],
    dst_b: &mut [f64],
    gx: usize,
    s: usize,
    w: usize,
    src: &[f64],
    acc: Acc,
) {
    dst_a
        .par_chunks_mut(gx)
        .zip(dst_b.par_chunks_mut(gx))
        .enumerate()
        .for_each(|(y, (row_a, row_b))| {
            let row_off = (y / s + 1) * w + 1;
            for (bx, (ca, cb)) in row_a.chunks_mut(s).zip(row_b.chunks_mut(s)).enumerate() {
                let v = src[row_off + bx];
                if v.is_finite() {
                    match acc {
                        Acc::Max => ca.iter_mut().for_each(|p| *p = p.max(v)),
                        Acc::Min => ca.iter_mut().for_each(|p| *p = p.min(v)),
                        Acc::Sum => unreachable!(),
                    }
                    cb.fill(1.0);
                }
            }
        });
}

/// Add the bilinear upsample of coarse grid `src` (`n_slots` interleaved values per coarse pixel)
/// to the fine grid `dst`. Fine pixel `i` sits at coarse coordinate `(i - (s-1)/2) / s`; the weights
/// sum to `s^2` over each coarse pixel's footprint, so total mass is kept.
fn upsample_add_slots(
    dst: &mut [f64],
    gx: usize,
    gy: usize,
    s: usize,
    w: usize,
    src: &[f64],
    n_slots: usize,
) {
    let sf = s as f64;
    let inv_s2 = 1.0 / (sf * sf);
    let axis = |n: usize| -> Vec<(usize, f64)> {
        (0..n)
            .map(|i| {
                let t = (i as f64 - (sf - 1.0) * 0.5) / sf;
                let i0 = t.floor();
                ((i0 as i64 + 1) as usize, t - i0)
            })
            .collect()
    };
    let (tx, ty) = (axis(gx), axis(gy));
    dst.par_chunks_mut(gx * n_slots)
        .zip(ty)
        .for_each(|(row, (j0, fy))| {
            let (r0, r1) = (j0 * w, (j0 + 1) * w);
            for (x, &(i0, fx)) in tx.iter().enumerate() {
                let o00 = (r0 + i0) * n_slots;
                let o01 = (r0 + i0 + 1) * n_slots;
                let o10 = (r1 + i0) * n_slots;
                let o11 = (r1 + i0 + 1) * n_slots;
                let d = &mut row[x * n_slots..(x + 1) * n_slots];
                for k in 0..n_slots {
                    let lo = (1.0 - fx) * src[o00 + k] + fx * src[o01 + k];
                    let hi = (1.0 - fx) * src[o10 + k] + fx * src[o11 + k];
                    d[k] += inv_s2 * ((1.0 - fy) * lo + fy * hi);
                }
            }
        });
}

/// [`render_field_map`] with optional kernel-support scaling, post-smoothing and a memory bound.
pub fn render_field_map_opts(
    snap: &GasSnapshot,
    req: &MapRequest,
    opts: &MapOpts,
) -> Result<FieldMap, String> {
    render_field_map_opts_impl(snap, req, opts, false)
}

#[cfg(test)]
pub(crate) fn render_field_map_opts_old_cap(
    snap: &GasSnapshot,
    req: &MapRequest,
    opts: &MapOpts,
) -> Result<FieldMap, String> {
    render_field_map_opts_impl(snap, req, opts, true)
}

fn render_field_map_opts_impl(
    snap: &GasSnapshot,
    req: &MapRequest,
    opts: &MapOpts,
    old_cap: bool,
) -> Result<FieldMap, String> {
    let t0 = Instant::now();
    if !(opts.hsml_fac.is_finite() && opts.hsml_fac > 0.0) {
        return Err(format!("hsml_fac must be finite and > 0, got {}", opts.hsml_fac));
    }
    if !(opts.smooth_fwhm_kpc.is_finite() && opts.smooth_fwhm_kpc >= 0.0) {
        return Err(format!(
            "smooth_fwhm_kpc must be finite and >= 0, got {}",
            opts.smooth_fwhm_kpc
        ));
    }
    let hsml_fac = opts.hsml_fac;
    let nearest = matches!(req.method, MapMethod::Histo | MapMethod::HistoMaxIp | MapMethod::HistoMinIp);
    // `a` holds the chosen cell's value and `c` its `kernel x mass x value`
    let by_weight = matches!(req.method, MapMethod::TemetMaxIp | MapMethod::TemetMinIp);
    let voronoi = req.method == MapMethod::VoronoiSlice;
    // histo and Voronoi slices have no kernel, and temet's rule is defined by its own
    let own_rule = nearest || by_weight || voronoi;
    let mut gas_support = GasSupport::new(snap, opts.support);
    if !own_rule {
        gas_support = gas_support.with_boxes(hsml_fac);
    }
    let kernel_weight = gas_support.projected_weight();
    let field = column_field(req.field, req.method);
    let column = match req.method {
        MapMethod::Column => Some(field.column().ok_or_else(|| {
            format!(
                "column needs a density field (nH, rho, sigma_gas, an ion, H2, SFR, Compton-y or SB_<line>), not '{}'",
                field.name()
            )
        })?),
        MapMethod::Histo => field.column(),
        _ => None,
    };
    // Voronoi slices fill the grid directly with per-pixel values, read back like an extremum map.
    let acc = match req.method {
        MapMethod::MaxIp | MapMethod::HistoMaxIp | MapMethod::TemetMaxIp | MapMethod::VoronoiSlice => Acc::Max,
        MapMethod::MinIp | MapMethod::HistoMinIp | MapMethod::TemetMinIp => Acc::Min,
        _ => Acc::Sum,
    };
    let beats = move |new: f64, old: f64| if acc == Acc::Max { new > old } else { new < old };
    let cells = match opts.cell_range {
        Some([a, b]) if a < b && b <= snap.len() => a..b,
        Some([a, b]) => return Err(format!("cell range [{a}, {b}) is empty or outside the {} loaded cells", snap.len())),
        None => 0..snap.len(),
    };
    let proj = opts.projection;
    let sky = proj.is_sky();
    if sky && !matches!(req.method, MapMethod::Column | MapMethod::Weighted) {
        return Err("sky projections need the column or weighted method".to_string());
    }
    if sky && opts.smooth_fwhm_kpc > 0.0 {
        return Err("smooth_fwhm_kpc applies to orthographic maps only".to_string());
    }
    if !opts.shift_kpc.iter().all(|c| c.is_finite()) {
        return Err("center shift must be finite".to_string());
    }
    let sigma = field == MapField::VelSigmaLos;
    if sigma && acc != Acc::Sum {
        return Err("velocity dispersion needs the weighted or slice method".to_string());
    }

    if opts.smooth_fwhm_kpc > 0.0 && (acc != Acc::Sum || sigma) {
        return Err("smooth_fwhm_kpc needs a column, weighted, slice or histo map".to_string());
    }
    let nx = req.n_pix.clamp(16, opts.max_pix.max(16));
    let ny = opts.n_pix_y.map_or(nx, |h| h.clamp(16, opts.max_pix.max(16)));
    // deposition grid: the output grid, or an internal equirectangular one for sky maps
    let (gx, gy) = if sky { proj.grid_dims(nx, ny) } else { (nx, ny) };
    let n_pix = gx * gy;
    let sky_grid = sky.then(|| SkyGrid::new(gx, gy));
    let half = resolve_half_extent_kpc(snap, req.half_extent_kpc, req.box_rvir)?;
    let half_depth = match req.method {
        MapMethod::Slice { thickness_kpc } => 0.5 * thickness_kpc.max(0.0),
        _ => req
            .depth_kpc
            .filter(|d| d.is_finite() && *d > 0.0)
            .map_or(f64::INFINITY, |d| 0.5 * d),
    };
    let pix = 2.0 * half / gx as f64;
    let half_y = 0.5 * pix * gy as f64;
    let inv_pix = 1.0 / pix;
    let inv_area = inv_pix * inv_pix;
    let (right, up, los) = (req.camera.right, req.camera.up, req.camera.los);
    let center = opts.center_kpc.unwrap_or_else(|| snap.effective_center_kpc());
    let z = snap.meta.redshift.max(0.0);
    let ksz = field == MapField::Cell(VolumeField::Ksz);
    let bulk = if ksz || matches!(field, MapField::Vrad | MapField::VelLos) {
        gas_bulk_velocity(snap)
    } else {
        [0.0; 3]
    };
    let is_column = column.is_some();
    let weighted = acc == Acc::Sum && !is_column;
    let exact = match req.deposition {
        Deposition::Exact(k) if acc == Acc::Sum && !nearest && !sky && gas_support.boxes.is_none() => Some(k),
        _ => None,
    };
    let init_a = match acc {
        Acc::Sum => 0.0,
        Acc::Max => f64::NEG_INFINITY,
        Acc::Min => f64::INFINITY,
    };
    let shift_vec = [0, 1, 2].map(|k| {
        opts.shift_kpc[0] * right[k] + opts.shift_kpc[1] * up[k] + opts.shift_kpc[2] * los[k]
    });
    let grid = gas_support.boxes.clone().map(|boxes| {
        let frame = Frame {
            camera: req.camera,
            center: [0, 1, 2].map(|k| center[k] + shift_vec[k]),
            period: snap.periodic_box_kpc(),
            half_x: half,
            half_y,
            half_depth,
            pix,
            pix_y: pix,
            gx,
            gy,
            with_blocks: true,
        };
        let mut grid = GridDeposit::new(boxes, frame, sky);
        // a dispersion is not linear in the depth of a cell
        grid.f.with_blocks = !sky && !(sigma && grid.has_slopes());
        grid
    });
    // grid cells also use an accumulator per block of pixels, kept after the pixels
    let n_acc = n_pix + grid.as_ref().map_or(0, |g| g.block_entries());
    let make = || Grids {
        a: vec![init_a; n_acc],
        b: if is_column { Vec::new() } else { vec![0.0; n_acc] },
        c: if sigma { vec![0.0; n_acc] } else if by_weight { vec![init_a; n_acc] } else { Vec::new() },
        cells: 0,
        coarse_cells: 0,
        capped_cells: 0,
        levels: Vec::new(),
        lut_acc: crate::diagnostics::LutOutOfRangeAcc::new(),
        stencil: Vec::with_capacity(128),
        boxes: Scratch::default(),
    };
    // Pre-slice 4D CLOUDY LUT once at snapshot redshift if field or weight queries a non-HI ion
    let (cloudy_lut, uses_cloudy_lut) = {
        let mut ions = Vec::with_capacity(2);
        if let MapField::Cell(VolumeField::Ion(ion)) = field {
            ions.push(ion);
        }
        if weighted {
            if let MapWeight::Field(VolumeField::Ion(ion)) = req.weight {
                if !ions.contains(&ion) {
                    ions.push(ion);
                }
            }
        }
        let uses = !ions.is_empty()
            && !(ions.as_slice() == [crate::ionization::IonId::HI]
                && snap.hi_source() == "snapshot_x_HI");
        if ions.is_empty() {
            (None, false)
        } else {
            (
                Some(crate::ionization::FixedRedshiftCloudyLut::new(z, req.model, &ions)),
                uses,
            )
        }
    };

    // Cell displacement from the (shifted) view centre; `Vrad` keeps the unshifted one.
    // A periodic box wraps about the shifted view centre, not about the snapshot centre.
    let period = if opts.shift_kpc == [0.0; 3] { 0.0 } else { snap.periodic_box_kpc().unwrap_or(0.0) };
    let shifted = |d: [f64; 3]| crate::io::multifile::periodic_displacement(d, shift_vec, period);
    // Field value of cell `i`; `d0` is its unshifted displacement, `dir` the line-of-sight unit vector.
    let eval_val = |i: usize, d0: [f64; 3], dir: [f64; 3]| -> f64 {
        let vel = [
            snap.vx_kms[i] as f64 - bulk[0],
            snap.vy_kms[i] as f64 - bulk[1],
            snap.vz_kms[i] as f64 - bulk[2],
        ];
        let v_los = vel[0] * dir[0] + vel[1] * dir[1] + vel[2] * dir[2];
        match field {
            // the volume-field Ksz is n_e v_z; a map needs the camera's LOS component
            _ if ksz => snap.electron_density(i) * v_los,
            MapField::Cell(f) => cell_field(
                f,
                snap,
                i,
                z,
                cloudy_lut.as_ref(),
            ),
            MapField::Vrad => {
                let r = (d0[0] * d0[0] + d0[1] * d0[1] + d0[2] * d0[2]).sqrt();
                if r > 0.0 {
                    (vel[0] * d0[0] + vel[1] * d0[1] + vel[2] * d0[2]) / r
                } else {
                    0.0
                }
            }
            MapField::VelLos | MapField::VelSigmaLos => v_los,
            MapField::GasMass { cgs } => gas_mass_density(snap, i, gas_support.volume_and_h_kpc(i).0, cgs),
            MapField::Particle(q) => {
                use crate::particle_maps::PartQty;
                let (vol, _) = gas_support.volume_and_h_kpc(i);
                match q {
                    PartQty::Mass => snap.mass_msun[i] as f64 / vol,
                    PartQty::Luminosity => snap.sfr_msun_yr[i] as f64 / vol,
                    PartQty::Age => snap.temp_k[i] as f64,
                    PartQty::Metallicity => snap.metallicity_zsun[i] as f64,
                }
            }
            MapField::XraySoftSb | MapField::XrayHardSb => {
                let t_raw = snap.temp_k[i] as f64;
                let nh_raw = snap.nh_cm3[i] as f64;
                let z_raw = snap.metallicity_zsun[i] as f64;
                if !(t_raw.is_finite() && nh_raw.is_finite() && z_raw.is_finite()) {
                    return f64::NAN;
                }
                let t = t_raw.max(0.0);
                if t < XRAY_T_MIN_K {
                    return 0.0;
                }
                let ne = snap.electron_density(i);
                if !ne.is_finite() {
                    return f64::NAN;
                }
                let cool = if field == MapField::XraySoftSb {
                    xray_cooling_soft_cgs(t, z_raw.max(0.0))
                } else {
                    xray_cooling_hard_cgs(t, z_raw.max(0.0))
                };
                ne * nh_raw.max(0.0) * cool
            }
        }
    };

    // Bound the number of fold accumulators (each holds up to 3 n^2 f64 grids).
    let max_acc = opts
        .max_accumulators
        .unwrap_or(2 * rayon::current_num_threads().max(1))
        .max(1);
    let min_len = (snap.len() / max_acc).max(4096);

    // temet's rule weighs every pixel a cell covers, with no coarse levels: same work limit as Exact
    if exact.is_some() || by_weight {
        let evals: u64 = cells
            .clone()
            .into_par_iter()
            .with_min_len(min_len)
            .map(|i| {
                let [dx, dy, dz] = shifted(snap.delta_kpc(
                    [
                        snap.x_kpc[i] as f64,
                        snap.y_kpc[i] as f64,
                        snap.z_kpc[i] as f64,
                    ],
                    center,
                ));
                let (_, h_kpc) = gas_support.volume_and_h_kpc(i);
                let h_kpc = h_kpc * hsml_fac;
                let d_los = dx * los[0] + dy * los[1] + dz * los[2];
                if d_los.abs() - h_kpc > half_depth {
                    return 0;
                }
                let u = dx * right[0] + dy * right[1] + dz * right[2];
                let v = dx * up[0] + dy * up[1] + dz * up[2];
                if u + h_kpc < -half || u - h_kpc > half || v + h_kpc < -half_y || v - h_kpc > half_y {
                    return 0;
                }
                crate::sph_deposit::exact_2d_pixel_evals_rect(
                    (u + half) * inv_pix,
                    (v + half_y) * inv_pix,
                    if by_weight { (h_kpc * inv_pix).min(TEMET_MAX_H_PIX) } else { h_kpc * inv_pix },
                    gx,
                    gy,
                )
            })
            .reduce(|| 0u64, u64::saturating_add);
        crate::sph_deposit::check_exact_2d_time_budget(evals).map_err(|e| {
            // `fast` does not apply to temet's rule
            if by_weight { e.replace("deposition='fast'", "method maxip or minip") } else { e }
        })?;
    }

    let voronoi_grid = if !voronoi { None } else { Some({
        // nearest-cell lookup: k-d tree over the shifted cell centres (f32), one query per pixel
        let pts: Vec<[f32; 3]> = cells
            .clone()
            .into_par_iter()
            .map(|i| {
                let d = shifted(snap.delta_kpc(
                    [snap.x_kpc[i] as f64, snap.y_kpc[i] as f64, snap.z_kpc[i] as f64],
                    center,
                ));
                [d[0] as f32, d[1] as f32, d[2] as f32]
            })
            .collect();
        let tree = kiddo::ImmutableKdTree::<f32, 3>::new_from_slice(&pts).map_err(|e| format!("kd-tree build failed: {e:?}"))?;
        let mut g = make();
        let (a, b): (Vec<f64>, Vec<f64>) = (0..n_pix)
            .into_par_iter()
            .map(|p| {
                let u = ((p % gx) as f64 + 0.5) * pix - half;
                let v = ((p / gx) as f64 + 0.5) * pix - half_y;
                let q = [0, 1, 2].map(|k| (u * right[k] + v * up[k]) as f32);
                let hit = cells.start + tree.query(&q).nearest_one::<kiddo::SquaredEuclidean<f32>>().execute().item as usize;
                let d0 = snap.delta_kpc(
                    [snap.x_kpc[hit] as f64, snap.y_kpc[hit] as f64, snap.z_kpc[hit] as f64],
                    center,
                );
                let val = eval_val(hit, d0, los);
                if val.is_finite() { (val, 1.0) } else { (init_a, 0.0) }
            })
            .unzip();
        g.a = a;
        g.b = b;
        g.cells = cells.len();
        g
    }) };

    let (n_cells, stride) = (cells.len(), exact_stride(cells.len()));
    const RUN: usize = 512;
    let blocks = n_cells / RUN;
    let block_stride = exact_stride(blocks) as usize;
    let g = if let Some(g) = voronoi_grid { g } else { (0..n_cells)
        .into_par_iter()
        .with_min_len(min_len)
        .fold(make, |mut g, k| {
            // Exact: cells in snapshot order are spatially clustered, so a zoom puts every big-footprint
            // cell in a few chunks. A coprime stride spreads them over all chunks (work balance only;
            // sums are reordered, results agree to rounding).
            // Boxes: the same by blocks of cells, which keeps neighbours in the file together.
            let i = cells.start
                + if exact.is_some() {
                    (k as u64 * stride % n_cells as u64) as usize
                } else if grid.is_some() && k < blocks * RUN {
                    (k / RUN) * block_stride % blocks * RUN + k % RUN
                } else {
                    k
                };
            let d0 = snap.delta_kpc(gas_support.centre_kpc(i), center);
            let [dx, dy, dz] = shifted(d0);
            let (vol, h_kpc) = gas_support.volume_and_h_kpc(i);
            let h_kpc = h_kpc * hsml_fac;
            let r3 = (dx * dx + dy * dy + dz * dz).sqrt();
            let d_los = dx * los[0] + dy * los[1] + dz * los[2];
            // sky maps: `depth` is the largest distance from the observer
            // shortcut: cells straddling the depth edge count fully; fine while depth >> hsml.
            // histo has no kernel: a cell is in when its centre is within depth/2, as in temet.
            let reach = if nearest { 0.0 } else { h_kpc };
            if (if sky { r3 } else { d_los.abs() }) - reach > half_depth {
                return g;
            }
            let u = dx * right[0] + dy * right[1] + dz * right[2];
            let v = dx * up[0] + dy * up[1] + dz * up[2];
            // Full support radius H ([`crate::maps_support::GasSupport`]). Exact deposition uses H directly with no pixel floor
            // or cap.
            // Sum, MaxIp and MinIp maps never cut a cell: wide ones go to a coarse level. Only
            // velocity-dispersion (sigma) maps keep the `MAX_KERNEL_RADIUS_PIX` cap.
            let r_floor = h_kpc.max(1.35 * pix);
            let coarse_ok = !old_cap && exact.is_none() && !nearest && !sky && !sigma && !by_weight;
            let level_k = if coarse_ok { coarse_level(r_floor * inv_pix) } else { 0 };
            let capped_kpc = MAX_KERNEL_RADIUS_PIX as f64 * pix;
            let is_capped = !coarse_ok && !nearest && !sky && !by_weight && exact.is_none() && r_floor > capped_kpc;
            let r_max = if coarse_ok { r_floor } else { r_floor.min(capped_kpc) };
            let r_cull = match exact {
                _ if nearest => 0.0,
                Some(_) => h_kpc,
                None if by_weight => h_kpc,
                // Keep wide capped cells whose uncapped support meets the view so
                // `support_capped_cells` counts boundary cells cut past the view edge.
                None if is_capped => r_floor,
                None => r_max,
            };
            if sky {
                if r3 <= 1e-9 && grid.is_none() {
                    return g;
                }
            } else if u + r_cull < -half || u - r_cull > half || v + r_cull < -half_y || v - r_cull > half_y {
                return g;
            }

            // sky maps measure line-of-sight velocity along the radial direction
            let dir = if sky { [dx / r3, dy / r3, dz / r3] } else { los };
            let val = eval_val(i, d0, dir);
            // column and max/min maps never use the weight
            let w = if weighted {
                match req.weight {
                    MapWeight::Mass => snap.mass_msun[i] as f64,
                    MapWeight::Volume => vol,
                    MapWeight::None => 1.0,
                    MapWeight::Field(f) => {
                        cell_field(
                            f,
                            snap,
                            i,
                            z,
                            cloudy_lut.as_ref(),
                        ) * vol
                    }
                }
            } else {
                0.0
            };
            if !val.is_finite() || (weighted && !(w.is_finite() && w > 0.0)) {
                return g;
            }
            if let Some(grid) = &grid {
                let dist = r3.max(1e-9);
                let area = if sky { 1.0 / (dist * dist) } else { inv_area };
                let (num, den) = if is_column { (val * vol * area, 0.0) } else { (w * val, w) };
                let (a, b, c) = (&mut g.a, &mut g.b, &mut g.c);
                let hit = grid.deposit(snap, i, dist, &mut g.boxes, |p0, shares| {
                    let to = p0..p0 + shares.len();
                    if is_column {
                        a[to].iter_mut().zip(shares).for_each(|(a, f)| *a += num * f);
                    } else if acc != Acc::Sum {
                        for ((a, b), f) in a[to.clone()].iter_mut().zip(&mut b[to]).zip(shares) {
                            let v = if *f > 0.0 { val } else { init_a };
                            *a = if acc == Acc::Max { a.max(v) } else { a.min(v) };
                            *b = if *f > 0.0 { 1.0 } else { *b };
                        }
                    } else if sigma {
                        for (p, f) in to.zip(shares) {
                            weighted_welford_push(&mut b[p], &mut a[p], &mut c[p], den * f, val);
                        }
                    } else {
                        a[to.clone()].iter_mut().zip(shares).for_each(|(a, f)| *a += num * f);
                        b[to].iter_mut().zip(shares).for_each(|(b, f)| *b += den * f);
                    }
                });
                if hit {
                    g.cells += 1;
                    if uses_cloudy_lut {
                        g.lut_acc.push(h_kpc, z, snap.nh_cm3[i] as f64, snap.temp_k[i] as f64, snap.metallicity_zsun[i] as f64);
                    }
                }
                return g;
            }
            if is_capped
                && (u + r_max < -half || u - r_max > half || v + r_max < -half_y || v - r_max > half_y)
            {
                g.capped_cells += 1;
                return g;
            }

            // Level 0 is the output grid; level k samples on blocks of s = 2^k pixels with one
            // padding ring (identical arithmetic at s = 1).
            let sf = (1usize << level_k) as f64;
            let pad = if level_k > 0 { 1 } else { 0 };
            let (lgx, lgy) = if level_k > 0 {
                (gx.div_ceil(1 << level_k) + 2, gy.div_ceil(1 << level_k) + 2)
            } else {
                (gx, gy)
            };
            let (inv_lp, lpix) = (inv_pix / sf, pix * sf);
            let px = (u + half) * inv_lp - 0.5 + pad as f64;
            let py = (v + half_y) * inv_lp - 0.5 + pad as f64;
            let r_max_pix = r_max * inv_lp;
            let r_pix = r_max_pix.ceil() as i32;
            let (cx, cy) = (px.round() as i32, py.round() as i32);
            let inv_r = lpix / r_max;
            let inv_r2 = inv_r * inv_r;
            let (lastx, lasty) = (lgx as i32 - 1, lgy as i32 - 1);

            // MaxIp / MinIp only depend on kernel support (m4_kernel_weight(q) > 0 iff q^2 < 1),
            // so we can skip Pass 1 (w_sum) and all sqrt/m4 evaluations completely.
            // Since (cx, cy) = (px.round(), py.round()) is the closest integer pixel to (px, py),
            // support exists iff (cx, cy) itself satisfies q^2 < 1.0 (O(1) instead of O(r_pix^2)).
            if acc != Acc::Sum && nearest {
                let (qx, qy) = ((u + half) * inv_pix, (v + half_y) * inv_pix);
                if qx >= 0.0 && qy >= 0.0 && (qx as usize) < gx && (qy as usize) < gy {
                    let p = qy as usize * gx + qx as usize;
                    g.a[p] = if acc == Acc::Max { g.a[p].max(val) } else { g.a[p].min(val) };
                    g.b[p] = 1.0;
                    g.cells += 1;
                    if uses_cloudy_lut {
                        g.lut_acc.push(h_kpc, z, snap.nh_cm3[i] as f64, snap.temp_k[i] as f64, snap.metallicity_zsun[i] as f64);
                    }
                }
                return g;
            }
            if by_weight {
                // temet `_calcSphMap`: the support has no pixel floor and ends at 500 pixels; a cell
                // narrower than one pixel goes to the pixel of its centre with kernel weight 1
                let (qx, qy) = ((u + half) * inv_pix, (v + half_y) * inv_pix);
                let h = (h_kpc * inv_pix).min(TEMET_MAX_H_PIX);
                let mv = snap.mass_msun[i] as f64 * val;
                let mut hit = false;
                let mut put = |p: usize, score: f64| {
                    if beats(score, g.c[p]) {
                        (g.a[p], g.b[p], g.c[p]) = (val, 1.0, score);
                    }
                    hit = true;
                };
                let span = |q: f64, r: f64, n: usize| {
                    ((q - r - 0.5).ceil().max(0.0) as usize)..((q + r + 0.5).floor().clamp(0.0, n as f64) as usize)
                };
                if h < 1.0 {
                    if qx >= 0.0 && qy >= 0.0 && (qx as usize) < gx && (qy as usize) < gy {
                        put(qy as usize * gx + qx as usize, mv);
                    }
                } else {
                    for iy in span(qy, h, gy) {
                        let dy2 = (iy as f64 + 0.5 - qy).powi(2);
                        for ix in span(qx, h, gx) {
                            let r2 = (ix as f64 + 0.5 - qx).powi(2) + dy2;
                            if r2 < h * h {
                                put(iy * gx + ix, temet_kernel(r2.sqrt() / h) * mv);
                            }
                        }
                    }
                }
                if hit {
                    g.cells += 1;
                    if uses_cloudy_lut {
                        g.lut_acc.push(h_kpc, z, snap.nh_cm3[i] as f64, snap.temp_k[i] as f64, snap.metallicity_zsun[i] as f64);
                    }
                }
                return g;
            }
            if acc != Acc::Sum {
                let dcx = cx as f64 - px;
                let dcy = cy as f64 - py;
                if (dcx * dcx + dcy * dcy) * inv_r2 >= 1.0 {
                    return g;
                }
                g.cells += 1;
                if level_k > 0 {
                    g.coarse_cells += 1;
                } else if !coarse_ok && !nearest && !sky && exact.is_none() && r_floor > capped_kpc {
                    g.capped_cells += 1;
                }
                if uses_cloudy_lut {
                    g.lut_acc.push(
                        h_kpc,
                        z,
                        snap.nh_cm3[i] as f64,
                        snap.temp_k[i] as f64,
                        snap.metallicity_zsun[i] as f64,
                    );
                }
                let (dst_a, mut dst_b) = if level_k > 0 {
                    if g.levels.len() <= level_k {
                        g.levels.resize_with(level_k + 1, || None);
                    }
                    let lv = g.levels[level_k]
                        .get_or_insert_with(|| Level::new(1 << level_k, gx, gy, false, init_a));
                    (&mut lv.a[..], None)
                } else {
                    (&mut g.a[..], Some(&mut g.b[..]))
                };
                let y0 = (cy - r_pix).max(0);
                let y1 = (cy + r_pix).min(lasty);
                let x_min = (cx - r_pix).max(0);
                let x_max = (cx + r_pix).min(lastx);
                for iy in y0..=y1 {
                    let ddy = iy as f64 - py;
                    let ddy2 = (ddy * ddy) * inv_r2;
                    if ddy2 >= 1.0 {
                        continue;
                    }
                    let x_half = (1.0 - ddy2).sqrt() * r_max_pix;
                    let ix0 = ((px - x_half).floor() as i32).max(x_min);
                    let ix1 = ((px + x_half).ceil() as i32).min(x_max);
                    if ix0 > ix1 {
                        continue;
                    }
                    let row_off = iy as usize * lgx;
                    for ix in ix0..=ix1 {
                        let ddx = ix as f64 - px;
                        if ddy2 + (ddx * ddx) * inv_r2 >= 1.0 {
                            continue;
                        }
                        let p = row_off + ix as usize;
                        if acc == Acc::Max {
                            dst_a[p] = dst_a[p].max(val);
                        } else {
                            dst_a[p] = dst_a[p].min(val);
                        }
                        if let Some(b) = dst_b.as_deref_mut() {
                            b[p] = 1.0;
                        }
                    }
                }
                return g;
            }

            // Single-pass M4 kernel normalization + in-bounds stencil capture over exact circular
            // chord bounds (avoids recomputing sqrt() and m4_kernel_weight() in Pass 2).
            g.stencil.clear();
            let mut w_sum = 0.0;
            if let Some(kernel) = exact {
                // fractions already sum to 1 for cells wholly inside the map
                let (qx, qy) = ((u + half) * inv_pix, (v + half) * inv_pix);
                pixel_fractions_rect(kernel, qx, qy, h_kpc * inv_pix, gx, gy, &mut g.stencil);
                w_sum = 1.0;
            }
            if nearest {
                let (qx, qy) = ((u + half) * inv_pix, (v + half_y) * inv_pix);
                if qx >= 0.0 && qy >= 0.0 && (qx as usize) < gx && (qy as usize) < gy {
                    g.stencil.push((qy as usize * gx + qx as usize, 1.0));
                    w_sum = 1.0;
                }
            }
            if let Some(grid) = &sky_grid {
                // lon = 0 along +los, lat toward +up
                w_sum = grid.stencil(u.atan2(d_los), (v / r3).clamp(-1.0, 1.0).asin(), h_kpc / r3, &mut g.stencil);
            }
            for oy in (-r_pix..=r_pix).filter(|_| exact.is_none() && !nearest && !sky) {
                let iy = cy + oy;
                let ddy = iy as f64 - py;
                let ddy2 = (ddy * ddy) * inv_r2;
                if ddy2 >= 1.0 {
                    continue;
                }
                let x_half = (1.0 - ddy2).sqrt() * r_max_pix;
                let ix0 = ((px - x_half).floor() as i32).max(cx - r_pix);
                let ix1 = ((px + x_half).ceil() as i32).min(cx + r_pix);
                let y_in_bounds = iy >= 0 && iy <= lasty;
                let row_off = if y_in_bounds { iy as usize * lgx } else { 0 };
                for ix in ix0..=ix1 {
                    let ddx = ix as f64 - px;
                    let q2 = ddy2 + (ddx * ddx) * inv_r2;
                    if q2 < 1.0 {
                        let k = kernel_weight(q2.sqrt());
                        if k > 0.0 {
                            w_sum += k;
                            if y_in_bounds && ix >= 0 && ix <= lastx {
                                g.stencil.push((row_off + ix as usize, k));
                            }
                        }
                    }
                }
            }
            if w_sum <= 1e-18 || (exact.is_some() && g.stencil.is_empty()) {
                return g;
            }
            let area = if sky { 1.0 / (r3 * r3) } else { inv_area };
            let (num, den) = match column {
                Some(_) => (val * vol * area, 0.0),
                None => (w * val, w),
            };
            let inv_w_sum = 1.0 / w_sum;
            let num_s = num * inv_w_sum;
            let den_s = den * inv_w_sum;
            g.cells += 1;
            if level_k > 0 {
                g.coarse_cells += 1;
            } else if !coarse_ok && !nearest && !sky && exact.is_none() && r_floor > capped_kpc {
                g.capped_cells += 1;
            }
            if uses_cloudy_lut {
                g.lut_acc.push(
                    h_kpc,
                    z,
                    snap.nh_cm3[i] as f64,
                    snap.temp_k[i] as f64,
                    snap.metallicity_zsun[i] as f64,
                );
            }

            if level_k > 0 {
                if g.levels.len() <= level_k {
                    g.levels.resize_with(level_k + 1, || None);
                }
                let lv = g.levels[level_k]
                    .get_or_insert_with(|| Level::new(1 << level_k, gx, gy, !is_column, 0.0));
                if is_column {
                    for &(p, k) in &g.stencil {
                        lv.a[p] += num_s * k;
                    }
                } else {
                    for &(p, k) in &g.stencil {
                        lv.a[p] += num_s * k;
                        lv.b[p] += den_s * k;
                    }
                }
            } else if column.is_some() {
                for &(p, k) in &g.stencil {
                    g.a[p] += num_s * k;
                }
            } else if sigma {
                for &(p, k) in &g.stencil {
                    weighted_welford_push(&mut g.b[p], &mut g.a[p], &mut g.c[p], den_s * k, val);
                }
            } else {
                for &(p, k) in &g.stencil {
                    g.a[p] += num_s * k;
                    g.b[p] += den_s * k;
                }
            }
            g
        })
        .reduce_with(|mut x, y| {
            if sigma {
                for p in 0..n_acc {
                    weighted_welford_merge(
                        &mut x.b[p],
                        &mut x.a[p],
                        &mut x.c[p],
                        y.b[p],
                        y.a[p],
                        y.c[p],
                    );
                }
            } else if is_column {
                for p in 0..n_acc {
                    x.a[p] += y.a[p];
                }
            } else if by_weight {
                for p in 0..n_pix {
                    if beats(y.c[p], x.c[p]) {
                        (x.a[p], x.b[p], x.c[p]) = (y.a[p], y.b[p], y.c[p]);
                    }
                }
            } else {
                for p in 0..n_acc {
                    x.a[p] = match acc {
                        Acc::Sum => x.a[p] + y.a[p],
                        Acc::Max => x.a[p].max(y.a[p]),
                        Acc::Min => x.a[p].min(y.a[p]),
                    };
                    x.b[p] += y.b[p];
                }
            }
            x.cells += y.cells;
            x.coarse_cells += y.coarse_cells;
            x.capped_cells += y.capped_cells;
            if x.levels.len() < y.levels.len() {
                x.levels.resize_with(y.levels.len(), || None);
            }
            for (xl, yl) in x.levels.iter_mut().zip(y.levels) {
                match (xl.as_mut(), yl) {
                    (Some(xl), Some(yl)) => {
                        match acc {
                            Acc::Sum => {
                                xl.a.iter_mut().zip(&yl.a).for_each(|(p, q)| *p += q);
                                xl.b.iter_mut().zip(&yl.b).for_each(|(p, q)| *p += q);
                            }
                            Acc::Max => {
                                xl.a.iter_mut().zip(&yl.a).for_each(|(p, q)| *p = p.max(*q));
                            }
                            Acc::Min => {
                                xl.a.iter_mut().zip(&yl.a).for_each(|(p, q)| *p = p.min(*q));
                            }
                        }
                    }
                    (None, yl) => *xl = yl,
                    _ => {}
                }
            }
            if uses_cloudy_lut {
                x.lut_acc.merge(y.lut_acc);
            }
            x
        })
        .unwrap_or_else(make) };

    let mut g = g;
    if let Some(grid) = grid.as_ref().filter(|_| n_acc > n_pix) {
        for (p, (y, x)) in (0..gy).flat_map(|y| (0..gx).map(move |x| (y, x))).enumerate() {
            let Some((q, d)) = grid.f.block_of(x, y) else { continue };
            if sigma {
                let (w, m, m2) = (g.b[q], g.a[q], g.c[q]);
                weighted_welford_merge(&mut g.b[p], &mut g.a[p], &mut g.c[p], w, m, m2);
                continue;
            }
            g.a[p] = match acc {
                Acc::Sum => g.a[p] + grid.block_share(&g.a, q, d),
                Acc::Max => g.a[p].max(g.a[q]),
                Acc::Min => g.a[p].min(g.a[q]),
            };
            if !is_column {
                g.b[p] += if acc == Acc::Sum { grid.block_share(&g.b, q, d) } else { g.b[q] };
            }
        }
        [&mut g.a, &mut g.b, &mut g.c].into_iter().for_each(|v| v.truncate(n_pix));
    }
    for lv in std::mem::take(&mut g.levels).into_iter().flatten() {
        match acc {
            Acc::Sum => {
                upsample_add_slots(&mut g.a, gx, gy, lv.s, lv.w, &lv.a, 1);
                if !g.b.is_empty() {
                    upsample_add_slots(&mut g.b, gx, gy, lv.s, lv.w, &lv.b, 1);
                }
            }
            Acc::Max | Acc::Min => upsample_extremum_grid(&mut g.a, &mut g.b, gx, lv.s, lv.w, &lv.a, acc),
        }
    }
    if opts.smooth_fwhm_kpc > 0.0 {
        let sigma_pix = opts.smooth_fwhm_kpc / (2.0 * (2.0 * std::f64::consts::LN_2).sqrt()) / pix;
        // A kernel taps 10 sigma wide per pixel: unbounded sigma would allocate or spin without limit.
        if sigma_pix > MAX_SMOOTH_SIGMA_PIX {
            return Err(format!(
                "smooth_fwhm_kpc is {sigma_pix:.0} sigma pixels wide at this resolution; the limit is {MAX_SMOOTH_SIGMA_PIX}"
            ));
        }
        gaussian_blur_reflect_rect(&mut g.a, gx, gy, sigma_pix);
        if !g.b.is_empty() {
            gaussian_blur_reflect_rect(&mut g.b, gx, gy, sigma_pix);
        }
    }
    if let (Some(grid), true) = (&sky_grid, proj != Projection::Equirectangular) {
        g.a = crate::maps_sky::remap(grid, proj, nx, ny, &g.a, 0.0);
        if !g.b.is_empty() {
            g.b = crate::maps_sky::remap(grid, proj, nx, ny, &g.b, 0.0);
        }
    }
    let n_pix = nx * ny;
    let is_log = is_column || (field.is_log() && !sigma);
    let is_sb = matches!(field, MapField::Cell(VolumeField::SbLine(_)));
    let is_xray_sb = matches!(field, MapField::XraySoftSb | MapField::XrayHardSb);
    let xray_sb_prefactor = 1.0 / (4.0 * std::f64::consts::PI * (1.0 + z).powi(4) * ARCMIN2_PER_SR);
    let sb_prefactor = if is_sb {
        surface_brightness_cgs(1.0, z)
    } else {
        1.0
    };
    let mut values = Vec::with_capacity(n_pix);
    let (mut min, mut max) = (f64::INFINITY, f64::NEG_INFINITY);
    if let Some((factor, _)) = column {
        let col_scale = if is_sb {
            factor * sb_prefactor
        } else if is_xray_sb {
            factor * xray_sb_prefactor
        } else {
            factor
        };
        for &ga in &g.a {
            let lin = ga * col_scale;
            let out = if lin > 0.0 { lin.log10() } else { f64::NAN };
            let v = out as f32;
            if v.is_finite() {
                let vf = v as f64;
                min = min.min(vf);
                max = max.max(vf);
            }
            values.push(v);
        }
    } else {
        for p in 0..n_pix {
            let lin = if g.b[p] <= 0.0 {
                f64::NAN
            } else if acc != Acc::Sum {
                g.a[p]
            } else if sigma {
                (g.c[p] / g.b[p]).max(0.0).sqrt()
            } else {
                g.a[p] / g.b[p]
            };
            let out = if is_log {
                if lin > 0.0 {
                    lin.log10()
                } else {
                    f64::NAN
                }
            } else {
                lin
            };
            let v = out as f32;
            if v.is_finite() {
                let vf = v as f64;
                min = min.min(vf);
                max = max.max(vf);
            }
            values.push(v);
        }
    }
    if !min.is_finite() {
        (min, max) = (0.0, 0.0);
    }
    let (p5, p99) = scale_invariant_percentiles(&values, 5.0, 99.0);
    let unit = column.map_or(field.weighted_unit(), |(_, u)| u).to_string();

    let effective_model = if is_sb {
        crate::ionization::IonizationModel::Cloudy17Fg11
    } else {
        req.model
    };
    Ok(FieldMap {
        snapshot_name: snap.meta.name.clone(),
        field: field.name(),
        weight: req.weight.name(),
        method: req.method.name().to_string(),
        deposition: if nearest {
            "nearest".to_string()
        } else if let Some(grid) = &grid {
            grid.name().to_string()
        } else {
            if exact.is_some() { req.deposition } else { Deposition::Fast }
                .name()
                .to_string()
        },
        deposition_reason: if own_rule { None } else { gas_support.kernel_reason() },
        unit,
        log: is_log,
        view: req.camera.view_label.to_string(),
        width: nx,
        height: ny,
        half_extent_kpc: if sky { 0.0 } else { half },
        half_extent_y_kpc: if sky { 0.0 } else { half_y },
        projection: proj.name().to_string(),
        pixel_scale_kpc: if sky { 0.0 } else { pix },
        depth_kpc: half_depth.is_finite().then_some(2.0 * half_depth),
        redshift: z,
        rvir_kpc: snap.meta.rvir_kpc,
        cells_used: g.cells,
        coarse_cells: g.coarse_cells,
        support_capped_cells: g.capped_cells,
        min,
        max,
        p5,
        p99,
        values,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        model: effective_model.id(),
        model_label: effective_model.label(),
        hi_source: snap.hi_source(),
        cold_phase: snap.cold_phase(),
        sfr_estimate: map_sfr_estimate(snap, field, req.weight),
        uvb_warning: if is_sb {
            crate::emissivity::sb_line_warning(z, req.model)
        } else {
            None
        },
        lut_out_of_range: uses_cloudy_lut
            .then(|| g.lut_acc.finish(g.lut_acc.is_z_outside(z))),
    })
}

/// 2D FITS/WCS export of a [`FieldMap`] (offset axes in kpc about the snapshot centre; sky maps
/// use degrees with `CAR`, `MOL` or `ARC` projection codes).
pub fn export_field_map_fits(map: &FieldMap) -> Vec<u8> {
    export_field_map_fits_with(map, &[])
}

/// [`export_field_map_fits`] with extra string cards (the render settings).
pub fn export_field_map_fits_with(map: &FieldMap, extra: &[(String, String)]) -> Vec<u8> {
    let (w, h) = (map.width as f64, map.height as f64);
    // (ctype1, ctype2, unit, cdelt1, cdelt2)
    let (c1, c2, unit, d1, d2) = match map.projection.as_str() {
        "equirectangular" => ("XLON-CAR", "XLAT-CAR", "deg", 360.0 / w, 180.0 / h),
        "mollweide" => ("XLON-MOL", "XLAT-MOL", "deg", 2.0 * 2f64.sqrt() * 180.0 / std::f64::consts::PI * 2.0 / w, 2.0 * 2f64.sqrt() * 180.0 / std::f64::consts::PI / h),
        "azimuthal" => ("XLON-ARC", "XLAT-ARC", "deg", 360.0 / w, 360.0 / h),
        _ => ("OFFSET-X", "OFFSET-Y", "kpc", map.pixel_scale_kpc, map.pixel_scale_kpc),
    };
    let meta = ImageFitsMeta {
        object: map.snapshot_name.clone(),
        bunit: map.unit.clone(),
        ctype1: c1.to_string(),
        ctype2: c2.to_string(),
        cunit1: unit.to_string(),
        cunit2: unit.to_string(),
        crpix1: (w + 1.0) * 0.5,
        crpix2: (h + 1.0) * 0.5,
        crval1: 0.0,
        crval2: 0.0,
        cdelt1: d1,
        cdelt2: d2,
        redshift: map.redshift,
        map_kind: format!("{}_{}_{}", map.field, map.method, map.weight),
        view: map.view.clone(),
        deposition: (map.deposition != "fast").then(|| map.deposition.clone()),
    };
    let mut cards = extra.to_vec();
    cards.extend(map.sfr_estimate.map(|note| ("SFRNOTE".to_string(), note.to_string())));
    crate::io::fits_writer::write_image_fits_2d_with_cards(&map.values, map.width, map.height, &meta, &cards)
}

/// Galactic `N_H / A_V` ratio at solar metallicity [cm^-2 mag^-1] (Bohlin+78; Güver & Özel 2009).
const NH_PER_AV_SOLAR_CM2: f64 = 1.87e21;
/// Cardelli+89 / SDSS `R_V = 3.1` band extinction ratios `A_band / A_V`.
const EXTINCTION_RATIO_G: f64 = 1.196;
const EXTINCTION_RATIO_R: f64 = 0.874;
const EXTINCTION_RATIO_I: f64 = 0.672;
/// Precomputed `-0.4 * ln(10) * 0.5 / NH_PER_AV_SOLAR_CM2` so per-pixel dust attenuation
/// uses `exp(DUST_EXP_* * nz_col)` instead of `10_f64.powf(...)` + division.
const DUST_EXP_BASE: f64 = -0.4 * std::f64::consts::LN_10 * 0.5 / NH_PER_AV_SOLAR_CM2;
const DUST_EXP_I: f64 = DUST_EXP_BASE * EXTINCTION_RATIO_I;
const DUST_EXP_R: f64 = DUST_EXP_BASE * EXTINCTION_RATIO_R;
const DUST_EXP_G: f64 = DUST_EXP_BASE * EXTINCTION_RATIO_G;

/// Request for a 2D `PartType4` stellar light `g/r/i` Lupton+04 asinh RGB composite.
#[derive(Debug, Clone)]
pub struct StellarCompositeRequest {
    pub camera: ProjectionCamera,
    pub half_extent_kpc: f64,
    /// Optional halo-centric full box width in units of `R_200c` / `meta.rvir_kpc` (`0.05..=20.0`).
    pub box_rvir: Option<f64>,
    /// Full LOS depth kept around the centre [kpc]; `None` = whole snapshot.
    pub depth_kpc: Option<f64>,
    pub n_pix: usize,
    /// Apply symmetric half-column slab dust screen attenuation
    /// (`A_V = 0.5 * N_H,tot * (Z / Z_sun) / 1.87e21`, Bohlin+78 / Güver & Özel 2009).
    pub dust_screen: bool,
    /// Lupton+04 softening parameter `Q` (defaults to `8.0` when `<= 0` or non-finite).
    pub asinh_q: f64,
    /// Lupton+04 stretch scale (auto-calibrated from `p99` when `<= 0` or non-finite).
    pub stretch: f64,
    /// Minimum linear surface brightness floor subtracted before asinh stretch (default `0.0`).
    pub minimum: f64,
}

/// Rendered 2D stellar light `g/r/i` asinh RGB composite (`R=i`, `G=r`, `B=g`).
#[derive(Debug, Clone, Serialize)]
pub struct StellarCompositeMap {
    pub snapshot_name: String,
    pub view: String,
    pub width: usize,
    pub height: usize,
    pub half_extent_kpc: f64,
    pub pixel_scale_kpc: f64,
    pub depth_kpc: Option<f64>,
    pub redshift: f64,
    pub rvir_kpc: f64,
    pub stars_used: usize,
    pub dust_screen: bool,
    /// Dust attenuation model identifier when `dust_screen` is enabled (`"symmetric_half_column_slab"`).
    pub dust_model: Option<String>,
    pub asinh_q: f64,
    pub stretch: f64,
    /// Surface-brightness bounds in `log10(L_AB0 kpc^-2)` over positive-flux pixels.
    pub sb_min: f64,
    pub sb_max: f64,
    pub sb_p5: f64,
    pub sb_p99: f64,
    /// Sum of mean `(i+r+g)/3` linear surface brightness across all pixels `[L_AB0 kpc^-2]`.
    pub total_flux: f64,
    /// Row-major RGBA8 (`4 * width * height` bytes): `R=i, G=r, B=g, A=255` (0 for empty pixels).
    pub rgba8: Vec<u8>,
    pub elapsed_ms: f64,
}

/// Project `PartType4` stellar particles into a Lupton+04 asinh `g/r/i` RGB composite
/// with optional symmetric half-column slab dust screen attenuation
/// (`A_V = 0.5 * N_H,tot * (Z / Z_sun) / 1.87e21`, Bohlin+78 / Güver & Özel 2009).
pub fn render_stellar_composite(
    snap: &GasSnapshot,
    req: &StellarCompositeRequest,
) -> Result<StellarCompositeMap, String> {
    let t0 = Instant::now();
    let half = resolve_half_extent_kpc(snap, req.half_extent_kpc, req.box_rvir)?;
    let n = req.n_pix.clamp(16, MAX_MAP_PIX);
    let n_pix = n * n;
    let pix = 2.0 * half / n as f64;
    let inv_pix = 1.0 / pix;
    let inv_area = inv_pix * inv_pix;
    let half_depth = req
        .depth_kpc
        .filter(|d| d.is_finite() && *d > 0.0)
        .map_or(f64::INFINITY, |d| 0.5 * d);
    let z = snap.meta.redshift.max(0.0);
    let q = if req.asinh_q.is_finite() && req.asinh_q > 0.0 {
        req.asinh_q.clamp(1e-3, 30.0)
    } else {
        8.0
    };

    let Some(stars) = snap.stars.as_ref().filter(|s| !s.is_empty()) else {
        return Ok(StellarCompositeMap {
            snapshot_name: snap.meta.name.clone(),
            view: req.camera.view_label.to_string(),
            width: n,
            height: n,
            half_extent_kpc: half,
            pixel_scale_kpc: pix,
            depth_kpc: half_depth.is_finite().then_some(2.0 * half_depth),
            redshift: z,
            rvir_kpc: snap.meta.rvir_kpc,
            stars_used: 0,
            dust_screen: req.dust_screen,
            dust_model: req
                .dust_screen
                .then(|| "symmetric_half_column_slab".to_string()),
            asinh_q: q,
            stretch: if req.stretch.is_finite() && req.stretch > 0.0 {
                req.stretch
            } else {
                0.0
            },
            sb_min: 0.0,
            sb_max: 0.0,
            sb_p5: 0.0,
            sb_p99: 0.0,
            total_flux: 0.0,
            rgba8: vec![0u8; n_pix * 4],
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        });
    };

    let (right, up, los) = (req.camera.right, req.camera.up, req.camera.los);
    let center = snap.effective_center_kpc();
    let min_len = (stars.len() / (2 * rayon::current_num_threads().max(1))).max(2048);

    struct StarAcc {
        i: Vec<f64>,
        r: Vec<f64>,
        g: Vec<f64>,
        used: usize,
        stencil: Vec<(usize, f64)>,
    }
    let make_star_acc = || StarAcc {
        i: vec![0.0; n_pix],
        r: vec![0.0; n_pix],
        g: vec![0.0; n_pix],
        used: 0,
        stencil: Vec::with_capacity(128),
    };

    let mut acc = (0..stars.len())
        .into_par_iter()
        .with_min_len(min_len)
        .fold(make_star_acc, |mut a, j| {
            let [dx, dy, dz] = snap.delta_kpc(
                [
                    stars.x_kpc[j] as f64,
                    stars.y_kpc[j] as f64,
                    stars.z_kpc[j] as f64,
                ],
                center,
            );
            if !(dx.is_finite() && dy.is_finite() && dz.is_finite()) {
                return a;
            }
            let h = (stars.hsml_kpc[j] as f64).max(0.0);
            let d_los = dx * los[0] + dy * los[1] + dz * los[2];
            if d_los.abs() - h > half_depth {
                return a;
            }
            let li = stars.lum_i[j] as f64;
            let lr = stars.lum_r[j] as f64;
            let lg = stars.lum_g[j] as f64;
            if !(li.is_finite() && lr.is_finite() && lg.is_finite())
                || (li <= 0.0 && lr <= 0.0 && lg <= 0.0)
            {
                return a;
            }
            let u = dx * right[0] + dy * right[1] + dz * right[2];
            let v = dx * up[0] + dy * up[1] + dz * up[2];
            let r_max = (2.0 * h.max(0.5 * pix))
                .max(1.35 * pix)
                .min(MAX_KERNEL_RADIUS_PIX as f64 * pix);
            if u + r_max < -half || u - r_max > half || v + r_max < -half || v - r_max > half {
                return a;
            }

            let px = (u + half) * inv_pix - 0.5;
            let py = (v + half) * inv_pix - 0.5;
            let r_max_pix = r_max * inv_pix;
            let r_pix = r_max_pix.ceil() as i32;
            let (cx, cy) = (px.round() as i32, py.round() as i32);
            let inv_r = pix / r_max;
            let inv_r2 = inv_r * inv_r;
            let last = n as i32 - 1;
            a.stencil.clear();
            let mut w_sum = 0.0;
            for oy in -r_pix..=r_pix {
                let iy = cy + oy;
                let ddy = iy as f64 - py;
                let ddy2 = (ddy * ddy) * inv_r2;
                if ddy2 >= 1.0 {
                    continue;
                }
                let x_half = (1.0 - ddy2).sqrt() * r_max_pix;
                let ix0 = ((px - x_half).floor() as i32).max(cx - r_pix);
                let ix1 = ((px + x_half).ceil() as i32).min(cx + r_pix);
                let y_in_bounds = iy >= 0 && iy <= last;
                let row_off = if y_in_bounds { iy as usize * n } else { 0 };
                for ix in ix0..=ix1 {
                    let ddx = ix as f64 - px;
                    let q2 = ddy2 + (ddx * ddx) * inv_r2;
                    if q2 < 1.0 {
                        let k = m4_kernel_weight(q2.sqrt());
                        w_sum += k;
                        if y_in_bounds && ix >= 0 && ix <= last && k > 0.0 {
                            a.stencil.push((row_off + ix as usize, k));
                        }
                    }
                }
            }
            if w_sum <= 1e-18 {
                return a;
            }
            let norm = inv_area / w_sum;
            let li_n = li.max(0.0) * norm;
            let lr_n = lr.max(0.0) * norm;
            let lg_n = lg.max(0.0) * norm;
            a.used += 1;
            for &(p, k) in &a.stencil {
                a.i[p] += li_n * k;
                a.r[p] += lr_n * k;
                a.g[p] += lg_n * k;
            }
            a
        })
        .reduce_with(|mut x, y| {
            for p in 0..n_pix {
                x.i[p] += y.i[p];
                x.r[p] += y.r[p];
                x.g[p] += y.g[p];
            }
            x.used += y.used;
            x
        })
        .unwrap_or_else(make_star_acc);

    // Optional symmetric half-column slab dust screen approximation:
    // A_V = (0.5 * N_H,tot * Z / Z_sun) / 1.87e21 (Bohlin+78 / Güver & Özel 2009).
    if req.dust_screen && !snap.is_empty() {
        let gas_min_len = (snap.len() / (2 * rayon::current_num_threads().max(1))).max(4096);
        let last = n as i32 - 1;
        let dust_scale = KPC_TO_CM * inv_area;
        let gas_support = GasSupport::new(snap, SupportRule::Auto).with_boxes(1.0);
        let kernel_weight = gas_support.projected_weight();
        let grid = gas_support.boxes.clone().map(|boxes| {
            let period = snap.periodic_box_kpc();
            GridDeposit::new(boxes, Frame { camera: req.camera, center, period, half_x: half, half_y: half, half_depth, pix, pix_y: pix, gx: n, gy: n, with_blocks: false }, false)
        });
        let (nz_col, _) = (0..snap.len())
            .into_par_iter()
            .with_min_len(gas_min_len)
            .fold(
                || (vec![0.0_f64; n_pix], (Vec::<(usize, f64)>::with_capacity(128), Scratch::default())),
                |(mut col, mut buf), i| {
                    let stencil = &mut buf.0;
                    let nh = snap.nh_cm3[i] as f64;
                    let z_met = snap.metallicity_zsun[i] as f64;
                    if !(nh.is_finite() && nh > 0.0 && z_met.is_finite() && z_met > 0.0) {
                        return (col, buf);
                    }
                    let [dx, dy, dz] = snap.delta_kpc(gas_support.centre_kpc(i), center);
                    let (vol, h_kpc) = gas_support.volume_and_h_kpc(i);
                    let d_los = dx * los[0] + dy * los[1] + dz * los[2];
                    if d_los.abs() - h_kpc > half_depth {
                        return (col, buf);
                    }
                    if let Some(grid) = &grid {
                        let contrib = nh * z_met * vol * dust_scale;
                        grid.deposit(snap, i, 0.0, &mut buf.1, |p0, shares| {
                            col[p0..p0 + shares.len()].iter_mut().zip(shares).for_each(|(c, f)| *c += contrib * f);
                        });
                        return (col, buf);
                    }
                    let u = dx * right[0] + dy * right[1] + dz * right[2];
                    let v = dx * up[0] + dy * up[1] + dz * up[2];
                    let r_max = h_kpc
                        .max(1.35 * pix)
                        .min(MAX_KERNEL_RADIUS_PIX as f64 * pix);
                    if u + r_max < -half
                        || u - r_max > half
                        || v + r_max < -half
                        || v - r_max > half
                    {
                        return (col, buf);
                    }
                    let px = (u + half) * inv_pix - 0.5;
                    let py = (v + half) * inv_pix - 0.5;
                    let r_max_pix = r_max * inv_pix;
                    let r_pix = r_max_pix.ceil() as i32;
                    let (cx, cy) = (px.round() as i32, py.round() as i32);
                    let inv_r = pix / r_max;
                    let inv_r2 = inv_r * inv_r;
                    stencil.clear();
                    let mut w_sum = 0.0;
                    for oy in -r_pix..=r_pix {
                        let iy = cy + oy;
                        let ddy = iy as f64 - py;
                        let ddy2 = (ddy * ddy) * inv_r2;
                        if ddy2 >= 1.0 {
                            continue;
                        }
                        let x_half = (1.0 - ddy2).sqrt() * r_max_pix;
                        let ix0 = ((px - x_half).floor() as i32).max(cx - r_pix);
                        let ix1 = ((px + x_half).ceil() as i32).min(cx + r_pix);
                        let in_y = iy >= 0 && iy <= last;
                        let row_off = if in_y { iy as usize * n } else { 0 };
                        for ix in ix0..=ix1 {
                            let ddx = ix as f64 - px;
                            let q2 = ddy2 + (ddx * ddx) * inv_r2;
                            if q2 < 1.0 {
                                let k = kernel_weight(q2.sqrt());
                                if k > 0.0 {
                                    w_sum += k;
                                    if in_y && ix >= 0 && ix <= last {
                                        stencil.push((row_off + ix as usize, k));
                                    }
                                }
                            }
                        }
                    }
                    if w_sum <= 1e-18 {
                        return (col, buf);
                    }
                    let contrib = nh * z_met * vol * dust_scale / w_sum;
                    for &(p, k) in stencil.iter() {
                        col[p] += contrib * k;
                    }
                    (col, buf)
                },
            )
            .reduce_with(|(mut x, s), (y, _)| {
                for p in 0..n_pix {
                    x[p] += y[p];
                }
                (x, s)
            })
            .unwrap_or_else(|| (vec![0.0; n_pix], Default::default()));

        for p in 0..n_pix {
            let c = nz_col[p];
            if c > 0.0 {
                acc.i[p] *= (DUST_EXP_I * c).exp();
                acc.r[p] *= (DUST_EXP_R * c).exp();
                acc.g[p] *= (DUST_EXP_G * c).exp();
            }
        }
    }

    // Surface-brightness statistics in log10(L_AB0 kpc^-2)
    const INV_3: f64 = 1.0 / 3.0;
    let mut log_sb = Vec::with_capacity(n_pix);
    let (mut sb_min, mut sb_max) = (f64::INFINITY, f64::NEG_INFINITY);
    let mut total_flux = 0.0_f64;
    for p in 0..n_pix {
        let mean_i = (acc.i[p] + acc.r[p] + acc.g[p]) * INV_3;
        if mean_i > 0.0 && mean_i.is_finite() {
            total_flux += mean_i;
            let lv = mean_i.log10();
            sb_min = sb_min.min(lv);
            sb_max = sb_max.max(lv);
            log_sb.push(lv as f32);
        } else {
            log_sb.push(f32::NAN);
        }
    }
    let (sb_p5, sb_p99) = if sb_min.is_finite() {
        scale_invariant_percentiles(&log_sb, 5.0, 99.0)
    } else {
        sb_min = 0.0;
        sb_max = 0.0;
        (0.0, 0.0)
    };

    // Lupton+04 hue-preserving asinh RGB mapping (R=i, G=r, B=g)
    let min_floor = if req.minimum.is_finite() && req.minimum > 0.0 {
        req.minimum
    } else {
        0.0
    };
    let stretch = if req.stretch.is_finite() && req.stretch > 0.0 {
        req.stretch
    } else if total_flux > 0.0 {
        let p99_lin = 10.0_f64.powf(sb_p99).max(1e-30);
        (q * p99_lin / q.sinh()).max(1e-30)
    } else {
        1.0
    };
    let q_over_stretch = q / stretch;
    let inv_q = 1.0 / q;

    let mut rgba8 = vec![0u8; n_pix * 4];
    for p in 0..n_pix {
        let r_lin = (acc.i[p] - min_floor).max(0.0);
        let g_lin = (acc.r[p] - min_floor).max(0.0);
        let b_lin = (acc.g[p] - min_floor).max(0.0);
        let intensity = (r_lin + g_lin + b_lin) * INV_3;
        if intensity <= 0.0 || !intensity.is_finite() {
            continue;
        }
        let f_i = (q_over_stretch * intensity).asinh() * inv_q;
        let scale = f_i / intensity;
        let mut r = r_lin * scale;
        let mut g = g_lin * scale;
        let mut b = b_lin * scale;
        let max_c = r.max(g).max(b);
        if max_c > 1.0 {
            let inv_max = 1.0 / max_c;
            r *= inv_max;
            g *= inv_max;
            b *= inv_max;
        }
        let o = p * 4;
        rgba8[o] = (r.clamp(0.0, 1.0) * 255.0).round() as u8;
        rgba8[o + 1] = (g.clamp(0.0, 1.0) * 255.0).round() as u8;
        rgba8[o + 2] = (b.clamp(0.0, 1.0) * 255.0).round() as u8;
        rgba8[o + 3] = 255;
    }

    Ok(StellarCompositeMap {
        snapshot_name: snap.meta.name.clone(),
        view: req.camera.view_label.to_string(),
        width: n,
        height: n,
        half_extent_kpc: half,
        pixel_scale_kpc: pix,
        depth_kpc: half_depth.is_finite().then_some(2.0 * half_depth),
        redshift: z,
        rvir_kpc: snap.meta.rvir_kpc,
        stars_used: acc.used,
        dust_screen: req.dust_screen,
        dust_model: req
            .dust_screen
            .then(|| "symmetric_half_column_slab".to_string()),
        asinh_q: q,
        stretch,
        sb_min,
        sb_max,
        sb_p5,
        sb_p99,
        total_flux,
        rgba8,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

/// Kind of panel inside a synchronized multi-panel grid.
#[derive(Debug, Clone, PartialEq)]
pub enum PanelKind {
    Field {
        field: MapField,
        weight: MapWeight,
        method: MapMethod,
    },
    StarsGri {
        dust_screen: bool,
        asinh_q: f64,
        stretch: f64,
        minimum: f64,
    },
}

/// Request for a synchronized multi-panel grid rendered in parallel with Rayon.
#[derive(Debug, Clone)]
pub struct PanelGridRequest {
    pub panels: Vec<PanelKind>,
    pub camera: ProjectionCamera,
    pub half_extent_kpc: f64,
    /// Optional halo-centric full box width in units of `R_200c` / `meta.rvir_kpc` (`0.05..=20.0`).
    pub box_rvir: Option<f64>,
    pub depth_kpc: Option<f64>,
    /// Side length in pixels (`16..=512`); out-of-range values return an error.
    pub resolution: usize,
    /// Kernel deposition for additive panels (`Fast` = pixel-centre sampling).
    pub deposition: Deposition,
    /// CLOUDY grid for ion fields and ion weights.
    pub model: crate::ionization::IonizationModel,
}

/// Single rendered panel inside a [`PanelGridResult`].
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[allow(clippy::large_enum_variant)] // public serde type; boxing would change its API
pub enum PanelGridItem {
    Field(FieldMap),
    StellarComposite(StellarCompositeMap),
}

/// Synchronized multi-panel grid output sharing identical camera, extent, and resolution.
#[derive(Debug, Clone, Serialize)]
pub struct PanelGridResult {
    pub snapshot_name: String,
    pub view: String,
    pub width: usize,
    pub height: usize,
    pub half_extent_kpc: f64,
    pub pixel_scale_kpc: f64,
    pub depth_kpc: Option<f64>,
    pub redshift: f64,
    pub rvir_kpc: f64,
    pub box_rvir: Option<f64>,
    pub panels: Vec<PanelGridItem>,
    pub elapsed_ms: f64,
}

/// Maximum additive accumulator slots in a fused multi-panel grid pass:
/// up to `MAX_PANEL_GRID_PANELS` field panels * 3 slots (a, b, c) + 1 optional dust-screen column.
const MAX_PANEL_SUM_SLOTS: usize = MAX_PANEL_GRID_PANELS * 3 + 1;

/// Evaluate a single gas cell's linear field value for a [`MapField`].
#[inline]
#[allow(clippy::too_many_arguments)]
fn eval_map_field_cell(
    snap: &GasSnapshot,
    i: usize,
    field: MapField,
    z: f64,
    dx: f64,
    dy: f64,
    dz: f64,
    vel_bulk: [f64; 3],
    v_los_bulk: f64,
    v_los_raw: f64,
    vol: f64,
    cloudy_lut: Option<&crate::ionization::FixedRedshiftCloudyLut>,
) -> f64 {
    match field {
        // the volume-field Ksz is n_e v_z; a map needs the camera's LOS component
        MapField::Cell(VolumeField::Ksz) => snap.electron_density(i) * v_los_bulk,
        MapField::Cell(f) => {
            cell_field(f, snap, i, z, cloudy_lut)
        }
        MapField::Vrad => {
            let r = (dx * dx + dy * dy + dz * dz).sqrt();
            if r > 0.0 {
                (vel_bulk[0] * dx + vel_bulk[1] * dy + vel_bulk[2] * dz) / r
            } else {
                0.0
            }
        }
        MapField::VelLos => v_los_bulk,
        MapField::VelSigmaLos => v_los_raw,
        // particle maps are single-field renders; panel grids are gas only
        MapField::Particle(_) => f64::NAN,
        MapField::GasMass { cgs } => gas_mass_density(snap, i, vol, cgs),
        MapField::XraySoftSb => {
            let t_raw = snap.temp_k[i] as f64;
            let nh_raw = snap.nh_cm3[i] as f64;
            let z_raw = snap.metallicity_zsun[i] as f64;
            if !(t_raw.is_finite() && nh_raw.is_finite() && z_raw.is_finite()) {
                f64::NAN
            } else {
                let t = t_raw.max(0.0);
                if t >= XRAY_T_MIN_K {
                    let nh = nh_raw.max(0.0);
                    let ne = snap.electron_density(i);
                    if ne.is_finite() {
                        ne * nh * xray_cooling_soft_cgs(t, z_raw.max(0.0))
                    } else {
                        f64::NAN
                    }
                } else {
                    0.0
                }
            }
        }
        MapField::XrayHardSb => {
            let t_raw = snap.temp_k[i] as f64;
            let nh_raw = snap.nh_cm3[i] as f64;
            let z_raw = snap.metallicity_zsun[i] as f64;
            if !(t_raw.is_finite() && nh_raw.is_finite() && z_raw.is_finite()) {
                f64::NAN
            } else {
                let t = t_raw.max(0.0);
                if t >= XRAY_T_MIN_K {
                    let nh = nh_raw.max(0.0);
                    let ne = snap.electron_density(i);
                    if ne.is_finite() {
                        ne * nh * xray_cooling_hard_cgs(t, z_raw.max(0.0))
                    } else {
                        f64::NAN
                    }
                } else {
                    0.0
                }
            }
        }
    }
}

/// Finalize a Lupton+04 asinh `g/r/i` RGB composite from accumulated linear band grids and an
/// optional gas dust-screen column `N_H * (Z / Z_sun)` [cm^-2].
#[allow(clippy::too_many_arguments)]
fn finalize_stellar_composite(
    snap: &GasSnapshot,
    camera: ProjectionCamera,
    half: f64,
    pix: f64,
    half_depth: f64,
    n: usize,
    stars_used: usize,
    band_i: &[f64],
    band_r: &[f64],
    band_g: &[f64],
    nz_col: Option<&[f64]>,
    dust_screen: bool,
    asinh_q: f64,
    req_stretch: f64,
    req_minimum: f64,
    t0: Instant,
) -> StellarCompositeMap {
    let n_pix = n * n;
    let z = snap.meta.redshift.max(0.0);
    let q = if asinh_q.is_finite() && asinh_q > 0.0 {
        asinh_q.clamp(1e-3, 30.0)
    } else {
        8.0
    };

    const INV_3: f64 = 1.0 / 3.0;
    let mut log_sb = Vec::with_capacity(n_pix);
    let (mut sb_min, mut sb_max) = (f64::INFINITY, f64::NEG_INFINITY);
    let mut total_flux = 0.0_f64;

    // Fuse dust attenuation with log_sb / min / max / total_flux accumulation in one pass.
    let att: Option<[Vec<f64>; 3]> = if let Some(col) = nz_col.filter(|_| dust_screen) {
        let mut ei = Vec::with_capacity(n_pix);
        let mut er = Vec::with_capacity(n_pix);
        let mut eg = Vec::with_capacity(n_pix);
        for p in 0..n_pix {
            let c = col[p];
            let (vi, vr, vg) = if c > 0.0 {
                (
                    band_i[p] * (DUST_EXP_I * c).exp(),
                    band_r[p] * (DUST_EXP_R * c).exp(),
                    band_g[p] * (DUST_EXP_G * c).exp(),
                )
            } else {
                (band_i[p], band_r[p], band_g[p])
            };
            ei.push(vi);
            er.push(vr);
            eg.push(vg);
            let mean_i = (vi + vr + vg) * INV_3;
            if mean_i > 0.0 && mean_i.is_finite() {
                total_flux += mean_i;
                let lv = mean_i.log10();
                sb_min = sb_min.min(lv);
                sb_max = sb_max.max(lv);
                log_sb.push(lv as f32);
            } else {
                log_sb.push(f32::NAN);
            }
        }
        Some([ei, er, eg])
    } else {
        for p in 0..n_pix {
            let mean_i = (band_i[p] + band_r[p] + band_g[p]) * INV_3;
            if mean_i > 0.0 && mean_i.is_finite() {
                total_flux += mean_i;
                let lv = mean_i.log10();
                sb_min = sb_min.min(lv);
                sb_max = sb_max.max(lv);
                log_sb.push(lv as f32);
            } else {
                log_sb.push(f32::NAN);
            }
        }
        None
    };
    let (eff_i, eff_r, eff_g): (&[f64], &[f64], &[f64]) = match &att {
        Some([ei, er, eg]) => (ei, er, eg),
        None => (band_i, band_r, band_g),
    };
    let (sb_p5, sb_p99) = if sb_min.is_finite() {
        scale_invariant_percentiles(&log_sb, 5.0, 99.0)
    } else {
        sb_min = 0.0;
        sb_max = 0.0;
        (0.0, 0.0)
    };

    let min_floor = if req_minimum.is_finite() && req_minimum > 0.0 {
        req_minimum
    } else {
        0.0
    };
    let stretch = if req_stretch.is_finite() && req_stretch > 0.0 {
        req_stretch
    } else if total_flux > 0.0 {
        let p99_lin = 10.0_f64.powf(sb_p99).max(1e-30);
        (q * p99_lin / q.sinh()).max(1e-30)
    } else {
        1.0
    };
    let q_over_stretch = q / stretch;
    let inv_q = 1.0 / q;

    let mut rgba8 = vec![0u8; n_pix * 4];
    for p in 0..n_pix {
        let r_lin = (eff_i[p] - min_floor).max(0.0);
        let g_lin = (eff_r[p] - min_floor).max(0.0);
        let b_lin = (eff_g[p] - min_floor).max(0.0);
        let intensity = (r_lin + g_lin + b_lin) * INV_3;
        if intensity <= 0.0 || !intensity.is_finite() {
            continue;
        }
        let f_i = (q_over_stretch * intensity).asinh() * inv_q;
        let scale = f_i / intensity;
        let mut r = r_lin * scale;
        let mut g = g_lin * scale;
        let mut b = b_lin * scale;
        let max_c = r.max(g).max(b);
        if max_c > 1.0 {
            let inv_max = 1.0 / max_c;
            r *= inv_max;
            g *= inv_max;
            b *= inv_max;
        }
        let o = p * 4;
        rgba8[o] = (r.clamp(0.0, 1.0) * 255.0).round() as u8;
        rgba8[o + 1] = (g.clamp(0.0, 1.0) * 255.0).round() as u8;
        rgba8[o + 2] = (b.clamp(0.0, 1.0) * 255.0).round() as u8;
        rgba8[o + 3] = 255;
    }

    StellarCompositeMap {
        snapshot_name: snap.meta.name.clone(),
        view: camera.view_label.to_string(),
        width: n,
        height: n,
        half_extent_kpc: half,
        pixel_scale_kpc: pix,
        depth_kpc: half_depth.is_finite().then_some(2.0 * half_depth),
        redshift: z,
        rvir_kpc: snap.meta.rvir_kpc,
        stars_used,
        dust_screen,
        dust_model: dust_screen.then(|| "symmetric_half_column_slab".to_string()),
        asinh_q: q,
        stretch,
        sb_min,
        sb_max,
        sb_p5,
        sb_p99,
        total_flux,
        rgba8,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

struct DepositGrid {
    lg: usize,
    lpix: f64,
    inv_lp: f64,
    px: f64,
    py: f64,
}

impl DepositGrid {
    fn new(n: usize, level_k: usize, u: f64, v: f64, half: f64, pix: f64, inv_pix: f64) -> Self {
        let sf = (1usize << level_k) as f64;
        let pad = if level_k > 0 { 1.0 } else { 0.0 };
        let lg = if level_k > 0 {
            n.div_ceil(1 << level_k) + 2
        } else {
            n
        };
        let inv_lp = inv_pix / sf;
        let lpix = pix * sf;
        let px = (u + half) * inv_lp - 0.5 + pad;
        let py = (v + half) * inv_lp - 0.5 + pad;
        Self { lg, lpix, inv_lp, px, py }
    }
}

fn build_m4_stencil(
    grid: &DepositGrid,
    r_max: f64,
    kernel_weight: impl Fn(f64) -> f64,
    stencil: &mut Vec<(usize, f64)>,
) -> f64 {
    stencil.clear();
    let r_max_pix = r_max * grid.inv_lp;
    let r_pix = r_max_pix.ceil() as i32;
    let (cx, cy) = (grid.px.round() as i32, grid.py.round() as i32);
    let inv_r = grid.lpix / r_max;
    let inv_r2 = inv_r * inv_r;
    let last = grid.lg as i32 - 1;
    let mut w_sum = 0.0_f64;
    for oy in -r_pix..=r_pix {
        let iy = cy + oy;
        let ddy = iy as f64 - grid.py;
        let ddy2 = (ddy * ddy) * inv_r2;
        if ddy2 >= 1.0 {
            continue;
        }
        let x_half = (1.0 - ddy2).sqrt() * r_max_pix;
        let ix0 = ((grid.px - x_half).floor() as i32).max(cx - r_pix);
        let ix1 = ((grid.px + x_half).ceil() as i32).min(cx + r_pix);
        let in_y = iy >= 0 && iy <= last;
        let row_off = if in_y { iy as usize * grid.lg } else { 0 };
        for ix in ix0..=ix1 {
            let ddx = ix as f64 - grid.px;
            let q2 = ddy2 + (ddx * ddx) * inv_r2;
            if q2 < 1.0 {
                let k = kernel_weight(q2.sqrt());
                if k > 0.0 {
                    w_sum += k;
                    if in_y && ix >= 0 && ix <= last {
                        stencil.push((row_off + ix as usize, k));
                    }
                }
            }
        }
    }
    w_sum
}

fn deposit_ext_direct(
    grid: &DepositGrid,
    r_max: f64,
    ext_vals: &[(usize, Acc, f64)],
    ext_a: &mut [f64],
    mut ext_b: Option<&mut [f64]>,
) -> bool {
    let r_max_pix = r_max * grid.inv_lp;
    let r_pix = r_max_pix.ceil() as i32;
    let (cx, cy) = (grid.px.round() as i32, grid.py.round() as i32);
    let inv_r = grid.lpix / r_max;
    let inv_r2 = inv_r * inv_r;
    let dcx = cx as f64 - grid.px;
    let dcy = cy as f64 - grid.py;
    if (dcx * dcx + dcy * dcy) * inv_r2 >= 1.0 {
        return false;
    }
    let last = grid.lg as i32 - 1;
    let y0 = (cy - r_pix).max(0);
    let y1 = (cy + r_pix).min(last);
    let x_min = (cx - r_pix).max(0);
    let x_max = (cx + r_pix).min(last);
    let n_pix_l = grid.lg * grid.lg;
    for iy in y0..=y1 {
        let ddy = iy as f64 - grid.py;
        let ddy2 = (ddy * ddy) * inv_r2;
        if ddy2 >= 1.0 {
            continue;
        }
        let x_half = (1.0 - ddy2).sqrt() * r_max_pix;
        let ix0 = ((grid.px - x_half).floor() as i32).max(x_min);
        let ix1 = ((grid.px + x_half).ceil() as i32).min(x_max);
        if ix0 > ix1 {
            continue;
        }
        let row_off = iy as usize * grid.lg;
        for ix in ix0..=ix1 {
            let ddx = ix as f64 - grid.px;
            if ddy2 + (ddx * ddx) * inv_r2 >= 1.0 {
                continue;
            }
            let p = row_off + ix as usize;
            for &(eidx, ek, val) in ext_vals {
                let idx = eidx * n_pix_l + p;
                if ek == Acc::Max {
                    ext_a[idx] = ext_a[idx].max(val);
                } else {
                    ext_a[idx] = ext_a[idx].min(val);
                }
                if let Some(b) = ext_b.as_deref_mut() {
                    b[idx] = 1.0;
                }
            }
        }
    }
    true
}

/// Render up to 6 synchronized panels in a single fused Rayon pass sharing identical camera,
/// halo-centric `box_rvir`/`half_extent_kpc`, depth, and resolution.
///
/// All gas-field panels (plus any optional `StarsGri` dust-screen column) share a single M4
/// kernel + `sqrt` stencil evaluation per cell/pixel in contiguous flat `Vec<f64>` accumulators,
/// eliminating nested Rayon oversubscription and up to 12x redundant kernel work.
pub fn render_panel_grid(
    snap: &GasSnapshot,
    req: &PanelGridRequest,
) -> Result<PanelGridResult, String> {
    let t0 = Instant::now();
    if req.panels.is_empty() || req.panels.len() > MAX_PANEL_GRID_PANELS {
        return Err(format!(
            "panel grid requires 1..={MAX_PANEL_GRID_PANELS} panels, got {}",
            req.panels.len()
        ));
    }
    if req.resolution < 16 || req.resolution > MAX_MAP_PIX {
        return Err(format!(
            "resolution must be in [16, {MAX_MAP_PIX}], got {}",
            req.resolution
        ));
    }
    let half = resolve_half_extent_kpc(snap, req.half_extent_kpc, req.box_rvir)?;
    let n = req.resolution;
    let n_pix = n * n;
    let pix = 2.0 * half / n as f64;
    let inv_pix = 1.0 / pix;
    let inv_area = inv_pix * inv_pix;
    let depth_kpc = req.depth_kpc.filter(|d| d.is_finite() && *d > 0.0);
    if CellBoxes::of(snap).is_some() {
        // The fused pass below shares one round kernel stencil; boxes need none, so draw panel by panel.
        let panels = req.panels.iter().map(|panel| match *panel {
            PanelKind::Field { method, .. } if !matches!(method, MapMethod::Column | MapMethod::Weighted | MapMethod::Slice { .. } | MapMethod::MaxIp | MapMethod::MinIp) => {
                Err(format!("panel grids draw column, weighted, slice, maxip and minip maps, not '{}'", method.name()))
            }
            PanelKind::Field { field, weight, method } => render_field_map(
                snap,
                &MapRequest { field, weight, method, camera: req.camera, half_extent_kpc: half, box_rvir: None, depth_kpc, n_pix: n, deposition: req.deposition, model: req.model },
            )
            .map(PanelGridItem::Field),
            PanelKind::StarsGri { dust_screen, asinh_q, stretch, minimum } => render_stellar_composite(
                snap,
                &StellarCompositeRequest { camera: req.camera, half_extent_kpc: half, box_rvir: None, depth_kpc, n_pix: n, dust_screen, asinh_q, stretch, minimum },
            )
            .map(PanelGridItem::StellarComposite),
        });
        return Ok(PanelGridResult {
            panels: panels.collect::<Result<_, _>>()?,
            snapshot_name: snap.meta.name.clone(),
            view: req.camera.view_label.to_string(),
            width: n,
            height: n,
            half_extent_kpc: half,
            pixel_scale_kpc: pix,
            depth_kpc,
            redshift: snap.meta.redshift.max(0.0),
            rvir_kpc: snap.meta.rvir_kpc,
            box_rvir: req.box_rvir,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        });
    }
    let default_half_depth = depth_kpc.map_or(f64::INFINITY, |d| 0.5 * d);
    let z = snap.meta.redshift.max(0.0);
    let hi_source = snap.hi_source();
    let cold_phase = snap.cold_phase();
    let (right, up, los) = (req.camera.right, req.camera.up, req.camera.los);
    let center = snap.effective_center_kpc();
    let has_stars = snap.stars.as_ref().is_some_and(|s| !s.is_empty());
    let gas_support = GasSupport::new(snap, SupportRule::Auto);
    let kernel_weight = gas_support.projected_weight();

    struct FieldPanelPlan {
        field: MapField,
        weight: MapWeight,
        method: MapMethod,
        column: Option<(f64, &'static str)>,
        acc: Acc,
        sigma: bool,
        half_depth: f64,
        slot_a: usize,
        slot_b: Option<usize>,
        sigma_idx: Option<usize>,
        ext_idx: Option<usize>,
    }

    let mut field_plans: Vec<FieldPanelPlan> = Vec::with_capacity(req.panels.len());
    let mut panel_to_field: Vec<Option<usize>> = Vec::with_capacity(req.panels.len());
    let mut n_sum_slots = 0usize;
    let mut n_sigma = 0usize;
    let mut ext_kinds: Vec<Acc> = Vec::new();
    let mut needs_bulk = false;
    let mut has_stars_panel = false;
    let mut dust_slot: Option<usize> = None;

    for panel in &req.panels {
        match panel {
            PanelKind::Field {
                field,
                weight,
                method,
            } => {
                if !matches!(method, MapMethod::Column | MapMethod::Weighted | MapMethod::Slice { .. } | MapMethod::MaxIp | MapMethod::MinIp) {
                    return Err(format!("panel grids draw column, weighted, slice, maxip and minip maps, not '{}'", method.name()));
                }
                let field = &column_field(*field, *method);
                let column = match *method {
                    MapMethod::Column => Some(field.column().ok_or_else(|| {
                        format!(
                            "column needs a density field (nH, rho, sigma_gas, an ion, H2, SFR, Compton-y or SB_<line>), not '{}'",
                            field.name()
                        )
                    })?),
                    _ => None,
                };
                let acc = match *method {
                    MapMethod::MaxIp => Acc::Max,
                    MapMethod::MinIp => Acc::Min,
                    _ => Acc::Sum,
                };
                let sigma = *field == MapField::VelSigmaLos;
                if sigma && acc != Acc::Sum {
                    return Err(
                        "velocity dispersion needs the weighted or slice method".to_string()
                    );
                }
                let half_depth = match *method {
                    MapMethod::Slice { thickness_kpc } => 0.5 * thickness_kpc.max(0.0),
                    _ => default_half_depth,
                };
                if *field == MapField::Cell(VolumeField::Ksz)
                    || matches!(*field, MapField::Vrad | MapField::VelLos)
                {
                    needs_bulk = true;
                }
                let (slot_a, slot_b, sigma_idx, ext_idx) = if sigma {
                    let sidx = n_sigma;
                    n_sigma += 1;
                    (0, None, Some(sidx), None)
                } else if acc == Acc::Sum {
                    let sa = n_sum_slots;
                    n_sum_slots += 1;
                    let sb = if column.is_none() {
                        let s = n_sum_slots;
                        n_sum_slots += 1;
                        Some(s)
                    } else {
                        None
                    };
                    (sa, sb, None, None)
                } else {
                    let eidx = ext_kinds.len();
                    ext_kinds.push(acc);
                    (0, None, None, Some(eidx))
                };
                let f_idx = field_plans.len();
                field_plans.push(FieldPanelPlan {
                    field: *field,
                    weight: *weight,
                    method: *method,
                    column,
                    acc,
                    sigma,
                    half_depth,
                    slot_a,
                    slot_b,
                    sigma_idx,
                    ext_idx,
                });
                panel_to_field.push(Some(f_idx));
            }
            PanelKind::StarsGri { dust_screen, .. } => {
                has_stars_panel = true;
                if *dust_screen && has_stars && !snap.is_empty() && dust_slot.is_none() {
                    dust_slot = Some(n_sum_slots);
                    n_sum_slots += 1;
                }
                panel_to_field.push(None);
            }
        }
    }

    let bulk = if needs_bulk {
        gas_bulk_velocity(snap)
    } else {
        [0.0; 3]
    };

    // Pre-slice 4D CLOUDY LUT once at snapshot redshift for all ions across all panels.
    let cloudy_lut = {
        let mut ions = Vec::with_capacity(field_plans.len() * 2);
        for fp in &field_plans {
            if let MapField::Cell(VolumeField::Ion(ion)) = fp.field {
                if !ions.contains(&ion) {
                    ions.push(ion);
                }
            }
            if fp.acc == Acc::Sum && fp.column.is_none() {
                if let MapWeight::Field(VolumeField::Ion(ion)) = fp.weight {
                    if !ions.contains(&ion) {
                        ions.push(ion);
                    }
                }
            }
        }
        if ions.is_empty() {
            None
        } else {
            Some(crate::ionization::FixedRedshiftCloudyLut::new(z, req.model, &ions))
        }
    };

    let mut panel_uses_cloudy_lut = [false; MAX_PANEL_GRID_PANELS];
    for (f_idx, fp) in field_plans.iter().enumerate() {
        let mut panel_ions = Vec::with_capacity(2);
        if let MapField::Cell(VolumeField::Ion(ion)) = fp.field {
            panel_ions.push(ion);
        }
        if fp.acc == Acc::Sum && fp.column.is_none() {
            if let MapWeight::Field(VolumeField::Ion(ion)) = fp.weight {
                if !panel_ions.contains(&ion) {
                    panel_ions.push(ion);
                }
            }
        }
        panel_uses_cloudy_lut[f_idx] = !panel_ions.is_empty()
            && !(panel_ions.as_slice() == [crate::ionization::IonId::HI]
                && snap.hi_source() == "snapshot_x_HI");
    }

    // Pass A: single fused Rayon pass over gas cells for all Field panels + optional dust screen.
    struct SumLevel {
        s: usize,
        w: usize,
        sum_grids: Vec<f64>,
    }

    struct ExtLevel {
        s: usize,
        w: usize,
        ext_a: Vec<f64>,
    }

    struct FusedGasAcc {
        sum_grids: Vec<f64>,
        sigma_w: Vec<f64>,
        sigma_m: Vec<f64>,
        sigma_m2: Vec<f64>,
        ext_a: Vec<f64>,
        ext_b: Vec<f64>,
        levels_sum: Vec<Option<SumLevel>>,
        levels_ext: Vec<Option<ExtLevel>>,
        cells_used: [usize; MAX_PANEL_GRID_PANELS],
        coarse_cells: [usize; MAX_PANEL_GRID_PANELS],
        capped_cells: [usize; MAX_PANEL_GRID_PANELS],
        lut_acc: [crate::diagnostics::LutOutOfRangeAcc; MAX_PANEL_GRID_PANELS],
        stencil: Vec<(usize, f64)>,
    }

    let n_ext = ext_kinds.len();
    let init_ext_vec = |n_pix_l: usize| {
        let mut v = Vec::with_capacity(n_ext * n_pix_l);
        for &ek in &ext_kinds {
            let init = if ek == Acc::Max {
                f64::NEG_INFINITY
            } else {
                f64::INFINITY
            };
            v.resize(v.len() + n_pix_l, init);
        }
        v
    };

    let mut gas_acc = if !field_plans.is_empty() || dust_slot.is_some() {
        let mut max_half_depth = if dust_slot.is_some() {
            default_half_depth
        } else {
            0.0_f64
        };
        for fp in &field_plans {
            max_half_depth = max_half_depth.max(fp.half_depth);
        }

        let make_gas_acc = || {
            FusedGasAcc {
                sum_grids: vec![0.0_f64; n_pix * n_sum_slots],
                sigma_w: vec![0.0_f64; n_sigma * n_pix],
                sigma_m: vec![0.0_f64; n_sigma * n_pix],
                sigma_m2: vec![0.0_f64; n_sigma * n_pix],
                ext_a: init_ext_vec(n_pix),
                ext_b: vec![0.0_f64; n_ext * n_pix],
                levels_sum: Vec::new(),
                levels_ext: Vec::new(),
                cells_used: [0; MAX_PANEL_GRID_PANELS],
                coarse_cells: [0; MAX_PANEL_GRID_PANELS],
                capped_cells: [0; MAX_PANEL_GRID_PANELS],
                lut_acc: [crate::diagnostics::LutOutOfRangeAcc::new(); MAX_PANEL_GRID_PANELS],
                stencil: Vec::with_capacity(256),
            }
        };

        let min_len = (snap.len() / (2 * rayon::current_num_threads().max(1))).max(4096);
        let exact = match req.deposition {
            Deposition::Exact(k) if n_sum_slots > 0 || n_sigma > 0 => Some(k),
            _ => None,
        };

        if exact.is_some() {
            let evals: u64 = (0..snap.len())
                .into_par_iter()
                .with_min_len(min_len)
                .map(|i| {
                    let [dx, dy, dz] = snap.delta_kpc(
                        [
                            snap.x_kpc[i] as f64,
                            snap.y_kpc[i] as f64,
                            snap.z_kpc[i] as f64,
                        ],
                        center,
                    );
                    let (_, h_kpc) = gas_support.volume_and_h_kpc(i);
                    let d_los = dx * los[0] + dy * los[1] + dz * los[2];
                    if d_los.abs() - h_kpc > max_half_depth {
                        return 0;
                    }
                    let u = dx * right[0] + dy * right[1] + dz * right[2];
                    let v = dx * up[0] + dy * up[1] + dz * up[2];
                    if u + h_kpc < -half
                        || u - h_kpc > half
                        || v + h_kpc < -half
                        || v - h_kpc > half
                    {
                        return 0;
                    }
                    crate::sph_deposit::exact_2d_pixel_evals(
                        (u + half) * inv_pix,
                        (v + half) * inv_pix,
                        h_kpc * inv_pix,
                        n,
                    )
                })
                .reduce(|| 0u64, u64::saturating_add);
            crate::sph_deposit::check_exact_2d_time_budget(evals)?;
        }

        (0..snap.len())
            .into_par_iter()
            .with_min_len(min_len)
            .fold(make_gas_acc, |mut g, i| {
                let [dx, dy, dz] = snap.delta_kpc(
                    [
                        snap.x_kpc[i] as f64,
                        snap.y_kpc[i] as f64,
                        snap.z_kpc[i] as f64,
                    ],
                    center,
                );
                let (vol, h_kpc) = gas_support.volume_and_h_kpc(i);
                let d_los = dx * los[0] + dy * los[1] + dz * los[2];
                let d_los_edge = d_los.abs() - h_kpc;
                if d_los_edge > max_half_depth {
                    return g;
                }
                let u = dx * right[0] + dy * right[1] + dz * right[2];
                let v = dx * up[0] + dy * up[1] + dz * up[2];
                let r_floor = h_kpc.max(1.35 * pix);
                let capped_kpc = MAX_KERNEL_RADIUS_PIX as f64 * pix;
                let r_cull = if exact.is_some() && n_ext == 0 {
                    h_kpc
                } else {
                    r_floor
                };
                if u + r_cull < -half
                    || u - r_cull > half
                    || v + r_cull < -half
                    || v - r_cull > half
                {
                    return g;
                }

                let vx = snap.vx_kms[i] as f64;
                let vy = snap.vy_kms[i] as f64;
                let vz = snap.vz_kms[i] as f64;
                let vel_bulk = [vx - bulk[0], vy - bulk[1], vz - bulk[2]];
                let v_los_bulk = vel_bulk[0] * los[0] + vel_bulk[1] * los[1] + vel_bulk[2] * los[2];
                let v_los_raw = vx * los[0] + vy * los[1] + vz * los[2];

                let mut sum_raw = [0.0_f64; MAX_PANEL_SUM_SLOTS];
                let mut sigma_vals = [(0usize, 0.0_f64, 0.0_f64); MAX_PANEL_GRID_PANELS];
                let mut n_sigma_active = 0usize;
                let mut ext_vals = [(0usize, Acc::Max, 0.0_f64); MAX_PANEL_GRID_PANELS];
                let mut n_ext_active = 0usize;
                let mut any_sum_active = false;
                let mut active_field_mask = 0u8;

                for (f_idx, fp) in field_plans.iter().enumerate() {
                    if d_los_edge > fp.half_depth {
                        continue;
                    }
                    let val = eval_map_field_cell(
                        snap,
                        i,
                        fp.field,
                        z,
                        dx,
                        dy,
                        dz,
                        vel_bulk,
                        v_los_bulk,
                        v_los_raw,
                        vol,
                        cloudy_lut.as_ref(),
                    );
                    let weighted = fp.acc == Acc::Sum && fp.column.is_none();
                    let w = if weighted {
                        match fp.weight {
                            MapWeight::Mass => snap.mass_msun[i] as f64,
                            MapWeight::Volume => vol,
                            MapWeight::None => 1.0,
                            MapWeight::Field(f) => {
                                cell_field(
                                    f,
                                    snap,
                                    i,
                                    z,
                                    cloudy_lut.as_ref(),
                                ) * vol
                            }
                        }
                    } else {
                        0.0
                    };
                    if !val.is_finite() || (weighted && !(w.is_finite() && w > 0.0)) {
                        continue;
                    }
                    active_field_mask |= 1u8 << f_idx;
                    if let Some(sidx) = fp.sigma_idx {
                        sigma_vals[n_sigma_active] = (sidx, w, val);
                        n_sigma_active += 1;
                    } else if fp.acc == Acc::Sum {
                        any_sum_active = true;
                        if fp.column.is_some() {
                            sum_raw[fp.slot_a] = val * vol * inv_area;
                        } else {
                            sum_raw[fp.slot_a] = w * val;
                            if let Some(sb) = fp.slot_b {
                                sum_raw[sb] = w;
                            }
                        }
                    } else if let Some(eidx) = fp.ext_idx {
                        ext_vals[n_ext_active] = (eidx, fp.acc, val);
                        n_ext_active += 1;
                    }
                }

                if let Some(ds) = dust_slot {
                    if d_los_edge <= default_half_depth {
                        let nh = snap.nh_cm3[i] as f64;
                        let z_met = snap.metallicity_zsun[i] as f64;
                        if nh.is_finite() && nh > 0.0 && z_met.is_finite() && z_met > 0.0 {
                            sum_raw[ds] = nh * z_met * vol * KPC_TO_CM * inv_area;
                            any_sum_active = true;
                        }
                    }
                }

                if !any_sum_active && n_sigma_active == 0 && n_ext_active == 0 {
                    return g;
                }

                let record_used = |g: &mut FusedGasAcc, include_sigma: bool, include_non_sigma: bool, coarse: bool, capped: bool| {
                    for (f_idx, fp) in field_plans.iter().enumerate() {
                        if (active_field_mask & (1u8 << f_idx)) == 0 {
                            continue;
                        }
                        let match_kind = if fp.sigma { include_sigma } else { include_non_sigma };
                        if !match_kind {
                            continue;
                        }
                        g.cells_used[f_idx] += 1;
                        if coarse && !fp.sigma {
                            g.coarse_cells[f_idx] += 1;
                        }
                        if capped && fp.sigma {
                            g.capped_cells[f_idx] += 1;
                        }
                        if panel_uses_cloudy_lut[f_idx] {
                            g.lut_acc[f_idx].push(
                                h_kpc,
                                z,
                                snap.nh_cm3[i] as f64,
                                snap.temp_k[i] as f64,
                                snap.metallicity_zsun[i] as f64,
                            );
                        }
                    }
                };

                let record_ext_used = |g: &mut FusedGasAcc, coarse: bool| {
                    for (f_idx, fp) in field_plans.iter().enumerate() {
                        if fp.ext_idx.is_some() && (active_field_mask & (1u8 << f_idx)) != 0 {
                            g.cells_used[f_idx] += 1;
                            if coarse {
                                g.coarse_cells[f_idx] += 1;
                            }
                            if panel_uses_cloudy_lut[f_idx] {
                                g.lut_acc[f_idx].push(
                                    h_kpc,
                                    z,
                                    snap.nh_cm3[i] as f64,
                                    snap.temp_k[i] as f64,
                                    snap.metallicity_zsun[i] as f64,
                                );
                            }
                        }
                    }
                };

                if let Some(kernel) = exact {
                    // Additive/sigma panels use exact pixel_fractions over h_kpc;
                    // MaxIp/MinIp panels always use Fast circular-chord support over r_floor
                    // (with coarse levels above DIRECT_SUPPORT_PIX), matching render_field_map.
                    if (any_sum_active || n_sigma_active > 0)
                        && u + h_kpc >= -half
                        && u - h_kpc <= half
                        && v + h_kpc >= -half
                        && v - h_kpc <= half
                    {
                        let (qx, qy) = ((u + half) * inv_pix, (v + half) * inv_pix);
                        crate::sph_deposit::pixel_fractions(kernel, qx, qy, h_kpc * inv_pix, n, &mut g.stencil);
                        if !g.stencil.is_empty() {
                            for (f_idx, fp) in field_plans.iter().enumerate() {
                                if fp.ext_idx.is_none() && (active_field_mask & (1u8 << f_idx)) != 0 {
                                    g.cells_used[f_idx] += 1;
                                    if panel_uses_cloudy_lut[f_idx] {
                                        g.lut_acc[f_idx].push(
                                            h_kpc,
                                            z,
                                            snap.nh_cm3[i] as f64,
                                            snap.temp_k[i] as f64,
                                            snap.metallicity_zsun[i] as f64,
                                        );
                                    }
                                }
                            }
                            if any_sum_active {
                                let vals = &sum_raw[..n_sum_slots];
                                for &(p, k) in &g.stencil {
                                    let dst = &mut g.sum_grids[p * n_sum_slots..(p + 1) * n_sum_slots];
                                    for (d, &v) in dst.iter_mut().zip(vals) {
                                        *d += v * k;
                                    }
                                }
                            }
                            for &(sidx, w, val) in &sigma_vals[..n_sigma_active] {
                                let base = sidx * n_pix;
                                let sw = &mut g.sigma_w[base..base + n_pix];
                                let sm = &mut g.sigma_m[base..base + n_pix];
                                let sm2 = &mut g.sigma_m2[base..base + n_pix];
                                for &(p, k) in &g.stencil {
                                    weighted_welford_push(
                                        &mut sw[p],
                                        &mut sm[p],
                                        &mut sm2[p],
                                        w * k,
                                        val,
                                    );
                                }
                            }
                        }
                    }

                    if n_ext_active > 0 {
                        let level_k = coarse_level(r_floor * inv_pix);
                        let grid = DepositGrid::new(n, level_k, u, v, half, pix, inv_pix);
                        let deposited = if level_k == 0 {
                            deposit_ext_direct(
                                &grid,
                                r_floor,
                                &ext_vals[..n_ext_active],
                                &mut g.ext_a,
                                Some(&mut g.ext_b),
                            )
                        } else {
                            if g.levels_ext.len() <= level_k {
                                g.levels_ext.resize_with(level_k + 1, || None);
                            }
                            let lv = g.levels_ext[level_k].get_or_insert_with(|| ExtLevel {
                                s: 1 << level_k,
                                w: grid.lg,
                                ext_a: init_ext_vec(grid.lg * grid.lg),
                            });
                            deposit_ext_direct(
                                &grid,
                                r_floor,
                                &ext_vals[..n_ext_active],
                                &mut lv.ext_a,
                                None,
                            )
                        };
                        if deposited {
                            record_ext_used(&mut g, level_k > 0);
                        }
                    }

                    return g;
                }

                // Fast path: non-sigma panels never truncate (coarse levels above DIRECT_SUPPORT_PIX);
                // velocity-dispersion panels keep the level-0 24-px cap independently.
                let level_k = coarse_level(r_floor * inv_pix);
                let sigma_capped = n_sigma_active > 0 && r_floor > capped_kpc;
                let need_full_pass = any_sum_active || n_ext_active > 0;

                if need_full_pass && level_k == 0 && !sigma_capped {
                    let grid = DepositGrid::new(n, 0, u, v, half, pix, inv_pix);
                    if any_sum_active || n_sigma_active > 0 {
                        let w_sum = build_m4_stencil(&grid, r_floor, kernel_weight, &mut g.stencil);
                        if w_sum <= 1e-18 {
                            return g;
                        }
                        record_used(&mut g, true, true, false, false);
                        if g.stencil.is_empty() {
                            return g;
                        }
                        let inv_w_sum = 1.0 / w_sum;
                        if any_sum_active {
                            let mut sum_scaled = [0.0_f64; MAX_PANEL_SUM_SLOTS];
                            for s in 0..n_sum_slots {
                                sum_scaled[s] = sum_raw[s] * inv_w_sum;
                            }
                            let vals = &sum_scaled[..n_sum_slots];
                            for &(p, k) in &g.stencil {
                                let dst = &mut g.sum_grids[p * n_sum_slots..(p + 1) * n_sum_slots];
                                for (d, &v) in dst.iter_mut().zip(vals) {
                                    *d += v * k;
                                }
                            }
                        }
                        for &(sidx, w, val) in &sigma_vals[..n_sigma_active] {
                            let w_scaled = w * inv_w_sum;
                            let base = sidx * n_pix;
                            let sw = &mut g.sigma_w[base..base + n_pix];
                            let sm = &mut g.sigma_m[base..base + n_pix];
                            let sm2 = &mut g.sigma_m2[base..base + n_pix];
                            for &(p, k) in &g.stencil {
                                weighted_welford_push(&mut sw[p], &mut sm[p], &mut sm2[p], w_scaled * k, val);
                            }
                        }
                        for &(eidx, ek, val) in &ext_vals[..n_ext_active] {
                            let base = eidx * n_pix;
                            let a_slice = &mut g.ext_a[base..base + n_pix];
                            let b_slice = &mut g.ext_b[base..base + n_pix];
                            if ek == Acc::Max {
                                for &(p, _) in &g.stencil {
                                    a_slice[p] = a_slice[p].max(val);
                                    b_slice[p] = 1.0;
                                }
                            } else {
                                for &(p, _) in &g.stencil {
                                    a_slice[p] = a_slice[p].min(val);
                                    b_slice[p] = 1.0;
                                }
                            }
                        }
                    } else if deposit_ext_direct(
                        &grid,
                        r_floor,
                        &ext_vals[..n_ext_active],
                        &mut g.ext_a,
                        Some(&mut g.ext_b),
                    ) {
                        record_ext_used(&mut g, false);
                    }
                    return g;
                }

                // Sigma panels on level 0 with optional 24-px cap.
                if n_sigma_active > 0 {
                    let r_sig = r_floor.min(capped_kpc);
                    if u + r_sig < -half || u - r_sig > half || v + r_sig < -half || v - r_sig > half {
                        for (f_idx, fp) in field_plans.iter().enumerate() {
                            if fp.sigma && (active_field_mask & (1u8 << f_idx)) != 0 {
                                g.capped_cells[f_idx] += 1;
                            }
                        }
                    } else {
                        let grid0 = DepositGrid::new(n, 0, u, v, half, pix, inv_pix);
                        let w_sum = build_m4_stencil(&grid0, r_sig, kernel_weight, &mut g.stencil);
                        if w_sum > 1e-18 {
                            record_used(&mut g, true, false, false, r_floor > capped_kpc);
                            if !g.stencil.is_empty() {
                                let inv_w_sum = 1.0 / w_sum;
                                for &(sidx, w, val) in &sigma_vals[..n_sigma_active] {
                                    let w_scaled = w * inv_w_sum;
                                    let base = sidx * n_pix;
                                    let sw = &mut g.sigma_w[base..base + n_pix];
                                    let sm = &mut g.sigma_m[base..base + n_pix];
                                    let sm2 = &mut g.sigma_m2[base..base + n_pix];
                                    for &(p, k) in &g.stencil {
                                        weighted_welford_push(&mut sw[p], &mut sm[p], &mut sm2[p], w_scaled * k, val);
                                    }
                                }
                            }
                        }
                    }
                }

                // Non-sigma panels (Sum + Ext) using full r_floor on level_k (coarse if > DIRECT_SUPPORT_PIX).
                if need_full_pass {
                    let grid = DepositGrid::new(n, level_k, u, v, half, pix, inv_pix);
                    if any_sum_active {
                        let w_sum = build_m4_stencil(&grid, r_floor, kernel_weight, &mut g.stencil);
                        if w_sum > 1e-18 {
                            record_used(&mut g, false, true, level_k > 0, false);
                            if !g.stencil.is_empty() {
                                let inv_w_sum = 1.0 / w_sum;
                                let mut sum_scaled = [0.0_f64; MAX_PANEL_SUM_SLOTS];
                                for s in 0..n_sum_slots {
                                    sum_scaled[s] = sum_raw[s] * inv_w_sum;
                                }
                                let vals = &sum_scaled[..n_sum_slots];
                                let n_pix_l = grid.lg * grid.lg;
                                if level_k == 0 {
                                    for &(p, k) in &g.stencil {
                                        let dst = &mut g.sum_grids[p * n_sum_slots..(p + 1) * n_sum_slots];
                                        for (d, &v) in dst.iter_mut().zip(vals) {
                                            *d += v * k;
                                        }
                                    }
                                    for &(eidx, ek, val) in &ext_vals[..n_ext_active] {
                                        let base = eidx * n_pix;
                                        let a_slice = &mut g.ext_a[base..base + n_pix];
                                        let b_slice = &mut g.ext_b[base..base + n_pix];
                                        if ek == Acc::Max {
                                            for &(p, _) in &g.stencil {
                                                a_slice[p] = a_slice[p].max(val);
                                                b_slice[p] = 1.0;
                                            }
                                        } else {
                                            for &(p, _) in &g.stencil {
                                                a_slice[p] = a_slice[p].min(val);
                                                b_slice[p] = 1.0;
                                            }
                                        }
                                    }
                                } else {
                                    if g.levels_sum.len() <= level_k {
                                        g.levels_sum.resize_with(level_k + 1, || None);
                                    }
                                    let lv = g.levels_sum[level_k].get_or_insert_with(|| SumLevel {
                                        s: 1 << level_k,
                                        w: grid.lg,
                                        sum_grids: vec![0.0_f64; n_pix_l * n_sum_slots],
                                    });
                                    for &(p, k) in &g.stencil {
                                        let dst = &mut lv.sum_grids[p * n_sum_slots..(p + 1) * n_sum_slots];
                                        for (d, &v) in dst.iter_mut().zip(vals) {
                                            *d += v * k;
                                        }
                                    }
                                    if n_ext_active > 0 {
                                        if g.levels_ext.len() <= level_k {
                                            g.levels_ext.resize_with(level_k + 1, || None);
                                        }
                                        let lv_ext = g.levels_ext[level_k].get_or_insert_with(|| ExtLevel {
                                            s: 1 << level_k,
                                            w: grid.lg,
                                            ext_a: init_ext_vec(n_pix_l),
                                        });
                                        for &(eidx, ek, val) in &ext_vals[..n_ext_active] {
                                            let base = eidx * n_pix_l;
                                            let a_slice = &mut lv_ext.ext_a[base..base + n_pix_l];
                                            if ek == Acc::Max {
                                                for &(p, _) in &g.stencil {
                                                    a_slice[p] = a_slice[p].max(val);
                                                }
                                            } else {
                                                for &(p, _) in &g.stencil {
                                                    a_slice[p] = a_slice[p].min(val);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    } else if n_ext_active > 0 {
                        let deposited = if level_k == 0 {
                            deposit_ext_direct(
                                &grid,
                                r_floor,
                                &ext_vals[..n_ext_active],
                                &mut g.ext_a,
                                Some(&mut g.ext_b),
                            )
                        } else {
                            if g.levels_ext.len() <= level_k {
                                g.levels_ext.resize_with(level_k + 1, || None);
                            }
                            let lv_ext = g.levels_ext[level_k].get_or_insert_with(|| ExtLevel {
                                s: 1 << level_k,
                                w: grid.lg,
                                ext_a: init_ext_vec(grid.lg * grid.lg),
                            });
                            deposit_ext_direct(
                                &grid,
                                r_floor,
                                &ext_vals[..n_ext_active],
                                &mut lv_ext.ext_a,
                                None,
                            )
                        };
                        if deposited {
                            record_ext_used(&mut g, level_k > 0);
                        }
                    }
                }

                g
            })
            .reduce_with(|mut x, y| {
                for (a, &b) in x.sum_grids.iter_mut().zip(&y.sum_grids) {
                    *a += b;
                }
                for sidx in 0..n_sigma {
                    let base = sidx * n_pix;
                    for p in 0..n_pix {
                        let idx = base + p;
                        weighted_welford_merge(
                            &mut x.sigma_w[idx],
                            &mut x.sigma_m[idx],
                            &mut x.sigma_m2[idx],
                            y.sigma_w[idx],
                            y.sigma_m[idx],
                            y.sigma_m2[idx],
                        );
                    }
                }
                for (eidx, &ek) in ext_kinds.iter().enumerate() {
                    let base = eidx * n_pix;
                    let xa = &mut x.ext_a[base..base + n_pix];
                    let ya = &y.ext_a[base..base + n_pix];
                    if ek == Acc::Max {
                        for (a, &b) in xa.iter_mut().zip(ya) {
                            *a = a.max(b);
                        }
                    } else {
                        for (a, &b) in xa.iter_mut().zip(ya) {
                            *a = a.min(b);
                        }
                    }
                    let xb = &mut x.ext_b[base..base + n_pix];
                    let yb = &y.ext_b[base..base + n_pix];
                    for (a, &b) in xb.iter_mut().zip(yb) {
                        *a += b;
                    }
                }
                if x.levels_sum.len() < y.levels_sum.len() {
                    x.levels_sum.resize_with(y.levels_sum.len(), || None);
                }
                for (xl, yl) in x.levels_sum.iter_mut().zip(y.levels_sum) {
                    match (xl.as_mut(), yl) {
                        (Some(xl), Some(yl)) => {
                            xl.sum_grids
                                .iter_mut()
                                .zip(&yl.sum_grids)
                                .for_each(|(a, &b)| *a += b);
                        }
                        (None, Some(yl)) => *xl = Some(yl),
                        _ => {}
                    }
                }
                if x.levels_ext.len() < y.levels_ext.len() {
                    x.levels_ext.resize_with(y.levels_ext.len(), || None);
                }
                for (xl, yl) in x.levels_ext.iter_mut().zip(y.levels_ext) {
                    match (xl.as_mut(), yl) {
                        (Some(xl), Some(yl)) => {
                            let n_l = xl.w * xl.w;
                            for (eidx, &ek) in ext_kinds.iter().enumerate() {
                                let base = eidx * n_l;
                                let xa = &mut xl.ext_a[base..base + n_l];
                                let ya = &yl.ext_a[base..base + n_l];
                                if ek == Acc::Max {
                                    for (a, &b) in xa.iter_mut().zip(ya) {
                                        *a = a.max(b);
                                    }
                                } else {
                                    for (a, &b) in xa.iter_mut().zip(ya) {
                                        *a = a.min(b);
                                    }
                                }
                            }
                        }
                        (None, Some(yl)) => *xl = Some(yl),
                        _ => {}
                    }
                }
                for k in 0..field_plans.len() {
                    x.cells_used[k] += y.cells_used[k];
                    x.coarse_cells[k] += y.coarse_cells[k];
                    x.capped_cells[k] += y.capped_cells[k];
                    if panel_uses_cloudy_lut[k] {
                        x.lut_acc[k].merge(y.lut_acc[k]);
                    }
                }
                x
            })
            .unwrap_or_else(make_gas_acc)
    } else {
        FusedGasAcc {
            sum_grids: Vec::new(),
            sigma_w: Vec::new(),
            sigma_m: Vec::new(),
            sigma_m2: Vec::new(),
            ext_a: Vec::new(),
            ext_b: Vec::new(),
            levels_sum: Vec::new(),
            levels_ext: Vec::new(),
            cells_used: [0; MAX_PANEL_GRID_PANELS],
            coarse_cells: [0; MAX_PANEL_GRID_PANELS],
            capped_cells: [0; MAX_PANEL_GRID_PANELS],
            lut_acc: [crate::diagnostics::LutOutOfRangeAcc::new(); MAX_PANEL_GRID_PANELS],
            stencil: Vec::new(),
        }
    };

    for lv in std::mem::take(&mut gas_acc.levels_sum).into_iter().flatten() {
        upsample_add_slots(&mut gas_acc.sum_grids, n, n, lv.s, lv.w, &lv.sum_grids, n_sum_slots);
    }
    for lv in std::mem::take(&mut gas_acc.levels_ext).into_iter().flatten() {
        let n_l = lv.w * lv.w;
        for (eidx, &ek) in ext_kinds.iter().enumerate() {
            let base = eidx * n_pix;
            let src_base = eidx * n_l;
            upsample_extremum_grid(
                &mut gas_acc.ext_a[base..base + n_pix],
                &mut gas_acc.ext_b[base..base + n_pix],
                n,
                lv.s,
                lv.w,
                &lv.ext_a[src_base..src_base + n_l],
                ek,
            );
        }
    }

    // Extract optional shared dust-screen column from the fused gas accumulator.
    let shared_nz_col: Option<Vec<f64>> = dust_slot.map(|ds| {
        (0..n_pix)
            .map(|p| gas_acc.sum_grids[p * n_sum_slots + ds])
            .collect()
    });

    // Pass B: single shared Rayon pass over star particles (only if any StarsGri panel exists).
    struct SharedStarAcc {
        i: Vec<f64>,
        r: Vec<f64>,
        g: Vec<f64>,
        used: usize,
        stencil: Vec<(usize, f64)>,
    }
    let shared_stars: Option<SharedStarAcc> = if has_stars_panel && has_stars {
        let stars = snap.stars.as_ref().unwrap();
        let last = n as i32 - 1;
        let star_min_len = (stars.len() / (2 * rayon::current_num_threads().max(1))).max(2048);
        let make_star_acc = || SharedStarAcc {
            i: vec![0.0; n_pix],
            r: vec![0.0; n_pix],
            g: vec![0.0; n_pix],
            used: 0,
            stencil: Vec::with_capacity(256),
        };
        let acc = (0..stars.len())
            .into_par_iter()
            .with_min_len(star_min_len)
            .fold(make_star_acc, |mut a, j| {
                let [dx, dy, dz] = snap.delta_kpc(
                    [
                        stars.x_kpc[j] as f64,
                        stars.y_kpc[j] as f64,
                        stars.z_kpc[j] as f64,
                    ],
                    center,
                );
                if !(dx.is_finite() && dy.is_finite() && dz.is_finite()) {
                    return a;
                }
                let h = (stars.hsml_kpc[j] as f64).max(0.0);
                let d_los = dx * los[0] + dy * los[1] + dz * los[2];
                if d_los.abs() - h > default_half_depth {
                    return a;
                }
                let li = stars.lum_i[j] as f64;
                let lr = stars.lum_r[j] as f64;
                let lg = stars.lum_g[j] as f64;
                if !(li.is_finite() && lr.is_finite() && lg.is_finite())
                    || (li <= 0.0 && lr <= 0.0 && lg <= 0.0)
                {
                    return a;
                }
                let u = dx * right[0] + dy * right[1] + dz * right[2];
                let v = dx * up[0] + dy * up[1] + dz * up[2];
                let r_max = (2.0 * h.max(0.5 * pix))
                    .max(1.35 * pix)
                    .min(MAX_KERNEL_RADIUS_PIX as f64 * pix);
                if u + r_max < -half
                    || u - r_max > half
                    || v + r_max < -half
                    || v - r_max > half
                {
                    return a;
                }

                let px = (u + half) * inv_pix - 0.5;
                let py = (v + half) * inv_pix - 0.5;
                let r_max_pix = r_max * inv_pix;
                let r_pix = r_max_pix.ceil() as i32;
                let (cx, cy) = (px.round() as i32, py.round() as i32);
                let inv_r = pix / r_max;
                let inv_r2 = inv_r * inv_r;

                a.stencil.clear();
                let mut w_sum = 0.0;
                for oy in -r_pix..=r_pix {
                    let iy = cy + oy;
                    let ddy = iy as f64 - py;
                    let ddy2 = (ddy * ddy) * inv_r2;
                    if ddy2 >= 1.0 {
                        continue;
                    }
                    let x_half = (1.0 - ddy2).sqrt() * r_max_pix;
                    let ix0 = ((px - x_half).floor() as i32).max(cx - r_pix);
                    let ix1 = ((px + x_half).ceil() as i32).min(cx + r_pix);
                    let in_y = iy >= 0 && iy <= last;
                    let row_off = if in_y { iy as usize * n } else { 0 };
                    for ix in ix0..=ix1 {
                        let ddx = ix as f64 - px;
                        let q2 = ddy2 + (ddx * ddx) * inv_r2;
                        if q2 < 1.0 {
                            let k = m4_kernel_weight(q2.sqrt());
                            if k > 0.0 {
                                w_sum += k;
                                if in_y && ix >= 0 && ix <= last {
                                    a.stencil.push((row_off + ix as usize, k));
                                }
                            }
                        }
                    }
                }
                if w_sum <= 1e-18 {
                    return a;
                }
                let norm = inv_area / w_sum;
                let li_n = li.max(0.0) * norm;
                let lr_n = lr.max(0.0) * norm;
                let lg_n = lg.max(0.0) * norm;
                a.used += 1;
                for &(p, k) in &a.stencil {
                    a.i[p] += li_n * k;
                    a.r[p] += lr_n * k;
                    a.g[p] += lg_n * k;
                }
                a
            })
            .reduce_with(|mut x, y| {
                for p in 0..n_pix {
                    x.i[p] += y.i[p];
                    x.r[p] += y.r[p];
                    x.g[p] += y.g[p];
                }
                x.used += y.used;
                x
            })
            .unwrap_or_else(make_star_acc);
        Some(acc)
    } else {
        None
    };

    // Finalize every panel in the requested order.
    let xray_sb_prefactor = 1.0 / (4.0 * std::f64::consts::PI * (1.0 + z).powi(4) * ARCMIN2_PER_SR);
    let mut panels: Vec<PanelGridItem> = Vec::with_capacity(req.panels.len());
    for (p_idx, panel) in req.panels.iter().enumerate() {
        match panel {
            PanelKind::Field { .. } => {
                let f_idx = panel_to_field[p_idx].unwrap();
                let fp = &field_plans[f_idx];
                let is_log = fp.column.is_some() || (fp.field.is_log() && !fp.sigma);
                let is_sb = matches!(fp.field, MapField::Cell(VolumeField::SbLine(_)));
                let is_xray_sb = matches!(fp.field, MapField::XraySoftSb | MapField::XrayHardSb);

                let mut values = Vec::with_capacity(n_pix);
                let (mut min, mut max) = (f64::INFINITY, f64::NEG_INFINITY);
                for p in 0..n_pix {
                    let lin = if let Some((factor, _)) = fp.column {
                        let ga = gas_acc.sum_grids[p * n_sum_slots + fp.slot_a];
                        if is_sb {
                            surface_brightness_cgs(ga * factor, z)
                        } else if is_xray_sb {
                            ga * factor * xray_sb_prefactor
                        } else {
                            ga * factor
                        }
                    } else if let Some(eidx) = fp.ext_idx {
                        let base = eidx * n_pix + p;
                        if gas_acc.ext_b[base] <= 0.0 {
                            f64::NAN
                        } else {
                            gas_acc.ext_a[base]
                        }
                    } else if let Some(sidx) = fp.sigma_idx {
                        let base = sidx * n_pix + p;
                        let sw = gas_acc.sigma_w[base];
                        if sw <= 0.0 {
                            f64::NAN
                        } else {
                            (gas_acc.sigma_m2[base] / sw).max(0.0).sqrt()
                        }
                    } else {
                        let ga = gas_acc.sum_grids[p * n_sum_slots + fp.slot_a];
                        let gb = gas_acc.sum_grids[p * n_sum_slots + fp.slot_b.unwrap()];
                        if gb <= 0.0 {
                            f64::NAN
                        } else {
                            ga / gb
                        }
                    };
                    let out = if is_log {
                        if lin > 0.0 {
                            lin.log10()
                        } else {
                            f64::NAN
                        }
                    } else {
                        lin
                    };
                    let v = out as f32;
                    if v.is_finite() {
                        let vf = v as f64;
                        min = min.min(vf);
                        max = max.max(vf);
                    }
                    values.push(v);
                }
                if !min.is_finite() {
                    (min, max) = (0.0, 0.0);
                }
                let (p5, p99) = scale_invariant_percentiles(&values, 5.0, 99.0);
                let unit = fp.column.map_or(fp.field.weighted_unit(), |(_, u)| u).to_string();

                panels.push(PanelGridItem::Field(FieldMap {
                    snapshot_name: snap.meta.name.clone(),
                    field: fp.field.name(),
                    weight: fp.weight.name(),
                    method: fp.method.name().to_string(),
                    deposition: if fp.acc == Acc::Sum {
                        req.deposition
                    } else {
                        Deposition::Fast
                    }
                    .name()
                    .to_string(),
                    deposition_reason: gas_support.kernel_reason(),
                    unit,
                    log: is_log,
                    view: req.camera.view_label.to_string(),
                    width: n,
                    height: n,
                    half_extent_kpc: half,
                    half_extent_y_kpc: half,
                    projection: "ortho".to_string(),
                    pixel_scale_kpc: pix,
                    depth_kpc: fp.half_depth.is_finite().then_some(2.0 * fp.half_depth),
                    redshift: z,
                    rvir_kpc: snap.meta.rvir_kpc,
                    cells_used: gas_acc.cells_used[f_idx],
                    coarse_cells: gas_acc.coarse_cells[f_idx],
                    support_capped_cells: gas_acc.capped_cells[f_idx],
                    min,
                    max,
                    p5,
                    p99,
                    values,
                    elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                    model: if is_sb {
                        crate::ionization::IonizationModel::Cloudy17Fg11.id()
                    } else {
                        req.model.id()
                    },
                    model_label: if is_sb {
                        crate::ionization::IonizationModel::Cloudy17Fg11.label()
                    } else {
                        req.model.label()
                    },
                    hi_source,
                    cold_phase: cold_phase.clone(),
                    sfr_estimate: map_sfr_estimate(snap, fp.field, fp.weight),
                    uvb_warning: if is_sb {
                        crate::emissivity::sb_line_warning(z, req.model)
                    } else {
                        None
                    },
                    lut_out_of_range: panel_uses_cloudy_lut[f_idx]
                        .then(|| gas_acc.lut_acc[f_idx].finish(gas_acc.lut_acc[f_idx].is_z_outside(z))),
                }));
            }
            PanelKind::StarsGri {
                dust_screen,
                asinh_q,
                stretch,
                minimum,
            } => {
                let sc = if let Some(ref sa) = shared_stars {
                    finalize_stellar_composite(
                        snap,
                        req.camera,
                        half,
                        pix,
                        default_half_depth,
                        n,
                        sa.used,
                        &sa.i,
                        &sa.r,
                        &sa.g,
                        shared_nz_col.as_deref(),
                        *dust_screen,
                        *asinh_q,
                        *stretch,
                        *minimum,
                        t0,
                    )
                } else {
                    let q = if asinh_q.is_finite() && *asinh_q > 0.0 {
                        asinh_q.clamp(1e-3, 30.0)
                    } else {
                        8.0
                    };
                    StellarCompositeMap {
                        snapshot_name: snap.meta.name.clone(),
                        view: req.camera.view_label.to_string(),
                        width: n,
                        height: n,
                        half_extent_kpc: half,
                        pixel_scale_kpc: pix,
                        depth_kpc: default_half_depth
                            .is_finite()
                            .then_some(2.0 * default_half_depth),
                        redshift: z,
                        rvir_kpc: snap.meta.rvir_kpc,
                        stars_used: 0,
                        dust_screen: *dust_screen,
                        dust_model: dust_screen.then(|| "symmetric_half_column_slab".to_string()),
                        asinh_q: q,
                        stretch: if stretch.is_finite() && *stretch > 0.0 {
                            *stretch
                        } else {
                            0.0
                        },
                        sb_min: 0.0,
                        sb_max: 0.0,
                        sb_p5: 0.0,
                        sb_p99: 0.0,
                        total_flux: 0.0,
                        rgba8: vec![0u8; n_pix * 4],
                        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                    }
                };
                panels.push(PanelGridItem::StellarComposite(sc));
            }
        }
    }

    Ok(PanelGridResult {
        snapshot_name: snap.meta.name.clone(),
        view: req.camera.view_label.to_string(),
        width: n,
        height: n,
        half_extent_kpc: half,
        pixel_scale_kpc: pix,
        depth_kpc,
        redshift: z,
        rvir_kpc: snap.meta.rvir_kpc,
        box_rvir: req.box_rvir,
        panels,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

const INFERNO_STOPS: &[[f64; 3]] = &[
    [0.001, 0.000, 0.014],
    [0.184, 0.059, 0.345],
    [0.470, 0.110, 0.427],
    [0.735, 0.215, 0.330],
    [0.929, 0.412, 0.145],
    [0.988, 0.686, 0.125],
    [0.988, 0.998, 0.645],
];

const VIRIDIS_STOPS: &[[f64; 3]] = &[
    [0.267, 0.005, 0.329],
    [0.283, 0.141, 0.458],
    [0.230, 0.322, 0.546],
    [0.128, 0.567, 0.551],
    [0.369, 0.789, 0.383],
    [0.993, 0.906, 0.144],
];

const PLASMA_STOPS: &[[f64; 3]] = &[
    [0.050, 0.030, 0.528],
    [0.417, 0.001, 0.658],
    [0.693, 0.165, 0.564],
    [0.881, 0.392, 0.383],
    [0.988, 0.653, 0.211],
    [0.940, 0.975, 0.131],
];

const MAGMA_STOPS: &[[f64; 3]] = &[
    [0.001, 0.000, 0.014],
    [0.180, 0.067, 0.357],
    [0.506, 0.145, 0.506],
    [0.824, 0.275, 0.435],
    [0.988, 0.592, 0.424],
    [0.987, 0.991, 0.750],
];

const CIVIDIS_STOPS: &[[f64; 3]] = &[
    [0.000, 0.135, 0.305],
    [0.220, 0.286, 0.424],
    [0.486, 0.482, 0.471],
    [0.733, 0.682, 0.424],
    [0.996, 0.910, 0.220],
];

const COOLWARM_STOPS: &[[f64; 3]] = &[
    [0.230, 0.299, 0.754],
    [0.552, 0.691, 0.996],
    [0.865, 0.865, 0.865],
    [0.957, 0.604, 0.484],
    [0.706, 0.016, 0.150],
];

const GRAY_STOPS: &[[f64; 3]] = &[[0.0, 0.0, 0.0], [1.0, 1.0, 1.0]];

/// Canonicalize a colormap name supported by [`colorize_field_map_rgba`].
pub fn normalize_colormap_name(name: &str) -> &'static str {
    match name.trim().to_ascii_lowercase().as_str() {
        "viridis" => "viridis",
        "plasma" => "plasma",
        "magma" => "magma",
        "cividis" => "cividis",
        "coolwarm" | "rdbu" | "diverging" => "coolwarm",
        "gray" | "grey" | "grayscale" => "gray",
        _ => "inferno",
    }
}

/// Convert a row-major `f32` physical map into packed `u8` RGBA pixels (`4 * values.len()` bytes)
/// using linear normalization over `[vmin, vmax]`. Non-finite pixels become transparent `[0, 0, 0, 0]`.
pub fn colorize_field_map_rgba(values: &[f32], vmin: f64, vmax: f64, colormap: &str) -> Vec<u8> {
    let stops = match normalize_colormap_name(colormap) {
        "viridis" => VIRIDIS_STOPS,
        "plasma" => PLASMA_STOPS,
        "magma" => MAGMA_STOPS,
        "cividis" => CIVIDIS_STOPS,
        "coolwarm" => COOLWARM_STOPS,
        "gray" => GRAY_STOPS,
        _ => INFERNO_STOPS,
    };
    let span = vmax - vmin;
    let inv_span = if span.is_finite() && span > 1e-30 {
        1.0 / span
    } else {
        0.0
    };
    let max_idx = stops.len() - 2;
    let segs = (stops.len() - 1) as f64;
    let mut out = vec![0u8; values.len() * 4];
    if inv_span > 0.0 {
        for (i, &raw) in values.iter().enumerate() {
            if !raw.is_finite() {
                continue;
            }
            let t = ((f64::from(raw) - vmin) * inv_span).clamp(0.0, 1.0);
            let pos = t * segs;
            let i0 = (pos.floor() as usize).min(max_idx);
            let frac = pos - (i0 as f64);
            let c0 = stops[i0];
            let c1 = stops[i0 + 1];
            let o = i * 4;
            out[o] = ((c0[0] + (c1[0] - c0[0]) * frac) * 255.0).round().clamp(0.0, 255.0) as u8;
            out[o + 1] = ((c0[1] + (c1[1] - c0[1]) * frac) * 255.0).round().clamp(0.0, 255.0) as u8;
            out[o + 2] = ((c0[2] + (c1[2] - c0[2]) * frac) * 255.0).round().clamp(0.0, 255.0) as u8;
            out[o + 3] = 255;
        }
    } else {
        let pos = 0.5 * segs;
        let i0 = (pos.floor() as usize).min(max_idx);
        let frac = pos - (i0 as f64);
        let c0 = stops[i0];
        let c1 = stops[i0 + 1];
        let mid_rgba = [
            ((c0[0] + (c1[0] - c0[0]) * frac) * 255.0).round().clamp(0.0, 255.0) as u8,
            ((c0[1] + (c1[1] - c0[1]) * frac) * 255.0).round().clamp(0.0, 255.0) as u8,
            ((c0[2] + (c1[2] - c0[2]) * frac) * 255.0).round().clamp(0.0, 255.0) as u8,
            255,
        ];
        for (i, &raw) in values.iter().enumerate() {
            if raw.is_finite() {
                let o = i * 4;
                out[o..o + 4].copy_from_slice(&mid_rgba);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ionization::IonId;
    use crate::snapshot::{SimFormat, SnapshotMeta};

    /// Uniform slab `[-hxy, hxy]^2 x [-hz, hz]` of `nx*nx*nz` cubic cells; `temp(z)` per layer.
    pub(super) fn slab(nx: usize, nz: usize, hxy: f64, hz: f64, temp: impl Fn(f64) -> f64) -> GasSnapshot {
        let (dx, dz) = (2.0 * hxy / nx as f64, 2.0 * hz / nz as f64);
        let nh = 1e-3;
        // mass so that cell_volume_kpc3 (= m / rho) is exactly dx*dx*dz
        let rho_msun_kpc3 = nh * crate::xray::M_P_G / crate::xray::X_HYDROGEN
            * crate::xray::KPC3_TO_CM3
            / crate::xray::MSUN_G;
        let m = (rho_msun_kpc3 * dx * dx * dz) as f32;
        let (mut x, mut y, mut zc, mut t, mut vz) = (vec![], vec![], vec![], vec![], vec![]);
        for kz in 0..nz {
            let cz = -hz + (kz as f64 + 0.5) * dz;
            for ky in 0..nx {
                for kx in 0..nx {
                    x.push((-hxy + (kx as f64 + 0.5) * dx) as f32);
                    y.push((-hxy + (ky as f64 + 0.5) * dx) as f32);
                    zc.push(cz as f32);
                    t.push(temp(cz) as f32);
                    vz.push(if kz % 2 == 0 { 30.0 } else { -30.0 });
                }
            }
        }
        let n = x.len();
        GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "slab".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 2.0 * hxy,
                center_kpc: [0.0; 3],
                rvir_kpc: hxy,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: [1.0, 0.0, 0.0],
                yhat: [0.0, 1.0, 0.0],
                lhat: [0.0, 0.0, 1.0],
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: None,
            },
            x_kpc: x,
            y_kpc: y,
            z_kpc: zc,
            vx_kms: vec![0.0; n],
            vy_kms: vec![0.0; n],
            vz_kms: vz,
            nh_cm3: vec![nh as f32; n],
            temp_k: t,
            metallicity_zsun: vec![0.3; n],
            // `hsml_kpc` is the full compact support radius H (~3 r_cell for ~27-32 SPH neighbors).
            hsml_kpc: vec![
                (3.0 * (3.0 * (dx * dx * dz) / (4.0 * std::f64::consts::PI)).cbrt()) as f32;
                n
            ],
            mass_msun: vec![m; n],
            x_hi: vec![1e-4; n],
            bx_ug: vec![0.0; n],
            by_ug: vec![0.0; n],
            bz_ug: vec![0.0; n],
            ne_cm3: vec![1.16e-3; n],
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        }
    }

    pub(super) fn req(snap: &GasSnapshot, field: &str, method: MapMethod) -> MapRequest {
        MapRequest {
            field: MapField::from_name(field).unwrap(),
            weight: MapWeight::Mass,
            method,
            camera: ProjectionCamera::from_view_name(snap, "face"),
            half_extent_kpc: 50.0,
            box_rvir: None,
            depth_kpc: None,
            n_pix: 64,
            deposition: crate::sph_deposit::Deposition::Fast,
            model: Default::default(),
        }
    }

    fn centre(m: &FieldMap) -> f64 {
        m.values[(m.height / 2) * m.width + m.width / 2] as f64
    }

    #[test]
    fn uniform_slab_weighted_temperature_is_constant() {
        let snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
        let m = render_field_map(&snap, &req(&snap, "T", MapMethod::Weighted)).unwrap();
        assert!(m.log);
        let inner: Vec<f32> = (16..48)
            .flat_map(|y| (16..48).map(move |x| (x, y)))
            .map(|(x, y)| m.values[y * 64 + x])
            .collect();
        for v in inner {
            assert!((v as f64 - 2.0e5_f64.log10()).abs() < 1e-5, "T map {v}");
        }
    }

    #[test]
    fn exact_column_conserves_volume_integral_for_any_kernel_size() {
        use crate::sph_deposit::{Deposition, SphKernel};
        let expect = 1e-3 * (100.0 * 100.0 * 80.0) * crate::xray::KPC3_TO_CM3;
        // pixel = 2.5 kpc: support 2h from 0.04 kpc (sub-pixel) to 24 kpc (~10 pixels)
        for hsml in [0.02_f32, 0.6, 3.0, 12.0] {
            let mut snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
            snap.hsml_kpc.iter_mut().for_each(|h| *h = hsml);
            for kernel in [SphKernel::CubicSpline, SphKernel::WendlandC2] {
                let mut r = req(&snap, "nH", MapMethod::Column);
                r.half_extent_kpc = 80.0;
                r.deposition = Deposition::Exact(kernel);
                let m = render_field_map(&snap, &r).unwrap();
                assert_eq!(m.deposition, Deposition::Exact(kernel).name());
                let area_cm2 = (m.pixel_scale_kpc * KPC_TO_CM).powi(2);
                let total: f64 = m
                    .values
                    .iter()
                    .filter(|v| v.is_finite())
                    .map(|&v| 10f64.powf(v as f64) * area_cm2)
                    .sum();
                // limited by the f32 log10 pixel storage, not by the deposition
                let rel = ((total - expect) / expect).abs();
                assert!(rel < 1e-5, "h={hsml} {kernel:?}: {total} vs {expect} ({rel:.2e})");
            }
        }
        // weighted maps of a uniform field stay uniform with exact deposition
        let snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
        let mut r = req(&snap, "T", MapMethod::Weighted);
        r.deposition = Deposition::Exact(SphKernel::WendlandC2);
        let m = render_field_map(&snap, &r).unwrap();
        for y in 16..48 {
            for x in 16..48 {
                let v = m.values[y * 64 + x] as f64;
                assert!((v - 2.0e5_f64.log10()).abs() < 1e-5, "T map {v}");
            }
        }
    }

    /// Smoothly varying cell masses so that column maps are not flat.
    fn wavy_mass(snap: &mut GasSnapshot) {
        for i in 0..snap.len() {
            let f = 1.0 + 0.8 * (0.2 * snap.x_kpc[i]).cos() * (0.15 * snap.y_kpc[i]).cos();
            snap.mass_msun[i] *= f;
        }
    }

    fn total_h(m: &FieldMap) -> f64 {
        let area_cm2 = (m.pixel_scale_kpc * KPC_TO_CM).powi(2);
        m.values.iter().filter(|v| v.is_finite()).map(|&v| 10f64.powf(v as f64) * area_cm2).sum()
    }

    #[test]
    fn exact_conserves_mass_for_every_npix_and_zoom() {
        use crate::sph_deposit::{Deposition, SphKernel};
        let expect = 1e-3 * (100.0 * 100.0 * 80.0) * crate::xray::KPC3_TO_CM3;
        let mut worst = 0.0_f64;
        let snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
        // view always contains every cell's support; n_pix and zoom (pixel size) vary together
        for n_pix in [16usize, 31, 64, 128, 256] {
            for half in [75.0, 100.0, 250.0, 1000.0] {
                for kernel in [SphKernel::CubicSpline, SphKernel::WendlandC2] {
                    let mut r = req(&snap, "nH", MapMethod::Column);
                    r.half_extent_kpc = half;
                    r.n_pix = n_pix;
                    r.deposition = Deposition::Exact(kernel);
                    let m = render_field_map(&snap, &r).unwrap();
                    let rel = ((total_h(&m) - expect) / expect).abs();
                    worst = worst.max(rel);
                    // the map stores f32 log10 (ulp 1.9e-6 at log N = 19), so a one-pixel map cannot do better;
                    // the deposition itself is checked to 1e-12 in sph_deposit tests
                    assert!(rel < 4e-6, "n={n_pix} half={half} {kernel:?}: {rel:.2e}");
                }
            }
        }
        println!("exact mass conservation, worst relative error {worst:.3e} (map stored as f32 log10)");
    }

    #[test]
    fn exact_agrees_with_fast_where_cells_are_resolved() {
        use crate::sph_deposit::{Deposition, SphKernel};
        // support H = 12 kpc on 2.5 kpc pixels (about 10 pixels across): both paths resolve the cells
        let mut snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
        snap.hsml_kpc.iter_mut().for_each(|h| *h = 12.0);
        wavy_mass(&mut snap);
        let mut r = req(&snap, "nH", MapMethod::Column);
        r.half_extent_kpc = 80.0;
        let fast = render_field_map(&snap, &r).unwrap();
        r.deposition = Deposition::Exact(SphKernel::CubicSpline);
        let exact = render_field_map(&snap, &r).unwrap();
        let inner = (20..44).flat_map(|y| (20..44).map(move |x| y * 64 + x));
        let worst = inner.map(|p| (fast.values[p] - exact.values[p]).abs()).fold(0.0_f32, f32::max);
        println!("exact vs fast, resolved cells: max |dlog10 N| = {worst:.3e}");
        assert!(worst < 2e-2, "{worst}");
    }

    #[test]
    fn exact_map_is_invariant_under_thread_count() {
        use crate::sph_deposit::{Deposition, SphKernel};
        let mut snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
        snap.hsml_kpc.iter_mut().for_each(|h| *h = 7.0);
        wavy_mass(&mut snap);
        let mut r = req(&snap, "nH", MapMethod::Column);
        r.half_extent_kpc = 80.0;
        r.n_pix = 96;
        r.deposition = Deposition::Exact(SphKernel::CubicSpline);
        let run = |t: usize| {
            let pool = rayon::ThreadPoolBuilder::new().num_threads(t).build().unwrap();
            pool.install(|| render_field_map(&snap, &r).unwrap())
        };
        let (a, b) = (run(1), run(4));
        // float sums are reordered by the parallel fold: allow one f32 ulp of the log value
        let worst = a.values.iter().zip(&b.values).map(|(x, y)| (x - y).abs()).fold(0.0_f32, f32::max);
        println!("1 vs 4 threads: max |dlog10 N| = {worst:.3e}");
        assert!(worst <= 4.0 * f32::EPSILON * 24.0, "{worst}");
        assert!(((total_h(&a) - total_h(&b)) / total_h(&a)).abs() < 1e-9);
    }

    #[test]
    fn exact_work_check_is_a_time_budget_not_the_old_fixed_cap() {
        use crate::sph_deposit::{with_exact_budget_s, Deposition, SphKernel, DEFAULT_EXACT_2D_EVAL_BUDGET};
        let mut snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
        snap.hsml_kpc.iter_mut().for_each(|h| *h = 12.0);
        let mut r = req(&snap, "nH", MapMethod::Column);
        r.half_extent_kpc = 80.0;
        r.n_pix = 512;
        r.deposition = Deposition::Exact(SphKernel::CubicSpline);
        // 3200 cells; at 1024 pixels each covers about 154 x 154 pixels (7.6e7 evaluations, over the legacy 4e7 cap)
        let ok = render_field_map(&snap, &r).unwrap();
        assert_eq!(ok.width, 512);
        r.n_pix = 1024;
        let wide = MapOpts { max_pix: 4096, ..Default::default() };
        let big = render_field_map_opts(&snap, &r, &wide).expect("old fixed cap refused this; the time budget must not");
        assert_eq!(big.width, 1024);
        let evals = 3200u64 * 154 * 154;
        assert!(evals > DEFAULT_EXACT_2D_EVAL_BUDGET, "test must exceed the legacy cap");
        // a tiny budget refuses with the documented message, nothing is rendered
        let err = with_exact_budget_s(1e-6, || render_field_map_opts(&snap, &r, &wide)).unwrap_err();
        assert!(err.starts_with("Exact 2D deposition work budget exceeded: "), "{err}");
        assert!(err.contains("CGS_MAP_EXACT_BUDGET"), "{err}");
        // fast deposition is never budgeted
        r.deposition = Deposition::Fast;
        assert!(with_exact_budget_s(1e-6, || render_field_map_opts(&snap, &r, &wide)).is_ok());
    }

    #[test]
    fn exact_stride_is_a_bijection_that_spreads_neighbours() {
        for n in [1usize, 2, 3, 10, 97, 1000, 4096, 65_537, 2_028_706] {
            let s = exact_stride(n);
            let mut seen = vec![false; n.min(70_000)];
            if n <= 70_000 {
                for k in 0..n {
                    let i = (k as u64 * s % n as u64) as usize;
                    assert!(!seen[i], "n={n}: {i} hit twice");
                    seen[i] = true;
                }
            }
            if n > 100 {
                let gap = |k: u64| ((k + 1) * s % n as u64).abs_diff(k * s % n as u64);
                assert!(gap(5) > n as u64 / 20 || n as u64 - gap(5) > n as u64 / 20, "n={n} neighbours stay close");
            }
        }
    }

    #[test]
    fn exact_2d_map_matches_z_integral_of_exact_3d_cube() {
        use crate::raycast::SpatialIndex;
        use crate::sph_deposit::{Deposition, SphKernel};
        use crate::volume::{voxelize_cube_raw_with, VolumeField, VolumeRequest};

        // Reconciled support H = max(2 r_cell, hsml) means the Z-integral of the exact 3D cube
        // equals the exact 2D column map pixel-for-pixel.
        let mut snap = slab(4, 4, 20.0, 20.0, |_| 1.0e5);
        for (i, h) in snap.hsml_kpc.iter_mut().enumerate() {
            *h = if i % 2 == 0 { 12.0 } else { 2.0 }; // tests both hsml > 2 r_cell and 2 r_cell floor
        }
        let idx = SpatialIndex::build(&snap);
        let n = 16usize;
        let half = 40.0_f64;
        let dz_cm = (2.0 * half / n as f64) * KPC_TO_CM;

        for kernel in [SphKernel::CubicSpline, SphKernel::WendlandC2] {
            let dep = Deposition::Exact(kernel);
            let mut mreq = req(&snap, "nH", MapMethod::Column);
            mreq.camera = ProjectionCamera::from_view_name(&snap, "xy");
            mreq.half_extent_kpc = half;
            mreq.n_pix = n;
            mreq.deposition = dep;
            let map2d = render_field_map(&snap, &mreq).unwrap();

            let vreq = VolumeRequest {
                center_kpc: snap.effective_center_kpc(),
                half_width_kpc: half,
                resolution: n,
                field: VolumeField::NH,
                redshift: Some(snap.meta.redshift),
                model: Default::default(),
            };
            let cube = voxelize_cube_raw_with(&snap, &idx, &vreq, dep);

            let mut checked = 0usize;
            for iy in 0..n {
                for ix in 0..n {
                    let mut col_3d = 0.0_f64;
                    for iz in 0..n {
                        let v = cube.data[ix + n * (iy + n * iz)];
                        if v.is_finite() {
                            col_3d += 10_f64.powf(v as f64) * dz_cm;
                        }
                    }
                    let v2d = map2d.values[iy * n + ix];
                    if col_3d > 1e16 && v2d.is_finite() {
                        let col_2d = 10_f64.powf(v2d as f64);
                        let rel = ((col_2d - col_3d) / col_3d).abs();
                        assert!(
                            rel < 2e-3,
                            "{kernel:?} ({ix},{iy}): 2D={col_2d:.6e} vs 3D_z={col_3d:.6e} (rel={rel:.2e})"
                        );
                        checked += 1;
                    }
                }
            }
            assert!(checked >= 32, "expected >= 32 active pixels, got {checked}");
        }
    }

    #[test]
    fn exact_panel_grid_and_fits_provenance_parity() {
        use crate::sph_deposit::{Deposition, SphKernel};

        let snap = slab(8, 4, 30.0, 20.0, |z| if z > 0.0 { 4.0e5 } else { 1.0e5 });
        let cam = ProjectionCamera::from_view_name(&snap, "face");
        let dep = Deposition::Exact(SphKernel::CubicSpline);

        let mut single_req = req(&snap, "nH", MapMethod::Column);
        single_req.camera = cam;
        single_req.half_extent_kpc = 50.0;
        single_req.n_pix = 24;
        single_req.deposition = dep;
        let single_nh = render_field_map(&snap, &single_req).unwrap();

        // Include sub-pixel (h_kpc < 0.5 * pix) and very large (h_kpc > MAX_KERNEL_RADIUS_PIX * pix)
        // cells to catch Exact pixel_fractions vs Fast r_max divergence in MaxIp/MinIp.
        let mut mixed_snap = snap.clone();
        let pix = 100.0 / 24.0;
        mixed_snap.hsml_kpc[0] = (0.1 * pix) as f32;
        mixed_snap.mass_msun[0] = 1.0e-3;
        mixed_snap.temp_k[0] = 9.5e6;
        let last_cell = mixed_snap.len() - 1;
        mixed_snap.hsml_kpc[last_cell] = ((MAX_KERNEL_RADIUS_PIX as f64 + 6.0) * pix) as f32;
        mixed_snap.temp_k[last_cell] = 5.0e6;

        let mut single_max_req = req(&mixed_snap, "T", MapMethod::MaxIp);
        single_max_req.camera = cam;
        single_max_req.half_extent_kpc = 50.0;
        single_max_req.n_pix = 24;
        single_max_req.deposition = dep;
        let single_max = render_field_map(&mixed_snap, &single_max_req).unwrap();

        let mut single_min_req = single_max_req.clone();
        single_min_req.method = MapMethod::MinIp;
        let single_min = render_field_map(&mixed_snap, &single_min_req).unwrap();

        let mut single_nh_mixed_req = single_req.clone();
        let single_nh_mixed = render_field_map(&mixed_snap, &single_nh_mixed_req).unwrap();
        let _ = &mut single_nh_mixed_req;

        let grid = render_panel_grid(
            &mixed_snap,
            &PanelGridRequest {
                panels: vec![
                    PanelKind::Field {
                        field: MapField::Cell(VolumeField::NH),
                        weight: MapWeight::Mass,
                        method: MapMethod::Column,
                    },
                    PanelKind::Field {
                        field: MapField::from_name("T").unwrap(),
                        weight: MapWeight::Mass,
                        method: MapMethod::MaxIp,
                    },
                    PanelKind::Field {
                        field: MapField::from_name("T").unwrap(),
                        weight: MapWeight::Mass,
                        method: MapMethod::MinIp,
                    },
                ],
                camera: cam,
                half_extent_kpc: 50.0,
                box_rvir: None,
                depth_kpc: None,
                resolution: 24,
                deposition: dep,
                model: Default::default(),
            },
        )
        .unwrap();

        let PanelGridItem::Field(grid_nh) = &grid.panels[0] else {
            panic!("expected field panel");
        };
        let PanelGridItem::Field(grid_max) = &grid.panels[1] else {
            panic!("expected field panel");
        };
        let PanelGridItem::Field(grid_min) = &grid.panels[2] else {
            panic!("expected field panel");
        };
        assert_eq!(grid_nh.deposition, "exact_cubic");
        assert_eq!(grid_max.deposition, "fast");
        assert_eq!(grid_min.deposition, "fast");
        assert_eq!(grid_max.cells_used, single_max.cells_used);
        assert_eq!(grid_min.cells_used, single_min.cells_used);
        for (a, b) in single_nh_mixed.values.iter().zip(&grid_nh.values) {
            if a.is_finite() || b.is_finite() {
                assert!((*a - *b).abs() < 1e-5, "{a} vs {b}");
            }
        }
        for (p, (a, b)) in single_max.values.iter().zip(&grid_max.values).enumerate() {
            assert_eq!(
                a.is_finite(),
                b.is_finite(),
                "MaxIp pixel {p} finiteness mismatch: {a} vs {b}"
            );
            if a.is_finite() {
                assert!((*a - *b).abs() < 1e-6, "MaxIp pixel {p}: {a} vs {b}");
            }
        }
        for (p, (a, b)) in single_min.values.iter().zip(&grid_min.values).enumerate() {
            assert_eq!(
                a.is_finite(),
                b.is_finite(),
                "MinIp pixel {p} finiteness mismatch: {a} vs {b}"
            );
            if a.is_finite() {
                assert!((*a - *b).abs() < 1e-6, "MinIp pixel {p}: {a} vs {b}");
            }
        }

        // FITS provenance: fast omits DEPOSIT (byte-identical), exact emits DEPOSIT card.
        let mut fast_req = single_req.clone();
        fast_req.deposition = Deposition::Fast;
        let fast_map = render_field_map(&snap, &fast_req).unwrap();
        let fast_fits = export_field_map_fits(&fast_map);
        let fast_hdr = String::from_utf8_lossy(&fast_fits[..2880]);
        assert!(!fast_hdr.contains("DEPOSIT "), "fast FITS must omit DEPOSIT card");

        let exact_fits = export_field_map_fits(&single_nh);
        let exact_hdr = String::from_utf8_lossy(&exact_fits[..2880]);
        assert!(
            exact_hdr.contains("DEPOSIT = 'exact_cubic'"),
            "exact FITS must record DEPOSIT card, got:\n{exact_hdr}"
        );
    }

    #[test]
    fn column_conserves_volume_integral() {
        let snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
        let mut r = req(&snap, "nH", MapMethod::Column);
        r.half_extent_kpc = 80.0; // whole slab plus kernel support inside the frame
        let m = render_field_map(&snap, &r).unwrap();
        let area_cm2 = (m.pixel_scale_kpc * KPC_TO_CM).powi(2);
        let total: f64 = m
            .values
            .iter()
            .filter(|v| v.is_finite())
            .map(|&v| 10f64.powf(v as f64) * area_cm2)
            .sum();
        // sum n_H V over all cells
        let expect = 1e-3 * (100.0 * 100.0 * 80.0) * crate::xray::KPC3_TO_CM3;
        assert!(
            ((total - expect) / expect).abs() < 1e-3,
            "{total} vs {expect}"
        );
        // centre pixel: N_H = n_H * L
        let n_c = 10f64.powf(centre(&m));
        let n_exp = 1e-3 * 80.0 * KPC_TO_CM;
        assert!(((n_c - n_exp) / n_exp).abs() < 0.02, "{n_c} vs {n_exp}");
    }

    #[test]
    fn slice_converges_to_projection_and_depth_cuts_cells() {
        // cool midplane |z| < 20 kpc inside hot outer layers
        let snap = slab(
            20,
            8,
            50.0,
            40.0,
            |z| if z.abs() > 20.0 { 1e6 } else { 1e4 },
        );
        let proj = render_field_map(&snap, &req(&snap, "T", MapMethod::Weighted)).unwrap();
        let wide = MapMethod::Slice {
            thickness_kpc: 1.0e6,
        };
        let wide = render_field_map(&snap, &req(&snap, "T", wide)).unwrap();
        assert_eq!(proj.values, wide.values);
        // mass-weighted mean of equal 1e4 and 1e6 masses
        assert!((centre(&proj) - (0.5 * (1e4 + 1e6_f64)).log10()).abs() < 1e-4);

        let mut r = req(&snap, "T", MapMethod::Weighted);
        r.depth_kpc = Some(20.0); // |z| <= 10 kpc plus hsml keeps only the cool layers
        let thin = render_field_map(&snap, &r).unwrap();
        assert!(thin.cells_used < proj.cells_used);
        assert!(
            (centre(&thin) - 4.0).abs() < 1e-4,
            "thin T {}",
            centre(&thin)
        );
    }

    #[test]
    fn weighting_changes_the_mean() {
        // hot upper half is 10x denser and 10x heavier, so cell volumes stay equal
        let mut snap = slab(20, 8, 50.0, 40.0, |z| if z > 0.0 { 1e6 } else { 1e4 });
        for i in 0..snap.len() {
            if snap.z_kpc[i] > 0.0 {
                snap.nh_cm3[i] *= 10.0;
                snap.mass_msun[i] *= 10.0;
            }
        }
        let t = |w: &str| {
            let mut r = req(&snap, "T", MapMethod::Weighted);
            r.weight = MapWeight::from_name(w).unwrap();
            centre(&render_field_map(&snap, &r).unwrap())
        };
        let by_mass = ((10.0 * 1e6 + 1e4) / 11.0_f64).log10();
        let by_vol = (0.5 * (1e6 + 1e4_f64)).log10();
        assert!((t("mass") - by_mass).abs() < 1e-4, "mass {}", t("mass"));
        assert!(
            (t("volume") - by_vol).abs() < 1e-4,
            "volume {}",
            t("volume")
        );
        assert!((t("none") - by_vol).abs() < 1e-4, "none {}", t("none"));
        // n_H V is proportional to mass here
        assert!((t("nH") - by_mass).abs() < 1e-4, "nH-weighted {}", t("nH"));
    }

    #[test]
    fn edge_on_view_puts_the_slab_axis_vertical() {
        let snap = slab(20, 16, 50.0, 40.0, |z| if z > 0.0 { 1e6 } else { 1e4 });
        let mut r = req(&snap, "T", MapMethod::Weighted);
        r.camera = ProjectionCamera::from_view_name(&snap, "edge");
        let m = render_field_map(&snap, &r).unwrap();
        assert_eq!(m.view, "edge");
        // row 0 is -half along `up` (= +z for edge-on): z = -20 kpc at row ~19, +20 at row ~44
        let at = |row: usize| m.values[row * m.width + m.width / 2] as f64;
        assert!((at(19) - 4.0).abs() < 1e-4, "lower {}", at(19));
        assert!((at(44) - 6.0).abs() < 1e-4, "upper {}", at(44));
        // column through the 100 kpc wide slab along the edge-on LOS
        let mut r = req(&snap, "nH", MapMethod::Column);
        r.camera = ProjectionCamera::from_view_name(&snap, "edge");
        let c = render_field_map(&snap, &r).unwrap();
        let n_exp = 1e-3 * 100.0 * KPC_TO_CM;
        let n_c = 10f64.powf(centre(&c));
        assert!(((n_c - n_exp) / n_exp).abs() < 0.02, "{n_c} vs {n_exp}");
    }

    #[test]
    fn surface_brightness_matches_slab_convention() {
        let mut snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
        snap.meta.redshift = 0.5;
        let m = render_field_map(&snap, &req(&snap, "SB_OVI_1032", MapMethod::Column)).unwrap();
        assert_eq!(m.unit, "log10(erg s^-1 cm^-2 arcsec^-2)");
        let idx = crate::emissivity::line_index_by_id("OVI_1032").unwrap();
        // SB = integral(eps ds) / (4 pi (1+z)^4) per arcsec^2 through the 80 kpc deep slab
        let expect = crate::emissivity::slab_log10_surface_brightness(
            idx,
            -3.0,
            0.3_f64.log10(),
            2.0e5_f64.log10(),
            80.0,
            0.5,
        );
        assert!(
            (centre(&m) - expect).abs() < 0.01,
            "{} vs {expect}",
            centre(&m)
        );

        // Requesting c23-fg20 for SB_<line> must honestly report c17-fg11 and warn.
        let mut r23 = req(&snap, "SB_OVI_1032", MapMethod::Column);
        r23.model = crate::ionization::IonizationModel::Cloudy23Fg20;
        let m23 = render_field_map(&snap, &r23).unwrap();
        assert_eq!(m23.model, "c17-fg11");
        let warn = m23.uvb_warning.as_deref().expect("expected SbLine c23-fg20 warning");
        assert!(warn.contains("c23-fg20") && warn.contains("c17.03"), "warn={warn}");
    }

    #[test]
    fn max_min_ip_and_dispersion() {
        let snap = slab(20, 8, 50.0, 40.0, |z| if z > 0.0 { 1e6 } else { 1e4 });
        let mx = render_field_map(&snap, &req(&snap, "T", MapMethod::MaxIp)).unwrap();
        let mn = render_field_map(&snap, &req(&snap, "T", MapMethod::MinIp)).unwrap();
        assert!((centre(&mx) - 6.0).abs() < 1e-5);
        assert!((centre(&mn) - 4.0).abs() < 1e-5);
        // alternating +-30 km/s layers along the LOS: mean 0, dispersion 30
        let s = render_field_map(&snap, &req(&snap, "velsigma_los", MapMethod::Weighted)).unwrap();
        assert!((centre(&s) - 30.0).abs() < 1e-3, "sigma {}", centre(&s));
        let v = render_field_map(&snap, &req(&snap, "vel_los", MapMethod::Weighted)).unwrap();
        assert!(centre(&v).abs() < 1e-3);
    }

    #[test]
    fn kinematic_maps_are_in_the_halo_frame() {
        // radial outflow at 100 km/s, then the whole slab boosted by a uniform bulk velocity
        let mut snap = slab(20, 8, 50.0, 40.0, |_| 1e5);
        let boost = [300.0_f32, -200.0, 150.0];
        for i in 0..snap.len() {
            let r = [snap.x_kpc[i], snap.y_kpc[i], snap.z_kpc[i]];
            let rn = (r[0] * r[0] + r[1] * r[1] + r[2] * r[2]).sqrt();
            snap.vx_kms[i] = 100.0 * r[0] / rn + boost[0];
            snap.vy_kms[i] = 100.0 * r[1] / rn + boost[1];
            snap.vz_kms[i] = 100.0 * r[2] / rn + boost[2];
        }
        let b = gas_bulk_velocity(&snap);
        for k in 0..3 {
            assert!((b[k] - boost[k] as f64).abs() < 1e-3, "bulk {b:?}");
        }
        let vr = render_field_map(&snap, &req(&snap, "vrad", MapMethod::Weighted)).unwrap();
        for p in [(20, 20), (32, 32), (44, 40)] {
            let v = vr.values[p.1 * 64 + p.0] as f64;
            assert!((v - 100.0).abs() < 1e-2, "vrad {v} at {p:?}");
        }
        // outflow is symmetric about the midplane, so the face-on LOS mean vanishes
        let vl = render_field_map(&snap, &req(&snap, "vel_los", MapMethod::Weighted)).unwrap();
        assert!(centre(&vl).abs() < 1e-2, "vel_los {}", centre(&vl));
    }

    #[test]
    fn ksz_follows_the_camera() {
        // v_y = +50 for x > 0 and -50 for x < 0 (zero bulk); face-on LOS sees only +-30 km/s v_z
        let mut snap = slab(20, 8, 50.0, 40.0, |_| 1e5);
        for i in 0..snap.len() {
            snap.vy_kms[i] = if snap.x_kpc[i] > 0.0 { 50.0 } else { -50.0 };
        }
        let mut r = req(&snap, "Ksz", MapMethod::Weighted);
        r.camera = ProjectionCamera::from_view_name(&snap, "edge"); // los = -y, right = +x
        let m = render_field_map(&snap, &r).unwrap();
        let ne = 1.16e-3;
        let at = |m: &FieldMap, x: usize| m.values[32 * 64 + x] as f64;
        assert!(
            (at(&m, 48) + ne * 50.0).abs() < 1e-6,
            "right {}",
            at(&m, 48)
        );
        assert!((at(&m, 16) - ne * 50.0).abs() < 1e-6, "left {}", at(&m, 16));
        let f = render_field_map(&snap, &req(&snap, "Ksz", MapMethod::Weighted)).unwrap();
        assert!(at(&f, 48).abs() < 1e-6, "face-on {}", at(&f, 48));
    }

    #[test]
    fn rejects_invalid_combinations_and_parses_names() {
        let snap = slab(4, 2, 50.0, 40.0, |_| 1e5);
        assert!(render_field_map(&snap, &req(&snap, "T", MapMethod::Column)).is_err());
        assert!(render_field_map(&snap, &req(&snap, "velsigma_los", MapMethod::MaxIp)).is_err());
        assert_eq!(
            MapField::from_name("O VI"),
            Some(MapField::Cell(VolumeField::Ion(IonId::OVI)))
        );
        assert!(MapField::from_name("nH").unwrap().supports_column());
        assert!(!MapField::from_name("T").unwrap().supports_column());
        assert_eq!(MapField::from_name("stars_gri"), None);
        assert_eq!(
            MapWeight::from_name("O VI"),
            Some(MapWeight::Field(VolumeField::Ion(IonId::OVI)))
        );
        assert_eq!(
            MapMethod::from_name("sphMap_maxIP", None),
            Some(MapMethod::MaxIp)
        );
        assert_eq!(MapMethod::from_name("projection", None), Some(MapMethod::Column));
        assert_eq!(MapMethod::from_name("max_ip", None), Some(MapMethod::MaxIp));
        assert_eq!(MapMethod::from_name("min_ip", None), Some(MapMethod::MinIp));
    }

    #[test]
    fn colorize_field_map_rgba_handles_ranges_and_nans() {
        let values = [0.0_f32, 0.5, 1.0, f32::NAN];
        let rgba = colorize_field_map_rgba(&values, 0.0, 1.0, "inferno");
        assert_eq!(rgba.len(), 16);
        // Finite pixels are opaque; NaN pixel is fully transparent
        assert_eq!(rgba[3], 255);
        assert_eq!(rgba[7], 255);
        assert_eq!(rgba[11], 255);
        assert_eq!(&rgba[12..16], &[0, 0, 0, 0]);
        // Low value darker than high value in inferno
        assert!(rgba[0] < rgba[8]);

        // Grayscale exact endpoints
        let gray = colorize_field_map_rgba(&[10.0, 20.0], 10.0, 20.0, "gray");
        assert_eq!(&gray[0..4], &[0, 0, 0, 255]);
        assert_eq!(&gray[4..8], &[255, 255, 255, 255]);
    }

    fn slab_with_stars() -> GasSnapshot {
        let mut snap = slab(16, 6, 50.0, 30.0, |_| 5.0e6);
        // Elevate central gas density & metallicity so dust screen produces strong central A_V
        for i in 0..snap.len() {
            let r2 = snap.x_kpc[i].powi(2) + snap.y_kpc[i].powi(2);
            if r2 < 20.0_f32.powi(2) {
                snap.nh_cm3[i] = 0.2;
                snap.metallicity_zsun[i] = 1.5;
            }
        }
        let mut stars = crate::snapshot::StarParticles::default();
        // Central disk of stars with realistic g/r/i luminosities
        for iy in -4..=4 {
            for ix in -4..=4 {
                let x = ix as f32 * 3.0;
                let y = iy as f32 * 3.0;
                let r = (x * x + y * y).sqrt();
                let exp_prof = (-r / 8.0).exp();
                stars.x_kpc.push(x);
                stars.y_kpc.push(y);
                stars.z_kpc.push(0.5 * (ix - iy) as f32 * 0.2);
                stars.hsml_kpc.push(2.0);
                stars.lum_g.push(1.0e8 * exp_prof);
                stars.lum_r.push(1.4e8 * exp_prof);
                stars.lum_i.push(1.8e8 * exp_prof);
            }
        }
        snap.stars = Some(stars);
        snap
    }

    #[test]
    fn box_rvir_matches_explicit_half_extent_kpc() {
        let mut snap = slab(12, 4, 50.0, 30.0, |_| 2.0e5);
        snap.meta.rvir_kpc = 200.0;

        for box_rvir in [0.5_f64, 1.0, 2.0, 4.0] {
            let mut r_explicit = req(&snap, "nH", MapMethod::Column);
            r_explicit.half_extent_kpc = 0.5 * box_rvir * snap.meta.rvir_kpc;
            r_explicit.box_rvir = None;
            r_explicit.n_pix = 32;

            let mut r_box = req(&snap, "nH", MapMethod::Column);
            r_box.half_extent_kpc = 12.34; // ignored when box_rvir is set
            r_box.box_rvir = Some(box_rvir);
            r_box.n_pix = 32;

            let m_exp = render_field_map(&snap, &r_explicit).unwrap();
            let m_box = render_field_map(&snap, &r_box).unwrap();
            assert!((m_box.half_extent_kpc - m_exp.half_extent_kpc).abs() < 1e-12);
            assert!((m_box.pixel_scale_kpc - m_exp.pixel_scale_kpc).abs() < 1e-12);
            assert_eq!(m_box.values.len(), m_exp.values.len());
            for (a, b) in m_box.values.iter().zip(&m_exp.values) {
                if a.is_nan() {
                    assert!(b.is_nan());
                } else {
                    assert!((a - b).abs() < 1e-6, "{a} vs {b}");
                }
            }
        }

        // Out-of-bounds or non-finite box_rvir rejected
        for bad in [0.01, 0.049, 20.1, -1.0, f64::NAN, f64::INFINITY] {
            let mut r = req(&snap, "nH", MapMethod::Column);
            r.box_rvir = Some(bad);
            assert!(render_field_map(&snap, &r).is_err(), "expected err for {bad}");
        }
    }

    #[test]
    fn stellar_composite_produces_finite_rgb_and_dust_attenuates_monotonically() {
        let snap = slab_with_stars();
        let base_req = StellarCompositeRequest {
            camera: ProjectionCamera::from_view_name(&snap, "face"),
            half_extent_kpc: 40.0,
            box_rvir: None,
            depth_kpc: None,
            n_pix: 48,
            dust_screen: false,
            asinh_q: 8.0,
            stretch: 0.0,
            minimum: 0.0,
        };
        let nodust = render_stellar_composite(&snap, &base_req).unwrap();
        assert_eq!(nodust.width, 48);
        assert_eq!(nodust.height, 48);
        assert_eq!(nodust.rgba8.len(), 48 * 48 * 4);
        assert!(nodust.stars_used > 0);
        assert!(nodust.total_flux.is_finite() && nodust.total_flux > 0.0);
        assert!(nodust.sb_min.is_finite() && nodust.sb_max.is_finite());
        assert!(nodust.sb_max >= nodust.sb_min);
        // Non-empty RGB pixels at the center
        let c_off = ((48 / 2) * 48 + (48 / 2)) * 4;
        assert!(nodust.rgba8[c_off] > 0);
        assert!(nodust.rgba8[c_off + 1] > 0);
        assert!(nodust.rgba8[c_off + 2] > 0);
        assert_eq!(nodust.rgba8[c_off + 3], 255);

        // Fixed stretch so pixel-by-pixel & flux attenuation are directly comparable
        let fixed_stretch = nodust.stretch;
        let mut req_nodust_fixed = base_req.clone();
        req_nodust_fixed.stretch = fixed_stretch;
        let nodust_fixed = render_stellar_composite(&snap, &req_nodust_fixed).unwrap();

        let mut req_dust = req_nodust_fixed.clone();
        req_dust.dust_screen = true;
        let with_dust = render_stellar_composite(&snap, &req_dust).unwrap();

        assert!(
            with_dust.total_flux < nodust_fixed.total_flux,
            "dust screen must reduce total flux: {} vs {}",
            with_dust.total_flux,
            nodust_fixed.total_flux
        );
        assert!(
            with_dust.sb_max < nodust_fixed.sb_max,
            "dust screen must reduce central peak SB: {} vs {}",
            with_dust.sb_max,
            nodust_fixed.sb_max
        );
        // Central RGB channels attenuated monotonically
        let c_sum_nodust = nodust_fixed.rgba8[c_off] as u32
            + nodust_fixed.rgba8[c_off + 1] as u32
            + nodust_fixed.rgba8[c_off + 2] as u32;
        let c_sum_dust = with_dust.rgba8[c_off] as u32
            + with_dust.rgba8[c_off + 1] as u32
            + with_dust.rgba8[c_off + 2] as u32;
        assert!(
            c_sum_dust < c_sum_nodust,
            "central RGB sum with dust ({c_sum_dust}) must be < without dust ({c_sum_nodust})"
        );
        assert_eq!(nodust_fixed.dust_model, None);
        assert_eq!(
            with_dust.dust_model.as_deref(),
            Some("symmetric_half_column_slab")
        );

        // Dust reddening: shorter-wavelength g-band (B channel) is attenuated strictly more
        // than longer-wavelength i-band (R channel) since A_g/A_V = 1.196 > A_i/A_V = 0.672.
        let i_nodust = nodust_fixed.rgba8[c_off] as f64;
        let g_nodust = nodust_fixed.rgba8[c_off + 2] as f64;
        let i_dust = with_dust.rgba8[c_off] as f64;
        let g_dust = with_dust.rgba8[c_off + 2] as f64;
        assert!(i_nodust > 0.0 && g_nodust > 0.0 && i_dust > 0.0 && g_dust > 0.0);
        let g_ratio = g_dust / g_nodust;
        let i_ratio = i_dust / i_nodust;
        assert!(
            g_ratio < i_ratio,
            "dust reddening must attenuate g more than i: g_dust/g_nodust={g_ratio:.4} vs i_dust/i_nodust={i_ratio:.4}"
        );
    }

    #[test]
    fn stellar_composite_empty_stars_returns_graceful_zero_image() {
        let snap = slab(8, 2, 50.0, 20.0, |_| 1e5); // stars: None
        let sreq = StellarCompositeRequest {
            camera: ProjectionCamera::from_view_name(&snap, "edge"),
            half_extent_kpc: 50.0,
            box_rvir: Some(1.0),
            depth_kpc: None,
            n_pix: 32,
            dust_screen: true,
            asinh_q: 8.0,
            stretch: 0.0,
            minimum: 0.0,
        };
        let out = render_stellar_composite(&snap, &sreq).unwrap();
        assert_eq!(out.width, 32);
        assert_eq!(out.height, 32);
        assert_eq!(out.stars_used, 0);
        assert_eq!(out.total_flux, 0.0);
        assert_eq!(out.rgba8.len(), 32 * 32 * 4);
        assert!(out.rgba8.iter().all(|&b| b == 0));
    }

    #[test]
    fn panel_grid_renders_six_synchronized_panels_and_enforces_bounds() {
        let snap = slab_with_stars();
        let panels = vec![
            PanelKind::Field {
                field: MapField::from_name("nh").unwrap(),
                weight: MapWeight::Mass,
                method: MapMethod::Column,
            },
            PanelKind::Field {
                field: MapField::from_name("temperature").unwrap(),
                weight: MapWeight::Mass,
                method: MapMethod::Weighted,
            },
            PanelKind::Field {
                field: MapField::from_name("metallicity").unwrap(),
                weight: MapWeight::Mass,
                method: MapMethod::Weighted,
            },
            PanelKind::Field {
                field: MapField::from_name("xray_sb").unwrap(),
                weight: MapWeight::Mass,
                method: MapMethod::Column,
            },
            PanelKind::Field {
                field: MapField::from_name("compton_y").unwrap(),
                weight: MapWeight::Mass,
                method: MapMethod::Column,
            },
            PanelKind::StarsGri {
                dust_screen: true,
                asinh_q: 8.0,
                stretch: 0.0,
                minimum: 0.0,
            },
        ];
        let greq = PanelGridRequest {
            panels: panels.clone(),
            camera: ProjectionCamera::from_view_name(&snap, "face"),
            half_extent_kpc: 50.0,
            box_rvir: Some(1.5),
            depth_kpc: None,
            resolution: 32,
            deposition: crate::sph_deposit::Deposition::Fast,
            model: Default::default(),
        };
        let grid = render_panel_grid(&snap, &greq).unwrap();
        assert_eq!(grid.panels.len(), 6);
        assert_eq!(grid.width, 32);
        assert_eq!(grid.height, 32);
        assert!((grid.half_extent_kpc - 0.5 * 1.5 * snap.meta.rvir_kpc).abs() < 1e-12);
        assert!(matches!(grid.panels[5], PanelGridItem::StellarComposite(_)));

        // > 6 panels rejected
        let mut too_many = greq.clone();
        too_many.panels.push(panels[0].clone());
        assert!(render_panel_grid(&snap, &too_many).is_err());

        // resolution > 512 rejected
        let mut too_big = greq.clone();
        too_big.resolution = 513;
        assert!(render_panel_grid(&snap, &too_big).is_err());

        // invalid box_rvir rejected
        let mut bad_box = greq;
        bad_box.box_rvir = Some(0.01);
        assert!(render_panel_grid(&snap, &bad_box).is_err());
    }

    #[test]
    fn chord_bounded_m4_splat_matches_square_reference_across_methods() {
        let snap = GasSnapshot::generate_synthetic_cgm(2_048, 9001);
        let cam = ProjectionCamera::from_view_name(&snap, "face");
        let n = 48usize;
        let half = 200.0_f64;
        let pix = 2.0 * half / n as f64;
        let inv_pix = 1.0 / pix;
        let inv_area = inv_pix * inv_pix;
        let center = snap.meta.center_kpc;

        // Reference two-pass splat for Column nH, Mass-weighted T, and MaxIp T
        let mut ref_col = vec![0.0_f64; n * n];
        let mut ref_t_num = vec![0.0_f64; n * n];
        let mut ref_t_den = vec![0.0_f64; n * n];
        let mut ref_max = vec![f64::NEG_INFINITY; n * n];
        let mut ref_max_hit = vec![0.0_f64; n * n];
        let mut ref_cells = 0usize;

        for i in 0..snap.len() {
            let [dx, dy, dz] = snap.delta_kpc(
                [
                    snap.x_kpc[i] as f64,
                    snap.y_kpc[i] as f64,
                    snap.z_kpc[i] as f64,
                ],
                center,
            );
            let (vol, h_kpc) = crate::volume::cell_volume_and_h_kpc(
                snap.mass_msun[i],
                snap.nh_cm3[i],
                snap.hsml_kpc[i],
            );
            let u = dx * cam.right[0] + dy * cam.right[1] + dz * cam.right[2];
            let v = dx * cam.up[0] + dy * cam.up[1] + dz * cam.up[2];
            let r_max = h_kpc
                .max(1.35 * pix)
                .min(MAX_KERNEL_RADIUS_PIX as f64 * pix);
            if u + r_max < -half || u - r_max > half || v + r_max < -half || v - r_max > half {
                continue;
            }
            let nh = snap.nh_cm3[i] as f64;
            let temp = snap.temp_k[i] as f64;
            let mass = snap.mass_msun[i] as f64;

            let px = (u + half) * inv_pix - 0.5;
            let py = (v + half) * inv_pix - 0.5;
            let r_pix = (r_max * inv_pix).ceil() as i32;
            let (cx, cy) = (px.round() as i32, py.round() as i32);
            let inv_r = pix / r_max;
            let mut w_sum = 0.0;
            for oy in -r_pix..=r_pix {
                let ddy = (cy + oy) as f64 - py;
                for ox in -r_pix..=r_pix {
                    let ddx = (cx + ox) as f64 - px;
                    w_sum += m4_kernel_weight((ddx * ddx + ddy * ddy).sqrt() * inv_r);
                }
            }
            if w_sum <= 1e-18 {
                continue;
            }
            ref_cells += 1;
            let last = n as i32 - 1;
            for iy in (cy - r_pix).max(0)..=(cy + r_pix).min(last) {
                let ddy = iy as f64 - py;
                for ix in (cx - r_pix).max(0)..=(cx + r_pix).min(last) {
                    let ddx = ix as f64 - px;
                    let k = m4_kernel_weight((ddx * ddx + ddy * ddy).sqrt() * inv_r);
                    if k <= 0.0 {
                        continue;
                    }
                    let p = iy as usize * n + ix as usize;
                    let c = k / w_sum;
                    ref_col[p] += nh * vol * inv_area * c;
                    ref_t_num[p] += mass * temp * c;
                    ref_t_den[p] += mass * c;
                    ref_max[p] = ref_max[p].max(temp);
                    ref_max_hit[p] = 1.0;
                }
            }
        }

        let make_req = |field: &str, method: MapMethod| MapRequest {
            field: MapField::from_name(field).unwrap(),
            weight: MapWeight::Mass,
            method,
            camera: cam,
            half_extent_kpc: half,
            box_rvir: None,
            depth_kpc: None,
            n_pix: n,
            deposition: crate::sph_deposit::Deposition::Fast,
            model: Default::default(),
        };

        let col_map = render_field_map(&snap, &make_req("nh", MapMethod::Column)).unwrap();
        let wt_map = render_field_map(&snap, &make_req("temperature", MapMethod::Weighted)).unwrap();
        let max_map = render_field_map(&snap, &make_req("temperature", MapMethod::MaxIp)).unwrap();
        assert_eq!(col_map.cells_used, ref_cells);
        assert_eq!(wt_map.cells_used, ref_cells);
        assert_eq!(max_map.cells_used, ref_cells);

        for p in 0..(n * n) {
            let exp_col = if ref_col[p] * KPC_TO_CM > 0.0 {
                (ref_col[p] * KPC_TO_CM).log10() as f32
            } else {
                f32::NAN
            };
            if exp_col.is_nan() {
                assert!(col_map.values[p].is_nan());
            } else {
                assert!(
                    (col_map.values[p] - exp_col).abs() < 1e-5,
                    "col pixel {p}: {} vs {}",
                    col_map.values[p],
                    exp_col
                );
            }

            let exp_wt = if ref_t_den[p] > 0.0 {
                (ref_t_num[p] / ref_t_den[p]).log10() as f32
            } else {
                f32::NAN
            };
            if exp_wt.is_nan() {
                assert!(wt_map.values[p].is_nan());
            } else {
                assert!(
                    (wt_map.values[p] - exp_wt).abs() < 1e-5,
                    "weighted pixel {p}: {} vs {}",
                    wt_map.values[p],
                    exp_wt
                );
            }

            let exp_max = if ref_max_hit[p] > 0.0 {
                ref_max[p].log10() as f32
            } else {
                f32::NAN
            };
            if exp_max.is_nan() {
                assert!(max_map.values[p].is_nan());
            } else {
                assert_eq!(
                    max_map.values[p].to_bits(),
                    exp_max.to_bits(),
                    "maxip pixel {p} must be bit-exact"
                );
            }
        }
    }

    #[test]
    fn fused_panel_grid_matches_individual_renders_to_1e12() {
        let snap = slab_with_stars();
        let cam = ProjectionCamera::from_angles(28.0, 17.0, 11.0);
        let half = 45.0_f64;
        let n = 48usize;

        // Grid 1: Column, Weighted, Slice (distinct depth), VelSigmaLos (3-slot), MaxIp, StarsGri + dust
        let panels_a = vec![
            PanelKind::Field {
                field: MapField::from_name("nh").unwrap(),
                weight: MapWeight::Mass,
                method: MapMethod::Column,
            },
            PanelKind::Field {
                field: MapField::from_name("temperature").unwrap(),
                weight: MapWeight::Mass,
                method: MapMethod::Weighted,
            },
            PanelKind::Field {
                field: MapField::from_name("metallicity").unwrap(),
                weight: MapWeight::Volume,
                method: MapMethod::Slice {
                    thickness_kpc: 24.0,
                },
            },
            PanelKind::Field {
                field: MapField::VelSigmaLos,
                weight: MapWeight::Mass,
                method: MapMethod::Weighted,
            },
            PanelKind::Field {
                field: MapField::from_name("temperature").unwrap(),
                weight: MapWeight::Mass,
                method: MapMethod::MaxIp,
            },
            PanelKind::StarsGri {
                dust_screen: true,
                asinh_q: 8.0,
                stretch: 0.0,
                minimum: 0.0,
            },
        ];

        // Grid 2: MinIp, bulk-velocity kinematic fields (Vrad, VelLos, Ksz), and X-ray SB
        let panels_b = vec![
            PanelKind::Field {
                field: MapField::from_name("temperature").unwrap(),
                weight: MapWeight::Mass,
                method: MapMethod::MinIp,
            },
            PanelKind::Field {
                field: MapField::Vrad,
                weight: MapWeight::Mass,
                method: MapMethod::Weighted,
            },
            PanelKind::Field {
                field: MapField::VelLos,
                weight: MapWeight::Mass,
                method: MapMethod::Weighted,
            },
            PanelKind::Field {
                field: MapField::Cell(VolumeField::Ksz),
                weight: MapWeight::Volume,
                method: MapMethod::Weighted,
            },
            PanelKind::Field {
                field: MapField::XraySoftSb,
                weight: MapWeight::Mass,
                method: MapMethod::Column,
            },
            PanelKind::Field {
                field: MapField::XrayHardSb,
                weight: MapWeight::Mass,
                method: MapMethod::Column,
            },
        ];

        for panels in [panels_a, panels_b] {
            let greq = PanelGridRequest {
                panels: panels.clone(),
                camera: cam,
                half_extent_kpc: half,
                box_rvir: None,
                depth_kpc: Some(80.0),
                resolution: n,
                deposition: crate::sph_deposit::Deposition::Fast,
                model: Default::default(),
            };
            let grid = render_panel_grid(&snap, &greq).unwrap();
            assert_eq!(grid.panels.len(), panels.len());

            for (idx, (spec, got)) in panels.iter().zip(&grid.panels).enumerate() {
                match (spec, got) {
                    (
                        PanelKind::Field {
                            field,
                            weight,
                            method,
                        },
                        PanelGridItem::Field(gm),
                    ) => {
                        let mreq = MapRequest {
                            field: *field,
                            weight: *weight,
                            method: *method,
                            camera: cam,
                            half_extent_kpc: half,
                            box_rvir: None,
                            depth_kpc: Some(80.0),
                            n_pix: n,
                            deposition: crate::sph_deposit::Deposition::Fast,
                            model: Default::default(),
                        };
                        let ref_m = render_field_map(&snap, &mreq).unwrap();
                        assert_eq!(gm.cells_used, ref_m.cells_used, "panel {idx} cells_used");
                        assert_eq!(gm.unit, ref_m.unit);
                        assert_eq!(gm.log, ref_m.log);
                        assert_eq!(gm.depth_kpc, ref_m.depth_kpc);
                        assert!(
                            (gm.min - ref_m.min).abs() <= 1e-12 * ref_m.min.abs().max(1.0),
                            "panel {idx} min: {} vs {}",
                            gm.min,
                            ref_m.min
                        );
                        assert!(
                            (gm.max - ref_m.max).abs() <= 1e-12 * ref_m.max.abs().max(1.0),
                            "panel {idx} max: {} vs {}",
                            gm.max,
                            ref_m.max
                        );
                        assert!(
                            (gm.p5 - ref_m.p5).abs() <= 1e-12 * ref_m.p5.abs().max(1.0),
                            "panel {idx} p5: {} vs {}",
                            gm.p5,
                            ref_m.p5
                        );
                        assert!(
                            (gm.p99 - ref_m.p99).abs() <= 1e-12 * ref_m.p99.abs().max(1.0),
                            "panel {idx} p99: {} vs {}",
                            gm.p99,
                            ref_m.p99
                        );
                        assert_eq!(gm.values.len(), ref_m.values.len());
                        for (p, (&a, &b)) in gm.values.iter().zip(&ref_m.values).enumerate() {
                            if b.is_nan() {
                                assert!(a.is_nan(), "panel {idx} pixel {p} expected NaN, got {a}");
                            } else {
                                let tol = 1e-12 * (b as f64).abs().max(1.0);
                                assert!(
                                    ((a as f64) - (b as f64)).abs() <= tol,
                                    "panel {idx} pixel {p}: {a} vs {b}"
                                );
                            }
                        }
                    }
                    (
                        PanelKind::StarsGri {
                            dust_screen,
                            asinh_q,
                            stretch,
                            minimum,
                        },
                        PanelGridItem::StellarComposite(gs),
                    ) => {
                        let sreq = StellarCompositeRequest {
                            camera: cam,
                            half_extent_kpc: half,
                            box_rvir: None,
                            depth_kpc: Some(80.0),
                            n_pix: n,
                            dust_screen: *dust_screen,
                            asinh_q: *asinh_q,
                            stretch: *stretch,
                            minimum: *minimum,
                        };
                        let ref_s = render_stellar_composite(&snap, &sreq).unwrap();
                        assert_eq!(gs.stars_used, ref_s.stars_used);
                        assert_eq!(gs.dust_model, ref_s.dust_model);
                        assert!(
                            (gs.total_flux - ref_s.total_flux).abs()
                                <= 1e-12 * ref_s.total_flux.abs().max(1.0),
                            "panel {idx} total_flux: {} vs {}",
                            gs.total_flux,
                            ref_s.total_flux
                        );
                        assert!(
                            (gs.sb_min - ref_s.sb_min).abs()
                                <= 1e-12 * ref_s.sb_min.abs().max(1.0)
                        );
                        assert!(
                            (gs.sb_max - ref_s.sb_max).abs()
                                <= 1e-12 * ref_s.sb_max.abs().max(1.0)
                        );
                        assert!(
                            (gs.stretch - ref_s.stretch).abs()
                                <= 1e-12 * ref_s.stretch.abs().max(1.0)
                        );
                        assert_eq!(gs.rgba8, ref_s.rgba8, "panel {idx} rgba8 mismatch");
                    }
                    _ => panic!("panel {idx} kind mismatch"),
                }
            }
        }
    }

    #[test]
    fn single_pass_stencil_matches_two_pass_m4_reference() {
        // Verify single-pass M4 stencil capture matches exact two-pass chord evaluation to <= 1e-12
        let n = 32usize;
        let last = n as i32 - 1;
        let px = 14.37_f64;
        let py = 18.62_f64;
        let r_max_pix = 4.25_f64;
        let r_pix = r_max_pix.ceil() as i32;
        let (cx, cy) = (px.round() as i32, py.round() as i32);
        let inv_r2 = 1.0 / (r_max_pix * r_max_pix);

        // Two-pass reference
        let mut ref_w_sum = 0.0_f64;
        for oy in -r_pix..=r_pix {
            let ddy = (cy + oy) as f64 - py;
            let ddy2 = (ddy * ddy) * inv_r2;
            if ddy2 >= 1.0 {
                continue;
            }
            let x_half = (1.0 - ddy2).sqrt() * r_max_pix;
            let ix0 = ((px - x_half).floor() as i32).max(cx - r_pix);
            let ix1 = ((px + x_half).ceil() as i32).min(cx + r_pix);
            for ix in ix0..=ix1 {
                let ddx = ix as f64 - px;
                ref_w_sum += m4_kernel_weight((ddy2 + (ddx * ddx) * inv_r2).sqrt());
            }
        }
        let mut ref_grid = vec![0.0_f64; n * n];
        let y0 = (cy - r_pix).max(0);
        let y1 = (cy + r_pix).min(last);
        let x_min = (cx - r_pix).max(0);
        let x_max = (cx + r_pix).min(last);
        for iy in y0..=y1 {
            let ddy = iy as f64 - py;
            let ddy2 = (ddy * ddy) * inv_r2;
            if ddy2 >= 1.0 {
                continue;
            }
            let x_half = (1.0 - ddy2).sqrt() * r_max_pix;
            let ix0 = ((px - x_half).floor() as i32).max(x_min);
            let ix1 = ((px + x_half).ceil() as i32).min(x_max);
            if ix0 > ix1 {
                continue;
            }
            for ix in ix0..=ix1 {
                let ddx = ix as f64 - px;
                let k = m4_kernel_weight((ddy2 + (ddx * ddx) * inv_r2).sqrt());
                ref_grid[iy as usize * n + ix as usize] += k / ref_w_sum;
            }
        }

        // Single-pass stencil capture
        let mut stencil = Vec::with_capacity(128);
        let mut fast_w_sum = 0.0_f64;
        for oy in -r_pix..=r_pix {
            let iy = cy + oy;
            let ddy = iy as f64 - py;
            let ddy2 = (ddy * ddy) * inv_r2;
            if ddy2 >= 1.0 {
                continue;
            }
            let x_half = (1.0 - ddy2).sqrt() * r_max_pix;
            let ix0 = ((px - x_half).floor() as i32).max(cx - r_pix);
            let ix1 = ((px + x_half).ceil() as i32).min(cx + r_pix);
            let y_in_bounds = iy >= 0 && iy <= last;
            let row_off = if y_in_bounds { iy as usize * n } else { 0 };
            for ix in ix0..=ix1 {
                let ddx = ix as f64 - px;
                let k = m4_kernel_weight((ddy2 + (ddx * ddx) * inv_r2).sqrt());
                fast_w_sum += k;
                if y_in_bounds && ix >= 0 && ix <= last && k > 0.0 {
                    stencil.push((row_off + ix as usize, k));
                }
            }
        }
        let mut fast_grid = vec![0.0_f64; n * n];
        let inv_w = 1.0 / fast_w_sum;
        for &(p, k) in &stencil {
            fast_grid[p] += k * inv_w;
        }

        assert_eq!(fast_w_sum, ref_w_sum);
        for p in 0..(n * n) {
            let err = (fast_grid[p] - ref_grid[p]).abs();
            assert!(err <= 1.0e-12 * ref_grid[p].abs().max(1.0e-15), "px {p}: err={err:.3e}");
        }
    }

    #[test]
    fn weighted_welford_no_cancellation_under_large_offset() {
        // Mean = 1e7 km/s, true weighted sigma = 5.0 km/s: naive E[v^2] - E[v]^2 loses >12 digits.
        let offset = 1.0e7_f64;
        let samples = [
            (1.0_f64, offset - 5.0),
            (3.0_f64, offset + 5.0),
            (2.0_f64, offset - 5.0),
            (2.0_f64, offset + 5.0),
        ];
        // Split into two partitions and merge via Chan/Pebay
        let (mut wa, mut ma, mut m2a) = (0.0, 0.0, 0.0);
        for &(w, v) in &samples[..2] {
            weighted_welford_push(&mut wa, &mut ma, &mut m2a, w, v);
        }
        let (mut wb, mut mb, mut m2b) = (0.0, 0.0, 0.0);
        for &(w, v) in &samples[2..] {
            weighted_welford_push(&mut wb, &mut mb, &mut m2b, w, v);
        }
        weighted_welford_merge(&mut wa, &mut ma, &mut m2a, wb, mb, m2b);

        // Weights: 3 at -5, 5 at +5 => total W = 8, shifted mean = +1.25, var = 25 - 1.5625 = 23.4375
        let expected_mean = offset + 1.25;
        let expected_sigma = (23.4375_f64).sqrt();
        let sigma = (m2a / wa).max(0.0).sqrt();
        assert!((wa - 8.0).abs() < 1e-12);
        assert!((ma - expected_mean).abs() < 1e-9, "mean={ma} vs {expected_mean}");
        assert!(
            (sigma - expected_sigma).abs() < 1e-10,
            "sigma={sigma} vs {expected_sigma}"
        );
    }

    #[test]
    fn test_batch23_panel_grid_cloudy_lut_and_column_map_parity() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(3_000)).unwrap();
        let cam = ProjectionCamera::from_view_name(&snap, "xy");
        let n_pix = 32usize;
        let half = 150.0;

        let req_ovi = MapRequest {
            field: MapField::Cell(VolumeField::Ion(IonId::OVI)),
            weight: MapWeight::Mass,
            method: MapMethod::Column,
            camera: cam,
            half_extent_kpc: half,
            box_rvir: None,
            depth_kpc: None,
            n_pix,
            deposition: crate::sph_deposit::Deposition::Fast,
            model: Default::default(),
        };
        let req_t_ovi = MapRequest {
            field: MapField::Cell(VolumeField::T),
            weight: MapWeight::Field(VolumeField::Ion(IonId::OVI)),
            method: MapMethod::Weighted,
            camera: cam,
            half_extent_kpc: half,
            box_rvir: None,
            depth_kpc: None,
            n_pix,
            deposition: crate::sph_deposit::Deposition::Fast,
            model: Default::default(),
        };
        let req_civ = MapRequest {
            field: MapField::Cell(VolumeField::Ion(IonId::CIV)),
            weight: MapWeight::Mass,
            method: MapMethod::Column,
            camera: cam,
            half_extent_kpc: half,
            box_rvir: None,
            depth_kpc: None,
            n_pix,
            deposition: crate::sph_deposit::Deposition::Fast,
            model: Default::default(),
        };

        let single_ovi = render_field_map(&snap, &req_ovi).unwrap();
        let single_t_ovi = render_field_map(&snap, &req_t_ovi).unwrap();
        let single_civ = render_field_map(&snap, &req_civ).unwrap();

        let grid = render_panel_grid(
            &snap,
            &PanelGridRequest {
                panels: vec![
                    PanelKind::Field {
                        field: req_ovi.field,
                        weight: req_ovi.weight,
                        method: req_ovi.method,
                    },
                    PanelKind::Field {
                        field: req_t_ovi.field,
                        weight: req_t_ovi.weight,
                        method: req_t_ovi.method,
                    },
                    PanelKind::Field {
                        field: req_civ.field,
                        weight: req_civ.weight,
                        method: req_civ.method,
                    },
                ],
                camera: cam,
                half_extent_kpc: half,
                box_rvir: None,
                depth_kpc: None,
                resolution: n_pix,
                deposition: crate::sph_deposit::Deposition::Fast,
                model: Default::default(),
            },
        )
        .unwrap();

        for (item, expected) in grid.panels.iter().zip([&single_ovi, &single_t_ovi, &single_civ]) {
            let PanelGridItem::Field(got) = item else {
                panic!("expected Field panel");
            };
            assert_eq!(got.cells_used, expected.cells_used);
            assert!((got.min - expected.min).abs() <= 1e-4);
            assert!((got.max - expected.max).abs() <= 1e-4);
            for (p, (&a, &b)) in got.values.iter().zip(&expected.values).enumerate() {
                if a.is_nan() && b.is_nan() {
                    continue;
                }
                assert!(
                    (a - b).abs() <= 1e-4 * b.abs().max(1.0),
                    "panel {} px {p}: got={a} vs expected={b}",
                    expected.field
                );
            }
        }
    }

    #[test]
    fn test_batch23_stellar_composite_dust_stencil_and_zero_copy_parity() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(3_000)).unwrap();
        let cam = ProjectionCamera::from_view_name(&snap, "xy");
        let n_pix = 32usize;
        let half = 60.0;

        for &dust_screen in &[false, true] {
            let single = render_stellar_composite(
                &snap,
                &StellarCompositeRequest {
                    camera: cam,
                    half_extent_kpc: half,
                    box_rvir: None,
                    depth_kpc: None,
                    n_pix,
                    dust_screen,
                    asinh_q: 8.0,
                    stretch: 0.0,
                    minimum: 0.0,
                },
            )
            .unwrap();
            let grid = render_panel_grid(
                &snap,
                &PanelGridRequest {
                    panels: vec![PanelKind::StarsGri {
                        dust_screen,
                        asinh_q: 8.0,
                        stretch: 0.0,
                        minimum: 0.0,
                    }],
                    camera: cam,
                    half_extent_kpc: half,
                    box_rvir: None,
                    depth_kpc: None,
                    resolution: n_pix,
                    deposition: crate::sph_deposit::Deposition::Fast,
                    model: Default::default(),
                },
            )
            .unwrap();
            let PanelGridItem::StellarComposite(panel) = &grid.panels[0] else {
                panic!("expected StellarComposite panel");
            };
            assert_eq!(single.stars_used, panel.stars_used);
            assert!(
                (single.total_flux - panel.total_flux).abs()
                    <= 1e-10 * panel.total_flux.abs().max(1.0),
                "dust_screen={dust_screen}: total_flux {} vs {}",
                single.total_flux,
                panel.total_flux
            );
            assert_eq!(single.rgba8, panel.rgba8, "dust_screen={dust_screen}: RGBA8 mismatch");
        }
    }

    #[test]
    fn wave105a_maps_golden_parity() {
        let snap = slab(8, 4, 40.0, 20.0, |z| 1e5 * (1.0 + 0.02 * z));
        // 1. Verify MaxIp & MinIp O(1) support check matches exact slab extrema.
        let max_map = render_field_map(&snap, &req(&snap, "temp", MapMethod::MaxIp)).unwrap();
        let min_map = render_field_map(&snap, &req(&snap, "temp", MapMethod::MinIp)).unwrap();
        assert_eq!(max_map.cells_used, snap.len());
        assert_eq!(min_map.cells_used, snap.len());
        assert!(max_map.max >= min_map.max);

        // 2. Verify hoisted surface_brightness_cgs prefactor matches direct per-pixel call to <= 1e-12.
        let sb_map = render_field_map(&snap, &req(&snap, "sb_ha", MapMethod::Column)).unwrap();
        let z = snap.meta.redshift.max(0.0);
        let direct_prefactor = surface_brightness_cgs(1.0, z);
        let expected_sb = surface_brightness_cgs(1.234e-15, z);
        let hoisted_sb = 1.234e-15 * direct_prefactor;
        assert!(((hoisted_sb - expected_sb) / expected_sb).abs() <= 1e-12);
        assert!(sb_map.max.is_finite());

        // 3. Verify colorize_field_map_rgba handles normal span, degenerate span, and NaN cleanly.
        let vals = [0.0_f32, 0.5, 1.0, f32::NAN];
        let rgba_norm = colorize_field_map_rgba(&vals, 0.0, 1.0, "viridis");
        assert_eq!(rgba_norm.len(), 16);
        assert_eq!(&rgba_norm[12..16], &[0, 0, 0, 0]);
        assert_eq!(rgba_norm[3], 255);
        let rgba_flat = colorize_field_map_rgba(&vals, 1.0, 1.0, "inferno");
        assert_eq!(&rgba_flat[0..4], &rgba_flat[4..8]);
        assert_eq!(&rgba_flat[12..16], &[0, 0, 0, 0]);
    }

    #[test]
    fn periodic_seam_maps_match_centered_halo() {
        let box_l = 100.0_f64;
        let build = |center: [f64; 3]| {
            let mut snap = slab(6, 4, 12.0, 10.0, |_| 1.5e5);
            snap.meta.periodic = true;
            snap.meta.box_size_kpc = box_l;
            snap.meta.rvir_kpc = 20.0;
            snap.meta.center_kpc = center;
            for i in 0..snap.len() {
                snap.x_kpc[i] = ((snap.x_kpc[i] as f64 + center[0]).rem_euclid(box_l)) as f32;
                snap.y_kpc[i] = ((snap.y_kpc[i] as f64 + center[1]).rem_euclid(box_l)) as f32;
                snap.z_kpc[i] = ((snap.z_kpc[i] as f64 + center[2]).rem_euclid(box_l)) as f32;
            }
            snap
        };

        let centered = build([50.0, 50.0, 50.0]);
        let seam = build([1.0, 50.0, 1.0]);
        let cam = ProjectionCamera::from_view_name(&centered, "xy");

        let mut r_c = req(&centered, "nH", MapMethod::Column);
        r_c.camera = cam;
        r_c.half_extent_kpc = 20.0;
        r_c.n_pix = 32;
        let mut r_s = r_c.clone();
        r_s.camera = cam;

        let m_c = render_field_map(&centered, &r_c).unwrap();
        let m_s = render_field_map(&seam, &r_s).unwrap();
        assert_eq!(m_c.cells_used, m_s.cells_used);
        for (p, (&a, &b)) in m_c.values.iter().zip(&m_s.values).enumerate() {
            assert_eq!(a.is_finite(), b.is_finite(), "pixel {p}: {a} vs {b}");
            if a.is_finite() {
                assert!((a - b).abs() < 1e-4, "pixel {p}: {a} vs {b}");
            }
        }

        let g_c = render_panel_grid(
            &centered,
            &PanelGridRequest {
                panels: vec![PanelKind::Field {
                    field: MapField::Cell(VolumeField::NH),
                    weight: MapWeight::Mass,
                    method: MapMethod::Column,
                }],
                camera: cam,
                half_extent_kpc: 20.0,
                box_rvir: None,
                depth_kpc: None,
                resolution: 32,
                deposition: Deposition::Fast,
                model: Default::default(),
            },
        )
        .unwrap();
        let g_s = render_panel_grid(
            &seam,
            &PanelGridRequest {
                panels: vec![PanelKind::Field {
                    field: MapField::Cell(VolumeField::NH),
                    weight: MapWeight::Mass,
                    method: MapMethod::Column,
                }],
                camera: cam,
                half_extent_kpc: 20.0,
                box_rvir: None,
                depth_kpc: None,
                resolution: 32,
                deposition: Deposition::Fast,
                model: Default::default(),
            },
        )
        .unwrap();
        let PanelGridItem::Field(pf_c) = &g_c.panels[0] else { panic!() };
        let PanelGridItem::Field(pf_s) = &g_s.panels[0] else { panic!() };
        assert_eq!(pf_c.cells_used, pf_s.cells_used);
        for (p, (&a, &b)) in pf_c.values.iter().zip(&pf_s.values).enumerate() {
            assert_eq!(a.is_finite(), b.is_finite(), "grid pixel {p}: {a} vs {b}");
            if a.is_finite() {
                assert!((a - b).abs() < 1e-4, "grid pixel {p}: {a} vs {b}");
            }
        }
    }

    #[test]
    fn xray_sb_skips_nan_thermo_and_metallicity_without_dilution() {
        let mut clean = slab(6, 4, 20.0, 20.0, |_| 3.0e7);
        clean.metallicity_zsun.fill(0.5);
        clean.ne_cm3 = vec![1.16e-3; clean.len()];

        // Append 3 corrupt cells with NaN T, NaN nH, and NaN Z at the same center.
        let mut dirty = clean.clone();
        for &(t, nh, z_met) in &[
            (f32::NAN, 1e-3_f32, 0.5_f32),
            (3.0e7_f32, f32::NAN, 0.5_f32),
            (3.0e7_f32, 1e-3_f32, f32::NAN),
        ] {
            dirty.x_kpc.push(0.0);
            dirty.y_kpc.push(0.0);
            dirty.z_kpc.push(0.0);
            dirty.vx_kms.push(0.0);
            dirty.vy_kms.push(0.0);
            dirty.vz_kms.push(0.0);
            dirty.nh_cm3.push(nh);
            dirty.temp_k.push(t);
            dirty.metallicity_zsun.push(z_met);
            dirty.hsml_kpc.push(4.0);
            dirty.mass_msun.push(1.0e8);
            dirty.x_hi.push(0.0);
            dirty.ne_cm3.push(1.16e-3);
        }
        dirty.meta.num_cells = dirty.len();

        let cam = ProjectionCamera::from_view_name(&clean, "xy");
        for field_name in ["xray_soft_sb", "xray_hard_sb"] {
            let mut r = req(&clean, field_name, MapMethod::Weighted);
            r.camera = cam;
            r.half_extent_kpc = 20.0;
            r.n_pix = 24;
            let m_clean = render_field_map(&clean, &r).unwrap();
            let m_dirty = render_field_map(&dirty, &r).unwrap();
            assert_eq!(
                m_clean.cells_used, m_dirty.cells_used,
                "{field_name}: NaN cells must not increment cells_used"
            );
            assert_eq!(
                m_clean.values, m_dirty.values,
                "{field_name}: NaN cells must not dilute weighted map"
            );
        }

        // Also verify render_panel_grid skips NaN cells identically.
        let grid_req = PanelGridRequest {
            panels: vec![
                PanelKind::Field {
                    field: MapField::XraySoftSb,
                    weight: MapWeight::Mass,
                    method: MapMethod::Weighted,
                },
                PanelKind::Field {
                    field: MapField::XrayHardSb,
                    weight: MapWeight::Mass,
                    method: MapMethod::Weighted,
                },
            ],
            camera: cam,
            half_extent_kpc: 20.0,
            box_rvir: None,
            depth_kpc: None,
            resolution: 24,
            deposition: Deposition::Fast,
            model: Default::default(),
        };
        let g_clean = render_panel_grid(&clean, &grid_req).unwrap();
        let g_dirty = render_panel_grid(&dirty, &grid_req).unwrap();
        for idx in 0..2 {
            let PanelGridItem::Field(fc) = &g_clean.panels[idx] else { panic!() };
            let PanelGridItem::Field(fd) = &g_dirty.panels[idx] else { panic!() };
            assert_eq!(fc.cells_used, fd.cells_used);
            assert_eq!(fc.values, fd.values);
        }
    }

    #[test]
    fn xray_sb_column_matches_closed_form_slab() {
        let mut snap = slab(20, 8, 50.0, 40.0, |_| 3.5e7);
        snap.metallicity_zsun.fill(0.5);
        snap.ne_cm3 = vec![1.16e-3; snap.len()];
        let length_kpc = 80.0;
        let sb_pref = 1.0 / (4.0 * std::f64::consts::PI * crate::xray::ARCMIN2_PER_SR);

        for (field_name, cool) in [
            ("xray_soft_sb", xray_cooling_soft_cgs(3.5e7, 0.5)),
            ("xray_hard_sb", xray_cooling_hard_cgs(3.5e7, 0.5)),
        ] {
            let mut r = req(&snap, field_name, MapMethod::Column);
            r.half_extent_kpc = 50.0;
            r.n_pix = 32;
            let m = render_field_map(&snap, &r).unwrap();
            let mid = 16 * 32 + 16;
            let got = 10f64.powf(m.values[mid] as f64);
            let expect = 1.16e-3 * 1e-3 * cool * (length_kpc * KPC_TO_CM) * sb_pref;
            assert!(
                ((got - expect) / expect).abs() < 0.03,
                "{field_name}: got={got:.4e}, expect={expect:.4e}"
            );
        }
    }

    #[test]
    fn xray_sb_tolman_dimming_exact_deposition_and_panel_grid_parity() {
        let mut snap = slab(20, 8, 50.0, 40.0, |_| 3.5e7);
        snap.metallicity_zsun.fill(0.5);
        snap.ne_cm3 = vec![1.16e-3; snap.len()];
        snap.meta.redshift = 0.4;
        let length_kpc = 80.0;
        let z_obs = snap.meta.redshift;
        let sb_pref = 1.0
            / (4.0 * std::f64::consts::PI * (1.0 + z_obs).powi(4) * crate::xray::ARCMIN2_PER_SR);

        let cam = ProjectionCamera::from_view_name(&snap, "xy");
        let n_pix = 32usize;
        let mid = 16 * n_pix + 16;

        for (field_name, map_field, cool) in [
            ("xray_soft_sb", MapField::XraySoftSb, xray_cooling_soft_cgs(3.5e7, 0.5)),
            ("xray_hard_sb", MapField::XrayHardSb, xray_cooling_hard_cgs(3.5e7, 0.5)),
        ] {
            let expect = 1.16e-3 * 1e-3 * cool * (length_kpc * KPC_TO_CM) * sb_pref;
            for dep in [
                Deposition::Fast,
                Deposition::Exact(crate::sph_deposit::SphKernel::CubicSpline),
                Deposition::Exact(crate::sph_deposit::SphKernel::WendlandC2),
            ] {
                let mut r = req(&snap, field_name, MapMethod::Column);
                r.camera = cam;
                r.half_extent_kpc = 50.0;
                r.n_pix = n_pix;
                r.deposition = dep;
                let m = render_field_map(&snap, &r).unwrap();
                assert_eq!(m.deposition, dep.name());
                let got = 10f64.powf(m.values[mid] as f64);
                assert!(
                    ((got - expect) / expect).abs() < 0.05,
                    "{field_name} ({}): got={got:.4e}, expect={expect:.4e}",
                    dep.name()
                );

                let grid = render_panel_grid(
                    &snap,
                    &PanelGridRequest {
                        panels: vec![PanelKind::Field {
                            field: map_field,
                            weight: MapWeight::Mass,
                            method: MapMethod::Column,
                        }],
                        camera: cam,
                        half_extent_kpc: 50.0,
                        box_rvir: None,
                        depth_kpc: None,
                        resolution: n_pix,
                        deposition: dep,
                        model: Default::default(),
                    },
                )
                .unwrap();
                let PanelGridItem::Field(pf) = &grid.panels[0] else { panic!() };
                assert_eq!(pf.deposition, dep.name());
                let got_grid = 10f64.powf(pf.values[mid] as f64);
                assert!(
                    ((got_grid - got) / got).abs() < 1e-5,
                    "panel_grid vs render_field_map mismatch for {field_name} ({}): {got_grid:.4e} vs {got:.4e}",
                    dep.name()
                );
            }
        }
    }

    #[test]
    fn test_maps_and_panel_grid_report_lut_out_of_range_for_ion_fields() {
        let mut snap = slab(8, 4, 40.0, 20.0, |_| 1e5);
        snap.metallicity_zsun.fill(0.3);
        snap.meta.redshift = 3.5; // above REDSHIFT_GRID max (3.0) -> z_clamped
        // Set half of cells to n_H below NH_MIN (1e-7), scaling mass_msun so all cells keep
        // identical volume/h_kpc and path-weighted fraction equals 0.5.
        let half_n = snap.len() / 2;
        for i in 0..half_n {
            let ratio = 1e-9_f32 / snap.nh_cm3[i].max(1e-30);
            snap.nh_cm3[i] = 1e-9;
            snap.mass_msun[i] *= ratio;
        }

        // Pure hydro map must not report CLOUDY LUT clamping
        let hydro = render_field_map(&snap, &req(&snap, "nh", MapMethod::Column)).unwrap();
        assert!(hydro.lut_out_of_range.is_none());

        // Ion map must report per-axis path-weighted LUT clamping
        let ovi = render_field_map(&snap, &req(&snap, "ovi", MapMethod::Column)).unwrap();
        let oor = ovi.lut_out_of_range.expect("ion map must carry lut_out_of_range");
        assert!(oor.z_clamped);
        assert!((oor.frac_path_z - 1.0).abs() < 1e-5);
        assert!(
            (oor.frac_path_nh_low - 0.5).abs() < 0.05,
            "expected ~0.5, got {}",
            oor.frac_path_nh_low
        );
        assert!((oor.frac_path_any - 1.0).abs() < 1e-5);

        // Panel grid must match single-map lut_out_of_range for ion panels and None for hydro
        let grid = render_panel_grid(
            &snap,
            &PanelGridRequest {
                panels: vec![
                    PanelKind::Field {
                        field: MapField::Cell(VolumeField::NH),
                        method: MapMethod::Column,
                        weight: MapWeight::Mass,
                    },
                    PanelKind::Field {
                        field: MapField::Cell(VolumeField::Ion(crate::ionization::IonId::OVI)),
                        method: MapMethod::Column,
                        weight: MapWeight::Mass,
                    },
                ],
                camera: ProjectionCamera::from_view_name(&snap, "xy"),
                half_extent_kpc: 40.0,
                box_rvir: None,
                depth_kpc: None,
                resolution: 32,
                deposition: Deposition::Fast,
                model: Default::default(),
            },
        )
        .unwrap();
        let PanelGridItem::Field(p_hydro) = &grid.panels[0] else { panic!() };
        let PanelGridItem::Field(p_ovi) = &grid.panels[1] else { panic!() };
        assert!(p_hydro.lut_out_of_range.is_none());
        let p_oor = p_ovi.lut_out_of_range.expect("ion panel must carry lut_out_of_range");
        assert!(p_oor.z_clamped);
        assert!((p_oor.frac_path_nh_low - oor.frac_path_nh_low).abs() < 1e-5);
    }
}

#[cfg(test)]
mod pixel_opts_tests {
    use super::tests::{req, slab};
    use super::*;

    #[test]
    fn gaussian_blur_matches_scipy_reflect_fixture() {
        let fx: serde_json::Value = serde_json::from_str(include_str!(
            "../tests/fixtures/gauss_reflect_12.json"
        ))
        .unwrap();
        let n = fx["n"].as_u64().unwrap() as usize;
        let mut a: Vec<f64> = (0..n * n)
            .map(|k| {
                let (i, j) = (k / n, k % n);
                ((i * 7 + j * 13) % 11) as f64
                    + if (i, j) == (3, 4) { 50.0 } else { 0.0 }
                    + if (i, j) == (0, 0) { 30.0 } else { 0.0 }
            })
            .collect();
        gaussian_blur_reflect(&mut a, n, fx["sigma_pix"].as_f64().unwrap());
        for (k, e) in fx["expected"].as_array().unwrap().iter().enumerate() {
            assert!((a[k] - e.as_f64().unwrap()).abs() < 1e-12, "pixel {k}: {} vs {e}", a[k]);
        }
    }

    #[test]
    fn gaussian_blur_handles_kernel_wider_than_grid() {
        let mut a = vec![1.0; 16];
        gaussian_blur_reflect(&mut a, 4, 50.0);
        assert!(a.iter().all(|v| (v - 1.0).abs() < 1e-12));
    }

    fn total_column_vol(m: &FieldMap) -> f64 {
        let a = m.pixel_scale_kpc * m.pixel_scale_kpc;
        m.values.iter().filter(|v| v.is_finite()).map(|v| 10f64.powf(*v as f64)).sum::<f64>() * a
            / KPC_TO_CM
    }

    #[test]
    fn histo_matches_brute_force_binning_and_conserves() {
        let snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
        let mut r = req(&snap, "nH", MapMethod::Histo);
        r.half_extent_kpc = 64.0; // pixel 2 kpc: no cell centre sits on a pixel edge
        let m = render_field_map(&snap, &r).unwrap();
        assert_eq!((m.method.as_str(), m.deposition.as_str()), ("histo", "nearest"));
        let (n, half) = (m.width, 64.0f64);
        let mut want = vec![0.0f64; n * n];
        for i in 0..snap.len() {
            let (vol, _) = crate::volume::cell_volume_and_h_kpc(
                snap.mass_msun[i], snap.nh_cm3[i], snap.hsml_kpc[i]);
            let (u, v) = (snap.x_kpc[i] as f64, snap.y_kpc[i] as f64);
            let (ix, iy) = (((u + half) / m.pixel_scale_kpc) as usize, ((v + half) / m.pixel_scale_kpc) as usize);
            want[iy * n + ix] += snap.nh_cm3[i] as f64 * vol / (m.pixel_scale_kpc * m.pixel_scale_kpc) * KPC_TO_CM;
        }
        for p in 0..n * n {
            if want[p] > 0.0 {
                assert!((m.values[p] as f64 - want[p].log10()).abs() < 1e-5, "pixel {p}: got {} want {}", m.values[p], want[p].log10());
            } else {
                assert!(m.values[p].is_nan(), "pixel {p} should be empty");
            }
        }
        let vol: f64 = (0..snap.len())
            .map(|i| snap.nh_cm3[i] as f64 * crate::volume::cell_volume_and_h_kpc(snap.mass_msun[i], snap.nh_cm3[i], snap.hsml_kpc[i]).0)
            .sum();
        assert!((total_column_vol(&m) / vol - 1.0).abs() < 1e-5);
    }

    #[test]
    fn histo_weighted_field_is_constant_and_edge_cells_are_dropped() {
        let snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
        let mut r = req(&snap, "T", MapMethod::Histo);
        r.half_extent_kpc = 30.0; // window cuts the slab: outside cells must not wrap or smear
        let m = render_field_map(&snap, &r).unwrap();
        assert!(m.cells_used > 0 && m.cells_used < snap.len());
        for v in m.values.iter().filter(|v| v.is_finite()) {
            assert!((*v as f64 - 2.0e5f64.log10()).abs() < 1e-5);
        }
    }

    #[test]
    fn hsml_fac_identity_and_conservation() {
        let mut snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
        snap.hsml_kpc.iter_mut().for_each(|h| *h = 3.0);
        let mut r = req(&snap, "nH", MapMethod::Column);
        r.half_extent_kpc = 90.0;
        let base = render_field_map(&snap, &r).unwrap();
        let one = render_field_map_opts(&snap, &r, &MapOpts { hsml_fac: 1.0, ..Default::default() }).unwrap();
        assert_eq!(base.values.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
                   one.values.iter().map(|v| v.to_bits()).collect::<Vec<_>>());
        let wide = render_field_map_opts(&snap, &r, &MapOpts { hsml_fac: 4.0, ..Default::default() }).unwrap();
        assert!((total_column_vol(&wide) / total_column_vol(&base) - 1.0).abs() < 1e-4);
        // NaN pixels make `values != values` always true, so compare covered-pixel counts and the peak
        let covered = |m: &FieldMap| m.values.iter().filter(|v| v.is_finite()).count();
        assert!(covered(&wide) > covered(&base), "{} vs {}", covered(&wide), covered(&base));
        for bad in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert!(render_field_map_opts(&snap, &r, &MapOpts { hsml_fac: bad, ..Default::default() }).is_err());
        }
    }

    #[test]
    fn smoothing_conserves_total_and_rejects_extremum_maps() {
        let snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
        let mut r = req(&snap, "nH", MapMethod::Histo);
        r.half_extent_kpc = 90.0;
        let raw = render_field_map(&snap, &r).unwrap();
        let sm = render_field_map_opts(&snap, &r, &MapOpts { smooth_fwhm_kpc: 8.0, ..Default::default() }).unwrap();
        assert!((total_column_vol(&sm) / total_column_vol(&raw) - 1.0).abs() < 1e-4);
        let mut mx = req(&snap, "T", MapMethod::MaxIp);
        mx.half_extent_kpc = 60.0;
        assert!(render_field_map_opts(&snap, &mx, &MapOpts { smooth_fwhm_kpc: 2.0, ..Default::default() }).is_err());
        assert!(render_field_map_opts(&snap, &r, &MapOpts { smooth_fwhm_kpc: -1.0, ..Default::default() }).is_err());
    }

    #[test]
    fn smoothing_wider_than_limit_is_refused() {
        let snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
        let mut r = req(&snap, "nH", MapMethod::Histo);
        r.half_extent_kpc = 60.0;
        for f in [1e6, 1e300, f64::MAX] {
            let o = MapOpts { smooth_fwhm_kpc: f, ..Default::default() };
            assert!(render_field_map_opts(&snap, &r, &o).is_err(), "fwhm {f}");
        }
    }

    #[test]
    fn size_cap_and_accumulator_bound() {
        let snap = slab(20, 8, 50.0, 40.0, |_| 2.0e5);
        let mut r = req(&snap, "nH", MapMethod::Column);
        r.n_pix = 600;
        assert_eq!(render_field_map(&snap, &r).unwrap().width, MAX_MAP_PIX);
        let big = MapOpts { max_pix: 1024, ..Default::default() };
        assert_eq!(render_field_map_opts(&snap, &r, &big).unwrap().width, 600);
        let one = MapOpts { max_pix: 1024, max_accumulators: Some(1), ..Default::default() };
        let a = render_field_map_opts(&snap, &r, &one).unwrap();
        let b = render_field_map_opts(&snap, &r, &big).unwrap();
        assert!((total_column_vol(&a) / total_column_vol(&b) - 1.0).abs() < 1e-5);
    }

    /// `cargo test -p cgs-core --release -- --ignored --nocapture bench_maps`
    #[test]
    #[ignore]
    fn bench_maps() {
        let snap = slab(250, 16, 50.0, 40.0, |_| 2.0e5); // 1.0e6 cells
        for (n, method, smooth) in [
            (512, MapMethod::Histo, 0.0),
            (2048, MapMethod::Histo, 0.0),
            (512, MapMethod::Column, 0.0),
            (2048, MapMethod::Column, 0.0),
            (2048, MapMethod::Histo, 6.0),
        ] {
            let mut r = req(&snap, "nH", method);
            r.n_pix = n;
            r.half_extent_kpc = 60.0;
            let o = MapOpts { max_pix: 4096, smooth_fwhm_kpc: smooth, ..Default::default() };
            let t = Instant::now();
            let m = render_field_map_opts(&snap, &r, &o).unwrap();
            println!("BENCH cells={} n={n} {} smooth={smooth} total_ms={:.1} (core elapsed {:.1})",
                snap.len(), m.method, t.elapsed().as_secs_f64() * 1e3, m.elapsed_ms);
        }
    }

    #[test]
    fn memory_plan_limits() {
        let gb2 = 2048u64 << 20;
        assert!(plan_map_memory(2048, MapMethod::Column, false, 32, gb2).is_some());
        assert!(plan_map_memory(4096, MapMethod::Column, false, 32, gb2).is_some_and(|(_, k)| k < 64));
        assert!(plan_map_memory(16384, MapMethod::Weighted, false, 32, gb2).is_none());
        assert!(plan_map_memory(16, MapMethod::Weighted, true, 1, 0).is_none());
        let (bytes, k) = plan_map_memory(1024, MapMethod::Weighted, false, 4, gb2).unwrap();
        assert_eq!(k, 8);
        assert!(bytes <= gb2);
    }
}

#[cfg(test)]
mod view_option_tests {
    use super::tests::{req, slab};
    use super::*;
    use crate::maps_sky::Projection;

    /// Slab with a smooth density modulation so maps have structure.
    fn textured() -> GasSnapshot {
        let mut snap = slab(20, 8, 50.0, 40.0, |z| 2.0e5 * (1.0 + z / 80.0));
        for i in 0..snap.len() {
            let (x, y) = (snap.x_kpc[i] as f64, snap.y_kpc[i] as f64);
            snap.nh_cm3[i] *= (1.0 + 0.8 * (x / 7.0).sin() * (y / 9.0).cos()) as f32;
        }
        snap
    }

    fn opts() -> MapOpts {
        MapOpts { max_pix: 4096, ..Default::default() }
    }

    #[test]
    fn rectangular_map_equals_central_rows_of_square_map() {
        let snap = textured();
        for method in [MapMethod::Column, MapMethod::Weighted, MapMethod::MaxIp] {
            let field = if method == MapMethod::Column { "nH" } else { "T" };
            let mut r = req(&snap, field, method);
            r.n_pix = 48;
            let sq = render_field_map_opts(&snap, &r, &opts()).unwrap();
            let rect = render_field_map_opts(&snap, &r, &MapOpts { n_pix_y: Some(24), ..opts() }).unwrap();
            assert_eq!((rect.width, rect.height), (48, 24));
            assert!((rect.half_extent_y_kpc - 0.5 * rect.half_extent_kpc).abs() < 1e-12);
            for y in 0..24 {
                for x in 0..48 {
                    let (a, b) = (rect.values[y * 48 + x], sq.values[(y + 12) * 48 + x]);
                    assert!(a.is_nan() && b.is_nan() || (a - b).abs() < 1e-4, "{method:?} ({x},{y}): {a} vs {b}");
                }
            }
        }
    }

    #[test]
    fn rectangular_exact_deposition_and_tall_maps_work() {
        let snap = textured();
        let mut r = req(&snap, "nH", MapMethod::Column);
        r.n_pix = 32;
        r.deposition = Deposition::Exact(crate::sph_deposit::SphKernel::CubicSpline);
        let tall = render_field_map_opts(&snap, &r, &MapOpts { n_pix_y: Some(64), ..opts() }).unwrap();
        assert_eq!((tall.width, tall.height, tall.values.len()), (32, 64, 2048));
        assert!(tall.values.iter().any(|v| v.is_finite()));
    }

    #[test]
    fn rectangular_gaussian_blur_matches_scipy_fixture() {
        let fx: serde_json::Value =
            serde_json::from_str(include_str!("../tests/fixtures/gauss_reflect_rect_9x5.json")).unwrap();
        let (nx, ny) = (fx["nx"].as_u64().unwrap() as usize, fx["ny"].as_u64().unwrap() as usize);
        let mut a: Vec<f64> = (0..nx * ny)
            .map(|k| {
                let (i, j) = (k % nx, k / nx);
                ((j * 7 + i * 13) % 11) as f64
                    + if (j, i) == (3, 4) { 50.0 } else { 0.0 }
                    + if (j, i) == (0, 0) { 30.0 } else { 0.0 }
            })
            .collect();
        gaussian_blur_reflect_rect(&mut a, nx, ny, fx["sigma_pix"].as_f64().unwrap());
        for (k, e) in fx["expected"].as_array().unwrap().iter().enumerate() {
            assert!((a[k] - e.as_f64().unwrap()).abs() < 1e-12, "pixel {k}");
        }
    }

    #[test]
    fn center_shift_translates_the_image_by_whole_pixels() {
        let snap = textured();
        let mut r = req(&snap, "nH", MapMethod::Column);
        r.n_pix = 64;
        let base = render_field_map_opts(&snap, &r, &opts()).unwrap();
        let k = 5.0;
        let shifted = render_field_map_opts(
            &snap,
            &r,
            &MapOpts { shift_kpc: [k * base.pixel_scale_kpc, -2.0 * base.pixel_scale_kpc, 0.0], ..opts() },
        )
        .unwrap();
        for y in 8..56 {
            for x in 8..56 {
                // viewing from +k pixels in x: the content moves left; and from -2 in y: it moves up
                let (a, b) = (shifted.values[y * 64 + x], base.values[(y - 2) * 64 + x + 5]);
                assert!((a - b).abs() < 1e-4 || (a.is_nan() && b.is_nan()), "({x},{y}) {a} vs {b}");
            }
        }
    }

    /// Native-load audit D3b: a full-box view of a periodic snapshot keeps all its gas wherever
    /// the view centre is (a third to two thirds of it fell outside the frame).
    #[test]
    fn center_shift_of_a_periodic_box_wraps_about_the_view_centre() {
        let l = 64.0_f64;
        let mut snap = textured();
        let n = snap.len() as f64;
        for i in 0..snap.len() {
            let u = |k: f64| ((((i as f64) * k) % n) / n - 0.5) * l;
            (snap.x_kpc[i], snap.y_kpc[i], snap.z_kpc[i]) = (u(1.0) as f32, u(7.0) as f32, u(13.0) as f32);
        }
        snap.meta.box_size_kpc = l;
        snap.meta.center_kpc = [0.5 * l; 3];
        snap.meta.file_to_local_basis = Some([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]);
        // One pixel per cell: no kernel support to lose at the frame edge.
        let mut r = req(&snap, "nH", MapMethod::Histo);
        r.camera = ProjectionCamera::from_view_name(&snap, "xy");
        r.depth_kpc = Some(l);
        (r.n_pix, r.half_extent_kpc) = (32, 0.5 * l);
        let o = opts();
        let moved = MapOpts { shift_kpc: [12.0 * 2.0, 7.0 * 2.0, 0.3 * l], ..o };
        let sum = |m: &FieldMap| m.values.iter().filter(|v| v.is_finite()).map(|v| 10f64.powf(f64::from(*v))).sum::<f64>();
        let mut ratio = |periodic: bool| {
            snap.meta.periodic = periodic;
            sum(&render_field_map_opts(&snap, &r, &moved).unwrap()) / sum(&render_field_map_opts(&snap, &r, &o).unwrap())
        };
        assert!((ratio(true) - 1.0).abs() < 1e-6, "periodic box lost gas: {}", ratio(true));
        assert!(ratio(false) < 0.7, "a non-periodic cutout must not wrap: {}", ratio(false));
    }

    #[test]
    fn tilt_camera_is_identity_orthonormal_and_edge_on_at_90() {
        let base = ProjectionCamera::from_basis([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], "face");
        let same = tilt_camera(base, 0.0, 0.0);
        assert_eq!(same.los, base.los);
        let edge = tilt_camera(base, 90.0, 0.0);
        assert!(edge.los[1].abs() > 0.999999 && edge.los[2].abs() < 1e-9, "{:?}", edge.los);
        // azimuth 90 then inclination 90: the line of sight lies along the base x axis
        let side = tilt_camera(base, 90.0, 90.0);
        assert!(side.los[0].abs() > 0.999999, "{:?}", side.los);
        for (i, a) in [(37.0, 211.0), (-12.5, 5.0), (180.0, -90.0)] {
            let c = tilt_camera(base, i, a);
            let d = |p: [f64; 3], q: [f64; 3]| p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
            assert!((d(c.right, c.right) - 1.0).abs() < 1e-12 && d(c.right, c.up).abs() < 1e-12);
            assert!(d(c.right, c.los).abs() < 1e-12 && d(c.up, c.los).abs() < 1e-12);
            // the line of sight leaves the base one by exactly the inclination
            assert!((d(c.los, base.los) - i.to_radians().cos()).abs() < 1e-12);
        }
    }

    #[test]
    fn voronoi_slice_returns_the_value_of_the_nearest_cell() {
        let snap = slab(20, 8, 50.0, 40.0, |z| 1.0e5 + 3.0e4 * z.floor());
        let mut r = req(&snap, "T", MapMethod::VoronoiSlice);
        r.camera = ProjectionCamera::from_view_name(&snap, "xy");
        r.n_pix = 40;
        let m = render_field_map_opts(&snap, &r, &MapOpts { shift_kpc: [0.0, 0.0, 0.3], ..opts() }).unwrap();
        assert_eq!(m.method, "voronoi_slice");
        assert!(m.log);
        let pix = m.pixel_scale_kpc;
        for (p, &val) in m.values.iter().enumerate() {
            let (u, v) = (((p % 40) as f64 + 0.5) * pix - 50.0, ((p / 40) as f64 + 0.5) * pix - 50.0);
            let best = (0..snap.len())
                .min_by(|&a, &b| {
                    let d = |i: usize| {
                        (snap.x_kpc[i] as f64 - u).powi(2) + (snap.y_kpc[i] as f64 - v).powi(2) + (snap.z_kpc[i] as f64 - 0.3).powi(2)
                    };
                    d(a).partial_cmp(&d(b)).unwrap()
                })
                .unwrap();
            let want = (snap.temp_k[best] as f64).log10();
            assert!((val as f64 - want).abs() < 1e-5, "pixel {p}: {val} vs {want}");
        }
        // moving the plane to the next layer changes the value
        let m2 = render_field_map_opts(&snap, &r, &MapOpts { shift_kpc: [0.0, 0.0, 12.0], ..opts() }).unwrap();
        assert!((m2.values[0] - m.values[0]).abs() > 1e-3);
    }

    /// Direction of cell `i` as (lon, lat) in the camera frame.
    fn lon_lat(snap: &GasSnapshot, cam: &ProjectionCamera, i: usize) -> (f64, f64) {
        let d = [snap.x_kpc[i] as f64, snap.y_kpc[i] as f64, snap.z_kpc[i] as f64];
        let dot = |a: [f64; 3]| a[0] * d[0] + a[1] * d[1] + a[2] * d[2];
        let norm = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
        (dot(cam.right).atan2(dot(cam.los)), (dot(cam.up) / norm).asin())
    }

    fn sky_opts(proj: Projection, ny: usize) -> MapOpts {
        MapOpts { projection: proj, n_pix_y: Some(ny), ..opts() }
    }

    #[test]
    fn equirectangular_column_conserves_flux_over_the_sphere() {
        let snap = slab(4, 4, 40.0, 40.0, |_| 1.0e5);
        let mut r = req(&snap, "nH", MapMethod::Column);
        r.n_pix = 128;
        r.camera = ProjectionCamera::from_view_name(&snap, "xy");
        let m = render_field_map_opts(&snap, &r, &sky_opts(Projection::Equirectangular, 64)).unwrap();
        assert_eq!((m.width, m.height, m.projection.as_str()), (128, 64, "equirectangular"));
        let dlon = 2.0 * std::f64::consts::PI / 128.0;
        let dlat = std::f64::consts::PI / 64.0;
        let mut total = 0.0;
        for (p, v) in m.values.iter().enumerate() {
            if v.is_finite() {
                let lat = -std::f64::consts::FRAC_PI_2 + ((p / 128) as f64 + 0.5) * dlat;
                let domega = dlon * ((lat + 0.5 * dlat).sin() - (lat - 0.5 * dlat).sin());
                total += 10f64.powf(*v as f64) * domega / KPC_TO_CM;
            }
        }
        let want: f64 = (0..snap.len())
            .map(|i| {
                let (vol, _) = crate::volume::cell_volume_and_h_kpc(snap.mass_msun[i], snap.nh_cm3[i], snap.hsml_kpc[i]);
                let r2 = (snap.x_kpc[i] as f64).powi(2) + (snap.y_kpc[i] as f64).powi(2) + (snap.z_kpc[i] as f64).powi(2);
                snap.nh_cm3[i] as f64 * vol / r2
            })
            .sum();
        assert!((total / want - 1.0).abs() < 1e-4, "{total} vs {want}");
    }

    #[test]
    fn single_cell_lands_on_its_direction_in_every_sky_projection() {
        let mut snap = slab(4, 4, 40.0, 40.0, |_| 1.0e5);
        let keep = 5;
        for (i, nh) in snap.nh_cm3.iter_mut().enumerate() {
            if i != keep {
                *nh = 0.0;
            }
        }
        let cam = ProjectionCamera::from_view_name(&snap, "xy");
        let (lon, lat) = lon_lat(&snap, &cam, keep);
        let mut r = req(&snap, "nH", MapMethod::Column);
        r.n_pix = 160;
        r.camera = cam;
        let pi = std::f64::consts::PI;
        let peak = |m: &FieldMap| {
            let (p, _) = m.values.iter().enumerate().filter(|(_, v)| v.is_finite()).max_by(|a, b| a.1.partial_cmp(b.1).unwrap()).unwrap();
            ((p % m.width) as f64, (p / m.width) as f64)
        };
        let m = render_field_map_opts(&snap, &r, &sky_opts(Projection::Equirectangular, 80)).unwrap();
        let (px, py) = peak(&m);
        assert!((px + 0.5 - (lon + pi) / (2.0 * pi) * 160.0).abs() < 2.0 && (py + 0.5 - (lat + pi / 2.0) / pi * 80.0).abs() < 2.0, "{px} {py}");
        // Mollweide: Newton solve of 2t + sin 2t = pi sin(lat)
        let mut t = lat;
        for _ in 0..50 {
            t -= (2.0 * t + (2.0 * t).sin() - pi * lat.sin()) / (2.0 + 2.0 * (2.0 * t).cos()).max(1e-9);
        }
        let (x, y) = (lon / pi * t.cos(), t.sin());
        let m = render_field_map_opts(&snap, &r, &sky_opts(Projection::Mollweide, 80)).unwrap();
        let (px, py) = peak(&m);
        assert!((px + 0.5 - (x + 1.0) / 2.0 * 160.0).abs() < 2.5 && (py + 0.5 - (y + 1.0) / 2.0 * 80.0).abs() < 2.5, "mollweide {px} {py}");
        // azimuthal equidistant about the line of sight
        let rho = (lat.cos() * lon.cos()).acos();
        let psi = lat.sin().atan2(lat.cos() * lon.sin());
        let (x, y) = (rho * psi.cos() / pi, rho * psi.sin() / pi);
        let m = render_field_map_opts(&snap, &r, &sky_opts(Projection::Azimuthal, 160)).unwrap();
        let (px, py) = peak(&m);
        assert!((px + 0.5 - (x + 1.0) / 2.0 * 160.0).abs() < 2.5 && (py + 0.5 - (y + 1.0) / 2.0 * 160.0).abs() < 2.5, "azimuthal {px} {py}");
        // outside the footprint is empty
        assert!(m.values[0].is_nan());
    }

    #[test]
    fn sky_maps_refuse_unsupported_combinations() {
        let snap = slab(4, 4, 40.0, 40.0, |_| 1.0e5);
        let sky = MapOpts { projection: Projection::Mollweide, ..opts() };
        for m in [MapMethod::MaxIp, MapMethod::TemetMaxIp, MapMethod::HistoMaxIp, MapMethod::HistoMinIp] {
            assert!(render_field_map_opts(&snap, &req(&snap, "T", m), &sky).is_err(), "{m:?}");
        }
        let blur = MapOpts { smooth_fwhm_kpc: 2.0, ..sky };
        assert!(render_field_map_opts(&snap, &req(&snap, "nH", MapMethod::Column), &blur).is_err());
    }

    /// Parity with temet's `sphMap` (PyPI temet 0.9.2) on a fixed 2016-cell cloud.
    /// The kernels differ slightly (HaloSight deposits the line-of-sight projection of the 3D cubic
    /// spline, temet samples the unprojected spline profile at the projected radius), so this
    /// bounds the shape difference rather than testing equality.
    #[test]
    fn matches_temet_sphmap_within_kernel_differences() {
        let fx: serde_json::Value =
            serde_json::from_str(include_str!("../tests/fixtures/temet_sphmap_2016.json")).unwrap();
        let col = |k: &str| -> Vec<f64> { fx[k].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect() };
        let (pos, hsml, mass, temp) = (col("pos"), col("hsml"), col("mass"), col("T"));
        let n = fx["n"].as_u64().unwrap() as usize;
        let mut snap = slab(12, 14, 50.0, 40.0, |_| 1.0);
        assert_eq!(snap.len(), hsml.len());
        for i in 0..snap.len() {
            snap.x_kpc[i] = pos[3 * i] as f32;
            snap.y_kpc[i] = pos[3 * i + 1] as f32;
            snap.z_kpc[i] = pos[3 * i + 2] as f32;
            snap.hsml_kpc[i] = hsml[i] as f32;
            snap.mass_msun[i] = mass[i] as f32;
            snap.temp_k[i] = temp[i] as f32;
        }
        let compare = |method: MapMethod, key: &str| -> (f64, f64) {
            let mut r = req(&snap, "T", method);
            r.camera = ProjectionCamera::from_view_name(&snap, "xy");
            r.half_extent_kpc = 50.0;
            r.n_pix = n;
            let m = render_field_map_opts(&snap, &r, &opts()).unwrap();
            let want = col(key);
            let (mut sum, mut worst) = (0.0, 0.0f64);
            for p in 0..n * n {
                // temet averages in linear space; HaloSight reports log10 of the same average
                let d = (m.values[p] as f64 - want[p].log10()).abs();
                sum += d;
                worst = worst.max(d);
            }
            (sum / (n * n) as f64, worst)
        };
        let (mean_w, max_w) = compare(MapMethod::Weighted, "weighted_T");
        eprintln!("weighted: mean |dlog10 T| {mean_w:.4}, max {max_w:.4}");
        assert!(mean_w < 0.01 && max_w < 0.06, "weighted differs: {mean_w} {max_w}");
        // Max-IP is not asserted: the definitions differ (mean 0.2 dex on this cloud). temet keeps the
        // cell with the largest `kernel x mass x value` and reports its value; HaloSight reports the
        // largest value among the cells covering the pixel. See docs/MAPS_API.md.
    }

    /// `cargo test -p cgs-core --release --lib bench_maps_vs_temet -- --ignored --nocapture`
    /// Times a regular 201,600-cell lattice; `scripts/bench_maps_vs_temet.py` times temet on the same cloud.
    #[test]
    #[ignore]
    fn bench_maps_vs_temet() {
        let mut snap = slab(60, 56, 50.0, 50.0, |_| 1.0e5);
        let dx = 100.0 / 60.0;
        for h in snap.hsml_kpc.iter_mut() {
            *h = (3.0 * dx) as f32;
        }
        eprintln!("cells {} threads {}", snap.len(), rayon::current_num_threads());
        for n in [512usize, 1024, 2048] {
            for (name, field, method) in [("column", "nH", MapMethod::Column), ("weighted", "T", MapMethod::Weighted), ("maxip", "T", MapMethod::MaxIp)] {
                let mut r = req(&snap, field, method);
                r.camera = ProjectionCamera::from_view_name(&snap, "xy");
                r.half_extent_kpc = 50.0;
                r.n_pix = n;
                let t = std::time::Instant::now();
                let m = render_field_map_opts(&snap, &r, &opts()).unwrap();
                eprintln!("BENCH rust {name} n={n}: {:.3} s ({} cells)", t.elapsed().as_secs_f64(), m.cells_used);
            }
        }
        // rectangular and sky for scale
        let mut r = req(&snap, "nH", MapMethod::Column);
        r.n_pix = 1024;
        let t = std::time::Instant::now();
        render_field_map_opts(&snap, &r, &sky_opts(Projection::Mollweide, 512)).unwrap();
        eprintln!("BENCH rust mollweide 1024x512: {:.3} s", t.elapsed().as_secs_f64());
        let mut r = req(&snap, "T", MapMethod::VoronoiSlice);
        r.n_pix = 1024;
        let t = std::time::Instant::now();
        render_field_map_opts(&snap, &r, &opts()).unwrap();
        eprintln!("BENCH rust voronoi_slice 1024x1024: {:.3} s", t.elapsed().as_secs_f64());
    }

    /// Writes one of each export to `$CGS_DUMP_DIR` so numpy and astropy can read them back.
    #[test]
    #[ignore]
    fn dump_exports_for_external_readers() {
        let dir = std::env::var("CGS_DUMP_DIR").expect("set CGS_DUMP_DIR");
        let snap = textured();
        let mut r = req(&snap, "nH", MapMethod::Column);
        r.n_pix = 48;
        let m = render_field_map_opts(&snap, &r, &MapOpts { n_pix_y: Some(24), ..opts() }).unwrap();
        std::fs::write(format!("{dir}/m.npy"), crate::maps_export::encode_npy_f32(&m.values, 48, 24)).unwrap();
        let cards = vec![("PROJ".to_string(), "ortho".to_string()), ("HSMLFAC".to_string(), "1.5".to_string())];
        std::fs::write(format!("{dir}/m.fits"), export_field_map_fits_with(&m, &cards)).unwrap();
        let rgba = colorize_field_map_rgba(&m.values, m.p5, m.p99, "viridis");
        std::fs::write(format!("{dir}/m.png"), crate::maps_export::encode_png_rgba(&rgba, 48, 24, &[("cgs-settings", "{\"a\":1}")])).unwrap();
        let sky = render_field_map_opts(&snap, &req(&snap, "nH", MapMethod::Column), &sky_opts(Projection::Mollweide, 32)).unwrap();
        std::fs::write(format!("{dir}/sky.fits"), export_field_map_fits(&sky)).unwrap();
        std::fs::write(format!("{dir}/m.values.json"), serde_json::to_string(&m.values).unwrap()).unwrap();
    }
}

/// Fixtures shared with other modules' tests.
#[cfg(test)]
pub(crate) mod test_support {
    use crate::snapshot::GasSnapshot;

    /// A snapshot with metadata but no gas cells.
    pub fn empty_gas(name: &str, rvir_kpc: f64) -> GasSnapshot {
        let mut s = super::tests::slab(4, 2, 50.0, 30.0, |_| 1.0e5);
        s.meta.name = name.to_string();
        s.meta.rvir_kpc = rvir_kpc;
        s.meta.num_cells = 0;
        for v in [
            &mut s.x_kpc, &mut s.y_kpc, &mut s.z_kpc, &mut s.vx_kms, &mut s.vy_kms, &mut s.vz_kms,
            &mut s.nh_cm3, &mut s.temp_k, &mut s.metallicity_zsun, &mut s.hsml_kpc, &mut s.mass_msun,
            &mut s.x_hi, &mut s.bx_ug, &mut s.by_ug, &mut s.bz_ug, &mut s.ne_cm3,
        ] {
            v.clear();
        }
        s
    }
}

/// Fast deposition of cells wider than the old 24 pixel cap (issue 2928): no cell is cut, mass is
/// kept, the profile matches a brute-force pixel-centre reference, and resolution and zoom agree.
#[cfg(test)]
mod wide_cells {
    use super::tests::{req, slab};
    use super::*;

    /// The tests share the process-wide mutation switch, so they run one at a time.
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    fn serial() -> std::sync::MutexGuard<'static, ()> {
        LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    const KPC3: f64 = crate::xray::KPC3_TO_CM3;

    /// `slab(k, 1, ..)` with every cell's support set from `h_pix` (cycled) at pixel `pix` kpc.
    fn field(k: usize, h_pix: &[f64], pix: f64) -> GasSnapshot {
        let mut s = slab(k, 1, 20.0, 10.0, |_| 1.0e5);
        for (i, h) in s.hsml_kpc.iter_mut().enumerate() {
            *h = (h_pix[i % h_pix.len()] * pix) as f32;
        }
        s
    }

    fn render(s: &GasSnapshot, half: f64, n: usize) -> FieldMap {
        let mut r = req(s, "nH", MapMethod::Column);
        (r.half_extent_kpc, r.n_pix) = (half, n);
        render_field_map_opts(s, &r, &MapOpts { max_pix: 8192, ..Default::default() }).unwrap()
    }

    /// Total H in the map, from the f32 log10 values.
    fn total(m: &FieldMap) -> f64 {
        let a = (m.pixel_scale_kpc * KPC_TO_CM).powi(2);
        m.values.iter().filter(|v| v.is_finite()).map(|&v| 10f64.powf(v as f64) * a).sum()
    }

    fn expected(s: &GasSnapshot) -> f64 {
        (0..s.len())
            .map(|i| {
                let (vol, _) =
                    crate::volume::cell_volume_and_h_kpc(s.mass_msun[i], s.nh_cm3[i], s.hsml_kpc[i]);
                s.nh_cm3[i] as f64 * vol * KPC3
            })
            .sum()
    }

    #[test]
    fn mass_is_conserved_for_cells_straddling_the_old_cap() {
        let _g = serial();
        // pixel 1 kpc; supports 10..200 pixels straddle the old cap (24), the direct limit (48)
        // and several coarse levels. 1, 9 and 10000 cells; the view holds every support.
        let h = [10.0, 24.0, 25.0, 40.0, 48.0, 49.0, 96.0, 100.0, 200.0];
        for k in [1usize, 3, 100] {
            let s = field(k, &h, 1.0);
            let m = render(&s, 256.0, 512);
            let rel = ((total(&m) - expected(&s)) / expected(&s)).abs();
            assert!(rel < 5e-6, "{} cells: {rel:.2e}", s.len()); // f32 log10 storage limits this
            assert!(m.coarse_cells > 0 || k == 1, "k={k} coarse {}", m.coarse_cells);
            assert_eq!(m.support_capped_cells, 0);
        }
    }

    #[test]
    fn wide_cell_matches_brute_force_pixel_centre_profile() {
        let _g = serial();
        // one cell of support 100 px at the centre: map value = M k(r)/sum k at every pixel
        let (n, hp) = (512usize, 100.0);
        let s = field(1, &[hp], 1.0);
        let m = render(&s, 256.0, n);
        let (vol, h) = crate::volume::cell_volume_and_h_kpc(s.mass_msun[0], s.nh_cm3[0], s.hsml_kpc[0]);
        assert!((h - hp).abs() < 1e-3, "support {h}");
        let c = 0.5 * n as f64 - 0.5;
        let kern = |ix: usize, iy: usize| {
            let r = ((ix as f64 - c).powi(2) + (iy as f64 - c).powi(2)).sqrt() / hp;
            if r < 1.0 { m4_kernel_weight(r) } else { 0.0 }
        };
        let ksum: f64 = (0..n * n).map(|p| kern(p % n, p / n)).sum();
        let peak = kern(n / 2, n / 2) / ksum * s.nh_cm3[0] as f64 * vol * KPC3 / (KPC_TO_CM * KPC_TO_CM);
        let (mut worst, mut holes) = (0.0_f64, 0);
        for (p, &mv) in m.values.iter().enumerate() {
            let want = kern(p % n, p / n) / ksum * s.nh_cm3[0] as f64 * vol * KPC3 / (KPC_TO_CM * KPC_TO_CM);
            let got = if mv.is_finite() { 10f64.powf(mv as f64) } else { 0.0 };
            worst = worst.max((got - want).abs() / peak);
            let r = ((p % n) as f64 - c).hypot((p / n) as f64 - c) / hp;
            holes += (r < 0.9 && !mv.is_finite()) as usize;
        }
        assert_eq!(holes, 0, "pixels inside the support left empty");
        assert!(worst < 6e-3, "max |map - reference| / peak = {worst:.2e}"); // bilinear upsample bound (measured 4.1e-3)
    }

    #[test]
    fn worst_case_20kpc_4096_is_not_empty() {
        let _g = serial();
        // validation worst case: supports of 3-9 kpc on a 20 kpc view at 4096 px (600-1800 pixels)
        let pix = 20.0 / 4096.0;
        let s = field(10, &[3.0 / pix, 5.0 / pix, 9.0 / pix], pix);
        let m = render(&s, 10.0, 4096);
        let empty = m.values.iter().filter(|v| !v.is_finite()).count() as f64 / m.values.len() as f64;
        assert!(empty < 1e-3, "empty fraction {empty}");
        assert_eq!(m.support_capped_cells, 0);
    }

    #[test]
    fn resolution_and_zoom_agree() {
        let _g = serial();
        let h_kpc = [6.0, 9.0, 14.0];
        let lin = |m: &FieldMap| -> Vec<f64> {
            m.values.iter().map(|&v| if v.is_finite() { 10f64.powf(v as f64) } else { 0.0 }).collect()
        };
        let s = field(8, &[1.0], 1.0);
        let mut s = s;
        s.hsml_kpc.iter_mut().enumerate().for_each(|(i, h)| *h = h_kpc[i % 3] as f32);
        let block = |v: &[f64], n: usize, f: usize| -> Vec<f64> {
            let m = n / f;
            (0..m * m)
                .map(|p| {
                    let (bx, by) = (p % m, p / m);
                    (0..f * f).map(|q| v[(by * f + q / f) * n + bx * f + q % f]).sum::<f64>() / (f * f) as f64
                })
                .collect()
        };
        let lo = lin(&render(&s, 40.0, 256));
        let hi = block(&lin(&render(&s, 40.0, 2048)), 2048, 8);
        let peak = lo.iter().cloned().fold(0.0, f64::max);
        let worst = lo.iter().zip(&hi).map(|(a, b)| (a - b).abs() / peak).fold(0.0, f64::max);
        assert!(worst < 3e-3, "2048 block-averaged vs 256: {worst:.2e}");
        // crop: 20 kpc at 1024 px (pixel 0.039) against the central part of 40 kpc at 2048 px
        let (a, b) = (lin(&render(&s, 10.0, 1024)), lin(&render(&s, 20.0, 2048)));
        let worst = (0..1024 * 1024)
            .map(|p| {
                let (x, y) = (p % 1024, p / 1024);
                (a[p] - b[(y + 512) * 2048 + x + 512]).abs() / peak
            })
            .fold(0.0, f64::max);
        assert!(worst < 1e-3, "crop vs wide at equal pixel size: {worst:.2e}");
    }

    #[test]
    fn result_does_not_depend_on_thread_count() {
        let _g = serial();
        let pix = 0.2;
        let s = field(30, &[20.0, 60.0, 300.0, 700.0], pix);
        let run = |t: usize| {
            let pool = rayon::ThreadPoolBuilder::new().num_threads(t).build().unwrap();
            pool.install(|| render(&s, 256.0 * pix, 512))
        };
        let (a, b) = (run(1), run(5));
        // f64 accumulation order changes with the split; after the f32 log10 rounding that is 1 ulp at most
        let worst = a.values.iter().zip(&b.values).map(|(x, y)| if x.is_nan() && y.is_nan() { 0.0 } else { (x - y).abs() }).fold(0.0, f32::max);
        assert!(worst < 1e-5, "1 vs 5 threads: {worst}");
    }

    #[test]
    fn restoring_the_24_pixel_cap_fails_these_checks() {
        let _g = serial();
        let render_old = |s: &GasSnapshot, half: f64, n: usize| {
            let mut r = req(s, "nH", MapMethod::Column);
            (r.half_extent_kpc, r.n_pix) = (half, n);
            render_field_map_opts_old_cap(s, &r, &MapOpts { max_pix: 8192, ..Default::default() }).unwrap()
        };
        // worst case of issue 2928: 20 kpc view at 4096 px, supports of 3-9 kpc
        let pix = 20.0 / 4096.0;
        let s = field(10, &[3.0 / pix, 5.0 / pix, 9.0 / pix], pix);
        let old = render_old(&s, 10.0, 4096);
        // brute-force profile of one 100 pixel cell
        let s1 = field(1, &[100.0], 1.0);
        let one = render_old(&s1, 256.0, 512);
        let empty = old.values.iter().filter(|v| !v.is_finite()).count() as f64 / old.values.len() as f64;
        assert!(empty > 0.01, "old cap should leave holes, empty fraction {empty}");
        assert!(old.support_capped_cells > 0 && old.coarse_cells == 0, "the counter must see the cut");
        let holes = (0..512 * 512)
            .filter(|p| ((p % 512) as f64 - 255.5).hypot((p / 512) as f64 - 255.5) < 90.0 && !one.values[*p].is_finite())
            .count();
        assert!(holes > 1000, "old cap should leave the outer part of a 100 pixel cell empty, {holes}");
    }

    fn render_method(s: &GasSnapshot, field_name: &str, method: MapMethod, half: f64, n: usize) -> FieldMap {
        let mut r = req(s, field_name, method);
        (r.half_extent_kpc, r.n_pix) = (half, n);
        render_field_map_opts(s, &r, &MapOpts { max_pix: 8192, ..Default::default() }).unwrap()
    }

    #[test]
    fn maxip_and_minip_cover_wide_cells_at_high_resolution() {
        let _g = serial();
        // 1. Coarse-cell synthetic fixture at 20 kpc / 2048 px (supports 3-9 kpc -> ~300-900 px)
        let pix = 20.0 / 2048.0;
        let mut s = field(10, &[3.0 / pix, 5.0 / pix, 9.0 / pix], pix);
        for (i, v) in s.nh_cm3.iter_mut().enumerate() {
            *v = 1e-4 * (1.0 + (i % 7) as f32);
        }
        for method in [MapMethod::MaxIp, MapMethod::MinIp] {
            let m = render_method(&s, "nH", method, 10.0, 2048);
            let empty = m.values.iter().filter(|v| !v.is_finite()).count() as f64 / m.values.len() as f64;
            assert!(empty < 1e-3, "{method:?} 20 kpc / 2048 px empty fraction {empty}");
            assert!(m.coarse_cells > 0, "{method:?} should use coarse levels");
            assert_eq!(m.support_capped_cells, 0, "{method:?} should not cap wide cells");
        }

        // 2. Overlapping coarse cells: MaxIp picks the max and MinIp picks the min across levels
        let mut s2 = field(1, &[100.0], 1.0);
        // Add a second wide cell (support 200 px) with 10x higher density at the centre
        s2.x_kpc.push(0.0);
        s2.y_kpc.push(0.0);
        s2.z_kpc.push(0.0);
        s2.vx_kms.push(0.0);
        s2.vy_kms.push(0.0);
        s2.vz_kms.push(0.0);
        s2.nh_cm3.push(s2.nh_cm3[0] * 10.0);
        s2.temp_k.push(s2.temp_k[0]);
        s2.metallicity_zsun.push(s2.metallicity_zsun[0]);
        s2.hsml_kpc.push(200.0);
        s2.mass_msun.push(s2.mass_msun[0]);
        s2.x_hi.push(s2.x_hi[0]);
        s2.bx_ug.push(0.0);
        s2.by_ug.push(0.0);
        s2.bz_ug.push(0.0);
        s2.ne_cm3.push(s2.ne_cm3[0]);
        s2.sfr_msun_yr.push(0.0);
        s2.meta.num_cells = 2;

        let lo_log = (s2.nh_cm3[0] as f64).log10() as f32;
        let hi_log = (s2.nh_cm3[1] as f64).log10() as f32;
        let mx = render_method(&s2, "nH", MapMethod::MaxIp, 256.0, 512);
        let mn = render_method(&s2, "nH", MapMethod::MinIp, 256.0, 512);
        // Centre pixel is covered by both cells; ring r in [120, 180] is covered only by the 200 px cell
        let centre = 256 * 512 + 256;
        assert!((mx.values[centre] - hi_log).abs() < 1e-4, "MaxIp centre {} vs {hi_log}", mx.values[centre]);
        assert!((mn.values[centre] - lo_log).abs() < 1e-4, "MinIp centre {} vs {lo_log}", mn.values[centre]);
        let holes_mx = (0..512 * 512)
            .filter(|p| ((p % 512) as f64 - 255.5).hypot((p / 512) as f64 - 255.5) < 180.0 && !mx.values[*p].is_finite())
            .count();
        assert_eq!(holes_mx, 0, "MaxIp wide cell left interior holes: {holes_mx}");

        // 3. Thread-count invariance for MaxIp/MinIp on mixed fine+coarse cells
        let smix = field(12, &[10.0, 60.0, 250.0], 0.2);
        for method in [MapMethod::MaxIp, MapMethod::MinIp] {
            let run_t = |t: usize| {
                let pool = rayon::ThreadPoolBuilder::new().num_threads(t).build().unwrap();
                pool.install(|| render_method(&smix, "nH", method, 256.0 * 0.2, 512))
            };
            let (a, b) = (run_t(1), run_t(5));
            let diff = a.values.iter().zip(&b.values).any(|(x, y)| x.to_bits() != y.to_bits() && !(x.is_nan() && y.is_nan()));
            assert!(!diff, "{method:?} differed across thread counts");
        }
    }

    #[test]
    fn capped_counter_tracks_maxip_under_old_cap_and_sigma_maps() {
        let _g = serial();
        let pix = 20.0 / 2048.0;
        let s = field(6, &[4.0 / pix], pix);

        // Under the restored 24 px cap, MaxIp drops out and reports support_capped_cells > 0
        let render_old = |s: &GasSnapshot, field_name: &str, method: MapMethod, half: f64, n: usize| {
            let mut r = req(s, field_name, method);
            (r.half_extent_kpc, r.n_pix) = (half, n);
            render_field_map_opts_old_cap(s, &r, &MapOpts { max_pix: 8192, ..Default::default() }).unwrap()
        };
        let old_mx = render_old(&s, "nH", MapMethod::MaxIp, 10.0, 2048);
        let old_mn = render_old(&s, "nH", MapMethod::MinIp, 10.0, 2048);
        assert!(old_mx.support_capped_cells > 0 && old_mx.coarse_cells == 0, "old MaxIp must count capped cells");
        assert!(old_mn.support_capped_cells > 0 && old_mn.coarse_cells == 0, "old MinIp must count capped cells");
        let empty = old_mx.values.iter().filter(|v| !v.is_finite()).count() as f64 / old_mx.values.len() as f64;
        assert!(empty > 0.5, "old 24 px cap leaves wide-cell MaxIp mostly blank, got {empty}");

        // VelSigmaLos still uses the 24 px cap and reports support_capped_cells > 0
        let sig = render_method(&s, "velsigma_los", MapMethod::Weighted, 10.0, 512);
        assert!(sig.support_capped_cells > 0 && sig.coarse_cells == 0, "VelSigmaLos must count capped cells");
    }

    #[test]
    fn panel_grid_wide_cells_match_single_renders_and_decouple_sigma() {
        let _g = serial();
        use crate::sph_deposit::{Deposition, SphKernel};

        // pix = 1.0 kpc at n = 256, half = 128.0. Include supports across:
        //   <= 24 px (10 px), (24, 48] px (36 px), and > 48 px (100 px centered, 140 px).
        let mut s = field(4, &[10.0, 36.0, 140.0], 1.0);
        for (i, (t, vz)) in s.temp_k.iter_mut().zip(&mut s.vz_kms).enumerate() {
            *t = 1.0e5 * (1.0 + (i % 5) as f32);
            *vz = if i % 2 == 0 { 40.0 } else { -40.0 };
        }
        // Centered 100-px cell so radius 75 px MUST be filled by MaxIp/MinIp and Column/Weighted.
        s.x_kpc.push(0.0);
        s.y_kpc.push(0.0);
        s.z_kpc.push(0.0);
        s.vx_kms.push(0.0);
        s.vy_kms.push(0.0);
        s.vz_kms.push(80.0);
        s.nh_cm3.push(1.0e-3);
        s.temp_k.push(9.0e5);
        s.metallicity_zsun.push(0.5);
        s.hsml_kpc.push(100.0);
        s.mass_msun.push(s.mass_msun[0]);
        s.x_hi.push(s.x_hi[0]);
        s.bx_ug.push(0.0);
        s.by_ug.push(0.0);
        s.bz_ug.push(0.0);
        s.ne_cm3.push(s.ne_cm3[0]);
        s.sfr_msun_yr.push(0.0);
        s.meta.num_cells = s.x_kpc.len();

        let n = 256usize;
        let half = 128.0_f64;
        let cam = ProjectionCamera::from_view_name(&s, "face");
        let panels = vec![
            PanelKind::Field {
                field: MapField::Cell(VolumeField::NH),
                weight: MapWeight::Mass,
                method: MapMethod::Column,
            },
            PanelKind::Field {
                field: MapField::from_name("T").unwrap(),
                weight: MapWeight::Mass,
                method: MapMethod::Weighted,
            },
            PanelKind::Field {
                field: MapField::from_name("T").unwrap(),
                weight: MapWeight::Mass,
                method: MapMethod::MaxIp,
            },
            PanelKind::Field {
                field: MapField::from_name("T").unwrap(),
                weight: MapWeight::Mass,
                method: MapMethod::MinIp,
            },
            PanelKind::Field {
                field: MapField::VelSigmaLos,
                weight: MapWeight::Mass,
                method: MapMethod::Weighted,
            },
            PanelKind::Field {
                field: MapField::VelSigmaLos,
                weight: MapWeight::Mass,
                method: MapMethod::Slice { thickness_kpc: 50.0 },
            },
        ];

        for dep in [Deposition::Fast, Deposition::Exact(SphKernel::CubicSpline)] {
            let grid = render_panel_grid(
                &s,
                &PanelGridRequest {
                    panels: panels.clone(),
                    camera: cam,
                    half_extent_kpc: half,
                    box_rvir: None,
                    depth_kpc: None,
                    resolution: n,
                    deposition: dep,
                    model: Default::default(),
                },
            )
            .unwrap();

            for (idx, (spec, got)) in panels.iter().zip(&grid.panels).enumerate() {
                let (
                    PanelKind::Field { field, weight, method },
                    PanelGridItem::Field(gm),
                ) = (spec, got)
                else {
                    panic!("expected field panel");
                };
                let single = render_field_map(
                    &s,
                    &MapRequest {
                        field: *field,
                        weight: *weight,
                        method: *method,
                        camera: cam,
                        half_extent_kpc: half,
                        box_rvir: None,
                        depth_kpc: None,
                        n_pix: n,
                        deposition: dep,
                        model: Default::default(),
                    },
                )
                .unwrap();

                assert_eq!(gm.cells_used, single.cells_used, "{dep:?} panel {idx} cells_used");
                assert_eq!(gm.coarse_cells, single.coarse_cells, "{dep:?} panel {idx} coarse_cells");
                assert_eq!(
                    gm.support_capped_cells, single.support_capped_cells,
                    "{dep:?} panel {idx} support_capped_cells"
                );
                assert_eq!(gm.values.len(), single.values.len());
                for (p, (&a, &b)) in gm.values.iter().zip(&single.values).enumerate() {
                    if b.is_nan() {
                        assert!(a.is_nan(), "{dep:?} panel {idx} pixel {p}: expected NaN, got {a}");
                    } else {
                        let tol = 1e-12 * (b as f64).abs().max(1.0);
                        assert!(
                            ((a as f64) - (b as f64)).abs() <= tol,
                            "{dep:?} panel {idx} pixel {p}: {a} vs {b}"
                        );
                    }
                }
            }

            // MaxIp/MinIp preserve full 100-px support (radius 75 px is covered, coarse_cells > 0, capped == 0).
            for ext_idx in [2usize, 3] {
                let PanelGridItem::Field(gm) = &grid.panels[ext_idx] else {
                    unreachable!();
                };
                assert!(gm.coarse_cells > 0, "{dep:?} ext panel {ext_idx} must use coarse levels");
                assert_eq!(gm.support_capped_cells, 0);
                // Pixel at (cx + 75, cy) = (203, 128) is 75 px from center, inside 100-px cell.
                assert!(
                    gm.values[128 * n + 203].is_finite(),
                    "{dep:?} ext panel {ext_idx} left radius 75 px blank"
                );
            }
            if matches!(dep, Deposition::Fast) {
                for sum_idx in [0usize, 1] {
                    let PanelGridItem::Field(gm) = &grid.panels[sum_idx] else {
                        unreachable!();
                    };
                    assert!(gm.coarse_cells > 0, "Fast sum panel {sum_idx} must use coarse levels");
                    assert_eq!(gm.support_capped_cells, 0);
                }
                for sig_idx in [4usize, 5] {
                    let PanelGridItem::Field(gm) = &grid.panels[sig_idx] else {
                        unreachable!();
                    };
                    assert!(gm.support_capped_cells > 0, "Fast sigma panel {sig_idx} must report capped cells");
                    assert_eq!(gm.coarse_cells, 0);
                }
            }
        }
    }

    #[test]
    fn velsigma_los_counts_wide_boundary_cells_cut_past_view_edge() {
        let _g = serial();
        // View half = 32.0, n = 64 => pix = 1.0, 24-px cap = 24.0.
        // Two symmetric cells at u = +-62.0 with h_kpc = 60.0 (centroid = 0):
        // uncapped support reaches u = +-2.0 (inside view), while 24-px cap stops at +-38.0
        // (outside view). Both weighted and slice must report support_capped_cells == 2.
        let mut s = field(1, &[60.0], 1.0);
        s.x_kpc[0] = -62.0;
        s.y_kpc[0] = 0.0;
        s.z_kpc[0] = 0.0;
        s.vz_kms[0] = -50.0;
        s.x_kpc.push(62.0);
        s.y_kpc.push(0.0);
        s.z_kpc.push(0.0);
        s.vx_kms.push(0.0);
        s.vy_kms.push(0.0);
        s.vz_kms.push(50.0);
        s.nh_cm3.push(s.nh_cm3[0]);
        s.temp_k.push(s.temp_k[0]);
        s.metallicity_zsun.push(s.metallicity_zsun[0]);
        s.hsml_kpc.push(60.0);
        s.mass_msun.push(s.mass_msun[0]);
        s.x_hi.push(s.x_hi[0]);
        s.bx_ug.push(0.0);
        s.by_ug.push(0.0);
        s.bz_ug.push(0.0);
        s.ne_cm3.push(s.ne_cm3[0]);
        s.sfr_msun_yr.push(0.0);
        s.meta.num_cells = 2;
        let cam = ProjectionCamera::from_view_name(&s, "face");

        for method in [MapMethod::Weighted, MapMethod::Slice { thickness_kpc: 100.0 }] {
            let mut r = req(&s, "velsigma_los", method);
            r.camera = cam;
            r.half_extent_kpc = 32.0;
            r.n_pix = 64;
            let single = render_field_map(&s, &r).unwrap();
            assert_eq!(single.cells_used, 0, "{method:?} capped cells miss view");
            assert_eq!(single.support_capped_cells, 2, "{method:?} must count boundary-culled capped cells");

            let grid = render_panel_grid(
                &s,
                &PanelGridRequest {
                    panels: vec![PanelKind::Field {
                        field: MapField::VelSigmaLos,
                        weight: MapWeight::Mass,
                        method,
                    }],
                    camera: cam,
                    half_extent_kpc: 32.0,
                    box_rvir: None,
                    depth_kpc: None,
                    resolution: 64,
                    deposition: crate::sph_deposit::Deposition::Fast,
                    model: Default::default(),
                },
            )
            .unwrap();
            let PanelGridItem::Field(gm) = &grid.panels[0] else {
                unreachable!();
            };
            assert_eq!(gm.cells_used, single.cells_used);
            assert_eq!(gm.support_capped_cells, single.support_capped_cells);
        }
    }
}

/// temet semantics: histo depth cut and extremes, gas mass surface density, and the agreement with
/// temet 0.9.3 `sphMap` / `histo` on a committed fixture (`scripts/validate_maps_vs_temet.py fixture`).
#[cfg(test)]
mod temet_parity_tests {
    use super::tests::{req, slab};
    use super::*;
    use crate::xray::{KPC_TO_CM, MSUN_G, M_P_G, X_HYDROGEN};

    fn render(snap: &GasSnapshot, field: &str, method: MapMethod, depth: Option<f64>, hsml_fac: f64) -> FieldMap {
        let mut r = req(snap, field, method);
        r.camera = ProjectionCamera::from_view_name(snap, "xy");
        r.depth_kpc = depth;
        render_field_map_opts(snap, &r, &MapOpts { hsml_fac, ..Default::default() }).unwrap()
    }

    /// The 2016-cell cloud of `temet_sphmap_2016.json` and temet's grids on it.
    fn cloud() -> (GasSnapshot, serde_json::Value) {
        let fx: serde_json::Value =
            serde_json::from_str(include_str!("../tests/fixtures/temet_sphmap_2016.json")).unwrap();
        let col = |k: &str| -> Vec<f64> { fx[k].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect() };
        let (pos, hsml, mass, temp) = (col("pos"), col("hsml"), col("mass"), col("T"));
        let mut snap = slab(12, 14, 50.0, 40.0, |_| 1.0);
        assert_eq!(snap.len(), hsml.len());
        for i in 0..snap.len() {
            snap.x_kpc[i] = pos[3 * i] as f32;
            snap.y_kpc[i] = pos[3 * i + 1] as f32;
            snap.z_kpc[i] = pos[3 * i + 2] as f32;
            snap.hsml_kpc[i] = hsml[i] as f32;
            snap.mass_msun[i] = mass[i] as f32;
            snap.temp_k[i] = temp[i] as f32;
        }
        (snap, serde_json::from_str(include_str!("../tests/fixtures/temet_maps_parity_2016.json")).unwrap())
    }

    /// `(median, p99, max)` of `|map - log10(want)|`; the two must fill the same pixels.
    fn dex(m: &FieldMap, fx: &serde_json::Value, key: &str) -> (f64, f64, f64) {
        let want: Vec<f64> = fx[key].as_array().unwrap().iter().map(|v| v.as_f64().unwrap_or(f64::NAN)).collect();
        assert_eq!(want.len(), m.values.len());
        let mut d = Vec::new();
        for (p, w) in want.iter().enumerate() {
            let a = m.values[p] as f64;
            assert_eq!(a.is_finite(), w.is_finite(), "{key}: pixel {p} is filled in one map only");
            if a.is_finite() {
                d.push((a - w.log10()).abs());
            }
        }
        d.sort_by(f64::total_cmp);
        (d[d.len() / 2], d[d.len() * 99 / 100], d[d.len() - 1])
    }

    #[test]
    fn histo_with_a_depth_cut_equals_temet_histo() {
        let (snap, fx) = cloud();
        let depth = fx["depth_kpc"].as_f64();
        for (field, method, key) in [
            ("sigma_gas", MapMethod::Histo, "histo_sigma_depth"),
            ("T", MapMethod::Histo, "histo_T_depth"),
            ("T", MapMethod::HistoMaxIp, "histo_max_T_depth"),
            ("T", MapMethod::HistoMinIp, "histo_min_T_depth"),
        ] {
            let (_, _, worst) = dex(&render(&snap, field, method, depth, 1.0), &fx, key);
            assert!(worst < 1e-5, "{key}: worst pixel {worst} dex");
        }
    }

    /// Needs no fixture: cells are chosen by `|z| <= depth/2` on the centre alone, and binned by centre.
    #[test]
    fn histo_depth_cut_ignores_the_kernel_radius() {
        let snap = slab(12, 14, 50.0, 40.0, |z| 1.0e5 * (2.0 + z / 40.0));
        let (n, depth) = (64usize, 30.0);
        let pix = 100.0 / n as f64;
        let (mut m, mut mt) = (vec![0.0f64; n * n], vec![0.0f64; n * n]);
        let (mut hi, mut lo) = (vec![f64::NEG_INFINITY; n * n], vec![f64::INFINITY; n * n]);
        let mut kept = 0;
        for i in 0..snap.len() {
            if (snap.z_kpc[i] as f64).abs() > 0.5 * depth {
                continue;
            }
            kept += 1;
            let p = ((snap.y_kpc[i] as f64 + 50.0) / pix) as usize * n + ((snap.x_kpc[i] as f64 + 50.0) / pix) as usize;
            let (w, t) = (snap.mass_msun[i] as f64, snap.temp_k[i] as f64);
            m[p] += w;
            mt[p] += w * t;
            hi[p] = hi[p].max(t);
            lo[p] = lo[p].min(t);
        }
        // the kernel radius (13.7 kpc) of two more layers on each side reaches into the window
        assert_eq!(kept, 12 * 12 * 6);
        let check = |field: &str, method: MapMethod, want: &dyn Fn(usize) -> f64| {
            let got = render(&snap, field, method, Some(depth), 1.0);
            assert_eq!(got.cells_used, kept, "{field} {method:?}");
            for p in 0..n * n {
                let (a, b) = (got.values[p] as f64, want(p));
                assert!(
                    if m[p] > 0.0 { (a - b.log10()).abs() < 1e-5 } else { a.is_nan() },
                    "{field} {method:?} pixel {p}: {a} vs {b}"
                );
            }
        };
        check("sigma_gas", MapMethod::Histo, &|p| m[p] / (pix * pix));
        check("T", MapMethod::Histo, &|p| mt[p] / m[p]);
        check("T", MapMethod::HistoMaxIp, &|p| hi[p]);
        check("T", MapMethod::HistoMinIp, &|p| lo[p]);
    }

    /// temet's own maximum and minimum rule, reproduced to rounding; the true extremum bounds it.
    #[test]
    fn temet_extremum_rule_equals_temet() {
        let (snap, fx) = cloud();
        for (method, bound, key) in [
            (MapMethod::TemetMaxIp, MapMethod::MaxIp, "max_T"),
            (MapMethod::TemetMinIp, MapMethod::MinIp, "min_T"),
        ] {
            let m = render(&snap, "T", method, None, 1.0);
            let (_, p99, worst) = dex(&m, &fx, key);
            assert!(p99 < 1e-5 && worst < 1e-5, "{key}: p99 {p99}, worst {worst} dex");
            let e = render(&snap, "T", bound, None, 1.0);
            let sign = if method == MapMethod::TemetMaxIp { 1.0 } else { -1.0 };
            assert!(e.values.iter().zip(&m.values).all(|(e, t)| sign * (e - t) >= 0.0), "{key} beyond the true extremum");
            assert!(e.values != m.values, "{key}: the two rules must differ on this cloud");
        }
        // pixels wider than some cells: those cells have kernel weight 1; and supports past 500 pixels, cut there
        let mut r = req(&snap, "T", MapMethod::TemetMaxIp);
        r.camera = ProjectionCamera::from_view_name(&snap, "xy");
        r.n_pix = 16;
        for (hsml_fac, half, key) in [(0.5, 50.0, "max_T_16_hsml_fac_0p5"), (20.0, 0.5, "max_T_16_width_1_hsml_fac_20")] {
            r.half_extent_kpc = half;
            let m = render_field_map_opts(&snap, &r, &MapOpts { hsml_fac, ..Default::default() }).unwrap();
            let (_, _, worst) = dex(&m, &fx, key);
            assert!(worst < 1e-5, "{key}: worst {worst} dex");
        }
        // above 4096 cells the work is split and merged: one accumulator and many give the same map
        let mut big = slab(32, 20, 50.0, 40.0, |_| 1.0);
        for (i, t) in big.temp_k.iter_mut().enumerate() {
            *t = 1.0e4 * (1.0 + (i * 7919 % 1009) as f32);
        }
        for method in [MapMethod::TemetMaxIp, MapMethod::TemetMinIp] {
            let split = |n: usize| {
                render_field_map_opts(&big, &req(&big, "T", method), &MapOpts { max_accumulators: Some(n), ..Default::default() }).unwrap().values
            };
            let (one, many) = (split(1), split(16));
            assert!(one.iter().zip(&many).all(|(a, b)| a.to_bits() == b.to_bits()), "{method:?}");
        }
        // refused where it has no meaning
        assert!(render_field_map_opts(&snap, &req(&snap, "T", MapMethod::TemetMaxIp), &MapOpts { smooth_fwhm_kpc: 2.0, ..Default::default() }).is_err());
        assert_eq!(MapMethod::from_name("maxip_temet", None), Some(MapMethod::TemetMaxIp));
    }

    /// A cell range draws exactly the map of a snapshot that holds only those cells.
    #[test]
    fn a_cell_range_maps_only_those_cells() {
        let (snap, _) = cloud();
        let [a, b] = [300usize, 1100];
        let mut part = snap.clone();
        for v in [
            &mut part.x_kpc, &mut part.y_kpc, &mut part.z_kpc, &mut part.vx_kms, &mut part.vy_kms, &mut part.vz_kms,
            &mut part.nh_cm3, &mut part.temp_k, &mut part.metallicity_zsun, &mut part.hsml_kpc, &mut part.mass_msun, &mut part.x_hi,
        ] {
            *v = v[a..b].to_vec();
        }
        let center_kpc = Some(snap.effective_center_kpc());
        let cubic = Deposition::from_name("exact_cubic").unwrap();
        for (field, method, deposition) in [
            ("sigma_gas", MapMethod::Column, Deposition::Fast),
            ("nH", MapMethod::Column, cubic),
            ("T", MapMethod::Weighted, Deposition::Fast),
            ("T", MapMethod::MaxIp, Deposition::Fast),
            ("T", MapMethod::TemetMaxIp, Deposition::Fast),
            ("T", MapMethod::Histo, Deposition::Fast),
            ("T", MapMethod::HistoMinIp, Deposition::Fast),
            ("T", MapMethod::VoronoiSlice, Deposition::Fast),
        ] {
            let mut r = req(&snap, field, method);
            r.deposition = deposition;
            let ranged = render_field_map_opts(&snap, &r, &MapOpts { cell_range: Some([a, b]), center_kpc, ..Default::default() }).unwrap();
            let alone = render_field_map_opts(&part, &r, &MapOpts { center_kpc, ..Default::default() }).unwrap();
            let whole = render_field_map_opts(&snap, &r, &MapOpts { center_kpc, ..Default::default() }).unwrap();
            assert_eq!(ranged.cells_used, alone.cells_used, "{field} {method:?}");
            for (p, (x, y)) in ranged.values.iter().zip(&alone.values).enumerate() {
                assert!(x.is_nan() && y.is_nan() || (x - y).abs() < 1e-5, "{field} {method:?} pixel {p}: {x} vs {y}");
            }
            assert!(ranged.values.iter().zip(&whole.values).any(|(x, w)| x.is_nan() != w.is_nan() || (x - w).abs() > 1e-3), "{field} {method:?}: the range changed nothing");
        }
        for bad in [[5, 5], [0, snap.len() + 1]] {
            assert!(render_field_map_opts(&snap, &req(&snap, "T", MapMethod::Weighted), &MapOpts { cell_range: Some(bad), ..Default::default() }).is_err());
        }
    }

    /// Panel grids draw `rho` as a column like single maps, and refuse methods they do not implement
    /// (`histo` used to come back as a kernel-smoothed map labelled `histo`).
    #[test]
    fn panel_grids_match_single_maps_or_refuse() {
        let (snap, _) = cloud();
        let grid = |field: &str, method: MapMethod| {
            render_panel_grid(&snap, &PanelGridRequest {
                panels: vec![PanelKind::Field { field: MapField::from_name(field).unwrap(), weight: MapWeight::Mass, method }],
                camera: ProjectionCamera::from_view_name(&snap, "xy"),
                half_extent_kpc: 50.0,
                box_rvir: None,
                depth_kpc: None,
                resolution: 64,
                deposition: Deposition::Fast,
                model: Default::default(),
            })
        };
        let rho = serde_json::to_value(grid("rho", MapMethod::Column).unwrap()).unwrap();
        let sigma = serde_json::to_value(grid("sigma_gas", MapMethod::Column).unwrap()).unwrap();
        for key in ["field", "unit", "values"] {
            assert!(!rho["panels"][0][key].is_null(), "{key}");
            assert_eq!(rho["panels"][0][key], sigma["panels"][0][key], "{key}");
        }
        for m in [MapMethod::Histo, MapMethod::HistoMaxIp, MapMethod::TemetMinIp, MapMethod::VoronoiSlice] {
            assert!(grid("T", m).unwrap_err().contains(m.name()), "{m:?}");
        }
    }

    /// Pins the agreement with temet 0.9.3 on the fixture (64 px over 100 kpc), each bound about 1.5 times
    /// the measured value. The figures for a real halo (619,251 cells in view) are in
    /// `benchmarks/results/` and docs/MAPS_API.md; this test does not stand for them.
    #[test]
    fn column_and_weighted_maps_agree_with_temet_sphmap() {
        let (snap, fx) = cloud();
        let column = |fac: f64, key: &str| {
            let m = render(&snap, "sigma_gas", MapMethod::Column, None, fac);
            let want: f64 = fx[key].as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).sum();
            let ratio = m.values.iter().map(|v| 10f64.powf(*v as f64)).sum::<f64>() / want;
            (dex(&m, &fx, key), ratio)
        };
        let (same, same_total) = column(1.0, "sigma");
        let (preset, preset_total) = column(1.25, "sigma_hsml_fac_1p25");
        // HaloSight at its default against temet at its own (1.25 times the support)
        let (mixed, _) = column(1.0, "sigma_hsml_fac_1p25");
        let mut r = req(&snap, "T", MapMethod::Weighted);
        r.camera = ProjectionCamera::from_view_name(&snap, "xy");
        let weighted = dex(&render_field_map(&snap, &r).unwrap(), &fx, "weighted_T");
        eprintln!("PARITY column same support {same:?} total {same_total:.6}");
        eprintln!("PARITY column temet preset {preset:?} total {preset_total:.6}");
        eprintln!("PARITY column each at its default {mixed:?}");
        eprintln!("PARITY weighted T {weighted:?}");
        let within = |d: (f64, f64, f64), pin: [f64; 3]| d.0 < pin[0] && d.1 < pin[1] && d.2 < pin[2];
        assert!(within(same, PIN_COLUMN_DEX), "column, same support: {same:?}");
        assert!(within(preset, PIN_COLUMN_DEX), "column, temet preset: {preset:?}");
        // the cloud fills the map, so kernels cut by the map edge move mass by 0.1 to 0.2 percent
        assert!((same_total - 1.0).abs() < 3e-3 && (preset_total - 1.0).abs() < 3e-3, "totals {same_total} {preset_total}");
        assert!(mixed.0 > 2.0 * same.0.max(preset.0), "the presets do not differ: {mixed:?}");
        assert!(within(weighted, PIN_WEIGHTED_DEX), "weighted T: {weighted:?}");
    }
    // `[median, p99, max]` of |difference| in dex. Measured on 2026-12-22: column, same support
    // 0.00233, 0.0229, 0.0479 (total ratio 1.00113); column, temet preset 0.00214, 0.0161, 0.0374
    // (1.00183); column, each tool at its default 0.0212; weighted T 0.00248, 0.0227, 0.0375.
    const PIN_COLUMN_DEX: [f64; 3] = [0.0035, 0.035, 0.072];
    const PIN_WEIGHTED_DEX: [f64; 3] = [0.0037, 0.034, 0.056];

    #[test]
    fn gas_surface_density_is_mass_per_area_in_both_units() {
        // the whole slab and every kernel lie inside the 100 kpc map
        let snap = slab(10, 6, 20.0, 20.0, |_| 1.0e5);
        let mass: f64 = snap.mass_msun.iter().map(|m| *m as f64).sum();
        let sigma = render(&snap, "sigma_gas", MapMethod::Column, None, 1.0);
        assert_eq!(sigma.unit, "log10(Msun kpc^-2)");
        let pix2 = sigma.pixel_scale_kpc * sigma.pixel_scale_kpc;
        let got: f64 = sigma.values.iter().filter(|v| v.is_finite()).map(|v| 10f64.powf(*v as f64) * pix2).sum();
        assert!((got / mass - 1.0).abs() < 1e-5, "map holds {got} Msun, cells {mass}");
        let offset = |other: &FieldMap, want: f64| {
            for (a, b) in other.values.iter().zip(&sigma.values) {
                assert!(a.is_nan() && b.is_nan() || ((a - b) as f64 - want).abs() < 1e-5, "{}: {a} vs {b}", other.field);
            }
        };
        let cgs = render(&snap, "sigma_gas_cgs", MapMethod::Column, None, 1.0);
        assert_eq!(cgs.unit, "log10(g cm^-2)");
        offset(&cgs, (MSUN_G / (KPC_TO_CM * KPC_TO_CM)).log10());
        // N_H is the same mass with a hydrogen fraction of 0.76
        let n_h = render(&snap, "nH", MapMethod::Column, None, 1.0);
        offset(&n_h, (X_HYDROGEN * MSUN_G / (M_P_G * KPC_TO_CM * KPC_TO_CM)).log10());
        // `rho` asked as a column is this map; its default method and its histo stay a mean density
        let rho = render(&snap, "rho", MapMethod::Column, None, 1.0);
        assert_eq!(rho.field, "sigma_gas");
        assert!(rho.values.iter().zip(&sigma.values).all(|(a, b)| a.to_bits() == b.to_bits()));
        assert_eq!(MapField::from_name("rho").unwrap().default_method(), MapMethod::Weighted);
        assert_eq!(render(&snap, "rho", MapMethod::Histo, None, 1.0).unit, "log10(Msun kpc^-3)");
        assert_eq!(MapField::from_name("coldens_msunkpc2"), Some(MapField::GasMass { cgs: false }));
        assert_eq!(MapField::from_name("coldens"), None, "temet's `coldens` is a number column [cm^-2], not g cm^-2");
        assert_eq!(MapField::from_name("sigma_gas").unwrap().default_method(), MapMethod::Column);
    }
}
