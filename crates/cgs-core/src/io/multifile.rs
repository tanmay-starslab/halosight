//! Deterministic multi-file snapshot shard discovery and numerical ordering.
//!
//! Resolves any of:
//! - Multi-file directories (e.g., `snapdir_600/` containing `snapshot_600.0.hdf5 .. snapshot_600.7.hdf5`)
//! - Any individual shard file (`snapshot_600.0.hdf5`, `snap_099.12.hdf5`, etc.)
//! - Single-file datasets (`.hdf5`, `.h5`, `.fits`, `.fit`, `.fts`, `.npz`, `.npy`, `.cgs-snap`)
//!
//! Sidecar files (such as `.hdf5.ewah`, `.cgs-idx`, `.txt`) are cleanly ignored, and shards
//! are strictly sorted numerically (`0, 1, ..., 9, 10, 11`), never lexicographically.

use super::brick_index::{morton3_from_pos, BrickDirectory, ShardFingerprint, SpatialBrick};
use super::IoError;
use crate::derived_cache::{DerivedCacheKey, DerivedDiskCache, Sha256Hasher};
use crate::snapshot::{
    require_hdf5_bridge_script, resolve_python_executable, ElementAbundances, GasSnapshot, SimFormat,
    SnapshotError, SnapshotMeta, StarParticles,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Instant, UNIX_EPOCH};

/// Default bounded chunk size for out-of-core subvolume streaming (`262,144` cells/chunk).
pub const DEFAULT_STREAM_CHUNK_CELLS: usize = 262_144;

/// Spatial region crop and memory budget parameters for out-of-core subvolume streaming.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SubvolumeFilter {
    /// Optional 3D spherical crop center `[x, y, z]` in physical kpc (`None` = the main galaxy, or the origin).
    #[serde(default)]
    pub center_kpc: Option<[f64; 3]>,
    /// Optional 3D spherical crop radius in physical kpc (`None` = full box / cutout).
    #[serde(default)]
    pub radius_kpc: Option<f64>,
    /// Optional upper bound on loaded gas cells (deterministic striding when exceeded).
    #[serde(default)]
    pub max_cells: Option<usize>,
}

impl SubvolumeFilter {
    /// Return a cleaned filter with non-finite/non-positive radii or zero budgets stripped.
    pub fn sanitized(&self) -> Self {
        let center_kpc = self
            .center_kpc
            .filter(|c| c.iter().all(|v| v.is_finite()));
        let radius_kpc = self
            .radius_kpc
            .filter(|r| r.is_finite() && *r > 0.0);
        let max_cells = self.max_cells.filter(|&m| m > 0);
        Self {
            center_kpc,
            radius_kpc,
            max_cells,
        }
    }
}

/// Extraction telemetry emitted by bounded-RAM subvolume loaders.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct StreamingLoadStats {
    /// How the view centre was chosen (`"typed"`, `"galaxy with the most stars"`, ...).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub center_source: Option<String>,
    pub shards_total: usize,
    pub shards_read: usize,
    pub shards_skipped: usize,
    pub raw_cells_scanned: usize,
    pub cells_loaded: usize,
    pub cropped_by_radius: bool,
    pub strided_by_budget: bool,
    pub elapsed_ms: f64,
    /// Bridge `unit_warnings`: every unit fallback and every assumed value used for a missing
    /// field, so the load status can show that the data are not all from the file.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unit_warnings: Vec<String>,
    /// Reader label reported by the bridge (e.g. `"yt 4.4.0 (flash_hdf5)"`), shown in dataset info.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reader: Option<String>,
    /// Achieved downsampling factor (`accepted_cells / cells_loaded`) when strided by `max_cells`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stride_factor: Option<f64>,
    /// Sampling mode (`"full"`, `"stride"`, or `"blocks"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sampling: Option<String>,
    /// Cells of the halo at the view centre, when a group catalogue lies beside the snapshot.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub halo_cells: Option<HaloCells>,
    /// True when the loader multiplied mass, SFR and dust of every kept cell by `stride_factor`,
    /// so totals are those of the full set. Never true for `"blocks"` (patchy coverage).
    #[serde(default)]
    pub extensive_rescaled: bool,
    /// Weight each kept star carries when stars were thinned by the budget (mass and light scaled).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub star_stride_factor: Option<f64>,
    /// How the stars were thinned: `"stride"` (mass and light rescaled) or `"blocks"` (not).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub star_sampling: Option<String>,
}

/// Which loaded cells belong to the FoF halo, and are bound to the subhalo, at the view centre. TNG-style
/// snapshots are group ordered and loading keeps the order, so each set is one index range.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HaloCells {
    pub group_id: u64,
    pub subhalo_id: u64,
    /// Number of loaded cells the ranges refer to.
    pub n_cells: usize,
    pub fof: CellRange,
    pub subhalo: CellRange,
}

/// Loaded cells `[start, end)` of one set.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CellRange {
    pub range: [usize; 2],
    /// Every cell the catalogue lists is loaded (not cut by the crop, not subsampled).
    pub complete: bool,
}

/// Loud note for a stride-subsampled load; the open response and the UI show it.
pub fn stride_rescale_warning(stride_factor: f64) -> String {
    format!(
        "Subsampled by max_cells budget (stride_factor={stride_factor:.2}x): mass, SFR and dust of each kept cell are multiplied by the stride, so totals are conserved; maps are noisier than a full load"
    )
}

/// Result of consulting a `.cgs-idx` Morton brick directory prior to reading bulk shard data.
#[derive(Debug, Clone, PartialEq)]
pub struct BrickCullPlan {
    pub index_path: PathBuf,
    pub total_shards: usize,
    pub selected_shards: Vec<u32>,
    pub skipped_shards: usize,
    pub matching_bricks: Vec<SpatialBrick>,
}

/// Minimum-image displacement along a single periodic axis in `[-L/2, L/2)`.
/// When `box_size_kpc <= 0` or non-finite, returns `delta` unchanged.
#[inline]
pub fn periodic_delta(delta: f64, box_size_kpc: f64) -> f64 {
    if box_size_kpc.is_finite() && box_size_kpc > 0.0 {
        let half = 0.5 * box_size_kpc;
        (delta + half).rem_euclid(box_size_kpc) - half
    } else {
        delta
    }
}

/// Minimum-image 3D displacement vector `pos - center` with optional periodic wrapping.
#[inline]
pub fn periodic_displacement(pos: [f64; 3], center: [f64; 3], box_size_kpc: f64) -> [f64; 3] {
    [
        periodic_delta(pos[0] - center[0], box_size_kpc),
        periodic_delta(pos[1] - center[1], box_size_kpc),
        periodic_delta(pos[2] - center[2], box_size_kpc),
    ]
}

fn has_cgs1_magic(path: &Path) -> bool {
    let Ok(mut f) = fs::File::open(path) else {
        return false;
    };
    let mut magic = [0u8; 4];
    std::io::Read::read_exact(&mut f, &mut magic).is_ok() && &magic == b"CGS1"
}

/// Squared minimum-image 3D Euclidean distance between `pos` and `center`.
#[inline]
pub fn periodic_dist_sq(pos: [f64; 3], center: [f64; 3], box_size_kpc: f64) -> f64 {
    let [dx, dy, dz] = periodic_displacement(pos, center, box_size_kpc);
    dx * dx + dy * dy + dz * dz
}

/// File container format inferred from file extension.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum FileFormat {
    Hdf5,
    Fits,
    Npz,
    Npy,
    CgsSnap,
    /// Read through yt by the bridge: a native RAMSES `output_XXXXX/` or Enzo `DDxxxx` AMR output,
    /// or any file or directory the native readers cannot open (FLASH, Gadget binary, AMReX, ...).
    AmrYt,
    Unknown,
}

impl FileFormat {
    /// Detect file format from a path's final extension (case-insensitive),
    /// verifying `b"CGS1"` magic bytes for `.bin` files so non-CGS1 binaries are not hijacked.
    pub fn from_path(path: &Path) -> Self {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase());
        match ext.as_deref() {
            Some("hdf5" | "h5") => Self::Hdf5,
            Some("fits" | "fit" | "fts") => Self::Fits,
            Some("npz") => Self::Npz,
            Some("npy") => Self::Npy,
            Some("cgs-snap" | "cgs1") => Self::CgsSnap,
            Some("bin") => {
                if has_cgs1_magic(path) {
                    Self::CgsSnap
                } else {
                    Self::Unknown
                }
            }
            _ => Self::Unknown,
        }
    }

    /// Returns `true` if this format can be split across multi-file numbered shards.
    pub fn supports_multifile(self) -> bool {
        matches!(self, Self::Hdf5)
    }
}

/// Resolved set of dataset shard files in strict numerical shard order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnapshotShardSet {
    pub format: FileFormat,
    pub display_name: String,
    pub root_path: PathBuf,
    pub shards: Vec<PathBuf>,
    pub shard_indices: Vec<u32>,
    pub total_bytes: u64,
    pub is_multifile: bool,
    pub is_contiguous_from_zero: bool,
}

impl SnapshotShardSet {
    /// First (at most 16) shard indices absent from `0..=max(shard_indices)`; empty for complete
    /// sets. Capped because the max index comes from a file name and can be ~4e9.
    pub fn missing_shard_indices(&self) -> Vec<u32> {
        const CAP: usize = 16;
        let mut sorted = self.shard_indices.clone();
        sorted.sort_unstable();
        let mut missing = Vec::new();
        let mut next = 0u32;
        for i in sorted {
            while next < i && missing.len() < CAP {
                missing.push(next);
                next += 1;
            }
            if missing.len() >= CAP {
                break;
            }
            next = next.max(i.saturating_add(1));
        }
        missing
    }

    /// Why this shard set cannot be loaded as one volume (repeated or interior-missing shard
    /// indices), or `None`. Trailing shards past the largest present index cannot be seen here.
    pub fn incomplete_reason(&self) -> Option<String> {
        let mut sorted = self.shard_indices.clone();
        sorted.sort_unstable();
        if let Some(w) = sorted.windows(2).find(|w| w[0] == w[1]) {
            return Some(format!(
                "multi-file snapshot '{}' has two files for shard {} (e.g. .1 and .01); keep one",
                self.display_name, w[0]
            ));
        }
        let missing = self.missing_shard_indices();
        (!missing.is_empty()).then(|| {
            format!(
                "multi-file snapshot '{}' is missing shard(s) {missing:?}; loading it would leave holes in the volume",
                self.display_name
            )
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedShardName {
    prefix: String,
    index: u32,
    ext_lower: String,
}

/// Parse `<prefix>.<digits>.<ext>` from a file name.
///
/// Only accepts HDF5 extensions (`.hdf5`, `.h5`) so sidecars like `snapshot_600.0.hdf5.ewah`
/// are rejected immediately. `<prefix>_<digits>.hdf5` is deliberately NOT a shard: that is the
/// single-file snapshot series naming of GIZMO, Gadget-4 and Arepo (`snapshot_000.hdf5`, ...),
/// and the HDF5 bridge only reads `.N.hdf5` multi-file sets.
fn parse_hdf5_shard_filename(file_name: &str) -> Option<ParsedShardName> {
    let dot_ext = file_name.rfind('.')?;
    let ext_lower = file_name[dot_ext + 1..].to_ascii_lowercase();
    if ext_lower != "hdf5" && ext_lower != "h5" {
        return None;
    }
    let stem = &file_name[..dot_ext];

    let dot_idx = stem.rfind('.')?;
    let prefix = &stem[..dot_idx];
    let digits = &stem[dot_idx + 1..];
    if prefix.is_empty()
        || prefix.starts_with('.')
        || prefix == ".."
        || prefix.contains(['/', '\\'])
        || digits.is_empty()
        || !digits.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    Some(ParsedShardName {
        prefix: prefix.to_string(),
        index: digits.parse::<u32>().ok()?,
        ext_lower,
    })
}

fn check_contiguous_from_zero(indices: &[u32]) -> bool {
    indices
        .iter()
        .enumerate()
        .all(|(expected, &actual)| actual as usize == expected)
}

fn sum_file_bytes(paths: &[PathBuf]) -> Result<u64, IoError> {
    let mut total = 0u64;
    for p in paths {
        total = total.saturating_add(fs::metadata(p)?.len());
    }
    Ok(total)
}

fn is_ramses_info_file(p: &Path) -> bool {
    // info_00080.txt only; info_rt_00080.txt or info_notes.txt are not RAMSES headers.
    p.is_file()
        && p.file_name().and_then(|s| s.to_str()).is_some_and(|n| {
            n.strip_prefix("info_")
                .and_then(|r| r.strip_suffix(".txt"))
                .is_some_and(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit()))
        })
}

fn parse_enzo_initial_time(path: &Path) -> Option<f64> {
    use std::io::Read;
    let mut f = fs::File::open(path).ok()?;
    let mut buf = Vec::new();
    f.by_ref().take(65_536).read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf);
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("InitialTime") {
            let rest = rest.trim_start();
            if let Some(val_str) = rest.strip_prefix('=') {
                let token = val_str.split_whitespace().next()?;
                if let Ok(t) = token.parse::<f64>() {
                    if t.is_finite() {
                        return Some(t);
                    }
                }
            }
        }
    }
    None
}

/// Deterministic ordering key for flat Enzo run directories:
/// prefer primary data dumps (`DD<N>`, rank 2) over redshift dumps (`RD<N>`, rank 1)
/// over other prefixes (rank 0), and sort numerically by trailing digits so `DD10000 > DD9999`.
fn enzo_output_sort_key(path: &Path) -> (u8, u64, String) {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    if let Some(digits) = name.strip_prefix("DD") {
        if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
            return (2, digits.parse::<u64>().unwrap_or(0), name);
        }
    }
    if let Some(digits) = name.strip_prefix("RD") {
        if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
            return (1, digits.parse::<u64>().unwrap_or(0), name);
        }
    }
    let digit_start = name
        .bytes()
        .rposition(|b| !b.is_ascii_digit())
        .map_or(0, |idx| idx + 1);
    let num = if digit_start < name.len() {
        name[digit_start..].parse::<u64>().unwrap_or(0)
    } else {
        0
    };
    (0, num, name)
}

/// Return the file `yt.load` needs for a native AMR output: the RAMSES `info_XXXXX.txt` of an
/// `output_XXXXX/` directory, or the Enzo parameter file next to its `.hierarchy`. Mirrors
/// `_find_amr_output` in `scripts/hdf5_mmap_bridge.py`.
pub fn detect_amr_output(path: &Path) -> Option<PathBuf> {
    let enzo_param = |p: &Path| -> Option<PathBuf> {
        if p.extension().is_some_and(|e| e == "hierarchy") {
            let param = p.with_extension("");
            return param.is_file().then_some(param);
        }
        let mut hierarchy = p.as_os_str().to_owned();
        hierarchy.push(".hierarchy");
        (p.is_file() && Path::new(&hierarchy).is_file()).then(|| p.to_path_buf())
    };

    if path.is_dir() {
        let mut entries: Vec<PathBuf> = fs::read_dir(path)
            .ok()?
            .flatten()
            .map(|e| e.path())
            .collect();
        entries.sort();
        if let Some(info) = entries.iter().find(|p| is_ramses_info_file(p)) {
            return Some(info.clone());
        }
        // Collect unique Enzo parameter files (exclude `.hierarchy` duplicates).
        let mut enzo_candidates: Vec<PathBuf> = entries
            .iter()
            .filter(|p| p.extension().is_none_or(|e| e != "hierarchy"))
            .filter_map(|p| enzo_param(p))
            .collect();
        if enzo_candidates.is_empty() {
            return None;
        }
        if enzo_candidates.len() == 1 {
            return enzo_candidates.pop();
        }
        // If all candidates carry a finite `InitialTime`, open the latest simulation time;
        // otherwise prefer `DD*` data dumps over `RD*` redshift dumps in numeric index order.
        let times: Vec<Option<f64>> = enzo_candidates
            .iter()
            .map(|p| parse_enzo_initial_time(p))
            .collect();
        if times.iter().all(Option::is_some) {
            enzo_candidates
                .into_iter()
                .zip(times.into_iter().flatten())
                .max_by(|(pa, ta), (pb, tb)| {
                    ta.total_cmp(tb)
                        .then_with(|| enzo_output_sort_key(pa).cmp(&enzo_output_sort_key(pb)))
                })
                .map(|(p, _)| p)
        } else {
            enzo_candidates
                .into_iter()
                .max_by_key(|p| enzo_output_sort_key(p))
        }
    } else if is_ramses_info_file(path) {
        Some(path.to_path_buf())
    } else {
        enzo_param(path)
    }
}

/// Return the Enzo parameter file when `path` resolves to a native Enzo AMR output
/// (parameter file + sibling `.hierarchy`, `.hierarchy` file + sibling parameter file,
/// or a directory containing one), excluding RAMSES `info_XXXXX.txt` outputs.
pub fn detect_enzo_param_file(path: &Path) -> Option<PathBuf> {
    detect_amr_output(path).filter(|amr| !is_ramses_info_file(amr))
}

/// Deterministically resolve a single dataset file, multi-file shard, or multi-file directory
/// (`snapdir_XXX/`) into a numerically ordered `SnapshotShardSet`.
pub fn resolve_snapshot_shards(path: &Path) -> Result<SnapshotShardSet, IoError> {
    if !path.exists() {
        return Err(IoError::PathNotFound(path.to_path_buf()));
    }

    if let Some(amr_file) = detect_amr_output(path) {
        let dir = amr_file.parent().unwrap_or(Path::new("."));
        let is_ramses = is_ramses_info_file(&amr_file);
        let enzo_stem = (!is_ramses)
            .then(|| {
                amr_file
                    .file_name()
                    .and_then(|s| s.to_str())
                    .map(str::to_owned)
            })
            .flatten();
        let dir_canonical = fs::canonicalize(dir).ok();
        let files: Vec<PathBuf> = fs::read_dir(dir)?
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                if !is_confined_regular_file(dir_canonical.as_deref(), p) {
                    return false;
                }
                if let Some(stem) = enzo_stem.as_deref() {
                    // Only count files belonging to the selected Enzo output (`<stem>` and `<stem>.*`)
                    // so a flat run directory does not sum every output in the directory.
                    p.file_name().and_then(|s| s.to_str()).is_some_and(|n| {
                        n == stem
                            || (n.len() > stem.len()
                                && n.starts_with(stem)
                                && n.as_bytes()[stem.len()] == b'.')
                    })
                } else {
                    true
                }
            })
            .collect();
        let display_name = if let Some(stem) = enzo_stem {
            stem
        } else {
            dir.file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("amr_output")
                .to_string()
        };
        return Ok(SnapshotShardSet {
            format: FileFormat::AmrYt,
            display_name,
            root_path: amr_file.clone(),
            shards: vec![amr_file],
            shard_indices: vec![0],
            total_bytes: sum_file_bytes(&files)?,
            is_multifile: false,
            is_contiguous_from_zero: true,
        });
    }

    if path.is_dir() {
        return match resolve_directory_shards(path) {
            Err(IoError::NoShardsFound(_)) => yt_candidate(path),
            other => other,
        };
    }

    let format = FileFormat::from_path(path);
    if format == FileFormat::Unknown {
        return yt_candidate(path);
    }

    // For HDF5 files, check if this file is one shard of a sibling multi-file snapshot.
    if format.supports_multifile() {
        if let (Some(parent), Some(fname)) = (path.parent(), path.file_name().and_then(|s| s.to_str()))
        {
            if !fname.starts_with('.') {
                if let Some(parsed) = parse_hdf5_shard_filename(fname) {
                    let parent_canonical = fs::canonicalize(parent).ok();
                    let mut siblings: Vec<(u32, PathBuf)> = Vec::new();
                    if let Ok(entries) = fs::read_dir(parent) {
                        for entry in entries.flatten() {
                            let ep = entry.path();
                            let Some(efname) = ep.file_name().and_then(|s| s.to_str()) else {
                                continue;
                            };
                            if efname.starts_with('.') {
                                continue;
                            }
                            if !is_confined_regular_file(parent_canonical.as_deref(), &ep) {
                                continue;
                            }
                            if let Some(other) = parse_hdf5_shard_filename(efname) {
                                if other.prefix == parsed.prefix {
                                    siblings.push((other.index, ep));
                                }
                            }
                        }
                    }

                    siblings.sort_by(|(ia, pa), (ib, pb)| ia.cmp(ib).then_with(|| pa.cmp(pb)));
                    let indices: Vec<u32> = siblings.iter().map(|(i, _)| *i).collect();

                    // Dot-separated siblings (>= 2) are multi-file shards (e.g. snap.0.hdf5..snap.7.hdf5).
                    let is_valid_group = siblings.len() >= 2;

                    if is_valid_group {
                        let shards: Vec<PathBuf> = siblings.into_iter().map(|(_, p)| p).collect();
                        let total_bytes = sum_file_bytes(&shards)?;
                        let is_contiguous = check_contiguous_from_zero(&indices);
                        return Ok(SnapshotShardSet {
                            format,
                            display_name: parsed.prefix,
                            root_path: parent.to_path_buf(),
                            shards,
                            shard_indices: indices,
                            total_bytes,
                            is_multifile: true,
                            is_contiguous_from_zero: is_contiguous,
                        });
                    }
                }
            }
        }
    }

    // Single-file dataset
    let total_bytes = fs::metadata(path)?.len();
    let display_name = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("dataset")
        .to_string();

    Ok(SnapshotShardSet {
        format,
        display_name,
        root_path: path.to_path_buf(),
        shards: vec![path.to_path_buf()],
        shard_indices: vec![0],
        total_bytes,
        is_multifile: false,
        is_contiguous_from_zero: true,
    })
}

/// Recursively sum regular file sizes under `root`, skipping symlinks to avoid cycles.
/// Bounded to 65,536 entries so a pathological directory tree cannot stall inspection.
fn sum_dir_bytes_recursive(root: &Path) -> Result<u64, IoError> {
    const MAX_ENTRIES: usize = 65_536;
    let mut total: u64 = 0;
    let mut visited: usize = 0;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let entries = match fs::read_dir(&dir) {
            Ok(rd) => rd,
            Err(e) if dir == root => return Err(IoError::from(e)),
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            visited += 1;
            if visited > MAX_ENTRIES {
                return Ok(total);
            }
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                stack.push(entry.path());
            } else if ft.is_file() {
                if let Ok(meta) = entry.metadata() {
                    total = total.saturating_add(meta.len());
                }
            }
        }
    }
    Ok(total)
}

/// If `path` is a numerically-suffixed shard (e.g. multi-file Gadget binary `snapshot_000.0`),
/// sum all sibling regular files sharing the same stem and purely numeric extension.
fn sum_numeric_sibling_bytes(path: &Path) -> Option<u64> {
    let ext = path.extension()?.to_str()?;
    if ext.is_empty() || !ext.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let stem = path.file_stem()?.to_str()?;
    let parent = path.parent()?;
    let prefix = format!("{stem}.");
    let parent_canonical = fs::canonicalize(parent).ok();
    let mut total: u64 = 0;
    let mut count: usize = 0;
    for entry in fs::read_dir(parent).ok()?.flatten() {
        let ep = entry.path();
        if !is_confined_regular_file(parent_canonical.as_deref(), &ep) {
            continue;
        }
        let Some(name) = ep.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(suffix) = name.strip_prefix(&prefix) else {
            continue;
        };
        if !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_digit()) {
            if let Ok(meta) = entry.metadata() {
                total = total.saturating_add(meta.len());
                count += 1;
            }
        }
    }
    (count >= 2).then_some(total)
}

/// A file or directory no native reader takes. The bridge hands it to `yt.load`, which either
/// reads it or reports that yt does not recognise it (`_find_yt_output` in the bridge).
fn yt_candidate(path: &Path) -> Result<SnapshotShardSet, IoError> {
    let total_bytes = if path.is_dir() {
        // Walk subdirectories (e.g. AMReX/Nyx `Level_0/`, `Level_1/`) so plotfile size estimates
        // reflect actual data volume rather than only top-level `Header` files.
        sum_dir_bytes_recursive(path)?
    } else if let Some(multi_bytes) = sum_numeric_sibling_bytes(path) {
        multi_bytes
    } else {
        fs::metadata(path)?.len()
    };
    Ok(SnapshotShardSet {
        format: FileFormat::AmrYt,
        display_name: path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("dataset")
            .to_string(),
        root_path: path.to_path_buf(),
        shards: vec![path.to_path_buf()],
        shard_indices: vec![0],
        total_bytes,
        is_multifile: false,
        is_contiguous_from_zero: true,
    })
}

/// Returns `true` when `entry_path` is a regular file (or a symlink to a regular file whose
/// canonical target remains inside `dir_canonical`). Escaping or broken symlinks are rejected.
fn is_confined_regular_file(dir_canonical: Option<&Path>, entry_path: &Path) -> bool {
    let Ok(sym_meta) = fs::symlink_metadata(entry_path) else {
        return false;
    };
    if sym_meta.file_type().is_symlink() {
        let Some(root) = dir_canonical else {
            return false;
        };
        let Ok(resolved) = fs::canonicalize(entry_path) else {
            return false;
        };
        resolved.starts_with(root) && resolved.is_file()
    } else {
        sym_meta.is_file()
    }
}

fn resolve_directory_shards(dir: &Path) -> Result<SnapshotShardSet, IoError> {
    // Group candidate HDF5 shards by prefix (merging mixed `.hdf5`/`.h5` extensions).
    let mut groups: BTreeMap<String, Vec<(u32, PathBuf)>> = BTreeMap::new();
    let mut standalone_files: Vec<(FileFormat, PathBuf)> = Vec::new();
    let dir_canonical = fs::canonicalize(dir).ok();

    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let ep = entry.path();
        let Some(fname) = ep.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if fname.starts_with('.') {
            continue;
        }
        if !is_confined_regular_file(dir_canonical.as_deref(), &ep) {
            continue;
        }
        let fmt = FileFormat::from_path(&ep);
        if fmt == FileFormat::Unknown {
            continue;
        }
        if fmt == FileFormat::Hdf5 {
            if let Some(parsed) = parse_hdf5_shard_filename(fname) {
                groups
                    .entry(parsed.prefix)
                    .or_default()
                    .push((parsed.index, ep.clone()));
            }
        }
        standalone_files.push((fmt, ep));
    }

    // Pick the largest group with >= 2 shards; ties go to the lexicographically first prefix
    // (BTreeMap order + strict `>`), which `discover_hdf5_shards` in the bridge mirrors.
    let mut best: Option<(String, Vec<(u32, PathBuf)>)> = None;
    for (prefix, mut entries) in groups {
        if entries.len() < 2 || best.as_ref().is_some_and(|(_, cur)| entries.len() <= cur.len()) {
            continue;
        }
        entries.sort_by(|(ia, pa), (ib, pb)| ia.cmp(ib).then_with(|| pa.cmp(pb)));
        best = Some((prefix, entries));
    }

    if let Some((prefix, entries)) = best {
        let indices: Vec<u32> = entries.iter().map(|(i, _)| *i).collect();
        let shards: Vec<PathBuf> = entries.into_iter().map(|(_, p)| p).collect();
        let total_bytes = sum_file_bytes(&shards)?;
        let is_contiguous = check_contiguous_from_zero(&indices);
        return Ok(SnapshotShardSet {
            format: FileFormat::Hdf5,
            display_name: prefix,
            root_path: dir.to_path_buf(),
            shards,
            shard_indices: indices,
            total_bytes,
            is_multifile: true,
            is_contiguous_from_zero: is_contiguous,
        });
    }

    // Fallback: if directory has exactly one supported file, resolve it cleanly
    if standalone_files.len() == 1 {
        let (fmt, file_path) = standalone_files.remove(0);
        let total_bytes = fs::metadata(&file_path)?.len();
        let display_name = file_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("dataset")
            .to_string();
        return Ok(SnapshotShardSet {
            format: fmt,
            display_name,
            root_path: file_path.clone(),
            shards: vec![file_path],
            shard_indices: vec![0],
            total_bytes,
            is_multifile: false,
            is_contiguous_from_zero: true,
        });
    }

    if standalone_files.len() > 1 {
        let mut candidates: Vec<PathBuf> = standalone_files.into_iter().map(|(_, p)| p).collect();
        candidates.sort();
        return Err(IoError::AmbiguousDirectory(dir.to_path_buf(), candidates));
    }

    Err(IoError::NoShardsFound(dir.to_path_buf()))
}

/// Discover an optional `.cgs-idx` Morton brick directory sidecar alongside a snapshot file or snapdir.
pub fn find_sidecar_index(shard_set: &SnapshotShardSet) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if shard_set.root_path.is_dir() {
        candidates.push(
            shard_set
                .root_path
                .join(format!("{}.cgs-idx", shard_set.display_name)),
        );
        candidates.push(shard_set.root_path.join("index.cgs-idx"));
    } else {
        let mut with_appended = shard_set.root_path.as_os_str().to_os_string();
        with_appended.push(".cgs-idx");
        candidates.push(PathBuf::from(with_appended));
        candidates.push(shard_set.root_path.with_extension("cgs-idx"));
        if let Some(parent) = shard_set.root_path.parent() {
            candidates.push(parent.join(format!("{}.cgs-idx", shard_set.display_name)));
        }
    }
    if let Some(first_shard) = shard_set.shards.first() {
        let mut shard_appended = first_shard.as_os_str().to_os_string();
        shard_appended.push(".cgs-idx");
        candidates.push(PathBuf::from(shard_appended));
        if let Some(parent) = first_shard.parent() {
            candidates.push(parent.join(format!("{}.cgs-idx", shard_set.display_name)));
        }
    }

    candidates.into_iter().find(|p| p.is_file())
}

/// Canonical `.cgs-idx` sidecar path for a resolved snapshot shard set.
pub fn canonical_sidecar_index_path(shard_set: &SnapshotShardSet) -> PathBuf {
    if shard_set.root_path.is_dir() {
        shard_set
            .root_path
            .join(format!("{}.cgs-idx", shard_set.display_name))
    } else {
        let mut with_appended = shard_set.root_path.as_os_str().to_os_string();
        with_appended.push(".cgs-idx");
        PathBuf::from(with_appended)
    }
}

/// Collect `(size_bytes, mtime_ns)` fingerprints for every shard in `shard_set`.
pub fn collect_shard_fingerprints(
    shard_set: &SnapshotShardSet,
) -> Result<Vec<ShardFingerprint>, IoError> {
    let mut fps = Vec::with_capacity(shard_set.shards.len());
    for shard in &shard_set.shards {
        let meta = fs::metadata(shard)?;
        let mtime_ns = meta
            .modified()?
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos().min(u64::MAX as u128) as u64)
            .unwrap_or(0);
        fps.push(ShardFingerprint {
            size_bytes: meta.len(),
            mtime_ns,
        });
    }
    Ok(fps)
}

/// Load and validate a `.cgs-idx` sidecar against the live `shard_set` (rejecting corrupt,
/// shard-count-mismatched, or stale sidecars whose shard sizes/mtimes changed).
fn load_validated_sidecar_index(shard_set: &SnapshotShardSet) -> Option<(PathBuf, BrickDirectory)> {
    let index_path = find_sidecar_index(shard_set)?;
    let dir = BrickDirectory::read_from_file(&index_path).ok()?;
    dir.validate().ok()?;
    if dir.shard_count as usize != shard_set.shards.len() {
        return None;
    }
    if dir.bricks.is_empty() && dir.total_cells > 0 {
        return None;
    }
    let live_fps = collect_shard_fingerprints(shard_set).ok()?;
    if !dir.shard_fingerprints.is_empty() {
        if dir.shard_fingerprints != live_fps {
            return None;
        }
    } else {
        // Legacy v1 sidecar without embedded shard fingerprints: reject if any shard was modified
        // after the sidecar file was written.
        let idx_mtime = fs::metadata(&index_path).ok()?.modified().ok()?;
        let idx_mtime_ns = idx_mtime
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos().min(u64::MAX as u128) as u64)
            .unwrap_or(0);
        if live_fps.iter().any(|fp| fp.mtime_ns > idx_mtime_ns) {
            return None;
        }
    }
    Some((index_path, dir))
}

/// Only apply periodic wrapping when an explicit positive finite `box_size_kpc` is known.
/// Inferring periodicity from the gas AABB mis-wraps non-periodic cosmological zoom-ins and
/// cutouts whose gas extent happens to be roughly cubic.
fn explicit_periodic_box(box_size_kpc: Option<f64>) -> Option<f64> {
    box_size_kpc.filter(|l| l.is_finite() && *l > 0.0)
}

/// Consult a `.cgs-idx` Morton brick directory (if present alongside `shard_set`) to determine
/// which shards and contiguous brick ranges intersect the requested spherical subvolume.
pub fn plan_brick_index_culling(
    shard_set: &SnapshotShardSet,
    filter: &SubvolumeFilter,
    box_size_kpc: Option<f64>,
) -> Option<BrickCullPlan> {
    let clean = filter.sanitized();
    let radius = clean.radius_kpc?;
    let center = clean.center_kpc?;
    let (index_path, dir) = load_validated_sidecar_index(shard_set)?;
    let periodic_box = explicit_periodic_box(box_size_kpc);

    let (selected_shards, matching_bricks) =
        dir.query_shards_for_sphere(center, radius, periodic_box);
    let total_shards = shard_set.shards.len();
    let skipped_shards = total_shards.saturating_sub(selected_shards.len());

    Some(BrickCullPlan {
        index_path,
        total_shards,
        selected_shards,
        skipped_shards,
        matching_bricks,
    })
}

/// Consult a `.cgs-idx` Morton brick directory (if present alongside `shard_set`) to determine
/// which shards and contiguous brick ranges intersect the requested axis-aligned bounding box
/// `[xmin, ymin, zmin, xmax, ymax, zmax]` (supporting periodic wrapped intervals when
/// `box_size_kpc` is explicitly provided).
pub fn plan_brick_index_culling_for_bbox(
    shard_set: &SnapshotShardSet,
    bbox: [f64; 6],
    box_size_kpc: Option<f64>,
) -> Option<BrickCullPlan> {
    if !bbox.iter().all(|v| v.is_finite()) {
        return None;
    }
    let (index_path, dir) = load_validated_sidecar_index(shard_set)?;
    let periodic_box = explicit_periodic_box(box_size_kpc);
    if periodic_box.is_none() && (bbox[0] > bbox[3] || bbox[1] > bbox[4] || bbox[2] > bbox[5]) {
        return None;
    }
    let (selected_shards, matching_bricks) = dir.query_shards_for_bbox(bbox, periodic_box);
    let total_shards = shard_set.shards.len();
    let skipped_shards = total_shards.saturating_sub(selected_shards.len());

    Some(BrickCullPlan {
        index_path,
        total_shards,
        selected_shards,
        skipped_shards,
        matching_bricks,
    })
}

/// Build a `BrickDirectory` (with embedded shard fingerprints) from an in-memory `GasSnapshot`.
pub fn build_brick_directory_from_snapshot(
    snap: &GasSnapshot,
    shard_set: &SnapshotShardSet,
    brick_cells: usize,
) -> Result<BrickDirectory, IoError> {
    let chunk_size = brick_cells.clamp(1, u32::MAX as usize);
    let n = snap.len();
    if n == 0 {
        return Err(IoError::InvalidIndex(
            "cannot build .cgs-idx for an empty snapshot".into(),
        ));
    }
    if snap.y_kpc.len() != n || snap.z_kpc.len() != n {
        return Err(IoError::InvalidIndex(format!(
            "snapshot coordinate array lengths mismatch (x={n}, y={}, z={})",
            snap.y_kpc.len(),
            snap.z_kpc.len()
        )));
    }
    let mut domain_min = [f32::INFINITY; 3];
    let mut domain_max = [f32::NEG_INFINITY; 3];
    for i in 0..n {
        let p = [snap.x_kpc[i], snap.y_kpc[i], snap.z_kpc[i]];
        if !p[0].is_finite() || !p[1].is_finite() || !p[2].is_finite() {
            continue;
        }
        for a in 0..3 {
            domain_min[a] = domain_min[a].min(p[a]);
            domain_max[a] = domain_max[a].max(p[a]);
        }
    }
    if !domain_min.iter().all(|v| v.is_finite()) || !domain_max.iter().all(|v| v.is_finite()) {
        return Err(IoError::InvalidIndex(
            "snapshot contains no finite gas coordinates".into(),
        ));
    }
    let mut bricks = Vec::new();
    let mut start = 0usize;
    while start < n {
        let end = start.saturating_add(chunk_size).min(n);
        let mut bmin = [f32::INFINITY; 3];
        let mut bmax = [f32::NEG_INFINITY; 3];
        for i in start..end {
            let p = [snap.x_kpc[i], snap.y_kpc[i], snap.z_kpc[i]];
            if !p[0].is_finite() || !p[1].is_finite() || !p[2].is_finite() {
                continue;
            }
            for a in 0..3 {
                bmin[a] = bmin[a].min(p[a]);
                bmax[a] = bmax[a].max(p[a]);
            }
        }
        if bmin.iter().all(|v| v.is_finite()) && bmax.iter().all(|v| v.is_finite()) {
            let center = [
                (bmin[0] as f64 + 0.5 * (bmax[0] as f64 - bmin[0] as f64)) as f32,
                (bmin[1] as f64 + 0.5 * (bmax[1] as f64 - bmin[1] as f64)) as f32,
                (bmin[2] as f64 + 0.5 * (bmax[2] as f64 - bmin[2] as f64)) as f32,
            ];
            let cell_count = u32::try_from(end - start)
                .map_err(|_| IoError::InvalidIndex("brick cell_count exceeds u32::MAX".into()))?;
            bricks.push(SpatialBrick {
                key: morton3_from_pos(center, domain_min, domain_max),
                shard_idx: 0,
                cell_offset: start as u64,
                cell_count,
                bbox_min: bmin,
                bbox_max: bmax,
            });
        }
        start = end;
    }
    let fps = collect_shard_fingerprints(shard_set)?;
    let shard_count = u32::try_from(shard_set.shards.len())
        .map_err(|_| IoError::InvalidIndex("shard_count exceeds u32::MAX".into()))?;
    let dir = BrickDirectory::new(domain_min, domain_max, shard_count, bricks)
        .with_shard_fingerprints(fps);
    dir.validate()?;
    Ok(dir)
}

static SIDECAR_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Write a `BrickDirectory` atomically to the canonical `.cgs-idx` sidecar path for `shard_set`.
pub fn write_sidecar_index_for_shard_set(
    shard_set: &SnapshotShardSet,
    dir: &BrickDirectory,
) -> Result<PathBuf, IoError> {
    dir.validate()?;
    if shard_set.root_path.is_dir()
        && (shard_set.display_name.is_empty()
            || shard_set.display_name == "."
            || shard_set.display_name == ".."
            || shard_set.display_name.contains(['/', '\\']))
    {
        return Err(IoError::InvalidIndex(format!(
            "unsafe sidecar display_name '{}'",
            shard_set.display_name
        )));
    }
    let target = canonical_sidecar_index_path(shard_set);
    let seq = SIDECAR_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = target.with_extension(format!("cgs-idx.tmp.{}.{}", std::process::id(), seq));
    dir.write_to_file(&tmp)?;
    if let Err(e) = fs::rename(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        return Err(IoError::from(e));
    }
    Ok(target)
}

/// Build and atomically write a `.cgs-idx` spatial brick sidecar for an HDF5 (single or multi-shard),
/// `.cgs-snap`, or `.npz` snapshot.
pub fn build_sidecar_index(
    path: &Path,
    brick_cells: usize,
) -> Result<(PathBuf, BrickDirectory), SnapshotError> {
    let shard_set = resolve_snapshot_shards(path)
        .map_err(|e| SnapshotError::InvalidFormat(e.to_string()))?;
    if let Some(reason) = shard_set.incomplete_reason() {
        return Err(SnapshotError::InvalidFormat(reason));
    }
    let chunk_size = brick_cells.clamp(1, u32::MAX as usize);
    match shard_set.format {
        FileFormat::Hdf5 => {
            let bridge_script = require_hdf5_bridge_script()?;
            let target = canonical_sidecar_index_path(&shard_set);
            let seq = SIDECAR_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let tmp = target.with_extension(format!("cgs-idx.tmp.{}.{}", std::process::id(), seq));
            let python = resolve_python_executable();
            let mut cmd = Command::new(&python);
            cmd.arg(&bridge_script)
                .arg("--build-index")
                .arg(&tmp)
                .arg("--brick-cells")
                .arg(chunk_size.to_string())
                .arg("--")
                .arg(path);
            let output = cmd.output().map_err(|e| {
                let _ = fs::remove_file(&tmp);
                SnapshotError::Hdf5Bridge(format!("Failed to launch {python} HDF5 bridge: {e}"))
            })?;
            if !output.status.success() {
                let _ = fs::remove_file(&tmp);
                return Err(SnapshotError::Hdf5Bridge(format_bridge_exit_error(
                    output.status,
                    &output.stderr,
                )));
            }
            let dir = BrickDirectory::read_from_file(&tmp).map_err(|e| {
                let _ = fs::remove_file(&tmp);
                SnapshotError::InvalidFormat(e.to_string())
            })?;
            fs::rename(&tmp, &target).map_err(|e| {
                let _ = fs::remove_file(&tmp);
                SnapshotError::Io(e)
            })?;
            Ok((target, dir))
        }
        FileFormat::CgsSnap => {
            let snap = GasSnapshot::load_cgs1_file_as_stored(&shard_set.shards[0])?;
            let dir = build_brick_directory_from_snapshot(&snap, &shard_set, chunk_size)
                .map_err(|e| SnapshotError::InvalidFormat(e.to_string()))?;
            let target = write_sidecar_index_for_shard_set(&shard_set, &dir)
                .map_err(|e| SnapshotError::InvalidFormat(e.to_string()))?;
            Ok((target, dir))
        }
        FileFormat::Npz => {
            let snap = GasSnapshot::load_npz_file(&shard_set.shards[0])?;
            let dir = build_brick_directory_from_snapshot(&snap, &shard_set, chunk_size)
                .map_err(|e| SnapshotError::InvalidFormat(e.to_string()))?;
            let target = write_sidecar_index_for_shard_set(&shard_set, &dir)
                .map_err(|e| SnapshotError::InvalidFormat(e.to_string()))?;
            Ok((target, dir))
        }
        other => Err(SnapshotError::UnsupportedExtension(format!("{other:?}"))),
    }
}

/// Borrowed slice view over one chunk of per-cell [`ElementAbundances`] columns.
#[derive(Debug, Clone, Copy)]
pub struct ElementAbundancesChunk<'a> {
    pub c_frac: &'a [f32],
    pub n_frac: &'a [f32],
    pub o_frac: &'a [f32],
    pub ne_frac: &'a [f32],
    pub mg_frac: &'a [f32],
    pub si_frac: &'a [f32],
    pub fe_frac: &'a [f32],
    pub h_frac: Option<&'a [f32]>,
}

struct BboxGeometry {
    center: [f64; 3],
    half: [f64; 3],
    span: [f64; 3],
}

fn bbox_center_and_half_extent(
    bbox: [f64; 6],
    box_size_kpc: f64,
) -> Result<BboxGeometry, SnapshotError> {
    if !bbox.iter().all(|v| v.is_finite()) {
        return Err(SnapshotError::InvalidFormat(
            "bbox contains non-finite coordinate".into(),
        ));
    }
    let periodic = box_size_kpc.is_finite() && box_size_kpc > 0.0;
    let mut center = [0.0f64; 3];
    let mut half = [0.0f64; 3];
    let mut span = [0.0f64; 3];
    for a in 0..3 {
        let lo = bbox[a];
        let hi = bbox[a + 3];
        if !periodic && lo > hi {
            return Err(SnapshotError::InvalidFormat(format!(
                "invalid non-periodic bbox on axis {a}: min ({lo}) > max ({hi})"
            )));
        }
        let s = if lo <= hi {
            hi - lo
        } else {
            (hi.rem_euclid(box_size_kpc) - lo.rem_euclid(box_size_kpc)).rem_euclid(box_size_kpc)
        };
        if !s.is_finite() {
            return Err(SnapshotError::InvalidFormat(format!(
                "bbox span overflows f64 on axis {a}: [{lo}, {hi}]"
            )));
        }
        span[a] = s;
        half[a] = 0.5 * s;
        if periodic {
            let lo_mod = lo.rem_euclid(box_size_kpc);
            let lo_mod = if lo_mod >= box_size_kpc { 0.0 } else { lo_mod };
            let c = lo_mod + half[a];
            let wrapped = if c.is_finite() {
                c.rem_euclid(box_size_kpc)
            } else {
                let half_mod = half[a].rem_euclid(box_size_kpc);
                (lo_mod - (box_size_kpc - half_mod)).rem_euclid(box_size_kpc)
            };
            center[a] = if wrapped >= box_size_kpc { 0.0 } else { wrapped };
        } else {
            let c = lo + half[a];
            center[a] = if c.is_finite() { c } else { 0.5 * lo + 0.5 * hi };
        }
    }
    Ok(BboxGeometry { center, half, span })
}

#[inline]
fn point_in_bbox(
    pos: [f64; 3],
    bbox: [f64; 6],
    bbox_center: [f64; 3],
    bbox_half: [f64; 3],
    bbox_span: [f64; 3],
    box_size_kpc: f64,
) -> bool {
    if !pos.iter().all(|v| v.is_finite()) {
        return false;
    }
    if box_size_kpc.is_finite() && box_size_kpc > 0.0 {
        for a in 0..3 {
            if bbox_span[a] >= box_size_kpc {
                continue;
            }
            let d = periodic_delta(pos[a] - bbox_center[a], box_size_kpc);
            if !d.is_finite() || d.abs() > bbox_half[a] {
                return false;
            }
        }
        true
    } else {
        pos[0] >= bbox[0]
            && pos[0] <= bbox[3]
            && pos[1] >= bbox[1]
            && pos[1] <= bbox[4]
            && pos[2] >= bbox[2]
            && pos[2] <= bbox[5]
    }
}

/// Bounded-RAM streaming SoA accumulator that ingests fixed-size chunks, applies optional
/// periodic spherical radius or bbox cropping, and deterministically compacts when `max_cells` is exceeded.
#[derive(Debug, Clone)]
pub struct SubvolumeChunkAccumulator {
    center_kpc: [f64; 3],
    radius_kpc: Option<f64>,
    radius_sq_kpc: Option<f64>,
    bbox_kpc: Option<[f64; 6]>,
    bbox_center_kpc: [f64; 3],
    bbox_half_kpc: [f64; 3],
    bbox_span_kpc: [f64; 3],
    box_size_kpc: f64,
    max_cells: Option<usize>,
    effective_stride: usize,
    seen_accepted: usize,
    raw_cells_scanned: usize,
    cropped_by_radius: bool,
    strided_by_budget: bool,
    x_kpc: Vec<f32>,
    y_kpc: Vec<f32>,
    z_kpc: Vec<f32>,
    vx_kms: Vec<f32>,
    vy_kms: Vec<f32>,
    vz_kms: Vec<f32>,
    nh_cm3: Vec<f32>,
    temp_k: Vec<f32>,
    metallicity_zsun: Vec<f32>,
    hsml_kpc: Vec<f32>,
    mass_msun: Vec<f32>,
    x_hi: Vec<f32>,
    bx_ug: Vec<f32>,
    by_ug: Vec<f32>,
    bz_ug: Vec<f32>,
    ne_cm3: Vec<f32>,
    sfr_msun_yr: Vec<f32>,
    dust_msun: Vec<f32>,
    elem_abund: ElementAbundances,
}

impl SubvolumeChunkAccumulator {
    /// Construct a bounded-RAM streaming accumulator for the given filter and periodic box size.
    pub fn new(filter: &SubvolumeFilter, box_size_kpc: f64) -> Self {
        let clean = filter.sanitized();
        let cap_hint = clean
            .max_cells
            .map(|m| m.min(DEFAULT_STREAM_CHUNK_CELLS))
            .unwrap_or(0);
        Self {
            center_kpc: clean.center_kpc.unwrap_or([0.0, 0.0, 0.0]),
            radius_kpc: clean.radius_kpc,
            radius_sq_kpc: clean.radius_kpc.map(|r| r * r),
            bbox_kpc: None,
            bbox_center_kpc: [0.0, 0.0, 0.0],
            bbox_half_kpc: [0.0, 0.0, 0.0],
            bbox_span_kpc: [0.0, 0.0, 0.0],
            box_size_kpc: if box_size_kpc.is_finite() && box_size_kpc > 0.0 {
                box_size_kpc
            } else {
                0.0
            },
            max_cells: clean.max_cells,
            effective_stride: 1,
            seen_accepted: 0,
            raw_cells_scanned: 0,
            cropped_by_radius: false,
            strided_by_budget: false,
            x_kpc: Vec::with_capacity(cap_hint),
            y_kpc: Vec::with_capacity(cap_hint),
            z_kpc: Vec::with_capacity(cap_hint),
            vx_kms: Vec::with_capacity(cap_hint),
            vy_kms: Vec::with_capacity(cap_hint),
            vz_kms: Vec::with_capacity(cap_hint),
            nh_cm3: Vec::with_capacity(cap_hint),
            temp_k: Vec::with_capacity(cap_hint),
            metallicity_zsun: Vec::with_capacity(cap_hint),
            hsml_kpc: Vec::with_capacity(cap_hint),
            mass_msun: Vec::with_capacity(cap_hint),
            x_hi: Vec::with_capacity(cap_hint),
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            elem_abund: ElementAbundances::default(),
        }
    }

    /// Attach an axis-aligned bounding-box crop `[xmin, ymin, zmin, xmax, ymax, zmax]` (kpc),
    /// supporting periodic wrap intervals (`min > max`) when `box_size_kpc > 0`.
    pub fn with_bbox(mut self, bbox: [f64; 6]) -> Result<Self, SnapshotError> {
        let geom = bbox_center_and_half_extent(bbox, self.box_size_kpc)?;
        self.bbox_kpc = Some(bbox);
        self.bbox_center_kpc = geom.center;
        self.bbox_half_kpc = geom.half;
        self.bbox_span_kpc = geom.span;
        Ok(self)
    }

    /// Number of currently retained cells in the accumulator.
    #[inline]
    pub fn len(&self) -> usize {
        self.x_kpc.len()
    }

    /// Returns `true` if no cells have been retained yet.
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.x_kpc.is_empty()
    }

    /// Compact retained arrays by a deterministic factor `step` (`>= 2`) in place to keep peak RAM bounded.
    fn compact_by(&mut self, step: usize) {
        if step <= 1 || self.x_kpc.len() <= 1 {
            return;
        }
        let mut write_idx = 0usize;
        let len = self.x_kpc.len();
        let has_b = self.bx_ug.len() == len && self.by_ug.len() == len && self.bz_ug.len() == len;
        let has_ne = self.ne_cm3.len() == len;
        let has_sfr = self.sfr_msun_yr.len() == len;
        let has_dust = self.dust_msun.len() == len;
        let has_elem = self.elem_abund.is_valid_for(len);
        let has_elem_h = has_elem && self.elem_abund.h_frac.len() == len;
        let mut read_idx = 0usize;
        while read_idx < len {
            self.x_kpc[write_idx] = self.x_kpc[read_idx];
            self.y_kpc[write_idx] = self.y_kpc[read_idx];
            self.z_kpc[write_idx] = self.z_kpc[read_idx];
            self.vx_kms[write_idx] = self.vx_kms[read_idx];
            self.vy_kms[write_idx] = self.vy_kms[read_idx];
            self.vz_kms[write_idx] = self.vz_kms[read_idx];
            self.nh_cm3[write_idx] = self.nh_cm3[read_idx];
            self.temp_k[write_idx] = self.temp_k[read_idx];
            self.metallicity_zsun[write_idx] = self.metallicity_zsun[read_idx];
            self.hsml_kpc[write_idx] = self.hsml_kpc[read_idx];
            self.mass_msun[write_idx] = self.mass_msun[read_idx];
            self.x_hi[write_idx] = self.x_hi[read_idx];
            if has_b {
                self.bx_ug[write_idx] = self.bx_ug[read_idx];
                self.by_ug[write_idx] = self.by_ug[read_idx];
                self.bz_ug[write_idx] = self.bz_ug[read_idx];
            }
            if has_ne {
                self.ne_cm3[write_idx] = self.ne_cm3[read_idx];
            }
            if has_sfr {
                self.sfr_msun_yr[write_idx] = self.sfr_msun_yr[read_idx];
            }
            if has_dust {
                self.dust_msun[write_idx] = self.dust_msun[read_idx];
            }
            if has_elem {
                self.elem_abund.c_frac[write_idx] = self.elem_abund.c_frac[read_idx];
                self.elem_abund.n_frac[write_idx] = self.elem_abund.n_frac[read_idx];
                self.elem_abund.o_frac[write_idx] = self.elem_abund.o_frac[read_idx];
                self.elem_abund.ne_frac[write_idx] = self.elem_abund.ne_frac[read_idx];
                self.elem_abund.mg_frac[write_idx] = self.elem_abund.mg_frac[read_idx];
                self.elem_abund.si_frac[write_idx] = self.elem_abund.si_frac[read_idx];
                self.elem_abund.fe_frac[write_idx] = self.elem_abund.fe_frac[read_idx];
                if has_elem_h {
                    self.elem_abund.h_frac[write_idx] = self.elem_abund.h_frac[read_idx];
                }
            }
            write_idx += 1;
            read_idx += step;
        }
        self.x_kpc.truncate(write_idx);
        self.y_kpc.truncate(write_idx);
        self.z_kpc.truncate(write_idx);
        self.vx_kms.truncate(write_idx);
        self.vy_kms.truncate(write_idx);
        self.vz_kms.truncate(write_idx);
        self.nh_cm3.truncate(write_idx);
        self.temp_k.truncate(write_idx);
        self.metallicity_zsun.truncate(write_idx);
        self.hsml_kpc.truncate(write_idx);
        self.mass_msun.truncate(write_idx);
        self.x_hi.truncate(write_idx);
        if has_b {
            self.bx_ug.truncate(write_idx);
            self.by_ug.truncate(write_idx);
            self.bz_ug.truncate(write_idx);
        }
        if has_ne {
            self.ne_cm3.truncate(write_idx);
        }
        if has_sfr {
            self.sfr_msun_yr.truncate(write_idx);
        }
        if has_dust {
            self.dust_msun.truncate(write_idx);
        }
        if has_elem {
            self.elem_abund.c_frac.truncate(write_idx);
            self.elem_abund.n_frac.truncate(write_idx);
            self.elem_abund.o_frac.truncate(write_idx);
            self.elem_abund.ne_frac.truncate(write_idx);
            self.elem_abund.mg_frac.truncate(write_idx);
            self.elem_abund.si_frac.truncate(write_idx);
            self.elem_abund.fe_frac.truncate(write_idx);
            if has_elem_h {
                self.elem_abund.h_frac.truncate(write_idx);
            }
        }
        self.strided_by_budget = true;
    }

    /// Ingest one bounded chunk of gas cells, filtering by periodic sphere radius and
    /// compacting deterministically whenever retained cells exceed `2 * max_cells`.
    #[allow(clippy::too_many_arguments)]
    pub fn push_chunk(
        &mut self,
        x: &[f32],
        y: &[f32],
        z: &[f32],
        vx: &[f32],
        vy: &[f32],
        vz: &[f32],
        nh: &[f32],
        temp: &[f32],
        z_met: &[f32],
        hsml: &[f32],
        mass: &[f32],
        x_hi: &[f32],
    ) {
        self.push_chunk_full(
            x, y, z, vx, vy, vz, nh, temp, z_met, hsml, mass, x_hi, None, None, None, None, None,
        );
    }

    /// Ingest one bounded chunk of gas cells including optional CGS1 v3 multi-physics columns.
    #[allow(clippy::too_many_arguments)]
    pub fn push_chunk_ext(
        &mut self,
        x: &[f32],
        y: &[f32],
        z: &[f32],
        vx: &[f32],
        vy: &[f32],
        vz: &[f32],
        nh: &[f32],
        temp: &[f32],
        z_met: &[f32],
        hsml: &[f32],
        mass: &[f32],
        x_hi: &[f32],
        bfield: Option<(&[f32], &[f32], &[f32])>,
        ne_cm3: Option<&[f32]>,
        sfr_msun_yr: Option<&[f32]>,
        dust_msun: Option<&[f32]>,
    ) {
        self.push_chunk_full(
            x,
            y,
            z,
            vx,
            vy,
            vz,
            nh,
            temp,
            z_met,
            hsml,
            mass,
            x_hi,
            bfield,
            ne_cm3,
            sfr_msun_yr,
            dust_msun,
            None,
        );
    }

    /// Ingest one bounded chunk of gas cells including optional CGS1 v3 multi-physics columns
    /// and CGS1 v4 tracked elemental mass fractions.
    #[allow(clippy::too_many_arguments)]
    pub fn push_chunk_full(
        &mut self,
        x: &[f32],
        y: &[f32],
        z: &[f32],
        vx: &[f32],
        vy: &[f32],
        vz: &[f32],
        nh: &[f32],
        temp: &[f32],
        z_met: &[f32],
        hsml: &[f32],
        mass: &[f32],
        x_hi: &[f32],
        bfield: Option<(&[f32], &[f32], &[f32])>,
        ne_cm3: Option<&[f32]>,
        sfr_msun_yr: Option<&[f32]>,
        dust_msun: Option<&[f32]>,
        element_abundances: Option<ElementAbundancesChunk<'_>>,
    ) {
        let n = x.len();
        if n == 0
            || y.len() < n
            || z.len() < n
            || vx.len() < n
            || vy.len() < n
            || vz.len() < n
            || nh.len() < n
            || temp.len() < n
            || z_met.len() < n
            || hsml.len() < n
            || mass.len() < n
            || x_hi.len() < n
        {
            return;
        }
        let bfield = bfield.filter(|(bx, by, bz)| {
            bx.len() >= n
                && by.len() >= n
                && bz.len() >= n
                && self.bx_ug.len() == self.x_kpc.len()
                && self.by_ug.len() == self.x_kpc.len()
                && self.bz_ug.len() == self.x_kpc.len()
        });
        let ne_cm3 = ne_cm3.filter(|ne| ne.len() >= n && self.ne_cm3.len() == self.x_kpc.len());
        let sfr_msun_yr = sfr_msun_yr
            .filter(|sfr| sfr.len() >= n && self.sfr_msun_yr.len() == self.x_kpc.len());
        let dust_msun =
            dust_msun.filter(|dust| dust.len() >= n && self.dust_msun.len() == self.x_kpc.len());
        let element_abundances = element_abundances.filter(|el| {
            el.c_frac.len() >= n
                && el.n_frac.len() >= n
                && el.o_frac.len() >= n
                && el.ne_frac.len() >= n
                && el.mg_frac.len() >= n
                && el.si_frac.len() >= n
                && el.fe_frac.len() >= n
                && self.elem_abund.c_frac.len() == self.x_kpc.len()
                && self.elem_abund.n_frac.len() == self.x_kpc.len()
                && self.elem_abund.o_frac.len() == self.x_kpc.len()
                && self.elem_abund.ne_frac.len() == self.x_kpc.len()
                && self.elem_abund.mg_frac.len() == self.x_kpc.len()
                && self.elem_abund.si_frac.len() == self.x_kpc.len()
                && self.elem_abund.fe_frac.len() == self.x_kpc.len()
        });
        let push_elem_h = element_abundances.is_some_and(|el| {
            el.h_frac.is_some_and(|h| h.len() >= n)
                && self.elem_abund.h_frac.len() == self.x_kpc.len()
        });
        self.raw_cells_scanned = self.raw_cells_scanned.saturating_add(n);
        let shift_center = if self.radius_kpc.is_some() || self.center_kpc != [0.0, 0.0, 0.0] {
            Some(self.center_kpc)
        } else if self.bbox_kpc.is_some() {
            Some(self.bbox_center_kpc)
        } else {
            None
        };

        for i in 0..n {
            let pos = [x[i] as f64, y[i] as f64, z[i] as f64];
            if !pos.iter().all(|v| v.is_finite()) {
                continue;
            }
            if let Some(bbox) = self.bbox_kpc {
                if !point_in_bbox(
                    pos,
                    bbox,
                    self.bbox_center_kpc,
                    self.bbox_half_kpc,
                    self.bbox_span_kpc,
                    self.box_size_kpc,
                ) {
                    self.cropped_by_radius = true;
                    continue;
                }
            }
            if let (Some(r), Some(r2)) = (self.radius_kpc, self.radius_sq_kpc) {
                let [dx, dy, dz] =
                    periodic_displacement(pos, self.center_kpc, self.box_size_kpc);
                let outside = if r2.is_finite() && (r == 0.0 || r2 > 0.0) {
                    let dist2 = dx * dx + dy * dy + dz * dz;
                    !dist2.is_finite() || dist2 > r2
                } else {
                    let dist = dx.hypot(dy).hypot(dz);
                    !dist.is_finite() || dist > r
                };
                if outside {
                    self.cropped_by_radius = true;
                    continue;
                }
            }
            let (ox, oy, oz) = if let Some(ref_center) = shift_center {
                let [dx, dy, dz] = periodic_displacement(pos, ref_center, self.box_size_kpc);
                (dx as f32, dy as f32, dz as f32)
            } else {
                (x[i], y[i], z[i])
            };
            if !ox.is_finite() || !oy.is_finite() || !oz.is_finite() {
                continue;
            }

            let accepted_idx = self.seen_accepted;
            self.seen_accepted = self.seen_accepted.saturating_add(1);
            if self.effective_stride > 1 && !accepted_idx.is_multiple_of(self.effective_stride) {
                self.strided_by_budget = true;
                continue;
            }

            self.x_kpc.push(ox);
            self.y_kpc.push(oy);
            self.z_kpc.push(oz);
            self.vx_kms.push(vx[i]);
            self.vy_kms.push(vy[i]);
            self.vz_kms.push(vz[i]);
            self.nh_cm3.push(nh[i]);
            self.temp_k.push(temp[i]);
            self.metallicity_zsun.push(z_met[i]);
            self.hsml_kpc.push(hsml[i]);
            self.mass_msun.push(mass[i]);
            self.x_hi.push(x_hi[i]);
            if let Some((bx, by, bz)) = bfield {
                self.bx_ug.push(bx[i]);
                self.by_ug.push(by[i]);
                self.bz_ug.push(bz[i]);
            }
            if let Some(ne) = ne_cm3 {
                self.ne_cm3.push(ne[i]);
            }
            if let Some(sfr) = sfr_msun_yr {
                self.sfr_msun_yr.push(sfr[i]);
            }
            if let Some(dust) = dust_msun {
                self.dust_msun.push(dust[i]);
            }
            if let Some(el) = element_abundances {
                self.elem_abund.c_frac.push(el.c_frac[i]);
                self.elem_abund.n_frac.push(el.n_frac[i]);
                self.elem_abund.o_frac.push(el.o_frac[i]);
                self.elem_abund.ne_frac.push(el.ne_frac[i]);
                self.elem_abund.mg_frac.push(el.mg_frac[i]);
                self.elem_abund.si_frac.push(el.si_frac[i]);
                self.elem_abund.fe_frac.push(el.fe_frac[i]);
                if push_elem_h {
                    if let Some(h) = el.h_frac {
                        self.elem_abund.h_frac.push(h[i]);
                    }
                }
            }

            if let Some(budget) = self.max_cells {
                let threshold = budget.saturating_mul(2).max(2);
                if self.x_kpc.len() >= threshold {
                    self.compact_by(2);
                    self.effective_stride = self.effective_stride.saturating_mul(2);
                }
            }
        }
    }

    /// Finalize into a `GasSnapshot` + `StreamingLoadStats`, enforcing `cells_loaded <= max_cells`.
    #[allow(clippy::too_many_arguments)]
    pub fn finish(
        self,
        meta: SnapshotMeta,
        stars: Option<StarParticles>,
        shards_total: usize,
        shards_read: usize,
        shards_skipped: usize,
        elapsed_ms: f64,
    ) -> (GasSnapshot, StreamingLoadStats) {
        self.finish_with_bhs(meta, stars, None, shards_total, shards_read, shards_skipped, elapsed_ms)
    }

    /// Finalize into a `GasSnapshot` + `StreamingLoadStats` including optional `PartType5` SMBHs.
    #[allow(clippy::too_many_arguments)]
    pub fn finish_with_bhs(
        mut self,
        mut meta: SnapshotMeta,
        stars: Option<StarParticles>,
        black_holes: Option<crate::snapshot::BlackHoleParticles>,
        shards_total: usize,
        shards_read: usize,
        shards_skipped: usize,
        elapsed_ms: f64,
    ) -> (GasSnapshot, StreamingLoadStats) {
        if let Some(budget) = self.max_cells {
            if self.x_kpc.len() > budget {
                let step = self.x_kpc.len().div_ceil(budget).max(2);
                self.compact_by(step);
            }
            if self.x_kpc.len() > budget {
                self.x_kpc.truncate(budget);
                self.y_kpc.truncate(budget);
                self.z_kpc.truncate(budget);
                self.vx_kms.truncate(budget);
                self.vy_kms.truncate(budget);
                self.vz_kms.truncate(budget);
                self.nh_cm3.truncate(budget);
                self.temp_k.truncate(budget);
                self.metallicity_zsun.truncate(budget);
                self.hsml_kpc.truncate(budget);
                self.mass_msun.truncate(budget);
                self.x_hi.truncate(budget);
                if self.bx_ug.len() > budget {
                    self.bx_ug.truncate(budget);
                    self.by_ug.truncate(budget);
                    self.bz_ug.truncate(budget);
                }
                if self.ne_cm3.len() > budget {
                    self.ne_cm3.truncate(budget);
                }
                if self.sfr_msun_yr.len() > budget {
                    self.sfr_msun_yr.truncate(budget);
                }
                if self.dust_msun.len() > budget {
                    self.dust_msun.truncate(budget);
                }
                if self.elem_abund.c_frac.len() > budget {
                    self.elem_abund.c_frac.truncate(budget);
                    self.elem_abund.n_frac.truncate(budget);
                    self.elem_abund.o_frac.truncate(budget);
                    self.elem_abund.ne_frac.truncate(budget);
                    self.elem_abund.mg_frac.truncate(budget);
                    self.elem_abund.si_frac.truncate(budget);
                    self.elem_abund.fe_frac.truncate(budget);
                }
                if self.elem_abund.h_frac.len() > budget {
                    self.elem_abund.h_frac.truncate(budget);
                }
                self.strided_by_budget = true;
            }
        }

        let cells_loaded = self.x_kpc.len();
        meta.num_cells = cells_loaded;
        if let Some(r) = self.radius_kpc {
            meta.crop_radius_kpc = Some(r.max(0.5));
            // Preserve the parent simulation box size when known; only fall back to 2r if unset.
            if !meta.box_size_kpc.is_finite() || meta.box_size_kpc <= 0.0 {
                let two_r = 2.0 * r;
                meta.box_size_kpc = if two_r.is_finite() {
                    two_r.max(1.0)
                } else {
                    f64::MAX
                };
            }
            meta.rvir_kpc = r.max(1.0);
            // A spherical crop is not a periodic domain; never tile it.
            meta.periodic = false;
            meta.periodic_origin_kpc = None;
        } else if self.bbox_kpc.is_some() {
            let max_span = self.bbox_span_kpc[0]
                .max(self.bbox_span_kpc[1])
                .max(self.bbox_span_kpc[2]);
            let eff_extent = max_span.max(1.0);
            meta.crop_radius_kpc = Some(0.5 * eff_extent);
            if !meta.box_size_kpc.is_finite() || meta.box_size_kpc <= 0.0 {
                meta.box_size_kpc = eff_extent;
            }
            meta.rvir_kpc = (0.35 * eff_extent).max(1.0);
            meta.periodic = false;
            meta.periodic_origin_kpc = None;
            meta.center_kpc = self.bbox_center_kpc;
        }
        if self.center_kpc != [0.0, 0.0, 0.0] {
            meta.center_kpc = self.center_kpc;
        }

        let shift_center = if self.radius_kpc.is_some() || self.center_kpc != [0.0, 0.0, 0.0] {
            Some(self.center_kpc)
        } else if self.bbox_kpc.is_some() {
            Some(self.bbox_center_kpc)
        } else {
            None
        };
        // The kept cells are recentred on `shift_center`; record that frame as the bridge does, so
        // `effective_center_kpc` takes the origin and not the crop centre in the parent frame.
        if shift_center.is_some_and(|c| c != [0.0; 3]) {
            meta.file_to_local_basis
                .get_or_insert([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]);
        }

        let mut star_stride_factor = None;
        let filtered_stars = stars.and_then(|st| {
            let st_len = st.len();
            if st_len == 0
                || st.y_kpc.len() < st_len
                || st.z_kpc.len() < st_len
                || st.hsml_kpc.len() < st_len
                || st.lum_g.len() < st_len
                || st.lum_r.len() < st_len
                || st.lum_i.len() < st_len
            {
                return None;
            }
            let has_kin = st.has_kinematics()
                && st.vx_kms.len() >= st_len
                && st.vy_kms.len() >= st_len
                && st.vz_kms.len() >= st_len
                && st.mass_msun.len() >= st_len
                && st.age_gyr.len() >= st_len
                && st.metallicity_zsun.len() >= st_len;
            let mut sx = Vec::new();
            let mut sy = Vec::new();
            let mut sz = Vec::new();
            let mut sh = Vec::new();
            let mut slg = Vec::new();
            let mut slr = Vec::new();
            let mut sli = Vec::new();
            let mut svx = Vec::new();
            let mut svy = Vec::new();
            let mut svz = Vec::new();
            let mut smass = Vec::new();
            let mut sage = Vec::new();
            let mut smet = Vec::new();
            for i in 0..st_len {
                let pos = [st.x_kpc[i] as f64, st.y_kpc[i] as f64, st.z_kpc[i] as f64];
                if !pos.iter().all(|v| v.is_finite()) {
                    continue;
                }
                if let Some(bbox) = self.bbox_kpc {
                    if !point_in_bbox(
                        pos,
                        bbox,
                        self.bbox_center_kpc,
                        self.bbox_half_kpc,
                        self.bbox_span_kpc,
                        self.box_size_kpc,
                    ) {
                        continue;
                    }
                }
                if let (Some(r), Some(r2)) = (self.radius_kpc, self.radius_sq_kpc) {
                    let [dx, dy, dz] =
                        periodic_displacement(pos, self.center_kpc, self.box_size_kpc);
                    let outside = if r2.is_finite() {
                        let dist2 = dx * dx + dy * dy + dz * dz;
                        !dist2.is_finite() || dist2 > r2
                    } else {
                        let dist = dx.hypot(dy).hypot(dz);
                        !dist.is_finite() || dist > r
                    };
                    if outside {
                        continue;
                    }
                }
                let (ox, oy, oz) = if let Some(ref_center) = shift_center {
                    let [dx, dy, dz] = periodic_displacement(pos, ref_center, self.box_size_kpc);
                    (dx as f32, dy as f32, dz as f32)
                } else {
                    (st.x_kpc[i], st.y_kpc[i], st.z_kpc[i])
                };
                if !ox.is_finite() || !oy.is_finite() || !oz.is_finite() {
                    continue;
                }
                sx.push(ox);
                sy.push(oy);
                sz.push(oz);
                sh.push(st.hsml_kpc[i]);
                slg.push(st.lum_g[i]);
                slr.push(st.lum_r[i]);
                sli.push(st.lum_i[i]);
                if has_kin {
                    svx.push(st.vx_kms[i]);
                    svy.push(st.vy_kms[i]);
                    svz.push(st.vz_kms[i]);
                    smass.push(st.mass_msun[i]);
                    sage.push(st.age_gyr[i]);
                    smet.push(st.metallicity_zsun[i]);
                }
            }
            if let Some(budget) = self.max_cells {
                if sx.len() > budget {
                    let step = sx.len().div_ceil(budget).max(2);
                    // Each kept star stands for `step` stars: its light and mass are scaled.
                    let weight = step as f32;
                    star_stride_factor = Some(step as f64);
                    let mut w = 0usize;
                    let mut r = 0usize;
                    while r < sx.len() && w < budget {
                        sx[w] = sx[r];
                        sy[w] = sy[r];
                        sz[w] = sz[r];
                        sh[w] = sh[r];
                        slg[w] = slg[r] * weight;
                        slr[w] = slr[r] * weight;
                        sli[w] = sli[r] * weight;
                        if has_kin {
                            svx[w] = svx[r];
                            svy[w] = svy[r];
                            svz[w] = svz[r];
                            smass[w] = smass[r] * weight;
                            sage[w] = sage[r];
                            smet[w] = smet[r];
                        }
                        w += 1;
                        r += step;
                    }
                    sx.truncate(w);
                    sy.truncate(w);
                    sz.truncate(w);
                    sh.truncate(w);
                    slg.truncate(w);
                    slr.truncate(w);
                    sli.truncate(w);
                    if has_kin {
                        svx.truncate(w);
                        svy.truncate(w);
                        svz.truncate(w);
                        smass.truncate(w);
                        sage.truncate(w);
                        smet.truncate(w);
                    }
                }
            }
            if sx.is_empty() {
                None
            } else {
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
            }
        });

        let filtered_bhs = black_holes.and_then(|bh| {
            let bh_len = bh.len();
            if bh_len == 0
                || bh.y_kpc.len() < bh_len
                || bh.z_kpc.len() < bh_len
                || bh.vx_kms.len() < bh_len
                || bh.vy_kms.len() < bh_len
                || bh.vz_kms.len() < bh_len
                || bh.mass_msun.len() < bh_len
                || bh.mdot_msun_yr.len() < bh_len
                || bh.cum_egy_therm.len() < bh_len
                || bh.cum_egy_kin.len() < bh_len
                || bh.eddington_ratio.len() < bh_len
            {
                return None;
            }
            let mut out = crate::snapshot::BlackHoleParticles::default();
            for i in 0..bh_len {
                let pos = [bh.x_kpc[i] as f64, bh.y_kpc[i] as f64, bh.z_kpc[i] as f64];
                if !pos.iter().all(|v| v.is_finite()) {
                    continue;
                }
                if let Some(bbox) = self.bbox_kpc {
                    if !point_in_bbox(
                        pos,
                        bbox,
                        self.bbox_center_kpc,
                        self.bbox_half_kpc,
                        self.bbox_span_kpc,
                        self.box_size_kpc,
                    ) {
                        continue;
                    }
                }
                if let (Some(r), Some(r2)) = (self.radius_kpc, self.radius_sq_kpc) {
                    let [dx, dy, dz] =
                        periodic_displacement(pos, self.center_kpc, self.box_size_kpc);
                    let outside = if r2.is_finite() {
                        let dist2 = dx * dx + dy * dy + dz * dz;
                        !dist2.is_finite() || dist2 > r2
                    } else {
                        let dist = dx.hypot(dy).hypot(dz);
                        !dist.is_finite() || dist > r
                    };
                    if outside {
                        continue;
                    }
                }
                let (ox, oy, oz) = if let Some(ref_center) = shift_center {
                    let [dx, dy, dz] = periodic_displacement(pos, ref_center, self.box_size_kpc);
                    (dx as f32, dy as f32, dz as f32)
                } else {
                    (bh.x_kpc[i], bh.y_kpc[i], bh.z_kpc[i])
                };
                if !ox.is_finite() || !oy.is_finite() || !oz.is_finite() {
                    continue;
                }
                out.x_kpc.push(ox);
                out.y_kpc.push(oy);
                out.z_kpc.push(oz);
                out.vx_kms.push(bh.vx_kms[i]);
                out.vy_kms.push(bh.vy_kms[i]);
                out.vz_kms.push(bh.vz_kms[i]);
                out.mass_msun.push(bh.mass_msun[i]);
                out.mdot_msun_yr.push(bh.mdot_msun_yr[i]);
                out.cum_egy_therm.push(bh.cum_egy_therm[i]);
                out.cum_egy_kin.push(bh.cum_egy_kin[i]);
                out.eddington_ratio.push(bh.eddington_ratio[i]);
            }
            if let Some(budget) = self.max_cells {
                if out.x_kpc.len() > budget {
                    let step = out.x_kpc.len().div_ceil(budget).max(2);
                    let mut w = 0usize;
                    let mut r = 0usize;
                    while r < out.x_kpc.len() && w < budget {
                        out.x_kpc[w] = out.x_kpc[r];
                        out.y_kpc[w] = out.y_kpc[r];
                        out.z_kpc[w] = out.z_kpc[r];
                        out.vx_kms[w] = out.vx_kms[r];
                        out.vy_kms[w] = out.vy_kms[r];
                        out.vz_kms[w] = out.vz_kms[r];
                        out.mass_msun[w] = out.mass_msun[r];
                        out.mdot_msun_yr[w] = out.mdot_msun_yr[r];
                        out.cum_egy_therm[w] = out.cum_egy_therm[r];
                        out.cum_egy_kin[w] = out.cum_egy_kin[r];
                        out.eddington_ratio[w] = out.eddington_ratio[r];
                        w += 1;
                        r += step;
                    }
                    out.x_kpc.truncate(w);
                    out.y_kpc.truncate(w);
                    out.z_kpc.truncate(w);
                    out.vx_kms.truncate(w);
                    out.vy_kms.truncate(w);
                    out.vz_kms.truncate(w);
                    out.mass_msun.truncate(w);
                    out.mdot_msun_yr.truncate(w);
                    out.cum_egy_therm.truncate(w);
                    out.cum_egy_kin.truncate(w);
                    out.eddington_ratio.truncate(w);
                }
            }
            if out.is_empty() { None } else { Some(out) }
        });

        let element_abundances = if self.elem_abund.is_valid_for(cells_loaded) {
            Some(self.elem_abund)
        } else {
            None
        };

        let mut snap = GasSnapshot {
            meta,
            x_kpc: self.x_kpc,
            y_kpc: self.y_kpc,
            z_kpc: self.z_kpc,
            vx_kms: self.vx_kms,
            vy_kms: self.vy_kms,
            vz_kms: self.vz_kms,
            nh_cm3: self.nh_cm3,
            temp_k: self.temp_k,
            metallicity_zsun: self.metallicity_zsun,
            hsml_kpc: self.hsml_kpc,
            mass_msun: self.mass_msun,
            x_hi: self.x_hi,
            bx_ug: self.bx_ug,
            by_ug: self.by_ug,
            bz_ug: self.bz_ug,
            ne_cm3: self.ne_cm3,
            sfr_msun_yr: self.sfr_msun_yr,
            dust_msun: self.dust_msun,
            eeos_hi: None,
            stars: filtered_stars,
            black_holes: filtered_bhs,
            element_abundances,
        };
        snap.sanitize_element_abundances();
        apply_eeos_unless_grid_code(&mut snap);

        let stride_factor = if self.strided_by_budget && cells_loaded > 0 {
            Some((self.seen_accepted as f64 / cells_loaded as f64).max(1.0))
        } else {
            None
        };
        let sampling = Some(
            if self.strided_by_budget {
                "stride"
            } else {
                "full"
            }
            .to_string(),
        );
        let mut unit_warnings = Vec::new();
        let extensive_rescaled = stride_factor.is_some_and(|sf| snap.rescale_extensive(sf));
        if let Some(sf) = stride_factor.filter(|_| extensive_rescaled) {
            unit_warnings.push(stride_rescale_warning(sf));
        }

        let stats = StreamingLoadStats {
            center_source: None,
            shards_total,
            shards_read,
            shards_skipped,
            raw_cells_scanned: self.raw_cells_scanned,
            cells_loaded,
            cropped_by_radius: self.cropped_by_radius,
            strided_by_budget: self.strided_by_budget,
            elapsed_ms,
            unit_warnings,
            reader: None,
            stride_factor,
            sampling,
            halo_cells: None,
            extensive_rescaled,
            star_stride_factor,
            star_sampling: star_stride_factor.map(|_| "stride".to_string()),
        };
        (snap, stats)
    }
}

/// Apply a [`SubvolumeFilter`] to an in-memory [`GasSnapshot`] in bounded chunks,
/// handling periodic box wrapping and deterministic `max_cells` striding.
pub fn filter_snapshot_subvolume(
    snap: &GasSnapshot,
    filter: &SubvolumeFilter,
) -> (GasSnapshot, StreamingLoadStats) {
    filter_snapshot_subvolume_with_bbox(snap, filter, None)
        .expect("None bbox cannot fail validation")
}

/// Apply a [`SubvolumeFilter`] and optional axis-aligned bounding box `[xmin, ymin, zmin, xmax, ymax, zmax]`
/// to an in-memory [`GasSnapshot`] in bounded chunks, preserving `element_abundances`, handling
/// periodic box wrapping, and enforcing `max_cells` across gas, stars, and black holes.
pub fn filter_snapshot_subvolume_with_bbox(
    snap: &GasSnapshot,
    filter: &SubvolumeFilter,
    bbox: Option<[f64; 6]>,
) -> Result<(GasSnapshot, StreamingLoadStats), SnapshotError> {
    let t0 = Instant::now();
    let clean = filter.sanitized();
    let effective_box = if bbox.is_some() && !snap.meta.periodic {
        0.0
    } else {
        snap.meta.box_size_kpc
    };
    let mut acc = SubvolumeChunkAccumulator::new(&clean, effective_box);
    if let Some(b) = bbox {
        acc = acc.with_bbox(b)?;
    }
    let n = [
        snap.len(),
        snap.y_kpc.len(),
        snap.z_kpc.len(),
        snap.vx_kms.len(),
        snap.vy_kms.len(),
        snap.vz_kms.len(),
        snap.nh_cm3.len(),
        snap.temp_k.len(),
        snap.metallicity_zsun.len(),
        snap.hsml_kpc.len(),
        snap.mass_msun.len(),
        snap.x_hi.len(),
    ]
    .into_iter()
    .min()
    .unwrap_or(0);
    let has_b = snap.has_bfield();
    let has_ne = snap.has_ne();
    let has_sfr = snap.has_sfr();
    let has_dust = snap.has_dust();
    let elem = snap
        .element_abundances
        .as_ref()
        .filter(|e| e.is_valid_for(n));
    let has_elem_h = elem.is_some_and(|e| e.h_frac.len() >= n);
    let mut start = 0usize;
    while start < n {
        let end = (start + DEFAULT_STREAM_CHUNK_CELLS).min(n);
        acc.push_chunk_full(
            &snap.x_kpc[start..end],
            &snap.y_kpc[start..end],
            &snap.z_kpc[start..end],
            &snap.vx_kms[start..end],
            &snap.vy_kms[start..end],
            &snap.vz_kms[start..end],
            &snap.nh_cm3[start..end],
            &snap.temp_k[start..end],
            &snap.metallicity_zsun[start..end],
            &snap.hsml_kpc[start..end],
            &snap.mass_msun[start..end],
            &snap.x_hi[start..end],
            if has_b {
                Some((
                    &snap.bx_ug[start..end],
                    &snap.by_ug[start..end],
                    &snap.bz_ug[start..end],
                ))
            } else {
                None
            },
            if has_ne { Some(&snap.ne_cm3[start..end]) } else { None },
            if has_sfr { Some(&snap.sfr_msun_yr[start..end]) } else { None },
            if has_dust { Some(&snap.dust_msun[start..end]) } else { None },
            elem.map(|e| ElementAbundancesChunk {
                c_frac: &e.c_frac[start..end],
                n_frac: &e.n_frac[start..end],
                o_frac: &e.o_frac[start..end],
                ne_frac: &e.ne_frac[start..end],
                mg_frac: &e.mg_frac[start..end],
                si_frac: &e.si_frac[start..end],
                fe_frac: &e.fe_frac[start..end],
                h_frac: if has_elem_h {
                    Some(&e.h_frac[start..end])
                } else {
                    None
                },
            }),
        );
        start = end;
    }
    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    Ok(acc.finish_with_bhs(
        snap.meta.clone(),
        snap.stars.clone(),
        snap.black_holes.clone(),
        1,
        1,
        0,
        elapsed_ms,
    ))
}

fn empty_snapshot_for_skipped_subvolume(
    name: String,
    filter: &SubvolumeFilter,
    format: SimFormat,
) -> GasSnapshot {
    let clean = filter.sanitized();
    let radius = clean.radius_kpc.unwrap_or(100.0);
    GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: clean.radius_kpc.filter(|r| r.is_finite() && *r > 0.0),
            name,
            format,
            num_cells: 0,
            redshift: 0.0,
            box_size_kpc: if clean.radius_kpc.is_some() {
                0.0
            } else {
                (2.0 * radius).max(1.0)
            },
            center_kpc: clean.center_kpc.unwrap_or([0.0, 0.0, 0.0]),
            rvir_kpc: radius.max(1.0),
            eeos_reconstructed_cells: 0,
            eeos_cold_fraction: 0.0,
            xhat: [1.0, 0.0, 0.0],
            yhat: [0.0, 1.0, 0.0],
            lhat: [0.0, 0.0, 1.0],
            cosmology: None,
            vsys_kms: None,
            file_to_local_basis: None,
            sanitized_counts: Default::default(),
            gas_kernel: None,
            sf_gas: None,
        },
        x_kpc: Vec::new(),
        y_kpc: Vec::new(),
        z_kpc: Vec::new(),
        vx_kms: Vec::new(),
        vy_kms: Vec::new(),
        vz_kms: Vec::new(),
        nh_cm3: Vec::new(),
        temp_k: Vec::new(),
        metallicity_zsun: Vec::new(),
        hsml_kpc: Vec::new(),
        mass_msun: Vec::new(),
        x_hi: Vec::new(),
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
    }
}

/// Header cosmology (`hubble`, `omega_m`, `omega_lambda`) from the bridge's `CGS_STREAM_STATS`
/// line. `None` for non-comoving runs, missing keys, or values `FlatLcdmCosmology::from_header`
/// rejects, so callers fall back to Planck 2018 only when the file truly carries no cosmology.
pub fn bridge_header_cosmology(stderr: &str) -> Option<crate::cosmology::FlatLcdmCosmology> {
    let line = stderr
        .lines()
        .rev()
        .find_map(|l| l.trim().strip_prefix("CGS_STREAM_STATS:"))?;
    let v: serde_json::Value = serde_json::from_str(line.trim()).ok()?;
    if v.get("comoving").and_then(|c| c.as_bool()) != Some(true) {
        return None;
    }
    let f = |k: &str| v.get(k).and_then(|x| x.as_f64());
    crate::cosmology::FlatLcdmCosmology::from_header(f("hubble")?, f("omega_m")?, f("omega_lambda")?)
}

/// Parse optional `CGS_STREAM_STATS:{...}` flat JSON telemetry emitted on stderr by the HDF5 bridge.
fn parse_bridge_streaming_stats(stderr: &str) -> Option<StreamingLoadStats> {
    const PREFIX: &str = "CGS_STREAM_STATS:";
    let json_str = stderr
        .lines()
        .rev()
        .find_map(|line| line.trim().strip_prefix(PREFIX))?
        .trim();
    let inner = json_str.strip_prefix('{')?.strip_suffix('}')?;
    let mut stats = StreamingLoadStats::default();
    let mut parsed_any = false;
    for pair in inner.split(',') {
        let Some((raw_k, raw_v)) = pair.split_once(':') else {
            continue;
        };
        let key = raw_k.trim().trim_matches('"');
        let val = raw_v.trim().trim_matches('"');
        match key {
            "shards_total" => {
                if let Ok(v) = val.parse::<usize>() {
                    stats.shards_total = v;
                    parsed_any = true;
                }
            }
            "shards_read" => {
                if let Ok(v) = val.parse::<usize>() {
                    stats.shards_read = v;
                    parsed_any = true;
                }
            }
            "shards_skipped" => {
                if let Ok(v) = val.parse::<usize>() {
                    stats.shards_skipped = v;
                    parsed_any = true;
                }
            }
            "raw_cells_scanned" => {
                if let Ok(v) = val.parse::<usize>() {
                    stats.raw_cells_scanned = v;
                    parsed_any = true;
                }
            }
            "cells_loaded" => {
                if let Ok(v) = val.parse::<usize>() {
                    stats.cells_loaded = v;
                    parsed_any = true;
                }
            }
            "cropped_by_radius" => {
                if let Ok(v) = val.parse::<bool>() {
                    stats.cropped_by_radius = v;
                    parsed_any = true;
                }
            }
            "strided_by_budget" => {
                if let Ok(v) = val.parse::<bool>() {
                    stats.strided_by_budget = v;
                    parsed_any = true;
                }
            }
            "elapsed_ms" => {
                if let Ok(v) = val.parse::<f64>() {
                    if v.is_finite() && v >= 0.0 {
                        stats.elapsed_ms = v;
                        parsed_any = true;
                    }
                }
            }
            _ => {}
        }
    }
    // The flat split above cannot read string arrays or strings containing commas/colons, so
    // extract structured fields (`unit_warnings`, `reader`, `stride_factor`, `sampling`) from real JSON.
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(json_str) {
        stats.unit_warnings = v
            .get("unit_warnings")
            .and_then(|w| serde_json::from_value(w.clone()).ok())
            .unwrap_or_default();
        stats.reader = v
            .get("reader")
            .and_then(|r| r.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        stats.stride_factor = v
            .get("stride_factor")
            .and_then(|f| f.as_f64())
            .filter(|f| f.is_finite() && *f >= 1.0);
        stats.sampling = v
            .get("sampling")
            .and_then(|s| s.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        stats.halo_cells = v
            .get("halo_cells")
            .and_then(|h| serde_json::from_value(h.clone()).ok());
        stats.extensive_rescaled =
            v.get("extensive_rescaled").and_then(|b| b.as_bool()).unwrap_or(false);
        stats.star_stride_factor = v
            .get("star_stride_factor")
            .and_then(|f| f.as_f64())
            .filter(|f| f.is_finite() && *f > 1.0);
        stats.center_source = v.get("center_source").and_then(|r| r.as_str()).map(str::to_string);
        stats.star_sampling = v.get("star_sampling").and_then(|r| r.as_str()).map(str::to_string);
        if stats.reader.is_some()
            || !stats.unit_warnings.is_empty()
            || stats.stride_factor.is_some()
            || stats.sampling.is_some()
        {
            parsed_any = true;
        }
    }
    parsed_any.then_some(stats)
}

/// Default budget of the HDF5 bridge snapshot cache (`<cache_dir>/snapcache`). One entry is the
/// bridge's CGS1 output, about 0.77x the source cutout (536 MB for a 700 MB TNG50 cutout).
pub const DEFAULT_SNAP_CACHE_MAX_MB: u64 = 8192;
/// Bump when the key recipe or the stored entry layout changes.
const SNAP_CACHE_LAYOUT: &str = "cgs-bridge-snap-v1";
const SNAP_CACHE_MAGIC: &[u8; 8] = b"CGSBSNP1";

/// Disk cache for HDF5 bridge output under `<cache_root>/snapcache`, sized by
/// `CGS_SNAP_CACHE_MAX_MB` (default [`DEFAULT_SNAP_CACHE_MAX_MB`]); `0` disables it.
pub fn bridge_snapshot_cache(cache_root: &Path) -> Option<DerivedDiskCache> {
    let max_mb = std::env::var("CGS_SNAP_CACHE_MAX_MB")
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .unwrap_or(DEFAULT_SNAP_CACHE_MAX_MB);
    (max_mb > 0).then(|| DerivedDiskCache::in_dir(cache_root.join("snapcache")).with_max_mb(max_mb))
}

/// Names and mtimes of the group catalogues beside a snapshot file or its `snapdir_*`, where the bridge
/// looks for them: one that is added, replaced or removed must miss.
/// shortcut: a catalogue file rewritten in place inside `groups_NNN` is not seen; delete the cache then.
fn catalogue_stamps(shard: &Path) -> Vec<(String, u128)> {
    let Some(here) = fs::canonicalize(shard).ok().and_then(|s| s.parent().map(Path::to_path_buf)) else { return Vec::new() };
    let in_snapdir = here.file_name().is_some_and(|n| n.to_string_lossy().starts_with("snapdir"));
    let mut found: Vec<(String, u128)> = here
        .ancestors()
        .take(if in_snapdir { 2 } else { 1 })
        .filter_map(|dir| fs::read_dir(dir).ok())
        .flat_map(|entries| entries.flatten())
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            if !(name.starts_with("groups_") || name.starts_with("fof_subhalo_tab_")) {
                return None;
            }
            let mtime = fs::metadata(e.path()).ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
            Some((name, mtime.as_nanos()))
        })
        .collect();
    found.sort();
    found
}

/// Cache key for one bridge run: every shard's canonical path, size and mtime (ns), the bytes of
/// the bridge script and its `_hdf5_common.py` helper, the interpreter and the exact argv
/// (selection, budget, cull plan). `None` means "do not cache": not plain HDF5 (AMR outputs read
/// files the shard list never stats) or any stat/read failed.
fn bridge_cache_key(
    argv: &[std::ffi::OsString],
    shard_set: &SnapshotShardSet,
    bridge_script: &Path,
) -> Option<DerivedCacheKey> {
    if shard_set.format != FileFormat::Hdf5 || shard_set.shards.is_empty() {
        return None;
    }
    let mut h = Sha256Hasher::new();
    h.update(SNAP_CACHE_LAYOUT.as_bytes());
    h.update(&[0]);
    let mut arg_idx = 0usize;
    while arg_idx < argv.len() {
        let arg = &argv[arg_idx];
        h.update(&[0]);
        h.update(arg.to_string_lossy().as_bytes());
        if arg == BRICK_RANGES_FILE_ARG {
            if let Some(file_arg) = argv.get(arg_idx + 1) {
                let contents = fs::read(Path::new(file_arg)).ok()?;
                h.update(&[0]);
                h.update(&contents);
                arg_idx += 2;
                continue;
            }
        }
        arg_idx += 1;
    }
    h.update(&[0, 1]);
    h.update(&fs::read(bridge_script).ok()?);
    // shortcut: python package versions (h5py/numpy/scipy) are not in the key; an upgrade that
    // changes bridge output needs a cache clear. Upgrade by asking the bridge for its versions.
    let common = bridge_script.with_file_name("_hdf5_common.py");
    if common.exists() {
        h.update(&[0, 2]);
        h.update(&fs::read(&common).ok()?);
    }
    for shard in &shard_set.shards {
        let meta = fs::metadata(shard).ok()?;
        let mtime = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
        h.update(&[0, 3]);
        h.update(fs::canonicalize(shard).ok()?.to_string_lossy().as_bytes());
        h.update(&meta.len().to_le_bytes());
        h.update(&mtime.as_nanos().to_le_bytes());
    }
    for (name, mtime) in catalogue_stamps(&shard_set.shards[0]) {
        h.update(&[0, 4]);
        h.update(name.as_bytes());
        h.update(&mtime.to_le_bytes());
    }
    Some(DerivedCacheKey::from_parts(SNAP_CACHE_LAYOUT, 0, 0, h.finalize_hex()))
}

/// Entry layout: `stdout | stderr | stdout_len u64 | stderr_len u64 | magic`. A truncated or
/// foreign file fails the trailer check, is removed and treated as a miss.
fn bridge_cache_get(cache: &DerivedDiskCache, key: &DerivedCacheKey) -> Option<(Vec<u8>, String)> {
    let mut bytes = cache.get(key)?;
    let n = bytes.len();
    let parsed = (n >= 24 && &bytes[n - 8..] == SNAP_CACHE_MAGIC).then(|| {
        let out_bytes: [u8; 8] = bytes[n - 24..n - 16].try_into().ok()?;
        let err_bytes: [u8; 8] = bytes[n - 16..n - 8].try_into().ok()?;
        Some((u64::from_le_bytes(out_bytes), u64::from_le_bytes(err_bytes)))
    }).flatten();
    match parsed {
        Some((out_len, err_len)) if out_len.checked_add(err_len) == Some(n as u64 - 24) => {
            let out_len = out_len as usize;
            let stderr =
                String::from_utf8_lossy(&bytes[out_len..out_len + err_len as usize]).into_owned();
            bytes.truncate(out_len);
            Some((bytes, stderr))
        }
        _ => {
            cache.remove(key);
            None
        }
    }
}

const DEFER_STAR_HSML_ARG: &str = "--defer-star-hsml";

/// The `--defer-star-hsml NPY` path in `args`, if the bridge was asked to defer.
fn deferred_star_coords_arg(args: &[std::ffi::OsString]) -> Option<PathBuf> {
    args.windows(2)
        .find(|w| w[0] == DEFER_STAR_HSML_ARG)
        .map(|w| PathBuf::from(&w[1]))
}

/// Whether the bridge's `CGS_STREAM_STATS` line reports deferred stellar smoothing lengths.
fn bridge_deferred_star_hsml(stderr: &str) -> bool {
    stderr
        .lines()
        .rev()
        .find_map(|l| l.trim().strip_prefix("CGS_STREAM_STATS:"))
        .and_then(|j| serde_json::from_str::<serde_json::Value>(j.trim()).ok())
        .and_then(|v| v.get("star_hsml_deferred").and_then(|b| b.as_bool()))
        .unwrap_or(false)
}

/// Cache entry for the star coordinates of a deferred run (sits next to the CGS1 entry).
fn star_coords_cache_key(key: &DerivedCacheKey) -> DerivedCacheKey {
    DerivedCacheKey {
        query_params: format!("{}|star-coords", key.query_params),
        ..key.clone()
    }
}

/// Cache entry for the filled stellar smoothing lengths of a deferred run, written by
/// [`store_deferred_star_hsml`] after the first fill so later opens skip the kNN.
fn star_hsml_cache_key(key: &DerivedCacheKey) -> DerivedCacheKey {
    DerivedCacheKey {
        query_params: format!("{}|star-hsml", key.query_params),
        ..key.clone()
    }
}

/// Little-endian f32 smoothing lengths [kpc], sanitised as `GasSnapshot::read_cgs1` sanitises the
/// star block (`sanitize_positive(&mut stars.hsml_kpc, 1.0e-3)`); `None` on a length mismatch.
pub fn decode_star_hsml(bytes: &[u8], num_stars: usize) -> Option<Vec<f32>> {
    num_stars
        .checked_mul(4)
        .is_some_and(|expected| bytes.len() == expected)
        .then(|| {
        bytes
            .as_chunks::<4>()
            .0
            .iter()
            .map(|&b| {
                let v = f32::from_le_bytes(b);
                if v.is_finite() && v > 0.0 {
                    v
                } else {
                    1.0e-3
                }
            })
            .collect()
    })
}

/// Store filled smoothing lengths under `slot` (from [`load_hdf5_subvolume_deferring_star_hsml`]),
/// so the next open of the same snapshot comes back filled from the cache.
pub fn store_deferred_star_hsml(
    cache: &DerivedDiskCache,
    slot: &DerivedCacheKey,
    hsml: &[f32],
) -> std::io::Result<()> {
    let bytes: Vec<u8> = hsml.iter().flat_map(|v| v.to_le_bytes()).collect();
    cache.put(slot, &bytes)
}

/// Parse bridge CGS1 output, serving it from `cache` when the key matches and storing fresh
/// output after it parses. `run` launches `cmd` and returns `(stdout, stderr)` of a successful
/// run; it is not called on a hit. Callers apply the same post-processing on hits and misses.
///
/// With `--defer-star-hsml NPY` in `cmd`, the per-open NPY path is left out of the key, the
/// coordinates file is cached next to the CGS1 entry, and a hit writes it back to NPY. A hit
/// whose coordinates entry is gone is a miss, so a deferred snapshot always comes with them.
pub fn bridge_snapshot_via_cache(
    cache: Option<&DerivedDiskCache>,
    cmd: Command,
    shard_set: &SnapshotShardSet,
    bridge_script: &Path,
    run: impl FnOnce(Command) -> Result<(Vec<u8>, String), SnapshotError>,
) -> Result<(GasSnapshot, String), SnapshotError> {
    bridge_snapshot_via_cache_slot(cache, cmd, shard_set, bridge_script, run)
        .map(|(snap, stderr, _)| (snap, stderr))
}

/// [`bridge_snapshot_via_cache`] that also returns the cache slot for the filled stellar
/// smoothing lengths when the snapshot comes back deferred (pass it to
/// [`store_deferred_star_hsml`]). A hit whose filled values are cached returns the stars filled,
/// writes no coordinates file and no slot.
pub fn bridge_snapshot_via_cache_slot(
    cache: Option<&DerivedDiskCache>,
    cmd: Command,
    shard_set: &SnapshotShardSet,
    bridge_script: &Path,
    run: impl FnOnce(Command) -> Result<(Vec<u8>, String), SnapshotError>,
) -> Result<(GasSnapshot, String, Option<DerivedCacheKey>), SnapshotError> {
    let name = shard_set.display_name.clone();
    let mut argv: Vec<std::ffi::OsString> = std::iter::once(cmd.get_program())
        .chain(cmd.get_args())
        .map(|a| a.to_os_string())
        .collect();
    let star_coords = deferred_star_coords_arg(&argv);
    if let Some(i) = argv.iter().position(|a| a == DEFER_STAR_HSML_ARG) {
        if i + 1 < argv.len() {
            argv[i + 1] = "<star-coords>".into();
        }
    }
    let cached = cache.zip(bridge_cache_key(&argv, shard_set, bridge_script));
    if let Some((c, key)) = &cached {
        if let Some((stdout, stderr)) = bridge_cache_get(c, key) {
            let deferred = star_coords.is_some() && bridge_deferred_star_hsml(&stderr);
            match GasSnapshot::read_cgs1(Cursor::new(stdout), name.clone()) {
                Ok(mut snap) if deferred => {
                    let n = snap.stars.as_ref().map_or(0, |s| s.len());
                    let slot = star_hsml_cache_key(key);
                    if let Some(h) = c.get(&slot).and_then(|b| decode_star_hsml(&b, n)) {
                        if let Some(stars) = snap.stars.as_mut() {
                            stars.hsml_kpc = h;
                        }
                        return Ok((snap, stderr, None));
                    }
                    if let Some(npy) = star_coords.as_ref() {
                        let coords = c.get(&star_coords_cache_key(key));
                        if coords.is_some_and(|bytes| fs::write(npy, bytes).is_ok()) {
                            return Ok((snap, stderr, Some(slot)));
                        }
                    }
                    c.remove(key);
                }
                Ok(snap) => return Ok((snap, stderr, None)),
                Err(_) => c.remove(key),
            }
        }
    }
    let (stdout, stderr) = run(cmd)?;
    let snap = GasSnapshot::read_cgs1(Cursor::new(&stdout[..]), name)?;
    let mut slot = None;
    if let Some((c, key)) = &cached {
        // An entry over the budget would evict everything else and still stay (LRU keeps the
        // newest), so it is not stored. A source or script that changed while the bridge ran may
        // have produced mixed output.
        let entry_len = (stdout.len() as u64)
            .checked_add(stderr.len() as u64)
            .and_then(|x| x.checked_add(24));
        if entry_len.is_some_and(|len| len <= c.max_bytes())
            && bridge_cache_key(&argv, shard_set, bridge_script).as_ref() == Some(key)
        {
            let coords_stored = match (&star_coords, bridge_deferred_star_hsml(&stderr)) {
                (Some(npy), true) => fs::read(npy)
                    .is_ok_and(|bytes| c.put(&star_coords_cache_key(key), &bytes).is_ok()),
                _ => true,
            };
            let lens = [stdout.len() as u64, stderr.len() as u64];
            let trailer = [lens[0].to_le_bytes(), lens[1].to_le_bytes()].concat();
            let parts: [&[u8]; 4] = [&stdout, stderr.as_bytes(), &trailer, SNAP_CACHE_MAGIC];
            if coords_stored
                && c.put_parts(key, &parts).is_ok()
                && star_coords.is_some()
                && bridge_deferred_star_hsml(&stderr)
            {
                slot = Some(star_hsml_cache_key(key));
            }
        }
    }
    Ok((snap, stderr, slot))
}

/// Bounded-RAM out-of-core HDF5 subvolume loader (single-file & multi-file `snapdir_*`).
///
/// 1. Resolves all numerically sorted shards via [`resolve_snapshot_shards`].
/// 2. Checks for a `.cgs-idx` Morton brick sidecar via [`plan_brick_index_culling`] and skips
///    all non-intersecting bricks/shards before opening bulk HDF5 datasets.
/// 3. Streams `PartType0/Coordinates` in bounded chunks with periodic box wrapping, spatial
///    spherical rejection, and deterministic `max_cells` striding so huge 58M–127M+ cell boxes
///    never allocate full-box arrays in RAM.
pub fn load_hdf5_subvolume(
    path: &Path,
    filter: &SubvolumeFilter,
) -> Result<(GasSnapshot, StreamingLoadStats), SnapshotError> {
    load_hdf5_subvolume_cached(path, filter, None)
}

/// [`load_hdf5_subvolume`] that reuses bridge output from `cache` (see [`bridge_snapshot_via_cache`]).
pub fn load_hdf5_subvolume_cached(
    path: &Path,
    filter: &SubvolumeFilter,
    cache: Option<&DerivedDiskCache>,
) -> Result<(GasSnapshot, StreamingLoadStats), SnapshotError> {
    load_hdf5_subvolume_impl(path, filter, None, cache, None, None, run_oneshot_bridge)
        .map(|(snap, stats, _)| (snap, stats))
}

/// Placeholder stellar smoothing length [kpc] the bridge writes while the 16-NN values are deferred.
pub const DEFERRED_STAR_HSML_PLACEHOLDER_KPC: f32 = 0.35;

/// [`load_hdf5_subvolume`], but stars without an explicit smoothing length keep
/// [`DEFERRED_STAR_HSML_PLACEHOLDER_KPC`] and their f64 halo-relative coordinates are saved to
/// `star_coords_npy`. Returns `true` when the bridge deferred them; fill them with
/// [`compute_deferred_star_hsml`] before anything reads `stars.hsml_kpc`. The last element is
/// the cache slot for [`store_deferred_star_hsml`] (`None` when not cached or not deferred).
/// Stars come back filled, not deferred, when an earlier fill of the same snapshot is cached.
pub fn load_hdf5_subvolume_deferring_star_hsml(
    path: &Path,
    filter: &SubvolumeFilter,
    cache: Option<&DerivedDiskCache>,
    star_coords_npy: &Path,
) -> Result<(GasSnapshot, StreamingLoadStats, bool, Option<DerivedCacheKey>), SnapshotError> {
    load_hdf5_subvolume_deferring_star_hsml_with_runner(
        path,
        filter,
        cache,
        star_coords_npy,
        None,
        run_oneshot_bridge,
    )
}

/// [`load_hdf5_subvolume_deferring_star_hsml`] with a custom bridge runner (e.g. persistent worker)
/// invoked only on a snapshot-cache miss.
pub fn load_hdf5_subvolume_deferring_star_hsml_with_runner(
    path: &Path,
    filter: &SubvolumeFilter,
    cache: Option<&DerivedDiskCache>,
    star_coords_npy: &Path,
    bridge_script_override: Option<&Path>,
    run: impl FnOnce(Command) -> Result<(Vec<u8>, String), SnapshotError>,
) -> Result<(GasSnapshot, StreamingLoadStats, bool, Option<DerivedCacheKey>), SnapshotError> {
    let _ = fs::remove_file(star_coords_npy);
    let (snap, stats, slot) = load_hdf5_subvolume_impl(
        path,
        filter,
        None,
        cache,
        Some(star_coords_npy),
        bridge_script_override,
        run,
    )?;
    // The bridge writes the coordinates file only when it deferred the stellar kNN.
    let deferred = star_coords_npy.is_file();
    Ok((snap, stats, deferred, slot.filter(|_| deferred)))
}

/// Runs the bridge's stellar 16-NN smoothing-length code (`--star-hsml-from`) on the coordinates
/// saved by [`load_hdf5_subvolume_deferring_star_hsml`]. The values are sanitised exactly as
/// `GasSnapshot::read_cgs1` sanitises the star block, so they equal an eager load bit for bit.
pub fn compute_deferred_star_hsml(
    star_coords_npy: &Path,
    num_stars: usize,
) -> Result<Vec<f32>, SnapshotError> {
    let bridge_script = require_hdf5_bridge_script()?;
    let python = resolve_python_executable();
    let output = Command::new(&python)
        .arg(&bridge_script)
        .arg("--star-hsml-from")
        .arg(star_coords_npy)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| {
            SnapshotError::Hdf5Bridge(format!("Failed to launch {python} HDF5 bridge: {e}"))
        })?;
    if !output.status.success() {
        return Err(SnapshotError::Hdf5Bridge(format_bridge_exit_error(
            output.status,
            &output.stderr,
        )));
    }
    decode_star_hsml(&output.stdout, num_stars).ok_or_else(|| {
        SnapshotError::Hdf5Bridge(format!(
            "deferred star hsml returned {} bytes for {num_stars} stars",
            output.stdout.len()
        ))
    })
}

fn format_bridge_exit_error(status: std::process::ExitStatus, stderr: &[u8]) -> String {
    let msg = String::from_utf8_lossy(stderr).trim().to_string();
    if !msg.is_empty() {
        return msg;
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(sig) = status.signal() {
            return format!("HDF5 bridge terminated by signal {sig} (empty stderr)");
        }
    }
    match status.code() {
        Some(code) => format!("HDF5 bridge exited with status {code} (empty stderr)"),
        None => "HDF5 bridge terminated abnormally (empty stderr)".to_string(),
    }
}

fn run_oneshot_bridge(mut cmd: Command) -> Result<(Vec<u8>, String), SnapshotError> {
    let program = cmd.get_program().to_string_lossy().into_owned();
    let output = cmd.output().map_err(|e| {
        SnapshotError::Hdf5Bridge(format!("Failed to launch {program} HDF5 bridge: {e}"))
    })?;
    let stderr_text = String::from_utf8_lossy(&output.stderr).into_owned();
    if !output.status.success() {
        return Err(SnapshotError::Hdf5Bridge(format_bridge_exit_error(
            output.status,
            &output.stderr,
        )));
    }
    Ok((output.stdout, stderr_text))
}

/// [`load_hdf5_subvolume`] with an optional simulation-box bounding box `[xmin, ymin, zmin, xmax, ymax, zmax]`.
pub fn load_hdf5_subvolume_with_bbox(
    path: &Path,
    filter: &SubvolumeFilter,
    bbox: Option<[f64; 6]>,
) -> Result<(GasSnapshot, StreamingLoadStats), SnapshotError> {
    load_hdf5_subvolume_impl(path, filter, bbox, None, None, None, run_oneshot_bridge)
        .map(|(snap, stats, _)| (snap, stats))
}

/// Plans spherical `.cgs-idx` culling when the snapshot's periodic `BoxSize` is not yet known.
/// If the requested sphere center lies outside the sidecar's recorded `[domain_min, domain_max]`,
/// skip culling so a periodic snapshot can wrap the center after reading its HDF5 header.
fn plan_sphere_cull_when_box_unknown(
    shard_set: &SnapshotShardSet,
    clean: &SubvolumeFilter,
) -> Option<BrickCullPlan> {
    let plan = plan_brick_index_culling(shard_set, clean, None)?;
    if let Some(c) = clean.center_kpc {
        let in_domain = load_validated_sidecar_index(shard_set).is_some_and(|(_, dir)| {
            (0..3).all(|a| c[a] >= dir.domain_min[a] as f64 && c[a] <= dir.domain_max[a] as f64)
        });
        if !in_domain {
            return None;
        }
    }
    Some(plan)
}

fn load_hdf5_subvolume_impl(
    path: &Path,
    filter: &SubvolumeFilter,
    bbox: Option<[f64; 6]>,
    cache: Option<&DerivedDiskCache>,
    defer_star_hsml: Option<&Path>,
    bridge_script_override: Option<&Path>,
    run: impl FnOnce(Command) -> Result<(Vec<u8>, String), SnapshotError>,
) -> Result<(GasSnapshot, StreamingLoadStats, Option<DerivedCacheKey>), SnapshotError> {
    let t0 = Instant::now();
    if let Some(b) = bbox {
        if !b.iter().all(|v| v.is_finite()) {
            return Err(SnapshotError::InvalidFormat(
                "Bounding box coordinates must be finite".into(),
            ));
        }
    }
    let shard_set = resolve_snapshot_shards(path)
        .map_err(|e| SnapshotError::InvalidFormat(e.to_string()))?;
    if !matches!(shard_set.format, FileFormat::Hdf5 | FileFormat::AmrYt) {
        return Err(SnapshotError::UnsupportedExtension(format!(
            "{:?}",
            shard_set.format
        )));
    }
    if let Some(reason) = shard_set.incomplete_reason() {
        return Err(SnapshotError::InvalidFormat(reason));
    }

    let clean = filter.sanitized();
    let shards_total = shard_set.shards.len();
    let cull_plan = if let Some(b) = bbox {
        let bbox_plan = plan_brick_index_culling_for_bbox(&shard_set, b, None);
        if clean.radius_kpc.is_some() {
            match (bbox_plan, plan_sphere_cull_when_box_unknown(&shard_set, &clean)) {
                (Some(bp), Some(sp)) => {
                    let sp_keys: std::collections::HashSet<(u32, u64)> = sp
                        .matching_bricks
                        .iter()
                        .map(|br| (br.shard_idx, br.cell_offset))
                        .collect();
                    let matching_bricks: Vec<SpatialBrick> = bp
                        .matching_bricks
                        .into_iter()
                        .filter(|br| sp_keys.contains(&(br.shard_idx, br.cell_offset)))
                        .collect();
                    let mut selected_shards: Vec<u32> = matching_bricks
                        .iter()
                        .map(|br| br.shard_idx)
                        .collect();
                    selected_shards.sort_unstable();
                    selected_shards.dedup();
                    let skipped_shards = shards_total.saturating_sub(selected_shards.len());
                    Some(BrickCullPlan {
                        index_path: bp.index_path,
                        total_shards: bp.total_shards,
                        selected_shards,
                        skipped_shards,
                        matching_bricks,
                    })
                }
                (bp, sp) => bp.or(sp),
            }
        } else {
            bbox_plan
        }
    } else {
        plan_sphere_cull_when_box_unknown(&shard_set, &clean)
    };

    // If a .cgs-idx Morton index proves zero bricks intersect the requested sphere or bbox, skip ALL shards immediately!
    if let Some(plan) = &cull_plan {
        if plan.matching_bricks.is_empty() {
            let snap = empty_snapshot_for_skipped_subvolume(
                shard_set.display_name.clone(),
                &clean,
                SimFormat::Gadget4,
            );
            let stats = StreamingLoadStats {
                center_source: None,
                shards_total,
                shards_read: 0,
                shards_skipped: shards_total,
                raw_cells_scanned: 0,
                cells_loaded: 0,
                cropped_by_radius: clean.radius_kpc.is_some() || bbox.is_some(),
                strided_by_budget: false,
                elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                unit_warnings: Vec::new(),
                reader: None,
                stride_factor: None,
                sampling: Some("full".to_string()),
                halo_cells: None,
                extensive_rescaled: false,
                star_stride_factor: None,
                star_sampling: None,
            };
            return Ok((snap, stats, None));
        }
    }

    let bridge_script = match bridge_script_override {
        Some(p) => p.to_path_buf(),
        None => require_hdf5_bridge_script()?,
    };

    let python = resolve_python_executable();
    let (mut cmd, _brick_ranges_guard) = subvolume_bridge_command(
        &python,
        &bridge_script,
        path,
        &clean,
        bbox,
        cull_plan.as_ref().map(|p| (p, shards_total)),
        defer_star_hsml,
    );

    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let (mut snap, stderr_text, star_hsml_slot) =
        bridge_snapshot_via_cache_slot(cache, cmd, &shard_set, &bridge_script, run)?;
    snap.meta.cosmology = bridge_header_cosmology(&stderr_text).or(snap.meta.cosmology);
    apply_eeos_unless_grid_code(&mut snap);

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let mut stats = parse_bridge_streaming_stats(&stderr_text).unwrap_or_else(|| {
        let shards_read = cull_plan
            .as_ref()
            .map(|p| p.selected_shards.len().min(shards_total))
            .unwrap_or(shards_total);
        StreamingLoadStats {
            center_source: None,
            shards_total,
            shards_read,
            shards_skipped: shards_total.saturating_sub(shards_read),
            raw_cells_scanned: snap.len(),
            cells_loaded: snap.len(),
            cropped_by_radius: clean.radius_kpc.is_some() || bbox.is_some(),
            strided_by_budget: false,
            elapsed_ms,
            unit_warnings: Vec::new(),
            reader: None,
            stride_factor: None,
            sampling: Some("full".to_string()),
            halo_cells: None,
            extensive_rescaled: false,
            star_stride_factor: None,
            star_sampling: None,
        }
    });
    stats.shards_total = shards_total;
    stats.shards_skipped = shards_total.saturating_sub(stats.shards_read);
    stats.cells_loaded = snap.len();
    stats.cropped_by_radius |= bbox.is_some();
    stats.elapsed_ms = elapsed_ms;

    Ok((snap, stats, star_hsml_slot))
}

/// Applies the eEOS cold-phase clamp to particle (SPH/moving-mesh) snapshots only.
/// Springel & Hernquist (2003) is an AREPO/Gadget sub-grid model; on RAMSES/Enzo/Athena++ cells it
/// would wrongly cool dense, feedback-heated gas.
pub fn apply_eeos_unless_grid_code(snap: &mut GasSnapshot) {
    let _ = snap.apply_eeos_cold_phase();
}

/// Generalized multi-file / single-file subvolume loader supporting HDF5 (single & `snapdir_*`),
/// `.cgs-snap` (`CGS1`), and `.npz` archives with `.cgs-idx` culling and bounded-RAM filtering.
pub fn load_multifile_subvolume(
    path: &Path,
    filter: &SubvolumeFilter,
) -> Result<(GasSnapshot, StreamingLoadStats), SnapshotError> {
    load_multifile_subvolume_with_bbox(path, filter, None)
}

/// Generalized multi-file / single-file subvolume loader with optional bounding box `[xmin,ymin,zmin,xmax,ymax,zmax]`.
pub fn load_multifile_subvolume_with_bbox(
    path: &Path,
    filter: &SubvolumeFilter,
    bbox: Option<[f64; 6]>,
) -> Result<(GasSnapshot, StreamingLoadStats), SnapshotError> {
    let t0 = Instant::now();
    let shard_set = resolve_snapshot_shards(path)
        .map_err(|e| SnapshotError::InvalidFormat(e.to_string()))?;

    match shard_set.format {
        FileFormat::Hdf5 | FileFormat::AmrYt => {
            load_hdf5_subvolume_with_bbox(path, filter, bbox)
        }
        FileFormat::CgsSnap => {
            let clean = filter.sanitized();
            let cull_plan = if let Some(b) = bbox {
                plan_brick_index_culling_for_bbox(&shard_set, b, None)
            } else {
                plan_brick_index_culling(&shard_set, &clean, None)
            };
            if let Some(plan) = cull_plan {
                if plan.matching_bricks.is_empty() {
                    let snap = empty_snapshot_for_skipped_subvolume(
                        shard_set.display_name.clone(),
                        &clean,
                        SimFormat::CgsBinary,
                    );
                    let stats = StreamingLoadStats {
                        center_source: None,
                        shards_total: shard_set.shards.len(),
                        shards_read: 0,
                        shards_skipped: shard_set.shards.len(),
                        raw_cells_scanned: 0,
                        cells_loaded: 0,
                        cropped_by_radius: true,
                        strided_by_budget: false,
                        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                        unit_warnings: Vec::new(),
                        reader: None,
                        stride_factor: None,
                        sampling: Some("full".to_string()),
                        halo_cells: None,
                        extensive_rescaled: false,
                        star_stride_factor: None,
                        star_sampling: None,
                    };
                    return Ok((snap, stats));
                }
            }
            let raw = GasSnapshot::load_cgs1_file_as_stored(&shard_set.shards[0])?;
            let (snap, mut stats) = filter_snapshot_subvolume_with_bbox(&raw, &clean, bbox)?;
            stats.elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
            Ok((snap, stats))
        }
        FileFormat::Npz => {
            let clean = filter.sanitized();
            let cull_plan = if let Some(b) = bbox {
                plan_brick_index_culling_for_bbox(&shard_set, b, None)
            } else {
                plan_brick_index_culling(&shard_set, &clean, None)
            };
            if let Some(plan) = cull_plan {
                if plan.matching_bricks.is_empty() {
                    let snap = empty_snapshot_for_skipped_subvolume(
                        shard_set.display_name.clone(),
                        &clean,
                        SimFormat::NumpyNpz,
                    );
                    let stats = StreamingLoadStats {
                        center_source: None,
                        shards_total: shard_set.shards.len(),
                        shards_read: 0,
                        shards_skipped: shard_set.shards.len(),
                        raw_cells_scanned: 0,
                        cells_loaded: 0,
                        cropped_by_radius: true,
                        strided_by_budget: false,
                        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                        unit_warnings: Vec::new(),
                        reader: None,
                        stride_factor: None,
                        sampling: Some("full".to_string()),
                        halo_cells: None,
                        extensive_rescaled: false,
                        star_stride_factor: None,
                        star_sampling: None,
                    };
                    return Ok((snap, stats));
                }
            }
            let (raw, defaulted) = GasSnapshot::load_npz_file_reporting(&shard_set.shards[0])?;
            let (snap, mut stats) = filter_snapshot_subvolume_with_bbox(&raw, &clean, bbox)?;
            stats.unit_warnings.extend(defaulted);
            stats.elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
            Ok((snap, stats))
        }
        other => Err(SnapshotError::UnsupportedExtension(format!("{other:?}"))),
    }
}

/// Maximum byte length of an inline `--brick-ranges` CLI argument before spilling to a
/// temporary manifest file (`--brick-ranges-file`) to stay well below Linux `MAX_ARG_STRLEN` (128 KiB).
pub const MAX_INLINE_BRICK_RANGES_BYTES: usize = 32 * 1024;
const BRICK_RANGES_FILE_ARG: &str = "--brick-ranges-file";

/// RAII guard for a temporary `--brick-ranges-file` manifest written when a brick list is too
/// large for inline OS argv. Removed automatically on drop.
#[derive(Debug)]
pub struct TempBrickRangesFile {
    path: PathBuf,
}

impl TempBrickRangesFile {
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempBrickRangesFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn format_merged_brick_ranges(bricks: &[SpatialBrick]) -> String {
    let mut by_shard: BTreeMap<u32, Vec<(u64, u64)>> = BTreeMap::new();
    for b in bricks {
        if b.cell_count > 0 {
            let start = b.cell_offset;
            let end = b.cell_offset.saturating_add(b.cell_count as u64);
            by_shard.entry(b.shard_idx).or_default().push((start, end));
        }
    }
    let mut parts = Vec::new();
    for (shard_idx, mut spans) in by_shard {
        spans.sort_unstable();
        let mut merged: Vec<(u64, u64)> = Vec::new();
        for (s0, s1) in spans {
            if let Some(last) = merged.last_mut() {
                if s0 <= last.1 {
                    last.1 = last.1.max(s1);
                    continue;
                }
            }
            merged.push((s0, s1));
        }
        for (s0, s1) in merged {
            parts.push(format!("{shard_idx}:{s0}:{}", s1 - s0));
        }
    }
    parts.join(",")
}

/// Attach `--shards` and `--brick-ranges` / `--brick-ranges-file` arguments from a `BrickCullPlan`
/// to `cmd`. Spills large brick lists (> 32 KiB) into a temporary manifest file so OS `MAX_ARG_STRLEN`
/// is never exceeded. Keep the returned guard alive until `cmd` finishes executing.
pub fn attach_brick_cull_args(
    cmd: &mut Command,
    plan: &BrickCullPlan,
    shards_total: usize,
) -> Option<TempBrickRangesFile> {
    if !plan.selected_shards.is_empty() && plan.selected_shards.len() < shards_total {
        let list = plan
            .selected_shards
            .iter()
            .map(|s| s.to_string())
            .collect::<Vec<_>>()
            .join(",");
        cmd.arg("--shards").arg(list);
    }
    if plan.matching_bricks.is_empty() {
        return None;
    }
    let ranges = format_merged_brick_ranges(&plan.matching_bricks);
    if ranges.is_empty() {
        return None;
    }
    if ranges.len() <= MAX_INLINE_BRICK_RANGES_BYTES {
        cmd.arg("--brick-ranges").arg(ranges);
        return None;
    }
    static SEQ: AtomicU64 = AtomicU64::new(0);
    for _ in 0..8 {
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "cgs_brick_ranges_{}_{}.txt",
            std::process::id(),
            seq
        ));
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut file) => {
                if std::io::Write::write_all(&mut file, ranges.as_bytes()).is_ok() {
                    cmd.arg(BRICK_RANGES_FILE_ARG).arg(&path);
                    return Some(TempBrickRangesFile { path });
                }
                let _ = fs::remove_file(&path);
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => break,
        }
    }
    // Fallback if temp dir is unwritable
    cmd.arg("--brick-ranges").arg(ranges);
    None
}

/// Builds the `hdf5_mmap_bridge.py` subvolume command. The snapshot path goes last, after `--`,
/// so a path starting with `-` can never be parsed as a bridge option (#844).
#[allow(clippy::too_many_arguments)]
fn subvolume_bridge_command(
    python: &str,
    bridge_script: &Path,
    path: &Path,
    clean: &SubvolumeFilter,
    bbox: Option<[f64; 6]>,
    cull: Option<(&BrickCullPlan, usize)>,
    defer_star_hsml: Option<&Path>,
) -> (Command, Option<TempBrickRangesFile>) {
    let mut cmd = Command::new(python);
    cmd.arg(bridge_script).arg("--emit-stats");

    if let Some([cx, cy, cz]) = clean.center_kpc {
        cmd.arg("--center").arg(format!("{cx},{cy},{cz}"));
    }
    if let Some(r) = clean.radius_kpc {
        cmd.arg("--radius").arg(format!("{r}"));
    }
    if let Some([x0, y0, z0, x1, y1, z1]) = bbox {
        cmd.arg("--bbox")
            .arg(format!("{x0},{y0},{z0},{x1},{y1},{z1}"));
    }
    if let Some(cap) = clean.max_cells {
        cmd.arg("--max-cells").arg(cap.to_string());
    }
    let guard =
        cull.and_then(|(plan, shards_total)| attach_brick_cull_args(&mut cmd, plan, shards_total));
    if let Some(npy) = defer_star_hsml {
        cmd.arg("--defer-star-hsml").arg(npy);
    }
    cmd.arg("--").arg(path);
    (cmd, guard)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_bridge_header_cosmology_from_stream_stats() {
        let line = |comoving: bool, om: &str| {
            format!(
                "note\nCGS_STREAM_STATS:{{\"shards_total\": 1, \"comoving\": {comoving}, \"hubble\": 0.6774, \"omega_m\": {om}, \"omega_lambda\": 0.6911, \"unit_warnings\": [\"a, b\"], \"unit_notes\": [\"UnitLength_in_cm not found, assuming kpc/h\", \"ComovingIntegrationOn not found; assuming comoving units\"]}}\n"
            )
        };
        let c = bridge_header_cosmology(&line(true, "0.3089")).unwrap();
        assert_eq!((c.h0_kms_mpc, c.omega_m), (67.74, 0.3089));
        assert_eq!(bridge_header_cosmology(&line(false, "0.3089")), None);
        assert_eq!(bridge_header_cosmology(&line(true, "null")), None);
        assert_eq!(bridge_header_cosmology("no stats"), None);
        let stats = parse_bridge_streaming_stats(&line(true, "0.3089")).unwrap();
        assert_eq!(stats.shards_total, 1);
        // unit_warnings survive (commas and colons inside the strings included); notes are not warnings.
        assert_eq!(stats.unit_warnings, vec!["a, b".to_string()]);
    }

    #[test]
    fn test_unit_warnings_reach_stats_through_both_parsers() {
        let w = "ComovingIntegrationOn not found; assuming comoving: see header, Cosmology";
        let line = format!(
            "CGS_STREAM_STATS:{{\"shards_total\": 2, \"shards_read\": 2, \"shards_skipped\": 0, \
             \"raw_cells_scanned\": 10, \"cells_loaded\": 10, \"cropped_by_radius\": false, \
             \"strided_by_budget\": false, \"sampling\": \"full\", \"elapsed_ms\": 1.5, \
             \"reader\": \"yt 4.4.0 (flash_hdf5)\", \"center_source\": \"typed\", \
             \"halo_cells\": {{\"group_id\": 2, \"subhalo_id\": 504, \"n_cells\": 10, \
             \"fof\": {{\"range\": [0, 9], \"complete\": true}}, \
             \"subhalo\": {{\"range\": [1, 7], \"complete\": false}}}}, \
             \"unit_warnings\": [\"{w}\", \"Gas Density not found\"], \"unit_notes\": []}}"
        );
        let want = vec![w.to_string(), "Gas Density not found".to_string()];
        let stderr = format!("progress\n{line}\n");
        let core = parse_bridge_streaming_stats(&stderr).unwrap();
        assert_eq!(core.unit_warnings, want);
        assert_eq!(core.reader.as_deref(), Some("yt 4.4.0 (flash_hdf5)"));
        assert_eq!(core.cells_loaded, 10);
        assert_eq!(core.center_source.as_deref(), Some("typed"));
        let halo = HaloCells {
            group_id: 2,
            subhalo_id: 504,
            n_cells: 10,
            fof: CellRange { range: [0, 9], complete: true },
            subhalo: CellRange { range: [1, 7], complete: false },
        };
        assert_eq!(core.halo_cells.as_ref(), Some(&halo), "crops by radius go through this parser");
        // The server parses the same line with serde (routes_simulation.rs).
        let serde: StreamingLoadStats =
            serde_json::from_str(line.strip_prefix("CGS_STREAM_STATS:").unwrap()).unwrap();
        assert_eq!(serde.unit_warnings, want);
        assert_eq!(serde.halo_cells, Some(halo));
        assert_eq!(serde.reader.as_deref(), Some("yt 4.4.0 (flash_hdf5)"));
        // And the fields reach the JSON load response; empty/None values stay out of it.
        let j = serde_json::to_value(&serde).unwrap();
        assert_eq!(j["unit_warnings"][1], "Gas Density not found");
        assert_eq!(j["reader"], "yt 4.4.0 (flash_hdf5)");
        let none = serde_json::to_value(StreamingLoadStats::default()).unwrap();
        assert!(none.get("unit_warnings").is_none());
        assert!(none.get("reader").is_none());
        let old: StreamingLoadStats = serde_json::from_str(
            "{\"shards_total\":1,\"shards_read\":1,\"shards_skipped\":0,\"raw_cells_scanned\":1,\
             \"cells_loaded\":1,\"cropped_by_radius\":false,\"strided_by_budget\":false,\"elapsed_ms\":0}",
        )
        .unwrap();
        assert!(old.unit_warnings.is_empty());
        assert!(old.reader.is_none());
    }
    use std::io::Write;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn subvolume_bridge_command_puts_path_after_double_dash() {
        let filter = SubvolumeFilter {
            center_kpc: Some([1.0, 2.0, 3.0]),
            radius_kpc: Some(50.0),
            max_cells: Some(1000),
        };
        let (cmd, _guard) = subvolume_bridge_command(
            "python3",
            Path::new("bridge.py"),
            Path::new("--inspect"),
            &filter,
            None,
            None,
            Some(Path::new("stars.npy")),
        );
        let args: Vec<_> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(args[0], "bridge.py");
        assert_eq!(&args[args.len() - 2..], ["--", "--inspect"]);
        assert_eq!(args.iter().filter(|a| *a == "--inspect").count(), 1);
        assert_eq!(&args[args.len() - 4..args.len() - 2], ["--defer-star-hsml", "stars.npy"]);
    }

    #[test]
    fn eeos_clamp_skips_grid_codes() {
        for (format, expect_clamp) in [
            (SimFormat::ArepoTng, true),
            (SimFormat::Gadget4, true),
            (SimFormat::GizmoFire, false),
            (SimFormat::Simba, true),
            (SimFormat::Eagle, true),
            (SimFormat::Swift, true),
            (SimFormat::Ramses, false),
            (SimFormat::AthenaPP, false),
            (SimFormat::Enzo, false),
        ] {
            let mut snap = GasSnapshot::generate_synthetic_cgm(100, 7);
            snap.meta.format = format;
            snap.nh_cm3[0] = 1.0;
            snap.temp_k[0] = 1e6;
            if snap.sfr_msun_yr.len() == snap.len() {
                snap.sfr_msun_yr[0] = 0.05;
            }
            apply_eeos_unless_grid_code(&mut snap);
            assert_eq!(snap.temp_k[0] < 1e6, expect_clamp, "{format:?}");
            if format == SimFormat::Simba {
                assert_eq!(snap.temp_k[0], crate::snapshot::SIMBA_ISM_TCOLD_K, "Simba uses 1e4 K");
            } else if expect_clamp {
                assert_eq!(snap.temp_k[0], crate::snapshot::EEOS_TCOLD_K, "{format:?} uses 1e3 K");
            }
            if !expect_clamp {
                assert_eq!(snap.meta.eeos_reconstructed_cells, 0, "{format:?}");
                assert_eq!(snap.meta.eeos_cold_fraction, 0.0, "{format:?}");
            }
        }
    }

    #[test]
    fn filter_and_multifile_cgs_snap_skip_eeos_for_grid_codes() {
        let dir = make_temp_dir("eeos_grid_gate");
        for (format, expect_clamp) in [
            (SimFormat::Ramses, false),
            (SimFormat::Enzo, false),
            (SimFormat::AthenaPP, false),
            (SimFormat::ArepoTng, true),
        ] {
            let mut raw = GasSnapshot::generate_synthetic_cgm(8, 23);
            raw.meta.format = format;
            raw.x_kpc.fill(0.0);
            raw.y_kpc.fill(0.0);
            raw.z_kpc.fill(0.0);
            raw.nh_cm3.fill(1e-4);
            raw.temp_k.fill(5.0e5);
            raw.sfr_msun_yr.fill(0.0);
            // Hot dense star-forming cell 0
            raw.nh_cm3[0] = 2.0;
            raw.temp_k[0] = 4.0e6;
            raw.sfr_msun_yr[0] = 0.1;

            let (filtered, _) = filter_snapshot_subvolume(&raw, &SubvolumeFilter::default());
            assert_eq!(filtered.temp_k[0] < 4.0e6, expect_clamp, "filter {format:?}");

            let path = dir.join(format!("grid_{format:?}.cgs-snap"));
            fs::write(&path, raw.to_cgs1_bytes().unwrap()).unwrap();
            let (loaded, _) =
                load_multifile_subvolume(&path, &SubvolumeFilter::default()).unwrap();
            assert_eq!(loaded.temp_k[0] < 4.0e6, expect_clamp, "multifile {format:?}");
            if !expect_clamp {
                assert_eq!(loaded.temp_k[0], 4.0e6, "{format:?}");
                assert_eq!(loaded.meta.eeos_reconstructed_cells, 0, "{format:?}");
            }
        }
        let _ = fs::remove_dir_all(&dir);
    }

    fn make_temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("cgs_multifile_{tag}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_dummy(path: &Path, size: usize) {
        let mut f = fs::File::create(path).unwrap();
        f.write_all(&vec![0u8; size]).unwrap();
    }

    /// Bridge snapshot cache: repeat opens hit without running the bridge; any change to the
    /// source (mtime, size), the bridge script or the argv misses; bad entries are never served.
    #[test]
    fn bridge_snapshot_cache_hits_and_invalidates() {
        use std::cell::Cell;
        let dir = make_temp_dir("snapcache");
        let src = dir.join("cutout.hdf5");
        write_dummy(&src, 128);
        let script = dir.join("hdf5_mmap_bridge.py");
        fs::write(&script, "v1").unwrap();
        let cache = DerivedDiskCache::in_dir(dir.join("cache")).with_max_mb(64);
        let snap_bytes = GasSnapshot::generate_synthetic_cgm(200, 3).to_cgs1_bytes().unwrap();
        let stderr = "CGS_STREAM_STATS:{\"comoving\": false}\n".to_string();
        let runs = Cell::new(0);
        let open = |args: &[&str], out: &[u8]| {
            let shard_set = resolve_snapshot_shards(&src).unwrap();
            let mut cmd = Command::new("python3");
            cmd.arg(&script).args(args).arg("--").arg(&src);
            bridge_snapshot_via_cache(Some(&cache), cmd, &shard_set, &script, |_| {
                runs.set(runs.get() + 1);
                Ok((out.to_vec(), stderr.clone()))
            })
        };
        let open_ok = |args: &[&str]| {
            let (snap, err) = open(args, &snap_bytes).unwrap();
            assert_eq!(snap.to_cgs1_bytes().unwrap(), snap_bytes);
            assert_eq!(err, stderr);
        };

        open_ok(&[]);
        assert_eq!(runs.get(), 1);
        open_ok(&[]);
        assert_eq!(runs.get(), 1, "repeat open must be served from the cache");

        open_ok(&["--max-cells", "10"]);
        assert_eq!(runs.get(), 2, "different selection must miss");

        let f = fs::File::options().write(true).open(&src).unwrap();
        f.set_modified(SystemTime::now() + std::time::Duration::from_secs(5)).unwrap();
        drop(f);
        open_ok(&[]);
        assert_eq!(runs.get(), 3, "mtime change must miss");

        // Resize but keep the mtime, so only the size differs.
        let mtime = fs::metadata(&src).unwrap().modified().unwrap();
        write_dummy(&src, 129);
        fs::File::options().write(true).open(&src).unwrap().set_modified(mtime).unwrap();
        open_ok(&[]);
        assert_eq!(runs.get(), 4, "size change must miss");

        fs::write(&script, "v2").unwrap();
        open_ok(&[]);
        assert_eq!(runs.get(), 5, "bridge script change must miss");

        // The halo cell ranges in the cached stats come from the catalogue beside the snapshot.
        let groups = dir.join("groups_099");
        fs::create_dir(&groups).unwrap();
        open_ok(&[]);
        assert_eq!(runs.get(), 6, "a group catalogue put beside the snapshot must miss");
        open_ok(&[]);
        assert_eq!(runs.get(), 6, "an unchanged catalogue is served from the cache");
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(groups.join("fof_subhalo_tab_099.0.hdf5"), "x").unwrap();
        open_ok(&[]);
        assert_eq!(runs.get(), 7, "a file added to the catalogue must miss");
        // beside a `snapdir_NNN` it is one level up; above any other folder nothing is looked at
        let nested = |folder: &str| {
            let shard = dir.join(folder).join("snap_099.0.hdf5");
            fs::create_dir(shard.parent().unwrap()).unwrap();
            write_dummy(&shard, 8);
            catalogue_stamps(&shard).into_iter().map(|(name, _)| name).collect::<Vec<_>>()
        };
        assert_eq!(nested("snapdir_099"), ["groups_099"]);
        assert!(nested("other").is_empty());
        open_ok(&[]);
        assert_eq!(runs.get(), 7);

        // Truncate every stored entry: the trailer check rejects it and the bridge runs again.
        let entries: Vec<PathBuf> = fs::read_dir(cache.dir())
            .unwrap()
            .flatten()
            .flat_map(|d| fs::read_dir(d.path()).unwrap().flatten().map(|e| e.path()))
            .collect();
        assert!(!entries.is_empty());
        for e in &entries {
            let len = fs::metadata(e).unwrap().len();
            fs::File::options().write(true).open(e).unwrap().set_len(len - 1).unwrap();
        }
        open_ok(&[]);
        assert_eq!(runs.get(), 8, "truncated entry must not be served");
        open_ok(&[]);
        assert_eq!(runs.get(), 8, "entry is rewritten after the miss");

        // Output that does not parse is an error and is never stored.
        assert!(open(&["--radius", "5"], b"not cgs1").is_err());
        open_ok(&["--radius", "5"]);
        assert_eq!(runs.get(), 10);

        // No cache, or a non-HDF5 shard set, always runs the bridge.
        let shard_set = resolve_snapshot_shards(&src).unwrap();
        let mut amr = shard_set.clone();
        amr.format = FileFormat::AmrYt;
        for (c, set) in [(None, &shard_set), (Some(&cache), &amr), (Some(&cache), &amr)] {
            let before = runs.get();
            bridge_snapshot_via_cache(c, Command::new("python3"), set, &script, |_| {
                runs.set(runs.get() + 1);
                Ok((snap_bytes.clone(), String::new()))
            })
            .unwrap();
            assert_eq!(runs.get(), before + 1);
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bridge_snapshot_cache_lru_keeps_budget() {
        let dir = make_temp_dir("snapcache_lru");
        let src = dir.join("cutout.hdf5");
        write_dummy(&src, 64);
        let script = dir.join("hdf5_mmap_bridge.py");
        fs::write(&script, "v1").unwrap();
        let snap_bytes = GasSnapshot::generate_synthetic_cgm(2000, 5).to_cgs1_bytes().unwrap();
        let budget = snap_bytes.len() as u64 * 2 + 1000;
        let cache = DerivedDiskCache::in_dir(dir.join("cache")).with_max_bytes(budget);
        let shard_set = resolve_snapshot_shards(&src).unwrap();
        for i in 0..5 {
            let mut cmd = Command::new("python3");
            cmd.arg(&script).arg("--max-cells").arg(i.to_string()).arg("--").arg(&src);
            bridge_snapshot_via_cache(Some(&cache), cmd, &shard_set, &script, |_| {
                Ok((snap_bytes.clone(), String::new()))
            })
            .unwrap();
        }
        let stats = cache.stats();
        assert!(stats.total_bytes <= budget, "{stats:?}");
        assert!(stats.evictions >= 3, "{stats:?}");

        // An entry larger than the whole budget is never stored, so the cap holds.
        let tiny = DerivedDiskCache::in_dir(dir.join("tiny")).with_max_bytes(snap_bytes.len() as u64);
        let runs = std::cell::Cell::new(0);
        for _ in 0..2 {
            let mut cmd = Command::new("python3");
            cmd.arg(&script).arg("--").arg(&src);
            bridge_snapshot_via_cache(Some(&tiny), cmd, &shard_set, &script, |_| {
                runs.set(runs.get() + 1);
                Ok((snap_bytes.clone(), String::new()))
            })
            .unwrap();
        }
        assert_eq!(runs.get(), 2, "oversize output must not be cached");
        assert_eq!(tiny.stats().entry_count, 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bridge_snapshot_cache_lives_under_snapcache() {
        let root = make_temp_dir("snapcache_env");
        let c = bridge_snapshot_cache(&root).expect("enabled by default");
        assert_eq!(c.dir(), root.join("snapcache"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_resolve_12_shards_numerical_order_from_dir_chunk0_and_chunk3() {
        let dir = make_temp_dir("snapdir_600");
        // Create 12 shards (0..11) to verify numeric sort (2 comes before 10!)
        for idx in 0..12u32 {
            write_dummy(&dir.join(format!("snapshot_600.{idx}.hdf5")), 100 + idx as usize);
        }
        // Add a non-shard sidecar like Sol's .ewah file
        write_dummy(&dir.join("snapshot_600.0.hdf5.ewah"), 999);
        write_dummy(&dir.join("README.txt"), 42);

        let from_dir = resolve_snapshot_shards(&dir).unwrap();
        let from_0 = resolve_snapshot_shards(&dir.join("snapshot_600.0.hdf5")).unwrap();
        let from_3 = resolve_snapshot_shards(&dir.join("snapshot_600.3.hdf5")).unwrap();

        for set in [&from_dir, &from_0, &from_3] {
            assert_eq!(set.format, FileFormat::Hdf5);
            assert_eq!(set.display_name, "snapshot_600");
            assert!(set.is_multifile);
            assert!(set.is_contiguous_from_zero);
            assert_eq!(set.shards.len(), 12);
            assert_eq!(set.shard_indices, (0..12u32).collect::<Vec<_>>());
            assert_eq!(set.total_bytes, (0..12u64).map(|i| 100 + i).sum::<u64>());
            // Verify shard 2 precedes shard 10 (numerical, not lexicographic)
            assert!(set.shards[2].ends_with("snapshot_600.2.hdf5"));
            assert!(set.shards[10].ends_with("snapshot_600.10.hdf5"));
        }

        assert_eq!(from_dir.shards, from_0.shards);
        assert_eq!(from_dir.shards, from_3.shards);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_native_ramses_output_dir_resolves_to_yt_amr() {
        let root = make_temp_dir("ramses");
        let dir = root.join("output_00080");
        fs::create_dir_all(&dir).unwrap();
        write_dummy(&dir.join("info_00080.txt"), 10);
        write_dummy(&dir.join("amr_00080.out00001"), 100);
        write_dummy(&dir.join("hydro_00080.out00001"), 200);

        let info = dir.join("info_00080.txt");
        for target in [&dir, &info] {
            let set = resolve_snapshot_shards(target).unwrap();
            assert_eq!(set.format, FileFormat::AmrYt);
            assert_eq!(set.shards, vec![info.clone()]);
            assert_eq!(set.display_name, "output_00080");
            assert_eq!(set.total_bytes, 310);
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_native_enzo_output_resolves_to_parameter_file() {
        let root = make_temp_dir("enzo");
        let dir = root.join("DD0046");
        fs::create_dir_all(&dir).unwrap();
        let param = dir.join("DD0046");
        write_dummy(&param, 10);
        write_dummy(&dir.join("DD0046.hierarchy"), 20);
        write_dummy(&dir.join("DD0046.cpu0000"), 300);

        for target in [dir.clone(), param.clone(), dir.join("DD0046.hierarchy")] {
            assert_eq!(
                detect_amr_output(&target),
                Some(param.clone()),
                "{target:?}"
            );
            assert_eq!(
                resolve_snapshot_shards(&target).unwrap().format,
                FileFormat::AmrYt
            );
        }
        // A plain HDF5 file or a parameter file without its hierarchy is not an AMR output.
        write_dummy(&root.join("snap_099.hdf5"), 8);
        write_dummy(&root.join("RD0001"), 8);
        assert_eq!(detect_amr_output(&root.join("snap_099.hdf5")), None);
        assert_eq!(detect_amr_output(&root.join("RD0001")), None);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_files_without_a_native_reader_go_to_yt() {
        let root = make_temp_dir("yt_generic");
        // Gadget binary or FLASH checkpoint: no extension the native readers know.
        let binary = root.join("snapshot_000");
        write_dummy(&binary, 64);
        // AMReX plotfile: a directory without HDF5 shards whose data live in Level_*/ subdirs.
        let plotfile = root.join("plt00100");
        fs::create_dir_all(plotfile.join("Level_0")).unwrap();
        fs::create_dir_all(plotfile.join("Level_1")).unwrap();
        write_dummy(&plotfile.join("Header"), 16);
        write_dummy(&plotfile.join("Level_0").join("Cell_D_00000"), 4096);
        write_dummy(&plotfile.join("Level_1").join("Cell_D_00000"), 2048);
        // Multi-file Gadget binary: sibling numeric shards sum into total_bytes.
        let gadget_dir = root.join("gadget_multi");
        fs::create_dir_all(&gadget_dir).unwrap();
        let gadget_0 = gadget_dir.join("snapshot_000.0");
        write_dummy(&gadget_0, 512);
        write_dummy(&gadget_dir.join("snapshot_000.1"), 768);
        for (target, bytes) in [
            (&binary, 64),
            (&plotfile, 16 + 4096 + 2048),
            (&gadget_0, 512 + 768),
            (&gadget_dir, 512 + 768),
        ] {
            let set = resolve_snapshot_shards(target).unwrap();
            assert_eq!(set.format, FileFormat::AmrYt, "{target:?}");
            assert_eq!(set.shards, vec![target.clone()]);
            assert_eq!(set.total_bytes, bytes, "{target:?}");
            assert_eq!(
                crate::io::inspect_path_fast(target).unwrap().sim_code,
                crate::io::SimCodeKind::YtGeneric
            );
        }
        // Known containers keep their native readers.
        write_dummy(&root.join("cells.npz"), 8);
        assert_eq!(
            resolve_snapshot_shards(&root.join("cells.npz")).unwrap().format,
            FileFormat::Npz
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_amr_detection_edge_cases() {
        let root = make_temp_dir("amr_edges");
        // An HDF5 snapdir with stray info_*.txt files is not a RAMSES output.
        let snapdir = root.join("snapdir_099");
        fs::create_dir_all(&snapdir).unwrap();
        write_dummy(&snapdir.join("info_notes.txt"), 4);
        write_dummy(&snapdir.join("info_rt_00080.txt"), 4);
        write_dummy(&snapdir.join("snap_099.0.hdf5"), 8);
        assert_eq!(detect_amr_output(&snapdir), None);

        // A flat Enzo run directory opens its latest output without arbitrarily preferring RD*
        // over DD*, and size-estimates only the chosen output's files.
        let run = root.join("run");
        fs::create_dir_all(&run).unwrap();
        for (name, cpu_bytes) in [
            ("DD0000", 100usize),
            ("DD0001", 200),
            ("DD0002", 300),
            ("RD0000", 400),
            ("RD0001", 500),
        ] {
            write_dummy(&run.join(name), 10);
            write_dummy(&run.join(format!("{name}.hierarchy")), 20);
            write_dummy(&run.join(format!("{name}.cpu0000")), cpu_bytes);
        }
        assert_eq!(detect_amr_output(&run), Some(run.join("DD0002")));
        let shard_set = resolve_snapshot_shards(&run).unwrap();
        assert_eq!(shard_set.format, FileFormat::AmrYt);
        assert_eq!(shard_set.display_name, "DD0002");
        assert_eq!(
            shard_set.total_bytes,
            10 + 20 + 300,
            "total_bytes must sum only the chosen DD0002 output, not every output in run/"
        );
        assert_eq!(
            crate::io::inspect_path_fast(&run).unwrap().sim_code,
            crate::io::SimCodeKind::EnzoGrid
        );

        // Numeric index ordering handles variable digit widths (DD10000 > DD9999).
        let wide = root.join("run_wide");
        fs::create_dir_all(&wide).unwrap();
        for name in ["DD9999", "DD10000"] {
            write_dummy(&wide.join(name), 4);
            write_dummy(&wide.join(format!("{name}.hierarchy")), 4);
        }
        assert_eq!(detect_amr_output(&wide), Some(wide.join("DD10000")));

        // When parameter files contain InitialTime, pick the latest simulation time even across DD/RD.
        let timed = root.join("run_timed");
        fs::create_dir_all(&timed).unwrap();
        fs::write(timed.join("DD0002"), b"InitialTime = 1.5\n").unwrap();
        write_dummy(&timed.join("DD0002.hierarchy"), 4);
        fs::write(timed.join("RD0005"), b"InitialTime = 4.25\n").unwrap();
        write_dummy(&timed.join("RD0005.hierarchy"), 4);
        assert_eq!(detect_amr_output(&timed), Some(timed.join("RD0005")));

        let ramses = root.join("output_00001");
        fs::create_dir_all(&ramses).unwrap();
        write_dummy(&ramses.join("info_00001.txt"), 4);
        assert_eq!(
            crate::io::inspect_path_fast(&ramses).unwrap().sim_code,
            crate::io::SimCodeKind::RamsesAmr
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_single_cutouts_not_falsely_merged() {
        let dir = make_temp_dir("cutouts");
        write_dummy(&dir.join("cutout_590218.hdf5"), 512);
        write_dummy(&dir.join("cutout_590219.hdf5"), 512);

        let set = resolve_snapshot_shards(&dir.join("cutout_590218.hdf5")).unwrap();
        assert!(!set.is_multifile);
        assert_eq!(set.shards.len(), 1);
        assert_eq!(set.display_name, "cutout_590218");
        assert_eq!(set.total_bytes, 512);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_single_file_snapshot_series_is_not_one_multifile_snapshot() {
        // GIZMO / Gadget-4 / Arepo single-file output: snapshot_000.hdf5 .. snapshot_003.hdf5
        let dir = make_temp_dir("series");
        for idx in 0..4usize {
            write_dummy(&dir.join(format!("snapshot_{idx:03}.hdf5")), 100 + idx);
        }

        let set = resolve_snapshot_shards(&dir.join("snapshot_002.hdf5")).unwrap();
        assert!(!set.is_multifile);
        assert_eq!(set.shards, vec![dir.join("snapshot_002.hdf5")]);
        assert_eq!(set.display_name, "snapshot_002");
        assert_eq!(set.total_bytes, 102);

        match resolve_snapshot_shards(&dir) {
            Err(IoError::AmbiguousDirectory(_, candidates)) => assert_eq!(candidates.len(), 4),
            other => panic!("expected AmbiguousDirectory, got {other:?}"),
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_multifile_snapshot_with_missing_shard_is_rejected() {
        let dir = make_temp_dir("gappy");
        for idx in [0u32, 1, 3] {
            write_dummy(&dir.join(format!("snap_099.{idx}.hdf5")), 64);
        }
        let set = resolve_snapshot_shards(&dir).unwrap();
        assert!(set.is_multifile);
        assert_eq!(set.shards.len(), 3);
        assert_eq!(set.missing_shard_indices(), vec![2]);

        let err = load_hdf5_subvolume(&dir, &SubvolumeFilter::default()).unwrap_err();
        assert!(err.to_string().contains("missing shard(s) [2]"), "{err}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_missing_shards_with_huge_index_are_capped() {
        let dir = make_temp_dir("huge_gap");
        for idx in [0u32, 4_000_000_000] {
            write_dummy(&dir.join(format!("x.{idx}.hdf5")), 64);
        }
        let set = resolve_snapshot_shards(&dir).unwrap();
        assert_eq!(set.missing_shard_indices(), (1..=16).collect::<Vec<u32>>());
        assert!(set.incomplete_reason().is_some());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_duplicate_shard_index_is_rejected() {
        let dir = make_temp_dir("dup_shard");
        for name in ["snap.0.hdf5", "snap.1.hdf5", "snap.01.hdf5"] {
            write_dummy(&dir.join(name), 64);
        }
        let set = resolve_snapshot_shards(&dir).unwrap();
        assert!(set.missing_shard_indices().is_empty());
        let err = load_hdf5_subvolume(&dir, &SubvolumeFilter::default()).unwrap_err();
        assert!(err.to_string().contains("two files for shard 1"), "{err}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_single_fits_and_npz_resolution() {
        let dir = make_temp_dir("formats");
        let fits_p = dir.join("M61_cube.fits");
        let npz_p = dir.join("halo.npz");
        write_dummy(&fits_p, 2880);
        write_dummy(&npz_p, 256);

        let fits_set = resolve_snapshot_shards(&fits_p).unwrap();
        assert_eq!(fits_set.format, FileFormat::Fits);
        assert!(!fits_set.is_multifile);
        assert_eq!(fits_set.shards.len(), 1);

        let npz_set = resolve_snapshot_shards(&npz_p).unwrap();
        assert_eq!(npz_set.format, FileFormat::Npz);
        assert!(!npz_set.is_multifile);
        assert_eq!(npz_set.shards.len(), 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_subvolume_spatial_radius_crop() {
        let snap = GasSnapshot::generate_synthetic_cgm(4_000, 99);
        let filter = SubvolumeFilter {
            center_kpc: Some([0.0, 0.0, 0.0]),
            radius_kpc: Some(80.0),
            max_cells: None,
        };
        let (cropped, stats) = filter_snapshot_subvolume(&snap, &filter);
        assert!(stats.cropped_by_radius);
        assert!(!stats.strided_by_budget);
        assert_eq!(stats.raw_cells_scanned, 4_000);
        assert_eq!(stats.cells_loaded, cropped.len());
        assert!(!cropped.is_empty() && cropped.len() < snap.len());

        // Every loaded cell must lie within 80 kpc of origin
        for i in 0..cropped.len() {
            let r = (cropped.x_kpc[i].powi(2)
                + cropped.y_kpc[i].powi(2)
                + cropped.z_kpc[i].powi(2))
            .sqrt();
            assert!(r <= 80.0 + 1e-3, "cell {i} at r={r} exceeds 80 kpc");
        }
    }

    /// Native-load audit D1, Rust crop path: the crop centre is a parent-frame coordinate that can
    /// fall inside the recentred cells, and was then returned as the view centre.
    #[test]
    fn an_off_centre_crop_is_viewed_at_its_own_centre() {
        let snap = GasSnapshot::generate_synthetic_cgm(4_000, 99);
        let filter = SubvolumeFilter {
            center_kpc: Some([60.0, 0.0, 0.0]),
            radius_kpc: Some(80.0),
            max_cells: None,
        };
        let (cropped, _) = filter_snapshot_subvolume(&snap, &filter);
        assert!(!cropped.is_empty());
        assert_eq!(cropped.meta.center_kpc, [60.0, 0.0, 0.0]);
        assert_eq!(cropped.effective_center_kpc(), [0.0; 3]);
        let bbox = Some([20.0, -40.0, -40.0, 100.0, 40.0, 40.0]);
        let (boxed, _) = filter_snapshot_subvolume_with_bbox(&snap, &SubvolumeFilter::default(), bbox).unwrap();
        assert!(!boxed.is_empty());
        assert_eq!(boxed.effective_center_kpc(), [0.0; 3]);
    }

    #[test]
    fn test_subvolume_periodic_box_edge_wrap() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(4, 1);
        snap.meta.box_size_kpc = 1000.0;
        // Cell 0 near x=12, Cell 1 wrapped across x=0/1000 at x=992 (dist 18 from x=10),
        // Cell 2 wrapped on y & z at (995, 990, 995) (dist sqrt(15^2+20^2+15^2) = 29.15 from (10,10,10)),
        // Cell 3 far away at (500, 500, 500)
        snap.x_kpc = vec![12.0, 992.0, 995.0, 500.0];
        snap.y_kpc = vec![10.0, 10.0, 990.0, 500.0];
        snap.z_kpc = vec![10.0, 10.0, 995.0, 500.0];

        let filter = SubvolumeFilter {
            center_kpc: Some([10.0, 10.0, 10.0]),
            radius_kpc: Some(35.0),
            max_cells: None,
        };
        let (cropped, stats) = filter_snapshot_subvolume(&snap, &filter);
        assert_eq!(cropped.len(), 3, "periodic wrap should keep 3 cells and drop (500,500,500)");
        assert!(stats.cropped_by_radius);
        assert!((cropped.x_kpc[0] - 2.0).abs() < 1e-4);
        assert!((cropped.x_kpc[1] - (-18.0)).abs() < 1e-4);
        assert!((cropped.x_kpc[2] - (-15.0)).abs() < 1e-4);
        assert!((cropped.y_kpc[2] - (-20.0)).abs() < 1e-4);
        assert!((cropped.z_kpc[2] - (-15.0)).abs() < 1e-4);
    }

    #[test]
    fn test_subvolume_max_cells_stride_budget_bounded_ram() {
        let snap = GasSnapshot::generate_synthetic_cgm(10_000, 123);
        let filter = SubvolumeFilter {
            center_kpc: None,
            radius_kpc: None,
            max_cells: Some(1_000),
        };
        let (cropped, stats) = filter_snapshot_subvolume(&snap, &filter);
        assert!(stats.strided_by_budget);
        assert!(!stats.cropped_by_radius);
        assert_eq!(stats.raw_cells_scanned, 10_000);
        assert!(!cropped.is_empty() && cropped.len() <= 1_000);
        assert_eq!(stats.cells_loaded, cropped.len());
    }

    #[test]
    fn test_cgs_idx_brick_and_shard_skipping() {
        use super::super::brick_index::{morton3_from_pos, BrickDirectory, SpatialBrick};
        let dir = make_temp_dir("cgs_idx_skip");
        // Create 4 dummy HDF5 shards + a .cgs-idx sidecar where shards 0..3 occupy separate quadrants
        for idx in 0..4u32 {
            let p = dir.join(format!("snap_100.{idx}.hdf5"));
            let mut f = fs::File::create(&p).unwrap();
            f.write_all(super::super::HDF5_SIGNATURE).unwrap();
            f.write_all(&[0u8; 64]).unwrap();
        }
        let dmin = [0.0, 0.0, 0.0];
        let dmax = [1000.0, 1000.0, 1000.0];
        let bricks = vec![
            SpatialBrick {
                key: morton3_from_pos([100.0, 100.0, 100.0], dmin, dmax),
                shard_idx: 0,
                cell_offset: 0,
                cell_count: 1000,
                bbox_min: [0.0, 0.0, 0.0],
                bbox_max: [200.0, 200.0, 200.0],
            },
            SpatialBrick {
                key: morton3_from_pos([500.0, 500.0, 500.0], dmin, dmax),
                shard_idx: 1,
                cell_offset: 0,
                cell_count: 1000,
                bbox_min: [400.0, 400.0, 400.0],
                bbox_max: [600.0, 600.0, 600.0],
            },
            SpatialBrick {
                key: morton3_from_pos([900.0, 900.0, 900.0], dmin, dmax),
                shard_idx: 2,
                cell_offset: 0,
                cell_count: 1000,
                bbox_min: [800.0, 800.0, 800.0],
                bbox_max: [1000.0, 1000.0, 1000.0],
            },
            SpatialBrick {
                key: morton3_from_pos([900.0, 100.0, 100.0], dmin, dmax),
                shard_idx: 3,
                cell_offset: 0,
                cell_count: 1000,
                bbox_min: [800.0, 0.0, 0.0],
                bbox_max: [1000.0, 200.0, 200.0],
            },
        ];
        let bdir = BrickDirectory::new(dmin, dmax, 4, bricks);
        bdir.write_to_file(&dir.join("snap_100.cgs-idx")).unwrap();

        let shard_set = resolve_snapshot_shards(&dir).unwrap();
        // Query center at (500, 500, 500), radius 50 -> only shard 1 intersects; shards 0, 2, 3 are skipped!
        let plan = plan_brick_index_culling(
            &shard_set,
            &SubvolumeFilter {
                center_kpc: Some([500.0, 500.0, 500.0]),
                radius_kpc: Some(50.0),
                max_cells: None,
            },
            Some(1000.0),
        )
        .expect("should find .cgs-idx sidecar");
        assert_eq!(plan.total_shards, 4);
        assert_eq!(plan.selected_shards, vec![1]);
        assert_eq!(plan.skipped_shards, 3);
        assert_eq!(plan.matching_bricks.len(), 1);

        // Query completely empty void at (250, 750, 500), radius 20 -> skips ALL 4 shards without even launching HDF5 bridge!
        let (empty_snap, empty_stats) = load_hdf5_subvolume(
            &dir,
            &SubvolumeFilter {
                center_kpc: Some([250.0, 750.0, 500.0]),
                radius_kpc: Some(20.0),
                max_cells: None,
            },
        )
        .expect("empty brick cull should short-circuit cleanly");
        assert!(empty_snap.is_empty());
        assert_eq!(empty_stats.shards_total, 4);
        assert_eq!(empty_stats.shards_read, 0);
        assert_eq!(empty_stats.shards_skipped, 4);
        assert_eq!(empty_stats.raw_cells_scanned, 0);
        assert!(empty_stats.cropped_by_radius);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_subvolume_accumulator_rejects_nan_coords_in_gas_stars_and_bhs() {
        let filter = SubvolumeFilter {
            center_kpc: Some([0.0, 0.0, 0.0]),
            radius_kpc: Some(10.0),
            max_cells: None,
        };
        let mut acc = SubvolumeChunkAccumulator::new(&filter, 0.0);

        // 4 gas cells: [in-radius, NaN x, +Inf y, out-of-radius]
        acc.push_chunk(
            &[1.0, f32::NAN, 0.0, 50.0],
            &[2.0, 0.0, f32::INFINITY, 0.0],
            &[0.0, 0.0, 0.0, 0.0],
            &[0.0; 4],
            &[0.0; 4],
            &[0.0; 4],
            &[1e-3; 4],
            &[1e4; 4],
            &[0.3; 4],
            &[1.0; 4],
            &[1e5; 4],
            &[0.1; 4],
        );

        let stars = StarParticles {
            x_kpc: vec![2.0, f32::NAN, 0.0],
            y_kpc: vec![0.0, 0.0, f32::NEG_INFINITY],
            z_kpc: vec![0.0, 0.0, 0.0],
            hsml_kpc: vec![0.5; 3],
            lum_g: vec![1.0; 3],
            lum_r: vec![1.0; 3],
            lum_i: vec![1.0; 3],
            vx_kms: Vec::new(),
            vy_kms: Vec::new(),
            vz_kms: Vec::new(),
            mass_msun: Vec::new(),
            age_gyr: Vec::new(),
            metallicity_zsun: Vec::new(),
        };

        let bhs = crate::snapshot::BlackHoleParticles {
            x_kpc: vec![3.0, f32::NAN],
            y_kpc: vec![0.0, 0.0],
            z_kpc: vec![0.0, 0.0],
            vx_kms: vec![0.0; 2],
            vy_kms: vec![0.0; 2],
            vz_kms: vec![0.0; 2],
            mass_msun: vec![1e7; 2],
            mdot_msun_yr: vec![1e-3; 2],
            cum_egy_therm: vec![0.0; 2],
            cum_egy_kin: vec![0.0; 2],
            eddington_ratio: vec![0.01; 2],
        };

        let meta = SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: "nan-crop-test".into(),
            format: SimFormat::Synthetic,
            num_cells: 0,
            redshift: 0.0,
            box_size_kpc: 100.0,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: 10.0,
            eeos_reconstructed_cells: 0,
            eeos_cold_fraction: 0.0,
            xhat: [1.0, 0.0, 0.0],
            yhat: [0.0, 1.0, 0.0],
            lhat: [0.0, 0.0, 1.0],
            cosmology: None,
            vsys_kms: None,
            file_to_local_basis: None,
            sanitized_counts: Default::default(),
            gas_kernel: None,
            sf_gas: None,
        };

        let (snap, stats) = acc.finish_with_bhs(meta, Some(stars), Some(bhs), 1, 1, 0, 0.0);
        assert_eq!(snap.len(), 1);
        assert!(snap.x_kpc.iter().all(|v| v.is_finite()));
        assert!(stats.cropped_by_radius);

        let st = snap.stars.expect("valid in-radius star must remain");
        assert_eq!(st.len(), 1);
        assert!(st.x_kpc[0].is_finite());

        let bh = snap.black_holes.expect("valid in-radius BH must remain");
        assert_eq!(bh.len(), 1);
        assert!(bh.x_kpc[0].is_finite());
    }

    #[test]
    fn test_bridge_without_stats_line_reports_strided_by_budget_false() {
        let dir = make_temp_dir("stub_bridge_no_stats");
        let h5_path = dir.join("dummy.hdf5");
        let mut f = fs::File::create(&h5_path).unwrap();
        f.write_all(super::super::HDF5_SIGNATURE).unwrap();
        f.write_all(&[0u8; 64]).unwrap();

        let snap = GasSnapshot::generate_synthetic_cgm(16, 7);
        let cgs1 = snap.to_cgs1_bytes().unwrap();
        let cgs1_path = dir.join("payload.cgs1");
        fs::write(&cgs1_path, &cgs1).unwrap();

        // Stub bridge emits CGS1 on stdout and prints no CGS_STREAM_STATS line on stderr.
        let stub = dir.join("stub_bridge.py");
        fs::write(
            &stub,
            format!(
                "import sys\nsys.stdout.buffer.write(open({:?}, 'rb').read())\n",
                cgs1_path.to_string_lossy()
            ),
        )
        .unwrap();

        let filter = SubvolumeFilter {
            center_kpc: None,
            radius_kpc: None,
            max_cells: Some(100),
        };
        let (loaded, stats, _) = load_hdf5_subvolume_impl(
            &h5_path,
            &filter,
            None,
            None,
            None,
            Some(&stub),
            run_oneshot_bridge,
        )
        .unwrap();
        assert_eq!(loaded.len(), 16);
        assert_eq!(stats.cells_loaded, 16);
        assert!(!stats.strided_by_budget);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_sidecar_index_staleness_and_shard_count_checks() {
        let dir = make_temp_dir("sidecar_stale_check");
        for i in 0..2u32 {
            let p = dir.join(format!("snap_010.{i}.hdf5"));
            let mut f = fs::File::create(&p).unwrap();
            f.write_all(super::super::HDF5_SIGNATURE).unwrap();
            f.write_all(&[i as u8; 32]).unwrap();
        }
        let shard_set = resolve_snapshot_shards(&dir).unwrap();
        let fps = collect_shard_fingerprints(&shard_set).unwrap();

        let dmin = [0.0, 0.0, 0.0];
        let dmax = [100.0, 100.0, 100.0];
        let bricks = vec![
            SpatialBrick {
                key: morton3_from_pos([10.0, 10.0, 10.0], dmin, dmax),
                shard_idx: 0,
                cell_offset: 0,
                cell_count: 50,
                bbox_min: [0.0, 0.0, 0.0],
                bbox_max: [20.0, 20.0, 20.0],
            },
            SpatialBrick {
                key: morton3_from_pos([90.0, 90.0, 90.0], dmin, dmax),
                shard_idx: 1,
                cell_offset: 0,
                cell_count: 50,
                bbox_min: [80.0, 80.0, 80.0],
                bbox_max: [100.0, 100.0, 100.0],
            },
        ];
        let bdir = BrickDirectory::new(dmin, dmax, 2, bricks.clone()).with_shard_fingerprints(fps);
        write_sidecar_index_for_shard_set(&shard_set, &bdir).unwrap();

        let filter = SubvolumeFilter {
            center_kpc: Some([10.0, 10.0, 10.0]),
            radius_kpc: Some(15.0),
            max_cells: None,
        };
        // Fresh sidecar is accepted
        let plan = plan_brick_index_culling(&shard_set, &filter, Some(100.0))
            .expect("fresh sidecar should be accepted");
        assert_eq!(plan.selected_shards, vec![0]);

        // Modify shard 1 (size changes) -> stale sidecar must be ignored!
        let mut f1 = fs::OpenOptions::new()
            .append(true)
            .open(&shard_set.shards[1])
            .unwrap();
        f1.write_all(&[99u8; 64]).unwrap();
        drop(f1);
        assert!(
            plan_brick_index_culling(&shard_set, &filter, Some(100.0)).is_none(),
            "modified shard must invalidate .cgs-idx sidecar"
        );

        // Rebuild with wrong shard_count (3 vs 2) -> must be ignored!
        let bad_count = BrickDirectory::new(dmin, dmax, 3, bricks);
        bad_count
            .write_to_file(&canonical_sidecar_index_path(&shard_set))
            .unwrap();
        assert!(
            plan_brick_index_culling(&shard_set, &filter, Some(100.0)).is_none(),
            "shard_count mismatch must invalidate .cgs-idx sidecar"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_subvolume_bridge_command_spills_large_brick_list_to_file() {
        // 12,000 non-contiguous bricks -> inline string would be >200 KiB (exceeds Linux MAX_ARG_STRLEN 128 KiB)
        let bricks: Vec<SpatialBrick> = (0..12_000u64)
            .map(|i| SpatialBrick {
                key: i,
                shard_idx: (i % 16) as u32,
                cell_offset: i * 100,
                cell_count: 50,
                bbox_min: [0.0; 3],
                bbox_max: [1.0; 3],
            })
            .collect();
        let plan = BrickCullPlan {
            index_path: PathBuf::from("dummy.cgs-idx"),
            total_shards: 32,
            selected_shards: (0..16).collect(),
            skipped_shards: 16,
            matching_bricks: bricks,
        };
        let filter = SubvolumeFilter {
            center_kpc: Some([0.5, 0.5, 0.5]),
            radius_kpc: Some(10.0),
            max_cells: None,
        };
        let (cmd, guard) = subvolume_bridge_command(
            "python3",
            Path::new("bridge.py"),
            Path::new("snap.hdf5"),
            &filter,
            None,
            Some((&plan, 32)),
            None,
        );
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        for arg in &args {
            assert!(
                arg.len() <= MAX_INLINE_BRICK_RANGES_BYTES,
                "single argv element exceeded MAX_INLINE_BRICK_RANGES_BYTES ({} bytes)",
                arg.len()
            );
        }
        assert!(
            args.iter().any(|a| a == "--brick-ranges-file"),
            "expected --brick-ranges-file in args: {:?}",
            args
        );
        assert!(!args.iter().any(|a| a == "--brick-ranges"));

        let guard = guard.expect("expected TempBrickRangesFile guard");
        let manifest_path = guard.path().to_path_buf();
        let contents = fs::read_to_string(&manifest_path).unwrap();
        assert_eq!(contents.split(',').count(), 12_000);
        drop(guard);
        assert!(
            !manifest_path.exists(),
            "TempBrickRangesFile must clean up on drop"
        );
    }

    #[test]
    fn test_subvolume_accumulator_preserves_elements_budgets_stars_bhs_and_reports_stride() {
        let n = 500usize;
        let mut snap = GasSnapshot::generate_synthetic_cgm(n, 42);
        snap.element_abundances = Some(ElementAbundances {
            c_frac: (0..n).map(|i| 0.001 + i as f32 * 1e-6).collect(),
            n_frac: (0..n).map(|i| 0.002 + i as f32 * 1e-6).collect(),
            o_frac: (0..n).map(|i| 0.006 + i as f32 * 1e-6).collect(),
            ne_frac: (0..n).map(|i| 0.0015 + i as f32 * 1e-6).collect(),
            mg_frac: (0..n).map(|i| 0.0007 + i as f32 * 1e-6).collect(),
            si_frac: (0..n).map(|i| 0.0008 + i as f32 * 1e-6).collect(),
            fe_frac: (0..n).map(|i| 0.0012 + i as f32 * 1e-6).collect(),
            h_frac: (0..n).map(|i| 0.74 + i as f32 * 1e-6).collect(),
        });
        snap.stars = Some(StarParticles {
            x_kpc: (0..300)
                .map(|i| if i == 5 { f32::NAN } else { i as f32 * 0.1 })
                .collect(),
            y_kpc: vec![0.0; 300],
            z_kpc: vec![0.0; 300],
            hsml_kpc: vec![0.5; 300],
            lum_g: vec![1.0; 300],
            lum_r: vec![1.0; 300],
            lum_i: vec![1.0; 300],
            vx_kms: vec![0.0; 300],
            vy_kms: vec![0.0; 300],
            vz_kms: vec![0.0; 300],
            mass_msun: vec![1e5; 300],
            age_gyr: vec![2.0; 300],
            metallicity_zsun: vec![0.5; 300],
        });
        snap.black_holes = Some(crate::snapshot::BlackHoleParticles {
            x_kpc: (0..250)
                .map(|i| if i == 3 { f32::NAN } else { i as f32 * 0.2 })
                .collect(),
            y_kpc: vec![0.0; 250],
            z_kpc: vec![0.0; 250],
            vx_kms: vec![0.0; 250],
            vy_kms: vec![0.0; 250],
            vz_kms: vec![0.0; 250],
            mass_msun: vec![1e7; 250],
            mdot_msun_yr: vec![1e-3; 250],
            cum_egy_therm: vec![0.0; 250],
            cum_egy_kin: vec![0.0; 250],
            eddington_ratio: vec![0.05; 250],
        });

        let filter = SubvolumeFilter {
            center_kpc: None,
            radius_kpc: None,
            max_cells: Some(100),
        };
        let (out, stats) = filter_snapshot_subvolume(&snap, &filter);
        assert!(out.len() <= 100 && !out.is_empty());

        // Element abundances survive with matching length and H fraction
        let el = out
            .element_abundances
            .as_ref()
            .expect("element_abundances must be preserved");
        assert!(el.is_valid_for(out.len()));
        assert_eq!(el.h_frac.len(), out.len());
        assert!((el.c_frac[0] - 0.001).abs() < 1e-6);
        assert!((el.h_frac[0] - 0.74).abs() < 1e-6);

        // Stars and BHs respect max_cells and filter NaNs even when radius_kpc is None
        let st = out.stars.as_ref().expect("stars should be present");
        assert!(st.len() <= 100);
        assert!(st.x_kpc.iter().all(|v| v.is_finite()));

        let bh = out.black_holes.as_ref().expect("BHs should be present");
        assert!(bh.len() <= 100);
        assert!(bh.x_kpc.iter().all(|v| v.is_finite()));

        // StreamingLoadStats reports achieved stride_factor and warning
        assert!(stats.strided_by_budget);
        let sf = stats.stride_factor.expect("stride_factor must be reported");
        assert!(sf >= 5.0, "expected stride_factor >= 5.0, got {sf}");
        assert_eq!(stats.sampling.as_deref(), Some("stride"));
        assert!(stats.unit_warnings.iter().any(|w| w.contains("stride_factor")));

        // Native-load audit D2: the kept cells and stars carry the stride, so totals are those
        // of the full set (they were 1/stride of it).
        assert!(stats.extensive_rescaled);
        let total = |v: &[f32]| v.iter().map(|&m| f64::from(m)).sum::<f64>();
        let gas_ratio = total(&out.mass_msun) / total(&snap.mass_msun);
        assert!((gas_ratio - 1.0).abs() < 0.15, "gas mass ratio {gas_ratio} (stride {sf})");
        let star_sf = stats.star_stride_factor.expect("star stride must be reported");
        let star_ratio = total(&st.mass_msun) / total(&snap.stars.as_ref().unwrap().mass_msun);
        assert!((star_ratio - 1.0).abs() < 0.05, "star mass ratio {star_ratio} (stride {star_sf})");
        let light = total(&st.lum_r) / total(&snap.stars.as_ref().unwrap().lum_r);
        assert!((light - 1.0).abs() < 0.05, "star light ratio {light}");
        // A full load is not rescaled.
        let (same, full) = filter_snapshot_subvolume(&snap, &SubvolumeFilter::default());
        assert!(!full.extensive_rescaled && full.star_stride_factor.is_none());
        assert_eq!(same.mass_msun, snap.mass_msun);
    }

    #[test]
    fn test_filter_snapshot_periodic_wrapped_bbox_and_non_periodic_rejection() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(3, 9);
        snap.meta.periodic = true;
        snap.meta.box_size_kpc = 100.0;
        snap.x_kpc = vec![2.0, 50.0, 97.0];
        snap.y_kpc = vec![10.0, 10.0, 10.0];
        snap.z_kpc = vec![10.0, 10.0, 10.0];

        let (cropped, stats) = filter_snapshot_subvolume_with_bbox(
            &snap,
            &SubvolumeFilter::default(),
            Some([95.0, 0.0, 0.0, 5.0, 100.0, 100.0]),
        )
        .unwrap();
        assert_eq!(cropped.len(), 2, "wrapped periodic bbox [95, 5] must keep x=2 and x=97");
        assert!(stats.cropped_by_radius);

        // Non-periodic inverted bbox must be rejected
        snap.meta.periodic = false;
        let err = filter_snapshot_subvolume_with_bbox(
            &snap,
            &SubvolumeFilter::default(),
            Some([95.0, 0.0, 0.0, 5.0, 100.0, 100.0]),
        );
        assert!(err.is_err(), "non-periodic xmin > xmax must return Err");
    }

    #[test]
    fn test_build_sidecar_index_cgs1_roundtrip_and_bbox_cull() {
        let dir = make_temp_dir("build_cgs1_idx");
        let snap = GasSnapshot::generate_synthetic_cgm(64, 123);
        let cgs_path = dir.join("halo.cgs-snap");
        fs::write(&cgs_path, snap.to_cgs1_bytes().unwrap()).unwrap();

        let (idx_path, bdir) = build_sidecar_index(&cgs_path, 16).unwrap();
        assert!(idx_path.is_file());
        assert_eq!(bdir.total_cells, 64);
        assert_eq!(bdir.shard_count, 1);
        assert_eq!(bdir.shard_fingerprints.len(), 1);
        assert_eq!(bdir.len(), 4);

        let shard_set = resolve_snapshot_shards(&cgs_path).unwrap();
        let plan = plan_brick_index_culling_for_bbox(
            &shard_set,
            [-500.0, -500.0, -500.0, 500.0, 500.0, 500.0],
            None,
        )
        .expect("fresh .cgs-idx should be used for bbox culling");
        assert_eq!(plan.selected_shards, vec![0]);
        assert!(!plan.matching_bricks.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_file_format_from_path_requires_cgs1_magic_for_bin() {
        let dir = make_temp_dir("bin_magic");
        let non_cgs1 = dir.join("tipsy_or_raw.bin");
        fs::write(&non_cgs1, b"\x00\x01\x02\x03not_cgs1_binary_payload").unwrap();
        assert_eq!(FileFormat::from_path(&non_cgs1), FileFormat::Unknown);
        let shard_set = resolve_snapshot_shards(&non_cgs1).unwrap();
        assert_eq!(shard_set.format, FileFormat::AmrYt);

        let snap = GasSnapshot::generate_synthetic_cgm(8, 77);
        let valid_cgs1 = dir.join("valid_cgs1.bin");
        fs::write(&valid_cgs1, snap.to_cgs1_bytes().unwrap()).unwrap();
        assert_eq!(FileFormat::from_path(&valid_cgs1), FileFormat::CgsSnap);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_build_sidecar_index_npz_roundtrip_and_bbox_cull() {
        use std::io::Write as _;

        let dir = make_temp_dir("build_npz_idx");
        let snap = GasSnapshot::generate_synthetic_cgm(64, 321);
        let npz_path = dir.join("halo.npz");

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

        let (idx_path, bdir) = build_sidecar_index(&npz_path, 16).unwrap();
        assert!(idx_path.is_file());
        assert_eq!(bdir.total_cells, 64);
        assert_eq!(bdir.shard_count, 1);
        assert_eq!(bdir.len(), 4);

        let shard_set = resolve_snapshot_shards(&npz_path).unwrap();
        let plan = plan_brick_index_culling_for_bbox(
            &shard_set,
            [-500.0, -500.0, -500.0, 500.0, 500.0, 500.0],
            None,
        )
        .expect("fresh .cgs-idx should be used for .npz bbox culling");
        assert_eq!(plan.selected_shards, vec![0]);
        assert!(!plan.matching_bricks.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_resolve_snapshot_shards_swift_virtual_and_numbered_shards() {
        let dir = make_temp_dir("swift_virtual_shards");
        let virtual_master = dir.join("flamingo_0077.hdf5");
        let shard0 = dir.join("flamingo_0077.0.hdf5");
        let shard1 = dir.join("flamingo_0077.1.hdf5");
        let shard2 = dir.join("flamingo_0077.2.hdf5");
        for p in [&virtual_master, &shard0, &shard1, &shard2] {
            let mut f = fs::File::create(p).unwrap();
            f.write_all(crate::io::HDF5_SIGNATURE).unwrap();
            f.write_all(&[0u8; 64]).unwrap();
        }

        let dir_set = resolve_snapshot_shards(&dir).unwrap();
        assert_eq!(dir_set.format, FileFormat::Hdf5);
        assert!(dir_set.is_multifile);
        assert_eq!(dir_set.display_name, "flamingo_0077");
        assert_eq!(dir_set.shard_indices, vec![0, 1, 2]);
        assert_eq!(dir_set.shards, vec![shard0.clone(), shard1.clone(), shard2.clone()]);
        assert!(dir_set.incomplete_reason().is_none());

        let shard_set = resolve_snapshot_shards(&shard0).unwrap();
        assert_eq!(shard_set.shards, dir_set.shards);
        assert_eq!(shard_set.shard_indices, vec![0, 1, 2]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_run_oneshot_bridge_reports_exit_status_on_empty_stderr() {
        #[cfg(unix)]
        {
            let mut cmd = Command::new("sh");
            cmd.arg("-c").arg("exit 42");
            let err = run_oneshot_bridge(cmd).expect_err("non-zero exit with empty stderr must fail");
            let msg = err.to_string();
            assert!(!msg.trim().is_empty(), "error message must not be empty");
            assert!(
                msg.contains("42"),
                "error message must mention exit status 42: {msg}"
            );
        }
        #[cfg(windows)]
        {
            let mut cmd = Command::new("cmd");
            cmd.arg("/C").arg("exit 42");
            let err = run_oneshot_bridge(cmd).expect_err("non-zero exit with empty stderr must fail");
            let msg = err.to_string();
            assert!(msg.contains("42"), "error message must mention exit status 42: {msg}");
        }
    }

    #[test]
    fn subvolume_bridge_command_forwards_bbox_when_provided() {
        let filter = SubvolumeFilter::default();
        let (cmd, _guard) = subvolume_bridge_command(
            "python3",
            Path::new("bridge.py"),
            Path::new("snap.hdf5"),
            &filter,
            Some([70.0, 0.0, 0.0, 10.0, 80.0, 80.0]),
            None,
            None,
        );
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        let pos = args.iter().position(|a| a == "--bbox").expect("--bbox flag");
        assert_eq!(args[pos + 1], "70,0,0,10,80,80");
        assert_eq!(&args[args.len() - 2..], ["--", "snap.hdf5"]);
    }

    #[test]
    fn test_plan_brick_index_culling_rejects_inverted_bbox_on_non_periodic_cubic_sidecar() {
        let dir = make_temp_dir("cubic_nonperiodic_sidecar");
        for i in 0..2u32 {
            let p = dir.join(format!("zoom_010.{i}.hdf5"));
            let mut f = fs::File::create(&p).unwrap();
            f.write_all(super::super::HDF5_SIGNATURE).unwrap();
            f.write_all(&[i as u8; 32]).unwrap();
        }
        let shard_set = resolve_snapshot_shards(&dir).unwrap();
        let fps = collect_shard_fingerprints(&shard_set).unwrap();

        // Cubic domain [0, 100]^3 — looks cubic, but box_size_kpc is None (non-periodic zoom/cutout).
        let dmin = [0.0, 0.0, 0.0];
        let dmax = [100.0, 100.0, 100.0];
        let bricks = vec![
            SpatialBrick {
                key: morton3_from_pos([5.0, 50.0, 50.0], dmin, dmax),
                shard_idx: 0,
                cell_offset: 0,
                cell_count: 50,
                bbox_min: [0.0, 40.0, 40.0],
                bbox_max: [10.0, 60.0, 60.0],
            },
            SpatialBrick {
                key: morton3_from_pos([95.0, 50.0, 50.0], dmin, dmax),
                shard_idx: 1,
                cell_offset: 0,
                cell_count: 50,
                bbox_min: [90.0, 40.0, 40.0],
                bbox_max: [100.0, 60.0, 60.0],
            },
        ];
        let bdir = BrickDirectory::new(dmin, dmax, 2, bricks).with_shard_fingerprints(fps);
        write_sidecar_index_for_shard_set(&shard_set, &bdir).unwrap();

        // Inverted min > max bbox must be rejected when box_size_kpc is None.
        assert!(
            plan_brick_index_culling_for_bbox(
                &shard_set,
                [92.0, 40.0, 40.0, 8.0, 60.0, 60.0],
                None,
            )
            .is_none(),
            "non-periodic cubic sidecar must reject inverted min > max bbox"
        );

        // With explicit periodic box_size_kpc = Some(100.0), the wrapped bbox matches both shards.
        let periodic_plan = plan_brick_index_culling_for_bbox(
            &shard_set,
            [92.0, 40.0, 40.0, 8.0, 60.0, 60.0],
            Some(100.0),
        )
        .expect("explicit periodic box should accept wrapped bbox");
        assert_eq!(periodic_plan.selected_shards, vec![0, 1]);

        // Spherical query near x=2 with radius 5 must NOT wrap to x=95 when box_size_kpc is None.
        let sphere_filter = SubvolumeFilter {
            center_kpc: Some([2.0, 50.0, 50.0]),
            radius_kpc: Some(5.0),
            max_cells: None,
        };
        let non_periodic_sphere = plan_brick_index_culling(&shard_set, &sphere_filter, None)
            .expect("non-periodic sphere query should succeed");
        assert_eq!(non_periodic_sphere.selected_shards, vec![0]);

        let periodic_sphere = plan_brick_index_culling(&shard_set, &sphere_filter, Some(100.0))
            .expect("periodic sphere query should wrap to shard 1");
        assert_eq!(periodic_sphere.selected_shards, vec![0, 1]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_resolve_shards_skips_dotfiles_merges_mixed_ext_and_confines_symlinks() {
        let dir = make_temp_dir("dotfile_mixed_ext_symlink");
        let outside = make_temp_dir("outside_symlink_target");
        let write_h5 = |p: &Path| {
            let mut f = fs::File::create(p).unwrap();
            f.write_all(crate::io::HDF5_SIGNATURE).unwrap();
            f.write_all(&[0u8; 32]).unwrap();
        };

        let s0 = dir.join("snap_050.0.hdf5");
        let s1 = dir.join("snap_050.1.h5");
        write_h5(&s0);
        write_h5(&s1);
        // Dotfiles that must be ignored by both directory and sibling-file resolution
        write_h5(&dir.join(".hidden.0.hdf5"));
        write_h5(&dir.join(".hidden.1.hdf5"));
        write_h5(&dir.join("._snap_050.2.hdf5"));

        #[cfg(unix)]
        {
            let ext_target = outside.join("secret.hdf5");
            write_h5(&ext_target);
            std::os::unix::fs::symlink(&ext_target, dir.join("snap_050.2.hdf5")).unwrap();
        }

        let dir_set = resolve_snapshot_shards(&dir).unwrap();
        assert!(dir_set.is_multifile);
        assert_eq!(dir_set.display_name, "snap_050");
        assert_eq!(dir_set.shard_indices, vec![0, 1]);
        assert_eq!(dir_set.shards, vec![s0.clone(), s1.clone()]);

        let file_set = resolve_snapshot_shards(&s0).unwrap();
        assert_eq!(file_set.shards, dir_set.shards);
        assert_eq!(file_set.shard_indices, vec![0, 1]);

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn test_subvolume_bridge_command_emits_bbox_arg() {
        let filter = SubvolumeFilter::default();
        let (cmd, _guard) = subvolume_bridge_command(
            "python3",
            Path::new("bridge.py"),
            Path::new("snap_001.0.hdf5"),
            &filter,
            Some([1.0, 2.0, 3.0, 10.0, 20.0, 30.0]),
            None,
            None,
        );
        let args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        let bbox_pos = args
            .iter()
            .position(|a| a == "--bbox")
            .expect("--bbox flag must be emitted");
        assert_eq!(args[bbox_pos + 1], "1,2,3,10,20,30");
    }

    #[test]
    fn test_spherical_crop_records_crop_radius_without_overwriting_parent_box_size() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(64)).unwrap();
        snap.meta.periodic = true;
        snap.meta.box_size_kpc = 1000.0;
        snap.meta.periodic_origin_kpc = Some([0.0, 0.0, 0.0]);
        let filter = SubvolumeFilter {
            center_kpc: Some([0.0, 0.0, 0.0]),
            radius_kpc: Some(80.0),
            max_cells: None,
        };
        let (cropped, stats) = filter_snapshot_subvolume(&snap, &filter);
        assert!(stats.cropped_by_radius);
        assert!(!cropped.meta.periodic, "spherical crop must clear periodic");
        assert!(cropped.meta.periodic_origin_kpc.is_none());
        assert_eq!(cropped.meta.crop_radius_kpc, Some(80.0));
        assert!(
            (cropped.meta.box_size_kpc - 1000.0).abs() < 1e-9,
            "parent simulation box_size_kpc must be preserved, got {}",
            cropped.meta.box_size_kpc
        );
        assert!(
            (cropped.meta.view_extent_kpc() - 160.0).abs() < 1e-9,
            "view_extent_kpc must reflect 2 * crop_radius_kpc"
        );
    }

    #[test]
    fn test_cgs1_extension_resolves_and_loads_natively() {
        let dir = make_temp_dir("cgs1_ext_native");
        let snap = GasSnapshot::generate_synthetic_cgm(32, 42);
        let cgs1_path = dir.join("halo_488530.cgs1");
        fs::write(&cgs1_path, snap.to_cgs1_bytes().unwrap()).unwrap();

        assert_eq!(FileFormat::from_path(&cgs1_path), FileFormat::CgsSnap);
        let shards = resolve_snapshot_shards(&cgs1_path).expect("resolve .cgs1 shard");
        assert_eq!(shards.format, FileFormat::CgsSnap);
        assert_eq!(shards.shards.len(), 1);

        let loaded_direct =
            GasSnapshot::load_from_path(&cgs1_path).expect("load_from_path .cgs1");
        assert_eq!(loaded_direct.len(), snap.len());

        let (loaded_subvol, stats) =
            load_multifile_subvolume(&cgs1_path, &SubvolumeFilter::default())
                .expect("load_multifile_subvolume .cgs1");
        assert_eq!(loaded_subvol.len(), snap.len());
        assert_eq!(stats.cells_loaded, snap.len());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_parse_hdf5_shard_filename_rejects_dot_and_traversal_prefixes() {
        for bad in [
            "..0.hdf5",
            "...0.hdf5",
            ".hidden.0.hdf5",
            "../evil.0.hdf5",
            "a/b.0.hdf5",
            "a\\b.0.hdf5",
            "snap.0.hdf5.ewah",
        ] {
            assert!(
                parse_hdf5_shard_filename(bad).is_none(),
                "expected None for unsafe shard filename {bad:?}"
            );
        }
        let ok = parse_hdf5_shard_filename("snap_099.12.hdf5").unwrap();
        assert_eq!(ok.prefix, "snap_099");
        assert_eq!(ok.index, 12);
    }

    #[test]
    fn test_build_brick_directory_guards_mismatched_coords_and_extreme_bounds() {
        let dir = make_temp_dir("brick_guards");
        let p = dir.join("snap.cgs-snap");
        let mut snap = GasSnapshot::generate_synthetic_cgm(4, 11);
        fs::write(&p, snap.to_cgs1_bytes().unwrap()).unwrap();
        let shard_set = resolve_snapshot_shards(&p).unwrap();

        // Mismatched y_kpc length must return Err instead of panicking
        snap.y_kpc.truncate(2);
        let err = build_brick_directory_from_snapshot(&snap, &shard_set, 2).unwrap_err();
        assert!(matches!(err, IoError::InvalidIndex(_)));

        // brick_cells = usize::MAX and extreme coordinates near f32::MAX must not overflow
        let mut big = GasSnapshot::generate_synthetic_cgm(2, 12);
        big.x_kpc = vec![f32::MAX * 0.9, f32::MAX * 0.95];
        big.y_kpc = vec![0.0, 1.0];
        big.z_kpc = vec![0.0, 1.0];
        let bdir = build_brick_directory_from_snapshot(&big, &shard_set, usize::MAX).unwrap();
        assert_eq!(bdir.bricks.len(), 1);
        assert_eq!(bdir.bricks[0].cell_count, 2);

        // Unsafe display_name in directory shard set must fail before writing outside root_path
        for bad_name in ["../escape", "a/b", "a\\b", "..", ".", ""] {
            let bad_set = SnapshotShardSet {
                format: FileFormat::Hdf5,
                display_name: bad_name.to_string(),
                root_path: dir.clone(),
                shards: vec![p.clone()],
                shard_indices: vec![0],
                total_bytes: 0,
                is_multifile: false,
                is_contiguous_from_zero: true,
            };
            let w_err = write_sidecar_index_for_shard_set(&bad_set, &bdir).unwrap_err();
            assert!(matches!(w_err, IoError::InvalidIndex(_)), "name={bad_name:?}");
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_subvolume_accumulator_guards_mismatched_slices_and_huge_radius() {
        let filter = SubvolumeFilter {
            center_kpc: None,
            radius_kpc: None,
            max_cells: None,
        };
        let mut acc = SubvolumeChunkAccumulator::new(&filter, 0.0);
        // Short y slice must return cleanly without panicking
        acc.push_chunk(
            &[1.0, 2.0],
            &[0.0],
            &[0.0, 0.0],
            &[0.0, 0.0],
            &[0.0, 0.0],
            &[0.0, 0.0],
            &[1.0, 1.0],
            &[1e4, 1e4],
            &[1.0, 1.0],
            &[1.0, 1.0],
            &[1e5, 1e5],
            &[0.1, 0.1],
        );
        assert!(acc.is_empty());

        // Non-finite gas coords are skipped even without radius/bbox filters
        acc.push_chunk_full(
            &[1.0, f32::NAN, f32::INFINITY],
            &[0.0, 0.0, 0.0],
            &[0.0, 0.0, 0.0],
            &[0.0; 3],
            &[0.0; 3],
            &[0.0; 3],
            &[1e-3; 3],
            &[1e4; 3],
            &[0.3; 3],
            &[1.0; 3],
            &[1e5; 3],
            &[0.1; 3],
            Some((&[1.0], &[0.0, 0.0, 0.0], &[0.0, 0.0, 0.0])), // mismatched bfield ignored
            None,
            None,
            None,
            None,
        );
        assert_eq!(acc.len(), 1);

        // Mismatched StarParticles & BlackHoleParticles must be dropped cleanly
        let bad_stars = StarParticles {
            x_kpc: vec![0.0, 1.0],
            y_kpc: vec![0.0], // truncated
            z_kpc: vec![0.0, 0.0],
            hsml_kpc: vec![0.1, 0.1],
            lum_g: vec![1.0, 1.0],
            lum_r: vec![1.0, 1.0],
            lum_i: vec![1.0, 1.0],
            vx_kms: Vec::new(),
            vy_kms: Vec::new(),
            vz_kms: Vec::new(),
            mass_msun: Vec::new(),
            age_gyr: Vec::new(),
            metallicity_zsun: Vec::new(),
        };
        let bad_bhs = crate::snapshot::BlackHoleParticles {
            x_kpc: vec![0.0, 1.0],
            y_kpc: vec![0.0, 0.0],
            z_kpc: vec![0.0], // truncated
            ..Default::default()
        };
        let meta = GasSnapshot::generate_synthetic_cgm(1, 5).meta;
        let (out, _) = acc.finish_with_bhs(meta.clone(), Some(bad_stars), Some(bad_bhs), 1, 1, 0, 0.0);
        assert!(out.stars.is_none());
        assert!(out.black_holes.is_none());

        // Huge finite radius_kpc (r^2 overflows f64) keeps finite metadata
        let huge_filter = SubvolumeFilter {
            center_kpc: Some([0.0, 0.0, 0.0]),
            radius_kpc: Some(1e200),
            max_cells: None,
        };
        let mut huge_acc = SubvolumeChunkAccumulator::new(&huge_filter, 0.0);
        huge_acc.push_chunk(
            &[1.0], &[2.0], &[3.0], &[0.0], &[0.0], &[0.0],
            &[1e-3], &[1e4], &[0.3], &[1.0], &[1e5], &[0.1],
        );
        let mut unset_meta = meta;
        unset_meta.box_size_kpc = 0.0;
        let (huge_out, _) = huge_acc.finish(unset_meta, None, 1, 1, 0, 0.0);
        assert_eq!(huge_out.len(), 1);
        assert!(huge_out.meta.crop_radius_kpc.unwrap().is_finite());
        assert!(huge_out.meta.box_size_kpc.is_finite());
        assert!(huge_out.meta.rvir_kpc.is_finite());

        // Truncated GasSnapshot passed to filter_snapshot_subvolume must not panic
        let mut trunc_snap = GasSnapshot::generate_synthetic_cgm(8, 17);
        trunc_snap.z_kpc.truncate(3);
        let (trunc_out, _) = filter_snapshot_subvolume(&trunc_snap, &SubvolumeFilter::default());
        assert_eq!(trunc_out.len(), 3);

        // Extreme bbox span overflow returns Err cleanly
        let err = filter_snapshot_subvolume_with_bbox(
            &GasSnapshot::generate_synthetic_cgm(2, 19),
            &SubvolumeFilter::default(),
            Some([-1e308, 0.0, 0.0, 1e308, 1.0, 1.0]),
        );
        assert!(err.is_err());

        // Periodic wrapped bbox with extreme values wraps safely without NaN or precision loss
        let geom = bbox_center_and_half_extent([1e308, 0.0, 0.0, -1e308, 10.0, 10.0], 100.0).unwrap();
        assert_eq!(geom.center, [50.0, 5.0, 5.0]);
        assert_eq!(geom.half, [14.0, 5.0, 5.0]);
        assert_eq!(geom.span, [28.0, 10.0, 10.0]);

        // Tiny positive radius_kpc (r^2 underflows to 0.0) still filters accurately via hypot
        let tiny_filter_out = SubvolumeFilter {
            center_kpc: Some([1e-170, 0.0, 0.0]),
            radius_kpc: Some(1e-200),
            max_cells: None,
        };
        let mut tiny_acc_out = SubvolumeChunkAccumulator::new(&tiny_filter_out, 0.0);
        tiny_acc_out.push_chunk(
            &[0.0], &[0.0], &[0.0], &[0.0], &[0.0], &[0.0],
            &[1e-3], &[1e4], &[0.3], &[1.0], &[1e5], &[0.1],
        );
        let mut tiny_meta = GasSnapshot::generate_synthetic_cgm(2, 20).meta;
        tiny_meta.box_size_kpc = 0.0;
        let (tiny_out, _) = tiny_acc_out.finish(tiny_meta.clone(), None, 1, 1, 0, 0.0);
        assert_eq!(tiny_out.len(), 0);

        let tiny_filter_in = SubvolumeFilter {
            center_kpc: Some([1e-250, 0.0, 0.0]),
            radius_kpc: Some(1e-200),
            max_cells: None,
        };
        let mut tiny_acc_in = SubvolumeChunkAccumulator::new(&tiny_filter_in, 0.0);
        tiny_acc_in.push_chunk(
            &[0.0, 1.0], &[0.0, 0.0], &[0.0, 0.0], &[0.0, 0.0], &[0.0, 0.0], &[0.0, 0.0],
            &[1e-3, 1e-3], &[1e4, 1e4], &[0.3, 0.3], &[1.0, 1.0], &[1e5, 1e5], &[0.1, 0.1],
        );
        let (tiny_in, _) = tiny_acc_in.finish(tiny_meta, None, 1, 1, 0, 0.0);
        assert_eq!(tiny_in.len(), 1);
        assert_eq!(tiny_in.x_kpc, vec![0.0]);
    }

    #[test]
    fn test_decode_star_hsml_and_trailing_defer_flag_no_panic() {
        assert!(decode_star_hsml(&[], usize::MAX).is_none());
        assert!(decode_star_hsml(&[0u8; 4], usize::MAX / 4 + 1).is_none());

        let dir = make_temp_dir("trailing_defer_arg");
        let h5 = dir.join("snap.hdf5");
        let mut f = fs::File::create(&h5).unwrap();
        f.write_all(super::super::HDF5_SIGNATURE).unwrap();
        f.write_all(&[0u8; 32]).unwrap();
        let script = dir.join("bridge.py");
        fs::write(&script, "# stub").unwrap();
        let cache = DerivedDiskCache::in_dir(dir.join("cache")).with_max_mb(4);
        let snap_bytes = GasSnapshot::generate_synthetic_cgm(4, 9).to_cgs1_bytes().unwrap();
        let shard_set = resolve_snapshot_shards(&h5).unwrap();

        let mut cmd = Command::new("python3");
        cmd.arg(&script).arg("--defer-star-hsml"); // intentionally trailing without path arg
        let res = bridge_snapshot_via_cache_slot(Some(&cache), cmd, &shard_set, &script, |_| {
            Ok((snap_bytes.clone(), String::new()))
        });
        assert!(res.is_ok());

        // Non-finite or negative elapsed_ms is ignored
        assert!(parse_bridge_streaming_stats("CGS_STREAM_STATS:{\"elapsed_ms\": NaN}").is_none());
        assert!(parse_bridge_streaming_stats("CGS_STREAM_STATS:{\"elapsed_ms\": -1.5}").is_none());
        assert!(parse_bridge_streaming_stats("CGS_STREAM_STATS:{\"elapsed_ms\": 1e309}").is_none());

        let _ = fs::remove_dir_all(&dir);
    }
}
