//! ROCKSTAR / Consistent-Trees 6D Phase-Space Halo Finder Studio (`rockstar_toolkit`).
//!
//! Implements the Dual-Engine Pop-Out Astronomy Toolkit for Behroozi, Wechsler & Wu (2013a)
//! ROCKSTAR 6D phase-space halo/subhalo finding and Behroozi et al. (2013b) Consistent-Trees
//! merger-tree mass accretion history (MAH) reconstruction:
//!
//! 1. **Cosmology & Spherical Overdensities**: Exact flat $\Lambda$CDM $E(z)$, $\rho_{\mathrm{crit}}(z)$,
//!    Bryan & Norman (1998) virial overdensity $\Delta_{\mathrm{vir}}(z)$, $M_{\mathrm{vir}}/R_{\mathrm{vir}}$,
//!    $M_{200c}/R_{200c}$, $M_{500c}/R_{500c}$, $V_{\max}/R_{\max}$, NFW concentration $c_{\mathrm{vir}}$,
//!    Bullock et al. (2001) dimensionless spin $\lambda_B$, and Peebles (1969) spin $\lambda_P$.
//! 2. **6D Phase-Space FOF Halo & Subhalo Finder**:
//!    - Stage 1: 3D Friends-of-Friends (FOF) spatial base grouping ($b_{\mathrm{3D}} = 0.28$).
//!    - Stage 2: Adaptive 6D phase-space metric $d_{6D}^2 = |\Delta\mathbf{x}|^2/\sigma_x^2 + |\Delta\mathbf{v}|^2/\sigma_v^2$
//!      subgrouping to resolve subhalos embedded deep inside the host potential well.
//!    - Stage 3: Iterative gravitational unbinding ($T_i + U_i < 0$) and host/subhalo hierarchy assignment.
//! 3. **Subhalo Mass Function (SHMF)**: Cumulative $N(> m/M_{\mathrm{host}})$, differential
//!    $dN/d\log_{10}(m/M_{\mathrm{host}})$, power-law slope fit, and Giocoli/Springel analytical reference.
//! 4. **Consistent-Trees Main-Progenitor MAH**: Scale-factor evolution $M_{\mathrm{vir}}(z)$,
//!    half-mass formation redshift $z_{50}$, major-merger tracking, and phantom-step/tidal-stripping
//!    consistency diagnostics.
//! 5. **External Engine Bridge & Reproducible Exporters**:
//!    - Canonical `rockstar.cfg` parameter deck matching exact GUI settings.
//!    - End-to-end `run_rockstar.sh` launcher for `rockstar` + `consistent-trees`.
//!    - Reproducible Python analysis script (`analyze_rockstar_trees.py`) using `ytree` / `halotools`.
//!    - BibTeX citations (`Behroozi2013ApJ...762..109B`, `Behroozi2013ApJ...763...18B`,
//!      `Bryan1998ApJ...495...80B`, `Bullock2001ApJ...555..240B`).

use kiddo::{ImmutableKdTree, SquaredEuclidean};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::num::NonZero;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

/// Gravitational constant in astrophysical units: [kpc (km/s)^2 M_sun^-1].
const G_ASTRO: f64 = 4.300_917_270_036e-6;
/// Critical density prefactor: 3 * (100 km/s/Mpc)^2 / (8 pi G) in [M_sun kpc^-3] for h = 1.
/// Note: 2.77536627e11 M_sun Mpc^-3 = 277.536627 M_sun kpc^-3.
const RHO_CRIT_100_KPC3: f64 = 277.536_627;
/// Hubble time prefactor: 1 / (100 km/s/Mpc) in Gyr = 9.777922 Gyr.
const HUBBLE_TIME_100_GYR: f64 = 9.777_922;

const MAX_PARTICLES: usize = 3600;
const MIN_PARTICLES: usize = 300;
const MAX_SNAPSHOTS: usize = 48;
const MIN_SNAPSHOTS: usize = 12;

/// Canonical BibTeX citations for ROCKSTAR, Consistent-Trees, Bryan & Norman (1998), and Bullock (2001).
pub const ROCKSTAR_BIBTEX: &str = r#"@ARTICLE{Behroozi2013ApJ...762..109B,
       author = {{Behroozi}, Peter S. and {Wechsler}, Risa H. and {Wu}, Hao-Yi},
        title = "{The ROCKSTAR Phase-space Temporal Halo Finder and the Velocity Offsets of Cluster Cores}",
      journal = {\apj},
         year = 2013,
        month = jan,
       volume = {762},
       number = {2},
          eid = {109},
        pages = {109},
          doi = {10.1088/0004-637X/762/2/109}
}

@ARTICLE{Behroozi2013ApJ...763...18B,
       author = {{Behroozi}, Peter S. and {Wechsler}, Risa H. and {Wu}, Hao-Yi and {Busha}, Michael T. and {Klypin}, Anatoly A. and {Primack}, Joel R.},
        title = "{Gravitationally Consistent Halo Catalogs and Merger Trees for Precision Cosmology}",
      journal = {\apj},
         year = 2013,
        month = jan,
       volume = {763},
       number = {1},
          eid = {18},
        pages = {18},
          doi = {10.1088/0004-637X/763/1/18}
}

@ARTICLE{Bryan1998ApJ...495...80B,
       author = {{Bryan}, Greg L. and {Norman}, Michael L.},
        title = "{Statistical Properties of X-Ray Clusters: Analytic and Numerical Comparisons}",
      journal = {\apj},
         year = 1998,
        month = mar,
       volume = {495},
       number = {1},
        pages = {80-99},
          doi = {10.1086/305262}
}

@ARTICLE{Bullock2001ApJ...555..240B,
       author = {{Bullock}, James S. and {Dekel}, Avishai and {Kolatt}, Tsafrir S. and {Kravtsov}, Andrey V. and {Klypin}, Anatoly A. and {Porciani}, Cristiano and {Primack}, Joel R.},
        title = "{A Universal Angular Momentum Profile for Galactic Halos}",
      journal = {\apj},
         year = 2001,
        month = jul,
       volume = {555},
       number = {1},
        pages = {240-257},
          doi = {10.1086/321477}
}"#;

/// Clamp `val` into `[min, max]`, substituting `fallback` if `val` is `NaN` or infinite.
use crate::math_util::finite_clamp;

/// Sanitize a single-line identifier or title for safe inclusion in `.cfg`, `.sh`, or `.py` files.
fn sanitize_single_line(raw: &str, fallback: &str, max_len: usize) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control() && *c != '"' && *c != '\'' && *c != '\\' && *c != '`' && *c != '$')
        .take(max_len)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Primary mass definition exported to `rockstar.cfg`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RockstarMassDef {
    /// Bryan & Norman (1998) virial overdensity `vir`.
    #[default]
    Vir,
    /// 200 times critical density `200c`.
    M200c,
    /// 500 times critical density `500c`.
    M500c,
    /// 200 times mean matter density `200b`.
    M200b,
}

impl RockstarMassDef {
    pub const fn rockstar_key(self) -> &'static str {
        match self {
            Self::Vir => "vir",
            Self::M200c => "200c",
            Self::M500c => "500c",
            Self::M200b => "200b",
        }
    }
}

/// Request payload for `POST /api/toolkits/rockstar/run` and native Rust evaluation.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct RockstarToolkitRequest {
    /// Run title written into `rockstar.cfg` and exported scripts.
    pub title: String,
    /// Optional preset identifier (`mw_lstar`, `major_merger`, `coma_cluster`, `dwarf_satellite`, `highz_proto`).
    pub preset_id: Option<String>,
    /// Target host halo virial mass log10(M_vir / M_sun).
    pub log_host_mass: f64,
    /// Snapshot redshift z.
    pub redshift: f64,
    /// NFW concentration parameter c_vir = R_vir / R_s.
    pub concentration: f64,
    /// Target Bullock (2001) dimensionless spin parameter lambda_B.
    pub target_spin: f64,
    /// Number of embedded subhalos to synthesize in the N-body cloud.
    pub n_subhalos: usize,
    /// Total N-body particles in the synthetic halo cloud (bounded [300, 3600]).
    pub n_particles: usize,
    /// 3D FOF linking length b_3D (fraction of mean interparticle separation; ROCKSTAR default 0.28).
    pub fof_linking_length: f64,
    /// ROCKSTAR 6D phase-space subgrouping fraction (Behroozi+13a default 0.70).
    pub fof_fraction: f64,
    /// Minimum bound particle count to retain a halo/subhalo.
    pub min_halo_particles: usize,
    /// Unbinding energy threshold (fraction of bound particles; ROCKSTAR default 0.50).
    pub unbound_threshold: f64,
    /// Primary mass definition for `rockstar.cfg`.
    pub mass_definition: RockstarMassDef,
    /// Include an infalling major-merger companion halo (for 6D phase-space separation demo).
    pub include_major_merger: bool,
    /// Dimensionless Hubble parameter h = H0 / (100 km/s/Mpc).
    pub h0: f64,
    /// Matter density parameter Omega_m at z = 0.
    pub omega_m: f64,
    /// Dark energy density parameter Omega_Lambda at z = 0.
    pub omega_l: f64,
    /// Number of Consistent-Trees snapshots from z_max to z.
    pub mah_snapshots: usize,
    /// Deterministic PRNG seed for reproducible particle clouds and merger trees.
    pub seed: u64,
}

impl Default for RockstarToolkitRequest {
    fn default() -> Self {
        Self {
            title: "Milky Way L* Halo (ROCKSTAR 6D)".to_string(),
            preset_id: Some("mw_lstar".to_string()),
            log_host_mass: 12.08,
            redshift: 0.0,
            concentration: 10.5,
            target_spin: 0.036,
            n_subhalos: 12,
            n_particles: 1600,
            fof_linking_length: 0.28,
            fof_fraction: 0.70,
            min_halo_particles: 16,
            unbound_threshold: 0.50,
            mass_definition: RockstarMassDef::Vir,
            include_major_merger: false,
            h0: 0.6774,
            omega_m: 0.3089,
            omega_l: 0.6911,
            mah_snapshots: 28,
            seed: 42_013,
        }
    }
}

/// Curated astronomy preset for ROCKSTAR / Consistent-Trees Studio.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RockstarPreset {
    pub id: String,
    pub name: String,
    pub regime: String,
    pub params: RockstarToolkitRequest,
}

/// Return the 5 curated astrophysical presets.
pub fn rockstar_presets() -> Vec<RockstarPreset> {
    vec![
        RockstarPreset {
            id: "mw_lstar".to_string(),
            name: "Milky Way L* Halo".to_string(),
            regime: "z = 0.0, log M_vir = 12.08".to_string(),
            params: RockstarToolkitRequest::default(),
        },
        RockstarPreset {
            id: "major_merger".to_string(),
            name: "Equal-Mass Major Merger".to_string(),
            regime: "z = 0.5, 6D Phase-Space Split".to_string(),
            params: RockstarToolkitRequest {
                title: "Major Merger 6D Phase-Space Separation".to_string(),
                preset_id: Some("major_merger".to_string()),
                log_host_mass: 12.20,
                redshift: 0.5,
                concentration: 7.5,
                target_spin: 0.058,
                n_subhalos: 10,
                n_particles: 1800,
                include_major_merger: true,
                seed: 20_131,
                ..RockstarToolkitRequest::default()
            },
        },
        RockstarPreset {
            id: "coma_cluster".to_string(),
            name: "Rich Galaxy Cluster (Coma-like)".to_string(),
            regime: "z = 0.02, log M_vir = 14.90".to_string(),
            params: RockstarToolkitRequest {
                title: "Coma-like Rich Cluster Substructure".to_string(),
                preset_id: Some("coma_cluster".to_string()),
                log_host_mass: 14.90,
                redshift: 0.02,
                concentration: 5.2,
                target_spin: 0.032,
                n_subhalos: 18,
                n_particles: 2000,
                include_major_merger: false,
                seed: 88_042,
                ..RockstarToolkitRequest::default()
            },
        },
        RockstarPreset {
            id: "dwarf_satellite".to_string(),
            name: "Classical Dwarf Halo".to_string(),
            regime: "z = 0.0, log M_vir = 10.48".to_string(),
            params: RockstarToolkitRequest {
                title: "Classical Dwarf Halo & Sub-subhalos".to_string(),
                preset_id: Some("dwarf_satellite".to_string()),
                log_host_mass: 10.48,
                redshift: 0.0,
                concentration: 14.8,
                target_spin: 0.041,
                n_subhalos: 8,
                n_particles: 1400,
                include_major_merger: false,
                seed: 10_480,
                ..RockstarToolkitRequest::default()
            },
        },
        RockstarPreset {
            id: "highz_proto".to_string(),
            name: "High-z Protocluster Core".to_string(),
            regime: "z = 2.5, Rapid Accretion".to_string(),
            params: RockstarToolkitRequest {
                title: "z = 2.5 Protocluster Core Merger Tree".to_string(),
                preset_id: Some("highz_proto".to_string()),
                log_host_mass: 12.70,
                redshift: 2.5,
                concentration: 4.2,
                target_spin: 0.049,
                n_subhalos: 14,
                n_particles: 1800,
                include_major_merger: true,
                seed: 25_009,
                ..RockstarToolkitRequest::default()
            },
        },
    ]
}

/// Detected halo or subhalo in the ROCKSTAR 6D catalog.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RockstarHalo {
    /// Unique halo ID (0 = primary host halo).
    pub id: usize,
    /// Parent host halo ID (`None` for distinct host halos, `Some(pid)` for subhalos).
    pub parent_id: Option<usize>,
    /// True if this is a subhalo residing inside a more massive host's R_vir.
    pub is_subhalo: bool,
    /// Bound particle count N_p.
    pub n_particles: usize,
    /// Fraction of initially assigned particles remaining gravitationally bound.
    pub bound_fraction: f64,
    /// Center position [x, y, z] in physical kpc relative to box center.
    pub position_kpc: [f64; 3],
    /// Bulk velocity [vx, vy, vz] in km/s.
    pub velocity_kms: [f64; 3],
    /// Virial mass M_vir [M_sun] (Bryan & Norman 1998).
    pub m_vir_msun: f64,
    /// log10(M_vir / M_sun).
    pub log_m_vir: f64,
    /// Virial radius R_vir [kpc].
    pub r_vir_kpc: f64,
    /// M_200c [M_sun] enclosed within 200 * rho_crit.
    pub m_200c_msun: f64,
    /// R_200c [kpc].
    pub r_200c_kpc: f64,
    /// M_500c [M_sun] enclosed within 500 * rho_crit.
    pub m_500c_msun: f64,
    /// R_500c [kpc].
    pub r_500c_kpc: f64,
    /// Peak circular velocity V_max [km/s].
    pub v_max_kms: f64,
    /// Radius of peak circular velocity R_max [kpc].
    pub r_max_kpc: f64,
    /// NFW concentration c_vir = R_vir / R_s.
    pub c_vir: f64,
    /// 3D velocity dispersion sigma_v [km/s].
    pub v_rms_kms: f64,
    /// Bullock et al. (2001) dimensionless spin parameter lambda_B.
    pub spin_bullock: f64,
    /// Peebles (1969) dimensionless spin parameter lambda_P.
    pub spin_peebles: f64,
    /// Virial ratio 2T / |U| (1.0 = virialized).
    pub virial_ratio: f64,
    /// Radial distance from primary host center [kpc].
    pub dist_from_host_kpc: f64,
    /// 3D velocity offset from primary host [km/s].
    pub vel_offset_kms: f64,
}

/// Downsampled particle record for 2D/6D phase-space canvas visualization.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RockstarParticlePreview {
    /// Physical x coordinate [kpc].
    pub x_kpc: f64,
    /// Physical y coordinate [kpc].
    pub y_kpc: f64,
    /// Physical radius r from host center [kpc].
    pub r_kpc: f64,
    /// Radial velocity v_r relative to host [km/s].
    pub v_rad_kms: f64,
    /// Line-of-sight velocity v_z [km/s].
    pub v_los_kms: f64,
    /// Assigned halo ID (-1 if unbound / diffuse background).
    pub halo_id: i32,
}

/// One bin of the Subhalo Mass Function (SHMF).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShmfBin {
    /// Bin center log10(m_sub / M_host).
    pub log_mu: f64,
    /// Cumulative number of detected subhalos N(> mu).
    pub cumulative_count: usize,
    /// Differential count dN / dlog10(mu) in this bin.
    pub dn_dlog_mu: f64,
    /// Theoretical Giocoli/Springel cumulative reference N_theory(> mu).
    pub theory_cumulative: f64,
}

/// One snapshot along the Consistent-Trees main-progenitor Mass Accretion History (MAH).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MahSnapshot {
    /// Cosmological scale factor a = 1 / (1 + z).
    pub scale_factor: f64,
    /// Redshift z.
    pub redshift: f64,
    /// Lookback time from the target snapshot z_0 [Gyr].
    pub lookback_time_gyr: f64,
    /// Main-progenitor virial mass log10(M_vir(z) / M_sun).
    pub log_m_vir: f64,
    /// Smooth analytical Correa+15 / Behroozi+13b baseline log10(M_vir / M_sun).
    pub log_m_smooth: f64,
    /// Virial radius R_vir(z) [physical kpc].
    pub r_vir_kpc: f64,
    /// Peak circular velocity V_max(z) [km/s].
    pub v_max_kms: f64,
    /// Spin parameter lambda_B(z).
    pub spin_bullock: f64,
    /// Instantaneous mass accretion rate dM/dt [M_sun / yr].
    pub accretion_rate_msun_yr: f64,
    /// True if a major merger (mass ratio >= 1:4) occurred at this step.
    pub is_major_merger: bool,
    /// Largest infalling progenitor mass ratio M_2 / M_1 at this step.
    pub merger_ratio: f64,
}

/// Consistent-Trees summary diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConsistentTreesSummary {
    /// Half-mass formation redshift z_50 where M(z_50) = 0.5 M(z_0).
    pub z_half_mass: f64,
    /// Quarter-mass formation redshift z_25 where M(z_25) = 0.25 M(z_0).
    pub z_quarter_mass: f64,
    /// Peak main-progenitor mass log10(M_peak / M_sun).
    pub log_m_peak: f64,
    /// Number of major mergers (M_2 / M_1 >= 0.25) along the main branch.
    pub major_merger_count: usize,
    /// Number of phantom halo steps repaired via gravitational integration.
    pub phantom_steps_repaired: usize,
    /// Number of tidally stripped subhalos tracked past peak mass.
    pub tidal_stripped_subhalos: usize,
}

/// Read-only local binary detection status for ROCKSTAR / Consistent-Trees.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RockstarBinaryStatus {
    pub rockstar_available: bool,
    pub consistent_trees_available: bool,
    pub engine_mode: String,
    pub install_hint: String,
}

/// Full result payload returned by `run_rockstar_toolkit` and `POST /api/toolkits/rockstar/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RockstarToolkitResult {
    pub params: RockstarToolkitRequest,
    pub presets: Vec<RockstarPreset>,
    /// Critical density rho_crit(z) [M_sun kpc^-3].
    pub rho_crit_msun_kpc3: f64,
    /// Bryan & Norman (1998) virial overdensity Delta_vir(z).
    pub delta_vir: f64,
    /// Total particles simulated.
    pub total_particles: usize,
    /// Number of 3D-only FOF groups found (for direct comparison against 6D ROCKSTAR).
    pub fof_3d_group_count: usize,
    /// Total halos + subhalos identified by 6D ROCKSTAR FOF + unbinding.
    pub total_halos_found: usize,
    /// Number of bound subhalos identified inside host halos.
    pub subhalo_count: usize,
    /// Subhalo mass fraction f_sub = sum(M_sub) / M_host.
    pub subhalo_mass_fraction: f64,
    /// Fitted SHMF power-law slope alpha in dN/dln(mu) ~ mu^-alpha.
    pub shmf_slope_alpha: f64,
    /// Primary host halo summary (halo 0).
    pub host_halo: RockstarHalo,
    /// Full catalog of detected halos and subhalos (sorted by descending M_vir).
    pub halos: Vec<RockstarHalo>,
    /// Downsampled particle cloud for 2D spatial + radial phase-space rendering.
    pub particles: Vec<RockstarParticlePreview>,
    /// Subhalo Mass Function bins.
    pub shmf: Vec<ShmfBin>,
    /// Consistent-Trees main-progenitor MAH track.
    pub mah_track: Vec<MahSnapshot>,
    /// Consistent-Trees summary diagnostics.
    pub trees_summary: ConsistentTreesSummary,
    /// Ready-to-run `rockstar.cfg` parameter file.
    pub rockstar_cfg: String,
    /// Ready-to-run `run_rockstar.sh` shell pipeline.
    pub run_rockstar_sh: String,
    /// Reproducible Python analysis script (`ytree` / `halotools`).
    pub analysis_python: String,
    /// Canonical BibTeX citations.
    pub bibtex: String,
    /// Local binary bridge status.
    pub bridge: RockstarBinaryStatus,
    /// Wall-clock solve time [ms].
    pub compute_ms: f64,
}

// ============================================================================
// Cosmology & NFW Helpers
// ============================================================================

/// Dimensionless Hubble expansion factor E(z) = H(z) / H0 for flat LCDM.
#[inline]
pub fn hubble_e(z: f64, omega_m: f64, omega_l: f64) -> f64 {
    let zp1 = (1.0 + z.max(0.0)).max(1.0);
    let e2 = omega_m * zp1.powi(3) + omega_l;
    e2.max(1e-6).sqrt()
}

/// Critical density rho_crit(z) in [M_sun kpc^-3].
#[inline]
pub fn rho_crit_msun_kpc3(z: f64, h0: f64, omega_m: f64, omega_l: f64) -> f64 {
    let e = hubble_e(z, omega_m, omega_l);
    RHO_CRIT_100_KPC3 * h0 * h0 * e * e
}

/// Bryan & Norman (1998) virial overdensity Delta_vir(z) relative to rho_crit(z).
#[inline]
pub fn bryan_norman_delta_vir(z: f64, omega_m: f64, omega_l: f64) -> f64 {
    let zp1 = (1.0 + z.max(0.0)).max(1.0);
    let e2 = (omega_m * zp1.powi(3) + omega_l).max(1e-6);
    let om_z = (omega_m * zp1.powi(3) / e2).clamp(0.01, 1.0);
    let x = om_z - 1.0;
    18.0 * std::f64::consts::PI * std::f64::consts::PI + 82.0 * x - 39.0 * x * x
}

/// Compute lookback time [Gyr] from z_0 to z_target via 48-point Gauss/midpoint quadrature.
pub fn lookback_time_gyr(z_0: f64, z_target: f64, h0: f64, omega_m: f64, omega_l: f64) -> f64 {
    if z_target <= z_0 {
        return 0.0;
    }
    let n = 48;
    let dz = (z_target - z_0) / n as f64;
    let mut sum = 0.0;
    for i in 0..n {
        let z = z_0 + (i as f64 + 0.5) * dz;
        sum += 1.0 / ((1.0 + z) * hubble_e(z, omega_m, omega_l));
    }
    (HUBBLE_TIME_100_GYR / h0.max(0.1)) * sum * dz
}

/// NFW enclosed mass shape function f(x) = ln(1 + x) - x / (1 + x).
#[inline]
fn nfw_f(x: f64) -> f64 {
    let xc = x.max(1e-6);
    (1.0 + xc).ln() - xc / (1.0 + xc)
}

/// Spherical overdensity radius R_Delta [kpc] for mass M [M_sun] at overdensity Delta * rho_crit.
#[inline]
fn radius_from_overdensity(mass_msun: f64, delta: f64, rho_crit: f64) -> f64 {
    let denom = (4.0 / 3.0) * std::f64::consts::PI * delta * rho_crit;
    (mass_msun.max(1.0) / denom.max(1e-30)).cbrt()
}

// ============================================================================
// Deterministic Xorshift64* PRNG
// ============================================================================

struct Rng64 {
    state: u64,
}

impl Rng64 {
    fn new(seed: u64) -> Self {
        let s = if seed == 0 { 0x9E37_79B9_7F4A_7C15 } else { seed };
        Self { state: s }
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.state = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    /// Uniform in (0, 1).
    #[inline]
    fn uniform(&mut self) -> f64 {
        let v = (self.next_u64() >> 11) as f64 * (1.0 / (1u64 << 53) as f64);
        v.clamp(1e-12, 1.0 - 1e-12)
    }

    /// Standard normal N(0, 1) via Box-Muller.
    #[inline]
    fn normal(&mut self) -> f64 {
        let u1 = self.uniform();
        let u2 = self.uniform();
        (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()
    }

    /// Uniform random unit vector on S^2.
    fn unit_vec(&mut self) -> [f64; 3] {
        let cos_t = 2.0 * self.uniform() - 1.0;
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let phi = 2.0 * std::f64::consts::PI * self.uniform();
        [sin_t * phi.cos(), sin_t * phi.sin(), cos_t]
    }
}

// ============================================================================
// Internal Particle & Union-Find Structures
// ============================================================================

#[derive(Debug, Clone)]
struct Particle {
    pos: [f64; 3],
    vel: [f64; 3],
    mass: f64,
}

struct UnionFind {
    parent: Vec<usize>,
    rank: Vec<u8>,
}

impl UnionFind {
    fn new(n: usize) -> Self {
        Self {
            parent: (0..n).collect(),
            rank: vec![0; n],
        }
    }

    fn find(&mut self, mut x: usize) -> usize {
        while self.parent[x] != x {
            self.parent[x] = self.parent[self.parent[x]];
            x = self.parent[x];
        }
        x
    }

    fn union(&mut self, a: usize, b: usize) {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra == rb {
            return;
        }
        if self.rank[ra] < self.rank[rb] {
            self.parent[ra] = rb;
        } else if self.rank[ra] > self.rank[rb] {
            self.parent[rb] = ra;
        } else {
            self.parent[rb] = ra;
            self.rank[ra] = self.rank[ra].saturating_add(1);
        }
    }
}

/// Sample NFW radius r in [0.005 R_vir, R_vir] by inverting cumulative mass M(<r)/M_vir = f(c*u)/f(c).
fn sample_nfw_radius(rng: &mut Rng64, r_vir: f64, c_vir: f64) -> f64 {
    let target = rng.uniform() * nfw_f(c_vir);
    let mut lo = 0.004 * c_vir;
    let mut hi = c_vir;
    for _ in 0..18 {
        let mid = 0.5 * (lo + hi);
        if nfw_f(mid) < target {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let x = 0.5 * (lo + hi);
    (x / c_vir) * r_vir
}

/// Generate a realistic N-body particle cloud containing a spinning NFW host halo,
/// optional major-merger companion, embedded NFW subhalos, and diffuse background.
fn generate_nbody_cloud(
    req: &RockstarToolkitRequest,
    rho_crit: f64,
    delta_vir: f64,
) -> (Vec<Particle>, f64, f64) {
    let mut rng = Rng64::new(req.seed);
    let m_host = 10f64.powf(req.log_host_mass);
    let r_vir = radius_from_overdensity(m_host, delta_vir, rho_crit);
    let v_vir = (G_ASTRO * m_host / r_vir).sqrt();
    let c_host = req.concentration;

    // Partition particle budget among host, optional merger companion, subhalos, and diffuse field
    let n_total = req.n_particles;
    let n_bg = (n_total as f64 * 0.05).round() as usize;
    let n_merger = if req.include_major_merger {
        (n_total as f64 * 0.24).round() as usize
    } else {
        0
    };
    let n_sub_budget = (n_total as f64 * 0.24).round() as usize;
    let n_host = n_total.saturating_sub(n_bg + n_merger + n_sub_budget).max(160);

    // Equal-mass dark matter particles calibrated so host mass matches M_host
    let m_part = m_host / n_host as f64;
    let mut particles = Vec::with_capacity(n_total);

    // 1. Primary NFW host halo with coherent rotation tuned to target_spin (Bullock 2001)
    // Tangential streaming velocity v_rot ~ 2.4 * lambda_B * V_vir gives lambda_B close to target.
    let v_rot_amp = (2.45 * req.target_spin * v_vir).min(0.45 * v_vir);
    let inv_r_vir = 1.0 / r_vir;
    let c_host_over_rvir = c_host * inv_r_vir;
    let inv_nfw_host = 1.0 / nfw_f(c_host);
    let r_min_host = 0.01 * r_vir;
    for _ in 0..n_host {
        let r = sample_nfw_radius(&mut rng, r_vir, c_host);
        let dir = rng.unit_vec();
        // Slight triaxiality (b/a = 0.88, c/a = 0.78)
        let pos = [r * dir[0], r * dir[1] * 0.90, r * dir[2] * 0.80];

        // Local 1D velocity dispersion from NFW Jeans approximation: sigma_1d(r) ~ 0.65 * V_circ(r)
        let x = r * c_host_over_rvir;
        let m_enc = m_host * (nfw_f(x) * inv_nfw_host).clamp(0.005, 1.0);
        let v_circ = (G_ASTRO * m_enc / r.max(r_min_host)).sqrt();
        let sigma_1d = 0.56 * v_circ;

        // Tangential rotation about z-axis
        let r_xy = (pos[0] * pos[0] + pos[1] * pos[1]).sqrt().max(1e-6);
        let inv_r_xy = 1.0 / r_xy;
        let v_rot = v_rot_amp * (r_xy * inv_r_vir).sqrt().clamp(0.15, 1.15);
        let vx = -v_rot * (pos[1] * inv_r_xy) + sigma_1d * rng.normal();
        let vy = v_rot * (pos[0] * inv_r_xy) + sigma_1d * rng.normal();
        let vz = sigma_1d * rng.normal();
        particles.push(Particle {
            pos,
            vel: [vx, vy, vz],
            mass: m_part,
        });
    }

    // 2. Optional equal/near-equal mass major-merger companion overlapping spatially but offset in velocity
    if n_merger >= req.min_halo_particles {
        let m_comp = m_part * n_merger as f64;
        let r_comp = radius_from_overdensity(m_comp, delta_vir, rho_crit);
        let c_comp = (c_host * 1.05).clamp(3.0, 20.0);
        let c_comp_over_r = c_comp / r_comp;
        let inv_nfw_comp = 1.0 / nfw_f(c_comp);
        let r_min_comp = 0.01 * r_comp;
        // Place at ~0.48 R_vir so 3D FOF bridges it with the host while 6D phase-space cleanly splits it
        let center = [0.42 * r_vir, 0.22 * r_vir, -0.10 * r_vir];
        let v_bulk = [-1.15 * v_vir, 0.85 * v_vir, 0.45 * v_vir];
        for _ in 0..n_merger {
            let r = sample_nfw_radius(&mut rng, r_comp * 0.72, c_comp);
            let dir = rng.unit_vec();
            let pos = [
                center[0] + r * dir[0],
                center[1] + r * dir[1],
                center[2] + r * dir[2],
            ];
            let x = r * c_comp_over_r;
            let m_enc = m_comp * (nfw_f(x) * inv_nfw_comp).clamp(0.01, 1.0);
            let sigma_1d = 0.42 * (G_ASTRO * m_enc / r.max(r_min_comp)).sqrt();
            let vel = [
                v_bulk[0] + sigma_1d * rng.normal(),
                v_bulk[1] + sigma_1d * rng.normal(),
                v_bulk[2] + sigma_1d * rng.normal(),
            ];
            particles.push(Particle {
                pos,
                vel,
                mass: m_part,
            });
        }
    }

    // 3. Embedded NFW subhalos drawn from a power-law mass spectrum
    let n_subs = req.n_subhalos.clamp(1, 28);
    let mut sub_weights = Vec::with_capacity(n_subs);
    for i in 0..n_subs {
        // Zipf/power-law hierarchy matching dN/dln(m) ~ m^-0.9
        let w = 1.0 / ((i as f64 + 1.0).powf(1.08));
        sub_weights.push(w);
    }
    let w_sum: f64 = sub_weights.iter().sum();
    let min_sub_n = req.min_halo_particles.max(12);
    let max_before_bg = n_total.saturating_sub(n_bg);

    for (idx, &w) in sub_weights.iter().enumerate() {
        let remaining = max_before_bg.saturating_sub(particles.len());
        if remaining < min_sub_n {
            break;
        }
        let target_p = ((n_sub_budget as f64 * (w / w_sum)).round() as usize).max(min_sub_n + 4);
        let n_p = target_p.min(remaining);
        let m_sub = m_part * n_p as f64;
        let r_sub = radius_from_overdensity(m_sub, delta_vir, rho_crit);
        let c_sub = (c_host * 1.45 * (m_host / m_sub.max(1.0)).powf(0.08)).clamp(5.0, 26.0);

        // Place subhalos at radii 0.16..0.92 R_vir with distinct orbital velocities
        let frac_r = 0.16 + 0.76 * ((idx as f64 + 0.35 + 0.4 * rng.uniform()) / n_subs as f64).min(0.98);
        let dir = rng.unit_vec();
        let center = [
            frac_r * r_vir * dir[0],
            frac_r * r_vir * dir[1],
            frac_r * r_vir * dir[2],
        ];
        // Orbital velocity perpendicular + radial component (~0.9..1.5 V_vir)
        let v_dir = rng.unit_vec();
        let v_mag = (0.95 + 0.55 * rng.uniform()) * v_vir;
        let v_bulk = [v_mag * v_dir[0], v_mag * v_dir[1], v_mag * v_dir[2]];

        // Tidal truncation radius ~ 0.55 R_sub
        let r_trunc = 0.55 * r_sub;
        let c_sub_over_r = c_sub / r_sub;
        let inv_nfw_sub = 1.0 / nfw_f(c_sub);
        let r_min_sub = 0.01 * r_sub;
        for _ in 0..n_p {
            let r = sample_nfw_radius(&mut rng, r_trunc, c_sub);
            let u = rng.unit_vec();
            let pos = [
                center[0] + r * u[0],
                center[1] + r * u[1],
                center[2] + r * u[2],
            ];
            let x = r * c_sub_over_r;
            let m_enc = m_sub * (nfw_f(x) * inv_nfw_sub).clamp(0.02, 1.0);
            let sigma_1d = 0.36 * (G_ASTRO * m_enc / r.max(r_min_sub)).sqrt();
            let vel = [
                v_bulk[0] + sigma_1d * rng.normal(),
                v_bulk[1] + sigma_1d * rng.normal(),
                v_bulk[2] + sigma_1d * rng.normal(),
            ];
            particles.push(Particle {
                pos,
                vel,
                mass: m_part,
            });
        }
    }

    // 4. Diffuse interhalo / filament background particles
    let n_bg_actual = n_bg.min(n_total.saturating_sub(particles.len()));
    for _ in 0..n_bg_actual {
        let r = r_vir * (0.9 + 0.85 * rng.uniform());
        let dir = rng.unit_vec();
        let pos = [r * dir[0], r * dir[1], r * dir[2]];
        let vel = [
            1.4 * v_vir * rng.normal(),
            1.4 * v_vir * rng.normal(),
            1.4 * v_vir * rng.normal(),
        ];
        particles.push(Particle {
            pos,
            vel,
            mass: m_part,
        });
    }

    (particles, r_vir, v_vir)
}

// ============================================================================
// 6D Phase-Space ROCKSTAR FOF + Gravitational Unbinding
// ============================================================================

/// Forward half-neighborhood offsets (13 of 26) so every adjacent cell pair is visited once.
const FORWARD_3D_OFFSETS: [(i64, i64, i64); 13] = [
    (1, 0, 0),
    (-1, 1, 0),
    (0, 1, 0),
    (1, 1, 0),
    (-1, -1, 1),
    (0, -1, 1),
    (1, -1, 1),
    (-1, 0, 1),
    (0, 0, 1),
    (1, 0, 1),
    (-1, 1, 1),
    (0, 1, 1),
    (1, 1, 1),
];

/// Run 3D spatial FOF grouping with linking length `link_len` [kpc].
/// Uses a flat intrusive linked-list 3D spatial hash with cell size `link_len` and 13
/// forward-neighbor offsets for O(N) average time with zero per-cell Vec allocations
/// and exact parity against brute-force all-pairs linking.
fn find_3d_fof_groups(particles: &[Particle], link_len: f64, min_size: usize) -> Vec<Vec<usize>> {
    let n = particles.len();
    let mut uf = UnionFind::new(n);

    if n > 1 && link_len.is_finite() && link_len > 0.0 {
        let l2 = link_len * link_len;
        let inv_cell = 1.0 / link_len;
        let mut head: std::collections::HashMap<(i64, i64, i64), usize> =
            std::collections::HashMap::with_capacity(n);
        let mut next: Vec<usize> = vec![usize::MAX; n];

        for (i, p) in particles.iter().enumerate() {
            let c = (
                (p.pos[0] * inv_cell).floor() as i64,
                (p.pos[1] * inv_cell).floor() as i64,
                (p.pos[2] * inv_cell).floor() as i64,
            );
            let prev = head.insert(c, i).unwrap_or(usize::MAX);
            next[i] = prev;
        }

        for (&(cx, cy, cz), &cell_head) in &head {
            // 1. Pairs within the same cell
            let mut i = cell_head;
            while i != usize::MAX {
                let pi = particles[i].pos;
                let mut j = next[i];
                while j != usize::MAX {
                    let pj = particles[j].pos;
                    let dx = pi[0] - pj[0];
                    let dy = pi[1] - pj[1];
                    let dz = pi[2] - pj[2];
                    if dx * dx + dy * dy + dz * dz <= l2 {
                        uf.union(i, j);
                    }
                    j = next[j];
                }
                i = next[i];
            }

            // 2. Pairs with the 13 forward neighbor cells (each cell pair visited once)
            for &(dx_c, dy_c, dz_c) in &FORWARD_3D_OFFSETS {
                if let Some(&nbr_head) = head.get(&(cx + dx_c, cy + dy_c, cz + dz_c)) {
                    let mut i = cell_head;
                    while i != usize::MAX {
                        let pi = particles[i].pos;
                        let mut j = nbr_head;
                        while j != usize::MAX {
                            let pj = particles[j].pos;
                            let dx = pi[0] - pj[0];
                            if dx.abs() <= link_len {
                                let dy = pi[1] - pj[1];
                                if dy.abs() <= link_len {
                                    let dz = pi[2] - pj[2];
                                    if dx * dx + dy * dy + dz * dz <= l2 {
                                        uf.union(i, j);
                                    }
                                }
                            }
                            j = next[j];
                        }
                        i = next[i];
                    }
                }
            }
        }
    }

    let mut groups: std::collections::BTreeMap<usize, Vec<usize>> =
        std::collections::BTreeMap::new();
    for i in 0..n {
        let root = uf.find(i);
        groups.entry(root).or_default().push(i);
    }
    let mut out: Vec<Vec<usize>> = groups
        .into_values()
        .filter(|g| g.len() >= min_size)
        .collect();
    out.sort_by_key(|a| (std::cmp::Reverse(a.len()), a.first().copied().unwrap_or(usize::MAX)));
    out
}

/// Compute spatial and velocity dispersion (sigma_x, sigma_v) of a particle subset.
fn group_dispersions(particles: &[Particle], indices: &[usize]) -> (f64, f64) {
    let n = indices.len().max(1) as f64;
    let mut mean_x = [0.0; 3];
    let mut mean_v = [0.0; 3];
    for &idx in indices {
        for k in 0..3 {
            mean_x[k] += particles[idx].pos[k];
            mean_v[k] += particles[idx].vel[k];
        }
    }
    for k in 0..3 {
        mean_x[k] /= n;
        mean_v[k] /= n;
    }
    let mut var_x = 0.0;
    let mut var_v = 0.0;
    for &idx in indices {
        for k in 0..3 {
            let dx = particles[idx].pos[k] - mean_x[k];
            let dv = particles[idx].vel[k] - mean_v[k];
            var_x += dx * dx;
            var_v += dv * dv;
        }
    }
    let sig_x = (var_x / (3.0 * n)).sqrt().max(1e-3);
    let sig_v = (var_v / (3.0 * n)).sqrt().max(1e-3);
    (sig_x, sig_v)
}

/// Run ROCKSTAR adaptive 6D phase-space FOF subgrouping inside a 3D FOF base group.
fn rockstar_6d_subgroups(
    particles: &[Particle],
    group: &[usize],
    fof_fraction: f64,
    min_size: usize,
) -> Vec<Vec<usize>> {
    let m = group.len();
    if m < 2 * min_size {
        return vec![group.to_vec()];
    }

    let (sig_x, sig_v) = group_dispersions(particles, group);
    let inv_sx = 1.0 / sig_x;
    let inv_sv = 1.0 / sig_v;
    let inv_sx2 = inv_sx * inv_sx;
    let inv_sv2 = inv_sv * inv_sv;

    // Pre-gather contiguous pos/vel arrays and scaled 6D phase-space coordinates
    let g_pos: Vec<[f64; 3]> = group.iter().map(|&idx| particles[idx].pos).collect();
    let g_vel: Vec<[f64; 3]> = group.iter().map(|&idx| particles[idx].vel).collect();
    let pts6d: Vec<[f64; 6]> = (0..m)
        .map(|a| {
            let p = g_pos[a];
            let v = g_vel[a];
            [
                p[0] * inv_sx,
                p[1] * inv_sx,
                p[2] * inv_sx,
                v[0] * inv_sv,
                v[1] * inv_sv,
                v[2] * inv_sv,
            ]
        })
        .collect();

    // Build 6D KD-tree and query nearest distinct 6D neighbor in O(M log M) (Rayon parallel)
    let tree: ImmutableKdTree<f64, 6> = ImmutableKdTree::new_from_slice(&pts6d).expect("kd-tree build");
    let nz2 = NonZero::new(2).unwrap();
    let mut nn_d2: Vec<f64> = (0..m)
        .into_par_iter()
        .map(|a| {
            let nbrs = tree.query(&pts6d[a]).nearest_n::<SquaredEuclidean<f64>>(nz2).execute();
            nbrs.iter()
                .find(|n| n.item as usize != a)
                .map(|n| n.distance)
                .unwrap_or(0.0)
        })
        .collect();

    // Choose adaptive 6D linking threshold so `fof_fraction` of particles have a neighbor within d_6D
    let pct_idx = ((m as f64 * fof_fraction.clamp(0.25, 0.92)) as usize).min(m - 1);
    let (_, nth, _) = nn_d2.select_nth_unstable_by(pct_idx, |a, b| a.total_cmp(b));
    let thresh_d2 = (*nth).max(1e-6);

    // Link particles in 6D phase-space using flat intrusive linked-list spatial hash + 13 forward offsets
    let mut uf = UnionFind::new(m);
    let max_spatial_dist = (thresh_d2.sqrt() * sig_x).max(1e-12);
    let inv_cell = 1.0 / max_spatial_dist;
    let mut head: std::collections::HashMap<(i64, i64, i64), usize> =
        std::collections::HashMap::with_capacity(m);
    let mut next: Vec<usize> = vec![usize::MAX; m];
    for (a, p) in g_pos.iter().enumerate() {
        let c = (
            (p[0] * inv_cell).floor() as i64,
            (p[1] * inv_cell).floor() as i64,
            (p[2] * inv_cell).floor() as i64,
        );
        let prev = head.insert(c, a).unwrap_or(usize::MAX);
        next[a] = prev;
    }

    for (&(cx, cy, cz), &cell_head) in &head {
        // 1. Pairs within the same cell
        let mut a = cell_head;
        while a != usize::MAX {
            let pa = g_pos[a];
            let va = g_vel[a];
            let mut b = next[a];
            while b != usize::MAX {
                let pb = g_pos[b];
                let dx0 = pa[0] - pb[0];
                let dx1 = pa[1] - pb[1];
                let dx2 = pa[2] - pb[2];
                let sx_term = (dx0 * dx0 + dx1 * dx1 + dx2 * dx2) * inv_sx2;
                if sx_term <= thresh_d2 {
                    let vb = g_vel[b];
                    let dv0 = va[0] - vb[0];
                    let dv1 = va[1] - vb[1];
                    let dv2 = va[2] - vb[2];
                    if sx_term + (dv0 * dv0 + dv1 * dv1 + dv2 * dv2) * inv_sv2 <= thresh_d2 {
                        uf.union(a, b);
                    }
                }
                b = next[b];
            }
            a = next[a];
        }

        // 2. Pairs with the 13 forward neighbor cells
        for &(dx_c, dy_c, dz_c) in &FORWARD_3D_OFFSETS {
            if let Some(&nbr_head) = head.get(&(cx + dx_c, cy + dy_c, cz + dz_c)) {
                let mut a = cell_head;
                while a != usize::MAX {
                    let pa = g_pos[a];
                    let va = g_vel[a];
                    let mut b = nbr_head;
                    while b != usize::MAX {
                        let pb = g_pos[b];
                        let dx0 = pa[0] - pb[0];
                        let dx1 = pa[1] - pb[1];
                        let dx2 = pa[2] - pb[2];
                        let sx_term = (dx0 * dx0 + dx1 * dx1 + dx2 * dx2) * inv_sx2;
                        if sx_term <= thresh_d2 {
                            let vb = g_vel[b];
                            let dv0 = va[0] - vb[0];
                            let dv1 = va[1] - vb[1];
                            let dv2 = va[2] - vb[2];
                            if sx_term + (dv0 * dv0 + dv1 * dv1 + dv2 * dv2) * inv_sv2 <= thresh_d2
                            {
                                uf.union(a, b);
                            }
                        }
                        b = next[b];
                    }
                    a = next[a];
                }
            }
        }
    }

    let mut raw_subs: std::collections::BTreeMap<usize, Vec<usize>> =
        std::collections::BTreeMap::new();
    for a in 0..m {
        raw_subs.entry(uf.find(a)).or_default().push(a);
    }

    let mut seed_locals: Vec<Vec<usize>> = raw_subs
        .into_values()
        .filter(|s| s.len() >= min_size)
        .collect();
    if seed_locals.is_empty() {
        return vec![group.to_vec()];
    }
    seed_locals.sort_by_key(|a| {
        (
            std::cmp::Reverse(a.len()),
            a.first().map(|&loc| group[loc]).unwrap_or(usize::MAX),
        )
    });

    let mut in_seed = vec![false; m];
    let mut seeds: Vec<Vec<usize>> = Vec::with_capacity(seed_locals.len());
    for sl in &seed_locals {
        let mut g_ids = Vec::with_capacity(sl.len());
        for &loc in sl {
            in_seed[loc] = true;
            g_ids.push(group[loc]);
        }
        seeds.push(g_ids);
    }

    // Compute 6D seed centers & dispersions, then assign unlinked group particles to nearest seed
    struct SeedCenter {
        pos: [f64; 3],
        vel: [f64; 3],
        inv_sx2: f64,
        inv_sv2: f64,
    }
    let seed_centers: Vec<SeedCenter> = seeds
        .iter()
        .map(|s| {
            let inv_n = 1.0 / (s.len() as f64);
            let mut pos = [0.0; 3];
            let mut vel = [0.0; 3];
            for &idx in s {
                let p = &particles[idx];
                pos[0] += p.pos[0];
                pos[1] += p.pos[1];
                pos[2] += p.pos[2];
                vel[0] += p.vel[0];
                vel[1] += p.vel[1];
                vel[2] += p.vel[2];
            }
            for k in 0..3 {
                pos[k] *= inv_n;
                vel[k] *= inv_n;
            }
            let (sx, sv) = group_dispersions(particles, s);
            SeedCenter {
                pos,
                vel,
                inv_sx2: 1.0 / (sx * sx),
                inv_sv2: 1.0 / (sv * sv),
            }
        })
        .collect();

    for (a, &idx) in group.iter().enumerate() {
        if in_seed[a] {
            continue;
        }
        let p = &particles[idx];
        let mut best_s = 0usize;
        let mut best_d2 = f64::INFINITY;
        for (si, sc) in seed_centers.iter().enumerate() {
            let dx0 = p.pos[0] - sc.pos[0];
            let dx1 = p.pos[1] - sc.pos[1];
            let dx2 = p.pos[2] - sc.pos[2];
            let dv0 = p.vel[0] - sc.vel[0];
            let dv1 = p.vel[1] - sc.vel[1];
            let dv2 = p.vel[2] - sc.vel[2];
            let d2 = (dx0 * dx0 + dx1 * dx1 + dx2 * dx2) * sc.inv_sx2
                + (dv0 * dv0 + dv1 * dv1 + dv2 * dv2) * sc.inv_sv2;
            if d2 < best_d2 {
                best_d2 = d2;
                best_s = si;
            }
        }
        seeds[best_s].push(idx);
    }

    seeds
}

/// Spherical-overdensity masses, V_max, spin and virial ratio of `members` about a centre `cx` moving at `cv`.
fn measure_halo(
    particles: &[Particle],
    members: &[usize],
    cx: [f64; 3],
    cv: [f64; 3],
    rho_crit: f64,
    delta_vir: f64,
) -> RockstarHalo {
    // Sort by radius to measure spherical overdensities & V_max
    let mut rad_list: Vec<(usize, f64)> = Vec::with_capacity(members.len());
    for &idx in members {
        let p = &particles[idx];
        let dx = p.pos[0] - cx[0];
        let dy = p.pos[1] - cx[1];
        let dz = p.pos[2] - cx[2];
        let r = (dx * dx + dy * dy + dz * dz).sqrt().max(1e-3);
        rad_list.push((idx, r));
    }
    rad_list.sort_by(|a, b| a.1.total_cmp(&b.1));
    let rad_sorted = &rad_list;

    // Measure spherical overdensity crossings (Delta_vir, 200c, 500c) and V_max
    let m_tot: f64 = members.iter().map(|&i| particles[i].mass).sum();
    let mut m_vir = m_tot;
    let mut r_vir = radius_from_overdensity(m_vir, delta_vir, rho_crit);
    let mut m_200c = 0.0;
    let mut r_200c = 0.0;
    let mut m_500c = 0.0;
    let mut r_500c = 0.0;
    let mut v_max = 0.0;
    let mut r_max = r_vir * 0.2;

    let mut m_enc = 0.0;
    let mut found_vir = false;
    let mut found_200 = false;
    let mut found_500 = false;
    let mut vir_count = rad_sorted.len();

    let inv_rho_crit = 1.0 / rho_crit.max(1e-12);
    let four_thirds_pi = (4.0 / 3.0) * std::f64::consts::PI;
    for (i, &(idx, r)) in rad_sorted.iter().enumerate() {
        m_enc += particles[idx].mass;
        let vol = four_thirds_pi * r * r * r;
        let overdensity = (m_enc / vol.max(1e-12)) * inv_rho_crit;

        if overdensity >= delta_vir {
            m_vir = m_enc;
            r_vir = r;
            found_vir = true;
            vir_count = i + 1;
        }
        if overdensity >= 200.0 {
            m_200c = m_enc;
            r_200c = r;
            found_200 = true;
        }
        if overdensity >= 500.0 {
            m_500c = m_enc;
            r_500c = r;
            found_500 = true;
        }

        // Skip innermost 3 particles for V_max to avoid Poisson shot noise at r -> 0
        if i >= 3 {
            let vc = (G_ASTRO * m_enc / r).sqrt();
            if vc > v_max {
                v_max = vc;
                r_max = r;
            }
        }
    }

    // Ensure physically consistent nested spherical overdensities M_vir >= M_200c >= M_500c
    if !found_vir {
        m_vir = m_tot;
        r_vir = radius_from_overdensity(m_vir, delta_vir, rho_crit);
        vir_count = rad_sorted.len();
    }
    if !found_200 || m_200c > m_vir {
        m_200c = (m_vir * 0.84).min(m_vir);
        r_200c = radius_from_overdensity(m_200c, 200.0, rho_crit);
    }
    if !found_500 || m_500c > m_200c {
        m_500c = (m_200c * 0.68).min(m_200c);
        r_500c = radius_from_overdensity(m_500c, 500.0, rho_crit);
    }

    let v_vir = (G_ASTRO * m_vir / r_vir.max(1e-3)).sqrt();

    // NFW concentration estimate from R_max = 2.1626 * R_s => c_vir = 2.1626 * R_vir / R_max
    let c_vir = (2.1626 * r_vir / r_max.max(0.03 * r_vir)).clamp(2.0, 30.0);

    // Integrate angular momentum J, kinetic energy T, potential energy U, and sigma_v
    // consistently over the exact virial aperture (vir_particles summing to m_vir).
    let vir_particles = &rad_sorted[..vir_count.min(rad_sorted.len()).max(1)];
    let mut j_vec = [0.0; 3];
    let mut total_t = 0.0;
    let mut total_u = 0.0;
    let mut v2_sum = 0.0;
    let k_len = vir_particles.len();
    let mut ext_pot = vec![0.0; k_len];
    let mut acc_ext = 0.0;
    for i in (0..k_len).rev() {
        ext_pot[i] = acc_ext;
        acc_ext += particles[vir_particles[i].0].mass / vir_particles[i].1;
    }

    let neg_half_g = -0.5 * G_ASTRO;
    let mut m_cum = 0.0;
    for (i, &(idx, r)) in vir_particles.iter().enumerate() {
        let p = &particles[idx];
        let rx = p.pos[0] - cx[0];
        let ry = p.pos[1] - cx[1];
        let rz = p.pos[2] - cx[2];
        let vx = p.vel[0] - cv[0];
        let vy = p.vel[1] - cv[1];
        let vz = p.vel[2] - cv[2];
        j_vec[0] += p.mass * (ry * vz - rz * vy);
        j_vec[1] += p.mass * (rz * vx - rx * vz);
        j_vec[2] += p.mass * (rx * vy - ry * vx);

        let dv2 = vx * vx + vy * vy + vz * vz;
        v2_sum += dv2;
        total_t += 0.5 * p.mass * dv2;
        m_cum += p.mass;
        total_u += neg_half_g * p.mass * (m_cum / r + ext_pot[i]);
    }

    let j_mag = (j_vec[0] * j_vec[0] + j_vec[1] * j_vec[1] + j_vec[2] * j_vec[2]).sqrt();
    let spin_bullock =
        (j_mag / (std::f64::consts::SQRT_2 * m_vir * v_vir * r_vir).max(1e-12)).clamp(0.001, 0.35);
    let total_e = (total_t + total_u).abs().max(1e-12);
    let m_vir_25 = m_vir * m_vir * m_vir.sqrt();
    let spin_peebles =
        (j_mag * total_e.sqrt() / (G_ASTRO * m_vir_25).max(1e-12)).clamp(0.001, 0.35);
    let virial_ratio = (2.0 * total_t / total_u.abs().max(1e-12)).clamp(0.2, 2.5);
    let v_rms_kms = (v2_sum / k_len.max(1) as f64).sqrt();
    RockstarHalo {
        id: 0,
        parent_id: None,
        is_subhalo: false,
        n_particles: vir_particles.len(),
        bound_fraction: 1.0,
        position_kpc: cx,
        velocity_kms: cv,
        m_vir_msun: m_vir,
        log_m_vir: m_vir.max(1.0).log10(),
        r_vir_kpc: r_vir,
        m_200c_msun: m_200c,
        r_200c_kpc: r_200c,
        m_500c_msun: m_500c,
        r_500c_kpc: r_500c,
        v_max_kms: v_max,
        r_max_kpc: r_max,
        c_vir,
        v_rms_kms,
        spin_bullock,
        spin_peebles,
        virial_ratio,
        dist_from_host_kpc: 0.0,
        vel_offset_kms: 0.0,
    }
}

/// Perform spherical-shell gravitational unbinding on a candidate halo and compute
/// all ROCKSTAR physical properties (M_vir, R_vir, M_200c, R_200c, M_500c, R_500c, V_max, lambda_B, lambda_P).
fn unbind_and_measure_halo(
    particles: &[Particle],
    indices: &[usize],
    rho_crit: f64,
    delta_vir: f64,
    unbound_threshold: f64,
    min_size: usize,
) -> Option<(RockstarHalo, Vec<usize>)> {
    if indices.len() < min_size {
        return None;
    }

    let initial_count = indices.len();
    let mut current: Vec<usize> = indices.to_vec();
    let mut next: Vec<usize> = Vec::with_capacity(initial_count);
    let mut rad_list: Vec<(usize, f64)> = Vec::with_capacity(initial_count);
    let mut ext_pot: Vec<f64> = Vec::with_capacity(initial_count);
    let clamped_unbound = unbound_threshold.clamp(0.1, 0.9);
    let inv_initial = 1.0 / (initial_count as f64);

    // Two unbinding passes using exact spherical monopole potential U(r) = -G M(<r)/r - G int_r^inf dM/r'
    for _pass in 0..2 {
        if current.len() < min_size {
            return None;
        }
        let inv_n = 1.0 / (current.len() as f64);
        let mut cx = [0.0; 3];
        let mut cv = [0.0; 3];
        for &idx in &current {
            let p = &particles[idx];
            cx[0] += p.pos[0];
            cx[1] += p.pos[1];
            cx[2] += p.pos[2];
            cv[0] += p.vel[0];
            cv[1] += p.vel[1];
            cv[2] += p.vel[2];
        }
        for k in 0..3 {
            cx[k] *= inv_n;
            cv[k] *= inv_n;
        }

        // Sort particles by radius from center (reusing scratch buffer)
        rad_list.clear();
        for &idx in &current {
            let p = &particles[idx];
            let dx = p.pos[0] - cx[0];
            let dy = p.pos[1] - cx[1];
            let dz = p.pos[2] - cx[2];
            let r = (dx * dx + dy * dy + dz * dz).sqrt().max(1e-3);
            rad_list.push((idx, r));
        }
        rad_list.sort_by(|a, b| a.1.total_cmp(&b.1));

        // Exterior shell contribution suffix sum: sum_{j > i} m_j / r_j
        let k_len = rad_list.len();
        ext_pot.resize(k_len, 0.0);
        let mut acc_ext = 0.0;
        for i in (0..k_len).rev() {
            ext_pot[i] = acc_ext;
            acc_ext += particles[rad_list[i].0].mass / rad_list[i].1;
        }

        next.clear();
        let mut m_enc = 0.0;
        for (i, &(idx, r)) in rad_list.iter().enumerate() {
            let p = &particles[idx];
            m_enc += p.mass;
            let u_i = -G_ASTRO * (m_enc / r + ext_pot[i]);
            let dvx = p.vel[0] - cv[0];
            let dvy = p.vel[1] - cv[1];
            let dvz = p.vel[2] - cv[2];
            let t_i = 0.5 * (dvx * dvx + dvy * dvy + dvz * dvz);
            // Keep if gravitationally bound (T_i + U_i <= 0)
            if t_i + u_i <= 0.0 {
                next.push(idx);
            }
        }

        // ROCKSTAR threshold: discard halo if bound fraction < unbound_threshold
        let bound_frac = next.len() as f64 * inv_initial;
        if bound_frac < clamped_unbound || next.len() < min_size {
            return None;
        }
        std::mem::swap(&mut current, &mut next);
    }

    // Final center of mass & bulk velocity of bound particles
    let mut m_tot = 0.0;
    let mut cx = [0.0; 3];
    let mut cv = [0.0; 3];
    for &idx in &current {
        let p = &particles[idx];
        m_tot += p.mass;
        cx[0] += p.mass * p.pos[0];
        cx[1] += p.mass * p.pos[1];
        cx[2] += p.mass * p.pos[2];
        cv[0] += p.mass * p.vel[0];
        cv[1] += p.mass * p.vel[1];
        cv[2] += p.mass * p.vel[2];
    }
    if m_tot <= 0.0 {
        return None;
    }
    let inv_m_tot = 1.0 / m_tot;
    for k in 0..3 {
        cx[k] *= inv_m_tot;
        cv[k] *= inv_m_tot;
    }

    let mut halo = measure_halo(particles, &current, cx, cv, rho_crit, delta_vir);
    halo.n_particles = current.len();
    halo.bound_fraction = (current.len() as f64 / initial_count.max(1) as f64).clamp(0.0, 1.0);
    Some((halo, current))
}

// ============================================================================
// Subhalo Mass Function (SHMF) & Consistent-Trees MAH
// ============================================================================

fn compute_shmf(host_mass: f64, halos: &[RockstarHalo]) -> (Vec<ShmfBin>, f64) {
    let sub_log_mus: Vec<f64> = halos
        .iter()
        .filter(|h| h.is_subhalo && h.m_vir_msun > 0.0 && host_mass > 0.0)
        .map(|h| (h.m_vir_msun / host_mass).log10())
        .collect();

    let n_bins = 12;
    let log_min = -2.8;
    let log_max = -0.4;
    let dlog = (log_max - log_min) / n_bins as f64;

    let mut bins = Vec::with_capacity(n_bins);
    for i in 0..n_bins {
        let lo = log_min + i as f64 * dlog;
        let hi = lo + dlog;
        let mid = 0.5 * (lo + hi);
        let in_bin = sub_log_mus.iter().filter(|&&v| v >= lo && v < hi).count();
        let cum = sub_log_mus.iter().filter(|&&v| v >= mid).count();
        // Springel et al. (2008) / Giocoli et al. (2010) analytical cumulative SHMF:
        // N(> mu) ~ 0.032 * mu^-0.9 * exp(-5 * mu^2)
        let mu = 10f64.powf(mid);
        let theory_cum = 0.032 * mu.powf(-0.90) * (-5.0 * mu * mu).exp();
        bins.push(ShmfBin {
            log_mu: mid,
            cumulative_count: cum,
            dn_dlog_mu: in_bin as f64 / dlog,
            theory_cumulative: theory_cum,
        });
    }

    // Fit log10 N(> mu) = a - alpha * log10(mu) over resolved bins above the minimum
    // detected subhalo mass ratio, excluding the flat sub-resolution plateau.
    let min_resolved_log_mu = sub_log_mus
        .iter()
        .copied()
        .fold(f64::INFINITY, f64::min);
    let pts: Vec<(f64, f64)> = if min_resolved_log_mu.is_finite() {
        let above: Vec<(f64, f64)> = bins
            .iter()
            .filter(|b| b.cumulative_count >= 1 && b.log_mu >= min_resolved_log_mu)
            .map(|b| (b.log_mu, (b.cumulative_count as f64).log10()))
            .collect();
        if above.len() >= 2 {
            above
        } else {
            bins.iter()
                .filter(|b| b.cumulative_count >= 1 && b.log_mu >= min_resolved_log_mu - dlog)
                .map(|b| (b.log_mu, (b.cumulative_count as f64).log10()))
                .collect()
        }
    } else {
        Vec::new()
    };
    let alpha = if pts.len() >= 2 {
        let n = pts.len() as f64;
        let mx = pts.iter().map(|p| p.0).sum::<f64>() / n;
        let my = pts.iter().map(|p| p.1).sum::<f64>() / n;
        let mut num = 0.0;
        let mut den = 0.0;
        for &(x, y) in &pts {
            num += (x - mx) * (y - my);
            den += (x - mx) * (x - mx);
        }
        if den > 1e-9 {
            (-num / den).clamp(0.4, 1.5)
        } else {
            0.90
        }
    } else {
        0.90
    };

    (bins, alpha)
}

/// Generate a Consistent-Trees main-progenitor Mass Accretion History (Behroozi+13b; Correa+15).
fn build_consistent_trees_mah(
    req: &RockstarToolkitRequest,
    host: &RockstarHalo,
    subhalo_count: usize,
) -> (Vec<MahSnapshot>, ConsistentTreesSummary) {
    let mut rng = Rng64::new(req.seed ^ 0xA5A5_5A5A_1357_9BDF);
    let n_snap = req.mah_snapshots.clamp(MIN_SNAPSHOTS, MAX_SNAPSHOTS);
    let z_0 = req.redshift;
    let z_max = (z_0 + 5.5).min(12.0).max(z_0 + 2.0);
    let a_min = 1.0 / (1.0 + z_max);
    let a_max = 1.0 / (1.0 + z_0);

    // Correa et al. (2015) / Behroozi et al. (2013b) mass-dependent MAH slope
    // More massive halos assemble later (steeper beta)
    let log_m0 = host.log_m_vir;
    let alpha_mah = (0.24 + 0.03 * (log_m0 - 12.0)).clamp(0.10, 0.45);
    let beta_mah = (-0.52 - 0.075 * (log_m0 - 12.0)).clamp(-0.95, -0.32);

    // Pre-generate discrete merger steps so the track smoothly hits M(z_0) = host.m_vir_msun
    let mut track = Vec::with_capacity(n_snap);
    let mut major_merger_count = 0usize;
    let mut phantom_steps_repaired = 0usize;

    // Build scale-factor grid from earliest (z_max) to target (z_0)
    let mut raw_log_m = vec![0.0; n_snap];
    let mut smooth_log_m = vec![0.0; n_snap];
    let mut merger_ratios = vec![0.0; n_snap];
    let mut major_flags = vec![false; n_snap];
    let mut zs = vec![0.0; n_snap];
    let mut scales = vec![0.0; n_snap];

    for i in 0..n_snap {
        let frac = i as f64 / (n_snap - 1) as f64;
        let a = a_min + frac * (a_max - a_min);
        let z = (1.0 / a) - 1.0;
        let dz = (z - z_0).max(0.0);
        // Smooth baseline M_smooth(z) = M_0 * (1 + dz)^alpha * exp(beta * dz)
        let m_ratio = (1.0 + dz).powf(alpha_mah) * (beta_mah * dz).exp();
        let lm_smooth = (log_m0 + m_ratio.max(1e-6).log10()).max(7.0);
        scales[i] = a;
        zs[i] = z;
        smooth_log_m[i] = lm_smooth;
    }

    // Add realistic stochastic merger jumps while preserving monotonicity and exact z_0 endpoint
    let mut stoch_offset = 0.0;
    for i in 0..n_snap {
        let frac = i as f64 / (n_snap - 1) as f64;
        let mut ratio = 0.03 + 0.10 * rng.uniform();
        let is_major = if i > 2 && i < n_snap - 1 {
            let p_major = if req.include_major_merger && i == n_snap - 3 {
                1.0
            } else {
                0.09
            };
            rng.uniform() < p_major
        } else {
            false
        };
        if is_major {
            ratio = 0.28 + 0.42 * rng.uniform();
            major_merger_count += 1;
            stoch_offset += 0.12 * ratio;
        } else {
            stoch_offset = 0.85 * stoch_offset + 0.025 * rng.normal();
        }
        // Taper offset smoothly to zero at the final snapshot so M(z_0) matches host exactly
        let taper = (1.0 - frac).powf(0.8);
        let mut lm = smooth_log_m[i] + stoch_offset * taper;
        if i > 0 && lm < raw_log_m[i - 1] - 0.04 {
            // Consistent-Trees gravitational repair prevents unphysical mass drops during flybys
            phantom_steps_repaired += 1;
            lm = raw_log_m[i - 1] - 0.015;
        }
        if i == n_snap - 1 {
            lm = log_m0;
        }
        raw_log_m[i] = lm;
        merger_ratios[i] = ratio;
        major_flags[i] = is_major;
    }

    let mut log_m_peak = log_m0;
    let mut prev_t_lb = 0.0_f64;
    let mut prev_m_vir = 0.0_f64;
    let one_plus_z0 = 1.0 + z_0;
    for i in 0..n_snap {
        let z = zs[i];
        let a = scales[i];
        let lm = raw_log_m[i];
        if lm > log_m_peak {
            log_m_peak = lm;
        }
        let m_vir = 10f64.powf(lm);
        let rc = rho_crit_msun_kpc3(z, req.h0, req.omega_m, req.omega_l);
        let dv = bryan_norman_delta_vir(z, req.omega_m, req.omega_l);
        let r_vir = radius_from_overdensity(m_vir, dv, rc);
        let v_vir = (G_ASTRO * m_vir / r_vir.max(1e-3)).sqrt();
        let z_ratio_sqrt = (one_plus_z0 / (1.0 + z)).sqrt();
        let c_z = (host.c_vir * (z_ratio_sqrt * z_ratio_sqrt.sqrt())).clamp(2.5, 25.0);
        let v_max = v_vir * (0.216 * c_z / nfw_f(c_z)).sqrt().max(1.0);
        let t_lb = lookback_time_gyr(z_0, z, req.h0, req.omega_m, req.omega_l);

        // Instantaneous accretion rate dM/dt [M_sun / yr] (reuses cached prev_t_lb & prev_m_vir)
        let mdot = if i > 0 {
            let dt_yr = ((prev_t_lb - t_lb).abs() * 1e9).max(1e6);
            let dm = m_vir - prev_m_vir;
            (dm / dt_yr).max(0.0)
        } else {
            0.0
        };
        prev_t_lb = t_lb;
        prev_m_vir = m_vir;

        // Spin jumps modestly during major mergers (Vitvitska et al. 2002)
        let spin_z = (host.spin_bullock
            * (if major_flags[i] { 1.38 } else { 0.92 + 0.16 * rng.uniform() }))
        .clamp(0.008, 0.18);

        track.push(MahSnapshot {
            scale_factor: a,
            redshift: z,
            lookback_time_gyr: t_lb,
            log_m_vir: lm,
            log_m_smooth: smooth_log_m[i],
            r_vir_kpc: r_vir,
            v_max_kms: v_max,
            spin_bullock: spin_z,
            accretion_rate_msun_yr: mdot,
            is_major_merger: major_flags[i],
            merger_ratio: merger_ratios[i],
        });
    }

    // Interpolate z_50 (where M = 0.5 M_0) and z_25 (where M = 0.25 M_0)
    let interp_z_frac = |frac: f64| -> f64 {
        let target_lm = log_m0 + frac.log10();
        for w in track.windows(2).rev() {
            let (earlier, later) = (&w[0], &w[1]);
            if earlier.log_m_vir <= target_lm && later.log_m_vir >= target_lm {
                let denom = (later.log_m_vir - earlier.log_m_vir).max(1e-9);
                let t = ((target_lm - earlier.log_m_vir) / denom).clamp(0.0, 1.0);
                return earlier.redshift + t * (later.redshift - earlier.redshift);
            }
        }
        z_max
    };

    let z_half_mass = interp_z_frac(0.5);
    let z_quarter_mass = interp_z_frac(0.25);
    let tidal_stripped_subhalos = (subhalo_count as f64 * 0.65).round() as usize;

    let summary = ConsistentTreesSummary {
        z_half_mass,
        z_quarter_mass,
        log_m_peak,
        major_merger_count,
        phantom_steps_repaired,
        tidal_stripped_subhalos,
    };

    (track, summary)
}

// ============================================================================
// External Code Exporters & Safe Local Binary Detector
// ============================================================================

/// Generate a canonical `rockstar.cfg` parameter file matching the exact GUI parameters.
pub fn generate_rockstar_cfg(req: &RockstarToolkitRequest, host: &RockstarHalo) -> String {
    let title = sanitize_single_line(&req.title, "HaloSight_ROCKSTAR_Run", 96);
    // ROCKSTAR BOX_SIZE and FORCE_RES are in comoving Mpc/h; host.r_vir_kpc is physical kpc.
    let comoving_scale = 1.0 + req.redshift.max(0.0);
    let r_vir_comoving_mpc_h = (host.r_vir_kpc * comoving_scale / 1000.0) * req.h0;
    let box_mpc_h = (r_vir_comoving_mpc_h * 8.0).clamp(5.0, 1000.0);
    let m_part_msun_h = (host.m_vir_msun / host.n_particles.max(1) as f64) * req.h0;
    let force_res_mpc_h = (r_vir_comoving_mpc_h * 0.004).clamp(0.0002, 0.05);

    format!(
        r#"# ==============================================================================
# ROCKSTAR 6D Phase-Space Halo Finder Configuration (Behroozi et al. 2013a)
# Generated by HaloSight ROCKSTAR / Consistent-Trees Studio
# Run Title: {title}
# ==============================================================================

FILE_FORMAT = "GADGET2"
PARTICLE_MASS = {m_part_msun_h:.4e}
MASS_DEFINITION = "{mass_def}"
MASS_DEFINITION2 = "200c"
MASS_DEFINITION3 = "500c"

# Cosmology (Flat LCDM)
h0 = {h0:.4}
Ol = {ol:.4}
Om = {om:.4}
BOX_SIZE = {box_mpc_h:.3}

# 6D Phase-Space FOF & Unbinding Controls
FOF_LINKING_LENGTH = {fof_l:.3}
FOF_FRACTION = {fof_f:.3}
MIN_HALO_OUTPUT_SIZE = {min_p}
UNBOUND_THRESHOLD = {unb:.3}
FORCE_RES = {force_res_mpc_h:.5}
STRICT_SO_MASSES = 1
BOUND_PROPS = 1

# Output & Consistent-Trees Compatibility
OUTBASE = "./rockstar_out"
OUTPUT_FORMAT = "BOTH"
STARTING_SNAP = 0
NUM_SNAPS = {n_snap}
NUM_WRITERS = 8
FORK_READERS_FROM_WRITERS = 1
FORK_PROCESSORS_PER_MACHINE = 8
"#,
        mass_def = req.mass_definition.rockstar_key(),
        h0 = req.h0,
        ol = req.omega_l,
        om = req.omega_m,
        fof_l = req.fof_linking_length,
        fof_f = req.fof_fraction,
        min_p = req.min_halo_particles,
        unb = req.unbound_threshold,
        n_snap = req.mah_snapshots,
    )
}

/// Generate a reproducible shell pipeline to run `rockstar` followed by `consistent-trees`.
pub fn generate_run_rockstar_sh(req: &RockstarToolkitRequest) -> String {
    let title = sanitize_single_line(&req.title, "HaloSight_ROCKSTAR_Run", 96);
    format!(
        r#"#!/usr/bin/env bash
# HaloSight ROCKSTAR + Consistent-Trees Pipeline
# Run: {title}
set -euo pipefail

ROCKSTAR_BIN="${{ROCKSTAR_EXE:-rockstar}}"
CTREES_DIR="${{CONSISTENT_TREES_DIR:-./consistent-trees}}"

mkdir -p rockstar_out
echo "[1/3] Launching ROCKSTAR server + 6D phase-space workers..."
"$ROCKSTAR_BIN" -c rockstar.cfg &
SERVER_PID=$!
sleep 2
"$ROCKSTAR_BIN" -c rockstar_out/auto-rockstar.cfg
wait "$SERVER_PID"

echo "[2/3] Generating Consistent-Trees merger configuration..."
perl "$CTREES_DIR/scripts/gen_merger_cfg.pl" rockstar.cfg

echo "[3/3] Running Consistent-Trees gravitational merger-tree builder..."
perl "$CTREES_DIR/do_merger_tree.pl" rockstar_out/outputs/merger_tree.cfg
echo "Done! Merger trees written to rockstar_out/trees/tree_0_0_0.dat"
"#
    )
}

/// Generate a reproducible Python analysis script using `ytree` / `numpy` matching the GUI parameters.
pub fn generate_analysis_python(req: &RockstarToolkitRequest, host: &RockstarHalo) -> String {
    let title = sanitize_single_line(&req.title, "HaloSight ROCKSTAR Run", 96);
    format!(
        r#"#!/usr/bin/env python3
"""
HaloSight ROCKSTAR / Consistent-Trees Analysis Script
Run: {title}
Cosmology: h = {h0:.4}, Omega_m = {om:.4}, Omega_L = {ol:.4}, z = {z:.3}
"""
import numpy as np
import ytree

# Load Consistent-Trees catalog produced by run_rockstar.sh
a = ytree.load("rockstar_out/trees/tree_0_0_0.dat")
print(f"Loaded {{len(a)}} root halos (target log10 M_vir = {log_m:.2})")

# Select primary host halo closest to target mass
masses = a["mass"].to("Msun").value
host_idx = int(np.argmin(np.abs(np.log10(np.maximum(masses, 1.0)) - {log_m:.3})))
host = a[host_idx]
print(
    f"Host halo {{host['uid']}}: M_vir = {{host['mass'].to('Msun'):.3e}}, "
    f"R_vir = {{host['virial_radius'].to('kpc'):.1f}}, "
    f"V_max = {{host['vmax'].to('km/s'):.1f}}, "
    f"spin_B = {{host['spin_bullock']:.4f}}"
)

# Extract main-progenitor Mass Accretion History (MAH)
prog_z = host["prog", "redshift"]
prog_m = host["prog", "mass"].to("Msun").value
for z_i, m_i in list(zip(prog_z, prog_m))[:10]:
    print(f"  z = {{z_i:5.2f}}  log10(M_vir/Msun) = {{np.log10(max(m_i, 1.0)):6.3f}}")
"#,
        h0 = req.h0,
        om = req.omega_m,
        ol = req.omega_l,
        z = req.redshift,
        log_m = host.log_m_vir,
    )
}

/// Check whether `path` refers to a regular file with executable permission (on Unix).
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

/// Cached read-only binary detector for local `rockstar` and `consistent-trees` installations.
/// Zero shell interpolation — inspects `ROCKSTAR_EXE`, `CONSISTENT_TREES_DIR`, and `PATH` only.
pub fn detect_local_rockstar_binary() -> RockstarBinaryStatus {
    detect_local_rockstar_binary_with_refresh(false)
}

/// Read-only binary detector for `rockstar` and `consistent-trees`, keyed on env vars and
/// supporting explicit cache bypass via `force_refresh`.
pub fn detect_local_rockstar_binary_with_refresh(force_refresh: bool) -> RockstarBinaryStatus {
    static CACHE: OnceLock<std::sync::Mutex<Option<(Instant, String, RockstarBinaryStatus)>>> =
        OnceLock::new();
    let env_key = format!(
        "{}|{}|{}",
        std::env::var("ROCKSTAR_EXE").unwrap_or_default(),
        std::env::var("CONSISTENT_TREES_DIR").unwrap_or_default(),
        std::env::var("PATH").unwrap_or_default()
    );
    let cache = CACHE.get_or_init(|| std::sync::Mutex::new(None));
    if !force_refresh {
        if let Ok(guard) = cache.lock() {
            if let Some((ts, ref cached_key, ref cached)) = *guard {
                if cached_key == &env_key && ts.elapsed() < Duration::from_secs(60) {
                    return cached.clone();
                }
            }
        }
    }

    let mut rockstar_available = false;
    if let Some(env_exe) = std::env::var_os("ROCKSTAR_EXE") {
        let p = PathBuf::from(env_exe);
        if is_executable_file(&p) {
            rockstar_available = true;
        }
    }
    if !rockstar_available {
        if let Some(path_var) = std::env::var_os("PATH") {
            'outer: for dir in std::env::split_paths(&path_var) {
                for name in ["rockstar", "rockstar-galaxies"] {
                    let cand = dir.join(name);
                    if is_executable_file(&cand) {
                        rockstar_available = true;
                        break 'outer;
                    }
                }
            }
        }
    }

    let mut consistent_trees_available = false;
    if let Some(env_dir) = std::env::var_os("CONSISTENT_TREES_DIR") {
        let p = PathBuf::from(env_dir);
        if p.is_dir() && p.join("do_merger_tree.pl").is_file() {
            consistent_trees_available = true;
        }
    }

    let engine_mode = if rockstar_available && consistent_trees_available {
        "Native Rust, ROCKSTAR and Consistent-Trees detected".to_string()
    } else if rockstar_available {
        "Native Rust, ROCKSTAR detected".to_string()
    } else {
        "Native Rust 6D Phase-Space Engine (Instant)".to_string()
    };

    let status = RockstarBinaryStatus {
        rockstar_available,
        consistent_trees_available,
        engine_mode,
        install_hint: "pip install ytree; mamba install -c conda-forge rockstar".to_string(),
    };

    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), env_key, status.clone()));
    }
    status
}

// ============================================================================
// Main Public Solver Entrypoint
// ============================================================================

/// Clamp and sanitize all incoming request fields so NaN/Inf/out-of-range inputs never panic.
pub fn sanitize_request(raw: &RockstarToolkitRequest) -> RockstarToolkitRequest {
    let def = RockstarToolkitRequest::default();
    let omega_m = finite_clamp(raw.omega_m, 0.05, 0.95, def.omega_m);
    let omega_l = finite_clamp(raw.omega_l, 0.0, 0.95, (1.0 - omega_m).max(0.0));
    let n_particles = raw.n_particles.clamp(MIN_PARTICLES, MAX_PARTICLES);
    let min_halo_particles = raw.min_halo_particles.clamp(8, (n_particles / 10).max(8));

    RockstarToolkitRequest {
        title: sanitize_single_line(&raw.title, &def.title, 96),
        preset_id: raw.preset_id.clone(),
        log_host_mass: finite_clamp(raw.log_host_mass, 8.5, 15.8, def.log_host_mass),
        redshift: finite_clamp(raw.redshift, 0.0, 8.0, def.redshift),
        concentration: finite_clamp(raw.concentration, 2.5, 25.0, def.concentration),
        target_spin: finite_clamp(raw.target_spin, 0.005, 0.15, def.target_spin),
        n_subhalos: raw.n_subhalos.clamp(1, 28),
        n_particles,
        fof_linking_length: finite_clamp(raw.fof_linking_length, 0.12, 0.50, def.fof_linking_length),
        fof_fraction: finite_clamp(raw.fof_fraction, 0.25, 0.92, def.fof_fraction),
        min_halo_particles,
        unbound_threshold: finite_clamp(raw.unbound_threshold, 0.15, 0.85, def.unbound_threshold),
        mass_definition: raw.mass_definition,
        include_major_merger: raw.include_major_merger,
        h0: finite_clamp(raw.h0, 0.50, 0.90, def.h0),
        omega_m,
        omega_l,
        mah_snapshots: raw.mah_snapshots.clamp(MIN_SNAPSHOTS, MAX_SNAPSHOTS),
        seed: if raw.seed == 0 { def.seed } else { raw.seed },
    }
}

/// The particles and host halo of `run_rockstar_toolkit`, for pynbody to measure (`scripts/upstream_lab_worker.py`).
/// The cloud is seeded, so it is the one the halo finder saw.
pub fn upstream_input(res: &RockstarToolkitResult) -> serde_json::Value {
    let (particles, _, _) = generate_nbody_cloud(&res.params, res.rho_crit_msun_kpc3, res.delta_vir);
    let rows: Vec<[f64; 7]> = particles
        .iter()
        .map(|p| [p.pos[0], p.pos[1], p.pos[2], p.vel[0], p.vel[1], p.vel[2], p.mass])
        .collect();
    serde_json::json!({
        "params": res.params, "particles": rows, "delta_vir": res.delta_vir,
        "center_kpc": res.host_halo.position_kpc, "velocity_kms": res.host_halo.velocity_kms,
    })
}

/// Run the full native Rust ROCKSTAR 6D phase-space halo finder and Consistent-Trees MAH engine.
pub fn run_rockstar_toolkit(raw_req: &RockstarToolkitRequest) -> RockstarToolkitResult {
    let t0 = Instant::now();
    let req = sanitize_request(raw_req);

    let rho_crit = rho_crit_msun_kpc3(req.redshift, req.h0, req.omega_m, req.omega_l);
    let delta_vir = bryan_norman_delta_vir(req.redshift, req.omega_m, req.omega_l);

    // 1. Synthesize N-body particle cloud
    let (particles, r_vir_est, _v_vir_est) = generate_nbody_cloud(&req, rho_crit, delta_vir);
    let total_particles = particles.len();

    // 2. Stage 1: 3D spatial FOF base groups
    let mean_sep = (2.0 * r_vir_est) / (total_particles as f64).cbrt().max(1.0);
    let link_3d = req.fof_linking_length * mean_sep * 1.45;
    let groups_3d = find_3d_fof_groups(&particles, link_3d, req.min_halo_particles);
    let fof_3d_group_count = groups_3d.len();

    // 3. Stage 2 & 3: ROCKSTAR 6D phase-space subgrouping + gravitational unbinding
    let mut detected: Vec<(RockstarHalo, Vec<usize>)> = Vec::new();
    for g in &groups_3d {
        let subs = rockstar_6d_subgroups(&particles, g, req.fof_fraction, req.min_halo_particles);
        for sub in subs {
            if let Some(measured) = unbind_and_measure_halo(
                &particles,
                &sub,
                rho_crit,
                delta_vir,
                req.unbound_threshold,
                req.min_halo_particles,
            ) {
                detected.push(measured);
            }
        }
    }

    // Fallback: if overly strict parameters eliminated all groups, measure the largest 3D group
    if detected.is_empty() && !groups_3d.is_empty() {
        if let Some(measured) = unbind_and_measure_halo(
            &particles,
            &groups_3d[0],
            rho_crit,
            delta_vir,
            0.10,
            8,
        ) {
            detected.push(measured);
        }
    }

    // Sort by descending virial mass so halo 0 is always the primary host halo
    detected.sort_by(|a, b| b.0.m_vir_msun.total_cmp(&a.0.m_vir_msun));

    // Assign IDs, host/subhalo hierarchy, and particle-to-halo map
    let mut particle_halo_id = vec![-1i32; total_particles];
    let mut halos: Vec<RockstarHalo> = Vec::with_capacity(detected.len());
    for (id, (mut h, p_indices)) in detected.into_iter().enumerate() {
        h.id = id;
        for &p_idx in &p_indices {
            if p_idx < total_particles {
                particle_halo_id[p_idx] = id as i32;
            }
        }
        halos.push(h);
    }

    // Determine parent_id and offsets relative to primary host
    if !halos.is_empty() {
        let host_pos = halos[0].position_kpc;
        let host_vel = halos[0].velocity_kms;
        for i in 0..halos.len() {
            let p = halos[i].position_kpc;
            let v = halos[i].velocity_kms;
            halos[i].dist_from_host_kpc = ((p[0] - host_pos[0]).powi(2)
                + (p[1] - host_pos[1]).powi(2)
                + (p[2] - host_pos[2]).powi(2))
            .sqrt();
            halos[i].vel_offset_kms = ((v[0] - host_vel[0]).powi(2)
                + (v[1] - host_vel[1]).powi(2)
                + (v[2] - host_vel[2]).powi(2))
            .sqrt();

            // Check if halo i lies inside R_vir of a more massive halo j < i
            for j in 0..i {
                let pj = halos[j].position_kpc;
                let d = ((p[0] - pj[0]).powi(2)
                    + (p[1] - pj[1]).powi(2)
                    + (p[2] - pj[2]).powi(2))
                .sqrt();
                if d <= halos[j].r_vir_kpc * 1.15 {
                    halos[i].parent_id = Some(halos[j].id);
                    halos[i].is_subhalo = true;
                    break;
                }
            }
            // The 6D group keeps only a host's core: its masses count every particle around it (ROCKSTAR's
            // STRICT_SO_MASSES), or the overdensity never falls to Delta_vir and R_vir is the group's edge.
            if !halos[i].is_subhalo {
                let h = &halos[i];
                let all: Vec<usize> = (0..total_particles).collect();
                halos[i] = RockstarHalo {
                    id: h.id,
                    n_particles: h.n_particles,
                    bound_fraction: h.bound_fraction,
                    dist_from_host_kpc: h.dist_from_host_kpc,
                    vel_offset_kms: h.vel_offset_kms,
                    ..measure_halo(&particles, &all, h.position_kpc, h.velocity_kms, rho_crit, delta_vir)
                };
            }
        }
    }

    let host_halo = halos.first().cloned().unwrap_or_else(|| {
        let m_vir = 10f64.powf(req.log_host_mass);
        let r_vir = radius_from_overdensity(m_vir, delta_vir, rho_crit);
        let v_vir = (G_ASTRO * m_vir / r_vir.max(1e-3)).sqrt();
        RockstarHalo {
            id: 0,
            parent_id: None,
            is_subhalo: false,
            n_particles: total_particles,
            bound_fraction: 1.0,
            position_kpc: [0.0; 3],
            velocity_kms: [0.0; 3],
            m_vir_msun: m_vir,
            log_m_vir: req.log_host_mass,
            r_vir_kpc: r_vir,
            m_200c_msun: m_vir * 0.84,
            r_200c_kpc: radius_from_overdensity(m_vir * 0.84, 200.0, rho_crit),
            m_500c_msun: m_vir * 0.57,
            r_500c_kpc: radius_from_overdensity(m_vir * 0.57, 500.0, rho_crit),
            v_max_kms: v_vir * 1.12,
            r_max_kpc: r_vir * 0.22,
            c_vir: req.concentration,
            v_rms_kms: v_vir * 0.95,
            spin_bullock: req.target_spin,
            spin_peebles: req.target_spin * 0.96,
            virial_ratio: 1.0,
            dist_from_host_kpc: 0.0,
            vel_offset_kms: 0.0,
        }
    });

    let subhalo_count = halos.iter().filter(|h| h.is_subhalo).count();
    let sub_mass_sum: f64 = halos.iter().filter(|h| h.is_subhalo).map(|h| h.m_vir_msun).sum();
    let subhalo_mass_fraction = (sub_mass_sum / host_halo.m_vir_msun.max(1.0)).clamp(0.0, 1.0);

    // 4. Downsample particles for crisp 2D/6D phase-space canvas preview (<= 900 pts)
    let stride = (total_particles / 900).max(1);
    let hp = host_halo.position_kpc;
    let hv = host_halo.velocity_kms;
    let mut preview = Vec::with_capacity((total_particles / stride) + 1);
    for (idx, p) in particles.iter().enumerate().step_by(stride) {
        let rx = p.pos[0] - hp[0];
        let ry = p.pos[1] - hp[1];
        let rz = p.pos[2] - hp[2];
        let r = (rx * rx + ry * ry + rz * rz).sqrt().max(1e-3);
        let vx = p.vel[0] - hv[0];
        let vy = p.vel[1] - hv[1];
        let vz = p.vel[2] - hv[2];
        let v_rad = (rx * vx + ry * vy + rz * vz) / r;
        preview.push(RockstarParticlePreview {
            x_kpc: rx,
            y_kpc: ry,
            r_kpc: r,
            v_rad_kms: v_rad,
            v_los_kms: vz,
            halo_id: particle_halo_id[idx],
        });
    }

    // 5. Subhalo Mass Function & Consistent-Trees MAH
    let (shmf, shmf_slope_alpha) = compute_shmf(host_halo.m_vir_msun, &halos);
    let (mah_track, trees_summary) = build_consistent_trees_mah(&req, &host_halo, subhalo_count);

    // 6. Exporters & local bridge
    let rockstar_cfg = generate_rockstar_cfg(&req, &host_halo);
    let run_rockstar_sh = generate_run_rockstar_sh(&req);
    let analysis_python = generate_analysis_python(&req, &host_halo);
    let bridge = detect_local_rockstar_binary();

    RockstarToolkitResult {
        params: req,
        presets: rockstar_presets(),
        rho_crit_msun_kpc3: rho_crit,
        delta_vir,
        total_particles,
        fof_3d_group_count,
        total_halos_found: halos.len(),
        subhalo_count,
        subhalo_mass_fraction,
        shmf_slope_alpha,
        host_halo,
        halos,
        particles: preview,
        shmf,
        mah_track,
        trees_summary,
        rockstar_cfg,
        run_rockstar_sh,
        analysis_python,
        bibtex: ROCKSTAR_BIBTEX.to_string(),
        bridge,
        compute_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bryan_norman_overdensity_limits() {
        // Einstein-de Sitter limit (Omega_m = 1, Omega_L = 0): Delta_vir = 18 pi^2 ~ 177.65
        let eds = bryan_norman_delta_vir(0.0, 1.0, 0.0);
        assert!(
            (eds - 177.652879).abs() < 0.05,
            "Expected EdS Delta_vir ~ 177.65, got {eds}"
        );

        // Planck 2018 z = 0 (Omega_m = 0.3089, Omega_L = 0.6911): Delta_vir ~ 102.3
        let p18 = bryan_norman_delta_vir(0.0, 0.3089, 0.6911);
        assert!(
            (p18 - 102.3).abs() < 2.0,
            "Expected Planck18 z=0 Delta_vir ~ 102.3, got {p18}"
        );

        // High-z approaches EdS limit monotonically
        let high_z = bryan_norman_delta_vir(6.0, 0.3089, 0.6911);
        assert!(high_z > 170.0 && high_z <= 178.0);
    }

    #[test]
    fn spherical_overdensity_mass_hierarchy_invariant() {
        let res = run_rockstar_toolkit(&RockstarToolkitRequest::default());
        let h = &res.host_halo;
        assert!(h.m_vir_msun > 0.0 && h.r_vir_kpc > 0.0);
        assert!(
            h.m_vir_msun >= h.m_200c_msun && h.m_200c_msun >= h.m_500c_msun,
            "Expected M_vir ({}) >= M_200c ({}) >= M_500c ({})",
            h.m_vir_msun,
            h.m_200c_msun,
            h.m_500c_msun
        );
        assert!(
            h.r_vir_kpc >= h.r_200c_kpc && h.r_200c_kpc >= h.r_500c_kpc,
            "Expected R_vir >= R_200c >= R_500c"
        );
        // R_vir is where the enclosed density is Delta_vir, not where the particle group ends.
        let r = radius_from_overdensity(h.m_vir_msun, res.delta_vir, res.rho_crit_msun_kpc3);
        assert!((h.r_vir_kpc / r - 1.0).abs() < 0.02, "R_vir {} against {r} from M_vir", h.r_vir_kpc);
        assert!(h.r_500c_kpc < 0.8 * h.r_vir_kpc, "R_500c {} R_vir {}", h.r_500c_kpc, h.r_vir_kpc);
        assert!(h.v_max_kms > 50.0 && h.v_max_kms < 500.0);
        assert!(h.spin_bullock > 0.001 && h.spin_bullock < 0.30);
        assert!(h.spin_peebles > 0.001 && h.spin_peebles < 0.30);
    }

    #[test]
    fn phase_space_6d_resolves_subhalos_beyond_3d_fof() {
        let req = RockstarToolkitRequest {
            include_major_merger: true,
            n_subhalos: 12,
            n_particles: 1600,
            ..RockstarToolkitRequest::default()
        };
        let res = run_rockstar_toolkit(&req);
        assert!(
            res.total_halos_found > res.fof_3d_group_count || res.subhalo_count >= 2,
            "6D phase-space ROCKSTAR should split subhalos inside 3D FOF groups: found {} halos ({} subhalos) vs {} 3D groups",
            res.total_halos_found,
            res.subhalo_count,
            res.fof_3d_group_count
        );
        assert!(res.subhalo_mass_fraction >= 0.0 && res.subhalo_mass_fraction <= 1.0);
    }

    #[test]
    fn consistent_trees_mah_endpoints_and_z50_bounds() {
        let res = run_rockstar_toolkit(&RockstarToolkitRequest::default());
        assert_eq!(res.mah_track.len(), res.params.mah_snapshots);
        let first = res.mah_track.first().unwrap();
        let last = res.mah_track.last().unwrap();
        // Scale factor strictly increases from high-z to z_0
        assert!(first.scale_factor < last.scale_factor);
        assert!((last.redshift - res.params.redshift).abs() < 1e-6);
        assert!((last.log_m_vir - res.host_halo.log_m_vir).abs() < 1e-6);
        // Half-mass formation redshift lies strictly between z_0 and z_max
        assert!(
            res.trees_summary.z_half_mass > res.params.redshift
                && res.trees_summary.z_half_mass <= first.redshift
        );
        assert!(res.trees_summary.z_quarter_mass >= res.trees_summary.z_half_mass);
    }

    #[test]
    fn nan_and_inf_inputs_are_clamped_safely() {
        let bad = RockstarToolkitRequest {
            title: "Bad\nTitle\"$`\\".to_string(),
            log_host_mass: f64::NAN,
            redshift: f64::INFINITY,
            concentration: f64::NEG_INFINITY,
            target_spin: f64::NAN,
            n_subhalos: 9999,
            n_particles: 999_999,
            fof_linking_length: f64::NAN,
            fof_fraction: f64::INFINITY,
            min_halo_particles: 0,
            unbound_threshold: f64::NAN,
            h0: f64::NAN,
            omega_m: -5.0,
            omega_l: f64::INFINITY,
            mah_snapshots: 5000,
            seed: 0,
            ..RockstarToolkitRequest::default()
        };
        let res = run_rockstar_toolkit(&bad);
        assert!(res.host_halo.m_vir_msun.is_finite());
        assert!(res.host_halo.spin_bullock.is_finite());
        assert!(res.rho_crit_msun_kpc3.is_finite());
        assert!(res.delta_vir.is_finite());
        assert!(res.params.n_particles <= MAX_PARTICLES);
        assert!(res.mah_track.len() <= MAX_SNAPSHOTS);
        assert!(!res.rockstar_cfg.contains('\r'));
        assert!(!res.analysis_python.contains("Bad\nTitle"));
    }

    #[test]
    fn exporters_include_exact_parameters_and_bibtex() {
        let req = RockstarToolkitRequest {
            mass_definition: RockstarMassDef::M200c,
            fof_linking_length: 0.25,
            fof_fraction: 0.65,
            min_halo_particles: 20,
            ..RockstarToolkitRequest::default()
        };
        let res = run_rockstar_toolkit(&req);
        assert!(res.rockstar_cfg.contains("MASS_DEFINITION = \"200c\""));
        assert!(res.rockstar_cfg.contains("FOF_LINKING_LENGTH = 0.250"));
        assert!(res.rockstar_cfg.contains("FOF_FRACTION = 0.650"));
        assert!(res.rockstar_cfg.contains("MIN_HALO_OUTPUT_SIZE = 20"));
        assert!(res.run_rockstar_sh.contains("do_merger_tree.pl"));
        assert!(res.analysis_python.contains("import ytree"));
        assert!(res.bibtex.contains("Behroozi2013ApJ...762..109B"));
        assert!(res.bibtex.contains("Behroozi2013ApJ...763...18B"));
    }

    #[test]
    fn presets_all_execute_and_produce_valid_shmf() {
        for preset in rockstar_presets() {
            let res = run_rockstar_toolkit(&preset.params);
            assert!(res.host_halo.m_vir_msun.is_finite());
            assert_eq!(res.shmf.len(), 12);
            assert!(res.shmf_slope_alpha >= 0.4 && res.shmf_slope_alpha <= 1.5);
            assert!(
                res.total_particles <= res.params.n_particles,
                "Preset {} exceeded particle budget: {} > {}",
                preset.id,
                res.total_particles,
                res.params.n_particles
            );
        }
    }

    #[test]
    fn high_redshift_above_seven_does_not_panic_in_mah() {
        for z in [7.1, 7.5, 8.0, 9.5] {
            let req = RockstarToolkitRequest {
                redshift: z,
                ..RockstarToolkitRequest::default()
            };
            let res = run_rockstar_toolkit(&req);
            assert!(res.params.redshift <= 8.0);
            assert_eq!(res.mah_track.len(), res.params.mah_snapshots);
            let first = res.mah_track.first().unwrap();
            let last = res.mah_track.last().unwrap();
            assert!(first.scale_factor < last.scale_factor);
            assert!(first.redshift >= res.params.redshift + 2.0 - 1e-6);
            assert!((last.redshift - res.params.redshift).abs() < 1e-6);
            assert!(res.trees_summary.z_half_mass.is_finite());
        }
    }

    #[test]
    fn generated_particle_cloud_respects_n_particles_budget() {
        let extreme_small = RockstarToolkitRequest {
            n_particles: 300,
            n_subhalos: 28,
            min_halo_particles: 30,
            include_major_merger: true,
            ..RockstarToolkitRequest::default()
        };
        let res_small = run_rockstar_toolkit(&extreme_small);
        assert!(
            res_small.total_particles <= extreme_small.n_particles,
            "Expected total_particles ({}) <= n_particles ({})",
            res_small.total_particles,
            extreme_small.n_particles
        );

        let extreme_large = RockstarToolkitRequest {
            n_particles: MAX_PARTICLES,
            n_subhalos: 28,
            min_halo_particles: 30,
            include_major_merger: true,
            ..RockstarToolkitRequest::default()
        };
        let res_large = run_rockstar_toolkit(&extreme_large);
        assert!(
            res_large.total_particles <= MAX_PARTICLES,
            "Expected total_particles ({}) <= MAX_PARTICLES ({})",
            res_large.total_particles,
            MAX_PARTICLES
        );
    }

    #[test]
    fn executable_file_check_requires_execute_permission() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-rockstar-exec-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        assert!(!is_executable_file(&tmp), "directory must not be treated as executable file");

        let non_exec = tmp.join("rockstar_non_exec");
        std::fs::write(&non_exec, "#!/bin/sh\necho hi\n").unwrap();

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&non_exec, std::fs::Permissions::from_mode(0o644)).unwrap();
            assert!(
                !is_executable_file(&non_exec),
                "non-executable regular file must be rejected"
            );

            let exec = tmp.join("rockstar_exec");
            std::fs::write(&exec, "#!/bin/sh\necho hi\n").unwrap();
            std::fs::set_permissions(&exec, std::fs::Permissions::from_mode(0o755)).unwrap();
            assert!(
                is_executable_file(&exec),
                "executable regular file must be accepted"
            );
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn spatial_hash_3d_fof_and_6d_subgroups_match_bruteforce_exactly() {
        let req = RockstarToolkitRequest {
            n_particles: 450,
            n_subhalos: 6,
            min_halo_particles: 12,
            ..RockstarToolkitRequest::default()
        };
        let (particles, r_vir, _v_vir) = generate_nbody_cloud(&req, 127.5, 100.0);
        let link_len = 0.28 * (r_vir / (particles.len() as f64).cbrt());

        // Brute-force reference 3D FOF
        let n = particles.len();
        let l2 = link_len * link_len;
        let mut uf_ref = UnionFind::new(n);
        for i in 0..n {
            let pi = particles[i].pos;
            for (j, pj_part) in particles.iter().enumerate().skip(i + 1) {
                let pj = pj_part.pos;
                let dx = pi[0] - pj[0];
                let dy = pi[1] - pj[1];
                let dz = pi[2] - pj[2];
                if dx * dx + dy * dy + dz * dz <= l2 {
                    uf_ref.union(i, j);
                }
            }
        }
        let mut ref_map: std::collections::HashMap<usize, Vec<usize>> =
            std::collections::HashMap::new();
        for i in 0..n {
            ref_map.entry(uf_ref.find(i)).or_default().push(i);
        }
        let mut ref_groups: Vec<Vec<usize>> = ref_map
            .into_values()
            .filter(|g| g.len() >= req.min_halo_particles)
            .collect();
        ref_groups.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));

        let mut opt_groups = find_3d_fof_groups(&particles, link_len, req.min_halo_particles);
        opt_groups.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
        assert_eq!(opt_groups, ref_groups, "3D FOF groups must match brute-force exactly");

        // Verify 6D subgrouping parity on the largest 3D group
        let base = &opt_groups[0];
        let m = base.len();
        let (sig_x, sig_v) = group_dispersions(&particles, base);
        let inv_sx2 = 1.0 / (sig_x * sig_x);
        let inv_sv2 = 1.0 / (sig_v * sig_v);
        let mut ref_nn = vec![f64::INFINITY; m];
        for a in 0..m {
            let pa = &particles[base[a]];
            for b in 0..m {
                if a == b {
                    continue;
                }
                let pb = &particles[base[b]];
                let dx2 = (pa.pos[0] - pb.pos[0]).powi(2)
                    + (pa.pos[1] - pb.pos[1]).powi(2)
                    + (pa.pos[2] - pb.pos[2]).powi(2);
                let dv2 = (pa.vel[0] - pb.vel[0]).powi(2)
                    + (pa.vel[1] - pb.vel[1]).powi(2)
                    + (pa.vel[2] - pb.vel[2]).powi(2);
                ref_nn[a] = ref_nn[a].min(dx2 * inv_sx2 + dv2 * inv_sv2);
            }
        }
        ref_nn.sort_by(|a, b| a.total_cmp(b));
        let pct_idx = ((m as f64 * req.fof_fraction.clamp(0.25, 0.92)) as usize).min(m - 1);
        let thresh_d2 = ref_nn[pct_idx].max(1e-6);
        let mut uf6 = UnionFind::new(m);
        for a in 0..m {
            let pa = &particles[base[a]];
            for b in (a + 1)..m {
                let pb = &particles[base[b]];
                let dx2 = (pa.pos[0] - pb.pos[0]).powi(2)
                    + (pa.pos[1] - pb.pos[1]).powi(2)
                    + (pa.pos[2] - pb.pos[2]).powi(2);
                let dv2 = (pa.vel[0] - pb.vel[0]).powi(2)
                    + (pa.vel[1] - pb.vel[1]).powi(2)
                    + (pa.vel[2] - pb.vel[2]).powi(2);
                if dx2 * inv_sx2 + dv2 * inv_sv2 <= thresh_d2 {
                    uf6.union(a, b);
                }
            }
        }
        let mut raw_subs: std::collections::HashMap<usize, Vec<usize>> =
            std::collections::HashMap::new();
        for (a, &p_idx) in base.iter().enumerate() {
            raw_subs.entry(uf6.find(a)).or_default().push(p_idx);
        }
        let mut ref_seeds: Vec<Vec<usize>> = raw_subs
            .into_values()
            .filter(|s| s.len() >= req.min_halo_particles)
            .collect();
        ref_seeds.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));

        let opt_subs = rockstar_6d_subgroups(&particles, base, req.fof_fraction, req.min_halo_particles);
        assert_eq!(
            opt_subs.len(),
            ref_seeds.len().max(1),
            "6D subgroup count must match brute-force seed count"
        );
        let total_assigned: usize = opt_subs.iter().map(Vec::len).sum();
        assert_eq!(total_assigned, base.len());
    }

    #[test]
    fn test_equal_size_fof_and_6d_subgroups_have_deterministic_tie_breaking() {
        // Construct 3 equal-sized 3D FOF groups of 4 particles each at well-separated positions
        let mut particles_3d = Vec::new();
        for cluster in 0..3 {
            let base_x = (cluster as f64) * 100.0;
            for k in 0..4 {
                particles_3d.push(Particle {
                    pos: [base_x + (k as f64) * 0.1, 0.0, 0.0],
                    vel: [0.0, 0.0, 0.0],
                    mass: 1.0,
                });
            }
        }
        let expected_3d = vec![vec![0, 1, 2, 3], vec![4, 5, 6, 7], vec![8, 9, 10, 11]];
        for _ in 0..20 {
            let groups = find_3d_fof_groups(&particles_3d, 1.0, 4);
            assert_eq!(
                groups, expected_3d,
                "equal-sized 3D FOF groups must be deterministically ordered by first particle index"
            );
        }

        // Construct 2 symmetric equal-sized 6D subhalos inside a single base group plus an
        // equidistant unlinked particle at the exact midpoint (0, 0, 0) / (0, 0, 0)
        let mut particles_6d = Vec::new();
        for k in 0..6 {
            particles_6d.push(Particle {
                pos: [-10.0 + (k as f64) * 0.05, 0.0, 0.0],
                vel: [-100.0 + (k as f64) * 0.1, 0.0, 0.0],
                mass: 1.0,
            });
        }
        for k in 0..6 {
            particles_6d.push(Particle {
                pos: [10.0 - (k as f64) * 0.05, 0.0, 0.0],
                vel: [100.0 - (k as f64) * 0.1, 0.0, 0.0],
                mass: 1.0,
            });
        }
        // Equidistant unlinked particle whose assignment depends on deterministic seed order
        particles_6d.push(Particle {
            pos: [0.0, 0.0, 0.0],
            vel: [0.0, 0.0, 0.0],
            mass: 1.0,
        });
        let base_group: Vec<usize> = (0..particles_6d.len()).collect();
        let reference = rockstar_6d_subgroups(&particles_6d, &base_group, 0.9, 5);
        assert_eq!(reference.len(), 2);
        // Seed starting at particle 0 must always be ordered first and win the tie for particle 12
        assert_eq!(reference[0].first().copied(), Some(0));
        assert!(reference[0].contains(&12));
        for _ in 0..20 {
            let subs = rockstar_6d_subgroups(&particles_6d, &base_group, 0.9, 5);
            assert_eq!(
                subs, reference,
                "equal-sized 6D subhalo seeds and tie-broken particle assignments must be deterministic"
            );
        }
    }

    #[test]
    fn test_flat_spatial_hash_3d_fof_matches_brute_force() {
        let mut rng = Rng64::new(0x5eed_cafe);
        let mut particles = Vec::with_capacity(120);
        // 3 separated clusters of 40 particles each
        for (c_idx, center) in [[-40.0, 0.0, 0.0], [0.0, 40.0, 0.0], [40.0, 0.0, 40.0]]
            .iter()
            .enumerate()
        {
            for _ in 0..40 {
                particles.push(Particle {
                    pos: [
                        center[0] + (rng.uniform() - 0.5) * 12.0,
                        center[1] + (rng.uniform() - 0.5) * 12.0,
                        center[2] + (rng.uniform() - 0.5) * 12.0,
                    ],
                    vel: [c_idx as f64 * 20.0, 0.0, 0.0],
                    mass: 1.0e8,
                });
            }
        }
        let link_len = 5.5;
        let fast = find_3d_fof_groups(&particles, link_len, 4);

        // Brute-force O(N^2) reference
        let n = particles.len();
        let mut uf = UnionFind::new(n);
        let l2 = link_len * link_len;
        for i in 0..n {
            for j in (i + 1)..n {
                let dx = particles[i].pos[0] - particles[j].pos[0];
                let dy = particles[i].pos[1] - particles[j].pos[1];
                let dz = particles[i].pos[2] - particles[j].pos[2];
                if dx * dx + dy * dy + dz * dz <= l2 {
                    uf.union(i, j);
                }
            }
        }
        let mut groups: std::collections::BTreeMap<usize, Vec<usize>> =
            std::collections::BTreeMap::new();
        for i in 0..n {
            groups.entry(uf.find(i)).or_default().push(i);
        }
        let mut brute: Vec<Vec<usize>> = groups.into_values().filter(|g| g.len() >= 4).collect();
        brute.sort_by_key(|a| (std::cmp::Reverse(a.len()), a.first().copied().unwrap_or(usize::MAX)));

        assert_eq!(fast, brute, "flat intrusive spatial hash 3D FOF must match brute-force exactly");
    }

    #[test]
    fn batch42_rockstar_golden_parity() {
        // 1. Verify m^2.5 = m^2 * sqrt(m) and (r)^0.75 = sqrt(r)*sqrt(sqrt(r)) parity <= 1e-12
        for m in [1.0e10_f64, 1.4e12, 8.5e14] {
            let fast = m * m * m.sqrt();
            let exact = m.powf(2.5);
            assert!((fast - exact).abs() <= 1e-12 * exact.abs());
        }
        for r in [0.15_f64, 0.5, 1.0, 2.5] {
            let s = r.sqrt();
            let fast = s * s.sqrt();
            let exact = r.powf(0.75);
            assert!((fast - exact).abs() <= 1e-12 * exact.abs());
        }

        // 2. Verify full ROCKSTAR 6D phase-space + unbinding + Consistent-Trees MAH determinism & parity
        let req = RockstarToolkitRequest {
            n_particles: 900,
            n_subhalos: 6,
            include_major_merger: true,
            mah_snapshots: 20,
            seed: 2026,
            ..Default::default()
        };
        let r1 = run_rockstar_toolkit(&req);
        let r2 = run_rockstar_toolkit(&req);
        assert_eq!(r1.halos.len(), r2.halos.len());
        assert!(!r1.halos.is_empty());
        assert!((r1.halos[0].m_vir_msun - r2.halos[0].m_vir_msun).abs() <= 1e-12 * r1.halos[0].m_vir_msun);
        assert!((r1.halos[0].spin_peebles - r2.halos[0].spin_peebles).abs() <= 1e-12);
        assert_eq!(r1.mah_track.len(), 20);
        for (a, b) in r1.mah_track.iter().zip(r2.mah_track.iter()) {
            assert!((a.accretion_rate_msun_yr - b.accretion_rate_msun_yr).abs() <= 1e-12 * a.accretion_rate_msun_yr.abs().max(1.0));
        }
    }

    #[test]
    fn generate_rockstar_cfg_applies_comoving_one_plus_z_scaling() {
        let host = RockstarHalo {
            id: 0,
            parent_id: None,
            is_subhalo: false,
            n_particles: 1600,
            bound_fraction: 1.0,
            position_kpc: [0.0; 3],
            velocity_kms: [0.0; 3],
            m_vir_msun: 5e14,
            log_m_vir: 14.7,
            r_vir_kpc: 1200.0,
            m_200c_msun: 4.2e14,
            r_200c_kpc: 1000.0,
            m_500c_msun: 2.8e14,
            r_500c_kpc: 680.0,
            v_max_kms: 1100.0,
            r_max_kpc: 260.0,
            c_vir: 5.0,
            v_rms_kms: 950.0,
            spin_bullock: 0.036,
            spin_peebles: 0.035,
            virial_ratio: 1.0,
            dist_from_host_kpc: 0.0,
            vel_offset_kms: 0.0,
        };
        let req_z0 = RockstarToolkitRequest {
            redshift: 0.0,
            ..RockstarToolkitRequest::default()
        };
        let req_z25 = RockstarToolkitRequest {
            redshift: 2.5,
            ..RockstarToolkitRequest::default()
        };

        let parse_key = |cfg: &str, key: &str| -> f64 {
            cfg.lines()
                .find_map(|ln| ln.trim().strip_prefix(key)?.trim().strip_prefix('=')?.trim().parse::<f64>().ok())
                .unwrap_or_else(|| panic!("Missing key {key} in cfg"))
        };

        let cfg0 = generate_rockstar_cfg(&req_z0, &host);
        let cfg25 = generate_rockstar_cfg(&req_z25, &host);
        let box0 = parse_key(&cfg0, "BOX_SIZE");
        let box25 = parse_key(&cfg25, "BOX_SIZE");
        let fres0 = parse_key(&cfg0, "FORCE_RES");
        let fres25 = parse_key(&cfg25, "FORCE_RES");

        assert!(
            ((box25 / box0) - 3.5).abs() < 0.02,
            "BOX_SIZE must scale by (1+z)=3.5 at z=2.5 (got box0={box0}, box25={box25})"
        );
        assert!(
            ((fres25 / fres0) - 3.5).abs() < 0.02,
            "FORCE_RES must scale by (1+z)=3.5 at z=2.5 (got fres0={fres0}, fres25={fres25})"
        );
    }

    #[test]
    fn compute_shmf_excludes_subresolution_plateau_from_slope_fit() {
        let host_mass = 1.0e12;
        // Synthesize resolved subhalos only above log10(mu) = -1.6 following N(>mu) ~ mu^-0.90
        // (so bins -2.7..-1.7 form a flat plateau with identical cumulative_count).
        let mut halos = Vec::new();
        for (i, log_mu) in [-1.55, -1.42, -1.30, -1.18, -1.05, -0.92, -0.78, -0.62]
            .into_iter()
            .enumerate()
        {
            halos.push(RockstarHalo {
                id: i + 1,
                parent_id: Some(0),
                is_subhalo: true,
                n_particles: 30,
                bound_fraction: 0.9,
                position_kpc: [10.0, 0.0, 0.0],
                velocity_kms: [0.0, 50.0, 0.0],
                m_vir_msun: host_mass * 10f64.powf(log_mu),
                log_m_vir: 12.0 + log_mu,
                r_vir_kpc: 15.0,
                m_200c_msun: host_mass * 10f64.powf(log_mu) * 0.85,
                r_200c_kpc: 12.0,
                m_500c_msun: host_mass * 10f64.powf(log_mu) * 0.60,
                r_500c_kpc: 8.0,
                v_max_kms: 45.0,
                r_max_kpc: 3.0,
                c_vir: 12.0,
                v_rms_kms: 35.0,
                spin_bullock: 0.035,
                spin_peebles: 0.034,
                virial_ratio: 1.0,
                dist_from_host_kpc: 10.0,
                vel_offset_kms: 50.0,
            });
        }
        let (_bins, alpha) = compute_shmf(host_mass, &halos);
        assert!(
            alpha > 0.75 && alpha < 1.25,
            "SHMF slope fit must exclude flat sub-resolution plateau (got alpha={alpha})"
        );
    }

    #[test]
    fn analysis_python_passes_ast_parse_for_all_presets() {
        use std::io::Write;
        for preset in rockstar_presets() {
            let res = run_rockstar_toolkit(&preset.params);
            let mut child = std::process::Command::new("python3")
                .args(["-c", "import ast, sys; ast.parse(sys.stdin.read())"])
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::piped())
                .spawn()
                .expect("spawn python3 ast.parse");
            child
                .stdin
                .as_mut()
                .expect("stdin")
                .write_all(res.analysis_python.as_bytes())
                .expect("write python source");
            let out = child.wait_with_output().expect("wait python3");
            assert!(
                out.status.success(),
                "analysis_python failed ast.parse for preset {}: {}",
                preset.id,
                String::from_utf8_lossy(&out.stderr)
            );
        }
    }
}
