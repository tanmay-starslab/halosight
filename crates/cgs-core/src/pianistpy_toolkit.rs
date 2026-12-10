//! Dual-Engine PIANISTpy — Particle Initial conditions with ANISoTropy
//! (barrytchiang/PIANISTpy; Binney & Tremaine 2008; Osipkov 1979; Merritt 1985; Cuddeford 1991).
//!
//! Provides a self-contained, physically authentic native Rust spherical equilibrium
//! halo solver and seeded N-body initial-condition sampler paired with canonical
//! `run_pianistpy.py` script export, BibTeX citations, and a safe, cached, bounded-timeout
//! local Python/JAX (`pianistpy`) bridge probe:
//!
//! - **Spherical Halo Density Profiles**:
//!   NFW, Hernquist, general Dehnen ($\gamma \in [0, 2)$), and Plummer profiles with
//!   a radial density taper at $r_t$. The taper is a HaloSight approximation, not
//!   PIANISTpy's phase-space (lowered-DF) truncation; the exported script calls upstream for that.
//! - **Velocity Anisotropy $\beta(r)$**:
//!   Isotropic ($\beta = 0$), Osipkov-Merritt ($\beta(r) = r^2 / (r^2 + r_a^2)$), and
//!   Cuddeford ($\beta(r) = (r^2 + \beta_0 r_a^2) / (r^2 + r_a^2)$).
//! - **Self-Consistent Potential & Eddington / Anisotropic DF $f(E, L)$**:
//!   Numerical Poisson integration on a high-resolution logarithmic radial grid,
//!   Eddington / Osipkov-Merritt / Cuddeford Abel inversion for $f(Q)$; a model whose $f(Q)$
//!   is negative anywhere on the dense table is rejected, as upstream raises `UnphysicalModelError`, spherical Jeans radial/tangential velocity dispersions $\sigma_r(r), \sigma_t(r)$,
//!   and projected surface density $\Sigma(R)$ + line-of-sight dispersion $\sigma_{\rm LOS}(R)$.
//! - **Seeded N-Body Particle IC Sampler & Virial Check**:
//!   Deterministic inverse-CDF radial sampling + bound anisotropic velocity sampling with
//!   center-of-mass zeroing and exact spherical-shell virial ratio $2T/|W|$ verification.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Gravitational constant in `kpc (km/s)^2 / M_sun`.
pub const G_KPC_KMS2_MSUN: f64 = 4.300_917_270_6e-6;

const MIN_PARTICLES: usize = 64;
const MAX_PARTICLES: usize = 4_000;
const MIN_RADIAL_BINS: usize = 24;
const MAX_RADIAL_BINS: usize = 160;
const INTERNAL_GRID_N: usize = 384;
const MAX_PRESET_ID_LEN: usize = 64;
// Importing jax + pianistpy takes ~2 s on an idle node; leave headroom for a loaded one.
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

static BRIDGE_CACHE: OnceLock<Mutex<Option<(Instant, PianistpyBridgeStatus)>>> = OnceLock::new();

/// Supported spherical halo density profile families.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HaloProfileKind {
    #[default]
    Nfw,
    Hernquist,
    Dehnen,
    Plummer,
}

impl HaloProfileKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Nfw => "nfw",
            Self::Hernquist => "hernquist",
            Self::Dehnen => "dehnen",
            Self::Plummer => "plummer",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Nfw => "NFW",
            Self::Hernquist => "Hernquist",
            Self::Dehnen => "Dehnen",
            Self::Plummer => "Plummer",
        }
    }
}

/// Supported velocity-anisotropy models.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AnisotropyModel {
    Isotropic,
    #[default]
    OsipkovMerritt,
    Cuddeford,
}

impl AnisotropyModel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Isotropic => "isotropic",
            Self::OsipkovMerritt => "osipkov_merritt",
            Self::Cuddeford => "cuddeford",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Isotropic => "Isotropic",
            Self::OsipkovMerritt => "Osipkov-Merritt",
            Self::Cuddeford => "Cuddeford",
        }
    }
}

/// Input request for `POST /api/toolkits/pianistpy/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct PianistpyToolkitRequest {
    pub preset_id: String,
    pub profile: HaloProfileKind,
    /// Characteristic halo mass `M_0` in `M_sun` (range `[1e3, 1e16]`).
    pub mass_msun: f64,
    /// Scale radius `r_s` in `kpc` (range `[1e-4, 5000.0]`).
    pub r_s_kpc: f64,
    /// Inner logarithmic slope `gamma` for Dehnen profile (range `[0.0, 2.0)`).
    pub dehnen_gamma: f64,
    /// Velocity anisotropy model (`isotropic`, `osipkov_merritt`, `cuddeford`).
    pub anisotropy: AnisotropyModel,
    /// Anisotropy transition radius `r_a` in `kpc` (used for Osipkov-Merritt & Cuddeford).
    pub r_a_kpc: f64,
    /// Central anisotropy `beta_0` for Cuddeford model (range `[-0.5, 0.5]`).
    pub beta_0: f64,
    /// Outer radius `r_t` in `kpc` where the density taper reaches zero (must be `> 1.5 * r_s_kpc`).
    pub r_t_kpc: f64,
    /// Smooth radial density taper `cos^2(pi r / 2 r_t) exp(-r^2 / 2 r_t^2)` (HaloSight approximation);
    /// `false` cuts the density sharply at `r_t`.
    pub smooth_truncation: bool,
    /// Number of radial profile sample points (range `[24, 160]`).
    pub n_radial: usize,
    /// Number of N-body IC particles to sample (range `[64, 4000]`).
    pub n_particles: usize,
    /// Deterministic PRNG seed for particle sampling.
    pub seed: u64,
}

impl Default for PianistpyToolkitRequest {
    fn default() -> Self {
        Self {
            preset_id: "mw_nfw_om".to_string(),
            profile: HaloProfileKind::Nfw,
            mass_msun: 1.0e12,
            r_s_kpc: 16.0,
            dehnen_gamma: 1.0,
            anisotropy: AnisotropyModel::OsipkovMerritt,
            r_a_kpc: 25.0,
            beta_0: 0.0,
            r_t_kpc: 220.0,
            smooth_truncation: true,
            n_radial: 64,
            n_particles: 600,
            seed: 42,
        }
    }
}

/// Single radial profile sample for density, potential, anisotropy, and Jeans dispersions.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PianistpyRadialPoint {
    pub r_kpc: f64,
    pub rho_msun_kpc3: f64,
    pub rho_untruncated_msun_kpc3: f64,
    pub m_enc_msun: f64,
    pub phi_kms2: f64,
    pub psi_kms2: f64,
    pub v_circ_kms: f64,
    pub v_esc_kms: f64,
    pub beta: f64,
    pub sigma_r_kms: f64,
    pub sigma_t_kms: f64,
    pub sigma_3d_kms: f64,
}

/// Single projected surface-density and line-of-sight velocity dispersion sample.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PianistpyLosPoint {
    pub r_proj_kpc: f64,
    pub sigma_surf_msun_kpc2: f64,
    pub sigma_los_kms: f64,
}

/// Sampled phase-space distribution function `f(Q)` (or `f(E)` when isotropic).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PianistpyDfPoint {
    /// Augmented relative energy `Q = Psi - v^2/2 - L^2/(2 r_a^2)` in `(km/s)^2`.
    pub q_kms2: f64,
    /// Normalized energy `Q / Psi_0` in `(0, 1]`.
    pub q_norm: f64,
    /// Distribution function value `f(Q)` in `M_sun kpc^-3 (km/s)^-3`.
    pub f_q: f64,
    /// `log10(max(f_q, 1e-30))` for log-scale plotting.
    pub log10_f_q: f64,
    /// Equivalent radius where `Psi(r) = Q` in `kpc`.
    pub r_equiv_kpc: f64,
    /// Whether `f(Q) >= 0` at this energy level.
    pub is_positive: bool,
}

/// Single sampled 6D N-body initial-condition particle.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PianistpyParticle {
    pub id: usize,
    pub x_kpc: f64,
    pub y_kpc: f64,
    pub z_kpc: f64,
    pub r_kpc: f64,
    pub vx_kms: f64,
    pub vy_kms: f64,
    pub vz_kms: f64,
    pub v_r_kms: f64,
    pub v_t_kms: f64,
    pub energy_kms2: f64,
    pub l_kpc_kms: f64,
    pub mass_msun: f64,
}

/// Virial equilibrium and distribution-function physical diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PianistpyVirialSummary {
    pub total_mass_msun: f64,
    pub particle_mass_msun: f64,
    pub r_half_kpc: f64,
    pub v_max_kms: f64,
    pub r_vmax_kpc: f64,
    pub phi_center_kms2: f64,
    pub phi_trunc_kms2: f64,
    pub kinetic_energy_msun_kms2: f64,
    pub potential_energy_msun_kms2: f64,
    pub virial_ratio_2t_over_w: f64,
    pub virial_deviation_pct: f64,
    pub bound_fraction: f64,
    pub empirical_beta_global: f64,
    pub empirical_sigma_1d_kms: f64,
    pub df_non_negative: bool,
    pub df_positive_fraction: f64,
}

/// Curated astrophysical preset for PIANISTpy.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PianistpyPreset {
    pub id: String,
    pub name: String,
    pub summary: String,
    pub request: PianistpyToolkitRequest,
}

/// Local Python/JAX `pianistpy` bridge probe status (no raw host filesystem paths).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PianistpyBridgeStatus {
    pub native_engine: String,
    pub native_available: bool,
    pub python_version: Option<String>,
    pub pianistpy_available: bool,
    pub pianistpy_version: Option<String>,
    pub jax_available: bool,
    pub jax_version: Option<String>,
    pub scipy_available: bool,
    pub scipy_version: Option<String>,
    pub external_bridge_ready: bool,
    pub install_command: String,
}

/// Complete response payload for `POST /api/toolkits/pianistpy/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PianistpyToolkitResult {
    pub preset_id: String,
    pub profile: HaloProfileKind,
    pub anisotropy: AnisotropyModel,
    pub mass_msun: f64,
    pub r_s_kpc: f64,
    pub dehnen_gamma: f64,
    pub r_a_kpc: f64,
    pub beta_0: f64,
    pub r_t_kpc: f64,
    pub smooth_truncation: bool,
    pub n_particles: usize,
    pub seed: u64,
    pub virial: PianistpyVirialSummary,
    pub radial_profile: Vec<PianistpyRadialPoint>,
    pub los_profile: Vec<PianistpyLosPoint>,
    pub df_profile: Vec<PianistpyDfPoint>,
    pub particles: Vec<PianistpyParticle>,
    pub run_pianistpy_py: String,
    pub bibtex: String,
    pub presets: Vec<PianistpyPreset>,
    pub elapsed_ms: f64,
}

/// Return curated astrophysical halo presets for PIANISTpy.
pub fn pianistpy_presets() -> Vec<PianistpyPreset> {
    vec![
        PianistpyPreset {
            id: "mw_nfw_om".to_string(),
            name: "Milky Way NFW (Osipkov-Merritt)".to_string(),
            summary: "Radially tapered NFW dark halo with Osipkov-Merritt radial anisotropy transition at r_a = 25 kpc.".to_string(),
            request: PianistpyToolkitRequest {
                preset_id: "mw_nfw_om".to_string(),
                profile: HaloProfileKind::Nfw,
                mass_msun: 1.0e12,
                r_s_kpc: 16.0,
                dehnen_gamma: 1.0,
                anisotropy: AnisotropyModel::OsipkovMerritt,
                r_a_kpc: 25.0,
                beta_0: 0.0,
                r_t_kpc: 220.0,
                smooth_truncation: true,
                n_radial: 64,
                n_particles: 600,
                seed: 42,
            },
        },
        PianistpyPreset {
            id: "dwarf_hernquist_iso".to_string(),
            name: "Classical dSph Hernquist (Isotropic)".to_string(),
            summary: "Isotropic Hernquist dwarf spheroidal halo with finite central escape speed and clean Eddington DF.".to_string(),
            request: PianistpyToolkitRequest {
                preset_id: "dwarf_hernquist_iso".to_string(),
                profile: HaloProfileKind::Hernquist,
                mass_msun: 1.0e9,
                r_s_kpc: 1.2,
                dehnen_gamma: 1.0,
                anisotropy: AnisotropyModel::Isotropic,
                r_a_kpc: 4.0,
                beta_0: 0.0,
                r_t_kpc: 15.0,
                smooth_truncation: true,
                n_radial: 64,
                n_particles: 600,
                seed: 101,
            },
        },
        PianistpyPreset {
            id: "cuspy_dehnen_cuddeford".to_string(),
            name: "Cuspy Dehnen (Cuddeford Radial)".to_string(),
            summary: "Steep gamma = 1.5 Dehnen halo with Cuddeford central radial bias beta_0 = +0.25 and r_a = 8 kpc.".to_string(),
            request: PianistpyToolkitRequest {
                preset_id: "cuspy_dehnen_cuddeford".to_string(),
                profile: HaloProfileKind::Dehnen,
                mass_msun: 5.0e10,
                r_s_kpc: 4.0,
                dehnen_gamma: 1.5,
                anisotropy: AnisotropyModel::Cuddeford,
                r_a_kpc: 8.0,
                beta_0: 0.25,
                r_t_kpc: 60.0,
                smooth_truncation: true,
                n_radial: 64,
                n_particles: 600,
                seed: 77,
            },
        },
        PianistpyPreset {
            id: "cluster_plummer_tangential".to_string(),
            name: "Globular Plummer (Tangential Core)".to_string(),
            summary: "Cored Plummer sphere with Cuddeford tangential bias beta_0 = -0.30 transitioning to radial outskirts.".to_string(),
            request: PianistpyToolkitRequest {
                preset_id: "cluster_plummer_tangential".to_string(),
                profile: HaloProfileKind::Plummer,
                mass_msun: 5.0e5,
                r_s_kpc: 0.008,
                dehnen_gamma: 1.0,
                anisotropy: AnisotropyModel::Cuddeford,
                r_a_kpc: 0.03,
                beta_0: -0.30,
                r_t_kpc: 0.12,
                smooth_truncation: true,
                n_radial: 64,
                n_particles: 600,
                seed: 19,
            },
        },
    ]
}

fn validate_request(req: &PianistpyToolkitRequest) -> Result<(), String> {
    if req.preset_id.len() > MAX_PRESET_ID_LEN
        || !req
            .preset_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(
            "preset_id must be <= 64 ASCII alphanumeric, underscore, or hyphen characters"
                .to_string(),
        );
    }
    if !req.mass_msun.is_finite() || req.mass_msun < 1.0e3 || req.mass_msun > 1.0e16 {
        return Err("mass_msun must be finite and in [1e3, 1e16] M_sun".to_string());
    }
    if !req.r_s_kpc.is_finite() || req.r_s_kpc < 1.0e-4 || req.r_s_kpc > 5_000.0 {
        return Err("r_s_kpc must be finite and in [1e-4, 5000] kpc".to_string());
    }
    // gamma >= 2 makes the central potential diverge (as upstream DoublePowerLaw requires gamma < 2).
    if !req.dehnen_gamma.is_finite() || req.dehnen_gamma < 0.0 || req.dehnen_gamma >= 2.0 {
        return Err("dehnen_gamma must be finite and in [0.0, 2.0)".to_string());
    }
    if !req.r_a_kpc.is_finite() || req.r_a_kpc < 1.0e-4 || req.r_a_kpc > 1.0e5 {
        return Err("r_a_kpc must be finite and in [1e-4, 1e5] kpc".to_string());
    }
    if !req.beta_0.is_finite() || req.beta_0 < -0.5 || req.beta_0 > 0.5 {
        return Err("beta_0 must be finite and in [-0.5, 0.5]".to_string());
    }
    if !req.r_t_kpc.is_finite() || req.r_t_kpc <= 1.5 * req.r_s_kpc || req.r_t_kpc > 5.0e4 {
        return Err(
            "r_t_kpc must be finite, strictly greater than 1.5 * r_s_kpc, and <= 50000 kpc"
                .to_string(),
        );
    }
    // Cusp-slope / central-anisotropy theorem (An & Evans 2006): a non-negative DF needs gamma >= 2 beta_0.
    if req.anisotropy == AnisotropyModel::Cuddeford {
        let gamma = match req.profile {
            HaloProfileKind::Nfw | HaloProfileKind::Hernquist => 1.0,
            HaloProfileKind::Dehnen => req.dehnen_gamma,
            HaloProfileKind::Plummer => 0.0,
        };
        if gamma < 2.0 * req.beta_0 {
            return Err(format!(
                "unphysical model: inner slope gamma = {gamma} is below 2 beta_0 = {} (An & Evans 2006); lower beta_0",
                2.0 * req.beta_0
            ));
        }
    }
    if req.n_radial < MIN_RADIAL_BINS || req.n_radial > MAX_RADIAL_BINS {
        return Err(format!(
            "n_radial must be in [{MIN_RADIAL_BINS}, {MAX_RADIAL_BINS}]"
        ));
    }
    if req.n_particles < MIN_PARTICLES || req.n_particles > MAX_PARTICLES {
        return Err(format!(
            "n_particles must be in [{MIN_PARTICLES}, {MAX_PARTICLES}]"
        ));
    }
    Ok(())
}

/// Evaluate untruncated spherical density `rho(r)` in `M_sun kpc^-3`.
#[cfg(test)]
fn eval_raw_density(
    profile: HaloProfileKind,
    r: f64,
    mass_msun: f64,
    r_s: f64,
    dehnen_gamma: f64,
) -> f64 {
    let x = (r / r_s).max(1.0e-8);
    let r_s3 = r_s * r_s * r_s;
    match profile {
        HaloProfileKind::Nfw => {
            // Normalize so M_NFW(< 10 r_s) = mass_msun when untruncated
            let c_ref: f64 = 10.0;
            let f_c = (1.0 + c_ref).ln() - c_ref / (1.0 + c_ref);
            let rho_0 = mass_msun / (4.0 * PI * r_s3 * f_c);
            let xp1 = 1.0 + x;
            rho_0 / (x * xp1 * xp1)
        }
        HaloProfileKind::Hernquist => {
            let xp1 = 1.0 + x;
            (mass_msun / (2.0 * PI * r_s3)) / (x * xp1 * xp1 * xp1)
        }
        HaloProfileKind::Dehnen => {
            let g = dehnen_gamma.clamp(0.0, 2.5);
            ((3.0 - g) * mass_msun / (4.0 * PI * r_s3))
                / (x.powf(g) * (1.0 + x).powf(4.0 - g))
        }
        HaloProfileKind::Plummer => {
            let t = 1.0 + x * x;
            (3.0 * mass_msun / (4.0 * PI * r_s3)) / (t * t * t.sqrt())
        }
    }
}

/// Smooth radial density taper factor in `[0, 1]` (HaloSight approximation).
#[cfg(test)]
fn truncation_taper(r: f64, r_t: f64, smooth: bool) -> f64 {
    if r >= r_t {
        return 0.0;
    }
    if !smooth {
        return 1.0;
    }
    let u = r / r_t;
    // Smoothly vanishes as r -> r_t while staying ~1 for r << r_t
    let c = (0.5 * PI * u).cos().max(0.0);
    let cos_taper = c * c;
    let exp_taper = (-0.5 * u * u).exp();
    cos_taper * exp_taper
}

/// Velocity anisotropy profile `beta(r)`.
#[cfg(test)]
fn eval_beta(anisotropy: AnisotropyModel, r: f64, r_a: f64, beta_0: f64) -> f64 {
    match anisotropy {
        AnisotropyModel::Isotropic => 0.0,
        AnisotropyModel::OsipkovMerritt => {
            let u = r / r_a;
            let u2 = u * u;
            u2 / (1.0 + u2)
        }
        AnisotropyModel::Cuddeford => {
            let u = r / r_a;
            let u2 = u * u;
            (u2 + beta_0) / (1.0 + u2)
        }
    }
}

/// Jeans equation integrating factor `I(r) = exp(2 * integral beta(r)/r dr)`.
#[cfg(test)]
fn eval_jeans_integrating_factor(anisotropy: AnisotropyModel, r: f64, r_a: f64, beta_0: f64) -> f64 {
    let r_safe = r.max(1.0e-9);
    match anisotropy {
        AnisotropyModel::Isotropic => 1.0,
        AnisotropyModel::OsipkovMerritt => {
            let u = r_safe / r_a;
            1.0 + u * u
        }
        AnisotropyModel::Cuddeford => {
            let u = r_safe / r_a;
            let u2 = u * u;
            u.powf(2.0 * beta_0) * (1.0 + u2).powf(1.0 - beta_0)
        }
    }
}

/// Deterministic SplitMix64 PRNG for bit-reproducible particle IC sampling.
struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self {
            state: seed.wrapping_add(0x9E37_79B9_7F4A_7C15),
        }
    }

    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Uniform in `(0, 1)`.
    fn next_f64(&mut self) -> f64 {
        let u = (self.next_u64() >> 11) as f64 * (1.0 / ((1u64 << 53) as f64));
        u.clamp(1.0e-12, 1.0 - 1.0e-12)
    }

    /// Standard normal `N(0, 1)` via Box-Muller transform.
    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64();
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

/// Linear interpolation on a monotonically increasing `xs` slice.
fn interp_increasing(xs: &[f64], ys: &[f64], x: f64) -> f64 {
    if xs.is_empty() {
        return 0.0;
    }
    if x <= xs[0] {
        return ys[0];
    }
    let last = xs.len() - 1;
    if x >= xs[last] {
        return ys[last];
    }
    let idx = xs.partition_point(|&v| v < x).clamp(1, last);
    let x0 = xs[idx - 1];
    let x1 = xs[idx];
    let t = if (x1 - x0).abs() > 1.0e-30 {
        (x - x0) / (x1 - x0)
    } else {
        0.0
    };
    ys[idx - 1] + t * (ys[idx] - ys[idx - 1])
}

/// Linear interpolation on a monotonically increasing `xs` slice using an upward-moving
/// upper-bracket cursor (`1 <= *cursor <= xs.len() - 1`) for O(1) amortized increasing queries.
#[inline]
fn interp_increasing_cursor_up(xs: &[f64], ys: &[f64], x: f64, cursor: &mut usize) -> f64 {
    if xs.is_empty() {
        return 0.0;
    }
    if x <= xs[0] {
        *cursor = 1.min(xs.len().saturating_sub(1));
        return ys[0];
    }
    let last = xs.len() - 1;
    if x >= xs[last] {
        *cursor = last;
        return ys[last];
    }
    let mut idx = (*cursor).clamp(1, last);
    while idx < last && xs[idx] < x {
        idx += 1;
    }
    *cursor = idx;
    let x0 = xs[idx - 1];
    let x1 = xs[idx];
    let t = if (x1 - x0).abs() > 1.0e-30 {
        (x - x0) / (x1 - x0)
    } else {
        0.0
    };
    ys[idx - 1] + t * (ys[idx] - ys[idx - 1])
}

/// Linear interpolation on a monotonically increasing `xs` slice using a downward-moving
/// upper-bracket cursor (`1 <= *cursor <= xs.len() - 1`) for O(1) amortized decreasing queries.
#[inline]
fn interp_increasing_cursor_down(xs: &[f64], ys: &[f64], x: f64, cursor: &mut usize) -> f64 {
    if xs.is_empty() {
        return 0.0;
    }
    if x <= xs[0] {
        *cursor = 1.min(xs.len().saturating_sub(1));
        return ys[0];
    }
    let last = xs.len() - 1;
    if x >= xs[last] {
        *cursor = last;
        return ys[last];
    }
    let mut idx = (*cursor).clamp(1, last);
    while idx > 1 && xs[idx - 1] >= x {
        idx -= 1;
    }
    *cursor = idx;
    let x0 = xs[idx - 1];
    let x1 = xs[idx];
    let t = if (x1 - x0).abs() > 1.0e-30 {
        (x - x0) / (x1 - x0)
    } else {
        0.0
    };
    ys[idx - 1] + t * (ys[idx] - ys[idx - 1])
}

/// Bracket `x` on a monotonically increasing `xs` slice using an upward-moving cursor
/// (`1 <= *cursor <= xs.len() - 1`) for O(1) amortized increasing queries, returning `(idx, t)`
/// such that `y(x) = ys[idx - 1] + t * (ys[idx] - ys[idx - 1])`.
#[inline]
fn bracket_increasing_cursor_up(xs: &[f64], x: f64, cursor: &mut usize) -> (usize, f64) {
    let last = xs.len() - 1;
    if x <= xs[0] {
        *cursor = 1.min(last);
        return (1.min(last), 0.0);
    }
    if x >= xs[last] {
        *cursor = last;
        return (last, 1.0);
    }
    let mut idx = (*cursor).clamp(1, last);
    while idx < last && xs[idx] < x {
        idx += 1;
    }
    *cursor = idx;
    let x0 = xs[idx - 1];
    let x1 = xs[idx];
    let t = if (x1 - x0).abs() > 1.0e-30 {
        (x - x0) / (x1 - x0)
    } else {
        0.0
    };
    (idx, t)
}

/// Internal high-resolution spherical halo solution on a logarithmic radial grid.
struct HaloGrid {
    r: Vec<f64>,
    rho: Vec<f64>,
    rho_raw: Vec<f64>,
    m_enc: Vec<f64>,
    phi: Vec<f64>,
    psi: Vec<f64>,
    beta: Vec<f64>,
    sigma_r: Vec<f64>,
    sigma_t: Vec<f64>,
    m_total: f64,
    phi_trunc: f64,
}

fn build_halo_grid(req: &PianistpyToolkitRequest) -> HaloGrid {
    let n = INTERNAL_GRID_N;
    let r_min = (req.r_s_kpc * 2.0e-3).max(1.0e-6);
    let r_max = req.r_t_kpc;
    let ln_min = r_min.ln();
    let d_ln = (r_max.ln() - ln_min) / ((n - 1) as f64);
    let four_pi = 4.0 * PI;

    // Hoist profile normalization and reciprocal scale lengths across all grid points
    let inv_r_s = 1.0 / req.r_s_kpc;
    let inv_r_t = 1.0 / req.r_t_kpc;
    let inv_r_a = 1.0 / req.r_a_kpc;
    let inv_r_a2 = inv_r_a * inv_r_a;
    let r_s3 = req.r_s_kpc * req.r_s_kpc * req.r_s_kpc;
    let dehnen_g = req.dehnen_gamma.clamp(0.0, 2.5);
    let dehnen_4mg = 4.0 - dehnen_g;
    let rho_norm = match req.profile {
        HaloProfileKind::Nfw => {
            let c_ref: f64 = 10.0;
            let f_c = (1.0 + c_ref).ln() - c_ref / (1.0 + c_ref);
            req.mass_msun / (four_pi * r_s3 * f_c)
        }
        HaloProfileKind::Hernquist => req.mass_msun / (2.0 * PI * r_s3),
        HaloProfileKind::Dehnen => (3.0 - dehnen_g) * req.mass_msun / (four_pi * r_s3),
        HaloProfileKind::Plummer => 3.0 * req.mass_msun / (four_pi * r_s3),
    };

    let mut r = Vec::with_capacity(n);
    let mut rho_raw = Vec::with_capacity(n);
    let mut rho = Vec::with_capacity(n);
    let mut beta = Vec::with_capacity(n);

    for i in 0..n {
        let ri = (ln_min + (i as f64) * d_ln).exp();
        let x = (ri * inv_r_s).max(1.0e-8);
        let raw = match req.profile {
            HaloProfileKind::Nfw => {
                let op = 1.0 + x;
                rho_norm / (x * op * op)
            }
            HaloProfileKind::Hernquist => {
                let op = 1.0 + x;
                rho_norm / (x * op * op * op)
            }
            HaloProfileKind::Dehnen => rho_norm / (x.powf(dehnen_g) * (1.0 + x).powf(dehnen_4mg)),
            HaloProfileKind::Plummer => {
                let op = 1.0 + x * x;
                rho_norm / (op * op * op.sqrt())
            }
        };
        let taper = if ri >= req.r_t_kpc {
            0.0
        } else if !req.smooth_truncation {
            1.0
        } else {
            let u = ri * inv_r_t;
            let c = (0.5 * PI * u).cos().max(0.0);
            (c * c) * (-0.5 * u * u).exp()
        };
        let tr = raw * taper;
        let bi = match req.anisotropy {
            AnisotropyModel::Isotropic => 0.0,
            AnisotropyModel::OsipkovMerritt => {
                let u2 = ri * ri * inv_r_a2;
                u2 / (1.0 + u2)
            }
            AnisotropyModel::Cuddeford => {
                let u2 = ri * ri * inv_r_a2;
                (u2 + req.beta_0) / (1.0 + u2)
            }
        };
        r.push(ri);
        rho_raw.push(raw);
        rho.push(tr);
        beta.push(bi);
    }

    // 1. Enclosed mass M(<r) = integral_0^r 4 pi r'^2 rho(r') dr'
    //    Use inner analytic seed for r < r_min assuming power-law slope at r_min.
    let mut m_enc = vec![0.0; n];
    let inner_slope = if r[1] > r[0] && rho[0] > 0.0 && rho[1] > 0.0 {
        -(rho[1].ln() - rho[0].ln()) / (r[1].ln() - r[0].ln())
    } else {
        1.0
    }
    .clamp(0.0, 2.7);
    let r0 = r[0];
    m_enc[0] = four_pi * rho[0] * (r0 * r0 * r0) / (3.0 - inner_slope).max(0.25);

    let mut prev_f = four_pi * r0 * r0 * rho[0];
    for i in 1..n {
        let dr = r[i] - r[i - 1];
        let f1 = four_pi * r[i] * r[i] * rho[i];
        m_enc[i] = m_enc[i - 1] + 0.5 * (prev_f + f1) * dr;
        prev_f = f1;
    }
    let m_total = m_enc[n - 1].max(1.0e-12);

    // 2. Self-consistent gravitational potential fused with outer integral and relative potential Psi:
    //    Phi(r) = -G [ M(<r)/r + integral_r^{r_t} 4 pi r' rho(r') dr' ]
    let mut phi = vec![0.0; n];
    let mut psi = vec![0.0; n];
    let phi_trunc = -G_KPC_KMS2_MSUN * (m_enc[n - 1] / r[n - 1]);
    phi[n - 1] = phi_trunc;
    psi[n - 1] = 0.0;
    let mut outer_acc = 0.0;
    let mut next_f = four_pi * r[n - 1] * rho[n - 1];
    for i in (0..(n - 1)).rev() {
        let dr = r[i + 1] - r[i];
        let f0 = four_pi * r[i] * rho[i];
        outer_acc += 0.5 * (f0 + next_f) * dr;
        next_f = f0;
        let p = -G_KPC_KMS2_MSUN * (m_enc[i] / r[i] + outer_acc);
        phi[i] = p;
        psi[i] = (phi_trunc - p).max(0.0);
    }

    // 3. Spherical Jeans equation fused into a single backward pass (eliminates jeans_int & i_fac Vecs):
    //    I(r) rho(r) sigma_r^2(r) = integral_r^{r_t} I(r') rho(r') G M(<r') / r'^2 dr'
    let mut sigma_r = vec![0.0; n];
    let mut sigma_t = vec![0.0; n];
    let eval_i_fac = |ri: f64| -> f64 {
        let r_safe = ri.max(1.0e-9);
        match req.anisotropy {
            AnisotropyModel::Isotropic => 1.0,
            AnisotropyModel::OsipkovMerritt => {
                let u = r_safe * inv_r_a;
                1.0 + u * u
            }
            AnisotropyModel::Cuddeford => {
                let u = r_safe * inv_r_a;
                u.powf(2.0 * req.beta_0) * (1.0 + u * u).powf(1.0 - req.beta_0)
            }
        }
    };

    let mut jeans_acc = 0.0;
    let i_last = eval_i_fac(r[n - 1]);
    let mut next_g =
        i_last * rho[n - 1] * G_KPC_KMS2_MSUN * m_enc[n - 1] / (r[n - 1] * r[n - 1]);
    for i in (0..(n - 1)).rev() {
        let dr = r[i + 1] - r[i];
        let i_fac_i = eval_i_fac(r[i]);
        let denom = i_fac_i * rho[i];
        let g0 = denom * G_KPC_KMS2_MSUN * m_enc[i] / (r[i] * r[i]);
        jeans_acc += 0.5 * (g0 + next_g) * dr;
        next_g = g0;

        let sr2 = if denom > 1.0e-30 && jeans_acc > 0.0 {
            jeans_acc / denom
        } else {
            0.0
        };
        let sr = sr2.max(0.0).sqrt();
        // Clamp to local escape velocity in degenerate outer boundary
        let v_esc = (2.0 * psi[i]).max(0.0).sqrt();
        let sr_clamped = if v_esc > 0.0 { sr.min(v_esc) } else { 0.0 };
        sigma_r[i] = sr_clamped;
        sigma_t[i] = sr_clamped * (1.0 - beta[i]).max(0.0).sqrt();
    }

    HaloGrid {
        r,
        rho,
        rho_raw,
        m_enc,
        phi,
        psi,
        beta,
        sigma_r,
        sigma_t,
        m_total,
        phi_trunc,
    }
}

/// Lanczos approximation to the Gamma function `Gamma(z)` for `z > 0` (accuracy < 1e-13).
fn gamma_fn(z: f64) -> f64 {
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
    if z < 0.5 {
        return PI / ((PI * z).sin() * gamma_fn(1.0 - z));
    }
    let zm1 = z - 1.0;
    let mut x = COEFFS[0];
    for (i, &c) in COEFFS.iter().enumerate().skip(1) {
        x += c / (zm1 + i as f64);
    }
    let t = zm1 + 7.5;
    (2.0 * PI).sqrt() * t.powf(zm1 + 0.5) * (-t).exp() * x
}

/// Second-order non-uniform 3-point Lagrange derivative `dy/dx` on a monotonically increasing `xs`.
fn nonuniform_deriv(xs: &[f64], ys: &[f64]) -> Vec<f64> {
    let n = xs.len();
    let mut dy = vec![0.0; n];
    if n < 2 {
        return dy;
    }
    for i in 1..(n - 1) {
        let h1 = xs[i] - xs[i - 1];
        let h2 = xs[i + 1] - xs[i];
        if h1 > 1.0e-18 && h2 > 1.0e-18 {
            let h12 = h1 + h2;
            dy[i] = ys[i - 1] * (-h2 / (h1 * h12))
                + ys[i] * ((h2 - h1) / (h1 * h2))
                + ys[i + 1] * (h1 / (h2 * h12));
        } else if h1 + h2 > 1.0e-18 {
            dy[i] = (ys[i + 1] - ys[i - 1]) / (h1 + h2);
        }
    }
    let d0 = xs[1] - xs[0];
    if d0 > 1.0e-18 {
        dy[0] = (ys[1] - ys[0]) / d0;
    }
    let dn = xs[n - 1] - xs[n - 2];
    if dn > 1.0e-18 {
        dy[n - 1] = (ys[n - 1] - ys[n - 2]) / dn;
    }
    dy
}

/// Dense internal representation of `f_Q(Q)` on `Q in [0, Psi_max]` for both API output and
/// exact DF-based phase-space velocity sampling.
struct DfTable {
    q_grid: Vec<f64>,
    f_q_grid: Vec<f64>,
    points: Vec<PianistpyDfPoint>,
    df_non_negative: bool,
    df_positive_fraction: f64,
}

/// Compute exact Eddington / Osipkov-Merritt / Cuddeford (1991) phase-space distribution
/// function `f(E, L) = L^(-2 beta_0) f_Q(Q)` via generalized Abel inversion.
fn compute_df_profile(req: &PianistpyToolkitRequest, grid: &HaloGrid) -> DfTable {
    let n = grid.r.len();
    let beta_0_eff = match req.anisotropy {
        AnisotropyModel::Cuddeford => req.beta_0,
        AnisotropyModel::Isotropic | AnisotropyModel::OsipkovMerritt => 0.0,
    };

    // Augmented density rho_Q(r):
    // - Isotropic:       rho_Q(r) = rho(r)
    // - Osipkov-Merritt: rho_Q(r) = (1 + r^2 / r_a^2) * rho(r)
    // - Cuddeford:       rho_Q(r) = r^(2 beta_0) * (1 + r^2 / r_a^2)^(1 - beta_0) * rho(r)
    //   corresponding to f(E, L) = L^(-2 beta_0) f_Q(Q) with L = r v_t in kpc km/s.
    let inv_r_a = 1.0 / req.r_a_kpc;
    let mut rho_aug = Vec::with_capacity(n);
    for i in 0..n {
        let r_safe = grid.r[i].max(1.0e-9);
        let fac = match req.anisotropy {
            AnisotropyModel::Isotropic => 1.0,
            AnisotropyModel::OsipkovMerritt => {
                let u = r_safe * inv_r_a;
                1.0 + u * u
            }
            AnisotropyModel::Cuddeford => {
                let u = r_safe * inv_r_a;
                let u2 = u * u;
                r_safe.powf(2.0 * beta_0_eff) * (1.0 + u2).powf(1.0 - beta_0_eff)
            }
        };
        rho_aug.push(fac * grid.rho[i]);
    }

    // Reverse grid so Psi increases monotonically from 0 (at r = r_t) to Psi_0 (at r = r_min).
    let psi_inc: Vec<f64> = grid.psi.iter().copied().rev().collect();
    let rho_inc: Vec<f64> = rho_aug.iter().copied().rev().collect();
    let r_dec: Vec<f64> = grid.r.iter().copied().rev().collect();

    // First and second derivatives of rho_Q(Psi) on the non-uniform Psi grid.
    let drho_dpsi = nonuniform_deriv(&psi_inc, &rho_inc);
    let mut d2rho_dpsi2 = nonuniform_deriv(&psi_inc, &drho_dpsi);
    if n >= 3 {
        // Guard boundary finite-difference artifacts at the two endpoints.
        d2rho_dpsi2[0] = d2rho_dpsi2[1];
        d2rho_dpsi2[n - 1] = d2rho_dpsi2[n - 2];
    }

    // Generalized Cuddeford (1991) Abel inversion for alpha = 1/2 - beta_0 in [0, 1]:
    //   rho_Q(Psi) = C(beta_0) * integral_0^Psi (Psi - Q)^(1/2 - beta_0) f_Q(Q) dQ
    //   For beta_0 = +0.5 (alpha = 0): f_Q(Q) = (1 / (2 pi^2)) * d(rho_Q)/dPsi |_{Q}
    //   For beta_0 = -0.5 (alpha = 1): f_Q(Q) = (1 / (2 pi^2)) * d^2(rho_Q)/dPsi^2 |_{Q}
    //   For beta_0 in (-0.5, 0.5) (alpha in (0, 1)):
    //     f_Q(Q) = P(beta_0) * [ drho_dPsi(0) / Q^alpha
    //                            + integral_0^Q d^2(rho_Q)/dPsi^2 / (Q - Psi)^alpha dPsi ]
    //   where P(beta_0) = 1 / [ 2^(3/2 - beta_0) * pi^(3/2) * Gamma(1 - beta_0) * Gamma(1/2 + beta_0) ].
    //   Using the singularity-free substitution Psi = Q * (1 - u^(1 / (1 - alpha))), u in [0, 1]:
    //     integral_0^Q rho''(Psi) / (Q - Psi)^alpha dPsi
    //       = (Q^(1 - alpha) / (1 - alpha)) * integral_0^1 rho''(Q * (1 - u^(1 / (1 - alpha)))) du
    let alpha = 0.5 - beta_0_eff;
    let one_minus_alpha = 1.0 - alpha;
    const N_QUAD: usize = 64;
    let prefactor = if alpha > 1.0e-3 && one_minus_alpha > 1.0e-3 {
        1.0 / (2.0_f64.powf(1.5 - beta_0_eff)
            * PI.powf(1.5)
            * gamma_fn(1.0 - beta_0_eff)
            * gamma_fn(0.5 + beta_0_eff))
    } else {
        0.0
    };
    let mut quad_nodes = [0.0_f64; N_QUAD + 1];
    let mut quad_weights = [0.0_f64; N_QUAD + 1];
    if alpha > 1.0e-3 && one_minus_alpha > 1.0e-3 {
        let exp_u = 1.0 / one_minus_alpha;
        let du = 1.0 / (N_QUAD as f64);
        for m in 0..=N_QUAD {
            let u = (m as f64) * du;
            quad_nodes[m] = (1.0 - u.powf(exp_u)).clamp(0.0, 1.0);
            let w = if m == 0 || m == N_QUAD { 0.5 } else { 1.0 };
            quad_weights[m] = w * du;
        }
    }

    let eval_f_q = |q: f64| -> f64 {
        if q <= 1.0e-18 {
            return 0.0;
        }
        if alpha <= 1.0e-3 {
            // Exact beta_0 -> +0.5 limit
            let d1 = interp_increasing(&psi_inc, &drho_dpsi, q);
            return d1 / (2.0 * PI * PI);
        }
        if one_minus_alpha <= 1.0e-3 {
            // Exact beta_0 -> -0.5 limit
            let d2 = interp_increasing(&psi_inc, &d2rho_dpsi2, q);
            return d2 / (2.0 * PI * PI);
        }
        let mut cursor = psi_inc.partition_point(|&v| v < q).clamp(1, psi_inc.len() - 1);
        let mut integral_u = 0.0;
        for m in 0..=N_QUAD {
            let psi_val = (q * quad_nodes[m]).clamp(0.0, q);
            let d2 = interp_increasing_cursor_down(&psi_inc, &d2rho_dpsi2, psi_val, &mut cursor);
            integral_u += quad_weights[m] * d2;
        }
        let integral = (q.powf(one_minus_alpha) / one_minus_alpha) * integral_u;
        let boundary = drho_dpsi[0] / q.powf(alpha).max(1.0e-18);
        prefactor * (integral + boundary)
    };

    let psi_max = psi_inc[n - 1].max(1.0e-12);

    // 1. Build dense internal f_Q(Q) lookup table on [0, Psi_max] for DF particle sampling.
    let n_table = 192usize;
    let mut q_grid = Vec::with_capacity(n_table);
    let mut f_q_grid = Vec::with_capacity(n_table);
    q_grid.push(0.0);
    f_q_grid.push(0.0);
    let q_lo_norm: f64 = 1.0e-4;
    let ln_lo = q_lo_norm.ln();
    for k in 1..n_table {
        let t = ((k - 1) as f64) / ((n_table - 2) as f64);
        let q_norm = (ln_lo * (1.0 - t)).exp().min(1.0);
        let q = q_norm * psi_max;
        let fq = eval_f_q(q);
        q_grid.push(q);
        // Keep non-finite values: run_pianistpy_toolkit rejects them instead of sampling a zeroed DF.
        f_q_grid.push(fq);
    }

    // 2. Sample 48 diagnostic points for API / UI plotting by interpolating the dense 192-point table.
    let n_df = 48usize;
    let mut points = Vec::with_capacity(n_df);
    let mut pos_count = 0usize;
    let ln_002 = 0.02_f64.ln();
    let ln_span = 0.96_f64.ln() - ln_002;
    let inv_n_df_m1 = 1.0 / ((n_df - 1) as f64);
    let mut q_cursor = 1usize;
    let mut psi_cursor = 1usize;

    for k in 0..n_df {
        // Sample Q from 0.02 * Psi_max to 0.96 * Psi_max on a log-spaced grid
        let t = (k as f64) * inv_n_df_m1;
        let q_norm = (ln_002 + t * ln_span).exp();
        let q = q_norm * psi_max;
        let f_q = interp_increasing_cursor_up(&q_grid, &f_q_grid, q, &mut q_cursor);
        let is_positive = f_q >= 0.0 && f_q.is_finite();
        if is_positive {
            pos_count += 1;
        }
        let log10_f_q = if f_q > 1.0e-30 && f_q.is_finite() {
            f_q.log10()
        } else {
            -30.0
        };
        let r_equiv = interp_increasing_cursor_up(&psi_inc, &r_dec, q, &mut psi_cursor);
        points.push(PianistpyDfPoint {
            q_kms2: if f_q.is_finite() { q } else { 0.0 },
            q_norm,
            f_q: if f_q.is_finite() { f_q } else { 0.0 },
            log10_f_q,
            r_equiv_kpc: r_equiv,
            is_positive,
        });
    }

    let df_positive_fraction = (pos_count as f64) / (n_df as f64);
    let df_non_negative = pos_count == n_df;
    DfTable {
        q_grid,
        f_q_grid,
        points,
        df_non_negative,
        df_positive_fraction,
    }
}

/// Compute projected surface density `Sigma(R)` and line-of-sight velocity dispersion `sigma_LOS(R)`.
fn compute_los_profile(grid: &HaloGrid, n_out: usize) -> Vec<PianistpyLosPoint> {
    let last = grid.r.len() - 1;
    let r_min = grid.r[0] * 1.5;
    let r_t = grid.r[last];
    let r_max = r_t * 0.92;
    let ln_min = r_min.ln();
    let d_ln = (r_max.ln() - ln_min) / ((n_out - 1).max(1) as f64);

    let mut out = Vec::with_capacity(n_out);
    let mut outer_cursor = 1usize;
    for i in 0..n_out {
        let r_proj = (ln_min + (i as f64) * d_ln).exp();

        // Hyperbolic substitution s = R * sinh(t), r = R * cosh(t), ds = r * dt.
        // Removes the 1/sqrt(r^2 - R^2) singularity AND logarithmically resolves the
        // inner cusp scale s ~ R up to r_t, preserving projected mass conservation.
        let ratio = (r_t / r_proj.max(1.0e-30)).max(1.0);
        let t_max = ratio.acosh();
        const N_S: usize = 64;
        let dt = t_max / (N_S as f64);
        let two_dt = 2.0 * dt;
        let mut surf = 0.0;
        let mut los_num = 0.0;

        if t_max > 0.0 {
            // Advance outer_cursor to r_proj once, then sweep inner cursor monotonically up to r_t
            let _ = bracket_increasing_cursor_up(&grid.r, r_proj, &mut outer_cursor);
            let mut cursor = outer_cursor;
            for j in 0..=N_S {
                let t = (j as f64) * dt;
                let cosh_t = t.cosh();
                let r = (r_proj * cosh_t).min(r_t);
                let (idx, frac) = bracket_increasing_cursor_up(&grid.r, r, &mut cursor);
                let rho = grid.rho[idx - 1] + frac * (grid.rho[idx] - grid.rho[idx - 1]);
                let sr = grid.sigma_r[idx - 1] + frac * (grid.sigma_r[idx] - grid.sigma_r[idx - 1]);
                let beta = grid.beta[idx - 1] + frac * (grid.beta[idx] - grid.beta[idx - 1]);
                let geom = (1.0 - beta / (cosh_t * cosh_t)).max(0.0);
                let w = if j == 0 || j == N_S { 0.5 } else { 1.0 };
                let ds_w = two_dt * w * r;
                let rho_ds = rho * ds_w;
                surf += rho_ds;
                los_num += geom * rho_ds * sr * sr;
            }
        }

        let sigma_los = if surf > 1.0e-30 && los_num > 0.0 {
            (los_num / surf).sqrt()
        } else {
            0.0
        };

        out.push(PianistpyLosPoint {
            r_proj_kpc: r_proj,
            sigma_surf_msun_kpc2: surf.max(0.0),
            sigma_los_kms: if sigma_los.is_finite() { sigma_los } else { 0.0 },
        });
    }
    out
}

/// Sample `n_particles` 6D phase-space initial conditions directly from the phase-space
/// distribution function `f(E, L) = L^(-2 beta_0) f_Q(Q)` and compute virial diagnostics.
fn sample_particles_and_virial(
    req: &PianistpyToolkitRequest,
    grid: &HaloGrid,
    df: &DfTable,
) -> (Vec<PianistpyParticle>, PianistpyVirialSummary) {
    let mut rng = SplitMix64::new(req.seed);
    let n_p = req.n_particles;
    let m_part = grid.m_total / (n_p as f64);
    let beta_0_eff = match req.anisotropy {
        AnisotropyModel::Cuddeford => req.beta_0,
        AnisotropyModel::Isotropic | AnisotropyModel::OsipkovMerritt => 0.0,
    };
    let w_power = 2.0 - 2.0 * beta_0_eff;
    let sin_power = 1.0 - 2.0 * beta_0_eff;

    // Build normalized cumulative mass CDF
    let inv_m_total = 1.0 / grid.m_total;
    let cdf: Vec<f64> = grid
        .m_enc
        .iter()
        .map(|&m| (m * inv_m_total).clamp(0.0, 1.0))
        .collect();

    let mut raw_pos = Vec::with_capacity(n_p);
    let mut raw_vel = Vec::with_capacity(n_p);
    let mut raw_r = Vec::with_capacity(n_p);

    const N_W_BINS: usize = 64;
    let mut w_vals = [0.0_f64; N_W_BINS + 1];
    let mut w_cdf = [0.0_f64; N_W_BINS + 1];

    // Precompute j^(2 - 2*beta_0) once across all particles (dw^w_power cancels in CDF normalization)
    let mut j_pow = [0.0_f64; N_W_BINS + 1];
    let is_iso_w = beta_0_eff.abs() < 1.0e-12;
    for (j, slot) in j_pow.iter_mut().enumerate().skip(1) {
        let jf = j as f64;
        *slot = if is_iso_w { jf * jf } else { jf.powf(w_power) };
    }
    let q_last = df.q_grid.len().saturating_sub(1);
    let inv_r_a2 = 1.0 / (req.r_a_kpc * req.r_a_kpc);
    const INV_N_W_BINS: f64 = 1.0 / (N_W_BINS as f64);
    let r_lo = grid.r[0];
    let r_hi = grid.r[grid.r.len() - 1] * 0.999;

    for _ in 0..n_p {
        // 1. Sample radius via inverse-CDF of M(<r)/M_tot
        let u_m = rng.next_f64() * 0.9995;
        let r_i = interp_increasing(&cdf, &grid.r, u_m).clamp(r_lo, r_hi);

        // 2. Isotropic spherical angles (sin_cos halves trig evaluations)
        let cos_th = 2.0 * rng.next_f64() - 1.0;
        let sin_th = (1.0 - cos_th * cos_th).max(0.0).sqrt();
        let phi_ang = 2.0 * PI * rng.next_f64();
        let (sin_phi, cos_phi) = phi_ang.sin_cos();

        let er = [sin_th * cos_phi, sin_th * sin_phi, cos_th];
        let eth = [cos_th * cos_phi, cos_th * sin_phi, -sin_th];
        let eph = [-sin_phi, cos_phi, 0.0];

        let x = r_i * er[0];
        let y = r_i * er[1];
        let z = r_i * er[2];

        // 3. Exact velocity sampling from f(E, L) = L^(-2 beta_0) f_Q(Q):
        //    In rescaled variables u_r = v_r, u_t = v_t * sqrt(kappa(r)), w = sqrt(u_r^2 + u_t^2),
        //    the conditional PDF factorizes as:
        //      p(w, eta, phi_v | r) ~ [w^(2 - 2 beta_0) f_Q(Psi(r) - w^2/2)] * [sin(eta)^(1 - 2 beta_0)] * 1
        let psi_i = interp_increasing(&grid.r, &grid.psi, r_i).max(0.0);
        let w_max = (2.0 * psi_i).max(1.0e-12).sqrt();
        let kappa = match req.anisotropy {
            AnisotropyModel::Isotropic => 1.0,
            AnisotropyModel::OsipkovMerritt | AnisotropyModel::Cuddeford => {
                1.0 + r_i * r_i * inv_r_a2
            }
        };

        let dw = w_max * INV_N_W_BINS;
        w_vals[0] = 0.0;
        w_cdf[0] = 0.0;
        let mut q_cursor = df.q_grid.partition_point(|&v| v < psi_i).clamp(1, q_last);
        let mut prev_pdf = 0.0;
        for j in 1..=N_W_BINS {
            let wj = (j as f64) * dw;
            w_vals[j] = wj;
            let qj = (psi_i - 0.5 * wj * wj).max(0.0);
            let fq = interp_increasing_cursor_down(&df.q_grid, &df.f_q_grid, qj, &mut q_cursor)
                .max(0.0);
            let pdf = j_pow[j] * fq;
            w_cdf[j] = w_cdf[j - 1] + 0.5 * (prev_pdf + pdf);
            prev_pdf = pdf;
        }
        let w_total = w_cdf[N_W_BINS];
        let dw_scale = if is_iso_w {
            dw * dw * dw
        } else {
            dw.powf(w_power + 1.0)
        };

        let (vr, vth, vph) = if w_total * dw_scale > 1.0e-30 && w_total.is_finite() {
            // Exact inverse-CDF draw for rescaled speed w in [0, w_max]
            let target = rng.next_f64() * w_total;
            let w_draw = interp_increasing(&w_cdf, &w_vals, target).clamp(0.0, 0.9999 * w_max);

            // Exact draw for polar angle eta in [0, pi] with PDF ~ sin(eta)^(1 - 2 beta_0)
            let (cos_eta, sin_eta) = if is_iso_w {
                let c = 2.0 * rng.next_f64() - 1.0;
                (c, (1.0 - c * c).max(0.0).sqrt())
            } else {
                let mut chosen = 0.5 * PI;
                for _ in 0..64 {
                    let eta = PI * rng.next_f64();
                    let s = eta.sin().max(0.0);
                    if rng.next_f64() <= s.powf(sin_power) {
                        chosen = eta;
                        break;
                    }
                }
                let (s_c, c_c) = chosen.sin_cos();
                (c_c, s_c.max(0.0))
            };

            let phi_v = 2.0 * PI * rng.next_f64();
            let (sin_pv, cos_pv) = phi_v.sin_cos();
            let vr_s = w_draw * cos_eta;
            let vt_s = (w_draw * sin_eta) / kappa.sqrt();
            (vr_s, vt_s * cos_pv, vt_s * sin_pv)
        } else {
            // Fallback only for unphysical models where f_Q <= 0 everywhere at this radius
            let sr = interp_increasing(&grid.r, &grid.sigma_r, r_i);
            let st = interp_increasing(&grid.r, &grid.sigma_t, r_i);
            let v_cap = 0.995 * w_max;
            let mut out = (0.0, 0.0, 0.0);
            for _ in 0..32 {
                let cvr = sr * rng.next_normal();
                let cvth = st * rng.next_normal();
                let cvph = st * rng.next_normal();
                if cvr * cvr + cvth * cvth + cvph * cvph < v_cap * v_cap {
                    out = (cvr, cvth, cvph);
                    break;
                }
            }
            out
        };

        let vx = vr * er[0] + vth * eth[0] + vph * eph[0];
        let vy = vr * er[1] + vth * eth[1] + vph * eph[1];
        let vz = vr * er[2] + vth * eth[2] + vph * eph[2];

        raw_pos.push([x, y, z]);
        raw_vel.push([vx, vy, vz]);
        raw_r.push(r_i);
    }

    // Center-of-mass velocity zeroing (removes O(1/sqrt(N)) net drift while preserving equilibrium)
    let mut vcm = [0.0; 3];
    for v in &raw_vel {
        vcm[0] += v[0];
        vcm[1] += v[1];
        vcm[2] += v[2];
    }
    for c in &mut vcm {
        *c /= n_p as f64;
    }
    for v in &mut raw_vel {
        v[0] -= vcm[0];
        v[1] -= vcm[1];
        v[2] -= vcm[2];
    }

    // Compute exact spherical-shell potential energy W = -sum_i G m_part * M_enc(<r_i) / r_i
    // and kinetic energy T = 0.5 * sum_i m_part * v_i^2 (no artificial virial rescaling).
    let mut sorted_r = raw_r;
    sorted_r.sort_unstable_by(f64::total_cmp);

    let mut w_sum = 0.0;
    for (rank, &ri) in sorted_r.iter().enumerate() {
        w_sum += (rank as f64 + 0.5) / ri.max(1.0e-9);
    }
    let w_total = -(G_KPC_KMS2_MSUN * m_part * m_part) * w_sum;

    // Assemble final particle list and final diagnostics
    let mut particles = Vec::with_capacity(n_p);
    let mut sum_v2 = 0.0;
    let mut bound_count = 0usize;
    let mut sum_vr2 = 0.0;
    let mut sum_vt2 = 0.0;

    for i in 0..n_p {
        let [x, y, z] = raw_pos[i];
        let [vx, vy, vz] = raw_vel[i];
        let r = (x * x + y * y + z * z).sqrt().max(1.0e-9);
        let v2 = vx * vx + vy * vy + vz * vz;
        let vr = (x * vx + y * vy + z * vz) / r;
        let vt2 = (v2 - vr * vr).max(0.0);
        let vt = vt2.sqrt();
        let phi_i = interp_increasing(&grid.r, &grid.phi, r);
        let energy = phi_i + 0.5 * v2;
        if energy < grid.phi_trunc {
            bound_count += 1;
        }
        let lx = y * vz - z * vy;
        let ly = z * vx - x * vz;
        let lz = x * vy - y * vx;
        let l_mag = (lx * lx + ly * ly + lz * lz).sqrt();

        sum_v2 += v2;
        sum_vr2 += vr * vr;
        sum_vt2 += vt2;

        particles.push(PianistpyParticle {
            id: i,
            x_kpc: x,
            y_kpc: y,
            z_kpc: z,
            r_kpc: r,
            vx_kms: vx,
            vy_kms: vy,
            vz_kms: vz,
            v_r_kms: vr,
            v_t_kms: vt,
            energy_kms2: energy,
            l_kpc_kms: l_mag,
            mass_msun: m_part,
        });
    }
    let t_final = 0.5 * m_part * sum_v2;

    let virial_ratio = if w_total.abs() > 1.0e-30 {
        (2.0 * t_final) / w_total.abs()
    } else {
        1.0
    };
    let virial_deviation_pct = (virial_ratio - 1.0).abs() * 100.0;
    let bound_fraction = (bound_count as f64) / (n_p as f64);
    let mean_vr2 = sum_vr2 / (n_p as f64);
    let mean_vt2 = sum_vt2 / (n_p as f64);
    let empirical_beta_global = if mean_vr2 > 1.0e-20 {
        (1.0 - mean_vt2 / (2.0 * mean_vr2)).clamp(-5.0, 1.0)
    } else {
        0.0
    };
    let empirical_sigma_1d_kms = ((mean_vr2 + mean_vt2) / 3.0).max(0.0).sqrt();

    // Half-mass radius & circular velocity peak
    let r_half_kpc = interp_increasing(&cdf, &grid.r, 0.5);
    let mut v_max_kms = 0.0;
    let mut r_vmax_kpc = grid.r[0];
    for i in 0..grid.r.len() {
        let vc = (G_KPC_KMS2_MSUN * grid.m_enc[i] / grid.r[i]).max(0.0).sqrt();
        if vc > v_max_kms {
            v_max_kms = vc;
            r_vmax_kpc = grid.r[i];
        }
    }

    let summary = PianistpyVirialSummary {
        total_mass_msun: grid.m_total,
        particle_mass_msun: m_part,
        r_half_kpc,
        v_max_kms,
        r_vmax_kpc,
        phi_center_kms2: grid.phi[0],
        phi_trunc_kms2: grid.phi_trunc,
        kinetic_energy_msun_kms2: t_final,
        potential_energy_msun_kms2: w_total,
        virial_ratio_2t_over_w: virial_ratio,
        virial_deviation_pct,
        bound_fraction,
        empirical_beta_global,
        empirical_sigma_1d_kms,
        df_non_negative: df.df_non_negative,
        df_positive_fraction: df.df_positive_fraction,
    };

    (particles, summary)
}

fn generate_pianistpy_script(req: &PianistpyToolkitRequest) -> String {
    let profile_name = req.profile.as_str();
    let aniso_name = req.anisotropy.as_str();
    let safe_preset = if req.preset_id.is_empty() {
        "custom".to_string()
    } else {
        req.preset_id.clone()
    };
    format!(
        r#"#!/usr/bin/env python3
"""Anisotropic spherical halo N-body ICs, exported by HaloSight PIANISTpy Studio.

With `pianistpy` installed (pip install pianistpy; Python >= 3.11) the model is solved
and sampled by upstream PIANISTpy (Chiang, van den Bosch & Schive 2026, arXiv:2610.28758),
which truncates the distribution function in phase space at r_t. Its particles therefore
differ from the in-app native solver, whose truncation is a radial density taper, and
SMOOTH_TRUNCATION is ignored. Any upstream error stops the script.

Without pianistpy the script falls back to a NumPy Eddington/Osipkov-Merritt/Cuddeford
DF sampler with the native radial taper. The last line printed names the engine used.
"""
import csv
import math
from pathlib import Path
import numpy as np

# Halo & anisotropy configuration
PRESET_ID = "{preset}"
PROFILE = "{profile}"          # nfw | hernquist | dehnen | plummer
MASS_MSUN = {mass:.6e}
R_S_KPC = {rs:.6}
DEHNEN_GAMMA = {gamma:.4}
ANISOTROPY = "{aniso}"         # isotropic | osipkov_merritt | cuddeford
R_A_KPC = {ra:.6}
BETA_0 = {b0:.4}
R_T_KPC = {rt:.6}
SMOOTH_TRUNCATION = {smooth}
N_PARTICLES = {npart}
SEED = {seed}
OUTPUT_CSV = Path(f"pianistpy_{{PRESET_ID}}_ic.csv")
G_KPC_KMS2_MSUN = 4.3009172706e-6


def raw_density(r: np.ndarray) -> np.ndarray:
    x = np.maximum(r / R_S_KPC, 1e-8)
    if PROFILE == "nfw":
        c_ref = 10.0
        f_c = math.log(1.0 + c_ref) - c_ref / (1.0 + c_ref)
        rho_0 = MASS_MSUN / (4.0 * math.pi * R_S_KPC**3 * f_c)
        return rho_0 / (x * (1.0 + x) ** 2)
    if PROFILE == "hernquist":
        return (MASS_MSUN / (2.0 * math.pi * R_S_KPC**3)) / (x * (1.0 + x) ** 3)
    if PROFILE == "dehnen":
        g = float(np.clip(DEHNEN_GAMMA, 0.0, 2.5))
        return ((3.0 - g) * MASS_MSUN / (4.0 * math.pi * R_S_KPC**3)) / (
            x**g * (1.0 + x) ** (4.0 - g)
        )
    if PROFILE == "plummer":
        return (3.0 * MASS_MSUN / (4.0 * math.pi * R_S_KPC**3)) * (1.0 + x**2) ** (-2.5)
    raise ValueError(f"Unsupported profile: {{PROFILE}}")


def truncated_density(r: np.ndarray) -> np.ndarray:
    rho = raw_density(r)
    if not SMOOTH_TRUNCATION:
        return np.where(r < R_T_KPC, rho, 0.0)
    u = np.clip(r / R_T_KPC, 0.0, 1.0)
    taper = (np.maximum(np.cos(0.5 * math.pi * u), 0.0) ** 2) * np.exp(-0.5 * u**2)
    return np.where(r < R_T_KPC, rho * taper, 0.0)


def sample_with_pianistpy() -> tuple[np.ndarray, np.ndarray, np.ndarray] | None:
    """Solve and sample with upstream PIANISTpy; None only when it is not installed."""
    try:
        import pianistpy as pp
    except ImportError as exc:
        print(f"pianistpy not installed ({{exc}}); using the NumPy DF fallback.")
        print("Install with: pip install pianistpy  (Python >= 3.11)")
        return None

    if PROFILE == "nfw":
        profile = pp.DoublePowerLaw.nfw()
    elif PROFILE == "hernquist":
        profile = pp.DoublePowerLaw.hernquist()
    elif PROFILE == "plummer":
        profile = pp.DoublePowerLaw.plummer()
    else:
        profile = pp.DoublePowerLaw(rho_alpha=1.0, rho_beta=4.0, rho_gamma=DEHNEN_GAMMA)
    if ANISOTROPY == "isotropic":
        anisotropy = pp.Anisotropy()
    else:
        beta_c = BETA_0 if ANISOTROPY == "cuddeford" else 0.0
        anisotropy = pp.Anisotropy(beta_c=beta_c, r_a=R_A_KPC / R_S_KPC, kind="I")
    model = pp.solve(pp.Component(profile, anisotropy), pp.Truncation(r_t=R_T_KPC / R_S_KPC))
    particles = pp.Sampler(model).sample(N_PARTICLES, seed=SEED)

    # Internal units: G = r_0 = 1 and Psi(0) = 1. MASS_MSUN is the untruncated profile mass
    # (NFW: inside 10 r_s), the same normalisation as the HaloSight native solver.
    m_ref = float(profile.mass(10.0)) if PROFILE == "nfw" else float(profile.mass_total)
    m_unit = MASS_MSUN / m_ref
    v_unit = math.sqrt(G_KPC_KMS2_MSUN * m_unit / R_S_KPC)
    print(f"PIANISTpy {{pp.__version__}} solved the model (validation tier {{model.validation.tier}})")
    return (
        np.asarray(particles.position, dtype=float) * R_S_KPC,
        np.asarray(particles.velocity, dtype=float) * v_unit,
        np.asarray(particles.mass, dtype=float) * m_unit,
    )


def sample_df_equilibrium() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Self-consistent spherical Eddington/Osipkov-Merritt/Cuddeford DF sampler."""
    r = np.geomspace(max(R_S_KPC * 2e-3, 1e-6), R_T_KPC, 384)
    rho = truncated_density(r)
    m_enc = np.zeros_like(r)
    slope = float(np.clip(-math.log(rho[1] / max(rho[0], 1e-30)) / math.log(r[1] / r[0]), 0.0, 2.7))
    m_enc[0] = 4.0 * math.pi * rho[0] * r[0] ** 3 / max(3.0 - slope, 0.25)
    for i in range(1, len(r)):
        m_enc[i] = m_enc[i - 1] + 0.5 * 4.0 * math.pi * (
            r[i - 1] ** 2 * rho[i - 1] + r[i] ** 2 * rho[i]
        ) * (r[i] - r[i - 1])
    m_total = float(m_enc[-1])

    outer = np.zeros_like(r)
    for i in range(len(r) - 2, -1, -1):
        outer[i] = outer[i + 1] + 0.5 * 4.0 * math.pi * (
            r[i] * rho[i] + r[i + 1] * rho[i + 1]
        ) * (r[i + 1] - r[i])
    phi = -G_KPC_KMS2_MSUN * (m_enc / r + outer)
    psi = np.maximum(phi[-1] - phi, 0.0)

    beta0 = BETA_0 if ANISOTROPY == "cuddeford" else 0.0
    if ANISOTROPY == "isotropic":
        rho_aug = rho
    elif ANISOTROPY == "osipkov_merritt":
        rho_aug = (1.0 + (r / R_A_KPC) ** 2) * rho
    else:
        rho_aug = (r ** (2.0 * beta0)) * ((1.0 + (r / R_A_KPC) ** 2) ** (1.0 - beta0)) * rho

    psi_inc = psi[::-1]
    rho_inc = rho_aug[::-1]
    drho = np.gradient(rho_inc, psi_inc, edge_order=1)
    d2rho = np.gradient(drho, psi_inc, edge_order=1)
    d2rho[0], d2rho[-1] = d2rho[1], d2rho[-2]

    alpha = 0.5 - beta0
    q_grid = np.concatenate([[0.0], np.geomspace(1e-4, 1.0, 191) * psi_inc[-1]])
    f_q = np.zeros_like(q_grid)
    pref = 1.0 / (
        (2.0 ** (1.5 - beta0))
        * (math.pi ** 1.5)
        * math.gamma(1.0 - beta0)
        * math.gamma(0.5 + beta0)
    ) if (1e-3 < alpha < 1.0 - 1e-3) else 1.0 / (2.0 * math.pi**2)
    u_quad = np.linspace(0.0, 1.0, 65)
    trapezoid = np.trapezoid if hasattr(np, "trapezoid") else np.trapz  # np.trapz is gone in NumPy >= 2.4
    for idx, q in enumerate(q_grid[1:], start=1):
        if alpha <= 1e-3:
            f_q[idx] = float(np.interp(q, psi_inc, drho)) / (2.0 * math.pi**2)
        elif 1.0 - alpha <= 1e-3:
            f_q[idx] = float(np.interp(q, psi_inc, d2rho)) / (2.0 * math.pi**2)
        else:
            one_m_a = 1.0 - alpha
            psi_vals = q * (1.0 - u_quad ** (1.0 / one_m_a))
            d2_vals = np.interp(psi_vals, psi_inc, d2rho)
            integ = (q**one_m_a / one_m_a) * float(trapezoid(d2_vals, u_quad))
            f_q[idx] = pref * (integ + drho[0] / (q**alpha))
    f_q = np.maximum(f_q, 0.0)

    rng = np.random.default_rng(SEED)
    cdf = m_enc / m_total
    r_p = np.interp(rng.uniform(0.0, 0.9995, N_PARTICLES), cdf, r)
    cos_th = rng.uniform(-1.0, 1.0, N_PARTICLES)
    sin_th = np.sqrt(np.maximum(0.0, 1.0 - cos_th**2))
    phi_ang = rng.uniform(0.0, 2.0 * math.pi, N_PARTICLES)

    pos = np.column_stack([r_p * sin_th * np.cos(phi_ang), r_p * sin_th * np.sin(phi_ang), r_p * cos_th])
    vel = np.zeros_like(pos)
    w_pow = 2.0 - 2.0 * beta0
    sin_pow = 1.0 - 2.0 * beta0

    for i in range(N_PARTICLES):
        psi_i = float(np.interp(r_p[i], r, psi))
        w_max = math.sqrt(max(2.0 * psi_i, 1e-12))
        w_arr = np.linspace(0.0, w_max, 65)
        pdf = (w_arr**w_pow) * np.interp(np.maximum(psi_i - 0.5 * w_arr**2, 0.0), q_grid, f_q)
        w_cdf = np.concatenate([[0.0], np.cumsum(0.5 * (pdf[:-1] + pdf[1:]) * np.diff(w_arr))])
        w_draw = float(np.interp(rng.uniform(0.0, max(w_cdf[-1], 1e-30)), w_cdf, w_arr)) if w_cdf[-1] > 0 else 0.0
        if abs(beta0) < 1e-12:
            cos_e = rng.uniform(-1.0, 1.0)
            sin_e = math.sqrt(max(0.0, 1.0 - cos_e**2))
        else:
            eta = 0.5 * math.pi
            for _ in range(64):
                cand = rng.uniform(0.0, math.pi)
                if rng.uniform(0.0, 1.0) <= (math.sin(cand) ** sin_pow):
                    eta = cand
                    break
            cos_e, sin_e = math.cos(eta), math.sin(eta)
        kappa = 1.0 if ANISOTROPY == "isotropic" else (1.0 + (r_p[i] / R_A_KPC) ** 2)
        vr = w_draw * cos_e
        vt = (w_draw * sin_e) / math.sqrt(kappa)
        phiv = rng.uniform(0.0, 2.0 * math.pi)
        vth, vph = vt * math.cos(phiv), vt * math.sin(phiv)
        er = np.array([sin_th[i] * math.cos(phi_ang[i]), sin_th[i] * math.sin(phi_ang[i]), cos_th[i]])
        eth = np.array([cos_th[i] * math.cos(phi_ang[i]), cos_th[i] * math.sin(phi_ang[i]), -sin_th[i]])
        eph = np.array([-math.sin(phi_ang[i]), math.cos(phi_ang[i]), 0.0])
        vel[i] = vr * er + vth * eth + vph * eph

    vel -= vel.mean(axis=0)
    masses = np.full(N_PARTICLES, m_total / N_PARTICLES, dtype=float)
    return pos, vel, masses


def main() -> None:
    res = sample_with_pianistpy()
    engine = "pianistpy"
    if res is None:
        pos, vel, masses = sample_df_equilibrium()
        engine = "numpy-fallback"
    else:
        pos, vel, masses = res

    r_mag = np.linalg.norm(pos, axis=1)
    order = np.argsort(r_mag)
    w_pot = -np.sum(
        G_KPC_KMS2_MSUN * masses[order] * ((np.arange(len(order)) + 0.5) * masses[order]) / np.maximum(r_mag[order], 1e-9)
    )
    t_kin = 0.5 * float(np.sum(masses * np.sum(vel**2, axis=1)))
    virial = (2.0 * t_kin) / abs(w_pot) if abs(w_pot) > 0 else 1.0

    with OUTPUT_CSV.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(["id", "x_kpc", "y_kpc", "z_kpc", "vx_kms", "vy_kms", "vz_kms", "mass_msun"])
        for idx in range(len(masses)):
            writer.writerow([
                idx,
                f"{{pos[idx, 0]:.6f}}",
                f"{{pos[idx, 1]:.6f}}",
                f"{{pos[idx, 2]:.6f}}",
                f"{{vel[idx, 0]:.4f}}",
                f"{{vel[idx, 1]:.4f}}",
                f"{{vel[idx, 2]:.4f}}",
                f"{{masses[idx]:.6e}}",
            ])
    print(f"Wrote {{len(masses)}} {{PROFILE}} ({{ANISOTROPY}}) particles to {{OUTPUT_CSV}} (engine={{engine}}, 2T/|W| = {{virial:.3f}}, M = {{float(np.sum(masses)):.4e}} Msun)")


if __name__ == "__main__":
    main()
"#,
        preset = safe_preset,
        profile = profile_name,
        mass = req.mass_msun,
        rs = req.r_s_kpc,
        gamma = req.dehnen_gamma,
        aniso = aniso_name,
        ra = req.r_a_kpc,
        b0 = req.beta_0,
        rt = req.r_t_kpc,
        smooth = if req.smooth_truncation { "True" } else { "False" },
        npart = req.n_particles,
        seed = req.seed,
    )
}

fn pianistpy_bibtex() -> String {
    r#"@article{Chiang2026PIANISTpy,
  author        = {Chiang, Barry T. and van den Bosch, Frank C. and Schive, Hsi-Yu},
  title         = {{PIANISTpy}: A JAX-based Python package for velocity-anisotropic astrophysical equilibrium models},
  journal       = {arXiv e-prints},
  year          = {2026},
  eprint        = {2610.28758},
  archivePrefix = {arXiv},
  doi           = {10.48550/arXiv.2610.28758},
  url           = {https://github.com/barrytchiang/PIANISTpy}
}

@book{BinneyTremaine2008,
  author    = {Binney, James and Tremaine, Scott},
  title     = {Galactic Dynamics: Second Edition},
  publisher = {Princeton University Press},
  year      = {2008}
}

@article{Cuddeford1991,
  author  = {Cuddeford, Phil},
  title   = {An analytic inversion for anisotropic spherical galaxies},
  journal = {MNRAS},
  year    = {1991},
  volume  = {253},
  pages   = {414--426},
  doi     = {10.1093/mnras/253.3.414}
}"#
    .to_string()
}

/// Run the native Rust Dual-Engine PIANISTpy spherical anisotropic halo & N-body IC solver.
pub fn run_pianistpy_toolkit(
    req: &PianistpyToolkitRequest,
) -> Result<PianistpyToolkitResult, String> {
    let t0 = Instant::now();
    validate_request(req)?;

    let grid = build_halo_grid(req);
    let df = compute_df_profile(req, &grid);
    // No silent clamping: a negative f(Q) means no equilibrium exists for these inputs.
    if let Some(k) = df.f_q_grid.iter().position(|&f| f < 0.0 || !f.is_finite()) {
        let q_max = df.q_grid.last().copied().unwrap_or(1.0).max(1.0e-300);
        return Err(format!(
            "unphysical model: the distribution function f(Q) is negative at Q / Psi_0 = {:.3}; \
             no equilibrium exists (raise r_a, lower beta_0, or use the smooth taper)",
            df.q_grid[k] / q_max
        ));
    }
    let los_profile = compute_los_profile(&grid, req.n_radial);
    let (particles, virial) = sample_particles_and_virial(req, &grid, &df);
    let df_profile = df.points;

    // Downsample high-res internal grid to requested `req.n_radial` log-spaced points
    let mut radial_profile = Vec::with_capacity(req.n_radial);
    let r_min = grid.r[0];
    let r_max = grid.r[grid.r.len() - 1] * 0.995;
    let ln_min = r_min.ln();
    let ln_max = r_max.ln();

    for i in 0..req.n_radial {
        let frac = (i as f64) / ((req.n_radial - 1).max(1) as f64);
        let ri = (ln_min + frac * (ln_max - ln_min)).exp();
        let rho_i = interp_increasing(&grid.r, &grid.rho, ri);
        let rho_raw_i = interp_increasing(&grid.r, &grid.rho_raw, ri);
        let m_i = interp_increasing(&grid.r, &grid.m_enc, ri);
        let phi_i = interp_increasing(&grid.r, &grid.phi, ri);
        let psi_i = interp_increasing(&grid.r, &grid.psi, ri);
        let beta_i = interp_increasing(&grid.r, &grid.beta, ri);
        let sr_i = interp_increasing(&grid.r, &grid.sigma_r, ri);
        let st_i = interp_increasing(&grid.r, &grid.sigma_t, ri);
        let vc_i = (G_KPC_KMS2_MSUN * m_i / ri).max(0.0).sqrt();
        let vesc_i = (2.0 * psi_i).max(0.0).sqrt();
        let s3d_i = (sr_i * sr_i + 2.0 * st_i * st_i).max(0.0).sqrt();

        radial_profile.push(PianistpyRadialPoint {
            r_kpc: ri,
            rho_msun_kpc3: rho_i,
            rho_untruncated_msun_kpc3: rho_raw_i,
            m_enc_msun: m_i,
            phi_kms2: phi_i,
            psi_kms2: psi_i,
            v_circ_kms: vc_i,
            v_esc_kms: vesc_i,
            beta: beta_i,
            sigma_r_kms: sr_i,
            sigma_t_kms: st_i,
            sigma_3d_kms: s3d_i,
        });
    }

    Ok(PianistpyToolkitResult {
        preset_id: req.preset_id.clone(),
        profile: req.profile,
        anisotropy: req.anisotropy,
        mass_msun: req.mass_msun,
        r_s_kpc: req.r_s_kpc,
        dehnen_gamma: req.dehnen_gamma,
        r_a_kpc: req.r_a_kpc,
        beta_0: req.beta_0,
        r_t_kpc: req.r_t_kpc,
        smooth_truncation: req.smooth_truncation,
        n_particles: req.n_particles,
        seed: req.seed,
        virial,
        radial_profile,
        los_profile,
        df_profile,
        particles,
        run_pianistpy_py: generate_pianistpy_script(req),
        bibtex: pianistpy_bibtex(),
        presets: pianistpy_presets(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

/// Probe optional local Python/JAX `pianistpy` installation using a bounded-timeout subprocess.
pub fn detect_local_pianistpy_bridge() -> PianistpyBridgeStatus {
    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((ts, ref cached)) = *guard {
            if ts.elapsed() < BRIDGE_CACHE_TTL {
                return cached.clone();
            }
        }
    }

    let mut status = PianistpyBridgeStatus {
        native_engine: "HaloSight Native Rust PIANISTpy Solver (Eddington/OM/Cuddeford + Jeans + Seeded IC)".to_string(),
        native_available: true,
        python_version: None,
        pianistpy_available: false,
        pianistpy_version: None,
        jax_available: false,
        jax_version: None,
        scipy_available: false,
        scipy_version: None,
        external_bridge_ready: false,
        install_command: "pip install pianistpy  # Python >= 3.11; pulls jax < 0.10.2".to_string(),
    };

    let probe_script = r#"import json, sys
out = {"py": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}"}
for mod in ("pianistpy", "jax", "scipy"):
    try:
        m = __import__(mod)
        out[mod] = str(getattr(m, "__version__", "installed"))
    except Exception:
        out[mod] = None
print(json.dumps(out))"#;

    for bin in ["python3", "python"] {
        let mut cmd = Command::new(bin);
        cmd.arg("-c").arg(probe_script);
        if let Ok(output) = crate::subprocess_probe::run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDERR_BYTES,
        ) {
            if output.status.success() {
                if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&output.stdout) {
                    status.python_version = v.get("py").and_then(|x| x.as_str()).map(String::from);
                    if let Some(pv) = v.get("pianistpy").and_then(|x| x.as_str()) {
                        status.pianistpy_available = true;
                        status.pianistpy_version = Some(pv.to_string());
                    }
                    if let Some(jv) = v.get("jax").and_then(|x| x.as_str()) {
                        status.jax_available = true;
                        status.jax_version = Some(jv.to_string());
                    }
                    if let Some(sv) = v.get("scipy").and_then(|x| x.as_str()) {
                        status.scipy_available = true;
                        status.scipy_version = Some(sv.to_string());
                    }
                    status.external_bridge_ready = status.pianistpy_available && status.jax_available;
                    break;
                }
            }
        }
    }

    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), status.clone()));
    }
    status
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_mw_nfw_om_produces_finite_virial_equilibrium() {
        let req = PianistpyToolkitRequest::default();
        let res = run_pianistpy_toolkit(&req).expect("default pianistpy run should succeed");
        assert_eq!(res.profile, HaloProfileKind::Nfw);
        assert_eq!(res.anisotropy, AnisotropyModel::OsipkovMerritt);
        assert_eq!(res.radial_profile.len(), req.n_radial);
        assert_eq!(res.los_profile.len(), req.n_radial);
        assert_eq!(res.particles.len(), req.n_particles);
        assert!(!res.df_profile.is_empty());

        // Virial ratio 2T/|W| should be close to 1.0
        assert!(
            res.virial.virial_ratio_2t_over_w > 0.80 && res.virial.virial_ratio_2t_over_w < 1.25,
            "virial ratio 2T/|W| out of equilibrium range: {}",
            res.virial.virial_ratio_2t_over_w
        );
        assert!(
            res.virial.bound_fraction > 0.95,
            "expected >95% bound particles, got {}",
            res.virial.bound_fraction
        );

        // Osipkov-Merritt anisotropy must increase monotonically with radius
        let first_beta = res.radial_profile.first().unwrap().beta;
        let last_beta = res.radial_profile.last().unwrap().beta;
        assert!(first_beta < 0.05 && last_beta > 0.95);

        // Zero NaN/Inf across all outputs
        for p in &res.radial_profile {
            assert!(p.r_kpc.is_finite() && p.rho_msun_kpc3.is_finite() && p.sigma_r_kms.is_finite());
            assert!(p.sigma_t_kms.is_finite() && p.phi_kms2.is_finite() && p.beta.is_finite());
        }
        for lp in &res.los_profile {
            assert!(lp.r_proj_kpc.is_finite() && lp.sigma_surf_msun_kpc2.is_finite() && lp.sigma_los_kms.is_finite());
        }
    }

    #[test]
    fn all_four_presets_and_profiles_succeed_and_are_deterministic() {
        for preset in pianistpy_presets() {
            let r1 = run_pianistpy_toolkit(&preset.request)
                .unwrap_or_else(|e| panic!("preset {} failed: {e}", preset.id));
            let r2 = run_pianistpy_toolkit(&preset.request).unwrap();
            assert_eq!(r1.particles.len(), r2.particles.len());
            assert_eq!(r1.particles[0].x_kpc, r2.particles[0].x_kpc);
            assert_eq!(r1.particles[0].vx_kms, r2.particles[0].vx_kms);
            assert!(r1.virial.virial_ratio_2t_over_w > 0.75 && r1.virial.virial_ratio_2t_over_w < 1.30);
        }
    }

    #[test]
    fn isotropic_model_has_equal_radial_and_tangential_dispersion() {
        let req = PianistpyToolkitRequest {
            profile: HaloProfileKind::Hernquist,
            anisotropy: AnisotropyModel::Isotropic,
            ..PianistpyToolkitRequest::default()
        };
        let res = run_pianistpy_toolkit(&req).unwrap();
        for p in &res.radial_profile {
            assert!(p.beta.abs() < 1.0e-12);
            assert!((p.sigma_r_kms - p.sigma_t_kms).abs() < 1.0e-9);
        }
    }

    #[test]
    fn rejects_invalid_and_non_finite_inputs() {
        let bad_cases = [
            PianistpyToolkitRequest {
                mass_msun: f64::NAN,
                ..Default::default()
            },
            PianistpyToolkitRequest {
                r_s_kpc: -1.0,
                ..Default::default()
            },
            PianistpyToolkitRequest {
                r_t_kpc: 10.0, // <= 1.5 * r_s_kpc (16.0)
                ..Default::default()
            },
            PianistpyToolkitRequest {
                beta_0: 0.9,
                ..Default::default()
            },
            PianistpyToolkitRequest {
                dehnen_gamma: 3.1,
                ..Default::default()
            },
            PianistpyToolkitRequest {
                n_particles: 10,
                ..Default::default()
            },
            PianistpyToolkitRequest {
                preset_id: "bad\"\"\"\nimport os".to_string(),
                ..Default::default()
            },
        ];
        for bad in &bad_cases {
            assert!(run_pianistpy_toolkit(bad).is_err());
        }
    }

    #[test]
    fn bridge_status_reports_native_available() {
        let status = detect_local_pianistpy_bridge();
        assert!(status.native_available);
        assert!(status.install_command.starts_with("pip install pianistpy"));
    }

    #[test]
    fn cuddeford_full_inversion_handles_nonzero_and_boundary_beta0() {
        // Test radial Cuddeford (beta_0 = +0.25), tangential (beta_0 = -0.30),
        // and the exact analytic boundary limits beta_0 = +0.5 and -0.5.
        for (profile, gamma, b0) in [
            (HaloProfileKind::Dehnen, 1.5, 0.25),
            (HaloProfileKind::Plummer, 1.0, -0.30),
            (HaloProfileKind::Dehnen, 1.5, 0.5),
            (HaloProfileKind::Plummer, 1.0, -0.5),
        ] {
            let req = PianistpyToolkitRequest {
                profile,
                dehnen_gamma: gamma,
                anisotropy: AnisotropyModel::Cuddeford,
                beta_0: b0,
                n_particles: 800,
                ..PianistpyToolkitRequest::default()
            };
            let res = run_pianistpy_toolkit(&req)
                .unwrap_or_else(|e| panic!("Cuddeford beta_0={b0} failed: {e}"));
            assert!(
                res.virial.df_positive_fraction >= 0.90,
                "expected mostly non-negative Cuddeford DF for beta_0={b0}, got {}",
                res.virial.df_positive_fraction
            );
            assert!(
                res.virial.virial_ratio_2t_over_w > 0.75 && res.virial.virial_ratio_2t_over_w < 1.30,
                "natural DF virial ratio out of range for beta_0={b0}: {}",
                res.virial.virial_ratio_2t_over_w
            );
            assert!(
                res.virial.bound_fraction > 0.98,
                "expected >98% bound particles for beta_0={b0}, got {}",
                res.virial.bound_fraction
            );
        }

        // Changing beta_0 on the same halo must change the Cuddeford DF f_Q(Q)
        let req_iso = PianistpyToolkitRequest {
            profile: HaloProfileKind::Dehnen,
            dehnen_gamma: 1.5,
            anisotropy: AnisotropyModel::Cuddeford,
            beta_0: 0.0,
            ..PianistpyToolkitRequest::default()
        };
        let req_rad = PianistpyToolkitRequest {
            beta_0: 0.25,
            ..req_iso.clone()
        };
        let res_iso = run_pianistpy_toolkit(&req_iso).unwrap();
        let res_rad = run_pianistpy_toolkit(&req_rad).unwrap();
        let mid = res_iso.df_profile.len() / 2;
        assert!(
            (res_iso.df_profile[mid].f_q - res_rad.df_profile[mid].f_q).abs() > 1.0e-12,
            "Cuddeford f_Q(Q) should depend on beta_0"
        );
    }

    #[test]
    fn exported_python_script_invokes_solver_and_writes_csv() {
        let req = PianistpyToolkitRequest::default();
        let res = run_pianistpy_toolkit(&req).unwrap();
        assert!(res.run_pianistpy_py.contains("OUTPUT_CSV"));
        assert!(res.run_pianistpy_py.contains("sample_with_pianistpy"));
        assert!(res.run_pianistpy_py.contains("sample_df_equilibrium"));
        assert!(res.run_pianistpy_py.contains("csv.writer"));
        // pianistpy 1.0.2 API (no `pianistpy.models`), and no eager np.trapz (removed in NumPy 2.4).
        assert!(res.run_pianistpy_py.contains("pp.solve(pp.Component(profile, anisotropy), pp.Truncation(r_t="));
        assert!(res.run_pianistpy_py.contains("pp.Sampler(model).sample(N_PARTICLES, seed=SEED)"));
        assert!(!res.run_pianistpy_py.contains("pianistpy.models"));
        assert!(!res.run_pianistpy_py.contains("getattr(np, \"trapezoid\", np.trapz)"));
    }

    #[test]
    fn perf_b19_cursor_down_interp_matches_binary_search() {
        let xs: Vec<f64> = (0..192).map(|i| (i as f64) * (i as f64) * 0.01).collect();
        let ys: Vec<f64> = xs.iter().map(|&x| (x + 1.0).ln()).collect();
        let mut cursor = xs.len() - 1;
        for step in (0..=400).rev() {
            let x = (step as f64) * 0.95 - 5.0;
            let exact = interp_increasing(&xs, &ys, x);
            let fast = interp_increasing_cursor_down(&xs, &ys, x, &mut cursor);
            assert!((fast - exact).abs() < 1.0e-15, "mismatch at x={x}: {fast} vs {exact}");
        }
    }

    #[test]
    fn a56a_13_hyperbolic_los_quadrature_matches_analytic_nfw_and_conserves_mass() {
        let req = PianistpyToolkitRequest::default(); // Milky Way NFW preset
        let res = run_pianistpy_toolkit(&req).expect("default NFW pianistpy run");
        let los = &res.los_profile;
        assert!(los.len() >= 10);

        // 1. Projected mass conservation: int 2*pi*R*Sigma(R) dR <= M_tot and within ~10%
        //    (uniform linear s-grid previously overshot Sigma(R) by 7x-30x at small R).
        let mut m_proj = 0.0;
        for w in los.windows(2) {
            let r0 = w[0].r_proj_kpc;
            let r1 = w[1].r_proj_kpc;
            let f0 = 2.0 * PI * r0 * w[0].sigma_surf_msun_kpc2;
            let f1 = 2.0 * PI * r1 * w[1].sigma_surf_msun_kpc2;
            m_proj += 0.5 * (f0 + f1) * (r1 - r0);
        }
        let m_tot = res.virial.total_mass_msun;
        let frac = m_proj / m_tot;
        assert!(
            (0.85..=1.05).contains(&frac),
            "projected mass integral must conserve M_tot (frac={frac:.4}, m_proj={m_proj:.3e}, m_tot={m_tot:.3e})"
        );

        // 2. Small-R analytic check against Bartelmann (1996) / Wright & Brainerd (2000) NFW Sigma(R):
        //    Extract rho_s from the inner radial profile (where taper ~ 1) so the check is
        //    exact regardless of smooth_truncation mass renormalization.
        let r_s = req.r_s_kpc;
        let inner = &res.radial_profile[0];
        let x0 = inner.r_kpc / r_s;
        let rho_s = inner.rho_msun_kpc3 * x0 * (1.0 + x0).powi(2);
        let pt = &los[0];
        let x = pt.r_proj_kpc / r_s;
        let s_root = ((1.0 - x) / (1.0 + x)).sqrt();
        let sigma_nfw_inf = 2.0 * rho_s * r_s
            * (1.0 - (2.0 / (1.0 - x * x).sqrt()) * s_root.atanh())
            / (x * x - 1.0);
        // Truncation at r_t = 220 kpc removes < 0.2% of Sigma(R) at R = 0.048 kpc
        let rel_err = ((pt.sigma_surf_msun_kpc2 - sigma_nfw_inf) / sigma_nfw_inf).abs();
        assert!(
            rel_err < 0.05,
            "small-R NFW Sigma(R={:.4} kpc) = {:.3e} must match Bartelmann (1996) {:.3e} (rel_err={rel_err:.4})",
            pt.r_proj_kpc,
            pt.sigma_surf_msun_kpc2,
            sigma_nfw_inf
        );
    }

    #[test]
    fn perf_b55_cursor_up_los_and_plummer_density_golden_parity() {
        let req = PianistpyToolkitRequest {
            profile: HaloProfileKind::Plummer,
            anisotropy: AnisotropyModel::OsipkovMerritt,
            ..PianistpyToolkitRequest::default()
        };
        let grid = build_halo_grid(&req);

        // 1. Algebraic Plummer density vs powf(-2.5) reference
        for &r in &[0.05, 1.0, 12.5, 80.0] {
            let x = (r / req.r_s_kpc).max(1.0e-8);
            let ref_rho = (3.0 * req.mass_msun / (4.0 * PI * req.r_s_kpc.powi(3)))
                * (1.0 + x * x).powf(-2.5);
            let opt_rho = eval_raw_density(
                HaloProfileKind::Plummer,
                r,
                req.mass_msun,
                req.r_s_kpc,
                req.dehnen_gamma,
            );
            let rel = (opt_rho - ref_rho).abs() / ref_rho.abs().max(1.0e-30);
            assert!(rel <= 1.0e-12, "Plummer density parity mismatch at r={r}: rel={rel:.3e}");
        }

        // 2. Simultaneous 3-array upward cursor vs 3x independent binary searches on LOS quadrature
        let los = compute_los_profile(&grid, 24);
        let r_t = grid.r[grid.r.len() - 1];
        for pt in &los {
            let r_proj = pt.r_proj_kpc;
            let t_max = (r_t / r_proj.max(1.0e-30)).max(1.0).acosh();
            let n_s = 64usize;
            let dt = t_max / (n_s as f64);
            let mut ref_surf = 0.0;
            let mut ref_los_num = 0.0;
            for j in 0..=n_s {
                let t = (j as f64) * dt;
                let cosh_t = t.cosh();
                let r = (r_proj * cosh_t).min(r_t);
                let rho = interp_increasing(&grid.r, &grid.rho, r);
                let sr = interp_increasing(&grid.r, &grid.sigma_r, r);
                let beta = interp_increasing(&grid.r, &grid.beta, r);
                let geom = (1.0 - beta / (cosh_t * cosh_t)).max(0.0);
                let w = if j == 0 || j == n_s { 0.5 } else { 1.0 };
                let ds_eff = r * dt;
                ref_surf += 2.0 * w * rho * ds_eff;
                ref_los_num += 2.0 * w * geom * rho * sr * sr * ds_eff;
            }
            let ref_sigma = if ref_surf > 1.0e-30 && ref_los_num > 0.0 {
                (ref_los_num / ref_surf).sqrt()
            } else {
                0.0
            };
            let rel_s = (pt.sigma_surf_msun_kpc2 - ref_surf).abs() / ref_surf.abs().max(1.0e-30);
            let rel_v = (pt.sigma_los_kms - ref_sigma).abs() / ref_sigma.abs().max(1.0e-30);
            assert!(rel_s <= 1.0e-12, "LOS surf parity mismatch at R={r_proj}: rel={rel_s:.3e}");
            assert!(rel_v <= 1.0e-12, "LOS sigma parity mismatch at R={r_proj}: rel={rel_v:.3e}");
        }
    }

    #[test]
    fn wave106a_pianistpy_toolkit_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);
        for preset in pianistpy_presets() {
            let req = &preset.request;
            let grid = build_halo_grid(req);
            // Verify hoisted density, taper, beta, and Jeans integrating factor parity
            for i in (0..grid.r.len()).step_by(17) {
                let ri = grid.r[i];
                let raw_ref = eval_raw_density(req.profile, ri, req.mass_msun, req.r_s_kpc, req.dehnen_gamma);
                let rho_ref = raw_ref * truncation_taper(ri, req.r_t_kpc, req.smooth_truncation);
                let beta_ref = eval_beta(req.anisotropy, ri, req.r_a_kpc, req.beta_0);
                assert!(rel(grid.rho_raw[i], raw_ref) <= 1.0e-12, "rho_raw mismatch in {}", preset.id);
                assert!(rel(grid.rho[i], rho_ref) <= 1.0e-12, "rho mismatch in {}", preset.id);
                assert!(rel(grid.beta[i], beta_ref) <= 1.0e-12, "beta mismatch in {}", preset.id);
            }
            // Verify cursor-up LOS quadrature matches direct binary-search interpolation
            let los = compute_los_profile(&grid, 24);
            let r_t = grid.r[grid.r.len() - 1];
            for pt in &los {
                let ratio = (r_t / pt.r_proj_kpc.max(1.0e-30)).max(1.0);
                let t_max = ratio.acosh();
                let dt = t_max / 64.0;
                let mut surf_ref = 0.0;
                let mut los_ref = 0.0;
                for j in 0..=64 {
                    let t = (j as f64) * dt;
                    let cosh_t = t.cosh();
                    let r = (pt.r_proj_kpc * cosh_t).min(r_t);
                    let rho = interp_increasing(&grid.r, &grid.rho, r);
                    let sr = interp_increasing(&grid.r, &grid.sigma_r, r);
                    let b = interp_increasing(&grid.r, &grid.beta, r);
                    let geom = (1.0 - b / (cosh_t * cosh_t)).max(0.0);
                    let w = if j == 0 || j == 64 { 0.5 } else { 1.0 };
                    let ds_eff = r * dt;
                    surf_ref += 2.0 * w * rho * ds_eff;
                    los_ref += 2.0 * w * geom * rho * sr * sr * ds_eff;
                }
                let sig_ref = if surf_ref > 1.0e-30 && los_ref > 0.0 {
                    (los_ref / surf_ref).sqrt()
                } else {
                    0.0
                };
                assert!(rel(pt.sigma_surf_msun_kpc2, surf_ref.max(0.0)) <= 1.0e-12, "Sigma(R) mismatch");
                assert!(rel(pt.sigma_los_kms, sig_ref) <= 1.0e-12, "sigma_LOS(R) mismatch");
            }
            // Verify Jeans equilibrium backward pass vs independent two-pass integration
            let n = grid.r.len();
            let mut i_fac = vec![0.0; n];
            let mut j_int = vec![0.0; n];
            for i in 0..n {
                i_fac[i] = eval_jeans_integrating_factor(req.anisotropy, grid.r[i], req.r_a_kpc, req.beta_0);
            }
            for i in (0..(n - 1)).rev() {
                let dr = grid.r[i + 1] - grid.r[i];
                let g0 = i_fac[i] * grid.rho[i] * G_KPC_KMS2_MSUN * grid.m_enc[i] / (grid.r[i] * grid.r[i]);
                let g1 = i_fac[i + 1] * grid.rho[i + 1] * G_KPC_KMS2_MSUN * grid.m_enc[i + 1]
                    / (grid.r[i + 1] * grid.r[i + 1]);
                j_int[i] = j_int[i + 1] + 0.5 * (g0 + g1) * dr;
            }
            for i in (0..(n - 1)).step_by(23) {
                let denom = i_fac[i] * grid.rho[i];
                let sr_ref = if denom > 1.0e-30 && j_int[i] > 0.0 {
                    (j_int[i] / denom).sqrt().min((2.0 * grid.psi[i]).max(0.0).sqrt())
                } else {
                    0.0
                };
                assert!(rel(grid.sigma_r[i], sr_ref) <= 1.0e-12, "sigma_r mismatch in {}", preset.id);
            }
        }
    }
}


#[cfg(test)]
mod physics_pin_tests {
    use super::*;

    /// Isotropic Hernquist with r_t = 5e4 a, effectively untruncated.
    fn hernquist_untruncated() -> PianistpyToolkitRequest {
        PianistpyToolkitRequest {
            preset_id: "pin_hernquist".to_string(),
            profile: HaloProfileKind::Hernquist,
            anisotropy: AnisotropyModel::Isotropic,
            mass_msun: 1.0e10,
            r_s_kpc: 1.0,
            r_t_kpc: 5.0e4,
            smooth_truncation: true,
            ..PianistpyToolkitRequest::default()
        }
    }

    #[test]
    fn hernquist_isotropic_df_matches_hernquist_1990_closed_form() {
        // Hernquist (1990) eq. 17; Binney & Tremaine (2008) eq. 4.51. Shape cross-checked against
        // pianistpy.df.analytic.hernquist_df (constant ratio over E).
        let req = hernquist_untruncated();
        let grid = build_halo_grid(&req);
        let df = compute_df_profile(&req, &grid);
        let (m, a) = (req.mass_msun, req.r_s_kpc);
        let v_g = (G_KPC_KMS2_MSUN * m / a).sqrt();
        let psi_max = *df.q_grid.last().unwrap();
        let mut worst: f64 = 0.0;
        for &q_norm in &[0.02, 0.05, 0.1, 0.2, 0.4, 0.64] {
            let q = q_norm * psi_max;
            let f_native = interp_increasing(&df.q_grid, &df.f_q_grid, q);
            // Native Psi is measured from Phi(r_t); the analytic E from Phi(infinity) = 0.
            let e = (q - grid.phi_trunc) / (v_g * v_g);
            let s = e.sqrt();
            let f_exact = m / (8.0 * 2.0_f64.sqrt() * PI.powi(3) * a.powi(3) * v_g.powi(3))
                * (1.0 - e).powf(-2.5)
                * (3.0 * s.asin() + s * (1.0 - e).sqrt() * (1.0 - 2.0 * e) * (8.0 * e * e - 8.0 * e - 3.0));
            let rel = (f_native / f_exact - 1.0).abs();
            worst = worst.max(rel);
            assert!(rel < 0.02, "f(E) at Q/Psi0 = {q_norm}: native {f_native:e} vs exact {f_exact:e} ({rel:.4})");
        }
        eprintln!("Hernquist f(E) worst relative error {worst:.4}");
    }

    #[test]
    fn hernquist_isotropic_sigma_r_matches_hernquist_1990_closed_form() {
        // Hernquist (1990) eq. 10.
        let req = hernquist_untruncated();
        let grid = build_halo_grid(&req);
        let (m, a) = (req.mass_msun, req.r_s_kpc);
        for &x in &[0.1_f64, 0.5, 1.0, 2.0, 5.0] {
            let s2 = G_KPC_KMS2_MSUN * m / (12.0 * a)
                * (12.0 * x * (1.0 + x).powi(3) * ((1.0 + x) / x).ln()
                    - x / (1.0 + x) * (25.0 + 52.0 * x + 42.0 * x * x + 12.0 * x.powi(3)));
            let native = interp_increasing(&grid.r, &grid.sigma_r, x * a);
            let rel = (native / s2.sqrt() - 1.0).abs();
            assert!(rel < 0.01, "sigma_r({x} a): native {native} vs exact {} ({rel:.4})", s2.sqrt());
        }
    }

    #[test]
    fn unphysical_models_are_rejected_not_clamped() {
        // Cusp-slope theorem: Plummer (gamma = 0) cannot host beta_0 = 0.5.
        let mut plummer = pianistpy_presets()[3].request.clone();
        plummer.beta_0 = 0.5;
        let err = run_pianistpy_toolkit(&plummer).expect_err("Plummer beta_0 = 0.5 must be rejected");
        assert!(err.contains("2 beta_0"), "{err}");

        // Osipkov-Merritt r_a far inside the core: f(Q) < 0 (upstream raises UnphysicalModelError).
        let mut om = pianistpy_presets()[1].request.clone();
        om.anisotropy = AnisotropyModel::OsipkovMerritt;
        om.r_a_kpc = 1.0e-4;
        let err = run_pianistpy_toolkit(&om).expect_err("Hernquist OM r_a = 1e-4 kpc must be rejected");
        assert!(err.contains("negative"), "{err}");

        // gamma >= 2: the central potential diverges.
        let mut dehnen = pianistpy_presets()[2].request.clone();
        dehnen.dehnen_gamma = 2.4;
        assert!(run_pianistpy_toolkit(&dehnen).is_err());

        // Every accepted preset has f(Q) >= 0 on the whole dense table.
        for preset in pianistpy_presets() {
            let res = run_pianistpy_toolkit(&preset.request).expect("preset must solve");
            assert!(res.virial.df_non_negative, "{}", preset.id);
        }
    }

    fn python_with_numpy() -> Option<String> {
        ["python3", "python"].into_iter().map(String::from).find(|bin| {
            Command::new(bin)
                .args(["-c", "import numpy"])
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false)
        })
    }

    fn run_script(python: &str, script: &str, hide_pianistpy: bool) -> (String, Vec<String>) {
        let dir = std::env::temp_dir().join(format!(
            "cgs-pianistpy-script-{}-{}",
            std::process::id(),
            hide_pianistpy
        ));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("run_pianistpy.py"), script).unwrap();
        let runner = if hide_pianistpy {
            "import runpy, sys; sys.modules['pianistpy'] = None; runpy.run_path('run_pianistpy.py', run_name='__main__')"
        } else {
            "import runpy; runpy.run_path('run_pianistpy.py', run_name='__main__')"
        };
        let out = Command::new(python).arg("-c").arg(runner).current_dir(&dir).output().unwrap();
        let stdout = String::from_utf8_lossy(&out.stdout).to_string();
        assert!(
            out.status.success(),
            "script failed:\n{stdout}\n{}",
            String::from_utf8_lossy(&out.stderr)
        );
        let csv_name = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .find(|e| e.file_name().to_string_lossy().ends_with("_ic.csv"))
            .expect("script must write the IC CSV")
            .path();
        let rows = std::fs::read_to_string(&csv_name).unwrap().lines().map(String::from).collect();
        let _ = std::fs::remove_dir_all(&dir);
        (stdout, rows)
    }

    #[test]
    fn exported_script_numpy_fallback_runs_on_installed_numpy() {
        // CI installs the current NumPy (>= 2.4, no np.trapz), which is the case that used to crash.
        let Some(python) = python_with_numpy() else {
            eprintln!("skipping: no python with numpy on PATH");
            return;
        };
        let mut req = pianistpy_presets()[2].request.clone(); // Dehnen + Cuddeford exercises the trapezoid path
        req.n_particles = 200;
        let res = run_pianistpy_toolkit(&req).unwrap();
        let (stdout, rows) = run_script(&python, &res.run_pianistpy_py, true);
        assert!(stdout.contains("engine=numpy-fallback"), "{stdout}");
        assert_eq!(rows.len(), req.n_particles + 1);
    }

    #[test]
    fn exported_script_runs_upstream_pianistpy_when_available() {
        // Opt-in (an upstream solve takes about a minute): CGS_PIANISTPY_PYTHON=/path/to/python with pianistpy.
        let Ok(python) = std::env::var("CGS_PIANISTPY_PYTHON") else {
            eprintln!("skipping: set CGS_PIANISTPY_PYTHON to a python with pianistpy installed");
            return;
        };
        let mut req = pianistpy_presets()[1].request.clone(); // dwarf Hernquist, isotropic
        req.n_particles = 300;
        let res = run_pianistpy_toolkit(&req).unwrap();
        let (stdout, rows) = run_script(&python, &res.run_pianistpy_py, false);
        assert!(stdout.contains("engine=pianistpy"), "{stdout}");
        assert_eq!(rows.len(), req.n_particles + 1);
        // Upstream mass_t = 0.6828 M0 for r_t = 12.5 a; the native taper gives 0.6854 M0.
        let mass: f64 = rows[1..]
            .iter()
            .map(|r| r.rsplit(',').next().unwrap().parse::<f64>().unwrap())
            .sum();
        let rel = (mass / res.virial.total_mass_msun - 1.0).abs();
        assert!(rel < 0.02, "upstream mass {mass:e} vs native {:e}", res.virial.total_mass_msun);
    }
}
