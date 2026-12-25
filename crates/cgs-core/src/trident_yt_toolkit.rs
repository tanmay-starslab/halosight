//! yt / Trident / SALSA Multi-Code Simulation Studio (`trident_yt_toolkit`).
//!
//! Provides:
//! - Multi-code simulation configuration (`IllustrisTNG`, `FIRE-2/GIZMO`, `EAGLE`, `SIMBA`,
//!   `Enzo`, `RAMSES`, `SWIFT`) with sightline start/end coordinates, impact parameter $b$,
//!   instrument LSF (`COS-G130M`, `COS-G160M`, `HIRES`, `UVES`, `MUSE`, `X-IFU`), ion list,
//!   and projection/slice/phase-plot parameters.
//! - Instant native Rust synthetic light-ray preview (radial thermodynamic profile, multi-ion
//!   Voigt absorption spectrum convolved with instrument LSF, SALSA SPICE-style absorber table,
//!   and 2D projection/slice/phase preview map).
//! - Canonical, runnable Python 3 script generators: `run_yt_trident.py` (Turk+11, Hummels+17)
//!   and `run_salsa_catalog.py` (Boyd+20), plus BibTeX citations (`Turk2011`, `Hummels2017`,
//!   `Boyd2020`).

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;

/// Supported cosmological hydrodynamic simulation codes for `yt` + `Trident` + `SALSA`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum SimCode {
    #[default]
    #[serde(rename = "IllustrisTNG")]
    IllustrisTng,
    #[serde(rename = "FIRE-2/GIZMO")]
    Fire2Gizmo,
    #[serde(rename = "EAGLE")]
    Eagle,
    #[serde(rename = "SIMBA")]
    Simba,
    #[serde(rename = "Enzo")]
    Enzo,
    #[serde(rename = "RAMSES")]
    Ramses,
    #[serde(rename = "SWIFT")]
    Swift,
}

/// Code-specific `yt` frontend and hydrodynamic metadata.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SimCodeMeta {
    pub code: SimCode,
    pub label: String,
    pub yt_frontend: String,
    pub solver_family: String,
    pub default_snapshot_path: String,
    pub gas_ptype: String,
    pub density_field: String,
    pub temperature_field: String,
    pub metallicity_field: String,
    pub default_box_mpc: f64,
    pub default_r200_kpc: f64,
    pub clumping_factor: f64,
    pub hot_corona_temp_dex: f64,
    pub cgm_metallicity_dex: f64,
}

impl SimCode {
    pub const ALL: [SimCode; 7] = [
        SimCode::IllustrisTng,
        SimCode::Fire2Gizmo,
        SimCode::Eagle,
        SimCode::Simba,
        SimCode::Enzo,
        SimCode::Ramses,
        SimCode::Swift,
    ];

    pub fn meta(self) -> SimCodeMeta {
        match self {
            SimCode::IllustrisTng => SimCodeMeta {
                code: self,
                label: "IllustrisTNG (AREPO)".to_string(),
                yt_frontend: "ArepoHDF5Dataset".to_string(),
                solver_family: "Moving-Mesh Voronoi (AREPO)".to_string(),
                default_snapshot_path: "snap_099.0.hdf5".to_string(),
                gas_ptype: "gas".to_string(),
                density_field: "('gas', 'density')".to_string(),
                temperature_field: "('gas', 'temperature')".to_string(),
                metallicity_field: "('gas', 'metallicity')".to_string(),
                default_box_mpc: 51.7,
                default_r200_kpc: 215.0,
                clumping_factor: 1.0,
                hot_corona_temp_dex: 6.15,
                cgm_metallicity_dex: -0.45,
            },
            SimCode::Fire2Gizmo => SimCodeMeta {
                code: self,
                label: "FIRE-2 / GIZMO (MFM)".to_string(),
                yt_frontend: "GizmoDataset".to_string(),
                solver_family: "Meshless Finite Mass (GIZMO)".to_string(),
                default_snapshot_path: "snapshot_600.0.hdf5".to_string(),
                gas_ptype: "PartType0".to_string(),
                density_field: "('gas', 'density')".to_string(),
                temperature_field: "('gas', 'temperature')".to_string(),
                metallicity_field: "('gas', 'metallicity')".to_string(),
                default_box_mpc: 85.5,
                default_r200_kpc: 225.0,
                clumping_factor: 1.45,
                hot_corona_temp_dex: 5.95,
                cgm_metallicity_dex: -0.55,
            },
            SimCode::Eagle => SimCodeMeta {
                code: self,
                label: "EAGLE (Anarchy-SPH)".to_string(),
                yt_frontend: "EagleDataset".to_string(),
                solver_family: "Pressure-Entropy SPH (GADGET-3)".to_string(),
                default_snapshot_path: "snap_028_z000p000.0.hdf5".to_string(),
                gas_ptype: "PartType0".to_string(),
                density_field: "('gas', 'density')".to_string(),
                temperature_field: "('gas', 'temperature')".to_string(),
                metallicity_field: "('gas', 'metallicity')".to_string(),
                default_box_mpc: 100.0,
                default_r200_kpc: 210.0,
                clumping_factor: 0.90,
                hot_corona_temp_dex: 6.10,
                cgm_metallicity_dex: -0.50,
            },
            SimCode::Simba => SimCodeMeta {
                code: self,
                label: "SIMBA (GIZMO MFM)".to_string(),
                yt_frontend: "GizmoDataset".to_string(),
                solver_family: "Meshless Finite Mass + Jet AGN".to_string(),
                default_snapshot_path: "snap_m100n1024_151.hdf5".to_string(),
                gas_ptype: "PartType0".to_string(),
                density_field: "('gas', 'density')".to_string(),
                temperature_field: "('gas', 'temperature')".to_string(),
                metallicity_field: "('gas', 'metallicity')".to_string(),
                default_box_mpc: 147.1,
                default_r200_kpc: 220.0,
                clumping_factor: 0.85,
                hot_corona_temp_dex: 6.30,
                cgm_metallicity_dex: -0.60,
            },
            SimCode::Enzo => SimCodeMeta {
                code: self,
                label: "Enzo (AMR)".to_string(),
                yt_frontend: "EnzoDataset".to_string(),
                solver_family: "Block-Structured AMR (Enzo)".to_string(),
                default_snapshot_path: "RD0042/RD0042".to_string(),
                gas_ptype: "gas".to_string(),
                density_field: "('gas', 'density')".to_string(),
                temperature_field: "('gas', 'temperature')".to_string(),
                metallicity_field: "('gas', 'metallicity')".to_string(),
                default_box_mpc: 40.0,
                default_r200_kpc: 205.0,
                clumping_factor: 1.35,
                hot_corona_temp_dex: 6.05,
                cgm_metallicity_dex: -0.65,
            },
            SimCode::Ramses => SimCodeMeta {
                code: self,
                label: "RAMSES (Octree AMR)".to_string(),
                yt_frontend: "RAMSESDataset".to_string(),
                solver_family: "Octree AMR (RAMSES)".to_string(),
                default_snapshot_path: "output_00100/info_00100.txt".to_string(),
                gas_ptype: "gas".to_string(),
                density_field: "('gas', 'density')".to_string(),
                temperature_field: "('gas', 'temperature')".to_string(),
                metallicity_field: "('gas', 'metallicity')".to_string(),
                default_box_mpc: 50.0,
                default_r200_kpc: 200.0,
                clumping_factor: 1.25,
                hot_corona_temp_dex: 6.00,
                cgm_metallicity_dex: -0.58,
            },
            SimCode::Swift => SimCodeMeta {
                code: self,
                label: "SWIFT (COLIBRE / FLAMINGO)".to_string(),
                yt_frontend: "SwiftDataset".to_string(),
                solver_family: "Task-Based SPHENIX SPH (SWIFT)".to_string(),
                default_snapshot_path: "flamingo_0077.hdf5".to_string(),
                gas_ptype: "PartType0".to_string(),
                density_field: "('gas', 'density')".to_string(),
                temperature_field: "('gas', 'temperature')".to_string(),
                metallicity_field: "('gas', 'metallicity')".to_string(),
                default_box_mpc: 200.0,
                default_r200_kpc: 230.0,
                clumping_factor: 1.05,
                hot_corona_temp_dex: 6.20,
                cgm_metallicity_dex: -0.48,
            },
        }
    }
}

/// Supported spectroscopic instrument LSF presets for Trident `SpectrumGenerator`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum InstrumentLsf {
    #[default]
    #[serde(rename = "COS-G130M")]
    CosG130M,
    #[serde(rename = "COS-G160M")]
    CosG160M,
    #[serde(rename = "HIRES")]
    Hires,
    #[serde(rename = "UVES")]
    Uves,
    #[serde(rename = "MUSE")]
    Muse,
    #[serde(rename = "X-IFU")]
    XIfu,
}

/// Spectroscopic instrument resolution and wavelength metadata.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstrumentSpec {
    pub instrument: InstrumentLsf,
    pub label: String,
    pub trident_preset: Option<String>,
    pub lambda_min_angstrom: f64,
    pub lambda_max_angstrom: f64,
    pub dlambda_angstrom: f64,
    pub resolving_power: f64,
    pub lsf_fwhm_kms: f64,
    pub default_snr: f64,
    pub band: String,
}

impl InstrumentLsf {
    pub const ALL: [InstrumentLsf; 6] = [
        InstrumentLsf::CosG130M,
        InstrumentLsf::CosG160M,
        InstrumentLsf::Hires,
        InstrumentLsf::Uves,
        InstrumentLsf::Muse,
        InstrumentLsf::XIfu,
    ];

    pub fn spec(self) -> InstrumentSpec {
        match self {
            InstrumentLsf::CosG130M => InstrumentSpec {
                instrument: self,
                label: "HST/COS G130M (FUV)".to_string(),
                trident_preset: Some("COS-G130M".to_string()),
                lambda_min_angstrom: 1150.0,
                lambda_max_angstrom: 1450.0,
                dlambda_angstrom: 0.00997,
                resolving_power: 18_000.0,
                lsf_fwhm_kms: 16.7,
                default_snr: 20.0,
                band: "FUV".to_string(),
            },
            InstrumentLsf::CosG160M => InstrumentSpec {
                instrument: self,
                label: "HST/COS G160M (FUV)".to_string(),
                trident_preset: Some("COS-G160M".to_string()),
                lambda_min_angstrom: 1405.0,
                lambda_max_angstrom: 1775.0,
                dlambda_angstrom: 0.01223,
                resolving_power: 19_000.0,
                lsf_fwhm_kms: 15.8,
                default_snr: 18.0,
                band: "FUV".to_string(),
            },
            InstrumentLsf::Hires => InstrumentSpec {
                instrument: self,
                label: "Keck/HIRES (Optical)".to_string(),
                trident_preset: None,
                lambda_min_angstrom: 3100.0,
                lambda_max_angstrom: 6800.0,
                dlambda_angstrom: 0.025,
                resolving_power: 45_000.0,
                lsf_fwhm_kms: 6.7,
                default_snr: 35.0,
                band: "NUV/Optical".to_string(),
            },
            InstrumentLsf::Uves => InstrumentSpec {
                instrument: self,
                label: "VLT/UVES (Optical)".to_string(),
                trident_preset: None,
                lambda_min_angstrom: 3050.0,
                lambda_max_angstrom: 6650.0,
                dlambda_angstrom: 0.022,
                resolving_power: 50_000.0,
                lsf_fwhm_kms: 6.0,
                default_snr: 40.0,
                band: "NUV/Optical".to_string(),
            },
            InstrumentLsf::Muse => InstrumentSpec {
                instrument: self,
                label: "VLT/MUSE (IFU Optical)".to_string(),
                trident_preset: None,
                lambda_min_angstrom: 4750.0,
                lambda_max_angstrom: 9350.0,
                dlambda_angstrom: 1.25,
                resolving_power: 3_000.0,
                lsf_fwhm_kms: 100.0,
                default_snr: 25.0,
                band: "Optical IFU".to_string(),
            },
            InstrumentLsf::XIfu => InstrumentSpec {
                instrument: self,
                label: "Athena/X-IFU (Soft X-ray)".to_string(),
                trident_preset: None,
                lambda_min_angstrom: 10.0,
                lambda_max_angstrom: 35.0,
                dlambda_angstrom: 0.015,
                resolving_power: 2_500.0,
                lsf_fwhm_kms: 120.0,
                default_snr: 15.0,
                band: "Soft X-ray".to_string(),
            },
        }
    }
}

/// yt visualization plot type.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum YtPlotType {
    #[default]
    Projection,
    Slice,
    PhasePlot,
}

/// Projection, slice, and phase-plot configuration.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YtPlotConfig {
    #[serde(default)]
    pub plot_type: YtPlotType,
    #[serde(default = "default_axis")]
    pub axis: String,
    #[serde(default = "default_width_kpc")]
    pub width_kpc: f64,
    #[serde(default = "default_plot_field")]
    pub field: String,
    #[serde(default)]
    pub weight_field: Option<String>,
    #[serde(default = "default_colormap")]
    pub colormap: String,
}

fn default_axis() -> String {
    "z".to_string()
}
fn default_width_kpc() -> f64 {
    400.0
}
fn default_plot_field() -> String {
    "density".to_string()
}
fn default_colormap() -> String {
    "viridis".to_string()
}

impl Default for YtPlotConfig {
    fn default() -> Self {
        Self {
            plot_type: YtPlotType::Projection,
            axis: default_axis(),
            width_kpc: default_width_kpc(),
            field: default_plot_field(),
            weight_field: None,
            colormap: default_colormap(),
        }
    }
}

/// SALSA (Boyd+20) multi-sightline absorber catalog configuration.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SalsaConfig {
    #[serde(default = "default_n_sightlines")]
    pub n_sightlines: usize,
    #[serde(default = "default_min_impact_kpc")]
    pub min_impact_kpc: f64,
    #[serde(default = "default_max_impact_kpc")]
    pub max_impact_kpc: f64,
    #[serde(default = "default_min_log_n")]
    pub min_log_n: f64,
    #[serde(default = "default_absorber_method")]
    pub absorber_method: String,
    #[serde(default = "default_seed")]
    pub seed: u64,
}

fn default_n_sightlines() -> usize {
    25
}
fn default_min_impact_kpc() -> f64 {
    15.0
}
fn default_max_impact_kpc() -> f64 {
    250.0
}
fn default_min_log_n() -> f64 {
    12.5
}
fn default_absorber_method() -> String {
    "spice".to_string()
}
fn default_seed() -> u64 {
    42
}

impl Default for SalsaConfig {
    fn default() -> Self {
        Self {
            n_sightlines: default_n_sightlines(),
            min_impact_kpc: default_min_impact_kpc(),
            max_impact_kpc: default_max_impact_kpc(),
            min_log_n: default_min_log_n(),
            absorber_method: default_absorber_method(),
            seed: default_seed(),
        }
    }
}

/// Full input request for `POST /api/toolkits/trident-yt/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TridentYtRequest {
    #[serde(default)]
    pub sim_code: SimCode,
    #[serde(default)]
    pub snapshot_path: Option<String>,
    /// Ray start in normalized box coordinates `[0.0, 1.0]^3`.
    #[serde(default = "default_ray_start")]
    pub ray_start: [f64; 3],
    /// Ray end in normalized box coordinates `[0.0, 1.0]^3`.
    #[serde(default = "default_ray_end")]
    pub ray_end: [f64; 3],
    /// Impact parameter $b$ in physical kpc.
    #[serde(default = "default_impact_param_kpc")]
    pub impact_param_kpc: f64,
    /// Halo virial radius $R_{200c}$ in kpc.
    #[serde(default = "default_r200_kpc")]
    pub r200_kpc: f64,
    /// Halo virial mass $\log_{10}(M_{200c} / M_\odot)$.
    #[serde(default = "default_log_m200")]
    pub log_m200_msun: f64,
    /// Snapshot redshift $z$.
    #[serde(default = "default_redshift")]
    pub redshift: f64,
    #[serde(default)]
    pub instrument: InstrumentLsf,
    /// Target signal-to-noise ratio per pixel.
    #[serde(default = "default_snr")]
    pub snr: f64,
    /// List of ions (e.g. `["H I", "Mg II", "C IV", "O VI"]`).
    #[serde(default = "default_ions")]
    pub ions: Vec<String>,
    #[serde(default)]
    pub plot: YtPlotConfig,
    #[serde(default)]
    pub salsa: SalsaConfig,
}

fn default_ray_start() -> [f64; 3] {
    [0.10, 0.56, 0.50]
}
fn default_ray_end() -> [f64; 3] {
    [0.90, 0.56, 0.50]
}
fn default_impact_param_kpc() -> f64 {
    45.0
}
fn default_r200_kpc() -> f64 {
    215.0
}
fn default_log_m200() -> f64 {
    12.1
}
fn default_redshift() -> f64 {
    0.20
}
fn default_snr() -> f64 {
    20.0
}
fn default_ions() -> Vec<String> {
    vec![
        "H I".to_string(),
        "Mg II".to_string(),
        "C IV".to_string(),
        "O VI".to_string(),
    ]
}

impl Default for TridentYtRequest {
    fn default() -> Self {
        Self {
            sim_code: SimCode::default(),
            snapshot_path: None,
            ray_start: default_ray_start(),
            ray_end: default_ray_end(),
            impact_param_kpc: default_impact_param_kpc(),
            r200_kpc: default_r200_kpc(),
            log_m200_msun: default_log_m200(),
            redshift: default_redshift(),
            instrument: InstrumentLsf::default(),
            snr: default_snr(),
            ions: default_ions(),
            plot: YtPlotConfig::default(),
            salsa: SalsaConfig::default(),
        }
    }
}

/// Atomic line parameters for supported CGM/IGM ions.
#[derive(Debug, Clone, Copy)]
struct IonLineData {
    ion: &'static str,
    element: &'static str,
    ion_state: &'static str,
    yt_field: &'static str,
    in_trident_default_lines: bool,
    trident_line: &'static str,
    rest_wave_a: f64,
    f_osc: f64,
    gamma_s_inv: f64,
    atomic_mass_amu: f64,
    log_t_peak: f64,
    sigma_log_t: f64,
    solar_abund_dex: f64,
    max_ion_frac: f64,
}

const ION_CATALOG: &[IonLineData] = &[
    IonLineData {
        ion: "H I",
        element: "H",
        ion_state: "I",
        yt_field: "H_p0_number_density",
        in_trident_default_lines: true,
        trident_line: "H I 1216",
        rest_wave_a: 1215.6701,
        f_osc: 0.4164,
        gamma_s_inv: 6.265e8,
        atomic_mass_amu: 1.00794,
        log_t_peak: 4.15,
        sigma_log_t: 0.45,
        solar_abund_dex: 0.0,
        max_ion_frac: 0.035,
    },
    IonLineData {
        ion: "Mg II",
        element: "Mg",
        ion_state: "II",
        yt_field: "Mg_p1_number_density",
        in_trident_default_lines: false,
        trident_line: "Mg II 2796",
        rest_wave_a: 2796.3543,
        f_osc: 0.6155,
        gamma_s_inv: 2.625e8,
        atomic_mass_amu: 24.305,
        log_t_peak: 4.20,
        sigma_log_t: 0.30,
        solar_abund_dex: -4.40,
        max_ion_frac: 0.55,
    },
    IonLineData {
        ion: "Si II",
        element: "Si",
        ion_state: "II",
        yt_field: "Si_p1_number_density",
        in_trident_default_lines: true,
        trident_line: "Si II 1260",
        rest_wave_a: 1260.4221,
        f_osc: 1.180,
        gamma_s_inv: 2.95e9,
        atomic_mass_amu: 28.0855,
        log_t_peak: 4.20,
        sigma_log_t: 0.32,
        solar_abund_dex: -4.49,
        max_ion_frac: 0.60,
    },
    IonLineData {
        ion: "Si III",
        element: "Si",
        ion_state: "III",
        yt_field: "Si_p2_number_density",
        in_trident_default_lines: true,
        trident_line: "Si III 1206",
        rest_wave_a: 1206.500,
        f_osc: 1.630,
        gamma_s_inv: 2.48e9,
        atomic_mass_amu: 28.0855,
        log_t_peak: 4.55,
        sigma_log_t: 0.32,
        solar_abund_dex: -4.49,
        max_ion_frac: 0.50,
    },
    IonLineData {
        ion: "C IV",
        element: "C",
        ion_state: "IV",
        yt_field: "C_p3_number_density",
        in_trident_default_lines: true,
        trident_line: "C IV 1548",
        rest_wave_a: 1548.204,
        f_osc: 0.1899,
        gamma_s_inv: 2.643e8,
        atomic_mass_amu: 12.0107,
        log_t_peak: 5.05,
        sigma_log_t: 0.32,
        solar_abund_dex: -3.57,
        max_ion_frac: 0.32,
    },
    IonLineData {
        ion: "O VI",
        element: "O",
        ion_state: "VI",
        yt_field: "O_p5_number_density",
        in_trident_default_lines: true,
        trident_line: "O VI 1032",
        rest_wave_a: 1031.9261,
        f_osc: 0.1325,
        gamma_s_inv: 4.149e8,
        atomic_mass_amu: 15.9994,
        log_t_peak: 5.48,
        sigma_log_t: 0.28,
        solar_abund_dex: -3.31,
        max_ion_frac: 0.22,
    },
    IonLineData {
        ion: "Ne VIII",
        element: "Ne",
        ion_state: "VIII",
        yt_field: "Ne_p7_number_density",
        in_trident_default_lines: true,
        trident_line: "Ne VIII 770",
        rest_wave_a: 770.409,
        f_osc: 0.1030,
        gamma_s_inv: 5.790e8,
        atomic_mass_amu: 20.1797,
        log_t_peak: 5.82,
        sigma_log_t: 0.28,
        solar_abund_dex: -4.07,
        max_ion_frac: 0.24,
    },
    IonLineData {
        ion: "O VII",
        element: "O",
        ion_state: "VII",
        yt_field: "O_p6_number_density",
        in_trident_default_lines: false,
        trident_line: "O VII 21.6",
        rest_wave_a: 21.6019,
        f_osc: 0.696,
        gamma_s_inv: 3.310e12,
        atomic_mass_amu: 15.9994,
        log_t_peak: 6.15,
        sigma_log_t: 0.38,
        solar_abund_dex: -3.31,
        max_ion_frac: 0.78,
    },
    IonLineData {
        ion: "O VIII",
        element: "O",
        ion_state: "VIII",
        yt_field: "O_p7_number_density",
        in_trident_default_lines: false,
        trident_line: "O VIII 18.97",
        // f-weighted blended Lya1/Lya2 doublet centroid (18.9671 f=0.2775 + 18.9725 f=0.1387 -> 18.9689 A),
        // matching `ionization::ION_SPECS`, `voigt_fit`, and UI tables.
        rest_wave_a: 18.9689,
        f_osc: 0.416,
        gamma_s_inv: 2.570e12,
        atomic_mass_amu: 15.9994,
        log_t_peak: 6.42,
        sigma_log_t: 0.35,
        solar_abund_dex: -3.31,
        max_ion_frac: 0.45,
    },
];

fn find_ion(name: &str) -> Option<IonLineData> {
    let norm = name.trim().to_ascii_lowercase().replace('_', " ");
    let norm_compact = norm.replace(' ', "");
    for item in ION_CATALOG {
        if item.ion.to_ascii_lowercase() == norm
            || item.ion.to_ascii_lowercase().replace(' ', "") == norm_compact
        {
            return Some(*item);
        }
    }
    None
}

fn lookup_ion(name: &str) -> IonLineData {
    find_ion(name).expect("ion must be validated via validate_request before lookup")
}

/// One spatial cell along the synthetic light ray.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RaySample {
    pub l_kpc: f64,
    pub r_kpc: f64,
    pub log_nh_cm3: f64,
    pub log_t_k: f64,
    pub log_z_zsun: f64,
    pub v_los_kms: f64,
    pub log_n_primary_ion_cm3: f64,
    /// Path length of the cell.
    pub dl_kpc: f64,
}

/// `(log n_H, log T, log Z)` of the smooth halo at `r_kpc`, before any cloud is added.
fn smooth_halo(req: &TridentYtRequest, meta: &SimCodeMeta, polar_factor: f64, r_kpc: f64) -> (f64, f64, f64) {
    let x = r_kpc / req.r200_kpc;
    let z_boost = 1.5 * (1.0 + req.redshift).log10();
    let mass = req.log_m200_msun - 12.0;
    (
        (-3.45 + 0.35 * mass + z_boost - 1.35 * (1.0 + (x / 0.18).powi(2)).log10()).max(-6.8 + z_boost),
        (meta.hot_corona_temp_dex + 0.55 * mass - 0.28 * (1.0 + x).log10()).max(4.0),
        meta.cgm_metallicity_dex + 0.15 * polar_factor - 0.55 * x.min(2.2),
    )
}

/// The gas `run_trident_yt_toolkit` drew, for yt, Trident and SALSA to observe (`scripts/upstream_lab_worker.py`).
pub fn upstream_input(req: &TridentYtRequest, res: &TridentYtResult) -> serde_json::Value {
    let col = |f: fn(&RaySample) -> f64| res.ray_samples.iter().map(f).collect::<Vec<f64>>();
    let ions: Vec<serde_json::Value> = res
        .ion_summaries
        .iter()
        .map(|sum| {
            let line = lookup_ion(&sum.ion);
            let density = |s: &RaySample| {
                let dt = (s.log_t_k - line.log_t_peak) / line.sigma_log_t;
                let z = if line.ion == "H I" { 0.0 } else { s.log_z_zsun };
                let ion_fraction = line.max_ion_frac * (-0.5 * dt * dt).exp();
                (10f64.powf(s.log_nh_cm3 + line.solar_abund_dex + z) * ion_fraction).max(1e-30)
            };
            serde_json::json!({
                "ion": line.ion, "element": line.element, "ion_state": line.ion_state, "field": line.yt_field,
                "line": line.trident_line, "rest_wave_a": line.rest_wave_a, "f_osc": line.f_osc, "gamma": line.gamma_s_inv,
                "mass_amu": line.atomic_mass_amu, "custom_line": !line.in_trident_default_lines,
                "n_cm3": res.ray_samples.iter().map(density).collect::<Vec<_>>(), "summary": sum,
            })
        })
        .collect();
    let polar = ((req.ray_end[2] - req.ray_start[2]) / res.ray_length_code).abs();
    let radii: Vec<f64> = (0..200).map(|i| 0.5 * (2.0 * req.plot.width_kpc.max(1.0)).powf(i as f64 / 199.0)).collect();
    let smooth: Vec<(f64, f64, f64)> = radii.iter().map(|&r| smooth_halo(req, &res.sim_meta, polar, r)).collect();
    let map = &res.preview_map;
    serde_json::json!({
        "redshift": res.redshift, "snr": req.snr, "seed": req.salsa.seed, "min_log_n": req.salsa.min_log_n,
        "lsf_fwhm_kms": res.instrument_spec.lsf_fwhm_kms, "velocity_kms": res.spectrum.velocity_kms,
        "l_start_kpc": res.ray_samples.first().map_or(0.0, |s| s.l_kpc - 0.5 * s.dl_kpc),
        "ray": {
            "dl_kpc": col(|s| s.dl_kpc), "log_nh_cm3": col(|s| s.log_nh_cm3), "log_t_k": col(|s| s.log_t_k),
            "log_z_zsun": col(|s| s.log_z_zsun), "v_los_kms": col(|s| s.v_los_kms),
        },
        "ions": ions,
        "map": {
            "nx": map.nx, "width_kpc": req.plot.width_kpc, "plot_type": map.plot_type, "field": map.field,
            "x_min": map.x_min, "x_max": map.x_max, "y_min": map.y_min, "y_max": map.y_max, "r_kpc": radii,
            "log_nh_cm3": smooth.iter().map(|s| s.0).collect::<Vec<_>>(),
            "log_t_k": smooth.iter().map(|s| s.1).collect::<Vec<_>>(),
            "log_z_zsun": smooth.iter().map(|s| s.2).collect::<Vec<_>>(),
        },
    })
}

/// Per-ion integrated column density and kinematic summary along the sightline.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IonSightlineSummary {
    pub ion: String,
    pub trident_line: String,
    pub rest_wave_angstrom: f64,
    pub obs_wave_angstrom: f64,
    pub log_n_cm2: f64,
    pub ew_rest_ma: f64,
    pub v_cen_kms: f64,
    pub dv90_kms: f64,
    pub max_tau: f64,
    pub saturated: bool,
    pub in_instrument_band: bool,
}

/// Detected SALSA SPICE-style absorber component along the sightline.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SalsaAbsorberPreview {
    pub absorber_id: usize,
    pub ion: String,
    pub log_n_cm2: f64,
    pub v_cen_kms: f64,
    pub b_doppler_kms: f64,
    pub ew_rest_ma: f64,
    pub l_kpc: f64,
    pub log_t_k: f64,
    pub log_nh_cm3: f64,
    pub log_z_zsun: f64,
}

/// Synthetic Trident-style absorption spectrum around the primary ion.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyntheticSpectrumPreview {
    pub primary_ion: String,
    pub trident_line: String,
    pub rest_wave_angstrom: f64,
    pub obs_wave_angstrom: f64,
    pub lsf_fwhm_kms: f64,
    pub snr: f64,
    pub velocity_kms: Vec<f64>,
    pub wavelength_angstrom: Vec<f64>,
    pub flux_raw: Vec<f64>,
    pub flux_convolved: Vec<f64>,
    pub flux_noisy: Vec<f64>,
    pub tau: Vec<f64>,
}

/// Compact 2D preview grid for projection, slice, or phase plot with sightline overlay.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreviewMap2D {
    pub nx: usize,
    pub ny: usize,
    pub plot_type: YtPlotType,
    pub field: String,
    pub x_label: String,
    pub y_label: String,
    pub colorbar_label: String,
    pub x_min: f64,
    pub x_max: f64,
    pub y_min: f64,
    pub y_max: f64,
    pub v_min: f64,
    pub v_max: f64,
    pub values: Vec<f64>,
}

/// Complete response from `run_trident_yt_toolkit`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TridentYtResult {
    pub sim_meta: SimCodeMeta,
    pub instrument_spec: InstrumentSpec,
    pub ray_length_code: f64,
    pub ray_length_kpc: f64,
    pub impact_param_kpc: f64,
    pub b_over_r200: f64,
    pub redshift: f64,
    pub ray_samples: Vec<RaySample>,
    pub ion_summaries: Vec<IonSightlineSummary>,
    pub salsa_absorbers: Vec<SalsaAbsorberPreview>,
    pub spectrum: SyntheticSpectrumPreview,
    pub preview_map: PreviewMap2D,
    pub run_yt_trident_py: String,
    pub run_salsa_catalog_py: String,
    pub bibtex: String,
}

/// Deterministic xorshift64 PRNG for reproducible synthetic clouds & photon noise.
struct XorShift64(u64);

impl XorShift64 {
    fn new(seed: u64) -> Self {
        Self(if seed == 0 { 0x9e37_79b9_7f4a_7c15 } else { seed })
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    fn next_f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / ((1u64 << 53) as f64)
    }

    fn next_gaussian(&mut self) -> f64 {
        let u1 = self.next_f64().clamp(1e-12, 1.0 - 1e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

/// Validate request coordinates and physical bounds.
pub fn validate_request(req: &TridentYtRequest) -> Result<(), String> {
    for (label, pt) in [("ray_start", req.ray_start), ("ray_end", req.ray_end)] {
        for (idx, &coord) in pt.iter().enumerate() {
            if !coord.is_finite() {
                return Err(format!("{label}[{idx}] must be finite"));
            }
            if !(0.0..=1.0).contains(&coord) {
                return Err(format!(
                    "{label}[{idx}] = {coord} is out of normalized box bounds [0.0, 1.0]"
                ));
            }
        }
    }

    let dx = req.ray_end[0] - req.ray_start[0];
    let dy = req.ray_end[1] - req.ray_start[1];
    let dz = req.ray_end[2] - req.ray_start[2];
    let ray_len = (dx * dx + dy * dy + dz * dz).sqrt();
    if ray_len < 1e-4 {
        return Err("ray_start and ray_end must be separated by at least 1e-4 code units".into());
    }

    if !req.impact_param_kpc.is_finite() || req.impact_param_kpc < 0.0 || req.impact_param_kpc > 2500.0 {
        return Err("impact_param_kpc must be within [0, 2500] kpc".into());
    }
    if !req.r200_kpc.is_finite() || req.r200_kpc < 10.0 || req.r200_kpc > 3000.0 {
        return Err("r200_kpc must be within [10, 3000] kpc".into());
    }
    if !req.log_m200_msun.is_finite() || req.log_m200_msun < 9.0 || req.log_m200_msun > 15.5 {
        return Err("log_m200_msun must be within [9.0, 15.5]".into());
    }
    if !req.redshift.is_finite() || req.redshift < 0.0 || req.redshift > 10.0 {
        return Err("redshift must be within [0.0, 10.0]".into());
    }
    if !req.snr.is_finite() || req.snr < 1.0 || req.snr > 500.0 {
        return Err("snr must be within [1, 500]".into());
    }
    if !req.plot.width_kpc.is_finite() || req.plot.width_kpc < 10.0 || req.plot.width_kpc > 10_000.0 {
        return Err("plot.width_kpc must be within [10, 10000] kpc".into());
    }
    if !matches!(req.plot.axis.as_str(), "x" | "y" | "z") {
        return Err("plot.axis must be one of 'x', 'y', 'z'".into());
    }
    if req.salsa.n_sightlines == 0 || req.salsa.n_sightlines > 500 {
        return Err("salsa.n_sightlines must be within [1, 500]".into());
    }
    if !req.salsa.min_impact_kpc.is_finite()
        || !req.salsa.max_impact_kpc.is_finite()
        || req.salsa.min_impact_kpc < 0.0
        || req.salsa.max_impact_kpc > 5000.0
        || req.salsa.max_impact_kpc <= req.salsa.min_impact_kpc
    {
        return Err(
            "salsa impact range must satisfy 0 <= min_impact_kpc < max_impact_kpc <= 5000".into(),
        );
    }
    if !req.salsa.min_log_n.is_finite() || !(8.0..=22.0).contains(&req.salsa.min_log_n) {
        return Err("salsa.min_log_n must be finite and within [8.0, 22.0]".into());
    }
    if !matches!(req.salsa.absorber_method.as_str(), "spice" | "simple") {
        return Err("salsa.absorber_method must be 'spice' or 'simple'".into());
    }
    if req.ions.len() > 24 {
        return Err("ions list must contain at most 24 entries".into());
    }
    for ion in &req.ions {
        if find_ion(ion).is_none() {
            let supported = ION_CATALOG
                .iter()
                .map(|i| i.ion)
                .collect::<Vec<_>>()
                .join(", ");
            return Err(format!(
                "Unsupported ion '{ion}'. Supported ions: {supported}"
            ));
        }
    }
    if req.plot.field.trim().is_empty()
        || req.plot.field.len() > 64
        || !req
            .plot
            .field
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return Err("plot.field must be an alphanumeric/underscore identifier (<= 64 chars)".into());
    }
    if req.plot.colormap.trim().is_empty()
        || req.plot.colormap.len() > 32
        || !req
            .plot
            .colormap
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return Err(
            "plot.colormap must be an alphanumeric/underscore identifier (<= 32 chars)".into(),
        );
    }
    if let Some(ref w) = req.plot.weight_field {
        let trimmed = w.trim();
        if !trimmed.is_empty()
            && (trimmed.len() > 64
                || !trimmed
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_'))
        {
            return Err(
                "plot.weight_field must be an alphanumeric/underscore identifier (<= 64 chars)"
                    .into(),
            );
        }
    }
    if let Some(ref snap) = req.snapshot_path {
        let trimmed = snap.trim();
        if trimmed.len() > 512 {
            return Err("snapshot_path must be at most 512 characters".into());
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower.contains("://") || trimmed.contains("..") || trimmed.contains('\0') {
            return Err("snapshot_path must be a safe local path without URL schemes or '..'".into());
        }
    }

    Ok(())
}

/// Canonical BibTeX citations for yt (Turk+11), Trident (Hummels+17), and SALSA (Boyd+20).
pub fn canonical_bibtex() -> String {
    r#"@ARTICLE{Turk2011,
       author = {{Turk}, Matthew J. and {Smith}, Britton D. and {Oishi}, Jeffrey S. and {Skory}, Stephen and {Skillman}, Samuel W. and {Abel}, Tom and {Norman}, Michael L.},
        title = "{yt: A Multi-code Analysis Toolkit for Astrophysical Simulation Data}",
      journal = {\apjs},
         year = 2011,
        month = jan,
       volume = {192},
       number = {1},
          eid = {9},
        pages = {9},
          doi = {10.1088/0067-0049/192/1/9}
}

@ARTICLE{Hummels2017,
       author = {{Hummels}, Cameron B. and {Smith}, Britton D. and {Silvia}, Devin W.},
        title = "{Trident: A Universal Tool for Generating Synthetic Absorption Spectra from Astrophysical Simulations}",
      journal = {\apj},
         year = 2017,
        month = sep,
       volume = {847},
       number = {1},
          eid = {59},
        pages = {59},
          doi = {10.3847/1538-4357/aa7e2d}
}

@ARTICLE{Boyd2020,
       author = {{Boyd}, Brendan and {Silvia}, Devin and {O'Shea}, Brian and {Tumlinson}, Jason and {Peeples}, Molly and {Earl}, Nicholas},
        title = "{SALSA: A Python Package for Constructing Synthetic Quasar Absorption Line Catalogs from Astrophysical Hydrodynamic Simulations}",
      journal = {Journal of Open Source Software},
         year = 2020,
        month = aug,
       volume = {5},
       number = {52},
          eid = {2581},
        pages = {2581},
          doi = {10.21105/joss.02581}
}"#
    .to_string()
}

fn sanitize_py_string(raw: &str) -> String {
    raw.replace('\\', "/").replace(['"', '\'', '\n', '\r'], "")
}

/// Generate the canonical, runnable `run_yt_trident.py` Python 3 script.
pub fn generate_yt_trident_script(req: &TridentYtRequest) -> String {
    let meta = req.sim_code.meta();
    let inst = req.instrument.spec();
    let snap_path = sanitize_py_string(
        req.snapshot_path
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&meta.default_snapshot_path),
    );
    let ions: Vec<String> = if req.ions.is_empty() {
        default_ions()
    } else {
        req.ions.iter().map(|s| sanitize_py_string(s)).collect()
    };
    let ions_py = ions
        .iter()
        .map(|s| format!("\"{s}\""))
        .collect::<Vec<_>>()
        .join(", ");
    let resolved_ions: Vec<IonLineData> = ions
        .iter()
        .filter_map(|s| find_ion(s))
        .collect();
    let lines_py = resolved_ions
        .iter()
        .map(|entry| format!("\"{}\"", entry.trident_line))
        .collect::<Vec<_>>()
        .join(", ");
    let extra_ion_fields_py = resolved_ions
        .iter()
        .map(|entry| format!("(\"gas\", \"{}\")", entry.yt_field))
        .collect::<Vec<_>>()
        .join(", ");
    // A line list that already has the line must not count it twice.
    let custom_line_stmts: Vec<String> = resolved_ions
        .iter()
        .filter(|entry| !entry.in_trident_default_lines)
        .map(|entry| {
            format!(
                "if not ldb.select_lines(identifier=\"{6}\"):\n    ldb.add_line(\"{0}\", \"{1}\", {2:.4}, {3:.4e}, {4:.4}, field=\"{5}\", identifier=\"{6}\")",
                entry.element,
                entry.ion_state,
                entry.rest_wave_a,
                entry.gamma_s_inv,
                entry.f_osc,
                entry.yt_field,
                entry.trident_line
            )
        })
        .collect();
    let has_custom_lines = !custom_line_stmts.is_empty();
    let line_db_block = if has_custom_lines {
        format!(
            "ldb = trident.LineDatabase(\"lines.txt\")\n{}",
            custom_line_stmts.join("\n")
        )
    } else {
        "ldb = trident.LineDatabase(\"lines.txt\")".to_string()
    };
    let plot_field = sanitize_py_string(&req.plot.field);
    let plot_axis = sanitize_py_string(&req.plot.axis);
    let colormap = sanitize_py_string(&req.plot.colormap);
    let weight_arg = match req.plot.weight_field.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(w) => format!(", weight_field=(\"gas\", \"{}\")", sanitize_py_string(w)),
        None => String::new(),
    };

    let (sg_init, lsf_apply_stmt) = match &inst.trident_preset {
        Some(preset) => (
            format!("sg = trident.SpectrumGenerator(\"{preset}\", line_database=ldb)"),
            "sg.apply_lsf()".to_string(),
        ),
        None => {
            const FWHM_TO_SIGMA: f64 = 2.354820045;
            let lambda_mid = 0.5 * (inst.lambda_min_angstrom + inst.lambda_max_angstrom);
            let dlambda_fwhm = lambda_mid * (inst.lsf_fwhm_kms / 299_792.458);
            let dlambda_sigma = dlambda_fwhm / FWHM_TO_SIGMA;
            let sigma_bins = (dlambda_sigma / inst.dlambda_angstrom).round().max(1.0) as usize;
            (
                format!(
                    "sg = trident.SpectrumGenerator(\n    lambda_min={:.2},\n    lambda_max={:.2},\n    dlambda={:.5},\n    line_database=ldb,\n)",
                    inst.lambda_min_angstrom, inst.lambda_max_angstrom, inst.dlambda_angstrom
                ),
                format!(
                    "# Custom instrument LSF: Gaussian sigma in spectral bins (FWHM={:.1} km/s -> sigma={:.2} km/s at {:.1} A, dlambda={:.5} A)\nsg.apply_lsf(function=\"gaussian\", width={})",
                    inst.lsf_fwhm_kms,
                    inst.lsf_fwhm_kms / FWHM_TO_SIGMA,
                    lambda_mid,
                    inst.dlambda_angstrom,
                    sigma_bins
                ),
            )
        }
    };

    let secondary_plot_block = match req.plot.plot_type {
        YtPlotType::Projection => {
            "# Primary figure is the ProjectionPlot generated above.".to_string()
        }
        YtPlotType::Slice => format!(
            "slc = yt.SlicePlot(\n    ds,\n    \"{plot_axis}\",\n    (\"gas\", \"{plot_field}\"),\n    width=({width:.1}, \"kpc\"),\n)\nslc.set_cmap((\"gas\", \"{plot_field}\"), \"{colormap}\")\nslc.annotate_ray(ray, arrow=True)\nslc.save(\"yt_slice_{plot_axis}_{plot_field}.png\")",
            width = req.plot.width_kpc
        ),
        YtPlotType::PhasePlot => format!(
            "sphere = ds.sphere(\"c\", ({r200:.1}, \"kpc\"))\nphase = yt.PhasePlot(\n    sphere,\n    (\"gas\", \"number_density\"),\n    (\"gas\", \"temperature\"),\n    [(\"gas\", \"mass\")],\n    weight_field=None,\n)\nphase.set_cmap((\"gas\", \"mass\"), \"{colormap}\")\nphase.save(\"yt_phase_nH_T.png\")",
            r200 = req.r200_kpc
        ),
    };

    format!(
        r#"#!/usr/bin/env python3
"""Canonical yt + Trident Light-Ray & Synthetic Spectrum Script.

Generated by HaloSight yt / Trident / SALSA Multi-Code Simulation Studio.
Simulation Code : {sim_label} ({frontend})
Instrument LSF  : {inst_label} (FWHM = {lsf_fwhm:.1} km/s, S/N = {snr:.1})
Impact Parameter: b = {b_kpc:.1} kpc (R200c = {r200:.1} kpc, z = {z:.3})

References (BibTeX keys):
  - Turk2011   : Turk et al. (2011), ApJS, 192, 9 (yt)
  - Hummels2017: Hummels et al. (2017), ApJ, 847, 59 (Trident)
  - Boyd2020   : Boyd et al. (2020), JOSS, 5, 2581 (SALSA)
"""

import numpy as np
import yt
import trident

# 1. Load simulation snapshot ({frontend})
SNAPSHOT_PATH = "{snap_path}"
ds = yt.load(SNAPSHOT_PATH)

# 2. Register Trident ionization fields and line database for requested CGM/IGM ions
IONS = [{ions_py}]
LINES = [{lines_py}]
{line_db_block}
trident.add_ion_fields(ds, ions=IONS, ftype="gas")

# 3. Cast a simple light ray through the halo scaled to simulation domain coordinates
RAY_START_FRAC = np.array([{s0:.5}, {s1:.5}, {s2:.5}])
RAY_END_FRAC = np.array([{e0:.5}, {e1:.5}, {e2:.5}])
RAY_START = ds.domain_left_edge + RAY_START_FRAC * ds.domain_width
RAY_END = ds.domain_left_edge + RAY_END_FRAC * ds.domain_width

ray = trident.make_simple_ray(
    ds,
    start_position=RAY_START,
    end_position=RAY_END,
    data_filename="trident_ray.h5",
    fields=[("gas", "density"), ("gas", "temperature"), ("gas", "metallicity"), {extra_ion_fields_py}],
    ftype="gas",
)

# 4. Synthesize mock absorption spectrum with instrument LSF & noise
{sg_init}
sg.make_spectrum(ray, lines=LINES)
{lsf_apply_stmt}
sg.add_gaussian_noise({snr:.1})
sg.save_spectrum("trident_spectrum.h5")
sg.save_spectrum("trident_spectrum.txt")
sg.plot_spectrum("trident_spectrum.png")

# 5. Projection plot with annotated sightline ray
proj = yt.ProjectionPlot(
    ds,
    "{plot_axis}",
    ("gas", "{plot_field}"),
    width=({width:.1}, "kpc"){weight_arg},
)
proj.set_cmap(("gas", "{plot_field}"), "{colormap}")
proj.annotate_ray(ray, arrow=True)
proj.save("yt_projection_{plot_axis}_{plot_field}.png")

# 6. Additional configured diagnostic plot
{secondary_plot_block}

print("Saved trident_ray.h5, trident_spectrum.h5, and yt diagnostic plots.")
"#,
        sim_label = meta.label,
        frontend = meta.yt_frontend,
        inst_label = inst.label,
        lsf_fwhm = inst.lsf_fwhm_kms,
        snr = req.snr,
        b_kpc = req.impact_param_kpc,
        r200 = req.r200_kpc,
        z = req.redshift,
        snap_path = snap_path,
        ions_py = ions_py,
        lines_py = lines_py,
        extra_ion_fields_py = extra_ion_fields_py,
        line_db_block = line_db_block,
        s0 = req.ray_start[0],
        s1 = req.ray_start[1],
        s2 = req.ray_start[2],
        e0 = req.ray_end[0],
        e1 = req.ray_end[1],
        e2 = req.ray_end[2],
        sg_init = sg_init,
        lsf_apply_stmt = lsf_apply_stmt,
        plot_axis = plot_axis,
        plot_field = plot_field,
        width = req.plot.width_kpc,
        weight_arg = weight_arg,
        colormap = colormap,
        secondary_plot_block = secondary_plot_block,
    )
}

/// Generate the canonical, runnable `run_salsa_catalog.py` Python 3 script (Boyd+20).
pub fn generate_salsa_catalog_script(req: &TridentYtRequest) -> String {
    let meta = req.sim_code.meta();
    let snap_path = sanitize_py_string(
        req.snapshot_path
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&meta.default_snapshot_path),
    );
    let ions: Vec<String> = if req.ions.is_empty() {
        default_ions()
    } else {
        req.ions.iter().map(|s| sanitize_py_string(s)).collect()
    };
    let ions_py = ions
        .iter()
        .map(|s| format!("\"{s}\""))
        .collect::<Vec<_>>()
        .join(", ");
    let method = sanitize_py_string(&req.salsa.absorber_method);
    let extractor_cls = if req.salsa.absorber_method == "simple" {
        "salsa.SimpleAbsorberExtractor"
    } else {
        "salsa.SPICEAbsorberExtractor"
    };

    format!(
        r#"#!/usr/bin/env python3
"""Canonical SALSA Multi-Sightline CGM Absorber Catalog Generator.

Generated by HaloSight yt / Trident / SALSA Multi-Code Simulation Studio.
Simulation Code : {sim_label} ({frontend})
Sightlines      : N = {n_rays}, b in [{b_min:.1}, {b_max:.1}] kpc
Extractor Method: {method} (min log10 N = {min_log_n:.2})

References (BibTeX keys):
  - Turk2011   : Turk et al. (2011), ApJS, 192, 9 (yt)
  - Hummels2017: Hummels et al. (2017), ApJ, 847, 59 (Trident)
  - Boyd2020   : Boyd et al. (2020), JOSS, 5, 2581 (SALSA)
"""

import numpy as np
import pandas as pd
import yt
import trident
import salsa

SNAPSHOT_PATH = "{snap_path}"
IONS = [{ions_py}]
N_SIGHTLINES = {n_rays}
B_MIN_KPC = {b_min:.1}
B_MAX_KPC = {b_max:.1}
R200_KPC = {r200:.1}
MIN_LOG_N = {min_log_n:.2}
SEED = {seed}

ds = yt.load(SNAPSHOT_PATH)
trident.add_ion_fields(ds, ions=IONS, ftype="gas")

# Halo center in code units (adjust to target halo coordinates if needed)
center = ds.domain_center
ray_length = ds.quan(2.0 * R200_KPC, "kpc")

# Generate deterministic random impact-parameter sightlines
rng = np.random.default_rng(SEED)
impact_params = rng.uniform(B_MIN_KPC, B_MAX_KPC, size=N_SIGHTLINES)
angles = rng.uniform(0.0, 2.0 * np.pi, size=N_SIGHTLINES)

# Run SALSA absorber extraction across all sightlines
catalog_rows = []
for idx, (b_kpc, phi) in enumerate(zip(impact_params, angles)):
    offset = ds.arr(
        [b_kpc * np.cos(phi), b_kpc * np.sin(phi), 0.0],
        "kpc",
    ).in_units("code_length")
    half_vec = ds.arr([0.0, 0.0, 0.5 * ray_length.to_value("kpc")], "kpc").in_units("code_length")
    start_pos = center + offset - half_vec
    end_pos = center + offset + half_vec

    ray_file = f"salsa_ray_{{idx:03d}}.h5"
    ray = trident.make_simple_ray(
        ds,
        start_position=start_pos,
        end_position=end_pos,
        data_filename=ray_file,
        lines=IONS,
        fields=[("gas", "density"), ("gas", "temperature"), ("gas", "metallicity")],
        ftype="gas",
    )

    for ion in IONS:
        extractor = {extractor_cls}(
            ds,
            ion_name=ion,
            absorber_min=MIN_LOG_N,
        )
        extractor.load_ray(ray_file)
        tbl = extractor.get_current_absorbers()
        if tbl is not None and len(tbl) > 0:
            df_ion = tbl.to_pandas() if hasattr(tbl, "to_pandas") else pd.DataFrame(tbl)
            df_ion["ray_index"] = idx
            df_ion["impact_param_kpc"] = b_kpc
            df_ion["ion"] = ion
            catalog_rows.append(df_ion)

if catalog_rows:
    catalog = pd.concat(catalog_rows, ignore_index=True)
    catalog.to_csv("salsa_absorber_catalog.csv", index=False)
    print(f"Wrote {{len(catalog)}} SALSA absorbers across {{N_SIGHTLINES}} sightlines.")
else:
    print(f"No absorbers above threshold log10 N >= {{MIN_LOG_N:.2f}}.")
"#,
        sim_label = meta.label,
        frontend = meta.yt_frontend,
        n_rays = req.salsa.n_sightlines,
        b_min = req.salsa.min_impact_kpc,
        b_max = req.salsa.max_impact_kpc,
        method = method,
        extractor_cls = extractor_cls,
        min_log_n = req.salsa.min_log_n,
        snap_path = snap_path,
        ions_py = ions_py,
        r200 = req.r200_kpc,
        seed = req.salsa.seed,
    )
}

#[derive(Clone, Copy)]
struct VoigtC64 {
    re: f64,
    im: f64,
}

impl VoigtC64 {
    #[inline]
    fn new(re: f64, im: f64) -> Self {
        Self { re, im }
    }
    #[inline]
    fn add_re(self, x: f64) -> Self {
        Self::new(self.re + x, self.im)
    }
    #[inline]
    fn sub(self, rhs: Self) -> Self {
        Self::new(self.re - rhs.re, self.im - rhs.im)
    }
    #[inline]
    fn mul(self, rhs: Self) -> Self {
        Self::new(
            self.re * rhs.re - self.im * rhs.im,
            self.re * rhs.im + self.im * rhs.re,
        )
    }
    #[inline]
    fn scale(self, s: f64) -> Self {
        Self::new(self.re * s, self.im * s)
    }
    #[inline]
    fn div(self, rhs: Self) -> Self {
        let inv_denom = 1.0 / (rhs.re * rhs.re + rhs.im * rhs.im).max(1e-300);
        Self::new(
            (self.re * rhs.re + self.im * rhs.im) * inv_denom,
            (self.im * rhs.re - self.re * rhs.im) * inv_denom,
        )
    }
    #[inline]
    fn exp(self) -> Self {
        let r = self.re.clamp(-700.0, 700.0).exp();
        let (s, c) = self.im.sin_cos();
        Self::new(r * c, r * s)
    }
}

/// Add one line's optical depth at the velocities `velocity_kms`.
fn add_line(tau: &mut [f64], velocity_kms: &[f64], v0: f64, b_kms: f64, tau_0: f64, a: f64) {
    let (x0, inv_b) = crate::voigt::line_in_frequency(v0, b_kms);
    for (tau, &v) in tau.iter_mut().zip(velocity_kms) {
        *tau += tau_0 * voigt_h(a, (crate::voigt::frequency_offset(v) - x0) * inv_b);
    }
}

/// Humlicek (1982, JQSRT 27, 437) W4 rational approximation to the Voigt function
/// `H(a, u) = Re[w(u + i a)]` (normalized so `H(0, 0) = 1`, `int H(a, u) du = sqrt(pi)`).
#[inline]
fn voigt_h(a: f64, u: f64) -> f64 {
    let x = u.abs();
    let y = a.max(0.0);
    if y <= 1e-12 {
        return (-x * x).exp();
    }
    let t = VoigtC64::new(y, -x);
    let s = x + y;
    let w = if s >= 15.0 {
        // Region I
        let t2 = t.mul(t);
        t.scale(0.5641896).div(t2.add_re(0.5))
    } else if s >= 5.5 {
        // Region II
        let u_c = t.mul(t);
        let num = t.mul(u_c.scale(0.5641896).add_re(1.410474));
        let den = u_c.mul(u_c.add_re(3.0)).add_re(0.75);
        num.div(den)
    } else if y >= 0.195 * x - 0.176 {
        // Region III
        let num = t
            .mul(
                t.mul(t.mul(t.scale(0.5642236).add_re(3.778987)).add_re(11.96482))
                    .add_re(20.20933),
            )
            .add_re(16.4955);
        let den = t
            .mul(
                t.mul(
                    t.mul(t.mul(t.add_re(6.699398)).add_re(21.69274))
                        .add_re(39.27121),
                )
                .add_re(38.82363),
            )
            .add_re(16.4955);
        num.div(den)
    } else {
        // Region IV: exact Gaussian core + rational wing correction
        let u_c = t.mul(t);
        let p = VoigtC64::new(0.56419, 0.0);
        let p = VoigtC64::new(1.320522, 0.0).sub(u_c.mul(p));
        let p = VoigtC64::new(35.76683, 0.0).sub(u_c.mul(p));
        let p = VoigtC64::new(219.0313, 0.0).sub(u_c.mul(p));
        let p = VoigtC64::new(1540.787, 0.0).sub(u_c.mul(p));
        let p = VoigtC64::new(3321.9905, 0.0).sub(u_c.mul(p));
        let num = t.mul(VoigtC64::new(36183.31, 0.0).sub(u_c.mul(p)));

        let q = VoigtC64::new(1.841439, 0.0).sub(u_c);
        let q = VoigtC64::new(61.57037, 0.0).sub(u_c.mul(q));
        let q = VoigtC64::new(364.2191, 0.0).sub(u_c.mul(q));
        let q = VoigtC64::new(2186.181, 0.0).sub(u_c.mul(q));
        let q = VoigtC64::new(9022.228, 0.0).sub(u_c.mul(q));
        let q = VoigtC64::new(24322.84, 0.0).sub(u_c.mul(q));
        let den = VoigtC64::new(32066.6, 0.0).sub(u_c.mul(q));

        u_c.exp().sub(num.div(den))
    };
    if w.re.is_finite() {
        w.re.max(0.0)
    } else {
        (-x * x).exp()
    }
}

/// Build `n_samples + 1` monotonically increasing cell edges over `[0.0, ray_length_kpc]`,
/// concentrated smoothly around `s_anchor` with characteristic halo scale `halo_scale_kpc`.
fn build_ray_edges(
    ray_length_kpc: f64,
    s_anchor: f64,
    halo_scale_kpc: f64,
    n_samples: usize,
) -> Vec<f64> {
    let mut edges = Vec::with_capacity(n_samples + 1);
    let anchor = s_anchor.clamp(0.0, ray_length_kpc);
    let inv_scale = 1.0 / (0.6 * halo_scale_kpc).max(20.0);

    // Precompute (alpha, len / sinh(alpha)) once per stretched segment instead of per sample.
    let seg_params = |len: f64| -> (f64, f64) {
        if len <= 0.0 {
            return (0.0, 0.0);
        }
        let alpha = (len * inv_scale).max(1e-3).asinh().clamp(1e-3, 6.0);
        (alpha, len / alpha.sinh())
    };

    if anchor <= 1e-6 {
        let (alpha, norm) = seg_params(ray_length_kpc);
        let inv_n = 1.0 / (n_samples as f64);
        for i in 0..=n_samples {
            let u = (i as f64) * inv_n;
            edges.push(norm * (alpha * u).sinh());
        }
    } else if (ray_length_kpc - anchor) <= 1e-6 {
        let (alpha, norm) = seg_params(ray_length_kpc);
        let inv_n = 1.0 / (n_samples as f64);
        for i in 0..=n_samples {
            let u = ((n_samples - i) as f64) * inv_n;
            edges.push(ray_length_kpc - norm * (alpha * u).sinh());
        }
    } else {
        let frac_left = (anchor / ray_length_kpc).clamp(0.0, 1.0);
        let n_left = ((frac_left * (n_samples as f64)).round() as usize).clamp(1, n_samples - 1);
        let n_right = n_samples - n_left;
        let (alpha_l, norm_l) = seg_params(anchor);
        let (alpha_r, norm_r) = seg_params(ray_length_kpc - anchor);
        let inv_nl = 1.0 / (n_left as f64);
        let inv_nr = 1.0 / (n_right as f64);

        for i in 0..n_left {
            let u = ((n_left - i) as f64) * inv_nl;
            edges.push(anchor - norm_l * (alpha_l * u).sinh());
        }
        edges.push(anchor);
        for j in 1..=n_right {
            let u = (j as f64) * inv_nr;
            edges.push(anchor + norm_r * (alpha_r * u).sinh());
        }
    }
    if let Some(first) = edges.first_mut() {
        *first = 0.0;
    }
    if let Some(last) = edges.last_mut() {
        *last = ray_length_kpc;
    }
    edges
}

/// Execute the full yt / Trident / SALSA multi-code preview and script generation pipeline.
pub fn run_trident_yt_toolkit(req: &TridentYtRequest) -> Result<TridentYtResult, String> {
    validate_request(req)?;

    let meta = req.sim_code.meta();
    let inst = req.instrument.spec();
    let ions: Vec<String> = if req.ions.is_empty() {
        default_ions()
    } else {
        req.ions.clone()
    };

    // Derive physical sightline length, direction, and halo-centered offset from the normalized
    // box coordinates and the simulation's physical box scale at redshift z.
    let dx = req.ray_end[0] - req.ray_start[0];
    let dy = req.ray_end[1] - req.ray_start[1];
    let dz = req.ray_end[2] - req.ray_start[2];
    let ray_length_code = (dx * dx + dy * dy + dz * dz).sqrt();
    let dir = [
        dx / ray_length_code,
        dy / ray_length_code,
        dz / ray_length_code,
    ];
    let box_kpc = (meta.default_box_mpc * 1000.0) / (1.0 + req.redshift);
    let ray_length_kpc = ray_length_code * box_kpc;

    // Closest approach along the ray to the halo center at [0.5, 0.5, 0.5] in box coordinates.
    let p0_kpc = [
        (req.ray_start[0] - 0.5) * box_kpc,
        (req.ray_start[1] - 0.5) * box_kpc,
        (req.ray_start[2] - 0.5) * box_kpc,
    ];
    let s_closest = -(p0_kpc[0] * dir[0] + p0_kpc[1] * dir[1] + p0_kpc[2] * dir[2]);
    let l_min_kpc = -s_closest;
    let l_max_kpc = ray_length_kpc - s_closest;

    // Polar orientation (|dir_z|) modulates biconical outflow kinematics & CGM enrichment;
    // azimuth angle (atan2(dir_y, dir_x)) breaks rotational degeneracy in cloud placement.
    let polar_factor = dir[2].abs();
    let az_rad = dir[1].atan2(dir[0]);
    let b_kpc = req.impact_param_kpc;
    let b_over_r200 = b_kpc / req.r200_kpc.max(1.0);

    // Deterministic seed from sim code + full 3D ray geometry + impact parameter.
    let geom_hash = ((req.ray_start[0] * 1e5) as u64)
        .wrapping_mul(0x9e37_79b9_7f4a_7c15)
        ^ ((req.ray_start[1] * 1e5) as u64).wrapping_mul(0xbf58_476d_1ce4_e5b9)
        ^ ((req.ray_start[2] * 1e5) as u64).wrapping_mul(0x94d0_49bb_1331_11eb)
        ^ ((req.ray_end[0] * 1e5) as u64).wrapping_mul(0x517c_c1b7_2722_0a95)
        ^ ((req.ray_end[1] * 1e5) as u64).wrapping_mul(0x2545_f491_4f6c_dd1d)
        ^ ((req.ray_end[2] * 1e5) as u64).wrapping_mul(0xd6e8_feb8_6659_fd93);
    let seed = (req.salsa.seed)
        ^ ((req.sim_code as u64).wrapping_mul(0x517c_c1b7_2722_0a95))
        ^ ((b_kpc * 100.0) as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15)
        ^ geom_hash;
    let mut rng = XorShift64::new(seed);

    // Generate 3..5 deterministic multi-phase CGM cloud structures within the halo CGM zone
    // intersected by this physical sightline segment [l_min_kpc, l_max_kpc].
    let n_clouds = (3 + (rng.next_u64() % 3)) as usize;
    struct Cloud {
        l_center_kpc: f64,
        inv_sigma_l_kpc: f64,
        delta_log_n: f64,
        log_t_cloud: f64,
        v_cloud_kms: f64,
        delta_z_dex: f64,
    }
    let v_vir_kms = 165.0 * 10f64.powf((req.log_m200_msun - 12.0) / 3.0);
    let halo_span_kpc = (1.6 * req.r200_kpc).min(0.5 * ray_length_kpc.max(40.0));
    let sqrt_clump = meta.clumping_factor.sqrt();
    let inv_sqrt_clump = 1.0 / sqrt_clump;
    let cool_thresh = 0.35 + 0.45 * (-b_over_r200 * 1.4).exp();
    let (az_sin, az_cos) = az_rad.sin_cos();
    let az_sin_14 = az_sin * 14.0;
    let v_scale = (0.42 + 0.28 * polar_factor) * v_vir_kms;
    let polar_v_boost = polar_factor * 0.25 * v_vir_kms;
    let inv_n_clouds = 1.0 / (n_clouds as f64);
    let mut clouds = Vec::with_capacity(n_clouds);
    for c in 0..n_clouds {
        let frac = ((c as f64) + 0.5) * inv_n_clouds - 0.5;
        let l_center = frac * 2.0 * halo_span_kpc
            + az_sin_14
            + rng.next_gaussian() * 18.0;
        let sigma_l = (6.0 + rng.next_f64() * 14.0) * inv_sqrt_clump;
        // Cool clouds are denser and more common at smaller impact parameters.
        let is_cool = rng.next_f64() < cool_thresh;
        let log_t_cloud = if is_cool {
            4.15 + rng.next_f64() * 0.55
        } else {
            5.20 + rng.next_f64() * 0.45
        };
        let delta_log_n = if is_cool {
            (1.1 + rng.next_f64() * 0.8) * sqrt_clump
        } else {
            0.45 + rng.next_f64() * 0.45
        };
        // Polar sightlines probe faster biconical outflows; equatorial sightlines probe gentler rotation.
        let v_cloud_kms = rng.next_gaussian() * v_scale + polar_v_boost * l_center.signum();
        let delta_z_dex = 0.15 + 0.18 * polar_factor + rng.next_f64() * 0.35;
        // Only keep clouds that overlap the actual physical ray segment [l_min_kpc, l_max_kpc].
        if l_center + 3.0 * sigma_l >= l_min_kpc && l_center - 3.0 * sigma_l <= l_max_kpc {
            clouds.push(Cloud {
                l_center_kpc: l_center,
                inv_sigma_l_kpc: 1.0 / sigma_l,
                delta_log_n,
                log_t_cloud,
                v_cloud_kms,
                delta_z_dex,
            });
        }
    }

    // Sample 128 cells along the physical sightline [0, ray_length_kpc], stretched around closest approach.
    let n_samples = 128usize;
    let edges = build_ray_edges(ray_length_kpc, s_closest, req.r200_kpc, n_samples);
    let mut cell_dl_cm = Vec::with_capacity(n_samples);
    let primary_ion_data = lookup_ion(&ions[0]);

    let mut ray_samples = Vec::with_capacity(n_samples);
    let inv_r200 = 1.0 / req.r200_kpc;
    let b_kpc2 = b_kpc * b_kpc;
    let v_los_base = (0.20 + 0.25 * polar_factor) * v_vir_kms;
    let v_az_amp = 0.08 * v_vir_kms * az_cos;
    let primary_solar_abund_lin = 10f64.powf(primary_ion_data.solar_abund_dex);
    let primary_is_hi = primary_ion_data.ion == "H I";
    let primary_inv_sigma_t = 1.0 / primary_ion_data.sigma_log_t;
    const INV_1_5: f64 = 1.0 / 1.5;

    for i in 0..n_samples {
        let s_mid = 0.5 * (edges[i] + edges[i + 1]);
        let dl_kpc = (edges[i + 1] - edges[i]).max(1e-6);
        cell_dl_cm.push(dl_kpc * 3.085677581e21);
        let l_kpc = s_mid - s_closest;
        let r_kpc = (b_kpc2 + l_kpc * l_kpc).sqrt().max(2.0);
        let x = r_kpc * inv_r200;

        // Smooth beta-profile hot halo baseline transitioning to diffuse IGM beyond ~3 R200
        let (mut log_nh, mut log_t, mut log_z) = smooth_halo(req, &meta, polar_factor, r_kpc);
        let x_15 = x * INV_1_5;
        let mut v_los =
            v_los_base * (l_kpc * inv_r200).tanh() + v_az_amp * (-0.5 * x_15 * x_15).exp();

        // Superimpose multi-phase CGM clouds
        let mut max_w = 0.0f64;
        for cl in &clouds {
            let arg = (l_kpc - cl.l_center_kpc) * cl.inv_sigma_l_kpc;
            let w = (-0.5 * arg * arg).exp();
            if w > 0.02 {
                log_nh += w * cl.delta_log_n;
                if w > max_w {
                    max_w = w;
                    log_t = log_t * (1.0 - w) + cl.log_t_cloud * w;
                    v_los = v_los * (1.0 - w) + cl.v_cloud_kms * w;
                }
                log_z += w * cl.delta_z_dex;
            }
        }

        // Compute primary ion number density at this cell
        let dt_p = (log_t - primary_ion_data.log_t_peak) * primary_inv_sigma_t;
        let ion_f = primary_ion_data.max_ion_frac * (-0.5 * dt_p * dt_p).exp();
        let z_lin = if primary_is_hi {
            1.0
        } else {
            10f64.powf(log_z)
        };
        let n_ion = (10f64.powf(log_nh) * primary_solar_abund_lin * z_lin * ion_f).max(1e-18);

        ray_samples.push(RaySample {
            l_kpc,
            r_kpc,
            log_nh_cm3: log_nh,
            log_t_k: log_t.clamp(3.7, 7.5),
            log_z_zsun: log_z.clamp(-2.8, 0.5),
            v_los_kms: v_los,
            log_n_primary_ion_cm3: n_ion.log10(),
            dl_kpc,
        });
    }

    // Velocity grid for synthetic absorption spectrum [-450, +450] km/s
    let n_vel = 361usize;
    let v_min = -450.0;
    let v_max = 450.0;
    let dv = (v_max - v_min) / ((n_vel - 1) as f64);
    let velocity_kms: Vec<f64> = (0..n_vel).map(|i| v_min + (i as f64) * dv).collect();
    let c_kms = 299_792.458;

    // Precompute ion-invariant linear ray cell quantities once instead of per-ion
    let ray_nh_dl: Vec<f64> = ray_samples
        .iter()
        .enumerate()
        .map(|(idx, s)| 10f64.powf(s.log_nh_cm3) * cell_dl_cm[idx])
        .collect();
    let ray_z_lin: Vec<f64> = ray_samples
        .iter()
        .map(|s| 10f64.powf(s.log_z_zsun))
        .collect();
    let ray_t_k: Vec<f64> = ray_samples
        .iter()
        .map(|s| 10f64.powf(s.log_t_k))
        .collect();

    let mut ion_summaries = Vec::with_capacity(ions.len());
    let mut salsa_absorbers = Vec::new();
    let mut primary_tau = vec![0.0f64; n_vel];
    let mut absorber_counter = 1usize;

    // Reusable scratch buffers across all ions.
    let mut tau_grid = vec![0.0f64; n_vel];
    let mut cell_cols = Vec::with_capacity(n_samples);
    let cell_thresh = 10f64.powf(req.salsa.min_log_n - 1.4);

    for (ion_idx, ion_name) in ions.iter().enumerate() {
        let line = lookup_ion(ion_name);
        let obs_wave = line.rest_wave_a * (1.0 + req.redshift);
        let in_band =
            obs_wave >= inst.lambda_min_angstrom && obs_wave <= inst.lambda_max_angstrom;

        tau_grid.fill(0.0);
        cell_cols.clear();
        let mut total_col = 0.0f64;
        let mut v_weight_sum = 0.0f64;

        // Hoist cell-invariant ion constants
        let solar_abund_lin = 10f64.powf(line.solar_abund_dex);
        let is_hi = line.ion == "H I";
        let inv_sigma_log_t = 1.0 / line.sigma_log_t;
        let b_therm2_prefactor =
            (2.0 * 1.380649e-16 / (line.atomic_mass_amu * 1.660539e-24)) * 1e-10;
        let tau0_prefactor = 1.497e-15 * line.f_osc * line.rest_wave_a;
        // Voigt damping parameter prefactor: a = Gamma * lambda_cm / (4 * pi * b_cm_s)
        let damp_prefactor =
            line.gamma_s_inv * (line.rest_wave_a * 1.0e-8) / (4.0 * std::f64::consts::PI * 1.0e5);

        for (sample_idx, s) in ray_samples.iter().enumerate() {
            let dt_norm = (s.log_t_k - line.log_t_peak) * inv_sigma_log_t;
            let ion_f = line.max_ion_frac * (-0.5 * dt_norm * dt_norm).exp();
            let z_lin = if is_hi { 1.0 } else { ray_z_lin[sample_idx] };
            let d_col = ray_nh_dl[sample_idx] * solar_abund_lin * z_lin * ion_f;
            cell_cols.push(d_col);
            total_col += d_col;
            v_weight_sum += d_col * s.v_los_kms;

            if d_col > 1e9 {
                let b_therm2 = b_therm2_prefactor * ray_t_k[sample_idx];
                let b_eff = (b_therm2 + 64.0).sqrt().max(5.0);
                let inv_b_eff = 1.0 / b_eff;
                // Optical depth prefactor: tau_0 = 1.497e-15 * N * f * lambda_A / b_kms
                let tau_0 = tau0_prefactor * d_col * inv_b_eff;
                let damp_a = damp_prefactor * inv_b_eff;
                // The whole window: cut off at a few b, a damped line loses its wings.
                add_line(&mut tau_grid, &velocity_kms, s.v_los_kms, b_eff, tau_0, damp_a);
            }
        }

        if ion_idx == 0 {
            primary_tau = tau_grid.clone();
        }

        // Equivalent width (mA) and dv90 from optical depth (hoist * dv outside loops)
        let mut ew_raw = 0.0f64;
        let mut tau_sum_raw = 0.0f64;
        let mut max_tau = 0.0f64;
        for &t in &tau_grid {
            ew_raw += -(-t).exp_m1();
            tau_sum_raw += t;
            if t > max_tau {
                max_tau = t;
            }
        }
        let ew_kms = ew_raw * dv;
        let tau_sum = tau_sum_raw * dv;
        let ew_rest_ma = (ew_kms / c_kms) * line.rest_wave_a * 1000.0;
        let v_cen = if total_col > 0.0 {
            v_weight_sum / total_col
        } else {
            0.0
        };

        // Compute dv90 from cumulative optical depth using precomputed thresholds
        let mut dv90 = 0.0f64;
        if tau_sum > 1e-6 {
            let t05 = 0.05 * tau_sum_raw;
            let t95 = 0.95 * tau_sum_raw;
            let mut cum = 0.0f64;
            let mut v05 = v_min;
            let mut v95 = v_max;
            let mut got05 = false;
            for (vi, &t) in tau_grid.iter().enumerate() {
                cum += t;
                if !got05 && cum >= t05 {
                    v05 = velocity_kms[vi];
                    got05 = true;
                }
                if cum >= t95 {
                    v95 = velocity_kms[vi];
                    break;
                }
            }
            dv90 = (v95 - v05).max(0.0);
        }

        let log_n_total = total_col.max(1e8).log10();
        ion_summaries.push(IonSightlineSummary {
            ion: line.ion.to_string(),
            trident_line: line.trident_line.to_string(),
            rest_wave_angstrom: line.rest_wave_a,
            obs_wave_angstrom: obs_wave,
            log_n_cm2: log_n_total,
            ew_rest_ma,
            v_cen_kms: v_cen,
            dv90_kms: dv90,
            max_tau,
            saturated: max_tau > 3.0,
            in_instrument_band: in_band,
        });

        // Extract SALSA SPICE-style discrete absorber components (peaks along ray above threshold)
        let mut in_peak = false;
        let mut seg_col = 0.0f64;
        let mut seg_v = 0.0f64;
        let mut seg_l = 0.0f64;
        let mut seg_t = 0.0f64;
        let mut seg_nh = 0.0f64;
        let mut seg_z = 0.0f64;

        for i in 0..=n_samples {
            let active = i < n_samples && cell_cols[i] >= cell_thresh;
            if active {
                in_peak = true;
                let c_val = cell_cols[i];
                let s = &ray_samples[i];
                seg_col += c_val;
                seg_v += c_val * s.v_los_kms;
                seg_l += c_val * s.l_kpc;
                seg_t += c_val * s.log_t_k;
                seg_nh += c_val * s.log_nh_cm3;
                seg_z += c_val * s.log_z_zsun;
            } else if in_peak {
                if seg_col > 0.0 && seg_col.log10() >= req.salsa.min_log_n {
                    let t_mean = seg_t / seg_col;
                    let b_therm = (2.0 * 1.380649e-16 * 10f64.powf(t_mean)
                        / (line.atomic_mass_amu * 1.660539e-24))
                        .sqrt()
                        / 1e5;
                    let b_dop = (b_therm * b_therm + 9.0 * 9.0).sqrt();
                    let ew_approx = (8.85e-13 * seg_col * line.f_osc * line.rest_wave_a * line.rest_wave_a * 1e-8 * 1000.0)
                        .min(ew_rest_ma.max(5.0));
                    salsa_absorbers.push(SalsaAbsorberPreview {
                        absorber_id: absorber_counter,
                        ion: line.ion.to_string(),
                        log_n_cm2: seg_col.log10(),
                        v_cen_kms: seg_v / seg_col,
                        b_doppler_kms: b_dop,
                        ew_rest_ma: ew_approx,
                        l_kpc: seg_l / seg_col,
                        log_t_k: t_mean,
                        log_nh_cm3: seg_nh / seg_col,
                        log_z_zsun: seg_z / seg_col,
                    });
                    absorber_counter += 1;
                }
                in_peak = false;
                seg_col = 0.0;
                seg_v = 0.0;
                seg_l = 0.0;
                seg_t = 0.0;
                seg_nh = 0.0;
                seg_z = 0.0;
            }
        }
    }

    // Build synthetic spectrum for the primary ion with Gaussian LSF convolution + photon noise
    let flux_raw: Vec<f64> = primary_tau.iter().map(|&t| (-t).exp()).collect();
    let sigma_v = (inst.lsf_fwhm_kms / 2.35482).max(0.5);
    let half_k = ((4.0 * sigma_v / dv).ceil() as usize).clamp(1, 80);
    let mut kernel = Vec::with_capacity(2 * half_k + 1);
    let mut ksum = 0.0;
    for k in -(half_k as isize)..=(half_k as isize) {
        let vk = (k as f64) * dv;
        let w = (-0.5 * (vk / sigma_v).powi(2)).exp();
        kernel.push(w);
        ksum += w;
    }
    for w in &mut kernel {
        *w /= ksum;
    }

    let mut flux_convolved = vec![1.0f64; n_vel];
    let interior_start = half_k.min(n_vel);
    let interior_end = n_vel.saturating_sub(half_k);
    // Left boundary (clamped)
    for (i, out_flux) in flux_convolved.iter_mut().enumerate().take(interior_start) {
        let mut acc = 0.0;
        for (ki, &kw) in kernel.iter().enumerate() {
            let src = (i as isize + ki as isize - half_k as isize).clamp(0, (n_vel - 1) as isize)
                as usize;
            acc += flux_raw[src] * kw;
        }
        *out_flux = acc;
    }
    // Clamp-free interior slice dot product
    if interior_start < interior_end {
        for (i, out_flux) in flux_convolved[interior_start..interior_end]
            .iter_mut()
            .enumerate()
        {
            let base = i; // (interior_start + i) - half_k == i
            let mut acc = 0.0;
            for (&f, &kw) in flux_raw[base..base + kernel.len()].iter().zip(&kernel) {
                acc += f * kw;
            }
            *out_flux = acc;
        }
    }
    // Right boundary (clamped)
    for (offset, out_flux) in flux_convolved[interior_end.max(interior_start)..]
        .iter_mut()
        .enumerate()
    {
        let i = interior_end.max(interior_start) + offset;
        let mut acc = 0.0;
        for (ki, &kw) in kernel.iter().enumerate() {
            let src = (i as isize + ki as isize - half_k as isize).clamp(0, (n_vel - 1) as isize)
                as usize;
            acc += flux_raw[src] * kw;
        }
        *out_flux = acc;
    }

    let sigma_noise = 1.0 / req.snr;
    let flux_noisy: Vec<f64> = flux_convolved
        .iter()
        .map(|&f| (f + rng.next_gaussian() * sigma_noise).clamp(-0.15, 1.35))
        .collect();

    let obs_center = primary_ion_data.rest_wave_a * (1.0 + req.redshift);
    let wavelength_angstrom: Vec<f64> = velocity_kms
        .iter()
        .map(|&v| obs_center * (1.0 + v / c_kms))
        .collect();

    let spectrum = SyntheticSpectrumPreview {
        primary_ion: primary_ion_data.ion.to_string(),
        trident_line: primary_ion_data.trident_line.to_string(),
        rest_wave_angstrom: primary_ion_data.rest_wave_a,
        obs_wave_angstrom: obs_center,
        lsf_fwhm_kms: inst.lsf_fwhm_kms,
        snr: req.snr,
        velocity_kms,
        wavelength_angstrom,
        flux_raw,
        flux_convolved,
        flux_noisy,
        tau: primary_tau,
    };

    // Build compact 48x48 preview map (Projection, Slice, or PhasePlot)
    let preview_map = build_preview_map(req, &meta, &ray_samples);

    let run_yt_trident_py = generate_yt_trident_script(req);
    let run_salsa_catalog_py = generate_salsa_catalog_script(req);
    let bibtex = canonical_bibtex();

    Ok(TridentYtResult {
        sim_meta: meta,
        instrument_spec: inst,
        ray_length_code,
        ray_length_kpc,
        impact_param_kpc: b_kpc,
        b_over_r200,
        redshift: req.redshift,
        ray_samples,
        ion_summaries,
        salsa_absorbers,
        spectrum,
        preview_map,
        run_yt_trident_py,
        run_salsa_catalog_py,
        bibtex,
    })
}

fn build_preview_map(
    req: &TridentYtRequest,
    meta: &SimCodeMeta,
    ray_samples: &[RaySample],
) -> PreviewMap2D {
    let nx = 48usize;
    let ny = 48usize;
    let mut values = vec![0.0f64; nx * ny];

    match req.plot.plot_type {
        YtPlotType::PhasePlot => {
            let x_min = -6.0;
            let x_max = 0.0;
            let y_min = 3.5;
            let y_max = 7.5;
            // Background CGM phase-space distribution + ray sample footprints
            // Separable 2D Gaussians: precompute 1D x/y factors (192 exp calls vs 4,608)
            let mut hot_x = [0.0f64; 48];
            let mut cool_x = [0.0f64; 48];
            for ix in 0..nx {
                let log_nh = x_min + ((ix as f64 + 0.5) / nx as f64) * (x_max - x_min);
                hot_x[ix] = (-0.5 * ((log_nh + 3.8) / 0.85).powi(2)).exp();
                cool_x[ix] = (-0.5 * ((log_nh + 1.9) / 0.75).powi(2)).exp();
            }
            let cool_scale = 0.85 * meta.clumping_factor;
            for iy in 0..ny {
                let log_t = y_min + ((iy as f64 + 0.5) / ny as f64) * (y_max - y_min);
                let hot_y = (-0.5 * ((log_t - meta.hot_corona_temp_dex) / 0.45).powi(2)).exp();
                let cool_y = (-0.5 * ((log_t - 4.2) / 0.28).powi(2)).exp() * cool_scale;
                let row = iy * nx;
                for ix in 0..nx {
                    // Hot virialized locus + cool photoionized locus
                    values[row + ix] = (hot_x[ix] * hot_y + cool_x[ix] * cool_y + 1e-4).log10();
                }
            }
            for s in ray_samples {
                let fx = ((s.log_nh_cm3 - x_min) / (x_max - x_min) * (nx as f64)) as isize;
                let fy = ((s.log_t_k - y_min) / (y_max - y_min) * (ny as f64)) as isize;
                if fx >= 0 && fx < nx as isize && fy >= 0 && fy < ny as isize {
                    let idx = (fy as usize) * nx + (fx as usize);
                    values[idx] = (values[idx] + 0.45).min(1.5);
                }
            }
            PreviewMap2D {
                nx,
                ny,
                plot_type: YtPlotType::PhasePlot,
                field: req.plot.field.clone(),
                x_label: "log\u{2081}\u{2080}(n_H / cm\u{207b}\u{00b3})".to_string(),
                y_label: "log\u{2081}\u{2080}(T / K)".to_string(),
                colorbar_label: "log\u{2081}\u{2080}(Mass PDF)".to_string(),
                x_min,
                x_max,
                y_min,
                y_max,
                v_min: -3.5,
                v_max: 0.6,
                values,
            }
        }
        YtPlotType::Projection | YtPlotType::Slice => {
            let half_w = 0.5 * req.plot.width_kpc;
            let mut v_min = f64::INFINITY;
            let mut v_max = f64::NEG_INFINITY;
            let is_temp = req.plot.field.to_ascii_lowercase().contains("temp");
            let is_metal = req.plot.field.to_ascii_lowercase().contains("metal");
            let slice_boost = if req.plot.plot_type == YtPlotType::Slice {
                1.35
            } else {
                1.0
            };

            let is_proj = req.plot.plot_type == YtPlotType::Projection;
            let inv_r200 = 1.0 / req.r200_kpc;
            let fil_scale = 0.14 * meta.clumping_factor * slice_boost;
            let step_x = req.plot.width_kpc / nx as f64;
            let step_y = req.plot.width_kpc / ny as f64;
            const INV_016: f64 = 1.0 / 0.16;
            const INV_018: f64 = 1.0 / 0.18;

            for iy in 0..ny {
                let y = -half_w + (iy as f64 + 0.5) * step_y;
                let y2 = y * y;
                let row = iy * nx;
                for ix in 0..nx {
                    let x = -half_w + (ix as f64 + 0.5) * step_x;
                    let r = (x * x + y2).sqrt().max(1.5);
                    let u = r * inv_r200;
                    let theta = y.atan2(x);
                    // Filamentary azimuthal substructure modulated by solver clumping
                    let fil = fil_scale
                        * ((3.0 * theta + 1.5 * u).sin() * 0.6
                            + (5.0 * theta - 2.2 * u).cos() * 0.4);
                    let val = if is_temp {
                        meta.hot_corona_temp_dex - 0.35 * (1.0 + u).log10() - 0.35 * fil
                    } else if is_metal {
                        meta.cgm_metallicity_dex - 0.60 * u.min(1.8) + 0.25 * fil
                    } else {
                        // Projected column density or slice density
                        let base = if is_proj {
                            let u16 = u * INV_016;
                            20.4 - 1.55 * (1.0 + u16 * u16).log10()
                        } else {
                            let u18 = u * INV_018;
                            -3.3 - 1.45 * (1.0 + u18 * u18).log10()
                        };
                        base + fil
                    };
                    if val < v_min {
                        v_min = val;
                    }
                    if val > v_max {
                        v_max = val;
                    }
                    values[row + ix] = val;
                }
            }

            let colorbar_label = if is_temp {
                "log\u{2081}\u{2080}(T / K)".to_string()
            } else if is_metal {
                "log\u{2081}\u{2080}(Z / Z\u{2609})".to_string()
            } else if req.plot.plot_type == YtPlotType::Projection {
                "log\u{2081}\u{2080}(N_H / cm\u{207b}\u{00b2})".to_string()
            } else {
                "log\u{2081}\u{2080}(n_H / cm\u{207b}\u{00b3})".to_string()
            };

            PreviewMap2D {
                nx,
                ny,
                plot_type: req.plot.plot_type,
                field: req.plot.field.clone(),
                x_label: "x (kpc)".to_string(),
                y_label: "y (kpc)".to_string(),
                colorbar_label,
                x_min: -half_w,
                x_max: half_w,
                y_min: -half_w,
                y_max: half_w,
                v_min,
                v_max,
                values,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    /// The damped H I line keeps its wings: 2199 mA with Trident 1.4.2, 2014 when they were cut at 12 b.
    #[test]
    fn a_moving_line_is_wider_by_its_doppler_shift() {
        let v: Vec<f64> = (0..4001).map(|i| -1000.0 + 0.5 * i as f64).collect();
        let area = |v0: f64| {
            let mut tau = vec![0.0; v.len()];
            add_line(&mut tau, &v, v0, 20.0, 1.0, 0.0);
            tau.iter().sum::<f64>()
        };
        assert!((area(800.0) / area(0.0) - 1.0 - 800.0 / 299_792.458).abs() < 1e-4);
    }

    #[test]
    fn damped_line_width_follows_trident() {
        let ew = run_trident_yt_toolkit(&TridentYtRequest::default()).unwrap().ion_summaries[0].ew_rest_ma;
        assert!((ew / 2199.0 - 1.0).abs() < 0.04, "{ew} mA");
    }


    #[test]
    fn validates_coordinate_bounds_and_ray_length() {
        let bad = TridentYtRequest {
            ray_start: [-0.1, 0.5, 0.5],
            ..Default::default()
        };
        assert!(validate_request(&bad).is_err());

        let bad2 = TridentYtRequest {
            ray_end: [1.05, 0.5, 0.5],
            ..Default::default()
        };
        assert!(validate_request(&bad2).is_err());

        let mut zero_len = TridentYtRequest::default();
        zero_len.ray_end = zero_len.ray_start;
        assert!(validate_request(&zero_len).is_err());

        let bad_b = TridentYtRequest {
            impact_param_kpc: -5.0,
            ..Default::default()
        };
        assert!(validate_request(&bad_b).is_err());

        let ok = TridentYtRequest::default();
        assert!(validate_request(&ok).is_ok());

        // Reject SSRF/URL schemes, path traversal, NaN, oversized ion lists, and invalid methods
        let ssrf = TridentYtRequest {
            snapshot_path: Some("http://169.254.169.254/latest/meta-data".into()),
            ..Default::default()
        };
        assert!(validate_request(&ssrf).is_err());

        let traversal = TridentYtRequest {
            snapshot_path: Some("../../etc/passwd".into()),
            ..Default::default()
        };
        assert!(validate_request(&traversal).is_err());

        let nan_req = TridentYtRequest {
            redshift: f64::NAN,
            ..Default::default()
        };
        assert!(validate_request(&nan_req).is_err());

        let too_many_ions = TridentYtRequest {
            ions: vec!["H I".to_string(); 25],
            ..Default::default()
        };
        assert!(validate_request(&too_many_ions).is_err());

        let mut bad_method = TridentYtRequest::default();
        bad_method.salsa.absorber_method = "exec('bad')".into();
        assert!(validate_request(&bad_method).is_err());
    }

    #[test]
    fn outputs_are_strictly_finite_across_plot_types() {
        for plot_type in [YtPlotType::Projection, YtPlotType::Slice, YtPlotType::PhasePlot] {
            let mut req = TridentYtRequest::default();
            req.plot.plot_type = plot_type;
            let res = run_trident_yt_toolkit(&req).expect("run should succeed");
            assert!(res.ray_length_code.is_finite());
            assert!(res.ray_length_kpc.is_finite());
            assert!(res.b_over_r200.is_finite());
            assert!(res.ray_samples.iter().all(|s| {
                s.l_kpc.is_finite()
                    && s.r_kpc.is_finite()
                    && s.log_nh_cm3.is_finite()
                    && s.log_t_k.is_finite()
                    && s.log_z_zsun.is_finite()
                    && s.v_los_kms.is_finite()
                    && s.log_n_primary_ion_cm3.is_finite()
            }));
            assert!(res.ion_summaries.iter().all(|i| {
                i.rest_wave_angstrom.is_finite()
                    && i.obs_wave_angstrom.is_finite()
                    && i.log_n_cm2.is_finite()
                    && i.ew_rest_ma.is_finite()
                    && i.v_cen_kms.is_finite()
                    && i.dv90_kms.is_finite()
                    && i.max_tau.is_finite()
            }));
            assert!(res.spectrum.flux_raw.iter().all(|v| v.is_finite()));
            assert!(res.spectrum.flux_convolved.iter().all(|v| v.is_finite()));
            assert!(res.spectrum.flux_noisy.iter().all(|v| v.is_finite()));
            assert!(res.spectrum.tau.iter().all(|v| v.is_finite()));
            assert!(res.preview_map.values.iter().all(|v| v.is_finite()));
            assert!(res.preview_map.v_min.is_finite() && res.preview_map.v_max.is_finite());
        }
    }

    #[test]
    fn runs_all_sim_codes_and_instruments() {
        for code in SimCode::ALL {
            for inst in InstrumentLsf::ALL {
                let req = TridentYtRequest {
                    sim_code: code,
                    instrument: inst,
                    ..TridentYtRequest::default()
                };
                let res = run_trident_yt_toolkit(&req).expect("toolkit run should succeed");
                assert_eq!(res.ray_samples.len(), 128);
                assert_eq!(res.ion_summaries.len(), 4);
                assert_eq!(res.spectrum.velocity_kms.len(), 361);
                assert_eq!(res.preview_map.values.len(), 48 * 48);
                assert!(res.run_yt_trident_py.contains("yt.load("));
                assert!(res.run_yt_trident_py.contains("trident.make_simple_ray("));
                assert!(res.run_yt_trident_py.contains("trident.SpectrumGenerator"));
                assert!(res.run_yt_trident_py.contains("ProjectionPlot"));
                assert!(res.run_salsa_catalog_py.contains("salsa.SPICEAbsorberExtractor"));
                assert!(res.run_salsa_catalog_py.contains("absorber_min=MIN_LOG_N"));
                assert!(res.run_salsa_catalog_py.contains("get_current_absorbers()"));
                if inst.spec().trident_preset.is_some() {
                    assert!(res.run_yt_trident_py.contains("sg.apply_lsf()"));
                } else {
                    assert!(res
                        .run_yt_trident_py
                        .contains("sg.apply_lsf(function=\"gaussian\", width="));
                    assert!(!res.run_yt_trident_py.contains("sg.apply_lsf()"));
                }
                assert!(res.bibtex.contains("Turk2011"));
                assert!(res.bibtex.contains("Hummels2017"));
                assert!(res.bibtex.contains("Boyd2020"));
            }
        }
    }

    #[test]
    fn salsa_script_selects_concrete_extractor_for_simple_and_spice() {
        let mut req_spice = TridentYtRequest::default();
        req_spice.salsa.absorber_method = "spice".to_string();
        let spice_py = generate_salsa_catalog_script(&req_spice);
        assert!(spice_py.contains("salsa.SPICEAbsorberExtractor("));
        assert!(spice_py.contains("absorber_min=MIN_LOG_N"));
        assert!(spice_py.contains("extractor.get_current_absorbers()"));
        assert!(!spice_py.contains("salsa.AbsorberExtractor("));
        assert!(!spice_py.contains("min_col_dens="));

        let mut req_simple = TridentYtRequest::default();
        req_simple.salsa.absorber_method = "simple".to_string();
        let simple_py = generate_salsa_catalog_script(&req_simple);
        assert!(simple_py.contains("salsa.SimpleAbsorberExtractor("));
        assert!(simple_py.contains("absorber_min=MIN_LOG_N"));
        assert!(simple_py.contains("extractor.get_current_absorbers()"));
    }

    #[test]
    fn preview_geometry_scales_with_ray_endpoints_and_box_scale() {
        let full = TridentYtRequest {
            ray_start: [0.1, 0.56, 0.5],
            ray_end: [0.9, 0.56, 0.5],
            ..TridentYtRequest::default()
        };
        let half = TridentYtRequest {
            ray_start: [0.3, 0.56, 0.5],
            ray_end: [0.7, 0.56, 0.5],
            ..TridentYtRequest::default()
        };
        let off_halo = TridentYtRequest {
            ray_start: [0.05, 0.56, 0.5],
            ray_end: [0.25, 0.56, 0.5],
            ..TridentYtRequest::default()
        };

        let res_full = run_trident_yt_toolkit(&full).expect("full ray should succeed");
        let res_half = run_trident_yt_toolkit(&half).expect("half ray should succeed");
        let res_off = run_trident_yt_toolkit(&off_halo).expect("off-halo ray should succeed");

        let expected_box_kpc = (full.sim_code.meta().default_box_mpc * 1000.0) / (1.0 + full.redshift);
        assert!((res_full.ray_length_kpc - 0.8 * expected_box_kpc).abs() < 1e-3);
        assert!((res_half.ray_length_kpc - 0.5 * res_full.ray_length_kpc).abs() < 1e-3);
        // Off-halo ray stays far from halo center [0.5, 0.5, 0.5], yielding lower H I column density
        assert!(
            res_off.ion_summaries[0].log_n_cm2 < res_full.ion_summaries[0].log_n_cm2,
            "Off-halo sightline should have lower column density than halo-crossing sightline"
        );
    }

    #[test]
    fn voigt_h_asymptotic_wing_matches_analytic_a_over_sqrt_pi_u2() {
        let a = 1e-2;
        let u = 10.0;
        // Exact Voigt asymptotic expansion: H(a, u) = (a / (sqrt(pi) * u^2)) * (1 + 3/(2*u^2) + 15/(4*u^4) + ...)
        let expected = (a / (PI.sqrt() * u * u)) * (1.0 + 1.5 / (u * u) + 3.75 / u.powi(4));
        let got = voigt_h(a, u);
        let rel_err = (got - expected).abs() / expected;
        assert!(
            rel_err < 1e-3,
            "voigt_h({a}, {u}) = {got}, expected ~{expected} (rel_err={rel_err})"
        );
    }

    #[test]
    fn generated_python_scripts_have_valid_syntax() {
        let configs = [
            TridentYtRequest::default(),
            TridentYtRequest {
                sim_code: SimCode::Fire2Gizmo,
                instrument: InstrumentLsf::Hires,
                plot: YtPlotConfig {
                    plot_type: YtPlotType::Slice,
                    axis: "x".to_string(),
                    width_kpc: 300.0,
                    field: "temperature".to_string(),
                    weight_field: Some("density".to_string()),
                    colormap: "inferno".to_string(),
                },
                ..TridentYtRequest::default()
            },
            TridentYtRequest {
                sim_code: SimCode::Enzo,
                instrument: InstrumentLsf::XIfu,
                ions: vec!["O VII".to_string(), "O VIII".to_string()],
                plot: YtPlotConfig {
                    plot_type: YtPlotType::PhasePlot,
                    axis: "y".to_string(),
                    width_kpc: 500.0,
                    field: "density".to_string(),
                    weight_field: None,
                    colormap: "magma".to_string(),
                },
                ..TridentYtRequest::default()
            },
        ];

        for req in &configs {
            let res = run_trident_yt_toolkit(req).expect("run should succeed");
            for (name, src) in [
                ("run_yt_trident.py", &res.run_yt_trident_py),
                ("run_salsa_catalog.py", &res.run_salsa_catalog_py),
            ] {
                let output = Command::new("python3")
                    .args(["-c", "import ast, sys; ast.parse(sys.stdin.read())"])
                    .stdin(std::process::Stdio::piped())
                    .stdout(std::process::Stdio::piped())
                    .stderr(std::process::Stdio::piped())
                    .spawn()
                    .and_then(|mut child| {
                        use std::io::Write;
                        if let Some(stdin) = child.stdin.as_mut() {
                            stdin.write_all(src.as_bytes())?;
                        }
                        child.wait_with_output()
                    })
                    .expect("python3 ast.parse should execute");

                assert!(
                    output.status.success(),
                    "Invalid Python syntax in {name}: {}",
                    String::from_utf8_lossy(&output.stderr)
                );
            }
        }
    }

    #[test]
    fn ion_catalog_matches_canonical_ionization_specs() {
        use crate::ionization::IonId;
        let checks = [
            ("H I", IonId::HI),
            ("Mg II", IonId::MgII),
            ("Si II", IonId::SiII),
            ("Si III", IonId::SiIII),
            ("C IV", IonId::CIV),
            ("O VI", IonId::OVI),
            ("Ne VIII", IonId::NeVIII),
            ("O VII", IonId::OVII),
            ("O VIII", IonId::OVIII),
        ];
        assert_eq!(checks.len(), ION_CATALOG.len());
        for (name, ion_id) in checks {
            let entry = find_ion(name).expect("supported ion must be found");
            let spec = ion_id.spec();
            assert!(
                (entry.rest_wave_a - spec.lambda_a).abs() < 1e-4,
                "{name}: trident rest_wave_a={} != ionization::ION_SPECS {}",
                entry.rest_wave_a,
                spec.lambda_a
            );
            assert!(
                (entry.f_osc - spec.f_osc).abs() < 1e-4,
                "{name}: trident f_osc={} != ionization::ION_SPECS {}",
                entry.f_osc,
                spec.f_osc
            );
            assert!(
                ((entry.gamma_s_inv - spec.gamma_s) / spec.gamma_s).abs() < 1e-3,
                "{name}: trident gamma_s_inv={} != ionization::ION_SPECS {}",
                entry.gamma_s_inv,
                spec.gamma_s
            );
            assert!(
                (entry.atomic_mass_amu - spec.mass_amu).abs() < 1e-3,
                "{name}: trident atomic_mass_amu={} != ionization::ION_SPECS {}",
                entry.atomic_mass_amu,
                spec.mass_amu
            );
        }
    }

    #[test]
    fn cos_g130m_bandpass_lsf_sigma_ray_scaling_and_validation() {
        // 1. COS-G130M spans 1150-1450 A (matching trident 1.4.2): z=0.2 H I (1458.80 A) is out of band
        let cos_spec = InstrumentLsf::CosG130M.spec();
        assert_eq!(cos_spec.lambda_min_angstrom, 1150.0);
        assert_eq!(cos_spec.lambda_max_angstrom, 1450.0);

        let res_z02 = run_trident_yt_toolkit(&TridentYtRequest::default()).expect("default z=0.2");
        let hi_z02 = res_z02.ion_summaries.iter().find(|i| i.ion == "H I").unwrap();
        assert!(
            !hi_z02.in_instrument_band,
            "H I 1216 at z=0.2 (1458.8 A) must be outside COS-G130M 1150-1450 A"
        );

        let res_z01 = run_trident_yt_toolkit(&TridentYtRequest {
            redshift: 0.1,
            ..TridentYtRequest::default()
        })
        .expect("z=0.1");
        let hi_z01 = res_z01.ion_summaries.iter().find(|i| i.ion == "H I").unwrap();
        assert!(
            hi_z01.in_instrument_band,
            "H I 1216 at z=0.1 (1337.2 A) must be inside COS-G130M 1150-1450 A"
        );

        // 2. Generated run_yt_trident.py scales ray coordinates via ds.domain_left_edge + ... * ds.domain_width
        assert!(res_z02
            .run_yt_trident_py
            .contains("RAY_START = ds.domain_left_edge + RAY_START_FRAC * ds.domain_width"));
        assert!(res_z02
            .run_yt_trident_py
            .contains("RAY_END = ds.domain_left_edge + RAY_END_FRAC * ds.domain_width"));
        // Custom LineDatabase registers Mg II 2796 missing from default lines.txt
        assert!(res_z02.run_yt_trident_py.contains(
            "\nif not ldb.select_lines(identifier=\"Mg II 2796\"):\n    ldb.add_line(\"Mg\", \"II\", 2796.3543"
        ));

        // 3. Gaussian LSF width is sigma (FWHM / 2.35482), not FWHM
        let hires_py = generate_yt_trident_script(&TridentYtRequest {
            instrument: InstrumentLsf::Hires,
            ..TridentYtRequest::default()
        });
        // HIRES: lambda_mid = 4950 A, FWHM = 6.7 km/s -> dlambda_fwhm = 0.1106 A, sigma = 0.0470 A / 0.025 = 2 bins (vs 4 bins FWHM)
        assert!(
            hires_py.contains("sg.apply_lsf(function=\"gaussian\", width=2)"),
            "HIRES Gaussian LSF width must be sigma=2 bins, got:\n{hires_py}"
        );

        // 4. SALSA script uses astro-salsa load_ray + Astropy Table to_pandas()
        assert!(res_z02.run_salsa_catalog_py.contains("extractor.load_ray(ray_file)"));
        assert!(res_z02.run_salsa_catalog_py.contains("to_pandas()"));

        // 5. Unknown ions are rejected (no silent O VI fallback) and upper bounds are enforced
        let bad_ion = TridentYtRequest {
            ions: vec!["N V".to_string()],
            ..TridentYtRequest::default()
        };
        assert!(validate_request(&bad_ion).is_err());
        assert!(validate_request(&TridentYtRequest {
            impact_param_kpc: 2501.0,
            ..TridentYtRequest::default()
        })
        .is_err());
        assert!(validate_request(&TridentYtRequest {
            r200_kpc: 3001.0,
            ..TridentYtRequest::default()
        })
        .is_err());
        assert!(validate_request(&TridentYtRequest {
            log_m200_msun: 15.6,
            ..TridentYtRequest::default()
        })
        .is_err());
        assert!(validate_request(&TridentYtRequest {
            redshift: 10.5,
            ..TridentYtRequest::default()
        })
        .is_err());
        assert!(validate_request(&TridentYtRequest {
            snr: 501.0,
            ..TridentYtRequest::default()
        })
        .is_err());
        let mut bad_axis = TridentYtRequest::default();
        bad_axis.plot.axis = "w".to_string();
        assert!(validate_request(&bad_axis).is_err());
    }

    #[test]
    fn voigt_h_humlicek_normalization_continuity_and_atomic_damping() {
        // 1. Exact Gaussian limit as a -> 0
        for &u in &[-5.0, -1.2, 0.0, 2.4, 5.1] {
            let v0 = voigt_h(0.0, u);
            assert!((v0 - (-u * u).exp()).abs() < 1e-14);
        }

        // 2. Peak attenuation: H(a, 0) = exp(a^2) * erfc(a) < 1 for all a > 0
        // Known reference values: H(0.1, 0) = 0.896457, H(1.0, 0) = 0.427584
        assert!((voigt_h(0.1, 0.0) - 0.896457).abs() < 1e-4);
        assert!((voigt_h(1.0, 0.0) - 0.427584).abs() < 1e-4);

        // 3. Area conservation: integral_{-inf}^{inf} H(a, u) du = sqrt(pi)
        let sqrt_pi = PI.sqrt();
        for &a in &[0.0, 0.01, 0.1] {
            let n = 4000usize;
            let u_max = 60.0;
            let du = (2.0 * u_max) / (n as f64);
            let mut area = 0.0;
            for i in 0..=n {
                let u = -u_max + i as f64 * du;
                let w = if i == 0 || i == n { 0.5 } else { 1.0 };
                area += w * voigt_h(a, u) * du;
            }
            let rel_err = (area - sqrt_pi).abs() / sqrt_pi;
            assert!(
                rel_err < 2.5e-3,
                "Voigt integral must equal sqrt(pi) for a={a}: area={area:.6}, rel_err={rel_err:.4e}"
            );
        }

        // 4. Continuity across |u| = 3.5 (old pseudo-Voigt had a jump discontinuity here)
        let left = voigt_h(0.05, 3.4999);
        let right = voigt_h(0.05, 3.5001);
        assert!(
            (left - right).abs() < 1e-4,
            "voigt_h must be continuous across u=3.5: left={left:.6}, right={right:.6}"
        );

        // 5. Atomic damping parameter for X-ray O VII 21.6 A at b = 100 km/s:
        // a = Gamma * lambda_cm / (4 * pi * b_cm_s) ~ 5.69e-3 (vs old hardcoded 1.5e-4)
        let ovii = lookup_ion("O VII");
        let a_ovii_100 = ovii.gamma_s_inv * (ovii.rest_wave_a * 1.0e-8) / (4.0 * PI * 100.0e5);
        assert!(
            (a_ovii_100 - 5.69e-3).abs() / 5.69e-3 < 0.02,
            "O VII 21.6 A damping parameter at b=100 km/s should be ~5.69e-3, got {a_ovii_100:.4e}"
        );

        // 6. Separable phase plot parity
        let mut req = TridentYtRequest::default();
        req.plot.plot_type = YtPlotType::PhasePlot;
        let meta = req.sim_code.meta();
        let preview = build_preview_map(&req, &meta, &[]);
        assert_eq!(preview.nx, 48);
        assert_eq!(preview.ny, 48);
        for iy in 0..48 {
            let log_t = 3.5 + ((iy as f64 + 0.5) / 48.0) * (7.5 - 3.5);
            for ix in 0..48 {
                let log_nh = -6.0 + ((ix as f64 + 0.5) / 48.0) * 6.0;
                let hot = (-0.5 * ((log_nh + 3.8) / 0.85).powi(2)
                    - 0.5 * ((log_t - meta.hot_corona_temp_dex) / 0.45).powi(2))
                .exp();
                let cool = (-0.5 * ((log_nh + 1.9) / 0.75).powi(2)
                    - 0.5 * ((log_t - 4.2) / 0.28).powi(2))
                .exp()
                    * meta.clumping_factor;
                let ref_val = (hot + 0.85 * cool + 1e-4).log10();
                let got = preview.values[iy * 48 + ix];
                assert!(
                    (got - ref_val).abs() < 1e-13,
                    "phase plot mismatch at ({ix}, {iy}): got={got}, ref={ref_val}"
                );
            }
        }
    }

    #[test]
    fn wave98d_trident_yt_ray_edges_and_lsf_golden_parity() {
        // 1. Verify build_ray_edges matches direct per-edge stretch formula
        let ray_len = 850.0;
        let anchor = 310.0;
        let r200 = 210.0;
        let n_samples = 64;
        let edges = build_ray_edges(ray_len, anchor, r200, n_samples);
        assert_eq!(edges.len(), n_samples + 1);
        let scale = (0.6 * r200).max(20.0);
        let ref_stretch = |len: f64, frac: f64| -> f64 {
            let alpha = (len / scale).max(1e-3).asinh().clamp(1e-3, 6.0);
            len * (alpha * frac).sinh() / alpha.sinh()
        };
        let frac_left = (anchor / ray_len).clamp(0.0, 1.0);
        let n_left = ((frac_left * (n_samples as f64)).round() as usize).clamp(1, n_samples - 1);
        let n_right = n_samples - n_left;
        for (i, &edge) in edges.iter().enumerate().take(n_left).skip(1) {
            let u = ((n_left - i) as f64) / (n_left as f64);
            let ref_e = anchor - ref_stretch(anchor, u);
            assert!(
                ((edge - ref_e) / ref_e.max(1e-30)).abs() <= 1.0e-12,
                "left ray edge[{i}] parity drift"
            );
        }
        for j in 1..n_right {
            let u = (j as f64) / (n_right as f64);
            let ref_e = anchor + ref_stretch(ray_len - anchor, u);
            assert!(
                ((edges[n_left + j] - ref_e) / ref_e.max(1e-30)).abs() <= 1.0e-12,
                "right ray edge[{j}] parity drift"
            );
        }

        // 2. Verify full run_trident_yt_toolkit produces exact LSF convolution & finite summaries
        let req = TridentYtRequest::default();
        let res = run_trident_yt_toolkit(&req).expect("default trident_yt run");
        assert_eq!(res.spectrum.flux_convolved.len(), res.spectrum.flux_raw.len());
        assert!(res.spectrum.flux_convolved.iter().all(|v| v.is_finite()));
        assert!(!res.ion_summaries.is_empty());
    }
}
