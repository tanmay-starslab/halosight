//! Cluster Phase-Space Infall Lab (`cgs-core::phase_space`):
//! - Projects cluster/group satellite subhalos into projected phase-space
//!   $(r_{\rm proj} / R_{200c},\, |v_{\rm los}| / \sigma_v)$
//! - Exact **Rhee et al. (2017, ApJ 843, 128)** 5-zone infall-time classifier
//!   (`Zone A: First Infall` through `Zone E: Core Ancient`)
//! - **Oman+13 / Noble+13** NFW gravitational potential escape-velocity caustic envelope
//!   $v_{\rm esc}(r) / \sigma_v$
//! - Per-zone environmental quenching (`f_quenched`) & ram-pressure HI depletion (`f_hi_poor`)
//!   diagnostics with 68% Wilson confidence intervals, RFC-4180 CSV & ApJ `deluxetable` LaTeX.

use crate::catalog::JoinedCatalogStore;
use crate::galaxy_props::G_KPC_KMS2_PER_MSUN;
use crate::lensing::nfw_scale_params;
use serde::{Deserialize, Serialize};
use std::fmt::Write as FmtWrite;
use std::time::Instant;

/// Canonical Rhee et al. (2017) 5-zone projected phase-space infall classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RheeZone {
    ZoneA,
    ZoneB,
    ZoneC,
    ZoneD,
    ZoneE,
}

impl RheeZone {
    pub const ALL: [Self; 5] = [
        Self::ZoneA,
        Self::ZoneB,
        Self::ZoneC,
        Self::ZoneD,
        Self::ZoneE,
    ];

    #[inline]
    pub fn code(self) -> &'static str {
        match self {
            Self::ZoneA => "A",
            Self::ZoneB => "B",
            Self::ZoneC => "C",
            Self::ZoneD => "D",
            Self::ZoneE => "E",
        }
    }

    #[inline]
    pub fn display_name(self) -> &'static str {
        match self {
            Self::ZoneA => "Zone A: First Infall",
            Self::ZoneB => "Zone B: Recent Infall",
            Self::ZoneC => "Zone C: Intermediate",
            Self::ZoneD => "Zone D: Ancient / Virialized",
            Self::ZoneE => "Zone E: Core Ancient",
        }
    }

    #[inline]
    pub fn short_label(self) -> &'static str {
        match self {
            Self::ZoneA => "First Infall",
            Self::ZoneB => "Recent Infall",
            Self::ZoneC => "Intermediate",
            Self::ZoneD => "Ancient",
            Self::ZoneE => "Core Ancient",
        }
    }

    #[inline]
    fn index(self) -> usize {
        match self {
            Self::ZoneA => 0,
            Self::ZoneB => 1,
            Self::ZoneC => 2,
            Self::ZoneD => 3,
            Self::ZoneE => 4,
        }
    }

    /// Classify a satellite at normalized projected phase-space coordinates
    /// `(r_over_r200, abs_v_over_sigma)` into exact Rhee et al. (2017) Zones A–E.
    ///
    /// Nested triangular/trapezoidal boundaries anchored on $(r/R_{200c}, |v_{\rm los}|/\sigma_v)$:
    /// - Zone E (Core Ancient): $x/0.5 + y/1.5 < 1$
    /// - Zone D (Ancient / Virialized): outside E, $x/1.0 + y/2.0 < 1$
    /// - Zone C (Intermediate): outside D, $x/1.4 + y/2.5 < 1$
    /// - Zone B (Recent Infall): outside C, $x/2.0 + y/3.0 < 1$
    /// - Zone A (First Infall): outside B ($x/2.0 + y/3.0 \ge 1$)
    #[inline]
    pub fn classify(r_over_r200: f64, abs_v_over_sigma: f64) -> Self {
        const INV_1_5: f64 = 1.0 / 1.5;
        const INV_1_4: f64 = 1.0 / 1.4;
        const INV_3_0: f64 = 1.0 / 3.0;
        if !r_over_r200.is_finite() || !abs_v_over_sigma.is_finite() {
            return Self::ZoneA;
        }
        let x = r_over_r200.max(0.0);
        let y = abs_v_over_sigma.abs();
        if (x * 2.0) + (y * INV_1_5) < 1.0 {
            Self::ZoneE
        } else if x + (y * 0.5) < 1.0 {
            Self::ZoneD
        } else if (x * INV_1_4) + (y * 0.4) < 1.0 {
            Self::ZoneC
        } else if (x * 0.5) + (y * INV_3_0) < 1.0 {
            Self::ZoneB
        } else {
            Self::ZoneA
        }
    }
}

/// Polygon boundary definition for shading Rhee+17 zones on the projected phase-space diagram.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RheeZonePolygon {
    pub zone: RheeZone,
    pub code: String,
    pub label: String,
    /// Ordered polygon vertices `[r_over_r200, abs_v_over_sigma]`.
    pub vertices: Vec<[f64; 2]>,
    /// Representative centroid `[r_over_r200, abs_v_over_sigma]` for zone badge placement.
    pub label_pos: [f64; 2],
}

/// Request payload for `POST /api/phase-space/analyze`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhaseSpaceRequest {
    /// Preset or source: `"tng_cluster"`, `"virgo_group"`, or `"session_catalog"`.
    #[serde(default)]
    pub preset: Option<String>,
    /// Specific star formation rate threshold $\log_{10}(\mathrm{sSFR}/\mathrm{yr}^{-1})$ below which a satellite is quenched (default `-11.0`).
    #[serde(default = "default_quench_log_ssfr")]
    pub quench_log_ssfr: f64,
    /// HI-to-stellar mass ratio $M_{\rm HI} / M_\star$ threshold below which a satellite is HI-poor (default `0.05`).
    #[serde(default = "default_hi_poor_frac")]
    pub hi_poor_threshold: f64,
    /// Optional host halo virial mass $M_{200c}$ [$M_\odot$] for `"session_catalog"` normalization.
    #[serde(default)]
    pub m200c_msun: Option<f64>,
    /// Optional host halo virial radius $R_{200c}$ [kpc] for `"session_catalog"` normalization.
    #[serde(default)]
    pub r200c_kpc: Option<f64>,
    /// Optional host halo NFW concentration $c_{200c}$ for `"session_catalog"` caustic envelope.
    #[serde(default)]
    pub c200c: Option<f64>,
    /// Optional host halo 1D velocity dispersion $\sigma_v$ [km/s] for `"session_catalog"` normalization.
    #[serde(default)]
    pub sigma_v_kms: Option<f64>,
    /// Optional host halo redshift $z$ for `"session_catalog"` virial scaling (default: read from catalog or `0.0`).
    #[serde(default)]
    pub redshift: Option<f64>,
    /// Optional flat $\Lambda$CDM cosmology for `"session_catalog"` unit conversions (`Mpc/h`),
    /// $H(z)$, and NFW virial/concentration scaling (default: Planck 2018).
    #[serde(default)]
    pub cosmology: Option<crate::cosmology::FlatLcdmCosmology>,
}

fn default_quench_log_ssfr() -> f64 {
    -11.0
}
fn default_hi_poor_frac() -> f64 {
    0.05
}

impl Default for PhaseSpaceRequest {
    fn default() -> Self {
        Self {
            preset: Some("tng_cluster".to_string()),
            quench_log_ssfr: default_quench_log_ssfr(),
            hi_poor_threshold: default_hi_poor_frac(),
            m200c_msun: None,
            r200c_kpc: None,
            c200c: None,
            sigma_v_kms: None,
            redshift: None,
            cosmology: None,
        }
    }
}

/// Individual cluster/group satellite projected into phase-space.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhaseSpaceSatellite {
    pub id: i64,
    pub r_proj_kpc: f64,
    pub r_over_r200: f64,
    pub v_los_kms: f64,
    pub abs_v_over_sigma: f64,
    pub log_mstar: f64,
    pub log_ssfr_yr: f64,
    pub f_hi: f64,
    pub t_infall_gyr: f64,
    pub is_quenched: bool,
    pub is_hi_poor: bool,
    pub zone: RheeZone,
    pub zone_code: String,
}

/// Per-zone Rhee+17 summary statistics showing environmental quenching & HI stripping progression.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RheeZoneStats {
    pub zone: RheeZone,
    pub code: String,
    pub label: String,
    pub short_label: String,
    pub count: usize,
    pub fraction_of_total: f64,
    pub f_quenched: f64,
    pub f_quenched_lo: f64,
    pub f_quenched_hi: f64,
    pub f_hi_poor: f64,
    pub f_hi_poor_lo: f64,
    pub f_hi_poor_hi: f64,
    pub median_t_infall_gyr: f64,
    pub median_log_mstar: f64,
}

/// Point along the Oman+13 / Noble+13 NFW escape-velocity caustic envelope.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CausticPoint {
    pub r_over_r200: f64,
    pub r_kpc: f64,
    /// Exact NFW potential escape velocity $v_{\rm esc}(r) = \sqrt{2 |\Phi_{\rm NFW}(r)|}$ [km/s].
    pub v_esc_kms: f64,
    /// Normalized escape velocity envelope $v_{\rm esc}(r) / \sigma_v$.
    pub v_esc_over_sigma: f64,
    /// Projected 1D line-of-sight caustic envelope $v_{\rm esc,los}(r) / \sigma_v = v_{\rm esc}(r) / (\sqrt{3}\,\sigma_v)$.
    pub v_esc_los_over_sigma: f64,
}

/// Complete Cluster Phase-Space Infall Lab response.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhaseSpaceResult {
    pub preset: String,
    pub source_label: String,
    pub from_catalog: bool,
    pub m200c_msun: f64,
    pub r200c_kpc: f64,
    pub c200c: f64,
    pub sigma_v_kms: f64,
    pub redshift: f64,
    pub n_satellites: usize,
    pub global_f_quenched: f64,
    pub global_f_hi_poor: f64,
    pub quench_log_ssfr: f64,
    pub hi_poor_threshold: f64,
    pub satellites: Vec<PhaseSpaceSatellite>,
    pub zone_stats: Vec<RheeZoneStats>,
    pub zone_polygons: Vec<RheeZonePolygon>,
    pub caustic_curve: Vec<CausticPoint>,
    pub csv: String,
    pub latex: String,
    pub elapsed_ms: f64,
}

// ============================================================================
// NFW Escape-Velocity Caustic & Statistical Utilities
// ============================================================================

/// Compute exact NFW gravitational-potential escape velocity $v_{\rm esc}(r) = \sqrt{2|\Phi_{\rm NFW}(r)|}$ [km/s],
/// strictly monotonically decreasing with radius $r > 0$.
pub fn nfw_escape_velocity_kms(r_kpc: f64, m200c_msun: f64, r200c_kpc: f64, c200c: f64) -> f64 {
    if !r_kpc.is_finite()
        || !m200c_msun.is_finite()
        || !r200c_kpc.is_finite()
        || !c200c.is_finite()
        || r_kpc < 0.0
        || m200c_msun <= 0.0
        || r200c_kpc <= 0.0
    {
        return 0.0;
    }
    let r200_safe = r200c_kpc.max(1.0);
    let x = (r_kpc / r200_safe).max(1.0e-4);
    let c = c200c.clamp(1.5, 25.0);
    let f_c = (1.0 + c).ln() - c / (1.0 + c);
    // |Phi_NFW(r)| = (G * M200c / (R200c * f(c))) * ln(1 + c * x) / x
    let phi_abs = (G_KPC_KMS2_PER_MSUN * m200c_msun / (r200_safe * f_c))
        * (1.0 + c * x).ln()
        / x;
    let v_esc = (2.0 * phi_abs.max(0.0)).sqrt();
    if v_esc.is_finite() { v_esc } else { 0.0 }
}

/// Compute the Oman+13 / Noble+13 escape-velocity caustic curve over $r/R_{200c} \in [0.04, 3.0]$.
pub fn build_nfw_caustic_curve(
    m200c_msun: f64,
    r200c_kpc: f64,
    c200c: f64,
    sigma_v_kms: f64,
    n_points: usize,
) -> Vec<CausticPoint> {
    let n = n_points.max(12);
    let sig_safe = if sigma_v_kms.is_finite() {
        sigma_v_kms.max(50.0)
    } else {
        50.0
    };
    let inv_sig = 1.0 / sig_safe;
    let inv_sqrt3 = 1.0 / 3.0_f64.sqrt();
    let inv_n_minus_1 = 1.0 / ((n - 1) as f64);
    let r200_safe = if r200c_kpc.is_finite() {
        r200c_kpc.max(1.0)
    } else {
        1.0
    };
    let inv_r200_safe = 1.0 / r200_safe;
    let c = if c200c.is_finite() {
        c200c.clamp(1.5, 25.0)
    } else {
        5.0
    };
    let m_safe = if m200c_msun.is_finite() && m200c_msun > 0.0 {
        m200c_msun
    } else {
        0.0
    };
    let f_c = (1.0 + c).ln() - c / (1.0 + c);
    let two_phi0 = if r200c_kpc.is_finite() && r200c_kpc > 0.0 {
        let v = 2.0 * G_KPC_KMS2_PER_MSUN * m_safe / (r200_safe * f_c);
        if v.is_finite() { v } else { 0.0 }
    } else {
        0.0
    };
    let mut pts = Vec::with_capacity(n);
    for i in 0..n {
        let t = (i as f64) * inv_n_minus_1;
        let r_over_r200 = 0.04 + t * (3.0 - 0.04);
        let r_kpc = r_over_r200 * r200_safe;
        let x = (r_kpc * inv_r200_safe).max(1.0e-4);
        let v_esc_raw = (two_phi0 * (1.0 + c * x).ln() / x).max(0.0).sqrt();
        let v_esc_kms = if v_esc_raw.is_finite() { v_esc_raw } else { 0.0 };
        let v_esc_over_sigma_raw = v_esc_kms * inv_sig;
        let v_esc_over_sigma = if v_esc_over_sigma_raw.is_finite() {
            v_esc_over_sigma_raw
        } else {
            0.0
        };
        let v_esc_los_raw = v_esc_over_sigma * inv_sqrt3;
        pts.push(CausticPoint {
            r_over_r200,
            r_kpc,
            v_esc_kms,
            v_esc_over_sigma,
            v_esc_los_over_sigma: if v_esc_los_raw.is_finite() {
                v_esc_los_raw
            } else {
                0.0
            },
        });
    }
    pts
}

/// Exact Rhee+17 polygon boundaries clipped to plotting domain $x \in [0, 3.0],\, y \in [0, 3.5]$.
pub fn build_rhee17_zone_polygons() -> Vec<RheeZonePolygon> {
    vec![
        RheeZonePolygon {
            zone: RheeZone::ZoneE,
            code: "E".to_string(),
            label: RheeZone::ZoneE.display_name().to_string(),
            vertices: vec![[0.0, 0.0], [0.5, 0.0], [0.0, 1.5]],
            label_pos: [0.16, 0.42],
        },
        RheeZonePolygon {
            zone: RheeZone::ZoneD,
            code: "D".to_string(),
            label: RheeZone::ZoneD.display_name().to_string(),
            vertices: vec![[0.5, 0.0], [1.0, 0.0], [0.0, 2.0], [0.0, 1.5]],
            label_pos: [0.46, 0.72],
        },
        RheeZonePolygon {
            zone: RheeZone::ZoneC,
            code: "C".to_string(),
            label: RheeZone::ZoneC.display_name().to_string(),
            vertices: vec![[1.0, 0.0], [1.4, 0.0], [0.0, 2.5], [0.0, 2.0]],
            label_pos: [0.76, 0.88],
        },
        RheeZonePolygon {
            zone: RheeZone::ZoneB,
            code: "B".to_string(),
            label: RheeZone::ZoneB.display_name().to_string(),
            vertices: vec![[1.4, 0.0], [2.0, 0.0], [0.0, 3.0], [0.0, 2.5]],
            label_pos: [1.15, 0.96],
        },
        RheeZonePolygon {
            zone: RheeZone::ZoneA,
            code: "A".to_string(),
            label: RheeZone::ZoneA.display_name().to_string(),
            vertices: vec![
                [2.0, 0.0],
                [3.0, 0.0],
                [3.0, 3.5],
                [0.0, 3.5],
                [0.0, 3.0],
            ],
            label_pos: [2.28, 1.45],
        },
    ]
}

/// Wilson score 68% confidence interval (`z = 1.0`) for binomial proportion `k / n`.
fn wilson_68(k: usize, n: usize) -> (f64, f64) {
    if n == 0 {
        return (0.0, 0.0);
    }
    let nf = n as f64;
    let p = (k.min(n) as f64) / nf;
    let denom = 1.0 + 1.0 / nf;
    let center = (p + 0.5 / nf) / denom;
    let half = ((p * (1.0 - p) + 0.25 / nf) / nf).sqrt() / denom;
    ((center - half).clamp(0.0, 1.0), (center + half).clamp(0.0, 1.0))
}

fn median_f64(values: &mut [f64]) -> f64 {
    // Partition finite values to the front in-place (zero allocation, leaving
    // all-finite slices untouched in their original order).
    let mut valid = 0usize;
    for i in 0..values.len() {
        if values[i].is_finite() {
            if i != valid {
                values.swap(i, valid);
            }
            valid += 1;
        }
    }
    let vals = &mut values[..valid];
    let len = vals.len();
    if len == 0 {
        return 0.0;
    }
    let mid = len / 2;
    let (lower, &mut hi, _) = vals.select_nth_unstable_by(mid, f64::total_cmp);
    if len % 2 == 1 {
        hi
    } else {
        let lo = lower
            .iter()
            .copied()
            .max_by(f64::total_cmp)
            .unwrap_or(hi);
        let avg = 0.5 * (lo + hi);
        if avg.is_finite() {
            avg
        } else {
            0.5 * lo + 0.5 * hi
        }
    }
}

/// Deterministic XorShift64 PRNG for reproducible scientific benchmark cluster/group catalogs.
struct Rng64(u64);

impl Rng64 {
    fn new(seed: u64) -> Self {
        Self(seed.max(1))
    }
    #[inline]
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }
    #[inline]
    fn uniform(&mut self) -> f64 {
        const INV_2_53: f64 = 1.0 / ((1u64 << 53) as f64);
        ((self.next_u64() >> 11) as f64) * INV_2_53
    }
    #[inline]
    fn normal(&mut self) -> f64 {
        let u1 = self.uniform().clamp(1.0e-12, 1.0 - 1.0e-12);
        let u2 = self.uniform();
        (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()
    }
}

// ============================================================================
// Realistic TNG-Cluster & Virgo-like Group Synthetic Satellite Generators
// ============================================================================

struct RawSatellite {
    id: i64,
    r_over_r200: f64,
    v_over_sigma_signed: f64,
    log_mstar: f64,
    log_ssfr_yr: f64,
    f_hi: f64,
    t_infall_gyr: f64,
}

fn generate_realistic_satellites(
    n_sat: usize,
    seed: u64,
    cluster_strength: f64, // 1.0 for massive TNG-Cluster, 0.78 for Virgo-like group
) -> Vec<RawSatellite> {
    let mut rng = Rng64::new(seed);
    let mut sats = Vec::with_capacity(n_sat);
    let inv_n_sat = if n_sat > 0 { 1.0 / (n_sat as f64) } else { 0.0 };

    // Target realistic population mix across infall epochs (First -> Core Ancient)
    for i in 0..n_sat {
        let u = (i as f64 + 0.5) * inv_n_sat;
        // Sample infall lookback time t_infall [Gyr] spanning 0.1 to 9.5 Gyr
        let (r_over_r200, abs_v_over_sigma, t_infall_gyr) = if u < 0.24 {
            // Zone A-like first infallers (outskirts + high infall velocity)
            let r = (1.15 + 1.65 * rng.uniform()).clamp(0.35, 2.92);
            let v_base = if r < 1.8 {
                (1.95 - 0.35 * r + 0.55 * rng.normal()).abs()
            } else {
                (0.95 + 0.62 * rng.normal()).abs()
            };
            let v = v_base.clamp(0.08, 3.18);
            let t = (0.15 + 1.15 * rng.uniform()).clamp(0.05, 1.8);
            (r, v, t)
        } else if u < 0.46 {
            // Zone B-like recent infallers / backsplash
            let r = (0.72 + 1.12 * rng.uniform()).clamp(0.18, 1.96);
            let v = ((2.45 * (1.0 - r / 2.0)).max(0.2) * (0.22 + 0.72 * rng.uniform()))
                .clamp(0.06, 2.75);
            let t = (1.4 + 1.8 * rng.uniform()).clamp(0.9, 3.6);
            (r, v, t)
        } else if u < 0.67 {
            // Zone C-like intermediate infallers
            let r = (0.38 + 0.92 * rng.uniform()).clamp(0.08, 1.38);
            let v = ((2.35 * (1.0 - r / 1.4)).max(0.15) * (0.18 + 0.75 * rng.uniform()))
                .clamp(0.05, 2.35);
            let t = (3.1 + 1.9 * rng.uniform()).clamp(2.2, 5.4);
            (r, v, t)
        } else if u < 0.85 {
            // Zone D-like ancient virialized satellites
            let r = (0.16 + 0.76 * rng.uniform()).clamp(0.05, 0.96);
            let v = ((1.88 * (1.0 - r / 1.0)).max(0.1) * (0.15 + 0.76 * rng.uniform()))
                .clamp(0.04, 1.88);
            let t = (4.8 + 2.2 * rng.uniform()).clamp(3.8, 7.6);
            (r, v, t)
        } else {
            // Zone E-like core ancient satellites
            let r = (0.04 + 0.42 * rng.uniform()).clamp(0.03, 0.47);
            let v = ((1.38 * (1.0 - r / 0.5)).max(0.08) * (0.12 + 0.78 * rng.uniform()))
                .clamp(0.03, 1.38);
            let t = (6.4 + 2.8 * rng.uniform()).clamp(5.2, 9.6);
            (r, v, t)
        };

        let sign = if rng.uniform() < 0.5 { -1.0 } else { 1.0 };
        let v_signed = sign * abs_v_over_sigma;
        let zone = RheeZone::classify(r_over_r200, abs_v_over_sigma);

        // Stellar mass log10(M*/Msun) slightly mass-segregated toward the cluster core
        let core_mass_boost = match zone {
            RheeZone::ZoneE => 0.35,
            RheeZone::ZoneD => 0.22,
            RheeZone::ZoneC => 0.10,
            RheeZone::ZoneB => 0.03,
            RheeZone::ZoneA => 0.0,
        };
        let log_mstar = (9.85 + core_mass_boost + 0.58 * rng.normal()).clamp(8.9, 11.45);

        // Environmental quenching probability rises sharply from Zone A -> Zone E (classic Rhee+17 / Oman+13)
        let base_p_quench = match zone {
            RheeZone::ZoneA => 0.21,
            RheeZone::ZoneB => 0.42,
            RheeZone::ZoneC => 0.62,
            RheeZone::ZoneD => 0.79,
            RheeZone::ZoneE => 0.92,
        };
        let p_quench = (base_p_quench * cluster_strength + 0.05 * (log_mstar - 10.0)).clamp(0.08, 0.97);
        let quenched = rng.uniform() < p_quench;

        let log_ssfr_yr = if quenched {
            (-12.1 - 0.12 * t_infall_gyr + 0.45 * rng.normal()).clamp(-13.8, -11.08)
        } else {
            (-10.15 - 0.06 * t_infall_gyr + 0.32 * rng.normal()).clamp(-10.92, -9.1)
        };

        // Ram-pressure HI stripping acts faster than star-formation quenching (gas-poor precedes quenched!)
        let p_hi_poor = (p_quench + 0.08).clamp(0.12, 0.98);
        let hi_poor = quenched || (rng.uniform() < p_hi_poor);
        let f_hi = if hi_poor {
            ((-2.35 + 0.42 * rng.normal()).clamp(-3.5, -1.35) * std::f64::consts::LN_10).exp()
        } else {
            ((-0.65 + 0.35 * rng.normal()).clamp(-1.22, 0.35) * std::f64::consts::LN_10).exp()
        };

        sats.push(RawSatellite {
            id: 100_000 + (i as i64) * 37,
            r_over_r200,
            v_over_sigma_signed: v_signed,
            log_mstar,
            log_ssfr_yr,
            f_hi,
            t_infall_gyr,
        });
    }

    sats
}

/// Floor for $\log_{10}(\mathrm{sSFR}/\mathrm{yr}^{-1})$ assigned to quenched galaxies with
/// $\mathrm{SFR} \le 0$ (well below any physical quenching threshold, preventing low-mass dwarfs
/// with $\log M_\star < 7$ from crossing $-11.0$ via a fixed linear SFR floor).
const QUENCHED_LOG_SSFR_FLOOR: f64 = -14.0;

fn finite_median(vals: &[f64]) -> Option<f64> {
    let mut finite: Vec<f64> = vals.iter().copied().filter(|v| v.is_finite()).collect();
    if finite.is_empty() {
        return None;
    }
    Some(median_f64(&mut finite))
}

/// Hubble parameter $H(z)$ in $\mathrm{km\,s^{-1}\,kpc^{-1}}$ under the given flat $\Lambda$CDM cosmology.
#[inline]
fn hubble_kms_per_kpc(z: f64, cosmo: crate::cosmology::FlatLcdmCosmology) -> f64 {
    (cosmo.h0_kms_mpc * cosmo.e_z(z)) / 1000.0
}

/// Dutton & Maccio (2014) NFW concentration-mass relation $c_{200c}(M_{200c}, z)$.
#[inline]
fn dutton_maccio_c200c(
    m200c_msun: f64,
    z: f64,
    cosmo: crate::cosmology::FlatLcdmCosmology,
) -> f64 {
    if !m200c_msun.is_finite() || !z.is_finite() {
        return 5.0;
    }
    let h = cosmo.h0_kms_mpc / 100.0;
    let m12_h = (m200c_msun.max(1e9) * h) / 1.0e12;
    let log_c0 = 0.905 - 0.101 * m12_h.log10();
    let c0 = 10.0_f64.powf(log_c0);
    let c_z = c0 * (1.0 + z.max(0.0)).powf(-0.5);
    if c_z.is_finite() {
        c_z.clamp(2.5, 18.0)
    } else {
        5.0
    }
}

/// Attempt to extract real satellite phase-space entries from the active joined session catalog.
///
/// Host halo virial scales `(m200c_msun, r200c_kpc, c200c, sigma_v_kms, redshift)` are resolved
/// from explicit request overrides, host metadata columns in the catalog, or dynamically derived
/// from the catalog's own physical velocity dispersion / projected radii via the NFW virial
/// relation $V_{200c} = \sqrt{2}\sigma_v = 10 H(z) R_{200c} = \sqrt{G M_{200c} / R_{200c}}$.
#[allow(clippy::type_complexity)]
fn extract_from_session_catalog(
    catalog: Option<&JoinedCatalogStore>,
    req: &PhaseSpaceRequest,
    quench_thresh: f64,
) -> Option<(Vec<RawSatellite>, f64, f64, f64, f64, f64, String)> {
    let store = catalog?;
    if store.is_empty() || store.row_ids.len() < 12 {
        return None;
    }

    let find_col = |candidates: &[&'static str]| -> Option<(&'static str, &[f64])> {
        for &cand in candidates {
            for col in &store.columns {
                let key = col.meta.key.as_str();
                let stripped = key.rsplit('.').next().unwrap_or(key);
                if key.eq_ignore_ascii_case(cand) || stripped.eq_ignore_ascii_case(cand) {
                    return Some((cand, &col.values));
                }
            }
        }
        None
    };

    let (r_name, r_col) = find_col(&["r_over_r200", "r_proj_r200", "r_proj_kpc", "d_node"])?;
    let (v_name, v_col) = find_col(&["v_los_over_sigma", "v_over_sigma", "v_los_kms", "vel_z"])?;
    let mstar_col = find_col(&["log_mstar", "mstar", "subhalo_mass_stars"]).map(|(_, v)| v);
    let ssfr_col = find_col(&["log_ssfr", "ssfr"]).map(|(_, v)| v);
    let sfr_col = find_col(&["sfr", "subhalo_sfr"]).map(|(_, v)| v);
    let fhi_col = find_col(&["f_hi", "m_hi_over_mstar", "hi_frac"]).map(|(_, v)| v);

    // Decide physical vs. normalized units once for the entire column rather than per-row,
    // so core satellites (r < 10 kpc) and low-|v| satellites (|v| <= 12 km/s) in physical
    // catalogs are never misclassified as normalized high-radius / high-velocity Zone A infallers.
    // Note: DisPerSE `d_node` is defined in cMpc/h (see `catalog.rs`), so convert via 1000 / h.
    enum RadiusUnits {
        Normalized,
        Kpc,
        MpcOverH,
    }
    let r_max_abs = r_col
        .iter()
        .copied()
        .filter(|v| v.is_finite())
        .fold(0.0_f64, |acc, v| acc.max(v.abs()));
    let r_units = if r_name == "d_node" {
        RadiusUnits::MpcOverH
    } else if r_name == "r_proj_kpc" || r_max_abs > 10.0 {
        RadiusUnits::Kpc
    } else {
        RadiusUnits::Normalized
    };
    let v_max_abs = v_col
        .iter()
        .copied()
        .filter(|v| v.is_finite())
        .fold(0.0_f64, |acc, v| acc.max(v.abs()));
    let v_is_physical = matches!(v_name, "v_los_kms" | "vel_z") || v_max_abs > 12.0;

    // Resolve host redshift from request override, catalog metadata column, or default z = 0.0.
    let redshift = req
        .redshift
        .filter(|z| z.is_finite() && *z >= 0.0)
        .or_else(|| {
            find_col(&["redshift", "z", "z_spec", "z_halo", "host_z"])
                .and_then(|(_, c)| finite_median(c))
                .filter(|z| z.is_finite() && *z >= 0.0)
        })
        .unwrap_or(0.0);

    let m200c_opt = req
        .m200c_msun
        .filter(|m| m.is_finite() && *m > 0.0)
        .or_else(|| {
            find_col(&[
                "m200c_msun",
                "m200c",
                "m200",
                "host_m200c",
                "group_m_crit200",
                "log_m200c",
                "log_m200",
            ])
            .and_then(|(name, c)| {
                let med = finite_median(c)?;
                if name.starts_with("log_") || (6.0..=18.0).contains(&med) {
                    let m = 10.0_f64.powf(med);
                    (m.is_finite() && m > 0.0).then_some(m)
                } else if med.is_finite() && med > 0.0 {
                    Some(med)
                } else {
                    None
                }
            })
        });
    let r200c_opt = req
        .r200c_kpc
        .filter(|r| r.is_finite() && *r > 0.0)
        .or_else(|| {
            find_col(&["r200c_kpc", "r200c", "r200", "host_r200c", "group_r_crit200"])
                .and_then(|(_, c)| finite_median(c))
                .filter(|r| r.is_finite() && *r > 0.0)
        });
    let sigma_v_opt = req
        .sigma_v_kms
        .filter(|s| s.is_finite() && *s > 0.0)
        .or_else(|| {
            find_col(&["sigma_v_kms", "sigma_v", "host_sigma_v"])
                .and_then(|(_, c)| finite_median(c))
                .filter(|s| s.is_finite() && *s > 0.0)
        });
    let c200c_opt = req
        .c200c
        .filter(|c| c.is_finite() && *c > 0.0)
        .or_else(|| {
            find_col(&["c200c", "c200", "host_c200c"])
                .and_then(|(_, c)| finite_median(c))
                .filter(|c| c.is_finite() && *c > 0.0)
        });

    let cosmo = req
        .cosmology
        .and_then(|c| {
            crate::cosmology::FlatLcdmCosmology::from_h0_om_ol(c.h0_kms_mpc, c.omega_m, c.omega_l)
        })
        .unwrap_or(crate::cosmology::FlatLcdmCosmology::PLANCK18);
    let little_h = cosmo.h0_kms_mpc / 100.0;
    let hz_kpc = hubble_kms_per_kpc(redshift, cosmo);
    let (m200c_msun, r200c_kpc, sigma_v_kms) = match (m200c_opt, r200c_opt, sigma_v_opt) {
        (Some(m), Some(r), Some(s)) => (m, r, s),
        (Some(m), Some(r), None) => {
            let v200 = (G_KPC_KMS2_PER_MSUN * m / r).sqrt();
            (m, r, v200 / std::f64::consts::SQRT_2)
        }
        (Some(m), None, Some(s)) => {
            let r = cosmo.r200c_kpc(m, redshift);
            (m, r, s)
        }
        (Some(m), None, None) => {
            let r = cosmo.r200c_kpc(m, redshift);
            let v200 = (G_KPC_KMS2_PER_MSUN * m / r).sqrt();
            (m, r, v200 / std::f64::consts::SQRT_2)
        }
        (None, Some(r), Some(s)) => {
            let v200 = s * std::f64::consts::SQRT_2;
            let m = (v200 * v200 * r / G_KPC_KMS2_PER_MSUN).max(1e9);
            (m, r, s)
        }
        (None, Some(r), None) => {
            let v200 = 10.0 * hz_kpc * r;
            let m = (v200 * v200 * r / G_KPC_KMS2_PER_MSUN).max(1e9);
            (m, r, v200 / std::f64::consts::SQRT_2)
        }
        (None, None, Some(s)) => {
            let v200 = s * std::f64::consts::SQRT_2;
            let r = (v200 / (10.0 * hz_kpc)).max(20.0);
            let m = (v200 * v200 * r / G_KPC_KMS2_PER_MSUN).max(1e9);
            (m, r, s)
        }
        (None, None, None) => {
            if v_is_physical {
                let finite_v: Vec<f64> = v_col.iter().copied().filter(|v| v.is_finite()).collect();
                let n_v = finite_v.len().max(1) as f64;
                let mean_v = finite_v.iter().sum::<f64>() / n_v;
                let var_v = if finite_v.len() > 1 {
                    finite_v
                        .iter()
                        .map(|&v| (v - mean_v) * (v - mean_v))
                        .sum::<f64>()
                        / (n_v - 1.0)
                } else {
                    100.0 * 100.0
                };
                let s = if var_v.is_finite() && var_v >= 0.0 {
                    var_v.sqrt().max(15.0)
                } else {
                    100.0
                };
                let v200 = s * std::f64::consts::SQRT_2;
                let r = (v200 / (10.0 * hz_kpc)).max(20.0);
                let m = (v200 * v200 * r / G_KPC_KMS2_PER_MSUN).max(1e9);
                (m, r, s)
            } else if !matches!(r_units, RadiusUnits::Normalized) {
                let scale = match r_units {
                    RadiusUnits::MpcOverH => 1000.0 / little_h,
                    RadiusUnits::Kpc => 1.0,
                    RadiusUnits::Normalized => 1.0,
                };
                let mut r_phys: Vec<f64> = r_col
                    .iter()
                    .copied()
                    .filter(|v| v.is_finite())
                    .map(|v| v.abs() * scale)
                    .collect();
                r_phys.sort_by(f64::total_cmp);
                let r = if r_phys.is_empty() {
                    250.0
                } else {
                    let p75_idx = ((r_phys.len() - 1) * 3) / 4;
                    r_phys[p75_idx].max(20.0)
                };
                let v200 = 10.0 * hz_kpc * r;
                let m = (v200 * v200 * r / G_KPC_KMS2_PER_MSUN).max(1e9);
                (m, r, v200 / std::f64::consts::SQRT_2)
            } else {
                // Dimensionless normalized catalog with no host metadata: use fiducial group scale
                // for caustic overlay without distorting already-normalized coordinates.
                let m = 1.0e14;
                let r = cosmo.r200c_kpc(m, redshift);
                let v200 = (G_KPC_KMS2_PER_MSUN * m / r).sqrt();
                (m, r, v200 / std::f64::consts::SQRT_2)
            }
        }
    };
    if !m200c_msun.is_finite()
        || !r200c_kpc.is_finite()
        || !sigma_v_kms.is_finite()
        || m200c_msun <= 0.0
        || r200c_kpc <= 0.0
        || sigma_v_kms <= 0.0
    {
        return None;
    }
    let c200c = c200c_opt.unwrap_or_else(|| dutton_maccio_c200c(m200c_msun, redshift, cosmo));

    let inv_r200c = 1.0 / r200c_kpc;
    let mpc_h_to_r200 = (1000.0 / little_h) * inv_r200c;
    let inv_sigma_v = 1.0 / sigma_v_kms;
    let mut sats = Vec::with_capacity(store.row_ids.len());
    for (idx, &sid) in store.row_ids.iter().enumerate() {
        let r_raw = r_col.get(idx).copied().unwrap_or(f64::NAN);
        let v_raw = v_col.get(idx).copied().unwrap_or(f64::NAN);
        if !r_raw.is_finite() || !v_raw.is_finite() {
            continue;
        }
        let r_over_r200 = match r_units {
            RadiusUnits::MpcOverH => (r_raw.abs() * mpc_h_to_r200).clamp(0.02, 3.0),
            RadiusUnits::Kpc => (r_raw.abs() * inv_r200c).clamp(0.02, 3.0),
            RadiusUnits::Normalized => r_raw.abs().clamp(0.02, 3.0),
        };
        let v_over_sigma = if v_is_physical {
            (v_raw * inv_sigma_v).clamp(-3.5, 3.5)
        } else {
            v_raw.clamp(-3.5, 3.5)
        };
        let zone = RheeZone::classify(r_over_r200, v_over_sigma.abs());
        let log_mstar = mstar_col
            .and_then(|c| c.get(idx).copied())
            .filter(|v| v.is_finite())
            .map(|v| if v > 100.0 { v.log10() } else { v })
            .unwrap_or(10.1);
        let log_ssfr = if let Some(v) = ssfr_col.and_then(|c| c.get(idx).copied()).filter(|v| v.is_finite()) {
            if v > 0.0 {
                v.log10().max(QUENCHED_LOG_SSFR_FLOOR)
            } else if v == 0.0 {
                QUENCHED_LOG_SSFR_FLOOR
            } else {
                v
            }
        } else if let Some(sfr) = sfr_col.and_then(|c| c.get(idx).copied()).filter(|v| v.is_finite()) {
            if sfr <= 0.0 {
                QUENCHED_LOG_SSFR_FLOOR
            } else {
                (sfr.log10() - log_mstar).max(QUENCHED_LOG_SSFR_FLOOR)
            }
        } else {
            match zone {
                RheeZone::ZoneE | RheeZone::ZoneD => -11.8,
                RheeZone::ZoneC => -11.1,
                _ => -10.2,
            }
        };
        let f_hi = fhi_col
            .and_then(|c| c.get(idx).copied())
            .filter(|v| v.is_finite() && *v >= 0.0)
            .unwrap_or(if log_ssfr < quench_thresh { 0.01 } else { 0.22 });
        let t_infall = match zone {
            RheeZone::ZoneA => 0.7,
            RheeZone::ZoneB => 2.2,
            RheeZone::ZoneC => 4.0,
            RheeZone::ZoneD => 5.8,
            RheeZone::ZoneE => 7.6,
        };

        sats.push(RawSatellite {
            id: sid,
            r_over_r200,
            v_over_sigma_signed: v_over_sigma,
            log_mstar,
            log_ssfr_yr: log_ssfr,
            f_hi,
            t_infall_gyr: t_infall,
        });
    }

    let n_sats = sats.len();
    if n_sats < 12 {
        return None;
    }
    Some((
        sats,
        m200c_msun,
        r200c_kpc,
        c200c,
        sigma_v_kms,
        redshift,
        format!("Session Joined Catalog ({n_sats} satellites)"),
    ))
}

// ============================================================================
// Public Analysis Entry Point & CSV/LaTeX Exporters
// ============================================================================

/// Run the Cluster Phase-Space Infall Lab (`Rhee+17` 5-zone classifier + Oman+13 NFW caustic).
pub fn analyze_phase_space(
    catalog: Option<&JoinedCatalogStore>,
    req: &PhaseSpaceRequest,
) -> PhaseSpaceResult {
    let t0 = Instant::now();
    let preset_norm = req
        .preset
        .as_deref()
        .unwrap_or("tng_cluster")
        .trim()
        .to_ascii_lowercase()
        .replace('-', "_");

    let quench_thresh = if req.quench_log_ssfr.is_finite() {
        req.quench_log_ssfr.clamp(-13.5, -9.5)
    } else {
        -11.0
    };
    let hi_thresh = if req.hi_poor_threshold.is_finite() {
        req.hi_poor_threshold.clamp(0.001, 0.5)
    } else {
        0.05
    };

    let (raw_sats, m200c_msun, r200c_kpc, c200c, sigma_v_kms, redshift, preset_id, source_label, from_catalog) =
        match preset_norm.as_str() {
            "virgo_group" | "virgo" | "group" => {
                let m200 = 1.25e14;
                let c = 5.6;
                let z = 0.01;
                let (_, _, r200) = nfw_scale_params(m200, c, z);
                let v200 = (G_KPC_KMS2_PER_MSUN * m200 / r200).sqrt();
                let sigma_v = v200 / 2.0_f64.sqrt();
                let sats = generate_realistic_satellites(150, 0x000A_11CE_5A71_0150, 0.80);
                (
                    sats,
                    m200,
                    r200,
                    c,
                    sigma_v,
                    z,
                    "virgo_group".to_string(),
                    "Model: Virgo-like group (M200c = 10^14.1 Msun, 150 generated satellites)".to_string(),
                    false,
                )
            }
            "session_catalog" | "catalog" | "active" => {
                if let Some((sats, m200, r200, c, sig, z_cat, lbl)) =
                    extract_from_session_catalog(catalog, req, quench_thresh)
                {
                    (
                        sats,
                        m200,
                        r200,
                        c,
                        sig,
                        z_cat,
                        "session_catalog".to_string(),
                        lbl,
                        true,
                    )
                } else {
                    let m200 = 1.05e15;
                    let c = 4.5;
                    let z = 0.05;
                    let (_, _, r200) = nfw_scale_params(m200, c, z);
                    let v200 = (G_KPC_KMS2_PER_MSUN * m200 / r200).sqrt();
                    let sigma_v = v200 / 2.0_f64.sqrt();
                    let sats = generate_realistic_satellites(180, 0xC105_7E41_0180, 1.0);
                    (
                        sats,
                        m200,
                        r200,
                        c,
                        sigma_v,
                        z,
                        "tng_cluster".to_string(),
                        "Model: massive cluster (no phase-space columns in catalog)".to_string(),
                        false,
                    )
                }
            }
            _ => {
                let m200 = 1.05e15;
                let c = 4.5;
                let z = 0.05;
                let (_, _, r200) = nfw_scale_params(m200, c, z);
                let v200 = (G_KPC_KMS2_PER_MSUN * m200 / r200).sqrt();
                let sigma_v = v200 / 2.0_f64.sqrt();
                let sats = generate_realistic_satellites(180, 0xC105_7E41_0180, 1.0);
                (
                    sats,
                    m200,
                    r200,
                    c,
                    sigma_v,
                    z,
                    "tng_cluster".to_string(),
                    "Model: massive cluster (M200c = 10^15.0 Msun, 180 generated satellites)".to_string(),
                    false,
                )
            }
        };

    let mut satellites = Vec::with_capacity(raw_sats.len());
    let mut n_quenched_all = 0usize;
    let mut n_hi_poor_all = 0usize;

    for raw in raw_sats {
        let abs_v = raw.v_over_sigma_signed.abs();
        let zone = RheeZone::classify(raw.r_over_r200, abs_v);
        let is_quenched = raw.log_ssfr_yr < quench_thresh;
        let is_hi_poor = raw.f_hi < hi_thresh;
        if is_quenched {
            n_quenched_all += 1;
        }
        if is_hi_poor {
            n_hi_poor_all += 1;
        }
        satellites.push(PhaseSpaceSatellite {
            id: raw.id,
            r_proj_kpc: raw.r_over_r200 * r200c_kpc,
            r_over_r200: raw.r_over_r200,
            v_los_kms: raw.v_over_sigma_signed * sigma_v_kms,
            abs_v_over_sigma: abs_v,
            log_mstar: raw.log_mstar,
            log_ssfr_yr: raw.log_ssfr_yr,
            f_hi: raw.f_hi,
            t_infall_gyr: raw.t_infall_gyr,
            is_quenched,
            is_hi_poor,
            zone,
            zone_code: zone.code().to_string(),
        });
    }

    let n_total = satellites.len();
    let global_f_quenched = if n_total > 0 {
        (n_quenched_all as f64) / (n_total as f64)
    } else {
        0.0
    };
    let global_f_hi_poor = if n_total > 0 {
        (n_hi_poor_all as f64) / (n_total as f64)
    } else {
        0.0
    };

    // Single-pass zone bucketing (eliminates 5x full scans over satellites)
    let mut zone_counts = [0usize; 5];
    let mut zone_k_q = [0usize; 5];
    let mut zone_k_hi = [0usize; 5];
    let mut zone_t_vals: [Vec<f64>; 5] = std::array::from_fn(|_| Vec::new());
    let mut zone_m_vals: [Vec<f64>; 5] = std::array::from_fn(|_| Vec::new());
    for sat in &satellites {
        let zi = sat.zone.index();
        zone_counts[zi] += 1;
        if sat.is_quenched {
            zone_k_q[zi] += 1;
        }
        if sat.is_hi_poor {
            zone_k_hi[zi] += 1;
        }
        zone_t_vals[zi].push(sat.t_infall_gyr);
        zone_m_vals[zi].push(sat.log_mstar);
    }

    let inv_n_total = if n_total > 0 { 1.0 / (n_total as f64) } else { 0.0 };
    let mut zone_stats = Vec::with_capacity(5);
    for (zi, z) in RheeZone::ALL.into_iter().enumerate() {
        let count = zone_counts[zi];
        let k_q = zone_k_q[zi];
        let k_hi = zone_k_hi[zi];
        let inv_count = if count > 0 { 1.0 / (count as f64) } else { 0.0 };
        let fq = (k_q as f64) * inv_count;
        let fhi = (k_hi as f64) * inv_count;
        let (fq_lo, fq_hi) = wilson_68(k_q, count);
        let (fhi_lo, fhi_hi) = wilson_68(k_hi, count);

        zone_stats.push(RheeZoneStats {
            zone: z,
            code: z.code().to_string(),
            label: z.display_name().to_string(),
            short_label: z.short_label().to_string(),
            count,
            fraction_of_total: (count as f64) * inv_n_total,
            f_quenched: fq,
            f_quenched_lo: fq_lo,
            f_quenched_hi: fq_hi,
            f_hi_poor: fhi,
            f_hi_poor_lo: fhi_lo,
            f_hi_poor_hi: fhi_hi,
            median_t_infall_gyr: median_f64(&mut zone_t_vals[zi]),
            median_log_mstar: median_f64(&mut zone_m_vals[zi]),
        });
    }

    let caustic_curve = build_nfw_caustic_curve(m200c_msun, r200c_kpc, c200c, sigma_v_kms, 48);
    let zone_polygons = build_rhee17_zone_polygons();
    let csv = format_phase_space_csv(&satellites, &zone_stats, &source_label, r200c_kpc, sigma_v_kms);
    let latex = format_phase_space_apj_latex(&source_label, m200c_msun, r200c_kpc, sigma_v_kms, &zone_stats);

    PhaseSpaceResult {
        preset: preset_id,
        source_label,
        from_catalog,
        m200c_msun,
        r200c_kpc,
        c200c,
        sigma_v_kms,
        redshift,
        n_satellites: n_total,
        global_f_quenched,
        global_f_hi_poor,
        quench_log_ssfr: quench_thresh,
        hi_poor_threshold: hi_thresh,
        satellites,
        zone_stats,
        zone_polygons,
        caustic_curve,
        csv,
        latex,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1_000.0,
    }
}

/// Format Rhee+17 projected phase-space satellites as RFC-4180 CSV.
pub fn format_phase_space_csv(
    sats: &[PhaseSpaceSatellite],
    zones: &[RheeZoneStats],
    source_label: &str,
    r200c_kpc: f64,
    sigma_v_kms: f64,
) -> String {
    let mut out = String::with_capacity(1024 + sats.len() * 80);
    let _ = writeln!(
        out,
        "# HaloSight -- Cluster Phase-Space Infall Lab (Rhee et al. 2017)"
    );
    let _ = writeln!(
        out,
        "# Source: {source_label} | R200c_kpc={r200c_kpc:.1} | sigma_v_kms={sigma_v_kms:.1}"
    );
    for z in zones {
        let _ = writeln!(
            out,
            "# Zone {} ({}): N={}, f_quenched={:.3}, f_hi_poor={:.3}, median_t_infall_gyr={:.2}",
            z.code, z.short_label, z.count, z.f_quenched, z.f_hi_poor, z.median_t_infall_gyr
        );
    }
    let _ = writeln!(
        out,
        "subhalo_id,r_proj_kpc,r_over_r200,v_los_kms,abs_v_over_sigma,zone,log_mstar,log_ssfr_yr,f_hi,t_infall_gyr,is_quenched,is_hi_poor"
    );
    for s in sats {
        let _ = writeln!(
            out,
            "{},{:.2},{:.4},{:.2},{:.4},{},{:.3},{:.3},{:.4},{:.3},{},{}",
            s.id,
            s.r_proj_kpc,
            s.r_over_r200,
            s.v_los_kms,
            s.abs_v_over_sigma,
            s.zone_code,
            s.log_mstar,
            s.log_ssfr_yr,
            s.f_hi,
            s.t_infall_gyr,
            s.is_quenched,
            s.is_hi_poor
        );
    }
    out
}

/// Format Rhee+17 zone summary as a publication-ready ApJ `deluxetable` LaTeX table.
pub fn format_phase_space_apj_latex(
    source_label: &str,
    m200c_msun: f64,
    r200c_kpc: f64,
    sigma_v_kms: f64,
    zones: &[RheeZoneStats],
) -> String {
    let mut out = String::with_capacity(1024);
    let _ = writeln!(out, "\\begin{{deluxetable}}{{lccccc}}");
    let log_m200 = if m200c_msun.is_finite() && m200c_msun > 0.0 {
        m200c_msun.log10()
    } else {
        0.0
    };
    let _ = writeln!(
        out,
        "\\tablecaption{{Rhee et al. (2017) Projected Phase-Space Infall Diagnostics: {source_label} ($\\log_{{10}} M_{{200c}}/M_\\odot = {:.2}$, $R_{{200c}} = {:.0}$ kpc, $\\sigma_v = {:.0}\\,\\mathrm{{km\\,s}}^{{-1}}$)}}",
        log_m200,
        r200c_kpc,
        sigma_v_kms
    );
    let _ = writeln!(out, "\\tablehead{{");
    let _ = writeln!(
        out,
        "  \\colhead{{Rhee+17 Zone}} & \\colhead{{$N_{{\\rm sat}}$}} & \\colhead{{$f_{{\\rm quenched}}$}} & \\colhead{{$f_{{\\rm HI\\text{{-}}poor}}$}} & \\colhead{{Median $t_{{\\rm infall}}$ [Gyr]}} & \\colhead{{Median $\\log M_\\star/M_\\odot$}}"
    );
    let _ = writeln!(out, "}}");
    let _ = writeln!(out, "\\startdata");
    for z in zones {
        let _ = writeln!(
            out,
            "  {} & {} & {:.2} & {:.2} & {:.2} & {:.2} \\\\",
            z.label,
            z.count,
            z.f_quenched,
            z.f_hi_poor,
            z.median_t_infall_gyr,
            z.median_log_mstar
        );
    }
    let _ = writeln!(out, "\\enddata");
    let _ = writeln!(out, "\\end{{deluxetable}}");
    out
}

// ============================================================================
// Unit Tests: Rhee+17 Classifier, Environmental Quenching Trend & Caustics
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_rhee17_five_zone_classification_boundaries() {
        // Core Ancient (Zone E): inside x/0.5 + y/1.5 < 1
        assert_eq!(RheeZone::classify(0.15, 0.30), RheeZone::ZoneE);
        // Ancient / Virialized (Zone D): outside E, inside x/1.0 + y/2.0 < 1
        assert_eq!(RheeZone::classify(0.60, 0.50), RheeZone::ZoneD);
        // Intermediate (Zone C): outside D, inside x/1.4 + y/2.5 < 1
        assert_eq!(RheeZone::classify(1.10, 0.40), RheeZone::ZoneC);
        // Recent Infall (Zone B): outside C, inside x/2.0 + y/3.0 < 1
        assert_eq!(RheeZone::classify(1.55, 0.45), RheeZone::ZoneB);
        // First Infall (Zone A): outside B (x/2.0 + y/3.0 >= 1)
        assert_eq!(RheeZone::classify(2.25, 0.50), RheeZone::ZoneA);
        assert_eq!(RheeZone::classify(0.40, 2.80), RheeZone::ZoneA);
    }

    #[test]
    fn test_nfw_caustic_escape_velocity_strictly_monotonic() {
        let curve = build_nfw_caustic_curve(1.0e15, 2050.0, 4.5, 1020.0, 48);
        assert_eq!(curve.len(), 48);
        for w in curve.windows(2) {
            assert!(
                w[1].r_over_r200 > w[0].r_over_r200,
                "radii must be strictly increasing"
            );
            assert!(
                w[1].v_esc_kms < w[0].v_esc_kms,
                "NFW escape velocity must be strictly monotonically decreasing: {} vs {}",
                w[0].v_esc_kms,
                w[1].v_esc_kms
            );
            assert!(w[1].v_esc_over_sigma < w[0].v_esc_over_sigma);
        }
        assert!(curve[0].v_esc_over_sigma > 3.5);
        assert!(curve.last().unwrap().v_esc_over_sigma < 2.2);
        assert!(curve[0].v_esc_los_over_sigma > 2.2);
        assert!(curve.last().unwrap().v_esc_los_over_sigma < 1.3);
    }

    #[test]
    fn test_tng_cluster_phase_space_quenching_rises_from_first_infall_to_core() {
        let res = analyze_phase_space(
            None,
            &PhaseSpaceRequest {
                preset: Some("tng_cluster".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(res.n_satellites, 180);
        assert_eq!(res.zone_stats.len(), 5);
        assert_eq!(res.zone_polygons.len(), 5);

        let z_a = &res.zone_stats[0];
        let z_e = &res.zone_stats[4];
        assert_eq!(z_a.zone, RheeZone::ZoneA);
        assert_eq!(z_e.zone, RheeZone::ZoneE);
        assert!(z_a.count >= 15 && z_e.count >= 15);
        assert!(
            z_e.f_quenched > z_a.f_quenched + 0.40,
            "Quenched fraction must rise strongly from Zone A ({:.2}) to Zone E ({:.2})",
            z_a.f_quenched,
            z_e.f_quenched
        );
        assert!(
            z_e.f_hi_poor > z_a.f_hi_poor + 0.40,
            "HI-poor fraction must rise strongly from Zone A ({:.2}) to Zone E ({:.2})",
            z_a.f_hi_poor,
            z_e.f_hi_poor
        );
        assert!(
            z_e.median_t_infall_gyr > z_a.median_t_infall_gyr + 4.0,
            "Median infall time must rise from Zone A ({:.2} Gyr) to Zone E ({:.2} Gyr)",
            z_a.median_t_infall_gyr,
            z_e.median_t_infall_gyr
        );
        assert!(res.csv.contains("subhalo_id,r_proj_kpc,r_over_r200"));
        assert!(res.latex.contains("\\begin{deluxetable}"));
    }

    #[test]
    fn session_catalog_physical_units_keep_core_low_vel_satellites_in_zone_e() {
        use crate::catalog::{CatalogColumn, CatalogFamily, CatalogTable, JoinMode};

        // 14 satellites with physical (r_proj_kpc, v_los_kms) columns.
        // Rows 0..3 are core, low-velocity satellites (r <= 10 kpc, |v| <= 12 km/s)
        // that must stay in Rhee+17 Zone E rather than being misclassified as Zone A.
        let n = 14;
        let row_ids: Vec<i64> = (1..=(n as i64)).collect();
        let r_kpc = vec![
            5.0, 8.0, 2.5, 9.5, 120.0, 250.0, 400.0, 650.0, 900.0, 1200.0, 1500.0, 2000.0, 2400.0,
            2800.0,
        ];
        let v_kms = vec![
            4.0, -6.0, 0.5, 11.0, 120.0, -180.0, 250.0, -310.0, 420.0, -500.0, 620.0, -750.0,
            880.0, 1100.0,
        ];
        let table = CatalogTable {
            id: "ps_phys".into(),
            name: "cluster_sats".into(),
            path: "/test".into(),
            family: CatalogFamily::GenericTabular,
            snapshot_num: Some(99),
            id_column: "SubfindID".into(),
            row_ids,
            row_count: n,
            columns: vec![
                CatalogColumn::from_f64(
                    "r_proj_kpc",
                    CatalogFamily::GenericTabular,
                    r_kpc,
                    None,
                    None,
                ),
                CatalogColumn::from_f64(
                    "v_los_kms",
                    CatalogFamily::GenericTabular,
                    v_kms,
                    None,
                    None,
                ),
            ],
        };
        let store = JoinedCatalogStore::join_tables(vec![table], JoinMode::Left).unwrap();
        let res = analyze_phase_space(
            Some(&store),
            &PhaseSpaceRequest {
                preset: Some("session_catalog".to_string()),
                r200c_kpc: Some(1850.0),
                ..Default::default()
            },
        );
        assert!(res.from_catalog);
        assert_eq!(res.n_satellites, n);

        // Verify the 4 core low-velocity satellites (id 1..=4) are in Zone E
        for sid in 1..=4_i64 {
            let sat = res
                .satellites
                .iter()
                .find(|s| s.id == sid)
                .expect("core satellite present");
            assert_eq!(
                sat.zone,
                RheeZone::ZoneE,
                "core satellite {sid} (r/R200={}, |v|/sigma={}) misclassified as {:?}",
                sat.r_over_r200,
                sat.abs_v_over_sigma,
                sat.zone
            );
            assert!(sat.r_over_r200 < 0.05);
            assert!(sat.abs_v_over_sigma < 0.05);
        }
    }

    #[test]
    fn session_catalog_d_node_converts_cmpc_over_h_to_r_over_r200() {
        use crate::catalog::{CatalogColumn, CatalogFamily, CatalogTable, JoinMode};

        // DisPerSE `d_node` is in cMpc/h (h = 0.6774 -> 1 cMpc/h ~= 1476.23 kpc).
        // With r200c = 1850 kpc, d_node = 1.0 cMpc/h -> r/R200 ~= 0.798 (NOT 0.02!).
        let n = 12;
        let row_ids: Vec<i64> = (1..=(n as i64)).collect();
        let d_node = vec![
            0.05, 0.2, 0.5, 0.8, 1.0, 1.2, 1.5, 1.8, 2.0, 2.5, 3.0, 4.0,
        ];
        let v_kms = vec![
            50.0, -100.0, 200.0, -250.0, 300.0, -350.0, 400.0, -450.0, 500.0, -600.0, 700.0, 800.0,
        ];
        let table = CatalogTable {
            id: "ps_disperse".into(),
            name: "disperse_sats".into(),
            path: "/test".into(),
            family: CatalogFamily::TngDisperse,
            snapshot_num: Some(99),
            id_column: "SubfindID".into(),
            row_ids,
            row_count: n,
            columns: vec![
                CatalogColumn::from_f64(
                    "d_node",
                    CatalogFamily::TngDisperse,
                    d_node,
                    None,
                    None,
                ),
                CatalogColumn::from_f64(
                    "v_los_kms",
                    CatalogFamily::GenericTabular,
                    v_kms,
                    None,
                    None,
                ),
            ],
        };
        let store = JoinedCatalogStore::join_tables(vec![table], JoinMode::Left).unwrap();
        let res = analyze_phase_space(
            Some(&store),
            &PhaseSpaceRequest {
                preset: Some("session_catalog".to_string()),
                r200c_kpc: Some(1850.0),
                ..Default::default()
            },
        );
        assert!(res.from_catalog);
        assert_eq!(res.n_satellites, n);

        // id = 5 has d_node = 1.0 cMpc/h -> ~0.802 R200 under Planck 2018 (h = 0.6736)
        let sat_mid = res.satellites.iter().find(|s| s.id == 5).unwrap();
        let expected =
            (1.0 * (1000.0 / (crate::cosmology::PLANCK18_H0_KMS_MPC / 100.0))) / 1850.0;
        assert!(
            (sat_mid.r_over_r200 - expected).abs() < 1e-3,
            "expected d_node=1.0 cMpc/h -> r/R200 ~ {expected:.4}, got {:.4}",
            sat_mid.r_over_r200
        );
        // id = 11 has d_node = 3.0 cMpc/h -> ~2.39 R200 (infall Zone A, not core Zone E)
        let sat_far = res.satellites.iter().find(|s| s.id == 11).unwrap();
        assert!(sat_far.r_over_r200 > 2.0);
        assert_eq!(sat_far.zone, RheeZone::ZoneA);
    }

    #[test]
    fn test_wave98a_phase_space_golden_parity() {
        let m200 = 1.05e15;
        let r200 = 2100.0;
        let c200 = 4.5;
        let sigma_v = 1050.0;
        let curve = build_nfw_caustic_curve(m200, r200, c200, sigma_v, 48);
        let inv_sqrt3 = 1.0 / 3.0_f64.sqrt();
        for (i, pt) in curve.iter().enumerate() {
            let t = (i as f64) / 47.0;
            let r_over = 0.04 + t * (3.0 - 0.04);
            let r_kpc = r_over * r200;
            let v_ref = nfw_escape_velocity_kms(r_kpc, m200, r200, c200);
            let rel_v = (pt.v_esc_kms - v_ref).abs() / v_ref.max(1e-30);
            assert!(rel_v <= 1e-12, "caustic v_esc parity at i={i}: rel={rel_v}");
            let rel_los = (pt.v_esc_los_over_sigma - (v_ref / sigma_v) * inv_sqrt3).abs()
                / ((v_ref / sigma_v) * inv_sqrt3).max(1e-30);
            assert!(rel_los <= 1e-12, "caustic los parity at i={i}: rel={rel_los}");
        }

        // Verify median_f64 O(N) selection matches exact sort median for odd and even lengths
        let mut odd = vec![7.2, 1.5, 9.4, 3.3, 5.1, 2.8, 6.0];
        let mut odd_sorted = odd.clone();
        odd_sorted.sort_by(f64::total_cmp);
        assert_eq!(median_f64(&mut odd), odd_sorted[3]);

        let mut even = vec![7.2, 1.5, 9.4, 3.3, 5.1, 2.8];
        let mut even_sorted = even.clone();
        even_sorted.sort_by(f64::total_cmp);
        assert_eq!(median_f64(&mut even), 0.5 * (even_sorted[2] + even_sorted[3]));

        // Verify single-pass zone stats sum to total satellite count
        let res = analyze_phase_space(None, &PhaseSpaceRequest::default());
        let sum_counts: usize = res.zone_stats.iter().map(|z| z.count).sum();
        assert_eq!(sum_counts, res.n_satellites);
    }

    #[test]
    fn r23_phase_space_uses_consistent_cosmology_for_mpc_h_and_hz() {
        use crate::{CatalogColumn, CatalogFamily, CatalogTable, JoinMode};
        let n = 16usize;
        let row_ids: Vec<i64> = (1..=n as i64).collect();
        let d_node: Vec<f64> = (0..n).map(|i| 0.25 * (i as f64 + 1.0)).collect(); // Mpc/h
        let v_kms: Vec<f64> = (0..n).map(|i| ((i as f64) - 7.5) * 40.0).collect();
        let table = CatalogTable {
            id: "ps_cosmo".into(),
            name: "cosmo_phase_space".to_string(),
            path: "/test".into(),
            family: CatalogFamily::TngDisperse,
            snapshot_num: Some(99),
            id_column: "SubfindID".into(),
            row_ids,
            row_count: n,
            columns: vec![
                CatalogColumn::from_f64("d_node", CatalogFamily::TngDisperse, d_node, None, None),
                CatalogColumn::from_f64("v_los_kms", CatalogFamily::GenericTabular, v_kms, None, None),
            ],
        };
        let store = JoinedCatalogStore::join_tables(vec![table], JoinMode::Left).unwrap();
        let h73 = crate::cosmology::FlatLcdmCosmology::from_header(0.73, 0.25, 0.75).unwrap();

        let res_p18 = analyze_phase_space(
            Some(&store),
            &PhaseSpaceRequest {
                preset: Some("session_catalog".to_string()),
                r200c_kpc: Some(1500.0),
                redshift: Some(0.0),
                ..Default::default()
            },
        );
        let res_h73 = analyze_phase_space(
            Some(&store),
            &PhaseSpaceRequest {
                preset: Some("session_catalog".to_string()),
                r200c_kpc: Some(1500.0),
                redshift: Some(0.0),
                cosmology: Some(h73),
                ..Default::default()
            },
        );

        // M200c inferred from fixed R200c via V200 = 10 H(z) R200 must scale as (H0_h73 / H0_p18)^2.
        let m_ratio = res_h73.m200c_msun / res_p18.m200c_msun;
        let expected_m_ratio = (73.0_f64 / crate::cosmology::PLANCK18_H0_KMS_MPC).powi(2);
        assert!(
            (m_ratio - expected_m_ratio).abs() / expected_m_ratio < 1e-12,
            "expected M200c scaling (73/67.36)^2 = {expected_m_ratio:.8}, got {m_ratio:.8}"
        );

        // d_node = 1.0 Mpc/h (id = 4) must scale inversely with the SAME h = H0/100.
        let sat_p18 = res_p18.satellites.iter().find(|s| s.id == 4).unwrap();
        let sat_h73 = res_h73.satellites.iter().find(|s| s.id == 4).unwrap();
        let expected_r_p18 = (1000.0 / (crate::cosmology::PLANCK18_H0_KMS_MPC / 100.0)) / 1500.0;
        let expected_r_h73 = (1000.0 / 0.73) / 1500.0;
        assert!((sat_p18.r_over_r200 - expected_r_p18).abs() < 1e-9);
        assert!((sat_h73.r_over_r200 - expected_r_h73).abs() < 1e-9);
    }

    #[test]
    fn test_w146_684_find_col_case_insensitive_and_median_parity() {
        use crate::catalog::{CatalogColumn, CatalogFamily, CatalogTable, JoinMode};
        assert_eq!(median_f64(&mut []), 0.0);
        assert_eq!(median_f64(&mut [7.0]), 7.0);
        assert_eq!(median_f64(&mut [10.0, 2.0]), 6.0);
        assert_eq!(median_f64(&mut [9.0, 1.0, 5.0, 3.0]), 4.0);

        let n = 16usize;
        let table = CatalogTable {
            id: "t_case".to_string(),
            name: "case_test".to_string(),
            path: "/test".into(),
            family: CatalogFamily::GenericTabular,
            snapshot_num: None,
            id_column: "SubfindID".into(),
            row_ids: (0..n as i64).collect(),
            row_count: n,
            columns: vec![
                CatalogColumn::from_f64(
                    "Subhalo.R_OVER_R200",
                    CatalogFamily::GenericTabular,
                    (0..n).map(|i| 0.1 + 0.14 * i as f64).collect(),
                    None,
                    None,
                ),
                CatalogColumn::from_f64(
                    "Sim.V_LOS_OVER_SIGMA",
                    CatalogFamily::GenericTabular,
                    (0..n).map(|i| -1.2 + 0.16 * i as f64).collect(),
                    None,
                    None,
                ),
                CatalogColumn::from_f64(
                    "Gal.LOG_MSTAR",
                    CatalogFamily::GenericTabular,
                    vec![10.3; n],
                    None,
                    None,
                ),
                CatalogColumn::from_f64(
                    "Gal.LOG_SSFR",
                    CatalogFamily::GenericTabular,
                    (0..n).map(|i| if i % 2 == 0 { -12.0 } else { -10.0 }).collect(),
                    None,
                    None,
                ),
                CatalogColumn::from_f64(
                    "Gas.F_HI",
                    CatalogFamily::GenericTabular,
                    (0..n).map(|i| if i % 2 == 0 { 0.01 } else { 0.25 }).collect(),
                    None,
                    None,
                ),
            ],
        };
        let store = JoinedCatalogStore::join_tables(vec![table], JoinMode::Left).unwrap();
        let res = analyze_phase_space(
            Some(&store),
            &PhaseSpaceRequest {
                preset: Some("session_catalog".to_string()),
                ..Default::default()
            },
        );
        assert!(res.from_catalog);
        assert_eq!(res.n_satellites, n);
        assert!((res.global_f_quenched - 0.5).abs() < 1e-12);
        assert!((res.global_f_hi_poor - 0.5).abs() < 1e-12);
    }

    #[test]
    fn phase_space_non_finite_and_non_positive_guards() {
        // RheeZone::classify must not map NaN radius to 0.0 (Zone E core)
        assert_eq!(RheeZone::classify(f64::NAN, 0.1), RheeZone::ZoneA);
        assert_eq!(RheeZone::classify(0.1, f64::NAN), RheeZone::ZoneA);
        assert_eq!(RheeZone::classify(f64::INFINITY, 0.1), RheeZone::ZoneA);
        assert_eq!(RheeZone::classify(0.1, f64::NEG_INFINITY), RheeZone::ZoneA);
        assert_eq!(RheeZone::classify(0.0, 0.0), RheeZone::ZoneE);

        // nfw_escape_velocity_kms and build_nfw_caustic_curve reject non-positive/overflow inputs
        assert_eq!(nfw_escape_velocity_kms(-5.0, 1.0e14, 1000.0, 5.0), 0.0);
        assert_eq!(nfw_escape_velocity_kms(100.0, 1.0e14, 0.0, 5.0), 0.0);
        assert_eq!(nfw_escape_velocity_kms(100.0, 1.0e14, -500.0, 5.0), 0.0);
        assert_eq!(nfw_escape_velocity_kms(100.0, 0.0, 1000.0, 5.0), 0.0);
        assert!(nfw_escape_velocity_kms(100.0, f64::MAX, 1.0, 5.0).is_finite());
        for &(m, r, c, sig) in &[
            (1.0e14, 0.0, 5.0, 500.0),
            (1.0e14, -100.0, 5.0, 500.0),
            (f64::MAX, 1.0, 5.0, 1.0e-300),
            (f64::NAN, f64::NAN, f64::NAN, f64::NAN),
        ] {
            let curve = build_nfw_caustic_curve(m, r, c, sig, 0);
            assert_eq!(curve.len(), 12);
            for pt in &curve {
                assert!(pt.r_kpc.is_finite() && pt.r_kpc > 0.0);
                assert!(pt.v_esc_kms.is_finite() && pt.v_esc_kms >= 0.0);
                assert!(pt.v_esc_over_sigma.is_finite());
                assert!(pt.v_esc_los_over_sigma.is_finite());
                if r <= 0.0 || !r.is_finite() {
                    assert_eq!(pt.v_esc_kms, 0.0);
                }
            }
        }

        // wilson_68 edge cases (including defensive k > n clamp)
        assert_eq!(wilson_68(0, 0), (0.0, 0.0));
        let (lo0, hi0) = wilson_68(0, 10);
        assert!((0.0..=hi0).contains(&lo0) && hi0 <= 1.0);
        let (lo1, hi1) = wilson_68(10, 10);
        assert!((0.0..=hi1).contains(&lo1) && hi1 <= 1.0);
        let (lo_over, hi_over) = wilson_68(5, 3);
        assert!(lo_over.is_finite() && hi_over.is_finite() && (0.0..=1.0).contains(&hi_over));

        // median_f64 edge cases: empty, single, identical, NaN/Inf, overflow midpoint
        assert_eq!(median_f64(&mut []), 0.0);
        assert_eq!(median_f64(&mut [3.25]), 3.25);
        assert_eq!(median_f64(&mut [f64::NAN]), 0.0);
        assert_eq!(median_f64(&mut [f64::INFINITY, f64::NEG_INFINITY]), 0.0);
        assert_eq!(median_f64(&mut [2.5, 2.5, 2.5, 2.5]), 2.5);
        assert_eq!(median_f64(&mut [f64::NAN, 10.0, f64::INFINITY, 2.0]), 6.0);
        assert_eq!(median_f64(&mut [f64::MAX, f64::MAX]), f64::MAX);
        assert_eq!(median_f64(&mut [-f64::MAX, f64::MAX]), 0.0);

        // dutton_maccio_c200c non-finite guards
        for &bad in &[f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let c = dutton_maccio_c200c(bad, 0.0, crate::cosmology::FlatLcdmCosmology::PLANCK18);
            assert!(c.is_finite() && c > 0.0);
            let cz = dutton_maccio_c200c(1.0e14, bad, crate::cosmology::FlatLcdmCosmology::PLANCK18);
            assert!(cz.is_finite() && cz > 0.0);
        }

        // format_phase_space_apj_latex guards non-positive/NaN m200c_msun
        for &bad_m in &[0.0, -1.0, f64::NAN, f64::INFINITY] {
            let tex = format_phase_space_apj_latex("test", bad_m, 1000.0, 500.0, &[]);
            assert!(
                tex.contains("M_{200c}/M_\\odot = 0.00$"),
                "expected guarded log10(M200c) = 0.00 for m={bad_m}, got: {tex}"
            );
            assert!(!tex.contains("NaN") && !tex.contains("= inf") && !tex.contains("= -inf"));
        }
    }

    #[test]
    fn session_catalog_edge_cases_identical_empty_zones_and_corrupt_columns() {
        use crate::catalog::{CatalogColumn, CatalogFamily, CatalogTable, JoinMode};

        // 1. Fewer than 12 finite rows after filtering NaN/Inf falls back cleanly
        let n_bad = 14usize;
        let bad_table = CatalogTable {
            id: "ps_bad".into(),
            name: "bad_sats".into(),
            path: "/test".into(),
            family: CatalogFamily::GenericTabular,
            snapshot_num: None,
            id_column: "SubfindID".into(),
            row_ids: (1..=n_bad as i64).collect(),
            row_count: n_bad,
            columns: vec![
                CatalogColumn::from_f64(
                    "r_over_r200",
                    CatalogFamily::GenericTabular,
                    (0..n_bad).map(|i| if i < 6 { 0.5 } else { f64::NAN }).collect(),
                    None,
                    None,
                ),
                CatalogColumn::from_f64(
                    "v_los_over_sigma",
                    CatalogFamily::GenericTabular,
                    (0..n_bad).map(|i| if i < 4 { f64::INFINITY } else { 0.3 }).collect(),
                    None,
                    None,
                ),
            ],
        };
        let bad_store = JoinedCatalogStore::join_tables(vec![bad_table], JoinMode::Left).unwrap();
        let fallback = analyze_phase_space(
            Some(&bad_store),
            &PhaseSpaceRequest {
                preset: Some("session_catalog".to_string()),
                quench_log_ssfr: f64::NAN,
                hi_poor_threshold: f64::INFINITY,
                ..Default::default()
            },
        );
        assert!(!fallback.from_catalog);
        assert!(fallback.quench_log_ssfr.is_finite());
        assert!(fallback.hi_poor_threshold.is_finite());

        // 2. All-identical physical radii & velocities, huge log_m200c=400, NaN optional columns,
        //    all satellites in Zone E leaving Zones A-D empty.
        let n = 12usize;
        let ident_table = CatalogTable {
            id: "ps_ident".into(),
            name: "ident_sats".into(),
            path: "/test".into(),
            family: CatalogFamily::GenericTabular,
            snapshot_num: None,
            id_column: "SubfindID".into(),
            row_ids: (1..=n as i64).collect(),
            row_count: n,
            columns: vec![
                CatalogColumn::from_f64("r_proj_kpc", CatalogFamily::GenericTabular, vec![50.0; n], None, None),
                CatalogColumn::from_f64("v_los_kms", CatalogFamily::GenericTabular, vec![100.0; n], None, None),
                CatalogColumn::from_f64("log_m200c", CatalogFamily::GenericTabular, vec![400.0; n], None, None),
                CatalogColumn::from_f64("mstar", CatalogFamily::GenericTabular, vec![f64::NAN; n], None, None),
                CatalogColumn::from_f64("ssfr", CatalogFamily::GenericTabular, vec![f64::INFINITY; n], None, None),
                CatalogColumn::from_f64("sfr", CatalogFamily::GenericTabular, vec![f64::NAN; n], None, None),
                CatalogColumn::from_f64("f_hi", CatalogFamily::GenericTabular, vec![f64::NAN; n], None, None),
                CatalogColumn::from_f64("redshift", CatalogFamily::GenericTabular, vec![f64::NAN; n], None, None),
            ],
        };
        let ident_store = JoinedCatalogStore::join_tables(vec![ident_table], JoinMode::Left).unwrap();
        let res = analyze_phase_space(
            Some(&ident_store),
            &PhaseSpaceRequest {
                preset: Some("session_catalog".to_string()),
                r200c_kpc: Some(1000.0),
                ..Default::default()
            },
        );
        assert!(res.from_catalog);
        assert!(res.m200c_msun.is_finite() && res.m200c_msun > 0.0);
        assert!(res.sigma_v_kms.is_finite() && res.sigma_v_kms > 0.0);
        assert!(res.redshift.is_finite() && res.redshift == 0.0);
        // Empty zones (A-D) must report zero counts and finite zeroed statistics
        for z in &res.zone_stats {
            assert!(z.f_quenched.is_finite() && z.f_hi_poor.is_finite());
            assert!(z.median_t_infall_gyr.is_finite() && z.median_log_mstar.is_finite());
            assert!(z.f_quenched_lo.is_finite() && z.f_quenched_hi.is_finite());
            if z.count == 0 {
                assert_eq!(z.f_quenched, 0.0);
                assert_eq!(z.f_hi_poor, 0.0);
                assert_eq!(z.median_t_infall_gyr, 0.0);
                assert_eq!(z.median_log_mstar, 0.0);
                assert_eq!((z.f_quenched_lo, z.f_quenched_hi), (0.0, 0.0));
            }
        }
        assert_eq!(res.zone_stats.iter().map(|z| z.count).sum::<usize>(), n);

        // 3. Extreme finite velocity (1e200 km/s) must not overflow sigma_v dispersion to Inf
        let ext_v_table = CatalogTable {
            id: "ps_extv".into(),
            name: "extv_sats".into(),
            path: "/test".into(),
            family: CatalogFamily::GenericTabular,
            snapshot_num: None,
            id_column: "SubfindID".into(),
            row_ids: (1..=n as i64).collect(),
            row_count: n,
            columns: vec![
                CatalogColumn::from_f64("r_over_r200", CatalogFamily::GenericTabular, vec![0.4; n], None, None),
                CatalogColumn::from_f64(
                    "v_los_kms",
                    CatalogFamily::GenericTabular,
                    (0..n).map(|i| if i % 2 == 0 { 1.0e200 } else { -1.0e200 }).collect(),
                    None,
                    None,
                ),
            ],
        };
        let ext_v_store = JoinedCatalogStore::join_tables(vec![ext_v_table], JoinMode::Left).unwrap();
        let ext_res = analyze_phase_space(
            Some(&ext_v_store),
            &PhaseSpaceRequest {
                preset: Some("session_catalog".to_string()),
                ..Default::default()
            },
        );
        assert!(ext_res.from_catalog);
        assert!(ext_res.sigma_v_kms.is_finite() && ext_res.sigma_v_kms > 0.0);
        assert!(ext_res.m200c_msun.is_finite() && ext_res.r200c_kpc.is_finite());
        assert!(ext_res.caustic_curve.iter().all(|p| p.v_esc_kms.is_finite() && p.v_esc_over_sigma.is_finite()));
    }
}
