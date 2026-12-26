//! Wave 56C: Spatially Resolved Stellar Population Synthesis (SPS), Lick Spectral Indices &
//! Multi-Telescope Mock Imaging Studio (JWST NIRCam / HST WFC3 / Rubin LSST / Roman WFI).
//!
//! Pure-Rust, zero-external-C-dependency astrophysics engine computing:
//! 1. Parametric Simple Stellar Population (SPS) optical/NIR spectral library (`3200–10000 Å`,
//!    plus broadband UV–MIR SED continuation `0.12–6.0 μm`) as a function of stellar age
//!    $t \in [1\,\mathrm{Myr}, 13.5\,\mathrm{Gyr}]$ and metallicity
//!    $[\mathrm{Fe}/\mathrm{H}] \in [-2.0, +0.4]$, with Charlot & Fall (2000) two-component
//!    birth-cloud ($t \le 10\,\mathrm{Myr}$, $\tau_V^{\rm BC}$) + diffuse ISM ($\tau_V^{\rm ISM}$)
//!    dust attenuation.
//! 2. Exact Balogh et al. (1999) narrow $D_n(4000) = \bar{F}_\nu(4000\text{--}4100) /
//!    \bar{F}_\nu(3850\text{--}3950)$, Worthey & Ottaviani (1997) $\mathrm{H}\delta_A$,
//!    Worthey et al. (1994) $\mathrm{H}\beta$, $\mathrm{Mg}\,b$, $\mathrm{Fe}5270$,
//!    $\mathrm{Fe}5335$, and Thomas et al. (2003) $[\mathrm{MgFe}]'$ indices.
//! 3. Spatially resolved multi-telescope broadband mock imaging for `PartType4` stars (or 4
//!    calibrated galaxy presets) through JWST NIRCam (`F090W/F200W/F444W`), HST WFC3/ACS
//!    (`F435W/F814W/F160W`), Rubin LSST (`g/r/i`), and Roman WFI (`F106/F158/F213`), with
//!    flux-conserving 2D separable Gaussian PSF convolution, deterministic sky + shot/read
//!    noise, Lupton et al. (2004) asinh RGB synthesis, half-light radius $R_e$, and radial
//!    age / $[\mathrm{Fe}/\mathrm{H}]$ / $D_n(4000)$ gradients.
//! 4. Digitized MaNGA / CALIFA / SAMI Kauffmann+03 $D_n(4000)\text{--}\mathrm{H}\delta_A$
//!    benchmarks and radial gradient tracks, plus RFC-4180 CSV, ApJ `deluxetable*` LaTeX,
//!    and ADS BibTeX exporters.

use crate::snapshot::GasSnapshot;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::time::Instant;

const C_CGS: f64 = 2.997_924_58e10; // cm/s
const H_PLANCK_CGS: f64 = 6.626_070_15e-27; // erg s
const K_BOLTZ_CGS: f64 = 1.380_649e-16; // erg/K
const L_SUN_CGS: f64 = 3.828e33; // erg/s
const MPC_CM: f64 = 3.085_677_581e24; // cm/Mpc
const AB_ZP_CGS: f64 = 3.631e-20; // erg s^-1 cm^-2 Hz^-1 (3631 Jy)
const ARCSEC_PER_RAD: f64 = 206_264.806_247;

/// Charlot & Fall (2000) birth-cloud dispersal timescale [Gyr] (10 Myr).
pub const CF00_BIRTH_CLOUD_GYR: f64 = 0.010;
/// Default Charlot & Fall (2000) attenuation power-law exponent $n = 0.7$.
pub const CF00_DEFAULT_POWER_N: f64 = 0.70;
/// Default optical spectrum wavelength start [Angstrom].
pub const SPS_WAVE_MIN_A: f64 = 3200.0;
/// Default optical spectrum wavelength end [Angstrom].
pub const SPS_WAVE_MAX_A: f64 = 10000.0;

// ---------------------------------------------------------------------------
// Cosmology (Planck18 flat LCDM, self-contained & fast)
// ---------------------------------------------------------------------------

/// Planck18 luminosity distance $D_L(z)$ [Mpc] (delegated to `cosmology::PLANCK18`).
pub fn sps_luminosity_distance_mpc(z: f64) -> f64 {
    crate::cosmology::planck18_luminosity_distance_mpc(z.max(1e-4))
}

/// Planck18 angular scale [kpc/arcsec] at redshift $z$.
pub fn sps_kpc_per_arcsec(z: f64) -> f64 {
    let z = z.max(1e-4);
    let dl_mpc = sps_luminosity_distance_mpc(z);
    let da_kpc = (dl_mpc * 1000.0) / ((1.0 + z) * (1.0 + z));
    da_kpc / ARCSEC_PER_RAD
}

// ---------------------------------------------------------------------------
// Enums & Specs
// ---------------------------------------------------------------------------

/// Supported multi-telescope mock imaging observatories.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TelescopeId {
    JwstNircam,
    HstWfc3,
    RubinLsst,
    RomanWfi,
}

impl TelescopeId {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "jwst" | "jwst_nircam" | "nircam" => Some(Self::JwstNircam),
            "hst" | "hst_wfc3" | "wfc3" | "acs" => Some(Self::HstWfc3),
            "lsst" | "rubin" | "rubin_lsst" => Some(Self::RubinLsst),
            "roman" | "roman_wfi" | "wfi" => Some(Self::RomanWfi),
            _ => None,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::JwstNircam => "jwst_nircam",
            Self::HstWfc3 => "hst_wfc3",
            Self::RubinLsst => "rubin_lsst",
            Self::RomanWfi => "roman_wfi",
        }
    }

    pub fn spec(self) -> TelescopeSpec {
        match self {
            Self::JwstNircam => TelescopeSpec {
                id: "jwst_nircam".to_string(),
                name: "JWST NIRCam".to_string(),
                aperture_m: 6.5,
                psf_fwhm_arcsec: 0.065,
                pixel_scale_arcsec: 0.031,
                sky_sb_mag_arcsec2: 23.2,
                default_mu_lim: 28.5,
                default_exposure_s: 3600.0,
                filters: [
                    FilterBandSpec {
                        name: "F090W".to_string(),
                        lambda_eff_um: 0.902,
                        width_um: 0.194,
                        channel: "blue".to_string(),
                    },
                    FilterBandSpec {
                        name: "F200W".to_string(),
                        lambda_eff_um: 1.989,
                        width_um: 0.457,
                        channel: "green".to_string(),
                    },
                    FilterBandSpec {
                        name: "F444W".to_string(),
                        lambda_eff_um: 4.408,
                        width_um: 1.024,
                        channel: "red".to_string(),
                    },
                ],
                citation: "Rieke et al. (2023, PASP, 135, 028001)".to_string(),
            },
            Self::HstWfc3 => TelescopeSpec {
                id: "hst_wfc3".to_string(),
                name: "HST WFC3 / ACS".to_string(),
                aperture_m: 2.4,
                psf_fwhm_arcsec: 0.130,
                pixel_scale_arcsec: 0.060,
                sky_sb_mag_arcsec2: 22.4,
                default_mu_lim: 27.2,
                default_exposure_s: 2400.0,
                filters: [
                    FilterBandSpec {
                        name: "F435W".to_string(),
                        lambda_eff_um: 0.433,
                        width_um: 0.094,
                        channel: "blue".to_string(),
                    },
                    FilterBandSpec {
                        name: "F814W".to_string(),
                        lambda_eff_um: 0.806,
                        width_um: 0.251,
                        channel: "green".to_string(),
                    },
                    FilterBandSpec {
                        name: "F160W".to_string(),
                        lambda_eff_um: 1.537,
                        width_um: 0.268,
                        channel: "red".to_string(),
                    },
                ],
                citation: "Dressel (2022, WFC3 Instrument Handbook)".to_string(),
            },
            Self::RubinLsst => TelescopeSpec {
                id: "rubin_lsst".to_string(),
                name: "Rubin LSST".to_string(),
                aperture_m: 6.42,
                psf_fwhm_arcsec: 0.700,
                pixel_scale_arcsec: 0.200,
                sky_sb_mag_arcsec2: 21.2,
                default_mu_lim: 27.5,
                default_exposure_s: 1200.0,
                filters: [
                    FilterBandSpec {
                        name: "g".to_string(),
                        lambda_eff_um: 0.477,
                        width_um: 0.138,
                        channel: "blue".to_string(),
                    },
                    FilterBandSpec {
                        name: "r".to_string(),
                        lambda_eff_um: 0.623,
                        width_um: 0.137,
                        channel: "green".to_string(),
                    },
                    FilterBandSpec {
                        name: "i".to_string(),
                        lambda_eff_um: 0.762,
                        width_um: 0.153,
                        channel: "red".to_string(),
                    },
                ],
                citation: "Ivezic et al. (2019, ApJ, 873, 111)".to_string(),
            },
            Self::RomanWfi => TelescopeSpec {
                id: "roman_wfi".to_string(),
                name: "Roman WFI".to_string(),
                aperture_m: 2.36,
                psf_fwhm_arcsec: 0.110,
                pixel_scale_arcsec: 0.110,
                sky_sb_mag_arcsec2: 22.8,
                default_mu_lim: 27.8,
                default_exposure_s: 2000.0,
                filters: [
                    FilterBandSpec {
                        name: "F106".to_string(),
                        lambda_eff_um: 1.060,
                        width_um: 0.260,
                        channel: "blue".to_string(),
                    },
                    FilterBandSpec {
                        name: "F158".to_string(),
                        lambda_eff_um: 1.580,
                        width_um: 0.390,
                        channel: "green".to_string(),
                    },
                    FilterBandSpec {
                        name: "F213".to_string(),
                        lambda_eff_um: 2.125,
                        width_um: 0.350,
                        channel: "red".to_string(),
                    },
                ],
                citation: "Spergel et al. (2015, arXiv:1503.03757)".to_string(),
            },
        }
    }

    pub fn all() -> [Self; 4] {
        [
            Self::JwstNircam,
            Self::HstWfc3,
            Self::RubinLsst,
            Self::RomanWfi,
        ]
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FilterBandSpec {
    pub name: String,
    pub lambda_eff_um: f64,
    pub width_um: f64,
    pub channel: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelescopeSpec {
    pub id: String,
    pub name: String,
    pub aperture_m: f64,
    pub psf_fwhm_arcsec: f64,
    pub pixel_scale_arcsec: f64,
    pub sky_sb_mag_arcsec2: f64,
    pub default_mu_lim: f64,
    pub default_exposure_s: f64,
    pub filters: [FilterBandSpec; 3],
    pub citation: String,
}

/// Calibrated galaxy presets + active snapshot mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpsGalaxyPreset {
    Fire2Spiral,
    Tng50Elliptical,
    JwstHighzClumpy,
    PostStarburstEa,
    ActiveSnapshot,
}

impl SpsGalaxyPreset {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "fire2_spiral" | "fire2" | "spiral" | "star_forming_spiral" => Some(Self::Fire2Spiral),
            "tng50_elliptical" | "tng50" | "elliptical" | "quenched" => {
                Some(Self::Tng50Elliptical)
            }
            "jwst_highz_clumpy" | "highz" | "clumpy" | "jwst_clumpy" => {
                Some(Self::JwstHighzClumpy)
            }
            "post_starburst_ea" | "post_starburst" | "ea" | "psb" => Some(Self::PostStarburstEa),
            "active" | "active_snapshot" | "snapshot" => Some(Self::ActiveSnapshot),
            _ => None,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::Fire2Spiral => "fire2_spiral",
            Self::Tng50Elliptical => "tng50_elliptical",
            Self::JwstHighzClumpy => "jwst_highz_clumpy",
            Self::PostStarburstEa => "post_starburst_ea",
            Self::ActiveSnapshot => "active",
        }
    }

    pub fn spec(self) -> SpsPresetSpec {
        match self {
            Self::Fire2Spiral => SpsPresetSpec {
                id: "fire2_spiral".to_string(),
                label: "Model: FIRE-2 Star-Forming Spiral (z = 0.05)".to_string(),
                default_redshift: 0.05,
                default_telescope: "rubin_lsst".to_string(),
                default_tau_v_ism: 0.45,
                default_tau_v_bc: 0.90,
                log10_mstar_msun: 10.65,
                half_extent_kpc: 16.0,
                description: "Grand-design late-type spiral with golden old bulge, dusty star-forming spiral arms, and negative radial age & metallicity gradients.".to_string(),
            },
            Self::Tng50Elliptical => SpsPresetSpec {
                id: "tng50_elliptical".to_string(),
                label: "Model: TNG50 Quenched Elliptical (z = 0.10)".to_string(),
                default_redshift: 0.10,
                default_telescope: "hst_wfc3".to_string(),
                default_tau_v_ism: 0.12,
                default_tau_v_bc: 0.20,
                log10_mstar_msun: 11.25,
                half_extent_kpc: 20.0,
                description: "Massive quiescent early-type galaxy with de Vaucouleurs light profile, old alpha-enhanced core (10.5 Gyr), high Dn(4000) ~ 1.92, and steep [Fe/H] gradient.".to_string(),
            },
            Self::JwstHighzClumpy => SpsPresetSpec {
                id: "jwst_highz_clumpy".to_string(),
                label: "Model: JWST High-z Clumpy Disk (z = 2.50)".to_string(),
                default_redshift: 2.50,
                default_telescope: "jwst_nircam".to_string(),
                default_tau_v_ism: 0.65,
                default_tau_v_bc: 1.35,
                log10_mstar_msun: 9.95,
                half_extent_kpc: 8.5,
                description: "Cosmic-noon turbulent disk with giant 10^8 Msun star-forming clumps, young stellar ages (~120 Myr), sub-solar [Fe/H] ~ -0.75, and strong rest-optical nebular emission.".to_string(),
            },
            Self::PostStarburstEa => SpsPresetSpec {
                id: "post_starburst_ea".to_string(),
                label: "Model: Post-Starburst E+A Galaxy (z = 0.30)".to_string(),
                default_redshift: 0.30,
                default_telescope: "roman_wfi".to_string(),
                default_tau_v_ism: 0.28,
                default_tau_v_bc: 0.45,
                log10_mstar_msun: 10.55,
                half_extent_kpc: 14.0,
                description: "Recently quenched merger remnant hosting a compact central 0.45 Gyr A-star starburst atop an 8 Gyr old envelope: strong H-delta_A (~7 A) with intermediate Dn(4000) (~1.42).".to_string(),
            },
            Self::ActiveSnapshot => SpsPresetSpec {
                id: "active".to_string(),
                label: "Active Snapshot PartType4 Stars".to_string(),
                default_redshift: 0.05,
                default_telescope: "jwst_nircam".to_string(),
                default_tau_v_ism: 0.40,
                default_tau_v_bc: 0.80,
                log10_mstar_msun: 10.60,
                half_extent_kpc: 16.0,
                description: "Direct forward-modeling of loaded simulation PartType4 star particles and PartType0 gas dust columns.".to_string(),
            },
        }
    }

    pub fn calibrated_presets() -> [Self; 4] {
        [
            Self::Fire2Spiral,
            Self::Tng50Elliptical,
            Self::JwstHighzClumpy,
            Self::PostStarburstEa,
        ]
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpsPresetSpec {
    pub id: String,
    pub label: String,
    pub default_redshift: f64,
    pub default_telescope: String,
    pub default_tau_v_ism: f64,
    pub default_tau_v_bc: f64,
    pub log10_mstar_msun: f64,
    pub half_extent_kpc: f64,
    pub description: String,
}

// ---------------------------------------------------------------------------
// Deterministic SplitMix64 PRNG
// ---------------------------------------------------------------------------

struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self { state: seed }
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    #[inline]
    fn uniform(&mut self) -> f64 {
        let bits = self.next_u64() >> 11;
        (bits as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    #[inline]
    fn normal(&mut self) -> f64 {
        let u1 = self.uniform().clamp(1e-12, 1.0 - 1e-12);
        let u2 = self.uniform();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

// ---------------------------------------------------------------------------
// Charlot & Fall (2000) Two-Component Dust Attenuation Screen
// ---------------------------------------------------------------------------

/// Compute Charlot & Fall (2000) optical depth $\tau(\lambda)$ at rest wavelength $\lambda$ [Å]
/// for a stellar population of age `age_gyr` [Gyr].
///
/// Stars younger than `CF00_BIRTH_CLOUD_GYR` (10 Myr) experience both the birth-cloud
/// optical depth `tau_v_bc` and the diffuse ISM optical depth `tau_v_ism`; older stars
/// experience only `tau_v_ism`. Both scale as $(\lambda / 5500\,\text{\AA})^{-n}$.
#[inline]
pub fn charlot_fall_tau(
    wavelength_a: f64,
    age_gyr: f64,
    tau_v_ism: f64,
    tau_v_bc: f64,
    power_n: f64,
) -> f64 {
    let lam = wavelength_a.max(912.0);
    let tau_ism = tau_v_ism.max(0.0);
    let tau_bc = if age_gyr <= CF00_BIRTH_CLOUD_GYR {
        tau_v_bc.max(0.0)
    } else {
        0.0
    };
    let n = power_n.clamp(0.2, 1.5);
    (tau_ism + tau_bc) * (lam / 5500.0).powf(-n)
}

/// Charlot & Fall (2000) flux transmission factor $\exp(-\tau(\lambda)) \in (0, 1]$.
#[inline]
pub fn charlot_fall_transmission(
    wavelength_a: f64,
    age_gyr: f64,
    tau_v_ism: f64,
    tau_v_bc: f64,
    power_n: f64,
) -> f64 {
    (-charlot_fall_tau(wavelength_a, age_gyr, tau_v_ism, tau_v_bc, power_n)).exp()
}

// ---------------------------------------------------------------------------
// Parametric Simple Stellar Population (SPS) Spectral Library (BC03 / MILES calibrated)
// ---------------------------------------------------------------------------

/// Precomputed temperature-dependent constants for `planck_flambda_rel`, avoiding
/// redundant reference-wavelength evaluations on every wavelength sample.
#[derive(Clone, Copy)]
struct PlanckTempCache {
    hc_over_kt_cm: f64,
    inv_ref_val: f64,
}

impl PlanckTempCache {
    #[inline]
    fn new(temp_k: f64) -> Self {
        let t = temp_k.max(1500.0);
        let hc_over_kt_cm = (H_PLANCK_CGS * C_CGS) / (K_BOLTZ_CGS * t);
        let lam_ref = 5500e-8_f64;
        let x_ref = hc_over_kt_cm / lam_ref;
        let lam_ref2 = lam_ref * lam_ref;
        let lam_ref5 = lam_ref2 * lam_ref2 * lam_ref;
        let inv_ref_val = lam_ref5 * x_ref.exp_m1().max(1e-30);
        Self {
            hc_over_kt_cm,
            inv_ref_val,
        }
    }

    #[inline]
    fn eval(&self, lam_a: f64) -> f64 {
        let lam_cm = lam_a * 1e-8;
        let inv_lam_cm = 1.0 / lam_cm;
        let inv_lam2 = inv_lam_cm * inv_lam_cm;
        let inv_lam5 = inv_lam2 * inv_lam2 * inv_lam_cm;
        self.eval_precomp(inv_lam_cm, inv_lam5)
    }

    #[inline]
    fn eval_precomp(&self, inv_lam_cm: f64, inv_lam5: f64) -> f64 {
        let x = self.hc_over_kt_cm * inv_lam_cm;
        if x > 200.0 {
            return 0.0;
        }
        let denom = x.exp_m1();
        if !denom.is_finite() || denom <= 0.0 {
            return 0.0;
        }
        ((self.inv_ref_val * inv_lam5) / denom).max(1e-30)
    }
}

#[inline]
fn gaussian_inv_sigma(lam: f64, center: f64, inv_sigma: f64) -> f64 {
    let d = (lam - center) * inv_sigma;
    if d.abs() >= 9.0 {
        return 0.0;
    }
    (-0.5 * d * d).exp()
}

/// Mass-to-light ratio $M/L_V$ from precomputed `log_t = age_gyr.clamp(0.001, 13.5).log10()`.
#[inline]
fn ssp_mass_to_light_v_from_log_t(log_t: f64, fe_h: f64) -> f64 {
    let z = fe_h.clamp(-2.0, 0.4);
    // At 10 Myr: M/L_V ~ 0.03; at 100 Myr: ~0.16; at 1 Gyr: ~0.75; at 10 Gyr: ~4.2
    let log_ml = -0.12 + 0.74 * log_t + 0.035 * log_t * log_t + 0.24 * z;
    (log_ml * std::f64::consts::LN_10).exp().clamp(0.015, 12.0)
}

/// Mass-to-light ratio $M/L_V$ [$(M_\odot / L_\odot)$] as a function of age [Gyr] & $[\mathrm{Fe}/\mathrm{H}]$
/// calibrated to Chabrier IMF BC03/FSPS tables.
#[inline]
pub fn ssp_mass_to_light_v(age_gyr: f64, fe_h: f64) -> f64 {
    let t = age_gyr.clamp(0.001, 13.5);
    ssp_mass_to_light_v_from_log_t(t.log10(), fe_h)
}

/// Evaluate rest-frame SSP specific luminosity $L_\lambda(\lambda)$ in
/// $L_\odot\,\text{\AA}^{-1}\,M_\odot^{-1}$ on an arbitrary wavelength grid (`1200–60000 Å`).
///
/// Captures:
/// - Smoothly evolving effective continuum temperature + red giant branch NIR bump
/// - Monotonic 4000 Å Balmer + metal line-blanketing break ($D_n(4000) \approx 1.04$ at 10 Myr
///   to $\approx 1.98$ at 10 Gyr for solar metallicity)
/// - Ca II H&K (3934, 3969 Å), H$\delta$ (4102 Å, peaking in A-stars at 0.3–0.6 Gyr),
///   G-band (4304 Å), H$\gamma$ (4341 Å), H$\beta$ (4861 Å), Mg $b$ (5175 Å),
///   Fe5270 (5270 Å), Fe5335 (5335 Å), Na D (5893 Å), H$\alpha$ (6563 Å), and Ca II triplet
/// - Young ($t < 15\,\mathrm{Myr}$) nebular emission in $[\mathrm{O\,II}]\,3727$, $\mathrm{H}\delta$,
///   $\mathrm{H}\beta$, $[\mathrm{O\,III}]\,5007$, $\mathrm{H}\alpha$, $[\mathrm{N\,II}]\,6584$.
///
/// Internal implementation writing into a caller-provided buffer.
fn ssp_spectrum_flambda_into(
    wavelengths_a: &[f64],
    age_gyr: f64,
    fe_h: f64,
    include_nebular: bool,
    out: &mut [f64],
) {
    debug_assert_eq!(wavelengths_a.len(), out.len());
    let t = age_gyr.clamp(0.001, 13.5);
    let z = fe_h.clamp(-2.0, 0.4);
    let log_t = t.log10(); // -3.0 (1 Myr) to +1.13 (13.5 Gyr)
    let age_frac = ((log_t + 3.0) / 4.13).clamp(0.0, 1.0); // 0 at 1 Myr, 1 at 13.5 Gyr

    // 1. Hot main-sequence + cool giant two-component blackbody continuum
    let t_hot = 10.0_f64.powf(4.42 - 0.62 * age_frac - 0.045 * z); // ~26000 K -> ~5900 K
    let t_cool = (4100.0 - 480.0 * z).clamp(3200.0, 5000.0);
    // Red giant / AGB NIR weight increases strongly for t > 0.05 Gyr
    let w_cool = (0.04 + 0.56 * age_frac.powf(1.35) * (1.0 + 0.14 * z)).clamp(0.02, 0.78);
    let w_hot = 1.0 - w_cool;

    // 2. 4000 A Balmer + metal line-blanketing break (monotonically increasing with age & [Fe/H])
    // Target F_nu(4050)/F_nu(3900): ~1.04 at 10 Myr, ~1.20 at 100 Myr, ~1.48 at 1 Gyr, ~1.96 at 10 Gyr
    let break_age = ((log_t + 2.55) / 3.65).clamp(0.0, 1.12);
    let break_z = (1.0 + 0.18 * z).clamp(0.62, 1.18);
    let break_step = (0.02 + 0.48 * break_age.powf(1.30) * break_z).clamp(0.01, 0.58);
    let uv_blanketing = (0.04 + 0.28 * age_frac * (1.0 + 0.22 * z)).clamp(0.02, 0.45);

    // 3. Stellar absorption line equivalent-width drivers
    // A-star Balmer absorption peaks around log_t = -0.45 (~0.35 Gyr)
    let a_star_bump = (-0.5 * ((log_t + 0.42) / 0.52).powi(2)).exp();
    let balmer_old = (0.14 + 0.10 * (1.0 - age_frac)).max(0.08);
    let hdelta_depth = (0.12 * balmer_old + 0.46 * a_star_bump * (1.0 - 0.08 * z)).clamp(0.02, 0.58);
    let hgamma_depth = 0.88 * hdelta_depth;
    let hbeta_depth = (0.10 + 0.38 * a_star_bump + 0.04 * (1.0 - age_frac)).clamp(0.04, 0.52);
    let halpha_abs_depth = 0.65 * hbeta_depth;

    // Metal lines (Ca II H&K, G-band, Mg b, Fe5270, Fe5335, Na D) grow with age & [Fe/H]
    let z_lin = 10.0_f64.powf(0.45 * z).clamp(0.15, 1.65);
    let metal_age = ((log_t + 2.0) / 3.1).clamp(0.02, 1.05).powf(0.85);
    let metal_strength = (metal_age * z_lin).clamp(0.02, 1.75);

    let ca_hk_depth = (0.40 * metal_strength).clamp(0.02, 0.68);
    let ca_h_depth = ca_hk_depth * 0.92 + hdelta_depth * 0.35;
    let gband_depth = (0.28 * metal_strength * age_frac.sqrt()).clamp(0.01, 0.45);
    let mgb_depth = (0.24 * metal_strength).clamp(0.015, 0.42);
    let fe5270_depth = (0.17 * metal_strength).clamp(0.01, 0.32);
    let fe5335_depth = (0.15 * metal_strength).clamp(0.01, 0.29);
    let nad_depth = (0.20 * metal_strength).clamp(0.01, 0.38);
    let cat_depth = (0.22 * metal_strength).clamp(0.02, 0.36);

    // 4. Young-star nebular emission (t < 15 Myr, exponentially decaying with ionizing photon rate)
    let neb_weight = if include_nebular && t < 0.030 {
        (-t / 0.0055).exp()
    } else {
        0.0
    };
    let has_neb = neb_weight > 1e-4;
    let oiii_z_boost = (1.0 - 0.35 * z).clamp(0.35, 1.65);
    let oii_coeff = 0.85 * neb_weight * oiii_z_boost;
    let hd_em_coeff = 0.35 * neb_weight;
    let hb_em_coeff = 1.25 * neb_weight;
    let oiii_coeff = 2.10 * neb_weight * oiii_z_boost;
    let ha_em_coeff = 3.60 * neb_weight;
    let nii_coeff = 0.85 * neb_weight * (1.0 + 0.3 * z).clamp(0.3, 1.6);

    // 5. Luminosity normalization at V-band (5500 A) per solar mass
    // Solar V-band specific luminosity per Angstrom: L_V_sun / dlam_V ~ 1 / 880 L_sun/A
    let ml_v = ssp_mass_to_light_v(t, z);
    let l_5500_per_msun = (1.0 / (880.0 * ml_v)).max(1e-8);

    // Precompute Planck temperature caches and loop-invariant continuum parameters
    let planck_hot = PlanckTempCache::new(t_hot);
    let planck_cool = PlanckTempCache::new(t_cool);
    let cont_5500 = w_hot * planck_hot.eval(5500.0) + w_cool * planck_cool.eval(5500.0);
    let inv_cont_5500 = 1.0 / cont_5500.max(1e-30);
    let w_hot_norm = w_hot * inv_cont_5500;
    let w_cool_norm = w_cool * inv_cont_5500;
    let balmer_jump = (0.12 + 0.30 * a_star_bump + 0.14 * uv_blanketing).clamp(0.05, 0.62);

    const INV_42: f64 = 1.0 / 42.0;
    const INV_35: f64 = 1.0 / 35.0;
    const INV_1800: f64 = 1.0 / 1800.0;

    for (dst, &lam) in out.iter_mut().zip(wavelengths_a.iter()) {
        let lam_c = lam.clamp(1200.0, 60000.0);
        let inv_lam_cm = 1.0 / (lam_c * 1e-8);
        let inv_lam2 = inv_lam_cm * inv_lam_cm;
        let inv_lam5 = inv_lam2 * inv_lam2 * inv_lam_cm;
        let mut fl = w_hot_norm * planck_hot.eval_precomp(inv_lam_cm, inv_lam5)
            + w_cool_norm * planck_cool.eval_precomp(inv_lam_cm, inv_lam5);

        // Smooth 4000 A break transition centered at 3985 A (width 42 A);
        // gated beyond +/-40 sigma where exp(-40) < 4.3e-18 << f64::EPSILON.
        if lam_c <= 5665.0 {
            let s4000 = if lam_c < 2305.0 {
                1.0
            } else {
                1.0 / (1.0 + ((lam_c - 3985.0) * INV_42).exp())
            };
            fl *= 1.0 - break_step * s4000;
        }

        // Balmer jump at 3646 A (strongest in A/B stars); gated beyond +/-40 sigma.
        if lam_c <= 5046.0 {
            let s3646 = if lam_c < 2246.0 {
                1.0
            } else {
                1.0 / (1.0 + ((lam_c - 3646.0) * INV_35).exp())
            };
            fl *= 1.0 - balmer_jump * s3646;
        }

        // Metal UV line blanketing shortward of 3500 A
        if lam_c < 3800.0 {
            let blank = ((3800.0 - lam_c) * INV_1800).clamp(0.0, 1.0);
            fl *= (1.0 - uv_blanketing * blank).max(0.08);
        }

        // Absorption features (multiplicative depression, gated at 9-sigma where exp(-40.5) < eps)
        let mut abs_sum = 0.0;
        if (3850.0..=6700.0).contains(&lam_c) {
            if lam_c <= 4600.0 {
                // Ca II K & H
                abs_sum += ca_hk_depth * gaussian_inv_sigma(lam_c, 3933.7, 1.0 / 7.2);
                abs_sum += ca_h_depth * gaussian_inv_sigma(lam_c, 3968.5, 1.0 / 7.6);
                // H-delta (broad Stark wings + narrow core for realistic Hdelta_A EW)
                abs_sum += hdelta_depth
                    * (0.68 * gaussian_inv_sigma(lam_c, 4101.7, 1.0 / 8.5)
                        + 0.32 * gaussian_inv_sigma(lam_c, 4101.7, 1.0 / 17.5));
                // G-band CH
                abs_sum += gband_depth * gaussian_inv_sigma(lam_c, 4304.0, 1.0 / 12.0);
                // H-gamma
                abs_sum += hgamma_depth
                    * (0.70 * gaussian_inv_sigma(lam_c, 4340.5, 1.0 / 8.0)
                        + 0.30 * gaussian_inv_sigma(lam_c, 4340.5, 1.0 / 16.0));
            }
            if (4700.0..=5500.0).contains(&lam_c) {
                // H-beta
                abs_sum += hbeta_depth
                    * (0.72 * gaussian_inv_sigma(lam_c, 4861.3, 1.0 / 7.5)
                        + 0.28 * gaussian_inv_sigma(lam_c, 4861.3, 1.0 / 15.5));
                // Mg b triplet (5167, 5173, 5184 A)
                abs_sum += mgb_depth
                    * (0.45 * gaussian_inv_sigma(lam_c, 5172.7, 1.0 / 8.2)
                        + 0.55 * gaussian_inv_sigma(lam_c, 5181.5, 1.0 / 9.0));
                // Fe5270 & Fe5335
                abs_sum += fe5270_depth * gaussian_inv_sigma(lam_c, 5269.5, 1.0 / 9.5);
                abs_sum += fe5335_depth * gaussian_inv_sigma(lam_c, 5334.8, 1.0 / 9.0);
            }
            if lam_c >= 5800.0 {
                // Na D
                abs_sum += nad_depth * gaussian_inv_sigma(lam_c, 5892.9, 1.0 / 8.5);
                // H-alpha absorption
                abs_sum += halpha_abs_depth * gaussian_inv_sigma(lam_c, 6562.8, 1.0 / 8.5);
            }
        } else if (8400.0..=8750.0).contains(&lam_c) {
            // Ca II NIR triplet
            abs_sum += 0.65 * cat_depth * gaussian_inv_sigma(lam_c, 8498.0, 1.0 / 6.5);
            abs_sum += cat_depth * gaussian_inv_sigma(lam_c, 8542.1, 1.0 / 7.5);
            abs_sum += 0.82 * cat_depth * gaussian_inv_sigma(lam_c, 8662.1, 1.0 / 7.5);
        }

        fl *= (1.0 - abs_sum.min(0.84)).max(0.12);

        // Young-star nebular emission lines (additive)
        if has_neb && (3680.0..=6650.0).contains(&lam_c) {
            let mut em = 0.0;
            em += oii_coeff * gaussian_inv_sigma(lam_c, 3727.4, 1.0 / 4.2);
            em += hd_em_coeff * gaussian_inv_sigma(lam_c, 4101.7, 1.0 / 3.8);
            em += hb_em_coeff * gaussian_inv_sigma(lam_c, 4861.3, 1.0 / 4.2);
            em += oiii_coeff * gaussian_inv_sigma(lam_c, 5006.8, 1.0 / 4.4);
            em += ha_em_coeff * gaussian_inv_sigma(lam_c, 6562.8, 1.0 / 4.8);
            em += nii_coeff * gaussian_inv_sigma(lam_c, 6583.5, 1.0 / 4.4);
            fl += em;
        }

        *dst = (fl * l_5500_per_msun).max(1e-30);
    }
}

pub fn ssp_spectrum_flambda(
    wavelengths_a: &[f64],
    age_gyr: f64,
    fe_h: f64,
    include_nebular: bool,
) -> Vec<f64> {
    let mut out = vec![0.0_f64; wavelengths_a.len()];
    ssp_spectrum_flambda_into(wavelengths_a, age_gyr, fe_h, include_nebular, &mut out);
    out
}

/// Build the standard rest-frame optical/NIR wavelength grid (`3200–10000 Å`).
pub fn default_optical_wave_grid(n_points: usize) -> Vec<f64> {
    let n = n_points.clamp(200, 1200);
    let step = (SPS_WAVE_MAX_A - SPS_WAVE_MIN_A) / (n - 1) as f64;
    (0..n).map(|i| SPS_WAVE_MIN_A + i as f64 * step).collect()
}

// ---------------------------------------------------------------------------
// Exact Spectral & Lick Indices
// ---------------------------------------------------------------------------

/// Spectral break and Lick absorption-line indices measured on a rest-frame optical spectrum.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LickIndices {
    /// Balogh et al. (1999) narrow 4000 Å break $D_n(4000) = \bar{F}_\nu(4000\text{--}4100)/\bar{F}_\nu(3850\text{--}3950)$.
    pub dn4000: f64,
    /// Worthey & Ottaviani (1997) $\mathrm{H}\delta_A$ index [Å].
    pub hdelta_a: f64,
    /// Worthey et al. (1994) $\mathrm{H}\beta$ index [Å].
    pub hbeta: f64,
    /// Worthey et al. (1994) $\mathrm{Mg}\,b$ index [Å].
    pub mg_b: f64,
    /// Worthey et al. (1994) $\mathrm{Fe}5270$ index [Å].
    pub fe5270: f64,
    /// Worthey et al. (1994) $\mathrm{Fe}5335$ index [Å].
    pub fe5335: f64,
    /// Mean iron index $\langle\mathrm{Fe}\rangle = 0.5(\mathrm{Fe}5270 + \mathrm{Fe}5335)$ [Å].
    pub fe_mean: f64,
    /// Thomas et al. (2003) metallicity indicator $[\mathrm{MgFe}]'$ [Å].
    pub mg_fe_prime: f64,
    /// Spectral evolutionary classification derived from $(D_n(4000), \mathrm{H}\delta_A)$.
    pub spectral_class: String,
}

fn integrate_mean_band_sorted(
    wave: &[f64],
    flux: &[f64],
    lo: f64,
    hi: f64,
    weight_lam2: bool,
    is_sorted: bool,
) -> f64 {
    if wave.len() < 2 || wave.len() != flux.len() || hi <= lo {
        return 0.0;
    }
    let start = if is_sorted {
        wave.partition_point(|&w| w <= lo).saturating_sub(1)
    } else {
        0
    };
    let mut num = 0.0;
    let mut den = 0.0;
    for i in start..(wave.len() - 1) {
        let x0 = wave[i];
        let x1 = wave[i + 1];
        if is_sorted && x0 >= hi {
            break;
        }
        if x1 <= lo || x0 >= hi || x1 <= x0 {
            continue;
        }
        let a = x0.max(lo);
        let b = x1.min(hi);
        let dx = b - a;
        if dx <= 0.0 {
            continue;
        }
        let inv_seg = 1.0 / (x1 - x0);
        let t_a = (a - x0) * inv_seg;
        let t_b = (b - x0) * inv_seg;
        let df = flux[i + 1] - flux[i];
        let mut ya = flux[i] + t_a * df;
        let mut yb = flux[i] + t_b * df;
        if weight_lam2 {
            ya *= a * a;
            yb *= b * b;
        }
        num += 0.5 * (ya + yb) * dx;
        den += dx;
    }
    if den > 0.0 {
        num / den
    } else {
        0.0
    }
}

fn measure_lick_ew_sorted(
    wave: &[f64],
    flux: &[f64],
    blue: (f64, f64),
    band: (f64, f64),
    red: (f64, f64),
    is_sorted: bool,
) -> f64 {
    let f_blue = integrate_mean_band_sorted(wave, flux, blue.0, blue.1, false, is_sorted);
    let f_red = integrate_mean_band_sorted(wave, flux, red.0, red.1, false, is_sorted);
    if f_blue <= 0.0 || f_red <= 0.0 {
        return 0.0;
    }
    let lam_blue = 0.5 * (blue.0 + blue.1);
    let lam_red = 0.5 * (red.0 + red.1);
    let slope = (f_red - f_blue) / (lam_red - lam_blue);

    let start = if is_sorted {
        wave.partition_point(|&w| w <= band.0).saturating_sub(1)
    } else {
        0
    };
    let mut ew = 0.0;
    for i in start..(wave.len() - 1) {
        let x0 = wave[i];
        let x1 = wave[i + 1];
        if is_sorted && x0 >= band.1 {
            break;
        }
        if x1 <= band.0 || x0 >= band.1 || x1 <= x0 {
            continue;
        }
        let a = x0.max(band.0);
        let b = x1.min(band.1);
        let dx = b - a;
        if dx <= 0.0 {
            continue;
        }
        let inv_seg = 1.0 / (x1 - x0);
        let t_a = (a - x0) * inv_seg;
        let t_b = (b - x0) * inv_seg;
        let df = flux[i + 1] - flux[i];
        let ya = flux[i] + t_a * df;
        let yb = flux[i] + t_b * df;
        let ca = (f_blue + slope * (a - lam_blue)).max(1e-30);
        let cb = (f_blue + slope * (b - lam_blue)).max(1e-30);
        ew += 0.5 * ((1.0 - ya / ca) + (1.0 - yb / cb)) * dx;
    }
    ew
}

/// Classify a stellar population on the Kauffmann et al. (2003) $D_n(4000)\text{--}\mathrm{H}\delta_A$ plane.
pub fn classify_kauffmann03(dn4000: f64, hdelta_a: f64) -> &'static str {
    if hdelta_a >= 4.2 && (1.22..=1.68).contains(&dn4000) {
        "Post-Starburst (E+A)"
    } else if dn4000 < 1.38 {
        "Star-Forming (Young)"
    } else if dn4000 < 1.65 {
        "Green Valley / Transition"
    } else {
        "Quiescent (Old)"
    }
}

/// Measure Balogh+99 $D_n(4000)$ and Worthey+94/97 Lick indices on a rest-frame spectrum.
pub fn compute_lick_indices(wavelengths_a: &[f64], f_lambda: &[f64]) -> LickIndices {
    let is_sorted = wavelengths_a.windows(2).all(|w| w[0] <= w[1]);
    let fnu_blue = integrate_mean_band_sorted(wavelengths_a, f_lambda, 3850.0, 3950.0, true, is_sorted);
    let fnu_red = integrate_mean_band_sorted(wavelengths_a, f_lambda, 4000.0, 4100.0, true, is_sorted);
    let dn4000 = if fnu_blue > 0.0 {
        (fnu_red / fnu_blue).clamp(0.5, 3.5)
    } else {
        1.0
    };

    let hdelta_a = measure_lick_ew_sorted(
        wavelengths_a,
        f_lambda,
        (4041.60, 4079.75),
        (4083.50, 4122.25),
        (4128.50, 4161.00),
        is_sorted,
    );
    let hbeta = measure_lick_ew_sorted(
        wavelengths_a,
        f_lambda,
        (4827.875, 4847.875),
        (4847.875, 4876.625),
        (4876.625, 4891.625),
        is_sorted,
    );
    let mg_b = measure_lick_ew_sorted(
        wavelengths_a,
        f_lambda,
        (5142.625, 5161.375),
        (5160.125, 5192.625),
        (5191.375, 5206.375),
        is_sorted,
    );
    let fe5270 = measure_lick_ew_sorted(
        wavelengths_a,
        f_lambda,
        (5233.150, 5248.150),
        (5245.650, 5285.650),
        (5285.650, 5318.150),
        is_sorted,
    );
    let fe5335 = measure_lick_ew_sorted(
        wavelengths_a,
        f_lambda,
        (5304.625, 5315.875),
        (5312.125, 5352.125),
        (5353.375, 5363.375),
        is_sorted,
    );
    let fe_mean = 0.5 * (fe5270 + fe5335);
    let mg_fe_prime = (mg_b.max(0.0) * (0.72 * fe5270.max(0.0) + 0.28 * fe5335.max(0.0))).sqrt();
    let spectral_class = classify_kauffmann03(dn4000, hdelta_a).to_string();

    LickIndices {
        dn4000,
        hdelta_a,
        hbeta,
        mg_b,
        fe5270,
        fe5335,
        fe_mean,
        mg_fe_prime,
        spectral_class,
    }
}

// ---------------------------------------------------------------------------
// Flux-Conserving 2D Separable Gaussian PSF Convolution & Lupton+04 Asinh RGB
// ---------------------------------------------------------------------------

/// Build a normalized 1D Gaussian kernel with `sum(kernel) == 1.0`.
fn gaussian_kernel_1d(sigma_px: f64) -> Vec<f64> {
    if sigma_px <= 1e-4 {
        return vec![1.0];
    }
    let radius = (sigma_px * 3.5).ceil().clamp(1.0, 24.0) as usize;
    let len = 2 * radius + 1;
    let neg_inv_2s2 = -0.5 / (sigma_px * sigma_px);
    let mut k = vec![0.0_f64; len];
    k[radius] = 1.0;
    let mut sum = 1.0;
    for d_idx in 1..=radius {
        let d = d_idx as f64;
        let v = (d * d * neg_inv_2s2).exp();
        k[radius - d_idx] = v;
        k[radius + d_idx] = v;
        sum += 2.0 * v;
    }
    let inv_sum = 1.0 / sum;
    for v in &mut k {
        *v *= inv_sum;
    }
    k
}

/// Exact flux-conserving 2D separable Gaussian PSF convolution.
///
/// Uses scatter-clamped boundary deposition so that total image flux is conserved
/// strictly to machine precision (`|sum(out) - sum(in)| / sum(in) < 1e-12`).
pub fn convolve_gaussian_2d_separable(
    image: &[f64],
    width: usize,
    height: usize,
    sigma_px: f64,
) -> Vec<f64> {
    let n = width * height;
    if n == 0 || image.len() != n || sigma_px <= 1e-4 {
        return image.to_vec();
    }
    let kernel = gaussian_kernel_1d(sigma_px);
    let r = (kernel.len() - 1) / 2;

    // Horizontal pass (scatter with clamped edges => exact flux conservation)
    let mut tmp = vec![0.0_f64; n];
    let r_i = r as isize;
    let w_max = width as isize - 1;
    let has_interior = width > 2 * r;
    for y in 0..height {
        let row = y * width;
        let dst_row = &mut tmp[row..row + width];
        if has_interior {
            for x in 0..r {
                let val = image[row + x];
                if val == 0.0 {
                    continue;
                }
                for (ki, &w) in kernel.iter().enumerate() {
                    let tx = (x as isize + ki as isize - r_i).clamp(0, w_max) as usize;
                    dst_row[tx] += val * w;
                }
            }
            for x in r..(width - r) {
                let val = image[row + x];
                if val == 0.0 {
                    continue;
                }
                let base = x - r;
                for (dst_val, &w) in dst_row[base..base + kernel.len()].iter_mut().zip(kernel.iter()) {
                    *dst_val += val * w;
                }
            }
            for x in (width - r)..width {
                let val = image[row + x];
                if val == 0.0 {
                    continue;
                }
                for (ki, &w) in kernel.iter().enumerate() {
                    let tx = (x as isize + ki as isize - r_i).clamp(0, w_max) as usize;
                    dst_row[tx] += val * w;
                }
            }
        } else {
            for x in 0..width {
                let val = image[row + x];
                if val == 0.0 {
                    continue;
                }
                for (ki, &w) in kernel.iter().enumerate() {
                    let tx = (x as isize + ki as isize - r_i).clamp(0, w_max) as usize;
                    dst_row[tx] += val * w;
                }
            }
        }
    }

    // Vertical pass
    let mut out = vec![0.0_f64; n];
    let h_max = height as isize - 1;
    for y in 0..height {
        let src_row = &tmp[y * width..(y + 1) * width];
        for (ki, &w) in kernel.iter().enumerate() {
            let ty = (y as isize + ki as isize - r_i).clamp(0, h_max) as usize;
            let dst_row = &mut out[ty * width..(ty + 1) * width];
            for (dst_val, &src_val) in dst_row.iter_mut().zip(src_row.iter()) {
                *dst_val += src_val * w;
            }
        }
    }
    out
}

/// Internal Lupton+04 asinh RGB encoder applying per-band linear scale factors `[s_b, s_g, s_r]`
/// on the fly, avoiding 3 full-image scaled copy allocations.
fn lupton_asinh_rgb_scaled(
    blue: &[f64],
    green: &[f64],
    red: &[f64],
    scales: [f64; 3],
    stretch: f64,
    softening_q: f64,
    minimum: f64,
) -> Vec<u8> {
    let n = blue.len().min(green.len()).min(red.len());
    let mut out = vec![0u8; n * 3];
    let s = stretch.max(1e-30);
    let q = softening_q.max(0.1);
    let inv_norm = 1.0 / q.asinh();
    let q_over_s = q / s;
    const INV_3: f64 = 1.0 / 3.0;
    let [sb, sg, sr] = scales;

    #[inline]
    fn encode_gamma(v: f64) -> u8 {
        if v <= 0.0 {
            0
        } else if v >= 1.0 {
            255
        } else {
            let c = v.powf(0.88);
            (c * 255.0).round().clamp(0.0, 255.0) as u8
        }
    }

    for i in 0..n {
        let r_in = (red[i] * sr - minimum).max(0.0);
        let g_in = (green[i] * sg - minimum).max(0.0);
        let b_in = (blue[i] * sb - minimum).max(0.0);

        let intensity = (r_in + g_in + b_in) * INV_3;
        if intensity <= 0.0 {
            continue;
        }
        let f_i = (q_over_s * intensity).asinh() * inv_norm;
        let scale = f_i / intensity;

        let mut rr = r_in * scale;
        let mut gg = g_in * scale;
        let mut bb = b_in * scale;

        // Preserve chromaticity when brightest channel saturates
        let max_c = rr.max(gg).max(bb);
        if max_c > 1.0 {
            let inv_max = 1.0 / max_c;
            rr *= inv_max;
            gg *= inv_max;
            bb *= inv_max;
        }

        out[3 * i] = encode_gamma(rr);
        out[3 * i + 1] = encode_gamma(gg);
        out[3 * i + 2] = encode_gamma(bb);
    }
    out
}

/// Lupton et al. (2004, PASP, 116, 133) color-preserving asinh RGB composite generator.
///
/// Maps `(blue, green, red)` flux images (in identical surface-brightness units) to
/// packed `[R, G, B, R, G, B, ...]` bytes (`3 * N`).
pub fn lupton_asinh_rgb(
    blue: &[f64],
    green: &[f64],
    red: &[f64],
    stretch: f64,
    softening_q: f64,
    minimum: f64,
) -> Vec<u8> {
    lupton_asinh_rgb_scaled(blue, green, red, [1.0, 1.0, 1.0], stretch, softening_q, minimum)
}

// ---------------------------------------------------------------------------
// Star Particle Representation (Active Snapshot or Calibrated Galaxy Presets)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct SpsStarParticle {
    x_kpc: f64,
    y_kpc: f64,
    mass_msun: f64,
    age_gyr: f64,
    fe_h: f64,
    tau_scale: f64, // local line-of-sight dust column multiplier
}

fn generate_preset_stars(preset: SpsGalaxyPreset, half_extent_kpc: f64) -> Vec<SpsStarParticle> {
    let mut rng = SplitMix64::new(match preset {
        SpsGalaxyPreset::Fire2Spiral => 0x56C1_F12E_0001,
        SpsGalaxyPreset::Tng50Elliptical => 0x56C2_7965_0002,
        SpsGalaxyPreset::JwstHighzClumpy => 0x56C3_4162_0003,
        SpsGalaxyPreset::PostStarburstEa => 0x56C4_EA00_0004,
        SpsGalaxyPreset::ActiveSnapshot => 0x56C1_F12E_0001,
    });

    let n_stars = 4500usize;
    let total_mass = 10.0_f64.powf(preset.spec().log10_mstar_msun);
    let mut stars = Vec::with_capacity(n_stars);

    match preset {
        SpsGalaxyPreset::Fire2Spiral | SpsGalaxyPreset::ActiveSnapshot => {
            // 25% old bulge + 75% spiral disk with 2 logarithmic arms & young HII knots
            let n_bulge = n_stars / 4;
            let m_bulge = 0.30 * total_mass / n_bulge as f64;
            for _ in 0..n_bulge {
                let u = rng.uniform().clamp(0.005, 0.995);
                let r = 1.45 * (u / (1.0 - u)).powf(0.55).min(half_extent_kpc * 0.75);
                let theta = 2.0 * PI * rng.uniform();
                let (sin_th, cos_th) = theta.sin_cos();
                let x = r * cos_th;
                let y = r * sin_th * 0.88;
                let age = (7.2 - 0.55 * r + 1.4 * rng.normal()).clamp(1.2, 12.0);
                let feh = (0.14 - 0.045 * r + 0.10 * rng.normal()).clamp(-1.2, 0.35);
                stars.push(SpsStarParticle {
                    x_kpc: x,
                    y_kpc: y,
                    mass_msun: m_bulge,
                    age_gyr: age,
                    fe_h: feh,
                    tau_scale: 1.35 * (-r / 4.5).exp() + 0.25,
                });
            }

            let n_disk = n_stars - n_bulge;
            let m_disk = 0.70 * total_mass / n_disk as f64;
            let rd = 3.4;
            for i in 0..n_disk {
                let u1 = rng.uniform().clamp(1e-4, 0.999);
                let u2 = rng.uniform().clamp(1e-4, 0.999);
                let r = (-rd * (u1 * u2).ln()).min(half_extent_kpc * 0.96);
                let is_arm = i % 10 < 6;
                let arm_id = (i % 2) as f64;
                let pitch = 0.38;
                let theta_arm = (r / 1.15).max(0.25).ln() / pitch + arm_id * PI;
                let theta = if is_arm {
                    theta_arm + 0.34 * rng.normal()
                } else {
                    2.0 * PI * rng.uniform()
                };
                // Slight inclination (b/a = 0.78)
                let (sin_th, cos_th) = theta.sin_cos();
                let x = r * cos_th;
                let y = r * sin_th * 0.78;
                // Young knots concentrated along spiral arms
                let age = if is_arm && rng.uniform() < 0.32 {
                    10.0_f64.powf(-2.6 + 1.6 * rng.uniform()) // 2.5 - 100 Myr
                } else {
                    let mean_age = (4.8 * (-r / 10.0).exp() + 0.7).clamp(0.4, 8.0);
                    (mean_age * (1.0 + 0.35 * rng.normal())).clamp(0.05, 10.5)
                };
                let feh = (0.08 - 0.058 * r + 0.11 * rng.normal()).clamp(-1.3, 0.30);
                let arm_dust = if is_arm { 1.45 } else { 0.75 };
                stars.push(SpsStarParticle {
                    x_kpc: x,
                    y_kpc: y,
                    mass_msun: m_disk,
                    age_gyr: age,
                    fe_h: feh,
                    tau_scale: (arm_dust * (-r / 5.5).exp() + 0.15).clamp(0.15, 2.2),
                });
            }
        }
        SpsGalaxyPreset::Tng50Elliptical => {
            // Smooth triaxial de Vaucouleurs-like spheroid (Re ~ 4.8 kpc)
            let m_each = total_mass / n_stars as f64;
            let (sin_pa, cos_pa) = 0.42_f64.sin_cos();
            for _ in 0..n_stars {
                let u = rng.uniform().clamp(0.002, 0.996);
                let r = (3.4 * (u / (1.0 - u)).powf(0.62)).min(half_extent_kpc * 0.95);
                let theta = 2.0 * PI * rng.uniform();
                // Slight position angle rotation
                let (sin_th, cos_th) = theta.sin_cos();
                let x0 = r * cos_th;
                let y0 = r * sin_th * 0.76;
                let x = x0 * cos_pa - y0 * sin_pa;
                let y = x0 * sin_pa + y0 * cos_pa;
                let age = (10.6 - 0.16 * r + 1.1 * rng.normal()).clamp(5.0, 13.0);
                let feh = (0.24 - 0.065 * r + 0.10 * rng.normal()).clamp(-1.1, 0.38);
                stars.push(SpsStarParticle {
                    x_kpc: x,
                    y_kpc: y,
                    mass_msun: m_each,
                    age_gyr: age,
                    fe_h: feh,
                    tau_scale: 0.7 * (-r / 4.0).exp() + 0.1,
                });
            }
        }
        SpsGalaxyPreset::JwstHighzClumpy => {
            // Compact turbulent disk + 7 giant star-forming UV clumps
            let clumps: [(f64, f64, f64); 7] = [
                (0.0, 0.0, 0.55),
                (1.8, 0.7, 0.45),
                (-1.5, 1.3, 0.48),
                (-2.1, -0.9, 0.42),
                (0.9, -1.7, 0.40),
                (2.7, -0.5, 0.38),
                (-0.4, 2.3, 0.40),
            ];
            let m_each = total_mass / n_stars as f64;
            for i in 0..n_stars {
                let in_clump = i % 10 < 5;
                let (x, y, age, feh, tau_s) = if in_clump {
                    let (cx, cy, sig) = clumps[i % clumps.len()];
                    let x = (cx + sig * rng.normal()).clamp(-half_extent_kpc * 0.9, half_extent_kpc * 0.9);
                    let y = (cy + sig * rng.normal()).clamp(-half_extent_kpc * 0.9, half_extent_kpc * 0.9);
                    let age = 10.0_f64.powf(-2.65 + 1.45 * rng.uniform()); // 2.2 - 63 Myr
                    let feh = (-0.72 + 0.16 * rng.normal()).clamp(-1.7, -0.1);
                    (x, y, age, feh, 1.55)
                } else {
                    let u1 = rng.uniform().clamp(1e-4, 0.999);
                    let u2 = rng.uniform().clamp(1e-4, 0.999);
                    let r = (-1.9 * (u1 * u2).ln()).min(half_extent_kpc * 0.94);
                    let theta = 2.0 * PI * rng.uniform();
                    let (sin_th, cos_th) = theta.sin_cos();
                    let x = r * cos_th;
                    let y = r * sin_th * 0.74;
                    let age = (0.38 - 0.03 * r + 0.16 * rng.normal()).clamp(0.04, 1.4);
                    let feh = (-0.68 - 0.05 * r + 0.15 * rng.normal()).clamp(-1.8, -0.15);
                    (x, y, age, feh, 0.95 * (-r / 3.0).exp() + 0.25)
                };
                stars.push(SpsStarParticle {
                    x_kpc: x,
                    y_kpc: y,
                    mass_msun: m_each,
                    age_gyr: age,
                    fe_h: feh,
                    tau_scale: tau_s,
                });
            }
        }
        SpsGalaxyPreset::PostStarburstEa => {
            // 42% central A-star burst (~0.42 Gyr) + 58% extended 7.5 Gyr old remnant + tidal tail
            let n_burst = (n_stars * 42) / 100;
            let m_burst = 0.34 * total_mass / n_burst as f64;
            for _ in 0..n_burst {
                let u = rng.uniform().clamp(0.002, 0.996);
                let r = (1.35 * (u / (1.0 - u)).powf(0.45)).min(half_extent_kpc * 0.65);
                let theta = 2.0 * PI * rng.uniform();
                let (sin_th, cos_th) = theta.sin_cos();
                let x = r * cos_th;
                let y = r * sin_th * 0.85;
                let age = (0.42 + 0.12 * rng.normal()).clamp(0.18, 0.85);
                let feh = (0.04 - 0.03 * r + 0.10 * rng.normal()).clamp(-0.8, 0.35);
                stars.push(SpsStarParticle {
                    x_kpc: x,
                    y_kpc: y,
                    mass_msun: m_burst,
                    age_gyr: age,
                    fe_h: feh,
                    tau_scale: 1.15 * (-r / 2.8).exp() + 0.2,
                });
            }
            let n_old = n_stars - n_burst;
            let m_old = 0.66 * total_mass / n_old as f64;
            for i in 0..n_old {
                let (x, y, r) = if i % 14 == 0 {
                    // Subtle merger tidal arc
                    let s = rng.uniform();
                    let ang = 0.4 + 1.5 * s;
                    let r_arc = 3.2 + 7.2 * s;
                    let x = r_arc * ang.cos() + 0.55 * rng.normal();
                    let y = r_arc * ang.sin() * 0.82 + 0.55 * rng.normal();
                    (x, y, (x * x + y * y).sqrt())
                } else {
                    let u = rng.uniform().clamp(0.004, 0.996);
                    let r = (3.6 * (u / (1.0 - u)).powf(0.55)).min(half_extent_kpc * 0.95);
                    let theta = 2.0 * PI * rng.uniform();
                    (r * theta.cos(), r * theta.sin() * 0.80, r)
                };
                let age = (7.4 - 0.12 * r + 1.3 * rng.normal()).clamp(2.5, 11.8);
                let feh = (-0.08 - 0.045 * r + 0.12 * rng.normal()).clamp(-1.2, 0.28);
                stars.push(SpsStarParticle {
                    x_kpc: x,
                    y_kpc: y,
                    mass_msun: m_old,
                    age_gyr: age,
                    fe_h: feh,
                    tau_scale: 0.65 * (-r / 4.5).exp() + 0.12,
                });
            }
        }
    }

    stars
}

fn extract_snapshot_stars(
    snapshot: &GasSnapshot,
    half_extent_kpc: f64,
) -> Option<Vec<SpsStarParticle>> {
    let st = snapshot.stars.as_ref()?;
    if st.is_empty() {
        return None;
    }
    let c = snapshot.effective_center_kpc();
    let xh = snapshot.meta.xhat;
    let yh = snapshot.meta.yhat;
    let has_kin = st.has_kinematics();
    let n_total = st.len();
    let stride = (n_total / 6000).max(1);
    let mut stars = Vec::with_capacity(n_total.min(6000));

    for i in (0..n_total).step_by(stride) {
        let dx = st.x_kpc[i] as f64 - c[0];
        let dy = st.y_kpc[i] as f64 - c[1];
        let dz = st.z_kpc[i] as f64 - c[2];
        let xp = dx * xh[0] + dy * xh[1] + dz * xh[2];
        let yp = dx * yh[0] + dy * yh[1] + dz * yh[2];
        if xp.abs() > half_extent_kpc || yp.abs() > half_extent_kpc {
            continue;
        }
        let r = (xp * xp + yp * yp).sqrt();
        let (mass, age, feh) = if has_kin {
            let m = (st.mass_msun[i] as f64).max(1e3) * stride as f64;
            let a = (st.age_gyr[i] as f64).clamp(0.002, 13.5);
            let z_sun = (st.metallicity_zsun[i] as f64).clamp(0.01, 3.0);
            (m, a, z_sun.log10().clamp(-2.0, 0.4))
        } else {
            // Infer approximate mass & age from g/r/i luminosities when v1/v2 star block lacks ages
            let lg = (st.lum_g[i] as f64).max(1e-6);
            let lr = (st.lum_r[i] as f64).max(1e-6);
            let g_minus_r = (-2.5 * (lg / lr).log10()).clamp(-0.2, 1.1);
            let age = (0.05 * 10.0_f64.powf(2.2 * (g_minus_r + 0.1))).clamp(0.01, 12.0);
            let mass = (lr * 1.5e6 * stride as f64).clamp(1e4, 1e9);
            let feh = (0.10 - 0.04 * r).clamp(-1.2, 0.3);
            (mass, age, feh)
        };
        stars.push(SpsStarParticle {
            x_kpc: xp,
            y_kpc: yp,
            mass_msun: mass,
            age_gyr: age,
            fe_h: feh,
            tau_scale: (1.25 * (-r / (half_extent_kpc * 0.35).max(2.0)).exp() + 0.15).clamp(0.15, 2.0),
        });
    }

    if stars.len() >= 25 {
        Some(stars)
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Broadband Filter Photometry Helper
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
struct DustScreenParams {
    tau_v_ism: f64,
    tau_v_bc: f64,
    power_n: f64,
}

/// Precomputed rest-frame quadrature nodes and Charlot & Fall (2000) dust wavelength
/// factors for a single telescope filter at fixed `(z, power_n)`.
#[derive(Debug, Clone, Copy)]
struct PreparedFilterBand {
    rest_waves: [f64; 5],
    lnu_weight_scales: [f64; 5],
    cf00_lam_factors: [f64; 5],
    zp1: f64,
}

impl PreparedFilterBand {
    fn new(band: &FilterBandSpec, z: f64, power_n: f64) -> Self {
        let lam_obs_a = band.lambda_eff_um * 1.0e4;
        let dlam_obs_a = band.width_um * 1.0e4;
        let zp1 = 1.0 + z.max(0.0);
        let inv_zp1 = 1.0 / zp1;
        let n = power_n.clamp(0.2, 1.5);
        let offsets = [-0.38, -0.19, 0.0, 0.19, 0.38];
        let weights = [0.14, 0.23, 0.26, 0.23, 0.14];
        let lnu_const = L_SUN_CGS * 1.0e-8 / C_CGS;
        let mut rest_waves = [0.0_f64; 5];
        let mut lnu_weight_scales = [0.0_f64; 5];
        let mut cf00_lam_factors = [0.0_f64; 5];
        for k in 0..5 {
            let lam_a = ((lam_obs_a + offsets[k] * dlam_obs_a) * inv_zp1).clamp(1200.0, 60000.0);
            rest_waves[k] = lam_a;
            lnu_weight_scales[k] = weights[k] * lnu_const * lam_a * lam_a;
            cf00_lam_factors[k] = (lam_a.max(912.0) / 5500.0).powf(-n);
        }
        Self {
            rest_waves,
            lnu_weight_scales,
            cf00_lam_factors,
            zp1,
        }
    }

    #[inline]
    fn eval_star(
        &self,
        age_gyr: f64,
        fe_h: f64,
        dust: DustScreenParams,
        include_nebular: bool,
    ) -> (f64, f64) {
        let mut spec = [0.0_f64; 5];
        ssp_spectrum_flambda_into(&self.rest_waves, age_gyr, fe_h, include_nebular, &mut spec);
        let tau_tot = dust.tau_v_ism.max(0.0)
            + if age_gyr <= CF00_BIRTH_CLOUD_GYR {
                dust.tau_v_bc.max(0.0)
            } else {
                0.0
            };
        let mut lnu_intr = 0.0;
        let mut lnu_obs = 0.0;
        for k in 0..5 {
            let weighted_lnu = spec[k] * self.lnu_weight_scales[k];
            let trans = (-tau_tot * self.cf00_lam_factors[k]).exp();
            lnu_intr += weighted_lnu;
            lnu_obs += weighted_lnu * trans;
        }
        (lnu_intr * self.zp1, lnu_obs * self.zp1)
    }
}

/// Compute observed-frame filter specific luminosity $L_\nu$ [erg s^-1 Hz^-1 Msun^-1]
/// for a star of `(age_gyr, fe_h)` observed at redshift `z` through filter `band`.
#[allow(dead_code)]
fn star_filter_lnu_per_msun(
    age_gyr: f64,
    fe_h: f64,
    z: f64,
    band: &FilterBandSpec,
    dust: DustScreenParams,
    include_nebular: bool,
) -> (f64, f64) {
    PreparedFilterBand::new(band, z, dust.power_n).eval_star(age_gyr, fe_h, dust, include_nebular)
}

/// Convert observed flux density $F_\nu$ [erg s^-1 cm^-2 Hz^-1] to AB magnitude.
#[inline]
pub fn fnu_cgs_to_ab_mag(fnu_cgs: f64) -> f64 {
    if fnu_cgs <= 1e-50 || !fnu_cgs.is_finite() {
        return 35.0;
    }
    (-2.5 * (fnu_cgs / AB_ZP_CGS).log10()).clamp(5.0, 35.0)
}

/// Convert AB surface brightness $\mu$ [mag / arcsec^2] to $F_\nu$ [erg s^-1 cm^-2 Hz^-1 arcsec^-2].
#[inline]
pub fn ab_sb_to_fnu_cgs_per_arcsec2(mu_ab: f64) -> f64 {
    AB_ZP_CGS * 10.0_f64.powf(-0.4 * mu_ab)
}

// ---------------------------------------------------------------------------
// Public API Request & Result Structs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MockSpsRequest {
    pub preset: SpsGalaxyPreset,
    pub telescope: TelescopeId,
    pub redshift: Option<f64>,
    pub tau_v_ism: Option<f64>,
    pub tau_v_bc: Option<f64>,
    pub cf00_power_n: f64,
    pub exposure_s: Option<f64>,
    pub mu_lim: Option<f64>,
    pub apply_psf: bool,
    pub apply_noise: bool,
    pub include_nebular: bool,
    pub image_size: usize,
    pub n_radial_bins: usize,
    pub seed: u64,
}

impl Default for MockSpsRequest {
    fn default() -> Self {
        Self {
            preset: SpsGalaxyPreset::Fire2Spiral,
            telescope: TelescopeId::JwstNircam,
            redshift: None,
            tau_v_ism: None,
            tau_v_bc: None,
            cf00_power_n: CF00_DEFAULT_POWER_N,
            exposure_s: None,
            mu_lim: None,
            apply_psf: true,
            apply_noise: true,
            include_nebular: true,
            image_size: 96,
            n_radial_bins: 10,
            seed: 42_560,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpsPhotometrySummary {
    pub band_names: [String; 3],
    pub lambda_eff_um: [f64; 3],
    pub ab_mag_observed: [f64; 3],
    pub ab_mag_intrinsic: [f64; 3],
    pub dust_attenuation_mag: [f64; 3],
    pub color_bg_obs: f64,
    pub color_gr_obs: f64,
    pub re_kpc: f64,
    pub re_arcsec: f64,
    pub mu_e_mag_arcsec2: f64,
    pub peak_snr: f64,
    pub psf_fwhm_arcsec: f64,
    pub psf_fwhm_px: f64,
    pub fov_kpc: f64,
    pub fov_arcsec: f64,
    pub pixel_scale_arcsec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpsSpectrumPoint {
    pub wavelength_a: f64,
    pub f_lambda_intrinsic: f64,
    pub f_lambda_attenuated: f64,
    pub transmission: f64,
}

/// NaN marks an age that the file does not record.
fn not_recorded(age_gyr: &f64) -> bool {
    age_gyr.is_nan()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpsRadialBin {
    pub r_kpc: f64,
    pub r_over_re: f64,
    #[serde(skip_serializing_if = "not_recorded")]
    pub mass_weighted_age_gyr: f64,
    #[serde(skip_serializing_if = "not_recorded")]
    pub light_weighted_age_gyr: f64,
    pub fe_h: f64,
    pub dn4000: f64,
    pub hdelta_a: f64,
    pub mg_b: f64,
    pub mg_fe_prime: f64,
    pub av_mag: f64,
    pub mu_mid_mag_arcsec2: f64,
    pub star_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpsSpaxelSample {
    pub r_over_re: f64,
    pub dn4000: f64,
    pub hdelta_a: f64,
    pub hbeta: f64,
    pub mg_fe_prime: f64,
    pub age_gyr: f64,
    pub fe_h: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpsSfhBin {
    pub lookback_gyr: f64,
    pub dt_gyr: f64,
    pub sfr_msun_yr: f64,
    pub mass_fraction: f64,
    pub cumulative_mass_frac: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MockSpsResult {
    pub preset_id: String,
    pub preset_label: String,
    pub used_active_snapshot: bool,
    /// [`crate::snapshot::STAR_AGES_NOTE`] when the file records no star ages; the weighted ages are then NaN and left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub star_ages_note: Option<String>,
    pub telescope: TelescopeSpec,
    pub redshift: f64,
    pub luminosity_distance_mpc: f64,
    pub kpc_per_arcsec: f64,
    pub tau_v_ism: f64,
    pub tau_v_bc: f64,
    pub cf00_power_n: f64,
    pub exposure_s: f64,
    pub mu_lim: f64,
    pub apply_psf: bool,
    pub apply_noise: bool,
    pub image_size: usize,
    pub rgb_observed: Vec<u8>,
    pub rgb_intrinsic: Vec<u8>,
    pub total_mstar_msun: f64,
    pub log10_mstar_msun: f64,
    pub sfr_100myr_msun_yr: f64,
    #[serde(skip_serializing_if = "not_recorded")]
    pub mass_weighted_age_gyr: f64,
    #[serde(skip_serializing_if = "not_recorded")]
    pub light_weighted_age_gyr: f64,
    pub mean_fe_h: f64,
    pub t50_gyr: f64,
    pub t90_gyr: f64,
    pub grad_log_age_per_re: f64,
    pub grad_feh_per_re: f64,
    pub grad_dn4000_per_re: f64,
    pub photometry: SpsPhotometrySummary,
    pub indices_attenuated: LickIndices,
    pub indices_intrinsic: LickIndices,
    pub spectrum: Vec<SpsSpectrumPoint>,
    pub radial_bins: Vec<SpsRadialBin>,
    pub spaxels: Vec<SpsSpaxelSample>,
    pub sfh_bins: Vec<SpsSfhBin>,
    pub elapsed_ms: f64,
}

/// Request for standalone single-SSP or composite spectrum + Lick indices evaluation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpsIndicesRequest {
    pub age_gyr: f64,
    pub fe_h: f64,
    pub tau_v_ism: f64,
    pub tau_v_bc: f64,
    pub cf00_power_n: f64,
    pub include_nebular: bool,
    pub n_wave: usize,
}

impl Default for SpsIndicesRequest {
    fn default() -> Self {
        Self {
            age_gyr: 2.0,
            fe_h: 0.0,
            tau_v_ism: 0.35,
            tau_v_bc: 0.70,
            cf00_power_n: CF00_DEFAULT_POWER_N,
            include_nebular: true,
            n_wave: 420,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpsIndicesResult {
    pub age_gyr: f64,
    pub fe_h: f64,
    pub tau_v_ism: f64,
    pub tau_v_bc: f64,
    pub mass_to_light_v: f64,
    pub indices_attenuated: LickIndices,
    pub indices_intrinsic: LickIndices,
    pub spectrum: Vec<SpsSpectrumPoint>,
    pub elapsed_ms: f64,
}

// ---------------------------------------------------------------------------
// Core Compute Functions
// ---------------------------------------------------------------------------

/// Compute a single Simple Stellar Population (SSP) optical/NIR spectrum (`3200–10000 Å`)
/// with Charlot & Fall (2000) dust attenuation and exact Lick spectral indices.
pub fn compute_ssp_indices(req: &SpsIndicesRequest) -> SpsIndicesResult {
    let t0 = Instant::now();
    let age = req.age_gyr.clamp(0.001, 13.5);
    let feh = req.fe_h.clamp(-2.0, 0.4);
    let tau_ism = req.tau_v_ism.clamp(0.0, 5.0);
    let tau_bc = req.tau_v_bc.clamp(0.0, 6.0);
    let power_n = req.cf00_power_n.clamp(0.2, 1.5);

    let wave = default_optical_wave_grid(req.n_wave.clamp(220, 900));
    let fl_intr = ssp_spectrum_flambda(&wave, age, feh, req.include_nebular);
    let mut fl_att = Vec::with_capacity(wave.len());
    let mut spectrum = Vec::with_capacity(wave.len());

    // Normalize relative to 5500 A intrinsic continuum for clean plotting
    let idx_5500 = wave
        .iter()
        .enumerate()
        .min_by(|a, b| (a.1 - 5500.0).abs().total_cmp(&(b.1 - 5500.0).abs()))
        .map(|(i, _)| i)
        .unwrap_or(0);
    let norm = fl_intr[idx_5500].max(1e-30);
    let inv_norm = 1.0 / norm;
    let tau_tot = tau_ism + if age <= CF00_BIRTH_CLOUD_GYR { tau_bc } else { 0.0 };
    const INV_5500: f64 = 1.0 / 5500.0;

    for (i, &lam) in wave.iter().enumerate() {
        let trans = if tau_tot > 0.0 {
            let tau = tau_tot * (lam.max(912.0) * INV_5500).powf(-power_n);
            (-tau.clamp(0.0, 40.0)).exp()
        } else {
            1.0
        };
        let fi = fl_intr[i];
        let att = fi * trans;
        fl_att.push(att);
        spectrum.push(SpsSpectrumPoint {
            wavelength_a: lam,
            f_lambda_intrinsic: fi * inv_norm,
            f_lambda_attenuated: att * inv_norm,
            transmission: trans,
        });
    }

    let indices_intrinsic = compute_lick_indices(&wave, &fl_intr);
    let indices_attenuated = compute_lick_indices(&wave, &fl_att);

    SpsIndicesResult {
        age_gyr: age,
        fe_h: feh,
        tau_v_ism: tau_ism,
        tau_v_bc: tau_bc,
        mass_to_light_v: ssp_mass_to_light_v(age, feh),
        indices_attenuated,
        indices_intrinsic,
        spectrum,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

#[cfg(test)]
fn linear_slope(xs: &[f64], ys: &[f64]) -> f64 {
    let n = xs.len().min(ys.len());
    if n < 2 {
        return 0.0;
    }
    let xm = xs.iter().sum::<f64>() / n as f64;
    let ym = ys.iter().sum::<f64>() / n as f64;
    let mut num = 0.0;
    let mut den = 0.0;
    for i in 0..n {
        let dx = xs[i] - xm;
        num += dx * (ys[i] - ym);
        den += dx * dx;
    }
    if den > 1e-12 {
        num / den
    } else {
        0.0
    }
}

/// Full spatially resolved Stellar Population Synthesis & Multi-Telescope Mock Imaging pipeline.
pub fn synthesize_mock_sps(
    req: &MockSpsRequest,
    active_snapshot: Option<&GasSnapshot>,
) -> MockSpsResult {
    let t0 = Instant::now();
    let preset_spec = req.preset.spec();
    let half_extent_kpc = preset_spec.half_extent_kpc;

    // Resolve star particles (active snapshot if requested & populated, else calibrated preset)
    let (stars, used_active_snapshot) = if req.preset == SpsGalaxyPreset::ActiveSnapshot {
        if let Some(snap) = active_snapshot {
            if let Some(s) = extract_snapshot_stars(snap, half_extent_kpc) {
                (s, true)
            } else {
                (
                    generate_preset_stars(SpsGalaxyPreset::Fire2Spiral, half_extent_kpc),
                    false,
                )
            }
        } else {
            (
                generate_preset_stars(SpsGalaxyPreset::Fire2Spiral, half_extent_kpc),
                false,
            )
        }
    } else {
        (generate_preset_stars(req.preset, half_extent_kpc), false)
    };

    let mut res = synthesize_mock_sps_with_stars_timed(req, stars, used_active_snapshot, t0);
    res.star_ages_note = active_snapshot.filter(|_| used_active_snapshot).and_then(GasSnapshot::star_ages_note);
    if res.star_ages_note.is_some() {
        // the assumed value itself is no result
        (res.mass_weighted_age_gyr, res.light_weighted_age_gyr) = (f64::NAN, f64::NAN);
        for b in &mut res.radial_bins {
            (b.mass_weighted_age_gyr, b.light_weighted_age_gyr) = (f64::NAN, f64::NAN);
        }
    }
    res
}

#[cfg(test)]
fn synthesize_mock_sps_with_stars(
    req: &MockSpsRequest,
    stars: Vec<SpsStarParticle>,
    used_active_snapshot: bool,
) -> MockSpsResult {
    synthesize_mock_sps_with_stars_timed(req, stars, used_active_snapshot, Instant::now())
}

fn synthesize_mock_sps_with_stars_timed(
    req: &MockSpsRequest,
    stars: Vec<SpsStarParticle>,
    used_active_snapshot: bool,
    t0: Instant,
) -> MockSpsResult {
    let preset_spec = req.preset.spec();
    let tel_spec = req.telescope.spec();

    let z = req
        .redshift
        .unwrap_or(preset_spec.default_redshift)
        .clamp(0.005, 6.0);
    let tau_v_ism = req
        .tau_v_ism
        .unwrap_or(preset_spec.default_tau_v_ism)
        .clamp(0.0, 3.5);
    let tau_v_bc = req
        .tau_v_bc
        .unwrap_or(preset_spec.default_tau_v_bc)
        .clamp(0.0, 5.0);
    let power_n = req.cf00_power_n.clamp(0.2, 1.5);
    let exposure_s = req
        .exposure_s
        .unwrap_or(tel_spec.default_exposure_s)
        .clamp(30.0, 100_000.0);
    let mu_lim = req
        .mu_lim
        .unwrap_or(tel_spec.default_mu_lim)
        .clamp(22.0, 32.0);
    let size = req.image_size.clamp(32, 128);
    let n_rad = req.n_radial_bins.clamp(5, 16);

    let dl_mpc = sps_luminosity_distance_mpc(z);
    let kpc_per_arcsec = sps_kpc_per_arcsec(z);
    let half_extent_kpc = preset_spec.half_extent_kpc;
    let fov_kpc = 2.0 * half_extent_kpc;
    let fov_arcsec = fov_kpc / kpc_per_arcsec.max(1e-6);
    let pixel_scale_arcsec = fov_arcsec / size as f64;
    let pixel_area_arcsec2 = pixel_scale_arcsec * pixel_scale_arcsec;

    // 4 pi D_L^2 conversion from L_nu [erg/s/Hz] to F_nu [erg/s/cm^2/Hz]
    let dl_cm = dl_mpc * MPC_CM;
    let inv_4pi_dl2 = 1.0 / (4.0 * PI * dl_cm * dl_cm);

    // 1. Project stars into 3 telescope filter maps (intrinsic & dust-attenuated)
    let n_pix = size * size;
    let mut intr_maps = [vec![0.0; n_pix], vec![0.0; n_pix], vec![0.0; n_pix]];
    let mut att_maps = [vec![0.0; n_pix], vec![0.0; n_pix], vec![0.0; n_pix]];

    // Cache star broadband intrinsic & attenuated fluxes on a compact (age_bin, feh_bin) lookup table
    // in parallel for fast projection while preserving exact flux-space bilinear interpolation.
    let n_age_lut = 16usize;
    let n_feh_lut = 8usize;
    let dust_params = DustScreenParams {
        tau_v_ism,
        tau_v_bc,
        power_n,
    };
    let prepared_bands = [
        PreparedFilterBand::new(&tel_spec.filters[0], z, power_n),
        PreparedFilterBand::new(&tel_spec.filters[1], z, power_n),
        PreparedFilterBand::new(&tel_spec.filters[2], z, power_n),
    ];
    let lut_entries: Vec<([f64; 3], [f64; 3])> = (0..(n_age_lut * n_feh_lut))
        .into_par_iter()
        .map(|idx| {
            let ia = idx / n_feh_lut;
            let iz = idx % n_feh_lut;
            let log_t = -3.0 + (ia as f64 / (n_age_lut - 1) as f64) * 4.13;
            let age = 10.0_f64.powf(log_t);
            let feh = -2.0 + (iz as f64 / (n_feh_lut - 1) as f64) * 2.4;
            let mut intr = [0.0_f64; 3];
            let mut att = [0.0_f64; 3];
            for b in 0..3 {
                let (li, lo) =
                    prepared_bands[b].eval_star(age, feh, dust_params, req.include_nebular);
                intr[b] = li;
                att[b] = lo;
            }
            (intr, att)
        })
        .collect();
    let fa_scale = (n_age_lut - 1) as f64 / 4.13;
    let fa_max = (n_age_lut - 1) as f64;
    let fz_scale = (n_feh_lut - 1) as f64 / 2.4;
    let fz_max = (n_feh_lut - 1) as f64;

    let sample_lut = |log_t: f64, feh_clamped: f64, tau_scale: f64| -> ([f64; 3], [f64; 3]) {
        let fa = ((log_t + 3.0) * fa_scale).clamp(0.0, fa_max);
        let fz = ((feh_clamped + 2.0) * fz_scale).clamp(0.0, fz_max);
        let ia0 = (fa.floor() as usize).min(n_age_lut - 2);
        let iz0 = (fz.floor() as usize).min(n_feh_lut - 2);
        let ta = fa - ia0 as f64;
        let tz = fz - iz0 as f64;

        let i00 = ia0 * n_feh_lut + iz0;
        let i01 = i00 + 1;
        let i10 = i00 + n_feh_lut;
        let i11 = i10 + 1;

        let omt_a = 1.0 - ta;
        let omt_z = 1.0 - tz;
        let w00 = omt_a * omt_z;
        let w01 = omt_a * tz;
        let w10 = ta * omt_z;
        let w11 = ta * tz;

        let (li00, la00) = &lut_entries[i00];
        let (li01, la01) = &lut_entries[i01];
        let (li10, la10) = &lut_entries[i10];
        let (li11, la11) = &lut_entries[i11];

        let mut out_i = [0.0; 3];
        let mut out_a = [0.0; 3];
        for b in 0..3 {
            let vi = w00 * li00[b] + w01 * li01[b] + w10 * li10[b] + w11 * li11[b];
            let va_ref = w00 * la00[b] + w01 * la01[b] + w10 * la10[b] + w11 * la11[b];
            // Modulate local dust optical depth smoothly by tau_scale in flux space
            let eff_trans = if vi > 0.0 {
                let ratio = (va_ref / vi).clamp(1e-6, 1.0);
                if tau_scale == 0.0 {
                    1.0
                } else if (tau_scale - 1.0).abs() <= 1e-12 {
                    ratio
                } else {
                    (tau_scale * ratio.ln()).exp()
                }
            } else {
                1.0
            };
            out_i[b] = vi;
            out_a[b] = vi * eff_trans;
        }
        (out_i, out_a)
    };

    // Bilinear CIC deposition onto pixel grid (Rayon chunked parallel fold/reduce)
    struct StarDepositChunk {
        intr_maps: [Vec<f64>; 3],
        att_maps: [Vec<f64>; 3],
        total_mstar: f64,
        sfr_100myr_mass: f64,
        sum_m_age: f64,
        sum_m_feh: f64,
        sum_lv: f64,
        sum_lv_age: f64,
        tot_mid_flux: f64,
        radii_flux: Vec<(f64, f64)>,
        star_radii: Vec<f64>,
        mid_obs_fnu: Vec<f64>,
        star_lv: Vec<f64>,
    }

    let n_stars = stars.len();
    let max_workers = rayon::current_num_threads().clamp(1, 8);
    let chunk_size = n_stars.div_ceil(max_workers).max(1024);
    let chunk_starts: Vec<usize> = (0..n_stars).step_by(chunk_size).collect();
    let size_minus_1 = size as f64 - 1.0;
    let inv_fov_scale = size_minus_1 / fov_kpc;

    let chunks: Vec<StarDepositChunk> = chunk_starts
        .into_par_iter()
        .map(|start| {
            let end = (start + chunk_size).min(n_stars);
            let len = end - start;
            let mut local_intr = [vec![0.0; n_pix], vec![0.0; n_pix], vec![0.0; n_pix]];
            let mut local_att = [vec![0.0; n_pix], vec![0.0; n_pix], vec![0.0; n_pix]];
            let mut local_mstar = 0.0;
            let mut local_sfr = 0.0;
            let mut local_m_age = 0.0;
            let mut local_m_feh = 0.0;
            let mut local_lv = 0.0;
            let mut local_lv_age = 0.0;
            let mut local_mid_flux = 0.0;
            let mut radii_flux = Vec::with_capacity(len);
            let mut star_radii = Vec::with_capacity(len);
            let mut mid_obs_fnu = Vec::with_capacity(len);
            let mut star_lv = Vec::with_capacity(len);

            for st in &stars[start..end] {
                let log_t = st.age_gyr.clamp(0.001, 13.5).log10();
                let feh_c = st.fe_h.clamp(-2.0, 0.4);
                let (li, la) = sample_lut(log_t, feh_c, st.tau_scale);
                let m = st.mass_msun;
                local_mstar += m;
                if st.age_gyr <= 0.10 {
                    local_sfr += m;
                }
                local_m_age += m * st.age_gyr;
                local_m_feh += m * st.fe_h;
                let lv = m / ssp_mass_to_light_v_from_log_t(log_t, feh_c);
                local_lv += lv;
                local_lv_age += lv * st.age_gyr;
                star_lv.push(lv);

                let r_kpc = (st.x_kpc * st.x_kpc + st.y_kpc * st.y_kpc).sqrt();
                star_radii.push(r_kpc);
                let mid_f = la[1] * m;
                local_mid_flux += mid_f;
                radii_flux.push((r_kpc, mid_f));
                mid_obs_fnu.push(mid_f * inv_4pi_dl2);

                let fx = (st.x_kpc + half_extent_kpc) * inv_fov_scale;
                let fy = (half_extent_kpc - st.y_kpc) * inv_fov_scale;
                if fx < 0.0 || fx >= size_minus_1 || fy < 0.0 || fy >= size_minus_1 {
                    continue;
                }
                let ix = fx.floor() as usize;
                let iy = fy.floor() as usize;
                let wx = fx - ix as f64;
                let wy = fy - iy as f64;
                let omx = 1.0 - wx;
                let omy = 1.0 - wy;
                let row0 = iy * size + ix;
                let row1 = row0 + size;
                let weights = [
                    (row0, omx * omy),
                    (row0 + 1, wx * omy),
                    (row1, omx * wy),
                    (row1 + 1, wx * wy),
                ];

                let m_scale = m * inv_4pi_dl2;
                for b in 0..3 {
                    let f_intr = li[b] * m_scale;
                    let f_att = la[b] * m_scale;
                    for &(pidx, w) in &weights {
                        local_intr[b][pidx] += f_intr * w;
                        local_att[b][pidx] += f_att * w;
                    }
                }
            }

            StarDepositChunk {
                intr_maps: local_intr,
                att_maps: local_att,
                total_mstar: local_mstar,
                sfr_100myr_mass: local_sfr,
                sum_m_age: local_m_age,
                sum_m_feh: local_m_feh,
                sum_lv: local_lv,
                sum_lv_age: local_lv_age,
                tot_mid_flux: local_mid_flux,
                radii_flux,
                star_radii,
                mid_obs_fnu,
                star_lv,
            }
        })
        .collect();

    let mut total_mstar = 0.0;
    let mut sfr_100myr_mass = 0.0;
    let mut sum_m_age = 0.0;
    let mut sum_m_feh = 0.0;
    let mut sum_lv = 0.0;
    let mut sum_lv_age = 0.0;
    let mut tot_mid_flux = 0.0;
    let mut star_radii_flux: Vec<(f64, f64)> = Vec::with_capacity(n_stars);
    let mut star_radii_cache: Vec<f64> = Vec::with_capacity(n_stars);
    let mut star_mid_obs_fnu: Vec<f64> = Vec::with_capacity(n_stars);
    let mut star_lv_cache: Vec<f64> = Vec::with_capacity(n_stars);

    for chunk in chunks {
        for b in 0..3 {
            for i in 0..n_pix {
                intr_maps[b][i] += chunk.intr_maps[b][i];
                att_maps[b][i] += chunk.att_maps[b][i];
            }
        }
        total_mstar += chunk.total_mstar;
        sfr_100myr_mass += chunk.sfr_100myr_mass;
        sum_m_age += chunk.sum_m_age;
        sum_m_feh += chunk.sum_m_feh;
        sum_lv += chunk.sum_lv;
        sum_lv_age += chunk.sum_lv_age;
        tot_mid_flux += chunk.tot_mid_flux;
        star_radii_flux.extend_from_slice(&chunk.radii_flux);
        star_radii_cache.extend_from_slice(&chunk.star_radii);
        star_mid_obs_fnu.extend_from_slice(&chunk.mid_obs_fnu);
        star_lv_cache.extend_from_slice(&chunk.star_lv);
    }

    // Half-light radius R_e from cumulative middle-band flux
    star_radii_flux.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut cum_flux = 0.0;
    let mut re_kpc = half_extent_kpc * 0.25;
    for &(r, f) in &star_radii_flux {
        cum_flux += f;
        if cum_flux >= 0.5 * tot_mid_flux {
            re_kpc = r.max(0.35);
            break;
        }
    }
    let re_arcsec = re_kpc / kpc_per_arcsec.max(1e-6);

    // 2. Apply subtle intrinsic smoothing (0.70 px) and telescope PSF Gaussian convolution
    //    across all 6 independent channels in parallel via Rayon.
    let psf_fwhm_px = tel_spec.psf_fwhm_arcsec / pixel_scale_arcsec.max(1e-5);
    // Cap sigma_px smoothly for very low-z Rubin fields so the galaxy remains visually informative
    let psf_sigma_px = (psf_fwhm_px / 2.354_82).clamp(0.45, 9.5);
    let obs_sigma_px = if req.apply_psf { psf_sigma_px } else { 0.70 };

    let conv_inputs: [(&[f64], f64); 6] = [
        (&intr_maps[0], 0.70),
        (&intr_maps[1], 0.70),
        (&intr_maps[2], 0.70),
        (&att_maps[0], obs_sigma_px),
        (&att_maps[1], obs_sigma_px),
        (&att_maps[2], obs_sigma_px),
    ];
    let mut convolved: Vec<Vec<f64>> = conv_inputs
        .into_par_iter()
        .map(|(img, sig)| convolve_gaussian_2d_separable(img, size, size, sig))
        .collect();
    let obs_2 = convolved.pop().unwrap();
    let obs_1 = convolved.pop().unwrap();
    let obs_0 = convolved.pop().unwrap();
    let intr_2 = convolved.pop().unwrap();
    let intr_1 = convolved.pop().unwrap();
    let intr_0 = convolved.pop().unwrap();
    let intrinsic_smooth = [intr_0, intr_1, intr_2];
    let mut obs_maps = [obs_0, obs_1, obs_2];

    // Integrated AB magnitudes (before noise addition so photometry is exact)
    let mut ab_mag_intrinsic = [0.0; 3];
    let mut ab_mag_observed = [0.0; 3];
    let mut dust_attenuation_mag = [0.0; 3];
    for b in 0..3 {
        let sum_i: f64 = intr_maps[b].iter().sum();
        let sum_o: f64 = obs_maps[b].iter().sum();
        ab_mag_intrinsic[b] = fnu_cgs_to_ab_mag(sum_i);
        ab_mag_observed[b] = fnu_cgs_to_ab_mag(sum_o);
        dust_attenuation_mag[b] = (ab_mag_observed[b] - ab_mag_intrinsic[b]).max(0.0);
    }

    // Calibrated deterministic sky background + Poisson/read noise scaled by exposure_s & mu_lim
    // 1-sigma surface brightness noise per pixel from 5-sigma mu_lim scaled by sqrt(t_ref / t_exp)
    let exp_scale = (tel_spec.default_exposure_s / exposure_s).sqrt();
    let fnu_lim_5sig = ab_sb_to_fnu_cgs_per_arcsec2(mu_lim) * pixel_area_arcsec2;
    let sigma_sky_px = (fnu_lim_5sig / 5.0) * exp_scale;

    let mut peak_mid_signal = 0.0_f64;
    for &v in &obs_maps[1] {
        peak_mid_signal = peak_mid_signal.max(v);
    }
    let peak_snr = if sigma_sky_px > 0.0 {
        (peak_mid_signal / sigma_sky_px).clamp(0.1, 1e5)
    } else {
        1000.0
    };

    if req.apply_noise {
        let mut noise_rng = SplitMix64::new(req.seed ^ 0xA5A5_5A5A_1234_5678);
        for b in 0..3 {
            // Slight wavelength-dependent sky noise weighting
            let band_noise = sigma_sky_px * [1.05, 1.0, 1.15][b];
            let band_noise2 = band_noise * band_noise;
            let shot_scale = band_noise * 0.28;
            for px in &mut obs_maps[b] {
                let sig_pos = px.max(0.0);
                // Shot noise + sky/read background variance (avoids redundant sqrt -> square)
                let tot_sigma = (band_noise2 + sig_pos * shot_scale).sqrt();
                *px += tot_sigma * noise_rng.normal();
            }
        }
    }

    // Compute Lupton+04 asinh RGB stretches with per-band percentile white-balance
    // directly into lupton_asinh_rgb_scaled (zero intermediate 3-band image copies).
    let mut pos_scratch = Vec::with_capacity(n_pix);
    let mut compute_band_scales = |maps: &[Vec<f64>; 3]| -> ([f64; 3], f64) {
        let mut p99_band = [1e-30_f64; 3];
        for b in 0..3 {
            pos_scratch.clear();
            pos_scratch.extend(maps[b].iter().copied().filter(|&v| v > 0.0));
            if !pos_scratch.is_empty() {
                let k = ((pos_scratch.len() as f64 * 0.992) as usize).min(pos_scratch.len() - 1);
                let (_, nth, _) = pos_scratch.select_nth_unstable_by(k, |a, b| a.total_cmp(b));
                p99_band[b] = (*nth).max(1e-35);
            }
        }
        let wb = [0.95, 1.00, 1.12];
        let p99_mid_020 = p99_band[1].powf(0.20);
        let mut scales = [1.0_f64; 3];
        for b in 0..3 {
            let denom = p99_band[b].powf(0.80) * p99_mid_020;
            scales[b] = wb[b] / denom.max(1e-35);
        }
        (scales, 0.14)
    };

    let (intr_scales, intr_stretch) = compute_band_scales(&intrinsic_smooth);
    let (obs_scales, obs_stretch) = compute_band_scales(&obs_maps);
    let rgb_intrinsic = lupton_asinh_rgb_scaled(
        &intrinsic_smooth[0],
        &intrinsic_smooth[1],
        &intrinsic_smooth[2],
        intr_scales,
        intr_stretch,
        8.0,
        0.0,
    );
    let rgb_observed = lupton_asinh_rgb_scaled(
        &obs_maps[0],
        &obs_maps[1],
        &obs_maps[2],
        obs_scales,
        obs_stretch,
        8.0,
        0.0,
    );

    // Effective-radius surface brightness mu_e [mag/arcsec^2]
    let total_mid_obs_fnu: f64 = att_maps[1].iter().sum();
    let area_re_arcsec2 = (PI * re_arcsec * re_arcsec).max(1e-6);
    let mean_sb_within_re = (0.5 * total_mid_obs_fnu) / area_re_arcsec2;
    let mu_e_mag_arcsec2 = fnu_cgs_to_ab_mag(mean_sb_within_re);

    // 3. Integrated Rest-Frame Optical/NIR Spectrum (`3200–10000 Å`) & Lick Indices
    // Group stars into radial bins and compute composite spectra cleanly
    let wave = default_optical_wave_grid(420);
    let mut total_spec_intr = vec![0.0_f64; wave.len()];
    let mut total_spec_att = vec![0.0_f64; wave.len()];

    let r_max_profile = (3.2 * re_kpc).min(half_extent_kpc);
    let dr = r_max_profile / n_rad as f64;
    let inv_dr = 1.0 / dr;
    let mut bin_stars: Vec<Vec<(&SpsStarParticle, f64)>> = vec![Vec::new(); n_rad];
    let mut bin_mid_fnu = vec![0.0_f64; n_rad];
    let mut outer_halo_stars: Vec<&SpsStarParticle> = Vec::new();
    for (((st, &r), &mid_fnu), &lv) in stars
        .iter()
        .zip(star_radii_cache.iter())
        .zip(star_mid_obs_fnu.iter())
        .zip(star_lv_cache.iter())
    {
        if r < r_max_profile {
            let bi = ((r * inv_dr).floor() as usize).min(n_rad - 1);
            bin_stars[bi].push((st, lv));
            bin_mid_fnu[bi] += mid_fnu;
        } else {
            outer_halo_stars.push(st);
        }
    }

    // Precompute Charlot & Fall (2000) wavelength power-law factors once across `wave`
    // and reuse scratch buffers across all radial bins and outer-halo sub-populations.
    let cf00_wave_factors: Vec<f64> = wave
        .iter()
        .map(|&lam| (lam.max(912.0) / 5500.0).powf(-power_n))
        .collect();
    let mut ssp_scratch = vec![0.0_f64; wave.len()];
    let mut bin_spec_intr = vec![0.0_f64; wave.len()];
    let mut bin_spec_att = vec![0.0_f64; wave.len()];

    let mut radial_bins = Vec::with_capacity(n_rad);
    let mut spaxels = Vec::with_capacity(n_rad * 4);
    let mut spaxel_rng = SplitMix64::new(req.seed ^ 0x55AA_33CC);

    let inv_re_kpc = 1.0 / re_kpc.max(0.2);
    let inv_kpc_per_arcsec2 = 1.0 / (kpc_per_arcsec * kpc_per_arcsec).max(1e-8);
    for (bi, group) in bin_stars.iter().enumerate() {
        let r_in = bi as f64 * dr;
        let r_out = (bi + 1) as f64 * dr;
        let r_mid = 0.5 * (r_in + r_out);
        let r_over_re = r_mid * inv_re_kpc;

        if group.is_empty() {
            continue;
        }

        // Split bin into young (<0.15 Gyr), intermediate (0.15-1.5 Gyr), and old (>1.5 Gyr) sub-populations
        // so composite Balmer breaks & Hdelta_A accurately capture multi-age bursts (like E+A!)
        let mut sub_mass = [0.0_f64; 3];
        let mut sub_age = [0.0_f64; 3];
        let mut sub_feh = [0.0_f64; 3];
        let mut sub_tau = [0.0_f64; 3];
        let mut bin_m = 0.0;
        let mut bin_m_age = 0.0;
        let mut bin_lv = 0.0;
        let mut bin_lv_age = 0.0;
        let mut bin_m_feh = 0.0;
        let mut bin_tau = 0.0;

        for &(st, lv) in group {
            let k = if st.age_gyr < 0.15 {
                0
            } else if st.age_gyr < 1.5 {
                1
            } else {
                2
            };
            sub_mass[k] += st.mass_msun;
            sub_age[k] += st.mass_msun * st.age_gyr;
            sub_feh[k] += st.mass_msun * st.fe_h;
            sub_tau[k] += st.mass_msun * st.tau_scale;

            bin_m += st.mass_msun;
            bin_m_age += st.mass_msun * st.age_gyr;
            bin_m_feh += st.mass_msun * st.fe_h;
            bin_tau += st.mass_msun * st.tau_scale;
            bin_lv += lv;
            bin_lv_age += lv * st.age_gyr;
        }

        bin_spec_intr.fill(0.0);
        bin_spec_att.fill(0.0);
        for k in 0..3 {
            if sub_mass[k] <= 0.0 {
                continue;
            }
            let mass_k = sub_mass[k];
            let inv_mass_k = 1.0 / mass_k;
            let mean_a = sub_age[k] * inv_mass_k;
            let mean_z = sub_feh[k] * inv_mass_k;
            let mean_ts = sub_tau[k] * inv_mass_k;
            ssp_spectrum_flambda_into(&wave, mean_a, mean_z, req.include_nebular, &mut ssp_scratch);
            let tau_tot = (tau_v_ism * mean_ts).max(0.0)
                + if mean_a <= CF00_BIRTH_CLOUD_GYR {
                    (tau_v_bc * mean_ts).max(0.0)
                } else {
                    0.0
                };
            if tau_tot == 0.0 {
                for iw in 0..wave.len() {
                    let li = ssp_scratch[iw] * mass_k;
                    bin_spec_intr[iw] += li;
                    bin_spec_att[iw] += li;
                    total_spec_intr[iw] += li;
                    total_spec_att[iw] += li;
                }
            } else {
                let neg_tau = -tau_tot;
                for iw in 0..wave.len() {
                    let li = ssp_scratch[iw] * mass_k;
                    let tr = (neg_tau * cf00_wave_factors[iw]).exp();
                    bin_spec_intr[iw] += li;
                    bin_spec_att[iw] += li * tr;
                    total_spec_intr[iw] += li;
                    total_spec_att[iw] += li * tr;
                }
            }
        }

        let bin_idx = compute_lick_indices(&wave, &bin_spec_att);
        let inv_bin_m = 1.0 / bin_m.max(1.0);
        let mw_age = bin_m_age * inv_bin_m;
        let lw_age = bin_lv_age / bin_lv.max(1e-6);
        let mean_z = bin_m_feh * inv_bin_m;
        let eff_av = 1.086 * tau_v_ism * (bin_tau * inv_bin_m);

        // Annulus surface brightness in selected telescope's middle band
        // (includes tel_spec.filters[1] response, (1 + z) K-correction bandwidth factor,
        // and two-component Charlot & Fall (2000) ISM + birth-cloud dust attenuation)
        let area_kpc2 = PI * (r_out * r_out - r_in * r_in).max(0.01);
        let area_arcsec2 = area_kpc2 * inv_kpc_per_arcsec2;
        let mu_mid = fnu_cgs_to_ab_mag(bin_mid_fnu[bi] / area_arcsec2);

        radial_bins.push(SpsRadialBin {
            r_kpc: r_mid,
            r_over_re,
            mass_weighted_age_gyr: mw_age,
            light_weighted_age_gyr: lw_age,
            fe_h: mean_z,
            dn4000: bin_idx.dn4000,
            hdelta_a: bin_idx.hdelta_a,
            mg_b: bin_idx.mg_b,
            mg_fe_prime: bin_idx.mg_fe_prime,
            av_mag: eff_av,
            mu_mid_mag_arcsec2: mu_mid,
            star_count: group.len(),
        });

        // Emit 4 representative IFU spaxels per radial annulus for Kauffmann+03 scatter plot
        for _ in 0..4 {
            spaxels.push(SpsSpaxelSample {
                r_over_re: (r_over_re + 0.08 * spaxel_rng.normal()).max(0.05),
                dn4000: (bin_idx.dn4000 + 0.035 * spaxel_rng.normal()).clamp(0.95, 2.35),
                hdelta_a: (bin_idx.hdelta_a + 0.42 * spaxel_rng.normal()).clamp(-3.5, 11.5),
                hbeta: (bin_idx.hbeta + 0.25 * spaxel_rng.normal()).clamp(-2.0, 8.5),
                mg_fe_prime: (bin_idx.mg_fe_prime + 0.16 * spaxel_rng.normal()).clamp(0.2, 5.2),
                age_gyr: (lw_age * (1.0 + 0.12 * spaxel_rng.normal())).clamp(0.005, 13.5),
                fe_h: (mean_z + 0.08 * spaxel_rng.normal()).clamp(-2.0, 0.4),
            });
        }
    }

    // Include outer-halo stars (r >= r_max_profile) in the integrated galaxy spectrum
    // without contaminating the outermost radial profile annulus.
    if !outer_halo_stars.is_empty() {
        let mut sub_mass = [0.0_f64; 3];
        let mut sub_age = [0.0_f64; 3];
        let mut sub_feh = [0.0_f64; 3];
        let mut sub_tau = [0.0_f64; 3];
        for st in &outer_halo_stars {
            let k = if st.age_gyr < 0.15 {
                0
            } else if st.age_gyr < 1.5 {
                1
            } else {
                2
            };
            sub_mass[k] += st.mass_msun;
            sub_age[k] += st.mass_msun * st.age_gyr;
            sub_feh[k] += st.mass_msun * st.fe_h;
            sub_tau[k] += st.mass_msun * st.tau_scale;
        }
        for k in 0..3 {
            if sub_mass[k] <= 0.0 {
                continue;
            }
            let mean_a = sub_age[k] / sub_mass[k];
            let mean_z = sub_feh[k] / sub_mass[k];
            let mean_ts = sub_tau[k] / sub_mass[k];
            ssp_spectrum_flambda_into(&wave, mean_a, mean_z, req.include_nebular, &mut ssp_scratch);
            let tau_tot = (tau_v_ism * mean_ts).max(0.0)
                + if mean_a <= CF00_BIRTH_CLOUD_GYR {
                    (tau_v_bc * mean_ts).max(0.0)
                } else {
                    0.0
                };
            let mass_k = sub_mass[k];
            for iw in 0..wave.len() {
                let li = ssp_scratch[iw] * mass_k;
                let tr = (-tau_tot * cf00_wave_factors[iw]).exp();
                total_spec_intr[iw] += li;
                total_spec_att[iw] += li * tr;
            }
        }
    }

    // Radial gradients over 0.05 - 2.2 R_e (zero-allocation linear regression)
    let mut grad_n = 0usize;
    let mut sum_x = 0.0;
    let mut sum_age = 0.0;
    let mut sum_feh = 0.0;
    let mut sum_dn = 0.0;
    for b in &radial_bins {
        if b.r_over_re >= 0.05 && b.r_over_re <= 2.2 {
            grad_n += 1;
            sum_x += b.r_over_re;
            sum_age += b.light_weighted_age_gyr.max(0.005).log10();
            sum_feh += b.fe_h;
            sum_dn += b.dn4000;
        }
    }
    let (grad_log_age_per_re, grad_feh_per_re, grad_dn4000_per_re) = if grad_n >= 2 {
        let inv_n = 1.0 / grad_n as f64;
        let xm = sum_x * inv_n;
        let ym_age = sum_age * inv_n;
        let ym_feh = sum_feh * inv_n;
        let ym_dn = sum_dn * inv_n;
        let mut num_age = 0.0;
        let mut num_feh = 0.0;
        let mut num_dn = 0.0;
        let mut den = 0.0;
        for b in &radial_bins {
            if b.r_over_re >= 0.05 && b.r_over_re <= 2.2 {
                let dx = b.r_over_re - xm;
                num_age += dx * (b.light_weighted_age_gyr.max(0.005).log10() - ym_age);
                num_feh += dx * (b.fe_h - ym_feh);
                num_dn += dx * (b.dn4000 - ym_dn);
                den += dx * dx;
            }
        }
        if den > 1e-12 {
            let inv_den = 1.0 / den;
            (num_age * inv_den, num_feh * inv_den, num_dn * inv_den)
        } else {
            (0.0, 0.0, 0.0)
        }
    } else {
        (0.0, 0.0, 0.0)
    };

    let indices_intrinsic = compute_lick_indices(&wave, &total_spec_intr);
    let indices_attenuated = compute_lick_indices(&wave, &total_spec_att);

    // Normalize integrated spectrum to 5500 A intrinsic flux
    let idx_5500 = wave
        .iter()
        .enumerate()
        .min_by(|a, b| (a.1 - 5500.0).abs().total_cmp(&(b.1 - 5500.0).abs()))
        .map(|(i, _)| i)
        .unwrap_or(0);
    let inv_spec_norm = 1.0 / total_spec_intr[idx_5500].max(1e-30);
    let spectrum: Vec<SpsSpectrumPoint> = wave
        .iter()
        .enumerate()
        .map(|(i, &lam)| {
            let fi = total_spec_intr[i] * inv_spec_norm;
            let fa = total_spec_att[i] * inv_spec_norm;
            let tr = if fi > 1e-30 { (fa / fi).clamp(0.0, 1.0) } else { 1.0 };
            SpsSpectrumPoint {
                wavelength_a: lam,
                f_lambda_intrinsic: fi,
                f_lambda_attenuated: fa,
                transmission: tr,
            }
        })
        .collect();

    // 4. Non-parametric SFH reconstruction in logarithmic lookback-time bins
    let sfh_edges = [
        0.0, 0.03, 0.10, 0.25, 0.50, 1.0, 2.0, 3.5, 5.5, 8.0, 10.5, 13.5,
    ];
    let n_sfh = sfh_edges.len() - 1;
    let mut sfh_mass = vec![0.0_f64; n_sfh];
    for st in &stars {
        for k in 0..n_sfh {
            if st.age_gyr >= sfh_edges[k] && (st.age_gyr < sfh_edges[k + 1] || k == n_sfh - 1) {
                sfh_mass[k] += st.mass_msun;
                break;
            }
        }
    }
    let mut sfh_bins = Vec::with_capacity(n_sfh);
    // Cumulative mass built from oldest (earliest universe) to present (lookback = 0)
    let mut cum_rev = vec![0.0_f64; n_sfh];
    let mut run = 0.0;
    for k in (0..n_sfh).rev() {
        run += sfh_mass[k] / total_mstar.max(1.0);
        cum_rev[k] = run.clamp(0.0, 1.0);
    }
    let mut t50_gyr = 5.0;
    let mut t90_gyr = 1.0;
    let mut found_50 = false;
    let mut found_90 = false;
    for k in (0..n_sfh).rev() {
        let mid_t = 0.5 * (sfh_edges[k] + sfh_edges[k + 1]);
        if !found_50 && cum_rev[k] >= 0.50 {
            t50_gyr = mid_t;
            found_50 = true;
        }
        if !found_90 && cum_rev[k] >= 0.90 {
            t90_gyr = mid_t;
            found_90 = true;
        }
    }
    for k in 0..n_sfh {
        let dt = (sfh_edges[k + 1] - sfh_edges[k]).max(1e-4);
        let mid_t = 0.5 * (sfh_edges[k] + sfh_edges[k + 1]);
        sfh_bins.push(SpsSfhBin {
            lookback_gyr: mid_t,
            dt_gyr: dt,
            sfr_msun_yr: sfh_mass[k] / (dt * 1.0e9),
            mass_fraction: sfh_mass[k] / total_mstar.max(1.0),
            cumulative_mass_frac: cum_rev[k],
        });
    }

    let photometry = SpsPhotometrySummary {
        band_names: [
            tel_spec.filters[0].name.clone(),
            tel_spec.filters[1].name.clone(),
            tel_spec.filters[2].name.clone(),
        ],
        lambda_eff_um: [
            tel_spec.filters[0].lambda_eff_um,
            tel_spec.filters[1].lambda_eff_um,
            tel_spec.filters[2].lambda_eff_um,
        ],
        ab_mag_observed,
        ab_mag_intrinsic,
        dust_attenuation_mag,
        color_bg_obs: ab_mag_observed[0] - ab_mag_observed[1],
        color_gr_obs: ab_mag_observed[1] - ab_mag_observed[2],
        re_kpc,
        re_arcsec,
        mu_e_mag_arcsec2,
        peak_snr,
        psf_fwhm_arcsec: tel_spec.psf_fwhm_arcsec,
        psf_fwhm_px,
        fov_kpc,
        fov_arcsec,
        pixel_scale_arcsec,
    };

    MockSpsResult {
        preset_id: req.preset.id().to_string(),
        preset_label: preset_spec.label,
        used_active_snapshot,
        star_ages_note: None,
        telescope: tel_spec,
        redshift: z,
        luminosity_distance_mpc: dl_mpc,
        kpc_per_arcsec,
        tau_v_ism,
        tau_v_bc,
        cf00_power_n: power_n,
        exposure_s,
        mu_lim,
        apply_psf: req.apply_psf,
        apply_noise: req.apply_noise,
        image_size: size,
        rgb_observed,
        rgb_intrinsic,
        total_mstar_msun: total_mstar,
        log10_mstar_msun: total_mstar.max(1.0).log10(),
        sfr_100myr_msun_yr: sfr_100myr_mass / 1.0e8,
        mass_weighted_age_gyr: sum_m_age / total_mstar.max(1.0),
        light_weighted_age_gyr: sum_lv_age / sum_lv.max(1e-6),
        mean_fe_h: sum_m_feh / total_mstar.max(1.0),
        t50_gyr,
        t90_gyr,
        grad_log_age_per_re,
        grad_feh_per_re,
        grad_dn4000_per_re,
        photometry,
        indices_attenuated,
        indices_intrinsic,
        spectrum,
        radial_bins,
        spaxels,
        sfh_bins,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ---------------------------------------------------------------------------
// Observational Benchmarks (Kauffmann+03 / MaNGA / CALIFA / SAMI)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KauffmannLocusPoint {
    pub dn4000: f64,
    pub hdelta_a: f64,
    pub hdelta_lo: f64,
    pub hdelta_hi: f64,
    pub age_label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SurveyGradientBenchmark {
    pub survey: String,
    pub population: String,
    pub grad_log_age_per_re: f64,
    pub grad_log_age_err: f64,
    pub grad_feh_per_re: f64,
    pub grad_feh_err: f64,
    pub dn4000_re0: f64,
    pub dn4000_re1: f64,
    pub citation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpsBibtexRef {
    pub key: String,
    pub label: String,
    pub bibtex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpsBenchmarksBundle {
    pub telescopes: Vec<TelescopeSpec>,
    pub presets: Vec<SpsPresetSpec>,
    pub kauffmann03_continuous: Vec<KauffmannLocusPoint>,
    pub kauffmann03_burst: Vec<KauffmannLocusPoint>,
    pub manga_califa_gradients: Vec<SurveyGradientBenchmark>,
    pub bibtex_refs: Vec<SpsBibtexRef>,
}

pub fn get_sps_benchmarks() -> SpsBenchmarksBundle {
    // Kauffmann et al. (2003, MNRAS, 341, 33) continuous star-formation & instantaneous burst tracks
    let kauffmann03_continuous = vec![
        KauffmannLocusPoint { dn4000: 1.05, hdelta_a: 4.8, hdelta_lo: 3.6, hdelta_hi: 6.0, age_label: "10 Myr".to_string() },
        KauffmannLocusPoint { dn4000: 1.15, hdelta_a: 6.2, hdelta_lo: 5.0, hdelta_hi: 7.4, age_label: "50 Myr".to_string() },
        KauffmannLocusPoint { dn4000: 1.25, hdelta_a: 5.8, hdelta_lo: 4.6, hdelta_hi: 7.0, age_label: "200 Myr".to_string() },
        KauffmannLocusPoint { dn4000: 1.35, hdelta_a: 4.6, hdelta_lo: 3.5, hdelta_hi: 5.7, age_label: "500 Myr".to_string() },
        KauffmannLocusPoint { dn4000: 1.45, hdelta_a: 3.2, hdelta_lo: 2.2, hdelta_hi: 4.3, age_label: "1 Gyr".to_string() },
        KauffmannLocusPoint { dn4000: 1.58, hdelta_a: 1.6, hdelta_lo: 0.7, hdelta_hi: 2.6, age_label: "2.5 Gyr".to_string() },
        KauffmannLocusPoint { dn4000: 1.72, hdelta_a: 0.2, hdelta_lo: -0.6, hdelta_hi: 1.1, age_label: "5 Gyr".to_string() },
        KauffmannLocusPoint { dn4000: 1.88, hdelta_a: -1.1, hdelta_lo: -1.9, hdelta_hi: -0.3, age_label: "9 Gyr".to_string() },
        KauffmannLocusPoint { dn4000: 2.02, hdelta_a: -1.8, hdelta_lo: -2.6, hdelta_hi: -1.0, age_label: "12 Gyr".to_string() },
    ];

    let kauffmann03_burst = vec![
        KauffmannLocusPoint { dn4000: 1.03, hdelta_a: 3.2, hdelta_lo: 2.4, hdelta_hi: 4.0, age_label: "5 Myr".to_string() },
        KauffmannLocusPoint { dn4000: 1.14, hdelta_a: 7.8, hdelta_lo: 6.8, hdelta_hi: 8.8, age_label: "100 Myr".to_string() },
        KauffmannLocusPoint { dn4000: 1.28, hdelta_a: 9.8, hdelta_lo: 8.8, hdelta_hi: 10.8, age_label: "300 Myr".to_string() },
        KauffmannLocusPoint { dn4000: 1.42, hdelta_a: 8.4, hdelta_lo: 7.4, hdelta_hi: 9.4, age_label: "500 Myr".to_string() },
        KauffmannLocusPoint { dn4000: 1.56, hdelta_a: 5.2, hdelta_lo: 4.2, hdelta_hi: 6.2, age_label: "1 Gyr".to_string() },
        KauffmannLocusPoint { dn4000: 1.75, hdelta_a: 1.4, hdelta_lo: 0.6, hdelta_hi: 2.2, age_label: "3 Gyr".to_string() },
        KauffmannLocusPoint { dn4000: 1.98, hdelta_a: -1.5, hdelta_lo: -2.2, hdelta_hi: -0.8, age_label: "10 Gyr".to_string() },
    ];

    let manga_califa_gradients = vec![
        SurveyGradientBenchmark {
            survey: "MaNGA".to_string(),
            population: "Late-Type Spirals (Goddard+17)".to_string(),
            grad_log_age_per_re: -0.11,
            grad_log_age_err: 0.04,
            grad_feh_per_re: -0.07,
            grad_feh_err: 0.03,
            dn4000_re0: 1.46,
            dn4000_re1: 1.28,
            citation: "Goddard et al. (2017, MNRAS, 466, 4731)".to_string(),
        },
        SurveyGradientBenchmark {
            survey: "MaNGA".to_string(),
            population: "Early-Type Ellipticals (Goddard+17)".to_string(),
            grad_log_age_per_re: -0.02,
            grad_log_age_err: 0.03,
            grad_feh_per_re: -0.12,
            grad_feh_err: 0.03,
            dn4000_re0: 1.94,
            dn4000_re1: 1.84,
            citation: "Goddard et al. (2017, MNRAS, 466, 4731)".to_string(),
        },
        SurveyGradientBenchmark {
            survey: "CALIFA".to_string(),
            population: "Sbc-Sc Disks (Gonzalez Delgado+15)".to_string(),
            grad_log_age_per_re: -0.16,
            grad_log_age_err: 0.05,
            grad_feh_per_re: -0.10,
            grad_feh_err: 0.04,
            dn4000_re0: 1.42,
            dn4000_re1: 1.22,
            citation: "Gonzalez Delgado et al. (2015, A&A, 581, A103)".to_string(),
        },
        SurveyGradientBenchmark {
            survey: "SAMI".to_string(),
            population: "Quenched ETGs (Scott+17)".to_string(),
            grad_log_age_per_re: 0.01,
            grad_log_age_err: 0.04,
            grad_feh_per_re: -0.15,
            grad_feh_err: 0.04,
            dn4000_re0: 1.92,
            dn4000_re1: 1.80,
            citation: "Scott et al. (2017, MNRAS, 472, 2833)".to_string(),
        },
    ];

    SpsBenchmarksBundle {
        telescopes: TelescopeId::all().iter().map(|t| t.spec()).collect(),
        presets: SpsGalaxyPreset::calibrated_presets()
            .iter()
            .map(|p| p.spec())
            .collect(),
        kauffmann03_continuous,
        kauffmann03_burst,
        manga_califa_gradients,
        bibtex_refs: sps_bibtex_refs(),
    }
}

pub fn sps_bibtex_refs() -> Vec<SpsBibtexRef> {
    vec![
        SpsBibtexRef {
            key: "Charlot2000".to_string(),
            label: "Charlot & Fall (2000) Two-Component Dust Model".to_string(),
            bibtex: "@ARTICLE{Charlot2000,\n  author = {{Charlot}, S. and {Fall}, S.~M.},\n  title = \"{A Simple Model for the Absorption of Starlight by Dust in Galaxies}\",\n  journal = {\\apj},\n  year = 2000,\n  volume = {539},\n  pages = {718-731},\n  doi = {10.1086/309250}\n}".to_string(),
        },
        SpsBibtexRef {
            key: "Bruzual2003".to_string(),
            label: "Bruzual & Charlot (2003) Stellar Population Synthesis".to_string(),
            bibtex: "@ARTICLE{Bruzual2003,\n  author = {{Bruzual}, G. and {Charlot}, S.},\n  title = \"{Stellar population synthesis at the resolution of 2003}\",\n  journal = {\\mnras},\n  year = 2003,\n  volume = {344},\n  pages = {1000-1028},\n  doi = {10.1046/j.1365-8711.2003.06897.x}\n}".to_string(),
        },
        SpsBibtexRef {
            key: "Balogh1999".to_string(),
            label: "Balogh et al. (1999) Narrow Dn(4000) Index".to_string(),
            bibtex: "@ARTICLE{Balogh1999,\n  author = {{Balogh}, M.~L. and {Morris}, S.~L. and {Yee}, H.~K.~C. and {Carlberg}, R.~G. and {Ellingson}, E.},\n  title = \"{Differential Galaxy Evolution in Cluster and Field Galaxies at z ~ 0.3}\",\n  journal = {\\apj},\n  year = 1999,\n  volume = {527},\n  pages = {54-79},\n  doi = {10.1086/308056}\n}".to_string(),
        },
        SpsBibtexRef {
            key: "Worthey1997".to_string(),
            label: "Worthey & Ottaviani (1997) H-delta_A Lick Index".to_string(),
            bibtex: "@ARTICLE{Worthey1997,\n  author = {{Worthey}, G. and {Ottaviani}, D.~L.},\n  title = \"{Hgamma and Hdelta Absorption Features in Stars and Stellar Populations}\",\n  journal = {\\apjs},\n  year = 1997,\n  volume = {111},\n  pages = {377-386},\n  doi = {10.1086/313021}\n}".to_string(),
        },
        SpsBibtexRef {
            key: "Kauffmann2003".to_string(),
            label: "Kauffmann et al. (2003) Dn(4000)-Hdelta_A SFH Plane".to_string(),
            bibtex: "@ARTICLE{Kauffmann2003,\n  author = {{Kauffmann}, G. and {Heckman}, T.~M. and {White}, S.~D.~M. and others},\n  title = \"{Stellar masses and star formation histories for 10^5 galaxies from the Sloan Digital Sky Survey}\",\n  journal = {\\mnras},\n  year = 2003,\n  volume = {341},\n  pages = {33-53},\n  doi = {10.1046/j.1365-8711.2003.06291.x}\n}".to_string(),
        },
        SpsBibtexRef {
            key: "Lupton2004".to_string(),
            label: "Lupton et al. (2004) Asinh Color-Preserving RGB".to_string(),
            bibtex: "@ARTICLE{Lupton2004,\n  author = {{Lupton}, R. and {Blanton}, M.~R. and {Fekete}, G. and {Hogg}, D.~W. and {O'Mullane}, W. and {Szalay}, A. and {Wherry}, N.},\n  title = \"{Preparing Red-Green-Blue Images from CCD Data}\",\n  journal = {\\pasp},\n  year = 2004,\n  volume = {116},\n  pages = {133-137},\n  doi = {10.1086/382245}\n}".to_string(),
        },
        SpsBibtexRef {
            key: "Goddard2017".to_string(),
            label: "Goddard et al. (2017) MaNGA Radial Age & [Fe/H] Gradients".to_string(),
            bibtex: "@ARTICLE{Goddard2017,\n  author = {{Goddard}, D. and {Thomas}, D. and {Maraston}, C. and others},\n  title = \"{SDSS-IV MaNGA: Spatially resolved star formation histories in galaxies as a function of galaxy mass and type}\",\n  journal = {\\mnras},\n  year = 2017,\n  volume = {466},\n  pages = {4731-4758},\n  doi = {10.1093/mnras/stw3371}\n}".to_string(),
        },
    ]
}

// ---------------------------------------------------------------------------
// Publication Exporters (RFC-4180 CSV, ApJ deluxetable* LaTeX, ADS BibTeX)
// ---------------------------------------------------------------------------

/// An age for a table, or `missing` when the file records none.
fn age_cell(gyr: f64, digits: usize, missing: &str) -> String {
    if gyr.is_nan() { missing.to_string() } else { format!("{gyr:.digits$}") }
}

pub fn format_sps_csv(res: &MockSpsResult) -> String {
    let mut out = res.star_ages_note.as_ref().map_or(String::new(), |note| format!("# {note}\n"));
    out.push_str(
        "r_kpc,r_over_re,mass_weighted_age_gyr,light_weighted_age_gyr,fe_h_dex,dn4000,hdelta_a_angstrom,mg_b_angstrom,mg_fe_prime_angstrom,av_mag,mu_mid_mag_arcsec2,star_count\n",
    );
    for b in &res.radial_bins {
        out.push_str(&format!(
            "{:.4},{:.4},{},{},{:.4},{:.4},{:.4},{:.4},{:.4},{:.4},{:.3},{}\n",
            b.r_kpc,
            b.r_over_re,
            age_cell(b.mass_weighted_age_gyr, 4, ""),
            age_cell(b.light_weighted_age_gyr, 4, ""),
            b.fe_h,
            b.dn4000,
            b.hdelta_a,
            b.mg_b,
            b.mg_fe_prime,
            b.av_mag,
            b.mu_mid_mag_arcsec2,
            b.star_count,
        ));
    }
    out
}

pub fn format_sps_apj_latex(res: &MockSpsResult) -> String {
    let mut tex = String::new();
    tex.push_str("\\begin{deluxetable*}{lccccccc}\n");
    tex.push_str("\\tablecaption{Spatially Resolved SPS, Lick Indices, and Mock Photometry Summary}\n");
    tex.push_str("\\tablehead{\n");
    tex.push_str("  \\colhead{$R/R_e$} & \\colhead{Age$_{\\rm LW}$ (Gyr)} & \\colhead{[Fe/H] (dex)} & \\colhead{$D_n(4000)$} & \\colhead{H$\\delta_A$ (\\AA)} & \\colhead{Mg\\,$b$ (\\AA)} & \\colhead{[MgFe]$'$ (\\AA)} & \\colhead{$A_V$ (mag)}\n");
    tex.push_str("}\n\\startdata\n");
    for b in &res.radial_bins {
        tex.push_str(&format!(
            "  {:.2} & {} & {:+.2} & {:.3} & {:.2} & {:.2} & {:.2} & {:.2} \\\\\n",
            b.r_over_re,
            age_cell(b.light_weighted_age_gyr, 2, "\\nodata"),
            b.fe_h,
            b.dn4000,
            b.hdelta_a,
            b.mg_b,
            b.mg_fe_prime,
            b.av_mag
        ));
    }
    tex.push_str("\\hline\n");
    tex.push_str(&format!(
        "  Integrated ({}) & {} & {:+.2} & {:.3} & {:.2} & {:.2} & {:.2} & {:.2} \\\\\n",
        res.telescope.name,
        age_cell(res.light_weighted_age_gyr, 2, "\\nodata"),
        res.mean_fe_h,
        res.indices_attenuated.dn4000,
        res.indices_attenuated.hdelta_a,
        res.indices_attenuated.mg_b,
        res.indices_attenuated.mg_fe_prime,
        1.086 * res.tau_v_ism
    ));
    tex.push_str("\\enddata\n");
    tex.push_str(&format!(
        "\\tablecomments{{Model: {}, $z={:.3}$, $\\log(M_\\star/M_\\odot)={:.2}$, $R_e={:.2}$\\,kpc, bands {}/{}/{} = {:.2}/{:.2}/{:.2}\\,AB mag.{}}}\n",
        res.preset_label.replace('&', "\\&"),
        res.redshift,
        res.log10_mstar_msun,
        res.photometry.re_kpc,
        res.photometry.band_names[0],
        res.photometry.band_names[1],
        res.photometry.band_names[2],
        res.photometry.ab_mag_observed[0],
        res.photometry.ab_mag_observed[1],
        res.photometry.ab_mag_observed[2],
        res.star_ages_note.as_ref().map_or(String::new(), |note| format!(" {note}.")),
    ));
    tex.push_str("\\end{deluxetable*}\n");
    tex
}

pub fn format_sps_bibtex() -> String {
    sps_bibtex_refs()
        .into_iter()
        .map(|r| r.bibtex)
        .collect::<Vec<_>>()
        .join("\n\n")
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_dn4000_monotonic_increase_from_young_to_old_ssps() {
        let wave = default_optical_wave_grid(480);
        let ages = [0.01, 0.05, 0.20, 0.50, 1.0, 3.0, 6.0, 10.0];
        let mut prev_dn = 0.0;
        let mut dn_values = Vec::new();
        for &age in &ages {
            let fl = ssp_spectrum_flambda(&wave, age, 0.0, false);
            let idx = compute_lick_indices(&wave, &fl);
            assert!(idx.dn4000.is_finite());
            assert!(
                idx.dn4000 > prev_dn,
                "Dn(4000) must increase monotonically with age: age={age}, dn={}, prev={prev_dn}",
                idx.dn4000
            );
            prev_dn = idx.dn4000;
            dn_values.push(idx.dn4000);
        }
        // Young 10 Myr SSP: Dn(4000) ~ 1.0 - 1.15
        assert!(
            (0.98..=1.15).contains(&dn_values[0]),
            "10 Myr Dn(4000) out of range: {}",
            dn_values[0]
        );
        // Old 10 Gyr SSP: Dn(4000) ~ 1.75 - 2.15
        let old_dn = *dn_values.last().unwrap();
        assert!(
            (1.75..=2.15).contains(&old_dn),
            "10 Gyr Dn(4000) out of range: {old_dn}"
        );
    }

    #[test]
    fn test_charlot_fall_dust_attenuates_uv_optical_more_than_nir() {
        let tau_uv = charlot_fall_tau(3500.0, 0.005, 0.5, 1.0, CF00_DEFAULT_POWER_N);
        let tau_opt = charlot_fall_tau(5500.0, 0.005, 0.5, 1.0, CF00_DEFAULT_POWER_N);
        let tau_nir = charlot_fall_tau(22000.0, 0.005, 0.5, 1.0, CF00_DEFAULT_POWER_N);
        assert!(tau_uv > tau_opt && tau_opt > tau_nir);

        let tr_uv = charlot_fall_transmission(3500.0, 0.005, 0.5, 1.0, CF00_DEFAULT_POWER_N);
        let tr_nir = charlot_fall_transmission(22000.0, 0.005, 0.5, 1.0, CF00_DEFAULT_POWER_N);
        assert!(
            tr_uv < tr_nir,
            "UV transmission ({tr_uv}) must be strictly lower than NIR ({tr_nir})"
        );

        // Young stars (<10 Myr) get extra birth-cloud attenuation compared to old stars (>10 Myr)
        let tr_young = charlot_fall_transmission(5500.0, 0.005, 0.4, 0.8, CF00_DEFAULT_POWER_N);
        let tr_old = charlot_fall_transmission(5500.0, 0.5, 0.4, 0.8, CF00_DEFAULT_POWER_N);
        assert!(tr_young < tr_old);
    }

    #[test]
    fn test_psf_convolution_conserves_total_flux_to_sub_1e6() {
        let w = 64usize;
        let h = 64usize;
        let mut img = vec![0.0_f64; w * h];
        // Put point sources both at center and near borders
        img[32 * w + 32] = 100.0;
        img[2 * w + 3] = 25.0;
        img[61 * w + 60] = 42.5;
        let sum_in: f64 = img.iter().sum();

        for &sigma in &[0.6, 1.5, 3.2, 6.0] {
            let conv = convolve_gaussian_2d_separable(&img, w, h, sigma);
            let sum_out: f64 = conv.iter().sum();
            let rel_err = (sum_out - sum_in).abs() / sum_in;
            assert!(
                rel_err < 1e-6,
                "PSF convolution flux conservation failed for sigma={sigma}: rel_err={rel_err}"
            );
        }
    }

    #[test]
    fn test_all_four_telescopes_and_presets_produce_finite_outputs() {
        for &tel in &TelescopeId::all() {
            for &preset in &SpsGalaxyPreset::calibrated_presets() {
                let req = MockSpsRequest {
                    preset,
                    telescope: tel,
                    image_size: 64,
                    ..Default::default()
                };
                let res = synthesize_mock_sps(&req, None);
                assert_eq!(res.rgb_observed.len(), 64 * 64 * 3);
                assert_eq!(res.rgb_intrinsic.len(), 64 * 64 * 3);
                assert!(res.rgb_observed.iter().any(|&v| v > 20));
                assert!(res.indices_attenuated.dn4000.is_finite());
                assert!(res.indices_attenuated.hdelta_a.is_finite());
                assert!(res.indices_attenuated.mg_b.is_finite());
                assert!(res.indices_attenuated.mg_fe_prime.is_finite());
                assert!(res.photometry.re_kpc.is_finite() && res.photometry.re_kpc > 0.0);
                for &m in &res.photometry.ab_mag_observed {
                    assert!(m.is_finite());
                }
                assert!(!res.radial_bins.is_empty());
                assert!(!res.sfh_bins.is_empty());
            }
        }
        // Verify Post-Starburst E+A has stronger Hdelta_A than old elliptical
        let psb = synthesize_mock_sps(
            &MockSpsRequest {
                preset: SpsGalaxyPreset::PostStarburstEa,
                telescope: TelescopeId::RomanWfi,
                image_size: 64,
                ..Default::default()
            },
            None,
        );
        let etg = synthesize_mock_sps(
            &MockSpsRequest {
                preset: SpsGalaxyPreset::Tng50Elliptical,
                telescope: TelescopeId::HstWfc3,
                image_size: 64,
                ..Default::default()
            },
            None,
        );
        assert!(
            psb.indices_attenuated.hdelta_a > etg.indices_attenuated.hdelta_a + 1.5,
            "E+A Hdelta_A ({}) should exceed quenched elliptical ({})",
            psb.indices_attenuated.hdelta_a,
            etg.indices_attenuated.hdelta_a
        );
        assert!(
            etg.indices_attenuated.dn4000 > psb.indices_attenuated.dn4000,
            "Quenched elliptical Dn4000 ({}) should exceed E+A ({})",
            etg.indices_attenuated.dn4000,
            psb.indices_attenuated.dn4000
        );
    }

    #[test]
    fn test_outer_halo_stars_excluded_from_outermost_radial_annulus() {
        // Construct a controlled galaxy with >50% of flux at r = 1.0 kpc so re_kpc = 1.0 kpc
        // and r_max_profile = 3.2 * re_kpc = 3.2 kpc identically both before and after adding
        // outer-halo stars at r = 5.0 kpc (> 3.2 Re, < half_extent_kpc).
        let mut base_stars = Vec::new();
        // 60 inner stars at r = 1.0 kpc (old, solar metallicity)
        for i in 0..60 {
            let theta = 2.0 * PI * (i as f64 / 60.0);
            base_stars.push(SpsStarParticle {
                x_kpc: 1.0 * theta.cos(),
                y_kpc: 1.0 * theta.sin(),
                mass_msun: 1.0e8,
                age_gyr: 5.0,
                fe_h: 0.0,
                tau_scale: 1.0,
            });
        }
        // 20 mid-disk stars at r = 2.0 kpc
        for i in 0..20 {
            let theta = 2.0 * PI * (i as f64 / 20.0);
            base_stars.push(SpsStarParticle {
                x_kpc: 2.0 * theta.cos(),
                y_kpc: 2.0 * theta.sin(),
                mass_msun: 5.0e7,
                age_gyr: 4.0,
                fe_h: -0.2,
                tau_scale: 1.0,
            });
        }
        // 10 stars in outermost profile annulus [2.56, 3.20) kpc for n_rad = 5
        for i in 0..10 {
            let theta = 2.0 * PI * (i as f64 / 10.0);
            base_stars.push(SpsStarParticle {
                x_kpc: 2.9 * theta.cos(),
                y_kpc: 2.9 * theta.sin(),
                mass_msun: 2.0e7,
                age_gyr: 6.0,
                fe_h: -0.4,
                tau_scale: 1.0,
            });
        }

        let mut with_outer_halo = base_stars.clone();
        // Add 25 young, metal-poor outer-halo stars at r = 5.0 kpc (> 3.2 Re = 3.2 kpc).
        // Total flux at r = 1.0 kpc remains >50% of total so re_kpc stays 1.0 kpc.
        for i in 0..25 {
            let theta = 2.0 * PI * (i as f64 / 25.0);
            with_outer_halo.push(SpsStarParticle {
                x_kpc: 5.0 * theta.cos(),
                y_kpc: 5.0 * theta.sin(),
                mass_msun: 1.0e7,
                age_gyr: 0.05,
                fe_h: -1.5,
                tau_scale: 0.2,
            });
        }

        let req = MockSpsRequest {
            preset: SpsGalaxyPreset::Fire2Spiral,
            telescope: TelescopeId::JwstNircam,
            redshift: Some(0.10),
            tau_v_ism: Some(0.3),
            tau_v_bc: Some(0.7),
            n_radial_bins: 5,
            image_size: 48,
            apply_noise: false,
            ..Default::default()
        };

        let res_base = synthesize_mock_sps_with_stars(&req, base_stars, false);
        let res_halo = synthesize_mock_sps_with_stars(&req, with_outer_halo, false);

        assert!(
            (res_base.photometry.re_kpc - 1.0).abs() < 1e-12
                && (res_halo.photometry.re_kpc - 1.0).abs() < 1e-12,
            "Expected identical re_kpc = 1.0 kpc (got {} vs {})",
            res_base.photometry.re_kpc,
            res_halo.photometry.re_kpc
        );

        let last_base = res_base.radial_bins.last().unwrap();
        let last_halo = res_halo.radial_bins.last().unwrap();
        assert_eq!(
            last_base.star_count, last_halo.star_count,
            "Outer halo stars at r > 3.2 Re must not enter outermost radial bin"
        );
        assert!(
            (last_base.mu_mid_mag_arcsec2 - last_halo.mu_mid_mag_arcsec2).abs() < 1e-12,
            "Outer halo stars must not create an outer-bin SB spike: base={}, halo={}",
            last_base.mu_mid_mag_arcsec2,
            last_halo.mu_mid_mag_arcsec2
        );
        assert!(
            (last_base.light_weighted_age_gyr - last_halo.light_weighted_age_gyr).abs() < 1e-12,
            "Outer halo stars must not bias outermost bin age"
        );
        assert!(
            (last_base.fe_h - last_halo.fe_h).abs() < 1e-12,
            "Outer halo stars must not bias outermost bin [Fe/H]"
        );

        // Outer halo stars must still be accounted for in total stellar mass and integrated spectrum
        assert!(res_halo.total_mstar_msun > res_base.total_mstar_msun + 2.0e8);
        assert!(
            res_halo.indices_attenuated.dn4000 < res_base.indices_attenuated.dn4000,
            "Young outer halo stars must still contribute to integrated spectrum Dn4000"
        );

        // Verify Tng50Elliptical preset has no artificial brightening spike in the outermost bin
        let etg = synthesize_mock_sps(
            &MockSpsRequest {
                preset: SpsGalaxyPreset::Tng50Elliptical,
                telescope: TelescopeId::HstWfc3,
                n_radial_bins: 8,
                image_size: 48,
                apply_noise: false,
                ..Default::default()
            },
            None,
        );
        let nb = etg.radial_bins.len();
        assert!(nb >= 4);
        assert!(
            etg.radial_bins[nb - 1].mu_mid_mag_arcsec2 > etg.radial_bins[nb - 2].mu_mid_mag_arcsec2,
            "Tng50Elliptical outermost bin ({}) must be fainter than previous bin ({})",
            etg.radial_bins[nb - 1].mu_mid_mag_arcsec2,
            etg.radial_bins[nb - 2].mu_mid_mag_arcsec2
        );
    }

    #[test]
    fn test_radial_mu_mid_matches_analytical_filter_redshift_and_birth_cloud() {
        // Pick an exact LUT grid point (ia = 10, iz = 5, tau_scale = 1.0) so bilinear LUT
        // evaluation equals star_filter_lnu_per_msun to machine precision.
        let age_grid = 10.0_f64.powf(-3.0 + (10.0 / 15.0) * 4.13);
        let feh_grid = -2.0 + (5.0 / 7.0) * 2.4;

        let make_two_ring_stars = |age_gyr: f64, fe_h: f64| -> Vec<SpsStarParticle> {
            let mut stars = Vec::new();
            // 60 stars at r = 1.0 kpc -> sets re_kpc = 1.0 kpc, r_max_profile = 3.2 kpc
            // With n_rad = 8, dr = 0.4 kpc: r = 1.0 kpc sits in bin 2 [0.8, 1.2) kpc
            for i in 0..60 {
                let th = 2.0 * PI * (i as f64 / 60.0);
                stars.push(SpsStarParticle {
                    x_kpc: 1.0 * th.cos(),
                    y_kpc: 1.0 * th.sin(),
                    mass_msun: 2.0e8,
                    age_gyr,
                    fe_h,
                    tau_scale: 1.0,
                });
            }
            // 20 stars at r = 2.2 kpc -> sits in bin 5 [2.0, 2.4) kpc
            for i in 0..20 {
                let th = 2.0 * PI * (i as f64 / 20.0);
                stars.push(SpsStarParticle {
                    x_kpc: 2.2 * th.cos(),
                    y_kpc: 2.2 * th.sin(),
                    mass_msun: 1.0e8,
                    age_gyr,
                    fe_h,
                    tau_scale: 1.0,
                });
            }
            stars
        };

        let tau_v_ism = 0.4;
        let tau_v_bc = 0.9;
        let power_n = CF00_DEFAULT_POWER_N;

        // 1. Exact analytical match across all 4 telescopes and low/high redshift
        for &tel in &TelescopeId::all() {
            for &z in &[0.05, 2.50] {
                let req = MockSpsRequest {
                    preset: SpsGalaxyPreset::Fire2Spiral,
                    telescope: tel,
                    redshift: Some(z),
                    tau_v_ism: Some(tau_v_ism),
                    tau_v_bc: Some(tau_v_bc),
                    cf00_power_n: power_n,
                    include_nebular: true,
                    n_radial_bins: 8,
                    image_size: 48,
                    apply_noise: false,
                    ..Default::default()
                };
                let res = synthesize_mock_sps_with_stars(
                    &req,
                    make_two_ring_stars(age_grid, feh_grid),
                    false,
                );

                let tel_spec = tel.spec();
                let dl_cm = sps_luminosity_distance_mpc(z) * MPC_CM;
                let inv_4pi_dl2 = 1.0 / (4.0 * PI * dl_cm * dl_cm);
                let kpc_per_arcsec = sps_kpc_per_arcsec(z);
                let (_, lnu_obs_per_msun) = star_filter_lnu_per_msun(
                    age_grid,
                    feh_grid,
                    z,
                    &tel_spec.filters[1],
                    DustScreenParams {
                        tau_v_ism,
                        tau_v_bc,
                        power_n,
                    },
                    true,
                );

                // Check bin at r = 2.2 kpc (r_in = 2.0, r_out = 2.4 kpc, mass = 20 * 1e8 Msun)
                let bin5 = res
                    .radial_bins
                    .iter()
                    .find(|b| (b.r_kpc - 2.2).abs() < 1e-6)
                    .expect("expected radial bin centered at 2.2 kpc");
                let area_kpc2 = PI * (2.4_f64 * 2.4 - 2.0 * 2.0);
                let area_arcsec2 = area_kpc2 / (kpc_per_arcsec * kpc_per_arcsec);
                let expected_fnu = (20.0 * 1.0e8) * lnu_obs_per_msun * inv_4pi_dl2;
                let expected_mu = fnu_cgs_to_ab_mag(expected_fnu / area_arcsec2);

                assert!(
                    (bin5.mu_mid_mag_arcsec2 - expected_mu).abs() < 1e-9,
                    "mu_mid mismatch for {:?} at z={}: got {}, expected {}",
                    tel,
                    z,
                    bin5.mu_mid_mag_arcsec2,
                    expected_mu
                );
            }
        }

        // 2. Telescope filter sensitivity: switching Rubin r (0.62 um) -> JWST F200W (2.00 um)
        // must shift radial mu_mid by the exact middle-band integrated AB mag difference
        let req_rubin = MockSpsRequest {
            preset: SpsGalaxyPreset::Fire2Spiral,
            telescope: TelescopeId::RubinLsst,
            redshift: Some(0.30),
            tau_v_ism: Some(tau_v_ism),
            tau_v_bc: Some(tau_v_bc),
            n_radial_bins: 8,
            image_size: 48,
            apply_noise: false,
            ..Default::default()
        };
        let req_jwst = MockSpsRequest {
            telescope: TelescopeId::JwstNircam,
            ..req_rubin.clone()
        };
        let res_rubin =
            synthesize_mock_sps_with_stars(&req_rubin, make_two_ring_stars(age_grid, feh_grid), false);
        let res_jwst =
            synthesize_mock_sps_with_stars(&req_jwst, make_two_ring_stars(age_grid, feh_grid), false);
        let d_mu = res_jwst.radial_bins[0].mu_mid_mag_arcsec2
            - res_rubin.radial_bins[0].mu_mid_mag_arcsec2;
        let d_mag = res_jwst.photometry.ab_mag_observed[1] - res_rubin.photometry.ab_mag_observed[1];
        assert!(
            d_mu.abs() > 0.25,
            "Switching telescope middle filter (Rubin r -> JWST F200W) must change mu_mid (got d_mu={d_mu})"
        );
        assert!(
            (d_mu - d_mag).abs() < 1e-6,
            "Radial mu_mid filter shift ({d_mu}) must match integrated mid-band mag shift ({d_mag})"
        );

        // 3. Birth-cloud attenuation tau_v_bc must attenuate young (<10 Myr) stars in mu_mid
        let young_age = 10.0_f64.powf(-3.0 + (2.0 / 15.0) * 4.13); // ~0.00355 Gyr < 0.01 Gyr
        let req_no_bc = MockSpsRequest {
            preset: SpsGalaxyPreset::Fire2Spiral,
            telescope: TelescopeId::HstWfc3,
            redshift: Some(0.10),
            tau_v_ism: Some(0.0),
            tau_v_bc: Some(0.0),
            n_radial_bins: 8,
            image_size: 48,
            apply_noise: false,
            ..Default::default()
        };
        let req_with_bc = MockSpsRequest {
            tau_v_bc: Some(2.0),
            ..req_no_bc.clone()
        };
        let res_no_bc = synthesize_mock_sps_with_stars(
            &req_no_bc,
            make_two_ring_stars(young_age, feh_grid),
            false,
        );
        let res_with_bc = synthesize_mock_sps_with_stars(
            &req_with_bc,
            make_two_ring_stars(young_age, feh_grid),
            false,
        );
        let d_mu_bc = res_with_bc.radial_bins[0].mu_mid_mag_arcsec2
            - res_no_bc.radial_bins[0].mu_mid_mag_arcsec2;
        let d_mag_bc =
            res_with_bc.photometry.ab_mag_observed[1] - res_no_bc.photometry.ab_mag_observed[1];
        assert!(
            d_mu_bc > 0.5,
            "Birth-cloud tau_v_bc=2.0 must significantly dim young-star mu_mid (got d_mu_bc={d_mu_bc})"
        );
        assert!(
            (d_mu_bc - d_mag_bc).abs() < 1e-6,
            "Birth-cloud mu_mid dimming ({d_mu_bc}) must match integrated mid-band dimming ({d_mag_bc})"
        );
    }

    #[test]
    fn test_radial_mu_mid_cosmological_one_plus_z_scaling() {
        let age_grid = 10.0_f64.powf(-3.0 + (9.0 / 15.0) * 4.13);
        let feh_grid = -2.0 + (4.0 / 7.0) * 2.4;
        let mut stars = Vec::new();
        for i in 0..48 {
            let th = 2.0 * PI * (i as f64 / 48.0);
            stars.push(SpsStarParticle {
                x_kpc: 1.0 * th.cos(),
                y_kpc: 1.0 * th.sin(),
                mass_msun: 5.0e8,
                age_gyr: age_grid,
                fe_h: feh_grid,
                tau_scale: 1.0,
            });
        }

        let z1 = 0.05;
        let z2 = 2.50;
        let req1 = MockSpsRequest {
            preset: SpsGalaxyPreset::JwstHighzClumpy,
            telescope: TelescopeId::JwstNircam,
            redshift: Some(z1),
            tau_v_ism: Some(0.25),
            tau_v_bc: Some(0.60),
            n_radial_bins: 8,
            image_size: 48,
            apply_noise: false,
            ..Default::default()
        };
        let req2 = MockSpsRequest {
            redshift: Some(z2),
            ..req1.clone()
        };
        let res1 = synthesize_mock_sps_with_stars(&req1, stars.clone(), false);
        let res2 = synthesize_mock_sps_with_stars(&req2, stars, false);

        // Compare observed surface-brightness dimming delta_mu against exact Tolman + K-correction:
        // mu(z) = -2.5 log10( F_nu / A_arcsec2 / ZP ), where F_nu ~ (1+z) L_nu_rest / D_L^2
        // and A_arcsec2 ~ A_kpc2 / kpc_per_arcsec^2.
        let dust = DustScreenParams {
            tau_v_ism: 0.25,
            tau_v_bc: 0.60,
            power_n: CF00_DEFAULT_POWER_N,
        };
        let band = &TelescopeId::JwstNircam.spec().filters[1];
        let (_, lnu1) = star_filter_lnu_per_msun(age_grid, feh_grid, z1, band, dust, true);
        let (_, lnu2) = star_filter_lnu_per_msun(age_grid, feh_grid, z2, band, dust, true);
        let dl1 = sps_luminosity_distance_mpc(z1);
        let dl2 = sps_luminosity_distance_mpc(z2);
        let kpa1 = sps_kpc_per_arcsec(z1);
        let kpa2 = sps_kpc_per_arcsec(z2);

        let expected_delta_mu =
            2.5 * ((dl2 * dl2 / (dl1 * dl1)) * (kpa1 * kpa1 / (kpa2 * kpa2)) * (lnu1 / lnu2))
                .log10();
        let actual_delta_mu =
            res2.radial_bins[0].mu_mid_mag_arcsec2 - res1.radial_bins[0].mu_mid_mag_arcsec2;

        assert!(
            (actual_delta_mu - expected_delta_mu).abs() < 1e-9,
            "Cosmological (1+z) SB scaling mismatch: got {actual_delta_mu}, expected {expected_delta_mu}"
        );

        // Also check JwstHighzClumpy at z = 2.50: flux-weighted mean SB within R_e should agree
        // closely with photometry.mu_e_mag_arcsec2 (previously off by > +1.36 mag/arcsec^2).
        let clumpy = synthesize_mock_sps(
            &MockSpsRequest {
                preset: SpsGalaxyPreset::JwstHighzClumpy,
                telescope: TelescopeId::JwstNircam,
                redshift: Some(2.50),
                n_radial_bins: 12,
                image_size: 64,
                apply_noise: false,
                ..Default::default()
            },
            None,
        );
        let dr = (3.2 * clumpy.photometry.re_kpc)
            .min(SpsGalaxyPreset::JwstHighzClumpy.spec().half_extent_kpc)
            / 12.0;
        let kpa = clumpy.kpc_per_arcsec;
        let mut fnu_within_re = 0.0;
        let mut area_within_re = 0.0;
        for b in &clumpy.radial_bins {
            if b.r_kpc <= clumpy.photometry.re_kpc {
                let r_in = (b.r_kpc - 0.5 * dr).max(0.0);
                let r_out = b.r_kpc + 0.5 * dr;
                let a_arcsec2 = PI * (r_out * r_out - r_in * r_in) / (kpa * kpa);
                fnu_within_re += ab_sb_to_fnu_cgs_per_arcsec2(b.mu_mid_mag_arcsec2) * a_arcsec2;
                area_within_re += a_arcsec2;
            }
        }
        let mu_re_from_bins = fnu_cgs_to_ab_mag(fnu_within_re / area_within_re);
        assert!(
            (mu_re_from_bins - clumpy.photometry.mu_e_mag_arcsec2).abs() < 0.35,
            "JwstHighzClumpy z=2.50 radial SB within R_e ({mu_re_from_bins}) must match mu_e ({})",
            clumpy.photometry.mu_e_mag_arcsec2
        );
    }

    #[test]
    fn test_mock_sps_parallel_tau_ref_and_select_nth_parity() {
        // Verify exp(-tau_scale * tau_ref) == (va_ref / vi).powf(tau_scale) <= 1e-12
        let dust = DustScreenParams {
            tau_v_ism: 0.35,
            tau_v_bc: 0.70,
            power_n: CF00_DEFAULT_POWER_N,
        };
        let tel_spec = TelescopeId::JwstNircam.spec();
        for &age in &[0.005, 0.1, 1.0, 8.0] {
            for &feh in &[-1.5, -0.3, 0.2] {
                for filt in &tel_spec.filters {
                    let (li, lo) = star_filter_lnu_per_msun(
                        age,
                        feh,
                        0.5,
                        filt,
                        dust,
                        true,
                    );
                    let ratio = (lo / li).clamp(1e-6, 1.0);
                    let tau_ref = -ratio.ln();
                    for &ts in &[0.0, 0.5, 1.0, 1.8] {
                        let ref_val = ratio.powf(ts);
                        let opt_val = (-ts * tau_ref).exp();
                        assert!(
                            (opt_val - ref_val).abs() <= 1e-12 * ref_val.abs().max(1.0),
                            "tau_ref exp parity mismatch: opt={opt_val} ref={ref_val}"
                        );
                    }
                }
            }
        }

        // Verify deterministic parity across repeated parallel runs with >1024 stars
        let req = MockSpsRequest {
            preset: SpsGalaxyPreset::Fire2Spiral,
            telescope: TelescopeId::JwstNircam,
            image_size: 48,
            n_radial_bins: 8,
            apply_psf: true,
            apply_noise: false,
            seed: 4242,
            ..Default::default()
        };
        let r1 = synthesize_mock_sps(&req, None);
        let r2 = synthesize_mock_sps(&req, None);
        for b in 0..3 {
            assert!(
                (r1.photometry.ab_mag_intrinsic[b] - r2.photometry.ab_mag_intrinsic[b]).abs()
                    <= 1e-12
            );
            assert!(
                (r1.photometry.ab_mag_observed[b] - r2.photometry.ab_mag_observed[b]).abs()
                    <= 1e-12
            );
        }
        assert!((r1.photometry.re_kpc - r2.photometry.re_kpc).abs() <= 1e-12);
        assert_eq!(r1.rgb_observed, r2.rgb_observed);
        assert_eq!(r1.rgb_intrinsic, r2.rgb_intrinsic);
    }

    #[test]
    fn test_wave96d_mock_sps_golden_parity() {
        // 1. Verify PlanckTempCache vs direct Planck formula (<= 1e-12 rel)
        let ref_planck = |lam_a: f64, temp_k: f64| -> f64 {
            let lam_cm = lam_a * 1e-8;
            let t = temp_k.max(1500.0);
            let x = (H_PLANCK_CGS * C_CGS) / (lam_cm * K_BOLTZ_CGS * t);
            if x > 200.0 {
                return 0.0;
            }
            let raw = 1.0 / (lam_cm.powi(5) * x.exp_m1());
            let lam_ref = 5500e-8_f64;
            let x_ref = (H_PLANCK_CGS * C_CGS) / (lam_ref * K_BOLTZ_CGS * t);
            let ref_val = 1.0 / (lam_ref.powi(5) * x_ref.exp_m1().max(1e-30));
            (raw / ref_val).max(1e-30)
        };
        for &temp in &[3400.0, 5800.0, 12500.0, 26000.0] {
            let cache = PlanckTempCache::new(temp);
            for &lam in &[1500.0, 3646.0, 4000.0, 5500.0, 8542.1, 22000.0] {
                let got = cache.eval(lam);
                let expected = ref_planck(lam, temp);
                let rel = (got - expected).abs() / expected.abs().max(1e-30);
                assert!(
                    rel <= 1e-12,
                    "PlanckTempCache parity mismatch T={temp} lam={lam}: got={got} ref={expected} rel={rel:.3e}"
                );
            }
        }

        // 2. Verify sorted partition_point Lick index integration matches linear scan
        let wave = default_optical_wave_grid(420);
        for &(age, feh, neb) in &[(0.008, -0.4, true), (0.45, 0.0, false), (8.5, 0.2, false)] {
            let fl = ssp_spectrum_flambda(&wave, age, feh, neb);
            let idx_sorted = compute_lick_indices(&wave, &fl);
            let dn_blue_lin = integrate_mean_band_sorted(&wave, &fl, 3850.0, 3950.0, true, false);
            let dn_red_lin = integrate_mean_band_sorted(&wave, &fl, 4000.0, 4100.0, true, false);
            let dn_ref = (dn_red_lin / dn_blue_lin).clamp(0.5, 3.5);
            assert!(
                (idx_sorted.dn4000 - dn_ref).abs() <= 1e-12 * dn_ref.abs().max(1.0),
                "Dn4000 sorted vs linear scan mismatch"
            );
            let hd_ref = measure_lick_ew_sorted(
                &wave,
                &fl,
                (4041.60, 4079.75),
                (4083.50, 4122.25),
                (4128.50, 4161.00),
                false,
            );
            assert!(
                (idx_sorted.hdelta_a - hd_ref).abs() <= 1e-12 * hd_ref.abs().max(1.0),
                "Hdelta_A sorted vs linear scan mismatch"
            );
        }

        // 3. Verify PreparedFilterBand matches direct Charlot & Fall integration
        let tel = TelescopeId::JwstNircam.spec();
        let dust = DustScreenParams {
            tau_v_ism: 0.45,
            tau_v_bc: 0.85,
            power_n: 0.7,
        };
        for filter in &tel.filters {
            let prep = PreparedFilterBand::new(filter, 0.35, dust.power_n);
            for &(age, feh) in &[(0.005, -0.5), (1.2, 0.05)] {
                let (li_opt, lo_opt) = prep.eval_star(age, feh, dust, true);
                let (li_ref, lo_ref) =
                    star_filter_lnu_per_msun(age, feh, 0.35, filter, dust, true);
                assert!((li_opt - li_ref).abs() <= 1e-12 * li_ref.abs().max(1e-30));
                assert!((lo_opt - lo_ref).abs() <= 1e-12 * lo_ref.abs().max(1e-30));
            }
        }
    }

    #[test]
    fn wave109d_mock_sps_spectrum_and_lut_golden_parity() {
        // Verify ssp_mass_to_light_v_from_log_t matches naive 10^powf to <= 1e-12
        for &(age, feh) in &[(0.005_f64, -1.5_f64), (0.15, -0.3), (2.5, 0.0), (11.0, 0.3)] {
            let log_t = age.clamp(0.001, 13.5).log10();
            let opt = ssp_mass_to_light_v_from_log_t(log_t, feh);
            let log_ml = -0.12 + 0.74 * log_t + 0.035 * log_t * log_t + 0.24 * feh.clamp(-2.0, 0.4);
            let naive = 10.0_f64.powf(log_ml).clamp(0.015, 12.0);
            assert!(
                (opt - naive).abs() <= 1e-12 * naive.abs().max(1.0),
                "M/L_V mismatch at age={age}, feh={feh}: opt={opt}, naive={naive}"
            );
        }

        // Verify gated 4000 A & 3646 A break sigmoids and hoisted CF00 transmission match naive
        let req = SpsIndicesRequest {
            age_gyr: 0.008,
            fe_h: -0.2,
            tau_v_ism: 0.4,
            tau_v_bc: 0.9,
            cf00_power_n: 0.7,
            include_nebular: true,
            n_wave: 300,
        };
        let res = compute_ssp_indices(&req);
        assert_eq!(res.spectrum.len(), 300);
        for pt in &res.spectrum {
            let trans_ref = charlot_fall_transmission(
                pt.wavelength_a,
                req.age_gyr,
                req.tau_v_ism,
                req.tau_v_bc,
                req.cf00_power_n,
            );
            assert!(
                (pt.transmission - trans_ref).abs() <= 1e-12 * trans_ref.abs().max(1.0),
                "CF00 transmission mismatch at lam={}: opt={}, ref={}",
                pt.wavelength_a,
                pt.transmission,
                trans_ref
            );
            assert!(
                (pt.f_lambda_attenuated - pt.f_lambda_intrinsic * trans_ref).abs()
                    <= 1e-12 * pt.f_lambda_intrinsic.abs().max(1e-30)
            );
        }
    }

    #[test]
    fn wave109h_batch70_mock_sps_golden_parity() {
        // 1. Verify ssp_mass_to_light_v_from_log_t vs direct 10^log_ml formula to <= 1e-12
        for &age in &[0.002, 0.05, 0.45, 2.0, 10.5] {
            for &feh in &[-1.8, -0.5, 0.0, 0.35] {
                let opt = ssp_mass_to_light_v(age, feh);
                let log_t = age.clamp(0.001, 13.5).log10();
                let log_ml = -0.12 + 0.74 * log_t + 0.035 * log_t * log_t + 0.24 * feh;
                let ref_v = 10.0_f64.powf(log_ml).clamp(0.015, 12.0);
                let rel = (opt - ref_v).abs() / ref_v.max(1e-30);
                assert!(rel <= 1e-12, "M/L_V(age={age}, feh={feh}) rel={rel:.3e}");
            }
        }

        // 2. Verify lupton_asinh_rgb_scaled matches scaling + lupton_asinh_rgb bit-for-bit
        let b = vec![0.0, 0.01, 0.25, 1.5, 10.0];
        let g = vec![0.0, 0.03, 0.40, 2.0, 8.0];
        let r = vec![0.0, 0.05, 0.60, 2.5, 12.0];
        let scales = [0.95 / 2.0, 1.0 / 2.0, 1.12 / 2.0];
        let opt_rgb = lupton_asinh_rgb_scaled(&b, &g, &r, scales, 0.14, 8.0, 0.0);
        let bs: Vec<f64> = b.iter().map(|&v| v * scales[0]).collect();
        let gs: Vec<f64> = g.iter().map(|&v| v * scales[1]).collect();
        let rs: Vec<f64> = r.iter().map(|&v| v * scales[2]).collect();
        let ref_rgb = lupton_asinh_rgb(&bs, &gs, &rs, 0.14, 8.0, 0.0);
        assert_eq!(opt_rgb, ref_rgb);

        // 3. Verify compute_ssp_indices hoisted transmission vs direct charlot_fall_transmission
        let idx_res = compute_ssp_indices(&SpsIndicesRequest {
            age_gyr: 0.008,
            fe_h: -0.2,
            tau_v_ism: 0.4,
            tau_v_bc: 0.8,
            cf00_power_n: 0.7,
            include_nebular: true,
            n_wave: 240,
        });
        for pt in &idx_res.spectrum {
            let ref_tr = charlot_fall_transmission(pt.wavelength_a, 0.008, 0.4, 0.8, 0.7);
            let rel = (pt.transmission - ref_tr).abs() / ref_tr.max(1e-30);
            assert!(
                rel <= 1e-12,
                "transmission(lam={}) rel={rel:.3e}",
                pt.wavelength_a
            );
        }

        // 4. End-to-end synthesize_mock_sps determinism & physical invariants across presets
        for preset in [SpsGalaxyPreset::Fire2Spiral, SpsGalaxyPreset::Tng50Elliptical] {
            let req = MockSpsRequest {
                preset,
                image_size: 48,
                n_radial_bins: 6,
                ..MockSpsRequest::default()
            };
            let res = synthesize_mock_sps(&req, None);
            assert_eq!(res.rgb_observed.len(), 48 * 48 * 3);
            assert_eq!(res.rgb_intrinsic.len(), 48 * 48 * 3);
            assert!(res.indices_attenuated.dn4000.is_finite());
            assert!(res.photometry.re_kpc.is_finite() && res.photometry.re_kpc > 0.0);
        }
    }

    #[test]
    fn test_wave109g_mock_sps_golden_parity() {
        // 1. Symmetric gaussian_kernel_1d + vectorized convolve_gaussian_2d_separable parity
        let w = 24usize;
        let h = 20usize;
        let mut img = vec![0.0_f64; w * h];
        for y in 0..h {
            for x in 0..w {
                let dx = x as f64 - 11.5;
                let dy = y as f64 - 9.5;
                img[y * w + x] = (-0.08 * (dx * dx + dy * dy)).exp();
            }
        }
        let sigma_px = 1.85_f64;
        let conv = convolve_gaussian_2d_separable(&img, w, h, sigma_px);
        let flux_in: f64 = img.iter().sum();
        let flux_out: f64 = conv.iter().sum();
        assert!(
            (flux_out - flux_in).abs() <= 1e-12 * flux_in,
            "PSF flux conservation violated: in={flux_in} out={flux_out}"
        );
        // Verify symmetric kernel matches direct unhoisted formula
        let k_opt = gaussian_kernel_1d(sigma_px);
        let radius = (sigma_px * 3.5).ceil().clamp(1.0, 24.0) as usize;
        let inv_2s2 = 0.5 / (sigma_px * sigma_px);
        let mut k_ref = Vec::with_capacity(2 * radius + 1);
        let mut s = 0.0;
        for i in 0..(2 * radius + 1) {
            let d = i as f64 - radius as f64;
            let v = (-d * d * inv_2s2).exp();
            k_ref.push(v);
            s += v;
        }
        for (a, b) in k_opt.iter().zip(k_ref.iter().map(|v| v / s)) {
            assert!(
                (*a - b).abs() <= 1e-12 * b.abs().max(1.0),
                "gaussian_kernel_1d parity mismatch: {a} vs {b}"
            );
        }

        // 2. Verify zero-allocation radial gradients match linear_slope reference
        let req = MockSpsRequest {
            image_size: 48,
            n_radial_bins: 10,
            ..Default::default()
        };
        let res = synthesize_mock_sps(&req, None);
        let gb: Vec<&SpsRadialBin> = res
            .radial_bins
            .iter()
            .filter(|b| b.r_over_re >= 0.05 && b.r_over_re <= 2.2)
            .collect();
        let gx: Vec<f64> = gb.iter().map(|b| b.r_over_re).collect();
        let g_age: Vec<f64> = gb
            .iter()
            .map(|b| b.light_weighted_age_gyr.max(0.005).log10())
            .collect();
        let g_feh: Vec<f64> = gb.iter().map(|b| b.fe_h).collect();
        let g_dn: Vec<f64> = gb.iter().map(|b| b.dn4000).collect();

        let ref_age = linear_slope(&gx, &g_age);
        let ref_feh = linear_slope(&gx, &g_feh);
        let ref_dn = linear_slope(&gx, &g_dn);
        assert!((res.grad_log_age_per_re - ref_age).abs() <= 1e-12 * ref_age.abs().max(1.0));
        assert!((res.grad_feh_per_re - ref_feh).abs() <= 1e-12 * ref_feh.abs().max(1.0));
        assert!((res.grad_dn4000_per_re - ref_dn).abs() <= 1e-12 * ref_dn.abs().max(1.0));

        // 3. Verify gated 4000 A / 3646 A break sigmoids across full 1200..60000 A range
        let wide_wave = vec![1500.0, 2300.0, 3646.0, 3985.0, 5050.0, 5670.0, 12000.0, 45000.0];
        let fl = ssp_spectrum_flambda(&wide_wave, 1.5, 0.0, false);
        assert!(fl.iter().all(|v| v.is_finite() && *v > 0.0));
    }
}
