//! Rayon-Parallel 2D Multi-Messenger Sky Projection Map Engine.
//!
//! Deposits unstructured 3D simulation gas cells (`GasSnapshot` `CGS1 v3`) onto a calibrated FP64
//! 2D projection grid via mass- and integral-conserving normalized M4 cubic-spline kernel splatting:
//!
//! $$\mathrm{map}[p] = \frac{1}{dA_{\rm pix}} \sum_i (f_i\, V_i)\, W_i(p), \qquad \sum_p W_i(p) = 1$$
//!
//! guaranteeing that:
//! 1. $\sum_p \mathrm{map}[p]\, dA_{\rm pix} = \sum_i f_i V_i$ (exact 3D volume integral conservation), and
//! 2. Uniform slabs and pixel centers match closed-form & 3D SALSA sightline integrals!
//!
//! Supports 9 calibrated physical observables:
//! 1. `XraySoftSb` (`0.5-2.0 keV` X-ray Surface Brightness [erg s^-1 cm^-2 arcmin^-2])
//! 2. `XrayHardSb` (`2.0-10.0 keV` X-ray Surface Brightness [erg s^-1 cm^-2 arcmin^-2])
//! 3. `Tsl` (Mazzotta+04 Spectroscopic-Like Temperature [keV])
//! 4. `ComptonY` (Thermal SZ Compton-y [dimensionless], plus aperture-integrated $Y_{500}$ [kpc^2])
//! 5. `Ksz` (Kinetic SZ $\Delta T_{\rm kSZ}$ [uK], signed diverging)
//! 6. `FrbDm` (FRB Dispersion Measure DM [pc cm^-3])
//! 7. `FaradayRm` (Faraday Rotation Measure RM [rad m^-2], signed diverging)
//! 8. `HiColumn` (Neutral Hydrogen $N_{\rm HI}$ [cm^-2])
//! 9. `HiMoment1` (HI 21 cm Intensity-Weighted Velocity Moment-1 [km s^-1], signed diverging)
//! 10. `IonColumn(ion)` (any tracked ion column $N_{\rm ion}$ [cm^-2], e.g. `n_ovi`, `n_mgii`)

use crate::io::fits_writer::{write_image_fits_2d, ImageFitsMeta};
use crate::ionization::{IonId, IonizationModel};
use crate::snapshot::GasSnapshot;
use crate::volume::VolumeField;
use crate::xray::{
    cell_volume_kpc3, xray_cooling_hard_cgs, xray_cooling_soft_cgs, ARCMIN2_PER_SR, KPC3_TO_CM3,
    KPC_TO_CM, K_B_ERG_K, K_B_KEV_K, TSL_T_MIN_K, XRAY_T_MIN_K,
};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::time::Instant;

// Exact multi-messenger constants matching `crate::raycast`.
const KPC_TO_PC: f64 = 1000.0;
const SIGMA_T_CM2: f64 = 6.652_458_732_1e-25;
const ME_C2_ERG: f64 = 8.187_105_776_9e-7;
const C_CMS: f64 = 2.997_924_58e10;
const T_CMB_K: f64 = 2.725_48;
const RM_PREFACTOR: f64 = 0.8119;
pub(crate) const MAX_KERNEL_RADIUS_PIX: i32 = 24;
/// Floor on the 2D kernel support in units of `r_cell = (3 V / 4 pi)^(1/3)`. With `hsml = 2 r_cell`
/// the support is only ~1.24 cell spacings, and the projected M4 kernels of a cubic lattice then
/// ripple by ~6% on pixels finer than the cells; a 3 `r_cell` (~1.86 spacing) support keeps it < 2%.
pub(crate) const MIN_KERNEL_SUPPORT_RCELL: f64 = 3.0;

/// Calibrated physical sky-projection observables.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProjectionMapKind {
    XraySoftSb,
    XrayHardSb,
    Tsl,
    ComptonY,
    Ksz,
    FrbDm,
    FaradayRm,
    HiColumn,
    HiMoment1,
    IonColumn(IonId),
}

impl ProjectionMapKind {
    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw.trim().to_ascii_lowercase().replace(['-', ' '], "_");
        match key.as_str() {
            "xray_sb" | "xray_soft" | "xray_soft_sb" | "sx_soft" => Some(Self::XraySoftSb),
            "xray_hard" | "xray_hard_sb" | "sx_hard" => Some(Self::XrayHardSb),
            "t_sl" | "tsl" | "mazzotta_tsl" => Some(Self::Tsl),
            "compton_y" | "tsz" | "y" => Some(Self::ComptonY),
            "ksz" | "ksz_dt" | "dt_ksz" => Some(Self::Ksz),
            "frb_dm" | "dm" => Some(Self::FrbDm),
            "faraday_rm" | "rm" => Some(Self::FaradayRm),
            "hi_column" | "nhi" | "n_hi" | "hi" => Some(Self::HiColumn),
            "hi_moment1" | "hi_v1" | "v1_hi" | "moment1" => Some(Self::HiMoment1),
            _ => key
                .strip_prefix("ion_column_")
                .or_else(|| key.strip_prefix("n_"))
                .and_then(IonId::from_name)
                .map(Self::IonColumn),
        }
    }

    pub fn id(self) -> String {
        match self {
            Self::XraySoftSb => "xray_soft",
            Self::XrayHardSb => "xray_hard",
            Self::Tsl => "t_sl",
            Self::ComptonY => "compton_y",
            Self::Ksz => "ksz",
            Self::FrbDm => "frb_dm",
            Self::FaradayRm => "faraday_rm",
            Self::HiColumn => "hi_column",
            Self::HiMoment1 => "hi_moment1",
            // `n_hi` already names HiColumn, so H I uses the long prefix to round-trip via from_name.
            Self::IonColumn(IonId::HI) => "ion_column_hi",
            Self::IonColumn(ion) => return format!("n_{}", ion.spec().name.to_ascii_lowercase()),
        }
        .to_string()
    }

    pub fn label(self) -> String {
        match self {
            Self::XraySoftSb => "Soft X-Ray SB (0.5-2 keV)",
            Self::XrayHardSb => "Hard X-Ray SB (2-10 keV)",
            Self::Tsl => "Mazzotta T_sl",
            Self::ComptonY => "tSZ Compton-y",
            Self::Ksz => "Kinetic SZ ΔT_kSZ",
            Self::FrbDm => "FRB Dispersion Measure",
            Self::FaradayRm => "Faraday Rotation Measure",
            Self::HiColumn => "HI 21 cm Column N_HI",
            Self::HiMoment1 => "HI Velocity Moment-1",
            Self::IonColumn(ion) => return format!("{} Column", ion.spec().name),
        }
        .to_string()
    }

    pub const fn fits_bunit(self) -> &'static str {
        match self {
            Self::XraySoftSb | Self::XrayHardSb => "erg s^-1 cm^-2 arcmin^-2",
            Self::Tsl => "keV",
            Self::ComptonY => "dimensionless",
            Self::Ksz => "uK",
            Self::FrbDm => "pc cm^-3",
            Self::FaradayRm => "rad m^-2",
            Self::HiColumn | Self::IonColumn(_) => "cm^-2",
            Self::HiMoment1 => "km s^-1",
        }
    }

    pub const fn is_diverging(self) -> bool {
        matches!(self, Self::Ksz | Self::FaradayRm | Self::HiMoment1)
    }

    /// True if this map is a ratio of two weighted projections (`num / den`).
    const fn is_ratio(self) -> bool {
        matches!(self, Self::Tsl | Self::HiMoment1)
    }
}

/// Most maps one projection call deposits (size of the per-cell value buffers).
pub const MAX_PROJECTION_MAPS: usize = 12;

/// Proper line-of-sight extent of the gas [kpc], each cell padded by half its cube-root volume.
/// This is the path every map pixel integrates through. It differs from `meta.box_size_kpc` for
/// cutouts, whose header `BoxSize` is the parent simulation box.
pub fn gas_los_extent_kpc(snapshot: &GasSnapshot, los: [f64; 3]) -> f64 {
    if !los[0].is_finite() || !los[1].is_finite() || !los[2].is_finite() {
        return 0.0;
    }
    let center = snapshot.effective_center_kpc();
    let periodic = snapshot.periodic_box_kpc().is_some();
    let (lo, hi) = (0..snapshot.len())
        .into_par_iter()
        .filter_map(|i| {
            let d = if periodic {
                let [dx, dy, dz] = snapshot.delta_kpc(
                    [
                        snapshot.x_kpc[i] as f64,
                        snapshot.y_kpc[i] as f64,
                        snapshot.z_kpc[i] as f64,
                    ],
                    center,
                );
                dx * los[0] + dy * los[1] + dz * los[2]
            } else {
                snapshot.x_kpc[i] as f64 * los[0]
                    + snapshot.y_kpc[i] as f64 * los[1]
                    + snapshot.z_kpc[i] as f64 * los[2]
            };
            let h = 0.5 * cell_volume_kpc3(snapshot, i).max(0.0).cbrt();
            if d.is_finite() && h.is_finite() {
                Some((d - h, d + h))
            } else {
                None
            }
        })
        .reduce(
            || (f64::INFINITY, f64::NEG_INFINITY),
            |a, b| (a.0.min(b.0), a.1.max(b.1)),
        );
    if lo.is_finite() && hi.is_finite() && hi > lo {
        hi - lo
    } else {
        0.0
    }
}

/// Orthonormal 3D projection camera basis `(right, up, los)`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct ProjectionCamera {
    pub right: [f64; 3],
    pub up: [f64; 3],
    pub los: [f64; 3],
    pub view_label: &'static str,
}

fn vec_norm(v: [f64; 3]) -> f64 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

fn vec_normalize(v: [f64; 3], fallback: [f64; 3]) -> [f64; 3] {
    let n = vec_norm(v);
    if n > 1e-12 && n.is_finite() {
        [v[0] / n, v[1] / n, v[2] / n]
    } else {
        fallback
    }
}

fn vec_cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn vec_dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

impl ProjectionCamera {
    /// Construct a guaranteed right-handed orthonormal basis from `(right, up, los)`.
    pub fn from_basis(right: [f64; 3], up: [f64; 3], los: [f64; 3], view_label: &'static str) -> Self {
        let l = vec_normalize(los, [0.0, 0.0, 1.0]);
        let r_dot = vec_dot(right, l);
        let r_orth = [
            right[0] - r_dot * l[0],
            right[1] - r_dot * l[1],
            right[2] - r_dot * l[2],
        ];
        let fallback_r = if l[2].abs() < 0.9 {
            vec_normalize(vec_cross([0.0, 0.0, 1.0], l), [1.0, 0.0, 0.0])
        } else {
            [1.0, 0.0, 0.0]
        };
        let r = vec_normalize(r_orth, fallback_r);
        let mut u = vec_normalize(vec_cross(l, r), [0.0, 1.0, 0.0]);
        if vec_dot(u, up) < 0.0 {
            u = [-u[0], -u[1], -u[2]];
        }
        Self {
            right: r,
            up: u,
            los: l,
            view_label,
        }
    }

    /// Construct an orthonormal orbit camera from spherical angles `(az_deg, el_deg)` and
    /// in-plane roll `roll_deg`.
    ///
    /// Uses the same azimuth/elevation convention as `/ws/live` (`los` pointing from the
    /// orbiting camera toward the origin) and applies `roll_deg` counter-clockwise in the
    /// `(right, up)` image plane. Non-finite inputs fall back to `0.0`.
    pub fn from_angles(az_deg: f64, el_deg: f64, roll_deg: f64) -> Self {
        let az = if az_deg.is_finite() {
            az_deg.to_radians()
        } else {
            0.0
        };
        let el = if el_deg.is_finite() {
            el_deg.clamp(-89.999, 89.999).to_radians()
        } else {
            0.0
        };
        let roll = if roll_deg.is_finite() {
            roll_deg.to_radians()
        } else {
            0.0
        };

        let (sin_az, cos_az) = az.sin_cos();
        let (sin_el, cos_el) = el.sin_cos();
        let los = vec_normalize(
            [-cos_el * cos_az, -sin_el, -cos_el * sin_az],
            [0.0, 0.0, 1.0],
        );
        let world_up = if los[1].abs() > 0.98 {
            [1.0, 0.0, 0.0]
        } else {
            [0.0, 1.0, 0.0]
        };
        let r0 = vec_normalize(vec_cross(world_up, los), [1.0, 0.0, 0.0]);
        let u0 = vec_normalize(vec_cross(los, r0), [0.0, 1.0, 0.0]);

        let (sr, cr) = roll.sin_cos();
        let right = [
            r0[0] * cr + u0[0] * sr,
            r0[1] * cr + u0[1] * sr,
            r0[2] * cr + u0[2] * sr,
        ];
        let up = [
            -r0[0] * sr + u0[0] * cr,
            -r0[1] * sr + u0[1] * cr,
            -r0[2] * sr + u0[2] * cr,
        ];
        Self::from_basis(right, up, los, "orbit")
    }

    /// Resolve a standard named view (`"face"`, `"edge"`, `"xy"`, `"xz"`, `"yz"`) for a snapshot.
    pub fn from_view_name(snapshot: &GasSnapshot, view: &str) -> Self {
        let xh = snapshot.meta.xhat;
        let yh = snapshot.meta.yhat;
        let lh = snapshot.meta.lhat;
        match view.trim().to_ascii_lowercase().as_str() {
            "edge" | "edge-on" | "edge_on" => {
                Self::from_basis(xh, lh, [-yh[0], -yh[1], -yh[2]], "edge")
            }
            "xy" => Self::from_basis([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], "xy"),
            "xz" => Self::from_basis([1.0, 0.0, 0.0], [0.0, 0.0, 1.0], [0.0, -1.0, 0.0], "xz"),
            "yz" => Self::from_basis([0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0], "yz"),
            _ => Self::from_basis(xh, yh, lh, "face"),
        }
    }

    /// Whether `+right` points toward celestial East for an observer at `-los` (`+los` receding)
    /// with North along `+up`.
    ///
    /// On the sky, East × North points away from the observer (`+los`), so East = `+right`
    /// iff `(right × up) · los > 0`, which gives `CDELT1 > 0` (matching `ppv_cube_fits`).
    pub fn east_is_right(&self) -> bool {
        vec_dot(vec_cross(self.right, self.up), self.los) > 0.0
    }
}

/// Request parameters for 2D sky projection bundle computation.
#[derive(Debug, Clone)]
pub struct ProjectionConfig {
    pub maps: Vec<ProjectionMapKind>,
    pub size: usize,
    pub half_extent_kpc: f64,
    pub camera: ProjectionCamera,
    /// CLOUDY ionization table used for [`ProjectionMapKind::IonColumn`] maps.
    pub ionization_model: IonizationModel,
}

/// Single calibrated 2D sky projection map.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectedMap {
    pub kind: String,
    pub label: String,
    pub unit: String,
    pub diverging: bool,
    pub width: usize,
    pub height: usize,
    pub min: f64,
    pub max: f64,
    pub p5: f64,
    pub p99: f64,
    /// Row-major (`y * width + x`) calibrated physical pixel values.
    pub values: Vec<f32>,
}

fn default_fast_deposition() -> String {
    crate::sph_deposit::Deposition::Fast.name().to_string()
}

/// Complete multi-messenger 2D projection bundle result with global cluster/halo integrals.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectionBundleResult {
    pub snapshot_name: String,
    pub num_cells: usize,
    pub size: usize,
    pub view: String,
    #[serde(default = "default_fast_deposition")]
    pub deposition: String,
    pub half_extent_kpc: f64,
    pub pixel_scale_kpc: f64,
    pub redshift: f64,
    pub rvir_kpc: f64,
    pub r500_kpc: f64,
    pub has_bfield: bool,
    pub lx_soft_erg_s: f64,
    pub lx_hard_erg_s: f64,
    pub y500_kpc2: f64,
    pub t_sl_global_kev: f64,
    pub maps: Vec<ProjectedMap>,
    pub elapsed_ms: f64,
    /// Per-axis path-weighted CLOUDY LUT out-of-range clamp fractions when any requested map in
    /// the projection bundle queries the CLOUDY ionization table (`None` otherwise).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lut_out_of_range: Option<crate::diagnostics::LutOutOfRange>,
}

/// Scale-invariant $O(N)$ percentile limits working accurately across arbitrary physical
/// magnitudes (including X-ray surface brightness $\sim 10^{-16}\text{--}10^{-10}$),
/// reusing caller-supplied scratch buffer `finite`.
fn scale_invariant_percentiles_into(
    values: &[f32],
    lo_pct: f64,
    hi_pct: f64,
    finite: &mut Vec<f32>,
) -> (f64, f64) {
    finite.clear();
    finite.extend(values.iter().copied().filter(|v| v.is_finite()));
    if finite.is_empty() {
        return (0.0, 0.0);
    }
    if finite.len() == 1 {
        let v = finite[0] as f64;
        return (v, v);
    }
    let last = finite.len() - 1;
    let lo = if lo_pct.is_finite() {
        lo_pct.clamp(0.0, 100.0)
    } else {
        0.0
    };
    let hi = if hi_pct.is_finite() {
        hi_pct.clamp(lo, 100.0)
    } else {
        100.0
    };
    let idx_lo = ((lo / 100.0) * (last as f64)).round() as usize;
    let idx_hi = ((hi / 100.0) * (last as f64)).round() as usize;
    let idx_lo = idx_lo.min(last);
    let idx_hi = idx_hi.min(last);
    let cmp = |a: &f32, b: &f32| a.partial_cmp(b).unwrap_or(Ordering::Equal);
    let (_, &mut z1, right) = finite.select_nth_unstable_by(idx_lo, cmp);
    let z2 = if idx_hi <= idx_lo {
        z1
    } else {
        let rel_hi = idx_hi - idx_lo - 1;
        let (_, &mut hi_val, _) = right.select_nth_unstable_by(rel_hi, cmp);
        hi_val
    };
    (z1 as f64, z2 as f64)
}

/// Scale-invariant $O(N)$ percentile limits working accurately across arbitrary physical
/// magnitudes (including X-ray surface brightness $\sim 10^{-16}\text{--}10^{-10}$).
pub(crate) fn scale_invariant_percentiles(values: &[f32], lo_pct: f64, hi_pct: f64) -> (f64, f64) {
    let mut finite = Vec::with_capacity(values.len());
    scale_invariant_percentiles_into(values, lo_pct, hi_pct, &mut finite)
}

/// Projected 3D M4 cubic B-spline kernel on normalized radius `q = r / r_max in [0, 1]`,
/// normalized so `w(0) = 1` and `w(q >= 1) = 0`.
///
/// Uses a fast 512-bin lookup of the closed-form line-of-sight projection of the 3D M4 kernel
/// ([`crate::sph_deposit::projected_cubic_spline_weight`]), eliminating the `1 - 20/21 = 4.76%`
/// central column bias of the unprojected 2D M4 profile.
#[inline]
pub(crate) fn m4_kernel_weight(q: f64) -> f64 {
    crate::sph_deposit::projected_cubic_spline_weight(q)
}

/// Compute one or more 2D multi-messenger sky projection maps in a single `rayon`-parallel pass
/// over all gas cells in `snapshot` using the default `fast` deposition.
pub fn project_multi_messenger_maps(
    snapshot: &GasSnapshot,
    cfg: &ProjectionConfig,
) -> ProjectionBundleResult {
    project_multi_messenger_maps_with(snapshot, cfg, crate::sph_deposit::Deposition::Fast)
}

/// Estimate exact 2D `(cell, pixel)` quadrature evaluations for [`project_multi_messenger_maps_with`].
pub fn estimate_exact_projection_evals(snapshot: &GasSnapshot, cfg: &ProjectionConfig) -> u64 {
    let size = cfg.size.clamp(32, 512);
    let half_ext = if cfg.half_extent_kpc.is_finite() && cfg.half_extent_kpc > 0.0 {
        cfg.half_extent_kpc
    } else {
        (snapshot.meta.rvir_kpc * 1.15)
            .max(snapshot.meta.view_extent_kpc() * 0.5)
            .max(1.0)
    };
    let inv_pix_kpc = size as f64 / (2.0 * half_ext);
    let center = snapshot.effective_center_kpc();
    let (right, up) = (cfg.camera.right, cfg.camera.up);
    (0..snapshot.len())
        .into_par_iter()
        .map(|i| {
            let [dx, dy, dz] = snapshot.delta_kpc(
                [
                    snapshot.x_kpc[i] as f64,
                    snapshot.y_kpc[i] as f64,
                    snapshot.z_kpc[i] as f64,
                ],
                center,
            );
            let u = dx * right[0] + dy * right[1] + dz * right[2];
            let v = dx * up[0] + dy * up[1] + dz * up[2];
            let (_, h_kpc) = crate::volume::cell_volume_and_h_kpc(
                snapshot.mass_msun[i],
                snapshot.nh_cm3[i],
                snapshot.hsml_kpc[i],
            );
            if u + h_kpc < -half_ext
                || u - h_kpc > half_ext
                || v + h_kpc < -half_ext
                || v - h_kpc > half_ext
            {
                return 0;
            }
            let qx = (u + half_ext) * inv_pix_kpc;
            let qy = (v + half_ext) * inv_pix_kpc;
            crate::sph_deposit::exact_2d_pixel_evals(qx, qy, h_kpc * inv_pix_kpc, size)
        })
        .reduce(|| 0u64, u64::saturating_add)
}

/// [`project_multi_messenger_maps_with`] with pre-flight exact work-budget enforcement.
pub fn try_project_multi_messenger_maps_with(
    snapshot: &GasSnapshot,
    cfg: &ProjectionConfig,
    deposition: crate::sph_deposit::Deposition,
) -> Result<ProjectionBundleResult, String> {
    if matches!(deposition, crate::sph_deposit::Deposition::Exact(_)) && crate::kernel_ray::CellBoxes::of(snapshot).is_none() {
        let evals = estimate_exact_projection_evals(snapshot, cfg);
        crate::sph_deposit::check_exact_2d_time_budget(evals)?;
    }
    Ok(project_multi_messenger_maps_with(snapshot, cfg, deposition))
}

/// Compute one or more 2D multi-messenger sky projection maps with selectable kernel deposition.
pub fn project_multi_messenger_maps_with(
    snapshot: &GasSnapshot,
    cfg: &ProjectionConfig,
    deposition: crate::sph_deposit::Deposition,
) -> ProjectionBundleResult {
    let exact_kernel = match deposition {
        crate::sph_deposit::Deposition::Fast => None,
        crate::sph_deposit::Deposition::Exact(k) => Some(k),
    };
    let t0 = Instant::now();
    let size = cfg.size.clamp(32, 512);
    let n_pix = size * size;
    let half_ext = if cfg.half_extent_kpc.is_finite() && cfg.half_extent_kpc > 0.0 {
        cfg.half_extent_kpc
    } else {
        (snapshot.meta.rvir_kpc * 1.15).max(snapshot.meta.view_extent_kpc() * 0.5).max(1.0)
    };
    let pix_kpc = (2.0 * half_ext) / (size as f64);
    let pix_area_kpc2 = pix_kpc * pix_kpc;
    let inv_pix_kpc = 1.0 / pix_kpc;
    let inv_pix_area = 1.0 / pix_area_kpc2;

    let maps_req = if cfg.maps.is_empty() {
        vec![
            ProjectionMapKind::XraySoftSb,
            ProjectionMapKind::ComptonY,
            ProjectionMapKind::FrbDm,
            ProjectionMapKind::FaradayRm,
        ]
    } else {
        // Deduplicate and cap: the per-cell deposit buffers hold MAX_PROJECTION_MAPS slots.
        let mut uniq: Vec<ProjectionMapKind> = Vec::with_capacity(MAX_PROJECTION_MAPS);
        for &k in &cfg.maps {
            if !uniq.contains(&k) && uniq.len() < MAX_PROJECTION_MAPS {
                uniq.push(k);
            }
        }
        uniq
    };
    let n_maps = maps_req.len();

    let center = snapshot.effective_center_kpc();
    let right = cfg.camera.right;
    let up = cfg.camera.up;
    let los = cfg.camera.los;
    let z = snapshot.meta.redshift.max(0.0);
    let inv_1pz = 1.0 / (1.0 + z);
    let inv_1pz2 = inv_1pz * inv_1pz;
    let sb_prefactor = 1.0 / (4.0 * std::f64::consts::PI * (1.0 + z).powi(4) * ARCMIN2_PER_SR);
    let tsz_prefactor = (SIGMA_T_CM2 / ME_C2_ERG) * K_B_ERG_K;
    let ksz_prefactor = -(SIGMA_T_CM2 / C_CMS) * 1.0e5 * T_CMB_K * 1.0e6;
    let has_bfield = snapshot.has_bfield();
    let need_v_los = maps_req
        .iter()
        .any(|m| matches!(m, ProjectionMapKind::Ksz | ProjectionMapKind::HiMoment1));
    let need_b_par = has_bfield
        && maps_req
            .iter()
            .any(|m| matches!(m, ProjectionMapKind::FaradayRm));
    let min_h_kpc = 0.5 * pix_kpc;
    let min_rmax_kpc = 1.35 * pix_kpc;
    let max_rmax_kpc = (MAX_KERNEL_RADIUS_PIX as f64) * pix_kpc;
    const INV_FOUR_THIRDS_PI: f64 = 3.0 / (4.0 * std::f64::consts::PI);
    let r500_kpc = (0.65 * snapshot.meta.rvir_kpc).max(1e-3);
    let r500_sq = r500_kpc * r500_kpc;

    // Track which maps need denominator grids (ratio fields: T_sl, HI Moment-1)
    let ratio_slots: Vec<Option<usize>> = {
        let mut idx = 0usize;
        maps_req
            .iter()
            .map(|m| {
                if m.is_ratio() {
                    let cur = idx;
                    idx += 1;
                    Some(cur)
                } else {
                    None
                }
            })
            .collect()
    };
    let n_ratios = ratio_slots.iter().filter(|s| s.is_some()).count();
    let n_slots = n_maps + n_ratios;
    let last = (size as i32) - 1;
    // Recorded grid cells are drawn as their boxes, whatever the kernel asked for.
    let boxes = crate::kernel_ray::CellBoxes::of(snapshot);
    let grid = boxes.clone().map(|b| {
        let frame = crate::grid_deposit::Frame {
            camera: cfg.camera,
            center,
            period: snapshot.periodic_box_kpc(),
            half_x: half_ext,
            half_y: half_ext,
            half_depth: f64::INFINITY,
            pix: pix_kpc,
            pix_y: pix_kpc,
            gx: size,
            gy: size,
            with_blocks: false,
        };
        crate::grid_deposit::GridDeposit::new(b, frame, false)
    });

    struct ThreadAcc {
        /// Contiguous pixel-interleaved buffer: `grids[p_idx * n_slots + slot]`.
        /// Slots `0..n_maps` hold map numerators; slots `n_maps..n_slots` hold ratio denominators.
        grids: Vec<f64>,
        /// Reusable L1-resident scratch buffer for single-pass `(p_idx, kernel_weight)` splatting.
        stencil: Vec<(usize, f64)>,
        boxes: crate::grid_deposit::Scratch,
        lx_soft: f64,
        lx_hard: f64,
        y500_3d: f64,
        tsl_num_global: f64,
        tsl_den_global: f64,
        lut_acc: crate::diagnostics::LutOutOfRangeAcc,
    }

    let make_acc = || ThreadAcc {
        grids: vec![0.0_f64; n_pix * n_slots],
        stencil: Vec::with_capacity(256),
        boxes: Default::default(),
        lx_soft: 0.0,
        lx_hard: 0.0,
        y500_3d: 0.0,
        tsl_num_global: 0.0,
        tsl_den_global: 0.0,
        lut_acc: crate::diagnostics::LutOutOfRangeAcc::new(),
    };

    // Pre-slice 4D CLOUDY LUT once at snapshot redshift for any requested ion / H I column maps
    let (cloudy_lut, uses_cloudy_lut) = {
        let mut ions = Vec::new();
        for &kind in &maps_req {
            match kind {
                ProjectionMapKind::IonColumn(ion) if !ions.contains(&ion) => {
                    ions.push(ion);
                }
                ProjectionMapKind::HiColumn | ProjectionMapKind::HiMoment1
                    if !ions.contains(&IonId::HI) =>
                {
                    ions.push(IonId::HI);
                }
                _ => {}
            }
        }
        let uses = !ions.is_empty()
            && !(ions.as_slice() == [IonId::HI] && snapshot.hi_source() == "snapshot_x_HI");
        if ions.is_empty() {
            (None, false)
        } else {
            (
                Some(crate::ionization::FixedRedshiftCloudyLut::new(
                    z,
                    cfg.ionization_model,
                    &ions,
                )),
                uses,
            )
        }
    };

    // Bound the number of fold accumulators (each holds n_slots * n_pix f64 values).
    let min_len = (snapshot.len() / (2 * rayon::current_num_threads().max(1))).max(4096);

    let acc = (0..snapshot.len())
        .into_par_iter()
        .with_min_len(min_len)
        .fold(make_acc, |mut a, i| {
            let [dx, dy, dz] = snapshot.delta_kpc(
                [
                    snapshot.x_kpc[i] as f64,
                    snapshot.y_kpc[i] as f64,
                    snapshot.z_kpc[i] as f64,
                ],
                center,
            );
            let r2_3d = dx * dx + dy * dy + dz * dz;
            if !r2_3d.is_finite() {
                return a;
            }

            let nh_raw = snapshot.nh_cm3[i] as f64;
            let temp_raw = snapshot.temp_k[i] as f64;
            let z_met_raw = snapshot.metallicity_zsun[i] as f64;
            let nh_valid = nh_raw.is_finite();
            let temp_valid = temp_raw.is_finite();
            let z_met_valid = z_met_raw.is_finite();
            let nh = if nh_valid { nh_raw.max(0.0) } else { 0.0 };
            let temp_k = if temp_valid { temp_raw.max(0.0) } else { 0.0 };
            let z_met = if z_met_valid { z_met_raw.max(0.0) } else { 0.0 };
            let ne_raw = snapshot.electron_density(i);
            let ne_valid = ne_raw.is_finite();
            let ne = if ne_valid { ne_raw.max(0.0) } else { 0.0 };
            let vol_kpc3 = boxes.as_ref().and_then(|b| b.side(snapshot, i)).map_or_else(|| cell_volume_kpc3(snapshot, i), |s| s * s * s);
            let vol_cm3 = vol_kpc3 * KPC3_TO_CM3;
            if !vol_kpc3.is_finite() || !vol_cm3.is_finite() {
                return a;
            }

            // Global halo/cluster physical integrals (guarded per derived quantity so
            // e.g. missing metallicity does not drop a cell from SZ, DM, RM, or HI maps)
            let eps_soft = if nh_valid
                && ne_valid
                && temp_valid
                && z_met_valid
                && temp_k >= XRAY_T_MIN_K
            {
                let v = ne * nh * xray_cooling_soft_cgs(temp_k, z_met);
                if v.is_finite() { v } else { 0.0 }
            } else {
                0.0
            };
            let eps_hard = if nh_valid
                && ne_valid
                && temp_valid
                && z_met_valid
                && temp_k >= XRAY_T_MIN_K
            {
                let v = ne * nh * xray_cooling_hard_cgs(temp_k, z_met);
                if v.is_finite() { v } else { 0.0 }
            } else {
                0.0
            };
            let lx_soft_cell = eps_soft * vol_cm3;
            if lx_soft_cell.is_finite() {
                a.lx_soft += lx_soft_cell;
            }
            let lx_hard_cell = eps_hard * vol_cm3;
            if lx_hard_cell.is_finite() {
                a.lx_hard += lx_hard_cell;
            }
            // Compute T^{-3/4} once via two sqrts (exact to ~1 ULP and ~10x faster than powf(-0.75))
            let w_sl_cell = if nh_valid && ne_valid && temp_valid && temp_k >= TSL_T_MIN_K {
                let inv_sqrt_t = 1.0 / temp_k.sqrt();
                let t_m075 = inv_sqrt_t * inv_sqrt_t.sqrt();
                let w_sl = ne * nh * t_m075 * vol_kpc3;
                let w_sl_t = w_sl * (temp_k * K_B_KEV_K);
                if w_sl.is_finite() && w_sl_t.is_finite() {
                    a.tsl_num_global += w_sl_t;
                    a.tsl_den_global += w_sl;
                    w_sl
                } else {
                    0.0
                }
            } else {
                0.0
            };
            let y_integrand_kpc2 = if ne_valid && temp_valid {
                let y = tsz_prefactor * ne * temp_k * (vol_kpc3 * KPC_TO_CM);
                if y.is_finite() { y } else { 0.0 }
            } else {
                0.0
            };
            if r2_3d <= r500_sq {
                a.y500_3d += y_integrand_kpc2;
            }

            // Project centroid into 2D sky coordinates (u, v) in [-half_ext, +half_ext]
            let u = dx * right[0] + dy * right[1] + dz * right[2];
            let v = dx * up[0] + dy * up[1] + dz * up[2];
            // `hsml_kpc` is the full kernel support radius (W = 0 at r = h), as in the voxelizer.
            let (_, h_exact_kpc) = crate::volume::cell_volume_and_h_kpc(
                snapshot.mass_msun[i],
                snapshot.nh_cm3[i],
                snapshot.hsml_kpc[i],
            );
            let h_kpc = (snapshot.hsml_kpc[i] as f64).max(min_h_kpc);
            let r_cell_kpc = (vol_kpc3 * INV_FOUR_THIRDS_PI).cbrt();
            let r_max_kpc = h_kpc
                .max(MIN_KERNEL_SUPPORT_RCELL * r_cell_kpc)
                .max(min_rmax_kpc)
                .min(max_rmax_kpc);
            let r_cull_kpc = if exact_kernel.is_some() {
                h_exact_kpc
            } else {
                r_max_kpc
            };

            // Cull cells completely outside projection viewport + kernel support
            if grid.is_none() && (u + r_cull_kpc < -half_ext
                || u - r_cull_kpc > half_ext
                || v + r_cull_kpc < -half_ext
                || v - r_cull_kpc > half_ext)
            {
                return a;
            }

            a.stencil.clear();
            let mut w_sum = 0.0_f64;
            if let Some(grid) = &grid {
                let stencil = &mut a.stencil;
                grid.deposit(snapshot, i, 0.0, &mut a.boxes, |p0, shares| {
                    stencil.extend(shares.iter().enumerate().filter(|s| *s.1 > 0.0).map(|(k, &f)| (p0 + k, f)));
                });
                w_sum = 1.0;
            } else if let Some(kernel) = exact_kernel {
                let qx = (u + half_ext) * inv_pix_kpc;
                let qy = (v + half_ext) * inv_pix_kpc;
                crate::sph_deposit::pixel_fractions(
                    kernel,
                    qx,
                    qy,
                    h_exact_kpc * inv_pix_kpc,
                    size,
                    &mut a.stencil,
                );
                w_sum = 1.0;
            } else {
                let px_f = (u + half_ext) * inv_pix_kpc - 0.5;
                let py_f = (v + half_ext) * inv_pix_kpc - 0.5;
                let r_max_pix = r_max_kpc * inv_pix_kpc;
                let r_pix = r_max_pix.ceil() as i32;
                let cx = px_f.round() as i32;
                let cy = py_f.round() as i32;
                let inv_r_max_pix = pix_kpc / r_max_kpc;
                let inv_r_max_pix2 = inv_r_max_pix * inv_r_max_pix;

                // Single-pass M4 kernel + sqrt stencil over exact circular chord bounds:
                // accumulates full unclipped w_sum while recording in-viewport (p_idx, w) pairs.
                for oy in -r_pix..=r_pix {
                    let iy = cy + oy;
                    let dy_p = (iy as f64) - py_f;
                    let ddy2 = (dy_p * dy_p) * inv_r_max_pix2;
                    if ddy2 >= 1.0 {
                        continue;
                    }
                    let x_half = (1.0 - ddy2).sqrt() * r_max_pix;
                    let ix0 = ((px_f - x_half).floor() as i32).max(cx - r_pix);
                    let ix1 = ((px_f + x_half).ceil() as i32).min(cx + r_pix);
                    if iy >= 0 && iy <= last {
                        let row_off = (iy as usize) * size;
                        for ix in ix0..=ix1 {
                            let dx_p = (ix as f64) - px_f;
                            let q2 = ddy2 + (dx_p * dx_p) * inv_r_max_pix2;
                            if q2 < 1.0 {
                                let w = m4_kernel_weight(q2.sqrt());
                                if w > 0.0 {
                                    w_sum += w;
                                    if ix >= 0 && ix <= last {
                                        a.stencil.push((row_off + (ix as usize), w));
                                    }
                                }
                            }
                        }
                    } else {
                        for ix in ix0..=ix1 {
                            let dx_p = (ix as f64) - px_f;
                            let q2 = ddy2 + (dx_p * dx_p) * inv_r_max_pix2;
                            if q2 < 1.0 {
                                let w = m4_kernel_weight(q2.sqrt());
                                if w > 0.0 {
                                    w_sum += w;
                                }
                            }
                        }
                    }
                }
            }
            if w_sum <= 1e-18 || a.stencil.is_empty() {
                return a;
            }
            let inv_w_sum_area = inv_pix_area / w_sum;
            let vol_cm_scaled = (vol_kpc3 * KPC_TO_CM) * inv_w_sum_area;
            let vol_pc_scaled = (vol_kpc3 * KPC_TO_PC) * inv_w_sum_area;

            // Precompute per-map integrated quantity `f_i * V_i` (pre-scaled by inv_w_sum_area)
            let (v_los_valid, v_los) = if need_v_los {
                let raw = (snapshot.vx_kms[i] as f64) * los[0]
                    + (snapshot.vy_kms[i] as f64) * los[1]
                    + (snapshot.vz_kms[i] as f64) * los[2];
                if raw.is_finite() {
                    (true, raw)
                } else {
                    (false, 0.0)
                }
            } else {
                (false, 0.0)
            };
            let (b_par_valid, b_par) = if need_b_par {
                let b = snapshot.b_field_ug(i);
                let raw = b[0] * los[0] + b[1] * los[1] + b[2] * los[2];
                if raw.is_finite() {
                    (true, raw)
                } else {
                    (false, 0.0)
                }
            } else {
                (false, 0.0)
            };

            let mut vals = [0.0_f64; MAX_PROJECTION_MAPS * 2];
            for (m_idx, &kind) in maps_req.iter().enumerate() {
                match kind {
                    ProjectionMapKind::XraySoftSb => {
                        vals[m_idx] = eps_soft * vol_cm_scaled * sb_prefactor;
                    }
                    ProjectionMapKind::XrayHardSb => {
                        vals[m_idx] = eps_hard * vol_cm_scaled * sb_prefactor;
                    }
                    ProjectionMapKind::Tsl => {
                        if w_sl_cell > 0.0 {
                            vals[m_idx] = w_sl_cell * (temp_k * K_B_KEV_K) * inv_w_sum_area;
                            if let Some(r_idx) = ratio_slots[m_idx] {
                                vals[n_maps + r_idx] = w_sl_cell * inv_w_sum_area;
                            }
                        }
                    }
                    ProjectionMapKind::ComptonY => {
                        vals[m_idx] = y_integrand_kpc2 * inv_w_sum_area;
                    }
                    ProjectionMapKind::Ksz => {
                        if ne_valid && v_los_valid {
                            vals[m_idx] = ksz_prefactor * ne * v_los * vol_cm_scaled;
                        }
                    }
                    ProjectionMapKind::FrbDm => {
                        if ne_valid {
                            vals[m_idx] = ne * inv_1pz * vol_pc_scaled;
                        }
                    }
                    ProjectionMapKind::FaradayRm => {
                        if ne_valid && b_par_valid {
                            vals[m_idx] = RM_PREFACTOR * ne * b_par * inv_1pz2 * vol_pc_scaled;
                        }
                    }
                    ProjectionMapKind::HiColumn => {
                        if nh_valid {
                            let n_hi = if let Some(x) = snapshot.snapshot_x_hi(i) {
                                nh * x
                            } else if temp_valid && z_met_valid {
                                let n = if let Some(lut) = cloudy_lut.as_ref() {
                                    lut.ion_number_density(
                                        IonId::HI,
                                        nh.max(1e-12),
                                        temp_k.max(10.0),
                                        z_met.max(1e-6),
                                    )
                                } else {
                                    crate::ionization::ion_number_density(
                                        IonId::HI,
                                        nh.max(1e-12),
                                        temp_k.max(10.0),
                                        z_met.max(1e-6),
                                        z,
                                    )
                                };
                                if n.is_finite() { n.max(0.0) } else { 0.0 }
                            } else {
                                0.0
                            };
                            if n_hi.is_finite() {
                                vals[m_idx] = n_hi * vol_cm_scaled;
                            }
                        }
                    }
                    ProjectionMapKind::IonColumn(ion) => {
                        let n_ion = crate::volume::evaluate_cell_linear_snapshot_with_lut(
                            VolumeField::Ion(ion),
                            snapshot,
                            i,
                            z,
                            cloudy_lut.as_ref(),
                        );
                        if n_ion.is_finite() {
                            vals[m_idx] = n_ion * vol_cm_scaled;
                        }
                    }
                    ProjectionMapKind::HiMoment1 => {
                        if nh_valid && v_los_valid {
                            let n_hi = if let Some(x) = snapshot.snapshot_x_hi(i) {
                                nh * x
                            } else if temp_valid && z_met_valid {
                                let n = if let Some(lut) = cloudy_lut.as_ref() {
                                    lut.ion_number_density(
                                        IonId::HI,
                                        nh.max(1e-12),
                                        temp_k.max(10.0),
                                        z_met.max(1e-6),
                                    )
                                } else {
                                    crate::ionization::ion_number_density(
                                        IonId::HI,
                                        nh.max(1e-12),
                                        temp_k.max(10.0),
                                        z_met.max(1e-6),
                                        z,
                                    )
                                };
                                if n.is_finite() { n.max(0.0) } else { 0.0 }
                            } else {
                                0.0
                            };
                            if n_hi.is_finite() && n_hi > 0.0 {
                                let w_hi = n_hi * vol_cm_scaled;
                                vals[m_idx] = w_hi * v_los;
                                if let Some(r_idx) = ratio_slots[m_idx] {
                                    vals[n_maps + r_idx] = w_hi;
                                }
                            }
                        }
                    }
                }
            }

            if uses_cloudy_lut && !a.stencil.is_empty() {
                a.lut_acc
                    .push(vol_kpc3.cbrt(), z, nh_raw, temp_raw, z_met_raw);
            }

            let vals_slice = &vals[..n_slots];
            for &(p_idx, w) in &a.stencil {
                let dst = &mut a.grids[p_idx * n_slots..(p_idx + 1) * n_slots];
                for (d, &v) in dst.iter_mut().zip(vals_slice) {
                    *d += v * w;
                }
            }

            a
        })
        .reduce_with(|mut a, b| {
            for (x, &y) in a.grids.iter_mut().zip(&b.grids) {
                *x += y;
            }
            a.lx_soft += b.lx_soft;
            a.lx_hard += b.lx_hard;
            a.y500_3d += b.y500_3d;
            a.tsl_num_global += b.tsl_num_global;
            a.tsl_den_global += b.tsl_den_global;
            if uses_cloudy_lut {
                a.lut_acc.merge(b.lut_acc);
            }
            a
        })
        .unwrap_or_else(make_acc);

    let mut out_maps = Vec::with_capacity(n_maps);
    let mut finite_buf = Vec::with_capacity(n_pix);
    for (m_idx, &kind) in maps_req.iter().enumerate() {
        let mut values = Vec::with_capacity(n_pix);
        let mut vmin = f64::INFINITY;
        let mut vmax = f64::NEG_INFINITY;
        if let Some(r_idx) = ratio_slots[m_idx] {
            let den_slot = n_maps + r_idx;
            for p in 0..n_pix {
                let base = p * n_slots;
                let d = acc.grids[base + den_slot];
                let v = if d > 1e-35 {
                    (acc.grids[base + m_idx] / d) as f32
                } else {
                    0.0_f32
                };
                values.push(v);
                let vf = v as f64;
                if vf.is_finite() {
                    if vf < vmin {
                        vmin = vf;
                    }
                    if vf > vmax {
                        vmax = vf;
                    }
                }
            }
        } else {
            for p in 0..n_pix {
                let v = acc.grids[p * n_slots + m_idx] as f32;
                values.push(v);
                let vf = v as f64;
                if vf.is_finite() {
                    if vf < vmin {
                        vmin = vf;
                    }
                    if vf > vmax {
                        vmax = vf;
                    }
                }
            }
        }

        if !vmin.is_finite() || !vmax.is_finite() {
            vmin = 0.0;
            vmax = 0.0;
        }
        let (p5, p99) = scale_invariant_percentiles_into(&values, 5.0, 99.0, &mut finite_buf);

        out_maps.push(ProjectedMap {
            kind: kind.id(),
            label: kind.label(),
            unit: kind.fits_bunit().to_string(),
            diverging: kind.is_diverging(),
            width: size,
            height: size,
            min: vmin,
            max: vmax,
            p5,
            p99,
            values,
        });
    }

    let t_sl_global_kev = if acc.tsl_den_global > 0.0 {
        acc.tsl_num_global / acc.tsl_den_global
    } else {
        0.0
    };

    ProjectionBundleResult {
        snapshot_name: snapshot.meta.name.clone(),
        num_cells: snapshot.len(),
        size,
        view: cfg.camera.view_label.to_string(),
        deposition: grid.as_ref().map_or(deposition.name(), |g| g.name()).to_string(),
        half_extent_kpc: half_ext,
        pixel_scale_kpc: pix_kpc,
        redshift: z,
        rvir_kpc: snapshot.meta.rvir_kpc,
        r500_kpc,
        has_bfield,
        lx_soft_erg_s: acc.lx_soft,
        lx_hard_erg_s: acc.lx_hard,
        y500_kpc2: acc.y500_3d,
        t_sl_global_kev,
        maps: out_maps,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        lut_out_of_range: uses_cloudy_lut
            .then(|| acc.lut_acc.finish(acc.lut_acc.is_z_outside(z))),
    }
}

/// Export a single projected 2D map from a [`ProjectionBundleResult`] into a standards-compliant
/// 2D FITS file with full WCS headers (`CTYPE1/2`, `CRPIX1/2`, `CRVAL1/2`, `CDELT1/2`, `CUNIT1/2`).
pub fn export_projected_map_fits(bundle: &ProjectionBundleResult, map: &ProjectedMap) -> Vec<u8> {
    let meta = ImageFitsMeta {
        object: bundle.snapshot_name.clone(),
        bunit: map.unit.clone(),
        ctype1: "OFFSET-X".to_string(),
        ctype2: "OFFSET-Y".to_string(),
        cunit1: "kpc".to_string(),
        cunit2: "kpc".to_string(),
        crpix1: (map.width as f64 + 1.0) * 0.5,
        crpix2: (map.height as f64 + 1.0) * 0.5,
        crval1: 0.0,
        crval2: 0.0,
        cdelt1: bundle.pixel_scale_kpc,
        cdelt2: bundle.pixel_scale_kpc,
        redshift: bundle.redshift,
        map_kind: map.kind.clone(),
        view: bundle.view.clone(),
        deposition: (bundle.deposition != "fast").then(|| bundle.deposition.clone()),
    };
    write_image_fits_2d(&map.values, map.width, map.height, &meta)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::raycast::{RaySpec, SpatialIndex};
    use crate::snapshot::{SimFormat, SnapshotMeta};
    use crate::xray::{MSUN_G, M_P_G, X_HYDROGEN};

    /// Build a uniform 3D gas slab spanning [-half_xy, +half_xy]^2 x [-half_z, +half_z]
    /// with exact physical cell masses `M_i = rho * V_cell`.
    #[allow(clippy::too_many_arguments)]
    fn build_uniform_slab_snapshot(
        nx: usize,
        ny: usize,
        nz: usize,
        half_xy: f64,
        half_z: f64,
        nh: f64,
        ne: f64,
        temp_k: f64,
        bz_ug: f64,
        vz_kms: f64,
    ) -> GasSnapshot {
        let dx = (2.0 * half_xy) / (nx as f64);
        let dy = (2.0 * half_xy) / (ny as f64);
        let dz = (2.0 * half_z) / (nz as f64);
        let vol_kpc3 = dx * dy * dz;
        let rho_cgs = nh * M_P_G / X_HYDROGEN;
        let mass_msun = (rho_cgs * vol_kpc3 * KPC3_TO_CM3) / MSUN_G;
        // Kernel support h = 2 r_cell with r_cell = (3 V / 4 pi)^(1/3), the repo-wide convention.
        let hsml = (2.0 * (3.0 * vol_kpc3 / (4.0 * std::f64::consts::PI)).cbrt()) as f32;

        let n = nx * ny * nz;
        let mut x = Vec::with_capacity(n);
        let mut y = Vec::with_capacity(n);
        let mut z = Vec::with_capacity(n);
        for kz in 0..nz {
            let cz = -half_z + (kz as f64 + 0.5) * dz;
            for ky in 0..ny {
                let cy = -half_xy + (ky as f64 + 0.5) * dy;
                for kx in 0..nx {
                    let cx = -half_xy + (kx as f64 + 0.5) * dx;
                    x.push(cx as f32);
                    y.push(cy as f32);
                    z.push(cz as f32);
                }
            }
        }

        GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "uniform-slab-test".to_string(),
                format: SimFormat::NumpyNpz,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 2.0 * half_xy,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: half_xy,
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
            z_kpc: z,
            vx_kms: vec![0.0; n],
            vy_kms: vec![0.0; n],
            vz_kms: vec![vz_kms as f32; n],
            nh_cm3: vec![nh as f32; n],
            temp_k: vec![temp_k as f32; n],
            metallicity_zsun: vec![0.5; n],
            hsml_kpc: vec![hsml; n],
            mass_msun: vec![mass_msun as f32; n],
            x_hi: vec![1e-4; n],
            bx_ug: vec![0.0; n],
            by_ug: vec![0.0; n],
            bz_ug: vec![bz_ug as f32; n],
            ne_cm3: vec![ne as f32; n],
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        }
    }

    #[test]
    fn test_projection_maps_ignore_bridge_meta_center() {
        // HDF5 bridge (CGS1) snapshots: cells centred on [0, 0, 0], meta.center_kpc in box coords.
        let mut snap =
            build_uniform_slab_snapshot(12, 12, 6, 100.0, 50.0, 1e-3, 1.16e-3, 3.5e7, 4.2, 150.0);
        let cfg = ProjectionConfig {
            maps: vec![ProjectionMapKind::FrbDm],
            size: 32,
            half_extent_kpc: 100.0,
            camera: ProjectionCamera::from_view_name(&snap, "xy"),
            ionization_model: IonizationModel::Cloudy17Fg11,
        };
        let local = project_multi_messenger_maps(&snap, &cfg);
        snap.meta.center_kpc = [31395.65, 39069.73, 35321.87];
        let bridged = project_multi_messenger_maps(&snap, &cfg);
        assert!(local.maps[0].values.iter().any(|v| *v > 0.0));
        assert_eq!(local.maps[0].values, bridged.maps[0].values);
    }

    #[test]
    fn test_2d_projections_match_closed_form_and_salsa_sightline() {
        let half_xy = 100.0;
        let half_z = 50.0; // Total slab thickness L_z = 100 kpc
        let length_kpc = 2.0 * half_z;
        let nh = 1.0e-3;
        let ne = 1.16e-3;
        let temp_k = 3.5e7; // ~3.02 keV
        let bz_ug = 4.2;
        let vz_kms = 150.0;

        // Near-cubic cells (8.3 x 8.3 x 10 kpc) on 3.1 kpc pixels: with the bare `hsml = 2 r_cell`
        // support the 2D DM came out ~6% low (cell-scale ripple); the 3 r_cell floor keeps it < 2%.
        let snap = build_uniform_slab_snapshot(
            24, 24, 10, half_xy, half_z, nh, ne, temp_k, bz_ug, vz_kms,
        );

        let size = 64usize;
        let cfg = ProjectionConfig {
            maps: vec![
                ProjectionMapKind::FrbDm,
                ProjectionMapKind::FaradayRm,
                ProjectionMapKind::ComptonY,
                ProjectionMapKind::Ksz,
                ProjectionMapKind::Tsl,
                ProjectionMapKind::XraySoftSb,
                ProjectionMapKind::HiColumn,
                ProjectionMapKind::HiMoment1,
                ProjectionMapKind::XrayHardSb,
            ],
            size,
            half_extent_kpc: half_xy,
            camera: ProjectionCamera::from_view_name(&snap, "xy"),
            ionization_model: IonizationModel::Cloudy17Fg11,
        };

        let bundle = project_multi_messenger_maps(&snap, &cfg);
        assert_eq!(bundle.maps.len(), 9);

        // Closed-form analytical integrals along z through thickness L_z = 100 kpc
        let expected_dm = ne * (length_kpc * KPC_TO_PC);
        let expected_rm = RM_PREFACTOR * ne * bz_ug * (length_kpc * KPC_TO_PC);
        let expected_y = (SIGMA_T_CM2 / ME_C2_ERG) * K_B_ERG_K * ne * temp_k * (length_kpc * KPC_TO_CM);
        let expected_ksz =
            -(SIGMA_T_CM2 / C_CMS) * 1.0e5 * T_CMB_K * 1.0e6 * ne * vz_kms * (length_kpc * KPC_TO_CM);
        let expected_tsl = temp_k * K_B_KEV_K;
        let sb_prefactor = 1.0 / (4.0 * std::f64::consts::PI * ARCMIN2_PER_SR);
        let expected_xray_soft =
            ne * nh * xray_cooling_soft_cgs(temp_k, 0.5) * (length_kpc * KPC_TO_CM) * sb_prefactor;
        let expected_xray_hard =
            ne * nh * xray_cooling_hard_cgs(temp_k, 0.5) * (length_kpc * KPC_TO_CM) * sb_prefactor;
        let expected_nhi = nh * 1e-4 * (length_kpc * KPC_TO_CM);

        // Compare central pixel of each 2D map against BOTH closed-form AND exact 3D SALSA sightline!
        let mid = size / 2;
        let p_center = mid * size + mid;
        let dm_pix = bundle.maps[0].values[p_center] as f64;
        let rm_pix = bundle.maps[1].values[p_center] as f64;
        let y_pix = bundle.maps[2].values[p_center] as f64;
        let ksz_pix = bundle.maps[3].values[p_center] as f64;
        let tsl_pix = bundle.maps[4].values[p_center] as f64;
        let xray_soft_pix = bundle.maps[5].values[p_center] as f64;
        let nhi_pix = bundle.maps[6].values[p_center] as f64;
        let hi_v1_pix = bundle.maps[7].values[p_center] as f64;
        let xray_hard_pix = bundle.maps[8].values[p_center] as f64;

        let index = SpatialIndex::build(&snap);
        let ray = index.cast_ray(
            &snap,
            &RaySpec {
                origin_kpc: [0.0, 0.0, -half_z],
                direction: [0.0, 0.0, 1.0],
                length_kpc,
                step_kpc: None,
                num_samples: None,
                redshift: Some(0.0),
                hubble_flow: false,
            },
        );

        assert!(
            ((dm_pix - expected_dm) / expected_dm).abs() < 0.02,
            "DM mismatch: 2D={dm_pix}, analytic={expected_dm}"
        );
        assert!(
            ((dm_pix - ray.multi_messenger.dm_pc_cm3) / ray.multi_messenger.dm_pc_cm3).abs() < 0.02,
            "DM 2D vs SALSA mismatch: 2D={dm_pix}, SALSA={}",
            ray.multi_messenger.dm_pc_cm3
        );
        assert!(
            ((rm_pix - expected_rm) / expected_rm).abs() < 0.02,
            "RM mismatch: 2D={rm_pix}, analytic={expected_rm}"
        );
        assert!(
            ((rm_pix - ray.multi_messenger.rm_rad_m2) / ray.multi_messenger.rm_rad_m2).abs() < 0.02,
            "RM 2D vs SALSA mismatch: 2D={rm_pix}, SALSA={}",
            ray.multi_messenger.rm_rad_m2
        );
        assert!(
            ((y_pix - expected_y) / expected_y).abs() < 0.02,
            "Compton-y mismatch: 2D={y_pix}, analytic={expected_y}"
        );
        assert!(
            ((y_pix - ray.multi_messenger.compton_y) / ray.multi_messenger.compton_y).abs() < 0.02,
            "Compton-y 2D vs SALSA mismatch: 2D={y_pix}, SALSA={}",
            ray.multi_messenger.compton_y
        );
        assert!(
            ((ksz_pix - expected_ksz) / expected_ksz).abs() < 0.02,
            "kSZ mismatch: 2D={ksz_pix}, analytic={expected_ksz}"
        );
        assert!(
            ((tsl_pix - expected_tsl) / expected_tsl).abs() < 1e-4,
            "T_sl mismatch: 2D={tsl_pix}, analytic={expected_tsl}"
        );
        assert!(
            ((xray_soft_pix - expected_xray_soft) / expected_xray_soft).abs() < 0.02,
            "XraySoftSb mismatch: 2D={xray_soft_pix}, analytic={expected_xray_soft}"
        );
        assert!(
            ((xray_hard_pix - expected_xray_hard) / expected_xray_hard).abs() < 0.02,
            "XrayHardSb mismatch: 2D={xray_hard_pix}, analytic={expected_xray_hard}"
        );
        assert!(
            ((nhi_pix - expected_nhi) / expected_nhi).abs() < 0.02,
            "N_HI mismatch: 2D={nhi_pix}, analytic={expected_nhi}"
        );
        assert!(
            (hi_v1_pix - vz_kms).abs() < 1e-3,
            "HI moment-1 mismatch: 2D={hi_v1_pix}, analytic={vz_kms}"
        );
    }

    #[test]
    fn ion_column_map_matches_closed_form_slab_integral() {
        assert_eq!(
            ProjectionMapKind::from_name("n_ovi"),
            Some(ProjectionMapKind::IonColumn(IonId::OVI))
        );
        assert_eq!(
            ProjectionMapKind::from_name("ion_column_MgII"),
            Some(ProjectionMapKind::IonColumn(IonId::MgII))
        );
        assert_eq!(ProjectionMapKind::IonColumn(IonId::OVI).id(), "n_ovi");
        assert_eq!(
            ProjectionMapKind::from_name("n_hi"),
            Some(ProjectionMapKind::HiColumn)
        );
        assert_eq!(ProjectionMapKind::from_name("n_xx"), None);
        for ion in [IonId::HI, IonId::OVI, IonId::MgII] {
            let k = ProjectionMapKind::IonColumn(ion);
            assert_eq!(ProjectionMapKind::from_name(&k.id()), Some(k), "{ion:?} id round-trip");
        }

        // Warm-hot slab (T = 3e5 K) where O VI is abundant: N = n_OVI * L_z.
        let (half_xy, half_z, nh, temp_k) = (100.0, 50.0, 1.0e-4, 3.0e5);
        let snap =
            build_uniform_slab_snapshot(24, 24, 10, half_xy, half_z, nh, 1.2e-4, temp_k, 0.0, 0.0);
        let cfg = ProjectionConfig {
            maps: vec![
                ProjectionMapKind::IonColumn(IonId::OVI),
                ProjectionMapKind::IonColumn(IonId::CIV),
            ],
            size: 64,
            half_extent_kpc: half_xy,
            camera: ProjectionCamera::from_view_name(&snap, "xy"),
            ionization_model: IonizationModel::default(),
        };
        let bundle = project_multi_messenger_maps(&snap, &cfg);
        let p_center = 32 * 64 + 32;
        for (map, ion) in bundle.maps.iter().zip([IonId::OVI, IonId::CIV]) {
            let n_ion = crate::ionization::ion_number_density(ion, nh, temp_k, 0.5, 0.0);
            let expected = n_ion * 2.0 * half_z * KPC_TO_CM;
            let got = map.values[p_center] as f64;
            assert!(
                expected > 1.0e10,
                "{ion:?} column {expected} too small to test"
            );
            assert!(
                ((got - expected) / expected).abs() < 0.02,
                "{ion:?}: 2D={got}, analytic={expected}"
            );
            assert_eq!(map.unit, "cm^-2");
        }

        // Duplicate kinds are projected once.
        let dup = ProjectionConfig {
            maps: vec![ProjectionMapKind::IonColumn(IonId::OVI); 3],
            ..cfg
        };
        assert_eq!(project_multi_messenger_maps(&snap, &dup).maps.len(), 1);
    }

    #[test]
    fn gas_los_extent_ignores_parent_box_size() {
        // A cutout whose header reports a 35 Mpc parent box: the path is the slab depth, 2 * 50 kpc.
        let mut snap =
            build_uniform_slab_snapshot(24, 24, 10, 100.0, 50.0, 1.0e-4, 1.2e-4, 3.0e5, 0.0, 0.0);
        snap.meta.box_size_kpc = 35_000.0;
        let depth = gas_los_extent_kpc(&snap, [0.0, 0.0, 1.0]);
        assert!((depth / 100.0 - 1.0).abs() < 0.05, "z depth {depth}");
        let width = gas_los_extent_kpc(&snap, [1.0, 0.0, 0.0]);
        assert!((width / 200.0 - 1.0).abs() < 0.05, "x depth {width}");
    }

    #[test]
    fn test_kernel_support_matches_hsml_and_fallback_volume_convention() {
        // One cell with explicit kernel support h = 20 kpc on 3.125 kpc pixels: no deposit beyond h.
        let mut snap = build_uniform_slab_snapshot(1, 1, 1, 100.0, 100.0, 1e-3, 1e-3, 1e6, 0.0, 0.0);
        let h = 20.0_f64;
        snap.hsml_kpc = vec![h as f32];
        // Cell volume with r_cell = 5 kpc, so the 3 r_cell floor (15 kpc) stays inside h.
        let v_cell = crate::xray::cell_volume_kpc3(&snap, 0);
        snap.mass_msun[0] *= ((4.0 / 3.0) * std::f64::consts::PI * 125.0 / v_cell) as f32;
        let size = 64usize;
        let cfg = ProjectionConfig {
            maps: vec![ProjectionMapKind::FrbDm],
            size,
            half_extent_kpc: 100.0,
            camera: ProjectionCamera::from_view_name(&snap, "xy"),
            ionization_model: IonizationModel::Cloudy17Fg11,
        };
        let bundle = project_multi_messenger_maps(&snap, &cfg);
        let pix = 200.0 / size as f64;
        let mut r_max_seen = 0.0_f64;
        for iy in 0..size {
            for ix in 0..size {
                if bundle.maps[0].values[iy * size + ix] > 0.0 {
                    let u = -100.0 + (ix as f64 + 0.5) * pix;
                    let v = -100.0 + (iy as f64 + 0.5) * pix;
                    r_max_seen = r_max_seen.max((u * u + v * v).sqrt());
                }
            }
        }
        assert!(
            r_max_seen <= h + pix && r_max_seen > 0.5 * h,
            "2D footprint radius {r_max_seen:.2} kpc should match the voxelizer kernel support h = {h} kpc"
        );

        // Fallback volume uses r_cell = h / 2, the convention of volume.rs and the HDF5 bridge.
        snap.mass_msun = vec![0.0];
        let expected = (4.0 / 3.0) * std::f64::consts::PI * (0.5 * h).powi(3);
        let got = crate::xray::cell_volume_kpc3(&snap, 0);
        assert!((got / expected - 1.0).abs() < 1e-6, "fallback volume {got} vs {expected}");
    }

    #[test]
    fn test_hi_column_falls_back_to_cloudy_without_neutral_fraction() {
        // Cool, dense gas from a snapshot without NeutralHydrogenAbundance (x_HI stored as 0)
        // or ElectronAbundance: N_HI must use the CLOUDY H I fraction, as the 3D HI volume does.
        let (half_xy, half_z, nh, temp_k) = (100.0, 50.0, 1.0e-2, 1.0e4);
        let mut snap = build_uniform_slab_snapshot(24, 24, 10, half_xy, half_z, nh, 0.0, temp_k, 0.0, 0.0);
        let n = snap.len();
        snap.x_hi = vec![0.0; n];
        snap.ne_cm3 = Vec::new();

        let f_hi = crate::snapshot::neutral_hydrogen_fraction(0.0, nh, temp_k, 0.5, 0.0);
        assert!(f_hi > 1e-3 && f_hi <= 1.0, "CLOUDY f_HI = {f_hi}");
        assert!((snap.neutral_fraction(0) / f_hi - 1.0).abs() < 1e-5);
        // n_e no longer treats the gas as fully ionized.
        let ne = snap.electron_density(0);
        assert!(
            (ne / (nh * (1.0 - f_hi).max(1e-4) * crate::profiles::NE_OVER_NH_IONIZED) - 1.0).abs()
                < 1e-5
        );

        let size = 64usize;
        let cfg = ProjectionConfig {
            maps: vec![ProjectionMapKind::HiColumn],
            size,
            half_extent_kpc: half_xy,
            camera: ProjectionCamera::from_view_name(&snap, "xy"),
            ionization_model: IonizationModel::default(),
        };
        let bundle = project_multi_messenger_maps(&snap, &cfg);
        let mid = size / 2;
        let nhi_pix = bundle.maps[0].values[mid * size + mid] as f64;
        let expected = nh * f_hi * (2.0 * half_z * KPC_TO_CM);
        assert!(
            (nhi_pix / expected - 1.0).abs() < 0.03,
            "N_HI {nhi_pix:.4e} vs CLOUDY-fallback closed form {expected:.4e}"
        );
        let n_hi_3d = crate::volume::evaluate_cell_linear_snapshot(
            crate::volume::VolumeField::Ion(crate::ionization::IonId::HI),
            &snap,
            0,
            0.0,
        );
        assert!((n_hi_3d / (nh * f_hi) - 1.0).abs() < 1e-5, "3D n_HI {n_hi_3d} vs 2D {}", nh * f_hi);

        // The FITS 2D export uses the same fallback (it read the raw zero before).
        use crate::fits_export::{project_snapshot_2d_fits_field, Fits2DField, FitsProjectionAxis};
        let fits = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Ion(crate::ionization::IonId::HI),
            FitsProjectionAxis::Z,
            size,
            size,
            half_xy,
            [0.0; 3],
            0.0,
        );
        let fits_mid = fits[mid * size + mid] as f64;
        assert!(
            (fits_mid / expected - 1.0).abs() < 0.03,
            "FITS N_HI {fits_mid:.4e} vs CLOUDY-fallback closed form {expected:.4e}"
        );

        // Entropy K uses the same n_e in the 3D volume and the FITS map (not a separate x_e(T)).
        let k_expected = 8.617333262e-8 * temp_k / ne.powf(2.0 / 3.0);
        let k_3d = crate::volume::evaluate_cell_linear_snapshot(crate::volume::VolumeField::K, &snap, 0, 0.0);
        assert!((k_3d / k_expected - 1.0).abs() < 1e-6, "3D K {k_3d} vs {k_expected}");
        let k_fits = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Derived(crate::volume::VolumeField::K),
            FitsProjectionAxis::Z,
            size,
            size,
            half_xy,
            [0.0; 3],
            0.0,
        );
        let k_fits_mid = k_fits[mid * size + mid] as f64;
        assert!(
            (k_fits_mid - k_expected.log10()).abs() < 1e-4,
            "FITS log10 K {k_fits_mid} vs {}",
            k_expected.log10()
        );
    }

    #[test]
    fn camera_from_angles_is_orthonormal_and_applies_roll() {
        for (az, el, roll) in [
            (0.0, 0.0, 0.0),
            (0.0, 0.0, 35.0),
            (38.0, 26.0, 0.0),
            (45.0, 45.0, 22.5),
            (135.0, -45.0, 33.0),
            (0.0, 90.0, 15.0),
            (0.0, -90.0, -70.0),
            (f64::NAN, f64::INFINITY, f64::NEG_INFINITY),
        ] {
            let cam = ProjectionCamera::from_angles(az, el, roll);
            assert_eq!(cam.view_label, "orbit");
            assert!((vec_norm(cam.right) - 1.0).abs() < 1e-12);
            assert!((vec_norm(cam.up) - 1.0).abs() < 1e-12);
            assert!((vec_norm(cam.los) - 1.0).abs() < 1e-12);
            assert!(vec_dot(cam.right, cam.up).abs() < 1e-12);
            assert!(vec_dot(cam.right, cam.los).abs() < 1e-12);
            assert!(vec_dot(cam.up, cam.los).abs() < 1e-12);
            // Right-handed basis: (right x up) . los == +1.0
            let handedness = vec_dot(vec_cross(cam.right, cam.up), cam.los);
            assert!(
                handedness > 0.999_999,
                "expected right-handed basis for az={az}, el={el}, roll={roll}, got {handedness}"
            );
        }

        let base = ProjectionCamera::from_angles(30.0, 20.0, 0.0);
        let rolled = ProjectionCamera::from_angles(30.0, 20.0, 90.0);
        // LOS stays invariant under roll; right rotates into base.up
        assert!(vec_dot(base.los, rolled.los) > 1.0 - 1e-12);
        assert!(vec_dot(rolled.right, base.up) > 1.0 - 1e-12);
        assert!(vec_dot(rolled.up, base.right) < -1.0 + 1e-12);
    }

    #[test]
    fn flat_single_pass_projections_match_two_pass_reference_to_1e12() {
        let snap = GasSnapshot::generate_synthetic_cgm(2_048, 7777);
        let size = 48usize;
        let n_pix = size * size;
        let half_ext = 200.0_f64;
        let cam = ProjectionCamera::from_angles(33.0, 19.0, 12.0);
        let maps = vec![
            ProjectionMapKind::XraySoftSb,
            ProjectionMapKind::XrayHardSb,
            ProjectionMapKind::Tsl,
            ProjectionMapKind::ComptonY,
            ProjectionMapKind::Ksz,
            ProjectionMapKind::FrbDm,
            ProjectionMapKind::FaradayRm,
            ProjectionMapKind::HiColumn,
            ProjectionMapKind::HiMoment1,
            ProjectionMapKind::IonColumn(IonId::OVI),
            ProjectionMapKind::IonColumn(IonId::MgII),
        ];

        let cfg = ProjectionConfig {
            maps: maps.clone(),
            size,
            half_extent_kpc: half_ext,
            camera: cam,
            ionization_model: IonizationModel::default(),
        };
        let bundle = project_multi_messenger_maps(&snap, &cfg);
        assert_eq!(bundle.maps.len(), maps.len());

        // Independent two-pass Vec<Vec<f64>> scalar reference implementation
        let pix_kpc = (2.0 * half_ext) / (size as f64);
        let inv_pix_kpc = 1.0 / pix_kpc;
        let inv_pix_area = 1.0 / (pix_kpc * pix_kpc);
        let center = snap.effective_center_kpc();
        let z = snap.meta.redshift.max(0.0);
        let inv_1pz = 1.0 / (1.0 + z);
        let inv_1pz2 = inv_1pz * inv_1pz;
        let sb_prefactor =
            1.0 / (4.0 * std::f64::consts::PI * (1.0 + z).powi(4) * ARCMIN2_PER_SR);
        let tsz_prefactor = (SIGMA_T_CM2 / ME_C2_ERG) * K_B_ERG_K;
        let ksz_prefactor = -(SIGMA_T_CM2 / C_CMS) * 1.0e5 * T_CMB_K * 1.0e6;
        let has_bfield = snap.has_bfield();
        let r500_sq = (0.65 * snap.meta.rvir_kpc).max(1e-3).powi(2);

        let ratio_slots: Vec<Option<usize>> = {
            let mut idx = 0usize;
            maps.iter()
                .map(|m| {
                    if m.is_ratio() {
                        let cur = idx;
                        idx += 1;
                        Some(cur)
                    } else {
                        None
                    }
                })
                .collect()
        };
        let n_ratios = ratio_slots.iter().filter(|s| s.is_some()).count();
        let mut ref_num = vec![vec![0.0_f64; n_pix]; maps.len()];
        let mut ref_den = vec![vec![0.0_f64; n_pix]; n_ratios];
        let (mut ref_lx_soft, mut ref_lx_hard, mut ref_y500) = (0.0_f64, 0.0_f64, 0.0_f64);
        let (mut ref_tsl_num, mut ref_tsl_den) = (0.0_f64, 0.0_f64);

        for i in 0..snap.len() {
            let dx = snap.x_kpc[i] as f64 - center[0];
            let dy = snap.y_kpc[i] as f64 - center[1];
            let dz = snap.z_kpc[i] as f64 - center[2];
            let r2_3d = dx * dx + dy * dy + dz * dz;
            let nh = (snap.nh_cm3[i] as f64).max(0.0);
            let x_hi = snap.neutral_fraction(i);
            let ne = snap.electron_density_with_neutral_fraction(i, x_hi);
            let temp_k = (snap.temp_k[i] as f64).max(0.0);
            let z_met = (snap.metallicity_zsun[i] as f64).max(0.0);
            let vol_kpc3 = cell_volume_kpc3(&snap, i);
            let vol_cm3 = vol_kpc3 * KPC3_TO_CM3;

            let eps_soft = if temp_k >= XRAY_T_MIN_K {
                ne * nh * xray_cooling_soft_cgs(temp_k, z_met)
            } else {
                0.0
            };
            let eps_hard = if temp_k >= XRAY_T_MIN_K {
                ne * nh * xray_cooling_hard_cgs(temp_k, z_met)
            } else {
                0.0
            };
            ref_lx_soft += eps_soft * vol_cm3;
            ref_lx_hard += eps_hard * vol_cm3;
            let w_sl_cell = if temp_k >= TSL_T_MIN_K {
                let inv_sqrt_t = 1.0 / temp_k.sqrt();
                let w_sl = ne * nh * (inv_sqrt_t * inv_sqrt_t.sqrt()) * vol_kpc3;
                ref_tsl_num += w_sl * (temp_k * K_B_KEV_K);
                ref_tsl_den += w_sl;
                w_sl
            } else {
                0.0
            };
            let y_integrand_kpc2 = tsz_prefactor * ne * temp_k * (vol_kpc3 * KPC_TO_CM);
            if r2_3d <= r500_sq {
                ref_y500 += y_integrand_kpc2;
            }

            let u = dx * cam.right[0] + dy * cam.right[1] + dz * cam.right[2];
            let v = dx * cam.up[0] + dy * cam.up[1] + dz * cam.up[2];
            let h_kpc = (snap.hsml_kpc[i] as f64).max(0.5 * pix_kpc);
            let r_cell_kpc = (3.0 * vol_kpc3 / (4.0 * std::f64::consts::PI)).cbrt();
            let r_max_kpc = h_kpc
                .max(MIN_KERNEL_SUPPORT_RCELL * r_cell_kpc)
                .max(1.35 * pix_kpc)
                .min((MAX_KERNEL_RADIUS_PIX as f64) * pix_kpc);
            if u + r_max_kpc < -half_ext
                || u - r_max_kpc > half_ext
                || v + r_max_kpc < -half_ext
                || v - r_max_kpc > half_ext
            {
                continue;
            }

            let px_f = (u + half_ext) * inv_pix_kpc - 0.5;
            let py_f = (v + half_ext) * inv_pix_kpc - 0.5;
            let r_pix = (r_max_kpc * inv_pix_kpc).ceil() as i32;
            let cx = px_f.round() as i32;
            let cy = py_f.round() as i32;
            let inv_r = pix_kpc / r_max_kpc;
            let mut w_sum = 0.0_f64;
            for oy in -r_pix..=r_pix {
                let dy_p = (cy + oy) as f64 - py_f;
                for ox in -r_pix..=r_pix {
                    let dx_p = (cx + ox) as f64 - px_f;
                    let q = (dx_p * dx_p + dy_p * dy_p).sqrt() * inv_r;
                    w_sum += m4_kernel_weight(q);
                }
            }
            if w_sum <= 1e-18 {
                continue;
            }
            let inv_w_sum_area = inv_pix_area / w_sum;
            let v_los = (snap.vx_kms[i] as f64) * cam.los[0]
                + (snap.vy_kms[i] as f64) * cam.los[1]
                + (snap.vz_kms[i] as f64) * cam.los[2];
            let b_par = if has_bfield {
                let b = snap.b_field_ug(i);
                b[0] * cam.los[0] + b[1] * cam.los[1] + b[2] * cam.los[2]
            } else {
                0.0
            };

            let mut vals_num = [0.0_f64; MAX_PROJECTION_MAPS];
            let mut vals_den = [0.0_f64; MAX_PROJECTION_MAPS];
            for (m_idx, &kind) in maps.iter().enumerate() {
                match kind {
                    ProjectionMapKind::XraySoftSb => {
                        vals_num[m_idx] =
                            eps_soft * (vol_kpc3 * KPC_TO_CM) * sb_prefactor * inv_w_sum_area;
                    }
                    ProjectionMapKind::XrayHardSb => {
                        vals_num[m_idx] =
                            eps_hard * (vol_kpc3 * KPC_TO_CM) * sb_prefactor * inv_w_sum_area;
                    }
                    ProjectionMapKind::Tsl => {
                        if w_sl_cell > 0.0 {
                            vals_num[m_idx] = w_sl_cell * (temp_k * K_B_KEV_K) * inv_w_sum_area;
                            if let Some(r_idx) = ratio_slots[m_idx] {
                                vals_den[r_idx] = w_sl_cell * inv_w_sum_area;
                            }
                        }
                    }
                    ProjectionMapKind::ComptonY => {
                        vals_num[m_idx] = y_integrand_kpc2 * inv_w_sum_area;
                    }
                    ProjectionMapKind::Ksz => {
                        vals_num[m_idx] =
                            ksz_prefactor * ne * v_los * (vol_kpc3 * KPC_TO_CM) * inv_w_sum_area;
                    }
                    ProjectionMapKind::FrbDm => {
                        vals_num[m_idx] = ne * inv_1pz * (vol_kpc3 * KPC_TO_PC) * inv_w_sum_area;
                    }
                    ProjectionMapKind::FaradayRm => {
                        vals_num[m_idx] = RM_PREFACTOR
                            * ne
                            * b_par
                            * inv_1pz2
                            * (vol_kpc3 * KPC_TO_PC)
                            * inv_w_sum_area;
                    }
                    ProjectionMapKind::HiColumn => {
                        let n_hi = if let Some(x) = snap.snapshot_x_hi(i) {
                            nh * x
                        } else {
                            crate::ionization::ion_number_density(
                                IonId::HI,
                                nh.max(1e-12),
                                temp_k.max(10.0),
                                z_met.max(1e-6),
                                z,
                            )
                            .max(0.0)
                        };
                        vals_num[m_idx] = n_hi * (vol_kpc3 * KPC_TO_CM) * inv_w_sum_area;
                    }
                    ProjectionMapKind::IonColumn(ion) => {
                        let n_ion =
                            crate::volume::evaluate_cell_linear_snapshot(VolumeField::Ion(ion), &snap, i, z);
                        vals_num[m_idx] = n_ion * (vol_kpc3 * KPC_TO_CM) * inv_w_sum_area;
                    }
                    ProjectionMapKind::HiMoment1 => {
                        let n_hi = if let Some(x) = snap.snapshot_x_hi(i) {
                            nh * x
                        } else {
                            crate::ionization::ion_number_density(
                                IonId::HI,
                                nh.max(1e-12),
                                temp_k.max(10.0),
                                z_met.max(1e-6),
                                z,
                            )
                            .max(0.0)
                        };
                        let w_hi = n_hi * (vol_kpc3 * KPC_TO_CM) * inv_w_sum_area;
                        vals_num[m_idx] = w_hi * v_los;
                        if let Some(r_idx) = ratio_slots[m_idx] {
                            vals_den[r_idx] = w_hi;
                        }
                    }
                }
            }

            let last = size as i32 - 1;
            for iy in (cy - r_pix).max(0)..=(cy + r_pix).min(last) {
                let dy_p = (iy as f64) - py_f;
                for ix in (cx - r_pix).max(0)..=(cx + r_pix).min(last) {
                    let dx_p = (ix as f64) - px_f;
                    let w = m4_kernel_weight((dx_p * dx_p + dy_p * dy_p).sqrt() * inv_r);
                    if w <= 0.0 {
                        continue;
                    }
                    let p_idx = (iy as usize) * size + (ix as usize);
                    for m_idx in 0..maps.len() {
                        ref_num[m_idx][p_idx] += vals_num[m_idx] * w;
                    }
                    for r_idx in 0..n_ratios {
                        ref_den[r_idx][p_idx] += vals_den[r_idx] * w;
                    }
                }
            }
        }

        let ref_tsl_global = if ref_tsl_den > 0.0 {
            ref_tsl_num / ref_tsl_den
        } else {
            0.0
        };
        assert!(
            (bundle.lx_soft_erg_s - ref_lx_soft).abs() <= 1e-12 * ref_lx_soft.abs().max(1.0)
        );
        assert!(
            (bundle.lx_hard_erg_s - ref_lx_hard).abs() <= 1e-12 * ref_lx_hard.abs().max(1.0)
        );
        assert!((bundle.y500_kpc2 - ref_y500).abs() <= 1e-12 * ref_y500.abs().max(1.0));
        assert!(
            (bundle.t_sl_global_kev - ref_tsl_global).abs()
                <= 1e-12 * ref_tsl_global.abs().max(1.0)
        );

        for (m_idx, &kind) in maps.iter().enumerate() {
            let got = &bundle.maps[m_idx];
            for p in 0..n_pix {
                let exp_f64 = if let Some(r_idx) = ratio_slots[m_idx] {
                    let d = ref_den[r_idx][p];
                    if d > 1e-35 {
                        ref_num[m_idx][p] / d
                    } else {
                        0.0
                    }
                } else {
                    ref_num[m_idx][p]
                };
                let exp = exp_f64 as f32;
                let tol = 1e-12 * (exp as f64).abs().max(1e-30);
                assert!(
                    ((got.values[p] as f64) - (exp as f64)).abs() <= tol,
                    "map {:?} pixel {p}: {} vs {}",
                    kind,
                    got.values[p],
                    exp
                );
            }

            // Also confirm multi-map fused output matches single-map projection exactly.
            let single = project_multi_messenger_maps(
                &snap,
                &ProjectionConfig {
                    maps: vec![kind],
                    size,
                    half_extent_kpc: half_ext,
                    camera: cam,
                    ionization_model: IonizationModel::default(),
                },
            );
            assert_eq!(
                got.values, single.maps[0].values,
                "fused vs single-map mismatch for {kind:?}"
            );
        }
    }

    #[test]
    fn scale_invariant_percentiles_sanitizes_out_of_range_and_nan_bounds() {
        let vals = [1.0_f32, 2.0, 3.0, 4.0, 5.0];
        let (lo, hi) = scale_invariant_percentiles(&vals, 150.0, 95.0);
        assert_eq!((lo, hi), (5.0, 5.0));

        let (lo, hi) = scale_invariant_percentiles(&vals, f64::NAN, 80.0);
        assert!(lo.is_finite() && hi.is_finite() && lo <= hi);
        assert_eq!(lo, 1.0);

        let (lo, hi) = scale_invariant_percentiles(&vals, 25.0, f64::NAN);
        assert!(lo.is_finite() && hi.is_finite() && lo <= hi);
        assert_eq!(hi, 5.0);

        let (lo, hi) = scale_invariant_percentiles(&vals, f64::INFINITY, f64::NEG_INFINITY);
        assert!(lo.is_finite() && hi.is_finite() && lo <= hi);
    }

    #[test]
    fn project_multi_messenger_maps_ignores_non_finite_thermo_vel_and_bfield() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(64, 17);
        snap.bx_ug = vec![1.5; snap.len()];
        snap.by_ug = vec![-0.5; snap.len()];
        snap.bz_ug = vec![2.0; snap.len()];

        // Inject non-finite coordinates, thermo, velocities, and B-fields
        snap.x_kpc[0] = f32::NAN;
        snap.nh_cm3[1] = f32::INFINITY;
        snap.temp_k[2] = f32::INFINITY;
        snap.metallicity_zsun[3] = f32::NAN;
        snap.vx_kms[4] = f32::NAN;
        snap.vy_kms[5] = f32::INFINITY;
        snap.vz_kms[6] = f32::NEG_INFINITY;
        snap.bz_ug[7] = f32::NAN;
        snap.bx_ug[8] = f32::INFINITY;

        let cfg = ProjectionConfig {
            maps: vec![
                ProjectionMapKind::XraySoftSb,
                ProjectionMapKind::XrayHardSb,
                ProjectionMapKind::Tsl,
                ProjectionMapKind::ComptonY,
                ProjectionMapKind::Ksz,
                ProjectionMapKind::HiMoment1,
                ProjectionMapKind::FaradayRm,
            ],
            size: 32,
            half_extent_kpc: 200.0,
            camera: ProjectionCamera::from_angles(0.0, 0.0, 0.0),
            ionization_model: IonizationModel::Cloudy17Fg11,
        };
        let bundle = project_multi_messenger_maps(&snap, &cfg);
        assert!(bundle.lx_soft_erg_s.is_finite());
        assert!(bundle.lx_hard_erg_s.is_finite());
        assert!(bundle.y500_kpc2.is_finite());
        assert!(bundle.t_sl_global_kev.is_finite());
        for m in &bundle.maps {
            assert!(
                m.values.iter().all(|v| v.is_finite()),
                "non-finite pixel in map {:?}",
                m.kind
            );
        }
    }

    #[test]
    fn project_multi_messenger_maps_preserves_non_metallicity_maps_when_z_is_nan() {
        let mut base = GasSnapshot::generate_synthetic_cgm(32, 23);
        base.meta.format = SimFormat::Enzo;
        base.bx_ug = vec![2.0; base.len()];
        base.by_ug = vec![-1.0; base.len()];
        base.bz_ug = vec![1.5; base.len()];
        base.x_hi = vec![0.1; base.len()];
        base.ne_cm3 = base.nh_cm3.iter().map(|&nh| nh * 1.05).collect();

        let mut with_nan_z = base.clone();
        with_nan_z.metallicity_zsun.fill(f32::NAN);

        let cfg = ProjectionConfig {
            maps: vec![
                ProjectionMapKind::XraySoftSb,
                ProjectionMapKind::ComptonY,
                ProjectionMapKind::Ksz,
                ProjectionMapKind::FrbDm,
                ProjectionMapKind::FaradayRm,
                ProjectionMapKind::HiColumn,
            ],
            size: 16,
            half_extent_kpc: 200.0,
            camera: ProjectionCamera::from_angles(0.0, 0.0, 0.0),
            ionization_model: IonizationModel::Cloudy17Fg11,
        };
        let b_base = project_multi_messenger_maps(&base, &cfg);
        let b_nan_z = project_multi_messenger_maps(&with_nan_z, &cfg);

        // ComptonY, y500, kSZ, FRB DM, Faraday RM, and HI column do not depend on metallicity
        assert!(b_nan_z.y500_kpc2.is_finite());
        assert!((b_nan_z.y500_kpc2 - b_base.y500_kpc2).abs() <= 1e-12 * b_base.y500_kpc2.abs().max(1.0));
        for kind in [
            ProjectionMapKind::ComptonY,
            ProjectionMapKind::Ksz,
            ProjectionMapKind::FrbDm,
            ProjectionMapKind::FaradayRm,
            ProjectionMapKind::HiColumn,
        ] {
            let key = kind.id();
            let m0 = b_base.maps.iter().find(|m| m.kind == key).unwrap();
            let m1 = b_nan_z.maps.iter().find(|m| m.kind == key).unwrap();
            assert_eq!(m0.values, m1.values, "map {kind:?} should be preserved when only metallicity is NaN");
        }
        // X-ray soft SB skips NaN-metallicity cells cleanly (finite, zero)
        let xray_key = ProjectionMapKind::XraySoftSb.id();
        let xray_nan = b_nan_z
            .maps
            .iter()
            .find(|m| m.kind == xray_key)
            .unwrap();
        assert!(xray_nan.values.iter().all(|v| v.is_finite() && *v == 0.0));
    }

    #[test]
    fn scale_invariant_percentiles_handles_out_of_range_and_nan_bounds() {
        let vals = [1.0f32, 2.0, 3.0, 4.0, 5.0];
        for (lo, hi) in [
            (f64::NAN, 99.0),
            (1.0, f64::NAN),
            (f64::NAN, f64::NAN),
            (150.0, 50.0),
            (f64::INFINITY, f64::NEG_INFINITY),
        ] {
            let (z1, z2) = scale_invariant_percentiles(&vals, lo, hi);
            assert!(z1.is_finite() && z2.is_finite() && z1 <= z2);
        }
    }

    #[test]
    fn golden_parity_projections_camera_percentiles_and_maps_within_1e12() {
        // 1. Orbit camera sin_cos parity vs separate sin/cos reference.
        for (az_deg, el_deg, roll_deg) in [(37.5, -24.0, 15.0), (142.0, 61.5, -48.25)] {
            let cam = ProjectionCamera::from_angles(az_deg, el_deg, roll_deg);
            let az = az_deg.to_radians();
            let el = el_deg.clamp(-89.999, 89.999).to_radians();
            let ref_los = vec_normalize([-el.cos() * az.cos(), -el.sin(), -el.cos() * az.sin()], [0.0, 0.0, 1.0]);
            for k in 0..3 {
                assert!((cam.los[k] - ref_los[k]).abs() <= 1e-12);
            }
        }

        // 2. Multi-map projection parity: requesting a subset without v_los/b_par must produce
        // identical map values and global integrals as requesting the full multi-messenger suite.
        let snap = GasSnapshot::generate_synthetic_cgm(512, 77);
        let cam = ProjectionCamera::from_angles(28.0, 17.5, 12.0);
        let full_cfg = ProjectionConfig {
            maps: vec![
                ProjectionMapKind::XraySoftSb,
                ProjectionMapKind::XrayHardSb,
                ProjectionMapKind::Tsl,
                ProjectionMapKind::ComptonY,
                ProjectionMapKind::Ksz,
                ProjectionMapKind::FrbDm,
                ProjectionMapKind::FaradayRm,
                ProjectionMapKind::HiColumn,
                ProjectionMapKind::HiMoment1,
            ],
            size: 32,
            half_extent_kpc: 200.0,
            camera: cam,
            ionization_model: IonizationModel::Cloudy17Fg11,
        };
        let sub_cfg = ProjectionConfig {
            maps: vec![
                ProjectionMapKind::XraySoftSb,
                ProjectionMapKind::ComptonY,
                ProjectionMapKind::FrbDm,
                ProjectionMapKind::HiColumn,
            ],
            size: 32,
            half_extent_kpc: 200.0,
            camera: cam,
            ionization_model: IonizationModel::Cloudy17Fg11,
        };
        let full = project_multi_messenger_maps(&snap, &full_cfg);
        let sub = project_multi_messenger_maps(&snap, &sub_cfg);

        for (name, a, b) in [
            ("lx_soft", full.lx_soft_erg_s, sub.lx_soft_erg_s),
            ("lx_hard", full.lx_hard_erg_s, sub.lx_hard_erg_s),
            ("y500", full.y500_kpc2, sub.y500_kpc2),
            ("t_sl", full.t_sl_global_kev, sub.t_sl_global_kev),
        ] {
            let rel = (a - b).abs() / a.abs().max(1.0);
            assert!(rel <= 1e-12, "{name} rel err {rel}");
        }

        for m_sub in &sub.maps {
            let m_full = full.maps.iter().find(|m| m.kind == m_sub.kind).unwrap();
            assert_eq!(m_sub.values.len(), m_full.values.len());
            for (p, (&a, &b)) in m_sub.values.iter().zip(m_full.values.iter()).enumerate() {
                let rel = ((a as f64) - (b as f64)).abs() / (b as f64).abs().max(1.0);
                assert!(rel <= 1e-12, "{} pix[{p}] rel err {rel}", m_sub.kind);
            }
            let (ref_p5, ref_p99) = scale_invariant_percentiles(&m_sub.values, 5.0, 99.0);
            assert!((m_sub.p5 - ref_p5).abs() <= 1e-12 * ref_p5.abs().max(1.0));
            assert!((m_sub.p99 - ref_p99).abs() <= 1e-12 * ref_p99.abs().max(1.0));
        }
    }

    #[test]
    fn test_2d_map_sky_parity_east_lands_at_larger_ra() {
        // Issue #1524: Observer at -los (+los receding), North along +up.
        // On the sky, East x North points away from the observer (+los), so East = up x los.
        // A gas cell placed toward East must land at larger RA in the exported 2D FITS WCS
        // for every named view, orbit camera, and left-handed camera.
        let base = build_uniform_slab_snapshot(4, 4, 4, 20.0, 20.0, 1e-2, 1.16e-2, 1e6, 0.0, 0.0);
        let mut cameras: Vec<(&str, ProjectionCamera)> = ["face", "edge", "xy", "xz", "yz"]
            .into_iter()
            .map(|v| (v, ProjectionCamera::from_view_name(&base, v)))
            .collect();
        cameras.push(("orbit", ProjectionCamera::from_angles(35.0, 20.0, 15.0)));
        cameras.push((
            "left_handed",
            ProjectionCamera::from_basis([1.0, 0.0, 0.0], [0.0, -1.0, 0.0], [0.0, 0.0, 1.0], "lh"),
        ));

        for (label, cam) in cameras {
            let (u, l) = (cam.up, cam.los);
            // East = up x los (so East x North = (up x los) x up = +los for orthonormal up, los)
            let east = vec_cross(u, l);
            let p = [10.0 * east[0], 10.0 * east[1], 10.0 * east[2]];
            let q = [-p[0], -p[1], -p[2]];

            // Two cells symmetric about the origin so effective_center_kpc() stays at [0, 0, 0],
            // with the East cell 10^6x denser than its mirror.
            let mut snap = build_uniform_slab_snapshot(2, 1, 1, 20.0, 20.0, 1e-2, 1.16e-2, 1e6, 0.0, 0.0);
            snap.meta.redshift = 0.2;
            snap.x_kpc = vec![p[0] as f32, q[0] as f32];
            snap.y_kpc = vec![p[1] as f32, q[1] as f32];
            snap.z_kpc = vec![p[2] as f32, q[2] as f32];
            snap.nh_cm3 = vec![1e-1, 1e-7];
            snap.ne_cm3 = vec![1.16e-1, 1.16e-7];
            snap.mass_msun = vec![1e6, 1.0];
            snap.hsml_kpc = vec![2.0, 2.0];
            snap.meta.center_kpc = [0.0, 0.0, 0.0];

            let n = 32usize;
            let half = 20.0_f64;
            let cfg = ProjectionConfig {
                maps: vec![ProjectionMapKind::FrbDm],
                size: n,
                half_extent_kpc: half,
                camera: cam,
                ionization_model: IonizationModel::Cloudy17Fg11,
            };
            let bundle = project_multi_messenger_maps(&snap, &cfg);
            let map = &bundle.maps[0];
            assert_eq!(map.width, n);
            assert_eq!(map.height, n);
            let kpc_per_arcsec = crate::regions::wcs_kpc_per_arcsec(0.2);
            let pix_deg = bundle.pixel_scale_kpc / kpc_per_arcsec / 3600.0;
            let meta = crate::fits_export::FitsWcsMetadata::sky_tan_2d(
                "East-Parity",
                "DM",
                "pc cm^-3",
                n,
                n,
                180.0,
                0.0,
                pix_deg,
                0.2,
            )
            .with_east_is_right(cam.east_is_right());
            let bytes = crate::fits_export::write_fits_2d(&map.values, n, n, &meta).unwrap();
            let (hdr, pix) = crate::fits_export::read_fits_f32_pixels(&bytes).unwrap();

            let col_sum = |ix: usize| -> f64 { (0..n).map(|iy| pix[iy * n + ix] as f64).sum() };
            let left_sum: f64 = (0..n / 2).map(col_sum).sum();
            let right_sum: f64 = (n / 2..n).map(col_sum).sum();
            assert!(
                right_sum > 1e3 * left_sum || left_sum > 1e3 * right_sum,
                "{label}: left={left_sum} right={right_sum}"
            );
            let east_on_high_x = right_sum > left_sum;
            // RA increases with pixel x iff CDELT1 > 0, so the East cell lands at larger RA
            // iff east_on_high_x == (CDELT1 > 0).
            assert_eq!(
                east_on_high_x,
                hdr.cdelt[0] > 0.0,
                "{label}: east_on_high_x={east_on_high_x}, cdelt1={}",
                hdr.cdelt[0]
            );
            // Verify explicit expected parity for right-handed vs left-handed cameras.
            if label == "left_handed" {
                assert!(hdr.cdelt[0] < 0.0, "left-handed camera must have CDELT1 < 0");
            } else {
                assert!(hdr.cdelt[0] > 0.0, "{label}: right-handed camera must have CDELT1 > 0");
            }
        }
    }

    #[test]
    fn test_ion_column_hi_alone_matches_paired_with_ovi_under_c23() {
        let mut snap = build_uniform_slab_snapshot(
            8, 8, 4, 40.0, 20.0, 1.0e-3, 1.16e-3, 2.0e4, 0.0, 0.0,
        );
        // Zero out snapshot x_hi so H I comes from the selected CLOUDY table.
        snap.x_hi.fill(0.0);

        let cam = ProjectionCamera::from_view_name(&snap, "xy");
        let cfg_hi_only_c23 = ProjectionConfig {
            maps: vec![ProjectionMapKind::IonColumn(IonId::HI)],
            size: 32,
            half_extent_kpc: 40.0,
            camera: cam,
            ionization_model: IonizationModel::Cloudy23Fg20,
        };
        let cfg_hi_ovi_c23 = ProjectionConfig {
            maps: vec![
                ProjectionMapKind::IonColumn(IonId::HI),
                ProjectionMapKind::IonColumn(IonId::OVI),
            ],
            ..cfg_hi_only_c23.clone()
        };
        let cfg_hi_only_c17 = ProjectionConfig {
            ionization_model: IonizationModel::Cloudy17Fg11,
            ..cfg_hi_only_c23.clone()
        };

        let solo_c23 = project_multi_messenger_maps(&snap, &cfg_hi_only_c23);
        let paired_c23 = project_multi_messenger_maps(&snap, &cfg_hi_ovi_c23);
        let solo_c17 = project_multi_messenger_maps(&snap, &cfg_hi_only_c17);

        assert_eq!(
            solo_c23.maps[0].values, paired_c23.maps[0].values,
            "IonColumn(HI) alone must match IonColumn(HI) paired with IonColumn(OVI) under Cloudy23Fg20"
        );
        assert_ne!(
            solo_c23.maps[0].values, solo_c17.maps[0].values,
            "IonColumn(HI) alone must honor Cloudy23Fg20 rather than falling back to Cloudy17Fg11"
        );
    }

    #[test]
    fn test_periodic_seam_projections_y500_and_los_extent() {
        let box_l = 100.0_f64;
        let build_halo = |center: [f64; 3]| {
            let mut snap = build_uniform_slab_snapshot(
                6, 6, 6, 12.0, 12.0, 1.0e-3, 1.16e-3, 2.0e7, 2.0, 50.0,
            );
            snap.meta.periodic = true;
            snap.meta.box_size_kpc = box_l;
            snap.meta.rvir_kpc = 20.0;
            snap.meta.center_kpc = center;
            for i in 0..snap.len() {
                let x = (snap.x_kpc[i] as f64 + center[0]).rem_euclid(box_l);
                let y = (snap.y_kpc[i] as f64 + center[1]).rem_euclid(box_l);
                let z = (snap.z_kpc[i] as f64 + center[2]).rem_euclid(box_l);
                snap.x_kpc[i] = x as f32;
                snap.y_kpc[i] = y as f32;
                snap.z_kpc[i] = z as f32;
            }
            snap
        };

        let centered = build_halo([50.0, 50.0, 50.0]);
        let seam = build_halo([1.0, 50.0, 1.0]);

        let cam = ProjectionCamera::from_view_name(&centered, "xy");
        let cfg = ProjectionConfig {
            maps: vec![
                ProjectionMapKind::ComptonY,
                ProjectionMapKind::FrbDm,
                ProjectionMapKind::HiColumn,
            ],
            size: 32,
            half_extent_kpc: 20.0,
            camera: cam,
            ionization_model: IonizationModel::Cloudy17Fg11,
        };

        let b_center = project_multi_messenger_maps(&centered, &cfg);
        let b_seam = project_multi_messenger_maps(&seam, &cfg);

        assert!(
            (b_center.y500_kpc2 - b_seam.y500_kpc2).abs() / b_center.y500_kpc2.max(1e-30) < 1e-4,
            "y500 mismatch across periodic seam: center={} vs seam={}",
            b_center.y500_kpc2,
            b_seam.y500_kpc2
        );
        for (mc, ms) in b_center.maps.iter().zip(&b_seam.maps) {
            for (p, (&vc, &vs)) in mc.values.iter().zip(&ms.values).enumerate() {
                let tol = 1e-4 * vc.abs().max(vs.abs()).max(1e-30);
                assert!(
                    (vc - vs).abs() <= tol,
                    "map {:?} pixel {p} mismatch across seam: {vc} vs {vs}",
                    mc.kind
                );
            }
        }

        let ext_center = gas_los_extent_kpc(&centered, [0.0, 0.0, 1.0]);
        let ext_seam = gas_los_extent_kpc(&seam, [0.0, 0.0, 1.0]);
        assert!(
            (ext_center - ext_seam).abs() < 1e-3,
            "gas_los_extent_kpc mismatch across periodic seam: center={ext_center} vs seam={ext_seam}"
        );
        assert!(ext_seam < 0.5 * box_l, "seam extent should not inflate to box length L");
    }

    #[test]
    fn test_try_project_exact_budget_exceeded() {
        // Construct cells whose exact 2D pixel evaluations exceed the (test-forced) time budget:
        // 500 cells at size=512 with h_kpc >= 2 * half_extent => each cell touches 512*512 = 262_144 pixels => ~131M evals.
        let n = 500usize;
        let mut snap = build_uniform_slab_snapshot(10, 10, 5, 10.0, 10.0, 1e-3, 1.16e-3, 1e7, 0.0, 0.0);
        assert_eq!(snap.len(), n);
        snap.hsml_kpc.fill(50.0);

        let cfg = ProjectionConfig {
            maps: vec![ProjectionMapKind::FrbDm],
            size: 512,
            half_extent_kpc: 10.0,
            camera: ProjectionCamera::from_view_name(&snap, "xy"),
            ionization_model: IonizationModel::Cloudy17Fg11,
        };
        let err = crate::sph_deposit::with_exact_budget_s(1e-6, || {
            try_project_multi_messenger_maps_with(
                &snap,
                &cfg,
                crate::sph_deposit::Deposition::Exact(crate::sph_deposit::SphKernel::CubicSpline),
            )
        })
        .expect_err("exact projection exceeding budget must return Err");
        assert!(
            err.to_ascii_lowercase().contains("budget") || err.to_ascii_lowercase().contains("limit") || err.to_ascii_lowercase().contains("exceed"),
            "unexpected budget error message: {err}"
        );
    }

    #[test]
    fn test_projection_bundle_reports_lut_out_of_range_when_cloudy_used() {
        let mut snap = build_uniform_slab_snapshot(6, 6, 4, 20.0, 10.0, 1e-9, 1e-9, 1e5, 0.3, 0.0);
        snap.meta.redshift = 3.5;

        // Pure non-CLOUDY projection (FRB DM) must leave lut_out_of_range as None
        let dm_bundle = project_multi_messenger_maps(
            &snap,
            &ProjectionConfig {
                maps: vec![ProjectionMapKind::FrbDm],
                size: 32,
                half_extent_kpc: 25.0,
                camera: ProjectionCamera::from_view_name(&snap, "xy"),
                ionization_model: IonizationModel::Cloudy17Fg11,
            },
        );
        assert!(dm_bundle.lut_out_of_range.is_none());

        // Ion column projection must report z_clamped and frac_path_nh_low == 1.0
        let ovi_bundle = project_multi_messenger_maps(
            &snap,
            &ProjectionConfig {
                maps: vec![ProjectionMapKind::IonColumn(IonId::OVI)],
                size: 32,
                half_extent_kpc: 25.0,
                camera: ProjectionCamera::from_view_name(&snap, "xy"),
                ionization_model: IonizationModel::Cloudy17Fg11,
            },
        );
        let oor = ovi_bundle
            .lut_out_of_range
            .expect("ion projection must populate lut_out_of_range");
        assert!(oor.z_clamped);
        assert!((oor.frac_path_z - 1.0).abs() < 1e-5);
        assert!((oor.frac_path_nh_low - 1.0).abs() < 1e-5);
        assert!((oor.frac_path_any - 1.0).abs() < 1e-5);
    }
}
