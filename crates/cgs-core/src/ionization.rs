//! 16-ion atomic transition database and fast analytic CIE + PIE ionization equilibrium.
//!
//! Covers neutral, low, intermediate, high, and X-ray ions across ISM, CGM, ICM, and IGM:
//! `HI, OI, MgII, FeII, SiII, CII, SiIII, CIII, SiIV, CIV, NV, OVI, NeVIII, OVII, OVIII, FeXVII`.

use serde::{Deserialize, Serialize};

/// Canonical 16 astrophysical ions tracked by Cosmic Gas Studio.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum IonId {
    HI = 0,
    OI = 1,
    MgII = 2,
    FeII = 3,
    SiII = 4,
    CII = 5,
    SiIII = 6,
    CIII = 7,
    SiIV = 8,
    CIV = 9,
    NV = 10,
    OVI = 11,
    NeVIII = 12,
    OVII = 13,
    OVIII = 14,
    FeXVII = 15,
}

pub const NUM_IONS: usize = 16;

/// Ordered list of all 16 ions.
pub const ALL_IONS: [IonId; NUM_IONS] = [
    IonId::HI,
    IonId::OI,
    IonId::MgII,
    IonId::FeII,
    IonId::SiII,
    IonId::CII,
    IonId::SiIII,
    IonId::CIII,
    IonId::SiIV,
    IonId::CIV,
    IonId::NV,
    IonId::OVI,
    IonId::NeVIII,
    IonId::OVII,
    IonId::OVIII,
    IonId::FeXVII,
];

/// Atomic and ionization parameters for a single resonance transition.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct IonSpec {
    pub id: IonId,
    pub name: &'static str,
    pub label: &'static str,
    /// Rest wavelength in Angstroms.
    pub lambda_a: f64,
    /// Oscillator strength (dimensionless).
    pub f_osc: f64,
    /// Natural radiative damping constant Gamma [s^-1].
    pub gamma_s: f64,
    /// Atomic mass [amu].
    pub mass_amu: f64,
    /// Solar elemental abundance by number (X/H)_sun (Asplund et al. 2009).
    pub solar_abundance: f64,
    /// Whether this ion scales linearly with metallicity Z/Zsun (false for HI).
    pub scales_with_z: bool,
    /// Peak CIE log10(T / K).
    pub log_t_cie: f64,
    /// CIE Gaussian width in log10(T).
    pub sigma_log_t: f64,
    /// Peak CIE ionization fraction.
    pub f_cie_peak: f64,
    /// Peak PIE log10(U) ionization parameter (if photoionized).
    pub log_u_pie: f64,
    /// PIE Gaussian width in log10(U).
    pub sigma_log_u: f64,
    /// Peak PIE ionization fraction at T ~ 10^4 K.
    pub f_pie_peak: f64,
    /// Upper log10(T) cutoff for photoionization regime.
    pub log_t_pie_max: f64,
    /// Excitation energy E_exc / k_B [K] for emission surface-brightness kernel.
    pub t_exc_k: f64,
}

/// Complete atomic and CIE/PIE table for all 16 ions (Morton 2003; Verner et al. 1996;
/// Asplund et al. 2009; Gnat & Sternberg 2007; Oppenheimer & Schaye 2013).
pub const ION_SPECS: [IonSpec; NUM_IONS] = [
    IonSpec {
        id: IonId::HI,
        name: "HI",
        label: "HI 1216",
        lambda_a: 1215.6701,
        f_osc: 0.4164,
        gamma_s: 6.265e8,
        mass_amu: 1.00794,
        solar_abundance: 1.0,
        scales_with_z: false,
        log_t_cie: 3.80,
        sigma_log_t: 0.35,
        f_cie_peak: 0.99,
        log_u_pie: -4.5,
        sigma_log_u: 1.2,
        f_pie_peak: 0.95,
        log_t_pie_max: 4.6,
        t_exc_k: 1.18e5,
    },
    IonSpec {
        id: IonId::OI,
        name: "OI",
        label: "OI 1302",
        lambda_a: 1302.1685,
        f_osc: 0.0480,
        gamma_s: 3.41e8,
        mass_amu: 15.9994,
        solar_abundance: 4.90e-4,
        scales_with_z: true,
        log_t_cie: 3.70,
        sigma_log_t: 0.32,
        f_cie_peak: 0.95,
        log_u_pie: -4.8,
        sigma_log_u: 0.85,
        f_pie_peak: 0.90,
        log_t_pie_max: 4.3,
        t_exc_k: 1.10e5,
    },
    IonSpec {
        id: IonId::MgII,
        name: "MgII",
        label: "MgII 2796",
        lambda_a: 2796.3543,
        f_osc: 0.6155,
        gamma_s: 2.625e8,
        mass_amu: 24.305,
        solar_abundance: 3.98e-5,
        scales_with_z: true,
        log_t_cie: 4.15,
        sigma_log_t: 0.22,
        f_cie_peak: 0.85,
        log_u_pie: -3.2,
        sigma_log_u: 0.75,
        f_pie_peak: 0.80,
        log_t_pie_max: 4.5,
        t_exc_k: 5.14e4,
    },
    IonSpec {
        id: IonId::FeII,
        name: "FeII",
        label: "FeII 2600",
        lambda_a: 2600.1729,
        f_osc: 0.2394,
        gamma_s: 2.35e8,
        mass_amu: 55.845,
        solar_abundance: 3.16e-5,
        scales_with_z: true,
        log_t_cie: 4.12,
        sigma_log_t: 0.22,
        f_cie_peak: 0.85,
        log_u_pie: -3.4,
        sigma_log_u: 0.70,
        f_pie_peak: 0.78,
        log_t_pie_max: 4.45,
        t_exc_k: 5.53e4,
    },
    IonSpec {
        id: IonId::SiII,
        name: "SiII",
        label: "SiII 1260",
        lambda_a: 1260.4221,
        f_osc: 1.180,
        gamma_s: 2.57e9,
        mass_amu: 28.0855,
        solar_abundance: 3.24e-5,
        scales_with_z: true,
        log_t_cie: 4.18,
        sigma_log_t: 0.22,
        f_cie_peak: 0.85,
        log_u_pie: -3.1,
        sigma_log_u: 0.75,
        f_pie_peak: 0.82,
        log_t_pie_max: 4.55,
        t_exc_k: 1.14e5,
    },
    IonSpec {
        id: IonId::CII,
        name: "CII",
        label: "CII 1335",
        lambda_a: 1334.5323,
        f_osc: 0.1278,
        gamma_s: 2.88e8,
        mass_amu: 12.0107,
        solar_abundance: 2.69e-4,
        scales_with_z: true,
        log_t_cie: 4.35,
        sigma_log_t: 0.24,
        f_cie_peak: 0.88,
        log_u_pie: -2.9,
        sigma_log_u: 0.80,
        f_pie_peak: 0.84,
        log_t_pie_max: 4.65,
        t_exc_k: 1.08e5,
    },
    IonSpec {
        id: IonId::SiIII,
        name: "SiIII",
        label: "SiIII 1207",
        lambda_a: 1206.5000,
        f_osc: 1.630,
        gamma_s: 2.55e9,
        mass_amu: 28.0855,
        solar_abundance: 3.24e-5,
        scales_with_z: true,
        log_t_cie: 4.55,
        sigma_log_t: 0.23,
        f_cie_peak: 0.82,
        log_u_pie: -2.2,
        sigma_log_u: 0.65,
        f_pie_peak: 0.75,
        log_t_pie_max: 4.80,
        t_exc_k: 1.19e5,
    },
    IonSpec {
        id: IonId::CIII,
        name: "CIII",
        label: "CIII 977",
        lambda_a: 977.0200,
        f_osc: 0.7570,
        gamma_s: 1.77e9,
        mass_amu: 12.0107,
        solar_abundance: 2.69e-4,
        scales_with_z: true,
        log_t_cie: 4.82,
        sigma_log_t: 0.24,
        f_cie_peak: 0.85,
        log_u_pie: -1.9,
        sigma_log_u: 0.65,
        f_pie_peak: 0.78,
        log_t_pie_max: 4.95,
        t_exc_k: 1.47e5,
    },
    IonSpec {
        id: IonId::SiIV,
        name: "SiIV",
        label: "SiIV 1394",
        lambda_a: 1393.7550,
        f_osc: 0.5130,
        gamma_s: 8.80e8,
        mass_amu: 28.0855,
        solar_abundance: 3.24e-5,
        scales_with_z: true,
        log_t_cie: 4.85,
        sigma_log_t: 0.20,
        f_cie_peak: 0.42,
        log_u_pie: -1.6,
        sigma_log_u: 0.55,
        f_pie_peak: 0.45,
        log_t_pie_max: 5.05,
        t_exc_k: 1.03e5,
    },
    IonSpec {
        id: IonId::CIV,
        name: "CIV",
        label: "CIV 1548",
        lambda_a: 1548.1950,
        f_osc: 0.1899,
        gamma_s: 2.64e8,
        mass_amu: 12.0107,
        solar_abundance: 2.69e-4,
        scales_with_z: true,
        log_t_cie: 5.02,
        sigma_log_t: 0.19,
        f_cie_peak: 0.36,
        log_u_pie: -1.3,
        sigma_log_u: 0.55,
        f_pie_peak: 0.42,
        log_t_pie_max: 5.15,
        t_exc_k: 9.29e4,
    },
    IonSpec {
        id: IonId::NV,
        name: "NV",
        label: "NV 1239",
        lambda_a: 1238.8210,
        f_osc: 0.1560,
        gamma_s: 3.40e8,
        mass_amu: 14.0067,
        solar_abundance: 6.76e-5,
        scales_with_z: true,
        log_t_cie: 5.26,
        sigma_log_t: 0.18,
        f_cie_peak: 0.24,
        log_u_pie: -0.9,
        sigma_log_u: 0.50,
        f_pie_peak: 0.22,
        log_t_pie_max: 5.30,
        t_exc_k: 1.16e5,
    },
    IonSpec {
        id: IonId::OVI,
        name: "OVI",
        label: "OVI 1032",
        lambda_a: 1031.9261,
        f_osc: 0.1325,
        gamma_s: 4.15e8,
        mass_amu: 15.9994,
        solar_abundance: 4.90e-4,
        scales_with_z: true,
        log_t_cie: 5.48,
        sigma_log_t: 0.19,
        f_cie_peak: 0.22,
        log_u_pie: -0.5,
        sigma_log_u: 0.50,
        f_pie_peak: 0.20,
        log_t_pie_max: 5.45,
        t_exc_k: 1.39e5,
    },
    IonSpec {
        id: IonId::NeVIII,
        name: "NeVIII",
        label: "NeVIII 770",
        lambda_a: 770.4090,
        f_osc: 0.1030,
        gamma_s: 5.79e8,
        mass_amu: 20.1797,
        solar_abundance: 8.51e-5,
        scales_with_z: true,
        log_t_cie: 5.82,
        sigma_log_t: 0.20,
        f_cie_peak: 0.24,
        log_u_pie: 0.1,
        sigma_log_u: 0.45,
        f_pie_peak: 0.12,
        log_t_pie_max: 5.65,
        t_exc_k: 1.87e5,
    },
    IonSpec {
        id: IonId::OVII,
        name: "OVII",
        label: "OVII 21.6",
        lambda_a: 21.6019,
        f_osc: 0.6960,
        gamma_s: 3.31e12,
        mass_amu: 15.9994,
        solar_abundance: 4.90e-4,
        scales_with_z: true,
        log_t_cie: 6.05,
        sigma_log_t: 0.34,
        f_cie_peak: 0.96,
        log_u_pie: 0.8,
        sigma_log_u: 0.55,
        f_pie_peak: 0.35,
        log_t_pie_max: 5.80,
        t_exc_k: 6.66e6,
    },
    IonSpec {
        id: IonId::OVIII,
        name: "OVIII",
        label: "OVIII 18.97",
        lambda_a: 18.9671,
        f_osc: 0.2770,
        gamma_s: 2.57e12,
        mass_amu: 15.9994,
        solar_abundance: 4.90e-4,
        scales_with_z: true,
        log_t_cie: 6.45,
        sigma_log_t: 0.28,
        f_cie_peak: 0.45,
        log_u_pie: 1.5,
        sigma_log_u: 0.50,
        f_pie_peak: 0.15,
        log_t_pie_max: 6.00,
        t_exc_k: 7.58e6,
    },
    IonSpec {
        id: IonId::FeXVII,
        name: "FeXVII",
        label: "FeXVII 15.01",
        lambda_a: 15.0140,
        f_osc: 2.490,
        gamma_s: 2.70e13,
        mass_amu: 55.845,
        solar_abundance: 3.16e-5,
        scales_with_z: true,
        log_t_cie: 6.65,
        sigma_log_t: 0.25,
        f_cie_peak: 0.62,
        log_u_pie: 2.0,
        sigma_log_u: 0.45,
        f_pie_peak: 0.08,
        log_t_pie_max: 6.10,
        t_exc_k: 9.58e6,
    },
];

impl IonId {
    #[inline]
    pub fn spec(self) -> &'static IonSpec {
        &ION_SPECS[self as usize]
    }

    #[inline]
    pub fn index(self) -> usize {
        self as usize
    }

    pub fn from_name(s: &str) -> Option<Self> {
        let key = s.trim().to_ascii_lowercase().replace([' ', '_', '-'], "");
        match key.as_str() {
            "hi" | "lya" | "hi1216" => Some(Self::HI),
            "oi" | "oi1302" => Some(Self::OI),
            "mgii" | "mgii2796" => Some(Self::MgII),
            "feii" | "feii2600" => Some(Self::FeII),
            "siii" | "siii1260" => Some(Self::SiII),
            "cii" | "cii1335" | "cii1334" => Some(Self::CII),
            "siiii" | "siiii1207" | "siiii1206" => Some(Self::SiIII),
            "ciii" | "ciii977" => Some(Self::CIII),
            "siiv" | "siiv1394" => Some(Self::SiIV),
            "civ" | "civ1548" => Some(Self::CIV),
            "nv" | "nv1239" => Some(Self::NV),
            "ovi" | "ovi1032" => Some(Self::OVI),
            "neviii" | "neviii770" => Some(Self::NeVIII),
            "ovii" | "ovii21.6" | "ovii216" => Some(Self::OVII),
            "oviii" | "oviii18.97" | "oviii1897" => Some(Self::OVIII),
            "fexvii" | "fexvii15.01" | "fexvii1501" => Some(Self::FeXVII),
            _ => None,
        }
    }
}

/// Haardt & Madau (2012) ionizing photon flux Phi_UVB(z) [photons cm^-2 s^-1].
#[inline]
fn uvb_flux_hm12(redshift: f64) -> f64 {
    let z = redshift.clamp(0.0, 6.0);
    // Smooth analytic fit to HM12 ionizing photon flux peaking around z ~ 2
    let log_phi = 4.15 + 1.65 * (z / (1.0 + 0.35 * z * z));
    10.0_f64.powf(log_phi)
}

/// Rahmati et al. (2013) self-shielding transmission factor f_ssh(n_H, T, z) in (0, 1].
#[inline]
fn self_shielding_factor(n_h: f64, temp_k: f64, redshift: f64) -> f64 {
    let phi = uvb_flux_hm12(redshift);
    // Characteristic self-shielding density n_ssh ~ 6.7e-3 cm^-3 at z=0
    let n_ssh = 6.73e-3 * (temp_k / 1e4).clamp(0.1, 10.0).powf(0.17) * (phi / 1.4e4).powf(2.0 / 3.0);
    let x = (n_h / n_ssh).max(1e-10);
    let f = 0.98 * (1.0 + x.powf(1.64)).powf(-2.28) + 0.02 * (1.0 + x).powf(-0.84);
    f.clamp(1e-5, 1.0)
}

/// Analytic CIE + PIE ionization fraction f_ion(n_H, T, z) in [0, 1].
#[inline]
pub fn ion_fraction(ion: IonId, n_h_cm3: f64, temp_k: f64, redshift: f64) -> f64 {
    let spec = ion.spec();
    let nh = n_h_cm3.max(1e-12);
    let t = temp_k.max(10.0);
    let log_t = t.log10();

    // Special physically motivated neutral-hydrogen balance (CIE + PIE + self-shielding)
    if ion == IonId::HI {
        let f_ssh = self_shielding_factor(nh, t, redshift);
        let gamma_phot = 2.5e-14 * (uvb_flux_hm12(redshift) / 1.4e4) * f_ssh;
        // Case-A recombination coefficient alpha_A(T) [cm^3 s^-1]
        let alpha_a = 4.18e-13 * (t / 1e4).powf(-0.75);
        // Collisional ionization rate gamma_coll(T) [cm^3 s^-1]
        let gamma_coll = 5.85e-11 * t.sqrt() * (-157_809.1 / t).exp() / (1.0 + (t / 1e5).sqrt());
        let ne_approx = nh;
        let denom = gamma_phot + (gamma_coll + alpha_a) * ne_approx;
        let x_hi = if denom > 0.0 {
            (alpha_a * ne_approx) / denom
        } else {
            0.0
        };
        return x_hi.clamp(0.0, 1.0);
    }

    // 1. Collisional Ionization Equilibrium (CIE)
    let dt = (log_t - spec.log_t_cie) / spec.sigma_log_t;
    let f_cie = spec.f_cie_peak * (-0.5 * dt * dt).exp();

    // 2. Photoionization Equilibrium (PIE) with self-shielding
    let f_pie = if log_t < spec.log_t_pie_max + 0.5 {
        let f_ssh = self_shielding_factor(nh, t, redshift);
        let c_cms = 2.99792458e10;
        let u_param = (uvb_flux_hm12(redshift) * f_ssh) / (nh * c_cms);
        let log_u = u_param.max(1e-12).log10();
        let du = (log_u - spec.log_u_pie) / spec.sigma_log_u;
        let t_suppress = 1.0 / (1.0 + (10.0_f64.powf(log_t - spec.log_t_pie_max)).powi(3));
        spec.f_pie_peak * (-0.5 * du * du).exp() * t_suppress
    } else {
        0.0
    };

    // Combine CIE and PIE smoothly (bounded by [0, 1])
    (f_cie + f_pie * (1.0 - f_cie)).clamp(0.0, 1.0)
}

/// Ion number density n_ion [cm^-3] given (n_H [cm^-3], T [K], Z [Zsun], redshift).
#[inline]
pub fn ion_number_density(
    ion: IonId,
    n_h_cm3: f64,
    temp_k: f64,
    metallicity_zsun: f64,
    redshift: f64,
) -> f64 {
    let spec = ion.spec();
    let f_ion = ion_fraction(ion, n_h_cm3, temp_k, redshift);
    let z_factor = if spec.scales_with_z {
        metallicity_zsun.max(0.0)
    } else {
        1.0
    };
    n_h_cm3.max(0.0) * spec.solar_abundance * z_factor * f_ion
}

/// Compute all 16 ion number densities [cm^-3] in one pass.
#[inline]
pub fn all_16_ion_densities(
    n_h_cm3: f64,
    temp_k: f64,
    metallicity_zsun: f64,
    redshift: f64,
) -> [f64; NUM_IONS] {
    let mut out = [0.0_f64; NUM_IONS];
    for ion in ALL_IONS {
        out[ion.index()] = ion_number_density(ion, n_h_cm3, temp_k, metallicity_zsun, redshift);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_cie_peaks_match_astrophysics() {
        // OVI peaks around 3e5 K, OVII around 1e6 K, FeXVII around 4.5e6 K
        let f_ovi_hot = ion_fraction(IonId::OVI, 1e-4, 3.0e5, 0.0);
        let f_ovi_cold = ion_fraction(IonId::OVI, 1e-1, 1.0e3, 0.0);
        assert!(f_ovi_hot > 0.15, "OVI at 3e5 K should be significant: {f_ovi_hot}");
        assert!(f_ovi_cold < 1e-6, "OVI in cold neutral gas should vanish: {f_ovi_cold}");

        let f_ovii = ion_fraction(IonId::OVII, 1e-4, 1.2e6, 0.0);
        assert!(f_ovii > 0.7, "OVII at 1.2e6 K should dominate: {f_ovii}");

        let f_hi_cold = ion_fraction(IonId::HI, 1.0, 1.0e3, 0.0);
        let f_hi_hot = ion_fraction(IonId::HI, 1e-4, 1.0e6, 0.0);
        assert!(f_hi_cold > 0.9, "Dense cold gas should be neutral: {f_hi_cold}");
        assert!(f_hi_hot < 1e-5, "Hot diffuse gas should be ionized: {f_hi_hot}");
    }
}
