//! Pure-Rust Multi-Format, Multi-File & Out-of-Core IO Core (Wave 17).
//!
//! Provides fast, zero-dependency (no `libhdf5` or external FITS library) discovery and
//! out-of-core indexing across:
//! - Multi-file cosmological snapshot directories (`snapdir_600/`, `snapshot_600.0.hdf5`)
//! - Single-file HDF5 snapshots & cutouts (AREPO/TNG, GIZMO/FIRE-2, SIMBA, EAGLE, SWIFT, Gadget-4)
//! - Pure-Rust 2D/3D/4D FITS datacubes (with degenerate trailing axis squeeze & WCS metadata)
//! - NumPy `.npz` / `.npy` archives and native `CGS1` `.cgs-snap` binaries
//! - 63-bit Morton Z-order spatial brick directories (`.cgs-idx`)

pub mod brick_index;
pub mod fits_loader;
pub mod fits_writer;
pub mod ifu;
pub mod multifile;
pub mod schema;
pub mod temet_spectra;
pub mod trident;

pub use brick_index::{
    morton3_decode, morton3_encode, morton3_from_pos, BrickDirectory, ShardFingerprint,
    SpatialBrick, CGS_IDX_MAGIC, CGS_IDX_VERSION, CGS_IDX_VERSION_V1, MORTON3_MAX_COORD,
};
pub use fits_loader::{
    inspect_fits_header, load_fits_cube, parse_fits_cube_from_bytes,
    parse_fits_header_from_reader, FitsCube3D, FitsHeader, FITS_BLOCK_BYTES, FITS_CARD_BYTES,
};
pub use fits_writer::{
    format_spectrum_ascii, write_image_fits_2d, write_spectrum_fits_1d, ImageFitsMeta,
    SpectrumExportMeta,
};
pub use ifu::{IfuCube, IfuMetadata, MomentMaps, SpaxelSpectrum, SpectralAxis};
pub use multifile::{
    attach_brick_cull_args, build_brick_directory_from_snapshot, build_sidecar_index,
    canonical_sidecar_index_path, collect_shard_fingerprints, detect_amr_output,
    detect_enzo_param_file, filter_snapshot_subvolume, filter_snapshot_subvolume_with_bbox,
    find_sidecar_index, load_hdf5_subvolume, load_multifile_subvolume,
    load_multifile_subvolume_with_bbox, periodic_delta, periodic_displacement, periodic_dist_sq,
    plan_brick_index_culling, plan_brick_index_culling_for_bbox, resolve_snapshot_shards,
    write_sidecar_index_for_shard_set, BrickCullPlan, CellRange, ElementAbundancesChunk, FileFormat, HaloCells,
    SnapshotShardSet, StreamingLoadStats, SubvolumeChunkAccumulator, SubvolumeFilter,
    TempBrickRangesFile, DEFAULT_STREAM_CHUNK_CELLS, MAX_INLINE_BRICK_RANGES_BYTES,
};
pub use schema::{
    CanonicalField, DiscoveredField, FieldAliasTable, PartTypeCounts, ResolvedFieldMap,
    SimCodeKind,
};
pub use temet_spectra::{
    build_abs_spectra_api_path, build_abs_spectra_filename, build_integral_api_path,
    build_integral_filename, build_local_combined_filename, build_voronoi_sightline_api_path,
    build_voronoi_sightline_filename, ckpc_h_to_physical_kpc, map_temet_line_to_ion,
    match_uniform_fullbox_rays, normalize_dir3, obs_ew_to_rest_ew_angstrom,
    obs_wave_grid_to_velocity_kms, obs_wave_to_velocity_kms, parse_salsa_filename,
    parse_temet_spectrum_json, periodic_impact_parameter_2d_kpc, periodic_min_image,
    physical_kpc_to_ckpc_h, salsa_epoch_by_redshift, salsa_epoch_by_tng_snapshot,
    salsa_instrument_spec, salsa_integral_field_spec, salsa_ion_spec, salsa_line_spec,
    salsa_registry_catalog, salsa_sightline_config_spec, salsa_simulation_spec,
    temet_line_rest_wavelength_a, temet_payload_to_ion_spectra, temet_ray_to_cutout_rayspec,
    uniform_fullbox_ray_index, uniform_fullbox_ray_pos, CutoutRayGeometry, ParsedSalsaFilename,
    SalsaEpochSpec, SalsaInstrumentSpec, SalsaIntegralFieldSpec, SalsaIonSpec, SalsaLineSpec,
    SalsaRegistryCatalog, SalsaSightlineConfigSpec, SalsaSimulationSpec, TemetConvertedLine,
    TemetLineRawData, TemetSingleSpectrumPayload, UniformGridRayMatch, C_LIGHT_KMS as TEMET_C_KMS,
    SALSA_FULLBOX_TILES_PER_DIM, SALSA_INSTRUMENTS, SALSA_INTEGRAL_FIELDS, SALSA_IONS,
    SALSA_LINES, SALSA_REDSHIFTS, SALSA_SIGHTLINE_CONFIGS, SALSA_SIMULATIONS, TNG_LITTLE_H,
};
pub use trident::{
    map_trident_ion_field, parse_trident_lightray_json, trident_lightray_to_raycast,
    TridentLightRayPayload,
};

use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::Instant;
use thiserror::Error;

/// Standard 8-byte HDF5 superblock magic signature (`\x89HDF\r\n\x1a\n`).
pub const HDF5_SIGNATURE: &[u8; 8] = b"\x89HDF\r\n\x1a\n";

/// Threshold above which HDF5 datasets recommend out-of-core sub-box streaming (1.5 GiB).
pub const STREAMING_THRESHOLD_BYTES: u64 = 1_610_612_736;

/// Unified error type for pure-Rust IO discovery, FITS decoding, and brick indexing.
#[derive(Debug, Error)]
pub enum IoError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("path does not exist: {0}")]
    PathNotFound(PathBuf),
    #[error("unsupported dataset format: {0}")]
    UnsupportedFormat(PathBuf),
    #[error("no supported simulation shards found in directory: {0}")]
    NoShardsFound(PathBuf),
    #[error("directory {0} holds several snapshots, pick one file: {1:?}")]
    AmbiguousDirectory(PathBuf, Vec<PathBuf>),
    #[error("invalid FITS file: {0}")]
    InvalidFits(String),
    #[error("invalid .cgs-idx spatial index: {0}")]
    InvalidIndex(String),
    #[error("invalid HDF5 file (missing superblock signature): {0}")]
    InvalidHdf5(PathBuf),
    #[error("invalid CGS1 file: {0}")]
    InvalidCgs1(String),
    #[error("ZIP/NPZ error: {0}")]
    Zip(#[from] zip::result::ZipError),
}

/// Recommended loading strategy based on dataset format and estimated memory footprint.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum RecommendedLoadMode {
    /// Dataset fits comfortably in RAM for direct full-snapshot load.
    InCore,
    /// Large or multi-file dataset: stream frustum/sub-box bricks out of core.
    StreamingSubbox,
    /// Uniform regular grid (e.g. FITS datacube): direct 3D texture / slice upload.
    DirectGrid,
}

/// Unified header-only manifest returned by [`inspect_path_fast`].
///
/// For FITS cubes and NPZ archives, metadata and discovered fields are populated
/// natively in pure Rust. For HDF5 single/multi-file datasets, shard topology, byte size,
/// superblock validation, and streaming recommendation are populated natively in `< 5 ms`,
/// ready for optional server-side HDF5 attribute/field enrichment.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SimulationManifest {
    pub format: FileFormat,
    pub sim_code: SimCodeKind,
    pub display_name: String,
    pub root_path: PathBuf,
    pub shard_count: usize,
    pub shards: Vec<PathBuf>,
    pub total_bytes: u64,
    pub part_types: PartTypeCounts,
    pub redshift: Option<f64>,
    pub box_size_kpc: Option<f64>,
    pub fields: Vec<DiscoveredField>,
    pub grid_dims: Option<[usize; 3]>,
    pub is_multifile: bool,
    pub estimated_ram_gb: f64,
    pub recommended_mode: RecommendedLoadMode,
    pub fits_header: Option<FitsHeader>,
    pub inspect_ms: f64,
}

/// Check for the HDF5 8-byte superblock signature at standard HDF5 offsets
/// (0, 512, 1024, 2048, or 4096 bytes).
fn verify_hdf5_signature(path: &Path) -> Result<(), IoError> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    let mut sig = [0u8; 8];
    for offset in [0u64, 512, 1024, 2048, 4096] {
        if offset + 8 > len {
            break;
        }
        file.seek(SeekFrom::Start(offset))?;
        file.read_exact(&mut sig)?;
        if &sig == HDF5_SIGNATURE {
            return Ok(());
        }
    }
    Err(IoError::InvalidHdf5(path.to_path_buf()))
}

/// Inspect an `.npz` zip archive's entry names without decompressing array payloads.
///
/// Only advertises columns that `GasSnapshot::load_npz_file_with_limits` actually loads in
/// physical units; simulation-native code-unit names (`Density`, `Metallicity`, `Masses`,
/// `SmoothingLength`, `cell_radius_kpc`) are refused by the NPZ loader and omitted here.
fn inspect_npz_fields(path: &Path) -> Result<Vec<DiscoveredField>, IoError> {
    let file = File::open(path)?;
    let mut archive = zip::ZipArchive::new(file)?;
    let mut entry_names = Vec::with_capacity(archive.len());
    for i in 0..archive.len() {
        let entry = archive.by_index(i)?;
        entry_names.push(entry.name()?.to_string());
    }

    let find_entry = |candidates: &[&str]| -> Option<String> {
        for &cand in candidates {
            let key = format!("{cand}.npy");
            if let Some(hit) = entry_names.iter().find(|e| **e == key || **e == cand) {
                return Some(hit.clone());
            }
        }
        None
    };

    let mut out = Vec::new();
    let mut push_cf = |cf: CanonicalField, source_path: String| {
        out.push(DiscoveredField {
            canonical: cf.key().to_string(),
            source_path,
            dtype: "unknown".to_string(),
            components: cf.default_components(),
            units_hint: cf.default_units_hint().to_string(),
        });
    };

    if let (Some(x), Some(_y), Some(_z)) = (
        find_entry(&["x_kpc"]),
        find_entry(&["y_kpc"]),
        find_entry(&["z_kpc"]),
    ) {
        push_cf(CanonicalField::Coordinates, x);
    } else if let (Some(x), Some(_y), Some(_z)) = (
        find_entry(&["x"]),
        find_entry(&["y"]),
        find_entry(&["z"]),
    ) {
        push_cf(CanonicalField::Coordinates, x);
    } else if let Some(coords) = find_entry(&["Coordinates", "pos", "positions"]) {
        push_cf(CanonicalField::Coordinates, coords);
    }

    if let (Some(vx), Some(_vy), Some(_vz)) = (
        find_entry(&["vx_kms"]),
        find_entry(&["vy_kms"]),
        find_entry(&["vz_kms"]),
    ) {
        push_cf(CanonicalField::Velocity, vx);
    } else if let (Some(vx), Some(_vy), Some(_vz)) = (
        find_entry(&["vx"]),
        find_entry(&["vy"]),
        find_entry(&["vz"]),
    ) {
        push_cf(CanonicalField::Velocity, vx);
    } else if let Some(vels) = find_entry(&["Velocities", "vel", "velocities"]) {
        push_cf(CanonicalField::Velocity, vels);
    }

    for (cf, candidates) in [
        (CanonicalField::Mass, &["mass_msun", "mass"][..]),
        (CanonicalField::Density, &["nh_cm3", "nH", "nh"][..]),
        (CanonicalField::Temperature, &["temp_k", "Temperature", "T"][..]),
        (CanonicalField::Metallicity, &["metallicity_zsun", "Z", "Z_Zsun"][..]),
        (CanonicalField::SmoothingLength, &["hsml_kpc", "hsml"][..]),
        (
            CanonicalField::NeutralHydrogen,
            &["x_hi", "NeutralHydrogenAbundance", "xHI"][..],
        ),
    ] {
        if let Some(hit) = find_entry(candidates) {
            push_cf(cf, hit);
        }
    }

    Ok(out)
}

fn sim_code_from_sim_format(fmt: crate::snapshot::SimFormat) -> SimCodeKind {
    use crate::snapshot::SimFormat;
    match fmt {
        SimFormat::ArepoTng => SimCodeKind::ArepoTng,
        SimFormat::Gadget4 => SimCodeKind::Gadget4,
        SimFormat::GizmoFire => SimCodeKind::GizmoFire,
        SimFormat::Simba => SimCodeKind::Simba,
        SimFormat::Eagle => SimCodeKind::Eagle,
        SimFormat::Swift => SimCodeKind::Swift,
        SimFormat::AthenaPP => SimCodeKind::AthenaGrid,
        SimFormat::Ramses => SimCodeKind::RamsesAmr,
        SimFormat::Enzo => SimCodeKind::EnzoGrid,
        SimFormat::NumpyNpz => SimCodeKind::NumpyNpz,
        SimFormat::FitsCube => SimCodeKind::FitsCube,
        SimFormat::YtGeneric => SimCodeKind::YtGeneric,
        SimFormat::CgsBinary | SimFormat::Synthetic => SimCodeKind::CgsBinary,
    }
}

fn cgs1_discovered_fields(version: u32, flags: u32) -> Vec<DiscoveredField> {
    use crate::snapshot::{
        CGS1_FLAG_BFIELD, CGS1_FLAG_DUST, CGS1_FLAG_ELEMENT_ABUNDANCES,
        CGS1_FLAG_H_MASS_FRACTION, CGS1_FLAG_NE, CGS1_FLAG_SFR,
    };
    let mut fields = vec![
        DiscoveredField {
            canonical: CanonicalField::Coordinates.key().to_string(),
            source_path: "x_kpc,y_kpc,z_kpc".to_string(),
            dtype: "float32".to_string(),
            components: 3,
            units_hint: "kpc".to_string(),
        },
        DiscoveredField {
            canonical: CanonicalField::Velocity.key().to_string(),
            source_path: "vx_kms,vy_kms,vz_kms".to_string(),
            dtype: "float32".to_string(),
            components: 3,
            units_hint: "km/s".to_string(),
        },
        DiscoveredField {
            canonical: CanonicalField::Density.key().to_string(),
            source_path: "nh_cm3".to_string(),
            dtype: "float32".to_string(),
            components: 1,
            units_hint: "cm^-3".to_string(),
        },
        DiscoveredField {
            canonical: CanonicalField::Temperature.key().to_string(),
            source_path: "temp_k".to_string(),
            dtype: "float32".to_string(),
            components: 1,
            units_hint: "K".to_string(),
        },
        DiscoveredField {
            canonical: CanonicalField::Metallicity.key().to_string(),
            source_path: "metallicity_zsun".to_string(),
            dtype: "float32".to_string(),
            components: 1,
            units_hint: "Z_sun".to_string(),
        },
        DiscoveredField {
            canonical: CanonicalField::SmoothingLength.key().to_string(),
            source_path: "hsml_kpc".to_string(),
            dtype: "float32".to_string(),
            components: 1,
            units_hint: "kpc".to_string(),
        },
        DiscoveredField {
            canonical: CanonicalField::Mass.key().to_string(),
            source_path: "mass_msun".to_string(),
            dtype: "float32".to_string(),
            components: 1,
            units_hint: "Msun".to_string(),
        },
        DiscoveredField {
            canonical: CanonicalField::NeutralHydrogen.key().to_string(),
            source_path: "x_hi".to_string(),
            dtype: "float32".to_string(),
            components: 1,
            units_hint: "dimensionless".to_string(),
        },
    ];
    if version >= 3 {
        if flags & CGS1_FLAG_BFIELD != 0 {
            fields.push(DiscoveredField {
                canonical: CanonicalField::MagneticField.key().to_string(),
                source_path: "bx_ug,by_ug,bz_ug".to_string(),
                dtype: "float32".to_string(),
                components: 3,
                units_hint: "uG".to_string(),
            });
        }
        if flags & CGS1_FLAG_NE != 0 {
            fields.push(DiscoveredField {
                canonical: "ne_cm3".to_string(),
                source_path: "ne_cm3".to_string(),
                dtype: "float32".to_string(),
                components: 1,
                units_hint: "cm^-3".to_string(),
            });
        }
        if flags & CGS1_FLAG_SFR != 0 {
            fields.push(DiscoveredField {
                canonical: CanonicalField::StarFormationRate.key().to_string(),
                source_path: "sfr_msun_yr".to_string(),
                dtype: "float32".to_string(),
                components: 1,
                units_hint: "Msun/yr".to_string(),
            });
        }
        if flags & CGS1_FLAG_DUST != 0 {
            fields.push(DiscoveredField {
                canonical: CanonicalField::DustMass.key().to_string(),
                source_path: "dust_msun".to_string(),
                dtype: "float32".to_string(),
                components: 1,
                units_hint: "Msun".to_string(),
            });
        }
        if version >= 4 && (flags & CGS1_FLAG_ELEMENT_ABUNDANCES != 0) {
            let has_h = flags & CGS1_FLAG_H_MASS_FRACTION != 0;
            fields.push(DiscoveredField {
                canonical: "element_abundances".to_string(),
                source_path: if has_h {
                    "c_frac..fe_frac,h_frac".to_string()
                } else {
                    "c_frac..fe_frac".to_string()
                },
                dtype: "float32".to_string(),
                components: if has_h { 8 } else { 7 },
                units_hint: "mass_fraction".to_string(),
            });
        }
    }
    fields
}

/// Fast pure-Rust header-only path inspection (`< 5 ms` typical).
///
/// - Resolves multi-file directories (`snapdir_XXX/`), individual shards (`snapshot_600.0.hdf5`),
///   or single files (`.hdf5`, `.h5`, `.fits`, `.fit`, `.npz`, `.npy`, `.cgs-snap`).
/// - Parses FITS headers natively in Rust (dimensions, WCS, unit, object, degenerate axis squeeze).
/// - Validates HDF5 superblock magic on shard 0 without touching bulk particle arrays.
/// - Inspects `.npz` entry names to populate discovered fields.
pub fn inspect_path_fast(path: &Path) -> Result<SimulationManifest, IoError> {
    let t0 = Instant::now();
    let shard_set = resolve_snapshot_shards(path)?;
    let bytes_gib = (shard_set.total_bytes as f64) / (1024.0 * 1024.0 * 1024.0);

    match shard_set.format {
        FileFormat::Fits => {
            let hdr = inspect_fits_header(&shard_set.shards[0])?;
            let [nx, ny, nz] = hdr.dims_3d;
            let f32_bytes = (nx as u64)
                .saturating_mul(ny as u64)
                .saturating_mul(nz as u64)
                .saturating_mul(4);
            let estimated_ram_gb = (f32_bytes as f64) / (1024.0 * 1024.0 * 1024.0);
            let display_name = if !hdr.object.is_empty() {
                hdr.object.clone()
            } else {
                shard_set.display_name.clone()
            };
            let fields = vec![DiscoveredField {
                canonical: "flux".to_string(),
                source_path: "PRIMARY".to_string(),
                dtype: hdr.dtype_label().to_string(),
                components: 1,
                units_hint: hdr.unit.clone(),
            }];

            Ok(SimulationManifest {
                format: shard_set.format,
                sim_code: SimCodeKind::FitsCube,
                display_name,
                root_path: shard_set.root_path,
                shard_count: shard_set.shards.len(),
                shards: shard_set.shards,
                total_bytes: shard_set.total_bytes,
                part_types: PartTypeCounts::default(),
                redshift: None,
                box_size_kpc: None,
                fields,
                grid_dims: Some(hdr.dims_3d),
                is_multifile: false,
                estimated_ram_gb,
                recommended_mode: RecommendedLoadMode::DirectGrid,
                fits_header: Some(hdr),
                inspect_ms: t0.elapsed().as_secs_f64() * 1000.0,
            })
        }

        FileFormat::Hdf5 => {
            verify_hdf5_signature(&shard_set.shards[0])?;
            // Conservative SoA + spatial-index RAM heuristic for HDF5 particle datasets
            let estimated_ram_gb = bytes_gib * 1.5;
            let recommended_mode = if shard_set.is_multifile
                || shard_set.total_bytes > STREAMING_THRESHOLD_BYTES
            {
                RecommendedLoadMode::StreamingSubbox
            } else {
                RecommendedLoadMode::InCore
            };

            Ok(SimulationManifest {
                format: shard_set.format,
                sim_code: SimCodeKind::GenericHdf5,
                display_name: shard_set.display_name,
                root_path: shard_set.root_path,
                shard_count: shard_set.shards.len(),
                shards: shard_set.shards,
                total_bytes: shard_set.total_bytes,
                part_types: PartTypeCounts::default(),
                redshift: None,
                box_size_kpc: None,
                fields: Vec::new(),
                grid_dims: None,
                is_multifile: shard_set.is_multifile,
                estimated_ram_gb,
                recommended_mode,
                fits_header: None,
                inspect_ms: t0.elapsed().as_secs_f64() * 1000.0,
            })
        }

        FileFormat::Npz => {
            let fields = inspect_npz_fields(&shard_set.shards[0])?;
            let estimated_ram_gb = bytes_gib * 2.0;
            let recommended_mode = if shard_set.total_bytes > STREAMING_THRESHOLD_BYTES {
                RecommendedLoadMode::StreamingSubbox
            } else {
                RecommendedLoadMode::InCore
            };

            Ok(SimulationManifest {
                format: shard_set.format,
                sim_code: SimCodeKind::NumpyNpz,
                display_name: shard_set.display_name,
                root_path: shard_set.root_path,
                shard_count: shard_set.shards.len(),
                shards: shard_set.shards,
                total_bytes: shard_set.total_bytes,
                part_types: PartTypeCounts::default(),
                redshift: None,
                box_size_kpc: None,
                fields,
                grid_dims: None,
                is_multifile: false,
                estimated_ram_gb,
                recommended_mode,
                fits_header: None,
                inspect_ms: t0.elapsed().as_secs_f64() * 1000.0,
            })
        }

        FileFormat::Npy => Ok(SimulationManifest {
            format: shard_set.format,
            sim_code: SimCodeKind::NumpyNpz,
            display_name: shard_set.display_name,
            root_path: shard_set.root_path,
            shard_count: shard_set.shards.len(),
            shards: shard_set.shards,
            total_bytes: shard_set.total_bytes,
            part_types: PartTypeCounts::default(),
            redshift: None,
            box_size_kpc: None,
            fields: Vec::new(),
            grid_dims: None,
            is_multifile: false,
            estimated_ram_gb: bytes_gib * 1.2,
            recommended_mode: if shard_set.total_bytes > STREAMING_THRESHOLD_BYTES {
                RecommendedLoadMode::StreamingSubbox
            } else {
                RecommendedLoadMode::InCore
            },
            fits_header: None,
            inspect_ms: t0.elapsed().as_secs_f64() * 1000.0,
        }),

        FileFormat::CgsSnap => {
            let hdr = crate::snapshot::GasSnapshot::inspect_cgs1_header(&shard_set.shards[0])
                .map_err(|e| IoError::InvalidCgs1(e.to_string()))?;
            let fields = cgs1_discovered_fields(hdr.version, hdr.flags);
            let sim_code = sim_code_from_sim_format(hdr.format);
            let recommended_mode = if shard_set.total_bytes > STREAMING_THRESHOLD_BYTES {
                RecommendedLoadMode::StreamingSubbox
            } else {
                RecommendedLoadMode::InCore
            };
            Ok(SimulationManifest {
                format: shard_set.format,
                sim_code,
                display_name: shard_set.display_name,
                root_path: shard_set.root_path,
                shard_count: shard_set.shards.len(),
                shards: shard_set.shards,
                total_bytes: shard_set.total_bytes,
                part_types: PartTypeCounts {
                    gas: hdr.num_cells,
                    dm: 0,
                    stars: hdr.num_stars,
                    bh: hdr.num_bh,
                },
                redshift: Some(hdr.redshift),
                box_size_kpc: Some(hdr.box_size_kpc),
                fields,
                grid_dims: None,
                is_multifile: false,
                estimated_ram_gb: bytes_gib * 1.5,
                recommended_mode,
                fits_header: None,
                inspect_ms: t0.elapsed().as_secs_f64() * 1000.0,
            })
        }

        // AMR outputs carry their code in `format`; fields are only known once yt opens them.
        FileFormat::AmrYt => Ok(SimulationManifest {
            format: shard_set.format,
            sim_code: if PathBuf::from(format!("{}.hierarchy", shard_set.root_path.display()))
                .is_file()
            {
                SimCodeKind::EnzoGrid
            } else if multifile::detect_amr_output(&shard_set.root_path).is_some() {
                SimCodeKind::RamsesAmr
            } else {
                SimCodeKind::YtGeneric
            },
            display_name: shard_set.display_name,
            root_path: shard_set.root_path,
            shard_count: shard_set.shards.len(),
            shards: shard_set.shards,
            total_bytes: shard_set.total_bytes,
            part_types: PartTypeCounts::default(),
            redshift: None,
            box_size_kpc: None,
            fields: Vec::new(),
            grid_dims: None,
            is_multifile: false,
            estimated_ram_gb: bytes_gib * 1.5,
            recommended_mode: if shard_set.total_bytes > STREAMING_THRESHOLD_BYTES {
                RecommendedLoadMode::StreamingSubbox
            } else {
                RecommendedLoadMode::InCore
            },
            fits_header: None,
            inspect_ms: t0.elapsed().as_secs_f64() * 1000.0,
        }),

        FileFormat::Unknown => Err(IoError::UnsupportedFormat(shard_set.root_path)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Write;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("cgs_io_mod_{tag}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_inspect_path_fast_hdf5_multifile_and_invalid_magic() {
        let dir = make_temp_dir("hdf5_magic");
        for idx in 0..4u32 {
            let mut f = File::create(dir.join(format!("snap_099.{idx}.hdf5"))).unwrap();
            f.write_all(HDF5_SIGNATURE).unwrap();
            f.write_all(&[0u8; 64]).unwrap();
        }

        let manifest = inspect_path_fast(&dir).unwrap();
        assert_eq!(manifest.format, FileFormat::Hdf5);
        assert_eq!(manifest.sim_code, SimCodeKind::GenericHdf5);
        assert_eq!(manifest.display_name, "snap_099");
        assert_eq!(manifest.shard_count, 4);
        assert!(manifest.is_multifile);
        assert_eq!(manifest.recommended_mode, RecommendedLoadMode::StreamingSubbox);
        assert_eq!(manifest.total_bytes, 4 * 72);

        // Corrupt HDF5 file fails magic check
        let bad = dir.join("corrupt.hdf5");
        fs::write(&bad, b"NOT_AN_HDF5_FILE").unwrap();
        let err = inspect_path_fast(&bad).unwrap_err();
        assert!(matches!(err, IoError::InvalidHdf5(_)));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_inspect_path_fast_cgs1_v4_metadata_and_fields() {
        use crate::cosmology::FlatLcdmCosmology;
        use crate::snapshot::{BlackHoleParticles, ElementAbundances, GasSnapshot, SimFormat, StarParticles};

        let dir = make_temp_dir("cgs1_inspect");
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(16)).unwrap();
        let n = snap.len();
        snap.meta.format = SimFormat::ArepoTng;
        snap.meta.redshift = 0.75;
        snap.meta.box_size_kpc = 420.0;
        snap.meta.cosmology = FlatLcdmCosmology::from_header(0.6774, 0.3089, 0.6911);
        snap.bx_ug = vec![1.0; n];
        snap.by_ug = vec![0.0; n];
        snap.bz_ug = vec![0.0; n];
        snap.ne_cm3 = vec![0.02; n];
        snap.sfr_msun_yr = vec![0.1; n];
        snap.dust_msun = vec![5.0; n];
        snap.element_abundances = Some(ElementAbundances {
            c_frac: vec![2e-3; n],
            n_frac: vec![6e-4; n],
            o_frac: vec![5e-3; n],
            ne_frac: vec![1e-3; n],
            mg_frac: vec![6e-4; n],
            si_frac: vec![6e-4; n],
            fe_frac: vec![1e-3; n],
            h_frac: vec![0.75; n],
        });
        snap.stars = Some(StarParticles {
            x_kpc: vec![0.0, 1.0, 2.0],
            y_kpc: vec![0.0; 3],
            z_kpc: vec![0.0; 3],
            hsml_kpc: vec![0.1; 3],
            lum_g: vec![1.0; 3],
            lum_r: vec![1.0; 3],
            lum_i: vec![1.0; 3],
            vx_kms: vec![0.0; 3],
            vy_kms: vec![0.0; 3],
            vz_kms: vec![0.0; 3],
            mass_msun: vec![1e5; 3],
            age_gyr: vec![1.0; 3],
            metallicity_zsun: vec![1.0; 3],
        });
        snap.black_holes = Some(BlackHoleParticles {
            x_kpc: vec![0.0, 1.0],
            y_kpc: vec![0.0; 2],
            z_kpc: vec![0.0; 2],
            vx_kms: vec![0.0; 2],
            vy_kms: vec![0.0; 2],
            vz_kms: vec![0.0; 2],
            mass_msun: vec![1e7; 2],
            mdot_msun_yr: vec![0.01; 2],
            cum_egy_therm: vec![1.0; 2],
            cum_egy_kin: vec![0.5; 2],
            eddington_ratio: vec![0.02; 2],
        });

        let cgs_path = dir.join("tng_halo.cgs-snap");
        fs::write(&cgs_path, snap.to_cgs1_bytes().unwrap()).unwrap();

        let manifest = inspect_path_fast(&cgs_path).unwrap();
        assert_eq!(manifest.format, FileFormat::CgsSnap);
        assert_eq!(manifest.sim_code, SimCodeKind::ArepoTng);
        assert_eq!(manifest.part_types.gas, n as u64);
        assert_eq!(manifest.part_types.stars, 3);
        assert_eq!(manifest.part_types.bh, 2);
        assert!((manifest.redshift.unwrap() - 0.75).abs() < 1e-12);
        assert!((manifest.box_size_kpc.unwrap() - 420.0).abs() < 1e-12);
        for key in [
            "coordinates",
            "velocity",
            "density",
            "temperature",
            "metallicity",
            "smoothing_length",
            "mass",
            "neutral_hydrogen",
            "magnetic_field",
            "ne_cm3",
            "star_formation_rate",
            "dust_mass",
            "element_abundances",
        ] {
            assert!(
                manifest.fields.iter().any(|f| f.canonical == key),
                "missing field '{key}' in {:?}",
                manifest.fields
            );
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_inspect_path_fast_npz_excludes_refused_native_names() {
        let dir = make_temp_dir("npz_fields");
        let npz_path = dir.join("mixed.npz");
        let f = File::create(&npz_path).unwrap();
        let mut zw = zip::ZipWriter::new(f);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for name in [
            "x_kpc.npy",
            "y_kpc.npy",
            "z_kpc.npy",
            "nh_cm3.npy",
            "temp_k.npy",
            "mass_msun.npy",
            "metallicity_zsun.npy",
            "hsml_kpc.npy",
            "Density.npy",
            "Metallicity.npy",
            "Masses.npy",
            "SmoothingLength.npy",
            "cell_radius_kpc.npy",
        ] {
            zw.start_file(name, opts).unwrap();
            zw.write_all(b"stub").unwrap();
        }
        zw.finish().unwrap();

        let manifest = inspect_path_fast(&npz_path).unwrap();
        assert_eq!(manifest.format, FileFormat::Npz);
        assert_eq!(manifest.sim_code, SimCodeKind::NumpyNpz);
        for refused in [
            "Density.npy",
            "Metallicity.npy",
            "Masses.npy",
            "SmoothingLength.npy",
            "cell_radius_kpc.npy",
        ] {
            assert!(
                manifest.fields.iter().all(|f| f.source_path != refused),
                "refused native NPZ column '{refused}' must not be advertised"
            );
        }
        for accepted in ["x_kpc.npy", "nh_cm3.npy", "temp_k.npy", "mass_msun.npy", "metallicity_zsun.npy", "hsml_kpc.npy"] {
            assert!(
                manifest.fields.iter().any(|f| f.source_path == accepted),
                "accepted physical NPZ column '{accepted}' must be advertised"
            );
        }

        let _ = fs::remove_dir_all(&dir);
    }
}
