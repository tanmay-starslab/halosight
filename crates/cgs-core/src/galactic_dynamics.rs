//! Wave 62A (Issue #270): Galactic Dynamics, 3D Milky Way Orbit Integrator,
//! Tidal Stellar Streams & Gaia DR3 Action-Angle (E, Lz, JR, Jz) Engine.
//!
//! Pure-Rust, deterministic, zero-NaN Galactocentric physics in units of
//! kpc, km/s, Gyr, and M_sun:
//! - Calibrated 3-component Milky Way gravitational potential (`MWPotential2014` /
//!   McMillan 2017 style):
//!   1. Miyamoto & Nagai (1975) axisymmetric disk
//!   2. Hernquist (1990) spherical central bulge
//!   3. Flattened NFW (1996) dark matter halo with adjustable flattening `q_z`
//! - 4th-order symplectic Yoshida (1990) integrator preserving total energy
//!   to `|Delta E / E| < 1e-6` and exact `L_z` conservation in axisymmetric potentials.
//! - Fardal et al. (2015) / Chen et al. (2025) Lagrange-point particle-spray
//!   tidal stellar stream generator producing leading & trailing arms.
//! - 5 curated Gaia DR3 progenitor presets (GD-1, Palomar 5, Sagittarius Dwarf,
//!   Gaia-Enceladus/Sausage, Sun) and 12 Milky Way halo/cluster benchmarks
//!   on the `(E, Lz)` Lindblad and Toomre `(V, sqrt(U^2 + W^2))` planes.
//! - Publication-grade RFC-4180 CSV, ApJ `deluxetable*` LaTeX, and ADS BibTeX exporters.

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::sync::OnceLock;
use std::time::Instant;

/// Gravitational constant in Galactocentric units: kpc (km/s)^2 M_sun^-1.
pub const G_GALDYN: f64 = crate::cosmology::G_KPC_KMS2_MSUN;

/// Velocity-to-length/time conversion: 1 km/s = 1.0227121650537077 kpc / Gyr.
/// Rescaling time to `tau = t_gyr * KMS_TO_KPC_PER_GYR` produces an exact
/// canonical Hamiltonian system `dx/dtau = v`, `dv/dtau = -grad Phi(x)`.
pub const KMS_TO_KPC_PER_GYR: f64 = 1.022_712_165_053_707_7;

/// Solar Galactocentric radius (GRAVITY Collaboration 2019; Eilers+19), kpc.
pub const R_SUN_KPC: f64 = 8.2;

/// Solar vertical height above the Galactic midplane (Bennett & Bovy 2019), kpc.
pub const Z_SUN_KPC: f64 = 0.0208;

/// Critical density of the Universe at z = 0 (Planck 2018, H0 = 67.36 km/s/Mpc) in M_sun / kpc^3.
pub const RHO_CRIT_Z0_MSUN_KPC3: f64 = crate::cosmology::PLANCK18_RHO_CRIT_0_MSUN_KPC3;

/// Default Miyamoto-Nagai disk mass (M_sun).
pub const DEFAULT_M_DISK_MSUN: f64 = 6.8e10;
/// Default Miyamoto-Nagai disk radial scale length (kpc).
pub const DEFAULT_A_DISK_KPC: f64 = 3.0;
/// Default Miyamoto-Nagai disk vertical scale height (kpc).
pub const DEFAULT_B_DISK_KPC: f64 = 0.28;

/// Default Hernquist bulge mass (M_sun).
pub const DEFAULT_M_BULGE_MSUN: f64 = 5.0e9;
/// Default Hernquist bulge scale radius (kpc).
pub const DEFAULT_A_BULGE_KPC: f64 = 0.6;

/// Default NFW dark matter halo virial mass M_200c (M_sun).
pub const DEFAULT_M_VIR_HALO_MSUN: f64 = 1.0e12;
/// Default NFW dark matter halo scale radius r_s (kpc).
pub const DEFAULT_R_S_HALO_KPC: f64 = 16.0;
/// Default NFW halo vertical flattening q_z (1.0 = spherical).
pub const DEFAULT_Q_Z_HALO: f64 = 1.0;

/// Yoshida (1990) 4th-order symplectic integrator coefficients.
const CBRT_2: f64 = 1.259_921_049_894_873_2;
const YOSHIDA_W1: f64 = 1.0 / (2.0 - CBRT_2);
const YOSHIDA_W0: f64 = -CBRT_2 / (2.0 - CBRT_2);
const YOSHIDA_C: [f64; 4] = [
    0.5 * YOSHIDA_W1,
    0.5 * (YOSHIDA_W0 + YOSHIDA_W1),
    0.5 * (YOSHIDA_W0 + YOSHIDA_W1),
    0.5 * YOSHIDA_W1,
];
const YOSHIDA_D: [f64; 3] = [YOSHIDA_W1, YOSHIDA_W0, YOSHIDA_W1];

/// Curated Gaia DR3 progenitor presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GalacticPreset {
    Gd1Stream,
    Palomar5Stream,
    SgrDwarf,
    GseSausage,
    SolarOrbit,
}

impl GalacticPreset {
    pub const ALL: [Self; 5] = [
        Self::Gd1Stream,
        Self::Palomar5Stream,
        Self::SgrDwarf,
        Self::GseSausage,
        Self::SolarOrbit,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::Gd1Stream => "gd1_stream",
            Self::Palomar5Stream => "palomar5_stream",
            Self::SgrDwarf => "sgr_dwarf",
            Self::GseSausage => "gse_sausage",
            Self::SolarOrbit => "solar_orbit",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw.trim().to_ascii_lowercase().replace('-', "_");
        match key.as_str() {
            "gd1_stream" | "gd1" | "gd_1" => Some(Self::Gd1Stream),
            "palomar5_stream" | "pal5" | "pal_5" | "palomar5" | "palomar_5" => {
                Some(Self::Palomar5Stream)
            }
            "sgr_dwarf" | "sgr" | "sagittarius" | "sagittarius_dwarf" => Some(Self::SgrDwarf),
            "gse_sausage" | "gse" | "gaia_enceladus" | "sausage" => Some(Self::GseSausage),
            "solar_orbit" | "sun" | "solar" => Some(Self::SolarOrbit),
            _ => None,
        }
    }

    pub fn spec(self) -> GalacticPresetSpec {
        match self {
            Self::Gd1Stream => GalacticPresetSpec {
                id: "gd1_stream".into(),
                name: "GD-1 Retrograde Cold Stream".into(),
                population: "Cold Stream".into(),
                description:
                    "Razor-thin retrograde halo stream (Price-Whelan & Bonaca 2018) sensitive to halo flattening q_z and dark subhalo impacts."
                        .into(),
                x0_kpc: 14.2,
                y0_kpc: 0.0,
                z0_kpc: 5.5,
                vx0_kms: 45.0,
                vy0_kms: -215.0,
                vz0_kms: 105.0,
                m_prog_msun: 2.0e4,
                default_t_gyr: 3.0,
                reference: "Price-Whelan & Bonaca (2018)".into(),
            },
            Self::Palomar5Stream => GalacticPresetSpec {
                id: "palomar5_stream".into(),
                name: "Palomar 5 Globular Cluster Stream".into(),
                population: "Globular Cluster".into(),
                description:
                    "Disrupting outer-halo globular cluster with 20-degree leading and trailing tidal tails shaped by Galactic disk shocks."
                        .into(),
                x0_kpc: 8.2,
                y0_kpc: 0.2,
                z0_kpc: 16.5,
                vx0_kms: -48.0,
                vy0_kms: 175.0,
                vz0_kms: -22.0,
                m_prog_msun: 5.0e4,
                default_t_gyr: 3.0,
                reference: "Odenkirchen et al. (2003); Kuepper et al. (2015)".into(),
            },
            Self::SgrDwarf => GalacticPresetSpec {
                id: "sgr_dwarf".into(),
                name: "Sagittarius Dwarf Polar Stream".into(),
                population: "Accreted Dwarf".into(),
                description:
                    "Massive polar satellite wrapping 360 degrees around the Milky Way with extended apocentric loops out to 50 kpc."
                        .into(),
                x0_kpc: -17.5,
                y0_kpc: 2.5,
                z0_kpc: -6.5,
                vx0_kms: 215.0,
                vy0_kms: -38.0,
                vz0_kms: 205.0,
                m_prog_msun: 3.0e8,
                default_t_gyr: 3.5,
                reference: "Ibata et al. (1994); Vasiliev et al. (2021)".into(),
            },
            Self::GseSausage => GalacticPresetSpec {
                id: "gse_sausage".into(),
                name: "Gaia-Enceladus / Sausage Merger Debris".into(),
                population: "Accreted Halo".into(),
                description:
                    "High-eccentricity (e > 0.85) radial plunging debris from the z ~ 2 major merger that built the inner stellar halo."
                        .into(),
                x0_kpc: 9.0,
                y0_kpc: 0.0,
                z0_kpc: 2.5,
                vx0_kms: 275.0,
                vy0_kms: 18.0,
                vz0_kms: 72.0,
                m_prog_msun: 1.0e9,
                default_t_gyr: 3.0,
                reference: "Helmi et al. (2018); Belokurov et al. (2018)".into(),
            },
            Self::SolarOrbit => GalacticPresetSpec {
                id: "solar_orbit".into(),
                name: "Sun Thin-Disk Epicyclic Orbit".into(),
                population: "Thin Disk".into(),
                description:
                    "Near-circular prograde thin-disk epicyclic orbit at R0 = 8.2 kpc with a 220 Myr Galactic year and mild vertical oscillations."
                        .into(),
                x0_kpc: R_SUN_KPC,
                y0_kpc: 0.0,
                z0_kpc: Z_SUN_KPC,
                vx0_kms: -11.1,
                vy0_kms: 243.9,
                vz0_kms: 7.25,
                m_prog_msun: 1.0e4,
                default_t_gyr: 1.5,
                reference: "GRAVITY (2019); Schoenrich et al. (2010)".into(),
            },
        }
    }
}

/// Metadata and default 6D initial conditions for a Galactic progenitor preset.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalacticPresetSpec {
    pub id: String,
    pub name: String,
    pub population: String,
    pub description: String,
    pub x0_kpc: f64,
    pub y0_kpc: f64,
    pub z0_kpc: f64,
    pub vx0_kms: f64,
    pub vy0_kms: f64,
    pub vz0_kms: f64,
    pub m_prog_msun: f64,
    pub default_t_gyr: f64,
    pub reference: String,
}

/// 3-component axisymmetric Milky Way gravitational potential
/// (Miyamoto-Nagai disk + Hernquist bulge + flattened NFW halo).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct MilkyWayPotential {
    pub m_disk_msun: f64,
    pub a_disk_kpc: f64,
    pub b_disk_kpc: f64,
    pub m_bulge_msun: f64,
    pub a_bulge_kpc: f64,
    pub m_vir_halo_msun: f64,
    pub r_s_halo_kpc: f64,
    pub q_z_halo: f64,
}

impl Default for MilkyWayPotential {
    fn default() -> Self {
        Self {
            m_disk_msun: DEFAULT_M_DISK_MSUN,
            a_disk_kpc: DEFAULT_A_DISK_KPC,
            b_disk_kpc: DEFAULT_B_DISK_KPC,
            m_bulge_msun: DEFAULT_M_BULGE_MSUN,
            a_bulge_kpc: DEFAULT_A_BULGE_KPC,
            m_vir_halo_msun: DEFAULT_M_VIR_HALO_MSUN,
            r_s_halo_kpc: DEFAULT_R_S_HALO_KPC,
            q_z_halo: DEFAULT_Q_Z_HALO,
        }
    }
}

impl MilkyWayPotential {
    /// Sanitize all parameters into physically valid positive bounds.
    pub fn sanitized(self) -> Self {
        let def = Self::default();
        let sanitize = |v: f64, fallback: f64, lo: f64, hi: f64| -> f64 {
            if v.is_finite() {
                v.clamp(lo, hi)
            } else {
                fallback
            }
        };
        Self {
            m_disk_msun: sanitize(self.m_disk_msun, def.m_disk_msun, 1.0e10, 2.0e11),
            a_disk_kpc: sanitize(self.a_disk_kpc, def.a_disk_kpc, 1.0, 8.0),
            b_disk_kpc: sanitize(self.b_disk_kpc, def.b_disk_kpc, 0.08, 1.5),
            m_bulge_msun: sanitize(self.m_bulge_msun, def.m_bulge_msun, 5.0e8, 3.0e10),
            a_bulge_kpc: sanitize(self.a_bulge_kpc, def.a_bulge_kpc, 0.15, 3.0),
            m_vir_halo_msun: sanitize(self.m_vir_halo_msun, def.m_vir_halo_msun, 3.0e11, 3.0e12),
            r_s_halo_kpc: sanitize(self.r_s_halo_kpc, def.r_s_halo_kpc, 6.0, 40.0),
            q_z_halo: sanitize(self.q_z_halo, def.q_z_halo, 0.6, 1.4),
        }
    }

    /// Virial radius `r_200c` (kpc) from `M_vir` at `z = 0`.
    #[inline]
    pub fn r_vir_kpc(&self) -> f64 {
        let factor = (4.0 * PI / 3.0) * 200.0 * RHO_CRIT_Z0_MSUN_KPC3;
        (self.m_vir_halo_msun / factor).cbrt()
    }

    /// NFW scale mass `M_h = M_vir / [ln(1 + c) - c / (1 + c)]` where `c = r_vir / r_s`.
    #[inline]
    pub fn nfw_scale_mass_msun(&self) -> f64 {
        let c = (self.r_vir_kpc() / self.r_s_halo_kpc).max(1.0);
        let g_c = crate::profiles::nfw_mass_fn(c);
        self.m_vir_halo_msun / g_c.max(1e-6)
    }

    /// Miyamoto-Nagai disk potential Phi_d(R, z) in (km/s)^2.
    #[inline]
    pub fn phi_disk(&self, r_cyl: f64, z: f64) -> f64 {
        if !r_cyl.is_finite() || !z.is_finite() {
            return 0.0;
        }
        let b_z = (z * z + self.b_disk_kpc * self.b_disk_kpc).sqrt();
        let d = (r_cyl * r_cyl + (self.a_disk_kpc + b_z).powi(2)).sqrt();
        if !d.is_finite() || d <= 0.0 {
            return 0.0;
        }
        -G_GALDYN * self.m_disk_msun / d
    }

    /// Hernquist bulge potential Phi_b(r) in (km/s)^2.
    #[inline]
    pub fn phi_bulge(&self, r: f64) -> f64 {
        if !r.is_finite() {
            return 0.0;
        }
        let denom = r.abs() + self.a_bulge_kpc;
        if !denom.is_finite() || denom <= 0.0 {
            return 0.0;
        }
        -G_GALDYN * self.m_bulge_msun / denom
    }

    /// Flattened NFW halo potential Phi_h(R, z) in (km/s)^2.
    #[inline]
    pub fn phi_halo(&self, r_cyl: f64, z: f64) -> f64 {
        if !r_cyl.is_finite() || !z.is_finite() {
            return 0.0;
        }
        let m_h = self.nfw_scale_mass_msun();
        let z_scaled = z / self.q_z_halo;
        let m = (r_cyl * r_cyl + z_scaled * z_scaled).sqrt();
        let u = m / self.r_s_halo_kpc;
        if !u.is_finite() {
            return 0.0;
        }
        let factor = if u < 1e-6 {
            1.0 - 0.5 * u + (u * u) / 3.0
        } else {
            u.ln_1p() / u
        };
        -(G_GALDYN * m_h / self.r_s_halo_kpc) * factor
    }

    /// Total gravitational potential Phi(x, y, z) in (km/s)^2.
    #[inline]
    pub fn potential(&self, pos: [f64; 3]) -> f64 {
        let r_cyl = (pos[0] * pos[0] + pos[1] * pos[1]).sqrt();
        let r = (r_cyl * r_cyl + pos[2] * pos[2]).sqrt();
        self.phi_disk(r_cyl, pos[2]) + self.phi_bulge(r) + self.phi_halo(r_cyl, pos[2])
    }

    /// Exact analytical acceleration `a = -grad Phi(x, y, z)` in `(km/s)^2 / kpc`.
    #[inline]
    pub fn acceleration(&self, pos: [f64; 3]) -> [f64; 3] {
        PreparedPotential::new(self).acceleration(pos)
    }

    /// Decomposed circular speed components `(v_total, v_disk, v_bulge, v_halo)` in km/s at midplane radius `r_kpc`.
    pub fn circular_velocity_components(&self, r_kpc: f64) -> (f64, f64, f64, f64) {
        if !r_kpc.is_finite() {
            return (0.0, 0.0, 0.0, 0.0);
        }
        let r = r_kpc.max(1e-3);
        let a_plus_b = self.a_disk_kpc + self.b_disk_kpc;
        let d2 = r * r + a_plus_b * a_plus_b;
        let d3 = d2 * d2.sqrt();
        let vc2_disk = if d3.is_finite() && d3 > 0.0 {
            let v = G_GALDYN * self.m_disk_msun * r * r / d3;
            if v.is_finite() { v } else { 0.0 }
        } else {
            0.0
        };

        let r_plus_a = r + self.a_bulge_kpc;
        let rpa2 = r_plus_a * r_plus_a;
        let vc2_bulge = if rpa2.is_finite() && rpa2 > 0.0 {
            let v = G_GALDYN * self.m_bulge_msun * r / rpa2;
            if v.is_finite() { v } else { 0.0 }
        } else {
            0.0
        };

        let m_h = self.nfw_scale_mass_msun();
        let u = r / self.r_s_halo_kpc;
        let g_u = crate::profiles::nfw_mass_fn(u);
        let vc2_halo_raw = G_GALDYN * m_h * g_u / r;
        let vc2_halo = if vc2_halo_raw.is_finite() {
            vc2_halo_raw
        } else {
            0.0
        };

        let vc2_tot = (vc2_disk + vc2_bulge + vc2_halo).max(0.0);
        (
            vc2_tot.sqrt(),
            vc2_disk.max(0.0).sqrt(),
            vc2_bulge.max(0.0).sqrt(),
            vc2_halo.max(0.0).sqrt(),
        )
    }

    /// Total midplane circular velocity `v_c(R)` in km/s.
    #[inline]
    pub fn v_circ_kms(&self, r_kpc: f64) -> f64 {
        self.circular_velocity_components(r_kpc).0
    }

    /// Specific total mechanical energy `E = 0.5 |v|^2 + Phi(x)` in (km/s)^2.
    #[inline]
    pub fn specific_energy(&self, pos: [f64; 3], vel: [f64; 3]) -> f64 {
        let ke = 0.5 * (vel[0] * vel[0] + vel[1] * vel[1] + vel[2] * vel[2]);
        ke + self.potential(pos)
    }

    /// Local escape speed `v_esc(R, z) = sqrt(-2 Phi(R, z))` in km/s.
    #[inline]
    pub fn escape_velocity_kms(&self, pos: [f64; 3]) -> f64 {
        let phi = self.potential(pos);
        (-2.0 * phi).max(0.0).sqrt()
    }
}

/// Precomputed potential constants hoisting `nfw_scale_mass_msun()` (and `ln(1+c)`),
/// `G * M`, `b_disk^2`, `(a_disk + b_disk)^2`, `1 / q_z`, `1 / q_z^2`, and `1 / r_s`
/// out of hot Yoshida4 force, energy, rotation-curve, and Lindblad-boundary loops.
#[derive(Debug, Clone, Copy)]
struct PreparedPotential {
    a_disk_kpc: f64,
    b_disk_sq: f64,
    a_plus_b_disk_sq: f64,
    gm_disk: f64,
    a_bulge_kpc: f64,
    gm_bulge: f64,
    gm_halo: f64,
    gm_halo_over_rs: f64,
    gm_halo_over_rs3: f64,
    inv_rs_halo: f64,
    inv_qz: f64,
    inv_qz2: f64,
}

impl PreparedPotential {
    #[inline]
    fn new(pot: &MilkyWayPotential) -> Self {
        let m_h = pot.nfw_scale_mass_msun();
        let gm_halo = G_GALDYN * m_h;
        let rs = pot.r_s_halo_kpc;
        let inv_rs_halo = 1.0 / rs;
        let inv_qz = 1.0 / pot.q_z_halo;
        let a_plus_b = pot.a_disk_kpc + pot.b_disk_kpc;
        Self {
            a_disk_kpc: pot.a_disk_kpc,
            b_disk_sq: pot.b_disk_kpc * pot.b_disk_kpc,
            a_plus_b_disk_sq: a_plus_b * a_plus_b,
            gm_disk: G_GALDYN * pot.m_disk_msun,
            a_bulge_kpc: pot.a_bulge_kpc,
            gm_bulge: G_GALDYN * pot.m_bulge_msun,
            gm_halo,
            gm_halo_over_rs: gm_halo * inv_rs_halo,
            gm_halo_over_rs3: gm_halo / (rs * rs * rs),
            inv_rs_halo,
            inv_qz,
            inv_qz2: inv_qz * inv_qz,
        }
    }

    #[inline]
    fn potential_from_radii(&self, r_cyl: f64, r_sph: f64, z: f64) -> f64 {
        if !r_cyl.is_finite() || !r_sph.is_finite() || !z.is_finite() {
            return 0.0;
        }
        let r2_cyl = r_cyl * r_cyl;
        let b_z = (z * z + self.b_disk_sq).sqrt();
        let a_plus_bz = self.a_disk_kpc + b_z;
        let d_disk = (r2_cyl + a_plus_bz * a_plus_bz).sqrt();
        let phi_disk = if d_disk.is_finite() && d_disk > 0.0 {
            -self.gm_disk / d_disk
        } else {
            0.0
        };
        let phi_bulge = -self.gm_bulge / (r_sph.abs() + self.a_bulge_kpc);
        let z_scaled = z * self.inv_qz;
        let m = (r2_cyl + z_scaled * z_scaled).sqrt();
        let u = m * self.inv_rs_halo;
        let phi_halo = if !u.is_finite() {
            0.0
        } else {
            let factor = if u < 1e-6 {
                1.0 - 0.5 * u + (u * u) / 3.0
            } else {
                u.ln_1p() / u
            };
            -self.gm_halo_over_rs * factor
        };
        phi_disk + phi_bulge + phi_halo
    }

    #[inline]
    fn potential(&self, pos: [f64; 3]) -> f64 {
        let r2_cyl = pos[0] * pos[0] + pos[1] * pos[1];
        let r_cyl = r2_cyl.sqrt();
        let r_sph = (r2_cyl + pos[2] * pos[2]).sqrt();
        self.potential_from_radii(r_cyl, r_sph, pos[2])
    }

    #[inline]
    fn specific_energy(&self, pos: [f64; 3], vel: [f64; 3]) -> f64 {
        let ke = 0.5 * (vel[0] * vel[0] + vel[1] * vel[1] + vel[2] * vel[2]);
        ke + self.potential(pos)
    }

    #[inline]
    fn specific_energy_from_radii(&self, r_cyl: f64, r_sph: f64, z: f64, vel: [f64; 3]) -> f64 {
        let ke = 0.5 * (vel[0] * vel[0] + vel[1] * vel[1] + vel[2] * vel[2]);
        ke + self.potential_from_radii(r_cyl, r_sph, z)
    }

    #[inline]
    fn circular_velocity_components(&self, r_kpc: f64) -> (f64, f64, f64, f64) {
        if !r_kpc.is_finite() {
            return (0.0, 0.0, 0.0, 0.0);
        }
        let r = r_kpc.max(1e-3);
        let r2 = r * r;
        let d2 = r2 + self.a_plus_b_disk_sq;
        let d3 = d2 * d2.sqrt();
        let vc2_disk = if d3.is_finite() && d3 > 0.0 {
            let v = self.gm_disk * r2 / d3;
            if v.is_finite() { v } else { 0.0 }
        } else {
            0.0
        };

        let r_plus_a = r + self.a_bulge_kpc;
        let rpa2 = r_plus_a * r_plus_a;
        let vc2_bulge = if rpa2.is_finite() && rpa2 > 0.0 {
            let v = self.gm_bulge * r / rpa2;
            if v.is_finite() { v } else { 0.0 }
        } else {
            0.0
        };

        let u = r * self.inv_rs_halo;
        let g_u = crate::profiles::nfw_mass_fn(u);
        let vc2_halo_raw = self.gm_halo * g_u / r;
        let vc2_halo = if vc2_halo_raw.is_finite() {
            vc2_halo_raw
        } else {
            0.0
        };

        let vc2_tot = (vc2_disk + vc2_bulge + vc2_halo).max(0.0);
        (
            vc2_tot.sqrt(),
            vc2_disk.max(0.0).sqrt(),
            vc2_bulge.max(0.0).sqrt(),
            vc2_halo.max(0.0).sqrt(),
        )
    }

    #[inline]
    fn v_circ_kms(&self, r_kpc: f64) -> f64 {
        self.circular_velocity_components(r_kpc).0
    }

    #[inline]
    fn acceleration(&self, pos: [f64; 3]) -> [f64; 3] {
        let [x, y, z] = pos;
        let r2_cyl = x * x + y * y;
        let r2 = r2_cyl + z * z;

        // 1. Miyamoto-Nagai disk
        let b_z = (z * z + self.b_disk_sq).sqrt();
        let a_plus_b = self.a_disk_kpc + b_z;
        let d2 = r2_cyl + a_plus_b * a_plus_b;
        let d3 = d2 * d2.sqrt();
        let disk_pref = -self.gm_disk / d3;
        let ax_d = disk_pref * x;
        let ay_d = disk_pref * y;
        let az_d = disk_pref * z * (a_plus_b / b_z);

        // 2. Hernquist bulge (softened only below 1e-8 kpc to prevent 0/0 at exact origin)
        let r = (r2 + 1e-16).sqrt();
        let r_plus_a = r + self.a_bulge_kpc;
        let bulge_pref = -self.gm_bulge / (r * r_plus_a * r_plus_a);
        let ax_b = bulge_pref * x;
        let ay_b = bulge_pref * y;
        let az_b = bulge_pref * z;

        // 3. Flattened NFW halo
        let m2 = r2_cyl + z * z * self.inv_qz2;
        let m = (m2 + 1e-14).sqrt();
        let u = m * self.inv_rs_halo;
        let halo_pref = if u < 1e-3 {
            let g_over_u3 =
                0.5 / u.max(1e-8) - (2.0 / 3.0) + u * (0.75 + u * (-0.8 + u * (5.0 / 6.0)));
            -self.gm_halo_over_rs3 * g_over_u3
        } else {
            let g_u = crate::profiles::nfw_mass_fn(u);
            -(self.gm_halo / (m * m * m)) * g_u
        };
        let ax_h = halo_pref * x;
        let ay_h = halo_pref * y;
        let az_h = halo_pref * z * self.inv_qz2;

        [ax_d + ax_b + ax_h, ay_d + ay_b + ay_h, az_d + az_b + az_h]
    }
}

/// Precomputed drift/kick coefficients for a fixed-step 4th-order symplectic Yoshida (1990) step.
#[derive(Clone, Copy)]
struct Yoshida4Stepper {
    c: [f64; 4],
    d: [f64; 3],
}

impl Yoshida4Stepper {
    #[inline]
    fn new(dt_gyr: f64) -> Self {
        let dtau = dt_gyr * KMS_TO_KPC_PER_GYR;
        Self {
            c: [
                YOSHIDA_C[0] * dtau,
                YOSHIDA_C[1] * dtau,
                YOSHIDA_C[2] * dtau,
                YOSHIDA_C[3] * dtau,
            ],
            d: [
                YOSHIDA_D[0] * dtau,
                YOSHIDA_D[1] * dtau,
                YOSHIDA_D[2] * dtau,
            ],
        }
    }

    #[inline]
    fn step(&self, prep: &PreparedPotential, pos: &mut [f64; 3], vel: &mut [f64; 3]) {
        // Drift 1
        pos[0] += self.c[0] * vel[0];
        pos[1] += self.c[0] * vel[1];
        pos[2] += self.c[0] * vel[2];

        // Kick 1
        let a1 = prep.acceleration(*pos);
        vel[0] += self.d[0] * a1[0];
        vel[1] += self.d[0] * a1[1];
        vel[2] += self.d[0] * a1[2];

        // Drift 2
        pos[0] += self.c[1] * vel[0];
        pos[1] += self.c[1] * vel[1];
        pos[2] += self.c[1] * vel[2];

        // Kick 2
        let a2 = prep.acceleration(*pos);
        vel[0] += self.d[1] * a2[0];
        vel[1] += self.d[1] * a2[1];
        vel[2] += self.d[1] * a2[2];

        // Drift 3
        pos[0] += self.c[2] * vel[0];
        pos[1] += self.c[2] * vel[1];
        pos[2] += self.c[2] * vel[2];

        // Kick 3
        let a3 = prep.acceleration(*pos);
        vel[0] += self.d[2] * a3[0];
        vel[1] += self.d[2] * a3[1];
        vel[2] += self.d[2] * a3[2];

        // Drift 4
        pos[0] += self.c[3] * vel[0];
        pos[1] += self.c[3] * vel[1];
        pos[2] += self.c[3] * vel[2];
    }
}

#[inline]
fn yoshida4_step_prepared(
    prep: &PreparedPotential,
    pos: &mut [f64; 3],
    vel: &mut [f64; 3],
    dt_gyr: f64,
) {
    Yoshida4Stepper::new(dt_gyr).step(prep, pos, vel);
}

/// Perform a single 4th-order symplectic Yoshida (1990) step of duration `dt_gyr` (may be negative).
#[inline]
pub fn yoshida4_step(
    pot: &MilkyWayPotential,
    pos: &mut [f64; 3],
    vel: &mut [f64; 3],
    dt_gyr: f64,
) {
    let prep = PreparedPotential::new(pot);
    yoshida4_step_prepared(&prep, pos, vel, dt_gyr);
}

/// Specific z-component of angular momentum `L_z = x v_y - y v_x` (kpc km/s).
/// Positive for prograde Milky Way disk rotation, negative for retrograde.
#[inline]
pub fn specific_lz(pos: [f64; 3], vel: [f64; 3]) -> f64 {
    pos[0] * vel[1] - pos[1] * vel[0]
}

/// Compute cylindrical kinematics `(r_cyl, v_r, v_phi, v_z)` from Cartesian 6D state.
#[inline]
pub fn cylindrical_kinematics(pos: [f64; 3], vel: [f64; 3]) -> (f64, f64, f64, f64) {
    let r_cyl = (pos[0] * pos[0] + pos[1] * pos[1]).sqrt();
    if r_cyl < 1e-9 {
        return (0.0, (vel[0] * vel[0] + vel[1] * vel[1]).sqrt(), 0.0, vel[2]);
    }
    let v_r = (pos[0] * vel[0] + pos[1] * vel[1]) / r_cyl;
    let v_phi = (pos[0] * vel[1] - pos[1] * vel[0]) / r_cyl;
    (r_cyl, v_r, v_phi, vel[2])
}

/// Convert Galactocentric `(x, y, z)` to Galactic sky coordinates `(l_deg, b_deg, dist_sun_kpc)`.
/// Sun sits at `(R_SUN_KPC, 0, Z_SUN_KPC)` with Galactic Center toward `-X`.
#[inline]
fn galactic_sky_coords(pos: [f64; 3]) -> (f64, f64, f64) {
    let dx = -(pos[0] - R_SUN_KPC);
    let dy = pos[1];
    let dz = pos[2] - Z_SUN_KPC;
    let dist = (dx * dx + dy * dy + dz * dz).sqrt().max(1e-6);
    let mut l_deg = dy.atan2(dx).to_degrees();
    if l_deg < 0.0 {
        l_deg += 360.0;
    }
    let b_deg = (dz / dist).clamp(-1.0, 1.0).asin().to_degrees();
    (l_deg, b_deg, dist)
}

/// Deterministic SplitMix64 PRNG for reproducible tidal-stream particle spray.
struct DetRng {
    state: u64,
}

impl DetRng {
    fn new(seed: u64) -> Self {
        Self {
            state: seed ^ 0x9E37_79B9_7F4A_7C15,
        }
    }

    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn next_f64(&mut self) -> f64 {
        // Uniform in (0, 1)
        let bits = self.next_u64() >> 11;
        ((bits as f64) + 0.5) * (1.0 / ((1u64 << 53) as f64))
    }

    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64().clamp(1e-12, 1.0 - 1e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

/// Request payload for Galactic Dynamics orbit integration & tidal stream synthesis.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalacticDynamicsRequest {
    pub preset: GalacticPreset,
    pub x0_kpc: Option<f64>,
    pub y0_kpc: Option<f64>,
    pub z0_kpc: Option<f64>,
    pub vx0_kms: Option<f64>,
    pub vy0_kms: Option<f64>,
    pub vz0_kms: Option<f64>,
    pub t_gyr: Option<f64>,
    pub halo_qz: Option<f64>,
    pub m_vir_1e12: Option<f64>,
    pub m_disk_1e10: Option<f64>,
    pub m_prog_msun: Option<f64>,
    pub n_stream_pairs: Option<usize>,
}

impl Default for GalacticDynamicsRequest {
    fn default() -> Self {
        Self {
            preset: GalacticPreset::Gd1Stream,
            x0_kpc: None,
            y0_kpc: None,
            z0_kpc: None,
            vx0_kms: None,
            vy0_kms: None,
            vz0_kms: None,
            t_gyr: None,
            halo_qz: None,
            m_vir_1e12: None,
            m_disk_1e10: None,
            m_prog_msun: None,
            n_stream_pairs: None,
        }
    }
}

/// A sampled point along the 3D Galactocentric orbit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrbitPoint {
    pub t_gyr: f64,
    pub x_kpc: f64,
    pub y_kpc: f64,
    pub z_kpc: f64,
    pub r_cyl_kpc: f64,
    pub r_sph_kpc: f64,
    pub vx_kms: f64,
    pub vy_kms: f64,
    pub vz_kms: f64,
    pub energy_kms2: f64,
    pub lz_kpc_kms: f64,
    pub rel_energy_err: f64,
}

/// A tidal stellar stream star released via Fardal+15 Lagrange-point spray.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TidalStreamParticle {
    pub x_kpc: f64,
    pub y_kpc: f64,
    pub z_kpc: f64,
    pub r_cyl_kpc: f64,
    pub vx_kms: f64,
    pub vy_kms: f64,
    pub vz_kms: f64,
    /// `"leading"` (inner L1) or `"trailing"` (outer L2).
    pub arm: String,
    pub strip_age_gyr: f64,
    pub gal_l_deg: f64,
    pub gal_b_deg: f64,
    pub dist_sun_kpc: f64,
}

/// Decomposed Milky Way rotation curve point at cylindrical radius `r_kpc`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RotationCurveSample {
    pub r_kpc: f64,
    pub v_total_kms: f64,
    pub v_disk_kms: f64,
    pub v_bulge_kms: f64,
    pub v_halo_kms: f64,
}

/// Observational Milky Way rotation curve measurement (Eilers et al. 2019, ApJ 871, 120).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EilersObsPoint {
    pub r_kpc: f64,
    pub v_circ_kms: f64,
    pub v_err_kms: f64,
}

/// Circular orbit lower energy envelope `E_circ(L_z)` in the Lindblad diagram.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LindbladBoundaryPoint {
    pub lz_kpc_kms: f64,
    pub energy_kms2: f64,
    pub r_circ_kpc: f64,
}

/// Curated Gaia DR3 Milky Way cluster / stream / substructure benchmark.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GaiaHaloBenchmark {
    pub id: String,
    pub name: String,
    pub category: String,
    pub preset_id: Option<String>,
    pub x0_kpc: f64,
    pub y0_kpc: f64,
    pub z0_kpc: f64,
    pub vx0_kms: f64,
    pub vy0_kms: f64,
    pub vz0_kms: f64,
    pub r_peri_kpc: f64,
    pub r_apo_kpc: f64,
    pub eccentricity: f64,
    pub z_max_kpc: f64,
    pub energy_kms2: f64,
    pub lz_kpc_kms: f64,
    pub v_phi_kms: f64,
    pub v_perp_kms: f64,
    pub m_prog_msun: f64,
    pub reference: String,
}

/// ADS BibTeX citation entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalacticBibtexRef {
    pub key: String,
    pub citation: String,
    pub bibtex: String,
}

/// Orbital integrals, actions, periods, and symplectic conservation metrics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrbitDiagnostics {
    pub r_peri_kpc: f64,
    pub r_apo_kpc: f64,
    pub eccentricity: f64,
    pub z_max_kpc: f64,
    pub t_radial_gyr: f64,
    pub t_azimuthal_gyr: f64,
    pub energy_kms2: f64,
    pub lz_kpc_kms: f64,
    pub j_r_kpc_kms: f64,
    pub j_z_kpc_kms: f64,
    pub v_r0_kms: f64,
    pub v_phi0_kms: f64,
    pub v_z0_kms: f64,
    pub v_perp0_kms: f64,
    pub is_retrograde: bool,
    pub is_bound: bool,
    pub max_rel_energy_err: f64,
    pub max_abs_lz_err: f64,
    pub vc_solar_kms: f64,
    pub v_esc_solar_kms: f64,
    pub tidal_radius_now_kpc: f64,
    pub n_integration_steps: usize,
    pub dt_gyr: f64,
}

/// Complete response from `integrate_galactic_orbit`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalacticDynamicsResult {
    pub preset_id: String,
    pub preset_name: String,
    pub population: String,
    pub potential: MilkyWayPotential,
    pub t_gyr: f64,
    pub m_prog_msun: f64,
    pub initial_pos_kpc: [f64; 3],
    pub initial_vel_kms: [f64; 3],
    pub diagnostics: OrbitDiagnostics,
    pub orbit_points: Vec<OrbitPoint>,
    pub stream_particles: Vec<TidalStreamParticle>,
    pub rotation_curve: Vec<RotationCurveSample>,
    pub eilers19_obs: Vec<EilersObsPoint>,
    pub lindblad_boundary: Vec<LindbladBoundaryPoint>,
    pub gaia_benchmarks: Vec<GaiaHaloBenchmark>,
    pub elapsed_ms: f64,
}

/// Benchmarks bundle returned by `GET /api/galactic-dynamics/benchmarks`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalacticBenchmarksBundle {
    pub presets: Vec<GalacticPresetSpec>,
    pub gaia_benchmarks: Vec<GaiaHaloBenchmark>,
    pub eilers19_obs: Vec<EilersObsPoint>,
    pub default_potential: MilkyWayPotential,
    pub default_vc_solar_kms: f64,
    pub bibtex_refs: Vec<GalacticBibtexRef>,
}

/// Eilers et al. (2019, ApJ 871, 120) Milky Way circular velocity measurements from Gaia DR2 + APOGEE.
pub fn eilers19_rotation_curve() -> Vec<EilersObsPoint> {
    vec![
        EilersObsPoint { r_kpc: 5.27, v_circ_kms: 226.8, v_err_kms: 3.1 },
        EilersObsPoint { r_kpc: 6.26, v_circ_kms: 229.1, v_err_kms: 2.4 },
        EilersObsPoint { r_kpc: 7.26, v_circ_kms: 229.6, v_err_kms: 1.9 },
        EilersObsPoint { r_kpc: 8.12, v_circ_kms: 229.0, v_err_kms: 1.6 },
        EilersObsPoint { r_kpc: 9.25, v_circ_kms: 228.4, v_err_kms: 1.8 },
        EilersObsPoint { r_kpc: 10.25, v_circ_kms: 227.3, v_err_kms: 2.1 },
        EilersObsPoint { r_kpc: 11.24, v_circ_kms: 225.7, v_err_kms: 2.4 },
        EilersObsPoint { r_kpc: 12.24, v_circ_kms: 223.9, v_err_kms: 2.6 },
        EilersObsPoint { r_kpc: 13.74, v_circ_kms: 221.6, v_err_kms: 2.9 },
        EilersObsPoint { r_kpc: 15.74, v_circ_kms: 218.5, v_err_kms: 3.4 },
        EilersObsPoint { r_kpc: 17.75, v_circ_kms: 215.2, v_err_kms: 4.1 },
        EilersObsPoint { r_kpc: 19.76, v_circ_kms: 212.1, v_err_kms: 5.0 },
        EilersObsPoint { r_kpc: 22.25, v_circ_kms: 207.8, v_err_kms: 6.2 },
        EilersObsPoint { r_kpc: 24.80, v_circ_kms: 203.9, v_err_kms: 7.8 },
    ]
}

/// Build the decomposed Milky Way rotation curve over R in [0.5, 35] kpc.
pub fn build_rotation_curve(pot: &MilkyWayPotential) -> Vec<RotationCurveSample> {
    let prep = PreparedPotential::new(pot);
    build_rotation_curve_prepared(&prep)
}

fn build_rotation_curve_prepared(prep: &PreparedPotential) -> Vec<RotationCurveSample> {
    let n = 70usize;
    let r_min = 0.5_f64;
    let r_max = 35.0_f64;
    let dr = (r_max - r_min) / (n - 1) as f64;
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let r_kpc = r_min + dr * (i as f64);
        let (v_total_kms, v_disk_kms, v_bulge_kms, v_halo_kms) =
            prep.circular_velocity_components(r_kpc);
        out.push(RotationCurveSample {
            r_kpc,
            v_total_kms,
            v_disk_kms,
            v_bulge_kms,
            v_halo_kms,
        });
    }
    out
}

/// Build the circular-orbit energy lower boundary `E_circ(L_z)` for both retrograde and prograde orbits.
pub fn build_lindblad_boundary(pot: &MilkyWayPotential) -> Vec<LindbladBoundaryPoint> {
    let prep = PreparedPotential::new(pot);
    build_lindblad_boundary_prepared(&prep)
}

fn build_lindblad_boundary_prepared(prep: &PreparedPotential) -> Vec<LindbladBoundaryPoint> {
    let half_n = 40usize;
    let r_min = 0.35_f64;
    let r_max = 48.0_f64;
    let r_step = (r_max / r_min).powf(1.0 / (half_n - 1) as f64);
    let mut pos_branch = Vec::with_capacity(half_n);
    let mut r = r_min;
    for i in 0..half_n {
        if i == half_n - 1 {
            r = r_max;
        }
        let vc = prep.v_circ_kms(r);
        let lz = r * vc;
        let e = 0.5 * vc * vc + prep.potential_from_radii(r, r, 0.0);
        pos_branch.push(LindbladBoundaryPoint {
            lz_kpc_kms: lz,
            energy_kms2: e,
            r_circ_kpc: r,
        });
        r *= r_step;
    }
    let mut out = Vec::with_capacity(half_n * 2);
    for pt in pos_branch.iter().rev() {
        out.push(LindbladBoundaryPoint {
            lz_kpc_kms: -pt.lz_kpc_kms,
            energy_kms2: pt.energy_kms2,
            r_circ_kpc: pt.r_circ_kpc,
        });
    }
    out.extend(pos_branch);
    out
}

struct RawBenchmarkDef {
    id: &'static str,
    name: &'static str,
    category: &'static str,
    preset_id: Option<&'static str>,
    pos: [f64; 3],
    vel: [f64; 3],
    m_prog_msun: f64,
    reference: &'static str,
}

const RAW_GAIA_BENCHMARKS: [RawBenchmarkDef; 12] = [
    RawBenchmarkDef {
        id: "sun",
        name: "Sun (Thin Disk)",
        category: "Thin Disk",
        preset_id: Some("solar_orbit"),
        pos: [8.2, 0.0, 0.0208],
        vel: [-11.1, 243.9, 7.25],
        m_prog_msun: 1.0e4,
        reference: "GRAVITY (2019); Schoenrich+10",
    },
    RawBenchmarkDef {
        id: "thick_disk",
        name: "Thick Disk (Solar Nbh)",
        category: "Thick Disk",
        preset_id: None,
        pos: [8.2, 0.0, 0.85],
        vel: [42.0, 185.0, 38.0],
        m_prog_msun: 1.0e4,
        reference: "Bensby et al. (2014)",
    },
    RawBenchmarkDef {
        id: "omega_cen",
        name: "Omega Centauri (NGC 5139)",
        category: "Globular Cluster",
        preset_id: None,
        pos: [6.4, -3.9, 1.4],
        vel: [85.0, -78.0, -82.0],
        m_prog_msun: 4.0e6,
        reference: "Vasiliev & Baumgardt (2021)",
    },
    RawBenchmarkDef {
        id: "palomar_5",
        name: "Palomar 5",
        category: "Globular Cluster",
        preset_id: Some("palomar5_stream"),
        pos: [8.2, 0.2, 16.5],
        vel: [-48.0, 175.0, -22.0],
        m_prog_msun: 5.0e4,
        reference: "Odenkirchen+03; Gaia DR3",
    },
    RawBenchmarkDef {
        id: "47_tuc",
        name: "47 Tucanae (NGC 104)",
        category: "Globular Cluster",
        preset_id: None,
        pos: [6.3, -2.5, -3.1],
        vel: [-65.0, 172.0, 46.0],
        m_prog_msun: 1.0e6,
        reference: "Vasiliev & Baumgardt (2021)",
    },
    RawBenchmarkDef {
        id: "m92",
        name: "M92 (NGC 6341)",
        category: "Globular Cluster",
        preset_id: None,
        pos: [6.8, 6.2, 4.7],
        vel: [-120.0, 28.0, 88.0],
        m_prog_msun: 3.3e5,
        reference: "Baumgardt et al. (2019)",
    },
    RawBenchmarkDef {
        id: "gd1",
        name: "GD-1 Cold Stream",
        category: "Cold Stream",
        preset_id: Some("gd1_stream"),
        pos: [14.2, 0.0, 5.5],
        vel: [45.0, -215.0, 105.0],
        m_prog_msun: 2.0e4,
        reference: "Price-Whelan & Bonaca (2018)",
    },
    RawBenchmarkDef {
        id: "sgr",
        name: "Sagittarius Dwarf",
        category: "Accreted Halo",
        preset_id: Some("sgr_dwarf"),
        pos: [-17.5, 2.5, -6.5],
        vel: [215.0, -38.0, 205.0],
        m_prog_msun: 3.0e8,
        reference: "Vasiliev et al. (2021)",
    },
    RawBenchmarkDef {
        id: "orphan_chenab",
        name: "Orphan-Chenab Stream",
        category: "Cold Stream",
        preset_id: None,
        pos: [16.5, -6.0, 14.0],
        vel: [110.0, 155.0, 135.0],
        m_prog_msun: 1.0e7,
        reference: "Koposov et al. (2019)",
    },
    RawBenchmarkDef {
        id: "gse",
        name: "Gaia-Enceladus (GSE)",
        category: "Accreted Halo",
        preset_id: Some("gse_sausage"),
        pos: [9.0, 0.0, 2.5],
        vel: [275.0, 18.0, 72.0],
        m_prog_msun: 1.0e9,
        reference: "Helmi et al. (2018)",
    },
    RawBenchmarkDef {
        id: "sequoia",
        name: "Sequoia Merger",
        category: "Accreted Halo",
        preset_id: None,
        pos: [10.5, 1.5, 3.2],
        vel: [140.0, -245.0, 95.0],
        m_prog_msun: 5.0e7,
        reference: "Myeong et al. (2019)",
    },
    RawBenchmarkDef {
        id: "helmi_stream",
        name: "Helmi Stream",
        category: "Accreted Halo",
        preset_id: None,
        pos: [8.4, 0.8, 1.6],
        vel: [32.0, 158.0, -210.0],
        m_prog_msun: 1.0e8,
        reference: "Helmi et al. (1999); Koppelman+19",
    },
];

/// Fast orbital envelope estimate `(r_peri, r_apo, e, z_max)` for benchmark catalog rows.
fn quick_orbit_summary(
    prep: &PreparedPotential,
    pos0: [f64; 3],
    vel0: [f64; 3],
) -> (f64, f64, f64, f64) {
    let mut pos = pos0;
    let mut vel = vel0;
    let stepper = Yoshida4Stepper::new(0.002);
    let steps = 1000usize; // 2.0 Gyr
    let r2_0 = pos[0] * pos[0] + pos[1] * pos[1] + pos[2] * pos[2];
    let mut r2_peri = r2_0;
    let mut r2_apo = r2_0;
    let mut z_max = pos[2].abs();
    for _ in 0..steps {
        stepper.step(prep, &mut pos, &mut vel);
        let r2 = pos[0] * pos[0] + pos[1] * pos[1] + pos[2] * pos[2];
        if r2 < r2_peri {
            r2_peri = r2;
        }
        if r2 > r2_apo {
            r2_apo = r2;
        }
        let za = pos[2].abs();
        if za > z_max {
            z_max = za;
        }
    }
    let r_peri = r2_peri.sqrt();
    let r_apo = r2_apo.sqrt();
    let ecc = if r_apo + r_peri > 1e-9 {
        (r_apo - r_peri) / (r_apo + r_peri)
    } else {
        0.0
    };
    (r_peri, r_apo, ecc, z_max)
}

fn compute_gaia_benchmarks_uncached(pot: &MilkyWayPotential) -> Vec<GaiaHaloBenchmark> {
    let prep = PreparedPotential::new(pot);
    RAW_GAIA_BENCHMARKS
        .iter()
        .map(|b| {
            let energy_kms2 = prep.specific_energy(b.pos, b.vel);
            let lz_kpc_kms = specific_lz(b.pos, b.vel);
            let (_r_cyl, v_r, v_phi, v_z) = cylindrical_kinematics(b.pos, b.vel);
            let v_perp_kms = (v_r * v_r + v_z * v_z).sqrt();
            let (r_peri_kpc, r_apo_kpc, eccentricity, z_max_kpc) =
                quick_orbit_summary(&prep, b.pos, b.vel);
            GaiaHaloBenchmark {
                id: b.id.into(),
                name: b.name.into(),
                category: b.category.into(),
                preset_id: b.preset_id.map(str::to_string),
                x0_kpc: b.pos[0],
                y0_kpc: b.pos[1],
                z0_kpc: b.pos[2],
                vx0_kms: b.vel[0],
                vy0_kms: b.vel[1],
                vz0_kms: b.vel[2],
                r_peri_kpc,
                r_apo_kpc,
                eccentricity,
                z_max_kpc,
                energy_kms2,
                lz_kpc_kms,
                v_phi_kms: v_phi,
                v_perp_kms,
                m_prog_msun: b.m_prog_msun,
                reference: b.reference.into(),
            }
        })
        .collect()
}

/// Evaluate all 12 curated Gaia DR3 halo/cluster benchmarks in the specified Milky Way potential.
/// Cached via `OnceLock` when called with the default `MilkyWayPotential`.
pub fn compute_gaia_benchmarks(pot: &MilkyWayPotential) -> Vec<GaiaHaloBenchmark> {
    static DEFAULT_CACHE: OnceLock<Vec<GaiaHaloBenchmark>> = OnceLock::new();
    if *pot == MilkyWayPotential::default() {
        return DEFAULT_CACHE
            .get_or_init(|| compute_gaia_benchmarks_uncached(&MilkyWayPotential::default()))
            .clone();
    }
    compute_gaia_benchmarks_uncached(pot)
}

/// Synthesize Fardal+15 / Chen+25 Lagrange-point tidal stream particles around the progenitor.
fn synthesize_tidal_stream(
    prep: &PreparedPotential,
    pos0: [f64; 3],
    vel0: [f64; 3],
    m_prog_msun: f64,
    stream_age_gyr: f64,
    n_pairs: usize,
    seed: u64,
) -> (Vec<TidalStreamParticle>, f64) {
    let m_prog = m_prog_msun.clamp(1.0e3, 1.0e10);
    let age = stream_age_gyr.clamp(0.4, 5.0);
    let pairs = n_pairs.clamp(20, 120);

    // Current instantaneous tidal radius at present epoch
    let r_now = (pos0[0] * pos0[0] + pos0[1] * pos0[1] + pos0[2] * pos0[2])
        .sqrt()
        .max(0.2);
    let acc_now = prep.acceleration(pos0);
    let a_rad_now = (-(acc_now[0] * pos0[0] + acc_now[1] * pos0[1] + acc_now[2] * pos0[2]) / r_now)
        .max(1.0);
    let m_enc_now = (r_now * r_now * a_rad_now / G_GALDYN).max(1.0e8);
    let tidal_radius_now_kpc = r_now * (m_prog / (3.0 * m_enc_now)).cbrt();

    // Integrate progenitor backward over `age` Gyr
    let dt_back = 0.002;
    let n_back = ((age / dt_back).round() as usize).max(100);
    let dt_eff = age / (n_back as f64);

    let back_stepper = Yoshida4Stepper::new(-dt_eff);
    let mut back_pos = Vec::with_capacity(n_back + 1);
    let mut back_vel = Vec::with_capacity(n_back + 1);
    let mut p = pos0;
    let mut v = vel0;
    back_pos.push(p);
    back_vel.push(v);
    for _ in 0..n_back {
        back_stepper.step(prep, &mut p, &mut v);
        back_pos.push(p);
        back_vel.push(v);
    }

    // Deterministically sample all initial Lagrange-point particle states before parallel integration
    struct StreamInitial {
        sp: [f64; 3],
        sv: [f64; 3],
        strip_step: usize,
        strip_age: f64,
        arm_name: &'static str,
    }

    let mut rng = DetRng::new(seed);
    let mut initials = Vec::with_capacity(pairs * 2);

    for k in 0..pairs {
        // Uniform release fractions in [0.08, 1.0] of stream_age_gyr
        let frac = 0.08 + 0.92 * ((k as f64 + 0.5) / (pairs as f64));
        let strip_step = ((frac * (n_back as f64)).round() as usize).clamp(1, n_back);
        let strip_age = (strip_step as f64) * dt_eff;
        let rp = back_pos[strip_step];
        let vp = back_vel[strip_step];

        let r_mag = (rp[0] * rp[0] + rp[1] * rp[1] + rp[2] * rp[2])
            .sqrt()
            .max(0.2);
        let r_hat = [rp[0] / r_mag, rp[1] / r_mag, rp[2] / r_mag];

        // Angular momentum unit vector n_hat = (r x v) / |r x v|
        let lx = rp[1] * vp[2] - rp[2] * vp[1];
        let ly = rp[2] * vp[0] - rp[0] * vp[2];
        let lz = rp[0] * vp[1] - rp[1] * vp[0];
        let l_mag = (lx * lx + ly * ly + lz * lz).sqrt();
        let n_hat = if l_mag > 1e-6 {
            [lx / l_mag, ly / l_mag, lz / l_mag]
        } else {
            // Fallback orthogonal unit vector for purely radial orbits
            let cand = if r_hat[2].abs() < 0.9 {
                [0.0, 0.0, 1.0]
            } else {
                [1.0, 0.0, 0.0]
            };
            let cx = r_hat[1] * cand[2] - r_hat[2] * cand[1];
            let cy = r_hat[2] * cand[0] - r_hat[0] * cand[2];
            let cz = r_hat[0] * cand[1] - r_hat[1] * cand[0];
            let cm = (cx * cx + cy * cy + cz * cz).sqrt().max(1e-9);
            [cx / cm, cy / cm, cz / cm]
        };
        // Tangential orbital direction phi_hat = n_hat x r_hat
        let phi_hat = [
            n_hat[1] * r_hat[2] - n_hat[2] * r_hat[1],
            n_hat[2] * r_hat[0] - n_hat[0] * r_hat[2],
            n_hat[0] * r_hat[1] - n_hat[1] * r_hat[0],
        ];

        // Instantaneous Jacobi tidal radius and velocity scale at stripping epoch
        let acc = prep.acceleration(rp);
        let a_rad = (-(acc[0] * r_hat[0] + acc[1] * r_hat[1] + acc[2] * r_hat[2])).max(1.0);
        let m_enc = (r_mag * r_mag * a_rad / G_GALDYN).max(1.0e8);
        let r_t = (r_mag * (m_prog / (3.0 * m_enc)).cbrt()).clamp(0.02, 0.22 * r_mag);
        let omega = (l_mag / (r_mag * r_mag)).max(a_rad.sqrt() / r_mag.sqrt() * 0.25);
        let v_t = (omega * r_t).clamp(0.5, 45.0);

        for (arm_name, sign) in [("leading", -1.0_f64), ("trailing", 1.0_f64)] {
            // Fardal+15 parameterized Lagrange-point release offsets
            let dr = sign * r_t * (1.85 + 0.45 * rng.next_normal()).max(0.4);
            let dphi_pos = 0.25 * r_t * rng.next_normal();
            let dz_orb = 0.45 * r_t * rng.next_normal();

            let dv_r = 0.40 * v_t * rng.next_normal();
            // Leading L1 sits deeper in potential -> faster angular drift ahead of progenitor
            let dv_phi = -sign * v_t * (0.28 + 0.32 * rng.next_normal());
            let dv_z = 0.45 * v_t * rng.next_normal();

            let sp = [
                rp[0] + dr * r_hat[0] + dphi_pos * phi_hat[0] + dz_orb * n_hat[0],
                rp[1] + dr * r_hat[1] + dphi_pos * phi_hat[1] + dz_orb * n_hat[1],
                rp[2] + dr * r_hat[2] + dphi_pos * phi_hat[2] + dz_orb * n_hat[2],
            ];
            let sv = [
                vp[0] + dv_r * r_hat[0] + dv_phi * phi_hat[0] + dv_z * n_hat[0],
                vp[1] + dv_r * r_hat[1] + dv_phi * phi_hat[1] + dv_z * n_hat[1],
                vp[2] + dv_r * r_hat[2] + dv_phi * phi_hat[2] + dv_z * n_hat[2],
            ];
            initials.push(StreamInitial {
                sp,
                sv,
                strip_step,
                strip_age,
                arm_name,
            });
        }
    }

    // Integrate all independent stream particles forward in parallel via Rayon (order-preserving)
    let fwd_stepper = Yoshida4Stepper::new(dt_eff);
    let particles: Vec<TidalStreamParticle> = initials
        .into_par_iter()
        .filter_map(|init| {
            let mut sp = init.sp;
            let mut sv = init.sv;
            for _ in 0..init.strip_step {
                fwd_stepper.step(prep, &mut sp, &mut sv);
            }
            if sp.iter().all(|c| c.is_finite()) && sv.iter().all(|c| c.is_finite()) {
                let r_cyl = (sp[0] * sp[0] + sp[1] * sp[1]).sqrt();
                let (gal_l_deg, gal_b_deg, dist_sun_kpc) = galactic_sky_coords(sp);
                Some(TidalStreamParticle {
                    x_kpc: sp[0],
                    y_kpc: sp[1],
                    z_kpc: sp[2],
                    r_cyl_kpc: r_cyl,
                    vx_kms: sv[0],
                    vy_kms: sv[1],
                    vz_kms: sv[2],
                    arm: init.arm_name.to_string(),
                    strip_age_gyr: init.strip_age,
                    gal_l_deg,
                    gal_b_deg,
                    dist_sun_kpc,
                })
            } else {
                None
            }
        })
        .collect();

    (particles, tidal_radius_now_kpc)
}

/// Integrate a 3D Galactocentric orbit, measure actions `(J_R, L_z, J_z)` & periods `(T_R, T_phi)`,
/// synthesize tidal stellar streams, and compute Gaia DR3 benchmarks.
pub fn integrate_galactic_orbit(req: &GalacticDynamicsRequest) -> GalacticDynamicsResult {
    let t0_clock = Instant::now();
    let spec = req.preset.spec();

    let mut pot = MilkyWayPotential::default();
    if let Some(qz) = req.halo_qz.filter(|v| v.is_finite()) {
        pot.q_z_halo = qz;
    }
    if let Some(mvir) = req.m_vir_1e12.filter(|v| v.is_finite()) {
        pot.m_vir_halo_msun = mvir * 1.0e12;
    }
    if let Some(md) = req.m_disk_1e10.filter(|v| v.is_finite()) {
        pot.m_disk_msun = md * 1.0e10;
    }
    pot = pot.sanitized();

    let pos0 = [
        req.x0_kpc.filter(|v| v.is_finite()).unwrap_or(spec.x0_kpc).clamp(-80.0, 80.0),
        req.y0_kpc.filter(|v| v.is_finite()).unwrap_or(spec.y0_kpc).clamp(-80.0, 80.0),
        req.z0_kpc.filter(|v| v.is_finite()).unwrap_or(spec.z0_kpc).clamp(-80.0, 80.0),
    ];
    let vel0 = [
        req.vx0_kms.filter(|v| v.is_finite()).unwrap_or(spec.vx0_kms).clamp(-600.0, 600.0),
        req.vy0_kms.filter(|v| v.is_finite()).unwrap_or(spec.vy0_kms).clamp(-600.0, 600.0),
        req.vz0_kms.filter(|v| v.is_finite()).unwrap_or(spec.vz0_kms).clamp(-600.0, 600.0),
    ];

    let t_gyr = req
        .t_gyr
        .filter(|v| v.is_finite())
        .unwrap_or(spec.default_t_gyr)
        .clamp(0.5, 5.0);
    let m_prog_msun = req
        .m_prog_msun
        .filter(|v| v.is_finite())
        .unwrap_or(spec.m_prog_msun)
        .clamp(1.0e3, 1.0e10);
    let n_stream_pairs = req.n_stream_pairs.unwrap_or(72).clamp(20, 120);

    // Symplectic Yoshida-4 integration with fine step dt = 0.00025 Gyr (0.25 Myr)
    let dt_target = 0.00025_f64;
    let n_steps = ((t_gyr / dt_target).round() as usize).max(1200);
    let dt_gyr = t_gyr / (n_steps as f64);
    let dtau = dt_gyr * KMS_TO_KPC_PER_GYR;

    // Ensure action/period diagnostics see at least 3.0 Gyr even if displayed t_gyr is short
    let diag_t_gyr = t_gyr.max(3.0);
    let n_diag_steps = ((diag_t_gyr / dt_gyr).round() as usize).max(n_steps);

    let prep = PreparedPotential::new(&pot);
    let e0 = prep.specific_energy(pos0, vel0);
    let e0_scale = e0.abs().max(1.0);
    let inv_e0_scale = 1.0 / e0_scale;
    let lz0 = specific_lz(pos0, vel0);
    let (_r_cyl0, v_r0_kms, v_phi0_kms, v_z0_kms) = cylindrical_kinematics(pos0, vel0);
    let v_perp0_kms = (v_r0_kms * v_r0_kms + v_z0_kms * v_z0_kms).sqrt();

    let max_output_points = 640usize;
    let stride = (n_steps / max_output_points).max(1);
    let mut orbit_points = Vec::with_capacity(n_steps / stride + 4);

    let mut pos = pos0;
    let mut vel = vel0;

    let r0_sph2 = pos[0] * pos[0] + pos[1] * pos[1] + pos[2] * pos[2];
    let r0_sph = r0_sph2.sqrt();
    let mut r_peri2 = r0_sph2;
    let mut r_apo2 = r0_sph2;
    let mut z_max = pos[2].abs();
    let mut max_rel_energy_err = 0.0_f64;
    let mut max_abs_lz_err = 0.0_f64;
    let half_dtau = 0.5 * dtau;

    // Turning-point accumulators for radial action J_R, vertical action J_z, and periods (T_R, T_phi)
    let (_, mut prev_vr, _, mut prev_vz) = cylindrical_kinematics(pos, vel);
    let mut prev_phi = pos[1].atan2(pos[0]);
    let mut total_delta_phi = 0.0_f64;

    let mut jr_cum = 0.0_f64;
    let mut jz_cum = 0.0_f64;
    let mut r_turn_times: Vec<f64> = Vec::new();
    let mut r_turn_jr: Vec<f64> = Vec::new();
    let mut z_turn_times: Vec<f64> = Vec::new();
    let mut z_turn_jz: Vec<f64> = Vec::new();

    orbit_points.push(OrbitPoint {
        t_gyr: 0.0,
        x_kpc: pos[0],
        y_kpc: pos[1],
        z_kpc: pos[2],
        r_cyl_kpc: (pos[0] * pos[0] + pos[1] * pos[1]).sqrt(),
        r_sph_kpc: r0_sph,
        vx_kms: vel[0],
        vy_kms: vel[1],
        vz_kms: vel[2],
        energy_kms2: e0,
        lz_kpc_kms: lz0,
        rel_energy_err: 0.0,
    });

    let orbit_stepper = Yoshida4Stepper::new(dt_gyr);
    for step in 1..=n_diag_steps {
        orbit_stepper.step(&prep, &mut pos, &mut vel);
        let t_now = (step as f64) * dt_gyr;
        let (r_cyl, v_r, _v_phi, v_z) = cylindrical_kinematics(pos, vel);
        let r_sph2 = r_cyl * r_cyl + pos[2] * pos[2];

        // Trapezoidal action integrals: int v_R^2 dtau and int v_z^2 dtau
        jr_cum += (prev_vr * prev_vr + v_r * v_r) * half_dtau;
        jz_cum += (prev_vz * prev_vz + v_z * v_z) * half_dtau;

        // Track radial turning points (v_R sign changes)
        if (prev_vr < 0.0 && v_r >= 0.0) || (prev_vr > 0.0 && v_r <= 0.0) {
            r_turn_times.push(t_now);
            r_turn_jr.push(jr_cum);
        }
        // Track vertical turning points (v_z sign changes)
        if (prev_vz < 0.0 && v_z >= 0.0) || (prev_vz > 0.0 && v_z <= 0.0) {
            z_turn_times.push(t_now);
            z_turn_jz.push(jz_cum);
        }

        // Unwrapped azimuthal angle for T_phi
        let phi = pos[1].atan2(pos[0]);
        let mut dphi = phi - prev_phi;
        if dphi > PI {
            dphi -= 2.0 * PI;
        } else if dphi < -PI {
            dphi += 2.0 * PI;
        }
        total_delta_phi += dphi;
        prev_phi = phi;
        prev_vr = v_r;
        prev_vz = v_z;

        if r_sph2 < r_peri2 {
            r_peri2 = r_sph2;
        }
        if r_sph2 > r_apo2 {
            r_apo2 = r_sph2;
        }
        let z_abs = pos[2].abs();
        if z_abs > z_max {
            z_max = z_abs;
        }

        if step <= n_steps {
            let r_sph = r_sph2.sqrt();
            let e_now = prep.specific_energy_from_radii(r_cyl, r_sph, pos[2], vel);
            let lz_now = specific_lz(pos, vel);
            let rel_err = (e_now - e0).abs() * inv_e0_scale;
            let lz_err = (lz_now - lz0).abs();
            if rel_err > max_rel_energy_err {
                max_rel_energy_err = rel_err;
            }
            if lz_err > max_abs_lz_err {
                max_abs_lz_err = lz_err;
            }

            if step % stride == 0 || step == n_steps {
                orbit_points.push(OrbitPoint {
                    t_gyr: t_now,
                    x_kpc: pos[0],
                    y_kpc: pos[1],
                    z_kpc: pos[2],
                    r_cyl_kpc: r_cyl,
                    r_sph_kpc: r_sph,
                    vx_kms: vel[0],
                    vy_kms: vel[1],
                    vz_kms: vel[2],
                    energy_kms2: e_now,
                    lz_kpc_kms: lz_now,
                    rel_energy_err: rel_err,
                });
            }
        }
    }
    let r_peri = r_peri2.sqrt();
    let r_apo = r_apo2.sqrt();

    let eccentricity = if r_apo + r_peri > 1e-9 {
        ((r_apo - r_peri) / (r_apo + r_peri)).clamp(0.0, 1.0)
    } else {
        0.0
    };

    // Radial period T_R and radial action J_R = (1 / pi) int_{R_peri}^{R_apo} |v_R| dR
    let (t_radial_gyr, j_r_kpc_kms) = if r_turn_times.len() >= 2 {
        let n_half = (r_turn_times.len() - 1) as f64;
        let span_t = r_turn_times[r_turn_times.len() - 1] - r_turn_times[0];
        let span_int = r_turn_jr[r_turn_jr.len() - 1] - r_turn_jr[0];
        let t_r = (2.0 * span_t / n_half).max(0.01);
        let j_r = (span_int / (PI * n_half)).max(0.0);
        (t_r, j_r)
    } else {
        let t_est = (2.0 * PI * 0.5 * (r_peri + r_apo) / (pot.v_circ_kms(0.5 * (r_peri + r_apo)) * KMS_TO_KPC_PER_GYR * 1.414)).max(0.05);
        let j_r = (jr_cum / (2.0 * PI * (diag_t_gyr / t_est).max(1.0))).max(0.0);
        (t_est, j_r)
    };

    // Vertical action J_z = (1 / pi) int_{z_min}^{z_max} |v_z| dz
    let j_z_kpc_kms = if z_turn_times.len() >= 2 {
        let n_half = (z_turn_times.len() - 1) as f64;
        let span_int = z_turn_jz[z_turn_jz.len() - 1] - z_turn_jz[0];
        (span_int / (PI * n_half)).max(0.0)
    } else {
        (jz_cum / (2.0 * PI)).max(0.0)
    };

    // Azimuthal period T_phi
    let omega_phi = total_delta_phi.abs() / diag_t_gyr;
    let t_azimuthal_gyr = if omega_phi > 1e-3 {
        (2.0 * PI / omega_phi).min(20.0)
    } else {
        (t_radial_gyr * 1.45).min(20.0)
    };

    // Deterministic seed derived from preset & parameters
    let seed = (req.preset as u64 + 1)
        .wrapping_mul(0x517C_C1B7_2722_0A95)
        ^ pos0[0].to_bits().rotate_left(7)
        ^ vel0[1].to_bits().rotate_left(19);
    let (stream_particles, tidal_radius_now_kpc) = synthesize_tidal_stream(
        &prep,
        pos0,
        vel0,
        m_prog_msun,
        t_gyr.min(3.5),
        n_stream_pairs,
        seed,
    );

    let rotation_curve = build_rotation_curve_prepared(&prep);
    let eilers19_obs = eilers19_rotation_curve();
    let lindblad_boundary = build_lindblad_boundary_prepared(&prep);
    let gaia_benchmarks = compute_gaia_benchmarks(&pot);

    let vc_solar_kms = prep.v_circ_kms(R_SUN_KPC);
    let v_esc_solar_kms = (-2.0 * prep.potential([R_SUN_KPC, 0.0, Z_SUN_KPC])).max(0.0).sqrt();

    let diagnostics = OrbitDiagnostics {
        r_peri_kpc: r_peri,
        r_apo_kpc: r_apo,
        eccentricity,
        z_max_kpc: z_max,
        t_radial_gyr,
        t_azimuthal_gyr,
        energy_kms2: e0,
        lz_kpc_kms: lz0,
        j_r_kpc_kms,
        j_z_kpc_kms,
        v_r0_kms,
        v_phi0_kms,
        v_z0_kms,
        v_perp0_kms,
        is_retrograde: lz0 < 0.0,
        is_bound: e0 < 0.0,
        max_rel_energy_err,
        max_abs_lz_err,
        vc_solar_kms,
        v_esc_solar_kms,
        tidal_radius_now_kpc,
        n_integration_steps: n_steps,
        dt_gyr,
    };

    GalacticDynamicsResult {
        preset_id: spec.id,
        preset_name: spec.name,
        population: spec.population,
        potential: pot,
        t_gyr,
        m_prog_msun,
        initial_pos_kpc: pos0,
        initial_vel_kms: vel0,
        diagnostics,
        orbit_points,
        stream_particles,
        rotation_curve,
        eilers19_obs,
        lindblad_boundary,
        gaia_benchmarks,
        elapsed_ms: t0_clock.elapsed().as_secs_f64() * 1000.0,
    }
}

/// Verified ADS BibTeX entries for Galactic dynamics, Milky Way potential, streams & Gaia DR3.
pub fn galactic_dynamics_bibtex_refs() -> Vec<GalacticBibtexRef> {
    vec![
        GalacticBibtexRef {
            key: "Bovy2015".into(),
            citation: "Bovy (2015), ApJS, 216, 29 — galpy & MWPotential2014".into(),
            bibtex: "@ARTICLE{Bovy2015,\n  author = {{Bovy}, Jo},\n  title = \"{galpy: A python Library for Galactic Dynamics}\",\n  journal = {\\apjs},\n  year = 2015,\n  volume = {216},\n  number = {2},\n  eid = {29},\n  pages = {29},\n  doi = {10.1088/0067-0049/216/2/29}\n}".into(),
        },
        GalacticBibtexRef {
            key: "McMillan2017".into(),
            citation: "McMillan (2017), MNRAS, 465, 76 — Mass distribution & gravitational potential of the Milky Way".into(),
            bibtex: "@ARTICLE{McMillan2017,\n  author = {{McMillan}, Paul J.},\n  title = \"{The mass distribution and gravitational potential of the Milky Way}\",\n  journal = {\\mnras},\n  year = 2017,\n  volume = {465},\n  number = {1},\n  pages = {76-94},\n  doi = {10.1093/mnras/stw2759}\n}".into(),
        },
        GalacticBibtexRef {
            key: "Miyamoto1975".into(),
            citation: "Miyamoto & Nagai (1975), PASJ, 27, 533 — Three-dimensional models for disk galaxies".into(),
            bibtex: "@ARTICLE{Miyamoto1975,\n  author = {{Miyamoto}, M. and {Nagai}, R.},\n  title = \"{Three-dimensional models for the distribution of mass in galaxies}\",\n  journal = {\\pasj},\n  year = 1975,\n  volume = {27},\n  pages = {533-543}\n}".into(),
        },
        GalacticBibtexRef {
            key: "Hernquist1990".into(),
            citation: "Hernquist (1990), ApJ, 356, 359 — Analytical model for spherical galaxies and bulges".into(),
            bibtex: "@ARTICLE{Hernquist1990,\n  author = {{Hernquist}, Lars},\n  title = \"{An Analytical Model for Spherical Galaxies and Bulges}\",\n  journal = {\\apj},\n  year = 1990,\n  volume = {356},\n  pages = {359},\n  doi = {10.1086/168845}\n}".into(),
        },
        GalacticBibtexRef {
            key: "Navarro1996".into(),
            citation: "Navarro, Frenk & White (1996), ApJ, 462, 563 — Structure of Cold Dark Matter Halos".into(),
            bibtex: "@ARTICLE{Navarro1996,\n  author = {{Navarro}, Julio F. and {Frenk}, Carlos S. and {White}, Simon D. M.},\n  title = \"{The Structure of Cold Dark Matter Halos}\",\n  journal = {\\apj},\n  year = 1996,\n  volume = {462},\n  pages = {563},\n  doi = {10.1086/177173}\n}".into(),
        },
        GalacticBibtexRef {
            key: "Yoshida1990".into(),
            citation: "Yoshida (1990), Phys. Lett. A, 150, 262 — Construction of higher order symplectic integrators".into(),
            bibtex: "@ARTICLE{Yoshida1990,\n  author = {{Yoshida}, Haruo},\n  title = \"{Construction of higher order symplectic integrators}\",\n  journal = {Physics Letters A},\n  year = 1990,\n  volume = {150},\n  number = {5-7},\n  pages = {262-268},\n  doi = {10.1016/0375-9601(90)90092-3}\n}".into(),
        },
        GalacticBibtexRef {
            key: "Fardal2015".into(),
            citation: "Fardal, Huang & Weinberg (2015), MNRAS, 452, 301 — Particle-spray tidal stream modeling".into(),
            bibtex: "@ARTICLE{Fardal2015,\n  author = {{Fardal}, Mark A. and {Huang}, Shuiyao and {Weinberg}, Martin D.},\n  title = \"{Generation of mock tidal streams}\",\n  journal = {\\mnras},\n  year = 2015,\n  volume = {452},\n  number = {1},\n  pages = {301-319},\n  doi = {10.1093/mnras/stv1198}\n}".into(),
        },
        GalacticBibtexRef {
            key: "Helmi2018".into(),
            citation: "Helmi et al. (2018), Nature, 563, 85 — The merger that led to the formation of the Milky Way inner stellar halo (Gaia-Enceladus)".into(),
            bibtex: "@ARTICLE{Helmi2018,\n  author = {{Helmi}, Amina and {Babusiaux}, Carine and {Koppelman}, Helmer H. and {Massari}, Davide and {Veljanoski}, Jovan and {Brown}, Anthony G. A.},\n  title = \"{The merger that led to the formation of the Milky Way's inner stellar halo and thick disk}\",\n  journal = {\\nat},\n  year = 2018,\n  volume = {563},\n  number = {7729},\n  pages = {85-88},\n  doi = {10.1038/s41586-018-0625-x}\n}".into(),
        },
        GalacticBibtexRef {
            key: "PriceWhelan2018".into(),
            citation: "Price-Whelan & Bonaca (2018), ApJL, 863, L20 — Off the beaten path: Gaia reveals GD-1 stars outside of the main stream".into(),
            bibtex: "@ARTICLE{PriceWhelan2018,\n  author = {{Price-Whelan}, Adrian M. and {Bonaca}, Ana},\n  title = \"{Off the Beaten Path: Gaia Reveals GD-1 Stars outside of the Main Stream}\",\n  journal = {\\apjl},\n  year = 2018,\n  volume = {863},\n  number = {2},\n  eid = {L20},\n  pages = {L20},\n  doi = {10.3847/2041-8213/aad7b5}\n}".into(),
        },
        GalacticBibtexRef {
            key: "Eilers2019".into(),
            citation: "Eilers et al. (2019), ApJ, 871, 120 — The circular velocity curve of the Milky Way from 5 to 25 kpc".into(),
            bibtex: "@ARTICLE{Eilers2019,\n  author = {{Eilers}, Anna-Christina and {Hogg}, David W. and {Rix}, Hans-Walter and {Ness}, Melissa K.},\n  title = \"{The Circular Velocity Curve of the Milky Way from 5 to 25 kpc}\",\n  journal = {\\apj},\n  year = 2019,\n  volume = {871},\n  number = {1},\n  eid = {120},\n  pages = {120},\n  doi = {10.3847/1538-4357/aaf648}\n}".into(),
        },
        GalacticBibtexRef {
            key: "GaiaCollaboration2023".into(),
            citation: "Gaia Collaboration (2023), A&A, 674, A1 — Gaia Data Release 3 summary".into(),
            bibtex: "@ARTICLE{GaiaCollaboration2023,\n  author = {{Gaia Collaboration} and {Vallenari}, A. and {Brown}, A. G. A. and {Prusti}, T. and others},\n  title = \"{Gaia Data Release 3. Summary of the content and survey properties}\",\n  journal = {\\aap},\n  year = 2023,\n  volume = {674},\n  eid = {A1},\n  pages = {A1},\n  doi = {10.1051/0004-6361/202243940}\n}".into(),
        },
    ]
}

/// Return presets, Gaia DR3 benchmarks, Eilers+19 rotation curve data, and BibTeX references.
pub fn get_galactic_dynamics_benchmarks() -> GalacticBenchmarksBundle {
    let default_potential = MilkyWayPotential::default();
    let presets = GalacticPreset::ALL.iter().map(|p| p.spec()).collect();
    let gaia_benchmarks = compute_gaia_benchmarks(&default_potential);
    let eilers19_obs = eilers19_rotation_curve();
    let default_vc_solar_kms = default_potential.v_circ_kms(R_SUN_KPC);
    let bibtex_refs = galactic_dynamics_bibtex_refs();
    GalacticBenchmarksBundle {
        presets,
        gaia_benchmarks,
        eilers19_obs,
        default_potential,
        default_vc_solar_kms,
        bibtex_refs,
    }
}

/// Format an RFC-4180 CSV containing the integrated 3D Galactocentric orbit trajectory.
pub fn format_galactic_dynamics_csv(result: &GalacticDynamicsResult) -> String {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(result.orbit_points.len() * 110 + 256);
    out.push_str(
        "t_gyr,x_kpc,y_kpc,z_kpc,r_cyl_kpc,r_sph_kpc,vx_kms,vy_kms,vz_kms,energy_kms2,lz_kpc_kms,rel_energy_err\r\n",
    );
    for pt in &result.orbit_points {
        let _ = write!(
            out,
            "{:.6},{:.6},{:.6},{:.6},{:.6},{:.6},{:.4},{:.4},{:.4},{:.4},{:.4},{:.4e}\r\n",
            pt.t_gyr,
            pt.x_kpc,
            pt.y_kpc,
            pt.z_kpc,
            pt.r_cyl_kpc,
            pt.r_sph_kpc,
            pt.vx_kms,
            pt.vy_kms,
            pt.vz_kms,
            pt.energy_kms2,
            pt.lz_kpc_kms,
            pt.rel_energy_err
        );
    }
    out
}

use crate::text_util::escape_latex as escape_latex_cell;

/// Format a publication-ready AASTeX `deluxetable*` summarizing orbital elements and Gaia DR3 benchmarks.
pub fn format_galactic_dynamics_apj_latex(result: &GalacticDynamicsResult) -> String {
    use std::fmt::Write as _;
    let d = &result.diagnostics;
    let mut out = String::with_capacity(3072);
    out.push_str("\\begin{deluxetable*}{lrrrrrrrr}\n");
    out.push_str("\\tablecaption{Milky Way 3D Symplectic Orbit Diagnostics and Gaia DR3 Halo Benchmarks\\label{tab:galdyn}}\n");
    out.push_str("\\tablehead{\n");
    out.push_str("  \\colhead{Object / Substructure} & \\colhead{$R_{\\rm peri}$} & \\colhead{$R_{\\rm apo}$} & \\colhead{$e$} & \\colhead{$Z_{\\rm max}$} & \\colhead{$E$} & \\colhead{$L_z$} & \\colhead{$V$} & \\colhead{$\\sqrt{U^2+W^2}$} \\\\\n");
    out.push_str("  \\colhead{} & \\colhead{(kpc)} & \\colhead{(kpc)} & \\colhead{} & \\colhead{(kpc)} & \\colhead{($10^5\\,\\mathrm{km^2\\,s^{-2}}$)} & \\colhead{($\\mathrm{kpc\\,km\\,s^{-1}}$)} & \\colhead{($\\mathrm{km\\,s^{-1}}$)} & \\colhead{($\\mathrm{km\\,s^{-1}}$)}\n");
    out.push_str("}\n");
    out.push_str("\\startdata\n");
    let _ = write!(
        out,
        "\\textbf{{Active: {}}} & {:.2} & {:.2} & {:.3} & {:.2} & {:.3} & {:.1} & {:.1} & {:.1} \\\\\n\\hline\n",
        escape_latex_cell(&result.preset_name),
        d.r_peri_kpc,
        d.r_apo_kpc,
        d.eccentricity,
        d.z_max_kpc,
        d.energy_kms2 * 1e-5,
        d.lz_kpc_kms,
        d.v_phi0_kms,
        d.v_perp0_kms
    );
    for b in &result.gaia_benchmarks {
        let _ = writeln!(
            out,
            "{} & {:.2} & {:.2} & {:.3} & {:.2} & {:.3} & {:.1} & {:.1} & {:.1} \\\\",
            escape_latex_cell(&b.name),
            b.r_peri_kpc,
            b.r_apo_kpc,
            b.eccentricity,
            b.z_max_kpc,
            b.energy_kms2 * 1e-5,
            b.lz_kpc_kms,
            b.v_phi_kms,
            b.v_perp_kms
        );
    }
    out.push_str("\\enddata\n");
    let _ = writeln!(
        out,
        "\\tablecomments{{Integrated with 4th-order symplectic Yoshida (1990) in a 3-component Milky Way potential ($M_{{\\rm disk}}={:.2}\\times 10^{{10}}\\,M_\\odot$, $M_{{\\rm vir}}={:.2}\\times 10^{{12}}\\,M_\\odot$, $q_z={:.2}$, $v_c(8.2\\,\\mathrm{{kpc}})={:.1}\\,\\mathrm{{km\\,s^{{-1}}}}$). Active target actions: $J_R={:.1}\\,\\mathrm{{kpc\\,km\\,s^{{-1}}}}$, $J_z={:.1}\\,\\mathrm{{kpc\\,km\\,s^{{-1}}}}$, $T_R={:.3}\\,\\mathrm{{Gyr}}$, $T_\\phi={:.3}\\,\\mathrm{{Gyr}}$, $\\max|\\Delta E/E|={:.2e}$.}}",
        result.potential.m_disk_msun * 1e-10,
        result.potential.m_vir_halo_msun * 1e-12,
        result.potential.q_z_halo,
        d.vc_solar_kms,
        d.j_r_kpc_kms,
        d.j_z_kpc_kms,
        d.t_radial_gyr,
        d.t_azimuthal_gyr,
        d.max_rel_energy_err
    );
    out.push_str("\\end{deluxetable*}\n");
    out
}

/// Format all verified ADS BibTeX entries as a single `.bib` document.
pub fn format_galactic_dynamics_bibtex() -> String {
    galactic_dynamics_bibtex_refs()
        .into_iter()
        .map(|r| r.bibtex)
        .collect::<Vec<_>>()
        .join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_symplectic_yoshida_energy_conservation_3gyr() {
        let req = GalacticDynamicsRequest {
            preset: GalacticPreset::Gd1Stream,
            t_gyr: Some(3.0),
            ..Default::default()
        };
        let res = integrate_galactic_orbit(&req);
        assert!(
            res.diagnostics.max_rel_energy_err < 1.0e-5,
            "Expected |Delta E / E| < 1e-5 over 3 Gyr, got {:e}",
            res.diagnostics.max_rel_energy_err
        );
        assert!(
            res.diagnostics.max_rel_energy_err < 1.0e-6,
            "Expected symplectic |Delta E / E| < 1e-6 over 3 Gyr, got {:e}",
            res.diagnostics.max_rel_energy_err
        );
    }

    #[test]
    fn test_exact_lz_conservation_axisymmetric_potential() {
        for qz in [0.75, 1.0, 1.25] {
            let req = GalacticDynamicsRequest {
                preset: GalacticPreset::Palomar5Stream,
                t_gyr: Some(3.0),
                halo_qz: Some(qz),
                ..Default::default()
            };
            let res = integrate_galactic_orbit(&req);
            assert!(
                res.diagnostics.max_abs_lz_err < 1.0e-9,
                "Expected exact Lz conservation (< 1e-9) for qz={qz}, got {:e}",
                res.diagnostics.max_abs_lz_err
            );
        }
    }

    #[test]
    fn test_solar_circle_rotation_curve_calibrated() {
        let pot = MilkyWayPotential::default();
        let vc_sun = pot.v_circ_kms(R_SUN_KPC);
        assert!(
            (215.0..=245.0).contains(&vc_sun),
            "Expected v_c(8.2 kpc) in [215, 245] km/s, got {vc_sun:.2}"
        );
        let (vt, vd, vb, vh) = pot.circular_velocity_components(R_SUN_KPC);
        let quad = (vd * vd + vb * vb + vh * vh).sqrt();
        assert!((vt - quad).abs() < 1e-9);
    }

    #[test]
    fn test_gd1_retrograde_and_sun_prograde_circular() {
        let gd1 = integrate_galactic_orbit(&GalacticDynamicsRequest {
            preset: GalacticPreset::Gd1Stream,
            ..Default::default()
        });
        assert!(
            gd1.diagnostics.lz_kpc_kms < 0.0 && gd1.diagnostics.is_retrograde,
            "GD-1 must be retrograde (Lz < 0), got {}",
            gd1.diagnostics.lz_kpc_kms
        );
        assert!(
            gd1.diagnostics.r_peri_kpc > 10.0 && gd1.diagnostics.r_peri_kpc < 17.0,
            "GD-1 R_peri expected near ~14 kpc, got {:.2}",
            gd1.diagnostics.r_peri_kpc
        );

        let sun = integrate_galactic_orbit(&GalacticDynamicsRequest {
            preset: GalacticPreset::SolarOrbit,
            ..Default::default()
        });
        assert!(
            sun.diagnostics.lz_kpc_kms > 0.0 && !sun.diagnostics.is_retrograde,
            "Sun must be prograde (Lz > 0), got {}",
            sun.diagnostics.lz_kpc_kms
        );
        assert!(
            sun.diagnostics.eccentricity < 0.15,
            "Sun thin-disk orbit must have e < 0.15, got {:.3}",
            sun.diagnostics.eccentricity
        );
    }

    #[test]
    fn test_gse_high_radial_eccentricity() {
        let gse = integrate_galactic_orbit(&GalacticDynamicsRequest {
            preset: GalacticPreset::GseSausage,
            t_gyr: Some(3.0),
            ..Default::default()
        });
        assert!(
            gse.diagnostics.eccentricity > 0.75,
            "GSE Sausage must have high radial eccentricity e > 0.75, got {:.3}",
            gse.diagnostics.eccentricity
        );
        assert!(
            gse.diagnostics.j_r_kpc_kms > 500.0,
            "GSE Sausage must have large radial action J_R, got {:.1}",
            gse.diagnostics.j_r_kpc_kms
        );
        assert!(
            gse.diagnostics.max_rel_energy_err < 1.0e-5,
            "Plunging GSE energy error must stay < 1e-5, got {:e}",
            gse.diagnostics.max_rel_energy_err
        );
    }

    #[test]
    fn test_tidal_stream_and_exporters_all_presets_finite() {
        for preset in GalacticPreset::ALL {
            let res = integrate_galactic_orbit(&GalacticDynamicsRequest {
                preset,
                ..Default::default()
            });
            assert!(res.orbit_points.len() >= 100);
            assert!(res.stream_particles.len() >= 120);
            assert_eq!(res.gaia_benchmarks.len(), 12);

            let n_lead = res
                .stream_particles
                .iter()
                .filter(|p| p.arm == "leading")
                .count();
            let n_trail = res
                .stream_particles
                .iter()
                .filter(|p| p.arm == "trailing")
                .count();
            assert!(n_lead >= 60 && n_trail >= 60);

            // Verify stream particles actually spread spatially around the progenitor
            let max_sep = res
                .stream_particles
                .iter()
                .map(|p| {
                    let dx = p.x_kpc - res.initial_pos_kpc[0];
                    let dy = p.y_kpc - res.initial_pos_kpc[1];
                    let dz = p.z_kpc - res.initial_pos_kpc[2];
                    (dx * dx + dy * dy + dz * dz).sqrt()
                })
                .fold(0.0_f64, f64::max);
            assert!(
                max_sep > 0.5,
                "Stream for {} should spread beyond 0.5 kpc from progenitor, got {:.3}",
                preset.id(),
                max_sep
            );

            for p in &res.stream_particles {
                assert!(
                    p.x_kpc.is_finite()
                        && p.y_kpc.is_finite()
                        && p.z_kpc.is_finite()
                        && p.vx_kms.is_finite()
                        && p.vy_kms.is_finite()
                        && p.vz_kms.is_finite()
                        && p.gal_l_deg.is_finite()
                        && p.gal_b_deg.is_finite()
                );
            }

            let csv = format_galactic_dynamics_csv(&res);
            let tex = format_galactic_dynamics_apj_latex(&res);
            let bib = format_galactic_dynamics_bibtex();
            assert!(csv.starts_with("t_gyr,x_kpc,y_kpc"));
            assert!(!csv.contains("NaN") && !csv.contains("inf"));
            assert!(tex.contains("\\begin{deluxetable*}") && tex.contains("\\end{deluxetable*}"));
            assert!(!tex.contains("NaN"));
            assert!(bib.contains("Bovy2015") && bib.contains("Fardal2015") && bib.contains("Helmi2018"));
        }
    }

    #[test]
    fn test_prepared_potential_and_parallel_stream_determinism() {
        let pot = MilkyWayPotential::default();
        let prep = PreparedPotential::new(&pot);
        for pos in [[8.2, 0.0, 0.02], [-14.0, 3.5, 9.2], [0.001, -0.002, 0.001]] {
            let a1 = pot.acceleration(pos);
            let a2 = prep.acceleration(pos);
            for k in 0..3 {
                assert!((a1[k] - a2[k]).abs() < 1e-12);
            }
        }

        // Parallel stream synthesis must be deterministic and order-preserving
        let (s1, rt1) = synthesize_tidal_stream(&prep, [-14.0, 0.0, 12.0], [18.0, -210.0, -85.0], 2.0e4, 2.0, 40, 12345);
        let (s2, rt2) = synthesize_tidal_stream(&prep, [-14.0, 0.0, 12.0], [18.0, -210.0, -85.0], 2.0e4, 2.0, 40, 12345);
        assert_eq!(rt1, rt2);
        assert_eq!(s1.len(), s2.len());
        for (p1, p2) in s1.iter().zip(s2.iter()) {
            assert_eq!(p1.arm, p2.arm);
            assert_eq!(p1.x_kpc.to_bits(), p2.x_kpc.to_bits());
            assert_eq!(p1.y_kpc.to_bits(), p2.y_kpc.to_bits());
            assert_eq!(p1.z_kpc.to_bits(), p2.z_kpc.to_bits());
        }

        // Cached default Gaia benchmarks match uncached evaluation
        let b_cached = compute_gaia_benchmarks(&pot);
        let b_uncached = compute_gaia_benchmarks_uncached(&pot);
        assert_eq!(b_cached.len(), b_uncached.len());
        for (a, b) in b_cached.iter().zip(b_uncached.iter()) {
            assert_eq!(a.id, b.id);
            assert!((a.r_peri_kpc - b.r_peri_kpc).abs() < 1e-12);
            assert!((a.r_apo_kpc - b.r_apo_kpc).abs() < 1e-12);
        }
    }

    #[test]
    fn wave98d_prepared_potential_energy_and_stepper_golden_parity() {
        let pot = MilkyWayPotential {
            q_z_halo: 0.85,
            ..Default::default()
        };
        let prep = PreparedPotential::new(&pot);
        let test_states = [
            ([8.2, 0.0, 0.0208], [-11.1, 243.9, 7.25]),
            ([-17.5, 2.5, -6.5], [215.0, -38.0, 205.0]),
            ([0.0001, -0.0002, 0.0001], [10.0, -20.0, 5.0]),
        ];
        for &(pos, vel) in &test_states {
            let phi_ref = pot.potential(pos);
            let phi_opt = prep.potential(pos);
            assert!(
                ((phi_opt - phi_ref) / phi_ref.abs().max(1.0e-30)).abs() <= 1.0e-12,
                "potential parity drift: opt={phi_opt} ref={phi_ref}"
            );
            let e_ref = pot.specific_energy(pos, vel);
            let e_opt = prep.specific_energy(pos, vel);
            assert!(
                ((e_opt - e_ref) / e_ref.abs().max(1.0e-30)).abs() <= 1.0e-12,
                "specific_energy parity drift: opt={e_opt} ref={e_ref}"
            );
        }

        // Verify Yoshida4Stepper matches yoshida4_step_prepared bit-for-bit
        let mut p1 = [14.2, 0.0, 5.5];
        let mut v1 = [45.0, -215.0, 105.0];
        let mut p2 = p1;
        let mut v2 = v1;
        let stepper = Yoshida4Stepper::new(0.001);
        for _ in 0..20 {
            stepper.step(&prep, &mut p1, &mut v1);
            yoshida4_step_prepared(&prep, &mut p2, &mut v2, 0.001);
        }
        for k in 0..3 {
            assert_eq!(p1[k].to_bits(), p2[k].to_bits());
            assert_eq!(v1[k].to_bits(), v2[k].to_bits());
        }
    }

    #[test]
    fn test_wave99d_galactic_dynamics_golden_parity() {
        let pot = MilkyWayPotential::default();
        let prep = PreparedPotential::new(&pot);

        // Potential, specific energy, and circular velocity components match direct formulas <= 1e-12
        for (pos, vel) in [
            ([8.2, 0.0, 0.02], [11.1, 244.0, 7.25]),
            ([-14.0, 3.5, 9.2], [18.0, -210.0, -85.0]),
            ([0.5, -0.3, 0.1], [45.0, 120.0, -30.0]),
        ] {
            let phi_ref = pot.potential(pos);
            let phi_opt = prep.potential(pos);
            assert!((phi_ref - phi_opt).abs() <= 1e-12 * phi_ref.abs().max(1.0));

            let e_ref = pot.specific_energy(pos, vel);
            let e_opt = prep.specific_energy(pos, vel);
            assert!((e_ref - e_opt).abs() <= 1e-12 * e_ref.abs().max(1.0));
        }

        for r in [0.5, 2.0, 8.2, 18.5, 35.0] {
            let (vt0, vd0, vb0, vh0) = pot.circular_velocity_components(r);
            let (vt1, vd1, vb1, vh1) = prep.circular_velocity_components(r);
            assert!((vt0 - vt1).abs() <= 1e-12 * vt0.abs().max(1.0));
            assert!((vd0 - vd1).abs() <= 1e-12 * vd0.abs().max(1.0));
            assert!((vb0 - vb1).abs() <= 1e-12 * vb0.abs().max(1.0));
            assert!((vh0 - vh1).abs() <= 1e-12 * vh0.abs().max(1.0));
        }

        // Lindblad boundary geometric stepping matches powf(frac) reference <= 1e-12
        let lb = build_lindblad_boundary(&pot);
        assert_eq!(lb.len(), 80);
        let r_min = 0.35_f64;
        let r_max = 48.0_f64;
        for i in 0..40 {
            let frac = i as f64 / 39.0;
            let r_ref = r_min * (r_max / r_min).powf(frac);
            let vc_ref = pot.v_circ_kms(r_ref);
            let e_ref = 0.5 * vc_ref * vc_ref + pot.potential([r_ref, 0.0, 0.0]);
            let pt = &lb[40 + i];
            assert!((pt.r_circ_kpc - r_ref).abs() <= 1e-12 * r_ref.max(1.0));
            assert!((pt.energy_kms2 - e_ref).abs() <= 1e-12 * e_ref.abs().max(1.0));
        }
    }
}
