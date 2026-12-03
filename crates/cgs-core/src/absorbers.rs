//! SPICE absorber extraction along a sightline.
//!
//! Implements the Simple Procedure for Iterative Cloud Extraction from SALSA
//! (Boyd et al. 2020, JOSS; salsa.readthedocs.io, "Absorber Extraction"): cut the ion
//! number density at the level that holds `frac` of the remaining column, take the
//! contiguous runs of cells above the cut as absorbers, mask them and repeat on the
//! unmasked column until it falls below `log_n_min`. Touching pieces whose
//! column-weighted velocities differ by less than `velocity_res_kms` are merged, and
//! absorbers below `log_n_min` are dropped. Pure post-processing of [`RayCellSample`]s.

use crate::ionization::IonId;
use crate::raycast::RayCellSample;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};

const KPC_TO_CM: f64 = 3.085677581491367e21;
/// Smallest accepted `frac`. Each pass removes at least `frac` of the remaining
/// column, so this bounds the pass count to ~ln(N_tot/N_min)/frac (about 350 at worst).
const MIN_FRAC: f64 = 0.1;

/// SPICE parameters (SALSA defaults: `frac = 0.8`, `velocity_res = 10 km/s`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SpiceConfig {
    /// Fraction of the remaining column held by the cells above each density cut.
    pub frac: f64,
    /// Touching pieces closer than this in column-weighted v_los are one absorber [km/s].
    pub velocity_res_kms: f64,
    /// Minimum absorber log10 N [cm^-2]; `None` uses [`default_log_n_min`] per ion.
    pub log_n_min: Option<f64>,
}

impl Default for SpiceConfig {
    fn default() -> Self {
        Self {
            frac: 0.8,
            velocity_res_kms: 10.0,
            log_n_min: None,
        }
    }
}

impl SpiceConfig {
    /// Reject non-finite or out-of-range parameters (request trust boundary).
    pub fn validate(&self) -> Result<(), String> {
        if !(self.frac.is_finite() && (MIN_FRAC..=1.0).contains(&self.frac)) {
            return Err(format!(
                "spice.frac must be in [{MIN_FRAC}, 1], got {}",
                self.frac
            ));
        }
        if !(self.velocity_res_kms.is_finite() && (0.0..=1000.0).contains(&self.velocity_res_kms)) {
            return Err(format!(
                "spice.velocity_res_kms must be in [0, 1000], got {}",
                self.velocity_res_kms
            ));
        }
        if let Some(v) = self.log_n_min {
            if !(v.is_finite() && (8.0..=23.0).contains(&v)) {
                return Err(format!("spice.log_n_min must be in [8, 23], got {v}"));
            }
        }
        Ok(())
    }
}

/// Default minimum absorber column per ion. H I, C IV and O VI follow SALSA's
/// `default_cloud_dict` (salsa/utils/defaults.py: H I 12.5, C IV 13, O VI 12.8);
/// Mg II 12 (weak Mg II systems) and 13 for the rest are this project's choice.
pub fn default_log_n_min(ion: IonId) -> f64 {
    match ion {
        IonId::HI => 12.5,
        IonId::OVI => 12.8,
        IonId::MgII => 12.0,
        _ => 13.0,
    }
}

/// One extracted absorber: a contiguous run of cells along the ray.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Absorber {
    /// Ion short name (e.g. `"OVI"`).
    pub ion: String,
    /// First sample index into the ray's cell samples, which the routes return only
    /// when the request sets `include_samples` (the UI does not).
    pub sample_start: usize,
    /// One past the last sample index.
    pub sample_end: usize,
    /// Path coordinate of the near edge of the first cell [kpc].
    pub s_start_kpc: f64,
    /// Path coordinate of the far edge of the last cell [kpc].
    pub s_end_kpc: f64,
    /// log10 column density [cm^-2].
    pub log_n: f64,
    /// Column-weighted line-of-sight velocity [km/s].
    pub v_los_kms: f64,
    /// Column-weighted spread of the bulk v_los only, no thermal part (not a b-value) [km/s].
    pub sigma_v_kms: f64,
    /// Column-weighted mean log10 T [K].
    pub log_t: f64,
    /// Column-weighted mean log10 n_H [cm^-3].
    pub log_nh: f64,
    /// Column-weighted mean log10 Z [Zsun].
    pub log_z: f64,
}

fn cell_columns(samples: &[RayCellSample], k: usize) -> Vec<f64> {
    samples
        .iter()
        .map(|s| {
            let c = s.ion_densities[k] * s.dl_kpc * KPC_TO_CM;
            if c.is_finite() && c > 0.0 {
                c
            } else {
                0.0
            }
        })
        .collect()
}

#[inline]
fn finite_or(x: f64, fallback: f64) -> f64 {
    if x.is_finite() {
        x
    } else {
        fallback
    }
}

/// Single-pass absorber summary reusing precomputed total column `n` and column-weighted `nv`.
fn summarize(
    samples: &[RayCellSample],
    col: &[f64],
    ion: IonId,
    a: usize,
    b: usize,
    n: f64,
    nv: f64,
) -> Absorber {
    let inv_n = 1.0 / n.max(f64::MIN_POSITIVE);
    let v = nv * inv_n;
    let mut sum_var = 0.0_f64;
    let mut sum_log_t = 0.0_f64;
    let mut sum_log_nh = 0.0_f64;
    let mut sum_log_z = 0.0_f64;
    for i in a..b {
        let c = col[i];
        let s = &samples[i];
        let dv = finite_or(s.v_los_kms, 0.0) - v;
        sum_var += c * dv * dv;
        sum_log_t += c * finite_or(s.temp_k, 1.0).max(1.0).log10();
        sum_log_nh += c * finite_or(s.nh_cm3, 1e-30).max(1e-30).log10();
        sum_log_z += c * finite_or(s.z_zsun, 1e-10).max(1e-10).log10();
    }
    let var = sum_var * inv_n;
    Absorber {
        ion: ion.spec().name.to_string(),
        sample_start: a,
        sample_end: b,
        s_start_kpc: samples[a].s_kpc - 0.5 * samples[a].dl_kpc,
        s_end_kpc: samples[b - 1].s_kpc + 0.5 * samples[b - 1].dl_kpc,
        log_n: n.log10(),
        v_los_kms: v,
        sigma_v_kms: var.max(0.0).sqrt(),
        log_t: sum_log_t * inv_n,
        log_nh: sum_log_nh * inv_n,
        log_z: sum_log_z * inv_n,
    }
}

/// Extract SPICE absorbers of one ion from ordered ray samples.
pub fn spice_extract(samples: &[RayCellSample], ion: IonId, cfg: &SpiceConfig) -> Vec<Absorber> {
    let n = samples.len();
    let k = ion.index();
    let col = cell_columns(samples, k);
    let dens = |i: usize| samples[i].ion_densities[k];
    let n_min = 10f64.powf(cfg.log_n_min.unwrap_or_else(|| default_log_n_min(ion)));

    let mut masked: Vec<bool> = col.iter().map(|&c| c <= 0.0).collect();
    let mut pieces: Vec<(usize, usize)> = Vec::new();
    // Sort once, densest first; `retain` keeps the order, so each pass is O(n).
    let mut free: Vec<usize> = (0..n).filter(|&i| !masked[i]).collect();
    free.sort_unstable_by(|&a, &b| dens(b).total_cmp(&dens(a)));
    // Every pass masks at least the densest free cell, so n passes always suffice.
    for _ in 0..n {
        let mut remaining = 0.0_f64;
        free.retain(|&i| {
            if !masked[i] {
                remaining += col[i];
                true
            } else {
                false
            }
        });
        if free.is_empty() || remaining < n_min {
            break;
        }
        let target = cfg.frac * remaining;
        let mut acc = 0.0;
        let mut cutoff = dens(free[0]);
        for &i in &free {
            acc += col[i];
            cutoff = dens(i);
            if acc >= target {
                break;
            }
        }
        let first_new = pieces.len();
        let mut i = 0;
        while i < n {
            if masked[i] || dens(i) < cutoff {
                i += 1;
                continue;
            }
            let start = i;
            while i < n && !masked[i] && dens(i) >= cutoff {
                i += 1;
            }
            pieces.push((start, i));
        }
        for &(a, b) in &pieces[first_new..] {
            masked[a..b].fill(true);
        }
    }

    pieces.sort_unstable();
    // (start, end, N, sum N v): running sums keep chained merges linear.
    let mut merged: Vec<(usize, usize, f64, f64)> = Vec::with_capacity(pieces.len());
    let mean_v = |nn: f64, nv: f64| nv / nn.max(f64::MIN_POSITIVE);
    for (a, b) in pieces {
        let mut nn = 0.0_f64;
        let mut nv = 0.0_f64;
        for i in a..b {
            let c = col[i];
            nn += c;
            nv += c * finite_or(samples[i].v_los_kms, 0.0);
        }
        if let Some(last) = merged.last_mut() {
            if last.1 == a && (mean_v(last.2, last.3) - mean_v(nn, nv)).abs() < cfg.velocity_res_kms
            {
                last.1 = b;
                last.2 += nn;
                last.3 += nv;
                continue;
            }
        }
        merged.push((a, b, nn, nv));
    }

    merged
        .into_iter()
        .filter(|m| m.2 >= n_min)
        .map(|(a, b, nn, nv)| summarize(samples, &col, ion, a, b, nn, nv))
        .collect()
}

/// Extract absorbers for several ions in parallel, in the order of `ions`.
pub fn spice_extract_ions(
    samples: &[RayCellSample],
    ions: &[IonId],
    cfg: &SpiceConfig,
) -> Vec<Absorber> {
    ions.par_iter()
        .flat_map_iter(|&ion| spice_extract(samples, ion, cfg))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ionization::NUM_IONS;

    /// 100 cells of 1 kpc; HI density `n` in the given cell ranges, zero elsewhere.
    fn ray(slabs: &[(usize, usize, f64, f64)]) -> Vec<RayCellSample> {
        (0..100)
            .map(|i| {
                let mut ion_densities = [0.0; NUM_IONS];
                let mut v = 0.0;
                for &(a, b, n, vel) in slabs {
                    if (a..b).contains(&i) {
                        ion_densities[IonId::HI.index()] = n;
                        v = vel;
                    }
                }
                RayCellSample {
                    s_kpc: i as f64 + 0.5,
                    dl_kpc: 1.0,
                    v_los_kms: v,
                    nh_cm3: 1e-3,
                    temp_k: 1e4,
                    z_zsun: 0.1,
                    cell_index: i,
                    ion_densities,
                }
            })
            .collect()
    }

    fn total_column(samples: &[RayCellSample]) -> f64 {
        cell_columns(samples, IonId::HI.index()).iter().sum()
    }

    #[test]
    fn one_slab_gives_one_absorber_with_exact_column() {
        let s = ray(&[(40, 46, 1e-8, 25.0)]);
        let abs = spice_extract(&s, IonId::HI, &SpiceConfig::default());
        assert_eq!(abs.len(), 1);
        let a = &abs[0];
        assert_eq!((a.sample_start, a.sample_end), (40, 46));
        assert!((a.s_start_kpc - 40.0).abs() < 1e-12 && (a.s_end_kpc - 46.0).abs() < 1e-12);
        // N = n dl = 1e-8 cm^-3 * 6 kpc
        let expected = (1e-8 * 6.0 * KPC_TO_CM).log10();
        assert!((a.log_n - expected).abs() < 1e-12);
        assert!((a.v_los_kms - 25.0).abs() < 1e-12 && a.sigma_v_kms < 1e-9);
        assert!((a.log_t - 4.0).abs() < 1e-12 && (a.log_nh + 3.0).abs() < 1e-12);
    }

    #[test]
    fn two_separated_slabs_give_two_absorbers() {
        let s = ray(&[(10, 15, 1e-8, -50.0), (70, 75, 3e-9, 80.0)]);
        let abs = spice_extract(&s, IonId::HI, &SpiceConfig::default());
        assert_eq!(abs.len(), 2);
        assert_eq!((abs[0].sample_start, abs[0].sample_end), (10, 15));
        assert_eq!((abs[1].sample_start, abs[1].sample_end), (70, 75));
        assert!((abs[0].v_los_kms + 50.0).abs() < 1e-9 && (abs[1].v_los_kms - 80.0).abs() < 1e-9);
        let sum: f64 = abs.iter().map(|a| 10f64.powf(a.log_n)).sum();
        assert!((sum / total_column(&s) - 1.0).abs() < 1e-12);
    }

    #[test]
    fn touching_pieces_merge_only_within_velocity_res() {
        // Dense core with a weaker wing: the wing is picked up on a later pass and
        // touches the core, so velocity alone decides whether they are one absorber.
        let close = ray(&[(40, 45, 1e-8, 0.0), (45, 50, 1e-9, 5.0)]);
        let far = ray(&[(40, 45, 1e-8, 0.0), (45, 50, 1e-9, 100.0)]);
        let cfg = SpiceConfig::default();
        let a = spice_extract(&close, IonId::HI, &cfg);
        assert_eq!(a.len(), 1);
        assert_eq!((a[0].sample_start, a[0].sample_end), (40, 50));
        let b = spice_extract(&far, IonId::HI, &cfg);
        assert_eq!(b.len(), 2);
        assert_eq!((b[1].sample_start, b[1].sample_end), (45, 50));
    }

    #[test]
    fn absorber_columns_never_exceed_total_and_weak_gas_is_dropped() {
        let mut s = ray(&[(20, 24, 1e-8, 0.0), (60, 63, 2e-9, 40.0)]);
        // Diffuse floor well below threshold in every other cell.
        for c in s.iter_mut() {
            let n = &mut c.ion_densities[IonId::HI.index()];
            if *n == 0.0 {
                *n = 1e-14;
            }
        }
        let abs = spice_extract(&s, IonId::HI, &SpiceConfig::default());
        let sum: f64 = abs.iter().map(|a| 10f64.powf(a.log_n)).sum();
        assert!(sum <= total_column(&s));
        assert!(abs.iter().all(|a| a.log_n >= 12.5));
        assert_eq!(abs.len(), 2);

        let weak = ray(&[(30, 31, 1e-12, 0.0)]);
        assert!(spice_extract(&weak, IonId::HI, &SpiceConfig::default()).is_empty());
        assert!(spice_extract(&[], IonId::HI, &SpiceConfig::default()).is_empty());
    }

    #[test]
    fn low_frac_still_extracts_down_to_log_n_min() {
        // 150 cells with HI density falling by 0.8 per cell from N ~ 1e21: each cell
        // holds 20% of what is left, so frac = 0.1 masks one cell per pass and needs
        // ~88 passes before the remainder drops below 10^12.5.
        let mut s = ray(&[]);
        s.extend(ray(&[]).into_iter().take(50).map(|mut c| {
            c.s_kpc += 100.0;
            c
        }));
        for (i, c) in s.iter_mut().enumerate() {
            c.ion_densities[IonId::HI.index()] = 0.065 * 0.8f64.powi(i as i32);
        }
        let cfg = SpiceConfig {
            frac: 0.1,
            ..Default::default()
        };
        assert!(cfg.validate().is_ok());
        let abs = spice_extract(&s, IonId::HI, &cfg);
        assert_eq!(abs.len(), 1);
        let total = total_column(&s);
        assert!(total > 1e20);
        let missed = total - 10f64.powf(abs[0].log_n);
        assert!(missed < 10f64.powf(12.5), "left {missed:e} unextracted");
    }

    #[test]
    fn extracted_pieces_below_log_n_min_are_dropped() {
        // Two separate weak slabs at 0.6 N_min each: together they pass the
        // remaining-column check, so both are extracted, then each is dropped.
        let n_cell = 0.6 * 10f64.powf(12.5) / KPC_TO_CM;
        let s = ray(&[(20, 21, n_cell, 0.0), (60, 61, n_cell, 200.0)]);
        assert!(spice_extract(&s, IonId::HI, &SpiceConfig::default()).is_empty());
        // Touching at the same velocity, they merge into one 1.2 N_min absorber.
        let t = ray(&[(20, 21, n_cell, 0.0), (21, 22, n_cell, 0.0)]);
        let abs = spice_extract(&t, IonId::HI, &SpiceConfig::default());
        assert_eq!(abs.len(), 1);
        assert!((abs[0].log_n - (1.2f64 * 10f64.powf(12.5)).log10()).abs() < 1e-12);
    }

    #[test]
    fn multi_ion_keeps_ion_order_and_config_validates() {
        let s = ray(&[(10, 15, 1e-8, 0.0)]);
        let abs = spice_extract_ions(&s, &[IonId::OVI, IonId::HI], &SpiceConfig::default());
        assert_eq!(abs.len(), 1);
        assert_eq!(abs[0].ion, "HI");
        assert!(SpiceConfig::default().validate().is_ok());
        for bad in [
            SpiceConfig {
                frac: 0.0,
                ..Default::default()
            },
            SpiceConfig {
                frac: 0.05,
                ..Default::default()
            },
            SpiceConfig {
                frac: f64::NAN,
                ..Default::default()
            },
            SpiceConfig {
                velocity_res_kms: -1.0,
                ..Default::default()
            },
            SpiceConfig {
                log_n_min: Some(f64::INFINITY),
                ..Default::default()
            },
        ] {
            assert!(bad.validate().is_err());
        }
    }

    #[test]
    fn test_wave98a_absorbers_golden_parity() {
        let mut samples = ray(&[(15, 22, 2.5e-8, -35.0), (22, 28, 4.0e-9, -31.0), (60, 68, 9.0e-9, 72.0)]);
        for (i, s) in samples.iter_mut().enumerate() {
            s.temp_k = 1.0e4 * (1.0 + 0.1 * (i as f64));
            s.nh_cm3 = 1.0e-3 * (1.0 + 0.02 * (i as f64));
            s.z_zsun = 0.1 + 0.005 * (i as f64);
            s.v_los_kms += 0.3 * ((i % 5) as f64 - 2.0);
        }
        let cfg = SpiceConfig::default();
        let abs = spice_extract(&samples, IonId::HI, &cfg);
        assert_eq!(abs.len(), 2);

        let col = cell_columns(&samples, IonId::HI.index());
        for a in &abs {
            let n: f64 = col[a.sample_start..a.sample_end].iter().sum();
            let v: f64 = (a.sample_start..a.sample_end)
                .map(|i| col[i] * samples[i].v_los_kms)
                .sum::<f64>()
                / n;
            let var: f64 = (a.sample_start..a.sample_end)
                .map(|i| col[i] * (samples[i].v_los_kms - v).powi(2))
                .sum::<f64>()
                / n;
            let log_t: f64 = (a.sample_start..a.sample_end)
                .map(|i| col[i] * samples[i].temp_k.log10())
                .sum::<f64>()
                / n;
            let log_nh: f64 = (a.sample_start..a.sample_end)
                .map(|i| col[i] * samples[i].nh_cm3.log10())
                .sum::<f64>()
                / n;
            let log_z: f64 = (a.sample_start..a.sample_end)
                .map(|i| col[i] * samples[i].z_zsun.log10())
                .sum::<f64>()
                / n;
            assert!((a.log_n - n.log10()).abs() <= 1e-12);
            assert!((a.v_los_kms - v).abs() <= 1e-12);
            assert!((a.sigma_v_kms - var.sqrt()).abs() <= 1e-12);
            assert!((a.log_t - log_t).abs() <= 1e-12);
            assert!((a.log_nh - log_nh).abs() <= 1e-12);
            assert!((a.log_z - log_z).abs() <= 1e-12);
        }
    }
}
