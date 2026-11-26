//! 16-ion atomic transition database and exact CLOUDY c17.03 4D ionization equilibrium table.
//!
//! Embeds the pre-computed CLOUDY c17.03 4D ionization fraction lookup table
//! (FG11 UVB, GASS10 solar abundances, `temet` `hydrogen.uvbPhotoionAtten` self-shielding)
//! across `(redshift z in [0, 0.5, 1, 2, 3], log10 nH in [-7..+4], log10 Z/Zsun in [-3..+1], log10 T in [3..9])`.
//!
//! Covers neutral, low, intermediate, high, and X-ray ions across ISM, CGM, ICM, and IGM:
//! `HI, OI, MgII, FeII, SiII, CII, SiIII, CIII, SiIV, CIV, NV, OVI, NeVIII, OVII, OVIII, FeXVII`.

use serde::{Deserialize, Serialize};

/// Embedded CLOUDY c17.03 uint8 lookup table `(16, 5, 56, 6, 61)` = 1,639,680 bytes.
static CLOUDY_ION_LUT: &[u8] = include_bytes!("../data/cloudy_ions_16.bin");

pub const CLOUDY_ION_PROVENANCE: &str =
    "CLOUDY c17.03 (FG11 UVB, GASS10 solar abundances, temet hydrogen.uvbPhotoionAtten self-shielding)";

pub const Z_RED_LEN: usize = 5;
pub const REDSHIFT_GRID: [f64; Z_RED_LEN] = [0.0, 0.5, 1.0, 2.0, 3.0];

pub const NH_LEN: usize = 56;
pub const NH_MIN: f64 = -7.0;
pub const NH_MAX: f64 = 4.0;

pub const Z_LEN: usize = 6;
pub const Z_MIN: f64 = -3.0;
pub const Z_MAX: f64 = 1.0;

pub const T_LEN: usize = 61;
pub const T_MIN: f64 = 3.0;
pub const T_MAX: f64 = 9.0;

pub const LOGF_MIN: f64 = -12.0;
pub const LOGF_MAX: f64 = 0.0;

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
        let lookup = |k: &str| match k {
            "hi" | "lya" | "lyalpha" | "hi1216" => Some(Self::HI),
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
        };
        if let Some(ion) = lookup(&key) {
            return Some(ion);
        }
        // Fallback: allow flexible ion+wavelength strings such as "OVI 1038", "CIV 1551",
        // "MgII 2796/03", or "O VI 1031.9 A" by stripping a trailing numeric wavelength suffix.
        let alpha_end = key
            .find(|c: char| !c.is_ascii_alphabetic())
            .unwrap_or(key.len());
        if alpha_end > 0 && alpha_end < key.len() {
            let prefix = &key[..alpha_end];
            let suffix = &key[alpha_end..];
            let suffix_is_wavelength = suffix
                .chars()
                .all(|c| c.is_ascii_digit() || matches!(c, '.' | '/' | 'a' | 'å'));
            if suffix_is_wavelength {
                return lookup(prefix);
            }
        }
        None
    }
}

#[inline]
fn decode_u8_logf(q: u8) -> f64 {
    if q == 0 {
        LOGF_MIN
    } else {
        LOGF_MIN + (q as f64 / 255.0) * (LOGF_MAX - LOGF_MIN)
    }
}

#[inline]
fn lut_raw(ion_idx: usize, iz_red: usize, i_nh: usize, i_z: usize, i_t: usize) -> u8 {
    let flat = ((((ion_idx * Z_RED_LEN + iz_red) * NH_LEN + i_nh) * Z_LEN + i_z) * T_LEN) + i_t;
    CLOUDY_ION_LUT[flat]
}

/// Precomputed 4D quadrilinear interpolation coordinates for `(z, log10 nH, log10 Z/Zsun, log10 T)`.
#[derive(Debug, Clone, Copy)]
struct InterpCoords4D {
    iz_r0: usize,
    fz_r: f64,
    i_nh0: usize,
    f_nh: f64,
    i_z0: usize,
    f_z: f64,
    i_t0: usize,
    f_t: f64,
}

impl InterpCoords4D {
    #[inline]
    fn from_physical(n_h_cm3: f64, temp_k: f64, metallicity_zsun: f64, redshift: f64) -> Self {
        let log_nh = n_h_cm3.max(1e-12).log10().clamp(NH_MIN, NH_MAX);
        let log_z = metallicity_zsun.max(1e-6).log10().clamp(Z_MIN, Z_MAX);
        let log_t = temp_k.max(10.0).log10().clamp(T_MIN, T_MAX);
        Self::from_log(log_nh, log_z, log_t, redshift)
    }

    #[inline]
    fn from_log(log_nh: f64, log_z: f64, log_t: f64, redshift: f64) -> Self {
        // Non-uniform redshift grid [0.0, 0.5, 1.0, 2.0, 3.0]
        let z_clamped = redshift.clamp(REDSHIFT_GRID[0], REDSHIFT_GRID[Z_RED_LEN - 1]);
        let mut iz_r0 = 0usize;
        for (k, &zg) in REDSHIFT_GRID.iter().enumerate().take(Z_RED_LEN - 1) {
            if z_clamped >= zg {
                iz_r0 = k;
            }
        }
        let z0 = REDSHIFT_GRID[iz_r0];
        let z1 = REDSHIFT_GRID[iz_r0 + 1];
        let fz_r = ((z_clamped - z0) / (z1 - z0)).clamp(0.0, 1.0);

        let x_nh =
            ((log_nh.clamp(NH_MIN, NH_MAX) - NH_MIN) / (NH_MAX - NH_MIN)) * (NH_LEN - 1) as f64;
        let x_z = ((log_z.clamp(Z_MIN, Z_MAX) - Z_MIN) / (Z_MAX - Z_MIN)) * (Z_LEN - 1) as f64;
        let x_t = ((log_t.clamp(T_MIN, T_MAX) - T_MIN) / (T_MAX - T_MIN)) * (T_LEN - 1) as f64;

        let i_nh0 = (x_nh.floor() as usize).min(NH_LEN - 2);
        let i_z0 = (x_z.floor() as usize).min(Z_LEN - 2);
        let i_t0 = (x_t.floor() as usize).min(T_LEN - 2);

        Self {
            iz_r0,
            fz_r,
            i_nh0,
            f_nh: (x_nh - i_nh0 as f64).clamp(0.0, 1.0),
            i_z0,
            f_z: (x_z - i_z0 as f64).clamp(0.0, 1.0),
            i_t0,
            f_t: (x_t - i_t0 as f64).clamp(0.0, 1.0),
        }
    }

    /// Evaluate exact 4D quadrilinear interpolation in `log10(f_ion)` for `ion_idx`.
    /// Returns `None` when all 16 bounding grid corners are quantized zero (`q == 0`).
    #[inline]
    fn eval_log10_fraction(&self, ion_idx: usize) -> Option<f64> {
        let mut any_nonzero = false;
        let mut z_vals = [0.0_f64; 2];

        for (dz, z_out) in z_vals.iter_mut().enumerate() {
            let iz = self.iz_r0 + dz;
            let mut nh_vals = [0.0_f64; 2];
            for (dnh, nh_out) in nh_vals.iter_mut().enumerate() {
                let inh = self.i_nh0 + dnh;
                let mut met_vals = [0.0_f64; 2];
                for (dm, met_out) in met_vals.iter_mut().enumerate() {
                    let im = self.i_z0 + dm;
                    let q0 = lut_raw(ion_idx, iz, inh, im, self.i_t0);
                    let q1 = lut_raw(ion_idx, iz, inh, im, self.i_t0 + 1);
                    if (q0 | q1) != 0 {
                        any_nonzero = true;
                    }
                    let v0 = decode_u8_logf(q0);
                    let v1 = decode_u8_logf(q1);
                    *met_out = v0 + (v1 - v0) * self.f_t;
                }
                *nh_out = met_vals[0] + (met_vals[1] - met_vals[0]) * self.f_z;
            }
            *z_out = nh_vals[0] + (nh_vals[1] - nh_vals[0]) * self.f_nh;
        }

        if !any_nonzero {
            None
        } else {
            Some((z_vals[0] + (z_vals[1] - z_vals[0]) * self.fz_r).clamp(LOGF_MIN, LOGF_MAX))
        }
    }

    #[inline]
    fn eval_fraction(&self, ion_idx: usize) -> f64 {
        match self.eval_log10_fraction(ion_idx) {
            None => 0.0,
            Some(log_f) if log_f <= LOGF_MIN + 1e-12 => 0.0,
            Some(log_f) => 10.0_f64.powf(log_f).clamp(0.0, 1.0),
        }
    }
}

/// Exact CLOUDY c17.03 4D quadrilinear ionization fraction `f_ion(n_H, T, Z, z)` in `[0, 1]`.
#[inline]
pub fn ion_fraction_cloudy(
    ion: IonId,
    n_h_cm3: f64,
    temp_k: f64,
    metallicity_zsun: f64,
    redshift: f64,
) -> f64 {
    let coords = InterpCoords4D::from_physical(n_h_cm3, temp_k, metallicity_zsun, redshift);
    coords.eval_fraction(ion.index())
}

/// Exact CLOUDY c17.03 4D quadrilinear `log10(f_ion)` given `(log10 nH, log10 Z/Zsun, log10 T, z)`.
/// Returns `f64::NEG_INFINITY` when the ionization fraction is below the `-12.0` table floor.
#[inline]
pub fn log10_ion_fraction(
    ion: IonId,
    log_nh: f64,
    log_z_sun: f64,
    log_t: f64,
    redshift: f64,
) -> f64 {
    let coords = InterpCoords4D::from_log(log_nh, log_z_sun, log_t, redshift);
    coords
        .eval_log10_fraction(ion.index())
        .unwrap_or(f64::NEG_INFINITY)
}

/// CLOUDY c17.03 ionization fraction `f_ion(n_H, T, z)` at solar metallicity (`Z = Z_sun`).
#[inline]
pub fn ion_fraction(ion: IonId, n_h_cm3: f64, temp_k: f64, redshift: f64) -> f64 {
    ion_fraction_cloudy(ion, n_h_cm3, temp_k, 1.0, redshift)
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
    let f_ion = ion_fraction_cloudy(ion, n_h_cm3, temp_k, metallicity_zsun, redshift);
    let z_factor = if spec.scales_with_z {
        metallicity_zsun.max(0.0)
    } else {
        1.0
    };
    n_h_cm3.max(0.0) * spec.solar_abundance * z_factor * f_ion
}

/// Compute all 16 ion number densities [cm^-3] in one pass using exact 4D CLOUDY interpolation.
#[inline]
pub fn all_16_ion_densities(
    n_h_cm3: f64,
    temp_k: f64,
    metallicity_zsun: f64,
    redshift: f64,
) -> [f64; NUM_IONS] {
    let mut out = [0.0_f64; NUM_IONS];
    let nh_pos = n_h_cm3.max(0.0);
    if nh_pos == 0.0 {
        return out;
    }
    let z_pos = metallicity_zsun.max(0.0);
    let coords = InterpCoords4D::from_physical(nh_pos, temp_k, metallicity_zsun, redshift);
    for (idx, spec) in ION_SPECS.iter().enumerate() {
        let f_ion = coords.eval_fraction(idx);
        let z_factor = if spec.scales_with_z { z_pos } else { 1.0 };
        out[idx] = nh_pos * spec.solar_abundance * z_factor * f_ion;
    }
    out
}

/// Exact 2D `(log10 T, log10 nH)` CLOUDY c17.03 ionization fraction slice at fixed redshift `z`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudyIonSlice {
    pub ion: String,
    pub z: f64,
    pub log_nh_axis: Vec<f64>,
    pub log_t_axis: Vec<f64>,
    pub grid: Vec<Vec<f64>>,
    pub f_max: f64,
    pub cie_peak_log_t: f64,
    pub pie_peak_log_nh: f64,
}

/// Query the exact embedded CLOUDY c17.03 `cloudy_ions_16.bin` LUT across the full
/// `(log10 T, log10 nH)` plane at solar metallicity (`log Z/Zsun = 0`) and redshift `z`.
///
/// Returns `grid[i_t][i_nh]` with shape `log_t_axis.len() × log_nh_axis.len()` (`61 × 56`)
/// containing linear ionization fractions in `[0.0, 1.0]`, together with `f_max`,
/// `cie_peak_log_t` (peak temperature at high density `log10 nH >= -1.0`), and
/// `pie_peak_log_nh` (peak density in the cool photoionized band `log10 T in [4.0, 4.6]`).
pub fn ion_fraction_slice(ion_name: &str, z: f64) -> Option<CloudyIonSlice> {
    let ion = IonId::from_name(ion_name)?;
    let ion_idx = ion.index();
    let z_eff = if z.is_finite() {
        z.clamp(REDSHIFT_GRID[0], REDSHIFT_GRID[Z_RED_LEN - 1])
    } else {
        0.0
    };

    let round6 = |v: f64| (v * 1_000_000.0).round() / 1_000_000.0;
    let log_nh_axis: Vec<f64> = (0..NH_LEN)
        .map(|i| round6(NH_MIN + (NH_MAX - NH_MIN) * (i as f64) / ((NH_LEN - 1) as f64)))
        .collect();
    let log_t_axis: Vec<f64> = (0..T_LEN)
        .map(|i| round6(T_MIN + (T_MAX - T_MIN) * (i as f64) / ((T_LEN - 1) as f64)))
        .collect();

    let mut grid = Vec::with_capacity(T_LEN);
    let mut f_max = 0.0_f64;

    // Per-temperature peak fraction in the high-density CIE regime (log10 nH >= -1.0)
    // and per-density peak fraction in the cool photoionized band (log10 T in [4.0, 4.6]).
    let mut cie_profile = vec![0.0_f64; T_LEN];
    let mut pie_profile = vec![0.0_f64; NH_LEN];
    let mut best_cie_f = 0.0_f64;
    let mut best_pie_f = 0.0_f64;

    for (i_t, &log_t) in log_t_axis.iter().enumerate() {
        let mut row = Vec::with_capacity(NH_LEN);
        let in_pie_t_band = (4.0 - 1e-9..=4.6 + 1e-9).contains(&log_t);

        for (i_nh, &log_nh) in log_nh_axis.iter().enumerate() {
            let coords = InterpCoords4D::from_log(log_nh, 0.0, log_t, z_eff);
            let f_val = coords.eval_fraction(ion_idx);
            row.push(f_val);

            if f_val > f_max {
                f_max = f_val;
            }
            if log_nh >= -1.0 - 1e-9 && f_val > cie_profile[i_t] {
                cie_profile[i_t] = f_val;
                if f_val > best_cie_f {
                    best_cie_f = f_val;
                }
            }
            if in_pie_t_band && f_val > pie_profile[i_nh] {
                pie_profile[i_nh] = f_val;
                if f_val > best_pie_f {
                    best_pie_f = f_val;
                }
            }
        }
        grid.push(row);
    }

    // Compute peak centroids (handles both sharp peaks like O VI and flat f~1.0 plateaus like Mg II / O VII).
    let weighted_peak = |axis: &[f64], profile: &[f64], max_val: f64, fallback: f64| -> f64 {
        if max_val <= 0.0 {
            return fallback;
        }
        let thresh = 0.90 * max_val;
        let mut w_sum = 0.0_f64;
        let mut x_sum = 0.0_f64;
        for (&x, &f) in axis.iter().zip(profile.iter()) {
            if f >= thresh {
                let w = (f / max_val).powi(4);
                w_sum += w;
                x_sum += w * x;
            }
        }
        if w_sum > 0.0 {
            round6(x_sum / w_sum)
        } else {
            fallback
        }
    };

    let cie_peak_log_t = weighted_peak(&log_t_axis, &cie_profile, best_cie_f, ion.spec().log_t_cie);
    let pie_peak_log_nh = weighted_peak(&log_nh_axis, &pie_profile, best_pie_f, log_nh_axis[0]);

    Some(CloudyIonSlice {
        ion: ion.spec().name.to_string(),
        z: z_eff,
        log_nh_axis,
        log_t_axis,
        grid,
        f_max,
        cie_peak_log_t,
        pie_peak_log_nh,
    })
}

/// Exact CLOUDY c17.03 CIE & PIE ion-to-ion column-density ratio diagnostics
/// (`log10(N_num / N_den)`) at fixed redshift `z` and assumed metallicity `log10(Z / Z_sun)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudyIonRatio {
    pub ion_num: String,
    pub ion_den: String,
    pub z: f64,
    pub log_z_sun_assumed: f64,
    pub cie_ratio_min: f64,
    pub cie_ratio_max: f64,
    pub cie_ratio_peak: f64,
    pub cie_log_ratio_min: f64,
    pub cie_log_ratio_max: f64,
    pub cie_peak_log_ratio: f64,
    pub cie_peak_log_t: f64,
    pub pie_ratio_min: f64,
    pub pie_ratio_max: f64,
    pub pie_ratio_peak: f64,
    pub pie_log_ratio_min: f64,
    pub pie_log_ratio_max: f64,
    pub pie_peak_log_ratio: f64,
    pub pie_peak_log_nh: f64,
}

fn sorted_percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    if sorted.len() == 1 {
        return sorted[0];
    }
    let idx = p.clamp(0.0, 1.0) * (sorted.len() - 1) as f64;
    let lo = idx.floor() as usize;
    let hi = (lo + 1).min(sorted.len() - 1);
    let frac = idx - lo as f64;
    sorted[lo] + (sorted[hi] - sorted[lo]) * frac
}

/// Compute exact CLOUDY c17.03 CIE & PIE ion-to-ion ratio bands `log10(N_num / N_den)`
/// from the embedded `cloudy_ions_16.bin` LUT and Asplund et al. (2009) solar abundances
/// (scaling metal abundances linearly by `10^log_z_sun` relative to H).
///
/// Scans the exact `(log10 nH, log10 T)` plane at redshift `z`:
/// - **CIE regime** (`log10 nH >= -2.5`, `log10 T >= 4.7`): records 10th–90th percentile spread,
///   weighted peak ratio, and `cie_peak_log_t`.
/// - **PIE regime** (`log10 nH <= -3.0`, `log10 T <= 4.7`): records 10th–90th percentile spread,
///   weighted peak ratio, and `pie_peak_log_nh`.
pub fn compute_cloudy_ion_ratio(
    ion_num: &str,
    ion_den: &str,
    z: f64,
    log_z_sun: f64,
) -> Option<CloudyIonRatio> {
    let num_id = IonId::from_name(ion_num)?;
    let den_id = IonId::from_name(ion_den)?;
    let num_spec = num_id.spec();
    let den_spec = den_id.spec();
    let num_idx = num_id.index();
    let den_idx = den_id.index();
    let is_identity = num_id == den_id;

    let z_eff = if z.is_finite() {
        z.clamp(REDSHIFT_GRID[0], REDSHIFT_GRID[Z_RED_LEN - 1])
    } else {
        0.0
    };
    let log_z_eff = if log_z_sun.is_finite() {
        log_z_sun.clamp(-4.0, 2.0)
    } else {
        -0.5
    };

    let round6 = |v: f64| {
        let r = (v * 1_000_000.0).round() / 1_000_000.0;
        if r == 0.0 { 0.0 } else { r }
    };

    let log_nh_axis: Vec<f64> = (0..NH_LEN)
        .map(|i| round6(NH_MIN + (NH_MAX - NH_MIN) * (i as f64) / ((NH_LEN - 1) as f64)))
        .collect();
    let log_t_axis: Vec<f64> = (0..T_LEN)
        .map(|i| round6(T_MIN + (T_MAX - T_MIN) * (i as f64) / ((T_LEN - 1) as f64)))
        .collect();

    let z_scale = 10.0_f64.powf(log_z_eff);
    let abund_num = num_spec.solar_abundance * if num_spec.scales_with_z { z_scale } else { 1.0 };
    let abund_den = den_spec.solar_abundance * if den_spec.scales_with_z { z_scale } else { 1.0 };
    let log_abund_ratio = (abund_num / abund_den).log10();

    struct RegimeCell {
        f_num: f64,
        f_den: f64,
        coord: f64,
    }

    let mut cie_cells = Vec::new();
    let mut pie_cells = Vec::new();

    for &log_t in &log_t_axis {
        let in_cie_t = log_t >= 4.7 - 1e-9;
        let in_pie_t = log_t <= 4.7 + 1e-9;
        for &log_nh in &log_nh_axis {
            let in_cie = in_cie_t && log_nh >= -2.5 - 1e-9;
            let in_pie = in_pie_t && log_nh <= -3.0 + 1e-9;
            if !in_cie && !in_pie {
                continue;
            }
            let coords = InterpCoords4D::from_log(log_nh, 0.0, log_t, z_eff);
            let f_num = coords.eval_fraction(num_idx);
            let f_den = if is_identity {
                f_num
            } else {
                coords.eval_fraction(den_idx)
            };
            if in_cie {
                cie_cells.push(RegimeCell {
                    f_num,
                    f_den,
                    coord: log_t,
                });
            }
            if in_pie {
                pie_cells.push(RegimeCell {
                    f_num,
                    f_den,
                    coord: log_nh,
                });
            }
        }
    }

    let summarize_regime = |cells: &[RegimeCell], fallback_coord: f64| -> (f64, f64, f64, f64) {
        // Tier 1: primary overlap where numerator is significant and denominator is non-negligible.
        let mut selected: Vec<(f64, f64, f64)> = Vec::new(); // (ratio, score, coord)
        for c in cells {
            if c.f_num >= 0.02 && c.f_den >= 1e-5 {
                let ratio = if is_identity {
                    0.0
                } else {
                    ((c.f_num / c.f_den).log10() + log_abund_ratio).clamp(-8.0, 8.0)
                };
                selected.push((ratio, c.f_num, c.coord));
            }
        }

        // Tier 2: around the peak of f_num when f_den is small (e.g., O VI / H I in hot CIE gas).
        if selected.is_empty() {
            let f_num_max = cells.iter().map(|c| c.f_num).fold(0.0_f64, f64::max);
            if f_num_max > 0.0 {
                let thresh = 0.25 * f_num_max;
                for c in cells {
                    if c.f_num >= thresh && c.f_den > 0.0 {
                        let ratio = if is_identity {
                            0.0
                        } else {
                            ((c.f_num / c.f_den).log10() + log_abund_ratio).clamp(-8.0, 8.0)
                        };
                        selected.push((ratio, c.f_num, c.coord));
                    }
                }
            }
        }

        // Tier 3: joint overlap weighted by f_num * f_den when peaks are separated (e.g., H I / O VI).
        if selected.is_empty() {
            let max_prod = cells
                .iter()
                .map(|c| c.f_num * c.f_den)
                .fold(0.0_f64, f64::max);
            if max_prod > 0.0 {
                let thresh = 0.05 * max_prod;
                for c in cells {
                    let prod = c.f_num * c.f_den;
                    if prod >= thresh && c.f_num > 0.0 && c.f_den > 0.0 {
                        let ratio = if is_identity {
                            0.0
                        } else {
                            ((c.f_num / c.f_den).log10() + log_abund_ratio).clamp(-8.0, 8.0)
                        };
                        selected.push((ratio, prod, c.coord));
                    }
                }
            }
        }

        if selected.is_empty() {
            // Tier 4: completely disjoint regime fallback at f_num maximum.
            let mut best_f = -1.0_f64;
            let mut best_coord = fallback_coord;
            for c in cells {
                if c.f_num > best_f {
                    best_f = c.f_num;
                    best_coord = c.coord;
                }
            }
            let r = if is_identity {
                0.0
            } else {
                ((best_f.max(1e-12) / 1e-12).log10() + log_abund_ratio).clamp(-8.0, 8.0)
            };
            let r6 = round6(r);
            return (r6, r6, r6, round6(best_coord));
        }

        let mut sorted_ratios: Vec<f64> = selected.iter().map(|s| s.0).collect();
        sorted_ratios.sort_by(|a, b| a.total_cmp(b));
        let p10 = sorted_percentile(&sorted_ratios, 0.10);
        let p90 = sorted_percentile(&sorted_ratios, 0.90);

        let max_score = selected.iter().map(|s| s.1).fold(0.0_f64, f64::max);
        let score_thresh = 0.90 * max_score;
        let mut w_sum = 0.0_f64;
        let mut r_sum = 0.0_f64;
        let mut x_sum = 0.0_f64;
        for &(ratio, score, coord) in &selected {
            if max_score > 0.0 && score >= score_thresh {
                let w = (score / max_score).powi(4);
                w_sum += w;
                r_sum += w * ratio;
                x_sum += w * coord;
            }
        }

        let peak_ratio = if is_identity {
            0.0
        } else if w_sum > 0.0 {
            (r_sum / w_sum).clamp(-8.0, 8.0)
        } else {
            sorted_percentile(&sorted_ratios, 0.50)
        };
        let peak_coord = if w_sum > 0.0 {
            x_sum / w_sum
        } else {
            fallback_coord
        };

        let ratio_min = if is_identity { 0.0 } else { p10.min(peak_ratio) };
        let ratio_max = if is_identity { 0.0 } else { p90.max(peak_ratio) };

        (
            round6(ratio_min),
            round6(ratio_max),
            round6(peak_ratio),
            round6(peak_coord),
        )
    };

    let (cie_ratio_min, cie_ratio_max, cie_ratio_peak, cie_peak_log_t) =
        summarize_regime(&cie_cells, num_spec.log_t_cie.clamp(4.7, T_MAX));
    let (pie_ratio_min, pie_ratio_max, pie_ratio_peak, pie_peak_log_nh) =
        summarize_regime(&pie_cells, -4.5);

    Some(CloudyIonRatio {
        ion_num: num_spec.name.to_string(),
        ion_den: den_spec.name.to_string(),
        z: z_eff,
        log_z_sun_assumed: round6(log_z_eff),
        cie_ratio_min,
        cie_ratio_max,
        cie_ratio_peak,
        cie_log_ratio_min: cie_ratio_min,
        cie_log_ratio_max: cie_ratio_max,
        cie_peak_log_ratio: cie_ratio_peak,
        cie_peak_log_t,
        pie_ratio_min,
        pie_ratio_max,
        pie_ratio_peak,
        pie_log_ratio_min: pie_ratio_min,
        pie_log_ratio_max: pie_ratio_max,
        pie_peak_log_ratio: pie_ratio_peak,
        pie_peak_log_nh,
    })
}

/// Single ion fraction entry at a queried `(log10 nH, log10 T, z)` phase-space point.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IonFractionPoint {
    pub ion: String,
    pub f_ion: f64,
    pub log_f_ion: f64,
}

/// Exact 16-ion CLOUDY c17.03 ionization fraction vector at `(log10 nH, log10 T, z)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudyIonFractionsResponse {
    pub log_nh: f64,
    pub log_t: f64,
    pub z: f64,
    pub fractions: Vec<IonFractionPoint>,
}

/// Evaluate all 16 CLOUDY c17.03 ionization fractions at `(log10 nH, log10 T, z)` (at solar
/// metallicity `log10 Z/Z_sun = 0.0`) via exact trilinear interpolation over `(z, log10 nH, log10 T)`
/// from the embedded `cloudy_ions_16.bin` lookup table.
///
/// Out-of-bounds coordinates are gracefully clamped to valid table limits
/// (`log_nh in [-7, +4]`, `log_t in [3, 9]`, `z in [0, 3]`).
pub fn evaluate_all_ion_fractions(log_nh: f64, log_t: f64, z: f64) -> CloudyIonFractionsResponse {
    let log_nh_eff = if log_nh.is_finite() {
        log_nh.clamp(NH_MIN, NH_MAX)
    } else {
        NH_MIN
    };
    let log_t_eff = if log_t.is_finite() {
        log_t.clamp(T_MIN, T_MAX)
    } else {
        T_MIN
    };
    let z_eff = if z.is_finite() {
        z.clamp(REDSHIFT_GRID[0], REDSHIFT_GRID[Z_RED_LEN - 1])
    } else {
        0.0
    };

    let coords = InterpCoords4D::from_log(log_nh_eff, 0.0, log_t_eff, z_eff);
    let mut fractions = Vec::with_capacity(NUM_IONS);

    for (idx, spec) in ION_SPECS.iter().enumerate() {
        let (f_ion, log_f_ion) = match coords.eval_log10_fraction(idx) {
            None => (0.0, LOGF_MIN),
            Some(log_f) if log_f <= LOGF_MIN + 1e-12 => (0.0, LOGF_MIN),
            Some(log_f) => {
                let log_f_clamped = log_f.clamp(LOGF_MIN, LOGF_MAX);
                (10.0_f64.powf(log_f_clamped).clamp(0.0, 1.0), log_f_clamped)
            }
        };
        fractions.push(IonFractionPoint {
            ion: spec.name.to_string(),
            f_ion,
            log_f_ion,
        });
    }

    CloudyIonFractionsResponse {
        log_nh: log_nh_eff,
        log_t: log_t_eff,
        z: z_eff,
        fractions,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_cloudy_lut_dimensions() {
        assert_eq!(
            CLOUDY_ION_LUT.len(),
            NUM_IONS * Z_RED_LEN * NH_LEN * Z_LEN * T_LEN
        );
        assert_eq!(CLOUDY_ION_LUT.len(), 1_639_680);
    }

    #[test]
    fn test_cloudy_c1703_exact_benchmarks() {
        // HI at (nH=1, T=1e4, Z=1, z=0) -> log10(f) in [-0.1, 0.0]
        let log_f_hi = ion_fraction_cloudy(IonId::HI, 1.0, 1.0e4, 1.0, 0.0).log10();
        assert!(
            (-0.1..=0.0).contains(&log_f_hi),
            "HI log10(f) = {log_f_hi:.4}, expected [-0.1, 0.0]"
        );

        // MgII at (nH=1, T=1e4, Z=1, z=0) -> log10(f) in [-0.15, 0.0]
        let log_f_mgii = ion_fraction_cloudy(IonId::MgII, 1.0, 1.0e4, 1.0, 0.0).log10();
        assert!(
            (-0.15..=0.0).contains(&log_f_mgii),
            "MgII log10(f) = {log_f_mgii:.4}, expected [-0.15, 0.0]"
        );

        // OVI at (nH=1e-3, T=3e5, Z=1, z=0) -> log10(f) in [-0.8, -0.45]
        let log_f_ovi = ion_fraction_cloudy(IonId::OVI, 1.0e-3, 3.0e5, 1.0, 0.0).log10();
        assert!(
            (-0.8..=-0.45).contains(&log_f_ovi),
            "OVI log10(f) = {log_f_ovi:.4}, expected [-0.8, -0.45]"
        );

        // OVII at (nH=1e-3, T=2e6, Z=1, z=0) -> log10(f) in [-0.45, -0.15]
        let log_f_ovii = ion_fraction_cloudy(IonId::OVII, 1.0e-3, 2.0e6, 1.0, 0.0).log10();
        assert!(
            (-0.45..=-0.15).contains(&log_f_ovii),
            "OVII log10(f) = {log_f_ovii:.4}, expected [-0.45, -0.15]"
        );

        // OVIII at (nH=1e-3, T=2e6, Z=1, z=0) -> log10(f) in [-0.55, -0.25]
        let log_f_oviii = ion_fraction_cloudy(IonId::OVIII, 1.0e-3, 2.0e6, 1.0, 0.0).log10();
        assert!(
            (-0.55..=-0.25).contains(&log_f_oviii),
            "OVIII log10(f) = {log_f_oviii:.4}, expected [-0.55, -0.25]"
        );

        // FeXVII at (nH=1e-3, T=2e6, Z=1, z=0) -> log10(f) in [-0.9, -0.55]
        let log_f_fexvii = ion_fraction_cloudy(IonId::FeXVII, 1.0e-3, 2.0e6, 1.0, 0.0).log10();
        assert!(
            (-0.9..=-0.55).contains(&log_f_fexvii),
            "FeXVII log10(f) = {log_f_fexvii:.4}, expected [-0.9, -0.55]"
        );
    }

    #[test]
    fn test_all_16_ion_densities_matches_single_lookup() {
        let nh = 3.2e-4;
        let temp = 4.5e5;
        let z_met = 0.3;
        let z_red = 0.75;
        let all = all_16_ion_densities(nh, temp, z_met, z_red);
        for ion in ALL_IONS {
            let single = ion_number_density(ion, nh, temp, z_met, z_red);
            assert!(
                (all[ion.index()] - single).abs() <= 1e-18 * single.abs().max(1.0),
                "Mismatch for {:?}: batch={} vs single={}",
                ion,
                all[ion.index()],
                single
            );
        }
    }

    #[test]
    fn test_cie_peaks_match_astrophysics() {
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

    #[test]
    fn test_cloudy_ion_slice_ovi_cie_peak() {
        let slice = ion_fraction_slice("OVI", 0.0).expect("OVI slice");
        assert_eq!(slice.ion, "OVI");
        assert_eq!(slice.z, 0.0);
        assert!(
            (5.2..=5.7).contains(&slice.cie_peak_log_t),
            "OVI CIE peak log T = {:.3}, expected [5.2, 5.7]",
            slice.cie_peak_log_t
        );
        assert!(
            slice.f_max > 0.1,
            "OVI f_max = {:.4}, expected > 0.1",
            slice.f_max
        );

        // Flexible ion name normalization should yield identical OVI slice
        let alt1 = ion_fraction_slice("OVI 1032", 0.0).expect("OVI 1032 slice");
        let alt2 = ion_fraction_slice("O VI", 0.0).expect("O VI slice");
        assert_eq!(alt1.ion, "OVI");
        assert_eq!(alt2.ion, "OVI");
        assert!((alt1.cie_peak_log_t - slice.cie_peak_log_t).abs() < 1e-12);
        assert!((alt2.f_max - slice.f_max).abs() < 1e-12);
    }

    #[test]
    fn test_cloudy_ion_slice_mgii_cool_peak() {
        let slice = ion_fraction_slice("MgII 2796", 0.0).expect("MgII slice");
        assert_eq!(slice.ion, "MgII");
        assert!(
            (3.5..=4.5).contains(&slice.cie_peak_log_t),
            "MgII cool CIE peak log T = {:.3}, expected [3.5, 4.5]",
            slice.cie_peak_log_t
        );
        assert!(
            slice.f_max > 0.3,
            "MgII f_max = {:.4}, expected > 0.3",
            slice.f_max
        );
    }

    #[test]
    fn test_cloudy_ion_slice_ovii_hot_peak() {
        let slice = ion_fraction_slice("OVII 21.6", 0.0).expect("OVII slice");
        assert_eq!(slice.ion, "OVII");
        assert!(
            (5.7..=6.5).contains(&slice.cie_peak_log_t),
            "OVII hot CIE peak log T = {:.3}, expected [5.7, 6.5]",
            slice.cie_peak_log_t
        );
        assert!(
            slice.f_max > 0.5,
            "OVII f_max = {:.4}, expected > 0.5",
            slice.f_max
        );
    }

    #[test]
    fn test_cloudy_ion_slice_grid_shape_and_bounds() {
        for name in ["HI 1216", "C IV", "OVI", "NeVIII 770", "FeXVII 15.01"] {
            let slice = ion_fraction_slice(name, 1.0)
                .unwrap_or_else(|| panic!("expected valid slice for {name}"));
            assert_eq!(slice.log_t_axis.len(), T_LEN);
            assert_eq!(slice.log_nh_axis.len(), NH_LEN);
            assert_eq!(slice.grid.len(), slice.log_t_axis.len());
            assert!(slice.f_max.is_finite() && (0.0..=1.0).contains(&slice.f_max));
            assert!(
                slice.pie_peak_log_nh.is_finite()
                    && (NH_MIN..=NH_MAX).contains(&slice.pie_peak_log_nh)
            );
            for row in &slice.grid {
                assert_eq!(row.len(), slice.log_nh_axis.len());
                for &val in row {
                    assert!(
                        val.is_finite() && (0.0..=1.0).contains(&val),
                        "Invalid grid fraction {val} for {name}"
                    );
                }
            }
        }
        assert!(ion_fraction_slice("UNKNOWN_ION", 0.0).is_none());
        assert!(ion_fraction_slice("", 0.0).is_none());
    }

    #[test]
    fn test_cloudy_ion_ratio_identity_zero_dex() {
        let r = compute_cloudy_ion_ratio("OVI", "OVI", 0.0, -0.5).expect("OVI/OVI ratio");
        assert_eq!(r.ion_num, "OVI");
        assert_eq!(r.ion_den, "OVI");
        assert_eq!(r.z, 0.0);
        assert!((r.log_z_sun_assumed - (-0.5)).abs() < 1e-12);
        assert_eq!(r.cie_ratio_min, 0.0);
        assert_eq!(r.cie_ratio_max, 0.0);
        assert_eq!(r.cie_ratio_peak, 0.0);
        assert_eq!(r.pie_ratio_min, 0.0);
        assert_eq!(r.pie_ratio_max, 0.0);
        assert_eq!(r.pie_ratio_peak, 0.0);
        assert!(
            (5.2..=5.7).contains(&r.cie_peak_log_t),
            "OVI CIE peak log T = {:.3}, expected [5.2, 5.7]",
            r.cie_peak_log_t
        );
        assert!(
            (-7.0..=-3.0).contains(&r.pie_peak_log_nh),
            "OVI PIE peak log nH = {:.3}, expected [-7.0, -3.0]",
            r.pie_peak_log_nh
        );
    }

    #[test]
    fn test_cloudy_ion_ratio_ovi_over_hi_scales_linearly_with_metallicity() {
        let low_z = compute_cloudy_ion_ratio("OVI", "HI", 0.0, -1.0).expect("OVI/HI at -1.0");
        let solar_z = compute_cloudy_ion_ratio("OVI", "HI", 0.0, 0.0).expect("OVI/HI at 0.0");

        assert_eq!(low_z.ion_num, "OVI");
        assert_eq!(low_z.ion_den, "HI");
        assert!(low_z.cie_ratio_min <= low_z.cie_ratio_peak);
        assert!(low_z.cie_ratio_peak <= low_z.cie_ratio_max);
        assert!(low_z.pie_ratio_min <= low_z.pie_ratio_peak);
        assert!(low_z.pie_ratio_peak <= low_z.pie_ratio_max);

        for (label, a, b) in [
            ("cie_ratio_min", low_z.cie_ratio_min, solar_z.cie_ratio_min),
            ("cie_ratio_max", low_z.cie_ratio_max, solar_z.cie_ratio_max),
            ("cie_ratio_peak", low_z.cie_ratio_peak, solar_z.cie_ratio_peak),
            ("pie_ratio_min", low_z.pie_ratio_min, solar_z.pie_ratio_min),
            ("pie_ratio_max", low_z.pie_ratio_max, solar_z.pie_ratio_max),
            ("pie_ratio_peak", low_z.pie_ratio_peak, solar_z.pie_ratio_peak),
        ] {
            let delta = b - a;
            assert!(
                (delta - 1.0).abs() < 1e-4,
                "OVI/HI {label} should scale by +1.0 dex when log_z_sun increases by +1.0: low={a:.6}, solar={b:.6}, delta={delta:.6}"
            );
        }
    }

    #[test]
    fn test_cloudy_ion_ratio_civ_over_siiv_metallicity_independent_cgm_range() {
        let r_low = compute_cloudy_ion_ratio("CIV", "SiIV", 0.0, -1.0).expect("CIV/SiIV -1.0");
        let r_mid = compute_cloudy_ion_ratio("CIV", "SiIV", 0.0, -0.5).expect("CIV/SiIV -0.5");
        let r_sol = compute_cloudy_ion_ratio("CIV", "SiIV", 0.0, 0.0).expect("CIV/SiIV 0.0");

        for (a, b) in [(&r_low, &r_mid), (&r_mid, &r_sol)] {
            assert!((a.cie_ratio_min - b.cie_ratio_min).abs() < 1e-12);
            assert!((a.cie_ratio_max - b.cie_ratio_max).abs() < 1e-12);
            assert!((a.cie_ratio_peak - b.cie_ratio_peak).abs() < 1e-12);
            assert!((a.pie_ratio_min - b.pie_ratio_min).abs() < 1e-12);
            assert!((a.pie_ratio_max - b.pie_ratio_max).abs() < 1e-12);
            assert!((a.pie_ratio_peak - b.pie_ratio_peak).abs() < 1e-12);
        }

        assert!(
            (-1.5..=2.5).contains(&r_mid.cie_ratio_peak),
            "CIV/SiIV CIE peak {:.3} outside realistic CGM range [-1.5, +2.5]",
            r_mid.cie_ratio_peak
        );
        assert!(
            (-1.5..=2.5).contains(&r_mid.pie_ratio_peak),
            "CIV/SiIV PIE peak {:.3} outside realistic CGM range [-1.5, +2.5]",
            r_mid.pie_ratio_peak
        );
    }

    #[test]
    fn test_cloudy_ion_ratio_unknown_ion_returns_none() {
        assert!(compute_cloudy_ion_ratio("UNKNOWN_ION", "HI", 0.0, -0.5).is_none());
        assert!(compute_cloudy_ion_ratio("OVI", "UNKNOWN_ION", 0.0, -0.5).is_none());
        assert!(compute_cloudy_ion_ratio("", "HI", 0.0, -0.5).is_none());
        assert!(compute_cloudy_ion_ratio("OVI", "", 0.0, -0.5).is_none());
    }

    #[test]
    fn test_cloudy_ion_ratio_alias_normalization_and_bounds() {
        let canonical = compute_cloudy_ion_ratio("OVI", "HI", 0.0, -0.5).expect("canonical OVI/HI");
        let aliased =
            compute_cloudy_ion_ratio("O VI 1032", "H I 1216", 0.0, -0.5).expect("aliased OVI/HI");
        assert_eq!(aliased.ion_num, "OVI");
        assert_eq!(aliased.ion_den, "HI");
        assert!((aliased.cie_ratio_peak - canonical.cie_ratio_peak).abs() < 1e-12);
        assert!((aliased.pie_ratio_peak - canonical.pie_ratio_peak).abs() < 1e-12);

        for (num, den) in [
            ("MgII", "HI"),
            ("HI", "OVI"),
            ("OVII", "OVI"),
            ("NV", "OVI"),
        ] {
            let r = compute_cloudy_ion_ratio(num, den, 1.0, -0.5)
                .unwrap_or_else(|| panic!("expected valid ratio for {num}/{den}"));
            assert!(r.cie_ratio_min.is_finite() && r.cie_ratio_max.is_finite());
            assert!(r.pie_ratio_min.is_finite() && r.pie_ratio_max.is_finite());
            assert!((-8.0..=8.0).contains(&r.cie_ratio_min));
            assert!((-8.0..=8.0).contains(&r.cie_ratio_max));
            assert!((-8.0..=8.0).contains(&r.pie_ratio_min));
            assert!((-8.0..=8.0).contains(&r.pie_ratio_max));
            assert!(r.cie_ratio_min <= r.cie_ratio_peak && r.cie_ratio_peak <= r.cie_ratio_max);
            assert!(r.pie_ratio_min <= r.pie_ratio_peak && r.pie_ratio_peak <= r.pie_ratio_max);
        }
    }

    #[test]
    fn test_cloudy_ion_ratio_ovii_over_ovi_hot_cie_and_asplund09_abundances() {
        // Verify exact Asplund et al. (2009) solar elemental abundances (X/H)_sun
        assert!((IonId::HI.spec().solar_abundance - 1.0).abs() < 1e-12);
        assert!((IonId::CIV.spec().solar_abundance - 2.69e-4).abs() < 1e-12);
        assert!((IonId::NV.spec().solar_abundance - 6.76e-5).abs() < 1e-12);
        assert!((IonId::OVI.spec().solar_abundance - 4.90e-4).abs() < 1e-12);
        assert!((IonId::OVII.spec().solar_abundance - 4.90e-4).abs() < 1e-12);
        assert!((IonId::NeVIII.spec().solar_abundance - 8.51e-5).abs() < 1e-12);
        assert!((IonId::MgII.spec().solar_abundance - 3.98e-5).abs() < 1e-12);
        assert!((IonId::SiIV.spec().solar_abundance - 3.24e-5).abs() < 1e-12);
        assert!((IonId::FeXVII.spec().solar_abundance - 3.16e-5).abs() < 1e-12);

        // OVII/OVI is a same-element oxygen ratio -> strictly metallicity-independent
        let r_low = compute_cloudy_ion_ratio("OVII 21.6", "OVI 1032", 0.0, -1.0)
            .expect("OVII/OVI at -1.0");
        let r_sol =
            compute_cloudy_ion_ratio("OVII", "OVI", 0.0, 0.0).expect("OVII/OVI at solar");

        assert_eq!(r_low.ion_num, "OVII");
        assert_eq!(r_low.ion_den, "OVI");
        assert!((r_low.cie_ratio_min - r_sol.cie_ratio_min).abs() < 1e-12);
        assert!((r_low.cie_ratio_max - r_sol.cie_ratio_max).abs() < 1e-12);
        assert!((r_low.cie_ratio_peak - r_sol.cie_ratio_peak).abs() < 1e-12);
        assert!((r_low.pie_ratio_peak - r_sol.pie_ratio_peak).abs() < 1e-12);

        // OVII peaks in hot ~10^6 K CIE gas where f_OVII >> f_OVI
        assert!(
            (5.7..=6.5).contains(&r_sol.cie_peak_log_t),
            "OVII/OVI CIE peak log T = {:.3}, expected [5.7, 6.5]",
            r_sol.cie_peak_log_t
        );
        assert!(
            r_sol.cie_ratio_peak > 0.0,
            "OVII/OVI CIE peak log ratio should be > 0 in hot ~10^6 K gas, got {:.3}",
            r_sol.cie_ratio_peak
        );
        assert!(r_sol.cie_ratio_min <= r_sol.cie_ratio_peak && r_sol.cie_ratio_peak <= r_sol.cie_ratio_max);
        assert!(r_sol.pie_ratio_min.is_finite() && r_sol.pie_ratio_max.is_finite());
        assert!(r_sol.pie_ratio_min <= r_sol.pie_ratio_peak && r_sol.pie_ratio_peak <= r_sol.pie_ratio_max);
    }

    #[test]
    fn test_evaluate_all_ion_fractions_returns_all_16_finite_bounds() {
        let resp = evaluate_all_ion_fractions(-3.8, 5.45, 0.0);
        assert_eq!(resp.fractions.len(), NUM_IONS);
        assert!((resp.log_nh - (-3.8)).abs() < 1e-12);
        assert!((resp.log_t - 5.45).abs() < 1e-12);
        assert!((resp.z - 0.0).abs() < 1e-12);

        for (entry, spec) in resp.fractions.iter().zip(ION_SPECS.iter()) {
            assert_eq!(entry.ion, spec.name);
            assert!(
                entry.f_ion.is_finite() && (0.0..=1.0).contains(&entry.f_ion),
                "Ion {} returned invalid f_ion={}",
                entry.ion,
                entry.f_ion
            );
            assert!(
                entry.log_f_ion.is_finite() && (LOGF_MIN..=LOGF_MAX).contains(&entry.log_f_ion),
                "Ion {} returned invalid log_f_ion={}",
                entry.ion,
                entry.log_f_ion
            );
        }

        // Verify graceful clamping of out-of-range coordinates
        let clamped = evaluate_all_ion_fractions(-25.0, 14.0, 8.5);
        assert_eq!(clamped.log_nh, NH_MIN);
        assert_eq!(clamped.log_t, T_MAX);
        assert_eq!(clamped.z, REDSHIFT_GRID[Z_RED_LEN - 1]);
        assert_eq!(clamped.fractions.len(), NUM_IONS);
    }

    #[test]
    fn test_evaluate_all_ion_fractions_cool_dense_neutral_gas() {
        let resp = evaluate_all_ion_fractions(0.0, 3.8, 0.0);
        assert_eq!(resp.fractions.len(), NUM_IONS);

        let hi = resp
            .fractions
            .iter()
            .find(|p| p.ion == "HI")
            .expect("HI fraction");
        let ovii = resp
            .fractions
            .iter()
            .find(|p| p.ion == "OVII")
            .expect("OVII fraction");

        assert!(
            hi.f_ion > 0.5,
            "Cool dense gas (log_nh=0, log_t=3.8) should have high neutral HI > 0.5, got {}",
            hi.f_ion
        );
        assert!(
            ovii.f_ion < 1e-4,
            "Cool dense gas (log_nh=0, log_t=3.8) should have near-zero OVII < 1e-4, got {}",
            ovii.f_ion
        );
    }

    #[test]
    fn test_evaluate_all_ion_fractions_warm_hot_and_hot_cie_gas() {
        // Warm-hot CIE gas: strong O VI
        let warm_hot = evaluate_all_ion_fractions(-2.0, 5.45, 0.0);
        let ovi = warm_hot
            .fractions
            .iter()
            .find(|p| p.ion == "OVI")
            .expect("OVI fraction");
        assert!(
            ovi.f_ion > 0.1,
            "Warm-hot CIE gas (log_nh=-2.0, log_t=5.45) should have strong OVI > 0.1, got {}",
            ovi.f_ion
        );

        // Hot virial gas: strong O VII
        let hot = evaluate_all_ion_fractions(-2.0, 6.1, 0.0);
        let ovii = hot
            .fractions
            .iter()
            .find(|p| p.ion == "OVII")
            .expect("OVII fraction");
        assert!(
            ovii.f_ion > 0.5,
            "Hot CIE gas (log_nh=-2.0, log_t=6.1) should have strong OVII > 0.5, got {}",
            ovii.f_ion
        );
    }

    #[test]
    fn test_evaluate_all_ion_fractions_matches_single_cloudy_lookup() {
        let log_nh = -3.8;
        let log_t = 5.45;
        let z = 0.75;
        let resp = evaluate_all_ion_fractions(log_nh, log_t, z);
        for (entry, ion) in resp.fractions.iter().zip(ALL_IONS.iter()) {
            let direct = ion_fraction_cloudy(
                *ion,
                10.0_f64.powf(log_nh),
                10.0_f64.powf(log_t),
                1.0,
                z,
            );
            assert!(
                (entry.f_ion - direct).abs() < 1e-12,
                "Mismatch for {:?}: batch={} vs direct={}",
                ion,
                entry.f_ion,
                direct
            );
        }
    }
}
