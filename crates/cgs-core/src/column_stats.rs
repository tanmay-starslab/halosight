//! Pixel statistics of a projected column-density map.
//!
//! Every pixel of a full-precision `N [cm^-2]` map is one sightline, so a 256^2 map gives 65 536
//! sightlines instead of the <= 256 rays of a ray survey. From the map this module returns
//!
//! 1. the column density distribution function `f(N, X) = d^2 n / (dN dX)` in 0.1 dex bins,
//! 2. differential `f_c(R)` and cumulative `f_c(<R)` covering fractions above one or more
//!    `log10 N` thresholds, in bins of `R / R_vir`,
//! 3. the 16th, 50th and 84th percentile `log10 N` in the same radial bins.
//!
//! These are halo-region statistics, not a cosmic CDDF: the path is only the depth of the loaded
//! gas around one halo, so `f(N, X)` is biased high relative to a random-sightline survey.
//!
//! The absorption path per pixel is `dX = (H0 / c) (1 + z)^3 L`, with `L` the proper depth of
//! the projection (Bahcall & Peebles 1969; dX/dz = (1+z)^2 H0 / H(z), and dz = (1+z) H dl / c).

use crate::ionization::IonId;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};

const C_KMS: f64 = 299_792.458;
const KPC_PER_MPC: f64 = 1000.0;
/// CDDF bins per dex (0.1 dex bins). Bins are `[lo, lo + 0.1)`; a column within float rounding
/// of an edge (e.g. an `f32` that is not exactly `10^k`) can land on either side.
const CDDF_BINS_PER_DEX: f64 = 10.0;
/// CDDF histogram range in `log10 N`; pixels outside still count towards the total path.
const CDDF_LOG_N_MIN: f64 = 8.0;
const CDDF_LOG_N_MAX: f64 = 24.0;
/// `log10 N` assigned to empty pixels (`N <= 1 cm^-2`) in the percentile profiles.
pub const LOG_N_FLOOR: f64 = 0.0;
pub const MAX_RADIAL_BINS: usize = 100;
pub const MAX_THRESHOLDS: usize = 8;

/// Inputs describing the map geometry and cosmology.
#[derive(Debug, Clone)]
pub struct ColumnStatsConfig {
    /// Pixel size [proper kpc].
    pub pix_kpc: f64,
    /// Halo virial radius [kpc]; radii are reported as `R / R_vir`.
    pub rvir_kpc: f64,
    /// Proper line-of-sight depth of the projection [kpc] (sets `dX` per pixel).
    pub depth_kpc: f64,
    pub redshift: f64,
    /// Hubble constant of the snapshot cosmology [km/s/Mpc] (sets `dX/dl`).
    pub h0_kms_mpc: f64,
    /// `log10 N` thresholds for the covering fractions.
    pub thresholds: Vec<f64>,
    pub n_radial_bins: usize,
    /// Outer radius of the profiles in `R / R_vir`; `<= 0` uses the circle inscribed in the map.
    pub r_max_rvir: f64,
}

/// Covering fraction above one threshold.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoveringFraction {
    pub log_n_min: f64,
    /// Differential `f_c` in each annulus (`None` when the annulus has no pixels).
    pub f_c: Vec<Option<f64>>,
    /// Cumulative `f_c(<R)` inside each annulus' outer edge (`None` when no pixels lie inside).
    pub f_c_cumulative: Vec<Option<f64>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnStats {
    pub n_pixels: usize,
    /// Absorption path of one pixel.
    pub dx_per_pixel: f64,
    /// CDDF bin centres in `log10 N` (0.1 dex bins, occupied range only).
    pub cddf_log_n: Vec<f64>,
    /// `f(N, X) = d^2 n / (dN dX)` [cm^2] (`None` when absorption path is zero or non-finite).
    pub cddf: Vec<Option<f64>>,
    pub cddf_count: Vec<u64>,
    /// Radial bin edges in `R / R_vir` (`n_bins + 1` values).
    pub r_rvir_edges: Vec<f64>,
    pub pixels_per_bin: Vec<usize>,
    pub log_n_p16: Vec<Option<f64>>,
    pub log_n_p50: Vec<Option<f64>>,
    pub log_n_p84: Vec<Option<f64>>,
    pub covering: Vec<CoveringFraction>,
}

/// Absorption path length per proper kpc at `redshift`, `dX/dl = (H0 / c) (1 + z)^3`.
/// Returns `0.0` if `h0_kms_mpc` is non-finite or `<= 0`, or if `redshift` is non-finite.
pub fn absorption_path_per_kpc(h0_kms_mpc: f64, redshift: f64) -> f64 {
    if !h0_kms_mpc.is_finite() || h0_kms_mpc <= 0.0 || !redshift.is_finite() {
        return 0.0;
    }
    let a_inv = 1.0 + redshift.max(0.0);
    let res = h0_kms_mpc / C_KMS / KPC_PER_MPC * a_inv * a_inv * a_inv;
    if res.is_finite() { res } else { 0.0 }
}

/// Default `log10 N` thresholds: the COS-Halos covering-fraction limits for O VI
/// (Tumlinson+11: 14.0, and 13.5 for weaker detections) and Mg II (Werk+13: 12.5), the
/// Lyman-limit value 17.2 for H I, and 13.5 for the other ions.
pub fn default_thresholds(ion: IonId) -> Vec<f64> {
    match ion {
        IonId::OVI => vec![13.5, 14.0],
        IonId::MgII => vec![12.5],
        IonId::HI => vec![14.0, 17.2],
        _ => vec![13.5],
    }
}

/// Nearest-rank percentile of an ascending slice (`p` in `[0, 1]`).
fn percentile_sorted(sorted: &[f64], p: f64) -> Option<f64> {
    if sorted.is_empty() {
        return None;
    }
    let idx = (p.clamp(0.0, 1.0) * (sorted.len() - 1) as f64).round() as usize;
    let val = sorted[idx.min(sorted.len() - 1)];
    val.is_finite().then_some(val)
}

/// CDDF, covering fractions and `log N` percentiles of a row-major `width x height` column map
/// [cm^-2] centred on the halo (pixel centres at `(i + 0.5 - width / 2) * pix_kpc`).
pub fn column_statistics(
    values: &[f32],
    width: usize,
    height: usize,
    cfg: &ColumnStatsConfig,
) -> ColumnStats {
    let n_pix = width.saturating_mul(height).min(values.len());
    let n_cddf = ((CDDF_LOG_N_MAX - CDDF_LOG_N_MIN) * CDDF_BINS_PER_DEX) as usize;
    let lo_idx = (CDDF_LOG_N_MIN * CDDF_BINS_PER_DEX) as i64;

    // (2) + (3) radial profile geometry in R / R_vir.
    // shortcut: rvir <= 0 falls back to R in kpc rather than failing; callers pass a real R_vir.
    let rvir = if cfg.rvir_kpc.is_finite() && cfg.rvir_kpc > 0.0 {
        cfg.rvir_kpc
    } else {
        1.0
    };
    let pix_kpc = if cfg.pix_kpc.is_finite() && cfg.pix_kpc > 0.0 {
        cfg.pix_kpc
    } else {
        0.0
    };
    let (half_w, half_h) = (width as f64 * 0.5, height as f64 * 0.5);
    let r_max = if cfg.r_max_rvir.is_finite() && cfg.r_max_rvir > 0.0 {
        cfg.r_max_rvir
    } else {
        half_w.min(half_h) * pix_kpc / rvir
    };
    let nb = cfg.n_radial_bins.clamp(1, MAX_RADIAL_BINS);
    let dr = r_max / nb as f64;
    let edge_dr = if dr.is_finite() && dr > 0.0 { dr } else { 0.0 };
    let raw_scale = if edge_dr > 0.0 && pix_kpc > 0.0 && width > 0 {
        pix_kpc / (rvir * edge_dr)
    } else {
        0.0
    };
    let do_radial = raw_scale.is_finite() && raw_scale > 0.0;
    let scale = if do_radial { raw_scale } else { 0.0 };
    let nb_f = nb as f64;
    let nb_sq = nb_f * nb_f;

    // Single Rayon-parallel row-chunked pass computing log10(N) on the fly (eliminates the
    // full-map log_n allocation) for both CDDF counts and radial bins.
    // Finite pixels with N > 1 cm^-2 store log10(N); finite pixels with N <= 1 cm^-2 are
    // censored (NEG_INFINITY so quantiles landing on censored pixels return None rather than
    // a fabricated 0.0); non-finite pixels (NaN/Inf) are excluded from all counts.
    let mut counts = vec![0u64; n_cddf];
    let mut valid_n_pix = 0usize;
    let bins: Vec<Vec<f64>> = if width > 0 && n_pix > 0 {
        let chunks: Vec<(usize, Vec<u64>, Vec<Vec<f64>>)> = values[..n_pix]
            .par_chunks(width)
            .enumerate()
            .fold(
                || (0usize, vec![0u64; n_cddf], vec![Vec::new(); nb]),
                |(mut local_valid, mut local_counts, mut local_bins), (y, row_vals)| {
                    let v = (y as f64 + 0.5 - half_h) * scale;
                    let v2 = v * v;
                    let row_in_radius = do_radial && v2 < nb_sq;
                    for (x, &raw) in row_vals.iter().enumerate() {
                        let val = raw as f64;
                        if !val.is_finite() {
                            continue;
                        }
                        local_valid += 1;
                        let l = if val > 1.0 {
                            let lg = val.log10();
                            let cb = (lg * CDDF_BINS_PER_DEX).floor() as i64 - lo_idx;
                            if (0..n_cddf as i64).contains(&cb) {
                                local_counts[cb as usize] += 1;
                            }
                            lg
                        } else {
                            f64::NEG_INFINITY
                        };
                        if row_in_radius {
                            let u = (x as f64 + 0.5 - half_w) * scale;
                            let r2 = u * u + v2;
                            if r2 < nb_sq {
                                let b = r2.sqrt() as usize;
                                if b < nb {
                                    local_bins[b].push(l);
                                }
                            }
                        }
                    }
                    (local_valid, local_counts, local_bins)
                },
            )
            .collect();

        for (local_valid, local_counts, _) in &chunks {
            valid_n_pix += *local_valid;
            for (dst, &src) in counts.iter_mut().zip(local_counts) {
                *dst += src;
            }
        }

        (0..nb)
            .into_par_iter()
            .map(|b| {
                let total_len: usize = chunks.iter().map(|(_, _, lb)| lb[b].len()).sum();
                let mut merged = Vec::with_capacity(total_len);
                for (_, _, lb) in &chunks {
                    merged.extend_from_slice(&lb[b]);
                }
                merged.sort_unstable_by(f64::total_cmp);
                merged
            })
            .collect()
    } else {
        vec![Vec::new(); nb]
    };

    // (1) CDDF over all valid (finite) pixels: f = count / (N_valid dX dN).
    let dx_per_pixel = if cfg.h0_kms_mpc.is_finite()
        && cfg.h0_kms_mpc > 0.0
        && cfg.redshift.is_finite()
        && cfg.depth_kpc.is_finite()
        && cfg.depth_kpc > 0.0
    {
        let dx = absorption_path_per_kpc(cfg.h0_kms_mpc, cfg.redshift) * cfg.depth_kpc;
        if dx.is_finite() && dx > 0.0 {
            dx
        } else {
            0.0
        }
    } else {
        0.0
    };
    let path_total = valid_n_pix as f64 * dx_per_pixel;
    let (mut cddf_log_n, mut cddf, mut cddf_count) = (Vec::new(), Vec::new(), Vec::new());
    if let (Some(first), Some(last)) = (
        counts.iter().position(|&c| c > 0),
        counts.iter().rposition(|&c| c > 0),
    ) {
        let span_bins = last + 1 - first;
        cddf_log_n.reserve(span_bins);
        cddf.reserve(span_bins);
        cddf_count.reserve(span_bins);
        let inv_bins_per_dex = 1.0 / CDDF_BINS_PER_DEX;
        let half_step = 0.5 * inv_bins_per_dex;
        let path_valid = path_total.is_finite() && path_total > 0.0;
        let inv_path_total = if path_valid { 1.0 / path_total } else { 0.0 };
        let mut pow_lo = 10f64.powf((lo_idx + first as i64) as f64 * inv_bins_per_dex);
        for (b, &c) in counts.iter().enumerate().take(last + 1).skip(first) {
            let lo = (lo_idx + b as i64) as f64 * inv_bins_per_dex;
            let pow_hi = 10f64.powf((lo_idx + b as i64 + 1) as f64 * inv_bins_per_dex);
            let d_n = pow_hi - pow_lo;
            pow_lo = pow_hi;
            cddf_log_n.push(lo + half_step);
            cddf.push(if path_valid {
                let v = (c as f64 * inv_path_total) / d_n;
                v.is_finite().then_some(v)
            } else {
                None
            });
            cddf_count.push(c);
        }
    }

    let thresholds: Vec<f64> = cfg
        .thresholds
        .iter()
        .copied()
        .filter(|t| t.is_finite())
        .take(MAX_THRESHOLDS)
        .collect();
    let covering = thresholds
        .iter()
        .map(|&t| {
            let (mut hits_cum, mut n_cum) = (0usize, 0usize);
            let mut f_c = Vec::with_capacity(nb);
            let mut f_c_cumulative = Vec::with_capacity(nb);
            for b in &bins {
                let hits = b.len() - b.partition_point(|&x| x < t);
                hits_cum += hits;
                n_cum += b.len();
                f_c.push(if b.is_empty() {
                    None
                } else {
                    Some(hits as f64 / b.len() as f64)
                });
                f_c_cumulative.push(if n_cum == 0 {
                    None
                } else {
                    Some(hits_cum as f64 / n_cum as f64)
                });
            }
            CoveringFraction {
                log_n_min: t,
                f_c,
                f_c_cumulative,
            }
        })
        .collect();

    ColumnStats {
        n_pixels: valid_n_pix,
        dx_per_pixel,
        cddf_log_n,
        cddf,
        cddf_count,
        r_rvir_edges: (0..=nb)
            .map(|i| {
                let e = i as f64 * edge_dr;
                if e.is_finite() {
                    e
                } else if r_max.is_finite() {
                    r_max
                } else {
                    0.0
                }
            })
            .collect(),
        pixels_per_bin: bins.iter().map(Vec::len).collect(),
        log_n_p16: bins.iter().map(|b| percentile_sorted(b, 0.16)).collect(),
        log_n_p50: bins.iter().map(|b| percentile_sorted(b, 0.50)).collect(),
        log_n_p84: bins.iter().map(|b| percentile_sorted(b, 0.84)).collect(),
        covering,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cosmo_evolution::COSMO_H0_KMS_MPC;

    fn cfg(thresholds: Vec<f64>) -> ColumnStatsConfig {
        ColumnStatsConfig {
            pix_kpc: 1.0,
            rvir_kpc: 100.0,
            depth_kpc: 200.0,
            redshift: 0.0,
            h0_kms_mpc: COSMO_H0_KMS_MPC,
            thresholds,
            n_radial_bins: 10,
            r_max_rvir: 0.0,
        }
    }

    #[test]
    fn absorption_path_matches_h0_over_c() {
        // z = 0: dX/dl = H0 / c = 67.36 / 299792.458 Mpc^-1 (Planck 2018 H0).
        let per_mpc = absorption_path_per_kpc(COSMO_H0_KMS_MPC, 0.0) * 1000.0;
        assert!((per_mpc - 67.36 / 299_792.458).abs() < 1e-12);
        // (1 + z)^3 scaling for proper path length.
        let ratio = absorption_path_per_kpc(COSMO_H0_KMS_MPC, 1.0) / absorption_path_per_kpc(COSMO_H0_KMS_MPC, 0.0);
        assert!((ratio - 8.0).abs() < 1e-12);
    }

    #[test]
    fn uniform_map_gives_delta_cddf_and_full_covering() {
        let (w, h) = (64, 64);
        let n = 10f64.powf(14.05) as f32;
        let c = cfg(vec![13.5, 14.0, 14.5]);
        let s = column_statistics(&vec![n; w * h], w, h, &c);

        assert_eq!(s.cddf_log_n.len(), 1, "one occupied CDDF bin");
        assert!((s.cddf_log_n[0] - 14.05).abs() < 1e-9);
        assert_eq!(s.cddf_count[0], (w * h) as u64);
        let d_n = 10f64.powf(14.1) - 10f64.powf(14.0);
        let expected = 1.0 / (s.dx_per_pixel * d_n);
        assert!((s.cddf[0].unwrap() / expected - 1.0).abs() < 1e-9);

        for b in 0..10 {
            assert_eq!(s.covering[0].f_c[b], Some(1.0));
            assert_eq!(s.covering[1].f_c[b], Some(1.0));
            assert_eq!(s.covering[2].f_c[b], Some(0.0));
            assert_eq!(s.covering[0].f_c_cumulative[b], Some(1.0));
            assert!((s.log_n_p50[b].unwrap() - 14.05).abs() < 1e-5);
            assert_eq!(s.log_n_p16[b], s.log_n_p84[b]);
        }
        // Inscribed circle: 32 kpc / 100 kpc.
        assert!((s.r_rvir_edges[10] - 0.32).abs() < 1e-12);
    }

    #[test]
    fn bin_edge_is_inclusive_of_lower_edge() {
        // 1e10 is exact in f32 (5^10 < 2^24), so log N = 10.0 exactly: it must land in
        // [10.0, 10.1), and the next f32 below it in [9.9, 10.0).
        let below = f32::from_bits(1.0e10_f32.to_bits() - 1);
        let s = column_statistics(&[1.0e10_f32, below], 2, 1, &cfg(vec![10.0]));
        assert_eq!(s.cddf_log_n.len(), 2);
        assert!((s.cddf_log_n[0] - 9.95).abs() < 1e-9);
        assert!((s.cddf_log_n[1] - 10.05).abs() < 1e-9);
        assert_eq!(s.cddf_count, vec![1, 1]);
    }

    #[test]
    fn power_law_map_recovers_median_profile_and_covering_radius() {
        // N(R) = 1e15 (R / 0.1 R_vir)^-2: log N falls by 2 dex per dex in R.
        let (w, h) = (400, 400);
        let mut c = cfg(vec![14.0]);
        c.pix_kpc = 0.5;
        c.n_radial_bins = 20;
        let half = w as f64 * 0.5;
        let vals: Vec<f32> = (0..w * h)
            .map(|p| {
                let u = ((p % w) as f64 + 0.5 - half) * c.pix_kpc;
                let v = ((p / w) as f64 + 0.5 - half) * c.pix_kpc;
                let r = u.hypot(v) / c.rvir_kpc;
                (1.0e15 * (r / 0.1).powi(-2)) as f32
            })
            .collect();
        let s = column_statistics(&vals, w, h, &c);
        for b in 2..20 {
            let r_mid = 0.5 * (s.r_rvir_edges[b] + s.r_rvir_edges[b + 1]);
            let expected = 15.0 - 2.0 * (r_mid / 0.1).log10();
            let p16 = s.log_n_p16[b].unwrap();
            let p50 = s.log_n_p50[b].unwrap();
            let p84 = s.log_n_p84[b].unwrap();
            assert!(
                (p50 - expected).abs() < 0.03,
                "bin {b}: median {p50} vs {expected}",
            );
            assert!(p16 <= p50 && p50 <= p84);
        }
        // N >= 1e14 inside R = 0.1 * sqrt(10) R_vir = 0.316 R_vir; the map reaches 1.0 R_vir
        // (edges every 0.05 R_vir), so annuli fully inside are covered and fully outside are not.
        let fc = &s.covering[0];
        for b in 0..20 {
            if s.r_rvir_edges[b + 1] <= 0.316 {
                assert_eq!(fc.f_c[b], Some(1.0), "bin {b}");
            } else if s.r_rvir_edges[b] >= 0.317 {
                assert_eq!(fc.f_c[b], Some(0.0), "bin {b}");
            }
        }
        // Cumulative covering inside R_vir = area ratio (0.316 / 1.0)^2 = 0.1 to pixel accuracy.
        let fc_cum_19 = fc.f_c_cumulative[19].unwrap();
        assert!((fc_cum_19 - 0.1).abs() < 0.005, "{fc_cum_19}");
    }

    #[test]
    fn cddf_integrates_to_pixel_count() {
        let vals: Vec<f32> = (0..1000)
            .map(|i| 10f64.powf(12.0 + i as f64 * 0.004) as f32)
            .collect();
        let s = column_statistics(&vals, 40, 25, &cfg(vec![]));
        let total: f64 = s
            .cddf_log_n
            .iter()
            .zip(&s.cddf)
            .map(|(&l, &f)| f.unwrap() * (10f64.powf(l + 0.05) - 10f64.powf(l - 0.05)))
            .sum::<f64>()
            * s.dx_per_pixel
            * s.n_pixels as f64;
        assert!((total - 1000.0).abs() < 1e-6, "{total}");
        assert!(s.covering.is_empty());
    }

    #[test]
    fn empty_pixels_count_in_path_but_not_in_histogram() {
        let mut vals = vec![0.0_f32; 100];
        vals[0] = 1.0e13;
        let s = column_statistics(&vals, 10, 10, &cfg(vec![12.0]));
        assert_eq!(s.cddf_count, vec![1]);
        assert_eq!(s.n_pixels, 100);
    }

    #[test]
    fn non_finite_config_fields_produce_safe_bounded_stats() {
        let vals = vec![1.0e14_f32; 64];

        // Non-finite redshift or depth -> dx_per_pixel = 0, CDDF = None (not 0 from dividing by Inf)
        for bad_z in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let mut c = cfg(vec![13.5]);
            c.redshift = bad_z;
            let s = column_statistics(&vals, 8, 8, &c);
            assert_eq!(s.dx_per_pixel, 0.0);
            assert!(s.cddf.iter().all(Option::is_none));
        }
        for bad_depth in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0, -5.0] {
            let mut c = cfg(vec![13.5]);
            c.depth_kpc = bad_depth;
            let s = column_statistics(&vals, 8, 8, &c);
            assert_eq!(s.dx_per_pixel, 0.0);
            assert!(s.cddf.iter().all(Option::is_none));
        }
        for bad_h0 in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0, -67.36] {
            assert_eq!(absorption_path_per_kpc(bad_h0, 0.0), 0.0);
            let mut c = cfg(vec![13.5]);
            c.h0_kms_mpc = bad_h0;
            let s = column_statistics(&vals, 8, 8, &c);
            assert_eq!(s.dx_per_pixel, 0.0);
            assert!(s.cddf.iter().all(Option::is_none));
        }

        // Non-finite or non-positive pix_kpc -> finite edges, no pixels binned
        for bad_pix in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0, -1.0] {
            let mut c = cfg(vec![13.5]);
            c.pix_kpc = bad_pix;
            let s = column_statistics(&vals, 8, 8, &c);
            assert!(s.r_rvir_edges.iter().all(|e| e.is_finite()));
            assert!(s.pixels_per_bin.iter().all(|&n| n == 0));
            assert!(s.log_n_p50.iter().all(Option::is_none));
            assert!(s.covering[0].f_c.iter().all(Option::is_none));
            assert!(s.covering[0].f_c_cumulative.iter().all(Option::is_none));
        }

        // Non-finite rvir_kpc or r_max_rvir -> safe fallbacks with finite edges
        for bad_r in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let mut c = cfg(vec![13.5]);
            c.rvir_kpc = bad_r;
            c.r_max_rvir = bad_r;
            let s = column_statistics(&vals, 8, 8, &c);
            assert!(s.r_rvir_edges.iter().all(|e| e.is_finite()));
            assert_eq!(s.pixels_per_bin.iter().sum::<usize>(), 52); // inscribed circle of 8x8 grid
        }
    }

    #[test]
    fn empty_radial_bin_emits_none_and_roundtrips_json() {
        // On a 64x64 map with 50 radial bins, bin 0 has dr * rvir = 0.64 < sqrt(0.5) * pix_kpc (~0.707),
        // so bin 0 is empty and must serialize as JSON null and deserialize cleanly as None.
        let vals = vec![1.0e14_f32; 64 * 64];
        let mut c = cfg(vec![13.5]);
        c.n_radial_bins = 50;
        let s = column_statistics(&vals, 64, 64, &c);
        assert_eq!(s.pixels_per_bin[0], 0);
        assert_eq!(s.log_n_p16[0], None);
        assert_eq!(s.log_n_p50[0], None);
        assert_eq!(s.log_n_p84[0], None);
        assert_eq!(s.covering[0].f_c[0], None);
        assert_eq!(s.covering[0].f_c_cumulative[0], None);

        let json = serde_json::to_string(&s).expect("serialize ColumnStats");
        let decoded: ColumnStats =
            serde_json::from_str(&json).expect("round-trip deserialize ColumnStats");
        assert_eq!(decoded.log_n_p50[0], None);
        assert_eq!(decoded.covering[0].f_c[0], None);
        assert!(decoded.log_n_p50.iter().flatten().all(|v| v.is_finite()));
    }

    #[test]
    fn test_wave98a_column_stats_golden_parity() {
        let (w, h) = (64, 48);
        let c = ColumnStatsConfig {
            pix_kpc: 2.5,
            rvir_kpc: 120.0,
            depth_kpc: 300.0,
            redshift: 0.35,
            h0_kms_mpc: COSMO_H0_KMS_MPC,
            thresholds: vec![13.2, 14.0, 15.5],
            n_radial_bins: 12,
            r_max_rvir: 0.0,
        };
        let vals: Vec<f32> = (0..(w * h))
            .map(|p| {
                let x = (p % w) as f64 - 31.5;
                let y = (p / w) as f64 - 23.5;
                let r = (x * x + y * y).sqrt();
                10.0_f64.powf(16.2 - 0.08 * r) as f32
            })
            .collect();
        let s = column_statistics(&vals, w, h, &c);

        // Reference CDDF check using unhoisted 10^hi - 10^lo
        let path_total = (w * h) as f64 * s.dx_per_pixel;
        for (i, &centre) in s.cddf_log_n.iter().enumerate() {
            let lo = centre - 0.05;
            let hi = centre + 0.05;
            let d_n_ref = 10.0_f64.powf(hi) - 10.0_f64.powf(lo);
            let ref_f = s.cddf_count[i] as f64 / (path_total * d_n_ref);
            let opt_f = s.cddf[i].unwrap();
            let rel = (opt_f - ref_f).abs() / ref_f.max(1e-30);
            assert!(rel <= 1e-12, "CDDF parity at bin {i}: rel={rel}");
        }

        // Reference radial bin counts using unhoisted hypot/div
        let (half_w, half_h) = (w as f64 * 0.5, h as f64 * 0.5);
        let r_max = half_w.min(half_h) * c.pix_kpc / c.rvir_kpc;
        let dr = r_max / c.n_radial_bins as f64;
        let mut ref_counts = vec![0usize; c.n_radial_bins];
        for p in 0..(w * h) {
            let u = ((p % w) as f64 + 0.5 - half_w) * c.pix_kpc;
            let v = ((p / w) as f64 + 0.5 - half_h) * c.pix_kpc;
            let b = (u.hypot(v) / c.rvir_kpc / dr) as usize;
            if b < c.n_radial_bins {
                ref_counts[b] += 1;
            }
        }
        assert_eq!(s.pixels_per_bin, ref_counts);
    }

    #[test]
    fn censored_and_nan_pixels_handle_percentiles_and_counts_accurately() {
        // 10x10 map with 1 radial bin covering the inscribed circle (R < 5 kpc).
        // Put 80% 0.0 (censored) pixels, 20% 1e14 pixels, and 1 NaN + 1 Inf pixel inside the bin.
        let (w, h) = (10, 10);
        let mut c = cfg(vec![13.5]);
        c.rvir_kpc = 10.0;
        c.n_radial_bins = 1;
        let half = w as f64 * 0.5;

        let mut inside_indices = Vec::new();
        for y in 0..h {
            for x in 0..w {
                let u = x as f64 + 0.5 - half;
                let v = y as f64 + 0.5 - half;
                if u.hypot(v) < 5.0 {
                    inside_indices.push(y * w + x);
                }
            }
        }
        // Leave 2 pixels inside for NaN and +Inf; split the remaining finite pixels 80% / 20%.
        let total_inside = inside_indices.len();
        let n_finite_inside = total_inside - 2;
        let n_detected = (n_finite_inside as f64 * 0.20).round() as usize;
        let mut vals = vec![0.0_f32; w * h];
        vals[inside_indices[0]] = f32::NAN;
        vals[inside_indices[1]] = f32::INFINITY;
        for &idx in &inside_indices[2..2 + n_detected] {
            vals[idx] = 1.0e14_f32;
        }

        let s = column_statistics(&vals, w, h, &c);
        // NaN and Inf are excluded from both n_pixels and pixels_per_bin.
        assert_eq!(s.n_pixels, w * h - 2);
        assert_eq!(s.pixels_per_bin[0], n_finite_inside);
        // 80% censored -> p16 and p50 are censored (None), while p84 hits the 1e14 pixels.
        assert_eq!(s.log_n_p16[0], None);
        assert_eq!(s.log_n_p50[0], None);
        let p84 = s.log_n_p84[0].expect("p84 should fall in the top 20% detected pixels");
        assert!((p84 - 14.0).abs() < 1e-5, "p84={p84}");
        // Covering fraction uses only finite pixels in the denominator.
        let expected_fc = n_detected as f64 / n_finite_inside as f64;
        assert!((s.covering[0].f_c[0].unwrap() - expected_fc).abs() < 1e-12);
    }

    #[test]
    fn test_w146_684_parallel_single_pass_matches_sequential_baseline() {
        // Non-square map with partial final row, censored zeros, NaN/Inf pixels, and multiple thresholds.
        let (w, h) = (97, 63);
        let n_pix = w * h - 19;
        let vals: Vec<f32> = (0..n_pix)
            .map(|p| match p % 29 {
                0 => 0.0,
                1 => f32::NAN,
                2 => f32::INFINITY,
                3 => -5.0,
                _ => {
                    let x = (p % w) as f64 / w as f64;
                    let y = (p / w) as f64 / h as f64;
                    10f64.powf(11.2 + 5.8 * (x - 0.5).hypot(y - 0.5)) as f32
                }
            })
            .collect();
        let mut c = cfg(vec![12.5, 14.0, 16.0]);
        c.pix_kpc = 1.75;
        c.rvir_kpc = 120.0;
        c.n_radial_bins = 15;
        c.r_max_rvir = 0.65;
        c.redshift = 0.35;

        let got = column_statistics(&vals, w, h, &c);

        // Sequential reference baseline.
        let n_cddf = ((CDDF_LOG_N_MAX - CDDF_LOG_N_MIN) * CDDF_BINS_PER_DEX) as usize;
        let lo_idx = (CDDF_LOG_N_MIN * CDDF_BINS_PER_DEX) as i64;
        let mut counts = vec![0u64; n_cddf];
        let mut valid_n_pix = 0usize;
        let (half_w, half_h) = (w as f64 * 0.5, h as f64 * 0.5);
        let dr = c.r_max_rvir / c.n_radial_bins as f64;
        let mut exp_bins: Vec<Vec<f64>> = vec![Vec::new(); c.n_radial_bins];
        for (p, &raw) in vals.iter().enumerate() {
            let v = raw as f64;
            if !v.is_finite() {
                continue;
            }
            valid_n_pix += 1;
            let l = if v > 1.0 {
                let lg = v.log10();
                let b = (lg * CDDF_BINS_PER_DEX).floor() as i64 - lo_idx;
                if (0..n_cddf as i64).contains(&b) {
                    counts[b as usize] += 1;
                }
                lg
            } else {
                f64::NEG_INFINITY
            };
            let u = ((p % w) as f64 + 0.5 - half_w) * c.pix_kpc;
            let yy = ((p / w) as f64 + 0.5 - half_h) * c.pix_kpc;
            let rb = (u.hypot(yy) / c.rvir_kpc / dr) as usize;
            if rb < c.n_radial_bins {
                exp_bins[rb].push(l);
            }
        }
        assert_eq!(got.n_pixels, valid_n_pix);
        let first = counts.iter().position(|&x| x > 0).unwrap();
        let last = counts.iter().rposition(|&x| x > 0).unwrap();
        assert_eq!(got.cddf_count, counts[first..=last]);
        let path_total = valid_n_pix as f64 * got.dx_per_pixel;
        for (i, b) in (first..=last).enumerate() {
            let lo = (lo_idx + b as i64) as f64 / CDDF_BINS_PER_DEX;
            let hi = lo + 1.0 / CDDF_BINS_PER_DEX;
            let d_n = 10f64.powf(hi) - 10f64.powf(lo);
            let exp_f = counts[b] as f64 / (path_total * d_n);
            let got_f = got.cddf[i].unwrap();
            let rel = (got_f - exp_f).abs() / exp_f.max(1e-30);
            assert!(rel <= 1e-12, "cddf[{i}]: got {got_f} vs {exp_f}");
        }
        for (bi, eb) in exp_bins.iter_mut().enumerate() {
            eb.sort_unstable_by(f64::total_cmp);
            assert_eq!(got.pixels_per_bin[bi], eb.len(), "bin {bi}");
            assert_eq!(got.log_n_p16[bi], percentile_sorted(eb, 0.16));
            assert_eq!(got.log_n_p50[bi], percentile_sorted(eb, 0.50));
            assert_eq!(got.log_n_p84[bi], percentile_sorted(eb, 0.84));
        }

        // Edge case: zero-size map must not panic.
        let empty = column_statistics(&[], 0, 0, &c);
        assert_eq!(empty.n_pixels, 0);
        assert!(empty.cddf.is_empty());
        assert!(empty.pixels_per_bin.iter().all(|&n| n == 0));
    }

    #[test]
    fn test_r7_column_stats_empty_single_zero_negative_all_nan() {
        let c = cfg(vec![13.5]);

        // Zero width, zero height, and overflowing width*height with empty slice
        for (vals, w, h) in [
            (&[][..], 0, 0),
            (&[][..], 4, 0),
            (&[][..], 0, 4),
            (&[][..], usize::MAX, 2),
        ] {
            let s = column_statistics(vals, w, h, &c);
            assert_eq!(s.n_pixels, 0);
            assert!(s.cddf.is_empty());
            assert!(s.pixels_per_bin.iter().all(|&n| n == 0));
            assert!(s.log_n_p50.iter().all(Option::is_none));
            assert!(s.covering[0].f_c.iter().all(Option::is_none));
            assert!(s.covering[0].f_c_cumulative.iter().all(Option::is_none));
        }

        // Overflowing width*height with non-empty slice clamps to values.len() without panic
        let ovf_buf = column_statistics(&[1.0e14_f32], usize::MAX, 2, &c);
        assert_eq!(ovf_buf.n_pixels, 1);
        assert!(ovf_buf.r_rvir_edges.iter().all(|e| e.is_finite()));

        // Truncated buffer with partial row
        let trunc = column_statistics(&[1.0e14_f32; 5], 4, 3, &c);
        assert_eq!(trunc.n_pixels, 5);
        assert_eq!(trunc.cddf_count, vec![5]);

        // Single-pixel map: finite detection, zero, negative, and non-finite
        let s1 = column_statistics(&[1.0e14_f32], 1, 1, &c);
        assert_eq!(s1.n_pixels, 1);
        assert_eq!(s1.pixels_per_bin[0], 1);
        assert_eq!(s1.pixels_per_bin[1..].iter().sum::<usize>(), 0);
        assert!(s1.log_n_p50[0].is_some_and(|v| (v - 14.0).abs() < 1e-5));
        assert_eq!(s1.log_n_p50[1], None);
        assert_eq!(s1.covering[0].f_c[0], Some(1.0));
        assert_eq!(s1.covering[0].f_c[1], None);
        assert_eq!(s1.covering[0].f_c_cumulative[1], Some(1.0));

        for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            let sb = column_statistics(&[bad], 1, 1, &c);
            assert_eq!(sb.n_pixels, 0);
            assert!(sb.cddf.is_empty());
            assert!(sb.pixels_per_bin.iter().all(|&n| n == 0));
            assert!(sb.log_n_p50.iter().all(Option::is_none));
            assert!(sb.covering[0].f_c.iter().all(Option::is_none));
            assert!(sb.covering[0].f_c_cumulative.iter().all(Option::is_none));
        }

        // All-zero (0.0, -0.0) and all-negative maps: zero-weight cells are censored, never fabricated 0.0
        for zero_val in [0.0_f32, -0.0_f32, -1.0e5_f32] {
            let mut cz = cfg(vec![-10.0, 13.5]);
            cz.n_radial_bins = 2;
            let sz = column_statistics(&vec![zero_val; 16], 4, 4, &cz);
            assert_eq!(sz.n_pixels, 16);
            assert!(sz.cddf.is_empty());
            assert!(sz.log_n_p16.iter().all(Option::is_none));
            assert!(sz.log_n_p50.iter().all(Option::is_none));
            assert!(sz.log_n_p84.iter().all(Option::is_none));
            for cov in &sz.covering {
                assert!(cov.f_c.iter().all(|&v| v == Some(0.0)));
                assert!(cov.f_c_cumulative.iter().all(|&v| v == Some(0.0)));
            }
        }

        // All-NaN / all-Inf maps
        for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            let sa = column_statistics(&vec![bad; 16], 4, 4, &c);
            assert_eq!(sa.n_pixels, 0);
            assert!(sa.cddf.is_empty());
            assert!(sa.pixels_per_bin.iter().all(|&n| n == 0));
            assert!(sa.log_n_p50.iter().all(Option::is_none));
            assert!(sa.covering[0].f_c.iter().all(Option::is_none));
            assert!(sa.covering[0].f_c_cumulative.iter().all(Option::is_none));
            let json = serde_json::to_string(&sa).expect("serialize all-non-finite ColumnStats");
            let _: ColumnStats = serde_json::from_str(&json).expect("deserialize");
        }

        // n_radial_bins clamping, non-finite threshold filtering, MAX_THRESHOLDS cap
        let mut c0 = cfg(vec![f64::NAN, f64::INFINITY, f64::NEG_INFINITY]);
        c0.n_radial_bins = 0;
        let s0 = column_statistics(&[1.0e14_f32; 16], 4, 4, &c0);
        assert_eq!(s0.r_rvir_edges.len(), 2);
        assert!(s0.covering.is_empty());

        let mut c_hi = cfg((0..20).map(|i| 10.0 + i as f64 * 0.5).collect());
        c_hi.n_radial_bins = 500;
        let s_hi = column_statistics(&[1.0e14_f32; 16], 4, 4, &c_hi);
        assert_eq!(s_hi.r_rvir_edges.len(), MAX_RADIAL_BINS + 1);
        assert_eq!(s_hi.covering.len(), MAX_THRESHOLDS);

        // Out-of-histogram-range finite values count in path (n_pixels) but not in CDDF counts
        let out_range = [f32::MIN_POSITIVE, 1.0e5_f32, 1.0e26_f32, f32::MAX];
        let s_out = column_statistics(&out_range, 2, 2, &c);
        assert_eq!(s_out.n_pixels, 4);
        assert!(s_out.cddf.is_empty());
    }

    #[test]
    fn test_r7_column_stats_extreme_geometry_and_redshift_overflow() {
        // Overflowing redshift or H0 must return 0.0 rather than +Inf
        assert_eq!(absorption_path_per_kpc(COSMO_H0_KMS_MPC, 1.0e150), 0.0);
        assert_eq!(absorption_path_per_kpc(f64::MAX, 1.0e100), 0.0);
        assert_eq!(
            absorption_path_per_kpc(COSMO_H0_KMS_MPC, -5.0),
            absorption_path_per_kpc(COSMO_H0_KMS_MPC, 0.0)
        );

        let vals = vec![1.0e14_f32; 16];

        // Overflowing r_max = half * pix_kpc / rvir must not emit NaN (0 * Inf) or Inf edges
        let mut c_ovf = cfg(vec![13.5]);
        c_ovf.pix_kpc = 1.0e308;
        c_ovf.rvir_kpc = 1.0e-10;
        c_ovf.r_max_rvir = 0.0;
        let s_ovf = column_statistics(&vals, 4, 4, &c_ovf);
        assert!(s_ovf.r_rvir_edges.iter().all(|e| e.is_finite()));
        assert!(s_ovf.pixels_per_bin.iter().all(|&n| n == 0));

        // Underflowing rvir * dr (overflowing scale) must stay safe and finite
        let mut c_sc = cfg(vec![13.5]);
        c_sc.rvir_kpc = 1.0e-200;
        c_sc.pix_kpc = 1.0;
        c_sc.r_max_rvir = 1.0e-200;
        let s_sc = column_statistics(&vals, 4, 4, &c_sc);
        assert!(s_sc.r_rvir_edges.iter().all(|e| e.is_finite()));
        assert!(s_sc.pixels_per_bin.iter().all(|&n| n == 0));

        // r_max_rvir = f64::MAX must keep even the final edge finite
        let mut c_max = cfg(vec![13.5]);
        c_max.r_max_rvir = f64::MAX;
        c_max.n_radial_bins = 10;
        let s_max = column_statistics(&vals, 4, 4, &c_max);
        assert!(s_max.r_rvir_edges.iter().all(|e| e.is_finite()));

        // Overflowing depth_kpc * (dX/dl) -> dx_per_pixel = 0.0 and cddf = None
        let mut c_dep = cfg(vec![13.5]);
        c_dep.redshift = 1000.0;
        c_dep.depth_kpc = f64::MAX;
        let s_dep = column_statistics(&vals, 4, 4, &c_dep);
        assert_eq!(s_dep.dx_per_pixel, 0.0);
        assert!(s_dep.cddf.iter().all(Option::is_none));

        let json = serde_json::to_string(&s_ovf).expect("serialize extreme ColumnStats");
        let _: ColumnStats = serde_json::from_str(&json).expect("deserialize");
    }
}
