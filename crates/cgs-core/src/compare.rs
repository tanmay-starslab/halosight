//! Pure-Rust Locked-Bounds Dual-Field / Dual-Snapshot Comparator & 2D Whitened Sub-Pixel Phase Correlation.
//!
//! Computes:
//! - Joint locked normalization bounds `[lo_shared, hi_shared]` across both input cubes (eliminating
//!   per-frame brightness flashing during Blink / Swipe Curtain comparison).
//! - Strict NaN / empty non-overlap preservation (`NaN` in `f32`, `0` in quantized `u8`).
//! - Three differential maps:
//!   - `Diff`: $B - A$
//!   - `LogRatio`: $\Delta\log_{10}(B / A)$ (direct `B - A` when inputs are already log10, or `log10(B) - log10(A)` for positive linear cubes)
//!   - `RobustSignificance`: $(B - A) / (1.4826 \cdot \mathrm{MAD})$
//! - Optional 2D whitened sub-pixel FFT/DFT phase correlation shift estimator (`estimate_subpixel_shift_2d`).

use crate::stretch::{
    compute_stretch_limits, minmax_limits, percentile_limits, quantize_with_stretch, StretchMode,
};
use crate::volume::VolumeField;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::collections::HashMap;
use std::f64::consts::PI;
use std::sync::{Arc, Mutex, OnceLock};

/// Physical unit family used to decide whether two fields share a quantitative locked
/// display range (`same_units = true`) or require matched independent foreground ZScale
/// ranges (`same_units = false`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum CompareUnitFamily {
    /// Log10 number density (`nH`, `HI`, `OVI`, `OVII`, etc.) in `log10(cm^-3)`.
    #[default]
    LogDensity,
    /// Log10 gas temperature in `log10(K)`.
    LogTemperature,
    /// Log10 metallicity in `log10(Zsun)`.
    LogMetallicity,
    /// Linear gas velocity component (`vx`, `vy`, `vz`) in `km/s`.
    Velocity,
    /// Log10 thermal pressure in `log10(K cm^-3)`.
    LogPressure,
    /// Log10 adiabatic entropy in `log10(keV cm^2)`.
    LogEntropy,
    /// Log10 emission measure in `log10(cm^-6 K^1/2)`.
    LogEmissionMeasure,
    /// Log10 radiative cooling time in `log10(Gyr)`.
    LogCoolingTime,
    /// Dimensionless quantities (`Mach`, `PlasmaBeta`).
    Dimensionless,
    /// Log10 magnetic field magnitude (`Bmag`) in `log10(uG)`.
    LogBfield,
    /// Log10 Compton-y per unit length (`ComptonY`) in `log10(kpc^-1)`.
    LogComptonY,
    /// Signed linear kinetic SZ momentum density (`Ksz`) in `cm^-3 km/s`.
    SignedKsz,
    /// Log10 star formation rate volume density (`SFR`) in `log10(Msun yr^-1 kpc^-3)`.
    LogSfrDensity,
    /// Linear positive emission volume emissivity / surface brightness (`SB_*`).
    SurfaceBrightness,
    /// Generic / unspecified unit family.
    Other,
}

impl CompareUnitFamily {
    pub fn from_volume_field(field: VolumeField) -> Self {
        match field {
            VolumeField::NH | VolumeField::Rho | VolumeField::H2 | VolumeField::Ion(_) => Self::LogDensity,
            VolumeField::T => Self::LogTemperature,
            VolumeField::Z => Self::LogMetallicity,
            VolumeField::Vx
            | VolumeField::Vy
            | VolumeField::Vz
            | VolumeField::SigVx
            | VolumeField::SigVy
            | VolumeField::SigVz => Self::Velocity,
            VolumeField::Pth => Self::LogPressure,
            VolumeField::K => Self::LogEntropy,
            VolumeField::EM => Self::LogEmissionMeasure,
            VolumeField::Tcool => Self::LogCoolingTime,
            VolumeField::Mach | VolumeField::PlasmaBeta => Self::Dimensionless,
            VolumeField::Bmag => Self::LogBfield,
            VolumeField::ComptonY => Self::LogComptonY,
            VolumeField::Ksz => Self::SignedKsz,
            VolumeField::Sfr => Self::LogSfrDensity,
            VolumeField::SbLine(_) => Self::SurfaceBrightness,
            VolumeField::StarsGri => Self::Other,
        }
    }

    #[inline]
    pub fn is_log10(self) -> bool {
        matches!(
            self,
            Self::LogDensity
                | Self::LogTemperature
                | Self::LogMetallicity
                | Self::LogPressure
                | Self::LogEntropy
                | Self::LogEmissionMeasure
                | Self::LogCoolingTime
                | Self::LogBfield
                | Self::LogComptonY
                | Self::LogSfrDensity
        )
    }

    #[inline]
    pub fn is_linear_positive(self) -> bool {
        matches!(self, Self::SurfaceBrightness)
    }

    /// Physical foreground floor below which sparse/trace background voxels should be
    /// excluded before estimating ZScale display limits.
    #[inline]
    pub fn physical_floor(self) -> Option<f32> {
        match self {
            // Ignore ultra-trace neutral/ionized halo cells (e.g. -25.5 log cm^-3)
            Self::LogDensity => Some(-12.5),
            Self::SurfaceBrightness => Some(1e-45),
            _ => None,
        }
    }

    /// Maximum foreground dynamic range (below `p99.9`) kept for ZScale calibration of wide-tail
    /// log fields so sparse outer wings never wash out galactic structure.
    #[inline]
    pub fn max_foreground_span(self) -> Option<f32> {
        match self {
            Self::LogDensity => Some(5.0),
            Self::SurfaceBrightness => Some(5.5),
            _ => None,
        }
    }
}

/// Differential comparison metric between two aligned 3D cubes `A` (reference) and `B` (active).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum CompareMode {
    /// Direct signed difference `B - A`.
    #[default]
    Diff,
    /// Log10 ratio `log10(B / A)` (or `B - A` when inputs are already log10-encoded).
    LogRatio,
    /// Robust significance map `(B - A) / (1.4826 * MAD(B - A))`.
    RobustSignificance,
}

impl CompareMode {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" | "diff" | "delta" | "b-a" => Some(Self::Diff),
            "log_ratio" | "logratio" | "log-ratio" | "ratio" => Some(Self::LogRatio),
            "robust_significance" | "significance" | "sigma" | "mad" | "zscore" => {
                Some(Self::RobustSignificance)
            }
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Diff => "diff",
            Self::LogRatio => "log_ratio",
            Self::RobustSignificance => "robust_significance",
        }
    }
}

/// Complete calibrated comparison result across two equal-shape 3D cubes `A` and `B`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompareResult {
    pub mode: CompareMode,
    pub stretch: StretchMode,
    pub resolution: usize,
    /// `true` when Field A and Field B share the same physical unit family and are quantized on a
    /// locked shared foreground ZScale range `[lo_shared, hi_shared]`; `false` when cross-unit
    /// fields use matched independent foreground ZScale ranges `[lo_a, hi_a]` and `[lo_b, hi_b]`.
    pub same_units: bool,
    /// Locked shared lower display bound (same as `lo_a == lo_b` when `same_units == true`).
    pub lo_shared: f32,
    /// Locked shared upper display bound (same as `hi_a == hi_b` when `same_units == true`).
    pub hi_shared: f32,
    /// Foreground lower display bound used to quantize Field A.
    pub lo_a: f32,
    /// Foreground upper display bound used to quantize Field A.
    pub hi_a: f32,
    /// Foreground lower display bound used to quantize Field B.
    pub lo_b: f32,
    /// Foreground upper display bound used to quantize Field B.
    pub hi_b: f32,
    /// Minimum finite value of the output differential cube.
    pub delta_min: f32,
    /// Maximum finite value of the output differential cube.
    pub delta_max: f32,
    /// Symmetric quantization bound `[-delta_abs_max, +delta_abs_max]` used for `quantized_delta`.
    pub delta_abs_max: f32,
    /// Median of raw `(B - A)` over valid overlapping voxels.
    pub delta_median: f32,
    /// Median Absolute Deviation `MAD = median(|d - median(d)|)` over valid overlapping voxels.
    pub delta_mad: f32,
    /// Robust Gaussian-equivalent standard deviation `1.4826 * MAD`.
    pub sigma_mad: f32,
    /// Count of voxels where both `A` and `B` are finite.
    pub overlap_voxels: usize,
    /// Count of voxels where only `A` or only `B` is finite (non-overlap preserved as NaN / 0).
    pub non_overlap_voxels: usize,
    /// Count of voxels where neither `A` nor `B` is finite.
    pub empty_both_voxels: usize,
    /// Float32 output differential cube (`NaN` wherever A or B is non-finite or invalid for LogRatio).
    #[serde(skip_serializing)]
    pub data: Vec<f32>,
    /// Cube `A` quantized to `u8` (`0 = empty`, `1..=255`) using `[lo_a, hi_a]`.
    #[serde(skip_serializing)]
    pub quantized_a: Vec<u8>,
    /// Cube `B` quantized to `u8` (`0 = empty`, `1..=255`) using `[lo_b, hi_b]`.
    #[serde(skip_serializing)]
    pub quantized_b: Vec<u8>,
    /// Signed differential cube quantized to `u8` (`0 = non-overlap/empty`, `1..=255` centered at `128`).
    #[serde(skip_serializing)]
    pub quantized_delta: Vec<u8>,
}

impl CompareResult {
    /// Little-endian `f32` byte stream of the differential cube.
    pub fn to_f32_le_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.data.len() * 4);
        for &v in &self.data {
            out.extend_from_slice(&v.to_le_bytes());
        }
        out
    }
}

/// Compute the median of a mutable `f64` slice in $O(N)$ expected time via `select_nth_unstable_by`.
fn median_in_place(vals: &mut [f64]) -> f64 {
    let n = vals.len();
    if n == 0 {
        return 0.0;
    }
    let cmp = |a: &f64, b: &f64| a.total_cmp(b);
    let mid = n / 2;
    let (_, &mut hi, _) = vals.select_nth_unstable_by(mid, cmp);
    if n % 2 == 1 {
        hi
    } else {
        let (_, &mut lo, _) = vals[..mid].select_nth_unstable_by(mid - 1, cmp);
        // Halve before adding so even `[f64::MAX, f64::MAX]` avoids overflow.
        0.5 * lo + 0.5 * hi
    }
}

/// Transform a linear positive emission cube (`SB_*`) to `log10` for perceptually calibrated
/// foreground bounds and quantization, preserving `NaN` for empty / `<= 0` background voxels.
/// Returns a borrowed slice (zero-copy) when no transformation is required.
fn prepare_display_cube<'a>(
    cube: &'a [f32],
    unit_family: Option<CompareUnitFamily>,
) -> Cow<'a, [f32]> {
    if unit_family.is_some_and(CompareUnitFamily::is_linear_positive) {
        let floor = unit_family
            .and_then(CompareUnitFamily::physical_floor)
            .unwrap_or(1e-45);
        Cow::Owned(
            cube.iter()
                .map(|&v| {
                    if v.is_finite() && v > floor {
                        (v as f64).log10() as f32
                    } else {
                        f32::NAN
                    }
                })
                .collect(),
        )
    } else {
        Cow::Borrowed(cube)
    }
}

/// Zero-allocation joint finite `[min, max]` over two slices, matching `minmax_limits`.
#[inline]
fn joint_minmax_limits(a: &[f32], b: &[f32]) -> (f32, f32) {
    let mut lo = f32::INFINITY;
    let mut hi = f32::NEG_INFINITY;
    for &v in a.iter().chain(b.iter()) {
        if v.is_finite() {
            if v < lo {
                lo = v;
            }
            if v > hi {
                hi = v;
            }
        }
    }
    if !lo.is_finite() || !hi.is_finite() {
        (0.0, 1.0)
    } else if (hi - lo).abs() < 1e-6 {
        (lo, lo + 1.0)
    } else {
        (lo, hi)
    }
}

/// Extract foreground voxels from `cube`, strictly excluding non-finite values, constant sentinel
/// background plateaus (e.g. `voxelize_cube` min-fill or `0.0` padding), and ultra-sparse
/// physical-floor tails (e.g. `-25.5 log cm^-3` ionized halo cells in `HI`).
pub fn filter_foreground_voxels(
    cube: &[f32],
    unit_family: Option<CompareUnitFamily>,
) -> Vec<f32> {
    let mut clean = Vec::with_capacity(cube.len().min(16384));
    for &v in cube {
        if v.is_finite() {
            clean.push(v);
        }
    }
    if clean.len() < 8 {
        return clean;
    }

    // 1. Apply physical floor when known (for already-log10 display cubes, SurfaceBrightness
    //    has already been transformed via `prepare_display_cube` so floor is in log10 space).
    let phys_floor = match unit_family {
        Some(CompareUnitFamily::LogDensity) => CompareUnitFamily::LogDensity.physical_floor(),
        Some(CompareUnitFamily::SurfaceBrightness) => Some(-45.0_f32),
        Some(other) => other.physical_floor(),
        None => None,
    };

    if let Some(fl) = phys_floor {
        let above_count = clean.iter().filter(|&&v| v > fl).count();
        if above_count >= 8 {
            clean.retain(|&v| v > fl);
        }
    }

    // 2. Strip constant sentinel floor plateaus (e.g. empty voxels pre-filled with `min_val` or `0.0`).
    let (v_min, v_max) = minmax_limits(&clean);
    let v_span = (v_max as f64) - (v_min as f64);
    if v_span > 1e-4 {
        let eps = 1e-5_f64.max(v_span * 1e-5);
        let floor_thresh = (v_min as f64) + eps;
        let floor_count = clean.iter().filter(|&&v| (v as f64) <= floor_thresh).count();
        if floor_count * 50 >= clean.len() && clean.len() - floor_count >= 8 {
            clean.retain(|&v| (v as f64) > floor_thresh);
        }
    }

    // 3. Apply robust [p10, p99.9] + physical dynamic-range foreground window for large cubes
    //    so trace outer-halo corners never drag down the display lower bound, while preserving
    //    compact galactic disks / dense CGM cores in the top 0.1%..1% of 3D volume voxels.
    if clean.len() >= 16 {
        let (p10, p999) = percentile_limits(&clean, 10.0, 99.9);
        let fg_lo = match unit_family.and_then(CompareUnitFamily::max_foreground_span) {
            Some(max_span) => p10.max(p999 - max_span),
            None => p10,
        };
        if p999 > fg_lo + 1e-5 {
            let trimmed_count = clean.iter().filter(|&&v| v >= fg_lo && v <= p999).count();
            if trimmed_count >= 8 {
                clean.retain(|&v| v >= fg_lo && v <= p999);
            }
        }
    }

    clean
}

/// Compute foreground-calibrated display bounds `[lo, hi]` for a single cube using `ZScale` /
/// robust `[p10, p99.9]` foreground filtering.
pub fn foreground_zscale_bounds(
    cube: &[f32],
    stretch: StretchMode,
    unit_family: Option<CompareUnitFamily>,
) -> (f32, f32) {
    let eff_mode = if stretch == StretchMode::Manifest {
        StretchMode::ZScale
    } else {
        stretch
    };
    if eff_mode == StretchMode::MinMax {
        return minmax_limits(cube);
    }

    let fg = filter_foreground_voxels(cube, unit_family);
    if fg.is_empty() {
        return (0.0, 1.0);
    }
    let (mut lo, mut hi) = compute_stretch_limits(&fg, eff_mode, None);
    if fg.len() >= 16 {
        let (p10, p999) = percentile_limits(&fg, 10.0, 99.9);
        if p999 > p10 + 1e-5 {
            lo = lo.max(p10);
            // In 3D astrophysical volumes, compact galactic disks occupy <1% of voxels, so pure
            // median-slope ZScale can cap `hi` inside the diffuse halo and saturate the disk.
            // Anchor `hi` up to `p99.9` of the filtered foreground to retain full disk-to-halo contrast.
            hi = hi.max(p999);
            if let Some(max_span) = unit_family.and_then(CompareUnitFamily::max_foreground_span) {
                lo = lo.max(hi - max_span);
            }
            if hi <= lo + 1e-5 {
                lo = p10;
                hi = p999;
            }
        }
    }
    if !lo.is_finite() || !hi.is_finite() {
        (0.0, 1.0)
    } else if (hi - lo).abs() < 1e-6 {
        (lo, lo + 1.0)
    } else {
        (lo, hi)
    }
}

/// Compute joint locked bounds `[lo_shared, hi_shared]` across the union of strictly finite
/// voxels from `a` and `b`.
pub fn locked_joint_bounds(a: &[f32], b: &[f32], stretch: StretchMode) -> (f32, f32) {
    if stretch == StretchMode::MinMax || stretch == StretchMode::Manifest {
        return joint_minmax_limits(a, b);
    }
    locked_joint_foreground_bounds(a, b, stretch, None)
}

/// Compute joint locked foreground bounds `[lo_shared, hi_shared]` for two cubes sharing the
/// **same physical unit family**, excluding empty/floor/sparse-tail voxels from each cube before
/// forming the shared quantitative display range.
pub fn locked_joint_foreground_bounds(
    a: &[f32],
    b: &[f32],
    stretch: StretchMode,
    unit_family: Option<CompareUnitFamily>,
) -> (f32, f32) {
    let eff_mode = if stretch == StretchMode::Manifest {
        StretchMode::ZScale
    } else {
        stretch
    };
    if eff_mode == StretchMode::MinMax {
        return joint_minmax_limits(a, b);
    }

    let (lo_a, hi_a) = foreground_zscale_bounds(a, eff_mode, unit_family);
    let (lo_b, hi_b) = foreground_zscale_bounds(b, eff_mode, unit_family);
    let lo_shared = lo_a.min(lo_b);
    let hi_shared = hi_a.max(hi_b);
    if !lo_shared.is_finite() || !hi_shared.is_finite() {
        (0.0, 1.0)
    } else if (hi_shared - lo_shared).abs() < 1e-6 {
        (lo_shared, lo_shared + 1.0)
    } else {
        (lo_shared, hi_shared)
    }
}

/// Compare two equal-length 3D cubes `cube_a` (reference) and `cube_b` (active) with
/// physical-unit-aware ZScale foreground calibration:
/// - **Same physical unit family** (`unit_a == unit_b`, e.g. `nH`/`HI`/`OVI`/`OVII`, or
///   `SB_Ha_6563`/`SB_OVI_1032`): locks a shared joint foreground range `[lo_shared, hi_shared]`
///   so brightness differences across Swipe Curtain & Blink are strictly quantitative.
/// - **Different physical unit families** (`unit_a != unit_b`, e.g. `nH` vs `T`, `nH` vs `Z`,
///   `nH` vs `SB_Ha`): applies matched independent foreground ZScale ranges `[lo_a, hi_a]` and
///   `[lo_b, hi_b]` so both halves show full-contrast structure instead of washing out one half.
pub fn compare_cubes_with_units(
    cube_a: &[f32],
    cube_b: &[f32],
    resolution: usize,
    mode: CompareMode,
    stretch: StretchMode,
    unit_a: CompareUnitFamily,
    unit_b: CompareUnitFamily,
) -> Result<CompareResult, String> {
    let same_units = unit_a == unit_b;
    let inputs_are_log10 = unit_a.is_log10() && unit_b.is_log10();
    compare_cubes_internal(
        cube_a,
        cube_b,
        resolution,
        mode,
        stretch,
        inputs_are_log10,
        same_units,
        Some(unit_a),
        Some(unit_b),
    )
}

/// Compare two equal-length 3D cubes `cube_a` (reference) and `cube_b` (active) with locked
/// joint normalization bounds and strict NaN / empty non-overlap preservation.
///
/// Set `inputs_are_log10 = true` when both cubes already hold log10 values (e.g. `nH`, `T`, `HI`,
/// `OVI`); set `false` for linear positive fields (e.g. `SB_*` emissivity cubes) so `LogRatio`
/// computes `log10(B) - log10(A)`.
pub fn compare_cubes(
    cube_a: &[f32],
    cube_b: &[f32],
    resolution: usize,
    mode: CompareMode,
    stretch: StretchMode,
    inputs_are_log10: bool,
) -> Result<CompareResult, String> {
    compare_cubes_internal(
        cube_a,
        cube_b,
        resolution,
        mode,
        stretch,
        inputs_are_log10,
        true,
        None,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
fn compare_cubes_internal(
    cube_a: &[f32],
    cube_b: &[f32],
    resolution: usize,
    mode: CompareMode,
    stretch: StretchMode,
    inputs_are_log10: bool,
    same_units: bool,
    unit_a: Option<CompareUnitFamily>,
    unit_b: Option<CompareUnitFamily>,
) -> Result<CompareResult, String> {
    if cube_a.len() != cube_b.len() {
        return Err(format!(
            "Cube length mismatch: cube_a has {} voxels, cube_b has {} voxels",
            cube_a.len(),
            cube_b.len()
        ));
    }

    let n = cube_a.len();
    let disp_a = prepare_display_cube(cube_a, unit_a);
    let disp_b = prepare_display_cube(cube_b, unit_b);

    let (lo_a, hi_a, lo_b, hi_b, lo_shared, hi_shared) = if same_units {
        let (lo, hi) = if stretch == StretchMode::MinMax || stretch == StretchMode::Manifest {
            locked_joint_bounds(&disp_a, &disp_b, stretch)
        } else {
            locked_joint_foreground_bounds(&disp_a, &disp_b, stretch, unit_a)
        };
        (lo, hi, lo, hi, lo, hi)
    } else {
        let (la, ha) = foreground_zscale_bounds(&disp_a, stretch, unit_a);
        let (lb, hb) = foreground_zscale_bounds(&disp_b, stretch, unit_b);
        (la, ha, lb, hb, la.min(lb), ha.max(hb))
    };

    let mut valid_diffs: Vec<f64> = Vec::with_capacity(n / 2);
    let mut overlap_voxels = 0usize;
    let mut non_overlap_voxels = 0usize;
    let mut empty_both_voxels = 0usize;

    for (&va, &vb) in cube_a.iter().zip(cube_b.iter()) {
        match (va.is_finite(), vb.is_finite()) {
            (true, true) => {
                overlap_voxels += 1;
                let d = (vb as f64) - (va as f64);
                if d.is_finite() {
                    valid_diffs.push(d);
                }
            }
            (true, false) | (false, true) => {
                non_overlap_voxels += 1;
            }
            (false, false) => {
                empty_both_voxels += 1;
            }
        }
    }

    let (delta_median, delta_mad, sigma_mad, sigma_f64) = if valid_diffs.is_empty() {
        (0.0_f32, 0.0_f32, 0.0_f32, 0.0_f64)
    } else {
        let med64 = median_in_place(&mut valid_diffs);
        let mut abs_dev: Vec<f64> = valid_diffs.iter().map(|&d| (d - med64).abs()).collect();
        let mad_f64 = median_in_place(&mut abs_dev);
        let sig64 = 1.4826_f64 * mad_f64;
        let med_f32 = if med64.is_finite() {
            med64.clamp(-(f32::MAX as f64), f32::MAX as f64) as f32
        } else {
            0.0
        };
        let mad_f32 = if mad_f64.is_finite() {
            mad_f64.min(f32::MAX as f64) as f32
        } else {
            0.0
        };
        let sig_f32 = if sig64.is_finite() {
            sig64.min(f32::MAX as f64) as f32
        } else {
            0.0
        };
        (med_f32, mad_f32, sig_f32, sig64)
    };

    // Fallback robust scale if MAD == 0 (e.g. piecewise constant region) so RobustSignificance never divides by 0
    let robust_denom = if sigma_f64.is_finite() && sigma_f64 > 1e-12 {
        sigma_f64
    } else if !valid_diffs.is_empty() {
        let inv_n = 1.0 / (valid_diffs.len() as f64);
        let mean = valid_diffs.iter().copied().sum::<f64>() * inv_n;
        let var = valid_diffs
            .iter()
            .map(|&v| {
                let d = v - mean;
                d * d
            })
            .sum::<f64>()
            * inv_n;
        let std_dev = var.sqrt();
        if std_dev.is_finite() && std_dev > 1e-12 {
            std_dev
        } else {
            1.0
        }
    } else {
        1.0
    };
    let inv_robust_denom = 1.0 / robust_denom;

    let mut data = vec![f32::NAN; n];
    let mut delta_min = f32::INFINITY;
    let mut delta_max = f32::NEG_INFINITY;

    for i in 0..n {
        let va = cube_a[i];
        let vb = cube_b[i];
        if !va.is_finite() || !vb.is_finite() {
            continue;
        }
        let val = match mode {
            CompareMode::Diff => vb - va,
            CompareMode::LogRatio => {
                if inputs_are_log10 {
                    vb - va
                } else if va > 0.0 && vb > 0.0 {
                    ((vb as f64).log10() - (va as f64).log10()) as f32
                } else {
                    f32::NAN
                }
            }
            CompareMode::RobustSignificance => {
                (((vb as f64) - (va as f64)) * inv_robust_denom) as f32
            }
        };
        if val.is_finite() {
            data[i] = val;
            if val < delta_min {
                delta_min = val;
            }
            if val > delta_max {
                delta_max = val;
            }
        }
    }

    if !delta_min.is_finite() || !delta_max.is_finite() {
        delta_min = 0.0;
        delta_max = 0.0;
    }

    // Symmetric bound around 0 so diverging colormaps keep 0.0 anchored at u8 = 128
    let delta_abs_max = delta_min.abs().max(delta_max.abs()).max(1e-6);

    let quantized_a = quantize_with_stretch(&disp_a, stretch, lo_a, hi_a, true);
    let quantized_b = quantize_with_stretch(&disp_b, stretch, lo_b, hi_b, true);

    // 0 = non-overlap / empty; 1..=255 = [-delta_abs_max, +delta_abs_max] with 128 = 0.0.
    // When comparing cross-unit fields (e.g. nH vs T), quantize the normalized foreground score
    // difference (t_B - t_A) in [-1, +1] so Δ Diff reveals structural anti-/co-correlations
    // rather than a constant offset from mismatched physical units.
    let quantized_delta: Vec<u8> = if same_units {
        let inv_sym = 127.0 / (delta_abs_max as f64);
        data.iter()
            .map(|&v| {
                if !v.is_finite() {
                    0u8
                } else {
                    let q = 128.0 + (v as f64) * inv_sym;
                    q.round().clamp(1.0, 255.0) as u8
                }
            })
            .collect()
    } else {
        let lo_a64 = lo_a as f64;
        let lo_b64 = lo_b as f64;
        let inv_span_a = 1.0 / ((hi_a as f64) - lo_a64).max(1e-12);
        let inv_span_b = 1.0 / ((hi_b as f64) - lo_b64).max(1e-12);
        disp_a
            .iter()
            .zip(disp_b.iter())
            .map(|(&da, &db)| {
                if !da.is_finite() || !db.is_finite() {
                    0u8
                } else {
                    let ta = (((da as f64) - lo_a64) * inv_span_a).clamp(0.0, 1.0);
                    let tb = (((db as f64) - lo_b64) * inv_span_b).clamp(0.0, 1.0);
                    let q = 128.0 + (tb - ta) * 127.0;
                    q.round().clamp(1.0, 255.0) as u8
                }
            })
            .collect()
    };

    Ok(CompareResult {
        mode,
        stretch,
        resolution,
        same_units,
        lo_shared,
        hi_shared,
        lo_a,
        hi_a,
        lo_b,
        hi_b,
        delta_min,
        delta_max,
        delta_abs_max,
        delta_median,
        delta_mad,
        sigma_mad,
        overlap_voxels,
        non_overlap_voxels,
        empty_both_voxels,
        data,
        quantized_a,
        quantized_b,
        quantized_delta,
    })
}

/// Result of 2D whitened sub-pixel FFT/DFT phase-correlation shift estimation.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct SubpixelShift2D {
    /// Sub-pixel shift in X (`img_b(x, y) ≈ img_a(x - dx, y - dy)`).
    pub dx: f64,
    /// Sub-pixel shift in Y (`img_b(x, y) ≈ img_a(x - dx, y - dy)`).
    pub dy: f64,
    /// Peak whitened phase-correlation surface value at the shift maximum.
    pub peak_correlation: f64,
    pub width: usize,
    pub height: usize,
}

#[derive(Clone, Copy, Default)]
struct Complex {
    re: f64,
    im: f64,
}

impl Complex {
    #[inline]
    fn new(re: f64, im: f64) -> Self {
        Self { re, im }
    }
    #[inline]
    fn add(self, o: Self) -> Self {
        Self::new(self.re + o.re, self.im + o.im)
    }
    #[inline]
    fn sub(self, o: Self) -> Self {
        Self::new(self.re - o.re, self.im - o.im)
    }
    #[inline]
    fn mul(self, o: Self) -> Self {
        Self::new(
            self.re * o.re - self.im * o.im,
            self.re * o.im + self.im * o.re,
        )
    }
    #[inline]
    fn conj(self) -> Self {
        Self::new(self.re, -self.im)
    }
    #[inline]
    fn norm(self) -> f64 {
        self.re.hypot(self.im)
    }
}

/// Cached 1D radix-2 FFT plan (bit-reversal table + exact per-stage twiddle factors).
struct Radix2Plan {
    n: usize,
    bit_rev: Vec<usize>,
    twiddles_fwd: Vec<Complex>,
    twiddles_inv: Vec<Complex>,
}

impl Radix2Plan {
    fn new(n: usize) -> Self {
        debug_assert!(n.is_power_of_two());
        let mut bit_rev = vec![0usize; n];
        let mut j = 0usize;
        for slot in bit_rev.iter_mut().skip(1) {
            let mut bit = n >> 1;
            while (j & bit) != 0 {
                j ^= bit;
                bit >>= 1;
            }
            j ^= bit;
            *slot = j;
        }

        let mut twiddles_fwd = vec![Complex::default(); n.saturating_sub(1)];
        let mut twiddles_inv = vec![Complex::default(); n.saturating_sub(1)];
        let mut len = 2usize;
        while len <= n {
            let half = len >> 1;
            let offset = half - 1;
            let step = 2.0 * PI / (len as f64);
            for k in 0..half {
                let ang = step * (k as f64);
                let (s, c) = ang.sin_cos();
                twiddles_fwd[offset + k] = Complex::new(c, -s);
                twiddles_inv[offset + k] = Complex::new(c, s);
            }
            len <<= 1;
        }

        Self {
            n,
            bit_rev,
            twiddles_fwd,
            twiddles_inv,
        }
    }

    #[inline]
    fn fft_in_place(&self, buf: &mut [Complex], inverse: bool) {
        let n = self.n;
        debug_assert_eq!(buf.len(), n);
        if n <= 1 {
            return;
        }

        for (i, &j) in self.bit_rev.iter().enumerate() {
            if i < j {
                buf.swap(i, j);
            }
        }

        let twiddles = if inverse {
            &self.twiddles_inv
        } else {
            &self.twiddles_fwd
        };

        let mut len = 2usize;
        while len <= n {
            let half = len >> 1;
            let stage_tw = &twiddles[half - 1..half - 1 + half];
            for chunk in buf.chunks_exact_mut(len) {
                let (lo, hi) = chunk.split_at_mut(half);
                for k in 0..half {
                    let u = lo[k];
                    let v = hi[k].mul(stage_tw[k]);
                    lo[k] = u.add(v);
                    hi[k] = u.sub(v);
                }
            }
            len <<= 1;
        }

        if inverse {
            let inv_n = 1.0 / (n as f64);
            for c in buf.iter_mut() {
                c.re *= inv_n;
                c.im *= inv_n;
            }
        }
    }
}

fn get_or_build_radix2_plan(n: usize) -> Arc<Radix2Plan> {
    static RADIX2_CACHE: OnceLock<Mutex<HashMap<usize, Arc<Radix2Plan>>>> = OnceLock::new();
    let cache = RADIX2_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(p) = guard.get(&n) {
            return Arc::clone(p);
        }
    }
    let built = Arc::new(Radix2Plan::new(n));
    if let Ok(mut guard) = cache.lock() {
        if !guard.contains_key(&n) && guard.len() >= MAX_DFT_CACHE_ENTRIES {
            guard.clear();
        }
        guard.insert(n, Arc::clone(&built));
    }
    built
}

/// Cached O(N log N) Bluestein chirp-Z FFT plan for arbitrary non-power-of-two lengths.
struct BluesteinPlan {
    n: usize,
    m: usize,
    radix2: Arc<Radix2Plan>,
    chirp_fwd: Vec<Complex>,
    chirp_inv: Vec<Complex>,
    b_hat_fwd: Vec<Complex>,
    b_hat_inv: Vec<Complex>,
}

impl BluesteinPlan {
    fn new(n: usize) -> Self {
        let m = (2 * n - 1).next_power_of_two();
        let radix2 = get_or_build_radix2_plan(m);

        let two_n = (2 * n) as u64;
        let inv_n_pi = PI / (n as f64);
        let mut chirp_fwd = Vec::with_capacity(n);
        let mut chirp_inv = Vec::with_capacity(n);
        for k in 0..n {
            let k_u64 = k as u64;
            let rem = (k_u64.wrapping_mul(k_u64)) % two_n;
            let ang = inv_n_pi * (rem as f64);
            let (s, c) = ang.sin_cos();
            chirp_fwd.push(Complex::new(c, -s));
            chirp_inv.push(Complex::new(c, s));
        }

        let mut b_hat_fwd = vec![Complex::default(); m];
        let mut b_hat_inv = vec![Complex::default(); m];
        b_hat_fwd[0] = Complex::new(1.0, 0.0);
        b_hat_inv[0] = Complex::new(1.0, 0.0);
        for k in 1..n {
            let cf = chirp_fwd[k].conj();
            let ci = chirp_inv[k].conj();
            b_hat_fwd[k] = cf;
            b_hat_fwd[m - k] = cf;
            b_hat_inv[k] = ci;
            b_hat_inv[m - k] = ci;
        }
        radix2.fft_in_place(&mut b_hat_fwd, false);
        radix2.fft_in_place(&mut b_hat_inv, false);

        Self {
            n,
            m,
            radix2,
            chirp_fwd,
            chirp_inv,
            b_hat_fwd,
            b_hat_inv,
        }
    }

    #[inline]
    fn execute(&self, buf: &mut [Complex], scratch: &mut [Complex], inverse: bool) {
        let n = self.n;
        let m = self.m;
        debug_assert_eq!(buf.len(), n);
        debug_assert!(scratch.len() >= m);
        let a = &mut scratch[..m];

        let (chirp, b_hat) = if inverse {
            (&self.chirp_inv, &self.b_hat_inv)
        } else {
            (&self.chirp_fwd, &self.b_hat_fwd)
        };

        for k in 0..n {
            a[k] = buf[k].mul(chirp[k]);
        }
        a[n..m].fill(Complex::default());

        self.radix2.fft_in_place(a, false);
        for j in 0..m {
            a[j] = a[j].mul(b_hat[j]);
        }
        self.radix2.fft_in_place(a, true);

        if inverse {
            let inv_n = 1.0 / (n as f64);
            for k in 0..n {
                let c = a[k].mul(chirp[k]);
                buf[k] = Complex::new(c.re * inv_n, c.im * inv_n);
            }
        } else {
            for k in 0..n {
                buf[k] = a[k].mul(chirp[k]);
            }
        }
    }
}

enum DftPlan1D {
    Radix2(Arc<Radix2Plan>),
    Bluestein(BluesteinPlan),
}

impl DftPlan1D {
    fn new(n: usize) -> Self {
        if n <= 1 || n.is_power_of_two() {
            Self::Radix2(get_or_build_radix2_plan(n.max(1)))
        } else {
            Self::Bluestein(BluesteinPlan::new(n))
        }
    }

    #[inline]
    fn scratch_len(&self) -> usize {
        match self {
            Self::Radix2(_) => 0,
            Self::Bluestein(b) => b.m,
        }
    }

    #[inline]
    fn execute(&self, buf: &mut [Complex], scratch: &mut [Complex], inverse: bool) {
        if buf.len() <= 1 {
            return;
        }
        match self {
            Self::Radix2(plan) => plan.fft_in_place(buf, inverse),
            Self::Bluestein(plan) => plan.execute(buf, scratch, inverse),
        }
    }
}

const MAX_DFT_CACHE_ENTRIES: usize = 64;

fn dft_cache() -> &'static Mutex<HashMap<usize, Arc<DftPlan1D>>> {
    static DFT_CACHE: OnceLock<Mutex<HashMap<usize, Arc<DftPlan1D>>>> = OnceLock::new();
    DFT_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn get_or_build_dft_plan(n: usize) -> Arc<DftPlan1D> {
    let cache = dft_cache();
    if let Ok(guard) = cache.lock() {
        if let Some(p) = guard.get(&n) {
            return Arc::clone(p);
        }
    }
    let built = Arc::new(DftPlan1D::new(n));
    if let Ok(mut guard) = cache.lock() {
        if !guard.contains_key(&n) && guard.len() >= MAX_DFT_CACHE_ENTRIES {
            guard.clear();
        }
        guard.insert(n, Arc::clone(&built));
    }
    built
}

/// Exact O(N log N) 1D DFT (radix-2 Cooley-Tukey for power-of-two lengths,
/// cached Bluestein chirp-Z FFT for arbitrary non-power-of-two lengths).
#[cfg(test)]
fn dft_1d(buf: &mut [Complex], inverse: bool) {
    let n = buf.len();
    if n <= 1 {
        return;
    }
    let plan = get_or_build_dft_plan(n);
    let mut scratch = vec![Complex::default(); plan.scratch_len()];
    plan.execute(buf, &mut scratch, inverse);
}

/// Cache-blocked parallel rectangular transpose: `src (rows x cols)` -> `dst (cols x rows)`.
fn transpose_rect_par(src: &[Complex], dst: &mut [Complex], rows: usize, cols: usize) {
    debug_assert_eq!(src.len(), rows * cols);
    debug_assert_eq!(dst.len(), rows * cols);
    const TILE: usize = 16;
    let strip_cols = TILE.min(cols).max(1);
    dst.par_chunks_mut(strip_cols * rows)
        .enumerate()
        .for_each(|(strip_idx, dst_strip)| {
            let c0 = strip_idx * strip_cols;
            let local_cols = dst_strip.len() / rows;
            let mut r0 = 0usize;
            while r0 < rows {
                let r_end = (r0 + TILE).min(rows);
                for lc in 0..local_cols {
                    let c = c0 + lc;
                    let dst_row = lc * rows;
                    for r in r0..r_end {
                        dst_strip[dst_row + r] = src[r * cols + c];
                    }
                }
                r0 = r_end;
            }
        });
}

fn fft_2d_with_scratch(
    grid: &mut [Complex],
    transposed: &mut [Complex],
    width: usize,
    height: usize,
    inverse: bool,
) {
    debug_assert_eq!(grid.len(), width * height);
    debug_assert_eq!(transposed.len(), width * height);
    let plan_row = get_or_build_dft_plan(width);
    let plan_col = if height == width {
        Arc::clone(&plan_row)
    } else {
        get_or_build_dft_plan(height)
    };

    // 1. Parallel row transforms (contiguous, one reusable Bluestein scratch per Rayon thread)
    let row_scratch_len = plan_row.scratch_len();
    grid.par_chunks_exact_mut(width)
        .for_each_init(|| vec![Complex::default(); row_scratch_len], |scratch, row| {
            plan_row.execute(row, scratch, inverse);
        });

    // 2. Parallel transpose -> parallel column transforms -> parallel transpose back
    transpose_rect_par(grid, transposed, height, width);

    let col_scratch_len = plan_col.scratch_len();
    transposed
        .par_chunks_exact_mut(height)
        .for_each_init(|| vec![Complex::default(); col_scratch_len], |scratch, col| {
            plan_col.execute(col, scratch, inverse);
        });

    transpose_rect_par(transposed, grid, width, height);
}

#[cfg(test)]
fn fft_2d(grid: &mut [Complex], width: usize, height: usize, inverse: bool) {
    let mut transposed = vec![Complex::default(); width * height];
    fft_2d_with_scratch(grid, &mut transposed, width, height, inverse);
}

/// Estimate 2D sub-pixel translational shift `(dx, dy)` between two aligned projections `img_a`
/// and `img_b` via **whitened FFT/DFT phase correlation** + 3-point parabolic sub-pixel peak
/// interpolation.
///
/// Sign convention: if `img_b` is shifted by `(+dx, +dy)` pixels relative to `img_a`
/// (`img_b(x, y) ≈ img_a(x - dx, y - dy)`), the returned shift is `(+dx, +dy)`.
pub fn estimate_subpixel_shift_2d(
    img_a: &[f32],
    img_b: &[f32],
    width: usize,
    height: usize,
) -> Result<SubpixelShift2D, String> {
    let Some(expected) = width.checked_mul(height) else {
        return Err(format!(
            "Invalid 2D image dimensions ({width}x{height}): pixel count overflow"
        ));
    };
    if width < 4 || height < 4 || img_a.len() != expected || img_b.len() != expected {
        return Err(format!(
            "Invalid 2D image dimensions ({width}x{height}): len_a={}, len_b={}",
            img_a.len(),
            img_b.len()
        ));
    }

    let mean_finite = |arr: &[f32]| -> f64 {
        let mut s = 0.0_f64;
        let mut c = 0usize;
        for &v in arr {
            if v.is_finite() {
                s += v as f64;
                c += 1;
            }
        }
        if c > 0 {
            s / (c as f64)
        } else {
            0.0
        }
    };

    let mean_a = mean_finite(img_a);
    let mean_b = mean_finite(img_b);

    // Pack both real zero-mean images into a single complex 2D FFT: f_ab = a + i*b
    let mut f_ab: Vec<Complex> = img_a
        .iter()
        .zip(img_b.iter())
        .map(|(&va, &vb)| {
            Complex::new(
                if va.is_finite() { (va as f64) - mean_a } else { 0.0 },
                if vb.is_finite() { (vb as f64) - mean_b } else { 0.0 },
            )
        })
        .collect();

    // Allocate second complex grid once; reuse as transpose scratch for forward FFT and then
    // hold cross-power spectrum while reusing `f_ab` as transpose scratch for the inverse FFT.
    let mut cross = vec![Complex::default(); expected];
    fft_2d_with_scratch(&mut f_ab, &mut cross, width, height, false);

    // Unpack F_a, F_b via exact 2D Hermitian symmetry and form cross-power spectrum F_b * conj(F_a)
    let mut max_mag = 0.0_f64;
    for y in 0..height {
        let my = if y == 0 { 0 } else { height - y };
        let row_y = y * width;
        let row_my = my * width;
        for x in 0..width {
            let mx = if x == 0 { 0 } else { width - x };
            let z = f_ab[row_y + x];
            let zm = f_ab[row_my + mx];
            let fa = Complex::new(0.5 * (z.re + zm.re), 0.5 * (z.im - zm.im));
            let fb = Complex::new(0.5 * (z.im + zm.im), 0.5 * (zm.re - z.re));
            let prod = fb.mul(fa.conj());
            let mag = prod.norm();
            if mag > max_mag {
                max_mag = mag;
            }
            cross[row_y + x] = prod;
        }
    }

    if !max_mag.is_finite() || max_mag <= 1e-18 {
        return Ok(SubpixelShift2D {
            dx: 0.0,
            dy: 0.0,
            peak_correlation: 0.0,
            width,
            height,
        });
    }

    let eps = max_mag * 1e-9;
    for c in &mut cross {
        let inv_denom = 1.0 / (c.norm() + eps);
        c.re *= inv_denom;
        c.im *= inv_denom;
    }

    fft_2d_with_scratch(&mut cross, &mut f_ab, width, height, true);

    // Locate integer peak in real part of phase-correlation surface
    let mut best_x = 0usize;
    let mut best_y = 0usize;
    let mut best_val = f64::NEG_INFINITY;
    for y in 0..height {
        for x in 0..width {
            let v = cross[y * width + x].re;
            if v > best_val {
                best_val = v;
                best_x = x;
                best_y = y;
            }
        }
    }
    if !best_val.is_finite() {
        return Ok(SubpixelShift2D {
            dx: 0.0,
            dy: 0.0,
            peak_correlation: 0.0,
            width,
            height,
        });
    }

    // 3-point parabolic sub-pixel refinement along x and y (with periodic wrap)
    let xm = (best_x + width - 1) % width;
    let xp = (best_x + 1) % width;
    let ym = (best_y + height - 1) % height;
    let yp = (best_y + 1) % height;

    let rx_m = cross[best_y * width + xm].re;
    let rx_0 = cross[best_y * width + best_x].re;
    let rx_p = cross[best_y * width + xp].re;
    let denom_x = rx_m - 2.0 * rx_0 + rx_p;
    let sub_x = if denom_x.abs() > 1e-12 {
        (0.5 * (rx_m - rx_p) / denom_x).clamp(-0.5, 0.5)
    } else {
        0.0
    };

    let ry_m = cross[ym * width + best_x].re;
    let ry_0 = rx_0;
    let ry_p = cross[yp * width + best_x].re;
    let denom_y = ry_m - 2.0 * ry_0 + ry_p;
    let sub_y = if denom_y.abs() > 1e-12 {
        (0.5 * (ry_m - ry_p) / denom_y).clamp(-0.5, 0.5)
    } else {
        0.0
    };

    let signed_x = if best_x > width / 2 {
        (best_x as f64) - (width as f64)
    } else {
        best_x as f64
    };
    let signed_y = if best_y > height / 2 {
        (best_y as f64) - (height as f64)
    } else {
        best_y as f64
    };

    // Convention: F_b * conj(F_a) = exp(-i 2pi (u*dx/W + v*dy/H)) => IFFT peaks at (+dx, +dy)
    Ok(SubpixelShift2D {
        dx: signed_x + sub_x,
        dy: signed_y + sub_y,
        peak_correlation: best_val,
        width,
        height,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_compare_locked_bounds_and_nan_non_overlap() {
        // Cube A has lower range [-5, -1] plus a NaN at index 0
        // Cube B has higher range [-3, +2] plus a NaN at index 1
        // Index 2 is NaN in both
        let a = vec![f32::NAN, -4.0, f32::NAN, -5.0, -3.0, -1.0, -2.0, -2.5];
        let b = vec![1.0, f32::NAN, f32::NAN, -3.0, -1.0, 2.0, 0.0, -0.5];

        let res = compare_cubes(&a, &b, 2, CompareMode::Diff, StretchMode::MinMax, true)
            .expect("compare_cubes should succeed");

        assert!((res.lo_shared - (-5.0)).abs() < 1e-6);
        assert!((res.hi_shared - 2.0).abs() < 1e-6);
        assert_eq!(res.overlap_voxels, 5);
        assert_eq!(res.non_overlap_voxels, 2);
        assert_eq!(res.empty_both_voxels, 1);

        // Strict NaN / 0 preservation for non-overlap & both-empty voxels
        assert!(res.data[0].is_nan());
        assert!(res.data[1].is_nan());
        assert!(res.data[2].is_nan());
        assert_eq!(res.quantized_delta[0], 0);
        assert_eq!(res.quantized_delta[1], 0);
        assert_eq!(res.quantized_delta[2], 0);

        // Locked quantization must preserve empty=0 independently on A and B
        assert_eq!(res.quantized_a[0], 0);
        assert!(res.quantized_b[0] > 0);
        assert!(res.quantized_a[1] > 0);
        assert_eq!(res.quantized_b[1], 0);

        // Valid diffs: b - a = [2, 2, 3, 2, 2]
        assert!((res.data[3] - 2.0).abs() < 1e-6);
        assert!((res.data[5] - 3.0).abs() < 1e-6);
        assert!(res.quantized_delta[5] == 255);
    }

    #[test]
    fn test_compare_log_ratio_and_robust_significance() {
        let a = vec![1.0_f32, 10.0, 100.0, 10.0, 10.0, 10.0, 10.0, 10.0];
        let b = vec![10.0_f32, 100.0, 10.0, 11.0, 9.0, 10.5, 9.5, 25.0];

        let lr = compare_cubes(&a, &b, 2, CompareMode::LogRatio, StretchMode::MinMax, false)
            .expect("log_ratio");
        assert!((lr.data[0] - 1.0).abs() < 1e-5);
        assert!((lr.data[1] - 1.0).abs() < 1e-5);
        assert!((lr.data[2] - (-1.0)).abs() < 1e-5);

        let sig = compare_cubes(
            &a,
            &b,
            2,
            CompareMode::RobustSignificance,
            StretchMode::MinMax,
            false,
        )
        .expect("robust_significance");
        assert!(sig.delta_mad > 0.0 && sig.sigma_mad > 0.0);
        // Strong outlier at index 1 (+90) should have much higher significance than index 3 (+1)
        assert!(
            sig.data[1].abs() > 10.0 * sig.data[3].abs(),
            "expected outlier significance >> core: {} vs {}",
            sig.data[1],
            sig.data[3]
        );
    }

    #[test]
    fn test_subpixel_phase_correlation_shift_2d() {
        let w = 32usize;
        let h = 32usize;
        let true_dx = 2.35_f64;
        let true_dy = -1.65_f64;

        let make_gaussian = |cx: f64, cy: f64| -> Vec<f32> {
            let mut img = vec![0.0_f32; w * h];
            for y in 0..h {
                for x in 0..w {
                    let dx = (x as f64) - cx;
                    let dy = (y as f64) - cy;
                    let g1 = (-((dx * dx + dy * dy) / (2.0 * 2.8 * 2.8))).exp();
                    let dx2 = (x as f64) - (cx - 5.0);
                    let dy2 = (y as f64) - (cy + 4.0);
                    let g2 = 0.6 * (-((dx2 * dx2 + dy2 * dy2) / (2.0 * 1.9 * 1.9))).exp();
                    img[y * w + x] = (g1 + g2) as f32;
                }
            }
            img
        };

        let img_a = make_gaussian(16.0, 16.0);
        let img_b = make_gaussian(16.0 + true_dx, 16.0 + true_dy);

        let est = estimate_subpixel_shift_2d(&img_a, &img_b, w, h).expect("phase corr");
        assert!(
            (est.dx - true_dx).abs() < 0.12,
            "dx mismatch: got {}, expected {}",
            est.dx,
            true_dx
        );
        assert!(
            (est.dy - true_dy).abs() < 0.12,
            "dy mismatch: got {}, expected {}",
            est.dy,
            true_dy
        );
        assert!(est.peak_correlation > 0.1);
    }

    #[test]
    fn test_compare_sparse_floor_exclusion_same_units() {
        // Simulate nH in [-6.0, -1.5] vs HI with 55% sparse hot-halo trace voxels (~ -25.5)
        // plus galactic disk / cool CGM structure in [-7.5, -1.8].
        let n = 512usize;
        let mut nh = Vec::with_capacity(n);
        let mut hi = Vec::with_capacity(n);
        for i in 0..n {
            let frac = (i as f32) / ((n - 1) as f32);
            nh.push(-6.0 + 4.5 * frac);
            if i < 280 {
                // Sparse ionized hot-halo floor voxels that previously dragged lo_shared to -25.5
                hi.push(-25.5 + 0.01 * (i as f32));
            } else {
                let f_fg = ((i - 280) as f32) / ((n - 281) as f32);
                hi.push(-7.5 + 5.7 * f_fg);
            }
        }

        let res = compare_cubes_with_units(
            &nh,
            &hi,
            8,
            CompareMode::Diff,
            StretchMode::ZScale,
            CompareUnitFamily::LogDensity,
            CompareUnitFamily::LogDensity,
        )
        .expect("same-unit compare");

        assert!(res.same_units, "nH and HI share LogDensity unit family");
        assert!(
            (res.lo_a - res.lo_shared).abs() < 1e-6 && (res.lo_b - res.lo_shared).abs() < 1e-6,
            "same-unit fields must lock shared lower bound"
        );
        assert!(
            (res.hi_a - res.hi_shared).abs() < 1e-6 && (res.hi_b - res.hi_shared).abs() < 1e-6,
            "same-unit fields must lock shared upper bound"
        );
        assert!(
            res.lo_shared > -12.0,
            "sparse -25.5 HI floor voxels must NOT pull lo_shared down; got {}",
            res.lo_shared
        );
        // nH must preserve strong contrast (not squashed into 240..255 bright yellow slab)
        let nh_min_q = *res.quantized_a.iter().filter(|&&q| q > 0).min().unwrap();
        let nh_max_q = *res.quantized_a.iter().max().unwrap();
        assert!(
            nh_max_q - nh_min_q >= 120,
            "nH must retain wide contrast under locked foreground bounds, got [{nh_min_q}, {nh_max_q}]"
        );
    }

    #[test]
    fn test_compare_cross_unit_independent_zscale() {
        // Comparing nH (log cm^-3 in [-6.0, -1.5]) vs T (log K in [4.0, 6.5])
        // must NOT lock a single shared [-6.0, 6.5] range that washes out both halves.
        let n = 512usize;
        let mut nh = Vec::with_capacity(n);
        let mut temp = Vec::with_capacity(n);
        for i in 0..n {
            let frac = (i as f32) / ((n - 1) as f32);
            nh.push(-6.0 + 4.5 * frac);
            // Anti-correlated dense cold disk vs diffuse hot halo
            temp.push(6.5 - 2.5 * frac);
        }

        let res = compare_cubes_with_units(
            &nh,
            &temp,
            8,
            CompareMode::Diff,
            StretchMode::ZScale,
            CompareUnitFamily::LogDensity,
            CompareUnitFamily::LogTemperature,
        )
        .expect("cross-unit compare");

        assert!(!res.same_units, "nH vs T have different physical units");
        assert!(
            res.lo_a >= -6.1 && res.hi_a <= -1.4 && res.hi_a > res.lo_a,
            "Field A (nH) should use its own foreground ZScale range, got [{}, {}]",
            res.lo_a,
            res.hi_a
        );
        assert!(
            res.lo_b >= 3.9 && res.hi_b <= 6.6 && res.hi_b > res.lo_b,
            "Field B (T) should use its own foreground ZScale range, got [{}, {}]",
            res.lo_b,
            res.hi_b
        );

        let a_min = *res.quantized_a.iter().filter(|&&q| q > 0).min().unwrap();
        let a_max = *res.quantized_a.iter().max().unwrap();
        let b_min = *res.quantized_b.iter().filter(|&&q| q > 0).min().unwrap();
        let b_max = *res.quantized_b.iter().max().unwrap();
        assert!(
            a_max - a_min >= 200 && b_max - b_min >= 200,
            "Both cross-unit halves must span full contrast: A=[{a_min},{a_max}], B=[{b_min},{b_max}]"
        );
        // Normalized cross-unit diff must capture both negative and positive anti-correlation
        let d_min = *res.quantized_delta.iter().filter(|&&q| q > 0).min().unwrap();
        let d_max = *res.quantized_delta.iter().max().unwrap();
        assert!(
            d_min < 64 && d_max > 192,
            "Cross-unit quantized_delta should span below and above 128, got [{d_min}, {d_max}]"
        );
    }

    #[test]
    fn test_compare_surface_brightness_excludes_zero_floor() {
        let n = 512usize;
        let mut sb_ha = Vec::with_capacity(n);
        let mut sb_ovi = Vec::with_capacity(n);
        for i in 0..n {
            if i < 200 {
                sb_ha.push(0.0);
                sb_ovi.push(0.0);
            } else {
                let f = ((i - 200) as f32) / ((n - 201) as f32);
                sb_ha.push(10.0_f32.powf(-26.0 + 5.0 * f));
                sb_ovi.push(10.0_f32.powf(-27.0 + 4.5 * f));
            }
        }

        let res = compare_cubes_with_units(
            &sb_ha,
            &sb_ovi,
            8,
            CompareMode::Diff,
            StretchMode::ZScale,
            CompareUnitFamily::SurfaceBrightness,
            CompareUnitFamily::SurfaceBrightness,
        )
        .expect("SB same-unit compare");

        assert!(res.same_units);
        // Zero-background voxels map to empty sentinel 0
        assert_eq!(res.quantized_a[0], 0);
        assert_eq!(res.quantized_b[0], 0);
        // Foreground log10 bounds should sit inside [-27.5, -20.5]
        assert!(
            res.lo_shared >= -27.5 && res.hi_shared <= -20.5,
            "expected log10 SB bounds in [-27.5, -20.5], got [{}, {}]",
            res.lo_shared,
            res.hi_shared
        );
        let a_max = *res.quantized_a.iter().max().unwrap();
        let b_max = *res.quantized_b.iter().max().unwrap();
        assert!(a_max >= 240 && b_max >= 180);
    }

    #[test]
    fn test_non_pow2_dft_and_fft2d_match_direct_reference_to_1e11() {
        let direct_dft_1d = |src: &[Complex], inverse: bool| -> Vec<Complex> {
            let n = src.len();
            let sign = if inverse { 1.0 } else { -1.0 };
            let scale = if inverse { 1.0 / (n as f64) } else { 1.0 };
            let mut out = vec![Complex::default(); n];
            for (k, out_k) in out.iter_mut().enumerate() {
                let mut sum = Complex::default();
                let base_ang = sign * 2.0 * PI * (k as f64) / (n as f64);
                for (t, &x) in src.iter().enumerate() {
                    let (s, c) = (base_ang * (t as f64)).sin_cos();
                    sum = sum.add(x.mul(Complex::new(c, s)));
                }
                *out_k = Complex::new(sum.re * scale, sum.im * scale);
            }
            out
        };

        // 1. 1D Bluestein & radix-2 equivalence across primes, odd composites, and even non-pow2
        for &n in &[5usize, 7, 12, 15, 16, 23, 30, 37, 48, 60] {
            let input: Vec<Complex> = (0..n)
                .map(|i| {
                    let f = i as f64;
                    Complex::new((0.43 * f + 0.1).sin(), (0.29 * f - 0.7).cos())
                })
                .collect();

            let mut fwd = input.clone();
            dft_1d(&mut fwd, false);
            let ref_fwd = direct_dft_1d(&input, false);
            let max_fwd_err = fwd
                .iter()
                .zip(ref_fwd.iter())
                .map(|(a, b)| (a.re - b.re).abs().max((a.im - b.im).abs()))
                .fold(0.0_f64, f64::max);
            assert!(
                max_fwd_err < 1e-11,
                "1D DFT forward mismatch for n={n}: max_err={max_fwd_err:.3e}"
            );

            let mut inv = fwd.clone();
            dft_1d(&mut inv, true);
            let ref_inv = direct_dft_1d(&fwd, true);
            let max_inv_err = inv
                .iter()
                .zip(ref_inv.iter())
                .map(|(a, b)| (a.re - b.re).abs().max((a.im - b.im).abs()))
                .fold(0.0_f64, f64::max);
            assert!(
                max_inv_err < 1e-11,
                "1D DFT inverse mismatch for n={n}: max_err={max_inv_err:.3e}"
            );
        }

        // 2. 2D rectangular non-power-of-two FFT equivalence
        for &(w, h) in &[(15usize, 11usize), (12, 20), (17, 16)] {
            let input: Vec<Complex> = (0..(w * h))
                .map(|i| {
                    let f = i as f64;
                    Complex::new((0.17 * f).sin(), (0.31 * f + 0.2).cos())
                })
                .collect();

            let direct_2d = |src: &[Complex], inverse: bool| -> Vec<Complex> {
                let mut tmp = src.to_vec();
                for y in 0..h {
                    let row_res = direct_dft_1d(&tmp[y * w..(y + 1) * w], inverse);
                    tmp[y * w..(y + 1) * w].copy_from_slice(&row_res);
                }
                let mut col = vec![Complex::default(); h];
                for x in 0..w {
                    for y in 0..h {
                        col[y] = tmp[y * w + x];
                    }
                    let col_res = direct_dft_1d(&col, inverse);
                    for y in 0..h {
                        tmp[y * w + x] = col_res[y];
                    }
                }
                tmp
            };

            let mut fwd = input.clone();
            fft_2d(&mut fwd, w, h, false);
            let ref_fwd = direct_2d(&input, false);
            let max_fwd_err = fwd
                .iter()
                .zip(ref_fwd.iter())
                .map(|(a, b)| (a.re - b.re).abs().max((a.im - b.im).abs()))
                .fold(0.0_f64, f64::max);
            assert!(
                max_fwd_err < 1e-11,
                "2D FFT forward mismatch for {w}x{h}: max_err={max_fwd_err:.3e}"
            );

            let mut inv = fwd.clone();
            fft_2d(&mut inv, w, h, true);
            let ref_inv = direct_2d(&fwd, true);
            let max_inv_err = inv
                .iter()
                .zip(ref_inv.iter())
                .map(|(a, b)| (a.re - b.re).abs().max((a.im - b.im).abs()))
                .fold(0.0_f64, f64::max);
            assert!(
                max_inv_err < 1e-11,
                "2D FFT inverse mismatch for {w}x{h}: max_err={max_inv_err:.3e}"
            );
        }

        // 3. End-to-end subpixel phase-correlation shift on prime non-pow2 image (37 x 29)
        let (w, h) = (37usize, 29usize);
        let shift_x = 3.25_f64;
        let shift_y = -2.4_f64;
        let sample_blob = |x: f64, y: f64| -> f32 {
            let b1 = (-((x - 14.0).powi(2) + (y - 11.0).powi(2)) / 10.0).exp();
            let b2 = 0.7 * (-((x - 24.0).powi(2) + (y - 19.0).powi(2)) / 7.5).exp();
            (b1 + b2) as f32
        };
        let mut img_a = vec![0.0_f32; w * h];
        let mut img_b = vec![0.0_f32; w * h];
        for y in 0..h {
            for x in 0..w {
                img_a[y * w + x] = sample_blob(x as f64, y as f64);
                img_b[y * w + x] = sample_blob(x as f64 - shift_x, y as f64 - shift_y);
            }
        }
        let res = estimate_subpixel_shift_2d(&img_a, &img_b, w, h).expect("non-pow2 shift");
        assert!(
            (res.dx - shift_x).abs() < 0.08 && (res.dy - shift_y).abs() < 0.08,
            "expected shift ({shift_x}, {shift_y}), got ({:.4}, {:.4})",
            res.dx,
            res.dy
        );
    }

    #[test]
    fn dft_plan_cache_is_bounded() {
        for n in 2..(2 + MAX_DFT_CACHE_ENTRIES + 32) {
            let _ = get_or_build_dft_plan(n);
            let len = dft_cache().lock().expect("dft cache lock").len();
            assert!(
                len <= MAX_DFT_CACHE_ENTRIES,
                "DFT_CACHE exceeded cap: len={len} > {MAX_DFT_CACHE_ENTRIES} after n={n}"
            );
        }
    }

    #[test]
    fn test_wave101a_compare_golden_parity() {
        let n = 64;
        let mut a = Vec::with_capacity(n);
        let mut b = Vec::with_capacity(n);
        for i in 0..n {
            if i == 3 {
                a.push(f32::NAN);
                b.push(-3.0);
            } else if i == 7 {
                a.push(-2.5);
                b.push(f32::NAN);
            } else {
                let va = -5.0 + 0.08 * (i as f32);
                let vb = va + 0.15 + 0.01 * ((i % 5) as f32);
                a.push(va);
                b.push(vb);
            }
        }
        let res = compare_cubes_with_units(
            &a,
            &b,
            4,
            CompareMode::RobustSignificance,
            StretchMode::MinMax,
            CompareUnitFamily::LogDensity,
            CompareUnitFamily::LogDensity,
        )
        .expect("compare_cubes_with_units");

        assert_eq!(res.overlap_voxels, n - 2);
        assert_eq!(res.non_overlap_voxels, 2);
        assert!(res.data[3].is_nan() && res.data[7].is_nan());
        assert_eq!(res.quantized_delta[3], 0);
        assert_eq!(res.quantized_delta[7], 0);
        // Verify exact RobustSignificance scaling against explicit division
        let denom = res.sigma_mad as f64;
        assert!(denom > 0.0);
        for i in 0..n {
            if a[i].is_finite() && b[i].is_finite() {
                let expected = ((b[i] - a[i]) as f64 / denom) as f32;
                let diff = (res.data[i] as f64 - expected as f64).abs();
                assert!(
                    diff <= 1e-6 * (expected.abs() as f64).max(1.0),
                    "robust significance mismatch at {i}: got={}, expected={expected}",
                    res.data[i]
                );
            }
        }
        // Verify zero-alloc joint_minmax_limits matches minmax_limits on concatenated vec
        let mut concat = a.clone();
        concat.extend_from_slice(&b);
        assert_eq!(
            locked_joint_bounds(&a, &b, StretchMode::MinMax),
            minmax_limits(&concat)
        );
    }

    #[test]
    fn compare_edge_cases_mismatch_empty_nonfinite_and_f32_overflow() {
        // 1. Mismatched lengths return honest Err instead of panicking.
        let err = compare_cubes(&[1.0, 2.0], &[1.0], 2, CompareMode::Diff, StretchMode::MinMax, false)
            .unwrap_err();
        assert!(err.contains("mismatch"), "unexpected error: {err}");
        assert!(compare_cubes_with_units(
            &[1.0, 2.0],
            &[1.0],
            2,
            CompareMode::Diff,
            StretchMode::ZScale,
            CompareUnitFamily::LogDensity,
            CompareUnitFamily::LogTemperature,
        )
        .is_err());
        assert!(estimate_subpixel_shift_2d(&[0.0; 16], &[0.0; 15], 4, 4).is_err());
        assert!(estimate_subpixel_shift_2d(&[0.0; 9], &[0.0; 9], 3, 3).is_err());
        assert!(estimate_subpixel_shift_2d(&[0.0; 16], &[0.0; 16], usize::MAX, 4).is_err());

        // 2. Empty cubes return finite empty results.
        let empty = compare_cubes(&[], &[], 0, CompareMode::RobustSignificance, StretchMode::ZScale, true)
            .expect("empty cubes should succeed");
        assert!(empty.data.is_empty());
        assert!(empty.lo_shared.is_finite() && empty.hi_shared.is_finite());
        assert_eq!((empty.delta_median, empty.delta_mad, empty.sigma_mad), (0.0, 0.0, 0.0));

        // 3. All-NaN / Inf cubes and non-positive linear LogRatio stay finite in summaries.
        let nf_a = [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, -1.0];
        let nf_b = [f32::NAN, 1.0, 0.0, 0.0];
        let res = compare_cubes(&nf_a, &nf_b, 2, CompareMode::LogRatio, StretchMode::ZScale, false)
            .expect("non-finite compare");
        assert!(res.lo_shared.is_finite() && res.hi_shared.is_finite());
        assert!(res.delta_min.is_finite() && res.delta_max.is_finite());
        assert!(res.delta_abs_max.is_finite() && res.delta_abs_max > 0.0);
        assert!(res.delta_median.is_finite() && res.delta_mad.is_finite() && res.sigma_mad.is_finite());
        assert!(res.data.iter().all(|v| v.is_nan()));
        assert!(res.quantized_delta.iter().all(|&q| q == 0));

        // 4. Extreme finite f32 values where vb - va, |d - median|, hi - lo, and 1.4826 * mad overflow f32.
        let big_a = [-3.0e38_f32, -2.0e38, -3.0e38, 3.0e38, -1.0e38, 2.0e38, -3.0e38, 3.0e38];
        let big_b = [3.0e38_f32, 2.0e38, 1.0e38, -3.0e38, 1.0e38, -2.0e38, -3.0e38, 3.0e38];
        let sig = compare_cubes_with_units(
            &big_a,
            &big_b,
            2,
            CompareMode::RobustSignificance,
            StretchMode::MinMax,
            CompareUnitFamily::Velocity,
            CompareUnitFamily::Dimensionless,
        )
        .expect("extreme f32 compare");
        assert_eq!(sig.delta_median, 1.0e38_f32);
        assert_eq!(sig.delta_mad, 3.0e38_f32);
        // 1.4826 * 3.0e38 = 4.4478e38 overflows f32 and saturates public summary field to f32::MAX,
        // while RobustSignificance uses the un-saturated f64 scale internally.
        assert_eq!(sig.sigma_mad, f32::MAX);
        assert!(sig.data.iter().all(|v| v.is_finite()));
        assert!((sig.data[0] - (6.0e38_f64 / (1.4826_f64 * 3.0e38_f64)) as f32).abs() < 1e-4);
        assert!(sig.quantized_delta.iter().any(|&q| q != 0 && q != 128));

        // 4b. Asymmetric median where |d - med| > f32::MAX and 1.4826 * MAD > f32::MAX,
        //     asserting explicit saturation of sigma_mad to f32::MAX and un-clamped f64 significance.
        let mad_a = [0.0_f32, 0.0, 0.0, 0.0];
        let mad_b = [-3.0e38_f32, -3.0e38, 2.0e38, 3.0e38];
        let mad_sig = compare_cubes(
            &mad_a,
            &mad_b,
            2,
            CompareMode::RobustSignificance,
            StretchMode::MinMax,
            false,
        )
        .expect("mad overflow compare");
        let expected_med64 = 0.5_f64 * ((mad_b[1] as f64) + (mad_b[2] as f64));
        let expected_mad64 = (mad_b[2] as f64) - expected_med64;
        assert_eq!(mad_sig.delta_median, expected_med64 as f32);
        assert_eq!(mad_sig.delta_mad, expected_mad64 as f32);
        assert_eq!(mad_sig.sigma_mad, f32::MAX);
        let expected_sig64 = 1.4826_f64 * expected_mad64;
        for (i, &v) in mad_sig.data.iter().enumerate() {
            let want = ((mad_b[i] as f64) / expected_sig64) as f32;
            assert!(
                v.is_finite() && (v - want).abs() < 1e-4,
                "voxel {i}: expected {want}, got {v}"
            );
        }

        // 4c. Single f32-overflowing outlier with MAD == 0 falls back to std_dev across ALL
        //     overlapping voxels (not dropping the outlier) and delta_median saturates cleanly.
        let sp_a = [-3.0e38_f32, 0.0, 0.0, 0.0];
        let sp_b = [3.0e38_f32, 0.0, 0.0, 0.0];
        let sp_sig = compare_cubes(
            &sp_a,
            &sp_b,
            2,
            CompareMode::RobustSignificance,
            StretchMode::MinMax,
            false,
        )
        .expect("sparse overflowing outlier compare");
        assert_eq!((sp_sig.delta_median, sp_sig.delta_mad, sp_sig.sigma_mad), (0.0, 0.0, 0.0));
        let want_outlier = (4.0_f64 / 3.0_f64.sqrt()) as f32;
        assert!(
            sp_sig.data[0].is_finite() && (sp_sig.data[0] - want_outlier).abs() < 1e-4,
            "expected ~{want_outlier}, got {}",
            sp_sig.data[0]
        );
        assert!(sp_sig.data[1..].iter().all(|&v| v == 0.0));
        let all_over = compare_cubes(
            &[-3.0e38_f32; 4],
            &[3.0e38_f32; 4],
            2,
            CompareMode::Diff,
            StretchMode::MinMax,
            false,
        )
        .expect("saturated delta_median compare");
        assert_eq!(all_over.delta_median, f32::MAX);

        // 5. median_in_place avoids f64 overflow on even-length extreme inputs.
        let mut two = [f64::MAX, f64::MAX];
        assert_eq!(median_in_place(&mut two), f64::MAX);

        // 6. All-NaN / constant 2D images return finite zero shift.
        let nan_img = vec![f32::NAN; 16];
        let s = estimate_subpixel_shift_2d(&nan_img, &nan_img, 4, 4).expect("all-nan shift");
        assert_eq!((s.dx, s.dy, s.peak_correlation), (0.0, 0.0, 0.0));
        let const_img = vec![2.5_f32; 16];
        let s2 = estimate_subpixel_shift_2d(&const_img, &const_img, 4, 4).expect("const shift");
        assert_eq!((s2.dx, s2.dy, s2.peak_correlation), (0.0, 0.0, 0.0));
    }
}
