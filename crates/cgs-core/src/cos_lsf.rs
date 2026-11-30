//! Tabulated HST/COS FUV line spread functions with their non-Gaussian wings.
//!
//! Tables: STScI COS "Spectral Resolution" page, theoretical LSFs at lifetime position 4
//! (`aa_LSFTable_G130M_1291_LP4_cn.dat`, `aa_LSFTable_G160M_1611_LP4_cn.dat`). Every 4th
//! 5 A wavelength column is kept; each column is the LSF on 321 COS FUV pixels (offsets
//! -160..=160), normalised to unit integral. Provenance in `data/cos_lsf/README.md`.
//! Dispersion per pixel: COS Instrument Handbook, Table 5.1 (G130M 9.97 mA, G160M 12.23 mA).

use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

const C_KMS: f64 = 299_792.458;
const HALF_PIX: usize = 160;

/// Instrument line spread function used in place of the Gaussian `c/R` kernel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CosLsf {
    /// HST/COS G130M, cenwave 1291, lifetime position 4.
    CosG130mLp4,
    /// HST/COS G160M, cenwave 1611, lifetime position 4.
    CosG160mLp4,
}

struct LsfTable {
    /// Column centre wavelengths [A], ascending.
    wavelengths: Vec<f64>,
    /// `columns[c][k]` = LSF value at pixel offset `k - 160` for wavelength column `c`.
    columns: Vec<Vec<f64>>,
    /// Dispersion [A / pixel].
    disp_a: f64,
}

fn parse_table(raw: &str, disp_a: f64) -> LsfTable {
    let mut lines = raw.lines().filter(|l| !l.trim().is_empty());
    let wavelengths: Vec<f64> = lines
        .next()
        .expect("COS LSF table header")
        .split_whitespace()
        .map(|t| t.parse().expect("COS LSF wavelength"))
        .collect();
    let mut columns = vec![Vec::with_capacity(2 * HALF_PIX + 1); wavelengths.len()];
    for line in lines {
        for (c, t) in line.split_whitespace().enumerate() {
            columns[c].push(t.parse::<f64>().expect("COS LSF value"));
        }
    }
    assert!(
        columns.iter().all(|c| c.len() == 2 * HALF_PIX + 1),
        "COS LSF table must have 321 rows"
    );
    LsfTable { wavelengths, columns, disp_a }
}

impl CosLsf {
    /// Rest wavelengths [A] the COS FUV channel covers (COS IHB Sect. 5.1: ~900-2150 A); the
    /// tabulated kernel is only applied inside this window, other lines keep the Gaussian.
    pub const FUV_RANGE_A: std::ops::RangeInclusive<f64> = 900.0..=2150.0;

    /// Whether this LSF applies to a line at rest wavelength `lambda_a`.
    pub fn covers(lambda_a: f64) -> bool {
        Self::FUV_RANGE_A.contains(&lambda_a)
    }

    fn table(self) -> &'static LsfTable {
        static G130M: OnceLock<LsfTable> = OnceLock::new();
        static G160M: OnceLock<LsfTable> = OnceLock::new();
        match self {
            CosLsf::CosG130mLp4 => G130M.get_or_init(|| {
                parse_table(include_str!("../data/cos_lsf/G130M_1291_LP4.txt"), 9.97e-3)
            }),
            CosLsf::CosG160mLp4 => G160M.get_or_init(|| {
                parse_table(include_str!("../data/cos_lsf/G160M_1611_LP4.txt"), 12.23e-3)
            }),
        }
    }

    /// Discrete kernel on a velocity grid of spacing `dv_kms` for a line at `lambda_a`.
    ///
    /// Returns weights for offsets `-radius..=radius` grid pixels, summing to 1. The table
    /// column is linearly interpolated in wavelength; each weight is the LSF area falling in
    /// that velocity bin, so the kernel is area-preserving for any `dv_kms`.
    /// shortcut: wavelengths outside the grating band use the nearest band edge (LSF and
    /// pixel scale), since synthetic lines carry no redshift; add z to place lines properly.
    /// The radius is capped at `max_radius` grid pixels (the wings beyond are truncated and the
    /// kernel renormalised), so a tiny `dv_kms` cannot request an unbounded allocation.
    pub fn kernel(self, lambda_a: f64, dv_kms: f64, max_radius: usize) -> Vec<f64> {
        let t = self.table();
        let wl = &t.wavelengths;
        let lam = lambda_a.clamp(wl[0], wl[wl.len() - 1]);
        let hi = wl.partition_point(|&w| w < lam).clamp(1, wl.len() - 1);
        let frac = ((lam - wl[hi - 1]) / (wl[hi] - wl[hi - 1])).clamp(0.0, 1.0);
        let prof: Vec<f64> = t.columns[hi - 1]
            .iter()
            .zip(&t.columns[hi])
            .map(|(a, b)| (a + frac * (b - a)).max(0.0))
            .collect();
        let pix_kms = t.disp_a / lam * C_KMS;

        // Cumulative area at pixel edges; pixel k spans [k - 0.5, k + 0.5] in pixel units.
        let mut cdf = Vec::with_capacity(prof.len() + 1);
        cdf.push(0.0);
        for p in &prof {
            cdf.push(cdf[cdf.len() - 1] + p);
        }
        let total = cdf[prof.len()];
        let area_below = |v_kms: f64| -> f64 {
            let x = v_kms / pix_kms + HALF_PIX as f64 + 0.5;
            if x <= 0.0 {
                return 0.0;
            }
            let i = x.floor() as usize;
            if i >= prof.len() {
                return total;
            }
            cdf[i] + (x - i as f64) * prof[i]
        };

        let radius = ((HALF_PIX as f64 + 0.5) * pix_kms / dv_kms)
            .ceil()
            .clamp(1.0, max_radius.max(1) as f64) as isize;
        let mut kernel: Vec<f64> = (-radius..=radius)
            .map(|j| {
                let v = j as f64 * dv_kms;
                area_below(v + 0.5 * dv_kms) - area_below(v - 0.5 * dv_kms)
            })
            .collect();
        let sum: f64 = kernel.iter().sum();
        for w in &mut kernel {
            *w /= sum;
        }
        kernel
    }

    /// Convolve a normalised flux array (uniform velocity grid `dv_kms`) with this LSF.
    /// Edges are padded with the boundary value, as in the Gaussian convolver.
    pub fn convolve(self, flux: &[f64], dv_kms: f64, lambda_a: f64) -> Vec<f64> {
        let n = flux.len();
        if n < 3 || !(dv_kms > 0.0 && dv_kms.is_finite()) || !lambda_a.is_finite() {
            return flux.to_vec();
        }
        // Edge padding makes offsets beyond n pixels redundant, so n bounds the kernel.
        let kernel = self.kernel(lambda_a, dv_kms, n);
        let radius = (kernel.len() / 2) as isize;
        let last = n as isize - 1;
        (0..n as isize)
            .map(|i| {
                kernel
                    .iter()
                    .enumerate()
                    .map(|(j, &w)| flux[(i + j as isize - radius).clamp(0, last) as usize] * w)
                    .sum()
            })
            .collect()
    }

    /// FWHM of the tabulated core [km/s] at `lambda_a` (wings excluded).
    pub fn fwhm_kms(self, lambda_a: f64) -> f64 {
        let dv = 0.05;
        let k = self.kernel(lambda_a, dv, 1 << 16);
        let peak = k.iter().cloned().fold(0.0, f64::max);
        k.iter().filter(|&&w| w >= 0.5 * peak).count() as f64 * dv
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raw_columns_integrate_to_one() {
        for lsf in [CosLsf::CosG130mLp4, CosLsf::CosG160mLp4] {
            for col in &lsf.table().columns {
                let s: f64 = col.iter().sum();
                assert!((s - 1.0).abs() < 2e-3, "{lsf:?} column sum {s}");
            }
        }
    }

    #[test]
    fn kernel_is_normalised_and_centred() {
        for dv in [0.5, 2.0, 7.5] {
            let k = CosLsf::CosG130mLp4.kernel(1260.4, dv, 1 << 16);
            assert_eq!(k.len() % 2, 1);
            assert!((k.iter().sum::<f64>() - 1.0).abs() < 1e-12);
            let peak = k.iter().cloned().fold(0.0, f64::max);
            assert_eq!(k[k.len() / 2], peak, "peak at zero offset for dv={dv}");
        }
    }

    #[test]
    fn core_matches_published_resolution_and_wings_carry_power() {
        // Core FWHM of the STScI LP4 tables (COS IHB Table 5.1 quotes R ~ 12,000-20,000):
        // 20.2 km/s for G130M at 1300 A and 19.5 km/s for G160M at 1550 A.
        for (lsf, lam, want) in
            [(CosLsf::CosG130mLp4, 1300.0, 20.2), (CosLsf::CosG160mLp4, 1550.0, 19.5)]
        {
            let fwhm = lsf.fwhm_kms(lam);
            assert!((fwhm - want).abs() < 1.0, "{lsf:?} FWHM {fwhm} km/s, want {want}");
            // Power beyond +-1 FWHM: a Gaussian keeps ~2%; the raw COS tables give ~20%.
            let dv = 0.25;
            let k = lsf.kernel(lam, dv, 1 << 16);
            let mid = (k.len() / 2) as f64;
            let outside: f64 = k
                .iter()
                .enumerate()
                .filter(|(j, _)| ((*j as f64 - mid) * dv).abs() > fwhm)
                .map(|(_, w)| w)
                .sum();
            assert!(outside > 0.12, "{lsf:?} wing power {outside}");
        }
    }

    #[test]
    fn convolution_conserves_weak_line_equivalent_width() {
        let dv = 1.0;
        let flux: Vec<f64> = (0..1201)
            .map(|i| {
                let v = (i as f64 - 600.0) * dv;
                1.0 - 0.05 * (-(v / 10.0).powi(2)).exp()
            })
            .collect();
        let ew = |f: &[f64]| f.iter().map(|x| 1.0 - x).sum::<f64>();
        let out = CosLsf::CosG160mLp4.convolve(&flux, dv, 1548.2);
        let rel = (ew(&out) - ew(&flux)).abs() / ew(&flux);
        assert!(rel < 1e-6, "EW change {rel}");
        let min = |f: &[f64]| f.iter().cloned().fold(1.0, f64::min);
        assert!(min(&out) > min(&flux), "LSF must make the line shallower");
    }

    #[test]
    fn out_of_band_wavelength_uses_band_edge() {
        let edge = CosLsf::CosG130mLp4.kernel(1134.0, 2.0, 1 << 16);
        assert_eq!(CosLsf::CosG130mLp4.kernel(1031.9, 2.0, 1 << 16), edge);
    }

    #[test]
    fn fuv_window_excludes_euv_xray_and_nuv_lines() {
        assert!(CosLsf::covers(1031.9) && CosLsf::covers(1548.2));
        for lam in [770.4, 21.6, 2796.4] {
            assert!(!CosLsf::covers(lam), "{lam} A is outside COS FUV");
        }
    }

    #[test]
    fn tiny_dv_kernel_stays_bounded() {
        // A near-zero velocity step would ask for ~1e11 taps without the cap.
        let k = CosLsf::CosG130mLp4.kernel(1300.0, 1e-9, 601);
        assert_eq!(k.len(), 2 * 601 + 1);
        assert!((k.iter().sum::<f64>() - 1.0).abs() < 1e-12);
        let flux = vec![1.0; 601];
        let out = CosLsf::CosG130mLp4.convolve(&flux, 1e-9, 1300.0);
        assert_eq!(out.len(), 601);
        assert!(out.iter().all(|f| (f - 1.0).abs() < 1e-12));
        assert_eq!(CosLsf::CosG130mLp4.convolve(&flux, f64::NAN, 1300.0), flux);
    }

    #[test]
    fn serde_names() {
        let s = serde_json::to_string(&CosLsf::CosG130mLp4).unwrap();
        assert_eq!(s, "\"cos_g130m_lp4\"");
        let back: CosLsf = serde_json::from_str("\"cos_g160m_lp4\"").unwrap();
        assert_eq!(back, CosLsf::CosG160mLp4);
    }
}
