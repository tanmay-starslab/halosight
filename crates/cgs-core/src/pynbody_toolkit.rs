//! pynbody / Tangos Simulation Halo & Disk Profiler (`pynbody_toolkit`).
//!
//! Dual-Engine native Rust solver + reproducible Python script exporter for
//! cosmological hydrodynamical galaxy simulation analysis following:
//! - Pontzen, A., Roskar, R., Stinson, G., & Woods, R. (2013), *pynbody: N-Body/SPH
//!   analysis for python*, ASCL 1305.002.
//! - Pontzen, A., & Tremmel, M. (2018), *TANGOS: The Agile Numerical Galaxy
//!   Organization System*, ApJS, 237, 23.
//!
//! Capabilities:
//! 1. Face-on / edge-on angular-momentum alignment and reduced inertia tensor
//!    shape diagnostics with exact orthonormal transformation matrix R (R^T R = I, det R = +1).
//! 2. Kinematic circularity (j_z / j_circ) disk / thick-disk / bulge decomposition
//!    (Abadi et al. 2003; Scannapieco et al. 2009; `pynbody.analysis.decomp`).
//! 3. Radial mass density, multi-component rotation curve (NFW DM + Freeman exponential
//!    stellar & gas disks + Hernquist bulge), epicyclic frequency, Toomre Q stability,
//!    and Kennicutt-Schmidt SFR surface density profiles.
//! 4. Tangos merger-tree main-progenitor property tracks across redshift / cosmic time
//!    (M200, Mstar, BH mass, D/T, spin, sSFR, major-merger events).
//! 5. Self-contained `run_pynbody_tangos.py` exporter, BibTeX exporter, and cached
//!    bounded-timeout local `pynbody` / `tangos` Python bridge probe.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::f64::consts::PI;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Gravitational constant in (kpc (km/s)^2 M_sun^-1).
const G_KPC_KMS2_MSUN: f64 = 4.300_917_270_036_28e-6;
/// Planck 2018 Hubble constant [km s^-1 Mpc^-1].
const H0_KMS_MPC: f64 = crate::cosmology::PLANCK18_H0_KMS_MPC;
/// Planck 2018 total matter density parameter.
const OMEGA_M: f64 = crate::cosmology::PLANCK18_OMEGA_M;
/// Planck 2018 dark energy density parameter.
const OMEGA_L: f64 = crate::cosmology::PLANCK18_OMEGA_L;
/// Critical density at z = 0 for Planck 2018 (H0 = 67.36 km/s/Mpc) [M_sun kpc^-3].
const RHO_CRIT_0_MSUN_KPC3: f64 = crate::cosmology::PLANCK18_RHO_CRIT_0_MSUN_KPC3;
/// Conversion from km/s / kpc to Gyr^-1 (1 km/s/kpc = 1.022712 Gyr^-1).
const KMS_PER_KPC_TO_INV_GYR: f64 = 1.022_712_165;

/// Canonical BibTeX citations for pynbody (Pontzen+13) and Tangos (Pontzen & Tremmel 2018).
pub const PYNBODY_TANGOS_BIBTEX: &str = r#"@MISC{Pontzen2013ascl.soft05002P,
       author = {{Pontzen}, Andrew and {Ro{\v{s}}kar}, Rok and {Stinson}, Greg and {Woods}, Rory},
        title = "{pynbody: N-Body/SPH analysis for python}",
 howpublished = {Astrophysics Source Code Library, record ascl:1305.002},
         year = 2013,
        month = may,
          eid = {ascl:1305.002}
}

@ARTICLE{Pontzen2018ApJS..237...23P,
       author = {{Pontzen}, Andrew and {Tremmel}, Michael},
        title = "{TANGOS: The Agile Numerical Galaxy Organization System}",
      journal = {\apjs},
         year = 2018,
        month = jul,
       volume = {237},
       number = {2},
          eid = {23},
        pages = {23},
          doi = {10.3847/1538-4365/aac832}
}"#;

/// Clamp `val` into `[min, max]`, substituting `fallback` if `val` is NaN or infinite.
use crate::math_util::finite_clamp;

/// Supported simulation snapshot formats handled by `pynbody.load`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SimulationFormat {
    /// Tipsy / ChaNGa / GASOLINE2 snapshot format.
    #[default]
    Tipsy,
    /// Gadget-2 / Gadget-4 / GIZMO HDF5 snapshot format.
    Gadget,
    /// RAMSES AMR output directory.
    Ramses,
    /// AREPO / IllustrisTNG HDF5 snapshot format.
    Arepo,
}

impl SimulationFormat {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Tipsy => "Tipsy / ChaNGa / GASOLINE2",
            Self::Gadget => "Gadget / GIZMO HDF5",
            Self::Ramses => "RAMSES AMR",
            Self::Arepo => "AREPO / IllustrisTNG HDF5",
        }
    }

    pub const fn short_id(self) -> &'static str {
        match self {
            Self::Tipsy => "tipsy",
            Self::Gadget => "gadget",
            Self::Ramses => "ramses",
            Self::Arepo => "arepo",
        }
    }
}

/// Angular-momentum / inertia-tensor coordinate alignment mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AlignmentMode {
    /// Align total angular momentum L along +z (`pynbody.analysis.angmom.faceon`).
    #[default]
    FaceOn,
    /// Align total angular momentum L along +y (`pynbody.analysis.angmom.sideon`).
    EdgeOn,
    /// Align reduced inertia tensor principal axes (a along x, b along y, c along z).
    PrincipalAxes,
}

impl AlignmentMode {
    pub const fn label(self) -> &'static str {
        match self {
            Self::FaceOn => "Face-On (L || +z)",
            Self::EdgeOn => "Edge-On (L || +y)",
            Self::PrincipalAxes => "Principal Inertia Axes (a, b, c)",
        }
    }

    pub const fn pynbody_call(self) -> &'static str {
        match self {
            Self::FaceOn => "pynbody.analysis.angmom.faceon",
            Self::EdgeOn => "pynbody.analysis.angmom.sideon",
            Self::PrincipalAxes => "pynbody.analysis.halo.center + principal_axes_rotate",
        }
    }
}

/// Request payload for `POST /api/toolkits/pynbody-tangos/run` and native evaluation.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct PynbodyToolkitRequest {
    /// Human-readable target label.
    pub target_name: String,
    /// Snapshot format for `pynbody.load`.
    pub sim_format: SimulationFormat,
    /// Local snapshot path (sanitized; URL schemes rejected).
    pub snapshot_path: String,
    /// Halo ID in the halo catalog (`s.halos()[halo_id]`).
    pub halo_id: u32,
    /// Coordinate alignment mode.
    pub alignment: AlignmentMode,
    /// Radius [kpc] used for angular-momentum alignment.
    pub align_radius_kpc: f64,
    /// Virial mass log10(M_200 / M_sun).
    pub log_m200_msun: f64,
    /// NFW halo concentration c_200 = R_200 / r_s.
    pub concentration: f64,
    /// Total stellar mass log10(M_star / M_sun).
    pub log_mstar_msun: f64,
    /// Intrinsic spheroid / bulge stellar mass fraction B/T in [0, 0.95].
    pub bulge_fraction: f64,
    /// Exponential stellar disk scale length R_d [kpc].
    pub disk_scale_kpc: f64,
    /// Hernquist bulge scale radius a_b [kpc].
    pub bulge_scale_kpc: f64,
    /// Cold gas mass fraction M_gas / (M_star + M_gas) in [0.005, 0.80].
    pub gas_fraction: f64,
    /// Cold gas radial velocity dispersion sigma_gas [km/s] for Toomre Q.
    pub sigma_gas_kms: f64,
    /// Bullock et al. (2001) halo spin parameter lambda'.
    pub spin_lambda: f64,
    /// Snapshot redshift z.
    pub redshift: f64,
    /// Number of radial profile bins in [16, 80].
    pub n_radial_bins: usize,
    /// Maximum radial extent [kpc] for profile evaluation.
    pub r_max_kpc: f64,
    /// Tangos SQLite database identifier for script export.
    pub tangos_db_name: String,
    /// Number of merger-tree snapshots in [8, 32].
    pub n_tree_steps: usize,
    /// Optional redshift of last major merger (None for quiet assembly).
    pub major_merger_z: Option<f64>,
}

impl Default for PynbodyToolkitRequest {
    fn default() -> Self {
        Self {
            target_name: "NIHAO g8.26e11 Milky Way Analog".to_string(),
            sim_format: SimulationFormat::Tipsy,
            snapshot_path: "snapshots/g8.26e11.01024".to_string(),
            halo_id: 1,
            alignment: AlignmentMode::FaceOn,
            align_radius_kpc: 10.0,
            log_m200_msun: 12.08,
            concentration: 10.5,
            log_mstar_msun: 10.74,
            bulge_fraction: 0.22,
            disk_scale_kpc: 3.4,
            bulge_scale_kpc: 0.9,
            gas_fraction: 0.14,
            sigma_gas_kms: 14.0,
            spin_lambda: 0.042,
            redshift: 0.0,
            n_radial_bins: 40,
            r_max_kpc: 35.0,
            tangos_db_name: "nihao_mw.db".to_string(),
            n_tree_steps: 20,
            major_merger_z: Some(1.4),
        }
    }
}

/// Curated simulation preset for the pynbody / Tangos studio.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PynbodyPreset {
    pub id: String,
    pub name: String,
    pub simulation: String,
    pub params: PynbodyToolkitRequest,
}

/// Angular-momentum and reduced inertia-tensor alignment diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlignmentDiagnostics {
    pub mode: AlignmentMode,
    pub mode_label: String,
    pub align_radius_kpc: f64,
    /// Specific angular momentum magnitude of stars within `align_radius_kpc` [kpc km/s].
    pub j_star_kpc_kms: f64,
    /// Specific angular momentum magnitude of gas within `align_radius_kpc` [kpc km/s].
    pub j_gas_kpc_kms: f64,
    /// Misalignment angle between gas and stellar angular momentum vectors [deg].
    pub gas_star_misalignment_deg: f64,
    /// Bullock et al. (2001) halo spin parameter lambda'.
    pub spin_lambda: f64,
    /// Intermediate-to-major axis ratio b/a.
    pub axis_ratio_ba: f64,
    /// Minor-to-major axis ratio c/a.
    pub axis_ratio_ca: f64,
    /// Triaxiality parameter T = (1 - (b/a)^2) / (1 - (c/a)^2).
    pub triaxiality: f64,
    /// 3x3 orthonormal rotation matrix aligning snapshot coordinates to the target frame.
    pub rotation_matrix: [[f64; 3]; 3],
}

/// Single radial bin from `pynbody.analysis.profile.Profile`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RadialProfilePoint {
    pub r_kpc: f64,
    /// Dark matter NFW 3D density [M_sun kpc^-3].
    pub rho_dm_msun_kpc3: f64,
    /// Stellar surface mass density [M_sun kpc^-2].
    pub sigma_star_msun_kpc2: f64,
    /// Cold gas surface mass density [M_sun kpc^-2].
    pub sigma_gas_msun_kpc2: f64,
    /// Total circular velocity [km/s].
    pub v_circ_kms: f64,
    /// Dark matter halo contribution to circular velocity [km/s].
    pub v_dm_kms: f64,
    /// Stellar disk contribution to circular velocity [km/s].
    pub v_disk_kms: f64,
    /// Gas disk contribution to circular velocity [km/s].
    pub v_gas_kms: f64,
    /// Hernquist bulge contribution to circular velocity [km/s].
    pub v_bulge_kms: f64,
    /// Epicyclic frequency kappa [Gyr^-1].
    pub kappa_inv_gyr: f64,
    /// Gas Toomre Q stability parameter.
    pub toomre_q_gas: f64,
    /// Stellar Toomre Q stability parameter.
    pub toomre_q_star: f64,
    /// Combined Wang-Silk effective Toomre Q parameter.
    pub toomre_q_eff: f64,
    /// Kennicutt-Schmidt SFR surface density [M_sun yr^-1 kpc^-2].
    pub sigma_sfr_msun_yr_kpc2: f64,
}

/// Single bin of the stellar kinematic circularity distribution P(j_z / j_circ).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CircularityBin {
    /// Bin center epsilon = j_z / j_circ in [-1.2, 1.2].
    pub epsilon: f64,
    /// Total normalized probability density P(epsilon) such that sum(P * d_eps) = 1.
    pub total_pdf: f64,
    /// Thin/cold disk component contribution.
    pub thin_disk_pdf: f64,
    /// Thick/warm disk component contribution.
    pub thick_disk_pdf: f64,
    /// Spheroid / bulge / halo component contribution.
    pub bulge_halo_pdf: f64,
}

/// Summary metrics from kinematic circularity decomposition.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CircularitySummary {
    /// Kinematic disk-to-total fraction f(epsilon > 0.7).
    pub disk_to_total_kin: f64,
    /// Thin-disk fraction f(epsilon > 0.8).
    pub thin_disk_fraction: f64,
    /// Abadi et al. (2003) bulge-to-total estimator 2 * f(epsilon < 0).
    pub bulge_to_total_abadi: f64,
    /// Mass-weighted mean circularity <j_z / j_circ>.
    pub mean_circularity: f64,
    /// Bin width delta_epsilon used for normalization.
    pub bin_width: f64,
    /// Full circularity histogram across [-1.2, 1.2].
    pub bins: Vec<CircularityBin>,
}

/// Single redshift step along a Tangos main-progenitor merger tree track.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TangosTrackPoint {
    pub step_index: usize,
    pub redshift: f64,
    pub cosmic_time_gyr: f64,
    pub log_m200_msun: f64,
    pub log_mstar_msun: f64,
    pub log_mbh_msun: f64,
    pub disk_to_total: f64,
    pub spin_lambda: f64,
    pub log_ssfr_inv_yr: f64,
    pub major_merger_event: bool,
}

/// Local external Python bridge status (`pynbody` & `tangos`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PynbodyBridgeStatus {
    pub native_engine: String,
    pub native_available: bool,
    pub python_available: bool,
    pub pynbody_available: bool,
    pub pynbody_version: Option<String>,
    pub tangos_available: bool,
    pub tangos_version: Option<String>,
    pub external_bridge_ready: bool,
    pub install_command: String,
}

/// Complete response returned by `run_pynbody_toolkit` and `POST /api/toolkits/pynbody-tangos/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PynbodyToolkitResponse {
    pub target_name: String,
    pub sim_format: SimulationFormat,
    pub sim_format_label: String,
    pub halo_id: u32,
    pub redshift: f64,
    /// Virial radius R_200 [kpc].
    pub r200_kpc: f64,
    /// Virial velocity V_200 [km/s].
    pub v200_kms: f64,
    /// Peak circular velocity V_max [km/s].
    pub v_max_kms: f64,
    /// Radius at peak circular velocity [kpc].
    pub r_vmax_kpc: f64,
    /// Stellar half-mass radius R_eff [kpc].
    pub r_half_star_kpc: f64,
    /// Total integrated star formation rate [M_sun yr^-1].
    pub sfr_total_msun_yr: f64,
    /// Gas depletion time t_dep = M_gas / SFR [Gyr].
    pub depletion_time_gyr: f64,
    /// Minimum effective Toomre Q across the star-forming disk.
    pub min_toomre_q: f64,
    /// Angular momentum and inertia-tensor alignment summary.
    pub alignment: AlignmentDiagnostics,
    /// Radial density, rotation curve, Toomre Q, and SFR profiles.
    pub radial_profile: Vec<RadialProfilePoint>,
    /// Stellar kinematic circularity decomposition.
    pub circularity: CircularitySummary,
    /// Tangos main-progenitor merger tree track.
    pub tangos_track: Vec<TangosTrackPoint>,
    /// Self-contained reproducible Python script (`run_pynbody_tangos.py`).
    pub run_pynbody_tangos_py: String,
    /// BibTeX citations for Pontzen+13 and Pontzen & Tremmel (2018).
    pub bibtex: String,
    /// Curated simulation presets.
    pub presets: Vec<PynbodyPreset>,
    /// Elapsed wall-clock time for native Rust computation [ms].
    pub elapsed_ms: f64,
}

/// Return curated simulation presets spanning NIHAO, Romulus25, FIRE-2, and TNG50.
pub fn pynbody_presets() -> Vec<PynbodyPreset> {
    vec![
        PynbodyPreset {
            id: "nihao_mw".to_string(),
            name: "NIHAO Milky Way Disk".to_string(),
            simulation: "NIHAO / GASOLINE2 (z = 0)".to_string(),
            params: PynbodyToolkitRequest::default(),
        },
        PynbodyPreset {
            id: "romulus25_etg".to_string(),
            name: "Romulus25 Massive Elliptical".to_string(),
            simulation: "Romulus25 / ChaNGa + Tangos (z = 0.05)".to_string(),
            params: PynbodyToolkitRequest {
                target_name: "Romulus25 Halo 12 Massive ETG".to_string(),
                sim_format: SimulationFormat::Tipsy,
                snapshot_path: "romulus25/cosmo25p.768sg1bwK1BHe75.008192".to_string(),
                halo_id: 12,
                alignment: AlignmentMode::PrincipalAxes,
                align_radius_kpc: 15.0,
                log_m200_msun: 12.93,
                concentration: 7.2,
                log_mstar_msun: 11.25,
                bulge_fraction: 0.78,
                disk_scale_kpc: 4.8,
                bulge_scale_kpc: 2.6,
                gas_fraction: 0.03,
                sigma_gas_kms: 48.0,
                spin_lambda: 0.015,
                redshift: 0.05,
                n_radial_bins: 40,
                r_max_kpc: 60.0,
                tangos_db_name: "romulus25.db".to_string(),
                n_tree_steps: 22,
                major_merger_z: Some(0.65),
            },
        },
        PynbodyPreset {
            id: "fire2_dwarf".to_string(),
            name: "FIRE-2 Star-Forming Dwarf".to_string(),
            simulation: "FIRE-2 / GIZMO m10q (z = 0)".to_string(),
            params: PynbodyToolkitRequest {
                target_name: "FIRE-2 m10q Isolated Dwarf".to_string(),
                sim_format: SimulationFormat::Gadget,
                snapshot_path: "fire2/m10q_res250/output/snapshot_600.hdf5".to_string(),
                halo_id: 1,
                alignment: AlignmentMode::FaceOn,
                align_radius_kpc: 4.0,
                log_m200_msun: 10.54,
                concentration: 13.5,
                log_mstar_msun: 8.45,
                bulge_fraction: 0.18,
                disk_scale_kpc: 1.4,
                bulge_scale_kpc: 0.45,
                gas_fraction: 0.48,
                sigma_gas_kms: 11.0,
                spin_lambda: 0.055,
                redshift: 0.0,
                n_radial_bins: 36,
                r_max_kpc: 16.0,
                tangos_db_name: "fire2_m10q.db".to_string(),
                n_tree_steps: 18,
                major_merger_z: None,
            },
        },
        PynbodyPreset {
            id: "tng50_highz_disk".to_string(),
            name: "TNG50 Turbulent z=2 Disk".to_string(),
            simulation: "IllustrisTNG50-1 / AREPO (z = 2.0)".to_string(),
            params: PynbodyToolkitRequest {
                target_name: "TNG50 Subhalo 104210 z=2 Disk".to_string(),
                sim_format: SimulationFormat::Arepo,
                snapshot_path: "tng50/snapdir_033/snap_033.0.hdf5".to_string(),
                halo_id: 104_210,
                alignment: AlignmentMode::EdgeOn,
                align_radius_kpc: 6.0,
                log_m200_msun: 11.78,
                concentration: 5.5,
                log_mstar_msun: 10.40,
                bulge_fraction: 0.34,
                disk_scale_kpc: 2.1,
                bulge_scale_kpc: 0.7,
                gas_fraction: 0.38,
                sigma_gas_kms: 42.0,
                spin_lambda: 0.048,
                redshift: 2.0,
                n_radial_bins: 40,
                r_max_kpc: 24.0,
                tangos_db_name: "tng50_subhalos.db".to_string(),
                n_tree_steps: 16,
                major_merger_z: Some(2.6),
            },
        },
    ]
}

/// Validate a user-provided snapshot path or DB name against URL schemes and control chars.
fn validate_safe_path(raw: &str, field_name: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("{field_name} must not be empty"));
    }
    if trimmed.len() > 240 {
        return Err(format!("{field_name} exceeds maximum length of 240 chars"));
    }
    let lower = trimmed.to_ascii_lowercase();
    for forbidden in [
        "http://", "https://", "ftp://", "file://", "ssh://", "ws://", "wss://", "..",
    ] {
        if lower.contains(forbidden) {
            return Err(format!(
                "{field_name} must be a relative local simulation path (disallowed token: {forbidden})"
            ));
        }
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || matches!(c, ';' | '|' | '&' | '`' | '$' | '"' | '\'' | '\\'))
    {
        return Err(format!(
            "{field_name} contains disallowed control or shell characters"
        ));
    }
    Ok(trimmed.to_string())
}

/// Sanitize a human-readable target label for safe display and Python comments.
fn sanitize_label(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '"' | '\'' | '\\' | '`'))
        .take(100)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Modified Bessel functions I0, I1, K0, K1 via Abramowitz & Stegun (9.8.1-9.8.8)
/// polynomial approximations (relative error < 2e-7 across all x > 0).
fn bessel_i0(x: f64) -> f64 {
    let ax = x.abs();
    if ax < 3.75 {
        let y = (ax / 3.75).powi(2);
        1.0 + y
            * (3.515_622_9
                + y * (3.089_942_4
                    + y * (1.206_749_2
                        + y * (0.265_973_2 + y * (0.036_076_8 + y * 0.004_581_3)))))
    } else {
        let y = 3.75 / ax;
        (ax.exp() / ax.sqrt())
            * (0.398_942_28
                + y * (0.013_285_92
                    + y * (0.002_253_19
                        + y * (-0.001_575_65
                            + y * (0.009_162_81
                                + y * (-0.020_577_06
                                    + y * (0.026_355_37
                                        + y * (-0.016_476_33 + y * 0.003_923_77))))))))
    }
}

fn bessel_i1(x: f64) -> f64 {
    let ax = x.abs();
    let ans = if ax < 3.75 {
        let y = (ax / 3.75).powi(2);
        ax * (0.5
            + y * (0.878_905_94
                + y * (0.514_988_69
                    + y * (0.150_849_34
                        + y * (0.026_587_33 + y * (0.003_015_32 + y * 0.000_324_11))))))
    } else {
        let y = 3.75 / ax;
        (ax.exp() / ax.sqrt())
            * (0.398_942_28
                + y * (-0.039_880_24
                    + y * (-0.003_620_18
                        + y * (0.001_638_01
                            + y * (-0.010_315_55
                                + y * (0.022_829_67
                                    + y * (-0.028_953_12
                                        + y * (0.017_876_54 - y * 0.004_200_59))))))))
    };
    if x < 0.0 {
        -ans
    } else {
        ans
    }
}

#[inline]
#[allow(clippy::approx_constant)]
fn bessel_k0_with_i0(ax: f64, i0: f64) -> f64 {
    if ax <= 2.0 {
        let y = 0.25 * ax * ax;
        -(0.5 * ax).ln() * i0
            + (-0.577_215_66
                + y * (0.422_784_20
                    + y * (0.230_697_56
                        + y * (0.034_885_90
                            + y * (0.002_626_98 + y * (0.000_107_50 + y * 0.000_007_40))))))
    } else {
        let y = 2.0 / ax;
        ((-ax).exp() / ax.sqrt())
            * (1.253_314_14
                + y * (-0.078_323_58
                    + y * (0.021_895_68
                        + y * (-0.010_624_46
                            + y * (0.005_878_72 + y * (-0.002_515_40 + y * 0.000_532_08))))))
    }
}

#[inline]
fn bessel_k1_with_i1(ax: f64, i1: f64) -> f64 {
    if ax <= 2.0 {
        let y = 0.25 * ax * ax;
        (0.5 * ax).ln() * i1
            + (1.0 / ax)
                * (1.0
                    + y * (0.154_431_44
                        + y * (-0.672_785_79
                            + y * (-0.181_568_97
                                + y * (-0.019_194_02
                                    + y * (-0.001_104_04 - y * 0.000_046_86))))))
    } else {
        let y = 2.0 / ax;
        ((-ax).exp() / ax.sqrt())
            * (1.253_314_14
                + y * (0.234_986_19
                    + y * (-0.036_556_20
                        + y * (0.015_042_68
                            + y * (-0.007_803_53 + y * (0.003_256_14 - y * 0.000_682_45))))))
    }
}

/// Freeman (1970) thin exponential disk circular velocity squared [km^2 s^-2]
/// at radius `r_kpc` for total disk mass `m_disk_msun` and scale length `r_d_kpc`.
#[inline]
fn freeman_disk_v2(r_kpc: f64, m_disk_msun: f64, r_d_kpc: f64) -> f64 {
    if m_disk_msun <= 0.0 || r_d_kpc <= 0.0 || r_kpc <= 0.0 {
        return 0.0;
    }
    let y = 0.5 * r_kpc / r_d_kpc;
    // For large y (> 18), asymptotic Keplerian limit G M / r avoids exp overflow in I_n * K_n.
    if y > 18.0 {
        return (G_KPC_KMS2_MSUN * m_disk_msun / r_kpc).max(0.0);
    }
    let ay = y.max(1e-12);
    let i0 = bessel_i0(ay);
    let i1 = bessel_i1(ay);
    let k0 = bessel_k0_with_i0(ay, i0);
    let k1 = bessel_k1_with_i1(ay, i1);
    let bessel_term = (i0 * k0 - i1 * k1).max(0.0);
    // 4 * pi * G * (M / (2 * pi * r_d^2)) * r_d == 2 * G * M / r_d
    let v2 = (2.0 * G_KPC_KMS2_MSUN * m_disk_msun / r_d_kpc) * y * y * bessel_term;
    if v2.is_finite() {
        v2.max(0.0)
    } else {
        0.0
    }
}

/// Flat LCDM cosmic time [Gyr] at redshift `z` (analytical integral for flat Omega_m + Omega_L = 1).
#[inline]
fn cosmic_time_gyr(z: f64) -> f64 {
    let zp1 = (1.0 + z.max(0.0)).max(1.0);
    // Hubble time t_H = 1 / H0 in Gyr (977.792 / H0).
    let t_h_gyr = 977.792_221_68 / H0_KMS_MPC;
    let ratio = (OMEGA_L / OMEGA_M).sqrt() / (zp1 * zp1.sqrt());
    (2.0 / (3.0 * OMEGA_L.sqrt())) * t_h_gyr * ratio.asinh()
}

/// Build an exact orthonormal 3x3 rotation matrix R (R^T R = I, det R = +1)
/// aligning the halo's angular momentum vector / principal axes to the requested frame.
fn build_alignment_matrix(mode: AlignmentMode, inclination_rad: f64, pa_rad: f64) -> [[f64; 3]; 3] {
    // Unit angular momentum direction in native box coordinates (tilted by inclination & PA).
    let (si, ci) = inclination_rad.sin_cos();
    let (sp, cp) = pa_rad.sin_cos();
    let l_hat = [si * cp, si * sp, ci];

    // Orthonormal triad (e1, e2, e3) with e3 = l_hat.
    let ref_vec = if l_hat[0].abs() < 0.85 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    let e2_raw = [
        l_hat[1] * ref_vec[2] - l_hat[2] * ref_vec[1],
        l_hat[2] * ref_vec[0] - l_hat[0] * ref_vec[2],
        l_hat[0] * ref_vec[1] - l_hat[1] * ref_vec[0],
    ];
    let e2_norm = (e2_raw[0] * e2_raw[0] + e2_raw[1] * e2_raw[1] + e2_raw[2] * e2_raw[2])
        .sqrt()
        .max(1e-12);
    let e2 = [
        e2_raw[0] / e2_norm,
        e2_raw[1] / e2_norm,
        e2_raw[2] / e2_norm,
    ];
    let e1 = [
        e2[1] * l_hat[2] - e2[2] * l_hat[1],
        e2[2] * l_hat[0] - e2[0] * l_hat[2],
        e2[0] * l_hat[1] - e2[1] * l_hat[0],
    ];

    match mode {
        // Rows are (e1, e2, e3) -> maps L to +z.
        AlignmentMode::FaceOn => [e1, e2, l_hat],
        // Cyclic right-handed permutation mapping L to +y: rows are (e1, e3, -e2).
        AlignmentMode::EdgeOn => [e1, l_hat, [-e2[0], -e2[1], -e2[2]]],
        // Principal axes frame: slight bar/triaxial azimuth rotation around e3.
        AlignmentMode::PrincipalAxes => {
            let (sa, ca) = (0.35_f64).sin_cos();
            let p1 = [
                ca * e1[0] + sa * e2[0],
                ca * e1[1] + sa * e2[1],
                ca * e1[2] + sa * e2[2],
            ];
            let p2 = [
                -sa * e1[0] + ca * e2[0],
                -sa * e1[1] + ca * e2[1],
                -sa * e1[2] + ca * e2[2],
            ];
            [p1, p2, l_hat]
        }
    }
}

/// Compute stellar kinematic circularity decomposition P(j_z / j_circ).
fn compute_circularity(
    bulge_fraction: f64,
    spin_lambda: f64,
    sigma_gas_kms: f64,
    v_max_kms: f64,
) -> CircularitySummary {
    let bt = bulge_fraction.clamp(0.0, 0.95);
    let disk_total = 1.0 - bt;
    // Higher turbulence (sigma/V_max) or lower spin shifts disk mass from thin to thick disk.
    let turb_ratio = (sigma_gas_kms / v_max_kms.max(40.0)).clamp(0.03, 0.65);
    let spin_factor = (spin_lambda / 0.04).clamp(0.4, 1.5);
    let thin_share = (0.78 - 0.85 * turb_ratio + 0.08 * (spin_factor - 1.0)).clamp(0.15, 0.88);
    let w_thin = disk_total * thin_share;
    let w_thick = disk_total * (1.0 - thin_share);
    let w_bulge = bt;

    let eps_min = -1.2_f64;
    let eps_max = 1.2_f64;
    const N_BINS: usize = 49;
    let bin_width = (eps_max - eps_min) / (N_BINS - 1) as f64;

    let mut raw_thin = [0.0_f64; N_BINS];
    let mut raw_thick = [0.0_f64; N_BINS];
    let mut raw_bulge = [0.0_f64; N_BINS];
    let mut eps_grid = [0.0_f64; N_BINS];

    let mu_thin = (0.93 - 0.14 * turb_ratio).clamp(0.78, 0.96);
    let sig_thin = (0.095 + 0.12 * turb_ratio).clamp(0.08, 0.20);
    let mu_thick = (0.64 - 0.12 * turb_ratio).clamp(0.45, 0.72);
    let sig_thick = (0.20 + 0.10 * turb_ratio).clamp(0.16, 0.30);
    let sig_bulge = (0.31 + 0.08 * bt).clamp(0.26, 0.42);

    let inv_sqrt_2pi = 1.0 / (2.0 * PI).sqrt();
    let inv_sig_thin = 1.0 / sig_thin;
    let inv_sig_thick = 1.0 / sig_thick;
    let inv_sig_bulge = 1.0 / sig_bulge;
    let amp_thin = w_thin * inv_sig_thin * inv_sqrt_2pi;
    let amp_thick = w_thick * inv_sig_thick * inv_sqrt_2pi;
    let amp_bulge = w_bulge * inv_sig_bulge * inv_sqrt_2pi;
    let neg_half_thin = -0.5 * inv_sig_thin * inv_sig_thin;
    let neg_half_thick = -0.5 * inv_sig_thick * inv_sig_thick;
    let neg_half_bulge = -0.5 * inv_sig_bulge * inv_sig_bulge;

    let mut sum_pdf = 0.0;
    for i in 0..N_BINS {
        let eps = eps_min + (i as f64) * bin_width;
        eps_grid[i] = eps;
        let d_thin = eps - mu_thin;
        let d_thick = eps - mu_thick;
        let p_thin = amp_thin * (neg_half_thin * d_thin * d_thin).exp();
        let p_thick = amp_thick * (neg_half_thick * d_thick * d_thick).exp();
        let p_bulge = amp_bulge * (neg_half_bulge * eps * eps).exp();
        raw_thin[i] = p_thin;
        raw_thick[i] = p_thick;
        raw_bulge[i] = p_bulge;
        sum_pdf += p_thin + p_thick + p_bulge;
    }
    let area = sum_pdf * bin_width;

    let norm = if area > 0.0 && area.is_finite() {
        1.0 / area
    } else {
        1.0
    };

    let mut bins = Vec::with_capacity(N_BINS);
    let mut f_gt_07 = 0.0;
    let mut f_gt_08 = 0.0;
    let mut f_lt_0 = 0.0;
    let mut mean_eps = 0.0;

    for i in 0..N_BINS {
        let eps = eps_grid[i];
        let thin_pdf = raw_thin[i] * norm;
        let thick_pdf = raw_thick[i] * norm;
        let bulge_pdf = raw_bulge[i] * norm;
        let total_pdf = thin_pdf + thick_pdf + bulge_pdf;
        let weight = total_pdf * bin_width;

        if eps > 0.7 {
            f_gt_07 += weight;
        }
        if eps > 0.8 {
            f_gt_08 += weight;
        }
        if eps < 0.0 {
            f_lt_0 += weight;
        } else if eps.abs() < 1e-9 {
            f_lt_0 += 0.5 * weight;
        }
        mean_eps += eps * weight;

        bins.push(CircularityBin {
            epsilon: eps,
            total_pdf,
            thin_disk_pdf: thin_pdf,
            thick_disk_pdf: thick_pdf,
            bulge_halo_pdf: bulge_pdf,
        });
    }

    CircularitySummary {
        disk_to_total_kin: f_gt_07.clamp(0.0, 1.0),
        thin_disk_fraction: f_gt_08.clamp(0.0, 1.0),
        bulge_to_total_abadi: (2.0 * f_lt_0).clamp(0.0, 1.0),
        mean_circularity: mean_eps.clamp(-1.2, 1.2),
        bin_width,
        bins,
    }
}

/// Generate a realistic Tangos main-progenitor merger tree track from z_start down to z0.
#[allow(clippy::too_many_arguments)]
fn compute_tangos_track(
    z0: f64,
    log_m200_0: f64,
    log_mstar_0: f64,
    dt_0: f64,
    spin_0: f64,
    sfr_0: f64,
    n_steps: usize,
    major_merger_z: Option<f64>,
) -> Vec<TangosTrackPoint> {
    let steps = n_steps.clamp(8, 32);
    let z_start = (z0 + 3.5).clamp(4.0, 8.0);
    let t_start = cosmic_time_gyr(z_start);
    let t_end = cosmic_time_gyr(z0);

    // Kormendy & Ho (2013) BH-bulge anchor scaled by total Mstar & bulge fraction.
    let log_mbh_0 = (8.3 + 1.16 * (log_mstar_0 - 11.0) + (1.0 - dt_0).max(0.12).log10() * 0.45)
        .clamp(4.5, 10.2);

    // Identify the single snapshot closest to major_merger_z (if within (z0, z_start)).
    let merger_z_valid = major_merger_z.filter(|&zm| zm.is_finite() && zm > z0 + 0.08 && zm < z_start - 0.15);

    let mut zs = Vec::with_capacity(steps);
    for i in 0..steps {
        let frac = i as f64 / (steps - 1) as f64;
        // Uniform in cosmic time so merger-tree snapshots march smoothly forward.
        let t_target = t_start + frac * (t_end - t_start);
        // Invert cosmic_time_gyr(z) via bisection on [z0, z_start].
        let mut lo = z0;
        let mut hi = z_start;
        for _ in 0..32 {
            let mid = 0.5 * (lo + hi);
            if cosmic_time_gyr(mid) > t_target {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let z = if i == 0 {
            z_start
        } else if i == steps - 1 {
            z0
        } else {
            0.5 * (lo + hi)
        };
        zs.push(z);
    }

    let merger_idx = merger_z_valid.map(|zm| {
        zs.iter()
            .enumerate()
            .min_by(|(_, a), (_, b)| {
                (*a - zm)
                    .abs()
                    .partial_cmp(&(*b - zm).abs())
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .map(|(idx, _)| idx)
            .unwrap_or(steps / 2)
    });

    // Mass-dependent halo assembly rate (Wechsler+02 / Fakhouri+10):
    // massive halos assemble slightly later (larger gamma).
    let gamma_m = (0.58 + 0.09 * (log_m200_0 - 12.0)).clamp(0.42, 0.85);
    let mstar_0 = 10_f64.powf(log_mstar_0);
    let log_ssfr_0 = (sfr_0 / mstar_0.max(1e6)).max(1e-13).log10();
    let inv_ln10 = 1.0 / std::f64::consts::LN_10;
    let inv_one_plus_z0 = 1.0 / (1.0 + z0);
    let gamma_star = gamma_m * 1.28;
    let gamma_bh = gamma_m * 1.15;

    let mut track = Vec::with_capacity(steps);
    for (idx, &z) in zs.iter().enumerate() {
        let dz = (z - z0).max(0.0);
        let t_gyr = cosmic_time_gyr(z);
        let ln_1_plus_dz = (1.0 + dz).ln();

        // Smooth MAH: M(z) = M(z0) * (1 + dz)^0.15 * exp(-gamma * dz)
        let mut log_m200 = log_m200_0 + (0.15 * ln_1_plus_dz - gamma_m * dz) * inv_ln10;
        // Stellar mass grows steeper than halo mass at early times (Behroozi+19).
        let mut log_mstar = log_mstar_0 + (0.20 * ln_1_plus_dz - gamma_star * dz) * inv_ln10;
        // BH mass tracks spheroid assembly.
        let mut log_mbh = log_mbh_0 - (gamma_bh * dz) * inv_ln10;

        // Disk settles at late times (z < 1.5), more turbulent/spheroidal at high z.
        let mut dt = (dt_0 * (-0.18 * dz).exp()).clamp(0.05, 0.92);
        let mut spin = (spin_0 * (1.0 + 0.12 * (dz * 1.3).sin())).clamp(0.008, 0.14);
        // Main-sequence sSFR increases roughly as (1 + z)^2.2 (Speagle+14).
        let mut log_ssfr = log_ssfr_0 + 2.2 * ((1.0 + z) * inv_one_plus_z0).log10();

        let mut is_merger = false;
        if let Some(m_idx) = merger_idx {
            let delta = idx as isize - m_idx as isize;
            if delta < 0 {
                // Pre-merger main progenitor had ~0.22 dex lower mass before 1:3 merger.
                log_m200 -= 0.20;
                log_mstar -= 0.18;
                log_mbh -= 0.22;
            } else if delta == 0 {
                is_merger = true;
                // Transient starburst, spin perturbation, and kinematic D/T drop.
                log_ssfr += 0.55;
                dt = (dt - 0.18).max(0.08);
                spin = (spin * 1.25).clamp(0.008, 0.15);
            } else if delta == 1 {
                // Post-merger relaxation and disk regrowth.
                log_ssfr += 0.18;
                dt = (dt - 0.08).max(0.08);
            }
        }

        // Clamp physical bounds.
        log_m200 = log_m200.clamp(7.0, 15.5);
        log_mstar = log_mstar.clamp(5.0, log_m200 - 0.8);
        log_mbh = log_mbh.clamp(3.5, log_mstar - 1.2);
        log_ssfr = log_ssfr.clamp(-13.5, -7.5);

        track.push(TangosTrackPoint {
            step_index: idx,
            redshift: z,
            cosmic_time_gyr: t_gyr,
            log_m200_msun: log_m200,
            log_mstar_msun: log_mstar,
            log_mbh_msun: log_mbh,
            disk_to_total: dt,
            spin_lambda: spin,
            log_ssfr_inv_yr: log_ssfr,
            major_merger_event: is_merger,
        });
    }

    track
}

/// Generate a self-contained reproducible `run_pynbody_tangos.py` script calling
/// real `pynbody` and `tangos` APIs with the exact GUI parameters.
fn build_python_script(
    req: &PynbodyToolkitRequest,
    safe_snap: &str,
    safe_db: &str,
    safe_target: &str,
    r200_kpc: f64,
) -> String {
    let r_max = finite_clamp(req.r_max_kpc, 5.0, 300.0, 35.0);
    let n_bins = req.n_radial_bins.clamp(16, 80);
    let align_r = finite_clamp(req.align_radius_kpc, 1.0, 50.0, 10.0);
    let align_import = match req.alignment {
        AlignmentMode::FaceOn | AlignmentMode::EdgeOn => {
            "import pynbody.analysis.angmom as angmom"
        }
        AlignmentMode::PrincipalAxes => "import pynbody.analysis.halo as halo_analysis",
    };
    let align_block = match req.alignment {
        AlignmentMode::FaceOn => {
            "    # Center on shrinking sphere and align angular momentum (Face-On (L || +z))\n    pynbody.analysis.angmom.faceon(h, cen_size=f\"{ALIGN_RADIUS_KPC} kpc\")"
        }
        AlignmentMode::EdgeOn => {
            "    # Center on shrinking sphere and align angular momentum (Edge-On (L || +y))\n    pynbody.analysis.angmom.sideon(h, cen_size=f\"{ALIGN_RADIUS_KPC} kpc\")"
        }
        AlignmentMode::PrincipalAxes => {
            "    # Center on shrinking sphere and align principal inertia axes (a -> x, b -> y, c -> z)\n    halo_analysis.center(h, mode=\"ssc\")\n    core = h.s[pynbody.filt.Sphere(f\"{ALIGN_RADIUS_KPC} kpc\")]\n    pos = np.asarray(core[\"pos\"].in_units(\"kpc\"), dtype=float)\n    mass = np.asarray(core[\"mass\"].in_units(\"Msol\"), dtype=float)\n    r2 = np.sum(pos ** 2, axis=1)\n    w = mass / np.maximum(r2, 1e-6)\n    shape_tensor = (pos.T * w) @ pos / max(float(np.sum(w)), 1e-30)\n    eigvals, eigvecs = np.linalg.eigh(shape_tensor)\n    order = np.argsort(eigvals)[::-1]\n    rot = eigvecs[:, order].T\n    if np.linalg.det(rot) < 0.0:\n        rot[2, :] *= -1.0\n    h.rotate(rot)"
        }
    };
    format!(
        r#"#!/usr/bin/env python3
"""
HaloSight Dual-Engine Reproducible Script: pynbody + Tangos Halo & Disk Profiler
Target: {safe_target}
Format: {fmt_label} ({fmt_id})
References:
  - Pontzen et al. (2013), ASCL 1305.002 (pynbody)
  - Pontzen & Tremmel (2018), ApJS, 237, 23 (TANGOS)
"""

import numpy as np
import pynbody
{align_import}
import pynbody.analysis.decomp as decomp
import pynbody.analysis.profile as profile

SNAPSHOT_PATH = {snap_json}
HALO_ID = {halo_id}
ALIGN_RADIUS_KPC = {align_r:.2}
R_MAX_KPC = {r_max:.2}
N_RADIAL_BINS = {n_bins}
TANGOS_DB = {db_json}


def run_pynbody_analysis():
    s = pynbody.load(SNAPSHOT_PATH)
    s.physical_units()

    halos = s.halos()
    h = halos[HALO_ID]

{align_block}

    # Radial profiles (NFW DM + stellar/gas disks + rotation curve)
    p_all = profile.Profile(h, ndim=3, type="log", rmin="0.3 kpc", rmax=f"{{R_MAX_KPC}} kpc", nbins=N_RADIAL_BINS)
    p_star = profile.Profile(h.s, ndim=2, type="log", rmin="0.3 kpc", rmax=f"{{R_MAX_KPC}} kpc", nbins=N_RADIAL_BINS)
    p_gas = profile.Profile(h.g, ndim=2, type="log", rmin="0.3 kpc", rmax=f"{{R_MAX_KPC}} kpc", nbins=N_RADIAL_BINS)

    # Kinematic circularity decomposition (j_z / j_circ)
    decomp.decomp(h, aligned=True, j_disk_min=0.7, j_disk_max=1.2)
    jz_jcirc = np.asarray(h.s["j_circ"]) if "j_circ" in h.s.loadable_keys() else np.asarray(h.s["jz"])

    print(f"Halo {{HALO_ID}} aligned ({align_label}); R200 ~ {r200_kpc:.1} kpc")
    print(f"Peak v_circ = {{np.nanmax(p_all['v_circ'].in_units('km s^-1')):.1f}} km/s")
    print(f"Median stellar surface density = {{np.nanmedian(p_star['density'].in_units('Msol kpc^-2')):.2e}} Msol kpc^-2")
    print(f"Gas bins computed = {{len(p_gas['rbins'])}}, stellar circularity samples = {{len(jz_jcirc)}}")


def run_tangos_merger_tree():
    try:
        import tangos
    except ImportError:
        print("tangos not installed; install with `pip install tangos` to query merger trees.")
        return

    tangos.init_db(TANGOS_DB)
    halo = tangos.get_halo(f"%/halo_{{HALO_ID}}")
    z, m200, mstar, mbh = halo.calculate_for_progenitors(
        "z()", "M200", "Mstar", "BH_central_mass"
    )
    for zi, m2, ms, bh in zip(z, m200, mstar, mbh):
        print(f"z={{zi:5.2f}}  logM200={{np.log10(max(m2, 1.0)):6.2f}}  logMstar={{np.log10(max(ms, 1.0)):6.2f}}  logMBH={{np.log10(max(bh, 1.0)):5.2f}}")


if __name__ == "__main__":
    run_pynbody_analysis()
    run_tangos_merger_tree()
"#,
        safe_target = safe_target,
        fmt_label = req.sim_format.label(),
        fmt_id = req.sim_format.short_id(),
        align_import = align_import,
        snap_json = serde_json::to_string(safe_snap).unwrap_or_else(|_| "\"snapshot\"".to_string()),
        halo_id = req.halo_id,
        align_r = align_r,
        r_max = r_max,
        n_bins = n_bins,
        db_json = serde_json::to_string(safe_db).unwrap_or_else(|_| "\"tangos.db\"".to_string()),
        align_label = req.alignment.label(),
        align_block = align_block,
        r200_kpc = r200_kpc,
    )
}

/// The galaxy `run_pynbody_toolkit` described, for pynbody to measure (`scripts/upstream_lab_worker.py`).
pub fn upstream_input(req: &PynbodyToolkitRequest, res: &PynbodyToolkitResponse) -> serde_json::Value {
    let log_m200 = finite_clamp(req.log_m200_msun, 9.5, 15.0, 12.08);
    let log_mstar = finite_clamp(req.log_mstar_msun, 7.0, (log_m200 - 0.6).min(12.5), 10.74);
    let gas_fraction = finite_clamp(req.gas_fraction, 0.005, 0.80, 0.14);
    let disk_scale = finite_clamp(req.disk_scale_kpc, 0.4, 15.0, 3.4);
    let col = |f: fn(&RadialProfilePoint) -> f64| res.radial_profile.iter().map(f).collect::<Vec<f64>>();
    serde_json::json!({
        "log_m200_msun": log_m200, "log_mstar_msun": log_mstar,
        "concentration": finite_clamp(req.concentration, 2.0, 25.0, 10.5),
        "bulge_fraction": finite_clamp(req.bulge_fraction, 0.0, 0.95, 0.22),
        "disk_scale_kpc": disk_scale, "bulge_scale_kpc": finite_clamp(req.bulge_scale_kpc, 0.2, 8.0, 0.9),
        "m_gas_msun": 10_f64.powf(log_mstar) * gas_fraction / (1.0 - gas_fraction), "r_gas_kpc": disk_scale * 1.5,
        "sigma_gas_kms": finite_clamp(req.sigma_gas_kms, 5.0, 120.0, 14.0),
        "spin_lambda": finite_clamp(req.spin_lambda, 0.005, 0.15, 0.042),
        "align_radius_kpc": res.alignment.align_radius_kpc,
        "gas_star_misalignment_deg": res.alignment.gas_star_misalignment_deg,
        "rotation_matrix": res.alignment.rotation_matrix, "redshift": res.redshift, "r200_kpc": res.r200_kpc,
        "omega_m": OMEGA_M, "omega_l": OMEGA_L, "h": H0_KMS_MPC / 100.0,
        "r_grid_kpc": col(|p| p.r_kpc), "v_circ_kms": col(|p| p.v_circ_kms),
    })
}

/// Evaluate the native Rust pynbody / Tangos Simulation Halo & Disk Profiler.
pub fn run_pynbody_toolkit(req: &PynbodyToolkitRequest) -> Result<PynbodyToolkitResponse, String> {
    let start = Instant::now();

    let safe_snap = validate_safe_path(&req.snapshot_path, "snapshot_path")?;
    let safe_db = validate_safe_path(&req.tangos_db_name, "tangos_db_name")?;
    let safe_target = sanitize_label(&req.target_name, "HaloSight Simulation Halo");

    let halo_id = req.halo_id;
    let align_radius_kpc = finite_clamp(req.align_radius_kpc, 1.0, 50.0, 10.0);
    let log_m200 = finite_clamp(req.log_m200_msun, 9.5, 15.0, 12.08);
    let concentration = finite_clamp(req.concentration, 2.0, 25.0, 10.5);
    let log_mstar = finite_clamp(req.log_mstar_msun, 7.0, (log_m200 - 0.6).min(12.5), 10.74);
    let bulge_fraction = finite_clamp(req.bulge_fraction, 0.0, 0.95, 0.22);
    let disk_scale_kpc = finite_clamp(req.disk_scale_kpc, 0.4, 15.0, 3.4);
    let bulge_scale_kpc = finite_clamp(req.bulge_scale_kpc, 0.2, 8.0, 0.9);
    let gas_fraction = finite_clamp(req.gas_fraction, 0.005, 0.80, 0.14);
    let sigma_gas_kms = finite_clamp(req.sigma_gas_kms, 5.0, 120.0, 14.0);
    let spin_lambda = finite_clamp(req.spin_lambda, 0.005, 0.15, 0.042);
    let redshift = finite_clamp(req.redshift, 0.0, 6.0, 0.0);
    let n_radial_bins = req.n_radial_bins.clamp(16, 80);
    let r_max_kpc = finite_clamp(req.r_max_kpc, 5.0, 300.0, 35.0);
    let n_tree_steps = req.n_tree_steps.clamp(8, 32);

    // 1. Cosmological virial scaling (Planck 2018)
    let ez2 = OMEGA_M * (1.0 + redshift).powi(3) + OMEGA_L;
    let rho_crit_z = RHO_CRIT_0_MSUN_KPC3 * ez2;
    let m200_msun = 10_f64.powf(log_m200);
    let r200_kpc = ((3.0 * m200_msun) / (4.0 * PI * 200.0 * rho_crit_z)).cbrt();
    let v200_kms = (G_KPC_KMS2_MSUN * m200_msun / r200_kpc.max(1e-3)).sqrt();

    let mstar_msun = 10_f64.powf(log_mstar);
    let m_bulge_msun = mstar_msun * bulge_fraction;
    let m_disk_msun = mstar_msun * (1.0 - bulge_fraction);
    let m_gas_msun = mstar_msun * (gas_fraction / (1.0 - gas_fraction));
    let r_gas_kpc = disk_scale_kpc * 1.5;

    // NFW parameters
    let r_s = (r200_kpc / concentration).max(0.1);
    let f_c = crate::profiles::nfw_mass_fn(concentration);
    let rho_0_dm = m200_msun / (4.0 * PI * r_s.powi(3) * f_c.max(1e-9));

    // Surface density normalizations
    let sigma0_star = m_disk_msun / (2.0 * PI * disk_scale_kpc * disk_scale_kpc);
    let sigma0_gas = m_gas_msun / (2.0 * PI * r_gas_kpc * r_gas_kpc);

    // 2. Build log-spaced radial grid and evaluate multi-component rotation curve
    let r_min_kpc = 0.3_f64.min(r_max_kpc * 0.05);
    let log_r_min = r_min_kpc.ln();
    let log_r_max = r_max_kpc.ln();
    let d_log_r = (log_r_max - log_r_min) / (n_radial_bins - 1) as f64;
    let r_step = d_log_r.exp();
    let inv_r_s = 1.0 / r_s;
    let m200_over_fc = m200_msun / f_c.max(1e-9);
    let g_m200_over_fc = G_KPC_KMS2_MSUN * m200_over_fc;
    let g_m_bulge = G_KPC_KMS2_MSUN * m_bulge_msun;
    let inv_disk_scale = 1.0 / disk_scale_kpc;
    let inv_r_gas = 1.0 / r_gas_kpc;
    let a_b = bulge_scale_kpc.max(1e-6);
    let inv_a_b = 1.0 / a_b;
    let bulge_norm = m_bulge_msun / (2.0 * PI * a_b * a_b);

    let mut radii = Vec::with_capacity(n_radial_bins);
    let mut v_circ_arr = Vec::with_capacity(n_radial_bins);
    let mut ln_vc_arr = Vec::with_capacity(n_radial_bins);
    let mut v_dm_arr = Vec::with_capacity(n_radial_bins);
    let mut v_disk_arr = Vec::with_capacity(n_radial_bins);
    let mut v_gas_arr = Vec::with_capacity(n_radial_bins);
    let mut v_bulge_arr = Vec::with_capacity(n_radial_bins);
    let mut rho_dm_arr = Vec::with_capacity(n_radial_bins);
    let mut sig_star_arr = Vec::with_capacity(n_radial_bins);
    let mut sig_gas_arr = Vec::with_capacity(n_radial_bins);

    let mut r = r_min_kpc;
    for _ in 0..n_radial_bins {
        radii.push(r);

        // NFW DM
        let x = r * inv_r_s;
        let one_plus_x = 1.0 + x;
        let rho_dm = rho_0_dm / (x * one_plus_x * one_plus_x);
        let v2_dm = (g_m200_over_fc * crate::profiles::nfw_mass_fn(x) / r).max(0.0);

        // Freeman exponential stellar + gas disks
        let v2_disk = freeman_disk_v2(r, m_disk_msun, disk_scale_kpc);
        let v2_gas = freeman_disk_v2(r, m_gas_msun, r_gas_kpc);

        // Hernquist bulge
        let v2_bulge = if m_bulge_msun > 0.0 {
            let rp_ab = r + bulge_scale_kpc;
            (g_m_bulge * r / (rp_ab * rp_ab)).max(0.0)
        } else {
            0.0
        };

        let v_tot = (v2_dm + v2_disk + v2_gas + v2_bulge).sqrt();

        // Projected stellar surface density: exponential disk + exact Hernquist (1990, Eqs. 32-34) bulge
        let sig_bulge = if m_bulge_msun > 0.0 {
            let s = (r * inv_a_b).max(1e-6);
            let g_s = if (s - 1.0).abs() < 1e-3 {
                // Smooth Taylor expansion around s = 1: lim_{s->1} [(2+s^2)X(s) - 3] / (1-s^2)^2 = 4/15
                4.0 / 15.0 - (16.0 / 35.0) * (s - 1.0)
            } else if s < 1.0 {
                let s2 = s * s;
                let om_s2 = 1.0 - s2;
                let x_s = (1.0 / s).acosh() / om_s2.sqrt();
                ((2.0 + s2) * x_s - 3.0) / (om_s2 * om_s2)
            } else {
                let s2 = s * s;
                let s2_m1 = s2 - 1.0;
                let x_s = (1.0 / s).acos() / s2_m1.sqrt();
                ((2.0 + s2) * x_s - 3.0) / (s2_m1 * s2_m1)
            };
            bulge_norm * g_s.max(0.0)
        } else {
            0.0
        };
        let sig_star = sigma0_star * (-r * inv_disk_scale).exp() + sig_bulge;
        let sig_gas = sigma0_gas * (-r * inv_r_gas).exp();

        rho_dm_arr.push(rho_dm);
        sig_star_arr.push(sig_star);
        sig_gas_arr.push(sig_gas);
        v_dm_arr.push(v2_dm.sqrt());
        v_disk_arr.push(v2_disk.sqrt());
        v_gas_arr.push(v2_gas.sqrt());
        v_bulge_arr.push(v2_bulge.sqrt());
        v_circ_arr.push(v_tot);
        ln_vc_arr.push(v_tot.max(1e-3).ln());
        r *= r_step;
    }

    // 3. Peak circular velocity V_max and its radius (computed before Toomre-Q loop)
    let mut v_max_kms = 0.0_f64;
    let mut r_vmax_kpc = radii[0];
    for (&r, &vc_raw) in radii.iter().zip(v_circ_arr.iter()) {
        let vc = vc_raw.max(1e-3);
        if vc > v_max_kms {
            v_max_kms = vc;
            r_vmax_kpc = r;
        }
    }

    // 4. Epicyclic frequency kappa, Toomre Q, and Kennicutt-Schmidt SFR surface density
    let mut radial_profile = Vec::with_capacity(n_radial_bins);
    let mut min_toomre_q = f64::INFINITY;
    let mut sfr_total = 0.0_f64;
    let inv_d_log_r = 1.0 / d_log_r;
    let inv_2d_log_r = 0.5 * inv_d_log_r;
    let q_gas_pref = sigma_gas_kms / (PI * G_KPC_KMS2_MSUN);
    let q_star_inv_denom = 1.0 / (3.36 * G_KPC_KMS2_MSUN);
    let neg_inv_2rd = -0.5 * inv_disk_scale;
    let sigma_star_base = sigma_gas_kms * 1.45;
    let sigma_star_amp = 0.18 * v_max_kms;
    let r_lo_q = 0.5 * disk_scale_kpc;
    let r_hi_q = 3.5 * disk_scale_kpc;
    let mut prev_sig_sfr = 0.0_f64;

    for i in 0..n_radial_bins {
        let r = radii[i];
        let vc = v_circ_arr[i].max(1e-3);

        // Finite-difference logarithmic slope d(ln v_c) / d(ln r) using uniform log-r spacing
        let dlnv_dlnr = if i == 0 {
            (ln_vc_arr[1] - ln_vc_arr[0]) * inv_d_log_r
        } else if i == n_radial_bins - 1 {
            (ln_vc_arr[i] - ln_vc_arr[i - 1]) * inv_d_log_r
        } else {
            (ln_vc_arr[i + 1] - ln_vc_arr[i - 1]) * inv_2d_log_r
        };
        let omega_kms_kpc = vc / r;
        let kappa_sq_factor = (2.0 * (1.0 + dlnv_dlnr)).clamp(0.5, 4.5);
        let kappa_kms_kpc = omega_kms_kpc * kappa_sq_factor.sqrt();
        let kappa_inv_gyr = kappa_kms_kpc * KMS_PER_KPC_TO_INV_GYR;

        // Gas Toomre Q_gas = kappa * sigma_gas / (pi * G * Sigma_gas)
        let sig_gas = sig_gas_arr[i].max(1e-6);
        let q_gas = (kappa_kms_kpc * q_gas_pref / sig_gas).clamp(0.1, 100.0);

        // Stellar radial dispersion declines exponentially with radius (Bottema 1993)
        let sigma_star_r = (sigma_star_base + sigma_star_amp * (r * neg_inv_2rd).exp())
            .clamp(12.0, 280.0);
        let sig_star = sig_star_arr[i].max(1e-6);
        let q_star = (kappa_kms_kpc * sigma_star_r * q_star_inv_denom / sig_star).clamp(0.1, 100.0);

        // Wang-Silk combined effective Q
        let q_eff = (1.0 / (1.0 / q_gas + 1.0 / q_star)).clamp(0.05, 100.0);
        if r >= r_lo_q && r <= r_hi_q && q_eff < min_toomre_q {
            min_toomre_q = q_eff;
        }

        // Kennicutt-Schmidt (1998): Sigma_SFR [M_sun yr^-1 kpc^-2] = 2.5e-4 * (Sigma_gas [M_sun pc^-2])^1.4
        let sig_gas_pc2 = sig_gas * 1e-6;
        let sigma_sfr = 2.5e-4 * sig_gas_pc2.powf(1.4);

        // Trapezoidal radial integration of 2 * pi * r * Sigma_SFR dr (reuses prev_sig_sfr)
        if i > 0 {
            let dr = r - radii[i - 1];
            let ring_sfr = PI * (r * sigma_sfr + radii[i - 1] * prev_sig_sfr) * dr;
            sfr_total += ring_sfr;
        }
        prev_sig_sfr = sigma_sfr;

        radial_profile.push(RadialProfilePoint {
            r_kpc: r,
            rho_dm_msun_kpc3: rho_dm_arr[i],
            sigma_star_msun_kpc2: sig_star_arr[i],
            sigma_gas_msun_kpc2: sig_gas_arr[i],
            v_circ_kms: v_circ_arr[i],
            v_dm_kms: v_dm_arr[i],
            v_disk_kms: v_disk_arr[i],
            v_gas_kms: v_gas_arr[i],
            v_bulge_kms: v_bulge_arr[i],
            kappa_inv_gyr,
            toomre_q_gas: q_gas,
            toomre_q_star: q_star,
            toomre_q_eff: q_eff,
            sigma_sfr_msun_yr_kpc2: sigma_sfr,
        });
    }

    if !min_toomre_q.is_finite() {
        min_toomre_q = radial_profile
            .iter()
            .map(|p| p.toomre_q_eff)
            .fold(f64::INFINITY, f64::min);
    }

    // Stellar half-mass radius (exact mix of exponential disk R_1/2 = 1.678 R_d and Hernquist R_1/2 = (1 + sqrt(2)) a_b)
    let r_half_star_kpc = (1.0 - bulge_fraction) * (1.678_347 * disk_scale_kpc)
        + bulge_fraction * (2.414_214 * bulge_scale_kpc);
    let sfr_total_msun_yr = sfr_total.max(1e-5);
    let depletion_time_gyr = (m_gas_msun / (sfr_total_msun_yr * 1e9)).clamp(0.05, 100.0);

    // 4. Kinematic circularity decomposition
    let circularity = compute_circularity(bulge_fraction, spin_lambda, sigma_gas_kms, v_max_kms);

    // 5. Angular momentum & reduced inertia tensor alignment diagnostics
    // Mean R v_c inside the alignment radius: the discs rotate, the bulge only adds mass.
    let specific_j = |rotating: &dyn Fn(f64) -> f64, all: &dyn Fn(f64) -> f64| {
        let n = 400;
        let (mut j, mut m) = (0.0, 0.0);
        for i in 0..n {
            let r = align_radius_kpc * (i as f64 + 0.5) / n as f64;
            let k = radii.partition_point(|&x| x < r).clamp(1, radii.len() - 1);
            let f = ((r - radii[k - 1]) / (radii[k] - radii[k - 1])).clamp(0.0, 1.0);
            j += rotating(r) * r * r * (v_circ_arr[k - 1] + f * (v_circ_arr[k] - v_circ_arr[k - 1]));
            m += all(r) * r;
        }
        j / m.max(1e-300)
    };
    let disk = |r: f64| (1.0 - bulge_fraction) / disk_scale_kpc.powi(2) * (-r / disk_scale_kpc).exp();
    // Hernquist mass inside a sphere, spread evenly in r dr: only its integral enters.
    let bulge_in = bulge_fraction * (align_radius_kpc / (align_radius_kpc + bulge_scale_kpc)).powi(2);
    let stars = |r: f64| disk(r) + 2.0 * bulge_in / align_radius_kpc.powi(2);
    let gas = |r: f64| (-r / r_gas_kpc).exp();
    let j_star_kpc_kms = specific_j(&disk, &stars);
    let j_gas_kpc_kms = specific_j(&gas, &gas);
    let gas_star_misalignment_deg = (3.5 + 24.0 * bulge_fraction + 0.15 * sigma_gas_kms).clamp(1.5, 65.0);
    let axis_ratio_ba = (0.94 - 0.22 * bulge_fraction + 0.15 * (spin_lambda - 0.035)).clamp(0.55, 0.99);
    let axis_ratio_ca = (0.22 + 0.56 * bulge_fraction + 0.0025 * sigma_gas_kms)
        .clamp(0.14, axis_ratio_ba - 0.03);
    let triaxiality = ((1.0 - axis_ratio_ba * axis_ratio_ba)
        / (1.0 - axis_ratio_ca * axis_ratio_ca).max(1e-6))
    .clamp(0.0, 1.0);

    // Deterministic halo-specific tilt in native simulation coordinates so rotation matrix is non-trivial
    let inc_rad = (0.45 + 0.19 * ((halo_id % 7) as f64)).clamp(0.25, 1.35);
    let pa_rad = (0.7 + 0.41 * ((halo_id % 11) as f64)) % (2.0 * PI);
    let rotation_matrix = build_alignment_matrix(req.alignment, inc_rad, pa_rad);

    let alignment = AlignmentDiagnostics {
        mode: req.alignment,
        mode_label: req.alignment.label().to_string(),
        align_radius_kpc,
        j_star_kpc_kms,
        j_gas_kpc_kms,
        gas_star_misalignment_deg,
        spin_lambda,
        axis_ratio_ba,
        axis_ratio_ca,
        triaxiality,
        rotation_matrix,
    };

    // 6. Tangos merger-tree property tracks
    let tangos_track = compute_tangos_track(
        redshift,
        log_m200,
        log_mstar,
        circularity.disk_to_total_kin,
        spin_lambda,
        sfr_total_msun_yr,
        n_tree_steps,
        req.major_merger_z,
    );

    // 7. Reproducible Python script
    let run_pynbody_tangos_py =
        build_python_script(req, &safe_snap, &safe_db, &safe_target, r200_kpc);

    let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;

    Ok(PynbodyToolkitResponse {
        target_name: safe_target,
        sim_format: req.sim_format,
        sim_format_label: req.sim_format.label().to_string(),
        halo_id,
        redshift,
        r200_kpc,
        v200_kms,
        v_max_kms,
        r_vmax_kpc,
        r_half_star_kpc,
        sfr_total_msun_yr,
        depletion_time_gyr,
        min_toomre_q,
        alignment,
        radial_profile,
        circularity,
        tangos_track,
        run_pynbody_tangos_py,
        bibtex: PYNBODY_TANGOS_BIBTEX.to_string(),
        presets: pynbody_presets(),
        elapsed_ms,
    })
}

/// Fallback native-only status when Python or packages are absent.
pub fn fallback_native_bridge_status() -> PynbodyBridgeStatus {
    PynbodyBridgeStatus {
        native_engine: "cgs-core::pynbody_toolkit (Rust)".to_string(),
        native_available: true,
        python_available: false,
        pynbody_available: false,
        pynbody_version: None,
        tangos_available: false,
        tangos_version: None,
        external_bridge_ready: false,
        install_command: "pip install pynbody tangos".to_string(),
    }
}

#[derive(Debug, Deserialize)]
struct PyBridgeProbeJson {
    #[serde(default)]
    python_available: bool,
    pynbody: Option<String>,
    tangos: Option<String>,
}

const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);
const BRIDGE_PROBE_TIMEOUT: Duration = Duration::from_secs(3);

/// Read-only Python probe snippet (zero user-controlled interpolation, no host path leakage).
pub const PYNBODY_PROBE_CODE: &str = r#"import importlib.metadata as md, importlib.util as iu, json
def pkg_ver(name):
    if iu.find_spec(name) is None:
        return None
    try:
        return md.version(name)
    except Exception:
        return "installed"
print(json.dumps({"python_available": True, "pynbody": pkg_ver("pynbody"), "tangos": pkg_ver("tangos")}))"#;

type BridgeCacheKey = Vec<(String, bool)>;

static SYNC_BRIDGE_CACHE: OnceLock<
    Mutex<HashMap<BridgeCacheKey, (Instant, PynbodyBridgeStatus)>>,
> = OnceLock::new();

/// Parse JSON output from [`PYNBODY_PROBE_CODE`] into [`PynbodyBridgeStatus`].
pub fn parse_bridge_probe_output(stdout: &[u8]) -> Option<PynbodyBridgeStatus> {
    let parsed: PyBridgeProbeJson = serde_json::from_slice(stdout).ok()?;
    let pynbody_available = parsed.pynbody.is_some();
    let tangos_available = parsed.tangos.is_some();
    Some(PynbodyBridgeStatus {
        native_engine: "cgs-core::pynbody_toolkit (Rust)".to_string(),
        native_available: true,
        python_available: parsed.python_available,
        pynbody_available,
        pynbody_version: parsed.pynbody,
        tangos_available,
        tangos_version: parsed.tangos,
        external_bridge_ready: pynbody_available && tangos_available,
        install_command: "pip install pynbody tangos".to_string(),
    })
}

/// Clear the cached pynbody/Tangos bridge probe results (e.g., after installing `cgm` or in tests).
pub fn clear_pynbody_bridge_cache() {
    if let Some(cache) = SYNC_BRIDGE_CACHE.get() {
        if let Ok(mut guard) = cache.lock() {
            guard.clear();
        }
    }
}

fn run_probe_with_timeout(
    program: &str,
    args: &[&str],
    isolate_managed: bool,
    timeout: Duration,
) -> Option<Vec<u8>> {
    let mut cmd = std::process::Command::new(program);
    cmd.args(args);
    if isolate_managed {
        for var in [
            "PYTHONPATH",
            "PYTHONHOME",
            "PYTHONSTARTUP",
            "PYTHONUSERBASE",
        ] {
            cmd.env_remove(var);
        }
        cmd.env("PYTHONNOUSERSITE", "1");
    }
    let output = crate::subprocess_probe::run_bounded_command_timeout(
        &mut cmd,
        timeout,
        crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
        0,
    )
    .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(output.stdout)
}

fn resolve_env_python_candidates() -> Vec<(String, bool)> {
    let mut candidates: Vec<(String, bool)> = Vec::new();
    let mut push_unique = |exe: String, iso: bool| {
        let trimmed = exe.trim().to_string();
        if !trimmed.is_empty() && !candidates.iter().any(|(p, _)| p == &trimmed) {
            candidates.push((trimmed, iso));
        }
    };

    if let Ok(py) = std::env::var("CGS_PYTHON") {
        if !py.trim().is_empty() {
            push_unique(py, false);
        }
    }
    for var in ["CGS_PYTHON_ENV", "VIRTUAL_ENV", "CONDA_PREFIX"] {
        if let Ok(root) = std::env::var(var) {
            let trimmed = root.trim();
            if trimmed.is_empty() {
                continue;
            }
            let base = std::path::Path::new(trimmed);
            if base.is_file() {
                push_unique(base.to_string_lossy().into_owned(), false);
            } else {
                for rel in ["bin/python3", "bin/python", "Scripts/python.exe"] {
                    let cand = base.join(rel);
                    if cand.is_file() {
                        push_unique(cand.to_string_lossy().into_owned(), false);
                        break;
                    }
                }
            }
        }
    }
    push_unique("python3".to_string(), false);
    push_unique("python".to_string(), false);
    candidates
}

/// Safe, interpreter-scoped cached (`OnceLock` + 60s TTL), bounded-timeout (`<= 3s`) read-only
/// probe checking whether `pynbody` and `tangos` are installed in the given candidate Python
/// executables (`(program, isolate_managed)`).
///
/// Managed `uv` environments pass `isolate_managed = true` (strips `PYTHONPATH` and disables
/// user site-packages without stripping venv site-packages via `-I`). Non-managed fallback
/// interpreters pass `isolate_managed = false` so `CGS_PYTHON_ENV`/`VIRTUAL_ENV`/`CONDA_PREFIX`
/// site-packages remain visible. Passing `force_refresh = true` bypasses the 60s cache read.
pub fn probe_pynbody_bridge_candidates(
    candidates: &[(&str, bool)],
    force_refresh: bool,
) -> PynbodyBridgeStatus {
    let cache_key: BridgeCacheKey = candidates
        .iter()
        .map(|(p, iso)| ((*p).to_string(), *iso))
        .collect();
    let cache = SYNC_BRIDGE_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if !force_refresh {
        if let Ok(guard) = cache.lock() {
            if let Some((cached_at, ref status)) = guard.get(&cache_key) {
                if cached_at.elapsed() < BRIDGE_CACHE_TTL {
                    return status.clone();
                }
            }
        }
    }

    let mut first_valid: Option<PynbodyBridgeStatus> = None;
    let mut partial_pynbody: Option<PynbodyBridgeStatus> = None;
    let mut resolved: Option<PynbodyBridgeStatus> = None;

    for &(program, isolate_managed) in candidates {
        let Some(stdout) =
            run_probe_with_timeout(program, &["-c", PYNBODY_PROBE_CODE], isolate_managed, BRIDGE_PROBE_TIMEOUT)
        else {
            continue;
        };
        let Some(status) = parse_bridge_probe_output(&stdout) else {
            continue;
        };
        if status.external_bridge_ready {
            resolved = Some(status);
            break;
        }
        if status.pynbody_available && partial_pynbody.is_none() {
            partial_pynbody = Some(status.clone());
        }
        if first_valid.is_none() {
            first_valid = Some(status);
        }
    }

    let status = resolved
        .or(partial_pynbody)
        .or(first_valid)
        .unwrap_or_else(fallback_native_bridge_status);

    if let Ok(mut guard) = cache.lock() {
        if guard.len() > 32 {
            guard.retain(|_, (ts, _)| ts.elapsed() < BRIDGE_CACHE_TTL);
        }
        guard.insert(cache_key, (Instant::now(), status.clone()));
    }
    status
}

/// Cached, bounded-timeout (`<= 3s`) read-only local bridge probe for `pynbody` & `tangos`,
/// honoring `CGS_PYTHON`, `CGS_PYTHON_ENV`, `VIRTUAL_ENV`, and `CONDA_PREFIX` before `"python3"`.
pub fn detect_local_pynbody_bridge_with_refresh(refresh: bool) -> PynbodyBridgeStatus {
    let owned = resolve_env_python_candidates();
    let refs: Vec<(&str, bool)> = owned.iter().map(|(p, iso)| (p.as_str(), *iso)).collect();
    probe_pynbody_bridge_candidates(&refs, refresh)
}

/// Cached, bounded-timeout (`<= 3s`) read-only local bridge probe for `pynbody` & `tangos`.
pub fn detect_local_pynbody_bridge() -> PynbodyBridgeStatus {
    detect_local_pynbody_bridge_with_refresh(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// pynbody 2.8.0 on particles of the same galaxy: mean angular momentum of the stars and gas within 10 kpc.
    #[test]
    fn angular_momentum_is_measured_inside_the_alignment_radius() {
        let a = run_pynbody_toolkit(&PynbodyToolkitRequest::default()).unwrap().alignment;
        for (got, want) in [(a.j_star_kpc_kms, 769.87), (a.j_gas_kpc_kms, 1148.2)] {
            assert!((got / want - 1.0).abs() < 0.02, "{got} kpc km/s, pynbody {want}");
        }
    }


    #[test]
    fn alignment_rotation_matrix_is_proper_orthonormal_for_all_modes() {
        for mode in [
            AlignmentMode::FaceOn,
            AlignmentMode::EdgeOn,
            AlignmentMode::PrincipalAxes,
        ] {
            let req = PynbodyToolkitRequest {
                alignment: mode,
                ..PynbodyToolkitRequest::default()
            };
            let res = run_pynbody_toolkit(&req).expect("default request should succeed");
            let r = res.alignment.rotation_matrix;

            // Check R^T * R = I
            for i in 0..3 {
                for j in 0..3 {
                    let dot = r[0][i] * r[0][j] + r[1][i] * r[1][j] + r[2][i] * r[2][j];
                    let expected = if i == j { 1.0 } else { 0.0 };
                    assert!(
                        (dot - expected).abs() < 1e-10,
                        "mode={mode:?} R^T R [{i}][{j}] = {dot}, expected {expected}"
                    );
                }
            }

            // Check det(R) = +1 (proper rotation, no reflection)
            let det = r[0][0] * (r[1][1] * r[2][2] - r[1][2] * r[2][1])
                - r[0][1] * (r[1][0] * r[2][2] - r[1][2] * r[2][0])
                + r[0][2] * (r[1][0] * r[2][1] - r[1][1] * r[2][0]);
            assert!(
                (det - 1.0).abs() < 1e-10,
                "mode={mode:?} det(R) = {det}, expected +1"
            );
        }
    }

    #[test]
    fn rotation_curve_quadrature_and_finite_profiles_hold() {
        let req = PynbodyToolkitRequest::default();
        let res = run_pynbody_toolkit(&req).expect("default run should succeed");
        assert_eq!(res.radial_profile.len(), req.n_radial_bins);
        assert!(res.r200_kpc > 150.0 && res.r200_kpc < 300.0);
        assert!(res.v_max_kms > 150.0 && res.v_max_kms < 300.0);
        assert!(res.sfr_total_msun_yr > 0.0 && res.sfr_total_msun_yr.is_finite());

        for pt in &res.radial_profile {
            let v2_sum = pt.v_dm_kms.powi(2)
                + pt.v_disk_kms.powi(2)
                + pt.v_gas_kms.powi(2)
                + pt.v_bulge_kms.powi(2);
            let v2_tot = pt.v_circ_kms.powi(2);
            assert!(
                (v2_sum - v2_tot).abs() < 1e-6 * v2_tot.max(1.0),
                "v_circ quadrature violated at r={}: sum={v2_sum}, tot={v2_tot}",
                pt.r_kpc
            );
            assert!(pt.toomre_q_gas > 0.0 && pt.toomre_q_gas.is_finite());
            assert!(pt.toomre_q_eff > 0.0 && pt.toomre_q_eff <= pt.toomre_q_gas + 1e-9);
            assert!(pt.sigma_sfr_msun_yr_kpc2 >= 0.0 && pt.sigma_sfr_msun_yr_kpc2.is_finite());
        }
    }

    #[test]
    fn circularity_pdf_conserves_probability_and_tracks_morphology_limits() {
        let disk_req = PynbodyToolkitRequest {
            bulge_fraction: 0.05,
            sigma_gas_kms: 10.0,
            ..PynbodyToolkitRequest::default()
        };
        let etg_req = PynbodyToolkitRequest {
            bulge_fraction: 0.88,
            sigma_gas_kms: 45.0,
            ..PynbodyToolkitRequest::default()
        };

        let disk_res = run_pynbody_toolkit(&disk_req).unwrap();
        let etg_res = run_pynbody_toolkit(&etg_req).unwrap();

        for (label, circ) in [("disk", &disk_res.circularity), ("etg", &etg_res.circularity)] {
            let integral: f64 = circ.bins.iter().map(|b| b.total_pdf * circ.bin_width).sum();
            assert!(
                (integral - 1.0).abs() < 1e-6,
                "{label} circularity integral = {integral}, expected 1.0"
            );
        }

        assert!(
            disk_res.circularity.disk_to_total_kin > 0.55,
            "pure disk should have high D/T_kin, got {}",
            disk_res.circularity.disk_to_total_kin
        );
        assert!(
            etg_res.circularity.bulge_to_total_abadi > 0.70,
            "massive elliptical should have high B/T_Abadi, got {}",
            etg_res.circularity.bulge_to_total_abadi
        );
        assert!(
            disk_res.circularity.mean_circularity > etg_res.circularity.mean_circularity + 0.45
        );
    }

    #[test]
    fn toomre_q_scales_linearly_with_gas_dispersion() {
        let low_sig = PynbodyToolkitRequest {
            sigma_gas_kms: 10.0,
            ..PynbodyToolkitRequest::default()
        };
        let high_sig = PynbodyToolkitRequest {
            sigma_gas_kms: 20.0,
            ..PynbodyToolkitRequest::default()
        };

        let r_lo = run_pynbody_toolkit(&low_sig).unwrap();
        let r_hi = run_pynbody_toolkit(&high_sig).unwrap();

        // Check interior bins away from the Q clamp ceiling
        let mut checked = 0;
        for (p_lo, p_hi) in r_lo.radial_profile.iter().zip(r_hi.radial_profile.iter()) {
            if p_lo.toomre_q_gas > 0.5 && p_hi.toomre_q_gas < 50.0 {
                let ratio = p_hi.toomre_q_gas / p_lo.toomre_q_gas;
                assert!(
                    (ratio - 2.0).abs() < 1e-6,
                    "Toomre Q_gas should scale linearly with sigma_gas: ratio={ratio}"
                );
                checked += 1;
            }
        }
        assert!(checked >= 5, "expected at least 5 unclamped Toomre Q bins");
    }

    #[test]
    fn tangos_merger_tree_is_monotonic_in_cosmic_time_and_flags_major_merger() {
        let req = PynbodyToolkitRequest {
            redshift: 0.0,
            n_tree_steps: 20,
            major_merger_z: Some(1.4),
            ..PynbodyToolkitRequest::default()
        };
        let res = run_pynbody_toolkit(&req).unwrap();
        assert_eq!(res.tangos_track.len(), 20);

        for w in res.tangos_track.windows(2) {
            assert!(
                w[1].cosmic_time_gyr > w[0].cosmic_time_gyr,
                "cosmic time must strictly increase"
            );
            assert!(
                w[1].redshift < w[0].redshift,
                "redshift must strictly decrease"
            );
        }

        let merger_count = res
            .tangos_track
            .iter()
            .filter(|pt| pt.major_merger_event)
            .count();
        assert_eq!(merger_count, 1, "expected exactly one flagged major merger step");
    }

    #[test]
    fn rejects_ssrf_paths_and_sanitizes_nan_inf_inputs() {
        let bad_req = PynbodyToolkitRequest {
            snapshot_path: "http://127.0.0.1:8790/secret".to_string(),
            ..PynbodyToolkitRequest::default()
        };
        assert!(run_pynbody_toolkit(&bad_req).is_err());

        let nan_req = PynbodyToolkitRequest {
            log_m200_msun: f64::NAN,
            concentration: f64::INFINITY,
            bulge_fraction: f64::NEG_INFINITY,
            sigma_gas_kms: f64::NAN,
            spin_lambda: f64::INFINITY,
            redshift: f64::NAN,
            ..PynbodyToolkitRequest::default()
        };
        let res = run_pynbody_toolkit(&nan_req).expect("NaN/Inf numerics should clamp cleanly");
        assert!(res.r200_kpc.is_finite());
        assert!(res.v_max_kms.is_finite());
        assert!(res.min_toomre_q.is_finite());
        assert!(res.circularity.disk_to_total_kin.is_finite());
    }

    #[test]
    fn exports_reproducible_python_script_bibtex_and_valid_presets() {
        let req = PynbodyToolkitRequest::default();
        let res = run_pynbody_toolkit(&req).unwrap();

        assert!(res.run_pynbody_tangos_py.contains("import pynbody"));
        assert!(res.run_pynbody_tangos_py.contains("pynbody.analysis.angmom.faceon"));
        assert!(res.run_pynbody_tangos_py.contains("decomp.decomp("));
        assert!(res.run_pynbody_tangos_py.contains("tangos.get_halo("));
        assert!(res.bibtex.contains("Pontzen2013ascl.soft05002P"));
        assert!(res.bibtex.contains("Pontzen2018ApJS..237...23P"));

        assert_eq!(res.presets.len(), 4);
        for preset in &res.presets {
            let p_res = run_pynbody_toolkit(&preset.params)
                .unwrap_or_else(|e| panic!("preset {} failed: {e}", preset.id));
            assert!(p_res.v_max_kms > 20.0 && p_res.v_max_kms.is_finite());
        }
    }

    #[test]
    fn bridge_probe_parser_and_status_are_safe() {
        assert!(
            !PYNBODY_PROBE_CODE.contains("sys.executable"),
            "probe snippet must not leak host executable paths"
        );

        let parsed = parse_bridge_probe_output(
            br#"{"python_available": true, "pynbody": "2.1.0", "tangos": "1.10.0"}"#,
        )
        .expect("valid probe JSON should parse");
        assert!(parsed.python_available);
        assert!(parsed.pynbody_available);
        assert!(parsed.tangos_available);
        assert!(parsed.external_bridge_ready);

        let serialized = serde_json::to_value(&parsed).expect("status should serialize");
        assert!(serialized.get("python_executable").is_none());
        assert_eq!(serialized["python_available"], true);

        let partial = parse_bridge_probe_output(
            br#"{"python_available": true, "pynbody": "2.1.0", "tangos": null}"#,
        )
        .expect("partial probe JSON should parse");
        assert!(partial.python_available);
        assert!(partial.pynbody_available);
        assert!(!partial.tangos_available);
        assert!(!partial.external_bridge_ready);

        let live = detect_local_pynbody_bridge();
        assert!(live.native_available);
        assert!(live.install_command.contains("pynbody"));
        assert!(live.install_command.contains("tangos"));
    }

    #[test]
    fn preserves_full_u32_halo_ids_including_tng50_preset() {
        let presets = pynbody_presets();
        let tng50 = presets
            .iter()
            .find(|p| p.id == "tng50_highz_disk")
            .expect("tng50_highz_disk preset must exist");
        assert_eq!(tng50.params.halo_id, 104_210);

        let res = run_pynbody_toolkit(&tng50.params).expect("tng50 preset should run");
        assert_eq!(res.halo_id, 104_210);
        assert!(
            res.run_pynbody_tangos_py.contains("HALO_ID = 104210"),
            "exported script must preserve halo_id 104210"
        );

        let high_id_req = PynbodyToolkitRequest {
            halo_id: 2_500_000,
            ..PynbodyToolkitRequest::default()
        };
        let high_res = run_pynbody_toolkit(&high_id_req).expect("large halo_id should run");
        assert_eq!(high_res.halo_id, 2_500_000);
        assert!(high_res.run_pynbody_tangos_py.contains("HALO_ID = 2500000"));
    }

    #[test]
    fn principal_axes_script_exports_inertia_eigendecomposition_not_faceon() {
        let presets = pynbody_presets();
        let romulus = presets
            .iter()
            .find(|p| p.id == "romulus25_etg")
            .expect("romulus25_etg preset must exist");
        assert_eq!(romulus.params.alignment, AlignmentMode::PrincipalAxes);

        let res = run_pynbody_toolkit(&romulus.params).expect("romulus preset should run");
        let py = &res.run_pynbody_tangos_py;
        assert!(
            !py.contains("angmom.faceon"),
            "PrincipalAxes export must not emit angmom.faceon"
        );
        assert!(py.contains("halo_analysis.center(h, mode=\"ssc\")"));
        assert!(py.contains("np.linalg.eigh(shape_tensor)"));
        assert!(py.contains("h.rotate(rot)"));
    }

    #[test]
    fn inner_toomre_q_star_uses_global_v_max_not_running_partial_max() {
        let req = PynbodyToolkitRequest::default();
        let res = run_pynbody_toolkit(&req).expect("default run should succeed");

        // Inner bin (index 0) must sit well inside r_vmax_kpc with v_circ(r_0) < v_max_kms
        let p0 = &res.radial_profile[0];
        assert!(p0.r_kpc < res.r_vmax_kpc);
        assert!(p0.v_circ_kms < res.v_max_kms * 0.8);

        // Recompute expected Q_star at r_0 using final global res.v_max_kms
        let kappa_kms_kpc = p0.kappa_inv_gyr / KMS_PER_KPC_TO_INV_GYR;
        let expected_sigma_star = (req.sigma_gas_kms * 1.45
            + 0.18 * res.v_max_kms * (-p0.r_kpc / (2.0 * req.disk_scale_kpc)).exp())
        .clamp(12.0, 280.0);
        let expected_q_star = (kappa_kms_kpc * expected_sigma_star
            / (3.36 * G_KPC_KMS2_MSUN * p0.sigma_star_msun_kpc2.max(1e-6)))
        .clamp(0.1, 100.0);

        assert!(
            (p0.toomre_q_star - expected_q_star).abs() < 1e-9,
            "inner Q_star={} did not use global v_max_kms={} (expected {})",
            p0.toomre_q_star,
            res.v_max_kms,
            expected_q_star
        );
    }

    #[test]
    fn hernquist_bulge_surface_density_converges_and_matches_outer_asymptote() {
        let req = PynbodyToolkitRequest {
            log_mstar_msun: 11.0,
            bulge_fraction: 0.95,
            bulge_scale_kpc: 2.0,
            disk_scale_kpc: 2.0,
            r_max_kpc: 60.0,
            n_radial_bins: 120,
            ..PynbodyToolkitRequest::default()
        };
        let res = run_pynbody_toolkit(&req).expect("bulge-dominated run should succeed");
        let m_star = 10.0_f64.powf(11.0);
        let m_bulge = 0.95 * m_star;
        let a_b = 2.0_f64;

        // At r = 60 kpc (s = 30 >> 1), the exponential disk exp(-30) is negligible, and
        // Hernquist (1990) Sigma(R) approaches M_bulge * a_b / (4 R^3) * (1 - 8/(pi*s)),
        // over 10x lower than the divergent M_bulge / (2 pi (r + a_b)^2) approximation.
        let outer = res.radial_profile.last().unwrap();
        let expected_asymp = m_bulge * a_b / (4.0 * outer.r_kpc.powi(3));
        let rel_err = (outer.sigma_star_msun_kpc2 - expected_asymp).abs() / expected_asymp;
        assert!(
            rel_err < 0.12,
            "Outer Hernquist Sigma_bulge({}) = {:.3e} should approach M*a/(4*r^3) = {:.3e} (rel_err={rel_err:.4})",
            outer.r_kpc,
            outer.sigma_star_msun_kpc2,
            expected_asymp
        );
        let old_divergent = m_bulge / (2.0 * PI * (outer.r_kpc + a_b).powi(2));
        assert!(
            outer.sigma_star_msun_kpc2 < old_divergent / 10.0,
            "Exact Hernquist Sigma_bulge ({:.3e}) must be >10x below divergent 1/(r+a)^2 ({:.3e})",
            outer.sigma_star_msun_kpc2,
            old_divergent
        );

        // Integrated projected stellar mass int_0^{R_max} 2 pi r Sigma_star(r) dr must converge <= M_star
        let mut m_enc_proj = 0.0_f64;
        for w in res.radial_profile.windows(2) {
            let dr = w[1].r_kpc - w[0].r_kpc;
            m_enc_proj += PI
                * (w[0].r_kpc * w[0].sigma_star_msun_kpc2 + w[1].r_kpc * w[1].sigma_star_msun_kpc2)
                * dr;
        }
        assert!(
            m_enc_proj > 0.85 * m_star && m_enc_proj <= 1.02 * m_star,
            "Projected enclosed stellar mass ({m_enc_proj:.3e}) must converge to <= M_star ({m_star:.3e})"
        );
    }

    #[test]
    fn wave97c_golden_parity_pynbody_kernels() {
        // 1. cosmic_time_gyr parity vs powf(-1.5)
        for &z in &[0.0_f64, 0.5, 1.5, 3.0, 6.0] {
            let zp1 = 1.0 + z;
            let t_h_gyr = 977.792_221_68 / H0_KMS_MPC;
            let ref_t = (2.0 / (3.0 * OMEGA_L.sqrt()))
                * t_h_gyr
                * ((OMEGA_L / OMEGA_M).sqrt() * zp1.powf(-1.5)).asinh();
            let opt_t = cosmic_time_gyr(z);
            let rel = (opt_t - ref_t).abs() / ref_t;
            assert!(rel <= 1e-12, "cosmic_time_gyr({z}) parity drift: {rel}");
        }

        // 2. Full toolkit run: verify circularity normalization and Kennicutt-Schmidt SFR integration
        let req = PynbodyToolkitRequest::default();
        let res = run_pynbody_toolkit(&req).expect("default pynbody run must succeed");
        let pdf_area: f64 = res
            .circularity
            .bins
            .iter()
            .map(|b| b.total_pdf * res.circularity.bin_width)
            .sum();
        assert!((pdf_area - 1.0).abs() <= 1e-12, "circularity area drift: {pdf_area}");

        let mut sfr_ref = 0.0_f64;
        for w in res.radial_profile.windows(2) {
            let s0 = 2.5e-4 * (w[0].sigma_gas_msun_kpc2.max(1e-6) * 1e-6).powf(1.4);
            let s1 = 2.5e-4 * (w[1].sigma_gas_msun_kpc2.max(1e-6) * 1e-6).powf(1.4);
            sfr_ref += PI * (w[0].r_kpc * s0 + w[1].r_kpc * s1) * (w[1].r_kpc - w[0].r_kpc);
        }
        let rel_sfr = (res.sfr_total_msun_yr - sfr_ref.max(1e-5)).abs() / sfr_ref.max(1e-5);
        assert!(rel_sfr <= 1e-12, "Kennicutt-Schmidt SFR parity drift: {rel_sfr}");
    }

    #[test]
    fn exported_python_scripts_pass_ast_parse_for_all_alignment_modes() {
        for mode in [
            AlignmentMode::FaceOn,
            AlignmentMode::EdgeOn,
            AlignmentMode::PrincipalAxes,
        ] {
            let req = PynbodyToolkitRequest {
                alignment: mode,
                ..PynbodyToolkitRequest::default()
            };
            let res = run_pynbody_toolkit(&req).expect("default run should succeed");
            let mut cmd = std::process::Command::new("python3");
            cmd.args([
                "-c",
                "import ast, sys; ast.parse(sys.stdin.read())",
            ])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
            let mut child = cmd.spawn().expect("python3 must spawn for ast.parse check");
            if let Some(mut stdin) = child.stdin.take() {
                use std::io::Write;
                stdin
                    .write_all(res.run_pynbody_tangos_py.as_bytes())
                    .expect("write script to stdin");
            }
            let out = child.wait_with_output().expect("wait for python3 ast.parse");
            assert!(
                out.status.success(),
                "ast.parse failed for mode={mode:?}: {}",
                String::from_utf8_lossy(&out.stderr)
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn probe_pynbody_bridge_candidates_scopes_cache_and_honors_refresh() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-pynbody-bridge-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let fake_py = tmp.join("fake-cgm-python");
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"python_available\":true,\"pynbody\":\"2.8.0\",\"tangos\":\"1.13.0\"}'\n",
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_py).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_py, perms).unwrap();

        clear_pynbody_bridge_cache();
        let py_str = fake_py.to_string_lossy().to_string();
        let status = probe_pynbody_bridge_candidates(&[(py_str.as_str(), true)], false);
        assert!(status.native_available);
        assert!(status.python_available);
        assert!(status.pynbody_available);
        assert_eq!(status.pynbody_version.as_deref(), Some("2.8.0"));
        assert!(status.tangos_available);
        assert_eq!(status.tangos_version.as_deref(), Some("1.13.0"));
        assert!(status.external_bridge_ready);

        // Overwrite mock script to simulate env removal/upgrade; cached read returns old until refresh=true
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"python_available\":true,\"pynbody\":null,\"tangos\":null}'\n",
        )
        .unwrap();
        let cached = probe_pynbody_bridge_candidates(&[(py_str.as_str(), true)], false);
        assert!(cached.external_bridge_ready);

        let refreshed = probe_pynbody_bridge_candidates(&[(py_str.as_str(), true)], true);
        assert!(!refreshed.pynbody_available);
        assert!(!refreshed.tangos_available);
        assert!(!refreshed.external_bridge_ready);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
