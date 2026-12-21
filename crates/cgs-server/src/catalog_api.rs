//! Axum HTTP handlers for Universal TNG Supplementary & Multi-Simulation Catalog Auto-Joiner.
//!
//! Exposes:
//! - `POST /api/catalog/inspect`
//! - `POST /api/catalog/load`
//! - `GET  /api/catalog/columns`
//! - `POST /api/catalog/query`
//! - `GET  /api/catalog/subhalo/{id}`
//! - `POST /api/catalog/clear`

use crate::api_helpers::{locate_catalog_bridge_script, sanitized_file_label};
use crate::{resolve_python_executable, AppState};
use axum::{
    extract::{Path as AxumPath, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::catalog::{
    build_demo_tng50_bundle, load_csv_catalog, CatalogColumn, CatalogColumnsOverview,
    CatalogFamily, CatalogTable, JoinMode, JoinedCatalogStore, ScatterQueryRequest,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

const ALLOWED_CATALOG_EXTS: &[&str] = &["hdf5", "h5", "csv", "tsv", "tab"];
const MAX_CATALOG_FILES: usize = 24;

#[derive(Debug, Deserialize)]
pub struct CatalogInspectRequest {
    pub path: String,
}

#[derive(Debug, Deserialize)]
pub struct CatalogLoadRequest {
    #[serde(default)]
    pub paths: Vec<String>,
    #[serde(default)]
    pub snapshot: Option<i32>,
    #[serde(default)]
    pub group: Option<String>,
    #[serde(default)]
    pub join_mode: JoinMode,
    #[serde(default)]
    pub append: bool,
    #[serde(default)]
    pub demo_bundle: Option<String>,
    #[serde(default)]
    pub max_rows: Option<usize>,
}

#[derive(Debug, Serialize)]
pub struct CatalogClearResponse {
    pub status: &'static str,
    pub loaded_count: usize,
}

#[derive(Debug, Deserialize)]
struct BridgeExtractPayload {
    name: String,
    path: String,
    family: String,
    #[serde(default)]
    group: Option<String>,
    snapshot_num: Option<i32>,
    id_column: String,
    row_ids: Vec<i64>,
    row_count: usize,
    columns: Vec<BridgeColumnPayload>,
}

#[derive(Debug, Deserialize)]
struct BridgeColumnPayload {
    key: String,
    #[serde(default)]
    unit: String,
    values: Vec<Option<f64>>,
}

/// Strictly validate and confine a user-supplied catalog file or directory path to `allowed_roots`
/// (blocks NUL bytes, leading `-`, `..` traversal, symlink escapes, and unsupported extensions).
pub fn validate_catalog_path_confined(
    raw: &str,
    allowed_roots: &[PathBuf],
) -> Result<PathBuf, String> {
    let canonical = crate::security::validate_confined_local_path(raw, allowed_roots, true)?;

    if canonical.is_file() {
        let ext = canonical.extension().and_then(|s| s.to_str()).unwrap_or("");
        if !ALLOWED_CATALOG_EXTS
            .iter()
            .any(|allowed| ext.eq_ignore_ascii_case(allowed))
        {
            return Err(format!(
                "Unsupported catalog extension '.{}'. Supported: .hdf5, .h5, .csv, .tsv",
                ext.to_ascii_lowercase()
            ));
        }
    } else if !canonical.is_dir() {
        return Err(format!(
            "Catalog path '{}' must be a readable file or directory",
            sanitized_file_label(&canonical)
        ));
    }

    Ok(canonical)
}

/// Validate a user-supplied catalog file or directory path against default allowed data roots.
pub fn validate_catalog_path(raw: &str) -> Result<PathBuf, String> {
    let allowed_roots = crate::security::allowed_data_roots(None, true);
    validate_catalog_path_confined(raw, &allowed_roots)
}

fn is_hdf5_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("hdf5") || e.eq_ignore_ascii_case("h5"))
}

fn is_csv_path(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| {
        e.eq_ignore_ascii_case("csv")
            || e.eq_ignore_ascii_case("tsv")
            || e.eq_ignore_ascii_case("tab")
    })
}

const CATALOG_BRIDGE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);
const MIN_CATALOG_BRIDGE_STDOUT_BYTES: usize = 32 * 1024 * 1024; // 32 MiB floor (inspect / small loads)
const MAX_CATALOG_BRIDGE_STDOUT_BYTES: usize = 512 * 1024 * 1024; // 512 MiB hard ceiling (500k rows × wide catalogs)
const EXTRACT_STDOUT_BYTES_PER_ROW: usize = 1024; // ~40-50 JSON float64 columns + row_ids per row
const MAX_CATALOG_BRIDGE_STDERR_BYTES: usize = 256 * 1024; // 256 KiB

fn catalog_bridge_stdout_limit_bytes(max_rows: Option<usize>) -> usize {
    match max_rows {
        Some(rows) => rows
            .saturating_mul(EXTRACT_STDOUT_BYTES_PER_ROW)
            .clamp(MIN_CATALOG_BRIDGE_STDOUT_BYTES, MAX_CATALOG_BRIDGE_STDOUT_BYTES),
        None => MIN_CATALOG_BRIDGE_STDOUT_BYTES,
    }
}

async fn read_bounded_stream<R: tokio::io::AsyncRead + Unpin>(
    mut reader: R,
    limit: usize,
) -> Result<(Vec<u8>, bool), std::io::Error> {
    use tokio::io::AsyncReadExt;
    let mut buf = Vec::with_capacity(limit.min(64 * 1024));
    let mut chunk = [0u8; 16384];
    let mut truncated = false;
    loop {
        let n = reader.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        let remaining = limit.saturating_sub(buf.len());
        if remaining > 0 {
            let take = n.min(remaining);
            buf.extend_from_slice(&chunk[..take]);
            if n > remaining {
                truncated = true;
            }
        } else {
            truncated = true;
        }
    }
    Ok((buf, truncated))
}

async fn run_command_bounded_bytes(
    program: &str,
    args: &[String],
    timeout: std::time::Duration,
    max_stdout_bytes: usize,
    max_stderr_bytes: usize,
) -> Result<Vec<u8>, String> {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    crate::security::prepare_isolated_subprocess(&mut cmd);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to launch {program} tng_catalog_bridge.py: {e}"))?;
    let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Catalog bridge stdout pipe unavailable".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Catalog bridge stderr pipe unavailable".to_string())?;

    let run_fut = async {
        let (out_res, err_res, status_res) = tokio::join!(
            read_bounded_stream(stdout, max_stdout_bytes),
            read_bounded_stream(stderr, max_stderr_bytes),
            child.wait()
        );
        let (stdout_bytes, stdout_truncated) =
            out_res.map_err(|e| format!("Failed reading catalog bridge stdout: {e}"))?;
        let (stderr_bytes, _) =
            err_res.map_err(|e| format!("Failed reading catalog bridge stderr: {e}"))?;
        let status = status_res.map_err(|e| format!("Failed waiting for catalog bridge: {e}"))?;
        Ok::<_, String>((status, stdout_bytes, stdout_truncated, stderr_bytes))
    };

    let (status, stdout_bytes, stdout_truncated, stderr_bytes) =
        match tokio::time::timeout(timeout, run_fut).await {
            Ok(inner) => {
                pg_guard.disarm();
                inner?
            }
            Err(_) => {
                pg_guard.kill_now();
                let _ = child.kill().await;
                let _ = child.wait().await;
                return Err(format!(
                    "Catalog HDF5 bridge timed out after {}s",
                    timeout.as_secs()
                ));
            }
        };

    if !status.success() {
        let err = String::from_utf8_lossy(&stderr_bytes);
        return Err(format!("Catalog HDF5 bridge error: {}", err.trim()));
    }

    if stdout_truncated {
        return Err(format!(
            "Catalog HDF5 bridge output exceeded maximum {} bytes",
            max_stdout_bytes
        ));
    }

    Ok(stdout_bytes)
}

#[cfg(test)]
async fn run_command_bounded(
    program: &str,
    args: &[String],
    timeout: std::time::Duration,
    max_stdout_bytes: usize,
    max_stderr_bytes: usize,
) -> Result<serde_json::Value, String> {
    let stdout_bytes =
        run_command_bounded_bytes(program, args, timeout, max_stdout_bytes, max_stderr_bytes)
            .await?;
    serde_json::from_slice(&stdout_bytes)
        .map_err(|e| format!("Invalid JSON from tng_catalog_bridge.py: {e}"))
}

fn run_catalog_bridge_bytes(args: &[String], max_stdout_bytes: usize) -> Result<Vec<u8>, String> {
    let bridge = locate_catalog_bridge_script().ok_or_else(|| {
        "Could not locate scripts/tng_catalog_bridge.py; set CGS_CATALOG_BRIDGE".to_string()
    })?;
    let python = resolve_python_executable();
    let mut full_args = Vec::with_capacity(args.len() + 1);
    full_args.push(bridge.to_string_lossy().into_owned());
    full_args.extend_from_slice(args);
    let handle = tokio::runtime::Handle::try_current()
        .map_err(|_| "Catalog HDF5 bridge requires an active Tokio runtime".to_string())?;
    handle.block_on(run_command_bounded_bytes(
        &python,
        &full_args,
        CATALOG_BRIDGE_TIMEOUT,
        max_stdout_bytes,
        MAX_CATALOG_BRIDGE_STDERR_BYTES,
    ))
}

fn run_catalog_bridge(args: &[String], max_stdout_bytes: usize) -> Result<serde_json::Value, String> {
    let stdout_bytes = run_catalog_bridge_bytes(args, max_stdout_bytes)?;
    serde_json::from_slice(&stdout_bytes)
        .map_err(|e| format!("Invalid JSON from tng_catalog_bridge.py: {e}"))
}

fn redact_path_in_error(err: String, path: &Path) -> String {
    let raw = path.to_string_lossy();
    let label = sanitized_file_label(path);
    if raw.is_empty() || raw.as_ref() == label {
        err
    } else {
        err.replace(raw.as_ref(), &label)
    }
}

fn inspect_csv_file(path: &Path) -> Result<serde_json::Value, String> {
    let t0 = std::time::Instant::now();
    let tbl = load_csv_catalog(path).map_err(|e| redact_path_in_error(e, path))?;
    let size_bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let datasets: Vec<serde_json::Value> = tbl
        .columns
        .iter()
        .take(120)
        .map(|c| {
            serde_json::json!({
                "name": c.meta.key,
                "shape": [tbl.row_count],
                "dtype": format!("{:?}", c.meta.dtype).to_ascii_lowercase(),
                "unit": c.meta.unit,
            })
        })
        .collect();
    Ok(serde_json::json!({
        "path": sanitized_file_label(path),
        "name": tbl.name,
        "format": "csv",
        "family": tbl.family,
        "family_label": tbl.family.display_name(),
        "default_group": "/",
        "snapshot_num": tbl.snapshot_num,
        "available_snapshots": [],
        "available_groups": [],
        "id_dataset": tbl.id_column,
        "row_count": tbl.row_count,
        "datasets": datasets,
        "size_bytes": size_bytes,
        "inspect_ms": (t0.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0,
    }))
}

fn validate_catalog_child(child: &Path, allowed_roots: &[PathBuf]) -> Result<PathBuf, String> {
    let label = sanitized_file_label(child);
    if child
        .file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|n| n.starts_with('-'))
    {
        return Err(format!(
            "Invalid catalog path '{label}': filename starting with '-' is not permitted"
        ));
    }
    let canonical = std::fs::canonicalize(child)
        .map_err(|e| format!("Catalog path '{label}' not found or inaccessible: {e}"))?;
    if !crate::security::is_within_allowed_roots(&canonical, allowed_roots) {
        return Err(format!("Catalog path '{label}' is outside allowed data roots"));
    }
    if canonical
        .file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|n| n.starts_with('-'))
    {
        return Err(format!(
            "Invalid catalog path '{label}': filename starting with '-' is not permitted"
        ));
    }
    if !canonical.is_file() {
        return Err(format!("Catalog path '{label}' must be a readable file"));
    }
    if !(is_hdf5_path(&canonical) || is_csv_path(&canonical)) {
        return Err(format!(
            "Unsupported catalog extension for '{label}'. Supported: .hdf5, .h5, .csv, .tsv"
        ));
    }
    Ok(canonical)
}

fn redact_inspect_path(val: &mut serde_json::Value, path: &Path) {
    if let Some(obj) = val.as_object_mut() {
        obj.insert(
            "path".to_string(),
            serde_json::Value::String(sanitized_file_label(path)),
        );
    }
}

/// Redact canonical host directory prefixes from [`JoinedCatalogSummary::path`]
/// before returning [`CatalogColumnsOverview`] over HTTP, while preserving
/// virtual `demo://` URIs and keeping full paths server-side for append dedup.
fn redact_catalog_overview_paths(mut overview: CatalogColumnsOverview) -> CatalogColumnsOverview {
    for summary in &mut overview.catalogs {
        if !summary.path.starts_with("demo://") {
            summary.path = sanitized_file_label(Path::new(&summary.path));
        }
    }
    overview
}

fn inspect_catalog_blocking(
    raw_path: &str,
    allowed_roots: &[PathBuf],
) -> Result<serde_json::Value, String> {
    let canonical = validate_catalog_path_confined(raw_path, allowed_roots)?;
    if canonical.is_file() {
        if is_csv_path(&canonical) {
            return inspect_csv_file(&canonical);
        }
        let mut val = run_catalog_bridge(
            &[format!("--inspect={}", canonical.to_string_lossy())],
            catalog_bridge_stdout_limit_bytes(None),
        )?;
        redact_inspect_path(&mut val, &canonical);
        if let Some(fam_str) = val.get("family").and_then(|v| v.as_str()) {
            let fam = CatalogFamily::from_str_loose(fam_str);
            if let Some(obj) = val.as_object_mut() {
                obj.insert(
                    "family_label".to_string(),
                    serde_json::Value::String(fam.display_name().to_string()),
                );
            }
        }
        return Ok(val);
    }

    // Directory inspection: scan HDF5 and CSV/TSV catalog files confined to allowed_roots
    let t0 = std::time::Instant::now();
    let mut paths: Vec<PathBuf> = std::fs::read_dir(&canonical)
        .map_err(|e| {
            format!(
                "Cannot read directory '{}': {e}",
                sanitized_file_label(&canonical)
            )
        })?
        .filter_map(|e| e.ok().map(|de| de.path()))
        .filter_map(|p| validate_catalog_child(&p, allowed_roots).ok())
        .filter(|p| p.is_file() && (is_hdf5_path(p) || is_csv_path(p)))
        .collect();
    paths.sort();
    let mut entries = Vec::with_capacity(paths.len().min(48));

    for p in paths.into_iter().take(48) {
        let item = if is_csv_path(&p) {
            inspect_csv_file(&p)
        } else {
            run_catalog_bridge(
                &[format!("--inspect={}", p.to_string_lossy())],
                catalog_bridge_stdout_limit_bytes(None),
            )
            .map(|mut v| {
                redact_inspect_path(&mut v, &p);
                if let Some(fam_str) = v.get("family").and_then(|x| x.as_str()) {
                    let fam = CatalogFamily::from_str_loose(fam_str);
                    if let Some(obj) = v.as_object_mut() {
                        obj.insert(
                            "family_label".to_string(),
                            serde_json::Value::String(fam.display_name().to_string()),
                        );
                    }
                }
                v
            })
        };
        match item {
            Ok(v) => entries.push(v),
            Err(err) => entries.push(serde_json::json!({
                "path": sanitized_file_label(&p),
                "name": sanitized_file_label(&p),
                "error": err,
            })),
        }
    }

    Ok(serde_json::json!({
        "is_dir": true,
        "path": sanitized_file_label(&canonical),
        "file_count": entries.len(),
        "files": entries,
        "inspect_ms": (t0.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0,
    }))
}

fn build_extract_bridge_args(
    path: &Path,
    snapshot: Option<i32>,
    group: Option<&str>,
    max_rows: usize,
) -> Vec<String> {
    let mut args = Vec::with_capacity(4);
    args.push(format!("--extract={}", path.to_string_lossy()));
    args.push(format!("--max-rows={max_rows}"));
    if let Some(snap) = snapshot {
        args.push(format!("--snapshot={snap}"));
    }
    if let Some(grp) = group.map(str::trim).filter(|s| !s.is_empty()) {
        args.push(format!("--group={grp}"));
    }
    args
}

fn build_table_from_bridge_payload(
    parsed: BridgeExtractPayload,
    path: &Path,
) -> Result<CatalogTable, String> {
    let expected_rows = parsed.row_ids.len();
    let label = sanitized_file_label(path);
    if parsed.row_count != expected_rows {
        return Err(format!(
            "Malformed extract response for '{label}': row_count ({}) does not match row_ids length ({expected_rows})",
            parsed.row_count
        ));
    }

    let family = CatalogFamily::from_str_loose(&parsed.family);
    let mut columns: Vec<CatalogColumn> = Vec::with_capacity(parsed.columns.len());
    for c in parsed.columns {
        if c.values.len() != expected_rows {
            return Err(format!(
                "Malformed extract response for '{label}': column '{}' length ({}) does not match row_ids length ({expected_rows})",
                c.key,
                c.values.len()
            ));
        }
        let vals: Vec<f64> = c
            .values
            .into_iter()
            .map(|opt| opt.unwrap_or(f64::NAN))
            .collect();
        let unit = if c.unit.trim().is_empty() {
            None
        } else {
            Some(c.unit)
        };
        columns.push(CatalogColumn::from_f64(c.key, family, vals, unit, None));
    }

    let id = match parsed
        .group
        .as_deref()
        .map(|g| g.trim().trim_matches('/'))
        .filter(|g| !g.is_empty())
    {
        Some(g) => format!("{}:{}:{}", family.short_prefix(), parsed.name, g),
        None => format!("{}:{}", family.short_prefix(), parsed.name),
    };

    Ok(CatalogTable {
        id,
        name: parsed.name,
        path: parsed.path,
        family,
        snapshot_num: parsed.snapshot_num,
        id_column: parsed.id_column,
        row_ids: parsed.row_ids,
        row_count: expected_rows,
        columns,
    })
}

fn load_single_hdf5_table(
    path: &Path,
    snapshot: Option<i32>,
    group: Option<&str>,
    max_rows: usize,
) -> Result<CatalogTable, String> {
    let args = build_extract_bridge_args(path, snapshot, group, max_rows);

    // Deserialize directly from raw bridge stdout bytes into BridgeExtractPayload
    // without building an intermediate serde_json::Value DOM tree.
    let raw_bytes =
        run_catalog_bridge_bytes(&args, catalog_bridge_stdout_limit_bytes(Some(max_rows)))?;
    let parsed: BridgeExtractPayload = serde_json::from_slice(&raw_bytes).map_err(|e| {
        format!(
            "Malformed extract response for '{}': {e}",
            sanitized_file_label(path)
        )
    })?;

    build_table_from_bridge_payload(parsed, path)
}

fn load_catalog_tables_blocking(
    req: &CatalogLoadRequest,
    allowed_roots: &[PathBuf],
) -> Result<Vec<CatalogTable>, String> {
    if let Some(bundle) = req.demo_bundle.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        return match bundle.to_ascii_lowercase().as_str() {
            "tng50-supp" | "tng50" | "demo" => Ok(build_demo_tng50_bundle()),
            other => Err(format!(
                "Unknown demo_bundle '{other}'. Supported: 'tng50-supp'"
            )),
        };
    }

    if req.paths.is_empty() {
        return Err("Provide at least one path in 'paths' or set 'demo_bundle': 'tng50-supp'".to_string());
    }
    if req.paths.len() > MAX_CATALOG_FILES {
        return Err(format!(
            "Too many catalog paths: {} (maximum {MAX_CATALOG_FILES})",
            req.paths.len()
        ));
    }

    let max_rows = req.max_rows.unwrap_or(100_000).clamp(10, 500_000);
    let init_cap = req.paths.len().min(MAX_CATALOG_FILES);
    let mut expanded_files: Vec<PathBuf> = Vec::with_capacity(init_cap);
    let mut seen_files: HashSet<PathBuf> = HashSet::with_capacity(init_cap);
    for raw in &req.paths {
        let canonical = validate_catalog_path_confined(raw, allowed_roots)?;
        if canonical.is_dir() {
            let mut children: Vec<PathBuf> = std::fs::read_dir(&canonical)
                .map_err(|e| {
                    format!(
                        "Cannot read directory '{}': {e}",
                        sanitized_file_label(&canonical)
                    )
                })?
                .filter_map(|e| e.ok().map(|de| de.path()))
                .filter(|p| p.is_file() && (is_hdf5_path(p) || is_csv_path(p)))
                .collect();
            children.sort();
            if children.is_empty() {
                return Err(format!(
                    "No .hdf5, .h5, .csv, or .tsv catalog files found in '{}'",
                    sanitized_file_label(&canonical)
                ));
            }
            for child in children {
                let child_canonical = validate_catalog_child(&child, allowed_roots)?;
                if seen_files.insert(child_canonical.clone()) {
                    if expanded_files.len() >= MAX_CATALOG_FILES {
                        return Err(format!(
                            "Too many catalog files after expanding directories (maximum {MAX_CATALOG_FILES})"
                        ));
                    }
                    expanded_files.push(child_canonical);
                }
            }
        } else if seen_files.insert(canonical.clone()) {
            if expanded_files.len() >= MAX_CATALOG_FILES {
                return Err(format!(
                    "Too many catalog files after expanding directories (maximum {MAX_CATALOG_FILES})"
                ));
            }
            expanded_files.push(canonical);
        }
    }

    let mut tables = Vec::with_capacity(expanded_files.len());
    for file_path in expanded_files {
        let tbl = if is_csv_path(&file_path) {
            load_csv_catalog(&file_path).map_err(|e| redact_path_in_error(e, &file_path))?
        } else {
            load_single_hdf5_table(&file_path, req.snapshot, req.group.as_deref(), max_rows)?
        };
        tables.push(tbl);
    }

    Ok(tables)
}

pub async fn catalog_inspect_handler(
    State(state): State<AppState>,
    Json(req): Json<CatalogInspectRequest>,
) -> Response {
    let path = req.path;
    let allowed_roots = crate::security::allowed_data_roots(Some(state.cache.root()), true);
    let res = tokio::task::spawn_blocking(move || inspect_catalog_blocking(&path, &allowed_roots))
        .await;
    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Catalog inspect worker failed: {e}") })),
        )
            .into_response(),
    }
}

pub async fn catalog_load_handler(
    State(state): State<AppState>,
    Json(req): Json<CatalogLoadRequest>,
) -> Response {
    let allowed_roots = crate::security::allowed_data_roots(Some(state.cache.root()), true);
    let mutation_guard = state.catalog_mutation_lock.clone().lock_owned().await;
    let res = tokio::task::spawn_blocking(move || -> Result<_, String> {
        let _mutation_guard = mutation_guard;
        let new_tables = load_catalog_tables_blocking(&req, &allowed_roots)?;
        let mut combined = if req.append {
            let existing = state
                .catalog_store
                .read()
                .map_err(|_| "Catalog store lock poisoned".to_string())?;
            existing.tables.clone()
        } else {
            Vec::new()
        };

        // Deduplicate by canonical path + snapshot + table id (includes group) + id_column when appending
        for tbl in new_tables {
            if let Some(pos) = combined.iter().position(|t| {
                t.path == tbl.path
                    && t.snapshot_num == tbl.snapshot_num
                    && t.id == tbl.id
                    && t.id_column == tbl.id_column
            }) {
                combined[pos] = tbl;
            } else {
                combined.push(tbl);
            }
        }

        let joined = JoinedCatalogStore::join_tables(combined, req.join_mode)?;
        let overview = redact_catalog_overview_paths(joined.overview());
        let mut guard = state
            .catalog_store
            .write()
            .map_err(|_| "Catalog store lock poisoned".to_string())?;
        *guard = joined;
        Ok(overview)
    })
    .await;

    match res {
        Ok(Ok(overview)) => (StatusCode::OK, Json(overview)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Catalog load worker failed: {e}") })),
        )
            .into_response(),
    }
}

pub async fn catalog_columns_handler(State(state): State<AppState>) -> Response {
    // Drop the RwLock read guard before JSON serialization.
    let overview = match state.catalog_store.read() {
        Ok(guard) => redact_catalog_overview_paths(guard.overview()),
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "Catalog store lock poisoned" })),
            )
                .into_response();
        }
    };
    (StatusCode::OK, Json(overview)).into_response()
}


pub async fn catalog_query_handler(
    State(state): State<AppState>,
    Json(req): Json<ScatterQueryRequest>,
) -> Response {
    let store_arc = state.catalog_store.clone();
    let res = tokio::task::spawn_blocking(move || {
        let guard = store_arc
            .read()
            .map_err(|_| "Catalog store lock poisoned".to_string())?;
        if guard.is_empty() {
            return Err("No supplementary catalogs are loaded in this session".to_string());
        }
        guard.query_scatter(&req)
    })
    .await;

    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Catalog query worker failed: {e}") })),
        )
            .into_response(),
    }
}

pub async fn catalog_subhalo_dossier_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<i64>,
) -> Response {
    // Drop the RwLock read guard before JSON serialization.
    let dossier_opt = match state.catalog_store.read() {
        Ok(guard) => guard.get_subhalo_dossier(id),
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "Catalog store lock poisoned" })),
            )
                .into_response();
        }
    };
    match dossier_opt {
        Some(dossier) => (StatusCode::OK, Json(dossier)).into_response(),
        None => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Subhalo ID {id} not found in joined catalogs") })),
        )
            .into_response(),
    }
}


pub async fn catalog_clear_handler(State(state): State<AppState>) -> Response {
    let _mutation_guard = state.catalog_mutation_lock.lock().await;
    // Drop the exclusive write lock immediately after clearing.
    match state.catalog_store.write() {
        Ok(mut guard) => {
            guard.clear();
        }
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "Catalog store lock poisoned" })),
            )
                .into_response();
        }
    }
    (
        StatusCode::OK,
        Json(CatalogClearResponse {
            status: "cleared",
            loaded_count: 0,
        }),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[test]
    fn validate_catalog_path_blocks_traversal_and_bad_extensions() {
        assert!(validate_catalog_path("").is_err());
        assert!(validate_catalog_path("/tmp/../etc/passwd").is_err());
        assert!(validate_catalog_path("foo\0bar.hdf5").is_err());
    }

    #[tokio::test]
    async fn api_catalog_end_to_end_demo_bundle_query_dossier_clear() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-cat-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state);

        // 1. Load built-in Demo TNG50-1 Supplementary Bundle
        let load_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"demo_bundle":"tng50-supp"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(load_resp.status(), StatusCode::OK);
        let load_json: serde_json::Value = serde_json::from_slice(
            &load_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(load_json["loaded_count"].as_u64().unwrap(), 5);
        assert_eq!(load_json["row_count"].as_u64().unwrap(), 500);

        // 2. GET /api/catalog/columns
        let cols_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/catalog/columns")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cols_resp.status(), StatusCode::OK);
        let cols_json: serde_json::Value = serde_json::from_slice(
            &cols_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!(cols_json["columns"].as_array().unwrap().len() >= 25);

        // 3. POST /api/catalog/query
        let q_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/query")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "x_col": "CircAbove07Frac",
                            "y_col": "log_mh2_mhi",
                            "color_col": "ExSituFrac",
                            "max_points": 500
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(q_resp.status(), StatusCode::OK);
        let q_json: serde_json::Value = serde_json::from_slice(
            &q_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(q_json["total_matched"].as_u64().unwrap(), 500);
        assert!(q_json["pearson_r"].as_f64().unwrap() > 0.5);
        assert!(q_json["spearman_rho"].as_f64().unwrap() > 0.5);

        // 4. GET /api/catalog/subhalo/488530
        let dos_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/catalog/subhalo/488530")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(dos_resp.status(), StatusCode::OK);
        let dos_json: serde_json::Value = serde_json::from_slice(
            &dos_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(dos_json["subhalo_id"].as_i64().unwrap(), 488530);
        assert_eq!(dos_json["groups"].as_array().unwrap().len(), 5);

        // 5. Path traversal on /api/catalog/inspect -> 400
        let bad_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/inspect")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"path":"/tmp/../etc/passwd"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        // 6. Inspect + load real CSV file
        let csv_path = tmp.join("fire2_sample.csv");
        std::fs::write(
            &csv_path,
            "SubfindID,formed_mass_Msun,mean_SFR_Msun_per_yr\n1,1.5e10,3.2\n2,2.8e10,5.1\n3,4.1e10,6.8\n",
        )
        .unwrap();
        let insp_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/inspect")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "path": csv_path.to_string_lossy() }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(insp_resp.status(), StatusCode::OK);
        let insp_json: serde_json::Value = serde_json::from_slice(
            &insp_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(insp_json["family"].as_str().unwrap(), "Fire2Catalog");

        // 7. POST /api/catalog/clear
        let clr_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/clear")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(clr_resp.status(), StatusCode::OK);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn catalog_bridge_enforces_timeout_and_kills_hung_subprocess() {
        let start = std::time::Instant::now();
        let args = vec![
            "-I".to_string(),
            "-c".to_string(),
            "import time; time.sleep(60)".to_string(),
        ];
        let res = super::run_command_bounded(
            "python3",
            &args,
            std::time::Duration::from_millis(150),
            64 * 1024,
            16 * 1024,
        )
        .await;
        let err = res.expect_err("hung subprocess must time out");
        assert!(
            err.contains("timed out"),
            "expected timeout error message, got: {err}"
        );
        // The hung child sleeps 60 s: returning in under half that proves the deadline fired
        // (a tight wall-clock bound here flaked on loaded machines, #2776).
        assert!(
            start.elapsed() < std::time::Duration::from_secs(30),
            "bounded timeout should abort hung subprocess promptly"
        );
    }

    #[tokio::test]
    async fn catalog_bridge_caps_stdout_and_stderr_output() {
        let stdout_args = vec![
            "-I".to_string(),
            "-c".to_string(),
            "print('a' * 20000)".to_string(),
        ];
        let stdout_err = super::run_command_bounded(
            "python3",
            &stdout_args,
            std::time::Duration::from_secs(5),
            1024,
            1024,
        )
        .await
        .expect_err("oversized stdout must be rejected");
        assert!(
            stdout_err.contains("exceeded maximum 1024 bytes"),
            "expected stdout cap error, got: {stdout_err}"
        );

        let stderr_args = vec![
            "-I".to_string(),
            "-c".to_string(),
            "import sys; sys.stderr.write('e' * 20000); sys.exit(1)".to_string(),
        ];
        let stderr_err = super::run_command_bounded(
            "python3",
            &stderr_args,
            std::time::Duration::from_secs(5),
            1024,
            256,
        )
        .await
        .expect_err("non-zero exit must return error");
        assert!(
            stderr_err.len() < 512,
            "stderr error message should be capped by max_stderr_bytes, got len {}",
            stderr_err.len()
        );
    }

    #[test]
    fn catalog_bridge_stdout_limit_scales_for_large_max_rows_and_stays_bounded() {
        // Inspect and small loads keep the 32 MiB floor.
        assert_eq!(
            catalog_bridge_stdout_limit_bytes(None),
            MIN_CATALOG_BRIDGE_STDOUT_BYTES
        );
        assert_eq!(
            catalog_bridge_stdout_limit_bytes(Some(10)),
            MIN_CATALOG_BRIDGE_STDOUT_BYTES
        );

        // Default 100k-row load accommodates ~20+ numeric JSON columns without truncation.
        let default_100k = catalog_bridge_stdout_limit_bytes(Some(100_000));
        assert!(
            default_100k >= 96 * 1024 * 1024,
            "100k-row stdout cap should comfortably exceed 96 MiB, got {default_100k}"
        );

        // Maximum 500k-row load accommodates wide catalogs (~40+ columns) without truncation.
        let max_500k = catalog_bridge_stdout_limit_bytes(Some(500_000));
        assert!(
            (480 * 1024 * 1024..=MAX_CATALOG_BRIDGE_STDOUT_BYTES).contains(&max_500k),
            "500k-row stdout cap should be between 480 MiB and 512 MiB, got {max_500k}"
        );

        // Extreme inputs saturate cleanly at the hard ceiling.
        assert_eq!(
            catalog_bridge_stdout_limit_bytes(Some(usize::MAX)),
            MAX_CATALOG_BRIDGE_STDOUT_BYTES
        );
    }

    #[test]
    fn catalog_path_redaction_and_paths_cap() {
        // 1. Missing path under '~/' must not leak expanded $HOME / %USERPROFILE% directory
        let err = validate_catalog_path("~/definitely_nonexistent_w57_catalog.csv")
            .expect_err("nonexistent catalog path should fail");
        for var in ["HOME", "USERPROFILE"] {
            if let Ok(home) = std::env::var(var) {
                if !home.is_empty() && home != "/" {
                    assert!(
                        !err.contains(&home),
                        "error message must not leak {var} ({home}): {err}"
                    );
                }
            }
        }
        assert!(err.contains("definitely_nonexistent_w57_catalog.csv"));

        // 2. req.paths.len() > MAX_CATALOG_FILES is rejected immediately
        let req = CatalogLoadRequest {
            paths: (0..25).map(|i| format!("/tmp/cat_{i}.csv")).collect(),
            snapshot: None,
            group: None,
            join_mode: JoinMode::Inner,
            append: false,
            demo_bundle: None,
            max_rows: None,
        };
        let allowed_roots = crate::security::allowed_data_roots(None, true);
        let cap_err = load_catalog_tables_blocking(&req, &allowed_roots)
            .expect_err("more than MAX_CATALOG_FILES paths must be rejected");
        assert!(
            cap_err.contains("Too many catalog paths"),
            "expected path count cap error, got: {cap_err}"
        );

        // 3. Expanded directories exceeding MAX_CATALOG_FILES unique files must error, not truncate
        let tmp_dir = std::env::temp_dir().join("cgs-w57-catalog-expand-cap");
        let _ = std::fs::remove_dir_all(&tmp_dir);
        let dir_a = tmp_dir.join("dir_a");
        let dir_b = tmp_dir.join("dir_b");
        std::fs::create_dir_all(&dir_a).unwrap();
        std::fs::create_dir_all(&dir_b).unwrap();
        for i in 0..13 {
            std::fs::write(dir_a.join(format!("a_{i:02}.csv")), "SubhaloID,Val\n1,2.0\n").unwrap();
            std::fs::write(dir_b.join(format!("b_{i:02}.csv")), "SubhaloID,Val\n1,3.0\n").unwrap();
        }
        let expand_req = CatalogLoadRequest {
            paths: vec![
                dir_a.to_string_lossy().into_owned(),
                dir_b.to_string_lossy().into_owned(),
            ],
            snapshot: None,
            group: None,
            join_mode: JoinMode::Inner,
            append: false,
            demo_bundle: None,
            max_rows: None,
        };
        let expand_err = load_catalog_tables_blocking(&expand_req, &allowed_roots)
            .expect_err("expanded unique files > MAX_CATALOG_FILES must be rejected");
        assert!(
            expand_err.contains("Too many catalog files"),
            "expected expanded file count cap error, got: {expand_err}"
        );
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn catalog_path_confinement_blocks_escapes_leading_dash_and_redacts_inspect_paths() {
        let base = std::env::temp_dir().join(format!(
            "cgs-w72g-catalog-confine-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let allowed_dir = base.join("allowed");
        let outside_dir = base.join("outside");
        std::fs::create_dir_all(&allowed_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        let ok_csv = allowed_dir.join("good.csv");
        let dash_csv = allowed_dir.join("-evil.csv");
        let outside_csv = outside_dir.join("secret.csv");
        std::fs::write(&ok_csv, "SubhaloID,Val\n1,2.5\n").unwrap();
        std::fs::write(&dash_csv, "SubhaloID,Val\n1,9.9\n").unwrap();
        std::fs::write(&outside_csv, "SubhaloID,Val\n1,42.0\n").unwrap();

        let allowed_roots = vec![std::fs::canonicalize(&allowed_dir).unwrap()];

        // 1. Inside allowed root succeeds
        assert!(validate_catalog_path_confined(ok_csv.to_str().unwrap(), &allowed_roots).is_ok());

        // 2. Outside allowed root is rejected
        let out_err = validate_catalog_path_confined(outside_csv.to_str().unwrap(), &allowed_roots)
            .expect_err("outside path must be rejected");
        assert!(
            out_err.contains("outside allowed data roots"),
            "unexpected error: {out_err}"
        );

        // 3. Leading '-' filename is rejected
        let dash_err = validate_catalog_path_confined(dash_csv.to_str().unwrap(), &allowed_roots)
            .expect_err("leading dash filename must be rejected");
        assert!(
            dash_err.contains("starting with '-'"),
            "unexpected error: {dash_err}"
        );

        // 4. Inspect redacts host directory prefixes for both file and directory responses
        let file_insp = inspect_catalog_blocking(ok_csv.to_str().unwrap(), &allowed_roots).unwrap();
        assert_eq!(file_insp["path"].as_str().unwrap(), "good.csv");
        let dir_insp =
            inspect_catalog_blocking(allowed_dir.to_str().unwrap(), &allowed_roots).unwrap();
        assert_eq!(dir_insp["path"].as_str().unwrap(), "allowed");
        assert_eq!(dir_insp["file_count"].as_u64().unwrap(), 1);
        assert_eq!(dir_insp["files"][0]["path"].as_str().unwrap(), "good.csv");

        // 5. Symlink escape inside allowed dir is rejected on direct access and directory expansion
        #[cfg(unix)]
        {
            let escape_link = allowed_dir.join("escape.csv");
            std::os::unix::fs::symlink(&outside_csv, &escape_link).unwrap();
            let sym_err =
                validate_catalog_path_confined(escape_link.to_str().unwrap(), &allowed_roots)
                    .expect_err("symlink escaping allowed roots must be rejected");
            assert!(sym_err.contains("outside allowed data roots"));

            let load_req = CatalogLoadRequest {
                paths: vec![allowed_dir.to_string_lossy().into_owned()],
                snapshot: None,
                group: None,
                join_mode: JoinMode::Inner,
                append: false,
                demo_bundle: None,
                max_rows: None,
            };
            let expand_err = load_catalog_tables_blocking(&load_req, &allowed_roots)
                .expect_err("directory expansion with escaping symlink must fail");
            assert!(
                expand_err.contains("outside allowed data roots")
                    || expand_err.contains("starting with '-'"),
                "unexpected expansion error: {expand_err}"
            );
        }

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn catalog_extension_predicates_are_case_insensitive() {
        assert!(is_hdf5_path(Path::new("subhalo.HDF5")));
        assert!(is_hdf5_path(Path::new("subhalo.H5")));
        assert!(!is_hdf5_path(Path::new("subhalo.csv")));
        assert!(is_csv_path(Path::new("catalog.CSV")));
        assert!(is_csv_path(Path::new("catalog.TSV")));
        assert!(is_csv_path(Path::new("catalog.TAB")));
        assert!(!is_csv_path(Path::new("catalog.h5")));
    }

    #[test]
    fn build_extract_bridge_args_binds_values_with_equals_against_option_injection() {
        let args = build_extract_bridge_args(
            Path::new("/data/-evil.hdf5"),
            Some(99),
            Some("--generate-demo-tng-bundle"),
            1000,
        );
        assert_eq!(
            args,
            vec![
                "--extract=/data/-evil.hdf5",
                "--max-rows=1000",
                "--snapshot=99",
                "--group=--generate-demo-tng-bundle",
            ]
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn run_command_bounded_bytes_scrubs_secrets_and_kills_process_group_on_timeout() {
        // Verify child does not inherit server secrets set in the parent process
        const TEST_KEY: &str = "CGS_R5_CATALOG_API_KEY";
        assert!(crate::terminal_api::should_redact_env_key(TEST_KEY));
        std::env::set_var(TEST_KEY, "catalog-bridge-secret");
        let out = run_command_bounded_bytes(
            "sh",
            &[
                "-c".to_string(),
                "printf '%s|%s|%s' \"${CGS_R5_CATALOG_API_KEY:-unset}\" \"${CGS_AUTH_TOKEN:-unset}\" \"${ANTHROPIC_API_KEY:-unset}\""
                    .to_string(),
            ],
            std::time::Duration::from_secs(5),
            1024,
            1024,
        )
        .await
        .expect("env probe should succeed");
        std::env::remove_var(TEST_KEY);
        assert_eq!(String::from_utf8_lossy(&out), "unset|unset|unset");

        // Verify timeout kills forked grandchild in the isolated process group
        let tmp = crate::test_temp::unique_test_dir("cgs-cat-pg-kill");
        std::fs::create_dir_all(&tmp).unwrap();
        let pid_file = tmp.join("grandchild.pid");
        let script = format!(
            "sleep 30 & echo $! > '{}'; wait",
            pid_file.to_string_lossy()
        );
        let err = run_command_bounded_bytes(
            "sh",
            &["-c".to_string(), script],
            std::time::Duration::from_millis(250),
            1024,
            1024,
        )
        .await
        .expect_err("sleeping bridge must time out");
        assert!(err.contains("timed out"), "unexpected err: {err}");

        if let Ok(raw_pid) = std::fs::read_to_string(&pid_file) {
            if let Ok(gpid) = raw_pid.trim().parse::<i32>() {
                extern "C" {
                    fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
                }
                let mut alive = true;
                for _ in 0..20 {
                    if unsafe { kill(gpid, 0) } != 0 {
                        alive = false;
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(25)).await;
                }
                assert!(!alive, "grandchild pid {gpid} must be terminated on timeout");
            }
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_catalog_load_and_columns_redact_host_paths_while_preserving_append_dedup() {
        let tmp = crate::test_temp::unique_test_dir("cgs-r6-catalog-path-redact");
        let dir_a = tmp.join("secret_host_dir_a");
        let dir_b = tmp.join("secret_host_dir_b");
        std::fs::create_dir_all(&dir_a).unwrap();
        std::fs::create_dir_all(&dir_b).unwrap();

        let csv_a = dir_a.join("good.csv");
        let csv_b = dir_b.join("good.csv");
        std::fs::write(&csv_a, "SubhaloID,ValA\n1,2.5\n2,4.5\n").unwrap();
        std::fs::write(&csv_b, "SubhaloID,ValB\n1,10.0\n2,20.0\n").unwrap();

        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state);

        // 1. POST /api/catalog/load must redact host directory prefix in catalogs[0].path
        let load_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "paths": [csv_a.to_string_lossy().as_ref()],
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(load_resp.status(), StatusCode::OK);
        let load_bytes = load_resp.into_body().collect().await.unwrap().to_bytes();
        let load_raw = String::from_utf8_lossy(&load_bytes);
        assert!(
            !load_raw.contains("secret_host_dir_a"),
            "POST /api/catalog/load leaked host directory: {load_raw}"
        );
        let load_json: serde_json::Value = serde_json::from_slice(&load_bytes).unwrap();
        assert_eq!(load_json["loaded_count"].as_u64().unwrap(), 1);
        assert_eq!(load_json["catalogs"][0]["path"].as_str().unwrap(), "good.csv");

        // 2. GET /api/catalog/columns must also redact host directory prefix
        let cols_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/catalog/columns")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cols_resp.status(), StatusCode::OK);
        let cols_bytes = cols_resp.into_body().collect().await.unwrap().to_bytes();
        let cols_raw = String::from_utf8_lossy(&cols_bytes);
        assert!(
            !cols_raw.contains("secret_host_dir_a"),
            "GET /api/catalog/columns leaked host directory: {cols_raw}"
        );
        let cols_json: serde_json::Value = serde_json::from_slice(&cols_bytes).unwrap();
        assert_eq!(cols_json["catalogs"][0]["path"].as_str().unwrap(), "good.csv");

        // 3. Re-appending the same canonical file deduplicates server-side (still 1 table)
        let dedup_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "paths": [csv_a.to_string_lossy().as_ref()],
                            "append": true,
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(dedup_resp.status(), StatusCode::OK);
        let dedup_json: serde_json::Value = serde_json::from_slice(
            &dedup_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(dedup_json["loaded_count"].as_u64().unwrap(), 1);
        assert_eq!(dedup_json["catalogs"][0]["path"].as_str().unwrap(), "good.csv");

        // 4. Appending a different file with the same basename keeps both tables
        //    (internal canonical path dedup is preserved) while redacting both in JSON
        let append_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "paths": [csv_b.to_string_lossy().as_ref()],
                            "append": true,
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(append_resp.status(), StatusCode::OK);
        let append_bytes = append_resp.into_body().collect().await.unwrap().to_bytes();
        let append_raw = String::from_utf8_lossy(&append_bytes);
        assert!(
            !append_raw.contains("secret_host_dir_a") && !append_raw.contains("secret_host_dir_b"),
            "appended response leaked host directory: {append_raw}"
        );
        let append_json: serde_json::Value = serde_json::from_slice(&append_bytes).unwrap();
        assert_eq!(append_json["loaded_count"].as_u64().unwrap(), 2);
        assert_eq!(append_json["catalogs"][0]["path"].as_str().unwrap(), "good.csv");
        assert_eq!(append_json["catalogs"][1]["path"].as_str().unwrap(), "good.csv");

        // 5. Demo bundle keeps virtual demo:// URIs intact
        let demo_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"demo_bundle":"tng50-supp"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(demo_resp.status(), StatusCode::OK);
        let demo_json: serde_json::Value = serde_json::from_slice(
            &demo_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert!(
            demo_json["catalogs"][0]["path"]
                .as_str()
                .unwrap()
                .starts_with("demo://"),
            "demo bundle should preserve virtual demo:// URI"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_catalog_concurrent_append_loads_and_load_clear_serialize_cleanly() {
        let tmp = crate::test_temp::unique_test_dir("cgs-r15-catalog-race");
        std::fs::create_dir_all(&tmp).unwrap();
        let csv_a = tmp.join("a.csv");
        let csv_b = tmp.join("b.csv");
        std::fs::write(&csv_a, "SubfindID,ValA\n1,10.0\n2,20.0\n").unwrap();
        std::fs::write(&csv_b, "SubfindID,ValB\n1,100.0\n2,200.0\n").unwrap();

        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state);

        // Two concurrent append:true loads must both survive without clobbering each other
        for iter in 0..5 {
            let clr = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/catalog/clear")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(clr.status(), StatusCode::OK);

            let req_a = Request::builder()
                .method("POST")
                .uri("/api/catalog/load")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "paths": [csv_a.to_string_lossy().as_ref()],
                        "append": true,
                    })
                    .to_string(),
                ))
                .unwrap();
            let req_b = Request::builder()
                .method("POST")
                .uri("/api/catalog/load")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "paths": [csv_b.to_string_lossy().as_ref()],
                        "append": true,
                    })
                    .to_string(),
                ))
                .unwrap();

            let (resp_a, resp_b) = tokio::join!(app.clone().oneshot(req_a), app.clone().oneshot(req_b));
            assert_eq!(resp_a.unwrap().status(), StatusCode::OK);
            assert_eq!(resp_b.unwrap().status(), StatusCode::OK);

            let cols_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("GET")
                        .uri("/api/catalog/columns")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(cols_resp.status(), StatusCode::OK);
            let cols_json: serde_json::Value = serde_json::from_slice(
                &cols_resp.into_body().collect().await.unwrap().to_bytes(),
            )
            .unwrap();
            assert_eq!(
                cols_json["loaded_count"].as_u64().unwrap(),
                2,
                "iter {iter}: concurrent append:true load dropped a table: {cols_json}"
            );
            let col_keys: Vec<&str> = cols_json["columns"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|c| c["key"].as_str())
                .collect();
            assert!(col_keys.contains(&"ValA"), "iter {iter}: missing ValA");
            assert!(col_keys.contains(&"ValB"), "iter {iter}: missing ValB");
        }
    }

    #[tokio::test]
    async fn api_catalog_hdf5_inspect_load_multi_group_and_error_paths() {
        let python = resolve_python_executable();
        let has_h5py = std::process::Command::new(&python)
            .args(["-c", "import h5py, numpy"])
            .output()
            .is_ok_and(|o| o.status.success());
        if !has_h5py {
            if std::env::var_os("CGS_REQUIRE_H5").is_some() || std::env::var_os("CI").is_some() {
                panic!("CGS_REQUIRE_H5 or CI is set but h5py/numpy not available in {python}");
            }
            eprintln!("skipping HDF5 catalog API test (needs {python} with h5py + numpy)");
            return;
        }

        let tmp = crate::test_temp::unique_test_dir("cgs-r15-catalog-hdf5");
        std::fs::create_dir_all(&tmp).unwrap();
        let asm_h5 = tmp.join("stellar_assembly.hdf5");
        let fof_h5 = tmp.join("fof_subhalo_tab_099.0.hdf5");
        let py_script = format!(
            r#"
import h5py, numpy as np
with h5py.File({asm:?}, "w") as f:
    g = f.create_group("Snapshot_99")
    g.create_dataset("SubfindID", data=np.array([10, 20, 30], dtype=np.int64))
    g.create_dataset("StellarMassInSitu", data=np.array([1.2, 2.4, 3.6], dtype=np.float64))
    g.create_dataset("StellarMassExSitu", data=np.array([0.3, 0.6, 0.9], dtype=np.float64))
with h5py.File({fof:?}, "w") as f:
    hdr = f.create_group("Header")
    hdr.attrs["HubbleParam"] = 0.6774
    hdr.attrs["Time"] = 1.0
    sub = f.create_group("Subhalo")
    sub.create_dataset("SubfindID", data=np.array([10, 20, 30], dtype=np.int64))
    sub.create_dataset("SubhaloHalfmassRadStars", data=np.array([2.0, 4.0, 6.0], dtype=np.float64))
    sub.create_dataset("SubhaloBHMdot", data=np.array([0.001, 0.002, 0.003], dtype=np.float64))
    grp = f.create_group("Group")
    grp.create_dataset("GroupID", data=np.array([10, 20], dtype=np.int64))
    grp.create_dataset("Group_R_Mean200", data=np.array([100.0, 200.0], dtype=np.float64))
"#,
            asm = asm_h5.to_string_lossy(),
            fof = fof_h5.to_string_lossy(),
        );
        let gen = std::process::Command::new(&python)
            .args(["-c", &py_script])
            .output()
            .expect("generate synthetic HDF5");
        assert!(
            gen.status.success(),
            "python fixture generation failed: {}",
            String::from_utf8_lossy(&gen.stderr)
        );

        let state = AppState::new(&tmp, &tmp);
        let state_for_lock_check = state.clone();
        let app = build_router(state);

        // 1. POST /api/catalog/inspect on HDF5
        let insp_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/inspect")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "path": asm_h5.to_string_lossy().as_ref() }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(insp_resp.status(), StatusCode::OK);
        let insp_json: serde_json::Value = serde_json::from_slice(
            &insp_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(insp_json["family"].as_str().unwrap(), "TngStellarAssembly");
        assert_eq!(insp_json["row_count"].as_u64().unwrap(), 3);

        // 2. POST /api/catalog/load on Header-less stellar_assembly.hdf5 preserves '1e10 Msun/h' unit
        let load_asm = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "paths": [asm_h5.to_string_lossy().as_ref()],
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(load_asm.status(), StatusCode::OK);
        let asm_json: serde_json::Value = serde_json::from_slice(
            &load_asm.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        let insitu_col = asm_json["columns"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["key"].as_str() == Some("StellarMassInSitu"))
            .unwrap();
        assert_eq!(insitu_col["unit"].as_str().unwrap(), "1e10 Msun/h");

        // 3. Loading two distinct groups from the same HDF5 file keeps both tables
        let load_sub = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "paths": [fof_h5.to_string_lossy().as_ref()],
                            "group": "Subhalo",
                            "append": false,
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(load_sub.status(), StatusCode::OK);
        let load_grp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "paths": [fof_h5.to_string_lossy().as_ref()],
                            "group": "Group",
                            "append": true,
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(load_grp.status(), StatusCode::OK);
        let grp_json: serde_json::Value = serde_json::from_slice(
            &load_grp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(grp_json["loaded_count"].as_u64().unwrap(), 2);

        // 4. POST /api/catalog/query with unknown filter column -> 400
        let bad_q = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/query")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "x_col": "SubhaloHalfmassRadStars",
                            "y_col": "SubhaloBHMdot",
                            "filters": [{ "column": "DoesNotExist", "min": 0.0 }],
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_q.status(), StatusCode::BAD_REQUEST);

        // 5. GET /api/catalog/subhalo/99999999 -> 404
        let missing_dos = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/catalog/subhalo/99999999")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing_dos.status(), StatusCode::NOT_FOUND);

        // 6. Concurrent HDF5 load + clear serialize via catalog_mutation_lock so clear wins cleanly
        let load_req = Request::builder()
            .method("POST")
            .uri("/api/catalog/load")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "paths": [fof_h5.to_string_lossy().as_ref()],
                    "group": "Subhalo",
                    "append": false,
                })
                .to_string(),
            ))
            .unwrap();
        let app_for_load = app.clone();
        let load_fut = tokio::spawn(async move { app_for_load.oneshot(load_req).await.unwrap() });
        // Deterministically wait until load_fut has acquired catalog_mutation_lock before issuing clear
        let mut load_in_flight = false;
        for _ in 0..2000 {
            if state_for_lock_check.catalog_mutation_lock.try_lock().is_err() {
                load_in_flight = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(1)).await;
        }
        assert!(load_in_flight, "load_fut did not acquire catalog_mutation_lock in time");
        let clr_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/clear")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(clr_resp.status(), StatusCode::OK);
        assert_eq!(load_fut.await.unwrap().status(), StatusCode::OK);

        let after_clr = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/catalog/columns")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let after_json: serde_json::Value = serde_json::from_slice(
            &after_clr.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(
            after_json["loaded_count"].as_u64().unwrap(),
            0,
            "in-flight load must not resurrect cleared catalog store"
        );
    }

    #[tokio::test]
    async fn api_catalog_malformed_csv_empty_filters_and_unique_summary_ids() {
        let tmp = crate::test_temp::unique_test_dir("cgs-r4-catalog-hardening");
        let dir_a = tmp.join("private_dir_a");
        let dir_b = tmp.join("private_dir_b");
        std::fs::create_dir_all(&dir_a).unwrap();
        std::fs::create_dir_all(&dir_b).unwrap();

        let bad_csv = dir_a.join("broken.csv");
        std::fs::write(&bad_csv, "SubfindID,notes\n1,\"unterminated\n2,ok\n").unwrap();
        let csv_a = dir_a.join("same.csv");
        let csv_b = dir_b.join("same.csv");
        std::fs::write(
            &csv_a,
            "SubfindID,val_x,val_y,all_nan,all_inf\n1,1.0,2.0,NaN,inf\n2,2.0,4.0,nan,-inf\n",
        )
        .unwrap();
        std::fs::write(&csv_b, "SubfindID,val_z\n1,9.0\n2,10.0\n").unwrap();

        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state);

        // 1. Malformed CSV returns 400 and never leaks host directory prefix
        for uri in ["/api/catalog/inspect", "/api/catalog/load"] {
            let body = if uri.ends_with("inspect") {
                serde_json::json!({ "path": bad_csv.to_string_lossy().as_ref() })
            } else {
                serde_json::json!({ "paths": [bad_csv.to_string_lossy().as_ref()] })
            };
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "{uri} must return 400");
            let raw = String::from_utf8_lossy(
                &resp.into_body().collect().await.unwrap().to_bytes(),
            )
            .into_owned();
            assert!(!raw.contains("private_dir_a"), "{uri} leaked host path: {raw}");
            assert!(raw.contains("unterminated"), "unexpected error: {raw}");
        }

        // 2. Same-basename CSVs from distinct directories get unique summary IDs while deduplicating on re-append
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "paths": [csv_a.to_string_lossy().as_ref()] })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "paths": [csv_b.to_string_lossy().as_ref()],
                            "append": true,
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::OK);
        let j2: serde_json::Value = serde_json::from_slice(
            &r2.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j2["loaded_count"].as_u64().unwrap(), 2);
        assert_eq!(j2["catalogs"][0]["id"].as_str().unwrap(), "cat:same.csv");
        assert_eq!(j2["catalogs"][1]["id"].as_str().unwrap(), "cat:same.csv#2");

        // Re-appending csv_a deduplicates cleanly instead of creating a 3rd entry
        let r3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/catalog/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "paths": [csv_a.to_string_lossy().as_ref()],
                            "append": true,
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r3.status(), StatusCode::OK);
        let j3: serde_json::Value = serde_json::from_slice(
            &r3.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j3["loaded_count"].as_u64().unwrap(), 2);

        // 3. Filtering on all-NaN / all-Inf columns returns 200 with 0 matches and null stats
        for col in ["all_nan", "all_inf"] {
            let q = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/catalog/query")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({
                                "x_col": "val_x",
                                "y_col": "val_y",
                                "filters": [{ "column": col, "min": 0.0, "max": 10.0 }],
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(q.status(), StatusCode::OK);
            let qj: serde_json::Value = serde_json::from_slice(
                &q.into_body().collect().await.unwrap().to_bytes(),
            )
            .unwrap();
            assert_eq!(qj["total_matched"].as_u64().unwrap(), 0);
            assert!(qj["pearson_r"].is_null());
            assert!(qj["spearman_rho"].is_null());
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn bridge_payload_validation_rejects_mismatched_lengths_and_normalizes_group_slashes() {
        let path = Path::new("/tmp/fof_subhalo_tab_099.0.hdf5");
        let bad_row_count = BridgeExtractPayload {
            name: "fof".into(),
            path: path.to_string_lossy().into_owned(),
            family: "TngGroupCatalog".into(),
            group: Some("Subhalo".into()),
            snapshot_num: Some(99),
            id_column: "SubfindID".into(),
            row_ids: vec![1, 2],
            row_count: 3,
            columns: vec![BridgeColumnPayload {
                key: "M".into(),
                unit: "Msun".into(),
                values: vec![Some(1.0), Some(2.0)],
            }],
        };
        assert!(build_table_from_bridge_payload(bad_row_count, path)
            .unwrap_err()
            .contains("row_count"));

        let bad_col_len = BridgeExtractPayload {
            name: "fof".into(),
            path: path.to_string_lossy().into_owned(),
            family: "TngGroupCatalog".into(),
            group: Some("Subhalo".into()),
            snapshot_num: Some(99),
            id_column: "SubfindID".into(),
            row_ids: vec![1, 2],
            row_count: 2,
            columns: vec![BridgeColumnPayload {
                key: "M".into(),
                unit: "Msun".into(),
                values: vec![Some(1.0)],
            }],
        };
        assert!(build_table_from_bridge_payload(bad_col_len, path)
            .unwrap_err()
            .contains("does not match row_ids length"));

        let make_ok = |group: &str| BridgeExtractPayload {
            name: "fof".into(),
            path: path.to_string_lossy().into_owned(),
            family: "TngGroupCatalog".into(),
            group: Some(group.into()),
            snapshot_num: Some(99),
            id_column: "SubfindID".into(),
            row_ids: vec![1, 2],
            row_count: 2,
            columns: vec![BridgeColumnPayload {
                key: "M".into(),
                unit: "Msun".into(),
                values: vec![Some(1.0), None],
            }],
        };
        let t1 = build_table_from_bridge_payload(make_ok("Subhalo"), path).unwrap();
        let t2 = build_table_from_bridge_payload(make_ok("/Subhalo/"), path).unwrap();
        assert_eq!(t1.id, t2.id);
        assert_eq!(t1.id, "subfind:fof:Subhalo");
    }
}
