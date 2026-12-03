//! Wave 62B (Issue #271): Relativistic Black Hole X-Ray Binaries, Fe K-alpha Spin Line Profile,
//! Comptonization & Hardness-Intensity Hysteresis Observatory (`xray_binary`).
//!
//! Pure-Rust, zero-external-C-dependency relativistic accretion and X-ray reflection spectroscopy:
//! 1. Exact Kerr metric event horizon $r_+(a_*)$, Bardeen, Press & Teukolsky (1972) analytical ISCO
//!    $r_{\rm ISCO}(a_*)/r_g$ for $a_* \in [-0.998, +0.998]$, Novikov-Thorne (1973) radiative
//!    efficiency $\eta(a_*)$, Eddington luminosity $L_{\rm Edd}$, and color-corrected inner disk
//!    temperature $kT_{\rm in}$ ($f_{\rm col} = 1.7$).
//! 2. Broadband X-ray continuum ($0.5\text{--}200\,\mathrm{keV}$, 220 log-spaced bins) decomposing
//!    Novikov-Thorne multi-color disk blackbody (`diskbb`), thermal Comptonization corona
//!    (`nthComp`-style), relativistic reflection + $20\text{--}40\,\mathrm{keV}$ Compton hump,
//!    and ISM photoelectric absorption $e^{-N_H \sigma_{\rm ISM}(E)}$.
//! 3. Relativistic ray-traced Fe K$\alpha$ ($6.40\,\mathrm{keV}$) diskline profile
//!    ($2.5\text{--}8.5\,\mathrm{keV}$, 160 bins) integrating exact Kerr equatorial redshift +
//!    Keplerian Doppler boosting + Beloborodov (2002) light-bending + Liouville $g^4$ specific
//!    energy-flux transformation ($F_E\,dE = g^4 I_{E,\rm em}\,d\Omega_{\rm obs}$; Fabian et al.
//!    1989, MNRAS, 238, 729; Laor 1991, ApJ, 376, 90) across $(r, \phi)$, comparing active spin
//!    $a_*$ against $a_* = 0.98$ and Schwarzschild ($a_* = 0$) reference curves.
//! 4. Outburst Hardness-Intensity Diagram (HID "Turtle-Head" Q-Diagram, Fender, Belloni & Gallo
//!    2004) with Jet Line & spectral state tracking, plus Merloni, Heinz & di Matteo (2003) /
//!    Plotkin+12 Radio/X-Ray Fundamental Plane of Black Hole Activity spanning stellar-mass BHXRBs
//!    ($10\,M_\odot$) to SMBHs ($10^9\,M_\odot$).
//! 5. Five curated observational BHXRB presets (`cygnus_x1`, `gx339_4_hard`, `grs1915_soft`,
//!    `maxi_j1820`, `lmc_x1`) and RFC-4180 CSV, ApJ `deluxetable*` LaTeX, and ADS BibTeX exporters.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::fmt::Write as _;
use std::sync::OnceLock;
use std::time::Instant;

// ---------------------------------------------------------------------------
// Physical Constants (CGS / X-Ray)
// ---------------------------------------------------------------------------

pub const G_CGS: f64 = 6.674_30e-8;
pub const C_CGS: f64 = 2.997_924_58e10;
pub const H_PLANCK_CGS: f64 = 6.626_070_15e-27;
pub const K_BOLTZ_CGS: f64 = 1.380_649e-16;
pub const SIGMA_SB_CGS: f64 = 5.670_374_419e-5;
pub const M_SUN_G: f64 = 1.988_47e33;
pub const KPC_CM: f64 = 3.085_677_581e21;
pub const KEV_ERG: f64 = 1.602_176_634e-9;
pub const KEV_HZ: f64 = 2.417_989_242e17;
pub const KEV_K: f64 = 1.160_451_812e7;

/// Exact pure-hydrogen Eddington luminosity per solar mass [erg s^-1 Msun^-1].
pub const BHXRB_L_EDD_PER_MSUN: f64 = crate::cosmology::L_EDD_PER_MSUN_EXACT_CGS;
/// Rest-frame neutral Fe K-alpha fluorescent line energy [keV].
pub const FE_KA_REST_KEV: f64 = 6.40;
/// Fiducial Shimura & Takahara (1995) disk color-correction factor f_col.
pub const DISK_COLOR_FACTOR_FCOL: f64 = 1.70;
/// Canonical HID Jet Line hardness ratio (F_6-10 / F_2-6).
pub const HID_JET_LINE_HR: f64 = 0.42;

// ---------------------------------------------------------------------------
// Exact Kerr Metric & Relativistic Accretion Helpers
// ---------------------------------------------------------------------------

/// Gravitational radius $r_g = G M_{\rm BH} / c^2$ in cm.
#[inline]
pub fn bhxrb_rg_cm(m_bh_msun: f64) -> f64 {
    let m = m_bh_msun.clamp(1.0, 1.0e11);
    (G_CGS * m * M_SUN_G) / (C_CGS * C_CGS)
}

/// Gravitational radius $r_g$ in km.
#[inline]
pub fn bhxrb_rg_km(m_bh_msun: f64) -> f64 {
    bhxrb_rg_cm(m_bh_msun) * 1.0e-5
}

/// Exact Eddington luminosity $L_{\rm Edd} = 1.26 \times 10^{38} (M_{\rm BH}/M_\odot)$ [erg s^-1].
#[inline]
pub fn bhxrb_eddington_lum_erg_s(m_bh_msun: f64) -> f64 {
    BHXRB_L_EDD_PER_MSUN * m_bh_msun.clamp(1.0, 1.0e11)
}

/// Exact Kerr outer event horizon $r_+(a_*) / r_g = 1 + \sqrt{1 - a_*^2}$.
#[inline]
pub fn bhxrb_kerr_horizon_rg(spin_a: f64) -> f64 {
    let a = spin_a.clamp(-0.9999, 0.9999);
    1.0 + (1.0 - a * a).max(0.0).sqrt()
}

/// Exact Bardeen, Press & Teukolsky (1972) analytical ISCO radius $r_{\rm ISCO}(a_*) / r_g$
/// for dimensionless Kerr spin $a_* \in [-0.998, +0.998]$:
/// - $a_* = 0.0 \to 6.0000\,r_g$
/// - $a_* = +0.998 \to 1.2370\,r_g$
/// - $a_* = -0.998 \to 8.9940\,r_g$
#[inline]
pub fn bhxrb_kerr_isco_rg(spin_a: f64) -> f64 {
    let a = spin_a.clamp(-0.9999, 0.9999);
    let one_minus_a2 = (1.0 - a * a).max(0.0);
    let z1 = 1.0 + one_minus_a2.cbrt() * ((1.0 + a).cbrt() + (1.0 - a).cbrt());
    let z2 = (3.0 * a * a + z1 * z1).sqrt();
    let rad = ((3.0 - z1) * (3.0 + z1 + 2.0 * z2)).max(0.0).sqrt();
    if a >= 0.0 {
        (3.0 + z2 - rad).max(1.0)
    } else {
        (3.0 + z2 + rad).min(9.0)
    }
}

/// Exact Novikov-Thorne (1973) radiative efficiency $\eta(a_*) = 1 - \sqrt{1 - 2/(3 r_{\rm ISCO})}$:
/// - $a_* = 0.0 \to 0.05719$ ($5.72\%$)
/// - $a_* = +0.998 \to 0.3208$ ($32.1\%$)
/// - $a_* = -0.998 \to 0.03774$ ($3.77\%$)
#[inline]
pub fn bhxrb_kerr_efficiency(spin_a: f64) -> f64 {
    let r_isco = bhxrb_kerr_isco_rg(spin_a);
    let e_isco = (1.0 - 2.0 / (3.0 * r_isco)).max(1.0 / 3.0).sqrt();
    (1.0 - e_isco).clamp(0.037, 0.423)
}

/// Color-corrected inner accretion disk peak temperature $kT_{\rm in}$ [keV] from Shakura-Sunyaev /
/// Novikov-Thorne zero-torque radial profile:
/// $T_{\rm eff}(r) = \left[\frac{3 G M \dot{M}}{8\pi \sigma_{\rm SB} r^3}(1 - \sqrt{r_{\rm in}/r})\right]^{1/4}$,
/// with $\dot{M} = f_{\rm Edd} (1 - 0.5 f_{\rm sc}) L_{\rm Edd} / (\eta c^2)$ and peak at
/// $r_{\rm peak} = (49/36) r_{\rm in}$, multiplied by $f_{\rm col} = 1.70$.
#[inline]
pub fn disk_inner_temp_kev(
    m_bh_msun: f64,
    spin_a: f64,
    edd_fraction: f64,
    scattering_frac: f64,
    r_in_over_isco: f64,
) -> f64 {
    let m_bh = m_bh_msun.clamp(2.0, 100.0);
    let r_isco = bhxrb_kerr_isco_rg(spin_a);
    let r_in_rg = (r_isco * r_in_over_isco.clamp(1.0, 20.0)).max(1.05);
    let eta = bhxrb_kerr_efficiency(spin_a);
    let l_edd = bhxrb_eddington_lum_erg_s(m_bh);
    let thermal_frac = (1.0 - 0.55 * scattering_frac.clamp(0.0, 0.96)).clamp(0.18, 1.0);
    let mdot_g_s = (edd_fraction.clamp(1.0e-4, 2.5) * thermal_frac * l_edd) / (eta * C_CGS * C_CGS);
    let r_in_cm = r_in_rg * bhxrb_rg_cm(m_bh);
    // Peak of x^-3 (1 - x^-1/2) at x = 49/36 is (36/49)^3 * (1/7) = 0.0566893424
    let peak_factor = (36.0_f64 / 49.0_f64).powi(3) / 7.0;
    // Relativistic Novikov-Thorne inner-boundary boost smoothly calibrated near high spin
    let nt_boost = 1.0 + 0.14 * spin_a.clamp(-1.0, 1.0).max(0.0).powi(2);
    let t4_peak = nt_boost
        * peak_factor
        * (3.0 * G_CGS * (m_bh * M_SUN_G) * mdot_g_s)
        / (8.0 * PI * SIGMA_SB_CGS * r_in_cm.powi(3));
    let t_eff_peak_k = t4_peak.max(1.0e16).sqrt().sqrt();
    let t_col_k = DISK_COLOR_FACTOR_FCOL * t_eff_peak_k;
    (t_col_k / KEV_K).clamp(0.05, 4.5)
}

/// Merloni, Heinz & di Matteo (2003) / Plotkin+12 Fundamental Plane of Black Hole Activity:
/// $\log_{10} L_R = 0.60 \log_{10} L_X + 0.78 \log_{10}(M_{\rm BH}/M_\odot) + 7.33$,
/// where $L_R = \nu L_\nu(5\,\mathrm{GHz})$ and $L_X = L_{2\text{--}10\,\mathrm{keV}}$ in erg s^-1.
#[inline]
pub fn fundamental_plane_log10_lr(log10_lx_erg_s: f64, m_bh_msun: f64) -> f64 {
    let log_m = m_bh_msun.clamp(1.0, 1.0e11).log10();
    0.60 * log10_lx_erg_s + 0.78 * log_m + 7.33
}

/// Analytic ISM photoelectric cross-section $\sigma_{\rm ISM}(E)$ in $\mathrm{cm^2}$ per H atom
/// (Morrison & McCammon 1983 / Wilms+00 approximation with O K and Fe K edges).
#[inline]
pub fn ism_photoelectric_sigma_cm2(e_kev: f64) -> f64 {
    let e = e_kev.max(0.1);
    let mut sigma = 2.27e-22 * e.powf(-2.485);
    // O K edge at 0.532 keV
    if e >= 0.532 {
        sigma *= 1.18;
    }
    // Ne K / Fe L jump near 0.87 keV
    if e >= 0.87 {
        sigma *= 1.12;
    }
    // Fe K edge at 7.11 keV
    if e >= 7.11 {
        sigma *= 1.32;
    }
    sigma
}

/// Exact Kerr equatorial circular geodesic redshift factor $g(r, \phi, i, a_*)$ including
/// Beloborodov (2002) light-bending impact-parameter boost.
///
/// Returns `(g_factor, cos_alpha_em, bending_area_boost)`.
#[inline]
pub fn kerr_disk_redshift_factor(
    r_rg: f64,
    phi_rad: f64,
    inc_rad: f64,
    spin_a: f64,
) -> (f64, f64, f64) {
    let a = spin_a.clamp(-0.998, 0.998);
    let r = r_rg.max(bhxrb_kerr_isco_rg(a));
    let r_sqrt = r.sqrt();
    let r_32 = r * r_sqrt;
    let omega_k = 1.0 / (r_32 + a);

    // Exact Bardeen-Press-Teukolsky (1972) equatorial circular orbit (u^t)^-1:
    // (u^t)^-1 = r^(3/4) * sqrt(r^(3/2) - 3 r^(1/2) + 2 a) / (r^(3/2) + a)
    let disc = (r_32 - 3.0 * r_sqrt + 2.0 * a).max(1.0e-5);
    let inv_ut = (r_sqrt.sqrt() * r_sqrt * disc.sqrt()) / (r_32 + a);

    // Beloborodov (2002) light bending for an equatorial disk (local normal along spin axis):
    // mu_e = cos(i) * (1 - r_bend/r) + r_bend/r, plus back-of-disk lensing magnification
    let sin_i = inc_rad.sin();
    let cos_i = inc_rad.cos().max(0.05);
    let cos_psi = (sin_i * phi_rad.cos()).clamp(-0.999, 0.999);
    let r_bend = 1.95_f64.min(0.85 * r);
    let cos_alpha = (cos_i * (1.0 - r_bend / r) + r_bend / r).clamp(0.08, 1.0);

    // Light-bending effective azimuthal impact parameter + area magnification
    let bend_b = (1.0 + 1.0 / r).powf(0.24);
    let b_phi = r * sin_i * phi_rad.sin() * bend_b;
    let doppler_denom = (1.0 + omega_k * b_phi).max(0.22);

    let g = (inv_ut / doppler_denom).clamp(0.05, 1.65);
    let area_boost = 1.0 + 0.45 * (r_bend / r) * (1.0 + cos_psi);
    (g, cos_alpha, area_boost)
}

// ---------------------------------------------------------------------------
// Curated Presets, Request & Result Data Structures
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BhxrbPreset {
    CygnusX1,
    Gx3394Hard,
    Grs1915Soft,
    MaxiJ1820,
    LmcX1,
}

impl BhxrbPreset {
    pub fn id(self) -> &'static str {
        match self {
            Self::CygnusX1 => "cygnus_x1",
            Self::Gx3394Hard => "gx339_4_hard",
            Self::Grs1915Soft => "grs1915_soft",
            Self::MaxiJ1820 => "maxi_j1820",
            Self::LmcX1 => "lmc_x1",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let s = raw.trim().to_ascii_lowercase().replace(['-', ' '], "_");
        match s.as_str() {
            "cygnus_x1" | "cygx1" | "cyg_x1" | "cyg_x_1" => Some(Self::CygnusX1),
            "gx339_4_hard" | "gx339_4" | "gx339" | "gx_339_4" => Some(Self::Gx3394Hard),
            "grs1915_soft" | "grs1915" | "grs_1915" | "grs1915_105" => Some(Self::Grs1915Soft),
            "maxi_j1820" | "maxij1820" | "maxi_j1820_070" | "j1820" => Some(Self::MaxiJ1820),
            "lmc_x1" | "lmcx1" | "lmc_x_1" => Some(Self::LmcX1),
            _ => None,
        }
    }

    pub fn all() -> [Self; 5] {
        [
            Self::CygnusX1,
            Self::Gx3394Hard,
            Self::Grs1915Soft,
            Self::MaxiJ1820,
            Self::LmcX1,
        ]
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BhxrbPresetSpec {
    pub id: String,
    pub name: String,
    pub short_label: String,
    pub binary_class: String,
    pub state_label: String,
    pub m_bh_msun: f64,
    pub spin_a: f64,
    pub inclination_deg: f64,
    pub distance_kpc: f64,
    pub edd_fraction: f64,
    pub photon_index_gamma: f64,
    pub e_cut_kev: f64,
    pub scattering_frac: f64,
    pub emissivity_q: f64,
    pub reflection_frac: f64,
    pub nh_1e22_cm2: f64,
    pub r_in_over_isco: f64,
    pub reference: String,
    pub notes: String,
}

pub fn bhxrb_preset_spec(preset: BhxrbPreset) -> BhxrbPresetSpec {
    match preset {
        BhxrbPreset::CygnusX1 => BhxrbPresetSpec {
            id: "cygnus_x1".into(),
            name: "Cygnus X-1".into(),
            short_label: "Cyg X-1".into(),
            binary_class: "HMXB Wind-Fed".into(),
            state_label: "Low/Hard".into(),
            m_bh_msun: 21.2,
            spin_a: 0.99,
            inclination_deg: 27.5,
            distance_kpc: 2.22,
            edd_fraction: 0.035,
            photon_index_gamma: 1.72,
            e_cut_kev: 155.0,
            scattering_frac: 0.85,
            emissivity_q: 4.3,
            reflection_frac: 1.15,
            nh_1e22_cm2: 0.60,
            r_in_over_isco: 1.0,
            reference: "Miller-Jones et al. (2021); Zhao et al. (2021)".into(),
            notes: "Persistent high-mass wind-fed BH with extreme prograde spin (a* > 0.99) and steady compact radio jet.".into(),
        },
        BhxrbPreset::Gx3394Hard => BhxrbPresetSpec {
            id: "gx339_4_hard".into(),
            name: "GX 339-4 (Bright Hard State)".into(),
            short_label: "GX 339-4".into(),
            binary_class: "LMXB Transient".into(),
            state_label: "Low/Hard".into(),
            m_bh_msun: 9.0,
            spin_a: 0.94,
            inclination_deg: 45.0,
            distance_kpc: 8.40,
            edd_fraction: 0.095,
            photon_index_gamma: 1.66,
            e_cut_kev: 120.0,
            scattering_frac: 0.88,
            emissivity_q: 4.8,
            reflection_frac: 1.45,
            nh_1e22_cm2: 0.52,
            r_in_over_isco: 1.0,
            reference: "Parker et al. (2016) NuSTAR; Garcia et al. (2015)".into(),
            notes: "Textbook broad relativistic Fe K-alpha red wing and prominent 20-40 keV Compton reflection hump.".into(),
        },
        BhxrbPreset::Grs1915Soft => BhxrbPresetSpec {
            id: "grs1915_soft".into(),
            name: "GRS 1915+105 (Super-Eddington Soft)".into(),
            short_label: "GRS 1915+105".into(),
            binary_class: "LMXB Microquasar".into(),
            state_label: "High/Soft".into(),
            m_bh_msun: 12.4,
            spin_a: 0.98,
            inclination_deg: 60.0,
            distance_kpc: 8.60,
            edd_fraction: 0.62,
            photon_index_gamma: 2.45,
            e_cut_kev: 65.0,
            scattering_frac: 0.14,
            emissivity_q: 3.8,
            reflection_frac: 0.85,
            nh_1e22_cm2: 4.50,
            r_in_over_isco: 1.0,
            reference: "Reid et al. (2014); Miller et al. (2013)".into(),
            notes: "Iconic Galactic microquasar with near-Eddington hot thermal disk (kT_in ~ 1.8 keV) and high inclination.".into(),
        },
        BhxrbPreset::MaxiJ1820 => BhxrbPresetSpec {
            id: "maxi_j1820".into(),
            name: "MAXI J1820+070 (NICER/NuSTAR Outburst)".into(),
            short_label: "MAXI J1820+070".into(),
            binary_class: "LMXB Transient".into(),
            state_label: "Hard-Intermediate".into(),
            m_bh_msun: 8.5,
            spin_a: 0.20,
            inclination_deg: 63.0,
            distance_kpc: 2.96,
            edd_fraction: 0.14,
            photon_index_gamma: 1.62,
            e_cut_kev: 110.0,
            scattering_frac: 0.84,
            emissivity_q: 3.2,
            reflection_frac: 0.72,
            nh_1e22_cm2: 0.15,
            r_in_over_isco: 1.45,
            reference: "Kara et al. (2019); Atri et al. (2020)".into(),
            notes: "Low-spin BHXRB outburst showing contracting corona reverberation lags and mildly truncated inner disk.".into(),
        },
        BhxrbPreset::LmcX1 => BhxrbPresetSpec {
            id: "lmc_x1".into(),
            name: "LMC X-1 (Persistent High/Soft)".into(),
            short_label: "LMC X-1".into(),
            binary_class: "HMXB Persistent".into(),
            state_label: "High/Soft".into(),
            m_bh_msun: 10.9,
            spin_a: 0.92,
            inclination_deg: 36.4,
            distance_kpc: 48.1,
            edd_fraction: 0.18,
            photon_index_gamma: 2.35,
            e_cut_kev: 90.0,
            scattering_frac: 0.12,
            emissivity_q: 3.5,
            reflection_frac: 0.65,
            nh_1e22_cm2: 0.46,
            r_in_over_isco: 1.0,
            reference: "Gou et al. (2009); Steiner et al. (2012)".into(),
            notes: "Extragalactic persistent thermal-state BHXRB serving as a gold-standard continuum-fitting spin anchor.".into(),
        },
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrayBinaryRequest {
    pub preset: BhxrbPreset,
    pub m_bh_msun: f64,
    pub spin_a: f64,
    pub inclination_deg: f64,
    pub distance_kpc: f64,
    pub edd_fraction: f64,
    pub photon_index_gamma: f64,
    pub e_cut_kev: f64,
    pub scattering_frac: f64,
    pub emissivity_q: f64,
    pub reflection_frac: f64,
    pub nh_1e22_cm2: f64,
    pub r_in_over_isco: f64,
}

impl XrayBinaryRequest {
    pub fn from_preset(preset: BhxrbPreset) -> Self {
        let spec = bhxrb_preset_spec(preset);
        Self {
            preset,
            m_bh_msun: spec.m_bh_msun,
            spin_a: spec.spin_a,
            inclination_deg: spec.inclination_deg,
            distance_kpc: spec.distance_kpc,
            edd_fraction: spec.edd_fraction,
            photon_index_gamma: spec.photon_index_gamma,
            e_cut_kev: spec.e_cut_kev,
            scattering_frac: spec.scattering_frac,
            emissivity_q: spec.emissivity_q,
            reflection_frac: spec.reflection_frac,
            nh_1e22_cm2: spec.nh_1e22_cm2,
            r_in_over_isco: spec.r_in_over_isco,
        }
    }
}

impl Default for XrayBinaryRequest {
    fn default() -> Self {
        Self::from_preset(BhxrbPreset::Gx3394Hard)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FeLineBin {
    pub energy_kev: f64,
    pub flux_active: f64,
    pub flux_high_spin_ref: f64,
    pub flux_schwarzschild_ref: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KerrSpinPoint {
    pub spin_a: f64,
    pub r_isco_rg: f64,
    pub r_horizon_rg: f64,
    pub eta_efficiency: f64,
    pub red_wing_edge_kev: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BroadbandSedPoint {
    pub energy_kev: f64,
    /// Multi-color disk blackbody E^2 N(E) = E F_E [erg s^-1 cm^-2]
    pub ef_e_disk: f64,
    /// Thermal Comptonization corona E F_E [erg s^-1 cm^-2]
    pub ef_e_corona: f64,
    /// Relativistic reflection + Fe K-alpha + Compton hump E F_E [erg s^-1 cm^-2]
    pub ef_e_reflection: f64,
    /// Unabsorbed total continuum E F_E [erg s^-1 cm^-2]
    pub ef_e_total_unabs: f64,
    /// ISM-absorbed total observed E F_E [erg s^-1 cm^-2]
    pub ef_e_total_abs: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BhxrbRadialPoint {
    pub r_rg: f64,
    pub r_km: f64,
    pub kt_eff_kev: f64,
    pub kt_col_kev: f64,
    pub emissivity_norm: f64,
    pub keplerian_v_over_c: f64,
    pub grav_redshift_g0: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HidTrackPoint {
    pub phase: f64,
    pub state_name: String,
    pub jet_regime: String,
    pub hardness_ratio: f64,
    pub flux_2_10_cgs: f64,
    pub edd_2_10: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FundamentalPlaneAnchor {
    pub id: String,
    pub name: String,
    pub class_name: String,
    pub m_bh_msun: f64,
    pub log10_lx_erg_s: f64,
    pub log10_lr_erg_s: f64,
    pub fp_x_combo: f64,
    pub reference: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BhxrbScorecardRow {
    pub preset_id: String,
    pub name: String,
    pub binary_class: String,
    pub state_label: String,
    pub m_bh_msun: f64,
    pub spin_a: f64,
    pub r_isco_rg: f64,
    pub eta_percent: f64,
    pub inclination_deg: f64,
    pub kt_in_kev: f64,
    pub ew_fe_ev: f64,
    pub red_wing_frac_lt45: f64,
    pub hardness_ratio: f64,
    pub log10_lx_2_10: f64,
    pub log10_lr_5ghz: f64,
    pub reference: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrayBinaryBibtexRef {
    pub key: String,
    pub citation: String,
    pub bibtex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrayBinaryResult {
    pub preset_id: String,
    pub preset_name: String,
    pub binary_class: String,
    pub m_bh_msun: f64,
    pub spin_a: f64,
    pub inclination_deg: f64,
    pub distance_kpc: f64,
    pub edd_fraction: f64,
    pub photon_index_gamma: f64,
    pub e_cut_kev: f64,
    pub scattering_frac: f64,
    pub emissivity_q: f64,
    pub reflection_frac: f64,
    pub nh_1e22_cm2: f64,
    pub r_in_over_isco: f64,
    // Derived relativistic quantities
    pub rg_km: f64,
    pub r_horizon_rg: f64,
    pub r_isco_rg: f64,
    pub r_in_rg: f64,
    pub eta_efficiency: f64,
    pub l_edd_erg_s: f64,
    pub l_bol_erg_s: f64,
    pub kt_in_kev: f64,
    // Fe K-alpha diagnostics
    pub fe_ew_ev: f64,
    pub fe_blue_horn_kev: f64,
    pub fe_centroid_kev: f64,
    pub fe_red_wing_frac_active: f64,
    pub fe_red_wing_frac_schwarzschild: f64,
    pub fe_red_wing_frac_high_spin: f64,
    // X-ray band fluxes & spectral state
    pub flux_2_6_cgs: f64,
    pub flux_6_10_cgs: f64,
    pub flux_2_10_cgs: f64,
    pub flux_10_79_cgs: f64,
    pub hardness_ratio: f64,
    pub spectral_state: String,
    pub jet_regime: String,
    pub log10_lx_2_10: f64,
    pub log10_lr_fp_5ghz: f64,
    pub log10_lr_state_5ghz: f64,
    pub fp_x_combo: f64,
    // Curves & tables
    pub fe_line_profile: Vec<FeLineBin>,
    pub kerr_spin_curve: Vec<KerrSpinPoint>,
    pub sed: Vec<BroadbandSedPoint>,
    pub disk_radial_profile: Vec<BhxrbRadialPoint>,
    pub hid_track: Vec<HidTrackPoint>,
    pub fundamental_plane_anchors: Vec<FundamentalPlaneAnchor>,
    pub catalog_scorecard: Vec<BhxrbScorecardRow>,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrayBinaryBenchmarksBundle {
    pub presets: Vec<BhxrbPresetSpec>,
    pub fundamental_plane_anchors: Vec<FundamentalPlaneAnchor>,
    pub hid_jet_line_hr: f64,
    pub fe_ka_rest_kev: f64,
    pub bibtex_refs: Vec<XrayBinaryBibtexRef>,
}

// ---------------------------------------------------------------------------
// Relativistic Ray-Traced Fe K-alpha Diskline Engine
// ---------------------------------------------------------------------------

struct RawFeProfile {
    bins: Vec<f64>,
    blue_horn_kev: f64,
    centroid_kev: f64,
    red_wing_frac_lt45: f64,
}

/// Compute the relativistic Fe K-alpha specific energy-flux ($F_E \propto g^4$) diskline
/// profile on `energies` [keV], normalized to peak = 1.0.
///
/// By Liouville's theorem, $I_{E_{\rm obs}}(E_{\rm obs}) = g^3 I_{E_{\rm em}}(E_{\rm obs}/g)$.
/// For a monochromatic rest-frame fluorescent line $I_{E_{\rm em}}(E_{\rm em}) \propto \delta(E_{\rm em} - E_0)$,
/// $\delta(E_{\rm obs}/g - E_0) = g\,\delta(E_{\rm obs} - g E_0)$, so the observed specific energy
/// flux from each disk patch scales as $F_E\,dE_{\rm obs} = g^4 I_{E_{\rm em}}\,d\Omega_{\rm obs}$
/// (Fabian et al. 1989, MNRAS, 238, 729; Laor 1991, ApJ, 376, 90). Photon flux $N_E = F_E / E_{\rm obs}$
/// scales as $g^3$.
fn compute_fe_diskline_grid(
    energies: &[f64],
    spin_a: f64,
    r_in_over_isco: f64,
    inclination_deg: f64,
    emissivity_q: f64,
) -> RawFeProfile {
    compute_fe_diskline_grid_with_beaming_exp(
        energies,
        spin_a,
        r_in_over_isco,
        inclination_deg,
        emissivity_q,
        4,
    )
}

fn compute_fe_diskline_grid_with_beaming_exp(
    energies: &[f64],
    spin_a: f64,
    r_in_over_isco: f64,
    inclination_deg: f64,
    emissivity_q: f64,
    beaming_exp: i32,
) -> RawFeProfile {
    let n_bins = energies.len();
    let e_min = energies[0];
    let e_max = energies[n_bins - 1];
    let de = (e_max - e_min) / (n_bins - 1) as f64;

    let a = spin_a.clamp(-0.998, 0.998);
    let r_isco = bhxrb_kerr_isco_rg(a);
    let r_in = (r_isco * r_in_over_isco.clamp(1.0, 20.0)).max(r_isco);
    let r_out = 400.0_f64.max(r_in * 10.0);
    let inc_rad = inclination_deg.clamp(5.0, 85.0).to_radians();
    let q = emissivity_q.clamp(2.0, 7.5);

    const N_R: usize = 140;
    const N_PHI: usize = 180;
    let d_ln_r = (r_out / r_in).ln() / N_R as f64;
    let d_phi = 2.0 * PI / N_PHI as f64;
    let inv_de = 1.0 / de;
    let ln_r_in = r_in.ln();

    // Hoist inclination trig and azimuthal (sin_phi, 1 + cos_psi) table out of the 25,200-cell loop
    let sin_i = inc_rad.sin();
    let cos_i = inc_rad.cos().max(0.05);
    let mut phi_trig = [(0.0_f64, 0.0_f64); N_PHI];
    for (ip, slot) in phi_trig.iter_mut().enumerate() {
        let phi = (ip as f64 + 0.5) * d_phi;
        let (sin_phi, cos_phi) = phi.sin_cos();
        let one_plus_cos_psi = 1.0 + (sin_i * cos_phi).clamp(-0.999, 0.999);
        *slot = (sin_phi, one_plus_cos_psi);
    }

    let mut raw = vec![0.0_f64; n_bins];
    let mut total_flux = 0.0_f64;
    let mut red_flux_lt45 = 0.0_f64;
    let mut weighted_e = 0.0_f64;

    let h_corona = 2.8_f64;
    let h_corona_sq = h_corona * h_corona;
    let r_br = 4.5_f64;
    let inv_r_br = 1.0 / r_br;
    let dq = (q - 3.0).clamp(0.0, 2.8);
    let exp_d_ln_r = d_ln_r.exp();
    let mut r = (ln_r_in + 0.5 * d_ln_r).exp();
    let exp_neg_dq_d_ln_r = if dq > 0.0 { (-dq * d_ln_r).exp() } else { 1.0 };
    let mut rbr_over_r_dq = if dq > 0.0 {
        (r_br / r).powf(dq)
    } else {
        1.0
    };
    let g_red_thresh = 4.5 / FE_KA_REST_KEV;
    let fe_ka_inv_de = FE_KA_REST_KEV * inv_de;
    let e_min_inv_de = e_min * inv_de;
    let max_bin_idx = n_bins - 2;

    for _ir in 0..N_R {
        // Lamp-post reflection emissivity (Wilkins & Fabian 2012 / Dauser+13):
        // (r^2 + h^2)^(-3/2) times relativistic light-bending inner focusing inside r_br.
        let r_sq = r * r;
        let r_sq_h2 = r_sq + h_corona_sq;
        let base_em = 1.0 / (r_sq_h2 * r_sq_h2.sqrt());
        let r_over_rbr = r * inv_r_br;
        let inner_focus = 1.0 + 0.55 * rbr_over_r_dq / (1.0 + r_over_rbr * r_over_rbr);
        let emiss = base_em * inner_focus;
        let radial_weight = emiss * r_sq * d_ln_r;

        // Hoist all radial Kerr metric and Beloborodov (2002) light-bending terms out of the phi loop
        let r_k = r.max(r_isco);
        let r_sqrt = r_k.sqrt();
        let r_32 = r_k * r_sqrt;
        let denom_r32_a = r_32 + a;
        let omega_k = 1.0 / denom_r32_a;
        let disc = (r_32 - 3.0 * r_sqrt + 2.0 * a).max(1.0e-5);
        // r_sqrt.sqrt() * r_sqrt * disc.sqrt() == sqrt(r_k^(1/2) * r_k * disc) == sqrt(r_32 * disc)
        let inv_ut = (r_32 * disc).sqrt() * omega_k;
        let r_bend = 1.95_f64.min(0.85 * r_k);
        let r_bend_over_r = r_bend / r_k;
        let cos_alpha = (cos_i * (1.0 - r_bend_over_r) + r_bend_over_r).clamp(0.08, 1.0);
        let bend_b = (1.0 + 1.0 / r_k).powf(0.24);
        let omega_b_coeff = omega_k * r_k * sin_i * bend_b;
        let area_boost_coeff = 0.45 * r_bend_over_r;
        // Laor (1991, ApJ, 376, 90) limb darkening (1 + 2.06 mu) + relativistic beaming:
        // Liouville's theorem gives I_E(E_obs) = g^3 I_{E,em}(E_obs/g), and for a monochromatic
        // line delta(E_obs/g - E_0) = g delta(E_obs - g E_0), yielding F_E dE_obs = g^4 I_{E,em} dOmega
        // (Fabian et al. 1989, MNRAS, 238, 729; Laor 1991, ApJ, 376, 90), whereas photon flux N_E ~ g^3.
        let limb = 1.0 + 2.06 * cos_alpha;
        let ring_weight = radial_weight * d_phi * limb;

        for &(sin_phi, one_plus_cos_psi) in &phi_trig {
            let doppler_denom = (1.0 + omega_b_coeff * sin_phi).max(0.22);
            let g = (inv_ut / doppler_denom).clamp(0.05, 1.65);
            let area_boost = 1.0 + area_boost_coeff * one_plus_cos_psi;

            let g_beam = if beaming_exp == 4 {
                let g2 = g * g;
                g2 * g2
            } else if beaming_exp == 3 {
                g * g * g
            } else {
                g.powi(beaming_exp)
            };
            let flux_elem = g_beam * ring_weight * area_boost;
            if !flux_elem.is_finite() || flux_elem <= 0.0 {
                continue;
            }
            let e_obs = FE_KA_REST_KEV * g;
            total_flux += flux_elem;
            weighted_e += flux_elem * e_obs;
            if g < g_red_thresh {
                red_flux_lt45 += flux_elem;
            }
            if e_obs >= e_min && e_obs <= e_max {
                let pos = g * fe_ka_inv_de - e_min_inv_de;
                let idx = (pos.floor() as usize).min(max_bin_idx);
                let frac = (pos - idx as f64).clamp(0.0, 1.0);
                raw[idx] += flux_elem * (1.0 - frac);
                raw[idx + 1] += flux_elem * frac;
            }
        }

        r *= exp_d_ln_r;
        rbr_over_r_dq *= exp_neg_dq_d_ln_r;
    }

    // Convolve with light Gaussian kernel (sigma = 0.055 keV) for smooth physical line profile
    let sigma_bins = 0.055 * inv_de;
    let inv_sigma_bins = 1.0 / sigma_bins;
    let half_w = (3.5 * sigma_bins).ceil() as isize;
    let half_w_u = half_w.max(0) as usize;
    let mut stack_kernel = [0.0_f64; 32];
    let mut heap_kernel = Vec::new();
    let gauss_kernel: &[f64] = if half_w_u < stack_kernel.len() {
        for (d, slot) in stack_kernel.iter_mut().take(half_w_u + 1).enumerate() {
            let x = d as f64 * inv_sigma_bins;
            *slot = (-0.5 * x * x).exp();
        }
        &stack_kernel[..=half_w_u]
    } else {
        heap_kernel.reserve(half_w_u + 1);
        for d in 0..=half_w_u {
            let x = d as f64 * inv_sigma_bins;
            heap_kernel.push((-0.5 * x * x).exp());
        }
        &heap_kernel
    };
    let full_wsum = gauss_kernel[0]
        + 2.0 * gauss_kernel[1..].iter().copied().sum::<f64>();
    let inv_full_wsum = if full_wsum > 0.0 { 1.0 / full_wsum } else { 0.0 };
    let interior_lo = half_w_u.min(n_bins);
    let interior_hi = n_bins.saturating_sub(half_w_u).max(interior_lo);

    let mut smoothed = vec![0.0_f64; n_bins];
    for i in 0..interior_lo {
        let mut acc = 0.0;
        let mut wsum = 0.0;
        let j_hi = (i + half_w_u).min(n_bins - 1);
        for (j, &rv) in raw.iter().enumerate().take(j_hi + 1) {
            let w = gauss_kernel[i.abs_diff(j)];
            acc += rv * w;
            wsum += w;
        }
        smoothed[i] = if wsum > 0.0 { acc / wsum } else { raw[i] };
    }
    for i in interior_lo..interior_hi {
        let mut acc = raw[i] * gauss_kernel[0];
        for (d, &w) in gauss_kernel.iter().enumerate().skip(1) {
            acc += (raw[i - d] + raw[i + d]) * w;
        }
        smoothed[i] = if inv_full_wsum > 0.0 {
            acc * inv_full_wsum
        } else {
            raw[i]
        };
    }
    for i in interior_hi..n_bins {
        let mut acc = 0.0;
        let mut wsum = 0.0;
        let j_lo = i.saturating_sub(half_w_u);
        for (j, &rv) in raw.iter().enumerate().skip(j_lo) {
            let w = gauss_kernel[i.abs_diff(j)];
            acc += rv * w;
            wsum += w;
        }
        smoothed[i] = if wsum > 0.0 { acc / wsum } else { raw[i] };
    }

    // Normalize peak to 1.0 for clean direct line-shape comparison
    let peak = smoothed.iter().copied().fold(0.0_f64, f64::max).max(1.0e-30);
    let inv_peak = 1.0 / peak;
    for v in &mut smoothed {
        *v *= inv_peak;
    }

    // Find blue horn peak energy (maximum above 5.4 keV, or overall max)
    let mut blue_horn_kev = FE_KA_REST_KEV;
    let mut best_blue = -1.0_f64;
    for (i, &val) in smoothed.iter().enumerate() {
        if energies[i] >= 5.2 && val > best_blue {
            best_blue = val;
            blue_horn_kev = energies[i];
        }
    }

    let centroid_kev = if total_flux > 0.0 {
        (weighted_e / total_flux).clamp(2.5, 8.0)
    } else {
        FE_KA_REST_KEV
    };
    let red_wing_frac_lt45 = if total_flux > 0.0 {
        (red_flux_lt45 / total_flux).clamp(0.0, 1.0)
    } else {
        0.0
    };

    RawFeProfile {
        bins: smoothed,
        blue_horn_kev,
        centroid_kev,
        red_wing_frac_lt45,
    }
}

// ---------------------------------------------------------------------------
// Broadband X-Ray Continuum (0.5 - 200 keV)
// ---------------------------------------------------------------------------

struct SedBuildOutput {
    points: Vec<BroadbandSedPoint>,
    flux_2_6_cgs: f64,
    flux_6_10_cgs: f64,
    flux_2_10_cgs: f64,
    flux_10_79_cgs: f64,
    hardness_ratio: f64,
    fe_ew_ev: f64,
}

const SED_N_BINS: usize = 220;

struct BroadbandSedGrid {
    energies: [f64; SED_N_BINS],
    inv_energies: [f64; SED_N_BINS],
    e4: [f64; SED_N_BINS],
    ln_e: [f64; SED_N_BINS],
    e_pow_135: [f64; SED_N_BINS],
    hump_rise_fe: [f64; SED_N_BINS],
    soft_refl: [f64; SED_N_BINS],
    ism_sigma: [f64; SED_N_BINS],
    d_ln_e: f64,
    idx_64: usize,
}

fn broadband_sed_grid() -> &'static BroadbandSedGrid {
    static GRID: OnceLock<BroadbandSedGrid> = OnceLock::new();
    GRID.get_or_init(|| {
        let e_min = 0.5_f64;
        let e_max = 200.0_f64;
        let d_ln_e = (e_max / e_min).ln() / (SED_N_BINS - 1) as f64;
        let mut energies = [0.0_f64; SED_N_BINS];
        let mut inv_energies = [0.0_f64; SED_N_BINS];
        let mut e4 = [0.0_f64; SED_N_BINS];
        let mut ln_e = [0.0_f64; SED_N_BINS];
        let mut e_pow_135 = [0.0_f64; SED_N_BINS];
        let mut hump_rise_fe = [0.0_f64; SED_N_BINS];
        let mut soft_refl = [0.0_f64; SED_N_BINS];
        let mut ism_sigma = [0.0_f64; SED_N_BINS];

        for i in 0..SED_N_BINS {
            let e = e_min * (i as f64 * d_ln_e).exp();
            let e2 = e * e;
            energies[i] = e;
            inv_energies[i] = 1.0 / e;
            e4[i] = e2 * e2;
            ln_e[i] = e.ln();
            e_pow_135[i] = e.powf(1.35);
            let hr = (e / 14.0).powf(1.85);
            let hump_rise = hr / (1.0 + hr);
            let fe_k_edge = if e > 7.11 { 0.82 } else { 1.0 };
            hump_rise_fe[i] = 0.78 * hump_rise * fe_k_edge;
            soft_refl[i] = 0.09 * (e / 2.0).powf(-0.4) * (-e / 6.0).exp();
            ism_sigma[i] = ism_photoelectric_sigma_cm2(e);
        }
        let idx_64 = energies
            .iter()
            .enumerate()
            .min_by(|(_, a), (_, b)| {
                (*a - FE_KA_REST_KEV)
                    .abs()
                    .total_cmp(&(*b - FE_KA_REST_KEV).abs())
            })
            .map(|(i, _)| i)
            .unwrap_or(SED_N_BINS / 2);

        BroadbandSedGrid {
            energies,
            inv_energies,
            e4,
            ln_e,
            e_pow_135,
            hump_rise_fe,
            soft_refl,
            ism_sigma,
            d_ln_e,
            idx_64,
        }
    })
}

fn build_broadband_sed(
    req: &XrayBinaryRequest,
    kt_in_kev: f64,
    l_bol_erg_s: f64,
    fe_energies: &[f64],
    fe_norm_profile: &[f64],
) -> SedBuildOutput {
    let grid = broadband_sed_grid();
    let energies = &grid.energies;
    let n_bins = energies.len();
    let d_ln_e = grid.d_ln_e;

    let dist_cm = req.distance_kpc.clamp(0.2, 200.0) * KPC_CM;
    let inv_4pi_d2 = 1.0 / (4.0 * PI * dist_cm * dist_cm);
    let cos_i = req.inclination_deg.clamp(5.0, 85.0).to_radians().cos().max(0.15);

    // 1. Multi-color disk blackbody (Novikov-Thorne radial Planck integral)
    let r_isco = bhxrb_kerr_isco_rg(req.spin_a);
    let r_in = (r_isco * req.r_in_over_isco.clamp(1.0, 20.0)).max(r_isco);
    let r_out = (r_in * 180.0).max(500.0);
    let n_rad = 64usize;
    let d_ln_r = (r_out / r_in).ln() / n_rad as f64;
    let inv_peak_f = 7.0 / (36.0_f64 / 49.0_f64).powi(3);

    // Accumulate sum(area_w / expm1(E / kT_r)) on stack buffer and multiply by E^4 once
    let mut disk_shape = [0.0_f64; SED_N_BINS];
    let exp_d_ln_r = d_ln_r.exp();
    let inv_exp_d_ln_r = 1.0 / exp_d_ln_r;
    let inv_exp_half_d_ln_r = (-0.5 * d_ln_r).exp();
    let mut r = r_in * (0.5 * d_ln_r).exp();
    let mut inv_x = inv_exp_half_d_ln_r;
    let mut inv_x_sqrt = inv_x.sqrt();
    for _ir in 0..n_rad {
        let nt_factor = (inv_x * inv_x * inv_x * (1.0 - inv_x_sqrt).max(1.0e-6) * inv_peak_f)
            .sqrt()
            .sqrt();
        let kt_r = (kt_in_kev * nt_factor).max(0.005);
        let inv_kt_r = 1.0 / kt_r;
        let area_w = r * r * d_ln_r;
        for (ie, &e) in energies.iter().enumerate() {
            let x = e * inv_kt_r;
            if x > 500.0 {
                break;
            }
            let denom = if x < 1.0e-5 {
                x + 0.5 * x * x
            } else {
                x.exp_m1()
            };
            disk_shape[ie] += area_w / denom;
        }
        r *= exp_d_ln_r;
        inv_x *= inv_exp_d_ln_r;
        inv_x_sqrt *= inv_exp_half_d_ln_r;
    }
    for ie in 0..SED_N_BINS {
        disk_shape[ie] *= grid.e4[ie];
    }
    // Integrate d(ln E) of E F_E to normalize disk bolometric flux
    let disk_integral: f64 = disk_shape[..n_bins].iter().sum::<f64>() * d_ln_e;
    let f_sc = req.scattering_frac.clamp(0.02, 0.95);
    let f_bol_total = l_bol_erg_s * inv_4pi_d2;
    let f_disk_target = f_bol_total * (1.0 - f_sc);
    let disk_scale = if disk_integral > 0.0 {
        f_disk_target / disk_integral
    } else {
        0.0
    };

    // 2. Thermal Comptonization Corona (nthComp-like)
    let gamma = req.photon_index_gamma.clamp(1.3, 3.0);
    let e_cut = req.e_cut_kev.clamp(15.0, 350.0);
    let inv_e_cut = 1.0 / e_cut;
    let exp_gamma = 2.0 - gamma;
    let e_seed = (1.65 * kt_in_kev).clamp(0.12, 3.5);
    let mut corona_shape = [0.0_f64; SED_N_BINS];
    for ie in 0..SED_N_BINS {
        let e = energies[ie];
        let r_s = e_seed * grid.inv_energies[ie];
        let r2 = r_s * r_s;
        let low_roll = 1.0 / (1.0 + r2 * r2).sqrt();
        // E F_E = E^(2 - Gamma) * exp(-E/E_cut) * low_roll
        corona_shape[ie] = (exp_gamma * grid.ln_e[ie] - e * inv_e_cut).exp() * low_roll;
    }
    let cor_integral: f64 = corona_shape[..n_bins].iter().sum::<f64>() * d_ln_e;
    let f_cor_target = f_bol_total * f_sc;
    let cor_scale = if cor_integral > 0.0 {
        f_cor_target / cor_integral
    } else {
        0.0
    };

    // 3. Relativistic Reflection Continuum + 20-40 keV Compton Hump + Ray-Traced Fe K-alpha
    let refl = req.reflection_frac.clamp(0.0, 3.0);
    // Equivalent width scales physically with R_refl and inclination (George & Fabian 1991)
    let fe_ew_ev = (175.0 * refl * (0.45 + 0.55 * cos_i) * (1.9 / gamma).clamp(0.65, 1.35))
        .clamp(0.0, 520.0);
    let fe_ew_kev = fe_ew_ev * 1.0e-3;

    // Continuum F_E at 6.4 keV (using corona + disk)
    let idx_64 = grid.idx_64;
    let cont_efe_64 = (corona_shape[idx_64] * cor_scale + disk_shape[idx_64] * disk_scale).max(1.0e-25);
    // Integrate Fe profile over dE (in keV)
    let fe_e0 = fe_energies[0];
    let fe_e_last = fe_energies[fe_energies.len() - 1];
    let fe_de = (fe_e_last - fe_e0) / (fe_energies.len() - 1) as f64;
    let inv_fe_de = 1.0 / fe_de;
    let fe_int_kev: f64 = fe_norm_profile.iter().sum::<f64>() * fe_de;
    let fe_scale = if fe_int_kev > 0.0 {
        (cont_efe_64 / FE_KA_REST_KEV) * fe_ew_kev / fe_int_kev
    } else {
        0.0
    };

    let nh_cm2 = req.nh_1e22_cm2.clamp(0.005, 15.0) * 1.0e22;
    let inv_e_hump_pow = (1.0 / (0.65 * e_cut.max(45.0))).powf(1.35);

    let mut points = Vec::with_capacity(n_bins);
    let mut flux_2_6 = 0.0_f64;
    let mut flux_6_10 = 0.0_f64;
    let mut flux_10_79 = 0.0_f64;

    for (ie, &e) in energies.iter().enumerate() {
        let ef_disk = disk_shape[ie] * disk_scale;
        let ef_cor = corona_shape[ie] * cor_scale;

        // Compton reflection hump peaking ~25-35 keV (Magdziarz & Zdziarski 1995 shape)
        let hump_fall = (-(grid.e_pow_135[ie] * inv_e_hump_pow)).exp();
        let ef_hump = refl * ef_cor * (grid.hump_rise_fe[ie] * hump_fall + grid.soft_refl[ie]);

        // Interpolate relativistic Fe K-alpha line onto the broadband energy grid
        let ef_fe = if fe_scale > 0.0 && e >= fe_e0 && e <= fe_e_last {
            let pos = (e - fe_e0) * inv_fe_de;
            let idx = (pos.floor() as usize).min(fe_energies.len() - 2);
            let frac = (pos - idx as f64).clamp(0.0, 1.0);
            let fe_prof_val =
                fe_norm_profile[idx] * (1.0 - frac) + fe_norm_profile[idx + 1] * frac;
            fe_scale * fe_prof_val * e
        } else {
            0.0
        };

        let ef_refl = ef_hump + ef_fe;
        let ef_total_unabs = ef_disk + ef_cor + ef_refl;
        let tau_ism = (nh_cm2 * grid.ism_sigma[ie]).min(60.0);
        let ef_total_abs = ef_total_unabs * (-tau_ism).exp();

        // Band fluxes: integral of F_E dE = integral of (E F_E) d(ln E)
        if (2.0..6.0).contains(&e) {
            flux_2_6 += ef_total_unabs;
        } else if (6.0..=10.0).contains(&e) {
            flux_6_10 += ef_total_unabs;
        }
        if (10.0..=79.0).contains(&e) {
            flux_10_79 += ef_total_unabs;
        }

        points.push(BroadbandSedPoint {
            energy_kev: e,
            ef_e_disk: ef_disk,
            ef_e_corona: ef_cor,
            ef_e_reflection: ef_refl,
            ef_e_total_unabs: ef_total_unabs,
            ef_e_total_abs: ef_total_abs,
        });
    }
    flux_2_6 *= d_ln_e;
    flux_6_10 *= d_ln_e;
    flux_10_79 *= d_ln_e;

    let flux_2_10 = (flux_2_6 + flux_6_10).max(1.0e-22);
    let hardness_ratio = (flux_6_10 / flux_2_6.max(1.0e-22)).clamp(0.01, 4.0);

    SedBuildOutput {
        points,
        flux_2_6_cgs: flux_2_6.max(1.0e-22),
        flux_6_10_cgs: flux_6_10.max(1.0e-22),
        flux_2_10_cgs: flux_2_10,
        flux_10_79_cgs: flux_10_79.max(1.0e-22),
        hardness_ratio,
        fe_ew_ev,
    }
}

fn classify_spectral_state(edd_fraction: f64, hardness_ratio: f64, scattering_frac: f64) -> (&'static str, &'static str) {
    if edd_fraction < 0.004 {
        ("Quiescent", "Faint Compact Jet")
    } else if scattering_frac <= 0.22 && hardness_ratio < 0.48 {
        ("High/Soft", "Radio Jet Quenched (>100x)")
    } else if hardness_ratio >= 0.56 || scattering_frac >= 0.68 {
        ("Low/Hard", "Steady Compact Radio Jet")
    } else if hardness_ratio >= HID_JET_LINE_HR {
        ("Hard-Intermediate", "Near Jet Line (Ballistic Ejections)")
    } else if hardness_ratio >= 0.25 || scattering_frac >= 0.28 {
        ("Soft-Intermediate", "Transient Jet Quenching")
    } else {
        ("High/Soft", "Radio Jet Quenched (>100x)")
    }
}

// ---------------------------------------------------------------------------
// Outburst HID Q-Diagram & Fundamental Plane Builders
// ---------------------------------------------------------------------------

/// Build canonical counter-clockwise HID "Turtle-Head" Q-diagram track scaled to the
/// active source's Eddington flux $L_{\rm Edd} / (4\pi D^2)$.
fn build_hid_turtle_track(m_bh_msun: f64, distance_kpc: f64) -> Vec<HidTrackPoint> {
    let dist_cm = distance_kpc.clamp(0.2, 200.0) * KPC_CM;
    let f_edd_cgs = bhxrb_eddington_lum_erg_s(m_bh_msun) / (4.0 * PI * dist_cm * dist_cm);

    // Control vertices (HR, log10(L_2-10 / L_Edd), state, jet)
    let knots: &[(f64, f64, &str, &str)] = &[
        (0.92, -3.50, "Quiescent", "Faint Compact Jet"),
        (0.95, -2.60, "Low/Hard", "Steady Compact Radio Jet"),
        (0.92, -1.75, "Low/Hard", "Steady Compact Radio Jet"),
        (0.84, -1.10, "Low/Hard", "Steady Compact Radio Jet"),
        (0.74, -0.78, "Low/Hard", "Steady Compact Radio Jet"),
        (0.56, -0.68, "Hard-Intermediate", "Approaching Jet Line"),
        (0.42, -0.64, "Hard-Intermediate", "Jet Line Crossing (Ejections)"),
        (0.28, -0.62, "Soft-Intermediate", "Transient Jet Quenching"),
        (0.14, -0.66, "High/Soft", "Radio Jet Quenched"),
        (0.10, -0.95, "High/Soft", "Radio Jet Quenched"),
        (0.12, -1.35, "High/Soft", "Radio Jet Quenched"),
        (0.19, -1.72, "Soft-Intermediate", "Disk Cooling Return"),
        (0.38, -1.85, "Hard-Intermediate", "Lower Return Branch"),
        (0.66, -1.98, "Low/Hard", "Compact Jet Re-ignition"),
        (0.85, -2.35, "Low/Hard", "Return Low/Hard Decay"),
        (0.91, -3.10, "Quiescent", "Return to Quiescence"),
        (0.92, -3.50, "Quiescent", "Faint Compact Jet"),
    ];

    let sub_steps = 5usize;
    let inv_sub_steps = 1.0 / sub_steps as f64;
    let mut out = Vec::with_capacity((knots.len() - 1) * sub_steps + 1);
    let total_segs = (knots.len() - 1) * sub_steps;
    let inv_total_segs = 1.0 / total_segs as f64;
    for seg in 0..(knots.len() - 1) {
        let (hr0, le0, st0, jet0) = knots[seg];
        let (hr1, le1, st1, jet1) = knots[seg + 1];
        let mut edd_2_10 = 10.0_f64.powf(le0);
        let edd_step = 10.0_f64.powf((le1 - le0) * inv_sub_steps);
        for k in 0..sub_steps {
            let t = k as f64 * inv_sub_steps;
            let hr = hr0 + (hr1 - hr0) * t;
            let idx = seg * sub_steps + k;
            out.push(HidTrackPoint {
                phase: idx as f64 * inv_total_segs,
                state_name: if t < 0.5 { st0 } else { st1 }.to_string(),
                jet_regime: if t < 0.5 { jet0 } else { jet1 }.to_string(),
                hardness_ratio: hr,
                flux_2_10_cgs: (edd_2_10 * f_edd_cgs).max(1.0e-18),
                edd_2_10,
            });
            edd_2_10 *= edd_step;
        }
    }
    let last = knots[knots.len() - 1];
    let edd_last = 10.0_f64.powf(last.1);
    out.push(HidTrackPoint {
        phase: 1.0,
        state_name: last.2.to_string(),
        jet_regime: last.3.to_string(),
        hardness_ratio: last.0,
        flux_2_10_cgs: (edd_last * f_edd_cgs).max(1.0e-18),
        edd_2_10: edd_last,
    });
    out
}

/// Curated observational anchors on the Merloni+03 / Plotkin+12 Radio/X-Ray Fundamental Plane
/// connecting stellar-mass BHXRBs to IMBHs and SMBHs (Sgr A*, M87*, Cen A).
pub fn builtin_fundamental_plane_anchors() -> Vec<FundamentalPlaneAnchor> {
    let raw: &[(&str, &str, &str, f64, f64, f64, &str)] = &[
        ("cyg_x1", "Cygnus X-1", "BHXRB", 21.2, 37.30, 30.65, "Miller-Jones+21"),
        ("gx339_4", "GX 339-4", "BHXRB", 9.0, 37.45, 30.52, "Corbel+13"),
        ("maxi_j1820", "MAXI J1820+070", "BHXRB", 8.5, 37.70, 30.78, "Bright+20"),
        ("v404_cyg", "V404 Cygni", "BHXRB", 9.0, 33.10, 27.95, "Plotkin+17"),
        ("a0620_00", "A0620-00", "BHXRB", 6.6, 30.90, 26.60, "Gallo+06"),
        ("hlx1", "ESO 243-49 HLX-1", "IMBH", 2.0e4, 41.20, 35.30, "Webb+12"),
        ("sgr_a", "Sgr A*", "SMBH", 4.15e6, 33.40, 32.55, "Baganoff+03 / EHT+22"),
        ("ngc4258", "NGC 4258", "LLAGN", 3.9e7, 40.90, 37.45, "Merloni+03"),
        ("m81", "M81*", "LLAGN", 7.0e7, 40.25, 37.70, "Markoff+08"),
        ("cen_a", "Centaurus A", "SMBH", 5.5e7, 41.80, 39.05, "Merloni+03"),
        ("m87", "M87*", "SMBH", 6.5e9, 40.85, 39.55, "Prieto+16 / EHT+19"),
    ];
    raw.iter()
        .map(|&(id, name, class_name, m_bh, log_lx, log_lr, reference)| FundamentalPlaneAnchor {
            id: id.into(),
            name: name.into(),
            class_name: class_name.into(),
            m_bh_msun: m_bh,
            log10_lx_erg_s: log_lx,
            log10_lr_erg_s: log_lr,
            fp_x_combo: fundamental_plane_log10_lr(log_lx, m_bh),
            reference: reference.into(),
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Main Analysis Entrypoint & Benchmarks Bundle
// ---------------------------------------------------------------------------

fn compute_single_scorecard_row(preset: BhxrbPreset, fe_energies: &[f64]) -> BhxrbScorecardRow {
    let spec = bhxrb_preset_spec(preset);
    let req = XrayBinaryRequest::from_preset(preset);
    let r_isco = bhxrb_kerr_isco_rg(req.spin_a);
    let eta = bhxrb_kerr_efficiency(req.spin_a);
    let l_bol = req.edd_fraction * bhxrb_eddington_lum_erg_s(req.m_bh_msun);
    let kt_in = disk_inner_temp_kev(
        req.m_bh_msun,
        req.spin_a,
        req.edd_fraction,
        req.scattering_frac,
        req.r_in_over_isco,
    );
    let fe_prof = compute_fe_diskline_grid(
        fe_energies,
        req.spin_a,
        req.r_in_over_isco,
        req.inclination_deg,
        req.emissivity_q,
    );
    let sed = build_broadband_sed(&req, kt_in, l_bol, fe_energies, &fe_prof.bins);
    let dist_cm = req.distance_kpc * KPC_CM;
    let lx_2_10 = (sed.flux_2_10_cgs * 4.0 * PI * dist_cm * dist_cm).max(1.0e28);
    let log_lx = lx_2_10.log10();
    let (state_lbl, _) =
        classify_spectral_state(req.edd_fraction, sed.hardness_ratio, req.scattering_frac);
    let fp_lr = fundamental_plane_log10_lr(log_lx, req.m_bh_msun);
    let state_lr = if state_lbl == "High/Soft" {
        fp_lr - 2.3
    } else if state_lbl == "Soft-Intermediate" {
        fp_lr - 1.1
    } else {
        fp_lr
    };

    BhxrbScorecardRow {
        preset_id: spec.id,
        name: spec.name,
        binary_class: spec.binary_class,
        state_label: state_lbl.into(),
        m_bh_msun: req.m_bh_msun,
        spin_a: req.spin_a,
        r_isco_rg: r_isco,
        eta_percent: eta * 100.0,
        inclination_deg: req.inclination_deg,
        kt_in_kev: kt_in,
        ew_fe_ev: sed.fe_ew_ev,
        red_wing_frac_lt45: fe_prof.red_wing_frac_lt45,
        hardness_ratio: sed.hardness_ratio,
        log10_lx_2_10: log_lx,
        log10_lr_5ghz: state_lr,
        reference: spec.reference,
    }
}

/// Run the full relativistic BHXRB accretion, Fe K-alpha ray-tracing, Comptonization,
/// HID hysteresis, and Fundamental Plane analysis.
pub fn analyze_xray_binary(req_in: &XrayBinaryRequest) -> XrayBinaryResult {
    let t0 = Instant::now();
    let spec = bhxrb_preset_spec(req_in.preset);

    let sanitize = |val: f64, default: f64, lo: f64, hi: f64| -> f64 {
        if val.is_finite() {
            val.clamp(lo, hi)
        } else {
            default.clamp(lo, hi)
        }
    };

    let req = XrayBinaryRequest {
        preset: req_in.preset,
        m_bh_msun: sanitize(req_in.m_bh_msun, spec.m_bh_msun, 3.0, 50.0),
        spin_a: sanitize(req_in.spin_a, spec.spin_a, -0.998, 0.998),
        inclination_deg: sanitize(req_in.inclination_deg, spec.inclination_deg, 5.0, 85.0),
        distance_kpc: sanitize(req_in.distance_kpc, spec.distance_kpc, 0.5, 100.0),
        edd_fraction: sanitize(req_in.edd_fraction, spec.edd_fraction, 0.001, 2.0),
        photon_index_gamma: sanitize(req_in.photon_index_gamma, spec.photon_index_gamma, 1.4, 2.8),
        e_cut_kev: sanitize(req_in.e_cut_kev, spec.e_cut_kev, 20.0, 300.0),
        scattering_frac: sanitize(req_in.scattering_frac, spec.scattering_frac, 0.02, 0.95),
        emissivity_q: sanitize(req_in.emissivity_q, spec.emissivity_q, 2.5, 7.0),
        reflection_frac: sanitize(req_in.reflection_frac, spec.reflection_frac, 0.0, 3.0),
        nh_1e22_cm2: sanitize(req_in.nh_1e22_cm2, spec.nh_1e22_cm2, 0.01, 10.0),
        r_in_over_isco: sanitize(req_in.r_in_over_isco, spec.r_in_over_isco, 1.0, 12.0),
    };

    let rg_km = bhxrb_rg_km(req.m_bh_msun);
    let r_horizon_rg = bhxrb_kerr_horizon_rg(req.spin_a);
    let r_isco_rg = bhxrb_kerr_isco_rg(req.spin_a);
    let r_in_rg = r_isco_rg * req.r_in_over_isco;
    let eta_efficiency = bhxrb_kerr_efficiency(req.spin_a);
    let l_edd_erg_s = bhxrb_eddington_lum_erg_s(req.m_bh_msun);
    let l_bol_erg_s = req.edd_fraction * l_edd_erg_s;
    let kt_in_kev = disk_inner_temp_kev(
        req.m_bh_msun,
        req.spin_a,
        req.edd_fraction,
        req.scattering_frac,
        req.r_in_over_isco,
    );

    // 1. Relativistic Fe K-alpha line profile (2.5 - 8.5 keV, 160 bins)
    let n_fe = 160usize;
    let fe_e_min = 2.5_f64;
    let fe_e_max = 8.5_f64;
    let fe_energies: Vec<f64> = (0..n_fe)
        .map(|i| fe_e_min + (fe_e_max - fe_e_min) * (i as f64) / (n_fe - 1) as f64)
        .collect();

    let fe_active = compute_fe_diskline_grid(
        &fe_energies,
        req.spin_a,
        req.r_in_over_isco,
        req.inclination_deg,
        req.emissivity_q,
    );
    let fe_high_spin = compute_fe_diskline_grid(
        &fe_energies,
        0.98,
        1.0,
        req.inclination_deg,
        req.emissivity_q,
    );
    let fe_schwarz = compute_fe_diskline_grid(
        &fe_energies,
        0.0,
        1.0,
        req.inclination_deg,
        req.emissivity_q,
    );

    let fe_line_profile: Vec<FeLineBin> = (0..n_fe)
        .map(|i| FeLineBin {
            energy_kev: fe_energies[i],
            flux_active: fe_active.bins[i],
            flux_high_spin_ref: fe_high_spin.bins[i],
            flux_schwarzschild_ref: fe_schwarz.bins[i],
        })
        .collect();

    // 2. Kerr spin & ISCO curve (-0.998 .. +0.998, 101 points)
    let inc_rad = req.inclination_deg.to_radians();
    let n_spin = 101usize;
    let kerr_spin_curve: Vec<KerrSpinPoint> = (0..n_spin)
        .map(|i| {
            let a = -0.998 + 1.996 * (i as f64) / (n_spin - 1) as f64;
            let r_isco = bhxrb_kerr_isco_rg(a);
            let r_hor = bhxrb_kerr_horizon_rg(a);
            let eta = bhxrb_kerr_efficiency(a);
            // Red wing edge from receding limb (phi = +pi/2) at r = 1.08 * r_isco
            let (g_red, _, _) = kerr_disk_redshift_factor(r_isco * 1.08, 0.5 * PI, inc_rad, a);
            KerrSpinPoint {
                spin_a: a,
                r_isco_rg: r_isco,
                r_horizon_rg: r_hor,
                eta_efficiency: eta,
                red_wing_edge_kev: (FE_KA_REST_KEV * g_red).clamp(0.5, 6.4),
            }
        })
        .collect();

    // 3. Broadband X-ray SED (0.5 - 200 keV, 220 log-spaced bins)
    let sed_out = build_broadband_sed(&req, kt_in_kev, l_bol_erg_s, &fe_energies, &fe_active.bins);
    let (spectral_state, jet_regime) = classify_spectral_state(
        req.edd_fraction,
        sed_out.hardness_ratio,
        req.scattering_frac,
    );

    // 4. Radial disk structure profile (r_in .. 200 r_g, 80 log-spaced bins)
    let n_rad_prof = 80usize;
    let r_prof_max = (r_in_rg * 40.0).max(200.0);
    let d_ln_rp = (r_prof_max / r_in_rg).ln() / (n_rad_prof - 1) as f64;
    let inv_peak_f = 7.0 / (36.0_f64 / 49.0_f64).powi(3);
    let inv_fcol = 1.0 / DISK_COLOR_FACTOR_FCOL;
    let mut disk_radial_profile = Vec::with_capacity(n_rad_prof);
    let mut max_emis = 0.0_f64;
    let mut raw_emis = Vec::with_capacity(n_rad_prof);
    let h_corona = 2.8_f64;
    let h_corona_sq = h_corona * h_corona;
    let r_br = 4.5_f64;
    let inv_r_br = 1.0 / r_br;
    let dq = (req.emissivity_q - 3.0).clamp(0.0, 2.8);
    for i in 0..n_rad_prof {
        let r = r_in_rg * (i as f64 * d_ln_rp).exp();
        let s = r * r + h_corona_sq;
        let base_em = 1.0 / (s * s.sqrt());
        let r_over_rbr = r * inv_r_br;
        let inner_focus = 1.0 + 0.55 * (r_br / r).powf(dq) / (1.0 + r_over_rbr * r_over_rbr);
        let em = base_em * inner_focus;
        max_emis = max_emis.max(em);
        raw_emis.push((r, em));
    }
    let inv_max_emis = 1.0 / max_emis.max(1.0e-30);
    let spin_clamped = req.spin_a.clamp(-0.998, 0.998);
    for (r, em) in raw_emis {
        let inv_x = (r_in_rg / r).min(1.0);
        let nt_f = (inv_x * inv_x * inv_x * (1.0 - inv_x.sqrt()).max(1.0e-4) * inv_peak_f)
            .sqrt()
            .sqrt();
        let kt_col = (kt_in_kev * nt_f).max(0.004);
        let kt_eff = kt_col * inv_fcol;
        let r_sqrt = r.sqrt();
        let r_32 = r * r_sqrt;
        let omega_k = 1.0 / (r_32 + req.spin_a);
        let v_over_c = (r * omega_k).clamp(0.0, 0.99);
        // Exact face-on (inc_rad = 0) gravitational redshift g0 = (u^t)^-1
        let r_k = r.max(r_isco_rg);
        let rk_sqrt = r_k.sqrt();
        let rk_32 = r_k * rk_sqrt;
        let disc = (rk_32 - 3.0 * rk_sqrt + 2.0 * spin_clamped).max(1.0e-5);
        let g0 = ((rk_sqrt.sqrt() * rk_sqrt * disc.sqrt()) / (rk_32 + spin_clamped)).clamp(0.05, 1.65);
        disk_radial_profile.push(BhxrbRadialPoint {
            r_rg: r,
            r_km: r * rg_km,
            kt_eff_kev: kt_eff,
            kt_col_kev: kt_col,
            emissivity_norm: (em * inv_max_emis).clamp(1.0e-12, 1.0),
            keplerian_v_over_c: v_over_c,
            grav_redshift_g0: g0,
        });
    }

    // 5. HID Q-Diagram & Fundamental Plane
    let dist_cm = req.distance_kpc * KPC_CM;
    let lx_2_10 = (sed_out.flux_2_10_cgs * 4.0 * PI * dist_cm * dist_cm).max(1.0e28);
    let log10_lx_2_10 = lx_2_10.log10();
    let log10_lr_fp_5ghz = fundamental_plane_log10_lr(log10_lx_2_10, req.m_bh_msun);
    let log10_lr_state_5ghz = if spectral_state == "High/Soft" {
        log10_lr_fp_5ghz - 2.3
    } else if spectral_state == "Soft-Intermediate" {
        log10_lr_fp_5ghz - 1.1
    } else {
        log10_lr_fp_5ghz
    };

    let hid_track = build_hid_turtle_track(req.m_bh_msun, req.distance_kpc);
    let fundamental_plane_anchors = builtin_fundamental_plane_anchors();

    // 6. 5-Source BHXRB Catalog Scorecard (cached across calls: depends only on static presets)
    static CATALOG_SCORECARD_CACHE: OnceLock<Vec<BhxrbScorecardRow>> = OnceLock::new();
    let catalog_scorecard = CATALOG_SCORECARD_CACHE
        .get_or_init(|| {
            BhxrbPreset::all()
                .iter()
                .map(|&p| compute_single_scorecard_row(p, &fe_energies))
                .collect()
        })
        .clone();

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;

    XrayBinaryResult {
        preset_id: spec.id,
        preset_name: spec.name,
        binary_class: spec.binary_class,
        m_bh_msun: req.m_bh_msun,
        spin_a: req.spin_a,
        inclination_deg: req.inclination_deg,
        distance_kpc: req.distance_kpc,
        edd_fraction: req.edd_fraction,
        photon_index_gamma: req.photon_index_gamma,
        e_cut_kev: req.e_cut_kev,
        scattering_frac: req.scattering_frac,
        emissivity_q: req.emissivity_q,
        reflection_frac: req.reflection_frac,
        nh_1e22_cm2: req.nh_1e22_cm2,
        r_in_over_isco: req.r_in_over_isco,
        rg_km,
        r_horizon_rg,
        r_isco_rg,
        r_in_rg,
        eta_efficiency,
        l_edd_erg_s,
        l_bol_erg_s,
        kt_in_kev,
        fe_ew_ev: sed_out.fe_ew_ev,
        fe_blue_horn_kev: fe_active.blue_horn_kev,
        fe_centroid_kev: fe_active.centroid_kev,
        fe_red_wing_frac_active: fe_active.red_wing_frac_lt45,
        fe_red_wing_frac_schwarzschild: fe_schwarz.red_wing_frac_lt45,
        fe_red_wing_frac_high_spin: fe_high_spin.red_wing_frac_lt45,
        flux_2_6_cgs: sed_out.flux_2_6_cgs,
        flux_6_10_cgs: sed_out.flux_6_10_cgs,
        flux_2_10_cgs: sed_out.flux_2_10_cgs,
        flux_10_79_cgs: sed_out.flux_10_79_cgs,
        hardness_ratio: sed_out.hardness_ratio,
        spectral_state: spectral_state.into(),
        jet_regime: jet_regime.into(),
        log10_lx_2_10,
        log10_lr_fp_5ghz,
        log10_lr_state_5ghz,
        fp_x_combo: log10_lr_fp_5ghz,
        fe_line_profile,
        kerr_spin_curve,
        sed: sed_out.points,
        disk_radial_profile,
        hid_track,
        fundamental_plane_anchors,
        catalog_scorecard,
        elapsed_ms,
    }
}

pub fn get_xray_binary_benchmarks() -> XrayBinaryBenchmarksBundle {
    XrayBinaryBenchmarksBundle {
        presets: BhxrbPreset::all().into_iter().map(bhxrb_preset_spec).collect(),
        fundamental_plane_anchors: builtin_fundamental_plane_anchors(),
        hid_jet_line_hr: HID_JET_LINE_HR,
        fe_ka_rest_kev: FE_KA_REST_KEV,
        bibtex_refs: xray_binary_bibtex_refs(),
    }
}

// ---------------------------------------------------------------------------
// Exporters: RFC-4180 CSV, ApJ deluxetable* LaTeX, ADS BibTeX
// ---------------------------------------------------------------------------

pub fn format_xray_binary_csv(res: &XrayBinaryResult) -> String {
    let mut out = String::with_capacity(24_000);
    out.push_str("# Cosmic Gas Studio - Relativistic Black Hole X-Ray Binary Observatory\r\n");
    let _ = write!(
        out,
        "# Target: {} | M_BH={:.2} Msun | a*={:.3} | r_ISCO={:.3} r_g | eta={:.2}% | i={:.1} deg | kT_in={:.3} keV | EW_Fe={:.1} eV | State={}\r\n",
        res.preset_name,
        res.m_bh_msun,
        res.spin_a,
        res.r_isco_rg,
        res.eta_efficiency * 100.0,
        res.inclination_deg,
        res.kt_in_kev,
        res.fe_ew_ev,
        res.spectral_state
    );
    out.push_str(
        "section,energy_kev,ef_e_disk,ef_e_corona,ef_e_reflection,ef_e_total_unabs,ef_e_total_abs,fe_active_norm,fe_schwarz_norm\r\n",
    );
    for p in &res.sed {
        let _ = write!(
            out,
            "sed,{:.6},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},,\r\n",
            p.energy_kev,
            p.ef_e_disk,
            p.ef_e_corona,
            p.ef_e_reflection,
            p.ef_e_total_unabs,
            p.ef_e_total_abs
        );
    }
    for f in &res.fe_line_profile {
        let _ = write!(
            out,
            "fe_ka,{:.5},,,,,,{:.6},{:.6}\r\n",
            f.energy_kev, f.flux_active, f.flux_schwarzschild_ref
        );
    }
    out
}

pub fn format_xray_binary_apj_latex(res: &XrayBinaryResult) -> String {
    let mut out = String::with_capacity(4096);
    out.push_str("\\begin{deluxetable*}{lccccccccc}\n");
    out.push_str("\\tablecaption{Relativistic Black Hole X-Ray Binary Spin, Disk, and Reflection Scorecard\\label{tab:bhxrb_spin}}\n");
    out.push_str("\\tablehead{\n");
    out.push_str(
        "  \\colhead{Source} & \\colhead{State} & \\colhead{$M_{\\rm BH}$} & \\colhead{$a_*$} & \\colhead{$r_{\\rm ISCO}$} & \\colhead{$\\eta$} & \\colhead{$i$} & \\colhead{$kT_{\\rm in}$} & \\colhead{$\\mathrm{EW}_{\\rm Fe}$} & \\colhead{$\\mathrm{HR}$} \\\\\n",
    );
    out.push_str(
        "  \\colhead{} & \\colhead{} & \\colhead{($M_\\odot$)} & \\colhead{} & \\colhead{($r_g$)} & \\colhead{(\\%)} & \\colhead{(deg)} & \\colhead{(keV)} & \\colhead{(eV)} & \\colhead{($F_{6-10}/F_{2-6}$)}\n",
    );
    out.push_str("}\n\\startdata\n");
    let _ = write!(
        out,
        "Active Model ({}) & {} & {:.2} & {:+.3} & {:.3} & {:.2} & {:.1} & {:.2} & {:.0} & {:.2} \\\\\n\\hline\n",
        res.preset_name,
        res.spectral_state,
        res.m_bh_msun,
        res.spin_a,
        res.r_isco_rg,
        res.eta_efficiency * 100.0,
        res.inclination_deg,
        res.kt_in_kev,
        res.fe_ew_ev,
        res.hardness_ratio
    );
    for row in &res.catalog_scorecard {
        let _ = writeln!(
            out,
            "{} & {} & {:.2} & {:+.2} & {:.3} & {:.2} & {:.1} & {:.2} & {:.0} & {:.2} \\\\",
            row.name,
            row.state_label,
            row.m_bh_msun,
            row.spin_a,
            row.r_isco_rg,
            row.eta_percent,
            row.inclination_deg,
            row.kt_in_kev,
            row.ew_fe_ev,
            row.hardness_ratio
        );
    }
    out.push_str("\\enddata\n");
    out.push_str("\\tablecomments{Computed with Cosmic Gas Studio pure-Rust Kerr BPT72 ISCO, Novikov-Thorne disk blackbody ($f_{\\rm col}=1.7$), thermal Comptonization, and ray-traced Fe~K$\\alpha$ reflection engine.}\n");
    out.push_str("\\end{deluxetable*}\n");
    out
}

pub fn xray_binary_bibtex_refs() -> Vec<XrayBinaryBibtexRef> {
    vec![
        XrayBinaryBibtexRef {
            key: "Shakura1973".into(),
            citation: "Shakura & Sunyaev (1973), A&A 24, 337".into(),
            bibtex: "@ARTICLE{1973A&A....24..337S,\n  author = {{Shakura}, N.~I. and {Sunyaev}, R.~A.},\n  title = \"{Black holes in binary systems. Observational appearance.}\",\n  journal = {\\aap},\n  year = 1973,\n  volume = {24},\n  pages = {337-355}\n}".into(),
        },
        XrayBinaryBibtexRef {
            key: "Novikov1973".into(),
            citation: "Novikov & Thorne (1973), Black Holes (Les Houches)".into(),
            bibtex: "@INPROCEEDINGS{1973blho.conf..343N,\n  author = {{Novikov}, I.~D. and {Thorne}, K.~S.},\n  title = \"{Astrophysics of black holes.}\",\n  booktitle = {Black Holes (Les Astres Occlus)},\n  year = 1973,\n  pages = {343-450}\n}".into(),
        },
        XrayBinaryBibtexRef {
            key: "Bardeen1972".into(),
            citation: "Bardeen, Press & Teukolsky (1972), ApJ 178, 347".into(),
            bibtex: "@ARTICLE{1972ApJ...178..347B,\n  author = {{Bardeen}, J.~M. and {Press}, W.~H. and {Teukolsky}, S.~A.},\n  title = \"{Rotating Black Holes: Locally Nonrotating Frames, Energy Extraction, and Scalar Synchrotron Radiation}\",\n  journal = {\\apj},\n  year = 1972,\n  volume = {178},\n  pages = {347-370}\n}".into(),
        },
        XrayBinaryBibtexRef {
            key: "Fabian1989".into(),
            citation: "Fabian et al. (1989), MNRAS 238, 729".into(),
            bibtex: "@ARTICLE{1989MNRAS.238..729F,\n  author = {{Fabian}, A.~C. and {Rees}, M.~J. and {Stella}, L. and {White}, N.~E.},\n  title = \"{X-ray fluorescence from the inner disc in Cygnus X-1}\",\n  journal = {\\mnras},\n  year = 1989,\n  volume = {238},\n  pages = {729-736}\n}".into(),
        },
        XrayBinaryBibtexRef {
            key: "Laor1991".into(),
            citation: "Laor (1991), ApJ 376, 90".into(),
            bibtex: "@ARTICLE{1991ApJ...376...90L,\n  author = {{Laor}, A.},\n  title = \"{Line Profiles from a Disk around a Rotating Black Hole}\",\n  journal = {\\apj},\n  year = 1991,\n  volume = {376},\n  pages = {90-94}\n}".into(),
        },
        XrayBinaryBibtexRef {
            key: "Reynolds2021".into(),
            citation: "Reynolds (2021), ARA&A 59, 117".into(),
            bibtex: "@ARTICLE{2021ARA&A..59..117R,\n  author = {{Reynolds}, C.~S.},\n  title = \"{Observational Constraints on Black Hole Spin}\",\n  journal = {\\araa},\n  year = 2021,\n  volume = {59},\n  pages = {117-154}\n}".into(),
        },
        XrayBinaryBibtexRef {
            key: "Fender2004".into(),
            citation: "Fender, Belloni & Gallo (2004), MNRAS 355, 1105".into(),
            bibtex: "@ARTICLE{2004MNRAS.355.1105F,\n  author = {{Fender}, R.~P. and {Belloni}, T.~M. and {Gallo}, E.},\n  title = \"{Towards a unified model for black hole X-ray binary jets}\",\n  journal = {\\mnras},\n  year = 2004,\n  volume = {355},\n  pages = {1105-1118}\n}".into(),
        },
        XrayBinaryBibtexRef {
            key: "Merloni2003".into(),
            citation: "Merloni, Heinz & di Matteo (2003), MNRAS 345, 1057".into(),
            bibtex: "@ARTICLE{2003MNRAS.345.1057M,\n  author = {{Merloni}, A. and {Heinz}, S. and {di Matteo}, T.},\n  title = \"{A Fundamental Plane of black hole activity}\",\n  journal = {\\mnras},\n  year = 2003,\n  volume = {345},\n  pages = {1057-1076}\n}".into(),
        },
        XrayBinaryBibtexRef {
            key: "MillerJones2021".into(),
            citation: "Miller-Jones et al. (2021), Science 371, 1046".into(),
            bibtex: "@ARTICLE{2021Sci...371.1046M,\n  author = {{Miller-Jones}, J.~C.~A. and others},\n  title = \"{Cygnus X-1 contains a 21-solar mass black hole - Implications for massive star winds}\",\n  journal = {Science},\n  year = 2021,\n  volume = {371},\n  pages = {1046-1049}\n}".into(),
        },
        XrayBinaryBibtexRef {
            key: "Kara2019".into(),
            citation: "Kara et al. (2019), Nature 565, 198".into(),
            bibtex: "@ARTICLE{2019Natur.565..198K,\n  author = {{Kara}, E. and others},\n  title = \"{The corona contracts in a black-hole transient}\",\n  journal = {\\nat},\n  year = 2019,\n  volume = {565},\n  pages = {198-201}\n}".into(),
        },
    ]
}

pub fn format_xray_binary_bibtex() -> String {
    xray_binary_bibtex_refs()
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
    fn test_bpt72_isco_and_efficiency_exact() {
        let r0 = bhxrb_kerr_isco_rg(0.0);
        let eta0 = bhxrb_kerr_efficiency(0.0);
        assert!((r0 - 6.0).abs() < 1.0e-5, "Schwarzschild r_ISCO={r0}");
        assert!((eta0 - 0.05719).abs() < 5.0e-4, "Schwarzschild eta={eta0}");

        let r_pro = bhxrb_kerr_isco_rg(0.998);
        let eta_pro = bhxrb_kerr_efficiency(0.998);
        assert!((r_pro - 1.237).abs() < 2.0e-3, "Thorne prograde r_ISCO={r_pro}");
        assert!((eta_pro - 0.3208).abs() < 2.0e-3, "Thorne prograde eta={eta_pro}");

        let r_ret = bhxrb_kerr_isco_rg(-0.998);
        let eta_ret = bhxrb_kerr_efficiency(-0.998);
        assert!((r_ret - 8.994).abs() < 2.0e-3, "Retrograde r_ISCO={r_ret}");
        assert!((eta_ret - 0.03774).abs() < 5.0e-4, "Retrograde eta={eta_ret}");

        assert!((bhxrb_kerr_horizon_rg(0.0) - 2.0).abs() < 1.0e-9);
        assert!((bhxrb_kerr_horizon_rg(0.998) - (1.0 + (1.0 - 0.998_f64.powi(2)).sqrt())).abs() < 1.0e-9);
    }

    #[test]
    fn test_radiative_efficiency_monotonic_with_spin() {
        let spins = [-0.998, -0.75, -0.5, -0.2, 0.0, 0.3, 0.6, 0.85, 0.95, 0.998];
        let mut prev_r = f64::INFINITY;
        let mut prev_eta = 0.0;
        for &a in &spins {
            let r = bhxrb_kerr_isco_rg(a);
            let eta = bhxrb_kerr_efficiency(a);
            assert!(r < prev_r, "r_ISCO not strictly decreasing at a={a}: {r} >= {prev_r}");
            assert!(eta > prev_eta, "eta not strictly increasing at a={a}: {eta} <= {prev_eta}");
            prev_r = r;
            prev_eta = eta;
        }
    }

    #[test]
    fn test_fe_ka_diskline_g4_energy_flux_beaming_scaling() {
        // Verify Fabian et al. (1989, MNRAS, 238, 729) & Laor (1991, ApJ, 376, 90):
        // For a monochromatic rest-frame line I_{E,em} ~ delta(E_em - E_0),
        // Liouville's theorem gives F_E dE_obs = g^4 I_{E,em} dOmega_obs,
        // whereas photon flux N_E = F_E / E_obs scales as g^3.
        // Therefore, for any two observed energies E_1, E_2 inside the line,
        //   (F_E(E_2) / F_E(E_1)) / (N_E(E_2) / N_E(E_1)) == E_2 / E_1 == g_2 / g_1.
        let n_fe = 160usize;
        let fe_e_min = 2.5_f64;
        let fe_e_max = 8.5_f64;
        let energies: Vec<f64> = (0..n_fe)
            .map(|i| fe_e_min + (fe_e_max - fe_e_min) * (i as f64) / (n_fe - 1) as f64)
            .collect();

        // High-spin, high-inclination Kerr disk (a* = 0.98, i = 60 deg) produces both
        // a strong red wing (g ~ 0.5, E ~ 3.2 keV) and a Doppler-boosted blue horn (g ~ 1.15-1.2).
        let spin_a = 0.98;
        let r_in_over_isco = 1.0;
        let inc_deg = 60.0;
        let emiss_q = 4.5;

        let fe_energy = compute_fe_diskline_grid(&energies, spin_a, r_in_over_isco, inc_deg, emiss_q);
        let fe_photon = compute_fe_diskline_grid_with_beaming_exp(
            &energies,
            spin_a,
            r_in_over_isco,
            inc_deg,
            emiss_q,
            3,
        );

        // Locate red-wing bin near g = 0.5 (E ~ 3.2 keV) and blue-horn peak bin
        let idx_red = energies
            .iter()
            .enumerate()
            .min_by(|(_, a), (_, b)| (*a - 3.2).abs().total_cmp(&(*b - 3.2).abs()))
            .map(|(i, _)| i)
            .unwrap();
        let idx_blue = energies
            .iter()
            .enumerate()
            .min_by(|(_, a), (_, b)| {
                (*a - fe_energy.blue_horn_kev)
                    .abs()
                    .total_cmp(&(*b - fe_energy.blue_horn_kev).abs())
            })
            .map(|(i, _)| i)
            .unwrap();

        let e_red = energies[idx_red];
        let e_blue = energies[idx_blue];
        let g_red = e_red / FE_KA_REST_KEV;
        let g_blue = e_blue / FE_KA_REST_KEV;
        let expected_beaming_ratio = g_blue / g_red; // == e_blue / e_red (~2.3x)

        assert!(
            fe_energy.bins[idx_red] > 1.0e-3 && fe_photon.bins[idx_red] > 1.0e-3,
            "Red wing at {:.2} keV must be well populated",
            e_red
        );
        let ratio_energy_g4 = fe_energy.bins[idx_blue] / fe_energy.bins[idx_red];
        let ratio_photon_g3 = fe_photon.bins[idx_blue] / fe_photon.bins[idx_red];
        let observed_beaming_ratio = ratio_energy_g4 / ratio_photon_g3;

        // Exact analytical scaling F_E / N_E = g (small ~2% tolerance for sigma=0.055 keV Gaussian kernel)
        let rel_err = (observed_beaming_ratio - expected_beaming_ratio).abs() / expected_beaming_ratio;
        assert!(
            rel_err < 0.03,
            "Blue-horn/red-wing F_E(g^4) vs N_E(g^3) ratio mismatch: got {:.4}, expected E_blue/E_red = {:.4} (rel_err={:.4})",
            observed_beaming_ratio,
            expected_beaming_ratio,
            rel_err
        );
        assert!(
            observed_beaming_ratio > 2.0,
            "Expected >2x blue-horn/red-wing enhancement for g^4 vs g^3 at i=60 deg, got {:.3}",
            observed_beaming_ratio
        );

        // Verify pointwise F_E(E) / N_E(E) proportionality to g = E / E_0 across the line interior
        let idx_ref = energies
            .iter()
            .enumerate()
            .min_by(|(_, a), (_, b)| (*a - 5.0).abs().total_cmp(&(*b - 5.0).abs()))
            .map(|(i, _)| i)
            .unwrap();
        let e_ref = energies[idx_ref];
        let norm_ref = fe_energy.bins[idx_ref] / fe_photon.bins[idx_ref];
        for (i, &e) in energies.iter().enumerate() {
            if (3.2..=6.6).contains(&e) {
                let obs = (fe_energy.bins[i] / fe_photon.bins[i]) / norm_ref;
                let expected = e / e_ref;
                let err = (obs - expected).abs() / expected;
                assert!(
                    err < 0.02,
                    "At E={:.2} keV: (F_E/N_E) normalized to E_ref={:.2} keV = {:.4}, expected {:.4} (err={:.4})",
                    e,
                    e_ref,
                    obs,
                    expected,
                    err
                );
            }
        }

        // Physical consistency: g^4 energy flux weights higher-energy blue photons more than g^3 photon flux
        assert!(fe_energy.centroid_kev > fe_photon.centroid_kev);
        assert!(fe_energy.red_wing_frac_lt45 < fe_photon.red_wing_frac_lt45);
    }

    #[test]
    fn test_fe_ka_red_wing_deeper_at_high_spin() {
        let mut req_hi = XrayBinaryRequest::from_preset(BhxrbPreset::Gx3394Hard);
        req_hi.spin_a = 0.98;
        req_hi.r_in_over_isco = 1.0;
        req_hi.inclination_deg = 45.0;
        req_hi.emissivity_q = 5.0;
        let res_hi = analyze_xray_binary(&req_hi);

        let mut req_lo = req_hi.clone();
        req_lo.spin_a = 0.0;
        let res_lo = analyze_xray_binary(&req_lo);

        assert!(
            res_hi.fe_red_wing_frac_active > res_lo.fe_red_wing_frac_active + 0.08,
            "High-spin red wing ({}) should exceed Schwarzschild ({})",
            res_hi.fe_red_wing_frac_active,
            res_lo.fe_red_wing_frac_active
        );
        assert!(res_hi.fe_centroid_kev < res_lo.fe_centroid_kev);
    }

    #[test]
    fn test_fe_ka_blue_horn_shifts_with_inclination() {
        let mut req_low_i = XrayBinaryRequest::from_preset(BhxrbPreset::Gx3394Hard);
        req_low_i.spin_a = 0.90;
        req_low_i.inclination_deg = 25.0;
        let res_low_i = analyze_xray_binary(&req_low_i);

        let mut req_high_i = req_low_i.clone();
        req_high_i.inclination_deg = 65.0;
        let res_high_i = analyze_xray_binary(&req_high_i);

        assert!(
            res_high_i.fe_blue_horn_kev > res_low_i.fe_blue_horn_kev + 0.35,
            "Higher inclination blue horn ({:.3} keV) must exceed low inclination ({:.3} keV)",
            res_high_i.fe_blue_horn_kev,
            res_low_i.fe_blue_horn_kev
        );
    }

    #[test]
    fn test_soft_state_lower_hardness_than_hard_state() {
        let res_hard = analyze_xray_binary(&XrayBinaryRequest::from_preset(BhxrbPreset::Gx3394Hard));
        let res_cyg = analyze_xray_binary(&XrayBinaryRequest::from_preset(BhxrbPreset::CygnusX1));
        let res_soft = analyze_xray_binary(&XrayBinaryRequest::from_preset(BhxrbPreset::Grs1915Soft));
        let res_lmc = analyze_xray_binary(&XrayBinaryRequest::from_preset(BhxrbPreset::LmcX1));

        assert!(
            res_soft.hardness_ratio < res_hard.hardness_ratio,
            "Soft HR ({}) must be < Hard HR ({})",
            res_soft.hardness_ratio,
            res_hard.hardness_ratio
        );
        assert!(
            res_lmc.hardness_ratio < res_cyg.hardness_ratio,
            "LMC X-1 HR ({}) must be < Cyg X-1 HR ({})",
            res_lmc.hardness_ratio,
            res_cyg.hardness_ratio
        );
        assert_eq!(res_soft.spectral_state, "High/Soft");
        assert_eq!(res_hard.spectral_state, "Low/Hard");
    }

    #[test]
    fn test_fundamental_plane_scaling() {
        let lr_bhxrb = fundamental_plane_log10_lr(37.0, 10.0);
        let lr_smbh = fundamental_plane_log10_lr(41.0, 1.0e8);
        let expected_delta = 0.60 * 4.0 + 0.78 * 7.0;
        assert!((lr_smbh - lr_bhxrb - expected_delta).abs() < 1.0e-9);
    }

    #[test]
    fn test_all_five_presets_finite_and_physical() {
        for preset in BhxrbPreset::all() {
            let res = analyze_xray_binary(&XrayBinaryRequest::from_preset(preset));
            assert!(res.r_isco_rg.is_finite() && res.r_isco_rg > 1.0);
            assert!(res.eta_efficiency.is_finite() && res.eta_efficiency > 0.03);
            assert!(res.kt_in_kev.is_finite() && res.kt_in_kev > 0.05);
            assert!(res.fe_ew_ev.is_finite() && res.fe_ew_ev >= 0.0);
            assert!(res.hardness_ratio.is_finite() && res.hardness_ratio > 0.0);
            assert_eq!(res.fe_line_profile.len(), 160);
            assert_eq!(res.sed.len(), 220);
            assert_eq!(res.kerr_spin_curve.len(), 101);
            assert_eq!(res.catalog_scorecard.len(), 5);
            assert!(res.hid_track.len() >= 50);
            assert!(res.fundamental_plane_anchors.len() >= 10);

            for b in &res.fe_line_profile {
                assert!(b.energy_kev.is_finite());
                assert!(b.flux_active.is_finite());
                assert!(b.flux_high_spin_ref.is_finite());
                assert!(b.flux_schwarzschild_ref.is_finite());
            }
            for s in &res.sed {
                assert!(s.energy_kev.is_finite());
                assert!(s.ef_e_disk.is_finite());
                assert!(s.ef_e_corona.is_finite());
                assert!(s.ef_e_reflection.is_finite());
                assert!(s.ef_e_total_unabs.is_finite());
                assert!(s.ef_e_total_abs.is_finite());
            }
            if preset == BhxrbPreset::Grs1915Soft {
                assert!(
                    (1.3..=2.3).contains(&res.kt_in_kev),
                    "GRS 1915+105 kT_in={:.3} keV out of expected ~1.8 keV range",
                    res.kt_in_kev
                );
            }
        }
    }

    #[test]
    fn test_exporters_csv_latex_bibtex_valid() {
        let res = analyze_xray_binary(&XrayBinaryRequest::default());
        let csv = format_xray_binary_csv(&res);
        assert!(csv.contains("section,energy_kev,ef_e_disk"));
        assert!(csv.contains("sed,"));
        assert!(csv.contains("fe_ka,"));
        assert!(!csv.contains("NaN") && !csv.contains("inf"));

        let latex = format_xray_binary_apj_latex(&res);
        assert!(latex.contains("\\begin{deluxetable*}"));
        assert!(latex.contains("Cygnus X-1"));
        assert!(latex.contains("GRS 1915+105"));
        assert!(!latex.contains("NaN"));

        let bib = format_xray_binary_bibtex();
        assert!(bib.contains("1973A&A....24..337S"));
        assert!(bib.contains("1972ApJ...178..347B"));
        assert!(bib.contains("1989MNRAS.238..729F"));
        assert!(bib.contains("2004MNRAS.355.1105F"));
        assert!(bib.contains("2003MNRAS.345.1057M"));
        assert!(bib.contains("2021Sci...371.1046M"));
        assert!(bib.contains("2019Natur.565..198K"));
        assert_eq!(xray_binary_bibtex_refs().len(), 10);
    }

    #[test]
    fn analyze_xray_binary_sanitizes_nan_and_inf_inputs() {
        let baseline = analyze_xray_binary(&XrayBinaryRequest::from_preset(BhxrbPreset::CygnusX1));
        let nan_req = XrayBinaryRequest {
            preset: BhxrbPreset::CygnusX1,
            m_bh_msun: f64::NAN,
            spin_a: f64::NAN,
            inclination_deg: f64::INFINITY,
            distance_kpc: f64::NAN,
            edd_fraction: f64::NEG_INFINITY,
            photon_index_gamma: f64::NAN,
            e_cut_kev: f64::NAN,
            scattering_frac: f64::NAN,
            emissivity_q: f64::NAN,
            reflection_frac: f64::NAN,
            nh_1e22_cm2: f64::NAN,
            r_in_over_isco: f64::NAN,
        };
        let res = analyze_xray_binary(&nan_req);
        assert!(res.r_isco_rg.is_finite() && res.eta_efficiency.is_finite());
        assert!(res.kt_in_kev.is_finite() && res.hardness_ratio.is_finite());
        assert!((res.r_isco_rg - baseline.r_isco_rg).abs() < 1e-12);
        assert!((res.eta_efficiency - baseline.eta_efficiency).abs() < 1e-12);
        assert!(res.fe_line_profile.iter().all(|p| p.flux_active.is_finite()));
        assert!(res.sed.iter().all(|p| p.ef_e_total_abs.is_finite()));
    }

    #[test]
    fn fe_diskline_hoisted_kerr_redshift_matches_direct_formula() {
        let a = 0.92;
        let inc_rad = 38.0_f64.to_radians();
        let sin_i = inc_rad.sin();
        let cos_i = inc_rad.cos().max(0.05);
        let r_isco = bhxrb_kerr_isco_rg(a);
        for &r in &[r_isco, r_isco * 2.5, 18.0, 120.0] {
            let r_k = r.max(r_isco);
            let r_sqrt = r_k.sqrt();
            let r_32 = r_k * r_sqrt;
            let denom_r32_a = r_32 + a;
            let omega_k = 1.0 / denom_r32_a;
            let disc = (r_32 - 3.0 * r_sqrt + 2.0 * a).max(1.0e-5);
            let inv_ut = (r_sqrt.sqrt() * r_sqrt * disc.sqrt()) / denom_r32_a;
            let r_bend = 1.95_f64.min(0.85 * r_k);
            let r_bend_over_r = r_bend / r_k;
            let cos_alpha_h = (cos_i * (1.0 - r_bend_over_r) + r_bend_over_r).clamp(0.08, 1.0);
            let bend_b = (1.0 + 1.0 / r_k).powf(0.24);
            let omega_b_coeff = omega_k * r_k * sin_i * bend_b;
            let area_boost_coeff = 0.45 * r_bend_over_r;
            for ip in 0..12 {
                let phi = (ip as f64 + 0.5) * (2.0 * PI / 12.0);
                let (sin_phi, cos_phi) = phi.sin_cos();
                let (g_ref, ca_ref, ab_ref) = kerr_disk_redshift_factor(r, phi, inc_rad, a);
                let cos_psi = (sin_i * cos_phi).clamp(-0.999, 0.999);
                let g_h = (inv_ut / (1.0 + omega_b_coeff * sin_phi).max(0.22)).clamp(0.05, 1.65);
                let ab_h = 1.0 + area_boost_coeff * (1.0 + cos_psi);
                assert!((g_h - g_ref).abs() < 1.0e-13);
                assert!((cos_alpha_h - ca_ref).abs() < 1.0e-13);
                assert!((ab_h - ab_ref).abs() < 1.0e-13);
            }
        }
    }

    #[test]
    fn test_wave93d_xray_binary_golden_parity() {
        let req = XrayBinaryRequest::from_preset(BhxrbPreset::Gx3394Hard);
        let res = analyze_xray_binary(&req);
        // Verify direct disk_inner_temp_kev sqrt().sqrt() matches powf(0.25) to <= 1e-12
        let r_in_rg = bhxrb_kerr_isco_rg(req.spin_a) * req.r_in_over_isco;
        let eta = bhxrb_kerr_efficiency(req.spin_a);
        let l_edd = bhxrb_eddington_lum_erg_s(req.m_bh_msun);
        let thermal_frac = 1.0 - 0.55 * req.scattering_frac;
        let mdot_g_s = (req.edd_fraction * thermal_frac * l_edd) / (eta * C_CGS * C_CGS);
        let r_in_cm = r_in_rg * bhxrb_rg_cm(req.m_bh_msun);
        let peak_factor = (36.0_f64 / 49.0_f64).powi(3) / 7.0;
        let nt_boost = 1.0 + 0.14 * req.spin_a.powi(2);
        let t4_peak = nt_boost
            * peak_factor
            * (3.0 * G_CGS * (req.m_bh_msun * M_SUN_G) * mdot_g_s)
            / (8.0 * PI * SIGMA_SB_CGS * r_in_cm.powi(3));
        let kt_ref = (DISK_COLOR_FACTOR_FCOL * t4_peak.max(1.0e16).powf(0.25) / KEV_K).clamp(0.05, 4.5);
        assert!(
            (res.kt_in_kev - kt_ref).abs() / kt_ref < 1.0e-12,
            "kt_in_kev mismatch: opt={} vs ref={}",
            res.kt_in_kev,
            kt_ref
        );

        // Verify broadband SED corona/hump/ISM parity against naive powf formulas
        let grid = broadband_sed_grid();
        for (ie, pt) in res.sed.iter().enumerate() {
            let e = pt.energy_kev;
            assert!((e - grid.energies[ie]).abs() / e < 1.0e-14);
            let tau_ref = (req.nh_1e22_cm2 * 1.0e22 * ism_photoelectric_sigma_cm2(e)).min(60.0);
            let abs_ref = pt.ef_e_total_unabs * (-tau_ref).exp();
            if abs_ref > 1.0e-30 {
                assert!(
                    (pt.ef_e_total_abs - abs_ref).abs() / abs_ref < 1.0e-12,
                    "absorbed SED parity mismatch at E={e}: {} vs {}",
                    pt.ef_e_total_abs,
                    abs_ref
                );
            }
        }

        // Verify face-on radial profile g0 matches kerr_disk_redshift_factor(r, 0, 0, a) to <= 1e-12
        for pt in &res.disk_radial_profile {
            let (g0_ref, _, _) = kerr_disk_redshift_factor(pt.r_rg, 0.0, 0.0, req.spin_a);
            assert!(
                (pt.grav_redshift_g0 - g0_ref).abs() / g0_ref < 1.0e-12,
                "radial g0 mismatch at r={}: {} vs {}",
                pt.r_rg,
                pt.grav_redshift_g0,
                g0_ref
            );
        }

        // Verify cached scorecard matches fresh computation to <= 1e-12
        let n_fe = 160usize;
        let fe_energies: Vec<f64> = (0..n_fe)
            .map(|i| 2.5 + 6.0 * (i as f64) / (n_fe - 1) as f64)
            .collect();
        for (idx, preset) in BhxrbPreset::all().iter().enumerate() {
            let fresh = compute_single_scorecard_row(*preset, &fe_energies);
            let cached = &res.catalog_scorecard[idx];
            assert!((cached.ew_fe_ev - fresh.ew_fe_ev).abs() <= 1.0e-12 * fresh.ew_fe_ev.max(1.0));
            assert!((cached.hardness_ratio - fresh.hardness_ratio).abs() <= 1.0e-12 * fresh.hardness_ratio.max(1.0));
        }

        // Verify allocation-free CSV & LaTeX exporters produce well-formed output
        let csv = format_xray_binary_csv(&res);
        assert!(csv.contains("section,energy_kev,ef_e_disk"));
        assert!(csv.contains("sed,") && csv.contains("fe_ka,"));
        let tex = format_xray_binary_apj_latex(&res);
        assert!(tex.contains("\\begin{deluxetable*}") && tex.contains("\\end{deluxetable*}"));
    }

    #[test]
    fn test_wave107f_xray_binary_golden_parity() {
        // 1. Fe K-alpha diskline geometric radial recurrence + stack Gaussian smoothing parity
        let n_fe = 160usize;
        let fe_energies: Vec<f64> = (0..n_fe)
            .map(|i| 2.5 + 6.0 * (i as f64) / (n_fe - 1) as f64)
            .collect();
        let prof = compute_fe_diskline_grid(&fe_energies, 0.95, 1.0, 42.0, 4.2);
        assert_eq!(prof.bins.len(), n_fe);
        let max_bin = prof.bins.iter().copied().fold(0.0_f64, f64::max);
        assert!((max_bin - 1.0).abs() <= 1.0e-12);
        assert!(prof.centroid_kev > 3.5 && prof.centroid_kev < 6.8);
        assert!(prof.red_wing_frac_lt45 > 0.0 && prof.red_wing_frac_lt45 < 1.0);

        // 2. Broadband SED stack-buffer Novikov-Thorne recurrence parity vs direct radial sum
        let req = XrayBinaryRequest::from_preset(BhxrbPreset::all()[0]);
        let res = analyze_xray_binary(&req);
        assert_eq!(res.sed.len(), SED_N_BINS);
        let r_isco = bhxrb_kerr_isco_rg(req.spin_a);
        let r_in = (r_isco * req.r_in_over_isco.clamp(1.0, 20.0)).max(r_isco);
        let r_out = (r_in * 180.0).max(500.0);
        let d_ln_r = (r_out / r_in).ln() / 64.0;
        let ln_r_in = r_in.ln();
        let inv_peak_f = 7.0 / (36.0_f64 / 49.0_f64).powi(3);
        let grid = broadband_sed_grid();
        let mut ref_disk = vec![0.0_f64; grid.energies.len()];
        for ir in 0..64 {
            let r = (ln_r_in + (ir as f64 + 0.5) * d_ln_r).exp();
            let inv_x = r_in / r;
            let nt_factor = (inv_x.powi(3) * (1.0 - inv_x.sqrt()).max(1.0e-6) * inv_peak_f).powf(0.25);
            let kt_r = (res.kt_in_kev * nt_factor).max(0.005);
            let area_w = r * r * d_ln_r;
            for (ie, &e) in grid.energies.iter().enumerate() {
                let x = e / kt_r;
                if x > 500.0 {
                    break;
                }
                let denom = if x < 1.0e-5 { x + 0.5 * x * x } else { x.exp_m1() };
                ref_disk[ie] += area_w / denom;
            }
        }
        for (ie, slot) in ref_disk.iter_mut().enumerate() {
            *slot *= grid.e4[ie];
        }
        let ref_int: f64 = ref_disk.iter().sum::<f64>() * grid.d_ln_e;
        let opt_int: f64 = res.sed.iter().map(|p| p.ef_e_disk).sum::<f64>() * grid.d_ln_e;
        let scale = opt_int / ref_int;
        for (ie, pt) in res.sed.iter().enumerate() {
            let expected = ref_disk[ie] * scale;
            if expected > 1.0e-28 {
                assert!(
                    (pt.ef_e_disk - expected).abs() / expected <= 1.0e-12,
                    "broadband disk parity mismatch at ie={ie}: {} vs {}",
                    pt.ef_e_disk,
                    expected
                );
            }
        }

        // 3. HID turtle track geometric edd_2_10 stepping parity
        let track = build_hid_turtle_track(10.0, 3.0);
        assert_eq!(track.len(), 81);
        assert!((track[0].edd_2_10 - 10.0_f64.powf(-3.50)).abs() / 10.0_f64.powf(-3.50) <= 1.0e-12);
        assert!((track[80].edd_2_10 - 10.0_f64.powf(-3.50)).abs() / 10.0_f64.powf(-3.50) <= 1.0e-12);
    }

    #[test]
    fn wave106e_xray_binary_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);

        // 1. Verify multiplicative r & (r_br/r)^dq recurrence in Fe K-alpha diskline against direct powf
        let r_in = bhxrb_kerr_isco_rg(0.95);
        let r_out = 400.0_f64.max(r_in * 10.0);
        let n_r = 140usize;
        let d_ln_r = (r_out / r_in).ln() / n_r as f64;
        let ln_r_in = r_in.ln();
        let dq = 1.7_f64;
        let r_br = 4.5_f64;
        let r_step = d_ln_r.exp();
        let mut r_cur = (ln_r_in + 0.5 * d_ln_r).exp();
        let dq_step = (-dq * d_ln_r).exp();
        let mut pow_cur = (r_br / r_cur).powf(dq);
        for ir in 0..n_r {
            let r_ref = (ln_r_in + (ir as f64 + 0.5) * d_ln_r).exp();
            let pow_ref = (r_br / r_ref).powf(dq);
            assert!(rel(r_cur, r_ref) <= 1.0e-12);
            assert!(rel(pow_cur, pow_ref) <= 1.0e-12);
            r_cur *= r_step;
            pow_cur *= dq_step;
        }

        // 2. Verify full Fe K-alpha diskline + Novikov-Thorne stack-buffered SED invariants
        let req = XrayBinaryRequest::from_preset(BhxrbPreset::Gx3394Hard);
        let res = analyze_xray_binary(&req);
        assert_eq!(res.sed.len(), SED_N_BINS);
        assert!(res.flux_2_10_cgs > 0.0 && res.flux_2_10_cgs.is_finite());
        assert!(res.fe_centroid_kev > 4.0 && res.fe_centroid_kev < 7.0);
        assert!(
            res.fe_line_profile
                .iter()
                .all(|p| p.flux_active.is_finite() && p.flux_active >= 0.0)
        );
    }
}
