//! Bounded, path-safe user dataset upload & inspection endpoint for RT and simulation toolkits.
//!
//! `POST /api/toolkits/upload-inspect?toolkit=<id>&filename=<name>`
//! - Accepts raw file bytes up to [`MAX_TOOLKIT_UPLOAD_BYTES`] (64 MiB).
//! - Validates toolkit slug, sanitizes filename, checks extension allowlist, and writes the
//!   uploaded file into `<cache_dir>/toolkit_uploads/<toolkit>/<upload_id>/<safe_filename>`.
//! - Never leaks raw host filesystem paths in responses; returns an opaque `upload_ref`
//!   (`upload://<toolkit>/<upload_id>/<safe_filename>`) plus SHA-256 checksum.
//! - Performs real format inspection:
//!   - HDF5 (`.hdf5`, `.h5`): validates HDF5 magic signature and invokes bounded read-only
//!     `h5py` inspection in the managed `cgm` env (or fallback Python) when available.
//!   - FITS (`.fits`, `.fit`, `.fits.gz`): parses real 80-byte FITS HDU header cards in Rust
//!     (with bounded gzip decompression for `.fits.gz`).
//!   - CSV / TSV / ASCII / native input decks (`.in`, `.ovr`, `.ski`, `.inp`, `.cfg`, `.nml`,
//!     `.par`, `.param`, `.dat`, `.txt`): parses columns, row counts, and native parameters.

use crate::backends_api::resolve_python_executable;
use crate::envs::isolate_managed_python;
use crate::upstream_runner::configure_sanitized_python_env;
use crate::AppState;
use axum::{
    body::Bytes,
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::process::Command;

/// Maximum upload size accepted by `POST /api/toolkits/upload-inspect` (64 MiB).
pub const MAX_TOOLKIT_UPLOAD_BYTES: usize = 64 * 1024 * 1024;
/// Maximum decompressed bytes read from a `.fits.gz` stream for header inspection (2 MiB).
const MAX_GZIP_FITS_INSPECT_BYTES: usize = 2 * 1024 * 1024;
/// Timeout for bounded read-only `h5py` HDF5 header inspection.
const HDF5_INSPECT_TIMEOUT: Duration = Duration::from_secs(10);

static UPLOAD_SEQ: AtomicU64 = AtomicU64::new(1);

const ALLOWED_TOOLKITS: &[&str] = &[
    "cloudy",
    "skirt",
    "radmc3d",
    "rascas",
    "arepo-sublink",
    "gizmo-fire",
];

const ALLOWED_EXTENSIONS: &[&str] = &[
    ".hdf5", ".h5", ".fits", ".fit", ".fits.gz", ".csv", ".tsv", ".dat", ".txt", ".in", ".ovr",
    ".ski", ".inp", ".cfg", ".nml", ".par", ".param",
];

#[derive(Debug, Deserialize)]
pub struct UploadInspectQuery {
    pub toolkit: String,
    pub filename: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Hdf5DatasetInfo {
    pub path: String,
    pub shape: Vec<usize>,
    pub dtype: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FitsHduInfo {
    pub index: usize,
    pub extname: Option<String>,
    pub bitpix: Option<i64>,
    pub naxis: Option<i64>,
    pub dims: Vec<i64>,
    pub cards: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ToolkitUploadInspectResponse {
    pub upload_ref: String,
    pub toolkit: String,
    pub filename: String,
    pub format: String,
    pub bytes: usize,
    pub sha256: String,
    pub inspection_engine: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub h5py_available: Option<bool>,
    pub summary: String,
    pub detected_params: Map<String, Value>,
    pub h5_groups: Vec<String>,
    pub h5_datasets: Vec<Hdf5DatasetInfo>,
    pub fits_hdus: Vec<FitsHduInfo>,
    pub table_columns: Vec<String>,
    pub row_count: usize,
    pub preview_lines: Vec<String>,
    pub warnings: Vec<String>,
}

fn bad_request(msg: impl Into<String>) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(serde_json::json!({ "error": msg.into() })),
    )
        .into_response()
}

/// Sanitize a user-supplied filename into a safe single path component.
pub fn sanitize_upload_filename(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Missing filename.".to_string());
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
        return Err("Filename must not contain path separators or parent segments.".to_string());
    }
    let clean: String = trimmed
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .collect();
    if clean.is_empty() || clean.starts_with('.') || clean.len() > 160 {
        return Err("Invalid filename after sanitization.".to_string());
    }
    let lower = clean.to_ascii_lowercase();
    if !ALLOWED_EXTENSIONS.iter().any(|ext| lower.ends_with(ext)) {
        return Err(format!(
            "Unsupported file extension for '{}'. Supported: {}",
            clean,
            ALLOWED_EXTENSIONS.join(", ")
        ));
    }
    Ok(clean)
}

fn classify_format(filename_lower: &str) -> &'static str {
    if filename_lower.ends_with(".hdf5") || filename_lower.ends_with(".h5") {
        "hdf5"
    } else if filename_lower.ends_with(".fits.gz") {
        "fits_gz"
    } else if filename_lower.ends_with(".fits") || filename_lower.ends_with(".fit") {
        "fits"
    } else if filename_lower.ends_with(".csv") {
        "csv"
    } else if filename_lower.ends_with(".tsv") {
        "tsv"
    } else if filename_lower.ends_with(".in") {
        "cloudy_in"
    } else if filename_lower.ends_with(".ovr") {
        "cloudy_ovr"
    } else if filename_lower.ends_with(".ski") {
        "skirt_ski"
    } else if filename_lower.ends_with(".inp") {
        "radmc3d_inp"
    } else if filename_lower.ends_with(".cfg") || filename_lower.ends_with(".nml") {
        "rascas_cfg"
    } else if filename_lower.ends_with(".param") || filename_lower.ends_with(".par") {
        "param_file"
    } else {
        "ascii_table"
    }
}

fn next_upload_id() -> String {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let seq = UPLOAD_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("up-{ts}-{seq}")
}

/// Parse a FITS 80-byte card block (primary HDU) in pure Rust.
pub fn parse_fits_primary_header(bytes: &[u8]) -> Result<FitsHduInfo, String> {
    if bytes.len() < 80 {
        return Err("File is too short to be a valid FITS file (< 80 bytes).".to_string());
    }
    if !bytes.starts_with(b"SIMPLE  =") {
        return Err("Not a valid FITS file: missing 'SIMPLE  =' primary header card.".to_string());
    }

    let mut cards = Map::new();
    let mut bitpix: Option<i64> = None;
    let mut naxis: Option<i64> = None;
    let mut extname: Option<String> = None;
    let mut dims_map: Vec<(usize, i64)> = Vec::new();
    let mut found_end = false;

    let max_cards = (bytes.len() / 80).min(1024);
    for i in 0..max_cards {
        let card = &bytes[i * 80..(i + 1) * 80];
        let line = String::from_utf8_lossy(card);
        let key = line[..8].trim();
        if key == "END" {
            found_end = true;
            break;
        }
        if key.is_empty() || key == "COMMENT" || key == "HISTORY" || &line[8..10] != "= " {
            continue;
        }
        let raw_val = line[10..].trim();
        let val_str = if let Some(rest) = raw_val.strip_prefix('\'') {
            // Quoted FITS string value
            rest.split('\'').next().unwrap_or("").trim().to_string()
        } else {
            raw_val.split('/').next().unwrap_or("").trim().to_string()
        };

        if key == "BITPIX" {
            bitpix = val_str.parse::<i64>().ok();
        } else if key == "NAXIS" {
            naxis = val_str.parse::<i64>().ok();
        } else if let Some(axis_s) = key.strip_prefix("NAXIS") {
            if let (Ok(axis_idx), Ok(dim_val)) = (axis_s.parse::<usize>(), val_str.parse::<i64>()) {
                dims_map.push((axis_idx, dim_val));
            }
        } else if key == "EXTNAME" && !val_str.is_empty() {
            extname = Some(val_str.clone());
        }

        if matches!(
            key,
            "OBJECT"
                | "TELESCOP"
                | "INSTRUME"
                | "BUNIT"
                | "CTYPE1"
                | "CTYPE2"
                | "CTYPE3"
                | "CRVAL1"
                | "CRVAL2"
                | "CRVAL3"
                | "CDELT1"
                | "CDELT2"
                | "CDELT3"
                | "REDSHIFT"
                | "Z"
        ) {
            if let Ok(num) = val_str.parse::<f64>() {
                if num.is_finite() {
                    cards.insert(key.to_string(), Value::from(num));
                    continue;
                }
            }
            if !val_str.is_empty() {
                cards.insert(key.to_string(), Value::from(val_str));
            }
        }
    }

    if !found_end {
        return Err("Malformed FITS header: missing END card within first 1024 cards.".to_string());
    }

    dims_map.sort_by_key(|(idx, _)| *idx);
    let dims = dims_map.into_iter().map(|(_, v)| v).collect();

    Ok(FitsHduInfo {
        index: 0,
        extname,
        bitpix,
        naxis,
        dims,
        cards,
    })
}

fn inspect_text_content(
    text: &str,
    format: &str,
) -> (Vec<String>, usize, Vec<String>, Map<String, Value>, String) {
    let lines: Vec<&str> = text.lines().collect();
    let preview_lines: Vec<String> = lines
        .iter()
        .take(12)
        .map(|l| {
            let trimmed = l.trim_end();
            if trimmed.len() > 200 {
                format!("{}...", &trimmed[..200])
            } else {
                trimmed.to_string()
            }
        })
        .collect();

    let mut detected = Map::new();
    let mut columns: Vec<String> = Vec::new();
    let mut data_rows: usize = 0;

    if matches!(format, "csv" | "tsv" | "ascii_table" | "cloudy_ovr") {
        let delim = if format == "tsv" {
            '\t'
        } else if format == "csv" {
            ','
        } else {
            ' '
        };
        for raw in &lines {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            if trimmed.starts_with('#') {
                if columns.is_empty() {
                    let header = trimmed.trim_start_matches('#').trim();
                    let parts: Vec<String> = if delim == ' ' {
                        header.split_whitespace().map(|s| s.to_string()).collect()
                    } else {
                        header
                            .split(delim)
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                            .collect()
                    };
                    if !parts.is_empty() {
                        columns = parts;
                    }
                }
                continue;
            }
            let parts: Vec<&str> = if delim == ' ' {
                trimmed.split_whitespace().collect()
            } else {
                trimmed.split(delim).map(|s| s.trim()).collect()
            };
            let is_numeric_row = !parts.is_empty() && parts[0].parse::<f64>().is_ok();
            if columns.is_empty() && !is_numeric_row {
                columns = parts
                    .iter()
                    .map(|s| s.trim_matches('"').to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            } else if is_numeric_row {
                data_rows += 1;
            }
        }
    }

    // Native parameter extraction for RT / simulation input decks
    for raw in &lines {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with('!') {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        let tokens: Vec<&str> = trimmed.split_whitespace().collect();

        // CLOUDY .in commands
        if lower.starts_with("hden ") && tokens.len() >= 2 {
            if let Ok(v) = tokens[1].parse::<f64>() {
                detected.insert("log_nh".to_string(), Value::from(v));
            }
        } else if lower.starts_with("metals ") && tokens.len() >= 2 {
            if let Ok(v) = tokens[1].parse::<f64>() {
                detected.insert("log_z_sun".to_string(), Value::from(v));
            }
        } else if lower.starts_with("table hm12") {
            detected.insert("sed".to_string(), Value::from("hm12"));
            if let Some(pos) = tokens.iter().position(|t| t.eq_ignore_ascii_case("redshift")) {
                if let Some(z_s) = tokens.get(pos + 1) {
                    if let Ok(z) = z_s.parse::<f64>() {
                        detected.insert("redshift".to_string(), Value::from(z));
                    }
                }
            }
        } else if lower.starts_with("table fg20") {
            detected.insert("sed".to_string(), Value::from("fg20"));
        } else if lower.starts_with("table agn") {
            detected.insert("sed".to_string(), Value::from("agn_power_law"));
        } else if lower.starts_with("blackbody") {
            detected.insert("sed".to_string(), Value::from("blackbody"));
            if tokens.len() >= 2 {
                if let Ok(t) = tokens[1].parse::<f64>() {
                    detected.insert("blackbody_temp_k".to_string(), Value::from(t));
                }
            }
        } else if lower.starts_with("coronal") {
            detected.insert("sed".to_string(), Value::from("cie"));
        } else if lower.starts_with("stop column density") && tokens.len() >= 4 {
            if let Ok(v) = tokens[3].parse::<f64>() {
                detected.insert("stop_column_density".to_string(), Value::from(v));
            }
        } else if lower.starts_with("stop temperature") && tokens.len() >= 3 {
            if let Ok(v) = tokens[2].parse::<f64>() {
                detected.insert("stop_temperature_k".to_string(), Value::from(v));
            }
        } else if lower.starts_with("cosmic rays") {
            detected.insert("cosmic_rays".to_string(), Value::from(true));
        } else if lower.starts_with("grains") {
            detected.insert("grains".to_string(), Value::from(true));
        }

        // Key = Value style (RADMC-3D radmc3d.inp, RASCAS .cfg/.nml, AREPO param.txt)
        let kv: Option<(&str, &str)> = if let Some((k, v)) = trimmed.split_once('=') {
            Some((k.trim(), v.trim().trim_matches('"').trim_matches('\'')))
        } else if tokens.len() >= 2 && (format == "param_file" || format == "ascii_table") {
            Some((tokens[0], tokens[1]))
        } else {
            None
        };
        if let Some((k, v_raw)) = kv {
            let v_clean = v_raw.split(['#', '!']).next().unwrap_or("").trim();
            let k_lower = k.to_ascii_lowercase();
            if let Ok(num) = v_clean.parse::<f64>() {
                if num.is_finite() {
                    match k_lower.as_str() {
                        "redshift" | "z" | "z_final" => {
                            detected.insert("redshift".to_string(), Value::from(num));
                        }
                        "courantfac" | "courant_fac" => {
                            detected.insert("courant_fac".to_string(), Value::from(num));
                        }
                        "targetgasmass" | "referencegaspartmass" => {
                            detected.insert("target_gas_mass_msun".to_string(), Value::from(num));
                        }
                        "nphot" | "n_photons" | "nphot_scat" => {
                            detected.insert("n_photons".to_string(), Value::from(num as u64));
                        }
                        "tau_dust" => {
                            detected.insert("tau_dust".to_string(), Value::from(num));
                        }
                        "v_exp" | "v_exp_kms" => {
                            detected.insert("v_exp_kms".to_string(), Value::from(num));
                        }
                        "inclination" | "inclination_deg" => {
                            detected.insert("inclination_deg".to_string(), Value::from(num));
                        }
                        _ => {}
                    }
                }
            }
        }

        // SKIRT .ski XML attributes (inclination="65 deg")
        if format == "skirt_ski" && lower.contains("inclination=") {
            if let Some(idx) = lower.find("inclination=\"") {
                let rest = &trimmed[idx + "inclination=\"".len()..];
                if let Some(end) = rest.find('"') {
                    let num_part = rest[..end].split_whitespace().next().unwrap_or("");
                    if let Ok(inc) = num_part.parse::<f64>() {
                        if (0.0..=90.0).contains(&inc) {
                            detected.insert("inclination_deg".to_string(), Value::from(inc));
                        }
                    }
                }
            }
        }
    }

    let row_count = if data_rows > 0 { data_rows } else { lines.len() };
    let summary = if !columns.is_empty() && data_rows > 0 {
        format!(
            "{} ({} rows, {} columns)",
            format.to_ascii_uppercase(),
            data_rows,
            columns.len()
        )
    } else if !detected.is_empty() {
        format!(
            "{} ({} lines, {} parameters detected)",
            format.to_ascii_uppercase(),
            lines.len(),
            detected.len()
        )
    } else {
        format!("{} ({} lines)", format.to_ascii_uppercase(), lines.len())
    };

    (columns, row_count, preview_lines, detected, summary)
}

const H5PY_INSPECT_SCRIPT: &str = r#"
import json, sys
try:
    import h5py
except Exception as exc:
    print(json.dumps({"h5py_available": False, "error": str(exc)}))
    sys.exit(0)

path = sys.argv[1]
groups = []
datasets = []
header_attrs = {}

def _scalar(val):
    if hasattr(val, "tolist"):
        val = val.tolist()
    if isinstance(val, (bytes, bytearray)):
        return val.decode("utf-8", errors="replace")
    if isinstance(val, (int, float, str, bool)):
        return val
    if isinstance(val, list) and len(val) <= 16:
        return [_scalar(v) for v in val]
    return str(val)[:120]

with h5py.File(path, "r") as f:
    groups = [str(k) for k in list(f.keys())[:32]]
    if "Header" in f:
        hdr = f["Header"].attrs
        for key in ("Redshift", "Time", "BoxSize", "HubbleParam", "Omega0", "OmegaLambda", "NumPart_Total", "NumFilesPerSnapshot"):
            if key in hdr:
                header_attrs[key] = _scalar(hdr[key])
    def _visit(name, obj):
        if len(datasets) >= 24:
            return
        if isinstance(obj, h5py.Dataset):
            datasets.append({
                "path": str(name),
                "shape": [int(x) for x in obj.shape],
                "dtype": str(obj.dtype),
            })
    f.visititems(_visit)

print(json.dumps({
    "h5py_available": True,
    "groups": groups,
    "datasets": datasets,
    "header_attrs": header_attrs,
}))
"#;

async fn inspect_hdf5_with_python(
    state: &AppState,
    path: &Path,
) -> (bool, Vec<String>, Vec<Hdf5DatasetInfo>, Map<String, Value>, Vec<String>) {
    let mut warnings = Vec::new();
    let (py_exe, group) = match state.envs.managed_python_for_group("cgm") {
        Some(exe) => (exe, Some("cgm")),
        None => (PathBuf::from(resolve_python_executable()), None),
    };

    let mut cmd = Command::new(&py_exe);
    cmd.arg("-I")
        .arg("-c")
        .arg(H5PY_INSPECT_SCRIPT)
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    configure_sanitized_python_env(&mut cmd);
    isolate_managed_python(&mut cmd, group);

    let output = match tokio::time::timeout(HDF5_INSPECT_TIMEOUT, cmd.output()).await {
        Ok(Ok(out)) => out,
        Ok(Err(err)) => {
            warnings.push(format!(
                "HDF5 signature verified; h5py probe could not spawn ({err})."
            ));
            return (false, Vec::new(), Vec::new(), Map::new(), warnings);
        }
        Err(_) => {
            warnings.push("HDF5 signature verified; h5py inspection timed out after 10s.".to_string());
            return (false, Vec::new(), Vec::new(), Map::new(), warnings);
        }
    };

    if !output.status.success() {
        warnings.push(
            "HDF5 signature verified; h5py inspection returned a non-zero exit status.".to_string(),
        );
        return (false, Vec::new(), Vec::new(), Map::new(), warnings);
    }

    let Ok(val) = serde_json::from_slice::<Value>(&output.stdout) else {
        warnings.push("HDF5 signature verified; h5py inspection produced unreadable output.".to_string());
        return (false, Vec::new(), Vec::new(), Map::new(), warnings);
    };

    let h5py_ok = val
        .get("h5py_available")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if !h5py_ok {
        warnings.push(
            "HDF5 signature verified; install the managed cgm environment (h5py) to inspect internal datasets and Header attributes."
                .to_string(),
        );
        return (false, Vec::new(), Vec::new(), Map::new(), warnings);
    }

    let groups: Vec<String> = val
        .get("groups")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();

    let datasets: Vec<Hdf5DatasetInfo> = val
        .get("datasets")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let path = item.get("path")?.as_str()?.to_string();
                    let dtype = item.get("dtype")?.as_str()?.to_string();
                    let shape = item
                        .get("shape")?
                        .as_array()?
                        .iter()
                        .filter_map(Value::as_u64)
                        .map(|n| n as usize)
                        .collect();
                    Some(Hdf5DatasetInfo { path, shape, dtype })
                })
                .collect()
        })
        .unwrap_or_default();

    let mut detected = Map::new();
    if let Some(hdr) = val.get("header_attrs").and_then(Value::as_object) {
        if let Some(z) = hdr.get("Redshift").and_then(Value::as_f64) {
            if z.is_finite() {
                detected.insert("redshift".to_string(), Value::from(z));
            }
        }
        if let Some(b) = hdr.get("BoxSize").and_then(Value::as_f64) {
            if b.is_finite() {
                detected.insert("box_size".to_string(), Value::from(b));
            }
        }
        if let Some(h) = hdr.get("HubbleParam").and_then(Value::as_f64) {
            if h.is_finite() {
                detected.insert("hubble_param".to_string(), Value::from(h));
            }
        }
        if let Some(npt) = hdr.get("NumPart_Total") {
            detected.insert("num_part_total".to_string(), npt.clone());
        }
    }

    (true, groups, datasets, detected, warnings)
}

/// `POST /api/toolkits/upload-inspect?toolkit=<id>&filename=<name>`
pub async fn toolkit_upload_inspect_handler(
    State(state): State<AppState>,
    Query(query): Query<UploadInspectQuery>,
    body: Bytes,
) -> Response {
    let toolkit = query.toolkit.trim().to_ascii_lowercase();
    if !ALLOWED_TOOLKITS.contains(&toolkit.as_str()) {
        return bad_request(format!(
            "Unsupported toolkit '{}'. Expected one of: {}",
            toolkit,
            ALLOWED_TOOLKITS.join(", ")
        ));
    }

    let safe_name = match sanitize_upload_filename(&query.filename) {
        Ok(name) => name,
        Err(msg) => return bad_request(msg),
    };

    if body.is_empty() {
        return bad_request("Uploaded file is empty.");
    }
    if body.len() > MAX_TOOLKIT_UPLOAD_BYTES {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(serde_json::json!({
                "error": format!(
                    "Uploaded file exceeds the {} MiB limit.",
                    MAX_TOOLKIT_UPLOAD_BYTES / (1024 * 1024)
                )
            })),
        )
            .into_response();
    }

    let lower = safe_name.to_ascii_lowercase();
    let format = classify_format(&lower).to_string();
    let sha256 = cgs_core::derived_cache::sha256_hex(&body);
    let upload_id = next_upload_id();

    // Persist into confined cache directory before any external inspection.
    let dir = state
        .cache
        .root()
        .join("toolkit_uploads")
        .join(&toolkit)
        .join(&upload_id);
    if let Err(err) = std::fs::create_dir_all(&dir) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Failed to prepare upload directory: {err}") })),
        )
            .into_response();
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    let file_path = dir.join(&safe_name);
    if let Err(err) = std::fs::write(&file_path, &body) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Failed to store uploaded file: {err}") })),
        )
            .into_response();
    }

    let upload_ref = format!("upload://{toolkit}/{upload_id}/{safe_name}");

    let mut h5_groups = Vec::new();
    let mut h5_datasets = Vec::new();
    let mut fits_hdus = Vec::new();
    let mut table_columns = Vec::new();
    let mut row_count = 0usize;
    let mut preview_lines = Vec::new();
    let mut detected_params = Map::new();
    let mut warnings = Vec::new();
    let mut h5py_available: Option<bool> = None;
    let inspection_engine: String;
    let summary: String;

    match format.as_str() {
        "hdf5" => {
            const HDF5_MAGIC: &[u8; 8] = b"\x89HDF\r\n\x1a\n";
            if body.len() < 8 || &body[..8] != HDF5_MAGIC {
                let _ = std::fs::remove_dir_all(&dir);
                return bad_request(
                    "Not a valid HDF5 file: missing standard 8-byte HDF5 magic signature.",
                );
            }
            let (ok, groups, datasets, detected, mut warns) =
                inspect_hdf5_with_python(&state, &file_path).await;
            h5py_available = Some(ok);
            h5_groups = groups;
            h5_datasets = datasets;
            detected_params = detected;
            warnings.append(&mut warns);
            if ok {
                inspection_engine = "h5py".to_string();
                summary = format!(
                    "HDF5 verified ({} top-level groups, {} datasets inspected)",
                    h5_groups.len(),
                    h5_datasets.len()
                );
            } else {
                inspection_engine = "magic_header_only".to_string();
                summary = "HDF5 signature verified (install managed cgm env for h5py inspection)"
                    .to_string();
            }
        }
        "fits" | "fits_gz" => {
            let header_bytes: Vec<u8> = if format == "fits_gz" {
                let mut dec = GzDecoder::new(&body[..]).take(MAX_GZIP_FITS_INSPECT_BYTES as u64);
                let mut out = Vec::new();
                if let Err(err) = dec.read_to_end(&mut out) {
                    let _ = std::fs::remove_dir_all(&dir);
                    return bad_request(format!("Failed to decompress .fits.gz: {err}"));
                }
                out
            } else {
                body.to_vec()
            };
            match parse_fits_primary_header(&header_bytes) {
                Ok(hdu) => {
                    if let Some(z) = hdu
                        .cards
                        .get("REDSHIFT")
                        .or_else(|| hdu.cards.get("Z"))
                        .and_then(Value::as_f64)
                    {
                        detected_params.insert("redshift".to_string(), Value::from(z));
                    }
                    let dim_str = if hdu.dims.is_empty() {
                        "0D".to_string()
                    } else {
                        hdu.dims
                            .iter()
                            .map(|d| d.to_string())
                            .collect::<Vec<_>>()
                            .join("x")
                    };
                    summary = format!(
                        "FITS primary HDU verified (NAXIS={}, dims={}, BITPIX={})",
                        hdu.naxis.unwrap_or(0),
                        dim_str,
                        hdu.bitpix.unwrap_or(0)
                    );
                    fits_hdus.push(hdu);
                    inspection_engine = "native_fits_header".to_string();
                }
                Err(msg) => {
                    let _ = std::fs::remove_dir_all(&dir);
                    return bad_request(msg);
                }
            }
        }
        _ => {
            let text = match std::str::from_utf8(&body) {
                Ok(s) => s.to_string(),
                Err(_) => {
                    warnings.push("File contained non-UTF-8 bytes; decoded lossily.".to_string());
                    String::from_utf8_lossy(&body).into_owned()
                }
            };
            let (cols, rows, prev, detected, sum) = inspect_text_content(&text, &format);
            table_columns = cols;
            row_count = rows;
            preview_lines = prev;
            detected_params = detected;
            summary = sum;
            inspection_engine = "native_text_parser".to_string();
        }
    }

    (
        StatusCode::OK,
        Json(ToolkitUploadInspectResponse {
            upload_ref,
            toolkit,
            filename: safe_name,
            format,
            bytes: body.len(),
            sha256,
            inspection_engine,
            h5py_available,
            summary,
            detected_params,
            h5_groups,
            h5_datasets,
            fits_hdus,
            table_columns,
            row_count,
            preview_lines,
            warnings,
        }),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn make_minimal_fits(naxis1: i64, naxis2: i64, object: &str) -> Vec<u8> {
        let mut block = Vec::new();
        let mut push_card = |s: &str| {
            let mut card = [b' '; 80];
            let b = s.as_bytes();
            let n = b.len().min(80);
            card[..n].copy_from_slice(&b[..n]);
            block.extend_from_slice(&card);
        };
        push_card("SIMPLE  =                    T / standard FITS");
        push_card("BITPIX  =                  -32 / float32");
        push_card("NAXIS   =                    2 / 2D image");
        push_card(&format!("NAXIS1  = {:>20}", naxis1));
        push_card(&format!("NAXIS2  = {:>20}", naxis2));
        push_card(&format!("OBJECT  = '{}'", object));
        push_card("REDSHIFT=                2.350");
        push_card("END");
        while block.len() % 2880 != 0 {
            block.push(b' ');
        }
        block
    }

    #[tokio::test]
    async fn upload_inspect_parses_cloudy_in_and_fits_and_rejects_bad_paths() {
        let tmp = crate::test_temp::unique_test_dir("toolkit-upload-inspect");
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. CLOUDY .in deck
        let deck = "title CGM Test\nhden -3.20\nmetals -0.75\ntable HM12 redshift 0.35\nstop column density 19.2\ncosmic rays background\n";
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/upload-inspect?toolkit=cloudy&filename=cgm_test.in")
            .body(Body::from(deck))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let raw = String::from_utf8_lossy(&bytes);
        let val: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["toolkit"], "cloudy");
        assert_eq!(val["format"], "cloudy_in");
        assert_eq!(val["detected_params"]["log_nh"], -3.2);
        assert_eq!(val["detected_params"]["log_z_sun"], -0.75);
        assert_eq!(val["detected_params"]["redshift"], 0.35);
        assert_eq!(val["detected_params"]["sed"], "hm12");
        assert_eq!(val["detected_params"]["cosmic_rays"], true);
        assert_eq!(val["sha256"].as_str().unwrap().len(), 64);
        assert!(!raw.contains(&tmp.to_string_lossy().to_string()));

        // 2. Real FITS primary HDU
        let fits_bytes = make_minimal_fits(64, 64, "MUSE_LYA_HALO");
        let fits_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/upload-inspect?toolkit=rascas&filename=muse_cube.fits")
            .body(Body::from(fits_bytes))
            .unwrap();
        let fits_resp = app.clone().oneshot(fits_req).await.unwrap();
        assert_eq!(fits_resp.status(), StatusCode::OK);
        let fval: Value =
            serde_json::from_slice(&fits_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(fval["format"], "fits");
        assert_eq!(fval["fits_hdus"][0]["naxis"], 2);
        assert_eq!(fval["fits_hdus"][0]["dims"], serde_json::json!([64, 64]));
        assert_eq!(fval["detected_params"]["redshift"], 2.35);

        // 3. Invalid HDF5 magic bytes -> 400
        let bad_h5 = Request::builder()
            .method("POST")
            .uri("/api/toolkits/upload-inspect?toolkit=gizmo-fire&filename=fake.hdf5")
            .body(Body::from("not an hdf5 file"))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(bad_h5).await.unwrap().status(),
            StatusCode::BAD_REQUEST
        );

        // 4. Path traversal filename -> 400
        let traversal = Request::builder()
            .method("POST")
            .uri("/api/toolkits/upload-inspect?toolkit=arepo-sublink&filename=..%2Fsecret.csv")
            .body(Body::from("a,b\n1,2\n"))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(traversal).await.unwrap().status(),
            StatusCode::BAD_REQUEST
        );

        // 5. Unknown toolkit -> 400
        let bad_tk = Request::builder()
            .method("POST")
            .uri("/api/toolkits/upload-inspect?toolkit=unknown&filename=data.csv")
            .body(Body::from("a,b\n1,2\n"))
            .unwrap();
        assert_eq!(
            app.oneshot(bad_tk).await.unwrap().status(),
            StatusCode::BAD_REQUEST
        );
    }
}
