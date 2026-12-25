//! GlueViz-Style Linked Cross-View Brush & Lasso Selection Engine (`selection.rs`).
//!
//! Pure-Rust FP64 + `rayon`-parallel subset predicate evaluator, full boolean set algebra
//! (`Union`, `Intersect`, `Subtract`, `Invert`), exact mass/volume fraction ($f_M, f_V$) &
//! thermodynamic summary statistics, subset-isolated 16-ion LOS column densities, `64^3`/`128^3`
//! `u8` GPU 3D occupancy mask voxelizer, and CSV/JSON exporters.

use crate::ionization::{
    ion_number_density, FixedRedshiftCloudyLut, IonId, IonizationModel, ALL_IONS, NUM_IONS,
};
use crate::raycast::RayCellSample;
use crate::snapshot::GasSnapshot;
use crate::voigt::{
    oversample_factor, synthesize_ion_spectrum_with_k, SynthesisConfig, DEFAULT_B_TURB_KMS,
};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::fmt::Write as _;

const K_B_KEV: f64 = 8.617333262e-8;
const K_B_ERG: f64 = 1.380649e-16;
const PROTON_MASS_G: f64 = 1.67262192369e-24;
const MSUN_G: f64 = 1.98847e33;
const KPC_CM: f64 = 3.085677581491367e21;
const HYDROGEN_MASS_FRAC: f64 = 0.76;
const CS_SQ_KMS_HOT: f64 = ((5.0 / 3.0) * K_B_ERG / (0.60 * PROTON_MASS_G)) * 1e-10;
const CS_SQ_KMS_COLD: f64 = ((5.0 / 3.0) * K_B_ERG / (1.22 * PROTON_MASS_G)) * 1e-10;
const CELL_VOL_KPC3_PER_MSUN_OVER_NH: f64 =
    (MSUN_G * HYDROGEN_MASS_FRAC) / (PROTON_MASS_G * KPC_CM * KPC_CM * KPC_CM);
const RHO_FLOOR_NH: f64 = 1e-40 * HYDROGEN_MASS_FRAC / PROTON_MASS_G;
const CELL_VOL_KPC3_AT_RHO_FLOOR: f64 = MSUN_G / (1e-40 * KPC_CM * KPC_CM * KPC_CM);
const INV_12000: f64 = 1.0 / 1.2e4;
const LN_10: f64 = std::f64::consts::LN_10;

#[inline]
fn exp10_fast(x: f64) -> f64 {
    (x * LN_10).exp()
}

#[inline]
fn pow_two_thirds(x: f64) -> f64 {
    let c = x.cbrt();
    c * c
}

/// Physical gas field supported by composable selection predicates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SelectionField {
    #[serde(alias = "log_nh", alias = "nH", alias = "Log10Nh")]
    Log10Nh,
    #[serde(alias = "log_t", alias = "T", alias = "Log10T")]
    Log10T,
    #[serde(alias = "log_z", alias = "Z", alias = "Log10Z")]
    Log10Z,
    #[serde(alias = "v_r_kms", alias = "vr", alias = "VrKms")]
    VrKms,
    #[serde(alias = "v_los_kms", alias = "vlos", alias = "VlosKms")]
    VlosKms,
    #[serde(alias = "b_ug", alias = "bmag", alias = "BMagUg")]
    BMagUg,
    #[serde(alias = "r_kpc", alias = "radius", alias = "RadiusKpc")]
    RadiusKpc,
    #[serde(alias = "log_pth", alias = "pth", alias = "Log10Pth")]
    Log10Pth,
    #[serde(alias = "log10_k", alias = "log_k", alias = "entropy", alias = "Log10EntropyK")]
    Log10EntropyK,
    #[serde(alias = "Mach")]
    Mach,
}

impl SelectionField {
    /// Evaluate this physical field in FP64 for cell `i` of `snap` using its effective center
    /// and halo bulk velocity.
    #[inline]
    pub fn evaluate_cell(self, snap: &GasSnapshot, i: usize) -> f64 {
        self.evaluate_cell_with_center_and_vbulk(
            snap,
            i,
            snap.effective_center_kpc(),
            snap.bulk_velocity_kms(),
        )
    }

    /// Evaluate this physical field in FP64 for cell `i` of `snap` relative to a pre-resolved
    /// `center` (avoids rescanning `effective_center_kpc()` inside per-cell loops).
    #[inline]
    pub fn evaluate_cell_with_center(self, snap: &GasSnapshot, i: usize, center: [f64; 3]) -> f64 {
        self.evaluate_cell_with_center_and_vbulk(snap, i, center, snap.bulk_velocity_kms())
    }

    /// Evaluate this physical field in FP64 for cell `i` of `snap` relative to a pre-resolved
    /// `center` and systemic bulk velocity `v_bulk` (avoids rescanning inside per-cell loops).
    #[inline]
    pub fn evaluate_cell_with_center_and_vbulk(
        self,
        snap: &GasSnapshot,
        i: usize,
        center: [f64; 3],
        v_bulk: [f64; 3],
    ) -> f64 {
        let nh = (snap.nh_cm3[i] as f64).max(1e-12);
        let t = (snap.temp_k[i] as f64).max(10.0);
        let z = (snap.metallicity_zsun[i] as f64).max(1e-6);
        let [dx, dy, dz] = snap.delta_kpc(
            [
                snap.x_kpc[i] as f64,
                snap.y_kpc[i] as f64,
                snap.z_kpc[i] as f64,
            ],
            center,
        );
        let vx = snap.vx_kms[i] as f64 - v_bulk[0];
        let vy = snap.vy_kms[i] as f64 - v_bulk[1];
        let vz = snap.vz_kms[i] as f64 - v_bulk[2];

        match self {
            Self::Log10Nh => nh.log10(),
            Self::Log10T => t.log10(),
            Self::Log10Z => z.log10(),
            Self::RadiusKpc => (dx * dx + dy * dy + dz * dz).sqrt(),
            Self::VrKms => {
                let r = (dx * dx + dy * dy + dz * dz).sqrt();
                if r.is_finite() && r > 1e-9 {
                    (vx * dx + vy * dy + vz * dz) / r
                } else {
                    0.0
                }
            }
            Self::VlosKms => vz,
            Self::BMagUg => snap.b_mag_ug(i),
            Self::Log10Pth => (nh * t).max(1e-30).log10(),
            Self::Log10EntropyK => {
                let ne = snap.electron_density(i).max(1e-12);
                ((K_B_KEV * t) / pow_two_thirds(ne)).max(1e-12).log10()
            }
            Self::Mach => {
                let cs_sq = if t > 1.5e4 { CS_SQ_KMS_HOT } else { CS_SQ_KMS_COLD };
                let c_s_kms = (cs_sq * t).sqrt();
                let v_mag = (vx * vx + vy * vy + vz * vz).sqrt();
                v_mag / c_s_kms.max(0.1)
            }
        }
    }

    /// Evaluate this physical field in FP64 for a 1D LOS parcel.
    #[inline]
    pub fn evaluate_parcel(self, p: &LosParcelInput) -> f64 {
        match self {
            Self::Log10Nh => p.log_nh,
            Self::Log10T => p.log_t,
            Self::Log10Z => p.log_z,
            Self::VrKms => p.v_r_kms,
            Self::VlosKms => p.v_los_kms,
            Self::BMagUg => p.b_mag_ug,
            Self::RadiusKpc => p.radius_kpc,
            Self::Log10Pth => (p.log_nh.max(-12.0) + p.log_t.max(1.0)).max(-30.0),
            Self::Log10EntropyK => {
                let nh = exp10_fast(p.log_nh).max(1e-12);
                let t = exp10_fast(p.log_t).max(10.0);
                let x_e = if t > 1.2e4 {
                    1.16
                } else {
                    let tr = t * INV_12000;
                    0.05 + 1.11 * tr * tr
                };
                let ne = (nh * x_e).max(1e-12);
                ((K_B_KEV * t) / pow_two_thirds(ne)).max(1e-12).log10()
            }
            Self::Mach => {
                let t = exp10_fast(p.log_t).max(10.0);
                let cs_sq = if t > 1.5e4 { CS_SQ_KMS_HOT } else { CS_SQ_KMS_COLD };
                let c_s_kms = (cs_sq * t).sqrt();
                p.v_los_kms.abs() / c_s_kms.max(0.1)
            }
        }
    }
}

/// Parse a canonical or display ion name (e.g. `"OVI"`, `"O VI"`, `"OVI_1032"`, `"HI 1216"`) into [`IonId`].
pub fn parse_ion_id(raw: &str) -> Option<IonId> {
    let cleaned: String = raw
        .trim()
        .split(['_', ' '])
        .next()
        .unwrap_or("")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_lowercase();
    let compact: String = raw
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphabetic())
        .collect::<String>()
        .to_ascii_lowercase();

    for key in [cleaned.as_str(), compact.as_str()] {
        match key {
            "hi" | "lya" | "lyalpha" => return Some(IonId::HI),
            "oi" => return Some(IonId::OI),
            "mgii" => return Some(IonId::MgII),
            "feii" => return Some(IonId::FeII),
            "siii" => return Some(IonId::SiII),
            "cii" => return Some(IonId::CII),
            "siiii" => return Some(IonId::SiIII),
            "ciii" => return Some(IonId::CIII),
            "siiv" => return Some(IonId::SiIV),
            "civ" => return Some(IonId::CIV),
            "nv" => return Some(IonId::NV),
            "ovi" => return Some(IonId::OVI),
            "neviii" => return Some(IonId::NeVIII),
            "ovii" => return Some(IonId::OVII),
            "oviii" => return Some(IonId::OVIII),
            "fexvii" => return Some(IonId::FeXVII),
            _ => {}
        }
    }
    None
}

/// Composable geometric and physical selection predicate.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SelectionPredicate {
    #[serde(alias = "box2d", alias = "Box2D")]
    Box2D {
        x_field: SelectionField,
        y_field: SelectionField,
        x_min: f64,
        x_max: f64,
        y_min: f64,
        y_max: f64,
    },
    #[serde(alias = "polygon2d", alias = "Polygon2D")]
    Polygon2D {
        x_field: SelectionField,
        y_field: SelectionField,
        vertices: Vec<[f64; 2]>,
    },
    #[serde(alias = "range1d", alias = "Range1D")]
    Range1D {
        field: SelectionField,
        min: f64,
        max: f64,
    },
    #[serde(alias = "ion_threshold", alias = "IonThreshold")]
    IonThreshold {
        ion: String,
        min_log_n: f64,
    },
}

/// Boolean algebra operator for stacking GlueViz-style named subsets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SubsetOp {
    #[default]
    #[serde(alias = "Union")]
    Union,
    #[serde(alias = "Intersect")]
    Intersect,
    #[serde(alias = "Subtract")]
    Subtract,
    #[serde(alias = "Invert")]
    Invert,
}

fn default_subset_color() -> String {
    "#38bdf8".to_string()
}

fn default_enabled() -> bool {
    true
}

/// Named, color-coded subset specification.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubsetSpec {
    pub id: String,
    pub name: String,
    #[serde(default = "default_subset_color")]
    pub color: String,
    #[serde(default)]
    pub predicates: Vec<SelectionPredicate>,
    #[serde(default)]
    pub combine_op: SubsetOp,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
}

/// Input LOS gas parcel for subset-isolated column density evaluation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LosParcelInput {
    pub log_nh: f64,
    pub log_t: f64,
    pub log_z: f64,
    #[serde(default = "default_parcel_dl_kpc")]
    pub dl_kpc: f64,
    #[serde(default)]
    pub v_los_kms: f64,
    #[serde(default)]
    pub v_r_kms: f64,
    #[serde(default)]
    pub b_mag_ug: f64,
    #[serde(default)]
    pub radius_kpc: f64,
}

fn default_parcel_dl_kpc() -> f64 {
    2.5
}

impl LosParcelInput {
    /// Construct a [`LosParcelInput`] from a ray-cast [`RayCellSample`] (and optional snapshot for B-field / radius).
    pub fn from_ray_sample(sample: &RayCellSample, snap: Option<&GasSnapshot>) -> Self {
        let (b_mag_ug, radius_kpc, v_r_kms) = if let Some(s) = snap {
            if sample.cell_index < s.len() {
                let center = s.effective_center_kpc();
                (
                    s.b_mag_ug(sample.cell_index),
                    SelectionField::RadiusKpc.evaluate_cell_with_center(s, sample.cell_index, center),
                    SelectionField::VrKms.evaluate_cell_with_center(s, sample.cell_index, center),
                )
            } else {
                (0.0, sample.s_kpc.abs(), sample.v_los_kms)
            }
        } else {
            (0.0, sample.s_kpc.abs(), sample.v_los_kms)
        };
        Self {
            log_nh: sample.nh_cm3.max(1e-12).log10(),
            log_t: sample.temp_k.max(10.0).log10(),
            log_z: sample.z_zsun.max(1e-6).log10(),
            dl_kpc: sample.dl_kpc.max(1e-6),
            v_los_kms: sample.v_los_kms,
            v_r_kms,
            b_mag_ug,
            radius_kpc,
        }
    }
}

/// Thermodynamic & mass/volume summary of a selected cell subset.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SubsetSummary {
    pub cell_count: usize,
    pub total_cells: usize,
    pub cell_fraction: f64,
    pub mass_fraction: f64,
    pub volume_fraction: f64,
    pub total_mass_msun: f64,
    pub total_volume_kpc3: f64,
    pub mean_log10_nh: Option<f64>,
    pub median_log10_nh: Option<f64>,
    pub mean_log10_t: Option<f64>,
    pub median_log10_t: Option<f64>,
    pub mean_log10_z: Option<f64>,
    pub median_log10_z: Option<f64>,
    pub mean_b_mag_ug: Option<f64>,
    pub median_b_mag_ug: Option<f64>,
    pub mean_v_r_kms: Option<f64>,
    pub median_v_r_kms: Option<f64>,
    /// Axis-aligned 3D bounding box `[xmin, ymin, zmin, xmax, ymax, zmax]` relative to halo center [kpc].
    pub bbox_kpc: Option<[f64; 6]>,
}

/// Per-subset summary entry in [`SubsetEvalResult`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PerSubsetSummary {
    pub id: String,
    pub name: String,
    pub color: String,
    pub combine_op: SubsetOp,
    pub enabled: bool,
    pub summary: SubsetSummary,
}

/// Subset-isolated column density vs total LOS column density for a single ion.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IonColumnContribution {
    pub ion: String,
    pub label: String,
    pub subset_log_n: f64,
    pub total_log_n: f64,
    pub contribution_frac: f64,
}

/// Subset-isolated optical depth and normalized flux profile $F_{\mathrm{subset}}(v) = e^{-\tau_{\mathrm{subset}}(v)}$
/// computed strictly from matched LOS gas cells on the same velocity grid as the total spectrum,
/// preserving exact optical-depth additivity $\tau_{\mathrm{subset}}(v) + \tau_{\mathrm{complement}}(v) = \tau_{\mathrm{total}}(v)$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubsetIonFluxOverlay {
    pub ion: String,
    pub label: String,
    /// Turbulent broadening the overlay was made with [km/s].
    pub b_turb_kms: f64,
    pub velocity_kms: Vec<f64>,
    pub tau_subset: Vec<f64>,
    pub flux_subset: Vec<f64>,
    pub tau_total: Vec<f64>,
    pub flux_total: Vec<f64>,
}

/// Full result of evaluating stacked subsets on a [`GasSnapshot`] and optional active LOS.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubsetEvalResult {
    /// Exact per-cell boolean mask (`len == snap.len()`). Skipped in default JSON API payload for compactness.
    #[serde(skip_serializing)]
    pub selected_mask: Vec<bool>,
    pub combined: SubsetSummary,
    pub per_subset: Vec<PerSubsetSummary>,
    pub ion_contributions: Vec<IonColumnContribution>,
    pub matched_los_indices: Vec<usize>,
    /// Uniformly subsampled 3D positions `[x, y, z]` [kpc relative to center] of selected cells for rapid 3D overlay.
    pub preview_cloud_xyz: Vec<[f32; 3]>,
    /// True when `active_los_opt` was absent/empty and evaluation fell back to a synthetic reference chord.
    #[serde(default)]
    pub los_is_reference: bool,
    /// Per-ion subset-isolated optical depth and normalized flux profiles for spectral overlays
    /// (populated only when explicit LOS parcels were supplied).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub subset_ion_profiles: Vec<SubsetIonFluxOverlay>,
}

/// Compact 3D `u8` GPU occupancy mask volume (`0..=255` occupancy fraction in x-fastest WebGL2 order).
#[derive(Debug, Clone)]
pub struct SubsetMaskVolume {
    pub dim: usize,
    pub half_width_kpc: f64,
    pub center_kpc: [f64; 3],
    pub selected_voxels: usize,
    pub data: Vec<u8>,
}

/// Exact distance-to-segment test for point-on-boundary inclusion.
#[inline]
fn point_on_segment_2d(px: f64, py: f64, a: [f64; 2], b: [f64; 2], eps: f64) -> bool {
    let min_x = a[0].min(b[0]) - eps;
    let max_x = a[0].max(b[0]) + eps;
    let min_y = a[1].min(b[1]) - eps;
    let max_y = a[1].max(b[1]) + eps;
    if px < min_x || px > max_x || py < min_y || py > max_y {
        return false;
    }
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let len2 = dx * dx + dy * dy;
    if len2 <= 1e-24 {
        return (px - a[0]).hypot(py - a[1]) <= eps;
    }
    let cross = ((px - a[0]) * dy - (py - a[1]) * dx).abs();
    let dist = cross / len2.sqrt();
    dist <= eps
}

/// Exact ray-casting point-in-polygon test in 2D with bounding-box fast reject and exact boundary inclusion.
/// Supports arbitrary convex and concave simple polygons.
pub fn point_in_polygon_2d(px: f64, py: f64, vertices: &[[f64; 2]]) -> bool {
    if vertices.len() < 3 || !px.is_finite() || !py.is_finite() {
        return false;
    }
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for &[vx, vy] in vertices {
        if !vx.is_finite() || !vy.is_finite() {
            return false;
        }
        if vx < min_x {
            min_x = vx;
        }
        if vx > max_x {
            max_x = vx;
        }
        if vy < min_y {
            min_y = vy;
        }
        if vy > max_y {
            max_y = vy;
        }
    }
    point_in_polygon_2d_with_bbox(px, py, vertices, [min_x, max_x, min_y, max_y])
}

#[inline]
fn point_in_polygon_2d_with_bbox(
    px: f64,
    py: f64,
    vertices: &[[f64; 2]],
    bbox: [f64; 4],
) -> bool {
    const EPS: f64 = 1e-11;
    if vertices.len() < 3 || !px.is_finite() || !py.is_finite() {
        return false;
    }
    if px < bbox[0] - EPS || px > bbox[1] + EPS || py < bbox[2] - EPS || py > bbox[3] + EPS {
        return false;
    }

    let n = vertices.len();
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let a = vertices[i];
        let b = vertices[j];
        if point_on_segment_2d(px, py, a, b, EPS) {
            return true;
        }
        let crosses = (a[1] > py) != (b[1] > py);
        if crosses {
            let x_int = a[0] + (py - a[1]) * (b[0] - a[0]) / (b[1] - a[1]);
            if px < x_int {
                inside = !inside;
            }
        }
        j = i;
    }
    inside
}

/// Precompiled predicate avoiding redundant bounding-box scans & ion-name parsing inside tight loops.
enum CompiledPredicate<'a> {
    Box2D {
        x_field: SelectionField,
        y_field: SelectionField,
        x_min: f64,
        x_max: f64,
        y_min: f64,
        y_max: f64,
    },
    Polygon2D {
        x_field: SelectionField,
        y_field: SelectionField,
        vertices: &'a [[f64; 2]],
        bbox: [f64; 4],
    },
    Range1D {
        field: SelectionField,
        min: f64,
        max: f64,
    },
    IonThreshold {
        ion: Option<IonId>,
        min_log_n: f64,
    },
}

impl<'a> CompiledPredicate<'a> {
    fn compile(pred: &'a SelectionPredicate) -> Self {
        match pred {
            SelectionPredicate::Box2D {
                x_field,
                y_field,
                x_min,
                x_max,
                y_min,
                y_max,
            } => {
                if x_min.is_finite() && x_max.is_finite() && y_min.is_finite() && y_max.is_finite() {
                    Self::Box2D {
                        x_field: *x_field,
                        y_field: *y_field,
                        x_min: x_min.min(*x_max),
                        x_max: x_min.max(*x_max),
                        y_min: y_min.min(*y_max),
                        y_max: y_min.max(*y_max),
                    }
                } else {
                    Self::Box2D {
                        x_field: *x_field,
                        y_field: *y_field,
                        x_min: f64::NAN,
                        x_max: f64::NAN,
                        y_min: f64::NAN,
                        y_max: f64::NAN,
                    }
                }
            }
            SelectionPredicate::Polygon2D {
                x_field,
                y_field,
                vertices,
            } => {
                let all_finite = vertices.iter().all(|&[vx, vy]| vx.is_finite() && vy.is_finite());
                let mut min_x = f64::INFINITY;
                let mut max_x = f64::NEG_INFINITY;
                let mut min_y = f64::INFINITY;
                let mut max_y = f64::NEG_INFINITY;
                if all_finite {
                    for &[vx, vy] in vertices {
                        if vx < min_x {
                            min_x = vx;
                        }
                        if vx > max_x {
                            max_x = vx;
                        }
                        if vy < min_y {
                            min_y = vy;
                        }
                        if vy > max_y {
                            max_y = vy;
                        }
                    }
                }
                Self::Polygon2D {
                    x_field: *x_field,
                    y_field: *y_field,
                    vertices: if all_finite { vertices.as_slice() } else { &[] },
                    bbox: [min_x, max_x, min_y, max_y],
                }
            }
            SelectionPredicate::Range1D { field, min, max } => {
                if min.is_finite() && max.is_finite() {
                    Self::Range1D {
                        field: *field,
                        min: min.min(*max),
                        max: min.max(*max),
                    }
                } else {
                    Self::Range1D {
                        field: *field,
                        min: f64::NAN,
                        max: f64::NAN,
                    }
                }
            }
            SelectionPredicate::IonThreshold { ion, min_log_n } => Self::IonThreshold {
                ion: parse_ion_id(ion),
                min_log_n: *min_log_n,
            },
        }
    }

    #[inline]
    fn matches_cell(
        &self,
        snap: &GasSnapshot,
        i: usize,
        redshift: f64,
        center: [f64; 3],
        v_bulk: [f64; 3],
    ) -> bool {
        match self {
            Self::Box2D {
                x_field,
                y_field,
                x_min,
                x_max,
                y_min,
                y_max,
            } => {
                let x = x_field.evaluate_cell_with_center_and_vbulk(snap, i, center, v_bulk);
                if !(x >= *x_min && x <= *x_max) {
                    return false;
                }
                let y = y_field.evaluate_cell_with_center_and_vbulk(snap, i, center, v_bulk);
                y >= *y_min && y <= *y_max
            }
            Self::Polygon2D {
                x_field,
                y_field,
                vertices,
                bbox,
            } => {
                let x = x_field.evaluate_cell_with_center_and_vbulk(snap, i, center, v_bulk);
                let y = y_field.evaluate_cell_with_center_and_vbulk(snap, i, center, v_bulk);
                point_in_polygon_2d_with_bbox(x, y, vertices, *bbox)
            }
            Self::Range1D { field, min, max } => {
                let v = field.evaluate_cell_with_center_and_vbulk(snap, i, center, v_bulk);
                v >= *min && v <= *max
            }
            Self::IonThreshold { ion, min_log_n } => {
                let Some(ion_id) = *ion else {
                    return false;
                };
                let nh = (snap.nh_cm3[i] as f64).max(1e-12);
                let t = (snap.temp_k[i] as f64).max(10.0);
                let z = (snap.metallicity_zsun[i] as f64).max(1e-6);
                let n_ion = ion_number_density(ion_id, nh, t, z, redshift);
                let vol_kpc3 = cell_volume_kpc3(
                    snap.mass_msun[i],
                    snap.nh_cm3[i],
                    snap.hsml_kpc[i],
                );
                let diam_kpc = 2.0 * ((3.0 * vol_kpc3) / (4.0 * std::f64::consts::PI)).cbrt();
                let col = n_ion * diam_kpc.max(1e-4) * KPC_CM;
                col > 0.0 && col.log10() >= *min_log_n
            }
        }
    }

    #[inline]
    fn matches_parcel(&self, p: &LosParcelInput, redshift: f64) -> bool {
        match self {
            Self::Box2D {
                x_field,
                y_field,
                x_min,
                x_max,
                y_min,
                y_max,
            } => {
                let x = x_field.evaluate_parcel(p);
                if x < *x_min || x > *x_max {
                    return false;
                }
                let y = y_field.evaluate_parcel(p);
                y >= *y_min && y <= *y_max
            }
            Self::Polygon2D {
                x_field,
                y_field,
                vertices,
                bbox,
            } => {
                let x = x_field.evaluate_parcel(p);
                let y = y_field.evaluate_parcel(p);
                point_in_polygon_2d_with_bbox(x, y, vertices, *bbox)
            }
            Self::Range1D { field, min, max } => {
                let v = field.evaluate_parcel(p);
                v >= *min && v <= *max
            }
            Self::IonThreshold { ion, min_log_n } => {
                let Some(ion_id) = *ion else {
                    return false;
                };
                let nh = exp10_fast(p.log_nh).max(1e-12);
                let t = exp10_fast(p.log_t).max(10.0);
                let z = exp10_fast(p.log_z).max(1e-6);
                let n_ion = ion_number_density(ion_id, nh, t, z, redshift);
                let col = n_ion * p.dl_kpc.max(1e-4) * KPC_CM;
                col > 0.0 && col.log10() >= *min_log_n
            }
        }
    }
}

/// Cell physical volume `V_cell [kpc^3]` from cell mass & hydrogen density, falling back to `(4/3) pi (h/2)^3`.
#[inline]
pub fn cell_volume_kpc3(mass_msun: f32, nh_cm3: f32, hsml_kpc: f32) -> f64 {
    let m = mass_msun as f64;
    let nh = nh_cm3 as f64;
    if m > 0.0 && m.is_finite() && nh > 0.0 && nh.is_finite() {
        let vol_kpc3 = if nh >= RHO_FLOOR_NH {
            (m / nh) * CELL_VOL_KPC3_PER_MSUN_OVER_NH
        } else {
            m * CELL_VOL_KPC3_AT_RHO_FLOOR
        };
        if vol_kpc3.is_finite() && vol_kpc3 > 0.0 {
            return vol_kpc3;
        }
    }
    let r = (hsml_kpc as f64 * 0.5).max(1e-4);
    (4.0 / 3.0) * std::f64::consts::PI * r * r * r
}

/// Combine two boolean masks with a GlueViz [`SubsetOp`].
///
/// - `Union`: `a || b`
/// - `Intersect`: `a && b`
/// - `Subtract`: `a && !b`
/// - `Invert`: `!b` (unary complement of `b`)
pub fn combine_masks(a: &[bool], b: &[bool], op: SubsetOp) -> Vec<bool> {
    let n = a.len().min(b.len());
    (0..n)
        .into_par_iter()
        .map(|i| match op {
            SubsetOp::Union => a[i] || b[i],
            SubsetOp::Intersect => a[i] && b[i],
            SubsetOp::Subtract => a[i] && !b[i],
            SubsetOp::Invert => !b[i],
        })
        .collect()
}

/// Exact boolean complement `¬m` of a selection mask.
pub fn invert_mask(mask: &[bool]) -> Vec<bool> {
    mask.par_iter().map(|&b| !b).collect()
}

/// Apply one stacked subset mask onto the running accumulator mask.
///
/// Semantics:
/// - For the first enabled subset (`acc` is `None`):
///   - `Union` / `Intersect` -> `local`
///   - `Subtract` -> all `false`
///   - `Invert` -> `!local` (if `predicates` non-empty) else all `true`
/// - For subsequent enabled subsets (`acc` is `Some(prev)`):
///   - `Union` -> `prev || local`
///   - `Intersect` -> `prev && local`
///   - `Subtract` -> `prev && !local`
///   - `Invert` -> if `has_predicates` then `prev && !local` else `!prev` (inverts the entire accumulated stack!)
fn stack_mask(acc: Option<&[bool]>, local: &[bool], op: SubsetOp, has_predicates: bool) -> Vec<bool> {
    let n = local.len();
    match acc {
        None => match op {
            SubsetOp::Union | SubsetOp::Intersect => local.to_vec(),
            SubsetOp::Subtract => vec![false; n],
            SubsetOp::Invert => {
                if has_predicates {
                    invert_mask(local)
                } else {
                    vec![true; n]
                }
            }
        },
        Some(prev) => match op {
            SubsetOp::Union => combine_masks(prev, local, SubsetOp::Union),
            SubsetOp::Intersect => combine_masks(prev, local, SubsetOp::Intersect),
            SubsetOp::Subtract => combine_masks(prev, local, SubsetOp::Subtract),
            SubsetOp::Invert => {
                if has_predicates {
                    combine_masks(prev, local, SubsetOp::Subtract)
                } else {
                    invert_mask(prev)
                }
            }
        },
    }
}

fn evaluate_single_subset_cells(snap: &GasSnapshot, spec: &SubsetSpec) -> Vec<bool> {
    let n = snap.len();
    if n == 0 || spec.predicates.is_empty() {
        return vec![false; n];
    }
    let compiled: Vec<CompiledPredicate<'_>> = spec
        .predicates
        .iter()
        .map(CompiledPredicate::compile)
        .collect();
    let z_red = snap.meta.redshift;
    let center = snap.effective_center_kpc();
    let v_bulk = snap.bulk_velocity_kms();
    (0..n)
        .into_par_iter()
        .map(|i| compiled.iter().all(|p| p.matches_cell(snap, i, z_red, center, v_bulk)))
        .collect()
}

fn evaluate_single_subset_parcels(
    parcels: &[LosParcelInput],
    spec: &SubsetSpec,
    redshift: f64,
) -> Vec<bool> {
    let n = parcels.len();
    if n == 0 || spec.predicates.is_empty() {
        return vec![false; n];
    }
    let compiled: Vec<CompiledPredicate<'_>> = spec
        .predicates
        .iter()
        .map(CompiledPredicate::compile)
        .collect();
    (0..n)
        .map(|i| {
            let parcel = &parcels[i];
            compiled.iter().all(|p| p.matches_parcel(parcel, redshift))
        })
        .collect()
}

fn median_sorted(vals: &mut [f64]) -> Option<f64> {
    if vals.is_empty() {
        return None;
    }
    vals.sort_by(|a, b| a.total_cmp(b));
    let mid = vals.len() / 2;
    if vals.len() % 2 == 1 {
        Some(vals[mid])
    } else {
        Some(0.5 * (vals[mid - 1] + vals[mid]))
    }
}

fn summarize_mask(
    snap: &GasSnapshot,
    mask: &[bool],
    total_mass: f64,
    total_vol: f64,
) -> SubsetSummary {
    let n = snap.len();
    if n == 0 || mask.len() != n {
        return SubsetSummary {
            total_cells: n,
            ..Default::default()
        };
    }

    let center = snap.effective_center_kpc();
    let v_bulk = snap.bulk_velocity_kms();

    let selected_indices: Vec<usize> = (0..n)
        .into_par_iter()
        .filter(|&i| mask[i])
        .collect();

    let cell_count = selected_indices.len();
    if cell_count == 0 {
        return SubsetSummary {
            cell_count: 0,
            total_cells: n,
            cell_fraction: 0.0,
            mass_fraction: 0.0,
            volume_fraction: 0.0,
            total_mass_msun: 0.0,
            total_volume_kpc3: 0.0,
            ..Default::default()
        };
    }

    // Parallel reduction for sums and 3D bounding box
    struct Acc {
        mass: f64,
        vol: f64,
        sum_nh: f64,
        sum_t: f64,
        sum_z: f64,
        sum_b: f64,
        sum_vr: f64,
        xmin: f64,
        ymin: f64,
        zmin: f64,
        xmax: f64,
        ymax: f64,
        zmax: f64,
    }

    let acc = selected_indices
        .par_iter()
        .fold(
            || Acc {
                mass: 0.0,
                vol: 0.0,
                sum_nh: 0.0,
                sum_t: 0.0,
                sum_z: 0.0,
                sum_b: 0.0,
                sum_vr: 0.0,
                xmin: f64::INFINITY,
                ymin: f64::INFINITY,
                zmin: f64::INFINITY,
                xmax: f64::NEG_INFINITY,
                ymax: f64::NEG_INFINITY,
                zmax: f64::NEG_INFINITY,
            },
            |mut a, &i| {
                let m = (snap.mass_msun[i] as f64).max(0.0);
                let v = cell_volume_kpc3(snap.mass_msun[i], snap.nh_cm3[i], snap.hsml_kpc[i]);
                let lnh = (snap.nh_cm3[i] as f64).max(1e-12).log10();
                let lt = (snap.temp_k[i] as f64).max(10.0).log10();
                let lz = (snap.metallicity_zsun[i] as f64).max(1e-6).log10();
                let b = snap.b_mag_ug(i);
                let [dx, dy, dz] = snap.delta_kpc(
                    [
                        snap.x_kpc[i] as f64,
                        snap.y_kpc[i] as f64,
                        snap.z_kpc[i] as f64,
                    ],
                    center,
                );
                let r = (dx * dx + dy * dy + dz * dz).sqrt();
                let vx = snap.vx_kms[i] as f64 - v_bulk[0];
                let vy = snap.vy_kms[i] as f64 - v_bulk[1];
                let vz = snap.vz_kms[i] as f64 - v_bulk[2];
                let vr = if r.is_finite() && r > 1e-9 {
                    let raw = (vx * dx + vy * dy + vz * dz) / r;
                    if raw.is_finite() { raw } else { 0.0 }
                } else {
                    0.0
                };
                if m.is_finite() {
                    a.mass += m;
                }
                if v.is_finite() {
                    a.vol += v;
                }
                if lnh.is_finite() {
                    a.sum_nh += lnh;
                }
                if lt.is_finite() {
                    a.sum_t += lt;
                }
                if lz.is_finite() {
                    a.sum_z += lz;
                }
                if b.is_finite() {
                    a.sum_b += b;
                }
                a.sum_vr += vr;
                if dx.is_finite() && dy.is_finite() && dz.is_finite() {
                    a.xmin = a.xmin.min(dx);
                    a.ymin = a.ymin.min(dy);
                    a.zmin = a.zmin.min(dz);
                    a.xmax = a.xmax.max(dx);
                    a.ymax = a.ymax.max(dy);
                    a.zmax = a.zmax.max(dz);
                }
                a
            },
        )
        .reduce(
            || Acc {
                mass: 0.0,
                vol: 0.0,
                sum_nh: 0.0,
                sum_t: 0.0,
                sum_z: 0.0,
                sum_b: 0.0,
                sum_vr: 0.0,
                xmin: f64::INFINITY,
                ymin: f64::INFINITY,
                zmin: f64::INFINITY,
                xmax: f64::NEG_INFINITY,
                ymax: f64::NEG_INFINITY,
                zmax: f64::NEG_INFINITY,
            },
            |a, b| Acc {
                mass: a.mass + b.mass,
                vol: a.vol + b.vol,
                sum_nh: a.sum_nh + b.sum_nh,
                sum_t: a.sum_t + b.sum_t,
                sum_z: a.sum_z + b.sum_z,
                sum_b: a.sum_b + b.sum_b,
                sum_vr: a.sum_vr + b.sum_vr,
                xmin: a.xmin.min(b.xmin),
                ymin: a.ymin.min(b.ymin),
                zmin: a.zmin.min(b.zmin),
                xmax: a.xmax.max(b.xmax),
                ymax: a.ymax.max(b.ymax),
                zmax: a.zmax.max(b.zmax),
            },
        );

    let mut nh_vals: Vec<f64> = Vec::with_capacity(cell_count);
    let mut t_vals: Vec<f64> = Vec::with_capacity(cell_count);
    let mut z_vals: Vec<f64> = Vec::with_capacity(cell_count);
    let mut b_vals: Vec<f64> = Vec::with_capacity(cell_count);
    let mut vr_vals: Vec<f64> = Vec::with_capacity(cell_count);

    for &i in &selected_indices {
        nh_vals.push((snap.nh_cm3[i] as f64).max(1e-12).log10());
        t_vals.push((snap.temp_k[i] as f64).max(10.0).log10());
        z_vals.push((snap.metallicity_zsun[i] as f64).max(1e-6).log10());
        b_vals.push(snap.b_mag_ug(i));
        let [dx, dy, dz] = snap.delta_kpc(
            [
                snap.x_kpc[i] as f64,
                snap.y_kpc[i] as f64,
                snap.z_kpc[i] as f64,
            ],
            center,
        );
        let r = (dx * dx + dy * dy + dz * dz).sqrt();
        let vx = snap.vx_kms[i] as f64 - v_bulk[0];
        let vy = snap.vy_kms[i] as f64 - v_bulk[1];
        let vz = snap.vz_kms[i] as f64 - v_bulk[2];
        let vr = if r.is_finite() && r > 1e-9 {
            let raw = (vx * dx + vy * dy + vz * dz) / r;
            if raw.is_finite() { raw } else { 0.0 }
        } else {
            0.0
        };
        vr_vals.push(vr);
    }

    let inv_cnt = 1.0 / (cell_count as f64);
    let bbox_kpc = if acc.xmin.is_finite() {
        Some([acc.xmin, acc.ymin, acc.zmin, acc.xmax, acc.ymax, acc.zmax])
    } else {
        None
    };

    SubsetSummary {
        cell_count,
        total_cells: n,
        cell_fraction: cell_count as f64 / n as f64,
        mass_fraction: if total_mass > 0.0 {
            (acc.mass / total_mass).clamp(0.0, 1.0)
        } else {
            0.0
        },
        volume_fraction: if total_vol > 0.0 {
            (acc.vol / total_vol).clamp(0.0, 1.0)
        } else {
            0.0
        },
        total_mass_msun: acc.mass,
        total_volume_kpc3: acc.vol,
        mean_log10_nh: Some(acc.sum_nh * inv_cnt),
        median_log10_nh: median_sorted(&mut nh_vals),
        mean_log10_t: Some(acc.sum_t * inv_cnt),
        median_log10_t: median_sorted(&mut t_vals),
        mean_log10_z: Some(acc.sum_z * inv_cnt),
        median_log10_z: median_sorted(&mut z_vals),
        mean_b_mag_ug: Some(acc.sum_b * inv_cnt),
        median_b_mag_ug: median_sorted(&mut b_vals),
        mean_v_r_kms: Some(acc.sum_vr * inv_cnt),
        median_v_r_kms: median_sorted(&mut vr_vals),
        bbox_kpc,
    }
}

/// Build a deterministic representative LOS chord through `snap` when no explicit LOS parcels are provided.
fn synthesize_reference_los(snap: &GasSnapshot) -> Vec<LosParcelInput> {
    let n = snap.len();
    if n == 0 {
        return Vec::new();
    }
    let center = snap.effective_center_kpc();
    let [cx, cy, cz] = center;
    let box_size = if snap.meta.box_size_kpc.is_finite() && snap.meta.box_size_kpc > 0.0 {
        snap.meta.box_size_kpc
    } else {
        2.0
    };
    let hw = (box_size * 0.5).max(1.0);
    let max_b = (hw * 0.7).max(0.05);
    let min_b = 1.0_f64.min(max_b);
    let rvir_quarter = if snap.meta.rvir_kpc.is_finite() {
        snap.meta.rvir_kpc * 0.25
    } else {
        min_b
    };
    let target_b = rvir_quarter.clamp(min_b, max_b);
    let tube_r = (hw * 0.14).max(2.0);
    let tube_r2 = tube_r * tube_r;

    let mut hits: Vec<(f64, usize)> = Vec::new();
    for i in 0..n {
        let dx = snap.x_kpc[i] as f64 - cx - target_b;
        let dy = snap.y_kpc[i] as f64 - cy;
        if dx * dx + dy * dy <= tube_r2 {
            hits.push((snap.z_kpc[i] as f64 - cz, i));
        }
    }
    if hits.is_empty() {
        let step = (n / 128).max(1);
        for i in (0..n).step_by(step).take(128) {
            hits.push((snap.z_kpc[i] as f64 - cz, i));
        }
    }
    hits.sort_by(|a, b| a.0.total_cmp(&b.0));
    if hits.len() > 160 {
        let step = hits.len() as f64 / 160.0;
        let mut thinned = Vec::with_capacity(160);
        for k in 0..160 {
            thinned.push(hits[(k as f64 * step) as usize]);
        }
        hits = thinned;
    }

    let dl_default = (2.0 * hw) / (hits.len().max(1) as f64);
    hits.into_iter()
        .map(|(_, i)| LosParcelInput {
            log_nh: (snap.nh_cm3[i] as f64).max(1e-12).log10(),
            log_t: (snap.temp_k[i] as f64).max(10.0).log10(),
            log_z: (snap.metallicity_zsun[i] as f64).max(1e-6).log10(),
            dl_kpc: dl_default,
            v_los_kms: snap.vz_kms[i] as f64,
            v_r_kms: SelectionField::VrKms.evaluate_cell_with_center(snap, i, center),
            b_mag_ug: snap.b_mag_ug(i),
            radius_kpc: SelectionField::RadiusKpc.evaluate_cell_with_center(snap, i, center),
        })
        .collect()
}

/// Synthesize per-ion subset-isolated optical depth and normalized flux profiles
/// $F_{\mathrm{subset}}(v) = e^{-\tau_{\mathrm{subset}}(v)}$ strictly from matched [`RayCellSample`]
/// segments using the full ray's oversampling factor so that
/// $\tau_{\mathrm{subset}}(v) + \tau_{\mathrm{complement}}(v) = \tau_{\mathrm{total}}(v)$ to machine precision.
pub fn synthesize_subset_ion_profiles(
    samples: &[RayCellSample],
    mask: &[bool],
    vel_window_kms: f64,
    num_pixels: usize,
    b_turb_kms: f64,
) -> Vec<SubsetIonFluxOverlay> {
    let v_win = if vel_window_kms.is_finite() && vel_window_kms > 10.0 {
        vel_window_kms.clamp(50.0, 5000.0)
    } else {
        500.0
    };
    let n_pix = num_pixels.clamp(65, 1025);
    let cfg = SynthesisConfig {
        v_min_kms: -v_win,
        v_max_kms: v_win,
        num_pixels: n_pix,
        resolving_power: None,
        resolving_power_euv: None,
        resolving_power_xray: None,
        lsf: None,
        redshift: 0.0,
        snr: None,
        b_turb_kms,
        noise_seed: 0,
        run_voigt_fit: false,
    }
    .sanitized();

    let subset_samples: Vec<RayCellSample> = samples
        .iter()
        .enumerate()
        .filter(|&(idx, _)| mask.get(idx).copied().unwrap_or(false))
        .map(|(_, s)| s.clone())
        .collect();

    ALL_IONS
        .par_iter()
        .map(|&ion| {
            let spec = ion.spec();
            let k = oversample_factor(ion, samples, &cfg);
            let total = synthesize_ion_spectrum_with_k(ion, samples, &cfg, k);
            let sub = synthesize_ion_spectrum_with_k(ion, &subset_samples, &cfg, k);
            SubsetIonFluxOverlay {
                ion: spec.name.to_string(),
                label: spec.label.to_string(),
                b_turb_kms: cfg.b_turb_kms,
                velocity_kms: total.velocity_kms,
                tau_subset: sub.tau,
                flux_subset: sub.flux_true,
                tau_total: total.tau,
                flux_total: total.flux_true,
            }
        })
        .collect()
}

/// Evaluate stacked GlueViz-style subsets on `snap` (and optional active LOS parcels) in `rayon`-parallel FP64.
pub fn evaluate_subsets(
    snap: &GasSnapshot,
    subsets: &[SubsetSpec],
    active_los_opt: Option<&[LosParcelInput]>,
) -> SubsetEvalResult {
    evaluate_subsets_with_vel_grid(snap, subsets, active_los_opt, 500.0, 201, DEFAULT_B_TURB_KMS)
}

/// Evaluate stacked GlueViz-style subsets on `snap` with an explicit spectral velocity grid
/// `[-vel_window_kms, +vel_window_kms]` and `num_pixels` for subset-isolated flux overlays, which are
/// drawn over a spectrum and must carry the same turbulent broadening `b_turb_kms`.
pub fn evaluate_subsets_with_vel_grid(
    snap: &GasSnapshot,
    subsets: &[SubsetSpec],
    active_los_opt: Option<&[LosParcelInput]>,
    vel_window_kms: f64,
    num_pixels: usize,
    b_turb_kms: f64,
) -> SubsetEvalResult {
    let n = snap.len();

    // Total mass and volume of the entire snapshot (for exact conservation f_M + f_M(!S) == 1.0)
    let (total_mass, total_vol) = (0..n)
        .into_par_iter()
        .map(|i| {
            let m = (snap.mass_msun[i] as f64).max(0.0);
            let v = cell_volume_kpc3(snap.mass_msun[i], snap.nh_cm3[i], snap.hsml_kpc[i]);
            (m, v)
        })
        .reduce(|| (0.0, 0.0), |a, b| (a.0 + b.0, a.1 + b.1));

    let mut per_subset: Vec<PerSubsetSummary> = Vec::with_capacity(subsets.len());
    let mut combined_opt: Option<Vec<bool>> = None;

    for spec in subsets {
        let local_mask = evaluate_single_subset_cells(snap, spec);
        let display_mask = if spec.enabled && spec.combine_op == SubsetOp::Invert && !spec.predicates.is_empty() && combined_opt.is_none() {
            invert_mask(&local_mask)
        } else {
            local_mask.clone()
        };
        let summary = summarize_mask(snap, &display_mask, total_mass, total_vol);
        per_subset.push(PerSubsetSummary {
            id: spec.id.clone(),
            name: spec.name.clone(),
            color: spec.color.clone(),
            combine_op: spec.combine_op,
            enabled: spec.enabled,
            summary,
        });
        if spec.enabled {
            let next = stack_mask(
                combined_opt.as_deref(),
                &local_mask,
                spec.combine_op,
                !spec.predicates.is_empty(),
            );
            combined_opt = Some(next);
        }
    }

    let selected_mask = combined_opt.unwrap_or_else(|| vec![false; n]);
    let combined = summarize_mask(snap, &selected_mask, total_mass, total_vol);

    // Evaluate subset-isolated column densities across all 16 ions on active LOS (or representative chord)
    let has_explicit_los = matches!(active_los_opt, Some(p) if !p.is_empty());
    let los_is_reference = !has_explicit_los;
    let synth_los;
    let los_parcels: &[LosParcelInput] = match active_los_opt {
        Some(p) if !p.is_empty() => p,
        _ => {
            synth_los = synthesize_reference_los(snap);
            &synth_los
        }
    };

    let z_red = snap.meta.redshift;
    let mut los_acc: Option<Vec<bool>> = None;
    for spec in subsets {
        if !spec.enabled {
            continue;
        }
        let local_p = evaluate_single_subset_parcels(los_parcels, spec, z_red);
        let next = stack_mask(
            los_acc.as_deref(),
            &local_p,
            spec.combine_op,
            !spec.predicates.is_empty(),
        );
        los_acc = Some(next);
    }
    let los_mask = los_acc.unwrap_or_else(|| vec![false; los_parcels.len()]);

    let mut total_cols = [0.0_f64; NUM_IONS];
    let mut subset_cols = [0.0_f64; NUM_IONS];
    let mut matched_los_indices = Vec::new();
    let mut ray_samples: Vec<RayCellSample> = Vec::with_capacity(los_parcels.len());
    let mut s_cum_kpc = 0.0_f64;

    let lut = FixedRedshiftCloudyLut::all_ions(z_red, IonizationModel::default());
    for (idx, parcel) in los_parcels.iter().enumerate() {
        let nh = exp10_fast(parcel.log_nh).max(1e-12);
        let t = exp10_fast(parcel.log_t).max(10.0);
        let z = exp10_fast(parcel.log_z).max(1e-6);
        let dl_kpc = parcel.dl_kpc.max(1e-6);
        let dl_cm = dl_kpc * KPC_CM;
        let ion_n = lut.all_16_ion_densities(nh, t, z);
        let matched = los_mask.get(idx).copied().unwrap_or(false);
        if matched {
            matched_los_indices.push(idx);
        }
        for k in 0..NUM_IONS {
            let dcol = ion_n[k] * dl_cm;
            total_cols[k] += dcol;
            if matched {
                subset_cols[k] += dcol;
            }
        }
        ray_samples.push(RayCellSample {
            s_kpc: s_cum_kpc + 0.5 * dl_kpc,
            dl_kpc,
            v_los_kms: parcel.v_los_kms,
            nh_cm3: nh,
            temp_k: t,
            z_zsun: z,
            cell_index: idx,
            ion_densities: ion_n,
        });
        s_cum_kpc += dl_kpc;
    }

    let has_enabled_subset = subsets.iter().any(|s| s.enabled);
    // Only synthesize subset_ion_profiles when explicit LOS parcels matching the displayed ray were supplied.
    // Never return synthetic-chord profiles for hosted/library rays (would violate F_subset >= F_total).
    let subset_ion_profiles =
        if has_enabled_subset && has_explicit_los && !ray_samples.is_empty() {
            synthesize_subset_ion_profiles(&ray_samples, &los_mask, vel_window_kms, num_pixels, b_turb_kms)
        } else {
            Vec::new()
        };

    let ion_contributions: Vec<IonColumnContribution> = ALL_IONS
        .iter()
        .enumerate()
        .map(|(k, &ion)| {
            let spec = ion.spec();
            let tot = total_cols[k];
            let sub = subset_cols[k];
            let frac = if tot > 0.0 {
                (sub / tot).clamp(0.0, 1.0)
            } else {
                0.0
            };
            IonColumnContribution {
                ion: spec.name.to_string(),
                label: spec.label.to_string(),
                subset_log_n: if sub > 0.0 { sub.log10() } else { 0.0 },
                total_log_n: if tot > 0.0 { tot.log10() } else { 0.0 },
                contribution_frac: frac,
            }
        })
        .collect();

    // Uniformly subsampled 3D preview cloud (up to 1500 points) relative to halo center [kpc]
    let preview_cloud_xyz = extract_preview_cloud_xyz(snap, &selected_mask, 1500);

    SubsetEvalResult {
        selected_mask,
        combined,
        per_subset,
        ion_contributions,
        matched_los_indices,
        preview_cloud_xyz,
        los_is_reference,
        subset_ion_profiles,
    }
}

fn extract_preview_cloud_xyz(
    snap: &GasSnapshot,
    mask: &[bool],
    max_points: usize,
) -> Vec<[f32; 3]> {
    let n = snap.len();
    if n == 0 || mask.len() != n || max_points == 0 {
        return Vec::new();
    }
    let selected: Vec<usize> = (0..n).filter(|&i| mask[i]).collect();
    if selected.is_empty() {
        return Vec::new();
    }
    let center = snap.effective_center_kpc();
    let cx = center[0] as f32;
    let cy = center[1] as f32;
    let cz = center[2] as f32;
    let stride = (selected.len() as f64 / max_points as f64).max(1.0);
    let count = selected.len().min(max_points);
    let mut out = Vec::with_capacity(count);
    for k in 0..count {
        let idx = selected[((k as f64) * stride).floor() as usize];
        out.push([
            snap.x_kpc[idx] - cx,
            snap.y_kpc[idx] - cy,
            snap.z_kpc[idx] - cz,
        ]);
    }
    out
}

/// Fast `rayon`-parallel 3D `u8` GPU subset mask volume deposition (`dim` typically `64` or `128`).
///
/// Outputs exact WebGL2 **x-fastest** layout `index = ix + dim * (iy + dim * iz)` with each voxel
/// encoding the local occupancy fraction (`0..=255`, with any non-zero selected voxel `>= 1`).
pub fn voxelize_subset_mask(snap: &GasSnapshot, mask: &[bool], dim: usize) -> SubsetMaskVolume {
    let d = if dim >= 96 { 128 } else if dim <= 64 { dim.clamp(16, 64) } else { 64 };
    let total_vox = d * d * d;
    let center = snap.effective_center_kpc();
    let half_w = snap.effective_half_span_kpc(center);
    let inv_span = (d as f64) / (2.0 * half_w);

    let n = snap.len().min(mask.len());
    if n == 0 {
        return SubsetMaskVolume {
            dim: d,
            half_width_kpc: half_w,
            center_kpc: center,
            selected_voxels: 0,
            data: vec![0u8; total_vox],
        };
    }

    let num_threads = rayon::current_num_threads().max(1);
    let num_chunks = num_threads.min(n.div_ceil(2048).max(1));
    let chunk_len = n.div_ceil(num_chunks);
    let (sel_grid, tot_grid) = (0..num_chunks)
        .into_par_iter()
        .map(|chunk_idx| {
            let start = chunk_idx * chunk_len;
            let end = ((chunk_idx + 1) * chunk_len).min(n);
            let mut sel = vec![0.0_f32; total_vox];
            let mut tot = vec![0.0_f32; total_vox];
            let d_isize = d as isize;
            let d2 = d * d;

            for i in start..end {
                let [dx, dy, dz] = snap.delta_kpc(
                    [
                        snap.x_kpc[i] as f64,
                        snap.y_kpc[i] as f64,
                        snap.z_kpc[i] as f64,
                    ],
                    center,
                );
                let gx = (dx + half_w) * inv_span;
                let gy = (dy + half_w) * inv_span;
                let gz = (dz + half_w) * inv_span;
                if !(gx.is_finite()
                    && gy.is_finite()
                    && gz.is_finite()
                    && gx >= 0.0
                    && gx < d as f64
                    && gy >= 0.0
                    && gy < d as f64
                    && gz >= 0.0
                    && gz < d as f64)
                {
                    continue;
                }
                let ix = gx as isize;
                let iy = gy as isize;
                let iz = gz as isize;
                let is_sel = mask[i];
                let r_vox = ((snap.hsml_kpc[i] as f64) * inv_span * 0.5).round() as isize;
                let rad = r_vox.clamp(0, 1);

                if rad == 0 {
                    let idx = (ix as usize) + d * (iy as usize) + d2 * (iz as usize);
                    tot[idx] += 1.0;
                    if is_sel {
                        sel[idx] += 1.0;
                    }
                } else {
                    let x0 = (ix - rad).max(0);
                    let x1 = (ix + rad).min(d_isize - 1);
                    let y0 = (iy - rad).max(0);
                    let y1 = (iy + rad).min(d_isize - 1);
                    let z0 = (iz - rad).max(0);
                    let z1 = (iz + rad).min(d_isize - 1);
                    for zz in z0..=z1 {
                        let dz = (zz - iz) as f32;
                        let z_off = (zz as usize) * d2;
                        for yy in y0..=y1 {
                            let dy = (yy - iy) as f32;
                            let yz_off = z_off + (yy as usize) * d;
                            for xx in x0..=x1 {
                                let dx = (xx - ix) as f32;
                                let w = 1.0 / (1.0 + dx * dx + dy * dy + dz * dz);
                                let idx = yz_off + (xx as usize);
                                tot[idx] += w;
                                if is_sel {
                                    sel[idx] += w;
                                }
                            }
                        }
                    }
                }
            }
            (sel, tot)
        })
        .reduce_with(|(mut sa, mut ta), (sb, tb)| {
            for idx in 0..total_vox {
                sa[idx] += sb[idx];
                ta[idx] += tb[idx];
            }
            (sa, ta)
        })
        .unwrap_or_else(|| (vec![0.0_f32; total_vox], vec![0.0_f32; total_vox]));

    let mut data = vec![0u8; total_vox];
    let mut selected_voxels = 0usize;
    for idx in 0..total_vox {
        let s = sel_grid[idx];
        if s > 0.0 {
            let t = tot_grid[idx].max(s);
            let frac = (s / t).clamp(0.0, 1.0);
            let q = ((frac * 255.0).round() as u8).max(1);
            data[idx] = q;
            selected_voxels += 1;
        }
    }

    SubsetMaskVolume {
        dim: d,
        half_width_kpc: half_w,
        center_kpc: center,
        selected_voxels,
        data,
    }
}

struct ExportedCellFields {
    radius_kpc: f64,
    log10_nh: f64,
    log10_t: f64,
    log10_z: f64,
    v_r_kms: f64,
    v_los_kms: f64,
    b_mag_ug: f64,
    log10_pth: f64,
    log10_entropy_k: f64,
    mach: f64,
}

#[inline]
fn eval_cell_export_fields(snap: &GasSnapshot, i: usize, center: [f64; 3]) -> ExportedCellFields {
    let dx = snap.x_kpc[i] as f64 - center[0];
    let dy = snap.y_kpc[i] as f64 - center[1];
    let dz = snap.z_kpc[i] as f64 - center[2];
    let vx = snap.vx_kms[i] as f64;
    let vy = snap.vy_kms[i] as f64;
    let vz = snap.vz_kms[i] as f64;
    let nh = (snap.nh_cm3[i] as f64).max(1e-12);
    let t = (snap.temp_k[i] as f64).max(10.0);
    let z = (snap.metallicity_zsun[i] as f64).max(1e-6);
    let radius_kpc = (dx * dx + dy * dy + dz * dz).sqrt();
    let v_r_kms = if radius_kpc > 1e-9 {
        (vx * dx + vy * dy + vz * dz) / radius_kpc
    } else {
        0.0
    };
    let log10_nh = nh.log10();
    let log10_t = t.log10();
    let log10_z = z.log10();
    let log10_pth = (nh * t).max(1e-30).log10();
    let ne = snap.electron_density(i).max(1e-12);
    let log10_entropy_k = ((K_B_KEV * t) / pow_two_thirds(ne)).max(1e-12).log10();
    let cs_sq = if t > 1.5e4 { CS_SQ_KMS_HOT } else { CS_SQ_KMS_COLD };
    let c_s_kms = (cs_sq * t).sqrt();
    let mach = (vx * vx + vy * vy + vz * vz).sqrt() / c_s_kms.max(0.1);
    ExportedCellFields {
        radius_kpc,
        log10_nh,
        log10_t,
        log10_z,
        v_r_kms,
        v_los_kms: vz,
        b_mag_ug: snap.b_mag_ug(i),
        log10_pth,
        log10_entropy_k,
        mach,
    }
}

/// Export selected cells as RFC-4180 CSV with full physical & derived thermodynamic columns.
pub fn export_subset_csv(snap: &GasSnapshot, mask: &[bool], max_rows: usize) -> String {
    let n = snap.len().min(mask.len());
    let limit = max_rows.max(1);
    let mut out = String::with_capacity(limit.min(n).saturating_mul(140) + 160);
    out.push_str(
        "cell_index,x_kpc,y_kpc,z_kpc,radius_kpc,log10_nh,log10_t,log10_z,v_r_kms,v_los_kms,b_mag_ug,log10_pth,log10_entropy_k,mach,mass_msun\n",
    );
    let center = snap.effective_center_kpc();
    let mut written = 0usize;
    for (i, &sel) in mask.iter().enumerate().take(n) {
        if !sel {
            continue;
        }
        let f = eval_cell_export_fields(snap, i, center);
        let _ = writeln!(
            out,
            "{},{:.5},{:.5},{:.5},{:.5},{:.5},{:.5},{:.5},{:.4},{:.4},{:.5},{:.5},{:.5},{:.4},{:.5e}",
            i,
            snap.x_kpc[i],
            snap.y_kpc[i],
            snap.z_kpc[i],
            f.radius_kpc,
            f.log10_nh,
            f.log10_t,
            f.log10_z,
            f.v_r_kms,
            f.v_los_kms,
            f.b_mag_ug,
            f.log10_pth,
            f.log10_entropy_k,
            f.mach,
            snap.mass_msun[i],
        );
        written += 1;
        if written >= limit {
            break;
        }
    }
    out
}

/// Export selected subset KPIs, ion contributions, and sampled cell rows as structured JSON.
pub fn export_subset_json(
    snap: &GasSnapshot,
    eval: &SubsetEvalResult,
    source_label: &str,
    max_rows: usize,
) -> serde_json::Value {
    let n = snap.len().min(eval.selected_mask.len());
    let limit = max_rows.max(1);
    let center = snap.effective_center_kpc();
    let mut rows = Vec::with_capacity(limit.min(n));
    for (i, &sel) in eval.selected_mask.iter().enumerate().take(n) {
        if !sel {
            continue;
        }
        let f = eval_cell_export_fields(snap, i, center);
        rows.push(serde_json::json!({
            "cell_index": i,
            "x_kpc": snap.x_kpc[i],
            "y_kpc": snap.y_kpc[i],
            "z_kpc": snap.z_kpc[i],
            "radius_kpc": f.radius_kpc,
            "log10_nh": f.log10_nh,
            "log10_t": f.log10_t,
            "log10_z": f.log10_z,
            "v_r_kms": f.v_r_kms,
            "v_los_kms": f.v_los_kms,
            "b_mag_ug": f.b_mag_ug,
            "log10_pth": f.log10_pth,
            "log10_entropy_k": f.log10_entropy_k,
            "mach": f.mach,
            "mass_msun": snap.mass_msun[i],
        }));
        if rows.len() >= limit {
            break;
        }
    }
    serde_json::json!({
        "source": source_label,
        "snapshot_name": snap.meta.name,
        "combined": eval.combined,
        "per_subset": eval.per_subset,
        "ion_contributions": eval.ion_contributions,
        "matched_los_indices": eval.matched_los_indices,
        "rows_exported": rows.len(),
        "cells": rows,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::snapshot::{SimFormat, SnapshotMeta};

    fn make_test_snapshot() -> GasSnapshot {
        // 8 cells spanning distinct phase-space & radial regimes with non-uniform masses
        GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "test-selection-halo".to_string(),
                format: SimFormat::Synthetic,
                num_cells: 8,
                redshift: 0.0,
                box_size_kpc: 200.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 100.0,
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
            },
            x_kpc: vec![-50.0, -20.0, -5.0, 5.0, 20.0, 45.0, 60.0, 80.0],
            y_kpc: vec![0.0, 10.0, 0.0, 0.0, -10.0, 15.0, -25.0, 30.0],
            z_kpc: vec![0.0, 0.0, 5.0, -5.0, 15.0, -20.0, 35.0, -40.0],
            vx_kms: vec![-80.0, -40.0, 20.0, 120.0, 200.0, 310.0, -150.0, 40.0],
            vy_kms: vec![0.0, 10.0, 0.0, 0.0, -50.0, 40.0, 20.0, 15.0],
            vz_kms: vec![-30.0, 10.0, 50.0, -90.0, 120.0, -180.0, 60.0, -10.0],
            // log10_nh: [-1, -2, -3, -3.5, -4, -4.5, -5, -5.5]
            nh_cm3: vec![1e-1, 1e-2, 1e-3, 3.162e-4, 1e-4, 3.162e-5, 1e-5, 3.162e-6],
            // log10_t: [3.8, 4.1, 4.7, 5.3, 5.5, 6.1, 6.6, 7.0]
            temp_k: vec![6.31e3, 1.26e4, 5.01e4, 2.0e5, 3.16e5, 1.26e6, 3.98e6, 1.0e7],
            metallicity_zsun: vec![1.5, 0.8, 0.5, 0.4, 0.3, 0.25, 0.2, 0.1],
            hsml_kpc: vec![1.0, 2.0, 4.0, 6.0, 8.0, 12.0, 16.0, 20.0],
            mass_msun: vec![1e6, 2e6, 1.5e6, 1.2e6, 3e6, 2.5e6, 4e6, 5e6],
            x_hi: vec![0.9, 0.2, 1e-3, 1e-5, 1e-6, 1e-7, 1e-8, 1e-9],
            bx_ug: vec![4.0, 2.0, 1.0, 0.8, 0.5, 0.3, 0.2, 0.1],
            by_ug: vec![3.0, 0.0, 0.0, 0.6, 0.0, 0.4, 0.0, 0.0],
            bz_ug: vec![0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        }
    }

    #[test]
    fn test_point_in_polygon_convex_concave_and_boundary() {
        // Convex square [0, 2] x [0, 2]
        let sq = [[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0]];
        assert!(point_in_polygon_2d(1.0, 1.0, &sq));
        assert!(point_in_polygon_2d(0.0, 1.0, &sq), "left boundary should be included");
        assert!(point_in_polygon_2d(2.0, 2.0, &sq), "vertex should be included");
        assert!(!point_in_polygon_2d(2.01, 1.0, &sq));
        assert!(!point_in_polygon_2d(-0.1, 0.5, &sq));

        // Concave L-shape: [0,3]x[0,3] minus top-right [1,3]x[1,3]
        let l_shape = [
            [0.0, 0.0],
            [3.0, 0.0],
            [3.0, 1.0],
            [1.0, 1.0],
            [1.0, 3.0],
            [0.0, 3.0],
        ];
        assert!(point_in_polygon_2d(0.5, 0.5, &l_shape), "lower-left arm");
        assert!(point_in_polygon_2d(2.5, 0.5, &l_shape), "lower-right arm");
        assert!(point_in_polygon_2d(0.5, 2.5, &l_shape), "upper-left arm");
        assert!(point_in_polygon_2d(1.0, 1.0, &l_shape), "concave reflex vertex");
        assert!(point_in_polygon_2d(1.0, 2.0, &l_shape), "inner vertical edge");
        assert!(!point_in_polygon_2d(2.0, 2.0, &l_shape), "concave cutout must be outside");
        assert!(!point_in_polygon_2d(1.5, 2.5, &l_shape), "concave cutout must be outside");
    }

    #[test]
    fn test_box2d_range1d_and_boolean_algebra_de_morgan_laws() {
        let snap = make_test_snapshot();

        // Subset A: Box2D in (log10_nh, log10_t) capturing cells 1, 2, 3, 4 (log_nh in [-4.1, -1.9], log_t in [4.0, 5.6])
        let pred_a = SelectionPredicate::Box2D {
            x_field: SelectionField::Log10Nh,
            y_field: SelectionField::Log10T,
            x_min: -4.1,
            x_max: -1.9,
            y_min: 4.0,
            y_max: 5.6,
        };
        // Subset B: Range1D on log10_t in [5.0, 6.7] capturing cells 3, 4, 5, 6
        let pred_b = SelectionPredicate::Range1D {
            field: SelectionField::Log10T,
            min: 5.0,
            max: 6.7,
        };

        let spec_a = SubsetSpec {
            id: "a".into(),
            name: "A".into(),
            color: "#38bdf8".into(),
            predicates: vec![pred_a.clone()],
            combine_op: SubsetOp::Union,
            enabled: true,
        };
        let spec_b_union = SubsetSpec {
            id: "b".into(),
            name: "B".into(),
            color: "#f59e0b".into(),
            predicates: vec![pred_b.clone()],
            combine_op: SubsetOp::Union,
            enabled: true,
        };
        let spec_b_inter = SubsetSpec {
            combine_op: SubsetOp::Intersect,
            ..spec_b_union.clone()
        };
        let spec_b_sub = SubsetSpec {
            combine_op: SubsetOp::Subtract,
            ..spec_b_union.clone()
        };
        let spec_invert_stack = SubsetSpec {
            id: "inv".into(),
            name: "Invert".into(),
            color: "#f43f5e".into(),
            predicates: vec![],
            combine_op: SubsetOp::Invert,
            enabled: true,
        };

        let res_a = evaluate_subsets(&snap, std::slice::from_ref(&spec_a), None);
        let res_b = evaluate_subsets(&snap, std::slice::from_ref(&spec_b_union), None);
        assert_eq!(res_a.combined.cell_count, 4); // indices 1,2,3,4
        assert_eq!(res_b.combined.cell_count, 4); // indices 3,4,5,6

        // Union: {1,2,3,4} U {3,4,5,6} = {1,2,3,4,5,6} -> 6
        let res_union = evaluate_subsets(&snap, &[spec_a.clone(), spec_b_union.clone()], None);
        assert_eq!(res_union.combined.cell_count, 6);

        // Intersect: {1,2,3,4} ∩ {3,4,5,6} = {3,4} -> 2
        let res_inter = evaluate_subsets(&snap, &[spec_a.clone(), spec_b_inter.clone()], None);
        assert_eq!(res_inter.combined.cell_count, 2);

        // Inclusion-Exclusion: |A U B| = |A| + |B| - |A ∩ B|
        assert_eq!(
            res_union.combined.cell_count,
            res_a.combined.cell_count + res_b.combined.cell_count - res_inter.combined.cell_count
        );

        // Subtract: A \ B = {1,2} -> 2
        let res_sub = evaluate_subsets(&snap, &[spec_a.clone(), spec_b_sub.clone()], None);
        assert_eq!(res_sub.combined.cell_count, 2);
        assert_eq!(
            res_sub.combined.cell_count + res_inter.combined.cell_count,
            res_a.combined.cell_count
        );

        // De Morgan Law #1: ¬(A ∪ B) == (¬A) ∩ (¬B)
        let not_a_union_b = evaluate_subsets(
            &snap,
            &[spec_a.clone(), spec_b_union.clone(), spec_invert_stack.clone()],
            None,
        );
        let spec_not_a = SubsetSpec {
            combine_op: SubsetOp::Invert,
            ..spec_a.clone()
        };
        let not_a_inter_not_b = evaluate_subsets(
            &snap,
            &[spec_not_a.clone(), spec_b_sub.clone()],
            None,
        );
        assert_eq!(not_a_union_b.selected_mask, not_a_inter_not_b.selected_mask);
        assert_eq!(not_a_union_b.combined.cell_count, 2); // indices 0, 7

        // De Morgan Law #2: ¬(A ∩ B) == (¬A) ∪ (¬B)
        let not_a_inter_b = evaluate_subsets(
            &snap,
            &[spec_a.clone(), spec_b_inter.clone(), spec_invert_stack.clone()],
            None,
        );
        let mask_not_a = invert_mask(&res_a.selected_mask);
        let mask_not_b = invert_mask(&res_b.selected_mask);
        let not_a_union_not_b = combine_masks(&mask_not_a, &mask_not_b, SubsetOp::Union);
        assert_eq!(not_a_inter_b.selected_mask, not_a_union_not_b);
        assert_eq!(not_a_inter_b.combined.cell_count, 6);
    }

    #[test]
    fn test_mass_and_volume_fraction_conservation() {
        let snap = GasSnapshot::generate_synthetic_cgm(4_000, 42);
        let warm_hot_pred = SelectionPredicate::Box2D {
            x_field: SelectionField::Log10Nh,
            y_field: SelectionField::Log10T,
            x_min: -5.5,
            x_max: -2.0,
            y_min: 4.7,
            y_max: 6.2,
        };
        let s_pos = SubsetSpec {
            id: "wh".into(),
            name: "Warm-Hot".into(),
            color: "#f59e0b".into(),
            predicates: vec![warm_hot_pred.clone()],
            combine_op: SubsetOp::Union,
            enabled: true,
        };
        let s_neg = SubsetSpec {
            id: "not-wh".into(),
            name: "Complement".into(),
            color: "#38bdf8".into(),
            predicates: vec![warm_hot_pred],
            combine_op: SubsetOp::Invert,
            enabled: true,
        };
        let r_pos = evaluate_subsets(&snap, &[s_pos], None);
        let r_neg = evaluate_subsets(&snap, &[s_neg], None);

        assert_eq!(r_pos.combined.cell_count + r_neg.combined.cell_count, snap.len());
        assert!(
            (r_pos.combined.mass_fraction + r_neg.combined.mass_fraction - 1.0).abs() < 1e-12,
            "f_M(S) + f_M(!S) must equal 1.0 exactly"
        );
        assert!(
            (r_pos.combined.volume_fraction + r_neg.combined.volume_fraction - 1.0).abs() < 1e-12,
            "f_V(S) + f_V(!S) must equal 1.0 exactly"
        );
    }

    #[test]
    fn test_subset_isolated_ion_column_density_summation() {
        let snap = make_test_snapshot();
        // Create 4 LOS parcels: 2 cool (logT ~ 4.1) and 2 warm-hot O VI (logT ~ 5.45)
        let parcels = vec![
            LosParcelInput {
                log_nh: -2.0,
                log_t: 4.1,
                log_z: -0.3,
                dl_kpc: 5.0,
                v_los_kms: -40.0,
                v_r_kms: -40.0,
                b_mag_ug: 1.0,
                radius_kpc: 30.0,
            },
            LosParcelInput {
                log_nh: -2.3,
                log_t: 4.2,
                log_z: -0.3,
                dl_kpc: 6.0,
                v_los_kms: -20.0,
                v_r_kms: -20.0,
                b_mag_ug: 0.8,
                radius_kpc: 45.0,
            },
            LosParcelInput {
                log_nh: -4.0,
                log_t: 5.45,
                log_z: -0.3,
                dl_kpc: 25.0,
                v_los_kms: 80.0,
                v_r_kms: 80.0,
                b_mag_ug: 0.4,
                radius_kpc: 80.0,
            },
            LosParcelInput {
                log_nh: -4.2,
                log_t: 5.5,
                log_z: -0.3,
                dl_kpc: 30.0,
                v_los_kms: 110.0,
                v_r_kms: 110.0,
                b_mag_ug: 0.3,
                radius_kpc: 110.0,
            },
        ];

        let warm_hot = SubsetSpec {
            id: "wh".into(),
            name: "Warm-Hot O VI".into(),
            color: "#f59e0b".into(),
            predicates: vec![SelectionPredicate::Range1D {
                field: SelectionField::Log10T,
                min: 5.0,
                max: 6.0,
            }],
            combine_op: SubsetOp::Union,
            enabled: true,
        };
        let cool = SubsetSpec {
            id: "cool".into(),
            name: "Cool".into(),
            color: "#38bdf8".into(),
            predicates: vec![SelectionPredicate::Range1D {
                field: SelectionField::Log10T,
                min: 3.5,
                max: 4.99,
            }],
            combine_op: SubsetOp::Union,
            enabled: true,
        };

        let r_wh = evaluate_subsets(&snap, &[warm_hot], Some(&parcels));
        let r_cool = evaluate_subsets(&snap, &[cool], Some(&parcels));

        assert_eq!(r_wh.matched_los_indices, vec![2, 3]);
        assert_eq!(r_cool.matched_los_indices, vec![0, 1]);
        assert_eq!(r_wh.ion_contributions.len(), NUM_IONS);

        // For every ion, linear sum of disjoint partitions equals total column (contribution_frac sums to 1.0)
        for (a, b) in r_wh.ion_contributions.iter().zip(r_cool.ion_contributions.iter()) {
            if a.total_log_n > 0.0 {
                assert!(
                    (a.contribution_frac + b.contribution_frac - 1.0).abs() < 1e-10,
                    "ion {} fractions must sum to 1.0: {} + {}",
                    a.ion,
                    a.contribution_frac,
                    b.contribution_frac
                );
            }
        }
        // Warm-hot subset must dominate O VI (> 90%) while cool subset dominates Mg II (> 90%)
        let ovi_wh = r_wh.ion_contributions.iter().find(|c| c.ion == "OVI").unwrap();
        let mgii_cool = r_cool.ion_contributions.iter().find(|c| c.ion == "MgII").unwrap();
        assert!(ovi_wh.contribution_frac > 0.90, "Warm-Hot must dominate O VI: {}", ovi_wh.contribution_frac);
        assert!(mgii_cool.contribution_frac > 0.90, "Cool must dominate Mg II: {}", mgii_cool.contribution_frac);
    }

    #[test]
    fn test_64_cubed_u8_mask_voxelization_and_exports() {
        let snap = GasSnapshot::generate_synthetic_cgm(8_000, 42);
        let spec = SubsetSpec {
            id: "hot".into(),
            name: "Warm-Hot".into(),
            color: "#f59e0b".into(),
            predicates: vec![SelectionPredicate::Range1D {
                field: SelectionField::Log10T,
                min: 5.0,
                max: 7.5,
            }],
            combine_op: SubsetOp::Union,
            enabled: true,
        };
        let eval = evaluate_subsets(&snap, &[spec], None);
        assert!(eval.combined.cell_count > 0);

        let vol = voxelize_subset_mask(&snap, &eval.selected_mask, 64);
        assert_eq!(vol.dim, 64);
        assert_eq!(vol.data.len(), 64 * 64 * 64);
        assert!(vol.selected_voxels > 0);
        assert!(vol.data.iter().any(|&v| v > 0));

        let csv = export_subset_csv(&snap, &eval.selected_mask, 25);
        let lines: Vec<&str> = csv.lines().collect();
        assert_eq!(lines.len(), 26); // header + 25 rows
        assert!(lines[0].starts_with("cell_index,x_kpc,y_kpc,z_kpc"));

        let js = export_subset_json(&snap, &eval, "test-source", 10);
        assert_eq!(js["rows_exported"].as_u64().unwrap(), 10);
        assert_eq!(js["source"].as_str().unwrap(), "test-source");
    }

    #[test]
    fn test_subset_optical_depth_additivity_exact() {
        let snap = make_test_snapshot();
        // Multiphase LOS parcels spanning distinct velocities & temperatures
        let parcels = vec![
            LosParcelInput {
                log_nh: -2.2,
                log_t: 4.15,
                log_z: -0.2,
                dl_kpc: 4.0,
                v_los_kms: -140.0,
                v_r_kms: -140.0,
                b_mag_ug: 1.5,
                radius_kpc: 25.0,
            },
            LosParcelInput {
                log_nh: -3.4,
                log_t: 5.45,
                log_z: -0.3,
                dl_kpc: 12.0,
                v_los_kms: -35.0,
                v_r_kms: -35.0,
                b_mag_ug: 0.6,
                radius_kpc: 45.0,
            },
            LosParcelInput {
                log_nh: -3.6,
                log_t: 5.55,
                log_z: -0.3,
                dl_kpc: 15.0,
                v_los_kms: 45.0,
                v_r_kms: 45.0,
                b_mag_ug: 0.4,
                radius_kpc: 65.0,
            },
            LosParcelInput {
                log_nh: -4.2,
                log_t: 6.3,
                log_z: -0.4,
                dl_kpc: 30.0,
                v_los_kms: 185.0,
                v_r_kms: 185.0,
                b_mag_ug: 0.2,
                radius_kpc: 95.0,
            },
        ];

        // Case 1: Velocity-window brush [-80, +80] km/s (matches parcels 1 & 2) vs its exact complement
        let vel_pred = SelectionPredicate::Range1D {
            field: SelectionField::VlosKms,
            min: -80.0,
            max: 80.0,
        };
        let sub_vel = SubsetSpec {
            id: "v-sub".into(),
            name: "v [-80, +80]".into(),
            color: "#38bdf8".into(),
            predicates: vec![vel_pred.clone()],
            combine_op: SubsetOp::Union,
            enabled: true,
        };
        let sub_vel_comp = SubsetSpec {
            id: "v-comp".into(),
            name: "Complement".into(),
            color: "#f59e0b".into(),
            predicates: vec![vel_pred],
            combine_op: SubsetOp::Invert,
            enabled: true,
        };

        let eval_sub = evaluate_subsets_with_vel_grid(&snap, &[sub_vel], Some(&parcels), 500.0, 201, DEFAULT_B_TURB_KMS);
        let eval_comp =
            evaluate_subsets_with_vel_grid(&snap, &[sub_vel_comp], Some(&parcels), 500.0, 201, DEFAULT_B_TURB_KMS);

        assert_eq!(eval_sub.matched_los_indices, vec![1, 2]);
        assert_eq!(eval_comp.matched_los_indices, vec![0, 3]);
        // The overlay carries the broadening it is asked for, and none by default.
        let mask = [false, true, true, false];
        let samples: Vec<RayCellSample> = parcels
            .iter()
            .enumerate()
            .map(|(i, p)| RayCellSample {
                s_kpc: i as f64,
                dl_kpc: 10.0,
                v_los_kms: p.v_los_kms,
                nh_cm3: 1e-2,
                temp_k: 1e4,
                z_zsun: 1.0,
                cell_index: i,
                ion_densities: [1e-9; NUM_IONS],
            })
            .collect();
        let fe = |b_turb_kms: f64| {
            let all = synthesize_subset_ion_profiles(&samples, &mask, 500.0, 201, b_turb_kms);
            let p = all.into_iter().find(|p| p.ion == IonId::FeII.spec().name).unwrap();
            (p.b_turb_kms, p.flux_total.iter().map(|f| 1.0 - f).sum::<f64>())
        };
        assert!(eval_sub.subset_ion_profiles.iter().all(|p| p.b_turb_kms == DEFAULT_B_TURB_KMS));
        assert_eq!(fe(5.0).0, 5.0);
        assert!(fe(5.0).1 > 1.2 * fe(0.0).1, "{:?} {:?}", fe(5.0), fe(0.0));
        assert_eq!(eval_sub.subset_ion_profiles.len(), NUM_IONS);
        assert_eq!(eval_comp.subset_ion_profiles.len(), NUM_IONS);

        for (p_sub, p_comp) in eval_sub
            .subset_ion_profiles
            .iter()
            .zip(eval_comp.subset_ion_profiles.iter())
        {
            assert_eq!(p_sub.ion, p_comp.ion);
            assert_eq!(p_sub.velocity_kms.len(), 201);
            for idx in 0..p_sub.velocity_kms.len() {
                let tau_sum = p_sub.tau_subset[idx] + p_comp.tau_subset[idx];
                let tau_tot = p_sub.tau_total[idx];
                let err = (tau_sum - tau_tot).abs();
                assert!(
                    err < 1e-12 * (1.0 + tau_tot),
                    "ion {} pixel {} optical-depth additivity violated: {} + {} != {} (err={})",
                    p_sub.ion,
                    idx,
                    p_sub.tau_subset[idx],
                    p_comp.tau_subset[idx],
                    tau_tot,
                    err
                );
                assert!(p_sub.flux_subset[idx] >= 0.0 && p_sub.flux_subset[idx] <= 1.0);
                assert!(p_sub.flux_subset[idx] >= p_sub.flux_total[idx] - 1e-12);
            }
        }

        // Verify O VI subset absorbs strongly near v=0..+45 km/s and recovers to continuum at -350 km/s
        let ovi = eval_sub
            .subset_ion_profiles
            .iter()
            .find(|p| p.ion == "OVI")
            .unwrap();
        let center_idx = 100; // v = 0 km/s
        let far_idx = 30; // v = -350 km/s
        assert!(ovi.tau_subset[center_idx] > 0.01, "OVI should absorb inside brushed window");
        assert!(ovi.flux_subset[center_idx] < 0.99);
        assert!(ovi.flux_subset[far_idx] > 0.999);

        // Case 2: Phase-space Box2D predicate additivity
        let phase_pred = SelectionPredicate::Box2D {
            x_field: SelectionField::Log10Nh,
            y_field: SelectionField::Log10T,
            x_min: -4.0,
            x_max: -3.0,
            y_min: 5.0,
            y_max: 6.0,
        };
        let eval_ph = evaluate_subsets_with_vel_grid(
            &snap,
            &[SubsetSpec {
                id: "ph".into(),
                name: "Warm-Hot".into(),
                color: "#10b981".into(),
                predicates: vec![phase_pred.clone()],
                combine_op: SubsetOp::Union,
                enabled: true,
            }],
            Some(&parcels),
            500.0,
            201,
            DEFAULT_B_TURB_KMS,
        );
        let eval_ph_comp = evaluate_subsets_with_vel_grid(
            &snap,
            &[SubsetSpec {
                id: "ph-c".into(),
                name: "Not Warm-Hot".into(),
                color: "#f43f5e".into(),
                predicates: vec![phase_pred],
                combine_op: SubsetOp::Invert,
                enabled: true,
            }],
            Some(&parcels),
            500.0,
            201,
            DEFAULT_B_TURB_KMS,
        );
        for (a, b) in eval_ph
            .subset_ion_profiles
            .iter()
            .zip(eval_ph_comp.subset_ion_profiles.iter())
        {
            for idx in 0..a.velocity_kms.len() {
                let err = ((a.tau_subset[idx] + b.tau_subset[idx]) - a.tau_total[idx]).abs();
                assert!(err < 1e-12 * (1.0 + a.tau_total[idx]));
            }
        }
    }

    #[test]
    fn reference_chord_omits_subset_ion_profiles_and_flags_los_is_reference() {
        let snap = GasSnapshot::generate_synthetic_cgm(1000, 99);
        let vel_sub = SubsetSpec {
            id: "v-ref".into(),
            name: "HI [-300, -50] km/s".into(),
            color: "#38bdf8".into(),
            predicates: vec![SelectionPredicate::Range1D {
                field: SelectionField::VlosKms,
                min: -300.0,
                max: -50.0,
            }],
            combine_op: SubsetOp::Union,
            enabled: true,
        };

        let eval_no_los = evaluate_subsets_with_vel_grid(
            &snap,
            std::slice::from_ref(&vel_sub),
            None,
            500.0,
            201,
            DEFAULT_B_TURB_KMS,
        );
        assert!(
            eval_no_los.los_is_reference,
            "missing LOS parcels must set los_is_reference = true"
        );
        assert!(
            eval_no_los.subset_ion_profiles.is_empty(),
            "synthetic reference chord must NOT populate subset_ion_profiles"
        );

        let eval_empty_los = evaluate_subsets_with_vel_grid(
            &snap,
            std::slice::from_ref(&vel_sub),
            Some(&[]),
            500.0,
            201,
            DEFAULT_B_TURB_KMS,
        );
        assert!(eval_empty_los.los_is_reference);
        assert!(eval_empty_los.subset_ion_profiles.is_empty());

        let explicit_parcels = vec![LosParcelInput {
            log_nh: -3.5,
            log_t: 5.3,
            log_z: -0.2,
            dl_kpc: 15.0,
            v_los_kms: -120.0,
            v_r_kms: -120.0,
            b_mag_ug: 0.5,
            radius_kpc: 40.0,
        }];
        let eval_explicit = evaluate_subsets_with_vel_grid(
            &snap,
            &[vel_sub],
            Some(&explicit_parcels),
            500.0,
            201,
            DEFAULT_B_TURB_KMS,
        );
        assert!(!eval_explicit.los_is_reference);
        assert_eq!(eval_explicit.subset_ion_profiles.len(), NUM_IONS);
    }

    #[test]
    fn test_voxelize_subset_mask_chunked_parity_with_reference() {
        let snap = GasSnapshot::generate_synthetic_cgm(5_500, 9021);
        let mask: Vec<bool> = (0..snap.len()).map(|i| i % 3 == 0 || snap.temp_k[i] < 1.5e5).collect();
        let dim = 32;
        let opt = voxelize_subset_mask(&snap, &mask, dim);

        // Single-threaded reference implementation
        let d = 32usize;
        let total_vox = d * d * d;
        let center = snap.effective_center_kpc();
        let [cx, cy, cz] = center;
        let half_w = (snap.meta.box_size_kpc * 0.5).max(1e-3);
        let inv_span = (d as f64) / (2.0 * half_w);
        let mut sel = vec![0.0_f32; total_vox];
        let mut tot = vec![0.0_f32; total_vox];
        let d_isize = d as isize;
        let d2 = d * d;

        for i in 0..snap.len() {
            let gx = (snap.x_kpc[i] as f64 - cx + half_w) * inv_span;
            let gy = (snap.y_kpc[i] as f64 - cy + half_w) * inv_span;
            let gz = (snap.z_kpc[i] as f64 - cz + half_w) * inv_span;
            if gx < 0.0 || gx >= d as f64 || gy < 0.0 || gy >= d as f64 || gz < 0.0 || gz >= d as f64 {
                continue;
            }
            let ix = gx as isize;
            let iy = gy as isize;
            let iz = gz as isize;
            let is_sel = mask[i];
            let rad = (((snap.hsml_kpc[i] as f64) * inv_span * 0.5).round() as isize).clamp(0, 1);
            if rad == 0 {
                let idx = (ix as usize) + d * (iy as usize) + d2 * (iz as usize);
                tot[idx] += 1.0;
                if is_sel {
                    sel[idx] += 1.0;
                }
            } else {
                for zz in (iz - rad).max(0)..=(iz + rad).min(d_isize - 1) {
                    let dz = (zz - iz) as f32;
                    for yy in (iy - rad).max(0)..=(iy + rad).min(d_isize - 1) {
                        let dy = (yy - iy) as f32;
                        for xx in (ix - rad).max(0)..=(ix + rad).min(d_isize - 1) {
                            let dx = (xx - ix) as f32;
                            let w = 1.0 / (1.0 + dx * dx + dy * dy + dz * dz);
                            let idx = (xx as usize) + d * (yy as usize) + d2 * (zz as usize);
                            tot[idx] += w;
                            if is_sel {
                                sel[idx] += w;
                            }
                        }
                    }
                }
            }
        }
        let mut ref_data = vec![0u8; total_vox];
        let mut ref_sel_vox = 0usize;
        for idx in 0..total_vox {
            let s = sel[idx];
            if s > 0.0 {
                let t = tot[idx].max(s);
                let frac = (s / t).clamp(0.0, 1.0);
                ref_data[idx] = ((frac * 255.0).round() as u8).max(1);
                ref_sel_vox += 1;
            }
        }

        assert_eq!(opt.dim, d);
        assert_eq!(opt.selected_voxels, ref_sel_vox);
        assert_eq!(opt.data.len(), ref_data.len());
        let max_diff = opt
            .data
            .iter()
            .zip(ref_data.iter())
            .map(|(&a, &b)| a.abs_diff(b))
            .max()
            .unwrap_or(0);
        assert!(
            max_diff <= 1,
            "voxelize_subset_mask quantized voxel diff exceeded 1 LSB: max_diff={max_diff}"
        );
    }

    #[test]
    fn synthesize_reference_los_handles_small_box_and_non_finite_meta() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(32, 42);
        // Simulate ISM preset / small box (box_size_kpc < 2.857 where hw * 0.7 < 1.0)
        snap.meta.box_size_kpc = 1.0;
        snap.meta.rvir_kpc = 0.5;
        let los = synthesize_reference_los(&snap);
        assert!(!los.is_empty(), "small-box snapshot should still produce LOS parcels");
        assert!(los.iter().all(|p| p.dl_kpc.is_finite() && p.dl_kpc > 0.0));

        // Non-finite metadata must not panic in clamp
        snap.meta.box_size_kpc = f64::NAN;
        snap.meta.rvir_kpc = f64::INFINITY;
        let los_nan = synthesize_reference_los(&snap);
        assert!(!los_nan.is_empty());
        assert!(los_nan.iter().all(|p| p.dl_kpc.is_finite() && p.dl_kpc > 0.0));
    }

    #[test]
    fn test_los_parcel_from_ray_sample_with_and_without_snapshot() {
        let snap = GasSnapshot::generate_synthetic_cgm(32, 99);
        let sample = RayCellSample {
            s_kpc: 25.0,
            dl_kpc: 1.5,
            v_los_kms: -42.0,
            nh_cm3: 1.0e-3,
            temp_k: 1.0e5,
            z_zsun: 0.1,
            cell_index: 0,
            ion_densities: [0.0; crate::ionization::NUM_IONS],
        };
        let with_snap = LosParcelInput::from_ray_sample(&sample, Some(&snap));
        assert!((with_snap.log_nh - (-3.0)).abs() < 1e-12);
        assert!((with_snap.log_t - 5.0).abs() < 1e-12);
        assert!((with_snap.log_z - (-1.0)).abs() < 1e-12);
        assert!((with_snap.dl_kpc - 1.5).abs() < 1e-12);
        assert!((with_snap.v_los_kms - (-42.0)).abs() < 1e-12);
        assert!(with_snap.radius_kpc.is_finite() && with_snap.radius_kpc >= 0.0);

        let without_snap = LosParcelInput::from_ray_sample(&sample, None);
        assert_eq!(without_snap.b_mag_ug, 0.0);
        assert_eq!(without_snap.radius_kpc, 25.0);
        assert_eq!(without_snap.v_r_kms, -42.0);
    }

    #[test]
    fn test_wave99d_selection_golden_parity() {
        let snap = GasSnapshot::generate_synthetic_cgm(64, 77);
        let center = snap.effective_center_kpc();
        for i in 0..snap.len() {
            let f = eval_cell_export_fields(&snap, i, center);
            let r_ref = SelectionField::RadiusKpc.evaluate_cell_with_center(&snap, i, center);
            let ent_ref = {
                let t = (snap.temp_k[i] as f64).max(10.0);
                let ne = snap.electron_density(i).max(1e-12);
                ((K_B_KEV * t) / ne.powf(2.0 / 3.0)).max(1e-12).log10()
            };
            let mach_ref = {
                let t = (snap.temp_k[i] as f64).max(10.0);
                let mu = if t > 1.5e4 { 0.60 } else { 1.22 };
                let c_s = ((5.0 / 3.0) * K_B_ERG * t / (mu * PROTON_MASS_G)).sqrt() * 1e-5;
                let vx = snap.vx_kms[i] as f64;
                let vy = snap.vy_kms[i] as f64;
                let vz = snap.vz_kms[i] as f64;
                (vx * vx + vy * vy + vz * vz).sqrt() / c_s.max(0.1)
            };
            assert!((f.radius_kpc - r_ref).abs() <= 1e-12 * r_ref.abs().max(1.0));
            assert!((f.log10_entropy_k - ent_ref).abs() <= 1e-12 * ent_ref.abs().max(1.0));
            assert!((f.mach - mach_ref).abs() <= 1e-12 * mach_ref.abs().max(1.0));

            let vol_opt = cell_volume_kpc3(snap.mass_msun[i], snap.nh_cm3[i], snap.hsml_kpc[i]);
            let rho_cgs = ((snap.nh_cm3[i] as f64) * PROTON_MASS_G) / HYDROGEN_MASS_FRAC;
            let vol_ref = ((snap.mass_msun[i] as f64) * MSUN_G / rho_cgs.max(1e-40))
                / (KPC_CM * KPC_CM * KPC_CM);
            if snap.mass_msun[i] > 0.0 && snap.nh_cm3[i] > 0.0 {
                assert!((vol_opt - vol_ref).abs() <= 1e-12 * vol_ref.abs().max(1.0));
            }
        }

        // Parcel evaluation parity <= 1e-12
        for (log_nh, log_t) in [(-4.2, 5.8), (-1.5, 3.8), (-6.0, 6.9), (-13.0, 0.5)] {
            let p = LosParcelInput {
                log_nh,
                log_t,
                log_z: -0.7,
                v_los_kms: 85.0,
                v_r_kms: -30.0,
                radius_kpc: 40.0,
                dl_kpc: 1.2,
                b_mag_ug: 1.1,
            };
            let nh_ref = 10.0_f64.powf(log_nh).max(1e-12);
            let t_ref = 10.0_f64.powf(log_t).max(10.0);
            let pth_ref = (nh_ref * t_ref).max(1e-30).log10();
            let pth_opt = SelectionField::Log10Pth.evaluate_parcel(&p);
            assert!((pth_opt - pth_ref).abs() <= 1e-12 * pth_ref.abs().max(1.0));

            let x_e = if t_ref > 1.2e4 {
                1.16
            } else {
                0.05 + 1.11 * (t_ref / 1.2e4).powi(2)
            };
            let ne_ref = (nh_ref * x_e).max(1e-12);
            let ent_ref = ((K_B_KEV * t_ref) / ne_ref.powf(2.0 / 3.0)).max(1e-12).log10();
            let ent_opt = SelectionField::Log10EntropyK.evaluate_parcel(&p);
            assert!((ent_opt - ent_ref).abs() <= 1e-12 * ent_ref.abs().max(1.0));

            let mu = if t_ref > 1.5e4 { 0.60 } else { 1.22 };
            let cs_ref = ((5.0 / 3.0) * K_B_ERG * t_ref / (mu * PROTON_MASS_G)).sqrt() * 1e-5;
            let mach_ref = p.v_los_kms.abs() / cs_ref.max(0.1);
            let mach_opt = SelectionField::Mach.evaluate_parcel(&p);
            assert!((mach_opt - mach_ref).abs() <= 1e-12 * mach_ref.abs().max(1.0));
        }
    }

    #[test]
    fn voxelize_subset_mask_ignores_nan_coordinates() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(4)).unwrap();
        snap.x_kpc[0] = f32::NAN;
        snap.y_kpc[0] = 0.0;
        snap.z_kpc[0] = 0.0;
        let mask = vec![true, false, false, false];
        let vol = voxelize_subset_mask(&snap, &mask, 16);
        assert_eq!(vol.data[0], 0, "NaN coordinate must not map into voxel (0, 0, 0)");
        assert_eq!(vol.selected_voxels, 0);
    }

    #[test]
    fn selection_fields_invariant_under_bulk_velocity_boost() {
        let mut base = GasSnapshot::load_preset("demo-cgm", Some(6)).unwrap();
        let pts = [
            ([20.0_f32, 0.0, 0.0], [100.0_f32, 0.0, 0.0]),
            ([-20.0, 0.0, 0.0], [-100.0, 0.0, 0.0]),
            ([0.0, 20.0, 0.0], [0.0, 100.0, 0.0]),
            ([0.0, -20.0, 0.0], [0.0, -100.0, 0.0]),
            ([0.0, 0.0, 20.0], [0.0, 0.0, 100.0]),
            ([0.0, 0.0, -20.0], [0.0, 0.0, -100.0]),
        ];
        for (i, (p, v)) in pts.iter().enumerate() {
            base.x_kpc[i] = p[0];
            base.y_kpc[i] = p[1];
            base.z_kpc[i] = p[2];
            base.vx_kms[i] = v[0];
            base.vy_kms[i] = v[1];
            base.vz_kms[i] = v[2];
            base.mass_msun[i] = 1.0e6;
            base.temp_k[i] = 1.0e5;
        }
        let mut boosted = base.clone();
        for i in 0..boosted.len() {
            boosted.vx_kms[i] += 250.0;
            boosted.vy_kms[i] -= 150.0;
            boosted.vz_kms[i] += 80.0;
        }
        for i in 0..base.len() {
            let vr0 = SelectionField::VrKms.evaluate_cell(&base, i);
            let vr1 = SelectionField::VrKms.evaluate_cell(&boosted, i);
            assert!((vr0 - vr1).abs() < 1e-6, "cell {i} VrKms mismatch: {vr0} vs {vr1}");
            let m0 = SelectionField::Mach.evaluate_cell(&base, i);
            let m1 = SelectionField::Mach.evaluate_cell(&boosted, i);
            assert!((m0 - m1).abs() < 1e-6, "cell {i} Mach mismatch: {m0} vs {m1}");
        }
        let mask = vec![true; 6];
        let s0 = summarize_mask(&base, &mask, 6.0e6, 6.0);
        let s1 = summarize_mask(&boosted, &mask, 6.0e6, 6.0);
        assert!((s0.mean_v_r_kms.unwrap() - s1.mean_v_r_kms.unwrap()).abs() < 1e-6);
    }
}
