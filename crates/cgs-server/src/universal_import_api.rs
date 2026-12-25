//! Axum HTTP handlers for Wave 50B (Issue #201 — Universal Multi-Code Simulation
//! Auto-Importer & Live Schema Mapper):
//! - `GET /api/import/formats`: Supported simulation codes, extensions, unit presets & 1-click demos.
//! - `POST /api/import/inspect`: Auto-detect format, discover columns, infer units & return live
//!   pre-load `log10 n_H` / `log10 T` histograms + suggested `SchemaMapping`.
//! - `POST /api/import/load`: Apply user-confirmed `SchemaMapping` + `UnitConversionSpec`,
//!   build validated `GasSnapshot`, and install it live into the active 3D Studio session.

use crate::api_helpers::sanitized_file_label;
use crate::AppState;
use axum::{
    body::Bytes,
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::columnar_ipc::{
    columnar_from_gas_snapshot, encode_columnar_stream, inspect_columnar_bytes,
    is_columnar_ipc_bytes,
};
use cgs_core::io::multifile::apply_eeos_unless_grid_code;
use cgs_core::snapshot::{GasSnapshot, SnapshotMeta};
use cgs_core::universal_import::{
    check_required_mapping_for_load, convert_to_gas_snapshot, ignored_units_override_warning,
    import_formats_catalog, inspect_parsed_dataset, is_default_native_mapping,
    is_native_snapshot_path, load_demo_raw_dataset, load_native_snapshot_direct,
    parse_dataset_bytes, parse_dataset_path_with_options, resolve_units_for_mapping,
    suggest_schema_mapping, DatasetFormat, ImportDiagnostics, ParsedRawDataset, SchemaMapping,
    UnitConversionSpec, UniversalImportError,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};

/// Maximum local file size (128 MiB) permitted by `/api/import/inspect` and `/api/import/load`.
const MAX_IMPORT_FILE_BYTES: u64 = 128 * 1024 * 1024;

/// Maximum decoded size of an uploaded file (`content_text` / `content_base64`). Larger files
/// are read from disk through `path`. Keep in sync with `MAX_UPLOAD_BYTES` in
/// `ui/src/components/UniversalImporterModal.ts`.
pub const MAX_UPLOAD_BYTES: usize = 32 * 1024 * 1024;

/// Request body ceiling for `/api/import/inspect` and `/api/import/load`: an upload of
/// `MAX_UPLOAD_BYTES` after encoding, plus 1 MiB for the JSON mapping and units. Text uploads
/// travel as a JSON string, where every tab, newline, quote and backslash doubles (a TSV of short
/// numbers grows ~1.5x), so the allowance is 2x rather than the 4/3 base64 needs.
pub const MAX_IMPORT_BODY_BYTES: usize = 2 * MAX_UPLOAD_BYTES + 1024 * 1024;

/// Inspect and load each parse up to 128 MiB and run a full conversion; two at a time at most.
/// The permit is held inside the blocking task, so an aborted request keeps its slot until the
/// work actually stops.
fn import_semaphore() -> Arc<tokio::sync::Semaphore> {
    static SEM: OnceLock<Arc<tokio::sync::Semaphore>> = OnceLock::new();
    Arc::clone(SEM.get_or_init(|| Arc::new(tokio::sync::Semaphore::new(2))))
}

/// Sets the flag when the handler future is dropped (client disconnect), so the blocking task
/// can skip installing a snapshot the UI no longer expects.
struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

fn bail_if_cancelled(cancelled: &AtomicBool) -> Result<(), UniversalImportError> {
    if cancelled.load(Ordering::SeqCst) {
        Err(UniversalImportError::Cancelled)
    } else {
        Ok(())
    }
}

/// Supported dataset file extensions for local path imports.
const ALLOWED_IMPORT_EXTS: &[&str] = &[
    "hdf5", "h5", "athdf", "json", "snap", "txt", "ramses", "hydro", "enzo", "hierarchy", "tipsy",
    "std", "bin", "arrow", "ipc", "cgsarrow", "ecsv", "csv", "tsv", "tab", "ipac", "tbl", "dat",
    "cgs-snap", "cgs1", "npz",
];

fn is_extensionless_enzo_param_name(path: &Path) -> bool {
    if path.extension().is_some() {
        return false;
    }
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    let bytes = name.as_bytes();
    bytes.len() >= 3
        && (bytes[0].eq_ignore_ascii_case(&b'R') || bytes[0].eq_ignore_ascii_case(&b'D'))
        && bytes[1].eq_ignore_ascii_case(&b'D')
        && bytes[2..].iter().all(u8::is_ascii_digit)
}

fn is_supported_amryt_snapshot_dir(dir: &Path) -> bool {
    if cgs_core::io::multifile::detect_amr_output(dir).is_some() {
        return true;
    }
    if dir.join("Header").is_file() && dir.join("Level_0").is_dir() {
        return true;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return false;
    };
    for entry in entries.flatten() {
        let ep = entry.path();
        if !ep.is_file() {
            continue;
        }
        let ext = ep.extension().and_then(|s| s.to_str()).unwrap_or("");
        if ext.eq_ignore_ascii_case("athdf") {
            return true;
        }
        if cgs_core::universal_import::is_numeric_shard_extension(ext)
            && cgs_core::universal_import::is_gadget2_binary_file(&ep)
        {
            return true;
        }
    }
    false
}

fn verify_dir_tree_within_roots(
    root: &Path,
    allowed_roots: &[PathBuf],
) -> Result<(), UniversalImportError> {
    const MAX_ENTRIES: usize = 4096;
    let root_canon = std::fs::canonicalize(root).map_err(|e| {
        UniversalImportError::InvalidFormat(format!(
            "Cannot inspect snapshot directory '{}': {e}",
            sanitized_file_label(root)
        ))
    })?;
    if !crate::security::is_within_allowed_roots(&root_canon, allowed_roots) {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Snapshot entry '{}' is outside allowed data roots",
            sanitized_file_label(root)
        )));
    }
    if crate::security::is_sensitive_home_path(&root_canon) {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Snapshot entry '{}' is in a restricted sensitive location",
            sanitized_file_label(root)
        )));
    }
    let mut visited = 0usize;
    let mut visited_dirs = std::collections::HashSet::from([root_canon.clone()]);
    let mut stack = vec![root_canon];
    while let Some(dir) = stack.pop() {
        let entries = std::fs::read_dir(&dir).map_err(|e| {
            UniversalImportError::InvalidFormat(format!(
                "Cannot inspect snapshot directory '{}': {e}",
                sanitized_file_label(&dir)
            ))
        })?;
        for entry in entries {
            let entry = entry.map_err(|e| {
                UniversalImportError::InvalidFormat(format!(
                    "Cannot read entry in snapshot directory '{}': {e}",
                    sanitized_file_label(&dir)
                ))
            })?;
            visited += 1;
            if visited > MAX_ENTRIES {
                return Err(UniversalImportError::InvalidFormat(format!(
                    "Snapshot directory '{}' exceeds maximum entry limit ({MAX_ENTRIES})",
                    sanitized_file_label(root)
                )));
            }
            let ep = entry.path();
            let canon = std::fs::canonicalize(&ep).map_err(|e| {
                UniversalImportError::InvalidFormat(format!(
                    "Cannot access snapshot entry '{}': {e}",
                    sanitized_file_label(&ep)
                ))
            })?;
            if !crate::security::is_within_allowed_roots(&canon, allowed_roots) {
                return Err(UniversalImportError::InvalidFormat(format!(
                    "Snapshot entry '{}' is outside allowed data roots",
                    sanitized_file_label(&ep)
                )));
            }
            if crate::security::is_sensitive_home_path(&canon) {
                return Err(UniversalImportError::InvalidFormat(format!(
                    "Snapshot entry '{}' is in a restricted sensitive location",
                    sanitized_file_label(&ep)
                )));
            }
            let meta = std::fs::metadata(&canon).map_err(|e| {
                UniversalImportError::InvalidFormat(format!(
                    "Cannot inspect snapshot entry '{}': {e}",
                    sanitized_file_label(&ep)
                ))
            })?;
            if meta.is_dir() {
                if visited_dirs.insert(canon.clone()) {
                    stack.push(canon);
                }
            } else if !meta.is_file() {
                return Err(UniversalImportError::InvalidFormat(format!(
                    "Snapshot entry '{}' must be a regular file or directory",
                    sanitized_file_label(&ep)
                )));
            }
        }
    }
    Ok(())
}

fn verify_numeric_siblings_within_roots(
    canonical: &Path,
    allowed_roots: &[PathBuf],
) -> Result<(), UniversalImportError> {
    const MAX_ENTRIES: usize = 65_536;
    let Some(parent) = canonical.parent() else {
        return Ok(());
    };
    let Some(stem) = canonical.file_stem().and_then(|s| s.to_str()) else {
        return Ok(());
    };
    let prefix = format!("{stem}.");
    let entries = std::fs::read_dir(parent).map_err(|e| {
        UniversalImportError::InvalidFormat(format!(
            "Cannot inspect snapshot shard directory '{}': {e}",
            sanitized_file_label(parent)
        ))
    })?;
    let mut visited = 0usize;
    for entry in entries {
        let entry = entry.map_err(|e| {
            UniversalImportError::InvalidFormat(format!(
                "Cannot read entry in snapshot shard directory '{}': {e}",
                sanitized_file_label(parent)
            ))
        })?;
        visited += 1;
        if visited > MAX_ENTRIES {
            return Err(UniversalImportError::InvalidFormat(format!(
                "Snapshot shard directory '{}' exceeds maximum entry limit ({MAX_ENTRIES})",
                sanitized_file_label(parent)
            )));
        }
        let ep = entry.path();
        let Some(name) = ep.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(suffix) = name.strip_prefix(&prefix) else {
            continue;
        };
        if cgs_core::universal_import::is_numeric_shard_extension(suffix) {
            validate_confined_regular_file(&ep, "Snapshot shard", allowed_roots)?;
        }
    }
    Ok(())
}

fn validate_confined_regular_file(
    path: &Path,
    label: &str,
    allowed_roots: &[PathBuf],
) -> Result<PathBuf, UniversalImportError> {
    let canon = std::fs::canonicalize(path).map_err(|e| {
        UniversalImportError::InvalidFormat(format!(
            "Cannot access {label} '{}': {e}",
            sanitized_file_label(path)
        ))
    })?;
    if !crate::security::is_within_allowed_roots(&canon, allowed_roots) {
        return Err(UniversalImportError::InvalidFormat(format!(
            "{label} '{}' is outside allowed data roots",
            sanitized_file_label(path)
        )));
    }
    if crate::security::is_sensitive_home_path(&canon) {
        return Err(UniversalImportError::InvalidFormat(format!(
            "{label} '{}' is in a restricted sensitive location",
            sanitized_file_label(path)
        )));
    }
    let meta = std::fs::metadata(&canon).map_err(|e| {
        UniversalImportError::InvalidFormat(format!(
            "Cannot inspect {label} '{}': {e}",
            sanitized_file_label(path)
        ))
    })?;
    if !meta.is_file() {
        return Err(UniversalImportError::InvalidFormat(format!(
            "{label} '{}' must be a regular file",
            sanitized_file_label(path)
        )));
    }
    Ok(canon)
}

fn validate_confined_amr_output(
    amr_file: &Path,
    dir_scope: Option<&Path>,
    allowed_roots: &[PathBuf],
) -> Result<(), UniversalImportError> {
    const MAX_ENTRIES: usize = 65_536;
    validate_confined_regular_file(amr_file, "AMR parameter file", allowed_roots)?;
    let mut visited = 0usize;
    let mut hierarchy_os = amr_file.as_os_str().to_owned();
    hierarchy_os.push(".hierarchy");
    let hierarchy_path = PathBuf::from(hierarchy_os);
    if hierarchy_path.symlink_metadata().is_ok() {
        validate_confined_regular_file(&hierarchy_path, "Enzo hierarchy file", allowed_roots)?;
        if let (Some(parent), Some(stem)) = (
            amr_file.parent(),
            amr_file.file_name().and_then(|s| s.to_str()),
        ) {
            let entries = std::fs::read_dir(parent).map_err(|e| {
                UniversalImportError::InvalidFormat(format!(
                    "Cannot read Enzo output directory '{}': {e}",
                    sanitized_file_label(parent)
                ))
            })?;
            for entry in entries {
                let entry = entry.map_err(|e| {
                    UniversalImportError::InvalidFormat(format!(
                        "Cannot inspect Enzo output directory '{}': {e}",
                        sanitized_file_label(parent)
                    ))
                })?;
                visited += 1;
                if visited > MAX_ENTRIES {
                    return Err(UniversalImportError::InvalidFormat(format!(
                        "Enzo output directory '{}' exceeds maximum entry limit ({MAX_ENTRIES})",
                        sanitized_file_label(parent)
                    )));
                }
                let ep = entry.path();
                let matches_stem = ep.file_name().and_then(|s| s.to_str()).is_some_and(|n| {
                    n == stem
                        || (n.len() > stem.len()
                            && n.starts_with(stem)
                            && n.as_bytes()[stem.len()] == b'.')
                });
                if matches_stem {
                    validate_confined_regular_file(&ep, "Enzo output file", allowed_roots)?;
                }
            }
        }
    }
    if let Some(dir) = dir_scope {
        let entries = std::fs::read_dir(dir).map_err(|e| {
            UniversalImportError::InvalidFormat(format!(
                "Cannot read import directory '{}': {e}",
                sanitized_file_label(dir)
            ))
        })?;
        for entry in entries {
            let entry = entry.map_err(|e| {
                UniversalImportError::InvalidFormat(format!(
                    "Cannot inspect import directory '{}': {e}",
                    sanitized_file_label(dir)
                ))
            })?;
            visited += 1;
            if visited > MAX_ENTRIES {
                return Err(UniversalImportError::InvalidFormat(format!(
                    "Import directory '{}' exceeds maximum entry limit ({MAX_ENTRIES})",
                    sanitized_file_label(dir)
                )));
            }
            let ep = entry.path();
            let canon_ep = std::fs::canonicalize(&ep).map_err(|e| {
                UniversalImportError::InvalidFormat(format!(
                    "Cannot access AMR file '{}': {e}",
                    sanitized_file_label(&ep)
                ))
            })?;
            if !crate::security::is_within_allowed_roots(&canon_ep, allowed_roots) {
                return Err(UniversalImportError::InvalidFormat(format!(
                    "AMR file '{}' is outside allowed data roots",
                    sanitized_file_label(&ep)
                )));
            }
            if crate::security::is_sensitive_home_path(&canon_ep) {
                return Err(UniversalImportError::InvalidFormat(format!(
                    "AMR file '{}' is in a restricted sensitive location",
                    sanitized_file_label(&ep)
                )));
            }
            let ep_meta = std::fs::metadata(&canon_ep).map_err(|e| {
                UniversalImportError::InvalidFormat(format!(
                    "Cannot inspect AMR file '{}': {e}",
                    sanitized_file_label(&ep)
                ))
            })?;
            if !ep_meta.is_dir() && !ep_meta.is_file() {
                return Err(UniversalImportError::InvalidFormat(format!(
                    "AMR file '{}' must be a regular file",
                    sanitized_file_label(&ep)
                )));
            }
        }
    }
    Ok(())
}

/// Strictly validate a user-supplied local dataset path before reading:
/// rejects NUL bytes and `..` traversal components, canonicalizes, confines the canonical
/// target (including resolved symlinks) to allowed data roots, verifies a regular file,
/// enforces the supported dataset extension allowlist and `MAX_IMPORT_FILE_BYTES` ceiling,
/// and redacts filesystem paths to basename in error messages.
#[cfg(test)]
fn validate_import_path(raw: &str) -> Result<PathBuf, UniversalImportError> {
    let allowed_roots = crate::security::allowed_data_roots(None, true);
    validate_import_path_with_roots(raw, &allowed_roots)
}

pub(crate) fn validate_import_path_with_roots(
    raw: &str,
    allowed_roots: &[PathBuf],
) -> Result<PathBuf, UniversalImportError> {
    let expanded = crate::security::sanitize_and_expand_local_path(raw, true)
        .map_err(UniversalImportError::InvalidFormat)?;

    let canonical = std::fs::canonicalize(&expanded).map_err(|e| {
        UniversalImportError::InvalidFormat(format!(
            "Import file '{}' not found: {e}",
            sanitized_file_label(&expanded)
        ))
    })?;

    if !crate::security::is_within_allowed_roots(&canonical, allowed_roots) {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Import path '{}' is outside allowed data roots",
            sanitized_file_label(&expanded)
        )));
    }
    if crate::security::is_sensitive_home_path(&canonical) {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Import path '{}' is in a restricted sensitive location",
            sanitized_file_label(&expanded)
        )));
    }
    if canonical
        .file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|n| n.starts_with('-'))
    {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Invalid import path '{}': filename starting with '-' is not permitted",
            sanitized_file_label(&canonical)
        )));
    }

    let meta = std::fs::metadata(&canonical).map_err(|e| {
        UniversalImportError::InvalidFormat(format!(
            "Cannot inspect import file '{}': {e}",
            sanitized_file_label(&canonical)
        ))
    })?;
    if meta.is_dir() {
        // Accept multi-file HDF5 shard directories (`snapdir_099/`) or supported AmrYt snapshot
        // directories (multi-file Gadget binaries, AMReX, RAMSES `output_00080/`, Enzo `DD0046/`)
        // only when every resolved shard/entry is confined within `allowed_roots`.
        let shard_set = cgs_core::io::resolve_snapshot_shards(&canonical).map_err(|_| {
            UniversalImportError::InvalidFormat(format!(
                "Import path '{}' must be a regular file or valid multi-file snapshot directory",
                sanitized_file_label(&canonical)
            ))
        })?;
        if shard_set.format == cgs_core::io::FileFormat::Hdf5 && !shard_set.shards.is_empty() {
            for shard in &shard_set.shards {
                validate_confined_regular_file(shard, "Snapshot shard", allowed_roots)?;
            }
            return Ok(canonical);
        }
        if shard_set.format == cgs_core::io::FileFormat::AmrYt {
            if let Some(amr_file) = cgs_core::io::detect_amr_output(&canonical) {
                validate_confined_amr_output(&amr_file, Some(&canonical), allowed_roots)?;
                crate::security::confine_amr_targets(&canonical, allowed_roots)
                    .map_err(UniversalImportError::InvalidFormat)?;
                return Ok(canonical);
            }
            if is_supported_amryt_snapshot_dir(&canonical) {
                verify_dir_tree_within_roots(&canonical, allowed_roots)?;
                return Ok(canonical);
            }
        }
        return Err(UniversalImportError::InvalidFormat(format!(
            "Import directory '{}' must contain HDF5 snapshot shards or a supported AMR/multi-file snapshot",
            sanitized_file_label(&canonical)
        )));
    }
    if !meta.is_file() {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Import path '{}' must be a regular file",
            sanitized_file_label(&canonical)
        )));
    }

    let native_enzo_param = cgs_core::io::detect_enzo_param_file(&canonical);
    let ext = canonical.extension().and_then(|s| s.to_str()).unwrap_or("");
    let is_ext_allowed = ALLOWED_IMPORT_EXTS
        .iter()
        .any(|allowed| ext.eq_ignore_ascii_case(allowed));
    let is_gadget_bin = (ext.is_empty()
        || cgs_core::universal_import::is_numeric_shard_extension(ext))
        && cgs_core::universal_import::is_gadget2_binary_file(&canonical);
    if !is_ext_allowed
        && !is_extensionless_enzo_param_name(&canonical)
        && native_enzo_param.is_none()
        && !is_gadget_bin
    {
        let ext_desc = if ext.is_empty() {
            "(none)".to_string()
        } else {
            format!(".{}", ext.to_ascii_lowercase())
        };
        return Err(UniversalImportError::InvalidFormat(format!(
            "Unsupported import file extension '{ext_desc}' for '{}'",
            sanitized_file_label(&canonical)
        )));
    }
    if is_gadget_bin && cgs_core::universal_import::is_numeric_shard_extension(ext) {
        verify_numeric_siblings_within_roots(&canonical, allowed_roots)?;
    }

    if let Some(amr_file) = native_enzo_param {
        validate_confined_amr_output(&amr_file, None, allowed_roots)?;
    }

    // Streamed native snapshots (`.hdf5`, `.h5`, `.athdf`, `.cgs-snap`, `.npz`, CGS1 `.bin`,
    // native RAMSES `info_<digits>.txt`, and native Enzo parameter / `.hierarchy` files) are read
    // with bounded `max_cells` subvolume filtering rather than `fs::read` into RAM.
    let is_native = is_native_snapshot_path(&canonical);
    if is_native
        && canonical
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("txt"))
    {
        crate::security::confine_amr_targets(&canonical, allowed_roots)
            .map_err(UniversalImportError::InvalidFormat)?;
    }
    if !is_native && meta.len() > MAX_IMPORT_FILE_BYTES {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Import file '{}' exceeds maximum allowed size ({MAX_IMPORT_FILE_BYTES} bytes)",
            sanitized_file_label(&canonical)
        )));
    }

    Ok(canonical)
}

/// Request payload for `POST /api/import/inspect`.
#[derive(Debug, Clone, Deserialize, Default)]
pub struct ImportInspectRequest {
    #[serde(default)]
    pub demo_id: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub filename: Option<String>,
    #[serde(default)]
    pub content_text: Option<String>,
    #[serde(default)]
    pub content_base64: Option<String>,
    #[serde(default)]
    pub mapping_override: Option<SchemaMapping>,
    #[serde(default)]
    pub units_override: Option<UnitConversionSpec>,
    #[serde(default)]
    pub max_cells: Option<usize>,
}

/// Request payload for `POST /api/import/load`.
#[derive(Debug, Clone, Deserialize, Default)]
pub struct ImportLoadRequest {
    #[serde(default)]
    pub demo_id: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub filename: Option<String>,
    #[serde(default)]
    pub content_text: Option<String>,
    #[serde(default)]
    pub content_base64: Option<String>,
    #[serde(default)]
    pub mapping: Option<SchemaMapping>,
    #[serde(default)]
    pub units: Option<UnitConversionSpec>,
    #[serde(default)]
    pub dataset_name: Option<String>,
    #[serde(default)]
    pub max_cells: Option<usize>,
}

/// Response payload returned by `POST /api/import/load`.
#[derive(Debug, Clone, Serialize)]
pub struct ImportLoadResponse {
    pub status: String,
    pub source: String,
    pub snapshot_version: u64,
    pub kdtree_build_ms: f64,
    pub inferred_scale: String,
    pub meta: SnapshotMeta,
    pub diagnostics: ImportDiagnostics,
}

/// Maximum accepted byte length for an uploaded filename (basename only).
const MAX_UPLOAD_FILENAME_BYTES: usize = 255;

/// Maximum accepted byte length for a `demo_id` identifier.
const MAX_DEMO_ID_BYTES: usize = 64;

/// Maximum accepted character length for a user-supplied `dataset_name`.
const MAX_DATASET_NAME_CHARS: usize = 255;

/// Sanitize a client-supplied upload filename: rejects NUL bytes, strips any POSIX or Windows
/// directory prefix, drops control characters, ignores empty/`.`/`..` placeholders, and enforces
/// [`MAX_UPLOAD_FILENAME_BYTES`].
fn sanitize_upload_filename(raw: Option<&str>) -> Result<Option<String>, UniversalImportError> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    if raw.contains('\0') {
        return Err(UniversalImportError::InvalidFormat(
            "Invalid upload filename: contains NUL byte".into(),
        ));
    }
    let basename = raw.rsplit(['/', '\\']).next().unwrap_or(raw);
    let clean: String = basename.chars().filter(|c| !c.is_control()).collect();
    let trimmed = clean.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return Ok(None);
    }
    if trimmed.len() > MAX_UPLOAD_FILENAME_BYTES {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Upload filename exceeds maximum length ({MAX_UPLOAD_FILENAME_BYTES} bytes)"
        )));
    }
    Ok(Some(trimmed.to_string()))
}

/// Validate a client-supplied `demo_id` before lookup so oversize or control-character strings
/// are never echoed verbatim into errors or `universal-demo://` source labels.
fn validate_demo_id(raw: &str) -> Result<&str, UniversalImportError> {
    if raw.len() > MAX_DEMO_ID_BYTES || raw.chars().any(char::is_control) {
        return Err(UniversalImportError::UnknownDemo(
            crate::api_helpers::truncate_error_value(raw, MAX_DEMO_ID_BYTES),
        ));
    }
    Ok(raw)
}

/// Strip control characters and bound user-supplied `dataset_name` metadata.
fn sanitize_dataset_name(raw: Option<&str>) -> Option<String> {
    let raw = raw?;
    let clean: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_DATASET_NAME_CHARS)
        .collect();
    let trimmed = clean.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

#[cfg(test)]
fn decode_base64_payload(raw: &str) -> Result<Vec<u8>, UniversalImportError> {
    decode_base64_payload_bounded(raw, MAX_UPLOAD_BYTES)
}

/// Strictly decode standard or URL-safe base64 while enforcing `max_decoded_bytes` during
/// decoding so oversize uploads fail before allocating past the cap.
fn decode_base64_payload_bounded(
    raw: &str,
    max_decoded_bytes: usize,
) -> Result<Vec<u8>, UniversalImportError> {
    let trimmed = raw.trim();
    let b64 = match trimmed.split_once(";base64,") {
        Some((_, rest)) => rest,
        None => trimmed,
    };
    if b64.trim().is_empty() {
        return Err(UniversalImportError::InvalidFormat(
            "Invalid base64: empty payload".into(),
        ));
    }
    let estimated = (b64.len() / 4).saturating_mul(3).saturating_add(3);
    let mut out = Vec::with_capacity(estimated.min(max_decoded_bytes));
    let mut buf = 0u32;
    let mut bits = 0u8;
    let mut padding = 0usize;
    for b in b64.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if b == b'=' {
            padding += 1;
            if padding > 2 {
                return Err(UniversalImportError::InvalidFormat(
                    "Invalid base64: more than two '=' padding characters".into(),
                ));
            }
            continue;
        }
        if padding > 0 {
            return Err(UniversalImportError::InvalidFormat(
                "Invalid base64: '=' padding is only allowed at the end".into(),
            ));
        }
        let val: u32 = match b {
            b'A'..=b'Z' => (b - b'A') as u32,
            b'a'..=b'z' => (b - b'a' + 26) as u32,
            b'0'..=b'9' => (b - b'0' + 52) as u32,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => {
                return Err(UniversalImportError::InvalidFormat(format!(
                    "Invalid base64 byte: 0x{b:02x}"
                )));
            }
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            if out.len() >= max_decoded_bytes {
                return Err(UniversalImportError::InvalidFormat(format!(
                    "Uploaded file exceeds maximum allowed size of {max_decoded_bytes} bytes; uploads are limited to {max_decoded_bytes} bytes. Enter the file path instead."
                )));
            }
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    // Validate RFC 4648 padding/sextet alignment:
    // - 0 pad chars: leftover 6 bits means a truncated single sextet.
    // - 1 pad char ('='): must leave exactly 2 bits (3 sextets = 18 bits -> 2 bytes + 2).
    // - 2 pad chars ('=='): must leave exactly 4 bits (2 sextets = 12 bits -> 1 byte + 4).
    if (padding == 0 && bits == 6)
        || (padding == 1 && bits != 2)
        || (padding == 2 && bits != 4)
    {
        return Err(UniversalImportError::InvalidFormat(if padding == 0 {
            "Invalid base64: truncated input".into()
        } else {
            "Invalid base64: invalid padding".into()
        }));
    }
    if out.is_empty() {
        return Err(UniversalImportError::InvalidFormat(
            "Invalid base64: empty payload".into(),
        ));
    }
    Ok(out)
}

fn check_upload_size(len: usize) -> Result<(), UniversalImportError> {
    if len > MAX_UPLOAD_BYTES {
        return Err(UniversalImportError::InvalidFormat(format!(
            "Uploaded file is {len} bytes; uploads are limited to {MAX_UPLOAD_BYTES} bytes. Enter the file path instead."
        )));
    }
    Ok(())
}

fn resolve_raw_dataset(
    demo_id: Option<&str>,
    path: Option<&str>,
    filename: Option<&str>,
    content_text: Option<&str>,
    content_base64: Option<&str>,
    max_cells: Option<usize>,
) -> Result<(ParsedRawDataset, String), UniversalImportError> {
    let allowed_roots = crate::security::allowed_data_roots(None, true);
    resolve_raw_dataset_with_roots(
        demo_id,
        path,
        filename,
        content_text,
        content_base64,
        max_cells,
        &allowed_roots,
    )
}

fn parse_validated_path(
    canonical: &Path,
    max_cells: Option<usize>,
    allowed_roots: &[PathBuf],
) -> Result<(ParsedRawDataset, String), UniversalImportError> {
    // Sibling files (RAMSES hydro table) get the same confinement, file-type and size checks.
    let raw = parse_dataset_path_with_options(canonical, max_cells, &|sib: &Path| {
        let sib_str = sib.to_str().ok_or_else(|| {
            UniversalImportError::InvalidFormat(format!(
                "Snapshot sibling '{}' has a non-UTF-8 path",
                sanitized_file_label(sib)
            ))
        })?;
        validate_import_path_with_roots(sib_str, allowed_roots)
    })?;
    Ok((raw, sanitized_file_label(canonical)))
}

fn resolve_raw_dataset_with_roots(
    demo_id: Option<&str>,
    path: Option<&str>,
    filename: Option<&str>,
    content_text: Option<&str>,
    content_base64: Option<&str>,
    max_cells: Option<usize>,
    allowed_roots: &[PathBuf],
) -> Result<(ParsedRawDataset, String), UniversalImportError> {
    if let Some(demo) = demo_id.map(str::trim).filter(|s| !s.is_empty()) {
        let demo = validate_demo_id(demo)?;
        let raw = load_demo_raw_dataset(demo)?;
        return Ok((raw, format!("universal-demo://{demo}")));
    }
    if let Some(b64) = content_base64.map(str::trim).filter(|s| !s.is_empty()) {
        let bytes = decode_base64_payload_bounded(b64, MAX_UPLOAD_BYTES)?;
        check_upload_size(bytes.len())?;
        let fname = sanitize_upload_filename(filename)?;
        let raw = parse_dataset_bytes(&bytes, fname.as_deref())?;
        return Ok((
            raw,
            format!(
                "universal-upload://{}",
                fname.as_deref().unwrap_or("binary-upload")
            ),
        ));
    }
    if let Some(text) = content_text.filter(|s| !s.trim().is_empty()) {
        check_upload_size(text.len())?;
        let fname = sanitize_upload_filename(filename)?;
        let raw = parse_dataset_bytes(text.as_bytes(), fname.as_deref())?;
        return Ok((
            raw,
            format!(
                "universal-upload://{}",
                fname.as_deref().unwrap_or("text-upload")
            ),
        ));
    }
    if let Some(p) = path.map(str::trim).filter(|s| !s.is_empty()) {
        let canonical = validate_import_path_with_roots(p, allowed_roots)?;
        return parse_validated_path(&canonical, max_cells, allowed_roots);
    }
    Err(UniversalImportError::InvalidFormat(
        "Provide one of demo_id, path, content_text, or content_base64".into(),
    ))
}

fn import_error_status(err: &UniversalImportError) -> StatusCode {
    match err {
        UniversalImportError::InvalidFormat(_)
        | UniversalImportError::MissingMapping(_)
        | UniversalImportError::UnknownDemo(_)
        | UniversalImportError::EmptyDataset => StatusCode::BAD_REQUEST,
        UniversalImportError::Cancelled => StatusCode::REQUEST_TIMEOUT,
        UniversalImportError::Io(io_err) => match io_err.kind() {
            std::io::ErrorKind::NotFound
            | std::io::ErrorKind::PermissionDenied
            | std::io::ErrorKind::InvalidData
            | std::io::ErrorKind::InvalidInput
            | std::io::ErrorKind::UnexpectedEof => StatusCode::BAD_REQUEST,
            _ => StatusCode::INTERNAL_SERVER_ERROR,
        },
    }
}

/// `GET /api/import/formats`
pub async fn import_formats_handler() -> Response {
    static CACHED: std::sync::OnceLock<crate::StaticJsonResponse> = std::sync::OnceLock::new();
    let static_resp =
        CACHED.get_or_init(|| crate::StaticJsonResponse::from_serializable(&import_formats_catalog()));
    static_resp.to_json_response()
}

/// `POST /api/import/inspect`
pub async fn import_inspect_handler(Json(req): Json<ImportInspectRequest>) -> Response {
    let Ok(permit) = import_semaphore().acquire_owned().await else {
        return busy_response();
    };
    let cancelled = Arc::new(AtomicBool::new(false));
    let _cancel_guard = CancelOnDrop(Arc::clone(&cancelled));
    let res = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let (raw, _src) = resolve_raw_dataset(
            req.demo_id.as_deref(),
            req.path.as_deref(),
            req.filename.as_deref(),
            req.content_text.as_deref(),
            req.content_base64.as_deref(),
            req.max_cells,
        )?;
        bail_if_cancelled(&cancelled)?;
        inspect_parsed_dataset(&raw, req.mapping_override.as_ref(), req.units_override.as_ref())
    })
    .await;

    match res {
        Ok(Ok(report)) => Json(report).into_response(),
        Ok(Err(err)) => (
            import_error_status(&err),
            Json(serde_json::json!({ "error": err.to_string() })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Import inspect task failed: {err}") })),
        )
            .into_response(),
    }
}

/// `POST /api/import/load`
pub async fn import_load_handler(
    State(state): State<AppState>,
    Json(req): Json<ImportLoadRequest>,
) -> Response {
    let Ok(permit) = import_semaphore().acquire_owned().await else {
        return busy_response();
    };
    let cancelled = Arc::new(AtomicBool::new(false));
    let _cancel_guard = CancelOnDrop(Arc::clone(&cancelled));
    let res = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        load_blocking(&state, req, &cancelled)
    })
    .await;

    match res {
        Ok(Ok(payload)) => Json(payload).into_response(),
        Ok(Err(err)) => (
            import_error_status(&err),
            Json(serde_json::json!({ "error": err.to_string() })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Import load task failed: {err}") })),
        )
            .into_response(),
    }
}

fn busy_response() -> Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(serde_json::json!({ "error": "Importer is shutting down" })),
    )
        .into_response()
}

/// Parse, convert and install a snapshot. Refuses to load placeholder density/temperature, and
/// skips the swap if the client disconnected while parsing or building the KD-tree.
fn load_blocking(
    state: &AppState,
    req: ImportLoadRequest,
    cancelled: &AtomicBool,
) -> Result<ImportLoadResponse, UniversalImportError> {
    let is_direct_path_only = req.demo_id.as_deref().map(str::trim).is_none_or(str::is_empty)
        && req.content_base64.as_deref().map(str::trim).is_none_or(str::is_empty)
        && req.content_text.as_deref().map(str::trim).is_none_or(str::is_empty);

    let finalize_raw_load =
        |raw: ParsedRawDataset,
         source: String,
         mapping_opt: Option<SchemaMapping>,
         units_opt: Option<&UnitConversionSpec>,
         dataset_name_opt: Option<&str>|
         -> Result<(GasSnapshot, ImportDiagnostics, String), UniversalImportError> {
            let mapping = mapping_opt.unwrap_or_else(|| {
                let col_names: Vec<String> = raw.columns.keys().cloned().collect();
                suggest_schema_mapping(&col_names)
            });
            check_required_mapping_for_load(&raw, &mapping)?;
            let units = resolve_units_for_mapping(&raw, &mapping, units_opt);
            let (mut snap, mut diag) =
                convert_to_gas_snapshot(&raw, &mapping, &units, dataset_name_opt)?;
            diag.warnings
                .extend(ignored_units_override_warning(&raw, units_opt));
            // Tabular catalogs (ECSV, CSV/TSV/IPAC) supply explicit physical/catalog
            // temperatures and must not be overwritten by AREPO sub-grid eEOS clamping.
            if matches!(
                raw.detection.format,
                DatasetFormat::AstropyEcsv | DatasetFormat::TabularCsvTsv | DatasetFormat::Unknown
            ) {
                let why = "the temperatures of an imported table are used as given";
                snap.meta.sf_gas = Some(cgs_core::SfGasRecord::as_given(why));
            }
            Ok((snap, diag, source))
        };

    let dataset_name = sanitize_dataset_name(req.dataset_name.as_deref());
    let (mut snapshot, diagnostics, source) = if is_direct_path_only {
        if let Some(p) = req.path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let allowed_roots = crate::security::allowed_data_roots(None, true);
            let canonical = validate_import_path_with_roots(p, &allowed_roots)?;
            if is_native_snapshot_path(&canonical)
                && req.mapping.as_ref().is_none_or(is_default_native_mapping)
            {
                let (snap, mut diag) = load_native_snapshot_direct(
                    &canonical,
                    req.max_cells,
                    dataset_name.as_deref(),
                )?;
                if let Some(u) = req.units.as_ref() {
                    let identity = cgs_core::universal_import::UnitConversionSpec::from_preset(
                        cgs_core::universal_import::UnitPreset::AstroKpcMsunKms,
                    );
                    if u.length_unit != identity.length_unit
                        || u.density_unit != identity.density_unit
                        || u.thermal_unit != identity.thermal_unit
                        || u.metallicity_unit != identity.metallicity_unit
                        || u.comoving_a_scaling
                        || u.little_h_scaling
                    {
                        diag.warnings.push(
                            "Unit overrides ignored: native snapshots are already loaded in physical units."
                                .into(),
                        );
                    }
                }
                (snap, diag, sanitized_file_label(&canonical))
            } else {
                let (raw, source) = parse_validated_path(&canonical, req.max_cells, &allowed_roots)?;
                finalize_raw_load(
                    raw,
                    source,
                    req.mapping,
                    req.units.as_ref(),
                    dataset_name.as_deref(),
                )?
            }
        } else {
            return Err(UniversalImportError::InvalidFormat(
                "Provide one of demo_id, path, content_text, or content_base64".into(),
            ));
        }
    } else {
        let (raw, source) = resolve_raw_dataset(
            req.demo_id.as_deref(),
            req.path.as_deref(),
            req.filename.as_deref(),
            req.content_text.as_deref(),
            req.content_base64.as_deref(),
            req.max_cells,
        )?;
        finalize_raw_load(
            raw,
            source,
            req.mapping,
            req.units.as_ref(),
            dataset_name.as_deref(),
        )?
    };
    apply_eeos_unless_grid_code(&mut snapshot);
    // the demo files carry the format of the code they imitate: only the name can say what they are
    if source.starts_with("universal-demo://") {
        snapshot.meta.name = format!("{}{}", crate::api_helpers::DEMO_NAME, snapshot.meta.name);
    }

    bail_if_cancelled(cancelled)?;
    let index = cgs_core::raycast::SpatialIndex::build(&snapshot);
    // Same steps as `star_hsml.publish` (drop a deferred-stars entry from an earlier HDF5 open,
    // under the fill lock), with the KD-tree built outside the lock and a last cancel check after
    // taking it: the server must not change snapshots behind a closed UI.
    let open_resp = {
        let _no_fills = state.star_hsml.hold_fills();
        bail_if_cancelled(cancelled)?;
        state.star_hsml.set(None);
        let resp = state.install_indexed_snapshot(snapshot, index, source.clone());
        // maps and rays of a capped import say that it was subsampled, as after `/api/simulation/open`
        state.note_load_sampling(&resp.source, resp.meta.num_cells, diagnostics.load_stats.as_ref());
        resp
    };
    let snapshot_version = state.current_snapshot_version();

    Ok(ImportLoadResponse {
        status: "ok".into(),
        source,
        snapshot_version,
        kdtree_build_ms: open_resp.kdtree_build_ms,
        inferred_scale: diagnostics.inferred_scale.clone(),
        meta: open_resp.meta,
        diagnostics,
    })
}

/// Optional JSON request payload for `POST /api/import/columnar/export`.
#[derive(Debug, Clone, Deserialize, Default)]
pub struct ColumnarExportRequest {
    #[serde(default)]
    pub max_rows: Option<usize>,
    #[serde(default)]
    pub batch_rows: Option<usize>,
    #[serde(default)]
    pub include_stars: Option<bool>,
    #[serde(default)]
    pub dataset_name: Option<String>,
    /// Explicit opt-in to synthesize a 512-cell `demo-cgm` snapshot when no snapshot is loaded.
    /// Defaults to `false` so unloaded sessions return `409 Conflict` rather than silently
    /// exporting synthetic data.
    #[serde(default)]
    pub demo: bool,
}

/// Optional JSON wrapper accepted by `POST /api/import/columnar/inspect` in addition to raw binary.
#[derive(Debug, Clone, Deserialize, Default)]
pub struct ColumnarInspectJsonRequest {
    #[serde(default)]
    pub content_base64: Option<String>,
    #[serde(default)]
    pub sample_rows: Option<usize>,
}

/// `POST /api/import/columnar/export`
///
/// Exports the active loaded snapshot (or a small demo sample when the body says `"demo": true`)
/// as a compact, 8-byte-aligned `CGSARROW` Arrow-IPC-framed binary columnar stream with
/// `X-CGS-Columnar-Rows` and `X-CGS-Columnar-Cols` response headers.
pub async fn columnar_export_handler(
    State(state): State<AppState>,
    body: Bytes,
) -> Response {
    let req: ColumnarExportRequest = if body.is_empty() {
        ColumnarExportRequest::default()
    } else {
        match serde_json::from_slice(&body) {
            Ok(parsed) => parsed,
            Err(err) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": format!("Invalid columnar export JSON: {err}") })),
                )
                    .into_response();
            }
        }
    };

    let loaded_opt = match state.loaded.read() {
        Ok(g) => g.clone(),
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "Snapshot state lock poisoned" })),
            )
                .into_response();
        }
    };
    if loaded_opt.is_none() && !req.demo {
        return crate::NoData::Snapshot.into_response();
    }
    let res = tokio::task::spawn_blocking(move || {
        let fallback_snap;
        let snap: &GasSnapshot = if let Some(loaded) = &loaded_opt {
            &loaded.snapshot
        } else {
            fallback_snap = GasSnapshot::load_preset("demo-cgm", Some(512))
                .ok_or_else(|| "failed to synthesize demo snapshot".to_string())?;
            &fallback_snap
        };

        let max_rows = req.max_rows.map(|r| r.clamp(1, 500_000));
        let batch_rows = req.batch_rows.map(|r| r.clamp(1, 250_000));
        let include_stars = req.include_stars.unwrap_or(false);

        let mut table = columnar_from_gas_snapshot(snap, max_rows, batch_rows, include_stars);
        if let Some(name) = sanitize_dataset_name(req.dataset_name.as_deref()) {
            table.schema.metadata.insert("dataset_name".into(), name);
        }
        let row_count = table.total_rows();
        let col_count = table.num_cols();
        let batch_count = table.batches.len();
        let safe_raw: String = table
            .schema
            .metadata
            .get("dataset_name")
            .cloned()
            .unwrap_or_else(|| "cgs_catalog".into())
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .take(128)
            .collect();
        let safe_trimmed = safe_raw.trim_matches('_');
        let safe_name = if safe_trimmed.is_empty() {
            "cgs_catalog".to_string()
        } else {
            safe_trimmed.to_string()
        };
        let safe_name = match crate::api_helpers::demo_prefix(snap) {
            p if safe_name.starts_with(p) => safe_name,
            p => format!("{p}{safe_name}"),
        };
        let encoded = encode_columnar_stream(&table).map_err(|e| e.to_string())?;
        Ok::<_, String>((encoded, row_count, col_count, batch_count, safe_name))
    })
    .await;

    match res {
        Ok(Ok((bytes, rows, cols, batches, safe_name))) => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/vnd.apache.arrow.stream"),
            );
            if let Ok(v) = HeaderValue::from_str(&rows.to_string()) {
                headers.insert("x-cgs-columnar-rows", v);
            }
            if let Ok(v) = HeaderValue::from_str(&cols.to_string()) {
                headers.insert("x-cgs-columnar-cols", v);
            }
            if let Ok(v) = HeaderValue::from_str(&batches.to_string()) {
                headers.insert("x-cgs-columnar-batches", v);
            }
            if let Ok(v) = HeaderValue::from_str(&format!("attachment; filename=\"{safe_name}.arrow\"")) {
                headers.insert(header::CONTENT_DISPOSITION, v);
            }
            (StatusCode::OK, headers, bytes).into_response()
        }
        Ok(Err(err)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Columnar export failed: {err}") })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Columnar export task failed: {err}") })),
        )
            .into_response(),
    }
}

/// `POST /api/import/columnar/inspect`
///
/// Accepts either raw `CGSARROW` binary bytes (`application/vnd.apache.arrow.stream` /
/// `application/octet-stream`) or JSON `{ "content_base64": "...", "sample_rows": 8 }`,
/// returning schema metadata, row count, CSV compression ratio, and sample rows.
pub async fn columnar_inspect_handler(headers: HeaderMap, body: Bytes) -> Response {
    if body.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Empty columnar payload" })),
        )
            .into_response();
    }

    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    let (raw_bytes, sample_limit) =
        if !is_columnar_ipc_bytes(&body) && content_type.contains("application/json") {
            let parsed: ColumnarInspectJsonRequest = match serde_json::from_slice(&body) {
                Ok(v) => v,
                Err(err) => {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({ "error": format!("Invalid JSON body: {err}") })),
                    )
                        .into_response();
                }
            };
            let b64 = match parsed.content_base64.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(s) => s,
                None => {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({ "error": "Provide raw CGSARROW binary bytes or JSON content_base64" })),
                    )
                        .into_response();
                }
            };
            let decoded = match decode_base64_payload_bounded(b64, MAX_UPLOAD_BYTES) {
                Ok(v) => v,
                Err(err) => {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({ "error": err.to_string() })),
                    )
                        .into_response();
                }
            };
            (Bytes::from(decoded), parsed.sample_rows.unwrap_or(8))
        } else {
            (body, 8)
        };

    let res = tokio::task::spawn_blocking(move || inspect_columnar_bytes(&raw_bytes, sample_limit))
        .await;

    match res {
        Ok(Ok(report)) => Json(report).into_response(),
        Ok(Err(err)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err.to_string() })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Columnar inspect task failed: {err}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn assert_json_all_finite(val: &serde_json::Value, path: &str) {
        match val {
            serde_json::Value::Number(n) => {
                if let Some(f) = n.as_f64() {
                    assert!(f.is_finite(), "Non-finite number at {path}: {f}");
                }
            }
            serde_json::Value::String(s) => {
                assert!(
                    s != "NaN" && s != "Infinity" && s != "-Infinity",
                    "Non-finite string at {path}: {s}"
                );
            }
            serde_json::Value::Array(arr) => {
                for (i, item) in arr.iter().enumerate() {
                    assert_json_all_finite(item, &format!("{path}[{i}]"));
                }
            }
            serde_json::Value::Object(map) => {
                for (k, v) in map {
                    assert_json_all_finite(v, &format!("{path}.{k}"));
                }
            }
            _ => {}
        }
    }

    #[tokio::test]
    async fn test_universal_import_endpoints_and_live_session_load() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w50b-universal-import-test"),
        );
        let app = build_router(state.clone());

        // 1. GET /api/import/formats
        let req_fmt = Request::builder()
            .method("GET")
            .uri("/api/import/formats")
            .body(Body::empty())
            .unwrap();
        let resp_fmt = app.clone().oneshot(req_fmt).await.unwrap();
        assert_eq!(resp_fmt.status(), StatusCode::OK);
        let body_fmt = resp_fmt.into_body().collect().await.unwrap().to_bytes();
        let json_fmt: serde_json::Value = serde_json::from_slice(&body_fmt).unwrap();
        assert_json_all_finite(&json_fmt, "formats");
        assert!(json_fmt["supported_formats"].as_array().unwrap().len() >= 7);
        assert_eq!(json_fmt["demo_fixtures"].as_array().unwrap().len(), 6);

        // 2. POST /api/import/inspect across SWIFT, RAMSES, and Tipsy demos
        for demo_id in ["swift_eagle", "ramses_disk", "tipsy_changa", "enzo_filament", "gadget4_arepo", "astropy_ecsv"] {
            let req_insp = Request::builder()
                .method("POST")
                .uri("/api/import/inspect")
                .header("content-type", "application/json")
                .body(Body::from(format!(r#"{{"demo_id":"{demo_id}"}}"#)))
                .unwrap();
            let resp_insp = app.clone().oneshot(req_insp).await.unwrap();
            assert_eq!(resp_insp.status(), StatusCode::OK, "inspect failed for {demo_id}");
            let body_insp = resp_insp.into_body().collect().await.unwrap().to_bytes();
            let json_insp: serde_json::Value = serde_json::from_slice(&body_insp).unwrap();
            assert_json_all_finite(&json_insp, &format!("inspect.{demo_id}"));
            assert!(json_insp["row_count"].as_u64().unwrap() >= 1_000);
            assert!(!json_insp["discovered_columns"].as_array().unwrap().is_empty());
            assert!(!json_insp["diagnostics"]["log_nh_hist"]["counts"]
                .as_array()
                .unwrap()
                .is_empty());
        }

        // 3. POST /api/import/load installs snapshot live into AppState + supports immediate raycast!
        let v_before = state.current_snapshot_version();
        let req_load = Request::builder()
            .method("POST")
            .uri("/api/import/load")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"demo_id":"swift_eagle"}"#))
            .unwrap();
        let resp_load = app.clone().oneshot(req_load).await.unwrap();
        assert_eq!(resp_load.status(), StatusCode::OK);
        let body_load = resp_load.into_body().collect().await.unwrap().to_bytes();
        let json_load: serde_json::Value = serde_json::from_slice(&body_load).unwrap();
        assert_json_all_finite(&json_load, "load.swift_eagle");
        assert_eq!(json_load["status"].as_str(), Some("ok"));
        assert!(json_load["snapshot_version"].as_u64().unwrap() > v_before);
        assert!(state.loaded.read().unwrap().is_some());

        // 4. Verify uploaded CSV text works end-to-end through /api/import/inspect and /api/import/load
        let csv_payload = serde_json::json!({
            "filename": "custom_clouds.csv",
            "content_text": "x,y,z,vx,vy,vz,n_H,T_K,mass,Z\n-15,10,-5,40,-20,10,0.02,15000,1e5,0.6\n20,-12,8,-35,25,-5,0.004,450000,5e5,0.2\n"
        });
        let req_csv = Request::builder()
            .method("POST")
            .uri("/api/import/load")
            .header("content-type", "application/json")
            .body(Body::from(csv_payload.to_string()))
            .unwrap();
        let resp_csv = app.oneshot(req_csv).await.unwrap();
        assert_eq!(resp_csv.status(), StatusCode::OK);
        let body_csv = resp_csv.into_body().collect().await.unwrap().to_bytes();
        let json_csv: serde_json::Value = serde_json::from_slice(&body_csv).unwrap();
        assert_json_all_finite(&json_csv, "load.custom_csv");
        assert_eq!(json_csv["diagnostics"]["num_gas_cells"].as_u64(), Some(2));
        let guard = state.loaded.read().unwrap();
        let loaded_csv = &guard.as_ref().unwrap().snapshot;
        assert_eq!(loaded_csv.z_kpc.as_slice(), &[-5.0_f32, 8.0_f32]);
        assert!((loaded_csv.metallicity_zsun[0] - 0.6_f32).abs() < 1e-6);
        assert!((loaded_csv.metallicity_zsun[1] - 0.2_f32).abs() < 1e-6);
    }

    #[tokio::test]
    async fn test_columnar_export_and_inspect_roundtrip() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w58c-columnar-ipc-test"),
        );
        let snap = cgs_core::GasSnapshot::load_preset("demo-cgm", Some(512)).unwrap();
        state.load_snapshot_blocking(snap, "demo-cgm".into());
        let app = build_router(state);

        // 1. Export active snapshot as binary CGSARROW stream
        let req_exp = Request::builder()
            .method("POST")
            .uri("/api/import/columnar/export")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"max_rows":256,"batch_rows":128}"#))
            .unwrap();
        let resp_exp = app.clone().oneshot(req_exp).await.unwrap();
        assert_eq!(resp_exp.status(), StatusCode::OK);
        assert_eq!(
            resp_exp
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok()),
            Some("application/vnd.apache.arrow.stream")
        );
        assert_eq!(
            resp_exp
                .headers()
                .get("x-cgs-columnar-rows")
                .and_then(|v| v.to_str().ok()),
            Some("256")
        );
        let cols_hdr: usize = resp_exp
            .headers()
            .get("x-cgs-columnar-cols")
            .and_then(|v| v.to_str().ok())
            .unwrap()
            .parse()
            .unwrap();
        assert!(cols_hdr >= 14);
        let arrow_bytes = resp_exp.into_body().collect().await.unwrap().to_bytes();
        assert!(arrow_bytes.starts_with(b"CGSARROW"));

        // 2. Inspect binary payload directly via POST /api/import/columnar/inspect
        let req_insp = Request::builder()
            .method("POST")
            .uri("/api/import/columnar/inspect")
            .header("content-type", "application/vnd.apache.arrow.stream")
            .body(Body::from(arrow_bytes.clone()))
            .unwrap();
        let resp_insp = app.clone().oneshot(req_insp).await.unwrap();
        assert_eq!(resp_insp.status(), StatusCode::OK);
        let body_insp = resp_insp.into_body().collect().await.unwrap().to_bytes();
        let json_insp: serde_json::Value = serde_json::from_slice(&body_insp).unwrap();
        assert_json_all_finite(&json_insp, "columnar.inspect");
        assert_eq!(json_insp["row_count"].as_u64(), Some(256));
        assert_eq!(json_insp["col_count"].as_u64(), Some(cols_hdr as u64));
        assert_eq!(json_insp["batch_count"].as_u64(), Some(2));
        assert!(json_insp["compression_ratio_vs_csv"].as_f64().unwrap() > 1.2);
        assert_eq!(json_insp["sample_rows"].as_array().unwrap().len(), 8);

        // 3. Reject malformed binary payload cleanly with 400
        let req_bad = Request::builder()
            .method("POST")
            .uri("/api/import/columnar/inspect")
            .header("content-type", "application/octet-stream")
            .body(Body::from(&b"NOT_ARROW_STREAM"[..]))
            .unwrap();
        let resp_bad = app.oneshot(req_bad).await.unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_universal_import_load_skips_eeos_for_amr_demos() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-issue343-amr-eeos-test"),
        );
        let app = build_router(state.clone());

        for demo_id in ["ramses_disk", "enzo_filament"] {
            let req = Request::builder()
                .method("POST")
                .uri("/api/import/load")
                .header("content-type", "application/json")
                .body(Body::from(format!(r#"{{"demo_id":"{demo_id}"}}"#)))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "load failed for {demo_id}");
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(
                json["meta"]["eeos_reconstructed_cells"].as_u64(),
                Some(0),
                "{demo_id} AMR demo must not apply eEOS clamp"
            );
            assert_eq!(
                json["meta"]["eeos_cold_fraction"].as_f64(),
                Some(0.0),
                "{demo_id} AMR demo must have zero eEOS cold fraction"
            );
        }
    }

    #[tokio::test]
    async fn test_universal_import_path_validation_and_redaction() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            std::env::temp_dir().join("cgs-w57-import-path-test"),
        );
        let app = build_router(state);

        // 1. Reject '..' traversal
        let resp_trav = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/import/inspect")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"path":"../etc/passwd.csv"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_trav.status(), StatusCode::BAD_REQUEST);

        // 2. Reject NUL byte
        let resp_nul = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/import/inspect")
                    .header("content-type", "application/json")
                    .body(Body::from("{\"path\":\"/tmp/bad\\u0000file.csv\"}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_nul.status(), StatusCode::BAD_REQUEST);

        // 3. Reject unsupported extension and redact full host path
        let tmp_dir = std::env::temp_dir().join("cgs-w57-import-secret-dir");
        let _ = std::fs::create_dir_all(&tmp_dir);
        let bad_ext_file = tmp_dir.join("probe.secret");
        std::fs::write(&bad_ext_file, "hello").unwrap();
        let body = serde_json::json!({ "path": bad_ext_file.to_string_lossy() });
        let resp_ext = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/import/inspect")
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ext.status(), StatusCode::BAD_REQUEST);
        let err_txt = String::from_utf8(
            resp_ext.into_body().collect().await.unwrap().to_bytes().to_vec(),
        )
        .unwrap();
        assert!(
            !err_txt.contains("cgs-w57-import-secret-dir"),
            "error must not leak host directory path: {err_txt}"
        );

        // 4. Reject non-regular file (directory) and redact host path
        let dir_body = serde_json::json!({ "path": tmp_dir.to_string_lossy() });
        let resp_dir = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/import/inspect")
                    .header("content-type", "application/json")
                    .body(Body::from(dir_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_dir.status(), StatusCode::BAD_REQUEST);

        // 5. Reject missing path and redact host directory prefix
        let missing = tmp_dir.join("missing_snap.csv");
        let miss_body = serde_json::json!({ "path": missing.to_string_lossy() });
        let resp_miss = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/import/inspect")
                    .header("content-type", "application/json")
                    .body(Body::from(miss_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_miss.status(), StatusCode::BAD_REQUEST);
        let miss_txt = String::from_utf8(
            resp_miss.into_body().collect().await.unwrap().to_bytes().to_vec(),
        )
        .unwrap();
        assert!(
            !miss_txt.contains("cgs-w57-import-secret-dir"),
            "missing file error must not leak parent directory: {miss_txt}"
        );
        assert!(miss_txt.contains("missing_snap.csv"));

        // 6. Accept advertised extensionless Enzo parameter files (RD00XX / DD00XX), reject arbitrary extensionless files
        let enzo_rd = tmp_dir.join("RD0042");
        let enzo_dd = tmp_dir.join("DD0046");
        let plain_no_ext = tmp_dir.join("README");
        std::fs::write(&enzo_rd, "InitialTime = 1.0\n").unwrap();
        std::fs::write(&enzo_dd, "InitialTime = 2.0\n").unwrap();
        std::fs::write(&plain_no_ext, "not an enzo file\n").unwrap();
        assert!(
            super::validate_import_path(&enzo_rd.to_string_lossy()).is_ok(),
            "RD0042 Enzo parameter file must be accepted"
        );
        assert!(
            super::validate_import_path(&enzo_dd.to_string_lossy()).is_ok(),
            "DD0046 Enzo parameter file must be accepted"
        );
        assert!(
            super::validate_import_path(&plain_no_ext.to_string_lossy()).is_err(),
            "arbitrary extensionless file must be rejected"
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    async fn post_json(app: &axum::Router, uri: &str, body: String) -> (StatusCode, serde_json::Value) {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(uri)
                    .header("content-type", "application/json")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null))
    }

    fn big_csv(min_bytes: usize) -> String {
        let mut s = String::from("x,y,z,n_H,T_K\n");
        let mut i = 0u64;
        while s.len() < min_bytes {
            s.push_str(&format!("{},{},{},0.01,15000\n", i % 97, (i * 7) % 89, (i * 13) % 83));
            i += 1;
        }
        s
    }

    #[tokio::test]
    async fn test_import_body_limit_accepts_uploads_over_axum_default_and_rejects_over_cap() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-uimp-body-limit"),
        );
        let app = build_router(state);
        // 3 MB used to fail with axum's 2 MB default body limit.
        let body = serde_json::json!({ "filename": "big.csv", "content_text": big_csv(3 * 1024 * 1024) });
        let (st, json) = post_json(&app, "/api/import/inspect", body.to_string()).await;
        assert_eq!(st, StatusCode::OK, "{json}");
        assert!(json["row_count"].as_u64().unwrap() > 100_000);

        let over = "a".repeat(super::MAX_IMPORT_BODY_BYTES + 1);
        let body = format!(r#"{{"filename":"x.csv","content_text":"{over}"}}"#);
        let (st, _) = post_json(&app, "/api/import/inspect", body).await;
        assert_eq!(st, StatusCode::PAYLOAD_TOO_LARGE);
    }

    #[test]
    fn test_upload_size_cap_and_strict_base64() {
        assert!(super::check_upload_size(super::MAX_UPLOAD_BYTES).is_ok());
        let err = super::check_upload_size(super::MAX_UPLOAD_BYTES + 1).unwrap_err();
        assert!(err.to_string().contains("Enter the file path instead"));
        // A TSV at the upload cap must still fit the body limit once JSON-escaped (~1.5x).
        let tsv = "1\t2\t3\n".repeat(super::MAX_UPLOAD_BYTES / 6);
        let body = serde_json::json!({ "filename": "t.tsv", "content_text": tsv }).to_string();
        assert!(body.len() > super::MAX_UPLOAD_BYTES / 3 * 4, "escaping must exceed the base64 size");
        assert!(body.len() <= super::MAX_IMPORT_BODY_BYTES, "{} bytes", body.len());

        assert_eq!(super::decode_base64_payload("aGVsbG8=").unwrap(), b"hello");
        assert_eq!(super::decode_base64_payload("aGVsbG8").unwrap(), b"hello");
        assert_eq!(super::decode_base64_payload("data:text/csv;base64,aGk=").unwrap(), b"hi");
        assert!(super::decode_base64_payload("aGV=sbG8").is_err(), "'=' mid-string");
        assert!(super::decode_base64_payload("aGk===").is_err(), "three pad chars");
        assert!(super::decode_base64_payload("aGVsb").is_err(), "truncated sextet");
        assert!(super::decode_base64_payload("aGk*").is_err());
    }

    fn encode_test_base64(bytes: &[u8]) -> String {
        const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::new();
        for chunk in bytes.chunks(3) {
            let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
            let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
            for k in 0..4 {
                if k <= chunk.len() {
                    out.push(T[((n >> (18 - 6 * k)) & 63) as usize] as char);
                } else {
                    out.push('=');
                }
            }
        }
        out
    }

    #[tokio::test]
    async fn test_base64_upload_inspect_and_load_and_required_mapping() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-uimp-b64"),
        );
        let app = build_router(state.clone());
        let csv = "x,y,z,n_H,T_K\n1,2,3,0.01,15000\n4,5,6,0.02,450000\n";
        let b64 = encode_test_base64(csv.as_bytes());
        let (st, json) = post_json(
            &app,
            "/api/import/inspect",
            serde_json::json!({ "filename": "c.csv", "content_base64": b64 }).to_string(),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{json}");
        assert_eq!(json["row_count"].as_u64(), Some(2));
        assert_eq!(json["units_locked"].as_bool(), Some(false));
        let mut mapping = json["suggested_mapping"].clone();

        // Load with density unmapped is refused and does not touch the active snapshot.
        mapping["density"] = serde_json::Value::Null;
        let v0 = state.current_snapshot_version();
        let (st, err) = post_json(
            &app,
            "/api/import/load",
            serde_json::json!({ "filename": "c.csv", "content_base64": b64, "mapping": mapping }).to_string(),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        assert!(err["error"].as_str().unwrap().contains("density"), "{err}");
        assert_eq!(state.current_snapshot_version(), v0);

        // Remapped mapping is carried through to load.
        mapping["density"] = serde_json::json!("n_H");
        let (st, json) = post_json(
            &app,
            "/api/import/load",
            serde_json::json!({ "filename": "c.csv", "content_base64": b64, "mapping": mapping }).to_string(),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{json}");
        assert_eq!(json["diagnostics"]["num_gas_cells"].as_u64(), Some(2));
        assert!(state.current_snapshot_version() > v0);
    }

    #[tokio::test]
    async fn test_native_path_reports_units_locked_and_ignores_override() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-uimp-native"),
        );
        let app = build_router(state);
        let dir = std::env::temp_dir().join(format!("cgs-uimp-native-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("demo.cgs-snap");
        let snap = cgs_core::GasSnapshot::load_preset("demo-cgm", Some(1024)).unwrap();
        std::fs::write(&path, snap.to_cgs1_bytes().unwrap()).unwrap();
        let p = path.to_string_lossy().to_string();

        let (st, base) = post_json(&app, "/api/import/inspect", serde_json::json!({ "path": p }).to_string()).await;
        assert_eq!(st, StatusCode::OK, "{base}");
        assert_eq!(base["units_locked"].as_bool(), Some(true));
        let gadget = cgs_core::universal_import::UnitConversionSpec::from_preset(
            cgs_core::universal_import::UnitPreset::Gadget4,
        );
        let (st, over) = post_json(
            &app,
            "/api/import/inspect",
            serde_json::json!({ "path": p, "units_override": gadget }).to_string(),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        for key in ["log_nh_hist", "log_temp_hist"] {
            assert_eq!(base["diagnostics"][key]["p50"], over["diagnostics"][key]["p50"], "{key}");
        }
        assert_eq!(base["diagnostics"]["total_gas_mass_msun"], over["diagnostics"]["total_gas_mass_msun"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn test_ramses_sibling_symlink_outside_roots_is_rejected() {
        let base = std::env::temp_dir().join(format!("cgs-uimp-sib-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let allowed = base.join("allowed");
        let outside = base.join("outside");
        std::fs::create_dir_all(&allowed).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let allowed = std::fs::canonicalize(&allowed).unwrap();
        let roots = vec![allowed.clone()];

        let fixture = String::from_utf8(
            cgs_core::universal_import::generate_demo_fixture_bytes("ramses_disk").unwrap().1,
        )
        .unwrap();
        let (info, table) = fixture.split_once("# HYDRO_TABLE").unwrap();
        let info_path = allowed.join("info_00001.txt");
        std::fs::write(&info_path, info).unwrap();
        std::fs::write(outside.join("secret.csv"), table.trim_start()).unwrap();
        std::os::unix::fs::symlink(outside.join("secret.csv"), allowed.join("hydro_cells.csv")).unwrap();

        let p = info_path.to_string_lossy().to_string();
        let err = super::resolve_raw_dataset_with_roots(None, Some(&p), None, None, None, None, &roots)
            .unwrap_err();
        assert!(err.to_string().contains("outside allowed data roots"), "{err}");

        // The same table as a regular file inside the roots is accepted.
        std::fs::remove_file(allowed.join("hydro_cells.csv")).unwrap();
        std::fs::write(allowed.join("hydro_cells.csv"), table.trim_start()).unwrap();
        let (raw, _) = super::resolve_raw_dataset_with_roots(None, Some(&p), None, None, None, None, &roots).unwrap();
        assert!(!raw.columns.is_empty());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn test_cancelled_load_does_not_swap_snapshot() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-uimp-cancel"),
        );
        let req = super::ImportLoadRequest {
            demo_id: Some("swift_eagle".into()),
            ..Default::default()
        };
        let v0 = state.current_snapshot_version();
        let cancelled = std::sync::atomic::AtomicBool::new(true);
        let err = super::load_blocking(&state, req.clone(), &cancelled).unwrap_err();
        assert!(matches!(err, cgs_core::universal_import::UniversalImportError::Cancelled));
        assert_eq!(state.current_snapshot_version(), v0);
        assert!(state.loaded.read().unwrap().is_none());

        // Dropping the guard (what happens when axum drops a disconnected handler) sets the flag.
        let flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        drop(super::CancelOnDrop(std::sync::Arc::clone(&flag)));
        assert!(flag.load(std::sync::atomic::Ordering::SeqCst));

        let live = std::sync::atomic::AtomicBool::new(false);
        super::load_blocking(&state, req, &live).unwrap();
        assert!(state.current_snapshot_version() > v0);
    }

    #[tokio::test]
    async fn test_inspect_waits_for_an_import_slot() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-uimp-sem"),
        );
        let app = build_router(state);
        let sem = super::import_semaphore();
        let held = sem.clone().acquire_many_owned(2).await.unwrap();
        let body = r#"{"demo_id":"astropy_ecsv"}"#.to_string();
        let blocked = tokio::time::timeout(
            std::time::Duration::from_millis(300),
            post_json(&app, "/api/import/inspect", body.clone()),
        )
        .await;
        assert!(blocked.is_err(), "inspect must queue while both slots are taken");
        drop(held);
        let (st, _) = post_json(&app, "/api/import/inspect", body).await;
        assert_eq!(st, StatusCode::OK);
    }

    /// A real TCP client that disconnects while its load is queued must not swap the snapshot
    /// later: hyper drops the handler future, so the queued work never runs.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn test_disconnected_load_never_swaps_snapshot() {
        use std::time::Duration;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-uimp-disconnect"),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_router(state.clone());
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let body = r#"{"demo_id":"swift_eagle"}"#;
        let request = format!(
            "POST /api/import/load HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );

        let held = super::import_semaphore().acquire_many_owned(2).await.unwrap();
        let v0 = state.current_snapshot_version();
        let mut sock = tokio::net::TcpStream::connect(addr).await.unwrap();
        sock.write_all(request.as_bytes()).await.unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        drop(sock);
        tokio::time::sleep(Duration::from_millis(300)).await;
        drop(held);
        for _ in 0..30 {
            tokio::time::sleep(Duration::from_millis(100)).await;
            assert_eq!(state.current_snapshot_version(), v0, "disconnected load swapped the snapshot");
        }

        // Control: the same request on a connection that stays open does swap.
        let mut sock = tokio::net::TcpStream::connect(addr).await.unwrap();
        sock.write_all(request.as_bytes()).await.unwrap();
        let mut resp = Vec::new();
        tokio::time::timeout(Duration::from_secs(120), sock.read_to_end(&mut resp))
            .await
            .expect("load response")
            .unwrap();
        let head = String::from_utf8_lossy(&resp[..resp.len().min(64)]).to_string();
        assert!(head.starts_with("HTTP/1.1 200"), "{head}");
        assert!(state.current_snapshot_version() > v0);
        server.abort();
    }

    #[tokio::test]
    async fn test_api_import_load_native_preserves_physics_and_enforces_max_cells() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-r9-native-api"),
        );
        let app = build_router(state.clone());

        let mut snap = cgs_core::GasSnapshot::load_preset("demo-cgm", Some(256)).unwrap();
        let n = snap.len();
        snap.meta.periodic = true;
        snap.meta.cosmology =
            cgs_core::cosmology::FlatLcdmCosmology::from_header(0.6774, 0.3089, 0.6911);
        snap.meta.xhat = [0.0, 1.0, 0.0];
        snap.meta.yhat = [0.0, 0.0, 1.0];
        snap.meta.lhat = [1.0, 0.0, 0.0];
        snap.ne_cm3 = vec![0.02; n];
        snap.sfr_msun_yr = vec![0.1; n];
        snap.dust_msun = vec![50.0; n];
        snap.black_holes = Some(cgs_core::snapshot::BlackHoleParticles {
            x_kpc: vec![0.0],
            y_kpc: vec![0.0],
            z_kpc: vec![0.0],
            vx_kms: vec![0.0],
            vy_kms: vec![0.0],
            vz_kms: vec![0.0],
            mass_msun: vec![1.0e7],
            mdot_msun_yr: vec![0.01],
            cum_egy_therm: vec![2.0],
            cum_egy_kin: vec![1.0],
            eddington_ratio: vec![0.04],
        });
        snap.element_abundances = Some(cgs_core::snapshot::ElementAbundances {
            c_frac: vec![2.0e-3; n],
            n_frac: vec![6.0e-4; n],
            o_frac: vec![5.0e-3; n],
            ne_frac: vec![1.1e-3; n],
            mg_frac: vec![6.5e-4; n],
            si_frac: vec![6.2e-4; n],
            fe_frac: vec![1.0e-3; n],
            h_frac: vec![0.75; n],
        });

        let dir = std::env::temp_dir().join(format!("cgs-r9-native-api-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("rich_physics.cgs-snap");
        std::fs::write(&path, snap.to_cgs1_bytes().unwrap()).unwrap();

        let body = serde_json::json!({
            "path": path.to_string_lossy(),
            "max_cells": 64
        });
        let (st, json) = post_json(&app, "/api/import/load", body.to_string()).await;
        assert_eq!(st, StatusCode::OK, "{json}");
        assert!(json["meta"]["num_cells"].as_u64().unwrap() <= 64);
        assert_eq!(json["diagnostics"]["load_stats"]["extensive_rescaled"], true);
        // The capped import keeps the file's gas mass, and a map made from it says it was thinned.
        let m_file: f64 = snap.mass_msun.iter().map(|&m| f64::from(m)).sum();
        let m_import = json["diagnostics"]["total_gas_mass_msun"].as_f64().unwrap();
        assert!((m_import / m_file - 1.0).abs() < 0.2, "{m_import} vs {m_file}, was 1/4 of it");
        let map = serde_json::json!({ "field": "nH", "method": "column", "n_pix": 16 });
        let (st, map) = post_json(&app, "/api/maps/render", map.to_string()).await;
        assert_eq!(st, StatusCode::OK, "{map}");
        assert_eq!(map["provenance"]["load_sampling"]["stride_factor"], 4.0);

        let guard = state.loaded.read().unwrap();
        let loaded = &guard.as_ref().unwrap().snapshot;
        assert!(loaded.len() <= 64 && !loaded.is_empty());
        assert_eq!(loaded.ne_cm3.len(), loaded.len());
        assert_eq!(loaded.sfr_msun_yr.len(), loaded.len());
        assert_eq!(loaded.dust_msun.len(), loaded.len());
        assert!(loaded.stars.as_ref().is_some_and(|s| !s.is_empty()));
        assert_eq!(loaded.black_holes.as_ref().map(|b| b.len()), Some(1));
        assert!(loaded
            .element_abundances
            .as_ref()
            .is_some_and(|e| e.len() == loaded.len()));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_validate_import_path_accepts_athdf_and_snapdir() {
        let base = std::env::temp_dir().join(format!("cgs-r9-athdf-snapdir-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let allowed = base.join("allowed");
        let snapdir = allowed.join("snapdir_099");
        std::fs::create_dir_all(&snapdir).unwrap();
        let athdf = allowed.join("out.00010.athdf");
        std::fs::write(&athdf, b"\x89HDF\r\n\x1a\n").unwrap();
        std::fs::write(snapdir.join("snap_099.0.hdf5"), b"\x89HDF\r\n\x1a\n").unwrap();
        std::fs::write(snapdir.join("snap_099.1.hdf5"), b"\x89HDF\r\n\x1a\n").unwrap();
        let roots = vec![std::fs::canonicalize(&allowed).unwrap()];

        assert!(
            super::validate_import_path_with_roots(&athdf.to_string_lossy(), &roots).is_ok(),
            ".athdf must be accepted"
        );
        assert!(
            super::validate_import_path_with_roots(&snapdir.to_string_lossy(), &roots).is_ok(),
            "snapdir_099 with HDF5 shards must be accepted"
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn test_validate_import_path_accepts_gadget_binary_shards_dir_and_extensionless() {
        let base = std::env::temp_dir().join(format!("cgs-r22-gadget-bin-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let allowed = base.join("allowed");
        let outside = base.join("outside");
        let multi_dir = allowed.join("gadget_multi");
        let empty_dir = allowed.join("not_a_snapshot_dir");
        std::fs::create_dir_all(&multi_dir).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::create_dir_all(&empty_dir).unwrap();
        std::fs::write(empty_dir.join("notes.txt"), "not a snapshot").unwrap();
        let roots = vec![std::fs::canonicalize(&allowed).unwrap()];

        // Minimal valid 264-byte Gadget-2 Type-1 header block (LE 256 ... 256)
        let mut gadget_hdr = Vec::with_capacity(264);
        gadget_hdr.extend_from_slice(&256u32.to_le_bytes());
        gadget_hdr.extend_from_slice(&[0u8; 256]);
        gadget_hdr.extend_from_slice(&256u32.to_le_bytes());

        let shard0 = multi_dir.join("snapshot_000.0");
        let shard1 = multi_dir.join("snapshot_000.1");
        let single_extless = allowed.join("snapshot_050");
        let arbitrary_extless = allowed.join("README");
        std::fs::write(&shard0, &gadget_hdr).unwrap();
        std::fs::write(&shard1, &gadget_hdr).unwrap();
        std::fs::write(&single_extless, &gadget_hdr).unwrap();
        std::fs::write(&arbitrary_extless, b"plain text readme").unwrap();

        assert!(
            super::validate_import_path_with_roots(&shard0.to_string_lossy(), &roots).is_ok(),
            "multi-file Gadget binary shard .0 must be accepted"
        );
        assert!(
            super::validate_import_path_with_roots(&multi_dir.to_string_lossy(), &roots).is_ok(),
            "multi-file Gadget binary directory must be accepted"
        );
        assert!(
            super::validate_import_path_with_roots(&single_extless.to_string_lossy(), &roots).is_ok(),
            "extensionless Gadget binary file must be accepted"
        );
        assert!(
            cgs_core::universal_import::is_native_snapshot_path(&shard0),
            "multi-file Gadget shard .0 must route through native snapshot loader"
        );
        assert!(
            cgs_core::universal_import::is_native_snapshot_path(&multi_dir),
            "multi-file Gadget directory must route through native snapshot loader"
        );
        assert!(
            super::validate_import_path_with_roots(&arbitrary_extless.to_string_lossy(), &roots).is_err(),
            "arbitrary extensionless file must still be rejected"
        );
        assert!(
            super::validate_import_path_with_roots(&empty_dir.to_string_lossy(), &roots).is_err(),
            "non-snapshot directory must still be rejected"
        );

        #[cfg(unix)]
        {
            let outside_shard = outside.join("secret.bin");
            std::fs::write(&outside_shard, &gadget_hdr).unwrap();
            let escape_dir = allowed.join("escape_gadget_dir");
            std::fs::create_dir_all(&escape_dir).unwrap();
            std::fs::write(escape_dir.join("snapshot_000.0"), &gadget_hdr).unwrap();
            std::os::unix::fs::symlink(&outside_shard, escape_dir.join("snapshot_000.1")).unwrap();
            let err_shard = super::validate_import_path_with_roots(
                &escape_dir.join("snapshot_000.0").to_string_lossy(),
                &roots,
            )
            .unwrap_err();
            assert!(
                err_shard.to_string().contains("outside allowed data roots"),
                "{err_shard}"
            );
            let err_dir = super::validate_import_path_with_roots(
                &escape_dir.to_string_lossy(),
                &roots,
            )
            .unwrap_err();
            assert!(
                err_dir.to_string().contains("outside allowed data roots"),
                "{err_dir}"
            );
        }

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn test_columnar_export_returns_conflict_when_unloaded_unless_demo_flag() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-r9-columnar-empty"),
        );
        let app = build_router(state);

        // 1. Empty AppState without demo flag returns 409 Conflict (not synthetic 200 OK)
        let (st, json) = post_json(&app, "/api/import/columnar/export", "{}".to_string()).await;
        assert_eq!(st, StatusCode::CONFLICT, "expected 409 Conflict when unloaded, got {json}");
        assert!(json["error"].as_str().unwrap_or("").contains("No snapshot"));

        // 2. Explicit {"demo": true} still works when requested
        let req_demo = Request::builder()
            .method("POST")
            .uri("/api/import/columnar/export")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"demo":true,"max_rows":64}"#))
            .unwrap();
        let resp_demo = app.oneshot(req_demo).await.unwrap();
        assert_eq!(resp_demo.status(), StatusCode::OK);
        let bytes = resp_demo.into_body().collect().await.unwrap().to_bytes();
        assert!(bytes.starts_with(b"CGSARROW"));
    }

    #[cfg(unix)]
    #[test]
    fn test_validate_import_path_accepts_confined_amr_dir_and_rejects_symlink_escape() {
        let base = std::env::temp_dir().join(format!("cgs-uimp-amr-dir-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let allowed = base.join("allowed");
        let outside = base.join("outside");
        let out_dir = allowed.join("output_00080");
        std::fs::create_dir_all(&out_dir).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let allowed_c = std::fs::canonicalize(&allowed).unwrap();
        let roots = vec![allowed_c];

        let info_path = out_dir.join("info_00080.txt");
        std::fs::write(
            &info_path,
            "ncpu = 1\nndim = 3\nlevelmin = 3\nlevelmax = 3\nboxlen = 1.0\n\
             unit_l = 1e21\nunit_d = 1e-24\nunit_t = 1e14\n",
        )
        .unwrap();
        std::fs::write(out_dir.join("amr_00080.out00001"), b"amr").unwrap();
        std::fs::write(out_dir.join("hydro_00080.out00001"), b"hydro").unwrap();

        assert!(super::validate_import_path_with_roots(&out_dir.to_string_lossy(), &roots).is_ok());
        assert!(super::validate_import_path_with_roots(&info_path.to_string_lossy(), &roots).is_ok());

        // Symlink inside output_00080/ pointing outside allowed_roots must be rejected.
        std::fs::write(outside.join("secret.txt"), "secret").unwrap();
        std::os::unix::fs::symlink(
            outside.join("secret.txt"),
            out_dir.join("hydro_file_descriptor.txt"),
        )
        .unwrap();
        let err_dir =
            super::validate_import_path_with_roots(&out_dir.to_string_lossy(), &roots).unwrap_err();
        assert!(err_dir.to_string().contains("outside allowed data roots"), "{err_dir}");
        let err_info =
            super::validate_import_path_with_roots(&info_path.to_string_lossy(), &roots).unwrap_err();
        assert!(err_info.to_string().contains("outside allowed data roots"), "{err_info}");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn test_api_import_load_tipsy_ecsv_ipac_and_no_eeos_clamp_on_tabular() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-r24-import-api"),
        );
        let app = build_router(state.clone());

        // 1. /api/import/load on tipsy_changa and astropy_ecsv demos
        for demo_id in ["tipsy_changa", "astropy_ecsv"] {
            let (st, json) = post_json(
                &app,
                "/api/import/load",
                serde_json::json!({ "demo_id": demo_id }).to_string(),
            )
            .await;
            assert_eq!(st, StatusCode::OK, "load failed for {demo_id}: {json}");
            assert!(json["meta"]["num_cells"].as_u64().unwrap() >= 1_500);
        }

        // 2. /api/import/load on uploaded .ecsv with SFR > 0 and n_H >= 0.085 must NOT clamp temp_k
        let ecsv_hot_sf = "\
# %ECSV 1.0
# ---
# datatype:
# - {name: x, unit: kpc, datatype: float64}
# - {name: y, unit: kpc, datatype: float64}
# - {name: z, unit: kpc, datatype: float64}
# - {name: n_H, unit: cm**-3, datatype: float64}
# - {name: T_K, unit: K, datatype: float64}
# - {name: sfr_msun_yr, unit: Msun/yr, datatype: float64}
x,y,z,n_H,T_K,sfr_msun_yr
-5.0,4.0,3.0,1.2,1.5e6,2.5
";
        let (st_ecsv, json_ecsv) = post_json(
            &app,
            "/api/import/load",
            serde_json::json!({
                "filename": "hot_sf.ecsv",
                "content_text": ecsv_hot_sf,
                "mapping": {
                    "x": "x",
                    "y": "y",
                    "z": "z",
                    "density": "n_H",
                    "temperature": "T_K",
                    "star_formation_rate": "sfr_msun_yr"
                }
            })
            .to_string(),
        )
        .await;
        assert_eq!(st_ecsv, StatusCode::OK, "{json_ecsv}");
        {
            let guard = state.loaded.read().unwrap();
            let snap = &guard.as_ref().unwrap().snapshot;
            assert!(
                (snap.temp_k[0] - 1.5e6_f32).abs() < 10.0,
                "ECSV with SFR > 0 and n_H > 0.085 must not be eEOS-clamped, got {}",
                snap.temp_k[0]
            );
        }

        // 3. /api/import/load on uploaded .csv with SFR > 0 and n_H >= 0.085 must NOT clamp temp_k
        let csv_hot_sf = "x,y,z,n_H,T_K,sfr\n-5.0,4.0,3.0,0.9,8.5e5,1.5\n";
        let (st_csv, json_csv) = post_json(
            &app,
            "/api/import/load",
            serde_json::json!({
                "filename": "hot_sf.csv",
                "content_text": csv_hot_sf,
                "mapping": {
                    "x": "x",
                    "y": "y",
                    "z": "z",
                    "density": "n_H",
                    "temperature": "T_K",
                    "star_formation_rate": "sfr"
                }
            })
            .to_string(),
        )
        .await;
        assert_eq!(st_csv, StatusCode::OK, "{json_csv}");
        {
            let guard = state.loaded.read().unwrap();
            let snap = &guard.as_ref().unwrap().snapshot;
            assert!(
                (snap.temp_k[0] - 8.5e5_f32).abs() < 10.0,
                "CSV with SFR > 0 and n_H > 0.085 must not be eEOS-clamped, got {}",
                snap.temp_k[0]
            );
            assert_eq!(snap.cold_phase(), "none: the temperatures of an imported table are used as given");
        }

        // 4. /api/import/load on uploaded .ipac table
        let ipac_payload = "\
\\ IRSA table
|   x   |   y   |   z   |    n_H    |   T_K   |
|double |double |double |  double   | double  |
|  kpc  |  kpc  |  kpc  | g cm**-3  |   eV    |
| null  | null  | null  |   null    |  null   |
 -2.0    3.0     4.0     2.203e-24   2.0
";
        let (st_ipac, json_ipac) = post_json(
            &app,
            "/api/import/load",
            serde_json::json!({
                "filename": "clouds.ipac",
                "content_text": ipac_payload
            })
            .to_string(),
        )
        .await;
        assert_eq!(st_ipac, StatusCode::OK, "{json_ipac}");
        assert_eq!(json_ipac["meta"]["num_cells"].as_u64(), Some(1));

        // 5. /api/import/load on uploaded base64 .tipsy binary
        let (_fname, tipsy_bytes) =
            cgs_core::universal_import::generate_demo_fixture_bytes("tipsy_changa").unwrap();
        let tipsy_b64 = encode_test_base64(&tipsy_bytes);
        let (st_tipsy, json_tipsy) = post_json(
            &app,
            "/api/import/load",
            serde_json::json!({
                "filename": "uploaded.tipsy",
                "content_base64": tipsy_b64
            })
            .to_string(),
        )
        .await;
        assert_eq!(st_tipsy, StatusCode::OK, "{json_tipsy}");
        assert_eq!(json_tipsy["meta"]["num_cells"].as_u64(), Some(1_800));

        // 6. validate_import_path_with_roots accepts .tipsy, .std, .ecsv, and .ipac
        let dir = std::env::temp_dir().join(format!("cgs-r24-roots-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let roots = vec![std::fs::canonicalize(&dir).unwrap()];
        for (name, content) in [
            ("snap.tipsy", tipsy_bytes.as_slice()),
            ("snap.std", tipsy_bytes.as_slice()),
            ("clouds.ecsv", ecsv_hot_sf.as_bytes()),
            ("clouds.ipac", ipac_payload.as_bytes()),
        ] {
            let p = dir.join(name);
            std::fs::write(&p, content).unwrap();
            assert!(
                super::validate_import_path_with_roots(&p.to_string_lossy(), &roots).is_ok(),
                "{name} must be accepted by validate_import_path_with_roots"
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_api_import_inspect_and_load_npz_cgs1_bin_and_remapped_cgs_snap() {
        use std::io::Write as _;

        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-r24-import-api-npz"),
        );
        let app = build_router(state.clone());

        let dir = std::env::temp_dir().join(format!("cgs-r24-import-api-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let mut snap = cgs_core::GasSnapshot::load_preset("demo-cgm", Some(64)).unwrap();
        let n = snap.len();
        snap.meta.format = cgs_core::snapshot::SimFormat::CgsBinary;
        snap.meta.periodic = true;
        snap.meta.cosmology =
            cgs_core::cosmology::FlatLcdmCosmology::from_header(0.6774, 0.3089, 0.6911);
        snap.meta.xhat = [0.0, 1.0, 0.0];
        snap.meta.yhat = [0.0, 0.0, 1.0];
        snap.meta.lhat = [1.0, 0.0, 0.0];
        snap.meta.vsys_kms = Some([15.0, -7.5, 3.25]);
        snap.meta.file_to_local_basis = Some([
            [0.8, 0.6, 0.0],
            [-0.6, 0.8, 0.0],
            [0.0, 0.0, 1.0],
        ]);
        snap.nh_cm3 = vec![1.0e-3; n];
        snap.ne_cm3 = vec![0.025; n];
        snap.sfr_msun_yr = vec![0.12; n];
        snap.dust_msun = vec![42.0; n];
        snap.black_holes = Some(cgs_core::snapshot::BlackHoleParticles {
            x_kpc: vec![0.5],
            y_kpc: vec![-0.5],
            z_kpc: vec![0.25],
            vx_kms: vec![5.0],
            vy_kms: vec![-3.0],
            vz_kms: vec![1.0],
            mass_msun: vec![2.5e6],
            mdot_msun_yr: vec![0.01],
            cum_egy_therm: vec![1.0],
            cum_egy_kin: vec![0.5],
            eddington_ratio: vec![0.03],
        });
        snap.element_abundances = Some(cgs_core::snapshot::ElementAbundances {
            c_frac: vec![2.0e-3; n],
            n_frac: vec![6.0e-4; n],
            o_frac: vec![5.0e-3; n],
            ne_frac: vec![1.1e-3; n],
            mg_frac: vec![6.5e-4; n],
            si_frac: vec![6.2e-4; n],
            fe_frac: vec![1.0e-3; n],
            h_frac: vec![0.75; n],
        });

        let cgs_path = dir.join("rich.cgs-snap");
        let bin_path = dir.join("rich_cgs1.bin");
        let cgs_bytes = snap.to_cgs1_bytes().unwrap();
        std::fs::write(&cgs_path, &cgs_bytes).unwrap();
        std::fs::write(&bin_path, &cgs_bytes).unwrap();

        // 1. /api/import/inspect and /api/import/load on CGS1 .bin
        let (st, bin_insp) = post_json(
            &app,
            "/api/import/inspect",
            serde_json::json!({ "path": bin_path.to_string_lossy() }).to_string(),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{bin_insp}");
        assert_eq!(bin_insp["row_count"].as_u64(), Some(n as u64));

        let (st, bin_load) = post_json(
            &app,
            "/api/import/load",
            serde_json::json!({ "path": bin_path.to_string_lossy() }).to_string(),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{bin_load}");
        assert_eq!(bin_load["meta"]["num_cells"].as_u64(), Some(n as u64));

        // 2. /api/import/load on .cgs-snap with non-default mapping (electron_abundance = "ne_cm3", vx = "vy_kms")
        let mut mapping = bin_insp["suggested_mapping"].clone();
        mapping["electron_abundance"] = serde_json::json!("ne_cm3");
        mapping["vx"] = serde_json::json!("vy_kms");
        let (st, remap_load) = post_json(
            &app,
            "/api/import/load",
            serde_json::json!({
                "path": cgs_path.to_string_lossy(),
                "mapping": mapping
            })
            .to_string(),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{remap_load}");
        {
            let guard = state.loaded.read().unwrap();
            let loaded = &guard.as_ref().unwrap().snapshot;
            assert_eq!(loaded.meta.format, cgs_core::snapshot::SimFormat::CgsBinary);
            assert_eq!(loaded.meta.cosmology, snap.meta.cosmology);
            assert_eq!(loaded.meta.xhat, snap.meta.xhat);
            assert_eq!(loaded.meta.yhat, snap.meta.yhat);
            assert_eq!(loaded.meta.lhat, snap.meta.lhat);
            assert_eq!(loaded.meta.vsys_kms, snap.meta.vsys_kms);
            assert_eq!(loaded.meta.file_to_local_basis, snap.meta.file_to_local_basis);
            assert!((loaded.ne_cm3[0] - 0.025).abs() < 1e-6, "ne_cm3 corrupted: {}", loaded.ne_cm3[0]);
            assert!((loaded.dust_msun[0] - 42.0).abs() < 1e-5);
            assert_eq!(loaded.black_holes.as_ref().map(|b| b.len()), Some(1));
            assert!(loaded.element_abundances.as_ref().is_some_and(|e| e.len() == n));
        }

        // 3. /api/import/inspect and /api/import/load on .npz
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
        let npz_path = dir.join("import_test.npz");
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
            ] {
                zw.start_file(name, opts).unwrap();
                zw.write_all(&data).unwrap();
            }
            zw.finish().unwrap();
        }
        let (st, npz_insp) = post_json(
            &app,
            "/api/import/inspect",
            serde_json::json!({ "path": npz_path.to_string_lossy() }).to_string(),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{npz_insp}");
        assert_eq!(npz_insp["row_count"].as_u64(), Some(n as u64));

        let (st, npz_load) = post_json(
            &app,
            "/api/import/load",
            serde_json::json!({ "path": npz_path.to_string_lossy() }).to_string(),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{npz_load}");
        assert_eq!(npz_load["meta"]["num_cells"].as_u64(), Some(n as u64));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn test_validate_import_path_accepts_native_enzo_and_blocks_escapes() {
        let base = crate::test_temp::unique_test_dir("cgs-r23-enzo-import-path");
        let allowed = base.join("allowed");
        let outside = base.join("outside");
        let dd_dir = allowed.join("DD0046");
        std::fs::create_dir_all(&dd_dir).unwrap();
        std::fs::create_dir_all(&outside).unwrap();

        let param = dd_dir.join("DD0046");
        let hier = dd_dir.join("DD0046.hierarchy");
        let cpu = dd_dir.join("DD0046.cpu0000");
        std::fs::write(&param, "InitialTime = 1.0\n").unwrap();
        // Make .hierarchy exceed MAX_IMPORT_FILE_BYTES via sparse length to verify native streaming exemption
        {
            let f = std::fs::File::create(&hier).unwrap();
            f.set_len(super::MAX_IMPORT_FILE_BYTES + 4096).unwrap();
        }
        std::fs::write(&cpu, b"\x89HDF\r\n\x1a\n").unwrap();

        let roots = vec![std::fs::canonicalize(&allowed).unwrap()];
        assert!(
            super::validate_import_path_with_roots(&dd_dir.to_string_lossy(), &roots).is_ok(),
            "native Enzo DD0046/ directory must be accepted"
        );
        assert!(
            super::validate_import_path_with_roots(&param.to_string_lossy(), &roots).is_ok(),
            "native Enzo DD0046 parameter file must be accepted"
        );
        assert!(
            super::validate_import_path_with_roots(&hier.to_string_lossy(), &roots).is_ok(),
            "native Enzo DD0046.hierarchy (> MAX_IMPORT_FILE_BYTES) must be accepted"
        );

        // Symlink escape inside DD0046/ must be blocked for directory, param, and .hierarchy
        #[cfg(unix)]
        {
            let secret = outside.join("secret.cpu");
            std::fs::write(&secret, b"secret").unwrap();
            let escape_link = dd_dir.join("DD0046.cpu0001");
            std::os::unix::fs::symlink(&secret, &escape_link).unwrap();
            assert!(
                super::validate_import_path_with_roots(&dd_dir.to_string_lossy(), &roots).is_err(),
                "DD0046/ with escaping symlink must be rejected"
            );
            assert!(
                super::validate_import_path_with_roots(&param.to_string_lossy(), &roots).is_err(),
                "DD0046 with escaping sibling symlink must be rejected"
            );
            assert!(
                super::validate_import_path_with_roots(&hier.to_string_lossy(), &roots).is_err(),
                "DD0046.hierarchy with escaping sibling symlink must be rejected"
            );
        }

        // End-to-end /api/import/inspect and /api/import/load on synthetic DD0001 when yt is available
        let python = std::env::var("CGS_PYTHON")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "python3".to_string());
        let has_yt = std::process::Command::new(&python)
            .args(["-c", "import yt, h5py, numpy"])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if has_yt {
            let e2e_dir = crate::test_temp::unique_test_dir("cgs-r23-enzo-api-e2e");
            let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../scripts/tests/yt_formats_fixture.py");
            let out = std::process::Command::new(&python)
                .args([fixture.to_str().unwrap(), "enzo", e2e_dir.to_str().unwrap()])
                .output()
                .expect("run yt_formats_fixture.py enzo");
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
            let dd0001 = e2e_dir.join("DD0001");
            let dd0001_param = dd0001.join("DD0001");
            let dd0001_hier = dd0001.join("DD0001.hierarchy");

            let state = AppState::new("nonexistent-ui-dir", crate::test_temp::unique_test_dir("cgs-r23-api-cache"));
            let app = build_router(state);
            for target in [&dd0001, &dd0001_param, &dd0001_hier] {
                let body = serde_json::json!({ "path": target.to_string_lossy() }).to_string();
                let (st_i, insp) = post_json(&app, "/api/import/inspect", body.clone()).await;
                assert_eq!(st_i, StatusCode::OK, "inspect failed for {target:?}: {insp}");
                assert_eq!(insp["detection"]["format_id"].as_str(), Some("enzo_amr"));
                assert_eq!(insp["diagnostics"]["num_gas_cells"].as_u64(), Some(512));

                let (st_l, loaded) = post_json(&app, "/api/import/load", body).await;
                assert_eq!(st_l, StatusCode::OK, "load failed for {target:?}: {loaded}");
                assert_eq!(loaded["diagnostics"]["format_id"].as_str(), Some("enzo_amr"));
                assert_eq!(loaded["meta"]["num_cells"].as_u64(), Some(512));
            }
            let _ = std::fs::remove_dir_all(&e2e_dir);
        }

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn test_base64_bounded_cap_padding_and_empty_inputs() {
        // Exact boundary succeeds; +1 byte fails cleanly before growing past cap.
        let exact = encode_test_base64(b"abcdef");
        assert_eq!(
            super::decode_base64_payload_bounded(&exact, 6).unwrap(),
            b"abcdef"
        );
        let err = super::decode_base64_payload_bounded(&exact, 5).unwrap_err();
        assert!(err.to_string().contains("limited to 5 bytes"), "{err}");

        // URL-safe alphabet and embedded whitespace decode accurately.
        assert_eq!(
            super::decode_base64_payload("data:text/csv;base64, YWJj \n ZGU= ").unwrap(),
            b"abcde"
        );
        assert_eq!(super::decode_base64_payload("QQ==").unwrap(), b"A");

        // Malformed padding and empty payloads are rejected.
        for bad in ["", "   ", "data:text/csv;base64,", "==", "aGk==", "aGVs=", "aGVsbG8=="] {
            assert!(
                super::decode_base64_payload(bad).is_err(),
                "expected base64 rejection for {bad:?}"
            );
        }
    }

    #[test]
    fn test_sanitize_upload_filename_demo_id_and_dataset_name() {
        assert_eq!(
            super::sanitize_upload_filename(Some("../../etc/passwd.csv")).unwrap(),
            Some("passwd.csv".into())
        );
        assert_eq!(
            super::sanitize_upload_filename(Some(r"C:\tmp\dir\snap.ecsv")).unwrap(),
            Some("snap.ecsv".into())
        );
        assert_eq!(
            super::sanitize_upload_filename(Some("bad\r\nX-Inject: 1.csv")).unwrap(),
            Some("badX-Inject: 1.csv".into())
        );
        for ignored in ["", "   ", ".", "..", "/\r\n"] {
            assert_eq!(
                super::sanitize_upload_filename(Some(ignored)).unwrap(),
                None,
                "expected None for {ignored:?}"
            );
        }
        assert!(super::sanitize_upload_filename(Some("evil\0.csv")).is_err());
        let too_long = format!("{}.csv", "a".repeat(super::MAX_UPLOAD_FILENAME_BYTES));
        assert!(super::sanitize_upload_filename(Some(&too_long)).is_err());

        // demo_id rejects oversize / control-char values and truncates reflected error.
        let long_demo = "x".repeat(200);
        let err = super::validate_demo_id(&long_demo).unwrap_err().to_string();
        assert!(err.len() < 120, "oversize demo_id must be truncated: {err}");
        let ctrl_demo = "swift\r\neagle";
        assert!(super::validate_demo_id(ctrl_demo).is_err());
        assert_eq!(super::validate_demo_id("swift_eagle").unwrap(), "swift_eagle");

        // dataset_name strips control chars and bounds length.
        let clean = super::sanitize_dataset_name(Some(&format!("halo\r\n{}", "z".repeat(400)))).unwrap();
        assert!(!clean.contains('\r') && !clean.contains('\n'));
        assert_eq!(clean.chars().count(), super::MAX_DATASET_NAME_CHARS);
        assert!(super::sanitize_dataset_name(Some("\x00\x07\r\n")).is_none());
    }

    #[test]
    fn test_validate_import_path_rejects_windows_prefixes_and_dir_tree_cap_fails_closed() {
        let base = crate::test_temp::unique_test_dir("cgs-r8-uimp-confine");
        std::fs::create_dir_all(&base).unwrap();
        let roots = vec![std::fs::canonicalize(&base).unwrap()];

        for bad in [
            r"\\server\share\snap.csv",
            r"\??\C:\snap.csv",
            "//?/tmp/snap.csv",
            "//./pipe/foo.csv",
        ] {
            let err = super::validate_import_path_with_roots(bad, &roots).unwrap_err();
            assert!(
                err.to_string().contains("not permitted"),
                "expected prefix rejection for {bad}: {err}"
            );
        }

        // Directory with > 4096 entries must fail closed instead of silently returning Ok(()).
        let big_dir = base.join("many_entries");
        std::fs::create_dir_all(&big_dir).unwrap();
        for i in 0..4097usize {
            let _ = std::fs::File::create(big_dir.join(format!("f_{i}.dat"))).unwrap();
        }
        let err = super::verify_dir_tree_within_roots(&big_dir, &roots).unwrap_err();
        assert!(
            err.to_string().contains("exceeds maximum entry limit"),
            "expected fail-closed entry cap error: {err}"
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn test_verify_dir_tree_within_roots_recurses_symlinked_subdirs_and_breaks_cycles() {
        let base = crate::test_temp::unique_test_dir("cgs-r8-uimp-symlink-subdir");
        let allowed = base.join("allowed");
        let outside = base.join("outside");
        let plotfile = allowed.join("plt00010");
        let other_dir = allowed.join("other_dir");
        std::fs::create_dir_all(&plotfile).unwrap();
        std::fs::create_dir_all(&other_dir).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let roots = vec![std::fs::canonicalize(&allowed).unwrap()];

        std::fs::write(plotfile.join("Header"), "HyperCLaw-V1.1\n").unwrap();
        std::fs::write(other_dir.join("Cell_H"), "header\n").unwrap();
        std::fs::write(outside.join("secret.dat"), "secret").unwrap();

        // Symlinked Level_0 inside allowed_roots with a directory cycle must succeed without looping.
        std::os::unix::fs::symlink(&other_dir, plotfile.join("Level_0")).unwrap();
        std::os::unix::fs::symlink(&plotfile, other_dir.join("cycle_to_root")).unwrap();
        std::os::unix::fs::symlink(&other_dir, other_dir.join("cycle_to_self")).unwrap();
        assert!(super::verify_dir_tree_within_roots(&plotfile, &roots).is_ok());
        assert!(
            super::validate_import_path_with_roots(&plotfile.to_string_lossy(), &roots).is_ok()
        );

        // Nested escaping symlink inside the symlinked Level_0 subdirectory must be rejected.
        std::os::unix::fs::symlink(outside.join("secret.dat"), other_dir.join("Cell_D_00000"))
            .unwrap();
        let err_tree = super::verify_dir_tree_within_roots(&plotfile, &roots).unwrap_err();
        assert!(
            err_tree.to_string().contains("outside allowed data roots"),
            "expected escaping nested symlink rejection from tree check: {err_tree}"
        );
        let err_validate =
            super::validate_import_path_with_roots(&plotfile.to_string_lossy(), &roots).unwrap_err();
        assert!(
            err_validate.to_string().contains("outside allowed data roots"),
            "expected escaping nested symlink rejection from validate_import_path: {err_validate}"
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn test_import_error_status_separates_4xx_and_5xx() {
        use cgs_core::universal_import::UniversalImportError;
        assert_eq!(
            super::import_error_status(&UniversalImportError::InvalidFormat("bad".into())),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            super::import_error_status(&UniversalImportError::MissingMapping("density".into())),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            super::import_error_status(&UniversalImportError::UnknownDemo("nope".into())),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            super::import_error_status(&UniversalImportError::EmptyDataset),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            super::import_error_status(&UniversalImportError::Cancelled),
            StatusCode::REQUEST_TIMEOUT
        );
        assert_eq!(
            super::import_error_status(&UniversalImportError::Io(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "missing"
            ))),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            super::import_error_status(&UniversalImportError::Io(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "corrupt"
            ))),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            super::import_error_status(&UniversalImportError::Io(std::io::Error::other(
                "disk failure"
            ))),
            StatusCode::INTERNAL_SERVER_ERROR
        );
    }

    #[tokio::test]
    async fn test_malformed_uploads_unknown_formats_and_columnar_boundaries() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-r8-uimp-malformed"),
        );
        let app = build_router(state.clone());

        // 1. Empty request body (no source) -> 400
        let (st, _) = post_json(&app, "/api/import/inspect", "{}".to_string()).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // 2. Unknown demo_id (including oversize) -> 400 without reflecting huge string
        let huge_demo = "d".repeat(500);
        let (st, json) = post_json(
            &app,
            "/api/import/inspect",
            serde_json::json!({ "demo_id": huge_demo }).to_string(),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        assert!(json["error"].as_str().unwrap_or("").len() < 150, "{json}");

        // 3. Unknown binary format & CGSRAM01 magic & invalid base64 -> 400
        for payload in [
            serde_json::json!({ "filename": "mystery.xyz", "content_base64": encode_test_base64(b"\x01\x02\x03\x04\x05\x06\x07\x08") }),
            serde_json::json!({ "filename": "ram.bin", "content_base64": encode_test_base64(b"CGSRAM01payload!!") }),
            serde_json::json!({ "filename": "bad.csv", "content_base64": "aGk==" }),
            serde_json::json!({ "filename": "bad\0.csv", "content_text": "x,y,z,n_H,T_K\n1,2,3,1,100\n" }),
        ] {
            let (st, _) = post_json(&app, "/api/import/load", payload.to_string()).await;
            assert_eq!(st, StatusCode::BAD_REQUEST, "expected 400 for {payload}");
        }

        // 4. Filename with traversal & CRLF is sanitized in load response `source`
        let (st, json) = post_json(
            &app,
            "/api/import/load",
            serde_json::json!({
                "filename": "../../dir/clean\r\nheader.csv",
                "content_text": "x,y,z,n_H,T_K\n1,2,3,0.01,10000\n"
            })
            .to_string(),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{json}");
        assert_eq!(json["source"].as_str(), Some("universal-upload://cleanheader.csv"));

        // 5. Columnar export caps/sanitizes oversized dataset_name for Content-Disposition
        let req_exp = Request::builder()
            .method("POST")
            .uri("/api/import/columnar/export")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::json!({
                    "max_rows": 8,
                    "dataset_name": format!("___///{}", "A".repeat(400))
                })
                .to_string(),
            ))
            .unwrap();
        let resp_exp = app.clone().oneshot(req_exp).await.unwrap();
        assert_eq!(resp_exp.status(), StatusCode::OK);
        let disp = resp_exp
            .headers()
            .get("content-disposition")
            .and_then(|v| v.to_str().ok())
            .unwrap();
        assert!(
            disp.len() <= 160 && disp.ends_with(".arrow\""),
            "unexpected Content-Disposition: {disp}"
        );

        // 6. Columnar inspect rejects empty body, missing base64, invalid base64, and bad JSON
        for (ctype, raw) in [
            ("application/octet-stream", ""),
            ("application/json", "{not-json"),
            ("application/json", r#"{"sample_rows":4}"#),
            ("application/json", r#"{"content_base64":"aGk=="}"#),
            (
                "application/json",
                r#"{"content_base64":"Tk9UX0FSUk9XX1NUUkVBTV9EQVRB"}"#,
            ),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/import/columnar/inspect")
                        .header("content-type", ctype)
                        .body(Body::from(raw))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for ({ctype}, {raw})"
            );
        }
    }
}
