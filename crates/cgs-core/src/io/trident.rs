//! Pure-Rust `yt` / `Trident` LightRay Importer (Wave 33).
//!
//! Converts extracted `yt` / `Trident` `.h5` LightRay sightlines (or JSON payloads) directly into
//! [`RayCastResult`], honoring any pre-computed Trident ion number densities (`H_p0_number_density`,
//! `O_p5_number_density`, `Mg_p1_number_density`, etc.) while computing any remaining ions in the
//! canonical 16-ion set via CGS's selectable CLOUDY equilibrium grids (`c17-fg11` / `c23-fg20`).
//!
//! The resulting [`RayCastResult`] feeds straight into `synthesize_all_16_ions(...)`,
//! Multi-Instrument LSF overlay, Curve-of-Growth, Velocity XCorr, and the $T / b_{\rm nt}$ Thermometer.

use crate::ionization::{FixedRedshiftCloudyLut, IonId, IonizationModel, NUM_IONS};
use crate::raycast::{LosSample, MultiMessengerIntegrals, RayCastResult, RayCellSample, MAX_LOS_SAMPLES};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

const KPC_TO_CM: f64 = 3.085677581491367e21;
const KPC_TO_PC: f64 = 1000.0;
const SIGMA_T_CM2: f64 = 6.6524587321e-25;
const K_B_ERG_K: f64 = 1.380649e-16;
const ME_C2_ERG: f64 = 8.1871057769e-7;
const C_CMS: f64 = 2.99792458e10;
const T_CMB_K: f64 = 2.72548;
const RM_PREFACTOR: f64 = 0.8119;

/// Normalized `yt` / `Trident` LightRay JSON payload emitted by `scripts/tng_catalog_bridge.py --extract-lightray`
/// or supplied directly via `POST /api/trident/load-lightray`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TridentLightRayPayload {
    #[serde(default)]
    pub source_path: String,
    #[serde(default)]
    pub layout: String,
    #[serde(default)]
    pub redshift: f64,
    #[serde(default)]
    pub total_length_kpc: Option<f64>,
    /// Segment path lengths along the ray [kpc].
    pub dl_kpc: Vec<f64>,
    /// Optional cumulative ray path positions [kpc] (computed from `dl_kpc` if omitted).
    #[serde(default)]
    pub s_kpc: Option<Vec<f64>>,
    /// Hydrogen number density `n_H` [cm^-3] per parcel.
    pub nh_cm3: Vec<f64>,
    /// Gas temperature `T` [K] per parcel.
    pub temp_k: Vec<f64>,
    /// Metallicity `Z / Z_sun` per parcel (defaults to 0.3 Zsun if empty).
    #[serde(default)]
    pub z_zsun: Vec<f64>,
    /// Line-of-sight velocity `v_los` [km/s] per parcel (defaults to 0.0 if empty).
    #[serde(default)]
    pub v_los_kms: Vec<f64>,
    /// Optional neutral hydrogen fraction `x_HI = n_HI / n_H` per parcel.
    #[serde(default)]
    pub x_hi: Option<Vec<f64>>,
    /// Optional free electron number density `n_e` [cm^-3] per parcel.
    #[serde(default)]
    pub ne_cm3: Option<Vec<f64>>,
    /// Optional line-of-sight magnetic field `B_los` [uG] per parcel.
    #[serde(default)]
    pub b_los_ug: Option<Vec<f64>>,
    /// Optional pre-computed ion number densities [cm^-3] keyed by Trident field name
    /// (e.g. `H_p0_number_density`, `O_p5_number_density`, `C_p3_number_density`) or CGS ion name (`HI`, `OVI`).
    #[serde(default)]
    pub precomputed_ions: BTreeMap<String, Vec<f64>>,
}

fn strip_matching_quotes(s: &str) -> Option<&str> {
    let trimmed = s.trim();
    if let Some(inner) = trimmed
        .strip_prefix('\'')
        .and_then(|rest| rest.strip_suffix('\''))
    {
        if inner.contains('\'') {
            return None;
        }
        return Some(inner.trim());
    }
    if let Some(inner) = trimmed
        .strip_prefix('"')
        .and_then(|rest| rest.strip_suffix('"'))
    {
        if inner.contains('"') {
            return None;
        }
        return Some(inner.trim());
    }
    if trimmed.contains('\'') || trimmed.contains('"') {
        return None;
    }
    Some(trimmed)
}

fn unwrap_trident_field_name(field_name: &str) -> Option<&str> {
    let trimmed = field_name.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Strip yt tuple-style prefix like `('gas', 'O_p5_number_density')`.
    if let Some(inner) = trimmed.strip_prefix('(').and_then(|s| s.strip_suffix(')')) {
        let mut parts = inner.split(',');
        let field_type = strip_matching_quotes(parts.next()?)?;
        let field = strip_matching_quotes(parts.next()?)?;
        if parts.next().is_some()
            || field_type.is_empty()
            || field.is_empty()
            || field.contains('/')
        {
            return None;
        }
        return Some(field);
    }
    // Strip path-style prefix like `gas/O_p5_number_density` or `grid/Ne_p7_number_density`.
    let unquoted = strip_matching_quotes(trimmed).unwrap_or(trimmed);
    let last = unquoted.rsplit('/').next()?;
    let base = strip_matching_quotes(last)?;
    if base.is_empty() {
        return None;
    }
    Some(base)
}

fn trident_field_priority(field_name: &str) -> u8 {
    let Some(base) = unwrap_trident_field_name(field_name) else {
        return 0;
    };
    let lower = base.to_ascii_lowercase();
    if lower.ends_with("_number_density") {
        2
    } else if lower.ends_with("_density") {
        1
    } else {
        0
    }
}

#[inline]
fn add_finite(acc: &mut f64, delta: f64, overflow_count: &mut usize) {
    if delta.is_finite() {
        let next = *acc + delta;
        if next.is_finite() {
            *acc = next;
            return;
        }
    }
    *overflow_count += 1;
}

fn build_auto_s_kpc(dl_kpc: &[f64], overflow_count: &mut usize) -> Vec<f64> {
    let mut acc = 0.0_f64;
    let mut out = Vec::with_capacity(dl_kpc.len());
    for &dl in dl_kpc {
        let dl_pos = if dl.is_finite() && dl > 0.0 { dl } else { 0.0 };
        let center = acc + 0.5 * dl_pos;
        let next_acc = acc + dl_pos;
        if center.is_finite() && next_acc.is_finite() {
            out.push(center);
            acc = next_acc;
        } else {
            out.push(acc);
            *overflow_count += 1;
        }
    }
    out
}

/// Map a Trident / yt ion field name or canonical CGS ion name to [`IonId`].
pub fn map_trident_ion_field(field_name: &str) -> Option<IonId> {
    let base = unwrap_trident_field_name(field_name)?;
    let lower = base.to_ascii_lowercase();
    let stripped = lower
        .strip_suffix("_number_density")
        .or_else(|| lower.strip_suffix("_density"))
        .unwrap_or(&lower);

    match stripped {
        "h_p0" | "hi" | "h_i" | "h1" => Some(IonId::HI),
        "o_p0" | "oi" | "o_i" | "o1" => Some(IonId::OI),
        "mg_p1" | "mgii" | "mg_ii" | "mg2" => Some(IonId::MgII),
        "fe_p1" | "feii" | "fe_ii" | "fe2" => Some(IonId::FeII),
        "si_p1" | "siii" | "si_ii" | "si2" => Some(IonId::SiII),
        "c_p1" | "cii" | "c_ii" | "c2" => Some(IonId::CII),
        "si_p2" | "siiii" | "si_iii" | "si3" => Some(IonId::SiIII),
        "c_p2" | "ciii" | "c_iii" | "c3" => Some(IonId::CIII),
        "si_p3" | "siiv" | "si_iv" | "si4" => Some(IonId::SiIV),
        "c_p3" | "civ" | "c_iv" | "c4" => Some(IonId::CIV),
        "n_p4" | "nv" | "n_v" | "n5" => Some(IonId::NV),
        "o_p5" | "ovi" | "o_vi" | "o6" => Some(IonId::OVI),
        "ne_p7" | "neviii" | "ne_viii" | "ne8" => Some(IonId::NeVIII),
        "o_p6" | "ovii" | "o_vii" | "o7" => Some(IonId::OVII),
        "o_p7" | "oviii" | "o_viii" | "o8" => Some(IonId::OVIII),
        "fe_p16" | "fexvii" | "fe_xvii" | "fe17" => Some(IonId::FeXVII),
        _ => None,
    }
}

/// Parse a JSON string into [`TridentLightRayPayload`].
pub fn parse_trident_lightray_json(raw: &str) -> Result<TridentLightRayPayload, String> {
    serde_json::from_str::<TridentLightRayPayload>(raw)
        .map_err(|e| format!("Failed to parse Trident LightRay JSON: {e}"))
}

/// Convert a [`TridentLightRayPayload`] into a [`RayCastResult`] ready for exact 16-ion Voigt
/// synthesis, Multi-Instrument LSF overlay, CoG, XCorr, and $T / b_{\rm nt}$ Thermometer.
///
/// Pre-computed ion number densities in `payload.precomputed_ions` (and `x_hi * nh_cm3` for HI
/// when `H_p0_number_density` is absent) are honored verbatim; any remaining ions are populated
/// via `FixedRedshiftCloudyLut::all_ions(z, ionization_model)`.
pub fn trident_lightray_to_raycast(
    payload: &TridentLightRayPayload,
    ionization_model: IonizationModel,
) -> Result<RayCastResult, String> {
    let t0 = Instant::now();
    let n = payload.dl_kpc.len();
    if n == 0 {
        return Err("Trident LightRay contains 0 parcels (dl_kpc is empty)".to_string());
    }
    if payload.nh_cm3.len() != n {
        return Err(format!(
            "Trident LightRay length mismatch: dl_kpc has {n} entries but nh_cm3 has {}",
            payload.nh_cm3.len()
        ));
    }
    if payload.temp_k.len() != n {
        return Err(format!(
            "Trident LightRay length mismatch: dl_kpc has {n} entries but temp_k has {}",
            payload.temp_k.len()
        ));
    }
    if !payload.z_zsun.is_empty() && payload.z_zsun.len() != n {
        return Err(format!(
            "Trident LightRay length mismatch: dl_kpc has {n} entries but z_zsun has {}",
            payload.z_zsun.len()
        ));
    }
    if !payload.v_los_kms.is_empty() && payload.v_los_kms.len() != n {
        return Err(format!(
            "Trident LightRay length mismatch: dl_kpc has {n} entries but v_los_kms has {}",
            payload.v_los_kms.len()
        ));
    }

    let mut warnings = Vec::new();
    let mut overflow_count = 0_usize;

    if let Some(total_len) = payload.total_length_kpc {
        if !total_len.is_finite() || total_len < 0.0 {
            warnings.push(format!(
                "Ignoring non-finite or negative total_length_kpc metadata ({total_len}); using integrated sum(dl_kpc)"
            ));
        }
    }

    // Build monotonically increasing s_kpc parcel centers
    let s_kpc_vec: Vec<f64> = match &payload.s_kpc {
        Some(sv) if sv.len() == n => sv.clone(),
        Some(sv) => {
            warnings.push(format!(
                "Ignoring s_kpc due to length mismatch: expected {n}, got {}; recomputing cumulative coordinates from dl_kpc",
                sv.len()
            ));
            build_auto_s_kpc(&payload.dl_kpc, &mut overflow_count)
        }
        None => build_auto_s_kpc(&payload.dl_kpc, &mut overflow_count),
    };

    // Map precomputed ion columns to canonical IonId indices (preferring `*_number_density`).
    let mut precomputed_entries: [Option<(&str, u8, &[f64])>; NUM_IONS] = [None; NUM_IONS];
    for (field_name, values) in &payload.precomputed_ions {
        let Some(ion) = map_trident_ion_field(field_name) else {
            warnings.push(format!(
                "Ignoring unknown precomputed ion field '{field_name}'"
            ));
            continue;
        };
        if values.len() != n {
            warnings.push(format!(
                "Ignoring precomputed ion field '{field_name}' due to length mismatch: expected {n}, got {}",
                values.len()
            ));
            continue;
        }
        let priority = trident_field_priority(field_name);
        let slot = &mut precomputed_entries[ion.index()];
        match *slot {
            None => *slot = Some((field_name.as_str(), priority, values.as_slice())),
            Some((prev_name, prev_prio, _)) if priority > prev_prio => {
                warnings.push(format!(
                    "Precomputed ion field '{field_name}' overrides duplicate alias '{prev_name}' for {ion:?}"
                ));
                *slot = Some((field_name.as_str(), priority, values.as_slice()));
            }
            Some((prev_name, _, _)) => {
                warnings.push(format!(
                    "Ignoring duplicate precomputed ion field '{field_name}' for {ion:?} (keeping '{prev_name}')"
                ));
            }
        }
    }
    let precomputed_by_ion: [Option<&[f64]>; NUM_IONS] =
        precomputed_entries.map(|entry| entry.map(|(_, _, slice)| slice));

    let z_red = if payload.redshift.is_finite() && payload.redshift >= 0.0 {
        if payload.redshift == 0.0 {
            0.0
        } else {
            payload.redshift
        }
    } else {
        warnings.push(format!(
            "Sanitized invalid redshift ({}) to 0.0",
            payload.redshift
        ));
        0.0
    };
    let x_hi_slice = match payload.x_hi.as_deref() {
        Some(v) if v.len() == n => Some(v),
        Some(v) => {
            warnings.push(format!(
                "Ignoring x_hi due to length mismatch: expected {n}, got {}",
                v.len()
            ));
            None
        }
        None => None,
    };
    let ne_slice = match payload.ne_cm3.as_deref() {
        Some(v) if v.len() == n => Some(v),
        Some(v) => {
            warnings.push(format!(
                "Ignoring ne_cm3 due to length mismatch: expected {n}, got {}",
                v.len()
            ));
            None
        }
        None => None,
    };
    let b_los_slice = match payload.b_los_ug.as_deref() {
        Some(v) if v.len() == n => Some(v),
        Some(v) => {
            warnings.push(format!(
                "Ignoring b_los_ug due to length mismatch: expected {n}, got {}",
                v.len()
            ));
            None
        }
        None => None,
    };
    let has_bfield = b_los_slice.is_some();

    let lut = FixedRedshiftCloudyLut::all_ions(z_red, ionization_model);
    let bad_dl_count = AtomicUsize::new(0);
    let bad_s_count = AtomicUsize::new(0);
    let bad_nh_count = AtomicUsize::new(0);
    let bad_temp_count = AtomicUsize::new(0);
    let bad_z_met_count = AtomicUsize::new(0);
    let bad_v_los_count = AtomicUsize::new(0);
    let bad_x_hi_count = AtomicUsize::new(0);
    let clamped_x_hi_count = AtomicUsize::new(0);
    let bad_precomputed_count = AtomicUsize::new(0);
    let bad_ion_out_count = AtomicUsize::new(0);

    // Compute per-parcel RayCellSample in parallel using rayon
    let samples: Vec<RayCellSample> = (0..n)
        .into_par_iter()
        .map(|i| {
            let dl_raw = payload.dl_kpc[i];
            let dl_kpc = if dl_raw.is_finite() && dl_raw > 0.0 {
                dl_raw
            } else {
                if !dl_raw.is_finite() || dl_raw < 0.0 {
                    bad_dl_count.fetch_add(1, Ordering::Relaxed);
                }
                0.0
            };
            let s_kpc = if s_kpc_vec[i].is_finite() {
                s_kpc_vec[i]
            } else {
                bad_s_count.fetch_add(1, Ordering::Relaxed);
                0.0
            };
            let nh = payload.nh_cm3[i];
            let nh_cm3 = if nh.is_finite() && nh > 0.0 {
                nh
            } else {
                bad_nh_count.fetch_add(1, Ordering::Relaxed);
                1e-12
            };
            let temp = payload.temp_k[i];
            let temp_k = if temp.is_finite() && temp > 1.0 {
                temp
            } else {
                bad_temp_count.fetch_add(1, Ordering::Relaxed);
                1.0e4
            };
            let z_met = match payload.z_zsun.get(i).copied() {
                Some(v) if v.is_finite() && v >= 0.0 => v,
                Some(_) => {
                    bad_z_met_count.fetch_add(1, Ordering::Relaxed);
                    0.3
                }
                None => 0.3,
            };
            let v_los_kms = match payload.v_los_kms.get(i).copied() {
                Some(v) if v.is_finite() => v,
                Some(_) => {
                    bad_v_los_count.fetch_add(1, Ordering::Relaxed);
                    0.0
                }
                None => 0.0,
            };

            let mut ion_densities = lut.all_16_ion_densities(nh_cm3, temp_k, z_met);
            for density in &mut ion_densities {
                if !density.is_finite() || *density < 0.0 {
                    bad_ion_out_count.fetch_add(1, Ordering::Relaxed);
                    *density = 0.0;
                }
            }

            // Honor x_hi for HI when explicitly provided (and no H_p0_number_density overrides it)
            if let Some(xhi_arr) = x_hi_slice {
                let xhi = xhi_arr[i];
                if xhi.is_finite() && xhi >= 0.0 {
                    if xhi > 1.0 {
                        clamped_x_hi_count.fetch_add(1, Ordering::Relaxed);
                    }
                    let hi_density = nh_cm3 * xhi.clamp(0.0, 1.0);
                    ion_densities[IonId::HI.index()] = if hi_density.is_finite() {
                        hi_density
                    } else {
                        bad_ion_out_count.fetch_add(1, Ordering::Relaxed);
                        0.0
                    };
                } else {
                    bad_x_hi_count.fetch_add(1, Ordering::Relaxed);
                }
            }

            // Override with any pre-computed Trident ion number densities
            for (ion_idx, maybe_col) in precomputed_by_ion.iter().enumerate() {
                if let Some(col) = maybe_col {
                    let val = col[i];
                    if val.is_finite() && val >= 0.0 {
                        ion_densities[ion_idx] = val;
                    } else {
                        bad_precomputed_count.fetch_add(1, Ordering::Relaxed);
                    }
                }
            }

            RayCellSample {
                s_kpc,
                dl_kpc,
                v_los_kms,
                nh_cm3,
                temp_k,
                z_zsun: z_met,
                cell_index: i,
                ion_densities,
            }
        })
        .collect();

    for (count, msg) in [
        (bad_dl_count.load(Ordering::Relaxed), "non-finite or negative dl_kpc value(s) to 0.0"),
        (bad_s_count.load(Ordering::Relaxed), "non-finite s_kpc value(s) to 0.0"),
        (bad_nh_count.load(Ordering::Relaxed), "non-finite or non-positive nh_cm3 value(s) to 1e-12"),
        (bad_temp_count.load(Ordering::Relaxed), "non-finite or <=1 K temp_k value(s) to 1e4 K"),
        (bad_z_met_count.load(Ordering::Relaxed), "non-finite or negative z_zsun value(s) to 0.3"),
        (bad_v_los_count.load(Ordering::Relaxed), "non-finite v_los_kms value(s) to 0.0"),
        (bad_x_hi_count.load(Ordering::Relaxed), "non-finite or negative x_hi value(s) (fell back to ionization model)"),
        (clamped_x_hi_count.load(Ordering::Relaxed), "x_hi value(s) > 1.0 clamped to 1.0"),
        (bad_precomputed_count.load(Ordering::Relaxed), "non-finite or negative precomputed ion value(s) (fell back)"),
        (bad_ion_out_count.load(Ordering::Relaxed), "non-finite or negative computed ion density value(s) to 0.0"),
    ] {
        if count > 0 {
            warnings.push(format!("Sanitized {count} {msg}"));
        }
    }

    // Integrate exact FP64 column densities and multi-messenger observables along path order
    let inv_1pz = 1.0 / (1.0 + z_red);
    let inv_1pz2 = inv_1pz * inv_1pz;
    let tsz_prefactor = (SIGMA_T_CM2 / ME_C2_ERG) * K_B_ERG_K;
    let ksz_prefactor = -(SIGMA_T_CM2 / C_CMS) * 1.0e5;

    let mut column_densities_cm2 = [0.0_f64; NUM_IONS];
    let mut total_nh_cm2 = 0.0_f64;
    let mut dm_acc = 0.0_f64;
    let mut rm_acc = 0.0_f64;
    let mut y_acc = 0.0_f64;
    let mut ksz_b_acc = 0.0_f64;
    let mut path_length_kpc = 0.0_f64;
    let mut bad_ne_count = 0_usize;
    let mut bad_b_count = 0_usize;
    let mut cum_mm: Vec<(f64, f64, f64)> = Vec::with_capacity(n);

    for (i, sample) in samples.iter().enumerate() {
        let dl_kpc = sample.dl_kpc;
        let dl_cm = dl_kpc * KPC_TO_CM;
        let dl_pc = dl_kpc * KPC_TO_PC;
        add_finite(&mut path_length_kpc, dl_kpc, &mut overflow_count);
        add_finite(&mut total_nh_cm2, sample.nh_cm3 * dl_cm, &mut overflow_count);
        for (ion_idx, col) in column_densities_cm2.iter_mut().enumerate() {
            add_finite(col, sample.ion_densities[ion_idx] * dl_cm, &mut overflow_count);
        }

        // Electron density: explicit ne_cm3, or inferred from (1 - x_HI) * n_H * 1.16 (He contribution)
        let ne = if let Some(ne_arr) = ne_slice {
            let v = ne_arr[i];
            if v.is_finite() && v >= 0.0 {
                v
            } else {
                bad_ne_count += 1;
                0.0
            }
        } else {
            let n_hi = sample.ion_densities[IonId::HI.index()].min(sample.nh_cm3);
            let x_ion = (1.0 - n_hi / sample.nh_cm3.max(1e-30)).clamp(0.0, 1.0);
            let inferred = sample.nh_cm3 * x_ion * 1.16;
            if inferred.is_finite() && inferred >= 0.0 {
                inferred
            } else {
                overflow_count += 1;
                0.0
            }
        };

        add_finite(&mut dm_acc, ne * inv_1pz * dl_pc, &mut overflow_count);
        if let Some(b_arr) = b_los_slice {
            let b_par = b_arr[i];
            if b_par.is_finite() {
                add_finite(
                    &mut rm_acc,
                    RM_PREFACTOR * ne * b_par * inv_1pz2 * dl_pc,
                    &mut overflow_count,
                );
            } else {
                bad_b_count += 1;
            }
        }
        add_finite(
            &mut y_acc,
            tsz_prefactor * ne * sample.temp_k.max(0.0) * dl_cm,
            &mut overflow_count,
        );
        add_finite(
            &mut ksz_b_acc,
            ksz_prefactor * ne * sample.v_los_kms * dl_cm,
            &mut overflow_count,
        );
        cum_mm.push((dm_acc, rm_acc, y_acc));
    }

    if bad_ne_count > 0 {
        warnings.push(format!(
            "Sanitized {bad_ne_count} non-finite or negative ne_cm3 value(s) to 0.0"
        ));
    }
    if bad_b_count > 0 {
        warnings.push(format!(
            "Skipped {bad_b_count} non-finite b_los_ug value(s)"
        ));
    }
    if path_length_kpc == 0.0 {
        warnings.push(
            "Trident LightRay has zero positive finite path length (total dl_kpc == 0)".to_string(),
        );
    }

    let s_center = if let Some(first) = samples.first() {
        let last = samples.last().unwrap_or(first);
        let sum = first.s_kpc + last.s_kpc;
        if sum.is_finite() {
            0.5 * sum
        } else {
            0.5 * first.s_kpc + 0.5 * last.s_kpc
        }
    } else {
        0.0
    };
    let los_profile = build_trident_los_profile(&samples, &cum_mm, s_center, MAX_LOS_SAMPLES);

    let ksz_dt_uk_raw = ksz_b_acc * T_CMB_K * 1.0e6;
    let ksz_dt_uk = if ksz_dt_uk_raw.is_finite() {
        ksz_dt_uk_raw
    } else {
        overflow_count += 1;
        0.0
    };
    if overflow_count > 0 {
        warnings.push(format!(
            "Skipped {overflow_count} overflowing non-finite integral or coordinate update(s)"
        ));
    }

    let multi_messenger = MultiMessengerIntegrals {
        dm_pc_cm3: dm_acc,
        rm_rad_m2: rm_acc,
        compton_y: y_acc,
        ksz_b: ksz_b_acc,
        ksz_dt_uk,
        has_bfield,
        path_length_kpc,
        covered_path_kpc: path_length_kpc,
    };

    Ok(RayCastResult {
        samples,
        los_profile,
        column_densities_cm2,
        total_nh_cm2,
        multi_messenger,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        truncated: false,
        warnings,
        estimator: crate::kernel_ray::EstimatorRecord {
            id: "imported_light_ray".to_string(),
            reason: "the path elements come from the imported file".to_string(),
            gas_kernel: None,
        },
    })
}

fn build_trident_los_profile(
    samples: &[RayCellSample],
    cum_mm: &[(f64, f64, f64)],
    s_center_kpc: f64,
    max_samples: usize,
) -> Vec<LosSample> {
    if samples.is_empty() || max_samples == 0 {
        return Vec::new();
    }
    let to_los = |i: usize| -> LosSample {
        let s = &samples[i];
        let cum = cum_mm.get(i).copied().unwrap_or((0.0, 0.0, 0.0));
        let delta_s = s.s_kpc - s_center_kpc;
        LosSample {
            s_kpc: if delta_s.is_finite() { delta_s } else { 0.0 },
            log_nh: s.nh_cm3.max(1e-30).log10(),
            log_t: s.temp_k.max(1.0).log10(),
            log_z: s.z_zsun.max(1e-10).log10(),
            v_los_kms: s.v_los_kms,
            dm_cum: cum.0,
            rm_cum: cum.1,
            y_cum: cum.2,
        }
    };

    let n = samples.len();
    if n <= max_samples {
        return (0..n).map(to_los).collect();
    }

    let step = (n as f64) / (max_samples as f64);
    let mut indices = Vec::with_capacity(max_samples);
    for k in 0..max_samples {
        let idx = ((k as f64) * step).floor() as usize;
        indices.push(idx.min(n - 1));
    }
    if let Some(last) = indices.last_mut() {
        *last = n - 1;
    }
    indices.sort_unstable();
    indices.dedup();
    indices.into_iter().map(to_los).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voigt::{synthesize_all_16_ions, SynthesisConfig};

    #[test]
    fn test_map_trident_ion_field_names() {
        assert_eq!(map_trident_ion_field("H_p0_number_density"), Some(IonId::HI));
        assert_eq!(map_trident_ion_field("O_p5_number_density"), Some(IonId::OVI));
        assert_eq!(map_trident_ion_field("Mg_p1_number_density"), Some(IonId::MgII));
        assert_eq!(map_trident_ion_field("C_p3_number_density"), Some(IonId::CIV));
        assert_eq!(map_trident_ion_field("Fe_p16_number_density"), Some(IonId::FeXVII));
        assert_eq!(map_trident_ion_field("grid/Ne_p7_number_density"), Some(IonId::NeVIII));
        assert_eq!(map_trident_ion_field("OVI"), Some(IonId::OVI));
        assert_eq!(map_trident_ion_field("unknown_field"), None);
    }

    #[test]
    fn test_trident_lightray_to_raycast_and_16_ion_voigt_synthesis() {
        let n = 40;
        let dl_kpc = vec![2.5_f64; n]; // 100 kpc total sightline
        let mut nh_cm3 = vec![1.0e-4_f64; n];
        let mut temp_k = vec![3.0e5_f64; n];
        let mut z_zsun = vec![0.4_f64; n];
        let mut v_los_kms = Vec::with_capacity(n);
        let mut o6_pre = vec![0.0_f64; n];
        let mut h0_pre = vec![0.0_f64; n];

        for i in 0..n {
            v_los_kms.push(-100.0 + 5.0 * (i as f64));
            // Inject a warm-hot O VI absorber at parcels 15..25 and a cool H I cloud at parcels 18..22
            if (15..25).contains(&i) {
                o6_pre[i] = 2.0e-8; // 10 * 2.5 kpc * 3.0857e21 * 2e-8 = 1.5428e15 cm^-2
            }
            if (18..22).contains(&i) {
                nh_cm3[i] = 1.0e-2;
                temp_k[i] = 1.5e4;
                z_zsun[i] = 0.6;
                h0_pre[i] = 5.0e-7; // 4 * 2.5 kpc * 3.0857e21 * 5e-7 = 1.5428e16 cm^-2
            }
        }

        let mut precomputed_ions = BTreeMap::new();
        precomputed_ions.insert("O_p5_number_density".to_string(), o6_pre);
        precomputed_ions.insert("H_p0_number_density".to_string(), h0_pre);

        let payload = TridentLightRayPayload {
            source_path: "mock_trident_ray.h5".to_string(),
            layout: "trident_grid".to_string(),
            redshift: 0.2,
            total_length_kpc: Some(100.0),
            dl_kpc,
            s_kpc: None,
            nh_cm3,
            temp_k,
            z_zsun,
            v_los_kms,
            x_hi: None,
            ne_cm3: None,
            b_los_ug: Some(vec![1.5_f64; n]),
            precomputed_ions,
        };

        // Round-trip via JSON serialization to verify schema parsing
        let json_str = serde_json::to_string(&payload).unwrap();
        let parsed = parse_trident_lightray_json(&json_str).unwrap();

        let rc = trident_lightray_to_raycast(&parsed, IonizationModel::Cloudy17Fg11).unwrap();
        assert_eq!(rc.samples.len(), n);
        assert_eq!(rc.los_profile.len(), n);
        assert!(rc.multi_messenger.has_bfield);
        assert!(rc.multi_messenger.dm_pc_cm3 > 0.0);
        assert!(rc.multi_messenger.rm_rad_m2 > 0.0);
        assert!(rc.multi_messenger.compton_y > 0.0);

        // Verify exact pre-computed O VI and H I column density conservation
        let expected_o6 = 10.0 * 2.5 * KPC_TO_CM * 2.0e-8;
        let got_o6 = rc.column_densities_cm2[IonId::OVI.index()];
        assert!(
            ((got_o6 - expected_o6) / expected_o6).abs() < 1e-9,
            "expected O VI N={expected_o6:.4e}, got {got_o6:.4e}"
        );

        let expected_hi = 4.0 * 2.5 * KPC_TO_CM * 5.0e-7;
        let got_hi = rc.column_densities_cm2[IonId::HI.index()];
        assert!(
            ((got_hi - expected_hi) / expected_hi).abs() < 1e-9,
            "expected H I N={expected_hi:.4e}, got {got_hi:.4e}"
        );

        // Verify CLOUDY fallback populated other ions (e.g. C IV, Mg II)
        assert!(rc.column_densities_cm2[IonId::CIV.index()] > 0.0);
        assert!(rc.column_densities_cm2[IonId::MgII.index()] > 0.0);

        // Synthesize all 16 exact Voigt absorption spectra
        let cfg = SynthesisConfig {
            v_min_kms: -400.0,
            v_max_kms: 400.0,
            num_pixels: 401,
            resolving_power: Some(20_000.0),
            snr: Some(30.0),
            ..Default::default()
        };
        let spectra = synthesize_all_16_ions(&rc.samples, &cfg);
        assert_eq!(spectra.len(), NUM_IONS);

        let ovi_spec = spectra.iter().find(|s| s.ion == IonId::OVI).unwrap();
        assert!(ovi_spec.ew_angstrom > 0.05, "O VI should show strong absorption (EW={})", ovi_spec.ew_angstrom);
        assert!(ovi_spec.flux_true.iter().copied().fold(1.0_f64, f64::min) < 0.7);

        let hi_spec = spectra.iter().find(|s| s.ion == IonId::HI).unwrap();
        assert!(hi_spec.ew_angstrom > 0.2, "H I Ly-alpha should show strong absorption");
        assert!(rc.warnings.is_empty(), "valid ray should produce no warnings: {:?}", rc.warnings);
    }

    fn base_payload(n: usize) -> TridentLightRayPayload {
        TridentLightRayPayload {
            source_path: "edge_case.h5".to_string(),
            layout: "trident_grid".to_string(),
            redshift: 0.1,
            total_length_kpc: Some(n as f64 * 2.0),
            dl_kpc: vec![2.0; n],
            s_kpc: None,
            nh_cm3: vec![1.0e-4; n],
            temp_k: vec![1.0e5; n],
            z_zsun: vec![0.3; n],
            v_los_kms: vec![0.0; n],
            x_hi: None,
            ne_cm3: None,
            b_los_ug: None,
            precomputed_ions: BTreeMap::new(),
        }
    }

    fn assert_raycast_all_finite(rc: &RayCastResult) {
        assert!(rc.total_nh_cm2.is_finite() && rc.total_nh_cm2 >= 0.0);
        for (idx, &col) in rc.column_densities_cm2.iter().enumerate() {
            assert!(col.is_finite() && col >= 0.0, "column density[{idx}] = {col}");
        }
        assert!(rc.multi_messenger.dm_pc_cm3.is_finite() && rc.multi_messenger.dm_pc_cm3 >= 0.0);
        assert!(rc.multi_messenger.rm_rad_m2.is_finite());
        assert!(rc.multi_messenger.compton_y.is_finite() && rc.multi_messenger.compton_y >= 0.0);
        assert!(rc.multi_messenger.ksz_b.is_finite());
        assert!(rc.multi_messenger.ksz_dt_uk.is_finite());
        assert!(
            rc.multi_messenger.path_length_kpc.is_finite()
                && rc.multi_messenger.path_length_kpc >= 0.0
        );
        assert!(
            rc.multi_messenger.covered_path_kpc.is_finite()
                && rc.multi_messenger.covered_path_kpc >= 0.0
        );
        for (i, s) in rc.samples.iter().enumerate() {
            assert!(s.s_kpc.is_finite(), "sample[{i}].s_kpc");
            assert!(s.dl_kpc.is_finite() && s.dl_kpc >= 0.0, "sample[{i}].dl_kpc");
            assert!(s.v_los_kms.is_finite(), "sample[{i}].v_los_kms");
            assert!(s.nh_cm3.is_finite() && s.nh_cm3 > 0.0, "sample[{i}].nh_cm3");
            assert!(s.temp_k.is_finite() && s.temp_k > 1.0, "sample[{i}].temp_k");
            assert!(s.z_zsun.is_finite() && s.z_zsun >= 0.0, "sample[{i}].z_zsun");
            for (j, &d) in s.ion_densities.iter().enumerate() {
                assert!(d.is_finite() && d >= 0.0, "sample[{i}].ion_densities[{j}] = {d}");
            }
        }
        for (i, l) in rc.los_profile.iter().enumerate() {
            assert!(l.s_kpc.is_finite(), "los[{i}].s_kpc");
            assert!(l.log_nh.is_finite(), "los[{i}].log_nh");
            assert!(l.log_t.is_finite(), "los[{i}].log_t");
            assert!(l.log_z.is_finite(), "los[{i}].log_z");
            assert!(l.v_los_kms.is_finite(), "los[{i}].v_los_kms");
            assert!(l.dm_cum.is_finite(), "los[{i}].dm_cum");
            assert!(l.rm_cum.is_finite(), "los[{i}].rm_cum");
            assert!(l.y_cum.is_finite(), "los[{i}].y_cum");
        }
    }

    #[test]
    fn test_map_trident_ion_field_all_16_tuples_and_invalid_names() {
        for (field, expected) in [
            ("H_p0_number_density", IonId::HI),
            ("O_p0_number_density", IonId::OI),
            ("Mg_p1_number_density", IonId::MgII),
            ("Fe_p1_number_density", IonId::FeII),
            ("Si_p1_number_density", IonId::SiII),
            ("C_p1_number_density", IonId::CII),
            ("Si_p2_number_density", IonId::SiIII),
            ("C_p2_number_density", IonId::CIII),
            ("Si_p3_number_density", IonId::SiIV),
            ("C_p3_number_density", IonId::CIV),
            ("N_p4_number_density", IonId::NV),
            ("O_p5_number_density", IonId::OVI),
            ("Ne_p7_number_density", IonId::NeVIII),
            ("O_p6_number_density", IonId::OVII),
            ("O_p7_number_density", IonId::OVIII),
            ("Fe_p16_number_density", IonId::FeXVII),
            ("('gas', 'O_p5_number_density')", IonId::OVI),
            ("(\"gas\", \"C_p3_number_density\")", IonId::CIV),
            ("  ( 'gas' , 'Si_p3_number_density' )  ", IonId::SiIV),
            ("gas/O_p5_number_density", IonId::OVI),
            ("'gas/H_p0_number_density'", IonId::HI),
            ("gas/'Mg_p1_number_density'", IonId::MgII),
            ("o_p5_density", IonId::OVI),
            ("\"OVI\"", IonId::OVI),
            ("h_i", IonId::HI),
            ("fe17", IonId::FeXVII),
        ] {
            assert_eq!(
                map_trident_ion_field(field),
                Some(expected),
                "expected '{field}' to map to {expected:?}"
            );
        }

        for invalid in [
            "",
            "   ",
            "unknown_field",
            "He_p0_number_density",
            "O_p1_number_density",
            "C_p4_number_density",
            "O_p8_number_density",
            "Fe_p0_number_density",
            "O_p5_mass_density",
            "O_p5_column_density",
            "O_p5_number_density_extra",
            "O_p5_number_density_density",
            "O_p5_number_density/",
            "gas/",
            "('gas', 'O_p5_number_density', 'extra')",
            "('', 'O_p5_number_density')",
            "('gas', '')",
            "('gas', 'gas/O_p5_number_density')",
            "('gas', 'unknown_field')",
            "(OVI",
            "OVI)",
            "'OVI\"",
            "foo,OVI",
            "OVI,foo",
        ] {
            assert_eq!(
                map_trident_ion_field(invalid),
                None,
                "expected '{invalid}' to return None"
            );
        }
    }

    #[test]
    fn test_parse_trident_lightray_json_malformed_missing_and_non_finite() {
        for raw in [
            "",
            "   ",
            "{",
            "[]",
            "null",
            "42",
            "\"ray\"",
            r#"{"dl_kpc":[1.0],"nh_cm3":[1e-4],"temp_k":[1e4]} trailing"#,
            // Missing required fields
            r#"{"nh_cm3":[1e-4],"temp_k":[1e4]}"#,
            r#"{"dl_kpc":[1.0],"temp_k":[1e4]}"#,
            r#"{"dl_kpc":[1.0],"nh_cm3":[1e-4]}"#,
            // Wrong types / null elements
            r#"{"dl_kpc":"bad","nh_cm3":[1e-4],"temp_k":[1e4]}"#,
            r#"{"dl_kpc":[null],"nh_cm3":[1e-4],"temp_k":[1e4]}"#,
            r#"{"dl_kpc":[1.0],"nh_cm3":["1e-4"],"temp_k":[1e4]}"#,
            r#"{"dl_kpc":[1.0],"nh_cm3":[1e-4],"temp_k":[1e4],"redshift":"0.1"}"#,
            r#"{"dl_kpc":[1.0],"nh_cm3":[1e-4],"temp_k":[1e4],"redshift":null}"#,
            r#"{"dl_kpc":[1.0],"nh_cm3":[1e-4],"temp_k":[1e4],"precomputed_ions":[]}"#,
            r#"{"dl_kpc":[1.0],"nh_cm3":[1e-4],"temp_k":[1e4],"precomputed_ions":{"O_p5_number_density":[null]}}"#,
            // Non-finite JSON tokens and overflow
            r#"{"dl_kpc":[NaN],"nh_cm3":[1e-4],"temp_k":[1e4]}"#,
            r#"{"dl_kpc":[Infinity],"nh_cm3":[1e-4],"temp_k":[1e4]}"#,
            r#"{"dl_kpc":[1.0],"nh_cm3":[-Infinity],"temp_k":[1e4]}"#,
            r#"{"dl_kpc":[1.0],"nh_cm3":[1e-4],"temp_k":[1e4],"redshift":NaN}"#,
            r#"{"dl_kpc":[1e400],"nh_cm3":[1e-4],"temp_k":[1e4]}"#,
            r#"{"dl_kpc":[1.0],"nh_cm3":[1e-4],"temp_k":[1e4],"precomputed_ions":{"O_p5_number_density":[NaN]}}"#,
        ] {
            assert!(
                parse_trident_lightray_json(raw).is_err(),
                "expected malformed JSON to fail: {raw}"
            );
        }

        // Minimal valid payload with all optional fields omitted succeeds cleanly
        let minimal = r#"{"dl_kpc":[2.0,3.0],"nh_cm3":[1e-4,2e-4],"temp_k":[1e5,2e5]}"#;
        let parsed = parse_trident_lightray_json(minimal).unwrap();
        let rc = trident_lightray_to_raycast(&parsed, IonizationModel::Cloudy17Fg11).unwrap();
        assert_eq!(rc.samples.len(), 2);
        assert!(rc.warnings.is_empty(), "unexpected warnings: {:?}", rc.warnings);
        assert_raycast_all_finite(&rc);
        assert!((rc.samples[0].z_zsun - 0.3).abs() < 1e-12);
        assert_eq!(rc.samples[0].v_los_kms, 0.0);
    }

    #[test]
    fn test_trident_lightray_rejects_empty_and_length_mismatches() {
        let empty = parse_trident_lightray_json(r#"{"dl_kpc":[],"nh_cm3":[],"temp_k":[]}"#).unwrap();
        let err = trident_lightray_to_raycast(&empty, IonizationModel::Cloudy17Fg11).unwrap_err();
        assert!(err.contains("0 parcels"), "unexpected error: {err}");

        let mut bad_nh = base_payload(3);
        bad_nh.nh_cm3.pop();
        assert!(trident_lightray_to_raycast(&bad_nh, IonizationModel::Cloudy17Fg11)
            .unwrap_err()
            .contains("nh_cm3"));

        let mut bad_temp = base_payload(3);
        bad_temp.temp_k.push(1e5);
        assert!(trident_lightray_to_raycast(&bad_temp, IonizationModel::Cloudy17Fg11)
            .unwrap_err()
            .contains("temp_k"));

        let mut bad_z_short = base_payload(3);
        bad_z_short.z_zsun = vec![0.3, 0.4];
        assert!(trident_lightray_to_raycast(&bad_z_short, IonizationModel::Cloudy17Fg11)
            .unwrap_err()
            .contains("z_zsun"));

        let mut bad_z_long = base_payload(3);
        bad_z_long.z_zsun = vec![0.3; 4];
        assert!(trident_lightray_to_raycast(&bad_z_long, IonizationModel::Cloudy17Fg11)
            .unwrap_err()
            .contains("z_zsun"));

        let mut bad_v_short = base_payload(3);
        bad_v_short.v_los_kms = vec![10.0];
        assert!(trident_lightray_to_raycast(&bad_v_short, IonizationModel::Cloudy17Fg11)
            .unwrap_err()
            .contains("v_los_kms"));

        let mut bad_v_long = base_payload(3);
        bad_v_long.v_los_kms = vec![10.0; 4];
        assert!(trident_lightray_to_raycast(&bad_v_long, IonizationModel::Cloudy17Fg11)
            .unwrap_err()
            .contains("v_los_kms"));
    }

    #[test]
    fn test_trident_lightray_sanitizes_non_finite_and_records_warnings() {
        let mut p = base_payload(5);
        p.redshift = f64::NAN;
        p.total_length_kpc = Some(f64::INFINITY);
        p.dl_kpc = vec![f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -2.0, 5.0];
        p.s_kpc = Some(vec![f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 1.0, 2.5]);
        p.nh_cm3 = vec![f64::NAN, f64::INFINITY, 0.0, -1e-3, 1e-4];
        p.temp_k = vec![f64::NAN, f64::INFINITY, 0.0, 1.0, 2e5];
        p.z_zsun = vec![f64::NAN, f64::INFINITY, -0.5, 0.2, 0.4];
        p.v_los_kms = vec![f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 15.0, -20.0];
        p.x_hi = Some(vec![f64::NAN, f64::INFINITY, -0.2, 1.5, 0.4]);
        p.ne_cm3 = Some(vec![f64::NAN, f64::INFINITY, -1.0, 0.0, 1e-4]);
        p.b_los_ug = Some(vec![f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0, 2.0]);
        p.precomputed_ions.insert(
            "O_p5_number_density".to_string(),
            vec![f64::NAN, f64::INFINITY, -1e-8, 0.0, 3e-8],
        );

        let rc = trident_lightray_to_raycast(&p, IonizationModel::Cloudy17Fg11).unwrap();
        assert_raycast_all_finite(&rc);
        assert_eq!(rc.multi_messenger.path_length_kpc, 5.0);
        assert_eq!(rc.samples[3].ion_densities[IonId::HI.index()], rc.samples[3].nh_cm3);
        assert!((rc.samples[4].ion_densities[IonId::HI.index()] - 0.4 * 1e-4).abs() < 1e-16);
        assert!(
            ((rc.column_densities_cm2[IonId::OVI.index()] - 5.0 * KPC_TO_CM * 3e-8)
                / (5.0 * KPC_TO_CM * 3e-8))
                .abs()
                < 1e-9
        );
        assert!(rc.multi_messenger.has_bfield);
        assert!(rc.multi_messenger.rm_rad_m2 > 0.0);
        for expected in [
            "total_length_kpc",
            "redshift",
            "dl_kpc",
            "s_kpc",
            "nh_cm3",
            "temp_k",
            "z_zsun",
            "v_los_kms",
            "x_hi",
            "precomputed ion value",
            "ne_cm3",
            "b_los_ug",
        ] {
            assert!(
                rc.warnings.iter().any(|w| w.contains(expected)),
                "missing warning mentioning '{expected}' in {:?}",
                rc.warnings
            );
        }

        // Negative redshift is also sanitized to 0.0
        let mut neg_z = base_payload(1);
        neg_z.redshift = -0.25;
        let rc_neg = trident_lightray_to_raycast(&neg_z, IonizationModel::Cloudy17Fg11).unwrap();
        assert!(rc_neg.warnings.iter().any(|w| w.contains("redshift")));
        assert_raycast_all_finite(&rc_neg);
    }

    #[test]
    fn test_trident_lightray_all_invalid_dl_warns_zero_path() {
        let mut p = base_payload(3);
        p.dl_kpc = vec![f64::NAN, f64::INFINITY, -3.0];
        let rc = trident_lightray_to_raycast(&p, IonizationModel::Cloudy17Fg11).unwrap();
        assert_raycast_all_finite(&rc);
        assert_eq!(rc.multi_messenger.path_length_kpc, 0.0);
        assert_eq!(rc.total_nh_cm2, 0.0);
        assert!(rc.column_densities_cm2.iter().all(|&c| c == 0.0));
        assert!(rc.warnings.iter().any(|w| w.contains("dl_kpc")));
        assert!(rc.warnings.iter().any(|w| w.contains("zero positive finite path length")));
    }

    #[test]
    fn test_trident_lightray_optional_mismatches_unknown_and_duplicate_ions() {
        let mut p = base_payload(3);
        p.s_kpc = Some(vec![1.0]);
        p.x_hi = Some(vec![0.5, 0.5]);
        p.ne_cm3 = Some(vec![1e-4]);
        p.b_los_ug = Some(vec![1.0, 2.0]);
        p.precomputed_ions.insert("He_p0_number_density".to_string(), vec![1e-5; 3]);
        p.precomputed_ions.insert("C_p3_number_density".to_string(), vec![1e-8; 2]);
        // Duplicate aliases: `*_number_density` must beat bare `OVI` (override case)
        p.precomputed_ions.insert("OVI".to_string(), vec![1e-9; 3]);
        p.precomputed_ions.insert("O_p5_number_density".to_string(), vec![7e-8; 3]);
        // Duplicate aliases: `N_p4_number_density` sorts before `nv` (keep higher-priority case)
        p.precomputed_ions.insert("N_p4_number_density".to_string(), vec![5e-8; 3]);
        p.precomputed_ions.insert("nv".to_string(), vec![1e-9; 3]);
        // Equal-priority duplicate aliases: `CIV` sorts before `c_p3`, so `CIV` is kept
        p.precomputed_ions.insert("CIV".to_string(), vec![4e-8; 3]);
        p.precomputed_ions.insert("c_p3".to_string(), vec![9e-8; 3]);
        // Tuple-style Trident field name is honored
        p.precomputed_ions.insert("('gas', 'Si_p3_number_density')".to_string(), vec![2e-8; 3]);

        let rc = trident_lightray_to_raycast(&p, IonizationModel::Cloudy17Fg11).unwrap();
        assert_raycast_all_finite(&rc);
        assert!(!rc.multi_messenger.has_bfield);
        assert!((rc.samples[0].s_kpc - 1.0).abs() < 1e-12);
        assert!((rc.samples[1].s_kpc - 3.0).abs() < 1e-12);
        assert!((rc.samples[2].s_kpc - 5.0).abs() < 1e-12);
        assert_eq!(rc.samples[0].ion_densities[IonId::OVI.index()], 7e-8);
        assert_eq!(rc.samples[0].ion_densities[IonId::NV.index()], 5e-8);
        assert_eq!(rc.samples[0].ion_densities[IonId::CIV.index()], 4e-8);
        assert_eq!(rc.samples[0].ion_densities[IonId::SiIV.index()], 2e-8);
        for needle in [
            "Ignoring s_kpc due to length mismatch",
            "Ignoring x_hi due to length mismatch",
            "Ignoring ne_cm3 due to length mismatch",
            "Ignoring b_los_ug due to length mismatch",
            "Ignoring unknown precomputed ion field 'He_p0_number_density'",
            "Ignoring precomputed ion field 'C_p3_number_density' due to length mismatch",
            "overrides duplicate alias 'OVI'",
            "Ignoring duplicate precomputed ion field 'nv'",
            "Ignoring duplicate precomputed ion field 'c_p3'",
        ] {
            assert!(
                rc.warnings.iter().any(|w| w.contains(needle)),
                "missing warning '{needle}' in {:?}",
                rc.warnings
            );
        }
    }

    #[test]
    fn test_trident_lightray_extreme_finite_values_stay_finite() {
        let mut p = base_payload(2);
        p.dl_kpc = vec![1e305, 1e305];
        p.s_kpc = Some(vec![f64::MAX, f64::MIN]);
        p.nh_cm3 = vec![1e305, 1e305];
        p.temp_k = vec![1e305, 1e305];
        p.v_los_kms = vec![1e305, -1e305];
        p.b_los_ug = Some(vec![1e305, -1e305]);
        p.precomputed_ions
            .insert("O_p5_number_density".to_string(), vec![1e305, 1e305]);

        let rc = trident_lightray_to_raycast(&p, IonizationModel::Cloudy17Fg11).unwrap();
        assert_raycast_all_finite(&rc);
        assert!(rc.warnings.iter().any(|w| w.contains("overflowing")));

        // Auto-computed s_kpc overflow when dl_kpc sums past f64::MAX
        let mut s_overflow = base_payload(2);
        s_overflow.dl_kpc = vec![f64::MAX, f64::MAX];
        s_overflow.s_kpc = None;
        let rc_s = trident_lightray_to_raycast(&s_overflow, IonizationModel::Cloudy17Fg11).unwrap();
        assert_raycast_all_finite(&rc_s);
        assert!(rc_s.warnings.iter().any(|w| w.contains("overflowing")));
    }
}
