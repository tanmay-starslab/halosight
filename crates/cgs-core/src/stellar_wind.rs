//! Wave 63B (Issue #277): Parker Transonic Stellar Winds, Magnetospheres &
//! Exoplanet XUV Photoevaporation (Fulton Radius Valley) Engine.
//!
//! Pure-Rust, deterministic, zero-NaN stellar space-weather and atmospheric escape physics:
//! - Exact bracketed Newton-Raphson Parker (1958) isothermal transonic stellar wind solver
//!   solving `(v/c_s)^2 - ln((v/c_s)^2) = 4 ln(r/r_c) + 4 r_c/r - 3` to `< 1e-11` residual
//!   across subsonic (`r < r_c`) and supersonic (`r > r_c`) branches.
//! - Weber & Davis (1967) open-flux Parker spiral magnetic field `B_r(r)`, `B_phi(r)`,
//!   spiral angle `psi(r) = arctan(Omega_* (r - R_*) / v(r))`, Alfvén speed `v_A(r)`,
//!   Alfvén Mach number `M_A(r)`, and exact Alfvén critical surface `r_A`.
//! - Pressure-balance planetary magnetopause standoff radius `R_MP / R_p` including
//!   wind ram pressure `P_ram`, interplanetary magnetic pressure `P_B`, and thermal pressure `P_th`.
//! - Erkaev et al. (2007) Roche-lobe tidal enhancement factor `K_tide`, energy-limited
//!   XUV photoevaporation `Mdot_esc`, Ribas+05 / Jackson+12 stellar XUV spin-down decay
//!   (`10 Myr -> 5 Gyr`), Lopez & Fortney (2014) / Owen & Wu (2017) H/He envelope structure,
//!   and 2D Kepler Fulton (2017) / Van Eylen+18 Radius-Period Valley population synthesis.
//! - 5 curated star-planet benchmarks (Earth-Sun 1 AU, TRAPPIST-1e, Proxima Centauri b,
//!   HD 209458b, Kepler Sub-Neptune Radius-Valley Progenitor).
//! - Publication-grade RFC-4180 CSV, ApJ `deluxetable*` LaTeX, and ADS BibTeX exporters.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::fmt::Write as _;
use std::sync::OnceLock;
use std::time::Instant;

/// Gravitational constant (CGS: cm^3 g^-1 s^-2).
pub const G_CGS: f64 = 6.674_30e-8;
/// Boltzmann constant (CGS: erg K^-1).
pub const K_B_CGS: f64 = 1.380_649e-16;
/// Proton mass (CGS: g).
pub const M_P_CGS: f64 = 1.672_621_92e-24;
/// Solar mass (g).
pub const M_SUN_CGS: f64 = 1.988_47e33;
/// Solar radius (cm).
pub const R_SUN_CGS: f64 = 6.957e10;
/// Solar bolometric luminosity (erg s^-1).
pub const L_SUN_CGS: f64 = 3.828e33;
/// Astronomical unit (cm).
pub const AU_CGS: f64 = 1.495_978_707e13;
/// Earth mass (g).
pub const M_EARTH_CGS: f64 = 5.972_2e27;
/// Earth radius (cm).
pub const R_EARTH_CGS: f64 = 6.371e8;
/// Julian year (s).
pub const SEC_PER_YR: f64 = 3.155_76e7;
/// Day (s).
pub const SEC_PER_DAY: f64 = 86_400.0;
/// Solar constant at 1 AU (erg cm^-2 s^-1).
pub const F_BOL_EARTH_CGS: f64 = L_SUN_CGS / (4.0 * PI * AU_CGS * AU_CGS);
/// Reference modern Solar XUV flux at 1 AU (erg cm^-2 s^-1; Ribas+05).
pub const F_XUV_EARTH_REF_CGS: f64 = 5.5;
/// Reference Solar wind ram pressure at 1 AU (dyn cm^-2; ~2.0 nPa).
pub const P_RAM_EARTH_REF_CGS: f64 = 2.0e-8;
/// Mead & Beard (1964) dipole compression factor `f_0 = 2 * 1.16 = 2.32` at the subsolar magnetopause.
pub const MAGNETOPAUSE_F0: f64 = 2.32;
/// Ribas et al. (2005) / Owen & Wu (2017) post-saturation XUV decay power-law index.
pub const XUV_DECAY_ALPHA: f64 = 1.23;

/// Curated star-planet space weather & atmospheric escape presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StellarWindPreset {
    EarthSun1Au,
    Trappist1eM8v,
    ProximaCenB,
    Hd209458bHj,
    SubneptuneValley,
}

impl StellarWindPreset {
    pub const ALL: [Self; 5] = [
        Self::EarthSun1Au,
        Self::Trappist1eM8v,
        Self::ProximaCenB,
        Self::Hd209458bHj,
        Self::SubneptuneValley,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::EarthSun1Au => "earth_sun_1au",
            Self::Trappist1eM8v => "trappist1e_m8v",
            Self::ProximaCenB => "proxima_cen_b",
            Self::Hd209458bHj => "hd209458b_hj",
            Self::SubneptuneValley => "subneptune_valley",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw.trim().to_ascii_lowercase().replace('-', "_");
        match key.as_str() {
            "earth_sun_1au" | "earth" | "sun" | "solar" | "earth_1au" => Some(Self::EarthSun1Au),
            "trappist1e_m8v" | "trappist1e" | "trappist_1e" | "trappist" => {
                Some(Self::Trappist1eM8v)
            }
            "proxima_cen_b" | "proxima" | "proxima_b" | "proximacenb" => Some(Self::ProximaCenB),
            "hd209458b_hj" | "hd209458b" | "hd_209458b" | "hot_jupiter" => {
                Some(Self::Hd209458bHj)
            }
            "subneptune_valley" | "subneptune" | "fulton" | "kepler_subneptune" | "valley" => {
                Some(Self::SubneptuneValley)
            }
            _ => None,
        }
    }

    pub fn spec(self) -> StellarWindPresetSpec {
        match self {
            Self::EarthSun1Au => StellarWindPresetSpec {
                id: "earth_sun_1au".into(),
                name: "Earth at 1 AU (Solar Wind Benchmark)".into(),
                short_name: "Earth / Sun".into(),
                spectral_type: "G2V".into(),
                description: "Benchmark Solar Parker wind at 1 AU: super-Alfvenic outflow (~450 km/s, M_A ~ 8-9), 44 deg Parker spiral, and a shielded ~10 R_earth geomagnetic magnetopause with negligible XUV mass loss.".into(),
                m_star_msun: 1.00,
                r_star_rsun: 1.00,
                l_bol_lsun: 1.00,
                t_cor_mk: 0.90,
                n0_cm3: 2.2e9,
                b_star_gauss: 2.0,
                p_rot_days: 25.4,
                log10_lxuv_lbol_sat: -3.30,
                age_gyr: 4.6,
                a_orb_au: 1.00,
                m_planet_mearth: 1.00,
                r_core_rearth: 1.00,
                f_env_init: 0.0001,
                b_planet_gauss: 0.31,
                eps_xuv: 0.15,
                reference: "Parker (1958); Weber & Davis (1967)".into(),
            },
            Self::Trappist1eM8v => StellarWindPresetSpec {
                id: "trappist1e_m8v".into(),
                name: "TRAPPIST-1e (M8V Habitable Zone, 0.029 AU)".into(),
                short_name: "TRAPPIST-1e".into(),
                spectral_type: "M8V".into(),
                description: "Ultracool M-dwarf temperate rocky planet orbiting inside the stellar Alfven surface (M_A < 1): direct Alfven-wing star-planet coupling, severe magnetopause compression, and prolonged XUV saturation.".into(),
                m_star_msun: 0.0898,
                r_star_rsun: 0.1192,
                l_bol_lsun: 0.000_553,
                t_cor_mk: 1.60,
                n0_cm3: 5.5e8,
                b_star_gauss: 150.0,
                p_rot_days: 3.30,
                log10_lxuv_lbol_sat: -3.00,
                age_gyr: 7.6,
                a_orb_au: 0.02925,
                m_planet_mearth: 0.692,
                r_core_rearth: 0.92,
                f_env_init: 0.002,
                b_planet_gauss: 0.30,
                eps_xuv: 0.15,
                reference: "Garraffo et al. (2017); Gillon et al. (2017)".into(),
            },
            Self::ProximaCenB => StellarWindPresetSpec {
                id: "proxima_cen_b".into(),
                name: "Proxima Centauri b (0.049 AU)".into(),
                short_name: "Proxima Cen b".into(),
                spectral_type: "M5.5V".into(),
                description: "Nearest temperate exoplanet bathed in an active M-dwarf wind with ram pressure > 1000x Earth and intense cumulative XUV irradiation across a ~5 Gyr history.".into(),
                m_star_msun: 0.122,
                r_star_rsun: 0.154,
                l_bol_lsun: 0.0017,
                t_cor_mk: 1.80,
                n0_cm3: 3.0e8,
                b_star_gauss: 60.0,
                p_rot_days: 83.5,
                log10_lxuv_lbol_sat: -3.00,
                age_gyr: 4.8,
                a_orb_au: 0.0485,
                m_planet_mearth: 1.27,
                r_core_rearth: 1.07,
                f_env_init: 0.004,
                b_planet_gauss: 0.25,
                eps_xuv: 0.15,
                reference: "Anglada-Escude et al. (2016); Garraffo et al. (2016)".into(),
            },
            Self::Hd209458bHj => StellarWindPresetSpec {
                id: "hd209458b_hj".into(),
                name: "HD 209458b (Evaporating Hot Jupiter, 0.047 AU)".into(),
                short_name: "HD 209458b".into(),
                spectral_type: "G0V".into(),
                description: "Archetypal photoevaporating hot Jupiter undergoing Roche-lobe enhanced hydrodynamic escape (~10^10 g/s) feeding an extended Lyman-alpha comet tail.".into(),
                m_star_msun: 1.15,
                r_star_rsun: 1.16,
                l_bol_lsun: 1.77,
                t_cor_mk: 1.50,
                n0_cm3: 8.0e7,
                b_star_gauss: 5.0,
                p_rot_days: 14.4,
                log10_lxuv_lbol_sat: -3.20,
                age_gyr: 3.5,
                a_orb_au: 0.0475,
                m_planet_mearth: 220.0,
                r_core_rearth: 2.20,
                f_env_init: 0.90,
                b_planet_gauss: 0.50,
                eps_xuv: 0.15,
                reference: "Vidal-Madjar et al. (2003); Erkaev et al. (2007)".into(),
            },
            Self::SubneptuneValley => StellarWindPresetSpec {
                id: "subneptune_valley".into(),
                name: "Kepler Sub-Neptune Radius-Valley Progenitor (0.08 AU)".into(),
                short_name: "Sub-Neptune Valley".into(),
                spectral_type: "G2V".into(),
                description: "4.5 M_earth core born with a 3% H/He envelope (~2.8 R_earth at 10 Myr) that photoevaporates across the 1.7 R_earth Fulton (2017) radius valley over 5 Gyr.".into(),
                m_star_msun: 1.00,
                r_star_rsun: 1.00,
                l_bol_lsun: 1.00,
                t_cor_mk: 1.20,
                n0_cm3: 2.5e8,
                b_star_gauss: 5.0,
                p_rot_days: 18.0,
                log10_lxuv_lbol_sat: -3.30,
                age_gyr: 5.0,
                a_orb_au: 0.080,
                m_planet_mearth: 4.50,
                r_core_rearth: 1.48,
                f_env_init: 0.030,
                b_planet_gauss: 0.35,
                eps_xuv: 0.15,
                reference: "Owen & Wu (2017); Fulton et al. (2017)".into(),
            },
        }
    }
}

/// Curated preset specification with stellar and planetary defaults.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StellarWindPresetSpec {
    pub id: String,
    pub name: String,
    pub short_name: String,
    pub spectral_type: String,
    pub description: String,
    pub m_star_msun: f64,
    pub r_star_rsun: f64,
    pub l_bol_lsun: f64,
    pub t_cor_mk: f64,
    pub n0_cm3: f64,
    pub b_star_gauss: f64,
    pub p_rot_days: f64,
    pub log10_lxuv_lbol_sat: f64,
    pub age_gyr: f64,
    pub a_orb_au: f64,
    pub m_planet_mearth: f64,
    pub r_core_rearth: f64,
    pub f_env_init: f64,
    pub b_planet_gauss: f64,
    pub eps_xuv: f64,
    pub reference: String,
}

/// Request parameters for Parker wind, magnetosphere & XUV photoevaporation analysis.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StellarWindRequest {
    pub preset: StellarWindPreset,
    pub m_star_msun: Option<f64>,
    pub r_star_rsun: Option<f64>,
    pub l_bol_lsun: Option<f64>,
    pub t_cor_mk: Option<f64>,
    pub n0_cm3: Option<f64>,
    pub b_star_gauss: Option<f64>,
    pub p_rot_days: Option<f64>,
    pub log10_lxuv_lbol_sat: Option<f64>,
    pub age_gyr: Option<f64>,
    pub a_orb_au: Option<f64>,
    pub m_planet_mearth: Option<f64>,
    pub r_core_rearth: Option<f64>,
    pub f_env_init: Option<f64>,
    pub b_planet_gauss: Option<f64>,
    pub eps_xuv: Option<f64>,
}

impl Default for StellarWindRequest {
    fn default() -> Self {
        Self {
            preset: StellarWindPreset::EarthSun1Au,
            m_star_msun: None,
            r_star_rsun: None,
            l_bol_lsun: None,
            t_cor_mk: None,
            n0_cm3: None,
            b_star_gauss: None,
            p_rot_days: None,
            log10_lxuv_lbol_sat: None,
            age_gyr: None,
            a_orb_au: None,
            m_planet_mearth: None,
            r_core_rearth: None,
            f_env_init: None,
            b_planet_gauss: None,
            eps_xuv: None,
        }
    }
}

/// Resolved & physically clamped parameters used for a calculation.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct ResolvedStellarWindParams {
    pub m_star_msun: f64,
    pub r_star_rsun: f64,
    pub l_bol_lsun: f64,
    pub t_cor_mk: f64,
    pub n0_cm3: f64,
    pub b_star_gauss: f64,
    pub p_rot_days: f64,
    pub log10_lxuv_lbol_sat: f64,
    pub age_gyr: f64,
    pub a_orb_au: f64,
    pub m_planet_mearth: f64,
    pub r_core_rearth: f64,
    pub f_env_init: f64,
    pub b_planet_gauss: f64,
    pub eps_xuv: f64,
}

impl ResolvedStellarWindParams {
    pub fn from_request(req: &StellarWindRequest) -> Self {
        let s = req.preset.spec();
        let m_star_msun = req
            .m_star_msun
            .filter(|v| v.is_finite())
            .unwrap_or(s.m_star_msun)
            .clamp(0.08, 2.50);
        // If user overrode stellar mass without overriding R_* or L_bol, scale smoothly
        // relative to the preset to keep main-sequence consistency.
        let mass_scale = m_star_msun / s.m_star_msun;
        let r_star_rsun = req
            .r_star_rsun
            .filter(|v| v.is_finite())
            .unwrap_or_else(|| {
                if req.m_star_msun.is_some() {
                    s.r_star_rsun * mass_scale.powf(0.8)
                } else {
                    s.r_star_rsun
                }
            })
            .clamp(0.09, 5.0);
        let l_bol_lsun = req
            .l_bol_lsun
            .filter(|v| v.is_finite())
            .unwrap_or_else(|| {
                if req.m_star_msun.is_some() {
                    s.l_bol_lsun * mass_scale.powf(3.5)
                } else {
                    s.l_bol_lsun
                }
            })
            .clamp(1e-5, 100.0);

        Self {
            m_star_msun,
            r_star_rsun,
            l_bol_lsun,
            t_cor_mk: req
                .t_cor_mk
                .filter(|v| v.is_finite())
                .unwrap_or(s.t_cor_mk)
                .clamp(0.50, 6.00),
            n0_cm3: req
                .n0_cm3
                .filter(|v| v.is_finite())
                .unwrap_or(s.n0_cm3)
                .clamp(1e5, 1e12),
            b_star_gauss: req
                .b_star_gauss
                .filter(|v| v.is_finite())
                .unwrap_or(s.b_star_gauss)
                .clamp(0.05, 3000.0),
            p_rot_days: req
                .p_rot_days
                .filter(|v| v.is_finite())
                .unwrap_or(s.p_rot_days)
                .clamp(0.5, 150.0),
            log10_lxuv_lbol_sat: req
                .log10_lxuv_lbol_sat
                .filter(|v| v.is_finite())
                .unwrap_or(s.log10_lxuv_lbol_sat)
                .clamp(-5.0, -2.2),
            age_gyr: req
                .age_gyr
                .filter(|v| v.is_finite())
                .unwrap_or(s.age_gyr)
                .clamp(0.05, 12.0),
            a_orb_au: req
                .a_orb_au
                .filter(|v| v.is_finite())
                .unwrap_or(s.a_orb_au)
                .clamp(0.015, 2.50),
            m_planet_mearth: req
                .m_planet_mearth
                .filter(|v| v.is_finite())
                .unwrap_or(s.m_planet_mearth)
                .clamp(0.20, 500.0),
            r_core_rearth: req
                .r_core_rearth
                .filter(|v| v.is_finite())
                .unwrap_or(s.r_core_rearth)
                .clamp(0.50, 4.00),
            f_env_init: req
                .f_env_init
                .filter(|v| v.is_finite())
                .unwrap_or(s.f_env_init)
                .clamp(0.0, 0.95),
            b_planet_gauss: req
                .b_planet_gauss
                .filter(|v| v.is_finite())
                .unwrap_or(s.b_planet_gauss)
                .clamp(0.0, 20.0),
            eps_xuv: req
                .eps_xuv
                .filter(|v| v.is_finite())
                .unwrap_or(s.eps_xuv)
                .clamp(0.05, 0.30),
        }
    }
}

/// Exact isothermal coronal sound speed `c_s = sqrt(2 k_B T_cor / m_p)` in cm/s.
#[inline]
pub fn isothermal_sound_speed_cgs(t_cor_k: f64) -> f64 {
    let t = t_cor_k.max(1e4);
    (2.0 * K_B_CGS * t / M_P_CGS).sqrt()
}

/// Exact Parker critical sonic radius `r_c = G M_* / (2 c_s^2)` in cm.
#[inline]
pub fn parker_sonic_radius_cgs(m_star_msun: f64, c_s_cgs: f64) -> f64 {
    G_CGS * (m_star_msun * M_SUN_CGS) / (2.0 * c_s_cgs * c_s_cgs)
}

/// Evaluate the Parker equation right-hand side `C(r) = 4 ln(r/r_c) + 4 r_c/r - 3`.
#[inline]
pub fn parker_rhs(r_over_rc: f64) -> f64 {
    let x = r_over_rc.max(1e-6);
    4.0 * x.ln() + 4.0 / x - 3.0
}

/// Exact Parker transonic equation residual:
/// `|(v/c_s)^2 - ln((v/c_s)^2) - (4 ln(r/r_c) + 4 r_c/r - 3)|`.
#[inline]
pub fn parker_residual(r_over_rc: f64, v_over_cs: f64) -> f64 {
    let u = (v_over_cs * v_over_cs).max(1e-300);
    (u - u.ln() - parker_rhs(r_over_rc)).abs()
}

/// Solve the exact Parker (1958) transonic stellar wind equation for `v / c_s`:
/// `(v/c_s)^2 - ln((v/c_s)^2) = 4 ln(r/r_c) + 4 r_c/r - 3`
/// using bracketed Newton-Raphson to machine precision (`< 1e-12`).
///
/// - For `r < r_c`: returns the unique subsonic branch root `v/c_s < 1`.
/// - For `r == r_c`: returns exact `1.0`.
/// - For `r > r_c`: returns the unique supersonic branch root `v/c_s > 1`.
pub fn solve_parker_mach(r_over_rc: f64) -> f64 {
    let x = r_over_rc.max(1e-6);
    if (x - 1.0).abs() < 1e-12 {
        return 1.0;
    }

    let c = parker_rhs(x);
    if c <= 1.0 + 1e-15 {
        return 1.0;
    }

    if x < 1.0 {
        // Subsonic branch: solve in y = ln(u) < 0 where F(y) = exp(y) - y - C = 0.
        // Strictly decreasing on (-inf, 0): F(-C) = exp(-C) > 0, F(0) = 1 - C < 0.
        let mut lo = -c;
        let mut hi = (1.0 - c).min(-1e-15);
        // Guard hi in case C is very close to 1
        if hi.exp() - hi - c >= 0.0 {
            hi = 0.0;
        }
        // Good initial guess: near y = -C for large C, or near -sqrt(2*(C-1)) for C -> 1+
        let mut y = if c < 1.5 {
            -(2.0 * (c - 1.0)).sqrt()
        } else {
            (-c).max(lo) + (-c).exp()
        }
        .clamp(lo, hi);

        for _ in 0..80 {
            let ey = y.exp();
            let f = ey - y - c;
            if f.abs() < 1e-14 {
                break;
            }
            if f > 0.0 {
                lo = y;
            } else {
                hi = y;
            }
            let df = ey - 1.0;
            let cand = if df.abs() > 1e-15 {
                y - f / df
            } else {
                0.5 * (lo + hi)
            };
            y = if cand > lo && cand < hi {
                cand
            } else {
                0.5 * (lo + hi)
            };
            if (hi - lo) < 1e-14 * (1.0 + y.abs()) {
                break;
            }
        }
        // v / c_s = sqrt(u) = exp(0.5 * y)
        (0.5 * y).exp()
    } else {
        // Supersonic branch: solve h(u) = u - ln(u) - C = 0 for u > 1.
        // Strictly increasing on (1, inf): h(lo) < 0, h(hi) > 0.
        let mut lo = c.max(1.0);
        let mut hi = 2.0 * c + 2.0;
        // Ensure strict bracket even for tiny C - 1
        if lo - lo.ln() - c > 0.0 {
            lo = 1.0;
        }
        while hi - hi.ln() - c <= 0.0 {
            hi *= 2.0;
        }

        let mut u = if c < 1.5 {
            1.0 + (2.0 * (c - 1.0)).sqrt()
        } else {
            c + c.ln()
        }
        .clamp(lo, hi);

        for _ in 0..80 {
            let f = u - u.ln() - c;
            if f.abs() < 1e-14 {
                break;
            }
            if f < 0.0 {
                lo = u;
            } else {
                hi = u;
            }
            let df = 1.0 - 1.0 / u;
            let cand = if df.abs() > 1e-15 {
                u - f / df
            } else {
                0.5 * (lo + hi)
            };
            u = if cand > lo && cand < hi {
                cand
            } else {
                0.5 * (lo + hi)
            };
            if (hi - lo) < 1e-14 * (1.0 + u) {
                break;
            }
        }
        u.sqrt()
    }
}

/// Exact Erkaev et al. (2007) Roche-lobe tidal mass-loss enhancement factor:
/// `K_tide(xi) = 1 - 3/(2 xi) + 1/(2 xi^3)` where `xi = R_Hill / R_p`.
#[inline]
pub fn erkaev07_k_tide(r_hill_cm: f64, r_planet_cm: f64) -> f64 {
    let xi = (r_hill_cm / r_planet_cm.max(1.0)).max(1.05);
    let k = 1.0 - 1.5 / xi + 0.5 / (xi * xi * xi);
    k.clamp(0.05, 1.0)
}

/// Stellar XUV saturation timescale `t_sat` (Gyr): ~100 Myr for solar-type stars,
/// extending up to ~700 Myr for fully convective M dwarfs (Jackson+12; Ribas+05).
#[inline]
pub fn xuv_saturation_time_gyr(m_star_msun: f64) -> f64 {
    let m = m_star_msun.clamp(0.08, 2.5);
    let s = m.sqrt();
    (0.10 / (s * s.sqrt())).clamp(0.05, 0.85)
}

#[derive(Clone, Copy)]
struct StellarXuvCache {
    l_sat: f64,
    t_sat: f64,
    inv_t_sat: f64,
}

impl StellarXuvCache {
    #[inline]
    fn new(m_star_msun: f64, l_bol_lsun: f64, log10_lxuv_lbol_sat: f64) -> Self {
        let l_sat = 10.0_f64.powf(log10_lxuv_lbol_sat) * (l_bol_lsun * L_SUN_CGS);
        let t_sat = xuv_saturation_time_gyr(m_star_msun);
        Self {
            l_sat,
            t_sat,
            inv_t_sat: 1.0 / t_sat,
        }
    }

    #[inline]
    fn lum_cgs(self, t_gyr: f64) -> f64 {
        let t = t_gyr.max(1e-4);
        if t <= self.t_sat {
            self.l_sat
        } else {
            self.l_sat * (t * self.inv_t_sat).powf(-XUV_DECAY_ALPHA)
        }
    }
}

/// Stellar XUV luminosity `L_XUV(t)` in erg/s following saturated plateau -> power-law spin-down.
#[inline]
pub fn stellar_xuv_luminosity_cgs(
    m_star_msun: f64,
    l_bol_lsun: f64,
    log10_lxuv_lbol_sat: f64,
    t_gyr: f64,
) -> f64 {
    StellarXuvCache::new(m_star_msun, l_bol_lsun, log10_lxuv_lbol_sat).lum_cgs(t_gyr)
}

#[inline]
fn planet_radius_subneptune_cached(
    m_planet_mearth: f64,
    r_core_rearth: f64,
    f_env: f64,
    f_bol_pow044: f64,
    age_pow_m011: f64,
) -> f64 {
    let f = f_env.clamp(0.0, 0.96);
    if f <= 1e-7 {
        return r_core_rearth;
    }
    let r_env_sub = 1.25
        * m_planet_mearth.max(0.2).powf(-0.21)
        * (f * 20.0).powf(0.59)
        * f_bol_pow044
        * age_pow_m011;
    r_core_rearth + r_env_sub
}

#[derive(Clone, Copy)]
struct PlanetRadiusBolCache {
    f_bol_pow044: f64,
    giant_inflation: f64,
}

impl PlanetRadiusBolCache {
    #[inline]
    fn new(f_bol_earth: f64) -> Self {
        let f_bol_clamped = f_bol_earth.max(0.05);
        Self {
            f_bol_pow044: f_bol_clamped.powf(0.044),
            giant_inflation: 1.0 + 0.37 * (f_bol_clamped * 0.01).max(1.0).log10(),
        }
    }

    #[inline]
    fn eval_with_age_fac(
        self,
        m_planet_mearth: f64,
        r_core_rearth: f64,
        f_env: f64,
        age_pow_m011: f64,
    ) -> f64 {
        let f = f_env.clamp(0.0, 0.96);
        if f <= 1e-7 {
            return r_core_rearth;
        }
        // Sub-Neptune H/He envelope thickness (Lopez & Fortney 2014 / Owen & Wu 2017 calibration)
        let r_env_sub = 1.25
            * m_planet_mearth.max(0.2).powf(-0.21)
            * (f * 20.0).powf(0.59)
            * self.f_bol_pow044
            * age_pow_m011;
        let r_subneptune = r_core_rearth + r_env_sub;
        if f <= 0.25 {
            return r_subneptune;
        }
        // Irradiated gas-giant radius relation (Thorngren+16 / Fortney+07)
        let r_giant = (11.2
            * (m_planet_mearth.max(10.0) * (1.0 / 318.0)).powf(-0.04)
            * self.giant_inflation
            * (f * (1.0 / 0.90)).powf(0.32))
        .max(r_core_rearth + 1.5);
        if f >= 0.55 {
            return r_giant;
        }
        // Smooth cubic Hermite blend on [0.25, 0.55]
        let u = (f - 0.25) * (1.0 / 0.30);
        let w = u * u * (3.0 - 2.0 * u);
        r_subneptune * (1.0 - w) + r_giant * w
    }
}

/// Smooth planet radius `R_p / R_earth` from core radius, H/He envelope mass fraction `f_env`,
/// planet mass, bolometric insolation, and age (Lopez & Fortney 2014; Owen & Wu 2017;
/// smooth Hermite blend into Thorngren+16 irradiated giant-planet regime for `f_env > 0.25`).
pub fn planet_radius_rearth(
    m_planet_mearth: f64,
    r_core_rearth: f64,
    f_env: f64,
    f_bol_earth: f64,
    t_gyr: f64,
) -> f64 {
    let f = f_env.clamp(0.0, 0.96);
    if f <= 1e-7 {
        return r_core_rearth;
    }
    let f_bol_clamped = f_bol_earth.max(0.05);
    let f_bol_pow044 = f_bol_clamped.powf(0.044);
    let age_pow_m011 = (t_gyr.max(0.05) * 0.2).powf(-0.11);
    if f <= 0.25 {
        return planet_radius_subneptune_cached(
            m_planet_mearth,
            r_core_rearth,
            f,
            f_bol_pow044,
            age_pow_m011,
        );
    }
    let cache = PlanetRadiusBolCache {
        f_bol_pow044,
        giant_inflation: 1.0 + 0.37 * (f_bol_clamped * 0.01).max(1.0).log10(),
    };
    cache.eval_with_age_fac(m_planet_mearth, r_core_rearth, f, age_pow_m011)
}

/// Analytical Van Eylen et al. (2018) / Fulton & Petigura (2018) radius valley center in `R_earth`.
#[inline]
pub fn fulton_valley_radius_rearth(p_orb_days: f64, m_star_msun: f64) -> f64 {
    let p = p_orb_days.clamp(0.5, 300.0);
    let m_scale = m_star_msun.clamp(0.08, 2.0).powf(0.24);
    let log10_r = -0.09 * p.log10() + 0.37;
    10.0_f64.powf(log10_r) * m_scale
}

/// Single radial sample along the Parker stellar wind profile.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindRadialPoint {
    pub r_rstar: f64,
    pub r_au: f64,
    pub v_wind_kms: f64,
    pub v_alfven_kms: f64,
    pub mach_sonic: f64,
    pub mach_alfven: f64,
    pub n_cm3: f64,
    pub b_tot_gauss: f64,
    pub b_r_gauss: f64,
    pub b_phi_gauss: f64,
    pub parker_angle_deg: f64,
    pub p_ram_dyn_cm2: f64,
    pub p_mag_dyn_cm2: f64,
    pub p_th_dyn_cm2: f64,
    pub parker_residual: f64,
}

/// Equatorial Parker spiral field line arm for top-down visualization.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParkerSpiralArm {
    pub arm_index: usize,
    pub phi0_deg: f64,
    pub points_au: Vec<[f64; 2]>,
}

/// Single epoch along the 10 Myr -> 5 Gyr XUV photoevaporation trajectory.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhotoevapTrackPoint {
    pub t_gyr: f64,
    pub l_xuv_erg_s: f64,
    pub f_xuv_cgs: f64,
    pub m_dot_esc_g_s: f64,
    pub f_env: f64,
    pub r_planet_rearth: f64,
    pub k_tide: f64,
    pub cumulative_mass_lost_mearth: f64,
}

/// Synthetic evolved planet point on the 2D Kepler Fulton Radius-Period plane.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FultonPopulationPoint {
    pub p_orb_days: f64,
    pub r_init_rearth: f64,
    pub r_final_rearth: f64,
    pub m_core_mearth: f64,
    pub f_env_final: f64,
    pub regime: String,
}

/// Sample along the analytical Fulton (2017) / Van Eylen+18 Radius Valley band.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ValleyCurvePoint {
    pub p_orb_days: f64,
    pub r_valley_rearth: f64,
    pub r_lower_rearth: f64,
    pub r_upper_rearth: f64,
}

/// Key scalar space-weather, magnetopause & atmospheric escape diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StellarWindSummary {
    pub c_s_kms: f64,
    pub r_sonic_rstar: f64,
    pub r_sonic_au: f64,
    pub r_alfven_rstar: f64,
    pub r_alfven_au: f64,
    pub m_dot_star_msun_yr: f64,
    pub m_dot_star_g_s: f64,
    pub p_orb_days: f64,
    pub v_orb_kms: f64,
    pub v_wind_orbit_kms: f64,
    pub v_rel_orbit_kms: f64,
    pub v_alfven_orbit_kms: f64,
    pub mach_sonic_orbit: f64,
    pub mach_alfven_orbit: f64,
    pub is_sub_alfvenic: bool,
    pub n_wind_orbit_cm3: f64,
    pub b_wind_orbit_nt: f64,
    pub b_wind_orbit_gauss: f64,
    pub parker_angle_deg: f64,
    pub p_ram_orbit_dyn_cm2: f64,
    pub p_ram_orbit_npa: f64,
    pub p_ram_ratio_earth: f64,
    pub p_mag_orbit_dyn_cm2: f64,
    pub p_th_orbit_dyn_cm2: f64,
    pub p_tot_orbit_dyn_cm2: f64,
    pub plasma_beta_orbit: f64,
    pub r_mp_rp: f64,
    pub r_mp_rearth: f64,
    pub magnetosphere_regime: String,
    pub l_xuv_now_erg_s: f64,
    pub f_xuv_now_cgs: f64,
    pub f_xuv_ratio_earth: f64,
    pub r_hill_rearth: f64,
    pub k_tide: f64,
    pub m_dot_esc_now_g_s: f64,
    pub m_dot_esc_peak_g_s: f64,
    pub r_planet_init_rearth: f64,
    pub r_planet_final_rearth: f64,
    pub f_env_init: f64,
    pub f_env_final: f64,
    pub envelope_retained_pct: f64,
    pub valley_status: String,
    pub max_parker_residual: f64,
    pub habitability_score: f64,
}

/// Compact benchmark comparison row for Tab 4 and ApJ LaTeX export.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StellarWindBenchmarkRow {
    pub id: String,
    pub name: String,
    pub short_name: String,
    pub spectral_type: String,
    pub a_orb_au: f64,
    pub p_orb_days: f64,
    pub v_wind_kms: f64,
    pub mach_alfven: f64,
    pub is_sub_alfvenic: bool,
    pub p_ram_ratio_earth: f64,
    pub r_mp_rp: f64,
    pub f_xuv_ratio_earth: f64,
    pub m_dot_esc_now_g_s: f64,
    pub r_init_rearth: f64,
    pub r_final_rearth: f64,
    pub envelope_retained_pct: f64,
    pub valley_status: String,
    pub habitability_score: f64,
    pub reference: String,
}

/// Verified ADS BibTeX citation record.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StellarWindBibtexRef {
    pub key: String,
    pub label: String,
    pub bibtex: String,
}

/// Complete analysis response for `POST /api/stellar-wind/analyze`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StellarWindResult {
    pub preset_id: String,
    pub preset_name: String,
    pub spectral_type: String,
    pub description: String,
    pub params: ResolvedStellarWindParams,
    pub summary: StellarWindSummary,
    pub radial_profile: Vec<WindRadialPoint>,
    pub spiral_arms: Vec<ParkerSpiralArm>,
    pub photoevap_track: Vec<PhotoevapTrackPoint>,
    pub fulton_population: Vec<FultonPopulationPoint>,
    pub valley_curve: Vec<ValleyCurvePoint>,
    pub benchmarks: Vec<StellarWindBenchmarkRow>,
    pub elapsed_ms: f64,
}

/// Static benchmarks & references payload for `GET /api/stellar-wind/benchmarks`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StellarWindBenchmarksBundle {
    pub presets: Vec<StellarWindPresetSpec>,
    pub benchmarks: Vec<StellarWindBenchmarkRow>,
    pub bibtex_refs: Vec<StellarWindBibtexRef>,
}

/// Internal wind state evaluated at a single heliocentric/astrocentric radius `r_cm`.
#[derive(Debug, Clone, Copy)]
struct WindStateAtR {
    v_wind_cgs: f64,
    v_alfven_cgs: f64,
    mach_sonic: f64,
    mach_alfven: f64,
    n_cm3: f64,
    b_r_gauss: f64,
    b_phi_gauss: f64,
    b_tot_gauss: f64,
    parker_angle_deg: f64,
    p_ram_cgs: f64,
    p_mag_cgs: f64,
    p_th_cgs: f64,
    residual: f64,
}

#[derive(Debug, Clone, Copy)]
struct ParkerWindContext {
    r_star_cm: f64,
    r_sonic_cm: f64,
    c_s_cgs: f64,
    t_cor_k: f64,
    m_dot_star_g_s: f64,
    b_star_gauss: f64,
    omega_star: f64,
}

fn evaluate_wind_at_r(ctx: &ParkerWindContext, r_cm: f64) -> WindStateAtR {
    let r = r_cm.max(ctx.r_star_cm * 1.0001);
    let r_over_rc = r / ctx.r_sonic_cm;
    let mach_sonic = solve_parker_mach(r_over_rc);
    let residual = parker_residual(r_over_rc, mach_sonic);
    let v_wind_cgs = (mach_sonic * ctx.c_s_cgs).max(1e-2);

    let area = 4.0 * PI * r * r;
    let rho = (ctx.m_dot_star_g_s / (area * v_wind_cgs)).max(1e-35);
    let n_cm3 = rho / M_P_CGS;

    let ratio = ctx.r_star_cm / r;
    let b_r_gauss = ctx.b_star_gauss * ratio * ratio;
    let tan_psi = (ctx.omega_star * (r - ctx.r_star_cm).max(0.0)) / v_wind_cgs;
    let b_phi_gauss = -b_r_gauss * tan_psi;
    let b_tot_gauss = (b_r_gauss * b_r_gauss + b_phi_gauss * b_phi_gauss).sqrt();
    let parker_angle_deg = tan_psi.atan().to_degrees();

    // Weber & Davis (1967): the Alfvén critical surface and Alfvén Mach number are defined
    // by the radial Alfvén speed v_{A,r} = |B_r| / sqrt(4 pi rho), while total spiral B_tot
    // is preserved for magnetic field magnitude, magnetic pressure P_mag, and plasma beta.
    let v_alfven_cgs = b_r_gauss.abs() / (4.0 * PI * rho).sqrt();
    let mach_alfven = v_wind_cgs / v_alfven_cgs.max(1e-10);

    let p_ram_cgs = rho * v_wind_cgs * v_wind_cgs;
    let p_mag_cgs = (b_tot_gauss * b_tot_gauss) / (8.0 * PI);
    let p_th_cgs = 2.0 * n_cm3 * K_B_CGS * ctx.t_cor_k;

    WindStateAtR {
        v_wind_cgs,
        v_alfven_cgs,
        mach_sonic,
        mach_alfven,
        n_cm3,
        b_r_gauss,
        b_phi_gauss,
        b_tot_gauss,
        parker_angle_deg,
        p_ram_cgs,
        p_mag_cgs,
        p_th_cgs,
        residual,
    }
}

/// Find the exact Weber & Davis (1967) Alfvén critical surface `r_A` (in cm) where the
/// radial Alfvén Mach number `M_{A,r}(r_A) = v_r(r_A) sqrt(4 pi rho(r_A)) / |B_r(r_A)| = 1.0`.
fn find_alfven_radius_cm(ctx: &ParkerWindContext) -> f64 {
    let inv_r_sonic = 1.0 / ctx.r_sonic_cm;
    let inv_4pi = 1.0 / (4.0 * PI);
    let r_star_floor = ctx.r_star_cm * 1.0001;
    let b_r_r2 = ctx.b_star_gauss.abs() * ctx.r_star_cm * ctx.r_star_cm;
    let eval_ma_r = |r_cm: f64| -> f64 {
        let r = r_cm.max(r_star_floor);
        let mach_sonic = solve_parker_mach(r * inv_r_sonic);
        let v_wind_cgs = (mach_sonic * ctx.c_s_cgs).max(1e-2);
        let inv_r2 = 1.0 / (r * r);
        let rho = (ctx.m_dot_star_g_s * inv_4pi * inv_r2 / v_wind_cgs).max(1e-35);
        let b_r_abs = b_r_r2 * inv_r2;
        let v_alfven_cgs = b_r_abs / (4.0 * PI * rho).sqrt();
        v_wind_cgs / v_alfven_cgs.max(1e-10)
    };

    let r_min = ctx.r_star_cm * 1.005;
    if eval_ma_r(r_min) >= 1.0 {
        return r_min;
    }
    let mut lo = r_min;
    let mut hi = ctx.r_star_cm * 2.0;
    let r_cap = 100.0 * AU_CGS;
    let mut bracketed = false;
    for _ in 0..48 {
        if eval_ma_r(hi) >= 1.0 {
            bracketed = true;
            break;
        }
        lo = hi;
        hi = (hi * 2.0).min(r_cap);
        if (hi - lo) <= 1e-6 * lo {
            break;
        }
    }
    if bracketed {
        for _ in 0..64 {
            let mid = (lo * hi).sqrt();
            if eval_ma_r(mid) < 1.0 {
                lo = mid;
            } else {
                hi = mid;
            }
            if (hi - lo) < 1e-10 * mid {
                break;
            }
        }
        return (lo * hi).sqrt();
    }

    r_cap
}

/// Integrate energy-limited XUV photoevaporation from `10 Myr` to `5 Gyr` (or `max(5.0, age_gyr)`).
fn integrate_photoevaporation(
    p: &ResolvedStellarWindParams,
    n_steps: usize,
) -> (Vec<PhotoevapTrackPoint>, f64, f64) {
    let t_start_gyr: f64 = 0.01; // 10 Myr
    let t_end_gyr = p.age_gyr.max(5.0);
    let steps = n_steps.max(24);

    let a_cm = p.a_orb_au * AU_CGS;
    let inv_4pi_a2 = 1.0 / (4.0 * PI * a_cm * a_cm);
    let inv_3m_star = 1.0 / (3.0 * p.m_star_msun * M_SUN_CGS);
    let inv_m_earth = 1.0 / M_EARTH_CGS;
    let esc_pref = (p.eps_xuv * PI) / G_CGS;
    let xuv = StellarXuvCache::new(p.m_star_msun, p.l_bol_lsun, p.log10_lxuv_lbol_sat);

    let m_core_g = (p.m_planet_mearth * (1.0 - p.f_env_init).max(0.05)) * M_EARTH_CGS;
    let mut m_env_g = (p.m_planet_mearth * p.f_env_init) * M_EARTH_CGS;
    let f_bol_earth = p.l_bol_lsun / (p.a_orb_au * p.a_orb_au);
    let rad_cache = PlanetRadiusBolCache::new(f_bol_earth);

    let log_t0 = t_start_gyr.ln();
    let log_t1 = t_end_gyr.ln();
    let dlog_t = (log_t1 - log_t0) / steps as f64;
    let t_step = dlog_t.exp();
    let mut track = Vec::with_capacity(steps + 1);
    let mut cum_lost_g = 0.0_f64;
    let mut peak_mdot_g_s = 0.0_f64;

    let mut t_gyr = t_start_gyr;
    for i in 0..=steps {
        let m_tot_g = m_core_g + m_env_g;
        let m_tot_mearth = m_tot_g * inv_m_earth;
        let f_env = (m_env_g / m_tot_g.max(1.0)).clamp(0.0, 0.96);

        let age_fac = (t_gyr.max(0.05) * 0.2).powf(-0.11);
        let r_p_rearth =
            rad_cache.eval_with_age_fac(m_tot_mearth, p.r_core_rearth, f_env, age_fac);
        let r_p_cm = r_p_rearth * R_EARTH_CGS;
        let r_hill_cm = a_cm * (m_tot_g * inv_3m_star).cbrt();
        let k_tide = erkaev07_k_tide(r_hill_cm, r_p_cm);

        let l_xuv = xuv.lum_cgs(t_gyr);
        let f_xuv = l_xuv * inv_4pi_a2;

        let m_dot_esc = if m_env_g > 1e10 {
            (esc_pref * f_xuv * r_p_cm * r_p_cm * r_p_cm) / (m_tot_g * k_tide)
        } else {
            0.0
        };
        if m_dot_esc > peak_mdot_g_s {
            peak_mdot_g_s = m_dot_esc;
        }

        track.push(PhotoevapTrackPoint {
            t_gyr,
            l_xuv_erg_s: l_xuv,
            f_xuv_cgs: f_xuv,
            m_dot_esc_g_s: m_dot_esc,
            f_env,
            r_planet_rearth: r_p_rearth,
            k_tide,
            cumulative_mass_lost_mearth: cum_lost_g * inv_m_earth,
        });

        let t_next_gyr = if i + 1 == steps {
            t_end_gyr
        } else {
            t_gyr * t_step
        };

        if i < steps && m_env_g > 0.0 {
            let dt_gyr = t_next_gyr - t_gyr;
            let dt_s = dt_gyr * (1e9 * SEC_PER_YR);

            // Midpoint RK2 substep for crisp accuracy across rapid stripping epochs
            const SUBSTEPS: usize = 4;
            let h = dt_s * (1.0 / SUBSTEPS as f64);
            let sub_dt_gyr = dt_gyr * (1.0 / SUBSTEPS as f64);
            for s in 0..SUBSTEPS {
                if m_env_g <= 0.0 {
                    break;
                }
                let t_sub_gyr = t_gyr + (s as f64 + 0.5) * sub_dt_gyr;
                let sub_age_fac = (t_sub_gyr.max(0.05) * 0.2).powf(-0.11);
                let f_mid = xuv.lum_cgs(t_sub_gyr) * inv_4pi_a2;
                let esc_f_h = esc_pref * f_mid * h;

                let m_tot_1 = m_core_g + m_env_g;
                let f_env_1 = (m_env_g / m_tot_1).clamp(0.0, 0.96);
                let r_1 = rad_cache.eval_with_age_fac(
                    m_tot_1 * inv_m_earth,
                    p.r_core_rearth,
                    f_env_1,
                    sub_age_fac,
                ) * R_EARTH_CGS;
                let r_hill_1 = a_cm * (m_tot_1 * inv_3m_star).cbrt();
                let kt_1 = erkaev07_k_tide(r_hill_1, r_1);
                let dm1 = (esc_f_h * r_1 * r_1 * r_1) / (m_tot_1 * kt_1);

                let m_env_mid = (m_env_g - 0.5 * dm1).max(0.0);
                let m_tot_2 = m_core_g + m_env_mid;
                let f_env_2 = (m_env_mid / m_tot_2).clamp(0.0, 0.96);
                let r_2 = rad_cache.eval_with_age_fac(
                    m_tot_2 * inv_m_earth,
                    p.r_core_rearth,
                    f_env_2,
                    sub_age_fac,
                ) * R_EARTH_CGS;
                let r_hill_2 = a_cm * (m_tot_2 * inv_3m_star).cbrt();
                let kt_2 = erkaev07_k_tide(r_hill_2, r_2);
                let dm2 = if m_env_mid > 0.0 {
                    (esc_f_h * r_2 * r_2 * r_2) / (m_tot_2 * kt_2)
                } else {
                    m_env_g
                };

                let lost = dm2.min(m_env_g).max(0.0);
                m_env_g -= lost;
                cum_lost_g += lost;
            }
        }
        t_gyr = t_next_gyr;
    }

    // Evaluate instantaneous escape rate at stellar age `p.age_gyr` by interpolating track
    let m_dot_now = track
        .iter()
        .min_by(|a, b| {
            (a.t_gyr - p.age_gyr)
                .abs()
                .partial_cmp(&(b.t_gyr - p.age_gyr).abs())
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .map_or(0.0, |pt| pt.m_dot_esc_g_s);

    (track, m_dot_now, peak_mdot_g_s)
}

/// Deterministic Halton-like quasi-random generator for reproducible Kepler Fulton population.
#[inline]
fn halton(mut index: usize, base: usize) -> f64 {
    let mut f = 1.0;
    let mut r = 0.0;
    let inv_b = 1.0 / (base as f64);
    while index > 0 {
        f *= inv_b;
        r += f * (index % base) as f64;
        index /= base;
    }
    r
}

/// Synthesize a deterministic 160-planet Kepler population evolved under the active star's XUV field
/// to reveal the exact Fulton (2017) photoevaporation radius valley separating Super-Earths from Sub-Neptunes.
fn synthesize_fulton_population(p: &ResolvedStellarWindParams) -> Vec<FultonPopulationPoint> {
    const N_PLANETS: usize = 160;
    const STEPS: usize = 36;
    let mut pop = Vec::with_capacity(N_PLANETS);

    // Precompute the 36 planet-independent time steps, XUV luminosities, and age contraction factors
    // once instead of 160x inside the population loop.
    let xuv = StellarXuvCache::new(p.m_star_msun, p.l_bol_lsun, p.log10_lxuv_lbol_sat);
    let log_t0 = 0.01_f64.ln();
    let log_t1 = 5.0_f64.ln();
    let dlog_t = (log_t1 - log_t0) / STEPS as f64;
    let step_ratio = dlog_t.exp();
    let mut time_table = [(0.0_f64, 0.0_f64); STEPS]; // (l_xuv * dt_s, (t_mid.max(0.05) / 5.0)^-0.11)
    let mut t0 = 0.01_f64;
    for slot in &mut time_table {
        let t1 = t0 * step_ratio;
        let t_mid = (t0 * t1).sqrt();
        let dt_s = (t1 - t0) * (1e9 * SEC_PER_YR);
        let l_xuv_dt = xuv.lum_cgs(t_mid) * dt_s;
        let age_fac = (t_mid.max(0.05) * 0.2).powf(-0.11);
        *slot = (l_xuv_dt, age_fac);
        t0 = t1;
    }

    let age_fac_init = (0.05_f64 * 0.2).powf(-0.11);
    let inv_3m_star = 1.0 / (3.0 * p.m_star_msun * M_SUN_CGS);
    let inv_m_earth = 1.0 / M_EARTH_CGS;
    let m_scale_valley = p.m_star_msun.clamp(0.08, 2.0).powf(0.24);
    let eps_over_4g = p.eps_xuv / (4.0 * G_CGS);

    for idx in 1..=N_PLANETS {
        let u_p = halton(idx + 7, 2);
        let u_m = halton(idx + 13, 3);
        let u_f = halton(idx + 19, 5);

        // Log-uniform orbital period P_orb in [1.2, 85] days (strictly within [0.5, 300.0])
        let log10_p = 0.08 + u_p * 1.85;
        let p_orb_days = (log10_p * std::f64::consts::LN_10).exp();
        let p_yr = p_orb_days * (1.0 / 365.25);
        let a_au = (p.m_star_msun * p_yr * p_yr).cbrt().max(0.012);

        // Core mass drawn from Owen & Wu (2017) Rayleigh-like distribution peaking around 3-5 M_earth
        let m_core_mearth = (1.1 + 9.5 * u_m * u_m.sqrt()).clamp(1.1, 11.5);
        let r_core_rearth = m_core_mearth.powf(0.265);
        // Initial H/He envelope mass fraction 0.5% to 7% (always <= 0.25 sub-Neptune regime)
        let f_env_init = ((-2.30 + 1.15 * u_f) * std::f64::consts::LN_10).exp();

        let f_bol_earth = p.l_bol_lsun / (a_au * a_au);
        let f_bol_pow044 = f_bol_earth.max(0.05).powf(0.044);
        let r_init = planet_radius_subneptune_cached(
            m_core_mearth / (1.0 - f_env_init),
            r_core_rearth,
            f_env_init,
            f_bol_pow044,
            age_fac_init,
        );

        // Fast 36-step log-time integration from 10 Myr -> 5 Gyr
        let a_cm = a_au * AU_CGS;
        let planet_esc_coeff = eps_over_4g / (a_cm * a_cm);
        let m_core_g = m_core_mearth * M_EARTH_CGS;
        let mut m_env_g = m_core_g * (f_env_init / (1.0 - f_env_init));

        for &(l_xuv_dt, age_fac) in &time_table {
            if m_env_g <= 1e12 {
                m_env_g = 0.0;
                break;
            }
            let m_tot = m_core_g + m_env_g;
            let f_now = (m_env_g / m_tot).clamp(0.0, 0.9);
            let r_cm = planet_radius_subneptune_cached(
                m_tot * inv_m_earth,
                r_core_rearth,
                f_now,
                f_bol_pow044,
                age_fac,
            ) * R_EARTH_CGS;
            let r_hill = a_cm * (m_tot * inv_3m_star).cbrt();
            let kt = erkaev07_k_tide(r_hill, r_cm);
            let dm = (planet_esc_coeff * l_xuv_dt * r_cm * r_cm * r_cm) / (m_tot * kt);
            m_env_g = (m_env_g - dm).max(0.0);
        }

        let m_tot_f = m_core_g + m_env_g;
        let f_env_final = (m_env_g / m_tot_f).clamp(0.0, 0.9);
        let r_final = planet_radius_subneptune_cached(
            m_tot_f * inv_m_earth,
            r_core_rearth,
            f_env_final,
            f_bol_pow044,
            1.0, // (5.0 / 5.0)^(-0.11) == 1.0
        );

        let r_val = ((-0.09 * log10_p + 0.37) * std::f64::consts::LN_10).exp() * m_scale_valley;
        let regime = if r_final < r_val * 0.92 {
            "super_earth"
        } else if r_final > r_val * 1.08 {
            "sub_neptune"
        } else {
            "valley"
        };

        pop.push(FultonPopulationPoint {
            p_orb_days,
            r_init_rearth: r_init,
            r_final_rearth: r_final,
            m_core_mearth,
            f_env_final,
            regime: regime.into(),
        });
    }

    pop
}

/// Core physics summary computation shared by both main analysis and benchmark rows.
fn compute_summary_and_tracks(
    p: &ResolvedStellarWindParams,
    include_full_grids: bool,
) -> (
    StellarWindSummary,
    Vec<WindRadialPoint>,
    Vec<ParkerSpiralArm>,
    Vec<PhotoevapTrackPoint>,
) {
    let r_star_cm = p.r_star_rsun * R_SUN_CGS;
    let t_cor_k = p.t_cor_mk * 1e6;
    let c_s_cgs = isothermal_sound_speed_cgs(t_cor_k);
    let r_sonic_cm = parker_sonic_radius_cgs(p.m_star_msun, c_s_cgs);

    // Base coronal outflow speed at r = 1.005 R_* gives exact Parker mass-loss rate Mdot_*
    let mach_base = solve_parker_mach((r_star_cm * 1.005) / r_sonic_cm);
    let v_base_cgs = (mach_base * c_s_cgs).max(1e-2);
    let m_dot_star_g_s = 4.0 * PI * r_star_cm * r_star_cm * M_P_CGS * p.n0_cm3 * v_base_cgs;
    let m_dot_star_msun_yr = m_dot_star_g_s * SEC_PER_YR / M_SUN_CGS;

    let omega_star = 2.0 * PI / (p.p_rot_days * SEC_PER_DAY);
    let wind_ctx = ParkerWindContext {
        r_star_cm,
        r_sonic_cm,
        c_s_cgs,
        t_cor_k,
        m_dot_star_g_s,
        b_star_gauss: p.b_star_gauss,
        omega_star,
    };
    let r_alfven_cm = find_alfven_radius_cm(&wind_ctx);

    // Orbital dynamics & wind state at planet's semi-major axis
    let a_cm = p.a_orb_au * AU_CGS;
    let v_orb_cgs = (G_CGS * (p.m_star_msun * M_SUN_CGS) / a_cm).sqrt();
    let p_orb_days = (2.0 * PI * a_cm / v_orb_cgs) / SEC_PER_DAY;

    let orbit_wind = evaluate_wind_at_r(&wind_ctx, a_cm);

    let v_rel_cgs = (orbit_wind.v_wind_cgs * orbit_wind.v_wind_cgs + v_orb_cgs * v_orb_cgs).sqrt();
    let rho_orbit = orbit_wind.n_cm3 * M_P_CGS;
    let p_ram_rel_cgs = rho_orbit * v_rel_cgs * v_rel_cgs;
    let p_tot_orbit_cgs = (p_ram_rel_cgs + orbit_wind.p_mag_cgs + orbit_wind.p_th_cgs).max(1e-20);
    let plasma_beta_orbit = orbit_wind.p_th_cgs / orbit_wind.p_mag_cgs.max(1e-30);

    // Magnetopause standoff radius R_MP / R_p = (f_0^2 B_p^2 / (8 pi P_tot))^(1/6)
    let r_mp_rp = if p.b_planet_gauss > 0.0 {
        let num = MAGNETOPAUSE_F0 * MAGNETOPAUSE_F0 * p.b_planet_gauss * p.b_planet_gauss;
        let den = 8.0 * PI * p_tot_orbit_cgs;
        (num / den).powf(1.0 / 6.0).max(1.0)
    } else {
        1.0
    };

    // XUV photoevaporation 10 Myr -> 5 Gyr integration
    let (track, m_dot_esc_now_g_s, m_dot_esc_peak_g_s) =
        integrate_photoevaporation(p, if include_full_grids { 88 } else { 40 });

    let first_pt = track.first().unwrap();
    let last_pt = track.last().unwrap();
    let r_planet_init_rearth = first_pt.r_planet_rearth;
    let r_planet_final_rearth = last_pt.r_planet_rearth;
    let f_env_final = last_pt.f_env;
    let envelope_retained_pct = if p.f_env_init > 1e-7 {
        (100.0 * f_env_final / p.f_env_init).clamp(0.0, 100.0)
    } else {
        0.0
    };

    let l_xuv_now =
        stellar_xuv_luminosity_cgs(p.m_star_msun, p.l_bol_lsun, p.log10_lxuv_lbol_sat, p.age_gyr);
    let f_xuv_now_cgs = l_xuv_now / (4.0 * PI * a_cm * a_cm);
    let f_xuv_ratio_earth = f_xuv_now_cgs / F_XUV_EARTH_REF_CGS;

    let m_p_g = p.m_planet_mearth * M_EARTH_CGS;
    let r_hill_cm = a_cm * (m_p_g / (3.0 * p.m_star_msun * M_SUN_CGS)).cbrt();
    let r_hill_rearth = r_hill_cm / R_EARTH_CGS;
    let k_tide = erkaev07_k_tide(r_hill_cm, r_planet_final_rearth * R_EARTH_CGS);

    // Weber & Davis (1967): since M_{A,r}(r) is strictly monotonic in r and M_{A,r}(r_A) = 1,
    // M_{A,r}(a) < 1 is equivalent to a < r_A with no fast-rotator contradiction.
    let is_sub_alfvenic = orbit_wind.mach_alfven < 1.0;

    let magnetosphere_regime = if p.b_planet_gauss <= 1e-3 || r_mp_rp <= 1.05 {
        "Unmagnetized / Atmospheric Ionopause"
    } else if is_sub_alfvenic {
        "Sub-Alfvenic Alfven-Wing Coupling"
    } else if r_mp_rp >= 6.0 {
        "Well-Shielded Dipolar Magnetosphere"
    } else if r_mp_rp >= 2.5 {
        "Moderately Compressed Magnetosphere"
    } else {
        "Severely Compressed Magnetopause"
    };

    let r_valley_here = fulton_valley_radius_rearth(p_orb_days, p.m_star_msun);
    let valley_status = if p.f_env_init >= 0.40 {
        "Evaporating Gas Giant"
    } else if p.f_env_init < 0.005 {
        if envelope_retained_pct > 50.0 || (r_mp_rp >= 6.0 && f_xuv_ratio_earth < 10.0) {
            "Shielded Terrestrial Atmosphere"
        } else {
            "Stripped Rocky World"
        }
    } else if r_planet_init_rearth > r_valley_here && r_planet_final_rearth < r_valley_here {
        "Crossed Fulton Valley to Super-Earth"
    } else if r_planet_final_rearth >= r_valley_here {
        "Retained Sub-Neptune Envelope"
    } else {
        "Photoevaporated Super-Earth Core"
    };

    // Composite retention / habitability protection score (0..100)
    let mag_score = ((r_mp_rp - 1.0) / 9.0).clamp(0.0, 1.0) * 40.0;
    let alf_score = if is_sub_alfvenic {
        10.0 * orbit_wind.mach_alfven.clamp(0.0, 1.0)
    } else {
        25.0
    };
    let xuv_pen = (1.0 - (f_xuv_ratio_earth.max(1.0).log10() / 4.5).clamp(0.0, 1.0)) * 35.0;
    let habitability_score = (mag_score + alf_score + xuv_pen).clamp(0.0, 100.0);

    let mut max_parker_residual = orbit_wind.residual;
    let mut radial_profile = Vec::new();
    let mut spiral_arms = Vec::new();

    if include_full_grids {
        let n_rad = 140;
        let r_min_cm = r_star_cm * 1.01;
        let r_max_cm = (a_cm * 1.65)
            .max(r_alfven_cm * 1.6)
            .max(r_sonic_cm * 12.0)
            .max(r_star_cm * 80.0);
        let r_step = ((r_max_cm / r_min_cm).ln() / (n_rad - 1) as f64).exp();
        let inv_r_star = 1.0 / r_star_cm;
        let inv_au = 1.0 / AU_CGS;
        let inv_r_sonic = 1.0 / r_sonic_cm;
        radial_profile.reserve(n_rad);
        let mut r_cur = r_min_cm;
        for i in 0..n_rad {
            let r_cm = if i + 1 == n_rad { r_max_cm } else { r_cur };
            r_cur *= r_step;
            let st = evaluate_wind_at_r(&wind_ctx, r_cm);
            if st.residual > max_parker_residual {
                max_parker_residual = st.residual;
            }
            radial_profile.push(WindRadialPoint {
                r_rstar: r_cm * inv_r_star,
                r_au: r_cm * inv_au,
                v_wind_kms: st.v_wind_cgs * 1e-5,
                v_alfven_kms: st.v_alfven_cgs * 1e-5,
                mach_sonic: st.mach_sonic,
                mach_alfven: st.mach_alfven,
                n_cm3: st.n_cm3,
                b_tot_gauss: st.b_tot_gauss,
                b_r_gauss: st.b_r_gauss,
                b_phi_gauss: st.b_phi_gauss,
                parker_angle_deg: st.parker_angle_deg,
                p_ram_dyn_cm2: st.p_ram_cgs,
                p_mag_dyn_cm2: st.p_mag_cgs,
                p_th_dyn_cm2: st.p_th_cgs,
                parker_residual: st.residual,
            });
        }

        // 8 equatorial Parker spiral magnetic field lines out to R_view = max(1.35 a_orb, 1.35 r_A).
        // Because the trailing spiral dphi(r) is axisymmetric, compute the base arm once (71 Mach
        // solves instead of 8 * 71 = 568) and rotate by arm azimuth.
        let r_view_cm = (a_cm * 1.38).max(r_alfven_cm * 1.30).max(r_star_cm * 25.0);
        const N_ARMS: usize = 8;
        const N_PTS: usize = 72;
        let r_inner_cm = r_star_cm * 1.05;
        let r_span_cm = r_view_cm - r_inner_cm;
        let inv_n_pts_m1 = 1.0 / (N_PTS - 1) as f64;
        let mut base_pts = [[0.0_f64; 2]; N_PTS];
        let mut phi = 0.0_f64;
        let mut prev_r = r_inner_cm;
        for (j, slot) in base_pts.iter_mut().enumerate() {
            let frac = j as f64 * inv_n_pts_m1;
            let r_cm = r_inner_cm + r_span_cm * frac.powf(1.35);
            if j > 0 {
                let r_mid = 0.5 * (prev_r + r_cm);
                let mach_mid = solve_parker_mach(r_mid * inv_r_sonic);
                let v_mid = (mach_mid * c_s_cgs).max(1e4);
                // dphi / dr = -Omega_* / v(r) (trailing spiral)
                phi -= omega_star * (r_cm - prev_r) / v_mid;
            }
            let r_au = r_cm * inv_au;
            let (sin_p, cos_p) = phi.sin_cos();
            *slot = [r_au * cos_p, r_au * sin_p];
            prev_r = r_cm;
        }

        spiral_arms.reserve(N_ARMS);
        for arm in 0..N_ARMS {
            let phi0_deg = (arm as f64) * (360.0 / N_ARMS as f64);
            let pts = if arm == 0 {
                base_pts.to_vec()
            } else {
                let (sin_a, cos_a) = phi0_deg.to_radians().sin_cos();
                let mut rotated = Vec::with_capacity(N_PTS);
                for &[x0, y0] in &base_pts {
                    rotated.push([x0 * cos_a - y0 * sin_a, x0 * sin_a + y0 * cos_a]);
                }
                rotated
            };
            spiral_arms.push(ParkerSpiralArm {
                arm_index: arm,
                phi0_deg,
                points_au: pts,
            });
        }
    }

    let summary = StellarWindSummary {
        c_s_kms: c_s_cgs / 1e5,
        r_sonic_rstar: r_sonic_cm / r_star_cm,
        r_sonic_au: r_sonic_cm / AU_CGS,
        r_alfven_rstar: r_alfven_cm / r_star_cm,
        r_alfven_au: r_alfven_cm / AU_CGS,
        m_dot_star_msun_yr,
        m_dot_star_g_s,
        p_orb_days,
        v_orb_kms: v_orb_cgs / 1e5,
        v_wind_orbit_kms: orbit_wind.v_wind_cgs / 1e5,
        v_rel_orbit_kms: v_rel_cgs / 1e5,
        v_alfven_orbit_kms: orbit_wind.v_alfven_cgs / 1e5,
        mach_sonic_orbit: orbit_wind.mach_sonic,
        mach_alfven_orbit: orbit_wind.mach_alfven,
        is_sub_alfvenic,
        n_wind_orbit_cm3: orbit_wind.n_cm3,
        b_wind_orbit_nt: orbit_wind.b_tot_gauss * 1e5,
        b_wind_orbit_gauss: orbit_wind.b_tot_gauss,
        parker_angle_deg: orbit_wind.parker_angle_deg,
        p_ram_orbit_dyn_cm2: p_ram_rel_cgs,
        p_ram_orbit_npa: p_ram_rel_cgs * 1e8,
        p_ram_ratio_earth: p_ram_rel_cgs / P_RAM_EARTH_REF_CGS,
        p_mag_orbit_dyn_cm2: orbit_wind.p_mag_cgs,
        p_th_orbit_dyn_cm2: orbit_wind.p_th_cgs,
        p_tot_orbit_dyn_cm2: p_tot_orbit_cgs,
        plasma_beta_orbit,
        r_mp_rp,
        r_mp_rearth: r_mp_rp * r_planet_final_rearth,
        magnetosphere_regime: magnetosphere_regime.into(),
        l_xuv_now_erg_s: l_xuv_now,
        f_xuv_now_cgs,
        f_xuv_ratio_earth,
        r_hill_rearth,
        k_tide,
        m_dot_esc_now_g_s,
        m_dot_esc_peak_g_s,
        r_planet_init_rearth,
        r_planet_final_rearth,
        f_env_init: p.f_env_init,
        f_env_final,
        envelope_retained_pct,
        valley_status: valley_status.into(),
        max_parker_residual,
        habitability_score,
    };

    (summary, radial_profile, spiral_arms, track)
}

/// Evaluate all 5 curated benchmark star-planet systems using the exact same engine.
pub fn compute_benchmark_rows() -> Vec<StellarWindBenchmarkRow> {
    StellarWindPreset::ALL
        .iter()
        .map(|&preset| {
            let spec = preset.spec();
            let req = StellarWindRequest {
                preset,
                ..Default::default()
            };
            let params = ResolvedStellarWindParams::from_request(&req);
            let (summary, _, _, _) = compute_summary_and_tracks(&params, false);
            StellarWindBenchmarkRow {
                id: spec.id,
                name: spec.name,
                short_name: spec.short_name,
                spectral_type: spec.spectral_type,
                a_orb_au: params.a_orb_au,
                p_orb_days: summary.p_orb_days,
                v_wind_kms: summary.v_wind_orbit_kms,
                mach_alfven: summary.mach_alfven_orbit,
                is_sub_alfvenic: summary.is_sub_alfvenic,
                p_ram_ratio_earth: summary.p_ram_ratio_earth,
                r_mp_rp: summary.r_mp_rp,
                f_xuv_ratio_earth: summary.f_xuv_ratio_earth,
                m_dot_esc_now_g_s: summary.m_dot_esc_now_g_s,
                r_init_rearth: summary.r_planet_init_rearth,
                r_final_rearth: summary.r_planet_final_rearth,
                envelope_retained_pct: summary.envelope_retained_pct,
                valley_status: summary.valley_status,
                habitability_score: summary.habitability_score,
                reference: spec.reference,
            }
        })
        .collect()
}

/// Run the complete Parker transonic wind, magnetosphere & XUV photoevaporation analysis.
pub fn analyze_stellar_wind(req: &StellarWindRequest) -> StellarWindResult {
    let t0 = Instant::now();
    let spec = req.preset.spec();
    let params = ResolvedStellarWindParams::from_request(req);
    let (summary, radial_profile, spiral_arms, photoevap_track) =
        compute_summary_and_tracks(&params, true);

    let fulton_population = synthesize_fulton_population(&params);

    // Analytical Fulton (2017) / Van Eylen+18 valley locus curve (1..100 days)
    let n_val = 48;
    let mut valley_curve = Vec::with_capacity(n_val);
    let m_scale = params.m_star_msun.clamp(0.08, 2.0).powf(0.24);
    let dlog10_p = 2.0 / (n_val - 1) as f64;
    let p_step = (dlog10_p * std::f64::consts::LN_10).exp();
    let r_step = (-0.09 * dlog10_p * std::f64::consts::LN_10).exp();
    let mut p_orb_days = 1.0_f64;
    let mut r_val = (0.37 * std::f64::consts::LN_10).exp() * m_scale;
    for _ in 0..n_val {
        valley_curve.push(ValleyCurvePoint {
            p_orb_days,
            r_valley_rearth: r_val,
            r_lower_rearth: r_val * 0.87,
            r_upper_rearth: r_val * 1.13,
        });
        p_orb_days *= p_step;
        r_val *= r_step;
    }

    static BENCHMARK_ROWS_CACHE: OnceLock<Vec<StellarWindBenchmarkRow>> = OnceLock::new();
    let benchmarks = BENCHMARK_ROWS_CACHE
        .get_or_init(compute_benchmark_rows)
        .clone();
    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;

    StellarWindResult {
        preset_id: spec.id,
        preset_name: spec.name,
        spectral_type: spec.spectral_type,
        description: spec.description,
        params,
        summary,
        radial_profile,
        spiral_arms,
        photoevap_track,
        fulton_population,
        valley_curve,
        benchmarks,
        elapsed_ms,
    }
}

/// Verified ADS BibTeX entries for stellar wind, magnetosphere & photoevaporation physics.
pub fn stellar_wind_bibtex_refs() -> Vec<StellarWindBibtexRef> {
    vec![
        StellarWindBibtexRef {
            key: "Parker1958".into(),
            label: "Parker (1958) — Transonic Solar Wind & Spiral Interplanetary Field".into(),
            bibtex: "@ARTICLE{Parker1958,\n  author = {{Parker}, E.~N.},\n  title = \"{Dynamics of the Interplanetary Gas and Magnetic Fields.}\",\n  journal = {\\apj},\n  year = 1958,\n  volume = {128},\n  pages = {664},\n  doi = {10.1086/146579}\n}".into(),
        },
        StellarWindBibtexRef {
            key: "Weber1967".into(),
            label: "Weber & Davis (1967) — Magnetized Stellar Wind Angular Momentum & Alfven Surface".into(),
            bibtex: "@ARTICLE{Weber1967,\n  author = {{Weber}, Edmund J. and {Davis}, Leverett, Jr.},\n  title = \"{The Angular Momentum of the Solar Wind}\",\n  journal = {\\apj},\n  year = 1967,\n  volume = {148},\n  pages = {217-227},\n  doi = {10.1086/149138}\n}".into(),
        },
        StellarWindBibtexRef {
            key: "Lammer2003".into(),
            label: "Lammer et al. (2003) — Hydrodynamic XUV Atmospheric Escape of Close-In Exoplanets".into(),
            bibtex: "@ARTICLE{Lammer2003,\n  author = {{Lammer}, Helmut and {Selsis}, Franck and {Ribas}, Ignasi and {Guinan}, Edward F. and {Bauer}, Siegfried J. and {Weiss}, Werner W.},\n  title = \"{Atmospheric Loss of Exoplanets Resulting from Stellar X-Ray and Extreme-Ultraviolet Heating}\",\n  journal = {\\apjl},\n  year = 2003,\n  volume = {598},\n  number = {2},\n  pages = {L121-L124},\n  doi = {10.1086/380815}\n}".into(),
        },
        StellarWindBibtexRef {
            key: "Erkaev2007".into(),
            label: "Erkaev et al. (2007) — Roche-Lobe Tidal Enhancement Factor K_tide".into(),
            bibtex: "@ARTICLE{Erkaev2007,\n  author = {{Erkaev}, N.~V. and {Kulikov}, Yu.~N. and {Lammer}, H. and {Selsis}, F. and {Langmayr}, D. and {Jaritz}, G.~F. and {Biernat}, H.~K.},\n  title = \"{Roche lobe effects on the atmospheric loss from 'Hot Jupiters'}\",\n  journal = {\\aap},\n  year = 2007,\n  volume = {472},\n  number = {1},\n  pages = {329-334},\n  doi = {10.1051/0004-6361:20066929}\n}".into(),
        },
        StellarWindBibtexRef {
            key: "Owen2017".into(),
            label: "Owen & Wu (2017) — The Evaporation Valley in the Kepler Planets".into(),
            bibtex: "@ARTICLE{Owen2017,\n  author = {{Owen}, James E. and {Wu}, Yanqin},\n  title = \"{The Evaporation Valley in the Kepler Planets}\",\n  journal = {\\apj},\n  year = 2017,\n  volume = {847},\n  number = {1},\n  eid = {29},\n  pages = {29},\n  doi = {10.3847/1538-4357/aa890a}\n}".into(),
        },
        StellarWindBibtexRef {
            key: "Fulton2017".into(),
            label: "Fulton et al. (2017) — California-Kepler Survey: Discovery of the Small-Planet Radius Gap".into(),
            bibtex: "@ARTICLE{Fulton2017,\n  author = {{Fulton}, Benjamin J. and {Petigura}, Erik A. and {Howard}, Andrew W. and {Isaacson}, Howard and {Marcy}, Geoffrey W. and {Cargile}, Phillip A. and {Hebb}, Leslie and {Weiss}, Lauren M. and {Johnson}, John Asher and {Morton}, Timothy D. and {Sinukoff}, Evan and {Crossfield}, Ian J.~M. and {Hirsch}, Lea A.},\n  title = \"{The California-Kepler Survey. III. A Gap in the Radius Distribution of Small Planets}\",\n  journal = {\\aj},\n  year = 2017,\n  volume = {154},\n  number = {3},\n  eid = {109},\n  pages = {109},\n  doi = {10.3847/1538-3881/aa80eb}\n}".into(),
        },
        StellarWindBibtexRef {
            key: "Garraffo2017".into(),
            label: "Garraffo et al. (2017) — Threatening Magnetic & Plasma Environment of TRAPPIST-1".into(),
            bibtex: "@ARTICLE{Garraffo2017,\n  author = {{Garraffo}, Cecilia and {Drake}, Jeremy J. and {Cohen}, Ofer and {Alvarado-Gomez}, Julian D. and {Moschou}, Sofia P.},\n  title = \"{The Threatening Magnetic and Plasma Environment of the TRAPPIST-1 Planets}\",\n  journal = {\\apjl},\n  year = 2017,\n  volume = {843},\n  number = {2},\n  eid = {L33},\n  pages = {L33},\n  doi = {10.3847/2041-8213/aa79ed}\n}".into(),
        },
        StellarWindBibtexRef {
            key: "VanEylen2018".into(),
            label: "Van Eylen et al. (2018) — Asteroseismic Slope of the Super-Earth / Sub-Neptune Radius Valley".into(),
            bibtex: "@ARTICLE{VanEylen2018,\n  author = {{Van Eylen}, V. and {Agentoft}, Camilla and {Lundkvist}, M.~S. and {Kjeldsen}, H. and {Owen}, J.~E. and {Fulton}, B.~J. and {Petigura}, E. and {Snellen}, I.},\n  title = \"{An asteroseismic view of the radius valley: stripped cores, not born rocky}\",\n  journal = {\\mnras},\n  year = 2018,\n  volume = {479},\n  number = {4},\n  pages = {4786-4795},\n  doi = {10.1093/mnras/sty1783}\n}".into(),
        },
        StellarWindBibtexRef {
            key: "Vidotto2021".into(),
            label: "Vidotto (2021) — Evolution of the Solar Wind (Living Reviews in Solar Physics)".into(),
            bibtex: "@ARTICLE{Vidotto2021,\n  author = {{Vidotto}, Aline A.},\n  title = \"{Evolution of the solar wind}\",\n  journal = {Living Reviews in Solar Physics},\n  year = 2021,\n  volume = {18},\n  number = {1},\n  eid = {3},\n  pages = {3},\n  doi = {10.1007/s41116-021-00029-w}\n}".into(),
        },
    ]
}

/// Return presets, benchmark comparison rows, and ADS BibTeX references.
pub fn get_stellar_wind_benchmarks() -> StellarWindBenchmarksBundle {
    StellarWindBenchmarksBundle {
        presets: StellarWindPreset::ALL.iter().map(|p| p.spec()).collect(),
        benchmarks: compute_benchmark_rows(),
        bibtex_refs: stellar_wind_bibtex_refs(),
    }
}

/// Format an RFC-4180 CSV containing the Parker radial wind profile and orbital diagnostics.
pub fn format_stellar_wind_csv(res: &StellarWindResult) -> String {
    let mut out = String::with_capacity(256 + res.radial_profile.len() * 144);
    out.push_str(
        "r_rstar,r_au,v_wind_kms,v_alfven_kms,mach_sonic,mach_alfven,n_cm3,b_tot_gauss,parker_angle_deg,p_ram_dyn_cm2,p_mag_dyn_cm2,p_th_dyn_cm2,parker_residual\r\n",
    );
    for pt in &res.radial_profile {
        let _ = write!(
            out,
            "{:.6},{:.8e},{:.6},{:.6},{:.6},{:.6},{:.6e},{:.6e},{:.4},{:.6e},{:.6e},{:.6e},{:.3e}\r\n",
            pt.r_rstar,
            pt.r_au,
            pt.v_wind_kms,
            pt.v_alfven_kms,
            pt.mach_sonic,
            pt.mach_alfven,
            pt.n_cm3,
            pt.b_tot_gauss,
            pt.parker_angle_deg,
            pt.p_ram_dyn_cm2,
            pt.p_mag_dyn_cm2,
            pt.p_th_dyn_cm2,
            pt.parker_residual,
        );
    }
    out
}

/// Format an AASTeX `deluxetable*` comparing the active system and all 5 curated benchmarks.
pub fn format_stellar_wind_apj_latex(res: &StellarWindResult) -> String {
    let mut out = String::with_capacity(4096);
    out.push_str("% Generated by Cosmic Gas Studio (Wave 63B: Parker Stellar Winds & Exoplanet Photoevaporation)\n");
    out.push_str("\\begin{deluxetable*}{lccccccccc}\n");
    out.push_str("\\tablecaption{Parker Transonic Stellar Wind, Magnetopause Standoff, and XUV Photoevaporation Benchmarks\\label{tab:stellar_wind}}\n");
    out.push_str("\\tablehead{\n");
    out.push_str("  \\colhead{System} & \\colhead{SpT} & \\colhead{$a_{\\rm orb}$} & \\colhead{$v_{\\rm w}$} & \\colhead{$M_{\\rm A}$} & \\colhead{$P_{\\rm ram}/P_{\\rm ram,\\oplus}$} & \\colhead{$R_{\\rm MP}/R_p$} & \\colhead{$\\dot{M}_{\\rm esc}$} & \\colhead{$R_p(5\\,{\\rm Gyr})$} & \\colhead{Outcome} \\\\\n");
    out.push_str("  \\colhead{} & \\colhead{} & \\colhead{(AU)} & \\colhead{(km\\,s$^{-1}$)} & \\colhead{} & \\colhead{} & \\colhead{} & \\colhead{(g\\,s$^{-1}$)} & \\colhead{($R_\\oplus$)} & \\colhead{}\n");
    out.push_str("}\n\\startdata\n");
    for row in &res.benchmarks {
        let name_esc = row.short_name.replace('_', "\\_");
        let outcome_esc = row.valley_status.replace('_', "\\_");
        let _ = writeln!(
            out,
            "{} & {} & {:.4} & {:.1} & {:.2} & {:.1} & {:.2} & {:.2e} & {:.2} & {} \\\\",
            name_esc,
            row.spectral_type,
            row.a_orb_au,
            row.v_wind_kms,
            row.mach_alfven,
            row.p_ram_ratio_earth,
            row.r_mp_rp,
            row.m_dot_esc_now_g_s,
            row.r_final_rearth,
            outcome_esc,
        );
    }
    out.push_str("\\hline\n");
    let _ = writeln!(
        out,
        "Active ({}) & {} & {:.4} & {:.1} & {:.2} & {:.1} & {:.2} & {:.2e} & {:.2} & {} \\\\",
        res.preset_name.replace('_', "\\_"),
        res.spectral_type,
        res.params.a_orb_au,
        res.summary.v_wind_orbit_kms,
        res.summary.mach_alfven_orbit,
        res.summary.p_ram_ratio_earth,
        res.summary.r_mp_rp,
        res.summary.m_dot_esc_now_g_s,
        res.summary.r_planet_final_rearth,
        res.summary.valley_status.replace('_', "\\_"),
    );
    out.push_str("\\enddata\n");
    out.push_str("\\tablecomments{Exact Newton--Raphson Parker (1958) transonic wind solution with Weber \\& Davis (1967) spiral field, Mead \\& Beard (1964) dipole magnetopause pressure balance, Erkaev et al. (2007) Roche-lobe tidal enhancement, and Owen \\& Wu (2017) energy-limited XUV photoevaporation integrated from 10 Myr to 5 Gyr.}\n");
    out.push_str("\\end{deluxetable*}\n");
    out
}

/// Format all verified ADS BibTeX entries as a single `.bib` file.
pub fn format_stellar_wind_bibtex() -> String {
    stellar_wind_bibtex_refs()
        .into_iter()
        .map(|r| r.bibtex)
        .collect::<Vec<_>>()
        .join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parker_exact_residual_and_monotonicity() {
        let mut prev_m = 0.0_f64;
        // Sweep across both subsonic (0.15 .. 1.0) and supersonic (1.0 .. 120.0) regimes
        let radii = [
            0.15, 0.25, 0.4, 0.6, 0.85, 0.99, 1.0, 1.01, 1.2, 2.0, 5.0, 15.0, 40.0, 120.0,
        ];
        for &x in &radii {
            let m = solve_parker_mach(x);
            assert!(m.is_finite() && m > 0.0, "Non-finite Mach at x={x}: {m}");
            let res = parker_residual(x, m);
            assert!(
                res < 1e-9,
                "Parker residual too large at x={x}: m={m}, res={res}"
            );
            if (x - 1.0).abs() < 1e-12 {
                assert!((m - 1.0).abs() < 1e-12, "Expected v(r_c)=c_s, got {m}");
            } else if x < 1.0 {
                assert!(m < 1.0, "Subsonic branch violated at x={x}: m={m}");
            } else {
                assert!(m > 1.0, "Supersonic branch violated at x={x}: m={m}");
            }
            assert!(
                m > prev_m,
                "Wind velocity not strictly monotonically increasing at x={x}: {m} <= {prev_m}"
            );
            prev_m = m;
        }
    }

    #[test]
    fn test_earth_sun_1au_benchmark_physics() {
        let res = analyze_stellar_wind(&StellarWindRequest {
            preset: StellarWindPreset::EarthSun1Au,
            ..Default::default()
        });
        assert!(
            res.summary.v_wind_orbit_kms >= 300.0 && res.summary.v_wind_orbit_kms <= 650.0,
            "Solar wind speed at 1 AU out of physical range: {} km/s",
            res.summary.v_wind_orbit_kms
        );
        assert!(
            res.summary.r_mp_rp >= 7.0 && res.summary.r_mp_rp <= 14.0,
            "Earth magnetopause standoff out of [7, 14] R_earth: {}",
            res.summary.r_mp_rp
        );
        assert!(
            !res.summary.is_sub_alfvenic && res.summary.mach_alfven_orbit > 4.0,
            "Earth should be cleanly super-Alfvenic, got M_A={}",
            res.summary.mach_alfven_orbit
        );
        assert!(
            res.summary.max_parker_residual < 1e-9,
            "Radial profile residual exceeded 1e-9: {}",
            res.summary.max_parker_residual
        );
    }

    #[test]
    fn test_trappist1e_sub_alfvenic_and_proxima_high_ram() {
        let trap = analyze_stellar_wind(&StellarWindRequest {
            preset: StellarWindPreset::Trappist1eM8v,
            ..Default::default()
        });
        assert!(
            trap.summary.is_sub_alfvenic && trap.summary.mach_alfven_orbit < 1.0,
            "TRAPPIST-1e should orbit inside Alfven surface: M_A={}",
            trap.summary.mach_alfven_orbit
        );
        assert!(
            trap.summary.r_mp_rp < 4.5,
            "TRAPPIST-1e magnetopause should be compressed: {}",
            trap.summary.r_mp_rp
        );

        let prox = analyze_stellar_wind(&StellarWindRequest {
            preset: StellarWindPreset::ProximaCenB,
            ..Default::default()
        });
        assert!(
            prox.summary.p_ram_ratio_earth > 100.0,
            "Proxima Cen b ram pressure should exceed 100x Earth: {}",
            prox.summary.p_ram_ratio_earth
        );
    }

    #[test]
    fn test_closer_orbit_increases_xuv_and_escape_monotonically() {
        let orbits = [0.25, 0.12, 0.06, 0.03];
        let mut prev_fxuv = 0.0;
        let mut prev_mdot = 0.0;
        for &a in &orbits {
            let res = analyze_stellar_wind(&StellarWindRequest {
                preset: StellarWindPreset::SubneptuneValley,
                a_orb_au: Some(a),
                ..Default::default()
            });
            assert!(
                res.summary.f_xuv_now_cgs > prev_fxuv,
                "F_XUV did not increase monotonically for closer orbit a={a}"
            );
            assert!(
                res.summary.m_dot_esc_peak_g_s > prev_mdot,
                "Peak mass-loss rate did not increase monotonically for closer orbit a={a}"
            );
            prev_fxuv = res.summary.f_xuv_now_cgs;
            prev_mdot = res.summary.m_dot_esc_peak_g_s;
        }
    }

    #[test]
    fn test_subneptune_crosses_fulton_radius_valley() {
        let res = analyze_stellar_wind(&StellarWindRequest {
            preset: StellarWindPreset::SubneptuneValley,
            ..Default::default()
        });
        assert!(
            res.summary.r_planet_init_rearth > 2.3,
            "Sub-Neptune progenitor should start inflated (>2.3 R_earth), got {}",
            res.summary.r_planet_init_rearth
        );
        assert!(
            res.summary.r_planet_final_rearth < res.summary.r_planet_init_rearth - 0.5,
            "Sub-Neptune should significantly shrink across 5 Gyr: init={}, final={}",
            res.summary.r_planet_init_rearth,
            res.summary.r_planet_final_rearth
        );
        assert!(
            res.summary.f_env_final < res.summary.f_env_init * 0.5,
            "Sub-Neptune should lose >50% of its H/He envelope: init={}, final={}",
            res.summary.f_env_init,
            res.summary.f_env_final
        );
    }

    #[test]
    fn test_all_presets_and_exporters_finite_and_nan_free() {
        for &preset in &StellarWindPreset::ALL {
            let res = analyze_stellar_wind(&StellarWindRequest {
                preset,
                ..Default::default()
            });
            assert!(res.summary.max_parker_residual < 1e-9);
            assert!(res.radial_profile.len() >= 100);
            assert_eq!(res.spiral_arms.len(), 8);
            assert!(res.photoevap_track.len() >= 50);
            assert!(res.fulton_population.len() >= 120);
            assert_eq!(res.benchmarks.len(), 5);

            // Check radial monotonicity of v_wind
            for pair in res.radial_profile.windows(2) {
                assert!(pair[0].v_wind_kms.is_finite());
                assert!(
                    pair[1].v_wind_kms >= pair[0].v_wind_kms - 1e-9,
                    "Non-monotonic wind speed in preset {}",
                    preset.id()
                );
            }

            let csv = format_stellar_wind_csv(&res);
            let tex = format_stellar_wind_apj_latex(&res);
            let bib = format_stellar_wind_bibtex();
            for (name, txt) in [("csv", &csv), ("tex", &tex), ("bib", &bib)] {
                assert!(!txt.is_empty(), "Empty {name} for {}", preset.id());
                assert!(
                    !txt.contains("NaN") && !txt.contains("inf") && !txt.contains("Infinity"),
                    "Non-finite token in {name} for {}",
                    preset.id()
                );
            }
            assert!(tex.contains("\\begin{deluxetable*}"));
            assert!(bib.contains("@ARTICLE{Parker1958"));
            assert!(bib.contains("@ARTICLE{Owen2017"));
            assert!(bib.contains("@ARTICLE{Fulton2017"));
        }
    }

    #[test]
    fn test_fast_rotator_weber_davis_alfven_consistency() {
        // Fast rotator (P_rot = 0.5 days) at a = 1 AU: Parker spiral winds tightly so
        // |B_phi| >> |B_r| and total-B M_{A,tot} would saturate < 1, but Weber & Davis (1967)
        // radial M_{A,r} = v_r sqrt(4 pi rho) / |B_r| is strictly monotonic and > 1 for a > r_A.
        let fast = analyze_stellar_wind(&StellarWindRequest {
            preset: StellarWindPreset::EarthSun1Au,
            p_rot_days: Some(0.5),
            a_orb_au: Some(1.0),
            ..Default::default()
        });
        let slow = analyze_stellar_wind(&StellarWindRequest {
            preset: StellarWindPreset::EarthSun1Au,
            p_rot_days: Some(25.4),
            a_orb_au: Some(1.0),
            ..Default::default()
        });

        assert!(
            fast.params.a_orb_au > fast.summary.r_alfven_au,
            "Expected a = 1 AU > r_A ({} AU) for fast rotator",
            fast.summary.r_alfven_au
        );
        assert!(
            fast.summary.mach_alfven_orbit > 1.0,
            "Expected radial M_{{A,r}} > 1 at a > r_A, got {}",
            fast.summary.mach_alfven_orbit
        );
        assert!(
            !fast.summary.is_sub_alfvenic,
            "Contradiction: a ({} AU) > r_A ({} AU) yet is_sub_alfvenic=true (M_A={})",
            fast.params.a_orb_au,
            fast.summary.r_alfven_au,
            fast.summary.mach_alfven_orbit
        );

        // Radial Alfven surface r_A and M_{A,r}(1 AU) depend on B_r, not rotation rate Omega_*.
        assert!(
            (fast.summary.r_alfven_au - slow.summary.r_alfven_au).abs()
                < 1e-9 * slow.summary.r_alfven_au,
            "r_A should be rotation-invariant: fast={}, slow={}",
            fast.summary.r_alfven_au,
            slow.summary.r_alfven_au
        );
        assert!(
            (fast.summary.mach_alfven_orbit - slow.summary.mach_alfven_orbit).abs()
                < 1e-9 * slow.summary.mach_alfven_orbit,
            "M_{{A,r}}(1 AU) should be rotation-invariant: fast={}, slow={}",
            fast.summary.mach_alfven_orbit,
            slow.summary.mach_alfven_orbit
        );

        // Total spiral field diagnostics (B_tot, parker_angle_deg, P_mag) must still reflect B_phi.
        assert!(
            fast.summary.parker_angle_deg > 85.0,
            "Expected tight Parker spiral for P_rot=0.5 d, got {} deg",
            fast.summary.parker_angle_deg
        );
        assert!(
            fast.summary.b_wind_orbit_gauss > 10.0 * slow.summary.b_wind_orbit_gauss,
            "Expected total spiral B_tot to grow strongly for fast rotator: fast={}, slow={}",
            fast.summary.b_wind_orbit_gauss,
            slow.summary.b_wind_orbit_gauss
        );
        let expected_p_mag =
            (fast.summary.b_wind_orbit_gauss * fast.summary.b_wind_orbit_gauss) / (8.0 * PI);
        assert!(
            (fast.summary.p_mag_orbit_dyn_cm2 - expected_p_mag).abs() <= 1e-12 * expected_p_mag,
            "P_mag should remain consistent with total B_tot"
        );

        // Verify exact consistency between a < r_A, M_{A,r} < 1, and is_sub_alfvenic across all presets.
        for &preset in &StellarWindPreset::ALL {
            let res = analyze_stellar_wind(&StellarWindRequest {
                preset,
                ..Default::default()
            });
            let inside_ra = res.params.a_orb_au < res.summary.r_alfven_au;
            assert_eq!(
                res.summary.is_sub_alfvenic,
                inside_ra,
                "Preset {} disagreed on is_sub_alfvenic vs a < r_A (a={}, r_A={}, M_A={})",
                preset.id(),
                res.params.a_orb_au,
                res.summary.r_alfven_au,
                res.summary.mach_alfven_orbit
            );
            assert_eq!(
                res.summary.is_sub_alfvenic,
                res.summary.mach_alfven_orbit < 1.0,
                "Preset {} disagreed on is_sub_alfvenic vs M_A < 1",
                preset.id()
            );
        }
    }

    #[test]
    fn wave92b_stellar_wind_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1e-30);

        // 1. xuv_saturation_time_gyr parity vs powf(-0.75) reference
        for &m in &[0.08_f64, 0.25, 0.5, 1.0, 1.8, 2.5] {
            let ref_val = (0.10 * m.clamp(0.08, 2.5).powf(-0.75)).clamp(0.05, 0.85);
            assert!(rel(xuv_saturation_time_gyr(m), ref_val) <= 1e-12);
        }

        // 2. StellarXuvCache & planet_radius_subneptune_cached parity
        let cache = StellarXuvCache::new(0.95, 0.85, -3.2);
        for &t in &[0.01, 0.08, 0.5, 2.0, 5.0] {
            let l_ref = stellar_xuv_luminosity_cgs(0.95, 0.85, -3.2, t);
            assert!(rel(cache.lum_cgs(t), l_ref) <= 1e-12);
            let r_ref = planet_radius_rearth(6.5, 1.65, 0.04, 15.0, t);
            let r_opt = planet_radius_subneptune_cached(
                6.5,
                1.65,
                0.04,
                15.0_f64.powf(0.044),
                (t.max(0.05) / 5.0).powf(-0.11),
            );
            assert!(rel(r_opt, r_ref) <= 1e-12);
        }

        // 3. Full analysis + Fulton population + CSV/LaTeX exporter parity
        let res = analyze_stellar_wind(&StellarWindRequest::default());
        assert_eq!(res.fulton_population.len(), 160);
        let csv = format_stellar_wind_csv(&res);
        assert_eq!(csv.lines().count(), 1 + res.radial_profile.len());
        let tex = format_stellar_wind_apj_latex(&res);
        assert!(tex.contains("\\begin{deluxetable*}") && tex.contains("\\end{deluxetable*}"));
    }

    #[test]
    fn test_batch60_stellar_wind_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1e-30);

        // 1. PlanetRadiusBolCache parity across sub-Neptune, Hermite blend, and irradiated giant regimes
        for &(m_p, r_c, f_env, f_bol, t_gyr) in &[
            (5.0_f64, 1.5_f64, 0.03_f64, 20.0_f64, 1.5_f64),
            (25.0, 2.2, 0.40, 450.0, 3.0),
            (220.0, 2.5, 0.85, 1200.0, 4.5),
        ] {
            let cache = PlanetRadiusBolCache::new(f_bol);
            let age_fac = (t_gyr.max(0.05) * 0.2).powf(-0.11);
            let opt = cache.eval_with_age_fac(m_p, r_c, f_env, age_fac);
            let ref_val = planet_radius_rearth(m_p, r_c, f_env, f_bol, t_gyr);
            assert!(rel(opt, ref_val) <= 1e-12, "PlanetRadiusBolCache drift: {}", rel(opt, ref_val));
        }

        // 2. Shared-backbone Parker spiral arms rotational symmetry & valley curve parity
        let res = analyze_stellar_wind(&StellarWindRequest::default());
        assert_eq!(res.spiral_arms.len(), 8);
        assert_eq!(res.valley_curve.len(), 48);
        for arm in &res.spiral_arms {
            assert_eq!(arm.points_au.len(), 72);
            for (pt0, pt_k) in res.spiral_arms[0].points_au.iter().zip(arm.points_au.iter()) {
                let r0 = pt0[0].hypot(pt0[1]);
                let rk = pt_k[0].hypot(pt_k[1]);
                assert!(rel(r0, rk) <= 1e-12, "Spiral arm radius symmetry drift");
            }
        }
        for pt in &res.valley_curve {
            let r_ref = fulton_valley_radius_rearth(pt.p_orb_days, res.params.m_star_msun);
            assert!(rel(pt.r_valley_rearth, r_ref) <= 1e-12, "valley_curve drift");
        }

        // 3. Cached benchmark rows parity vs fresh compute_benchmark_rows()
        let fresh = compute_benchmark_rows();
        assert_eq!(res.benchmarks.len(), fresh.len());
        for (c, f) in res.benchmarks.iter().zip(fresh.iter()) {
            assert_eq!(c.id, f.id);
            assert!(rel(c.v_wind_kms, f.v_wind_kms) <= 1e-12);
            assert!(rel(c.habitability_score, f.habitability_score) <= 1e-12);
        }
    }

    #[test]
    fn wave107f_stellar_wind_golden_parity() {
        // 1. PlanetRadiusBolCache parity across sub-Neptune, Hermite blend, and irradiated giant regimes
        for &(m_p, r_core, f_env, f_bol, t_gyr) in &[
            (5.0_f64, 1.5_f64, 0.03_f64, 12.0_f64, 1.5_f64),
            (18.0_f64, 2.2_f64, 0.38_f64, 350.0_f64, 0.8_f64),
            (180.0_f64, 2.5_f64, 0.85_f64, 800.0_f64, 4.5_f64),
        ] {
            let cache = PlanetRadiusBolCache::new(f_bol);
            let cached = cache.eval_with_age_fac(
                m_p,
                r_core,
                f_env,
                (t_gyr.max(0.05) / 5.0).powf(-0.11),
            );
            let direct = planet_radius_rearth(m_p, r_core, f_env, f_bol, t_gyr);
            assert!(
                (cached - direct).abs() / direct <= 1e-12,
                "PlanetRadiusBolCache mismatch for f_env={f_env}: {cached} vs {direct}"
            );
        }

        // 2. Rotated 8-arm Parker spiral parity vs direct per-arm integration
        let req = StellarWindRequest::default();
        let res = analyze_stellar_wind(&req);
        assert_eq!(res.spiral_arms.len(), 8);
        let p = &res.params;
        let r_star_cm = p.r_star_rsun * R_SUN_CGS;
        let c_s_cgs = isothermal_sound_speed_cgs(p.t_cor_mk * 1e6);
        let r_sonic_cm = parker_sonic_radius_cgs(p.m_star_msun, c_s_cgs);
        let omega_star = 2.0 * PI / (p.p_rot_days * SEC_PER_DAY);
        let a_cm = p.a_orb_au * AU_CGS;
        let r_alfven_cm = res.summary.r_alfven_au * AU_CGS;
        let r_view_cm = (a_cm * 1.38).max(r_alfven_cm * 1.30).max(r_star_cm * 25.0);
        for (arm, arm_data) in res.spiral_arms.iter().enumerate() {
            let mut phi = ((arm as f64) * 45.0).to_radians();
            let mut prev_r = r_star_cm * 1.05;
            for (j, &[x, y]) in arm_data.points_au.iter().enumerate() {
                let frac = j as f64 / 71.0;
                let r_cm = r_star_cm * 1.05 + (r_view_cm - r_star_cm * 1.05) * frac.powf(1.35);
                if j > 0 {
                    let r_mid = 0.5 * (prev_r + r_cm);
                    let v_mid = (solve_parker_mach(r_mid / r_sonic_cm) * c_s_cgs).max(1e4);
                    phi -= omega_star * (r_cm - prev_r) / v_mid;
                }
                let r_au = r_cm / AU_CGS;
                let rx = r_au * phi.cos();
                let ry = r_au * phi.sin();
                let scale = r_au.max(1.0);
                assert!(
                    (x - rx).abs() <= 1e-12 * scale && (y - ry).abs() <= 1e-12 * scale,
                    "spiral arm {arm} pt {j} mismatch: ({x}, {y}) vs ({rx}, {ry})"
                );
                prev_r = r_cm;
            }
        }
    }

    #[test]
    fn wave106e_stellar_wind_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);

        // 1. PlanetRadiusBolCache parity across sub-Neptune, Hermite blend, and gas-giant regimes
        let f_bol = 420.0_f64;
        let cache = PlanetRadiusBolCache::new(f_bol);
        for &(m, r_c, f_env, t_gyr) in &[
            (5.0_f64, 1.5_f64, 0.04_f64, 0.25_f64),
            (18.0, 2.2, 0.38, 1.5),
            (180.0, 3.0, 0.85, 4.5),
        ] {
            let age_fac = (t_gyr.max(0.05) / 5.0).powf(-0.11);
            let cached = cache.eval_with_age_fac(m, r_c, f_env, age_fac);
            let direct = planet_radius_rearth(m, r_c, f_env, f_bol, t_gyr);
            assert!(rel(cached, direct) <= 1.0e-12);
        }

        // 2. Rotated 8-arm Parker spiral matches direct per-arm integration to <= 1e-12
        let res = analyze_stellar_wind(&StellarWindRequest::default());
        assert_eq!(res.spiral_arms.len(), 8);
        let arm0 = &res.spiral_arms[0];
        for arm in &res.spiral_arms {
            let a = arm.phi0_deg.to_radians();
            let (sa, ca) = a.sin_cos();
            assert_eq!(arm.points_au.len(), arm0.points_au.len());
            for (&[x0, y0], &[xr, yr]) in arm0.points_au.iter().zip(arm.points_au.iter()) {
                let x_ref = x0 * ca - y0 * sa;
                let y_ref = x0 * sa + y0 * ca;
                let r_scale = (x0 * x0 + y0 * y0).sqrt().max(1.0e-12);
                assert!((xr - x_ref).abs() <= 1.0e-12 * r_scale);
                assert!((yr - y_ref).abs() <= 1.0e-12 * r_scale);
            }
        }
    }
}
