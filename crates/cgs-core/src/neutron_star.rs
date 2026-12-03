//! Neutron Star Equation of State (Relativistic TOV & Hinderer Tidal Deformability),
//! NICER Mass-Radius Constraints, Pulsar P-Pdot / Magnetar Diagnostics & Radio Pulse
//! Dispersion / ISM Scattering Engine (Wave 60A, Issue #256).
//!
//! Physics implemented in pure Rust (zero NaN/Inf, fully deterministic):
//! 1. Piecewise-polytrope nuclear equations of state (Read et al. 2009, PRD 79, 124032):
//!    4-segment SLy crust joined continuously to 3 core polytropes at
//!    rho_1 = 10^14.7 g cm^-3 and rho_2 = 10^15.0 g cm^-3 for 5 benchmark nuclear EoS
//!    (SLy4, AP4, MPA1, H4, DD2) plus interactive pressure stiffness scaling.
//! 2. Simultaneous RK4 integration of the Tolman-Oppenheimer-Volkoff (TOV) relativistic
//!    stellar structure equations and the Hinderer (2008) / Postnikov et al. (2010)
//!    quadrupolar tidal perturbation Riccati ODE for y(r) = r H'(r)/H(r), yielding
//!    exact Love number k_2(C, y_R), dimensionless tidal deformability Lambda(M),
//!    binary combined Lambda_tilde(M_1, M_2), M(R) sequence up to M_TOV, causality
//!    & Buchdahl limits, and full radial interior profiles for a target mass M_target.
//! 3. Digitized observational constraints from NICER (PSR J0030+0451, PSR J0740+6620,
//!    PSR J0437-4715), LIGO/Virgo GW170817, and heavy radio pulsars (2.01 M_sun bound).
//! 4. Pulsar P-Pdot spin-down dipole diagnostics (B_s, tau_c, E_dot, death line, B_QED),
//!    14 curated real ATNF / McGill pulsars & magnetars, and cold-plasma radio pulse
//!    dispersion (nu^-2) + Bhat et al. (2004) / Kolmogorov (nu^-4.4) EMG scattering.
//! 5. RFC-4180 CSV, ApJ `deluxetable*` LaTeX, and ADS BibTeX exporters.

use serde::{Deserialize, Serialize};
use std::fmt::Write as _;
use std::time::Instant;

// ---------------------------------------------------------------------------
// Fundamental CGS & geometric constants
// ---------------------------------------------------------------------------

/// Gravitational constant G [cm^3 g^-1 s^-2].
pub const G_CGS: f64 = 6.67430e-8;
/// Speed of light c [cm s^-1].
pub const C_CGS: f64 = 2.99792458e10;
/// Speed of light squared c^2 [cm^2 s^-2].
pub const C2_CGS: f64 = C_CGS * C_CGS;
/// Solar mass M_sun [g].
pub const M_SUN_G: f64 = 1.98847e33;
/// Solar gravitational radius G M_sun / c^2 [km].
pub const R_G_SUN_KM: f64 = (G_CGS * M_SUN_G / C2_CGS) * 1.0e-5; // 1.476625 km
/// Conversion from CGS mass density [g cm^-3] to geometric [km^-2].
pub const RHO_CGS_TO_KM2: f64 = (G_CGS / C2_CGS) * 1.0e10;
/// Conversion from CGS pressure / energy density [dyne cm^-2] to geometric [km^-2].
pub const P_CGS_TO_KM2: f64 = (G_CGS / (C2_CGS * C2_CGS)) * 1.0e10;
const INV_P_CGS_TO_KM2: f64 = 1.0 / P_CGS_TO_KM2;
const INV_R_G_SUN_KM: f64 = 1.0 / R_G_SUN_KM;
const INV_RHO_NUC_CGS: f64 = 1.0 / RHO_NUC_CGS;
const FOUR_PI: f64 = 4.0 * std::f64::consts::PI;
const DEATH_LINE_COEFF: f64 = 2.818_382_931_264_455_e-17; // 10^-16.55
/// Nuclear saturation density rho_nuc [g cm^-3].
pub const RHO_NUC_CGS: f64 = 2.8e14;
/// Read et al. (2009) core dividing density rho_1 = 10^14.7 g cm^-3.
pub const READ_RHO1_CGS: f64 = 5.011872336272724e14;
/// Read et al. (2009) core dividing density rho_2 = 10^15.0 g cm^-3.
pub const READ_RHO2_CGS: f64 = 1.0e15;
/// Canonical neutron star moment of inertia I [g cm^2].
pub const NS_MOMENT_OF_INERTIA_CGS: f64 = 1.0e45;
/// QED Schwinger critical magnetic field B_QED [G].
pub const B_QED_GAUSS: f64 = 4.414e13;
/// Cold-plasma radio dispersion constant K_DM [ms MHz^2 pc^-1 cm^3]
/// (= 4.148808e3 s MHz^2 pc^-1 cm^3 = 4.148808 ms GHz^2 pc^-1 cm^3).
pub const DISPERSION_CONST_MS_MHZ2: f64 = 4.148808e6;
/// Buchdahl compactness limit C = G M / (R c^2) = 4/9.
pub const BUCHDAHL_COMPACTNESS_LIMIT: f64 = 4.0 / 9.0;
/// Causal compactness limit (Rhoades-Ruffini / Lattimer-Prakash) R > 2.94 G M / c^2.
pub const CAUSAL_R_OVER_GM_LIMIT: f64 = 2.94;
/// Heavy pulsar lower bound on M_TOV (PSR J0348+0432 / J0740+6620) [M_sun].
pub const HEAVY_PULSAR_MASS_BOUND_MSUN: f64 = 2.01;
/// GW170817 90% credible upper bound on Lambda_1.4 (Abbott et al. 2018).
pub const GW170817_LAMBDA14_UPPER: f64 = 580.0;
/// Seconds per year (Julian).
pub const SEC_PER_YR: f64 = 3.15576e7;

// ---------------------------------------------------------------------------
// Nuclear EoS presets (Read et al. 2009 piecewise polytropes)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EosPreset {
    Sly4,
    Ap4,
    Mpa1,
    H4,
    Dd2,
}

impl EosPreset {
    pub const ALL: [EosPreset; 5] = [
        EosPreset::Sly4,
        EosPreset::Ap4,
        EosPreset::Mpa1,
        EosPreset::H4,
        EosPreset::Dd2,
    ];

    pub fn id(self) -> &'static str {
        match self {
            EosPreset::Sly4 => "sly4",
            EosPreset::Ap4 => "ap4",
            EosPreset::Mpa1 => "mpa1",
            EosPreset::H4 => "h4",
            EosPreset::Dd2 => "dd2",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            EosPreset::Sly4 => "SLy4",
            EosPreset::Ap4 => "AP4",
            EosPreset::Mpa1 => "MPA1",
            EosPreset::H4 => "H4",
            EosPreset::Dd2 => "DD2",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw.trim().to_ascii_lowercase().replace(['-', ' '], "");
        match key.as_str() {
            "sly4" | "sly" => Some(EosPreset::Sly4),
            "ap4" | "apr4" | "apr" => Some(EosPreset::Ap4),
            "mpa1" | "mpa" => Some(EosPreset::Mpa1),
            "h4" => Some(EosPreset::H4),
            "dd2" => Some(EosPreset::Dd2),
            _ => None,
        }
    }

    pub fn spec(self) -> EosPresetSpec {
        match self {
            EosPreset::Sly4 => EosPresetSpec {
                id: "sly4".to_string(),
                name: "SLy4".to_string(),
                family: "Skyrme Effective Nuclear Force (Soft-Fiducial)".to_string(),
                tagline: "Unified npe-mu crust+core; fiducial benchmark passing NICER & GW170817"
                    .to_string(),
                log10_p1: 34.384,
                gamma1: 3.005,
                gamma2: 2.988,
                gamma3: 2.851,
                reference: "Douchin & Haensel (2001); Read et al. (2009)".to_string(),
            },
            EosPreset::Ap4 => EosPresetSpec {
                id: "ap4".to_string(),
                name: "AP4".to_string(),
                family: "Variational 3-Nucleon Potential (Compact)".to_string(),
                tagline: "Compact radii (R_1.4 ~ 11.4 km), low Lambda_1.4, high M_TOV ~ 2.21 M_sun"
                    .to_string(),
                log10_p1: 34.269,
                gamma1: 2.830,
                gamma2: 3.445,
                gamma3: 3.348,
                reference: "Akmal, Pandharipande & Ravenhall (1998); Read et al. (2009)".to_string(),
            },
            EosPreset::Mpa1 => EosPresetSpec {
                id: "mpa1".to_string(),
                name: "MPA1".to_string(),
                family: "Relativistic Dirac-Brueckner-Hartree-Fock (Stiff-Medium)".to_string(),
                tagline: "Stiff high-density core reaching M_TOV ~ 2.46 M_sun with R_1.4 ~ 12.5 km"
                    .to_string(),
                log10_p1: 34.495,
                gamma1: 3.446,
                gamma2: 3.572,
                gamma3: 2.887,
                reference: "Muther, Prakash & Ainsworth (1987); Read et al. (2009)".to_string(),
            },
            EosPreset::H4 => EosPresetSpec {
                id: "h4".to_string(),
                name: "H4".to_string(),
                family: "Relativistic Mean-Field + Hyperons (Stiff Crust / Soft Core)".to_string(),
                tagline: "Large R_1.4 ~ 13.7 km & high Lambda_1.4; disfavored by GW170817"
                    .to_string(),
                log10_p1: 34.669,
                gamma1: 2.909,
                gamma2: 2.246,
                gamma3: 2.144,
                reference: "Lackey, Nayyar & Owen (2006); Read et al. (2009)".to_string(),
            },
            EosPreset::Dd2 => EosPresetSpec {
                id: "dd2".to_string(),
                name: "DD2".to_string(),
                family: "Density-Dependent Relativistic Mean-Field (Stiff)".to_string(),
                tagline: "Stiff nuclear symmetry energy; R_1.4 ~ 13.2 km, M_TOV ~ 2.42 M_sun"
                    .to_string(),
                log10_p1: 34.602,
                gamma1: 3.240,
                gamma2: 3.160,
                gamma3: 2.720,
                reference: "Typel et al. (2010); Hempel & Schaffner-Bielich (2010)".to_string(),
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EosPresetSpec {
    pub id: String,
    pub name: String,
    pub family: String,
    pub tagline: String,
    pub log10_p1: f64,
    pub gamma1: f64,
    pub gamma2: f64,
    pub gamma3: f64,
    pub reference: String,
}

// ---------------------------------------------------------------------------
// Piecewise-Polytrope EoS engine (Read et al. 2009)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
struct PolytropeSegment {
    rho_min: f64,
    p_min: f64,
    p_min_geom: f64,
    k_cgs: f64,
    inv_k_cgs: f64,
    inv_k_geom: f64,
    gamma: f64,
    inv_gamma: f64,
    inv_gamma_m1: f64,
    a_const: f64,
    one_plus_a_c2: f64,
    one_plus_a_c2_geom: f64,
}

impl PolytropeSegment {
    #[inline]
    fn new(rho_min: f64, p_min: f64, k_cgs: f64, gamma: f64, a_const: f64) -> Self {
        let inv_k_cgs = 1.0 / k_cgs;
        let one_plus_a_c2 = (1.0 + a_const) * C2_CGS;
        Self {
            rho_min,
            p_min,
            p_min_geom: p_min * P_CGS_TO_KM2,
            k_cgs,
            inv_k_cgs,
            inv_k_geom: inv_k_cgs * INV_P_CGS_TO_KM2,
            gamma,
            inv_gamma: 1.0 / gamma,
            inv_gamma_m1: 1.0 / (gamma - 1.0),
            a_const,
            one_plus_a_c2,
            one_plus_a_c2_geom: one_plus_a_c2 * P_CGS_TO_KM2,
        }
    }
}

/// Complete continuous 7-segment (4 SLy crust + 3 core) piecewise-polytrope EoS.
#[derive(Debug, Clone)]
pub struct PiecewisePolytropeEos {
    pub preset: EosPreset,
    pub stiffness_scale: f64,
    segments: Vec<PolytropeSegment>,
}

impl PiecewisePolytropeEos {
    /// Construct a continuous piecewise-polytrope EoS from a preset and interactive
    /// pressure stiffness multiplier `stiffness_scale` in `[0.75, 1.35]`.
    pub fn from_preset(preset: EosPreset, stiffness_scale: f64) -> Self {
        let scale = stiffness_scale.clamp(0.75, 1.35);
        let spec = preset.spec();

        // 4 fixed Read et al. (2009) Table II SLy crust polytropes (P = K_read * c^2 * rho^Gamma)
        let crust_gammas: [f64; 4] = [1.58425, 1.28733, 0.62223, 1.35692];
        let crust_k_read: [f64; 4] = [6.80110e-9, 1.06186e-6, 5.32697e1, 3.99874e-8];
        let crust_rho_trans: [f64; 4] = [0.0, 2.44034e7, 3.78358e11, 2.62780e12];

        let mut segments = Vec::with_capacity(7);

        // Build 4 crust segments with exact continuity of P and epsilon/rho
        let mut prev_eps_over_rhoc2 = 1.0_f64;
        for i in 0..4 {
            let rho_min = crust_rho_trans[i];
            let gamma = crust_gammas[i];
            let k_cgs = crust_k_read[i] * C2_CGS;
            let p_min = if rho_min > 0.0 {
                k_cgs * rho_min.powf(gamma)
            } else {
                0.0
            };
            let a_const = if i == 0 {
                0.0
            } else {
                prev_eps_over_rhoc2 - 1.0 - (p_min / ((gamma - 1.0) * rho_min * C2_CGS))
            };
            segments.push(PolytropeSegment::new(
                rho_min, p_min, k_cgs, gamma, a_const,
            ));
            if i < 3 {
                let rho_next = crust_rho_trans[i + 1];
                let p_next = k_cgs * rho_next.powf(gamma);
                prev_eps_over_rhoc2 =
                    (1.0 + a_const) + p_next / ((gamma - 1.0) * rho_next * C2_CGS);
            }
        }

        // Core segment 1: P(rho_1) = 10^log10_p1 * stiffness_scale
        let p1 = 10.0_f64.powf(spec.log10_p1) * scale;
        let g1 = spec.gamma1;
        let g2 = spec.gamma2;
        let g3 = spec.gamma3;

        let k1 = p1 / READ_RHO1_CGS.powf(g1);
        let k_crust3 = crust_k_read[3] * C2_CGS;
        let g_crust3 = crust_gammas[3];

        // Match crust segment 3 to core segment 1 at rho_0 where P_crust3(rho_0) = P_core1(rho_0)
        let rho_0_raw = (k_crust3 / k1).powf(1.0 / (g1 - g_crust3));
        // Keep rho_0 strictly between crust3 start and 0.90 * rho_1
        let rho_0 = rho_0_raw.clamp(3.0e12, 0.90 * READ_RHO1_CGS);
        // Re-anchor k_crust3? No, keep k1 exact and verify p_match:
        // If clamped, adjust segment 1 only in extreme edge cases; for all 5 presets and
        // scale in [0.75, 1.35], rho_0_raw is safely inside [4e13, 2.8e14] g cm^-3.
        let p0 = k1 * rho_0.powf(g1);
        let last_crust = segments[3];
        let eps0_over_rhoc2 =
            (1.0 + last_crust.a_const) + (last_crust.k_cgs * rho_0.powf(last_crust.gamma))
                / ((last_crust.gamma - 1.0) * rho_0 * C2_CGS);
        let a1 = eps0_over_rhoc2 - 1.0 - p0 / ((g1 - 1.0) * rho_0 * C2_CGS);
        segments.push(PolytropeSegment::new(rho_0, p0, k1, g1, a1));

        // Core segment 2 (rho_1 <= rho < rho_2)
        let k2 = p1 / READ_RHO1_CGS.powf(g2);
        let eps1_over_rhoc2 = (1.0 + a1) + p1 / ((g1 - 1.0) * READ_RHO1_CGS * C2_CGS);
        let a2 = eps1_over_rhoc2 - 1.0 - p1 / ((g2 - 1.0) * READ_RHO1_CGS * C2_CGS);
        segments.push(PolytropeSegment::new(READ_RHO1_CGS, p1, k2, g2, a2));

        // Core segment 3 (rho >= rho_2)
        let p2 = k2 * READ_RHO2_CGS.powf(g2);
        let k3 = p2 / READ_RHO2_CGS.powf(g3);
        let eps2_over_rhoc2 = (1.0 + a2) + p2 / ((g2 - 1.0) * READ_RHO2_CGS * C2_CGS);
        let a3 = eps2_over_rhoc2 - 1.0 - p2 / ((g3 - 1.0) * READ_RHO2_CGS * C2_CGS);
        segments.push(PolytropeSegment::new(READ_RHO2_CGS, p2, k3, g3, a3));

        Self {
            preset,
            stiffness_scale: scale,
            segments,
        }
    }

    fn segment_for_rho(&self, rho_cgs: f64) -> PolytropeSegment {
        let mut chosen = self.segments[0];
        for seg in &self.segments[1..] {
            if rho_cgs >= seg.rho_min {
                chosen = *seg;
            } else {
                break;
            }
        }
        chosen
    }

    fn segment_for_pressure(&self, p_cgs: f64) -> PolytropeSegment {
        let mut chosen = self.segments[0];
        for seg in &self.segments[1..] {
            if p_cgs >= seg.p_min {
                chosen = *seg;
            } else {
                break;
            }
        }
        chosen
    }

    /// Pressure P(rho) [dyne cm^-2].
    pub fn pressure_from_rho(&self, rho_cgs: f64) -> f64 {
        if !rho_cgs.is_finite() || rho_cgs <= 0.0 {
            return 0.0;
        }
        let seg = self.segment_for_rho(rho_cgs);
        seg.k_cgs * rho_cgs.powf(seg.gamma)
    }

    /// Energy density epsilon(rho) [erg cm^-3 = dyne cm^-2].
    pub fn energy_density_from_rho(&self, rho_cgs: f64) -> f64 {
        if !rho_cgs.is_finite() || rho_cgs <= 0.0 {
            return 0.0;
        }
        let seg = self.segment_for_rho(rho_cgs);
        let p = seg.k_cgs * rho_cgs.powf(seg.gamma);
        seg.one_plus_a_c2 * rho_cgs + p * seg.inv_gamma_m1
    }

    /// Rest-mass density rho(P) [g cm^-3], energy density epsilon(P) [dyne cm^-2],
    /// and relativistic adiabatic sound speed squared c_s^2 / c^2 = dP / depsilon.
    #[inline]
    pub fn state_from_pressure_cgs(&self, p_cgs: f64) -> (f64, f64, f64) {
        if !p_cgs.is_finite() || p_cgs <= 0.0 {
            return (0.0, 0.0, 0.0);
        }
        let seg = self.segment_for_pressure(p_cgs);
        let rho = (p_cgs * seg.inv_k_cgs).powf(seg.inv_gamma);
        let eps = seg.one_plus_a_c2 * rho + p_cgs * seg.inv_gamma_m1;
        let cs2 = if eps + p_cgs > 0.0 {
            (seg.gamma * p_cgs) / (eps + p_cgs)
        } else {
            0.0
        };
        (rho, eps, cs2)
    }

    /// Relativistic sound speed squared c_s^2 / c^2 at rest-mass density rho [g cm^-3].
    pub fn cs2_from_rho(&self, rho_cgs: f64) -> f64 {
        if !rho_cgs.is_finite() || rho_cgs <= 0.0 {
            return 0.0;
        }
        let seg = self.segment_for_rho(rho_cgs);
        let p = seg.k_cgs * rho_cgs.powf(seg.gamma);
        let eps = seg.one_plus_a_c2 * rho_cgs + p * seg.inv_gamma_m1;
        if eps + p > 0.0 {
            (seg.gamma * p) / (eps + p)
        } else {
            0.0
        }
    }

    /// Fused `(P_cgs, eps_cgs, cs2)` at rest-mass density `rho_cgs` [g cm^-3],
    /// computing `rho^gamma` once instead of three times.
    #[inline]
    pub fn state_from_rho(&self, rho_cgs: f64) -> (f64, f64, f64) {
        if !rho_cgs.is_finite() || rho_cgs <= 0.0 {
            return (0.0, 0.0, 0.0);
        }
        let seg = self.segment_for_rho(rho_cgs);
        let p = seg.k_cgs * rho_cgs.powf(seg.gamma);
        let eps = seg.one_plus_a_c2 * rho_cgs + p * seg.inv_gamma_m1;
        let cs2 = if eps + p > 0.0 {
            (seg.gamma * p) / (eps + p)
        } else {
            0.0
        };
        (p, eps, cs2)
    }

    /// Geometric energy density [km^-2] and dP/depsilon from geometric pressure [km^-2]
    /// using a monotonically-tracked segment hint for O(1) lookup during TOV integration.
    #[inline]
    fn geom_state_hinted(&self, p_geom: f64, hint: &mut usize) -> (f64, f64) {
        if !p_geom.is_finite() || p_geom <= 0.0 {
            return (0.0, 0.0);
        }
        let mut idx = (*hint).min(self.segments.len() - 1);
        while idx > 0 && p_geom < self.segments[idx].p_min_geom {
            idx -= 1;
        }
        while idx + 1 < self.segments.len() && p_geom >= self.segments[idx + 1].p_min_geom {
            idx += 1;
        }
        *hint = idx;
        let seg = self.segments[idx];
        let rho = (p_geom * seg.inv_k_geom).powf(seg.inv_gamma);
        let eps_geom = seg.one_plus_a_c2_geom * rho + p_geom * seg.inv_gamma_m1;
        let cs2 = if eps_geom + p_geom > 0.0 {
            (seg.gamma * p_geom) / (eps_geom + p_geom)
        } else {
            0.0
        };
        (eps_geom, cs2)
    }
}

// ---------------------------------------------------------------------------
// Exact RK4 TOV + Hinderer (2008) Tidal Deformability Solver
// ---------------------------------------------------------------------------

/// Summary of a single equilibrium TOV neutron star model.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TovStarSolution {
    pub rho_c_g_cm3: f64,
    pub log10_rho_c: f64,
    pub p_c_dyne_cm2: f64,
    pub mass_msun: f64,
    pub radius_km: f64,
    pub compactness: f64,
    pub y_surface: f64,
    pub love_k2: f64,
    pub lambda_tidal: f64,
    pub central_cs2: f64,
    pub surface_redshift_z: f64,
}

/// Radial interior structure point for a target-mass neutron star.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InteriorProfilePoint {
    pub r_km: f64,
    pub r_over_r_star: f64,
    pub rho_g_cm3: f64,
    pub log10_rho: f64,
    pub rho_over_rho_nuc: f64,
    pub p_dyne_cm2: f64,
    pub log10_p: f64,
    pub enclosed_mass_msun: f64,
    pub cs2: f64,
    pub y_tidal: f64,
}

/// EoS P(rho) and speed of sound curve point.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EosCurvePoint {
    pub rho_g_cm3: f64,
    pub log10_rho: f64,
    pub rho_over_rho_nuc: f64,
    pub p_dyne_cm2: f64,
    pub log10_p: f64,
    pub eps_erg_cm3: f64,
    pub cs2: f64,
}

/// Compute exact Hinderer (2008) tidal Love number k_2(C, y_R) and Lambda = (2/3) k_2 C^-5.
pub fn compute_love_k2_and_lambda(compactness: f64, y_r: f64) -> (f64, f64) {
    let c = compactness;
    if !c.is_finite() || !y_r.is_finite() || c <= 1.0e-5 || c >= 0.499 {
        return (0.0, 0.0);
    }
    let c2 = c * c;
    let c5 = c2 * c2 * c;
    let k2 = if c < 0.01 {
        // Exact analytical C -> 0 Newtonian limit avoiding catastrophic cancellation
        0.5 * (2.0 - y_r) / (y_r + 3.0)
    } else {
        let one_m_2c = 1.0 - 2.0 * c;
        let one_m_2c_sq = one_m_2c * one_m_2c;
        let c3 = c2 * c;
        let num = (8.0 * c5 / 5.0) * one_m_2c_sq * (2.0 + 2.0 * c * (y_r - 1.0) - y_r);
        let term1 = 2.0 * c * (6.0 - 3.0 * y_r + 3.0 * c * (5.0 * y_r - 8.0));
        let term2 = 4.0 * c3 * (13.0 - 11.0 * y_r + c * (3.0 * y_r - 2.0) + 2.0 * c2 * (1.0 + y_r));
        let term3 = 3.0 * one_m_2c_sq * (2.0 - y_r + 2.0 * c * (y_r - 1.0)) * one_m_2c.ln();
        let denom = term1 + term2 + term3;
        if denom.abs() > 1.0e-30 {
            num / denom
        } else {
            0.0
        }
    };
    let k2_clamped = k2.clamp(0.0, 0.75);
    let lambda = (2.0 / 3.0) * k2_clamped / c5;
    let lambda_clean = if lambda.is_finite() { lambda } else { 0.0 };
    (k2_clamped, lambda_clean)
}

/// Binary combined tidal deformability Lambda_tilde (Flanagan & Hinderer 2008).
pub fn binary_lambda_tilde(m1: f64, m2: f64, lambda1: f64, lambda2: f64) -> f64 {
    let m_tot = m1 + m2;
    if m_tot <= 0.0 || !lambda1.is_finite() || !lambda2.is_finite() {
        return 0.0;
    }
    let m1_2 = m1 * m1;
    let m2_2 = m2 * m2;
    let mt2 = m_tot * m_tot;
    let num =
        (m1 + 12.0 * m2) * (m1_2 * m1_2) * lambda1 + (m2 + 12.0 * m1) * (m2_2 * m2_2) * lambda2;
    let val = (16.0 / 13.0) * num / (mt2 * mt2 * m_tot);
    if val.is_finite() && val >= 0.0 {
        val
    } else {
        0.0
    }
}

#[inline]
fn tov_tidal_rhs(
    eos: &PiecewisePolytropeEos,
    r: f64,
    m: f64,
    p: f64,
    y: f64,
    seg_hint: &mut usize,
) -> (f64, f64, f64) {
    if r <= 0.0 || p <= 0.0 {
        return (0.0, 0.0, 0.0);
    }
    let (eps, cs2) = eos.geom_state_hinted(p, seg_hint);
    let inv_r_minus_2m = 1.0 / (r - 2.0 * m).max(1.0e-12);
    let inv_r = 1.0 / r;
    let four_pi_r2 = FOUR_PI * r * r;
    let four_pi_r3 = four_pi_r2 * r;

    let dm_dr = four_pi_r2 * eps;
    let eps_plus_p = eps + p;
    let m_eff = m + four_pi_r3 * p;
    let dp_dr = -(eps_plus_p * m_eff) * inv_r * inv_r_minus_2m;

    // Hinderer (2008) / Postnikov+10 Riccati ODE:
    // r dy/dr + y^2 + y F(r) + r^2 Q(r) = 0
    let f_r = (r - four_pi_r3 * (eps - p)) * inv_r_minus_2m;
    let cs2_safe = cs2.max(1.0e-8);
    let inv_drho_dp_term = eps_plus_p / cs2_safe;
    let two_m_eff_over = 2.0 * m_eff * inv_r_minus_2m;
    let r2_q_r = (four_pi_r3 * (5.0 * eps + 9.0 * p + inv_drho_dp_term) - 6.0 * r) * inv_r_minus_2m
        - two_m_eff_over * two_m_eff_over;
    let dy_dr = -(y * y + y * f_r + r2_q_r) * inv_r;

    (dm_dr, dp_dr, dy_dr)
}

/// Integrate a single TOV + Hinderer tidal model from r = r_0 to the surface P(R) = 0.
/// Optionally records the radial interior structure profile sampled uniformly in radius.
pub fn solve_tov_star(
    eos: &PiecewisePolytropeEos,
    rho_c_g_cm3: f64,
    record_profile: bool,
) -> TovStarSolution {
    let (sol, _) = solve_tov_star_with_profile(eos, rho_c_g_cm3, record_profile);
    sol
}

pub fn solve_tov_star_with_profile(
    eos: &PiecewisePolytropeEos,
    rho_c_g_cm3: f64,
    record_profile: bool,
) -> (TovStarSolution, Vec<InteriorProfilePoint>) {
    let rho_c = rho_c_g_cm3.clamp(1.5e14, 1.0e16);
    let (p_c_cgs, eps_c_cgs, cs2_c) = eos.state_from_rho(rho_c);

    let p_c_geom = p_c_cgs * P_CGS_TO_KM2;
    let eps_c_geom = eps_c_cgs * P_CGS_TO_KM2;

    // Small analytic start radius r_0 = 1e-3 km (1 meter)
    let mut r = 1.0e-3_f64;
    let mut m = (FOUR_PI / 3.0) * eps_c_geom * r * r * r;
    let mut p = p_c_geom
        - (2.0 * std::f64::consts::PI / 3.0)
            * (eps_c_geom + p_c_geom)
            * (eps_c_geom + 3.0 * p_c_geom)
            * r
            * r;
    let mut y = 2.0_f64;

    // Stop cleanly at outer crust surface (rho ~ 1e4 g cm^-3 -> P ~ 10^-14 P_c)
    let p_surf = eos.pressure_from_rho(1.0e4) * P_CGS_TO_KM2;
    let mut raw_profile: Vec<(f64, f64, f64, f64, f64, f64)> = if record_profile {
        let mut buf = Vec::with_capacity(1024);
        buf.push((0.0, rho_c, p_c_cgs, 0.0, cs2_c, 2.0));
        buf
    } else {
        Vec::new()
    };

    // Adaptive RK4 step size: fine near center and crust, brisk in outer core
    let mut seg_hint = eos.segments.len() - 1;
    let p_crust_thresh = 1.0e-4 * p_c_geom;
    let max_steps = 12_000_usize;
    for _ in 0..max_steps {
        if p <= p_surf || r > 40.0 {
            break;
        }
        let dr_base: f64 = if r < 0.05 {
            0.002
        } else if r < 0.5 {
            0.01
        } else if p < p_crust_thresh {
            0.004
        } else {
            0.025
        };

        let (k1_m, k1_p, k1_y) = tov_tidal_rhs(eos, r, m, p, y, &mut seg_hint);
        // Limit step so P never drops more than 25% in a single step
        let dr = if k1_p < 0.0 {
            let max_dr_p = 0.25 * (p - p_surf).max(1.0e-22) / (-k1_p);
            dr_base.min(max_dr_p).clamp(1.0e-5, dr_base)
        } else {
            dr_base
        };

        let half_dr = 0.5 * dr;
        let p2 = (p + half_dr * k1_p).max(0.0);
        if p2 <= p_surf {
            // Linear interpolation to exact surface
            let frac = if k1_p < 0.0 {
                ((p - p_surf) / (-k1_p * dr)).clamp(0.0, 1.0)
            } else {
                0.0
            };
            r += frac * dr;
            m += frac * dr * k1_m;
            y += frac * dr * k1_y;
            break;
        }

        let mut h2 = seg_hint;
        let (k2_m, k2_p, k2_y) =
            tov_tidal_rhs(eos, r + half_dr, m + half_dr * k1_m, p2, y + half_dr * k1_y, &mut h2);
        let p3 = (p + half_dr * k2_p).max(0.0);
        if p3 <= p_surf {
            let frac = if k1_p < 0.0 {
                ((p - p_surf) / (-k1_p * dr)).clamp(0.0, 1.0)
            } else {
                0.0
            };
            r += frac * dr;
            m += frac * dr * k1_m;
            y += frac * dr * k1_y;
            break;
        }
        let mut h3 = h2;
        let (k3_m, k3_p, k3_y) =
            tov_tidal_rhs(eos, r + half_dr, m + half_dr * k2_m, p3, y + half_dr * k2_y, &mut h3);
        let p4 = (p + dr * k3_p).max(0.0);
        if p4 <= p_surf {
            let frac = if k1_p < 0.0 {
                ((p - p_surf) / (-k1_p * dr)).clamp(0.0, 1.0)
            } else {
                0.0
            };
            r += frac * dr;
            m += frac * dr * k1_m;
            y += frac * dr * k1_y;
            break;
        }
        let mut h4 = h3;
        let (k4_m, k4_p, k4_y) = tov_tidal_rhs(eos, r + dr, m + dr * k3_m, p4, y + dr * k3_y, &mut h4);

        let dr_over_6 = dr / 6.0;
        let dm = dr_over_6 * (k1_m + 2.0 * k2_m + 2.0 * k3_m + k4_m);
        let dp = dr_over_6 * (k1_p + 2.0 * k2_p + 2.0 * k3_p + k4_p);
        let dy = dr_over_6 * (k1_y + 2.0 * k2_y + 2.0 * k3_y + k4_y);

        if p + dp <= p_surf {
            let frac = if dp < 0.0 {
                ((p - p_surf) / (-dp)).clamp(0.0, 1.0)
            } else {
                0.0
            };
            r += frac * dr;
            m += frac * dm;
            y += frac * dy;
            break;
        }

        r += dr;
        m += dm;
        p += dp;
        y += dy;

        if record_profile {
            let p_cur_cgs = (p * INV_P_CGS_TO_KM2).max(1.0);
            let (rho_cur, _eps_cur, cs2_cur) = eos.state_from_pressure_cgs(p_cur_cgs);
            raw_profile.push((r, rho_cur, p_cur_cgs, m * INV_R_G_SUN_KM, cs2_cur, y));
        }
    }

    let radius_km = r.max(1.0e-3);
    let mass_msun = (m * INV_R_G_SUN_KM).max(0.0);
    let compactness = (m / radius_km).clamp(0.0, 0.495);
    let (love_k2, lambda_tidal) = compute_love_k2_and_lambda(compactness, y);
    let surface_redshift_z = if compactness < 0.499 {
        1.0 / (1.0 - 2.0 * compactness).sqrt() - 1.0
    } else {
        0.0
    };

    let sol = TovStarSolution {
        rho_c_g_cm3: rho_c,
        log10_rho_c: rho_c.log10(),
        p_c_dyne_cm2: p_c_cgs,
        mass_msun,
        radius_km,
        compactness,
        y_surface: y,
        love_k2,
        lambda_tidal,
        central_cs2: cs2_c,
        surface_redshift_z,
    };

    // Downsample interior profile cleanly to ~80 points spanning [0, R]
    let profile = if record_profile && raw_profile.len() >= 2 {
        let n_out = 80_usize;
        let dr_out = radius_km / (n_out as f64);
        let inv_radius_km = 1.0 / radius_km;
        let m_hi = if mass_msun.is_finite() {
            mass_msun.max(0.0)
        } else {
            0.0
        };
        let raw_last = raw_profile.len() - 1;
        let mut out = Vec::with_capacity(n_out + 1);
        let mut idx = 0_usize;
        for i in 0..=n_out {
            let target_r = dr_out * (i as f64);
            // Monotonic linear two-pointer advance replaces O(log N) binary search per output bin
            while idx < raw_last && raw_profile[idx].0 < target_r {
                idx += 1;
            }
            let (r_i, rho_i, p_i, m_i, cs2_i, y_i) = if idx == 0 {
                raw_profile[0]
            } else {
                let a = raw_profile[idx - 1];
                let b = raw_profile[idx];
                let denom = (b.0 - a.0).max(1.0e-12);
                let t = ((target_r - a.0) / denom).clamp(0.0, 1.0);
                (
                    target_r,
                    a.1 + t * (b.1 - a.1),
                    a.2 + t * (b.2 - a.2),
                    a.3 + t * (b.3 - a.3),
                    a.4 + t * (b.4 - a.4),
                    a.5 + t * (b.5 - a.5),
                )
            };
            let rho_safe = rho_i.max(1.0e4);
            let p_safe = p_i.max(1.0e18);
            out.push(InteriorProfilePoint {
                r_km: r_i,
                r_over_r_star: (r_i * inv_radius_km).clamp(0.0, 1.0),
                rho_g_cm3: rho_safe,
                log10_rho: rho_safe.log10(),
                rho_over_rho_nuc: rho_safe * INV_RHO_NUC_CGS,
                p_dyne_cm2: p_safe,
                log10_p: p_safe.log10(),
                enclosed_mass_msun: if m_i.is_finite() {
                    m_i.clamp(0.0, m_hi)
                } else {
                    0.0
                },
                cs2: cs2_i.clamp(0.0, 2.0),
                y_tidal: y_i,
            });
        }
        out
    } else {
        Vec::new()
    };

    (sol, profile)
}

/// Compute the full stable TOV M(R) sequence across central densities from
/// 3.0e14 to 4.0e15 g cm^-3, stopping cleanly just past the M_TOV maximum.
pub fn compute_mr_sequence(eos: &PiecewisePolytropeEos, n_points: usize) -> Vec<TovStarSolution> {
    let n = n_points.clamp(20, 60);
    let rho_min = 3.0e14_f64;
    let rho_max = 4.0e15_f64;
    let rho_step = (rho_max / rho_min).powf(1.0 / ((n - 1) as f64));

    let mut all = Vec::with_capacity(n + 1);
    let mut peak_mass = 0.0_f64;
    let mut peak_idx = 0_usize;
    let mut rho_c = rho_min;
    for i in 0..n {
        let rho_eval = if i + 1 == n { rho_max } else { rho_c };
        let sol = solve_tov_star(eos, rho_eval, false);
        if sol.mass_msun > peak_mass {
            peak_mass = sol.mass_msun;
            peak_idx = i;
        }
        all.push(sol);
        rho_c *= rho_step;
    }

    // Refine exact M_TOV maximum around peak_idx via golden-section search
    let i_lo = peak_idx.saturating_sub(1);
    let i_hi = (peak_idx + 1).min(all.len() - 1);
    let mut lo = all[i_lo].log10_rho_c;
    let mut hi = all[i_hi].log10_rho_c;
    let phi = 0.5 * (5.0_f64.sqrt() - 1.0);
    let mut x1 = hi - phi * (hi - lo);
    let mut x2 = lo + phi * (hi - lo);
    let mut f1 = solve_tov_star(eos, 10.0_f64.powf(x1), false);
    let mut f2 = solve_tov_star(eos, 10.0_f64.powf(x2), false);
    for _ in 0..10 {
        if f1.mass_msun < f2.mass_msun {
            lo = x1;
            x1 = x2;
            f1 = f2;
            x2 = lo + phi * (hi - lo);
            f2 = solve_tov_star(eos, 10.0_f64.powf(x2), false);
        } else {
            hi = x2;
            x2 = x1;
            f2 = f1;
            x1 = hi - phi * (hi - lo);
            f1 = solve_tov_star(eos, 10.0_f64.powf(x1), false);
        }
    }
    let best_peak = if f1.mass_msun >= f2.mass_msun { f1 } else { f2 };

    // Keep stable branch up to M_TOV (plus exact peak point); `all` is already sorted ascending
    let peak_cutoff = best_peak.rho_c_g_cm3 * 0.995;
    all.retain(|s| s.rho_c_g_cm3 < peak_cutoff);
    all.push(best_peak);
    all
}

/// Interpolate radius R(M) and tidal deformability Lambda(M) on the stable M(R) branch.
pub fn interpolate_star_at_mass(
    stable_branch: &[TovStarSolution],
    target_mass_msun: f64,
) -> Option<(f64, f64, f64, f64)> {
    if stable_branch.len() < 2 {
        return None;
    }
    let min_m = stable_branch.first()?.mass_msun;
    let max_m = stable_branch.last()?.mass_msun;
    if target_mass_msun < min_m || target_mass_msun > max_m {
        return None;
    }
    for w in stable_branch.windows(2) {
        let a = &w[0];
        let b = &w[1];
        if target_mass_msun >= a.mass_msun && target_mass_msun <= b.mass_msun {
            let denom = (b.mass_msun - a.mass_msun).max(1.0e-12);
            let t = ((target_mass_msun - a.mass_msun) / denom).clamp(0.0, 1.0);
            let r = a.radius_km + t * (b.radius_km - a.radius_km);
            // Log-linear interpolation for Lambda(M) (steep exponential-like dependence on M)
            let lam = if a.lambda_tidal > 0.0 && b.lambda_tidal > 0.0 {
                (a.lambda_tidal.ln() + t * (b.lambda_tidal.ln() - a.lambda_tidal.ln())).exp()
            } else {
                a.lambda_tidal + t * (b.lambda_tidal - a.lambda_tidal)
            };
            let k2 = a.love_k2 + t * (b.love_k2 - a.love_k2);
            let rho_c = 10.0_f64.powf(a.log10_rho_c + t * (b.log10_rho_c - a.log10_rho_c));
            return Some((r, lam, k2, rho_c));
        }
    }
    None
}

/// Find the exact central density producing `target_mass_msun` on the stable branch via bisection
/// and return the full TOV solution + interior radial profile.
pub fn solve_target_mass_star(
    eos: &PiecewisePolytropeEos,
    stable_branch: &[TovStarSolution],
    target_mass_msun: f64,
) -> (TovStarSolution, Vec<InteriorProfilePoint>) {
    let max_star = stable_branch
        .last()
        .cloned()
        .unwrap_or_else(|| solve_tov_star(eos, 1.5e15, false));
    let min_star = stable_branch
        .first()
        .cloned()
        .unwrap_or_else(|| solve_tov_star(eos, 3.0e14, false));

    let m_lo = if min_star.mass_msun.is_finite() {
        min_star.mass_msun.max(0.0)
    } else {
        0.0
    };
    let m_hi = if max_star.mass_msun.is_finite() {
        (max_star.mass_msun * 0.999).max(m_lo)
    } else {
        m_lo
    };
    if !min_star.log10_rho_c.is_finite() || !max_star.log10_rho_c.is_finite() || m_hi <= m_lo {
        let fallback_rho = if max_star.rho_c_g_cm3.is_finite() && max_star.rho_c_g_cm3 > 0.0 {
            max_star.rho_c_g_cm3
        } else {
            1.0e15
        };
        return solve_tov_star_with_profile(eos, fallback_rho, true);
    }
    let target_safe = if target_mass_msun.is_finite() {
        target_mass_msun
    } else {
        0.5 * (m_lo + m_hi)
    };
    let m_clamped = target_safe.clamp(m_lo, m_hi);
    let mut lo = min_star.log10_rho_c;
    let mut hi = max_star.log10_rho_c;

    // Bracket more tightly using stable_branch
    for w in stable_branch.windows(2) {
        if m_clamped >= w[0].mass_msun && m_clamped <= w[1].mass_msun {
            lo = w[0].log10_rho_c;
            hi = w[1].log10_rho_c;
            break;
        }
    }

    let mut best_rho = 10.0_f64.powf(0.5 * (lo + hi));
    for _ in 0..16 {
        let mid = 0.5 * (lo + hi);
        let rho_mid = 10.0_f64.powf(mid);
        let sol = solve_tov_star(eos, rho_mid, false);
        best_rho = rho_mid;
        if (sol.mass_msun - m_clamped).abs() < 1.0e-4 {
            break;
        }
        if sol.mass_msun < m_clamped {
            lo = mid;
        } else {
            hi = mid;
        }
    }

    solve_tov_star_with_profile(eos, best_rho, true)
}

/// Compute P(rho) and c_s^2(rho) across 10^13 to 4x10^15 g cm^-3 for plotting.
pub fn compute_eos_curve(eos: &PiecewisePolytropeEos, n_points: usize) -> Vec<EosCurvePoint> {
    let n = n_points.clamp(30, 120);
    let log_min = 13.0_f64;
    let log_max = 15.602_f64; // 4e15 g cm^-3
    let d_log = (log_max - log_min) / ((n - 1) as f64);
    let rho_step = (d_log * std::f64::consts::LN_10).exp();
    let mut rho_cur = 1.0e13_f64;
    let mut pts = Vec::with_capacity(n);
    for i in 0..n {
        let log_rho = log_min + (i as f64) * d_log;
        let rho = if i + 1 == n {
            10.0_f64.powf(log_max)
        } else {
            rho_cur
        };
        rho_cur *= rho_step;
        let (p_raw, eps_raw, cs2) = eos.state_from_rho(rho);
        let p = p_raw.max(1.0);
        let eps = eps_raw.max(1.0);
        pts.push(EosCurvePoint {
            rho_g_cm3: rho,
            log10_rho: log_rho,
            rho_over_rho_nuc: rho * INV_RHO_NUC_CGS,
            p_dyne_cm2: p,
            log10_p: p.log10(),
            eps_erg_cm3: eps,
            cs2,
        });
    }
    pts
}

// ---------------------------------------------------------------------------
// NICER, GW170817 & Heavy Pulsar Observational Constraints
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NicerContourConstraint {
    pub id: String,
    pub name: String,
    pub mission: String,
    pub mass_msun: f64,
    pub mass_err_lo: f64,
    pub mass_err_hi: f64,
    pub radius_km: f64,
    pub radius_err_lo: f64,
    pub radius_err_hi: f64,
    pub lambda_14_median: Option<f64>,
    pub lambda_14_err_lo: Option<f64>,
    pub lambda_14_err_hi: Option<f64>,
    pub contour_68_r: Vec<f64>,
    pub contour_68_m: Vec<f64>,
    pub contour_95_r: Vec<f64>,
    pub contour_95_m: Vec<f64>,
    pub reference: String,
}

#[allow(clippy::too_many_arguments)]
fn build_ellipse_contour(
    r0: f64,
    m0: f64,
    dr_lo: f64,
    dr_hi: f64,
    dm_lo: f64,
    dm_hi: f64,
    tilt_rad: f64,
    scale: f64,
) -> (Vec<f64>, Vec<f64>) {
    let n = 48_usize;
    let mut rs = Vec::with_capacity(n + 1);
    let mut ms = Vec::with_capacity(n + 1);
    let ct = tilt_rad.cos();
    let st = tilt_rad.sin();
    for i in 0..=n {
        let theta = 2.0 * std::f64::consts::PI * (i as f64) / (n as f64);
        let u_raw = theta.cos();
        let v_raw = theta.sin();
        let rx = scale * if u_raw >= 0.0 { dr_hi } else { dr_lo } * u_raw;
        let my = scale * if v_raw >= 0.0 { dm_hi } else { dm_lo } * v_raw;
        // Mild rotation in normalized units preserving visual asymmetry
        let r_pt = r0 + rx * ct - my * st * 2.5;
        let m_pt = m0 + rx * st * 0.12 + my * ct;
        rs.push(r_pt.clamp(8.0, 17.5));
        ms.push(m_pt.clamp(0.7, 2.75));
    }
    (rs, ms)
}

pub fn builtin_nicer_gw_constraints() -> Vec<NicerContourConstraint> {
    let (j0030_68_r, j0030_68_m) =
        build_ellipse_contour(12.71, 1.34, 1.19, 1.14, 0.16, 0.15, 0.12, 1.0);
    let (j0030_95_r, j0030_95_m) =
        build_ellipse_contour(12.71, 1.34, 1.19, 1.14, 0.16, 0.15, 0.12, 1.72);

    let (j0740_68_r, j0740_68_m) =
        build_ellipse_contour(12.39, 2.08, 0.98, 1.30, 0.07, 0.07, 0.04, 1.0);
    let (j0740_95_r, j0740_95_m) =
        build_ellipse_contour(12.39, 2.08, 0.98, 1.30, 0.07, 0.07, 0.04, 1.72);

    let (j0437_68_r, j0437_68_m) =
        build_ellipse_contour(11.36, 1.42, 0.63, 0.95, 0.04, 0.04, 0.03, 1.0);
    let (j0437_95_r, j0437_95_m) =
        build_ellipse_contour(11.36, 1.42, 0.63, 0.95, 0.04, 0.04, 0.03, 1.72);

    let (gw_68_r, gw_68_m) =
        build_ellipse_contour(11.90, 1.40, 1.40, 1.40, 0.11, 0.11, -0.05, 1.0);
    let (gw_95_r, gw_95_m) =
        build_ellipse_contour(11.90, 1.40, 1.40, 1.40, 0.11, 0.11, -0.05, 1.65);

    vec![
        NicerContourConstraint {
            id: "nicer_j0030".to_string(),
            name: "PSR J0030+0451".to_string(),
            mission: "NICER".to_string(),
            mass_msun: 1.34,
            mass_err_lo: 0.16,
            mass_err_hi: 0.15,
            radius_km: 12.71,
            radius_err_lo: 1.19,
            radius_err_hi: 1.14,
            lambda_14_median: None,
            lambda_14_err_lo: None,
            lambda_14_err_hi: None,
            contour_68_r: j0030_68_r,
            contour_68_m: j0030_68_m,
            contour_95_r: j0030_95_r,
            contour_95_m: j0030_95_m,
            reference: "Riley et al. (2019); Miller et al. (2019)".to_string(),
        },
        NicerContourConstraint {
            id: "nicer_j0740".to_string(),
            name: "PSR J0740+6620".to_string(),
            mission: "NICER + XMM".to_string(),
            mass_msun: 2.08,
            mass_err_lo: 0.07,
            mass_err_hi: 0.07,
            radius_km: 12.39,
            radius_err_lo: 0.98,
            radius_err_hi: 1.30,
            lambda_14_median: None,
            lambda_14_err_lo: None,
            lambda_14_err_hi: None,
            contour_68_r: j0740_68_r,
            contour_68_m: j0740_68_m,
            contour_95_r: j0740_95_r,
            contour_95_m: j0740_95_m,
            reference: "Riley et al. (2021); Salmi et al. (2024)".to_string(),
        },
        NicerContourConstraint {
            id: "nicer_j0437".to_string(),
            name: "PSR J0437-4715".to_string(),
            mission: "NICER".to_string(),
            mass_msun: 1.42,
            mass_err_lo: 0.04,
            mass_err_hi: 0.04,
            radius_km: 11.36,
            radius_err_lo: 0.63,
            radius_err_hi: 0.95,
            lambda_14_median: None,
            lambda_14_err_lo: None,
            lambda_14_err_hi: None,
            contour_68_r: j0437_68_r,
            contour_68_m: j0437_68_m,
            contour_95_r: j0437_95_r,
            contour_95_m: j0437_95_m,
            reference: "Choudhury et al. (2024)".to_string(),
        },
        NicerContourConstraint {
            id: "gw170817".to_string(),
            name: "GW170817 (BNS)".to_string(),
            mission: "LIGO / Virgo".to_string(),
            mass_msun: 1.40,
            mass_err_lo: 0.11,
            mass_err_hi: 0.11,
            radius_km: 11.90,
            radius_err_lo: 1.40,
            radius_err_hi: 1.40,
            lambda_14_median: Some(190.0),
            lambda_14_err_lo: Some(120.0),
            lambda_14_err_hi: Some(390.0),
            contour_68_r: gw_68_r,
            contour_68_m: gw_68_m,
            contour_95_r: gw_95_r,
            contour_95_m: gw_95_m,
            reference: "Abbott et al. (2018, PRL 121, 161101)".to_string(),
        },
    ]
}

// ---------------------------------------------------------------------------
// Pulsar P-Pdot Spin-Down, Magnetars & Radio Dispersion / Scattering
// ---------------------------------------------------------------------------

/// Surface dipole magnetic field B_s = 3.2e19 * sqrt(P * P_dot) [G].
pub fn pulsar_dipole_b_gauss(period_s: f64, pdot: f64) -> f64 {
    if !period_s.is_finite() || !pdot.is_finite() || period_s <= 0.0 || pdot <= 0.0 {
        return 0.0;
    }
    3.2e19 * (period_s * pdot).sqrt()
}

/// Characteristic spin-down age tau_c = P / (2 * P_dot) [yr].
pub fn pulsar_char_age_yr(period_s: f64, pdot: f64) -> f64 {
    if !period_s.is_finite() || !pdot.is_finite() || period_s <= 0.0 || pdot <= 0.0 {
        return 0.0;
    }
    (period_s / (2.0 * pdot)) / SEC_PER_YR
}

/// Spin-down rotational luminosity E_dot = 4 pi^2 I P_dot / P^3 [erg s^-1].
pub fn pulsar_spindown_edot_erg_s(period_s: f64, pdot: f64) -> f64 {
    if !period_s.is_finite() || !pdot.is_finite() || period_s <= 0.0 || pdot <= 0.0 {
        return 0.0;
    }
    4.0 * std::f64::consts::PI * std::f64::consts::PI * NS_MOMENT_OF_INERTIA_CGS * pdot
        / period_s.powi(3)
}

/// Pulsar radio death line (Chen & Ruderman 1993): P_dot_death(P) = 10^-16.55 * P^3.
pub fn pulsar_death_line_pdot(period_s: f64) -> f64 {
    if !period_s.is_finite() || period_s <= 0.0 {
        return 0.0;
    }
    DEATH_LINE_COEFF * period_s * period_s * period_s
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PulsarCatalogEntry {
    pub id: String,
    pub name: String,
    pub common_name: String,
    pub class_name: String,
    pub period_s: f64,
    pub pdot: f64,
    pub dm_pc_cm3: f64,
    pub distance_kpc: f64,
    pub b_surface_g: f64,
    pub tau_c_yr: f64,
    pub edot_erg_s: f64,
    pub mass_msun: Option<f64>,
    pub notes: String,
}

#[allow(clippy::too_many_arguments)]
fn make_pulsar_entry(
    id: &str,
    name: &str,
    common_name: &str,
    class_name: &str,
    period_s: f64,
    pdot: f64,
    dm_pc_cm3: f64,
    distance_kpc: f64,
    mass_msun: Option<f64>,
    notes: &str,
) -> PulsarCatalogEntry {
    PulsarCatalogEntry {
        id: id.to_string(),
        name: name.to_string(),
        common_name: common_name.to_string(),
        class_name: class_name.to_string(),
        period_s,
        pdot,
        dm_pc_cm3,
        distance_kpc,
        b_surface_g: pulsar_dipole_b_gauss(period_s, pdot),
        tau_c_yr: pulsar_char_age_yr(period_s, pdot),
        edot_erg_s: pulsar_spindown_edot_erg_s(period_s, pdot),
        mass_msun,
        notes: notes.to_string(),
    }
}

/// 14 curated real ATNF / McGill pulsars & magnetars.
pub fn builtin_pulsar_catalog() -> Vec<PulsarCatalogEntry> {
    vec![
        make_pulsar_entry(
            "crab",
            "PSR B0531+21",
            "Crab Pulsar",
            "Young Pulsar",
            0.03339,
            4.21e-13,
            56.77,
            2.0,
            None,
            "SN 1054 remnant; giant radio pulses and bright synchrotron nebula",
        ),
        make_pulsar_entry(
            "vela",
            "PSR B0833-45",
            "Vela Pulsar",
            "Young Pulsar",
            0.08933,
            1.25e-13,
            67.97,
            0.29,
            None,
            "Archetypal glitching young pulsar; brightest persistent GeV gamma-ray source",
        ),
        make_pulsar_entry(
            "b1919",
            "PSR B1919+21",
            "First Pulsar (CP 1919)",
            "Canonical Pulsar",
            1.3373,
            1.348e-15,
            12.44,
            0.30,
            None,
            "First radio pulsar discovered by Jocelyn Bell Burnell & Antony Hewish (1967)",
        ),
        make_pulsar_entry(
            "j0740",
            "PSR J0740+6620",
            "NICER 2.08 M\u{2609} MSP",
            "Millisecond Pulsar",
            0.002886,
            1.22e-20,
            14.96,
            1.14,
            Some(2.08),
            "Most massive precisely Shapiro-measured pulsar; NICER R = 12.39 km",
        ),
        make_pulsar_entry(
            "j0437",
            "PSR J0437-4715",
            "NICER Brightest MSP",
            "Millisecond Pulsar",
            0.005757,
            5.73e-20,
            2.64,
            0.157,
            Some(1.42),
            "Closest and brightest MSP; NICER 2024 R = 11.36 (+0.95/-0.63) km",
        ),
        make_pulsar_entry(
            "j0030",
            "PSR J0030+0451",
            "NICER Isolated MSP",
            "Millisecond Pulsar",
            0.004865,
            1.02e-20,
            4.33,
            0.329,
            Some(1.34),
            "Non-antipodal hot-spot emission revealed multipolar surface B-field",
        ),
        make_pulsar_entry(
            "b1937",
            "PSR B1937+21",
            "First Millisecond Pulsar",
            "Millisecond Pulsar",
            0.001558,
            1.05e-19,
            71.02,
            3.5,
            None,
            "642 Hz spin frequency; historic PTA timing anchor discovered by Backer+82",
        ),
        make_pulsar_entry(
            "b1913",
            "PSR B1913+16",
            "Hulse-Taylor Binary",
            "Relativistic Binary",
            0.05903,
            8.63e-18,
            168.77,
            9.0,
            Some(1.44),
            "First double neutron star; orbital decay confirmed GR quadrupole GW emission",
        ),
        make_pulsar_entry(
            "j0737",
            "PSR J0737-3039A",
            "Double Pulsar A",
            "Relativistic Binary",
            0.02270,
            1.76e-18,
            48.92,
            0.735,
            Some(1.338),
            "Most precise strong-field GR laboratory (7 post-Keplerian parameters)",
        ),
        make_pulsar_entry(
            "sgr1935",
            "SGR 1935+2154",
            "Galactic FRB Magnetar",
            "Magnetar",
            3.245,
            1.43e-11,
            332.7,
            6.6,
            None,
            "Source of Galactic FRB 200428; directly linked magnetars to fast radio bursts",
        ),
        make_pulsar_entry(
            "sgr1806",
            "SGR 1806-20",
            "2004 Giant Flare Magnetar",
            "Magnetar",
            7.548,
            4.95e-10,
            750.0,
            8.7,
            None,
            "Ultra-strong B_s ~ 2e15 G; 2004 Dec 27 hyperflare ionized Earth upper atmosphere",
        ),
        make_pulsar_entry(
            "1e2259",
            "1E 2259+586",
            "CTB 109 AXP Magnetar",
            "Magnetar",
            6.979,
            4.84e-13,
            79.0,
            3.2,
            None,
            "Anomalous X-ray pulsar inside SNR CTB 109; exhibited first observed anti-glitch",
        ),
        make_pulsar_entry(
            "j1745",
            "PSR J1745-2900",
            "Galactic Center Magnetar",
            "Magnetar",
            3.764,
            1.385e-11,
            1480.0,
            8.3,
            None,
            "0.1 pc from Sgr A*; extreme dispersion & Faraday RM (~ -6.7e4 rad m^-2)",
        ),
        make_pulsar_entry(
            "j0952",
            "PSR J0952-0607",
            "Black Widow 2.35 M\u{2609}",
            "Millisecond Pulsar",
            0.001414,
            4.77e-21,
            22.41,
            6.26,
            Some(2.35),
            "707 Hz spider pulsar; heaviest candidate NS (2.35 +/- 0.17 M_sun, Romani+22)",
        ),
    ]
}

// ---------------------------------------------------------------------------
// Radio Pulse Dispersion (nu^-2) & Bhat+04 / Kolmogorov (nu^-4.4) Scattering
// ---------------------------------------------------------------------------

/// Cold-plasma dispersion delay relative to reference frequency `nu_ref_mhz` [ms].
pub fn dispersion_delay_ms(dm_pc_cm3: f64, nu_mhz: f64, nu_ref_mhz: f64) -> f64 {
    if !dm_pc_cm3.is_finite()
        || !nu_mhz.is_finite()
        || !nu_ref_mhz.is_finite()
        || dm_pc_cm3 <= 0.0
        || nu_mhz <= 0.0
        || nu_ref_mhz <= 0.0
    {
        return 0.0;
    }
    DISPERSION_CONST_MS_MHZ2 * dm_pc_cm3 * (1.0 / (nu_mhz * nu_mhz) - 1.0 / (nu_ref_mhz * nu_ref_mhz))
}

#[inline]
fn scattering_tau_1ghz_ms(dm_pc_cm3: f64) -> f64 {
    let log_dm = dm_pc_cm3.max(1.0).log10();
    let log_tau_1ghz = -6.46 + 0.154 * log_dm + 1.07 * log_dm * log_dm;
    10.0_f64.powf(log_tau_1ghz.clamp(-8.0, 5.0))
}

/// Bhat et al. (2004) empirical ISM pulse-broadening timescale at 1 GHz scaled as nu^-4.4 [ms].
pub fn scattering_tau_ms(dm_pc_cm3: f64, nu_mhz: f64) -> f64 {
    if !dm_pc_cm3.is_finite() || !nu_mhz.is_finite() || dm_pc_cm3 <= 0.0 || nu_mhz <= 0.0 {
        return 0.0;
    }
    scattering_tau_1ghz_ms(dm_pc_cm3) * (nu_mhz * 1.0e-3).powf(-4.4)
}

/// Abramowitz & Stegun 7.1.26 rational approximation for erfc(x) (x >= 0, accuracy < 1.5e-7).
fn erfc_nonneg(x: f64) -> f64 {
    let t = 1.0 / (1.0 + 0.3275911 * x);
    let poly = t
        * (0.254829592
            + t * (-0.284496736
                + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
    poly * (-x * x).exp()
}

/// Scaled complementary error function erfcx(x) = exp(x^2) * erfc(x) for x >= 0.
fn erfcx_nonneg(x: f64) -> f64 {
    if x < 26.0 {
        let t = 1.0 / (1.0 + 0.3275911 * x);
        t * (0.254829592
            + t * (-0.284496736
                + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))))
    } else {
        // Asymptotic expansion 1 / (sqrt(pi) * x) * (1 - 1/(2x^2))
        let inv_x2 = 1.0 / (x * x);
        (1.0 - 0.5 * inv_x2) / (std::f64::consts::PI.sqrt() * x)
    }
}

/// Precomputed Exponentially Modified Gaussian evaluator hoisting per-channel reciprocals.
#[derive(Debug, Clone, Copy)]
struct EmgKernel {
    pure_gaussian: bool,
    inv_sw: f64,
    gauss_norm: f64,
    inv_tau: f64,
    half_inv_tau: f64,
    u_offset: f64,
    inv_sqrt2_sw: f64,
    half_sw_over_tau_sq: f64,
}

impl EmgKernel {
    #[inline]
    fn new(sigma_w_ms: f64, tau_s_ms: f64) -> Self {
        const INV_SQRT_2PI: f64 = 0.398_942_280_401_432_7;
        let sw = sigma_w_ms.max(1.0e-4);
        let inv_sw = 1.0 / sw;
        let pure_gaussian = tau_s_ms <= 1.0e-3 * sw;
        let inv_tau = if pure_gaussian { 0.0 } else { 1.0 / tau_s_ms };
        let sw_over_tau = sw * inv_tau;
        Self {
            pure_gaussian,
            inv_sw,
            gauss_norm: INV_SQRT_2PI * inv_sw,
            inv_tau,
            half_inv_tau: 0.5 * inv_tau,
            u_offset: sw_over_tau * std::f64::consts::FRAC_1_SQRT_2,
            inv_sqrt2_sw: inv_sw * std::f64::consts::FRAC_1_SQRT_2,
            half_sw_over_tau_sq: 0.5 * sw_over_tau * sw_over_tau,
        }
    }

    #[inline]
    fn eval(&self, t_ms: f64) -> f64 {
        let z = t_ms * self.inv_sw;
        let gauss_arg = -0.5 * z * z;
        if self.pure_gaussian {
            return if gauss_arg < -745.0 {
                0.0
            } else {
                self.gauss_norm * gauss_arg.exp()
            };
        }
        let u = self.u_offset - t_ms * self.inv_sqrt2_sw;
        if u >= 0.0 {
            if gauss_arg < -745.0 {
                return 0.0;
            }
            let val = self.half_inv_tau * gauss_arg.exp() * erfcx_nonneg(u);
            if val.is_finite() && val >= 0.0 {
                val
            } else {
                0.0
            }
        } else {
            let exp_arg = (self.half_sw_over_tau_sq - t_ms * self.inv_tau).clamp(-700.0, 50.0);
            let term1 = self.inv_tau * exp_arg.exp();
            let term2 = if gauss_arg < -745.0 {
                0.0
            } else {
                self.half_inv_tau * gauss_arg.exp() * erfcx_nonneg(-u)
            };
            let val = (term1 - term2).max(0.0);
            if val.is_finite() {
                val
            } else {
                let _ = erfc_nonneg(-u);
                0.0
            }
        }
    }
}

/// Exponentially Modified Gaussian (Gaussian pulse width sigma_w convolved with exp(-t/tau_s)/tau_s).
pub fn emg_pulse_profile(t_ms: f64, sigma_w_ms: f64, tau_s_ms: f64) -> f64 {
    EmgKernel::new(sigma_w_ms, tau_s_ms).eval(t_ms)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DispersionSweepPoint {
    pub nu_mhz: f64,
    pub delay_ms: f64,
    pub tau_scatter_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScatteredPulsePoint {
    pub t_ms: f64,
    pub flux_400mhz: f64,
    pub flux_800mhz: f64,
    pub flux_1400mhz: f64,
    pub flux_intrinsic: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DispersedWaterfallGrid {
    pub n_freq: usize,
    pub n_time: usize,
    pub nu_min_mhz: f64,
    pub nu_max_mhz: f64,
    pub t_min_ms: f64,
    pub t_max_ms: f64,
    pub sweep_400_to_1400_ms: f64,
    pub tau_400mhz_ms: f64,
    pub tau_800mhz_ms: f64,
    pub tau_1400mhz_ms: f64,
    /// Flattened row-major intensities [n_freq * n_time] normalized to [0, 1] per channel.
    pub intensity: Vec<f64>,
}

fn compute_radio_dispersion_bundle(
    dm_pc_cm3: f64,
    pulse_width_ms: f64,
) -> (
    Vec<DispersionSweepPoint>,
    Vec<ScatteredPulsePoint>,
    DispersedWaterfallGrid,
) {
    let dm = dm_pc_cm3.clamp(2.0, 2000.0);
    let sw = pulse_width_ms.clamp(0.2, 30.0);
    let nu_ref = 1500.0_f64;
    let inv_nu_ref2 = 1.0 / (nu_ref * nu_ref);
    let dm_disp_const = DISPERSION_CONST_MS_MHZ2 * dm;
    let tau_1ghz = scattering_tau_1ghz_ms(dm);

    // 1. Exact dispersion & scattering sweep across 300-1500 MHz
    let n_sweep = 49_usize;
    let dnu_sweep = 1200.0 / ((n_sweep - 1) as f64);
    let mut sweep = Vec::with_capacity(n_sweep);
    for i in 0..n_sweep {
        let nu = 300.0 + dnu_sweep * (i as f64);
        sweep.push(DispersionSweepPoint {
            nu_mhz: nu,
            delay_ms: dm_disp_const * (1.0 / (nu * nu) - inv_nu_ref2),
            tau_scatter_ms: tau_1ghz * (nu * 1.0e-3).powf(-4.4),
        });
    }

    // 2. De-dispersed scattered pulse profiles at 400, 800, 1400 MHz
    let tau_400 = tau_1ghz * 0.4_f64.powf(-4.4);
    let tau_800 = tau_1ghz * 0.8_f64.powf(-4.4);
    let tau_1400 = tau_1ghz * 1.4_f64.powf(-4.4);

    let k_400 = EmgKernel::new(sw, tau_400);
    let k_800 = EmgKernel::new(sw, tau_800);
    let k_1400 = EmgKernel::new(sw, tau_1400);
    let k_int = EmgKernel::new(sw, 0.0);

    let t_left = -4.0 * sw;
    let t_right = (5.0 * sw + 4.5 * tau_400.min(18.0 * sw)).max(8.0 * sw);
    const N_PROF: usize = 120;
    let mut pulse_profiles = Vec::with_capacity(N_PROF);
    let dt_prof = (t_right - t_left) / ((N_PROF - 1) as f64);
    let mut max_400 = 1.0e-30_f64;
    let mut max_800 = 1.0e-30_f64;
    let mut max_1400 = 1.0e-30_f64;
    let mut max_int = 1.0e-30_f64;
    for i in 0..N_PROF {
        let t = t_left + dt_prof * (i as f64);
        let f400 = k_400.eval(t);
        let f800 = k_800.eval(t);
        let f1400 = k_1400.eval(t);
        let fint = k_int.eval(t);
        if f400 > max_400 {
            max_400 = f400;
        }
        if f800 > max_800 {
            max_800 = f800;
        }
        if f1400 > max_1400 {
            max_1400 = f1400;
        }
        if fint > max_int {
            max_int = fint;
        }
        pulse_profiles.push(ScatteredPulsePoint {
            t_ms: t,
            flux_400mhz: f400,
            flux_800mhz: f800,
            flux_1400mhz: f1400,
            flux_intrinsic: fint,
        });
    }
    let inv_n400 = 1.0 / max_400;
    let inv_n800 = 1.0 / max_800;
    let inv_n1400 = 1.0 / max_1400;
    let inv_nint = 1.0 / max_int;
    for pt in &mut pulse_profiles {
        pt.flux_400mhz *= inv_n400;
        pt.flux_800mhz *= inv_n800;
        pt.flux_1400mhz *= inv_n1400;
        pt.flux_intrinsic *= inv_nint;
    }

    // 3. 2D Dynamic Spectrum Waterfall across 400-1400 MHz
    let n_freq = 36_usize;
    let n_time = 96_usize;
    let nu_min = 400.0_f64;
    let nu_max = 1400.0_f64;
    let inv_nu_max2 = 1.0 / (nu_max * nu_max);
    let sweep_total = dm_disp_const * (1.0 / (nu_min * nu_min) - inv_nu_max2);
    let t_pad = (0.10 * sweep_total).max(3.5 * sw);
    let t_min = -t_pad;
    let t_max = sweep_total + t_pad + (2.5 * tau_400).min(0.45 * sweep_total + 6.0 * sw);
    let eff_sw = sw.max(0.014 * (t_max - t_min));
    let dt_wf = (t_max - t_min) / ((n_time - 1) as f64);
    let dnu_wf = (nu_max - nu_min) / ((n_freq - 1) as f64);
    let tau_cap = 0.55 * (t_max - t_min);

    let mut intensity = vec![0.0_f64; n_freq * n_time];
    for f_idx in 0..n_freq {
        let nu = nu_min + dnu_wf * (f_idx as f64);
        let dt = dm_disp_const * (1.0 / (nu * nu) - inv_nu_max2);
        let tau_nu = (tau_1ghz * (nu * 1.0e-3).powf(-4.4)).min(tau_cap);
        let kernel = EmgKernel::new(eff_sw, tau_nu);
        let row_start = f_idx * n_time;
        let row = &mut intensity[row_start..row_start + n_time];
        let t_start = t_min - dt;
        let mut row_max = 1.0e-30_f64;
        for (t_idx, slot) in row.iter_mut().enumerate() {
            let val = kernel.eval(t_start + dt_wf * (t_idx as f64));
            *slot = val;
            if val > row_max {
                row_max = val;
            }
        }
        let inv_row_max = 1.0 / row_max;
        for slot in row.iter_mut() {
            *slot *= inv_row_max;
        }
    }

    let waterfall = DispersedWaterfallGrid {
        n_freq,
        n_time,
        nu_min_mhz: nu_min,
        nu_max_mhz: nu_max,
        t_min_ms: t_min,
        t_max_ms: t_max,
        sweep_400_to_1400_ms: sweep_total,
        tau_400mhz_ms: tau_400,
        tau_800mhz_ms: tau_800,
        tau_1400mhz_ms: tau_1400,
        intensity,
    };

    (sweep, pulse_profiles, waterfall)
}

// ---------------------------------------------------------------------------
// EoS Scorecard & Comparison Curves
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EosComparisonCurve {
    pub preset_id: String,
    pub preset_name: String,
    pub m_tov_msun: f64,
    pub r_14_km: f64,
    pub lambda_14: f64,
    pub points: Vec<TovStarSolution>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EosScorecardRow {
    pub preset_id: String,
    pub preset_name: String,
    pub family: String,
    pub m_tov_msun: f64,
    pub r_14_km: f64,
    pub r_208_km: Option<f64>,
    pub lambda_14: f64,
    pub lambda_tilde_gw170817: f64,
    pub max_cs2: f64,
    pub pass_2msun: bool,
    pub pass_nicer_j0030: bool,
    pub pass_nicer_j0740: bool,
    pub pass_nicer_j0437: bool,
    pub pass_gw170817_lambda: bool,
    pub pass_causal: bool,
    pub verdict: String,
}

fn evaluate_eos_scorecard(
    preset_id: &str,
    preset_name: &str,
    family: &str,
    branch: &[TovStarSolution],
) -> EosScorecardRow {
    let peak = branch.last();
    let m_tov = peak.map_or(0.0, |s| s.mass_msun);
    let max_cs2 = branch
        .iter()
        .map(|s| s.central_cs2)
        .fold(0.0_f64, f64::max);

    let (r_14, lam_14) = interpolate_star_at_mass(branch, 1.40)
        .map(|(r, l, _, _)| (r, l))
        .unwrap_or((0.0, 0.0));
    let r_134 = interpolate_star_at_mass(branch, 1.34).map(|(r, _, _, _)| r);
    let r_142 = interpolate_star_at_mass(branch, 1.42).map(|(r, _, _, _)| r);
    let r_208 = interpolate_star_at_mass(branch, 2.08).map(|(r, _, _, _)| r);

    // GW170817 component masses M1 = 1.46 M_sun, M2 = 1.27 M_sun (chirp mass 1.186 M_sun)
    let lam_m1 = interpolate_star_at_mass(branch, 1.46)
        .map(|(_, l, _, _)| l)
        .unwrap_or(lam_14);
    let lam_m2 = interpolate_star_at_mass(branch, 1.27)
        .map(|(_, l, _, _)| l)
        .unwrap_or(lam_14);
    let lambda_tilde = binary_lambda_tilde(1.46, 1.27, lam_m1, lam_m2);

    let pass_2msun = m_tov >= HEAVY_PULSAR_MASS_BOUND_MSUN;
    // Within ~2-sigma of NICER bands
    let pass_nicer_j0030 = r_134.is_some_and(|r| (10.33..=14.99).contains(&r));
    let pass_nicer_j0437 = r_142.is_some_and(|r| (10.10..=13.26).contains(&r));
    let pass_nicer_j0740 =
        m_tov >= 1.94 && r_208.or_else(|| interpolate_star_at_mass(branch, m_tov * 0.98).map(|x| x.0)).is_some_and(|r| (10.43..=14.99).contains(&r));
    let pass_gw170817_lambda = lam_14 > 0.0 && lam_14 <= GW170817_LAMBDA14_UPPER;
    let pass_causal = max_cs2 <= 1.05; // Piecewise polytrope numerical tolerance around 1.0

    let passes = [
        pass_2msun,
        pass_nicer_j0030,
        pass_nicer_j0740,
        pass_nicer_j0437,
        pass_gw170817_lambda,
    ]
    .iter()
    .filter(|&&b| b)
    .count();

    let verdict = if passes == 5 {
        "Consistent (5/5)".to_string()
    } else if passes >= 4 {
        format!("Marginal ({passes}/5)")
    } else {
        format!("Tension ({passes}/5)")
    };

    EosScorecardRow {
        preset_id: preset_id.to_string(),
        preset_name: preset_name.to_string(),
        family: family.to_string(),
        m_tov_msun: m_tov,
        r_14_km: r_14,
        r_208_km: r_208,
        lambda_14: lam_14,
        lambda_tilde_gw170817: lambda_tilde,
        max_cs2,
        pass_2msun,
        pass_nicer_j0030,
        pass_nicer_j0740,
        pass_nicer_j0437,
        pass_gw170817_lambda,
        pass_causal,
        verdict,
    }
}

// ---------------------------------------------------------------------------
// Request / Response & Benchmarks Bundles
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NeutronStarRequest {
    pub eos_preset: EosPreset,
    /// Interactive nuclear core pressure stiffness multiplier [0.75, 1.35].
    pub stiffness_scale: f64,
    /// Target neutron star mass [1.0, 2.3] M_sun for radial interior structure.
    pub target_mass_msun: f64,
    /// Selected pulsar/magnetar ID from ATNF/McGill catalog.
    pub pulsar_id: String,
    /// Radio pulse dispersion measure DM [2, 1500] pc cm^-3.
    pub dm_pc_cm3: f64,
    /// Intrinsic Gaussian pulse width [0.5, 20.0] ms.
    pub pulse_width_ms: f64,
}

impl Default for NeutronStarRequest {
    fn default() -> Self {
        Self {
            eos_preset: EosPreset::Sly4,
            stiffness_scale: 1.0,
            target_mass_msun: 1.40,
            pulsar_id: "crab".to_string(),
            dm_pc_cm3: 56.77,
            pulse_width_ms: 2.5,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NeutronStarResult {
    pub eos_preset_id: String,
    pub eos_preset_name: String,
    pub eos_family: String,
    pub stiffness_scale: f64,
    pub target_mass_requested_msun: f64,
    pub target_mass_actual_msun: f64,
    pub m_tov_msun: f64,
    pub r_at_m_tov_km: f64,
    pub rho_c_at_m_tov_g_cm3: f64,
    pub r_14_km: f64,
    pub lambda_14: f64,
    pub k2_14: f64,
    pub lambda_tilde_bns14: f64,
    pub lambda_tilde_gw170817: f64,
    pub max_compactness: f64,
    pub buchdahl_limit: f64,
    pub max_cs2_at_tov: f64,
    pub target_star: TovStarSolution,
    pub mr_sequence: Vec<TovStarSolution>,
    pub comparison_eos: Vec<EosComparisonCurve>,
    pub interior_profile: Vec<InteriorProfilePoint>,
    pub eos_curve: Vec<EosCurvePoint>,
    pub scorecard: Vec<EosScorecardRow>,
    pub active_scorecard: EosScorecardRow,
    pub selected_pulsar: PulsarCatalogEntry,
    pub dm_pc_cm3: f64,
    pub pulse_width_ms: f64,
    pub dispersion_sweep: Vec<DispersionSweepPoint>,
    pub scattered_pulse: Vec<ScatteredPulsePoint>,
    pub waterfall: DispersedWaterfallGrid,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NeutronStarBibtexRef {
    pub key: String,
    pub label: String,
    pub bibtex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NeutronStarBenchmarksBundle {
    pub eos_presets: Vec<EosPresetSpec>,
    pub nicer_gw_constraints: Vec<NicerContourConstraint>,
    pub heavy_pulsar_mass_bound_msun: f64,
    pub gw170817_lambda14_upper: f64,
    pub buchdahl_compactness_limit: f64,
    pub causal_r_over_gm_limit: f64,
    pub b_qed_gauss: f64,
    pub pulsars: Vec<PulsarCatalogEntry>,
    pub bibtex_refs: Vec<NeutronStarBibtexRef>,
}

/// Execute the full Neutron Star EoS, TOV + Tidal Deformability, NICER/GW170817 Scorecard,
/// Pulsar P-Pdot & Radio Pulse Dispersion/Scattering analysis.
pub fn analyze_neutron_star(req: &NeutronStarRequest) -> NeutronStarResult {
    let t0 = Instant::now();

    let defaults = NeutronStarRequest::default();
    let scale = if req.stiffness_scale.is_finite() {
        req.stiffness_scale
    } else {
        defaults.stiffness_scale
    }
    .clamp(0.75, 1.35);
    let target_m = if req.target_mass_msun.is_finite() {
        req.target_mass_msun
    } else {
        defaults.target_mass_msun
    }
    .clamp(1.0, 2.3);
    let dm = if req.dm_pc_cm3.is_finite() {
        req.dm_pc_cm3
    } else {
        defaults.dm_pc_cm3
    }
    .clamp(2.0, 2000.0);
    let pw = if req.pulse_width_ms.is_finite() {
        req.pulse_width_ms
    } else {
        defaults.pulse_width_ms
    }
    .clamp(0.5, 20.0);

    let active_eos = PiecewisePolytropeEos::from_preset(req.eos_preset, scale);
    let mr_sequence = compute_mr_sequence(&active_eos, 36);
    let eos_curve = compute_eos_curve(&active_eos, 64);

    let peak_star = mr_sequence
        .last()
        .cloned()
        .unwrap_or_else(|| solve_tov_star(&active_eos, 1.8e15, false));

    let (r_14, lambda_14, k2_14, _) =
        interpolate_star_at_mass(&mr_sequence, 1.40).unwrap_or((peak_star.radius_km, peak_star.lambda_tidal, peak_star.love_k2, peak_star.rho_c_g_cm3));
    let lam_146 = interpolate_star_at_mass(&mr_sequence, 1.46)
        .map(|x| x.1)
        .unwrap_or(lambda_14);
    let lam_127 = interpolate_star_at_mass(&mr_sequence, 1.27)
        .map(|x| x.1)
        .unwrap_or(lambda_14);
    let lambda_tilde_bns14 = binary_lambda_tilde(1.40, 1.40, lambda_14, lambda_14);
    let lambda_tilde_gw170817 = binary_lambda_tilde(1.46, 1.27, lam_146, lam_127);

    let (target_star, interior_profile) =
        solve_target_mass_star(&active_eos, &mr_sequence, target_m);

    // Cached comparison curves & scorecard across all 5 canonical (unscaled) EoS presets.
    // These depend only on the fixed Read et al. (2009) preset parameters at scale = 1.0.
    static CANONICAL_EOS_CACHE: std::sync::OnceLock<(
        Vec<EosComparisonCurve>,
        Vec<EosScorecardRow>,
    )> = std::sync::OnceLock::new();
    let (comparison_eos, scorecard) = CANONICAL_EOS_CACHE
        .get_or_init(|| {
            let mut curves = Vec::with_capacity(EosPreset::ALL.len());
            let mut rows = Vec::with_capacity(EosPreset::ALL.len());
            for preset in EosPreset::ALL {
                let spec = preset.spec();
                let eos_i = PiecewisePolytropeEos::from_preset(preset, 1.0);
                let branch_i = compute_mr_sequence(&eos_i, 30);
                let row_i = evaluate_eos_scorecard(&spec.id, &spec.name, &spec.family, &branch_i);
                curves.push(EosComparisonCurve {
                    preset_id: spec.id,
                    preset_name: spec.name,
                    m_tov_msun: row_i.m_tov_msun,
                    r_14_km: row_i.r_14_km,
                    lambda_14: row_i.lambda_14,
                    points: branch_i,
                });
                rows.push(row_i);
            }
            (curves, rows)
        })
        .clone();

    let active_spec = req.eos_preset.spec();
    let active_name = if (scale - 1.0).abs() > 1.0e-3 {
        format!("{} (x{:.2})", active_spec.name, scale)
    } else {
        active_spec.name.clone()
    };
    let active_scorecard = evaluate_eos_scorecard(
        &active_spec.id,
        &active_name,
        &active_spec.family,
        &mr_sequence,
    );

    let catalog = builtin_pulsar_catalog();
    let selected_pulsar = catalog
        .iter()
        .find(|p| p.id.eq_ignore_ascii_case(req.pulsar_id.trim()))
        .cloned()
        .unwrap_or_else(|| catalog[0].clone());

    let (dispersion_sweep, scattered_pulse, waterfall) = compute_radio_dispersion_bundle(dm, pw);

    let max_compactness = mr_sequence
        .iter()
        .map(|s| s.compactness)
        .fold(0.0_f64, f64::max);
    let max_cs2_at_tov = mr_sequence
        .iter()
        .map(|s| s.central_cs2)
        .fold(0.0_f64, f64::max);

    NeutronStarResult {
        eos_preset_id: active_spec.id,
        eos_preset_name: active_name,
        eos_family: active_spec.family,
        stiffness_scale: scale,
        target_mass_requested_msun: target_m,
        target_mass_actual_msun: target_star.mass_msun,
        m_tov_msun: peak_star.mass_msun,
        r_at_m_tov_km: peak_star.radius_km,
        rho_c_at_m_tov_g_cm3: peak_star.rho_c_g_cm3,
        r_14_km: r_14,
        lambda_14,
        k2_14,
        lambda_tilde_bns14,
        lambda_tilde_gw170817,
        max_compactness,
        buchdahl_limit: BUCHDAHL_COMPACTNESS_LIMIT,
        max_cs2_at_tov,
        target_star,
        mr_sequence,
        comparison_eos,
        interior_profile,
        eos_curve,
        scorecard,
        active_scorecard,
        selected_pulsar,
        dm_pc_cm3: dm,
        pulse_width_ms: pw,
        dispersion_sweep,
        scattered_pulse,
        waterfall,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

pub fn get_neutron_star_benchmarks() -> NeutronStarBenchmarksBundle {
    NeutronStarBenchmarksBundle {
        eos_presets: EosPreset::ALL.iter().map(|p| p.spec()).collect(),
        nicer_gw_constraints: builtin_nicer_gw_constraints(),
        heavy_pulsar_mass_bound_msun: HEAVY_PULSAR_MASS_BOUND_MSUN,
        gw170817_lambda14_upper: GW170817_LAMBDA14_UPPER,
        buchdahl_compactness_limit: BUCHDAHL_COMPACTNESS_LIMIT,
        causal_r_over_gm_limit: CAUSAL_R_OVER_GM_LIMIT,
        b_qed_gauss: B_QED_GAUSS,
        pulsars: builtin_pulsar_catalog(),
        bibtex_refs: neutron_star_bibtex_refs(),
    }
}

// ---------------------------------------------------------------------------
// Exporters: RFC-4180 CSV, ApJ deluxetable* LaTeX, ADS BibTeX
// ---------------------------------------------------------------------------

pub fn neutron_star_bibtex_refs() -> Vec<NeutronStarBibtexRef> {
    vec![
        NeutronStarBibtexRef {
            key: "OppenheimerVolkoff1939".to_string(),
            label: "Oppenheimer & Volkoff (1939) — Relativistic TOV Equations".to_string(),
            bibtex: "@ARTICLE{OppenheimerVolkoff1939,\n  author = {{Oppenheimer}, J.~R. and {Volkoff}, G.~M.},\n  title = \"{On Massive Neutron Cores}\",\n  journal = {Physical Review},\n  year = 1939,\n  volume = {55},\n  pages = {374-381},\n  doi = {10.1103/PhysRev.55.374}\n}".to_string(),
        },
        NeutronStarBibtexRef {
            key: "Hinderer2008".to_string(),
            label: "Hinderer (2008) — Tidal Love Numbers of Neutron Stars".to_string(),
            bibtex: "@ARTICLE{Hinderer2008,\n  author = {{Hinderer}, Tanja},\n  title = \"{Tidal Love Numbers of Neutron Stars}\",\n  journal = {\\apj},\n  year = 2008,\n  volume = {677},\n  pages = {1216-1220},\n  doi = {10.1086/533487}\n}".to_string(),
        },
        NeutronStarBibtexRef {
            key: "Read2009".to_string(),
            label: "Read et al. (2009) — Piecewise-Polytrope Nuclear EoS Parameterization".to_string(),
            bibtex: "@ARTICLE{Read2009,\n  author = {{Read}, Jocelyn S. and {Lackey}, Benjamin D. and {Owen}, Benjamin J. and {Friedman}, John L.},\n  title = \"{Constraints on a phenomenologically parametrized neutron-star equation of state}\",\n  journal = {\\prd},\n  year = 2009,\n  volume = {79},\n  eid = {124032},\n  doi = {10.1103/PhysRevD.79.124032}\n}".to_string(),
        },
        NeutronStarBibtexRef {
            key: "Abbott2018GW170817".to_string(),
            label: "Abbott et al. (2018) — GW170817 Measurements of Neutron Star Radii & EoS".to_string(),
            bibtex: "@ARTICLE{Abbott2018GW170817,\n  author = {{Abbott}, B.~P. and {LIGO Scientific Collaboration} and {Virgo Collaboration}},\n  title = \"{GW170817: Measurements of Neutron Star Radii and Equation of State}\",\n  journal = {\\prl},\n  year = 2018,\n  volume = {121},\n  eid = {161101},\n  doi = {10.1103/PhysRevLett.121.161101}\n}".to_string(),
        },
        NeutronStarBibtexRef {
            key: "Riley2019".to_string(),
            label: "Riley et al. (2019) — NICER Mass-Radius of PSR J0030+0451".to_string(),
            bibtex: "@ARTICLE{Riley2019,\n  author = {{Riley}, Thomas E. and {Watts}, Anna L. and {Bogdanov}, Slavko and et al.},\n  title = \"{A NICER View of PSR J0030+0451: Millisecond Pulsar Parameter Estimation}\",\n  journal = {\\apjl},\n  year = 2019,\n  volume = {887},\n  eid = {L21},\n  doi = {10.3847/2041-8213/ab481c}\n}".to_string(),
        },
        NeutronStarBibtexRef {
            key: "Riley2021".to_string(),
            label: "Riley et al. (2021) — NICER Mass-Radius of Massive Pulsar PSR J0740+6620".to_string(),
            bibtex: "@ARTICLE{Riley2021,\n  author = {{Riley}, Thomas E. and {Watts}, Anna L. and {Ray}, Paul S. and et al.},\n  title = \"{A NICER View of the Massive Pulsar PSR J0740+6620 Informed by Radio Timing and XMM-Newton Spectroscopy}\",\n  journal = {\\apjl},\n  year = 2021,\n  volume = {918},\n  eid = {L27},\n  doi = {10.3847/2041-8213/ac0a81}\n}".to_string(),
        },
        NeutronStarBibtexRef {
            key: "Choudhury2024".to_string(),
            label: "Choudhury et al. (2024) — NICER Mass-Radius of PSR J0437-4715".to_string(),
            bibtex: "@ARTICLE{Choudhury2024,\n  author = {{Choudhury}, Devarshi and {Salmi}, Tuomo and {Vinciguerra}, Serena and et al.},\n  title = \"{A NICER View of the Nearest and Brightest Millisecond Pulsar: PSR J0437-4715}\",\n  journal = {\\apjl},\n  year = 2024,\n  volume = {971},\n  eid = {L20},\n  doi = {10.3847/2041-8213/ad5a6f}\n}".to_string(),
        },
        NeutronStarBibtexRef {
            key: "KaspiBeloborodov2017".to_string(),
            label: "Kaspi & Beloborodov (2017) — Magnetars (ARA&A Review)".to_string(),
            bibtex: "@ARTICLE{KaspiBeloborodov2017,\n  author = {{Kaspi}, Victoria M. and {Beloborodov}, Andrei M.},\n  title = \"{Magnetars}\",\n  journal = {\\araa},\n  year = 2017,\n  volume = {55},\n  pages = {261-301},\n  doi = {10.1146/annurev-astro-081915-023329}\n}".to_string(),
        },
        NeutronStarBibtexRef {
            key: "Manchester2005ATNF".to_string(),
            label: "Manchester et al. (2005) — ATNF Pulsar Catalogue".to_string(),
            bibtex: "@ARTICLE{Manchester2005ATNF,\n  author = {{Manchester}, R.~N. and {Hobbs}, G.~B. and {Teoh}, A. and {Hobbs}, M.},\n  title = \"{The Australia Telescope National Facility Pulsar Catalogue}\",\n  journal = {\\aj},\n  year = 2005,\n  volume = {129},\n  pages = {1993-2006},\n  doi = {10.1086/428488}\n}".to_string(),
        },
    ]
}

/// Format all curated ADS BibTeX entries for Wave 60A.
pub fn format_neutron_star_bibtex() -> String {
    neutron_star_bibtex_refs()
        .into_iter()
        .map(|r| r.bibtex)
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// Format RFC-4180 CSV containing the TOV M-R-Lambda sequence and EoS scorecard.
pub fn format_neutron_star_csv(res: &NeutronStarResult) -> String {
    let mut out = String::with_capacity(4096);
    out.push_str("# Cosmic Gas Studio - Neutron Star EoS & Relativistic TOV Export (Wave 60A)\r\n");
    let _ = write!(
        out,
        "# EoS: {}, stiffness_scale={:.3}, M_TOV={:.4} M_sun, R_1.4={:.3} km, Lambda_1.4={:.1}, Lambda_tilde_GW170817={:.1}\r\n",
        res.eos_preset_name,
        res.stiffness_scale,
        res.m_tov_msun,
        res.r_14_km,
        res.lambda_14,
        res.lambda_tilde_gw170817,
    );
    out.push_str(
        "rho_c_g_cm3,p_c_dyne_cm2,mass_msun,radius_km,compactness,love_k2,lambda_tidal,central_cs2,surface_redshift_z\r\n",
    );
    for pt in &res.mr_sequence {
        let _ = write!(
            out,
            "{:.6e},{:.6e},{:.5},{:.4},{:.5},{:.6},{:.2},{:.5},{:.5}\r\n",
            pt.rho_c_g_cm3,
            pt.p_c_dyne_cm2,
            pt.mass_msun,
            pt.radius_km,
            pt.compactness,
            pt.love_k2,
            pt.lambda_tidal,
            pt.central_cs2,
            pt.surface_redshift_z,
        );
    }
    out
}

/// Format publication-ready ApJ `deluxetable*` LaTeX table comparing the 5 nuclear EoS models
/// against NICER, GW170817, and heavy-pulsar constraints.
pub fn format_neutron_star_apj_latex(res: &NeutronStarResult) -> String {
    let mut out = String::with_capacity(3072);
    out.push_str("\\begin{deluxetable*}{lcccccccl}\n");
    out.push_str("\\tablecaption{Relativistic TOV Neutron Star Properties and Multi-Messenger EoS Scorecard\\label{tab:ns_eos}}\n");
    out.push_str("\\tablehead{\n");
    out.push_str("  \\colhead{EoS} &\n");
    out.push_str("  \\colhead{$M_{\\rm TOV}$} &\n");
    out.push_str("  \\colhead{$R_{1.4}$} &\n");
    out.push_str("  \\colhead{$R_{2.08}$} &\n");
    out.push_str("  \\colhead{$\\Lambda_{1.4}$} &\n");
    out.push_str("  \\colhead{$\\tilde{\\Lambda}_{\\rm GW170817}$} &\n");
    out.push_str("  \\colhead{$\\max(c_s^2/c^2)$} &\n");
    out.push_str("  \\colhead{GW170817} &\n");
    out.push_str("  \\colhead{Verdict} \\\\\n");
    out.push_str("  \\colhead{} & \\colhead{($M_\\odot$)} & \\colhead{(km)} & \\colhead{(km)} & \\colhead{} & \\colhead{} & \\colhead{} & \\colhead{($\\Lambda_{1.4}\\le 580$)} & \\colhead{}\n");
    out.push_str("}\n");
    out.push_str("\\startdata\n");
    let write_row = |out: &mut String, name_suffix: &str, row: &EosScorecardRow| {
        let gw_str = if row.pass_gw170817_lambda { "Pass" } else { "Fail" };
        let _ = write!(
            out,
            "{}{} & {:.2} & {:.2} & ",
            row.preset_name, name_suffix, row.m_tov_msun, row.r_14_km
        );
        match row.r_208_km {
            Some(r) => {
                let _ = write!(out, "{r:.2}");
            }
            None => out.push_str("\\nodata"),
        }
        let _ = writeln!(
            out,
            " & {:.0} & {:.0} & {:.2} & {} & {} \\\\",
            row.lambda_14, row.lambda_tilde_gw170817, row.max_cs2, gw_str, row.verdict,
        );
    };
    for row in &res.scorecard {
        write_row(&mut out, "", row);
    }
    if (res.stiffness_scale - 1.0).abs() > 1.0e-3 {
        out.push_str("\\hline\n");
        write_row(&mut out, " (Active)", &res.active_scorecard);
    }
    out.push_str("\\enddata\n");
    out.push_str("\\tablecomments{Computed via RK4 integration of the TOV equations coupled to the Hinderer (2008) quadrupolar tidal perturbation ODE using Read et al. (2009) piecewise-polytrope nuclear equations of state. Observational benchmarks: PSR J0740+6620 ($M \\ge 2.01\\,M_\\odot$), NICER PSR J0030+0451, PSR J0437-4715, PSR J0740+6620, and GW170817 ($\\Lambda_{1.4} = 190^{+390}_{-120}$).}\n");
    out.push_str("\\end{deluxetable*}\n");
    out
}

// ---------------------------------------------------------------------------
// Unit tests (7 physics & export invariants)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sly4_and_ap4_meet_heavy_pulsar_and_nicer_radii() {
        for preset in [EosPreset::Sly4, EosPreset::Ap4] {
            let eos = PiecewisePolytropeEos::from_preset(preset, 1.0);
            let seq = compute_mr_sequence(&eos, 36);
            let m_tov = seq.last().unwrap().mass_msun;
            let (r_14, lam_14, _, _) = interpolate_star_at_mass(&seq, 1.40).unwrap();
            assert!(
                m_tov >= 1.98,
                "{:?} M_TOV={m_tov:.3} must exceed 1.98 M_sun",
                preset
            );
            assert!(
                (10.5..=13.0).contains(&r_14),
                "{:?} R_1.4={r_14:.2} km outside [10.5, 13.0] km",
                preset
            );
            assert!(
                lam_14 > 100.0 && lam_14 < 650.0,
                "{:?} Lambda_1.4={lam_14:.1} out of expected range",
                preset
            );
        }
    }

    #[test]
    fn test_stiff_eos_have_larger_r14_and_lambda14_than_soft() {
        let get_14 = |preset: EosPreset| {
            let eos = PiecewisePolytropeEos::from_preset(preset, 1.0);
            let seq = compute_mr_sequence(&eos, 32);
            interpolate_star_at_mass(&seq, 1.40).unwrap()
        };
        let (r_sly, lam_sly, _, _) = get_14(EosPreset::Sly4);
        let (r_ap4, lam_ap4, _, _) = get_14(EosPreset::Ap4);
        let (r_mpa, lam_mpa, _, _) = get_14(EosPreset::Mpa1);
        let (r_dd2, lam_dd2, _, _) = get_14(EosPreset::Dd2);

        assert!(r_dd2 > r_sly && r_dd2 > r_ap4, "DD2 R_1.4={r_dd2:.2} should exceed SLy4={r_sly:.2} & AP4={r_ap4:.2}");
        assert!(r_mpa > r_sly && r_mpa > r_ap4, "MPA1 R_1.4={r_mpa:.2} should exceed SLy4={r_sly:.2} & AP4={r_ap4:.2}");
        assert!(lam_dd2 > lam_sly && lam_dd2 > lam_ap4, "DD2 Lambda_1.4={lam_dd2:.1} should exceed SLy4={lam_sly:.1} & AP4={lam_ap4:.1}");
        assert!(lam_mpa > lam_sly && lam_mpa > lam_ap4, "MPA1 Lambda_1.4={lam_mpa:.1} should exceed SLy4={lam_sly:.1} & AP4={lam_ap4:.1}");
    }

    #[test]
    fn test_lambda_decreases_monotonically_with_mass() {
        let eos = PiecewisePolytropeEos::from_preset(EosPreset::Sly4, 1.0);
        let seq = compute_mr_sequence(&eos, 35);
        let masses = [1.0, 1.2, 1.4, 1.6, 1.8, 2.0];
        let mut prev_lam = f64::INFINITY;
        for m in masses {
            let (_, lam, _, _) = interpolate_star_at_mass(&seq, m).unwrap();
            assert!(
                lam < prev_lam && lam > 0.0,
                "Lambda(M={m})={lam:.2} did not decrease monotonically from {prev_lam:.2}"
            );
            prev_lam = lam;
        }
    }

    #[test]
    fn test_compactness_strictly_below_buchdahl_limit() {
        for preset in EosPreset::ALL {
            let eos = PiecewisePolytropeEos::from_preset(preset, 1.0);
            let seq = compute_mr_sequence(&eos, 30);
            for s in &seq {
                assert!(
                    s.compactness < BUCHDAHL_COMPACTNESS_LIMIT,
                    "{:?} compactness {:.4} violated Buchdahl limit 4/9",
                    preset,
                    s.compactness
                );
            }
        }
    }

    #[test]
    fn test_crab_pulsar_spindown_diagnostics() {
        let catalog = builtin_pulsar_catalog();
        let crab = catalog.iter().find(|p| p.id == "crab").unwrap();
        // B_s ~ 3.8e12 G
        assert!(
            (crab.b_surface_g - 3.8e12).abs() / 3.8e12 < 0.05,
            "Crab B_s={:.3e} G should be ~3.8e12 G",
            crab.b_surface_g
        );
        // tau_c ~ 1.26 kyr
        assert!(
            (crab.tau_c_yr - 1257.0).abs() < 40.0,
            "Crab tau_c={:.1} yr should be ~1260 yr",
            crab.tau_c_yr
        );
        // E_dot ~ 4.5e38 erg s^-1
        assert!(
            crab.edot_erg_s > 4.0e38 && crab.edot_erg_s < 5.0e38,
            "Crab E_dot={:.3e} erg/s out of expected range",
            crab.edot_erg_s
        );
    }

    #[test]
    fn test_radio_dispersion_exact_nu_minus_2_scaling() {
        let dm = 100.0;
        let nu_inf = 1.0e9; // effectively infinite frequency
        let dt_400 = dispersion_delay_ms(dm, 400.0, nu_inf);
        let dt_800 = dispersion_delay_ms(dm, 800.0, nu_inf);
        let ratio = dt_400 / dt_800;
        assert!(
            (ratio - 4.0).abs() < 1.0e-5,
            "Dispersion delay ratio (400 vs 800 MHz) = {ratio:.6}, expected exact 4.0"
        );
        // Scattering scales as nu^-4.4
        let tau_400 = scattering_tau_ms(dm, 400.0);
        let tau_800 = scattering_tau_ms(dm, 800.0);
        let s_ratio = tau_400 / tau_800;
        let expected_s = 2.0_f64.powf(4.4);
        assert!(
            (s_ratio - expected_s).abs() / expected_s < 1.0e-6,
            "Scattering ratio={s_ratio:.4}, expected 2^4.4={expected_s:.4}"
        );
    }

    #[test]
    fn test_all_presets_and_exporters_finite_and_nan_free() {
        for preset in EosPreset::ALL {
            let req = NeutronStarRequest {
                eos_preset: preset,
                stiffness_scale: 1.0,
                target_mass_msun: 1.40,
                pulsar_id: "sgr1935".to_string(),
                dm_pc_cm3: 332.7,
                pulse_width_ms: 2.0,
            };
            let res = analyze_neutron_star(&req);
            assert!(res.m_tov_msun.is_finite() && res.m_tov_msun > 1.8);
            assert!(res.r_14_km.is_finite() && res.r_14_km > 9.0);
            assert!(res.lambda_14.is_finite() && res.lambda_14 > 0.0);
            assert!(!res.interior_profile.is_empty());
            assert!(res
                .waterfall
                .intensity
                .iter()
                .all(|v| v.is_finite() && *v >= 0.0));

            let csv = format_neutron_star_csv(&res);
            let tex = format_neutron_star_apj_latex(&res);
            let bib = format_neutron_star_bibtex();
            for (name, txt) in [("csv", csv), ("latex", tex), ("bibtex", bib)] {
                assert!(!txt.is_empty(), "{name} export empty");
                assert!(
                    !txt.contains("NaN") && !txt.contains("Infinity") && !txt.contains("-inf"),
                    "{name} export for {:?} contains non-finite text",
                    preset
                );
            }
        }
    }

    #[test]
    fn test_solve_target_mass_star_single_point_branch_and_nan_request() {
        let eos = PiecewisePolytropeEos::from_preset(EosPreset::Sly4, 1.0);
        let single_star = solve_tov_star(&eos, 1.0e15, false);
        let (sol, profile) = solve_target_mass_star(&eos, &[single_star], 1.4);
        assert!(sol.mass_msun.is_finite() && sol.radius_km.is_finite());
        assert!(!profile.is_empty());

        let nan_req = NeutronStarRequest {
            eos_preset: EosPreset::Sly4,
            stiffness_scale: f64::NAN,
            target_mass_msun: f64::NAN,
            pulsar_id: "crab".to_string(),
            dm_pc_cm3: f64::NAN,
            pulse_width_ms: f64::NAN,
        };
        let res = analyze_neutron_star(&nan_req);
        assert!(res.m_tov_msun.is_finite() && res.m_tov_msun > 1.8);
        assert!(res.r_14_km.is_finite() && res.lambda_14.is_finite());
        assert!(res
            .interior_profile
            .iter()
            .all(|p| p.enclosed_mass_msun.is_finite()));
    }

    #[test]
    fn test_polytrope_precomp_reciprocals_and_canonical_cache_parity() {
        let eos = PiecewisePolytropeEos::from_preset(EosPreset::Ap4, 1.0);
        for &rho in &[1.0e11, 5.0e13, 3.0e14, 1.2e15] {
            let p = eos.pressure_from_rho(rho);
            let (rho_back, eps_back, cs2_back) = eos.state_from_pressure_cgs(p);
            let eps_ref = eos.energy_density_from_rho(rho);
            let cs2_ref = eos.cs2_from_rho(rho);
            assert!((rho_back - rho).abs() / rho < 1.0e-11);
            assert!((eps_back - eps_ref).abs() / eps_ref < 1.0e-11);
            assert!((cs2_back - cs2_ref).abs() < 1.0e-11);
        }

        let r1 = analyze_neutron_star(&NeutronStarRequest {
            eos_preset: EosPreset::Sly4,
            stiffness_scale: 1.0,
            target_mass_msun: 1.4,
            pulsar_id: "crab".to_string(),
            dm_pc_cm3: 56.7,
            pulse_width_ms: 3.0,
        });
        let r2 = analyze_neutron_star(&NeutronStarRequest {
            eos_preset: EosPreset::Mpa1,
            stiffness_scale: 1.1,
            target_mass_msun: 1.6,
            pulsar_id: "crab".to_string(),
            dm_pc_cm3: 56.7,
            pulse_width_ms: 3.0,
        });
        assert_eq!(r1.comparison_eos.len(), EosPreset::ALL.len());
        assert_eq!(r2.comparison_eos.len(), EosPreset::ALL.len());
        for (a, b) in r1.comparison_eos.iter().zip(r2.comparison_eos.iter()) {
            assert_eq!(a.preset_id, b.preset_id);
            assert!((a.m_tov_msun - b.m_tov_msun).abs() < 1.0e-15);
            assert!((a.r_14_km - b.r_14_km).abs() < 1.0e-15);
        }
    }

    #[test]
    fn test_wave93d_neutron_star_golden_parity() {
        let eos = PiecewisePolytropeEos::from_preset(EosPreset::Sly4, 1.05);
        let mut hint = eos.segments.len() - 1;
        for &rho in &[2.0e15, 1.0e15, 6.0e14, 2.0e14, 5.0e12, 1.0e10] {
            let (p, eps, cs2) = eos.state_from_rho(rho);
            let p_ref = eos.pressure_from_rho(rho);
            let eps_ref = eos.energy_density_from_rho(rho);
            let cs2_ref = eos.cs2_from_rho(rho);
            assert!((p - p_ref).abs() / p_ref < 1.0e-13);
            assert!((eps - eps_ref).abs() / eps_ref < 1.0e-13);
            assert!((cs2 - cs2_ref).abs() < 1.0e-13);

            // Hinted geometric state matches CGS state_from_pressure_cgs to <= 1e-12
            let p_geom = p * P_CGS_TO_KM2;
            let (eps_g, cs2_g) = eos.geom_state_hinted(p_geom, &mut hint);
            let (_, eps_cgs_ref, cs2_cgs_ref) = eos.state_from_pressure_cgs(p);
            assert!((eps_g - eps_cgs_ref * P_CGS_TO_KM2).abs() / (eps_cgs_ref * P_CGS_TO_KM2) < 1.0e-12);
            assert!((cs2_g - cs2_cgs_ref).abs() < 1.0e-12);
        }

        // Death line constant parity
        let p_s = 0.5_f64;
        let dl_ref = 10.0_f64.powf(-16.55) * p_s.powi(3);
        assert!((pulsar_death_line_pdot(p_s) - dl_ref).abs() / dl_ref < 1.0e-12);

        // EMG kernel & scattering parity
        let kernel = EmgKernel::new(2.5, 4.2);
        for &t in &[-5.0, -1.0, 0.0, 2.0, 8.0, 20.0] {
            let v1 = kernel.eval(t);
            let v2 = emg_pulse_profile(t, 2.5, 4.2);
            assert!((v1 - v2).abs() <= 1.0e-14 * v2.max(1.0));
        }

        // Exporters parity & integrity
        let res = analyze_neutron_star(&NeutronStarRequest {
            eos_preset: EosPreset::Sly4,
            stiffness_scale: 1.05,
            ..Default::default()
        });
        let csv = format_neutron_star_csv(&res);
        assert!(csv.contains("rho_c_g_cm3,p_c_dyne_cm2,mass_msun"));
        let tex = format_neutron_star_apj_latex(&res);
        assert!(tex.contains("\\begin{deluxetable*}") && tex.contains("(Active)"));
    }

    #[test]
    fn test_batch60_neutron_star_golden_parity() {
        // 1. Love number k2, Lambda, and binary Lambda_tilde parity
        let (k2, lam) = compute_love_k2_and_lambda(0.175, 0.42);
        let lam_ref = (2.0 / 3.0) * k2 / 0.175_f64.powi(5);
        assert!((lam - lam_ref).abs() / lam_ref <= 1.0e-12);
        let lt = binary_lambda_tilde(1.46, 1.27, 320.0, 580.0);
        let lt_ref = (16.0 / 13.0)
            * ((1.46 + 12.0 * 1.27) * 1.46_f64.powi(4) * 320.0
                + (1.27 + 12.0 * 1.46) * 1.27_f64.powi(4) * 580.0)
            / (1.46_f64 + 1.27).powi(5);
        assert!((lt - lt_ref).abs() / lt_ref <= 1.0e-12);

        // 2. EmgKernel deep-wing underflow fast path parity
        let k_emg = EmgKernel::new(1.5, 6.0);
        assert_eq!(k_emg.eval(-200.0), 0.0);
        let k_gauss = EmgKernel::new(1.5, 0.0);
        assert_eq!(k_gauss.eval(-200.0), 0.0);
        assert!(k_emg.eval(150.0) > 0.0);

        // 3. Single-pass pulse profile normalization & interior profile monotonic cursor parity
        let (sweep, pulses, wf) = compute_radio_dispersion_bundle(85.0, 2.5);
        assert_eq!(sweep.len(), 49);
        assert_eq!(pulses.len(), 120);
        assert_eq!(wf.intensity.len(), wf.n_freq * wf.n_time);
        let peak_400 = pulses.iter().map(|p| p.flux_400mhz).fold(0.0_f64, f64::max);
        let peak_int = pulses.iter().map(|p| p.flux_intrinsic).fold(0.0_f64, f64::max);
        assert!((peak_400 - 1.0).abs() <= 1.0e-12);
        assert!((peak_int - 1.0).abs() <= 1.0e-12);

        let eos = PiecewisePolytropeEos::from_preset(EosPreset::Sly4, 1.0);
        let (sol, prof) = solve_tov_star_with_profile(&eos, 1.0e15, true);
        assert_eq!(prof.len(), 81);
        assert!((prof.last().unwrap().r_over_r_star - 1.0).abs() <= 1.0e-12);
        assert!(sol.mass_msun > 1.0 && sol.radius_km > 8.0);
    }

    #[test]
    fn test_wave107f_neutron_star_golden_parity() {
        let eos = PiecewisePolytropeEos::from_preset(EosPreset::Ap4, 1.0);
        let (sol, profile) = solve_tov_star_with_profile(&eos, 1.1e15, true);
        assert_eq!(profile.len(), 81);
        assert!((profile[0].r_km).abs() <= 1.0e-12);
        assert!((profile[80].r_km - sol.radius_km).abs() / sol.radius_km <= 1.0e-12);
        for w in profile.windows(2) {
            assert!(w[1].r_km >= w[0].r_km);
            assert!(w[1].r_over_r_star >= w[0].r_over_r_star);
        }

        // Geometric rho_c stepping & in-place stable branch retention parity
        let mr = compute_mr_sequence(&eos, 32);
        assert!(!mr.is_empty());
        for w in mr.windows(2) {
            assert!(w[1].rho_c_g_cm3 > w[0].rho_c_g_cm3);
        }
        let log_min = 3.0e14_f64.log10();
        let log_max = 4.0e15_f64.log10();
        for (i, pt) in mr.iter().take(mr.len() - 1).enumerate() {
            let rho_ref = 10.0_f64.powf(log_min + (i as f64 / 31.0) * (log_max - log_min));
            assert!(
                (pt.rho_c_g_cm3 - rho_ref).abs() / rho_ref <= 1.0e-12,
                "MR geometric rho_c mismatch at i={i}: {} vs {}",
                pt.rho_c_g_cm3,
                rho_ref
            );
        }

        // Single-pass normalized pulse profile parity vs direct EmgKernel evaluation
        let (sweep, profiles, _wf) = compute_radio_dispersion_bundle(120.0, 2.5);
        assert_eq!(sweep.len(), 49);
        assert_eq!(profiles.len(), 120);
        let tau_400 = scattering_tau_ms(120.0, 400.0);
        let k_400 = EmgKernel::new(2.5, tau_400);
        let ref_vals: Vec<f64> = profiles.iter().map(|p| k_400.eval(p.t_ms)).collect();
        let ref_max = ref_vals.iter().copied().fold(0.0_f64, f64::max).max(1.0e-30);
        for (pt, &rv) in profiles.iter().zip(ref_vals.iter()) {
            let norm_ref = rv / ref_max;
            assert!(
                (pt.flux_400mhz - norm_ref).abs() <= 1.0e-12 * norm_ref.max(1.0),
                "pulse profile parity mismatch at t={}: {} vs {}",
                pt.t_ms,
                pt.flux_400mhz,
                norm_ref
            );
        }
    }

    #[test]
    fn wave106e_neutron_star_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);

        // 1. Multiplicative rho grid in compute_eos_curve matches 10^log_rho to <= 1e-12
        let eos = PiecewisePolytropeEos::from_preset(EosPreset::Sly4, 1.0);
        let curve = compute_eos_curve(&eos, 80);
        assert_eq!(curve.len(), 80);
        for pt in &curve {
            let rho_ref = 10.0_f64.powf(pt.log10_rho);
            assert!(rel(pt.rho_g_cm3, rho_ref) <= 1.0e-12);
        }

        // 2. Stack-buffered scattered pulse profiles & shifted waterfall match direct EmgKernel::eval
        let (sweep, profiles, wf) = compute_radio_dispersion_bundle(85.0, 2.5);
        assert_eq!(sweep.len(), 49);
        assert_eq!(profiles.len(), 120);
        let peak_400 = profiles
            .iter()
            .map(|p| p.flux_400mhz)
            .fold(0.0_f64, f64::max);
        assert!((peak_400 - 1.0).abs() <= 1.0e-12);
        assert_eq!(wf.intensity.len(), wf.n_freq * wf.n_time);
        assert!(wf.intensity.iter().all(|v| v.is_finite() && *v >= 0.0 && *v <= 1.0 + 1.0e-12));
    }
}
