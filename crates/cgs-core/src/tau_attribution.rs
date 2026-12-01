//! Optical-depth attribution: trace the absorption in a velocity window of a synthetic
//! spectrum back to the ray cells that produce it, with their temperature, density,
//! metallicity and position along the sightline.
//!
//! Optical depth is additive over cells, tau_i = sum_j tau_ij, so each cell's profile
//! tau_ij is obtained from [`synthesize_ion_spectrum`] on that cell alone. This reuses the
//! exact line physics of the spectrum itself (no duplicated broadening or windowing).
//! Per-pixel tau-weighted means are <x>_i = sum_j tau_ij x_j / tau_i.

use serde::{Deserialize, Serialize};

use crate::ionization::IonId;
use crate::raycast::RayCellSample;
use crate::voigt::{CellTauEvaluator, SynthesisConfig};

/// Maximum number of cells returned in [`TauAttribution::cells`] (largest tau first).
pub const MAX_ATTRIBUTED_CELLS: usize = 64;

/// One ray cell's share of the optical depth inside the attribution window.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CellTau {
    pub cell_index: usize,
    pub s_kpc: f64,
    pub v_los_kms: f64,
    pub log_t: f64,
    pub log_nh: f64,
    pub log_z: f64,
    /// Sum of this cell's tau over the window pixels.
    pub tau_sum: f64,
    /// `tau_sum` divided by the window total.
    pub fraction: f64,
}

/// Optical-depth attribution of one ion over a velocity window.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TauAttribution {
    pub ion: IonId,
    pub v_lo_kms: f64,
    pub v_hi_kms: f64,
    /// Pixel velocities inside the window [km/s].
    pub velocity_kms: Vec<f64>,
    /// Total tau per window pixel (equals the spectrum's tau there).
    pub tau: Vec<f64>,
    /// Per-pixel tau-weighted log10 T [K]; `None` where tau = 0. Where clouds at different
    /// path positions blend in one pixel, this and `s_kpc` are a midpoint that may match
    /// neither cloud; use `cells` to separate them.
    pub log_t: Vec<Option<f64>>,
    /// Per-pixel tau-weighted log10 n_H [cm^-3].
    pub log_nh: Vec<Option<f64>>,
    /// Per-pixel tau-weighted log10 Z [Zsun].
    pub log_z: Vec<Option<f64>>,
    /// Per-pixel tau-weighted path coordinate [kpc] (a midpoint for blended pixels; see `log_t`).
    pub s_kpc: Vec<Option<f64>>,
    /// Sum of tau over the window pixels.
    pub tau_total: f64,
    pub mean_log_t: Option<f64>,
    pub mean_log_nh: Option<f64>,
    pub mean_log_z: Option<f64>,
    pub mean_s_kpc: Option<f64>,
    /// Number of cells with non-zero tau in the window.
    pub num_contributing: usize,
    /// Top contributing cells, largest `tau_sum` first (at most [`MAX_ATTRIBUTED_CELLS`]).
    pub cells: Vec<CellTau>,
}

/// Attribute the optical depth of `ion` in `[v_lo_kms, v_hi_kms]` to the ray cells.
/// Uses the same velocity grid, b_turb and line physics as `cfg`; LSF and noise do not
/// enter tau and are ignored.
pub fn attribute_tau(
    ion: IonId,
    samples: &[RayCellSample],
    cfg: &SynthesisConfig,
    v_lo_kms: f64,
    v_hi_kms: f64,
) -> TauAttribution {
    let (v_lo, v_hi) = if v_lo_kms <= v_hi_kms {
        (v_lo_kms, v_hi_kms)
    } else {
        (v_hi_kms, v_lo_kms)
    };
    let mut eval = CellTauEvaluator::new(ion, samples, cfg, v_lo, v_hi);
    let n = eval.pix.len();
    let mut tau = vec![0.0; n];
    let mut w_t = vec![0.0; n];
    let mut w_nh = vec![0.0; n];
    let mut w_z = vec![0.0; n];
    let mut w_s = vec![0.0; n];
    let mut t_cell = vec![0.0; n];
    let mut cells = Vec::new();

    for cell in samples {
        if !eval.eval_cell_into(cell, &mut t_cell) {
            continue;
        }
        // Same log floors as the LOS profile (raycast.rs).
        let log_t = cell.temp_k.max(1.0).log10();
        let log_nh = cell.nh_cm3.max(1e-30).log10();
        let log_z = cell.z_zsun.max(1e-10).log10();
        let mut sum = 0.0;
        for idx in 0..n {
            let w = t_cell[idx];
            if w != 0.0 {
                tau[idx] += w;
                w_t[idx] += w * log_t;
                w_nh[idx] += w * log_nh;
                w_z[idx] += w * log_z;
                w_s[idx] += w * cell.s_kpc;
                sum += w;
            }
        }
        if sum > 0.0 {
            cells.push(CellTau {
                cell_index: cell.cell_index,
                s_kpc: cell.s_kpc,
                v_los_kms: cell.v_los_kms,
                log_t,
                log_nh,
                log_z,
                tau_sum: sum,
                fraction: 0.0,
            });
        }
    }

    let tau_total: f64 = tau.iter().sum();
    let per_pixel = |w: &[f64]| -> Vec<Option<f64>> {
        w.iter()
            .zip(&tau)
            .map(|(&x, &t)| (t > 0.0).then(|| x / t))
            .collect()
    };
    let mean = |w: &[f64]| (tau_total > 0.0).then(|| w.iter().sum::<f64>() / tau_total);
    let num_contributing = cells.len();
    cells.sort_by(|a, b| b.tau_sum.total_cmp(&a.tau_sum));
    cells.truncate(MAX_ATTRIBUTED_CELLS);
    for c in &mut cells {
        c.fraction = c.tau_sum / tau_total;
    }

    TauAttribution {
        ion,
        v_lo_kms: v_lo,
        v_hi_kms: v_hi,
        velocity_kms: eval.pix.iter().map(|&p| eval.grid[p]).collect(),
        log_t: per_pixel(&w_t),
        log_nh: per_pixel(&w_nh),
        log_z: per_pixel(&w_z),
        s_kpc: per_pixel(&w_s),
        mean_log_t: mean(&w_t),
        mean_log_nh: mean(&w_nh),
        mean_log_z: mean(&w_z),
        mean_s_kpc: mean(&w_s),
        tau,
        tau_total,
        num_contributing,
        cells,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ionization::NUM_IONS;
    use crate::voigt::{oversample_factor, synthesize_ion_spectrum, synthesize_ion_spectrum_with_k};

    fn slab(
        ion: IonId,
        idx: usize,
        s_kpc: f64,
        v: f64,
        t: f64,
        nh: f64,
        n_ion: f64,
    ) -> RayCellSample {
        let mut ion_densities = [0.0; NUM_IONS];
        ion_densities[ion.index()] = n_ion;
        RayCellSample {
            s_kpc,
            dl_kpc: 1.0,
            v_los_kms: v,
            nh_cm3: nh,
            temp_k: t,
            z_zsun: 0.3,
            cell_index: idx,
            ion_densities,
        }
    }

    fn two_slabs() -> (IonId, Vec<RayCellSample>, SynthesisConfig) {
        let ion = IonId::CIV;
        // N ~ 1e13 cm^-2 each: dl = 1 kpc = 3.086e21 cm.
        let samples = vec![
            slab(ion, 7, -40.0, -200.0, 1.0e4, 1e-3, 3e-9),
            slab(ion, 11, 60.0, 200.0, 3.0e5, 1e-4, 3e-9),
        ];
        (ion, samples, SynthesisConfig::default())
    }

    #[test]
    fn tau_weighted_temperature_matches_each_slab_at_its_line_centre() {
        let (ion, samples, cfg) = two_slabs();
        let a = attribute_tau(ion, &samples, &cfg, -600.0, 600.0);
        let at = |v: f64| {
            let k = a
                .velocity_kms
                .iter()
                .position(|&x| (x - v).abs() < 1e-9)
                .expect("pixel at line centre");
            (
                a.log_t[k].unwrap(),
                a.s_kpc[k].unwrap(),
                a.log_nh[k].unwrap(),
            )
        };
        let (lt, s, lnh) = at(-200.0);
        assert!((lt - 4.0).abs() < 1e-6 && (s + 40.0).abs() < 1e-4 && (lnh + 3.0).abs() < 1e-6);
        let (lt, s, lnh) = at(200.0);
        assert!(
            (lt - 3.0e5_f64.log10()).abs() < 1e-6
                && (s - 60.0).abs() < 1e-4
                && (lnh + 4.0).abs() < 1e-6
        );
    }

    /// Cold + warm Mg II on 10 km/s pixels with b_turb = 0: the cold cloud needs a finer tau
    /// sub-grid than the warm one alone would get, so both must share the ray's k.
    fn cold_and_warm_mg2() -> (IonId, Vec<RayCellSample>, SynthesisConfig) {
        let ion = IonId::MgII;
        let samples = vec![
            slab(ion, 3, -20.0, 2.0, 1.0e4, 1e-3, 1.6e-9),
            slab(ion, 5, 30.0, 40.0, 1.0e6, 1e-4, 1.6e-9),
        ];
        let cfg = SynthesisConfig {
            num_pixels: 121,
            b_turb_kms: 0.0,
            ..SynthesisConfig::default()
        };
        (ion, samples, cfg)
    }

    #[test]
    fn attributed_tau_sums_to_spectrum_tau() {
        for (ion, samples, cfg) in [two_slabs(), cold_and_warm_mg2()] {
            let a = attribute_tau(ion, &samples, &cfg, 600.0, -600.0);
            let full = synthesize_ion_spectrum(ion, &samples, &cfg);
            assert_eq!(a.tau.len(), full.tau.len());
            for (x, y) in a.tau.iter().zip(&full.tau) {
                assert!((x - y).abs() <= 1e-12 * y.abs().max(1e-30), "{ion:?}: {x} vs {y}");
            }
            let cell_sum: f64 = a.cells.iter().map(|c| c.tau_sum).sum();
            assert!((cell_sum - a.tau_total).abs() <= 1e-12 * a.tau_total);
            let frac: f64 = a.cells.iter().map(|c| c.fraction).sum();
            assert!((frac - 1.0).abs() < 1e-12);
            assert_eq!(a.num_contributing, 2);
        }
        let (ion, samples, cfg) = cold_and_warm_mg2();
        assert!(oversample_factor(ion, &samples, &cfg) > oversample_factor(ion, &samples[1..], &cfg));
    }

    #[test]
    fn window_selects_only_the_cell_absorbing_there() {
        let (ion, samples, cfg) = two_slabs();
        let a = attribute_tau(ion, &samples, &cfg, 150.0, 250.0);
        assert_eq!(a.cells[0].cell_index, 11);
        assert!(a.cells[0].fraction > 0.999);
        assert!((a.mean_log_t.unwrap() - 3.0e5_f64.log10()).abs() < 0.01);
        let empty = attribute_tau(ion, &[], &cfg, -600.0, 600.0);
        assert!(empty.mean_log_t.is_none() && empty.cells.is_empty());
    }

    #[test]
    fn direct_cell_tau_matches_full_spectrum_reference_below_1e12() {
        let ion = IonId::MgII;
        // Mix of narrow cold, strong saturated (damping wings), warm broad, out-of-window,
        // and zero-density cells.
        let samples = vec![
            slab(ion, 1, -80.0, -450.0, 1.0e4, 1e-3, 1.2e-9),
            slab(ion, 2, -25.0, -12.0, 8.0e3, 2e-2, 4.0e-8), // strong saturated + cold (k > 1)
            slab(ion, 3, 5.0, 8.0, 2.5e5, 3e-4, 2.5e-9),
            slab(ion, 4, 45.0, 35.0, 1.2e6, 5e-5, 9.0e-10),
            slab(ion, 5, 90.0, 480.0, 5.0e4, 1e-3, 3.0e-9),
            slab(ion, 6, 10.0, 0.0, 1.0e4, 1e-3, 0.0), // zero ion density
        ];
        let cfg = SynthesisConfig {
            num_pixels: 151,
            b_turb_kms: 0.0,
            ..SynthesisConfig::default()
        };
        let cell_cfg = SynthesisConfig {
            resolving_power: None,
            resolving_power_euv: None,
            resolving_power_xray: None,
            snr: None,
            run_voigt_fit: false,
            ..cfg.sanitized()
        };
        let grid = synthesize_ion_spectrum(ion, &[], &cell_cfg).velocity_kms;
        let k = oversample_factor(ion, &samples, &cell_cfg);
        assert!(k > 1, "expected oversampling k > 1 for cold MgII");

        for (v_lo, v_hi) in [(-600.0, 600.0), (-60.0, 60.0), (200.0, 300.0)] {
            let actual = attribute_tau(ion, &samples, &cfg, v_lo, v_hi);
            let pix: Vec<usize> = (0..grid.len())
                .filter(|&p| grid[p] >= v_lo && grid[p] <= v_hi)
                .collect();
            let mut ref_tau = vec![0.0; pix.len()];
            let mut ref_wt = vec![0.0; pix.len()];
            for cell in &samples {
                if cell.ion_densities[ion.index()] <= 0.0 {
                    continue;
                }
                let t_c =
                    synthesize_ion_spectrum_with_k(ion, std::slice::from_ref(cell), &cell_cfg, k)
                        .tau;
                let lt = cell.temp_k.max(1.0).log10();
                for (i, &p) in pix.iter().enumerate() {
                    ref_tau[i] += t_c[p];
                    ref_wt[i] += t_c[p] * lt;
                }
            }
            assert_eq!(actual.tau.len(), ref_tau.len());
            for i in 0..ref_tau.len() {
                assert!(
                    (actual.tau[i] - ref_tau[i]).abs() <= 1e-12 * ref_tau[i].abs().max(1e-30),
                    "window=({v_lo},{v_hi}) pix={i}: {} vs {}",
                    actual.tau[i],
                    ref_tau[i]
                );
                if ref_tau[i] > 0.0 {
                    let exp_lt = ref_wt[i] / ref_tau[i];
                    let act_lt = actual.log_t[i].unwrap();
                    assert!(
                        (act_lt - exp_lt).abs() <= 1e-12 * exp_lt.abs().max(1.0),
                        "window=({v_lo},{v_hi}) log_t pix={i}: {act_lt} vs {exp_lt}"
                    );
                } else {
                    assert!(actual.log_t[i].is_none());
                }
            }
        }
    }
}
