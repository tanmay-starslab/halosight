//! Native Simulation Snapshot Loader & Springel & Hernquist (2003) eEOS Cold-Phase Reconstruction.
//!
//! Supported formats:
//! - `.cgs-snap` / `.bin`: Zero-dependency pure-Rust `CGS1` binary format (SoA `f32`).
//! - `.npz`: Zero-dependency pure-Rust NumPy archive reader (Gadget/AREPO/GIZMO/custom exports).
//! - `.hdf5` / `.h5`: Automatic zero-copy `scripts/hdf5_mmap_bridge.py` streaming bridge
//!   (supporting Gadget-4, AREPO, IllustrisTNG, TNG-Cluster, GIZMO-MFM, FIRE-2, SIMBA, EAGLE,
//!   Athena++, and RAMSES without requiring compile-time `libhdf5-dev`).
//! - Built-in high-resolution synthetic benchmark snapshots (`demo-cgm`, `demo-icm`, `demo-ism`, `demo-igm`).

use byteorder::{LittleEndian, ReadBytesExt, WriteBytesExt};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use thiserror::Error;

pub const CGS1_MAGIC: &[u8; 4] = b"CGS1";
pub const CGS1_VERSION_LATEST: u32 = 4;
/// Upper bounds on CGS1 particle/cell counts to prevent OOM from corrupt or hostile headers.
pub const MAX_CGS1_CELLS: usize = 200_000_000;
pub const MAX_CGS1_STARS: usize = 50_000_000;
pub const MAX_CGS1_BHS: usize = 1_000_000;
/// Upper bound on a single decompressed `.npy` entry inside an `.npz` archive (512 MiB)
/// to prevent ZIP-bomb OOM DoS.
pub const MAX_NPZ_ENTRY_BYTES: u64 = 512 * 1024 * 1024;
/// CGS1 v3 optional block bitmask: 3D gas magnetic field `(bx_ug, by_ug, bz_ug)` [uG].
pub const CGS1_FLAG_BFIELD: u32 = 1 << 0;
/// CGS1 v3 optional block bitmask: gas electron number density `ne_cm3` [cm^-3].
pub const CGS1_FLAG_NE: u32 = 1 << 1;
/// CGS1 v3 optional block bitmask: gas star formation rate `sfr_msun_yr` [Msun/yr].
pub const CGS1_FLAG_SFR: u32 = 1 << 2;
/// CGS1 v3 optional block bitmask: gas dust mass `dust_msun` [Msun].
pub const CGS1_FLAG_DUST: u32 = 1 << 3;
/// CGS1 v3 optional block bitmask: extended `PartType4` stellar kinematics/mass/age/metallicity.
pub const CGS1_FLAG_STAR_KINEMATICS: u32 = 1 << 4;
/// CGS1 v3 optional block bitmask: `PartType5` supermassive black hole particles.
pub const CGS1_FLAG_BLACK_HOLES: u32 = 1 << 5;
/// CGS1 v4 optional block bitmask: per-cell elemental mass fractions `[C, N, O, Ne, Mg, Si, Fe]`.
pub const CGS1_FLAG_ELEMENT_ABUNDANCES: u32 = 1 << 6;
/// CGS1 v4 optional block bitmask (only with [`CGS1_FLAG_ELEMENT_ABUNDANCES`], written right after
/// it): per-cell hydrogen mass fraction `X_H`, the one `nh_cm3` was built with.
pub const CGS1_FLAG_H_MASS_FRACTION: u32 = 1 << 7;
/// CGS1 v4 optional metadata bitmask: snapshot is a true periodic box (`meta.periodic == true`).
pub const CGS1_FLAG_PERIODIC: u32 = 1 << 8;
/// CGS1 v4 optional metadata trailer: flat LCDM cosmology `(h0_kms_mpc, omega_m, omega_l)` [3x f64].
pub const CGS1_FLAG_COSMOLOGY: u32 = 1 << 9;
/// CGS1 v4 optional metadata trailer: systemic velocity `vsys_kms` [3x f64].
pub const CGS1_FLAG_VSYS: u32 = 1 << 10;
/// CGS1 v4 optional metadata trailer: pre-rotation provenance basis `file_to_local_basis` [9x f64].
pub const CGS1_FLAG_FILE_BASIS: u32 = 1 << 11;
/// CGS1 v4 optional metadata trailer: explicit periodic box origin `periodic_origin_kpc` [3x f64].
pub const CGS1_FLAG_PERIODIC_ORIGIN: u32 = 1 << 12;
/// CGS1 v4 optional metadata trailer: explicit crop / cutout radius `crop_radius_kpc` [1x f64].
pub const CGS1_FLAG_CROP_RADIUS: u32 = 1 << 13;
/// CGS1 v4 optional metadata trailer: smoothing-kernel record of particle gas
/// ([`crate::kernel_ray::GasKernel`]) as UTF-8 JSON, preceded by its byte length [u32].
pub const CGS1_FLAG_GAS_KERNEL: u32 = 1 << 14;
/// CGS1 v4 bitmask without a block of its own: the file records no star ages, the age column holds one assumed value.
pub const CGS1_FLAG_STAR_AGES_ASSUMED: u32 = 1 << 15;
/// Words of every model that uses the age the reader fills in when a file records none.
pub const STAR_AGES_NOTE: &str = "Star ages not recorded, 5 billion years assumed";
/// Largest accepted kernel record [bytes].
const MAX_GAS_KERNEL_JSON: u32 = 16 * 1024;
pub const EEOS_NH_THRESHOLD_CM3: f32 = 0.10;
/// n_H floor for cells that carry SFR > 0. TNG applies its 0.1 cm^-3 threshold to total density
/// with X_H = 0.76, but `nh_cm3` uses each cell's own X_H (down to ~0.66 in metal-rich gas), so
/// genuinely star-forming cells can sit at n_H ~ 0.093.
pub const EEOS_SF_NH_FLOOR_CM3: f32 = 0.085;
pub const EEOS_TCOLD_K: f32 = 1.0e3;
/// Hottest gas [K] taken for gas on the effective equation of state when no SFR is recorded. The
/// hottest star-forming cell of four TNG cutouts that record SFR is at 10^5.34 K; dense gas above the
/// limit is cluster-core or black-hole-heated gas, and none of it forms stars there.
pub const EEOS_NOSFR_MAX_TEMP_K: f64 = 5.0e5;
/// SIMBA / MUFASA pressurized-ISM hydrogen number-density threshold [cm^-3]
/// (Davé et al. 2016, MNRAS 462, 3265; Davé et al. 2019, MNRAS 486, 2827, Sec. 2.4).
pub const SIMBA_ISM_NH_THRESHOLD_CM3: f32 = 0.13;
/// Warm-neutral ISM cold-phase temperature [K] for SIMBA's artificial Jeans-pressurized ISM
/// floor (`T_floor(n_H) ~ 10^4 (n_H / 0.13)^(1/3) K`; Rahmati et al. 2013, MNRAS 430, 2427;
/// Davé et al. 2019, MNRAS 486, 2827; Davé et al. 2020, MNRAS 497, 146).
pub const SIMBA_ISM_TCOLD_K: f32 = 1.0e4;
/// Upper margin above SIMBA's pressurized ISM temperature floor (`0.5 dex`, i.e. `10^0.5`)
/// used to identify pressurized ISM gas when per-cell SFR is absent (Davé et al. 2019, Sec. 2.4).
pub const SIMBA_ISM_FLOOR_MAX_DEX: f64 = 0.5;
/// Canonical solar metal mass fraction $Z_\odot$ used to normalize `GasSnapshot::metallicity_zsun`
/// (Wiersma et al. 2009 / IllustrisTNG / EAGLE standard: $Z_\odot = 0.0127$).
pub const Z_SOLAR_MASS_FRAC: f64 = crate::cosmology::Z_SOLAR_WIERSMA09;

#[derive(Debug, Error)]
pub enum SnapshotError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("ZIP/NPZ error: {0}")]
    Zip(#[from] zip::result::ZipError),
    #[error("Invalid binary format: {0}")]
    InvalidFormat(String),
    #[error("HDF5 bridge failed: {0}")]
    Hdf5Bridge(String),
    #[error("Unsupported snapshot extension: {0}")]
    UnsupportedExtension(String),
}

/// Sub-grid star-forming / pressurized ISM equation-of-state model for a simulation format.
///
/// Determines whether dense star-forming gas carries an artificial effective temperature
/// that must be reconstructed to a physical cold/warm ISM temperature before CLOUDY
/// ionization lookups, together with the format-specific density threshold and cold-phase
/// temperature.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SfGasModel {
    /// Explicit multi-phase cooling with no sub-grid effective EOS (grid/AMR codes,
    /// FIRE-2, yt-generic, FITS cubes). Cell temperatures are preserved untouched.
    None,
    /// Springel & Hernquist (2003, MNRAS 339, 289) two-phase effective EOS
    /// (IllustrisTNG/AREPO, Gadget-4, CGS1, NPZ, Synthetic):
    /// `n_H >= 0.085 cm^-3` with `SFR > 0` (`0.10 cm^-3` without `SFR`), `T_cold = 10^3 K`.
    SpringelHernquist03,
    /// EAGLE / SWIFT-EAGLE metallicity-dependent polytropic EOS
    /// (Schaye 2004; Schaye et al. 2015, MNRAS 446, 521):
    /// `n_H*(Z) = min(0.1 * (Z / 0.002)^-0.64, 10) cm^-3`, `T_cold = 10^3 K`.
    EaglePolytrope,
    /// SIMBA / MUFASA artificial Jeans-mass pressurized ISM floor
    /// (Davé et al. 2016, MNRAS 462, 3265; Davé et al. 2019, MNRAS 486, 2827, Sec. 2.2 & 2.4):
    /// `n_H >= 0.13 cm^-3` (`SFR > 0`, or within `0.5 dex` of the `gamma_eos = 4/3`
    /// pressurized ISM floor `T_floor(n_H) = 10^4 * (n_H / 0.13)^(1/3) K` when `SFR` is
    /// absent), reconstructed to the warm-neutral ISM baseline `T_cold = 10^4 K`
    /// (Rahmati et al. 2013, MNRAS 430, 2427; Davé et al. 2020, MNRAS 497, 146).
    SimbaPressurizedIsm,
}

impl SfGasModel {
    /// Stable machine-readable provenance identifier for this SF-gas model.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::SpringelHernquist03 => "sh03_eeos",
            Self::EaglePolytrope => "eagle_polytrope",
            Self::SimbaPressurizedIsm => "simba_pressurized_ism",
        }
    }

    /// True if this model applies sub-grid cold/warm-ISM temperature reconstruction.
    pub const fn applies_cold_phase(self) -> bool {
        !matches!(self, Self::None)
    }

    /// Cold/warm ISM reconstruction temperature [K] for this model, or `None` when no clamp applies.
    pub const fn cold_phase_temp_k(self) -> Option<f32> {
        match self {
            Self::None => None,
            Self::SpringelHernquist03 | Self::EaglePolytrope => Some(EEOS_TCOLD_K),
            Self::SimbaPressurizedIsm => Some(SIMBA_ISM_TCOLD_K),
        }
    }

    /// Hydrogen number-density floor `n_H` [cm^-3] for cells with `SFR > 0` under this model.
    pub fn sf_nh_floor_cm3(self, metallicity_zsun: f64) -> f64 {
        match self {
            Self::None => f64::INFINITY,
            Self::SpringelHernquist03 => EEOS_SF_NH_FLOOR_CM3 as f64,
            Self::EaglePolytrope => {
                let base = EEOS_SF_NH_FLOOR_CM3 as f64;
                if metallicity_zsun.is_finite() && metallicity_zsun > 0.0 {
                    let z_mass_frac = (metallicity_zsun * Z_SOLAR_MASS_FRAC).max(1.0e-6);
                    let eagle_thresh = (0.1 * (z_mass_frac / 0.002).powf(-0.64)).min(10.0);
                    (0.85 * eagle_thresh).clamp(1.0e-3, base)
                } else {
                    base
                }
            }
            Self::SimbaPressurizedIsm => SIMBA_ISM_NH_THRESHOLD_CM3 as f64,
        }
    }

    /// SIMBA Jeans-pressurized ISM temperature floor `T_floor(n_H)` [K] for `gamma_eos = 4/3`
    /// normalized at `n_H = 0.13 cm^-3`, `T_0 = 10^4 K` (Davé et al. 2016, 2019).
    #[inline]
    pub fn simba_pressurized_floor_temp_k(nh_cm3: f64) -> f64 {
        let ratio = (nh_cm3 / SIMBA_ISM_NH_THRESHOLD_CM3 as f64).max(1.0);
        (SIMBA_ISM_TCOLD_K as f64) * ratio.powf(1.0 / 3.0)
    }

    /// Whether a cell without per-cell SFR belongs to this model's pressurized / eEOS ISM regime.
    #[inline]
    pub fn is_nosfr_cold_phase(self, nh_cm3: f64, temp_k: f64, eeos_applied: bool) -> bool {
        if !nh_cm3.is_finite() || nh_cm3 <= 0.0 {
            return false;
        }
        match self {
            Self::None => false,
            Self::SpringelHernquist03 | Self::EaglePolytrope => {
                (nh_cm3 >= (EEOS_NH_THRESHOLD_CM3 as f64) && temp_k <= EEOS_NOSFR_MAX_TEMP_K)
                    || (eeos_applied
                        && temp_k.is_finite()
                        && temp_k <= (EEOS_TCOLD_K as f64) + 5.0
                        && nh_cm3 >= 0.05)
            }
            Self::SimbaPressurizedIsm => {
                if nh_cm3 < SIMBA_ISM_NH_THRESHOLD_CM3 as f64 || !temp_k.is_finite() || temp_k <= 0.0
                {
                    return false;
                }
                let t_max = Self::simba_pressurized_floor_temp_k(nh_cm3)
                    * 10.0_f64.powf(SIMBA_ISM_FLOOR_MAX_DEX);
                temp_k <= t_max
            }
        }
    }
}

/// What a dataset states about its star-forming gas. It takes precedence over the file's format id,
/// which names the file layout: every hosted AREPO-layout bundle says `ArepoTng`, whatever ran it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SfGasRecord {
    /// `None` when the suite has an effective equation of state but neither the bundle nor the
    /// suite records which cells are on it: the rule is then not applied, and replies say so.
    pub model: Option<SfGasModel>,
    /// The suite's stated star-formation threshold when it is not the model's default, as total gas
    /// density in units of n_H at `X_H = 0.76` [cm^-3]. Used where no SFR is recorded. It can only
    /// raise the model's own cut: a value below 0.10 cm^-3 has no effect.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nh_threshold_cm3: Option<f64>,
    /// Where the statement comes from, or why the rule cannot be applied.
    pub source: String,
}

impl SfGasRecord {
    /// Gas whose temperatures are used as they are.
    pub fn as_given(source: &str) -> Self {
        Self { model: Some(SfGasModel::None), nh_threshold_cm3: None, source: source.into() }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SimFormat {
    ArepoTng,
    Gadget4,
    GizmoFire,
    Simba,
    Eagle,
    AthenaPP,
    Ramses,
    CgsBinary,
    NumpyNpz,
    Synthetic,
    Enzo,
    /// Any other code read through yt by the bridge (FLASH, Gadget binary, AMReX, Tipsy, ...).
    YtGeneric,
    /// 3D FITS data cube (observational/synthetic grid cube, never eEOS-clamped).
    FitsCube,
    /// SWIFT cosmological / idealized SPH snapshot (EAGLE/COLIBRE/FLAMINGO).
    Swift,
}

impl SimFormat {
    pub fn from_code_id(id: u32) -> Self {
        match id {
            0 => Self::ArepoTng,
            1 => Self::Gadget4,
            2 => Self::GizmoFire,
            3 => Self::Simba,
            4 => Self::Eagle,
            5 => Self::AthenaPP,
            6 => Self::Ramses,
            7 => Self::CgsBinary,
            8 => Self::NumpyNpz,
            10 => Self::Enzo,
            11 => Self::YtGeneric,
            12 => Self::FitsCube,
            13 => Self::Swift,
            _ => Self::Synthetic,
        }
    }

    fn to_code_id(self) -> u32 {
        match self {
            Self::ArepoTng => 0,
            Self::Gadget4 => 1,
            Self::GizmoFire => 2,
            Self::Simba => 3,
            Self::Eagle => 4,
            Self::AthenaPP => 5,
            Self::Ramses => 6,
            Self::CgsBinary => 7,
            Self::NumpyNpz => 8,
            Self::Synthetic => 9,
            Self::Enzo => 10,
            Self::YtGeneric => 11,
            Self::FitsCube => 12,
            Self::Swift => 13,
        }
    }

    /// Sub-grid star-forming / pressurized ISM equation-of-state model for this simulation format.
    ///
    /// - `ArepoTng`, `Gadget4`, `CgsBinary`, `NumpyNpz`, `Synthetic`: [`SfGasModel::SpringelHernquist03`]
    ///   (`n_H >= 0.085 cm^-3` with SFR / `0.10` without, `T_cold = 10^3 K`).
    /// - `Eagle`, `Swift`: [`SfGasModel::EaglePolytrope`] (Schaye 2004 / Schaye et al. 2015
    ///   metallicity-dependent floor, `T_cold = 10^3 K`).
    /// - `Simba`: [`SfGasModel::SimbaPressurizedIsm`] (Davé et al. 2016, 2019: `n_H >= 0.13 cm^-3`,
    ///   within `0.5 dex` of the `gamma_eos = 4/3` Jeans floor when SFR is absent, `T_cold = 10^4 K`).
    /// - Grid/AMR codes (`Ramses`, `Enzo`, `AthenaPP`), `GizmoFire` (Hopkins et al. 2018),
    ///   `YtGeneric`, and `FitsCube`: [`SfGasModel::None`].
    pub const fn sf_gas_model(self) -> SfGasModel {
        match self {
            Self::ArepoTng
            | Self::Gadget4
            | Self::CgsBinary
            | Self::NumpyNpz
            | Self::Synthetic => SfGasModel::SpringelHernquist03,
            Self::Eagle | Self::Swift => SfGasModel::EaglePolytrope,
            Self::Simba => SfGasModel::SimbaPressurizedIsm,
            Self::AthenaPP
            | Self::Ramses
            | Self::Enzo
            | Self::YtGeneric
            | Self::FitsCube
            | Self::GizmoFire => SfGasModel::None,
        }
    }

    /// Whether this simulation format applies a sub-grid star-forming / pressurized-ISM
    /// cold-phase temperature reconstruction (SH03 eEOS, EAGLE polytrope, or SIMBA pressurized ISM).
    ///
    /// Grid and AMR codes (`Ramses`, `Enzo`, `AthenaPP`) and `GizmoFire` (FIRE-2, Hopkins et al.
    /// 2018) evolve dense gas explicitly without an effective equation of state, so this returns
    /// `false` for them. See [`SimFormat::sf_gas_model`] for the exact per-format model.
    pub const fn uses_eeos(self) -> bool {
        self.sf_gas_model().applies_cold_phase()
    }

    /// Whether this simulation format stores axis-aligned Cartesian/AMR grid cells
    /// (`AthenaPP`, `Ramses`, `Enzo`) rather than SPH particles or unstructured Voronoi cells.
    ///
    /// Volume deposition integrates exact cube-voxel overlap for these formats instead of
    /// spherical M4 kernels, eliminating the 4-voxel coarse-lattice ripple while leaving
    /// `hsml_kpc` (used by the ray caster) untouched.
    pub const fn is_cartesian_grid(self) -> bool {
        matches!(self, Self::AthenaPP | Self::Ramses | Self::Enzo)
    }

    /// Hydrogen number-density floor `n_H` [cm^-3] for cells with `SFR > 0` to be classified as
    /// sub-grid eEOS / pressurized-ISM star-forming gas.
    ///
    /// - SH03 formats (`ArepoTng`, `Gadget4`, etc.): [`EEOS_SF_NH_FLOOR_CM3`] (`0.085 cm^-3`).
    /// - EAGLE / SWIFT-EAGLE: Schaye (2004) / Schaye et al. (2015) metallicity-dependent threshold
    ///   `n_H*(Z) = min(0.1 * (Z / 0.002)^-0.64, 10) cm^-3`.
    /// - SIMBA: [`SIMBA_ISM_NH_THRESHOLD_CM3`] (`0.13 cm^-3`, Davé et al. 2019, Sec. 2.4).
    pub fn eeos_sf_nh_floor_cm3(self, metallicity_zsun: f64) -> f64 {
        let model = self.sf_gas_model();
        if model.applies_cold_phase() {
            model.sf_nh_floor_cm3(metallicity_zsun)
        } else {
            EEOS_SF_NH_FLOOR_CM3 as f64
        }
    }
}

fn default_xhat() -> [f64; 3] {
    [1.0, 0.0, 0.0]
}

fn default_yhat() -> [f64; 3] {
    [0.0, 1.0, 0.0]
}

fn default_lhat() -> [f64; 3] {
    [0.0, 0.0, 1.0]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotMeta {
    pub name: String,
    pub format: SimFormat,
    pub num_cells: usize,
    pub redshift: f64,
    pub box_size_kpc: f64,
    /// True only for an uncropped, unrotated full simulation box with periodic boundaries,
    /// so `box_size_kpc` is a true period. Crops, cutouts, NPZ loads and synthetic halos stay
    /// false; compound light-rays never tile them.
    #[serde(default)]
    pub periodic: bool,
    /// Explicit periodic box origin `[x0, y0, z0]` [kpc] when `periodic` is true and the box
    /// is not in canonical `[0, box_size_kpc)^3` coordinates (for example `[-L/2, -L/2, -L/2]`
    /// for a box centered on the origin). `None` means `[0, 0, 0]` for periodic boxes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub periodic_origin_kpc: Option<[f64; 3]>,
    /// Explicit spherical crop / cutout radius [kpc] (or particle-cloud bounding radius for
    /// boxless formats such as NPZ), kept separate from `box_size_kpc` so the parent simulation
    /// box size is not overwritten with `2r`. View-extent helpers prefer `2 * crop_radius_kpc`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crop_radius_kpc: Option<f64>,
    pub center_kpc: [f64; 3],
    pub rvir_kpc: f64,
    pub eeos_reconstructed_cells: usize,
    pub eeos_cold_fraction: f64,
    #[serde(default = "default_xhat")]
    pub xhat: [f64; 3],
    #[serde(default = "default_yhat")]
    pub yhat: [f64; 3],
    #[serde(default = "default_lhat")]
    pub lhat: [f64; 3],
    /// Cosmology from the snapshot header; `None` when the source carries none (CGS1 files,
    /// synthetic presets, non-cosmological runs). See [`SnapshotMeta::cosmology_or_planck18`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cosmology: Option<crate::cosmology::FlatLcdmCosmology>,
    /// Systemic / bulk velocity of the halo in the snapshot's current velocity frame [km/s].
    /// `Some([0.0, 0.0, 0.0])` indicates velocities are already shifted into the halo rest frame;
    /// `None` lets downstream kinematics estimate bulk velocity from inner gas.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vsys_kms: Option<[f64; 3]>,
    /// Pre-rotation simulation-box disk basis `[xhat, yhat, lhat]` recorded for provenance when
    /// a loader (such as `hdf5_mmap_bridge.py`) moved the cells into its own local frame: recentred
    /// on the origin and rotated by this basis (identity when the file axes are kept), where
    /// current particle-space `xhat/yhat/lhat` is `I_3`. `Some` therefore also means that
    /// `center_kpc` is a box coordinate, not a point among the cells (`effective_center_kpc`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_to_local_basis: Option<[[f64; 3]; 3]>,
    /// Per-field count of non-finite or out-of-range particle values replaced during load
    /// or sanitization (CONTRIBUTING invariant 5). Empty when all inputs were clean.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub sanitized_counts: BTreeMap<String, usize>,
    /// Set when the gas elements are recorded as particles with a smoothing kernel (SPH, MFM):
    /// sightlines then integrate it. `None` for moving-mesh and grid cells and for any source that
    /// does not say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gas_kernel: Option<crate::kernel_ray::GasKernel>,
    /// The dataset's own statement about its star-forming gas; `None` follows `format`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sf_gas: Option<SfGasRecord>,
}

impl SnapshotMeta {
    /// Header cosmology, else Planck 2018 (Planck Collaboration VI 2020, Table 2).
    pub fn cosmology_or_planck18(&self) -> crate::cosmology::FlatLcdmCosmology {
        self.cosmology.unwrap_or(crate::cosmology::FlatLcdmCosmology::PLANCK18)
    }

    /// Effective view extent [kpc] for camera framing, default map widths, and ROI sizing.
    /// Returns `2 * crop_radius_kpc` when an explicit crop/cutout radius is recorded, otherwise
    /// falls back to `box_size_kpc`.
    #[inline]
    pub fn view_extent_kpc(&self) -> f64 {
        if let Some(r) = self.crop_radius_kpc.filter(|r| r.is_finite() && *r > 0.0) {
            return (2.0 * r).max(1.0);
        }
        self.box_size_kpc
    }
}

/// Element-wise sanitization rule shared by fused `read_cgs1` decode and `sanitize_particles`.
#[derive(Clone, Copy)]
enum SanitizeRule {
    /// Non-finite -> 0.
    Finite,
    /// Non-finite or negative -> 0.
    NonNeg,
    /// Non-finite or non-positive -> fallback.
    Positive(f32),
    /// Non-finite -> 0, else clamp to [0, 1].
    Unit,
}

impl SanitizeRule {
    #[inline(always)]
    fn apply_one(self, v: f32) -> (f32, bool) {
        match self {
            Self::Finite => {
                if !v.is_finite() {
                    (0.0, true)
                } else {
                    (v, false)
                }
            }
            Self::NonNeg => {
                if !v.is_finite() || v < 0.0 {
                    (0.0, true)
                } else {
                    (v, false)
                }
            }
            Self::Positive(fallback) => {
                if !v.is_finite() || v <= 0.0 {
                    (fallback, true)
                } else {
                    (v, false)
                }
            }
            Self::Unit => {
                if !v.is_finite() {
                    (0.0, true)
                } else if !(0.0..=1.0).contains(&v) {
                    (v.clamp(0.0, 1.0), true)
                } else {
                    (v.clamp(0.0, 1.0), false)
                }
            }
        }
    }

    #[inline]
    fn apply_slice(self, slice: &mut [f32]) -> usize {
        let mut replaced = 0usize;
        for v in slice.iter_mut() {
            let (out, changed) = self.apply_one(*v);
            *v = out;
            replaced += usize::from(changed);
        }
        replaced
    }
}

/// Optional SoA `PartType4` stellar particle container with exact AB band luminosities [`L_AB0`]
/// and optional CGS1 v3 kinematics, masses, ages, and metallicities.
#[derive(Debug, Clone, Default)]
pub struct StarParticles {
    pub x_kpc: Vec<f32>,
    pub y_kpc: Vec<f32>,
    pub z_kpc: Vec<f32>,
    pub hsml_kpc: Vec<f32>,
    pub lum_g: Vec<f32>,
    pub lum_r: Vec<f32>,
    pub lum_i: Vec<f32>,
    /// Optional CGS1 v3 stellar velocities [km/s] (empty in v1/v2).
    pub vx_kms: Vec<f32>,
    pub vy_kms: Vec<f32>,
    pub vz_kms: Vec<f32>,
    /// Optional CGS1 v3 stellar particle masses [Msun].
    pub mass_msun: Vec<f32>,
    /// Optional CGS1 v3 stellar ages [Gyr].
    pub age_gyr: Vec<f32>,
    /// Optional CGS1 v3 stellar metallicities [Zsun].
    pub metallicity_zsun: Vec<f32>,
}

impl StarParticles {
    #[inline]
    pub fn len(&self) -> usize {
        self.x_kpc.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.x_kpc.is_empty()
    }

    /// True if 3D positions, 3D velocities, and stellar masses are populated (sufficient for
    /// dynamical/kinematic analysis even when stellar ages/metallicities are absent).
    #[inline]
    pub fn has_phase_space_kinematics(&self) -> bool {
        let n = self.len();
        n > 0
            && self.y_kpc.len() == n
            && self.z_kpc.len() == n
            && self.vx_kms.len() == n
            && self.vy_kms.len() == n
            && self.vz_kms.len() == n
            && self.mass_msun.len() == n
    }

    /// True if stellar population ages and metallicities are populated.
    #[inline]
    pub fn has_stellar_pops(&self) -> bool {
        let n = self.len();
        n > 0 && self.age_gyr.len() == n && self.metallicity_zsun.len() == n
    }

    /// True if all 6 CGS1 v3 stellar kinematics/age/metallicity columns are populated.
    #[inline]
    pub fn has_kinematics(&self) -> bool {
        self.has_phase_space_kinematics() && self.has_stellar_pops()
    }
}

/// Optional SoA `PartType5` supermassive black hole (SMBH) particle container (CGS1 v3).
#[derive(Debug, Clone, Default)]
pub struct BlackHoleParticles {
    pub x_kpc: Vec<f32>,
    pub y_kpc: Vec<f32>,
    pub z_kpc: Vec<f32>,
    pub vx_kms: Vec<f32>,
    pub vy_kms: Vec<f32>,
    pub vz_kms: Vec<f32>,
    pub mass_msun: Vec<f32>,
    pub mdot_msun_yr: Vec<f32>,
    /// Cumulative thermal-mode (quasar) feedback energy injected [10^53 erg].
    pub cum_egy_therm: Vec<f32>,
    /// Cumulative kinetic-mode (radio) feedback energy injected [10^53 erg].
    pub cum_egy_kin: Vec<f32>,
    pub eddington_ratio: Vec<f32>,
}

impl BlackHoleParticles {
    #[inline]
    pub fn len(&self) -> usize {
        self.x_kpc.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.x_kpc.is_empty()
    }
}

/// `hi_source` value: H I from the snapshot's own neutral fraction (`NeutralHydrogenAbundance`).
pub const HI_SOURCE_SNAPSHOT: &str = "snapshot_x_HI";
/// `hi_source` value: H I from the selected CLOUDY ionization table.
pub const HI_SOURCE_CLOUDY: &str = "cloudy_table";
/// `hi_source` value: atomic H I of eEOS cells from the SH03 cold fraction times `1 - f_H2` (BR06).
pub const HI_SOURCE_EEOS_SH03: &str = "eeos_sh03_br06";
/// `abundance_source` value: metals from the snapshot's per-cell element mass fractions.
pub const ABUNDANCE_SOURCE_TRACKED: &str = "tracked_element_fractions";
/// `abundance_source` value: metals from solar ratios scaled by the cell's `Z / Z_sun`.
pub const ABUNDANCE_SOURCE_SOLAR_SCALED: &str = "solar_scaled_Z";

/// Explicit neutral-hydrogen (`H I`) modeling mode for sightline ray-casting and spectra (#1494).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HiModel {
    /// Use the snapshot's own `x_HI` (`NeutralHydrogenAbundance`) when present (except synthetic
    /// demos and eEOS star-forming cells), falling back to the selected CLOUDY table otherwise.
    #[default]
    Snapshot,
    /// Force the selected CLOUDY ionization table for H I even when the snapshot carries `x_HI`.
    Cloudy,
    /// Opt-in (#1517): as [`HiModel::Snapshot`], but eEOS star-forming cells take atomic
    /// `x_HI = f_cold (1 - f_H2)` (Springel & Hernquist 2003 cold fraction, Blitz & Rosolowsky 2006
    /// H2 split) computed at load time. Cells without that data keep the [`HiModel::Snapshot`] rule.
    Eeos,
}

impl HiModel {
    /// Parse `"snapshot"` or `"cloudy"` (case-insensitive, trimmed).
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "snapshot" | "snapshot_x_hi" | "native" => Some(Self::Snapshot),
            "cloudy" | "cloudy_table" | "table" => Some(Self::Cloudy),
            "eeos" | "eeos_sh03" | "sh03" => Some(Self::Eeos),
            _ => None,
        }
    }

    /// Canonical CLI/API identifier (`"snapshot"`, `"cloudy"` or `"eeos"`).
    pub const fn canonical_name(self) -> &'static str {
        match self {
            Self::Snapshot => "snapshot",
            Self::Cloudy => "cloudy",
            Self::Eeos => "eeos",
        }
    }
}

impl std::fmt::Display for HiModel {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.canonical_name())
    }
}

/// Neutral hydrogen fraction `x_HI` in `[0, 1]`, shared by every module (2D maps, 3D volumes,
/// rays and spectra, `n_e`).
///
/// Loaders store `x_HI = 0` when the snapshot has no `NeutralHydrogenAbundance`, so a
/// non-positive value falls back to the default model's CLOUDY H I fraction at `(n_H, T, Z, z)`.
/// shortcut: an exact `x_HI = 0` stored by a snapshot that does have the field (fully ionized
/// gas) is also replaced by CLOUDY, which is ~0 for such gas; add a per-snapshot flag if needed.
#[inline]
pub fn neutral_hydrogen_fraction(x_hi: f64, nh_cm3: f64, temp_k: f64, z_zsun: f64, redshift: f64) -> f64 {
    if x_hi.is_finite() && x_hi > 0.0 {
        return x_hi.min(1.0);
    }
    crate::ionization::ion_fraction_cloudy(
        crate::ionization::IonId::HI,
        nh_cm3.max(1e-12),
        temp_k.max(10.0),
        z_zsun.max(1e-6),
        redshift.max(0.0),
    )
    .clamp(0.0, 1.0)
}

/// Lightweight metadata extracted from a `CGS1` v1–v4 header (and optional star/BH/cosmology
/// offsets via `Seek`) without allocating or reading bulk particle arrays.
#[derive(Debug, Clone, PartialEq)]
pub struct Cgs1HeaderSummary {
    pub version: u32,
    pub num_cells: u64,
    pub redshift: f64,
    pub box_size_kpc: f64,
    pub center_kpc: [f64; 3],
    pub rvir_kpc: f64,
    pub format: SimFormat,
    pub flags: u32,
    pub num_stars: u64,
    pub num_bh: u64,
    pub cosmology: Option<crate::cosmology::FlatLcdmCosmology>,
}

/// Optional SoA per-cell elemental mass fractions `[C, N, O, Ne, Mg, Si, Fe]` (CGS1 v4).
#[derive(Debug, Clone, Default)]
pub struct ElementAbundances {
    pub c_frac: Vec<f32>,
    pub n_frac: Vec<f32>,
    pub o_frac: Vec<f32>,
    pub ne_frac: Vec<f32>,
    pub mg_frac: Vec<f32>,
    pub si_frac: Vec<f32>,
    pub fe_frac: Vec<f32>,
    /// Per-cell hydrogen mass fraction `X_H` used for `nh_cm3`; empty when the source did not
    /// store it (then [`crate::ionization::X_H_DEFAULT`] applies).
    pub h_frac: Vec<f32>,
}

impl ElementAbundances {
    #[inline]
    pub fn len(&self) -> usize {
        self.c_frac.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.c_frac.is_empty()
    }

    #[inline]
    pub fn is_valid_for(&self, num_cells: usize) -> bool {
        num_cells > 0
            && self.c_frac.len() == num_cells
            && self.n_frac.len() == num_cells
            && self.o_frac.len() == num_cells
            && self.ne_frac.len() == num_cells
            && self.mg_frac.len() == num_cells
            && self.si_frac.len() == num_cells
            && self.fe_frac.len() == num_cells
    }

    /// `X_H` of cell `idx`, NaN when not stored (callers then use the default).
    #[inline]
    pub fn h_mass_fraction(&self, idx: usize) -> f64 {
        self.h_frac.get(idx).map_or(f64::NAN, |&x| x as f64)
    }

    #[inline]
    pub fn cell(&self, idx: usize) -> Option<crate::ionization::ElementMassFractions> {
        if idx < self.c_frac.len()
            && idx < self.n_frac.len()
            && idx < self.o_frac.len()
            && idx < self.ne_frac.len()
            && idx < self.mg_frac.len()
            && idx < self.si_frac.len()
            && idx < self.fe_frac.len()
        {
            Some(crate::ionization::ElementMassFractions {
                c: self.c_frac[idx] as f64,
                n: self.n_frac[idx] as f64,
                o: self.o_frac[idx] as f64,
                ne: self.ne_frac[idx] as f64,
                mg: self.mg_frac[idx] as f64,
                si: self.si_frac[idx] as f64,
                fe: self.fe_frac[idx] as f64,
            })
        } else {
            None
        }
    }
}

/// Springel & Hernquist (2003, MNRAS 339, 289) two-phase eEOS constants as used for TNG.
/// Verified in the papers: `A0 = 1000` and `T_SN = 10^8 K` (`T_SN / A0 = 10^5 K`), `T_c = 1000 K`
/// (SH03 Sec. 2); `u_h = u_SN / (A + 1) + u_c` (SH03 Eq. 11); `u_eff = (1 - x) u_h + x u_c`
/// (Eq. 19); `A = A0 (rho / rho_th)^(-4/5)` (Eq. 20); `q_EOS = 0.3` interpolation to a `10^4 K`
/// isothermal EOS and `rho_sfr = 0.13 cm^-3` (Vogelsberger et al. 2013, MNRAS 436, 3031, Sec. 2.2);
/// TNG leaves the ISM model unchanged (Pillepich et al. 2018, MNRAS 473, 4077).
/// Not verified: the exact TNG `TempSupernova` (TNG uses a Chabrier IMF, so its value may differ
/// from the SH03 fiducial) and the exact form of the `q_EOS` interpolation (taken as linear in `u`).
pub mod sh03 {
    pub const A0: f64 = 1000.0;
    pub const T_SN_K: f64 = 1.0e8;
    pub const T_COLD_K: f64 = 1.0e3;
    pub const T_ISO_K: f64 = 1.0e4;
    pub const Q_EOS: f64 = 0.3;
    pub const NH_TH_CM3: f64 = 0.13;
    /// Mean molecular weights for `u -> T` bookkeeping: neutral (`x_e = 0`) and fully ionised
    /// gas at `X_H = 0.76`. `T_c` and `T_4` are read as neutral-gas, `T_SN` as ionised-gas values.
    pub const MU_NEUTRAL: f64 = 4.0 / (1.0 + 3.0 * crate::ionization::X_H_DEFAULT);
    pub const MU_IONISED: f64 = 4.0 / (3.0 + 5.0 * crate::ionization::X_H_DEFAULT);

    /// Cold-cloud mass fraction `x` of a cell with density `nh_cm3` and effective energy
    /// `t_eff_k / mu` (the cell's own snapshot temperature and mean molecular weight):
    /// `x = (u_h - u_SH) / (u_h - u_c)`, `u_SH = (u_eff - (1 - q) u_4) / q`, clamped to `[0, 1]`.
    /// All energies are in `K / mu`-units (`u = 3 k T / (2 mu m_p)` up to a common constant).
    pub fn cold_fraction(nh_cm3: f64, t_eff_k: f64, mu: f64) -> f64 {
        if !(nh_cm3 > 0.0 && t_eff_k.is_finite() && t_eff_k > 0.0 && mu > 0.0) {
            return f64::NAN;
        }
        let a = A0 * (nh_cm3 / NH_TH_CM3).powf(-0.8);
        let u_c = T_COLD_K / MU_NEUTRAL;
        let u_4 = T_ISO_K / MU_NEUTRAL;
        let u_h = T_SN_K / MU_IONISED / (a + 1.0) + u_c;
        let u_sh = (t_eff_k / mu - (1.0 - Q_EOS) * u_4) / Q_EOS;
        ((u_h - u_sh) / (u_h - u_c)).clamp(0.0, 1.0)
    }
}

/// Per-cell eEOS H I data computed once at load time (#1517). `NaN` marks cells outside the eEOS
/// (or without the inputs): `f_cold` is the cold-phase mass fraction (total neutral H, `H I + 2 H2`
/// in mass terms), `f_h2` the molecular share of it (BR06 at the cell's effective pressure).
#[derive(Debug, Clone, Default)]
pub struct EeosHi {
    pub f_cold: Vec<f32>,
    pub f_h2: Vec<f32>,
}

/// Structure-of-Arrays (SoA) gas cell container optimized for cache locality and rayon parallelism.
#[derive(Debug, Clone)]
pub struct GasSnapshot {
    pub meta: SnapshotMeta,
    pub x_kpc: Vec<f32>,
    pub y_kpc: Vec<f32>,
    pub z_kpc: Vec<f32>,
    pub vx_kms: Vec<f32>,
    pub vy_kms: Vec<f32>,
    pub vz_kms: Vec<f32>,
    pub nh_cm3: Vec<f32>,
    pub temp_k: Vec<f32>,
    pub metallicity_zsun: Vec<f32>,
    pub hsml_kpc: Vec<f32>,
    pub mass_msun: Vec<f32>,
    pub x_hi: Vec<f32>,
    /// Optional CGS1 v3 physical magnetic field components [uG] (empty if absent).
    pub bx_ug: Vec<f32>,
    pub by_ug: Vec<f32>,
    pub bz_ug: Vec<f32>,
    /// Optional CGS1 v3 electron number density [cm^-3] (empty if absent).
    pub ne_cm3: Vec<f32>,
    /// Optional CGS1 v3 cell star formation rate [Msun yr^-1] (empty if absent).
    pub sfr_msun_yr: Vec<f32>,
    /// Optional CGS1 v3 cell dust mass [Msun] (empty if absent).
    pub dust_msun: Vec<f32>,
    /// Optional real `PartType4` star particles loaded from HDF5 / CGS1 v2+.
    pub stars: Option<StarParticles>,
    /// Optional real `PartType5` supermassive black hole particles loaded from HDF5 / CGS1 v3.
    pub black_holes: Option<BlackHoleParticles>,
    /// Optional CGS1 v4 per-cell elemental mass fractions `[C, N, O, Ne, Mg, Si, Fe]`.
    pub element_abundances: Option<ElementAbundances>,
    /// Opt-in eEOS H I data (SH03 cold fraction, BR06 H2 split), `None` unless the load-time cold
    /// phase pass had a per-cell `n_e` and applied the SH03 model. Used only by [`HiModel::Eeos`].
    pub eeos_hi: Option<std::sync::Arc<EeosHi>>,
}

impl GasSnapshot {
    /// Return `Some(box_size_kpc)` when `meta.periodic` is true and `box_size_kpc` is a valid
    /// finite positive period; otherwise `None`.
    #[inline]
    pub fn periodic_box_kpc(&self) -> Option<f64> {
        let l = self.meta.box_size_kpc;
        (self.meta.periodic && l.is_finite() && l > 0.0).then_some(l)
    }

    /// Minimum-image 3D displacement `pos - center` [kpc], wrapping into `[-L/2, L/2)` along
    /// each axis when `self.periodic_box_kpc()` is `Some(L)`.
    #[inline]
    pub fn delta_kpc(&self, pos: [f64; 3], center: [f64; 3]) -> [f64; 3] {
        if let Some(l) = self.periodic_box_kpc() {
            crate::io::multifile::periodic_displacement(pos, center, l)
        } else {
            [pos[0] - center[0], pos[1] - center[1], pos[2] - center[2]]
        }
    }

    /// Effective half-span [kpc] of the loaded gas distribution around `center`.
    ///
    /// For true periodic boxes, returns `0.5 * box_size_kpc`. For cutouts whose `meta.box_size_kpc`
    /// records the parent simulation box (e.g. `51_653 kpc`) while loaded cells only span a local
    /// cutout (e.g. `±200 kpc`), caps the span to the actual loaded cell extent so ROI slabs and
    /// voxel grids do not stretch across tens of Mpc.
    pub fn effective_half_span_kpc(&self, center: [f64; 3]) -> f64 {
        if let Some(l) = self.periodic_box_kpc() {
            return (0.5 * l).max(1e-3);
        }
        let meta_half = if let Some(r) = self.meta.crop_radius_kpc.filter(|r| r.is_finite() && *r > 0.0) {
            r
        } else if self.meta.box_size_kpc.is_finite() && self.meta.box_size_kpc > 0.0 {
            0.5 * self.meta.box_size_kpc
        } else {
            0.0
        };
        let n = self.len();
        if n == 0 {
            return meta_half.max(1e-3);
        }
        let stride = (n / 4096).max(1);
        let mut max_abs = 0.0_f64;
        let mut i = 0usize;
        while i < n {
            let [dx, dy, dz] = [
                self.x_kpc[i] as f64 - center[0],
                self.y_kpc[i] as f64 - center[1],
                self.z_kpc[i] as f64 - center[2],
            ];
            if dx.is_finite() && dy.is_finite() && dz.is_finite() {
                max_abs = max_abs.max(dx.abs()).max(dy.abs()).max(dz.abs());
            }
            i += stride;
        }
        if max_abs <= 0.0 {
            return meta_half.max(1e-3);
        }
        if meta_half > 0.0 && meta_half <= 4.0 * max_abs {
            meta_half.max(1e-3)
        } else {
            max_abs.max(1e-3)
        }
    }

    /// Systemic / bulk velocity [km/s] of the halo in the snapshot's current velocity frame.
    ///
    /// Returns `meta.vsys_kms` directly when explicitly stored and finite; otherwise computes the
    /// mass-weighted mean gas velocity inside `r_vir` (or across all gas cells if none fall inside
    /// `r_vir`), using minimum-image distances on periodic boxes.
    pub fn bulk_velocity_kms(&self) -> [f64; 3] {
        use rayon::prelude::*;
        if let Some(v) = self.meta.vsys_kms {
            if v.iter().all(|x| x.is_finite()) {
                return v;
            }
        }
        let n = self.len();
        if n == 0 {
            return [0.0; 3];
        }
        let c = self.effective_center_kpc();
        let period = self.periodic_box_kpc();
        let r2_max = if self.meta.rvir_kpc.is_finite() && self.meta.rvir_kpc > 0.0 {
            self.meta.rvir_kpc.powi(2)
        } else {
            f64::INFINITY
        };
        let sum = |r2_limit: f64| -> [f64; 4] {
            let accum = |mut a: [f64; 4], i: usize| -> [f64; 4] {
                let m = self.mass_msun[i] as f64;
                let p = [
                    self.x_kpc[i] as f64,
                    self.y_kpc[i] as f64,
                    self.z_kpc[i] as f64,
                ];
                let [dx, dy, dz] = if let Some(l) = period {
                    crate::io::multifile::periodic_displacement(p, c, l)
                } else {
                    [p[0] - c[0], p[1] - c[1], p[2] - c[2]]
                };
                let v = [
                    self.vx_kms[i] as f64,
                    self.vy_kms[i] as f64,
                    self.vz_kms[i] as f64,
                ];
                if m > 0.0
                    && m.is_finite()
                    && dx.is_finite()
                    && dy.is_finite()
                    && dz.is_finite()
                    && v.iter().all(|x| x.is_finite())
                    && dx * dx + dy * dy + dz * dz <= r2_limit
                {
                    a[0] += m * v[0];
                    a[1] += m * v[1];
                    a[2] += m * v[2];
                    a[3] += m;
                }
                a
            };
            if n >= 16_384 {
                (0..n).into_par_iter().fold(|| [0.0_f64; 4], accum).reduce(
                    || [0.0_f64; 4],
                    |a, b| [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3]],
                )
            } else {
                (0..n).fold([0.0_f64; 4], accum)
            }
        };
        let mut s = sum(r2_max);
        if s[3] == 0.0 && r2_max.is_finite() {
            s = sum(f64::INFINITY);
        }
        if s[3] > 0.0 {
            [s[0] / s[3], s[1] / s[3], s[2] / s[3]]
        } else {
            [0.0; 3]
        }
    }

    /// Resolve the effective halo center in the snapshot's actual cell coordinate frame.
    /// Bridge snapshots (HDF5 and yt readers) center cell coordinates on `[0, 0, 0]`, store the
    /// original box coordinate in `meta.center_kpc` and record `meta.file_to_local_basis`: for
    /// those the center is the origin. Without that record, honor `meta.center_kpc` only when it
    /// lies inside the cell bounding box (and is not an uncentered `[0,0,0]` corner on a periodic
    /// `[0, L)^3` box).
    pub fn effective_center_kpc(&self) -> [f64; 3] {
        // A loader that recorded its frame recentred the cells on the origin and left the box
        // coordinate of that origin in `meta.center_kpc`. That coordinate can fall inside the
        // cell bounding box (isolated runs, box centres at L/2), so it is never tested here.
        if self.meta.file_to_local_basis.is_some() {
            return [0.0; 3];
        }
        let mut min_c = [f64::INFINITY; 3];
        let mut max_c = [f64::NEG_INFINITY; 3];
        let mut sum_c = [0.0_f64; 3];
        let mut count = 0usize;

        let mut sample_xyz = |xs: &[f32], ys: &[f32], zs: &[f32]| {
            let n = xs.len().min(ys.len()).min(zs.len());
            if n == 0 {
                return;
            }
            let stride = (n / 4096).max(1);
            let mut i = 0usize;
            while i < n {
                let p = [xs[i] as f64, ys[i] as f64, zs[i] as f64];
                if p[0].is_finite() && p[1].is_finite() && p[2].is_finite() {
                    for k in 0..3 {
                        if p[k] < min_c[k] {
                            min_c[k] = p[k];
                        }
                        if p[k] > max_c[k] {
                            max_c[k] = p[k];
                        }
                        sum_c[k] += p[k];
                    }
                    count += 1;
                }
                i += stride;
            }
        };

        if !self.is_empty() {
            sample_xyz(&self.x_kpc, &self.y_kpc, &self.z_kpc);
        } else if let Some(s) = self.stars.as_ref() {
            sample_xyz(&s.x_kpc, &s.y_kpc, &s.z_kpc);
        }

        if count == 0 {
            let c_meta = self.meta.center_kpc;
            return if c_meta.iter().all(|v| v.is_finite()) {
                c_meta
            } else {
                [0.0, 0.0, 0.0]
            };
        }

        let in_bbox = |p: [f64; 3]| -> bool {
            p.iter().all(|v| v.is_finite())
                && (0..3).all(|k| {
                    let pad = ((max_c[k] - min_c[k]).abs() * 0.05).max(1.0);
                    p[k] >= min_c[k] - pad && p[k] <= max_c[k] + pad
                })
        };

        let c_meta = self.meta.center_kpc;
        let meta_finite = c_meta.iter().all(|v| v.is_finite());
        let is_zero = meta_finite
            && c_meta[0].abs() < 1.0e-9
            && c_meta[1].abs() < 1.0e-9
            && c_meta[2].abs() < 1.0e-9;
        let inv = 1.0 / (count as f64);
        let centroid = [sum_c[0] * inv, sum_c[1] * inv, sum_c[2] * inv];
        let max_half_span = 0.5
            * (max_c[0] - min_c[0])
                .abs()
                .max((max_c[1] - min_c[1]).abs())
                .max((max_c[2] - min_c[2]).abs());
        let safe_rvir = if self.meta.rvir_kpc.is_finite() && self.meta.rvir_kpc > 0.0 {
            self.meta.rvir_kpc
        } else {
            0.0
        };
        let local_scale = (2.0 * safe_rvir).max(max_half_span).max(1.0);
        let centroid_dist =
            (centroid[0] * centroid[0] + centroid[1] * centroid[1] + centroid[2] * centroid[2])
                .sqrt();
        // On a periodic [0, L)^3 box whose sampled cells all lie in the non-negative octant,
        // `meta.center_kpc == [0, 0, 0]` is the uncentered box corner rather than a centered origin.
        let periodic_uncentered_corner = self.periodic_box_kpc().is_some()
            && is_zero
            && min_c.iter().all(|&m| m >= -1.0e-3)
            && centroid_dist > 1.0e-3;
        if periodic_uncentered_corner {
            return centroid;
        }
        let zero_in_local_frame = is_zero && centroid_dist <= local_scale;
        if meta_finite && (in_bbox(c_meta) || zero_in_local_frame) {
            c_meta
        } else if in_bbox([0.0, 0.0, 0.0]) && self.periodic_box_kpc().is_none() {
            [0.0, 0.0, 0.0]
        } else {
            centroid
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.x_kpc.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.x_kpc.is_empty()
    }

    /// Multiply the extensive per-cell fields (mass, SFR, dust mass) by `factor`, for a load that
    /// kept one cell in `factor`: totals are then those of the full set. Intensive fields are
    /// untouched; a kernel record notes the factor, so sightlines widen the kernels to match. Returns false (and does nothing) unless `factor` is finite and above 1.
    pub fn rescale_extensive(&mut self, factor: f64) -> bool {
        if !(factor.is_finite() && factor > 1.0) {
            return false;
        }
        for field in [&mut self.mass_msun, &mut self.sfr_msun_yr, &mut self.dust_msun] {
            for v in field.iter_mut() {
                *v = (f64::from(*v) * factor) as f32;
            }
        }
        if let Some(k) = &mut self.meta.gas_kernel {
            k.sampling_factor *= factor;
        }
        true
    }

    /// True if all 3 physical magnetic field components (`bx_ug`, `by_ug`, `bz_ug`) are populated.
    #[inline]
    pub fn has_bfield(&self) -> bool {
        let n = self.len();
        n > 0 && self.bx_ug.len() == n && self.by_ug.len() == n && self.bz_ug.len() == n
    }

    /// True if explicit electron density `ne_cm3` is populated.
    #[inline]
    pub fn has_ne(&self) -> bool {
        let n = self.len();
        n > 0 && self.ne_cm3.len() == n
    }

    /// True when the file records no star ages and the reader filled in one value (`sanitized_counts` has every star).
    pub fn star_ages_assumed(&self) -> bool {
        let n = self.stars.as_ref().map_or(0, StarParticles::len);
        n > 0 && self.meta.sanitized_counts.get("stars.age_gyr").is_some_and(|&c| c >= n)
    }

    /// [`STAR_AGES_NOTE`] when the file records no star ages (filled in, or no age column); what a model made without them has to say.
    pub fn star_ages_note(&self) -> Option<String> {
        let no_column = self.stars.as_ref().is_some_and(|s| !s.is_empty() && s.age_gyr.is_empty());
        (no_column || self.star_ages_assumed()).then(|| STAR_AGES_NOTE.to_string())
    }

    /// True if explicit star formation rate `sfr_msun_yr` is populated.
    #[inline]
    pub fn has_sfr(&self) -> bool {
        let n = self.len();
        n > 0 && self.sfr_msun_yr.len() == n
    }

    /// True if explicit dust mass `dust_msun` is populated.
    #[inline]
    pub fn has_dust(&self) -> bool {
        let n = self.len();
        n > 0 && self.dust_msun.len() == n
    }

    /// The snapshot's own `x_HI` for cell `i` (e.g. `NeutralHydrogenAbundance`) when the loader
    /// filled it, i.e. finite and `> 0`; `None` means H I comes from the CLOUDY table.
    /// Synthetic demo snapshots return `None`: their `x_hi` is a placeholder step function, not
    /// simulation output. Star-forming (eEOS) cells also return `None`: TNG computes
    /// `NeutralHydrogenAbundance` there at the effective eEOS temperature ("use with caution for
    /// star-forming gas", TNG data specifications), so they keep the cold-phase CLOUDY value
    /// that [`Self::apply_eeos_cold_phase`] sets up (#1517).
    #[inline]
    pub fn snapshot_x_hi(&self, i: usize) -> Option<f64> {
        if self.meta.format == SimFormat::Synthetic || self.is_eeos_star_forming(i) {
            return None;
        }
        let x = self.x_hi.get(i).copied()? as f64;
        (x.is_finite() && x > 0.0).then(|| x.min(1.0))
    }

    /// Effective sub-grid star-forming / pressurized-ISM model for this snapshot.
    #[inline]
    pub fn sf_gas_model(&self) -> SfGasModel {
        match &self.meta.sf_gas {
            Some(r) => r.model.unwrap_or(SfGasModel::None),
            None => self.meta.format.sf_gas_model(),
        }
    }

    /// The cold-phase rule this snapshot's gas state follows, in words: the model, how its
    /// star-forming cells are recognised, and the temperature they get. Every reply carries it.
    pub fn cold_phase(&self) -> String {
        let model = self.sf_gas_model();
        let Some(t) = model.cold_phase_temp_k() else {
            return match &self.meta.sf_gas {
                Some(SfGasRecord { model: None, source, .. }) => format!("not applied: {source}"),
                Some(r) => format!("none: {}", r.source),
                None => format!("none: {:?} data has no effective equation of state", self.meta.format),
            };
        };
        let threshold = self.meta.sf_gas.as_ref().and_then(|r| r.nh_threshold_cm3);
        let cells = match (self.has_sfr(), model) {
            (true, SfGasModel::SimbaPressurizedIsm) => "SFR > 0 and n_H >= 0.13 cm^-3".into(),
            (true, SfGasModel::EaglePolytrope) => "SFR > 0 and n_H above the EAGLE threshold for their metallicity".into(),
            (true, _) => format!("SFR > 0 and n_H >= {EEOS_SF_NH_FLOOR_CM3:.3} cm^-3"),
            (false, SfGasModel::SimbaPressurizedIsm) => {
                "n_H >= 0.13 cm^-3 near the pressure floor (no SFR recorded)".to_string()
            }
            (false, _) => format!(
                "n_H >= {:.2} cm^-3{} and T <= {EEOS_NOSFR_MAX_TEMP_K:.0e} K (no SFR recorded)",
                threshold.unwrap_or(EEOS_NH_THRESHOLD_CM3 as f64),
                if threshold.is_some() { " at X_H = 0.76" } else { "" }
            ),
        };
        format!("{}: cells with {cells} at {t:.0} K", model.as_str())
    }

    /// Star-forming / pressurized-ISM cell under this snapshot's [`SfGasModel`].
    ///
    /// - `SpringelHernquist03` / `EaglePolytrope`: with per-cell SFR, `SFR > 0` and
    ///   `n_H >= model.sf_nh_floor_cm3(Z)`; without SFR, `n_H >= 0.10 cm^-3` and
    ///   `T <=` [`EEOS_NOSFR_MAX_TEMP_K`].
    /// - `SimbaPressurizedIsm`: with per-cell SFR, `SFR > 0` and `n_H >= 0.13 cm^-3`;
    ///   without SFR, `n_H >= 0.13 cm^-3` and `T` within `0.5 dex` of SIMBA's `gamma_eos = 4/3`
    ///   Jeans-pressurized floor `T_floor(n_H) = 10^4 (n_H / 0.13)^(1/3) K`
    ///   (Davé et al. 2019, Sec. 2.4).
    /// - `None` (grid/AMR, FIRE-2, FITS, yt-generic): always `false`.
    #[inline]
    pub fn is_eeos_star_forming(&self, i: usize) -> bool {
        self.is_eeos_star_forming_with_model(i, self.sf_gas_model())
    }

    /// Same as [`Self::is_eeos_star_forming`], evaluated under an explicit [`SfGasModel`] override.
    #[inline]
    pub fn is_eeos_star_forming_with_model(&self, i: usize, model: SfGasModel) -> bool {
        if !model.applies_cold_phase() {
            return false;
        }
        let Some(&nh) = self.nh_cm3.get(i) else { return false };
        if self.has_sfr() {
            let nh_floor = model.sf_nh_floor_cm3(self.metallicity_zsun[i] as f64);
            self.sfr_msun_yr[i] > 0.0 && (nh as f64) >= nh_floor
        } else {
            let temp = self.temp_k.get(i).copied().unwrap_or(f32::NAN) as f64;
            self.is_nosfr_cold_phase(i, model, nh as f64, temp, false)
        }
    }

    /// [`SfGasModel::is_nosfr_cold_phase`] with the dataset's own density threshold, when it states one.
    #[inline]
    pub fn is_nosfr_cold_phase(&self, i: usize, model: SfGasModel, nh_cm3: f64, temp_k: f64, eeos_applied: bool) -> bool {
        let threshold = self.meta.sf_gas.as_ref().and_then(|r| r.nh_threshold_cm3);
        threshold.is_none_or(|t| nh_cm3 * crate::ionization::X_H_DEFAULT / self.cell_x_h(i) >= t)
            && model.is_nosfr_cold_phase(nh_cm3, temp_k, eeos_applied)
    }

    /// Replace `dens[HI]` of cell `i` with `n_H x_HI` when the snapshot carries `x_HI`, so rays,
    /// spectra, 2D maps and 3D volumes all follow the [`neutral_hydrogen_fraction`] rule.
    #[inline]
    pub fn apply_snapshot_hi(&self, i: usize, dens: &mut [f64; crate::ionization::NUM_IONS]) {
        if let Some(x) = self.snapshot_x_hi(i) {
            dens[crate::ionization::IonId::HI.index()] = (self.nh_cm3[i] as f64).max(1e-12) * x;
        }
    }

    /// Cold-phase mass fraction (total neutral H, `H I + 2 H2`) of eEOS cell `i`, if computed.
    #[inline]
    pub fn eeos_total_neutral_fraction(&self, i: usize) -> Option<f64> {
        let f = *self.eeos_hi.as_ref()?.f_cold.get(i)? as f64;
        f.is_finite().then_some(f)
    }

    /// Atomic H I fraction `f_cold (1 - f_H2)` of eEOS cell `i`, if computed (#1517).
    #[inline]
    pub fn eeos_atomic_hi_fraction(&self, i: usize) -> Option<f64> {
        let f_cold = self.eeos_total_neutral_fraction(i)?;
        let f_h2 = *self.eeos_hi.as_ref()?.f_h2.get(i)? as f64;
        f_h2.is_finite().then_some(f_cold * (1.0 - f_h2))
    }

    /// Apply the H I rule of `hi_model` to the CLOUDY densities of cell `i`.
    #[inline]
    pub fn apply_hi_model(&self, i: usize, dens: &mut [f64; crate::ionization::NUM_IONS], hi_model: HiModel) {
        match hi_model {
            HiModel::Cloudy => {}
            HiModel::Snapshot => self.apply_snapshot_hi(i, dens),
            HiModel::Eeos => match self.eeos_atomic_hi_fraction(i) {
                Some(x) => dens[crate::ionization::IonId::HI.index()] = (self.nh_cm3[i] as f64).max(1e-12) * x,
                None => self.apply_snapshot_hi(i, dens),
            },
        }
    }

    /// Per-cell `X_H` from the element block, NaN when not stored.
    #[inline]
    fn h_mass_fraction(&self, i: usize) -> f64 {
        self.element_abundances.as_ref().map_or(f64::NAN, |el| el.h_mass_fraction(i))
    }

    /// Whether cell `i` carries its own hydrogen mass fraction ([`Self::cell_x_h`] is not the default).
    #[inline]
    pub fn has_cell_x_h(&self, i: usize) -> bool {
        let x_h = self.h_mass_fraction(i);
        x_h.is_finite() && x_h > 0.1 && x_h <= 1.0
    }

    /// Per-cell hydrogen mass fraction `X_H` used when `nh_cm3` was built, falling back to
    /// [`crate::ionization::X_H_DEFAULT`] (`0.76`) when absent or outside `(0.1, 1.0]`.
    #[inline]
    pub fn cell_x_h(&self, i: usize) -> f64 {
        if self.has_cell_x_h(i) {
            self.h_mass_fraction(i)
        } else {
            crate::ionization::X_H_DEFAULT
        }
    }

    /// Tracked element mass fractions of cell `i`, when the snapshot carries a complete set.
    #[inline]
    fn tracked_elements(&self, i: usize) -> Option<crate::ionization::ElementMassFractions> {
        let el = self.element_abundances.as_ref()?;
        if el.is_valid_for(self.len()) {
            el.cell(i)
        } else {
            None
        }
    }

    /// Factor turning the solar-scaled density of metal `ion` in cell `i` (evaluated at
    /// metallicity `z_zsun`) into the cell's tracked abundance; 1.0 without tracked elements.
    #[inline]
    pub fn tracked_abundance_scale(&self, i: usize, ion: crate::ionization::IonId, z_zsun: f64) -> f64 {
        self.tracked_elements(i).map_or(1.0, |el| {
            crate::ionization::tracked_abundance_scale(ion, z_zsun, self.h_mass_fraction(i), el)
        })
    }

    /// Rescale the metal ions in `dens` (solar ratios x `Z/Z_sun`, the table path) to cell `i`'s
    /// tracked element mass fractions (`GFM_Metals`, FIRE-2 / EAGLE element fractions) when the
    /// snapshot carries them, so rays, spectra, maps and volumes use the same abundances (#1448).
    #[inline]
    pub fn apply_tracked_abundances(&self, i: usize, dens: &mut [f64; crate::ionization::NUM_IONS]) {
        let Some(el) = self.tracked_elements(i) else { return };
        let (z, x_h) = (self.metallicity_zsun[i] as f64, self.h_mass_fraction(i));
        for (d, spec) in dens.iter_mut().zip(crate::ionization::ION_SPECS.iter()) {
            *d *= crate::ionization::tracked_abundance_scale(spec.id, z, x_h, el);
        }
    }

    /// All 16 ion densities [cm^-3] of cell `i` at `redshift`: the one per-cell rule of rays,
    /// compound rays and surveys. The pre-sliced `lut` when given (its own model and redshift),
    /// else the default model's table at `redshift`; then snapshot H I (when `hi_model` is
    /// [`HiModel::Snapshot`]), then tracked metal abundances.
    #[inline]
    pub fn cell_ion_densities_with_hi_model(
        &self,
        i: usize,
        redshift: f64,
        lut: Option<&crate::ionization::FixedRedshiftCloudyLut>,
        hi_model: HiModel,
    ) -> [f64; crate::ionization::NUM_IONS] {
        let nh = self.nh_cm3[i] as f64;
        let temp = self.temp_k[i] as f64;
        let z_met = self.metallicity_zsun[i] as f64;
        let mut dens = match lut {
            Some(lut) => lut.all_16_ion_densities(nh, temp, z_met),
            None => crate::ionization::all_16_ion_densities(nh, temp, z_met, redshift),
        };
        self.apply_hi_model(i, &mut dens, hi_model);
        self.apply_tracked_abundances(i, &mut dens);
        dens
    }

    /// All 16 ion densities [cm^-3] of cell `i` at `redshift` using the default
    /// [`HiModel::Snapshot`] H I rule.
    #[inline]
    pub fn cell_ion_densities(
        &self,
        i: usize,
        redshift: f64,
        lut: Option<&crate::ionization::FixedRedshiftCloudyLut>,
    ) -> [f64; crate::ionization::NUM_IONS] {
        self.cell_ion_densities_with_hi_model(i, redshift, lut, HiModel::Snapshot)
    }

    /// Where metal abundances come from: [`ABUNDANCE_SOURCE_TRACKED`] when the snapshot carries
    /// per-cell element fractions, else [`ABUNDANCE_SOURCE_SOLAR_SCALED`].
    pub fn abundance_source(&self) -> &'static str {
        if self.element_abundances.as_ref().is_some_and(|e| e.is_valid_for(self.len())) {
            ABUNDANCE_SOURCE_TRACKED
        } else {
            ABUNDANCE_SOURCE_SOLAR_SCALED
        }
    }

    /// Where H I comes from for this snapshot: [`HI_SOURCE_SNAPSHOT`] when any cell carries `x_HI`
    /// (cells without it still use the table), else [`HI_SOURCE_CLOUDY`].
    pub fn hi_source(&self) -> &'static str {
        if self.meta.format != SimFormat::Synthetic
            && self.x_hi.iter().any(|&x| x.is_finite() && x > 0.0)
        {
            HI_SOURCE_SNAPSHOT
        } else {
            HI_SOURCE_CLOUDY
        }
    }

    /// Effective `hi_source` label when evaluating sightlines under `hi_model`.
    pub fn hi_source_for(&self, hi_model: HiModel) -> &'static str {
        match hi_model {
            HiModel::Cloudy => HI_SOURCE_CLOUDY,
            HiModel::Snapshot => self.hi_source(),
            HiModel::Eeos if self.eeos_hi.as_ref().is_some_and(|e| e.f_cold.iter().any(|f| f.is_finite())) => {
                HI_SOURCE_EEOS_SH03
            }
            HiModel::Eeos => self.hi_source(),
        }
    }

    /// Neutral hydrogen fraction `x_HI` for cell `i`, see [`neutral_hydrogen_fraction`].
    #[inline]
    pub fn neutral_fraction(&self, i: usize) -> f64 {
        neutral_hydrogen_fraction(
            self.x_hi.get(i).copied().unwrap_or(0.0) as f64,
            self.nh_cm3[i] as f64,
            self.temp_k[i] as f64,
            self.metallicity_zsun[i] as f64,
            self.meta.redshift,
        )
    }

    /// Electron number density `n_e` [cm^-3] for cell `i`.
    /// Uses explicit `ne_cm3[i]` when available, otherwise falls back gracefully to
    /// `n_H * max(1 - x_HI, 1e-4) * 1.16` (accounting for ionized H + He), with `x_HI` from
    /// [`GasSnapshot::neutral_fraction`].
    #[inline]
    pub fn electron_density(&self, i: usize) -> f64 {
        self.explicit_electron_density(i)
            .unwrap_or_else(|| self.electron_density_from_neutral_fraction(i, self.neutral_fraction(i)))
    }

    /// [`GasSnapshot::electron_density`] for a caller that already holds `x_HI = neutral_fraction(i)`
    /// (saves a second CLOUDY lookup when the snapshot has neither `x_HI` nor `n_e`).
    #[inline]
    pub fn electron_density_with_neutral_fraction(&self, i: usize, x_hi: f64) -> f64 {
        self.explicit_electron_density(i)
            .unwrap_or_else(|| self.electron_density_from_neutral_fraction(i, x_hi))
    }

    #[inline]
    fn explicit_electron_density(&self, i: usize) -> Option<f64> {
        if self.ne_cm3.len() == self.len() {
            let ne = self.ne_cm3[i] as f64;
            if ne.is_finite() && ne >= 0.0 {
                return Some(ne);
            }
        }
        None
    }

    #[inline]
    fn electron_density_from_neutral_fraction(&self, i: usize, x_hi: f64) -> f64 {
        let nh_raw = self.nh_cm3[i] as f64;
        if !nh_raw.is_finite() || nh_raw <= 0.0 {
            return 0.0;
        }
        let x_safe = if x_hi.is_finite() {
            x_hi.clamp(0.0, 1.0)
        } else {
            0.0
        };
        nh_raw * (1.0 - x_safe).max(1.0e-4) * crate::profiles::NE_OVER_NH_IONIZED
    }

    /// Physical magnetic field vector `[Bx, By, Bz]` [uG] for cell `i` (`[0, 0, 0]` if absent).
    #[inline]
    pub fn b_field_ug(&self, i: usize) -> [f64; 3] {
        if self.bx_ug.len() == self.len()
            && self.by_ug.len() == self.len()
            && self.bz_ug.len() == self.len()
        {
            let bx = self.bx_ug[i] as f64;
            let by = self.by_ug[i] as f64;
            let bz = self.bz_ug[i] as f64;
            if bx.is_finite() && by.is_finite() && bz.is_finite() {
                return [bx, by, bz];
            }
        }
        [0.0, 0.0, 0.0]
    }

    /// Physical magnetic field magnitude `|B|` [uG] for cell `i` (`0.0` if absent).
    #[inline]
    pub fn b_mag_ug(&self, i: usize) -> f64 {
        let [bx, by, bz] = self.b_field_ug(i);
        (bx * bx + by * by + bz * bz).sqrt()
    }

    /// Apply sub-grid star-forming / pressurized-ISM cold-phase temperature reconstruction using
    /// this snapshot's [`SfGasModel`] (`self.sf_gas_model()`):
    ///
    /// - `SpringelHernquist03` (TNG, Gadget-4, CGS1, NPZ, Synthetic): `T_cold = 10^3 K` for
    ///   `SFR > 0 && n_H >= 0.085 cm^-3` (or `n_H >= 0.10 cm^-3` without SFR).
    /// - `EaglePolytrope` (EAGLE, SWIFT): `T_cold = 10^3 K` using Schaye (2004) / Schaye et al.
    ///   (2015) metallicity-dependent `n_H*(Z)`.
    /// - `SimbaPressurizedIsm` (SIMBA): `T_cold = 10^4 K` for `SFR > 0 && n_H >= 0.13 cm^-3`
    ///   (or `n_H >= 0.13 cm^-3` within `0.5 dex` of SIMBA's `gamma_eos = 4/3` floor when SFR is
    ///   absent; Davé et al. 2016, 2019; Rahmati et al. 2013).
    /// - `None` (grid/AMR, FIRE-2, FITS, yt-generic): no clamp, zero reconstructed cells.
    ///
    /// Call [`Self::apply_eeos_cold_phase_with_model`] to explicitly override the model (e.g., to
    /// disable clamping with [`SfGasModel::None`] or force SH03 `10^3 K` clamping).
    pub fn apply_eeos_cold_phase(&mut self) -> usize {
        self.apply_eeos_cold_phase_with_model(self.sf_gas_model())
    }

    /// Apply sub-grid cold-phase temperature reconstruction under an explicit [`SfGasModel`]
    /// override.
    pub fn apply_eeos_cold_phase_with_model(&mut self, model: SfGasModel) -> usize {
        let Some(t_cold) = model.cold_phase_temp_k() else {
            self.meta.eeos_reconstructed_cells = 0;
            self.meta.eeos_cold_fraction = 0.0;
            return 0;
        };
        let mut count = 0usize;
        // SH03 cold fraction and BR06 H2 split need the pre-reconstruction (eEOS) temperature, and
        // a per-cell n_e for the mean molecular weight; other eEOS models are not implemented.
        let want_hi = model == SfGasModel::SpringelHernquist03
            && self.meta.format != SimFormat::Synthetic
            && self.ne_cm3.len() == self.len();
        // A repeat call sees the already-clamped `T_cold`, so it keeps what the first call stored.
        let mut hi = want_hi.then(|| match self.eeos_hi.as_deref() {
            Some(prev) if prev.f_cold.len() == self.len() => prev.clone(),
            _ => EeosHi { f_cold: vec![f32::NAN; self.len()], f_h2: vec![f32::NAN; self.len()] },
        });
        for i in 0..self.len() {
            if self.is_eeos_star_forming_with_model(i, model) {
                if let Some(hi) = hi.as_mut().filter(|_| self.temp_k[i] > t_cold) {
                    let (nh, t_eff) = (self.nh_cm3[i] as f64, self.temp_k[i] as f64);
                    let x_h = self.cell_x_h(i);
                    let x_e = self.ne_cm3[i] as f64 / nh;
                    let mu = 4.0 / (1.0 + 3.0 * x_h + 4.0 * x_h * x_e);
                    let f_cold = sh03::cold_fraction(nh, t_eff, mu);
                    if f_cold.is_finite() && x_e.is_finite() {
                        let p = crate::hih2::cell_midplane_pressure_k_cm3(nh, t_eff, 0.0);
                        hi.f_cold[i] = f_cold as f32;
                        hi.f_h2[i] = crate::hih2::f_h2_br06(p) as f32;
                    }
                }
                if self.temp_k[i] > t_cold {
                    self.temp_k[i] = t_cold;
                }
                count += 1;
            }
        }
        self.eeos_hi = hi.map(std::sync::Arc::new);
        self.meta.eeos_reconstructed_cells = count;
        self.meta.eeos_cold_fraction = if self.is_empty() {
            0.0
        } else {
            count as f64 / self.len() as f64
        };
        count
    }

    /// Load a snapshot from disk by inspecting its extension (`.cgs-snap`, `.bin`, `.npz`, `.hdf5`, `.h5`, `.athdf`).
    /// Automatically applies Springel & Hernquist (2003) eEOS cold-phase reconstruction for
    /// SPH/AREPO formats (skipping grid/AMR codes such as RAMSES, Enzo, and Athena++).
    pub fn load_from_path(path: impl AsRef<Path>) -> Result<Self, SnapshotError> {
        let path = path.as_ref();
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        let mut snap = match ext.as_str() {
            "cgs-snap" | "cgs1" | "bin" => return Self::load_cgs1_file(path),
            "npz" => Self::load_npz_file(path)?,
            "hdf5" | "h5" | "athdf" => Self::load_hdf5_via_bridge(path, None)?,
            other => return Err(SnapshotError::UnsupportedExtension(other.to_string())),
        };
        snap.apply_eeos_cold_phase();
        Ok(snap)
    }

    /// Load a built-in instant benchmark preset by name (`demo-cgm`, `demo-icm`, `demo-ism`, `demo-igm`).
    pub fn load_preset(preset: &str, num_cells: Option<usize>) -> Option<Self> {
        let n = num_cells.unwrap_or(100_000);
        let mut snap = match preset.to_ascii_lowercase().as_str() {
            "demo-cgm" | "cgm" => Self::generate_synthetic_cgm(n, 42),
            "demo-icm" | "icm" => Self::generate_synthetic_icm(n, 137),
            "demo-ism" | "ism" => Self::generate_synthetic_ism(n, 2026),
            "demo-igm" | "igm" => Self::generate_synthetic_igm(n, 31415),
            _ => return None,
        };
        snap.apply_eeos_cold_phase();
        Some(snap)
    }

    /// Deterministic FNV-1a 64-bit seed from `(object_id, scale, suite)`.
    pub fn hash_object_seed(object_id: &str, scale: &str, suite: &str) -> u64 {
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        for part in [object_id, ":", scale, ":", suite] {
            for &b in part.as_bytes() {
                h ^= u64::from(b);
                h = h.wrapping_mul(0x0000_0100_0000_01b3);
            }
        }
        h
    }

    /// Generate a distinct, deterministic, physically scaled 3D gas snapshot for any catalog object
    /// (supporting all 945 objects across ISM, CGM, ICM, and IGM scales).
    pub fn generate_for_object(
        object_id: &str,
        scale: Option<&str>,
        suite: Option<&str>,
        box_size_kpc: Option<f64>,
        num_cells: usize,
    ) -> Self {
        let inferred_scale = scale
            .map(|s| s.trim().to_ascii_uppercase())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                let lower = object_id.to_ascii_lowercase();
                if lower.starts_with("ism") {
                    "ISM".to_string()
                } else if lower.starts_with("icm") || lower.contains("cluster") {
                    "ICM".to_string()
                } else if lower.starts_with("igm") || lower.contains("web") {
                    "IGM".to_string()
                } else {
                    "CGM".to_string()
                }
            });
        let suite_str = suite.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("Atlas");
        let seed = Self::hash_object_seed(object_id, &inferred_scale, suite_str);

        let mut snap = match inferred_scale.as_str() {
            "ISM" => Self::generate_synthetic_ism(num_cells, seed),
            "ICM" => Self::generate_synthetic_icm(num_cells, seed),
            "IGM" => Self::generate_synthetic_igm(num_cells, seed),
            _ => Self::generate_synthetic_cgm(num_cells, seed),
        };

        // Deterministic object-specific physical modulations & 3D orientation
        let mut rng = SplitMix64::new(seed ^ 0xA5A5_5A5A_F00D_CAFE);
        let inc = rng.next_f64() * std::f64::consts::PI; // inclination [0, pi]
        let pa = rng.next_f64() * std::f64::consts::TAU; // position angle [0, 2pi]
        let (ci, si) = (inc.cos() as f32, inc.sin() as f32);
        let (cp, sp) = (pa.cos() as f32, pa.sin() as f32);

        let nh_scale = (0.55 + 1.30 * rng.next_f64()) as f32;
        let temp_scale = (0.70 + 0.75 * rng.next_f64()) as f32;
        let z_scale = (0.45 + 1.55 * rng.next_f64()) as f32;
        let vel_scale = (0.75 + 0.60 * rng.next_f64()) as f32;

        let spatial_scale = match box_size_kpc {
            Some(b) if b.is_finite() && b > 0.0 && snap.meta.box_size_kpc > 0.0 => {
                b / snap.meta.box_size_kpc
            }
            _ => 1.0,
        };
        let s_f32 = spatial_scale as f32;

        for i in 0..snap.len() {
            // Rotate position (Rx(inc) then Rz(pa)) and apply physical box scaling
            let x0 = snap.x_kpc[i];
            let y0 = snap.y_kpc[i];
            let z0 = snap.z_kpc[i];
            let y1 = y0 * ci - z0 * si;
            let z1 = y0 * si + z0 * ci;
            snap.x_kpc[i] = (x0 * cp - y1 * sp) * s_f32;
            snap.y_kpc[i] = (x0 * sp + y1 * cp) * s_f32;
            snap.z_kpc[i] = z1 * s_f32;

            // Co-rotate velocity vector and modulate kinematics
            let vx0 = snap.vx_kms[i];
            let vy0 = snap.vy_kms[i];
            let vz0 = snap.vz_kms[i];
            let vy1 = vy0 * ci - vz0 * si;
            let vz1 = vy0 * si + vz0 * ci;
            snap.vx_kms[i] = (vx0 * cp - vy1 * sp) * vel_scale;
            snap.vy_kms[i] = (vx0 * sp + vy1 * cp) * vel_scale;
            snap.vz_kms[i] = vz1 * vel_scale;

            snap.nh_cm3[i] = (snap.nh_cm3[i] * nh_scale).max(1e-10);
            snap.temp_k[i] = (snap.temp_k[i] * temp_scale).clamp(50.0, 1e9);
            snap.metallicity_zsun[i] = (snap.metallicity_zsun[i] * z_scale).clamp(1e-4, 10.0);
            snap.hsml_kpc[i] = (snap.hsml_kpc[i] * s_f32).max(1e-5);
        }

        if snap.has_bfield() {
            let b_scale = nh_scale.sqrt();
            for i in 0..snap.len() {
                let bx0 = snap.bx_ug[i];
                let by0 = snap.by_ug[i];
                let bz0 = snap.bz_ug[i];
                let by1 = by0 * ci - bz0 * si;
                let bz1 = by0 * si + bz0 * ci;
                snap.bx_ug[i] = (bx0 * cp - by1 * sp) * b_scale;
                snap.by_ug[i] = (bx0 * sp + by1 * cp) * b_scale;
                snap.bz_ug[i] = bz1 * b_scale;
            }
        }
        if snap.has_ne() {
            for ne in &mut snap.ne_cm3 {
                *ne = (*ne * nh_scale).max(1e-12);
            }
        }
        if let Some(stars) = &mut snap.stars {
            let has_kin = stars.has_kinematics();
            for i in 0..stars.len() {
                let x0 = stars.x_kpc[i];
                let y0 = stars.y_kpc[i];
                let z0 = stars.z_kpc[i];
                let y1 = y0 * ci - z0 * si;
                let z1 = y0 * si + z0 * ci;
                stars.x_kpc[i] = (x0 * cp - y1 * sp) * s_f32;
                stars.y_kpc[i] = (x0 * sp + y1 * cp) * s_f32;
                stars.z_kpc[i] = z1 * s_f32;
                stars.hsml_kpc[i] = (stars.hsml_kpc[i] * s_f32).max(1e-5);
                if has_kin {
                    let vx0 = stars.vx_kms[i];
                    let vy0 = stars.vy_kms[i];
                    let vz0 = stars.vz_kms[i];
                    let vy1 = vy0 * ci - vz0 * si;
                    let vz1 = vy0 * si + vz0 * ci;
                    stars.vx_kms[i] = (vx0 * cp - vy1 * sp) * vel_scale;
                    stars.vy_kms[i] = (vx0 * sp + vy1 * cp) * vel_scale;
                    stars.vz_kms[i] = vz1 * vel_scale;
                }
            }
        }
        if let Some(bhs) = &mut snap.black_holes {
            for i in 0..bhs.len() {
                let x0 = bhs.x_kpc[i];
                let y0 = bhs.y_kpc[i];
                let z0 = bhs.z_kpc[i];
                let y1 = y0 * ci - z0 * si;
                let z1 = y0 * si + z0 * ci;
                bhs.x_kpc[i] = (x0 * cp - y1 * sp) * s_f32;
                bhs.y_kpc[i] = (x0 * sp + y1 * cp) * s_f32;
                bhs.z_kpc[i] = z1 * s_f32;
            }
        }

        // Rescaled, rotated object halo: not a periodic domain whatever the source preset was.
        snap.meta.periodic = false;
        if let Some(b) = box_size_kpc.filter(|b| b.is_finite() && *b > 0.0) {
            snap.meta.box_size_kpc = b;
            snap.meta.rvir_kpc *= spatial_scale;
        }
        // Record the exact rotated disk frame basis (xhat, yhat, lhat) = R * I_3
        let (ci64, si64) = (inc.cos(), inc.sin());
        let (cp64, sp64) = (pa.cos(), pa.sin());
        snap.meta.xhat = [cp64, sp64, 0.0];
        snap.meta.yhat = [-ci64 * sp64, ci64 * cp64, si64];
        snap.meta.lhat = [si64 * sp64, -si64 * cp64, ci64];
        snap.meta.name = format!("{object_id} ({inferred_scale} / {suite_str})");
        snap.apply_eeos_cold_phase();
        snap
    }

    /// Compute the CGS1 v3 feature-flag bitmask describing which optional blocks are populated.
    pub fn cgs1_v3_flags(&self) -> u32 {
        let mut flags = 0u32;
        if self.has_bfield() {
            flags |= CGS1_FLAG_BFIELD;
        }
        if self.has_ne() {
            flags |= CGS1_FLAG_NE;
        }
        if self.has_sfr() {
            flags |= CGS1_FLAG_SFR;
        }
        if self.has_dust() {
            flags |= CGS1_FLAG_DUST;
        }
        if self.stars.as_ref().is_some_and(StarParticles::has_kinematics) {
            flags |= CGS1_FLAG_STAR_KINEMATICS;
        }
        if self.black_holes.as_ref().is_some_and(|b| !b.is_empty()) {
            flags |= CGS1_FLAG_BLACK_HOLES;
        }
        if self
            .element_abundances
            .as_ref()
            .is_some_and(|e| e.is_valid_for(self.len()))
        {
            flags |= CGS1_FLAG_ELEMENT_ABUNDANCES;
            if self.element_abundances.as_ref().is_some_and(|e| e.h_frac.len() == self.len()) {
                flags |= CGS1_FLAG_H_MASS_FRACTION;
            }
        }
        if self.meta.periodic {
            flags |= CGS1_FLAG_PERIODIC;
        }
        if self.meta.cosmology.is_some() {
            flags |= CGS1_FLAG_COSMOLOGY;
        }
        if self
            .meta
            .vsys_kms
            .is_some_and(|v| v.iter().all(|x| x.is_finite()))
        {
            flags |= CGS1_FLAG_VSYS;
        }
        if self
            .meta
            .file_to_local_basis
            .is_some_and(|b| b.iter().flatten().all(|x| x.is_finite()))
        {
            flags |= CGS1_FLAG_FILE_BASIS;
        }
        if self
            .meta
            .periodic_origin_kpc
            .is_some_and(|o| o.iter().all(|x| x.is_finite()))
        {
            flags |= CGS1_FLAG_PERIODIC_ORIGIN;
        }
        if self
            .meta
            .crop_radius_kpc
            .is_some_and(|r| r.is_finite() && r > 0.0)
        {
            flags |= CGS1_FLAG_CROP_RADIUS;
        }
        if self.meta.gas_kernel.is_some() {
            flags |= CGS1_FLAG_GAS_KERNEL;
        }
        if self.star_ages_assumed() {
            flags |= CGS1_FLAG_STAR_AGES_ASSUMED;
        }
        flags
    }

    /// Serialize snapshot to a `CGS1` v3 byte buffer.
    pub fn to_cgs1_bytes(&self) -> Result<Vec<u8>, SnapshotError> {
        let mut buf = Vec::new();
        self.write_cgs1(&mut buf)?;
        Ok(buf)
    }

    /// Deserialize snapshot from a `CGS1` v1, v2, or v3 byte slice.
    pub fn from_cgs1_bytes(bytes: &[u8], name: String) -> Result<Self, SnapshotError> {
        Self::read_cgs1(std::io::Cursor::new(bytes), name)
    }

    /// Write snapshot in compact pure-Rust `CGS1` v3 binary format (backwards-compatible reader
    /// supports v1, v2, and v3; optional multi-physics blocks consume zero bytes unless populated).
    pub fn write_cgs1<W: Write>(&self, mut w: W) -> Result<(), SnapshotError> {
        let flags = self.cgs1_v3_flags();
        w.write_all(CGS1_MAGIC)?;
        w.write_u32::<LittleEndian>(CGS1_VERSION_LATEST)?;
        w.write_u64::<LittleEndian>(self.len() as u64)?;
        w.write_f64::<LittleEndian>(self.meta.redshift)?;
        w.write_f64::<LittleEndian>(self.meta.box_size_kpc)?;
        w.write_f64::<LittleEndian>(self.meta.center_kpc[0])?;
        w.write_f64::<LittleEndian>(self.meta.center_kpc[1])?;
        w.write_f64::<LittleEndian>(self.meta.center_kpc[2])?;
        w.write_f64::<LittleEndian>(self.meta.rvir_kpc)?;
        w.write_u32::<LittleEndian>(self.meta.format.to_code_id())?;
        w.write_u32::<LittleEndian>(flags)?;

        for arr in [
            &self.x_kpc,
            &self.y_kpc,
            &self.z_kpc,
            &self.vx_kms,
            &self.vy_kms,
            &self.vz_kms,
            &self.nh_cm3,
            &self.temp_k,
            &self.metallicity_zsun,
            &self.hsml_kpc,
            &self.mass_msun,
            &self.x_hi,
        ] {
            for &val in arr {
                w.write_f32::<LittleEndian>(val)?;
            }
        }

        // Optional CGS1 v3 gas multi-physics blocks (only written when flag bits are set)
        if flags & CGS1_FLAG_BFIELD != 0 {
            for arr in [&self.bx_ug, &self.by_ug, &self.bz_ug] {
                for &val in arr {
                    w.write_f32::<LittleEndian>(val)?;
                }
            }
        }
        if flags & CGS1_FLAG_NE != 0 {
            for &val in &self.ne_cm3 {
                w.write_f32::<LittleEndian>(val)?;
            }
        }
        if flags & CGS1_FLAG_SFR != 0 {
            for &val in &self.sfr_msun_yr {
                w.write_f32::<LittleEndian>(val)?;
            }
        }
        if flags & CGS1_FLAG_DUST != 0 {
            for &val in &self.dust_msun {
                w.write_f32::<LittleEndian>(val)?;
            }
        }
        if flags & CGS1_FLAG_ELEMENT_ABUNDANCES != 0 {
            if let Some(el) = &self.element_abundances {
                for arr in [
                    &el.c_frac,
                    &el.n_frac,
                    &el.o_frac,
                    &el.ne_frac,
                    &el.mg_frac,
                    &el.si_frac,
                    &el.fe_frac,
                ] {
                    for &val in arr {
                        w.write_f32::<LittleEndian>(val)?;
                    }
                }
                if flags & CGS1_FLAG_H_MASS_FRACTION != 0 {
                    for &val in &el.h_frac {
                        w.write_f32::<LittleEndian>(val)?;
                    }
                }
            }
        }

        // Disk frame + optional PartType4 star particles (v2+ trailer, extended in v3)
        for v in self.meta.xhat.iter().chain(&self.meta.yhat).chain(&self.meta.lhat) {
            w.write_f64::<LittleEndian>(*v)?;
        }
        if let Some(stars) = &self.stars {
            w.write_u64::<LittleEndian>(stars.len() as u64)?;
            for arr in [
                &stars.x_kpc,
                &stars.y_kpc,
                &stars.z_kpc,
                &stars.hsml_kpc,
                &stars.lum_g,
                &stars.lum_r,
                &stars.lum_i,
            ] {
                for &val in arr {
                    w.write_f32::<LittleEndian>(val)?;
                }
            }
            if !stars.is_empty() && (flags & CGS1_FLAG_STAR_KINEMATICS != 0) {
                for arr in [
                    &stars.vx_kms,
                    &stars.vy_kms,
                    &stars.vz_kms,
                    &stars.mass_msun,
                    &stars.age_gyr,
                    &stars.metallicity_zsun,
                ] {
                    for &val in arr {
                        w.write_f32::<LittleEndian>(val)?;
                    }
                }
            }
        } else {
            w.write_u64::<LittleEndian>(0)?;
        }

        // Optional PartType5 SMBH block (v3)
        if flags & CGS1_FLAG_BLACK_HOLES != 0 {
            if let Some(bhs) = &self.black_holes {
                w.write_u64::<LittleEndian>(bhs.len() as u64)?;
                for arr in [
                    &bhs.x_kpc,
                    &bhs.y_kpc,
                    &bhs.z_kpc,
                    &bhs.vx_kms,
                    &bhs.vy_kms,
                    &bhs.vz_kms,
                    &bhs.mass_msun,
                    &bhs.mdot_msun_yr,
                    &bhs.cum_egy_therm,
                    &bhs.cum_egy_kin,
                    &bhs.eddington_ratio,
                ] {
                    for &val in arr {
                        w.write_f32::<LittleEndian>(val)?;
                    }
                }
            } else {
                w.write_u64::<LittleEndian>(0)?;
            }
        }

        // Optional CGS1 v4 metadata trailers (backwards-compatible via header flag bits 9..11)
        if flags & CGS1_FLAG_COSMOLOGY != 0 {
            if let Some(c) = self.meta.cosmology {
                w.write_f64::<LittleEndian>(c.h0_kms_mpc)?;
                w.write_f64::<LittleEndian>(c.omega_m)?;
                w.write_f64::<LittleEndian>(c.omega_l)?;
            }
        }
        if flags & CGS1_FLAG_VSYS != 0 {
            if let Some(v) = self.meta.vsys_kms {
                for x in v {
                    w.write_f64::<LittleEndian>(x)?;
                }
            }
        }
        if flags & CGS1_FLAG_FILE_BASIS != 0 {
            if let Some(basis) = self.meta.file_to_local_basis {
                for row in basis {
                    for x in row {
                        w.write_f64::<LittleEndian>(x)?;
                    }
                }
            }
        }
        if flags & CGS1_FLAG_PERIODIC_ORIGIN != 0 {
            if let Some(origin) = self.meta.periodic_origin_kpc {
                for x in origin {
                    w.write_f64::<LittleEndian>(x)?;
                }
            }
        }
        if flags & CGS1_FLAG_CROP_RADIUS != 0 {
            if let Some(r) = self.meta.crop_radius_kpc {
                w.write_f64::<LittleEndian>(r)?;
            }
        }
        if let Some(k) = &self.meta.gas_kernel {
            let json = serde_json::to_vec(k).map_err(|e| SnapshotError::InvalidFormat(e.to_string()))?;
            w.write_u32::<LittleEndian>(json.len() as u32)?;
            w.write_all(&json)?;
        }
        Ok(())
    }

    /// Read a snapshot from a `CGS1` stream as stored; see [`Self::load_cgs1_file`] for the state calculations use.
    pub fn read_cgs1<R: Read>(mut r: R, name: String) -> Result<Self, SnapshotError> {
        let mut magic = [0u8; 4];
        r.read_exact(&mut magic)?;
        if &magic != CGS1_MAGIC {
            return Err(SnapshotError::InvalidFormat(format!(
                "expected magic CGS1, got {:?}",
                magic
            )));
        }
        let version = r.read_u32::<LittleEndian>()?;
        if !(1..=4).contains(&version) {
            return Err(SnapshotError::InvalidFormat(format!(
                "unsupported CGS1 version {version}"
            )));
        }
        let num_cells_u64 = r.read_u64::<LittleEndian>()?;
        if num_cells_u64 > MAX_CGS1_CELLS as u64 {
            return Err(SnapshotError::InvalidFormat(format!(
                "CGS1 num_cells {num_cells_u64} exceeds maximum allowed ({MAX_CGS1_CELLS})"
            )));
        }
        let num_cells = num_cells_u64 as usize;
        let redshift = r.read_f64::<LittleEndian>()?;
        let box_size_kpc = r.read_f64::<LittleEndian>()?;
        let cx = r.read_f64::<LittleEndian>()?;
        let cy = r.read_f64::<LittleEndian>()?;
        let cz = r.read_f64::<LittleEndian>()?;
        let rvir_kpc = r.read_f64::<LittleEndian>()?;
        if !redshift.is_finite()
            || !box_size_kpc.is_finite()
            || !cx.is_finite()
            || !cy.is_finite()
            || !cz.is_finite()
            || !rvir_kpc.is_finite()
        {
            return Err(SnapshotError::InvalidFormat(
                "CGS1 header contains non-finite f64 field".to_string(),
            ));
        }
        let code_id = r.read_u32::<LittleEndian>()?;
        let flags = if version >= 3 {
            r.read_u32::<LittleEndian>()?
        } else {
            0u32
        };

        let mut sanitized_counts = BTreeMap::<String, usize>::new();

        // Fused decode + sanitize in 64 KiB L1-resident chunks, eliminating a second full-RAM
        // pass over all particle arrays while recording per-field replacement counts in `meta`.
        let mut read_vec = |reader: &mut R,
                            n: usize,
                            field: &'static str,
                            rule: SanitizeRule|
         -> Result<Vec<f32>, SnapshotError> {
            let _total_bytes = n.checked_mul(4).ok_or_else(|| {
                SnapshotError::InvalidFormat(format!("CGS1 vector length overflow: {n}"))
            })?;
            const CHUNK_ELEMS: usize = 16_384; // 64 KiB
            let mut out = Vec::with_capacity(n.min(65_536));
            let mut buf = vec![0u8; n.min(CHUNK_ELEMS) * 4];
            let mut remaining = n;
            let mut replaced = 0usize;
            while remaining > 0 {
                let take = remaining.min(CHUNK_ELEMS);
                let byte_len = take * 4;
                reader.read_exact(&mut buf[..byte_len])?;
                for chunk in buf[..byte_len].as_chunks::<4>().0 {
                    let (v, changed) = rule.apply_one(f32::from_le_bytes(*chunk));
                    out.push(v);
                    replaced += usize::from(changed);
                }
                remaining -= take;
            }
            if replaced > 0 {
                sanitized_counts.insert(field.to_string(), replaced);
            }
            Ok(out)
        };

        use SanitizeRule::{Finite, NonNeg, Positive, Unit};

        let x_kpc = read_vec(&mut r, num_cells, "x_kpc", Finite)?;
        let y_kpc = read_vec(&mut r, num_cells, "y_kpc", Finite)?;
        let z_kpc = read_vec(&mut r, num_cells, "z_kpc", Finite)?;
        let vx_kms = read_vec(&mut r, num_cells, "vx_kms", Finite)?;
        let vy_kms = read_vec(&mut r, num_cells, "vy_kms", Finite)?;
        let vz_kms = read_vec(&mut r, num_cells, "vz_kms", Finite)?;
        let nh_cm3 = read_vec(&mut r, num_cells, "nh_cm3", Positive(1.0e-12))?;
        let temp_k = read_vec(&mut r, num_cells, "temp_k", Positive(1.0e4))?;
        let metallicity_zsun = read_vec(&mut r, num_cells, "metallicity_zsun", NonNeg)?;
        let hsml_kpc = read_vec(&mut r, num_cells, "hsml_kpc", Positive(1.0e-3))?;
        let mass_msun = read_vec(&mut r, num_cells, "mass_msun", Positive(1.0))?;
        let x_hi = read_vec(&mut r, num_cells, "x_hi", Unit)?;

        let (bx_ug, by_ug, bz_ug) = if version >= 3 && (flags & CGS1_FLAG_BFIELD != 0) {
            (
                read_vec(&mut r, num_cells, "bx_ug", Finite)?,
                read_vec(&mut r, num_cells, "by_ug", Finite)?,
                read_vec(&mut r, num_cells, "bz_ug", Finite)?,
            )
        } else {
            (Vec::new(), Vec::new(), Vec::new())
        };
        let ne_cm3 = if version >= 3 && (flags & CGS1_FLAG_NE != 0) {
            read_vec(&mut r, num_cells, "ne_cm3", NonNeg)?
        } else {
            Vec::new()
        };
        let sfr_msun_yr = if version >= 3 && (flags & CGS1_FLAG_SFR != 0) {
            read_vec(&mut r, num_cells, "sfr_msun_yr", NonNeg)?
        } else {
            Vec::new()
        };
        let dust_msun = if version >= 3 && (flags & CGS1_FLAG_DUST != 0) {
            read_vec(&mut r, num_cells, "dust_msun", NonNeg)?
        } else {
            Vec::new()
        };
        let element_abundances =
            if version >= 4 && (flags & CGS1_FLAG_ELEMENT_ABUNDANCES != 0) {
                Some(ElementAbundances {
                    c_frac: read_vec(&mut r, num_cells, "element_abundances.c_frac", Unit)?,
                    n_frac: read_vec(&mut r, num_cells, "element_abundances.n_frac", Unit)?,
                    o_frac: read_vec(&mut r, num_cells, "element_abundances.o_frac", Unit)?,
                    ne_frac: read_vec(&mut r, num_cells, "element_abundances.ne_frac", Unit)?,
                    mg_frac: read_vec(&mut r, num_cells, "element_abundances.mg_frac", Unit)?,
                    si_frac: read_vec(&mut r, num_cells, "element_abundances.si_frac", Unit)?,
                    fe_frac: read_vec(&mut r, num_cells, "element_abundances.fe_frac", Unit)?,
                    h_frac: if flags & CGS1_FLAG_H_MASS_FRACTION != 0 {
                        read_vec(&mut r, num_cells, "element_abundances.h_frac", Unit)?
                    } else {
                        Vec::new()
                    },
                })
            } else {
                None
            };

        let (xhat, yhat, lhat, stars) = if version >= 2 {
            let xh = [
                r.read_f64::<LittleEndian>()?,
                r.read_f64::<LittleEndian>()?,
                r.read_f64::<LittleEndian>()?,
            ];
            let yh = [
                r.read_f64::<LittleEndian>()?,
                r.read_f64::<LittleEndian>()?,
                r.read_f64::<LittleEndian>()?,
            ];
            let lh = [
                r.read_f64::<LittleEndian>()?,
                r.read_f64::<LittleEndian>()?,
                r.read_f64::<LittleEndian>()?,
            ];
            if !xh.iter().all(|v| v.is_finite())
                || !yh.iter().all(|v| v.is_finite())
                || !lh.iter().all(|v| v.is_finite())
            {
                return Err(SnapshotError::InvalidFormat(
                    "CGS1 orientation basis contains non-finite f64 field".to_string(),
                ));
            }
            let num_stars_u64 = r.read_u64::<LittleEndian>()?;
            if num_stars_u64 > MAX_CGS1_STARS as u64 {
                return Err(SnapshotError::InvalidFormat(format!(
                    "CGS1 num_stars {num_stars_u64} exceeds maximum allowed ({MAX_CGS1_STARS})"
                )));
            }
            let num_stars = num_stars_u64 as usize;
            let stars_opt = if num_stars > 0 {
                let sx = read_vec(&mut r, num_stars, "stars.x_kpc", Finite)?;
                let sy = read_vec(&mut r, num_stars, "stars.y_kpc", Finite)?;
                let sz = read_vec(&mut r, num_stars, "stars.z_kpc", Finite)?;
                let sh = read_vec(&mut r, num_stars, "stars.hsml_kpc", Positive(1.0e-3))?;
                let slg = read_vec(&mut r, num_stars, "stars.lum_g", NonNeg)?;
                let slr = read_vec(&mut r, num_stars, "stars.lum_r", NonNeg)?;
                let sli = read_vec(&mut r, num_stars, "stars.lum_i", NonNeg)?;
                let (svx, svy, svz, smass, sage, smet) =
                    if version >= 3 && (flags & CGS1_FLAG_STAR_KINEMATICS != 0) {
                        (
                            read_vec(&mut r, num_stars, "stars.vx_kms", Finite)?,
                            read_vec(&mut r, num_stars, "stars.vy_kms", Finite)?,
                            read_vec(&mut r, num_stars, "stars.vz_kms", Finite)?,
                            read_vec(&mut r, num_stars, "stars.mass_msun", NonNeg)?,
                            read_vec(&mut r, num_stars, "stars.age_gyr", NonNeg)?,
                            read_vec(&mut r, num_stars, "stars.metallicity_zsun", NonNeg)?,
                        )
                    } else {
                        (
                            Vec::new(),
                            Vec::new(),
                            Vec::new(),
                            Vec::new(),
                            Vec::new(),
                            Vec::new(),
                        )
                    };
                Some(StarParticles {
                    x_kpc: sx,
                    y_kpc: sy,
                    z_kpc: sz,
                    hsml_kpc: sh,
                    lum_g: slg,
                    lum_r: slr,
                    lum_i: sli,
                    vx_kms: svx,
                    vy_kms: svy,
                    vz_kms: svz,
                    mass_msun: smass,
                    age_gyr: sage,
                    metallicity_zsun: smet,
                })
            } else {
                None
            };
            (xh, yh, lh, stars_opt)
        } else {
            (default_xhat(), default_yhat(), default_lhat(), None)
        };

        let black_holes = if version >= 3 && (flags & CGS1_FLAG_BLACK_HOLES != 0) {
            let num_bh_u64 = r.read_u64::<LittleEndian>()?;
            if num_bh_u64 > MAX_CGS1_BHS as u64 {
                return Err(SnapshotError::InvalidFormat(format!(
                    "CGS1 num_bh {num_bh_u64} exceeds maximum allowed ({MAX_CGS1_BHS})"
                )));
            }
            let num_bh = num_bh_u64 as usize;
            if num_bh > 0 {
                Some(BlackHoleParticles {
                    x_kpc: read_vec(&mut r, num_bh, "black_holes.x_kpc", Finite)?,
                    y_kpc: read_vec(&mut r, num_bh, "black_holes.y_kpc", Finite)?,
                    z_kpc: read_vec(&mut r, num_bh, "black_holes.z_kpc", Finite)?,
                    vx_kms: read_vec(&mut r, num_bh, "black_holes.vx_kms", Finite)?,
                    vy_kms: read_vec(&mut r, num_bh, "black_holes.vy_kms", Finite)?,
                    vz_kms: read_vec(&mut r, num_bh, "black_holes.vz_kms", Finite)?,
                    mass_msun: read_vec(&mut r, num_bh, "black_holes.mass_msun", NonNeg)?,
                    mdot_msun_yr: read_vec(&mut r, num_bh, "black_holes.mdot_msun_yr", NonNeg)?,
                    cum_egy_therm: read_vec(&mut r, num_bh, "black_holes.cum_egy_therm", NonNeg)?,
                    cum_egy_kin: read_vec(&mut r, num_bh, "black_holes.cum_egy_kin", NonNeg)?,
                    eddington_ratio: read_vec(
                        &mut r,
                        num_bh,
                        "black_holes.eddington_ratio",
                        NonNeg,
                    )?,
                })
            } else {
                None
            }
        } else {
            None
        };

        let periodic = version >= 4 && (flags & CGS1_FLAG_PERIODIC != 0);
        let cosmology = if version >= 4 && (flags & CGS1_FLAG_COSMOLOGY != 0) {
            let h0 = r.read_f64::<LittleEndian>()?;
            let om = r.read_f64::<LittleEndian>()?;
            let ol = r.read_f64::<LittleEndian>()?;
            crate::cosmology::FlatLcdmCosmology::from_h0_om_ol(h0, om, ol)
        } else {
            None
        };
        let vsys_kms = if version >= 4 && (flags & CGS1_FLAG_VSYS != 0) {
            let vx = r.read_f64::<LittleEndian>()?;
            let vy = r.read_f64::<LittleEndian>()?;
            let vz = r.read_f64::<LittleEndian>()?;
            if vx.is_finite() && vy.is_finite() && vz.is_finite() {
                Some([vx, vy, vz])
            } else {
                None
            }
        } else {
            None
        };
        let file_to_local_basis = if version >= 4 && (flags & CGS1_FLAG_FILE_BASIS != 0) {
            let mut b = [[0.0_f64; 3]; 3];
            for row in &mut b {
                for x in row.iter_mut() {
                    *x = r.read_f64::<LittleEndian>()?;
                }
            }
            if b.iter().flatten().all(|x| x.is_finite()) {
                Some(b)
            } else {
                None
            }
        } else {
            None
        };

        let periodic_origin_kpc = if version >= 4 && (flags & CGS1_FLAG_PERIODIC_ORIGIN != 0) {
            let ox = r.read_f64::<LittleEndian>()?;
            let oy = r.read_f64::<LittleEndian>()?;
            let oz = r.read_f64::<LittleEndian>()?;
            if ox.is_finite() && oy.is_finite() && oz.is_finite() {
                Some([ox, oy, oz])
            } else {
                None
            }
        } else {
            None
        };
        let crop_radius_kpc = if version >= 4 && (flags & CGS1_FLAG_CROP_RADIUS != 0) {
            let cr = r.read_f64::<LittleEndian>()?;
            if cr.is_finite() && cr > 0.0 {
                Some(cr)
            } else {
                None
            }
        } else {
            None
        };

        if version >= 4 && (flags & CGS1_FLAG_STAR_AGES_ASSUMED != 0) {
            let n = stars.as_ref().map_or(0, StarParticles::len);
            sanitized_counts.insert("stars.age_gyr".to_string(), n);
        }

        let gas_kernel = if version >= 4 && (flags & CGS1_FLAG_GAS_KERNEL != 0) {
            let len = r.read_u32::<LittleEndian>()?;
            if len > MAX_GAS_KERNEL_JSON {
                return Err(SnapshotError::InvalidFormat(format!("CGS1 kernel record of {len} bytes")));
            }
            let mut json = vec![0u8; len as usize];
            r.read_exact(&mut json)?;
            Some(serde_json::from_slice(&json).map_err(|e| {
                SnapshotError::InvalidFormat(format!("CGS1 kernel record: {e}"))
            })?)
        } else {
            None
        };

        let snap = Self {
            meta: SnapshotMeta {
                gas_kernel,
                sf_gas: None,
                periodic,
                periodic_origin_kpc,
                crop_radius_kpc,
                name,
                format: SimFormat::from_code_id(code_id),
                num_cells,
                redshift,
                box_size_kpc,
                center_kpc: [cx, cy, cz],
                rvir_kpc,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat,
                yhat,
                lhat,
                cosmology,
                vsys_kms,
                file_to_local_basis,
                sanitized_counts,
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
        Ok(snap)
    }

    /// Sanitize all particle arrays in place so non-finite (`NaN`/`Inf`) or physically
    /// invalid (non-positive density/temperature/smoothing-length/mass) entries cannot
    /// poison downstream SVO, voxelization, or bounding-box kernels.
    ///
    /// Per-field replacement counts are recorded in `self.meta.sanitized_counts`
    /// (CONTRIBUTING invariant 5).
    pub fn sanitize_particles(&mut self) {
        use rayon::prelude::*;
        use SanitizeRule::{Finite, NonNeg, Positive, Unit};

        // One task per array in a single fork-join: each element is fixed independently, so the
        // result is bit-identical to the serial pass whatever the thread count.
        let mut jobs: Vec<(&'static str, &mut [f32], SanitizeRule)> = vec![
            ("x_kpc", &mut self.x_kpc, Finite),
            ("y_kpc", &mut self.y_kpc, Finite),
            ("z_kpc", &mut self.z_kpc, Finite),
            ("vx_kms", &mut self.vx_kms, Finite),
            ("vy_kms", &mut self.vy_kms, Finite),
            ("vz_kms", &mut self.vz_kms, Finite),
            ("nh_cm3", &mut self.nh_cm3, Positive(1.0e-12)),
            ("temp_k", &mut self.temp_k, Positive(1.0e4)),
            ("metallicity_zsun", &mut self.metallicity_zsun, NonNeg),
            ("hsml_kpc", &mut self.hsml_kpc, Positive(1.0e-3)),
            ("mass_msun", &mut self.mass_msun, Positive(1.0)),
            ("x_hi", &mut self.x_hi, Unit),
            ("bx_ug", &mut self.bx_ug, Finite),
            ("by_ug", &mut self.by_ug, Finite),
            ("bz_ug", &mut self.bz_ug, Finite),
            ("ne_cm3", &mut self.ne_cm3, NonNeg),
            ("sfr_msun_yr", &mut self.sfr_msun_yr, NonNeg),
            ("dust_msun", &mut self.dust_msun, NonNeg),
        ];
        if let Some(stars) = &mut self.stars {
            jobs.extend([
                ("stars.x_kpc", &mut stars.x_kpc[..], Finite),
                ("stars.y_kpc", &mut stars.y_kpc, Finite),
                ("stars.z_kpc", &mut stars.z_kpc, Finite),
                ("stars.hsml_kpc", &mut stars.hsml_kpc, Positive(1.0e-3)),
                ("stars.lum_g", &mut stars.lum_g, NonNeg),
                ("stars.lum_r", &mut stars.lum_r, NonNeg),
                ("stars.lum_i", &mut stars.lum_i, NonNeg),
                ("stars.vx_kms", &mut stars.vx_kms, Finite),
                ("stars.vy_kms", &mut stars.vy_kms, Finite),
                ("stars.vz_kms", &mut stars.vz_kms, Finite),
                ("stars.mass_msun", &mut stars.mass_msun, NonNeg),
                ("stars.age_gyr", &mut stars.age_gyr, NonNeg),
                ("stars.metallicity_zsun", &mut stars.metallicity_zsun, NonNeg),
            ]);
        }
        if let Some(bhs) = &mut self.black_holes {
            jobs.extend([
                ("black_holes.x_kpc", &mut bhs.x_kpc[..], Finite),
                ("black_holes.y_kpc", &mut bhs.y_kpc, Finite),
                ("black_holes.z_kpc", &mut bhs.z_kpc, Finite),
                ("black_holes.vx_kms", &mut bhs.vx_kms, Finite),
                ("black_holes.vy_kms", &mut bhs.vy_kms, Finite),
                ("black_holes.vz_kms", &mut bhs.vz_kms, Finite),
                ("black_holes.mass_msun", &mut bhs.mass_msun, NonNeg),
                ("black_holes.mdot_msun_yr", &mut bhs.mdot_msun_yr, NonNeg),
                ("black_holes.cum_egy_therm", &mut bhs.cum_egy_therm, NonNeg),
                ("black_holes.cum_egy_kin", &mut bhs.cum_egy_kin, NonNeg),
                (
                    "black_holes.eddington_ratio",
                    &mut bhs.eddington_ratio,
                    NonNeg,
                ),
            ]);
        }
        if let Some(el) = &mut self.element_abundances {
            jobs.extend([
                ("element_abundances.c_frac", &mut el.c_frac[..], Unit),
                ("element_abundances.n_frac", &mut el.n_frac, Unit),
                ("element_abundances.o_frac", &mut el.o_frac, Unit),
                ("element_abundances.ne_frac", &mut el.ne_frac, Unit),
                ("element_abundances.mg_frac", &mut el.mg_frac, Unit),
                ("element_abundances.si_frac", &mut el.si_frac, Unit),
                ("element_abundances.fe_frac", &mut el.fe_frac, Unit),
                ("element_abundances.h_frac", &mut el.h_frac, Unit),
            ]);
        }
        let counts: Vec<(&'static str, usize)> = jobs
            .into_par_iter()
            .filter_map(|(name, slice, rule)| {
                let replaced = rule.apply_slice(slice);
                (replaced > 0).then_some((name, replaced))
            })
            .collect();
        for (name, count) in counts {
            *self
                .meta
                .sanitized_counts
                .entry(name.to_string())
                .or_insert(0) += count;
        }
    }

    /// Sanitize only `element_abundances` mass fractions into `[0, 1]` and record replacement counts.
    pub fn sanitize_element_abundances(&mut self) {
        let Some(el) = &mut self.element_abundances else {
            return;
        };
        let rule = SanitizeRule::Unit;
        for (name, slice) in [
            ("element_abundances.c_frac", &mut el.c_frac[..]),
            ("element_abundances.n_frac", &mut el.n_frac[..]),
            ("element_abundances.o_frac", &mut el.o_frac[..]),
            ("element_abundances.ne_frac", &mut el.ne_frac[..]),
            ("element_abundances.mg_frac", &mut el.mg_frac[..]),
            ("element_abundances.si_frac", &mut el.si_frac[..]),
            ("element_abundances.fe_frac", &mut el.fe_frac[..]),
            ("element_abundances.h_frac", &mut el.h_frac[..]),
        ] {
            let replaced = rule.apply_slice(slice);
            if replaced > 0 {
                *self
                    .meta
                    .sanitized_counts
                    .entry(name.to_string())
                    .or_insert(0) += replaced;
            }
        }
    }

    /// Read only header + seek-indexed star/BH/cosmology counts from a `CGS1` v1–v4 file
    /// without allocating or decoding bulk particle arrays.
    pub fn inspect_cgs1_header(path: &Path) -> Result<Cgs1HeaderSummary, SnapshotError> {
        let file = File::open(path)?;
        let mut r = BufReader::new(file);
        let mut magic = [0u8; 4];
        r.read_exact(&mut magic)?;
        if &magic != CGS1_MAGIC {
            return Err(SnapshotError::InvalidFormat(format!(
                "expected magic CGS1, got {:?}",
                magic
            )));
        }
        let version = r.read_u32::<LittleEndian>()?;
        if !(1..=4).contains(&version) {
            return Err(SnapshotError::InvalidFormat(format!(
                "unsupported CGS1 version {version}"
            )));
        }
        let num_cells = r.read_u64::<LittleEndian>()?;
        if num_cells > MAX_CGS1_CELLS as u64 {
            return Err(SnapshotError::InvalidFormat(format!(
                "CGS1 num_cells {num_cells} exceeds maximum allowed ({MAX_CGS1_CELLS})"
            )));
        }
        let redshift = r.read_f64::<LittleEndian>()?;
        let box_size_kpc = r.read_f64::<LittleEndian>()?;
        let cx = r.read_f64::<LittleEndian>()?;
        let cy = r.read_f64::<LittleEndian>()?;
        let cz = r.read_f64::<LittleEndian>()?;
        let rvir_kpc = r.read_f64::<LittleEndian>()?;
        if !redshift.is_finite()
            || !box_size_kpc.is_finite()
            || !cx.is_finite()
            || !cy.is_finite()
            || !cz.is_finite()
            || !rvir_kpc.is_finite()
        {
            return Err(SnapshotError::InvalidFormat(
                "CGS1 header contains non-finite f64 field".to_string(),
            ));
        }
        let code_id = r.read_u32::<LittleEndian>()?;
        let flags = if version >= 3 {
            r.read_u32::<LittleEndian>()?
        } else {
            0u32
        };

        let mut num_stars = 0u64;
        let mut num_bh = 0u64;
        let mut cosmology = None;

        if version >= 2 {
            let mut gas_arrays = 12u64;
            if version >= 3 {
                if flags & CGS1_FLAG_BFIELD != 0 {
                    gas_arrays += 3;
                }
                if flags & CGS1_FLAG_NE != 0 {
                    gas_arrays += 1;
                }
                if flags & CGS1_FLAG_SFR != 0 {
                    gas_arrays += 1;
                }
                if flags & CGS1_FLAG_DUST != 0 {
                    gas_arrays += 1;
                }
                if version >= 4 && (flags & CGS1_FLAG_ELEMENT_ABUNDANCES != 0) {
                    gas_arrays += 7;
                    if flags & CGS1_FLAG_H_MASS_FRACTION != 0 {
                        gas_arrays += 1;
                    }
                }
            }
            let skip_gas_and_basis = num_cells
                .checked_mul(gas_arrays * 4)
                .and_then(|b| b.checked_add(9 * 8))
                .and_then(|b| i64::try_from(b).ok())
                .ok_or_else(|| {
                    SnapshotError::InvalidFormat("CGS1 gas payload offset overflow".to_string())
                })?;
            r.seek(SeekFrom::Current(skip_gas_and_basis))?;

            num_stars = r.read_u64::<LittleEndian>()?;
            if num_stars > MAX_CGS1_STARS as u64 {
                return Err(SnapshotError::InvalidFormat(format!(
                    "CGS1 num_stars {num_stars} exceeds maximum allowed ({MAX_CGS1_STARS})"
                )));
            }

            let need_bh = version >= 3 && (flags & CGS1_FLAG_BLACK_HOLES != 0);
            let need_cosmo = version >= 4 && (flags & CGS1_FLAG_COSMOLOGY != 0);
            if need_bh || need_cosmo {
                let star_arrays = if version >= 3 && (flags & CGS1_FLAG_STAR_KINEMATICS != 0) {
                    13u64
                } else {
                    7u64
                };
                let skip_stars = num_stars
                    .checked_mul(star_arrays * 4)
                    .and_then(|b| i64::try_from(b).ok())
                    .ok_or_else(|| {
                        SnapshotError::InvalidFormat("CGS1 star payload offset overflow".to_string())
                    })?;
                if skip_stars > 0 {
                    r.seek(SeekFrom::Current(skip_stars))?;
                }
                if need_bh {
                    num_bh = r.read_u64::<LittleEndian>()?;
                    if num_bh > MAX_CGS1_BHS as u64 {
                        return Err(SnapshotError::InvalidFormat(format!(
                            "CGS1 num_bh {num_bh} exceeds maximum allowed ({MAX_CGS1_BHS})"
                        )));
                    }
                    if need_cosmo && num_bh > 0 {
                        let skip_bh = num_bh
                            .checked_mul(11 * 4)
                            .and_then(|b| i64::try_from(b).ok())
                            .ok_or_else(|| {
                                SnapshotError::InvalidFormat(
                                    "CGS1 BH payload offset overflow".to_string(),
                                )
                            })?;
                        r.seek(SeekFrom::Current(skip_bh))?;
                    }
                }
                if need_cosmo {
                    let h0 = r.read_f64::<LittleEndian>()?;
                    let om = r.read_f64::<LittleEndian>()?;
                    let ol = r.read_f64::<LittleEndian>()?;
                    cosmology = crate::cosmology::FlatLcdmCosmology::from_h0_om_ol(h0, om, ol);
                }
            }
        }

        Ok(Cgs1HeaderSummary {
            version,
            num_cells,
            redshift,
            box_size_kpc,
            center_kpc: [cx, cy, cz],
            rvir_kpc,
            format: SimFormat::from_code_id(code_id),
            flags,
            num_stars,
            num_bh,
            cosmology,
        })
    }

    /// Load a CGS1 file in the gas state every calculation uses: decoded, then
    /// [`Self::apply_eeos_cold_phase`].
    pub fn load_cgs1_file(path: &Path) -> Result<Self, SnapshotError> {
        Self::load_cgs1_file_with(path, None)
    }

    /// [`Self::load_cgs1_file`] for a file whose dataset states its star-forming gas model.
    pub fn load_cgs1_file_with(path: &Path, sf_gas: Option<SfGasRecord>) -> Result<Self, SnapshotError> {
        let mut snap = Self::load_cgs1_file_as_stored(path)?;
        snap.meta.sf_gas = sf_gas;
        snap.apply_eeos_cold_phase();
        Ok(snap)
    }

    /// The cells exactly as stored, star-forming gas still at its effective temperature. Only for
    /// writers of new files and for callers that select cells first and apply the rule afterwards.
    pub fn load_cgs1_file_as_stored(path: &Path) -> Result<Self, SnapshotError> {
        let file = File::open(path)?;
        let reader = BufReader::new(file);
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("snapshot.cgs-snap")
            .to_string();
        Self::read_cgs1(reader, name)
    }

    /// Pure-Rust `.npz` reader supporting standard astrophysical array names.
    pub fn load_npz_file(path: &Path) -> Result<Self, SnapshotError> {
        Self::load_npz_file_with_limits(path, MAX_NPZ_ENTRY_BYTES, MAX_CGS1_CELLS, &mut Vec::new())
    }

    /// [`Self::load_npz_file`] plus one message per column that was missing and got a stated
    /// assumption (velocity, metallicity). A file without density, temperature, size or mass is refused.
    pub fn load_npz_file_reporting(path: &Path) -> Result<(Self, Vec<String>), SnapshotError> {
        let mut defaulted = Vec::new();
        let snap =
            Self::load_npz_file_with_limits(path, MAX_NPZ_ENTRY_BYTES, MAX_CGS1_CELLS, &mut defaulted)?;
        Ok((snap, defaulted))
    }

    fn load_npz_file_with_limits(
        path: &Path,
        max_entry_bytes: u64,
        max_cells: usize,
        defaulted: &mut Vec<String>,
    ) -> Result<Self, SnapshotError> {
        let file = File::open(path)?;
        let mut archive = zip::ZipArchive::new(file)?;

        let mut read_npy = |names: &[&str]| -> Result<Option<ParsedNpyArray>, SnapshotError> {
            for &candidate in names {
                let key = if candidate.ends_with(".npy") {
                    candidate.to_string()
                } else {
                    format!("{candidate}.npy")
                };
                if let Ok(entry) = archive.by_name(&key) {
                    if entry.size() > max_entry_bytes {
                        return Err(SnapshotError::InvalidFormat(format!(
                            "NPZ entry '{key}' declared size ({} bytes) exceeds maximum allowed ({max_entry_bytes} bytes)",
                            entry.size()
                        )));
                    }
                    let mut buf = Vec::new();
                    let limit = max_entry_bytes.saturating_add(1);
                    entry.take(limit).read_to_end(&mut buf)?;
                    if (buf.len() as u64) > max_entry_bytes {
                        return Err(SnapshotError::InvalidFormat(format!(
                            "NPZ entry '{key}' decompressed size exceeds maximum allowed ({max_entry_bytes} bytes)"
                        )));
                    }
                    let vals = parse_npy_array(&buf)?;
                    return Ok(Some(vals));
                }
            }
            Ok(None)
        };

        let (x_kpc, y_kpc, z_kpc) = if let (Some(x), Some(y), Some(z)) = (
            read_npy(&["x_kpc", "x"])?,
            read_npy(&["y_kpc", "y"])?,
            read_npy(&["z_kpc", "z"])?,
        ) {
            let nx = ensure_1d_npy_shape(&x, "x_kpc")?;
            let ny = ensure_1d_npy_shape(&y, "y_kpc")?;
            let nz = ensure_1d_npy_shape(&z, "z_kpc")?;
            if ny != nx || nz != nx {
                return Err(SnapshotError::InvalidFormat(format!(
                    "NPZ coordinate column lengths mismatch: x={nx}, y={ny}, z={nz}"
                )));
            }
            (x.data, y.data, z.data)
        } else if let Some(coords) = read_npy(&["Coordinates", "pos", "positions"])? {
            split_vec3_npy(&coords, "Coordinates")?
        } else {
            return Err(SnapshotError::InvalidFormat(
                "NPZ missing Coordinates or (x_kpc, y_kpc, z_kpc)".into(),
            ));
        };

        let n = x_kpc.len();
        if n > max_cells {
            return Err(SnapshotError::InvalidFormat(format!(
                "NPZ cell count {n} exceeds maximum allowed ({max_cells})"
            )));
        }
        let (vx_kms, vy_kms, vz_kms) = if let (Some(vx), Some(vy), Some(vz)) = (
            read_npy(&["vx_kms", "vx"])?,
            read_npy(&["vy_kms", "vy"])?,
            read_npy(&["vz_kms", "vz"])?,
        ) {
            let nvx = ensure_1d_npy_shape(&vx, "vx_kms")?;
            let nvy = ensure_1d_npy_shape(&vy, "vy_kms")?;
            let nvz = ensure_1d_npy_shape(&vz, "vz_kms")?;
            if nvx != n || nvy != n || nvz != n {
                return Err(SnapshotError::InvalidFormat(format!(
                    "NPZ velocity column lengths ({nvx}, {nvy}, {nvz}) do not match x_kpc length {n}"
                )));
            }
            (vx.data, vy.data, vz.data)
        } else if let Some(vels) = read_npy(&["Velocities", "vel", "velocities"])? {
            if vels.data.len() != n * 3 {
                return Err(SnapshotError::InvalidFormat(format!(
                    "NPZ Velocities array length {} does not match 3 * x_kpc.len() ({})",
                    vels.data.len(),
                    n * 3
                )));
            }
            split_vec3_npy(&vels, "Velocities")?
        } else {
            defaulted.push("NPZ velocities not found; set to 0 km/s".to_string());
            (vec![0.0; n], vec![0.0; n], vec![0.0; n])
        };

        // `native` names are simulation-file names whose values carry code units (Density in
        // g/cm^3 or code units, Metallicity as a mass fraction, Masses in 1e10 Msun/h, a cell radius
        // rather than the kernel support radius H), so they are refused instead of read as physical.
        let mut read_checked_col = |label: &str,
                                    names: &[&str],
                                    native: &[&str],
                                    default_val: Option<f32>|
         -> Result<Vec<f32>, SnapshotError> {
            match read_npy(names)? {
                Some(col) => {
                    let col_n = ensure_1d_npy_shape(&col, label)?;
                    if col_n != n {
                        return Err(SnapshotError::InvalidFormat(format!(
                            "NPZ column '{label}' length {col_n} does not match x_kpc length {n}"
                        )));
                    }
                    Ok(col.data)
                }
                None => {
                    for &nat in native {
                        if read_npy(&[nat])?.is_some() {
                            return Err(SnapshotError::InvalidFormat(format!(
                                "NPZ column '{nat}' is a simulation-native name in code units; \
                                 convert it and store it as '{label}'"
                            )));
                        }
                    }
                    let Some(default_val) = default_val else {
                        return Err(SnapshotError::InvalidFormat(format!(
                            "NPZ column '{label}' is missing. Add it to the file: gas values are not made up"
                        )));
                    };
                    if label != "x_hi" {
                        defaulted.push(format!(
                            "NPZ column {label} not found; {default_val} assumed for every cell"
                        ));
                    }
                    Ok(vec![default_val; n])
                }
            }
        };

        let nh_cm3 = read_checked_col("nh_cm3", &["nh_cm3", "nH", "nh"], &["Density"], None)?;
        let temp_k = read_checked_col("temp_k", &["temp_k", "Temperature", "T"], &[], None)?;
        let metallicity_zsun = read_checked_col(
            "metallicity_zsun",
            &["metallicity_zsun", "Z", "Z_Zsun"],
            &["Metallicity"],
            Some(0.3),
        )?;
        let hsml_kpc = read_checked_col(
            "hsml_kpc",
            &["hsml_kpc", "hsml"],
            &["SmoothingLength", "cell_radius_kpc"],
            None,
        )?;
        let mass_msun = read_checked_col("mass_msun", &["mass_msun", "mass"], &["Masses"], None)?;
        let x_hi = read_checked_col(
            "x_hi",
            &["x_hi", "NeutralHydrogenAbundance", "xHI"],
            &[],
            Some(0.0),
        )?;

        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("snapshot.npz")
            .to_string();

        let mut snap = Self {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name,
                format: SimFormat::NumpyNpz,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 0.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 0.85,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: default_xhat(),
                yhat: default_yhat(),
                lhat: default_lhat(),
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: None,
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
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        };
        snap.sanitize_particles();

        // Compute max radius in f64 after sanitization so f32 squaring cannot overflow to Inf.
        let max_r = snap
            .x_kpc
            .iter()
            .zip(snap.y_kpc.iter())
            .zip(snap.z_kpc.iter())
            .filter_map(|((&x, &y), &z)| {
                let x64 = x as f64;
                let y64 = y as f64;
                let z64 = z as f64;
                let r = (x64 * x64 + y64 * y64 + z64 * z64).sqrt();
                r.is_finite().then_some(r)
            })
            .fold(1.0_f64, f64::max);
        // Keep particle-cloud bounding radius in `crop_radius_kpc` rather than synthesizing a
        // fake simulation `box_size_kpc` (`view_extent_kpc()` returns `2 * crop_radius_kpc`).
        snap.meta.crop_radius_kpc = Some(max_r);
        snap.meta.box_size_kpc = 0.0;
        snap.meta.rvir_kpc = max_r * 0.85;

        Ok(snap)
    }

    /// Stream an HDF5 simulation snapshot into Rust via `scripts/hdf5_mmap_bridge.py`.
    pub fn load_hdf5_via_bridge(
        path: &Path,
        max_cells: Option<usize>,
    ) -> Result<Self, SnapshotError> {
        let filter = crate::io::SubvolumeFilter {
            center_kpc: None,
            radius_kpc: None,
            max_cells,
        };
        let (snap, _stats) = crate::io::load_hdf5_subvolume(path, &filter)?;
        Ok(snap)
    }

    /// Out-of-core bounded-chunk HDF5 subvolume loader (single-file or multi-file `snapdir_*`).
    pub fn load_hdf5_subvolume(
        path: &Path,
        filter: &crate::io::SubvolumeFilter,
    ) -> Result<(Self, crate::io::StreamingLoadStats), SnapshotError> {
        crate::io::load_hdf5_subvolume(path, filter)
    }

    /// Out-of-core bounded-chunk multi-file/single-file subvolume loader (HDF5, `.cgs-snap`, `.npz`).
    pub fn load_multifile_subvolume(
        path: &Path,
        filter: &crate::io::SubvolumeFilter,
    ) -> Result<(Self, crate::io::StreamingLoadStats), SnapshotError> {
        crate::io::load_multifile_subvolume(path, filter)
    }

    /// Apply a spherical spatial crop and/or `max_cells` budget to this snapshot in bounded chunks.
    pub fn filter_subvolume(
        &self,
        filter: &crate::io::SubvolumeFilter,
    ) -> (Self, crate::io::StreamingLoadStats) {
        crate::io::filter_snapshot_subvolume(self, filter)
    }

    /// Generate a realistic multiphase Milky Way / TNG50-like CGM halo (`R_vir = 220 kpc`).
    /// Includes: hot virial halo, dense rotating ISM disk (triggers eEOS), cool filamentary clouds,
    /// and a biconical starburst outflow.
    pub fn generate_synthetic_cgm(num_cells: usize, seed: u64) -> Self {
        let mut rng = SplitMix64::new(seed);
        let rvir = 220.0_f64;

        let mut x_kpc = Vec::with_capacity(num_cells);
        let mut y_kpc = Vec::with_capacity(num_cells);
        let mut z_kpc = Vec::with_capacity(num_cells);
        let mut vx_kms = Vec::with_capacity(num_cells);
        let mut vy_kms = Vec::with_capacity(num_cells);
        let mut vz_kms = Vec::with_capacity(num_cells);
        let mut nh_cm3 = Vec::with_capacity(num_cells);
        let mut temp_k = Vec::with_capacity(num_cells);
        let mut metallicity_zsun = Vec::with_capacity(num_cells);
        let mut hsml_kpc = Vec::with_capacity(num_cells);
        let mut mass_msun = Vec::with_capacity(num_cells);
        let mut x_hi = Vec::with_capacity(num_cells);
        let mut bx_ug = Vec::with_capacity(num_cells);
        let mut by_ug = Vec::with_capacity(num_cells);
        let mut bz_ug = Vec::with_capacity(num_cells);
        let mut ne_cm3 = Vec::with_capacity(num_cells);
        let mut sfr_msun_yr = Vec::with_capacity(num_cells);
        let mut dust_msun = Vec::with_capacity(num_cells);

        const LN_10: f64 = std::f64::consts::LN_10;
        let ln_0p1 = 0.1_f64.ln();
        let ln_0p11 = 0.11_f64.ln();
        let ln_40 = 40.0_f64.ln();
        let ln_50 = 50.0_f64.ln();
        let ln_25 = 25.0_f64.ln();
        let ln_30 = 30.0_f64.ln();
        let inv_rvir = 1.0 / rvir;
        let inv_6 = 1.0 / 6.0;
        let inv_15 = 1.0 / 15.0;
        let inv_18 = 1.0 / 18.0;
        let inv_30 = 1.0 / 30.0;
        let inv_35 = 1.0 / 35.0;
        let inv_45 = 1.0 / 45.0;
        let inv_100 = 0.01;
        let inv_200 = 0.005;
        let cgm_r_span = rvir - 15.0;
        let halo_r_span = rvir * 1.15 - 10.0;

        for i in 0..num_cells {
            let u_phase = rng.next_f64();
            let (x, y, z, vx, vy, vz, nh, t, z_met, hsml, xhi, bx, by, bz, sfr, dust) = if u_phase < 0.14 {
                // Dense rotating ISM disk (triggers Springel & Hernquist eEOS reconstruction)
                let r_cyl = 12.0 * (-rng.next_f64().max(1e-6).ln()).min(3.0);
                let phi = rng.next_f64() * std::f64::consts::TAU;
                let (sin_phi, cos_phi) = phi.sin_cos();
                let z_h = (rng.next_f64() - 0.5) * 1.4;
                let x = r_cyl * cos_phi;
                let y = r_cyl * sin_phi;
                let v_rot = 210.0 * (r_cyl / (r_cyl + 2.5));
                let vx = -v_rot * sin_phi + rng.next_gaussian() * 12.0;
                let vy = v_rot * cos_phi + rng.next_gaussian() * 12.0;
                let vz = rng.next_gaussian() * 10.0;
                let exp_r6 = (-r_cyl * inv_6).exp();
                let nh = (0.8 * exp_r6).max(0.11);
                let ln_nh = nh.ln();
                // Intentionally set effective eEOS temperature > 1e4 K so apply_eeos_cold_phase() reconstructs it
                let t = 1.5e4 * (0.4 * (ln_nh - ln_0p1)).exp();
                let z_met = 1.2 * (-r_cyl * inv_18).exp().max(0.2);
                // Azimuthal/toroidal ordered disk magnetic field (~3-10 uG) + turbulent component
                let b_tor = 8.5 * exp_r6.sqrt() + 1.5;
                let bx = -b_tor * sin_phi + rng.next_gaussian() * 1.4;
                let by = b_tor * cos_phi + rng.next_gaussian() * 1.4;
                let bz = 0.8 * (-r_cyl * inv_15).exp() + rng.next_gaussian() * 0.9;
                let sfr = 3.5e-4 * (1.4 * (ln_nh - ln_0p11)).exp();
                let dust = (8.5e4 * 0.0127 * 0.4) * z_met;
                (x, y, z_h, vx, vy, vz, nh, t, z_met, 0.35, 0.65, bx, by, bz, sfr, dust)
            } else if u_phase < 0.38 {
                // Cool multiphase CGM clouds & accreting filaments (T ~ 10^4 - 3e4 K)
                let r = 15.0 + rng.next_f64().powf(0.8) * cgm_r_span;
                let cos_t = 2.0 * rng.next_f64() - 1.0;
                let sin_t = (1.0 - cos_t * cos_t).sqrt();
                let phi = rng.next_f64() * std::f64::consts::TAU;
                let (sin_phi, cos_phi) = phi.sin_cos();
                // Modulate into 3 coherent filamentary streams
                let fil_phi = (phi * 1.5).sin().abs() * 0.4;
                let (sin_pf, cos_pf) = (phi + fil_phi).sin_cos();
                let ux = sin_t * cos_pf;
                let uy = sin_t * sin_pf;
                let x = r * ux;
                let y = r * uy;
                let z = r * cos_t;
                let v_infall = -65.0 * (r * inv_rvir).sqrt();
                let vx = v_infall * ux + rng.next_gaussian() * 45.0;
                let vy = v_infall * uy + rng.next_gaussian() * 45.0;
                let vz = v_infall * cos_t + rng.next_gaussian() * 45.0;
                let ln_r = r.ln();
                let nh = (3.0e-3 * (-1.6 * (ln_r - ln_40)).exp()).clamp(1e-5, 0.08);
                let t = 1.2e4 * (rng.next_gaussian() * (0.22 * LN_10)).exp();
                let z_met = (0.45 * (-0.4 * (ln_r - ln_50)).exp()).clamp(0.05, 1.5);
                let hsml = (1.2 + 0.025 * r).min(8.0);
                let xhi = if nh > 0.02 { 0.08 } else { 5e-4 };
                let b_amp = 1.8 * (1.0 + r * inv_45).powf(-1.1);
                let bx = -b_amp * sin_phi + rng.next_gaussian() * 0.35 * b_amp;
                let by = b_amp * cos_phi + rng.next_gaussian() * 0.35 * b_amp;
                let bz = 0.25 * b_amp * cos_t + rng.next_gaussian() * 0.25 * b_amp;
                let dust = (8.5e4 * 0.0127 * 0.12) * z_met;
                (x, y, z, vx, vy, vz, nh, t, z_met, hsml, xhi, bx, by, bz, 0.0, dust)
            } else if u_phase < 0.52 {
                // Biconical warm-hot outflow (T ~ 3e5 - 1e6 K, strong OVI / NeVIII)
                let r = 8.0 + rng.next_f64() * 140.0;
                let sign = if i % 2 == 0 { 1.0 } else { -1.0 };
                let theta = rng.next_f64() * 0.55; // ~31 deg half-opening angle
                let (sin_th, cos_th) = theta.sin_cos();
                let phi = rng.next_f64() * std::f64::consts::TAU;
                let (sin_phi, cos_phi) = phi.sin_cos();
                let ux = sin_th * cos_phi;
                let uy = sin_th * sin_phi;
                let uz = sign * cos_th;
                let x = r * ux;
                let y = r * uy;
                let z = r * uz;
                let v_out = 260.0 + rng.next_gaussian() * 55.0;
                let vx = v_out * ux;
                let vy = v_out * uy;
                let vz = v_out * uz;
                let ln_r = r.ln();
                let nh = (1.5e-3 * (-1.8 * (ln_r - ln_25)).exp()).clamp(5e-6, 0.05);
                let t = 3.5e5 * (rng.next_gaussian() * (0.25 * LN_10)).exp();
                let z_met = (1.1 * (-0.3 * (ln_r - ln_30)).exp()).clamp(0.2, 2.5);
                let hsml = (1.5 + 0.03 * r).min(10.0);
                // Helical + radial outflow magnetic field
                let b_amp = 2.6 * (1.0 + r * inv_30).powf(-1.2);
                let bx = b_amp * (0.5 * ux - 0.5 * sin_phi) + rng.next_gaussian() * 0.25 * b_amp;
                let by = b_amp * (0.5 * uy + 0.5 * cos_phi) + rng.next_gaussian() * 0.25 * b_amp;
                let bz = b_amp * 0.7 * uz + rng.next_gaussian() * 0.25 * b_amp;
                (x, y, z, vx, vy, vz, nh, t, z_met, hsml, 1e-6, bx, by, bz, 0.0, 0.0)
            } else {
                // Volume-filling hot virial halo (T ~ 1.5e6 - 3e6 K, OVII / OVIII)
                let r = 10.0 + rng.next_f64().powf(0.55) * halo_r_span;
                let cos_t = 2.0 * rng.next_f64() - 1.0;
                let sin_t = (1.0 - cos_t * cos_t).sqrt();
                let phi = rng.next_f64() * std::f64::consts::TAU;
                let (sin_phi, cos_phi) = phi.sin_cos();
                let x = r * sin_t * cos_phi;
                let y = r * sin_t * sin_phi;
                let z = r * cos_t;
                let vx = rng.next_gaussian() * 95.0;
                let vy = rng.next_gaussian() * 95.0;
                let vz = rng.next_gaussian() * 95.0;
                let r35 = r * inv_35;
                let nh = (8.0e-4 * (1.0 + r35 * r35).powf(-0.9)).clamp(2e-6, 0.02);
                let t = 1.8e6 / (1.0 + r * inv_200).sqrt().sqrt()
                    * (rng.next_gaussian() * (0.15 * LN_10)).exp();
                let z_met = (0.30 / (1.0 + r * inv_100).sqrt()).clamp(0.04, 1.0);
                let hsml = (2.5 + 0.045 * r).min(16.0);
                let r45 = r * inv_45;
                let b_amp = 1.2 * (1.0 + r45 * r45).powf(-0.65);
                let bx = -0.6 * b_amp * sin_phi + rng.next_gaussian() * 0.5 * b_amp;
                let by = 0.6 * b_amp * cos_phi + rng.next_gaussian() * 0.5 * b_amp;
                let bz = 0.35 * b_amp * cos_t + rng.next_gaussian() * 0.45 * b_amp;
                (x, y, z, vx, vy, vz, nh, t, z_met, hsml, 1e-7, bx, by, bz, 0.0, 0.0)
            };

            let ne = nh * (1.0_f64 - xhi).max(1e-4) * 1.16;

            x_kpc.push(x as f32);
            y_kpc.push(y as f32);
            z_kpc.push(z as f32);
            vx_kms.push(vx as f32);
            vy_kms.push(vy as f32);
            vz_kms.push(vz as f32);
            nh_cm3.push(nh as f32);
            temp_k.push(t.clamp(100.0, 1e9) as f32);
            metallicity_zsun.push(z_met as f32);
            hsml_kpc.push(hsml as f32);
            mass_msun.push(8.5e4);
            x_hi.push(xhi as f32);
            bx_ug.push(bx as f32);
            by_ug.push(by as f32);
            bz_ug.push(bz as f32);
            ne_cm3.push(ne as f32);
            sfr_msun_yr.push(sfr as f32);
            dust_msun.push(dust as f32);
        }

        let black_holes = Some(BlackHoleParticles {
            x_kpc: vec![0.0],
            y_kpc: vec![0.0],
            z_kpc: vec![0.0],
            vx_kms: vec![0.0],
            vy_kms: vec![0.0],
            vz_kms: vec![0.0],
            mass_msun: vec![4.2e6],
            mdot_msun_yr: vec![2.5e-4],
            cum_egy_therm: vec![1.2e6],
            cum_egy_kin: vec![3.5e4],
            eddington_ratio: vec![2.7e-3],
        });

        let demo_star_count = (num_cells / 8).clamp(500, 6_000);
        let stars = Some(crate::galaxy_props::synthesize_demo_disk_bulge_stars(
            demo_star_count,
            3.6,
            210.0,
            0.76,
            5.0e10,
            seed ^ 0x57A4_530B,
        ));

        Self {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "demo-cgm (TNG50-like Milky Way Halo)".into(),
                format: SimFormat::Synthetic,
                num_cells,
                redshift: 0.0,
                box_size_kpc: rvir * 2.5,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: rvir,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: default_xhat(),
                yhat: default_yhat(),
                lhat: default_lhat(),
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: None,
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
            element_abundances: None,
        }
    }

    /// Generate a TNG-Cluster-like cool-core galaxy cluster (`R_200 = 1500 kpc`).
    pub fn generate_synthetic_icm(num_cells: usize, seed: u64) -> Self {
        let mut rng = SplitMix64::new(seed);
        let r200 = 1500.0_f64;
        let mut x_kpc = Vec::with_capacity(num_cells);
        let mut y_kpc = Vec::with_capacity(num_cells);
        let mut z_kpc = Vec::with_capacity(num_cells);
        let mut vx_kms = Vec::with_capacity(num_cells);
        let mut vy_kms = Vec::with_capacity(num_cells);
        let mut vz_kms = Vec::with_capacity(num_cells);
        let mut nh_cm3 = Vec::with_capacity(num_cells);
        let mut temp_k = Vec::with_capacity(num_cells);
        let mut metallicity_zsun = Vec::with_capacity(num_cells);
        let mut hsml_kpc = Vec::with_capacity(num_cells);
        let mut mass_msun = Vec::with_capacity(num_cells);
        let mut x_hi = Vec::with_capacity(num_cells);
        let mut bx_ug = Vec::with_capacity(num_cells);
        let mut by_ug = Vec::with_capacity(num_cells);
        let mut bz_ug = Vec::with_capacity(num_cells);
        let mut ne_cm3 = Vec::with_capacity(num_cells);
        let mut sfr_msun_yr = Vec::with_capacity(num_cells);

        const LN_10: f64 = std::f64::consts::LN_10;
        let icm_r_span = r200 * 1.1 - 8.0;
        let inv_45 = 1.0 / 45.0;
        let inv_350 = 1.0 / 350.0;
        let inv_1800 = 1.0 / 1800.0;
        let inv_200 = 0.005;

        for _ in 0..num_cells {
            let r = 8.0 + rng.next_f64().powf(0.65) * icm_r_span;
            let cos_t = 2.0 * rng.next_f64() - 1.0;
            let sin_t = (1.0 - cos_t * cos_t).sqrt();
            let phi = rng.next_f64() * std::f64::consts::TAU;
            let (sin_phi, cos_phi) = phi.sin_cos();
            let ux = sin_t * cos_phi;
            let x = r * ux;
            let y = r * sin_t * sin_phi;
            let z = r * cos_t;

            // Beta-model + cool-core cusp
            let r45 = r * inv_45;
            let r350 = r * inv_350;
            let nh = 0.04 * (1.0 + r45 * r45).powf(-1.05) + 1.5e-4 * (1.0 + r350 * r350).powf(-0.9);
            let t_core = 1.5e7 + 6.5e7 * (r / (r + 120.0));
            let t = t_core * (1.0 + r * inv_1800).powf(-0.3) * (rng.next_gaussian() * (0.08 * LN_10)).exp();
            let r200_s = r * inv_200;
            let z_met = (0.8 * (1.0 + r200_s * r200_s).powf(-0.35)).max(0.2);
            let hsml = (6.0 + 0.03 * r).min(60.0);
            // Cluster magnetic field: ~10 uG in cool core scaling as (n_e / n_0)^0.5 + coherent swirl
            let b_amp = 10.0 * (nh * 25.0).max(1e-5).sqrt();
            let bx = -0.45 * b_amp * sin_phi + rng.next_gaussian() * 0.65 * b_amp;
            let by = 0.45 * b_amp * cos_phi + rng.next_gaussian() * 0.65 * b_amp;
            let bz = 0.35 * b_amp * cos_t + rng.next_gaussian() * 0.65 * b_amp;
            let ne = nh * 1.16;
            let sfr = if r < 30.0 && nh > 0.02 { 0.015 } else { 0.0 };

            x_kpc.push(x as f32);
            y_kpc.push(y as f32);
            z_kpc.push(z as f32);
            vx_kms.push((rng.next_gaussian() * 320.0) as f32);
            vy_kms.push((rng.next_gaussian() * 320.0) as f32);
            vz_kms.push((rng.next_gaussian() * 320.0 + 180.0 * ux) as f32);
            nh_cm3.push(nh as f32);
            temp_k.push(t as f32);
            metallicity_zsun.push(z_met as f32);
            hsml_kpc.push(hsml as f32);
            mass_msun.push(1.1e7);
            x_hi.push(1e-8);
            bx_ug.push(bx as f32);
            by_ug.push(by as f32);
            bz_ug.push(bz as f32);
            ne_cm3.push(ne as f32);
            sfr_msun_yr.push(sfr as f32);
        }

        let black_holes = Some(BlackHoleParticles {
            x_kpc: vec![0.0],
            y_kpc: vec![0.0],
            z_kpc: vec![0.0],
            vx_kms: vec![0.0],
            vy_kms: vec![0.0],
            vz_kms: vec![0.0],
            mass_msun: vec![3.8e9],
            mdot_msun_yr: vec![0.08],
            cum_egy_therm: vec![8.5e8],
            cum_egy_kin: vec![4.2e8],
            eddington_ratio: vec![9.5e-4],
        });

        Self {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "demo-icm (TNG-Cluster Cool-Core Halo)".into(),
                format: SimFormat::Synthetic,
                num_cells,
                redshift: 0.0,
                box_size_kpc: r200 * 2.4,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: r200,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: default_xhat(),
                yhat: default_yhat(),
                lhat: default_lhat(),
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: None,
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
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes,
            element_abundances: None,
        }
    }

    /// Generate a multiphase turbulent ISM slab (`1 kpc` box).
    pub fn generate_synthetic_ism(num_cells: usize, seed: u64) -> Self {
        let mut rng = SplitMix64::new(seed);
        let half = 0.5_f64;
        let mut x_kpc = Vec::with_capacity(num_cells);
        let mut y_kpc = Vec::with_capacity(num_cells);
        let mut z_kpc = Vec::with_capacity(num_cells);
        let mut vx_kms = Vec::with_capacity(num_cells);
        let mut vy_kms = Vec::with_capacity(num_cells);
        let mut vz_kms = Vec::with_capacity(num_cells);
        let mut nh_cm3 = Vec::with_capacity(num_cells);
        let mut temp_k = Vec::with_capacity(num_cells);
        let mut metallicity_zsun = Vec::with_capacity(num_cells);
        let mut hsml_kpc = Vec::with_capacity(num_cells);
        let mut mass_msun = Vec::with_capacity(num_cells);
        let mut x_hi = Vec::with_capacity(num_cells);
        let mut bx_ug = Vec::with_capacity(num_cells);
        let mut by_ug = Vec::with_capacity(num_cells);
        let mut bz_ug = Vec::with_capacity(num_cells);
        let mut ne_cm3 = Vec::with_capacity(num_cells);
        let mut sfr_msun_yr = Vec::with_capacity(num_cells);
        let mut dust_msun = Vec::with_capacity(num_cells);

        const LN_10: f64 = std::f64::consts::LN_10;
        let inv_30 = 1.0 / 30.0;
        for _ in 0..num_cells {
            let x = (rng.next_f64() * 2.0 - 1.0) * half;
            let y = (rng.next_f64() * 2.0 - 1.0) * half;
            let z = (rng.next_f64() * 2.0 - 1.0) * half;
            let p = rng.next_f64();
            let (nh, t, xhi, sigma_v, b0, sfr) = if p < 0.35 {
                // CNM / molecular clouds
                let n_c = 30.0 * (rng.next_gaussian() * (0.5 * LN_10)).exp();
                (n_c, 120.0, 0.95, 6.0, 9.5, 2.0e-5 * (n_c * inv_30))
            } else if p < 0.75 {
                // WNM
                (0.4 * (rng.next_gaussian() * (0.3 * LN_10)).exp(), 8000.0, 0.35, 11.0, 4.5, 0.0)
            } else {
                // Supernova-heated HIM
                (3e-3 * (rng.next_gaussian() * (0.3 * LN_10)).exp(), 1.5e6, 1e-6, 60.0, 1.8, 0.0)
            };

            let bx = b0 * 0.75 + rng.next_gaussian() * (0.35 * b0);
            let by = b0 * 0.35 + rng.next_gaussian() * (0.35 * b0);
            let bz = b0 * 0.25 + rng.next_gaussian() * (0.30 * b0);
            let ne = nh * (1.0_f64 - xhi).max(1e-4) * 1.16;
            let dust = if t < 1.0e4 { 50.0 * 0.008 } else { 0.0 };

            x_kpc.push(x as f32);
            y_kpc.push(y as f32);
            z_kpc.push(z as f32);
            vx_kms.push((rng.next_gaussian() * sigma_v) as f32);
            vy_kms.push((rng.next_gaussian() * sigma_v) as f32);
            vz_kms.push((rng.next_gaussian() * sigma_v) as f32);
            nh_cm3.push(nh as f32);
            temp_k.push(t as f32);
            metallicity_zsun.push(1.0);
            hsml_kpc.push(0.015);
            mass_msun.push(50.0);
            x_hi.push(xhi as f32);
            bx_ug.push(bx as f32);
            by_ug.push(by as f32);
            bz_ug.push(bz as f32);
            ne_cm3.push(ne as f32);
            sfr_msun_yr.push(sfr as f32);
            dust_msun.push(dust as f32);
        }

        let ism_star_count = (num_cells / 12).clamp(256, 2_000);
        let stars = Some(crate::galaxy_props::synthesize_demo_disk_bulge_stars(
            ism_star_count,
            0.16,
            115.0,
            0.85,
            2.5e8,
            seed ^ 0x15A1_530B,
        ));

        Self {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "demo-ism (1 kpc Multiphase Turbulent ISM)".into(),
                format: SimFormat::Synthetic,
                num_cells,
                redshift: 0.0,
                box_size_kpc: 1.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 0.5,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: default_xhat(),
                yhat: default_yhat(),
                lhat: default_lhat(),
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: None,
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
            black_holes: None,
            element_abundances: None,
        }
    }

    /// Generate a cosmic-web IGM box (`25,000 kpc = 25 Mpc`).
    pub fn generate_synthetic_igm(num_cells: usize, seed: u64) -> Self {
        let mut rng = SplitMix64::new(seed);
        let half = 12_500.0_f64;
        let mut x_kpc = Vec::with_capacity(num_cells);
        let mut y_kpc = Vec::with_capacity(num_cells);
        let mut z_kpc = Vec::with_capacity(num_cells);
        let mut vx_kms = Vec::with_capacity(num_cells);
        let mut vy_kms = Vec::with_capacity(num_cells);
        let mut vz_kms = Vec::with_capacity(num_cells);
        let mut nh_cm3 = Vec::with_capacity(num_cells);
        let mut temp_k = Vec::with_capacity(num_cells);
        let mut metallicity_zsun = Vec::with_capacity(num_cells);
        let mut hsml_kpc = Vec::with_capacity(num_cells);
        let mut mass_msun = Vec::with_capacity(num_cells);
        let mut x_hi = Vec::with_capacity(num_cells);
        let mut bx_ug = Vec::with_capacity(num_cells);
        let mut by_ug = Vec::with_capacity(num_cells);
        let mut bz_ug = Vec::with_capacity(num_cells);
        let mut ne_cm3 = Vec::with_capacity(num_cells);

        const LN_10: f64 = std::f64::consts::LN_10;
        let inv_3500 = 1.0 / 3500.0;
        let inv_4000 = 1.0 / 4000.0;
        let inv_5000 = 1.0 / 5000.0;
        for _ in 0..num_cells {
            let x = (rng.next_f64() * 2.0 - 1.0) * half;
            let y = (rng.next_f64() * 2.0 - 1.0) * half;
            let z = (rng.next_f64() * 2.0 - 1.0) * half;
            // Periodic cosmic web density modulation
            let web = ((x * inv_3500).sin() * (y * inv_3500).cos() + (z * inv_4000).sin()).abs();
            let overdensity = 0.2 + 25.0 * web * web * web;
            let nh = 2.0e-7 * overdensity;
            let ln_od = overdensity.ln();
            let t = if overdensity > 8.0 {
                3.5e5 * (0.6 * (ln_od - LN_10)).exp() // WHIM
            } else {
                1.2e4 * (0.55 * ln_od).exp() // Diffuse Ly-alpha forest
            };
            let z_met = (0.01 * (0.4 * ln_od).exp()).min(0.3);
            // Cosmic web filament B-field: ~1-50 nG (0.001 - 0.05 uG) scaling as delta^(2/3)
            let b_amp = 0.002 * (0.67 * ln_od).exp();
            let bx = b_amp * (x * inv_5000).cos() + rng.next_gaussian() * 0.4 * b_amp;
            let by = b_amp * (y * inv_5000).sin() + rng.next_gaussian() * 0.4 * b_amp;
            let bz = b_amp * 0.5 + rng.next_gaussian() * 0.4 * b_amp;
            let ne = nh * 1.16;

            x_kpc.push(x as f32);
            y_kpc.push(y as f32);
            z_kpc.push(z as f32);
            vx_kms.push((rng.next_gaussian() * 140.0) as f32);
            vy_kms.push((rng.next_gaussian() * 140.0) as f32);
            vz_kms.push((rng.next_gaussian() * 140.0) as f32);
            nh_cm3.push(nh as f32);
            temp_k.push(t as f32);
            metallicity_zsun.push(z_met as f32);
            hsml_kpc.push(350.0);
            mass_msun.push(5e7);
            x_hi.push(1e-5);
            bx_ug.push(bx as f32);
            by_ug.push(by as f32);
            bz_ug.push(bz as f32);
            ne_cm3.push(ne as f32);
        }

        let black_holes = Some(BlackHoleParticles {
            x_kpc: vec![0.0],
            y_kpc: vec![0.0],
            z_kpc: vec![0.0],
            vx_kms: vec![0.0],
            vy_kms: vec![0.0],
            vz_kms: vec![0.0],
            mass_msun: vec![1.5e8],
            mdot_msun_yr: vec![0.01],
            cum_egy_therm: vec![2.0e7],
            cum_egy_kin: vec![5.0e6],
            eddington_ratio: vec![3.0e-3],
        });

        Self {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "demo-igm (25 Mpc Cosmic Web WHIM & Lya Forest)".into(),
                format: SimFormat::Synthetic,
                num_cells,
                redshift: 0.2,
                box_size_kpc: 25_000.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 12_500.0,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: default_xhat(),
                yhat: default_yhat(),
                lhat: default_lhat(),
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: None,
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
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes,
            element_abundances: None,
        }
    }
}

pub(crate) fn resolve_python_executable() -> String {
    std::env::var("CGS_PYTHON")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "python3".to_string())
}

/// Where `hdf5_mmap_bridge.py` may live, in order: `CGS_HDF5_BRIDGE` (the script itself),
/// `CGS_SCRIPTS_DIR` (set by the desktop app and the container images), `scripts/` under the
/// working directory and its two parents, `scripts/` next to the folder of the running binary
/// (an unpacked `bin/` + `scripts/` install), and the checkout this binary was built from.
/// The last two are what let `cgs raycast -s file.hdf5` run from any directory, as the server does.
fn hdf5_bridge_candidates(
    env_bridge: Option<std::ffi::OsString>,
    scripts_dir: Option<std::ffi::OsString>,
    exe: Option<PathBuf>,
) -> Vec<PathBuf> {
    const NAME: &str = "hdf5_mmap_bridge.py";
    let non_empty = |v: Option<std::ffi::OsString>| v.filter(|d| !d.is_empty()).map(PathBuf::from);
    let exe_dir = exe.as_deref().and_then(Path::parent).map(Path::to_path_buf);
    non_empty(env_bridge)
        .into_iter()
        .chain(non_empty(scripts_dir).map(|d| d.join(NAME)))
        .chain(["scripts", "../scripts", "../../scripts"].map(|d| Path::new(d).join(NAME)))
        .chain(
            exe_dir
                .iter()
                .flat_map(|d| [d.join("../scripts").join(NAME), d.join("scripts").join(NAME)]),
        )
        .chain([Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts").join(NAME)])
        .collect()
}

pub(crate) fn find_hdf5_bridge_script() -> Option<PathBuf> {
    hdf5_bridge_candidates(
        std::env::var_os("CGS_HDF5_BRIDGE"),
        std::env::var_os("CGS_SCRIPTS_DIR"),
        std::env::current_exe().ok(),
    )
    .into_iter()
    .find(|c| c.is_file())
}

/// The bridge script, or an error that names both ways to point at it.
pub(crate) fn require_hdf5_bridge_script() -> Result<PathBuf, SnapshotError> {
    find_hdf5_bridge_script().ok_or_else(|| {
        SnapshotError::Hdf5Bridge(
            "Could not locate scripts/hdf5_mmap_bridge.py. Set CGS_HDF5_BRIDGE to the script, or \
             CGS_SCRIPTS_DIR to the scripts folder of a HaloSight checkout or install"
                .into(),
        )
    })
}

struct ParsedNpyArray {
    data: Vec<f32>,
    shape: Vec<usize>,
    fortran_order: bool,
}

fn header_is_fortran_order(header_str: &str) -> bool {
    let key_pos = header_str
        .find("'fortran_order'")
        .or_else(|| header_str.find("\"fortran_order\""));
    let Some(pos) = key_pos else {
        return false;
    };
    let rest = &header_str[pos..];
    let Some(colon) = rest.find(':') else {
        return false;
    };
    rest[colon + 1..].trim_start().starts_with("True")
}

fn header_shape(header_str: &str) -> Result<Vec<usize>, SnapshotError> {
    let key_pos = header_str
        .find("'shape'")
        .or_else(|| header_str.find("\"shape\""))
        .ok_or_else(|| {
            SnapshotError::InvalidFormat(format!("Missing 'shape' in NPY header: {header_str}"))
        })?;
    let rest = &header_str[key_pos..];
    let colon = rest.find(':').ok_or_else(|| {
        SnapshotError::InvalidFormat(format!("Malformed 'shape' in NPY header: {header_str}"))
    })?;
    let after_colon = rest[colon + 1..].trim_start();
    let Some(after_open) = after_colon.strip_prefix('(') else {
        return Err(SnapshotError::InvalidFormat(format!(
            "Malformed 'shape' tuple in NPY header: {header_str}"
        )));
    };
    let Some(close_idx) = after_open.find(')') else {
        return Err(SnapshotError::InvalidFormat(format!(
            "Unterminated 'shape' tuple in NPY header: {header_str}"
        )));
    };
    let inner = after_open[..close_idx].trim();
    if inner.is_empty() {
        return Ok(Vec::new());
    }
    let mut dims = Vec::new();
    for part in inner.split(',') {
        let token = part.trim();
        if token.is_empty() {
            continue;
        }
        let dim = token.parse::<usize>().map_err(|_| {
            SnapshotError::InvalidFormat(format!(
                "Invalid dimension '{token}' in NPY shape: {header_str}"
            ))
        })?;
        dims.push(dim);
    }
    Ok(dims)
}

type Vec3Columns = (Vec<f32>, Vec<f32>, Vec<f32>);

fn split_vec3_npy(arr: &ParsedNpyArray, label: &str) -> Result<Vec3Columns, SnapshotError> {
    let (n, is_planar) = match arr.shape.as_slice() {
        [n, 3] => (*n, arr.fortran_order),
        [3, n] => (*n, !arr.fortran_order),
        _ => {
            return Err(SnapshotError::InvalidFormat(format!(
                "{label} array must have shape (N, 3) or (3, N), got {:?}",
                arr.shape
            )));
        }
    };
    let expected = n.checked_mul(3).ok_or_else(|| {
        SnapshotError::InvalidFormat(format!("{label} array shape {:?} overflows", arr.shape))
    })?;
    if arr.data.len() != expected {
        return Err(SnapshotError::InvalidFormat(format!(
            "{label} array payload length {} does not match shape {:?}",
            arr.data.len(),
            arr.shape
        )));
    }
    if is_planar {
        Ok((
            arr.data[..n].to_vec(),
            arr.data[n..2 * n].to_vec(),
            arr.data[2 * n..3 * n].to_vec(),
        ))
    } else {
        let mut x = Vec::with_capacity(n);
        let mut y = Vec::with_capacity(n);
        let mut z = Vec::with_capacity(n);
        for chunk in arr.data.as_chunks::<3>().0 {
            x.push(chunk[0]);
            y.push(chunk[1]);
            z.push(chunk[2]);
        }
        Ok((x, y, z))
    }
}

fn ensure_1d_npy_shape(arr: &ParsedNpyArray, label: &str) -> Result<usize, SnapshotError> {
    match arr.shape.as_slice() {
        [n] | [n, 1] => Ok(*n),
        _ => Err(SnapshotError::InvalidFormat(format!(
            "NPZ column '{label}' must be 1D (N,) or (N, 1), got shape {:?}",
            arr.shape
        ))),
    }
}

fn header_descr(header_str: &str) -> Result<&str, SnapshotError> {
    let key_pos = header_str
        .find("'descr'")
        .or_else(|| header_str.find("\"descr\""))
        .ok_or_else(|| {
            SnapshotError::InvalidFormat(format!("Missing 'descr' in NPY header: {header_str}"))
        })?;
    let rest = &header_str[key_pos + 7..];
    let colon = rest.find(':').ok_or_else(|| {
        SnapshotError::InvalidFormat(format!("Malformed 'descr' in NPY header: {header_str}"))
    })?;
    let after_colon = rest[colon + 1..].trim_start();
    let quote = after_colon
        .as_bytes()
        .first()
        .copied()
        .filter(|&b| b == b'\'' || b == b'"')
        .ok_or_else(|| {
            SnapshotError::InvalidFormat(format!(
                "Unsupported non-scalar or structured NPY 'descr' in header: {header_str}"
            ))
        })?;
    let inner = &after_colon[1..];
    let end = inner.find(quote as char).ok_or_else(|| {
        SnapshotError::InvalidFormat(format!(
            "Unterminated 'descr' string in NPY header: {header_str}"
        ))
    })?;
    Ok(&inner[..end])
}

/// Minimal pure-Rust `.npy` v1/v2/v3 parser supporting `<f4`, `>f4`, `=f4`, `<f8`, `>f8`, `=f8`,
/// `<i4`, `>i4`, `=i4`, `<i8`, `>i8`, `=i8` dtypes and Fortran/C memory order.
fn parse_npy_array(bytes: &[u8]) -> Result<ParsedNpyArray, SnapshotError> {
    if bytes.len() < 10 || &bytes[0..6] != b"\x93NUMPY" {
        return Err(SnapshotError::InvalidFormat("Invalid NPY magic".into()));
    }
    let major = bytes[6];
    let (header_len, data_offset) = if major == 1 {
        let len = u16::from_le_bytes([bytes[8], bytes[9]]) as usize;
        (len, 10 + len)
    } else if major == 2 || major == 3 {
        if bytes.len() < 12 {
            return Err(SnapshotError::InvalidFormat("Truncated NPY v2 header".into()));
        }
        let len = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize;
        (len, 12 + len)
    } else {
        return Err(SnapshotError::InvalidFormat(format!(
            "Unsupported NPY version {major}"
        )));
    };

    if bytes.len() < data_offset {
        return Err(SnapshotError::InvalidFormat("Truncated NPY payload".into()));
    }
    let header_str = std::str::from_utf8(&bytes[data_offset - header_len..data_offset])
        .map_err(|e| SnapshotError::InvalidFormat(e.to_string()))?;
    let fortran_order = header_is_fortran_order(header_str);
    let shape = header_shape(header_str)?;
    let descr = header_descr(header_str)?;
    let payload = &bytes[data_offset..];

    let expected_len = shape
        .iter()
        .try_fold(1usize, |acc, &d| acc.checked_mul(d))
        .ok_or_else(|| {
            SnapshotError::InvalidFormat(format!("Overflow computing NPY shape {shape:?}"))
        })?;

    enum NpyDtype {
        LeF32,
        BeF32,
        NeF32,
        LeF64,
        BeF64,
        NeF64,
        LeI32,
        BeI32,
        NeI32,
        LeI64,
        BeI64,
        NeI64,
    }
    let (dtype, elem_size) = match descr {
        "<f4" => (NpyDtype::LeF32, 4usize),
        ">f4" => (NpyDtype::BeF32, 4usize),
        "f4" | "=f4" => (NpyDtype::NeF32, 4usize),
        "<f8" => (NpyDtype::LeF64, 8usize),
        ">f8" => (NpyDtype::BeF64, 8usize),
        "f8" | "=f8" => (NpyDtype::NeF64, 8usize),
        "<i4" => (NpyDtype::LeI32, 4usize),
        ">i4" => (NpyDtype::BeI32, 4usize),
        "i4" | "=i4" => (NpyDtype::NeI32, 4usize),
        "<i8" => (NpyDtype::LeI64, 8usize),
        ">i8" => (NpyDtype::BeI64, 8usize),
        "i8" | "=i8" => (NpyDtype::NeI64, 8usize),
        _ => {
            return Err(SnapshotError::InvalidFormat(format!(
                "Unsupported NPY dtype '{descr}' in header: {header_str}"
            )));
        }
    };
    let expected_bytes = expected_len.checked_mul(elem_size).ok_or_else(|| {
        SnapshotError::InvalidFormat(format!(
            "Overflow computing NPY payload size for shape {shape:?}"
        ))
    })?;
    if payload.len() != expected_bytes {
        return Err(SnapshotError::InvalidFormat(format!(
            "NPY payload size {} bytes does not match shape {shape:?} * {elem_size} bytes (expected {expected_bytes})",
            payload.len()
        )));
    }

    let mut data = Vec::with_capacity(expected_len);
    match dtype {
        NpyDtype::LeF32 => {
            for c in payload.as_chunks::<4>().0 {
                data.push(f32::from_le_bytes(*c));
            }
        }
        NpyDtype::BeF32 => {
            for c in payload.as_chunks::<4>().0 {
                data.push(f32::from_be_bytes(*c));
            }
        }
        NpyDtype::NeF32 => {
            for c in payload.as_chunks::<4>().0 {
                data.push(f32::from_ne_bytes(*c));
            }
        }
        NpyDtype::LeF64 => {
            for c in payload.as_chunks::<8>().0 {
                data.push(f64::from_le_bytes(*c) as f32);
            }
        }
        NpyDtype::BeF64 => {
            for c in payload.as_chunks::<8>().0 {
                data.push(f64::from_be_bytes(*c) as f32);
            }
        }
        NpyDtype::NeF64 => {
            for c in payload.as_chunks::<8>().0 {
                data.push(f64::from_ne_bytes(*c) as f32);
            }
        }
        NpyDtype::LeI32 => {
            for c in payload.as_chunks::<4>().0 {
                data.push(i32::from_le_bytes(*c) as f32);
            }
        }
        NpyDtype::BeI32 => {
            for c in payload.as_chunks::<4>().0 {
                data.push(i32::from_be_bytes(*c) as f32);
            }
        }
        NpyDtype::NeI32 => {
            for c in payload.as_chunks::<4>().0 {
                data.push(i32::from_ne_bytes(*c) as f32);
            }
        }
        NpyDtype::LeI64 => {
            for c in payload.as_chunks::<8>().0 {
                data.push(i64::from_le_bytes(*c) as f32);
            }
        }
        NpyDtype::BeI64 => {
            for c in payload.as_chunks::<8>().0 {
                data.push(i64::from_be_bytes(*c) as f32);
            }
        }
        NpyDtype::NeI64 => {
            for c in payload.as_chunks::<8>().0 {
                data.push(i64::from_ne_bytes(*c) as f32);
            }
        }
    }

    Ok(ParsedNpyArray {
        data,
        shape,
        fortran_order,
    })
}

#[cfg(test)]
fn parse_npy_f32(bytes: &[u8]) -> Result<Vec<f32>, SnapshotError> {
    Ok(parse_npy_array(bytes)?.data)
}

pub(crate) use crate::math_util::SplitMix64;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_effective_center_ignores_out_of_frame_meta_center() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(2_000, 3);
        assert_eq!(snap.effective_center_kpc(), snap.meta.center_kpc);
        snap.meta.center_kpc = [31395.65, 39069.73, 35321.87];
        assert_eq!(snap.effective_center_kpc(), [0.0, 0.0, 0.0]);
        snap.meta.center_kpc = [5.0, -3.0, 2.0];
        assert_eq!(snap.effective_center_kpc(), [5.0, -3.0, 2.0]);
    }

    /// Native-load audit D1: the bridge recentres cells on the origin and keeps the box
    /// coordinate in `meta.center_kpc`. Whenever that coordinate fell inside the recentred
    /// bounding box (isolated runs, periodic boxes whose centre is L/2) it was returned as the
    /// view centre, on 8 of 14 public sample datasets.
    #[test]
    fn effective_center_is_the_origin_of_a_loader_recentred_frame() {
        const IDENTITY: [[f64; 3]; 3] = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
        // Cells spread over [-L/2, L/2) on each axis, as a recentred full box.
        let spread = |l: f64, periodic: bool| {
            let mut snap = GasSnapshot::load_preset("demo-cgm", Some(4096)).unwrap();
            let n = snap.len() as f64;
            for i in 0..snap.len() {
                let u = |k: f64| ((((i as f64) * k) % n) / n - 0.5) * l;
                snap.x_kpc[i] = u(1.0) as f32;
                snap.y_kpc[i] = u(7.0) as f32;
                snap.z_kpc[i] = u(13.0) as f32;
            }
            snap.meta.box_size_kpc = l;
            snap.meta.periodic = periodic;
            snap.meta.periodic_origin_kpc = periodic.then_some([-0.5 * l; 3]);
            snap
        };
        // (box, periodic, box-frame centre): inside and outside the cell bounding box.
        let enzo_64 = (180_030.9, true, [90_015.45; 3]); // domain centre L/2: was the box corner
        let eagle_6 = (5_918.4, true, [2_086.0, 876.0, 1_512.0]); // dense centre below 0.55 L
        let isolated = (1_000.1, false, [500.05; 3]); // Enzo IsolatedGalaxy, non-periodic read
        let far_box = (400.0, false, [25_000.0, 12_000.0, 31_000.0]); // issue #335, already right
        let far_periodic = (400.0, true, [25_000.0, 12_000.0, 31_000.0]); // fell to the centroid
        for (l, periodic, center) in [enzo_64, eagle_6, isolated, far_box, far_periodic] {
            let mut snap = spread(l, periodic);
            snap.meta.center_kpc = center;
            snap.meta.file_to_local_basis = Some(IDENTITY);
            assert_eq!(
                snap.effective_center_kpc(),
                [0.0; 3],
                "L = {l}, periodic = {periodic}, box centre {center:?}"
            );
        }
        // Without the loader's frame record an in-frame meta centre is still a cell-frame point.
        let mut plain = spread(1_000.1, false);
        plain.meta.center_kpc = [5.0, -3.0, 2.0];
        plain.meta.file_to_local_basis = None;
        assert_eq!(plain.effective_center_kpc(), [5.0, -3.0, 2.0]);
    }

    #[test]
    fn rescale_extensive_scales_mass_sfr_and_dust_only() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(256)).unwrap();
        snap.sfr_msun_yr = vec![0.5; snap.len()];
        snap.dust_msun = vec![2.0; snap.len()];
        let before = snap.clone();
        for bad in [1.0, 0.5, f64::NAN, f64::INFINITY] {
            assert!(!snap.rescale_extensive(bad));
            assert_eq!(snap.mass_msun, before.mass_msun);
        }
        assert!(snap.rescale_extensive(8.0));
        for i in 0..snap.len() {
            assert_eq!(snap.mass_msun[i], before.mass_msun[i] * 8.0);
        }
        assert_eq!(snap.sfr_msun_yr, vec![4.0; snap.len()]);
        assert_eq!(snap.dust_msun, vec![16.0; snap.len()]);
        assert_eq!(snap.nh_cm3, before.nh_cm3);
        assert_eq!(snap.hsml_kpc, before.hsml_kpc);
        assert_eq!(snap.temp_k, before.temp_k);
        assert_eq!(snap.x_hi, before.x_hi);
    }

    /// `cgs raycast -s file.hdf5` failed outside a checkout: only working-directory paths were
    /// tried. The binary's own checkout and a `scripts/` folder beside it are tried as well.
    #[test]
    fn bridge_lookup_does_not_depend_on_the_working_directory() {
        let c = hdf5_bridge_candidates(
            Some("/etc/hs/bridge.py".into()),
            Some("/opt/hs/scripts".into()),
            Some(PathBuf::from("/opt/hs/bin/cgs")),
        );
        let name = "hdf5_mmap_bridge.py";
        assert_eq!(c[0], PathBuf::from("/etc/hs/bridge.py"));
        assert_eq!(c[1], PathBuf::from("/opt/hs/scripts").join(name));
        assert_eq!(c[2], PathBuf::from("scripts").join(name));
        assert!(c.contains(&PathBuf::from("/opt/hs/bin/../scripts").join(name)));
        // Empty variables are skipped, and with no variable at all the checkout still resolves.
        let bare = hdf5_bridge_candidates(Some("".into()), Some("".into()), None);
        assert_eq!(bare[0], PathBuf::from("scripts").join(name));
        let absolute: Vec<_> = bare.iter().filter(|p| p.is_absolute()).collect();
        assert!(
            absolute.iter().any(|p| p.is_file()),
            "no candidate independent of the working directory exists: {absolute:?}"
        );
    }

    #[test]
    fn test_effective_center_zero_meta_outside_bbox_uses_centroid() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(512, 11);
        let shift = [25_000.0_f32, 12_000.0_f32, 31_000.0_f32];
        for i in 0..snap.len() {
            snap.x_kpc[i] += shift[0];
            snap.y_kpc[i] += shift[1];
            snap.z_kpc[i] += shift[2];
        }
        snap.meta.box_size_kpc = 50_000.0;
        snap.meta.center_kpc = [0.0, 0.0, 0.0];
        let eff = snap.effective_center_kpc();
        for k in 0..3 {
            assert!(
                (eff[k] - shift[k] as f64).abs() < 50.0,
                "expected centroid near {}, got {} on axis {k}",
                shift[k],
                eff[k]
            );
        }
    }

    #[test]
    fn test_eeos_cold_phase_reconstruction() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(2_000, 42);
        let reconstructed = snap.apply_eeos_cold_phase();
        assert!(reconstructed > 100, "Expected ISM disk cells to trigger eEOS");
        for i in 0..snap.len() {
            if snap.nh_cm3[i] >= EEOS_SF_NH_FLOOR_CM3 && snap.sfr_msun_yr[i] > 0.0 {
                assert!(
                    snap.temp_k[i] <= EEOS_TCOLD_K + 1e-3,
                    "eEOS cell {i} should have T <= 1000 K, got {}",
                    snap.temp_k[i]
                );
            }
        }
    }

    /// Five cells of a file without SFR: diffuse, just above 0.10, above 0.13, cluster-core hot, dense.
    fn no_sfr_cells() -> GasSnapshot {
        let mut s = GasSnapshot::load_preset("demo-cgm", Some(5)).unwrap();
        s.meta.format = SimFormat::ArepoTng;
        s.nh_cm3 = vec![0.01, 0.11, 0.2, 0.2, 5.0];
        s.temp_k = vec![1.0e4, 1.1e4, 2.0e4, 3.0e7, 9.0e4];
        s.sfr_msun_yr.clear();
        s.ne_cm3 = vec![0.01; 5];
        s.element_abundances = None;
        s.eeos_hi = None;
        s
    }

    /// Every way of reading a CGS1 file gives one gas state: the plain loader, the path loader, the
    /// loader with a dataset record, and a bricked pack of the stored cells.
    #[test]
    fn every_cgs1_reader_gives_the_same_gas_state() {
        let dir = std::env::temp_dir().join(format!("cgs_one_gas_state_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("gas.cgs1");
        std::fs::write(&path, no_sfr_cells().to_cgs1_bytes().unwrap()).unwrap();
        let want = [1.0e4, 1.0e3, 1.0e3, 3.0e7, 1.0e3];
        let local = GasSnapshot::load_from_path(&path).unwrap();
        assert_eq!(local.temp_k, want);
        assert_eq!(GasSnapshot::load_cgs1_file(&path).unwrap().temp_k, want);
        assert_eq!(GasSnapshot::load_multifile_subvolume(&path, &Default::default()).unwrap().0.temp_k, want);
        let stored = GasSnapshot::load_cgs1_file_as_stored(&path).unwrap();
        assert_eq!(stored.temp_k, no_sfr_cells().temp_k);

        crate::bricked::write_pack(&stored, &dir, 2).unwrap();
        let read = |f: &str| std::fs::read(dir.join(f)).unwrap();
        let pack = crate::bricked::BrickedPack::parse(&read(crate::bricked::META_FILE), &read(crate::bricked::INDEX_FILE)).unwrap();
        let data = read(crate::bricked::DATA_FILE);
        let got = (0..pack.dir.bricks.len())
            .map(|i| (i, std::sync::Arc::new(data[pack.span(i).0 as usize..pack.span(i).1 as usize].to_vec())))
            .collect();
        let packed = pack.assemble(&got).unwrap();
        let state = |s: &GasSnapshot| {
            let hi = s.eeos_hi.as_ref().unwrap();
            let mut v: Vec<_> = (0..5).map(|i| [s.nh_cm3[i], s.temp_k[i], hi.f_cold[i], hi.f_h2[i]].map(f32::to_bits)).collect();
            v.sort_unstable();
            v
        };
        assert_eq!(state(&packed), state(&local));
        assert_eq!(packed.meta.eeos_reconstructed_cells, 3);
        assert_eq!(packed.cold_phase(), local.cold_phase());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A dataset's statement outranks the format id written in the file, and the reply says which rule ran.
    #[test]
    fn a_dataset_record_decides_the_cold_phase_rule() {
        let run = |model: Option<SfGasModel>, nh_threshold_cm3: Option<f64>| {
            let mut s = no_sfr_cells();
            s.meta.sf_gas = Some(SfGasRecord { model, nh_threshold_cm3, source: "why".into() });
            let n = s.apply_eeos_cold_phase();
            (n, s.temp_k.clone(), s.cold_phase())
        };
        let sh03 = Some(SfGasModel::SpringelHernquist03);
        assert_eq!(run(Some(SfGasModel::None), None), (0, no_sfr_cells().temp_k, "none: why".into()));
        assert_eq!(run(None, None), (0, no_sfr_cells().temp_k, "not applied: why".into()));
        let (n, t, text) = run(sh03, None);
        assert_eq!((n, t[1]), (3, 1.0e3));
        assert_eq!(text, "sh03_eeos: cells with n_H >= 0.10 cm^-3 and T <= 5e5 K (no SFR recorded) at 1000 K");
        // Illustris states 0.13 cm^-3 for X_H = 0.76
        let (n, t, text) = run(sh03, Some(0.13));
        assert_eq!((n, t[1]), (2, 1.1e4));
        assert!(text.contains("n_H >= 0.13 cm^-3 at X_H = 0.76"), "{text}");
        // the same 0.11 cm^-3 is 0.139 at X_H = 0.76 where hydrogen is 0.6 of the mass
        let mut s = no_sfr_cells();
        let f = || vec![1.0e-3; 5];
        s.element_abundances = Some(ElementAbundances {
            c_frac: f(), n_frac: f(), o_frac: f(), ne_frac: f(), mg_frac: f(), si_frac: f(), fe_frac: f(), h_frac: vec![0.6; 5],
        });
        s.meta.sf_gas = Some(SfGasRecord { model: sh03, nh_threshold_cm3: Some(0.13), source: "why".into() });
        assert_eq!((s.apply_eeos_cold_phase(), s.temp_k[1]), (3, 1.0e3));
        // a recorded SFR is used instead of any threshold
        let mut s = no_sfr_cells();
        s.sfr_msun_yr = vec![0.0, 0.0, 1.0, 0.0, 0.0];
        assert_eq!(s.apply_eeos_cold_phase(), 1);
        assert_eq!(s.cold_phase(), "sh03_eeos: cells with SFR > 0 and n_H >= 0.085 cm^-3 at 1000 K");
    }

    #[test]
    fn test_eeos_cold_phase_skips_non_star_forming_gas() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(5, 42);
        // 0: cool neutral CGM cloud, 1: dense non-star-forming, 2: star-forming, 3: diffuse hot halo,
        // 4: star-forming just under n_H = 0.1 (metal-rich, X_H < 0.76)
        snap.nh_cm3.copy_from_slice(&[1e-3, 0.5, 0.5, 1e-4, 0.095]);
        snap.x_hi.copy_from_slice(&[0.3, 0.9, 0.9, 1e-6, 0.9]);
        snap.temp_k.copy_from_slice(&[1.5e4, 2.0e4, 1.0e4, 2.0e6, 1.65e4]);
        snap.sfr_msun_yr.copy_from_slice(&[0.0, 0.0, 1e-3, 0.0, 1e-4]);
        assert_eq!(snap.apply_eeos_cold_phase(), 2);
        assert_eq!(snap.temp_k, [1.5e4, 2.0e4, EEOS_TCOLD_K, 2.0e6, EEOS_TCOLD_K]);

        // Without a per-cell SFR field the density threshold alone marks star-forming gas.
        snap.sfr_msun_yr.clear();
        snap.temp_k[1] = 2.0e4;
        snap.temp_k[4] = 1.65e4;
        assert_eq!(snap.apply_eeos_cold_phase(), 2);
        assert_eq!(snap.temp_k, [1.5e4, EEOS_TCOLD_K, EEOS_TCOLD_K, 2.0e6, 1.65e4]);
    }

    #[test]
    fn test_eeos_cold_phase_skips_grid_and_amr_formats() {
        for fmt in [
            SimFormat::ArepoTng,
            SimFormat::Gadget4,
            SimFormat::Simba,
            SimFormat::Eagle,
            SimFormat::CgsBinary,
            SimFormat::NumpyNpz,
            SimFormat::Synthetic,
        ] {
            assert!(fmt.uses_eeos(), "{fmt:?} should allow eEOS");
        }
        for fmt in [
            SimFormat::Ramses,
            SimFormat::Enzo,
            SimFormat::AthenaPP,
            SimFormat::YtGeneric,
            SimFormat::GizmoFire,
        ] {
            assert!(!fmt.uses_eeos(), "{fmt:?} must skip eEOS");
        }

        // Direct apply_eeos_cold_phase() and load_from_path() on grid/AMR formats must preserve
        // hot dense cells untouched (both with and without SFR).
        let dir = std::env::temp_dir().join(format!(
            "cgs_eeos_format_gate_{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        for (fmt, expect_clamp) in [
            (SimFormat::Ramses, false),
            (SimFormat::Enzo, false),
            (SimFormat::AthenaPP, false),
            (SimFormat::ArepoTng, true),
            (SimFormat::GizmoFire, false),
            (SimFormat::Eagle, true),
        ] {
            let mut snap = GasSnapshot::generate_synthetic_cgm(4, 17);
            snap.meta.format = fmt;
            snap.nh_cm3.copy_from_slice(&[1.5, 0.5, 1e-3, 1e-4]);
            snap.temp_k.copy_from_slice(&[3.5e6, 2.0e5, 1.5e4, 1.0e6]);
            snap.sfr_msun_yr.copy_from_slice(&[0.05, 0.0, 0.0, 0.0]);

            // Persist before clamping and reload via GasSnapshot::load_from_path
            let path = dir.join(format!("snap_{fmt:?}.cgs-snap"));
            let bytes = snap.to_cgs1_bytes().unwrap();
            std::fs::write(&path, bytes).unwrap();
            let loaded = GasSnapshot::load_from_path(&path).unwrap();

            let clamped_direct = snap.apply_eeos_cold_phase();
            if expect_clamp {
                assert_eq!(clamped_direct, 1, "{fmt:?}");
                assert_eq!(snap.temp_k[0], EEOS_TCOLD_K, "{fmt:?}");
                assert_eq!(snap.temp_k[1], 2.0e5, "{fmt:?} non-SF dense cell untouched");
                assert_eq!(loaded.meta.eeos_reconstructed_cells, 1, "{fmt:?}");
                assert_eq!(loaded.temp_k[0], EEOS_TCOLD_K, "{fmt:?}");
                assert_eq!(loaded.temp_k[1], 2.0e5, "{fmt:?}");
            } else {
                assert_eq!(clamped_direct, 0, "{fmt:?}");
                assert_eq!(snap.meta.eeos_reconstructed_cells, 0, "{fmt:?}");
                assert_eq!(snap.meta.eeos_cold_fraction, 0.0, "{fmt:?}");
                assert_eq!(snap.temp_k[0], 3.5e6, "{fmt:?} hot dense cell untouched");
                assert_eq!(loaded.meta.eeos_reconstructed_cells, 0, "{fmt:?}");
                assert_eq!(loaded.meta.eeos_cold_fraction, 0.0, "{fmt:?}");
                assert_eq!(loaded.temp_k[0], 3.5e6, "{fmt:?} load_from_path untouched");
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_cgs1_binary_roundtrip() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(512, 7);
        snap.apply_eeos_cold_phase();
        let buf = snap.to_cgs1_bytes().unwrap();
        let mut decoded = GasSnapshot::from_cgs1_bytes(&buf, "roundtrip".into()).unwrap();
        decoded.apply_eeos_cold_phase();
        assert_eq!(decoded.len(), snap.len());
        assert!((decoded.nh_cm3[17] - snap.nh_cm3[17]).abs() < 1e-7);
        assert!((decoded.temp_k[17] - snap.temp_k[17]).abs() < 1e-4);
        assert!(decoded.has_bfield());
        assert!(decoded.has_ne());
        assert!(decoded.has_sfr());
        assert!(decoded.has_dust());
        assert!((decoded.bx_ug[17] - snap.bx_ug[17]).abs() < 1e-7);
        assert!((decoded.by_ug[17] - snap.by_ug[17]).abs() < 1e-7);
        assert!((decoded.bz_ug[17] - snap.bz_ug[17]).abs() < 1e-7);
        assert!((decoded.ne_cm3[17] - snap.ne_cm3[17]).abs() < 1e-7);
        assert!((decoded.sfr_msun_yr[17] - snap.sfr_msun_yr[17]).abs() < 1e-7);
        assert!((decoded.dust_msun[17] - snap.dust_msun[17]).abs() < 1e-7);
        let bh = decoded.black_holes.as_ref().expect("demo-cgm should have central SMBH");
        assert_eq!(bh.len(), 1);
        assert!((bh.mass_msun[0] - 4.2e6).abs() < 1e-1);
    }

    #[test]
    fn test_cgs1_v1_v2_v3_backwards_compat_and_full_v3_roundtrip() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(64, 99);
        snap.stars = Some(StarParticles {
            x_kpc: vec![1.5, -2.0],
            y_kpc: vec![0.5, 1.0],
            z_kpc: vec![-0.1, 0.2],
            hsml_kpc: vec![0.25, 0.3],
            lum_g: vec![1.0e5, 2.0e5],
            lum_r: vec![1.2e5, 2.5e5],
            lum_i: vec![1.4e5, 3.0e5],
            vx_kms: vec![120.0, -95.0],
            vy_kms: vec![-45.0, 180.0],
            vz_kms: vec![12.0, -8.5],
            mass_msun: vec![8.5e4, 1.2e5],
            age_gyr: vec![2.4, 8.7],
            metallicity_zsun: vec![1.1, 0.45],
        });

        // 1. Construct a legacy CGS1 v1 stream manually and decode it
        let mut v1 = Vec::new();
        v1.extend_from_slice(CGS1_MAGIC);
        v1.write_u32::<LittleEndian>(1).unwrap();
        v1.write_u64::<LittleEndian>(snap.len() as u64).unwrap();
        v1.write_f64::<LittleEndian>(0.25).unwrap();
        v1.write_f64::<LittleEndian>(snap.meta.box_size_kpc).unwrap();
        for c in snap.meta.center_kpc {
            v1.write_f64::<LittleEndian>(c).unwrap();
        }
        v1.write_f64::<LittleEndian>(snap.meta.rvir_kpc).unwrap();
        v1.write_u32::<LittleEndian>(SimFormat::ArepoTng.to_code_id()).unwrap();
        for arr in [
            &snap.x_kpc, &snap.y_kpc, &snap.z_kpc,
            &snap.vx_kms, &snap.vy_kms, &snap.vz_kms,
            &snap.nh_cm3, &snap.temp_k, &snap.metallicity_zsun,
            &snap.hsml_kpc, &snap.mass_msun, &snap.x_hi,
        ] {
            for &val in arr {
                v1.write_f32::<LittleEndian>(val).unwrap();
            }
        }
        let dec_v1 = GasSnapshot::from_cgs1_bytes(&v1, "legacy-v1".into()).unwrap();
        assert_eq!(dec_v1.len(), snap.len());
        assert!((dec_v1.meta.redshift - 0.25).abs() < 1e-12);
        assert!(!dec_v1.has_bfield());
        assert!(!dec_v1.has_ne());
        assert!(dec_v1.stars.is_none());
        assert!(dec_v1.black_holes.is_none());
        // Verify graceful n_e fallback when ne_cm3 is empty
        let expected_ne = (dec_v1.nh_cm3[5] as f64)
            * (1.0 - (dec_v1.x_hi[5] as f64).clamp(0.0, 1.0)).max(1e-4)
            * crate::profiles::NE_OVER_NH_IONIZED;
        assert!((dec_v1.electron_density(5) - expected_ne).abs() < 1e-12);

        // 2. Construct a legacy CGS1 v2 stream (with disk frame + 7-column stars) and decode it
        let mut v2 = Vec::new();
        v2.extend_from_slice(CGS1_MAGIC);
        v2.write_u32::<LittleEndian>(2).unwrap();
        v2.write_u64::<LittleEndian>(snap.len() as u64).unwrap();
        v2.write_f64::<LittleEndian>(snap.meta.redshift).unwrap();
        v2.write_f64::<LittleEndian>(snap.meta.box_size_kpc).unwrap();
        for c in snap.meta.center_kpc {
            v2.write_f64::<LittleEndian>(c).unwrap();
        }
        v2.write_f64::<LittleEndian>(snap.meta.rvir_kpc).unwrap();
        v2.write_u32::<LittleEndian>(SimFormat::ArepoTng.to_code_id()).unwrap();
        for arr in [
            &snap.x_kpc, &snap.y_kpc, &snap.z_kpc,
            &snap.vx_kms, &snap.vy_kms, &snap.vz_kms,
            &snap.nh_cm3, &snap.temp_k, &snap.metallicity_zsun,
            &snap.hsml_kpc, &snap.mass_msun, &snap.x_hi,
        ] {
            for &val in arr {
                v2.write_f32::<LittleEndian>(val).unwrap();
            }
        }
        for &v in &[1.0_f64, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0] {
            v2.write_f64::<LittleEndian>(v).unwrap();
        }
        let st = snap.stars.as_ref().unwrap();
        v2.write_u64::<LittleEndian>(st.len() as u64).unwrap();
        for arr in [&st.x_kpc, &st.y_kpc, &st.z_kpc, &st.hsml_kpc, &st.lum_g, &st.lum_r, &st.lum_i] {
            for &val in arr {
                v2.write_f32::<LittleEndian>(val).unwrap();
            }
        }
        let dec_v2 = GasSnapshot::from_cgs1_bytes(&v2, "legacy-v2".into()).unwrap();
        assert_eq!(dec_v2.len(), snap.len());
        assert!(!dec_v2.has_bfield());
        let st_v2 = dec_v2.stars.as_ref().unwrap();
        assert_eq!(st_v2.len(), 2);
        assert!(!st_v2.has_kinematics());
        assert!((st_v2.lum_r[1] - 2.5e5).abs() < 1e-1);

        // 3. Full CGS1 v3 round-trip (all flags set: B, ne, SFR, dust, PartType4 kinematics, PartType5 SMBH)
        let expected_flags = CGS1_FLAG_BFIELD
            | CGS1_FLAG_NE
            | CGS1_FLAG_SFR
            | CGS1_FLAG_DUST
            | CGS1_FLAG_STAR_KINEMATICS
            | CGS1_FLAG_BLACK_HOLES;
        assert_eq!(snap.cgs1_v3_flags(), expected_flags);
        let v3_bytes = snap.to_cgs1_bytes().unwrap();
        let dec_v3 = GasSnapshot::from_cgs1_bytes(&v3_bytes, "full-v3".into()).unwrap();
        assert_eq!(dec_v3.cgs1_v3_flags(), expected_flags);
        let st_v3 = dec_v3.stars.as_ref().unwrap();
        assert!(st_v3.has_kinematics());
        assert!((st_v3.vx_kms[0] - 120.0).abs() < 1e-6);
        assert!((st_v3.age_gyr[1] - 8.7).abs() < 1e-6);
        assert!((st_v3.metallicity_zsun[1] - 0.45).abs() < 1e-6);
        let bh_v3 = dec_v3.black_holes.as_ref().unwrap();
        assert_eq!(bh_v3.len(), 1);
        assert!((bh_v3.eddington_ratio[0] - 2.7e-3).abs() < 1e-7);

        // 4. Optional v3 blocks consume ZERO bytes when absent
        let mut minimal = dec_v1;
        let min_bytes = minimal.to_cgs1_bytes().unwrap();
        assert_eq!(minimal.cgs1_v3_flags(), 0);
        // Header (4+4+8+6*8+4+4=72) + 12*N*4 + disk frame (72) + num_stars (8)
        assert_eq!(min_bytes.len(), 72 + 12 * minimal.len() * 4 + 72 + 8);
        minimal.apply_eeos_cold_phase();
        let dec_min = GasSnapshot::from_cgs1_bytes(&min_bytes, "min-v3".into()).unwrap();
        assert_eq!(dec_min.len(), minimal.len());
    }

    #[test]
    fn test_sim_format_code_id_all_variants_roundtrip() {
        // Pin every SimFormat code ID (0..=11) so CGS1 binary compatibility can never drift.
        let expected: [(u32, SimFormat); 12] = [
            (0, SimFormat::ArepoTng),
            (1, SimFormat::Gadget4),
            (2, SimFormat::GizmoFire),
            (3, SimFormat::Simba),
            (4, SimFormat::Eagle),
            (5, SimFormat::AthenaPP),
            (6, SimFormat::Ramses),
            (7, SimFormat::CgsBinary),
            (8, SimFormat::NumpyNpz),
            (9, SimFormat::Synthetic),
            (10, SimFormat::Enzo),
            (11, SimFormat::YtGeneric),
        ];
        for (id, fmt) in expected {
            assert_eq!(fmt.to_code_id(), id, "to_code_id mismatch for {fmt:?}");
            assert_eq!(
                SimFormat::from_code_id(id),
                fmt,
                "from_code_id mismatch for id={id}"
            );
        }
        assert_eq!(SimFormat::from_code_id(99), SimFormat::Synthetic);
    }

    #[test]
    fn test_sim_format_enzo_code_id_and_cgs1_roundtrip() {
        // Existing code IDs must remain backwards-compatible, while Enzo gets its own ID (10).
        assert_eq!(SimFormat::AthenaPP.to_code_id(), 5);
        assert_eq!(SimFormat::from_code_id(5), SimFormat::AthenaPP);
        assert_eq!(SimFormat::Ramses.to_code_id(), 6);
        assert_eq!(SimFormat::from_code_id(6), SimFormat::Ramses);
        assert_eq!(SimFormat::Enzo.to_code_id(), 10);
        assert_eq!(SimFormat::from_code_id(10), SimFormat::Enzo);
        assert_ne!(SimFormat::Enzo, SimFormat::AthenaPP);

        let mut enzo_snap = GasSnapshot::generate_synthetic_cgm(32, 42);
        enzo_snap.meta.format = SimFormat::Enzo;
        let bytes = enzo_snap.to_cgs1_bytes().unwrap();
        let decoded = GasSnapshot::from_cgs1_bytes(&bytes, "DD0046".into()).unwrap();
        assert_eq!(decoded.meta.format, SimFormat::Enzo);

        let mut athena_snap = GasSnapshot::generate_synthetic_cgm(32, 43);
        athena_snap.meta.format = SimFormat::AthenaPP;
        let athena_bytes = athena_snap.to_cgs1_bytes().unwrap();
        let athena_decoded = GasSnapshot::from_cgs1_bytes(&athena_bytes, "rtml".into()).unwrap();
        assert_eq!(athena_decoded.meta.format, SimFormat::AthenaPP);
    }

    #[test]
    #[ignore = "needs local HPC HDF5 data (set HALOSIGHT_TEST_TNG50_CUTOUT or CGS_SOL_DATA_DIR)"]
    fn test_real_tng50_cutout_cgs1_v3_bridge_if_available() {
        let Some(tng_path) = crate::sol_test::sol_data_path(
            "HALOSIGHT_TEST_TNG50_CUTOUT",
            "FIRE_FINESST/cutout_590218.hdf5",
        ) else {
            return;
        };
        let snap = GasSnapshot::load_hdf5_via_bridge(&tng_path, Some(25_000))
            .expect("TNG50-1 cutout_590218.hdf5 should stream cleanly via CGS1 v3 bridge");
        assert!(snap.len() > 1_000 && snap.len() <= 25_000);
        assert!(snap.has_bfield(), "TNG50-1 must populate B-field");
        assert!(snap.has_ne(), "TNG50-1 must populate ne_cm3");
        assert!(snap.has_sfr(), "TNG50-1 must populate sfr_msun_yr");
        let max_b = (0..snap.len())
            .map(|i| snap.b_mag_ug(i))
            .fold(0.0_f64, f64::max);
        assert!(max_b > 0.1 && max_b.is_finite(), "Expected physical uG B-field in TNG50-1, got max_b={max_b}");
        let stars = snap.stars.as_ref().expect("TNG50-1 must populate PartType4 stars");
        assert!(stars.has_kinematics(), "TNG50-1 stars must include CGS1 v3 kinematics/ages/Z");
        let bhs = snap.black_holes.as_ref().expect("TNG50-1 must populate PartType5 SMBH");
        assert!(!bhs.is_empty() && bhs.mass_msun[0] > 1.0e5);
    }

    fn build_npy_bytes(descr: &str, fortran_order: bool, shape: &str, raw_payload: &[u8]) -> Vec<u8> {
        let f_str = if fortran_order { "True" } else { "False" };
        let mut hdr = format!(
            "{{'descr': '{descr}', 'fortran_order': {f_str}, 'shape': {shape}, }}"
        );
        // Pad header to 16-byte alignment including 10-byte v1 prefix + trailing '\n'
        while !(10 + hdr.len() + 1).is_multiple_of(16) {
            hdr.push(' ');
        }
        hdr.push('\n');
        let mut out = Vec::with_capacity(10 + hdr.len() + raw_payload.len());
        out.extend_from_slice(b"\x93NUMPY");
        out.push(1);
        out.push(0);
        out.extend_from_slice(&(hdr.len() as u16).to_le_bytes());
        out.extend_from_slice(hdr.as_bytes());
        out.extend_from_slice(raw_payload);
        out
    }

    #[test]
    fn test_parse_npy_f32_all_endian_and_int64_dtypes() {
        // <i8
        let mut p_li8 = Vec::new();
        for v in [-10_i64, 0, 42] {
            p_li8.extend_from_slice(&v.to_le_bytes());
        }
        assert_eq!(
            parse_npy_f32(&build_npy_bytes("<i8", false, "(3,)", &p_li8)).unwrap(),
            vec![-10.0, 0.0, 42.0]
        );

        // >f4
        let mut p_bf4 = Vec::new();
        for v in [1.5_f32, -2.25] {
            p_bf4.extend_from_slice(&v.to_be_bytes());
        }
        assert_eq!(
            parse_npy_f32(&build_npy_bytes(">f4", false, "(2,)", &p_bf4)).unwrap(),
            vec![1.5, -2.25]
        );

        // >f8
        let mut p_bf8 = Vec::new();
        for v in [3.5_f64, -7.25] {
            p_bf8.extend_from_slice(&v.to_be_bytes());
        }
        assert_eq!(
            parse_npy_f32(&build_npy_bytes(">f8", false, "(2,)", &p_bf8)).unwrap(),
            vec![3.5, -7.25]
        );

        // >i4
        let mut p_bi4 = Vec::new();
        for v in [-5_i32, 123] {
            p_bi4.extend_from_slice(&v.to_be_bytes());
        }
        assert_eq!(
            parse_npy_f32(&build_npy_bytes(">i4", false, "(2,)", &p_bi4)).unwrap(),
            vec![-5.0, 123.0]
        );

        // >i8
        let mut p_bi8 = Vec::new();
        for v in [100_i64, -200] {
            p_bi8.extend_from_slice(&v.to_be_bytes());
        }
        assert_eq!(
            parse_npy_f32(&build_npy_bytes(">i8", false, "(2,)", &p_bi8)).unwrap(),
            vec![100.0, -200.0]
        );
    }

    #[test]
    fn test_load_npz_fortran_order_vec3_and_column_length_validation() {
        use std::io::Write as _;

        let write_npz = |entries: &[(&str, Vec<u8>)]| -> PathBuf {
            let unique = format!(
                "cgs_npz_test_{}_{}.npz",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            );
            let path = std::env::temp_dir().join(unique);
            let f = File::create(&path).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            for (name, data) in entries {
                zw.start_file(*name, opts).unwrap();
                zw.write_all(data).unwrap();
            }
            zw.finish().unwrap();
            path
        };

        // 1. Fortran-order (2, 3) Coordinates: column-major [x0, x1, y0, y1, z0, z1]
        let mut f_coords = Vec::new();
        for v in [10.0_f32, 20.0, 30.0, 40.0, 50.0, 60.0] {
            f_coords.extend_from_slice(&v.to_le_bytes());
        }
        let coords_npy = build_npy_bytes("<f4", true, "(2, 3)", &f_coords);

        let mut f_vels = Vec::new();
        for v in [1.0_f32, 2.0, 3.0, 4.0, 5.0, 6.0] {
            f_vels.extend_from_slice(&v.to_be_bytes());
        }
        let vels_npy = build_npy_bytes(">f4", true, "(2, 3)", &f_vels);

        let mut nh_bytes = Vec::new();
        for v in [0.1_f64, 0.2] {
            nh_bytes.extend_from_slice(&v.to_be_bytes());
        }
        let nh_npy = build_npy_bytes(">f8", false, "(2,)", &nh_bytes);

        let path_ok = write_npz(&[
            ("Coordinates.npy", coords_npy.clone()),
            ("Velocities.npy", vels_npy),
            ("nh_cm3.npy", nh_npy.clone()),
            ("temp_k.npy", nh_npy.clone()),
            ("hsml_kpc.npy", nh_npy.clone()),
            ("mass_msun.npy", nh_npy),
        ]);
        let snap = GasSnapshot::load_npz_file(&path_ok).expect("Fortran-order NPZ should load");
        let _ = std::fs::remove_file(&path_ok);
        assert_eq!(snap.x_kpc, vec![10.0, 20.0]);
        assert_eq!(snap.y_kpc, vec![30.0, 40.0]);
        assert_eq!(snap.z_kpc, vec![50.0, 60.0]);
        assert_eq!(snap.vx_kms, vec![1.0, 2.0]);
        assert_eq!(snap.vy_kms, vec![3.0, 4.0]);
        assert_eq!(snap.vz_kms, vec![5.0, 6.0]);
        assert!((snap.nh_cm3[0] - 0.1).abs() < 1e-6);
        assert!((snap.nh_cm3[1] - 0.2).abs() < 1e-6);

        // 2. Mismatched column length (temp_k has 3 entries vs 2 coordinates) -> InvalidFormat
        let mut bad_temp = Vec::new();
        for v in [1.0e4_f32, 2.0e4, 3.0e4] {
            bad_temp.extend_from_slice(&v.to_le_bytes());
        }
        let bad_temp_npy = build_npy_bytes("<f4", false, "(3,)", &bad_temp);
        let path_bad = write_npz(&[
            ("Coordinates.npy", coords_npy),
            ("temp_k.npy", bad_temp_npy),
        ]);
        let err = GasSnapshot::load_npz_file(&path_bad).unwrap_err();
        let _ = std::fs::remove_file(&path_bad);
        assert!(
            matches!(err, SnapshotError::InvalidFormat(_)),
            "Expected SnapshotError::InvalidFormat for mismatched NPZ column length, got {err:?}"
        );
    }

    #[test]
    fn test_split_vec3_npy_shape_and_order_combinations() {
        let to_le_f32 = |vals: &[f32]| -> Vec<u8> {
            vals.iter().flat_map(|v| v.to_le_bytes()).collect()
        };

        // 2 particles: p0 = (10, 30, 50), p1 = (20, 40, 60)
        // Planar memory: [x0, x1, y0, y1, z0, z1]
        let planar = to_le_f32(&[10.0, 20.0, 30.0, 40.0, 50.0, 60.0]);
        // Interleaved memory: [x0, y0, z0, x1, y1, z1]
        let interleaved = to_le_f32(&[10.0, 30.0, 50.0, 20.0, 40.0, 60.0]);

        let expected = (vec![10.0, 20.0], vec![30.0, 40.0], vec![50.0, 60.0]);

        // (N, 3), C-order -> interleaved
        let arr_n3_c =
            parse_npy_array(&build_npy_bytes("<f4", false, "(2, 3)", &interleaved)).unwrap();
        assert_eq!(arr_n3_c.shape, vec![2, 3]);
        assert_eq!(split_vec3_npy(&arr_n3_c, "Coordinates").unwrap(), expected);

        // (N, 3), Fortran-order -> planar
        let arr_n3_f = parse_npy_array(&build_npy_bytes("<f4", true, "(2, 3)", &planar)).unwrap();
        assert_eq!(arr_n3_f.shape, vec![2, 3]);
        assert_eq!(split_vec3_npy(&arr_n3_f, "Coordinates").unwrap(), expected);

        // (3, N), C-order -> planar
        let arr_3n_c = parse_npy_array(&build_npy_bytes("<f4", false, "(3, 2)", &planar)).unwrap();
        assert_eq!(arr_3n_c.shape, vec![3, 2]);
        assert_eq!(split_vec3_npy(&arr_3n_c, "Coordinates").unwrap(), expected);

        // (3, N), Fortran-order -> interleaved
        let arr_3n_f =
            parse_npy_array(&build_npy_bytes("<f4", true, "(3, 2)", &interleaved)).unwrap();
        assert_eq!(arr_3n_f.shape, vec![3, 2]);
        assert_eq!(split_vec3_npy(&arr_3n_f, "Coordinates").unwrap(), expected);

        // Malformed shape (6, 2) with length 12 (divisible by 3) must be rejected
        let twelve = to_le_f32(&[1.0; 12]);
        let arr_bad_2d =
            parse_npy_array(&build_npy_bytes("<f4", false, "(6, 2)", &twelve)).unwrap();
        let err_2d = split_vec3_npy(&arr_bad_2d, "Coordinates").unwrap_err();
        assert!(
            matches!(err_2d, SnapshotError::InvalidFormat(_)),
            "Expected InvalidFormat for (6, 2) shape, got {err_2d:?}"
        );

        // 1D shape (6,) must also be rejected for vec3 arrays
        let arr_bad_1d = parse_npy_array(&build_npy_bytes("<f4", false, "(6,)", &planar)).unwrap();
        let err_1d = split_vec3_npy(&arr_bad_1d, "Coordinates").unwrap_err();
        assert!(
            matches!(err_1d, SnapshotError::InvalidFormat(_)),
            "Expected InvalidFormat for (6,) shape, got {err_1d:?}"
        );
    }

    #[test]
    fn test_load_npz_3xn_coordinates_and_velocities_both_orders() {
        use std::io::Write as _;

        let to_le_f32 = |vals: &[f32]| -> Vec<u8> {
            vals.iter().flat_map(|v| v.to_le_bytes()).collect()
        };

        // Coordinates: (3, 2) Fortran-order -> interleaved [x0, y0, z0, x1, y1, z1]
        let coords_npy = build_npy_bytes(
            "<f4",
            true,
            "(3, 2)",
            &to_le_f32(&[10.0, 30.0, 50.0, 20.0, 40.0, 60.0]),
        );
        // Velocities: (3, 2) C-order -> planar [vx0, vx1, vy0, vy1, vz0, vz1]
        let vels_npy = build_npy_bytes(
            "<f4",
            false,
            "(3, 2)",
            &to_le_f32(&[1.0, 2.0, 3.0, 4.0, 5.0, 6.0]),
        );

        let unique = format!(
            "cgs_npz_3xn_test_{}_{}.npz",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let path = std::env::temp_dir().join(unique);
        {
            let f = File::create(&path).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            let gas = build_npy_bytes("<f4", false, "(2,)", &to_le_f32(&[1.0, 1.0]));
            for (name, data) in [
                ("Coordinates.npy", coords_npy),
                ("Velocities.npy", vels_npy),
                ("nh_cm3.npy", gas.clone()),
                ("temp_k.npy", gas.clone()),
                ("hsml_kpc.npy", gas.clone()),
                ("mass_msun.npy", gas),
            ] {
                zw.start_file(name, opts).unwrap();
                zw.write_all(&data).unwrap();
            }
            zw.finish().unwrap();
        }

        let snap = GasSnapshot::load_npz_file(&path).expect("(3, N) NPZ should load cleanly");
        let _ = std::fs::remove_file(&path);
        assert_eq!(snap.x_kpc, vec![10.0, 20.0]);
        assert_eq!(snap.y_kpc, vec![30.0, 40.0]);
        assert_eq!(snap.z_kpc, vec![50.0, 60.0]);
        assert_eq!(snap.vx_kms, vec![1.0, 2.0]);
        assert_eq!(snap.vy_kms, vec![3.0, 4.0]);
        assert_eq!(snap.vz_kms, vec![5.0, 6.0]);
    }

    #[test]
    fn test_npz_refuses_native_names_and_missing_gas_columns() {
        let col = |v: &[f32]| {
            let raw: Vec<u8> = v.iter().flat_map(|x| x.to_le_bytes()).collect();
            build_npy_bytes("<f4", false, &format!("({},)", v.len()), &raw)
        };
        let write = |tag: &str, entries: &[(String, Vec<u8>)]| {
            let path = std::env::temp_dir().join(format!(
                "cgs_npz_units_{tag}_{}_{}.npz",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            let mut zw = zip::ZipWriter::new(File::create(&path).unwrap());
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            for (name, data) in entries {
                zw.start_file(name.as_str(), opts).unwrap();
                zw.write_all(data).unwrap();
            }
            zw.finish().unwrap();
            path
        };
        let xyz = || {
            vec![
                ("x_kpc.npy".to_string(), col(&[1.0, 2.0])),
                ("y_kpc.npy".to_string(), col(&[0.0, 0.0])),
                ("z_kpc.npy".to_string(), col(&[0.0, 0.0])),
            ]
        };

        // A gas column that is missing is named, never filled in.
        let gas = ["nh_cm3", "temp_k", "hsml_kpc", "mass_msun"];
        for missing in gas {
            let mut entries = xyz();
            entries.extend(gas.iter().filter(|g| **g != missing).map(|g| (format!("{g}.npy"), col(&[1.0, 1.0]))));
            let p = write("missing", &entries);
            let err = GasSnapshot::load_npz_file(&p).unwrap_err().to_string();
            let _ = std::fs::remove_file(&p);
            assert!(err.contains(&format!("'{missing}' is missing")), "{err}");
        }
        // Velocity and metallicity are assumed, and each assumption is reported.
        let mut entries = xyz();
        entries.extend(gas.iter().map(|g| (format!("{g}.npy"), col(&[1.0, 1.0]))));
        let p = write("assumed", &entries);
        let (_snap, defaulted) = GasSnapshot::load_npz_file_reporting(&p).unwrap();
        let _ = std::fs::remove_file(&p);
        let joined = defaulted.join("\n");
        for label in ["velocities", "metallicity_zsun"] {
            assert!(joined.contains(label), "{label} missing from {defaulted:?}");
        }

        // Physical names load with nothing reported for them.
        let mut full = xyz();
        for name in ["nh_cm3.npy", "temp_k.npy", "metallicity_zsun.npy", "hsml_kpc.npy", "mass_msun.npy"] {
            full.push((name.to_string(), col(&[1.0, 1.0])));
        }
        let p = write("full", &full);
        let (snap, defaulted) = GasSnapshot::load_npz_file_reporting(&p).unwrap();
        let _ = std::fs::remove_file(&p);
        assert_eq!(defaulted, vec!["NPZ velocities not found; set to 0 km/s".to_string()]);
        assert_eq!(snap.hsml_kpc, vec![1.0, 1.0]);

        // Simulation-native names carry code units and are refused with the name to use instead.
        for (native, want) in [
            ("Density", "nh_cm3"),
            ("Metallicity", "metallicity_zsun"),
            ("Masses", "mass_msun"),
            ("SmoothingLength", "hsml_kpc"),
            ("cell_radius_kpc", "hsml_kpc"),
        ] {
            let mut entries = xyz();
            entries.extend(gas.iter().filter(|g| **g != want).map(|g| (format!("{g}.npy"), col(&[1.0, 1.0]))));
            entries.push((format!("{native}.npy"), col(&[0.02, 0.02])));
            let p = write(native, &entries);
            let err = GasSnapshot::load_npz_file(&p).unwrap_err().to_string();
            let _ = std::fs::remove_file(&p);
            assert!(err.contains(native) && err.contains(want), "{native}: {err}");
        }
    }

    #[test]
    fn test_read_cgs1_bounds_chunking_and_non_finite_headers() {
        let build_cgs1_header = |version: u32,
                                 num_cells: u64,
                                 redshift: f64,
                                 box_size_kpc: f64,
                                 center: [f64; 3],
                                 rvir_kpc: f64,
                                 flags: u32|
         -> Vec<u8> {
            let mut buf = Vec::new();
            buf.extend_from_slice(CGS1_MAGIC);
            buf.write_u32::<LittleEndian>(version).unwrap();
            buf.write_u64::<LittleEndian>(num_cells).unwrap();
            buf.write_f64::<LittleEndian>(redshift).unwrap();
            buf.write_f64::<LittleEndian>(box_size_kpc).unwrap();
            for c in center {
                buf.write_f64::<LittleEndian>(c).unwrap();
            }
            buf.write_f64::<LittleEndian>(rvir_kpc).unwrap();
            buf.write_u32::<LittleEndian>(0).unwrap(); // code_id
            if version >= 3 {
                buf.write_u32::<LittleEndian>(flags).unwrap();
            }
            buf
        };

        // 1. Oversized num_cells rejected with InvalidFormat without OOM
        let huge_cells = build_cgs1_header(
            3,
            (MAX_CGS1_CELLS as u64) + 1,
            0.5,
            100.0,
            [0.0, 0.0, 0.0],
            200.0,
            0,
        );
        let err = GasSnapshot::read_cgs1(&huge_cells[..], "huge-cells".into()).unwrap_err();
        assert!(matches!(err, SnapshotError::InvalidFormat(_)), "got {err:?}");

        // 2. Truncated stream with large valid num_cells fails with Io UnexpectedEof without pre-allocating n*4
        let trunc_cells = build_cgs1_header(
            3,
            50_000_000,
            0.5,
            100.0,
            [0.0, 0.0, 0.0],
            200.0,
            0,
        );
        let err = GasSnapshot::read_cgs1(&trunc_cells[..], "trunc-cells".into()).unwrap_err();
        assert!(matches!(err, SnapshotError::Io(_)), "got {err:?}");

        // 3. Non-finite header f64 fields rejected with InvalidFormat
        for bad_hdr in [
            build_cgs1_header(3, 0, f64::NAN, 100.0, [0.0, 0.0, 0.0], 200.0, 0),
            build_cgs1_header(3, 0, 0.5, f64::INFINITY, [0.0, 0.0, 0.0], 200.0, 0),
            build_cgs1_header(3, 0, 0.5, 100.0, [0.0, f64::NEG_INFINITY, 0.0], 200.0, 0),
            build_cgs1_header(3, 0, 0.5, 100.0, [0.0, 0.0, 0.0], f64::NAN, 0),
        ] {
            let err = GasSnapshot::read_cgs1(&bad_hdr[..], "nonfinite-hdr".into()).unwrap_err();
            assert!(matches!(err, SnapshotError::InvalidFormat(_)), "got {err:?}");
        }

        // 4. Non-finite xhat/yhat/lhat rejected with InvalidFormat
        let mut bad_basis = build_cgs1_header(3, 0, 0.5, 100.0, [0.0, 0.0, 0.0], 200.0, 0);
        for v in [1.0, 0.0, 0.0, 0.0, f64::NAN, 0.0, 0.0, 0.0, 1.0] {
            bad_basis.write_f64::<LittleEndian>(v).unwrap();
        }
        bad_basis.write_u64::<LittleEndian>(0).unwrap(); // num_stars
        let err = GasSnapshot::read_cgs1(&bad_basis[..], "nonfinite-basis".into()).unwrap_err();
        assert!(matches!(err, SnapshotError::InvalidFormat(_)), "got {err:?}");

        // 5. Oversized num_stars rejected with InvalidFormat
        let mut huge_stars = build_cgs1_header(3, 0, 0.5, 100.0, [0.0, 0.0, 0.0], 200.0, 0);
        for v in [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0] {
            huge_stars.write_f64::<LittleEndian>(v).unwrap();
        }
        huge_stars
            .write_u64::<LittleEndian>((MAX_CGS1_STARS as u64) + 1)
            .unwrap();
        let err = GasSnapshot::read_cgs1(&huge_stars[..], "huge-stars".into()).unwrap_err();
        assert!(matches!(err, SnapshotError::InvalidFormat(_)), "got {err:?}");

        // 6. Oversized num_bh rejected with InvalidFormat
        let mut huge_bhs = build_cgs1_header(
            3,
            0,
            0.5,
            100.0,
            [0.0, 0.0, 0.0],
            200.0,
            CGS1_FLAG_BLACK_HOLES,
        );
        for v in [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0] {
            huge_bhs.write_f64::<LittleEndian>(v).unwrap();
        }
        huge_bhs.write_u64::<LittleEndian>(0).unwrap(); // num_stars
        huge_bhs
            .write_u64::<LittleEndian>((MAX_CGS1_BHS as u64) + 1)
            .unwrap();
        let err = GasSnapshot::read_cgs1(&huge_bhs[..], "huge-bhs".into()).unwrap_err();
        assert!(matches!(err, SnapshotError::InvalidFormat(_)), "got {err:?}");
    }

    #[test]
    fn test_npz_zip_bomb_and_max_cells_guard() {
        use std::io::Write as _;
        use zip::write::SimpleFileOptions;

        let dir = std::env::temp_dir().join(format!(
            "cgs_npz_bomb_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        // 1. Deflate-compressed NPZ entry exceeding the decompressed byte limit must be rejected.
        let bomb_path = dir.join("bomb.npz");
        {
            let file = File::create(&bomb_path).unwrap();
            let mut zw = zip::ZipWriter::new(file);
            let opts = SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            zw.start_file("x_kpc.npy", opts).unwrap();
            // 256 KiB of zeros compresses to ~300 bytes on disk
            let big = vec![0u8; 256 * 1024];
            zw.write_all(&big).unwrap();
            zw.finish().unwrap();
        }
        let err = GasSnapshot::load_npz_file_with_limits(&bomb_path, 16 * 1024, MAX_CGS1_CELLS, &mut Vec::new())
            .unwrap_err();
        assert!(
            matches!(err, SnapshotError::InvalidFormat(_))
                && err.to_string().contains("exceeds maximum allowed"),
            "unexpected error for ZIP bomb: {err:?}"
        );

        // 2. Valid small NPZ exceeding max_cells must be rejected cleanly.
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
            for &v in vals {
                out.extend_from_slice(&v.to_le_bytes());
            }
            out
        };

        let over_cells_path = dir.join("over_cells.npz");
        {
            let file = File::create(&over_cells_path).unwrap();
            let mut zw = zip::ZipWriter::new(file);
            let opts = SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            let vals = vec![1.0f32; 10];
            let npy = make_npy_f32(&vals);
            for name in ["x_kpc.npy", "y_kpc.npy", "z_kpc.npy"] {
                zw.start_file(name, opts).unwrap();
                zw.write_all(&npy).unwrap();
            }
            zw.finish().unwrap();
        }
        let err_cells = GasSnapshot::load_npz_file_with_limits(
            &over_cells_path,
            MAX_NPZ_ENTRY_BYTES,
            5,
            &mut Vec::new(),
        )
        .unwrap_err();
        assert!(
            matches!(err_cells, SnapshotError::InvalidFormat(_))
                && err_cells.to_string().contains("cell count"),
            "unexpected error for max_cells: {err_cells:?}"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_cgs1_and_npz_particle_sanitization_and_finite_bbox() {
        // 1. CGS1 round-trip with poisoned NaN / Inf / non-positive particle arrays
        let mut snap = GasSnapshot::generate_synthetic_cgm(4, 7);
        snap.x_kpc[0] = f32::NAN;
        snap.y_kpc[1] = f32::INFINITY;
        snap.z_kpc[2] = f32::NEG_INFINITY;
        snap.vx_kms[0] = f32::NAN;
        snap.nh_cm3[0] = -5.0;
        snap.nh_cm3[1] = f32::NAN;
        snap.temp_k[0] = 0.0;
        snap.temp_k[1] = f32::INFINITY;
        snap.hsml_kpc[0] = 0.0;
        snap.hsml_kpc[1] = f32::INFINITY;
        snap.mass_msun[0] = -10.0;
        snap.mass_msun[1] = f32::NAN;
        snap.metallicity_zsun[0] = -1.0;
        snap.x_hi[0] = 2.5;
        snap.x_hi[1] = f32::NAN;
        snap.bx_ug[0] = f32::INFINITY;
        snap.ne_cm3[0] = -3.0;
        snap.sfr_msun_yr[0] = f32::NAN;
        snap.dust_msun[0] = -2.0;

        let bytes = snap.to_cgs1_bytes().unwrap();
        let dec = GasSnapshot::from_cgs1_bytes(&bytes, "poisoned.cgs1".into()).unwrap();
        for i in 0..dec.len() {
            assert!(dec.x_kpc[i].is_finite());
            assert!(dec.y_kpc[i].is_finite());
            assert!(dec.z_kpc[i].is_finite());
            assert!(dec.vx_kms[i].is_finite());
            assert!(dec.nh_cm3[i].is_finite() && dec.nh_cm3[i] > 0.0);
            assert!(dec.temp_k[i].is_finite() && dec.temp_k[i] > 0.0);
            assert!(dec.hsml_kpc[i].is_finite() && dec.hsml_kpc[i] > 0.0);
            assert!(dec.mass_msun[i].is_finite() && dec.mass_msun[i] > 0.0);
            assert!(dec.metallicity_zsun[i].is_finite() && dec.metallicity_zsun[i] >= 0.0);
            assert!(dec.x_hi[i].is_finite() && (0.0..=1.0).contains(&dec.x_hi[i]));
            assert!(dec.bx_ug[i].is_finite());
            assert!(dec.ne_cm3[i].is_finite() && dec.ne_cm3[i] >= 0.0);
            assert!(dec.sfr_msun_yr[i].is_finite() && dec.sfr_msun_yr[i] >= 0.0);
            assert!(dec.dust_msun[i].is_finite() && dec.dust_msun[i] >= 0.0);
        }

        // 2. NPZ with Inf/NaN and >1.8e19 coordinates (which would overflow f32 squaring)
        use std::io::Write;
        use zip::write::SimpleFileOptions;
        let dir = std::env::temp_dir().join(format!(
            "cgs_npz_sanitize_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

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
            for &v in vals {
                out.extend_from_slice(&v.to_le_bytes());
            }
            out
        };

        let npz_path = dir.join("poisoned.npz");
        {
            let file = File::create(&npz_path).unwrap();
            let mut zw = zip::ZipWriter::new(file);
            let opts = SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            for (name, vals) in [
                ("x_kpc.npy", vec![f32::INFINITY, 1.0e25_f32, f32::NAN]),
                ("y_kpc.npy", vec![0.0_f32, 1.0e25_f32, 2.0_f32]),
                ("z_kpc.npy", vec![0.0_f32, 0.0_f32, -1.0_f32]),
                ("nh_cm3.npy", vec![-1.0_f32, f32::NAN, 1.0e-3_f32]),
                ("temp_k.npy", vec![1.0e4_f32; 3]),
                ("hsml_kpc.npy", vec![0.0_f32, f32::INFINITY, 1.0_f32]),
                ("mass_msun.npy", vec![-5.0_f32, f32::NAN, 1.0e4_f32]),
            ] {
                zw.start_file(name, opts).unwrap();
                zw.write_all(&make_npy_f32(&vals)).unwrap();
            }
            zw.finish().unwrap();
        }

        let npz_snap = GasSnapshot::load_npz_file(&npz_path).unwrap();
        assert!(npz_snap.meta.box_size_kpc.is_finite());
        assert!(npz_snap.meta.rvir_kpc.is_finite());
        for i in 0..npz_snap.len() {
            assert!(npz_snap.x_kpc[i].is_finite());
            assert!(npz_snap.nh_cm3[i].is_finite() && npz_snap.nh_cm3[i] > 0.0);
            assert!(npz_snap.hsml_kpc[i].is_finite() && npz_snap.hsml_kpc[i] > 0.0);
            assert!(npz_snap.mass_msun[i].is_finite() && npz_snap.mass_msun[i] > 0.0);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_filter_subvolume_crops_radius_and_respects_budget() {
        let snap = GasSnapshot::generate_synthetic_cgm(256, 7);
        let filter = crate::io::SubvolumeFilter {
            center_kpc: Some([0.0, 0.0, 0.0]),
            radius_kpc: Some(80.0),
            max_cells: Some(40),
        };
        let (sub, stats) = snap.filter_subvolume(&filter);
        assert!(sub.len() <= 40);
        assert_eq!(sub.len(), stats.cells_loaded);
        assert!(stats.cropped_by_radius);
        for i in 0..sub.len() {
            let r = (sub.x_kpc[i].powi(2) + sub.y_kpc[i].powi(2) + sub.z_kpc[i].powi(2)).sqrt();
            assert!(r <= 80.0 + 1e-6, "cell {i} radius {r} exceeded 80 kpc");
        }
    }

    #[test]
    fn test_wave99d_snapshot_synthetic_generators_golden_parity() {
        // Verify algebraic identities used in CGM/ICM/ISM/IGM generators hold to <= 1e-12
        const LN_10: f64 = std::f64::consts::LN_10;
        for &r in &[10.0_f64, 42.5, 135.0, 260.0] {
            let t_ref = (1.0 + r / 200.0).powf(-0.25);
            let t_opt = 1.0 / (1.0 + r * 0.005).sqrt().sqrt();
            assert!((t_ref - t_opt).abs() <= 1e-12 * t_ref);

            let z_ref = (1.0 + r / 100.0).powf(-0.5);
            let z_opt = 1.0 / (1.0 + r * 0.01).sqrt();
            assert!((z_ref - z_opt).abs() <= 1e-12 * z_ref);

            let e12_ref = (-r / 12.0).exp();
            let e12_opt = (-r / 6.0).exp().sqrt();
            assert!((e12_ref - e12_opt).abs() <= 1e-12 * e12_ref.max(1e-30));
        }

        for &od in &[0.25_f64, 3.7, 12.4, 24.9] {
            let ln_od = od.ln();
            let t_whim_ref = 3.5e5 * (od / 10.0).powf(0.6);
            let t_whim_opt = 3.5e5 * (0.6 * (ln_od - LN_10)).exp();
            assert!((t_whim_ref - t_whim_opt).abs() <= 1e-12 * t_whim_ref);

            let z_ref = 0.01 * od.powf(0.4);
            let z_opt = 0.01 * (0.4 * ln_od).exp();
            assert!((z_ref - z_opt).abs() <= 1e-12 * z_ref);

            let b_ref = 0.002 * od.powf(0.67);
            let b_opt = 0.002 * (0.67 * ln_od).exp();
            assert!((b_ref - b_opt).abs() <= 1e-12 * b_ref);
        }

        // Smoke-check all 4 synthetic generators for determinism & finite outputs
        for (a, b) in [
            (
                GasSnapshot::generate_synthetic_cgm(128, 42),
                GasSnapshot::generate_synthetic_cgm(128, 42),
            ),
            (
                GasSnapshot::generate_synthetic_icm(128, 42),
                GasSnapshot::generate_synthetic_icm(128, 42),
            ),
            (
                GasSnapshot::generate_synthetic_ism(128, 42),
                GasSnapshot::generate_synthetic_ism(128, 42),
            ),
            (
                GasSnapshot::generate_synthetic_igm(128, 42),
                GasSnapshot::generate_synthetic_igm(128, 42),
            ),
        ] {
            assert_eq!(a.len(), 128);
            assert_eq!(a.nh_cm3, b.nh_cm3);
            assert_eq!(a.temp_k, b.temp_k);
            assert_eq!(a.bx_ug, b.bx_ug);
            assert!(a.nh_cm3.iter().all(|v| v.is_finite() && *v > 0.0));
            assert!(a.temp_k.iter().all(|v| v.is_finite() && *v > 0.0));
        }
    }

    #[test]
    fn test_load_from_path_accepts_athdf() {
        let python = std::env::var("CGS_PYTHON")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "python3".to_string());
        let has_h5py = std::process::Command::new(&python)
            .args(["-c", "import h5py, numpy"])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !has_h5py {
            return;
        }
        let has_yt = std::process::Command::new(&python)
            .args(["-c", "import yt"])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);

        let dir = std::env::temp_dir().join(format!(
            "cgs-core-athdf-load-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let athdf_path = dir.join("blast.out1.00005.athdf");
        let fixture_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/tests");

        let status = std::process::Command::new(&python)
            .args([
                "-c",
                "import sys, json; sys.path.insert(0, sys.argv[1]); from athdf_fixture import write_athdf; write_athdf(sys.argv[2])",
                fixture_dir.to_str().unwrap(),
                athdf_path.to_str().unwrap(),
            ])
            .status()
            .expect("invoke python to write synthetic .athdf");
        assert!(status.success(), "synthetic .athdf writer failed");

        std::fs::write(
            dir.join("athena_units.json"),
            r#"{"length_unit":[1.0,"kpc"],"mass_unit":[1.0e6,"Msun"],"time_unit":[1.0,"Myr"]}"#,
        )
        .unwrap();

        let res = GasSnapshot::load_from_path(&athdf_path);
        assert!(
            !matches!(res, Err(SnapshotError::UnsupportedExtension(_))),
            "load_from_path must dispatch .athdf to the bridge, got {res:?}"
        );

        if has_yt {
            let snap = res.expect("synthetic .athdf should load via bridge when yt is installed");
            assert_eq!(snap.meta.format, SimFormat::AthenaPP);
            assert_eq!(snap.len(), 1024);
            assert_eq!(snap.meta.redshift, 0.0);
            assert_eq!(snap.meta.eeos_reconstructed_cells, 0);
            assert!(snap.nh_cm3.iter().all(|v| v.is_finite() && *v > 0.0));
            assert!(snap.temp_k.iter().all(|v| v.is_finite() && *v > 0.0));
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cgs1_round_trips_periodic_cosmology_vsys_and_file_basis() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(16)).unwrap();
        snap.meta.periodic = true;
        snap.meta.cosmology = Some(crate::cosmology::FlatLcdmCosmology {
            h0_kms_mpc: 70.4,
            omega_m: 0.2726,
            omega_l: 0.7274,
        });
        snap.meta.vsys_kms = Some([120.5, -45.25, 30.75]);
        let basis = [
            [0.8, 0.6, 0.0],
            [-0.6, 0.8, 0.0],
            [0.0, 0.0, 1.0],
        ];
        snap.meta.file_to_local_basis = Some(basis);

        let bytes = snap.to_cgs1_bytes().expect("serialize cgs1");
        let rt = GasSnapshot::from_cgs1_bytes(&bytes, "rt".to_string()).expect("deserialize cgs1");
        assert!(rt.meta.periodic);
        assert_eq!(rt.meta.cosmology, snap.meta.cosmology);
        assert_eq!(rt.meta.vsys_kms, snap.meta.vsys_kms);
        assert_eq!(rt.meta.file_to_local_basis, Some(basis));
    }

    #[test]
    fn effective_center_periodic_box_rejects_uncentered_corner_and_handles_stars_only() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(64)).unwrap();
        snap.meta.periodic = true;
        snap.meta.box_size_kpc = 100.0;
        snap.meta.center_kpc = [0.0, 0.0, 0.0];
        snap.meta.rvir_kpc = 200.0;
        for i in 0..snap.len() {
            let offset = (i as f32 / snap.len() as f32) * 10.0 - 5.0;
            snap.x_kpc[i] = 50.0 + offset;
            snap.y_kpc[i] = 50.0 + offset;
            snap.z_kpc[i] = 50.0 + offset;
        }
        let c = snap.effective_center_kpc();
        assert!(
            (c[0] - 50.0).abs() < 1.0 && (c[1] - 50.0).abs() < 1.0 && (c[2] - 50.0).abs() < 1.0,
            "periodic [0,100]^3 box centered at [50,50,50] must not return [0,0,0] corner, got {c:?}"
        );

        // Stars-only snapshot with NaN meta.center_kpc and NaN rvir_kpc
        snap.x_kpc.clear();
        snap.y_kpc.clear();
        snap.z_kpc.clear();
        snap.meta.periodic = false;
        snap.meta.center_kpc = [f64::NAN; 3];
        snap.meta.rvir_kpc = f64::NAN;
        snap.stars = Some(StarParticles {
            x_kpc: vec![12.0, 14.0],
            y_kpc: vec![-4.0, -6.0],
            z_kpc: vec![2.0, 4.0],
            hsml_kpc: vec![0.1, 0.1],
            lum_g: vec![1.0, 1.0],
            lum_r: vec![1.0, 1.0],
            lum_i: vec![1.0, 1.0],
            vx_kms: vec![0.0, 0.0],
            vy_kms: vec![0.0, 0.0],
            vz_kms: vec![0.0, 0.0],
            mass_msun: vec![1e6, 1e6],
            age_gyr: Vec::new(),
            metallicity_zsun: Vec::new(),
        });
        let cs = snap.effective_center_kpc();
        assert!(cs.iter().all(|v| v.is_finite()));
        assert!((cs[0] - 13.0).abs() < 1e-6 && (cs[1] + 5.0).abs() < 1e-6 && (cs[2] - 3.0).abs() < 1e-6);
    }

    #[test]
    fn cgs1_read_and_sanitize_particles_clean_element_abundances_nans() {
        let mut raw = GasSnapshot::load_preset("demo-cgm", Some(4)).unwrap();
        raw.element_abundances = Some(ElementAbundances {
            c_frac: vec![f32::NAN, 0.003, -0.1, 0.002],
            n_frac: vec![0.001, f32::INFINITY, 0.001, 1.5],
            o_frac: vec![0.005; 4],
            ne_frac: vec![0.001; 4],
            mg_frac: vec![0.001; 4],
            si_frac: vec![0.001; 4],
            fe_frac: vec![0.001; 4],
            h_frac: vec![f32::NAN, 0.76, 0.76, 0.76],
        });

        let bytes = raw.to_cgs1_bytes().expect("encode cgs1 v4");
        let decoded = GasSnapshot::read_cgs1(&bytes[..], "elem-nan".into()).expect("decode cgs1 v4");
        let mut separate = raw.clone();
        separate.sanitize_particles();

        for s in [&decoded, &separate] {
            let el = s.element_abundances.as_ref().unwrap();
            assert_eq!(el.c_frac[0], 0.0);
            assert_eq!(el.c_frac[2], 0.0);
            assert_eq!(el.n_frac[1], 0.0);
            assert_eq!(el.n_frac[3], 1.0);
            assert_eq!(el.h_frac[0], 0.0);
            assert_eq!(s.meta.sanitized_counts.get("element_abundances.c_frac"), Some(&2));
            assert_eq!(s.meta.sanitized_counts.get("element_abundances.n_frac"), Some(&2));
            assert_eq!(s.meta.sanitized_counts.get("element_abundances.h_frac"), Some(&1));
        }
    }

    fn build_npy_bytes_with_version(
        major: u8,
        raw_descr_expr: &str,
        fortran_order: bool,
        shape: &str,
        raw_payload: &[u8],
    ) -> Vec<u8> {
        let f_str = if fortran_order { "True" } else { "False" };
        let mut hdr = format!(
            "{{'descr': {raw_descr_expr}, 'fortran_order': {f_str}, 'shape': {shape}, }}"
        );
        let prefix_len = if major == 1 { 10 } else { 12 };
        while !(prefix_len + hdr.len() + 1).is_multiple_of(16) {
            hdr.push(' ');
        }
        hdr.push('\n');
        let mut out = Vec::with_capacity(prefix_len + hdr.len() + raw_payload.len());
        out.extend_from_slice(b"\x93NUMPY");
        out.push(major);
        out.push(0);
        if major == 1 {
            out.extend_from_slice(&(hdr.len() as u16).to_le_bytes());
        } else {
            out.extend_from_slice(&(hdr.len() as u32).to_le_bytes());
        }
        out.extend_from_slice(hdr.as_bytes());
        out.extend_from_slice(raw_payload);
        out
    }

    #[test]
    fn test_parse_npy_v2_v3_native_endian_and_rejections() {
        // <f8
        let mut p_lf8 = Vec::new();
        for v in [1.25_f64, -3.5] {
            p_lf8.extend_from_slice(&v.to_le_bytes());
        }
        assert_eq!(
            parse_npy_f32(&build_npy_bytes("<f8", false, "(2,)", &p_lf8)).unwrap(),
            vec![1.25, -3.5]
        );

        // <i4
        let mut p_li4 = Vec::new();
        for v in [-7_i32, 99] {
            p_li4.extend_from_slice(&v.to_le_bytes());
        }
        assert_eq!(
            parse_npy_f32(&build_npy_bytes("<i4", false, "(2,)", &p_li4)).unwrap(),
            vec![-7.0, 99.0]
        );

        // Native-endian =f4 / =f8 / =i4 / =i8
        let mut p_nef4 = Vec::new();
        for v in [2.5_f32, -4.0] {
            p_nef4.extend_from_slice(&v.to_ne_bytes());
        }
        assert_eq!(
            parse_npy_f32(&build_npy_bytes("=f4", false, "(2,)", &p_nef4)).unwrap(),
            vec![2.5, -4.0]
        );
        let mut p_nei8 = Vec::new();
        for v in [7_i64, -8] {
            p_nei8.extend_from_slice(&v.to_ne_bytes());
        }
        assert_eq!(
            parse_npy_f32(&build_npy_bytes("=i8", false, "(2,)", &p_nei8)).unwrap(),
            vec![7.0, -8.0]
        );

        // NPY v2 and v3 headers
        assert_eq!(
            parse_npy_f32(&build_npy_bytes_with_version(2, "'<f4'", false, "(2,)", &p_nef4))
                .unwrap(),
            vec![2.5, -4.0]
        );
        assert_eq!(
            parse_npy_f32(&build_npy_bytes_with_version(3, "'<i4'", false, "(2,)", &p_li4))
                .unwrap(),
            vec![-7.0, 99.0]
        );

        // Reject |O (object/pickle), <f2, <c8
        for bad_descr in ["'|O'", "'<f2'", "'<c8'"] {
            let bytes = build_npy_bytes_with_version(1, bad_descr, false, "(1,)", &[0u8; 8]);
            assert!(
                parse_npy_array(&bytes).is_err(),
                "must reject NPY dtype {bad_descr}"
            );
        }

        // Reject structured dtypes even when containing '<f4' or 'f4' substrings
        for structured in ["[('f4', '<f8')]", "[('x', '<f4'), ('y', '<f4')]"] {
            let bytes = build_npy_bytes_with_version(1, structured, false, "(1,)", &[0u8; 8]);
            assert!(
                parse_npy_array(&bytes).is_err(),
                "must reject structured NPY dtype {structured}"
            );
        }

        // Reject trailing remainder payload bytes (expected 8 bytes + 1..3 trailing bytes)
        let mut with_tail = p_nef4.clone();
        with_tail.push(0xAA);
        assert!(
            parse_npy_array(&build_npy_bytes("<f4", false, "(2,)", &with_tail)).is_err(),
            "must reject 1 trailing remainder byte"
        );
        with_tail.extend_from_slice(&[0xBB, 0xCC]);
        assert!(
            parse_npy_array(&build_npy_bytes("<f4", false, "(2,)", &with_tail)).is_err(),
            "must reject 3 trailing remainder bytes"
        );
    }

    #[test]
    fn test_load_npz_rejects_2d_scalar_and_coordinate_columns_and_supports_load_from_path() {
        use std::io::Write as _;

        let dir = std::env::temp_dir().join(format!(
            "cgs_npz_shape_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();

        let write_npz = |name: &str, entries: &[(&str, Vec<u8>)]| -> PathBuf {
            let path = dir.join(name);
            let f = File::create(&path).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            for (ename, data) in entries {
                zw.start_file(*ename, opts).unwrap();
                zw.write_all(data).unwrap();
            }
            zw.finish().unwrap();
            path
        };

        let f32_bytes = |vals: &[f32]| -> Vec<u8> {
            vals.iter().flat_map(|v| v.to_le_bytes()).collect()
        };

        // 2D (2, 3) x_kpc must be rejected
        let bad_x = write_npz(
            "bad_x_2d.npz",
            &[
                (
                    "x_kpc.npy",
                    build_npy_bytes("<f4", false, "(2, 3)", &f32_bytes(&[1.0; 6])),
                ),
                (
                    "y_kpc.npy",
                    build_npy_bytes("<f4", false, "(6,)", &f32_bytes(&[2.0; 6])),
                ),
                (
                    "z_kpc.npy",
                    build_npy_bytes("<f4", false, "(6,)", &f32_bytes(&[3.0; 6])),
                ),
            ],
        );
        assert!(GasSnapshot::load_npz_file(&bad_x).is_err());

        // 2D (2, 3) scalar nh_cm3 must be rejected
        let bad_nh = write_npz(
            "bad_nh_2d.npz",
            &[
                (
                    "x_kpc.npy",
                    build_npy_bytes("<f4", false, "(6,)", &f32_bytes(&[1.0; 6])),
                ),
                (
                    "y_kpc.npy",
                    build_npy_bytes("<f4", false, "(6,)", &f32_bytes(&[2.0; 6])),
                ),
                (
                    "z_kpc.npy",
                    build_npy_bytes("<f4", false, "(6,)", &f32_bytes(&[3.0; 6])),
                ),
                (
                    "nh_cm3.npy",
                    build_npy_bytes("<f4", false, "(2, 3)", &f32_bytes(&[0.01; 6])),
                ),
            ],
        );
        assert!(GasSnapshot::load_npz_file(&bad_nh).is_err());

        // Valid .npz and CGS1 .bin round-trip through GasSnapshot::load_from_path
        let good_npz = write_npz(
            "valid.npz",
            &[
                (
                    "x_kpc.npy",
                    build_npy_bytes("<f4", false, "(3,)", &f32_bytes(&[1.0, 2.0, 3.0])),
                ),
                (
                    "y_kpc.npy",
                    build_npy_bytes("<f4", false, "(3,)", &f32_bytes(&[0.0, 1.0, -1.0])),
                ),
                (
                    "z_kpc.npy",
                    build_npy_bytes("<f4", false, "(3,)", &f32_bytes(&[0.5, -0.5, 0.0])),
                ),
                (
                    "nh_cm3.npy",
                    build_npy_bytes("<f4", false, "(3,)", &f32_bytes(&[0.01, 0.02, 0.03])),
                ),
                (
                    "temp_k.npy",
                    build_npy_bytes("<f4", false, "(3,)", &f32_bytes(&[1e4, 2e4, 3e4])),
                ),
                (
                    "hsml_kpc.npy",
                    build_npy_bytes("<f4", false, "(3,)", &f32_bytes(&[1e4, 2e4, 3e4])),
                ),
                (
                    "mass_msun.npy",
                    build_npy_bytes("<f4", false, "(3,)", &f32_bytes(&[1e4, 2e4, 3e4])),
                ),
            ],
        );
        let loaded_npz = GasSnapshot::load_from_path(&good_npz).unwrap();
        assert_eq!(loaded_npz.len(), 3);
        assert_eq!(loaded_npz.meta.format, SimFormat::NumpyNpz);

        let bin_path = dir.join("valid_cgs1.bin");
        std::fs::write(&bin_path, loaded_npz.to_cgs1_bytes().unwrap()).unwrap();
        let loaded_bin = GasSnapshot::load_from_path(&bin_path).unwrap();
        assert_eq!(loaded_bin.len(), 3);
        assert_eq!(loaded_bin.meta.format, SimFormat::NumpyNpz);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_cgs1_v4_element_abundances_sanitization_and_invalid_cosmology() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(4)).unwrap();
        snap.element_abundances = Some(ElementAbundances {
            c_frac: vec![f32::NAN, 0.01, -0.5, 1.5],
            n_frac: vec![0.001, f32::INFINITY, 0.002, 0.003],
            o_frac: vec![0.005; 4],
            ne_frac: vec![0.001; 4],
            mg_frac: vec![0.0005; 4],
            si_frac: vec![0.0005; 4],
            fe_frac: vec![0.001; 4],
            h_frac: vec![0.75, -0.2, 1.4, f32::NEG_INFINITY],
        });
        // Negative omega_m in serialized CGS1 v4 trailer must be rejected on read
        snap.meta.cosmology = Some(crate::cosmology::FlatLcdmCosmology {
            h0_kms_mpc: 67.74,
            omega_m: -0.3,
            omega_l: 1.3,
        });

        let bytes = snap.to_cgs1_bytes().unwrap();
        let rt = GasSnapshot::from_cgs1_bytes(&bytes, "poisoned".into()).unwrap();
        assert_eq!(
            rt.meta.cosmology, None,
            "negative omega_m must be rejected by read_cgs1"
        );
        let el = rt.element_abundances.as_ref().unwrap();
        assert_eq!(el.c_frac, vec![0.0, 0.01, 0.0, 1.0]);
        assert_eq!(el.n_frac, vec![0.001, 0.0, 0.002, 0.003]);
        assert_eq!(el.h_frac, vec![0.75, 0.0, 1.0, 0.0]);
        assert_eq!(rt.meta.sanitized_counts.get("element_abundances.c_frac"), Some(&3));
        assert_eq!(rt.meta.sanitized_counts.get("element_abundances.n_frac"), Some(&1));
        assert_eq!(rt.meta.sanitized_counts.get("element_abundances.h_frac"), Some(&3));

        // Direct sanitize_particles() also sanitizes element_abundances and updates sanitized_counts
        let mut direct = snap.clone();
        direct.meta.sanitized_counts.clear();
        direct.sanitize_particles();
        let direct_el = direct.element_abundances.as_ref().unwrap();
        assert_eq!(direct_el.c_frac, vec![0.0, 0.01, 0.0, 1.0]);
        assert_eq!(direct_el.h_frac, vec![0.75, 0.0, 1.0, 0.0]);
        assert_eq!(
            direct.meta.sanitized_counts.get("element_abundances.c_frac"),
            Some(&3)
        );
        assert_eq!(
            direct.meta.sanitized_counts.get("element_abundances.h_frac"),
            Some(&3)
        );
    }

    #[test]
    fn r23_read_cgs1_rejects_malformed_cosmology_trailers() {
        let base = GasSnapshot::load_preset("demo-cgm", Some(16)).unwrap();

        // Valid flat cosmology round-trips intact.
        let mut valid = base.clone();
        valid.meta.cosmology = crate::cosmology::FlatLcdmCosmology::from_header(0.702, 0.272, 0.728);
        let mut buf = Vec::new();
        valid.write_cgs1(&mut buf).unwrap();
        let decoded = GasSnapshot::read_cgs1(buf.as_slice(), "valid".into()).unwrap();
        assert_eq!(decoded.meta.cosmology, valid.meta.cosmology);

        // Malformed trailers (zeroed, negative, non-flat, out-of-range H0) must decode to None.
        let bad_cases = [
            crate::cosmology::FlatLcdmCosmology { h0_kms_mpc: 70.0, omega_m: 0.0, omega_l: 0.0 },
            crate::cosmology::FlatLcdmCosmology { h0_kms_mpc: 70.0, omega_m: -0.3, omega_l: 1.3 },
            crate::cosmology::FlatLcdmCosmology { h0_kms_mpc: 70.0, omega_m: 0.3, omega_l: 0.5 },
            crate::cosmology::FlatLcdmCosmology { h0_kms_mpc: 250.0, omega_m: 0.3, omega_l: 0.7 },
        ];
        for bad in bad_cases {
            let mut s = base.clone();
            s.meta.cosmology = Some(bad);
            let mut bytes = Vec::new();
            s.write_cgs1(&mut bytes).unwrap();
            let rt = GasSnapshot::read_cgs1(bytes.as_slice(), "bad".into()).unwrap();
            assert_eq!(
                rt.meta.cosmology, None,
                "malformed CGS1 cosmology trailer {bad:?} must be rejected to None"
            );
        }
    }

    #[test]
    fn sim_format_swift_code_id_and_eeos_floor_match_eagle() {
        assert_eq!(SimFormat::Swift.to_code_id(), 13);
        assert_eq!(SimFormat::from_code_id(13), SimFormat::Swift);
        assert!(SimFormat::Swift.uses_eeos());
        assert!(!SimFormat::Swift.is_cartesian_grid());
        for z in [0.1, 1.0, 1.5, 3.0] {
            assert_eq!(
                SimFormat::Swift.eeos_sf_nh_floor_cm3(z),
                SimFormat::Eagle.eeos_sf_nh_floor_cm3(z)
            );
        }
        assert!(SimFormat::Swift.eeos_sf_nh_floor_cm3(1.5) < EEOS_SF_NH_FLOOR_CM3 as f64);
    }

    #[test]
    fn cgs1_roundtrips_periodic_origin_and_crop_radius_kpc() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(32)).unwrap();
        snap.meta.periodic = true;
        snap.meta.box_size_kpc = 200.0;
        snap.meta.periodic_origin_kpc = Some([-100.0, -100.0, -100.0]);
        snap.meta.crop_radius_kpc = Some(75.0);
        assert!((snap.meta.view_extent_kpc() - 150.0).abs() < 1e-12);

        let bytes = snap.to_cgs1_bytes().unwrap();
        let decoded = GasSnapshot::from_cgs1_bytes(&bytes, "rt".into()).unwrap();
        assert!(decoded.meta.periodic);
        assert_eq!(decoded.meta.box_size_kpc, 200.0);
        assert_eq!(decoded.meta.periodic_origin_kpc, Some([-100.0, -100.0, -100.0]));
        assert_eq!(decoded.meta.crop_radius_kpc, Some(75.0));
        assert!((decoded.meta.view_extent_kpc() - 150.0).abs() < 1e-12);
    }

    #[test]
    fn test_simba_pressurized_ism_sf_gas_model_and_overrides() {
        // Per-format SF-gas model metadata
        assert_eq!(SimFormat::Simba.sf_gas_model(), SfGasModel::SimbaPressurizedIsm);
        assert_eq!(SimFormat::ArepoTng.sf_gas_model(), SfGasModel::SpringelHernquist03);
        assert_eq!(SimFormat::Eagle.sf_gas_model(), SfGasModel::EaglePolytrope);
        assert_eq!(SimFormat::Swift.sf_gas_model(), SfGasModel::EaglePolytrope);
        assert_eq!(SimFormat::GizmoFire.sf_gas_model(), SfGasModel::None);
        assert_eq!(SimFormat::Ramses.sf_gas_model(), SfGasModel::None);
        assert!((SimFormat::Simba.eeos_sf_nh_floor_cm3(1.0) - SIMBA_ISM_NH_THRESHOLD_CM3 as f64).abs() < 1e-12);
        assert!((SimFormat::ArepoTng.eeos_sf_nh_floor_cm3(1.0) - EEOS_SF_NH_FLOOR_CM3 as f64).abs() < 1e-12);

        // With per-cell SFR:
        // 0: n_H = 0.10 (between TNG 0.085 and SIMBA 0.13), SFR > 0 -> untouched in SIMBA, clamped to 1e3 K in TNG
        // 1: n_H = 3.0 (>= 0.13), SFR > 0, T = 3e4 K -> clamped to 1e4 K in SIMBA, 1e3 K in TNG
        // 2: n_H = 3.0 (>= 0.13), SFR > 0, T = 5e3 K -> already cooler than 1e4 K, stays 5e3 K in SIMBA
        // 3: n_H = 3.0 (>= 0.13), SFR = 0, T = 1e6 K -> non-SF hot dense gas untouched in both
        let mut simba = GasSnapshot::generate_synthetic_cgm(4, 99);
        simba.meta.format = SimFormat::Simba;
        simba.nh_cm3.copy_from_slice(&[0.10, 3.0, 3.0, 3.0]);
        simba.temp_k.copy_from_slice(&[2.0e4, 3.0e4, 5.0e3, 1.0e6]);
        simba.sfr_msun_yr.copy_from_slice(&[0.02, 0.5, 0.1, 0.0]);
        simba.x_hi.copy_from_slice(&[0.4, 0.005, 0.9, 1e-6]);

        let mut tng = simba.clone();
        tng.meta.format = SimFormat::ArepoTng;

        assert_eq!(simba.apply_eeos_cold_phase(), 2);
        assert_eq!(simba.temp_k, [2.0e4, SIMBA_ISM_TCOLD_K, 5.0e3, 1.0e6]);
        // SIMBA SF cells above 0.13 cm^-3 bypass Grackle's floor-T x_HI; below 0.13 keeps snapshot x_HI
        assert!(simba.snapshot_x_hi(0).is_some());
        assert!(simba.snapshot_x_hi(1).is_none());
        assert!(simba.snapshot_x_hi(2).is_none());
        assert!(simba.snapshot_x_hi(3).is_some());

        // TNG retains exact SH03 behavior (0.085 cm^-3 floor, 1e3 K clamp)
        assert_eq!(tng.apply_eeos_cold_phase(), 3);
        assert_eq!(tng.temp_k, [EEOS_TCOLD_K, EEOS_TCOLD_K, EEOS_TCOLD_K, 1.0e6]);

        // Without per-cell SFR: SIMBA selects n_H >= 0.13 AND within 0.5 dex of T_floor(n_H)
        let mut simba_nosfr = GasSnapshot::generate_synthetic_cgm(4, 101);
        simba_nosfr.meta.format = SimFormat::Simba;
        simba_nosfr.sfr_msun_yr.clear();
        // 0: n_H = 0.11 (< 0.13) -> untouched
        // 1: n_H = 1.0, T = 2.5e4 K (within 0.5 dex of T_floor(1.0) = 1.97e4 K) -> clamped to 1e4 K
        // 2: n_H = 1.0, T = 1.0e6 K (> 0.5 dex above T_floor -> hot feedback/wind gas) -> untouched
        // 3: n_H = 10.0, T = 5.0e4 K (within 0.5 dex of T_floor(10.0) = 4.25e4 K) -> clamped to 1e4 K
        simba_nosfr.nh_cm3.copy_from_slice(&[0.11, 1.0, 1.0, 10.0]);
        simba_nosfr.temp_k.copy_from_slice(&[1.5e4, 2.5e4, 1.0e6, 5.0e4]);
        assert_eq!(simba_nosfr.apply_eeos_cold_phase(), 2);
        assert_eq!(simba_nosfr.temp_k, [1.5e4, SIMBA_ISM_TCOLD_K, 1.0e6, SIMBA_ISM_TCOLD_K]);
        // Idempotent after clamping
        assert!(!simba_nosfr.is_eeos_star_forming(0));
        assert!(simba_nosfr.is_eeos_star_forming(1));
        assert!(!simba_nosfr.is_eeos_star_forming(2));
        assert!(simba_nosfr.is_eeos_star_forming(3));

        // Explicit override API: SfGasModel::None disables clamping; SpringelHernquist03 opts into 1e3 K
        let mut raw_override = GasSnapshot::generate_synthetic_cgm(2, 102);
        raw_override.meta.format = SimFormat::Simba;
        raw_override.nh_cm3.copy_from_slice(&[3.0, 0.10]);
        raw_override.temp_k.copy_from_slice(&[3.0e4, 2.0e4]);
        raw_override.sfr_msun_yr.copy_from_slice(&[0.5, 0.1]);
        assert_eq!(raw_override.apply_eeos_cold_phase_with_model(SfGasModel::None), 0);
        assert_eq!(raw_override.temp_k, [3.0e4, 2.0e4]);
        assert_eq!(
            raw_override.apply_eeos_cold_phase_with_model(SfGasModel::SpringelHernquist03),
            2
        );
        assert_eq!(raw_override.temp_k, [EEOS_TCOLD_K, EEOS_TCOLD_K]);
    }
}
