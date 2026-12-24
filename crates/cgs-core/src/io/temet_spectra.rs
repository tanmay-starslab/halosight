//! IllustrisTNG Synthetic Absorption Line Spectral Almanac (SALSA / `temet`) Core Schema,
//! Registry Metadata, Coordinate/Unit Transforms, and Payload Parsers.
//!
//! Reference: Nelson et al. (2026), *The Synthetic Absorption Line Spectral Almanac (SALSA)*,
//! arXiv:2510.19904, and `dnelson/temet` (`temet/spectra/spectrum.py`, `temet/spectra/util.py`).
//!
//! Provides:
//! - Complete static registry metadata for all 4 active SALSA simulations (`TNG50-1`,
//!   `Eagle100-1`, `Simba100-1`, `TNG-Cluster`), 15 published redshifts/snapshots (`z = 0.0..7.0`; `z = 7.0` is TNG50-1 only),
//!   9 instruments (`idealized`, `DESI`, `KECK-HIRES-B14`, `COS-G130M`, `COS-G160M`, `COS-G185M`,
//!   `SDSS-BOSS`, `4MOST-HRS`, `XSHOOTER-NIR-04`), 22 ions, 3 sightline configs
//!   (`n1000d2-fullbox`, `n2000d2-rndfullbox`, `n50d2-rndzoomhalos`), and `dm`/`frm` LOS integrals.
//! - Exact filename and TNG Web API path builders (`abs_spectra_*`, `integral_*`, `voronoi_*`).
//! - Exact physical unit conversions: observed-frame vacuum wavelength -> velocity [km/s],
//!   observed-frame EW -> rest-frame EW [Å], periodic 2D impact parameter `b_kpc`, cutout-frame
//!   `RaySpec` (with `hubble_flow: true`), and O(1) `n1000d2-fullbox` subhalo-to-ray-index matching.
//! - Parsers for TNG Web API `?index=N` `.json` responses and `scripts/tng_spectra_bridge.py`
//!   JSON payloads, supporting both newer files (with `N_{line}`, `v90_{line}`) and older files
//!   (without `N_`/`v90_`, using AOD column density and 5%–95% absorbed-flux $\Delta v_{90}$ fallback).

use crate::ionization::IonId;
use crate::kinematics::{AOD_CONST, C_KMS};
use crate::raycast::RaySpec;
use crate::voigt::IonSpectrum;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// Default Planck 2015 dimensionless Hubble parameter used by IllustrisTNG (`h = 0.6774`).
pub const TNG_LITTLE_H: f64 = 0.6774;

/// Exact speed of light in vacuum [km/s].
pub const C_LIGHT_KMS: f64 = C_KMS;

// ============================================================================
// 1. Static SALSA Registry Metadata
// ============================================================================

/// Metadata for a simulation published in the IllustrisTNG SALSA catalog.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct SalsaSimulationSpec {
    pub name: &'static str,
    pub active: bool,
    /// Comoving simulation box size [ckpc/h].
    pub box_size_ckpc_h: f64,
    /// Dimensionless Hubble parameter `h`.
    pub little_h: f64,
    /// Number of published spectra HDF5 files on the SALSA portal.
    pub spectra_file_count: u32,
    /// Number of published line-of-sight integral (`dm`/`frm`) HDF5 files.
    pub integral_file_count: u32,
    /// Supported sightline configuration keys.
    pub sightline_configs: &'static [&'static str],
    /// Supported line-of-sight integral field keys (`"dm"`, `"frm"`).
    pub integral_fields: &'static [&'static str],
    /// Maximum published redshift.
    pub max_redshift: f64,
}

/// All 4 active simulations published in the IllustrisTNG SALSA portal.
pub const SALSA_SIMULATIONS: &[SalsaSimulationSpec] = &[
    SalsaSimulationSpec {
        name: "TNG50-1",
        active: true,
        box_size_ckpc_h: 35_000.0,
        little_h: 0.6774,
        // Live index 2026-12-04: 283 spectra files (z=7.0 adds XSHOOTER-NIR-04 MgII), see docs/SALSA_PARITY.md.
        spectra_file_count: 283,
        integral_file_count: 26,
        sightline_configs: &["n1000d2-fullbox", "n2000d2-rndfullbox"],
        integral_fields: &["dm", "frm"],
        max_redshift: 7.0,
    },
    SalsaSimulationSpec {
        name: "Eagle100-1",
        active: true,
        box_size_ckpc_h: 67_770.0,
        little_h: 0.6777,
        spectra_file_count: 124,
        integral_file_count: 14,
        sightline_configs: &["n1000d2-fullbox"],
        integral_fields: &["dm"],
        max_redshift: 6.0,
    },
    SalsaSimulationSpec {
        name: "Simba100-1",
        active: true,
        box_size_ckpc_h: 100_000.0,
        little_h: 0.68,
        spectra_file_count: 105,
        integral_file_count: 14,
        sightline_configs: &["n1000d2-fullbox"],
        integral_fields: &["dm"],
        max_redshift: 6.0,
    },
    SalsaSimulationSpec {
        name: "TNG-Cluster",
        active: true,
        box_size_ckpc_h: 680_000.0,
        little_h: 0.6774,
        spectra_file_count: 49,
        integral_file_count: 0,
        sightline_configs: &["n50d2-rndzoomhalos"],
        integral_fields: &[],
        max_redshift: 0.5,
    },
];

/// Published redshift / TNG full-snapshot epoch in SALSA.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct SalsaEpochSpec {
    pub redshift: f64,
    /// Canonical redshift tag used in filenames (`"0.0"`, `"0.7"`, `"6.0"`, ...).
    pub z_tag: &'static str,
    /// Standard TNG full-snapshot number (`99` at `z=0.0` down to `11` at `z=7.0`).
    pub tng_snapshot: u32,
}

/// All 15 published SALSA redshift epochs.
pub const SALSA_REDSHIFTS: &[SalsaEpochSpec] = &[
    SalsaEpochSpec { redshift: 0.0, z_tag: "0.0", tng_snapshot: 99 },
    SalsaEpochSpec { redshift: 0.1, z_tag: "0.1", tng_snapshot: 91 },
    SalsaEpochSpec { redshift: 0.2, z_tag: "0.2", tng_snapshot: 84 },
    SalsaEpochSpec { redshift: 0.3, z_tag: "0.3", tng_snapshot: 78 },
    SalsaEpochSpec { redshift: 0.4, z_tag: "0.4", tng_snapshot: 72 },
    SalsaEpochSpec { redshift: 0.5, z_tag: "0.5", tng_snapshot: 67 },
    SalsaEpochSpec { redshift: 0.7, z_tag: "0.7", tng_snapshot: 59 },
    SalsaEpochSpec { redshift: 1.0, z_tag: "1.0", tng_snapshot: 50 },
    SalsaEpochSpec { redshift: 1.5, z_tag: "1.5", tng_snapshot: 40 },
    SalsaEpochSpec { redshift: 2.0, z_tag: "2.0", tng_snapshot: 33 },
    SalsaEpochSpec { redshift: 3.0, z_tag: "3.0", tng_snapshot: 25 },
    SalsaEpochSpec { redshift: 4.0, z_tag: "4.0", tng_snapshot: 21 },
    SalsaEpochSpec { redshift: 5.0, z_tag: "5.0", tng_snapshot: 17 },
    SalsaEpochSpec { redshift: 6.0, z_tag: "6.0", tng_snapshot: 13 },
    // TNG snapshot 11 has z = 7.0054 (GET /api/TNG50-1/snapshots/11/).
    SalsaEpochSpec { redshift: 7.0, z_tag: "7.0", tng_snapshot: 11 },
];

/// Spectral configuration for a SALSA instrument preset.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct SalsaInstrumentSpec {
    pub key: &'static str,
    pub label: &'static str,
    /// Minimum observed-frame vacuum wavelength [Å].
    pub wave_min_a: f64,
    /// Maximum observed-frame vacuum wavelength [Å].
    pub wave_max_a: f64,
    /// Linear pixel spacing [Å] if linear grid, else `None`.
    pub delta_lambda_a: Option<f64>,
    /// Grid spacing kind (`"linear"`, `"ln_linear"`, `"log10_linear"`).
    pub grid_kind: &'static str,
    /// Minimum spectral resolving power `R = lambda / dlambda_FWHM` (`None` for `idealized`).
    pub r_min: Option<f64>,
    /// Maximum spectral resolving power `R` (`None` for `idealized`).
    pub r_max: Option<f64>,
    /// LSF convolution model (`"none"`, `"gaussian_constant"`, `"gaussian_tabulated"`, `"cos_tabulated"`).
    pub lsf_kind: &'static str,
}

/// All 9 published SALSA instrument configurations.
pub const SALSA_INSTRUMENTS: &[SalsaInstrumentSpec] = &[
    SalsaInstrumentSpec {
        key: "idealized",
        label: "Idealized (No LSF)",
        wave_min_a: 800.0,
        wave_max_a: 30_000.0,
        delta_lambda_a: Some(0.01),
        grid_kind: "linear",
        r_min: None,
        r_max: None,
        lsf_kind: "none",
    },
    SalsaInstrumentSpec {
        key: "DESI",
        label: "DESI",
        wave_min_a: 3_600.0,
        wave_max_a: 9_824.0,
        delta_lambda_a: Some(0.8),
        grid_kind: "linear",
        r_min: Some(1_970.0),
        r_max: Some(5_261.0),
        lsf_kind: "gaussian_tabulated",
    },
    SalsaInstrumentSpec {
        key: "KECK-HIRES-B14",
        label: "Keck/HIRES (B14)",
        wave_min_a: 3_000.0,
        wave_max_a: 9_250.0,
        delta_lambda_a: None,
        grid_kind: "ln_linear",
        r_min: Some(67_000.0),
        r_max: Some(67_000.0),
        lsf_kind: "gaussian_constant",
    },
    SalsaInstrumentSpec {
        key: "COS-G130M",
        label: "HST/COS G130M",
        wave_min_a: 892.0,
        wave_max_a: 1_480.0,
        delta_lambda_a: Some(0.00997),
        grid_kind: "linear",
        r_min: Some(12_000.0),
        r_max: Some(16_000.0),
        lsf_kind: "cos_tabulated",
    },
    SalsaInstrumentSpec {
        key: "COS-G160M",
        label: "HST/COS G160M",
        wave_min_a: 1_374.0,
        wave_max_a: 1_811.0,
        delta_lambda_a: Some(0.01223),
        grid_kind: "linear",
        r_min: Some(13_000.0),
        r_max: Some(20_000.0),
        lsf_kind: "cos_tabulated",
    },
    SalsaInstrumentSpec {
        key: "COS-G185M",
        label: "HST/COS G185M",
        wave_min_a: 1_664.0,
        wave_max_a: 2_133.0,
        delta_lambda_a: Some(0.035),
        grid_kind: "linear",
        r_min: Some(16_000.0),
        r_max: Some(20_000.0),
        lsf_kind: "cos_tabulated",
    },
    SalsaInstrumentSpec {
        key: "SDSS-BOSS",
        label: "SDSS/BOSS",
        wave_min_a: 3_543.0,
        wave_max_a: 10_400.0,
        delta_lambda_a: None,
        grid_kind: "log10_linear",
        r_min: Some(1_507.0),
        r_max: Some(2_547.0),
        lsf_kind: "gaussian_tabulated",
    },
    SalsaInstrumentSpec {
        key: "4MOST-HRS",
        label: "4MOST HRS",
        wave_min_a: 3_926.0,
        wave_max_a: 6_790.0,
        delta_lambda_a: Some(0.08),
        grid_kind: "linear",
        r_min: Some(17_894.0),
        r_max: Some(20_988.0),
        lsf_kind: "gaussian_tabulated",
    },
    SalsaInstrumentSpec {
        key: "XSHOOTER-NIR-04",
        label: "VLT/X-Shooter NIR 0.4\"",
        wave_min_a: 9_827.0,
        wave_max_a: 24_807.0,
        delta_lambda_a: Some(0.2),
        grid_kind: "linear",
        r_min: Some(11_600.0),
        r_max: Some(11_600.0),
        lsf_kind: "gaussian_constant",
    },
];

/// Sightline geometry configuration in SALSA.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct SalsaSightlineConfigSpec {
    pub key: &'static str,
    pub label: &'static str,
    /// `raysType` token used in `voronoi_{rays_type}_{sim}_n{N}d{axis}_{snap:03}.hdf5`.
    pub rays_type: &'static str,
    pub n_rays_per_dim: usize,
    pub proj_axis: u8,
    pub total_rays: usize,
    pub is_uniform_grid: bool,
    pub is_halo_targeted: bool,
}

/// All 3 published SALSA sightline configurations.
pub const SALSA_SIGHTLINE_CONFIGS: &[SalsaSightlineConfigSpec] = &[
    SalsaSightlineConfigSpec {
        key: "n1000d2-fullbox",
        label: "Full-Box Uniform Grid (1000x1000)",
        rays_type: "fullbox",
        n_rays_per_dim: 1_000,
        proj_axis: 2,
        total_rays: 1_000_000,
        is_uniform_grid: true,
        is_halo_targeted: false,
    },
    SalsaSightlineConfigSpec {
        key: "n2000d2-rndfullbox",
        label: "Full-Box Random (2000x2000)",
        rays_type: "rndfullbox",
        n_rays_per_dim: 2_000,
        proj_axis: 2,
        total_rays: 4_000_000,
        is_uniform_grid: false,
        is_halo_targeted: false,
    },
    SalsaSightlineConfigSpec {
        key: "n50d2-rndzoomhalos",
        label: "Zoom Halos Random (50x50 / halo)",
        rays_type: "rndzoomhalos",
        n_rays_per_dim: 50,
        proj_axis: 2,
        total_rays: 880_000,
        is_uniform_grid: false,
        is_halo_targeted: true,
    },
];

/// Line-of-sight integral product (`dm` or `frm`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct SalsaIntegralFieldSpec {
    pub key: &'static str,
    pub label: &'static str,
    pub units: &'static str,
    pub description: &'static str,
}

/// Both published non-spectroscopic LOS integral products.
pub const SALSA_INTEGRAL_FIELDS: &[SalsaIntegralFieldSpec] = &[
    SalsaIntegralFieldSpec {
        key: "dm",
        label: "Dispersion Measure (DM)",
        units: "pc cm^-3",
        description: "Line-of-sight integrated free electron number density",
    },
    SalsaIntegralFieldSpec {
        key: "frm",
        label: "Faraday Rotation Measure (FRM)",
        units: "rad m^-2",
        description: "Line-of-sight integrated B_los-weighted free electron density",
    },
];

/// Ion metadata for each of the 22 ions published in SALSA.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct SalsaIonSpec {
    pub key: &'static str,
    pub label: &'static str,
    /// Primary transition dataset suffix (e.g. `"MgII_2796"`).
    pub primary_line: &'static str,
    /// Primary rest-frame vacuum wavelength [Å].
    pub primary_lambda_a: f64,
    /// Corresponding CGS canonical 16-ion `IonId`, if present.
    pub cgs_ion: Option<IonId>,
    /// Observing band classification (`"UV"`, `"EUV"`, `"Optical"`, `"X-ray"`).
    pub band: &'static str,
}

/// All 22 ions published in the IllustrisTNG SALSA catalog.
pub const SALSA_IONS: &[SalsaIonSpec] = &[
    SalsaIonSpec { key: "AlII", label: "Al II", primary_line: "AlII_1670", primary_lambda_a: 1670.787, cgs_ion: None, band: "UV" },
    SalsaIonSpec { key: "CI", label: "C I", primary_line: "CI_1656", primary_lambda_a: 1656.9283, cgs_ion: None, band: "UV" },
    SalsaIonSpec { key: "CII", label: "C II", primary_line: "CII_1334", primary_lambda_a: 1334.532, cgs_ion: Some(IonId::CII), band: "UV" },
    SalsaIonSpec { key: "CIII", label: "C III", primary_line: "CIII_977", primary_lambda_a: 977.0201, cgs_ion: Some(IonId::CIII), band: "UV" },
    // Preserve TEMET's generation rest wavelength (1548.195 A) so decoded SALSA C IV velocity grids have no zero-point shift.
    SalsaIonSpec { key: "CIV", label: "C IV", primary_line: "CIV_1548", primary_lambda_a: 1548.195, cgs_ion: Some(IonId::CIV), band: "UV" },
    SalsaIonSpec { key: "CaII", label: "Ca II", primary_line: "CaII_3934", primary_lambda_a: 3934.777, cgs_ion: None, band: "Optical" },
    SalsaIonSpec { key: "FeI", label: "Fe I", primary_line: "FeI_2484", primary_lambda_a: 2484.0209, cgs_ion: None, band: "UV" },
    SalsaIonSpec { key: "FeII", label: "Fe II", primary_line: "FeII_2600", primary_lambda_a: 2600.1729, cgs_ion: Some(IonId::FeII), band: "UV" },
    SalsaIonSpec { key: "HI", label: "H I", primary_line: "HI_1215", primary_lambda_a: 1215.6701, cgs_ion: Some(IonId::HI), band: "UV" },
    SalsaIonSpec { key: "MgII", label: "Mg II", primary_line: "MgII_2796", primary_lambda_a: 2796.3543, cgs_ion: Some(IonId::MgII), band: "UV" },
    SalsaIonSpec { key: "NII", label: "N II", primary_line: "NII_1083", primary_lambda_a: 1083.9937, cgs_ion: None, band: "UV" },
    SalsaIonSpec { key: "NIII", label: "N III", primary_line: "NIII_989", primary_lambda_a: 989.799, cgs_ion: None, band: "UV" },
    SalsaIonSpec { key: "NV", label: "N V", primary_line: "NV_1238", primary_lambda_a: 1238.821, cgs_ion: Some(IonId::NV), band: "UV" },
    SalsaIonSpec { key: "NaI", label: "Na I", primary_line: "NaI_5891", primary_lambda_a: 5891.5826, cgs_ion: None, band: "Optical" },
    SalsaIonSpec { key: "NeVIII", label: "Ne VIII", primary_line: "NeVIII_770", primary_lambda_a: 770.4090, cgs_ion: Some(IonId::NeVIII), band: "EUV" },
    SalsaIonSpec { key: "OI", label: "O I", primary_line: "OI_1302", primary_lambda_a: 1302.1685, cgs_ion: Some(IonId::OI), band: "UV" },
    SalsaIonSpec { key: "OVI", label: "O VI", primary_line: "OVI_1031", primary_lambda_a: 1031.9261, cgs_ion: Some(IonId::OVI), band: "UV" },
    SalsaIonSpec { key: "OVII", label: "O VII", primary_line: "OVII_21", primary_lambda_a: 21.6019, cgs_ion: Some(IonId::OVII), band: "X-ray" },
    // Stronger Lya1 component (OVIII_18b, 18.9671 A, f=0.2775; 2x stronger than Lya2 OVIII_18a 18.9725 A, f=0.1387).
    // Blended doublet centroid in ionization.rs is 18.9689 A (28.5 km/s from Lya1 vs 56.9 km/s from Lya2).
    SalsaIonSpec { key: "OVIII", label: "O VIII", primary_line: "OVIII_18b", primary_lambda_a: 18.9671, cgs_ion: Some(IonId::OVIII), band: "X-ray" },
    SalsaIonSpec { key: "SiII", label: "Si II", primary_line: "SiII_1260", primary_lambda_a: 1260.4221, cgs_ion: Some(IonId::SiII), band: "UV" },
    SalsaIonSpec { key: "SiIII", label: "Si III", primary_line: "SiIII_1206", primary_lambda_a: 1206.500, cgs_ion: Some(IonId::SiIII), band: "UV" },
    // Preserve TEMET's generation rest wavelength (1393.755 A) so decoded SALSA Si IV velocity grids have no zero-point shift.
    SalsaIonSpec { key: "SiIV", label: "Si IV", primary_line: "SiIV_1393", primary_lambda_a: 1393.755, cgs_ion: Some(IonId::SiIV), band: "UV" },
];

/// Atomic transition entry for `temet` SALSA line names (vacuum Å, Morton 2003 / `temet/spectra/util.py`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct SalsaLineSpec {
    pub line_name: &'static str,
    pub ion_key: &'static str,
    /// Rest-frame vacuum wavelength [Å].
    pub lambda0_a: f64,
    /// Oscillator strength `f` (dimensionless, used for AOD column density fallback).
    pub f_osc: f64,
}

/// Comprehensive atomic line table covering all primary and doublet transitions in `temet/spectra/util.py`.
pub const SALSA_LINES: &[SalsaLineSpec] = &[
    // HI Lyman series
    SalsaLineSpec { line_name: "HI_1215", ion_key: "HI", lambda0_a: 1215.6701, f_osc: 0.4164 },
    SalsaLineSpec { line_name: "HI_1025", ion_key: "HI", lambda0_a: 1025.7223, f_osc: 0.07912 },
    SalsaLineSpec { line_name: "HI_972", ion_key: "HI", lambda0_a: 972.5367, f_osc: 0.02900 },
    SalsaLineSpec { line_name: "HI_949", ion_key: "HI", lambda0_a: 949.7430, f_osc: 0.01394 },
    SalsaLineSpec { line_name: "HI_937", ion_key: "HI", lambda0_a: 937.8034, f_osc: 0.007799 },
    SalsaLineSpec { line_name: "HI_930", ion_key: "HI", lambda0_a: 930.7482, f_osc: 0.004814 },
    // CI
    SalsaLineSpec { line_name: "CI_1656", ion_key: "CI", lambda0_a: 1656.9283, f_osc: 0.1488 },
    SalsaLineSpec { line_name: "CI_1560", ion_key: "CI", lambda0_a: 1560.3092, f_osc: 0.0774 },
    SalsaLineSpec { line_name: "CI_1328", ion_key: "CI", lambda0_a: 1328.8333, f_osc: 0.0758 },
    SalsaLineSpec { line_name: "CI_1280", ion_key: "CI", lambda0_a: 1280.1353, f_osc: 0.0263 },
    SalsaLineSpec { line_name: "CI_1277", ion_key: "CI", lambda0_a: 1277.2452, f_osc: 0.0853 },
    SalsaLineSpec { line_name: "CI_1276", ion_key: "CI", lambda0_a: 1276.4822, f_osc: 0.00589 },
    SalsaLineSpec { line_name: "CI_1260", ion_key: "CI", lambda0_a: 1260.7351, f_osc: 0.0507 },
    SalsaLineSpec { line_name: "CI_1194", ion_key: "CI", lambda0_a: 1194.0635, f_osc: 0.0124 },
    SalsaLineSpec { line_name: "CI_1193", ion_key: "CI", lambda0_a: 1193.0308, f_osc: 0.0409 },
    SalsaLineSpec { line_name: "CI_1188", ion_key: "CI", lambda0_a: 1188.8332, f_osc: 0.0124 },
    // CII, CIII, CIV
    SalsaLineSpec { line_name: "CII_1334", ion_key: "CII", lambda0_a: 1334.5323, f_osc: 0.1278 },
    SalsaLineSpec { line_name: "CII_1036", ion_key: "CII", lambda0_a: 1036.3367, f_osc: 0.1180 },
    SalsaLineSpec { line_name: "CIII_977", ion_key: "CIII", lambda0_a: 977.0201, f_osc: 0.7570 },
    // Preserve TEMET util.py generation wavelengths & f_osc for SALSA decoding (velocity grid + AOD fallback).
    SalsaLineSpec { line_name: "CIV_1548", ion_key: "CIV", lambda0_a: 1548.1950, f_osc: 0.1908 },
    SalsaLineSpec { line_name: "CIV_1550", ion_key: "CIV", lambda0_a: 1550.7700, f_osc: 0.09522 },
    // NII, NIII, NV
    SalsaLineSpec { line_name: "NII_1083", ion_key: "NII", lambda0_a: 1083.9937, f_osc: 0.1110 },
    SalsaLineSpec { line_name: "NII_915", ion_key: "NII", lambda0_a: 915.6131, f_osc: 0.1600 },
    SalsaLineSpec { line_name: "NIII_989", ion_key: "NIII", lambda0_a: 989.7990, f_osc: 0.1229 },
    SalsaLineSpec { line_name: "NIII_763", ion_key: "NIII", lambda0_a: 763.3340, f_osc: 0.0815 },
    SalsaLineSpec { line_name: "NV_1238", ion_key: "NV", lambda0_a: 1238.8210, f_osc: 0.1560 },
    SalsaLineSpec { line_name: "NV_1242", ion_key: "NV", lambda0_a: 1242.8040, f_osc: 0.0777 },
    // OI, OVI, OVII, OVIII
    SalsaLineSpec { line_name: "OI_1302", ion_key: "OI", lambda0_a: 1302.1685, f_osc: 0.0480 },
    SalsaLineSpec { line_name: "OI_1039", ion_key: "OI", lambda0_a: 1039.2304, f_osc: 0.00907 },
    SalsaLineSpec { line_name: "OI_1025", ion_key: "OI", lambda0_a: 1025.7616, f_osc: 0.0203 },
    SalsaLineSpec { line_name: "OI_988", ion_key: "OI", lambda0_a: 988.7734, f_osc: 0.0465 },
    SalsaLineSpec { line_name: "OVI_1031", ion_key: "OVI", lambda0_a: 1031.9261, f_osc: 0.1325 },
    SalsaLineSpec { line_name: "OVI_1037", ion_key: "OVI", lambda0_a: 1037.6167, f_osc: 0.06580 },
    SalsaLineSpec { line_name: "OVII_21", ion_key: "OVII", lambda0_a: 21.6019, f_osc: 0.6960 },
    SalsaLineSpec { line_name: "OVII_18", ion_key: "OVII", lambda0_a: 18.6288, f_osc: 0.1460 },
    SalsaLineSpec { line_name: "OVII_17a", ion_key: "OVII", lambda0_a: 17.7680, f_osc: 0.0552 },
    SalsaLineSpec { line_name: "OVII_17b", ion_key: "OVII", lambda0_a: 17.3960, f_osc: 0.0273 },
    SalsaLineSpec { line_name: "OVIII_18a", ion_key: "OVIII", lambda0_a: 18.9725, f_osc: 0.1387 },
    SalsaLineSpec { line_name: "OVIII_18b", ion_key: "OVIII", lambda0_a: 18.9671, f_osc: 0.2775 },
    // NeVIII
    SalsaLineSpec { line_name: "NeVIII_770", ion_key: "NeVIII", lambda0_a: 770.4090, f_osc: 0.1030 },
    SalsaLineSpec { line_name: "NeVIII_780", ion_key: "NeVIII", lambda0_a: 780.3240, f_osc: 0.0505 },
    // NaI
    SalsaLineSpec { line_name: "NaI_5891", ion_key: "NaI", lambda0_a: 5891.5826, f_osc: 0.6410 },
    SalsaLineSpec { line_name: "NaI_5897", ion_key: "NaI", lambda0_a: 5897.5575, f_osc: 0.3200 },
    // MgII
    SalsaLineSpec { line_name: "MgII_2796", ion_key: "MgII", lambda0_a: 2796.3543, f_osc: 0.6155 },
    SalsaLineSpec { line_name: "MgII_2803", ion_key: "MgII", lambda0_a: 2803.5315, f_osc: 0.3058 },
    SalsaLineSpec { line_name: "MgII_1239", ion_key: "MgII", lambda0_a: 1239.9253, f_osc: 0.000632 },
    SalsaLineSpec { line_name: "MgII_1240", ion_key: "MgII", lambda0_a: 1240.3947, f_osc: 0.000316 },
    // AlII
    SalsaLineSpec { line_name: "AlII_1670", ion_key: "AlII", lambda0_a: 1670.7874, f_osc: 1.740 },
    // SiII, SiIII, SiIV
    SalsaLineSpec { line_name: "SiII_1808", ion_key: "SiII", lambda0_a: 1808.0129, f_osc: 0.00208 },
    SalsaLineSpec { line_name: "SiII_1526", ion_key: "SiII", lambda0_a: 1526.7070, f_osc: 0.1330 },
    SalsaLineSpec { line_name: "SiII_1304", ion_key: "SiII", lambda0_a: 1304.3702, f_osc: 0.0863 },
    SalsaLineSpec { line_name: "SiII_1260", ion_key: "SiII", lambda0_a: 1260.4221, f_osc: 1.180 },
    // Preserve TEMET util.py oscillator strengths (0.584 / 0.293) and Si IV generation wavelengths for SALSA decoding.
    SalsaLineSpec { line_name: "SiII_1193", ion_key: "SiII", lambda0_a: 1193.2897, f_osc: 0.5840 },
    SalsaLineSpec { line_name: "SiII_1190", ion_key: "SiII", lambda0_a: 1190.4158, f_osc: 0.2930 },
    SalsaLineSpec { line_name: "SiII_1020", ion_key: "SiII", lambda0_a: 1020.6989, f_osc: 0.0168 },
    SalsaLineSpec { line_name: "SiII_989", ion_key: "SiII", lambda0_a: 989.8731, f_osc: 0.1710 },
    SalsaLineSpec { line_name: "SiIII_1206", ion_key: "SiIII", lambda0_a: 1206.5000, f_osc: 1.630 },
    SalsaLineSpec { line_name: "SiIV_1393", ion_key: "SiIV", lambda0_a: 1393.7550, f_osc: 0.5130 },
    SalsaLineSpec { line_name: "SiIV_1402", ion_key: "SiIV", lambda0_a: 1402.7700, f_osc: 0.2540 },
    // CaII: Verner et al. 1996, as temet 0.9.3 and halosight-v1 (docs/IONS_AND_LINES.md, section 6)
    SalsaLineSpec { line_name: "CaII_3934", ion_key: "CaII", lambda0_a: 3934.777, f_osc: 0.650 },
    SalsaLineSpec { line_name: "CaII_3969", ion_key: "CaII", lambda0_a: 3969.591, f_osc: 0.322 },
    // FeI
    SalsaLineSpec { line_name: "FeI_3021", ion_key: "FeI", lambda0_a: 3021.519, f_osc: 0.104 },
    SalsaLineSpec { line_name: "FeI_2984", ion_key: "FeI", lambda0_a: 2984.440, f_osc: 0.043 },
    SalsaLineSpec { line_name: "FeI_2967", ion_key: "FeI", lambda0_a: 2967.765, f_osc: 0.0438 },
    SalsaLineSpec { line_name: "FeI_2936", ion_key: "FeI", lambda0_a: 2937.7603, f_osc: 0.0253 },
    SalsaLineSpec { line_name: "FeI_2719", ion_key: "FeI", lambda0_a: 2719.833, f_osc: 0.122 },
    SalsaLineSpec { line_name: "FeI_2523", ion_key: "FeI", lambda0_a: 2523.608, f_osc: 0.204 },
    SalsaLineSpec { line_name: "FeI_2501", ion_key: "FeI", lambda0_a: 2501.8856, f_osc: 0.0499 },
    SalsaLineSpec { line_name: "FeI_2484", ion_key: "FeI", lambda0_a: 2484.021, f_osc: 0.544 },
    SalsaLineSpec { line_name: "FeI_2298", ion_key: "FeI", lambda0_a: 2298.8768, f_osc: 0.0220 },
    SalsaLineSpec { line_name: "FeI_2166", ion_key: "FeI", lambda0_a: 2167.4534, f_osc: 0.150 },
    SalsaLineSpec { line_name: "FeI_1934", ion_key: "FeI", lambda0_a: 1934.535, f_osc: 0.068 },
    // FeII
    SalsaLineSpec { line_name: "FeII_2600", ion_key: "FeII", lambda0_a: 2600.1729, f_osc: 0.2394 },
    SalsaLineSpec { line_name: "FeII_2586", ion_key: "FeII", lambda0_a: 2586.6500, f_osc: 0.06918 },
    SalsaLineSpec { line_name: "FeII_2382", ion_key: "FeII", lambda0_a: 2382.7652, f_osc: 0.3200 },
    SalsaLineSpec { line_name: "FeII_2374", ion_key: "FeII", lambda0_a: 2374.4612, f_osc: 0.03130 },
    SalsaLineSpec { line_name: "FeII_2344", ion_key: "FeII", lambda0_a: 2344.2139, f_osc: 0.1142 },
    SalsaLineSpec { line_name: "FeII_2260", ion_key: "FeII", lambda0_a: 2260.7805, f_osc: 0.00244 },
    SalsaLineSpec { line_name: "FeII_1611", ion_key: "FeII", lambda0_a: 1611.2005, f_osc: 0.00138 },
    SalsaLineSpec { line_name: "FeII_1608", ion_key: "FeII", lambda0_a: 1608.4511, f_osc: 0.05770 },
    SalsaLineSpec { line_name: "FeII_1260", ion_key: "FeII", lambda0_a: 1260.5330, f_osc: 0.02400 },
    SalsaLineSpec { line_name: "FeII_1144", ion_key: "FeII", lambda0_a: 1144.9379, f_osc: 0.08300 },
    SalsaLineSpec { line_name: "FeII_1143", ion_key: "FeII", lambda0_a: 1143.2260, f_osc: 0.01920 },
    SalsaLineSpec { line_name: "FeII_1125", ion_key: "FeII", lambda0_a: 1125.4477, f_osc: 0.01560 },
    SalsaLineSpec { line_name: "FeII_1121", ion_key: "FeII", lambda0_a: 1121.9748, f_osc: 0.02900 },
    SalsaLineSpec { line_name: "FeII_1096", ion_key: "FeII", lambda0_a: 1096.8769, f_osc: 0.03270 },
    SalsaLineSpec { line_name: "FeII_1081", ion_key: "FeII", lambda0_a: 1081.8748, f_osc: 0.01260 },
    SalsaLineSpec { line_name: "FeII_1063a", ion_key: "FeII", lambda0_a: 1063.9718, f_osc: 0.00475 },
    SalsaLineSpec { line_name: "FeII_1063b", ion_key: "FeII", lambda0_a: 1063.1764, f_osc: 0.05470 },
    SalsaLineSpec { line_name: "FeII_926", ion_key: "FeII", lambda0_a: 926.2257, f_osc: 0.00200 },
];

/// Complete serializable SALSA registry bundle for API discovery (`GET /api/tng/spectra/catalog`).
#[derive(Debug, Clone, Serialize)]
pub struct SalsaRegistryCatalog {
    pub simulations: Vec<SalsaSimulationSpec>,
    pub redshifts: Vec<SalsaEpochSpec>,
    pub instruments: Vec<SalsaInstrumentSpec>,
    pub ions: Vec<SalsaIonSpec>,
    pub sightline_configs: Vec<SalsaSightlineConfigSpec>,
    pub integral_fields: Vec<SalsaIntegralFieldSpec>,
}

/// Return the full static IllustrisTNG SALSA registry catalog.
pub fn salsa_registry_catalog() -> SalsaRegistryCatalog {
    SalsaRegistryCatalog {
        simulations: SALSA_SIMULATIONS.to_vec(),
        redshifts: SALSA_REDSHIFTS.to_vec(),
        instruments: SALSA_INSTRUMENTS.to_vec(),
        ions: SALSA_IONS.to_vec(),
        sightline_configs: SALSA_SIGHTLINE_CONFIGS.to_vec(),
        integral_fields: SALSA_INTEGRAL_FIELDS.to_vec(),
    }
}

/// Look up a SALSA simulation specification by name (case-insensitive).
pub fn salsa_simulation_spec(name: &str) -> Option<&'static SalsaSimulationSpec> {
    let key = name.trim();
    SALSA_SIMULATIONS
        .iter()
        .find(|s| s.name.eq_ignore_ascii_case(key))
}

/// Look up a SALSA redshift epoch by redshift value (within tolerance `0.02`).
pub fn salsa_epoch_by_redshift(z: f64) -> Option<&'static SalsaEpochSpec> {
    SALSA_REDSHIFTS
        .iter()
        .find(|e| (e.redshift - z).abs() <= 0.02)
}

/// Look up a SALSA redshift epoch by TNG snapshot number.
pub fn salsa_epoch_by_tng_snapshot(snap: u32) -> Option<&'static SalsaEpochSpec> {
    SALSA_REDSHIFTS.iter().find(|e| e.tng_snapshot == snap)
}

/// Look up a SALSA instrument specification by key (case-insensitive).
pub fn salsa_instrument_spec(key: &str) -> Option<&'static SalsaInstrumentSpec> {
    let k = key.trim();
    SALSA_INSTRUMENTS
        .iter()
        .find(|i| i.key.eq_ignore_ascii_case(k))
}

/// Look up a SALSA ion specification by key (case-insensitive).
pub fn salsa_ion_spec(key: &str) -> Option<&'static SalsaIonSpec> {
    let k = key.trim();
    SALSA_IONS.iter().find(|i| i.key.eq_ignore_ascii_case(k))
}

/// Look up a SALSA sightline config specification by key (case-insensitive).
pub fn salsa_sightline_config_spec(key: &str) -> Option<&'static SalsaSightlineConfigSpec> {
    let k = key.trim();
    SALSA_SIGHTLINE_CONFIGS
        .iter()
        .find(|c| c.key.eq_ignore_ascii_case(k))
}

/// Look up a SALSA LOS integral field specification (`"dm"` or `"frm"`).
pub fn salsa_integral_field_spec(key: &str) -> Option<&'static SalsaIntegralFieldSpec> {
    let k = key.trim();
    SALSA_INTEGRAL_FIELDS
        .iter()
        .find(|f| f.key.eq_ignore_ascii_case(k))
}

/// Normalize a `temet` line name (e.g. `"MgII 2796"`, `"OVI_1032"`, `"Lya"`) and look up its [`SalsaLineSpec`].
pub fn salsa_line_spec(line_name: &str) -> Option<&'static SalsaLineSpec> {
    let norm = line_name.trim().replace(' ', "_");
    if norm.eq_ignore_ascii_case("Lya") || norm.eq_ignore_ascii_case("LyA") {
        return SALSA_LINES.iter().find(|l| l.line_name == "HI_1215");
    }
    // Common alias: OVI_1032 -> OVI_1031 (1031.9261 Å is sometimes labelled 1032 in literature)
    if norm.eq_ignore_ascii_case("OVI_1032") {
        return SALSA_LINES.iter().find(|l| l.line_name == "OVI_1031");
    }
    if norm.eq_ignore_ascii_case("OVI_1038") {
        return SALSA_LINES.iter().find(|l| l.line_name == "OVI_1037");
    }
    if norm.eq_ignore_ascii_case("HI_1216") {
        return SALSA_LINES.iter().find(|l| l.line_name == "HI_1215");
    }
    if let Some(exact) = SALSA_LINES
        .iter()
        .find(|l| l.line_name.eq_ignore_ascii_case(&norm))
    {
        return Some(exact);
    }
    // Fallback ONLY for bare ion keys (no `_` transition suffix, e.g. `"MgII"` or `"OVI"`).
    // Never silently alias an unlisted transition like `"FeII_9999"` to the ion's primary line!
    if !norm.contains('_') {
        if let Some(ion) = salsa_ion_spec(&norm) {
            return SALSA_LINES
                .iter()
                .find(|l| l.line_name.eq_ignore_ascii_case(ion.primary_line));
        }
    }
    None
}

/// Map a `temet` line name (e.g. `"MgII_2796"`, `"OVI 1032"`, `"Lya"`, `"HI_1215"`) to CGS [`IonId`].
/// Returns `None` for the 7 SALSA ions outside CGS's 16-ion canonical set (`AlII`, `CI`, `CaII`,
/// `FeI`, `NII`, `NIII`, `NaI`) or unknown names.
pub fn map_temet_line_to_ion(line_name: &str) -> Option<IonId> {
    let norm = line_name.trim().replace(' ', "_");
    if norm.eq_ignore_ascii_case("Lya") || norm.eq_ignore_ascii_case("LyA") {
        return Some(IonId::HI);
    }
    let ion_prefix = norm.split('_').next().unwrap_or(&norm);
    salsa_ion_spec(ion_prefix).and_then(|s| s.cgs_ion)
}

/// Look up the rest-frame vacuum wavelength [Å] for a `temet` line name.
pub fn temet_line_rest_wavelength_a(line_name: &str) -> Option<f64> {
    salsa_line_spec(line_name).map(|l| l.lambda0_a)
}

// ============================================================================
// 2. Exact Filename & TNG Web API Path Builders
// ============================================================================

/// Build the TNG Web API filename: `abs_spectra_{sim}_z{z_tag}_{config}_{instrument}_{ion}.{ext}`.
pub fn build_abs_spectra_filename(
    sim: &str,
    z_tag: &str,
    config: &str,
    instrument: &str,
    ion: &str,
    ext: &str,
) -> String {
    let clean_ext = ext.trim_start_matches('.');
    format!("abs_spectra_{sim}_z{z_tag}_{config}_{instrument}_{ion}.{clean_ext}")
}

/// Build the TNG Web API relative path for a spectra file or single-spectrum `?index={idx}` query.
pub fn build_abs_spectra_api_path(
    sim: &str,
    z_tag: &str,
    config: &str,
    instrument: &str,
    ion: &str,
    ext: &str,
    index: Option<&str>,
) -> String {
    let fname = build_abs_spectra_filename(sim, z_tag, config, instrument, ion, ext);
    match index {
        Some(idx) if !idx.trim().is_empty() => {
            format!("/api/{sim}/files/{fname}?index={}", idx.trim())
        }
        _ => format!("/api/{sim}/files/{fname}"),
    }
}

/// Build the local/JupyterLab combined filename:
/// `spectra_{sim}_z{z_tag}_{config}_{instrument}_{ion}_combined.hdf5`.
pub fn build_local_combined_filename(
    sim: &str,
    z_tag: &str,
    config: &str,
    instrument: &str,
    ion: &str,
) -> String {
    format!("spectra_{sim}_z{z_tag}_{config}_{instrument}_{ion}_combined.hdf5")
}

/// Build the LOS integral filename: `integral_{sim}_z{z_tag}_{config}_{field}.hdf5`.
pub fn build_integral_filename(sim: &str, z_tag: &str, config: &str, field: &str) -> String {
    format!("integral_{sim}_z{z_tag}_{config}_{field}.hdf5")
}

/// Build the TNG Web API path for a LOS integral file (`dm` or `frm`).
pub fn build_integral_api_path(sim: &str, z_tag: &str, config: &str, field: &str) -> String {
    let fname = build_integral_filename(sim, z_tag, config, field);
    format!("/api/{sim}/files/{fname}")
}

/// Build the Voronoi sightline intersection filename:
/// `voronoi_{rays_type}_{sim}_n{n_rays_per_dim}d{axis}_{snap:03}.hdf5`.
pub fn build_voronoi_sightline_filename(
    rays_type: &str,
    sim: &str,
    n_rays_per_dim: usize,
    axis: u8,
    snap: u32,
) -> String {
    format!("voronoi_{rays_type}_{sim}_n{n_rays_per_dim}d{axis}_{snap:03}.hdf5")
}

/// Build the TNG Web API path for a Voronoi sightline file (optionally with `?index={N}`).
pub fn build_voronoi_sightline_api_path(
    rays_type: &str,
    sim: &str,
    n_rays_per_dim: usize,
    axis: u8,
    snap: u32,
    index: Option<usize>,
) -> String {
    let fname = build_voronoi_sightline_filename(rays_type, sim, n_rays_per_dim, axis, snap);
    match index {
        Some(idx) => format!("/api/{sim}/files/{fname}?index={idx}"),
        None => format!("/api/{sim}/files/{fname}"),
    }
}

/// Parsed components of a SALSA `abs_spectra_*` or `spectra_*_combined` filename.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ParsedSalsaFilename {
    pub sim: String,
    pub z_tag: String,
    pub redshift: f64,
    pub config: String,
    pub instrument: String,
    pub ion: String,
    pub ext: String,
    pub is_integral: bool,
}

/// Parse an `abs_spectra_*.{ext}`, `spectra_*_combined.hdf5`, or `integral_*.hdf5` filename.
pub fn parse_salsa_filename(filename: &str) -> Option<ParsedSalsaFilename> {
    let base = filename.rsplit(['/', '\\']).next().unwrap_or(filename).trim();
    let (stem, ext) = base.rsplit_once('.')?;
    if ext.is_empty() || ext == "." || ext == ".." {
        return None;
    }

    if let Some(rest) = stem.strip_prefix("integral_") {
        // integral_{sim}_z{z}_{config}_{field}
        let parts: Vec<&str> = rest.split('_').collect();
        if parts.len() != 4 {
            return None;
        }
        let z_tag = parts[1].strip_prefix('z')?;
        let redshift: f64 = z_tag.parse().ok()?;
        if !redshift.is_finite() || redshift < 0.0 {
            return None;
        }
        if [parts[0], parts[2], parts[3]]
            .iter()
            .any(|p| p.is_empty() || *p == "." || *p == "..")
        {
            return None;
        }
        return Some(ParsedSalsaFilename {
            sim: parts[0].to_string(),
            z_tag: z_tag.to_string(),
            redshift,
            config: parts[2].to_string(),
            instrument: String::new(),
            ion: parts[3].to_string(),
            ext: ext.to_string(),
            is_integral: true,
        });
    }

    let body = if let Some(r) = stem.strip_prefix("abs_spectra_") {
        r
    } else {
        let r = stem.strip_prefix("spectra_")?;
        r.strip_suffix("_combined").unwrap_or(r)
    };

    // {sim}_z{z}_{config}_{instrument}_{ion}
    // Note: sim, config, and instrument use hyphens (never underscores), so '_' splits cleanly.
    let parts: Vec<&str> = body.split('_').collect();
    if parts.len() != 5 {
        return None;
    }
    let z_tag = parts[1].strip_prefix('z')?;
    let redshift: f64 = z_tag.parse().ok()?;
    if !redshift.is_finite() || redshift < 0.0 {
        return None;
    }
    if [parts[0], parts[2], parts[3], parts[4]]
        .iter()
        .any(|p| p.is_empty() || *p == "." || *p == "..")
    {
        return None;
    }

    Some(ParsedSalsaFilename {
        sim: parts[0].to_string(),
        z_tag: z_tag.to_string(),
        redshift,
        config: parts[2].to_string(),
        instrument: parts[3].to_string(),
        ion: parts[4].to_string(),
        ext: ext.to_string(),
        is_integral: false,
    })
}

// ============================================================================
// 3. Exact Unit Conversions, Periodic Geometry & O(1) Full-Box Grid Matcher
// ============================================================================

/// Convert an observed-frame vacuum wavelength [Å] to velocity [km/s] relative to
/// rest wavelength `lambda0_a` at snapshot redshift `redshift`:
/// $v_{\rm kms} = c \cdot (\lambda_{\rm obs} / (\lambda_0 (1 + z)) - 1)$.
#[inline]
pub fn obs_wave_to_velocity_kms(wave_obs_a: f64, lambda0_a: f64, redshift: f64) -> f64 {
    let denom = lambda0_a * (1.0 + redshift);
    if !wave_obs_a.is_finite() || denom <= 0.0 || !denom.is_finite() {
        return 0.0;
    }
    let v = C_LIGHT_KMS * (wave_obs_a / denom - 1.0);
    if v.is_finite() { v } else { 0.0 }
}

/// Convert a slice of observed-frame vacuum wavelengths [Å] to velocity [km/s].
pub fn obs_wave_grid_to_velocity_kms(
    wave_obs_a: &[f64],
    lambda0_a: f64,
    redshift: f64,
) -> Vec<f64> {
    let denom = lambda0_a * (1.0 + redshift);
    if denom <= 0.0 || !denom.is_finite() {
        return vec![0.0; wave_obs_a.len()];
    }
    let inv_denom = 1.0 / denom;
    if !inv_denom.is_finite() {
        return vec![0.0; wave_obs_a.len()];
    }
    wave_obs_a
        .iter()
        .map(|&w| {
            if !w.is_finite() {
                return 0.0;
            }
            let v = C_LIGHT_KMS * (w * inv_denom - 1.0);
            if v.is_finite() { v } else { 0.0 }
        })
        .collect()
}

/// Convert observed-frame equivalent width [Å] to rest-frame equivalent width [Å]:
/// $\mathrm{EW}_{\rm rest} = \mathrm{EW}_{\rm obs} / (1 + z)$.
#[inline]
pub fn obs_ew_to_rest_ew_angstrom(ew_obs_a: f64, redshift: f64) -> f64 {
    let denom = 1.0 + redshift;
    if !ew_obs_a.is_finite() || !denom.is_finite() || denom <= 0.0 {
        return 0.0;
    }
    let out = ew_obs_a / denom;
    if out.is_finite() { out } else { 0.0 }
}

/// Convert comoving simulation length [`ckpc/h`] to physical kpc via $a / h = 1 / ((1 + z) h)$.
#[inline]
pub fn ckpc_h_to_physical_kpc(val_ckpc_h: f64, redshift: f64, little_h: f64) -> f64 {
    let denom = (1.0 + redshift) * little_h;
    if !val_ckpc_h.is_finite() || !denom.is_finite() || denom <= 0.0 {
        return 0.0;
    }
    let out = val_ckpc_h / denom;
    if out.is_finite() { out } else { 0.0 }
}

/// Convert physical kpc to comoving simulation length [`ckpc/h`].
/// Finite positive/negative overflow saturates to `f64::MAX`/`f64::MIN` instead of returning `0.0`.
#[inline]
pub fn physical_kpc_to_ckpc_h(val_kpc: f64, redshift: f64, little_h: f64) -> f64 {
    let scale = (1.0 + redshift) * little_h;
    if !val_kpc.is_finite() || !scale.is_finite() || scale <= 0.0 {
        return 0.0;
    }
    let out = val_kpc * scale;
    if out.is_finite() {
        out
    } else if val_kpc > 0.0 {
        f64::MAX
    } else if val_kpc < 0.0 {
        f64::MIN
    } else {
        0.0
    }
}

/// Minimum-image periodic displacement in `[-box_size/2, +box_size/2)`.
/// When `box_size <= 0.0`, returns `delta` unchanged (non-periodic).
#[inline]
pub fn periodic_min_image(delta: f64, box_size: f64) -> f64 {
    if !delta.is_finite() || box_size <= 0.0 || !box_size.is_finite() {
        return delta;
    }
    let half = 0.5 * box_size;
    let r = delta.rem_euclid(box_size);
    if r >= box_size || r == 0.0 {
        0.0
    } else if r >= half {
        r - box_size
    } else {
        r
    }
}

/// Normalize a 3D direction vector; defaults to `[0.0, 0.0, 1.0]` if degenerate.
#[inline]
pub fn normalize_dir3(v: [f64; 3]) -> [f64; 3] {
    let n = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if n > 1e-15 && n.is_finite() {
        [v[0] / n, v[1] / n, v[2] / n]
    } else {
        [0.0, 0.0, 1.0]
    }
}

/// Construct a deterministic right-handed orthonormal basis `(e1, e2)` in the sky plane
/// perpendicular to `ray_dir`, reducing to `e1 = (+1, 0, 0), e2 = (0, +1, 0)` when
/// `ray_dir = (0, 0, +1)` so existing `+z` azimuth conventions are preserved.
#[inline]
pub fn sky_plane_basis(ray_dir: [f64; 3]) -> ([f64; 3], [f64; 3]) {
    let d = normalize_dir3(ray_dir);
    let ref_v = if d[0].abs() < 0.9 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    let dot = ref_v[0] * d[0] + ref_v[1] * d[1] + ref_v[2] * d[2];
    let raw_e1 = [
        ref_v[0] - dot * d[0],
        ref_v[1] - dot * d[1],
        ref_v[2] - dot * d[2],
    ];
    let e1_norm = (raw_e1[0] * raw_e1[0] + raw_e1[1] * raw_e1[1] + raw_e1[2] * raw_e1[2]).sqrt();
    let e1 = [raw_e1[0] / e1_norm, raw_e1[1] / e1_norm, raw_e1[2] / e1_norm];
    let e2 = [
        d[1] * e1[2] - d[2] * e1[1],
        d[2] * e1[0] - d[0] * e1[2],
        d[0] * e1[1] - d[1] * e1[0],
    ];
    (e1, e2)
}

/// Compute the azimuthal angle [deg, `0..360`) of displacement vector `offset` in the
/// sky plane perpendicular to `ray_dir`.
#[inline]
pub fn sky_plane_azimuth_deg(offset: [f64; 3], ray_dir: [f64; 3]) -> f64 {
    let (e1, e2) = sky_plane_basis(ray_dir);
    let c1 = offset[0] * e1[0] + offset[1] * e1[1] + offset[2] * e1[2];
    let c2 = offset[0] * e2[0] + offset[1] * e2[1] + offset[2] * e2[2];
    let deg = c2.atan2(c1).to_degrees().rem_euclid(360.0);
    if !deg.is_finite() || deg >= 360.0 {
        0.0
    } else {
        deg
    }
}

/// Compute the 2D periodic impact parameter `b_kpc` (perpendicular to `ray_dir`) and the
/// perpendicular displacement vector [physical kpc] from `subhalo_pos_ckpc_h` to `ray_pos_ckpc_h`.
///
/// For oblique rays in a periodic box (`box_size_ckpc_h > 0`), minimizes perpendicular distance
/// across the adjacent periodic image shifts `{-1, 0, +1}^3`.
pub fn periodic_impact_parameter_2d_kpc(
    ray_pos_ckpc_h: [f64; 3],
    subhalo_pos_ckpc_h: [f64; 3],
    ray_dir: [f64; 3],
    box_size_ckpc_h: f64,
    redshift: f64,
    little_h: f64,
) -> (f64, [f64; 3]) {
    let d_hat = normalize_dir3(ray_dir);
    let periodic = box_size_ckpc_h > 0.0 && box_size_ckpc_h.is_finite();
    let base = [
        periodic_min_image(ray_pos_ckpc_h[0] - subhalo_pos_ckpc_h[0], box_size_ckpc_h),
        periodic_min_image(ray_pos_ckpc_h[1] - subhalo_pos_ckpc_h[1], box_size_ckpc_h),
        periodic_min_image(ray_pos_ckpc_h[2] - subhalo_pos_ckpc_h[2], box_size_ckpc_h),
    ];
    let perp_for = |v: [f64; 3]| -> ([f64; 3], f64) {
        let proj = v[0] * d_hat[0] + v[1] * d_hat[1] + v[2] * d_hat[2];
        let p = [
            v[0] - proj * d_hat[0],
            v[1] - proj * d_hat[1],
            v[2] - proj * d_hat[2],
        ];
        let d2 = p[0] * p[0] + p[1] * p[1] + p[2] * p[2];
        (p, d2)
    };

    let (mut best_perp, mut best_d2) = perp_for(base);
    let is_oblique = d_hat[0].abs().max(d_hat[1].abs()).max(d_hat[2].abs()) < 1.0 - 1e-12;
    if periodic && is_oblique {
        for sx in -1..=1 {
            for sy in -1..=1 {
                for sz in -1..=1 {
                    if sx == 0 && sy == 0 && sz == 0 {
                        continue;
                    }
                    let shifted = [
                        base[0] + (sx as f64) * box_size_ckpc_h,
                        base[1] + (sy as f64) * box_size_ckpc_h,
                        base[2] + (sz as f64) * box_size_ckpc_h,
                    ];
                    let (p, d2) = perp_for(shifted);
                    if d2 + 1e-12 * best_d2 < best_d2 {
                        best_d2 = d2;
                        best_perp = p;
                    }
                }
            }
        }
    }

    let perp_phys = [
        ckpc_h_to_physical_kpc(best_perp[0], redshift, little_h),
        ckpc_h_to_physical_kpc(best_perp[1], redshift, little_h),
        ckpc_h_to_physical_kpc(best_perp[2], redshift, little_h),
    ];
    let b_kpc = (perp_phys[0] * perp_phys[0]
        + perp_phys[1] * perp_phys[1]
        + perp_phys[2] * perp_phys[2])
        .sqrt();
    (b_kpc, perp_phys)
}

/// Cutout-centered 3D sightline geometry derived from a SALSA full-box or zoom-halo ray.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CutoutRayGeometry {
    /// Impact parameter `b` from the subhalo center [physical kpc].
    pub b_kpc: f64,
    /// Azimuthal angle in the sky plane perpendicular to `ray_dir` [deg, `0..360`).
    pub azimuth_deg: f64,
    /// Clipped entry point in cutout-centered physical coordinates [kpc].
    pub p0_kpc: [f64; 3],
    /// Clipped exit point in cutout-centered physical coordinates [kpc].
    pub p1_kpc: [f64; 3],
    /// Full unclipped SALSA ray path length [physical kpc].
    pub full_ray_length_kpc: f64,
    /// Ready-to-cast CGS [`RaySpec`] with `hubble_flow: true`.
    pub ray_spec: RaySpec,
}

/// Convert a SALSA sightline (`ray_pos`, `ray_dir`, `ray_total_dl` in `ckpc/h`) into a
/// subhalo-centered physical-kpc [`CutoutRayGeometry`] and [`RaySpec`] (with `hubble_flow: true`).
///
/// - When `0 < ray_total_dl < box_size` (or `ray_total_dl > 0` in a non-periodic box), treats the
///   ray as a finite segment `[0, ray_total_dl]` along `ray_dir`, clamping the closest-approach
///   parameter to the physical segment bounds (minimizing over adjacent periodic shifts
///   `{-1, 0, +1}^3` when `box_size > 0`) and clipping `p0_kpc` / `p1_kpc` to the intersection of
///   the cutout window with the actual segment.
/// - Otherwise (full-box periodic ray), treats the ray as a periodic line (minimizing oblique
///   distance over `{-1, 0, +1}^3`) and clips symmetrically around the closest approach.
#[allow(clippy::too_many_arguments)]
pub fn temet_ray_to_cutout_rayspec(
    ray_pos_ckpc_h: [f64; 3],
    ray_dir: [f64; 3],
    ray_total_dl_ckpc_h: f64,
    subhalo_pos_ckpc_h: [f64; 3],
    box_size_ckpc_h: f64,
    redshift: f64,
    little_h: f64,
    cutout_half_extent_kpc: f64,
) -> CutoutRayGeometry {
    let d_hat = normalize_dir3(ray_dir);
    let periodic = box_size_ckpc_h > 0.0 && box_size_ckpc_h.is_finite();
    let has_positive_dl = ray_total_dl_ckpc_h.is_finite() && ray_total_dl_ckpc_h > 0.0;
    let is_finite_segment =
        has_positive_dl && (!periodic || ray_total_dl_ckpc_h < box_size_ckpc_h - 1e-9 * box_size_ckpc_h);

    let full_ray_length_kpc = if has_positive_dl {
        ckpc_h_to_physical_kpc(ray_total_dl_ckpc_h, redshift, little_h).max(0.0)
    } else {
        0.0
    };

    let (b_kpc, azimuth_deg, p0_kpc, p1_kpc, length_kpc) = if is_finite_segment {
        let half_dl = 0.5 * ray_total_dl_ckpc_h;
        let mid_ckpc_h = [
            ray_pos_ckpc_h[0] + half_dl * d_hat[0],
            ray_pos_ckpc_h[1] + half_dl * d_hat[1],
            ray_pos_ckpc_h[2] + half_dl * d_hat[2],
        ];
        let base_mid = [
            periodic_min_image(mid_ckpc_h[0] - subhalo_pos_ckpc_h[0], box_size_ckpc_h),
            periodic_min_image(mid_ckpc_h[1] - subhalo_pos_ckpc_h[1], box_size_ckpc_h),
            periodic_min_image(mid_ckpc_h[2] - subhalo_pos_ckpc_h[2], box_size_ckpc_h),
        ];
        let eval_seg = |m: [f64; 3]| -> (f64, [f64; 3], f64) {
            let u_unclamped = -(m[0] * d_hat[0] + m[1] * d_hat[1] + m[2] * d_hat[2]);
            let u = u_unclamped.clamp(-half_dl, half_dl);
            let c = [
                m[0] + u * d_hat[0],
                m[1] + u * d_hat[1],
                m[2] + u * d_hat[2],
            ];
            let d2 = c[0] * c[0] + c[1] * c[1] + c[2] * c[2];
            (u, c, d2)
        };

        let (mut best_u, mut best_closest, mut best_d2) = eval_seg(base_mid);
        let mut best_mid = base_mid;
        if periodic {
            for sx in -1..=1 {
                for sy in -1..=1 {
                    for sz in -1..=1 {
                        if sx == 0 && sy == 0 && sz == 0 {
                            continue;
                        }
                        let shifted_mid = [
                            base_mid[0] + (sx as f64) * box_size_ckpc_h,
                            base_mid[1] + (sy as f64) * box_size_ckpc_h,
                            base_mid[2] + (sz as f64) * box_size_ckpc_h,
                        ];
                        let (u, c, d2) = eval_seg(shifted_mid);
                        if d2 + 1e-12 * best_d2 < best_d2 {
                            best_d2 = d2;
                            best_u = u;
                            best_closest = c;
                            best_mid = shifted_mid;
                        }
                    }
                }
            }
        }

        let mid_phys = [
            ckpc_h_to_physical_kpc(best_mid[0], redshift, little_h),
            ckpc_h_to_physical_kpc(best_mid[1], redshift, little_h),
            ckpc_h_to_physical_kpc(best_mid[2], redshift, little_h),
        ];
        let closest_phys = [
            ckpc_h_to_physical_kpc(best_closest[0], redshift, little_h),
            ckpc_h_to_physical_kpc(best_closest[1], redshift, little_h),
            ckpc_h_to_physical_kpc(best_closest[2], redshift, little_h),
        ];
        let b = (closest_phys[0] * closest_phys[0]
            + closest_phys[1] * closest_phys[1]
            + closest_phys[2] * closest_phys[2])
            .sqrt();
        let az = sky_plane_azimuth_deg(closest_phys, d_hat);
        let half_seg_kpc = 0.5 * full_ray_length_kpc;
        let u_star_kpc = ckpc_h_to_physical_kpc(best_u, redshift, little_h);
        let (u0_kpc, u1_kpc) = if cutout_half_extent_kpc > 0.0 && cutout_half_extent_kpc.is_finite() {
            (
                (u_star_kpc - cutout_half_extent_kpc).max(-half_seg_kpc),
                (u_star_kpc + cutout_half_extent_kpc).min(half_seg_kpc),
            )
        } else {
            (-half_seg_kpc, half_seg_kpc)
        };
        let p0 = [
            mid_phys[0] + u0_kpc * d_hat[0],
            mid_phys[1] + u0_kpc * d_hat[1],
            mid_phys[2] + u0_kpc * d_hat[2],
        ];
        let p1 = [
            mid_phys[0] + u1_kpc * d_hat[0],
            mid_phys[1] + u1_kpc * d_hat[1],
            mid_phys[2] + u1_kpc * d_hat[2],
        ];
        let len = (u1_kpc - u0_kpc).max(0.0);
        (b, az, p0, p1, len)
    } else {
        let (b, perp) = periodic_impact_parameter_2d_kpc(
            ray_pos_ckpc_h,
            subhalo_pos_ckpc_h,
            d_hat,
            box_size_ckpc_h,
            redshift,
            little_h,
        );
        let az = sky_plane_azimuth_deg(perp, d_hat);
        let half_len = if cutout_half_extent_kpc > 0.0 && cutout_half_extent_kpc.is_finite() {
            if full_ray_length_kpc > 0.0 {
                cutout_half_extent_kpc.min(0.5 * full_ray_length_kpc)
            } else {
                cutout_half_extent_kpc
            }
        } else {
            0.5 * full_ray_length_kpc
        };
        let p0 = [
            perp[0] - half_len * d_hat[0],
            perp[1] - half_len * d_hat[1],
            perp[2] - half_len * d_hat[2],
        ];
        let p1 = [
            perp[0] + half_len * d_hat[0],
            perp[1] + half_len * d_hat[1],
            perp[2] + half_len * d_hat[2],
        ];
        (b, az, p0, p1, 2.0 * half_len)
    };

    let ray_spec = RaySpec {
        origin_kpc: p0_kpc,
        direction: d_hat,
        length_kpc,
        step_kpc: None,
        num_samples: None,
        redshift: Some(redshift),
        hubble_flow: true,
    };

    CutoutRayGeometry {
        b_kpc,
        azimuth_deg,
        p0_kpc,
        p1_kpc,
        full_ray_length_kpc,
        ray_spec,
    }
}

/// Default spatial tiling per sky dimension used by `temet`'s 16-chunk `n1000d2-fullbox`
/// (`4 x 4 = 16` tiles of `250 x 250 = 62,500` rays concatenated sequentially by `concat_spectra`).
pub const SALSA_FULLBOX_TILES_PER_DIM: usize = 4;

/// One matched sightline from the O(1) uniform full-box grid solver (`n1000d2-fullbox`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UniformGridRayMatch {
    /// Global 1D spectrum index in the concatenated SALSA catalog, directly usable in `?index=N`.
    pub ray_index: usize,
    pub ix: usize,
    pub iy: usize,
    /// Ray starting position in box coordinates [`ckpc/h`].
    pub ray_pos_ckpc_h: [f64; 3],
    /// Periodic 2D impact parameter from the subhalo center [physical kpc].
    pub b_kpc: f64,
    /// Azimuthal angle in the `(x, y)` sky plane [deg, `0..360`).
    pub azimuth_deg: f64,
}

/// Compute the global 1D spectrum index for grid cell `(ix, iy)` on an `n_per_dim x n_per_dim`
/// uniform full-box grid concatenated across `n_tiles_per_dim x n_tiles_per_dim` spatial tiles
/// (`temet`'s `generate_rays_voronoi_fullbox` + `concat_spectra` layout).
///
/// - For SALSA 16-chunk `n1000d2-fullbox`, pass `n_tiles_per_dim = 4` (`SALSA_FULLBOX_TILES_PER_DIM`):
///   `tile_n = n_per_dim / 4`, `tile_idx = (ix / tile_n) * 4 + (iy / tile_n)`,
///   `local_idx = (ix % tile_n) * tile_n + (iy % tile_n)`,
///   `global_idx = tile_idx * (tile_n * tile_n) + local_idx`.
/// - For an unsplit uniform grid, pass `n_tiles_per_dim = 1` (reduces to `ix * n_per_dim + iy`).
#[inline]
pub fn uniform_fullbox_ray_index(
    ix: usize,
    iy: usize,
    n_per_dim: usize,
    n_tiles_per_dim: usize,
) -> usize {
    if n_per_dim == 0 || n_tiles_per_dim <= 1 || !n_per_dim.is_multiple_of(n_tiles_per_dim) {
        return ix.saturating_mul(n_per_dim).saturating_add(iy);
    }
    let tile_n = n_per_dim / n_tiles_per_dim;
    if tile_n == 0 {
        return ix.saturating_mul(n_per_dim).saturating_add(iy);
    }
    let tx = ix / tile_n;
    let ty = iy / tile_n;
    let lx = ix % tile_n;
    let ly = iy % tile_n;
    let tile_idx = tx
        .saturating_mul(n_tiles_per_dim)
        .saturating_add(ty);
    let local_idx = lx.saturating_mul(tile_n).saturating_add(ly);
    tile_idx
        .saturating_mul(tile_n.saturating_mul(tile_n))
        .saturating_add(local_idx)
}

/// Compute the `(x, y, 0.0)` starting position [`ckpc/h`] of ray `(ix, iy)` on a uniform
/// `n_per_dim x n_per_dim` full-box grid along $\hat{z}$ (`n1000d2-fullbox`).
#[inline]
pub fn uniform_fullbox_ray_pos(
    ix: usize,
    iy: usize,
    n_per_dim: usize,
    box_size_ckpc_h: f64,
    cell_centered: bool,
) -> [f64; 3] {
    if n_per_dim == 0 || !box_size_ckpc_h.is_finite() || box_size_ckpc_h <= 0.0 {
        return [0.0, 0.0, 0.0];
    }
    let dx = box_size_ckpc_h / (n_per_dim as f64);
    let offset = if cell_centered { 0.5 } else { 0.0 };
    [
        ((ix as f64) + offset) * dx,
        ((iy as f64) + offset) * dx,
        0.0,
    ]
}

/// O(1)-per-candidate subhalo-to-ray-index matcher for `n1000d2-fullbox` (`1000 x 1000` uniform
/// grid along $\hat{z}$).
///
/// Pass `n_tiles_per_dim = SALSA_FULLBOX_TILES_PER_DIM` (`4`) for `temet`'s 16-chunk concatenated
/// SALSA catalogs (`4 x 4` spatial tiles of `250 x 250` rays, `cell_centered = false`), or
/// `n_tiles_per_dim = 1` for unsplit uniform grids.
///
/// Computes exact periodic 2D impact parameters around `subhalo_pos_ckpc_h`, returning up to
/// `limit` sightlines within `max_b_kpc`, sorted by ascending `(b_kpc, ray_index)`.
/// Matches brute-force `ray_pos` scanning identically without reading any HDF5 arrays.
#[allow(clippy::too_many_arguments)]
pub fn match_uniform_fullbox_rays(
    subhalo_pos_ckpc_h: [f64; 3],
    box_size_ckpc_h: f64,
    redshift: f64,
    little_h: f64,
    max_b_kpc: f64,
    n_per_dim: usize,
    n_tiles_per_dim: usize,
    cell_centered: bool,
    limit: usize,
) -> Vec<UniformGridRayMatch> {
    if n_per_dim == 0
        || n_per_dim > isize::MAX as usize
        || box_size_ckpc_h <= 0.0
        || !box_size_ckpc_h.is_finite()
        || !subhalo_pos_ckpc_h[0].is_finite()
        || !subhalo_pos_ckpc_h[1].is_finite()
        || !redshift.is_finite()
        || redshift <= -1.0
        || !little_h.is_finite()
        || little_h <= 0.0
        || max_b_kpc < 0.0
        || !max_b_kpc.is_finite()
        || limit == 0
    {
        return Vec::new();
    }

    let n = n_per_dim as isize;
    let dx = box_size_ckpc_h / (n_per_dim as f64);
    let scale_denom = (1.0 + redshift) * little_h;
    if !dx.is_finite() || dx <= 0.0 || !scale_denom.is_finite() || scale_denom <= 0.0 {
        return Vec::new();
    }
    let scale = 1.0 / scale_denom;
    if !scale.is_finite() {
        return Vec::new();
    }
    let max_b_ckpc_h = max_b_kpc * scale_denom;
    let norm_az = |dy_p: f64, dx_p: f64| -> f64 {
        let deg = dy_p.atan2(dx_p).to_degrees().rem_euclid(360.0);
        if !deg.is_finite() || deg >= 360.0 {
            0.0
        } else {
            deg
        }
    };

    let full_scan = !max_b_ckpc_h.is_finite() || max_b_ckpc_h >= 0.5 * box_size_ckpc_h;
    let mut matches = Vec::new();

    if full_scan {
        for ix in 0..n_per_dim {
            for iy in 0..n_per_dim {
                let pos = uniform_fullbox_ray_pos(ix, iy, n_per_dim, box_size_ckpc_h, cell_centered);
                let dx_phys = periodic_min_image(pos[0] - subhalo_pos_ckpc_h[0], box_size_ckpc_h) * scale;
                let dy_phys = periodic_min_image(pos[1] - subhalo_pos_ckpc_h[1], box_size_ckpc_h) * scale;
                let b_kpc = dx_phys.hypot(dy_phys);
                if b_kpc.is_finite() && b_kpc <= max_b_kpc + 1e-12 {
                    matches.push(UniformGridRayMatch {
                        ray_index: uniform_fullbox_ray_index(ix, iy, n_per_dim, n_tiles_per_dim),
                        ix,
                        iy,
                        ray_pos_ckpc_h: pos,
                        b_kpc,
                        azimuth_deg: norm_az(dy_phys, dx_phys),
                    });
                }
            }
        }
    } else {
        let offset = if cell_centered { 0.5 } else { 0.0 };
        let sx = subhalo_pos_ckpc_h[0].rem_euclid(box_size_ckpc_h);
        let sy = subhalo_pos_ckpc_h[1].rem_euclid(box_size_ckpc_h);
        let cx = ((sx / dx) - offset).round() as isize;
        let cy = ((sy / dx) - offset).round() as isize;
        let ratio = max_b_ckpc_h / dx;
        let half_cells = if !ratio.is_finite() || ratio >= (n / 2) as f64 {
            n / 2
        } else {
            (ratio.ceil() as isize).saturating_add(1).min(n / 2)
        };

        // Ensure we never visit the same wrapped index twice even when half_cells == n / 2
        let (lo_off, hi_off) = if half_cells.saturating_mul(2).saturating_add(1) >= n {
            (0isize, n - 1)
        } else {
            (-half_cells, half_cells)
        };
        let n_i128 = n as i128;

        for di in lo_off..=hi_off {
            let ix = (cx as i128 + di as i128).rem_euclid(n_i128) as usize;
            let rx = ((ix as f64) + offset) * dx;
            let dx_phys = periodic_min_image(rx - subhalo_pos_ckpc_h[0], box_size_ckpc_h) * scale;
            if !dx_phys.is_finite() || dx_phys.abs() > max_b_kpc + 1e-9 {
                continue;
            }
            for dj in lo_off..=hi_off {
                let iy = (cy as i128 + dj as i128).rem_euclid(n_i128) as usize;
                let ry = ((iy as f64) + offset) * dx;
                let dy_phys = periodic_min_image(ry - subhalo_pos_ckpc_h[1], box_size_ckpc_h) * scale;
                let b_kpc = dx_phys.hypot(dy_phys);
                if b_kpc.is_finite() && b_kpc <= max_b_kpc + 1e-12 {
                    matches.push(UniformGridRayMatch {
                        ray_index: uniform_fullbox_ray_index(ix, iy, n_per_dim, n_tiles_per_dim),
                        ix,
                        iy,
                        ray_pos_ckpc_h: [rx, ry, 0.0],
                        b_kpc,
                        azimuth_deg: norm_az(dy_phys, dx_phys),
                    });
                }
            }
        }
    }

    matches.sort_by(|a, b| {
        a.b_kpc
            .total_cmp(&b.b_kpc)
            .then_with(|| a.ray_index.cmp(&b.ray_index))
    });
    matches.truncate(limit);
    matches
}

// ============================================================================
// 4. JSON Payload Parsers (TNG Web API `?index=N` & Python Bridge)
// ============================================================================

/// Per-transition raw data extracted from a SALSA HDF5 file or TNG Web API `.json?index=N`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TemetLineRawData {
    /// Transition optical depth $\tau(\lambda)$ on the `wave` grid (optional if only `flux` present).
    #[serde(default)]
    pub tau: Option<Vec<f64>>,
    /// Observed-frame equivalent width [Å] (`EW_{line}`).
    #[serde(default)]
    pub ew_obs_a: Option<f64>,
    /// Linear lower-state ion column density [cm^-2] (`N_{line}`, optional in older SALSA files).
    #[serde(default)]
    pub n_cm2: Option<f64>,
    /// Precomputed $\Delta v_{90}$ [km/s] (`v90_{line}`, optional in older SALSA files).
    #[serde(default)]
    pub v90_kms: Option<f64>,
}

/// Normalized single-spectrum SALSA payload parsed from either a TNG Web API `?index=N` `.json`
/// response or `scripts/tng_spectra_bridge.py --extract`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TemetSingleSpectrumPayload {
    pub sim_name: String,
    pub redshift: f64,
    pub snapshot: Option<u32>,
    pub instrument: String,
    pub ray_index: Option<usize>,
    pub count: Option<usize>,
    /// Observed-frame vacuum wavelength grid [Å].
    pub wave_obs_a: Vec<f64>,
    /// Continuum-normalized transmitted flux combining all transitions of the ion.
    pub flux: Vec<f64>,
    /// Per-transition datasets (`tau`, `EW`, optional `N`, optional `v90`) keyed by `lineName`.
    pub lines: BTreeMap<String, TemetLineRawData>,
    /// Sightline starting position in simulation box coordinates [`ckpc/h`].
    pub ray_pos_ckpc_h: Option<[f64; 3]>,
    /// Sightline unit direction vector.
    pub ray_dir: Option<[f64; 3]>,
    /// Total sightline path length [`ckpc/h`].
    pub ray_total_dl_ckpc_h: Option<f64>,
}

/// Converted physical summary & optional CGS [`IonSpectrum`] for one transition in a SALSA spectrum.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TemetConvertedLine {
    pub line_name: String,
    pub ion_key: String,
    pub cgs_ion: Option<IonId>,
    pub lambda0_a: f64,
    pub velocity_kms: Vec<f64>,
    pub tau: Vec<f64>,
    pub flux_true: Vec<f64>,
    pub flux_lsf: Vec<f64>,
    /// Rest-frame equivalent width [Å] (`EW_obs / (1 + z)`).
    pub ew_rest_a: f64,
    /// `log10(N / cm^-2)` from `N_{line}` if present, else AOD integration fallback.
    pub log10_n_cm2: f64,
    /// `true` if `log10_n_cm2` came from the file's `N_{line}` dataset, `false` if AOD fallback.
    pub has_native_n: bool,
    /// $\Delta v_{90}$ [km/s] from `v90_{line}` if present, else 5%–95% absorbed-flux width.
    pub dv90_kms: f64,
    /// `true` if `dv90_kms` came from the file's `v90_{line}` dataset, `false` if computed.
    pub has_native_v90: bool,
    pub v_centroid_kms: f64,
    /// Canonical CGS [`IonSpectrum`] when the ion maps to one of CGS's 16 canonical ions.
    pub ion_spectrum: Option<IonSpectrum>,
}

fn value_as_f64(mut v: &Value) -> Option<f64> {
    while let Value::Array(arr) = v {
        if arr.len() == 1 {
            v = &arr[0];
        } else {
            return None;
        }
    }
    match v {
        Value::Number(n) => n.as_f64().filter(|x| x.is_finite()),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|x| x.is_finite()),
        _ => None,
    }
}

fn value_as_usize(mut v: &Value) -> Option<usize> {
    while let Value::Array(arr) = v {
        if arr.len() == 1 {
            v = &arr[0];
        } else {
            return None;
        }
    }
    match v {
        Value::Number(n) => n.as_u64().and_then(|u| usize::try_from(u).ok()),
        Value::String(s) => s.trim().parse::<usize>().ok(),
        _ => None,
    }
}

fn value_as_vec_f64(v: &Value) -> Option<Vec<f64>> {
    let mut cur = v;
    // Unwrap a single 2D row wrapper `[[...]]` occasionally emitted by HDF5->JSON converters.
    if let Value::Array(arr) = cur {
        if arr.len() == 1 && arr[0].is_array() {
            cur = &arr[0];
        }
    }
    match cur {
        Value::Array(arr) => {
            if arr.is_empty() {
                return Some(Vec::new());
            }
            let mut out = Vec::with_capacity(arr.len());
            for item in arr {
                out.push(value_as_f64(item)?);
            }
            Some(out)
        }
        _ => None,
    }
}

fn value_as_vec3(v: &Value) -> Option<[f64; 3]> {
    let vec = value_as_vec_f64(v)?;
    if vec.len() == 3 {
        Some([vec[0], vec[1], vec[2]])
    } else {
        None
    }
}

fn lookup_str(obj: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<String> {
    for k in keys {
        if let Some(val) = obj.get(*k) {
            if let Some(s) = val.as_str() {
                let t = s.trim();
                if !t.is_empty() {
                    return Some(t.to_string());
                }
            }
        }
    }
    if let Some(Value::Object(attrs)) = obj.get("attrs").or_else(|| obj.get("meta")) {
        for k in keys {
            if let Some(val) = attrs.get(*k) {
                if let Some(s) = val.as_str() {
                    let t = s.trim();
                    if !t.is_empty() {
                        return Some(t.to_string());
                    }
                }
            }
        }
    }
    None
}

fn lookup_f64(obj: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<f64> {
    for k in keys {
        if let Some(val) = obj.get(*k).and_then(value_as_f64) {
            return Some(val);
        }
    }
    if let Some(Value::Object(attrs)) = obj.get("attrs").or_else(|| obj.get("meta")) {
        for k in keys {
            if let Some(val) = attrs.get(*k).and_then(value_as_f64) {
                return Some(val);
            }
        }
    }
    None
}

fn lookup_usize(obj: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<usize> {
    for k in keys {
        if let Some(val) = obj.get(*k).and_then(value_as_usize) {
            return Some(val);
        }
    }
    if let Some(Value::Object(attrs)) = obj.get("attrs").or_else(|| obj.get("meta")) {
        for k in keys {
            if let Some(val) = attrs.get(*k).and_then(value_as_usize) {
                return Some(val);
            }
        }
    }
    None
}

/// Parse a TNG Web API `?index=N` `.json` response OR a `scripts/tng_spectra_bridge.py --extract`
/// JSON payload into a normalized [`TemetSingleSpectrumPayload`].
///
/// Gracefully handles both newer SALSA files (with `N_{line}` and `v90_{line}`) and older files
/// (without `N_{line}` or `v90_{line}`).
pub fn parse_temet_spectrum_json(raw: &str) -> Result<TemetSingleSpectrumPayload, String> {
    let root: Value =
        serde_json::from_str(raw).map_err(|e| format!("Failed to parse SALSA spectrum JSON: {e}"))?;
    let obj = root
        .as_object()
        .ok_or_else(|| "SALSA spectrum JSON root must be an object".to_string())?;

    let wave_obs_a = obj
        .get("wave")
        .or_else(|| obj.get("wave_obs_a"))
        .and_then(value_as_vec_f64)
        .ok_or_else(|| "Missing or invalid `wave` array in SALSA spectrum JSON".to_string())?;
    let flux = obj
        .get("flux")
        .and_then(value_as_vec_f64)
        .ok_or_else(|| "Missing or invalid `flux` array in SALSA spectrum JSON".to_string())?;

    if wave_obs_a.is_empty() || wave_obs_a.len() != flux.len() {
        return Err(format!(
            "SALSA spectrum `wave` ({}) and `flux` ({}) must be non-empty and equal length",
            wave_obs_a.len(),
            flux.len()
        ));
    }

    let sim_name = lookup_str(obj, &["simName", "sim_name", "sim"]).unwrap_or_default();
    let redshift = lookup_f64(obj, &["redshift", "z"]).unwrap_or(0.0);
    if !redshift.is_finite() || redshift <= -1.0 {
        return Err(format!(
            "SALSA spectrum `redshift` ({redshift}) must be finite and > -1.0"
        ));
    }
    let snapshot = lookup_usize(obj, &["snapshot", "snap"]).and_then(|s| u32::try_from(s).ok());
    let instrument =
        lookup_str(obj, &["instrument", "inst"]).unwrap_or_else(|| "idealized".to_string());
    let ray_index = lookup_usize(obj, &["ray_index", "index"]);
    let count = lookup_usize(obj, &["count", "n_spec"]);

    let ray_pos_ckpc_h = obj
        .get("ray_pos")
        .or_else(|| obj.get("ray_pos_ckpc_h"))
        .and_then(value_as_vec3);
    let ray_dir = obj.get("ray_dir").and_then(value_as_vec3);
    let ray_total_dl_ckpc_h = obj
        .get("ray_total_dl")
        .or_else(|| obj.get("ray_total_dl_ckpc_h"))
        .and_then(value_as_f64);

    let mut lines: BTreeMap<String, TemetLineRawData> = BTreeMap::new();
    let expected_len = wave_obs_a.len();

    // 1. Structured `lines` object (emitted by `scripts/tng_spectra_bridge.py --extract`)
    if let Some(Value::Object(lines_obj)) = obj.get("lines") {
        for (line_name, lv) in lines_obj {
            if let Some(lo) = lv.as_object() {
                let tau = lo.get("tau").and_then(value_as_vec_f64);
                if let Some(ref tau_vec) = tau {
                    if tau_vec.len() != expected_len {
                        return Err(format!(
                            "SALSA spectrum `lines.{line_name}.tau` length ({}) does not match `wave`/`flux` length ({expected_len})",
                            tau_vec.len()
                        ));
                    }
                }
                let entry = TemetLineRawData {
                    tau,
                    ew_obs_a: lo
                        .get("ew_obs_a")
                        .or_else(|| lo.get("ew_obs"))
                        .or_else(|| lo.get("EW"))
                        .and_then(value_as_f64),
                    n_cm2: lo
                        .get("n_cm2")
                        .or_else(|| lo.get("N"))
                        .and_then(value_as_f64),
                    v90_kms: lo
                        .get("v90_kms")
                        .or_else(|| lo.get("v90"))
                        .and_then(value_as_f64),
                };
                lines.insert(line_name.clone(), entry);
            }
        }
    }

    // 2. Flat HDF5-style keys (emitted by TNG Web API `?index=N` `.json`):
    //    `tau_{line}`, `EW_{line}`, `N_{line}`, `v90_{line}`
    for (k, v) in obj {
        if let Some(line_name) = k.strip_prefix("tau_") {
            if let Some(tau_vec) = value_as_vec_f64(v) {
                if tau_vec.len() != expected_len {
                    return Err(format!(
                        "SALSA spectrum `{k}` length ({}) does not match `wave`/`flux` length ({expected_len})",
                        tau_vec.len()
                    ));
                }
                lines.entry(line_name.to_string()).or_default().tau = Some(tau_vec);
            }
        } else if let Some(line_name) = k.strip_prefix("EW_") {
            if let Some(ew) = value_as_f64(v) {
                lines.entry(line_name.to_string()).or_default().ew_obs_a = Some(ew);
            }
        } else if let Some(line_name) = k.strip_prefix("N_") {
            if let Some(n_val) = value_as_f64(v) {
                lines.entry(line_name.to_string()).or_default().n_cm2 = Some(n_val);
            }
        } else if let Some(line_name) = k.strip_prefix("v90_") {
            if let Some(v90) = value_as_f64(v) {
                lines.entry(line_name.to_string()).or_default().v90_kms = Some(v90);
            }
        }
    }

    // Also seed any declared `lineNames` that didn't have explicit per-line datasets
    let line_names_val = obj
        .get("lineNames")
        .or_else(|| obj.get("line_names"))
        .or_else(|| {
            obj.get("attrs")
                .and_then(|a| a.get("lineNames").or_else(|| a.get("line_names")))
        });
    if let Some(Value::Array(arr)) = line_names_val {
        for item in arr {
            if let Some(name) = item.as_str() {
                let clean = name.trim().replace(' ', "_");
                if !clean.is_empty() {
                    lines.entry(clean).or_default();
                }
            }
        }
    }

    Ok(TemetSingleSpectrumPayload {
        sim_name,
        redshift,
        snapshot,
        instrument,
        ray_index,
        count,
        wave_obs_a,
        flux,
        lines,
        ray_pos_ckpc_h,
        ray_dir,
        ray_total_dl_ckpc_h,
    })
}

/// Compute velocity centroid and $\Delta v_{90}$ [km/s] enclosing 5%–95% of cumulative
/// absorbed flux `1 - exp(-tau)` (matching `temet`'s `v90` definition).
fn compute_absorbed_flux_kinematics(velocity_kms: &[f64], tau: &[f64]) -> (f64, f64) {
    let n = velocity_kms.len().min(tau.len());
    if n < 2 {
        return (0.0, 0.0);
    }

    let mut weights = vec![0.0_f64; n];
    let mut total = 0.0_f64;
    let mut v_sum = 0.0_f64;
    let mut first_finite_v: Option<f64> = None;
    let mut last_finite_v: Option<f64> = None;
    for i in 0..n {
        let v_i = velocity_kms[i];
        let t_i = tau[i];
        if !v_i.is_finite() || !t_i.is_finite() {
            continue;
        }
        let dv = if i == 0 {
            (velocity_kms[1] - v_i).abs()
        } else if i == n - 1 {
            (v_i - velocity_kms[n - 2]).abs()
        } else {
            0.5 * (velocity_kms[i + 1] - velocity_kms[i - 1]).abs()
        };
        if !dv.is_finite() {
            continue;
        }
        first_finite_v.get_or_insert(v_i);
        last_finite_v = Some(v_i);
        let abs_flux = (1.0 - (-t_i.max(0.0)).exp()).clamp(0.0, 1.0);
        let w = abs_flux * dv;
        weights[i] = w;
        total += w;
        v_sum += v_i * w;
    }

    if !total.is_finite() || total <= 1e-15 {
        return (0.0, 0.0);
    }
    let v_cen = v_sum / total;
    let v_cen = if v_cen.is_finite() { v_cen } else { 0.0 };

    let fallback_v0 = first_finite_v.unwrap_or(0.0);
    let mut cum = 0.0_f64;
    let mut v05 = fallback_v0;
    let mut v95 = last_finite_v.unwrap_or(fallback_v0);
    let mut found_05 = false;
    let mut prev_v = fallback_v0;
    for i in 0..n {
        let v_i = velocity_kms[i];
        if !v_i.is_finite() {
            continue;
        }
        let prev = cum;
        cum += weights[i] / total;
        if !found_05 && cum >= 0.05 {
            let frac = if cum > prev { (0.05 - prev) / (cum - prev) } else { 0.0 };
            v05 = prev_v + frac * (v_i - prev_v);
            found_05 = true;
        }
        if cum >= 0.95 {
            let frac = if cum > prev { (0.95 - prev) / (cum - prev) } else { 0.0 };
            v95 = prev_v + frac * (v_i - prev_v);
            break;
        }
        prev_v = v_i;
    }

    let dv90 = (v95 - v05).abs();
    (v_cen, if dv90.is_finite() { dv90 } else { 0.0 })
}

/// Integrate apparent optical depth column density $\log_{10}(N_{\rm AOD} / \mathrm{cm}^{-2})$
/// via Savage & Sembach (1991) when `N_{line}` is absent from older SALSA files.
fn compute_aod_log10_n(velocity_kms: &[f64], tau: &[f64], lambda0_a: f64, f_osc: f64) -> f64 {
    let n = velocity_kms.len().min(tau.len());
    if n < 2 || !lambda0_a.is_finite() || lambda0_a <= 0.0 || !f_osc.is_finite() || f_osc <= 0.0 {
        return 0.0;
    }
    let mut integral = 0.0_f64;
    for i in 0..(n - 1) {
        let (v0, v1) = (velocity_kms[i], velocity_kms[i + 1]);
        let (t0, t1) = (tau[i], tau[i + 1]);
        if !v0.is_finite() || !v1.is_finite() || !t0.is_finite() || !t1.is_finite() {
            continue;
        }
        let dv = (v1 - v0).abs();
        let t_avg = 0.5 * (t0.max(0.0) + t1.max(0.0));
        let term = t_avg * dv;
        if term.is_finite() {
            integral += term;
        }
    }
    let col_cm2 = (AOD_CONST / (f_osc * lambda0_a)) * integral;
    if col_cm2.is_finite() && col_cm2 > 1.0 {
        col_cm2.log10()
    } else {
        0.0
    }
}

/// Integrate rest-frame equivalent width [Å] from `(wave_obs_a, flux)` when `EW_{line}` is absent.
fn compute_rest_ew_from_flux(wave_obs_a: &[f64], flux: &[f64], redshift: f64) -> f64 {
    let n = wave_obs_a.len().min(flux.len());
    if n < 2 {
        return 0.0;
    }
    let mut ew_obs = 0.0_f64;
    for i in 0..(n - 1) {
        let (w0, w1) = (wave_obs_a[i], wave_obs_a[i + 1]);
        let (f0, f1) = (flux[i], flux[i + 1]);
        if !w0.is_finite() || !w1.is_finite() || !f0.is_finite() || !f1.is_finite() {
            continue;
        }
        let dw = (w1 - w0).abs();
        let a0 = (1.0 - f0).clamp(0.0, 1.0);
        let a1 = (1.0 - f1).clamp(0.0, 1.0);
        let term = 0.5 * (a0 + a1) * dw;
        if term.is_finite() {
            ew_obs += term;
        }
    }
    obs_ew_to_rest_ew_angstrom(ew_obs, redshift)
}

/// Convert a parsed [`TemetSingleSpectrumPayload`] into physical per-transition
/// [`TemetConvertedLine`] structs (and canonical CGS [`IonSpectrum`] for all ions in CGS's
/// 16-ion set).
pub fn temet_payload_to_ion_spectra(payload: &TemetSingleSpectrumPayload) -> Vec<TemetConvertedLine> {
    let z = payload.redshift;
    if payload.wave_obs_a.is_empty()
        || payload.wave_obs_a.len() != payload.flux.len()
        || !z.is_finite()
        || z <= -1.0
    {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(payload.lines.len());

    for (line_name, raw) in &payload.lines {
        let line_spec = salsa_line_spec(line_name);
        let ion_key = line_spec
            .map(|l| l.ion_key.to_string())
            .unwrap_or_else(|| line_name.split('_').next().unwrap_or(line_name).to_string());
        let lambda0_a = line_spec.map(|l| l.lambda0_a).unwrap_or(1215.6701);
        let f_osc = line_spec.map(|l| l.f_osc).unwrap_or(0.4164);
        let cgs_ion = map_temet_line_to_ion(line_name);

        let velocity_kms = obs_wave_grid_to_velocity_kms(&payload.wave_obs_a, lambda0_a, z);

        let tau: Vec<f64> = match &raw.tau {
            Some(t) if t.len() == payload.flux.len() => t.clone(),
            _ => payload
                .flux
                .iter()
                .map(|&f| {
                    if f.is_finite() {
                        -(f.clamp(1e-6, 1.0)).ln()
                    } else {
                        0.0
                    }
                })
                .collect(),
        };
        let flux_true: Vec<f64> = tau.iter().map(|&t| (-t.max(0.0)).exp()).collect();
        let flux_lsf = payload.flux.clone();

        let ew_rest_a = match raw.ew_obs_a {
            Some(ew_obs) if ew_obs.is_finite() => obs_ew_to_rest_ew_angstrom(ew_obs, z),
            _ => compute_rest_ew_from_flux(&payload.wave_obs_a, &flux_lsf, z),
        };

        let (log10_n_cm2, has_native_n) = match raw.n_cm2 {
            Some(n_val) if n_val.is_finite() && n_val > 0.0 => {
                // SALSA stores linear cm^-2 (typically 1e8..1e24); guard if already log10 (< 30)
                let log_n = if n_val > 30.0 { n_val.log10() } else { n_val };
                (log_n, true)
            }
            _ => (compute_aod_log10_n(&velocity_kms, &tau, lambda0_a, f_osc), false),
        };

        let (v_centroid_kms, computed_dv90) = compute_absorbed_flux_kinematics(&velocity_kms, &tau);
        let (dv90_kms, has_native_v90) = match raw.v90_kms {
            Some(v90) if v90.is_finite() && v90 >= 0.0 => (v90, true),
            _ => (computed_dv90, false),
        };

        let ion_spectrum = cgs_ion.map(|ion| {
            let ion_spec = ion.spec();
            let band = salsa_ion_spec(&ion_key)
                .map(|s| s.band.to_string())
                .unwrap_or_else(|| "UV".to_string());
            IonSpectrum {
                ion,
                name: ion_spec.name.to_string(),
                label: format!("{} ({})", ion_spec.label, line_name),
                band,
                lambda_a: lambda0_a,
                b_turb_kms: None,
                velocity_kms: velocity_kms.clone(),
                tau: tau.clone(),
                flux_true: flux_true.clone(),
                flux_lsf: flux_lsf.clone(),
                flux_observed: flux_lsf.clone(),
                flux_err: vec![0.0; flux_lsf.len()],
                log10_n_cm2,
                ew_angstrom: ew_rest_a,
                v_centroid_kms,
                dv90_kms,
                voigt_fit: None,
                lsf_warning: None,
            }
        });

        out.push(TemetConvertedLine {
            line_name: line_name.clone(),
            ion_key,
            cgs_ion,
            lambda0_a,
            velocity_kms,
            tau,
            flux_true,
            flux_lsf,
            ew_rest_a,
            log10_n_cm2,
            has_native_n,
            dv90_kms,
            has_native_v90,
            v_centroid_kms,
            ion_spectrum,
        });
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every file in the recorded live SALSA index must be reachable through the registry, and the
    /// per-simulation file counts must match it (docs/SALSA_PARITY.md).
    #[test]
    fn registry_covers_live_salsa_index() {
        let index = include_str!("../../tests/fixtures/salsa_live_index_2026-12-04.txt");
        let mut spectra = std::collections::HashMap::<String, u32>::new();
        let mut integrals = std::collections::HashMap::<String, u32>::new();
        for name in index.lines().filter(|l| !l.is_empty() && !l.starts_with('#')) {
            let p = parse_salsa_filename(name).unwrap_or_else(|| panic!("unparsed {name}"));
            let sim = salsa_simulation_spec(&p.sim).unwrap_or_else(|| panic!("sim {name}"));
            let ep = salsa_epoch_by_redshift(p.redshift).unwrap_or_else(|| panic!("z {name}"));
            assert_eq!(ep.z_tag, p.z_tag, "{name}");
            assert!(p.redshift <= sim.max_redshift, "{name}");
            assert!(sim.sightline_configs.contains(&p.config.as_str()), "config {name}");
            assert!(salsa_sightline_config_spec(&p.config).is_some(), "config {name}");
            if p.is_integral {
                assert!(sim.integral_fields.contains(&p.ion.as_str()), "field {name}");
                *integrals.entry(p.sim).or_default() += 1;
            } else {
                assert!(salsa_instrument_spec(&p.instrument).is_some(), "instrument {name}");
                assert!(salsa_ion_spec(&p.ion).is_some(), "ion {name}");
                *spectra.entry(p.sim).or_default() += 1;
            }
        }
        for sim in SALSA_SIMULATIONS {
            let n_spec = spectra.get(sim.name).copied().unwrap_or(0);
            let n_int = integrals.get(sim.name).copied().unwrap_or(0);
            assert_eq!(n_spec, sim.spectra_file_count, "{}", sim.name);
            assert_eq!(n_int, sim.integral_file_count, "{}", sim.name);
        }
    }

    #[test]
    fn test_registry_completeness() {
        let cat = salsa_registry_catalog();
        assert_eq!(cat.simulations.len(), 4);
        assert_eq!(cat.redshifts.len(), 15);
        assert_eq!(cat.instruments.len(), 9);
        assert_eq!(cat.ions.len(), 22);
        assert_eq!(cat.sightline_configs.len(), 3);
        assert_eq!(cat.integral_fields.len(), 2);

        // Verify all 4 active sims
        for sim in ["TNG50-1", "Eagle100-1", "Simba100-1", "TNG-Cluster"] {
            let s = salsa_simulation_spec(sim).expect("sim must exist");
            assert!(s.active);
            assert!(s.box_size_ckpc_h > 0.0);
        }

        // Verify all 9 instruments
        for inst in [
            "idealized",
            "DESI",
            "KECK-HIRES-B14",
            "COS-G130M",
            "COS-G160M",
            "COS-G185M",
            "SDSS-BOSS",
            "4MOST-HRS",
            "XSHOOTER-NIR-04",
        ] {
            assert!(salsa_instrument_spec(inst).is_some(), "missing {inst}");
        }

        // Verify all 22 ions
        for ion in [
            "AlII", "CI", "CII", "CIII", "CIV", "CaII", "FeI", "FeII", "HI", "MgII", "NII",
            "NIII", "NV", "NaI", "NeVIII", "OI", "OVI", "OVII", "OVIII", "SiII", "SiIII", "SiIV",
        ] {
            let spec = salsa_ion_spec(ion).expect("ion must exist");
            assert!(temet_line_rest_wavelength_a(spec.primary_line).is_some());
        }

        // Verify epochs
        assert_eq!(salsa_epoch_by_redshift(0.0).unwrap().tng_snapshot, 99);
        assert_eq!(salsa_epoch_by_redshift(0.7).unwrap().tng_snapshot, 59);
        assert_eq!(salsa_epoch_by_tng_snapshot(13).unwrap().z_tag, "6.0");
        assert_eq!(salsa_epoch_by_tng_snapshot(11).unwrap().z_tag, "7.0");
        assert_eq!(salsa_epoch_by_redshift(7.0054).unwrap().tng_snapshot, 11);

        // Verify configs & integral fields
        assert!(salsa_sightline_config_spec("n1000d2-fullbox").unwrap().is_uniform_grid);
        assert!(!salsa_sightline_config_spec("n2000d2-rndfullbox").unwrap().is_uniform_grid);
        assert!(salsa_sightline_config_spec("n50d2-rndzoomhalos").unwrap().is_halo_targeted);
        assert_eq!(salsa_integral_field_spec("dm").unwrap().units, "pc cm^-3");
        assert_eq!(salsa_integral_field_spec("frm").unwrap().units, "rad m^-2");
    }

    #[test]
    fn test_filename_and_api_path_builders_and_parser() {
        let fname = build_abs_spectra_filename(
            "TNG50-1",
            "0.7",
            "n1000d2-fullbox",
            "DESI",
            "MgII",
            "hdf5",
        );
        assert_eq!(
            fname,
            "abs_spectra_TNG50-1_z0.7_n1000d2-fullbox_DESI_MgII.hdf5"
        );

        let api_json = build_abs_spectra_api_path(
            "TNG50-1",
            "0.7",
            "n1000d2-fullbox",
            "DESI",
            "MgII",
            "json",
            Some("9546"),
        );
        assert_eq!(
            api_json,
            "/api/TNG50-1/files/abs_spectra_TNG50-1_z0.7_n1000d2-fullbox_DESI_MgII.json?index=9546"
        );

        let local = build_local_combined_filename(
            "TNG50-1",
            "0.7",
            "n1000d2-fullbox",
            "DESI",
            "MgII",
        );
        assert_eq!(
            local,
            "spectra_TNG50-1_z0.7_n1000d2-fullbox_DESI_MgII_combined.hdf5"
        );

        let vor = build_voronoi_sightline_api_path("fullbox", "TNG50-1", 1000, 2, 59, Some(9546));
        assert_eq!(
            vor,
            "/api/TNG50-1/files/voronoi_fullbox_TNG50-1_n1000d2_059.hdf5?index=9546"
        );

        let dm = build_integral_api_path("TNG50-1", "0.7", "n1000d2-fullbox", "dm");
        assert_eq!(
            dm,
            "/api/TNG50-1/files/integral_TNG50-1_z0.7_n1000d2-fullbox_dm.hdf5"
        );

        // Round-trip filename parser on all 3 forms
        let p1 = parse_salsa_filename(&fname).unwrap();
        assert_eq!(p1.sim, "TNG50-1");
        assert_eq!(p1.z_tag, "0.7");
        assert!((p1.redshift - 0.7).abs() < 1e-12);
        assert_eq!(p1.config, "n1000d2-fullbox");
        assert_eq!(p1.instrument, "DESI");
        assert_eq!(p1.ion, "MgII");
        assert!(!p1.is_integral);

        let p2 = parse_salsa_filename(&local).unwrap();
        assert_eq!(p2.sim, "TNG50-1");
        assert_eq!(p2.ion, "MgII");

        let p3 = parse_salsa_filename("integral_TNG50-1_z0.7_n1000d2-fullbox_frm.hdf5").unwrap();
        assert!(p3.is_integral);
        assert_eq!(p3.ion, "frm");
    }

    #[test]
    fn test_wave_to_velocity_and_rest_ew_conversions() {
        let lambda0 = 2796.3543;
        let z = 0.7;
        let lambda_sys = lambda0 * (1.0 + z);
        assert!(obs_wave_to_velocity_kms(lambda_sys, lambda0, z).abs() < 1e-12);

        // +150 km/s shift
        let lambda_plus = lambda_sys * (1.0 + 150.0 / C_LIGHT_KMS);
        let v = obs_wave_to_velocity_kms(lambda_plus, lambda0, z);
        assert!((v - 150.0).abs() < 1e-9, "expected 150 km/s, got {v}");

        // Rest-frame EW
        let ew_obs = 0.85;
        let ew_rest = obs_ew_to_rest_ew_angstrom(ew_obs, z);
        assert!((ew_rest - 0.5).abs() < 1e-12);
    }

    #[test]
    fn test_periodic_impact_parameter_and_cutout_rayspec() {
        // Subhalo near x = 34990 ckpc/h, ray at x = 10 ckpc/h in BoxSize = 35000 -> dx = +20 ckpc/h
        let box_size = 35_000.0;
        let z = 0.7;
        let h = TNG_LITTLE_H;
        let sub_pos = [34_990.0, 100.0, 17_500.0];
        let ray_pos = [10.0, 100.0, 0.0];
        let ray_dir = [0.0, 0.0, 1.0];

        let (b_kpc, perp) =
            periodic_impact_parameter_2d_kpc(ray_pos, sub_pos, ray_dir, box_size, z, h);
        let expected_b = 20.0 / ((1.0 + z) * h);
        assert!((b_kpc - expected_b).abs() < 1e-9);
        assert!((perp[0] - expected_b).abs() < 1e-9);
        assert!(perp[1].abs() < 1e-9);

        let geom = temet_ray_to_cutout_rayspec(
            ray_pos,
            ray_dir,
            box_size,
            sub_pos,
            box_size,
            z,
            h,
            250.0,
        );
        assert!((geom.b_kpc - expected_b).abs() < 1e-9);
        assert!(geom.ray_spec.hubble_flow);
        assert_eq!(geom.ray_spec.redshift, Some(z));
        assert!((geom.ray_spec.length_kpc - 500.0).abs() < 1e-9);
        assert!((geom.p0_kpc[2] - (-250.0)).abs() < 1e-9);
        assert!((geom.p1_kpc[2] - 250.0).abs() < 1e-9);
    }

    #[test]
    fn test_non_parallel_per_ray_impact_parameter_and_cutout_geometry() {
        let box_size = 35_000.0;
        let z = 0.5;
        let h = TNG_LITTLE_H;
        let scale = 1.0 / ((1.0 + z) * h);
        let sub_pos = [10_000.0, 10_000.0, 10_000.0];
        let cutout_half = 250.0;

        // Ray A: along +x, starts at x=9850, dl=300 ckpc/h (centered on x=10000), offset +20 in y
        let geom_x = temet_ray_to_cutout_rayspec(
            [9_850.0, 10_020.0, 10_000.0],
            [1.0, 0.0, 0.0],
            300.0,
            sub_pos,
            box_size,
            z,
            h,
            cutout_half,
        );
        let expected_bx = 20.0 * scale;
        let expected_half_x = 0.5 * 300.0 * scale;
        assert!((geom_x.b_kpc - expected_bx).abs() < 1e-9);
        assert!((geom_x.azimuth_deg - 0.0).abs() < 1e-9);
        assert!((geom_x.full_ray_length_kpc - 300.0 * scale).abs() < 1e-9);
        assert!((geom_x.ray_spec.length_kpc - 300.0 * scale).abs() < 1e-9);
        assert!((geom_x.ray_spec.direction[0] - 1.0).abs() < 1e-12);
        assert!(geom_x.ray_spec.direction[1].abs() < 1e-12);
        assert!(geom_x.ray_spec.direction[2].abs() < 1e-12);
        assert!((geom_x.p0_kpc[0] - (-expected_half_x)).abs() < 1e-9);
        assert!((geom_x.p0_kpc[1] - expected_bx).abs() < 1e-9);
        assert!((geom_x.p1_kpc[0] - expected_half_x).abs() < 1e-9);
        assert!((geom_x.p1_kpc[1] - expected_bx).abs() < 1e-9);

        // Ray B: unnormalized +y direction [0, 3, 0], starts at y=5000, dl=10000 (traverses y=10000)
        let geom_y = temet_ray_to_cutout_rayspec(
            [10_000.0, 5_000.0, 10_040.0],
            [0.0, 3.0, 0.0],
            10_000.0,
            sub_pos,
            box_size,
            z,
            h,
            cutout_half,
        );
        let expected_by = 40.0 * scale;
        assert!((geom_y.b_kpc - expected_by).abs() < 1e-9);
        assert!((geom_y.azimuth_deg - 270.0).abs() < 1e-9);
        assert!((geom_y.ray_spec.length_kpc - 2.0 * cutout_half).abs() < 1e-9);
        assert!(geom_y.ray_spec.direction[0].abs() < 1e-12);
        assert!((geom_y.ray_spec.direction[1] - 1.0).abs() < 1e-12);
        assert!(geom_y.ray_spec.direction[2].abs() < 1e-12);
        assert!((geom_y.p0_kpc[1] - (-cutout_half)).abs() < 1e-9);
        assert!((geom_y.p0_kpc[2] - expected_by).abs() < 1e-9);
        assert!((geom_y.p1_kpc[1] - cutout_half).abs() < 1e-9);
        assert!((geom_y.p1_kpc[2] - expected_by).abs() < 1e-9);

        // Ray C: diagonal (1, 1, 0), offset (10, 10, 500) -> parallel (10, 10, 0), perp (0, 0, 500)
        let (b_diag, perp_diag) = periodic_impact_parameter_2d_kpc(
            [10_010.0, 10_010.0, 10_500.0],
            sub_pos,
            [1.0, 1.0, 0.0],
            box_size,
            z,
            h,
        );
        assert!((b_diag - 500.0 * scale).abs() < 1e-9);
        assert!(perp_diag[0].abs() < 1e-9);
        assert!(perp_diag[1].abs() < 1e-9);
        assert!((perp_diag[2] - 500.0 * scale).abs() < 1e-9);
    }

    #[test]
    fn test_finite_segment_clamping_and_asymmetric_endpoint_clipping() {
        let box_size = 35_000.0;
        let z = 0.5;
        let h = TNG_LITTLE_H;
        let scale = 1.0 / ((1.0 + z) * h);
        let sub_pos = [10_000.0, 10_000.0, 10_000.0];

        // Short ray stopping far from subhalo: starts at x=0, dl=300 (ends at x=300, 9700 ckpc/h short)
        let distant = temet_ray_to_cutout_rayspec(
            [0.0, 10_020.0, 10_000.0],
            [1.0, 0.0, 0.0],
            300.0,
            sub_pos,
            box_size,
            z,
            h,
            250.0,
        );
        let expected_distant_b = 9_700.0_f64.hypot(20.0) * scale;
        assert!((distant.b_kpc - expected_distant_b).abs() < 1e-6);

        // Asymmetric short ray: starts at x=9950, dl=500 (ends at x=10450), cutout_half=250
        let asym = temet_ray_to_cutout_rayspec(
            [9_950.0, 10_020.0, 10_000.0],
            [1.0, 0.0, 0.0],
            500.0,
            sub_pos,
            box_size,
            z,
            h,
            250.0,
        );
        assert!((asym.b_kpc - 20.0 * scale).abs() < 1e-9);
        assert!((asym.p0_kpc[0] - (-50.0 * scale)).abs() < 1e-9);
        assert!((asym.p1_kpc[0] - 250.0).abs() < 1e-9);
        assert!((asym.ray_spec.length_kpc - (250.0 + 50.0 * scale)).abs() < 1e-9);
    }

    #[test]
    fn test_sky_plane_azimuth_distinct_for_non_z_and_preserves_z() {
        // +z preserves standard (x, y) convention
        assert!((sky_plane_azimuth_deg([10.0, 0.0, 0.0], [0.0, 0.0, 1.0]) - 0.0).abs() < 1e-9);
        assert!((sky_plane_azimuth_deg([0.0, 10.0, 0.0], [0.0, 0.0, 1.0]) - 90.0).abs() < 1e-9);
        assert!((sky_plane_azimuth_deg([-10.0, 0.0, 0.0], [0.0, 0.0, 1.0]) - 180.0).abs() < 1e-9);
        assert!((sky_plane_azimuth_deg([0.0, -10.0, 0.0], [0.0, 0.0, 1.0]) - 270.0).abs() < 1e-9);

        // +x separates all 4 quadrants in the (y, z) sky plane
        assert!((sky_plane_azimuth_deg([0.0, 10.0, 0.0], [1.0, 0.0, 0.0]) - 0.0).abs() < 1e-9);
        assert!((sky_plane_azimuth_deg([0.0, 0.0, 10.0], [1.0, 0.0, 0.0]) - 90.0).abs() < 1e-9);
        assert!((sky_plane_azimuth_deg([0.0, -10.0, 0.0], [1.0, 0.0, 0.0]) - 180.0).abs() < 1e-9);
        assert!((sky_plane_azimuth_deg([0.0, 0.0, -10.0], [1.0, 0.0, 0.0]) - 270.0).abs() < 1e-9);

        // +y separates all 4 quadrants in the (x, -z) sky plane
        assert!((sky_plane_azimuth_deg([10.0, 0.0, 0.0], [0.0, 1.0, 0.0]) - 0.0).abs() < 1e-9);
        assert!((sky_plane_azimuth_deg([0.0, 0.0, -10.0], [0.0, 1.0, 0.0]) - 90.0).abs() < 1e-9);
        assert!((sky_plane_azimuth_deg([-10.0, 0.0, 0.0], [0.0, 1.0, 0.0]) - 180.0).abs() < 1e-9);
        assert!((sky_plane_azimuth_deg([0.0, 0.0, 10.0], [0.0, 1.0, 0.0]) - 270.0).abs() < 1e-9);

        // General oblique direction produces orthonormal right-handed basis
        let d = normalize_dir3([1.0, 2.0, 3.0]);
        let (e1, e2) = sky_plane_basis(d);
        let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        assert!((dot(e1, e1) - 1.0).abs() < 1e-12);
        assert!((dot(e2, e2) - 1.0).abs() < 1e-12);
        assert!(dot(e1, e2).abs() < 1e-12);
        assert!(dot(e1, d).abs() < 1e-12);
        assert!(dot(e2, d).abs() < 1e-12);
    }

    #[test]
    fn test_oblique_fullbox_periodic_image_minimization() {
        let box_size = 35_000.0;
        let z = 0.0;
        let h = TNG_LITTLE_H;
        let scale = 1.0 / h;
        let expected_b = 0.01 * std::f64::consts::SQRT_2 * box_size * scale;

        // d = (1, 1, 0), sub = (0, 0, 0), ray_pos = (0.49*L, 0.51*L, 0)
        // Component-wise min-image gives (+0.49*L, -0.49*L, 0) -> b ~ 0.693*L,
        // while periodic image shift (0, +1, 0) gives b = 0.01*sqrt(2)*L*scale.
        let (b_kpc, _perp) = periodic_impact_parameter_2d_kpc(
            [0.49 * box_size, 0.51 * box_size, 0.0],
            [0.0, 0.0, 0.0],
            [1.0, 1.0, 0.0],
            box_size,
            z,
            h,
        );
        assert!((b_kpc - expected_b).abs() < 1e-6, "b_kpc={b_kpc}, expected={expected_b}");

        let geom = temet_ray_to_cutout_rayspec(
            [0.49 * box_size, 0.51 * box_size, 0.0],
            [1.0, 1.0, 0.0],
            box_size,
            [0.0, 0.0, 0.0],
            box_size,
            z,
            h,
            250.0,
        );
        assert!((geom.b_kpc - expected_b).abs() < 1e-6);
    }

    #[test]
    fn test_o1_uniform_fullbox_matches_bruteforce_across_periodic_boundary() {
        // Use N=64 grid so brute force over all 4096 rays is instant, testing both:
        // - n_tiles_per_dim = 4 (SALSA 16-chunk 4x4 spatial tile concatenation)
        // - n_tiles_per_dim = 1 (unsplit uniform grid)
        let n_per_dim = 64usize;
        let box_size = 35_000.0;
        let z = 0.5;
        let h = TNG_LITTLE_H;
        // Place subhalo right near corner (0, 0) to force periodic wrapping across tile boundaries!
        let sub_pos = [34_920.0, 45.0, 12_000.0];
        let max_b_kpc = 1_500.0;

        for n_tiles in [1usize, SALSA_FULLBOX_TILES_PER_DIM] {
            let tile_n = n_per_dim / n_tiles;
            for cell_centered in [false, true] {
                // Build explicit concatenated ray_pos table exactly as temet's concat_spectra does
                let mut ray_table: Vec<[f64; 3]> = Vec::with_capacity(n_per_dim * n_per_dim);
                for tx in 0..n_tiles {
                    for ty in 0..n_tiles {
                        for lx in 0..tile_n {
                            for ly in 0..tile_n {
                                let ix = tx * tile_n + lx;
                                let iy = ty * tile_n + ly;
                                ray_table.push(uniform_fullbox_ray_pos(
                                    ix,
                                    iy,
                                    n_per_dim,
                                    box_size,
                                    cell_centered,
                                ));
                            }
                        }
                    }
                }

                let fast = match_uniform_fullbox_rays(
                    sub_pos,
                    box_size,
                    z,
                    h,
                    max_b_kpc,
                    n_per_dim,
                    n_tiles,
                    cell_centered,
                    1000,
                );

                // Brute-force scan directly over the concatenated ray_table
                let mut brute = Vec::new();
                for (global_idx, &pos) in ray_table.iter().enumerate() {
                    let (b_kpc, _) = periodic_impact_parameter_2d_kpc(
                        pos,
                        sub_pos,
                        [0.0, 0.0, 1.0],
                        box_size,
                        z,
                        h,
                    );
                    if b_kpc <= max_b_kpc + 1e-12 {
                        brute.push((global_idx, b_kpc));
                    }
                }
                brute.sort_by(|a, b| a.1.total_cmp(&b.1).then_with(|| a.0.cmp(&b.0)));

                assert!(!fast.is_empty(), "expected matches near corner");
                assert_eq!(
                    fast.len(),
                    brute.len(),
                    "O(1) count mismatch (n_tiles={n_tiles}, cell_centered={cell_centered})"
                );
                for (f, (b_idx, b_dist)) in fast.iter().zip(brute.iter()) {
                    assert_eq!(f.ray_index, *b_idx);
                    assert!((f.b_kpc - *b_dist).abs() < 1e-9);
                }
            }
        }
    }

    #[test]
    fn test_salsa_line_spec_no_silent_aliasing() {
        // Newly added temet transitions resolve to their exact rest wavelengths
        assert!((salsa_line_spec("FeII_1143").unwrap().lambda0_a - 1143.2260).abs() < 1e-6);
        assert!((salsa_line_spec("FeII_1096").unwrap().lambda0_a - 1096.8769).abs() < 1e-6);
        assert!((salsa_line_spec("CI_1194").unwrap().lambda0_a - 1194.0635).abs() < 1e-6);
        assert!((salsa_line_spec("FeI_2936").unwrap().lambda0_a - 2937.7603).abs() < 1e-6);

        // Bare ion key still falls back to primary transition
        assert_eq!(salsa_line_spec("FeII").unwrap().line_name, "FeII_2600");

        // Unlisted transition of a known ion MUST return None (never silently alias to FeII_2600!)
        assert!(salsa_line_spec("FeII_9999").is_none());
        assert!(salsa_line_spec("MgII_9999").is_none());
        assert!(temet_line_rest_wavelength_a("FeII_9999").is_none());
    }

    #[test]
    fn test_parse_tng_web_api_json_with_and_without_n_and_v90() {
        let z = 0.7;
        let lambda0 = 2796.3543;
        let lambda_sys = lambda0 * (1.0 + z);
        // Build a synthetic Gaussian optical depth line centered at v = 0 km/s
        let mut wave = Vec::new();
        let mut tau = Vec::new();
        let mut flux = Vec::new();
        for i in -40..=40 {
            let v = (i as f64) * 5.0; // -200..+200 km/s
            let w = lambda_sys * (1.0 + v / C_LIGHT_KMS);
            let t = 1.5 * (-(v / 30.0).powi(2)).exp();
            wave.push(w);
            tau.push(t);
            flux.push((-t).exp());
        }

        // Case A: Newer SALSA file WITH N_{line} and v90_{line}
        let json_new = serde_json::json!({
            "simName": "TNG50-1",
            "redshift": z,
            "snapshot": 59,
            "instrument": "DESI",
            "index": 9546,
            "lineNames": ["MgII_2796"],
            "wave": wave,
            "flux": flux,
            "tau_MgII_2796": tau,
            "EW_MgII_2796": 0.68,
            "N_MgII_2796": 3.16227766e13,
            "v90_MgII_2796": 72.5,
            "ray_pos": [1000.0, 2000.0, 0.0],
            "ray_dir": [0.0, 0.0, 1.0],
            "ray_total_dl": 35000.0
        })
        .to_string();

        let p_new = parse_temet_spectrum_json(&json_new).unwrap();
        assert_eq!(p_new.sim_name, "TNG50-1");
        assert_eq!(p_new.snapshot, Some(59));
        assert_eq!(p_new.ray_index, Some(9546));

        let lines_new = temet_payload_to_ion_spectra(&p_new);
        assert_eq!(lines_new.len(), 1);
        let l = &lines_new[0];
        assert_eq!(l.cgs_ion, Some(IonId::MgII));
        assert!(l.has_native_n);
        assert!(l.has_native_v90);
        assert!((l.log10_n_cm2 - 13.5).abs() < 1e-4);
        assert!((l.dv90_kms - 72.5).abs() < 1e-9);
        assert!((l.ew_rest_a - (0.68 / 1.7)).abs() < 1e-9);
        let spec = l.ion_spectrum.as_ref().expect("MgII maps to IonSpectrum");
        assert_eq!(spec.ion, IonId::MgII);
        assert!((spec.ew_angstrom - (0.68 / 1.7)).abs() < 1e-9);

        // Case B: Older SALSA file WITHOUT N_{line} and v90_{line}
        let json_old = serde_json::json!({
            "simName": "TNG50-1",
            "redshift": z,
            "snapshot": 59,
            "instrument": "DESI",
            "index": 9546,
            "lineNames": ["MgII_2796"],
            "wave": wave,
            "flux": flux,
            "tau_MgII_2796": tau,
            "EW_MgII_2796": 0.68,
            "ray_pos": [1000.0, 2000.0, 0.0],
            "ray_dir": [0.0, 0.0, 1.0],
            "ray_total_dl": 35000.0
        })
        .to_string();

        let p_old = parse_temet_spectrum_json(&json_old).unwrap();
        let lines_old = temet_payload_to_ion_spectra(&p_old);
        assert_eq!(lines_old.len(), 1);
        let lo = &lines_old[0];
        assert!(!lo.has_native_n);
        assert!(!lo.has_native_v90);
        assert!(lo.log10_n_cm2 > 12.0 && lo.log10_n_cm2 < 15.0, "AOD fallback logN={}", lo.log10_n_cm2);
        assert!(lo.dv90_kms > 50.0 && lo.dv90_kms < 150.0, "fallback dv90={}", lo.dv90_kms);
        assert!(lo.v_centroid_kms.abs() < 1.0, "symmetric line centroid={}", lo.v_centroid_kms);
    }

    #[test]
    fn test_non_cgs_salsa_ion_parses_cleanly() {
        // AlII is one of the 7 SALSA ions outside CGS's 16-ion canonical set
        let json = serde_json::json!({
            "simName": "TNG50-1",
            "redshift": 0.1,
            "instrument": "COS-G185M",
            "wave": [1837.0, 1837.866, 1838.7],
            "flux": [1.0, 0.5, 1.0],
            "tau_AlII_1670": [0.0, std::f64::consts::LN_2, 0.0],
            "EW_AlII_1670": 0.22
        })
        .to_string();
        let p = parse_temet_spectrum_json(&json).unwrap();
        let lines = temet_payload_to_ion_spectra(&p);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].ion_key, "AlII");
        assert_eq!(lines[0].cgs_ion, None);
        assert!(lines[0].ion_spectrum.is_none());
        assert!((lines[0].ew_rest_a - 0.2).abs() < 1e-9);
    }

    #[test]
    fn test_parse_bridge_structured_json_payload() {
        let json = serde_json::json!({
            "file_kind": "abs_spectra",
            "sim_name": "TNG50-1",
            "redshift": 0.5,
            "snapshot": 67,
            "instrument": "COS-G130M",
            "count": 1000000,
            "ray_index": 42,
            "line_names": ["OVI_1031", "OVI_1037"],
            "wave": [1547.5, 1547.88915, 1548.3],
            "flux": [1.0, 0.4, 1.0],
            "lines": {
                "OVI_1031": {
                    "tau": [0.0, 0.91629, 0.0],
                    "ew_obs_a": 0.30,
                    "n_cm2": 1.0e14,
                    "v90_kms": 64.0
                },
                "OVI_1037": {
                    "tau": [0.0, 0.45814, 0.0],
                    "ew_obs_a": 0.15,
                    "n_cm2": null,
                    "v90_kms": null
                }
            },
            "ray_pos": [500.0, 750.0, 0.0],
            "ray_dir": [0.0, 0.0, 1.0],
            "ray_total_dl": 35000.0
        })
        .to_string();

        let p = parse_temet_spectrum_json(&json).unwrap();
        assert_eq!(p.sim_name, "TNG50-1");
        assert_eq!(p.ray_index, Some(42));
        assert_eq!(p.count, Some(1_000_000));
        let lines = temet_payload_to_ion_spectra(&p);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].line_name, "OVI_1031");
        assert!(lines[0].has_native_n);
        assert!((lines[0].log10_n_cm2 - 14.0).abs() < 1e-9);
        assert!((lines[0].ew_rest_a - 0.2).abs() < 1e-9);
        assert_eq!(lines[1].line_name, "OVI_1037");
        assert!(!lines[1].has_native_n);
        assert!(!lines[1].has_native_v90);
        assert!((lines[1].ew_rest_a - 0.1).abs() < 1e-9);
    }

    #[test]
    fn salsa_atomic_data_preserves_temet_generation_constants_and_oviii_lya1() {
        // O VIII primary line must be the 2x stronger Lya1 component (OVIII_18b, 18.9671 A)
        let oviii = SALSA_IONS.iter().find(|i| i.key == "OVIII").unwrap();
        assert_eq!(oviii.primary_line, "OVIII_18b");
        assert!((oviii.primary_lambda_a - 18.9671).abs() < 1e-6);

        let oviii_b = salsa_line_spec("OVIII_18b").unwrap();
        let oviii_a = salsa_line_spec("OVIII_18a").unwrap();
        assert!(oviii_b.f_osc > 1.9 * oviii_a.f_osc);

        // Preserve TEMET util.py generation wavelengths and f_osc for SALSA decoding
        // so velocity zero points and AOD fallbacks match the archived spectra.
        let civ_1548 = salsa_line_spec("CIV_1548").unwrap();
        assert!((civ_1548.lambda0_a - 1548.1950).abs() < 1e-6);
        assert!((civ_1548.f_osc - 0.1908).abs() < 1e-6);

        let civ_1550 = salsa_line_spec("CIV_1550").unwrap();
        assert!((civ_1550.lambda0_a - 1550.7700).abs() < 1e-6);
        assert!((civ_1550.f_osc - 0.09522).abs() < 1e-6);

        let siiv_1393 = salsa_line_spec("SiIV_1393").unwrap();
        assert!((siiv_1393.lambda0_a - 1393.7550).abs() < 1e-6);

        let siiv_1402 = salsa_line_spec("SiIV_1402").unwrap();
        assert!((siiv_1402.lambda0_a - 1402.7700).abs() < 1e-6);

        let siii_1190 = salsa_line_spec("SiII_1190").unwrap();
        assert!((siii_1190.f_osc - 0.2930).abs() < 1e-6);

        let siii_1193 = salsa_line_spec("SiII_1193").unwrap();
        assert!((siii_1193.f_osc - 0.5840).abs() < 1e-6);
    }

    #[test]
    fn uniform_fullbox_ray_index_zero_n_per_dim_no_div_by_zero() {
        assert_eq!(uniform_fullbox_ray_index(0, 0, 0, SALSA_FULLBOX_TILES_PER_DIM), 0);
        assert_eq!(uniform_fullbox_ray_index(3, 5, 0, 4), 5);
        assert_eq!(uniform_fullbox_ray_index(0, 0, 0, 1), 0);
        assert_eq!(uniform_fullbox_ray_index(0, 0, 0, 0), 0);
        // Extreme indices must saturate instead of panicking in debug builds
        let _ = uniform_fullbox_ray_index(usize::MAX, usize::MAX, usize::MAX - 1, 2);
    }

    #[test]
    fn test_parse_salsa_filename_rejects_malformed_negative_z_and_traversal() {
        for bad in [
            "abs_spectra_TNG50-1_z-0.5_n1000d2-fullbox_DESI_MgII.hdf5",
            "abs_spectra__z0.7_n1000d2-fullbox_DESI_MgII.hdf5",
            "abs_spectra_.._z0.7_n1000d2-fullbox_DESI_MgII.hdf5",
            "integral_TNG50-1_z-1.0_n1000d2-fullbox_dm.hdf5",
            "integral_.._z0.7_n1000d2-fullbox_dm.hdf5",
            "abs_spectra_TNG50-1_z0.7_n1000d2-fullbox_DESI_MgII.",
        ] {
            assert!(
                parse_salsa_filename(bad).is_none(),
                "expected None for malformed filename {bad:?}"
            );
        }
        let win = parse_salsa_filename(
            "dir\\sub\\abs_spectra_TNG50-1_z0.7_n1000d2-fullbox_DESI_MgII.hdf5",
        )
        .unwrap();
        assert_eq!(win.sim, "TNG50-1");
        assert_eq!(win.ion, "MgII");
    }

    #[test]
    fn test_unit_conversions_and_grid_matcher_guard_non_finite_and_invalid_z() {
        assert_eq!(obs_wave_to_velocity_kms(f64::NAN, 1215.67, 0.5), 0.0);
        assert_eq!(obs_wave_to_velocity_kms(1215.67, 1215.67, -1.0), 0.0);
        assert_eq!(obs_wave_to_velocity_kms(1215.67, 1e-320, 0.0), 0.0);
        let grid = obs_wave_grid_to_velocity_kms(&[f64::NAN, 1215.67, f64::INFINITY], 1215.67, 0.0);
        assert!(grid.iter().all(|v| v.is_finite()));
        assert_eq!(obs_wave_grid_to_velocity_kms(&[1215.67], 1e-320, 0.0), vec![0.0]);

        assert_eq!(obs_ew_to_rest_ew_angstrom(1.0, -1.0), 0.0);
        assert_eq!(obs_ew_to_rest_ew_angstrom(1.0, -2.0), 0.0);
        assert_eq!(obs_ew_to_rest_ew_angstrom(f64::INFINITY, 0.5), 0.0);

        assert_eq!(ckpc_h_to_physical_kpc(10.0, -1.0, 0.7), 0.0);
        assert_eq!(ckpc_h_to_physical_kpc(10.0, 0.5, 0.0), 0.0);
        assert_eq!(ckpc_h_to_physical_kpc(f64::NAN, 0.5, 0.7), 0.0);
        assert_eq!(physical_kpc_to_ckpc_h(10.0, -1.0, 0.7), 0.0);
        assert_eq!(physical_kpc_to_ckpc_h(10.0, 0.5, -0.7), 0.0);
        assert_eq!(physical_kpc_to_ckpc_h(f64::INFINITY, 0.5, 0.7), 0.0);
        assert_eq!(physical_kpc_to_ckpc_h(1e308, 1.0, 1.0), f64::MAX);
        assert_eq!(physical_kpc_to_ckpc_h(-1e308, 1.0, 1.0), f64::MIN);

        assert!(periodic_min_image(f64::INFINITY, 100.0).is_infinite());
        assert_eq!(periodic_min_image(f64::MAX, f64::MAX), 0.0);
        let p_pos = periodic_min_image(0.75 * f64::MAX, f64::MAX);
        assert!(p_pos.is_finite() && (p_pos + 0.25 * f64::MAX).abs() <= 1e-15 * f64::MAX);
        let p_neg = periodic_min_image(-0.75 * f64::MAX, f64::MAX);
        assert!(p_neg.is_finite() && (p_neg - 0.25 * f64::MAX).abs() <= 1e-15 * f64::MAX);
        assert_eq!(periodic_min_image(-1e-20, 100.0), 0.0);
        assert_eq!(periodic_min_image(0.0, f64::from_bits(1)), 0.0);
        assert_eq!(uniform_fullbox_ray_pos(0, 0, 0, 35_000.0, false), [0.0, 0.0, 0.0]);
        assert_eq!(uniform_fullbox_ray_pos(1, 2, 10, f64::NAN, true), [0.0, 0.0, 0.0]);

        // Bad inputs to match_uniform_fullbox_rays return empty vec without panic
        assert!(match_uniform_fullbox_rays([f64::NAN, 0.0, 0.0], 35_000.0, 0.5, 0.6774, 100.0, 16, 4, false, 10).is_empty());
        assert!(match_uniform_fullbox_rays([0.0, 0.0, 0.0], 35_000.0, -1.0, 0.6774, 100.0, 16, 4, false, 10).is_empty());
        assert!(match_uniform_fullbox_rays([0.0, 0.0, 0.0], 35_000.0, 0.5, 0.0, 100.0, 16, 4, false, 10).is_empty());
        assert!(match_uniform_fullbox_rays([0.0, 0.0, 0.0], f64::from_bits(1), 0.5, 0.6774, 100.0, 16, 4, false, 10).is_empty());
        assert!(match_uniform_fullbox_rays([0.0, 0.0, 0.0], 35_000.0, 0.5, 0.6774, 100.0, usize::MAX, 4, false, 10).is_empty());
        // Huge max_b_kpc avoids squaring overflow and conversion overflow (full-scan matches all 64)
        let all = match_uniform_fullbox_rays([0.0, 0.0, 0.0], 1000.0, 0.0, 1.0, 1e200, 4, 1, false, 100);
        assert_eq!(all.len(), 16);
        assert!(all.iter().all(|m| m.b_kpc.is_finite() && m.azimuth_deg < 360.0));
        let all_overflow = match_uniform_fullbox_rays([0.0, 0.0, 0.0], 1000.0, 1.0, 1.0, 1e308, 8, 1, false, 100);
        assert_eq!(all_overflow.len(), 64);
        assert!(all_overflow.iter().all(|m| m.b_kpc.is_finite() && m.azimuth_deg < 360.0));
    }

    #[test]
    fn test_parse_and_convert_rejects_mismatched_tau_bad_z_and_handles_nan_direct_payload() {
        // Empty wave/flux and length mismatch
        assert!(parse_temet_spectrum_json(r#"{"wave":[],"flux":[]}"#).is_err());
        assert!(parse_temet_spectrum_json(r#"{"wave":[1.0,2.0],"flux":[1.0]}"#).is_err());

        // Unphysical redshift <= -1.0
        for bad_z in [-1.0, -2.5] {
            let s = serde_json::json!({"redshift": bad_z, "wave": [1215.0, 1216.0], "flux": [1.0, 1.0]}).to_string();
            assert!(parse_temet_spectrum_json(&s).is_err(), "expected Err for z={bad_z}");
        }

        // Mismatched flat tau_* and structured lines.*.tau
        let bad_flat = serde_json::json!({
            "redshift": 0.5,
            "wave": [1500.0, 1501.0, 1502.0],
            "flux": [1.0, 0.8, 1.0],
            "tau_MgII_2796": [0.0, 0.2]
        }).to_string();
        assert!(parse_temet_spectrum_json(&bad_flat).is_err());

        let bad_struct = serde_json::json!({
            "redshift": 0.5,
            "wave": [1500.0, 1501.0, 1502.0],
            "flux": [1.0, 0.8, 1.0],
            "lines": {"MgII_2796": {"tau": [0.0]}}
        }).to_string();
        assert!(parse_temet_spectrum_json(&bad_struct).is_err());

        // Nested single-element array and oversized snapshot (> u32::MAX)
        let nested = serde_json::json!({
            "redshift": 0.1,
            "snapshot": 5_000_000_000_u64,
            "ray_index": [[[[42]]]],
            "wave": [1215.0, 1216.0],
            "flux": [1.0, 0.9]
        }).to_string();
        let parsed = parse_temet_spectrum_json(&nested).unwrap();
        assert_eq!(parsed.ray_index, Some(42));
        assert_eq!(parsed.snapshot, None);

        // Directly constructed payloads with mismatched shape / bad redshift / NaN & Inf values
        let mut lines = BTreeMap::new();
        lines.insert("HI_1215".to_string(), TemetLineRawData { tau: None, ew_obs_a: None, n_cm2: None, v90_kms: None });
        let mismatch_payload = TemetSingleSpectrumPayload {
            sim_name: "test".into(),
            redshift: 0.0,
            snapshot: None,
            instrument: "idealized".into(),
            ray_index: None,
            count: None,
            wave_obs_a: vec![1215.0, 1216.0],
            flux: vec![1.0],
            lines: lines.clone(),
            ray_pos_ckpc_h: None,
            ray_dir: None,
            ray_total_dl_ckpc_h: None,
        };
        assert!(temet_payload_to_ion_spectra(&mismatch_payload).is_empty());

        let mut bad_z_payload = mismatch_payload.clone();
        bad_z_payload.flux = vec![1.0, 0.5];
        bad_z_payload.redshift = -1.0;
        assert!(temet_payload_to_ion_spectra(&bad_z_payload).is_empty());

        let nan_payload = TemetSingleSpectrumPayload {
            sim_name: "test".into(),
            redshift: 0.2,
            snapshot: None,
            instrument: "idealized".into(),
            ray_index: None,
            count: None,
            wave_obs_a: vec![f64::NAN, 1458.0, 1459.0, f64::INFINITY],
            flux: vec![f64::NAN, 0.5, 0.8, f64::INFINITY],
            lines,
            ray_pos_ckpc_h: None,
            ray_dir: None,
            ray_total_dl_ckpc_h: None,
        };
        let converted = temet_payload_to_ion_spectra(&nan_payload);
        assert_eq!(converted.len(), 1);
        let c = &converted[0];
        assert!(c.velocity_kms.iter().all(|v| v.is_finite()));
        assert!(c.tau.iter().all(|v| v.is_finite()));
        assert!(c.ew_rest_a.is_finite());
        assert!(c.log10_n_cm2.is_finite());
        assert!(c.dv90_kms.is_finite());
        assert!(c.v_centroid_kms.is_finite());
    }
}
