//! Universal Multi-Code Simulation Auto-Importer & Live Schema Mapper (Wave 50B).
//!
//! Zero-dependency pure-Rust format fingerprinting, parsing, physical-unit conversion,
//! and live schema mapping into [`GasSnapshot`] across major astrophysical simulation
//! codes and tabular formats:
//!
//! - **Gadget-2 / Gadget-4 / AREPO / GIZMO**: HDF5 & legacy binary schema + comoving $(a, h)$
//!   and internal-energy $u \to T$ unit conversion.
//! - **SWIFT**: Cosmological HDF5 (`Units`, `Cosmology`, `PartType0/Densities`, `InternalEnergies`,
//!   `SmoothedMetalMassFractions`).
//! - **RAMSES**: `info_XXXXX.txt` cosmological/unit header (`unit_l`, `unit_d`, `unit_t`, `boxlen`,
//!   `aexp`, `H0`) + hydro cell ASCII/binary table ingestion.
//! - **Enzo**: AMR parameter header (`CosmologyCurrentRedshift`, `LengthUnits`, `DensityUnits`,
//!   `TimeUnits`) + hierarchical grid-to-cell flattening.
//! - **ChaNGa / Gasoline / Tipsy**: Standard 32-byte binary header (big-endian & little-endian
//!   auto-detected) + gas/dark/star particle reader & writer.
//! - **Astropy ECSV**: `# %ECSV` YAML column & unit header parser (`kpc`, `Mpc`, `Msun`, `km/s`,
//!   `K`, `cm**-3`, `g / cm**3`, `uG`).
//! - **CSV / TSV / IPAC**: Delimiter auto-detection and canonical field alias matching.

use crate::snapshot::{GasSnapshot, SimFormat, SnapshotMeta, StarParticles};
use byteorder::{BigEndian, LittleEndian, ReadBytesExt, WriteBytesExt};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fmt::Write as FmtWrite;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::Instant;
use thiserror::Error;

/// Exact IAU/CODATA physical constants in CGS.
pub const KPC_CM: f64 = 3.085_677_581_491_367e21;
pub const MPC_CM: f64 = 3.085_677_581_491_367e24;
pub const PC_CM: f64 = 3.085_677_581_491_367e18;
pub const MSUN_G: f64 = crate::cosmology::MSUN_G;
pub const M_PROTON_G: f64 = 1.672_621_923_69e-24;

/// A file's length unit [cm], exact when the file wrote a rounded pc, kpc or Mpc (TNG: 3.085678e21).
/// Same rule as `_exact_length_unit` in `scripts/hdf5_mmap_bridge.py`.
fn exact_length_unit(cm: f64) -> f64 {
    [PC_CM, KPC_CM, MPC_CM].into_iter().find(|exact| (cm / exact - 1.0).abs() <= 2.0e-4).unwrap_or(cm)
}
pub const K_BOLTZMANN_CGS: f64 = 1.380_649e-16;
pub const KELVIN_PER_EV: f64 = 11_604.518_121_550_082;
pub const DEFAULT_GAMMA: f64 = 5.0 / 3.0;
pub const DEFAULT_XH: f64 = 0.76;
pub const DEFAULT_MU_IONIZED: f64 = 4.0 / (3.0 + 5.0 * DEFAULT_XH);
pub const DEFAULT_SOLAR_Z: f64 = crate::snapshot::Z_SOLAR_MASS_FRAC;

const HDF5_MAGIC: &[u8; 8] = b"\x89HDF\r\n\x1a\n";
const RAMSES_BIN_MAGIC: &[u8; 8] = b"CGSRAM01";
/// Volume-equivalent sphere diameter factor `(6 / pi)^(1/3)` converting RAMSES cell width
/// `dx` to `hsml_kpc` so `deposit_gas_level_cartesian_grid` recovers `V_cell = dx^3`.
const RAMSES_VOLUME_EQ_DIAMETER_GAMMA: f64 = 1.240_700_981_798_800_2;

#[derive(Debug, Error)]
pub enum UniversalImportError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("invalid dataset payload: {0}")]
    InvalidFormat(String),
    #[error("missing required column mapping: {0}")]
    MissingMapping(String),
    #[error("unknown demo fixture '{0}'")]
    UnknownDemo(String),
    #[error("empty dataset: no gas particles or cells parsed")]
    EmptyDataset,
    #[error("import cancelled: the client closed the request before the snapshot was installed")]
    Cancelled,
}

/// Supported astrophysical simulation & catalog dataset formats.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DatasetFormat {
    SwiftHdf5,
    Gadget4Arepo,
    RamsesAmr,
    EnzoAmr,
    TipsyBinary,
    ArrowColumnar,
    AstropyEcsv,
    TabularCsvTsv,
    Unknown,
}

impl DatasetFormat {
    pub fn id(self) -> &'static str {
        match self {
            Self::SwiftHdf5 => "swift_hdf5",
            Self::Gadget4Arepo => "gadget4_arepo",
            Self::RamsesAmr => "ramses_amr",
            Self::EnzoAmr => "enzo_amr",
            Self::TipsyBinary => "tipsy_binary",
            Self::ArrowColumnar => "arrow_columnar",
            Self::AstropyEcsv => "astropy_ecsv",
            Self::TabularCsvTsv => "tabular_csv_tsv",
            Self::Unknown => "unknown",
        }
    }

    pub fn from_id(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "swift" | "swift_hdf5" | "swift_eagle" => Some(Self::SwiftHdf5),
            "gadget" | "gadget4" | "gadget4_arepo" | "arepo" | "gizmo" | "eagle" => {
                Some(Self::Gadget4Arepo)
            }
            "ramses" | "ramses_amr" | "ramses_disk" => Some(Self::RamsesAmr),
            "enzo" | "enzo_amr" | "enzo_filament" => Some(Self::EnzoAmr),
            "tipsy" | "tipsy_binary" | "changa" | "gasoline" | "tipsy_changa" => {
                Some(Self::TipsyBinary)
            }
            "arrow" | "arrow_ipc" | "arrow_columnar" | "cgsarrow" | "columnar" | "ipc" => {
                Some(Self::ArrowColumnar)
            }
            "ecsv" | "astropy_ecsv" => Some(Self::AstropyEcsv),
            "csv" | "tsv" | "ipac" | "tabular" | "tabular_csv_tsv" => Some(Self::TabularCsvTsv),
            _ => None,
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::SwiftHdf5 => "SWIFT Cosmological HDF5",
            Self::Gadget4Arepo => "Gadget-4 / AREPO / GIZMO",
            Self::RamsesAmr => "RAMSES AMR (info + hydro)",
            Self::EnzoAmr => "Enzo / yt AMR Hierarchy",
            Self::TipsyBinary => "ChaNGa / Gasoline / Tipsy Binary",
            Self::ArrowColumnar => "CGS Arrow Columnar IPC Stream",
            Self::AstropyEcsv => "Astropy ECSV (YAML Units)",
            Self::TabularCsvTsv => "CSV / TSV / IPAC Table",
            Self::Unknown => "Unrecognized Dataset",
        }
    }

    pub fn sim_format(self) -> SimFormat {
        match self {
            Self::SwiftHdf5 => SimFormat::Swift,
            Self::Gadget4Arepo => SimFormat::Gadget4,
            Self::RamsesAmr => SimFormat::Ramses,
            Self::EnzoAmr => SimFormat::Enzo,
            Self::TipsyBinary => SimFormat::GizmoFire,
            Self::ArrowColumnar => SimFormat::CgsBinary,
            Self::AstropyEcsv | Self::TabularCsvTsv | Self::Unknown => SimFormat::Synthetic,
        }
    }

    pub fn default_unit_preset(self) -> UnitPreset {
        match self {
            Self::SwiftHdf5 => UnitPreset::Swift,
            Self::Gadget4Arepo => UnitPreset::Gadget4,
            Self::RamsesAmr => UnitPreset::Ramses,
            Self::EnzoAmr => UnitPreset::Enzo,
            Self::TipsyBinary => UnitPreset::Tipsy,
            Self::ArrowColumnar
            | Self::AstropyEcsv
            | Self::TabularCsvTsv
            | Self::Unknown => UnitPreset::AstroKpcMsunKms,
        }
    }
}

/// Result of format fingerprinting on a filename + header byte sample.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FormatDetectionResult {
    pub format: DatasetFormat,
    pub format_id: String,
    pub display_name: String,
    pub confidence: f64,
    pub evidence: Vec<String>,
    pub byte_order: Option<String>,
    pub delimiter: Option<String>,
}

/// Unit preset identifiers matching major astrophysical simulation conventions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UnitPreset {
    Cgs,
    AstroKpcMsunKms,
    Gadget4,
    Swift,
    Ramses,
    Enzo,
    Tipsy,
}

impl UnitPreset {
    pub fn id(self) -> &'static str {
        match self {
            Self::Cgs => "cgs",
            Self::AstroKpcMsunKms => "astro_kpc_msun_kms",
            Self::Gadget4 => "gadget4",
            Self::Swift => "swift",
            Self::Ramses => "ramses",
            Self::Enzo => "enzo",
            Self::Tipsy => "tipsy",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Cgs => "CGS (cm, g, cm/s, g/cm^3, K)",
            Self::AstroKpcMsunKms => "Astro (kpc, Msun, km/s, cm^-3, K)",
            Self::Gadget4 => "Gadget-4 / AREPO (ckpc/h, 1e10 Msun/h, km/s, u)",
            Self::Swift => "SWIFT (Mpc, 1e10 Msun, km/s, u)",
            Self::Ramses => "RAMSES Code Units (unit_l, unit_d, unit_t)",
            Self::Enzo => "Enzo Code Units (LengthUnits, DensityUnits, TimeUnits)",
            Self::Tipsy => "Tipsy / ChaNGa (kpc, Msun, km/s, g/cm^3, K)",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LengthUnit {
    Kpc,
    Mpc,
    Pc,
    Cm,
    CodeUnit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MassUnit {
    Msun,
    Msun1e10,
    Gram,
    CodeUnit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VelocityUnit {
    KmPerS,
    CmPerS,
    CodeUnit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DensityUnit {
    NhCm3,
    GPerCm3,
    MsunPerKpc3,
    Msun1e10PerKpc3,
    CodeUnit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThermalUnit {
    Kelvin,
    ElectronVolt,
    SpecificInternalEnergyKms2,
    SpecificInternalEnergyCgs,
    CodeUnit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MetallicityUnit {
    ZSolar,
    MassFraction,
    LogZSolar,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BFieldUnit {
    MicroGauss,
    Gauss,
    CodeUnit,
}

fn default_one() -> f64 {
    1.0
}
fn default_hubble() -> f64 {
    0.6774
}
fn default_gamma() -> f64 {
    DEFAULT_GAMMA
}
fn default_mu() -> f64 {
    DEFAULT_MU_IONIZED
}
fn default_xh() -> f64 {
    DEFAULT_XH
}
fn default_zsolar() -> f64 {
    DEFAULT_SOLAR_Z
}
fn default_unit_length_cm() -> f64 {
    KPC_CM
}
fn default_unit_mass_g() -> f64 {
    MSUN_G
}
fn default_unit_velocity_cms() -> f64 {
    1.0e5
}

/// Complete physical-unit conversion specification mapping code or catalog units into
/// HaloSight canonical physical units (`kpc`, `km/s`, `n_H [cm^-3]`, `K`, `Msun`, `Z_sun`, `uG`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UnitConversionSpec {
    pub preset: UnitPreset,
    pub length_unit: LengthUnit,
    pub mass_unit: MassUnit,
    pub velocity_unit: VelocityUnit,
    pub density_unit: DensityUnit,
    pub thermal_unit: ThermalUnit,
    pub metallicity_unit: MetallicityUnit,
    pub bfield_unit: BFieldUnit,
    #[serde(default = "default_unit_length_cm")]
    pub unit_length_cm: f64,
    #[serde(default = "default_unit_mass_g")]
    pub unit_mass_g: f64,
    #[serde(default = "default_unit_velocity_cms")]
    pub unit_velocity_cms: f64,
    #[serde(default)]
    pub unit_density_cgs: Option<f64>,
    #[serde(default)]
    pub unit_time_s: Option<f64>,
    #[serde(default = "default_one")]
    pub scale_factor_a: f64,
    #[serde(default = "default_hubble")]
    pub hubble_h: f64,
    #[serde(default)]
    pub comoving_a_scaling: bool,
    #[serde(default)]
    pub little_h_scaling: bool,
    #[serde(default = "default_gamma")]
    pub gamma: f64,
    #[serde(default = "default_mu")]
    pub mu: f64,
    #[serde(default = "default_xh")]
    pub hydrogen_mass_fraction: f64,
    #[serde(default = "default_zsolar")]
    pub solar_metallicity: f64,
    /// Header cosmology (`HubbleParam`, `Omega0`, `OmegaLambda`) of a comoving run, carried onto
    /// `SnapshotMeta::cosmology`; `None` when the header has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cosmology: Option<crate::cosmology::FlatLcdmCosmology>,
    /// Multiplicative factor converting raw smoothing length `h` to compact-support radius `H = kernel_gamma * h`.
    /// Defaults to `1.0` (Gadget/AREPO/CGS); set to `HydroScheme/Kernel gamma` (default `sqrt(10/3) ≈ 1.825742`) for SWIFT,
    /// and `(6/pi)^(1/3) ≈ 1.240701` for Enzo AMR cell widths `dx` so `(pi/6)*hsml^3 == dx^3`.
    #[serde(default = "default_hsml_kernel_gamma")]
    pub hsml_kernel_gamma: f64,
}

/// Default SWIFT 3D kernel_gamma = H/h for Cubic spline (M4): `sqrt(10/3) ≈ 1.825741858`.
/// Matches `SWIFT_KERNEL_GAMMA_3D["Cubic spline (M4)"]` in `scripts/hdf5_mmap_bridge.py`.
pub const SWIFT_DEFAULT_KERNEL_GAMMA: f64 = 1.825_741_858_350_553_8;

fn default_hsml_kernel_gamma() -> f64 {
    1.0
}

/// Map a SWIFT `HydroScheme/Kernel function` name to its 3D compact-support ratio `H/h`.
pub fn swift_kernel_gamma_from_name(name: &str) -> Option<f64> {
    match name.trim() {
        "Cubic spline (M4)" => Some((10.0_f64 / 3.0).sqrt()),
        "Quartic spline (M5)" => Some((375.0_f64 / 92.0).sqrt()),
        "Quintic spline (M6)" => Some((135.0_f64 / 28.0).sqrt()),
        "Wendland C2" => Some((15.0_f64 / 4.0).sqrt()),
        "Wendland C4" => Some((39.0_f64 / 8.0).sqrt()),
        "Wendland C6" => Some(6.0_f64.sqrt()),
        _ => None,
    }
}

impl Default for UnitConversionSpec {
    fn default() -> Self {
        Self::from_preset(UnitPreset::AstroKpcMsunKms)
    }
}

impl UnitConversionSpec {
    /// Construct a standard preset unit specification for a given code or physical unit family.
    pub fn from_preset(preset: UnitPreset) -> Self {
        match preset {
            UnitPreset::Cgs => Self {
                preset,
                length_unit: LengthUnit::Cm,
                mass_unit: MassUnit::Gram,
                velocity_unit: VelocityUnit::CmPerS,
                density_unit: DensityUnit::GPerCm3,
                thermal_unit: ThermalUnit::Kelvin,
                metallicity_unit: MetallicityUnit::MassFraction,
                bfield_unit: BFieldUnit::Gauss,
                unit_length_cm: 1.0,
                unit_mass_g: 1.0,
                unit_velocity_cms: 1.0,
                unit_density_cgs: Some(1.0),
                unit_time_s: Some(1.0),
                scale_factor_a: 1.0,
                hubble_h: 0.6774,
                comoving_a_scaling: false,
                little_h_scaling: false,
                gamma: DEFAULT_GAMMA,
                mu: DEFAULT_MU_IONIZED,
                hydrogen_mass_fraction: DEFAULT_XH,
                solar_metallicity: DEFAULT_SOLAR_Z,
                cosmology: None,
                hsml_kernel_gamma: 1.0,
            },
            UnitPreset::AstroKpcMsunKms => Self {
                preset,
                length_unit: LengthUnit::Kpc,
                mass_unit: MassUnit::Msun,
                velocity_unit: VelocityUnit::KmPerS,
                density_unit: DensityUnit::NhCm3,
                thermal_unit: ThermalUnit::Kelvin,
                metallicity_unit: MetallicityUnit::ZSolar,
                bfield_unit: BFieldUnit::MicroGauss,
                unit_length_cm: KPC_CM,
                unit_mass_g: MSUN_G,
                unit_velocity_cms: 1.0e5,
                unit_density_cgs: None,
                unit_time_s: None,
                scale_factor_a: 1.0,
                hubble_h: 0.6774,
                comoving_a_scaling: false,
                little_h_scaling: false,
                gamma: DEFAULT_GAMMA,
                mu: DEFAULT_MU_IONIZED,
                hydrogen_mass_fraction: DEFAULT_XH,
                solar_metallicity: DEFAULT_SOLAR_Z,
                cosmology: None,
                hsml_kernel_gamma: 1.0,
            },
            UnitPreset::Gadget4 => Self {
                preset,
                length_unit: LengthUnit::CodeUnit,
                mass_unit: MassUnit::CodeUnit,
                velocity_unit: VelocityUnit::CodeUnit,
                density_unit: DensityUnit::CodeUnit,
                thermal_unit: ThermalUnit::CodeUnit,
                metallicity_unit: MetallicityUnit::MassFraction,
                bfield_unit: BFieldUnit::CodeUnit,
                unit_length_cm: KPC_CM,
                unit_mass_g: 1.0e10 * MSUN_G,
                unit_velocity_cms: 1.0e5,
                unit_density_cgs: None,
                unit_time_s: None,
                scale_factor_a: 1.0,
                hubble_h: 0.6774,
                comoving_a_scaling: true,
                little_h_scaling: true,
                gamma: DEFAULT_GAMMA,
                mu: DEFAULT_MU_IONIZED,
                hydrogen_mass_fraction: DEFAULT_XH,
                solar_metallicity: DEFAULT_SOLAR_Z,
                cosmology: None,
                hsml_kernel_gamma: 1.0,
            },
            UnitPreset::Swift => Self {
                preset,
                length_unit: LengthUnit::CodeUnit,
                mass_unit: MassUnit::CodeUnit,
                velocity_unit: VelocityUnit::CodeUnit,
                density_unit: DensityUnit::CodeUnit,
                thermal_unit: ThermalUnit::CodeUnit,
                metallicity_unit: MetallicityUnit::MassFraction,
                bfield_unit: BFieldUnit::MicroGauss,
                unit_length_cm: MPC_CM,
                unit_mass_g: 1.0e10 * MSUN_G,
                unit_velocity_cms: 1.0e5,
                unit_density_cgs: None,
                unit_time_s: None,
                scale_factor_a: 1.0,
                hubble_h: 0.6777,
                comoving_a_scaling: true,
                little_h_scaling: false,
                gamma: DEFAULT_GAMMA,
                mu: DEFAULT_MU_IONIZED,
                hydrogen_mass_fraction: DEFAULT_XH,
                solar_metallicity: DEFAULT_SOLAR_Z,
                cosmology: None,
                hsml_kernel_gamma: SWIFT_DEFAULT_KERNEL_GAMMA,
            },
            UnitPreset::Ramses => Self {
                preset,
                length_unit: LengthUnit::CodeUnit,
                mass_unit: MassUnit::CodeUnit,
                velocity_unit: VelocityUnit::CodeUnit,
                density_unit: DensityUnit::CodeUnit,
                thermal_unit: ThermalUnit::Kelvin,
                metallicity_unit: MetallicityUnit::MassFraction,
                bfield_unit: BFieldUnit::Gauss,
                unit_length_cm: 100.0 * KPC_CM,
                unit_mass_g: 1.0e10 * MSUN_G,
                unit_velocity_cms: 1.0e7,
                unit_density_cgs: Some(1.0e-24),
                unit_time_s: Some(100.0 * KPC_CM / 1.0e7),
                scale_factor_a: 1.0,
                hubble_h: 0.6774,
                comoving_a_scaling: false,
                little_h_scaling: false,
                gamma: DEFAULT_GAMMA,
                mu: DEFAULT_MU_IONIZED,
                hydrogen_mass_fraction: DEFAULT_XH,
                solar_metallicity: DEFAULT_SOLAR_Z,
                cosmology: None,
                hsml_kernel_gamma: RAMSES_VOLUME_EQ_DIAMETER_GAMMA,
            },
            UnitPreset::Enzo => Self {
                preset,
                length_unit: LengthUnit::CodeUnit,
                mass_unit: MassUnit::CodeUnit,
                velocity_unit: VelocityUnit::CodeUnit,
                density_unit: DensityUnit::CodeUnit,
                thermal_unit: ThermalUnit::Kelvin,
                metallicity_unit: MetallicityUnit::MassFraction,
                bfield_unit: BFieldUnit::Gauss,
                unit_length_cm: 1.0 * MPC_CM,
                unit_mass_g: 1.0e11 * MSUN_G,
                unit_velocity_cms: 1.0e7,
                unit_density_cgs: Some(1.0e-27),
                unit_time_s: Some(1.0 * MPC_CM / 1.0e7),
                scale_factor_a: 1.0,
                hubble_h: 0.6774,
                comoving_a_scaling: false,
                little_h_scaling: false,
                gamma: DEFAULT_GAMMA,
                mu: DEFAULT_MU_IONIZED,
                hydrogen_mass_fraction: DEFAULT_XH,
                solar_metallicity: DEFAULT_SOLAR_Z,
                cosmology: None,
                hsml_kernel_gamma: (6.0 / std::f64::consts::PI).cbrt(),
            },
            UnitPreset::Tipsy => Self {
                preset,
                length_unit: LengthUnit::Kpc,
                mass_unit: MassUnit::Msun,
                velocity_unit: VelocityUnit::KmPerS,
                density_unit: DensityUnit::GPerCm3,
                thermal_unit: ThermalUnit::Kelvin,
                metallicity_unit: MetallicityUnit::MassFraction,
                bfield_unit: BFieldUnit::CodeUnit,
                unit_length_cm: KPC_CM,
                unit_mass_g: MSUN_G,
                unit_velocity_cms: 1.0e5,
                unit_density_cgs: None,
                unit_time_s: None,
                scale_factor_a: 1.0,
                hubble_h: 0.6774,
                comoving_a_scaling: false,
                little_h_scaling: false,
                gamma: DEFAULT_GAMMA,
                mu: DEFAULT_MU_IONIZED,
                hydrogen_mass_fraction: DEFAULT_XH,
                solar_metallicity: DEFAULT_SOLAR_Z,
                cosmology: None,
                hsml_kernel_gamma: 1.0,
            },
        }
    }

    #[inline]
    fn safe_a(&self) -> f64 {
        if self.scale_factor_a.is_finite() && self.scale_factor_a > 0.0 {
            self.scale_factor_a
        } else {
            1.0
        }
    }

    #[inline]
    fn safe_h(&self) -> f64 {
        if self.hubble_h.is_finite() && self.hubble_h > 0.0 {
            self.hubble_h
        } else {
            0.6774
        }
    }

    #[inline]
    fn safe_unit_length_cm(&self) -> f64 {
        if self.unit_length_cm.is_finite() && self.unit_length_cm > 0.0 {
            self.unit_length_cm
        } else {
            KPC_CM
        }
    }

    #[inline]
    fn safe_unit_mass_g(&self) -> f64 {
        if self.unit_mass_g.is_finite() && self.unit_mass_g > 0.0 {
            self.unit_mass_g
        } else {
            MSUN_G
        }
    }

    #[inline]
    fn effective_unit_velocity_cms(&self) -> f64 {
        if self.unit_velocity_cms.is_finite() && self.unit_velocity_cms > 0.0 {
            self.unit_velocity_cms
        } else if let Some(ut) = self.unit_time_s.filter(|t| t.is_finite() && *t > 0.0) {
            self.safe_unit_length_cm() / ut
        } else {
            1.0e5
        }
    }

    #[inline]
    fn effective_unit_density_cgs(&self) -> f64 {
        if let Some(ud) = self.unit_density_cgs.filter(|d| d.is_finite() && *d > 0.0) {
            ud
        } else {
            let l = self.safe_unit_length_cm();
            let m = self.safe_unit_mass_g();
            m / (l * l * l)
        }
    }

    /// Convert coordinate or length value to physical `kpc`.
    #[inline]
    pub fn length_to_kpc(&self, val: f64) -> f64 {
        let base_kpc = match self.length_unit {
            LengthUnit::Kpc => val,
            LengthUnit::Mpc => val * 1.0e3,
            LengthUnit::Pc => val * 1.0e-3,
            LengthUnit::Cm => val / KPC_CM,
            LengthUnit::CodeUnit => val * (self.safe_unit_length_cm() / KPC_CM),
        };
        let a_fac = if self.comoving_a_scaling {
            self.safe_a()
        } else {
            1.0
        };
        let h_fac = if self.little_h_scaling {
            1.0 / self.safe_h()
        } else {
            1.0
        };
        base_kpc * a_fac * h_fac
    }

    /// Convert velocity value to physical `km/s`.
    #[inline]
    pub fn velocity_to_kms(&self, val: f64) -> f64 {
        let base_kms = match self.velocity_unit {
            VelocityUnit::KmPerS => val,
            VelocityUnit::CmPerS => val * 1.0e-5,
            VelocityUnit::CodeUnit => val * (self.effective_unit_velocity_cms() * 1.0e-5),
        };
        let a_fac = if self.comoving_a_scaling && matches!(self.preset, UnitPreset::Gadget4) {
            self.safe_a().sqrt()
        } else {
            1.0
        };
        base_kms * a_fac
    }

    /// Convert mass value to physical `Msun`.
    #[inline]
    pub fn mass_to_msun(&self, val: f64) -> f64 {
        let base_msun = match self.mass_unit {
            MassUnit::Msun => val,
            MassUnit::Msun1e10 => val * 1.0e10,
            MassUnit::Gram => val / MSUN_G,
            MassUnit::CodeUnit => val * (self.safe_unit_mass_g() / MSUN_G),
        };
        let h_fac = if self.little_h_scaling {
            1.0 / self.safe_h()
        } else {
            1.0
        };
        base_msun * h_fac
    }

    /// Convert density value to physical hydrogen number density `n_H [cm^-3]`.
    #[inline]
    pub fn density_to_nh_cm3(&self, val: f64) -> f64 {
        let xh = if self.hydrogen_mass_fraction.is_finite() && self.hydrogen_mass_fraction > 0.0 {
            self.hydrogen_mass_fraction
        } else {
            DEFAULT_XH
        };
        let mut nh = match self.density_unit {
            DensityUnit::NhCm3 => val,
            DensityUnit::GPerCm3 => rho_cgs_to_nh_cm3(val, xh),
            DensityUnit::MsunPerKpc3 => {
                let rho_cgs = val * (MSUN_G / (KPC_CM * KPC_CM * KPC_CM));
                rho_cgs_to_nh_cm3(rho_cgs, xh)
            }
            DensityUnit::Msun1e10PerKpc3 => {
                let rho_cgs = val * (1.0e10 * MSUN_G / (KPC_CM * KPC_CM * KPC_CM));
                rho_cgs_to_nh_cm3(rho_cgs, xh)
            }
            DensityUnit::CodeUnit => {
                let rho_cgs = val * self.effective_unit_density_cgs();
                rho_cgs_to_nh_cm3(rho_cgs, xh)
            }
        };
        if self.comoving_a_scaling {
            let a = self.safe_a();
            nh /= a * a * a;
        }
        if self.little_h_scaling {
            let h = self.safe_h();
            nh *= h * h;
        }
        nh
    }

    /// Convert thermal value (`T` or specific internal energy `u`) to physical `K`.
    #[inline]
    pub fn thermal_to_temp_k(&self, val: f64) -> f64 {
        self.thermal_to_temp_k_with_mu(val, self.mu)
    }

    /// Mean molecular weight from the cell's electron abundance `x_e = n_e / n_H`
    /// (Springel & Hernquist 2003; AREPO/TNG convention), using this spec's X_H.
    #[inline]
    pub fn mu_from_electron_abundance(&self, x_e: f64) -> f64 {
        let xh = if self.hydrogen_mass_fraction.is_finite() && self.hydrogen_mass_fraction > 0.0 {
            self.hydrogen_mass_fraction
        } else {
            DEFAULT_XH
        };
        4.0 / (1.0 + 3.0 * xh + 4.0 * xh * x_e.max(0.0))
    }

    /// [`Self::thermal_to_temp_k`] with an explicit (e.g. per-cell) mean molecular weight.
    #[inline]
    pub fn thermal_to_temp_k_with_mu(&self, val: f64, mu: f64) -> f64 {
        let gamma = if self.gamma.is_finite() && self.gamma > 1.0 {
            self.gamma
        } else {
            DEFAULT_GAMMA
        };
        let mu = if mu.is_finite() && mu > 0.0 {
            mu
        } else {
            DEFAULT_MU_IONIZED
        };
        match self.thermal_unit {
            ThermalUnit::Kelvin => val,
            ThermalUnit::ElectronVolt => val * KELVIN_PER_EV,
            ThermalUnit::SpecificInternalEnergyKms2 => {
                internal_energy_to_temp_k(val * 1.0e10, gamma, mu)
            }
            ThermalUnit::SpecificInternalEnergyCgs => internal_energy_to_temp_k(val, gamma, mu),
            ThermalUnit::CodeUnit => {
                let uv = self.effective_unit_velocity_cms();
                // SWIFT writes comoving u with a-scale exponent -3(gamma-1) = -2: u_phys = a^-2 u.
                let a_fac = if self.comoving_a_scaling && matches!(self.preset, UnitPreset::Swift) {
                    let a = self.safe_a();
                    1.0 / (a * a)
                } else {
                    1.0
                };
                internal_energy_to_temp_k(val * uv * uv * a_fac, gamma, mu)
            }
        }
    }

    /// Convert metallicity value to solar units `Z / Z_sun`.
    #[inline]
    pub fn metallicity_to_zsun(&self, val: f64) -> f64 {
        let zsun = if self.solar_metallicity.is_finite() && self.solar_metallicity > 0.0 {
            self.solar_metallicity
        } else {
            DEFAULT_SOLAR_Z
        };
        match self.metallicity_unit {
            MetallicityUnit::ZSolar => val,
            MetallicityUnit::MassFraction => val / zsun,
            MetallicityUnit::LogZSolar => (val.clamp(-6.0, 3.0) * std::f64::consts::LN_10).exp(),
        }
    }

    /// Convert magnetic field component to physical `uG`.
    #[inline]
    pub fn bfield_to_ug(&self, val: f64) -> f64 {
        match self.bfield_unit {
            BFieldUnit::MicroGauss => val,
            BFieldUnit::Gauss => val * 1.0e6,
            BFieldUnit::CodeUnit => {
                let rho_cgs = self.effective_unit_density_cgs();
                let v_cms = self.effective_unit_velocity_cms();
                let h_fac = if self.little_h_scaling {
                    self.safe_h()
                } else {
                    1.0
                };
                let a_fac = if self.comoving_a_scaling {
                    let a = self.safe_a();
                    1.0 / (a * a)
                } else {
                    1.0
                };
                val * rho_cgs.sqrt() * v_cms * h_fac * a_fac * 1.0e6
            }
        }
    }
}

/// Convert mass density `rho` [g cm^-3] to hydrogen number density `n_H` [cm^-3].
#[inline]
pub fn rho_cgs_to_nh_cm3(rho_cgs: f64, x_h: f64) -> f64 {
    (rho_cgs * x_h) / M_PROTON_G
}

/// Convert specific internal energy `u` [erg g^-1 = cm^2 s^-2] to ideal-gas temperature `T` [K].
#[inline]
pub fn internal_energy_to_temp_k(u_cgs: f64, gamma: f64, mu: f64) -> f64 {
    (gamma - 1.0) * u_cgs * mu * M_PROTON_G / K_BOLTZMANN_CGS
}

/// Convert ideal-gas temperature `T` [K] back to specific internal energy `u` [erg g^-1].
#[inline]
pub fn temp_k_to_internal_energy_cgs(temp_k: f64, gamma: f64, mu: f64) -> f64 {
    temp_k * K_BOLTZMANN_CGS / ((gamma - 1.0) * mu * M_PROTON_G)
}

/// Discovered column or dataset metadata surfaced to the Live Schema Mapper UI.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DiscoveredColumn {
    pub name: String,
    pub dtype: String,
    pub inferred_unit: Option<String>,
    pub suggested_target: Option<String>,
    pub sample_min: f64,
    pub sample_max: f64,
    pub sample_median: f64,
    pub non_finite_count: usize,
}

/// User-editable column/dataset mapping to canonical HaloSight fields.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SchemaMapping {
    pub x: Option<String>,
    pub y: Option<String>,
    pub z: Option<String>,
    pub vx: Option<String>,
    pub vy: Option<String>,
    pub vz: Option<String>,
    pub density: Option<String>,
    pub temperature: Option<String>,
    pub mass: Option<String>,
    pub metallicity: Option<String>,
    pub hsml: Option<String>,
    pub x_hi: Option<String>,
    pub bx: Option<String>,
    pub by: Option<String>,
    pub bz: Option<String>,
    /// Electron abundance `x_e = n_e / n_H` (AREPO/TNG `ElectronAbundance`); sets a per-cell mu.
    #[serde(default)]
    pub electron_abundance: Option<String>,
    /// Star formation rate (`PartType0/StarFormationRate`, `StarFormationRates`, `SFR`).
    /// Negative SWIFT values encode `-a_last_sf` (last SF scale factor) and map cleanly to `0.0`.
    #[serde(default)]
    pub star_formation_rate: Option<String>,
}

/// 1D log-space histogram used for live pre-load sanity diagnostics.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Histogram1D {
    pub label: String,
    pub unit: String,
    pub min: f64,
    pub max: f64,
    pub edges: Vec<f64>,
    pub counts: Vec<u64>,
    pub p16: f64,
    pub p50: f64,
    pub p84: f64,
}

/// Full pre-load / post-load validation diagnostics for an imported snapshot.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImportDiagnostics {
    pub dataset_name: String,
    pub format_id: String,
    pub format_label: String,
    pub num_gas_cells: usize,
    pub num_dm_particles: usize,
    pub num_star_particles: usize,
    pub redshift: f64,
    pub box_size_kpc: f64,
    pub rvir_kpc: f64,
    pub inferred_scale: String,
    pub bbox_min_kpc: [f64; 3],
    pub bbox_max_kpc: [f64; 3],
    pub total_gas_mass_msun: f64,
    pub has_velocities: bool,
    pub has_metallicity: bool,
    pub has_bfield: bool,
    pub log_nh_hist: Histogram1D,
    pub log_temp_hist: Histogram1D,
    pub log_mass_hist: Histogram1D,
    pub warnings: Vec<String>,
    pub elapsed_ms: f64,
    /// Loader record of a native snapshot read directly (`load_native_snapshot_direct`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub load_stats: Option<crate::io::StreamingLoadStats>,
}

/// Complete parsed raw dataset before user schema/unit conversion is applied.
#[derive(Debug, Clone)]
pub struct ParsedRawDataset {
    pub dataset_name: String,
    pub detection: FormatDetectionResult,
    pub columns: BTreeMap<String, Vec<f64>>,
    pub column_units: BTreeMap<String, String>,
    pub column_dtypes: BTreeMap<String, String>,
    pub redshift: f64,
    pub box_size_kpc_hint: Option<f64>,
    pub rvir_kpc_hint: Option<f64>,
    /// True when the source declares a periodic simulation domain (`BoxSize > 0`).
    pub periodic_hint: bool,
    pub num_dm_particles: usize,
    pub num_star_particles: usize,
    pub stars: Option<StarParticles>,
    /// Preserved native `GasSnapshot` for `.hdf5`/`.h5`/`.athdf`/`.npz`/`.cgs-snap`/`snapdir_*`
    /// loads so optional physics blocks (`element_abundances`, `stars`, `black_holes`, `ne_cm3`,
    /// `sfr_msun_yr`, `dust_msun`), galaxy frame (`xhat/yhat/lhat`), `periodic`, and `cosmology`
    /// survive round-trip conversion without loss.
    pub native_snapshot: Option<GasSnapshot>,
    pub inferred_units: UnitConversionSpec,
    /// Native snapshot readers already return physical units; unit overrides are ignored.
    pub units_locked: bool,
    pub notes: Vec<String>,
}

/// Complete inspection report returned by `/api/import/inspect`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportInspectionReport {
    pub detection: FormatDetectionResult,
    pub dataset_name: String,
    pub row_count: usize,
    pub discovered_columns: Vec<DiscoveredColumn>,
    pub suggested_mapping: SchemaMapping,
    pub suggested_units: UnitConversionSpec,
    /// True for native snapshots (`.hdf5`, `.h5`, `.npz`, `.cgs-snap`): units are fixed to identity.
    #[serde(default)]
    pub units_locked: bool,
    pub diagnostics: ImportDiagnostics,
    pub preview_rows: Vec<BTreeMap<String, f64>>,
    pub notes: Vec<String>,
}

/// Metadata for each 1-click built-in multi-code demo fixture.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DemoFixtureInfo {
    pub id: String,
    pub title: String,
    pub code: String,
    pub format_id: String,
    pub subtitle: String,
    pub filename: String,
    pub scale: String,
    pub redshift: f64,
    pub gas_cells: usize,
    pub unit_preset: UnitPreset,
}

/// Metadata for each supported format returned by `/api/import/formats`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SupportedFormatInfo {
    pub id: String,
    pub display_name: String,
    pub extensions: Vec<String>,
    pub default_unit_preset: UnitPreset,
    pub description: String,
}

/// Metadata for each unit preset returned by `/api/import/formats`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UnitPresetInfo {
    pub id: String,
    pub preset: UnitPreset,
    pub label: String,
    pub spec: UnitConversionSpec,
}

/// Full metadata catalog returned by `GET /api/import/formats`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportFormatsCatalog {
    pub supported_formats: Vec<SupportedFormatInfo>,
    pub unit_presets: Vec<UnitPresetInfo>,
    pub demo_fixtures: Vec<DemoFixtureInfo>,
    pub canonical_targets: Vec<String>,
}

/// Return the full catalog of supported simulation formats, unit presets, and demo fixtures.
pub fn import_formats_catalog() -> ImportFormatsCatalog {
    let supported_formats = vec![
        SupportedFormatInfo {
            id: DatasetFormat::SwiftHdf5.id().to_string(),
            display_name: DatasetFormat::SwiftHdf5.display_name().to_string(),
            extensions: vec![".hdf5".into(), ".h5".into(), ".swift.json".into()],
            default_unit_preset: UnitPreset::Swift,
            description: "SWIFT cosmological HDF5 (Units, Cosmology, PartType0/Densities, InternalEnergies, SmoothedMetalMassFractions).".into(),
        },
        SupportedFormatInfo {
            id: DatasetFormat::Gadget4Arepo.id().to_string(),
            display_name: DatasetFormat::Gadget4Arepo.display_name().to_string(),
            extensions: vec![".hdf5".into(), ".h5".into(), ".snap".into(), ".gadget.json".into()],
            default_unit_preset: UnitPreset::Gadget4,
            description: "Gadget-2/4, AREPO & GIZMO snapshots with UnitLength_in_cm, comoving (a, h) scaling & u -> T conversion.".into(),
        },
        SupportedFormatInfo {
            id: DatasetFormat::RamsesAmr.id().to_string(),
            display_name: DatasetFormat::RamsesAmr.display_name().to_string(),
            extensions: vec!["info_XXXXX.txt".into(), ".ramses".into(), ".hydro".into()],
            default_unit_preset: UnitPreset::Ramses,
            description: "Native RAMSES output_XXXXX/ directories open as simulations through yt (pip install yt); this importer reads info_XXXXX.txt with an inline # HYDRO_TABLE or a sibling hydro cell CSV.".into(),
        },
        SupportedFormatInfo {
            id: DatasetFormat::EnzoAmr.id().to_string(),
            display_name: DatasetFormat::EnzoAmr.display_name().to_string(),
            extensions: vec![".enzo".into(), "RD00XX".into(), "DD00XX".into(), ".hierarchy".into()],
            default_unit_preset: UnitPreset::Enzo,
            description: "Native Enzo DDxxxx/RDxxxx outputs (parameter file + .hierarchy) open as simulations through yt (pip install yt); this importer reads parameter files with an inline # ENZO_GRIDS cell table.".into(),
        },
        SupportedFormatInfo {
            id: DatasetFormat::TipsyBinary.id().to_string(),
            display_name: DatasetFormat::TipsyBinary.display_name().to_string(),
            extensions: vec![".tipsy".into(), ".std".into(), ".bin".into()],
            default_unit_preset: UnitPreset::Tipsy,
            description: "ChaNGa / Gasoline / Tipsy 32-byte binary snapshots (big-endian & little-endian auto-detected) with gas, DM & stars.".into(),
        },
        SupportedFormatInfo {
            id: DatasetFormat::ArrowColumnar.id().to_string(),
            display_name: DatasetFormat::ArrowColumnar.display_name().to_string(),
            extensions: vec![".arrow".into(), ".ipc".into(), ".cgsarrow".into()],
            default_unit_preset: UnitPreset::AstroKpcMsunKms,
            description: "Zero-dependency pure-Rust CGSARROW columnar binary / Arrow IPC framed streams (Float64, Float32, Int64, Utf8).".into(),
        },
        SupportedFormatInfo {
            id: DatasetFormat::AstropyEcsv.id().to_string(),
            display_name: DatasetFormat::AstropyEcsv.display_name().to_string(),
            extensions: vec![".ecsv".into()],
            default_unit_preset: UnitPreset::AstroKpcMsunKms,
            description: "Astropy Enhanced CSV (# %ECSV) with automatic YAML column & physical unit parsing (kpc, Mpc, Msun, km/s, K, cm^-3).".into(),
        },
        SupportedFormatInfo {
            id: DatasetFormat::TabularCsvTsv.id().to_string(),
            display_name: DatasetFormat::TabularCsvTsv.display_name().to_string(),
            extensions: vec![".csv".into(), ".tsv".into(), ".ipac".into(), ".tbl".into(), ".dat".into()],
            default_unit_preset: UnitPreset::AstroKpcMsunKms,
            description: "Generic CSV, TSV, whitespace, and IPAC tables with auto-delimiter and astrophysical column alias resolution.".into(),
        },
    ];

    let presets = [
        UnitPreset::AstroKpcMsunKms,
        UnitPreset::Cgs,
        UnitPreset::Gadget4,
        UnitPreset::Swift,
        UnitPreset::Ramses,
        UnitPreset::Enzo,
        UnitPreset::Tipsy,
    ];
    let unit_presets = presets
        .into_iter()
        .map(|p| UnitPresetInfo {
            id: p.id().to_string(),
            preset: p,
            label: p.label().to_string(),
            spec: UnitConversionSpec::from_preset(p),
        })
        .collect();

    let demo_fixtures = vec![
        DemoFixtureInfo {
            id: "swift_eagle".into(),
            title: "SWIFT EAGLE Halo".into(),
            code: "SWIFT".into(),
            format_id: DatasetFormat::SwiftHdf5.id().into(),
            subtitle: "Mpc / 1e10 Msun / InternalEnergies (z = 0.25)".into(),
            filename: "eagle_L0025N0376_snap_0028.swift.json".into(),
            scale: "CGM".into(),
            redshift: 0.25,
            gas_cells: 2_400,
            unit_preset: UnitPreset::Swift,
        },
        DemoFixtureInfo {
            id: "gadget4_arepo".into(),
            title: "Gadget-4 / AREPO Galaxy".into(),
            code: "Gadget-4".into(),
            format_id: DatasetFormat::Gadget4Arepo.id().into(),
            subtitle: "Comoving ckpc/h, a = 0.5, B-field MHD (z = 1.0)".into(),
            filename: "snapshot_050_arepo_mhd.gadget.json".into(),
            scale: "CGM".into(),
            redshift: 1.0,
            gas_cells: 2_400,
            unit_preset: UnitPreset::Gadget4,
        },
        DemoFixtureInfo {
            id: "ramses_disk".into(),
            title: "RAMSES AMR Disk".into(),
            code: "RAMSES".into(),
            format_id: DatasetFormat::RamsesAmr.id().into(),
            subtitle: "info_00042.txt + multi-level hydro cells (z = 0.05)".into(),
            filename: "info_00042.txt".into(),
            scale: "ISM".into(),
            redshift: 0.05,
            gas_cells: 2_200,
            unit_preset: UnitPreset::Ramses,
        },
        DemoFixtureInfo {
            id: "enzo_filament".into(),
            title: "Enzo Cosmic Filament".into(),
            code: "Enzo".into(),
            format_id: DatasetFormat::EnzoAmr.id().into(),
            subtitle: "AMR 3-level hierarchy, LengthUnits/DensityUnits (z = 2.0)".into(),
            filename: "RD0036_filament.enzo".into(),
            scale: "IGM".into(),
            redshift: 2.0,
            gas_cells: 2_000,
            unit_preset: UnitPreset::Enzo,
        },
        DemoFixtureInfo {
            id: "tipsy_changa".into(),
            title: "ChaNGa / Tipsy Dwarf".into(),
            code: "Tipsy".into(),
            format_id: DatasetFormat::TipsyBinary.id().into(),
            subtitle: "32-byte BE binary: gas + DM + stars (z = 0.0)".into(),
            filename: "h258_changa.001024.tipsy".into(),
            scale: "CGM".into(),
            redshift: 0.0,
            gas_cells: 1_800,
            unit_preset: UnitPreset::Tipsy,
        },
        DemoFixtureInfo {
            id: "astropy_ecsv".into(),
            title: "Astropy ECSV Catalog".into(),
            code: "ECSV".into(),
            format_id: DatasetFormat::AstropyEcsv.id().into(),
            subtitle: "# %ECSV 1.0 YAML units (kpc, cm^-3, K, uG)".into(),
            filename: "cgm_multiphase_clouds.ecsv".into(),
            scale: "CGM".into(),
            redshift: 0.15,
            gas_cells: 1_500,
            unit_preset: UnitPreset::AstroKpcMsunKms,
        },
    ];

    let canonical_targets = vec![
        "x",
        "y",
        "z",
        "vx",
        "vy",
        "vz",
        "density",
        "temperature",
        "mass",
        "metallicity",
        "hsml",
        "x_hi",
        "bx",
        "by",
        "bz",
    ]
    .into_iter()
    .map(String::from)
    .collect();

    ImportFormatsCatalog {
        supported_formats,
        unit_presets,
        demo_fixtures,
        canonical_targets,
    }
}

use crate::math_util::SplitMix64;

/// Returns `true` if `text` contains a standalone `Grid<digits>` token (e.g. `Grid00000001`,
/// `Grid00010000`), bounded on both sides by non-alphanumeric / non-underscore characters.
fn contains_enzo_grid_token(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut offset = 0usize;
    while let Some(rel) = text[offset..].find("Grid") {
        let start = offset + rel;
        let prev_ok = start == 0 || {
            let b = bytes[start - 1];
            !(b.is_ascii_alphanumeric() || b == b'_')
        };
        let mut idx = start + 4;
        while idx < bytes.len() && bytes[idx].is_ascii_digit() {
            idx += 1;
        }
        let has_digits = idx > start + 4;
        let next_ok = idx == bytes.len() || {
            let b = bytes[idx];
            !(b.is_ascii_alphanumeric() || b == b'_')
        };
        if prev_ok && has_digits && next_ok {
            return true;
        }
        offset = start + 4;
    }
    false
}

/// Detect the simulation or catalog format by inspecting filename, magic bytes,
/// binary headers (HDF5, Tipsy BE/LE, Gadget Fortran blocks), and text headers
/// (Astropy ECSV, RAMSES `info_*.txt`, Enzo parameter files, IPAC/CSV/TSV).
pub fn detect_dataset_format(filename: Option<&str>, head_bytes: &[u8]) -> FormatDetectionResult {
    let fname_lower = filename.unwrap_or("").to_ascii_lowercase();
    let mut evidence = Vec::new();

    // 1. HDF5 superblock magic signature
    if head_bytes.len() >= 8 && &head_bytes[..8] == HDF5_MAGIC {
        evidence.push("HDF5 8-byte superblock magic detected".into());
        let ascii = String::from_utf8_lossy(head_bytes);
        let has_eagle_only_tokens = ascii.contains("SmoothedElementAbundance")
            || ascii.contains("ElementAbundance")
            || ascii.contains("SmoothedMetallicity");
        if ascii.contains("InternalEnergies")
            || ascii.contains("MetalMassFractions")
            || ascii.contains("SmoothedMetalMassFractions")
            || ascii.contains("SmoothingLengths")
            || (ascii.contains("Units")
                && ascii.contains("Cosmology")
                && !has_eagle_only_tokens
                && (ascii.contains("HydroScheme") || ascii.contains("SWIFT")))
            || fname_lower.contains("swift")
        {
            evidence.push("SWIFT schema tokens or filename match".into());
            return FormatDetectionResult {
                format: DatasetFormat::SwiftHdf5,
                format_id: DatasetFormat::SwiftHdf5.id().into(),
                display_name: DatasetFormat::SwiftHdf5.display_name().into(),
                confidence: 0.97,
                evidence,
                byte_order: None,
                delimiter: None,
            };
        }
        if contains_enzo_grid_token(&ascii) {
            evidence.push("Enzo AMR Grid<N> group match".into());
            return FormatDetectionResult {
                format: DatasetFormat::EnzoAmr,
                format_id: DatasetFormat::EnzoAmr.id().into(),
                display_name: DatasetFormat::EnzoAmr.display_name().into(),
                confidence: 0.94,
                evidence,
                byte_order: None,
                delimiter: None,
            };
        }
        evidence.push("Defaulting HDF5 particle container to Gadget-4 / AREPO / GIZMO".into());
        return FormatDetectionResult {
            format: DatasetFormat::Gadget4Arepo,
            format_id: DatasetFormat::Gadget4Arepo.id().into(),
            display_name: DatasetFormat::Gadget4Arepo.display_name().into(),
            confidence: 0.92,
            evidence,
            byte_order: None,
            delimiter: None,
        };
    }

    // 2. RAMSES custom binary hydro header (unsupported legacy magic; reject explicitly instead of failing UTF-8)
    if head_bytes.len() >= 8 && &head_bytes[..8] == RAMSES_BIN_MAGIC {
        evidence.push(
            "CGSRAM01 binary RAMSES container signature detected, but binary CGSRAM01 decoding is not supported; use native RAMSES output_XXXXX/ directories or text info_XXXXX.txt + # HYDRO_TABLE".into(),
        );
        return FormatDetectionResult {
            format: DatasetFormat::Unknown,
            format_id: DatasetFormat::Unknown.id().into(),
            display_name: DatasetFormat::Unknown.display_name().into(),
            confidence: 0.0,
            evidence,
            byte_order: Some("little_endian".into()),
            delimiter: None,
        };
    }

    // 2b. CGS Arrow Columnar IPC binary stream (`CGSARROW`)
    if crate::columnar_ipc::is_columnar_ipc_bytes(head_bytes) {
        evidence.push("CGSARROW Arrow IPC columnar stream magic detected".into());
        return FormatDetectionResult {
            format: DatasetFormat::ArrowColumnar,
            format_id: DatasetFormat::ArrowColumnar.id().into(),
            display_name: DatasetFormat::ArrowColumnar.display_name().into(),
            confidence: 0.99,
            evidence,
            byte_order: Some("little_endian".into()),
            delimiter: None,
        };
    }

    // 3. Check if payload is UTF-8 text (ECSV, JSON schema payload, RAMSES info, Enzo, CSV/TSV/IPAC)
    if let Ok(text) = std::str::from_utf8(head_bytes) {
        let trimmed = text.trim_start_matches('\u{feff}').trim_start();

        // 3a. Structured JSON payload for SWIFT or Gadget-4 / AREPO schema ingestion
        if trimmed.starts_with('{') {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
                if is_swift_json_payload(&val, &fname_lower) {
                    evidence.push("SWIFT Units/Cosmology JSON schema header detected".into());
                    return FormatDetectionResult {
                        format: DatasetFormat::SwiftHdf5,
                        format_id: DatasetFormat::SwiftHdf5.id().into(),
                        display_name: DatasetFormat::SwiftHdf5.display_name().into(),
                        confidence: 0.99,
                        evidence,
                        byte_order: None,
                        delimiter: None,
                    };
                }
                let code_hint = val
                    .get("sim_code")
                    .or_else(|| val.get("code"))
                    .or_else(|| val.get("format"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if code_hint.contains("gadget")
                    || code_hint.contains("arepo")
                    || code_hint.contains("gizmo")
                    || code_hint.contains("eagle")
                    || val.get("Header").is_some()
                    || val.get("PartType0").is_some()
                    || fname_lower.contains("gadget")
                    || fname_lower.contains("arepo")
                    || fname_lower.contains("eagle")
                {
                    evidence.push("Gadget-4 / AREPO PartType0 JSON schema detected".into());
                    return FormatDetectionResult {
                        format: DatasetFormat::Gadget4Arepo,
                        format_id: DatasetFormat::Gadget4Arepo.id().into(),
                        display_name: DatasetFormat::Gadget4Arepo.display_name().into(),
                        confidence: 0.99,
                        evidence,
                        byte_order: None,
                        delimiter: None,
                    };
                }
            }
        }

        // 3b. Astropy ECSV (# %ECSV)
        if trimmed
            .lines()
            .take(5)
            .any(|l| l.trim_start().starts_with("# %ECSV"))
        {
            evidence.push("Astropy # %ECSV YAML header signature found".into());
            return FormatDetectionResult {
                format: DatasetFormat::AstropyEcsv,
                format_id: DatasetFormat::AstropyEcsv.id().into(),
                display_name: DatasetFormat::AstropyEcsv.display_name().into(),
                confidence: 0.99,
                evidence,
                byte_order: None,
                delimiter: Some(detect_ecsv_delimiter(trimmed).to_string()),
            };
        }

        // 3c. RAMSES info_XXXXX.txt / .ramses / .hydro
        let has_ramses_units =
            trimmed.contains("unit_l") && trimmed.contains("unit_d") && trimmed.contains("unit_t");
        let has_ramses_grid = trimmed.contains("levelmin") && trimmed.contains("boxlen");
        let has_hydro_table = trimmed.contains("# HYDRO_TABLE");
        let is_ramses_ext = fname_lower.ends_with(".ramses") || fname_lower.ends_with(".hydro");
        let is_ramses_info_name = fname_lower
            .strip_prefix("info_")
            .and_then(|r| r.strip_suffix(".txt"))
            .is_some_and(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit()))
            && !matches!(detect_text_delimiter(trimmed), Some(',' | '\t' | ';' | '|'));
        if has_ramses_units || has_ramses_grid || has_hydro_table || is_ramses_ext || is_ramses_info_name {
            if has_ramses_units {
                evidence.push("RAMSES unit_l / unit_d / unit_t header keys found".into());
            }
            if has_ramses_grid {
                evidence.push("RAMSES boxlen / levelmin AMR metadata found".into());
            }
            if is_ramses_ext {
                evidence.push("Filename extension matches RAMSES hydro dataset".into());
            }
            return FormatDetectionResult {
                format: DatasetFormat::RamsesAmr,
                format_id: DatasetFormat::RamsesAmr.id().into(),
                display_name: DatasetFormat::RamsesAmr.display_name().into(),
                confidence: if has_ramses_units || has_ramses_grid || has_hydro_table { 0.98 } else { 0.85 },
                evidence,
                byte_order: None,
                delimiter: None,
            };
        }

        // 3d. Enzo parameter + AMR grid file
        let has_enzo_keys = trimmed.contains("CosmologyCurrentRedshift")
            || trimmed.contains("ComovingCoordinates")
            || (trimmed.contains("LengthUnits") && trimmed.contains("DensityUnits"))
            || (trimmed.contains("LengthUnit") && trimmed.contains("DensityUnit"))
            || trimmed.contains("TopGridDimensions")
            || trimmed.contains("# ENZO_GRIDS");
        if has_enzo_keys || fname_lower.ends_with(".enzo") {
            evidence.push("Enzo AMR parameter keys (CosmologyCurrentRedshift / LengthUnits / DensityUnits) found".into());
            return FormatDetectionResult {
                format: DatasetFormat::EnzoAmr,
                format_id: DatasetFormat::EnzoAmr.id().into(),
                display_name: DatasetFormat::EnzoAmr.display_name().into(),
                confidence: 0.98,
                evidence,
                byte_order: None,
                delimiter: None,
            };
        }

        // 3e. IPAC / CSV / TSV / whitespace tabular text
        let delim = detect_text_delimiter(trimmed);
        if delim.is_some()
            || fname_lower.ends_with(".csv")
            || fname_lower.ends_with(".tsv")
            || fname_lower.ends_with(".ipac")
            || fname_lower.ends_with(".tbl")
        {
            let d = delim.unwrap_or(',');
            evidence.push(format!("Tabular text detected (delimiter {:?})", d));
            return FormatDetectionResult {
                format: DatasetFormat::TabularCsvTsv,
                format_id: DatasetFormat::TabularCsvTsv.id().into(),
                display_name: DatasetFormat::TabularCsvTsv.display_name().into(),
                confidence: 0.90,
                evidence,
                byte_order: None,
                delimiter: Some(d.to_string()),
            };
        }
    }

    // 4. Tipsy 32-byte standard binary header (big-endian or little-endian)
    if let Some((is_be, hdr)) = sniff_tipsy_header(head_bytes) {
        let bo = if is_be { "big_endian" } else { "little_endian" };
        evidence.push(format!(
            "Tipsy 32-byte {bo} header: ndim={}, nbodies={} (nsph={}, ndark={}, nstar={})",
            hdr.ndim, hdr.nbodies, hdr.nsph, hdr.ndark, hdr.nstar
        ));
        return FormatDetectionResult {
            format: DatasetFormat::TipsyBinary,
            format_id: DatasetFormat::TipsyBinary.id().into(),
            display_name: DatasetFormat::TipsyBinary.display_name().into(),
            confidence: 0.98,
            evidence,
            byte_order: Some(bo.into()),
            delimiter: None,
        };
    }

    // 5. Legacy Gadget-2 Fortran binary (256-byte header block with matching leading & trailing markers)
    if let Some(is_be) = is_gadget2_fortran_binary(head_bytes) {
        let bo = if is_be { "big_endian" } else { "little_endian" };
        evidence.push(format!("Gadget-2 256-byte Fortran header block ({bo})"));
        return FormatDetectionResult {
            format: DatasetFormat::Gadget4Arepo,
            format_id: DatasetFormat::Gadget4Arepo.id().into(),
            display_name: DatasetFormat::Gadget4Arepo.display_name().into(),
            confidence: 0.91,
            evidence,
            byte_order: Some(bo.into()),
            delimiter: None,
        };
    }

    // 6. Fallback to filename extension hints
    if fname_lower.ends_with(".tipsy") || fname_lower.ends_with(".std") {
        evidence.push("Filename extension matches Tipsy binary".into());
        return FormatDetectionResult {
            format: DatasetFormat::TipsyBinary,
            format_id: DatasetFormat::TipsyBinary.id().into(),
            display_name: DatasetFormat::TipsyBinary.display_name().into(),
            confidence: 0.70,
            evidence,
            byte_order: None,
            delimiter: None,
        };
    }
    if fname_lower.ends_with(".ecsv") {
        evidence.push("Filename extension matches Astropy ECSV".into());
        return FormatDetectionResult {
            format: DatasetFormat::AstropyEcsv,
            format_id: DatasetFormat::AstropyEcsv.id().into(),
            display_name: DatasetFormat::AstropyEcsv.display_name().into(),
            confidence: 0.75,
            evidence,
            byte_order: None,
            delimiter: Some(",".into()),
        };
    }
    if fname_lower.ends_with(".ramses") || fname_lower.ends_with(".hydro") {
        evidence.push("Filename extension matches RAMSES hydro dataset".into());
        return FormatDetectionResult {
            format: DatasetFormat::RamsesAmr,
            format_id: DatasetFormat::RamsesAmr.id().into(),
            display_name: DatasetFormat::RamsesAmr.display_name().into(),
            confidence: 0.70,
            evidence,
            byte_order: None,
            delimiter: None,
        };
    }

    evidence.push("Could not match known magic bytes or simulation headers".into());
    FormatDetectionResult {
        format: DatasetFormat::Unknown,
        format_id: DatasetFormat::Unknown.id().into(),
        display_name: DatasetFormat::Unknown.display_name().into(),
        confidence: 0.0,
        evidence,
        byte_order: None,
        delimiter: None,
    }
}

/// Standard 32-byte Tipsy binary header (ChaNGa / Gasoline / PKDGRAV).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TipsyHeader {
    pub time: f64,
    pub nbodies: i32,
    pub ndim: i32,
    pub nsph: i32,
    pub ndark: i32,
    pub nstar: i32,
    pub pad: i32,
}

/// Tipsy gas particle (48 bytes = 12 x f32).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TipsyGasParticle {
    pub mass: f32,
    pub pos: [f32; 3],
    pub vel: [f32; 3],
    pub rho: f32,
    pub temp: f32,
    pub hsmooth: f32,
    pub metals: f32,
    pub phi: f32,
}

/// Tipsy dark matter particle (36 bytes = 9 x f32).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TipsyDarkParticle {
    pub mass: f32,
    pub pos: [f32; 3],
    pub vel: [f32; 3],
    pub eps: f32,
    pub phi: f32,
}

/// Tipsy star particle (44 bytes = 11 x f32).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TipsyStarParticle {
    pub mass: f32,
    pub pos: [f32; 3],
    pub vel: [f32; 3],
    pub metals: f32,
    pub tform: f32,
    pub eps: f32,
    pub phi: f32,
}

fn read_tipsy_header_be(bytes: &[u8]) -> Option<TipsyHeader> {
    if bytes.len() < 32 {
        return None;
    }
    let mut cur = Cursor::new(bytes);
    Some(TipsyHeader {
        time: cur.read_f64::<BigEndian>().ok()?,
        nbodies: cur.read_i32::<BigEndian>().ok()?,
        ndim: cur.read_i32::<BigEndian>().ok()?,
        nsph: cur.read_i32::<BigEndian>().ok()?,
        ndark: cur.read_i32::<BigEndian>().ok()?,
        nstar: cur.read_i32::<BigEndian>().ok()?,
        pad: cur.read_i32::<BigEndian>().ok()?,
    })
}

fn read_tipsy_header_le(bytes: &[u8]) -> Option<TipsyHeader> {
    if bytes.len() < 32 {
        return None;
    }
    let mut cur = Cursor::new(bytes);
    Some(TipsyHeader {
        time: cur.read_f64::<LittleEndian>().ok()?,
        nbodies: cur.read_i32::<LittleEndian>().ok()?,
        ndim: cur.read_i32::<LittleEndian>().ok()?,
        nsph: cur.read_i32::<LittleEndian>().ok()?,
        ndark: cur.read_i32::<LittleEndian>().ok()?,
        nstar: cur.read_i32::<LittleEndian>().ok()?,
        pad: cur.read_i32::<LittleEndian>().ok()?,
    })
}

/// Upper bound on particle count per species in an in-memory Tipsy binary buffer.
/// Maximum column count accepted by ECSV and delimited text table parsers.
const MAX_TEXT_TABLE_COLUMNS: usize = 4_096;
/// Maximum total parsed cell count (`rows * cols`) accepted by ECSV, JSON, and delimited text parsers.
const MAX_TEXT_TABLE_CELLS: usize = 50_000_000;
/// Cap on initial column-vector preallocation cells so truncated-row inputs cannot OOM upfront.
const MAX_INITIAL_TABLE_PREALLOC_CELLS: usize = 1_048_576;

#[inline]
fn finite_f32_or(v: f64, fallback: f32) -> f32 {
    let f = v as f32;
    if f.is_finite() {
        f
    } else {
        fallback
    }
}

#[inline]
fn positive_finite_f32(v: f64) -> Option<f32> {
    let f = v as f32;
    (f.is_finite() && f > 0.0).then_some(f)
}

const MAX_TIPSY_PARTICLES: usize = 20_000_000;

fn tipsy_header_plausible(h: &TipsyHeader, total_len: usize) -> bool {
    if !h.time.is_finite() || h.time < -1e6 || h.time > 1e12 {
        return false;
    }
    if h.ndim != 3 {
        return false;
    }
    if h.nbodies <= 0 || h.nsph < 0 || h.ndark < 0 || h.nstar < 0 {
        return false;
    }
    let sum = (h.nsph as i64) + (h.ndark as i64) + (h.nstar as i64);
    if sum != h.nbodies as i64 {
        return false;
    }
    // Check expected byte length if full buffer is present (32-byte header or 28-byte unpadded header)
    let Some(expected_body) = (h.nsph as u64)
        .checked_mul(48)
        .and_then(|v| (h.ndark as u64).checked_mul(36).and_then(|d| v.checked_add(d)))
        .and_then(|v| (h.nstar as u64).checked_mul(44).and_then(|s| v.checked_add(s)))
    else {
        return false;
    };
    if expected_body.checked_add(32) == Some(total_len as u64)
        || expected_body.checked_add(28) == Some(total_len as u64)
    {
        return true;
    }
    // If only a header snippet was passed, accept reasonable particle counts (< 2e9)
    if total_len <= 1024 && h.nbodies <= 500_000_000 {
        return true;
    }
    // Truncated Tipsy binary (> 1024 bytes, fewer bytes than expected_body + 32):
    // accept plausible headers so parse_tipsy_binary can report truncation cleanly.
    h.nbodies <= MAX_TIPSY_PARTICLES as i32
        && h.time >= 0.0
        && expected_body
            .checked_add(32)
            .is_some_and(|exp| (total_len as u64) < exp)
}

fn tipsy_exact_length_match(h: &TipsyHeader, total_len: usize) -> bool {
    let Some(expected_body) = (h.nsph as u64)
        .checked_mul(48)
        .and_then(|v| (h.ndark as u64).checked_mul(36).and_then(|d| v.checked_add(d)))
        .and_then(|v| (h.nstar as u64).checked_mul(44).and_then(|s| v.checked_add(s)))
    else {
        return false;
    };
    expected_body.checked_add(32) == Some(total_len as u64)
        || expected_body.checked_add(28) == Some(total_len as u64)
}

/// Sniff Tipsy 32-byte header, returning `(is_big_endian, TipsyHeader)` if valid.
pub fn sniff_tipsy_header(bytes: &[u8]) -> Option<(bool, TipsyHeader)> {
    if bytes.len() < 32 {
        return None;
    }
    let gadget2 = is_gadget2_fortran_binary(bytes).is_some();
    if let Some(h) = read_tipsy_header_be(bytes) {
        if tipsy_header_plausible(&h, bytes.len())
            && (!gadget2 || tipsy_exact_length_match(&h, bytes.len()))
        {
            return Some((true, h));
        }
    }
    if let Some(h) = read_tipsy_header_le(bytes) {
        if tipsy_header_plausible(&h, bytes.len())
            && (!gadget2 || tipsy_exact_length_match(&h, bytes.len()))
        {
            return Some((false, h));
        }
    }
    None
}

/// Serialize Tipsy standard binary snapshot (32-byte header + gas + dark + star particles).
pub fn write_tipsy_binary(
    header: &TipsyHeader,
    gas: &[TipsyGasParticle],
    dark: &[TipsyDarkParticle],
    stars: &[TipsyStarParticle],
    big_endian: bool,
) -> Result<Vec<u8>, UniversalImportError> {
    let cap = gas
        .len()
        .checked_mul(48)
        .and_then(|v| dark.len().checked_mul(36).and_then(|d| v.checked_add(d)))
        .and_then(|v| stars.len().checked_mul(44).and_then(|s| v.checked_add(s)))
        .and_then(|v| v.checked_add(32))
        .ok_or_else(|| UniversalImportError::InvalidFormat("Tipsy output buffer size overflow".into()))?;
    let mut buf = Vec::with_capacity(cap);
    if big_endian {
        buf.write_f64::<BigEndian>(header.time)?;
        buf.write_i32::<BigEndian>(header.nbodies)?;
        buf.write_i32::<BigEndian>(header.ndim)?;
        buf.write_i32::<BigEndian>(header.nsph)?;
        buf.write_i32::<BigEndian>(header.ndark)?;
        buf.write_i32::<BigEndian>(header.nstar)?;
        buf.write_i32::<BigEndian>(header.pad)?;
        for g in gas {
            buf.write_f32::<BigEndian>(g.mass)?;
            for v in g.pos {
                buf.write_f32::<BigEndian>(v)?;
            }
            for v in g.vel {
                buf.write_f32::<BigEndian>(v)?;
            }
            buf.write_f32::<BigEndian>(g.rho)?;
            buf.write_f32::<BigEndian>(g.temp)?;
            buf.write_f32::<BigEndian>(g.hsmooth)?;
            buf.write_f32::<BigEndian>(g.metals)?;
            buf.write_f32::<BigEndian>(g.phi)?;
        }
        for d in dark {
            buf.write_f32::<BigEndian>(d.mass)?;
            for v in d.pos {
                buf.write_f32::<BigEndian>(v)?;
            }
            for v in d.vel {
                buf.write_f32::<BigEndian>(v)?;
            }
            buf.write_f32::<BigEndian>(d.eps)?;
            buf.write_f32::<BigEndian>(d.phi)?;
        }
        for s in stars {
            buf.write_f32::<BigEndian>(s.mass)?;
            for v in s.pos {
                buf.write_f32::<BigEndian>(v)?;
            }
            for v in s.vel {
                buf.write_f32::<BigEndian>(v)?;
            }
            buf.write_f32::<BigEndian>(s.metals)?;
            buf.write_f32::<BigEndian>(s.tform)?;
            buf.write_f32::<BigEndian>(s.eps)?;
            buf.write_f32::<BigEndian>(s.phi)?;
        }
    } else {
        buf.write_f64::<LittleEndian>(header.time)?;
        buf.write_i32::<LittleEndian>(header.nbodies)?;
        buf.write_i32::<LittleEndian>(header.ndim)?;
        buf.write_i32::<LittleEndian>(header.nsph)?;
        buf.write_i32::<LittleEndian>(header.ndark)?;
        buf.write_i32::<LittleEndian>(header.nstar)?;
        buf.write_i32::<LittleEndian>(header.pad)?;
        for g in gas {
            buf.write_f32::<LittleEndian>(g.mass)?;
            for v in g.pos {
                buf.write_f32::<LittleEndian>(v)?;
            }
            for v in g.vel {
                buf.write_f32::<LittleEndian>(v)?;
            }
            buf.write_f32::<LittleEndian>(g.rho)?;
            buf.write_f32::<LittleEndian>(g.temp)?;
            buf.write_f32::<LittleEndian>(g.hsmooth)?;
            buf.write_f32::<LittleEndian>(g.metals)?;
            buf.write_f32::<LittleEndian>(g.phi)?;
        }
        for d in dark {
            buf.write_f32::<LittleEndian>(d.mass)?;
            for v in d.pos {
                buf.write_f32::<LittleEndian>(v)?;
            }
            for v in d.vel {
                buf.write_f32::<LittleEndian>(v)?;
            }
            buf.write_f32::<LittleEndian>(d.eps)?;
            buf.write_f32::<LittleEndian>(d.phi)?;
        }
        for s in stars {
            buf.write_f32::<LittleEndian>(s.mass)?;
            for v in s.pos {
                buf.write_f32::<LittleEndian>(v)?;
            }
            for v in s.vel {
                buf.write_f32::<LittleEndian>(v)?;
            }
            buf.write_f32::<LittleEndian>(s.metals)?;
            buf.write_f32::<LittleEndian>(s.tform)?;
            buf.write_f32::<LittleEndian>(s.eps)?;
            buf.write_f32::<LittleEndian>(s.phi)?;
        }
    }
    Ok(buf)
}

/// Parse a Tipsy standard binary buffer (auto-detecting big-endian vs little-endian).
pub fn parse_tipsy_binary(
    bytes: &[u8],
    name: &str,
) -> Result<ParsedRawDataset, UniversalImportError> {
    let (is_be, hdr) = sniff_tipsy_header(bytes).ok_or_else(|| {
        UniversalImportError::InvalidFormat(
            "Invalid Tipsy 32-byte header (neither big-endian nor little-endian matched)".into(),
        )
    })?;
    let nsph = hdr.nsph as usize;
    let ndark = hdr.ndark as usize;
    let nstar = hdr.nstar as usize;
    if nsph > MAX_TIPSY_PARTICLES || ndark > MAX_TIPSY_PARTICLES || nstar > MAX_TIPSY_PARTICLES {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Tipsy particle count exceeds maximum allowed ({MAX_TIPSY_PARTICLES}): nsph={nsph}, ndark={ndark}, nstar={nstar}"
        )));
    }
    let expected_body = nsph
        .checked_mul(48)
        .and_then(|v| ndark.checked_mul(36).and_then(|d| v.checked_add(d)))
        .and_then(|v| nstar.checked_mul(44).and_then(|s| v.checked_add(s)))
        .ok_or_else(|| UniversalImportError::InvalidFormat("Tipsy payload byte size overflow".into()))?;
    let expected_28 = expected_body
        .checked_add(28)
        .ok_or_else(|| UniversalImportError::InvalidFormat("Tipsy header+body size overflow".into()))?;
    let expected_32 = expected_body
        .checked_add(32)
        .ok_or_else(|| UniversalImportError::InvalidFormat("Tipsy header+body size overflow".into()))?;
    let header_len = if bytes.len() == expected_28 {
        28usize
    } else if bytes.len() >= expected_32 {
        32usize
    } else {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Tipsy payload truncated: expected {} bytes, got {}",
            expected_32,
            bytes.len()
        )));
    };
    if nsph == 0 {
        return Err(UniversalImportError::EmptyDataset);
    }

    let mut cur = Cursor::new(&bytes[header_len..]);
    let read_f32 = |c: &mut Cursor<&[u8]>| -> Result<f32, std::io::Error> {
        if is_be {
            c.read_f32::<BigEndian>()
        } else {
            c.read_f32::<LittleEndian>()
        }
    };

    let mut mass = Vec::with_capacity(nsph);
    let mut x = Vec::with_capacity(nsph);
    let mut y = Vec::with_capacity(nsph);
    let mut z = Vec::with_capacity(nsph);
    let mut vx = Vec::with_capacity(nsph);
    let mut vy = Vec::with_capacity(nsph);
    let mut vz = Vec::with_capacity(nsph);
    let mut rho = Vec::with_capacity(nsph);
    let mut temp = Vec::with_capacity(nsph);
    let mut hsml = Vec::with_capacity(nsph);
    let mut metals = Vec::with_capacity(nsph);

    for _ in 0..nsph {
        mass.push(read_f32(&mut cur)? as f64);
        x.push(read_f32(&mut cur)? as f64);
        y.push(read_f32(&mut cur)? as f64);
        z.push(read_f32(&mut cur)? as f64);
        vx.push(read_f32(&mut cur)? as f64);
        vy.push(read_f32(&mut cur)? as f64);
        vz.push(read_f32(&mut cur)? as f64);
        rho.push(read_f32(&mut cur)? as f64);
        temp.push(read_f32(&mut cur)? as f64);
        hsml.push(read_f32(&mut cur)? as f64);
        metals.push(read_f32(&mut cur)? as f64);
        let _phi = read_f32(&mut cur)?;
    }

    // Advance past dark matter particles
    let dm_bytes = (ndark as u64)
        .checked_mul(36)
        .ok_or_else(|| UniversalImportError::InvalidFormat("Tipsy DM byte offset overflow".into()))?;
    let next_pos = cur
        .position()
        .checked_add(dm_bytes)
        .ok_or_else(|| UniversalImportError::InvalidFormat("Tipsy cursor position overflow".into()))?;
    cur.set_position(next_pos);

    // Parse optional star particles into StarParticles
    let stars = if nstar > 0 {
        let mut sp = StarParticles {
            x_kpc: Vec::with_capacity(nstar),
            y_kpc: Vec::with_capacity(nstar),
            z_kpc: Vec::with_capacity(nstar),
            hsml_kpc: Vec::with_capacity(nstar),
            lum_g: Vec::with_capacity(nstar),
            lum_r: Vec::with_capacity(nstar),
            lum_i: Vec::with_capacity(nstar),
            vx_kms: Vec::with_capacity(nstar),
            vy_kms: Vec::with_capacity(nstar),
            vz_kms: Vec::with_capacity(nstar),
            mass_msun: Vec::with_capacity(nstar),
            age_gyr: Vec::with_capacity(nstar),
            metallicity_zsun: Vec::with_capacity(nstar),
        };
        let finite_or = |v: f32, default: f32| if v.is_finite() { v } else { default };
        for _ in 0..nstar {
            let sm = finite_or(read_f32(&mut cur)?, 1.0).max(0.0);
            let sx = finite_or(read_f32(&mut cur)?, 0.0);
            let sy = finite_or(read_f32(&mut cur)?, 0.0);
            let sz = finite_or(read_f32(&mut cur)?, 0.0);
            let svx = finite_or(read_f32(&mut cur)?, 0.0);
            let svy = finite_or(read_f32(&mut cur)?, 0.0);
            let svz = finite_or(read_f32(&mut cur)?, 0.0);
            let smet = finite_or(read_f32(&mut cur)?, 0.0).max(0.0);
            let tform = finite_or(read_f32(&mut cur)?, 0.0);
            let eps = finite_or(read_f32(&mut cur)?, 0.0).max(0.0);
            let _phi = read_f32(&mut cur)?;
            sp.x_kpc.push(sx);
            sp.y_kpc.push(sy);
            sp.z_kpc.push(sz);
            sp.hsml_kpc.push(eps);
            let lum = finite_f32_or((sm.max(1.0) as f64) * 0.45, 1.0).max(1.0);
            sp.lum_g.push(lum);
            sp.lum_r.push(finite_f32_or(lum as f64 * 1.15, lum));
            sp.lum_i.push(finite_f32_or(lum as f64 * 1.25, lum));
            sp.vx_kms.push(svx);
            sp.vy_kms.push(svy);
            sp.vz_kms.push(svz);
            sp.mass_msun.push(sm);
            sp.age_gyr.push((13.8 - tform.clamp(0.0, 13.7)).max(0.1));
            sp.metallicity_zsun.push(smet);
        }
        Some(sp)
    } else {
        None
    };

    let mut columns: BTreeMap<String, Vec<f64>> = BTreeMap::new();
    columns.insert("x".into(), x);
    columns.insert("y".into(), y);
    columns.insert("z".into(), z);
    columns.insert("vx".into(), vx);
    columns.insert("vy".into(), vy);
    columns.insert("vz".into(), vz);
    columns.insert("rho".into(), rho);
    columns.insert("temp".into(), temp);
    columns.insert("mass".into(), mass);
    columns.insert("hsmooth".into(), hsml);
    columns.insert("metals".into(), metals);

    let mut column_units = BTreeMap::new();
    for k in ["x", "y", "z", "hsmooth"] {
        column_units.insert(k.into(), "kpc".into());
    }
    for k in ["vx", "vy", "vz"] {
        column_units.insert(k.into(), "km/s".into());
    }
    column_units.insert("rho".into(), "g / cm**3".into());
    column_units.insert("temp".into(), "K".into());
    column_units.insert("mass".into(), "Msun".into());
    column_units.insert("metals".into(), "mass_fraction".into());

    let column_dtypes = columns
        .keys()
        .map(|k| (k.clone(), "float32".to_string()))
        .collect();

    let bo = if is_be { "big_endian" } else { "little_endian" };
    let redshift = if hdr.time >= 1e-6 && hdr.time <= 1.0 {
        let z = 1.0 / hdr.time - 1.0;
        if z.is_finite() { z.max(0.0) } else { 0.0 }
    } else {
        0.0
    };
    let mut inferred_units = UnitConversionSpec::from_preset(UnitPreset::Tipsy);
    if hdr.time >= 1e-6 && hdr.time <= 1.0 && hdr.time.is_finite() {
        inferred_units.scale_factor_a = hdr.time;
    }

    Ok(ParsedRawDataset {
        dataset_name: name.to_string(),
        detection: FormatDetectionResult {
            format: DatasetFormat::TipsyBinary,
            format_id: DatasetFormat::TipsyBinary.id().into(),
            display_name: DatasetFormat::TipsyBinary.display_name().into(),
            confidence: 0.99,
            evidence: vec![
                format!("Tipsy 32-byte {bo} binary header decoded"),
                format!("Particles: {nsph} gas, {ndark} DM, {nstar} stars"),
            ],
            byte_order: Some(bo.into()),
            delimiter: None,
        },
        columns,
        column_units,
        column_dtypes,
        redshift,
        box_size_kpc_hint: None,
        rvir_kpc_hint: None,
        periodic_hint: false,
        num_dm_particles: ndark,
        num_star_particles: nstar,
        stars,
        native_snapshot: None,
        inferred_units,
        units_locked: false,
        notes: vec![
            format!(
                "Auto-detected {bo} Tipsy binary (time = {:.4}, nsph = {nsph}, ndark = {ndark}, nstar = {nstar}).",
                hdr.time
            ),
            "Warning: Tipsy binary header does not embed N-body system units (no sibling .param metadata); assuming physical kpc, Msun, km/s, g/cm^3, K.".into(),
        ],
    })
}

/// Parsed RAMSES `info_XXXXX.txt` header metadata.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RamsesInfoHeader {
    pub ncpu: usize,
    pub ndim: usize,
    pub levelmin: usize,
    pub levelmax: usize,
    pub boxlen: f64,
    pub time: f64,
    pub aexp: f64,
    pub h0: f64,
    pub omega_m: f64,
    pub omega_l: f64,
    pub parsed_h0: Option<f64>,
    pub parsed_omega_m: Option<f64>,
    pub parsed_omega_l: Option<f64>,
    pub unit_l: f64,
    pub unit_d: f64,
    pub unit_t: f64,
}

impl Default for RamsesInfoHeader {
    fn default() -> Self {
        Self {
            ncpu: 1,
            ndim: 3,
            levelmin: 6,
            levelmax: 14,
            boxlen: 1.0,
            time: 0.0,
            aexp: 1.0,
            h0: 67.74,
            omega_m: 0.3089,
            omega_l: 0.6911,
            parsed_h0: None,
            parsed_omega_m: None,
            parsed_omega_l: None,
            unit_l: 100.0 * KPC_CM,
            unit_d: 1.0e-24,
            unit_t: 100.0 * KPC_CM / 1.0e7,
        }
    }
}

#[derive(Debug, Default, Clone, Copy)]
struct RamsesHeaderPresence {
    has_info_keys: bool,
}

fn parse_ramses_info_inner(
    text: &str,
    strict: bool,
) -> Result<(RamsesInfoHeader, RamsesHeaderPresence), UniversalImportError> {
    let mut hdr = RamsesInfoHeader::default();
    let mut pres = RamsesHeaderPresence::default();
    let parse_pos = |key: &str, val_str: &str| -> Result<Option<f64>, UniversalImportError> {
        match val_str.parse::<f64>() {
            Ok(x) if x.is_finite() && x > 0.0 => Ok(Some(x)),
            _ if strict => Err(UniversalImportError::InvalidFormat(format!(
                "RAMSES info field '{key}' must be a positive finite number, got '{val_str}'"
            ))),
            _ => Ok(None),
        }
    };
    let parse_nonneg = |key: &str, val_str: &str| -> Result<Option<f64>, UniversalImportError> {
        match val_str.parse::<f64>() {
            Ok(x) if x.is_finite() && x >= 0.0 => Ok(Some(x)),
            _ if strict => Err(UniversalImportError::InvalidFormat(format!(
                "RAMSES info field '{key}' must be a finite non-negative number, got '{val_str}'"
            ))),
            _ => Ok(None),
        }
    };
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let key = k.trim().to_ascii_lowercase();
            let val_str = v.trim().replace(['D', 'd'], "e");
            match key.as_str() {
                "ncpu" => {
                    if let Ok(n) = val_str.parse::<usize>() {
                        hdr.ncpu = n;
                        pres.has_info_keys = true;
                    }
                }
                "ndim" => {
                    if let Ok(n) = val_str.parse::<usize>() {
                        hdr.ndim = n;
                        pres.has_info_keys = true;
                    }
                }
                "levelmin" => {
                    if let Ok(n) = val_str.parse::<usize>() {
                        hdr.levelmin = n;
                        pres.has_info_keys = true;
                    }
                }
                "levelmax" => {
                    if let Ok(n) = val_str.parse::<usize>() {
                        hdr.levelmax = n;
                        pres.has_info_keys = true;
                    }
                }
                "boxlen" => {
                    pres.has_info_keys = true;
                    if let Some(x) = parse_pos(&key, &val_str)? {
                        hdr.boxlen = x;
                    }
                }
                "time" => {
                    if let Ok(x) = val_str.parse::<f64>() {
                        if x.is_finite() {
                            hdr.time = x;
                        }
                    }
                }
                "aexp" => {
                    if let Some(x) = parse_pos(&key, &val_str)? {
                        hdr.aexp = x;
                    }
                }
                "h0" => {
                    if let Some(x) = parse_pos(&key, &val_str)? {
                        hdr.h0 = x;
                        hdr.parsed_h0 = Some(x);
                    }
                }
                "omega_m" => {
                    if let Some(x) = parse_nonneg(&key, &val_str)? {
                        hdr.omega_m = x;
                        hdr.parsed_omega_m = Some(x);
                    }
                }
                "omega_l" => {
                    if let Some(x) = parse_nonneg(&key, &val_str)? {
                        hdr.omega_l = x;
                        hdr.parsed_omega_l = Some(x);
                    }
                }
                "unit_l" => {
                    pres.has_info_keys = true;
                    if let Some(x) = parse_pos(&key, &val_str)? {
                        hdr.unit_l = x;
                    }
                }
                "unit_d" => {
                    pres.has_info_keys = true;
                    if let Some(x) = parse_pos(&key, &val_str)? {
                        hdr.unit_d = x;
                    }
                }
                "unit_t" => {
                    pres.has_info_keys = true;
                    if let Some(x) = parse_pos(&key, &val_str)? {
                        hdr.unit_t = x;
                    }
                }
                _ => {}
            }
        }
    }
    Ok((hdr, pres))
}

/// Parse RAMSES `info_XXXXX.txt` key = value header fields.
pub fn parse_ramses_info(text: &str) -> RamsesInfoHeader {
    parse_ramses_info_inner(text, false)
        .map(|(hdr, _)| hdr)
        .unwrap_or_default()
}

/// Parse a RAMSES `info_XXXXX.txt` + hydro cell table (inline after `# HYDRO_TABLE` or separate text/binary).
pub fn parse_ramses_dataset(
    text: &str,
    name: &str,
) -> Result<ParsedRawDataset, UniversalImportError> {
    let (header_part, table_part) = if let Some(idx) = text.find("# HYDRO_TABLE") {
        let after = &text[idx + "# HYDRO_TABLE".len()..];
        let table_start = after.find('\n').map_or(after.len(), |n| n + 1);
        (&text[..idx], &after[table_start..])
    } else {
        let (_, pres) = parse_ramses_info_inner(text, false)?;
        if pres.has_info_keys {
            (text, "")
        } else {
            // Standalone ASCII hydro table (e.g., `.ramses` / `.hydro`) without embedded info header.
            ("", text)
        }
    };

    let (hdr, _pres) = parse_ramses_info_inner(header_part, true)?;
    let unit_v = hdr.unit_l / hdr.unit_t;
    if !unit_v.is_finite() || unit_v <= 0.0 {
        return Err(UniversalImportError::InvalidFormat(format!(
            "RAMSES derived unit_v = unit_l / unit_t must be finite and positive (unit_l={}, unit_t={})",
            hdr.unit_l, hdr.unit_t
        )));
    }
    let unit_m = hdr.unit_d * hdr.unit_l.powi(3);
    if !unit_m.is_finite() || unit_m <= 0.0 {
        return Err(UniversalImportError::InvalidFormat(format!(
            "RAMSES derived unit_m = unit_d * unit_l^3 must be finite and positive (unit_d={}, unit_l={})",
            hdr.unit_d, hdr.unit_l
        )));
    }
    let redshift = if hdr.aexp > 0.0 && hdr.aexp <= 1.0 {
        let z = 1.0 / hdr.aexp - 1.0;
        if z.is_finite() { z.max(0.0) } else { 0.0 }
    } else {
        0.0
    };

    let mut units = UnitConversionSpec::from_preset(UnitPreset::Ramses);
    units.unit_length_cm = hdr.unit_l;
    units.unit_density_cgs = Some(hdr.unit_d);
    units.unit_time_s = Some(hdr.unit_t);
    units.unit_velocity_cms = unit_v;
    units.unit_mass_g = unit_m;
    units.scale_factor_a = hdr.aexp;
    units.hubble_h = if hdr.h0 > 1.0 { hdr.h0 / 100.0 } else { hdr.h0 };
    units.cosmology = match (hdr.parsed_h0, hdr.parsed_omega_m, hdr.parsed_omega_l) {
        (Some(h0), Some(om), Some(ol)) if hdr.aexp < 1.0 || om > 0.0 => {
            let h_little = if h0 > 1.0 { h0 / 100.0 } else { h0 };
            crate::cosmology::FlatLcdmCosmology::from_header(h_little, om, ol)
        }
        _ => None,
    };
    units.comoving_a_scaling = false; // RAMSES unit_l, unit_d, unit_t are already physical CGS at aexp!
    units.little_h_scaling = false;

    let (mut columns, mut column_units, column_dtypes) = if !table_part.trim().is_empty() {
        parse_raw_delimited_columns(table_part, None)?
    } else {
        return Err(UniversalImportError::InvalidFormat(
            "RAMSES info header found without hydro cell table (append # HYDRO_TABLE, or place hydro_cells.csv, hydro_cells.txt, hydro.csv or hydro.txt next to info_XXXXX.txt)".into(),
        ));
    };

    let has_dx = columns.contains_key("dx") || columns.contains_key("dx_code");
    let has_explicit_hsml = columns.contains_key("hsml")
        || columns.contains_key("hsml_kpc")
        || columns.contains_key("SmoothingLength");
    units.hsml_kernel_gamma = if has_dx && !has_explicit_hsml {
        RAMSES_VOLUME_EQ_DIAMETER_GAMMA
    } else {
        1.0
    };

    // If RAMSES pressure P_code is supplied without direct T_K, derive exact T_K from P / rho * (unit_v^2) * mu * m_p / k_B.
    // Non-positive or non-finite P or rho yield NaN so convert_to_gas_snapshot counts `t_invalid` instead of fabricating T.
    if !columns.contains_key("T_K")
        && !columns.contains_key("temp_k")
        && !columns.contains_key("temperature")
    {
        if let (Some(p_col), Some(rho_col)) = (
            columns
                .get("P")
                .or_else(|| columns.get("pressure"))
                .or_else(|| columns.get("P_code")),
            columns
                .get("rho")
                .or_else(|| columns.get("density"))
                .or_else(|| columns.get("rho_code")),
        ) {
            let n = p_col.len().min(rho_col.len());
            let mut temp_k = Vec::with_capacity(n);
            for i in 0..n {
                let p_i = p_col[i];
                let rho_i = rho_col[i];
                let t = if p_i.is_finite() && p_i > 0.0 && rho_i.is_finite() && rho_i > 0.0 {
                    (p_i / rho_i) * (unit_v * unit_v) * units.mu * M_PROTON_G / K_BOLTZMANN_CGS
                } else {
                    f64::NAN
                };
                temp_k.push(t);
            }
            columns.insert("T_K".into(), temp_k);
            column_units.insert("T_K".into(), "K".into());
        }
    }

    // If cell mass isn't present but rho and dx are, compute code mass = rho * dx^3
    if !columns.contains_key("mass") && !columns.contains_key("mass_code") {
        if let (Some(rho_col), Some(dx_col)) = (
            columns.get("rho").or_else(|| columns.get("rho_code")),
            columns.get("dx").or_else(|| columns.get("dx_code")),
        ) {
            let n = rho_col.len().min(dx_col.len());
            let mass_code: Vec<f64> = (0..n)
                .map(|i| {
                    let r = rho_col[i];
                    let d = dx_col[i];
                    if r.is_finite() && r > 0.0 && d.is_finite() && d > 0.0 {
                        r * d.powi(3)
                    } else {
                        f64::NAN
                    }
                })
                .collect();
            columns.insert("mass_code".into(), mass_code);
            column_units.insert("mass_code".into(), "code_mass".into());
        }
    }

    for k in ["x", "y", "z", "dx", "dx_code"] {
        if columns.contains_key(k) {
            column_units
                .entry(k.into())
                .or_insert_with(|| "code_length".into());
        }
    }
    for k in ["vx", "vy", "vz"] {
        if columns.contains_key(k) {
            column_units
                .entry(k.into())
                .or_insert_with(|| "code_velocity".into());
        }
    }
    for k in ["rho", "rho_code"] {
        if columns.contains_key(k) {
            column_units
                .entry(k.into())
                .or_insert_with(|| "code_density".into());
        }
    }
    if columns.contains_key("Z") || columns.contains_key("metallicity") {
        let key = if columns.contains_key("Z") {
            "Z"
        } else {
            "metallicity"
        };
        column_units
            .entry(key.into())
            .or_insert_with(|| "mass_fraction".into());
    }

    let box_kpc = (hdr.boxlen * hdr.unit_l) / KPC_CM;
    let box_hint = (box_kpc.is_finite() && box_kpc > 0.0).then_some(box_kpc);
    Ok(ParsedRawDataset {
        dataset_name: name.to_string(),
        detection: FormatDetectionResult {
            format: DatasetFormat::RamsesAmr,
            format_id: DatasetFormat::RamsesAmr.id().into(),
            display_name: DatasetFormat::RamsesAmr.display_name().into(),
            confidence: 0.99,
            evidence: vec![
                format!(
                    "RAMSES info header: level {}-{}, aexp={:.4}, H0={:.2}",
                    hdr.levelmin, hdr.levelmax, hdr.aexp, hdr.h0
                ),
                format!(
                    "Physical CGS units: unit_l={:.3e} cm, unit_d={:.3e} g/cm^3, unit_t={:.3e} s",
                    hdr.unit_l, hdr.unit_d, hdr.unit_t
                ),
            ],
            byte_order: None,
            delimiter: None,
        },
        columns,
        column_units,
        column_dtypes,
        redshift,
        box_size_kpc_hint: box_hint,
        rvir_kpc_hint: box_hint.map(|b| b * 0.35),
        periodic_hint: box_hint.is_some(),
        num_dm_particles: 0,
        num_star_particles: 0,
        stars: None,
        native_snapshot: None,
        inferred_units: units,
        units_locked: false,
        notes: vec![format!(
            "Parsed RAMSES info header (box = {:.2} kpc, z = {:.3}, unit_v = {:.2} km/s).",
            box_kpc,
            redshift,
            unit_v * 1e-5
        )],
    })
}

/// Parse an Enzo parameter + AMR grid/cell table dataset.
pub fn parse_enzo_dataset(
    text: &str,
    name: &str,
) -> Result<ParsedRawDataset, UniversalImportError> {
    let (param_part, grid_part) = if let Some(idx) = text.find("# ENZO_GRIDS") {
        let after = &text[idx + "# ENZO_GRIDS".len()..];
        let start = after.find('\n').map_or(after.len(), |n| n + 1);
        (&text[..idx], &after[start..])
    } else {
        (text, "")
    };

    let parse_pos_finite = |key: &str, raw_val: &str| -> Result<f64, UniversalImportError> {
        let x = raw_val.parse::<f64>().map_err(|_| {
            UniversalImportError::InvalidFormat(format!("Invalid Enzo {key} value: '{raw_val}'"))
        })?;
        if !x.is_finite() || x <= 0.0 {
            return Err(UniversalImportError::InvalidFormat(format!(
                "Enzo parameter {key} must be finite and > 0 (got {raw_val})"
            )));
        }
        Ok(x)
    };

    let mut redshift = 0.0_f64;
    let mut hubble = 0.6774_f64;
    let mut header_h: Option<f64> = None;
    let mut header_omega_m: Option<f64> = None;
    let mut header_omega_l: Option<f64> = None;
    let mut comoving_coords: Option<bool> = None;
    let mut saw_cosmo_param = false;
    let mut length_units = 1.0 * MPC_CM;
    let mut density_units = 1.0e-27_f64;
    let mut time_units = 1.0e15_f64;
    let mut velocity_units: Option<f64> = None;
    let mut domain_left: Option<Vec<f64>> = None;
    let mut domain_right: Option<Vec<f64>> = None;

    for line in param_part.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with("//") {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let key = k.trim();
            let val = v
                .split('#')
                .next()
                .unwrap_or(v)
                .split("//")
                .next()
                .unwrap_or(v)
                .trim();
            match key {
                "ComovingCoordinates" => {
                    if let Ok(x) = val.parse::<f64>() {
                        if x.is_finite() {
                            comoving_coords = Some(x != 0.0);
                        }
                    }
                }
                "CosmologyCurrentRedshift" => {
                    if let Ok(x) = val.parse::<f64>() {
                        if x.is_finite() {
                            redshift = x;
                            saw_cosmo_param = true;
                        }
                    }
                }
                "CosmologyHubbleConstantNow" => {
                    let x = parse_pos_finite(key, val)?;
                    hubble = x;
                    header_h = Some(x);
                    saw_cosmo_param = true;
                }
                "CosmologyOmegaMatterNow" => {
                    if let Ok(x) = val.parse::<f64>() {
                        if x.is_finite() && x > 0.0 {
                            header_omega_m = Some(x);
                            saw_cosmo_param = true;
                        }
                    }
                }
                "CosmologyOmegaLambdaNow" => {
                    if let Ok(x) = val.parse::<f64>() {
                        if x.is_finite() && x >= 0.0 {
                            header_omega_l = Some(x);
                            saw_cosmo_param = true;
                        }
                    }
                }
                "CosmologyComovingBoxSize" => {
                    let _ = parse_pos_finite(key, val)?;
                    saw_cosmo_param = true;
                }
                "LengthUnits" | "LengthUnit" => {
                    length_units = parse_pos_finite(key, val)?;
                }
                "DensityUnits" | "DensityUnit" => {
                    density_units = parse_pos_finite(key, val)?;
                }
                "TimeUnits" | "TimeUnit" => {
                    time_units = parse_pos_finite(key, val)?;
                }
                "VelocityUnits" | "VelocityUnit" => {
                    velocity_units = Some(parse_pos_finite(key, val)?);
                }
                "DomainLeftEdge" => {
                    let parts: Vec<f64> = val
                        .split_whitespace()
                        .filter_map(|t| t.parse::<f64>().ok().filter(|x| x.is_finite()))
                        .collect();
                    if !parts.is_empty() {
                        domain_left = Some(parts);
                    }
                }
                "DomainRightEdge" => {
                    let parts: Vec<f64> = val
                        .split_whitespace()
                        .filter_map(|t| t.parse::<f64>().ok().filter(|x| x.is_finite()))
                        .collect();
                    if !parts.is_empty() {
                        domain_right = Some(parts);
                    }
                }
                _ => {}
            }
        }
    }

    let box_span = if let Some(right) = domain_right.as_ref() {
        let max_span = right
            .iter()
            .enumerate()
            .filter_map(|(i, &r)| {
                let l = domain_left.as_ref().and_then(|v| v.get(i).copied()).unwrap_or(0.0);
                let s = r - l;
                (s.is_finite() && s > 0.0).then_some(s)
            })
            .fold(0.0_f64, f64::max);
        if max_span > 0.0 {
            max_span
        } else {
            1.0
        }
    } else {
        1.0
    };

    let eff_vel_cms = velocity_units.unwrap_or_else(|| length_units / time_units);
    if !eff_vel_cms.is_finite() || eff_vel_cms <= 0.0 {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Enzo derived VelocityUnits must be finite and positive (LengthUnits={length_units}, TimeUnits={time_units})"
        )));
    }
    let mass_units = density_units * length_units.powi(3);
    if !mass_units.is_finite() || mass_units <= 0.0 {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Enzo derived MassUnits = DensityUnits * LengthUnits^3 must be finite and positive (DensityUnits={density_units}, LengthUnits={length_units})"
        )));
    }

    let is_cosmological = comoving_coords.unwrap_or(saw_cosmo_param);
    if comoving_coords == Some(false) {
        redshift = 0.0;
    }

    let mut units = UnitConversionSpec::from_preset(UnitPreset::Enzo);
    units.unit_length_cm = length_units;
    units.unit_density_cgs = Some(density_units);
    units.unit_time_s = Some(time_units);
    units.unit_velocity_cms = eff_vel_cms;
    units.unit_mass_g = mass_units;
    units.scale_factor_a = if is_cosmological {
        1.0 / (1.0 + redshift.max(0.0))
    } else {
        1.0
    };
    units.hubble_h = hubble;
    units.cosmology = if is_cosmological {
        match (header_h, header_omega_m, header_omega_l) {
            (Some(h), Some(om), Some(ol)) => {
                let h_little = if h > 1.0 { h / 100.0 } else { h };
                crate::cosmology::FlatLcdmCosmology::from_header(h_little, om, ol)
            }
            _ => None,
        }
    } else {
        None
    };
    units.comoving_a_scaling = false; // Enzo LengthUnits/DensityUnits are physical CGS at current z
    units.little_h_scaling = false;

    let (mut columns, mut column_units, column_dtypes) = if !grid_part.trim().is_empty() {
        parse_raw_delimited_columns(grid_part, None)?
    } else {
        return Err(UniversalImportError::InvalidFormat(
            "Enzo parameter file missing # ENZO_GRIDS AMR cell section".into(),
        ));
    };

    // Derive code mass = Density * dx^3 if mass not explicitly provided
    if !columns.contains_key("mass") && !columns.contains_key("CellMass") {
        if let (Some(rho_col), Some(dx_col)) = (
            columns.get("Density").or_else(|| columns.get("density")),
            columns.get("dx"),
        ) {
            let n = rho_col.len().min(dx_col.len());
            let cell_mass: Vec<f64> = (0..n)
                .map(|i| {
                    let r = rho_col[i];
                    let d = dx_col[i];
                    if r.is_finite() && r > 0.0 && d.is_finite() && d > 0.0 {
                        r * d.powi(3)
                    } else {
                        f64::NAN
                    }
                })
                .collect();
            columns.insert("CellMass".into(), cell_mass);
            column_units.insert("CellMass".into(), "code_mass".into());
        }
    }

    // Derive mass-fraction Metallicity = Metal_Density / Density when Metallicity is absent
    if !columns.contains_key("Metallicity") && !columns.contains_key("metallicity") {
        if let (Some(metal_col), Some(rho_col)) = (
            columns
                .get("Metal_Density")
                .or_else(|| columns.get("metal_density")),
            columns.get("Density").or_else(|| columns.get("density")),
        ) {
            let n = metal_col.len().min(rho_col.len());
            let z_frac: Vec<f64> = (0..n)
                .map(|i| {
                    let r = rho_col[i];
                    let m = metal_col[i];
                    if r.is_finite() && r > 0.0 && m.is_finite() && m >= 0.0 {
                        m / r
                    } else {
                        f64::NAN
                    }
                })
                .collect();
            columns.insert("Metallicity".into(), z_frac);
            column_units.insert("Metallicity".into(), "mass_fraction".into());
        }
    }

    for k in ["x", "y", "z", "dx"] {
        if columns.contains_key(k) {
            column_units
                .entry(k.into())
                .or_insert_with(|| "code_length".into());
        }
    }
    for k in ["vx", "vy", "vz", "x-velocity", "y-velocity", "z-velocity"] {
        if columns.contains_key(k) {
            column_units
                .entry(k.into())
                .or_insert_with(|| "code_velocity".into());
        }
    }
    for k in ["Density", "density"] {
        if columns.contains_key(k) {
            column_units
                .entry(k.into())
                .or_insert_with(|| "code_density".into());
        }
    }
    for k in ["Metallicity", "metallicity"] {
        if columns.contains_key(k) {
            column_units
                .entry(k.into())
                .or_insert_with(|| "mass_fraction".into());
        }
    }
    for k in ["Temperature", "temperature"] {
        if columns.contains_key(k) {
            column_units.entry(k.into()).or_insert_with(|| "K".into());
        }
    }
    for k in ["InternalEnergy", "InternalEnergies", "internal_energy", "GasEnergy"] {
        if columns.contains_key(k) {
            column_units
                .entry(k.into())
                .or_insert_with(|| "code_specific_energy".into());
        }
    }
    if !columns.contains_key("Temperature")
        && !columns.contains_key("temperature")
        && ["InternalEnergy", "InternalEnergies", "internal_energy", "GasEnergy"]
            .iter()
            .any(|k| columns.contains_key(*k))
    {
        units.thermal_unit = ThermalUnit::CodeUnit;
    }

    let box_kpc = (box_span * length_units) / KPC_CM;
    let box_hint = (box_kpc.is_finite() && box_kpc > 0.0).then_some(box_kpc);
    Ok(ParsedRawDataset {
        dataset_name: name.to_string(),
        detection: FormatDetectionResult {
            format: DatasetFormat::EnzoAmr,
            format_id: DatasetFormat::EnzoAmr.id().into(),
            display_name: DatasetFormat::EnzoAmr.display_name().into(),
            confidence: 0.99,
            evidence: vec![
                format!("Enzo CosmologyCurrentRedshift = {redshift:.4}, h = {hubble:.4}"),
                format!(
                    "Enzo CGS factors: LengthUnits={length_units:.3e} cm, DensityUnits={density_units:.3e} g/cm^3, TimeUnits={time_units:.3e} s"
                ),
            ],
            byte_order: None,
            delimiter: None,
        },
        columns,
        column_units,
        column_dtypes,
        redshift,
        box_size_kpc_hint: box_hint,
        rvir_kpc_hint: box_hint.map(|b| b * 0.25),
        periodic_hint: box_hint.is_some(),
        num_dm_particles: 0,
        num_star_particles: 0,
        stars: None,
        native_snapshot: None,
        inferred_units: units,
        units_locked: false,
        notes: vec![format!(
            "Flattened Enzo AMR hierarchy (box = {:.1} kpc, z = {:.3}).",
            box_kpc, redshift
        )],
    })
}

/// Parse an Astropy ECSV (`# %ECSV`) file with YAML column declarations, units, and metadata.
pub fn parse_astropy_ecsv(
    text: &str,
    name: &str,
) -> Result<ParsedRawDataset, UniversalImportError> {
    let text = text.trim_start_matches('\u{feff}');
    let mut delimiter = ',';
    let mut has_explicit_delimiter = false;
    let mut col_names: Vec<String> = Vec::new();
    let mut col_units: BTreeMap<String, String> = BTreeMap::new();
    let mut col_dtypes: BTreeMap<String, String> = BTreeMap::new();
    let mut redshift = 0.0_f64;
    let mut box_kpc_hint: Option<f64> = None;
    let mut data_lines: Vec<&str> = Vec::new();

    let mut current_col: Option<String> = None;
    for line in text.lines() {
        let trimmed = line.trim_start_matches('\u{feff}').trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(comment) = trimmed.strip_prefix('#') {
            // Strip at most one leading space after '#' to distinguish top-level YAML keys
            // (e.g. `# meta:`, `# datatype:`, `# delimiter:`) from indented column properties
            // (e.g. `#   unit: kpc`).
            let raw_yaml = comment.strip_prefix(' ').unwrap_or(comment);
            let is_top_level_key = !raw_yaml.starts_with(' ')
                && !raw_yaml.starts_with('\t')
                && !raw_yaml.starts_with('-')
                && !raw_yaml.starts_with('%')
                && raw_yaml.contains(':');
            let c = comment.trim();
            if is_top_level_key {
                current_col = None;
            }
            if let Some(rest) = c.strip_prefix("delimiter:") {
                let d = rest.trim().trim_matches(['"', '\'']);
                if d == "\\t" || d == "\t" {
                    delimiter = '\t';
                    has_explicit_delimiter = true;
                } else if let Some(ch) = d.chars().next() {
                    delimiter = ch;
                    has_explicit_delimiter = true;
                }
            } else if c.starts_with("- {") && c.ends_with('}') {
                current_col = None;
                let inner = &c[3..c.len() - 1];
                let mut cname = None;
                let mut cunit = None;
                let mut cdtype = None;
                for part in inner.split(',') {
                    if let Some((k, v)) = part.split_once(':') {
                        let kk = k.trim();
                        let vv = v.trim().trim_matches(['"', '\'']);
                        match kk {
                            "name" => cname = Some(vv.to_string()),
                            "unit" => cunit = Some(vv.to_string()),
                            "datatype" => cdtype = Some(vv.to_string()),
                            _ => {}
                        }
                    }
                }
                if let Some(cn) = cname {
                    col_names.push(cn.clone());
                    if let Some(u) = cunit {
                        col_units.insert(cn.clone(), u);
                    }
                    if let Some(dt) = cdtype {
                        col_dtypes.insert(cn.clone(), dt);
                    }
                }
            } else if let Some(rest) = c.strip_prefix("- name:") {
                let cn = rest.trim().trim_matches(['"', '\'']).to_string();
                col_names.push(cn.clone());
                current_col = Some(cn);
            } else if let Some(rest) = c.strip_prefix("unit:") {
                if let Some(cn) = &current_col {
                    let u = rest.trim().trim_matches(['"', '\'']).to_string();
                    col_units.insert(cn.clone(), u);
                }
            } else if let Some(rest) = c.strip_prefix("datatype:") {
                if let Some(cn) = &current_col {
                    let dt = rest.trim().trim_matches(['"', '\'']).to_string();
                    col_dtypes.insert(cn.clone(), dt);
                }
            } else if let Some(rest) = c.strip_prefix("redshift:") {
                if let Ok(z) = rest.trim().parse::<f64>() {
                    if z.is_finite() {
                        redshift = z;
                    }
                }
            } else if let Some(rest) = c.strip_prefix("box_size_kpc:") {
                if let Ok(b) = rest.trim().parse::<f64>() {
                    if b.is_finite() && b > 0.0 {
                        box_kpc_hint = Some(b);
                    }
                }
            }
        } else {
            data_lines.push(trimmed);
        }
    }

    if data_lines.is_empty() {
        return Err(UniversalImportError::EmptyDataset);
    }

    if !has_explicit_delimiter {
        let sample = data_lines[..data_lines.len().min(5)].join("\n");
        if let Some(inferred) = detect_text_delimiter(&sample) {
            delimiter = inferred;
        }
    }

    // First non-comment line in ECSV is the column header row; always map positional CSV cells
    // using the CSV header row names so YAML `datatype:` / CSV header order mismatches still
    // bind each column's values to the right name and YAML unit/datatype metadata.
    let header_cols: Vec<String> = split_row(data_lines[0], delimiter)
        .into_iter()
        .map(|s| {
            s.trim_start_matches('\u{feff}')
                .trim()
                .trim_matches(['"', '\''])
                .to_string()
        })
        .collect();
    if col_names.len() > MAX_TEXT_TABLE_COLUMNS {
        return Err(UniversalImportError::InvalidFormat(format!(
            "ECSV YAML column count {} exceeds maximum allowed ({MAX_TEXT_TABLE_COLUMNS})",
            col_names.len()
        )));
    }
    let active_cols = if !header_cols.is_empty() {
        if header_cols.iter().any(String::is_empty) {
            return Err(UniversalImportError::InvalidFormat(
                "ECSV header row contains an empty column name".into(),
            ));
        }
        header_cols
    } else {
        col_names
    };

    let ncols = active_cols.len();
    if ncols == 0 {
        return Err(UniversalImportError::EmptyDataset);
    }
    if ncols > MAX_TEXT_TABLE_COLUMNS {
        return Err(UniversalImportError::InvalidFormat(format!(
            "ECSV column count {ncols} exceeds maximum allowed ({MAX_TEXT_TABLE_COLUMNS})"
        )));
    }
    let row_cap = data_lines
        .len()
        .saturating_sub(1)
        .min((MAX_INITIAL_TABLE_PREALLOC_CELLS / ncols).max(1));
    let mut vecs: Vec<Vec<f64>> = (0..ncols).map(|_| Vec::with_capacity(row_cap)).collect();
    let mut total_cells: usize = 0;
    let mut truncated_rows: usize = 0;
    for row_line in &data_lines[1..] {
        let cells = split_row(row_line, delimiter);
        if cells.len() < ncols {
            truncated_rows += 1;
            continue;
        }
        total_cells = total_cells.checked_add(ncols).ok_or_else(|| {
            UniversalImportError::InvalidFormat("ECSV table cell count overflow".into())
        })?;
        if total_cells > MAX_TEXT_TABLE_CELLS {
            return Err(UniversalImportError::InvalidFormat(format!(
                "ECSV table cell count exceeds maximum allowed ({MAX_TEXT_TABLE_CELLS})"
            )));
        }
        for i in 0..ncols {
            let v = cells[i].trim().parse::<f64>().unwrap_or(f64::NAN);
            vecs[i].push(v);
        }
    }

    let mut columns = BTreeMap::new();
    for (i, cn) in active_cols.into_iter().enumerate() {
        col_dtypes
            .entry(cn.clone())
            .or_insert_with(|| "float64".to_string());
        columns.insert(cn, std::mem::take(&mut vecs[i]));
    }

    if columns.values().next().is_none_or(Vec::is_empty) {
        return Err(UniversalImportError::EmptyDataset);
    }

    let mut units = UnitConversionSpec::from_preset(UnitPreset::AstroKpcMsunKms);
    apply_inferred_units_from_strings(&mut units, &col_units);

    let mut notes = vec![format!(
        "Parsed Astropy ECSV header (delimiter {:?}, z = {:.3}).",
        delimiter, redshift
    )];
    if truncated_rows > 0 {
        notes.push(format!(
            "Warning: skipped {truncated_rows} truncated ECSV row(s) with fewer than {ncols} columns."
        ));
    }

    Ok(ParsedRawDataset {
        dataset_name: name.to_string(),
        detection: FormatDetectionResult {
            format: DatasetFormat::AstropyEcsv,
            format_id: DatasetFormat::AstropyEcsv.id().into(),
            display_name: DatasetFormat::AstropyEcsv.display_name().into(),
            confidence: 0.99,
            evidence: vec![
                format!("Astropy ECSV parsed {} columns with YAML unit metadata", columns.len()),
                format!("Units inferred: length={:?}, density={:?}, thermal={:?}", units.length_unit, units.density_unit, units.thermal_unit),
            ],
            byte_order: None,
            delimiter: Some(delimiter.to_string()),
        },
        columns,
        column_units: col_units,
        column_dtypes: col_dtypes,
        redshift,
        box_size_kpc_hint: box_kpc_hint,
        rvir_kpc_hint: box_kpc_hint.map(|b| b * 0.4),
        periodic_hint: false,
        num_dm_particles: 0,
        num_star_particles: 0,
        stars: None,
        native_snapshot: None,
        inferred_units: units,
        units_locked: false,
        notes,
    })
}

/// Returns `true` if a structured JSON snapshot schema payload represents SWIFT rather than
/// classic EAGLE or Gadget-4/AREPO (classic EAGLE also carries `Units` and `Cosmology` groups).
fn is_swift_json_payload(val: &serde_json::Value, fname_lower: &str) -> bool {
    let code_hint = val
        .get("sim_code")
        .or_else(|| val.get("code"))
        .or_else(|| val.get("format"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if code_hint.contains("swift") {
        return true;
    }
    if code_hint.contains("eagle") {
        return false;
    }
    if val
        .get("Code")
        .and_then(|c| c.get("Code"))
        .and_then(|v| v.as_str())
        .is_some_and(|s| s.to_ascii_lowercase().contains("swift"))
    {
        return true;
    }
    if let Some(pt0) = val.get("PartType0").and_then(|v| v.as_object()) {
        if pt0.contains_key("SmoothingLengths")
            || pt0.contains_key("InternalEnergies")
            || pt0.contains_key("MetalMassFractions")
            || pt0.contains_key("SmoothedMetalMassFractions")
            || pt0.contains_key("ElementMassFractions")
            || pt0.contains_key("SmoothedElementMassFractions")
        {
            return true;
        }
        if pt0.contains_key("SmoothedMetallicity")
            || pt0.contains_key("ElementAbundance")
            || pt0.contains_key("SmoothedElementAbundance")
        {
            return false;
        }
    }
    if val.get("Units").is_some() && val.get("Cosmology").is_some() {
        let has_swift_units = val
            .get("Units")
            .and_then(|u| u.as_object())
            .is_some_and(|u| u.contains_key("Unit length in cgs (U_L)"));
        if has_swift_units || val.get("HydroScheme").is_some() {
            return true;
        }
    }
    fname_lower.contains("swift")
}

/// Parse a structured Gadget-4 / AREPO or SWIFT JSON schema payload (used for both
/// built-in interactive fixtures and exported HDF5 header+sample bundles).
pub fn parse_gadget_swift_json(
    text: &str,
    name: &str,
) -> Result<ParsedRawDataset, UniversalImportError> {
    let val: serde_json::Value = serde_json::from_str(text)
        .map_err(|e| UniversalImportError::InvalidFormat(format!("Invalid JSON schema payload: {e}")))?;

    let is_swift = is_swift_json_payload(&val, &name.to_ascii_lowercase());

    let format = if is_swift {
        DatasetFormat::SwiftHdf5
    } else {
        DatasetFormat::Gadget4Arepo
    };
    let mut units = UnitConversionSpec::from_preset(format.default_unit_preset());

    // Extract Header / Units / Cosmology / Parameters attributes
    let hdr = val.get("Header").unwrap_or(&serde_json::Value::Null);
    let params = val.get("Parameters").unwrap_or(&serde_json::Value::Null);
    let cobj = val.get("Cosmology").unwrap_or(hdr);
    let has_cosmo_group = val.get("Cosmology").is_some_and(|v| v.is_object());
    // Units live in SWIFT `Units`, the Header, or (GADGET-4) the `Parameters` group.
    let json_scalar_f64 = |v: &serde_json::Value| -> Option<f64> {
        v.as_f64()
            .filter(|x| x.is_finite())
            .or_else(|| {
                v.as_array()
                    .and_then(|arr| arr.first())
                    .and_then(|x| x.as_f64())
                    .filter(|x| x.is_finite())
            })
    };
    let json_box_f64 = |v: &serde_json::Value| -> Option<f64> {
        v.as_f64().filter(|x| x.is_finite()).or_else(|| {
            let arr = v.as_array()?;
            if arr.len() == 1 {
                arr[0].as_f64().filter(|x| x.is_finite())
            } else if arr.len() == 3 {
                let mut max_v = 0.0_f64;
                for elem in arr {
                    let x = elem.as_f64()?;
                    if !x.is_finite() || x <= 0.0 {
                        return None;
                    }
                    max_v = max_v.max(x);
                }
                (max_v > 0.0).then_some(max_v)
            } else {
                None
            }
        })
    };
    let parse_positive_unit = |keys: &[&str]| -> Result<Option<f64>, UniversalImportError> {
        for g in ["Units", "Header", "Parameters"] {
            let Some(obj) = val.get(g).and_then(|v| v.as_object()) else {
                continue;
            };
            for k in keys {
                if let Some(raw_v) = obj.get(*k) {
                    let parsed = json_scalar_f64(raw_v).filter(|x| *x > 0.0);
                    return match parsed {
                        Some(v) => Ok(Some(v)),
                        None => Err(UniversalImportError::InvalidFormat(format!(
                            "Snapshot unit attribute '{k}' must be a finite positive number, got {raw_v}"
                        ))),
                    };
                }
            }
        }
        Ok(None)
    };
    let flag_attr = |v: &serde_json::Value| -> Option<bool> {
        v.as_bool()
            .or_else(|| json_scalar_f64(v).map(|x| x != 0.0))
    };

    if let Some(ul) = parse_positive_unit(&["UnitLength_in_cm", "Unit length in cgs (U_L)"])? {
        units.unit_length_cm = exact_length_unit(ul);
    }
    if let Some(um) = parse_positive_unit(&["UnitMass_in_g", "Unit mass in cgs (U_M)"])? {
        units.unit_mass_g = um;
    }
    if let Some(ut) = parse_positive_unit(&["Unit time in cgs (U_t)"])? {
        units.unit_time_s = Some(ut);
    }
    if let Some(uv) = parse_positive_unit(&["UnitVelocity_in_cm_per_s", "Unit velocity in cgs (U_V)"])? {
        units.unit_velocity_cms = uv;
    } else if let Some(ut) = units.unit_time_s {
        // SWIFT writes no velocity unit: U_V = U_L / U_t.
        units.unit_velocity_cms = units.unit_length_cm / ut;
    }
    let bfield_unit_hint = [
        Some(&val),
        val.get("Header"),
        val.get("Units"),
        val.get("Parameters"),
        val.get("PartType0_units"),
    ]
    .into_iter()
    .flatten()
    .find_map(|obj| {
        obj.get("MagneticField_unit")
            .or_else(|| obj.get("MagneticFieldUnit"))
            .or_else(|| obj.get("MagneticField_units"))
            .and_then(|v| v.as_str())
    })
    .map(|s| s.trim().to_ascii_lowercase());
    if let Some(hint) = bfield_unit_hint.as_deref() {
        units.bfield_unit = if hint == "ug" || hint == "microgauss" || hint == "micro_gauss" {
            BFieldUnit::MicroGauss
        } else if hint == "g" || hint == "gauss" {
            BFieldUnit::Gauss
        } else {
            BFieldUnit::CodeUnit
        };
    }
    let header_h = cobj
        .get("HubbleParam")
        .or_else(|| cobj.get("h"))
        .or_else(|| hdr.get("HubbleParam"))
        .or_else(|| params.get("HubbleParam"))
        .and_then(json_scalar_f64);
    if let Some(h) = header_h.filter(|h| *h > 0.0) {
        units.hubble_h = h;
    }

    let explicit_redshift = cobj
        .get("Redshift")
        .or_else(|| hdr.get("Redshift"))
        .and_then(json_scalar_f64);

    let comoving_flag = hdr
        .get("ComovingIntegrationOn")
        .or_else(|| params.get("ComovingIntegrationOn"))
        .or_else(|| cobj.get("Cosmological run"))
        .or_else(|| hdr.get("Cosmological run"))
        .or_else(|| params.get("Cosmological run"))
        .and_then(flag_attr);

    let header_omega0 = hdr
        .get("Omega0")
        .or_else(|| params.get("Omega0"))
        .or_else(|| cobj.get("Omega_m"))
        .and_then(json_scalar_f64);
    let header_omega_l = hdr
        .get("OmegaLambda")
        .or_else(|| params.get("OmegaLambda"))
        .or_else(|| cobj.get("Omega_lambda"))
        .and_then(json_scalar_f64);

    let mut notes = Vec::new();
    let comoving = if let Some(flag) = comoving_flag {
        flag
    } else {
        let omega0 = header_omega0.unwrap_or(0.0);
        let omega_l = header_omega_l.unwrap_or(0.0);
        let has_nonzero_omega = omega0 > 0.0 || omega_l > 0.0;
        let has_positive_z = explicit_redshift.is_some_and(|z| z > 0.0);
        if has_cosmo_group || has_nonzero_omega || has_positive_z {
            if !has_cosmo_group {
                notes.push(
                    "Warning: ComovingIntegrationOn not found; assuming comoving units from header cosmology (set ComovingIntegrationOn=0 for isolated runs).".into(),
                );
            }
            true
        } else {
            notes.push(
                "Warning: ComovingIntegrationOn not found and no positive Omega0/OmegaLambda or Cosmology group; assuming physical units.".into(),
            );
            false
        }
    };

    units.comoving_a_scaling = comoving;
    units.little_h_scaling = comoving && !is_swift;
    // SWIFT stores SmoothingLengths as h; support radius is H = kernel_gamma * h
    // (matches `_swift_kernel_gamma` in `scripts/hdf5_mmap_bridge.py`).
    if is_swift {
        let hydro = val.get("HydroScheme").and_then(|v| v.as_object());
        let explicit_gamma = hydro
            .and_then(|hs| hs.get("Kernel gamma"))
            .and_then(json_scalar_f64)
            .filter(|g| g.is_finite() && *g > 1.0);
        let named_gamma = hydro
            .and_then(|hs| hs.get("Kernel function"))
            .and_then(|v| v.as_str())
            .and_then(swift_kernel_gamma_from_name);
        if let Some(g) = explicit_gamma.or(named_gamma) {
            units.hsml_kernel_gamma = g;
        } else {
            units.hsml_kernel_gamma = SWIFT_DEFAULT_KERNEL_GAMMA;
            notes.push(
                "SWIFT HydroScheme Kernel gamma not found; SmoothingLengths scaled to support radius assuming SWIFT's default Cubic spline (M4) kernel (gamma = 1.825742).".into(),
            );
        }
    }
    // Only header values: a preset's default h must not pose as the file's cosmology.
    units.cosmology = match (comoving, header_h, header_omega0, header_omega_l) {
        (true, Some(h), Some(om), Some(ol)) => {
            crate::cosmology::FlatLcdmCosmology::from_header(h, om, ol)
        }
        _ => None,
    };

    let redshift = if comoving {
        if let Some(a) = cobj
            .get("ScaleFactor")
            .or_else(|| cobj.get("Scale-factor"))
            .or_else(|| hdr.get("Scale-factor"))
            .or_else(|| hdr.get("ScaleFactor"))
            .or_else(|| hdr.get("Time"))
            .and_then(json_scalar_f64)
            .filter(|a| a.is_finite() && *a > 0.0)
        {
            units.scale_factor_a = a;
        } else if let Some(z) = explicit_redshift.filter(|z| z.is_finite() && *z >= 0.0) {
            units.scale_factor_a = 1.0 / (1.0 + z);
        }
        explicit_redshift
            .unwrap_or_else(|| (1.0 / units.scale_factor_a.max(1e-4) - 1.0).max(0.0))
    } else {
        units.scale_factor_a = 1.0;
        explicit_redshift.unwrap_or(0.0)
    };

    let part0 = val
        .get("PartType0")
        .and_then(|v| v.as_object())
        .ok_or_else(|| {
            UniversalImportError::InvalidFormat("Missing PartType0 object in simulation payload".into())
        })?;

    let mut columns = BTreeMap::new();
    let mut column_units = BTreeMap::new();
    let mut column_dtypes = BTreeMap::new();
    let mut total_cells: usize = 0;

    for (key, arr_val) in part0 {
        let Some(arr) = arr_val.as_array() else {
            continue;
        };
        if arr.is_empty() {
            continue;
        }
        // Check if 2D vector dataset (e.g. Coordinates = [[x,y,z], ...])
        if arr[0].is_array() {
            let new_cols = columns.len().checked_add(3).ok_or_else(|| {
                UniversalImportError::InvalidFormat("JSON PartType0 column count overflow".into())
            })?;
            if new_cols > MAX_TEXT_TABLE_COLUMNS {
                return Err(UniversalImportError::InvalidFormat(format!(
                    "JSON PartType0 column count {new_cols} exceeds maximum allowed ({MAX_TEXT_TABLE_COLUMNS})"
                )));
            }
            let added_cells = arr.len().checked_mul(3).ok_or_else(|| {
                UniversalImportError::InvalidFormat("JSON PartType0 cell count overflow".into())
            })?;
            total_cells = total_cells.checked_add(added_cells).ok_or_else(|| {
                UniversalImportError::InvalidFormat("JSON PartType0 cell count overflow".into())
            })?;
            if total_cells > MAX_TEXT_TABLE_CELLS {
                return Err(UniversalImportError::InvalidFormat(format!(
                    "JSON PartType0 cell count exceeds maximum allowed ({MAX_TEXT_TABLE_CELLS})"
                )));
            }
            let mut c0 = Vec::with_capacity(arr.len());
            let mut c1 = Vec::with_capacity(arr.len());
            let mut c2 = Vec::with_capacity(arr.len());
            for row in arr {
                let elems = row.as_array();
                c0.push(elems.and_then(|e| e.first()).and_then(|x| x.as_f64()).unwrap_or(f64::NAN));
                c1.push(elems.and_then(|e| e.get(1)).and_then(|x| x.as_f64()).unwrap_or(f64::NAN));
                c2.push(elems.and_then(|e| e.get(2)).and_then(|x| x.as_f64()).unwrap_or(f64::NAN));
            }
            let prefix = format!("PartType0/{key}");
            for (suffix, vec_data) in [("x", c0), ("y", c1), ("z", c2)] {
                let cname = format!("{prefix}[{suffix}]");
                column_dtypes.insert(cname.clone(), "float32".into());
                columns.insert(cname, vec_data);
            }
        } else {
            let new_cols = columns.len().checked_add(1).ok_or_else(|| {
                UniversalImportError::InvalidFormat("JSON PartType0 column count overflow".into())
            })?;
            if new_cols > MAX_TEXT_TABLE_COLUMNS {
                return Err(UniversalImportError::InvalidFormat(format!(
                    "JSON PartType0 column count {new_cols} exceeds maximum allowed ({MAX_TEXT_TABLE_COLUMNS})"
                )));
            }
            total_cells = total_cells.checked_add(arr.len()).ok_or_else(|| {
                UniversalImportError::InvalidFormat("JSON PartType0 cell count overflow".into())
            })?;
            if total_cells > MAX_TEXT_TABLE_CELLS {
                return Err(UniversalImportError::InvalidFormat(format!(
                    "JSON PartType0 cell count exceeds maximum allowed ({MAX_TEXT_TABLE_CELLS})"
                )));
            }
            let vec_data: Vec<f64> = arr
                .iter()
                .map(|x| x.as_f64().unwrap_or(f64::NAN))
                .collect();
            let cname = format!("PartType0/{key}");
            column_dtypes.insert(cname.clone(), "float32".into());
            columns.insert(cname, vec_data);
        }
    }

    if columns.is_empty() {
        return Err(UniversalImportError::EmptyDataset);
    }

    // Populate unit hints for UI clarity
    for k in columns.keys() {
        let kl = k.to_ascii_lowercase();
        if kl.contains("coordinates") || kl.contains("smoothinglength") {
            let unit_hint = if is_swift {
                if comoving { "Mpc (comoving)" } else { "Mpc" }
            } else if comoving {
                "ckpc/h"
            } else {
                "kpc"
            };
            column_units.insert(k.clone(), unit_hint.into());
        } else if kl.contains("velocities") {
            column_units.insert(k.clone(), "km/s".into());
        } else if kl.contains("densit") {
            column_units.insert(k.clone(), "code_density".into());
        } else if kl.contains("internalenerg") {
            column_units.insert(k.clone(), "(km/s)^2".into());
        } else if kl.contains("temperature") {
            column_units.insert(k.clone(), "K".into());
        } else if kl.contains("metal") {
            column_units.insert(k.clone(), "mass_fraction".into());
        } else if kl.contains("mass") {
            column_units.insert(
                k.clone(),
                if is_swift || !comoving { "1e10 Msun".into() } else { "1e10 Msun/h".into() },
            );
        } else if kl.contains("magnetic") {
            let b_hint = match units.bfield_unit {
                BFieldUnit::MicroGauss => "uG",
                BFieldUnit::Gauss => "G",
                BFieldUnit::CodeUnit => "code_bfield",
            };
            column_units.insert(k.clone(), b_hint.into());
        } else if kl.contains("starformation") {
            column_units.insert(k.clone(), if is_swift { "U_M / U_t" } else { "Msun/yr" }.into());
        }
    }

    let col_names: Vec<String> = columns.keys().cloned().collect();
    align_thermal_unit_to_mapping(&mut units, &suggest_schema_mapping(&col_names));

    let box_hint = hdr
        .get("BoxSize")
        .and_then(json_box_f64)
        .map(|b| units.length_to_kpc(b))
        .filter(|b| b.is_finite() && *b > 0.0);

    let dataset_name = val
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or(name)
        .to_string();

    let summary_note = if comoving {
        format!(
            "Converted {} comoving units (a = {:.4}, h = {:.4}) with gamma = {:.3}, mu = {:.3}.",
            format.display_name(),
            units.scale_factor_a,
            units.hubble_h,
            units.gamma,
            units.mu
        )
    } else {
        format!(
            "Converted {} physical (non-comoving) units with gamma = {:.3}, mu = {:.3}.",
            format.display_name(),
            units.gamma,
            units.mu
        )
    };
    notes.insert(0, summary_note);

    Ok(ParsedRawDataset {
        dataset_name,
        detection: FormatDetectionResult {
            format,
            format_id: format.id().into(),
            display_name: format.display_name().into(),
            confidence: 0.99,
            evidence: vec![
                format!("Parsed {} PartType0 schema ({} columns)", format.display_name(), columns.len()),
                format!(
                    "Cosmology: comoving={comoving}, z={redshift:.3}, a={:.4}, h={:.4}, U_L={:.3e} cm, U_M={:.3e} g",
                    units.scale_factor_a, units.hubble_h, units.unit_length_cm, units.unit_mass_g
                ),
            ],
            byte_order: None,
            delimiter: None,
        },
        columns,
        column_units,
        column_dtypes,
        redshift,
        box_size_kpc_hint: box_hint,
        rvir_kpc_hint: box_hint.map(|b| b * 0.42),
        periodic_hint: box_hint.is_some_and(|b| b.is_finite() && b > 0.0),
        num_dm_particles: hdr
            .get("NumPart_DM")
            .and_then(|v| v.as_u64())
            .and_then(|n| usize::try_from(n).ok())
            .unwrap_or(0),
        num_star_particles: hdr
            .get("NumPart_Stars")
            .and_then(|v| v.as_u64())
            .and_then(|n| usize::try_from(n).ok())
            .unwrap_or(0),
        stars: None,
        native_snapshot: None,
        inferred_units: units,
        units_locked: false,
        notes,
    })
}

/// Detect a legacy Gadget-2 Type-1 or Type-2 Fortran unformatted binary snapshot.
/// Returns `Some((is_big_endian, is_type2))` or `None`.
fn detect_gadget2_binary(bytes: &[u8]) -> Option<(bool, bool)> {
    // Type-1: 256-byte header block directly at offset 0 with matching LE/BE markers.
    if bytes.len() >= 264 {
        let le_lead = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
        let le_trail = u32::from_le_bytes([bytes[260], bytes[261], bytes[262], bytes[263]]);
        if le_lead == 256 && le_trail == 256 {
            return Some((false, false));
        }
        let be_lead = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
        let be_trail = u32::from_be_bytes([bytes[260], bytes[261], bytes[262], bytes[263]]);
        if be_lead == 256 && be_trail == 256 {
            return Some((true, false));
        }
    }
    // Type-2: 8-byte label block [u32(8), 4-char "HEAD", u32 next_size, u32(8)] followed by 256-byte header.
    if bytes.len() >= 280 && bytes[4..8].eq_ignore_ascii_case(b"HEAD") {
        let le_tag_lead = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
        let le_tag_trail = u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]);
        let le_hdr_lead = u32::from_le_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let le_hdr_trail = u32::from_le_bytes([bytes[276], bytes[277], bytes[278], bytes[279]]);
        if le_tag_lead == 8 && le_tag_trail == 8 && le_hdr_lead == 256 && le_hdr_trail == 256 {
            return Some((false, true));
        }
        let be_tag_lead = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
        let be_tag_trail = u32::from_be_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]);
        let be_hdr_lead = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let be_hdr_trail = u32::from_be_bytes([bytes[276], bytes[277], bytes[278], bytes[279]]);
        if be_tag_lead == 8 && be_tag_trail == 8 && be_hdr_lead == 256 && be_hdr_trail == 256 {
            return Some((true, true));
        }
    }
    None
}

/// Detect a legacy Gadget-2 Type-1 or Type-2 Fortran unformatted binary snapshot.
/// Returns `Some(true)` for big-endian, `Some(false)` for little-endian, or `None`.
pub fn is_gadget2_fortran_binary(bytes: &[u8]) -> Option<bool> {
    detect_gadget2_binary(bytes).map(|(is_be, _)| is_be)
}

/// Parse a legacy Gadget-2 Type-1 or Type-2 Fortran unformatted binary snapshot (`.snap` / extensionless)
/// containing a 256-byte header followed by POS, VEL, ID, optional MASS, U, and optional
/// RHO / NE / NH / HSML / SFR / AGE / Z / BFLD gas blocks (little-endian or big-endian, f32 or f64).
pub fn parse_gadget2_binary(
    bytes: &[u8],
    name: &str,
) -> Result<ParsedRawDataset, UniversalImportError> {
    let (is_be, is_type2) = detect_gadget2_binary(bytes).ok_or_else(|| {
        UniversalImportError::InvalidFormat(
            "Invalid Gadget-2 binary: missing 256-byte Fortran header block markers".into(),
        )
    })?;
    let bo = if is_be { "big_endian" } else { "little_endian" };
    let fmt_tag = if is_type2 { "Type-2" } else { "Type-1" };

    let read_u32 = |buf: &[u8], off: usize| -> u32 {
        let arr = [buf[off], buf[off + 1], buf[off + 2], buf[off + 3]];
        if is_be { u32::from_be_bytes(arr) } else { u32::from_le_bytes(arr) }
    };
    let read_i32 = |buf: &[u8], off: usize| -> i32 {
        let arr = [buf[off], buf[off + 1], buf[off + 2], buf[off + 3]];
        if is_be { i32::from_be_bytes(arr) } else { i32::from_le_bytes(arr) }
    };
    let read_f32 = |buf: &[u8], off: usize| -> f32 {
        let arr = [buf[off], buf[off + 1], buf[off + 2], buf[off + 3]];
        if is_be { f32::from_be_bytes(arr) } else { f32::from_le_bytes(arr) }
    };
    let read_f64 = |buf: &[u8], off: usize| -> f64 {
        let arr = [
            buf[off],
            buf[off + 1],
            buf[off + 2],
            buf[off + 3],
            buf[off + 4],
            buf[off + 5],
            buf[off + 6],
            buf[off + 7],
        ];
        if is_be { f64::from_be_bytes(arr) } else { f64::from_le_bytes(arr) }
    };

    let read_record = |pos: &mut usize, label: &str| -> Result<&[u8], UniversalImportError> {
        let min_end = pos.checked_add(8).ok_or_else(|| {
            UniversalImportError::InvalidFormat(format!("Gadget-2 {label} cursor overflow"))
        })?;
        if min_end > bytes.len() {
            return Err(UniversalImportError::InvalidFormat(format!(
                "Truncated Gadget-2 binary before {label} block"
            )));
        }
        let rec_len = read_u32(bytes, *pos) as usize;
        let payload_start = *pos + 4;
        let payload_end = payload_start.checked_add(rec_len).ok_or_else(|| {
            UniversalImportError::InvalidFormat(format!("Gadget-2 {label} block length overflow"))
        })?;
        let trail_end = payload_end.checked_add(4).ok_or_else(|| {
            UniversalImportError::InvalidFormat(format!("Gadget-2 {label} block length overflow"))
        })?;
        if trail_end > bytes.len() {
            return Err(UniversalImportError::InvalidFormat(format!(
                "Truncated Gadget-2 binary inside {label} block (expected {rec_len} bytes)"
            )));
        }
        let trail_len = read_u32(bytes, payload_end) as usize;
        if trail_len != rec_len {
            return Err(UniversalImportError::InvalidFormat(format!(
                "Mismatched Fortran record markers around Gadget-2 {label} block ({rec_len} vs {trail_len})"
            )));
        }
        *pos = trail_end;
        Ok(&bytes[payload_start..payload_end])
    };

    let read_floats = |buf: &[u8], expected_count: usize, label: &str| -> Result<(Vec<f64>, &'static str), UniversalImportError> {
        let bytes_f32 = expected_count.checked_mul(4);
        let bytes_f64 = expected_count.checked_mul(8);
        if bytes_f32 == Some(buf.len()) {
            let mut out = Vec::with_capacity(expected_count);
            for i in 0..expected_count {
                out.push(read_f32(buf, i * 4) as f64);
            }
            Ok((out, "float32"))
        } else if bytes_f64 == Some(buf.len()) {
            let mut out = Vec::with_capacity(expected_count);
            for i in 0..expected_count {
                out.push(read_f64(buf, i * 8));
            }
            Ok((out, "float64"))
        } else {
            Err(UniversalImportError::InvalidFormat(format!(
                "Unexpected Gadget-2 {label} block size: {} bytes for {expected_count} floats",
                buf.len()
            )))
        }
    };

    let parse_z_block = |buf: &[u8], n_gas: usize, n_stars: usize, flag_metals: i32| -> Result<(Vec<f64>, &'static str), UniversalImportError> {
        let n_z_particles = n_gas.checked_add(n_stars).ok_or_else(|| {
            UniversalImportError::InvalidFormat("Gadget-2 Z particle count overflow".into())
        })?;
        let n_cols = flag_metals.max(1) as usize;
        let matches_count = |count: Option<usize>| -> bool {
            let Some(c) = count else { return false };
            c.checked_mul(4) == Some(buf.len()) || c.checked_mul(8) == Some(buf.len())
        };
        let z_all_cols = n_z_particles.checked_mul(n_cols);
        let z_gas_cols = n_gas.checked_mul(n_cols);
        if n_cols > 1 && matches_count(z_all_cols) {
            let total = z_all_cols.ok_or_else(|| {
                UniversalImportError::InvalidFormat("Gadget-2 Z block count overflow".into())
            })?;
            let (vals, dt) = read_floats(buf, total, "Z")?;
            Ok(((0..n_gas).map(|i| vals[i * n_cols]).collect(), dt))
        } else if matches_count(Some(n_z_particles)) {
            let (vals, dt) = read_floats(buf, n_z_particles, "Z")?;
            let slice = vals.get(..n_gas).ok_or_else(|| {
                UniversalImportError::InvalidFormat("Gadget-2 Z block shorter than n_gas".into())
            })?;
            Ok((slice.to_vec(), dt))
        } else if n_cols > 1 && matches_count(z_gas_cols) {
            let total = z_gas_cols.ok_or_else(|| {
                UniversalImportError::InvalidFormat("Gadget-2 Z block count overflow".into())
            })?;
            let (vals, dt) = read_floats(buf, total, "Z")?;
            Ok(((0..n_gas).map(|i| vals[i * n_cols]).collect(), dt))
        } else {
            read_floats(buf, n_gas, "Z")
        }
    };

    let mut pos = 0usize;
    if is_type2 {
        let tag_rec = read_record(&mut pos, "HEAD tag")?;
        if tag_rec.len() != 8 || !tag_rec[0..4].eq_ignore_ascii_case(b"HEAD") {
            return Err(UniversalImportError::InvalidFormat(
                "Invalid Gadget-2 Type-2 binary: expected 8-byte HEAD label record".into(),
            ));
        }
    }
    let hdr = read_record(&mut pos, "HEADER")?;
    if hdr.len() != 256 {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Gadget-2 header block must be 256 bytes, got {}",
            hdr.len()
        )));
    }

    let mut npart = [0u32; 6];
    for (i, slot) in npart.iter_mut().enumerate() {
        *slot = read_u32(hdr, i * 4);
    }
    let mut mass_table = [0.0f64; 6];
    for (i, slot) in mass_table.iter_mut().enumerate() {
        *slot = read_f64(hdr, 24 + i * 8);
    }
    let time = read_f64(hdr, 72);
    let hdr_redshift = read_f64(hdr, 80);
    let flag_sfr = read_i32(hdr, 88);
    let mut npart_total_lo = [0u32; 6];
    for (i, slot) in npart_total_lo.iter_mut().enumerate() {
        *slot = read_u32(hdr, 96 + i * 4);
    }
    let flag_cooling = read_i32(hdr, 120);
    let num_files = read_i32(hdr, 124);
    let box_size = read_f64(hdr, 128);
    let omega0 = read_f64(hdr, 136);
    let omega_lambda = read_f64(hdr, 144);
    let hubble_param = read_f64(hdr, 152);
    let flag_stellarage = read_i32(hdr, 160);
    let flag_metals = read_i32(hdr, 164);
    let mut npart_total_hw = [0u32; 6];
    for (i, slot) in npart_total_hw.iter_mut().enumerate() {
        *slot = read_u32(hdr, 168 + i * 4);
    }
    let flag_entropy_instead_u = read_i32(hdr, 192);

    let mut npart_total = [0u64; 6];
    for i in 0..6 {
        npart_total[i] = ((npart_total_hw[i] as u64) << 32) | (npart_total_lo[i] as u64);
    }

    let n_gas = npart[0] as usize;
    if n_gas == 0 {
        return Err(UniversalImportError::InvalidFormat(
            "Gadget-2 binary snapshot contains 0 PartType0 gas particles".into(),
        ));
    }
    let n_stars = npart[4] as usize;
    let n_tot: usize = npart
        .iter()
        .try_fold(0usize, |acc, &c| acc.checked_add(c as usize))
        .ok_or_else(|| UniversalImportError::InvalidFormat("Gadget-2 particle count overflow".into()))?;
    if n_tot > 50_000_000 {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Gadget-2 particle count {n_tot} exceeds in-memory binary limit"
        )));
    }

    let mut n_var_mass = 0usize;
    for t in 0..6 {
        if npart[t] > 0 {
            if !mass_table[t].is_finite() || mass_table[t] < 0.0 {
                return Err(UniversalImportError::InvalidFormat(format!(
                    "Gadget-2 header mass_table[{t}] must be finite and non-negative, got {}",
                    mass_table[t]
                )));
            }
            if mass_table[t] == 0.0 {
                n_var_mass = n_var_mass.checked_add(npart[t] as usize).ok_or_else(|| {
                    UniversalImportError::InvalidFormat(
                        "Gadget-2 variable-mass particle count overflow".into(),
                    )
                })?;
            }
        }
    }

    let (
        pos_vals,
        pos_dtype,
        vel_vals,
        vel_dtype,
        gas_masses,
        mass_dtype,
        mut gas_u,
        u_dtype,
        gas_rho,
        gas_ne,
        gas_nh,
        gas_hsml,
        gas_sfr,
        gas_metals,
        gas_bfield,
    ) = if is_type2 {
        let mut pos_opt: Option<(Vec<f64>, &'static str)> = None;
        let mut vel_opt: Option<(Vec<f64>, &'static str)> = None;
        let mut has_id = false;
        let mut mass_opt: Option<(Vec<f64>, &'static str)> = None;
        let mut u_opt: Option<(Vec<f64>, &'static str)> = None;
        let mut rho_opt: Option<(Vec<f64>, &'static str)> = None;
        let mut ne_opt: Option<(Vec<f64>, &'static str)> = None;
        let mut nh_opt: Option<(Vec<f64>, &'static str)> = None;
        let mut hsml_opt: Option<(Vec<f64>, &'static str)> = None;
        let mut sfr_opt: Option<(Vec<f64>, &'static str)> = None;
        let mut z_opt: Option<(Vec<f64>, &'static str)> = None;
        let mut b_opt: Option<(Vec<f64>, &'static str)> = None;

        while pos < bytes.len() {
            let tag_rec = read_record(&mut pos, "TAG")?;
            if tag_rec.len() != 8 {
                return Err(UniversalImportError::InvalidFormat(format!(
                    "Invalid Gadget-2 Type-2 tag record length: expected 8 bytes, got {}",
                    tag_rec.len()
                )));
            }
            let tag_str = String::from_utf8_lossy(&tag_rec[0..4])
                .trim()
                .to_ascii_uppercase();
            let rec = read_record(&mut pos, &tag_str)?;
            match tag_str.as_str() {
                "POS" => pos_opt = Some(read_floats(rec, n_tot * 3, "POS")?),
                "VEL" => vel_opt = Some(read_floats(rec, n_tot * 3, "VEL")?),
                "ID" => {
                    if n_tot.checked_mul(4) != Some(rec.len())
                        && n_tot.checked_mul(8) != Some(rec.len())
                    {
                        return Err(UniversalImportError::InvalidFormat(format!(
                            "Unexpected Gadget-2 ID block size: {} bytes for {n_tot} particles",
                            rec.len()
                        )));
                    }
                    has_id = true;
                }
                "MASS" if n_var_mass > 0 => {
                    let (mass_vals, dt) = read_floats(rec, n_var_mass, "MASS")?;
                    let gm = if mass_table[0] > 0.0 {
                        vec![mass_table[0]; n_gas]
                    } else {
                        mass_vals
                            .get(..n_gas)
                            .ok_or_else(|| {
                                UniversalImportError::InvalidFormat(
                                    "Gadget-2 MASS block shorter than PartType0 gas count".into(),
                                )
                            })?
                            .to_vec()
                    };
                    mass_opt = Some((gm, dt));
                }
                "U" => u_opt = Some(read_floats(rec, n_gas, "U")?),
                "RHO" => rho_opt = Some(read_floats(rec, n_gas, "RHO")?),
                "NE" => ne_opt = Some(read_floats(rec, n_gas, "NE")?),
                "NH" => nh_opt = Some(read_floats(rec, n_gas, "NH")?),
                "HSML" => hsml_opt = Some(read_floats(rec, n_gas, "HSML")?),
                "SFR" => sfr_opt = Some(read_floats(rec, n_gas, "SFR")?),
                "Z" => z_opt = Some(parse_z_block(rec, n_gas, n_stars, flag_metals)?),
                "BFLD" | "MGFL"
                    if n_gas.checked_mul(12) == Some(rec.len())
                        || n_gas.checked_mul(24) == Some(rec.len()) =>
                {
                    b_opt = Some(read_floats(rec, n_gas * 3, "BFLD")?);
                }
                _ => {}
            }
        }
        let (pv, pdt) = pos_opt.ok_or_else(|| {
            UniversalImportError::InvalidFormat("Gadget-2 Type-2 binary missing POS block".into())
        })?;
        let (vv, vdt) = vel_opt.ok_or_else(|| {
            UniversalImportError::InvalidFormat("Gadget-2 Type-2 binary missing VEL block".into())
        })?;
        if !has_id {
            return Err(UniversalImportError::InvalidFormat(
                "Gadget-2 Type-2 binary missing ID block".into(),
            ));
        }
        let (gm, mdt) = if n_var_mass > 0 {
            mass_opt.ok_or_else(|| {
                UniversalImportError::InvalidFormat("Gadget-2 Type-2 binary missing MASS block".into())
            })?
        } else {
            (vec![mass_table[0]; n_gas], "float64")
        };
        let (gu, udt) = u_opt.ok_or_else(|| {
            UniversalImportError::InvalidFormat("Gadget-2 Type-2 binary missing U block".into())
        })?;
        (
            pv, pdt, vv, vdt, gm, mdt, gu, udt, rho_opt, ne_opt, nh_opt, hsml_opt, sfr_opt, z_opt,
            b_opt,
        )
    } else {
        // Type-1 sequential blocks: POS, VEL, ID, optional MASS, U, optional RHO, NE/NH, HSML, SFR, AGE, Z
        let pos_rec = read_record(&mut pos, "POS")?;
        let (pos_vals, pos_dtype) = read_floats(pos_rec, n_tot * 3, "POS")?;
        let vel_rec = read_record(&mut pos, "VEL")?;
        let (vel_vals, vel_dtype) = read_floats(vel_rec, n_tot * 3, "VEL")?;
        let id_rec = read_record(&mut pos, "ID")?;
        if n_tot.checked_mul(4) != Some(id_rec.len()) && n_tot.checked_mul(8) != Some(id_rec.len()) {
            return Err(UniversalImportError::InvalidFormat(format!(
                "Unexpected Gadget-2 ID block size: {} bytes for {n_tot} particles",
                id_rec.len()
            )));
        }
        let (gas_masses, mass_dtype) = if n_var_mass > 0 {
            let mass_rec = read_record(&mut pos, "MASS")?;
            let (mass_vals, dt) = read_floats(mass_rec, n_var_mass, "MASS")?;
            let gm = if mass_table[0] > 0.0 {
                vec![mass_table[0]; n_gas]
            } else {
                mass_vals
                    .get(..n_gas)
                    .ok_or_else(|| {
                        UniversalImportError::InvalidFormat(
                            "Gadget-2 MASS block shorter than PartType0 gas count".into(),
                        )
                    })?
                    .to_vec()
            };
            (gm, dt)
        } else {
            (vec![mass_table[0]; n_gas], "float64")
        };
        let u_rec = read_record(&mut pos, "U")?;
        let (gas_u, u_dtype) = read_floats(u_rec, n_gas, "U")?;

        let gas_rho = if pos < bytes.len() {
            let rec = read_record(&mut pos, "RHO")?;
            Some(read_floats(rec, n_gas, "RHO")?)
        } else {
            None
        };
        let (gas_ne, gas_nh) = if flag_cooling != 0 && pos < bytes.len() {
            let ne_rec = read_record(&mut pos, "NE")?;
            let ne = Some(read_floats(ne_rec, n_gas, "NE")?);
            let nh = if pos < bytes.len() {
                let nh_rec = read_record(&mut pos, "NH")?;
                Some(read_floats(nh_rec, n_gas, "NH")?)
            } else {
                None
            };
            (ne, nh)
        } else {
            (None, None)
        };
        let gas_hsml = if pos < bytes.len() {
            let rec = read_record(&mut pos, "HSML")?;
            Some(read_floats(rec, n_gas, "HSML")?)
        } else {
            None
        };
        let gas_sfr = if flag_sfr != 0 && pos < bytes.len() {
            let rec = read_record(&mut pos, "SFR")?;
            Some(read_floats(rec, n_gas, "SFR")?)
        } else {
            None
        };
        if flag_stellarage != 0 && n_stars > 0 && pos < bytes.len() {
            let _age_rec = read_record(&mut pos, "AGE")?;
        }
        let gas_metals = if flag_metals != 0 && pos < bytes.len() {
            let z_rec = read_record(&mut pos, "Z")?;
            Some(parse_z_block(z_rec, n_gas, n_stars, flag_metals)?)
        } else {
            None
        };
        (
            pos_vals,
            pos_dtype,
            vel_vals,
            vel_dtype,
            gas_masses,
            mass_dtype,
            gas_u,
            u_dtype,
            gas_rho,
            gas_ne,
            gas_nh,
            gas_hsml,
            gas_sfr,
            gas_metals,
            None,
        )
    };

    let comoving = (omega0.is_finite() && omega0 > 0.0)
        || (omega_lambda.is_finite() && omega_lambda > 0.0)
        || (hdr_redshift.is_finite() && hdr_redshift > 0.0);
    let mut units = UnitConversionSpec::from_preset(UnitPreset::Gadget4);
    units.comoving_a_scaling = comoving;
    units.little_h_scaling = comoving;
    if hubble_param.is_finite() && hubble_param > 0.0 {
        units.hubble_h = hubble_param;
    }
    let redshift = if comoving {
        if time.is_finite() && time > 0.0 && time <= 1.0001 {
            units.scale_factor_a = time;
        } else if hdr_redshift.is_finite() && hdr_redshift >= 0.0 {
            units.scale_factor_a = 1.0 / (1.0 + hdr_redshift);
        }
        if hdr_redshift.is_finite() && hdr_redshift >= 0.0 {
            hdr_redshift
        } else {
            (1.0 / units.scale_factor_a.max(1e-4) - 1.0).max(0.0)
        }
    } else {
        units.scale_factor_a = 1.0;
        if hdr_redshift.is_finite() && hdr_redshift >= 0.0 { hdr_redshift } else { 0.0 }
    };
    units.cosmology = if comoving && hubble_param.is_finite() && hubble_param > 0.0 && omega0.is_finite() && omega0 > 0.0 && omega_lambda.is_finite() {
        crate::cosmology::FlatLcdmCosmology::from_header(hubble_param, omega0, omega_lambda)
    } else {
        None
    };

    let mut notes = vec![format!(
        "Decoded legacy Gadget-2 {fmt_tag} Fortran binary ({bo}, {n_gas} PartType0 gas particles)."
    )];

    if flag_entropy_instead_u != 0 {
        let Some((ref rho_vals, _)) = gas_rho else {
            return Err(UniversalImportError::InvalidFormat(
                "Gadget-2 binary sets flag_entropy_instead_u != 0 but is missing the RHO density block required to convert entropy A to internal energy u".into(),
            ));
        };
        let a3 = if comoving {
            let a = units.safe_a();
            a * a * a
        } else {
            1.0
        };
        for (u_slot, &rho_val) in gas_u.iter_mut().zip(rho_vals.iter()) {
            if !rho_val.is_finite() || rho_val < 0.0 || !u_slot.is_finite() {
                *u_slot = f64::NAN;
                continue;
            }
            let rho_phys_code = rho_val / a3;
            *u_slot = *u_slot * rho_phys_code.powf(DEFAULT_GAMMA - 1.0) / (DEFAULT_GAMMA - 1.0);
        }
        notes.push(format!(
            "Converted Gadget-2 entropic function A to specific internal energy u (flag_entropy_instead_u={flag_entropy_instead_u})."
        ));
    }

    let incomplete_shard = num_files > 1
        || (0..6).any(|t| (npart[t] as u64) < npart_total[t] && npart_total[t] > 0);
    if incomplete_shard {
        notes.push(format!(
            "Warning: Gadget-2 binary header specifies num_files={num_files} (PartType0 has {n_gas} of {} total gas particles); only this single shard was loaded from bytes.",
            npart_total[0].max(n_gas as u64)
        ));
    }

    let mut x = Vec::with_capacity(n_gas);
    let mut y = Vec::with_capacity(n_gas);
    let mut z = Vec::with_capacity(n_gas);
    let mut vx = Vec::with_capacity(n_gas);
    let mut vy = Vec::with_capacity(n_gas);
    let mut vz = Vec::with_capacity(n_gas);
    for i in 0..n_gas {
        x.push(pos_vals[i * 3]);
        y.push(pos_vals[i * 3 + 1]);
        z.push(pos_vals[i * 3 + 2]);
        vx.push(vel_vals[i * 3]);
        vy.push(vel_vals[i * 3 + 1]);
        vz.push(vel_vals[i * 3 + 2]);
    }

    let mut columns = BTreeMap::new();
    let mut column_units = BTreeMap::new();
    let mut column_dtypes = BTreeMap::new();
    let len_unit_hint = if comoving { "ckpc/h" } else { "kpc" };
    let mass_unit_hint = if comoving { "1e10 Msun/h" } else { "1e10 Msun" };

    for (cname, vec_data, unit_str, dtype_str) in [
        ("PartType0/Coordinates[x]", x, len_unit_hint, pos_dtype),
        ("PartType0/Coordinates[y]", y, len_unit_hint, pos_dtype),
        ("PartType0/Coordinates[z]", z, len_unit_hint, pos_dtype),
        ("PartType0/Velocities[x]", vx, "km/s", vel_dtype),
        ("PartType0/Velocities[y]", vy, "km/s", vel_dtype),
        ("PartType0/Velocities[z]", vz, "km/s", vel_dtype),
        ("PartType0/Masses", gas_masses, mass_unit_hint, mass_dtype),
        ("PartType0/InternalEnergy", gas_u, "(km/s)^2", u_dtype),
    ] {
        columns.insert(cname.into(), vec_data);
        column_units.insert(cname.into(), unit_str.into());
        column_dtypes.insert(cname.into(), dtype_str.into());
    }
    if let Some((rho, dt)) = gas_rho {
        columns.insert("PartType0/Density".into(), rho);
        column_units.insert("PartType0/Density".into(), "code_density".into());
        column_dtypes.insert("PartType0/Density".into(), dt.into());
    }
    if let Some((ne, dt)) = gas_ne {
        columns.insert("PartType0/ElectronAbundance".into(), ne);
        column_units.insert("PartType0/ElectronAbundance".into(), "dimensionless".into());
        column_dtypes.insert("PartType0/ElectronAbundance".into(), dt.into());
    }
    if let Some((nh, dt)) = gas_nh {
        columns.insert("PartType0/NeutralHydrogenAbundance".into(), nh);
        column_units.insert("PartType0/NeutralHydrogenAbundance".into(), "dimensionless".into());
        column_dtypes.insert("PartType0/NeutralHydrogenAbundance".into(), dt.into());
    }
    if let Some((hsml, dt)) = gas_hsml {
        columns.insert("PartType0/SmoothingLength".into(), hsml);
        column_units.insert("PartType0/SmoothingLength".into(), len_unit_hint.into());
        column_dtypes.insert("PartType0/SmoothingLength".into(), dt.into());
    }
    if let Some((sfr, dt)) = gas_sfr {
        columns.insert("PartType0/StarFormationRate".into(), sfr);
        column_units.insert("PartType0/StarFormationRate".into(), "Msun/yr".into());
        column_dtypes.insert("PartType0/StarFormationRate".into(), dt.into());
    }
    if let Some((metals, dt)) = gas_metals {
        columns.insert("PartType0/Metallicity".into(), metals);
        column_units.insert("PartType0/Metallicity".into(), "mass_fraction".into());
        column_dtypes.insert("PartType0/Metallicity".into(), dt.into());
    }
    if let Some((bfield, dt)) = gas_bfield {
        let mut bx = Vec::with_capacity(n_gas);
        let mut by = Vec::with_capacity(n_gas);
        let mut bz = Vec::with_capacity(n_gas);
        for i in 0..n_gas {
            bx.push(bfield[i * 3]);
            by.push(bfield[i * 3 + 1]);
            bz.push(bfield[i * 3 + 2]);
        }
        for (cname, vec_data) in [
            ("PartType0/MagneticField[x]", bx),
            ("PartType0/MagneticField[y]", by),
            ("PartType0/MagneticField[z]", bz),
        ] {
            columns.insert(cname.into(), vec_data);
            column_units.insert(cname.into(), "code_bfield".into());
            column_dtypes.insert(cname.into(), dt.into());
        }
    }

    let box_hint = if box_size.is_finite() && box_size > 0.0 {
        Some(units.length_to_kpc(box_size))
    } else {
        None
    };

    Ok(ParsedRawDataset {
        dataset_name: name.to_string(),
        detection: FormatDetectionResult {
            format: DatasetFormat::Gadget4Arepo,
            format_id: DatasetFormat::Gadget4Arepo.id().into(),
            display_name: DatasetFormat::Gadget4Arepo.display_name().into(),
            confidence: 0.96,
            evidence: vec![
                format!("Gadget-2 {fmt_tag} Fortran binary ({bo}): {n_gas} gas, {} DM, {} stars", npart[1], npart[4]),
                format!("Header: comoving={comoving}, z={redshift:.3}, a={:.4}, h={:.4}", units.scale_factor_a, units.hubble_h),
            ],
            byte_order: Some(bo.into()),
            delimiter: None,
        },
        columns,
        column_units,
        column_dtypes,
        redshift,
        box_size_kpc_hint: box_hint,
        rvir_kpc_hint: box_hint.map(|b| b * 0.42),
        periodic_hint: box_hint.is_some(),
        num_dm_particles: npart[1] as usize,
        num_star_particles: n_stars,
        stars: None,
        native_snapshot: None,
        inferred_units: units,
        units_locked: false,
        notes,
    })
}

/// Parse generic CSV / TSV / IPAC / whitespace-delimited tabular text.
pub fn parse_delimited_table(
    text: &str,
    name: &str,
) -> Result<ParsedRawDataset, UniversalImportError> {
    let text = text.trim_start_matches('\u{feff}');
    let delim = detect_text_delimiter(text).unwrap_or(',');
    let (columns, column_units, column_dtypes) = parse_raw_delimited_columns(text, Some(delim))?;

    let mut units = UnitConversionSpec::from_preset(UnitPreset::AstroKpcMsunKms);
    apply_inferred_units_from_strings(&mut units, &column_units);

    Ok(ParsedRawDataset {
        dataset_name: name.to_string(),
        detection: FormatDetectionResult {
            format: DatasetFormat::TabularCsvTsv,
            format_id: DatasetFormat::TabularCsvTsv.id().into(),
            display_name: DatasetFormat::TabularCsvTsv.display_name().into(),
            confidence: 0.92,
            evidence: vec![format!(
                "Auto-detected tabular delimiter {:?} across {} columns",
                delim,
                columns.len()
            )],
            byte_order: None,
            delimiter: Some(delim.to_string()),
        },
        columns,
        column_units,
        column_dtypes,
        redshift: 0.0,
        box_size_kpc_hint: None,
        rvir_kpc_hint: None,
        periodic_hint: false,
        num_dm_particles: 0,
        num_star_particles: 0,
        stars: None,
        native_snapshot: None,
        inferred_units: units,
        units_locked: false,
        notes: vec![format!(
            "Parsed delimited table with delimiter {:?}.",
            delim
        )],
    })
}

type ParsedColumnsBundle = (
    BTreeMap<String, Vec<f64>>,
    BTreeMap<String, String>,
    BTreeMap<String, String>,
);

/// Low-level parser supporting CSV, TSV, semicolon, whitespace, and IPAC pipe-delimited headers.
fn parse_raw_delimited_columns(
    text: &str,
    explicit_delim: Option<char>,
) -> Result<ParsedColumnsBundle, UniversalImportError> {
    let text = text.trim_start_matches('\u{feff}');
    let lines: Vec<&str> = text
        .lines()
        .map(|l| l.trim_start_matches('\u{feff}').trim())
        .filter(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with('\\'))
        .collect();
    if lines.len() < 2 {
        return Err(UniversalImportError::EmptyDataset);
    }

    // IPAC pipe-header detection: |col1|col2| optionally followed by |double|double| and |kpc|K|
    if lines[0].starts_with('|') && lines[0].ends_with('|') {
        let headers: Vec<String> = lines[0]
            .trim_matches('|')
            .split('|')
            .map(|s| s.trim_start_matches('\u{feff}').trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        let mut start_row = 1usize;
        let mut col_units = BTreeMap::new();
        let mut col_dtypes = BTreeMap::new();
        while start_row < lines.len() && lines[start_row].starts_with('|') {
            let vals: Vec<&str> = lines[start_row]
                .trim_matches('|')
                .split('|')
                .map(str::trim)
                .collect();
            if start_row == 1 {
                for (h, v) in headers.iter().zip(vals.iter()) {
                    col_dtypes.insert(h.clone(), (*v).to_string());
                }
            } else if start_row == 2 {
                for (h, v) in headers.iter().zip(vals.iter()) {
                    if !v.is_empty() {
                        col_units.insert(h.clone(), (*v).to_string());
                    }
                }
            }
            start_row += 1;
        }
        let ncols = headers.len();
        if ncols == 0 {
            return Err(UniversalImportError::EmptyDataset);
        }
        if ncols > MAX_TEXT_TABLE_COLUMNS {
            return Err(UniversalImportError::InvalidFormat(format!(
                "IPAC table column count {ncols} exceeds maximum allowed ({MAX_TEXT_TABLE_COLUMNS})"
            )));
        }
        let row_cap = lines
            .len()
            .saturating_sub(start_row)
            .min((MAX_INITIAL_TABLE_PREALLOC_CELLS / ncols).max(1));
        let mut vecs: Vec<Vec<f64>> = (0..ncols).map(|_| Vec::with_capacity(row_cap)).collect();
        let mut total_cells: usize = 0;
        for row in &lines[start_row..] {
            let cells: Vec<&str> = row.split_whitespace().collect();
            if cells.len() < ncols {
                continue;
            }
            total_cells = total_cells.checked_add(ncols).ok_or_else(|| {
                UniversalImportError::InvalidFormat("IPAC table cell count overflow".into())
            })?;
            if total_cells > MAX_TEXT_TABLE_CELLS {
                return Err(UniversalImportError::InvalidFormat(format!(
                    "IPAC table cell count exceeds maximum allowed ({MAX_TEXT_TABLE_CELLS})"
                )));
            }
            for i in 0..ncols {
                vecs[i].push(cells[i].parse::<f64>().unwrap_or(f64::NAN));
            }
        }
        let mut columns = BTreeMap::new();
        for (i, h) in headers.into_iter().enumerate() {
            col_dtypes.entry(h.clone()).or_insert_with(|| "float64".into());
            columns.insert(h, std::mem::take(&mut vecs[i]));
        }
        if columns.values().next().is_none_or(Vec::is_empty) {
            return Err(UniversalImportError::EmptyDataset);
        }
        return Ok((columns, col_units, col_dtypes));
    }

    let delim = explicit_delim
        .or_else(|| detect_text_delimiter(text))
        .unwrap_or(',');

    let headers: Vec<String> = split_row(lines[0], delim)
        .into_iter()
        .map(|s| {
            s.trim_start_matches('\u{feff}')
                .trim()
                .trim_matches(['"', '\''])
                .to_string()
        })
        .filter(|s| !s.is_empty())
        .collect();
    if headers.is_empty() {
        return Err(UniversalImportError::InvalidFormat(
            "Header row contains no column names".into(),
        ));
    }

    let ncols = headers.len();
    if ncols > MAX_TEXT_TABLE_COLUMNS {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Delimited table column count {ncols} exceeds maximum allowed ({MAX_TEXT_TABLE_COLUMNS})"
        )));
    }
    let row_cap = lines
        .len()
        .saturating_sub(1)
        .min((MAX_INITIAL_TABLE_PREALLOC_CELLS / ncols).max(1));
    let mut vecs: Vec<Vec<f64>> = (0..ncols).map(|_| Vec::with_capacity(row_cap)).collect();
    let mut total_cells: usize = 0;
    for row in &lines[1..] {
        let cells = split_row(row, delim);
        if cells.len() < ncols {
            continue;
        }
        total_cells = total_cells.checked_add(ncols).ok_or_else(|| {
            UniversalImportError::InvalidFormat("Delimited table cell count overflow".into())
        })?;
        if total_cells > MAX_TEXT_TABLE_CELLS {
            return Err(UniversalImportError::InvalidFormat(format!(
                "Delimited table cell count exceeds maximum allowed ({MAX_TEXT_TABLE_CELLS})"
            )));
        }
        for i in 0..ncols {
            vecs[i].push(cells[i].trim().parse::<f64>().unwrap_or(f64::NAN));
        }
    }

    let mut columns = BTreeMap::new();
    let mut col_units = BTreeMap::new();
    let mut col_dtypes = BTreeMap::new();
    for (i, raw_hdr) in headers.into_iter().enumerate() {
        // Extract inline unit hints like "x [kpc]" or "x (kpc)"
        let (clean_name, unit_opt) = split_inline_unit(&raw_hdr);
        if let Some(u) = unit_opt {
            col_units.insert(clean_name.clone(), u);
        }
        col_dtypes.insert(clean_name.clone(), "float64".into());
        columns.insert(clean_name, std::mem::take(&mut vecs[i]));
    }

    if columns.values().next().is_none_or(Vec::is_empty) {
        return Err(UniversalImportError::EmptyDataset);
    }

    Ok((columns, col_units, col_dtypes))
}

fn split_inline_unit(hdr: &str) -> (String, Option<String>) {
    if let (Some(a), Some(b)) = (hdr.find('['), hdr.rfind(']')) {
        if b > a + 1 {
            let name = hdr[..a].trim().to_string();
            let unit = hdr[a + 1..b].trim().to_string();
            if !name.is_empty() {
                return (name, Some(unit));
            }
        }
    }
    if let (Some(a), Some(b)) = (hdr.find('('), hdr.rfind(')')) {
        if b > a + 1 {
            let name = hdr[..a].trim().to_string();
            let unit = hdr[a + 1..b].trim().to_string();
            if !name.is_empty() {
                return (name, Some(unit));
            }
        }
    }
    (hdr.to_string(), None)
}

/// Split a delimited record with RFC-4180 quote handling (`"..."` and `""` escapes).
fn split_row(line: &str, delim: char) -> Vec<String> {
    if delim == ' ' {
        let mut fields = Vec::new();
        let mut cur = String::new();
        let mut in_quotes = false;
        let mut chars = line.chars().peekable();
        while let Some(ch) = chars.next() {
            if in_quotes {
                if ch == '"' {
                    if chars.peek() == Some(&'"') {
                        chars.next();
                        cur.push('"');
                    } else {
                        in_quotes = false;
                    }
                } else {
                    cur.push(ch);
                }
            } else if ch == '"' && cur.is_empty() {
                in_quotes = true;
            } else if ch.is_whitespace() {
                if !cur.is_empty() {
                    fields.push(std::mem::take(&mut cur));
                }
            } else {
                cur.push(ch);
            }
        }
        if !cur.is_empty() {
            fields.push(cur);
        }
        return fields;
    }

    let mut fields = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    cur.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                cur.push(ch);
            }
        } else if ch == '"' && cur.trim().is_empty() {
            cur.clear();
            in_quotes = true;
        } else if ch == delim {
            fields.push(std::mem::take(&mut cur));
        } else {
            cur.push(ch);
        }
    }
    fields.push(cur);
    fields
}

fn detect_ecsv_delimiter(text: &str) -> char {
    let text = text.trim_start_matches('\u{feff}');
    for line in text.lines().take(20) {
        if let Some(rest) = line
            .trim_start_matches('\u{feff}')
            .trim()
            .strip_prefix("# delimiter:")
        {
            let d = rest.trim().trim_matches(['"', '\'']);
            if d == "\\t" || d == "\t" {
                return '\t';
            }
            if let Some(ch) = d.chars().next() {
                return ch;
            }
        }
    }
    detect_text_delimiter(text).unwrap_or(',')
}

fn detect_text_delimiter(text: &str) -> Option<char> {
    let text = text.trim_start_matches('\u{feff}');
    let sample_lines: Vec<&str> = text
        .lines()
        .map(|l| l.trim_start_matches('\u{feff}').trim())
        .filter(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with('\\'))
        .take(5)
        .collect();
    if sample_lines.len() < 2 {
        return None;
    }
    if sample_lines[0].starts_with('|') && sample_lines[0].ends_with('|') {
        return Some('|');
    }
    for cand in [',', '\t', ';'] {
        let c0 = split_row(sample_lines[0], cand).len();
        let c1 = split_row(sample_lines[1], cand).len();
        if c0 >= 2 && c0 == c1 {
            return Some(cand);
        }
    }
    let w0 = split_row(sample_lines[0], ' ').len();
    let w1 = split_row(sample_lines[1], ' ').len();
    if (w0 >= 3 && w1 >= 3) || (w0 == 2 && w1 == 2) {
        return Some(' ');
    }
    None
}

/// Infer physical unit choices in `UnitConversionSpec` from ECSV / IPAC / inline column unit strings.
pub fn apply_inferred_units_from_strings(
    units: &mut UnitConversionSpec,
    col_units: &BTreeMap<String, String>,
) {
    for (col_name, raw_unit) in col_units {
        let clean_col = col_name.trim_start_matches('\u{feff}');
        let u = raw_unit.trim().to_ascii_lowercase().replace(' ', "");
        let cl = clean_col.to_ascii_lowercase();
        let is_length_unit = matches!(
            u.as_str(),
            "mpc" | "megaparsec" | "kpc" | "kiloparsec" | "pc" | "parsec" | "cm"
        );
        if ((cl == "x" || cl == "y" || cl == "z") && is_length_unit)
            || cl.contains("pos")
            || cl.contains("coord")
            || cl.ends_with("_kpc")
            || cl.ends_with("_mpc")
            || ((cl.contains("hsml") || cl.contains("smooth")) && is_length_unit)
        {
            if u == "mpc" || u == "megaparsec" {
                units.length_unit = LengthUnit::Mpc;
            } else if u == "kpc" || u == "kiloparsec" {
                units.length_unit = LengthUnit::Kpc;
            } else if u == "pc" || u == "parsec" {
                units.length_unit = LengthUnit::Pc;
            } else if u == "cm" {
                units.length_unit = LengthUnit::Cm;
            }
        } else if cl.starts_with("vx")
            || cl.starts_with("vy")
            || cl.starts_with("vz")
            || cl.contains("vel")
        {
            if u.contains("cm/s")
                || u.contains("cms-1")
                || u.contains("cms**-1")
                || u.contains("cms^-1")
                || u.contains("cm*s**-1")
                || u.contains("cm*s^-1")
            {
                units.velocity_unit = VelocityUnit::CmPerS;
            } else if u.contains("km/s")
                || u.contains("kms-1")
                || u.contains("kms**-1")
                || u.contains("kms^-1")
                || u.contains("km*s**-1")
                || u.contains("km*s^-1")
            {
                units.velocity_unit = VelocityUnit::KmPerS;
            }
        } else if cl.contains("rho")
            || cl.contains("dens")
            || cl.contains("nh")
            || cl.contains("n_h")
        {
            let is_g_per_cm3 = u.starts_with("g/cm")
                || u.starts_with("g*cm")
                || u.starts_with("gcm**-3")
                || u.starts_with("gcm^-3")
                || u.starts_with("gcm-3")
                || u == "gram/cm**3"
                || u == "gram/cm^3"
                || u == "gram/cm3";
            let is_msun_per_kpc3 = (u.contains("msun") || u.contains("solmass") || u.contains("m_sun"))
                && (u.contains("/kpc") || u.contains("kpc**-3") || u.contains("kpc^-3") || u.contains("kpc-3"));
            if is_g_per_cm3 {
                units.density_unit = DensityUnit::GPerCm3;
            } else if is_msun_per_kpc3
                && (u.contains("1e10") || u.contains("10^10") || u.contains("10**10"))
            {
                units.density_unit = DensityUnit::Msun1e10PerKpc3;
            } else if is_msun_per_kpc3 {
                units.density_unit = DensityUnit::MsunPerKpc3;
            } else if u.contains("cm**-3")
                || u.contains("cm^-3")
                || u.contains("cm-3")
                || u == "1/cm3"
                || u == "1/cm**3"
                || u == "1/cm^3"
            {
                units.density_unit = DensityUnit::NhCm3;
            }
        } else if cl == "t"
            || cl == "t_k"
            || cl == "t_ev"
            || cl == "t_gas"
            || cl.contains("temp")
            || cl.starts_with("u_")
            || cl == "u"
            || cl.contains("internal")
        {
            if u == "k" || u == "kelvin" {
                units.thermal_unit = ThermalUnit::Kelvin;
            } else if u == "ev" {
                units.thermal_unit = ThermalUnit::ElectronVolt;
            } else if u.contains("erg/g")
                || u.contains("ergg**-1")
                || u.contains("ergg^-1")
                || u.contains("erg*g**-1")
                || u.contains("erg*g^-1")
                || u.contains("cm2/s2")
                || u.contains("cm**2/s**2")
                || u.contains("cm^2/s^2")
            {
                units.thermal_unit = ThermalUnit::SpecificInternalEnergyCgs;
            } else if u.contains("(km/s)^2")
                || u.contains("(km/s)**2")
                || u.contains("km**2/s**2")
                || u.contains("km^2/s^2")
                || u.contains("km2/s2")
                || u.contains("km**2s**-2")
                || u.contains("km^2s^-2")
            {
                units.thermal_unit = ThermalUnit::SpecificInternalEnergyKms2;
            }
        } else if cl.contains("mass") || cl == "m" {
            if u == "g" || u == "gram" {
                units.mass_unit = MassUnit::Gram;
            } else if u.contains("1e10") || u.contains("10^10") || u.contains("10**10") {
                units.mass_unit = MassUnit::Msun1e10;
            } else if u.contains("msun") || u.contains("solmass") || u.contains("m_sun") {
                units.mass_unit = MassUnit::Msun;
            }
        } else if clean_col == "Z" || cl.contains("metal") || cl == "z_sun" || cl == "z_solar" {
            if u.contains("zsun") || u.contains("z_sun") || u.contains("solar") {
                units.metallicity_unit = MetallicityUnit::ZSolar;
            } else if u.contains("dex") || u.contains("log") {
                units.metallicity_unit = MetallicityUnit::LogZSolar;
            } else if u.contains("frac") || u == "dimensionless" {
                units.metallicity_unit = MetallicityUnit::MassFraction;
            }
        } else if cl.starts_with("bx")
            || cl.starts_with("by")
            || cl.starts_with("bz")
            || cl.contains("bfield")
            || cl.contains("magnetic")
        {
            if u == "g" || u == "gauss" {
                units.bfield_unit = BFieldUnit::Gauss;
            } else if u == "ug" || u == "microgauss" || u == "µg" || u == "μg" {
                units.bfield_unit = BFieldUnit::MicroGauss;
            }
        }
    }
}

/// Automatically suggest a [`SchemaMapping`] from discovered column names.
pub fn suggest_schema_mapping(column_names: &[String]) -> SchemaMapping {
    let pick_exact = |aliases: &[&str]| -> Option<String> {
        for &alias in aliases {
            if let Some(hit) = column_names.iter().find(|c| c.as_str() == alias) {
                return Some(hit.clone());
            }
        }
        // Secondary pass: exact leaf name after '/'
        for &alias in aliases {
            if let Some(hit) = column_names.iter().find(|c| {
                let leaf = c.rsplit('/').next().unwrap_or(c);
                leaf == alias
            }) {
                return Some(hit.clone());
            }
        }
        None
    };
    let pick = |aliases: &[&str]| -> Option<String> {
        if let Some(hit) = pick_exact(aliases) {
            return Some(hit);
        }
        for &alias in aliases {
            if let Some(hit) = column_names.iter().find(|c| c.eq_ignore_ascii_case(alias)) {
                return Some(hit.clone());
            }
        }
        // Secondary pass: case-insensitive leaf name after '/'
        for &alias in aliases {
            if let Some(hit) = column_names.iter().find(|c| {
                let leaf = c.rsplit('/').next().unwrap_or(c);
                leaf.eq_ignore_ascii_case(alias)
            }) {
                return Some(hit.clone());
            }
        }
        None
    };

    let z = pick(&[
        "PartType0/Coordinates[z]",
        "Coordinates[z]",
        "z_kpc",
        "z_mpc",
        "z_code",
        "pos_z",
        "rz",
        "z",
    ]);
    let metallicity = pick(&[
        "PartType0/SmoothedMetalMassFractions",
        "PartType0/MetalMassFractions",
        "PartType0/GFM_Metallicity",
        "PartType0/Metallicity",
        "metallicity_zsun",
        "z_solar",
        "metallicity",
        "metals",
        "Z_sun",
    ])
    .or_else(|| {
        // Single-letter "Z" must match case-sensitively so lowercase "z" coordinates are never
        // mapped to metallicity, and must not reuse a column already mapped to coordinate z.
        pick_exact(&["Z"]).filter(|col| z.as_deref() != Some(col.as_str()))
    });

    SchemaMapping {
        x: pick(&[
            "PartType0/Coordinates[x]",
            "Coordinates[x]",
            "x_kpc",
            "x_mpc",
            "x_code",
            "pos_x",
            "rx",
            "x",
        ]),
        y: pick(&[
            "PartType0/Coordinates[y]",
            "Coordinates[y]",
            "y_kpc",
            "y_mpc",
            "y_code",
            "pos_y",
            "ry",
            "y",
        ]),
        z,
        vx: pick(&[
            "PartType0/Velocities[x]",
            "Velocities[x]",
            "vx_kms",
            "x-velocity",
            "vel_x",
            "vx",
        ]),
        vy: pick(&[
            "PartType0/Velocities[y]",
            "Velocities[y]",
            "vy_kms",
            "y-velocity",
            "vel_y",
            "vy",
        ]),
        vz: pick(&[
            "PartType0/Velocities[z]",
            "Velocities[z]",
            "vz_kms",
            "z-velocity",
            "vel_z",
            "vz",
        ]),
        density: pick(&[
            "PartType0/Densities",
            "PartType0/Density",
            "Densities",
            "Density",
            "nh_cm3",
            "n_H",
            "nH",
            "rho_cgs",
            "rho_code",
            "rho",
            "density",
        ]),
        temperature: pick(&[
            "PartType0/Temperatures",
            "PartType0/Temperature",
            "PartType0/InternalEnergies",
            "PartType0/InternalEnergy",
            "Temperatures",
            "Temperature",
            "InternalEnergies",
            "InternalEnergy",
            "T_K",
            "temp_k",
            "temp",
            "temperature",
            "T",
            "u_int",
            "u",
        ]),
        mass: pick(&[
            "PartType0/Masses",
            "PartType0/Mass",
            "Masses",
            "Mass",
            "mass_msun",
            "mass_code",
            "CellMass",
            "mass",
            "m",
        ]),
        metallicity,
        hsml: pick(&[
            "PartType0/SmoothingLengths",
            "PartType0/SmoothingLength",
            "SmoothingLengths",
            "SmoothingLength",
            "hsml_kpc",
            "hsmooth",
            "hsml",
            "dx_code",
            "dx",
            "h",
        ]),
        x_hi: pick(&[
            "PartType0/NeutralHydrogenAbundance",
            "NeutralHydrogenAbundance",
            "x_hi",
            "xHI",
            "f_HI",
        ]),
        bx: pick(&[
            "PartType0/MagneticField[x]",
            "MagneticField[x]",
            "bx_ug",
            "B_x",
            "bx",
        ]),
        by: pick(&[
            "PartType0/MagneticField[y]",
            "MagneticField[y]",
            "by_ug",
            "B_y",
            "by",
        ]),
        bz: pick(&[
            "PartType0/MagneticField[z]",
            "MagneticField[z]",
            "bz_ug",
            "B_z",
            "bz",
        ]),
        electron_abundance: pick(&["PartType0/ElectronAbundance", "ElectronAbundance"]),
        star_formation_rate: pick(&[
            "PartType0/StarFormationRates",
            "PartType0/StarFormationRate",
            "StarFormationRates",
            "StarFormationRate",
            "sfr_msun_yr",
            "SFR",
            "sfr",
        ]),
    }
}

/// Pick the thermal unit of a GADGET-4 / SWIFT / Enzo import from the column actually mapped to
/// temperature: a `Temperature(s)` dataset is Kelvin, an `InternalEnergy` / `GasEnergy` dataset is code-unit u.
/// Files that carry both used to be converted as u even when `Temperatures` was mapped (T ~47x high).
pub fn align_thermal_unit_to_mapping(units: &mut UnitConversionSpec, mapping: &SchemaMapping) {
    if units.preset == UnitPreset::Ramses {
        if let Some(col) = mapping.hsml.as_deref() {
            let leaf = col.rsplit('/').next().unwrap_or(col).to_ascii_lowercase();
            if leaf == "dx" || leaf == "dx_code" {
                units.hsml_kernel_gamma = RAMSES_VOLUME_EQ_DIAMETER_GAMMA;
            } else if leaf.contains("hsml") || leaf.contains("smoothinglength") {
                units.hsml_kernel_gamma = 1.0;
            }
        }
    }
    if !matches!(
        units.preset,
        UnitPreset::Gadget4 | UnitPreset::Swift | UnitPreset::Enzo
    ) {
        return;
    }
    let Some(col) = mapping.temperature.as_deref() else {
        return;
    };
    let leaf = col.rsplit('/').next().unwrap_or(col).to_ascii_lowercase();
    if leaf.contains("temperature") {
        units.thermal_unit = ThermalUnit::Kelvin;
    } else if leaf.contains("internalenerg") || leaf == "gasenergy" || leaf == "gas_energy" {
        units.thermal_unit = ThermalUnit::CodeUnit;
    }
}

/// Resolve the effective [`UnitConversionSpec`] for a [`SchemaMapping`].
///
/// When `units_override` is `None`, clones `raw.inferred_units` and aligns `thermal_unit`
/// to `mapping`. When `units_override` is `Some`, preserves explicit user unit changes,
/// but re-aligns `thermal_unit` if `mapping.temperature` was remapped away from the
/// default column while `units_override.thermal_unit` still holds the stale default from
/// `raw.inferred_units` (as happens when the importer modal remaps `Temperatures` ->
/// `InternalEnergies` while sending its cached `units_override`).
/// When `raw.units_locked` (native snapshot readers), the override is ignored: the columns are
/// already physical, so any further conversion would apply the units a second time.
pub fn resolve_units_for_mapping(
    raw: &ParsedRawDataset,
    mapping: &SchemaMapping,
    units_override: Option<&UnitConversionSpec>,
) -> UnitConversionSpec {
    if raw.units_locked {
        return raw.inferred_units.clone();
    }
    match units_override {
        None => {
            let mut u = raw.inferred_units.clone();
            align_thermal_unit_to_mapping(&mut u, mapping);
            u
        }
        Some(ov) => {
            let mut u = ov.clone();
            // The header cosmology is file data, not a unit choice: keep it if the override lacks it.
            u.cosmology = u.cosmology.or(raw.inferred_units.cosmology);
            let col_names: Vec<String> = raw.columns.keys().cloned().collect();
            let default_mapping = suggest_schema_mapping(&col_names);
            if (mapping.temperature != default_mapping.temperature
                && u.thermal_unit == raw.inferred_units.thermal_unit)
                || (mapping.hsml != default_mapping.hsml
                    && u.hsml_kernel_gamma == raw.inferred_units.hsml_kernel_gamma)
            {
                align_thermal_unit_to_mapping(&mut u, mapping);
            }
            u
        }
    }
}

/// Warning text when a units override was sent for a units-locked (native) source and differs
/// from the identity spec, so the client knows its unit choices were not applied.
pub fn ignored_units_override_warning(
    raw: &ParsedRawDataset,
    units_override: Option<&UnitConversionSpec>,
) -> Option<String> {
    (raw.units_locked && units_override.is_some_and(|ov| *ov != raw.inferred_units)).then(|| {
        "Native snapshot is already in physical units; the unit settings were ignored.".to_string()
    })
}

/// Loading needs real density and temperature (or internal energy) columns. The placeholder
/// values `convert_to_gas_snapshot` uses for unmapped fields are for the preview only.
pub fn check_required_mapping_for_load(
    raw: &ParsedRawDataset,
    mapping: &SchemaMapping,
) -> Result<(), UniversalImportError> {
    for (label, col) in [
        ("density", &mapping.density),
        ("temperature or internal energy", &mapping.temperature),
    ] {
        match col.as_deref() {
            Some(name) if raw.columns.contains_key(name) => {}
            Some(name) => {
                return Err(UniversalImportError::MissingMapping(format!(
                    "{label} column '{name}' is not in this dataset"
                )))
            }
            None => {
                return Err(UniversalImportError::MissingMapping(format!(
                    "{label} (map a column before loading)"
                )))
            }
        }
    }
    Ok(())
}

fn target_for_column(mapping: &SchemaMapping, col: &str) -> Option<String> {
    let pairs: &[(&Option<String>, &str)] = &[
        (&mapping.x, "x"),
        (&mapping.y, "y"),
        (&mapping.z, "z"),
        (&mapping.vx, "vx"),
        (&mapping.vy, "vy"),
        (&mapping.vz, "vz"),
        (&mapping.density, "density"),
        (&mapping.temperature, "temperature"),
        (&mapping.mass, "mass"),
        (&mapping.metallicity, "metallicity"),
        (&mapping.hsml, "hsml"),
        (&mapping.x_hi, "x_hi"),
        (&mapping.bx, "bx"),
        (&mapping.by, "by"),
        (&mapping.bz, "bz"),
        (&mapping.electron_abundance, "electron_abundance"),
        (&mapping.star_formation_rate, "star_formation_rate"),
    ];
    for (opt, label) in pairs {
        if opt.as_deref() == Some(col) {
            return Some((*label).to_string());
        }
    }
    None
}

/// Precomputed multiplicative unit-conversion factors hoisted once before per-particle loops
/// in [`convert_to_gas_snapshot`], eliminating repeated branch dispatch, divisions, and `sqrt`s.
struct HoistedUnitFactors {
    length_scale: f64,
    hsml_scale: f64,
    velocity_scale: f64,
    mass_scale: f64,
    density_scale: f64,
    thermal_scale: f64,
    thermal_uses_mu: bool,
    default_mu: f64,
    mu_c0: f64,
    mu_c1: f64,
    metallicity_is_log: bool,
    metallicity_scale: f64,
    sfr_scale: f64,
    bfield_scale: f64,
}

impl HoistedUnitFactors {
    fn from_spec(u: &UnitConversionSpec) -> Self {
        let a = u.safe_a();
        let h = u.safe_h();
        let xh = if u.hydrogen_mass_fraction.is_finite() && u.hydrogen_mass_fraction > 0.0 {
            u.hydrogen_mass_fraction
        } else {
            DEFAULT_XH
        };
        let gamma = if u.gamma.is_finite() && u.gamma > 1.0 {
            u.gamma
        } else {
            DEFAULT_GAMMA
        };
        let default_mu = if u.mu.is_finite() && u.mu > 0.0 {
            u.mu
        } else {
            DEFAULT_MU_IONIZED
        };

        let len_base = match u.length_unit {
            LengthUnit::Kpc => 1.0,
            LengthUnit::Mpc => 1.0e3,
            LengthUnit::Pc => 1.0e-3,
            LengthUnit::Cm => 1.0 / KPC_CM,
            LengthUnit::CodeUnit => u.safe_unit_length_cm() / KPC_CM,
        };
        let len_a = if u.comoving_a_scaling { a } else { 1.0 };
        let len_h = if u.little_h_scaling { 1.0 / h } else { 1.0 };
        let length_scale = len_base * len_a * len_h;
        let kernel_gamma = if u.hsml_kernel_gamma.is_finite() && u.hsml_kernel_gamma > 0.0 {
            u.hsml_kernel_gamma
        } else {
            1.0
        };
        let hsml_scale = length_scale * kernel_gamma;

        let vel_base = match u.velocity_unit {
            VelocityUnit::KmPerS => 1.0,
            VelocityUnit::CmPerS => 1.0e-5,
            VelocityUnit::CodeUnit => u.effective_unit_velocity_cms() * 1.0e-5,
        };
        let vel_a = if u.comoving_a_scaling && matches!(u.preset, UnitPreset::Gadget4) {
            a.sqrt()
        } else {
            1.0
        };
        let velocity_scale = vel_base * vel_a;

        let mass_base = match u.mass_unit {
            MassUnit::Msun => 1.0,
            MassUnit::Msun1e10 => 1.0e10,
            MassUnit::Gram => 1.0 / MSUN_G,
            MassUnit::CodeUnit => u.safe_unit_mass_g() / MSUN_G,
        };
        let mass_h = if u.little_h_scaling { 1.0 / h } else { 1.0 };
        let mass_scale = mass_base * mass_h;

        let xh_over_mp = xh / M_PROTON_G;
        let dens_base = match u.density_unit {
            DensityUnit::NhCm3 => 1.0,
            DensityUnit::GPerCm3 => xh_over_mp,
            DensityUnit::MsunPerKpc3 => (MSUN_G / (KPC_CM * KPC_CM * KPC_CM)) * xh_over_mp,
            DensityUnit::Msun1e10PerKpc3 => {
                (1.0e10 * MSUN_G / (KPC_CM * KPC_CM * KPC_CM)) * xh_over_mp
            }
            DensityUnit::CodeUnit => u.effective_unit_density_cgs() * xh_over_mp,
        };
        let dens_a = if u.comoving_a_scaling {
            1.0 / (a * a * a)
        } else {
            1.0
        };
        let dens_h = if u.little_h_scaling { h * h } else { 1.0 };
        let density_scale = dens_base * dens_a * dens_h;

        let u_to_t_base = (gamma - 1.0) * M_PROTON_G / K_BOLTZMANN_CGS;
        let (thermal_scale, thermal_uses_mu) = match u.thermal_unit {
            ThermalUnit::Kelvin => (1.0, false),
            ThermalUnit::ElectronVolt => (KELVIN_PER_EV, false),
            ThermalUnit::SpecificInternalEnergyKms2 => (1.0e10 * u_to_t_base, true),
            ThermalUnit::SpecificInternalEnergyCgs => (u_to_t_base, true),
            ThermalUnit::CodeUnit => {
                let uv = u.effective_unit_velocity_cms();
                let a_fac = if u.comoving_a_scaling && matches!(u.preset, UnitPreset::Swift) {
                    1.0 / (a * a)
                } else {
                    1.0
                };
                (uv * uv * a_fac * u_to_t_base, true)
            }
        };

        let zsun = if u.solar_metallicity.is_finite() && u.solar_metallicity > 0.0 {
            u.solar_metallicity
        } else {
            DEFAULT_SOLAR_Z
        };
        let (metallicity_is_log, metallicity_scale) = match u.metallicity_unit {
            MetallicityUnit::ZSolar => (false, 1.0),
            MetallicityUnit::MassFraction => (false, 1.0 / zsun),
            MetallicityUnit::LogZSolar => (true, 1.0),
        };

        let bfield_scale = match u.bfield_unit {
            BFieldUnit::MicroGauss => 1.0,
            BFieldUnit::Gauss => 1.0e6,
            BFieldUnit::CodeUnit => {
                let rho_cgs = u.effective_unit_density_cgs();
                let v_cms = u.effective_unit_velocity_cms();
                let bh = if u.little_h_scaling { h } else { 1.0 };
                let ba = if u.comoving_a_scaling { 1.0 / (a * a) } else { 1.0 };
                rho_cgs.sqrt() * v_cms * bh * ba * 1.0e6
            }
        };

        let sfr_scale = if matches!(u.preset, UnitPreset::Swift) {
            let ut_s = u
                .unit_time_s
                .filter(|t| t.is_finite() && *t > 0.0)
                .unwrap_or_else(|| u.safe_unit_length_cm() / u.effective_unit_velocity_cms());
            let time_yr = (ut_s / crate::reionization::YR_TO_S).max(1.0e-30);
            mass_base / time_yr
        } else {
            1.0
        };

        Self {
            length_scale,
            hsml_scale,
            velocity_scale,
            mass_scale,
            density_scale,
            thermal_scale,
            thermal_uses_mu,
            default_mu,
            mu_c0: 1.0 + 3.0 * xh,
            mu_c1: 4.0 * xh,
            metallicity_is_log,
            metallicity_scale,
            sfr_scale,
            bfield_scale,
        }
    }

    #[inline]
    fn thermal_to_temp_k(&self, val: f64, xe_opt: Option<f64>) -> f64 {
        if !self.thermal_uses_mu {
            return val * self.thermal_scale;
        }
        let mu = match xe_opt {
            Some(xe) if xe.is_finite() => {
                let computed = 4.0 / (self.mu_c0 + self.mu_c1 * xe.max(0.0));
                if computed.is_finite() && computed > 0.0 {
                    computed
                } else {
                    DEFAULT_MU_IONIZED
                }
            }
            _ => self.default_mu,
        };
        val * self.thermal_scale * mu
    }

    #[inline]
    fn metallicity_to_zsun(&self, val: f64) -> f64 {
        if self.metallicity_is_log {
            10.0_f64.powf(val.clamp(-6.0, 3.0))
        } else {
            val * self.metallicity_scale
        }
    }
}

fn summarize_column(
    name: &str,
    data: &[f64],
    dtype: &str,
    unit: Option<String>,
    suggested_target: Option<String>,
) -> DiscoveredColumn {
    let mut finite: Vec<f64> = Vec::with_capacity(data.len().min(4096));
    let mut non_finite = 0usize;
    let mut sample_min = f64::INFINITY;
    let mut sample_max = f64::NEG_INFINITY;
    for &v in data {
        if v.is_finite() {
            if v < sample_min {
                sample_min = v;
            }
            if v > sample_max {
                sample_max = v;
            }
            finite.push(v);
        } else {
            non_finite += 1;
        }
    }
    let (sample_min, sample_max, sample_median) = if finite.is_empty() {
        (0.0, 0.0, 0.0)
    } else {
        let mid = finite.len() / 2;
        let (_, &mut med, _) = finite.select_nth_unstable_by(mid, |a, b| a.total_cmp(b));
        (sample_min, sample_max, med)
    };
    DiscoveredColumn {
        name: name.to_string(),
        dtype: dtype.to_string(),
        inferred_unit: unit,
        suggested_target,
        sample_min,
        sample_max,
        sample_median,
        non_finite_count: non_finite,
    }
}

fn build_histogram_1d_owned(
    label: &str,
    unit: &str,
    mut finite: Vec<f64>,
    n_bins: usize,
) -> Histogram1D {
    finite.retain(|v| v.is_finite());
    if finite.is_empty() {
        return Histogram1D {
            label: label.into(),
            unit: unit.into(),
            min: 0.0,
            max: 1.0,
            edges: vec![0.0, 1.0],
            counts: vec![0],
            p16: 0.0,
            p50: 0.0,
            p84: 0.0,
        };
    }
    finite.sort_unstable_by(|a, b| a.total_cmp(b));
    let n = finite.len();
    let p16 = finite[((n - 1) as f64 * 0.16).round() as usize];
    let p50 = finite[n / 2];
    let p84 = finite[((n - 1) as f64 * 0.84).round() as usize];
    let vmin = finite[0];
    let mut vmax = finite[n - 1];
    let span = vmax - vmin;
    if !span.is_finite() || span <= 0.0 {
        return Histogram1D {
            label: label.into(),
            unit: unit.into(),
            min: vmin,
            max: vmax,
            edges: vec![vmin, vmax],
            counts: vec![n as u64],
            p16,
            p50,
            p84,
        };
    }
    if span.abs() < 1e-6 {
        vmax = vmin + 1.0;
    }
    let bins = n_bins.clamp(4, 64);
    let step = (vmax - vmin) / bins as f64;
    if !step.is_finite() || step <= 0.0 {
        return Histogram1D {
            label: label.into(),
            unit: unit.into(),
            min: vmin,
            max: vmax,
            edges: vec![vmin, vmax],
            counts: vec![n as u64],
            p16,
            p50,
            p84,
        };
    }
    let mut edges = Vec::with_capacity(bins + 1);
    for i in 0..=bins {
        edges.push(vmin + step * i as f64);
    }
    let mut counts = vec![0u64; bins];
    let max_bin = (bins - 1) as isize;
    for &v in &finite {
        let idx = (((v - vmin) / step).floor() as isize).clamp(0, max_bin) as usize;
        counts[idx] += 1;
    }
    Histogram1D {
        label: label.into(),
        unit: unit.into(),
        min: vmin,
        max: vmax,
        edges,
        counts,
        p16,
        p50,
        p84,
    }
}

/// Infer HaloSight scale (`ISM`, `CGM`, `ICM`, `IGM`) from physical box size [kpc].
pub fn infer_cosmic_scale(box_size_kpc: f64, median_temp_k: f64) -> &'static str {
    if box_size_kpc < 40.0 {
        "ISM"
    } else if box_size_kpc > 1200.0 && median_temp_k >= 5.0e6 {
        "ICM"
    } else if box_size_kpc > 2500.0 {
        "IGM"
    } else {
        "CGM"
    }
}

/// Convert a [`ParsedRawDataset`] using a user-confirmed [`SchemaMapping`] and [`UnitConversionSpec`]
/// into a validated [`GasSnapshot`] plus full [`ImportDiagnostics`].
pub fn convert_to_gas_snapshot(
    raw: &ParsedRawDataset,
    mapping: &SchemaMapping,
    units: &UnitConversionSpec,
    dataset_name_override: Option<&str>,
) -> Result<(GasSnapshot, ImportDiagnostics), UniversalImportError> {
    let t0 = Instant::now();
    // Fast-path: preserve native snapshots (`.hdf5`, `.h5`, `.athdf`, `.npz`, `.cgs-snap`,
    // `snapdir_*`) directly when using the default native mapping so optional physics blocks
    // (`element_abundances`, `stars`, `black_holes`, `ne_cm3`, `sfr_msun_yr`, `dust_msun`),
    // galaxy frame (`xhat/yhat/lhat`), `periodic`, and `cosmology` survive intact.
    if let Some(native) = &raw.native_snapshot {
        if is_default_native_mapping(mapping) {
            let mut snap = native.clone();
            if let Some(name) = dataset_name_override
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                snap.meta.name = name.to_string();
            }
            let diagnostics = diagnostics_from_gas_snapshot(
                &snap,
                raw.detection.format,
                Vec::new(),
                t0.elapsed().as_secs_f64() * 1000.0,
            )?;
            return Ok((snap, diagnostics));
        }
    }

    let get_col = |opt: &Option<String>| -> Option<&[f64]> {
        opt.as_deref()
            .and_then(|name| raw.columns.get(name))
            .map(Vec::as_slice)
    };

    let col_x = get_col(&mapping.x)
        .ok_or_else(|| UniversalImportError::MissingMapping("x coordinate".into()))?;
    let col_y = get_col(&mapping.y)
        .ok_or_else(|| UniversalImportError::MissingMapping("y coordinate".into()))?;
    let col_z = get_col(&mapping.z)
        .ok_or_else(|| UniversalImportError::MissingMapping("z coordinate".into()))?;
    let n = col_x.len().min(col_y.len()).min(col_z.len());
    if n == 0 {
        return Err(UniversalImportError::EmptyDataset);
    }

    let col_vx = get_col(&mapping.vx);
    let col_vy = get_col(&mapping.vy);
    let col_vz = get_col(&mapping.vz);
    let col_dens = get_col(&mapping.density);
    let col_temp = get_col(&mapping.temperature);
    let col_mass = get_col(&mapping.mass);
    let col_met = get_col(&mapping.metallicity);
    let col_hsml = get_col(&mapping.hsml);
    let col_xhi = get_col(&mapping.x_hi);
    let col_xe = get_col(&mapping.electron_abundance);
    let col_sfr = get_col(&mapping.star_formation_rate);
    let col_bx = get_col(&mapping.bx);
    let col_by = get_col(&mapping.by);
    let col_bz = get_col(&mapping.bz);

    let mut warnings = Vec::new();
    if raw.detection.format == DatasetFormat::TipsyBinary && units.preset == UnitPreset::Tipsy {
        warnings.push(
            "Tipsy binary headers lack embedded N-body unit metadata (no sibling .param file); assuming physical kpc, Msun, km/s, g/cm^3, K."
                .into(),
        );
    }
    let has_velocities = col_vx.is_some() && col_vy.is_some() && col_vz.is_some();
    if !has_velocities {
        warnings.push("Velocity columns not mapped; defaulting (vx, vy, vz) = 0 km/s.".into());
    }
    if col_dens.is_none() {
        warnings.push(
            "Density not mapped: preview uses a placeholder n_H = 1e-3 cm^-3. Map a column to load."
                .into(),
        );
    }
    if col_temp.is_none() {
        warnings.push(
            "Temperature / internal energy not mapped: preview uses a placeholder T = 1e5 K. Map a column to load."
                .into(),
        );
    }
    if col_mass.is_none() {
        warnings.push("Mass column not mapped; estimating cell mass from density and smoothing length.".into());
    }
    let has_metallicity = col_met.is_some();
    if !has_metallicity {
        warnings.push("Metallicity column not mapped; defaulting Z = 0.3 Z_sun.".into());
    }
    let has_bfield = col_bx.is_some() && col_by.is_some() && col_bz.is_some();

    let electron_col_is_physical_ne = mapping.electron_abundance.as_deref().is_some_and(|col| {
        col == "ne_cm3"
            || raw
                .column_units
                .get(col)
                .is_some_and(|u| u.trim() == "cm^-3")
    });

    let mut x_kpc = Vec::with_capacity(n);
    let mut y_kpc = Vec::with_capacity(n);
    let mut z_kpc = Vec::with_capacity(n);
    let mut vx_kms = Vec::with_capacity(n);
    let mut vy_kms = Vec::with_capacity(n);
    let mut vz_kms = Vec::with_capacity(n);
    let mut nh_cm3 = Vec::with_capacity(n);
    let mut temp_k = Vec::with_capacity(n);
    let mut metallicity_zsun = Vec::with_capacity(n);
    let mut hsml_kpc = Vec::with_capacity(n);
    let mut mass_msun = Vec::with_capacity(n);
    let mut x_hi = Vec::with_capacity(n);
    let mut ne_cm3 = if col_xe.is_some() { Vec::with_capacity(n) } else { Vec::new() };
    let mut sfr_msun_yr = if col_sfr.is_some() { Vec::with_capacity(n) } else { Vec::new() };
    let mut bx_ug = if has_bfield { Vec::with_capacity(n) } else { Vec::new() };
    let mut by_ug = if has_bfield { Vec::with_capacity(n) } else { Vec::new() };
    let mut bz_ug = if has_bfield { Vec::with_capacity(n) } else { Vec::new() };
    let mut kept_indices = Vec::with_capacity(if raw.native_snapshot.is_some() { n } else { 0 });

    let hoisted = HoistedUnitFactors::from_spec(units);

    let mut bmin = [f64::INFINITY; 3];
    let mut bmax = [f64::NEG_INFINITY; 3];
    let mut sum_pos = [0.0_f64; 3];
    let mut dropped_coords = 0usize;
    let mut nh_invalid = 0usize;
    let mut nh_clamped = 0usize;
    let mut t_invalid = 0usize;
    let mut t_clamped = 0usize;
    let mut z_invalid = 0usize;
    let mut z_clamped = 0usize;
    let scaled_f32 = |v: f64| -> Option<f32> {
        let f = (v * hoisted.length_scale) as f32;
        f.is_finite().then_some(f)
    };

    for i in 0..n {
        // Cells without a finite position (NaN, inf, or beyond f32 range) are dropped, not moved to 0.
        let (Some(px_f32), Some(py_f32), Some(pz_f32)) =
            (scaled_f32(col_x[i]), scaled_f32(col_y[i]), scaled_f32(col_z[i]))
        else {
            dropped_coords += 1;
            continue;
        };
        let px = px_f32 as f64;
        let py = py_f32 as f64;
        let pz = pz_f32 as f64;
        bmin[0] = bmin[0].min(px);
        bmin[1] = bmin[1].min(py);
        bmin[2] = bmin[2].min(pz);
        bmax[0] = bmax[0].max(px);
        bmax[1] = bmax[1].max(py);
        bmax[2] = bmax[2].max(pz);
        sum_pos[0] += px;
        sum_pos[1] += py;
        sum_pos[2] += pz;
        x_kpc.push(px_f32);
        y_kpc.push(py_f32);
        z_kpc.push(pz_f32);
        if raw.native_snapshot.is_some() {
            kept_indices.push(i);
        }

        let vx = col_vx
            .and_then(|c| c.get(i).copied())
            .map(|v| finite_f32_or(v * hoisted.velocity_scale, 0.0))
            .unwrap_or(0.0);
        let vy = col_vy
            .and_then(|c| c.get(i).copied())
            .map(|v| finite_f32_or(v * hoisted.velocity_scale, 0.0))
            .unwrap_or(0.0);
        let vz = col_vz
            .and_then(|c| c.get(i).copied())
            .map(|v| finite_f32_or(v * hoisted.velocity_scale, 0.0))
            .unwrap_or(0.0);
        vx_kms.push(vx);
        vy_kms.push(vy);
        vz_kms.push(vz);

        let nh_raw = col_dens
            .and_then(|c| c.get(i).copied())
            .map(|v| v * hoisted.density_scale)
            .unwrap_or(1.0e-3);
        let nh = if nh_raw.is_finite() && nh_raw > 0.0 {
            let c = nh_raw.clamp(1.0e-11, 1.0e6);
            nh_clamped += usize::from(c != nh_raw);
            c
        } else {
            nh_invalid += 1;
            1.0e-6
        };
        nh_cm3.push(nh as f32);

        let xe_i = col_xe.and_then(|c| c.get(i).copied());
        let xe_for_temp = if electron_col_is_physical_ne {
            xe_i.and_then(|ne| (ne.is_finite() && nh > 0.0).then_some((ne / nh).max(0.0)))
        } else {
            xe_i
        };
        let t_raw = col_temp
            .and_then(|c| c.get(i).copied())
            .map(|v| hoisted.thermal_to_temp_k(v, xe_for_temp))
            .unwrap_or(1.0e5);
        let t = if t_raw.is_finite() && t_raw > 0.0 {
            let c = t_raw.clamp(10.0, 1.0e9);
            t_clamped += usize::from(c != t_raw);
            c
        } else {
            t_invalid += 1;
            1.0e4
        };
        temp_k.push(t as f32);

        let z_raw = col_met
            .and_then(|c| c.get(i).copied())
            .map(|v| hoisted.metallicity_to_zsun(v))
            .unwrap_or(0.3);
        let z_sol = if z_raw.is_finite() && z_raw >= 0.0 {
            let c = z_raw.clamp(1.0e-5, 20.0);
            z_clamped += usize::from(c != z_raw);
            c
        } else {
            z_invalid += 1;
            0.3
        };
        metallicity_zsun.push(z_sol as f32);

        let h_raw = col_hsml
            .and_then(|c| c.get(i).copied())
            .map(|v| v * hoisted.hsml_scale)
            .and_then(positive_finite_f32);
        hsml_kpc.push(h_raw.unwrap_or(0.0));

        let m_raw = col_mass
            .and_then(|c| c.get(i).copied())
            .map(|v| v * hoisted.mass_scale)
            .and_then(positive_finite_f32);
        mass_msun.push(m_raw.unwrap_or(0.0));

        // Leave unmapped/non-finite x_HI at 0.0 (matching `hdf5_mmap_bridge.py` and `snapshot.rs`)
        // so `GasSnapshot::snapshot_x_hi` delegates to CLOUDY ionization equilibrium rather than
        // treating synthetic fallback values as real tracked neutral hydrogen.
        let xhi = col_xhi
            .and_then(|c| c.get(i).copied())
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(0.0, 1.0))
            .unwrap_or(0.0);
        x_hi.push(xhi as f32);

        if col_xe.is_some() {
            let fallback_ne = (nh * (1.0 - xhi).max(1.0e-4) * 1.16) as f32;
            let ne = match xe_i.filter(|v| v.is_finite()) {
                Some(val) if electron_col_is_physical_ne => finite_f32_or(val.max(0.0), 0.0),
                Some(xe) => finite_f32_or(xe.max(0.0) * nh, fallback_ne),
                None => fallback_ne,
            };
            ne_cm3.push(ne);
        }

        if let Some(sfr_col) = col_sfr {
            // SWIFT encodes non-SF gas that previously formed stars as -a_last_sf (< 0);
            // treat negative and non-finite entries cleanly as 0.0 Msun/yr.
            let sfr = sfr_col
                .get(i)
                .copied()
                .map(|v| v * hoisted.sfr_scale)
                .and_then(positive_finite_f32)
                .unwrap_or(0.0);
            sfr_msun_yr.push(sfr);
        }

        if has_bfield {
            let bx = col_bx
                .and_then(|c| c.get(i).copied())
                .map(|v| finite_f32_or(v * hoisted.bfield_scale, 0.0))
                .unwrap_or(0.0);
            let by = col_by
                .and_then(|c| c.get(i).copied())
                .map(|v| finite_f32_or(v * hoisted.bfield_scale, 0.0))
                .unwrap_or(0.0);
            let bz = col_bz
                .and_then(|c| c.get(i).copied())
                .map(|v| finite_f32_or(v * hoisted.bfield_scale, 0.0))
                .unwrap_or(0.0);
            bx_ug.push(bx);
            by_ug.push(by);
            bz_ug.push(bz);
        }
    }

    // Dropped gas cells and every n_H, T and Z clamp or replacement are reported. Not yet counted:
    // non-finite velocities and B (set to 0), non-positive mass/hsml (estimated), star positions.
    let n_total = n;
    let n = x_kpc.len();
    if n == 0 {
        return Err(UniversalImportError::EmptyDataset);
    }
    for (count, what) in [
        (dropped_coords, "cells with non-finite or out-of-range coordinates were dropped"),
        (nh_invalid, "non-positive or non-finite n_H values were replaced by 1e-6 cm^-3"),
        (nh_clamped, "n_H values were clamped to [1e-11, 1e6] cm^-3"),
        (t_invalid, "non-positive or non-finite temperatures were replaced by 1e4 K"),
        (t_clamped, "temperatures were clamped to [10, 1e9] K"),
        (z_invalid, "negative or non-finite metallicities were replaced by 0.3 Z_sun"),
        (z_clamped, "metallicities were clamped to [1e-5, 20] Z_sun"),
    ] {
        if count > 0 {
            warnings.push(format!("{count} of {n_total} {what}."));
        }
    }

    // Center coordinates around box center (exact L/2 for genuine periodic [0, L)^3 boxes)
    // or unweighted centroid for non-periodic strictly-positive cutouts.
    let span = [
        (bmax[0] - bmin[0]).max(1e-3),
        (bmax[1] - bmin[1]).max(1e-3),
        (bmax[2] - bmin[2]).max(1e-3),
    ];
    let max_span = span[0].max(span[1]).max(span[2]);
    let inferred_len_scale = raw.inferred_units.length_to_kpc(1.0);
    let hint_scale = if !raw.units_locked
        && inferred_len_scale.is_finite()
        && inferred_len_scale > 0.0
        && hoisted.length_scale.is_finite()
        && hoisted.length_scale > 0.0
    {
        hoisted.length_scale / inferred_len_scale
    } else {
        1.0
    };
    let explicit_box_size_kpc = raw
        .box_size_kpc_hint
        .map(|b| b * hint_scale)
        .filter(|b| b.is_finite() && *b > 0.0);
    let box_size_kpc = explicit_box_size_kpc.unwrap_or_else(|| (max_span * 1.05).max(1.0));
    let rvir_kpc = raw
        .rvir_kpc_hint
        .map(|r| r * hint_scale)
        .filter(|r| r.is_finite() && *r > 0.0)
        .unwrap_or(box_size_kpc * 0.40);

    let native_ref = raw.native_snapshot.as_ref();
    let is_identity_axis = |v: [f64; 3], target: [f64; 3]| -> bool {
        (v[0] - target[0]).abs() < 1e-6
            && (v[1] - target[1]).abs() < 1e-6
            && (v[2] - target[2]).abs() < 1e-6
    };
    let is_unrotated = native_ref.is_none_or(|nat| {
        // An identity basis is a recentred frame in the file axes (yt reader, full HDF5 boxes).
        nat.meta.file_to_local_basis.is_none_or(|b| {
            is_identity_axis(b[0], [1.0, 0.0, 0.0])
                && is_identity_axis(b[1], [0.0, 1.0, 0.0])
                && is_identity_axis(b[2], [0.0, 0.0, 1.0])
        }) && is_identity_axis(nat.meta.xhat, [1.0, 0.0, 0.0])
            && is_identity_axis(nat.meta.yhat, [0.0, 1.0, 0.0])
            && is_identity_axis(nat.meta.lhat, [0.0, 0.0, 1.0])
    });

    // Only mark `periodic = true` for a genuinely full, uncropped, unrotated periodic box
    // whose particles fill `[0, L)^3` or `[-L/2, L/2)^3` along all three axes (#1460).
    let (periodic_box, periodic_origin_kpc, periodic_canonical_zero_origin) =
        if let Some(l_box) = explicit_box_size_kpc.filter(|_| raw.periodic_hint && is_unrotated) {
            let tol = 0.05 * l_box;
            let fills_all_axes = (0..3).all(|a| span[a] >= 0.5 * l_box);
            let in_zero_origin = (0..3).all(|a| bmin[a] >= -tol && bmax[a] <= l_box + tol);
            let in_centered_origin =
                (0..3).all(|a| bmin[a] >= -0.5 * l_box - tol && bmax[a] <= 0.5 * l_box + tol);
            if fills_all_axes && in_zero_origin {
                (true, Some([-0.5 * l_box; 3]), true)
            } else if fills_all_axes && in_centered_origin {
                (true, Some([-0.5 * l_box; 3]), false)
            } else {
                (false, None, false)
            }
        } else {
            (false, None, false)
        };

    let wrap_for_recenter = periodic_box || (raw.periodic_hint && explicit_box_size_kpc.is_some());
    let wrap_periodic = |delta: f64| -> f64 {
        if wrap_for_recenter {
            let half = 0.5 * box_size_kpc;
            (delta + half).rem_euclid(box_size_kpc) - half
        } else {
            delta
        }
    };

    let center_shift = if periodic_box && periodic_canonical_zero_origin {
        // Exact L/2 shift maps [0, L)^3 onto [-L/2, L/2)^3 with zero centroid offset.
        [0.5 * box_size_kpc; 3]
    } else if periodic_box {
        [0.0, 0.0, 0.0]
    } else if bmin[0] >= 0.0
        && bmin[1] >= 0.0
        && bmin[2] >= 0.0
        && bmax[0].max(bmax[1]).max(bmax[2]) > max_span * 0.6
    {
        [
            sum_pos[0] / n as f64,
            sum_pos[1] / n as f64,
            sum_pos[2] / n as f64,
        ]
    } else {
        [0.0, 0.0, 0.0]
    };
    if center_shift[0].abs() + center_shift[1].abs() + center_shift[2].abs() > 0.0 {
        bmin = [f64::INFINITY; 3];
        bmax = [f64::NEG_INFINITY; 3];
        for i in 0..n {
            let nx = wrap_periodic(x_kpc[i] as f64 - center_shift[0]);
            let ny = wrap_periodic(y_kpc[i] as f64 - center_shift[1]);
            let nz = wrap_periodic(z_kpc[i] as f64 - center_shift[2]);
            x_kpc[i] = finite_f32_or(nx, 0.0);
            y_kpc[i] = finite_f32_or(ny, 0.0);
            z_kpc[i] = finite_f32_or(nz, 0.0);
            bmin[0] = bmin[0].min(x_kpc[i] as f64);
            bmin[1] = bmin[1].min(y_kpc[i] as f64);
            bmin[2] = bmin[2].min(z_kpc[i] as f64);
            bmax[0] = bmax[0].max(x_kpc[i] as f64);
            bmax[1] = bmax[1].max(y_kpc[i] as f64);
            bmax[2] = bmax[2].max(z_kpc[i] as f64);
        }
    }

    // Fill fallback smoothing lengths & masses cleanly (hoist constant CGS-to-Msun factor)
    let default_hsml = positive_finite_f32((box_size_kpc / (n as f64).cbrt()).max(1e-3) * 0.85)
        .unwrap_or(1.0);
    let xh = if units.hydrogen_mass_fraction.is_finite() && units.hydrogen_mass_fraction > 0.0 {
        units.hydrogen_mass_fraction.max(0.1)
    } else {
        DEFAULT_XH
    };
    let raw_mass_est_factor = (M_PROTON_G / xh) * (KPC_CM * KPC_CM * KPC_CM) / MSUN_G;
    let mass_est_factor = if raw_mass_est_factor.is_finite() && raw_mass_est_factor > 0.0 {
        raw_mass_est_factor
    } else {
        (M_PROTON_G / DEFAULT_XH) * (KPC_CM * KPC_CM * KPC_CM) / MSUN_G
    };
    let mut total_gas_mass_msun = 0.0_f64;
    for i in 0..n {
        if !hsml_kpc[i].is_finite() || hsml_kpc[i] <= 0.0 {
            hsml_kpc[i] = default_hsml;
        }
        if !mass_msun[i].is_finite() || mass_msun[i] <= 0.0 {
            let h = hsml_kpc[i] as f64;
            let vol_kpc3 = if raw.detection.format == DatasetFormat::RamsesAmr {
                (std::f64::consts::PI / 6.0) * h * h * h
            } else {
                h * h * h
            };
            let est_m = ((nh_cm3[i] as f64) * vol_kpc3 * mass_est_factor).max(1.0);
            mass_msun[i] = positive_finite_f32(est_m).unwrap_or(1.0e30);
        }
        total_gas_mass_msun += mass_msun[i] as f64;
    }

    let log_nh_vals: Vec<f64> = nh_cm3.iter().map(|&v| (v as f64).max(1e-12).log10()).collect();
    let log_t_vals: Vec<f64> = temp_k.iter().map(|&v| (v as f64).max(1.0).log10()).collect();
    let log_m_vals: Vec<f64> = mass_msun.iter().map(|&v| (v as f64).max(1e-6).log10()).collect();

    let log_nh_hist = build_histogram_1d_owned("log10 n_H", "cm^-3", log_nh_vals, 24);
    let log_temp_hist = build_histogram_1d_owned("log10 T", "K", log_t_vals, 24);
    let log_mass_hist = build_histogram_1d_owned("log10 M_cell", "Msun", log_m_vals, 20);
    let median_temp_k = 10.0_f64.powf(log_temp_hist.p50);
    let inferred_scale = infer_cosmic_scale(box_size_kpc, median_temp_k).to_string();

    let dataset_name = dataset_name_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&raw.dataset_name)
        .to_string();

    let stars = raw.stars.clone().map(|mut sp| {
        if raw.detection.format == DatasetFormat::TipsyBinary {
            let ns = sp.len();
            for i in 0..ns {
                let sx = (sp.x_kpc[i] as f64) * hoisted.length_scale;
                let sy = (sp.y_kpc[i] as f64) * hoisted.length_scale;
                let sz = (sp.z_kpc[i] as f64) * hoisted.length_scale;
                sp.x_kpc[i] = finite_f32_or(sx, 0.0);
                sp.y_kpc[i] = finite_f32_or(sy, 0.0);
                sp.z_kpc[i] = finite_f32_or(sz, 0.0);

                let sh = (sp.hsml_kpc[i] as f64) * hoisted.length_scale;
                sp.hsml_kpc[i] = positive_finite_f32(sh).map_or(0.05, |v| v.max(0.05));

                let svx = (sp.vx_kms[i] as f64) * hoisted.velocity_scale;
                let svy = (sp.vy_kms[i] as f64) * hoisted.velocity_scale;
                let svz = (sp.vz_kms[i] as f64) * hoisted.velocity_scale;
                sp.vx_kms[i] = finite_f32_or(svx, 0.0);
                sp.vy_kms[i] = finite_f32_or(svy, 0.0);
                sp.vz_kms[i] = finite_f32_or(svz, 0.0);

                let sm = (sp.mass_msun[i] as f64) * hoisted.mass_scale;
                let m_phys = positive_finite_f32(sm).map_or(1.0, |v| v.max(1.0));
                sp.mass_msun[i] = m_phys;
                let lum = finite_f32_or((m_phys as f64 * 0.45).max(1.0), 1.0);
                sp.lum_g[i] = lum;
                sp.lum_r[i] = finite_f32_or(lum as f64 * 1.15, lum);
                sp.lum_i[i] = finite_f32_or(lum as f64 * 1.25, lum);

                let sz_raw = hoisted.metallicity_to_zsun(sp.metallicity_zsun[i] as f64);
                sp.metallicity_zsun[i] = if sz_raw.is_finite() && sz_raw >= 0.0 {
                    sz_raw.clamp(1.0e-5, 20.0) as f32
                } else {
                    0.3
                };
            }
        }
        if center_shift[0].abs() + center_shift[1].abs() + center_shift[2].abs() > 0.0 {
            for i in 0..sp.len() {
                sp.x_kpc[i] = finite_f32_or(wrap_periodic(sp.x_kpc[i] as f64 - center_shift[0]), 0.0);
                sp.y_kpc[i] = finite_f32_or(wrap_periodic(sp.y_kpc[i] as f64 - center_shift[1]), 0.0);
                sp.z_kpc[i] = finite_f32_or(wrap_periodic(sp.z_kpc[i] as f64 - center_shift[2]), 0.0);
            }
        }
        sp
    });

    if col_xe.is_none() {
        if let Some(native) = native_ref {
            if native.ne_cm3.len() == native.len() {
                ne_cm3 = kept_indices
                    .iter()
                    .filter_map(|&idx| native.ne_cm3.get(idx).copied())
                    .collect();
            }
        }
    }
    let dust_msun = match native_ref {
        Some(native) if native.dust_msun.len() == native.len() => kept_indices
            .iter()
            .filter_map(|&idx| native.dust_msun.get(idx).copied())
            .collect(),
        _ => Vec::new(),
    };
    let element_abundances = native_ref
        .and_then(|native| {
            native
                .element_abundances
                .as_ref()
                .filter(|el| el.is_valid_for(native.len()))
        })
        .map(|el| {
            let gather = |src: &[f32]| -> Vec<f32> {
                kept_indices
                    .iter()
                    .filter_map(|&idx| src.get(idx).copied())
                    .collect()
            };
            crate::snapshot::ElementAbundances {
                c_frac: gather(&el.c_frac),
                n_frac: gather(&el.n_frac),
                o_frac: gather(&el.o_frac),
                ne_frac: gather(&el.ne_frac),
                mg_frac: gather(&el.mg_frac),
                si_frac: gather(&el.si_frac),
                fe_frac: gather(&el.fe_frac),
                h_frac: if !el.h_frac.is_empty() {
                    gather(&el.h_frac)
                } else {
                    Vec::new()
                },
            }
        });
    let black_holes = native_ref.and_then(|native| native.black_holes.clone()).map(|mut bh| {
        if center_shift[0].abs() + center_shift[1].abs() + center_shift[2].abs() > 0.0 {
            for i in 0..bh.len() {
                bh.x_kpc[i] = finite_f32_or(wrap_periodic(bh.x_kpc[i] as f64 - center_shift[0]), 0.0);
                bh.y_kpc[i] = finite_f32_or(wrap_periodic(bh.y_kpc[i] as f64 - center_shift[1]), 0.0);
                bh.z_kpc[i] = finite_f32_or(wrap_periodic(bh.z_kpc[i] as f64 - center_shift[2]), 0.0);
            }
        }
        bh
    });
    let center_shifted = center_shift[0].abs() + center_shift[1].abs() + center_shift[2].abs() > 0.0;

    let snapshot = GasSnapshot {
        meta: SnapshotMeta {
            periodic: periodic_box,
            periodic_origin_kpc,
            crop_radius_kpc: native_ref.and_then(|nat| nat.meta.crop_radius_kpc),
            name: dataset_name.clone(),
            format: native_ref.map_or_else(|| raw.detection.format.sim_format(), |nat| nat.meta.format),
            num_cells: n,
            redshift: raw.redshift,
            box_size_kpc,
            center_kpc: if center_shifted {
                [0.0, 0.0, 0.0]
            } else {
                native_ref.map_or([0.0, 0.0, 0.0], |nat| nat.meta.center_kpc)
            },
            rvir_kpc,
            eeos_reconstructed_cells: 0,
            eeos_cold_fraction: 0.0,
            xhat: native_ref.map_or([1.0, 0.0, 0.0], |nat| nat.meta.xhat),
            yhat: native_ref.map_or([0.0, 1.0, 0.0], |nat| nat.meta.yhat),
            lhat: native_ref.map_or([0.0, 0.0, 1.0], |nat| nat.meta.lhat),
            cosmology: native_ref
                .and_then(|nat| nat.meta.cosmology)
                .or_else(|| {
                    units.cosmology.filter(|_| {
                        units.comoving_a_scaling
                            || !matches!(units.preset, UnitPreset::Gadget4 | UnitPreset::Swift)
                    })
                }),
            vsys_kms: native_ref.and_then(|nat| nat.meta.vsys_kms),
            file_to_local_basis: native_ref.and_then(|nat| nat.meta.file_to_local_basis),
            sanitized_counts: Default::default(),
            gas_kernel: native_ref.and_then(|nat| nat.meta.gas_kernel.clone()),
            sf_gas: native_ref.and_then(|nat| nat.meta.sf_gas.clone()),
        },
        x_kpc,
        y_kpc,
        z_kpc,
        vx_kms,
        vy_kms,
        vz_kms,
        nh_cm3,
        temp_k,
        metallicity_zsun,
        hsml_kpc,
        mass_msun,
        x_hi,
        bx_ug,
        by_ug,
        bz_ug,
        ne_cm3,
        sfr_msun_yr,
        dust_msun,
        eeos_hi: None,
        stars,
        black_holes,
        element_abundances,
    };

    let diagnostics = ImportDiagnostics {
        dataset_name,
        format_id: raw.detection.format_id.clone(),
        format_label: raw.detection.display_name.clone(),
        num_gas_cells: n,
        num_dm_particles: raw.num_dm_particles,
        num_star_particles: raw.num_star_particles,
        redshift: raw.redshift,
        box_size_kpc,
        rvir_kpc,
        inferred_scale,
        bbox_min_kpc: bmin,
        bbox_max_kpc: bmax,
        total_gas_mass_msun,
        has_velocities,
        has_metallicity,
        has_bfield,
        log_nh_hist,
        log_temp_hist,
        log_mass_hist,
        warnings,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        load_stats: None,
    };

    Ok((snapshot, diagnostics))
}

/// Parse arbitrary uploaded bytes + optional filename into a [`ParsedRawDataset`].
pub fn parse_dataset_bytes(
    bytes: &[u8],
    filename: Option<&str>,
) -> Result<ParsedRawDataset, UniversalImportError> {
    let det = detect_dataset_format(filename, bytes);
    let label = filename
        .and_then(|f| Path::new(f).file_name())
        .and_then(|s| s.to_str())
        .unwrap_or("Imported Dataset");

    match det.format {
        DatasetFormat::TipsyBinary => parse_tipsy_binary(bytes, label),
        DatasetFormat::ArrowColumnar => {
            let table = crate::columnar_ipc::decode_columnar_stream(bytes).map_err(|e| {
                UniversalImportError::InvalidFormat(format!("Arrow columnar IPC decode failed: {e}"))
            })?;
            let extracted = table.to_numeric_columns();
            let columns = extracted.columns;
            let column_units = extracted.units;
            let column_dtypes = extracted.dtypes;
            if columns.is_empty() || table.total_rows() == 0 {
                return Err(UniversalImportError::EmptyDataset);
            }
            let redshift = table
                .schema
                .metadata
                .get("redshift")
                .and_then(|s| s.parse::<f64>().ok())
                .filter(|v| v.is_finite())
                .unwrap_or(0.0);
            let box_size_kpc_hint = table
                .schema
                .metadata
                .get("box_size_kpc")
                .and_then(|s| s.parse::<f64>().ok())
                .filter(|v| v.is_finite() && *v > 0.0);
            let rvir_kpc_hint = table
                .schema
                .metadata
                .get("rvir_kpc")
                .and_then(|s| s.parse::<f64>().ok())
                .filter(|v| v.is_finite() && *v > 0.0);
            let dataset_name = table
                .schema
                .metadata
                .get("dataset_name")
                .cloned()
                .unwrap_or_else(|| label.to_string());
            let mut inferred_units = UnitConversionSpec::from_preset(UnitPreset::AstroKpcMsunKms);
            apply_inferred_units_from_strings(&mut inferred_units, &column_units);
            let notes = vec![format!(
                "Decoded CGSARROW IPC stream: {} row(s), {} column(s), {} record batch(es)",
                table.total_rows(),
                table.num_cols(),
                table.batches.len()
            )];
            Ok(ParsedRawDataset {
                dataset_name,
                detection: det,
                columns,
                column_units,
                column_dtypes,
                redshift,
                box_size_kpc_hint,
                rvir_kpc_hint,
                periodic_hint: false,
                num_dm_particles: 0,
                num_star_particles: 0,
                stars: None,
                native_snapshot: None,
                inferred_units,
                units_locked: false,
                notes,
            })
        }
        DatasetFormat::RamsesAmr => {
            let text = std::str::from_utf8(bytes).map_err(|_| {
                UniversalImportError::InvalidFormat("RAMSES text payload is not valid UTF-8".into())
            })?;
            parse_ramses_dataset(text.trim_start_matches('\u{feff}'), label)
        }
        DatasetFormat::EnzoAmr => {
            if bytes.starts_with(HDF5_MAGIC) {
                return Err(UniversalImportError::InvalidFormat(
                    "Binary HDF5 files must be inspected via local file path (or provide exported JSON/ECSV schema payload)".into(),
                ));
            }
            let text = std::str::from_utf8(bytes).map_err(|_| {
                UniversalImportError::InvalidFormat("Enzo text payload is not valid UTF-8".into())
            })?;
            parse_enzo_dataset(text.trim_start_matches('\u{feff}'), label)
        }
        DatasetFormat::AstropyEcsv => {
            let text = std::str::from_utf8(bytes).map_err(|_| {
                UniversalImportError::InvalidFormat("ECSV payload is not valid UTF-8".into())
            })?;
            parse_astropy_ecsv(text, label)
        }
        DatasetFormat::SwiftHdf5 | DatasetFormat::Gadget4Arepo => {
            if let Ok(text) = std::str::from_utf8(bytes) {
                let text = text.trim_start_matches('\u{feff}');
                if text.trim_start().starts_with('{') {
                    return parse_gadget_swift_json(text, label);
                }
            }
            if is_gadget2_fortran_binary(bytes).is_some() {
                return parse_gadget2_binary(bytes, label);
            }
            Err(UniversalImportError::InvalidFormat(
                "Binary HDF5 files must be inspected via local file path (or provide exported JSON/ECSV schema payload)".into(),
            ))
        }
        DatasetFormat::TabularCsvTsv => {
            let text = std::str::from_utf8(bytes).map_err(|_| {
                UniversalImportError::InvalidFormat("Tabular payload is not valid UTF-8".into())
            })?;
            parse_delimited_table(text, label)
        }
        DatasetFormat::Unknown => {
            if bytes.len() >= 8 && &bytes[..8] == RAMSES_BIN_MAGIC {
                return Err(UniversalImportError::InvalidFormat(
                    "CGSRAM01 binary RAMSES container is not supported; open native RAMSES output_XXXXX/ directories or text info_XXXXX.txt + # HYDRO_TABLE / hydro_cells.csv".into(),
                ));
            }
            Err(UniversalImportError::InvalidFormat(
                "Unable to recognize dataset format from header bytes or filename".into(),
            ))
        }
    }
}

/// Default cell cap applied when importing native snapshots (`.hdf5`, `.h5`, `.athdf`,
/// `.npz`, `.cgs-snap`, `snapdir_*`) through the universal importer without an explicit `max_cells`.
pub const DEFAULT_NATIVE_IMPORT_MAX_CELLS: usize = 500_000;

/// Hard upper bound for `max_cells` on universal-importer native snapshot loads.
pub const MAX_NATIVE_IMPORT_CELLS: usize = 5_000_000;

fn is_cgs1_bin_file(path: &Path) -> bool {
    use std::io::Read;
    let Ok(mut f) = fs::File::open(path) else {
        return false;
    };
    let mut magic = [0u8; 4];
    f.read_exact(&mut magic).is_ok() && &magic == b"CGS1"
}

fn is_ramses_info_filename(path: &Path) -> bool {
    path.file_name().and_then(|s| s.to_str()).is_some_and(|n| {
        let lower = n.to_ascii_lowercase();
        lower
            .strip_prefix("info_")
            .and_then(|r| r.strip_suffix(".txt"))
            .is_some_and(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit()))
    })
}

fn has_native_ramses_binary_siblings(dir: &Path) -> bool {
    let Ok(entries) = fs::read_dir(dir) else {
        return false;
    };
    entries.flatten().any(|entry| {
        let ep = entry.path();
        if !ep.is_file() {
            return false;
        }
        ep.file_name().and_then(|s| s.to_str()).is_some_and(|n| {
            let l = n.to_ascii_lowercase();
            (l.starts_with("amr_") || l.starts_with("hydro_")) && l.contains(".out")
        })
    })
}

fn has_ramses_text_table(info_path: &Path) -> bool {
    if let Some(parent) = info_path.parent() {
        if RAMSES_SIBLING_TABLES
            .iter()
            .any(|cand| parent.join(cand).symlink_metadata().is_ok())
        {
            return true;
        }
    }
    use std::io::Read;
    let Ok(mut f) = fs::File::open(info_path) else {
        return false;
    };
    let mut buf = vec![0u8; 64 * 1024];
    let n = f.read(&mut buf).unwrap_or(0);
    String::from_utf8_lossy(&buf[..n]).contains("# HYDRO_TABLE")
}

/// Returns `true` when `path` is a regular file beginning with a valid Gadget-2 Type-1 or Type-2
/// Fortran binary header block.
pub fn is_gadget2_binary_file(path: &Path) -> bool {
    use std::io::Read;
    let Ok(mut f) = fs::File::open(path) else {
        return false;
    };
    let mut buf = [0u8; 280];
    let mut n = 0usize;
    while n < buf.len() {
        match f.read(&mut buf[n..]) {
            Ok(0) => break,
            Ok(k) => n += k,
            Err(_) => return false,
        }
    }
    is_gadget2_fortran_binary(&buf[..n]).is_some()
}

/// Returns `true` when `ext` is a purely numeric shard extension (e.g. `0`, `1` for `snapshot_000.0`).
pub fn is_numeric_shard_extension(ext: &str) -> bool {
    !ext.is_empty() && ext.bytes().all(|b| b.is_ascii_digit())
}

/// Returns `true` when `path` refers to a native snapshot format handled by the streaming
/// multi-file/native loader (`.cgs-snap`, `.npz`, `.hdf5`, `.h5`, `.athdf`, CGS1 `.bin`,
/// native RAMSES `output_XXXXX/` / `info_XXXXX.txt`, multi-file Gadget binary shard `snapshot_000.0`,
/// native Enzo parameter / `.hierarchy` outputs, or a multi-file `snapdir_*` / `AmrYt` directory).
pub fn is_native_snapshot_path(path: &Path) -> bool {
    if path.is_dir() {
        let Ok(shards) = crate::io::resolve_snapshot_shards(path) else {
            return false;
        };
        if shards.format == crate::io::FileFormat::AmrYt {
            if let Some(amr_file) = crate::io::multifile::detect_amr_output(path) {
                if is_ramses_info_filename(&amr_file) {
                    return has_native_ramses_binary_siblings(path)
                        && !has_ramses_text_table(&amr_file);
                }
            }
        }
        return true;
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "cgs-snap" | "cgs1" | "npz" | "hdf5" | "h5" | "athdf" => true,
        "bin" => is_cgs1_bin_file(path),
        "txt" => {
            is_ramses_info_filename(path)
                && path.parent().is_some_and(has_native_ramses_binary_siblings)
                && !has_ramses_text_table(path)
        }
        _ if is_numeric_shard_extension(&ext) => is_gadget2_binary_file(path),
        _ => crate::io::detect_enzo_param_file(path).is_some(),
    }
}

/// Returns `true` if `mapping` maps every populated field to its canonical native snapshot column.
pub fn is_default_native_mapping(mapping: &SchemaMapping) -> bool {
    let matches_opt = |field: &Option<String>, expected: &str| -> bool {
        match field.as_deref() {
            None => true,
            Some(v) => v == expected,
        }
    };
    mapping.x.as_deref() == Some("x_kpc")
        && mapping.y.as_deref() == Some("y_kpc")
        && mapping.z.as_deref() == Some("z_kpc")
        && mapping.density.as_deref() == Some("nh_cm3")
        && mapping.temperature.as_deref() == Some("temp_k")
        && matches_opt(&mapping.vx, "vx_kms")
        && matches_opt(&mapping.vy, "vy_kms")
        && matches_opt(&mapping.vz, "vz_kms")
        && matches_opt(&mapping.mass, "mass_msun")
        && matches_opt(&mapping.metallicity, "metallicity_zsun")
        && matches_opt(&mapping.hsml, "hsml_kpc")
        && matches_opt(&mapping.x_hi, "x_hi")
        && matches_opt(&mapping.electron_abundance, "ne_cm3")
        && matches_opt(&mapping.star_formation_rate, "sfr_msun_yr")
        && matches_opt(&mapping.bx, "bx_ug")
        && matches_opt(&mapping.by, "by_ug")
        && matches_opt(&mapping.bz, "bz_ug")
}

fn dataset_format_for_sim(sim: SimFormat) -> DatasetFormat {
    match sim {
        SimFormat::Swift => DatasetFormat::SwiftHdf5,
        SimFormat::Ramses => DatasetFormat::RamsesAmr,
        SimFormat::Enzo => DatasetFormat::EnzoAmr,
        _ => DatasetFormat::Gadget4Arepo,
    }
}

/// Compute [`ImportDiagnostics`] directly from a [`GasSnapshot`] without allocating `f64` column maps.
pub fn diagnostics_from_gas_snapshot(
    snap: &GasSnapshot,
    format: DatasetFormat,
    warnings: Vec<String>,
    elapsed_ms: f64,
) -> Result<ImportDiagnostics, UniversalImportError> {
    let n = snap.len();
    if n == 0 {
        return Err(UniversalImportError::EmptyDataset);
    }
    let mut bmin = [f64::INFINITY; 3];
    let mut bmax = [f64::NEG_INFINITY; 3];
    let mut total_gas_mass_msun = 0.0_f64;
    let mut log_nh_vals = Vec::with_capacity(n);
    let mut log_t_vals = Vec::with_capacity(n);
    let mut log_m_vals = Vec::with_capacity(n);

    for i in 0..n {
        if let Some(px) = snap.x_kpc.get(i).map(|&v| v as f64).filter(|v| v.is_finite()) {
            bmin[0] = bmin[0].min(px);
            bmax[0] = bmax[0].max(px);
        }
        if let Some(py) = snap.y_kpc.get(i).map(|&v| v as f64).filter(|v| v.is_finite()) {
            bmin[1] = bmin[1].min(py);
            bmax[1] = bmax[1].max(py);
        }
        if let Some(pz) = snap.z_kpc.get(i).map(|&v| v as f64).filter(|v| v.is_finite()) {
            bmin[2] = bmin[2].min(pz);
            bmax[2] = bmax[2].max(pz);
        }
        if let Some(m) = snap.mass_msun.get(i).map(|&v| v as f64).filter(|v| v.is_finite() && *v > 0.0) {
            total_gas_mass_msun += m;
        }
        if let Some(nh) = snap.nh_cm3.get(i).map(|&v| v as f64).filter(|v| v.is_finite()) {
            log_nh_vals.push(nh.max(1e-12).log10());
        }
        if let Some(t) = snap.temp_k.get(i).map(|&v| v as f64).filter(|v| v.is_finite()) {
            log_t_vals.push(t.max(1.0).log10());
        }
        if let Some(m) = snap.mass_msun.get(i).map(|&v| v as f64).filter(|v| v.is_finite()) {
            log_m_vals.push(m.max(1e-6).log10());
        }
    }
    for ax in 0..3 {
        if !bmin[ax].is_finite() {
            bmin[ax] = 0.0;
        }
        if !bmax[ax].is_finite() {
            bmax[ax] = 0.0;
        }
    }

    let log_nh_hist = build_histogram_1d_owned("log10 n_H", "cm^-3", log_nh_vals, 24);
    let log_temp_hist = build_histogram_1d_owned("log10 T", "K", log_t_vals, 24);
    let log_mass_hist = build_histogram_1d_owned("log10 M_cell", "Msun", log_m_vals, 20);
    let median_temp_k = 10.0_f64.powf(log_temp_hist.p50);
    let inferred_scale = infer_cosmic_scale(snap.meta.box_size_kpc, median_temp_k).to_string();

    Ok(ImportDiagnostics {
        dataset_name: snap.meta.name.clone(),
        format_id: format.id().into(),
        format_label: format.display_name().into(),
        num_gas_cells: n,
        num_dm_particles: 0,
        num_star_particles: snap.stars.as_ref().map_or(0, StarParticles::len),
        redshift: snap.meta.redshift,
        box_size_kpc: snap.meta.box_size_kpc,
        rvir_kpc: snap.meta.rvir_kpc,
        inferred_scale,
        bbox_min_kpc: bmin,
        bbox_max_kpc: bmax,
        total_gas_mass_msun,
        has_velocities: !snap.vx_kms.is_empty(),
        has_metallicity: !snap.metallicity_zsun.is_empty(),
        has_bfield: snap.has_bfield(),
        log_nh_hist,
        log_temp_hist,
        log_mass_hist,
        warnings,
        elapsed_ms,
        load_stats: None,
    })
}

fn load_native_snapshot_capped(
    path: &Path,
    max_cells: Option<usize>,
) -> Result<(GasSnapshot, Vec<String>, crate::io::StreamingLoadStats), UniversalImportError> {
    let effective_cap = max_cells
        .unwrap_or(DEFAULT_NATIVE_IMPORT_MAX_CELLS)
        .clamp(1, MAX_NATIVE_IMPORT_CELLS);
    let filter = crate::io::SubvolumeFilter {
        center_kpc: None,
        radius_kpc: None,
        max_cells: Some(effective_cap),
    };
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let (snap, stats) = if path.is_file() && ext == "bin" && is_cgs1_bin_file(path) {
        // as stored: `filter_subvolume` applies the cold-phase rule to the cells it keeps
        let raw = GasSnapshot::load_cgs1_file_as_stored(path).map_err(|e| {
            UniversalImportError::InvalidFormat(format!("Native CGS1 loader failed: {e}"))
        })?;
        raw.filter_subvolume(&filter)
    } else {
        GasSnapshot::load_multifile_subvolume(path, &filter).map_err(|e| {
            UniversalImportError::InvalidFormat(format!("Native snapshot loader failed: {e}"))
        })?
    };
    let mut warnings = stats.unit_warnings.clone();
    if stats.strided_by_budget || stats.raw_cells_scanned > snap.len() {
        warnings.push(format!(
            "Native snapshot capped to {} cells (max_cells = {}, scanned {} raw cells).",
            snap.len(),
            effective_cap,
            stats.raw_cells_scanned
        ));
    }
    Ok((snap, warnings, stats))
}

/// Fast-path native snapshot loader for `/api/import/load`: loads `.hdf5`, `.h5`, `.athdf`,
/// `.npz`, `.cgs-snap`, CGS1 `.bin`, or `snapdir_*` directly into a [`GasSnapshot`] with a
/// bounded `max_cells` budget and zero `f64` `BTreeMap` duplication, preserving all optional
/// physics blocks (`element_abundances`, `stars`, `black_holes`, `ne_cm3`, `sfr_msun_yr`,
/// `dust_msun`), galaxy frame (`xhat/yhat/lhat`), `periodic`, and `cosmology`.
pub fn load_native_snapshot_direct(
    path: &Path,
    max_cells: Option<usize>,
    dataset_name_override: Option<&str>,
) -> Result<(GasSnapshot, ImportDiagnostics), UniversalImportError> {
    if !path.exists() {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Path does not exist: {}",
            path.display()
        )));
    }
    let t0 = Instant::now();
    let (mut snap, warnings, load_stats) = load_native_snapshot_capped(path, max_cells)?;
    if let Some(name) = dataset_name_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        snap.meta.name = name.to_string();
    } else if snap.meta.name.is_empty() {
        snap.meta.name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("Native Snapshot")
            .to_string();
    }
    let format = dataset_format_for_sim(snap.meta.format);
    let mut diagnostics = diagnostics_from_gas_snapshot(
        &snap,
        format,
        warnings,
        t0.elapsed().as_secs_f64() * 1000.0,
    )?;
    diagnostics.load_stats = Some(load_stats);
    Ok((snap, diagnostics))
}

/// Parse a dataset from a local filesystem path (supports Tipsy, RAMSES `info_*.txt` + sibling hydro table,
/// Enzo, ECSV, CSV/TSV/IPAC, structured Gadget/SWIFT JSON, Gadget-2 `.snap` binary, and native
/// `.cgs-snap` / `.npz` / `.hdf5` / `.h5` / `.athdf` / `snapdir_*`).
pub fn parse_dataset_path(path: &Path) -> Result<ParsedRawDataset, UniversalImportError> {
    parse_dataset_path_with_sibling_check(path, &default_sibling_check)
}

/// Size ceiling for a RAMSES sibling hydro table read by [`parse_dataset_path`].
pub const MAX_SIBLING_TABLE_BYTES: u64 = 128 * 1024 * 1024;

/// Default check for sibling files: canonical path, regular file, at most
/// [`MAX_SIBLING_TABLE_BYTES`]. Servers pass their own check that also confines it to data roots.
fn default_sibling_check(p: &Path) -> Result<PathBuf, UniversalImportError> {
    let canonical = fs::canonicalize(p)?;
    let meta = fs::metadata(&canonical)?;
    if !meta.is_file() || meta.len() > MAX_SIBLING_TABLE_BYTES {
        return Err(UniversalImportError::InvalidFormat(format!(
            "RAMSES hydro table '{}' must be a regular file of at most {MAX_SIBLING_TABLE_BYTES} bytes",
            p.file_name().and_then(|s| s.to_str()).unwrap_or("?")
        )));
    }
    Ok(canonical)
}

/// [`parse_dataset_path`] with a caller-supplied check for sibling files (the RAMSES
/// `hydro_cells.csv` next to `info_XXXXX.txt`). The check returns the path to read; a sibling
/// that exists but fails the check is an error, never silently skipped.
pub fn parse_dataset_path_with_sibling_check(
    path: &Path,
    sibling_check: &dyn Fn(&Path) -> Result<PathBuf, UniversalImportError>,
) -> Result<ParsedRawDataset, UniversalImportError> {
    parse_dataset_path_with_options(path, None, sibling_check)
}

/// [`parse_dataset_path_with_sibling_check`] with an optional `max_cells` budget for native
/// snapshot formats (defaults to [`DEFAULT_NATIVE_IMPORT_MAX_CELLS`] when `None`).
pub fn parse_dataset_path_with_options(
    path: &Path,
    max_cells: Option<usize>,
    sibling_check: &dyn Fn(&Path) -> Result<PathBuf, UniversalImportError>,
) -> Result<ParsedRawDataset, UniversalImportError> {
    if !path.exists() {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Path does not exist: {}",
            path.display()
        )));
    }
    let filename = path.file_name().and_then(|s| s.to_str());

    // Native CGS1 / NPZ / HDF5 / Athena++ (.athdf) / snapdir_* direct path handling
    if is_native_snapshot_path(path) {
        let (snap, warnings, _) = load_native_snapshot_capped(path, max_cells)?;
        return Ok(parsed_raw_from_snapshot(
            snap,
            filename.unwrap_or("Native Snapshot"),
            warnings,
        ));
    }

    let bytes = fs::read(path)?;
    // If RAMSES info_XXXXX.txt has no inline # HYDRO_TABLE, check sibling hydro_*.csv / hydro_*.txt
    if let Ok(text) = std::str::from_utf8(&bytes) {
        let det = detect_dataset_format(filename, &bytes);
        if det.format == DatasetFormat::RamsesAmr && !text.contains("# HYDRO_TABLE") {
            if let Some(parent) = path.parent() {
                for cand in RAMSES_SIBLING_TABLES {
                    let p = parent.join(cand);
                    // symlink_metadata: a symlinked sibling must reach the check, not be followed here.
                    if p.symlink_metadata().is_ok() {
                        let checked = sibling_check(&p)?;
                        let hydro_txt = fs::read_to_string(&checked)?;
                        let combined = format!("{text}\n# HYDRO_TABLE\n{hydro_txt}");
                        return parse_ramses_dataset(&combined, filename.unwrap_or("RAMSES Snapshot"));
                    }
                }
            }
        }
    }

    parse_dataset_bytes(&bytes, filename)
}

/// Sibling hydro tables searched next to a RAMSES `info_XXXXX.txt`, in order.
const RAMSES_SIBLING_TABLES: [&str; 4] = ["hydro_cells.csv", "hydro_cells.txt", "hydro.csv", "hydro.txt"];

fn parsed_raw_from_snapshot(
    snap: GasSnapshot,
    label: &str,
    extra_notes: Vec<String>,
) -> ParsedRawDataset {
    let mut columns: BTreeMap<String, Vec<f64>> = BTreeMap::new();
    let to_f64 = |v: &[f32]| -> Vec<f64> { v.iter().map(|&x| x as f64).collect() };
    columns.insert("x_kpc".into(), to_f64(&snap.x_kpc));
    columns.insert("y_kpc".into(), to_f64(&snap.y_kpc));
    columns.insert("z_kpc".into(), to_f64(&snap.z_kpc));
    columns.insert("vx_kms".into(), to_f64(&snap.vx_kms));
    columns.insert("vy_kms".into(), to_f64(&snap.vy_kms));
    columns.insert("vz_kms".into(), to_f64(&snap.vz_kms));
    columns.insert("nh_cm3".into(), to_f64(&snap.nh_cm3));
    columns.insert("temp_k".into(), to_f64(&snap.temp_k));
    columns.insert("mass_msun".into(), to_f64(&snap.mass_msun));
    columns.insert("metallicity_zsun".into(), to_f64(&snap.metallicity_zsun));
    columns.insert("hsml_kpc".into(), to_f64(&snap.hsml_kpc));
    columns.insert("x_hi".into(), to_f64(&snap.x_hi));
    if snap.ne_cm3.len() == snap.len() {
        columns.insert("ne_cm3".into(), to_f64(&snap.ne_cm3));
    }
    if snap.sfr_msun_yr.len() == snap.len() {
        columns.insert("sfr_msun_yr".into(), to_f64(&snap.sfr_msun_yr));
    }
    if snap.has_bfield() {
        columns.insert("bx_ug".into(), to_f64(&snap.bx_ug));
        columns.insert("by_ug".into(), to_f64(&snap.by_ug));
        columns.insert("bz_ug".into(), to_f64(&snap.bz_ug));
    }

    let format = dataset_format_for_sim(snap.meta.format);

    let column_dtypes = columns
        .keys()
        .map(|k| (k.clone(), "float32".to_string()))
        .collect();
    let mut column_units = BTreeMap::new();
    for k in ["x_kpc", "y_kpc", "z_kpc", "hsml_kpc"] {
        column_units.insert(k.into(), "kpc".into());
    }
    for k in ["vx_kms", "vy_kms", "vz_kms"] {
        column_units.insert(k.into(), "km/s".into());
    }
    column_units.insert("nh_cm3".into(), "cm^-3".into());
    column_units.insert("temp_k".into(), "K".into());
    column_units.insert("mass_msun".into(), "Msun".into());
    column_units.insert("metallicity_zsun".into(), "Z_sun".into());
    if columns.contains_key("ne_cm3") {
        column_units.insert("ne_cm3".into(), "cm^-3".into());
    }
    if columns.contains_key("sfr_msun_yr") {
        column_units.insert("sfr_msun_yr".into(), "Msun/yr".into());
    }

    let dataset_name = if snap.meta.name.is_empty() {
        label.to_string()
    } else {
        snap.meta.name.clone()
    };
    let redshift = snap.meta.redshift;
    let box_size_kpc_hint = Some(snap.meta.box_size_kpc);
    let rvir_kpc_hint = Some(snap.meta.rvir_kpc);
    let periodic_hint = snap.meta.periodic;
    let num_star_particles = snap.stars.as_ref().map_or(0, StarParticles::len);
    let stars = snap.stars.clone();
    let mut inferred_units = UnitConversionSpec::from_preset(UnitPreset::AstroKpcMsunKms);
    inferred_units.cosmology = snap.meta.cosmology;
    let mut notes = vec!["Loaded via native pure-Rust snapshot reader.".into()];
    notes.extend(extra_notes);

    ParsedRawDataset {
        dataset_name,
        detection: FormatDetectionResult {
            format,
            format_id: format.id().into(),
            display_name: format.display_name().into(),
            confidence: 0.98,
            evidence: vec![format!("Loaded native snapshot ({} cells)", snap.len())],
            byte_order: None,
            delimiter: None,
        },
        columns,
        column_units,
        column_dtypes,
        redshift,
        box_size_kpc_hint,
        rvir_kpc_hint,
        periodic_hint,
        num_dm_particles: 0,
        num_star_particles,
        stars,
        native_snapshot: Some(snap),
        inferred_units,
        units_locked: true,
        notes,
    }
}

/// Build an [`ImportInspectionReport`] from a [`ParsedRawDataset`] with optional user overrides.
pub fn inspect_parsed_dataset(
    raw: &ParsedRawDataset,
    mapping_override: Option<&SchemaMapping>,
    units_override: Option<&UnitConversionSpec>,
) -> Result<ImportInspectionReport, UniversalImportError> {
    let col_names: Vec<String> = raw.columns.keys().cloned().collect();
    let mapping = mapping_override
        .cloned()
        .unwrap_or_else(|| suggest_schema_mapping(&col_names));
    let units = resolve_units_for_mapping(raw, &mapping, units_override);

    let discovered_columns: Vec<DiscoveredColumn> = raw
        .columns
        .iter()
        .map(|(cname, vals)| {
            summarize_column(
                cname,
                vals,
                raw.column_dtypes
                    .get(cname)
                    .map(String::as_str)
                    .unwrap_or("float64"),
                raw.column_units.get(cname).cloned(),
                target_for_column(&mapping, cname),
            )
        })
        .collect();

    let row_count = raw.columns.values().next().map_or(0, Vec::len);
    let preview_n = row_count.min(5);
    let mut preview_rows = Vec::with_capacity(preview_n);
    for r in 0..preview_n {
        let mut row_map = BTreeMap::new();
        for (cname, vals) in &raw.columns {
            let v = vals.get(r).copied().unwrap_or(0.0);
            row_map.insert(cname.clone(), if v.is_finite() { v } else { 0.0 });
        }
        preview_rows.push(row_map);
    }

    let (_snap, mut diagnostics) = convert_to_gas_snapshot(raw, &mapping, &units, None)?;
    diagnostics
        .warnings
        .extend(ignored_units_override_warning(raw, units_override));

    Ok(ImportInspectionReport {
        detection: raw.detection.clone(),
        dataset_name: raw.dataset_name.clone(),
        row_count,
        discovered_columns,
        suggested_mapping: mapping,
        suggested_units: units,
        units_locked: raw.units_locked,
        diagnostics,
        preview_rows,
        notes: raw.notes.clone(),
    })
}

// =============================================================================
// Built-in Authentic Multi-Code Demo Fixture Generators
// =============================================================================

/// Generate authentic serialized bytes + filename for any of the 6 built-in multi-code demo fixtures.
pub fn generate_demo_fixture_bytes(
    demo_id: &str,
) -> Result<(String, Vec<u8>), UniversalImportError> {
    match demo_id.trim().to_ascii_lowercase().as_str() {
        "swift_eagle" | "swift" => Ok((
            "eagle_L0025N0376_snap_0028.swift.json".into(),
            build_swift_eagle_fixture_json(2_400, 0x571F_7E46).into_bytes(),
        )),
        "gadget4_arepo" | "gadget4" | "arepo" => Ok((
            "snapshot_050_arepo_mhd.gadget.json".into(),
            build_gadget4_arepo_fixture_json(2_400, 0x6AD6_E740).into_bytes(),
        )),
        "ramses_disk" | "ramses" => Ok((
            "info_00042.txt".into(),
            build_ramses_disk_fixture_text(2_200, 0xA415_E500).into_bytes(),
        )),
        "enzo_filament" | "enzo" => Ok((
            "RD0036_filament.enzo".into(),
            build_enzo_filament_fixture_text(2_000, 0xE120_A418).into_bytes(),
        )),
        "tipsy_changa" | "tipsy" | "changa" => Ok((
            "h258_changa.001024.tipsy".into(),
            build_tipsy_changa_fixture_binary(1_800, 320, 240, true, 0x71F5_7001)?,
        )),
        "astropy_ecsv" | "ecsv" => Ok((
            "cgm_multiphase_clouds.ecsv".into(),
            build_astropy_ecsv_fixture_text(1_500, 0xEC50_C611).into_bytes(),
        )),
        other => Err(UniversalImportError::UnknownDemo(other.to_string())),
    }
}

/// Parse one of the 6 built-in demo fixtures directly through the universal format parser.
pub fn load_demo_raw_dataset(demo_id: &str) -> Result<ParsedRawDataset, UniversalImportError> {
    let (filename, bytes) = generate_demo_fixture_bytes(demo_id)?;
    parse_dataset_bytes(&bytes, Some(&filename))
}

fn build_swift_eagle_fixture_json(n: usize, seed: u64) -> String {
    let mut rng = SplitMix64::new(seed);
    let a = 0.8; // z = 0.25
    let h = 0.6777;
    let u_l = MPC_CM;
    let u_m = 1.0e10 * MSUN_G;
    let u_v = 1.0e5; // 1 km/s
    let u_rho = u_m / u_l.powi(3);

    let mut coords = Vec::with_capacity(n);
    let mut vels = Vec::with_capacity(n);
    let mut dens = Vec::with_capacity(n);
    let mut u_ints = Vec::with_capacity(n);
    let mut masses = Vec::with_capacity(n);
    let mut metals = Vec::with_capacity(n);
    let mut hsmls = Vec::with_capacity(n);

    for i in 0..n {
        let is_cool_cloud = i % 5 == 0;
        let r_phys_kpc = if is_cool_cloud {
            15.0 + 135.0 * rng.next_f64().powf(0.8)
        } else {
            8.0 + 230.0 * rng.next_f64().powf(0.55)
        };
        let cos_t = 2.0 * rng.next_f64() - 1.0;
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let phi = rng.next_f64() * std::f64::consts::TAU;

        let x_phys_kpc = r_phys_kpc * sin_t * phi.cos();
        let y_phys_kpc = r_phys_kpc * sin_t * phi.sin();
        let z_phys_kpc = r_phys_kpc * cos_t * if r_phys_kpc < 28.0 { 0.25 } else { 0.92 };

        // Convert physical kpc -> SWIFT comoving Mpc: x_code = (x_phys_kpc / 1000) / a
        coords.push([
            x_phys_kpc / (1000.0 * a),
            y_phys_kpc / (1000.0 * a),
            z_phys_kpc / (1000.0 * a),
        ]);

        let v_rot = 195.0 * (r_phys_kpc / (r_phys_kpc + 12.0));
        vels.push([
            -v_rot * phi.sin() + 35.0 * rng.next_normal(),
            v_rot * phi.cos() + 35.0 * rng.next_normal(),
            45.0 * rng.next_normal(),
        ]);

        let nh_phys = if is_cool_cloud {
            10.0_f64.powf(-2.1 + 0.65 * rng.next_normal()).clamp(1e-4, 0.5)
        } else {
            (0.04 * (r_phys_kpc / 25.0 + 0.35).powf(-1.9) * (0.7 + 0.6 * rng.next_f64()))
                .clamp(2e-6, 0.08)
        };
        let rho_phys_cgs = nh_phys * M_PROTON_G / DEFAULT_XH;
        // SWIFT comoving density code unit: rho_code = rho_phys * a^3 / u_rho
        dens.push(rho_phys_cgs * a.powi(3) / u_rho);

        let t_phys = if is_cool_cloud {
            10.0_f64.powf(4.25 + 0.25 * rng.next_normal()).clamp(6e3, 8e4)
        } else {
            10.0_f64.powf(6.15 - 0.22 * (r_phys_kpc / 120.0) + 0.20 * rng.next_normal())
                .clamp(1.2e5, 8e6)
        };
        let u_cgs = temp_k_to_internal_energy_cgs(t_phys, DEFAULT_GAMMA, DEFAULT_MU_IONIZED);
        // SWIFT stores comoving u (a-scale exponent -2): u_code = u_phys * a^2 / U_V^2
        u_ints.push(u_cgs * a * a / (u_v * u_v));

        masses.push(1.8e6 / 1.0e10);
        let z_sol = (0.85 * (-r_phys_kpc / 110.0).exp() + 0.08).clamp(0.02, 2.5);
        metals.push(z_sol * DEFAULT_SOLAR_Z);
        hsmls.push((2.5 + 0.04 * r_phys_kpc) / (1000.0 * a));
    }

    serde_json::json!({
        "name": "SWIFT EAGLE L0025 Halo (z = 0.25)",
        "sim_code": "SWIFT",
        "Header": {
            "BoxSize": 0.65,
            "Redshift": 0.25,
            "NumPart_DM": 18000,
            "NumPart_Stars": 4200
        },
        "Cosmology": {
            "ScaleFactor": a,
            "Redshift": 0.25,
            "HubbleParam": h
        },
        "Units": {
            "UnitLength_in_cm": u_l,
            "UnitMass_in_g": u_m,
            "UnitVelocity_in_cm_per_s": u_v
        },
        "PartType0": {
            "Coordinates": coords,
            "Velocities": vels,
            "Densities": dens,
            "InternalEnergies": u_ints,
            "Masses": masses,
            "SmoothedMetalMassFractions": metals,
            "SmoothingLengths": hsmls
        }
    })
    .to_string()
}

fn build_gadget4_arepo_fixture_json(n: usize, seed: u64) -> String {
    let mut rng = SplitMix64::new(seed);
    let a = 0.5; // z = 1.0
    let h = 0.6774;
    let u_l = KPC_CM;
    let u_m = 1.0e10 * MSUN_G;
    let u_v = 1.0e5;
    let u_rho = u_m / u_l.powi(3);

    let mut coords = Vec::with_capacity(n);
    let mut vels = Vec::with_capacity(n);
    let mut dens = Vec::with_capacity(n);
    let mut u_ints = Vec::with_capacity(n);
    let mut masses = Vec::with_capacity(n);
    let mut metals = Vec::with_capacity(n);
    let mut hsmls = Vec::with_capacity(n);
    let mut bfield = Vec::with_capacity(n);

    for i in 0..n {
        let is_disk = i % 3 == 0;
        let r_phys = if is_disk {
            2.0 + 26.0 * rng.next_f64().powf(0.75)
        } else {
            12.0 + 185.0 * rng.next_f64().powf(0.6)
        };
        let phi = rng.next_f64() * std::f64::consts::TAU;
        let cos_t = if is_disk {
            0.12 * rng.next_normal().clamp(-1.0, 1.0)
        } else {
            2.0 * rng.next_f64() - 1.0
        };
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();

        let x_phys = r_phys * sin_t * phi.cos();
        let y_phys = r_phys * sin_t * phi.sin();
        let z_phys = r_phys * cos_t;

        // Gadget-4 comoving ckpc/h: x_code = x_phys * h / a
        coords.push([x_phys * h / a, y_phys * h / a, z_phys * h / a]);

        let v_rot = 225.0 * (r_phys / (r_phys + 6.0));
        let vx_phys = -v_rot * phi.sin() + 40.0 * rng.next_normal();
        let vy_phys = v_rot * phi.cos() + 40.0 * rng.next_normal();
        let vz_phys = (if !is_disk && z_phys.abs() > 25.0 {
            115.0 * z_phys.signum()
        } else {
            0.0
        }) + 35.0 * rng.next_normal();
        // Gadget-4 peculiar velocity scaling: v_phys = v_code * sqrt(a) => v_code = v_phys / sqrt(a)
        vels.push([vx_phys / a.sqrt(), vy_phys / a.sqrt(), vz_phys / a.sqrt()]);

        let nh_phys = if is_disk {
            (0.45 * (-r_phys / 9.0).exp() + 0.008).clamp(1e-3, 1.8)
        } else {
            (0.025 * (r_phys / 22.0 + 0.4).powf(-1.85)).clamp(4e-6, 0.06)
        };
        let rho_phys_cgs = nh_phys * M_PROTON_G / DEFAULT_XH;
        // Gadget-4 rho_phys = rho_code * u_rho * h^2 / a^3
        dens.push(rho_phys_cgs * a.powi(3) / (u_rho * h * h));

        let t_phys = if is_disk {
            10.0_f64.powf(3.85 + 0.25 * rng.next_normal()).clamp(1.2e3, 4e4)
        } else {
            10.0_f64.powf(6.05 + 0.35 * rng.next_normal()).clamp(5e4, 1.2e7)
        };
        let u_cgs = temp_k_to_internal_energy_cgs(t_phys, DEFAULT_GAMMA, DEFAULT_MU_IONIZED);
        u_ints.push(u_cgs / (u_v * u_v));

        // Gadget-4 m_phys = m_code * 1e10 / h
        masses.push(8.5e5 * h / 1.0e10);
        let z_sol = if is_disk {
            (1.4 * (-r_phys / 22.0).exp() + 0.2).clamp(0.05, 3.0)
        } else {
            (0.55 * (-r_phys / 95.0).exp() + 0.05).clamp(0.01, 1.5)
        };
        metals.push(z_sol * DEFAULT_SOLAR_Z);
        hsmls.push((1.2 + 0.03 * r_phys) * h / a);

        // Gadget-4 comoving code B-field: B_phys_uG = B_code * (h / a^2) * sqrt(u_rho) * u_v * 1e6
        let b_code_to_ug = (h / (a * a)) * u_rho.sqrt() * u_v * 1.0e6;
        let b_mag_ug = (6.5 * (nh_phys * 10.0).sqrt()).clamp(0.05, 18.0);
        let b_mag = b_mag_ug / b_code_to_ug;
        bfield.push([-b_mag * phi.sin(), b_mag * phi.cos(), 0.25 * b_mag * rng.next_normal()]);
    }

    serde_json::json!({
        "name": "Gadget-4 / AREPO MHD Galaxy (z = 1.00)",
        "sim_code": "Gadget-4",
        "Header": {
            "BoxSize": 420.0 * h / a,
            "Time": a,
            "Redshift": 1.0,
            "HubbleParam": h,
            "UnitLength_in_cm": u_l,
            "UnitMass_in_g": u_m,
            "UnitVelocity_in_cm_per_s": u_v,
            "NumPart_DM": 24000,
            "NumPart_Stars": 6400
        },
        "PartType0": {
            "Coordinates": coords,
            "Velocities": vels,
            "Density": dens,
            "InternalEnergy": u_ints,
            "Masses": masses,
            "GFM_Metallicity": metals,
            "SmoothingLength": hsmls,
            "MagneticField": bfield
        }
    })
    .to_string()
}

fn build_ramses_disk_fixture_text(n: usize, seed: u64) -> String {
    let mut rng = SplitMix64::new(seed);
    let unit_l = 32.0 * KPC_CM; // 32 kpc ISM disk box
    let unit_d = 1.672_621_923_69e-24 / DEFAULT_XH; // 1 code density = 1 cm^-3 n_H
    let unit_v = 1.0e7; // 100 km/s
    let unit_t = unit_l / unit_v;
    let aexp = 1.0 / 1.05;

    let mut out = format!(
        "ncpu        =           64\n\
ndim        =            3\n\
levelmin    =            6\n\
levelmax    =           13\n\
boxlen      =  1.000000000000000E+00\n\
time        =  1.312000000000000E+01\n\
aexp        =  {aexp:.12E}\n\
H0          =  6.774000000000000E+01\n\
omega_m     =  3.089000000000000E-01\n\
omega_l     =  6.911000000000000E-01\n\
unit_l      =  {unit_l:.12E}\n\
unit_d      =  {unit_d:.12E}\n\
unit_t      =  {unit_t:.12E}\n\
# HYDRO_TABLE\n\
x,y,z,vx,vy,vz,rho,P,Z,dx\n"
    );

    out.reserve(n * 112);
    let p_prefac = K_BOLTZMANN_CGS / (DEFAULT_MU_IONIZED * M_PROTON_G * unit_v * unit_v);
    let ln10 = std::f64::consts::LN_10;

    for i in 0..n {
        let arm = (i % 2) as f64 * std::f64::consts::PI;
        let r_kpc = 0.6 + 13.5 * rng.next_f64().powf(0.8);
        let theta = arm + 0.42 * r_kpc + 0.45 * rng.next_normal();
        let z_kpc = (0.35 + 0.06 * r_kpc) * rng.next_normal();
        let (sin_t, cos_t) = theta.sin_cos();
        let x_kpc = r_kpc * cos_t;
        let y_kpc = r_kpc * sin_t;

        // RAMSES box coordinates in [0, 1] centered at 0.5
        let x_code = (0.5 + x_kpc / 32.0).clamp(0.01, 0.99);
        let y_code = (0.5 + y_kpc / 32.0).clamp(0.01, 0.99);
        let z_code = (0.5 + z_kpc / 32.0).clamp(0.01, 0.99);

        let v_rot = 210.0 * (r_kpc / (r_kpc + 2.2));
        let vx_code = (-v_rot * sin_t + 14.0 * rng.next_normal()) * 0.01;
        let vy_code = (v_rot * cos_t + 14.0 * rng.next_normal()) * 0.01;
        let vz_code = (12.0 * rng.next_normal()) * 0.01;

        let is_hot_bubble = i % 7 == 0;
        let nh = if is_hot_bubble {
            ((-2.2 + 0.35 * rng.next_normal()) * ln10).exp().clamp(1e-3, 0.05)
        } else {
            (4.5 * (-r_kpc / 4.2 - z_kpc.abs() * 2.0).exp() + 0.02).clamp(0.01, 25.0)
        };
        let rho_code = nh; // because unit_d = m_p / X_H
        let temp_k = if is_hot_bubble {
            ((5.8 + 0.3 * rng.next_normal()) * ln10).exp().clamp(8e4, 4e6)
        } else {
            ((3.35 + 0.35 * rng.next_normal()) * ln10).exp().clamp(150.0, 2.5e4)
        };
        // P_code = rho_code * (T_K * k_B / (mu * m_p)) / unit_v^2
        let p_code = rho_code * temp_k * p_prefac;
        let z_mass_frac = (1.6 * (-r_kpc / 11.0).exp() + 0.35).clamp(0.1, 2.5) * DEFAULT_SOLAR_Z;
        let dx_code = if r_kpc < 5.0 { 1.0 / 256.0 } else { 1.0 / 128.0 };

        let _ = writeln!(
            out,
            "{x_code:.6},{y_code:.6},{z_code:.6},{vx_code:.5},{vy_code:.5},{vz_code:.5},{rho_code:.6e},{p_code:.6e},{z_mass_frac:.6e},{dx_code:.6}"
        );
    }
    out
}

fn build_enzo_filament_fixture_text(n: usize, seed: u64) -> String {
    let mut rng = SplitMix64::new(seed);
    let length_units = 6.0 * MPC_CM; // 6 Mpc = 6000 kpc IGM cosmic filament
    let density_units = 1.0e-28_f64;
    let velocity_units = 1.0e7_f64; // 100 km/s
    let time_units = length_units / velocity_units;

    let mut out = format!(
        "InitialCycleNumber          = 0\n\
CosmologyCurrentRedshift    = 2.000000\n\
CosmologyHubbleConstantNow  = 0.677400\n\
CosmologyOmegaMatterNow     = 0.308900\n\
CosmologyOmegaLambdaNow     = 0.691100\n\
LengthUnits                 = {length_units:.12e}\n\
DensityUnits                = {density_units:.12e}\n\
TimeUnits                   = {time_units:.12e}\n\
VelocityUnits               = {velocity_units:.12e}\n\
DomainLeftEdge              = 0.0 0.0 0.0\n\
DomainRightEdge             = 1.0 1.0 1.0\n\
TopGridDimensions           = 64 64 64\n\
# ENZO_GRIDS\n\
level,x,y,z,dx,x-velocity,y-velocity,z-velocity,Density,Temperature,Metallicity\n"
    );
    out.reserve(n * 112);
    let nh_to_rho_code = (M_PROTON_G / DEFAULT_XH) / density_units;
    let ln10 = std::f64::consts::LN_10;

    for i in 0..n {
        let s = rng.next_f64() - 0.5; // along main filament spine
        let is_node = i % 10 == 0;
        let (x_c, y_c, z_c, level) = if is_node {
            let r = 0.045 * rng.next_f64().powf(0.6);
            let th = rng.next_f64() * std::f64::consts::TAU;
            let (sin_th, cos_th) = th.sin_cos();
            let cz = 2.0 * rng.next_f64() - 1.0;
            let sz = (1.0 - cz * cz).max(0.0).sqrt();
            (0.5 + r * sz * cos_th, 0.5 + r * sz * sin_th, 0.5 + r * cz, 3)
        } else {
            let perp_r = 0.085 * rng.next_f64().powf(0.7);
            let phi = rng.next_f64() * std::f64::consts::TAU;
            let (sin_p, cos_p) = phi.sin_cos();
            let wave = 0.08 * (s * std::f64::consts::TAU).sin();
            (
                (0.5 + 0.85 * s).clamp(0.02, 0.98),
                (0.5 + wave + perp_r * cos_p).clamp(0.02, 0.98),
                (0.5 - 0.5 * wave + perp_r * sin_p).clamp(0.02, 0.98),
                if perp_r < 0.035 { 2 } else { 1 },
            )
        };
        let dx = 1.0 / (32.0 * (1u32 << level as u32) as f64);
        let vx = -1.2 * (x_c - 0.5) + 0.45 * rng.next_normal();
        let vy = -1.6 * (y_c - 0.5) + 0.45 * rng.next_normal();
        let vz = -1.6 * (z_c - 0.5) + 0.45 * rng.next_normal();

        let nh = if is_node {
            ((-3.3 + 0.4 * rng.next_normal()) * ln10).exp().clamp(5e-5, 5e-2)
        } else {
            ((-4.7 + 0.55 * rng.next_normal()) * ln10).exp().clamp(2e-6, 3e-3)
        };
        let rho_code = nh * nh_to_rho_code;
        let temp_k = if is_node {
            ((5.7 + 0.35 * rng.next_normal()) * ln10).exp().clamp(5e4, 8e6)
        } else {
            ((4.35 + 0.35 * rng.next_normal()) * ln10).exp().clamp(6e3, 4e5)
        };
        let z_frac = (if is_node { 0.12 } else { 0.015 } * (0.5 + rng.next_f64())) * DEFAULT_SOLAR_Z;

        let _ = writeln!(
            out,
            "{level},{x_c:.6},{y_c:.6},{z_c:.6},{dx:.6},{vx:.5},{vy:.5},{vz:.5},{rho_code:.6e},{temp_k:.2},{z_frac:.6e}"
        );
    }
    out
}

fn build_tipsy_changa_fixture_binary(
    nsph: usize,
    ndark: usize,
    nstar: usize,
    big_endian: bool,
    seed: u64,
) -> Result<Vec<u8>, UniversalImportError> {
    let mut rng = SplitMix64::new(seed);
    let mut gas = Vec::with_capacity(nsph);
    for i in 0..nsph {
        let is_core = i % 4 == 0;
        let r = if is_core {
            0.5 + 14.0 * rng.next_f64().powf(0.7)
        } else {
            8.0 + 75.0 * rng.next_f64().powf(0.65)
        };
        let cos_t = 2.0 * rng.next_f64() - 1.0;
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let phi = rng.next_f64() * std::f64::consts::TAU;
        let x = (r * sin_t * phi.cos()) as f32;
        let y = (r * sin_t * phi.sin()) as f32;
        let z = (r * cos_t * if is_core { 0.45 } else { 0.9 }) as f32;

        let v_circ = 72.0 * (r / (r + 3.5));
        let vx = (-v_circ * phi.sin() + 18.0 * rng.next_normal()) as f32;
        let vy = (v_circ * phi.cos() + 18.0 * rng.next_normal()) as f32;
        let vz = (22.0 * rng.next_normal()) as f32;

        let nh = if is_core {
            (0.18 * (-r / 6.0).exp() + 0.004).clamp(1e-3, 0.8)
        } else {
            (0.008 * (r / 15.0 + 0.3).powf(-1.7)).clamp(2e-5, 0.03)
        };
        let rho_cgs = (nh * M_PROTON_G / DEFAULT_XH) as f32;
        let temp = if is_core {
            10.0_f64.powf(3.9 + 0.22 * rng.next_normal()).clamp(1.2e3, 3e4) as f32
        } else {
            10.0_f64.powf(5.35 + 0.28 * rng.next_normal()).clamp(3e4, 1.5e6) as f32
        };
        gas.push(TipsyGasParticle {
            mass: 2.4e4,
            pos: [x, y, z],
            vel: [vx, vy, vz],
            rho: rho_cgs,
            temp,
            hsmooth: (0.65 + 0.035 * r) as f32,
            metals: ((0.22 * (-r / 35.0).exp() + 0.03) * DEFAULT_SOLAR_Z) as f32,
            phi: -1200.0,
        });
    }

    let mut dark = Vec::with_capacity(ndark);
    for _ in 0..ndark {
        let r = 5.0 + 95.0 * rng.next_f64().sqrt();
        let cos_t = 2.0 * rng.next_f64() - 1.0;
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let phi = rng.next_f64() * std::f64::consts::TAU;
        dark.push(TipsyDarkParticle {
            mass: 1.5e5,
            pos: [
                (r * sin_t * phi.cos()) as f32,
                (r * sin_t * phi.sin()) as f32,
                (r * cos_t) as f32,
            ],
            vel: [
                (45.0 * rng.next_normal()) as f32,
                (45.0 * rng.next_normal()) as f32,
                (45.0 * rng.next_normal()) as f32,
            ],
            eps: 0.25,
            phi: -1500.0,
        });
    }

    let mut stars = Vec::with_capacity(nstar);
    for _ in 0..nstar {
        let r = 0.2 + 9.5 * rng.next_f64().powf(0.8);
        let phi = rng.next_f64() * std::f64::consts::TAU;
        let z = (0.45 * rng.next_normal()) as f32;
        stars.push(TipsyStarParticle {
            mass: 1.2e4,
            pos: [(r * phi.cos()) as f32, (r * phi.sin()) as f32, z],
            vel: [
                (-65.0 * phi.sin()) as f32,
                (65.0 * phi.cos()) as f32,
                (12.0 * rng.next_normal()) as f32,
            ],
            metals: (0.28 * DEFAULT_SOLAR_Z) as f32,
            tform: (4.0 + 8.5 * rng.next_f64()) as f32,
            eps: 0.12,
            phi: -1800.0,
        });
    }

    let hdr = TipsyHeader {
        time: 1.0,
        nbodies: (nsph + ndark + nstar) as i32,
        ndim: 3,
        nsph: nsph as i32,
        ndark: ndark as i32,
        nstar: nstar as i32,
        pad: 0,
    };
    write_tipsy_binary(&hdr, &gas, &dark, &stars, big_endian)
}

fn build_astropy_ecsv_fixture_text(n: usize, seed: u64) -> String {
    let mut rng = SplitMix64::new(seed);
    let mut out = String::from(
        "# %ECSV 1.0\n\
# ---\n\
# datatype:\n\
# - {name: x, unit: kpc, datatype: float64}\n\
# - {name: y, unit: kpc, datatype: float64}\n\
# - {name: z, unit: kpc, datatype: float64}\n\
# - {name: vx, unit: km/s, datatype: float64}\n\
# - {name: vy, unit: km/s, datatype: float64}\n\
# - {name: vz, unit: km/s, datatype: float64}\n\
# - {name: n_H, unit: cm**-3, datatype: float64}\n\
# - {name: T_K, unit: K, datatype: float64}\n\
# - {name: mass, unit: Msun, datatype: float64}\n\
# - {name: Z_sun, unit: Zsun, datatype: float64}\n\
# - {name: hsml, unit: kpc, datatype: float64}\n\
# - {name: bx_ug, unit: uG, datatype: float64}\n\
# - {name: by_ug, unit: uG, datatype: float64}\n\
# - {name: bz_ug, unit: uG, datatype: float64}\n\
# delimiter: ','\n\
# redshift: 0.15\n\
# box_size_kpc: 320.0\n\
# schema: astropy-2.0\n\
x,y,z,vx,vy,vz,n_H,T_K,mass,Z_sun,hsml,bx_ug,by_ug,bz_ug\n",
    );

    out.reserve(n * 128);
    let ln10 = std::f64::consts::LN_10;
    for i in 0..n {
        let is_clump = i % 3 == 0;
        let r = if is_clump {
            18.0 + 115.0 * rng.next_f64().powf(0.85)
        } else {
            10.0 + 145.0 * rng.next_f64().powf(0.6)
        };
        let cos_t = 2.0 * rng.next_f64() - 1.0;
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let phi = rng.next_f64() * std::f64::consts::TAU;
        let (sin_p, cos_p) = phi.sin_cos();
        let x = r * sin_t * cos_p;
        let y = r * sin_t * sin_p;
        let z = r * cos_t;

        let vx = -140.0 * sin_p + 45.0 * rng.next_normal();
        let vy = 140.0 * cos_p + 45.0 * rng.next_normal();
        let vz = 55.0 * rng.next_normal();

        let nh = if is_clump {
            ((-1.9 + 0.45 * rng.next_normal()) * ln10).exp().clamp(5e-4, 0.4)
        } else {
            ((-3.6 + 0.4 * rng.next_normal()) * ln10).exp().clamp(5e-6, 0.01)
        };
        let temp = if is_clump {
            ((4.15 + 0.22 * rng.next_normal()) * ln10).exp().clamp(5e3, 6e4)
        } else {
            ((5.95 + 0.25 * rng.next_normal()) * ln10).exp().clamp(1e5, 5e6)
        };
        let mass = if is_clump { 2.5e5 } else { 1.4e6 };
        let zsun = (0.75 * (-r / 90.0).exp() + 0.1).clamp(0.05, 2.0);
        let hsml = 1.8 + 0.025 * r;
        let bmag = (3.5 * (nh * 100.0).powf(0.45)).clamp(0.05, 10.0);
        let bx = -bmag * sin_p;
        let by = bmag * cos_p;
        let bz = 0.2 * bmag * rng.next_normal();

        let _ = writeln!(
            out,
            "{x:.4},{y:.4},{z:.4},{vx:.3},{vy:.3},{vz:.3},{nh:.6e},{temp:.2},{mass:.4e},{zsun:.4},{hsml:.3},{bx:.4},{by:.4},{bz:.4}"
        );
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rounded_length_unit_is_read_as_exact() {
        for (wrote, exact) in [(3.085678e21, KPC_CM), (3.086e21, KPC_CM), (3.08568e24, MPC_CM), (3.09e18, 3.09e18), (1.0, 1.0)] {
            assert_eq!(exact_length_unit(wrote), exact, "{wrote}");
        }
        let tng = r#"{"sim_code":"Gadget-4","Header":{"Time":1.0,"HubbleParam":0.6774,"UnitLength_in_cm":3.085678e21},"PartType0":{"Coordinates":[[1,2,3]],"Density":[1e-5],"InternalEnergy":[100]}}"#;
        let raw = parse_dataset_bytes(tng.as_bytes(), Some("snap.gadget.json")).unwrap();
        assert_eq!(inspect_parsed_dataset(&raw, None, None).unwrap().suggested_units.unit_length_cm, KPC_CM);
    }

    fn assert_rel_close(got: f64, expected: f64, tol: f64, label: &str) {
        let denom = expected.abs().max(1e-30);
        let rel = (got - expected).abs() / denom;
        assert!(
            rel < tol,
            "{label}: got {got:.8e}, expected {expected:.8e} (rel err {rel:.3e} >= {tol:.3e})"
        );
    }

    #[test]
    fn test_tipsy_binary_be_and_le_exact_roundtrip() {
        let target_nh = 0.25_f64;
        let target_rho = (target_nh * M_PROTON_G / DEFAULT_XH) as f32;
        let target_temp = 1.45e4_f32;
        let target_zsun = 0.65_f64;
        let hdr = TipsyHeader {
            time: 0.8,
            nbodies: 3,
            ndim: 3,
            nsph: 1,
            ndark: 1,
            nstar: 1,
            pad: 0,
        };
        let gas = vec![TipsyGasParticle {
            mass: 1.25e5,
            pos: [12.5, -4.25, 8.75],
            vel: [45.0, -30.5, 18.25],
            rho: target_rho,
            temp: target_temp,
            hsmooth: 1.5,
            metals: (target_zsun * DEFAULT_SOLAR_Z) as f32,
            phi: -500.0,
        }];
        let dark = vec![TipsyDarkParticle {
            mass: 5.0e5,
            pos: [2.0, 3.0, -1.0],
            vel: [10.0, -5.0, 2.0],
            eps: 0.2,
            phi: -800.0,
        }];
        let stars = vec![TipsyStarParticle {
            mass: 3.0e4,
            pos: [-1.5, 0.5, 0.25],
            vel: [20.0, 15.0, -3.0],
            metals: (0.8 * DEFAULT_SOLAR_Z) as f32,
            tform: 6.5,
            eps: 0.1,
            phi: -900.0,
        }];

        for big_endian in [true, false] {
            let bin = write_tipsy_binary(&hdr, &gas, &dark, &stars, big_endian).unwrap();
            let det = detect_dataset_format(Some("halo.tipsy"), &bin);
            assert_eq!(det.format, DatasetFormat::TipsyBinary);
            assert_eq!(
                det.byte_order.as_deref(),
                Some(if big_endian { "big_endian" } else { "little_endian" })
            );

            let raw = parse_dataset_bytes(&bin, Some("halo.tipsy")).unwrap();
            let report = inspect_parsed_dataset(&raw, None, None).unwrap();
            let (snap, diag) =
                convert_to_gas_snapshot(&raw, &report.suggested_mapping, &report.suggested_units, None)
                    .unwrap();

            assert_eq!(snap.len(), 1);
            assert_eq!(diag.num_dm_particles, 1);
            assert_eq!(diag.num_star_particles, 1);
            assert_rel_close(snap.x_kpc[0] as f64, 12.5, 1e-5, "tipsy x_kpc");
            assert_rel_close(snap.y_kpc[0] as f64, -4.25, 1e-5, "tipsy y_kpc");
            assert_rel_close(snap.z_kpc[0] as f64, 8.75, 1e-5, "tipsy z_kpc");
            assert_rel_close(snap.vx_kms[0] as f64, 45.0, 1e-5, "tipsy vx_kms");
            assert_rel_close(snap.nh_cm3[0] as f64, target_nh, 1e-5, "tipsy n_H");
            assert_rel_close(snap.temp_k[0] as f64, target_temp as f64, 1e-5, "tipsy T_K");
            assert_rel_close(snap.mass_msun[0] as f64, 1.25e5, 1e-5, "tipsy mass_msun");
            assert_rel_close(snap.metallicity_zsun[0] as f64, target_zsun, 1e-5, "tipsy Z_sun");
            assert_rel_close(snap.meta.redshift, 0.25, 1e-5, "tipsy redshift");
            assert!(snap.stars.as_ref().is_some_and(|s| s.len() == 1));
        }
    }

    #[test]
    fn test_ramses_info_and_hydro_exact_unit_recovery() {
        let unit_l = 50.0 * KPC_CM;
        let unit_d = 2.0e-24;
        let unit_v = 2.0e7; // 200 km/s
        let unit_t = unit_l / unit_v;
        let target_nh = 1.5_f64;
        let target_t = 3.2e5_f64;
        let rho_code = (target_nh * M_PROTON_G / DEFAULT_XH) / unit_d;
        let p_code = rho_code
            * (target_t * K_BOLTZMANN_CGS / (DEFAULT_MU_IONIZED * M_PROTON_G))
            / (unit_v * unit_v);
        let z_sol = 0.42_f64;

        let payload = format!(
            "ncpu = 8\nndim = 3\nlevelmin = 6\nlevelmax = 12\n\
             boxlen = 1.0\naexp = 0.5\nH0 = 67.74\n\
             unit_l = {unit_l:.12e}\nunit_d = {unit_d:.12e}\nunit_t = {unit_t:.12e}\n\
             # HYDRO_TABLE\n\
             x,y,z,vx,vy,vz,rho,P,Z,dx\n\
             -0.1,0.2,-0.3,0.5,-0.25,0.75,{rho_code:.12e},{p_code:.12e},{z_frac:.12e},0.02\n",
            z_frac = z_sol * DEFAULT_SOLAR_Z
        );

        let det = detect_dataset_format(Some("info_00010.txt"), payload.as_bytes());
        assert_eq!(det.format, DatasetFormat::RamsesAmr);

        let raw = parse_dataset_bytes(payload.as_bytes(), Some("info_00010.txt")).unwrap();
        let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
        let (snap, _) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None)
                .unwrap();

        assert_rel_close(snap.x_kpc[0] as f64, -5.0, 1e-5, "ramses x_kpc");
        assert_rel_close(snap.y_kpc[0] as f64, 10.0, 1e-5, "ramses y_kpc");
        assert_rel_close(snap.vx_kms[0] as f64, 100.0, 1e-5, "ramses vx_kms");
        assert_rel_close(snap.vy_kms[0] as f64, -50.0, 1e-5, "ramses vy_kms");
        assert_rel_close(snap.nh_cm3[0] as f64, target_nh, 1e-5, "ramses n_H");
        assert_rel_close(snap.temp_k[0] as f64, target_t, 1e-5, "ramses T_K");
        assert_rel_close(snap.metallicity_zsun[0] as f64, z_sol, 1e-5, "ramses Z_sun");
        assert_rel_close(snap.meta.redshift, 1.0, 1e-5, "ramses redshift");
    }

    #[test]
    fn test_enzo_param_and_grid_exact_unit_recovery() {
        let length_units = 2.0 * MPC_CM; // 2000 kpc
        let density_units = 1.0e-26;
        let velocity_units = 1.5e7; // 150 km/s
        let time_units = length_units / velocity_units;
        let target_nh = 4.2e-3_f64;
        let rho_code = (target_nh * M_PROTON_G / DEFAULT_XH) / density_units;

        let payload = format!(
            "CosmologyCurrentRedshift = 2.5\n\
             CosmologyHubbleConstantNow = 0.70\n\
             LengthUnits = {length_units:.12e}\n\
             DensityUnits = {density_units:.12e}\n\
             TimeUnits = {time_units:.12e}\n\
             DomainRightEdge = 1.0 1.0 1.0\n\
             # ENZO_GRIDS\n\
             level,x,y,z,dx,x-velocity,y-velocity,z-velocity,Density,Temperature,Metallicity\n\
             2,-0.1,0.25,-0.05,0.01,1.0,-0.5,0.25,{rho_code:.12e},65000.0,{z_frac:.12e}\n",
            z_frac = 0.15 * DEFAULT_SOLAR_Z
        );

        let det = detect_dataset_format(Some("RD0020.enzo"), payload.as_bytes());
        assert_eq!(det.format, DatasetFormat::EnzoAmr);

        let raw = parse_dataset_bytes(payload.as_bytes(), Some("RD0020.enzo")).unwrap();
        let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
        let (snap, _) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None)
                .unwrap();

        assert_rel_close(snap.x_kpc[0] as f64, -200.0, 1e-5, "enzo x_kpc");
        assert_rel_close(snap.y_kpc[0] as f64, 500.0, 1e-5, "enzo y_kpc");
        assert_rel_close(snap.vx_kms[0] as f64, 150.0, 1e-5, "enzo vx_kms");
        assert_rel_close(snap.nh_cm3[0] as f64, target_nh, 1e-5, "enzo n_H");
        assert_rel_close(snap.temp_k[0] as f64, 65_000.0, 1e-5, "enzo T_K");
        assert_rel_close(snap.metallicity_zsun[0] as f64, 0.15, 1e-5, "enzo Z_sun");
        assert_rel_close(snap.meta.redshift, 2.5, 1e-5, "enzo z");
        assert_eq!(snap.meta.format, SimFormat::Enzo);
        assert_eq!(crate::fits_export::fits_simcode_label(snap.meta.format), "Enzo");
    }

    #[test]
    fn test_astropy_ecsv_and_csv_tsv_exact_units() {
        let ecsv = "\
# %ECSV 1.0
# ---
# datatype:
# - {name: x, unit: Mpc, datatype: float64}
# - {name: y, unit: Mpc, datatype: float64}
# - {name: z, unit: Mpc, datatype: float64}
# - {name: vx, unit: cm/s, datatype: float64}
# - {name: vy, unit: cm/s, datatype: float64}
# - {name: vz, unit: cm/s, datatype: float64}
# - {name: rho, unit: g / cm**3, datatype: float64}
# - {name: T, unit: eV, datatype: float64}
# - {name: mass, unit: Msun, datatype: float64}
# - {name: Z, unit: Zsun, datatype: float64}
# delimiter: ','
# redshift: 0.35
x,y,z,vx,vy,vz,rho,T,mass,Z
-0.05,0.12,-0.08,1.2e7,-5.0e6,3.0e6,2.2008183206447368e-26,10.0,5.0e5,0.75
";
        let det = detect_dataset_format(Some("clouds.ecsv"), ecsv.as_bytes());
        assert_eq!(det.format, DatasetFormat::AstropyEcsv);

        let raw = parse_dataset_bytes(ecsv.as_bytes(), Some("clouds.ecsv")).unwrap();
        let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
        let (snap, _) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None)
                .unwrap();

        assert_rel_close(snap.x_kpc[0] as f64, -50.0, 1e-5, "ecsv Mpc->kpc");
        assert_rel_close(snap.y_kpc[0] as f64, 120.0, 1e-5, "ecsv Mpc->kpc");
        assert_rel_close(snap.z_kpc[0] as f64, -80.0, 1e-5, "ecsv Mpc->kpc");
        assert_rel_close(snap.vx_kms[0] as f64, 120.0, 1e-5, "ecsv cm/s->km/s");
        assert_rel_close(snap.nh_cm3[0] as f64, 0.01, 1e-5, "ecsv rho->n_H");
        assert_rel_close(snap.temp_k[0] as f64, 10.0 * KELVIN_PER_EV, 1e-5, "ecsv eV->K");
        assert_rel_close(snap.metallicity_zsun[0] as f64, 0.75, 1e-5, "ecsv Z_sun");

        // TSV auto-delimiter test
        let tsv = "x\ty\tz\tnh_cm3\ttemp_k\tmass\n-10.0\t20.0\t-5.0\t0.05\t25000.0\t1e6\n";
        let raw_tsv = parse_dataset_bytes(tsv.as_bytes(), Some("sample.tsv")).unwrap();
        assert_eq!(raw_tsv.detection.format, DatasetFormat::TabularCsvTsv);
        assert_eq!(raw_tsv.detection.delimiter.as_deref(), Some("\t"));
        let rep_tsv = inspect_parsed_dataset(&raw_tsv, None, None).unwrap();
        let (snap_tsv, _) = convert_to_gas_snapshot(
            &raw_tsv,
            &rep_tsv.suggested_mapping,
            &rep_tsv.suggested_units,
            None,
        )
        .unwrap();
        assert_rel_close(snap_tsv.nh_cm3[0] as f64, 0.05, 1e-5, "tsv nh");
        assert_rel_close(snap_tsv.temp_k[0] as f64, 25_000.0, 1e-5, "tsv T");
    }

    #[test]
    fn test_gadget4_and_swift_comoving_and_u_to_t_exact() {
        let a = 0.5_f64;
        let h = 0.6774_f64;
        let target_x = 40.0_f64;
        let target_nh = 0.02_f64;
        let target_t = 8.5e5_f64;
        let target_m = 1.2e6_f64;
        let u_l = KPC_CM;
        let u_m = 1.0e10 * MSUN_G;
        let u_v = 1.0e5;
        let u_rho = u_m / u_l.powi(3);

        let x_code = target_x * h / a;
        let rho_code = (target_nh * M_PROTON_G / DEFAULT_XH) * a.powi(3) / (u_rho * h * h);
        let u_code =
            temp_k_to_internal_energy_cgs(target_t, DEFAULT_GAMMA, DEFAULT_MU_IONIZED) / (u_v * u_v);
        let m_code = target_m * h / 1.0e10;

        let gadget_json = serde_json::json!({
            "name": "ExactGadget4",
            "sim_code": "Gadget-4",
            "Header": {
                "Time": a,
                "Redshift": 1.0,
                "HubbleParam": h,
                "UnitLength_in_cm": u_l,
                "UnitMass_in_g": u_m,
                "UnitVelocity_in_cm_per_s": u_v
            },
            "PartType0": {
                "Coordinates": [[x_code, -x_code, 0.0]],
                "Velocities": [[100.0 / a.sqrt(), 0.0, 0.0]],
                "Density": [rho_code],
                "InternalEnergy": [u_code],
                "Masses": [m_code],
                "GFM_Metallicity": [0.5 * DEFAULT_SOLAR_Z]
            }
        })
        .to_string();

        let raw = parse_dataset_bytes(gadget_json.as_bytes(), Some("snap.gadget.json")).unwrap();
        assert_eq!(raw.detection.format, DatasetFormat::Gadget4Arepo);
        let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
        let (snap, _) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None)
                .unwrap();

        assert_rel_close(snap.x_kpc[0] as f64, target_x, 1e-5, "gadget4 x_kpc");
        assert_rel_close(snap.vx_kms[0] as f64, 100.0, 1e-5, "gadget4 vx_kms");
        assert_rel_close(snap.nh_cm3[0] as f64, target_nh, 1e-5, "gadget4 n_H");
        assert_rel_close(snap.temp_k[0] as f64, target_t, 1e-5, "gadget4 u->T");
        assert_rel_close(snap.mass_msun[0] as f64, target_m, 1e-5, "gadget4 mass");
        assert_rel_close(snap.metallicity_zsun[0] as f64, 0.5, 1e-5, "gadget4 Z");
    }

    #[test]
    fn test_all_six_builtin_demo_fixtures_inspect_and_convert_cleanly() {
        let catalog = import_formats_catalog();
        assert_eq!(catalog.demo_fixtures.len(), 6);
        for demo in &catalog.demo_fixtures {
            let raw = load_demo_raw_dataset(&demo.id).unwrap();
            let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
            assert_eq!(rep.detection.format_id, demo.format_id);
            let (snap, diag) =
                convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None)
                    .unwrap();
            assert!(snap.len() >= 1_000, "demo {} has too few cells", demo.id);
            assert!(diag.total_gas_mass_msun.is_finite() && diag.total_gas_mass_msun > 0.0);
            assert!(diag.log_nh_hist.counts.iter().sum::<u64>() == snap.len() as u64);
            assert!(diag.log_temp_hist.counts.iter().sum::<u64>() == snap.len() as u64);
        }
    }

    fn swift_json_with_t_and_u(u_code: f64) -> String {
        serde_json::json!({
            "sim_code": "SWIFT",
            "Header": { "BoxSize": 1.0, "Redshift": 1.0 },
            "Cosmology": { "ScaleFactor": 0.5, "Redshift": 1.0, "HubbleParam": 0.6777 },
            "Units": {
                "Unit length in cgs (U_L)": MPC_CM,
                "Unit mass in cgs (U_M)": 1.0e10 * MSUN_G,
                "Unit time in cgs (U_t)": MPC_CM / 1.0e5
            },
            "PartType0": {
                "Coordinates": [[0.1, 0.2, 0.3]],
                "Densities": [1.0],
                "Temperatures": [1.0e4],
                "InternalEnergies": [u_code]
            }
        })
        .to_string()
    }

    #[test]
    fn test_swift_temperatures_dataset_is_kelvin_even_with_internal_energies() {
        // Regression: Temperatures was mapped but converted as code-unit u (T ~47x too high).
        let raw = parse_gadget_swift_json(&swift_json_with_t_and_u(123.0), "swift").unwrap();
        assert_rel_close(raw.inferred_units.unit_velocity_cms, 1.0e5, 1e-12, "U_V = U_L/U_t");
        let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
        assert_eq!(rep.suggested_mapping.temperature.as_deref(), Some("PartType0/Temperatures"));
        let (snap, _) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None).unwrap();
        assert_rel_close(snap.temp_k[0] as f64, 1.0e4, 1e-5, "SWIFT Temperatures");
    }

    #[test]
    fn test_swift_internal_energy_override_uses_comoving_a2_factor() {
        // SWIFT u carries a-scale exponent -3(gamma-1) = -2 (Schaller et al. 2024, SWIFT
        // snapshot format), so u_code = u_phys a^2 / U_V^2 and T must come back at 1e4 K.
        let a = 0.5;
        let t_true = 1.0e4;
        let u_code = temp_k_to_internal_energy_cgs(t_true, DEFAULT_GAMMA, DEFAULT_MU_IONIZED) * a * a
            / 1.0e10;
        let raw = parse_gadget_swift_json(&swift_json_with_t_and_u(u_code), "swift").unwrap();
        let mut mapping = suggest_schema_mapping(&raw.columns.keys().cloned().collect::<Vec<_>>());
        mapping.temperature = Some("PartType0/InternalEnergies".into());
        let rep = inspect_parsed_dataset(&raw, Some(&mapping), None).unwrap();
        assert_eq!(rep.suggested_units.thermal_unit, ThermalUnit::CodeUnit);
        let (snap, _) = convert_to_gas_snapshot(&raw, &mapping, &rep.suggested_units, None).unwrap();
        assert_rel_close(snap.temp_k[0] as f64, t_true, 1e-4, "SWIFT u -> T with a^-2");
    }

    #[test]
    fn test_gadget_u_to_t_uses_per_cell_electron_abundance() {
        // mu = 4 / (1 + 3 X_H + 4 X_H x_e) (TNG/AREPO convention, Springel & Hernquist 2003):
        // neutral gas (x_e = 0) has mu = 1.2195, fully ionised (x_e = 1.157) has mu = 0.588.
        let u_code = 100.0; // (km/s)^2
        let payload = serde_json::json!({
            "Header": { "Time": 1.0, "HubbleParam": 1.0, "Redshift": 0.0 },
            "PartType0": {
                "Coordinates": [[0.0, 0.0, 0.0], [1.0, 1.0, 1.0]],
                "Density": [1.0, 1.0],
                "InternalEnergy": [u_code, u_code],
                "ElectronAbundance": [0.0, 1.157]
            }
        })
        .to_string();
        let raw = parse_gadget_swift_json(&payload, "tng").unwrap();
        let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
        assert_eq!(rep.suggested_mapping.electron_abundance.as_deref(), Some("PartType0/ElectronAbundance"));
        let (snap, _) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None).unwrap();
        let t_of = |mu: f64| internal_energy_to_temp_k(u_code * 1.0e10, DEFAULT_GAMMA, mu);
        let mu_neutral = 4.0 / (1.0 + 3.0 * 0.76);
        let mu_ion = 4.0 / (1.0 + 3.0 * 0.76 + 4.0 * 0.76 * 1.157);
        assert_rel_close(mu_neutral, 1.219_512, 1e-5, "neutral mu");
        assert_rel_close(snap.temp_k[0] as f64, t_of(mu_neutral), 1e-5, "x_e = 0 T");
        assert_rel_close(snap.temp_k[1] as f64, t_of(mu_ion), 1e-5, "x_e = 1.157 T");
    }

    #[test]
    fn test_gadget4_units_read_from_parameters_group() {
        // GADGET-4 writes UnitLength_in_cm etc. to the Parameters group, not the Header.
        let payload = serde_json::json!({
            "Header": { "Time": 1.0, "HubbleParam": 1.0 },
            "Parameters": { "UnitLength_in_cm": MPC_CM, "UnitMass_in_g": 1.989e43,
                            "UnitVelocity_in_cm_per_s": 1.0e5 },
            "PartType0": { "Coordinates": [[1.0, 0.0, 0.0]], "Density": [1.0] }
        })
        .to_string();
        let raw = parse_gadget_swift_json(&payload, "g4").unwrap();
        assert_rel_close(raw.inferred_units.unit_length_cm, MPC_CM, 1e-12, "Parameters U_L");
    }

    #[test]
    fn test_gadget4_and_swift_json_respect_comoving_flag_zero() {
        // Issue #332 item 1: isolated GADGET-4 run with ComovingIntegrationOn = 0 must not
        // apply a or 1/h scaling even when HubbleParam = 0.7 and Time = 0.5 (code time).
        let g4_iso = serde_json::json!({
            "sim_code": "Gadget-4",
            "Header": {
                "BoxSize": 100.0,
                "Time": 0.5,
                "Redshift": 0.0,
                "HubbleParam": 0.7,
                "UnitLength_in_cm": KPC_CM,
                "UnitMass_in_g": 1.0e10 * MSUN_G,
                "UnitVelocity_in_cm_per_s": 1.0e5
            },
            "Parameters": { "ComovingIntegrationOn": 0 },
            "PartType0": {
                "Coordinates": [[10.0, -5.0, 0.0]],
                "Velocities": [[50.0, 0.0, 0.0]],
                "Density": [1.0e-6],
                "Masses": [1.0e-4],
                "InternalEnergy": [100.0]
            }
        })
        .to_string();
        let raw = parse_gadget_swift_json(&g4_iso, "g4_iso").unwrap();
        assert!(!raw.inferred_units.comoving_a_scaling);
        assert!(!raw.inferred_units.little_h_scaling);
        assert_rel_close(raw.inferred_units.scale_factor_a, 1.0, 1e-12, "isolated a");
        assert_rel_close(raw.redshift, 0.0, 1e-12, "isolated z");
        assert_rel_close(raw.box_size_kpc_hint.unwrap(), 100.0, 1e-9, "isolated BoxSize");

        let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
        let (snap, _) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None).unwrap();
        assert_rel_close(snap.x_kpc[0] as f64, 10.0, 1e-5, "isolated x_kpc");
        assert_rel_close(snap.vx_kms[0] as f64, 50.0, 1e-5, "isolated vx_kms");
        assert_rel_close(snap.mass_msun[0] as f64, 1.0e6, 1e-5, "isolated mass_msun");
        let expected_nh = (1.0e-6 * 1.0e10 * MSUN_G / KPC_CM.powi(3)) * DEFAULT_XH / M_PROTON_G;
        assert_rel_close(snap.nh_cm3[0] as f64, expected_nh, 1e-5, "isolated n_H");

        // SWIFT isolated run with Cosmological run = 0 must not scale coords by a or u by a^-2.
        let t_true = 1.0e4;
        let u_phys_code =
            temp_k_to_internal_energy_cgs(t_true, DEFAULT_GAMMA, DEFAULT_MU_IONIZED) / 1.0e10;
        let swift_iso = serde_json::json!({
            "sim_code": "SWIFT",
            "Header": { "BoxSize": 1.0, "Time": 0.5 },
            "Cosmology": { "Cosmological run": 0, "ScaleFactor": 0.5, "h": 0.6777 },
            "Units": {
                "Unit length in cgs (U_L)": MPC_CM,
                "Unit mass in cgs (U_M)": 1.0e10 * MSUN_G,
                "Unit time in cgs (U_t)": MPC_CM / 1.0e5
            },
            "PartType0": {
                "Coordinates": [[0.2, -0.1, 0.0]],
                "Densities": [1.0],
                "InternalEnergies": [u_phys_code]
            }
        })
        .to_string();
        let raw_s = parse_gadget_swift_json(&swift_iso, "swift_iso").unwrap();
        assert!(!raw_s.inferred_units.comoving_a_scaling);
        let rep_s = inspect_parsed_dataset(&raw_s, None, None).unwrap();
        let (snap_s, _) =
            convert_to_gas_snapshot(&raw_s, &rep_s.suggested_mapping, &rep_s.suggested_units, None)
                .unwrap();
        assert_rel_close(snap_s.x_kpc[0] as f64, 200.0, 1e-5, "SWIFT isolated x_kpc");
        assert_rel_close(snap_s.temp_k[0] as f64, t_true, 1e-4, "SWIFT isolated u->T");
    }

    #[test]
    fn test_gadget_json_comoving_fallback_warns_and_detects_zero_omega() {
        // Issue #332 item 2: GADGET-2/3 header with Omega0 = 0 and HubbleParam = 0.7 (no
        // ComovingIntegrationOn flag) must be treated as physical, not comoving.
        let iso_g2 = serde_json::json!({
            "Header": {
                "BoxSize": 100.0,
                "Time": 0.25,
                "Redshift": 0.0,
                "HubbleParam": 0.7,
                "Omega0": 0.0,
                "OmegaLambda": 0.0
            },
            "PartType0": { "Coordinates": [[10.0, -5.0, 0.0]], "Density": [1.0] }
        })
        .to_string();
        let raw_iso = parse_gadget_swift_json(&iso_g2, "g2_iso").unwrap();
        assert!(!raw_iso.inferred_units.comoving_a_scaling);
        assert!(!raw_iso.inferred_units.little_h_scaling);
        assert!(raw_iso.notes.iter().any(|n| n.contains("ComovingIntegrationOn")));

        // GADGET-2/3 header with positive Omega0 and no ComovingIntegrationOn still defaults to
        // comoving for backward compatibility, but must emit a warning note.
        let cosmo_g2 = serde_json::json!({
            "Header": {
                "BoxSize": 100.0,
                "Time": 1.0,
                "Redshift": 0.0,
                "HubbleParam": 0.7,
                "Omega0": 0.3
            },
            "PartType0": { "Coordinates": [[10.0, -5.0, 0.0]], "Density": [1.0] }
        })
        .to_string();
        let raw_cosmo = parse_gadget_swift_json(&cosmo_g2, "g2_cosmo").unwrap();
        assert!(raw_cosmo.inferred_units.comoving_a_scaling);
        assert!(raw_cosmo.inferred_units.little_h_scaling);
        assert!(raw_cosmo.notes.iter().any(|n| n.contains("ComovingIntegrationOn")));
    }

    #[test]
    fn test_header_cosmology_reaches_snapshot_meta() {
        // TNG header (Planck 2015: h = 0.6774, Omega_m = 0.3089, Omega_L = 0.6911; Nelson et al.
        // 2019, ComAC 6, 2) must set SnapshotMeta::cosmology, not fall back to Planck 2018.
        let tng = serde_json::json!({
            "Header": {
                "BoxSize": 35000.0, "Time": 1.0, "Redshift": 0.0, "HubbleParam": 0.6774,
                "Omega0": 0.3089, "OmegaLambda": 0.6911, "ComovingIntegrationOn": 1
            },
            "PartType0": { "Coordinates": [[10.0, -5.0, 0.0]], "Density": [1.0] }
        })
        .to_string();
        let raw = parse_gadget_swift_json(&tng, "tng").unwrap();
        let c = raw.inferred_units.cosmology.expect("comoving header with Omega0/OmegaLambda");
        assert_eq!(c.h0_kms_mpc, 67.74);
        assert_eq!(c.omega_m, 0.3089);
        assert!((c.omega_l - 0.6911).abs() < 1e-15);
        let report = inspect_parsed_dataset(&raw, None, None).unwrap();
        let (snap, _) =
            convert_to_gas_snapshot(&raw, &report.suggested_mapping, &report.suggested_units, None)
                .unwrap();
        assert_eq!(snap.meta.cosmology, Some(c));
        // A units override from the importer UI without the field still keeps the header value.
        let mut ov = report.suggested_units.clone();
        ov.cosmology = None;
        let u = resolve_units_for_mapping(&raw, &report.suggested_mapping, Some(&ov));
        assert_eq!(u.cosmology, Some(c));
        assert_eq!(snap.meta.cosmology_or_planck18().h0_kms_mpc, 67.74);

        // Isolated runs carry no cosmology, so they keep the Planck 2018 fallback.
        let iso = tng.replace("\"ComovingIntegrationOn\":1", "\"ComovingIntegrationOn\":0");
        let raw_iso = parse_gadget_swift_json(&iso, "iso").unwrap();
        assert!(!raw_iso.inferred_units.comoving_a_scaling);
        assert_eq!(raw_iso.inferred_units.cosmology, None);

        // A comoving header without HubbleParam: the preset h is a unit default, not header data.
        let no_h = tng.replace("\"HubbleParam\":0.6774,", "");
        assert_ne!(no_h, tng);
        let raw_no_h = parse_gadget_swift_json(&no_h, "no-h").unwrap();
        assert!(raw_no_h.inferred_units.comoving_a_scaling);
        assert_eq!(raw_no_h.inferred_units.cosmology, None);
    }

    #[test]
    fn test_remapping_temperature_column_realigns_stale_thermal_unit() {
        // Issue #332 item 3: after first inspect, UniversalImporterModal sends both
        // mapping_override and units_override (carrying stale ThermalUnit::Kelvin). Switching
        // temperature from Temperatures to InternalEnergies must re-align to CodeUnit.
        let a = 0.5;
        let t_true = 1.0e4;
        let u_code = temp_k_to_internal_energy_cgs(t_true, DEFAULT_GAMMA, DEFAULT_MU_IONIZED)
            * a
            * a
            / 1.0e10;
        let raw = parse_gadget_swift_json(&swift_json_with_t_and_u(u_code), "swift").unwrap();

        let rep1 = inspect_parsed_dataset(&raw, None, None).unwrap();
        assert_eq!(rep1.suggested_mapping.temperature.as_deref(), Some("PartType0/Temperatures"));
        assert_eq!(rep1.suggested_units.thermal_unit, ThermalUnit::Kelvin);

        let mut remapped = rep1.suggested_mapping.clone();
        remapped.temperature = Some("PartType0/InternalEnergies".into());
        let rep2 = inspect_parsed_dataset(&raw, Some(&remapped), Some(&rep1.suggested_units)).unwrap();
        assert_eq!(rep2.suggested_units.thermal_unit, ThermalUnit::CodeUnit);
        let (snap, _) =
            convert_to_gas_snapshot(&raw, &rep2.suggested_mapping, &rep2.suggested_units, None)
                .unwrap();
        assert_rel_close(snap.temp_k[0] as f64, t_true, 1e-4, "remapped SWIFT u -> T");

        // Explicit non-default user thermal_unit override must still be respected.
        let mut custom_units = rep1.suggested_units.clone();
        custom_units.thermal_unit = ThermalUnit::SpecificInternalEnergyKms2;
        let rep3 = inspect_parsed_dataset(&raw, Some(&remapped), Some(&custom_units)).unwrap();
        assert_eq!(rep3.suggested_units.thermal_unit, ThermalUnit::SpecificInternalEnergyKms2);
    }

    #[test]
    fn test_universal_import_populates_ne_cm3_from_electron_abundance() {
        // Issue #332 item 4: mapped ElectronAbundance must populate GasSnapshot.ne_cm3 = x_e * n_H
        // so radial profiles and electron_density() use loaded n_e instead of fallback.
        let payload = serde_json::json!({
            "Header": { "Time": 1.0, "HubbleParam": 1.0, "Redshift": 0.0, "ComovingIntegrationOn": 0 },
            "PartType0": {
                "Coordinates": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0]],
                "Density": [1.0e-6, 1.0e-6, 1.0e-6],
                "InternalEnergy": [100.0, 100.0, 100.0],
                "ElectronAbundance": [0.0, 0.5, 1.157]
            }
        })
        .to_string();
        let raw = parse_gadget_swift_json(&payload, "ne_test").unwrap();
        let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
        let (snap, _) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None)
                .unwrap();
        assert_eq!(snap.ne_cm3.len(), 3);
        assert_eq!(snap.ne_cm3[0], 0.0);
        assert_rel_close(snap.electron_density(0), 0.0, 1e-12, "neutral cell n_e");
        assert_rel_close(
            snap.electron_density(1),
            0.5 * snap.nh_cm3[1] as f64,
            1e-5,
            "partial x_e n_e",
        );
        assert_rel_close(
            snap.electron_density(2),
            1.157 * snap.nh_cm3[2] as f64,
            1e-5,
            "ionized x_e n_e",
        );
    }

    #[test]
    fn test_swift_negative_sfr_treated_as_zero_and_not_eeos() {
        // SWIFT encodes -a_last_sf (< 0) in PartType0/StarFormationRates for gas that previously
        // formed stars. Universal import must map StarFormationRates, clamp negatives to 0.0,
        // and prevent eEOS from clamping those non-star-forming dense cells.
        let payload = serde_json::json!({
            "Header": { "BoxSize": 1.0, "Redshift": 0.0 },
            "Cosmology": { "ScaleFactor": 1.0, "Redshift": 0.0, "HubbleParam": 0.6777 },
            "Units": {
                "UnitLength_in_cm": MPC_CM,
                "UnitMass_in_g": 1.0e10 * MSUN_G,
                "UnitVelocity_in_cm_per_s": 1.0e5
            },
            "PartType0": {
                "Coordinates": [[0.1, 0.1, 0.1], [0.2, 0.1, 0.1], [0.3, 0.1, 0.1], [0.4, 0.1, 0.1]],
                "Densities": [1.0e6, 1.0e6, 1.0e6, 1.0e6],
                "Temperatures": [2.5e4, 3.0e4, 1.5e4, 2.0e4],
                "SmoothedMetalMassFractions": [0.0127, 0.0127, 0.0127, 0.0127],
                "StarFormationRates": [-0.85, -0.42, 0.0, 0.25]
            }
        })
        .to_string();
        let raw = parse_gadget_swift_json(&payload, "swift_neg_sfr.swift.json").unwrap();
        let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
        assert_eq!(
            rep.suggested_mapping.star_formation_rate.as_deref(),
            Some("PartType0/StarFormationRates")
        );
        let (mut snap, _) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None)
                .unwrap();
        assert!(snap.has_sfr());
        assert_eq!(&snap.sfr_msun_yr[..3], &[0.0, 0.0, 0.0]);
        let expected_sfr = 0.25 * 1.0e10 / ((MPC_CM / 1.0e5) / crate::reionization::YR_TO_S);
        assert_rel_close(snap.sfr_msun_yr[3] as f64, expected_sfr, 1e-5, "SWIFT StarFormationRates U_M/U_t");
        // Force dense n_H > 0.1 cm^-3 so only the genuinely active SF cell (index 3) clamps.
        snap.nh_cm3.copy_from_slice(&[0.5, 0.5, 0.5, 0.5]);
        let clamped = snap.apply_eeos_cold_phase();
        assert_eq!(clamped, 1);
        assert_eq!(snap.temp_k[0], 2.5e4);
        assert_eq!(snap.temp_k[1], 3.0e4);
        assert_eq!(snap.temp_k[2], 1.5e4);
        assert_eq!(snap.temp_k[3], crate::snapshot::EEOS_TCOLD_K);
    }

    #[test]
    fn test_bfield_code_unit_cgs_comoving_and_little_h() {
        let mut units = UnitConversionSpec::from_preset(UnitPreset::Gadget4);
        units.bfield_unit = BFieldUnit::CodeUnit;
        units.unit_length_cm = KPC_CM;
        units.unit_mass_g = 1.0e10 * MSUN_G;
        units.unit_velocity_cms = 1.0e5; // 1 km/s
        units.unit_density_cgs = None;
        units.hubble_h = 0.7;
        units.scale_factor_a = 0.5;
        units.comoving_a_scaling = true;
        units.little_h_scaling = true;

        let rho_cgs = (1.0e10 * MSUN_G) / (KPC_CM * KPC_CM * KPC_CM);
        let expected_ug = 2.5 * rho_cgs.sqrt() * 1.0e5 * 0.7 / (0.5 * 0.5) * 1.0e6;
        assert_rel_close(
            units.bfield_to_ug(2.5),
            expected_ug,
            1e-12,
            "BFieldUnit::CodeUnit comoving+h",
        );

        // Non-comoving, no little-h
        units.comoving_a_scaling = false;
        units.little_h_scaling = false;
        let expected_phys = 2.5 * rho_cgs.sqrt() * 1.0e5 * 1.0e6;
        assert_rel_close(
            units.bfield_to_ug(2.5),
            expected_phys,
            1e-12,
            "BFieldUnit::CodeUnit physical",
        );
    }

    #[test]
    fn test_swift_scale_factor_hyphen_and_redshift_fallback() {
        // 1. Hyphenated SWIFT "Scale-factor" in Cosmology/Header
        let payload_hyphen = serde_json::json!({
            "Header": { "BoxSize": 10.0, "Scale-factor": 0.4 },
            "Cosmology": { "Scale-factor": 0.4, "HubbleParam": 0.6777 },
            "Units": {
                "UnitLength_in_cm": MPC_CM,
                "UnitMass_in_g": 1.0e10 * MSUN_G,
                "UnitVelocity_in_cm_per_s": 1.0e5
            },
            "PartType0": {
                "Coordinates": [[1.0, 1.0, 1.0], [2.0, 2.0, 2.0]],
                "Densities": [1.0, 2.0],
                "Temperatures": [1.0e4, 2.0e4]
            }
        })
        .to_string();
        let raw_h = parse_gadget_swift_json(&payload_hyphen, "swift_hyphen.json").unwrap();
        assert_rel_close(raw_h.inferred_units.scale_factor_a, 0.4, 1e-12, "Scale-factor a");
        assert_rel_close(raw_h.redshift, 1.5, 1e-12, "Scale-factor z");

        // 2. Redshift-only fallback (no ScaleFactor, Scale-factor, or Time)
        let payload_z = serde_json::json!({
            "Header": { "BoxSize": 1000.0, "Redshift": 3.0, "ComovingIntegrationOn": 1 },
            "PartType0": {
                "Coordinates": [[10.0, 10.0, 10.0], [20.0, 20.0, 20.0]],
                "Density": [1.0e-5, 2.0e-5],
                "InternalEnergy": [500.0, 600.0]
            }
        })
        .to_string();
        let raw_z = parse_gadget_swift_json(&payload_z, "gadget_z_only.json").unwrap();
        assert_rel_close(raw_z.inferred_units.scale_factor_a, 0.25, 1e-12, "Redshift fallback a=1/(1+z)");
        assert_rel_close(raw_z.redshift, 3.0, 1e-12, "Redshift fallback z");
    }

    #[test]
    fn test_tipsy_stars_unit_conversion_and_box_recentering() {
        // Put gas and star in a [0, L] positive box in Mpc & 1e10 Msun units so both
        // unit conversion AND center_shift recentering are exercised together.
        let hdr = TipsyHeader {
            time: 1.0,
            nbodies: 3,
            ndim: 3,
            nsph: 2,
            ndark: 0,
            nstar: 1,
            pad: 0,
        };
        let gas = vec![
            TipsyGasParticle {
                mass: 1.0e-5, // 1e5 Msun in 1e10 Msun units
                pos: [0.10, 0.10, 0.10], // 100 kpc in Mpc units
                vel: [10.0, 0.0, 0.0],
                rho: 1.0e-26,
                temp: 1.0e4,
                hsmooth: 0.002,
                metals: DEFAULT_SOLAR_Z as f32,
                phi: 0.0,
            },
            TipsyGasParticle {
                mass: 1.0e-5,
                pos: [0.30, 0.30, 0.30], // 300 kpc -> centroid = 200 kpc
                vel: [-10.0, 0.0, 0.0],
                rho: 1.0e-26,
                temp: 1.0e4,
                hsmooth: 0.002,
                metals: DEFAULT_SOLAR_Z as f32,
                phi: 0.0,
            },
        ];
        let stars = vec![TipsyStarParticle {
            mass: 5.0e-6, // 5e4 Msun in 1e10 Msun units
            pos: [0.22, 0.18, 0.20], // (220, 180, 200) kpc -> shifted to (+20, -20, 0) kpc
            vel: [2.5e7, -1.0e7, 0.0], // cm/s -> (250, -100, 0) km/s
            metals: (0.5 * DEFAULT_SOLAR_Z) as f32,
            tform: 5.0,
            eps: 0.001, // 1.0 kpc in Mpc units
            phi: 0.0,
        }];
        let bin = write_tipsy_binary(&hdr, &gas, &[], &stars, true).unwrap();
        let raw = parse_dataset_bytes(&bin, Some("box.tipsy")).unwrap();
        let rep = inspect_parsed_dataset(&raw, None, None).unwrap();

        let mut units = rep.suggested_units.clone();
        units.length_unit = LengthUnit::Mpc;
        units.mass_unit = MassUnit::Msun1e10;
        units.velocity_unit = VelocityUnit::CmPerS;
        units.metallicity_unit = MetallicityUnit::MassFraction;

        let (snap, _) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &units, None).unwrap();
        // Gas centroid was (200, 200, 200) kpc, so gas is now at (-100,-100,-100) and (+100,+100,+100)
        assert_rel_close(snap.x_kpc[0] as f64, -100.0, 1e-4, "gas0 recentered x");
        assert_rel_close(snap.x_kpc[1] as f64, 100.0, 1e-4, "gas1 recentered x");

        let sp = snap.stars.as_ref().expect("stars must be present");
        assert_eq!(sp.len(), 1);
        assert_rel_close(sp.x_kpc[0] as f64, 20.0, 1e-4, "star recentered x_kpc");
        assert_rel_close(sp.y_kpc[0] as f64, -20.0, 1e-4, "star recentered y_kpc");
        assert!((sp.z_kpc[0]).abs() < 1e-3, "star recentered z_kpc ~ 0, got {}", sp.z_kpc[0]);
        assert_rel_close(sp.hsml_kpc[0] as f64, 1.0, 1e-4, "star hsml_kpc");
        assert_rel_close(sp.mass_msun[0] as f64, 5.0e4, 1e-4, "star mass_msun");
        assert_rel_close(sp.vx_kms[0] as f64, 250.0, 1e-4, "star vx_kms");
        assert_rel_close(sp.vy_kms[0] as f64, -100.0, 1e-4, "star vy_kms");
        assert_rel_close(sp.metallicity_zsun[0] as f64, 0.5, 1e-4, "star metallicity_zsun");
    }

    #[test]
    fn test_tipsy_binary_guards_overflow_and_non_finite_star_and_time_fields() {
        // 1. Header claiming 50M gas particles in a 32-byte buffer must be rejected without OOM
        let mut huge_hdr = Vec::with_capacity(32);
        huge_hdr.write_f64::<BigEndian>(1.0).unwrap();
        huge_hdr.write_i32::<BigEndian>(50_000_000).unwrap();
        huge_hdr.write_i32::<BigEndian>(3).unwrap();
        huge_hdr.write_i32::<BigEndian>(50_000_000).unwrap();
        huge_hdr.write_i32::<BigEndian>(0).unwrap();
        huge_hdr.write_i32::<BigEndian>(0).unwrap();
        huge_hdr.write_i32::<BigEndian>(0).unwrap();
        assert!(parse_tipsy_binary(&huge_hdr, "huge.tipsy").is_err());

        // 2. Subnormal time (1e-320) and NaN/Inf star fields must yield finite redshift and stars
        let hdr = TipsyHeader {
            time: 1e-320,
            nbodies: 2,
            ndim: 3,
            nsph: 1,
            ndark: 0,
            nstar: 1,
            pad: 0,
        };
        let gas = vec![TipsyGasParticle {
            mass: 1.0,
            pos: [0.0, 0.0, 0.0],
            vel: [0.0, 0.0, 0.0],
            rho: 1e-24,
            temp: 1e4,
            hsmooth: 1.0,
            metals: 0.01,
            phi: 0.0,
        }];
        let stars = vec![TipsyStarParticle {
            mass: f32::INFINITY,
            pos: [f32::NAN, f32::INFINITY, f32::NEG_INFINITY],
            vel: [f32::NAN, 0.0, 0.0],
            metals: f32::NAN,
            tform: f32::NAN,
            eps: f32::INFINITY,
            phi: 0.0,
        }];
        let bin = write_tipsy_binary(&hdr, &gas, &[], &stars, true).unwrap();
        let parsed = parse_tipsy_binary(&bin, "nan_stars.tipsy").unwrap();
        assert!(parsed.redshift.is_finite());
        let sp = parsed.stars.expect("stars must be present");
        assert!(sp.x_kpc[0].is_finite());
        assert!(sp.y_kpc[0].is_finite());
        assert!(sp.z_kpc[0].is_finite());
        assert!(sp.mass_msun[0].is_finite());
        assert!(sp.lum_g[0].is_finite());
        assert!(sp.age_gyr[0].is_finite());
        assert!(sp.metallicity_zsun[0].is_finite());
    }

    #[test]
    fn test_density_to_nh_cm3_applies_comoving_a_and_little_h_for_all_units() {
        let a = 0.5_f64;
        let h = 0.7_f64;
        let expected_factor = (h * h) / (a * a * a); // 0.49 / 0.125 = 3.92

        for unit in [
            DensityUnit::NhCm3,
            DensityUnit::GPerCm3,
            DensityUnit::MsunPerKpc3,
            DensityUnit::Msun1e10PerKpc3,
            DensityUnit::CodeUnit,
        ] {
            let mut phys = UnitConversionSpec::from_preset(UnitPreset::Gadget4);
            phys.density_unit = unit;
            phys.scale_factor_a = a;
            phys.hubble_h = h;
            phys.comoving_a_scaling = false;
            phys.little_h_scaling = false;

            let mut comoving = phys.clone();
            comoving.comoving_a_scaling = true;
            comoving.little_h_scaling = true;

            let val = 1.25e-4;
            let nh_phys = phys.density_to_nh_cm3(val);
            let nh_com = comoving.density_to_nh_cm3(val);
            let ratio = nh_com / nh_phys;
            assert!(
                (ratio - expected_factor).abs() < 1e-12 * expected_factor,
                "unit {unit:?}: expected h^2/a^3 = {expected_factor}, got ratio {ratio}"
            );
        }
    }

    #[test]
    fn test_ecsv_and_delimited_oom_amplification_guards() {
        // 1. ECSV with > MAX_TEXT_TABLE_COLUMNS header entries must be rejected cleanly.
        let mut big_ecsv = String::from("# %ECSV 1.0\n# ---\n# datatype:\n");
        for i in 0..(MAX_TEXT_TABLE_COLUMNS + 5) {
            big_ecsv.push_str(&format!("# - {{name: c{i}, datatype: float64}}\n"));
        }
        big_ecsv.push_str("c0\n1\n");
        let err = parse_astropy_ecsv(&big_ecsv, "wide.ecsv").unwrap_err();
        assert!(
            matches!(err, UniversalImportError::InvalidFormat(_)),
            "expected InvalidFormat for excessive ECSV columns, got {err:?}"
        );

        // 2. Delimited file with many header columns and thousands of 1-char short lines
        //    must not OOM-allocate and must return EmptyDataset cleanly.
        let mut short_rows_csv = (0..500)
            .map(|i| format!("c{i}"))
            .collect::<Vec<_>>()
            .join(",");
        short_rows_csv.push('\n');
        for _ in 0..20_000 {
            short_rows_csv.push_str("1\n");
        }
        let err = parse_raw_delimited_columns(&short_rows_csv, Some(',')).unwrap_err();
        assert!(
            matches!(err, UniversalImportError::EmptyDataset),
            "expected EmptyDataset for short-row delimited input, got {err:?}"
        );
    }

    #[test]
    fn test_convert_to_gas_snapshot_guards_f64_to_f32_narrowing_overflow() {
        let mut columns = BTreeMap::new();
        columns.insert("x".into(), vec![1.0e100, 5.0]);
        columns.insert("y".into(), vec![-1.0e100, 10.0]);
        columns.insert("z".into(), vec![2.0e50, -3.0]);
        columns.insert("vx".into(), vec![1.0e80, 12.0]);
        columns.insert("vy".into(), vec![-1.0e80, -4.0]);
        columns.insert("vz".into(), vec![1.0e80, 7.0]);
        columns.insert("nh".into(), vec![1.0e-3, 2.0e-3]);
        columns.insert("temp".into(), vec![1.0e5, 2.0e5]);
        columns.insert("hsml".into(), vec![1.0e100, 1.5]);
        columns.insert("mass".into(), vec![1.0e100, 1.0e5]);
        columns.insert("sfr".into(), vec![1.0e100, 0.25]);
        columns.insert("bx".into(), vec![1.0e100, 1.0]);
        columns.insert("by".into(), vec![-1.0e100, 2.0]);
        columns.insert("bz".into(), vec![1.0e100, 3.0]);

        let raw = ParsedRawDataset {
            dataset_name: "overflow_test".into(),
            detection: FormatDetectionResult {
                format: DatasetFormat::TabularCsvTsv,
                format_id: DatasetFormat::TabularCsvTsv.id().into(),
                display_name: DatasetFormat::TabularCsvTsv.display_name().into(),
                confidence: 1.0,
                evidence: vec![],
                byte_order: None,
                delimiter: Some(",".into()),
            },
            columns,
            column_units: BTreeMap::new(),
            column_dtypes: BTreeMap::new(),
            redshift: 0.0,
            box_size_kpc_hint: Some(100.0),
            rvir_kpc_hint: Some(40.0),
            periodic_hint: false,
            num_dm_particles: 0,
            num_star_particles: 0,
            stars: None,
            native_snapshot: None,
            inferred_units: UnitConversionSpec::from_preset(UnitPreset::AstroKpcMsunKms),
            units_locked: false,
            notes: vec![],
        };

        let mapping = SchemaMapping {
            x: Some("x".into()),
            y: Some("y".into()),
            z: Some("z".into()),
            vx: Some("vx".into()),
            vy: Some("vy".into()),
            vz: Some("vz".into()),
            density: Some("nh".into()),
            temperature: Some("temp".into()),
            hsml: Some("hsml".into()),
            mass: Some("mass".into()),
            star_formation_rate: Some("sfr".into()),
            bx: Some("bx".into()),
            by: Some("by".into()),
            bz: Some("bz".into()),
            ..SchemaMapping::default()
        };

        let (snap, _diag) = convert_to_gas_snapshot(
            &raw,
            &mapping,
            &raw.inferred_units,
            None,
        )
        .expect("overflowing f64 columns must convert cleanly without Inf");
        for i in 0..snap.len() {
            assert!(snap.x_kpc[i].is_finite(), "x_kpc[{i}] not finite");
            assert!(snap.y_kpc[i].is_finite(), "y_kpc[{i}] not finite");
            assert!(snap.z_kpc[i].is_finite(), "z_kpc[{i}] not finite");
            assert!(snap.vx_kms[i].is_finite(), "vx_kms[{i}] not finite");
            assert!(snap.vy_kms[i].is_finite(), "vy_kms[{i}] not finite");
            assert!(snap.vz_kms[i].is_finite(), "vz_kms[{i}] not finite");
            assert!(
                snap.hsml_kpc[i].is_finite() && snap.hsml_kpc[i] > 0.0,
                "hsml_kpc[{i}] = {}",
                snap.hsml_kpc[i]
            );
            assert!(
                snap.mass_msun[i].is_finite() && snap.mass_msun[i] > 0.0,
                "mass_msun[{i}] = {}",
                snap.mass_msun[i]
            );
            assert!(snap.sfr_msun_yr[i].is_finite(), "sfr[{i}] not finite");
            assert!(snap.bx_ug[i].is_finite(), "bx[{i}] not finite");
            assert!(snap.by_ug[i].is_finite(), "by[{i}] not finite");
            assert!(snap.bz_ug[i].is_finite(), "bz[{i}] not finite");
        }
    }

    #[test]
    fn test_wave101a_universal_import_hoisted_unit_parity() {
        for preset in [
            UnitPreset::Cgs,
            UnitPreset::AstroKpcMsunKms,
            UnitPreset::Gadget4,
            UnitPreset::Swift,
            UnitPreset::Ramses,
            UnitPreset::Enzo,
            UnitPreset::Tipsy,
        ] {
            let mut spec = UnitConversionSpec::from_preset(preset);
            spec.scale_factor_a = 0.72;
            spec.hubble_h = 0.6774;
            let h = HoistedUnitFactors::from_spec(&spec);

            let sample_len = 123.456;
            let sample_vel = -87.654;
            let sample_mass = 0.0456;
            let sample_dens = 1.23e-4;
            let sample_u = 4.56e3;
            let sample_z = 0.0085;
            let sample_b = 2.34e-6;
            let sample_xe = 1.15;

            assert_rel_close(
                sample_len * h.length_scale,
                spec.length_to_kpc(sample_len),
                1e-12,
                "length_to_kpc",
            );
            assert_rel_close(
                sample_vel * h.velocity_scale,
                spec.velocity_to_kms(sample_vel),
                1e-12,
                "velocity_to_kms",
            );
            assert_rel_close(
                sample_mass * h.mass_scale,
                spec.mass_to_msun(sample_mass),
                1e-12,
                "mass_to_msun",
            );
            assert_rel_close(
                sample_dens * h.density_scale,
                spec.density_to_nh_cm3(sample_dens),
                1e-12,
                "density_to_nh_cm3",
            );
            let mu_ref = spec.mu_from_electron_abundance(sample_xe);
            assert_rel_close(
                h.thermal_to_temp_k(sample_u, Some(sample_xe)),
                spec.thermal_to_temp_k_with_mu(sample_u, mu_ref),
                1e-12,
                "thermal_to_temp_k_with_mu",
            );
            assert_rel_close(
                h.thermal_to_temp_k(sample_u, None),
                spec.thermal_to_temp_k(sample_u),
                1e-12,
                "thermal_to_temp_k",
            );
            assert_rel_close(
                h.metallicity_to_zsun(sample_z),
                spec.metallicity_to_zsun(sample_z),
                1e-12,
                "metallicity_to_zsun",
            );
            assert_rel_close(
                sample_b * h.bfield_scale,
                spec.bfield_to_ug(sample_b),
                1e-12,
                "bfield_to_ug",
            );
        }

        // Verify summarize_column O(N) select_nth_unstable matches sorted median exactly
        let col_vals = vec![5.0, f64::NAN, 1.0, 9.0, 3.0, 7.0, 2.0];
        let summary = summarize_column("test", &col_vals, "f64", None, None);
        assert_eq!(summary.non_finite_count, 1);
        assert_eq!(summary.sample_min, 1.0);
        assert_eq!(summary.sample_max, 9.0);
        assert_eq!(summary.sample_median, 5.0);

        // Regression (Codex P2): exact bin-edge membership preserved without reciprocal drift
        let edge_vals = vec![0.0, 250_000_000.25, 500_000_000.5, 750_000_000.75, 1_000_000_001.0];
        let edge_hist = build_histogram_1d_owned("edge", "u", edge_vals, 4);
        assert_eq!(edge_hist.counts, vec![1, 1, 1, 2]);
    }

    #[test]
    fn test_wave102b_universal_import_golden_parity() {
        // 1. Verify LogZSolar exp(val * LN_10) parity against 10.0_f64.powf to <= 1e-12
        let units = UnitConversionSpec {
            metallicity_unit: MetallicityUnit::LogZSolar,
            ..Default::default()
        };
        for &log_z in &[-5.5, -2.0, -0.5, 0.0, 0.35, 1.8] {
            let got = units.metallicity_to_zsun(log_z);
            let expected = 10.0_f64.powf(log_z);
            assert_rel_close(got, expected, 1e-12, "LogZSolar parity");
        }

        // 2. Verify ECSV, RAMSES, and Enzo fixture generation + parsing parity
        let ecsv_txt = build_astropy_ecsv_fixture_text(48, 2026);
        let parsed_ecsv = parse_astropy_ecsv(&ecsv_txt, "w102b.ecsv").expect("ECSV fixture must parse");
        assert_eq!(parsed_ecsv.columns["n_H"].len(), 48);

        let ramses_txt = build_ramses_disk_fixture_text(32, 2026);
        let parsed_ramses = parse_ramses_dataset(&ramses_txt, "w102b_ramses").expect("RAMSES fixture must parse");
        assert_eq!(parsed_ramses.columns.values().next().unwrap().len(), 32);

        let enzo_txt = build_enzo_filament_fixture_text(32, 2026);
        let parsed_enzo = parse_enzo_dataset(&enzo_txt, "w102b_enzo").expect("Enzo fixture must parse");
        assert_eq!(parsed_enzo.columns.values().next().unwrap().len(), 32);
    }

    fn unique_tmp_dir(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("cgs-uimp-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn test_native_snapshot_units_are_locked_against_override() {
        // Audit probe: demo-cgm written as .cgs-snap, then inspected with the Gadget-4 preset as
        // units_override. The override used to convert the already-physical columns again.
        let dir = unique_tmp_dir("native-lock");
        let path = dir.join("demo.cgs-snap");
        let snap = GasSnapshot::load_preset("demo-cgm", Some(2048)).unwrap();
        fs::write(&path, snap.to_cgs1_bytes().unwrap()).unwrap();
        let raw = parse_dataset_path(&path).unwrap();
        assert!(raw.units_locked);

        let base = inspect_parsed_dataset(&raw, None, None).unwrap();
        assert!(base.units_locked);
        let gadget = UnitConversionSpec::from_preset(UnitPreset::Gadget4);
        let over = inspect_parsed_dataset(&raw, None, Some(&gadget)).unwrap();
        assert!(over.units_locked);
        assert_eq!(over.suggested_units, raw.inferred_units);
        let (b, o) = (&base.diagnostics, &over.diagnostics);
        assert_eq!(b.log_nh_hist.p50, o.log_nh_hist.p50);
        assert_eq!(b.log_temp_hist.p50, o.log_temp_hist.p50);
        assert_eq!(b.total_gas_mass_msun, o.total_gas_mass_msun);
        assert!(
            o.warnings.iter().any(|w| w.contains("unit settings were ignored")),
            "ignored override must be reported: {:?}",
            o.warnings
        );
        // Sending the identity spec back (what the modal does on remap) is not a warning.
        let same = inspect_parsed_dataset(&raw, None, Some(&raw.inferred_units)).unwrap();
        assert!(!same.diagnostics.warnings.iter().any(|w| w.contains("ignored")));
        // Text formats stay unlocked: overrides still apply.
        let csv = parse_dataset_bytes(b"x,y,z,n_H,T_K\n1,2,3,0.01,1e4\n4,5,6,0.02,2e4\n", Some("c.csv")).unwrap();
        assert!(!csv.units_locked);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_load_requires_mapped_density_and_temperature() {
        let raw = parse_dataset_bytes(b"x,y,z,n_H,T_K\n1,2,3,0.01,1e4\n4,5,6,0.02,2e4\n", Some("c.csv")).unwrap();
        let cols: Vec<String> = raw.columns.keys().cloned().collect();
        let good = suggest_schema_mapping(&cols);
        check_required_mapping_for_load(&raw, &good).unwrap();

        let no_dens = SchemaMapping { density: None, ..good.clone() };
        let err = check_required_mapping_for_load(&raw, &no_dens).unwrap_err();
        assert!(matches!(err, UniversalImportError::MissingMapping(ref m) if m.contains("density")));
        let no_temp = SchemaMapping { temperature: None, ..good.clone() };
        assert!(check_required_mapping_for_load(&raw, &no_temp).is_err());
        // A stale column name must not fall through to the placeholder.
        let stale = SchemaMapping { density: Some("rho_gone".into()), ..good.clone() };
        let err = check_required_mapping_for_load(&raw, &stale).unwrap_err();
        assert!(err.to_string().contains("rho_gone"));

        // The preview still works without them, and says the values are placeholders.
        let (_s, diag) = convert_to_gas_snapshot(&raw, &no_dens, &raw.inferred_units, None).unwrap();
        assert!(diag.warnings.iter().any(|w| w.contains("placeholder n_H")));

        // Every built-in demo maps both fields.
        for demo in ["swift_eagle", "gadget4_arepo", "ramses_disk", "enzo_filament", "tipsy_changa", "astropy_ecsv"] {
            let raw = load_demo_raw_dataset(demo).unwrap();
            let cols: Vec<String> = raw.columns.keys().cloned().collect();
            check_required_mapping_for_load(&raw, &suggest_schema_mapping(&cols))
                .unwrap_or_else(|e| panic!("{demo}: {e}"));
        }
    }

    #[test]
    fn test_convert_reports_every_clamp_and_drops_non_finite_coordinates() {
        let csv = "x,y,z,n_H,T_K,metallicity\n\
                   1,2,3,1e8,1e4,0.5\n\
                   nan,2,3,0.01,1e4,0.5\n\
                   4,inf,6,0.01,1e4,0.5\n\
                   7,8,1e300,0.01,1e4,0.5\n\
                   9,9,9,0.01,1e11,50\n\
                   5,5,5,-1,0,-2\n";
        let raw = parse_dataset_bytes(csv.as_bytes(), Some("clamp.csv")).unwrap();
        let cols: Vec<String> = raw.columns.keys().cloned().collect();
        let mapping = suggest_schema_mapping(&cols);
        let (snap, diag) = convert_to_gas_snapshot(&raw, &mapping, &raw.inferred_units, None).unwrap();
        assert_eq!(snap.len(), 3, "NaN, inf and f32-overflow coordinates are dropped");
        assert_eq!(diag.num_gas_cells, 3);
        assert!(snap.x_kpc.iter().all(|v| v.is_finite()));
        let has = |needle: &str| diag.warnings.iter().any(|w| w.contains(needle));
        assert!(has("3 of 6 cells with non-finite or out-of-range coordinates were dropped"), "{:?}", diag.warnings);
        assert!(has("1 of 6 n_H values were clamped"));
        assert!(has("1 of 6 non-positive or non-finite n_H values were replaced"));
        assert!(has("1 of 6 temperatures were clamped"));
        assert!(has("1 of 6 non-positive or non-finite temperatures were replaced"));
        assert!(has("1 of 6 metallicities were clamped"));
        assert!(has("1 of 6 negative or non-finite metallicities were replaced"));

        let all_bad = parse_dataset_bytes(b"x,y,z,n_H,T_K\nnan,1,1,0.1,1e4\n", Some("bad.csv")).unwrap();
        let cols: Vec<String> = all_bad.columns.keys().cloned().collect();
        let err = convert_to_gas_snapshot(&all_bad, &suggest_schema_mapping(&cols), &all_bad.inferred_units, None)
            .unwrap_err();
        assert!(matches!(err, UniversalImportError::EmptyDataset));
    }

    #[test]
    fn test_ramses_sibling_table_goes_through_the_check() {
        let dir = unique_tmp_dir("ramses-sibling");
        let ramses = build_ramses_disk_fixture_text(64, 7);
        let (info, table) = ramses.split_once("# HYDRO_TABLE").unwrap();
        let info_path = dir.join("info_00001.txt");
        fs::write(&info_path, info).unwrap();
        fs::write(dir.join("hydro_cells.csv"), table.trim_start()).unwrap();

        // Default check: the plain sibling parses.
        let raw = parse_dataset_path(&info_path).unwrap();
        assert_eq!(raw.columns.values().next().unwrap().len(), 64);

        // A rejecting check is an error, never a silent skip to the next candidate.
        let seen = std::cell::RefCell::new(Vec::new());
        let err = parse_dataset_path_with_sibling_check(&info_path, &|p: &Path| {
            seen.borrow_mut().push(p.file_name().unwrap().to_string_lossy().into_owned());
            Err(UniversalImportError::InvalidFormat("outside roots".into()))
        })
        .unwrap_err();
        assert!(err.to_string().contains("outside roots"));
        assert_eq!(seen.borrow().as_slice(), ["hydro_cells.csv"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_suggest_schema_mapping_disambiguates_z_coordinate_and_metallicity_z() {
        // BTreeMap key order puts uppercase "Z" before lowercase "z".
        let csv = "x,y,z,n_H,T_K,Z\n\
                   -12.0,8.5,-42.5,0.02,15000,0.75\n\
                   18.0,-4.0,31.25,0.005,350000,1.40\n";
        let raw = parse_dataset_bytes(csv.as_bytes(), Some("z_vs_Z.csv")).unwrap();
        let cols: Vec<String> = raw.columns.keys().cloned().collect();
        assert!(cols.iter().position(|c| c == "Z") < cols.iter().position(|c| c == "z"));

        let mapping = suggest_schema_mapping(&cols);
        assert_eq!(mapping.x.as_deref(), Some("x"));
        assert_eq!(mapping.y.as_deref(), Some("y"));
        assert_eq!(mapping.z.as_deref(), Some("z"));
        assert_eq!(mapping.metallicity.as_deref(), Some("Z"));

        let (snap, diag) =
            convert_to_gas_snapshot(&raw, &mapping, &raw.inferred_units, None).unwrap();
        assert!(diag.has_metallicity);
        assert_rel_close(snap.z_kpc[0] as f64, -42.5, 1e-6, "row 0 z_kpc");
        assert_rel_close(snap.z_kpc[1] as f64, 31.25, 1e-6, "row 1 z_kpc");
        assert_rel_close(snap.metallicity_zsun[0] as f64, 0.75, 1e-6, "row 0 Z_sun");
        assert_rel_close(snap.metallicity_zsun[1] as f64, 1.40, 1e-6, "row 1 Z_sun");

        // Without a metallicity column, lowercase "z" must not be mapped to metallicity.
        let no_met_cols: Vec<String> = ["T_K", "n_H", "x", "y", "z"]
            .into_iter()
            .map(String::from)
            .collect();
        let no_met_map = suggest_schema_mapping(&no_met_cols);
        assert_eq!(no_met_map.z.as_deref(), Some("z"));
        assert_eq!(no_met_map.metallicity, None);

        // Uppercase coordinates (X, Y, Z) fall back case-insensitively and are not double-mapped.
        let upper_coord_cols: Vec<String> = ["T_K", "X", "Y", "Z", "n_H"]
            .into_iter()
            .map(String::from)
            .collect();
        let upper_map = suggest_schema_mapping(&upper_coord_cols);
        assert_eq!(upper_map.x.as_deref(), Some("X"));
        assert_eq!(upper_map.y.as_deref(), Some("Y"));
        assert_eq!(upper_map.z.as_deref(), Some("Z"));
        assert_eq!(upper_map.metallicity, None);

        // Path-prefixed leaf names also prefer exact case-sensitive matches.
        let prefixed_cols: Vec<String> = ["gas/Z", "gas/n_H", "gas/T_K", "gas/x", "gas/y", "gas/z"]
            .into_iter()
            .map(String::from)
            .collect();
        let prefixed_map = suggest_schema_mapping(&prefixed_cols);
        assert_eq!(prefixed_map.z.as_deref(), Some("gas/z"));
        assert_eq!(prefixed_map.metallicity.as_deref(), Some("gas/Z"));
    }

    #[test]
    fn test_ecsv_inferred_units_disambiguate_z_length_and_metallicity_z() {
        let ecsv = "\
# %ECSV 1.0
# ---
# datatype:
# - {name: x, unit: Mpc, datatype: float64}
# - {name: y, unit: Mpc, datatype: float64}
# - {name: z, unit: Mpc, datatype: float64}
# - {name: n_H, unit: cm**-3, datatype: float64}
# - {name: T_K, unit: K, datatype: float64}
# - {name: Z, unit: mass_fraction, datatype: float64}
x,y,z,n_H,T_K,Z
0.01,-0.02,0.03,0.01,1e4,0.0134
";
        let raw = parse_dataset_bytes(ecsv.as_bytes(), Some("z_units.ecsv")).unwrap();
        let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
        assert_eq!(rep.suggested_mapping.z.as_deref(), Some("z"));
        assert_eq!(rep.suggested_mapping.metallicity.as_deref(), Some("Z"));
        assert_eq!(rep.suggested_units.length_unit, LengthUnit::Mpc);
        assert_eq!(rep.suggested_units.metallicity_unit, MetallicityUnit::MassFraction);

        let (snap, _) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None)
                .unwrap();
        assert_rel_close(snap.z_kpc[0] as f64, 30.0, 1e-5, "z Mpc->kpc");
        assert_rel_close(
            snap.metallicity_zsun[0] as f64,
            0.0134 / DEFAULT_SOLAR_Z,
            1e-5,
            "Z mass_fraction->Z_sun",
        );
    }

    #[test]
    fn test_native_cgs_snap_roundtrip_preserves_elements_stars_bhs_frame_and_cosmology() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(128)).unwrap();
        let n = snap.len();
        snap.meta.periodic = true;
        snap.meta.cosmology = crate::cosmology::FlatLcdmCosmology::from_header(0.6774, 0.3089, 0.6911);
        snap.meta.xhat = [0.0, 1.0, 0.0];
        snap.meta.yhat = [0.0, 0.0, 1.0];
        snap.meta.lhat = [1.0, 0.0, 0.0];
        snap.ne_cm3 = vec![0.0123; n];
        snap.sfr_msun_yr = vec![0.456; n];
        snap.dust_msun = vec![78.9; n];
        snap.black_holes = Some(crate::snapshot::BlackHoleParticles {
            x_kpc: vec![1.5],
            y_kpc: vec![-2.5],
            z_kpc: vec![0.5],
            vx_kms: vec![10.0],
            vy_kms: vec![-5.0],
            vz_kms: vec![2.0],
            mass_msun: vec![4.2e6],
            mdot_msun_yr: vec![0.02],
            cum_egy_therm: vec![1.0],
            cum_egy_kin: vec![0.5],
            eddington_ratio: vec![0.05],
        });
        snap.element_abundances = Some(crate::snapshot::ElementAbundances {
            c_frac: vec![2.1e-3; n],
            n_frac: vec![6.5e-4; n],
            o_frac: vec![5.4e-3; n],
            ne_frac: vec![1.2e-3; n],
            mg_frac: vec![6.8e-4; n],
            si_frac: vec![6.4e-4; n],
            fe_frac: vec![1.1e-3; n],
            h_frac: vec![0.74; n],
        });

        let dir = std::env::temp_dir().join(format!("cgs-r9-native-rt-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("full_physics.cgs-snap");
        std::fs::write(&path, snap.to_cgs1_bytes().unwrap()).unwrap();

        // 0. Direct parsed_raw_from_snapshot -> convert_to_gas_snapshot (mirrors HDF5 bridge
        //    output which carries periodic, cosmology, and galaxy frame vectors xhat/yhat/lhat)
        let raw_mem = parsed_raw_from_snapshot(snap.clone(), "hdf5_full", Vec::new());
        let rep_mem = inspect_parsed_dataset(&raw_mem, None, None).unwrap();
        let (out_mem, _) = convert_to_gas_snapshot(
            &raw_mem,
            &rep_mem.suggested_mapping,
            &rep_mem.suggested_units,
            None,
        )
        .unwrap();
        assert_eq!(out_mem.len(), n);
        assert!(out_mem.meta.periodic, "periodic must survive native round-trip");
        assert_eq!(out_mem.meta.cosmology, snap.meta.cosmology);
        assert_eq!(out_mem.meta.xhat, [0.0, 1.0, 0.0]);
        assert_eq!(out_mem.meta.yhat, [0.0, 0.0, 1.0]);
        assert_eq!(out_mem.meta.lhat, [1.0, 0.0, 0.0]);
        assert_eq!(out_mem.ne_cm3.len(), n);
        assert_eq!(out_mem.sfr_msun_yr.len(), n);
        assert_eq!(out_mem.dust_msun.len(), n);
        assert!(out_mem.stars.as_ref().is_some_and(|s| !s.is_empty()));
        assert_eq!(out_mem.black_holes.as_ref().map(|b| b.len()), Some(1));
        assert!(out_mem.element_abundances.as_ref().is_some_and(|e| e.len() == n));

        // 1. parse_dataset_path + convert_to_gas_snapshot on .cgs-snap preserves all CGS1 v3 blocks
        let raw = parse_dataset_path(&path).unwrap();
        let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
        let (out, _) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None)
                .unwrap();
        assert_eq!(out.len(), n);
        assert_eq!(out.ne_cm3.len(), n);
        assert_eq!(out.sfr_msun_yr.len(), n);
        assert_eq!(out.dust_msun.len(), n);
        assert!(out.stars.as_ref().is_some_and(|s| !s.is_empty()));
        assert_eq!(out.black_holes.as_ref().map(|b| b.len()), Some(1));
        assert!(out.element_abundances.as_ref().is_some_and(|e| e.len() == n));
        assert_rel_close(out.element_abundances.as_ref().unwrap().o_frac[0] as f64, 5.4e-3, 1e-5, "O mass fraction");

        // 2. load_native_snapshot_direct enforces max_cells cap while preserving blocks
        let (capped, diag) = load_native_snapshot_direct(&path, Some(32), Some("capped-halo")).unwrap();
        assert!(capped.len() <= 32 && !capped.is_empty(), "expected <= 32 cells, got {}", capped.len());
        assert_eq!(capped.meta.name, "capped-halo");
        assert_eq!(capped.ne_cm3.len(), capped.len());
        assert_eq!(capped.sfr_msun_yr.len(), capped.len());
        assert_eq!(capped.dust_msun.len(), capped.len());
        assert_eq!(capped.black_holes.as_ref().map(|b| b.len()), Some(1));
        assert!(capped.element_abundances.as_ref().is_some_and(|e| e.len() == capped.len()));
        assert!(diag.warnings.iter().any(|w| w.contains("capped")), "expected cap warning: {:?}", diag.warnings);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_swift_smoothing_lengths_apply_kernel_gamma() {
        let make_payload = |hydro_scheme: serde_json::Value| {
            serde_json::json!({
                "Header": {
                    "Redshift": 0.0,
                    "Scale-factor": 1.0,
                    "BoxSize": 25.0,
                    "Cosmological run": 0
                },
                "Units": {
                    "Unit length in cgs (U_L)": MPC_CM,
                    "Unit mass in cgs (U_M)": 1.0e10 * MSUN_G,
                    "Unit velocity in cgs (U_V)": 1.0e5
                },
                "Cosmology": {
                    "h": 0.6777,
                    "Omega_m": 0.307,
                    "Omega_lambda": 0.693,
                    "Redshift": 0.0,
                    "Scale-factor": 1.0
                },
                "HydroScheme": hydro_scheme,
                "PartType0": {
                    "Coordinates": [[0.01, -0.02, 0.03]],
                    "Velocities": [[10.0, -5.0, 2.0]],
                    "Densities": [1.0e-5],
                    "Temperatures": [1.0e5],
                    "Masses": [1.0e-4],
                    "SmoothingLengths": [0.002],
                    "SmoothedMetalMassFractions": [0.0127]
                }
            })
            .to_string()
        };

        // 1. Explicit HydroScheme["Kernel gamma"] (e.g. Wendland C4)
        let explicit_gamma = (39.0_f64 / 8.0).sqrt();
        let raw_exp = parse_dataset_bytes(
            make_payload(serde_json::json!({ "Kernel gamma": explicit_gamma })).as_bytes(),
            Some("c4.swift.json"),
        )
        .unwrap();
        let rep_exp = inspect_parsed_dataset(&raw_exp, None, None).unwrap();
        let (snap_exp, _) = convert_to_gas_snapshot(
            &raw_exp,
            &rep_exp.suggested_mapping,
            &rep_exp.suggested_units,
            None,
        )
        .unwrap();
        assert_rel_close(
            snap_exp.hsml_kpc[0] as f64,
            0.002 * 1000.0 * explicit_gamma,
            1e-5,
            "SWIFT explicit Kernel gamma hsml_kpc",
        );

        // 2. Named HydroScheme["Kernel function"] ("Wendland C2" -> sqrt(15/4))
        let c2_gamma = (15.0_f64 / 4.0).sqrt();
        let raw_c2 = parse_dataset_bytes(
            make_payload(serde_json::json!({ "Kernel function": "Wendland C2" })).as_bytes(),
            Some("c2.swift.json"),
        )
        .unwrap();
        let rep_c2 = inspect_parsed_dataset(&raw_c2, None, None).unwrap();
        let (snap_c2, _) = convert_to_gas_snapshot(
            &raw_c2,
            &rep_c2.suggested_mapping,
            &rep_c2.suggested_units,
            None,
        )
        .unwrap();
        assert_rel_close(
            snap_c2.hsml_kpc[0] as f64,
            0.002 * 1000.0 * c2_gamma,
            1e-5,
            "SWIFT Wendland C2 hsml_kpc",
        );

        // 3. Missing HydroScheme defaults to Cubic spline (M4) gamma = sqrt(10/3) ≈ 1.825742 with warning
        let raw_def = parse_dataset_bytes(
            make_payload(serde_json::json!({})).as_bytes(),
            Some("default.swift.json"),
        )
        .unwrap();
        assert!(
            raw_def.notes.iter().any(|n| n.contains("Kernel gamma")),
            "expected fallback Kernel gamma note, got {:?}",
            raw_def.notes
        );
        let rep_def = inspect_parsed_dataset(&raw_def, None, None).unwrap();
        let (snap_def, _) = convert_to_gas_snapshot(
            &raw_def,
            &rep_def.suggested_mapping,
            &rep_def.suggested_units,
            None,
        )
        .unwrap();
        assert_rel_close(
            snap_def.hsml_kpc[0] as f64,
            0.002 * 1000.0 * SWIFT_DEFAULT_KERNEL_GAMMA,
            1e-5,
            "SWIFT default M4 hsml_kpc",
        );
    }

    #[test]
    fn test_gadget2_fortran_binary_snap_le_and_be_roundtrip() {
        let build_gadget2 = |is_be: bool| -> Vec<u8> {
            let mut out = Vec::new();
            let push_u32 = |v: &mut Vec<u8>, x: u32| {
                v.extend_from_slice(&if is_be { x.to_be_bytes() } else { x.to_le_bytes() });
            };
            let push_i32 = |v: &mut Vec<u8>, x: i32| {
                v.extend_from_slice(&if is_be { x.to_be_bytes() } else { x.to_le_bytes() });
            };
            let push_f32 = |v: &mut Vec<u8>, x: f32| {
                v.extend_from_slice(&if is_be { x.to_be_bytes() } else { x.to_le_bytes() });
            };
            let push_f64 = |v: &mut Vec<u8>, x: f64| {
                v.extend_from_slice(&if is_be { x.to_be_bytes() } else { x.to_le_bytes() });
            };
            let push_record = |dst: &mut Vec<u8>, payload: &[u8]| {
                push_u32(dst, payload.len() as u32);
                dst.extend_from_slice(payload);
                push_u32(dst, payload.len() as u32);
            };

            // 256-byte Gadget-2 header: 2 gas, 1 DM, 1 star
            let mut hdr = Vec::with_capacity(256);
            for c in [2u32, 1, 0, 0, 1, 0] {
                push_u32(&mut hdr, c);
            }
            for m in [0.0f64, 1e-4, 0.0, 0.0, 1e-5, 0.0] {
                push_f64(&mut hdr, m);
            }
            push_f64(&mut hdr, 0.5); // time = a = 0.5 (z = 1.0)
            push_f64(&mut hdr, 1.0); // redshift
            push_i32(&mut hdr, 1); // flag_sfr
            push_i32(&mut hdr, 0); // flag_feedback
            for c in [2u32, 1, 0, 0, 1, 0] {
                push_u32(&mut hdr, c);
            }
            push_i32(&mut hdr, 1); // flag_cooling
            push_i32(&mut hdr, 1); // num_files
            push_f64(&mut hdr, 1000.0); // box_size [ckpc/h]
            push_f64(&mut hdr, 0.3089); // omega0
            push_f64(&mut hdr, 0.6911); // omega_lambda
            push_f64(&mut hdr, 0.6774); // hubble_param
            hdr.resize(256, 0);
            push_record(&mut out, &hdr);

            // POS (4 particles * 3 f32)
            let mut pos_blk = Vec::new();
            for v in [100.0f32, 200.0, 300.0, 120.0, 210.0, 310.0, 500.0, 500.0, 500.0, 110.0, 205.0, 305.0] {
                push_f32(&mut pos_blk, v);
            }
            push_record(&mut out, &pos_blk);

            // VEL (4 particles * 3 f32)
            let mut vel_blk = Vec::new();
            for v in [40.0f32, -20.0, 10.0, -30.0, 15.0, -5.0, 0.0, 0.0, 0.0, 5.0, 5.0, 5.0] {
                push_f32(&mut vel_blk, v);
            }
            push_record(&mut out, &vel_blk);

            // ID (4 * u32)
            let mut id_blk = Vec::new();
            for id in [1u32, 2, 3, 4] {
                push_u32(&mut id_blk, id);
            }
            push_record(&mut out, &id_blk);

            // MASS (2 variable-mass gas particles)
            let mut mass_blk = Vec::new();
            for m in [1.0e-5f32, 2.0e-5] {
                push_f32(&mut mass_blk, m);
            }
            push_record(&mut out, &mass_blk);

            // U, RHO, NE, NH, HSML, SFR (each 2 gas f32)
            for vals in [
                [400.0f32, 800.0],   // U
                [1.0e-4f32, 2.0e-4], // RHO
                [1.15f32, 1.15],     // NE
                [0.01f32, 0.02],     // NH
                [10.0f32, 12.0],     // HSML
                [0.25f32, 0.0],      // SFR
            ] {
                let mut blk = Vec::new();
                for v in vals {
                    push_f32(&mut blk, v);
                }
                push_record(&mut out, &blk);
            }
            out
        };

        for (is_be, expected_bo) in [(false, "little_endian"), (true, "big_endian")] {
            let bytes = build_gadget2(is_be);
            let det = detect_dataset_format(Some("snapshot_050.snap"), &bytes);
            assert_eq!(det.format, DatasetFormat::Gadget4Arepo);
            assert_eq!(det.byte_order.as_deref(), Some(expected_bo));

            let raw = parse_dataset_bytes(&bytes, Some("snapshot_050.snap")).unwrap();
            assert_eq!(raw.num_dm_particles, 1);
            assert_eq!(raw.num_star_particles, 1);
            assert!(raw.periodic_hint);
            assert!(raw.columns.contains_key("PartType0/Density"));
            assert!(raw.columns.contains_key("PartType0/InternalEnergy"));
            assert!(raw.columns.contains_key("PartType0/SmoothingLength"));

            let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
            let (snap, _) =
                convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None)
                    .unwrap();
            assert_eq!(snap.len(), 2);
            // 2 particles spanning a tiny fraction of BoxSize are not a full periodic box (#1460).
            assert!(!snap.meta.periodic);
            assert!(snap.meta.periodic_origin_kpc.is_none());
            assert!(snap.meta.cosmology.is_some());
            assert_eq!(snap.ne_cm3.len(), 2);
            assert_eq!(snap.sfr_msun_yr.len(), 2);
            assert_rel_close(snap.sfr_msun_yr[0] as f64, 0.25, 1e-5, "Gadget-2 SFR");
            assert!(snap.temp_k[0] > 1000.0 && snap.temp_k[1] > snap.temp_k[0]);
        }
    }

    #[test]
    fn test_corner_box_y_z_axis_and_periodic_wrapping() {
        let mut columns = BTreeMap::new();
        // Thin disk in X ([1, 2]) but near the [0, 100) periodic boundary along Y and Z!
        columns.insert("x".into(), vec![1.0, 1.5, 2.0]);
        columns.insert("y".into(), vec![92.0, 96.0, 98.0]);
        columns.insert("z".into(), vec![88.0, 91.0, 94.0]);
        columns.insert("nh".into(), vec![1e-2, 2e-2, 1e-2]);
        columns.insert("temp".into(), vec![1e4, 2e4, 3e4]);

        let raw = ParsedRawDataset {
            dataset_name: "yz_disk".into(),
            detection: FormatDetectionResult {
                format: DatasetFormat::Gadget4Arepo,
                format_id: DatasetFormat::Gadget4Arepo.id().into(),
                display_name: DatasetFormat::Gadget4Arepo.display_name().into(),
                confidence: 1.0,
                evidence: vec![],
                byte_order: None,
                delimiter: None,
            },
            columns,
            column_units: BTreeMap::new(),
            column_dtypes: BTreeMap::new(),
            redshift: 0.0,
            box_size_kpc_hint: Some(100.0),
            rvir_kpc_hint: Some(40.0),
            periodic_hint: true,
            num_dm_particles: 0,
            num_star_particles: 0,
            stars: None,
            native_snapshot: None,
            inferred_units: UnitConversionSpec::from_preset(UnitPreset::AstroKpcMsunKms),
            units_locked: false,
            notes: vec![],
        };
        let mapping = SchemaMapping {
            x: Some("x".into()),
            y: Some("y".into()),
            z: Some("z".into()),
            density: Some("nh".into()),
            temperature: Some("temp".into()),
            ..Default::default()
        };
        let (snap, _) = convert_to_gas_snapshot(&raw, &mapping, &raw.inferred_units, None).unwrap();
        // A 1x6x6 kpc clump inside a 100 kpc box is not a full periodic box, so meta.periodic
        // must stay false while minimum-image recentering still centers Y/Z around 0 (#1460).
        assert!(!snap.meta.periodic, "sparse clump must not claim full periodic box");
        assert!(snap.meta.periodic_origin_kpc.is_none());
        // Centroid-centered even though X is tiny ([1, 2])
        assert!(
            snap.y_kpc.iter().all(|&y| y.abs() < 10.0),
            "expected Y to be centered around 0, got {:?}",
            snap.y_kpc
        );
        assert!(
            snap.z_kpc.iter().all(|&z| z.abs() < 10.0),
            "expected Z to be centered around 0, got {:?}",
            snap.z_kpc
        );
    }

    #[test]
    fn test_ecsv_meta_block_reordered_header_truncated_rows_and_csv_quotes() {
        let ecsv = "\
# %ECSV 1.0
# ---
# datatype:
# - name: x
#   unit: kpc
#   datatype: float64
# - name: y
#   unit: kpc
#   datatype: float64
# - name: z
#   unit: kpc
#   datatype: float64
# - name: n_H
#   unit: cm**-3
#   datatype: float64
# - name: T_K
#   unit: K
#   datatype: float64
# meta:
#   unit: bogus_meta_unit
#   datatype: bogus_meta_dtype
#   redshift: 0.42
z,y,x,T_K,n_H
30.0,20.0,10.0,15000.0,0.02
1.0,2.0
";
        let raw = parse_astropy_ecsv(ecsv, "reordered.ecsv").unwrap();
        // meta: block must NOT overwrite T_K's unit or datatype
        assert_eq!(raw.column_units.get("T_K").map(String::as_str), Some("K"));
        assert_eq!(raw.column_dtypes.get("T_K").map(String::as_str), Some("float64"));
        // CSV header order (z,y,x,T_K,n_H) must bind each column's values to the right name
        assert_eq!(raw.columns["x"], vec![10.0]);
        assert_eq!(raw.columns["y"], vec![20.0]);
        assert_eq!(raw.columns["z"], vec![30.0]);
        assert_eq!(raw.columns["T_K"], vec![15000.0]);
        assert_eq!(raw.columns["n_H"], vec![0.02]);
        // Truncated row must emit a warning note instead of silently disappearing
        assert!(
            raw.notes.iter().any(|n| n.contains("truncated")),
            "expected truncated row warning, got {:?}",
            raw.notes
        );

        // RFC-4180 quoted CSV field containing commas must not shift columns
        let quoted_csv = "\
label,x,y,z,n_H,T_K
\"halo, central \"\"A\"\"\",-5.0,12.0,7.0,0.03,25000
";
        let raw_csv = parse_delimited_table(quoted_csv, "quoted.csv").unwrap();
        assert_eq!(raw_csv.columns["x"], vec![-5.0]);
        assert_eq!(raw_csv.columns["y"], vec![12.0]);
        assert_eq!(raw_csv.columns["z"], vec![7.0]);
        assert_eq!(raw_csv.columns["n_H"], vec![0.03]);
        assert_eq!(raw_csv.columns["T_K"], vec![25000.0]);
    }

    #[test]
    fn test_cgsram01_binary_rejected_and_ramses_hydro_extensions_supported() {
        assert!((RAMSES_VOLUME_EQ_DIAMETER_GAMMA.powi(3) - 6.0 / std::f64::consts::PI).abs() < 1e-12);

        let mut bin_payload = b"CGSRAM01".to_vec();
        bin_payload.extend_from_slice(&[0u8; 32]);
        let det_bin = detect_dataset_format(Some("snapshot.ramses"), &bin_payload);
        assert_eq!(det_bin.format, DatasetFormat::Unknown);
        assert_eq!(det_bin.confidence, 0.0);
        let err_bin = parse_dataset_bytes(&bin_payload, Some("snapshot.ramses")).unwrap_err();
        let msg = err_bin.to_string();
        assert!(msg.contains("CGSRAM01") && !msg.contains("not valid UTF-8"), "{msg}");

        let table = "x,y,z,vx,vy,vz,rho,T_K,Z,dx\n0.1,0.2,0.3,1.0,2.0,3.0,1.0,1.5e4,0.0127,0.05\n";
        for fname in ["cells.ramses", "cells.hydro"] {
            let det = detect_dataset_format(Some(fname), table.as_bytes());
            assert_eq!(det.format, DatasetFormat::RamsesAmr, "{fname}");
            let raw = parse_dataset_bytes(table.as_bytes(), Some(fname)).unwrap();
            assert_eq!(raw.detection.format, DatasetFormat::RamsesAmr);
            assert_eq!(raw.columns["rho"], vec![1.0]);
            let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
            let (snap, _) =
                convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None)
                    .unwrap();
            assert_eq!(snap.meta.format, SimFormat::Ramses);
            let want_hsml = 0.05 * 100.0 * RAMSES_VOLUME_EQ_DIAMETER_GAMMA;
            assert_rel_close(snap.hsml_kpc[0] as f64, want_hsml, 1e-5, fname);
        }
    }

    #[test]
    fn test_ramses_detect_no_info_hijack_and_native_info_path_routing() {
        let csv = "halo_id,x,y,z,n_H,T_K\n1,10,20,30,0.01,1e4\n2,15,25,35,0.02,2e4\n";
        let det = detect_dataset_format(Some("halo_info_summary.csv"), csv.as_bytes());
        assert_eq!(det.format, DatasetFormat::TabularCsvTsv);

        let dir = unique_tmp_dir("native-info-route");
        let out_dir = dir.join("output_00080");
        fs::create_dir_all(&out_dir).unwrap();
        let info_path = out_dir.join("info_00080.txt");
        fs::write(
            &info_path,
            "ncpu = 1\nndim = 3\nlevelmin = 3\nlevelmax = 3\nboxlen = 1.0\n\
             unit_l = 3.085677581491367e22\nunit_d = 1e-24\nunit_t = 3.085677581491367e15\n",
        )
        .unwrap();
        fs::write(out_dir.join("amr_00080.out00001"), b"amr").unwrap();
        fs::write(out_dir.join("hydro_00080.out00001"), b"hydro").unwrap();

        assert!(is_native_snapshot_path(&out_dir));
        assert!(is_native_snapshot_path(&info_path));

        // Sibling CSV table or inline # HYDRO_TABLE keeps text-table mode (`false`).
        fs::write(out_dir.join("hydro_cells.csv"), "x,y,z,rho,P,dx\n").unwrap();
        assert!(!is_native_snapshot_path(&info_path));
        fs::remove_file(out_dir.join("hydro_cells.csv")).unwrap();
        fs::write(
            &info_path,
            "ncpu = 1\nunit_l = 1e21\nunit_d = 1e-24\nunit_t = 1e14\n# HYDRO_TABLE\nx,y,z,rho,P,dx\n",
        )
        .unwrap();
        assert!(!is_native_snapshot_path(&info_path));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_gadget2_binary_entropy_multifile_metals_f64_and_type2() {
        let push_u32 = |v: &mut Vec<u8>, x: u32, is_be: bool| {
            v.extend_from_slice(&if is_be { x.to_be_bytes() } else { x.to_le_bytes() });
        };
        let push_i32 = |v: &mut Vec<u8>, x: i32, is_be: bool| {
            v.extend_from_slice(&if is_be { x.to_be_bytes() } else { x.to_le_bytes() });
        };
        let push_f64 = |v: &mut Vec<u8>, x: f64, is_be: bool| {
            v.extend_from_slice(&if is_be { x.to_be_bytes() } else { x.to_le_bytes() });
        };
        let push_record = |dst: &mut Vec<u8>, payload: &[u8], is_be: bool| {
            push_u32(dst, payload.len() as u32, is_be);
            dst.extend_from_slice(payload);
            push_u32(dst, payload.len() as u32, is_be);
        };
        let push_type2_block = |dst: &mut Vec<u8>, tag: &[u8; 4], payload: &[u8], is_be: bool| {
            let mut tag_blk = Vec::with_capacity(8);
            tag_blk.extend_from_slice(tag);
            push_u32(&mut tag_blk, (payload.len() + 8) as u32, is_be);
            push_record(dst, &tag_blk, is_be);
            push_record(dst, payload, is_be);
        };

        let make_header = |n_gas: u32,
                           n_star: u32,
                           n_tot_gas: u32,
                           num_files: i32,
                           flag_age: i32,
                           flag_metals: i32,
                           flag_entropy: i32,
                           a_val: f64,
                           is_be: bool| {
            let mut hdr = Vec::with_capacity(256);
            for c in [n_gas, 0, 0, 0, n_star, 0] {
                push_u32(&mut hdr, c, is_be);
            }
            for m in [1e-5f64, 0.0, 0.0, 0.0, 1e-5, 0.0] {
                push_f64(&mut hdr, m, is_be);
            }
            push_f64(&mut hdr, a_val, is_be); // time
            push_f64(&mut hdr, 1.0 / a_val - 1.0, is_be); // redshift
            push_i32(&mut hdr, 0, is_be); // flag_sfr
            push_i32(&mut hdr, 0, is_be); // flag_feedback
            for c in [n_tot_gas, 0, 0, 0, n_star, 0] {
                push_u32(&mut hdr, c, is_be);
            }
            push_i32(&mut hdr, 0, is_be); // flag_cooling
            push_i32(&mut hdr, num_files, is_be);
            push_f64(&mut hdr, 1000.0, is_be); // box_size
            push_f64(&mut hdr, 0.3089, is_be); // omega0
            push_f64(&mut hdr, 0.6911, is_be); // omega_lambda
            push_f64(&mut hdr, 0.6774, is_be); // hubble_param
            push_i32(&mut hdr, flag_age, is_be); // 160..164
            push_i32(&mut hdr, flag_metals, is_be); // 164..168
            for _ in 0..6 {
                push_u32(&mut hdr, 0, is_be); // npartTotalHighWord 168..192
            }
            push_i32(&mut hdr, flag_entropy, is_be); // 192..196
            hdr.resize(256, 0);
            hdr
        };

        // 1. Type-1 f64 binary with flag_entropy_instead_u=1, num_files=4, flag_stellarage=1, flag_metals=2
        let a_val = 0.5_f64;
        let rho_code = 1.2e-4_f64;
        let target_u = 650.0_f64;
        let rho_phys_code = rho_code / a_val.powi(3);
        let entropy_a = (DEFAULT_GAMMA - 1.0) * target_u / rho_phys_code.powf(DEFAULT_GAMMA - 1.0);

        let mut t1 = Vec::new();
        let hdr1 = make_header(2, 1, 8, 4, 1, 2, 1, a_val, false);
        push_record(&mut t1, &hdr1, false);
        let mut pos_blk = Vec::new();
        for v in [10.0f64, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0, 80.0, 90.0] {
            push_f64(&mut pos_blk, v, false);
        }
        push_record(&mut t1, &pos_blk, false);
        let mut vel_blk = Vec::new();
        for _ in 0..9 {
            push_f64(&mut vel_blk, 0.0, false);
        }
        push_record(&mut t1, &vel_blk, false);
        let mut id_blk = Vec::new();
        for id in [1u32, 2, 3] {
            push_u32(&mut id_blk, id, false);
        }
        push_record(&mut t1, &id_blk, false);
        // U (entropy A), RHO, HSML, AGE (1 star), Z ((2 gas + 1 star) * 2 cols)
        let mut u_blk = Vec::new();
        for _ in 0..2 {
            push_f64(&mut u_blk, entropy_a, false);
        }
        push_record(&mut t1, &u_blk, false);
        let mut rho_blk = Vec::new();
        for _ in 0..2 {
            push_f64(&mut rho_blk, rho_code, false);
        }
        push_record(&mut t1, &rho_blk, false);
        let mut hsml_blk = Vec::new();
        for v in [3.0f64, 4.0] {
            push_f64(&mut hsml_blk, v, false);
        }
        push_record(&mut t1, &hsml_blk, false);
        let mut age_blk = Vec::new();
        push_f64(&mut age_blk, 0.4, false);
        push_record(&mut t1, &age_blk, false);
        let mut z_blk = Vec::new();
        // gas 0, gas 1, star 0; 2 cols each (col 0 = total Z)
        for v in [0.0127f64, 0.25, 0.0254, 0.25, 0.005, 0.24] {
            push_f64(&mut z_blk, v, false);
        }
        push_record(&mut t1, &z_blk, false);

        let raw1 = parse_gadget2_binary(&t1, "t1_f64.snap").unwrap();
        assert_eq!(raw1.column_dtypes.get("PartType0/InternalEnergy").map(String::as_str), Some("float64"));
        assert_eq!(raw1.column_dtypes.get("PartType0/Metallicity").map(String::as_str), Some("float64"));
        assert_rel_close(raw1.columns["PartType0/InternalEnergy"][0], target_u, 1e-10, "entropy->u");
        assert_rel_close(raw1.columns["PartType0/Metallicity"][0], 0.0127, 1e-12, "gas 0 Z");
        assert_rel_close(raw1.columns["PartType0/Metallicity"][1], 0.0254, 1e-12, "gas 1 Z");
        assert!(
            raw1.notes.iter().any(|n| n.contains("num_files=4")),
            "expected multi-file shard warning, got {:?}",
            raw1.notes
        );
        assert!(
            raw1.notes.iter().any(|n| n.contains("flag_entropy_instead_u=1")),
            "expected entropy conversion note, got {:?}",
            raw1.notes
        );

        // 2. flag_entropy_instead_u=1 without RHO must return an explicit error
        let mut t1_norho = Vec::new();
        let hdr_norho = make_header(2, 0, 2, 1, 0, 0, 1, 1.0, false);
        push_record(&mut t1_norho, &hdr_norho, false);
        push_record(&mut t1_norho, &pos_blk[..6 * 8], false);
        push_record(&mut t1_norho, &vel_blk[..6 * 8], false);
        push_record(&mut t1_norho, &id_blk[..2 * 4], false);
        push_record(&mut t1_norho, &u_blk, false);
        let err = parse_gadget2_binary(&t1_norho, "norho.snap").unwrap_err();
        assert!(err.to_string().contains("RHO"), "{err}");

        // 3. Type-2 ("HEAD" 8-byte label records, big-endian) with an unknown "POT " block and "Z   " block
        let mut t2 = Vec::new();
        let hdr2 = make_header(2, 0, 2, 1, 0, 1, 0, 1.0, true);
        push_type2_block(&mut t2, b"HEAD", &hdr2, true);
        let mut pos2 = Vec::new();
        for v in [10.0f64, 20.0, 30.0, 40.0, 50.0, 60.0] {
            push_f64(&mut pos2, v, true);
        }
        push_type2_block(&mut t2, b"POS ", &pos2, true);
        let mut vel2 = Vec::new();
        for _ in 0..6 {
            push_f64(&mut vel2, 5.0, true);
        }
        push_type2_block(&mut t2, b"VEL ", &vel2, true);
        let mut id2 = Vec::new();
        for id in [10u32, 20] {
            push_u32(&mut id2, id, true);
        }
        push_type2_block(&mut t2, b"ID  ", &id2, true);
        let mut u2 = Vec::new();
        for v in [300.0f64, 400.0] {
            push_f64(&mut u2, v, true);
        }
        push_type2_block(&mut t2, b"U   ", &u2, true);
        let mut pot2 = Vec::new();
        for v in [-1.0f64, -2.0] {
            push_f64(&mut pot2, v, true);
        }
        push_type2_block(&mut t2, b"POT ", &pot2, true);
        let mut z2 = Vec::new();
        for v in [0.00635f64, 0.01905] {
            push_f64(&mut z2, v, true);
        }
        push_type2_block(&mut t2, b"Z   ", &z2, true);

        let det2 = detect_dataset_format(Some("snapshot_050"), &t2);
        assert_eq!(det2.format, DatasetFormat::Gadget4Arepo);
        assert_eq!(det2.byte_order.as_deref(), Some("big_endian"));
        let raw2 = parse_dataset_bytes(&t2, Some("snapshot_050")).unwrap();
        assert!(raw2.notes.iter().any(|n| n.contains("Type-2")));
        assert_rel_close(raw2.columns["PartType0/InternalEnergy"][1], 400.0, 1e-12, "type2 u");
        assert_rel_close(raw2.columns["PartType0/Metallicity"][0], 0.00635, 1e-12, "type2 Z");
    }

    #[test]
    fn test_gadget_json_positive_units_and_bfield_code_unit_defaults() {
        // 1. Non-positive or non-finite Unit* attributes in JSON must be rejected.
        for bad in ["0.0", "-1.0", "null"] {
            let payload = format!(
                r#"{{"Header":{{"UnitLength_in_cm":{bad}}},"PartType0":{{"Coordinates":[[1,2,3]],"Density":[1e-5],"InternalEnergy":[100]}}}}"#
            );
            let err = parse_gadget_swift_json(&payload, "bad_unit.json").unwrap_err();
            assert!(err.to_string().contains("UnitLength_in_cm"), "{err}");
        }

        // 2. UnitPreset::Gadget4 and parse_gadget_swift_json default MagneticField to CodeUnit,
        // while explicit MagneticField_unit="uG" preserves physical uG.
        let a = 0.5_f64;
        let h = 0.7_f64;
        let u_l = KPC_CM;
        let u_m = 1.0e10 * MSUN_G;
        let u_v = 1.0e5;
        let b_code = 1.5e-6_f64;
        let expected_ug = b_code * (h / (a * a)) * (u_m / u_l.powi(3)).sqrt() * u_v * 1.0e6;

        let code_payload = serde_json::json!({
            "sim_code": "Gadget-4",
            "Header": {
                "Redshift": 1.0,
                "Time": a,
                "HubbleParam": h,
                "Omega0": 0.3,
                "OmegaLambda": 0.7,
                "ComovingIntegrationOn": 1,
                "UnitLength_in_cm": u_l,
                "UnitMass_in_g": u_m,
                "UnitVelocity_in_cm_per_s": u_v
            },
            "PartType0": {
                "Coordinates": [[10.0, 20.0, 30.0]],
                "Density": [1.0e-5],
                "InternalEnergy": [500.0],
                "MagneticField": [[b_code, 0.0, 0.0]]
            }
        })
        .to_string();
        let raw_code = parse_gadget_swift_json(&code_payload, "g4_code_b.json").unwrap();
        assert_eq!(raw_code.inferred_units.bfield_unit, BFieldUnit::CodeUnit);
        assert_eq!(raw_code.column_units.get("PartType0/MagneticField[x]").map(String::as_str), Some("code_bfield"));
        let rep_code = inspect_parsed_dataset(&raw_code, None, None).unwrap();
        let (snap_code, _) = convert_to_gas_snapshot(&raw_code, &rep_code.suggested_mapping, &rep_code.suggested_units, None).unwrap();
        assert_rel_close(snap_code.bx_ug[0] as f64, expected_ug, 1e-5, "Gadget4 CodeUnit bfield");

        let ug_payload = serde_json::json!({
            "sim_code": "Gadget-4",
            "MagneticField_unit": "uG",
            "Header": {
                "Redshift": 1.0,
                "Time": a,
                "HubbleParam": h,
                "ComovingIntegrationOn": 1,
                "UnitLength_in_cm": u_l,
                "UnitMass_in_g": u_m,
                "UnitVelocity_in_cm_per_s": u_v
            },
            "PartType0": {
                "Coordinates": [[10.0, 20.0, 30.0]],
                "Density": [1.0e-5],
                "InternalEnergy": [500.0],
                "MagneticField": [[4.25, 0.0, 0.0]]
            }
        })
        .to_string();
        let raw_ug = parse_gadget_swift_json(&ug_payload, "g4_ug_b.json").unwrap();
        assert_eq!(raw_ug.inferred_units.bfield_unit, BFieldUnit::MicroGauss);
        assert_eq!(raw_ug.column_units.get("PartType0/MagneticField[x]").map(String::as_str), Some("uG"));
        let rep_ug = inspect_parsed_dataset(&raw_ug, None, None).unwrap();
        let (snap_ug, _) = convert_to_gas_snapshot(&raw_ug, &rep_ug.suggested_mapping, &rep_ug.suggested_units, None).unwrap();
        assert_rel_close(snap_ug.bx_ug[0] as f64, 4.25, 1e-5, "explicit uG bfield");

        // 3. HoistedUnitFactors::from_spec guards non-positive unit_length_cm / unit_mass_g.
        let mut bad_spec = UnitConversionSpec::from_preset(UnitPreset::Gadget4);
        bad_spec.unit_length_cm = 0.0;
        bad_spec.unit_mass_g = -5.0;
        let hoisted = HoistedUnitFactors::from_spec(&bad_spec);
        assert!(hoisted.length_scale.is_finite() && hoisted.length_scale > 0.0);
        assert!(hoisted.mass_scale.is_finite() && hoisted.mass_scale > 0.0);
    }

    #[test]
    fn test_inferred_units_for_nh_tk_space_cgs_and_1e10_msun_kpc3() {
        // 1. ECSV using HaloSight canonical n_H with space-separated `g cm**-3` and T_K with `eV`
        let ecsv_cgs = "\
# %ECSV 1.0
# ---
# datatype:
# - {name: x, unit: kpc, datatype: float64}
# - {name: y, unit: kpc, datatype: float64}
# - {name: z, unit: kpc, datatype: float64}
# - {name: n_H, unit: 'g cm**-3', datatype: float64}
# - {name: T_K, unit: eV, datatype: float64}
# - {name: hsml, unit: kpc, datatype: float64}
x,y,z,n_H,T_K,hsml
-10.0,5.0,-2.0,2.203e-24,1.5,1.2
";
        let raw_cgs = parse_dataset_bytes(ecsv_cgs.as_bytes(), Some("nh_cgs_ev.ecsv")).unwrap();
        assert_eq!(raw_cgs.inferred_units.density_unit, DensityUnit::GPerCm3);
        assert_eq!(raw_cgs.inferred_units.thermal_unit, ThermalUnit::ElectronVolt);
        let rep_cgs = inspect_parsed_dataset(&raw_cgs, None, None).unwrap();
        let (snap_cgs, _) =
            convert_to_gas_snapshot(&raw_cgs, &rep_cgs.suggested_mapping, &rep_cgs.suggested_units, None)
                .unwrap();
        let expected_nh = rho_cgs_to_nh_cm3(2.203e-24, DEFAULT_XH);
        assert_rel_close(snap_cgs.nh_cm3[0] as f64, expected_nh, 1e-5, "n_H g cm**-3 -> cm^-3");
        assert_rel_close(snap_cgs.temp_k[0] as f64, 1.5 * KELVIN_PER_EV, 1e-5, "T_K eV -> K");

        // 2. IPAC table using n_H in `1e10 Msun / kpc**3` and T_K in `erg/g`
        let ipac = "\
\\comment IPAC table with 1e10 Msun / kpc**3 and erg/g
|   x   |   y   |   z   |        n_H        |     T_K     |
|double |double |double |      double       |   double    |
|  kpc  |  kpc  |  kpc  | 1e10 Msun / kpc**3|    erg/g    |
| null  | null  | null  |       null        |    null     |
 -5.0    4.0     3.0     1.0e-4              2.0e12
";
        let raw_ipac = parse_dataset_bytes(ipac.as_bytes(), Some("clouds.ipac")).unwrap();
        assert_eq!(raw_ipac.inferred_units.density_unit, DensityUnit::Msun1e10PerKpc3);
        assert_eq!(
            raw_ipac.inferred_units.thermal_unit,
            ThermalUnit::SpecificInternalEnergyCgs
        );
        let rep_ipac = inspect_parsed_dataset(&raw_ipac, None, None).unwrap();
        let (snap_ipac, _) = convert_to_gas_snapshot(
            &raw_ipac,
            &rep_ipac.suggested_mapping,
            &rep_ipac.suggested_units,
            None,
        )
        .unwrap();
        let expected_nh_ipac =
            rho_cgs_to_nh_cm3(1.0e-4 * 1.0e10 * MSUN_G / (KPC_CM * KPC_CM * KPC_CM), DEFAULT_XH);
        let expected_t_ipac =
            internal_energy_to_temp_k(2.0e12, DEFAULT_GAMMA, DEFAULT_MU_IONIZED);
        assert_rel_close(
            snap_ipac.nh_cm3[0] as f64,
            expected_nh_ipac,
            1e-5,
            "n_H 1e10 Msun/kpc**3 -> cm^-3",
        );
        assert_rel_close(
            snap_ipac.temp_k[0] as f64,
            expected_t_ipac,
            1e-5,
            "T_K erg/g -> K",
        );

        // 3. Length-less `z` (e.g. dimensionless redshift) must not override coordinate length unit
        let mut units = UnitConversionSpec::from_preset(UnitPreset::AstroKpcMsunKms);
        let mut col_units = BTreeMap::new();
        col_units.insert("x".into(), "Mpc".into());
        col_units.insert("z".into(), "dimensionless".into());
        col_units.insert("hsml".into(), "Mpc".into());
        apply_inferred_units_from_strings(&mut units, &col_units);
        assert_eq!(units.length_unit, LengthUnit::Mpc);
    }

    #[test]
    fn test_utf8_bom_stripped_for_ecsv_ipac_csv_and_tsv() {
        let bom = "\u{feff}";

        // 1. BOM-prefixed ECSV
        let ecsv = format!(
            "{bom}# %ECSV 1.0\n# ---\n# datatype:\n# - {{name: x, unit: kpc, datatype: float64}}\n# - {{name: y, unit: kpc, datatype: float64}}\n# - {{name: z, unit: kpc, datatype: float64}}\n# - {{name: n_H, unit: cm**-3, datatype: float64}}\n# - {{name: T_K, unit: K, datatype: float64}}\nx,y,z,n_H,T_K\n-10,20,-5,0.05,12000\n"
        );
        let raw_ecsv = parse_dataset_bytes(ecsv.as_bytes(), Some("bom.ecsv")).unwrap();
        let rep_ecsv = inspect_parsed_dataset(&raw_ecsv, None, None).unwrap();
        let (snap_ecsv, _) = convert_to_gas_snapshot(
            &raw_ecsv,
            &rep_ecsv.suggested_mapping,
            &rep_ecsv.suggested_units,
            None,
        )
        .unwrap();
        assert_rel_close(snap_ecsv.x_kpc[0] as f64, -10.0, 1e-5, "BOM ECSV x_kpc");
        assert_rel_close(snap_ecsv.nh_cm3[0] as f64, 0.05, 1e-5, "BOM ECSV n_H");

        // 2. BOM-prefixed IPAC with \ comments and |...| headers
        let ipac = format!(
            "{bom}\\ IPAC catalog exported with UTF-8 BOM\n|  x  |  y  |  z  |  n_H  |  T_K  |\n|double|double|double|double|double|\n| kpc | kpc | kpc | cm**-3 |  K  |\n -8.0  12.0  4.0  0.02  25000.0\n"
        );
        let raw_ipac = parse_dataset_bytes(ipac.as_bytes(), Some("bom.tbl")).unwrap();
        let rep_ipac = inspect_parsed_dataset(&raw_ipac, None, None).unwrap();
        let (snap_ipac, _) = convert_to_gas_snapshot(
            &raw_ipac,
            &rep_ipac.suggested_mapping,
            &rep_ipac.suggested_units,
            None,
        )
        .unwrap();
        assert_rel_close(snap_ipac.x_kpc[0] as f64, -8.0, 1e-5, "BOM IPAC x_kpc");
        assert_rel_close(snap_ipac.temp_k[0] as f64, 25000.0, 1e-5, "BOM IPAC T_K");

        // 3. BOM-prefixed CSV and TSV (first column `x` must not become `\u{feff}x`)
        let csv = format!("{bom}x,y,z,n_H,T_K\n-5.0,6.0,7.0,0.03,18000\n");
        let raw_csv = parse_dataset_bytes(csv.as_bytes(), Some("bom.csv")).unwrap();
        let rep_csv = inspect_parsed_dataset(&raw_csv, None, None).unwrap();
        assert_eq!(rep_csv.suggested_mapping.x.as_deref(), Some("x"));
        let (snap_csv, _) = convert_to_gas_snapshot(
            &raw_csv,
            &rep_csv.suggested_mapping,
            &rep_csv.suggested_units,
            None,
        )
        .unwrap();
        assert_rel_close(snap_csv.x_kpc[0] as f64, -5.0, 1e-5, "BOM CSV x_kpc");

        let tsv = format!("{bom}x\ty\tz\tn_H\tT_K\n-3.0\t4.0\t5.0\t0.04\t22000\n");
        let raw_tsv = parse_dataset_bytes(tsv.as_bytes(), Some("bom.tsv")).unwrap();
        let rep_tsv = inspect_parsed_dataset(&raw_tsv, None, None).unwrap();
        assert_eq!(rep_tsv.suggested_mapping.x.as_deref(), Some("x"));
        let (snap_tsv, _) = convert_to_gas_snapshot(
            &raw_tsv,
            &rep_tsv.suggested_mapping,
            &rep_tsv.suggested_units,
            None,
        )
        .unwrap();
        assert_rel_close(snap_tsv.x_kpc[0] as f64, -3.0, 1e-5, "BOM TSV x_kpc");
    }

    #[test]
    fn test_format_and_delimiter_detection_info_prefix_two_col_tsv_and_quoted_csv() {
        // 1. Filenames containing `info_` with tabular extensions must not misroute to RAMSES
        let csv = "x,y,z,n_H,T_K\n-10.0,5.0,2.0,0.01,15000.0\n";
        let det_csv = detect_dataset_format(Some("halo_info_catalog.csv"), csv.as_bytes());
        assert_eq!(det_csv.format, DatasetFormat::TabularCsvTsv);
        let raw_info = parse_dataset_bytes(csv.as_bytes(), Some("halo_info_catalog.csv")).unwrap();
        assert_eq!(raw_info.columns["x"], vec![-10.0]);

        let tsv_info = "x\ty\tz\tn_H\tT_K\n-10.0\t5.0\t2.0\t0.01\t15000.0\n";
        let det_tsv_info =
            detect_dataset_format(Some("cgm_info_table.tsv"), tsv_info.as_bytes());
        assert_eq!(det_tsv_info.format, DatasetFormat::TabularCsvTsv);

        // 2. Two-column TSV and semicolon tables must detect `\t` and `;` instead of falling back to `,`
        let two_tsv = "x\ty\n1.5\t2.5\n3.5\t4.5\n";
        let det_2tsv = detect_dataset_format(Some("pairs.tsv"), two_tsv.as_bytes());
        assert_eq!(det_2tsv.format, DatasetFormat::TabularCsvTsv);
        assert_eq!(det_2tsv.delimiter.as_deref(), Some("\t"));
        let raw_2tsv = parse_delimited_table(two_tsv, "pairs.tsv").unwrap();
        assert_eq!(raw_2tsv.columns["x"], vec![1.5, 3.5]);
        assert_eq!(raw_2tsv.columns["y"], vec![2.5, 4.5]);

        let two_semi = "x;y\n10.0;20.0\n30.0;40.0\n";
        let det_2semi = detect_dataset_format(Some("pairs.csv"), two_semi.as_bytes());
        assert_eq!(det_2semi.delimiter.as_deref(), Some(";"));
        let raw_2semi = parse_delimited_table(two_semi, "pairs.csv").unwrap();
        assert_eq!(raw_2semi.columns["x"], vec![10.0, 30.0]);
        assert_eq!(raw_2semi.columns["y"], vec![20.0, 40.0]);

        // 3. Quoted-comma CSV with spaces in headers and quoted fields must detect `,`, not `' '`
        let quoted_spaced = "\
\"Halo Name\", \"x [kpc]\", \"y [kpc]\", \"z [kpc]\", \"n_H [cm**-3]\", \"T_K [K]\"
\"halo, A\", -12.0, 8.0, 4.0, 0.02, 18000.0
\"halo, B\", 15.0, -6.0, 3.0, 0.005, 350000.0
";
        let det_q = detect_dataset_format(Some("halos.csv"), quoted_spaced.as_bytes());
        assert_eq!(det_q.delimiter.as_deref(), Some(","));
        let raw_q = parse_dataset_bytes(quoted_spaced.as_bytes(), Some("halos.csv")).unwrap();
        assert_eq!(raw_q.columns["x"], vec![-12.0, 15.0]);
        assert_eq!(raw_q.columns["T_K"], vec![18000.0, 350000.0]);
    }

    #[test]
    fn test_tipsy_warnings_scale_factor_truncation_nsph0_unpadded28_and_space_ecsv_paths() {
        // 1. Tipsy default-unit warnings + hdr.time scale factor propagation
        let hdr = TipsyHeader {
            time: 0.5,
            nbodies: 1,
            ndim: 3,
            nsph: 1,
            ndark: 0,
            nstar: 0,
            pad: 0,
        };
        let gas = vec![TipsyGasParticle {
            mass: 1.0e5,
            pos: [-5.0, 3.0, 2.0],
            vel: [10.0, -10.0, 5.0],
            rho: 1.0e-25,
            temp: 2.0e4,
            hsmooth: 1.0,
            metals: DEFAULT_SOLAR_Z as f32,
            phi: 0.0,
        }];
        let bin = write_tipsy_binary(&hdr, &gas, &[], &[], true).unwrap();
        let raw_tipsy = parse_dataset_bytes(&bin, Some("dwarf.tipsy")).unwrap();
        assert_rel_close(raw_tipsy.inferred_units.scale_factor_a, 0.5, 1e-12, "tipsy scale_factor_a");
        assert!(
            raw_tipsy.notes.iter().any(|n| n.contains("does not embed N-body system units")),
            "expected default-unit note, got {:?}",
            raw_tipsy.notes
        );
        let rep_tipsy = inspect_parsed_dataset(&raw_tipsy, None, None).unwrap();
        assert!(
            rep_tipsy
                .diagnostics
                .warnings
                .iter()
                .any(|w| w.contains("lack embedded N-body unit metadata")),
            "expected default-unit warning in diagnostics, got {:?}",
            rep_tipsy.diagnostics.warnings
        );

        // 2. Truncated >1024 B Tipsy binary must detect as TipsyBinary and report truncation
        let hdr_trunc = TipsyHeader {
            time: 1.0,
            nbodies: 100,
            ndim: 3,
            nsph: 100,
            ndark: 0,
            nstar: 0,
            pad: 0,
        };
        let full_100 = write_tipsy_binary(
            &hdr_trunc,
            &vec![gas[0]; 100],
            &[],
            &[],
            true,
        )
        .unwrap();
        let truncated_2048 = &full_100[..2048];
        let det_trunc = detect_dataset_format(Some("trunc.tipsy"), truncated_2048);
        assert_eq!(det_trunc.format, DatasetFormat::TipsyBinary);
        let err_trunc = parse_dataset_bytes(truncated_2048, Some("trunc.tipsy")).unwrap_err();
        assert!(
            err_trunc.to_string().contains("Tipsy payload truncated"),
            "unexpected truncation error: {err_trunc}"
        );

        // 3. Tipsy nsph == 0 -> EmptyDataset
        let hdr_zero = TipsyHeader {
            time: 1.0,
            nbodies: 1,
            ndim: 3,
            nsph: 0,
            ndark: 1,
            nstar: 0,
            pad: 0,
        };
        let dm_only = write_tipsy_binary(
            &hdr_zero,
            &[],
            &[TipsyDarkParticle {
                mass: 1e6,
                pos: [1.0, 2.0, 3.0],
                vel: [0.0, 0.0, 0.0],
                eps: 0.1,
                phi: 0.0,
            }],
            &[],
            false,
        )
        .unwrap();
        let err_zero = parse_dataset_bytes(&dm_only, Some("dm_only.std")).unwrap_err();
        assert!(matches!(err_zero, UniversalImportError::EmptyDataset));

        // 4. 28-byte unpadded Tipsy header (bytes 28..32 omitted)
        let mut unpadded_28 = Vec::with_capacity(28 + 48);
        unpadded_28.extend_from_slice(&bin[..28]);
        unpadded_28.extend_from_slice(&bin[32..]);
        assert_eq!(unpadded_28.len(), 28 + 48);
        let raw_28 = parse_dataset_bytes(&unpadded_28, Some("unpadded.std")).unwrap();
        assert_rel_close(raw_28.columns["x"][0], -5.0, 1e-5, "28-byte Tipsy x");

        // 5. Space-delimited ECSV (both explicit `# delimiter: ' '` and implicit space delimiter)
        let space_ecsv = "\
# %ECSV 1.0
# ---
# datatype:
# - {name: x, unit: kpc, datatype: float64}
# - {name: y, unit: kpc, datatype: float64}
# - {name: z, unit: kpc, datatype: float64}
# - {name: n_H, unit: cm**-3, datatype: float64}
# - {name: T_K, unit: K, datatype: float64}
# delimiter: ' '
x y z n_H T_K
-4.0 8.0 -2.0 0.015 32000.0
";
        let raw_space = parse_dataset_bytes(space_ecsv.as_bytes(), Some("space.ecsv")).unwrap();
        assert_eq!(raw_space.columns["x"], vec![-4.0]);
        assert_eq!(raw_space.columns["T_K"], vec![32000.0]);

        let implicit_space_ecsv = space_ecsv.replace("# delimiter: ' '\n", "");
        let raw_imp_space =
            parse_dataset_bytes(implicit_space_ecsv.as_bytes(), Some("imp_space.ecsv")).unwrap();
        assert_eq!(raw_imp_space.columns["x"], vec![-4.0]);
        assert_eq!(raw_imp_space.columns["n_H"], vec![0.015]);

        // 6. parse_dataset_path on .tipsy, .std, .ecsv, and .ipac
        let dir = std::env::temp_dir().join(format!("cgs-r24-paths-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let p_tipsy = dir.join("halo.tipsy");
        let p_std = dir.join("halo.std");
        let p_ecsv = dir.join("clouds.ecsv");
        let p_ipac = dir.join("clouds.ipac");
        std::fs::write(&p_tipsy, &bin).unwrap();
        std::fs::write(&p_std, &unpadded_28).unwrap();
        std::fs::write(&p_ecsv, space_ecsv).unwrap();
        std::fs::write(
            &p_ipac,
            "\\ IRSA test\n| x | y | z | n_H | T_K |\n|double|double|double|double|double|\n| kpc | kpc | kpc | cm**-3 | K |\n| null | null | null | null | null |\n -2.0 3.0 4.0 0.02 15000.0\n",
        )
        .unwrap();

        assert_eq!(
            parse_dataset_path(&p_tipsy).unwrap().detection.format,
            DatasetFormat::TipsyBinary
        );
        assert_eq!(
            parse_dataset_path(&p_std).unwrap().detection.format,
            DatasetFormat::TipsyBinary
        );
        assert_eq!(
            parse_dataset_path(&p_ecsv).unwrap().detection.format,
            DatasetFormat::AstropyEcsv
        );
        assert_eq!(
            parse_dataset_path(&p_ipac).unwrap().detection.format,
            DatasetFormat::TabularCsvTsv
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_convert_to_gas_snapshot_remapped_cgs1_and_npz_preserves_ne_and_physics() {
        use std::io::Write as _;

        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(32)).unwrap();
        let n = snap.len();
        snap.meta.format = SimFormat::CgsBinary;
        snap.meta.periodic = true;
        snap.meta.cosmology =
            crate::cosmology::FlatLcdmCosmology::from_header(0.6774, 0.3089, 0.6911);
        snap.meta.xhat = [0.0, 1.0, 0.0];
        snap.meta.yhat = [0.0, 0.0, 1.0];
        snap.meta.lhat = [1.0, 0.0, 0.0];
        snap.meta.vsys_kms = Some([12.0, -8.0, 4.0]);
        snap.meta.file_to_local_basis = Some([
            [0.8, 0.6, 0.0],
            [-0.6, 0.8, 0.0],
            [0.0, 0.0, 1.0],
        ]);
        snap.nh_cm3 = vec![1.0e-3; n];
        snap.ne_cm3 = vec![0.0123; n];
        snap.sfr_msun_yr = vec![0.456; n];
        snap.dust_msun = vec![78.9; n];
        snap.black_holes = Some(crate::snapshot::BlackHoleParticles {
            x_kpc: vec![1.5],
            y_kpc: vec![-2.5],
            z_kpc: vec![0.5],
            vx_kms: vec![10.0],
            vy_kms: vec![-5.0],
            vz_kms: vec![2.0],
            mass_msun: vec![4.2e6],
            mdot_msun_yr: vec![0.02],
            cum_egy_therm: vec![1.0],
            cum_egy_kin: vec![0.5],
            eddington_ratio: vec![0.05],
        });
        snap.element_abundances = Some(crate::snapshot::ElementAbundances {
            c_frac: vec![2.1e-3; n],
            n_frac: vec![6.5e-4; n],
            o_frac: vec![5.4e-3; n],
            ne_frac: vec![1.2e-3; n],
            mg_frac: vec![6.8e-4; n],
            si_frac: vec![6.4e-4; n],
            fe_frac: vec![1.1e-3; n],
            h_frac: vec![0.74; n],
        });

        let dir = std::env::temp_dir().join(format!("cgs-r24-uimp-remap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let cgs_path = dir.join("remapped.cgs-snap");
        std::fs::write(&cgs_path, snap.to_cgs1_bytes().unwrap()).unwrap();

        let raw_cgs = parse_dataset_path(&cgs_path).unwrap();
        let mut mapping = inspect_parsed_dataset(&raw_cgs, None, None)
            .unwrap()
            .suggested_mapping;
        // Force non-default mapping: explicitly map ne_cm3 and remap vx -> vy_kms
        mapping.electron_abundance = Some("ne_cm3".into());
        mapping.vx = Some("vy_kms".into());
        assert!(!is_default_native_mapping(&mapping));

        let units = resolve_units_for_mapping(&raw_cgs, &mapping, None);
        let (out_cgs, _) =
            convert_to_gas_snapshot(&raw_cgs, &mapping, &units, Some("remapped-cgs")).unwrap();

        assert_eq!(out_cgs.meta.format, SimFormat::CgsBinary);
        assert_eq!(out_cgs.meta.cosmology, snap.meta.cosmology);
        assert_eq!(out_cgs.meta.xhat, snap.meta.xhat);
        assert_eq!(out_cgs.meta.yhat, snap.meta.yhat);
        assert_eq!(out_cgs.meta.lhat, snap.meta.lhat);
        assert_eq!(out_cgs.meta.vsys_kms, snap.meta.vsys_kms);
        assert_eq!(out_cgs.meta.file_to_local_basis, snap.meta.file_to_local_basis);
        assert_rel_close(out_cgs.ne_cm3[0] as f64, 0.0123, 1e-5, "ne_cm3 must not multiply by nh_cm3");
        assert_rel_close(out_cgs.dust_msun[0] as f64, 78.9, 1e-5, "dust_msun preserved");
        assert_eq!(out_cgs.black_holes.as_ref().map(|b| b.len()), Some(1));
        assert!(out_cgs.element_abundances.as_ref().is_some_and(|e| e.len() == n));
        assert_rel_close(
            out_cgs.element_abundances.as_ref().unwrap().o_frac[0] as f64,
            5.4e-3,
            1e-5,
            "element_abundances preserved",
        );

        // Also verify .npz remapping preserves SimFormat::NumpyNpz
        let npz_path = dir.join("remapped.npz");
        let make_npy_f32 = |vals: &[f32]| -> Vec<u8> {
            let mut hdr = format!(
                "{{'descr': '<f4', 'fortran_order': False, 'shape': ({},), }}",
                vals.len()
            );
            while !(10 + hdr.len() + 1).is_multiple_of(16) {
                hdr.push(' ');
            }
            hdr.push('\n');
            let mut out = Vec::with_capacity(10 + hdr.len() + vals.len() * 4);
            out.extend_from_slice(b"\x93NUMPY\x01\x00");
            out.extend_from_slice(&(hdr.len() as u16).to_le_bytes());
            out.extend_from_slice(hdr.as_bytes());
            for v in vals {
                out.extend_from_slice(&v.to_le_bytes());
            }
            out
        };
        {
            let f = std::fs::File::create(&npz_path).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            for (name, data) in [
                ("x_kpc.npy", make_npy_f32(&snap.x_kpc)),
                ("y_kpc.npy", make_npy_f32(&snap.y_kpc)),
                ("z_kpc.npy", make_npy_f32(&snap.z_kpc)),
                ("nh_cm3.npy", make_npy_f32(&snap.nh_cm3)),
                ("temp_k.npy", make_npy_f32(&snap.temp_k)),
                ("hsml_kpc.npy", make_npy_f32(&snap.hsml_kpc)),
                ("mass_msun.npy", make_npy_f32(&snap.mass_msun)),
            ] {
                zw.start_file(name, opts).unwrap();
                zw.write_all(&data).unwrap();
            }
            zw.finish().unwrap();
        }
        let raw_npz = parse_dataset_path(&npz_path).unwrap();
        let mut npz_map = inspect_parsed_dataset(&raw_npz, None, None)
            .unwrap()
            .suggested_mapping;
        npz_map.vx = Some("vy_kms".into());
        assert!(!is_default_native_mapping(&npz_map));
        let npz_units = resolve_units_for_mapping(&raw_npz, &npz_map, None);
        let (out_npz, _) = convert_to_gas_snapshot(&raw_npz, &npz_map, &npz_units, None).unwrap();
        assert_eq!(out_npz.meta.format, SimFormat::NumpyNpz);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn r23_ramses_and_enzo_header_cosmology_reaches_gas_snapshot() {
        // RAMSES with explicit H0 / omega_m / omega_l (non-Planck18, physical CGS units at aexp)
        let ramses_with_cosmo = "\
ncpu        =      1
ndim        =      3
levelmin    =      6
levelmax    =     12
boxlen      =  1.000000000000000E+00
time        =  0.000000000000000E+00
aexp        =  5.000000000000000E-01
H0          =  7.020000000000000E+01
omega_m     =  2.720000000000000E-01
omega_l     =  7.280000000000000E-01
unit_l      =  3.085677581491367E+23
unit_d      =  1.000000000000000E-24
unit_t      =  3.085677581491367E+16
# HYDRO_TABLE
x,y,z,density,temperature,dx
0.5,0.5,0.5,1.0,1.0e5,0.01
";
        let raw_r = parse_ramses_dataset(ramses_with_cosmo, "ramses_cosmo").unwrap();
        assert!(!raw_r.inferred_units.comoving_a_scaling);
        let c_r = raw_r
            .inferred_units
            .cosmology
            .expect("RAMSES header cosmology must be parsed");
        assert!((c_r.h0_kms_mpc - 70.2).abs() < 1e-12);
        assert!((c_r.omega_m - 0.272).abs() < 1e-12);
        assert!((c_r.omega_l - 0.728).abs() < 1e-12);
        let rep_r = inspect_parsed_dataset(&raw_r, None, None).unwrap();
        let (snap_r, _) =
            convert_to_gas_snapshot(&raw_r, &rep_r.suggested_mapping, &rep_r.suggested_units, None)
                .unwrap();
        assert_eq!(snap_r.meta.cosmology, Some(c_r));

        // RAMSES omitting H0/omega_m/omega_l must NOT fabricate default TNG cosmology
        let ramses_no_cosmo = "\
ncpu        =      1
ndim        =      3
boxlen      =  1.0
aexp        =  1.0
unit_l      =  3.085677581491367E+23
unit_d      =  1.000000000000000E-24
unit_t      =  3.085677581491367E+16
# HYDRO_TABLE
x,y,z,density,temperature,dx
0.5,0.5,0.5,1.0,1.0e5,0.01
";
        let raw_r_none = parse_ramses_dataset(ramses_no_cosmo, "ramses_no_cosmo").unwrap();
        assert_eq!(raw_r_none.inferred_units.cosmology, None);

        // Enzo cosmological run with explicit OmegaMatterNow / OmegaLambdaNow
        let enzo_cosmo = "\
ComovingCoordinates = 1
CosmologyCurrentRedshift = 0.5
CosmologyHubbleConstantNow = 0.695
CosmologyOmegaMatterNow = 0.285
CosmologyOmegaLambdaNow = 0.715
LengthUnits = 3.085677581491367e23
DensityUnits = 1.0e-27
TimeUnits = 1.0e15
DomainRightEdge = 1.0 1.0 1.0
# ENZO_GRIDS
x,y,z,Density,Temperature,dx
0.5,0.5,0.5,1.0,1.0e5,0.01
";
        let raw_e = parse_enzo_dataset(enzo_cosmo, "enzo_cosmo").unwrap();
        assert!(!raw_e.inferred_units.comoving_a_scaling);
        let c_e = raw_e
            .inferred_units
            .cosmology
            .expect("Enzo header cosmology must be parsed");
        assert!((c_e.h0_kms_mpc - 69.5).abs() < 1e-12);
        assert!((c_e.omega_m - 0.285).abs() < 1e-12);
        assert!((c_e.omega_l - 0.715).abs() < 1e-12);
        let rep_e = inspect_parsed_dataset(&raw_e, None, None).unwrap();
        let (snap_e, _) =
            convert_to_gas_snapshot(&raw_e, &rep_e.suggested_mapping, &rep_e.suggested_units, None)
                .unwrap();
        assert_eq!(snap_e.meta.cosmology, Some(c_e));

        // Enzo isolated run (ComovingCoordinates = 0) must leave cosmology = None
        let enzo_iso = enzo_cosmo.replace("ComovingCoordinates = 1", "ComovingCoordinates = 0");
        let raw_e_iso = parse_enzo_dataset(&enzo_iso, "enzo_iso").unwrap();
        assert_eq!(raw_e_iso.inferred_units.cosmology, None);
    }

    #[test]
    fn test_swift_json_boxsize_array_sfr_units_and_non_cosmological_detection() {
        let gyr_s = 1.0e9 * crate::reionization::YR_TO_S;
        // 1. 3-element BoxSize array, 1-element Cosmology arrays, U_t = 1 Gyr, StarFormationRates in U_M / U_t
        let payload = serde_json::json!({
            "code": "SWIFT",
            "Header": {
                "BoxSize": [25.0, 25.0, 25.0],
                "Redshift": [1.0],
                "Cosmological run": [1]
            },
            "Units": {
                "Unit length in cgs (U_L)": [MPC_CM],
                "Unit mass in cgs (U_M)": [1.0e10 * MSUN_G],
                "Unit time in cgs (U_t)": [gyr_s]
            },
            "Cosmology": {
                "h": [0.6777],
                "Omega_m": [0.307],
                "Omega_lambda": [0.693],
                "Scale-factor": [0.5]
            },
            "PartType0": {
                "Coordinates": [[0.1, 0.2, 0.3], [0.2, 0.2, 0.3]],
                "Velocities": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]],
                "Densities": [1.0e-5, 2.0e-5],
                "Temperatures": [1.0e4, 2.0e4],
                "Masses": [1.0e-4, 1.0e-4],
                "SmoothingLengths": [0.002, 0.002],
                "SmoothedMetalMassFractions": [0.0127, 0.0127],
                "StarFormationRates": [1.0, -0.5]
            }
        })
        .to_string();

        let det = detect_dataset_format(Some("snap.json"), payload.as_bytes());
        assert_eq!(det.format, DatasetFormat::SwiftHdf5);
        assert_eq!(DatasetFormat::SwiftHdf5.sim_format(), SimFormat::Swift);
        assert_eq!(dataset_format_for_sim(SimFormat::Swift), DatasetFormat::SwiftHdf5);

        let raw = parse_gadget_swift_json(&payload, "snap.json").unwrap();
        assert_eq!(raw.detection.format, DatasetFormat::SwiftHdf5);
        assert!(raw.periodic_hint, "3-element BoxSize must enable periodic_hint");
        assert_rel_close(
            raw.box_size_kpc_hint.unwrap(),
            25.0 * 1000.0 * 0.5,
            1e-9,
            "SWIFT 3-element BoxSize in kpc",
        );
        assert_eq!(raw.inferred_units.unit_time_s, Some(gyr_s));

        let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
        let (snap, diag) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None)
                .unwrap();
        assert_eq!(snap.meta.format, SimFormat::Swift);
        assert_eq!(diag.format_id, "swift_hdf5");
        // 2 particles spanning 0.1 Mpc in a 25 Mpc box are not a full periodic box (#1460).
        assert!(!snap.meta.periodic);
        assert!(snap.meta.periodic_origin_kpc.is_none());
        assert_rel_close(snap.meta.box_size_kpc, 12_500.0, 1e-6, "SWIFT periodic box_size_kpc");
        // U_M = 1e10 Msun, U_t = 1 Gyr => 1 code unit = 10 Msun/yr; negative -> 0.0
        assert_rel_close(snap.sfr_msun_yr[0] as f64, 10.0, 1e-5, "SWIFT SFR U_M/U_t");
        assert_eq!(snap.sfr_msun_yr[1], 0.0);

        // 2. Non-cosmological "code": "SWIFT" omitting Cosmology group
        let non_cosmo_payload = serde_json::json!({
            "code": "SWIFT",
            "Header": {
                "BoxSize": [10.0, 10.0, 10.0],
                "Redshift": 0.0,
                "Cosmological run": 0
            },
            "PartType0": {
                "Coordinates": [[0.01, 0.0, 0.0], [0.02, 0.0, 0.0]],
                "Densities": [1.0e-5, 2.0e-5],
                "InternalEnergies": [100.0, 200.0],
                "Masses": [1.0e-4, 1.0e-4],
                "SmoothingLengths": [0.002, 0.002],
                "SmoothedMetalMassFractions": [0.0127, 0.0127]
            }
        })
        .to_string();

        let det_nc = detect_dataset_format(Some("idealized.json"), non_cosmo_payload.as_bytes());
        assert_eq!(det_nc.format, DatasetFormat::SwiftHdf5);
        let raw_nc = parse_gadget_swift_json(&non_cosmo_payload, "idealized.json").unwrap();
        assert_eq!(raw_nc.detection.format, DatasetFormat::SwiftHdf5);
        assert!(!raw_nc.inferred_units.comoving_a_scaling);
        assert!(!raw_nc.inferred_units.little_h_scaling);
        assert_rel_close(
            raw_nc.inferred_units.hsml_kernel_gamma,
            SWIFT_DEFAULT_KERNEL_GAMMA,
            1e-9,
            "non-cosmological SWIFT kernel gamma",
        );
        let rep_nc = inspect_parsed_dataset(&raw_nc, None, None).unwrap();
        let (snap_nc, _) = convert_to_gas_snapshot(
            &raw_nc,
            &rep_nc.suggested_mapping,
            &rep_nc.suggested_units,
            None,
        )
        .unwrap();
        assert_eq!(snap_nc.meta.format, SimFormat::Swift);
        assert_rel_close(snap_nc.meta.box_size_kpc, 10_000.0, 1e-6, "non-cosmo SWIFT BoxSize");
    }

    #[test]
    fn test_is_native_snapshot_path_distinguishes_enzo_amr_from_inline_text_and_ramses() {
        let dir = unique_tmp_dir("native-enzo-path");

        // 1. Native Enzo directory: DD0046 + DD0046.hierarchy
        let dd_dir = dir.join("DD0046");
        fs::create_dir_all(&dd_dir).unwrap();
        let dd_param = dd_dir.join("DD0046");
        let dd_hier = dd_dir.join("DD0046.hierarchy");
        fs::write(&dd_param, "InitialTime = 1.0\n").unwrap();
        fs::write(&dd_hier, "Grid = 1\n").unwrap();

        assert!(is_native_snapshot_path(&dd_dir));
        assert!(is_native_snapshot_path(&dd_param));
        assert!(is_native_snapshot_path(&dd_hier));

        // 2. Standalone # ENZO_GRIDS file (with .enzo or extensionless DDxxxx without .hierarchy)
        let inline_enzo = dir.join("RD0036_filament.enzo");
        fs::write(
            &inline_enzo,
            build_enzo_filament_fixture_text(8, 1234),
        )
        .unwrap();
        assert!(!is_native_snapshot_path(&inline_enzo));

        let standalone_dd = dir.join("DD0099");
        fs::write(&standalone_dd, build_enzo_filament_fixture_text(8, 5678)).unwrap();
        assert!(!is_native_snapshot_path(&standalone_dd));

        // 3. RAMSES info_XXXXX.txt + sibling hydro_cells.csv must remain on text path
        let ram_dir = dir.join("ramses_text");
        fs::create_dir_all(&ram_dir).unwrap();
        let ramses_txt = build_ramses_disk_fixture_text(8, 42);
        let (info_txt, table_txt) = ramses_txt.split_once("# HYDRO_TABLE").unwrap();
        let info_path = ram_dir.join("info_00042.txt");
        fs::write(&info_path, info_txt).unwrap();
        fs::write(ram_dir.join("hydro_cells.csv"), table_txt.trim_start()).unwrap();
        assert!(!is_native_snapshot_path(&info_path));
        let parsed_ram = parse_dataset_path(&info_path).unwrap();
        assert_eq!(parsed_ram.detection.format, DatasetFormat::RamsesAmr);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_ramses_cosmology_hsml_validation_and_nan_pressure() {
        // 1. ramses_disk demo preserves header cosmology and converts dx -> volume-eq hsml_kpc
        let raw_demo = load_demo_raw_dataset("ramses_disk").unwrap();
        let rep_demo = inspect_parsed_dataset(&raw_demo, None, None).unwrap();
        let (snap_demo, _) = convert_to_gas_snapshot(
            &raw_demo,
            &rep_demo.suggested_mapping,
            &rep_demo.suggested_units,
            None,
        )
        .unwrap();
        let cosmo = snap_demo.meta.cosmology.expect("ramses_disk header cosmology must reach SnapshotMeta");
        assert!((cosmo.h0_kms_mpc - 67.74).abs() < 1e-6);
        assert!((cosmo.omega_m - 0.3089).abs() < 1e-6);
        let dx0_kpc = raw_demo.columns["dx"][0] * 32.0;
        assert_rel_close(
            snap_demo.hsml_kpc[0] as f64,
            dx0_kpc * RAMSES_VOLUME_EQ_DIAMETER_GAMMA,
            1e-5,
            "ramses_disk volume-equivalent hsml_kpc",
        );

        // 2. Non-cosmological RAMSES with Fortran D/d exponents keeps cosmology = None
        let non_cosmo = "\
ncpu = 1
ndim = 3
levelmin = 3
levelmax = 3
boxlen = 1.000000D+00
time = 2.500000d+00
aexp = 1.000000D+00
H0 = 1.000000D+00
omega_m = 0.000000D+00
omega_l = 0.000000D+00
unit_l = 3.085677581491367D+22
unit_d = 1.000000d-24
unit_t = 3.085677581491367D+15
# HYDRO_TABLE
x,y,z,rho,P,dx
0.25,0.25,0.25,1.0,1.0,0.5
";
        let raw_nc = parse_dataset_bytes(non_cosmo.as_bytes(), Some("info_00001.txt")).unwrap();
        let rep_nc = inspect_parsed_dataset(&raw_nc, None, None).unwrap();
        let (snap_nc, _) =
            convert_to_gas_snapshot(&raw_nc, &rep_nc.suggested_mapping, &rep_nc.suggested_units, None)
                .unwrap();
        assert_eq!(snap_nc.meta.cosmology, None);
        assert_rel_close(snap_nc.meta.box_size_kpc, 10.0, 1e-5, "Fortran D+22 unit_l");

        // 3. Reject non-positive / NaN unit_* / boxlen / aexp
        for bad_line in [
            "unit_l = 0.0",
            "unit_l = -1e21",
            "unit_d = nan",
            "unit_t = -5.0",
            "boxlen = 0.0",
            "aexp = -0.5",
        ] {
            let bad = format!(
                "unit_l = 1e21\nunit_d = 1e-24\nunit_t = 1e14\n{bad_line}\n# HYDRO_TABLE\nx,y,z,rho,P,dx\n0,0,0,1,1,0.1\n"
            );
            assert!(
                parse_ramses_dataset(&bad, "bad_units").is_err(),
                "expected error for '{bad_line}'"
            );
        }

        // 4. NaN or <= 0 P/rho produces NaN T_K and triggers t_invalid warning instead of fabricating 1e5-1e6 K
        let bad_thermo = "\
unit_l = 3.085677581491367e21
unit_d = 1.67262192369e-24
unit_t = 3.085677581491367e14
# HYDRO_TABLE
x,y,z,rho,P,dx
0.0,0.0,0.0,1.0,1.0,0.2
0.2,0.0,0.0,1.0,nan,0.2
0.4,0.0,0.0,1.0,0.0,0.2
0.6,0.0,0.0,-1.0,1.0,0.2
";
        let raw_bad = parse_ramses_dataset(bad_thermo, "bad_p_rho").unwrap();
        assert!(raw_bad.columns["T_K"][0].is_finite());
        assert!(raw_bad.columns["T_K"][1].is_nan());
        assert!(raw_bad.columns["T_K"][2].is_nan());
        assert!(raw_bad.columns["T_K"][3].is_nan());
        let rep_bad = inspect_parsed_dataset(&raw_bad, None, None).unwrap();
        let (snap_bad, diag_bad) = convert_to_gas_snapshot(
            &raw_bad,
            &rep_bad.suggested_mapping,
            &rep_bad.suggested_units,
            None,
        )
        .unwrap();
        assert!(
            diag_bad
                .warnings
                .iter()
                .any(|w| w.contains("3 of 4 non-positive or non-finite temperatures")),
            "expected 3 t_invalid cells, got {:?}",
            diag_bad.warnings
        );
        assert_eq!(snap_bad.temp_k[1], 1.0e4);
        assert_eq!(snap_bad.temp_k[2], 1.0e4);
    }

    #[test]
    fn test_enzo_volume_deposition_conserves_mass_without_pi_over_6_shrink() {
        // 4x4x4 uniform cells of dx = 4 kpc covering [-8, 8]^3 kpc
        let box_kpc = 16.0_f64;
        let dx_kpc = 4.0_f64;
        let length_units = box_kpc * KPC_CM;
        let density_units = 1.0e-26_f64;
        let velocity_units = 1.0e5_f64;
        let time_units = length_units / velocity_units;
        let target_nh = 1.0e-3_f64;
        let rho_code = (target_nh * M_PROTON_G / DEFAULT_XH) / density_units;

        let mut payload = format!(
            "ComovingCoordinates = 0\n\
             LengthUnits = {length_units:.12e}\n\
             DensityUnits = {density_units:.12e}\n\
             TimeUnits = {time_units:.12e}\n\
             VelocityUnits = {velocity_units:.12e}\n\
             DomainLeftEdge = -0.5 -0.5 -0.5\n\
             DomainRightEdge = 0.5 0.5 0.5\n\
             # ENZO_GRIDS\n\
             level,x,y,z,dx,Density,Temperature\n"
        );
        let dx_code = dx_kpc / box_kpc; // 0.25
        for ix in 0..4 {
            for iy in 0..4 {
                for iz in 0..4 {
                    let cx = -0.375 + 0.25 * ix as f64;
                    let cy = -0.375 + 0.25 * iy as f64;
                    let cz = -0.375 + 0.25 * iz as f64;
                    payload.push_str(&format!(
                        "0,{cx:.6},{cy:.6},{cz:.6},{dx_code:.6},{rho_code:.12e},1.0e5\n"
                    ));
                }
            }
        }

        let raw = parse_enzo_dataset(&payload, "uniform_enzo.enzo").unwrap();
        let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
        let (snap, _) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None)
                .unwrap();

        let expected_hsml = (6.0 / std::f64::consts::PI).cbrt() * dx_kpc;
        assert_rel_close(snap.hsml_kpc[0] as f64, expected_hsml, 1e-5, "enzo volume-eq hsml");
        assert_eq!(snap.meta.format, SimFormat::Enzo);

        // Deposit inside [-6, 6]^3 with N = 20 (non-aligned 0.6 kpc voxels): must recover target_nh everywhere
        let idx = crate::raycast::SpatialIndex::build(&snap);
        let grid = crate::volume::voxelize_cube_raw(
            &snap,
            &idx,
            &crate::volume::VolumeRequest {
                center_kpc: [0.0; 3],
                half_width_kpc: 6.0,
                resolution: 20,
                field: crate::volume::VolumeField::NH,
                redshift: Some(0.0),
                model: Default::default(),
            },
        );
        let target_log = target_nh.log10() as f32;
        let max_err = grid
            .data
            .iter()
            .map(|&v| (v - target_log).abs())
            .fold(0.0_f32, f32::max);
        assert!(
            max_err < 1.0e-4,
            "Enzo volume deposition must not shrink cell volumes by pi/6: max_err={max_err} dex"
        );
    }

    #[test]
    fn test_enzo_non_cosmological_domains_cosmology_fields_and_invalid_headers() {
        // 1. Non-cosmological run with symmetric [-0.5, 0.5] domain, inline comments,
        //    Metal_Density (no Metallicity column), and InternalEnergy (no Temperature column).
        let length_units = 100.0 * KPC_CM;
        let density_units = 2.0e-26;
        let velocity_units = 1.0e7; // 100 km/s
        let time_units = length_units / velocity_units;
        let target_nh = 0.02_f64;
        let rho_code = (target_nh * M_PROTON_G / DEFAULT_XH) / density_units;
        let target_zsun = 0.45_f64;
        let metal_dens_code = rho_code * (target_zsun * DEFAULT_SOLAR_Z);
        let target_t = 8.5e4_f64;
        let u_cgs = target_t * K_BOLTZMANN_CGS
            / ((DEFAULT_GAMMA - 1.0) * DEFAULT_MU_IONIZED * M_PROTON_G);
        let u_code = u_cgs / (velocity_units * velocity_units);

        let non_cosmo = format!(
            "// Enzo parameter header\n\
             ComovingCoordinates = 0 # isolated run\n\
             LengthUnits = {length_units:.12e} # 100 kpc\n\
             DensityUnits = {density_units:.12e} // cgs\n\
             TimeUnits = {time_units:.12e}\n\
             VelocityUnits = {velocity_units:.12e}\n\
             DomainLeftEdge = -0.5 -0.5 -0.5 # centered\n\
             DomainRightEdge = 0.5 0.5 0.5\n\
             # ENZO_GRIDS\n\
             level,x,y,z,dx,Density,InternalEnergy,Metal_Density\n\
             0,-0.25,0.1,0.05,0.1,{rho_code:.12e},{u_code:.12e},{metal_dens_code:.12e}\n"
        );
        let det = detect_dataset_format(Some("DD0005"), non_cosmo.as_bytes());
        assert_eq!(det.format, DatasetFormat::EnzoAmr);

        let raw = parse_dataset_bytes(non_cosmo.as_bytes(), Some("DD0005")).unwrap();
        assert_rel_close(raw.box_size_kpc_hint.unwrap(), 100.0, 1e-6, "centered domain box");
        assert_eq!(raw.inferred_units.cosmology, None);
        assert_eq!(raw.inferred_units.thermal_unit, ThermalUnit::CodeUnit);

        let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
        let (snap, _) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None)
                .unwrap();
        assert_rel_close(snap.x_kpc[0] as f64, -25.0, 1e-5, "x_kpc");
        assert_rel_close(snap.nh_cm3[0] as f64, target_nh, 1e-5, "nh_cm3");
        assert_rel_close(snap.temp_k[0] as f64, target_t, 1e-5, "temp_k from InternalEnergy");
        assert_rel_close(
            snap.metallicity_zsun[0] as f64,
            target_zsun,
            1e-5,
            "Z_sun from Metal_Density/Density",
        );
        assert_eq!(snap.meta.redshift, 0.0);
        assert_eq!(snap.meta.cosmology, None);
        assert_rel_close(snap.meta.box_size_kpc, 100.0, 1e-5, "meta box_size_kpc");

        // 2. Cosmological run preserves OmegaMatterNow / OmegaLambdaNow / HubbleConstantNow
        //    on snap.meta.cosmology despite comoving_a_scaling == false.
        let cosmo_payload = format!(
            "ComovingCoordinates = 1\n\
             CosmologyCurrentRedshift = 1.5\n\
             CosmologyHubbleConstantNow = 0.6774\n\
             CosmologyOmegaMatterNow = 0.3089\n\
             CosmologyOmegaLambdaNow = 0.6911\n\
             LengthUnits = {length_units:.12e}\n\
             DensityUnits = {density_units:.12e}\n\
             TimeUnits = {time_units:.12e}\n\
             DomainLeftEdge = 0.0 0.0 0.0\n\
             DomainRightEdge = 1.0 1.0 1.0\n\
             # ENZO_GRIDS\n\
             level,x,y,z,dx,Density,Temperature,InternalEnergy\n\
             0,0.5,0.5,0.5,0.1,{rho_code:.12e},50000.0,{u_code:.12e}\n"
        );
        let raw_c = parse_enzo_dataset(&cosmo_payload, "RD0010.enzo").unwrap();
        let rep_c = inspect_parsed_dataset(&raw_c, None, None).unwrap();
        let (snap_c, _) =
            convert_to_gas_snapshot(&raw_c, &rep_c.suggested_mapping, &rep_c.suggested_units, None)
                .unwrap();
        let cosmo = snap_c
            .meta
            .cosmology
            .expect("cosmological Enzo snapshot must retain cosmology");
        assert_rel_close(cosmo.h0_kms_mpc, 67.74, 1e-6, "enzo h0");
        assert_rel_close(cosmo.omega_m, 0.3089, 1e-6, "enzo omega_m");
        assert_rel_close(cosmo.omega_l, 0.6911, 1e-6, "enzo omega_l");

        // Remapping temperature from Temperature -> InternalEnergy must align thermal_unit to CodeUnit
        let mut remap = rep_c.suggested_mapping.clone();
        remap.temperature = Some("InternalEnergy".into());
        let aligned_u = resolve_units_for_mapping(&raw_c, &remap, None);
        assert_eq!(aligned_u.thermal_unit, ThermalUnit::CodeUnit);
        let (snap_remap, _) = convert_to_gas_snapshot(&raw_c, &remap, &aligned_u, None).unwrap();
        assert_rel_close(snap_remap.temp_k[0] as f64, target_t, 1e-5, "remapped InternalEnergy");

        // 3. Reject non-positive / non-finite unit headers
        for bad_line in [
            "LengthUnits = 0.0",
            "LengthUnits = -1.0e21",
            "DensityUnits = 0.0",
            "TimeUnits = -5.0",
            "VelocityUnits = NaN",
            "CosmologyHubbleConstantNow = 0.0",
        ] {
            let bad = format!(
                "{bad_line}\n# ENZO_GRIDS\nlevel,x,y,z,dx,Density,Temperature\n0,0.1,0.2,0.3,0.1,1.0,1e4\n"
            );
            assert!(
                parse_enzo_dataset(&bad, "bad.enzo").is_err(),
                "expected error for `{bad_line}`"
            );
        }

        // 4. HoistedUnitFactors guards unit_length_cm <= 0 and unit_mass_g <= 0
        let mut guard_units = UnitConversionSpec::from_preset(UnitPreset::Enzo);
        guard_units.unit_length_cm = -10.0;
        guard_units.unit_mass_g = 0.0;
        guard_units.length_unit = LengthUnit::CodeUnit;
        guard_units.mass_unit = MassUnit::CodeUnit;
        let hoisted = HoistedUnitFactors::from_spec(&guard_units);
        assert!(hoisted.length_scale > 0.0 && hoisted.length_scale.is_finite());
        assert!(hoisted.mass_scale > 0.0 && hoisted.mass_scale.is_finite());
    }

    #[test]
    fn test_hdf5_payload_with_enzo_filename_or_grid_token_not_routed_to_utf8_text() {
        // 1. HDF5 bytes carrying Grid00000001 token -> detected as EnzoAmr, but parse_dataset_bytes
        //    must return the binary-HDF5 local-path diagnostic instead of UTF-8 error.
        let mut enzo_h5_bytes = HDF5_MAGIC.to_vec();
        enzo_h5_bytes.extend_from_slice(b"\x00\x00Grid00000001\x00\xff\xfe");
        let det = detect_dataset_format(Some("dump.h5"), &enzo_h5_bytes);
        assert_eq!(det.format, DatasetFormat::EnzoAmr);
        let err = parse_dataset_bytes(&enzo_h5_bytes, Some("dump.h5")).unwrap_err();
        let msg = err.to_string();
        assert!(
            msg.contains("Binary HDF5 files must be inspected via local file path"),
            "unexpected error for Enzo HDF5 bytes: {msg}"
        );
        assert!(!msg.contains("not valid UTF-8"), "{msg}");

        // 2. Unrelated HDF5 bytes whose filename contains "enzo" (e.g. lorenzo_snap.hdf5) must not
        //    misclassify as EnzoAmr or fail with UTF-8 Enzo error.
        let mut gadget_h5_bytes = HDF5_MAGIC.to_vec();
        gadget_h5_bytes.extend_from_slice(b"\x00\x00PartType0\x00\xff\xfe");
        let det_lorenzo = detect_dataset_format(Some("lorenzo_snap.hdf5"), &gadget_h5_bytes);
        assert_eq!(det_lorenzo.format, DatasetFormat::Gadget4Arepo);
        let err_lorenzo =
            parse_dataset_bytes(&gadget_h5_bytes, Some("lorenzo_snap.hdf5")).unwrap_err();
        assert!(err_lorenzo
            .to_string()
            .contains("Binary HDF5 files must be inspected via local file path"));
    }

    #[test]
    fn test_universal_import_full_periodic_box_oblique_multi_wrap_nh_conservation() {
        // Uniform 4^3 periodic box in comoving Gadget/Arepo ckpc/h at z = 1.0 (a = 0.5, h = 0.7):
        // BoxSize = 280 ckpc/h => proper L = 280 * 0.5 / 0.7 = 200.0 kpc.
        let n_side = 4usize;
        let box_ckpc_h = 280.0_f64;
        let a = 0.5_f64;
        let h = 0.7_f64;
        let expected_box_kpc = box_ckpc_h * a / h; // 200.0 proper kpc
        let step = box_ckpc_h / n_side as f64;
        let n_cells = n_side * n_side * n_side;

        let mut coords = Vec::with_capacity(n_cells);
        for ix in 0..n_side {
            for iy in 0..n_side {
                for iz in 0..n_side {
                    // Add a slight non-uniform offset inside the cell while still filling [0, L)^3
                    // so the unweighted centroid differs from L/2 if someone shifted by centroid.
                    let jitter = if ix == 0 && iy == 0 && iz == 0 { 0.15 * step } else { 0.0 };
                    coords.push(vec![
                        (ix as f64 + 0.5) * step + jitter,
                        (iy as f64 + 0.5) * step,
                        (iz as f64 + 0.5) * step,
                    ]);
                }
            }
        }
        // Choose code density so physical n_H is uniform ~ 1e-3 cm^-3 across every cell.
        let target_nh = 1.0e-3_f64;
        let units_ref = UnitConversionSpec {
            comoving_a_scaling: true,
            scale_factor_a: a,
            hubble_h: h,
            ..UnitConversionSpec::from_preset(UnitPreset::Gadget4)
        };
        let rho_code = target_nh / units_ref.density_to_nh_cm3(1.0);

        let payload = serde_json::json!({
            "name": "uniform_periodic_gadget",
            "Header": {
                "BoxSize": box_ckpc_h,
                "Redshift": 1.0,
                "Time": a,
                "HubbleParam": h,
                "Omega0": 0.3089,
                "OmegaLambda": 0.6911,
                "ComovingIntegrationOn": 1
            },
            "PartType0": {
                "Coordinates": coords,
                "Velocities": vec![vec![0.0, 0.0, 0.0]; n_cells],
                "Density": vec![rho_code; n_cells],
                "Temperature": vec![1.0e5; n_cells],
                "SmoothingLength": vec![step * 0.75; n_cells]
            }
        })
        .to_string();

        let raw = parse_gadget_swift_json(&payload, "uniform_periodic.json").unwrap();
        assert!(raw.periodic_hint);
        assert_rel_close(raw.box_size_kpc_hint.unwrap(), expected_box_kpc, 1e-9, "proper box hint");

        let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
        let (snap, _) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None)
                .unwrap();

        assert!(snap.meta.periodic, "full periodic box must set meta.periodic = true");
        assert_rel_close(snap.meta.box_size_kpc, expected_box_kpc, 1e-6, "proper box_size_kpc");
        let origin = snap
            .meta
            .periodic_origin_kpc
            .expect("centered full periodic box must record exact periodic_origin_kpc");
        for &o in &origin {
            assert_rel_close(o, -0.5 * expected_box_kpc, 1e-6, "periodic origin");
        }

        let index = crate::raycast::SpatialIndex::build(&snap);
        let verified = crate::raycast::verified_periodic_box(&snap, &index);
        assert!(verified.is_some(), "full periodic box must pass verified_periodic_box");

        // Oblique multi-wrap compound ray: 750 kpc across a 200 kpc proper box (> 3 wraps).
        let dir = {
            let d = [0.61_f64, -0.47, 0.64];
            let norm = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
            [d[0] / norm, d[1] / norm, d[2] / norm]
        };
        let total_len_kpc = 750.0_f64;
        let res = crate::raycast::cast_compound_periodic_ray(
            &snap,
            &index,
            [-95.0, 80.0, 10.0],
            dir,
            total_len_kpc,
            1.0,
            false,
        );
        assert!(res.periodic, "compound ray must wrap across verified periodic box");
        assert!(res.n_wraps >= 4, "expected >= 4 wrap segments, got {}", res.n_wraps);
        assert_rel_close(res.covered_length_kpc, total_len_kpc, 1e-6, "covered length");

        let expected_nh_col = (snap.nh_cm3[0] as f64) * total_len_kpc * KPC_CM;
        assert_rel_close(
            res.ray.total_nh_cm2,
            expected_nh_col,
            1e-5,
            "oblique multi-wrap N_H = n_H * L_total",
        );

        // Negative test 1: a cutout occupying only [0, 0.15*BoxSize]^3 must NOT set periodic = true.
        let cutout_coords: Vec<Vec<f64>> = coords
            .iter()
            .map(|c| c.iter().map(|v| v * 0.15).collect())
            .collect();
        let cutout_payload = serde_json::json!({
            "name": "cutout_gadget",
            "Header": {
                "BoxSize": box_ckpc_h,
                "Redshift": 1.0,
                "Time": a,
                "HubbleParam": h,
                "Omega0": 0.3089,
                "OmegaLambda": 0.6911,
                "ComovingIntegrationOn": 1
            },
            "PartType0": {
                "Coordinates": cutout_coords,
                "Velocities": vec![vec![0.0, 0.0, 0.0]; n_cells],
                "Density": vec![rho_code; n_cells],
                "Temperature": vec![1.0e5; n_cells],
                "SmoothingLength": vec![step * 0.1; n_cells]
            }
        })
        .to_string();
        let raw_cut = parse_gadget_swift_json(&cutout_payload, "cutout.json").unwrap();
        let rep_cut = inspect_parsed_dataset(&raw_cut, None, None).unwrap();
        let (snap_cut, _) = convert_to_gas_snapshot(
            &raw_cut,
            &rep_cut.suggested_mapping,
            &rep_cut.suggested_units,
            None,
        )
        .unwrap();
        assert!(!snap_cut.meta.periodic, "cutout must not set meta.periodic");
        assert!(snap_cut.meta.periodic_origin_kpc.is_none());
        let idx_cut = crate::raycast::SpatialIndex::build(&snap_cut);
        assert!(crate::raycast::verified_periodic_box(&snap_cut, &idx_cut).is_none());

        // Negative test 2: overriding hubble_h rescales box_size_kpc consistently with positions.
        let mut custom_units = rep.suggested_units.clone();
        custom_units.hubble_h = 1.0; // scale by 0.7x -> L = 140 kpc
        let (snap_h1, _) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &custom_units, None).unwrap();
        assert!(snap_h1.meta.periodic);
        assert_rel_close(snap_h1.meta.box_size_kpc, 140.0, 1e-6, "rescaled box_size_kpc");
        let idx_h1 = crate::raycast::SpatialIndex::build(&snap_h1);
        assert_eq!(
            crate::raycast::verified_periodic_box(&snap_h1, &idx_h1),
            Some(([-70.0, -70.0, -70.0], 140.0))
        );
    }

    #[test]
    fn r8_t10_empty_unknown_and_malformed_format_inputs() {
        // Empty, whitespace-only, and unknown binary payloads must return clean errors.
        assert!(matches!(
            parse_dataset_bytes(&[], None),
            Err(UniversalImportError::InvalidFormat(_))
        ));
        assert!(matches!(
            parse_dataset_bytes(b"   \n\t\r\n  ", None),
            Err(UniversalImportError::InvalidFormat(_))
        ));
        assert!(matches!(
            parse_dataset_bytes(b"\x01\x02\x03\x04\xff\xfe\x00\x00", Some("mystery.dat")),
            Err(UniversalImportError::InvalidFormat(_))
        ));
        assert!(matches!(
            parse_dataset_bytes(&[], Some("empty.csv")),
            Err(UniversalImportError::EmptyDataset)
        ));
        assert!(matches!(
            parse_dataset_bytes(&[], Some("empty.ecsv")),
            Err(UniversalImportError::EmptyDataset)
        ));
        assert!(matches!(
            parse_dataset_bytes(&[], Some("empty.tipsy")),
            Err(UniversalImportError::InvalidFormat(_))
        ));
        assert!(matches!(
            parse_dataset_bytes(&[], Some("empty.ramses")),
            Err(UniversalImportError::InvalidFormat(_))
        ));
        assert!(matches!(
            parse_dataset_bytes(&[], Some("empty.enzo")),
            Err(UniversalImportError::InvalidFormat(_))
        ));
        assert!(matches!(
            parse_dataset_bytes(b"\xff\xfe\xfd", Some("bad.csv")),
            Err(UniversalImportError::InvalidFormat(_))
        ));
        assert!(matches!(
            generate_demo_fixture_bytes("does_not_exist"),
            Err(UniversalImportError::UnknownDemo(_))
        ));
        assert!(DatasetFormat::from_id("").is_none());
        assert!(DatasetFormat::from_id("bogus_format").is_none());
        assert_eq!(DatasetFormat::from_id("unknown"), None);
    }

    #[test]
    fn r8_t10_gadget2_negative_or_nan_mass_table_and_entropy_nan_guarded() {
        let build_gadget2 = |is_type2: bool, mass0: f64, flag_metals: i32, flag_entropy: i32, rho: f32| -> Vec<u8> {
            let mut hdr = [0u8; 256];
            // npart = [1, 1, 0, 0, 0, 0]
            hdr[0..4].copy_from_slice(&1u32.to_le_bytes());
            hdr[4..8].copy_from_slice(&1u32.to_le_bytes());
            // mass_table[0] = mass0, mass_table[1] = 0.0
            hdr[24..32].copy_from_slice(&mass0.to_le_bytes());
            // time = 1.0, redshift = 0.0, omega0 = 0.3, omega_lambda = 0.7, h = 0.7
            hdr[72..80].copy_from_slice(&1.0f64.to_le_bytes());
            hdr[136..144].copy_from_slice(&0.3f64.to_le_bytes());
            hdr[144..152].copy_from_slice(&0.7f64.to_le_bytes());
            hdr[152..160].copy_from_slice(&0.7f64.to_le_bytes());
            hdr[164..168].copy_from_slice(&flag_metals.to_le_bytes());
            hdr[192..196].copy_from_slice(&flag_entropy.to_le_bytes());

            let push_rec = |out: &mut Vec<u8>, payload: &[u8]| {
                let len = payload.len() as u32;
                out.extend_from_slice(&len.to_le_bytes());
                out.extend_from_slice(payload);
                out.extend_from_slice(&len.to_le_bytes());
            };
            let push_tag = |out: &mut Vec<u8>, tag: &[u8; 4], next: u32| {
                let mut rec = [0u8; 8];
                rec[0..4].copy_from_slice(tag);
                rec[4..8].copy_from_slice(&next.to_le_bytes());
                push_rec(out, &rec);
            };
            let mut buf = Vec::new();
            if is_type2 {
                push_tag(&mut buf, b"HEAD", 264);
            }
            push_rec(&mut buf, &hdr);
            let pos = vec![0u8; 2 * 3 * 4];
            let vel = vec![0u8; 2 * 3 * 4];
            let ids = vec![0u8; 2 * 4];
            let mass = [1.0f32, 1.0f32]
                .into_iter()
                .flat_map(f32::to_le_bytes)
                .collect::<Vec<u8>>();
            let u = 100.0f32.to_le_bytes().to_vec();
            let rho_bytes = rho.to_le_bytes().to_vec();
            if is_type2 {
                push_tag(&mut buf, b"POS ", 32);
                push_rec(&mut buf, &pos);
                push_tag(&mut buf, b"VEL ", 32);
                push_rec(&mut buf, &vel);
                push_tag(&mut buf, b"ID  ", 16);
                push_rec(&mut buf, &ids);
                push_tag(&mut buf, b"MASS", 16);
                push_rec(&mut buf, &mass);
                push_tag(&mut buf, b"U   ", 12);
                push_rec(&mut buf, &u);
                push_tag(&mut buf, b"RHO ", 12);
                push_rec(&mut buf, &rho_bytes);
            } else {
                push_rec(&mut buf, &pos);
                push_rec(&mut buf, &vel);
                push_rec(&mut buf, &ids);
                push_rec(&mut buf, &mass);
                push_rec(&mut buf, &u);
                push_rec(&mut buf, &rho_bytes);
            }
            buf
        };

        // Regression: negative / NaN / Inf mass_table[0] with npart[0] > 0 used to panic on mass_vals[..n_gas].
        for is_type2 in [false, true] {
            for bad_mass in [-1.0, f64::NAN, f64::INFINITY] {
                let bytes = build_gadget2(is_type2, bad_mass, 0, 0, 1.0);
                let err = parse_gadget2_binary(&bytes, "bad_mass.snap").unwrap_err();
                assert!(
                    matches!(err, UniversalImportError::InvalidFormat(ref msg) if msg.contains("mass_table")),
                    "expected mass_table error for is_type2={is_type2}, bad_mass={bad_mass}, got {err:?}"
                );
            }
        }

        // flag_entropy_instead_u=1 with NaN density yields NaN internal energy (never fabricates 0.0).
        let ent_bytes = build_gadget2(false, 0.0, 0, 1, f32::NAN);
        let raw_ent = parse_gadget2_binary(&ent_bytes, "nan_rho.snap").unwrap();
        assert!(raw_ent.columns["PartType0/InternalEnergy"][0].is_nan());

        // Extreme flag_metals = i32::MAX with short Z block returns valid single-col Z without overflow panic.
        let mut z_bytes = build_gadget2(false, 0.0, i32::MAX, 0, 1.0);
        // Sequential Type-1 layout expects HSML before Z.
        z_bytes.extend_from_slice(&4u32.to_le_bytes());
        z_bytes.extend_from_slice(&1.5f32.to_le_bytes());
        z_bytes.extend_from_slice(&4u32.to_le_bytes());
        let z_payload = 0.01f32.to_le_bytes();
        z_bytes.extend_from_slice(&4u32.to_le_bytes());
        z_bytes.extend_from_slice(&z_payload);
        z_bytes.extend_from_slice(&4u32.to_le_bytes());
        let raw_z = parse_gadget2_binary(&z_bytes, "max_metals.snap").unwrap();
        assert!((raw_z.columns["PartType0/Metallicity"][0] - 0.01).abs() < 1e-6);
    }

    #[test]
    fn r8_t10_json_ecsv_ramses_enzo_and_diagnostics_degenerate_guards() {
        // 1. JSON: malformed 2D rows yield NaN (not origin 0.0), non-positive HubbleParam ignored,
        //    non-finite/overflowing columns guarded.
        let bad_json = serde_json::json!({
            "sim_code": "Gadget-4",
            "Header": {
                "HubbleParam": -0.5,
                "BoxSize": 0.0
            },
            "PartType0": {
                "Coordinates": [[1.0, 2.0, 3.0], ["bad", null], null],
                "Density": [1.0, 1.0, 1.0],
                "Temperature": [1e5, 1e5, 1e5]
            }
        })
        .to_string();
        let raw_json = parse_gadget_swift_json(&bad_json, "bad.gadget.json").unwrap();
        assert!(raw_json.inferred_units.hubble_h > 0.0);
        assert_eq!(raw_json.box_size_kpc_hint, None);
        assert!(raw_json.columns["PartType0/Coordinates[x]"][1].is_nan());
        assert!(raw_json.columns["PartType0/Coordinates[y]"][1].is_nan());
        assert!(raw_json.columns["PartType0/Coordinates[z]"][1].is_nan());
        assert!(raw_json.columns["PartType0/Coordinates[x]"][2].is_nan());

        // Oversized JSON PartType0 column count rejected cleanly.
        let mut wide_pt0 = serde_json::Map::new();
        for i in 0..=MAX_TEXT_TABLE_COLUMNS {
            wide_pt0.insert(format!("col_{i}"), serde_json::json!([1.0]));
        }
        let wide_json = serde_json::json!({
            "sim_code": "Gadget-4",
            "PartType0": wide_pt0
        })
        .to_string();
        assert!(matches!(
            parse_gadget_swift_json(&wide_json, "wide.gadget.json"),
            Err(UniversalImportError::InvalidFormat(_))
        ));

        // 2. ECSV: non-finite redshift/box_size_kpc ignored, empty header column name rejected.
        let ecsv_bad_meta = "\
# %ECSV 1.0
# redshift: NaN
# box_size_kpc: -25.0
x,y,z,n_H,T_K
1.0,2.0,3.0,0.01,1e4
";
        let raw_ecsv = parse_astropy_ecsv(ecsv_bad_meta, "meta.ecsv").unwrap();
        assert_eq!(raw_ecsv.redshift, 0.0);
        assert_eq!(raw_ecsv.box_size_kpc_hint, None);

        let ecsv_empty_col = "\
# %ECSV 1.0
x,,z
1.0,2.0,3.0
";
        assert!(matches!(
            parse_astropy_ecsv(ecsv_empty_col, "emptycol.ecsv"),
            Err(UniversalImportError::InvalidFormat(_))
        ));

        // 3. RAMSES & Enzo derived unit overflow (unit_l / unit_t -> Inf) rejected cleanly.
        let bad_ramses = "\
unit_l = 1.0e200
unit_d = 1.0e-24
unit_t = 1.0e-200
# HYDRO_TABLE
x,y,z,rho,P,dx
0.5,0.5,0.5,1.0,1.0,0.1
";
        assert!(matches!(
            parse_ramses_dataset(bad_ramses, "overflow.ramses"),
            Err(UniversalImportError::InvalidFormat(_))
        ));

        let bad_ramses_aexp = "\
aexp = 1.0e-320
unit_l = 3.085677581491367e23
unit_d = 1.0e-24
unit_t = 3.085677581491367e16
# HYDRO_TABLE
x,y,z,rho,P,dx
0.5,0.5,0.5,1.0,1.0,0.1
";
        let raw_aexp = parse_ramses_dataset(bad_ramses_aexp, "tiny_aexp.ramses").unwrap();
        assert!(raw_aexp.redshift.is_finite());

        let bad_enzo_overflow = "\
LengthUnits = 1.0e200
DensityUnits = 1.0e-27
TimeUnits = 1.0e-200
# ENZO_GRIDS
x,y,z,dx,Density,Temperature
0.5,0.5,0.5,0.1,1.0,1e4
";
        assert!(matches!(
            parse_enzo_dataset(bad_enzo_overflow, "overflow.enzo"),
            Err(UniversalImportError::InvalidFormat(_))
        ));

        // Enzo CellMass derivation emits NaN for non-positive/NaN Density or dx.
        let enzo_nan_cell = "\
LengthUnits = 3.085677581491367e23
DensityUnits = 1.0e-27
TimeUnits = 1.0e15
# ENZO_GRIDS
x,y,z,dx,Density,Temperature
0.5,0.5,0.5,0.1,NaN,1e4
0.5,0.5,0.5,-0.1,1.0,1e4
";
        let raw_enzo_nan = parse_enzo_dataset(enzo_nan_cell, "nan_cell.enzo").unwrap();
        assert!(raw_enzo_nan.columns["CellMass"][0].is_nan());
        assert!(raw_enzo_nan.columns["CellMass"][1].is_nan());

        // Enzo cosmological H0 > 1.0 (e.g. 70.0) normalized to little-h by removed duplicate block.
        let enzo_h70 = "\
ComovingCoordinates = 1
CosmologyCurrentRedshift = 0.5
CosmologyHubbleConstantNow = 70.0
CosmologyOmegaMatterNow = 0.3
CosmologyOmegaLambdaNow = 0.7
LengthUnits = 3.085677581491367e23
DensityUnits = 1.0e-27
TimeUnits = 1.0e15
# ENZO_GRIDS
x,y,z,dx,Density,Temperature
0.5,0.5,0.5,0.1,1.0,1e4
";
        let raw_enzo_h70 = parse_enzo_dataset(enzo_h70, "h70.enzo").unwrap();
        let cosmo_h70 = raw_enzo_h70
            .inferred_units
            .cosmology
            .expect("Enzo H0=70 should normalize to h=0.7");
        assert_rel_close(cosmo_h70.h0_kms_mpc, 70.0, 1e-12, "enzo H0=70");

        // 4. Tipsy star mass = f32::MAX must yield finite star luminosities.
        let hdr = TipsyHeader {
            time: 1.0,
            nbodies: 2,
            ndim: 3,
            nsph: 1,
            ndark: 0,
            nstar: 1,
            pad: 0,
        };
        let gas = [TipsyGasParticle {
            mass: 1e5,
            pos: [0.0; 3],
            vel: [0.0; 3],
            rho: 1e-26,
            temp: 1e4,
            hsmooth: 1.0,
            metals: 0.01,
            phi: 0.0,
        }];
        let star = [TipsyStarParticle {
            mass: f32::MAX,
            pos: [0.0; 3],
            vel: [0.0; 3],
            metals: 0.01,
            tform: 1.0,
            eps: 0.1,
            phi: 0.0,
        }];
        let tipsy_bytes = write_tipsy_binary(&hdr, &gas, &[], &star, true).unwrap();
        let raw_tipsy = parse_tipsy_binary(&tipsy_bytes, "max_star.tipsy").unwrap();
        let sp = raw_tipsy.stars.unwrap();
        assert!(sp.lum_g[0].is_finite() && sp.lum_r[0].is_finite() && sp.lum_i[0].is_finite());

        // 5. build_histogram_1d_owned & diagnostics_from_gas_snapshot tolerate NaN/Inf/extremes.
        let extreme_hist =
            build_histogram_1d_owned("ext", "u", vec![f64::MIN, f64::NAN, f64::INFINITY, f64::MAX], 8);
        assert!(extreme_hist.edges.iter().all(|v| v.is_finite()));

        let raw_csv = parse_delimited_table("x,y,z,n_H,T_K\n1,2,3,0.01,1e4\n", "t.csv").unwrap();
        let mapping = suggest_schema_mapping(&raw_csv.columns.keys().cloned().collect::<Vec<_>>());
        let (mut snap, _) =
            convert_to_gas_snapshot(&raw_csv, &mapping, &UnitConversionSpec::default(), None)
                .unwrap();
        snap.x_kpc = vec![f32::NAN];
        snap.y_kpc = vec![f32::INFINITY];
        snap.z_kpc = vec![0.0];
        snap.nh_cm3 = vec![f32::INFINITY];
        snap.temp_k = vec![f32::NAN];
        snap.mass_msun = vec![f32::INFINITY];
        let diag = diagnostics_from_gas_snapshot(&snap, DatasetFormat::TabularCsvTsv, vec![], 0.0)
            .unwrap();
        assert!(diag.log_nh_hist.edges.iter().all(|v| v.is_finite()));
        assert!(diag.log_temp_hist.edges.iter().all(|v| v.is_finite()));
        assert!(diag.log_mass_hist.edges.iter().all(|v| v.is_finite()));
        assert!(diag.total_gas_mass_msun.is_finite());

        // Mismatched shorter column vecs must not panic in diagnostics_from_gas_snapshot.
        snap.nh_cm3.clear();
        snap.temp_k.clear();
        snap.mass_msun.clear();
        let diag_short =
            diagnostics_from_gas_snapshot(&snap, DatasetFormat::TabularCsvTsv, vec![], 0.0)
                .unwrap();
        assert_eq!(diag_short.num_gas_cells, 1);

        // 6. convert_to_gas_snapshot handles NaN/Inf hydrogen_mass_fraction cleanly.
        let mut units_nan_xh = UnitConversionSpec::from_preset(UnitPreset::AstroKpcMsunKms);
        units_nan_xh.hydrogen_mass_fraction = f64::NAN;
        let (snap_xh, _) = convert_to_gas_snapshot(&raw_csv, &mapping, &units_nan_xh, None).unwrap();
        assert!(snap_xh.mass_msun[0].is_finite() && snap_xh.mass_msun[0] > 0.0);
        units_nan_xh.hydrogen_mass_fraction = f64::INFINITY;
        let (snap_inf_xh, _) =
            convert_to_gas_snapshot(&raw_csv, &mapping, &units_nan_xh, None).unwrap();
        assert!(snap_inf_xh.mass_msun[0].is_finite() && snap_inf_xh.mass_msun[0] > 0.0);

        // 7. HoistedUnitFactors::thermal_to_temp_k handles huge finite x_e without returning 0.0.
        let mut u_spec = UnitConversionSpec::from_preset(UnitPreset::Gadget4);
        u_spec.thermal_unit = ThermalUnit::SpecificInternalEnergyCgs;
        let hoisted = HoistedUnitFactors::from_spec(&u_spec);
        let t_huge_xe = hoisted.thermal_to_temp_k(1.0e12, Some(1.0e308));
        assert!(t_huge_xe.is_finite() && t_huge_xe > 0.0);
    }
}
