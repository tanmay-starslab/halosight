//! GALFIT / `statmorph` 2D Galaxy Morphology Studio
//! (Peng et al. 2002, 2010; Lotz et al. 2004, 2008; Rodriguez-Gomez et al. 2019).
//!
//! Provides:
//! - Multi-component 2D elliptical Sérsic (`n`, `R_e`, `q`, `PA`, `m_tot`) + exponential disk
//!   (`R_s`, `q`, `PA`, `m_tot`) + constant sky forward modeler with central sub-pixel
//!   oversampling and separable 2D Gaussian PSF convolution.
//! - Fast Levenberg-Marquardt (LM) 2D residual fitter on 2D FITS/snapshot cutouts or built-in
//!   synthetic galaxy benchmarks.
//! - Exact non-parametric `statmorph` diagnostics: Concentration $C = 5\log_{10}(r_{80}/r_{20})$,
//!   Asymmetry $A$, Smoothness $S$, Gini $G$, $M_{20}$, and Lotz+08 merger statistic $S(G, M_{20})$.
//! - Canonical `galfit.feedme` parameter deck generator, `run_statmorph.py` reproducible Python
//!   exporter, and ADS BibTeX references (`Peng2010AJ....139.2097P`,
//!   `RodriguezGomez2019MNRAS.483.4140R`).

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::{LN_10, PI};

/// Maximum supported cutout dimension along each axis for synchronous API fitting.
pub const MAX_CUTOUT_DIM: usize = 256;
/// Minimum supported cutout dimension along each axis.
pub const MIN_CUTOUT_DIM: usize = 16;
/// Default photometric magnitude zeropoint (AB mag).
pub const DEFAULT_MAG_ZEROPOINT: f64 = 25.0;
/// Exact conversion factor $R_e / R_s$ for an exponential ($n = 1$) disk ($b_1 \approx 1.67834699$).
pub const EXP_DISK_RE_OVER_RS: f64 = 1.678_346_990_016_660_5;

/// Built-in galaxy morphology benchmark presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GalfitPreset {
    /// Pure exponential disk ($n = 1.0$, $q = 0.65$, $\mathrm{PA} = 35^\circ$).
    ExpDiskN1,
    /// Classical de Vaucouleurs elliptical ($n = 4.0$, $q = 0.80$, $\mathrm{PA} = -25^\circ$).
    DeVaucouleursN4,
    /// Two-component bulge ($n = 3.5$) + exponential disk ($n = 1.0$) spiral galaxy.
    BulgeDiskSpiral,
    /// Disturbed late-stage merger with secondary tidal clump (elevated $A$, high $G$–$M_{20}$).
    MergerAsymmetric,
    /// High-redshift compact JWST spheroid ($n = 2.5$, small $R_e$).
    JwstCompactSpheroid,
}

impl GalfitPreset {
    pub fn from_str_loose(raw: Option<&str>) -> Self {
        match raw
            .map(|s| s.trim().to_ascii_lowercase().replace('-', "_"))
            .as_deref()
        {
            Some("devaucouleurs_n4") | Some("devaucouleurs") | Some("elliptical") | Some("n4") => {
                Self::DeVaucouleursN4
            }
            Some("bulge_disk_spiral") | Some("bulge_disk") | Some("spiral") => {
                Self::BulgeDiskSpiral
            }
            Some("merger_asymmetric") | Some("merger") | Some("disturbed") => {
                Self::MergerAsymmetric
            }
            Some("jwst_compact_spheroid") | Some("jwst_compact") | Some("compact") => {
                Self::JwstCompactSpheroid
            }
            _ => Self::ExpDiskN1,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::ExpDiskN1 => "exp_disk_n1",
            Self::DeVaucouleursN4 => "devaucouleurs_n4",
            Self::BulgeDiskSpiral => "bulge_disk_spiral",
            Self::MergerAsymmetric => "merger_asymmetric",
            Self::JwstCompactSpheroid => "jwst_compact_spheroid",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::ExpDiskN1 => "Exponential Disk (n = 1)",
            Self::DeVaucouleursN4 => "de Vaucouleurs Elliptical (n = 4)",
            Self::BulgeDiskSpiral => "Bulge + Exponential Disk Spiral",
            Self::MergerAsymmetric => "Asymmetric Merger / Tidal Clump",
            Self::JwstCompactSpheroid => "JWST Compact Spheroid (n = 2.5)",
        }
    }
}

/// 2D elliptical Sérsic profile component (GALFIT convention).
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct SersicComponent {
    /// Center X coordinate in pixels (0-indexed pixel centers).
    pub x0: f64,
    /// Center Y coordinate in pixels (0-indexed pixel centers).
    pub y0: f64,
    /// Integrated total magnitude $m_{\mathrm{tot}}$ relative to `mag_zeropoint`.
    pub m_tot: f64,
    /// Effective (half-light) radius $R_e$ along the major axis in pixels.
    pub r_e: f64,
    /// Sérsic index $n$ ($n=1$ exponential disk, $n=4$ de Vaucouleurs).
    pub n: f64,
    /// Axis ratio $q = b / a \in (0, 1]$.
    pub q: f64,
    /// Position angle in degrees (GALFIT convention: 0° = +y North, +90° = -x East).
    pub pa_deg: f64,
}

/// 2D elliptical exponential disk component (GALFIT `expdisk`).
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct ExpDiskComponent {
    /// Center X coordinate in pixels.
    pub x0: f64,
    /// Center Y coordinate in pixels.
    pub y0: f64,
    /// Integrated total magnitude $m_{\mathrm{tot}}$.
    pub m_tot: f64,
    /// Exponential scale length $R_s$ along the major axis in pixels.
    pub r_s: f64,
    /// Axis ratio $q = b / a \in (0, 1]$.
    pub q: f64,
    /// Position angle in degrees (GALFIT convention).
    pub pa_deg: f64,
}

/// Complete multi-component GALFIT forward model specification.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalfitModelSpec {
    pub sersic: SersicComponent,
    pub exp_disk: Option<ExpDiskComponent>,
    pub sky_level: f64,
    pub mag_zeropoint: f64,
    pub psf_fwhm_px: f64,
}

/// 1$\sigma$ formal parameter uncertainties from $(J^T W J)^{-1}$.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct SersicUncertainties {
    pub x0: f64,
    pub y0: f64,
    pub m_tot: f64,
    pub r_e: f64,
    pub n: f64,
    pub q: f64,
    pub pa_deg: f64,
    pub sky_level: f64,
}

/// Fit convergence and goodness-of-fit diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalfitFitStats {
    pub converged: bool,
    pub iterations: usize,
    pub chi2: f64,
    pub dof: usize,
    pub reduced_chi2: f64,
    pub rms_residual: f64,
    pub peak_residual_frac: f64,
    pub bulge_to_total: f64,
}

/// Exact `statmorph`-style non-parametric morphology diagnostics
/// (Conselice+03 CAS, Lotz+04/08 Gini–$M_{20}$, Rodriguez-Gomez+19).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatmorphDiagnostics {
    pub centroid_x: f64,
    pub centroid_y: f64,
    pub r_petrosian_px: f64,
    pub r_half_px: f64,
    pub r20_px: f64,
    pub r80_px: f64,
    pub concentration_c: f64,
    pub asymmetry_a: f64,
    pub smoothness_s: f64,
    pub gini: f64,
    pub m20: f64,
    pub s_g_m20: f64,
    pub is_merger: bool,
    pub morph_class: String,
    pub ellipticity_mom: f64,
    pub pa_mom_deg: f64,
}

/// 1D azimuthally averaged radial surface brightness profile for Data vs. Model comparison.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RadialProfilePoint {
    pub r_px: f64,
    pub data_flux: f64,
    pub model_flux: f64,
    pub residual_flux: f64,
}

/// Request payload for `POST /api/toolkits/galfit/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalfitToolkitRequest {
    /// Optional built-in preset name (`exp_disk_n1`, `devaucouleurs_n4`, `bulge_disk_spiral`,
    /// `merger_asymmetric`, `jwst_compact_spheroid`).
    #[serde(default)]
    pub preset: Option<String>,
    /// Optional user-supplied 2D cutout image (row-major `width * height` flux values).
    #[serde(default)]
    pub image: Option<Vec<f64>>,
    /// Cutout width in pixels (defaults to 64 for presets; required if `image` is given).
    #[serde(default)]
    pub width: Option<usize>,
    /// Cutout height in pixels (defaults to 64 for presets; required if `image` is given).
    #[serde(default)]
    pub height: Option<usize>,
    /// Optional Gaussian PSF FWHM in pixels (defaults to 2.2 px; 0 disables PSF convolution).
    #[serde(default)]
    pub psf_fwhm_px: Option<f64>,
    /// Optional photometric magnitude zeropoint (defaults to 25.0 AB mag).
    #[serde(default)]
    pub mag_zeropoint: Option<f64>,
    /// Optional pixel scale in arcsec/pixel for `galfit.feedme` metadata (defaults to 0.06).
    #[serde(default)]
    pub plate_scale_arcsec: Option<f64>,
    /// Optional SNR for synthetic preset noise injection (defaults to 80.0; 0 = noiseless).
    #[serde(default)]
    pub snr: Option<f64>,
    /// Optional deterministic RNG seed for synthetic presets.
    #[serde(default)]
    pub seed: Option<u64>,
    /// Fit a two-component Sérsic + exponential disk model instead of single Sérsic.
    #[serde(default)]
    pub include_exp_disk: Option<bool>,
    /// Optional initial Sérsic guess override (if omitted, estimated automatically from moments).
    #[serde(default)]
    pub initial_sersic: Option<SersicComponent>,
    /// Optional initial exponential disk guess override.
    #[serde(default)]
    pub initial_exp_disk: Option<ExpDiskComponent>,
    /// Optional maximum Levenberg-Marquardt iterations (defaults to 35, clamped to [1, 100]).
    #[serde(default)]
    pub max_iter: Option<usize>,
    /// Optional object label for exported `galfit.feedme` and `run_statmorph.py`.
    #[serde(default)]
    pub object_name: Option<String>,
}

/// Complete response payload for `POST /api/toolkits/galfit/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalfitToolkitResponse {
    pub preset_id: String,
    pub object_name: String,
    pub width: usize,
    pub height: usize,
    pub plate_scale_arcsec: f64,
    pub mag_zeropoint: f64,
    pub psf_fwhm_px: f64,
    pub fitted_model: GalfitModelSpec,
    pub uncertainties: SersicUncertainties,
    pub fit_stats: GalfitFitStats,
    pub statmorph: StatmorphDiagnostics,
    pub radial_profile: Vec<RadialProfilePoint>,
    pub data_image: Vec<f64>,
    pub model_image: Vec<f64>,
    pub residual_image: Vec<f64>,
    pub galfit_feedme: String,
    pub run_statmorph_py: String,
    pub bibtex: String,
}

/// High-accuracy Lanczos approximation to $\ln\Gamma(z)$ for $z > 0$.
pub fn ln_gamma(z: f64) -> f64 {
    const COEFFS: [f64; 9] = [
        0.999_999_999_999_809_9,
        676.520_368_121_885_1,
        -1_259.139_216_722_402_8,
        771.323_428_777_653_1,
        -176.615_029_162_140_6,
        12.507_343_278_686_905,
        -0.138_571_095_265_720_12,
        9.984_369_578_019_572e-6,
        1.505_632_735_149_311_6e-7,
    ];
    let z = z.max(1e-6);
    if z < 0.5 {
        return PI.ln() - (PI * z).sin().abs().max(1e-300).ln() - ln_gamma(1.0 - z);
    }
    let zm1 = z - 1.0;
    let mut x = COEFFS[0];
    for (i, &c) in COEFFS.iter().enumerate().skip(1) {
        x += c / (zm1 + i as f64);
    }
    let t = zm1 + 7.5;
    0.5 * (2.0 * PI).ln() + (zm1 + 0.5) * t.ln() - t + x.ln()
}

/// Ciotti & Bertin (1999) asymptotic expansion for the Sérsic constant $b_n$
/// satisfying $\Gamma(2n) = 2\gamma(2n, b_n)$.
#[inline]
pub fn sersic_bn_exact(n: f64) -> f64 {
    let n = n.clamp(0.2, 12.0);
    if n < 0.36 {
        // MacArthur et al. (2003) low-n polynomial fit
        0.019_45 - 0.8902 * n + 10.95 * n * n - 19.67 * n.powi(3) + 13.43 * n.powi(4)
    } else {
        2.0 * n - (1.0 / 3.0)
            + 4.0 / (405.0 * n)
            + 46.0 / (25_515.0 * n * n)
            + 131.0 / (1_148_175.0 * n.powi(3))
            - 2_194_697.0 / (30_690_717_750.0 * n.powi(4))
    }
}

/// Convert integrated magnitude $m_{\mathrm{tot}}$ to total flux given `mag_zeropoint`.
#[inline]
pub fn mag_to_flux(m_tot: f64, mag_zeropoint: f64) -> f64 {
    10.0_f64.powf(-0.4 * (m_tot - mag_zeropoint))
}

/// Convert positive total flux to integrated magnitude given `mag_zeropoint`.
#[inline]
pub fn flux_to_mag(flux: f64, mag_zeropoint: f64) -> f64 {
    mag_zeropoint - 2.5 * flux.max(1e-12).log10()
}

/// Compute surface brightness $I_e$ at $r = R_e$ for an elliptical Sérsic profile
/// such that the exact 2D integral over $\mathbb{R}^2$ equals $F_{\mathrm{tot}}$.
#[inline]
pub fn sersic_ie_from_flux(f_tot: f64, r_e: f64, n: f64, q: f64) -> f64 {
    let r_e = r_e.max(0.2);
    let n = n.clamp(0.2, 10.0);
    let q = q.clamp(0.08, 1.0);
    let bn = sersic_bn_exact(n);
    let ln_denom = (2.0 * PI * q * r_e * r_e * n).ln() + bn + ln_gamma(2.0 * n) - 2.0 * n * bn.ln();
    f_tot.max(1e-12) * (-ln_denom).exp()
}

/// Wrap a GALFIT position angle in degrees into `[-90, 90)` in O(1) time.
#[inline]
fn wrap_pa_deg(pa_deg: f64) -> f64 {
    if !pa_deg.is_finite() {
        return 0.0;
    }
    ((pa_deg + 90.0).rem_euclid(180.0)) - 90.0
}

/// Elliptical radius $r_{\mathrm{ell}}$ in GALFIT convention (PA = 0° along +y, +90° along -x).
#[cfg(test)]
#[inline]
fn elliptical_radius(dx: f64, dy: f64, q: f64, sin_pa: f64, cos_pa: f64) -> f64 {
    let x_maj = -dx * sin_pa + dy * cos_pa;
    let y_min = dx * cos_pa + dy * sin_pa;
    let inv_q = 1.0 / q.clamp(0.08, 1.0);
    (x_maj * x_maj + (y_min * inv_q) * (y_min * inv_q)).sqrt()
}

/// Evaluate a 2D elliptical Sérsic component onto a `width x height` image, adding into `out`.
/// Uses 5x5 sub-pixel oversampling within $r_{\mathrm{ell}} < 3.5$ px to integrate steep
/// $n \ge 3$ central cusps accurately (Peng et al. 2002 §2.2).
pub fn add_sersic_component(
    out: &mut [f64],
    width: usize,
    height: usize,
    comp: &SersicComponent,
    mag_zeropoint: f64,
) {
    let n = comp.n.clamp(0.2, 10.0);
    let r_e = comp.r_e.max(0.25);
    let q = comp.q.clamp(0.08, 1.0);
    let inv_q = 1.0 / q;
    let inv_q2 = inv_q * inv_q;
    let bn = sersic_bn_exact(n);
    let inv_n = 1.0 / n;
    let f_tot = mag_to_flux(comp.m_tot, mag_zeropoint);
    let ie = sersic_ie_from_flux(f_tot, r_e, n, q);
    let ie_ebn = ie * bn.exp();
    let inv_re = 1.0 / r_e;
    let inv_re2 = inv_re * inv_re;
    let pa_rad = comp.pa_deg.to_radians();
    let (sin_pa, cos_pa) = pa_rad.sin_cos();

    const SUB: usize = 5;
    const INV_SUB2: f64 = 1.0 / ((SUB * SUB) as f64);
    const SUB_OFFSETS: [f64; SUB] = [-0.4, -0.2, 0.0, 0.2, 0.4];
    const R_CUSP2: f64 = 3.5 * 3.5;
    const R_MIN2: f64 = 1e-8; // (1e-4)^2

    // Precompute specialized exponent evaluation mode outside the pixel loop
    enum SersicMode {
        Gaussian(f64),      // n == 0.5: exp(-k * r2)
        Exponential(f64),   // n == 1.0: exp(-k * sqrt(r2))
        QuarticRoot(f64),   // n == 2.0: exp(-k * r2^(1/4))
        DeVaucouleurs(f64), // n == 4.0: exp(-k * r2^(1/8))
        General(f64, f64),  // (half_inv_n, bn * inv_re^inv_n)
    }
    let mode = if (n - 0.5).abs() < 1e-12 {
        SersicMode::Gaussian(bn * inv_re2)
    } else if (n - 1.0).abs() < 1e-12 {
        SersicMode::Exponential(bn * inv_re)
    } else if (n - 2.0).abs() < 1e-12 {
        SersicMode::QuarticRoot(bn * inv_re.sqrt())
    } else if (n - 4.0).abs() < 1e-12 {
        SersicMode::DeVaucouleurs(bn * inv_re.sqrt().sqrt())
    } else {
        SersicMode::General(0.5 * inv_n, bn * inv_re.powf(inv_n))
    };

    #[inline(always)]
    fn eval_sersic_r2(r2: f64, ie_ebn: f64, mode: &SersicMode) -> f64 {
        let neg_arg = match *mode {
            SersicMode::Gaussian(k) => -k * r2,
            SersicMode::Exponential(k) => -k * r2.sqrt(),
            SersicMode::QuarticRoot(k) => -k * r2.sqrt().sqrt(),
            SersicMode::DeVaucouleurs(k) => -k * r2.sqrt().sqrt().sqrt(),
            SersicMode::General(half_inv_n, bn_scale) => -bn_scale * r2.powf(half_inv_n),
        };
        ie_ebn * neg_arg.max(-700.0).exp()
    }

    // Precompute sub-pixel rotated coordinate offsets once outside the pixel loops
    let mut sub_xm_y = [0.0_f64; SUB];
    let mut sub_ym_y = [0.0_f64; SUB];
    let mut sub_xm_x = [0.0_f64; SUB];
    let mut sub_ym_x = [0.0_f64; SUB];
    for s in 0..SUB {
        let off = SUB_OFFSETS[s];
        sub_xm_y[s] = off * cos_pa;
        sub_ym_y[s] = off * sin_pa;
        sub_xm_x[s] = -off * sin_pa;
        sub_ym_x[s] = off * cos_pa;
    }

    for y in 0..height {
        let dy0 = y as f64 - comp.y0;
        let dy_cos = dy0 * cos_pa;
        let dy_sin = dy0 * sin_pa;
        let out_row = &mut out[y * width..(y + 1) * width];
        for (x, dst) in out_row.iter_mut().enumerate() {
            let dx0 = x as f64 - comp.x0;
            let x_maj = -dx0 * sin_pa + dy_cos;
            let y_min = dx0 * cos_pa + dy_sin;
            let r2 = x_maj * x_maj + y_min * y_min * inv_q2;
            let val = if r2 < R_CUSP2 {
                let mut acc = 0.0;
                for sy in 0..SUB {
                    let xm_y = x_maj + sub_xm_y[sy];
                    let ym_y = y_min + sub_ym_y[sy];
                    for sx in 0..SUB {
                        let xm = xm_y + sub_xm_x[sx];
                        let ym = ym_y + sub_ym_x[sx];
                        let rs2 = (xm * xm + ym * ym * inv_q2).max(R_MIN2);
                        acc += eval_sersic_r2(rs2, ie_ebn, &mode);
                    }
                }
                acc * INV_SUB2
            } else {
                eval_sersic_r2(r2, ie_ebn, &mode)
            };
            *dst += val;
        }
    }
}

/// Evaluate a 2D elliptical exponential disk component onto a `width x height` image, adding into `out`.
pub fn add_exp_disk_component(
    out: &mut [f64],
    width: usize,
    height: usize,
    comp: &ExpDiskComponent,
    mag_zeropoint: f64,
) {
    let r_s = comp.r_s.max(0.25);
    let inv_rs = 1.0 / r_s;
    let q = comp.q.clamp(0.08, 1.0);
    let inv_q = 1.0 / q;
    let inv_q2 = inv_q * inv_q;
    let f_tot = mag_to_flux(comp.m_tot, mag_zeropoint);
    let i0 = f_tot / (2.0 * PI * q * r_s * r_s);
    let pa_rad = comp.pa_deg.to_radians();
    let (sin_pa, cos_pa) = pa_rad.sin_cos();

    const SUB: usize = 3;
    const INV_SUB2: f64 = 1.0 / ((SUB * SUB) as f64);
    const SUB_OFFSETS: [f64; SUB] = [-1.0 / 3.0, 0.0, 1.0 / 3.0];
    const R_CUSP2: f64 = 2.5 * 2.5;

    let mut sub_xm_y = [0.0_f64; SUB];
    let mut sub_ym_y = [0.0_f64; SUB];
    let mut sub_xm_x = [0.0_f64; SUB];
    let mut sub_ym_x = [0.0_f64; SUB];
    for s in 0..SUB {
        let off = SUB_OFFSETS[s];
        sub_xm_y[s] = off * cos_pa;
        sub_ym_y[s] = off * sin_pa;
        sub_xm_x[s] = -off * sin_pa;
        sub_ym_x[s] = off * cos_pa;
    }

    for y in 0..height {
        let dy0 = y as f64 - comp.y0;
        let dy_cos = dy0 * cos_pa;
        let dy_sin = dy0 * sin_pa;
        let out_row = &mut out[y * width..(y + 1) * width];
        for (x, dst) in out_row.iter_mut().enumerate() {
            let dx0 = x as f64 - comp.x0;
            let x_maj = -dx0 * sin_pa + dy_cos;
            let y_min = dx0 * cos_pa + dy_sin;
            let r2 = x_maj * x_maj + y_min * y_min * inv_q2;
            let val = if r2 < R_CUSP2 {
                let mut acc = 0.0;
                for sy in 0..SUB {
                    let xm_y = x_maj + sub_xm_y[sy];
                    let ym_y = y_min + sub_ym_y[sy];
                    for sx in 0..SUB {
                        let xm = xm_y + sub_xm_x[sx];
                        let ym = ym_y + sub_ym_x[sx];
                        let r = (xm * xm + ym * ym * inv_q2).sqrt();
                        acc += i0 * (-r * inv_rs).max(-700.0).exp();
                    }
                }
                acc * INV_SUB2
            } else {
                i0 * (-r2.sqrt() * inv_rs).max(-700.0).exp()
            };
            *dst += val;
        }
    }
}

/// Build a normalized 1D Gaussian PSF kernel from FWHM in pixels.
pub fn build_gaussian_psf_1d(fwhm_px: f64) -> Vec<f64> {
    if fwhm_px <= 1e-3 {
        return vec![1.0];
    }
    let sigma = fwhm_px / (2.0 * (2.0_f64 * 2.0_f64.ln()).sqrt());
    let half = (3.5 * sigma).ceil().clamp(1.0, 18.0) as usize;
    let len = 2 * half + 1;
    let mut k = vec![0.0_f64; len];
    let inv_2s2 = 1.0 / (2.0 * sigma * sigma);
    k[half] = 1.0;
    let mut sum = 1.0;
    for dx in 1..=half {
        let dxf = dx as f64;
        let v = (-(dxf * dxf) * inv_2s2).exp();
        k[half - dx] = v;
        k[half + dx] = v;
        sum += 2.0 * v;
    }
    let inv_sum = 1.0 / sum;
    for v in &mut k {
        *v *= inv_sum;
    }
    k
}

/// Separable 2D Gaussian PSF convolution with edge-clamped boundary conditions using
/// caller-provided reusable scratch (`tmp`) and output (`out`) buffers.
fn convolve_gaussian_psf_into(
    image: &[f64],
    width: usize,
    height: usize,
    kernel: &[f64],
    tmp: &mut [f64],
    out: &mut [f64],
) {
    let npix = width * height;
    if kernel.len() <= 1 || width == 0 || height == 0 {
        out[..npix].copy_from_slice(&image[..npix]);
        return;
    }
    let half_u = kernel.len() / 2;
    let half = half_u as isize;
    let w_max = width as isize - 1;
    let h_max = height as isize - 1;
    let left_end = half_u.min(width);
    let right_start = width.saturating_sub(half_u).max(left_end);

    // Horizontal pass: split border vs interior [half..width-half] to remove inner-loop clamp
    for y in 0..height {
        let row = y * width;
        let src_row = &image[row..row + width];
        let dst_row = &mut tmp[row..row + width];

        for (x, dst_px) in dst_row.iter_mut().enumerate().take(left_end) {
            let mut acc = 0.0;
            for (ki, &kv) in kernel.iter().enumerate() {
                let sx = (x as isize + ki as isize - half).clamp(0, w_max) as usize;
                acc += src_row[sx] * kv;
            }
            *dst_px = acc;
        }
        for (x, dst_px) in dst_row
            .iter_mut()
            .enumerate()
            .take(right_start)
            .skip(left_end)
        {
            let base = x - half_u;
            let win = &src_row[base..base + kernel.len()];
            let mut acc = 0.0;
            for (&px, &kv) in win.iter().zip(kernel.iter()) {
                acc += px * kv;
            }
            *dst_px = acc;
        }
        for (x, dst_px) in dst_row.iter_mut().enumerate().skip(right_start) {
            let mut acc = 0.0;
            for (ki, &kv) in kernel.iter().enumerate() {
                let sx = (x as isize + ki as isize - half).clamp(0, w_max) as usize;
                acc += src_row[sx] * kv;
            }
            *dst_px = acc;
        }
    }

    // Vertical pass: inverted (y, ki, x) loop order for contiguous row-major FMA vectorization
    for y in 0..height {
        let dst = &mut out[y * width..(y + 1) * width];
        let k0 = kernel[0];
        let sy0 = (y as isize - half).clamp(0, h_max) as usize;
        let src0 = &tmp[sy0 * width..(sy0 + 1) * width];
        for (d, &s) in dst.iter_mut().zip(src0.iter()) {
            *d = s * k0;
        }
        for (ki, &kv) in kernel.iter().enumerate().skip(1) {
            let sy = (y as isize + ki as isize - half).clamp(0, h_max) as usize;
            let src = &tmp[sy * width..(sy + 1) * width];
            for (d, &s) in dst.iter_mut().zip(src.iter()) {
                *d += s * kv;
            }
        }
    }
}

/// Separable 2D Gaussian PSF convolution with edge-clamped boundary conditions.
pub fn convolve_gaussian_psf(
    image: &[f64],
    width: usize,
    height: usize,
    fwhm_px: f64,
) -> Vec<f64> {
    if fwhm_px <= 1e-3 || width == 0 || height == 0 {
        return image.to_vec();
    }
    let kernel = build_gaussian_psf_1d(fwhm_px);
    if kernel.len() == 1 {
        return image.to_vec();
    }
    let mut tmp = vec![0.0; width * height];
    let mut out = vec![0.0; width * height];
    convolve_gaussian_psf_into(image, width, height, &kernel, &mut tmp, &mut out);
    out
}

/// Forward-model a complete `GalfitModelSpec` (Sérsic + optional exponential disk, convolved with
/// the Gaussian PSF, plus constant sky background).
pub fn render_galfit_model(spec: &GalfitModelSpec, width: usize, height: usize) -> Vec<f64> {
    let mut intrinsic = vec![0.0; width * height];
    add_sersic_component(
        &mut intrinsic,
        width,
        height,
        &spec.sersic,
        spec.mag_zeropoint,
    );
    if let Some(ref disk) = spec.exp_disk {
        add_exp_disk_component(&mut intrinsic, width, height, disk, spec.mag_zeropoint);
    }
    let mut convolved = convolve_gaussian_psf(&intrinsic, width, height, spec.psf_fwhm_px);
    if spec.sky_level.abs() > 0.0 {
        for px in &mut convolved {
            *px += spec.sky_level;
        }
    }
    convolved
}

/// Deterministic xorshift64* PRNG for reproducible synthetic benchmark noise.
struct XorShift64 {
    state: u64,
}

impl XorShift64 {
    fn new(seed: u64) -> Self {
        Self {
            state: if seed == 0 {
                0x9E37_79B9_7F4A_7C15
            } else {
                seed
            },
        }
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.state = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    fn next_uniform(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    fn next_gaussian(&mut self) -> f64 {
        let u1 = self.next_uniform().clamp(1e-12, 1.0 - 1e-12);
        let u2 = self.next_uniform();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

/// Synthesize a benchmark 2D cutout image for a given `GalfitPreset`.
pub fn synthesize_preset_cutout(
    preset: GalfitPreset,
    width: usize,
    height: usize,
    psf_fwhm_px: f64,
    mag_zeropoint: f64,
    snr: f64,
    seed: u64,
) -> (Vec<f64>, GalfitModelSpec) {
    let cx = (width as f64 - 1.0) * 0.5;
    let cy = (height as f64 - 1.0) * 0.5;
    let scale = (width.min(height) as f64) / 64.0;

    let (spec, extra_clump) = match preset {
        GalfitPreset::ExpDiskN1 => (
            GalfitModelSpec {
                sersic: SersicComponent {
                    x0: cx,
                    y0: cy,
                    m_tot: 15.2,
                    r_e: 9.5 * scale,
                    n: 1.0,
                    q: 0.65,
                    pa_deg: 35.0,
                },
                exp_disk: None,
                sky_level: 1.2,
                mag_zeropoint,
                psf_fwhm_px,
            },
            None,
        ),
        GalfitPreset::DeVaucouleursN4 => (
            GalfitModelSpec {
                sersic: SersicComponent {
                    x0: cx,
                    y0: cy,
                    m_tot: 14.8,
                    r_e: 8.0 * scale,
                    n: 4.0,
                    q: 0.80,
                    pa_deg: -25.0,
                },
                exp_disk: None,
                sky_level: 1.0,
                mag_zeropoint,
                psf_fwhm_px,
            },
            None,
        ),
        GalfitPreset::BulgeDiskSpiral => (
            GalfitModelSpec {
                sersic: SersicComponent {
                    x0: cx,
                    y0: cy,
                    m_tot: 16.0,
                    r_e: 3.6 * scale,
                    n: 3.5,
                    q: 0.85,
                    pa_deg: 20.0,
                },
                exp_disk: Some(ExpDiskComponent {
                    x0: cx,
                    y0: cy,
                    m_tot: 15.1,
                    r_s: 7.5 * scale,
                    q: 0.55,
                    pa_deg: 28.0,
                }),
                sky_level: 1.0,
                mag_zeropoint,
                psf_fwhm_px,
            },
            None,
        ),
        GalfitPreset::MergerAsymmetric => (
            GalfitModelSpec {
                sersic: SersicComponent {
                    x0: cx - 3.0 * scale,
                    y0: cy - 1.5 * scale,
                    m_tot: 15.3,
                    r_e: 7.0 * scale,
                    n: 2.2,
                    q: 0.72,
                    pa_deg: 48.0,
                },
                exp_disk: None,
                sky_level: 1.0,
                mag_zeropoint,
                psf_fwhm_px,
            },
            Some(SersicComponent {
                x0: cx + 7.5 * scale,
                y0: cy + 4.5 * scale,
                m_tot: 15.9,
                r_e: 4.2 * scale,
                n: 1.2,
                q: 0.60,
                pa_deg: -15.0,
            }),
        ),
        GalfitPreset::JwstCompactSpheroid => (
            GalfitModelSpec {
                sersic: SersicComponent {
                    x0: cx,
                    y0: cy,
                    m_tot: 16.4,
                    r_e: 4.5 * scale,
                    n: 2.5,
                    q: 0.76,
                    pa_deg: 62.0,
                },
                exp_disk: None,
                sky_level: 0.8,
                mag_zeropoint,
                psf_fwhm_px,
            },
            None,
        ),
    };

    let mut intrinsic = vec![0.0; width * height];
    add_sersic_component(&mut intrinsic, width, height, &spec.sersic, mag_zeropoint);
    if let Some(ref disk) = spec.exp_disk {
        add_exp_disk_component(&mut intrinsic, width, height, disk, mag_zeropoint);
    }
    if let Some(ref clump) = extra_clump {
        add_sersic_component(&mut intrinsic, width, height, clump, mag_zeropoint);
    }
    let mut img = convolve_gaussian_psf(&intrinsic, width, height, psf_fwhm_px);
    for px in &mut img {
        *px += spec.sky_level;
    }

    if snr > 0.0 {
        let peak = img
            .iter()
            .copied()
            .fold(0.0_f64, |acc, v| acc.max(v - spec.sky_level));
        let noise_floor = (peak / snr).max(1e-4);
        let mut rng = XorShift64::new(seed);
        for px in &mut img {
            let sig_noise = ((px.max(0.0) * noise_floor * 0.15) + noise_floor * noise_floor).sqrt();
            *px += rng.next_gaussian() * sig_noise;
        }
    }

    (img, spec)
}

/// Estimate sky background from the border pixels (median of outer 2-pixel rim).
pub fn estimate_border_sky(image: &[f64], width: usize, height: usize) -> f64 {
    let mut border = Vec::with_capacity(4 * (width + height));
    for y in 0..height {
        for x in 0..width {
            if x < 2 || x + 2 >= width || y < 2 || y + 2 >= height {
                let v = image[y * width + x];
                if v.is_finite() {
                    border.push(v);
                }
            }
        }
    }
    if border.is_empty() {
        return 0.0;
    }
    border.sort_by(|a, b| a.total_cmp(b));
    border[border.len() / 2]
}

/// Estimate initial Sérsic parameters directly from image moments and border sky.
pub fn estimate_initial_sersic(
    image: &[f64],
    width: usize,
    height: usize,
    mag_zeropoint: f64,
) -> (SersicComponent, f64) {
    let sky = estimate_border_sky(image, width, height);
    let mut sum_f = 0.0;
    let mut sum_x = 0.0;
    let mut sum_y = 0.0;
    for y in 0..height {
        for x in 0..width {
            let f = (image[y * width + x] - sky).max(0.0);
            sum_f += f;
            sum_x += f * x as f64;
            sum_y += f * y as f64;
        }
    }
    let (x0, y0) = if sum_f > 1e-9 {
        (sum_x / sum_f, sum_y / sum_f)
    } else {
        ((width as f64 - 1.0) * 0.5, (height as f64 - 1.0) * 0.5)
    };

    let mut mxx = 0.0;
    let mut myy = 0.0;
    let mut mxy = 0.0;
    for y in 0..height {
        let dy = y as f64 - y0;
        for x in 0..width {
            let dx = x as f64 - x0;
            let f = (image[y * width + x] - sky).max(0.0);
            mxx += f * dx * dx;
            myy += f * dy * dy;
            mxy += f * dx * dy;
        }
    }
    let (r_e, q, pa_deg) = if sum_f > 1e-9 {
        mxx /= sum_f;
        myy /= sum_f;
        mxy /= sum_f;
        let tr = mxx + myy;
        let diff = mxx - myy;
        let disc = (diff * diff + 4.0 * mxy * mxy).sqrt();
        let lam1 = (0.5 * (tr + disc)).max(0.5);
        let lam2 = (0.5 * (tr - disc)).max(0.1);
        let q_est = (lam2 / lam1).sqrt().clamp(0.25, 0.98);
        let r_e_est = (lam1.sqrt() * 1.15).clamp(1.5, (width.min(height) as f64) * 0.35);
        // Principal axis angle in image coordinates (from +x toward +y)
        let theta_x = 0.5 * (2.0 * mxy).atan2(mxx - myy);
        // Convert to GALFIT PA (0 deg = +y, +90 deg = -x): u_maj = (-sin PA, cos PA) => PA = theta_x - pi/2
        let pa = wrap_pa_deg((theta_x - PI * 0.5).to_degrees());
        (r_e_est, q_est, pa)
    } else {
        (6.0, 0.8, 0.0)
    };

    let m_tot = flux_to_mag(sum_f.max(1.0), mag_zeropoint);
    (
        SersicComponent {
            x0,
            y0,
            m_tot,
            r_e,
            n: 1.8,
            q,
            pa_deg,
        },
        sky,
    )
}

const MAX_LM_PAR: usize = 14;

/// Solve an `n x n` (`n <= MAX_LM_PAR`) linear system `A x = b` via Gaussian elimination
/// with partial pivoting using stack-allocated fixed-size arrays (zero heap allocations).
fn solve_linear_system_fixed(
    mut a: [[f64; MAX_LM_PAR]; MAX_LM_PAR],
    mut b: [f64; MAX_LM_PAR],
    n: usize,
) -> Option<[f64; MAX_LM_PAR]> {
    for col in 0..n {
        let mut pivot_row = col;
        let mut max_val = a[col][col].abs();
        for (row, rvec) in a.iter().enumerate().take(n).skip(col + 1) {
            let v = rvec[col].abs();
            if v > max_val {
                max_val = v;
                pivot_row = row;
            }
        }
        if max_val < 1e-18 || !max_val.is_finite() {
            return None;
        }
        if pivot_row != col {
            a.swap(col, pivot_row);
            b.swap(col, pivot_row);
        }
        let diag = a[col][col];
        for row in (col + 1)..n {
            let factor = a[row][col] / diag;
            a[row][col] = 0.0;
            for k in (col + 1)..n {
                a[row][k] -= factor * a[col][k];
            }
            b[row] -= factor * b[col];
        }
    }
    let mut x = [0.0; MAX_LM_PAR];
    for row in (0..n).rev() {
        let mut sum = b[row];
        for k in (row + 1)..n {
            sum -= a[row][k] * x[k];
        }
        x[row] = sum / a[row][row];
        if !x[row].is_finite() {
            return None;
        }
    }
    Some(x)
}

/// Invert a small symmetric positive-definite matrix (`n <= MAX_LM_PAR`) on the stack.
fn invert_small_matrix_fixed(
    mat: &[[f64; MAX_LM_PAR]; MAX_LM_PAR],
    n: usize,
) -> Option<[[f64; MAX_LM_PAR]; MAX_LM_PAR]> {
    let mut inv = [[0.0; MAX_LM_PAR]; MAX_LM_PAR];
    for j in 0..n {
        let mut rhs = [0.0; MAX_LM_PAR];
        rhs[j] = 1.0;
        let col = solve_linear_system_fixed(*mat, rhs, n)?;
        for i in 0..n {
            inv[i][j] = col[i];
        }
    }
    Some(inv)
}

fn clamp_params(p: &mut [f64], width: usize, height: usize, two_comp: bool) {
    let w = width as f64;
    let h = height as f64;
    let rmax = w.min(h) * 0.65;
    p[0] = p[0].clamp(2.0, w - 3.0); // x0
    p[1] = p[1].clamp(2.0, h - 3.0); // y0
    p[2] = p[2].clamp(5.0, 35.0); // m_tot
    p[3] = p[3].clamp(0.4, rmax); // r_e
    p[4] = p[4].clamp(0.3, 8.0); // n
    p[5] = p[5].clamp(0.12, 1.0); // q
    // Wrap PA into [-90, 90) in O(1)
    p[6] = wrap_pa_deg(p[6]);
    // p[7] = sky (unbounded finite)
    if two_comp && p.len() >= 14 {
        p[8] = p[8].clamp(2.0, w - 3.0); // disk x0
        p[9] = p[9].clamp(2.0, h - 3.0); // disk y0
        p[10] = p[10].clamp(5.0, 35.0); // disk m_tot
        p[11] = p[11].clamp(0.5, rmax); // disk r_s
        p[12] = p[12].clamp(0.12, 1.0); // disk q
        p[13] = wrap_pa_deg(p[13]); // disk pa_deg
    }
}

fn params_to_spec(
    p: &[f64],
    mag_zeropoint: f64,
    psf_fwhm_px: f64,
    two_comp: bool,
) -> GalfitModelSpec {
    let sersic = SersicComponent {
        x0: p[0],
        y0: p[1],
        m_tot: p[2],
        r_e: p[3],
        n: p[4],
        q: p[5],
        pa_deg: p[6],
    };
    let exp_disk = if two_comp && p.len() >= 14 {
        Some(ExpDiskComponent {
            x0: p[8],
            y0: p[9],
            m_tot: p[10],
            r_s: p[11],
            q: p[12],
            pa_deg: p[13],
        })
    } else {
        None
    };
    GalfitModelSpec {
        sersic,
        exp_disk,
        sky_level: p[7],
        mag_zeropoint,
        psf_fwhm_px,
    }
}

/// Fast Levenberg-Marquardt 2D residual fitter for single-Sérsic or Sérsic + Exponential Disk.
#[allow(clippy::too_many_arguments)]
pub fn fit_galfit_2d_lm(
    data: &[f64],
    width: usize,
    height: usize,
    initial: &GalfitModelSpec,
    max_iter: usize,
) -> (GalfitModelSpec, SersicUncertainties, GalfitFitStats, Vec<f64>) {
    let npix = width * height;
    let two_comp = initial.exp_disk.is_some();
    let npar = if two_comp { 14 } else { 8 };

    // Estimate per-pixel 1-sigma weight from border MAD + Poisson floor (O(N) median via select_nth)
    let sky_est = estimate_border_sky(data, width, height);
    let border_cap = width
        .saturating_mul(6)
        .saturating_add(height.saturating_mul(6))
        .min(npix);
    let mut border_abs_dev = Vec::with_capacity(border_cap);
    for y in 0..height {
        let row = &data[y * width..(y + 1) * width];
        if y < 3 || y + 3 >= height {
            for &v in row {
                border_abs_dev.push((v - sky_est).abs());
            }
        } else {
            let left = 3.min(width);
            for &v in &row[..left] {
                border_abs_dev.push((v - sky_est).abs());
            }
            let right_start = width.saturating_sub(3).max(left);
            for &v in &row[right_start..] {
                border_abs_dev.push((v - sky_est).abs());
            }
        }
    }
    let mad = if border_abs_dev.is_empty() {
        1e-3
    } else {
        let mid = border_abs_dev.len() / 2;
        *border_abs_dev
            .select_nth_unstable_by(mid, |a, b| a.total_cmp(b))
            .1
    };
    let peak = data
        .iter()
        .copied()
        .fold(0.0_f64, |acc, v| acc.max(v - sky_est));
    let sigma_sky = (1.4826 * mad).max(peak * 1e-4).max(1e-5);

    let inv_var: Vec<f64> = data
        .iter()
        .map(|&v| {
            let signal = (v - sky_est).max(0.0);
            let var = sigma_sky * sigma_sky + 0.05 * sigma_sky * signal;
            1.0 / var.max(1e-12)
        })
        .collect();

    let mut params = [0.0_f64; MAX_LM_PAR];
    params[0] = initial.sersic.x0;
    params[1] = initial.sersic.y0;
    params[2] = initial.sersic.m_tot;
    params[3] = initial.sersic.r_e;
    params[4] = initial.sersic.n;
    params[5] = initial.sersic.q;
    params[6] = initial.sersic.pa_deg;
    params[7] = initial.sky_level;
    if let Some(ref d) = initial.exp_disk {
        params[8] = d.x0;
        params[9] = d.y0;
        params[10] = d.m_tot;
        params[11] = d.r_s;
        params[12] = d.q;
        params[13] = d.pa_deg;
    }
    clamp_params(&mut params[..npar], width, height, two_comp);

    const STEP_SIZES: [f64; MAX_LM_PAR] = [
        1e-3, 1e-3, 2e-3, 5e-3, 5e-3, 2e-3, 5e-2, 1e-3, 1e-3, 1e-3, 2e-3, 5e-3, 2e-3, 5e-2,
    ];

    let eval_chi2 = |model: &[f64]| -> f64 {
        let mut c2 = 0.0;
        for i in 0..npix {
            let r = data[i] - model[i];
            c2 += r * r * inv_var[i];
        }
        c2
    };

    let psf_kernel = build_gaussian_psf_1d(initial.psf_fwhm_px);
    let zp = initial.mag_zeropoint;
    let d_mag_factor = -0.4 * LN_10;

    // Reusable buffers hoisted outside the LM loop
    let mut raw_buf = vec![0.0_f64; npix];
    let mut tmp_buf = vec![0.0_f64; npix];
    let mut cur_sersic_psf = vec![0.0_f64; npix];
    let mut cur_disk_psf = if two_comp {
        vec![0.0_f64; npix]
    } else {
        Vec::new()
    };
    let mut cur_model = vec![0.0_f64; npix];
    let mut cand_sersic_psf = vec![0.0_f64; npix];
    let mut cand_disk_psf = if two_comp {
        vec![0.0_f64; npix]
    } else {
        Vec::new()
    };
    let mut cand_model = vec![0.0_f64; npix];
    let mut jac = vec![0.0_f64; npar * npix];
    let mut w_res = vec![0.0_f64; npix];
    let mut w_col = vec![0.0_f64; npix];

    // Hoist per-band Rayon Jacobian scratch buffers outside the LM iteration loop
    let n_workers = rayon::current_num_threads().clamp(1, npar);
    let col_band = npar.div_ceil(n_workers).max(1);
    let n_bands = npar.div_ceil(col_band);
    let mut jac_scratches: Vec<(Vec<f64>, Vec<f64>, Vec<f64>)> = (0..n_bands)
        .map(|_| (vec![0.0_f64; npix], vec![0.0_f64; npix], vec![0.0_f64; npix]))
        .collect();

    let render_components = |spec: &GalfitModelSpec,
                             raw: &mut [f64],
                             tmp: &mut [f64],
                             sersic_psf: &mut [f64],
                             disk_psf: &mut [f64],
                             model_out: &mut [f64]| {
        raw.fill(0.0);
        add_sersic_component(raw, width, height, &spec.sersic, zp);
        convolve_gaussian_psf_into(raw, width, height, &psf_kernel, tmp, sersic_psf);
        if let Some(ref disk) = spec.exp_disk {
            raw.fill(0.0);
            add_exp_disk_component(raw, width, height, disk, zp);
            convolve_gaussian_psf_into(raw, width, height, &psf_kernel, tmp, disk_psf);
            let sky = spec.sky_level;
            for i in 0..npix {
                model_out[i] = sersic_psf[i] + disk_psf[i] + sky;
            }
        } else {
            let sky = spec.sky_level;
            for i in 0..npix {
                model_out[i] = sersic_psf[i] + sky;
            }
        }
    };

    let mut cur_spec = params_to_spec(&params[..npar], zp, initial.psf_fwhm_px, two_comp);
    render_components(
        &cur_spec,
        &mut raw_buf,
        &mut tmp_buf,
        &mut cur_sersic_psf,
        &mut cur_disk_psf,
        &mut cur_model,
    );
    let mut cur_chi2 = eval_chi2(&cur_model);

    let mut lambda = 1e-2_f64;
    let mut converged = false;
    let mut iters = 0usize;
    let mut last_jtj = [[0.0_f64; MAX_LM_PAR]; MAX_LM_PAR];

    for iter in 0..max_iter.clamp(1, 100) {
        iters = iter + 1;

        // Build Jacobian columns in parallel using hoisted per-band scratch buffers:
        // - Exact analytic derivatives for sky_level (j=7) and m_tot (j=2, j=10)
        // - Component-isolated FD (re-renders only the perturbed bulge OR disk, reusing cached partner)
        let cur_sersic_ref = &cur_sersic_psf;
        let cur_disk_ref = &cur_disk_psf;
        let params_snap = params;
        let kernel_ref = &psf_kernel;
        let psf_fwhm = initial.psf_fwhm_px;

        jac.par_chunks_mut(col_band * npix)
            .zip(jac_scratches.par_iter_mut())
            .enumerate()
            .for_each(|(band_idx, (band_jac, (local_raw, local_tmp, local_conv)))| {
                let j_base = band_idx * col_band;
                for (local_j, col) in band_jac.chunks_mut(npix).enumerate() {
                    let j = j_base + local_j;
                    if j == 7 {
                        // Exact d(model)/d(sky_level) = 1.0
                        col.fill(1.0);
                    } else if j == 2 {
                        // Exact d(model)/d(sersic.m_tot) = -0.4 * ln(10) * sersic_psf
                        for i in 0..npix {
                            col[i] = d_mag_factor * cur_sersic_ref[i];
                        }
                    } else if j == 10 {
                        // Exact d(model)/d(disk.m_tot) = -0.4 * ln(10) * disk_psf
                        for i in 0..npix {
                            col[i] = d_mag_factor * cur_disk_ref[i];
                        }
                    } else if j < 7 {
                        // Perturb only the Sérsic component; step backward at the q = 1.0 upper
                        // boundary so the finite-difference Jacobian column does not vanish.
                        let h = if j == 5 && params_snap[j] + STEP_SIZES[j] > 1.0 {
                            -STEP_SIZES[j]
                        } else {
                            STEP_SIZES[j]
                        };
                        let mut p_pert = params_snap;
                        p_pert[j] += h;
                        let spec_p = params_to_spec(&p_pert[..npar], zp, psf_fwhm, two_comp);
                        local_raw.fill(0.0);
                        add_sersic_component(local_raw, width, height, &spec_p.sersic, zp);
                        convolve_gaussian_psf_into(
                            local_raw, width, height, kernel_ref, local_tmp, local_conv,
                        );
                        let inv_h = 1.0 / h;
                        for i in 0..npix {
                            col[i] = (local_conv[i] - cur_sersic_ref[i]) * inv_h;
                        }
                    } else {
                        // Perturb only the exponential disk component (j in 8..14, j != 10);
                        // step backward at the q = 1.0 upper boundary.
                        let h = if j == 12 && params_snap[j] + STEP_SIZES[j] > 1.0 {
                            -STEP_SIZES[j]
                        } else {
                            STEP_SIZES[j]
                        };
                        let mut p_pert = params_snap;
                        p_pert[j] += h;
                        let spec_p = params_to_spec(&p_pert[..npar], zp, psf_fwhm, two_comp);
                        if let Some(ref disk_p) = spec_p.exp_disk {
                            local_raw.fill(0.0);
                            add_exp_disk_component(local_raw, width, height, disk_p, zp);
                            convolve_gaussian_psf_into(
                                local_raw, width, height, kernel_ref, local_tmp, local_conv,
                            );
                            let inv_h = 1.0 / h;
                            for i in 0..npix {
                                col[i] = (local_conv[i] - cur_disk_ref[i]) * inv_h;
                            }
                        } else {
                            col.fill(0.0);
                        }
                    }
                }
            });

        // Accumulate normal equations J^T W J and J^T W r via contiguous column dot products
        for i in 0..npix {
            w_res[i] = inv_var[i] * (data[i] - cur_model[i]);
        }
        let mut jtj = [[0.0_f64; MAX_LM_PAR]; MAX_LM_PAR];
        let mut jtr = [0.0_f64; MAX_LM_PAR];
        for j in 0..npar {
            let col_j = &jac[j * npix..(j + 1) * npix];
            let mut rhs = 0.0;
            for i in 0..npix {
                rhs += col_j[i] * w_res[i];
                w_col[i] = inv_var[i] * col_j[i];
            }
            jtr[j] = rhs;
            for k in j..npar {
                let col_k = &jac[k * npix..(k + 1) * npix];
                let mut dot = 0.0;
                for i in 0..npix {
                    dot += w_col[i] * col_k[i];
                }
                jtj[j][k] = dot;
                jtj[k][j] = dot;
            }
        }
        last_jtj = jtj;

        // Try damped step (stack-only normal-equation solves, zero heap churn)
        let mut accepted = false;
        for _ in 0..6 {
            let mut a = jtj;
            for (j, row) in a.iter_mut().enumerate().take(npar) {
                let d = row[j].max(1e-8);
                row[j] += lambda * d;
            }
            if let Some(delta) = solve_linear_system_fixed(a, jtr, npar) {
                let mut cand = params;
                for j in 0..npar {
                    cand[j] += delta[j];
                }
                clamp_params(&mut cand[..npar], width, height, two_comp);
                let cand_spec = params_to_spec(&cand[..npar], zp, initial.psf_fwhm_px, two_comp);
                render_components(
                    &cand_spec,
                    &mut raw_buf,
                    &mut tmp_buf,
                    &mut cand_sersic_psf,
                    &mut cand_disk_psf,
                    &mut cand_model,
                );
                let cand_chi2 = eval_chi2(&cand_model);
                if cand_chi2 < cur_chi2 {
                    let rel_improv = (cur_chi2 - cand_chi2) / cur_chi2.max(1e-12);
                    params = cand;
                    cur_spec = cand_spec;
                    std::mem::swap(&mut cur_sersic_psf, &mut cand_sersic_psf);
                    std::mem::swap(&mut cur_disk_psf, &mut cand_disk_psf);
                    std::mem::swap(&mut cur_model, &mut cand_model);
                    cur_chi2 = cand_chi2;
                    lambda = (lambda * 0.35).max(1e-7);
                    accepted = true;
                    if rel_improv < 1e-6 {
                        converged = true;
                    }
                    break;
                }
            }
            lambda = (lambda * 5.0).min(1e7);
        }

        if converged {
            break;
        }
        if !accepted && lambda >= 1e6 {
            // Optimizer stalled without reducing chi-square; leave `converged = false`.
            break;
        }
    }

    // Compute formal 1-sigma uncertainties from (J^T W J)^-1 scaled by max(1, reduced_chi2)
    let dof = npix.saturating_sub(npar).max(1);
    let reduced_chi2 = cur_chi2 / (dof as f64);
    let scale_var = reduced_chi2.max(1.0);
    let mut diag_reg = last_jtj;
    for (j, row) in diag_reg.iter_mut().enumerate().take(npar) {
        row[j] += 1e-9;
    }
    let errs: [f64; 8] = if let Some(cov) = invert_small_matrix_fixed(&diag_reg, npar) {
        let mut out = [0.0; 8];
        for (j, slot) in out.iter_mut().enumerate() {
            *slot = (cov[j][j].abs() * scale_var).sqrt();
        }
        out
    } else {
        [0.05, 0.05, 0.05, 0.1, 0.1, 0.02, 1.0, sigma_sky]
    };

    let uncertainties = SersicUncertainties {
        x0: errs[0],
        y0: errs[1],
        m_tot: errs[2],
        r_e: errs[3],
        n: errs[4],
        q: errs[5],
        pa_deg: errs[6],
        sky_level: errs[7],
    };

    let mut sum_sq_res = 0.0;
    let mut max_abs_res = 0.0_f64;
    for i in 0..npix {
        let r = data[i] - cur_model[i];
        sum_sq_res += r * r;
        max_abs_res = max_abs_res.max(r.abs());
    }
    let rms_residual = (sum_sq_res / (npix as f64)).sqrt();
    let peak_residual_frac = max_abs_res / peak.max(1e-9);

    let f_bulge = mag_to_flux(cur_spec.sersic.m_tot, cur_spec.mag_zeropoint);
    let f_disk = cur_spec
        .exp_disk
        .as_ref()
        .map(|d| mag_to_flux(d.m_tot, cur_spec.mag_zeropoint))
        .unwrap_or(0.0);
    let bulge_to_total = (f_bulge / (f_bulge + f_disk).max(1e-12)).clamp(0.0, 1.0);

    let stats = GalfitFitStats {
        converged,
        iterations: iters,
        chi2: cur_chi2,
        dof,
        reduced_chi2,
        rms_residual,
        peak_residual_frac,
        bulge_to_total,
    };

    (cur_spec, uncertainties, stats, cur_model)
}

/// Bilinear interpolation of a 2D image at floating-point pixel coordinates `(x, y)`.
#[inline]
fn sample_bilinear(image: &[f64], width: usize, height: usize, x: f64, y: f64) -> Option<f64> {
    if x < 0.0 || y < 0.0 || x > (width as f64 - 1.0) || y > (height as f64 - 1.0) {
        return None;
    }
    let x0 = x.floor() as usize;
    let y0 = y.floor() as usize;
    let x1 = (x0 + 1).min(width - 1);
    let y1 = (y0 + 1).min(height - 1);
    let fx = x - x0 as f64;
    let fy = y - y0 as f64;
    let v00 = image[y0 * width + x0];
    let v10 = image[y0 * width + x1];
    let v01 = image[y1 * width + x0];
    let v11 = image[y1 * width + x1];
    let top = v00 * (1.0 - fx) + v10 * fx;
    let bot = v01 * (1.0 - fx) + v11 * fx;
    Some(top * (1.0 - fy) + bot * fy)
}

/// Classify galaxy morphology using the Lotz+04/08 Gini–M20 boundaries (matching the UI
/// Gini–M20 diagram: merger boundary `G > -0.14 * M20 + 0.33` or `A > 0.35`, and Early-Type
/// E/S0 boundary `G >= 0.14 * M20 + 0.80` for `M20 <= -1.67`, or `C >= 3.5`).
pub fn classify_lotz08_morphology(
    concentration_c: f64,
    gini: f64,
    m20: f64,
    is_merger: bool,
) -> String {
    if is_merger {
        "Merger / Disturbed".to_string()
    } else if concentration_c >= 3.5 || (m20 <= -1.67 && gini >= 0.14 * m20 + 0.80) {
        "Early-Type (E/S0)".to_string()
    } else {
        "Late-Type (Disk / Spiral)".to_string()
    }
}

/// Compute exact non-parametric `statmorph` diagnostics on a 2D image cutout
/// (sky-subtracted internally using border median or caller-supplied `sky_level`).
pub fn compute_statmorph_diagnostics(
    image: &[f64],
    width: usize,
    height: usize,
    sky_level_opt: Option<f64>,
) -> StatmorphDiagnostics {
    let sky = sky_level_opt.unwrap_or_else(|| estimate_border_sky(image, width, height));
    let sub: Vec<f64> = image.iter().map(|&v| v - sky).collect();

    // 1. Flux-weighted centroid and second moments (on positive flux)
    let mut sum_f = 0.0;
    let mut sum_x = 0.0;
    let mut sum_y = 0.0;
    for y in 0..height {
        for x in 0..width {
            let f = sub[y * width + x].max(0.0);
            sum_f += f;
            sum_x += f * x as f64;
            sum_y += f * y as f64;
        }
    }
    let (cx, cy) = if sum_f > 1e-12 {
        (sum_x / sum_f, sum_y / sum_f)
    } else {
        ((width as f64 - 1.0) * 0.5, (height as f64 - 1.0) * 0.5)
    };

    let mut mxx = 0.0;
    let mut myy = 0.0;
    let mut mxy = 0.0;
    for y in 0..height {
        let dy = y as f64 - cy;
        for x in 0..width {
            let dx = x as f64 - cx;
            let f = sub[y * width + x].max(0.0);
            mxx += f * dx * dx;
            myy += f * dy * dy;
            mxy += f * dx * dy;
        }
    }
    let (ellipticity_mom, pa_mom_deg) = if sum_f > 1e-12 {
        mxx /= sum_f;
        myy /= sum_f;
        mxy /= sum_f;
        let tr = mxx + myy;
        let diff = mxx - myy;
        let disc = (diff * diff + 4.0 * mxy * mxy).sqrt();
        let lam1 = (0.5 * (tr + disc)).max(1e-9);
        let lam2 = (0.5 * (tr - disc)).max(0.0);
        let q = (lam2 / lam1).sqrt().clamp(0.0, 1.0);
        let theta_x = 0.5 * (2.0 * mxy).atan2(mxx - myy);
        // GALFIT convention: u_maj = (-sin PA, cos PA) => PA = theta_x - pi/2
        let pa = wrap_pa_deg((theta_x - PI * 0.5).to_degrees());
        (1.0 - q, pa)
    } else {
        (0.0, 0.0)
    };

    // 2. Circular Petrosian radius r_P where eta(r) = I_annulus(0.8r..1.25r) / I_mean(<r) = 0.2
    // Sort all pixels once by squared radius r^2 and build prefix sums for O(N^2 log N) exact
    // Petrosian, concentration, and r_P surface-brightness queries with zero per-radius scans.
    let npix = width * height;
    let mut pix_r2_f: Vec<(f64, f64)> = Vec::with_capacity(npix);
    for y in 0..height {
        let dy = y as f64 - cy;
        let dy2 = dy * dy;
        let row = y * width;
        for x in 0..width {
            let dx = x as f64 - cx;
            pix_r2_f.push((dx * dx + dy2, sub[row + x]));
        }
    }
    pix_r2_f.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));

    let mut prefix_f = Vec::with_capacity(npix + 1);
    prefix_f.push(0.0_f64);
    let mut running_f = 0.0_f64;
    for &(_, f) in &pix_r2_f {
        running_f += f;
        prefix_f.push(running_f);
    }

    let max_r = (width.min(height) as f64) * 0.48;
    let mut r_petrosian = (max_r * 0.45).max(3.0);
    let mut prev_r = 1.5;
    let mut prev_eta = 1.0;
    let mut found_rp = false;

    let mut rc = 1.5_f64;
    while rc <= max_r {
        let rc2 = rc * rc;
        let r_lo2 = (0.8 * rc) * (0.8 * rc);
        let r_hi2 = (1.25 * rc) * (1.25 * rc);
        let inc_cnt = pix_r2_f.partition_point(|&(r2, _)| r2 <= rc2);
        let inc_sum = prefix_f[inc_cnt];
        let ann_lo = pix_r2_f.partition_point(|&(r2, _)| r2 < r_lo2);
        let ann_hi = pix_r2_f.partition_point(|&(r2, _)| r2 <= r_hi2);
        let ann_cnt = ann_hi.saturating_sub(ann_lo);
        let ann_sum = prefix_f[ann_hi] - prefix_f[ann_lo];

        if inc_cnt > 0 && ann_cnt > 0 && inc_sum > 1e-12 {
            let mean_inc = inc_sum / (inc_cnt as f64);
            let mean_ann = ann_sum / (ann_cnt as f64);
            let eta = mean_ann / mean_inc;
            if eta <= 0.2 && prev_eta > 0.2 {
                let frac = (prev_eta - 0.2) / (prev_eta - eta).max(1e-12);
                r_petrosian = prev_r + frac * (rc - prev_r);
                found_rp = true;
                break;
            }
            prev_r = rc;
            prev_eta = eta;
        }
        rc += 0.5;
    }
    if !found_rp {
        r_petrosian = (max_r * 0.55).max(3.0);
    }
    let r_ap = (1.5 * r_petrosian).min(max_r);
    let r_ap2 = r_ap * r_ap;

    // 3. Exact circular Concentration C = 5 * log10(r80 / r20) and half-light radius r50
    // Reuse already r^2-sorted `pix_r2_f` within `r_ap` in a single pass for r20, r50, r80.
    let ap_end = pix_r2_f.partition_point(|&(r2, _)| r2 <= r_ap2);
    let ap_slice = &pix_r2_f[..ap_end];
    let total_ap_flux: f64 = ap_slice.iter().map(|&(_, f)| f.max(0.0)).sum();

    let t20 = 0.20 * total_ap_flux;
    let t50 = 0.50 * total_ap_flux;
    let t80 = 0.80 * total_ap_flux;
    let default_r = r_ap.max(0.25);
    let mut r20_px = default_r;
    let mut r_half_px = default_r;
    let mut r80_raw = default_r;
    let mut found_20 = false;
    let mut found_50 = false;
    let mut cum = 0.0_f64;
    let mut prev_r2 = 0.0_f64;
    let mut prev_cum = 0.0_f64;
    for &(r2, f_raw) in ap_slice {
        let f = f_raw.max(0.0);
        cum += f;
        if !found_20 && cum >= t20 {
            let prev_dist = prev_r2.sqrt();
            let dist = r2.sqrt();
            let t = (t20 - prev_cum) / (cum - prev_cum).max(1e-12);
            r20_px = (prev_dist + t * (dist - prev_dist)).max(0.25);
            found_20 = true;
        }
        if !found_50 && cum >= t50 {
            let prev_dist = prev_r2.sqrt();
            let dist = r2.sqrt();
            let t = (t50 - prev_cum) / (cum - prev_cum).max(1e-12);
            r_half_px = (prev_dist + t * (dist - prev_dist)).max(0.25);
            found_50 = true;
        }
        if cum >= t80 {
            let prev_dist = prev_r2.sqrt();
            let dist = r2.sqrt();
            let t = (t80 - prev_cum) / (cum - prev_cum).max(1e-12);
            r80_raw = (prev_dist + t * (dist - prev_dist)).max(0.25);
            break;
        }
        prev_r2 = r2;
        prev_cum = cum;
    }
    let r80_px = r80_raw.max(r20_px * 1.01);
    let concentration_c = 5.0 * (r80_px / r20_px).log10();

    // 4. Asymmetry A = min_{x_a, y_a} sum |I - I_180| / sum |I| within 1.5 r_P, minus sky A_bkg
    // (Conselice+00/03; Rodriguez-Gomez+19 Eq. 10).
    // Bound loops tightly to the circular chord on each row [ax - dx_max .. ax + dx_max].
    let eval_asym_parts = |ax: f64, ay: f64| -> (f64, f64, usize) {
        if width == 0 || height == 0 {
            return (0.0, 0.0, 0);
        }
        let mut num = 0.0;
        let mut den = 0.0;
        let mut cnt = 0usize;
        let w_max_f = (width - 1) as f64;
        let y_lo = (ay - r_ap).floor().clamp(0.0, (height - 1) as f64) as usize;
        let y_hi = (ay + r_ap).ceil().clamp(0.0, (height - 1) as f64) as usize;
        for y in y_lo..=y_hi {
            let dy = y as f64 - ay;
            let dy2 = dy * dy;
            if dy2 > r_ap2 {
                continue;
            }
            let dx_max = (r_ap2 - dy2).sqrt();
            let row_x_lo = (ax - dx_max).floor().clamp(0.0, w_max_f) as usize;
            let row_x_hi = (ax + dx_max).ceil().clamp(0.0, w_max_f) as usize;
            let ry = 2.0 * ay - y as f64;
            let row = y * width;
            for x in row_x_lo..=row_x_hi {
                let dx = x as f64 - ax;
                if dx * dx + dy2 <= r_ap2 {
                    let f = sub[row + x];
                    let rx = 2.0 * ax - x as f64;
                    if let Some(f180) = sample_bilinear(&sub, width, height, rx, ry) {
                        num += (f - f180).abs();
                        den += f.abs();
                        cnt += 1;
                    }
                }
            }
        }
        (num, den, cnt)
    };

    let eval_asym = |ax: f64, ay: f64| -> f64 {
        let (num, den, _) = eval_asym_parts(ax, ay);
        if den > 1e-12 {
            num / den
        } else {
            0.0
        }
    };

    // Estimate per-pixel sky-patch asymmetry A_bkg from pixels outside 1.5 r_P (or outer 2-px border)
    let a_bkg_per_pix = if width >= 4 && height >= 4 {
        let mut bkg_sum = 0.0;
        let mut bkg_cnt = 0usize;
        for y in 0..height {
            let dy = y as f64 - cy;
            let dy2 = dy * dy;
            let ry = height - 1 - y;
            let rdy = ry as f64 - cy;
            let rdy2 = rdy * rdy;
            let row = y * width;
            let rrow = ry * width;
            for x in 0..width {
                let dx = x as f64 - cx;
                if dx * dx + dy2 > r_ap2 {
                    let rx = width - 1 - x;
                    let rdx = rx as f64 - cx;
                    if rdx * rdx + rdy2 > r_ap2 {
                        bkg_sum += (sub[row + x] - sub[rrow + rx]).abs();
                        bkg_cnt += 1;
                    }
                }
            }
        }
        if bkg_cnt < 16 {
            bkg_sum = 0.0;
            bkg_cnt = 0;
            for y in 0..height {
                let ry = height - 1 - y;
                let row = y * width;
                let rrow = ry * width;
                for x in 0..width {
                    if x < 2 || x + 2 >= width || y < 2 || y + 2 >= height {
                        let rx = width - 1 - x;
                        bkg_sum += (sub[row + x] - sub[rrow + rx]).abs();
                        bkg_cnt += 1;
                    }
                }
            }
        }
        if bkg_cnt > 0 {
            bkg_sum / (bkg_cnt as f64)
        } else {
            0.0
        }
    } else {
        0.0
    };

    // Coarse-to-fine 2D search around (cx, cy) for minimum asymmetry center
    let mut best_ax = cx;
    let mut best_ay = cy;
    let mut best_a = eval_asym(cx, cy);
    for &step in &[0.5_f64, 0.15, 0.04] {
        let mut improved = true;
        let mut guard = 0;
        while improved && guard < 8 {
            improved = false;
            guard += 1;
            let cur_x = best_ax;
            let cur_y = best_ay;
            for &dy in &[-step, 0.0, step] {
                for &dx in &[-step, 0.0, step] {
                    if dx == 0.0 && dy == 0.0 {
                        continue;
                    }
                    let cand_a = eval_asym(cur_x + dx, cur_y + dy);
                    if cand_a + 1e-9 < best_a {
                        best_a = cand_a;
                        best_ax = cur_x + dx;
                        best_ay = cur_y + dy;
                        improved = true;
                    }
                }
            }
        }
    }
    let (asym_num, asym_den, asym_cnt) = eval_asym_parts(best_ax, best_ay);
    let asym_corr = if asym_den > 1e-12 {
        ((asym_num - a_bkg_per_pix * (asym_cnt as f64)) / asym_den).max(0.0)
    } else {
        0.0
    };
    let asymmetry_a = if asym_corr < 1e-10 { 0.0 } else { asym_corr };

    // 5. Smoothness / Clumpiness S = (sum max(I - I_smooth, 0) - S_bkg) / sum |I| in annulus [0.25 r_P, 1.5 r_P]
    // (Conselice+03; Rodriguez-Gomez+19 Eq. 11).
    // Use an O(W*H) edge-clamped 2D summed-area table instead of O(W*H*B^2) nested boxcar loops.
    let box_half = ((0.25 * r_petrosian) * 0.5).round().clamp(1.0, 8.0) as usize;
    let mut smooth_num = 0.0;
    let mut smooth_den = 0.0;
    let mut smooth_cnt = 0usize;
    let mut s_bkg_per_pix = 0.0;
    if width > 0 && height > 0 {
        let pw = width + 2 * box_half;
        let ph = height + 2 * box_half;
        let sat_w = pw + 1;
        let mut sat = vec![0.0_f64; (ph + 1) * sat_w];
        let w_max = (width - 1) as isize;
        let h_max = (height - 1) as isize;
        let bh_i = box_half as isize;
        for py in 0..ph {
            let sy = (py as isize - bh_i).clamp(0, h_max) as usize;
            let src_row = &sub[sy * width..(sy + 1) * width];
            let prev_sat = py * sat_w;
            let cur_sat = (py + 1) * sat_w;
            let mut row_acc = 0.0_f64;
            for px in 0..pw {
                let sx = (px as isize - bh_i).clamp(0, w_max) as usize;
                row_acc += src_row[sx];
                sat[cur_sat + px + 1] = sat[prev_sat + px + 1] + row_acc;
            }
        }

        let side = 2 * box_half + 1;
        let inv_cnt = 1.0 / ((side * side) as f64);
        let r_inner_s = 0.25 * r_petrosian;
        let r_inner_s2 = r_inner_s * r_inner_s;
        let y_lo = (cy - r_ap).floor().clamp(0.0, (height - 1) as f64) as usize;
        let y_hi = (cy + r_ap).ceil().clamp(0.0, (height - 1) as f64) as usize;
        let x_lo = (cx - r_ap).floor().clamp(0.0, (width - 1) as f64) as usize;
        let x_hi = (cx + r_ap).ceil().clamp(0.0, (width - 1) as f64) as usize;
        for y in y_lo..=y_hi {
            let dy = y as f64 - cy;
            let dy2 = dy * dy;
            if dy2 > r_ap2 {
                continue;
            }
            let y0 = y * sat_w;
            let y1 = (y + side) * sat_w;
            let row = y * width;
            for x in x_lo..=x_hi {
                let dx = x as f64 - cx;
                let dist2 = dx * dx + dy2;
                if dist2 >= r_inner_s2 && dist2 <= r_ap2 {
                    let x0 = x;
                    let x1 = x + side;
                    let acc = sat[y1 + x1] - sat[y0 + x1] - sat[y1 + x0] + sat[y0 + x0];
                    let smoothed = acc * inv_cnt;
                    let f = sub[row + x];
                    smooth_num += (f - smoothed).max(0.0);
                    smooth_den += f.abs();
                    smooth_cnt += 1;
                }
            }
        }

        // Estimate per-pixel sky smoothness S_bkg outside 1.5 r_P (or outer 2-px border)
        let mut s_bkg_sum = 0.0;
        let mut s_bkg_cnt = 0usize;
        for y in 0..height {
            let dy = y as f64 - cy;
            let dy2 = dy * dy;
            let y0 = y * sat_w;
            let y1 = (y + side) * sat_w;
            let row = y * width;
            for x in 0..width {
                let dx = x as f64 - cx;
                if dx * dx + dy2 > r_ap2 {
                    let x0 = x;
                    let x1 = x + side;
                    let acc = sat[y1 + x1] - sat[y0 + x1] - sat[y1 + x0] + sat[y0 + x0];
                    let smoothed = acc * inv_cnt;
                    let f = sub[row + x];
                    s_bkg_sum += (f - smoothed).max(0.0);
                    s_bkg_cnt += 1;
                }
            }
        }
        if s_bkg_cnt < 16 && width >= 4 && height >= 4 {
            s_bkg_sum = 0.0;
            s_bkg_cnt = 0;
            for y in 0..height {
                let y0 = y * sat_w;
                let y1 = (y + side) * sat_w;
                let row = y * width;
                for x in 0..width {
                    if x < 2 || x + 2 >= width || y < 2 || y + 2 >= height {
                        let x0 = x;
                        let x1 = x + side;
                        let acc = sat[y1 + x1] - sat[y0 + x1] - sat[y1 + x0] + sat[y0 + x0];
                        let smoothed = acc * inv_cnt;
                        let f = sub[row + x];
                        s_bkg_sum += (f - smoothed).max(0.0);
                        s_bkg_cnt += 1;
                    }
                }
            }
        }
        if s_bkg_cnt > 0 {
            s_bkg_per_pix = s_bkg_sum / (s_bkg_cnt as f64);
        }
    }
    let smoothness_s = if smooth_den > 1e-12 {
        ((smooth_num - s_bkg_per_pix * (smooth_cnt as f64)) / smooth_den).clamp(0.0, 2.0)
    } else {
        0.0
    };

    // 6. Gini segmentation map (Lotz+04/08: smooth with sigma = r_P / 5 to define the Petrosian
    // surface brightness contour mu(r_P), then evaluate Gini and M_20 on the unsmoothed fluxes).
    let seg_sigma = (r_petrosian / 5.0).max(0.5);
    let seg_fwhm = seg_sigma * 2.0 * (2.0_f64 * 2.0_f64.ln()).sqrt();
    let seg_kernel = build_gaussian_psf_1d(seg_fwhm);
    let mut seg_tmp = vec![0.0_f64; npix];
    let mut smoothed_sub = vec![0.0_f64; npix];
    if width > 0 && height > 0 {
        convolve_gaussian_psf_into(&sub, width, height, &seg_kernel, &mut seg_tmp, &mut smoothed_sub);
    }

    let r_lo_rp2 = (0.85 * r_petrosian).powi(2);
    let r_hi_rp2 = (1.15 * r_petrosian).powi(2);
    let mut ann_rp_sum = 0.0;
    let mut ann_rp_cnt = 0usize;
    if width > 0 && height > 0 {
        let y_lo = (cy - 1.15 * r_petrosian).floor().clamp(0.0, (height - 1) as f64) as usize;
        let y_hi = (cy + 1.15 * r_petrosian).ceil().clamp(0.0, (height - 1) as f64) as usize;
        let x_lo = (cx - 1.15 * r_petrosian).floor().clamp(0.0, (width - 1) as f64) as usize;
        let x_hi = (cx + 1.15 * r_petrosian).ceil().clamp(0.0, (width - 1) as f64) as usize;
        for y in y_lo..=y_hi {
            let dy = y as f64 - cy;
            let dy2 = dy * dy;
            let row = y * width;
            for x in x_lo..=x_hi {
                let dx = x as f64 - cx;
                let r2 = dx * dx + dy2;
                if r2 >= r_lo_rp2 && r2 <= r_hi_rp2 {
                    ann_rp_sum += smoothed_sub[row + x];
                    ann_rp_cnt += 1;
                }
            }
        }
    }
    let mu_rp = if ann_rp_cnt > 0 {
        (ann_rp_sum / (ann_rp_cnt as f64)).max(0.0)
    } else {
        0.0
    };

    let mut seg_pixels: Vec<(f64, f64, f64)> = Vec::new(); // (flux, x, y)
    if width > 0 && height > 0 {
        let y_lo = (cy - r_ap).floor().clamp(0.0, (height - 1) as f64) as usize;
        let y_hi = (cy + r_ap).ceil().clamp(0.0, (height - 1) as f64) as usize;
        let x_lo = (cx - r_ap).floor().clamp(0.0, (width - 1) as f64) as usize;
        let x_hi = (cx + r_ap).ceil().clamp(0.0, (width - 1) as f64) as usize;
        for y in y_lo..=y_hi {
            let dy = y as f64 - cy;
            let dy2 = dy * dy;
            if dy2 > r_ap2 {
                continue;
            }
            let row = y * width;
            for x in x_lo..=x_hi {
                let dx = x as f64 - cx;
                let f = sub[row + x];
                if dx * dx + dy2 <= r_ap2 && smoothed_sub[row + x] >= mu_rp && f > 0.0 {
                    seg_pixels.push((f, x as f64, y as f64));
                }
            }
        }
        if seg_pixels.len() < 4 {
            seg_pixels.clear();
            for y in y_lo..=y_hi {
                let dy = y as f64 - cy;
                let dy2 = dy * dy;
                if dy2 > r_ap2 {
                    continue;
                }
                let row = y * width;
                for x in x_lo..=x_hi {
                    let dx = x as f64 - cx;
                    let f = sub[row + x];
                    if dx * dx + dy2 <= r_ap2 && f > 0.0 {
                        seg_pixels.push((f, x as f64, y as f64));
                    }
                }
            }
        }
    }

    // Sort `seg_pixels` descending by flux once in-place and reuse for both Gini (rev) and M_20
    // (all segmented pixels satisfy f > 0.0).
    let (gini, m20) = if seg_pixels.len() >= 2 {
        seg_pixels.sort_by(|a, b| b.0.total_cmp(&a.0));
        let n = seg_pixels.len() as f64;

        let mut seg_f_tot = 0.0;
        let mut seg_xc = 0.0;
        let mut seg_yc = 0.0;
        for &(f, x, y) in &seg_pixels {
            seg_f_tot += f;
            seg_xc += f * x;
            seg_yc += f * y;
        }

        // Lotz+04 Eq. 1: Gini coefficient (iterating ascending via `.rev()`)
        let mean = seg_f_tot / n;
        let gini = if mean > 1e-15 {
            let mut sum_g = 0.0;
            for (idx, &(f, _, _)) in seg_pixels.iter().rev().enumerate() {
                let i1 = (idx + 1) as f64;
                sum_g += (2.0 * i1 - n - 1.0) * f;
            }
            (sum_g / (mean * n * (n - 1.0))).clamp(0.0, 1.0)
        } else {
            0.0
        };

        // Lotz+04 Eq. 2–3: M_20 (second-order moment of brightest 20% of pixels)
        let inv_seg_f = 1.0 / seg_f_tot.max(1e-12);
        seg_xc *= inv_seg_f;
        seg_yc *= inv_seg_f;

        let mut m_tot = 0.0;
        let target_20 = 0.20 * seg_f_tot;
        let mut cum_f = 0.0;
        let mut m_20_sum = 0.0;
        let mut m20_done = false;
        for &(f, x, y) in &seg_pixels {
            let dx = x - seg_xc;
            let dy = y - seg_yc;
            let r2 = dx * dx + dy * dy;
            m_tot += f * r2;
            if !m20_done {
                if cum_f + f >= target_20 {
                    let rem = (target_20 - cum_f).max(0.0);
                    m_20_sum += rem * r2;
                    m20_done = true;
                } else {
                    cum_f += f;
                    m_20_sum += f * r2;
                }
            }
        }
        let m20 = if m_tot > 1e-12 && m_20_sum > 1e-15 {
            (m_20_sum / m_tot).log10()
        } else {
            -2.0
        };
        (gini, m20)
    } else {
        (0.0, -2.0)
    };

    let s_g_m20 = gini + 0.14 * m20 - 0.33;
    let is_merger = s_g_m20 > 0.0 || asymmetry_a > 0.35;
    let morph_class = classify_lotz08_morphology(concentration_c, gini, m20, is_merger);

    StatmorphDiagnostics {
        centroid_x: cx,
        centroid_y: cy,
        r_petrosian_px: r_petrosian,
        r_half_px,
        r20_px,
        r80_px,
        concentration_c,
        asymmetry_a,
        smoothness_s,
        gini,
        m20,
        s_g_m20,
        is_merger,
        morph_class,
        ellipticity_mom,
        pa_mom_deg,
    }
}

/// Compute 1D azimuthally averaged radial profile comparing Data, Model, and Residual.
#[allow(clippy::too_many_arguments)]
pub fn compute_radial_profile(
    data: &[f64],
    model: &[f64],
    width: usize,
    height: usize,
    x0: f64,
    y0: f64,
    sky: f64,
    n_bins: usize,
) -> Vec<RadialProfilePoint> {
    let max_r = (width.min(height) as f64) * 0.48;
    let max_r2 = max_r * max_r;
    let bins = n_bins.clamp(8, 64);
    let dr = max_r / (bins as f64);
    let inv_dr = 1.0 / dr;
    let mut sum_d = vec![0.0; bins];
    let mut sum_m = vec![0.0; bins];
    let mut counts = vec![0usize; bins];

    for y in 0..height {
        let dy = y as f64 - y0;
        let dy2 = dy * dy;
        if dy2 >= max_r2 {
            continue;
        }
        let row = y * width;
        for x in 0..width {
            let dx = x as f64 - x0;
            let r2 = dx * dx + dy2;
            if r2 >= max_r2 {
                continue;
            }
            let b = (r2.sqrt() * inv_dr) as usize;
            if b < bins {
                let idx = row + x;
                sum_d[b] += data[idx] - sky;
                sum_m[b] += model[idx] - sky;
                counts[b] += 1;
            }
        }
    }

    let mut out = Vec::with_capacity(bins);
    for b in 0..bins {
        if counts[b] > 0 {
            let inv_c = 1.0 / (counts[b] as f64);
            let df = sum_d[b] * inv_c;
            let mf = sum_m[b] * inv_c;
            out.push(RadialProfilePoint {
                r_px: (b as f64 + 0.5) * dr,
                data_flux: df,
                model_flux: mf,
                residual_flux: df - mf,
            });
        }
    }
    out
}

/// Generate a canonical GALFIT 3.0 `galfit.feedme` parameter deck (Peng et al. 2010).
pub fn generate_galfit_feedme(
    object_name: &str,
    spec: &GalfitModelSpec,
    width: usize,
    height: usize,
    plate_scale_arcsec: f64,
) -> String {
    let safe_name = object_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>();
    let safe_name = if safe_name.is_empty() {
        "galaxy".to_string()
    } else {
        safe_name
    };
    let psf_box = ((spec.psf_fwhm_px * 7.0).ceil() as usize).clamp(15, 65) | 1;

    let mut out = format!(
        "#==============================================================================\n\
         # GALFIT 3.0 Parameter File (generated by HaloSight GALFIT/statmorph Studio)\n\
         # Reference: Peng et al. (2002, AJ, 124, 266; 2010, AJ, 139, 2097)\n\
         #==============================================================================\n\n\
         A) {safe_name}_cutout.fits     # Input data image (FITS file)\n\
         B) {safe_name}_galfit_out.fits # Output data image block\n\
         C) none                        # Sigma image name (made from data if blank or \"none\")\n\
         D) {safe_name}_psf.fits        # Input PSF image and (optional) diffusion kernel\n\
         E) 1                           # PSF fine sampling factor relative to data\n\
         F) none                        # Bad pixel mask (FITS image or ASCII coord list)\n\
         G) none                        # File with parameter constraints (ASCII file)\n\
         H) 1    {width:<4} 1    {height:<4}     # Image region to fit (xmin xmax ymin ymax)\n\
         I) {psf_box:<4} {psf_box:<4}                 # Size of the convolution box (x y)\n\
         J) {zp:.4}                     # Magnitude photometric zeropoint\n\
         K) {ps:.4}  {ps:.4}            # Plate scale (dx dy)   [arcsec per pixel]\n\
         O) regular                     # Display type (regular, curses, both)\n\
         P) 0                           # Options: 0=normal run; 1,2=make model/imgblock & quit\n\n\
         # Component number: 1\n\
         0) sersic                      # Object type\n\
         1) {x0:.3}  {y0:.3}  1 1       # position x, y        [pixel]\n\
         3) {mtot:.4}      1            # total magnitude\n\
         4) {re:.4}      1              # R_e (effective radius) [pix]\n\
         5) {n:.4}      1               # Sersic exponent (deVauc=4, expdisk=1)\n\
         9) {q:.4}      1               # axis ratio (b/a)\n\
         10) {pa:.3}     1              # position angle (PA)  [Degrees: Up=0, Left=90]\n\
         Z) 0                           # Skip this model in output image?  (yes=1, no=0)\n",
        zp = spec.mag_zeropoint,
        ps = plate_scale_arcsec,
        x0 = spec.sersic.x0 + 1.0, // GALFIT uses 1-indexed FITS coordinates
        y0 = spec.sersic.y0 + 1.0,
        mtot = spec.sersic.m_tot,
        re = spec.sersic.r_e,
        n = spec.sersic.n,
        q = spec.sersic.q,
        pa = spec.sersic.pa_deg,
    );

    let mut comp_idx = 2;
    if let Some(ref disk) = spec.exp_disk {
        out.push_str(&format!(
            "\n# Component number: {comp_idx}\n\
             0) expdisk                     # Object type\n\
             1) {x0:.3}  {y0:.3}  1 1       # position x, y        [pixel]\n\
             3) {mtot:.4}      1            # total magnitude\n\
             4) {rs:.4}      1              # R_s (disk scale length) [pix]\n\
             9) {q:.4}      1               # axis ratio (b/a)\n\
             10) {pa:.3}     1              # position angle (PA)  [Degrees: Up=0, Left=90]\n\
             Z) 0                           # Skip this model in output image?  (yes=1, no=0)\n",
            x0 = disk.x0 + 1.0,
            y0 = disk.y0 + 1.0,
            mtot = disk.m_tot,
            rs = disk.r_s,
            q = disk.q,
            pa = disk.pa_deg,
        ));
        comp_idx += 1;
    }

    out.push_str(&format!(
        "\n# Component number: {comp_idx}\n\
         0) sky                         # Object type\n\
         1) {sky:.5}      1             # sky background       [ADU counts]\n\
         2) 0.0000      0               # dsky/dx (sky gradient in x)\n\
         3) 0.0000      0               # dsky/dy (sky gradient in y)\n\
         Z) 0                           # Skip this model in output image?  (yes=1, no=0)\n",
        sky = spec.sky_level,
    ));

    out
}

/// Generate a reproducible `run_statmorph.py` Python script using `astropy`, `photutils`, and
/// `statmorph` (Rodriguez-Gomez et al. 2019).
pub fn generate_run_statmorph_py(
    object_name: &str,
    spec: &GalfitModelSpec,
    diag: &StatmorphDiagnostics,
) -> String {
    let safe_name = object_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect::<String>();
    let safe_name = if safe_name.is_empty() {
        "galaxy".to_string()
    } else {
        safe_name
    };
    let psf_sigma = (spec.psf_fwhm_px / (2.0 * (2.0_f64 * 2.0_f64.ln()).sqrt())).max(0.1);

    format!(
        "#!/usr/bin/env python3\n\
         \"\"\"Reproducible statmorph 2D morphology pipeline for {safe_name}.\n\
         Generated by HaloSight GALFIT / statmorph Studio.\n\
         References: Rodriguez-Gomez et al. (2019, MNRAS, 483, 4140); Lotz et al. (2004, AJ, 128, 163).\n\
         \"\"\"\n\n\
         import numpy as np\n\
         from astropy.convolution import Gaussian2DKernel\n\
         from astropy.io import fits\n\
         from astropy.stats import sigma_clipped_stats\n\
         import photutils.segmentation as seg\n\
         import statmorph\n\n\
         IMAGE_FITS = \"{safe_name}_cutout.fits\"\n\
         PSF_SIGMA_PX = {psf_sigma:.4}\n\
         GAIN = 100.0\n\n\n\
         def main() -> None:\n\
         \x20   image = fits.getdata(IMAGE_FITS).astype(np.float64)\n\
         \x20   _, median, std = sigma_clipped_stats(image, sigma=3.0)\n\
         \x20   data = image - median\n\n\
         \x20   threshold = 1.5 * std\n\
         \x20   segm = seg.detect_sources(data, threshold, npixels=5)\n\
         \x20   if segm is None:\n\
         \x20       raise RuntimeError(\"No source detected above 1.5-sigma threshold.\")\n\n\
         \x20   psf_size = int(max(9, np.ceil(PSF_SIGMA_PX * 7.0))) | 1\n\
         \x20   psf = Gaussian2DKernel(PSF_SIGMA_PX, x_size=psf_size, y_size=psf_size).array\n\
         \x20   psf /= psf.sum()\n\n\
         \x20   source_morphs = statmorph.source_morphology(data, segm, gain=GAIN, psf=psf)\n\
         \x20   m = source_morphs[0]\n\n\
         \x20   print(f\"Object: {safe_name}\")\n\
         \x20   print(f\"C = {{m.concentration:.3f}}  (HaloSight: {c:.3})\")\n\
         \x20   print(f\"A = {{m.asymmetry:.4f}}  (HaloSight: {a:.4})\")\n\
         \x20   print(f\"S = {{m.smoothness:.4f}}  (HaloSight: {s:.4})\")\n\
         \x20   print(f\"G = {{m.gini:.4f}}  (HaloSight: {g:.4})\")\n\
         \x20   print(f\"M20 = {{m.m20:.4f}}  (HaloSight: {m20:.4})\")\n\
         \x20   print(f\"Sersic n = {{m.sersic_n:.3f}}  (HaloSight: {n:.3})\")\n\
         \x20   print(f\"Sersic R_e = {{m.sersic_rhalf:.3f}} px  (HaloSight: {re:.3} px)\")\n\n\n\
         if __name__ == \"__main__\":\n\
         \x20   main()\n",
        c = diag.concentration_c,
        a = diag.asymmetry_a,
        s = diag.smoothness_s,
        g = diag.gini,
        m20 = diag.m20,
        n = spec.sersic.n,
        re = spec.sersic.r_e,
    )
}

/// Canonical ADS BibTeX references for GALFIT (Peng+02/10), `statmorph` (Rodriguez-Gomez+19),
/// and Gini–$M_{20}$ (Lotz+04).
pub fn galfit_statmorph_bibtex() -> String {
    r#"@ARTICLE{Peng2010AJ....139.2097P,
  author = {{Peng}, Chien Y. and {Ho}, Luis C. and {Impey}, Chris D. and {Rix}, Hans-Walter},
  title = "{Detailed Decomposition of Galaxy Images. II. Beyond Axisymmetric Models}",
  journal = {\aj},
  year = 2010,
  month = jun,
  volume = {139},
  number = {6},
  pages = {2097-2129},
  doi = {10.1088/0004-6256/139/6/2097}
}

@ARTICLE{Peng2002AJ....124..266P,
  author = {{Peng}, Chien Y. and {Ho}, Luis C. and {Impey}, Chris D. and {Rix}, Hans-Walter},
  title = "{Detailed Structural Decomposition of Galaxy Images}",
  journal = {\aj},
  year = 2002,
  month = jul,
  volume = {124},
  number = {1},
  pages = {266-293},
  doi = {10.1086/340952}
}

@ARTICLE{RodriguezGomez2019MNRAS.483.4140R,
  author = {{Rodriguez-Gomez}, Vicente and {Snyder}, Gregory F. and {Lotz}, Jennifer M. and {Nelson}, Dylan and {Pillepich}, Annalisa and {Springel}, Volker and {Genel}, Shy and {Weinberger}, Rainer and {Tacchella}, Sandro and {Pakmor}, R{\"u}diger and {Torrey}, Paul and {Marinacci}, Federico and {Vogelsberger}, Mark and {Hernquist}, Lars and {Thilker}, David A.},
  title = "{The optical morphologies of galaxies in the IllustrisTNG simulation: a comparison to Pan-STARRS observations}",
  journal = {\mnras},
  year = 2019,
  month = mar,
  volume = {483},
  number = {3},
  pages = {4140-4159},
  doi = {10.1093/mnras/sty3345}
}

@ARTICLE{Lotz2004AJ....128..163L,
  author = {{Lotz}, Jennifer M. and {Primack}, Joel and {Madau}, Piero},
  title = "{A New Nonparametric Approach to Galaxy Morphological Classification}",
  journal = {\aj},
  year = 2004,
  month = jul,
  volume = {128},
  number = {1},
  pages = {163-182},
  doi = {10.1086/421849}
}"#
    .to_string()
}

/// Optional local external-engine bridge detection status (Dual-Engine pattern).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExternalMorphologyBridgeStatus {
    pub engine_mode: String,
    pub native_engine: String,
    pub galfit_available: bool,
    pub galfit_path: Option<String>,
    pub statmorph_available: bool,
    pub python_path: Option<String>,
    pub install_hint: String,
}

fn is_executable_file(path: &std::path::Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.is_file() && (meta.permissions().mode() & 0o111) != 0
    }
    #[cfg(not(unix))]
    {
        meta.is_file()
    }
}

fn has_executable_in_path(name: &str) -> bool {
    let Some(path_var) = std::env::var_os("PATH") else {
        return false;
    };
    for dir in std::env::split_paths(&path_var) {
        if is_executable_file(&dir.join(name)) {
            return true;
        }
    }
    false
}

fn path_free_exe_label(path: &std::path::Path) -> String {
    path.file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("python3")
        .to_string()
}

fn resolve_python_executable(python_override: Option<&str>) -> Option<(std::path::PathBuf, String)> {
    // 1. Explicit caller override (e.g. managed `sed` uv environment from cgs-server)
    if let Some(raw) = python_override.map(str::trim).filter(|s| !s.is_empty()) {
        let p = std::path::PathBuf::from(raw);
        if is_executable_file(&p) {
            return Some((p.clone(), path_free_exe_label(&p)));
        }
    }
    // 2. CGS_PYTHON override
    if let Ok(raw) = std::env::var("CGS_PYTHON") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let p = std::path::PathBuf::from(trimmed);
            if is_executable_file(&p) {
                return Some((p.clone(), path_free_exe_label(&p)));
            }
        }
    }
    // 3. Active virtual environment / conda prefix
    for env_var in ["VIRTUAL_ENV", "CONDA_PREFIX"] {
        if let Ok(root) = std::env::var(env_var) {
            let root = root.trim();
            if root.is_empty() {
                continue;
            }
            for rel in ["bin/python3", "bin/python", "Scripts/python.exe"] {
                let cand = std::path::Path::new(root).join(rel);
                if is_executable_file(&cand) {
                    return Some((cand.clone(), path_free_exe_label(&cand)));
                }
            }
        }
    }
    // 4. Bare python3 / python on PATH
    for name in ["python3", "python"] {
        if has_executable_in_path(name) {
            return Some((std::path::PathBuf::from(name), name.to_string()));
        }
    }
    None
}

/// Detect whether local `galfit` (`GALFIT_EXE` or `PATH`) or Python `statmorph` binaries are
/// installed using an optional explicit Python interpreter (e.g. managed `sed` uv env),
/// `CGS_PYTHON`, `VIRTUAL_ENV`, `CONDA_PREFIX`, or `PATH` (read-only, zero user-controlled
/// arguments, bounded timeout, path-free).
pub fn detect_external_galfit_bridge_with_python(
    python_override: Option<&str>,
) -> ExternalMorphologyBridgeStatus {
    const PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

    // Never leak raw host filesystem paths (e.g. /usr/bin/python3 or /home/<user>/...);
    // return only bare executable names matching the path-free discovery contract.
    let resolved_galfit =
        crate::subprocess_probe::probe_external_binary(Some("GALFIT_EXE"), &["galfit"]);
    let galfit_available = resolved_galfit.is_some();
    let galfit_path = resolved_galfit
        .as_deref()
        .map(|p| crate::subprocess_probe::path_free_binary_label(p, "galfit"));
    let resolved_py = resolve_python_executable(python_override);
    let python_path = resolved_py.as_ref().map(|(_, label)| label.clone());

    let statmorph_available = resolved_py
        .as_ref()
        .map(|(py_exec, _)| {
            let mut cmd = std::process::Command::new(py_exec);
            cmd.args([
                "-c",
                "import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('statmorph') else 1)",
            ]);
            crate::subprocess_probe::run_bounded_command_timeout(&mut cmd, PROBE_TIMEOUT, 0, 0)
                .map(|o| o.status.success())
                .unwrap_or(false)
        })
        .unwrap_or(false);

    let engine_mode = if galfit_available || statmorph_available {
        "dual_engine".to_string()
    } else {
        "native_rust".to_string()
    };

    ExternalMorphologyBridgeStatus {
        engine_mode,
        native_engine: "HaloSight Rust 2D Sersic LM + CAS/Gini-M20".to_string(),
        galfit_available,
        galfit_path,
        statmorph_available,
        python_path,
        install_hint: "pip install statmorph photutils astropy  |  galfit: https://users.obs.carnegiescience.edu/peng/work/galfit/galfit.html".to_string(),
    }
}

/// Detect whether local `galfit` or Python `statmorph` binaries are installed
/// (checks `CGS_PYTHON`, `VIRTUAL_ENV`, `CONDA_PREFIX`, and `PATH`; uncached so server-level
/// caching / managed-env refreshes are never shadowed by a stale private TTL).
pub fn detect_external_galfit_bridge() -> ExternalMorphologyBridgeStatus {
    detect_external_galfit_bridge_with_python(None)
}

fn validate_sersic_guess(c: &SersicComponent) -> Result<(), String> {
    if !(c.x0.is_finite()
        && c.y0.is_finite()
        && c.m_tot.is_finite()
        && c.r_e.is_finite()
        && c.n.is_finite()
        && c.q.is_finite()
        && c.pa_deg.is_finite())
    {
        return Err("initial_sersic contains non-finite (NaN/Inf) values.".to_string());
    }
    if c.r_e <= 0.0 || c.n <= 0.0 || c.q <= 0.0 || c.q > 1.0 {
        return Err("initial_sersic requires r_e > 0, n > 0, and 0 < q <= 1.".to_string());
    }
    Ok(())
}

fn validate_exp_disk_guess(c: &ExpDiskComponent) -> Result<(), String> {
    if !(c.x0.is_finite()
        && c.y0.is_finite()
        && c.m_tot.is_finite()
        && c.r_s.is_finite()
        && c.q.is_finite()
        && c.pa_deg.is_finite())
    {
        return Err("initial_exp_disk contains non-finite (NaN/Inf) values.".to_string());
    }
    if c.r_s <= 0.0 || c.q <= 0.0 || c.q > 1.0 {
        return Err("initial_exp_disk requires r_s > 0 and 0 < q <= 1.".to_string());
    }
    Ok(())
}

/// Top-level entry point for `POST /api/toolkits/galfit/run`.
pub fn run_galfit_toolkit(req: &GalfitToolkitRequest) -> Result<GalfitToolkitResponse, String> {
    let mag_zeropoint = req.mag_zeropoint.unwrap_or(DEFAULT_MAG_ZEROPOINT);
    if !mag_zeropoint.is_finite() || !(-50.0..=50.0).contains(&mag_zeropoint) {
        return Err("mag_zeropoint must be finite and within [-50, 50].".to_string());
    }
    let psf_raw = req.psf_fwhm_px.unwrap_or(2.2);
    if !psf_raw.is_finite() {
        return Err("psf_fwhm_px must be finite.".to_string());
    }
    let psf_fwhm_px = psf_raw.clamp(0.0, 15.0);

    let plate_raw = req.plate_scale_arcsec.unwrap_or(0.06);
    if !plate_raw.is_finite() {
        return Err("plate_scale_arcsec must be finite.".to_string());
    }
    let plate_scale_arcsec = plate_raw.clamp(1e-4, 10.0);

    if let Some(snr_raw) = req.snr {
        if !snr_raw.is_finite() || snr_raw < 0.0 {
            return Err("snr must be finite and >= 0.".to_string());
        }
    }
    if let Some(ref s) = req.initial_sersic {
        validate_sersic_guess(s)?;
    }
    if let Some(ref d) = req.initial_exp_disk {
        validate_exp_disk_guess(d)?;
    }

    let max_iter = req.max_iter.unwrap_or(35).clamp(1, 100);
    let preset = GalfitPreset::from_str_loose(req.preset.as_deref());

    let (data_image, width, height, preset_id, object_name, auto_two_comp) =
        if let Some(ref img) = req.image {
            let w = req.width.unwrap_or(0);
            let h = req.height.unwrap_or(0);
            if !(MIN_CUTOUT_DIM..=MAX_CUTOUT_DIM).contains(&w)
                || !(MIN_CUTOUT_DIM..=MAX_CUTOUT_DIM).contains(&h)
            {
                return Err(format!(
                    "Cutout dimensions ({w}x{h}) must be within {MIN_CUTOUT_DIM}..={MAX_CUTOUT_DIM}."
                ));
            }
            if img.len() != w * h {
                return Err(format!(
                    "Image length ({}) does not match width * height ({}).",
                    img.len(),
                    w * h
                ));
            }
            if img.iter().any(|v| !v.is_finite()) {
                return Err("Image contains non-finite (NaN/Inf) pixel values.".to_string());
            }
            let name = req
                .object_name
                .clone()
                .unwrap_or_else(|| "custom_cutout".to_string());
            (img.clone(), w, h, "custom".to_string(), name, false)
        } else {
            let w = req
                .width
                .unwrap_or(64)
                .clamp(MIN_CUTOUT_DIM, MAX_CUTOUT_DIM);
            let h = req
                .height
                .unwrap_or(64)
                .clamp(MIN_CUTOUT_DIM, MAX_CUTOUT_DIM);
            let snr = req.snr.unwrap_or(80.0).clamp(0.0, 1e5);
            let seed = req.seed.unwrap_or(42);
            let (img, _truth) =
                synthesize_preset_cutout(preset, w, h, psf_fwhm_px, mag_zeropoint, snr, seed);
            let name = req
                .object_name
                .clone()
                .unwrap_or_else(|| preset.id().to_string());
            (
                img,
                w,
                h,
                preset.id().to_string(),
                name,
                preset == GalfitPreset::BulgeDiskSpiral,
            )
        };

    let include_exp_disk = req
        .include_exp_disk
        .unwrap_or(auto_two_comp || req.initial_exp_disk.is_some());
    let (est_sersic, est_sky) = estimate_initial_sersic(&data_image, width, height, mag_zeropoint);
    let init_sersic = req.initial_sersic.unwrap_or(est_sersic);
    let init_disk = if include_exp_disk {
        Some(req.initial_exp_disk.unwrap_or(ExpDiskComponent {
            x0: init_sersic.x0,
            y0: init_sersic.y0,
            m_tot: init_sersic.m_tot + 0.5,
            r_s: (init_sersic.r_e * 1.35).max(2.0),
            q: (init_sersic.q * 0.85).clamp(0.25, 0.95),
            pa_deg: init_sersic.pa_deg,
        }))
    } else {
        None
    };

    let initial_spec = GalfitModelSpec {
        sersic: init_sersic,
        exp_disk: init_disk,
        sky_level: est_sky,
        mag_zeropoint,
        psf_fwhm_px,
    };

    let (fitted_model, uncertainties, fit_stats, model_image) =
        fit_galfit_2d_lm(&data_image, width, height, &initial_spec, max_iter);

    let residual_image: Vec<f64> = data_image
        .iter()
        .zip(&model_image)
        .map(|(&d, &m)| d - m)
        .collect();

    let statmorph = compute_statmorph_diagnostics(
        &data_image,
        width,
        height,
        Some(fitted_model.sky_level),
    );

    let radial_profile = compute_radial_profile(
        &data_image,
        &model_image,
        width,
        height,
        fitted_model.sersic.x0,
        fitted_model.sersic.y0,
        fitted_model.sky_level,
        24,
    );

    let galfit_feedme = generate_galfit_feedme(
        &object_name,
        &fitted_model,
        width,
        height,
        plate_scale_arcsec,
    );
    let run_statmorph_py = generate_run_statmorph_py(&object_name, &fitted_model, &statmorph);
    let bibtex = galfit_statmorph_bibtex();

    Ok(GalfitToolkitResponse {
        preset_id,
        object_name,
        width,
        height,
        plate_scale_arcsec,
        mag_zeropoint,
        psf_fwhm_px,
        fitted_model,
        uncertainties,
        fit_stats,
        statmorph,
        radial_profile,
        data_image,
        model_image,
        residual_image,
        galfit_feedme,
        run_statmorph_py,
        bibtex,
    })
}

/// Default bounded wall-clock timeout for local compiled `galfit` C binary execution.
pub const LOCAL_GALFIT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
const LOCAL_GALFIT_MAX_STDOUT_BYTES: usize = 512 * 1024;
const LOCAL_GALFIT_MAX_STDERR_BYTES: usize = 64 * 1024;

/// Resolve a locally installed compiled `galfit` C binary via `GALFIT_EXE` or `PATH`
/// (rejecting directories and non-executable files).
pub fn resolve_galfit_binary() -> Option<std::path::PathBuf> {
    crate::subprocess_probe::probe_external_binary(Some("GALFIT_EXE"), &["galfit"])
}

/// Path-free metadata returned after executing a real compiled `galfit` binary.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalfitBinaryExecutionReport {
    pub binary_label: String,
    pub version: Option<String>,
    pub parsed_chi2_red: Option<f64>,
    pub parsed_components: usize,
}

fn write_fits_card(buf: &mut Vec<u8>, card: &str) {
    let mut fixed = [b' '; 80];
    let bytes = card.as_bytes();
    let n = bytes.len().min(80);
    fixed[..n].copy_from_slice(&bytes[..n]);
    buf.extend_from_slice(&fixed);
}

/// Write a standards-compliant 2D primary-HDU IEEE-754 float32 (`BITPIX = -32`) FITS image.
fn write_minimal_2d_fits(
    path: &std::path::Path,
    width: usize,
    height: usize,
    pixels: &[f64],
) -> Result<(), String> {
    if width == 0 || height == 0 || pixels.len() != width * height {
        return Err("Invalid 2D image dimensions for FITS export".to_string());
    }
    let mut out = Vec::with_capacity(2880 + pixels.len() * 4 + 2880);
    write_fits_card(&mut out, "SIMPLE  =                    T / Standard FITS format");
    write_fits_card(&mut out, "BITPIX  =                  -32 / IEEE single-precision float");
    write_fits_card(&mut out, "NAXIS   =                    2 / Number of data axes");
    write_fits_card(&mut out, &format!("NAXIS1  = {width:>20} / Width in pixels"));
    write_fits_card(&mut out, &format!("NAXIS2  = {height:>20} / Height in pixels"));
    write_fits_card(&mut out, "END");
    let hdr_rem = out.len() % 2880;
    if hdr_rem != 0 {
        out.resize(out.len() + (2880 - hdr_rem), b' ');
    }
    for &v in pixels {
        let f = if v.is_finite() { v as f32 } else { 0.0_f32 };
        out.extend_from_slice(&f.to_be_bytes());
    }
    let data_rem = out.len() % 2880;
    if data_rem != 0 {
        out.resize(out.len() + (2880 - data_rem), 0u8);
    }
    std::fs::write(path, out).map_err(|e| format!("Failed to write FITS file: {e}"))
}

#[derive(Debug, Default)]
struct ParsedGalfitOutput {
    version: Option<String>,
    chi2_red: Option<f64>,
    sersic: Option<SersicComponent>,
    exp_disk: Option<ExpDiskComponent>,
    sky_level: Option<f64>,
    parsed_components: usize,
}

fn parse_galfit_field_f64s(after_paren: &str) -> Vec<f64> {
    let code = after_paren.split('#').next().unwrap_or("");
    code.split_whitespace()
        .filter_map(|tok| {
            let cleaned = tok.trim_matches(|c: char| matches!(c, '*' | '[' | ']' | ',' | ';'));
            cleaned.parse::<f64>().ok().filter(|v| v.is_finite())
        })
        .collect()
}

fn parse_galfit_output_text(text: &str, base: &GalfitModelSpec) -> ParsedGalfitOutput {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum CompKind {
        None,
        Sersic,
        ExpDisk,
        Sky,
    }

    let mut out = ParsedGalfitOutput::default();
    let mut cur = CompKind::None;
    let mut cur_sersic = base.sersic;
    let mut sersic_touched = false;
    let mut cur_disk = base.exp_disk.unwrap_or(ExpDiskComponent {
        x0: base.sersic.x0,
        y0: base.sersic.y0,
        m_tot: base.sersic.m_tot + 0.5,
        r_s: base.sersic.r_e,
        q: base.sersic.q,
        pa_deg: base.sersic.pa_deg,
    });
    let mut disk_touched = false;

    for raw_line in text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if out.version.is_none() && lower.contains("galfit") && lower.contains("version") {
            if let Some(idx) = lower.find("version") {
                if let Some(tok) = trimmed[idx + 7..].split_whitespace().next() {
                    let clean: String = tok
                        .chars()
                        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
                        .take(24)
                        .collect();
                    if !clean.is_empty() {
                        out.version = Some(clean);
                    }
                }
            }
        }
        if lower.contains("chi^2/nu") || lower.contains("chi2/nu") {
            if let Some(eq_idx) = trimmed.find('=') {
                if let Some(tok) = trimmed[eq_idx + 1..].split_whitespace().next() {
                    if let Ok(v) = tok.trim_end_matches(',').parse::<f64>() {
                        if v.is_finite() && v >= 0.0 {
                            out.chi2_red = Some(v);
                        }
                    }
                }
            }
        }

        let Some((key_raw, rest)) = trimmed.split_once(')') else {
            continue;
        };
        let key = key_raw.trim();
        let nums = parse_galfit_field_f64s(rest);

        match key {
            "0" => {
                let kind_tok = rest
                    .split('#')
                    .next()
                    .unwrap_or("")
                    .split_whitespace()
                    .next()
                    .unwrap_or("")
                    .to_ascii_lowercase();
                cur = match kind_tok.as_str() {
                    "sersic" => CompKind::Sersic,
                    "expdisk" => CompKind::ExpDisk,
                    "sky" => CompKind::Sky,
                    _ => CompKind::None,
                };
            }
            "1" => match cur {
                CompKind::Sersic if nums.len() >= 2 => {
                    cur_sersic.x0 = (nums[0] - 1.0).max(0.0);
                    cur_sersic.y0 = (nums[1] - 1.0).max(0.0);
                    sersic_touched = true;
                }
                CompKind::ExpDisk if nums.len() >= 2 => {
                    cur_disk.x0 = (nums[0] - 1.0).max(0.0);
                    cur_disk.y0 = (nums[1] - 1.0).max(0.0);
                    disk_touched = true;
                }
                CompKind::Sky if !nums.is_empty() => {
                    out.sky_level = Some(nums[0]);
                }
                _ => {}
            },
            "3" if !nums.is_empty() => match cur {
                CompKind::Sersic => {
                    cur_sersic.m_tot = nums[0];
                    sersic_touched = true;
                }
                CompKind::ExpDisk => {
                    cur_disk.m_tot = nums[0];
                    disk_touched = true;
                }
                _ => {}
            },
            "4" if !nums.is_empty() && nums[0] > 0.0 => match cur {
                CompKind::Sersic => {
                    cur_sersic.r_e = nums[0];
                    sersic_touched = true;
                }
                CompKind::ExpDisk => {
                    cur_disk.r_s = nums[0];
                    disk_touched = true;
                }
                _ => {}
            },
            "5" if !nums.is_empty() && nums[0] > 0.0 && nums[0] <= 20.0 => {
                if cur == CompKind::Sersic {
                    cur_sersic.n = nums[0];
                    sersic_touched = true;
                }
            }
            "9" if !nums.is_empty() && nums[0] > 0.0 && nums[0] <= 1.0 => match cur {
                CompKind::Sersic => {
                    cur_sersic.q = nums[0];
                    sersic_touched = true;
                }
                CompKind::ExpDisk => {
                    cur_disk.q = nums[0];
                    disk_touched = true;
                }
                _ => {}
            },
            "10" if !nums.is_empty() => match cur {
                CompKind::Sersic => {
                    cur_sersic.pa_deg = nums[0];
                    sersic_touched = true;
                }
                CompKind::ExpDisk => {
                    cur_disk.pa_deg = nums[0];
                    disk_touched = true;
                }
                _ => {}
            },
            _ => {}
        }
    }

    if sersic_touched {
        out.sersic = Some(cur_sersic);
        out.parsed_components += 1;
    }
    if disk_touched {
        out.exp_disk = Some(cur_disk);
        out.parsed_components += 1;
    }
    if out.sky_level.is_some() {
        out.parsed_components += 1;
    }
    out
}

/// Parse a 2D numeric cutout grid (`.csv`, `.tsv`, `.txt`, `.dat`, `.ecsv`) into `(width, height, pixels)`.
fn load_numeric_grid_2d(path: &std::path::Path) -> Result<(usize, usize, Vec<f64>), String> {
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("Failed to read supplied numeric image grid: {e}"))?;
    let mut rows: Vec<Vec<f64>> = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let vals: Option<Vec<f64>> = trimmed
            .split(|c: char| c == ',' || c == '\t' || c.is_ascii_whitespace())
            .filter(|s| !s.is_empty())
            .map(|tok| tok.parse::<f64>().ok().filter(|v| v.is_finite()))
            .collect();
        if let Some(row) = vals {
            if !row.is_empty() {
                rows.push(row);
            }
        }
    }
    let height = rows.len();
    let width = rows.first().map(|r| r.len()).unwrap_or(0);
    if width < 4 || height < 4 || width > 512 || height > 512 {
        return Err(format!(
            "Supplied numeric grid dimensions ({width}x{height}) are out of supported [4..512] bounds for compiled GALFIT"
        ));
    }
    if rows.iter().any(|r| r.len() != width) {
        return Err("Supplied numeric image grid has ragged row widths".to_string());
    }
    let mut pixels = Vec::with_capacity(width * height);
    for row in rows {
        pixels.extend(row);
    }
    Ok((width, height, pixels))
}

/// Execute a locally installed compiled `galfit` C binary in an isolated temp workspace
/// on a sanitized `galfit.feedme` + 2D FITS cutout + Gaussian PSF FITS, with bounded
/// timeout and real `galfit.01` / `fit.log` output parsing.
pub fn execute_local_galfit_binary(
    bin_path: &std::path::Path,
    resp: &mut GalfitToolkitResponse,
    confined_fits_image: Option<&std::path::Path>,
    timeout: std::time::Duration,
) -> Result<GalfitBinaryExecutionReport, String> {
    let bin_label = crate::subprocess_probe::path_free_binary_label(bin_path, "galfit");
    let tmp_dir = crate::subprocess_probe::IsolatedTempDir::create("halosight_galfit_run")
        .map_err(|e| format!("Could not create isolated temp workspace for local GALFIT ({e})"))?;

    let cutout_path = tmp_dir.path().join("halosight_cutout.fits");
    if let Some(supplied) = confined_fits_image {
        let lower = supplied
            .file_name()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        if lower.ends_with(".fits") || lower.ends_with(".fit") {
            std::fs::copy(supplied, &cutout_path)
                .map_err(|e| format!("Failed to stage supplied FITS image for compiled GALFIT: {e}"))?;
        } else {
            let (w, h, pixels) = load_numeric_grid_2d(supplied)?;
            resp.width = w;
            resp.height = h;
            resp.data_image = pixels;
            write_minimal_2d_fits(&cutout_path, resp.width, resp.height, &resp.data_image)?;
        }
    } else {
        write_minimal_2d_fits(&cutout_path, resp.width, resp.height, &resp.data_image)?;
    }

    // Build 2D Gaussian PSF FITS kernel
    let psf_1d = build_gaussian_psf_1d(resp.psf_fwhm_px.max(0.5));
    let psf_n = psf_1d.len();
    let mut psf_2d = Vec::with_capacity(psf_n * psf_n);
    for &ky in &psf_1d {
        for &kx in &psf_1d {
            psf_2d.push(kx * ky);
        }
    }
    write_minimal_2d_fits(&tmp_dir.path().join("halosight_psf.fits"), psf_n, psf_n, &psf_2d)?;

    // Generate sanitized feedme referencing fixed local filenames inside the isolated temp dir
    let feedme = generate_galfit_feedme(
        "halosight",
        &resp.fitted_model,
        resp.width,
        resp.height,
        resp.plate_scale_arcsec,
    )
    .replace('\0', "");
    std::fs::write(tmp_dir.path().join("galfit.feedme"), &feedme)
        .map_err(|e| format!("Could not write galfit.feedme in temp workspace ({e})"))?;

    let mut cmd = std::process::Command::new(bin_path);
    cmd.arg("galfit.feedme").current_dir(tmp_dir.path());

    let output = crate::subprocess_probe::run_bounded_command_timeout(
        &mut cmd,
        timeout,
        LOCAL_GALFIT_MAX_STDOUT_BYTES,
        LOCAL_GALFIT_MAX_STDERR_BYTES,
    )
    .map_err(|err| match err {
        crate::subprocess_probe::BoundedProbeError::Timeout => {
            format!(
                "Local compiled GALFIT binary ('{bin_label}') timed out after {} s.",
                timeout.as_secs()
            )
        }
        crate::subprocess_probe::BoundedProbeError::Spawn(e) => {
            format!("Failed to spawn local compiled GALFIT binary ('{bin_label}'): {e}.")
        }
        crate::subprocess_probe::BoundedProbeError::Io(e) => {
            format!("I/O error reading local compiled GALFIT binary ('{bin_label}') output: {e}.")
        }
    })?;

    if !output.status.success() {
        let code = output
            .status
            .code()
            .map(|c| c.to_string())
            .unwrap_or_else(|| "signal".to_string());
        return Err(format!(
            "Local compiled GALFIT binary ('{bin_label}') exited with status {code}."
        ));
    }

    let mut combined = String::new();
    for fname in ["galfit.01", "fit.log"] {
        if let Ok(text) = std::fs::read_to_string(tmp_dir.path().join(fname)) {
            combined.push_str(&text);
            combined.push('\n');
        }
    }
    combined.push_str(&String::from_utf8_lossy(&output.stdout));

    let parsed = parse_galfit_output_text(&combined, &resp.fitted_model);
    if parsed.parsed_components == 0 && parsed.chi2_red.is_none() {
        return Err(format!(
            "Local compiled GALFIT binary ('{bin_label}') exited 0 without parseable galfit.01 or fit.log outputs."
        ));
    }

    if let Some(s) = parsed.sersic {
        resp.fitted_model.sersic = s;
    }
    if let Some(d) = parsed.exp_disk {
        resp.fitted_model.exp_disk = Some(d);
    }
    if let Some(sky) = parsed.sky_level {
        resp.fitted_model.sky_level = sky;
    }
    if let Some(c2) = parsed.chi2_red {
        resp.fit_stats.reduced_chi2 = c2;
    }

    // Re-render model & residual images from the fitted compiled-GALFIT parameters
    resp.model_image = render_galfit_model(&resp.fitted_model, resp.width, resp.height);
    resp.residual_image = resp
        .data_image
        .iter()
        .zip(resp.model_image.iter())
        .map(|(&d, &m)| d - m)
        .collect();
    resp.galfit_feedme = generate_galfit_feedme(
        &resp.object_name,
        &resp.fitted_model,
        resp.width,
        resp.height,
        resp.plate_scale_arcsec,
    );

    Ok(GalfitBinaryExecutionReport {
        binary_label: bin_label,
        version: parsed.version,
        parsed_chi2_red: parsed.chi2_red,
        parsed_components: parsed.parsed_components,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovers_exact_sersic_n1_exponential_disk() {
        let w = 64;
        let h = 64;
        let truth = GalfitModelSpec {
            sersic: SersicComponent {
                x0: 31.5,
                y0: 31.5,
                m_tot: 15.0,
                r_e: 9.0,
                n: 1.0,
                q: 0.65,
                pa_deg: 30.0,
            },
            exp_disk: None,
            sky_level: 1.5,
            mag_zeropoint: DEFAULT_MAG_ZEROPOINT,
            psf_fwhm_px: 2.0,
        };
        let img = render_galfit_model(&truth, w, h);

        // Start from perturbed initial guess
        let init = GalfitModelSpec {
            sersic: SersicComponent {
                x0: 30.8,
                y0: 32.1,
                m_tot: 15.4,
                r_e: 7.5,
                n: 1.8,
                q: 0.78,
                pa_deg: 18.0,
            },
            exp_disk: None,
            sky_level: 1.0,
            mag_zeropoint: DEFAULT_MAG_ZEROPOINT,
            psf_fwhm_px: 2.0,
        };
        let (fit, _err, stats, _model) = fit_galfit_2d_lm(&img, w, h, &init, 45);
        assert!(stats.converged);
        assert!(
            (fit.sersic.n - 1.0).abs() < 0.03,
            "expected n=1.0, got {:.4}",
            fit.sersic.n
        );
        assert!(
            (fit.sersic.r_e - 9.0).abs() < 0.15,
            "expected R_e=9.0, got {:.4}",
            fit.sersic.r_e
        );
        assert!(
            (fit.sersic.q - 0.65).abs() < 0.02,
            "expected q=0.65, got {:.4}",
            fit.sersic.q
        );
        assert!(
            (fit.sersic.pa_deg - 30.0).abs() < 1.0,
            "expected PA=30, got {:.3}",
            fit.sersic.pa_deg
        );
        assert!(
            (fit.sersic.m_tot - 15.0).abs() < 0.03,
            "expected m_tot=15.0, got {:.4}",
            fit.sersic.m_tot
        );
    }

    #[test]
    fn recovers_exact_sersic_n4_de_vaucouleurs() {
        let w = 64;
        let h = 64;
        let truth = GalfitModelSpec {
            sersic: SersicComponent {
                x0: 31.5,
                y0: 31.5,
                m_tot: 14.8,
                r_e: 8.0,
                n: 4.0,
                q: 0.80,
                pa_deg: -25.0,
            },
            exp_disk: None,
            sky_level: 1.0,
            mag_zeropoint: DEFAULT_MAG_ZEROPOINT,
            psf_fwhm_px: 2.2,
        };
        let img = render_galfit_model(&truth, w, h);

        let init = GalfitModelSpec {
            sersic: SersicComponent {
                x0: 32.0,
                y0: 31.0,
                m_tot: 15.2,
                r_e: 6.5,
                n: 2.5,
                q: 0.72,
                pa_deg: -10.0,
            },
            exp_disk: None,
            sky_level: 0.5,
            mag_zeropoint: DEFAULT_MAG_ZEROPOINT,
            psf_fwhm_px: 2.2,
        };
        let (fit, _err, stats, _model) = fit_galfit_2d_lm(&img, w, h, &init, 50);
        assert!(stats.converged);
        assert!(
            (fit.sersic.n - 4.0).abs() < 0.12,
            "expected n=4.0, got {:.4}",
            fit.sersic.n
        );
        assert!(
            (fit.sersic.r_e - 8.0).abs() < 0.35,
            "expected R_e=8.0, got {:.4}",
            fit.sersic.r_e
        );
        assert!(
            (fit.sersic.q - 0.80).abs() < 0.02,
            "expected q=0.80, got {:.4}",
            fit.sersic.q
        );
    }

    #[test]
    fn symmetric_galaxy_has_zero_asymmetry() {
        let w = 64;
        let h = 64;
        let sym = GalfitModelSpec {
            sersic: SersicComponent {
                x0: 31.5,
                y0: 31.5,
                m_tot: 15.0,
                r_e: 8.5,
                n: 1.5,
                q: 0.70,
                pa_deg: 40.0,
            },
            exp_disk: None,
            sky_level: 2.0,
            mag_zeropoint: DEFAULT_MAG_ZEROPOINT,
            psf_fwhm_px: 2.0,
        };
        let img = render_galfit_model(&sym, w, h);
        let diag = compute_statmorph_diagnostics(&img, w, h, Some(2.0));
        assert!(
            diag.asymmetry_a.abs() < 1e-6,
            "expected A == 0 for symmetric galaxy, got {:.8}",
            diag.asymmetry_a
        );
        assert!((diag.centroid_x - 31.5).abs() < 1e-4);
        assert!((diag.centroid_y - 31.5).abs() < 1e-4);
        assert!(diag.gini > 0.25 && diag.gini < 0.95);
        assert!(diag.m20 < -0.8 && diag.m20 > -3.5);
    }

    #[test]
    fn concentration_increases_with_sersic_index_and_merger_is_asymmetric() {
        let (img_n1, _) =
            synthesize_preset_cutout(GalfitPreset::ExpDiskN1, 64, 64, 2.0, 25.0, 0.0, 1);
        let (img_n4, _) =
            synthesize_preset_cutout(GalfitPreset::DeVaucouleursN4, 64, 64, 2.0, 25.0, 0.0, 1);
        let (img_merger, _) =
            synthesize_preset_cutout(GalfitPreset::MergerAsymmetric, 64, 64, 2.0, 25.0, 0.0, 1);

        let d1 = compute_statmorph_diagnostics(&img_n1, 64, 64, Some(1.2));
        let d4 = compute_statmorph_diagnostics(&img_n4, 64, 64, Some(1.0));
        let dm = compute_statmorph_diagnostics(&img_merger, 64, 64, Some(1.0));

        assert!(
            d4.concentration_c > d1.concentration_c + 0.5,
            "expected C(n=4)={:.2} > C(n=1)={:.2}",
            d4.concentration_c,
            d1.concentration_c
        );
        assert!(
            dm.asymmetry_a > 0.20,
            "expected merger asymmetry > 0.20, got {:.4}",
            dm.asymmetry_a
        );
    }

    #[test]
    fn exports_valid_galfit_feedme_statmorph_py_and_bibtex() {
        let req = GalfitToolkitRequest {
            preset: Some("bulge_disk_spiral".to_string()),
            image: None,
            width: Some(48),
            height: Some(48),
            psf_fwhm_px: Some(2.0),
            mag_zeropoint: Some(25.0),
            plate_scale_arcsec: Some(0.06),
            snr: Some(100.0),
            seed: Some(7),
            include_exp_disk: Some(true),
            initial_sersic: None,
            initial_exp_disk: None,
            max_iter: Some(25),
            object_name: Some("NGC_1300".to_string()),
        };
        let resp = run_galfit_toolkit(&req).expect("toolkit run succeeds");
        assert_eq!(resp.width, 48);
        assert_eq!(resp.height, 48);
        assert_eq!(resp.data_image.len(), 48 * 48);
        assert_eq!(resp.model_image.len(), 48 * 48);
        assert_eq!(resp.residual_image.len(), 48 * 48);
        assert!(resp.galfit_feedme.contains("0) sersic"));
        assert!(resp.galfit_feedme.contains("0) expdisk"));
        assert!(resp.galfit_feedme.contains("0) sky"));
        assert!(resp.galfit_feedme.contains("NGC_1300_cutout.fits"));
        assert!(resp.run_statmorph_py.contains("statmorph.source_morphology"));
        assert!(resp.bibtex.contains("Peng2010AJ....139.2097P"));
        assert!(resp.bibtex.contains("RodriguezGomez2019MNRAS.483.4140R"));
    }

    #[test]
    fn rejects_non_finite_parameters_and_detects_bridge_status() {
        let bad_req = GalfitToolkitRequest {
            preset: Some("exp_disk_n1".to_string()),
            image: None,
            width: Some(32),
            height: Some(32),
            psf_fwhm_px: Some(f64::NAN),
            mag_zeropoint: Some(25.0),
            plate_scale_arcsec: Some(0.06),
            snr: Some(80.0),
            seed: Some(1),
            include_exp_disk: Some(false),
            initial_sersic: None,
            initial_exp_disk: None,
            max_iter: Some(10),
            object_name: None,
        };
        assert!(run_galfit_toolkit(&bad_req).is_err());

        let mut bad_zp = bad_req.clone();
        bad_zp.psf_fwhm_px = Some(2.0);
        bad_zp.mag_zeropoint = Some(f64::INFINITY);
        assert!(run_galfit_toolkit(&bad_zp).is_err());

        let bridge = detect_external_galfit_bridge();
        assert!(bridge.engine_mode == "dual_engine" || bridge.engine_mode == "native_rust");
        assert!(!bridge.native_engine.is_empty());
        assert!(bridge.install_hint.contains("statmorph"));
        for field in [bridge.galfit_path.as_deref(), bridge.python_path.as_deref()]
            .into_iter()
            .flatten()
        {
            assert!(
                !field.contains('/') && !field.contains('\\'),
                "GALFIT status must not leak raw host filesystem paths, got: {field}"
            );
        }
    }

    #[test]
    fn huge_pa_deg_wraps_in_o1_without_hanging() {
        let req = GalfitToolkitRequest {
            preset: Some("exp_disk_n1".to_string()),
            image: None,
            width: Some(32),
            height: Some(32),
            psf_fwhm_px: Some(2.0),
            mag_zeropoint: Some(25.0),
            plate_scale_arcsec: Some(0.06),
            snr: Some(0.0),
            seed: Some(1),
            include_exp_disk: Some(true),
            initial_sersic: Some(SersicComponent {
                x0: 15.5,
                y0: 15.5,
                m_tot: 15.0,
                r_e: 6.0,
                n: 1.0,
                q: 0.7,
                pa_deg: 1e20,
            }),
            initial_exp_disk: Some(ExpDiskComponent {
                x0: 15.5,
                y0: 15.5,
                m_tot: 16.0,
                r_s: 5.0,
                q: 0.65,
                pa_deg: -1e20,
            }),
            max_iter: Some(3),
            object_name: Some("HUGE_PA_TEST".to_string()),
        };
        let resp = run_galfit_toolkit(&req).expect("huge finite PA should wrap in O(1)");
        let s_pa = resp.fitted_model.sersic.pa_deg;
        assert!(
            s_pa.is_finite() && (-90.0..=90.0).contains(&s_pa),
            "sersic PA out of range: {s_pa}"
        );
        let d_pa = resp
            .fitted_model
            .exp_disk
            .expect("exp_disk present")
            .pa_deg;
        assert!(
            d_pa.is_finite() && (-90.0..=90.0).contains(&d_pa),
            "disk PA out of range: {d_pa}"
        );
    }

    #[test]
    fn moment_estimator_and_statmorph_match_galfit_pa_sign_convention() {
        for &true_pa in &[45.0_f64, -25.0_f64, 30.0_f64] {
            let w = 64;
            let h = 64;
            let spec = GalfitModelSpec {
                sersic: SersicComponent {
                    x0: 31.5,
                    y0: 31.5,
                    m_tot: 15.0,
                    r_e: 9.0,
                    n: 1.0,
                    q: 0.45,
                    pa_deg: true_pa,
                },
                exp_disk: None,
                sky_level: 1.0,
                mag_zeropoint: DEFAULT_MAG_ZEROPOINT,
                psf_fwhm_px: 1.5,
            };
            let img = render_galfit_model(&spec, w, h);
            let (est, _sky) = estimate_initial_sersic(&img, w, h, DEFAULT_MAG_ZEROPOINT);
            let diag = compute_statmorph_diagnostics(&img, w, h, Some(1.0));
            assert!(
                (est.pa_deg - true_pa).abs() < 2.0,
                "estimate_initial_sersic PA mismatch for true_pa={true_pa}: got {:.2}",
                est.pa_deg
            );
            assert!(
                (diag.pa_mom_deg - true_pa).abs() < 2.0,
                "statmorph.pa_mom_deg mismatch for true_pa={true_pa}: got {:.2}",
                diag.pa_mom_deg
            );
        }
    }

    #[test]
    fn lm_damping_stall_reports_converged_false() {
        // Constant zero image with an initial model far from data at clamped boundary:
        // when LM cannot reduce chi2 and hits lambda >= 1e6, converged must remain false.
        let w = 32;
        let h = 32;
        let zero_img = vec![0.0_f64; w * h];
        // Start at exact optimum? No: start with an exact model where chi2 == 0 so any trial step
        // has cand_chi2 >= cur_chi2 (never strictly less), forcing 6 rejected trials -> lambda >= 1e6.
        let exact_zero_spec = GalfitModelSpec {
            sersic: SersicComponent {
                x0: 15.5,
                y0: 15.5,
                m_tot: 35.0,
                r_e: 4.0,
                n: 1.0,
                q: 1.0,
                pa_deg: 0.0,
            },
            exp_disk: None,
            sky_level: 0.0,
            mag_zeropoint: DEFAULT_MAG_ZEROPOINT,
            psf_fwhm_px: 0.0,
        };
        let exact_img = render_galfit_model(&exact_zero_spec, w, h);
        let (_fit, _err, stats, _model) =
            fit_galfit_2d_lm(&exact_img, w, h, &exact_zero_spec, 15);
        assert!(
            !stats.converged,
            "stalled LM with zero accepted steps must report converged=false (iters={})",
            stats.iterations
        );
        // Also ensure zero_img doesn't panic
        let (_fit2, _err2, stats2, _model2) =
            fit_galfit_2d_lm(&zero_img, w, h, &exact_zero_spec, 5);
        assert!(stats2.chi2.is_finite());
    }

    #[test]
    fn two_component_fit_preserves_independent_exp_disk_center() {
        let w = 64;
        let h = 64;
        let truth = GalfitModelSpec {
            sersic: SersicComponent {
                x0: 29.0,
                y0: 30.0,
                m_tot: 15.4,
                r_e: 4.5,
                n: 2.5,
                q: 0.85,
                pa_deg: 10.0,
            },
            exp_disk: Some(ExpDiskComponent {
                x0: 35.0,
                y0: 33.5,
                m_tot: 15.0,
                r_s: 8.0,
                q: 0.65,
                pa_deg: -30.0,
            }),
            sky_level: 1.0,
            mag_zeropoint: DEFAULT_MAG_ZEROPOINT,
            psf_fwhm_px: 2.0,
        };
        let img = render_galfit_model(&truth, w, h);
        // Slightly perturbed initial guesses with distinct bulge & disk centers
        let init = GalfitModelSpec {
            sersic: SersicComponent {
                x0: 28.6,
                y0: 29.7,
                m_tot: 15.6,
                r_e: 4.2,
                n: 2.2,
                q: 0.80,
                pa_deg: 5.0,
            },
            exp_disk: Some(ExpDiskComponent {
                x0: 34.4,
                y0: 33.1,
                m_tot: 15.2,
                r_s: 7.5,
                q: 0.70,
                pa_deg: -25.0,
            }),
            sky_level: 0.8,
            mag_zeropoint: DEFAULT_MAG_ZEROPOINT,
            psf_fwhm_px: 2.0,
        };
        let (fit, _err, _stats, _model) = fit_galfit_2d_lm(&img, w, h, &init, 40);
        let disk = fit.exp_disk.expect("exp_disk should be present");
        assert!(
            (disk.x0 - 35.0).abs() < 0.5 && (disk.y0 - 33.5).abs() < 0.5,
            "expected disk center ~(35.0, 33.5), got ({:.2}, {:.2}); sersic=({:.2}, {:.2})",
            disk.x0,
            disk.y0,
            fit.sersic.x0,
            fit.sersic.y0
        );
        assert!(
            (disk.x0 - fit.sersic.x0).abs() > 3.0,
            "disk center must remain independent of sersic center"
        );
    }

    #[test]
    fn galfit_component_linearity_and_analytic_derivatives_parity() {
        let w = 48;
        let h = 48;
        let npix = w * h;
        let spec = GalfitModelSpec {
            sersic: SersicComponent {
                x0: 23.5,
                y0: 24.2,
                m_tot: 15.2,
                r_e: 4.8,
                n: 2.4,
                q: 0.78,
                pa_deg: 22.0,
            },
            exp_disk: Some(ExpDiskComponent {
                x0: 25.1,
                y0: 23.0,
                m_tot: 14.9,
                r_s: 7.2,
                q: 0.62,
                pa_deg: -18.0,
            }),
            sky_level: 1.75,
            mag_zeropoint: DEFAULT_MAG_ZEROPOINT,
            psf_fwhm_px: 2.3,
        };

        // 1. Verify PSF linearity: PSF(sersic) + PSF(disk) + sky == render_galfit_model <= 1e-12
        let full = render_galfit_model(&spec, w, h);
        let kernel = build_gaussian_psf_1d(spec.psf_fwhm_px);
        let mut raw = vec![0.0; npix];
        let mut tmp = vec![0.0; npix];
        let mut sersic_psf = vec![0.0; npix];
        let mut disk_psf = vec![0.0; npix];
        add_sersic_component(&mut raw, w, h, &spec.sersic, spec.mag_zeropoint);
        convolve_gaussian_psf_into(&raw, w, h, &kernel, &mut tmp, &mut sersic_psf);
        raw.fill(0.0);
        add_exp_disk_component(&mut raw, w, h, spec.exp_disk.as_ref().unwrap(), spec.mag_zeropoint);
        convolve_gaussian_psf_into(&raw, w, h, &kernel, &mut tmp, &mut disk_psf);
        for i in 0..npix {
            let sum = sersic_psf[i] + disk_psf[i] + spec.sky_level;
            assert!(
                (sum - full[i]).abs() <= 1e-12 * full[i].abs().max(1.0),
                "PSF linearity mismatch at {i}: sum={sum}, full={}",
                full[i]
            );
        }

        // 2. Verify analytic d/d(m_tot) for sersic & disk against central finite differences
        let eps = 1e-5;
        let mut s_plus = spec.clone();
        s_plus.sersic.m_tot += eps;
        let mut s_minus = spec.clone();
        s_minus.sersic.m_tot -= eps;
        let m_plus = render_galfit_model(&s_plus, w, h);
        let m_minus = render_galfit_model(&s_minus, w, h);
        let d_mag = -0.4 * LN_10;
        for i in 0..npix {
            let fd = (m_plus[i] - m_minus[i]) / (2.0 * eps);
            let analytic = d_mag * sersic_psf[i];
            assert!(
                (analytic - fd).abs() <= 1e-7 * fd.abs().max(1e-6),
                "sersic m_tot derivative mismatch at {i}: analytic={analytic}, fd={fd}"
            );
        }

        let mut d_plus = spec.clone();
        d_plus.exp_disk.as_mut().unwrap().m_tot += eps;
        let mut d_minus = spec.clone();
        d_minus.exp_disk.as_mut().unwrap().m_tot -= eps;
        let dm_plus = render_galfit_model(&d_plus, w, h);
        let dm_minus = render_galfit_model(&d_minus, w, h);
        for i in 0..npix {
            let fd = (dm_plus[i] - dm_minus[i]) / (2.0 * eps);
            let analytic = d_mag * disk_psf[i];
            assert!(
                (analytic - fd).abs() <= 1e-7 * fd.abs().max(1e-6),
                "disk m_tot derivative mismatch at {i}: analytic={analytic}, fd={fd}"
            );
        }
    }

    #[test]
    fn sersic_fast_paths_psf_convolution_and_statmorph_sat_parity() {
        // 1. Sersic fast paths (n=0.5 Gaussian, n=1.0 exponential, n=2.5 general) vs naive formula
        let w = 32;
        let h = 32;
        for &n in &[0.5_f64, 1.0, 2.5, 4.0] {
            let comp = SersicComponent {
                x0: 15.3,
                y0: 16.1,
                m_tot: 15.5,
                r_e: 4.5,
                n,
                q: 0.72,
                pa_deg: 27.0,
            };
            let mut fast = vec![0.0_f64; w * h];
            add_sersic_component(&mut fast, w, h, &comp, DEFAULT_MAG_ZEROPOINT);

            let bn = sersic_bn_exact(n);
            let inv_n = 1.0 / n;
            let f_tot = mag_to_flux(comp.m_tot, DEFAULT_MAG_ZEROPOINT);
            let ie = sersic_ie_from_flux(f_tot, comp.r_e, n, comp.q);
            let (sin_pa, cos_pa) = comp.pa_deg.to_radians().sin_cos();
            for y in 0..h {
                for x in 0..w {
                    let dx0 = x as f64 - comp.x0;
                    let dy0 = y as f64 - comp.y0;
                    let r0 = elliptical_radius(dx0, dy0, comp.q, sin_pa, cos_pa);
                    let ref_val = if r0 < 3.5 {
                        let mut acc = 0.0;
                        for sy in 0..5 {
                            let oy = (sy as f64 + 0.5) / 5.0 - 0.5;
                            for sx in 0..5 {
                                let ox = (sx as f64 + 0.5) / 5.0 - 0.5;
                                let r =
                                    elliptical_radius(dx0 + ox, dy0 + oy, comp.q, sin_pa, cos_pa)
                                        .max(1e-4);
                                let arg = -bn * ((r / comp.r_e).powf(inv_n) - 1.0);
                                acc += ie * arg.clamp(-700.0, 700.0).exp();
                            }
                        }
                        acc / 25.0
                    } else {
                        let arg = -bn * ((r0 / comp.r_e).powf(inv_n) - 1.0);
                        ie * arg.clamp(-700.0, 700.0).exp()
                    };
                    let got = fast[y * w + x];
                    assert!(
                        (got - ref_val).abs() <= 1e-11 * ref_val.abs().max(1e-12),
                        "sersic n={n} mismatch at ({x},{y}): got={got}, ref={ref_val}"
                    );
                }
            }
        }

        // 2. PSF convolution interior/border split + inverted vertical loop vs naive edge-clamped
        let kernel = build_gaussian_psf_1d(2.4);
        let mut src = vec![0.0; w * h];
        for (i, v) in src.iter_mut().enumerate() {
            *v = ((i as f64 * 0.37).sin() + 1.5) * 10.0;
        }
        let mut tmp_fast = vec![0.0; w * h];
        let mut out_fast = vec![0.0; w * h];
        convolve_gaussian_psf_into(&src, w, h, &kernel, &mut tmp_fast, &mut out_fast);

        let half = (kernel.len() / 2) as isize;
        let mut tmp_ref = vec![0.0; w * h];
        let mut out_ref = vec![0.0; w * h];
        for y in 0..h {
            for x in 0..w {
                let mut acc = 0.0;
                for (ki, &kv) in kernel.iter().enumerate() {
                    let sx = (x as isize + ki as isize - half).clamp(0, w as isize - 1) as usize;
                    acc += src[y * w + sx] * kv;
                }
                tmp_ref[y * w + x] = acc;
            }
        }
        for y in 0..h {
            for x in 0..w {
                let mut acc = 0.0;
                for (ki, &kv) in kernel.iter().enumerate() {
                    let sy = (y as isize + ki as isize - half).clamp(0, h as isize - 1) as usize;
                    acc += tmp_ref[sy * w + x] * kv;
                }
                out_ref[y * w + x] = acc;
            }
        }
        for i in 0..(w * h) {
            assert!(
                (out_fast[i] - out_ref[i]).abs() <= 1e-12 * out_ref[i].abs().max(1.0),
                "PSF convolution mismatch at {i}: fast={}, ref={}",
                out_fast[i],
                out_ref[i]
            );
        }

        // 3. Statmorph SAT smoothness matches naive 2D boxcar filter
        let spec = GalfitModelSpec {
            sersic: SersicComponent {
                x0: 23.5,
                y0: 24.0,
                m_tot: 15.0,
                r_e: 5.0,
                n: 2.0,
                q: 0.75,
                pa_deg: 20.0,
            },
            exp_disk: None,
            sky_level: 1.5,
            mag_zeropoint: DEFAULT_MAG_ZEROPOINT,
            psf_fwhm_px: 1.8,
        };
        let mut img = render_galfit_model(&spec, 48, 48);
        // Add a clump so smoothness_s > 0
        img[20 * 48 + 28] += 40.0;
        let diag = compute_statmorph_diagnostics(&img, 48, 48, Some(1.5));
        let sub: Vec<f64> = img.iter().map(|&v| v - 1.5).collect();
        let r_p = diag.r_petrosian_px;
        let r_ap = (1.5 * r_p).min(48.0 * 0.48);
        let r_in = 0.25 * r_p;
        let bh = ((0.25 * r_p) * 0.5).round().clamp(1.0, 8.0) as isize;
        let mut s_num = 0.0;
        let mut s_den = 0.0;
        let mut s_cnt = 0usize;
        let mut s_bkg_sum = 0.0;
        let mut s_bkg_cnt = 0usize;
        for y in 0..48 {
            let dy = y as f64 - diag.centroid_y;
            for x in 0..48 {
                let dx = x as f64 - diag.centroid_x;
                let dist = (dx * dx + dy * dy).sqrt();
                let in_ann = dist >= r_in && dist <= r_ap;
                let in_bkg = dist > r_ap;
                if in_ann || in_bkg {
                    let mut acc = 0.0;
                    let mut cnt = 0usize;
                    for ky in -bh..=bh {
                        let sy = (y as isize + ky).clamp(0, 47) as usize;
                        for kx in -bh..=bh {
                            let sx = (x as isize + kx).clamp(0, 47) as usize;
                            acc += sub[sy * 48 + sx];
                            cnt += 1;
                        }
                    }
                    let f = sub[y * 48 + x];
                    let pos = (f - acc / cnt as f64).max(0.0);
                    if in_ann {
                        s_num += pos;
                        s_den += f.abs();
                        s_cnt += 1;
                    } else {
                        s_bkg_sum += pos;
                        s_bkg_cnt += 1;
                    }
                }
            }
        }
        let s_bkg_per_pix = if s_bkg_cnt > 0 {
            s_bkg_sum / (s_bkg_cnt as f64)
        } else {
            0.0
        };
        let s_ref = ((s_num - s_bkg_per_pix * (s_cnt as f64)) / s_den).clamp(0.0, 2.0);
        assert!(
            (diag.smoothness_s - s_ref).abs() < 1e-11,
            "SAT smoothness mismatch: got={}, ref={}",
            diag.smoothness_s,
            s_ref
        );
    }

    #[test]
    fn morph_class_matches_lotz08_gini_m20_boundary() {
        // Point (G=0.51, M20=-2.2, C=3.2) sits above G = 0.14 * (-2.2) + 0.80 = 0.492 in E/S0
        assert_eq!(
            classify_lotz08_morphology(3.2, 0.51, -2.2, false),
            "Early-Type (E/S0)"
        );
        // Point (G=0.45, M20=-2.2, C=3.0) sits below 0.492 -> Disk / Spiral
        assert_eq!(
            classify_lotz08_morphology(3.0, 0.45, -2.2, false),
            "Late-Type (Disk / Spiral)"
        );
        // Point with M20 > -1.67 is not E/S0 via Gini-M20 alone (even if G >= 0.14*M20+0.80)
        assert_eq!(
            classify_lotz08_morphology(3.0, 0.60, -1.5, false),
            "Late-Type (Disk / Spiral)"
        );
        // High concentration C >= 3.5 -> Early-Type
        assert_eq!(
            classify_lotz08_morphology(3.6, 0.42, -1.5, false),
            "Early-Type (E/S0)"
        );
        // Merger takes precedence
        assert_eq!(
            classify_lotz08_morphology(4.0, 0.65, -1.0, true),
            "Merger / Disturbed"
        );
    }

    #[test]
    fn asymmetry_and_smoothness_subtract_sky_background_on_noisy_disk() {
        // Build a symmetric exponential disk with substantial Gaussian-like sky noise
        let w = 64usize;
        let h = 64usize;
        let spec = GalfitModelSpec {
            sersic: SersicComponent {
                x0: 31.5,
                y0: 31.5,
                m_tot: 15.2,
                r_e: 6.0,
                n: 1.0,
                q: 0.8,
                pa_deg: 25.0,
            },
            exp_disk: None,
            sky_level: 10.0,
            mag_zeropoint: DEFAULT_MAG_ZEROPOINT,
            psf_fwhm_px: 2.0,
        };
        let clean = render_galfit_model(&spec, w, h);
        let peak = clean.iter().copied().fold(0.0_f64, f64::max) - spec.sky_level;
        // Add deterministic zero-mean noise (sigma ~ peak / 25 -> SNR ~ 25)
        let sigma = peak / 25.0;
        let mut noisy = clean.clone();
        let mut seed: u64 = 0x51a7_c0de_1234_5678;
        for px in &mut noisy {
            // Box-Muller via splitmix64
            let mut next_u = || -> f64 {
                seed = seed.wrapping_add(0x9e3779b97f4a7c15);
                let mut z = seed;
                z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
                z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
                z ^= z >> 31;
                ((z >> 11) as f64 + 0.5) / ((1u64 << 53) as f64)
            };
            let u1 = next_u().max(1e-12);
            let u2 = next_u();
            let g = (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos();
            *px += sigma * g;
        }
        let diag = compute_statmorph_diagnostics(&noisy, w, h, Some(spec.sky_level));
        assert!(
            diag.asymmetry_a.is_finite() && diag.asymmetry_a >= 0.0 && diag.asymmetry_a < 0.25,
            "sky-subtracted A on noisy symmetric disk should stay small, got {}",
            diag.asymmetry_a
        );
        assert!(
            diag.smoothness_s.is_finite() && diag.smoothness_s >= 0.0 && diag.smoothness_s < 0.25,
            "sky-subtracted S on noisy smooth disk should stay small, got {}",
            diag.smoothness_s
        );
    }

    #[test]
    fn detect_external_galfit_bridge_honors_python_override_and_executable_bits() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-galfit-bridge-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();

        // 1. Non-executable file must NOT be treated as executable
        let non_exec = tmp.join("fake_python_noexec");
        std::fs::write(&non_exec, "#!/bin/sh\nexit 0\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&non_exec, std::fs::Permissions::from_mode(0o644)).unwrap();
            assert!(!is_executable_file(&non_exec));
        }

        // 2. Executable script returning exit 0 simulates a managed `sed` env with statmorph
        let exec_ok = tmp.join("managed_py_ok");
        std::fs::write(&exec_ok, "#!/bin/sh\nexit 0\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&exec_ok, std::fs::Permissions::from_mode(0o755)).unwrap();
            assert!(is_executable_file(&exec_ok));
            let st = detect_external_galfit_bridge_with_python(Some(exec_ok.to_str().unwrap()));
            assert!(st.statmorph_available);
            assert_eq!(st.engine_mode, "dual_engine");
            // Path-free contract: must not leak directory path
            assert_eq!(st.python_path.as_deref(), Some("managed_py_ok"));
            assert!(!st.python_path.as_deref().unwrap().contains('/'));
        }

        // 3. Executable script returning exit 1 simulates Python without statmorph (and no stale cache!)
        let exec_miss = tmp.join("managed_py_miss");
        std::fs::write(&exec_miss, "#!/bin/sh\nexit 1\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&exec_miss, std::fs::Permissions::from_mode(0o755)).unwrap();
            let st = detect_external_galfit_bridge_with_python(Some(exec_miss.to_str().unwrap()));
            assert!(!st.statmorph_available);
            assert_eq!(st.python_path.as_deref(), Some("managed_py_miss"));
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_lm_fit_at_q_one_boundary_escapes_and_has_finite_uncertainty() {
        let width = 48usize;
        let height = 48usize;

        // 1. True elliptical galaxy (q = 0.72) initialized right at the q = 1.0 upper boundary.
        //    With backward finite differences at q = 1.0, LM must escape q = 1.0 and recover q ~ 0.72.
        let true_ellip = GalfitModelSpec {
            sersic: SersicComponent {
                x0: 23.5,
                y0: 23.5,
                m_tot: 15.0,
                r_e: 6.0,
                n: 2.0,
                q: 0.72,
                pa_deg: 30.0,
            },
            exp_disk: None,
            sky_level: 1.0,
            mag_zeropoint: DEFAULT_MAG_ZEROPOINT,
            psf_fwhm_px: 2.0,
        };
        let data_ellip = render_galfit_model(&true_ellip, width, height);
        let mut init_at_q1 = true_ellip.clone();
        init_at_q1.sersic.q = 1.0;

        let (best_ellip, unc_ellip, _, _) =
            fit_galfit_2d_lm(&data_ellip, width, height, &init_at_q1, 35);
        assert!(
            (best_ellip.sersic.q - 0.72).abs() < 0.05,
            "LM initialized at q=1.0 must escape boundary and recover q~0.72, got {}",
            best_ellip.sersic.q
        );
        assert!(
            unc_ellip.q.is_finite() && unc_ellip.q < 0.1,
            "Uncertainties.q should be small and finite, got {}",
            unc_ellip.q
        );

        // 2. Truly circular galaxy (q = 1.0) fitted from q = 1.0 must NOT produce a zero
        //    Jacobian column or explode uncertainties.q to >= 31,623.
        let true_circ = GalfitModelSpec {
            sersic: SersicComponent {
                q: 1.0,
                ..true_ellip.sersic
            },
            ..true_ellip
        };
        let data_circ = render_galfit_model(&true_circ, width, height);
        let (_, unc_circ, _, _) = fit_galfit_2d_lm(&data_circ, width, height, &true_circ, 15);
        assert!(
            unc_circ.q.is_finite() && unc_circ.q < 1.0,
            "Circular galaxy at q=1.0 must have finite, bounded uncertainty.q, got {}",
            unc_circ.q
        );
    }

    #[test]
    fn perf_b53_galfit_symmetric_psf_and_culled_radial_profile_parity() {
        // 1. Symmetric PSF kernel matches direct -half..=half formula to <= 1e-14
        let fwhm = 2.8;
        let k_opt = build_gaussian_psf_1d(fwhm);
        let sigma = fwhm / (2.0 * (2.0_f64 * 2.0_f64.ln()).sqrt());
        let half = (3.5 * sigma).ceil().clamp(1.0, 18.0) as isize;
        let inv_2s2 = 1.0 / (2.0 * sigma * sigma);
        let mut k_ref = Vec::with_capacity((2 * half + 1) as usize);
        let mut sum = 0.0;
        for dx in -half..=half {
            let v = (-(dx as f64 * dx as f64) * inv_2s2).exp();
            k_ref.push(v);
            sum += v;
        }
        for v in &mut k_ref {
            *v /= sum;
        }
        assert_eq!(k_opt.len(), k_ref.len());
        for (a, b) in k_opt.iter().zip(k_ref.iter()) {
            assert!((a - b).abs() <= 1e-14 * b.abs().max(1.0));
        }

        // 2. Squared-radius culled radial profile matches naive sqrt+sky-subtract loop to <= 1e-12
        let width = 48usize;
        let height = 48usize;
        let x0 = 23.5;
        let y0 = 24.0;
        let sky = 12.5;
        let mut data = vec![0.0_f64; width * height];
        let mut model = vec![0.0_f64; width * height];
        for y in 0..height {
            for x in 0..width {
                let r = ((x as f64 - x0).powi(2) + (y as f64 - y0).powi(2)).sqrt();
                data[y * width + x] = sky + 80.0 * (-r / 6.0).exp();
                model[y * width + x] = sky + 78.0 * (-r / 6.1).exp();
            }
        }
        let prof = compute_radial_profile(&data, &model, width, height, x0, y0, sky, 16);
        assert!(!prof.is_empty());

        let max_r = (width.min(height) as f64) * 0.48;
        let dr = max_r / 16.0;
        let mut ref_d = [0.0_f64; 16];
        let mut ref_m = [0.0_f64; 16];
        let mut ref_c = [0usize; 16];
        for y in 0..height {
            for x in 0..width {
                let r = ((x as f64 - x0).powi(2) + (y as f64 - y0).powi(2)).sqrt();
                let b = (r / dr).floor() as usize;
                if b < 16 {
                    ref_d[b] += data[y * width + x] - sky;
                    ref_m[b] += model[y * width + x] - sky;
                    ref_c[b] += 1;
                }
            }
        }
        for pt in &prof {
            let b = ((pt.r_px / dr) - 0.5).round() as usize;
            let exp_d = ref_d[b] / (ref_c[b] as f64);
            let exp_m = ref_m[b] / (ref_c[b] as f64);
            assert!((pt.data_flux - exp_d).abs() <= 1e-12 * exp_d.abs().max(1.0));
            assert!((pt.model_flux - exp_m).abs() <= 1e-12 * exp_m.abs().max(1.0));
        }
    }

    #[test]
    fn wave104c_galfit_sersic_statmorph_radial_golden_parity() {
        // Verify <= 1e-12 relative parity for n=2/n=4 Sersic fast paths, hoisted sub-pixel offsets,
        // single-pass r20/r50/r80, in-place Gini+M20, and r^2-filtered radial profile.
        let width = 37usize;
        let height = 37usize;
        let zp = DEFAULT_MAG_ZEROPOINT;
        const SUB_OFFSETS: [f64; 5] = [-0.4, -0.2, 0.0, 0.2, 0.4];

        for &n_val in &[0.5_f64, 1.0, 2.0, 4.0, 2.7] {
            let comp = SersicComponent {
                x0: 18.25,
                y0: 17.75,
                m_tot: 15.8,
                r_e: 4.8,
                n: n_val,
                q: 0.64,
                pa_deg: 37.5,
            };
            let mut fast = vec![0.0_f64; width * height];
            add_sersic_component(&mut fast, width, height, &comp, zp);

            // Direct reference evaluation
            let bn = sersic_bn_exact(n_val);
            let f_tot = mag_to_flux(comp.m_tot, zp);
            let ie = sersic_ie_from_flux(f_tot, comp.r_e, n_val, comp.q);
            let (sin_pa, cos_pa) = comp.pa_deg.to_radians().sin_cos();
            let mut max_rel = 0.0_f64;
            for y in 0..height {
                for x in 0..width {
                    let dx = x as f64 - comp.x0;
                    let dy = y as f64 - comp.y0;
                    let r = elliptical_radius(dx, dy, comp.q, sin_pa, cos_pa);
                    let ref_val = if r < 3.5 {
                        let mut acc = 0.0;
                        for &oy in &SUB_OFFSETS {
                            for &ox in &SUB_OFFSETS {
                                let rs = elliptical_radius(dx + ox, dy + oy, comp.q, sin_pa, cos_pa)
                                    .max(1e-4);
                                acc += ie * (-bn * ((rs / comp.r_e).powf(1.0 / n_val) - 1.0))
                                    .max(-700.0)
                                    .exp();
                            }
                        }
                        acc / 25.0
                    } else {
                        ie * (-bn * ((r / comp.r_e).powf(1.0 / n_val) - 1.0))
                            .max(-700.0)
                            .exp()
                    };
                    let got = fast[y * width + x];
                    let rel = (got - ref_val).abs() / ref_val.abs().max(1e-12);
                    max_rel = max_rel.max(rel);
                }
            }
            assert!(
                max_rel <= 1e-12,
                "Sersic n={n_val} parity exceeded 1e-12: max_rel={max_rel:.3e}"
            );
        }

        // Verify statmorph & radial profile parity on a rendered two-component model
        let spec = GalfitModelSpec {
            sersic: SersicComponent {
                x0: 18.3,
                y0: 18.1,
                m_tot: 15.5,
                r_e: 4.2,
                n: 4.0,
                q: 0.72,
                pa_deg: 42.0,
            },
            exp_disk: Some(ExpDiskComponent {
                x0: 18.3,
                y0: 18.1,
                m_tot: 16.0,
                r_s: 6.5,
                q: 0.58,
                pa_deg: 42.0,
            }),
            sky_level: 2.5,
            mag_zeropoint: zp,
            psf_fwhm_px: 2.1,
        };
        let img = render_galfit_model(&spec, width, height);
        let diag = compute_statmorph_diagnostics(&img, width, height, Some(spec.sky_level));
        assert!(diag.r20_px > 0.25 && diag.r_half_px >= diag.r20_px && diag.r80_px >= diag.r_half_px);
        assert!(diag.gini > 0.3 && diag.gini <= 1.0);
        assert!(diag.m20.is_finite() && diag.m20 < -0.5);
        assert!(diag.asymmetry_a.is_finite() && diag.asymmetry_a < 0.1);

        // Radial profile parity vs direct bin scan
        let prof = compute_radial_profile(&img, &img, width, height, 18.3, 18.1, spec.sky_level, 16);
        let max_r = (width.min(height) as f64) * 0.48;
        let dr = max_r / 16.0;
        let mut ref_sum = [0.0_f64; 16];
        let mut ref_cnt = [0usize; 16];
        for y in 0..height {
            for x in 0..width {
                let r = ((x as f64 - 18.3).powi(2) + (y as f64 - 18.1).powi(2)).sqrt();
                let b = (r / dr).floor() as usize;
                if b < 16 {
                    ref_sum[b] += img[y * width + x] - spec.sky_level;
                    ref_cnt[b] += 1;
                }
            }
        }
        let mut p_idx = 0usize;
        for b in 0..16 {
            if ref_cnt[b] > 0 {
                let ref_df = ref_sum[b] / (ref_cnt[b] as f64);
                let rel = (prof[p_idx].data_flux - ref_df).abs() / ref_df.abs().max(1e-12);
                assert!(rel <= 1e-12, "radial profile bin {b} rel={rel:.3e}");
                p_idx += 1;
            }
        }
        assert_eq!(p_idx, prof.len());
    }

    #[cfg(unix)]
    #[test]
    fn galfit_exe_env_override_discovers_binary_and_rejects_missing_path() {
        use std::os::unix::fs::PermissionsExt;

        struct EnvReset(Option<std::ffi::OsString>);
        impl Drop for EnvReset {
            fn drop(&mut self) {
                match self.0.as_ref() {
                    Some(v) => std::env::set_var("GALFIT_EXE", v),
                    None => std::env::remove_var("GALFIT_EXE"),
                }
            }
        }
        let _guard = EnvReset(std::env::var_os("GALFIT_EXE"));

        let tmp = std::env::temp_dir().join(format!(
            "cgs-galfit-exe-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let fake_bin = tmp.join("galfit_custom");
        std::fs::write(&fake_bin, "#!/bin/sh\necho 'GALFIT 3.0.5'\n").unwrap();
        std::fs::set_permissions(&fake_bin, std::fs::Permissions::from_mode(0o755)).unwrap();

        std::env::set_var("GALFIT_EXE", &fake_bin);
        let status = detect_external_galfit_bridge_with_python(Some("/nonexistent/python"));
        assert!(status.galfit_available);
        assert_eq!(status.galfit_path.as_deref(), Some("galfit_custom"));
        assert!(
            !status.galfit_path.as_deref().unwrap_or("").contains('/'),
            "galfit_path must be path-free"
        );

        let missing = tmp.join("missing_galfit");
        std::env::set_var("GALFIT_EXE", &missing);
        let status_missing = detect_external_galfit_bridge_with_python(Some("/nonexistent/python"));
        if !has_executable_in_path("galfit") {
            assert!(!status_missing.galfit_available);
            assert!(status_missing.galfit_path.is_none());
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn execute_local_galfit_binary_writes_valid_fits_parses_galfit01_and_enforces_timeout() {
        use std::os::unix::fs::PermissionsExt;

        let mock_dir =
            crate::subprocess_probe::IsolatedTempDir::create("cgs_galfit_mock_bin").unwrap();
        let ok_bin = mock_dir.path().join("galfit");
        std::fs::write(
            &ok_bin,
            r#"#!/bin/sh
set -e
test "$1" = "galfit.feedme"
test -f galfit.feedme
test -f halosight_cutout.fits
test -f halosight_psf.fits
head -c 9 halosight_cutout.fits | grep -q "SIMPLE  ="
echo "GALFIT Version 3.0.5"
cat > galfit.01 <<'EOF'
#  Input menu file: galfit.feedme
#  Chi^2/nu = 1.073,  Chi^2 = 4390.1,  Ndof = 4091
0) sersic
1) 33.2500 32.7500 1 1
3) 14.8500 1
4) 9.4200 1
5) 1.3800 1
9) 0.6200 1
10) 41.5000 1
0) sky
1) 2.1500 1
EOF
"#,
        )
        .unwrap();
        std::fs::set_permissions(&ok_bin, std::fs::Permissions::from_mode(0o755)).unwrap();

        let req = GalfitToolkitRequest {
            preset: Some("exp_disk_n1".to_string()),
            image: None,
            width: None,
            height: None,
            psf_fwhm_px: None,
            mag_zeropoint: None,
            plate_scale_arcsec: None,
            snr: None,
            seed: None,
            include_exp_disk: None,
            initial_sersic: None,
            initial_exp_disk: None,
            max_iter: None,
            object_name: None,
        };
        let mut resp = run_galfit_toolkit(&req).unwrap();
        let report = execute_local_galfit_binary(
            &ok_bin,
            &mut resp,
            None,
            std::time::Duration::from_secs(5),
        )
        .expect("mock compiled galfit should succeed");
        assert_eq!(report.binary_label, "galfit");
        assert_eq!(report.version.as_deref(), Some("3.0.5"));
        assert_eq!(report.parsed_components, 2);
        assert!((resp.fit_stats.reduced_chi2 - 1.073).abs() < 1e-6);
        // 1-indexed FITS (33.25, 32.75) -> 0-indexed (32.25, 31.75)
        assert!((resp.fitted_model.sersic.x0 - 32.25).abs() < 1e-6);
        assert!((resp.fitted_model.sersic.y0 - 31.75).abs() < 1e-6);
        assert!((resp.fitted_model.sersic.m_tot - 14.85).abs() < 1e-6);
        assert!((resp.fitted_model.sersic.r_e - 9.42).abs() < 1e-6);
        assert!((resp.fitted_model.sersic.n - 1.38).abs() < 1e-6);
        assert!((resp.fitted_model.sersic.q - 0.62).abs() < 1e-6);
        assert!((resp.fitted_model.sky_level - 2.15).abs() < 1e-6);

        // Verify timeout enforcement
        let hang_bin = mock_dir.path().join("galfit_hang");
        std::fs::write(&hang_bin, "#!/bin/sh\nsleep 10\n").unwrap();
        std::fs::set_permissions(&hang_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut resp_hang = run_galfit_toolkit(&req).unwrap();
        let err = execute_local_galfit_binary(
            &hang_bin,
            &mut resp_hang,
            None,
            std::time::Duration::from_millis(200),
        )
        .expect_err("hung galfit must time out");
        assert!(err.contains("timed out"));
    }
}
