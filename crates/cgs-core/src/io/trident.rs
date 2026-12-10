//! Pure-Rust `yt` / `Trident` LightRay Importer (Wave 33).
//!
//! Converts extracted `yt` / `Trident` `.h5` LightRay sightlines (or JSON payloads) directly into
//! [`RayCastResult`], honoring any pre-computed Trident ion number densities (`H_p0_number_density`,
//! `O_p5_number_density`, `Mg_p1_number_density`, etc.) while computing any remaining ions in the
//! canonical 16-ion set via CGS's selectable CLOUDY equilibrium grids (`c17-fg11` / `c23-fg20`).
//!
//! The resulting [`RayCastResult`] feeds straight into `synthesize_all_16_ions(...)`,
//! Multi-Instrument LSF overlay, Curve-of-Growth, Velocity XCorr, and the $T / b_{\rm nt}$ Thermometer.

use crate::ionization::{all_16_ion_densities_with_model, IonId, IonizationModel, NUM_IONS};
use crate::raycast::{LosSample, MultiMessengerIntegrals, RayCastResult, RayCellSample, MAX_LOS_SAMPLES};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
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

/// Map a Trident / yt ion field name or canonical CGS ion name to [`IonId`].
pub fn map_trident_ion_field(field_name: &str) -> Option<IonId> {
    let trimmed = field_name.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Strip optional tuple-style prefix like `('gas', 'O_p5_number_density')` or `gas/O_p5_number_density`
    let base = trimmed
        .rsplit('/')
        .next()
        .unwrap_or(trimmed)
        .trim_matches(|c| c == '(' || c == ')' || c == '\'' || c == '"' || c == ' ');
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
/// via `all_16_ion_densities_with_model(..., ionization_model)`.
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

    // Build monotonically increasing s_kpc parcel centers
    let s_kpc_vec: Vec<f64> = match &payload.s_kpc {
        Some(sv) if sv.len() == n => sv.clone(),
        _ => {
            let mut acc = 0.0_f64;
            let mut out = Vec::with_capacity(n);
            for &dl in &payload.dl_kpc {
                let dl_pos = if dl.is_finite() && dl > 0.0 { dl } else { 0.0 };
                out.push(acc + 0.5 * dl_pos);
                acc += dl_pos;
            }
            out
        }
    };

    // Map precomputed ion columns to canonical IonId indices
    let mut precomputed_by_ion: [Option<&[f64]>; NUM_IONS] = [None; NUM_IONS];
    for (field_name, values) in &payload.precomputed_ions {
        if values.len() == n {
            if let Some(ion) = map_trident_ion_field(field_name) {
                precomputed_by_ion[ion.index()] = Some(values.as_slice());
            }
        }
    }

    let z_red = if payload.redshift.is_finite() && payload.redshift >= 0.0 {
        payload.redshift
    } else {
        0.0
    };
    let x_hi_slice = payload.x_hi.as_deref().filter(|v| v.len() == n);
    let ne_slice = payload.ne_cm3.as_deref().filter(|v| v.len() == n);
    let b_los_slice = payload.b_los_ug.as_deref().filter(|v| v.len() == n);
    let has_bfield = b_los_slice.is_some();

    // Compute per-parcel RayCellSample in parallel using rayon
    let samples: Vec<RayCellSample> = (0..n)
        .into_par_iter()
        .map(|i| {
            let dl_kpc = payload.dl_kpc[i];
            let dl_kpc = if dl_kpc.is_finite() && dl_kpc > 0.0 {
                dl_kpc
            } else {
                0.0
            };
            let s_kpc = if s_kpc_vec[i].is_finite() {
                s_kpc_vec[i]
            } else {
                0.0
            };
            let nh = payload.nh_cm3[i];
            let nh_cm3 = if nh.is_finite() && nh > 0.0 { nh } else { 1e-12 };
            let temp = payload.temp_k[i];
            let temp_k = if temp.is_finite() && temp > 1.0 {
                temp
            } else {
                1.0e4
            };
            let z_met = payload
                .z_zsun
                .get(i)
                .copied()
                .filter(|v| v.is_finite() && *v >= 0.0)
                .unwrap_or(0.3);
            let v_los_kms = payload
                .v_los_kms
                .get(i)
                .copied()
                .filter(|v| v.is_finite())
                .unwrap_or(0.0);

            let mut ion_densities =
                all_16_ion_densities_with_model(nh_cm3, temp_k, z_met, z_red, ionization_model);

            // Honor x_hi for HI when explicitly provided (and no H_p0_number_density overrides it)
            if let Some(xhi_arr) = x_hi_slice {
                let xhi = xhi_arr[i];
                if xhi.is_finite() && xhi >= 0.0 {
                    ion_densities[IonId::HI.index()] = nh_cm3 * xhi.clamp(0.0, 1.0);
                }
            }

            // Override with any pre-computed Trident ion number densities
            for (ion_idx, maybe_col) in precomputed_by_ion.iter().enumerate() {
                if let Some(col) = maybe_col {
                    let val = col[i];
                    if val.is_finite() && val >= 0.0 {
                        ion_densities[ion_idx] = val;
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
    let mut cum_mm: Vec<(f64, f64, f64)> = Vec::with_capacity(n);

    for (i, sample) in samples.iter().enumerate() {
        let dl_kpc = sample.dl_kpc;
        let dl_cm = dl_kpc * KPC_TO_CM;
        let dl_pc = dl_kpc * KPC_TO_PC;
        path_length_kpc += dl_kpc;
        total_nh_cm2 += sample.nh_cm3 * dl_cm;
        for (ion_idx, col) in column_densities_cm2.iter_mut().enumerate() {
            *col += sample.ion_densities[ion_idx] * dl_cm;
        }

        // Electron density: explicit ne_cm3, or inferred from (1 - x_HI) * n_H * 1.16 (He contribution)
        let ne = if let Some(ne_arr) = ne_slice {
            let v = ne_arr[i];
            if v.is_finite() && v >= 0.0 {
                v
            } else {
                0.0
            }
        } else {
            let n_hi = sample.ion_densities[IonId::HI.index()].min(sample.nh_cm3);
            let x_ion = (1.0 - n_hi / sample.nh_cm3.max(1e-30)).clamp(0.0, 1.0);
            1.16 * sample.nh_cm3 * x_ion
        };

        dm_acc += ne * inv_1pz * dl_pc;
        if let Some(b_arr) = b_los_slice {
            let b_par = b_arr[i];
            if b_par.is_finite() {
                rm_acc += RM_PREFACTOR * ne * b_par * inv_1pz2 * dl_pc;
            }
        }
        y_acc += tsz_prefactor * ne * sample.temp_k.max(0.0) * dl_cm;
        ksz_b_acc += ksz_prefactor * ne * sample.v_los_kms * dl_cm;
        cum_mm.push((dm_acc, rm_acc, y_acc));
    }

    let s_center = if let Some(first) = samples.first() {
        let last = samples.last().unwrap_or(first);
        0.5 * (first.s_kpc + last.s_kpc)
    } else {
        0.0
    };
    let los_profile = build_trident_los_profile(&samples, &cum_mm, s_center, MAX_LOS_SAMPLES);

    let multi_messenger = MultiMessengerIntegrals {
        dm_pc_cm3: dm_acc,
        rm_rad_m2: rm_acc,
        compton_y: y_acc,
        ksz_b: ksz_b_acc,
        ksz_dt_uk: ksz_b_acc * T_CMB_K * 1.0e6,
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
        warnings: Vec::new(),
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
        LosSample {
            s_kpc: s.s_kpc - s_center_kpc,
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
    }
}
