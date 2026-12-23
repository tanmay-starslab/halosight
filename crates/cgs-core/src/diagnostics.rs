//! Provenance Capsules & Sub-0.1 ms Automated Sightline Anomaly Flags.
//!
//! Surfaces silent physical approximations (`gas-proxy` starlight, Springel & Hernquist eEOS
//! $10^3\,\mathrm{K}$ cold-phase reconstruction, clamped CLOUDY c17.03 LUT boundaries) and
//! observational anomalies (hidden saturation, multiphase kinematic offsets, high-velocity clouds,
//! poor multi-component Voigt fits) with explicit `Option<f64>` fields and human-readable reasons.

use crate::ionization::{
    IonId, IonizationModel, NH_MAX, NH_MIN, REDSHIFT_GRID, T_MAX, T_MIN, Z_MAX, Z_MIN,
};
use crate::kinematics::SpectrumKinematics;
use crate::raycast::RayCellSample;
use crate::snapshot::{GasSnapshot, SfGasModel};
use crate::voigt::IonSpectrum;
use serde::{Deserialize, Serialize};
use std::time::Instant;

const KPC_TO_CM: f64 = 3.085677581491367e21;

/// Per-axis path-weighted fractions of evaluated gas cells whose `(z, n_H, T, Z)` lay outside
/// the CLOUDY ionization LUT bounds and were clamped to the table edge (no extrapolation).
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct LutOutOfRange {
    /// True when any evaluated UV-background redshift lay outside `REDSHIFT_GRID`.
    #[serde(default)]
    pub z_clamped: bool,
    /// Path-weighted fraction of cells clamped on redshift (`0.0..=1.0`).
    #[serde(default)]
    pub frac_path_z: f32,
    /// Path-weighted fraction of cells with `n_H < 10^NH_MIN` or non-finite/non-positive (`0.0..=1.0`).
    #[serde(default)]
    pub frac_path_nh_low: f32,
    /// Path-weighted fraction of cells with `n_H > 10^NH_MAX` (`0.0..=1.0`).
    #[serde(default)]
    pub frac_path_nh_high: f32,
    /// Path-weighted fraction of cells with `T < 10^T_MIN` or non-finite/non-positive (`0.0..=1.0`).
    #[serde(default)]
    pub frac_path_t_low: f32,
    /// Path-weighted fraction of cells with `T > 10^T_MAX` (`0.0..=1.0`).
    #[serde(default)]
    pub frac_path_t_high: f32,
    /// Path-weighted fraction of cells with `Z < 10^Z_MIN` or non-finite/non-positive (`0.0..=1.0`).
    #[serde(default)]
    pub frac_path_z_met_low: f32,
    /// Path-weighted fraction of cells with `Z > 10^Z_MAX` (`0.0..=1.0`).
    #[serde(default)]
    pub frac_path_z_met_high: f32,
    /// Path-weighted fraction of cells clamped on at least one axis (`0.0..=1.0`).
    #[serde(default)]
    pub frac_path_any: f32,
}

impl LutOutOfRange {
    /// Returns `true` if any axis had non-zero clamping or `z_clamped` is set.
    #[inline]
    pub fn any_clamped(&self) -> bool {
        self.z_clamped || self.frac_path_any > 0.0
    }
}

/// Reusable, Rayon-mergeable accumulator for per-axis path-weighted CLOUDY LUT clamping.
///
/// Hoists linear LUT bounds once so inner per-cell loops perform pure floating-point comparisons
/// with zero `log10()` calls. Falls back to uniform cell weights if all pushed weights are zero.
#[derive(Debug, Clone, Copy)]
pub struct LutOutOfRangeAcc {
    z_min: f64,
    z_max: f64,
    nh_lin_min: f64,
    nh_lin_max: f64,
    t_lin_min: f64,
    t_lin_max: f64,
    z_lin_min: f64,
    z_lin_max: f64,
    z_clamped: bool,
    w_total: f64,
    w_z: f64,
    w_nh_low: f64,
    w_nh_high: f64,
    w_t_low: f64,
    w_t_high: f64,
    w_z_met_low: f64,
    w_z_met_high: f64,
    w_any: f64,
    n_cells: usize,
    c_z: usize,
    c_nh_low: usize,
    c_nh_high: usize,
    c_t_low: usize,
    c_t_high: usize,
    c_z_met_low: usize,
    c_z_met_high: usize,
    c_any: usize,
}

impl Default for LutOutOfRangeAcc {
    fn default() -> Self {
        Self::new()
    }
}

impl LutOutOfRangeAcc {
    pub fn new() -> Self {
        Self {
            z_min: REDSHIFT_GRID[0],
            z_max: REDSHIFT_GRID[REDSHIFT_GRID.len() - 1],
            nh_lin_min: 10.0_f64.powf(NH_MIN),
            nh_lin_max: 10.0_f64.powf(NH_MAX),
            t_lin_min: 10.0_f64.powf(T_MIN),
            t_lin_max: 10.0_f64.powf(T_MAX),
            z_lin_min: 10.0_f64.powf(Z_MIN),
            z_lin_max: 10.0_f64.powf(Z_MAX),
            z_clamped: false,
            w_total: 0.0,
            w_z: 0.0,
            w_nh_low: 0.0,
            w_nh_high: 0.0,
            w_t_low: 0.0,
            w_t_high: 0.0,
            w_z_met_low: 0.0,
            w_z_met_high: 0.0,
            w_any: 0.0,
            n_cells: 0,
            c_z: 0,
            c_nh_low: 0,
            c_nh_high: 0,
            c_t_low: 0,
            c_t_high: 0,
            c_z_met_low: 0,
            c_z_met_high: 0,
            c_any: 0,
        }
    }

    /// Returns `true` if `z` lies outside `REDSHIFT_GRID`.
    #[inline]
    pub fn is_z_outside(&self, z: f64) -> bool {
        !z.is_finite() || z < self.z_min - 1e-6 || z > self.z_max + 1e-6
    }

    /// Record one cell with path weight `weight` (e.g. `dl_kpc` for rays, `hsml_kpc` for maps).
    /// Returns `true` if the cell was clamped on any axis.
    #[inline]
    pub fn push(&mut self, weight: f64, z: f64, nh: f64, temp: f64, z_met: f64) -> bool {
        let w = if weight.is_finite() && weight > 0.0 {
            weight
        } else {
            0.0
        };
        self.n_cells += 1;
        self.w_total += w;

        let z_c = self.is_z_outside(z);
        let nh_low = !nh.is_finite() || nh <= 0.0 || nh < self.nh_lin_min;
        let nh_high = nh.is_finite() && nh > self.nh_lin_max;
        let t_low = !temp.is_finite() || temp <= 0.0 || temp < self.t_lin_min;
        let t_high = temp.is_finite() && temp > self.t_lin_max;
        let z_met_low = !z_met.is_finite() || z_met <= 0.0 || z_met < self.z_lin_min;
        let z_met_high = z_met.is_finite() && z_met > self.z_lin_max;

        let any = z_c || nh_low || nh_high || t_low || t_high || z_met_low || z_met_high;

        if z_c {
            self.z_clamped = true;
            self.w_z += w;
            self.c_z += 1;
        }
        if nh_low {
            self.w_nh_low += w;
            self.c_nh_low += 1;
        }
        if nh_high {
            self.w_nh_high += w;
            self.c_nh_high += 1;
        }
        if t_low {
            self.w_t_low += w;
            self.c_t_low += 1;
        }
        if t_high {
            self.w_t_high += w;
            self.c_t_high += 1;
        }
        if z_met_low {
            self.w_z_met_low += w;
            self.c_z_met_low += 1;
        }
        if z_met_high {
            self.w_z_met_high += w;
            self.c_z_met_high += 1;
        }
        if any {
            self.w_any += w;
            self.c_any += 1;
        }
        any
    }

    /// Merge another accumulator (e.g. from a parallel Rayon worker or another survey ray).
    #[inline]
    pub fn merge(&mut self, other: Self) {
        self.z_clamped |= other.z_clamped;
        self.w_total += other.w_total;
        self.w_z += other.w_z;
        self.w_nh_low += other.w_nh_low;
        self.w_nh_high += other.w_nh_high;
        self.w_t_low += other.w_t_low;
        self.w_t_high += other.w_t_high;
        self.w_z_met_low += other.w_z_met_low;
        self.w_z_met_high += other.w_z_met_high;
        self.w_any += other.w_any;
        self.n_cells += other.n_cells;
        self.c_z += other.c_z;
        self.c_nh_low += other.c_nh_low;
        self.c_nh_high += other.c_nh_high;
        self.c_t_low += other.c_t_low;
        self.c_t_high += other.c_t_high;
        self.c_z_met_low += other.c_z_met_low;
        self.c_z_met_high += other.c_z_met_high;
        self.c_any += other.c_any;
    }

    /// Cell-count clamped fraction (`0.0..=1.0`), matching legacy `lut_clamped_fraction`.
    #[inline]
    pub fn cell_clamped_fraction(&self, fallback_z_clamped: bool) -> f32 {
        if self.n_cells > 0 {
            (self.c_any as f32) / (self.n_cells as f32)
        } else if fallback_z_clamped {
            1.0
        } else {
            0.0
        }
    }

    /// Finalize into path-weighted per-axis fractions.
    pub fn finish(&self, fallback_z_clamped: bool) -> LutOutOfRange {
        if self.n_cells == 0 {
            return LutOutOfRange {
                z_clamped: fallback_z_clamped,
                frac_path_z: if fallback_z_clamped { 1.0 } else { 0.0 },
                frac_path_any: if fallback_z_clamped { 1.0 } else { 0.0 },
                ..LutOutOfRange::default()
            };
        }
        let ratio = |w: f64, c: usize| -> f32 {
            let v = if self.w_total.is_finite() && self.w_total > 0.0 && w.is_finite() {
                (w / self.w_total) as f32
            } else {
                (c as f32) / (self.n_cells as f32)
            };
            if v.is_finite() {
                v.clamp(0.0, 1.0)
            } else {
                0.0
            }
        };
        LutOutOfRange {
            z_clamped: self.z_clamped,
            frac_path_z: ratio(self.w_z, self.c_z),
            frac_path_nh_low: ratio(self.w_nh_low, self.c_nh_low),
            frac_path_nh_high: ratio(self.w_nh_high, self.c_nh_high),
            frac_path_t_low: ratio(self.w_t_low, self.c_t_low),
            frac_path_t_high: ratio(self.w_t_high, self.c_t_high),
            frac_path_z_met_low: ratio(self.w_z_met_low, self.c_z_met_low),
            frac_path_z_met_high: ratio(self.w_z_met_high, self.c_z_met_high),
            frac_path_any: ratio(self.w_any, self.c_any),
        }
    }
}

/// Compute path-weighted per-axis CLOUDY LUT clamping for a slice of ray cell samples
/// (used by single rays, compound rays, and Trident LightRay imports).
pub fn compute_ray_lut_out_of_range(
    samples: &[RayCellSample],
    sample_redshifts: Option<&[f64]>,
    redshift: f64,
) -> LutOutOfRange {
    let mut acc = LutOutOfRangeAcc::new();
    let fallback_z = acc.is_z_outside(redshift);
    for (i, cell) in samples.iter().enumerate() {
        let z_i = sample_redshifts
            .and_then(|zs| zs.get(i).copied())
            .unwrap_or(redshift);
        acc.push(cell.dl_kpc, z_i, cell.nh_cm3, cell.temp_k, cell.z_zsun);
    }
    acc.finish(fallback_z)
}

/// Build a [`AnomalyFlag`] of kind [`AnomalyKind::LutBoundaryClamped`] from a [`LutOutOfRange`]
/// summary (and optional cell-count fraction) when clamping exceeds the 5% threshold or `z` is
/// clamped.
pub fn lut_boundary_anomaly(
    lut: &LutOutOfRange,
    cell_clamped_fraction: f32,
    model: IonizationModel,
) -> Option<AnomalyFlag> {
    let p_frac = if lut.frac_path_any.is_finite() {
        lut.frac_path_any.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let c_frac = if cell_clamped_fraction.is_finite() {
        cell_clamped_fraction.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let eff_frac = p_frac.max(c_frac);
    if eff_frac <= 0.05 && !lut.z_clamped {
        return None;
    }
    let z_min = REDSHIFT_GRID[0];
    let z_max = REDSHIFT_GRID[REDSHIFT_GRID.len() - 1];
    let pct = (eff_frac as f64) * 100.0;
    let model_label = model.label();
    Some(AnomalyFlag {
        kind: AnomalyKind::LutBoundaryClamped,
        severity: if eff_frac > 0.25 || lut.z_clamped {
            AnomalySeverity::Warning
        } else {
            AnomalySeverity::Info
        },
        ion: None,
        metric_value: Some(pct),
        summary: if lut.z_clamped {
            format!(
                "{pct:.0}% of sightline path clamped at {model_label} LUT boundary; UV background redshift outside z = {z_min} to {z_max} held at the table edge"
            )
        } else {
            format!("{pct:.0}% of sightline path clamped at {model_label} LUT boundary")
        },
    })
}

/// Build an [`AnomalyFlag`] of kind [`AnomalyKind::NonFiniteIonDensity`] when SPICE
/// absorber extraction skips one or more cells with non-finite (`NaN`/`Inf`) ion density,
/// path length, or column product.
pub fn spice_non_finite_anomaly(
    non_finite_cells_skipped: usize,
    policy: crate::absorbers::NonFiniteCellPolicy,
) -> Option<AnomalyFlag> {
    if non_finite_cells_skipped == 0 {
        return None;
    }
    let handling = match policy {
        crate::absorbers::NonFiniteCellPolicy::Bridge => {
            "masked with zero column and bridged across clouds (affected absorber columns are lower bounds)"
        }
        crate::absorbers::NonFiniteCellPolicy::Split => {
            "masked with zero column and left unbridged (clouds adjacent to bad cells are split)"
        }
    };
    Some(AnomalyFlag {
        kind: AnomalyKind::NonFiniteIonDensity,
        severity: AnomalySeverity::Warning,
        ion: None,
        metric_value: Some(non_finite_cells_skipped as f64),
        summary: format!(
            "SPICE skipped {non_finite_cells_skipped} cell-ion sample(s) with non-finite (NaN/Inf) ion density or path length; {handling}"
        ),
    })
}

/// Build an [`AnomalyFlag`] of kind [`AnomalyKind::PartialCutoutCoverage`] when a ray
/// extends beyond the loaded gas-cell cutout (more than 1 kpc and more than 0.5% of the
/// requested path lies outside `SpatialIndex` support).
pub fn partial_cutout_coverage_anomaly(
    requested_path_kpc: f64,
    covered_path_kpc: f64,
    support_radius_kpc: f64,
) -> Option<AnomalyFlag> {
    if !requested_path_kpc.is_finite()
        || requested_path_kpc <= 0.0
        || !covered_path_kpc.is_finite()
        || covered_path_kpc <= 0.0
    {
        return None;
    }
    let uncovered_kpc = (requested_path_kpc - covered_path_kpc).max(0.0);
    let coverage_fraction = (covered_path_kpc / requested_path_kpc).clamp(0.0, 1.0);
    if uncovered_kpc <= 1.0 || coverage_fraction >= 0.995 {
        return None;
    }
    let pct = coverage_fraction * 100.0;
    Some(AnomalyFlag {
        kind: AnomalyKind::PartialCutoutCoverage,
        severity: AnomalySeverity::Warning,
        ion: None,
        metric_value: Some(pct),
        summary: format!(
            "Sightline extends beyond the hosted gas-cell cutout ({covered_path_kpc:.1} of {requested_path_kpc:.1} kpc covered, {pct:.0}%; support radius ~{support_radius_kpc:.0} kpc) — missing path is not a physical non-detection"
        ),
    })
}

/// Typed scientific provenance capsule attached to `/api/ray/cast`, `/api/spectrum`, and
/// `/api/raycast/compound` responses.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProvenanceCapsule {
    pub cloudy_table: String,
    /// `"parttype4"` when true stellar particles are present; `"gas-proxy"` otherwise.
    pub stars_source: String,
    /// True if sub-grid eEOS / pressurized-ISM cold-phase reconstruction was applied to the snapshot.
    pub eeos_applied: bool,
    /// Sub-grid star-forming / pressurized-ISM equation-of-state model for this snapshot format
    /// (`"none"`, `"sh03_eeos"`, `"eagle_polytrope"`, or `"simba_pressurized_ism"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sf_gas_model: Option<String>,
    /// Fraction of intersected sightline cells subject to eEOS cold-phase reconstruction (`0.0..=1.0`).
    pub eeos_sightline_fraction: f32,
    /// Fraction of intersected sightline cells whose `(z, nH, Z, T)` fell outside CLOUDY c17.03 LUT bounds.
    pub lut_clamped_fraction: f32,
    /// True when the UV-background redshift of any cell lay outside the table's `REDSHIFT_GRID`
    /// and was clamped to its edge (no extrapolation).
    #[serde(default)]
    pub lut_z_clamped: bool,
    /// Path-weighted per-axis CLOUDY LUT out-of-range breakdown (`z`, `n_H` low/high, `T` low/high, `Z` low/high).
    #[serde(default)]
    pub lut_out_of_range: LutOutOfRange,
    /// Median `log10(n_H / cm^-3)` along the sightline (`None` if no valid gas cells intersected).
    pub median_log_nh: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub median_log_nh_reason: Option<String>,
    /// Median `log10(T / K)` along the sightline (`None` if no valid gas cells intersected).
    pub median_log_t: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub median_log_t_reason: Option<String>,
    /// Integrated hydrogen column density `log10(N_H / cm^-2)` (`None` if zero or empty).
    pub log10_total_nh_cm2: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub log10_total_nh_reason: Option<String>,
    /// Redshift used for CLOUDY PIE UV background evaluation.
    pub redshift: Option<f64>,
    pub num_cells_intersected: usize,
    pub snapshot_format: String,
    /// How the columns were integrated. `"nearest_cell"`: every point on the ray takes the values
    /// of its nearest cell centre (Voronoi partition, exact chords; Nelson et al. 2025, App. A)
    /// for every code, so SPH and MFM kernels are not integrated along the ray. Kernel-deposited
    /// maps of particle data can therefore differ from the sightline column.
    #[serde(default)]
    pub column_estimator: String,
}

/// Automated physical & observational sightline anomaly taxonomy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum AnomalyKind {
    HiddenSaturation,
    EeosDominated,
    MultiphaseKinematicOffset,
    HighVelocityCloud,
    VoigtPoorFit,
    LutBoundaryClamped,
    NonFiniteIonDensity,
    PartialCutoutCoverage,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AnomalySeverity {
    Info,
    Warning,
    Critical,
}

/// Single automated diagnostic flag produced by [`flag_sightline_anomalies`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnomalyFlag {
    pub kind: AnomalyKind,
    pub severity: AnomalySeverity,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ion: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metric_value: Option<f64>,
    pub summary: String,
}

/// Combined provenance + anomaly diagnostics payload.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SightlineDiagnostics {
    pub provenance: ProvenanceCapsule,
    pub anomalies: Vec<AnomalyFlag>,
    /// Sub-millisecond wall-clock diagnostic evaluation time in microseconds.
    pub elapsed_us: f64,
}

fn median_log10_of_positive(vals: &mut [f64]) -> Option<f64> {
    let n = vals.len();
    if n == 0 || vals.iter().any(|v| !v.is_finite() || *v <= 0.0) {
        return None;
    }
    let mid = n / 2;
    let (_, &mut hi, _) = vals.select_nth_unstable_by(mid, f64::total_cmp);
    if !hi.is_finite() || hi <= 0.0 {
        return None;
    }
    if n % 2 == 1 {
        Some(hi.log10())
    } else {
        // After select_nth_unstable_by(mid), every element in vals[..mid] is <= hi,
        // so the (mid - 1)-th order statistic is simply the max of vals[..mid].
        let mut lo = f64::NEG_INFINITY;
        for &v in &vals[..mid] {
            if v > lo {
                lo = v;
            }
        }
        if !lo.is_finite() || lo <= 0.0 {
            return None;
        }
        Some(0.5 * (lo.log10() + hi.log10()))
    }
}

#[inline]
fn is_low_ion(ion: IonId) -> bool {
    matches!(
        ion,
        IonId::HI | IonId::OI | IonId::MgII | IonId::FeII | IonId::SiII | IonId::CII
    )
}

#[inline]
fn is_high_ion(ion: IonId) -> bool {
    matches!(
        ion,
        IonId::CIV | IonId::NV | IonId::OVI | IonId::NeVIII | IonId::OVII | IonId::OVIII
    )
}

/// Returns `true` if a ray sample belongs to the snapshot's sub-grid eEOS / pressurized-ISM
/// cold-phase regime, mirroring [`GasSnapshot::apply_eeos_cold_phase`]:
/// - Formats with [`SfGasModel::None`] (grid/AMR, FIRE-2, FITS, yt-generic) never clamp.
/// - When per-cell SFR is present (`snapshot.has_sfr()`), only star-forming cells
///   (`sfr > 0` and `n_H >= model.sf_nh_floor_cm3(Z)`) count as eEOS/ISM cells, preventing dense
///   non-star-forming clouds from being overcounted.
/// - Without per-cell SFR, uses [`SfGasModel::is_nosfr_cold_phase`] (`n_H >= 0.10 cm^-3` for
///   SH03/EAGLE; `n_H >= 0.13 cm^-3` and within `0.5 dex` of SIMBA's `gamma_eos = 4/3` floor
///   for SIMBA).
pub fn is_eeos_cell(snapshot: &GasSnapshot, cell: &RayCellSample, eeos_applied: bool) -> bool {
    let model = snapshot.sf_gas_model();
    if !model.applies_cold_phase() {
        return false;
    }
    let nh = cell.nh_cm3;
    if !nh.is_finite() || nh <= 0.0 {
        return false;
    }
    if snapshot.has_sfr() {
        let sfr = snapshot
            .sfr_msun_yr
            .get(cell.cell_index)
            .copied()
            .unwrap_or(0.0);
        let nh_floor = model.sf_nh_floor_cm3(cell.z_zsun);
        sfr.is_finite() && sfr > 0.0 && nh >= nh_floor
    } else {
        model.is_nosfr_cold_phase(nh, cell.temp_k, eeos_applied)
    }
}

/// Evaluate provenance capsule and all 6 automated sightline anomaly detectors in `< 0.1 ms`
/// using the default CLOUDY c17.03 / FG11 ionization model.
pub fn flag_sightline_anomalies(
    snapshot: &GasSnapshot,
    samples: &[RayCellSample],
    spectra: &[&IonSpectrum],
    kinematics: Option<&[&SpectrumKinematics]>,
    redshift_override: Option<f64>,
) -> SightlineDiagnostics {
    flag_sightline_anomalies_with_model(
        snapshot,
        samples,
        spectra,
        kinematics,
        redshift_override,
        IonizationModel::default(),
    )
}

/// Evaluate provenance capsule and all 6 automated sightline anomaly detectors in `< 0.1 ms`,
/// recording provenance and LUT-boundary warnings for the specified `model`.
pub fn flag_sightline_anomalies_with_model(
    snapshot: &GasSnapshot,
    samples: &[RayCellSample],
    spectra: &[&IonSpectrum],
    kinematics: Option<&[&SpectrumKinematics]>,
    redshift_override: Option<f64>,
    model: IonizationModel,
) -> SightlineDiagnostics {
    flag_anomalies_impl(
        snapshot,
        samples,
        None,
        spectra,
        kinematics,
        redshift_override,
        model,
    )
}

/// [`flag_sightline_anomalies`] for a compound light-ray whose ions were evaluated at each
/// sample's own `z(s)` (`sample_redshifts`, 1:1 with `samples`); `z_start` labels the capsule.
pub fn flag_compound_ray_anomalies(
    snapshot: &GasSnapshot,
    samples: &[RayCellSample],
    sample_redshifts: &[f64],
    spectra: &[&IonSpectrum],
    kinematics: Option<&[&SpectrumKinematics]>,
    z_start: f64,
) -> SightlineDiagnostics {
    flag_compound_ray_anomalies_with_model(
        snapshot,
        samples,
        sample_redshifts,
        spectra,
        kinematics,
        z_start,
        IonizationModel::default(),
    )
}

/// [`flag_compound_ray_anomalies`] with an explicit [`IonizationModel`] for provenance and
/// LUT-boundary diagnostic messages.
pub fn flag_compound_ray_anomalies_with_model(
    snapshot: &GasSnapshot,
    samples: &[RayCellSample],
    sample_redshifts: &[f64],
    spectra: &[&IonSpectrum],
    kinematics: Option<&[&SpectrumKinematics]>,
    z_start: f64,
    model: IonizationModel,
) -> SightlineDiagnostics {
    flag_anomalies_impl(
        snapshot,
        samples,
        Some(sample_redshifts),
        spectra,
        kinematics,
        Some(z_start),
        model,
    )
}

fn flag_anomalies_impl(
    snapshot: &GasSnapshot,
    samples: &[RayCellSample],
    sample_redshifts: Option<&[f64]>,
    spectra: &[&IonSpectrum],
    kinematics: Option<&[&SpectrumKinematics]>,
    redshift_override: Option<f64>,
    model: IonizationModel,
) -> SightlineDiagnostics {
    let t0 = Instant::now();
    let z_eval = redshift_override.unwrap_or(snapshot.meta.redshift);
    let mut lut_acc = LutOutOfRangeAcc::new();
    let z_clamped = lut_acc.is_z_outside(z_eval);

    let stars_source = if snapshot.stars.as_ref().is_some_and(|s| !s.is_empty()) {
        "parttype4".to_string()
    } else {
        "gas-proxy".to_string()
    };
    let sf_model = snapshot.sf_gas_model();
    let format_uses_eeos = sf_model.applies_cold_phase();
    let eeos_applied = format_uses_eeos && snapshot.meta.eeos_reconstructed_cells > 0;
    let has_sfr = snapshot.has_sfr();
    let sfr_slice = snapshot.sfr_msun_yr.as_slice();

    let mut nh_vals = Vec::with_capacity(samples.len());
    let mut t_vals = Vec::with_capacity(samples.len());
    let mut total_nh_cm2 = 0.0_f64;
    let mut eeos_nh_cm2 = 0.0_f64;
    let mut eeos_cells = 0usize;
    let mut max_hvc_cell_v = 0.0_f64;

    for (i, cell) in samples.iter().enumerate() {
        let z_i = sample_redshifts
            .and_then(|zs| zs.get(i).copied())
            .unwrap_or(z_eval);
        let dl_finite_pos = cell.dl_kpc.is_finite() && cell.dl_kpc > 0.0;
        let dl_cm = if dl_finite_pos {
            cell.dl_kpc * KPC_TO_CM
        } else {
            0.0
        };
        let nh = cell.nh_cm3;
        let temp = cell.temp_k;
        let z_met = cell.z_zsun;

        if nh.is_finite() && nh > 0.0 {
            nh_vals.push(nh);
            let cell_col = if dl_finite_pos { nh * dl_cm } else { 0.0 };
            let cell_col_ok = cell_col.is_finite() && cell_col >= 0.0;
            if cell_col_ok {
                total_nh_cm2 += cell_col;
            } else if dl_finite_pos {
                // Propagate finite-input product overflow as non-finite column rather than
                // silently coercing to 0.0.
                total_nh_cm2 = f64::INFINITY;
            }

            if format_uses_eeos {
                let is_eeos = if has_sfr {
                    let sfr = sfr_slice.get(cell.cell_index).copied().unwrap_or(0.0);
                    sfr.is_finite() && sfr > 0.0 && nh >= sf_model.sf_nh_floor_cm3(z_met)
                } else {
                    sf_model.is_nosfr_cold_phase(nh, temp, eeos_applied)
                };
                if is_eeos {
                    eeos_cells += 1;
                    if cell_col_ok {
                        eeos_nh_cm2 += cell_col;
                    }
                }
            }

            if cell_col_ok && cell_col >= 1e18 && cell.v_los_kms.is_finite() {
                max_hvc_cell_v = max_hvc_cell_v.max(cell.v_los_kms.abs());
            }
        }

        if temp.is_finite() && temp > 0.0 {
            t_vals.push(temp);
        }

        lut_acc.push(cell.dl_kpc, z_i, nh, temp, z_met);
    }

    let n_cells = samples.len();
    let eeos_sightline_fraction = if n_cells > 0 {
        (eeos_cells as f32) / (n_cells as f32)
    } else if format_uses_eeos {
        let f = snapshot.meta.eeos_cold_fraction as f32;
        if f.is_finite() {
            f.clamp(0.0, 1.0)
        } else {
            0.0
        }
    } else {
        0.0
    };
    let lut_clamped_fraction = lut_acc.cell_clamped_fraction(z_clamped);
    let lut_out_of_range = lut_acc.finish(z_clamped);
    let lut_z_clamped = lut_out_of_range.z_clamped;

    let median_log_nh = median_log10_of_positive(&mut nh_vals);
    let median_log_nh_reason = if median_log_nh.is_none() {
        Some("no finite positive n_H cells intersected".to_string())
    } else {
        None
    };

    let median_log_t = median_log10_of_positive(&mut t_vals);
    let median_log_t_reason = if median_log_t.is_none() {
        Some("no finite positive T cells intersected".to_string())
    } else {
        None
    };

    let (log10_total_nh_cm2, log10_total_nh_reason) = if total_nh_cm2.is_finite() && total_nh_cm2 > 0.0 {
        (Some(total_nh_cm2.log10()), None)
    } else if !total_nh_cm2.is_finite() {
        (
            None,
            Some("non-finite integrated hydrogen column along sightline".to_string()),
        )
    } else {
        (
            None,
            Some("zero integrated hydrogen column along sightline".to_string()),
        )
    };

    let provenance = ProvenanceCapsule {
        cloudy_table: model.provenance().to_string(),
        stars_source,
        eeos_applied,
        sf_gas_model: Some(sf_model.as_str().to_string()),
        eeos_sightline_fraction,
        lut_clamped_fraction,
        lut_z_clamped,
        lut_out_of_range,
        median_log_nh,
        median_log_nh_reason,
        median_log_t,
        median_log_t_reason,
        log10_total_nh_cm2,
        log10_total_nh_reason,
        redshift: if z_eval.is_finite() {
            Some(z_eval)
        } else {
            None
        },
        num_cells_intersected: n_cells,
        snapshot_format: format!("{:?}", snapshot.meta.format),
        column_estimator: "nearest_cell".to_string(),
    };

    let mut anomalies: Vec<AnomalyFlag> = Vec::with_capacity(6);

    // 1. EeosDominated: >= 25% of sightline N_H or >= 20% of intersected cells on eEOS cold floor
    let eeos_col_frac = if total_nh_cm2.is_finite() && total_nh_cm2 > 0.0 && eeos_nh_cm2.is_finite() {
        (eeos_nh_cm2 / total_nh_cm2).clamp(0.0, 1.0)
    } else {
        0.0
    };
    if eeos_col_frac >= 0.25 || eeos_sightline_fraction >= 0.20 {
        let pct = (eeos_col_frac.max(eeos_sightline_fraction as f64) * 100.0).min(100.0);
        let summary = match sf_model {
            SfGasModel::SimbaPressurizedIsm => format!(
                "SIMBA pressurized-ISM cold-phase override contributes {pct:.0}% of sightline column (T clamped to 10^4 K)"
            ),
            _ => format!(
                "eEOS cold-phase override contributes {pct:.0}% of sightline column (T clamped to 10^3 K)"
            ),
        };
        anomalies.push(AnomalyFlag {
            kind: AnomalyKind::EeosDominated,
            severity: AnomalySeverity::Warning,
            ion: None,
            metric_value: Some(pct),
            summary,
        });
    }

    // 2. LutBoundaryClamped: > 5% of sightline path (or cells) outside CLOUDY LUT grid, or any
    //    cell whose UV background was taken at the table's edge redshift.
    if let Some(flag) = lut_boundary_anomaly(&lut_out_of_range, lut_clamped_fraction, model) {
        anomalies.push(flag);
    }

    // 3-6. Per-spectrum anomaly checks (borrow ion names to avoid per-update String clones)
    // (ion_name, score, display_metric)
    let mut worst_sat: Option<(&str, f64, f64)> = None;
    let mut worst_fit: Option<(&str, f64)> = None;
    let mut strongest_hvc: Option<(&str, f64)> = None;
    let mut low_v_weighted = 0.0_f64;
    let mut low_w_sum = 0.0_f64;
    let mut high_v_weighted = 0.0_f64;
    let mut high_w_sum = 0.0_f64;

    for (idx, &sp) in spectra.iter().enumerate() {
        let kin = kinematics.and_then(|ks| ks.get(idx).copied());

        // 3. HiddenSaturation: deep optical depth (tau_max >= 3) or AOD underestimation >= 0.20 dex
        let mut tau_max = 0.0_f64;
        for &v in &sp.tau {
            if v.is_finite() && v > tau_max {
                tau_max = v;
            }
        }
        let aod_deficit = kin
            .filter(|k| k.log_n_aod.is_finite() && sp.log10_n_cm2.is_finite() && sp.log10_n_cm2 > 0.0)
            .map(|k| sp.log10_n_cm2 - k.log_n_aod)
            .filter(|d| d.is_finite())
            .unwrap_or(0.0);
        let kin_sat = kin.is_some_and(|k| k.saturated);
        if tau_max >= 3.0 || (kin_sat && aod_deficit >= 0.20) {
            let score = aod_deficit.max(tau_max * 0.1);
            let display_metric = if aod_deficit >= 0.20 {
                aod_deficit
            } else {
                tau_max
            };
            if worst_sat.is_none_or(|(_, best_score, _)| score > best_score) {
                worst_sat = Some((sp.name.as_str(), score, display_metric));
            }
        }

        // 4. VoigtPoorFit: reduced chi^2 > 2.5
        if let Some(fit) = &sp.voigt_fit {
            if fit.reduced_chi2.is_finite()
                && fit.reduced_chi2 > 2.5
                && worst_fit.is_none_or(|(_, c)| fit.reduced_chi2 > c)
            {
                worst_fit = Some((sp.name.as_str(), fit.reduced_chi2));
            }
        }

        // 5. HighVelocityCloud & 6. MultiphaseKinematicOffset tracking
        let ew_ma = if sp.ew_angstrom.is_finite() {
            let scaled = sp.ew_angstrom * 1000.0;
            if scaled.is_finite() {
                scaled
            } else {
                0.0
            }
        } else {
            0.0
        };
        let detected =
            ew_ma >= 10.0 || (sp.log10_n_cm2.is_finite() && sp.log10_n_cm2 >= 12.5);
        if detected && sp.v_centroid_kms.is_finite() {
            let abs_v = sp.v_centroid_kms.abs();
            if abs_v >= 100.0 && strongest_hvc.is_none_or(|(_, v)| abs_v > v.abs()) {
                strongest_hvc = Some((sp.name.as_str(), sp.v_centroid_kms));
            }
            let weight = ew_ma.max(1.0);
            if is_low_ion(sp.ion) {
                low_v_weighted += sp.v_centroid_kms * weight;
                low_w_sum += weight;
            } else if is_high_ion(sp.ion) {
                high_v_weighted += sp.v_centroid_kms * weight;
                high_w_sum += weight;
            }
        }
    }

    if let Some((ion_name, _score, metric)) = worst_sat {
        anomalies.push(AnomalyFlag {
            kind: AnomalyKind::HiddenSaturation,
            severity: AnomalySeverity::Warning,
            ion: Some(ion_name.to_string()),
            metric_value: Some(metric),
            summary: format!(
                "Hidden line saturation in {ion_name} (AOD column density is a lower limit)"
            ),
        });
    }

    if low_w_sum.is_finite() && low_w_sum > 0.0 && high_w_sum.is_finite() && high_w_sum > 0.0 {
        let v_low = low_v_weighted / low_w_sum;
        let v_high = high_v_weighted / high_w_sum;
        let offset = (v_high - v_low).abs();
        if offset.is_finite() && offset >= 40.0 {
            anomalies.push(AnomalyFlag {
                kind: AnomalyKind::MultiphaseKinematicOffset,
                severity: AnomalySeverity::Info,
                ion: Some("Low/High".to_string()),
                metric_value: Some(offset),
                summary: format!(
                    "Multiphase velocity offset of {offset:.0} km/s between low and high ions"
                ),
            });
        }
    }

    if let Some((ion_name, v_cen)) = strongest_hvc {
        anomalies.push(AnomalyFlag {
            kind: AnomalyKind::HighVelocityCloud,
            severity: AnomalySeverity::Info,
            ion: Some(ion_name.to_string()),
            metric_value: Some(v_cen),
            summary: format!(
                "High-velocity cloud component in {ion_name} at v = {v_cen:+.0} km/s"
            ),
        });
    } else if max_hvc_cell_v >= 150.0 {
        anomalies.push(AnomalyFlag {
            kind: AnomalyKind::HighVelocityCloud,
            severity: AnomalySeverity::Info,
            ion: None,
            metric_value: Some(max_hvc_cell_v),
            summary: format!(
                "High-velocity gas parcel detected along sightline (|v_los| = {max_hvc_cell_v:.0} km/s)"
            ),
        });
    }

    if let Some((ion_name, rchi2)) = worst_fit {
        anomalies.push(AnomalyFlag {
            kind: AnomalyKind::VoigtPoorFit,
            severity: AnomalySeverity::Warning,
            ion: Some(ion_name.to_string()),
            metric_value: Some(rchi2),
            summary: format!(
                "Voigt fit poor in {ion_name} (reduced chi2 = {rchi2:.2})"
            ),
        });
    }

    let elapsed_us = t0.elapsed().as_secs_f64() * 1e6;
    SightlineDiagnostics {
        provenance,
        anomalies,
        elapsed_us,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ionization::NUM_IONS;
    use crate::voigt::{VoigtComponent, VoigtFitResult};

    fn make_dummy_spectrum(ion: IonId, log_n: f64, ew_a: f64, v_cen: f64, tau_peak: f64, rchi2: Option<f64>) -> IonSpectrum {
        let spec = ion.spec();
        IonSpectrum {
            ion,
            name: spec.name.to_string(),
            label: spec.label.to_string(),
            band: spec.band().to_string(),
            lambda_a: spec.lambda_a,
            b_turb_kms: None,
            velocity_kms: vec![-100.0, 0.0, 100.0],
            tau: vec![0.0, tau_peak, 0.0],
            flux_true: vec![1.0, (-tau_peak).exp(), 1.0],
            flux_lsf: vec![1.0, (-tau_peak).exp(), 1.0],
            flux_observed: vec![1.0, (-tau_peak).exp(), 1.0],
            flux_err: vec![0.03, 0.03, 0.03],
            log10_n_cm2: log_n,
            ew_angstrom: ew_a,
            v_centroid_kms: v_cen,
            dv90_kms: 45.0,
            voigt_fit: rchi2.map(|c| VoigtFitResult {
                components: vec![VoigtComponent {
                    log10_n_cm2: log_n,
                    b_kms: 18.0,
                    v_center_kms: v_cen,
                }],
                model_flux: vec![1.0, (-tau_peak).exp(), 1.0],
                reduced_chi2: c,
                warnings: vec![],
            }),
            lsf_warning: None,
        }
    }

    #[test]
    fn test_all_six_anomaly_flags_and_provenance() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(200, 7);
        snap.nh_cm3[0] = 0.25;
        snap.sfr_msun_yr[0] = 1e-3;
        snap.apply_eeos_cold_phase();
        snap.stars = None; // verify gas-proxy provenance

        // Craft sightline samples that trigger EeosDominated + LutBoundaryClamped
        let samples = vec![
            RayCellSample {
                s_kpc: 10.0,
                dl_kpc: 2.0,
                v_los_kms: 20.0,
                nh_cm3: 0.25, // >= EEOS threshold
                temp_k: 1000.0,
                z_zsun: 0.5,
                cell_index: 0,
                ion_densities: [0.0; NUM_IONS],
            },
            RayCellSample {
                s_kpc: 20.0,
                dl_kpc: 2.0,
                v_los_kms: -15.0,
                nh_cm3: 1e-9, // below NH_MIN (-7) -> LUT clamped
                temp_k: 1e6,
                z_zsun: 0.2,
                cell_index: 1,
                ion_densities: [0.0; NUM_IONS],
            },
        ];

        // Craft spectra that trigger HiddenSaturation, MultiphaseKinematicOffset, HighVelocityCloud, VoigtPoorFit
        let spectra = [
            make_dummy_spectrum(IonId::HI, 16.5, 0.45, -15.0, 12.0, Some(1.1)),
            make_dummy_spectrum(IonId::OVI, 14.4, 0.22, 135.0, 0.8, Some(4.2)),
        ];

        let spec_refs: Vec<&IonSpectrum> = spectra.iter().collect();
        let diag = flag_sightline_anomalies(&snap, &samples, &spec_refs, None, Some(0.0));
        assert_eq!(diag.provenance.stars_source, "gas-proxy");
        assert!(diag.provenance.median_log_nh.is_some());
        assert!(diag.provenance.median_log_t.is_some());
        assert!(diag.provenance.log10_total_nh_cm2.is_some());
        assert!((diag.provenance.lut_clamped_fraction - 0.5).abs() < 1e-6);

        let kinds: Vec<AnomalyKind> = diag.anomalies.iter().map(|a| a.kind).collect();
        for expected in [
            AnomalyKind::HiddenSaturation,
            AnomalyKind::EeosDominated,
            AnomalyKind::MultiphaseKinematicOffset,
            AnomalyKind::HighVelocityCloud,
            AnomalyKind::VoigtPoorFit,
            AnomalyKind::LutBoundaryClamped,
        ] {
            assert!(
                kinds.contains(&expected),
                "missing expected anomaly {expected:?}; got {kinds:?}"
            );
        }
        // Verify zero middle dots in anomaly summaries
        for a in &diag.anomalies {
            assert!(!a.summary.contains('·') && !a.summary.contains('•'));
        }
    }

    #[test]
    fn test_compound_ray_reports_per_sample_redshift_clamping() {
        // The CLOUDY c17.03 table spans z = 0..3 (ionization::REDSHIFT_GRID); a compound ray whose
        // far end passes z = 3 gets the z = 3 UV background there, and the response must say so.
        let snap = GasSnapshot::generate_synthetic_cgm(50, 3);
        let cell = |i: usize| RayCellSample {
            s_kpc: i as f64,
            dl_kpc: 1.0,
            v_los_kms: 0.0,
            nh_cm3: 1e-3,
            temp_k: 1e5,
            z_zsun: 0.3,
            cell_index: i,
            ion_densities: [0.0; NUM_IONS],
        };
        let samples: Vec<RayCellSample> = (0..40).map(cell).collect();
        // 1 of 40 cells beyond z = 3: below the 5% cell threshold, still flagged.
        let mut zs: Vec<f64> = (0..40).map(|i| 2.9 + 0.0025 * i as f64).collect();
        zs[39] = 3.05;
        let diag = flag_compound_ray_anomalies(&snap, &samples, &zs, &[], None, 2.9);
        assert!(diag.provenance.lut_z_clamped);
        assert!((diag.provenance.lut_clamped_fraction - 1.0 / 40.0).abs() < 1e-6);
        let flag = diag
            .anomalies
            .iter()
            .find(|a| a.kind == AnomalyKind::LutBoundaryClamped)
            .expect("z clamp must be flagged");
        assert_eq!(flag.severity, AnomalySeverity::Warning);
        assert!(flag.summary.contains("redshift"));

        // All samples inside the table: nothing clamped, nothing flagged.
        zs[39] = 2.99;
        let ok = flag_compound_ray_anomalies(&snap, &samples, &zs, &[], None, 2.9);
        assert!(!ok.provenance.lut_z_clamped);
        assert_eq!(ok.provenance.lut_clamped_fraction, 0.0);
        assert!(ok.anomalies.iter().all(|a| a.kind != AnomalyKind::LutBoundaryClamped));

        // n_H below the table floor (log n_H = -7, ionization::NH_MIN) counts as clamped, apart
        // from the redshift flag.
        let mut low = samples.clone();
        low[5].nh_cm3 = 1e-8;
        let lo = flag_compound_ray_anomalies(&snap, &low, &zs, &[], None, 2.9);
        assert!(!lo.provenance.lut_z_clamped);
        assert!((lo.provenance.lut_clamped_fraction - 1.0 / 40.0).abs() < 1e-6);

        // Single-redshift path: z = 4 clamps every cell.
        let hi = flag_sightline_anomalies(&snap, &samples, &[], None, Some(4.0));
        assert!(hi.provenance.lut_z_clamped);
        assert_eq!(hi.provenance.lut_clamped_fraction, 1.0);
    }

    #[test]
    fn test_provenance_explicit_none_reasons_on_empty_ray() {
        let snap = GasSnapshot::generate_synthetic_cgm(100, 11);
        let diag = flag_sightline_anomalies(&snap, &[], &[], None, Some(0.0));
        assert!(diag.provenance.median_log_nh.is_none());
        assert!(diag.provenance.median_log_nh_reason.is_some());
        assert!(diag.provenance.median_log_t.is_none());
        assert!(diag.provenance.median_log_t_reason.is_some());
        assert!(diag.provenance.log10_total_nh_cm2.is_none());
        assert!(diag.provenance.log10_total_nh_reason.is_some());
    }

    #[test]
    fn test_provenance_labels_enzo_distinct_from_athenapp() {
        let mut enzo = GasSnapshot::generate_synthetic_cgm(32, 13);
        enzo.meta.format = crate::snapshot::SimFormat::Enzo;
        let enzo_diag = flag_sightline_anomalies(&enzo, &[], &[], None, Some(0.0));
        assert_eq!(enzo_diag.provenance.snapshot_format, "Enzo");
        assert_ne!(enzo_diag.provenance.snapshot_format, "AthenaPP");
        assert_ne!(enzo_diag.provenance.snapshot_format, "Athena++");

        let mut athena = GasSnapshot::generate_synthetic_cgm(32, 14);
        athena.meta.format = crate::snapshot::SimFormat::AthenaPP;
        let athena_diag = flag_sightline_anomalies(&athena, &[], &[], None, Some(0.0));
        assert_eq!(athena_diag.provenance.snapshot_format, "AthenaPP");
    }

    #[test]
    fn test_is_eeos_cell_respects_format_and_sfr() {
        let dense_sample = |cell_index: usize, nh_cm3: f64, temp_k: f64| RayCellSample {
            s_kpc: 5.0,
            dl_kpc: 1.0,
            v_los_kms: 0.0,
            nh_cm3,
            temp_k,
            z_zsun: 0.5,
            cell_index,
            ion_densities: [0.0; NUM_IONS],
        };

        // 1. Grid/AMR codes never flag dense cells as eEOS cells, even if T <= 1000 K.
        for fmt in [
            crate::snapshot::SimFormat::Ramses,
            crate::snapshot::SimFormat::Enzo,
            crate::snapshot::SimFormat::AthenaPP,
        ] {
            let mut grid = GasSnapshot::generate_synthetic_cgm(4, 31);
            grid.meta.format = fmt;
            grid.nh_cm3.copy_from_slice(&[1.0, 0.5, 0.25, 1e-3]);
            grid.temp_k.copy_from_slice(&[1e6, 1000.0, 500.0, 1e5]);
            grid.sfr_msun_yr.copy_from_slice(&[0.1, 0.1, 0.0, 0.0]);
            grid.apply_eeos_cold_phase();

            let s0 = dense_sample(0, 1.0, 1e6);
            let s1 = dense_sample(1, 0.5, 1000.0);
            assert!(!is_eeos_cell(&grid, &s0, true), "{fmt:?} hot dense");
            assert!(!is_eeos_cell(&grid, &s1, true), "{fmt:?} cold dense");

            let diag = flag_sightline_anomalies(&grid, &[s0, s1], &[], None, Some(0.0));
            assert!(!diag.provenance.eeos_applied, "{fmt:?}");
            assert_eq!(diag.provenance.eeos_sightline_fraction, 0.0, "{fmt:?}");
            assert!(
                !diag
                    .anomalies
                    .iter()
                    .any(|a| a.kind == AnomalyKind::EeosDominated),
                "{fmt:?} must not emit EeosDominated"
            );
        }

        // 2. SPH/AREPO snapshot WITH per-cell SFR must not overcount dense non-SF cells.
        let mut tng = GasSnapshot::generate_synthetic_cgm(4, 32);
        tng.meta.format = crate::snapshot::SimFormat::ArepoTng;
        tng.nh_cm3.copy_from_slice(&[0.5, 0.5, 0.095, 1e-3]);
        tng.temp_k.copy_from_slice(&[2.0e4, 1000.0, 1.5e4, 1.0e6]);
        tng.sfr_msun_yr.copy_from_slice(&[0.0, 0.0, 1e-3, 0.0]);
        tng.apply_eeos_cold_phase();

        let non_sf_warm = dense_sample(0, 0.5, 2.0e4);
        let non_sf_cold = dense_sample(1, 0.5, 1000.0);
        let sf_cell = dense_sample(2, 0.095, 1000.0);
        assert!(!is_eeos_cell(&tng, &non_sf_warm, true));
        assert!(!is_eeos_cell(&tng, &non_sf_cold, true));
        assert!(is_eeos_cell(&tng, &sf_cell, true));

        let diag_non_sf =
            flag_sightline_anomalies(&tng, &[non_sf_warm, non_sf_cold], &[], None, Some(0.0));
        assert_eq!(diag_non_sf.provenance.eeos_sightline_fraction, 0.0);
        assert!(
            !diag_non_sf
                .anomalies
                .iter()
                .any(|a| a.kind == AnomalyKind::EeosDominated)
        );

        // 3. SPH/AREPO snapshot WITHOUT per-cell SFR falls back to density threshold.
        tng.sfr_msun_yr.clear();
        assert!(is_eeos_cell(&tng, &dense_sample(0, 0.25, 1000.0), true));
        assert!(!is_eeos_cell(&tng, &dense_sample(3, 1e-3, 1.0e6), true));

        // 4. EAGLE / SWIFT-EAGLE metallicity-dependent threshold (Schaye 2004):
        //    metal-rich star-forming gas (Z = 1.5 Z_sun, n_H*(Z) ~ 0.024 cm^-3) at n_H = 0.03
        //    is star-forming eEOS, while dense gas with sfr = 0 (e.g. clamped SWIFT negative SFR)
        //    is not eEOS.
        let mut eagle = GasSnapshot::generate_synthetic_cgm(2, 33);
        eagle.meta.format = crate::snapshot::SimFormat::Eagle;
        eagle.nh_cm3.copy_from_slice(&[0.03, 0.5]);
        eagle.temp_k.copy_from_slice(&[1.5e4, 2.0e4]);
        eagle.metallicity_zsun.copy_from_slice(&[1.5, 1.5]);
        eagle.sfr_msun_yr.copy_from_slice(&[0.02, 0.0]);
        assert_eq!(eagle.apply_eeos_cold_phase(), 1);
        assert_eq!(eagle.temp_k[0], crate::snapshot::EEOS_TCOLD_K);
        assert_eq!(eagle.temp_k[1], 2.0e4);

        let mut metal_rich_sf = dense_sample(0, 0.03, 1000.0);
        metal_rich_sf.z_zsun = 1.5;
        let mut dense_zero_sfr = dense_sample(1, 0.5, 2.0e4);
        dense_zero_sfr.z_zsun = 1.5;
        assert!(is_eeos_cell(&eagle, &metal_rich_sf, true));
        assert!(!is_eeos_cell(&eagle, &dense_zero_sfr, true));
    }

    #[test]
    fn test_sightline_anomalies_single_log10_and_short_circuit_parity() {
        let snap = GasSnapshot::generate_synthetic_cgm(8, 19);
        let make_cell = |idx: usize, nh: f64, temp: f64, z: f64, v: f64| RayCellSample {
            s_kpc: idx as f64,
            dl_kpc: 1.5,
            v_los_kms: v,
            nh_cm3: nh,
            temp_k: temp,
            z_zsun: z,
            cell_index: idx,
            ion_densities: [0.0; crate::ionization::NUM_IONS],
        };
        let samples = vec![
            make_cell(0, 1e-3, 1e5, 0.3, 10.0),      // all in-bounds
            make_cell(1, 1e-12, 1e5, 0.3, 0.0),      // nh clamped
            make_cell(2, 1e-3, 1e10, 0.3, 0.0),      // T clamped
            make_cell(3, 1e-3, 1e5, 1e-9, 0.0),      // Z clamped
            make_cell(4, 0.0, 1e5, 0.3, 0.0),        // non-positive nh
            make_cell(5, f64::NAN, f64::INFINITY, -1.0, f64::NAN), // non-finite
            make_cell(6, 1e-2, 5e4, 0.5, -25.0),     // all in-bounds
        ];

        let diag = flag_sightline_anomalies(&snap, &samples, &[], None, Some(0.5));
        // Cells 1, 2, 3, 4, 5 are clamped (5 of 7); cells 0 and 6 are in-bounds
        let expected_clamped = 5.0_f32 / 7.0_f32;
        assert!(
            (diag.provenance.lut_clamped_fraction - expected_clamped).abs() <= 1e-6,
            "got {} vs {}",
            diag.provenance.lut_clamped_fraction,
            expected_clamped
        );
        // Valid nh: 1e-3, 1e-12, 1e-3, 1e-3, 1e-2 -> sorted log10: [-12, -3, -3, -3, -2] -> median = -3.0
        assert!((diag.provenance.median_log_nh.unwrap() - (-3.0)).abs() <= 1e-12);
        // Valid T: 1e5, 1e5, 1e10, 1e5, 1e5, 5e4 -> sorted log10: [log10(5e4), 5, 5, 5, 5, 10] -> median = 5.0
        assert!((diag.provenance.median_log_t.unwrap() - 5.0).abs() <= 1e-12);

        // Out-of-bounds redshift forces all cells clamped even if (nH, T, Z) are valid
        let diag_z = flag_sightline_anomalies(&snap, &samples[..1], &[], None, Some(99.0));
        assert_eq!(diag_z.provenance.lut_clamped_fraction, 1.0);
    }

    #[test]
    fn hidden_saturation_selects_highest_score_not_unscaled_tau_max() {
        let snap = GasSnapshot::generate_synthetic_cgm(8, 21);
        // First spectrum has tau_max = 10.0 (score = 1.0, display_metric = 10.0);
        // second spectrum has tau_max = 80.0 (score = 8.0, display_metric = 80.0).
        // Previously, comparing score (8.0) against stored unscaled tau_max (10.0)
        // failed to replace HI with CIV.
        let spectra = [
            make_dummy_spectrum(IonId::HI, 15.0, 0.30, 0.0, 10.0, None),
            make_dummy_spectrum(IonId::CIV, 15.5, 0.40, 0.0, 80.0, None),
        ];
        let spec_refs: Vec<&IonSpectrum> = spectra.iter().collect();
        let diag = flag_sightline_anomalies(&snap, &[], &spec_refs, None, Some(0.0));
        let sat = diag
            .anomalies
            .iter()
            .find(|a| a.kind == AnomalyKind::HiddenSaturation)
            .expect("HiddenSaturation anomaly expected");
        assert_eq!(sat.ion.as_deref(), Some("CIV"));
        assert_eq!(sat.metric_value, Some(80.0));
    }

    #[test]
    fn flag_sightline_anomalies_accepts_borrowed_spectra_and_kinematics_refs() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(256)).unwrap();
        let spectra = [
            make_dummy_spectrum(IonId::HI, 15.8, 0.35, -10.0, 2.0, Some(1.0)),
            make_dummy_spectrum(IonId::CIV, 14.1, 0.18, 60.0, 0.5, Some(1.2)),
        ];
        let kinematics = [
            SpectrumKinematics {
                ew_ma: 350.0,
                ew_err_ma: 10.0,
                dv90_kms: 80.0,
                v_centroid_kms: -10.0,
                log_n_aod: 15.2,
                log_n_aod_err: 0.05,
                saturated: true,
                ..Default::default()
            },
            SpectrumKinematics {
                ew_ma: 180.0,
                ew_err_ma: 10.0,
                dv90_kms: 60.0,
                v_centroid_kms: 60.0,
                log_n_aod: 14.1,
                log_n_aod_err: 0.05,
                saturated: false,
                ..Default::default()
            },
        ];
        let spec_refs: Vec<&IonSpectrum> = spectra.iter().collect();
        let kin_refs: Vec<&SpectrumKinematics> = kinematics.iter().collect();
        let diag = flag_sightline_anomalies(&snap, &[], &spec_refs, Some(&kin_refs), Some(0.0));
        let kinds: Vec<AnomalyKind> = diag.anomalies.iter().map(|a| a.kind).collect();
        assert!(kinds.contains(&AnomalyKind::HiddenSaturation));
        assert!(kinds.contains(&AnomalyKind::MultiphaseKinematicOffset));
    }

    #[test]
    fn diagnostics_wave103c_golden_parity() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(64, 47);
        snap.meta.format = crate::snapshot::SimFormat::ArepoTng;
        for (i, sfr) in snap.sfr_msun_yr.iter_mut().enumerate().take(64) {
            *sfr = if i % 4 == 0 { 1e-2 } else { 0.0 };
        }
        snap.apply_eeos_cold_phase();

        // Test both even (64) and odd (63) sample counts spanning LUT boundaries, eEOS cells, and NaNs.
        for count in [63usize, 64usize] {
            let mut samples = Vec::with_capacity(count);
            for i in 0..count {
                let nh = match i % 11 {
                    0 => 1e-8,  // below NH_MIN
                    1 => 0.35,  // eEOS dense
                    2 => f64::NAN,
                    _ => 10.0_f64.powf(-5.5 + (i as f64) * 0.11),
                };
                let temp = match i % 13 {
                    0 => 1e2,   // below T_MIN
                    1 => 1000.0,
                    _ => 10.0_f64.powf(3.5 + (i % 9) as f64 * 0.55),
                };
                let z = if i % 17 == 0 {
                    1e-5 // below Z_MIN
                } else {
                    0.02 + 0.08 * (i % 8) as f64
                };
                samples.push(RayCellSample {
                    s_kpc: -100.0 + i as f64 * 3.0,
                    dl_kpc: 1.5,
                    v_los_kms: -200.0 + (i % 19) as f64 * 22.0,
                    nh_cm3: nh,
                    temp_k: temp,
                    z_zsun: z,
                    cell_index: i,
                    ion_densities: [0.0; NUM_IONS],
                });
            }

            let spectra = [
                make_dummy_spectrum(IonId::HI, 16.2, 0.42, -35.0, 9.5, Some(1.4)),
                make_dummy_spectrum(IonId::MgII, 13.8, 0.25, -20.0, 1.8, Some(3.1)),
                make_dummy_spectrum(IonId::OVI, 14.5, 0.28, 125.0, 1.2, Some(5.4)),
            ];
            let spec_refs: Vec<&IonSpectrum> = spectra.iter().collect();
            let got = flag_sightline_anomalies(&snap, &samples, &spec_refs, None, Some(0.15));

            // Reference unoptimized per-cell log10 + sort median calculation.
            let mut ref_log_nh = Vec::new();
            let mut ref_log_t = Vec::new();
            let mut ref_total_nh = 0.0_f64;
            let mut ref_eeos_cells = 0usize;
            let mut ref_clamped = 0usize;
            let eeos_applied = snap.meta.format.uses_eeos() && snap.meta.eeos_reconstructed_cells > 0;
            for c in &samples {
                let nh_clamped = if c.nh_cm3.is_finite() && c.nh_cm3 > 0.0 {
                    let lnh = c.nh_cm3.log10();
                    ref_log_nh.push(lnh);
                    ref_total_nh += c.nh_cm3 * c.dl_kpc.max(0.0) * KPC_TO_CM;
                    if is_eeos_cell(&snap, c, eeos_applied) {
                        ref_eeos_cells += 1;
                    }
                    !(NH_MIN..=NH_MAX).contains(&lnh)
                } else {
                    true
                };
                let t_clamped = if c.temp_k.is_finite() && c.temp_k > 0.0 {
                    let lt = c.temp_k.log10();
                    ref_log_t.push(lt);
                    !(T_MIN..=T_MAX).contains(&lt)
                } else {
                    true
                };
                if nh_clamped
                    || t_clamped
                    || !c.z_zsun.is_finite()
                    || c.z_zsun <= 0.0
                    || !(Z_MIN..=Z_MAX).contains(&c.z_zsun.log10())
                {
                    ref_clamped += 1;
                }
            }
            ref_log_nh.sort_by(f64::total_cmp);
            ref_log_t.sort_by(f64::total_cmp);
            let ref_med = |v: &[f64]| -> f64 {
                let m = v.len() / 2;
                if v.len() % 2 == 1 {
                    v[m]
                } else {
                    0.5 * (v[m - 1] + v[m])
                }
            };
            let exp_med_nh = ref_med(&ref_log_nh);
            let exp_med_t = ref_med(&ref_log_t);
            let exp_tot = ref_total_nh.log10();

            let got_med_nh = got.provenance.median_log_nh.unwrap();
            let got_med_t = got.provenance.median_log_t.unwrap();
            let got_tot = got.provenance.log10_total_nh_cm2.unwrap();
            assert!((got_med_nh - exp_med_nh).abs() <= 1e-12 * exp_med_nh.abs().max(1.0));
            assert!((got_med_t - exp_med_t).abs() <= 1e-12 * exp_med_t.abs().max(1.0));
            assert!((got_tot - exp_tot).abs() <= 1e-12 * exp_tot.abs().max(1.0));
            assert_eq!(
                got.provenance.eeos_sightline_fraction,
                (ref_eeos_cells as f32) / (count as f32)
            );
            assert_eq!(
                got.provenance.lut_clamped_fraction,
                (ref_clamped as f32) / (count as f32)
            );
        }
    }

    #[test]
    fn flag_anomalies_with_c23_model_reports_c23_provenance_and_lut_label() {
        let snap = GasSnapshot::generate_synthetic_cgm(32, 11);
        let clamped = RayCellSample {
            s_kpc: 5.0,
            dl_kpc: 1.0,
            v_los_kms: 0.0,
            nh_cm3: 1e-9, // below NH_MIN -> triggers LutBoundaryClamped
            temp_k: 1e4,
            z_zsun: 0.5,
            cell_index: 0,
            ion_densities: [0.0; NUM_IONS],
        };
        let diag = flag_sightline_anomalies_with_model(
            &snap,
            std::slice::from_ref(&clamped),
            &[],
            None,
            Some(0.5),
            IonizationModel::Cloudy23Fg20,
        );
        assert_eq!(
            diag.provenance.cloudy_table,
            crate::ionization::CLOUDY_C23_FG20_PROVENANCE
        );
        let lut_flag = diag
            .anomalies
            .iter()
            .find(|a| a.kind == AnomalyKind::LutBoundaryClamped)
            .expect("expected LutBoundaryClamped flag");
        assert!(
            lut_flag.summary.contains("c23.01"),
            "expected c23.01 in LutBoundaryClamped summary, got: {}",
            lut_flag.summary
        );
        assert!(
            !lut_flag.summary.contains("c17.03"),
            "c23-fg20 summary must not mention c17.03: {}",
            lut_flag.summary
        );

        let comp = flag_compound_ray_anomalies_with_model(
            &snap,
            &[clamped],
            &[3.5],
            &[],
            None,
            3.5,
            IonizationModel::Cloudy23Fg20,
        );
        assert_eq!(
            comp.provenance.cloudy_table,
            crate::ionization::CLOUDY_C23_FG20_PROVENANCE
        );
        let comp_lut = comp
            .anomalies
            .iter()
            .find(|a| a.kind == AnomalyKind::LutBoundaryClamped)
            .expect("expected LutBoundaryClamped flag for compound ray");
        assert!(comp_lut.summary.contains("c23.01"));
        assert!(!comp_lut.summary.contains("c17.03"));
    }

    #[test]
    fn test_lut_out_of_range_path_weighted_per_axis_and_merge() {
        let snap = GasSnapshot::generate_synthetic_cgm(32, 7);
        let mk = |i: usize, dl: f64, nh: f64, temp: f64, z_met: f64| RayCellSample {
            s_kpc: i as f64,
            dl_kpc: dl,
            v_los_kms: 0.0,
            nh_cm3: nh,
            temp_k: temp,
            z_zsun: z_met,
            cell_index: i,
            ion_densities: [0.0; NUM_IONS],
        };
        // Total path = 100 kpc:
        // - 50 kpc clean
        // - 20 kpc n_H low (< 1e-7)
        // - 10 kpc n_H high (> 1e4) + T low (< 10^1)
        // - 10 kpc T high (> 10^9) + Z high (> 10^1)
        // - 10 kpc Z low (< 10^-4) + z out of range (3.5)
        let samples = vec![
            mk(0, 50.0, 1e-3, 1e5, 0.3),
            mk(1, 20.0, 1e-9, 1e5, 0.3),
            mk(2, 10.0, 1e5, 5.0, 0.3),
            mk(3, 10.0, 1e-3, 1e10, 25.0),
            mk(4, 10.0, 1e-3, 1e5, 1e-6),
        ];
        let zs = vec![0.5, 0.5, 0.5, 0.5, 3.5];

        let diag = flag_compound_ray_anomalies(&snap, &samples, &zs, &[], None, 0.5);
        let oor = diag.provenance.lut_out_of_range;
        assert!(oor.z_clamped);
        assert!((oor.frac_path_z - 0.10).abs() < 1e-6, "frac_path_z={}", oor.frac_path_z);
        assert!((oor.frac_path_nh_low - 0.20).abs() < 1e-6);
        assert!((oor.frac_path_nh_high - 0.10).abs() < 1e-6);
        assert!((oor.frac_path_t_low - 0.10).abs() < 1e-6);
        assert!((oor.frac_path_t_high - 0.10).abs() < 1e-6);
        assert!((oor.frac_path_z_met_low - 0.10).abs() < 1e-6);
        assert!((oor.frac_path_z_met_high - 0.10).abs() < 1e-6);
        assert!((oor.frac_path_any - 0.50).abs() < 1e-6);
        // Cell count fraction is 4/5 = 0.80, distinct from path-weighted 0.50
        assert!((diag.provenance.lut_clamped_fraction - 0.80).abs() < 1e-6);

        // Verify LutOutOfRangeAcc::merge reproduces identical fractions
        let mut left = LutOutOfRangeAcc::new();
        let mut right = LutOutOfRangeAcc::new();
        for (idx, (s, &z)) in samples.iter().zip(zs.iter()).enumerate() {
            if idx < 2 {
                left.push(s.dl_kpc, z, s.nh_cm3, s.temp_k, s.z_zsun);
            } else {
                right.push(s.dl_kpc, z, s.nh_cm3, s.temp_k, s.z_zsun);
            }
        }
        left.merge(right);
        assert_eq!(left.finish(false), oor);

        // Zero-dl fallback must still report uniform cell weights without NaN
        let zero_dl = vec![
            mk(0, 0.0, 1e-3, 1e5, 0.3),
            mk(1, 0.0, 1e-9, 1e5, 0.3),
        ];
        let z_oor = compute_ray_lut_out_of_range(&zero_dl, None, 0.5);
        assert!(!z_oor.z_clamped);
        assert!((z_oor.frac_path_nh_low - 0.5).abs() < 1e-6);
        assert!((z_oor.frac_path_any - 0.5).abs() < 1e-6);
    }

    #[test]
    fn test_spice_non_finite_anomaly_reports_warning_when_cells_skipped() {
        use crate::absorbers::NonFiniteCellPolicy;

        assert!(spice_non_finite_anomaly(0, NonFiniteCellPolicy::Bridge).is_none());
        let bridged = spice_non_finite_anomaly(3, NonFiniteCellPolicy::Bridge)
            .expect("expected warning flag when cells skipped");
        assert_eq!(bridged.kind, AnomalyKind::NonFiniteIonDensity);
        assert_eq!(bridged.severity, AnomalySeverity::Warning);
        assert_eq!(bridged.metric_value, Some(3.0));
        assert!(bridged.summary.contains("3 cell-ion sample(s)"));
        assert!(bridged.summary.contains("lower bounds"));

        let split = spice_non_finite_anomaly(2, NonFiniteCellPolicy::Split)
            .expect("expected warning flag in split mode");
        assert_eq!(split.kind, AnomalyKind::NonFiniteIonDensity);
        assert_eq!(split.metric_value, Some(2.0));
        assert!(split.summary.contains("unbridged"));
    }

    #[test]
    fn test_simba_provenance_and_anomaly_reports_pressurized_ism_model() {
        let mut simba = GasSnapshot::generate_synthetic_cgm(2, 77);
        simba.meta.format = crate::snapshot::SimFormat::Simba;
        simba.nh_cm3.copy_from_slice(&[2.0, 0.10]);
        simba.temp_k.copy_from_slice(&[3.0e4, 2.0e4]);
        simba.sfr_msun_yr.copy_from_slice(&[0.4, 0.1]);
        assert_eq!(simba.apply_eeos_cold_phase(), 1);
        assert_eq!(simba.temp_k[0], crate::snapshot::SIMBA_ISM_TCOLD_K);
        assert_eq!(simba.temp_k[1], 2.0e4);

        let mk = |i: usize| RayCellSample {
            s_kpc: i as f64,
            dl_kpc: 1.0,
            v_los_kms: 0.0,
            nh_cm3: simba.nh_cm3[i] as f64,
            temp_k: simba.temp_k[i] as f64,
            z_zsun: 1.0,
            cell_index: i,
            ion_densities: [0.0; NUM_IONS],
        };
        let samples = vec![mk(0), mk(1)];
        assert!(is_eeos_cell(&simba, &samples[0], true));
        assert!(!is_eeos_cell(&simba, &samples[1], true));

        let diag = flag_sightline_anomalies(&simba, &samples, &[], None, None);
        assert!(diag.provenance.eeos_applied);
        assert_eq!(
            diag.provenance.sf_gas_model.as_deref(),
            Some("simba_pressurized_ism")
        );
        let eeos_flag = diag
            .anomalies
            .iter()
            .find(|a| a.kind == AnomalyKind::EeosDominated)
            .expect("SIMBA sightline dominated by pressurized ISM should flag EeosDominated");
        assert!(
            eeos_flag.summary.contains("10^4 K"),
            "SIMBA anomaly should report 10^4 K, got: {}",
            eeos_flag.summary
        );
    }

    #[test]
    fn test_partial_cutout_coverage_anomaly_flags_truncated_rays() {
        assert!(partial_cutout_coverage_anomaly(400.0, 400.0, 400.0).is_none());
        assert!(partial_cutout_coverage_anomaly(400.0, 399.2, 400.0).is_none());
        assert!(partial_cutout_coverage_anomaly(400.0, 0.0, 400.0).is_none());

        let flag = partial_cutout_coverage_anomaly(4000.0, 800.0, 400.0)
            .expect("expected warning flag for 20% covered sightline");
        assert_eq!(flag.kind, AnomalyKind::PartialCutoutCoverage);
        assert_eq!(flag.severity, AnomalySeverity::Warning);
        assert!((flag.metric_value.unwrap() - 20.0).abs() < 1e-6);
        assert!(flag.summary.contains("800.0 of 4000.0 kpc covered"));
    }

    #[test]
    fn test_diagnostics_guards_non_finite_dl_ew_weights_and_fractions() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(4, 91);
        snap.meta.format = crate::snapshot::SimFormat::ArepoTng;
        snap.sfr_msun_yr.copy_from_slice(&[f32::INFINITY, 1e-2, 0.0, 0.0]);
        snap.meta.eeos_cold_fraction = f64::NAN;

        // Empty ray with NaN eeos_cold_fraction must sanitize to 0.0.
        let empty = flag_sightline_anomalies(&snap, &[], &[], None, Some(f64::NAN));
        assert_eq!(empty.provenance.eeos_sightline_fraction, 0.0);
        assert!(empty.provenance.redshift.is_none());
        assert!(empty.provenance.lut_z_clamped);

        // Inf/NaN/negative dl_kpc must not poison total N_H, eeos_col_frac, or HVC flags;
        // Inf SFR must not flag a cell as eEOS.
        let mk = |idx: usize, dl: f64, nh: f64, temp: f64, v: f64| RayCellSample {
            s_kpc: idx as f64,
            dl_kpc: dl,
            v_los_kms: v,
            nh_cm3: nh,
            temp_k: temp,
            z_zsun: 0.5,
            cell_index: idx,
            ion_densities: [0.0; NUM_IONS],
        };
        let samples = vec![
            mk(0, f64::INFINITY, 0.5, 1000.0, 400.0), // inf dl & inf sfr -> skipped from N_H, not eEOS
            mk(1, 1.0, 1e-3, 1e5, 0.0),
            mk(2, f64::NAN, 1e-2, 1e4, -500.0),
            mk(3, -5.0, 1e-2, 1e4, 500.0),
        ];
        assert!(!is_eeos_cell(&snap, &samples[0], true));
        let spectra = [
            make_dummy_spectrum(IonId::HI, 15.0, f64::INFINITY, 0.0, 0.5, None),
            make_dummy_spectrum(IonId::OVI, f64::NAN, f64::NAN, 60.0, 0.5, None),
        ];
        let spec_refs: Vec<&IonSpectrum> = spectra.iter().collect();
        let diag = flag_sightline_anomalies(&snap, &samples, &spec_refs, None, Some(0.2));
        let tot = diag.provenance.log10_total_nh_cm2.unwrap();
        let expected_tot = (1e-3 * KPC_TO_CM).log10();
        assert!((tot - expected_tot).abs() < 1e-12, "got {tot} vs {expected_tot}");
        assert!(diag.anomalies.iter().all(|a| a.kind != AnomalyKind::HighVelocityCloud));
        assert!(diag.anomalies.iter().all(|a| a.kind != AnomalyKind::MultiphaseKinematicOffset));

        // Overflowing finite-product sum (and single-cell finite-input overflow) must return None
        // with explicit non-finite reason (never Some(inf) or silent zero).
        let overflow_sum_samples =
            vec![mk(1, 1e280, 5e6, 1e5, 0.0), mk(2, 1e280, 5e6, 1e5, 0.0)];
        let ov_sum = flag_sightline_anomalies(&snap, &overflow_sum_samples, &[], None, Some(0.2));
        assert!(ov_sum.provenance.log10_total_nh_cm2.is_none());
        assert!(ov_sum
            .provenance
            .log10_total_nh_reason
            .as_deref()
            .is_some_and(|r| r.contains("non-finite")));

        let overflow_cell_samples =
            vec![mk(1, 1e290, 1e10, 1e5, 0.0), mk(2, 1e290, 1e10, 1e5, 0.0)];
        let ov_cell =
            flag_sightline_anomalies(&snap, &overflow_cell_samples, &[], None, Some(0.2));
        assert!(ov_cell.provenance.log10_total_nh_cm2.is_none());
        assert!(ov_cell
            .provenance
            .log10_total_nh_reason
            .as_deref()
            .is_some_and(|r| r.contains("non-finite")));

        // LutOutOfRangeAcc::finish with overflowing f64::MAX weights falls back cleanly to counts.
        let mut acc = LutOutOfRangeAcc::new();
        acc.push(f64::MAX, 0.2, 1e-3, 1e5, 0.3);
        acc.push(f64::MAX, 0.2, 1e-9, 1e5, 0.3);
        let oor = acc.finish(false);
        assert!(oor.frac_path_any.is_finite());
        assert!((oor.frac_path_any - 0.5).abs() < 1e-6);

        // lut_boundary_anomaly sanitizes NaN and >1.0 fractions.
        let bad_oor = LutOutOfRange {
            frac_path_any: f32::NAN,
            ..Default::default()
        };
        assert!(lut_boundary_anomaly(&bad_oor, f32::NAN, IonizationModel::Cloudy23Fg20).is_none());
        let clamped_flag =
            lut_boundary_anomaly(&bad_oor, 1.8, IonizationModel::Cloudy23Fg20).unwrap();
        assert_eq!(clamped_flag.metric_value, Some(100.0));

        // median_log10_of_positive rejects non-positive / non-finite elements (even & odd lengths).
        assert!(median_log10_of_positive(&mut [0.0, -1.0]).is_none());
        assert!(median_log10_of_positive(&mut [f64::NAN, 10.0]).is_none());
        assert!(median_log10_of_positive(&mut [1.0, 10.0, f64::NAN]).is_none());
    }
}
