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
    /// This cell's own tau at each window pixel (same grid as [`TauAttribution::velocity_kms`]).
    /// Filled for the returned top cells only when profiles are requested; empty otherwise.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub profile: Vec<f64>,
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

fn empty_attribution(ion: IonId, v_lo_kms: f64, v_hi_kms: f64) -> TauAttribution {
    TauAttribution {
        ion,
        v_lo_kms,
        v_hi_kms,
        velocity_kms: Vec::new(),
        tau: Vec::new(),
        log_t: Vec::new(),
        log_nh: Vec::new(),
        log_z: Vec::new(),
        s_kpc: Vec::new(),
        tau_total: 0.0,
        mean_log_t: None,
        mean_log_nh: None,
        mean_log_z: None,
        mean_s_kpc: None,
        num_contributing: 0,
        cells: Vec::new(),
    }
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
    attribute_tau_with_profiles(ion, samples, cfg, v_lo_kms, v_hi_kms, false)
}

/// As [`attribute_tau`]; with `cell_profiles` each returned cell also carries its own tau profile
/// over the window (recomputed for the top cells only, so memory stays bounded).
pub fn attribute_tau_with_profiles(
    ion: IonId,
    samples: &[RayCellSample],
    cfg: &SynthesisConfig,
    v_lo_kms: f64,
    v_hi_kms: f64,
    cell_profiles: bool,
) -> TauAttribution {
    if !v_lo_kms.is_finite() || !v_hi_kms.is_finite() {
        return empty_attribution(ion, 0.0, 0.0);
    }
    let (v_lo, v_hi) = if v_lo_kms <= v_hi_kms {
        (v_lo_kms, v_hi_kms)
    } else {
        (v_hi_kms, v_lo_kms)
    };
    let mut eval = CellTauEvaluator::new(ion, samples, cfg, v_lo, v_hi);
    let n = eval.pix.len();
    if n == 0 {
        return empty_attribution(ion, v_lo, v_hi);
    }

    let mut tau = vec![0.0_f64; n];
    let mut tau_nh = vec![0.0_f64; n];
    let mut tau_z = vec![0.0_f64; n];
    let mut tau_s = vec![0.0_f64; n];
    let mut w_t = vec![0.0_f64; n];
    let mut w_nh = vec![0.0_f64; n];
    let mut w_z = vec![0.0_f64; n];
    let mut w_s = vec![0.0_f64; n];
    let mut t_cell = vec![0.0_f64; n];
    let mut cells = Vec::with_capacity(samples.len().min(MAX_ATTRIBUTED_CELLS * 2));

    for cell in samples {
        if !eval.eval_cell_into(cell, &mut t_cell) {
            continue;
        }
        // Same log floors as the LOS profile (raycast.rs).
        // `temp_k` is guaranteed finite by `eval_cell_into`; guard the remaining metadata fields
        // individually so a corrupt cell cannot poison weighted means while keeping `tau` exact.
        let log_t = cell.temp_k.max(1.0).log10();
        let log_nh_opt = cell.nh_cm3.is_finite().then(|| cell.nh_cm3.max(1e-30).log10());
        let log_z_opt = cell.z_zsun.is_finite().then(|| cell.z_zsun.max(1e-10).log10());
        let s_kpc_opt = cell.s_kpc.is_finite().then_some(cell.s_kpc);
        let mut sum = 0.0_f64;
        for (idx, &w) in t_cell[..n].iter().enumerate() {
            if w.is_finite() && w > 0.0 {
                tau[idx] += w;
                w_t[idx] += w * log_t;
                if let Some(lnh) = log_nh_opt {
                    w_nh[idx] += w * lnh;
                    tau_nh[idx] += w;
                }
                if let Some(lz) = log_z_opt {
                    w_z[idx] += w * lz;
                    tau_z[idx] += w;
                }
                if let Some(s) = s_kpc_opt {
                    w_s[idx] += w * s;
                    tau_s[idx] += w;
                }
                sum += w;
            }
        }
        if sum > 0.0 {
            cells.push(CellTau {
                cell_index: cell.cell_index,
                s_kpc: s_kpc_opt.unwrap_or(0.0),
                v_los_kms: cell.v_los_kms,
                log_t,
                log_nh: log_nh_opt.unwrap_or(-30.0),
                log_z: log_z_opt.unwrap_or(-10.0),
                tau_sum: sum,
                fraction: 0.0,
                profile: Vec::new(),
            });
        }
    }

    // Fuse tau_total, per-pixel weighted means (using per-field finite weight sums),
    // and window-integrated weighted sums into one pass over 0..n.
    let mut tau_total = 0.0_f64;
    let mut tau_nh_total = 0.0_f64;
    let mut tau_z_total = 0.0_f64;
    let mut tau_s_total = 0.0_f64;
    let mut sum_wt = 0.0_f64;
    let mut sum_wnh = 0.0_f64;
    let mut sum_wz = 0.0_f64;
    let mut sum_ws = 0.0_f64;
    let mut log_t = Vec::with_capacity(n);
    let mut log_nh = Vec::with_capacity(n);
    let mut log_z = Vec::with_capacity(n);
    let mut s_kpc = Vec::with_capacity(n);
    for idx in 0..n {
        let t = tau[idx];
        let t_nh = tau_nh[idx];
        let t_z = tau_z[idx];
        let t_s = tau_s[idx];
        let wt = w_t[idx];
        let wnh = w_nh[idx];
        let wz = w_z[idx];
        let ws = w_s[idx];
        tau_total += t;
        tau_nh_total += t_nh;
        tau_z_total += t_z;
        tau_s_total += t_s;
        sum_wt += wt;
        sum_wnh += wnh;
        sum_wz += wz;
        sum_ws += ws;
        log_t.push((t > 0.0).then(|| wt / t).filter(|v| v.is_finite()));
        log_nh.push((t_nh > 0.0).then(|| wnh / t_nh).filter(|v| v.is_finite()));
        log_z.push((t_z > 0.0).then(|| wz / t_z).filter(|v| v.is_finite()));
        s_kpc.push((t_s > 0.0).then(|| ws / t_s).filter(|v| v.is_finite()));
    }

    let mean_log_t = (tau_total > 0.0)
        .then(|| sum_wt / tau_total)
        .filter(|v| v.is_finite());
    let mean_log_nh = (tau_nh_total > 0.0)
        .then(|| sum_wnh / tau_nh_total)
        .filter(|v| v.is_finite());
    let mean_log_z = (tau_z_total > 0.0)
        .then(|| sum_wz / tau_z_total)
        .filter(|v| v.is_finite());
    let mean_s_kpc = (tau_s_total > 0.0)
        .then(|| sum_ws / tau_s_total)
        .filter(|v| v.is_finite());

    let num_contributing = cells.len();
    let cmp_desc = |a: &CellTau, b: &CellTau| {
        b.tau_sum
            .total_cmp(&a.tau_sum)
            .then_with(|| a.cell_index.cmp(&b.cell_index))
    };
    if cells.len() > MAX_ATTRIBUTED_CELLS {
        cells.select_nth_unstable_by(MAX_ATTRIBUTED_CELLS, cmp_desc);
        cells.truncate(MAX_ATTRIBUTED_CELLS);
    }
    cells.sort_unstable_by(cmp_desc);
    if tau_total.is_finite() && tau_total > 0.0 {
        let inv_tot = 1.0 / tau_total;
        if inv_tot.is_finite() {
            for c in &mut cells {
                let frac = c.tau_sum * inv_tot;
                c.fraction = if frac.is_finite() { frac } else { 0.0 };
            }
        } else {
            for c in &mut cells {
                let frac = c.tau_sum / tau_total;
                c.fraction = if frac.is_finite() { frac } else { 0.0 };
            }
        }
    }

    if cell_profiles && !cells.is_empty() {
        // Key on (cell, path) so a cell the ray enters twice (periodic wrap) keeps one profile per entry.
        // Normalize -0.0 to +0.0 so a corrupt non-finite s_kpc mapped to 0.0 matches consistently.
        let key = |idx: usize, s: f64| {
            let bits = if s.is_finite() && s != 0.0 {
                s.to_bits()
            } else {
                0.0_f64.to_bits()
            };
            (idx, bits)
        };
        let mut slot: std::collections::HashMap<(usize, u64), usize> =
            std::collections::HashMap::with_capacity(cells.len());
        let mut next_dup = vec![usize::MAX; cells.len()];
        for (i, c) in cells.iter().enumerate().rev() {
            let k = key(c.cell_index, c.s_kpc);
            if let Some(prev) = slot.insert(k, i) {
                next_dup[i] = prev;
            }
        }
        for cell in samples {
            if let Some(&head) = slot.get(&key(cell.cell_index, cell.s_kpc)) {
                if eval.eval_cell_into(cell, &mut t_cell) {
                    let target = if next_dup[head] == usize::MAX {
                        cells[head].profile.is_empty().then_some(head)
                    } else {
                        let cell_sum: f64 = t_cell[..n]
                            .iter()
                            .copied()
                            .filter(|v| v.is_finite() && *v > 0.0)
                            .sum();
                        let mut cur = head;
                        let mut best = None;
                        let mut best_diff = f64::INFINITY;
                        while cur != usize::MAX {
                            if cells[cur].profile.is_empty() {
                                let diff = (cells[cur].tau_sum - cell_sum).abs();
                                if diff < best_diff {
                                    best_diff = diff;
                                    best = Some(cur);
                                }
                            }
                            cur = next_dup[cur];
                        }
                        best
                    };
                    if let Some(i) = target {
                        let p = &mut cells[i].profile;
                        p.resize(n, 0.0);
                        for (a, &b) in p.iter_mut().zip(&t_cell[..n]) {
                            if b.is_finite() && b > 0.0 {
                                *a += b;
                            }
                        }
                    }
                }
            }
        }
    }

    TauAttribution {
        ion,
        v_lo_kms: v_lo,
        v_hi_kms: v_hi,
        velocity_kms: eval.pix.iter().map(|&p| eval.grid[p]).collect(),
        log_t,
        log_nh,
        log_z,
        s_kpc,
        mean_log_t,
        mean_log_nh,
        mean_log_z,
        mean_s_kpc,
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
        let coarse = SynthesisConfig {
            num_pixels: 151,
            b_turb_kms: 0.0,
            ..SynthesisConfig::default()
        };
        // Above MAX_SYNTHESIS_PIXELS fine points a strong line is split into a core and a wing.
        let split = SynthesisConfig { v_min_kms: -5000.0, v_max_kms: 5000.0, num_pixels: 5500, ..coarse.clone() };
        assert!(oversample_factor(ion, &samples, &split) * 5500 > crate::voigt::MAX_SYNTHESIS_PIXELS);
        // The wing is evaluated one point at a time there, by the scalar profile (equal to about 1e-12).
        for (cfg, tol) in [(coarse, 1e-12), (split, 1e-11)] {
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
                        (actual.tau[i] - ref_tau[i]).abs() <= tol * ref_tau[i].abs().max(1e-30),
                        "window=({v_lo},{v_hi}) pix={i}: {} vs {}",
                        actual.tau[i],
                        ref_tau[i]
                    );
                    if ref_tau[i] > 0.0 {
                        let exp_lt = ref_wt[i] / ref_tau[i];
                        let act_lt = actual.log_t[i].unwrap();
                        assert!(
                            (act_lt - exp_lt).abs() <= tol * exp_lt.abs().max(1.0),
                            "window=({v_lo},{v_hi}) log_t pix={i}: {act_lt} vs {exp_lt}"
                        );
                    } else {
                        assert!(actual.log_t[i].is_none());
                    }
                }
            }
        }
    }

    #[test]
    fn tau_attribution_wave103c_golden_parity() {
        // 96 contributing cells (> MAX_ATTRIBUTED_CELLS = 64) to exercise partial-selection top-K
        // and fused single-pass weighted mean normalization.
        let ion = IonId::CIV;
        let samples: Vec<RayCellSample> = (0..96usize)
            .map(|i| {
                let f = i as f64;
                let s = -120.0 + f * 2.5;
                let v = -180.0 + (i % 24) as f64 * 15.0;
                let temp = 1.5e4 * (1.0 + (i % 7) as f64 * 2.2);
                let nh = 1e-4 * (1.0 + (i % 5) as f64);
                let n_ion = 1.5e-10 * (1.0 + ((i * 17) % 31) as f64);
                let mut cell = slab(ion, 100 + i, s, v, temp, nh, n_ion);
                cell.z_zsun = 0.05 + 0.02 * (i % 9) as f64;
                cell
            })
            .collect();
        let cfg = SynthesisConfig {
            num_pixels: 161,
            b_turb_kms: 8.0,
            ..SynthesisConfig::default()
        };

        let got = attribute_tau(ion, &samples, &cfg, -220.0, 220.0);
        assert_eq!(got.num_contributing, 96);
        assert_eq!(got.cells.len(), MAX_ATTRIBUTED_CELLS);

        // Reference unoptimized multi-pass computation using CellTauEvaluator directly.
        let mut eval = CellTauEvaluator::new(ion, &samples, &cfg, -220.0, 220.0);
        let n = eval.pix.len();
        let mut ref_tau = vec![0.0_f64; n];
        let mut ref_wt = vec![0.0_f64; n];
        let mut ref_wnh = vec![0.0_f64; n];
        let mut ref_wz = vec![0.0_f64; n];
        let mut ref_ws = vec![0.0_f64; n];
        let mut buf = vec![0.0_f64; n];
        let mut ref_cells: Vec<(usize, f64)> = Vec::new();
        for cell in &samples {
            if !eval.eval_cell_into(cell, &mut buf) {
                continue;
            }
            let lt = cell.temp_k.max(1.0).log10();
            let lnh = cell.nh_cm3.max(1e-30).log10();
            let lz = cell.z_zsun.max(1e-10).log10();
            let mut sum = 0.0;
            for i in 0..n {
                let w = buf[i];
                if w != 0.0 {
                    ref_tau[i] += w;
                    ref_wt[i] += w * lt;
                    ref_wnh[i] += w * lnh;
                    ref_wz[i] += w * lz;
                    ref_ws[i] += w * cell.s_kpc;
                    sum += w;
                }
            }
            if sum > 0.0 {
                ref_cells.push((cell.cell_index, sum));
            }
        }
        let ref_tot: f64 = ref_tau.iter().sum();
        assert!((got.tau_total - ref_tot).abs() <= 1e-12 * ref_tot.abs().max(1.0));
        for i in 0..n {
            assert!((got.tau[i] - ref_tau[i]).abs() <= 1e-12 * ref_tau[i].abs().max(1e-30));
            if ref_tau[i] > 0.0 {
                let check = |act: Option<f64>, num: f64, label: &str| {
                    let exp = num / ref_tau[i];
                    let v = act.unwrap();
                    assert!(
                        (v - exp).abs() <= 1e-12 * exp.abs().max(1.0),
                        "{label}[{i}]: {v} vs {exp}"
                    );
                };
                check(got.log_t[i], ref_wt[i], "log_t");
                check(got.log_nh[i], ref_wnh[i], "log_nh");
                check(got.log_z[i], ref_wz[i], "log_z");
                check(got.s_kpc[i], ref_ws[i], "s_kpc");
            }
        }
        let check_mean = |act: Option<f64>, arr: &[f64], label: &str| {
            let exp = arr.iter().sum::<f64>() / ref_tot;
            let v = act.unwrap();
            assert!(
                (v - exp).abs() <= 1e-12 * exp.abs().max(1.0),
                "{label}: {v} vs {exp}"
            );
        };
        check_mean(got.mean_log_t, &ref_wt, "mean_log_t");
        check_mean(got.mean_log_nh, &ref_wnh, "mean_log_nh");
        check_mean(got.mean_log_z, &ref_wz, "mean_log_z");
        check_mean(got.mean_s_kpc, &ref_ws, "mean_s_kpc");

        ref_cells.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        ref_cells.truncate(MAX_ATTRIBUTED_CELLS);
        for (act, &(exp_idx, exp_sum)) in got.cells.iter().zip(&ref_cells) {
            assert_eq!(act.cell_index, exp_idx);
            assert!((act.tau_sum - exp_sum).abs() <= 1e-12 * exp_sum.abs().max(1.0));
            let exp_frac = exp_sum / ref_tot;
            assert!((act.fraction - exp_frac).abs() <= 1e-12 * exp_frac.abs().max(1.0));
        }

        // Empty window short-circuit parity
        let empty = attribute_tau(ion, &samples, &cfg, 5000.0, 5100.0);
        assert!(empty.tau.is_empty() && empty.cells.is_empty() && empty.tau_total == 0.0);
    }

    #[test]
    fn non_finite_metadata_does_not_poison_weighted_means_or_tau() {
        let ion = IonId::CIV;
        let cfg = SynthesisConfig::default();

        // Single contributing cell with non-finite s_kpc, nh_cm3, and z_zsun.
        let mut corrupt = slab(ion, 42, f64::NAN, 0.0, 1.0e5, f64::INFINITY, 3e-9);
        corrupt.z_zsun = f64::INFINITY;
        let solo = attribute_tau(ion, std::slice::from_ref(&corrupt), &cfg, -600.0, 600.0);
        let full_solo = synthesize_ion_spectrum(ion, std::slice::from_ref(&corrupt), &cfg);
        assert_eq!(solo.tau.len(), full_solo.tau.len());
        for (x, y) in solo.tau.iter().zip(&full_solo.tau) {
            assert!((x - y).abs() <= 1e-12 * y.abs().max(1e-30));
        }
        assert!(solo.tau_total > 0.0);
        assert!((solo.mean_log_t.unwrap() - 5.0).abs() < 1e-6);
        assert!(solo.mean_s_kpc.is_none());
        assert!(solo.mean_log_nh.is_none());
        assert!(solo.mean_log_z.is_none());
        assert!(solo.s_kpc.iter().all(Option::is_none));
        assert!(solo.log_nh.iter().all(Option::is_none));
        assert!(solo.log_z.iter().all(Option::is_none));
        assert_eq!(solo.cells.len(), 1);
        assert!(solo.cells[0].s_kpc.is_finite());
        assert!(solo.cells[0].log_nh.is_finite());
        assert!(solo.cells[0].log_z.is_finite());

        // Mix of valid + corrupt cells overlapping at the same velocity:
        // tau must match the full spectrum, and weighted means must match the valid cell without bias.
        let valid = slab(ion, 7, 25.0, 0.0, 1.0e4, 1e-3, 3e-9);
        let samples = vec![valid, corrupt];
        let mixed = attribute_tau(ion, &samples, &cfg, -600.0, 600.0);
        let full_mixed = synthesize_ion_spectrum(ion, &samples, &cfg);
        for (x, y) in mixed.tau.iter().zip(&full_mixed.tau) {
            assert!((x - y).abs() <= 1e-12 * y.abs().max(1e-30));
        }
        assert!((mixed.mean_s_kpc.unwrap() - 25.0).abs() < 1e-9);
        assert!((mixed.mean_log_nh.unwrap() + 3.0).abs() < 1e-9);
        assert!((mixed.mean_log_z.unwrap() - 0.3_f64.log10()).abs() < 1e-9);
        assert!(mixed.mean_log_t.unwrap().is_finite());
        assert!(mixed
            .s_kpc
            .iter()
            .flatten()
            .all(|v| v.is_finite() && (*v - 25.0).abs() < 1e-9));
        assert!(mixed
            .log_nh
            .iter()
            .flatten()
            .all(|v| v.is_finite() && (*v + 3.0).abs() < 1e-9));
        assert!(mixed
            .log_z
            .iter()
            .flatten()
            .all(|v| v.is_finite() && (*v - 0.3_f64.log10()).abs() < 1e-9));
    }

    #[test]
    fn non_finite_window_bounds_return_empty_finite_attribution() {
        let (ion, samples, cfg) = two_slabs();
        for (v_lo, v_hi) in [
            (f64::NAN, 100.0),
            (-100.0, f64::NAN),
            (f64::NAN, f64::NAN),
            (f64::NEG_INFINITY, 100.0),
            (-100.0, f64::INFINITY),
        ] {
            let a = attribute_tau(ion, &samples, &cfg, v_lo, v_hi);
            assert!(a.v_lo_kms.is_finite() && a.v_hi_kms.is_finite());
            assert!(a.velocity_kms.is_empty());
            assert!(a.tau.is_empty());
            assert!(a.cells.is_empty());
            assert_eq!(a.tau_total, 0.0);
            assert_eq!(a.num_contributing, 0);
            assert!(a.mean_log_t.is_none());
            assert!(a.mean_log_nh.is_none());
            assert!(a.mean_log_z.is_none());
            assert!(a.mean_s_kpc.is_none());
        }
    }

    #[test]
    fn cell_profiles_sum_to_tau_sum_and_json_contract_holds() {
        let (ion, samples, cfg) = two_slabs();
        let plain = attribute_tau(ion, &samples, &cfg, -600.0, 600.0);
        assert!(plain.cells.iter().all(|c| c.profile.is_empty()));
        let a = attribute_tau_with_profiles(ion, &samples, &cfg, -600.0, 600.0, true);
        assert_eq!(a.cells.len(), 2);
        for c in &a.cells {
            assert_eq!(c.profile.len(), a.velocity_kms.len());
            let sum: f64 = c.profile.iter().sum();
            assert!((sum - c.tau_sum).abs() <= 1e-9 * c.tau_sum.max(1e-30));
        }
        let total: Vec<f64> = (0..a.tau.len())
            .map(|i| a.cells.iter().map(|c| c.profile[i]).sum())
            .collect();
        for (t, x) in a.tau.iter().zip(&total) {
            assert!((t - x).abs() <= 1e-9 * t.abs().max(1e-30));
        }
        // Keys the UI reads (ui/src/lib/cellContribution.ts).
        let j = serde_json::to_value(&a).unwrap();
        for k in ["velocity_kms", "tau", "tau_total", "num_contributing", "cells"] {
            assert!(j.get(k).is_some(), "missing {k}");
        }
        for k in ["cell_index", "s_kpc", "v_los_kms", "log_t", "log_nh", "log_z", "tau_sum", "fraction", "profile"] {
            assert!(j["cells"][0].get(k).is_some(), "missing cells[0].{k}");
        }
        let plain_json = serde_json::to_value(&plain).unwrap();
        assert!(plain_json["cells"][0].get("profile").is_none());
    }

    #[test]
    fn cell_profiles_keep_one_profile_per_entry_when_a_cell_is_entered_twice() {
        let ion = IonId::CIV;
        let samples = vec![
            slab(ion, 7, -40.0, -200.0, 1.0e4, 1e-3, 3e-9),
            slab(ion, 7, 80.0, 150.0, 1.0e4, 1e-3, 3e-9),
        ];
        let a = attribute_tau_with_profiles(ion, &samples, &SynthesisConfig::default(), -600.0, 600.0, true);
        assert_eq!(a.cells.len(), 2);
        for c in &a.cells {
            let sum: f64 = c.profile.iter().sum();
            assert!((sum - c.tau_sum).abs() <= 1e-9 * c.tau_sum.max(1e-30));
        }
    }

    #[test]
    fn edge_cases_empty_single_zero_temp_saturated_and_overflow_cells_stay_finite() {
        let ion = IonId::HI;
        let cfg = SynthesisConfig::default();

        // 1. Single-cell zero-density and zero-velocity window (v_lo == v_hi)
        let zero_cell = slab(ion, 0, 0.0, 0.0, 1.0e4, 1e-3, 0.0);
        let a_zero = attribute_tau(ion, &[zero_cell], &cfg, -200.0, 200.0);
        assert_eq!(a_zero.tau_total, 0.0);
        assert_eq!(a_zero.num_contributing, 0);
        assert!(a_zero.cells.is_empty());
        assert!(a_zero.log_t.iter().all(Option::is_none));
        assert!(a_zero.mean_log_t.is_none());

        // Degenerate zero-width velocity window hitting at most one pixel
        let one_cell = slab(ion, 1, 0.0, 0.0, 1.0e4, 1e-3, 1.0e-8);
        let a_pt = attribute_tau(ion, std::slice::from_ref(&one_cell), &cfg, 0.0, 0.0);
        assert!(a_pt.velocity_kms.len() <= 1);
        assert!(a_pt.tau_total.is_finite() && a_pt.tau.iter().all(|v| v.is_finite()));

        // 2. Non-positive temp_k, nh_cm3, z_zsun and -0.0/+0.0 duplicate wrap pair with profiles enabled
        let mut edge_cell_neg = slab(ion, 5, -0.0, -20.0, 0.0, -1.0, 3.0e-9);
        edge_cell_neg.z_zsun = -0.5;
        let edge_cell_pos = slab(ion, 5, 0.0, 20.0, 1.0e4, 1e-3, 4.0e-9);
        let a_edge = attribute_tau_with_profiles(
            ion,
            &[edge_cell_neg, edge_cell_pos],
            &cfg,
            -200.0,
            200.0,
            true,
        );
        assert_eq!(a_edge.cells.len(), 2);
        assert!(a_edge.tau_total.is_finite() && a_edge.tau_total > 0.0);
        for c in &a_edge.cells {
            assert!(c.log_t.is_finite());
            assert!(c.log_nh.is_finite());
            assert!(c.log_z.is_finite());
            assert!(c.s_kpc.is_finite());
            assert_eq!(c.profile.len(), a_edge.velocity_kms.len());
            assert!(c.profile.iter().all(|v| v.is_finite()));
            let psum: f64 = c.profile.iter().sum();
            assert!((psum - c.tau_sum).abs() <= 1e-9 * c.tau_sum.max(1e-30));
        }

        // Subnormal tau_total preserves unit fraction instead of overflowing 1.0 / tau_total
        let subnormal_cell = slab(ion, 6, 0.0, 3.0e154, 1.0e4, 1e-3, 1.0e-8);
        let a_sub = attribute_tau(ion, &[subnormal_cell], &cfg, -5.0, 5.0);
        assert!(a_sub.tau_total > 0.0 && !(1.0 / a_sub.tau_total).is_finite());
        assert_eq!(a_sub.cells.len(), 1);
        assert!((a_sub.cells[0].fraction - 1.0).abs() < 1e-12);

        // 3. Heavily saturated column + overflowing n_ion*dl_kpc cell stay completely finite
        let sat = slab(ion, 2, 10.0, 0.0, 1.0e4, 1.0, 1.0e-2);
        let mut overflow = slab(ion, 3, 20.0, 0.0, 1.0e4, 1.0, 1.0e295);
        overflow.dl_kpc = 10.0;
        let a_sat = attribute_tau_with_profiles(ion, &[sat, overflow], &cfg, -600.0, 600.0, true);
        assert!(a_sat.tau_total.is_finite() && a_sat.tau_total > 100.0);
        assert!(a_sat.tau.iter().all(|v| v.is_finite() && *v >= 0.0));
        assert_eq!(a_sat.num_contributing, 1);
        assert_eq!(a_sat.cells[0].cell_index, 2);
        assert!((a_sat.cells[0].fraction - 1.0).abs() < 1e-12);
        assert!(a_sat.mean_log_t.is_some_and(f64::is_finite));
        assert!(a_sat.cells[0].profile.iter().all(|v| v.is_finite() && *v >= 0.0));

        // 4. All-NaN cell metadata and densities produce clean empty attribution
        let mut nan_cell = slab(ion, 9, f64::NAN, f64::NAN, f64::NAN, f64::NAN, f64::NAN);
        nan_cell.dl_kpc = f64::NAN;
        nan_cell.z_zsun = f64::NAN;
        let a_nan = attribute_tau(ion, &[nan_cell], &cfg, -600.0, 600.0);
        assert_eq!(a_nan.tau_total, 0.0);
        assert_eq!(a_nan.num_contributing, 0);
        assert!(a_nan.cells.is_empty());
        assert!(a_nan.tau.iter().all(|&v| v == 0.0));

        // 5. Degenerate cfg.num_pixels = 0 or 1 stays finite (sanitized by SynthesisConfig)
        let cfg_small = SynthesisConfig {
            num_pixels: 1,
            ..SynthesisConfig::default()
        };
        let a_small = attribute_tau(ion, &[one_cell], &cfg_small, -600.0, 600.0);
        assert!(a_small.tau_total.is_finite());
        assert!(a_small.tau.iter().all(|v| v.is_finite()));
    }
}
