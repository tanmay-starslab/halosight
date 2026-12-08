//! SKIRT / RADMC-3D 3D Dust Radiative Transfer Studio (`skirt_toolkit`).
//!
//! Provides a fast, physically grounded 3D dust radiative-transfer preview engine
//! coupled with canonical parameter-file exporters for:
//! - **SKIRT 9** (Camps & Baes 2020, *Astronomy & Computing*, 31, 100381) via `halosight.ski` XML
//! - **RADMC-3D** (Dullemond et al. 2012, *ascl:1202.015*) via `radmc3d.inp` and `run_radmc3d.py`
//!
//! Physics modeled:
//! - 3D exponential stellar + dust disk plus central bulge with 2-arm spiral modulation.
//! - Inclination-dependent optical depth $\tau_V(i)$ and V-band attenuation $A_V(i)$
//!   satisfying $A_V(\text{edge-on}) > A_V(\text{face-on})$.
//! - Multi-component UV-to-mm SED (`0.1` to `1000 um`): intrinsic stellar, direct attenuated
//!   stellar, Henyey-Greenstein scattered light, and energy-balanced thermal dust + PAH
//!   re-emission ($L_{\mathrm{IR}} = L_{\mathrm{abs}}$).
//! - 2D mock optical continuum, ALMA sub-mm dust continuum, and line-of-sight $\tau_V$ maps.

use crate::subprocess_probe::{
    path_free_binary_label, probe_external_binary, read_confined_text_file,
    run_bounded_command_timeout, sanitized_stderr_snippet, BoundedProbeError, IsolatedTempDir,
    DEFAULT_CONFINED_OUTPUT_MAX_BYTES, DEFAULT_PROBE_MAX_STDERR_BYTES,
    DEFAULT_PROBE_MAX_STDOUT_BYTES,
};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::process::Command;
use std::time::Duration;

/// Default wall-clock timeout for local SKIRT 9 binary execution.
pub const SKIRT_UPSTREAM_TIMEOUT: Duration = Duration::from_secs(30);

fn default_skirt_engine_mode() -> String {
    "Analytical Preview".to_string()
}

/// Canonical BibTeX citations for SKIRT 9 and RADMC-3D.
pub const SKIRT_RADMC3D_BIBTEX: &str = r#"@ARTICLE{Camps2020A&C....3100381C,
       author = {{Camps}, Peter and {Baes}, Maarten},
        title = "{SKIRT 9: Redesigning an advanced dust radiative transfer code to allow kinematics, line transfer and polarization by aligned dust grains}",
      journal = {Astronomy and Computing},
         year = 2020,
        month = apr,
       volume = {31},
          eid = {100381},
        pages = {100381},
          doi = {10.1016/j.ascom.2020.100381},
archivePrefix = {arXiv},
       eprint = {2003.00721},
 primaryClass = {astro-ph.IM}
}

@MISC{Dullemond2012,
       author = {{Dullemond}, C.~P. and {Juhasz}, A. and {Pohl}, A. and {Sereshti}, F. and {Shetty}, R. and {Peters}, T. and {Commercon}, B. and {Flock}, M.},
        title = "{RADMC-3D: A multi-purpose radiative transfer tool}",
 howpublished = {Astrophysics Source Code Library, record ascl:1202.015},
         year = 2012,
        month = feb,
          eid = {ascl:1202.015}
}"#;

/// Request payload for `POST /api/toolkits/skirt/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct SkirtToolkitRequest {
    /// Named galaxy preset (`mw_spiral`, `edge_on_dust_lane`, `starburst_ulirg`,
    /// `high_z_submm`, `compact_quiescent`, or `custom`).
    pub preset: String,
    /// Disk inclination in degrees (`0` = face-on, `90` = edge-on).
    pub inclination_deg: f64,
    /// Log10 stellar mass in solar masses.
    pub log10_mstar_msun: f64,
    /// Star formation rate in Msun / yr.
    pub sfr_msun_yr: f64,
    /// Dust-to-metal mass ratio (fiducial 0.30).
    pub dust_to_metal_ratio: f64,
    /// Optional explicit log10 dust mass in solar masses.
    pub log10_mdust_msun: Option<f64>,
    /// Exponential stellar disk scale radius in kpc.
    pub scale_radius_kpc: f64,
    /// Exponential dust disk scale height in kpc.
    pub dust_scale_height_kpc: f64,
    /// Stellar disk scale height in kpc.
    pub stellar_scale_height_kpc: f64,
    /// Dust grain mixture (`themis`, `zubko`, or `draine_li`).
    pub dust_mix: String,
    /// Far-infrared dust emissivity spectral index beta.
    pub dust_beta: f64,
    /// Cosmological redshift for observed-frame flux densities.
    pub redshift: f64,
    /// Optical map wavelength in microns (default 0.55 um, V-band).
    pub optical_band_um: f64,
    /// Sub-mm ALMA map wavelength in microns (default 870 um, Band 7).
    pub alma_band_um: f64,
    /// 2D map resolution per side (clamped 16..=96).
    pub map_size: usize,
    /// Number of Monte Carlo photon packets for exported `.ski` / `radmc3d.inp`.
    pub num_photons: u64,
    /// When true, attempt bounded local execution of an installed `skirt` binary
    /// on the generated `halosight.ski` XML deck instead of returning only the Analytical Preview.
    #[serde(default)]
    pub prefer_upstream: bool,
}

impl Default for SkirtToolkitRequest {
    fn default() -> Self {
        Self {
            preset: "mw_spiral".to_string(),
            inclination_deg: 60.0,
            log10_mstar_msun: 10.6,
            sfr_msun_yr: 2.5,
            dust_to_metal_ratio: 0.30,
            log10_mdust_msun: None,
            scale_radius_kpc: 3.2,
            dust_scale_height_kpc: 0.22,
            stellar_scale_height_kpc: 0.55,
            dust_mix: "themis".to_string(),
            dust_beta: 1.80,
            redshift: 0.01,
            optical_band_um: 0.55,
            alma_band_um: 870.0,
            map_size: 48,
            num_photons: 1_000_000,
            prefer_upstream: false,
        }
    }
}

/// Built-in galaxy preset specification.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkirtPresetSpec {
    pub id: String,
    pub label: String,
    pub inclination_deg: f64,
    pub log10_mstar_msun: f64,
    pub sfr_msun_yr: f64,
    pub dust_to_metal_ratio: f64,
    pub log10_mdust_msun: f64,
    pub scale_radius_kpc: f64,
    pub dust_scale_height_kpc: f64,
    pub stellar_scale_height_kpc: f64,
    pub dust_mix: String,
    pub dust_beta: f64,
    pub redshift: f64,
    pub alma_band_um: f64,
}

/// Single wavelength sample of the UV-to-mm SED.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkirtSedPoint {
    /// Rest-frame wavelength in microns (`0.1` to `1000.0`).
    pub wavelength_um: f64,
    /// Dust extinction curve ratio `k(lambda) = kappa_ext(lambda) / kappa_V`.
    pub k_ext_ratio: f64,
    /// Single-scattering albedo `omega(lambda)`.
    pub albedo: f64,
    /// Intrinsic (dust-free) stellar `lambda L_lambda` in Lsun.
    pub intrinsic_stellar_lsun: f64,
    /// Direct attenuated stellar `lambda L_lambda` in Lsun.
    pub direct_stellar_lsun: f64,
    /// Scattered-light stellar `lambda L_lambda` in Lsun.
    pub scattered_light_lsun: f64,
    /// Total attenuated stellar (`direct + scattered`) `lambda L_lambda` in Lsun.
    pub attenuated_stellar_lsun: f64,
    /// Thermal dust + PAH re-emission `lambda L_lambda` in Lsun.
    pub dust_emission_lsun: f64,
    /// Total emergent SED (`attenuated + dust`) `lambda L_lambda` in Lsun.
    pub total_lsun: f64,
    /// Observed-frame total flux density `F_nu` in mJy.
    pub total_flux_mjy: f64,
}

/// Inclination-dependent attenuation sweep point.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkirtInclinationPoint {
    pub inclination_deg: f64,
    pub tau_v: f64,
    pub a_v_mag: f64,
    pub a_fuv_mag: f64,
    pub f_absorbed: f64,
}

/// Dual-engine local runtime detection for SKIRT 9 and RADMC-3D external CLIs.
///
/// Host filesystem paths are intentionally omitted to avoid disclosing server
/// directory layouts over HTTP.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkirtExternalEngineStatus {
    /// Active engine (`"native_rust"` or `"upstream_<binary>"`).
    pub active_engine: String,
    /// Dual-engine capability mode (`"native_plus_local_cli"`, `"native_plus_export"`, or `"real_upstream"`).
    pub dual_engine_mode: String,
    /// Whether the `skirt` (SKIRT 9) binary was detected via `SKIRT_EXE` or `PATH`.
    pub skirt_cli_detected: bool,
    /// Whether the `radmc3d` (RADMC-3D) binary was detected via `RADMC3D_EXE` or `PATH`.
    pub radmc3d_cli_detected: bool,
    /// Recommended CLI invocation for the exported SKIRT 9 XML file.
    pub recommended_skirt_command: String,
    /// Recommended CLI invocation for the exported RADMC-3D Python driver.
    pub recommended_radmc3d_command: String,
    /// True ONLY when this response incorporated results computed by a local SKIRT binary.
    #[serde(default)]
    pub upstream_executed: bool,
    /// Honest human-readable provenance label (`"Analytical Preview"` or `"Real Upstream (<binary>)"`).
    #[serde(default = "default_skirt_engine_mode")]
    pub engine_mode: String,
    /// Optional path-free provenance detail explaining upstream execution or fallback.
    #[serde(default)]
    pub upstream_note: Option<String>,
}

impl Default for SkirtExternalEngineStatus {
    fn default() -> Self {
        Self {
            active_engine: "native_rust".to_string(),
            dual_engine_mode: "native_plus_export".to_string(),
            skirt_cli_detected: false,
            radmc3d_cli_detected: false,
            recommended_skirt_command: "skirt halosight.ski".to_string(),
            recommended_radmc3d_command: "python3 run_radmc3d.py".to_string(),
            upstream_executed: false,
            engine_mode: default_skirt_engine_mode(),
            upstream_note: None,
        }
    }
}

/// Inspect `SKIRT_EXE`, `RADMC3D_EXE`, and `PATH` for executable local `skirt` (SKIRT 9)
/// and `radmc3d` (RADMC-3D) binaries without spawning subprocesses or disclosing host paths.
///
/// Intentionally uncached at the core level so the HTTP layer's TTL cache (`SKIRT_STATUS_CACHE`)
/// can detect binaries installed after server startup.
pub fn detect_local_rt_engines() -> SkirtExternalEngineStatus {
    let skirt_cli_detected =
        probe_external_binary(Some("SKIRT_EXE"), &["skirt", "skirt.exe"]).is_some();
    let radmc3d_cli_detected =
        probe_external_binary(Some("RADMC3D_EXE"), &["radmc3d", "radmc3d.exe"]).is_some();
    let dual_engine_mode = if skirt_cli_detected || radmc3d_cli_detected {
        "native_plus_local_cli"
    } else {
        "native_plus_export"
    };

    SkirtExternalEngineStatus {
        active_engine: "native_rust".to_string(),
        dual_engine_mode: dual_engine_mode.to_string(),
        skirt_cli_detected,
        radmc3d_cli_detected,
        recommended_skirt_command: "skirt halosight.ski".to_string(),
        recommended_radmc3d_command: "python3 run_radmc3d.py".to_string(),
        upstream_executed: false,
        engine_mode: default_skirt_engine_mode(),
        upstream_note: None,
    }
}

fn finite_clamp(val: f64, fallback: f64, lo: f64, hi: f64) -> f64 {
    if val.is_finite() {
        val.clamp(lo, hi)
    } else {
        fallback.clamp(lo, hi)
    }
}

/// Complete response from `run_skirt_toolkit`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkirtToolkitResponse {
    pub preset: String,
    pub dust_mix: String,
    pub dust_mix_label: String,
    pub inclination_deg: f64,
    pub log10_mstar_msun: f64,
    pub log10_mdust_msun: f64,
    pub sfr_msun_yr: f64,
    pub dust_to_metal_ratio: f64,
    pub scale_radius_kpc: f64,
    pub dust_scale_height_kpc: f64,
    pub stellar_scale_height_kpc: f64,
    pub dust_beta: f64,
    pub redshift: f64,
    pub optical_band_um: f64,
    pub alma_band_um: f64,
    /// Central face-on V-band optical depth.
    pub tau_v_face_on: f64,
    /// Inclination-projected V-band optical depth at the requested inclination.
    pub tau_v_inclined: f64,
    /// Luminosity-weighted V-band attenuation `A_V` in magnitudes at the requested inclination.
    pub a_v_mag: f64,
    /// Reference face-on `A_V` in magnitudes (`i = 0 deg`).
    pub a_v_face_on_mag: f64,
    /// Reference edge-on `A_V` in magnitudes (`i = 90 deg`).
    pub a_v_edge_on_mag: f64,
    /// Effective FUV (0.15 um) attenuation in magnitudes.
    pub a_fuv_mag: f64,
    /// Fraction of bolometric stellar luminosity absorbed and re-emitted by dust.
    pub f_absorbed: f64,
    /// Energy balance check `L_IR / L_abs` (should be ~1.0).
    pub energy_balance_ratio: f64,
    /// Equilibrium cold dust temperature in K.
    pub t_dust_k: f64,
    /// Bolometric intrinsic stellar luminosity in Lsun.
    pub l_bol_stellar_lsun: f64,
    /// Total infrared (8-1000 um) dust luminosity in Lsun.
    pub l_ir_lsun: f64,
    /// Scattered-light fraction of emergent V-band flux.
    pub v_band_scattered_fraction: f64,
    /// Integrated ALMA sub-mm flux density in mJy at `alma_band_um`.
    pub alma_flux_mjy: f64,
    /// UV-to-mm SED (`0.1` to `1000 um`).
    pub sed: Vec<SkirtSedPoint>,
    /// Inclination sweep (`0` to `90 deg` in 10 deg steps).
    pub inclination_curve: Vec<SkirtInclinationPoint>,
    /// 2D map resolution per side.
    pub map_size: usize,
    /// Physical field of view per side in kpc.
    pub fov_kpc: f64,
    /// 2D attenuated optical surface brightness map (`map_size * map_size`, normalized log stretch `[0, 1]` + peak).
    pub optical_map: Vec<f64>,
    pub optical_map_peak_mjy_sr: f64,
    /// 2D ALMA sub-mm dust continuum surface brightness map (`map_size * map_size`, MJy/sr).
    pub alma_map: Vec<f64>,
    pub alma_map_peak_mjy_sr: f64,
    /// 2D line-of-sight V-band optical depth map (`map_size * map_size`).
    pub tau_v_map: Vec<f64>,
    pub tau_v_map_peak: f64,
    /// Canonical SKIRT 9 XML parameter file (`halosight.ski`).
    pub skirt_ski_xml: String,
    /// Canonical RADMC-3D `radmc3d.inp` parameter file.
    pub radmc3d_inp: String,
    /// Reproducible RADMC-3D Python driver script (`run_radmc3d.py`).
    pub run_radmc3d_py: String,
    /// Canonical BibTeX citations.
    pub bibtex: String,
    /// Available built-in presets for UI selectors.
    pub presets: Vec<SkirtPresetSpec>,
    /// Dual-engine local CLI detection status (`skirt`, `radmc3d`).
    #[serde(default)]
    pub engine_status: SkirtExternalEngineStatus,
}

/// Return built-in galaxy presets for the SKIRT / RADMC-3D Studio.
pub fn builtin_skirt_presets() -> Vec<SkirtPresetSpec> {
    vec![
        SkirtPresetSpec {
            id: "mw_spiral".to_string(),
            label: "Milky Way Spiral (i = 60 deg)".to_string(),
            inclination_deg: 60.0,
            log10_mstar_msun: 10.6,
            sfr_msun_yr: 2.5,
            dust_to_metal_ratio: 0.30,
            log10_mdust_msun: 7.85,
            scale_radius_kpc: 3.2,
            dust_scale_height_kpc: 0.22,
            stellar_scale_height_kpc: 0.55,
            dust_mix: "themis".to_string(),
            dust_beta: 1.80,
            redshift: 0.01,
            alma_band_um: 870.0,
        },
        SkirtPresetSpec {
            id: "edge_on_dust_lane".to_string(),
            label: "NGC 891 Edge-On Dust Lane".to_string(),
            inclination_deg: 89.0,
            log10_mstar_msun: 10.7,
            sfr_msun_yr: 3.8,
            dust_to_metal_ratio: 0.34,
            log10_mdust_msun: 8.05,
            scale_radius_kpc: 4.0,
            dust_scale_height_kpc: 0.20,
            stellar_scale_height_kpc: 0.65,
            dust_mix: "themis".to_string(),
            dust_beta: 1.85,
            redshift: 0.005,
            alma_band_um: 870.0,
        },
        SkirtPresetSpec {
            id: "starburst_ulirg".to_string(),
            label: "Arp 220 Starburst ULIRG".to_string(),
            inclination_deg: 55.0,
            log10_mstar_msun: 10.9,
            sfr_msun_yr: 180.0,
            dust_to_metal_ratio: 0.42,
            log10_mdust_msun: 8.85,
            scale_radius_kpc: 1.4,
            dust_scale_height_kpc: 0.30,
            stellar_scale_height_kpc: 0.45,
            dust_mix: "draine_li".to_string(),
            dust_beta: 1.75,
            redshift: 0.018,
            alma_band_um: 870.0,
        },
        SkirtPresetSpec {
            id: "high_z_submm".to_string(),
            label: "z = 2.5 Dusty Sub-mm Galaxy".to_string(),
            inclination_deg: 45.0,
            log10_mstar_msun: 11.0,
            sfr_msun_yr: 320.0,
            dust_to_metal_ratio: 0.38,
            log10_mdust_msun: 9.00,
            scale_radius_kpc: 2.2,
            dust_scale_height_kpc: 0.40,
            stellar_scale_height_kpc: 0.65,
            dust_mix: "zubko".to_string(),
            dust_beta: 1.90,
            redshift: 2.50,
            alma_band_um: 1300.0,
        },
        SkirtPresetSpec {
            id: "compact_quiescent".to_string(),
            label: "Face-On Early Spiral".to_string(),
            inclination_deg: 15.0,
            log10_mstar_msun: 10.3,
            sfr_msun_yr: 0.6,
            dust_to_metal_ratio: 0.22,
            log10_mdust_msun: 7.20,
            scale_radius_kpc: 2.8,
            dust_scale_height_kpc: 0.18,
            stellar_scale_height_kpc: 0.50,
            dust_mix: "themis".to_string(),
            dust_beta: 1.80,
            redshift: 0.015,
            alma_band_um: 870.0,
        },
    ]
}

#[derive(Debug, Clone, Copy)]
struct DustOptics {
    k_ext: f64,
    albedo: f64,
    g_hg: f64,
}

fn canonical_dust_mix(raw: &str) -> (&'static str, &'static str, &'static str) {
    match raw.trim().to_ascii_lowercase().as_str() {
        "zubko" | "zubkodustmix" => ("zubko", "Zubko+04 BARE-GR-S", "ZubkoDustMix"),
        "draine_li" | "draineli" | "draine_li_07" => {
            ("draine_li", "Draine & Li (2007) MW", "DraineLiDustMix")
        }
        _ => ("themis", "THEMIS (Jones+17)", "ThemisDustMix"),
    }
}

/// Wavelength-dependent dust extinction `k(lambda) = kappa_ext / kappa_V`,
/// single-scattering albedo `omega(lambda)`, and Henyey-Greenstein `g(lambda)`.
fn dust_optics(lambda_um: f64, dust_mix: &str, beta: f64) -> DustOptics {
    let lam = lambda_um.max(0.05);
    let (uv_slope, bump_amp, albedo_v): (f64, f64, f64) = match dust_mix {
        "zubko" => (1.18, 0.95, 0.62),
        "draine_li" => (1.25, 1.15, 0.64),
        _ => (1.12, 0.85, 0.60), // THEMIS
    };

    // Normalized at V-band (0.55 um).
    const INV_0032: f64 = 1.0 / 0.032;
    const INV_1_4: f64 = 1.0 / 1.4;
    // (0.55 / 15.0)^1.62
    const K15_CONST: f64 = 0.004_721_931_877_657_104;
    let base_k = if lam <= 0.55 {
        let x = 0.55 / lam;
        let d = (lam - 0.2175) * INV_0032;
        let bump = bump_amp * (-0.5 * d * d).exp();
        x.powf(uv_slope) + bump
    } else if lam <= 15.0 {
        let x = 0.55 / lam;
        let d = (lam - 9.7) * INV_1_4;
        let sil_97 = 0.045 * (-0.5 * d * d).exp();
        x.powf(1.62) + sil_97
    } else {
        K15_CONST * (15.0 / lam).powf(beta)
    };

    let albedo = if lam < 0.3 {
        (albedo_v * 0.90).clamp(0.2, 0.75)
    } else if lam <= 1.2 {
        (albedo_v * (1.0 - 0.25 * (lam - 0.55).max(0.0))).clamp(0.15, 0.75)
    } else if lam <= 5.0 {
        (albedo_v * 0.8 * (1.2 / lam).powf(1.8)).clamp(0.02, 0.55)
    } else {
        let r = 5.0 / lam;
        0.01 * r * r
    };

    let g_hg = if lam <= 1.0 {
        0.58 + 0.08 * (0.55 / lam).ln().clamp(-1.0, 1.0)
    } else {
        (0.55 * (1.0 / lam).powf(1.4)).clamp(0.05, 0.65)
    };

    DustOptics {
        k_ext: base_k.max(1e-7),
        albedo,
        g_hg,
    }
}

/// Planck function `B_nu(T)` in arbitrary normalized units (proportional to `nu^3 / (exp(h nu / k T) - 1)`).
fn planck_nu_rel(lambda_um: f64, temp_k: f64) -> f64 {
    let x = 14387.7688 / (lambda_um.max(0.05) * temp_k.max(2.73));
    if x > 500.0 {
        return 0.0;
    }
    let nu_rel = 1.0 / lambda_um.max(0.05);
    nu_rel.powi(3) / x.exp_m1().max(1e-30)
}

/// Intrinsic stellar `lambda L_lambda` in Lsun at rest-frame wavelength `lambda_um`.
fn intrinsic_stellar_sed_lsun(lambda_um: f64, mstar_msun: f64, sfr_msun_yr: f64) -> f64 {
    // Young OB / star-forming population (~10^10 Lsun per Msun/yr) + old disk/bulge (~0.5 Lsun / Msun).
    let l_young_bol = sfr_msun_yr * 1.1e10;
    let l_old_bol = mstar_msun * 0.45;

    // Shape functions: lambda * B_lambda(T) ~ nu * B_nu(T) normalized roughly so integral d(ln lam) = 1.
    // For a blackbody, integral of x^4 / (e^x - 1) dx from 0 to inf = pi^4 / 15 ≈ 6.4939.
    let bb_lam_l_lam = |t_k: f64| -> f64 {
        let x = 14387.7688 / (lambda_um.max(0.05) * t_k);
        if x > 500.0 {
            return 0.0;
        }
        let norm = PI.powi(4) / 15.0;
        x.powi(4) / (x.exp_m1().max(1e-30) * norm)
    };

    // Lyman continuum drop below 0.0912 um and mild Balmer break around 0.365 um.
    let lyman_factor = if lambda_um < 0.0912 { 0.08 } else { 1.0 };
    let young_shape = (0.65 * bb_lam_l_lam(22_000.0) + 0.35 * bb_lam_l_lam(9_500.0)) * lyman_factor;
    let old_shape = 0.75 * bb_lam_l_lam(4_600.0) + 0.25 * bb_lam_l_lam(3_400.0);

    l_young_bol * young_shape + l_old_bol * old_shape
}

/// Inclination-dependent optical depth through an exponential disk of finite aspect ratio `z_d / R_d`.
#[inline]
fn projected_tau_v(tau_v_face_on: f64, inclination_deg: f64, aspect_ratio: f64) -> f64 {
    let inc = inclination_deg.clamp(0.0, 90.0).to_radians();
    let (sin_i, cos_i) = inc.sin_cos();
    let h_over_r = aspect_ratio.clamp(0.02, 0.8);
    let hs = h_over_r * sin_i;
    tau_v_face_on / (cos_i * cos_i + hs * hs).sqrt()
}

/// Precomputed inclination-invariant parameters for `slab_transmission_and_scatter`.
#[derive(Clone, Copy)]
struct InclinationSlabCache {
    f_embedded: f64,
    one_minus_f_emb: f64,
    fg_tau_coeff: f64,
    mu_scatter: f64,
}

impl InclinationSlabCache {
    #[inline]
    fn new(inclination_deg: f64, zd_over_zstar: f64) -> Self {
        let inc = inclination_deg.clamp(0.0, 90.0).to_radians();
        let sin_i = inc.sin();
        let sin_i2 = sin_i * sin_i;
        let f_embedded = (0.50
            + 0.44 * sin_i2 * (1.0 - 0.35 * (1.0 - zd_over_zstar).clamp(0.0, 0.8)))
            .clamp(0.45, 0.96);
        let mu_scatter = (1.0 - 0.5 * sin_i2).clamp(0.1, 1.0);
        Self {
            f_embedded,
            one_minus_f_emb: 1.0 - f_embedded,
            fg_tau_coeff: -0.18 * (0.3 + 0.7 * sin_i2),
            mu_scatter,
        }
    }

    #[inline]
    fn eval(&self, tau_lambda: f64, albedo: f64, g_hg: f64) -> (f64, f64) {
        let tau = tau_lambda.max(0.0);
        if tau < 1e-6 {
            return (1.0, 0.0);
        }

        // Uniform mixed-slab transmission: (1 - exp(-tau)) / tau for embedded stars,
        // plus unattenuated foreground fraction `(1 - f_embedded)` scaled by a mild screen.
        let one_minus_exp_neg_tau = 1.0 - (-tau).exp();
        let tau_abs = tau * (1.0 - albedo).max(0.05);
        let mixed_direct = one_minus_exp_neg_tau / tau;
        let foreground_direct = self.one_minus_f_emb * (self.fg_tau_coeff * tau).exp();
        let direct_trans = (self.f_embedded * mixed_direct + foreground_direct).clamp(1e-6, 1.0);

        // Forward-peaked Henyey-Greenstein scattered light contribution.
        let g2 = g_hg * g_hg;
        let hg_den = 1.0 + g2 - 2.0 * g_hg * self.mu_scatter;
        let hg_boost = (1.0 - g2) / (hg_den * hg_den.sqrt());
        let scatter_raw = albedo
            * self.f_embedded
            * one_minus_exp_neg_tau
            * (-0.55 * tau_abs).exp()
            * (0.14 * hg_boost.clamp(0.4, 2.4));

        // Energy conservation cap: total emergent stellar cannot exceed dust-free intrinsic flux.
        let max_scatter = (1.0 - direct_trans).max(0.0) * 0.85;
        let scatter_trans = scatter_raw.clamp(0.0, max_scatter);

        (direct_trans, scatter_trans)
    }
}

/// Mixed stellar-dust sandwich attenuation transmission factor plus scattered light fraction.
///
/// Accounts for stars embedded within a thinner dust layer (`z_d < z_*`) at inclination `i`:
/// - At small inclination (face-on), stars in front of the thin dust layer suffer little attenuation,
///   while stars behind it see `exp(-tau)`.
/// - At high inclination (edge-on), rays pass through a much longer dust path (`tau_eff(i)`),
///   yielding a prominent dark dust lane and strictly higher `A_V(edge-on) > A_V(face-on)`.
#[allow(dead_code)]
fn slab_transmission_and_scatter(
    tau_lambda: f64,
    albedo: f64,
    g_hg: f64,
    inclination_deg: f64,
    zd_over_zstar: f64,
) -> (f64, f64) {
    InclinationSlabCache::new(inclination_deg, zd_over_zstar).eval(tau_lambda, albedo, g_hg)
}

/// Precomputed inclination-invariant wavelength grid for `eval_inclination_metrics`.
struct InclinationSweepCache {
    opt_v: DustOptics,
    opt_fuv: DustOptics,
    l_int: f64,
    samples: [(f64, DustOptics); 24],
}

impl InclinationSweepCache {
    fn new(dust_mix: &str, beta: f64, mstar_msun: f64, sfr_msun_yr: f64) -> Self {
        let opt_v = dust_optics(0.55, dust_mix, beta);
        let opt_fuv = dust_optics(0.15, dust_mix, beta);
        const N_PTS: usize = 24;
        let ln_min = 0.1_f64.ln();
        let ln_max = 10.0_f64.ln();
        let d_ln = (ln_max - ln_min) / (N_PTS - 1) as f64;
        let mut l_int = 0.0;
        let mut samples = [(0.0, opt_v); N_PTS];
        for (idx, slot) in samples.iter_mut().enumerate() {
            let lam = (ln_min + idx as f64 * d_ln).exp();
            let w = if idx == 0 || idx == N_PTS - 1 { 0.5 } else { 1.0 } * d_ln;
            let l_star_w = intrinsic_stellar_sed_lsun(lam, mstar_msun, sfr_msun_yr) * w;
            let opt = dust_optics(lam, dust_mix, beta);
            l_int += l_star_w;
            *slot = (l_star_w, opt);
        }
        Self {
            opt_v,
            opt_fuv,
            l_int,
            samples,
        }
    }

    fn eval(
        &self,
        tau_v_face_on: f64,
        inclination_deg: f64,
        aspect_ratio: f64,
        zd_over_zstar: f64,
    ) -> SkirtInclinationPoint {
        let tau_v = projected_tau_v(tau_v_face_on, inclination_deg, aspect_ratio);
        let slab = InclinationSlabCache::new(inclination_deg, zd_over_zstar);
        let (dir_v, sca_v) = slab.eval(tau_v * self.opt_v.k_ext, self.opt_v.albedo, self.opt_v.g_hg);
        let a_v_mag = -2.5 * (dir_v + sca_v).max(1e-9).log10();

        let (dir_fuv, sca_fuv) =
            slab.eval(tau_v * self.opt_fuv.k_ext, self.opt_fuv.albedo, self.opt_fuv.g_hg);
        let a_fuv_mag = -2.5 * (dir_fuv + sca_fuv).max(1e-9).log10();

        let mut l_abs = 0.0;
        for &(l_star_w, opt) in &self.samples {
            let (d_tr, s_tr) = slab.eval(tau_v * opt.k_ext, opt.albedo, opt.g_hg);
            l_abs += l_star_w * (1.0 - (d_tr + s_tr)).max(0.0);
        }

        SkirtInclinationPoint {
            inclination_deg,
            tau_v,
            a_v_mag,
            a_fuv_mag,
            f_absorbed: if self.l_int > 0.0 {
                (l_abs / self.l_int).clamp(0.0, 0.999)
            } else {
                0.0
            },
        }
    }
}

/// Evaluate luminosity-weighted `A_V`, `A_FUV`, and bolometric `f_abs` at a given inclination.
#[allow(clippy::too_many_arguments, dead_code)]
fn eval_inclination_metrics(
    tau_v_face_on: f64,
    inclination_deg: f64,
    aspect_ratio: f64,
    zd_over_zstar: f64,
    dust_mix: &str,
    beta: f64,
    mstar_msun: f64,
    sfr_msun_yr: f64,
) -> SkirtInclinationPoint {
    InclinationSweepCache::new(dust_mix, beta, mstar_msun, sfr_msun_yr).eval(
        tau_v_face_on,
        inclination_deg,
        aspect_ratio,
        zd_over_zstar,
    )
}

/// Luminosity distance in Mpc under canonical Planck 2018 flat LCDM (`H0 = 67.36`, `Om = 0.3153`).
fn luminosity_distance_mpc(z: f64) -> f64 {
    crate::cosmology::planck18_luminosity_distance_mpc(z)
}

/// Synthesize 2D mock optical, ALMA sub-mm, and V-band optical depth maps by
/// line-of-sight integration through the 3D inclined disk + bulge.
#[allow(clippy::too_many_arguments)]
fn synthesize_2d_maps(
    map_size: usize,
    fov_kpc: f64,
    inclination_deg: f64,
    r_d_kpc: f64,
    z_d_kpc: f64,
    z_star_kpc: f64,
    tau_v_face_on: f64,
    k_opt: f64,
    albedo_opt: f64,
    k_alma: f64,
    opt_flux_mjy: f64,
    alma_flux_mjy: f64,
    d_a_mpc: f64,
    alma_rest_um: f64,
    t_dust_k: f64,
) -> (Vec<f64>, f64, Vec<f64>, f64, Vec<f64>, f64) {
    let n = map_size;
    let inc = inclination_deg.clamp(0.0, 90.0).to_radians();
    let (sin_i, cos_i) = inc.sin_cos();
    let r_d_dust = 1.25 * r_d_kpc;
    let r_bulge = 0.22 * r_d_kpc;

    const N_LOS: usize = 28;
    let los_half = 3.2 * r_d_kpc;
    let ds = (2.0 * los_half) / N_LOS as f64;

    // Dust normalization so central face-on integral equals tau_v_face_on:
    // integral_{-inf}^{inf} exp(-|z|/z_d) dz = 2 z_d.
    let z_d_eff = z_d_kpc.max(0.05);
    let kappa_rho_d0 = tau_v_face_on / (2.0 * z_d_eff);
    let kappa_rho_d0_ds = kappa_rho_d0 * ds;
    let k_opt_eff = k_opt * (1.0 - 0.55 * albedo_opt);

    let inv_r_d = 1.0 / r_d_kpc;
    let inv_r_d_dust = 1.0 / r_d_dust;
    let inv_z_d = 1.0 / z_d_eff;
    let inv_2z_star = 1.0 / (2.0 * z_star_kpc.max(0.08));
    let inv_r_bulge = 1.0 / r_bulge;
    let inv_1p2_r_d = 1.0 / (1.2 * r_d_kpc);
    let r_d_06 = 0.6 * r_d_kpc;
    let r_d_05 = 0.5 * r_d_kpc;
    let alma_um_clamped = alma_rest_um.max(0.05);
    let hnu_k_alma = 14387.7688 / alma_um_clamped;
    let nu_rel_alma = 1.0 / alma_um_clamped;
    let inv_b_ref = 1.0 / planck_nu_rel(alma_rest_um, t_dust_k).max(1e-30);
    let planck_scale = nu_rel_alma * nu_rel_alma * nu_rel_alma * inv_b_ref;
    let (sin_035, cos_035) = 0.35_f64.sin_cos();
    let inv_n = 1.0 / n as f64;

    let mut los_sc = [(0.0_f64, 0.0_f64); N_LOS];
    for (step, slot) in los_sc.iter_mut().enumerate() {
        let s = los_half - (step as f64 + 0.5) * ds;
        *slot = (s * sin_i, s * cos_i);
    }

    #[derive(Clone, Copy, Default)]
    struct RowLosStep {
        yg: f64,
        yg2: f64,
        zg2: f64,
        sech2: f64,
        dust_z_factor: f64,
    }

    let mut raw_opt = vec![0.0_f64; n * n];
    let mut raw_alma = vec![0.0_f64; n * n];
    let mut tau_v_map = vec![0.0_f64; n * n];

    let row_stats: Vec<(f64, f64, f64)> = raw_opt
        .par_chunks_mut(n)
        .zip(raw_alma.par_chunks_mut(n))
        .zip(tau_v_map.par_chunks_mut(n))
        .enumerate()
        .map(|(py, ((opt_row, alma_row), tau_row))| {
            let y_sky = ((py as f64 + 0.5) * inv_n - 0.5) * fov_kpc;
            let y_cos_i = y_sky * cos_i;
            let y_sin_i = y_sky * sin_i;

            // Hoist row-invariant vertical geometry, sech^2, and dust exp(-|z|/z_d) out of the px loop.
            let mut row_los = [RowLosStep::default(); N_LOS];
            for (step, &(s_sin_i, s_cos_i)) in los_sc.iter().enumerate() {
                let yg = y_cos_i - s_sin_i;
                let zg = y_sin_i + s_cos_i;
                let sech_arg = (zg * inv_2z_star).clamp(-20.0, 20.0);
                let sech_c = sech_arg.cosh();
                row_los[step] = RowLosStep {
                    yg,
                    yg2: yg * yg,
                    zg2: zg * zg,
                    sech2: 1.0 / (sech_c * sech_c),
                    dust_z_factor: kappa_rho_d0_ds * (-zg.abs() * inv_z_d).exp(),
                };
            }

            let mut row_sum_opt = 0.0_f64;
            let mut row_sum_alma = 0.0_f64;
            let mut row_max_tau = 0.0_f64;

            for px in 0..n {
                let x_sky = ((px as f64 + 0.5) * inv_n - 0.5) * fov_kpc;
                let xg = x_sky;
                let xg2 = xg * xg;
                let two_xg = 2.0 * xg;

                // March from observer (s = +los_half) back into galaxy (s = -los_half)
                // so foreground dust attenuates background stars accurately!
                let mut tau_v_cum = 0.0_f64;
                let mut tau_opt_cum = 0.0_f64;
                let mut i_opt_acc = 0.0_f64;
                let mut i_alma_acc = 0.0_f64;

                for step in &row_los {
                    let r_cyl2 = xg2 + step.yg2;
                    let r_cyl = r_cyl2.sqrt();
                    let r_sph = (r_cyl2 + step.zg2).sqrt();

                    // Subtle 2-arm logarithmic spiral density wave modulation without atan2():
                    // cos(2*phi) = (xg^2 - yg^2) / r_cyl^2, sin(2*phi) = 2*xg*yg / r_cyl^2.
                    let (cos_2phi, sin_2phi) = if r_cyl2 > 0.0 {
                        let inv_r2 = 1.0 / r_cyl2;
                        ((xg2 - step.yg2) * inv_r2, (two_xg * step.yg) * inv_r2)
                    } else {
                        (1.0, 0.0)
                    };
                    let u_r = r_cyl * inv_r_d;
                    let beta = 3.6 * (u_r + 0.25).ln();
                    let (sin_b, cos_b) = beta.sin_cos();
                    let cos_phase = cos_2phi * cos_b + sin_2phi * sin_b;
                    let sin_phase = sin_2phi * cos_b - cos_2phi * sin_b;
                    let cos_phase_dust = cos_phase * cos_035 - sin_phase * sin_035;

                    let spiral_stars = 1.0 + 0.22 * cos_phase * (r_cyl / (r_cyl + r_d_06));
                    let spiral_dust = 1.0 + 0.35 * cos_phase_dust * (r_cyl / (r_cyl + r_d_05));

                    // Stellar volume emissivity (exponential disk + Hernquist bulge).
                    let j_disk = (-u_r).exp() * step.sech2 * spiral_stars;
                    let bulge_den = 1.0 + r_sph * inv_r_bulge;
                    let j_bulge = 1.6 / (bulge_den * bulge_den * bulge_den);
                    let j_star = j_disk + j_bulge;

                    // Dust opacity density (thinner, slightly wider exponential disk).
                    let d_tau_v =
                        step.dust_z_factor * (-r_cyl * inv_r_d_dust).exp() * spiral_dust;
                    let d_tau_opt = d_tau_v * k_opt_eff;

                    // Mid-step attenuation of this voxel's stellar emission (ds hoisted after LOS loop).
                    let att = (-(tau_opt_cum + 0.5 * d_tau_opt)).exp();
                    i_opt_acc += j_star * att;

                    // Sub-mm thermal dust continuum emissivity (~ rho_dust * kappa_alma * B_nu(T_local)).
                    // Mild radial dust temperature gradient (warmer in center), evaluated at the
                    // rest-frame ALMA wavelength so warm-core vs outer-disk contrast tracks band selection.
                    let t_local = t_dust_k * (1.0 + 0.22 * (-r_cyl * inv_1p2_r_d).exp());
                    let x_loc = hnu_k_alma / t_local.max(2.73);
                    let b_rel = if x_loc > 500.0 {
                        0.0
                    } else {
                        planck_scale / x_loc.exp_m1().max(1e-30)
                    };
                    let d_tau_alma = d_tau_v * k_alma;
                    i_alma_acc += d_tau_alma * b_rel * (-0.5 * d_tau_alma).exp();

                    tau_v_cum += d_tau_v;
                    tau_opt_cum += d_tau_opt;
                }

                i_opt_acc *= ds;
                opt_row[px] = i_opt_acc;
                alma_row[px] = i_alma_acc;
                tau_row[px] = tau_v_cum;

                row_sum_opt += i_opt_acc;
                row_sum_alma += i_alma_acc;
                if tau_v_cum > row_max_tau {
                    row_max_tau = tau_v_cum;
                }
            }

            (row_sum_opt, row_sum_alma, row_max_tau)
        })
        .collect();

    let mut sum_opt = 0.0;
    let mut sum_alma = 0.0;
    let mut max_tau = 0.0_f64;
    for (r_opt, r_alma, r_tau) in row_stats {
        sum_opt += r_opt;
        sum_alma += r_alma;
        if r_tau > max_tau {
            max_tau = r_tau;
        }
    }

    // Scale optical & ALMA maps to physical surface brightness units (MJy/sr):
    // I_nu [MJy/sr] = (F_nu [mJy] * 1e-9 [MJy/mJy]) / Omega_pix [sr],
    // where Omega_pix = (dx_kpc / D_A_kpc)^2 incorporates both solid-angle conversion
    // and cosmological (1+z)^-3 specific-intensity / (1+z)^-4 Tolman dimming.
    let pixel_kpc = fov_kpc / n as f64;
    let d_a_kpc = (d_a_mpc * 1000.0).max(1e-3);
    let pix_rad = pixel_kpc / d_a_kpc;
    let omega_pix_sr = (pix_rad * pix_rad).max(1e-30);
    let opt_scale = if sum_opt > 0.0 {
        (opt_flux_mjy.max(0.0) * 1e-9) / (sum_opt * omega_pix_sr)
    } else {
        0.0
    };
    let alma_scale = if sum_alma > 0.0 {
        (alma_flux_mjy.max(0.0) * 1e-9) / (sum_alma * omega_pix_sr)
    } else {
        0.0
    };

    let mut opt_peak = 0.0_f64;
    let mut alma_peak = 0.0_f64;
    for v in &mut raw_opt {
        *v *= opt_scale;
        if *v > opt_peak {
            opt_peak = *v;
        }
    }
    for v in &mut raw_alma {
        *v *= alma_scale;
        if *v > alma_peak {
            alma_peak = *v;
        }
    }

    (raw_opt, opt_peak, raw_alma, alma_peak, tau_v_map, max_tau)
}

/// Generate a valid SKIRT 9 XML parameter file (`halosight.ski`).
#[allow(clippy::too_many_arguments)]
fn build_skirt_ski_xml(
    dust_mix_xml: &str,
    inclination_deg: f64,
    r_d_kpc: f64,
    z_d_kpc: f64,
    z_star_kpc: f64,
    mdust_msun: f64,
    l_bol_lsun: f64,
    fov_kpc: f64,
    map_size: usize,
    num_photons: u64,
    redshift: f64,
) -> String {
    let r_d_pc = r_d_kpc * 1000.0;
    let r_d_dust_pc = 1.25 * r_d_pc;
    let z_d_pc = z_d_kpc * 1000.0;
    let z_star_pc = z_star_kpc * 1000.0;
    let fov_pc = fov_kpc * 1000.0;
    let half_box_pc = 0.55 * fov_pc;
    let distance_mpc = luminosity_distance_mpc(redshift);

    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!-- Generated by HaloSight SKIRT / RADMC-3D 3D Dust Radiative Transfer Studio -->
<!-- Reference: Camps &amp; Baes (2020), A&amp;C, 31, 100381 (SKIRT 9) -->
<skirt-simulation-hierarchy type="MonteCarloSimulation" format="9" producer="HaloSight" time="2026-01-01T00:00:00">
    <MonteCarloSimulation userLevel="Regular" simulationMode="DustEmission" iteratePrimaryEmission="false" iterateSecondaryEmission="true" numPackets="{num_photons}">
        <random type="Random">
            <Random seed="42"/>
        </random>
        <units type="Units">
            <ExtragalacticUnits wavelengthOutputStyle="Wavelength" fluxOutputStyle="Frequency"/>
        </units>
        <cosmology type="Cosmology">
            <FlatUniverseCosmology redshift="{redshift:.4}" reducedHubbleConstant="0.674" matterDensityFraction="0.315"/>
        </cosmology>
        <sourceSystem type="SourceSystem">
            <SourceSystem minWavelength="0.09 micron" maxWavelength="1000 micron" wavelengths="0.55 micron" sourceBias="0.5">
                <sources type="Source">
                    <GeometricSource velocityMagnitude="0 km/s" sourceWeight="1" wavelengthBias="0.5">
                        <geometry type="Geometry">
                            <ExpDiskGeometry scaleLength="{r_d_pc:.1} pc" scaleHeight="{z_star_pc:.1} pc" minRadius="0 pc" maxRadius="{half_box_pc:.1} pc" maxHeight="{half_box_pc:.1} pc"/>
                        </geometry>
                        <sed type="SED">
                            <BlackBodySED temperature="5800 K"/>
                        </sed>
                        <normalization type="LuminosityNormalization">
                            <IntegratedLuminosityNormalization wavelengthRange="Source" minWavelength="0.09 micron" maxWavelength="100 micron" integratedLuminosity="{l_bol_lsun:.4e} Lsun"/>
                        </normalization>
                    </GeometricSource>
                </sources>
            </SourceSystem>
        </sourceSystem>
        <mediumSystem type="MediumSystem">
            <MediumSystem>
                <photonPacketOptions type="PhotonPacketOptions">
                    <PhotonPacketOptions explicitAbsorption="false" forceScattering="true" minWeightReduction="1e4" minScattEvents="0" pathLengthBias="0.5"/>
                </photonPacketOptions>
                <radiationFieldOptions type="RadiationFieldOptions">
                    <RadiationFieldOptions storeRadiationField="true">
                        <radiationFieldWLG type="DisjointWavelengthGrid">
                            <LogWavelengthGrid minWavelength="0.09 micron" maxWavelength="10 micron" numWavelengths="40"/>
                        </radiationFieldWLG>
                    </RadiationFieldOptions>
                </radiationFieldOptions>
                <secondaryEmissionOptions type="SecondaryEmissionOptions">
                    <SecondaryEmissionOptions storeEmissionRadiationField="false" secondaryPacketsMultiplier="1" spatialBias="0.5" sourceBias="0.5"/>
                </secondaryEmissionOptions>
                <dustEmissionOptions type="DustEmissionOptions">
                    <DustEmissionOptions dustEmissionType="Equilibrium" includeHeatingByCMB="true" maxFractionOfPrimary="0.01" maxFractionOfPrevious="0.03" sourceWeight="1" wavelengthBias="0.5">
                        <dustEmissionWLG type="DisjointWavelengthGrid">
                            <LogWavelengthGrid minWavelength="1 micron" maxWavelength="1000 micron" numWavelengths="80"/>
                        </dustEmissionWLG>
                    </DustEmissionOptions>
                </dustEmissionOptions>
                <media type="Medium">
                    <GeometricMedium velocityMagnitude="0 km/s" magneticFieldStrength="0 uG">
                        <geometry type="Geometry">
                            <ExpDiskGeometry scaleLength="{r_d_dust_pc:.1} pc" scaleHeight="{z_d_pc:.1} pc" minRadius="0 pc" maxRadius="{half_box_pc:.1} pc" maxHeight="{half_box_pc:.1} pc"/>
                        </geometry>
                        <materialMix type="MaterialMix">
                            <{dust_mix_xml}/>
                        </materialMix>
                        <normalization type="MaterialNormalization">
                            <MassMaterialNormalization mass="{mdust_msun:.4e} Msun"/>
                        </normalization>
                    </GeometricMedium>
                </media>
                <grid type="SpatialGrid">
                    <PolicyTreeSpatialGrid minX="-{half_box_pc:.1} pc" maxX="{half_box_pc:.1} pc" minY="-{half_box_pc:.1} pc" maxY="{half_box_pc:.1} pc" minZ="-{half_box_pc:.1} pc" maxZ="{half_box_pc:.1} pc" treeType="OctTree">
                        <policy type="TreePolicy">
                            <DensityTreePolicy minLevel="3" maxLevel="8" maxDustFraction="1e-6" maxDustOpticalDepth="0" wavelength="0.55 micron" maxDustDensityDispersion="0" maxElectronFraction="1e-6" maxGasFraction="1e-6"/>
                        </policy>
                    </PolicyTreeSpatialGrid>
                </grid>
            </MediumSystem>
        </mediumSystem>
        <instrumentSystem type="InstrumentSystem">
            <InstrumentSystem>
                <defaultWavelengthGrid type="WavelengthGrid">
                    <LogWavelengthGrid minWavelength="0.1 micron" maxWavelength="1000 micron" numWavelengths="80"/>
                </defaultWavelengthGrid>
                <instruments type="Instrument">
                    <FullInstrument instrumentName="halosight_inclined" distance="{distance_mpc:.3} Mpc" inclination="{inclination_deg:.2} deg" azimuth="0 deg" roll="0 deg" fieldOfViewX="{fov_pc:.1} pc" numPixelsX="{map_size}" centerX="0 pc" fieldOfViewY="{fov_pc:.1} pc" numPixelsY="{map_size}" centerY="0 pc" recordComponents="true" numScatteringLevels="0" recordPolarization="false" recordStatistics="false"/>
                </instruments>
            </InstrumentSystem>
        </instrumentSystem>
        <probeSystem type="ProbeSystem">
            <ProbeSystem/>
        </probeSystem>
    </MonteCarloSimulation>
</skirt-simulation-hierarchy>
"#
    )
}

/// Generate a canonical RADMC-3D `radmc3d.inp` parameter file.
fn build_radmc3d_inp(num_photons: u64) -> String {
    let nphot_scat = (num_photons / 2).max(100_000);
    format!(
        r#"# Generated by HaloSight SKIRT / RADMC-3D 3D Dust Radiative Transfer Studio
# Reference: Dullemond et al. (2012), ascl:1202.015
nphot = {num_photons}
nphot_scat = {nphot_scat}
nphot_spec = {nphot_scat}
scattering_mode_max = 2
istar_sphere = 0
modified_random_walk = 1
tgas_eq_tdust = 1
iranfreqmode = 1
rto_style = 3
setthreads = 8
"#
    )
}

/// Generate a reproducible RADMC-3D Python driver script (`run_radmc3d.py`)
/// that writes all required RADMC-3D input files (`radmc3d.inp`,
/// `wavelength_micron.inp`, `amr_grid.inp`, `dust_density.inp`, `stars.inp`,
/// `dustopac.inp`, and `dustkappa_halosight.inp`) before invoking `radmc3d`.
#[allow(clippy::too_many_arguments)]
fn build_run_radmc3d_py(
    inclination_deg: f64,
    r_d_kpc: f64,
    z_d_kpc: f64,
    mdust_msun: f64,
    l_bol_lsun: f64,
    dust_beta: f64,
    optical_band_um: f64,
    alma_band_um: f64,
    map_size: usize,
    fov_kpc: f64,
    num_photons: u64,
) -> String {
    format!(
        r#"#!/usr/bin/env python3
"""Reproducible RADMC-3D 3D Dust Radiative Transfer Setup & Runner.
Generated by HaloSight (Dullemond et al. 2012, ascl:1202.015).

Writes all required RADMC-3D input files in the current directory:
  - radmc3d.inp
  - wavelength_micron.inp
  - amr_grid.inp
  - dust_density.inp
  - stars.inp
  - dustopac.inp
  - dustkappa_halosight.inp
"""
import os
import shutil
import subprocess
import sys
import numpy as np

# Physical parameters (cgs)
KPC_CM = 3.08567758e21
MSUN_G = 1.98847e33
LSUN_ERG_S = 3.828e33
SIGMA_SB_CGS = 5.670374419e-5

R_D_KPC = {r_d_kpc:.3}
Z_D_KPC = {z_d_kpc:.3}
M_DUST_MSUN = {mdust_msun:.4e}
L_BOL_LSUN = {l_bol_lsun:.4e}
T_STAR_K = 5800.0
DUST_BETA = {dust_beta:.2}
INCL_DEG = {inclination_deg:.2}
FOV_KPC = {fov_kpc:.2}
NPIX = {map_size}
OPTICAL_UM = {optical_band_um:.3}
ALMA_UM = {alma_band_um:.1}
NPHOT = {num_photons}


def write_radmc3d_inp(filename: str = "radmc3d.inp") -> None:
    if os.path.exists(filename):
        return
    with open(filename, "w", encoding="utf-8") as fh:
        fh.write(f"nphot = {{NPHOT}}\n")
        fh.write(f"nphot_scat = {{max(NPHOT // 4, 10000)}}\n")
        fh.write("scattering_mode_max = 2\n")
        fh.write("modified_random_walk = 1\n")
        fh.write("tgas_eq_tdust = 1\n")
        fh.write("iranfreqmode = 1\n")
        fh.write("rto_style = 3\n")
        fh.write("setthreads = 8\n")


def write_wavelength_grid(filename: str = "wavelength_micron.inp") -> np.ndarray:
    lam_max = max(1000.0, ALMA_UM * 1.25)
    lam = np.geomspace(0.1, lam_max, 96)
    with open(filename, "w", encoding="utf-8") as fh:
        fh.write(f"{{len(lam)}}\n")
        for val in lam:
            fh.write(f"{{val:.6e}}\n")
    return lam


def write_cartesian_grid(nx: int = 32, ny: int = 32, nz: int = 16) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    half_xy = 0.5 * FOV_KPC * KPC_CM
    half_z = 4.0 * Z_D_KPC * KPC_CM
    xi = np.linspace(-half_xy, half_xy, nx + 1)
    yi = np.linspace(-half_xy, half_xy, ny + 1)
    zi = np.linspace(-half_z, half_z, nz + 1)
    with open("amr_grid.inp", "w", encoding="utf-8") as fh:
        fh.write("1\n0\n0\n0\n1 1 1\n")
        fh.write(f"{{nx}} {{ny}} {{nz}}\n")
        for arr in (xi, yi, zi):
            for v in arr:
                fh.write(f"{{v:.8e}}\n")
    xc = 0.5 * (xi[:-1] + xi[1:])
    yc = 0.5 * (yi[:-1] + yi[1:])
    zc = 0.5 * (zi[:-1] + zi[1:])
    return xc, yc, zc


def write_dust_density(xc: np.ndarray, yc: np.ndarray, zc: np.ndarray) -> None:
    xx, yy, zz = np.meshgrid(xc, yc, zc, indexing="ij")
    r_cyl = np.hypot(xx, yy)
    r_dust = 1.25 * R_D_KPC * KPC_CM
    z_dust = Z_D_KPC * KPC_CM
    rho = np.exp(-r_cyl / r_dust) * np.exp(-np.abs(zz) / z_dust)
    dvol = (xc[1] - xc[0]) * (yc[1] - yc[0]) * (zc[1] - zc[0])
    rho *= (M_DUST_MSUN * MSUN_G) / max(float(np.sum(rho) * dvol), 1e-99)
    with open("dust_density.inp", "w", encoding="utf-8") as fh:
        fh.write(f"1\n{{rho.size}}\n1\n")
        for val in rho.ravel(order="F"):
            fh.write(f"{{val:.6e}}\n")


def write_stars_inp(lam: np.ndarray, filename: str = "stars.inp") -> None:
    # Effective radiating sphere radius matching L_bol at T_STAR_K.
    r_eff_cm = np.sqrt(max(L_BOL_LSUN, 1e6) * LSUN_ERG_S / (4.0 * np.pi * SIGMA_SB_CGS * T_STAR_K**4))
    with open(filename, "w", encoding="utf-8") as fh:
        fh.write("2\n")
        fh.write(f"1 {{len(lam)}}\n\n")
        fh.write(f"{{r_eff_cm:.6e}} {{MSUN_G:.6e}} 0.0 0.0 0.0\n\n")
        for val in lam:
            fh.write(f"{{val:.6e}}\n")
        fh.write("\n")
        fh.write(f"{{-T_STAR_K:.2f}}\n")


def write_dust_opacity(lam: np.ndarray) -> None:
    # Master opacity index (RADMC-3D format 2) referencing dustkappa_halosight.inp.
    with open("dustopac.inp", "w", encoding="utf-8") as fh:
        fh.write("2\n1\n")
        fh.write("============================================================================\n")
        fh.write("1\n0\nhalosight\n")
        fh.write("----------------------------------------------------------------------------\n")

    # Analytic ISM-like opacity table (RADMC-3D format 3: lam_um, kappa_abs, kappa_sca, g_hg).
    kappa_v_cgs = 3.2e4
    with open("dustkappa_halosight.inp", "w", encoding="utf-8") as fh:
        fh.write("3\n")
        fh.write(f"{{len(lam)}}\n")
        for val in lam:
            if val <= 2.5:
                k_ext = kappa_v_cgs * (0.55 / val) ** 1.15
            else:
                k_ext = kappa_v_cgs * (0.55 / 2.5) ** 1.15 * (2.5 / val) ** DUST_BETA
            albedo = float(np.clip(0.62 * np.exp(-0.35 * max(val - 0.55, 0.0)), 0.01, 0.72))
            kappa_sca = max(k_ext * albedo, 1e-6)
            kappa_abs = max(k_ext * (1.0 - albedo), 1e-6)
            g_hg = float(np.clip(0.55 / (1.0 + 0.4 * val), 0.0, 0.8))
            fh.write(f"{{val:.6e}} {{kappa_abs:.6e}} {{kappa_sca:.6e}} {{g_hg:.4f}}\n")


def main() -> None:
    write_radmc3d_inp()
    lam = write_wavelength_grid()
    xc, yc, zc = write_cartesian_grid()
    write_dust_density(xc, yc, zc)
    write_stars_inp(lam)
    write_dust_opacity(lam)
    print(
        "Wrote radmc3d.inp, wavelength_micron.inp, amr_grid.inp, "
        "dust_density.inp, stars.inp, dustopac.inp, and dustkappa_halosight.inp."
    )

    if shutil.which("radmc3d") is None:
        print(
            "radmc3d binary not found on PATH; input deck is ready. "
            "Install RADMC-3D and re-run `python3 run_radmc3d.py`.",
            file=sys.stderr,
        )
        return

    # Run Monte Carlo thermal equilibrium, SED, optical image, and ALMA sub-mm image:
    subprocess.run(["radmc3d", "mctherm"], check=True)
    subprocess.run(["radmc3d", "sed", "incl", f"{{INCL_DEG:.2f}}"], check=True)
    subprocess.run(
        ["radmc3d", "image", "lambda", f"{{OPTICAL_UM:.3f}}", "incl", f"{{INCL_DEG:.2f}}", "npix", str(NPIX)],
        check=True,
    )
    if os.path.isfile("image.out"):
        shutil.move("image.out", "image_optical.out")
    subprocess.run(
        ["radmc3d", "image", "lambda", f"{{ALMA_UM:.1f}}", "incl", f"{{INCL_DEG:.2f}}", "npix", str(NPIX)],
        check=True,
    )
    if os.path.isfile("image.out"):
        shutil.move("image.out", "image_alma.out")


if __name__ == "__main__":
    main()
"#
    )
}

/// Precomputed wavelength-invariant constants for `eval_dust_shape`.
struct DustShapeCache {
    hnu_over_t_cold: f64,
    hnu_over_t_warm: f64,
    warm_weight: f64,
    neg_beta: f64,
    pah_scale: f64,
}

impl DustShapeCache {
    fn new(t_dust_k: f64, t_warm_k: f64, beta: f64) -> Self {
        let warm_norm = (t_dust_k / t_warm_k.max(1.0)).powf(4.0 + beta);
        let peak_lam = 2898.0 / t_dust_k;
        let cold_peak = (1.0 / peak_lam) * peak_lam.powf(-beta) * planck_nu_rel(peak_lam, t_dust_k);
        Self {
            hnu_over_t_cold: 14387.7688 / t_dust_k.max(2.73),
            hnu_over_t_warm: 14387.7688 / t_warm_k.max(2.73),
            warm_weight: 0.025 * warm_norm,
            neg_beta: -beta,
            pah_scale: 0.075 * cold_peak,
        }
    }

    #[inline]
    fn eval(&self, lam_rest_um: f64) -> f64 {
        let lam = lam_rest_um.max(0.05);
        // Modified blackbody lambda L_lambda ~ nu * kappa_nu * B_nu(T) ~ lam^-(1+beta) * nu^3 / (e^x - 1).
        let nu_rel = 1.0 / lam;
        let nu_rel2 = nu_rel * nu_rel;
        let prefactor = (nu_rel2 * nu_rel2) * lam.powf(self.neg_beta);
        let x_cold = self.hnu_over_t_cold * nu_rel;
        let cold_inv = if x_cold > 500.0 {
            0.0
        } else {
            1.0 / x_cold.exp_m1().max(1e-30)
        };
        let x_warm = self.hnu_over_t_warm * nu_rel;
        let warm_inv = if x_warm > 500.0 {
            0.0
        } else {
            self.warm_weight / x_warm.exp_m1().max(1e-30)
        };
        // PAH features at 3.3, 6.2, 7.7, 8.6, 11.3, 12.7 um (precomputed 1/sigma).
        const PAH_BANDS: [(f64, f64, f64); 6] = [
            (3.3, 1.0 / 0.14, 0.18),
            (6.2, 1.0 / 0.28, 0.55),
            (7.7, 1.0 / 0.45, 1.00),
            (8.6, 1.0 / 0.28, 0.42),
            (11.3, 1.0 / 0.35, 0.65),
            (12.7, 1.0 / 0.40, 0.35),
        ];
        let mut pah = 0.0;
        for (c, inv_sig, amp) in PAH_BANDS {
            let d = (lam - c) * inv_sig;
            pah += amp * (-0.5 * d * d).exp();
        }
        prefactor * (cold_inv + warm_inv) + self.pah_scale * pah
    }
}

/// Unnormalized thermal dust + warm PDR + PAH mid-IR emission shape (`lambda L_lambda`)
/// evaluated at a rest-frame wavelength `lam_rest_um` [um].
#[allow(dead_code)]
fn eval_dust_shape(lam_rest_um: f64, t_dust_k: f64, t_warm_k: f64, beta: f64) -> f64 {
    DustShapeCache::new(t_dust_k, t_warm_k, beta).eval(lam_rest_um)
}

/// Run the SKIRT / RADMC-3D 3D Dust Radiative Transfer preview and exporters.
pub fn run_skirt_toolkit(req: &SkirtToolkitRequest) -> SkirtToolkitResponse {
    let presets = builtin_skirt_presets();
    let (dust_mix_id, dust_mix_label, dust_mix_xml) = canonical_dust_mix(&req.dust_mix);

    let inclination_deg = finite_clamp(req.inclination_deg, 60.0, 0.0, 90.0);
    let log10_mstar = finite_clamp(req.log10_mstar_msun, 10.6, 8.0, 12.2);
    let mstar_msun = 10.0_f64.powf(log10_mstar);
    let sfr = finite_clamp(req.sfr_msun_yr, 2.5, 0.01, 1000.0);
    let dtm = finite_clamp(req.dust_to_metal_ratio, 0.30, 0.05, 0.65);
    let r_d_kpc = finite_clamp(req.scale_radius_kpc, 3.2, 0.5, 15.0);
    let z_d_kpc = finite_clamp(req.dust_scale_height_kpc, 0.22, 0.05, 2.5);
    let z_star_kpc = finite_clamp(req.stellar_scale_height_kpc, 0.55, 0.10, 4.0);
    let beta = finite_clamp(req.dust_beta, 1.80, 1.0, 2.5);
    let redshift = finite_clamp(req.redshift, 0.01, 0.0, 6.0);
    let optical_band_um = finite_clamp(req.optical_band_um, 0.55, 0.15, 2.5);
    let alma_band_um = finite_clamp(req.alma_band_um, 870.0, 100.0, 3000.0);
    let map_size = req.map_size.clamp(16, 96);
    let num_photons = req.num_photons.clamp(10_000, 100_000_000);

    // Derive dust mass from M_*, SFR, and dust-to-metal ratio if not explicitly overridden.
    let log10_mdust = match req.log10_mdust_msun {
        Some(v) if v.is_finite() => v.clamp(5.0, 10.5),
        _ => {
            // Empirical gas/dust scaling anchored at Milky Way (M*=10^10.6, SFR=2.5, DTM=0.30 -> Mdust ~ 10^7.85 Msun).
            let raw = 7.85
                + 0.55 * (log10_mstar - 10.6)
                + 0.35 * (sfr / 2.5).log10()
                + (dtm / 0.30).log10();
            raw.clamp(5.5, 10.2)
        }
    };
    let mdust_msun = 10.0_f64.powf(log10_mdust);

    // Central face-on V-band optical depth:
    // kappa_V ~ 3.2e4 cm^2/g => 1 Msun/pc^2 of dust corresponds to tau_V ~ 6.7.
    let r_d_dust_pc = 1.25 * r_d_kpc * 1000.0;
    let sigma_d0_msun_pc2 = mdust_msun / (2.0 * PI * r_d_dust_pc * r_d_dust_pc);
    let kappa_v_msun_pc2 = match dust_mix_id {
        "zubko" => 6.4,
        "draine_li" => 7.1,
        _ => 6.7,
    };
    let tau_v_face_on = (kappa_v_msun_pc2 * sigma_d0_msun_pc2).clamp(0.05, 80.0);

    let aspect_ratio = (z_d_kpc / (1.25 * r_d_kpc)).clamp(0.02, 0.8);
    let zd_over_zstar = (z_d_kpc / z_star_kpc).clamp(0.15, 1.5);

    // Compute inclination sweep (0..90 deg in 10 deg steps) and face-on/edge-on anchors
    // sharing the 24-point stellar SED and dust optics grid across all 11 inclinations.
    let inc_sweep_cache = InclinationSweepCache::new(dust_mix_id, beta, mstar_msun, sfr);
    let mut inclination_curve = Vec::with_capacity(10);
    for deg in (0..=90).step_by(10) {
        inclination_curve.push(inc_sweep_cache.eval(
            tau_v_face_on,
            deg as f64,
            aspect_ratio,
            zd_over_zstar,
        ));
    }
    let a_v_face_on_mag = inclination_curve[0].a_v_mag;
    let a_v_edge_on_mag = inclination_curve[inclination_curve.len() - 1].a_v_mag;

    let current_inc = inc_sweep_cache.eval(
        tau_v_face_on,
        inclination_deg,
        aspect_ratio,
        zd_over_zstar,
    );
    let tau_v_inclined = current_inc.tau_v;
    let active_slab = InclinationSlabCache::new(inclination_deg, zd_over_zstar);

    // Build 80-point log-spaced UV-to-mm SED (0.1 to 1000 um).
    let n_sed = 80usize;
    let ln_min = 0.1_f64.ln();
    let ln_max = 1000.0_f64.ln();
    let d_ln = (ln_max - ln_min) / (n_sed - 1) as f64;

    let mut lambdas = Vec::with_capacity(n_sed);
    let mut k_ratios = Vec::with_capacity(n_sed);
    let mut albedos = Vec::with_capacity(n_sed);
    let mut l_int_vec = Vec::with_capacity(n_sed);
    let mut l_dir_vec = Vec::with_capacity(n_sed);
    let mut l_sca_vec = Vec::with_capacity(n_sed);
    let mut l_att_vec = Vec::with_capacity(n_sed);

    let mut l_bol_stellar = 0.0_f64;
    let mut l_abs_bol_3d = 0.0_f64;

    // Precompute 6-point midpoint quadrature over hemisphere mu = cos(i) in (0, 1)
    // so global dust heating (L_abs_3D, T_dust, L_IR, and optically thin FIR/sub-mm flux)
    // is an intrinsic 3D galaxy property independent of the observer's viewing angle.
    const N_MU_QUAD: usize = 6;
    let mut quad_angles = [(0.0_f64, InclinationSlabCache::new(0.0, zd_over_zstar)); N_MU_QUAD];
    for (k, slot) in quad_angles.iter_mut().enumerate() {
        let mu = (k as f64 + 0.5) / (N_MU_QUAD as f64);
        let inc_deg_k = mu.acos().to_degrees();
        let tau_v_k = projected_tau_v(tau_v_face_on, inc_deg_k, aspect_ratio);
        *slot = (tau_v_k, InclinationSlabCache::new(inc_deg_k, zd_over_zstar));
    }
    let inv_n_mu = 1.0 / (N_MU_QUAD as f64);

    for i in 0..n_sed {
        let lam = (ln_min + i as f64 * d_ln).exp();
        let w = if i == 0 || i == n_sed - 1 { 0.5 } else { 1.0 } * d_ln;
        let opt = dust_optics(lam, dust_mix_id, beta);
        let l_star = intrinsic_stellar_sed_lsun(lam, mstar_msun, sfr);
        let (d_tr, s_tr) = active_slab.eval(tau_v_inclined * opt.k_ext, opt.albedo, opt.g_hg);
        let l_dir = l_star * d_tr;
        let l_sca = l_star * s_tr;
        let l_att = l_dir + l_sca;

        let mut f_abs_3d_lam = 0.0_f64;
        for &(tau_v_k, ref slab_k) in &quad_angles {
            let (dk, sk) = slab_k.eval(tau_v_k * opt.k_ext, opt.albedo, opt.g_hg);
            f_abs_3d_lam += (1.0 - (dk + sk)).max(0.0);
        }
        f_abs_3d_lam *= inv_n_mu;

        l_bol_stellar += l_star * w;
        l_abs_bol_3d += l_star * f_abs_3d_lam * w;

        lambdas.push(lam);
        k_ratios.push(opt.k_ext);
        albedos.push(opt.albedo);
        l_int_vec.push(l_star);
        l_dir_vec.push(l_dir);
        l_sca_vec.push(l_sca);
        l_att_vec.push(l_att);
    }

    let l_abs_bol = l_abs_bol_3d;

    // Equilibrium cold dust temperature from L_abs / M_dust ~ T_dust^(4 + beta).
    // Anchored at T_dust = 22 K for L_abs = 2e10 Lsun, M_dust = 10^7.85 Msun.
    let l_over_m_ratio = (l_abs_bol.max(1e6) / mdust_msun.max(1e4)) / (2.0e10 / 10.0_f64.powf(7.85));
    let t_dust_k = (22.0 * l_over_m_ratio.powf(1.0 / (4.0 + beta))).clamp(14.0, 75.0);
    let t_warm_k = (t_dust_k * 2.35).clamp(40.0, 180.0);

    // Unnormalized thermal dust + warm PDR + PAH mid-IR emission shape (lambda L_lambda).
    let dust_shape_cache = DustShapeCache::new(t_dust_k, t_warm_k, beta);
    let mut dust_shape = Vec::with_capacity(n_sed);
    let mut dust_integral = 0.0_f64;
    for (i, &lam) in lambdas.iter().enumerate() {
        let w = if i == 0 || i == n_sed - 1 { 0.5 } else { 1.0 } * d_ln;
        let val = dust_shape_cache.eval(lam);
        dust_shape.push(val);
        dust_integral += val * w;
    }

    let dust_norm = if dust_integral > 0.0 {
        l_abs_bol / dust_integral
    } else {
        0.0
    };

    // Observed-frame flux density conversion:
    // F_nu (mJy) = (1 + z) * (lambda L_lambda)_rest / (4 pi D_L^2 nu_rest) * 1e26
    // Using Lsun = 3.828e33 erg/s, Mpc = 3.08567758e24 cm, c = 2.99792458e14 um/s:
    let d_l_mpc = luminosity_distance_mpc(redshift);
    let d_l_cm = d_l_mpc * 3.08567758e24;
    let flux_prefactor = (1.0 + redshift) * 3.828e33 / (4.0 * PI * d_l_cm * d_l_cm) * 1e26;
    let flux_over_c_um = flux_prefactor / 2.99792458e14;

    let mut sed = Vec::with_capacity(n_sed);
    let mut l_ir_lsun = 0.0_f64;
    let mut l_dust_total = 0.0_f64;

    for i in 0..n_sed {
        let lam = lambdas[i];
        let w = if i == 0 || i == n_sed - 1 { 0.5 } else { 1.0 } * d_ln;
        let l_dust = dust_shape[i] * dust_norm;
        let l_total = l_att_vec[i] + l_dust;
        l_dust_total += l_dust * w;
        if (8.0..=1000.0).contains(&lam) {
            l_ir_lsun += l_dust * w;
        }
        let f_nu_mjy = flux_over_c_um * l_total * lam;

        sed.push(SkirtSedPoint {
            wavelength_um: lam,
            k_ext_ratio: k_ratios[i],
            albedo: albedos[i],
            intrinsic_stellar_lsun: l_int_vec[i],
            direct_stellar_lsun: l_dir_vec[i],
            scattered_light_lsun: l_sca_vec[i],
            attenuated_stellar_lsun: l_att_vec[i],
            dust_emission_lsun: l_dust,
            total_lsun: l_total,
            total_flux_mjy: f_nu_mjy,
        });
    }

    // Evaluate observed-frame optical/NIR flux & dust optics at the corresponding rest-frame
    // wavelength lambda_rest = lambda_obs / (1 + z).
    let optical_rest_um = (optical_band_um / (1.0 + redshift)).max(0.05);
    let opt_band_optics = dust_optics(optical_rest_um, dust_mix_id, beta);
    let l_star_opt = intrinsic_stellar_sed_lsun(optical_rest_um, mstar_msun, sfr);
    let (d_tr_opt, s_tr_opt) = active_slab.eval(
        tau_v_inclined * opt_band_optics.k_ext,
        opt_band_optics.albedo,
        opt_band_optics.g_hg,
    );
    let l_att_opt = l_star_opt * (d_tr_opt + s_tr_opt);
    let l_dust_opt = dust_shape_cache.eval(optical_rest_um) * dust_norm;
    let opt_flux_mjy = flux_over_c_um * (l_att_opt + l_dust_opt) * optical_rest_um;

    // Evaluate observed-frame ALMA flux directly at the corresponding rest-frame wavelength
    // lambda_rest = lambda_obs / (1 + z), avoiding >1000 um grid truncation and frame mixing.
    let alma_rest_um = (alma_band_um / (1.0 + redshift)).max(1.0);
    let alma_band_optics = dust_optics(alma_rest_um, dust_mix_id, beta);
    let l_star_alma = intrinsic_stellar_sed_lsun(alma_rest_um, mstar_msun, sfr);
    let (d_tr_alma, s_tr_alma) = active_slab.eval(
        tau_v_inclined * alma_band_optics.k_ext,
        alma_band_optics.albedo,
        alma_band_optics.g_hg,
    );
    let l_att_alma = l_star_alma * (d_tr_alma + s_tr_alma);
    let l_dust_alma = dust_shape_cache.eval(alma_rest_um) * dust_norm;
    let alma_flux_mjy = flux_over_c_um * (l_att_alma + l_dust_alma) * alma_rest_um;

    let (dir_v, sca_v) = active_slab.eval(
        tau_v_inclined * inc_sweep_cache.opt_v.k_ext,
        inc_sweep_cache.opt_v.albedo,
        inc_sweep_cache.opt_v.g_hg,
    );
    let v_band_scattered_fraction = sca_v / (dir_v + sca_v).max(1e-12);

    let fov_kpc = (8.0 * r_d_kpc).clamp(6.0, 80.0);
    let d_a_mpc = d_l_mpc / (1.0 + redshift).powi(2);

    let (optical_map, optical_map_peak_mjy_sr, alma_map, alma_map_peak_mjy_sr, tau_v_map, tau_v_map_peak) =
        synthesize_2d_maps(
            map_size,
            fov_kpc,
            inclination_deg,
            r_d_kpc,
            z_d_kpc,
            z_star_kpc,
            tau_v_face_on,
            opt_band_optics.k_ext,
            opt_band_optics.albedo,
            alma_band_optics.k_ext,
            opt_flux_mjy,
            alma_flux_mjy,
            d_a_mpc,
            alma_rest_um,
            t_dust_k,
        );

    let skirt_ski_xml = build_skirt_ski_xml(
        dust_mix_xml,
        inclination_deg,
        r_d_kpc,
        z_d_kpc,
        z_star_kpc,
        mdust_msun,
        l_bol_stellar,
        fov_kpc,
        map_size,
        num_photons,
        redshift,
    );
    let radmc3d_inp = build_radmc3d_inp(num_photons);
    let run_radmc3d_py = build_run_radmc3d_py(
        inclination_deg,
        r_d_kpc,
        z_d_kpc,
        mdust_msun,
        l_bol_stellar,
        beta,
        optical_band_um,
        alma_band_um,
        map_size,
        fov_kpc,
        num_photons,
    );

    let energy_balance_ratio = if l_abs_bol > 0.0 {
        l_dust_total / l_abs_bol
    } else {
        1.0
    };

    SkirtToolkitResponse {
        preset: req.preset.clone(),
        dust_mix: dust_mix_id.to_string(),
        dust_mix_label: dust_mix_label.to_string(),
        inclination_deg,
        log10_mstar_msun: log10_mstar,
        log10_mdust_msun: log10_mdust,
        sfr_msun_yr: sfr,
        dust_to_metal_ratio: dtm,
        scale_radius_kpc: r_d_kpc,
        dust_scale_height_kpc: z_d_kpc,
        stellar_scale_height_kpc: z_star_kpc,
        dust_beta: beta,
        redshift,
        optical_band_um,
        alma_band_um,
        tau_v_face_on,
        tau_v_inclined,
        a_v_mag: current_inc.a_v_mag,
        a_v_face_on_mag,
        a_v_edge_on_mag,
        a_fuv_mag: current_inc.a_fuv_mag,
        f_absorbed: if l_bol_stellar > 0.0 {
            (l_abs_bol / l_bol_stellar).clamp(0.0, 0.999)
        } else {
            0.0
        },
        energy_balance_ratio,
        t_dust_k,
        l_bol_stellar_lsun: l_bol_stellar,
        l_ir_lsun,
        v_band_scattered_fraction,
        alma_flux_mjy,
        sed,
        inclination_curve,
        map_size,
        fov_kpc,
        optical_map,
        optical_map_peak_mjy_sr,
        alma_map,
        alma_map_peak_mjy_sr,
        tau_v_map,
        tau_v_map_peak,
        skirt_ski_xml,
        radmc3d_inp,
        run_radmc3d_py,
        bibtex: SKIRT_RADMC3D_BIBTEX.to_string(),
        presets,
        engine_status: detect_local_rt_engines(),
    }
}

/// Parsed SKIRT 9 `*_sed.dat` row: `(wavelength_um, total_flux_jy)`.
fn parse_upstream_skirt_sed(text: &str) -> Vec<(f64, f64)> {
    let mut pts = Vec::new();
    for raw in text.lines() {
        let ln = raw.trim();
        if ln.is_empty() || ln.starts_with('#') || ln.starts_with('!') {
            continue;
        }
        let cleaned = ln.replace(',', " ");
        let mut parts = cleaned.split_whitespace();
        if let (Some(ws), Some(fs)) = (parts.next(), parts.next()) {
            if let (Ok(w), Ok(f)) = (ws.parse::<f64>(), fs.parse::<f64>()) {
                if w.is_finite() && w > 0.0 && f.is_finite() && f >= 0.0 {
                    pts.push((w, f));
                }
            }
        }
    }
    pts.sort_by(|a, b| a.0.total_cmp(&b.0));
    pts
}

fn interp_skirt_sed_flux_jy(pts: &[(f64, f64)], lam_um: f64) -> f64 {
    if pts.is_empty() {
        return 0.0;
    }
    if lam_um <= pts[0].0 {
        return pts[0].1;
    }
    if lam_um >= pts[pts.len() - 1].0 {
        return pts[pts.len() - 1].1;
    }
    let pos = pts.partition_point(|(w, _)| *w < lam_um);
    let (w0, f0) = pts[pos - 1];
    let (w1, f1) = pts[pos];
    let frac = if (w1 - w0).abs() > 1.0e-12 {
        (lam_um - w0) / (w1 - w0)
    } else {
        0.0
    };
    (f0 + frac * (f1 - f0)).max(0.0)
}

/// Run the SKIRT / RADMC-3D toolkit, optionally invoking a local `skirt` binary in an isolated
/// temporary directory with bounded timeout and memory-capped stdout/stderr capture.
///
/// Falls back cleanly to `"Analytical Preview"` whenever no local binary is installed or
/// execution fails, times out, or produces no parseable SED output.
pub fn run_skirt_toolkit_with_mode(
    req: &SkirtToolkitRequest,
    allow_upstream: bool,
) -> SkirtToolkitResponse {
    run_skirt_toolkit_with_timeout(req, allow_upstream, SKIRT_UPSTREAM_TIMEOUT)
}

/// Timeout-parameterized variant of [`run_skirt_toolkit_with_mode`] for deterministic testing.
pub fn run_skirt_toolkit_with_timeout(
    req: &SkirtToolkitRequest,
    allow_upstream: bool,
    timeout: Duration,
) -> SkirtToolkitResponse {
    let mut resp = run_skirt_toolkit(req);
    if !allow_upstream && !req.prefer_upstream {
        return resp;
    }

    let Some(bin_path) = probe_external_binary(Some("SKIRT_EXE"), &["skirt", "skirt.exe"]) else {
        resp.engine_status.upstream_executed = false;
        resp.engine_status.engine_mode = default_skirt_engine_mode();
        resp.engine_status.upstream_note = Some(
            "No local SKIRT binary detected on SKIRT_EXE or PATH; showing Analytical Preview."
                .to_string(),
        );
        return resp;
    };

    let bin_label = path_free_binary_label(&bin_path, "skirt");
    resp.engine_status.skirt_cli_detected = true;

    let tmp_dir = match IsolatedTempDir::new("skirt-upstream") {
        Ok(dir) => dir,
        Err(e) => {
            resp.engine_status.upstream_note = Some(format!(
                "Could not create temp workspace for local {bin_label} ({e}); showing Analytical Preview."
            ));
            return resp;
        }
    };

    let ski_path = tmp_dir.path().join("halosight.ski");
    if let Err(e) = std::fs::write(&ski_path, &resp.skirt_ski_xml) {
        resp.engine_status.upstream_note = Some(format!(
            "Could not write halosight.ski ({e}); showing Analytical Preview."
        ));
        return resp;
    }

    let mut cmd = Command::new(&bin_path);
    cmd.arg("halosight.ski").current_dir(tmp_dir.path());

    let output = match run_bounded_command_timeout(
        &mut cmd,
        timeout,
        DEFAULT_PROBE_MAX_STDOUT_BYTES,
        DEFAULT_PROBE_MAX_STDERR_BYTES,
    ) {
        Ok(out) => out,
        Err(BoundedProbeError::Timeout) => {
            resp.engine_status.upstream_note = Some(format!(
                "Local {bin_label} run timed out after {} s; showing Analytical Preview.",
                timeout.as_secs().max(1)
            ));
            return resp;
        }
        Err(BoundedProbeError::Spawn(e)) | Err(BoundedProbeError::Io(e)) => {
            resp.engine_status.upstream_note = Some(format!(
                "Failed to execute local {bin_label} binary ({e}); showing Analytical Preview."
            ));
            return resp;
        }
    };

    if !output.status.success() {
        let code = output
            .status
            .code()
            .map(|c| c.to_string())
            .unwrap_or_else(|| "signal".to_string());
        let detail = sanitized_stderr_snippet(&output.stderr, 160)
            .map(|s| format!(" ({s})"))
            .unwrap_or_default();
        resp.engine_status.upstream_note = Some(format!(
            "Local {bin_label} exited with status {code}{detail}; showing Analytical Preview."
        ));
        return resp;
    }

    let mut pts: Vec<(f64, f64)> = Vec::new();
    for fname in [
        "halosight_halosight_inclined_sed.dat",
        "halosight_sed.dat",
        "skirt_sed.dat",
    ] {
        if let Some(txt) =
            read_confined_text_file(tmp_dir.path(), fname, DEFAULT_CONFINED_OUTPUT_MAX_BYTES)
        {
            let parsed = parse_upstream_skirt_sed(&txt);
            if parsed.len() >= 3 {
                pts = parsed;
                break;
            }
        }
    }
    if pts.len() < 3 {
        if let Ok(stdout_str) = std::str::from_utf8(&output.stdout) {
            pts = parse_upstream_skirt_sed(stdout_str);
        }
    }

    let peak_jy = pts.iter().map(|(_, f)| *f).fold(0.0_f64, f64::max);
    if pts.len() >= 3 && peak_jy > 0.0 {
        for pt in &mut resp.sed {
            let flux_jy = interp_skirt_sed_flux_jy(&pts, pt.wavelength_um);
            let flux_mjy = flux_jy * 1_000.0;
            if pt.total_flux_mjy > 1.0e-30 && flux_mjy.is_finite() {
                let ratio = (flux_mjy / pt.total_flux_mjy).clamp(0.0, 1.0e6);
                pt.total_lsun *= ratio;
                pt.attenuated_stellar_lsun *= ratio;
                pt.dust_emission_lsun *= ratio;
            }
            pt.total_flux_mjy = flux_mjy;
        }
        let old_alma_mjy = resp.alma_flux_mjy;
        let new_alma_mjy = interp_skirt_sed_flux_jy(&pts, resp.alma_band_um) * 1_000.0;
        if old_alma_mjy > 1.0e-30 && new_alma_mjy.is_finite() && new_alma_mjy >= 0.0 {
            let alma_scale = (new_alma_mjy / old_alma_mjy).clamp(0.0, 1.0e6);
            for cell in &mut resp.alma_map {
                *cell *= alma_scale;
            }
            resp.alma_map_peak_mjy_sr *= alma_scale;
        }
        resp.alma_flux_mjy = new_alma_mjy;
        resp.engine_status.active_engine = format!("upstream_{bin_label}");
        resp.engine_status.dual_engine_mode = "real_upstream".to_string();
        resp.engine_status.upstream_executed = true;
        resp.engine_status.engine_mode = format!("Real Upstream ({bin_label})");
        resp.engine_status.upstream_note = Some(format!(
            "Executed local {bin_label} binary on halosight.ski and parsed {} SED wavelength bins.",
            pts.len()
        ));
    } else {
        resp.engine_status.upstream_note = Some(format!(
            "Local {bin_label} exited 0 without parseable confined SED output; showing Analytical Preview."
        ));
    }

    resp
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_inclination_attenuation_edge_on_exceeds_face_on() {
        let face_on = run_skirt_toolkit(&SkirtToolkitRequest {
            inclination_deg: 0.0,
            ..Default::default()
        });
        let edge_on = run_skirt_toolkit(&SkirtToolkitRequest {
            inclination_deg: 90.0,
            ..Default::default()
        });

        assert!(
            edge_on.a_v_mag > face_on.a_v_mag,
            "Expected A_V(edge-on)={} > A_V(face-on)={}",
            edge_on.a_v_mag,
            face_on.a_v_mag
        );
        assert!(
            edge_on.tau_v_inclined > face_on.tau_v_inclined,
            "Expected tau_V(edge-on)={} > tau_V(face-on)={}",
            edge_on.tau_v_inclined,
            face_on.tau_v_inclined
        );
        assert!(edge_on.a_v_edge_on_mag > edge_on.a_v_face_on_mag);
        assert!(edge_on.a_fuv_mag > face_on.a_fuv_mag);
        assert!(
            edge_on.inclination_curve.last().unwrap().f_absorbed
                > edge_on.inclination_curve.first().unwrap().f_absorbed
        );
    }

    #[test]
    fn test_dust_temp_and_submm_flux_inclination_invariant() {
        let face_on = run_skirt_toolkit(&SkirtToolkitRequest {
            inclination_deg: 0.0,
            map_size: 16,
            ..Default::default()
        });
        let mid_inc = run_skirt_toolkit(&SkirtToolkitRequest {
            inclination_deg: 45.0,
            map_size: 16,
            ..Default::default()
        });
        let edge_on = run_skirt_toolkit(&SkirtToolkitRequest {
            inclination_deg: 89.0,
            map_size: 16,
            ..Default::default()
        });

        assert!(
            (face_on.t_dust_k - edge_on.t_dust_k).abs() < 1e-9,
            "Intrinsic T_dust must be inclination-invariant: face={} edge={}",
            face_on.t_dust_k,
            edge_on.t_dust_k
        );
        assert!((face_on.t_dust_k - mid_inc.t_dust_k).abs() < 1e-9);
        assert!(
            (face_on.l_ir_lsun - edge_on.l_ir_lsun).abs() / face_on.l_ir_lsun.max(1.0) < 1e-9,
            "Intrinsic L_IR must be inclination-invariant"
        );
        assert!(
            (face_on.alma_flux_mjy - edge_on.alma_flux_mjy).abs() / face_on.alma_flux_mjy.max(1e-12)
                < 1e-3,
            "Optically thin ALMA sub-mm flux must be nearly inclination-invariant: face={} edge={}",
            face_on.alma_flux_mjy,
            edge_on.alma_flux_mjy
        );
    }

    #[test]
    fn test_run_radmc3d_py_preserves_optical_and_alma_images() {
        let resp = run_skirt_toolkit(&SkirtToolkitRequest {
            map_size: 16,
            ..Default::default()
        });
        let py = &resp.run_radmc3d_py;
        let opt_pos = py
            .find("shutil.move(\"image.out\", \"image_optical.out\")")
            .expect("run_radmc3d.py must preserve optical image.out");
        let alma_pos = py
            .find("shutil.move(\"image.out\", \"image_alma.out\")")
            .expect("run_radmc3d.py must preserve ALMA image.out");
        assert!(
            opt_pos < alma_pos,
            "Optical image.out must be moved before running ALMA image"
        );
    }

    #[test]
    fn test_sed_wavelength_coverage_and_energy_balance() {
        let resp = run_skirt_toolkit(&SkirtToolkitRequest::default());
        assert_eq!(resp.sed.len(), 80);
        assert!((resp.sed.first().unwrap().wavelength_um - 0.1).abs() < 1e-6);
        assert!((resp.sed.last().unwrap().wavelength_um - 1000.0).abs() < 1e-3);
        assert!(
            (resp.energy_balance_ratio - 1.0).abs() < 1e-6,
            "Expected exact energy balance L_dust/L_abs = 1.0, got {}",
            resp.energy_balance_ratio
        );
        assert!(resp.t_dust_k >= 14.0 && resp.t_dust_k <= 75.0);
        assert_eq!(resp.optical_map.len(), resp.map_size * resp.map_size);
        assert_eq!(resp.alma_map.len(), resp.map_size * resp.map_size);
        assert_eq!(resp.tau_v_map.len(), resp.map_size * resp.map_size);
        assert!(resp.optical_map_peak_mjy_sr > 0.0);
        assert!(resp.alma_map_peak_mjy_sr > 0.0);
    }

    #[test]
    fn test_skirt_xml_and_radmc3d_exporters_valid() {
        let resp = run_skirt_toolkit(&SkirtToolkitRequest {
            dust_mix: "draine_li".to_string(),
            inclination_deg: 78.5,
            num_photons: 2_500_000,
            ..Default::default()
        });

        let xml = &resp.skirt_ski_xml;
        assert!(xml.starts_with("<?xml version=\"1.0\" encoding=\"UTF-8\"?>"));
        assert!(xml.contains("<skirt-simulation-hierarchy type=\"MonteCarloSimulation\" format=\"9\""));
        assert!(xml.contains("</skirt-simulation-hierarchy>"));
        assert!(xml.contains("<MonteCarloSimulation"));
        assert!(xml.contains("</MonteCarloSimulation>"));
        assert!(xml.contains("<DraineLiDustMix/>"));
        assert!(xml.contains("inclination=\"78.50 deg\""));
        assert!(xml.contains("numPackets=\"2500000\""));
        // Verify balanced opening/closing major container tags.
        for tag in [
            "skirt-simulation-hierarchy",
            "MonteCarloSimulation",
            "sourceSystem",
            "mediumSystem",
            "instrumentSystem",
            "probeSystem",
        ] {
            let open_pat = format!("<{tag}");
            let close_pat = format!("</{tag}>");
            assert_eq!(
                xml.matches(&open_pat).count(),
                xml.matches(&close_pat).count(),
                "Unbalanced XML tag <{tag}>"
            );
        }

        assert!(resp.radmc3d_inp.contains("nphot = 2500000"));
        assert!(resp.radmc3d_inp.contains("scattering_mode_max = 2"));
        assert!(resp.run_radmc3d_py.contains("radmc3d"));
        assert!(resp.run_radmc3d_py.contains("amr_grid.inp"));
        assert!(resp.bibtex.contains("Camps2020A&C....3100381C"));
        assert!(resp.bibtex.contains("Dullemond2012"));
    }

    #[test]
    fn test_nan_inf_inputs_produce_finite_response() {
        let resp = run_skirt_toolkit(&SkirtToolkitRequest {
            inclination_deg: f64::NAN,
            log10_mstar_msun: f64::INFINITY,
            sfr_msun_yr: f64::NEG_INFINITY,
            dust_to_metal_ratio: f64::NAN,
            log10_mdust_msun: Some(f64::NAN),
            scale_radius_kpc: f64::NAN,
            dust_scale_height_kpc: f64::INFINITY,
            stellar_scale_height_kpc: f64::NEG_INFINITY,
            dust_beta: f64::NAN,
            redshift: f64::INFINITY,
            optical_band_um: f64::NAN,
            alma_band_um: f64::NAN,
            map_size: 16,
            ..Default::default()
        });

        assert!(resp.tau_v_inclined.is_finite());
        assert!(resp.a_v_mag.is_finite());
        assert!(resp.t_dust_k.is_finite());
        assert!(resp.energy_balance_ratio.is_finite());
        assert!(resp.alma_flux_mjy.is_finite());
        assert!(resp.optical_map.iter().all(|v| v.is_finite()));
        assert!(resp.alma_map.iter().all(|v| v.is_finite()));
        assert!(resp.tau_v_map.iter().all(|v| v.is_finite()));
        assert!(resp.sed.iter().all(|p| p.total_lsun.is_finite() && p.total_flux_mjy.is_finite()));
    }

    #[test]
    fn test_detect_local_rt_engines_structure() {
        let status = detect_local_rt_engines();
        assert_eq!(status.active_engine, "native_rust");
        assert!(
            status.dual_engine_mode == "native_plus_export"
                || status.dual_engine_mode == "native_plus_local_cli"
        );
        assert_eq!(status.recommended_skirt_command, "skirt halosight.ski");
        assert_eq!(status.recommended_radmc3d_command, "python3 run_radmc3d.py");
        // Verify no raw host filesystem path fields are serialized into HTTP JSON.
        let serialized = serde_json::to_value(&status).unwrap();
        assert!(serialized.get("skirt_cli_path").is_none());
        assert!(serialized.get("radmc3d_cli_path").is_none());
    }

    #[test]
    fn test_alma_flux_beyond_1000um_and_rest_frame_conversion() {
        // At low z, 1300 um lies further down the Rayleigh-Jeans tail than 1000 um,
        // so F_nu(1300 um) must be strictly lower than F_nu(1000 um) (no endpoint clamping).
        let f_1000 = run_skirt_toolkit(&SkirtToolkitRequest {
            redshift: 0.01,
            alma_band_um: 1000.0,
            map_size: 16,
            ..Default::default()
        });
        let f_1300 = run_skirt_toolkit(&SkirtToolkitRequest {
            redshift: 0.01,
            alma_band_um: 1300.0,
            map_size: 16,
            ..Default::default()
        });
        assert!(
            f_1300.alma_flux_mjy < f_1000.alma_flux_mjy * 0.6,
            "Expected F_nu(1300 um)={} << F_nu(1000 um)={}",
            f_1300.alma_flux_mjy,
            f_1000.alma_flux_mjy
        );

        // At z = 2.5, observed 1300 um corresponds to rest-frame ~371 um (near dust peak),
        // giving substantially higher flux than evaluating at rest-frame 1300 um.
        let high_z = run_skirt_toolkit(&SkirtToolkitRequest {
            preset: "high_z_submm".to_string(),
            redshift: 2.5,
            sfr_msun_yr: 280.0,
            log10_mstar_msun: 11.1,
            log10_mdust_msun: Some(8.9),
            alma_band_um: 1300.0,
            map_size: 16,
            ..Default::default()
        });
        assert!(high_z.alma_flux_mjy.is_finite() && high_z.alma_flux_mjy > 0.1);
    }

    #[test]
    fn test_alma_map_morphology_tracks_selected_wavelength() {
        // Shorter rest-frame wavelength (450 um) is more sensitive to the warmer central dust
        // than 1300 um, producing a higher center-to-outer brightness ratio.
        let m450 = run_skirt_toolkit(&SkirtToolkitRequest {
            inclination_deg: 0.0,
            redshift: 0.0,
            alma_band_um: 450.0,
            map_size: 24,
            ..Default::default()
        });
        let m1300 = run_skirt_toolkit(&SkirtToolkitRequest {
            inclination_deg: 0.0,
            redshift: 0.0,
            alma_band_um: 1300.0,
            map_size: 24,
            ..Default::default()
        });
        let n = m450.map_size;
        let center_idx = (n / 2) * n + (n / 2);
        let outer_idx = (n / 2) * n + 2;
        let ratio_450 = m450.alma_map[center_idx] / m450.alma_map[outer_idx].max(1e-30);
        let ratio_1300 = m1300.alma_map[center_idx] / m1300.alma_map[outer_idx].max(1e-30);
        assert!(
            ratio_450 > ratio_1300,
            "Expected warmer-core contrast at 450 um ({ratio_450:.4}) > 1300 um ({ratio_1300:.4})"
        );
    }

    #[test]
    fn test_run_radmc3d_py_writes_all_required_inputs() {
        let resp = run_skirt_toolkit(&SkirtToolkitRequest {
            alma_band_um: 1300.0,
            map_size: 16,
            ..Default::default()
        });
        let py = &resp.run_radmc3d_py;
        for required in [
            "radmc3d.inp",
            "wavelength_micron.inp",
            "amr_grid.inp",
            "dust_density.inp",
            "stars.inp",
            "dustopac.inp",
            "dustkappa_halosight.inp",
            "shutil.which(\"radmc3d\")",
        ] {
            assert!(
                py.contains(required),
                "run_radmc3d.py missing required entry: {required}"
            );
        }
    }

    #[test]
    fn test_warm_dust_bolometric_normalization_and_cold_ir_peak() {
        let t_cold = 22.0_f64;
        let t_warm = (t_cold * 2.35).clamp(40.0, 180.0);
        let beta = 1.80_f64;
        let n = 400usize;
        let ln_min = 1.0_f64.ln();
        let ln_max = 3000.0_f64.ln();
        let d_ln = (ln_max - ln_min) / (n - 1) as f64;
        let mut l_cold = 0.0;
        let mut l_warm = 0.0;
        let warm_norm = (t_cold / t_warm).powf(4.0 + beta);
        for i in 0..n {
            let lam = (ln_min + i as f64 * d_ln).exp();
            let w = if i == 0 || i == n - 1 { 0.5 } else { 1.0 } * d_ln;
            let nu_rel = 1.0 / lam;
            l_cold += nu_rel * lam.powf(-beta) * planck_nu_rel(lam, t_cold) * w;
            l_warm += 0.025 * warm_norm * nu_rel * lam.powf(-beta) * planck_nu_rel(lam, t_warm) * w;
        }
        let ratio = l_warm / l_cold;
        assert!(
            (ratio - 0.025).abs() < 0.002,
            "Normalized warm/cold bolometric ratio should be ~0.025, got {ratio:.5}"
        );

        // Default Milky Way spiral IR peak must lie in the cold dust regime (~100-180 um),
        // not shifted down to ~50 um by an unnormalized warm blackbody.
        let resp = run_skirt_toolkit(&SkirtToolkitRequest {
            map_size: 16,
            ..Default::default()
        });
        let peak_pt = resp
            .sed
            .iter()
            .filter(|p| p.wavelength_um >= 10.0)
            .max_by(|a, b| a.dust_emission_lsun.total_cmp(&b.dust_emission_lsun))
            .expect("IR SED points must exist");
        assert!(
            peak_pt.wavelength_um >= 90.0 && peak_pt.wavelength_um <= 200.0,
            "Expected cold-dust IR peak in [90, 200] um, got {:.1} um",
            peak_pt.wavelength_um
        );
    }

    #[test]
    fn test_synthesize_2d_maps_parallel_parity_within_1e12() {
        let n = 16usize;
        let fov_kpc = 24.0;
        let inclination_deg = 58.0;
        let r_d_kpc = 3.5;
        let z_d_kpc = 0.25;
        let z_star_kpc = 0.45;
        let tau_v_face_on = 1.4;
        let k_opt = 1.0;
        let albedo_opt = 0.52;
        let k_alma = 0.0025;
        let opt_flux_mjy = 12.5;
        let alma_flux_mjy = 3.2;
        let d_a_mpc = 200.0;
        let alma_rest_um = 650.0;
        let t_dust_k = 24.0;

        let (opt_fast, opt_max_fast, alma_fast, alma_max_fast, tau_fast, tau_max_fast) =
            synthesize_2d_maps(
                n,
                fov_kpc,
                inclination_deg,
                r_d_kpc,
                z_d_kpc,
                z_star_kpc,
                tau_v_face_on,
                k_opt,
                albedo_opt,
                k_alma,
                opt_flux_mjy,
                alma_flux_mjy,
                d_a_mpc,
                alma_rest_um,
                t_dust_k,
            );

        // Direct serial reference matching the original triple loop.
        let inc = inclination_deg.clamp(0.0, 90.0).to_radians();
        let cos_i = inc.cos();
        let sin_i = inc.sin();
        let r_d_dust = 1.25 * r_d_kpc;
        let r_bulge = 0.22 * r_d_kpc;
        let n_los = 28usize;
        let los_half = 3.2 * r_d_kpc;
        let ds = (2.0 * los_half) / n_los as f64;
        let kappa_rho_d0 = tau_v_face_on / (2.0 * z_d_kpc.max(0.05));
        let mut raw_opt = vec![0.0_f64; n * n];
        let mut raw_alma = vec![0.0_f64; n * n];
        let mut tau_ref = vec![0.0_f64; n * n];
        let mut sum_opt = 0.0;
        let mut sum_alma = 0.0;
        let mut max_tau = 0.0_f64;

        for py in 0..n {
            let y_sky = ((py as f64 + 0.5) / n as f64 - 0.5) * fov_kpc;
            for px in 0..n {
                let x_sky = ((px as f64 + 0.5) / n as f64 - 0.5) * fov_kpc;
                let mut tau_v_cum = 0.0_f64;
                let mut tau_opt_cum = 0.0_f64;
                let mut i_opt_acc = 0.0_f64;
                let mut i_alma_acc = 0.0_f64;
                for step in 0..n_los {
                    let s = los_half - (step as f64 + 0.5) * ds;
                    let xg = x_sky;
                    let yg = y_sky * cos_i - s * sin_i;
                    let zg = y_sky * sin_i + s * cos_i;
                    let r_cyl = (xg * xg + yg * yg).sqrt();
                    let r_sph = (r_cyl * r_cyl + zg * zg).sqrt();
                    let phi = yg.atan2(xg);
                    let spiral_phase = 2.0 * phi - 3.6 * (r_cyl / r_d_kpc + 0.25).ln();
                    let spiral_stars =
                        1.0 + 0.22 * spiral_phase.cos() * (r_cyl / (r_cyl + 0.6 * r_d_kpc));
                    let spiral_dust =
                        1.0 + 0.35 * (spiral_phase + 0.35).cos() * (r_cyl / (r_cyl + 0.5 * r_d_kpc));
                    let sech_arg = (zg / (2.0 * z_star_kpc.max(0.08))).clamp(-20.0, 20.0);
                    let sech2 = 1.0 / sech_arg.cosh().powi(2);
                    let j_star = (-r_cyl / r_d_kpc).exp() * sech2 * spiral_stars
                        + 1.6 / (1.0 + r_sph / r_bulge).powi(3);
                    let d_tau_v = kappa_rho_d0
                        * (-r_cyl / r_d_dust).exp()
                        * (-zg.abs() / z_d_kpc.max(0.05)).exp()
                        * spiral_dust
                        * ds;
                    let d_tau_opt = d_tau_v * k_opt * (1.0 - 0.55 * albedo_opt);
                    i_opt_acc += j_star * (-(tau_opt_cum + 0.5 * d_tau_opt)).exp() * ds;
                    let t_local = t_dust_k * (1.0 + 0.22 * (-r_cyl / (1.2 * r_d_kpc)).exp());
                    let b_rel = planck_nu_rel(alma_rest_um, t_local)
                        / planck_nu_rel(alma_rest_um, t_dust_k).max(1e-30);
                    let d_tau_alma = d_tau_v * k_alma;
                    i_alma_acc += d_tau_alma * b_rel * (-0.5 * d_tau_alma).exp();
                    tau_v_cum += d_tau_v;
                    tau_opt_cum += d_tau_opt;
                }
                let idx = py * n + px;
                raw_opt[idx] = i_opt_acc;
                raw_alma[idx] = i_alma_acc;
                tau_ref[idx] = tau_v_cum;
                sum_opt += i_opt_acc;
                sum_alma += i_alma_acc;
                if tau_v_cum > max_tau {
                    max_tau = tau_v_cum;
                }
            }
        }

        let pixel_kpc = fov_kpc / n as f64;
        let pix_rad = pixel_kpc / (d_a_mpc * 1000.0);
        let omega_pix_sr = pix_rad * pix_rad;
        let opt_scale = (opt_flux_mjy * 1e-9) / (sum_opt * omega_pix_sr);
        let alma_scale = (alma_flux_mjy * 1e-9) / (sum_alma * omega_pix_sr);
        let opt_ref: Vec<f64> = raw_opt.iter().map(|&v| v * opt_scale).collect();
        let alma_ref: Vec<f64> = raw_alma.iter().map(|&v| v * alma_scale).collect();
        let opt_max_ref = opt_ref.iter().copied().fold(0.0_f64, f64::max);
        let alma_max_ref = alma_ref.iter().copied().fold(0.0_f64, f64::max);

        for idx in 0..(n * n) {
            let err_opt = (opt_fast[idx] - opt_ref[idx]).abs() / opt_ref[idx].abs().max(1e-30);
            let err_alma = (alma_fast[idx] - alma_ref[idx]).abs() / alma_ref[idx].abs().max(1e-30);
            let err_tau = (tau_fast[idx] - tau_ref[idx]).abs() / tau_ref[idx].abs().max(1e-30);
            assert!(err_opt <= 1e-12, "opt mismatch at {idx}: rel_err={err_opt}");
            assert!(err_alma <= 1e-12, "alma mismatch at {idx}: rel_err={err_alma}");
            assert!(err_tau <= 1e-12, "tau mismatch at {idx}: rel_err={err_tau}");
        }
        assert!((opt_max_fast - opt_max_ref).abs() / opt_max_ref.max(1e-30) <= 1e-12);
        assert!((alma_max_fast - alma_max_ref).abs() / alma_max_ref.max(1e-30) <= 1e-12);
        assert!((tau_max_fast - max_tau).abs() / max_tau.max(1e-30) <= 1e-12);
    }

    #[test]
    fn test_skirt_2d_maps_physical_mjy_sr_flux_conservation_and_rest_frame_optical() {
        let z = 1.0_f64;
        let req = SkirtToolkitRequest {
            map_size: 24,
            redshift: z,
            optical_band_um: 1.1, // observed 1.1 um -> rest 0.55 um at z=1
            alma_band_um: 870.0,
            ..Default::default()
        };
        let resp = run_skirt_toolkit(&req);
        let d_l_mpc = luminosity_distance_mpc(z);
        let d_a_mpc = d_l_mpc / (1.0 + z).powi(2);
        let pixel_kpc = resp.fov_kpc / resp.map_size as f64;
        let pix_rad = pixel_kpc / (d_a_mpc * 1000.0);
        let omega_pix_sr = pix_rad * pix_rad;

        // Integrated ALMA surface brightness * Omega_pix * 1e9 must conserve alma_flux_mjy exactly.
        let sum_alma_mjy_sr: f64 = resp.alma_map.iter().sum();
        let recovered_alma_mjy = sum_alma_mjy_sr * omega_pix_sr * 1e9;
        let rel_err =
            (recovered_alma_mjy - resp.alma_flux_mjy).abs() / resp.alma_flux_mjy.max(1e-30);
        assert!(
            rel_err < 1e-10,
            "ALMA 2D map MJy/sr flux conservation failed: recovered={recovered_alma_mjy:.6e} vs alma_flux_mjy={:.6e} (rel_err={rel_err:.3e})",
            resp.alma_flux_mjy
        );

        // Comparing z=0.05 (lambda_obs = 0.55*(1+0.05)) vs z=1.0 (lambda_obs = 0.55*(1+1.0))
        // at fixed rest-frame wavelength 0.55 um: specific surface brightness I_nu dims as (1+z)^-3.
        let req_lowz = SkirtToolkitRequest {
            map_size: 24,
            redshift: 0.05,
            optical_band_um: 0.55 * 1.05,
            alma_band_um: 870.0,
            ..Default::default()
        };
        let resp_lowz = run_skirt_toolkit(&req_lowz);
        let ratio = resp_lowz.optical_map_peak_mjy_sr / resp.optical_map_peak_mjy_sr.max(1e-30);
        let expected_ratio = (2.0_f64 / 1.05_f64).powi(3);
        let dim_err = (ratio - expected_ratio).abs() / expected_ratio;
        assert!(
            dim_err < 1e-6,
            "Optical MJy/sr peak should dim as (1+z)^-3 at fixed rest wavelength: got ratio={ratio:.6}, expected={expected_ratio:.6}"
        );
    }

    #[test]
    fn wave98d_skirt_caches_golden_parity() {
        let t_cold = 26.5_f64;
        let t_warm = 62.275_f64;
        let beta = 1.85_f64;
        let dust_cache = DustShapeCache::new(t_cold, t_warm, beta);
        let pah_bands: [(f64, f64, f64); 6] = [
            (3.3, 0.14, 0.18),
            (6.2, 0.28, 0.55),
            (7.7, 0.45, 1.00),
            (8.6, 0.28, 0.42),
            (11.3, 0.35, 0.65),
            (12.7, 0.40, 0.35),
        ];
        let warm_norm = (t_cold / t_warm).powf(4.0 + beta);
        let peak_lam = 2898.0 / t_cold;
        let cold_peak = (1.0 / peak_lam) * peak_lam.powf(-beta) * planck_nu_rel(peak_lam, t_cold);
        for &lam in &[0.15_f64, 0.55, 7.7, 24.0, 100.0, 870.0] {
            let nu_rel = 1.0 / lam;
            let cold = nu_rel * lam.powf(-beta) * planck_nu_rel(lam, t_cold);
            let warm = 0.025 * warm_norm * nu_rel * lam.powf(-beta) * planck_nu_rel(lam, t_warm);
            let mut pah = 0.0;
            for (c, sig, amp) in pah_bands {
                pah += amp * (-0.5 * ((lam - c) / sig).powi(2)).exp();
            }
            let ref_val = cold + warm + 0.075 * cold_peak * pah;
            let opt_val = dust_cache.eval(lam);
            let rel = (opt_val - ref_val).abs() / ref_val.abs().max(1.0e-30);
            assert!(
                rel <= 1.0e-12,
                "DustShapeCache parity drift at lam={lam}: opt={opt_val} ref={ref_val} rel={rel}"
            );
        }

        // Verify InclinationSlabCache parity against direct powf(1.5) formula
        let slab = InclinationSlabCache::new(67.5, 0.4);
        let sin_i = 67.5_f64.to_radians().sin();
        let f_emb = (0.50 + 0.44 * sin_i * sin_i * (1.0 - 0.35 * 0.6)).clamp(0.45, 0.96);
        let mu = (1.0 - 0.5 * sin_i * sin_i).clamp(0.1, 1.0);
        for &(tau, alb, g) in &[(0.3, 0.6, 0.58), (2.5, 0.45, 0.4), (12.0, 0.1, 0.15)] {
            let (d_opt, s_opt) = slab.eval(tau, alb, g);
            let mixed = (1.0 - (-tau).exp()) / tau;
            let fg = (1.0 - f_emb) * (-0.18 * tau * (0.3 + 0.7 * sin_i * sin_i)).exp();
            let d_ref = (f_emb * mixed + fg).clamp(1e-6, 1.0);
            let hg = (1.0 - g * g) / (1.0 + g * g - 2.0 * g * mu).powf(1.5);
            let s_raw = alb
                * f_emb
                * (1.0 - (-tau).exp())
                * (-0.55 * tau * (1.0 - alb).max(0.05)).exp()
                * (0.14 * hg.clamp(0.4, 2.4));
            let s_ref = s_raw.clamp(0.0, (1.0 - d_ref).max(0.0) * 0.85);
            assert!((d_opt - d_ref).abs() / d_ref.max(1e-30) <= 1.0e-12);
            assert!((s_opt - s_ref).abs() / s_ref.max(1e-30) <= 1.0e-12);
        }

        // Verify far-IR dust_optics normalization (lam > 15 um) matches exact (0.55 / 15.0)^1.62
        let k15_ref = (0.55_f64 / 15.0).powf(1.62);
        for &lam in &[15.0001_f64, 24.0, 100.0, 870.0] {
            let opt = dust_optics(lam, "themis", beta);
            let k_ref = (k15_ref * (15.0 / lam).powf(beta)).max(1e-7);
            let rel = (opt.k_ext - k_ref).abs() / k_ref.max(1e-30);
            assert!(
                rel <= 1.0e-12,
                "dust_optics far-IR parity drift at lam={lam}: opt={} ref={k_ref} rel={rel}",
                opt.k_ext
            );
        }
    }
}
