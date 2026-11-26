//! Deterministic multi-file snapshot shard discovery and numerical ordering.
//!
//! Resolves any of:
//! - Multi-file directories (e.g., `snapdir_600/` containing `snapshot_600.0.hdf5 .. snapshot_600.7.hdf5`)
//! - Any individual shard file (`snapshot_600.0.hdf5`, `snap_099.12.hdf5`, etc.)
//! - Single-file datasets (`.hdf5`, `.h5`, `.fits`, `.fit`, `.fts`, `.npz`, `.npy`, `.cgs-snap`)
//!
//! Sidecar files (such as `.hdf5.ewah`, `.cgs-idx`, `.txt`) are cleanly ignored, and shards
//! are strictly sorted numerically (`0, 1, ..., 9, 10, 11`), never lexicographically.

use super::IoError;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

/// File container format inferred from file extension.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum FileFormat {
    Hdf5,
    Fits,
    Npz,
    Npy,
    CgsSnap,
    Unknown,
}

impl FileFormat {
    /// Detect file format from a path's final extension (case-insensitive).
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
            Some("cgs-snap" | "bin") => Self::CgsSnap,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum ShardSep {
    Dot,
    Underscore,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedShardName {
    prefix: String,
    sep: ShardSep,
    index: u32,
    ext_lower: String,
}

/// Parse `<prefix>.<digits>.<ext>` or `<prefix>_<digits>.<ext>` from a file name.
///
/// Only accepts HDF5 extensions (`.hdf5`, `.h5`) so sidecars like `snapshot_600.0.hdf5.ewah`
/// are rejected immediately.
fn parse_hdf5_shard_filename(file_name: &str) -> Option<ParsedShardName> {
    let dot_ext = file_name.rfind('.')?;
    let ext_lower = file_name[dot_ext + 1..].to_ascii_lowercase();
    if ext_lower != "hdf5" && ext_lower != "h5" {
        return None;
    }
    let stem = &file_name[..dot_ext];

    // Prefer dot-separated shard index: e.g. "snapshot_600.0" or "snap_099.12"
    if let Some(dot_idx) = stem.rfind('.') {
        let prefix = &stem[..dot_idx];
        let digits = &stem[dot_idx + 1..];
        if !prefix.is_empty() && !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
            if let Ok(index) = digits.parse::<u32>() {
                return Some(ParsedShardName {
                    prefix: prefix.to_string(),
                    sep: ShardSep::Dot,
                    index,
                    ext_lower,
                });
            }
        }
    }

    // Secondary: underscore-separated shard index: e.g. "snap_099_0"
    if let Some(us_idx) = stem.rfind('_') {
        let prefix = &stem[..us_idx];
        let digits = &stem[us_idx + 1..];
        if !prefix.is_empty() && !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
            if let Ok(index) = digits.parse::<u32>() {
                return Some(ParsedShardName {
                    prefix: prefix.to_string(),
                    sep: ShardSep::Underscore,
                    index,
                    ext_lower,
                });
            }
        }
    }

    None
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

/// Deterministically resolve a single dataset file, multi-file shard, or multi-file directory
/// (`snapdir_XXX/`) into a numerically ordered `SnapshotShardSet`.
pub fn resolve_snapshot_shards(path: &Path) -> Result<SnapshotShardSet, IoError> {
    if !path.exists() {
        return Err(IoError::PathNotFound(path.to_path_buf()));
    }

    if path.is_dir() {
        return resolve_directory_shards(path);
    }

    let format = FileFormat::from_path(path);
    if format == FileFormat::Unknown {
        return Err(IoError::UnsupportedFormat(path.to_path_buf()));
    }

    // For HDF5 files, check if this file is one shard of a sibling multi-file snapshot.
    if format.supports_multifile() {
        if let (Some(parent), Some(fname)) = (path.parent(), path.file_name().and_then(|s| s.to_str()))
        {
            if let Some(parsed) = parse_hdf5_shard_filename(fname) {
                let mut siblings: Vec<(u32, PathBuf)> = Vec::new();
                if let Ok(entries) = fs::read_dir(parent) {
                    for entry in entries.flatten() {
                        let ep = entry.path();
                        if !ep.is_file() {
                            continue;
                        }
                        if let Some(efname) = ep.file_name().and_then(|s| s.to_str()) {
                            if let Some(other) = parse_hdf5_shard_filename(efname) {
                                if other.prefix == parsed.prefix
                                    && other.sep == parsed.sep
                                    && other.ext_lower == parsed.ext_lower
                                {
                                    siblings.push((other.index, ep));
                                }
                            }
                        }
                    }
                }

                siblings.sort_by_key(|(idx, _)| *idx);
                let indices: Vec<u32> = siblings.iter().map(|(i, _)| *i).collect();

                // Dot-separated siblings (>= 2) are unambiguously multi-file shards (e.g. snap.0.hdf5..snap.7.hdf5).
                // Underscore-separated siblings (e.g. snap_0.hdf5..snap_7.hdf5) require contiguous 0..N-1
                // so distinct single-file cutouts (cutout_590218.hdf5, cutout_590219.hdf5) are NEVER merged.
                let is_valid_group = match parsed.sep {
                    ShardSep::Dot => siblings.len() >= 2,
                    ShardSep::Underscore => {
                        siblings.len() >= 2 && check_contiguous_from_zero(&indices)
                    }
                };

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

fn resolve_directory_shards(dir: &Path) -> Result<SnapshotShardSet, IoError> {
    // Group candidate HDF5 shards by (sep_priority, prefix, ext)
    type GroupKey = (ShardSep, String, String);
    let mut groups: BTreeMap<GroupKey, Vec<(u32, PathBuf)>> = BTreeMap::new();
    let mut standalone_files: Vec<(FileFormat, PathBuf)> = Vec::new();

    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let ep = entry.path();
        if !ep.is_file() {
            continue;
        }
        let fmt = FileFormat::from_path(&ep);
        if fmt == FileFormat::Unknown {
            continue;
        }
        if fmt == FileFormat::Hdf5 {
            if let Some(fname) = ep.file_name().and_then(|s| s.to_str()) {
                if let Some(parsed) = parse_hdf5_shard_filename(fname) {
                    groups
                        .entry((parsed.sep, parsed.prefix, parsed.ext_lower))
                        .or_default()
                        .push((parsed.index, ep.clone()));
                }
            }
        }
        standalone_files.push((fmt, ep));
    }

    // Pick best multi-file shard group:
    // 1. Prefer dot-separated groups with >= 2 shards (largest count wins, deterministic tiebreak)
    // 2. Otherwise underscore-separated groups with >= 2 shards contiguous from 0
    let mut best_dot: Option<(String, Vec<(u32, PathBuf)>)> = None;
    let mut best_us: Option<(String, Vec<(u32, PathBuf)>)> = None;

    for ((sep, prefix, _ext), mut entries) in groups {
        entries.sort_by_key(|(idx, _)| *idx);
        let indices: Vec<u32> = entries.iter().map(|(i, _)| *i).collect();
        match sep {
            ShardSep::Dot if entries.len() >= 2 => {
                let replace = best_dot
                    .as_ref()
                    .is_none_or(|(_, cur)| entries.len() > cur.len());
                if replace {
                    best_dot = Some((prefix, entries));
                }
            }
            ShardSep::Underscore
                if entries.len() >= 2 && check_contiguous_from_zero(&indices) =>
            {
                let replace = best_us
                    .as_ref()
                    .is_none_or(|(_, cur)| entries.len() > cur.len());
                if replace {
                    best_us = Some((prefix, entries));
                }
            }
            _ => {}
        }
    }

    if let Some((prefix, entries)) = best_dot.or(best_us) {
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

    Err(IoError::NoShardsFound(dir.to_path_buf()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::time::{SystemTime, UNIX_EPOCH};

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
}
