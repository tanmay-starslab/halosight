//! Shared lab framework: toolkits described by `toolkits/<id>/toolkit.toml` run their real
//! upstream package as durable jobs.
//!
//! - `GET  /api/labs` and `GET /api/labs/{id}`: manifests (form spec) plus upstream availability
//! - `POST /api/labs/sessions/{sid}/inputs/{slot}?toolkit=&name=`: upload one input file
//! - `GET|PUT /api/labs/sessions/{sid}`, `GET /api/labs/sessions`: saved lab sessions
//! - `POST /api/labs/run`: validate options against the manifest and start a job
//! - `GET  /api/labs/jobs`, `GET /api/labs/jobs/{id}`: status read from the job directory
//! - `GET  /api/labs/jobs/{id}/log`, `/files/{*path}`, `/export`; `POST /api/labs/jobs/{id}/cancel`
//!
//! A job is a directory (`<cache>/labs/jobs/<id>`): `request.json`, `state.json` (the record),
//! `events.ndjson` (written by `toolkits/_runtime/halosight_lab_run.py`), `log.txt` (full
//! stdout and stderr), `inputs/`, `artifacts/`, `run.py`, `provenance.json`. Records survive a
//! server restart; a job that was running when the server stopped is reported as interrupted.
//! Concurrency is shared with `/api/upstream/run` through the same semaphore.

use axum::{
    body::Bytes,
    extract::{Path as AxumPath, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::process::Command;
use tokio::sync::Notify;

use crate::backends_api::resolve_python_executable;
use crate::upstream_runner::{
    allowed_upstream_data_roots, configure_sanitized_python_env, validate_upstream_local_path,
};
use crate::{security, AppState};

/// Hard cap on any uploaded input, whatever the manifest says.
pub const MAX_UPLOAD_BYTES: u64 = 256 * 1024 * 1024;
/// Maximum number of filesystem entries traversed in a single directory input.
const MAX_DIR_ENTRIES: usize = 65_536;
/// Largest session document accepted by `PUT /api/labs/sessions/{sid}`.
const MAX_SESSION_BYTES: usize = 256 * 1024;
/// Largest `events.ndjson` read back for a status request.
const MAX_EVENTS_BYTES: u64 = 4 * 1024 * 1024;
/// Bytes of `log.txt` returned inline with a status request (the whole log is at `/log`).
const LOG_TAIL_BYTES: u64 = 16 * 1024;
/// Jobs listed by `GET /api/labs/jobs`.
const MAX_LISTED: usize = 50;
const OPTION_TYPES: &[&str] = &["float", "int", "bool", "enum", "string"];

/// Platform/wheel preflight caveats for lab toolkits whose upstream PyPI distributions lack
/// prebuilt wheels on one or more supported OS/arch targets.
///
/// Specifically, `enzo-grackle` relies on `gracklepy==1.2`, which publishes `cp310`-`cp313`
/// binary wheels on PyPI (including `cp312` for the `cgm` env) for `linux-x86_64` and macOS
/// (`x86_64`, `arm64`) only — no Windows or Linux `aarch64` wheel is published (building from
/// sdist requires a C/C++ compiler, HDF5, and Grackle headers), and `gracklepy` is not yet
/// declared in `toolkits/envs/cgm/pyproject.toml` or `toolkits/envs/uv-pins.txt`.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct LabPreflightCaveat {
    pub toolkit: &'static str,
    pub package: &'static str,
    pub pinned_version: &'static str,
    pub python_abi: &'static str,
    pub wheel_platforms: &'static [&'static str],
    pub no_wheel_platforms: &'static [&'static str],
    pub caveat: &'static str,
}

/// Known upstream wheel/platform caveats surfaced in `GET /api/labs` and per-lab `engine.preflight`.
pub const LAB_PREFLIGHT_CAVEATS: &[LabPreflightCaveat] = &[LabPreflightCaveat {
    toolkit: "enzo-grackle",
    package: "gracklepy",
    pinned_version: "1.2",
    python_abi: "cp312",
    wheel_platforms: &["linux-x86_64", "macos-x86_64", "macos-arm64"],
    no_wheel_platforms: &["windows", "linux-aarch64"],
    caveat: "gracklepy==1.2 publishes cp310-cp313 (including cp312 for the cgm env) prebuilt wheels for linux-x86_64 and macOS (x86_64, arm64) only; no Windows or Linux aarch64 wheel is published (sdist builds require a C/C++ toolchain, HDF5, and Grackle headers, so unsupported hosts fall back to the built-in Rust model or yt HDF5 inspection). Note: gracklepy is not yet declared in toolkits/envs/cgm/pyproject.toml or toolkits/envs/uv-pins.txt.",
}];

/// Look up preflight wheel/platform caveats for a lab toolkit id, if any.
pub fn lab_preflight_caveat(toolkit_id: &str) -> Option<&'static LabPreflightCaveat> {
    LAB_PREFLIGHT_CAVEATS
        .iter()
        .find(|entry| entry.toolkit == toolkit_id)
}

// ---------------------------------------------------------------- manifest

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LabManifest {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub env: Option<String>,
    #[serde(default)]
    pub native_fallback: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_kind: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub accepts_directory: bool,
    pub upstream: LabUpstream,
    #[serde(default)]
    pub inputs: Vec<LabInput>,
    #[serde(default)]
    pub options: Vec<LabOption>,
    #[serde(default)]
    pub actions: Vec<LabAction>,
    #[serde(default)]
    pub cluster: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LabUpstream {
    pub package: String,
    pub import: String,
    #[serde(default)]
    pub tested_version: Option<String>,
    #[serde(default)]
    pub licence: Option<String>,
    #[serde(default)]
    pub redistributable: bool,
    #[serde(default)]
    pub homepage: Option<String>,
    #[serde(default)]
    pub citation: Option<String>,
    #[serde(default)]
    pub bibcode: Option<String>,
    #[serde(default)]
    pub backend_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LabInput {
    pub id: String,
    pub kind: String,
    pub label: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub extensions: Vec<String>,
    #[serde(default = "default_max_bytes")]
    pub max_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_kind: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub accepts_directory: bool,
    #[serde(default)]
    pub help: Option<String>,
    #[serde(default)]
    pub example: Option<String>,
}

fn default_max_bytes() -> u64 {
    16 * 1024 * 1024
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LabOption {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub label: String,
    pub default: Value,
    #[serde(default)]
    pub choices: Vec<String>,
    #[serde(default)]
    pub min: Option<f64>,
    #[serde(default)]
    pub max: Option<f64>,
    #[serde(default)]
    pub advanced: bool,
    #[serde(default)]
    pub help: Option<String>,
    /// Display condition `"<option> == <literal>"`; the UI hides the field otherwise.
    #[serde(default)]
    pub when: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LabAction {
    pub id: String,
    pub label: String,
    pub entry: String,
    #[serde(default = "default_timeout")]
    pub timeout_s: u64,
    #[serde(default)]
    pub max_timeout_s: Option<u64>,
    #[serde(default)]
    pub outputs: Vec<String>,
}

fn default_timeout() -> u64 {
    600
}

fn is_slug(s: &str, max: usize) -> bool {
    !s.is_empty()
        && s.len() <= max
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

/// Structural checks so a bad manifest fails at load, not halfway through a run.
pub fn validate_manifest(m: &LabManifest) -> Result<(), String> {
    if !is_slug(&m.id, 48) {
        return Err(format!("manifest id '{}' must be a lowercase slug", m.id));
    }
    if m.actions.is_empty() {
        return Err(format!("{}: no [[actions]]", m.id));
    }
    for a in &m.actions {
        let (file, func) = a.entry.split_once(':').ok_or(format!(
            "{}: entry '{}' is not file.py:function",
            m.id, a.entry
        ))?;
        let ok_file = file.ends_with(".py")
            && !file.contains('/')
            && !file.contains('\\')
            && !file.starts_with('.');
        let ok_func =
            !func.is_empty() && func.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
        if !is_slug(&a.id, 48) || !ok_file || !ok_func {
            return Err(format!(
                "{}: bad action '{}' entry '{}'",
                m.id, a.id, a.entry
            ));
        }
    }
    validate_input_kind(&m.id, m.input_kind.as_deref())?;
    if m.input_kind.as_deref() == Some("file") && m.accepts_directory {
        return Err(format!(
            "{}: input_kind 'file' contradicts accepts_directory = true",
            m.id
        ));
    }
    for i in &m.inputs {
        if !is_slug(&i.id, 48) || i.extensions.iter().any(|e| !e.starts_with('.')) {
            return Err(format!("{}: bad input '{}'", m.id, i.id));
        }
        validate_input_kind(&format!("{}:{}", m.id, i.id), i.input_kind.as_deref())?;
        if i.input_kind.as_deref() == Some("file")
            && (i.accepts_directory || i.kind == "directory")
        {
            return Err(format!(
                "{}:{}: input_kind 'file' contradicts directory acceptance",
                m.id, i.id
            ));
        }
    }
    for o in &m.options {
        if !is_slug(&o.id, 48) || !OPTION_TYPES.contains(&o.kind.as_str()) {
            return Err(format!(
                "{}: bad option '{}' of type '{}'",
                m.id, o.id, o.kind
            ));
        }
        if o.kind == "enum" && o.choices.is_empty() {
            return Err(format!("{}: enum option '{}' has no choices", m.id, o.id));
        }
        check_option_value(o, &o.default).map_err(|e| format!("{}: default of {e}", m.id))?;
    }
    Ok(())
}

fn check_option_value(o: &LabOption, v: &Value) -> Result<Value, String> {
    let bounds = |x: f64| -> Result<(), String> {
        if o.min.is_some_and(|lo| x < lo) || o.max.is_some_and(|hi| x > hi) {
            let range = match (o.min, o.max) {
                (Some(lo), Some(hi)) => format!("between {lo} and {hi}"),
                (Some(lo), None) => format!("at least {lo}"),
                (_, hi) => format!("at most {}", hi.unwrap_or(f64::INFINITY)),
            };
            return Err(format!("'{}' is {x}; it must be {range}", o.id));
        }
        Ok(())
    };
    match o.kind.as_str() {
        "float" => {
            let x = v
                .as_f64()
                .filter(|x| x.is_finite())
                .ok_or(format!("'{}' must be a finite number", o.id))?;
            bounds(x)?;
            Ok(json!(x))
        }
        "int" => {
            let x = v.as_i64().ok_or(format!("'{}' must be an integer", o.id))?;
            bounds(x as f64)?;
            Ok(json!(x))
        }
        "bool" => v
            .as_bool()
            .map(Value::Bool)
            .ok_or(format!("'{}' must be true or false", o.id)),
        "enum" => match v.as_str() {
            Some(s) if o.choices.iter().any(|c| c == s) => Ok(json!(s)),
            _ => Err(format!("'{}' must be one of {}", o.id, o.choices.join(", "))),
        },
        "string" => match v.as_str() {
            Some(s) if s.len() <= 1024 && !s.chars().any(char::is_control) => Ok(json!(s)),
            _ => Err(format!("'{}' must be a short single-line string", o.id)),
        },
        other => Err(format!("unknown option type '{other}'")),
    }
}

fn validate_input_kind(ctx: &str, kind: Option<&str>) -> Result<(), String> {
    if let Some(k) = kind {
        if !matches!(k, "file" | "directory") {
            return Err(format!(
                "{ctx}: input_kind '{k}' must be 'file' or 'directory'"
            ));
        }
    }
    Ok(())
}

fn input_accepts_directory(m: &LabManifest, spec: &LabInput) -> bool {
    if spec.input_kind.as_deref() == Some("file") {
        return false;
    }
    if spec.accepts_directory
        || spec.input_kind.as_deref() == Some("directory")
        || spec.kind == "directory"
    {
        return true;
    }
    (m.accepts_directory || m.input_kind.as_deref() == Some("directory"))
        && m.inputs.len() == 1
        && spec.extensions.is_empty()
}

/// Unknown keys are rejected, missing keys take the manifest default.
pub fn validate_options(
    m: &LabManifest,
    given: &Map<String, Value>,
) -> Result<Map<String, Value>, String> {
    if let Some(k) = given
        .keys()
        .find(|k| !m.options.iter().any(|o| &o.id == *k))
    {
        return Err(format!("unknown option '{k}' for {}", m.id));
    }
    let mut out = Map::new();
    for o in &m.options {
        let v = given.get(&o.id).unwrap_or(&o.default);
        out.insert(o.id.clone(), check_option_value(o, v)?);
    }
    Ok(out)
}

pub fn locate_toolkits_dir() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("CGS_TOOLKITS_DIR") {
        let p = PathBuf::from(p.trim());
        if p.join("_runtime").is_dir() {
            return std::fs::canonicalize(&p).ok();
        }
    }
    [
        PathBuf::from("toolkits"),
        PathBuf::from("../toolkits"),
        PathBuf::from("../../toolkits"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../toolkits"),
    ]
    .into_iter()
    .find(|c| c.join("_runtime").is_dir())
    .and_then(|c| std::fs::canonicalize(c).ok())
}

pub fn load_manifest(toolkits: &Path, id: &str) -> Result<LabManifest, String> {
    if !is_slug(id, 48) {
        return Err("invalid lab id".into());
    }
    let path = toolkits.join(id).join("toolkit.toml");
    let text = std::fs::read_to_string(&path).map_err(|_| format!("no lab '{id}'"))?;
    let m: LabManifest = toml::from_str(&text).map_err(|e| format!("{id}/toolkit.toml: {e}"))?;
    if m.id != id {
        return Err(format!("{id}/toolkit.toml declares id '{}'", m.id));
    }
    validate_manifest(&m)?;
    Ok(m)
}

pub fn list_manifests(toolkits: &Path) -> Vec<Result<LabManifest, String>> {
    let mut ids: Vec<String> = std::fs::read_dir(toolkits)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().join("toolkit.toml").is_file())
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    ids.sort();
    ids.iter().map(|id| load_manifest(toolkits, id)).collect()
}

// ---------------------------------------------------------------- state

/// Cancel flag and wake-up for one running job.
type CancelHandle = (Arc<AtomicBool>, Arc<Notify>);

#[derive(Clone, Default)]
pub struct LabsState {
    active: Arc<Mutex<HashMap<String, CancelHandle>>>,
    seq: Arc<AtomicU64>,
    /// Interpreter and toolkits-folder overrides used by tests.
    python_override: Arc<Mutex<Option<String>>>,
    toolkits_override: Arc<Mutex<Option<PathBuf>>>,
    toolkits_disabled: Arc<AtomicBool>,
}

impl LabsState {
    #[cfg(test)]
    pub fn set_overrides(&self, py: Option<String>, toolkits: Option<PathBuf>) {
        self.toolkits_disabled.store(false, Ordering::Relaxed);
        *self.python_override.lock().unwrap() = py;
        *self.toolkits_override.lock().unwrap() = toolkits;
    }

    /// Override the `toolkits/` directory for integration tests (`Some(dir)` uses `dir`; `None`
    /// simulates a missing `toolkits/` folder without mutating process-global env vars).
    #[doc(hidden)]
    pub fn set_toolkits_override_for_test(&self, toolkits: Option<PathBuf>) {
        match toolkits {
            Some(dir) => {
                self.toolkits_disabled.store(false, Ordering::Relaxed);
                *self.toolkits_override.lock().unwrap() = Some(dir);
            }
            None => {
                *self.toolkits_override.lock().unwrap() = None;
                self.toolkits_disabled.store(true, Ordering::Relaxed);
            }
        }
    }

    fn toolkits_dir(&self) -> Option<PathBuf> {
        if self.toolkits_disabled.load(Ordering::Relaxed) {
            return None;
        }
        self.toolkits_override
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .or_else(locate_toolkits_dir)
    }

    /// Interpreter for a lab and the managed env group it lives in: the test override, else the
    /// installed managed env named by the manifest's `env`, else the default chain (group `None`).
    fn python_for(
        &self,
        envs: &crate::envs::EnvsManager,
        m: &LabManifest,
    ) -> (String, Option<String>) {
        if let Some(py) = self.python_override.lock().ok().and_then(|g| g.clone()) {
            return (py, None);
        }
        m.env
            .as_deref()
            .and_then(|g| Some((envs.managed_python_for_group(g)?, g)))
            .map(|(p, g)| (p.to_string_lossy().into_owned(), Some(g.to_string())))
            .unwrap_or_else(|| (resolve_python_executable(), None))
    }

    fn is_active(&self, id: &str) -> bool {
        self.active
            .lock()
            .map(|g| g.contains_key(id))
            .unwrap_or(false)
    }
}

fn labs_root(state: &AppState) -> PathBuf {
    state.cache.root().join("labs")
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn err(code: StatusCode, msg: impl Into<String>) -> Response {
    (code, Json(json!({ "ok": false, "error": msg.into() }))).into_response()
}

fn gate(state: &AppState) -> Result<(), Response> {
    let (allowed, reason) = state.notebook.execution_policy();
    if allowed {
        Ok(())
    } else {
        Err(err(StatusCode::FORBIDDEN, reason))
    }
}

fn toolkits_or_err(state: &AppState) -> Result<PathBuf, Response> {
    state.labs.toolkits_dir().ok_or_else(|| {
        err(
            StatusCode::SERVICE_UNAVAILABLE,
            "toolkits/ folder not found; set CGS_TOOLKITS_DIR",
        )
    })
}

fn is_job_id(s: &str) -> bool {
    s.starts_with("lab-") && is_slug(s, 64)
}

/// Keep `[A-Za-z0-9._-]`, at most 100 chars, never a leading dot.
pub fn sanitize_file_name(raw: &str) -> Option<String> {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = base
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .take(100)
        .collect();
    let clean = clean.trim_start_matches('.').to_string();
    (!clean.is_empty()).then_some(clean)
}

fn has_allowed_ext(name: &str, slot: &LabInput) -> bool {
    let lower = name.to_ascii_lowercase();
    slot.extensions.is_empty()
        || slot
            .extensions
            .iter()
            .any(|e| lower.ends_with(&e.to_ascii_lowercase()))
}

/// A file named as a text table must be text: every adapter reads these as UTF-8.
fn check_text_table(name: &str, label: &str, body: &[u8]) -> Result<(), String> {
    let lower = name.to_ascii_lowercase();
    let text = [".csv", ".tsv", ".txt", ".ecsv"].iter().any(|e| lower.ends_with(e));
    if text && (body.contains(&0) || std::str::from_utf8(body).is_err()) {
        return Err(format!("{label}: {name} is not a text file (UTF-8)"));
    }
    Ok(())
}

/// Refuse an upload whose content cannot be what the slot asks for, so the job never fails later
/// with a raw parser error.
fn check_input_content(kind: &str, label: &str, body: &[u8]) -> Result<(), String> {
    const HDF5_MAGIC: &[u8; 8] = b"\x89HDF\r\n\x1a\n";
    match kind {
        "hdf5" | "tng_hdf5" | "swift_hdf5" | "gizmo_hdf5" => {
            if !body.starts_with(HDF5_MAGIC) {
                return Err(format!(
                    "{label} must be a valid HDF5 file (missing \\x89HDF magic header)"
                ));
            }
            Ok(())
        }
        "line_flux_table" => {
            let text = std::str::from_utf8(body).map_err(|_| format!("{label} must be a text file"))?;
            let has_row = text
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty() && !l.starts_with('#'))
                .any(|l| {
                    l.split(|c: char| c.is_whitespace() || c == ',')
                        .skip(1)
                        .any(|t| t.parse::<f64>().is_ok_and(f64::is_finite))
                });
            if has_row {
                Ok(())
            } else {
                Err(format!(
                    "{label} has no numeric rows; expected lines such as 'O3_5007A 424.7'"
                ))
            }
        }
        "spectrum_table" => {
            if body.starts_with(b"SIMPLE  =") {
                return Ok(());
            }
            if body.starts_with(&[0x1f, 0x8b]) {
                let mut hdr = [0u8; 9];
                let mut dec = flate2::read::GzDecoder::new(body);
                let mut read = 0usize;
                while read < hdr.len() {
                    match std::io::Read::read(&mut dec, &mut hdr[read..]) {
                        Ok(0) => break,
                        Ok(n) => read += n,
                        Err(_) => {
                            return Err(format!(
                                "{label} is not a valid gzip-compressed FITS spectrum"
                            ));
                        }
                    }
                }
                if hdr[..read].starts_with(b"SIMPLE  =") {
                    return Ok(());
                }
                return Err(format!(
                    "{label} gzip payload must be a FITS file (missing 'SIMPLE  =' header)"
                ));
            }
            let text = std::str::from_utf8(body).map_err(|_| {
                format!("{label} must be a UTF-8 ASCII table or a FITS spectrum")
            })?;
            let numeric_rows = text
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty() && !l.starts_with('#'))
                .filter(|l| {
                    l.split(|c: char| c.is_whitespace() || c == ',' || c == ';')
                        .filter(|t| t.parse::<f64>().is_ok_and(f64::is_finite))
                        .count()
                        >= 2
                })
                .count();
            if numeric_rows >= 2 {
                Ok(())
            } else {
                Err(format!(
                    "{label} has too few numeric rows; expected wavelength and flux columns"
                ))
            }
        }
        "mesa_table" => {
            let text = std::str::from_utf8(body)
                .map_err(|_| format!("{label} must be a UTF-8 MESA .data text file"))?;
            let has_mesa_cols = (text.contains("log_L") && text.contains("log_Teff"))
                || (text.contains("zone") && text.contains("mass"))
                || (text.contains("logT") && text.contains("logRho"));
            let has_num = text
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty() && !l.starts_with('#'))
                .any(|l| {
                    l.split_whitespace()
                        .filter(|t| t.parse::<f64>().is_ok_and(f64::is_finite))
                        .count()
                        >= 2
                });
            if has_mesa_cols && has_num {
                Ok(())
            } else {
                Err(format!(
                    "{label} does not look like a MESA history.data or profile*.data table"
                ))
            }
        }
        _ => Ok(()),
    }
}

fn looks_like_pyneb_label(tok: &str) -> bool {
    let trimmed = tok.trim();
    let Some((atom, wave)) = trimmed.split_once('_') else {
        return false;
    };
    !atom.is_empty()
        && atom.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
        && atom.chars().all(|c| c.is_ascii_alphanumeric())
        && wave.chars().next().is_some_and(|c| c.is_ascii_digit())
}

fn split_pyneb_row(line: &str) -> Vec<&str> {
    if line.contains(',') {
        line.split(',').map(str::trim).collect()
    } else if line.contains('\t') {
        line.split('\t').map(str::trim).collect()
    } else {
        line.split_whitespace().collect()
    }
}

/// Stricter PyNeb line-table validation so malformed uploads fail clearly at upload time
/// instead of failing later inside Python with a raw ValueError/IndexError traceback.
fn check_pyneb_line_table(label: &str, body: &[u8]) -> Result<(), String> {
    let text = std::str::from_utf8(body)
        .map_err(|_| format!("{label} must be a UTF-8 text file"))?;
    let rows: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .collect();
    if rows.len() < 2 {
        return Err(format!(
            "{label} must contain a header row and at least one emission-line data row (such as 'LINE OBJ1' and 'O3_5007A 424.7')"
        ));
    }

    let header = split_pyneb_row(rows[0]);
    if header.len() < 2 || header.iter().any(|h| h.is_empty()) {
        return Err(format!(
            "{label} header row must have at least 2 non-empty columns (for example: 'LINE OBJ1')"
        ));
    }

    let cols_mode = header.iter().skip(1).any(|t| looks_like_pyneb_label(t));
    let mut rows_mode = false;
    for (idx, row) in rows.iter().enumerate().skip(1) {
        let cells = split_pyneb_row(row);
        if cells.len() != header.len() {
            return Err(format!(
                "{label} row {} has {} column(s), expected {} to match the header",
                idx + 1,
                cells.len(),
                header.len()
            ));
        }
        if cells[0].is_empty() {
            return Err(format!(
                "{label} row {} has an empty label/name cell",
                idx + 1
            ));
        }
        if looks_like_pyneb_label(cells[0]) {
            rows_mode = true;
        }
        let is_meta_row = !cols_mode && matches!(cells[0], "E(B-V)" | "cHbeta");
        for (col_idx, cell) in cells.iter().enumerate().skip(1) {
            let is_meta_col = cols_mode
                && header
                    .get(col_idx)
                    .is_some_and(|h| matches!(*h, "E(B-V)" | "cHbeta"));
            if cell.is_empty() {
                return Err(format!(
                    "{label} contains an empty intensity cell on row {}",
                    idx + 1
                ));
            }
            let val = cell.parse::<f64>().map_err(|_| {
                format!(
                    "{label} contains non-numeric intensity '{}' on row {}",
                    cell,
                    idx + 1
                )
            })?;
            if !val.is_finite() {
                return Err(format!(
                    "{label} contains non-finite value '{}' on row {}",
                    cell,
                    idx + 1
                ));
            }
            if !is_meta_row && !is_meta_col && val < 0.0 {
                return Err(format!(
                    "{label} contains negative line intensity {} on row {}; intensities must be >= 0",
                    val,
                    idx + 1
                ));
            }
        }
    }

    if !cols_mode && !rows_mode {
        return Err(format!(
            "{label} does not contain recognizable PyNeb line labels (expected labels like 'O3_5007A', 'N2_6584A', 'H1r_4861A')"
        ));
    }
    Ok(())
}

fn strip_python_exception_prefix(msg: &str) -> &str {
    if let Some((prefix, rest)) = msg.split_once(':') {
        let p = prefix.trim();
        let is_ident_path = !p.is_empty()
            && p.split('.').all(|seg| {
                !seg.is_empty()
                    && seg
                        .chars()
                        .next()
                        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
                    && seg.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            });
        let is_exc_name = is_ident_path
            && (p.ends_with("Error")
                || p.ends_with("Exception")
                || p.ends_with("Warning")
                || matches!(
                    p,
                    "StopIteration"
                        | "StopAsyncIteration"
                        | "SystemExit"
                        | "KeyboardInterrupt"
                        | "GeneratorExit"
                ));
        if is_exc_name {
            return rest.trim();
        }
    }
    msg
}

/// Strip raw Python exception class names and traceback/path noise from lab job errors.
fn format_lab_job_error(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "Lab job failed without an error message".to_string();
    }
    let cleaned = crate::cosmo_igm_upstream::sanitize_worker_stderr(trimmed);
    if cleaned.is_empty() {
        return "Lab job failed without an error message".to_string();
    }
    let mut msg = cleaned.as_str();
    for _ in 0..3 {
        let next = strip_python_exception_prefix(msg);
        if next == msg || next.is_empty() {
            break;
        }
        msg = next;
    }
    if msg.is_empty() {
        cleaned
    } else {
        msg.to_string()
    }
}

// ---------------------------------------------------------------- engine probe

/// Version of the upstream distribution in the lab interpreter, without importing it.
/// `env_group` is the managed env it was probed in (`None`: the default interpreter), and
/// `env` the group the manifest asks for, so the UI can offer that install.
async fn probe_upstream((python, env_group): (String, Option<String>), m: &LabManifest) -> Value {
    let python = python.as_str();
    let mut cmd = Command::new(python);
    cmd.arg("-I")
        .arg("-B")
        .arg("-c")
        .arg("import sys, importlib.metadata as m\ntry: print(m.version(sys.argv[1]))\nexcept Exception: print('')")
        .arg(&m.upstream.package)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    configure_sanitized_python_env(&mut cmd);
    let out = tokio::time::timeout(Duration::from_secs(15), cmd.output()).await;
    let version = match out {
        Ok(Ok(o)) if o.status.success() => String::from_utf8_lossy(&o.stdout).trim().to_string(),
        _ => String::new(),
    };
    let mut engine = json!({
        "available": !version.is_empty(),
        "version": (!version.is_empty()).then_some(version),
        "python": security::sanitized_path_label(Path::new(python)),
        "env_group": env_group,
        "env": m.env,
        // The lab framework itself always runs the package; this is about the lab's plain Run button.
        "run_uses_upstream": crate::toolkit_guard::default_run_can_use_upstream(&m.id),
    });
    if let Some(caveat) = lab_preflight_caveat(&m.id) {
        engine["preflight"] = json!(caveat);
    }
    engine
}

const LABS_LIST_CACHE_CONTROL: &str = "private, no-cache";

pub(crate) async fn labs_list_handler(
    State(state): State<AppState>,
    req_headers: HeaderMap,
) -> Response {
    let dir = match toolkits_or_err(&state) {
        Ok(d) => d,
        Err(r) => return r,
    };
    let mut labs = Vec::new();
    let mut errors = Vec::new();
    for m in list_manifests(&dir) {
        match m {
            Ok(m) => {
                let engine = probe_upstream(state.labs.python_for(&state.envs, &m), &m).await;
                labs.push(
                    json!({ "id": m.id, "name": m.name, "summary": m.summary, "engine": engine }),
                );
            }
            Err(e) => errors.push(e),
        }
    }
    let payload = json!({
        "labs": labs,
        "errors": errors,
        "preflight_caveats": LAB_PREFLIGHT_CAVEATS,
    });
    crate::json_sha256_etag_response(&req_headers, &payload, LABS_LIST_CACHE_CONTROL)
}

pub(crate) async fn lab_get_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let dir = match toolkits_or_err(&state) {
        Ok(d) => d,
        Err(r) => return r,
    };
    let m = match load_manifest(&dir, &id) {
        Ok(m) => m,
        Err(e) => return err(StatusCode::NOT_FOUND, e),
    };
    let engine = probe_upstream(state.labs.python_for(&state.envs, &m), &m).await;
    Json(json!({ "manifest": m, "engine": engine })).into_response()
}

// ---------------------------------------------------------------- inputs and sessions

#[derive(Deserialize)]
pub struct UploadQuery {
    toolkit: String,
    name: String,
}

fn session_dir(state: &AppState, sid: &str) -> Result<PathBuf, Response> {
    if !is_slug(sid, 64) || sid.len() < 8 {
        return Err(err(
            StatusCode::BAD_REQUEST,
            "session id must be 8-64 chars of [a-z0-9_-]",
        ));
    }
    Ok(labs_root(state).join("sessions").join(sid))
}

pub(crate) async fn lab_upload_handler(
    State(state): State<AppState>,
    AxumPath((sid, slot)): AxumPath<(String, String)>,
    Query(q): Query<UploadQuery>,
    body: Bytes,
) -> Response {
    if let Err(r) = gate(&state) {
        return r;
    }
    let dir = match toolkits_or_err(&state) {
        Ok(d) => d,
        Err(r) => return r,
    };
    let m = match load_manifest(&dir, &q.toolkit) {
        Ok(m) => m,
        Err(e) => return err(StatusCode::NOT_FOUND, e),
    };
    let Some(spec) = m.inputs.iter().find(|i| i.id == slot) else {
        return err(
            StatusCode::BAD_REQUEST,
            format!("{} has no input '{slot}'", m.id),
        );
    };
    let Some(name) = sanitize_file_name(&q.name) else {
        return err(
            StatusCode::BAD_REQUEST,
            "file name is empty after sanitising",
        );
    };
    if !has_allowed_ext(&name, spec) {
        return err(
            StatusCode::BAD_REQUEST,
            format!("{} accepts {}", spec.label, spec.extensions.join(", ")),
        );
    }
    if body.len() as u64 > spec.max_bytes.min(MAX_UPLOAD_BYTES) {
        return err(
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("{} is limited to {} bytes", spec.label, spec.max_bytes),
        );
    }
    if spec.input_kind.as_deref() == Some("directory") && spec.extensions.is_empty() {
        return err(
            StatusCode::BAD_REQUEST,
            format!("{} is a folder; a single file cannot be used", spec.label),
        );
    }
    if let Err(e) = check_text_table(&name, &spec.label, &body)
        .and_then(|()| check_input_content(&spec.kind, &spec.label, &body))
    {
        return err(StatusCode::BAD_REQUEST, e);
    }
    if m.id == "pyneb" && spec.kind == "line_flux_table" {
        if let Err(e) = check_pyneb_line_table(&spec.label, &body) {
            return err(StatusCode::BAD_REQUEST, e);
        }
    }
    let sdir = match session_dir(&state, &sid) {
        Ok(d) => d.join("inputs"),
        Err(r) => return r,
    };
    let file = format!("{slot}__{name}");
    if let Err(e) =
        std::fs::create_dir_all(&sdir).and_then(|_| std::fs::write(sdir.join(&file), &body))
    {
        return err(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("could not store the upload: {e}"),
        );
    }
    let preview: Vec<String> = String::from_utf8_lossy(&body[..body.len().min(8192)])
        .lines()
        .take(40)
        .map(|l| l.chars().take(240).collect())
        .collect();
    Json(json!({ "ok": true, "ref": format!("session:{sid}/{file}"), "name": name, "bytes": body.len(), "preview": preview }))
        .into_response()
}

pub(crate) async fn lab_session_put_handler(
    State(state): State<AppState>,
    AxumPath(sid): AxumPath<String>,
    body: Bytes,
) -> Response {
    if let Err(r) = gate(&state) {
        return r;
    }
    let dir = match session_dir(&state, &sid) {
        Ok(d) => d,
        Err(r) => return r,
    };
    if body.len() > MAX_SESSION_BYTES {
        return err(StatusCode::PAYLOAD_TOO_LARGE, "session document too large");
    }
    let mut doc: Map<String, Value> = match serde_json::from_slice(&body) {
        Ok(Value::Object(o)) => o,
        _ => return err(StatusCode::BAD_REQUEST, "session must be a JSON object"),
    };
    if !doc
        .get("toolkit")
        .and_then(Value::as_str)
        .is_some_and(|t| is_slug(t, 48))
    {
        return err(StatusCode::BAD_REQUEST, "session.toolkit must be a lab id");
    }
    doc.insert("id".into(), json!(sid));
    doc.insert("updated_ms".into(), json!(now_ms()));
    let text = Value::Object(doc).to_string();
    if let Err(e) =
        std::fs::create_dir_all(&dir).and_then(|_| std::fs::write(dir.join("session.json"), text))
    {
        return err(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("could not save the session: {e}"),
        );
    }
    Json(json!({ "ok": true })).into_response()
}

pub(crate) async fn lab_session_get_handler(
    State(state): State<AppState>,
    AxumPath(sid): AxumPath<String>,
) -> Response {
    let dir = match session_dir(&state, &sid) {
        Ok(d) => d,
        Err(r) => return r,
    };
    match std::fs::read_to_string(dir.join("session.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
    {
        Some(v) => Json(v).into_response(),
        None => err(StatusCode::NOT_FOUND, "no such session"),
    }
}

#[derive(Deserialize)]
pub struct SessionsQuery {
    #[serde(default)]
    toolkit: Option<String>,
}

pub(crate) async fn lab_sessions_list_handler(
    State(state): State<AppState>,
    Query(q): Query<SessionsQuery>,
) -> Response {
    let root = labs_root(&state).join("sessions");
    let mut out: Vec<Value> = std::fs::read_dir(&root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| std::fs::read_to_string(e.path().join("session.json")).ok())
        .filter_map(|t| serde_json::from_str::<Value>(&t).ok())
        .filter(|v| q.toolkit.as_deref().is_none_or(|t| v.get("toolkit").and_then(Value::as_str) == Some(t)))
        .map(|v| json!({ "id": v["id"], "toolkit": v["toolkit"], "title": v.get("title").cloned().unwrap_or(Value::Null), "updated_ms": v["updated_ms"] }))
        .collect();
    out.sort_by_key(|v| std::cmp::Reverse(v["updated_ms"].as_u64().unwrap_or(0)));
    out.truncate(MAX_LISTED);
    Json(json!({ "sessions": out })).into_response()
}

// ---------------------------------------------------------------- run

#[derive(Deserialize)]
pub struct LabRunRequest {
    toolkit: String,
    action: String,
    #[serde(default)]
    session_id: Option<String>,
    #[serde(default)]
    inputs: HashMap<String, String>,
    #[serde(default)]
    options: Map<String, Value>,
    #[serde(default)]
    timeout_s: Option<u64>,
    #[serde(default)]
    target: Option<String>,
}

/// Confine an already-canonicalized multi-file directory input (e.g., RAMSES `output_XXXXX`):
/// verifies the directory itself stays inside `allowed_roots` and is non-sensitive, walks all
/// subdirectories, rejects any broken or escaping symlinks (both escaping `canon_dir` and
/// escaping `allowed_roots`), and caps total regular-file bytes at `max_bytes`.
fn validate_confined_input_dir(
    canon_dir: &Path,
    allowed_roots: &[PathBuf],
    label: &str,
    max_bytes: u64,
) -> Result<(), String> {
    if !canon_dir.is_dir() {
        return Err(format!("{label} is not a directory"));
    }
    if !security::is_within_allowed_roots(canon_dir, allowed_roots)
        || security::is_sensitive_home_path(canon_dir)
    {
        return Err(format!(
            "Access denied: {label} '{}' is outside allowed input roots",
            security::sanitized_path_label(canon_dir)
        ));
    }

    let mut stack = vec![canon_dir.to_path_buf()];
    let mut visited = 0usize;
    let mut total_bytes = 0u64;

    while let Some(dir) = stack.pop() {
        let entries = std::fs::read_dir(&dir).map_err(|e| {
            format!(
                "Cannot read {label} directory '{}': {e}",
                security::sanitized_path_label(&dir)
            )
        })?;
        for entry in entries {
            let entry = entry.map_err(|e| {
                format!(
                    "Cannot inspect entry in {label} directory '{}': {e}",
                    security::sanitized_path_label(&dir)
                )
            })?;
            visited += 1;
            if visited > MAX_DIR_ENTRIES {
                return Err(format!(
                    "{label} directory exceeds maximum entry limit ({MAX_DIR_ENTRIES})"
                ));
            }
            let ep = entry.path();
            let sym_meta = std::fs::symlink_metadata(&ep).map_err(|e| {
                format!(
                    "{label} cannot inspect entry '{}': {e}",
                    security::sanitized_path_label(&ep)
                )
            })?;
            let canon_entry = std::fs::canonicalize(&ep).map_err(|e| {
                format!(
                    "{label} contains unreadable or broken entry '{}': {e}",
                    security::sanitized_path_label(&ep)
                )
            })?;
            if !canon_entry.starts_with(canon_dir) {
                return Err(format!(
                    "{label} contains symlink or path '{}' escaping the input directory",
                    security::sanitized_path_label(&ep)
                ));
            }
            if !security::is_within_allowed_roots(&canon_entry, allowed_roots)
                || security::is_sensitive_home_path(&canon_entry)
            {
                return Err(format!(
                    "{label} contains entry '{}' outside allowed input roots",
                    security::sanitized_path_label(&ep)
                ));
            }
            let is_symlink = sym_meta.file_type().is_symlink();
            if is_symlink && canon_entry.is_dir() {
                return Err(format!(
                    "{label} contains unsupported directory symlink '{}'",
                    security::sanitized_path_label(&ep)
                ));
            }
            if !is_symlink && canon_entry.is_dir() {
                stack.push(canon_entry);
            } else if canon_entry.is_file() {
                let len = canon_entry
                    .metadata()
                    .map(|md| md.len())
                    .unwrap_or(u64::MAX);
                total_bytes = total_bytes.saturating_add(len);
                if total_bytes > max_bytes {
                    return Err(format!("{label} is limited to {max_bytes} bytes"));
                }
            } else {
                return Err(format!(
                    "{label} contains unsupported non-file entry '{}'",
                    security::sanitized_path_label(&ep)
                ));
            }
        }
    }
    Ok(())
}

/// `session:<sid>/<file>`, `example`, or `path:<server path>` inside the allowed data roots.
fn resolve_input_ref(
    state: &AppState,
    toolkits: &Path,
    m: &LabManifest,
    spec: &LabInput,
    raw: &str,
) -> Result<PathBuf, String> {
    let (canon_path, allowed_roots) = if let Some(rest) = raw.strip_prefix("session:") {
        let (sid, file) = rest.split_once('/').ok_or("bad session reference")?;
        let clean = sanitize_file_name(file)
            .filter(|c| c == file)
            .ok_or("bad file name in reference")?;
        if !is_slug(sid, 64) {
            return Err("bad session id in reference".into());
        }
        let session_inputs = labs_root(state)
            .join("sessions")
            .join(sid)
            .join("inputs");
        let canon_root = std::fs::canonicalize(&session_inputs)
            .map_err(|_| format!("input '{}' was not found", spec.id))?;
        let canon = std::fs::canonicalize(canon_root.join(clean))
            .map_err(|_| format!("input '{}' was not found", spec.id))?;
        if !canon.starts_with(&canon_root) {
            return Err(format!("input '{}' escapes session storage", spec.id));
        }
        (canon, vec![canon_root])
    } else if raw == "example" {
        let ex = spec
            .example
            .as_deref()
            .ok_or(format!("{} has no example for '{}'", m.id, spec.id))?;
        let tk_root = std::fs::canonicalize(toolkits.join(&m.id))
            .map_err(|_| "toolkit folder missing".to_string())?;
        let canon = std::fs::canonicalize(tk_root.join(ex))
            .map_err(|_| "example file missing".to_string())?;
        if !canon.starts_with(&tk_root) {
            return Err("example escapes the toolkit folder".into());
        }
        (canon, vec![tk_root])
    } else if let Some(p) = raw.strip_prefix("path:") {
        let roots = allowed_upstream_data_roots(Some(state.cache.root()));
        let canon = validate_upstream_local_path(p.trim(), &roots, false).map_err(|(_, e)| e)?;
        (canon, roots)
    } else {
        return Err(format!("unknown input reference for '{}'", spec.id));
    };

    let budget = spec.max_bytes.min(MAX_UPLOAD_BYTES);
    if canon_path.is_dir() {
        if !input_accepts_directory(m, spec) {
            return Err(format!("input '{}' is not a file", spec.id));
        }
        validate_confined_input_dir(&canon_path, &allowed_roots, &spec.label, budget)?;
        return Ok(canon_path);
    }

    if !canon_path.is_file() {
        return Err(format!("input '{}' is not a file", spec.id));
    }
    let name = canon_path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    if !has_allowed_ext(name, spec) {
        return Err(format!(
            "{} accepts {}",
            spec.label,
            spec.extensions.join(", ")
        ));
    }
    if canon_path.metadata().map(|md| md.len()).unwrap_or(u64::MAX) > budget {
        return Err(format!(
            "{} is limited to {} bytes",
            spec.label, spec.max_bytes
        ));
    }
    Ok(canon_path)
}

fn write_state(job_dir: &Path, state: &Value) {
    let tmp = job_dir.join("state.json.tmp");
    if std::fs::write(&tmp, state.to_string()).is_ok() {
        let _ = std::fs::rename(&tmp, job_dir.join("state.json"));
    }
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

pub(crate) async fn lab_run_handler(
    State(state): State<AppState>,
    Json(req): Json<LabRunRequest>,
) -> Response {
    if let Err(r) = gate(&state) {
        return r;
    }
    if req.target.as_deref().is_some_and(|t| t != "local") {
        return err(
            StatusCode::BAD_REQUEST,
            "only target \"local\" is available in this version",
        );
    }
    let toolkits = match toolkits_or_err(&state) {
        Ok(d) => d,
        Err(r) => return r,
    };
    let m = match load_manifest(&toolkits, &req.toolkit) {
        Ok(m) => m,
        Err(e) => return err(StatusCode::NOT_FOUND, e),
    };
    let Some(action) = m.actions.iter().find(|a| a.id == req.action).cloned() else {
        return err(
            StatusCode::BAD_REQUEST,
            format!("{} has no action '{}'", m.id, req.action),
        );
    };
    let options = match validate_options(&m, &req.options) {
        Ok(o) => o,
        Err(e) => return err(StatusCode::BAD_REQUEST, e),
    };
    if let Some(k) = req
        .inputs
        .keys()
        .find(|k| !m.inputs.iter().any(|i| &i.id == *k))
    {
        return err(StatusCode::BAD_REQUEST, format!("unknown input '{k}'"));
    }
    let mut inputs = Map::new();
    let mut input_limits = Map::new();
    for spec in &m.inputs {
        match req.inputs.get(&spec.id) {
            Some(raw) => match resolve_input_ref(&state, &toolkits, &m, spec, raw) {
                Ok(p) => {
                    inputs.insert(spec.id.clone(), json!(p.to_string_lossy()));
                    input_limits.insert(
                        spec.id.clone(),
                        json!({
                            "allow_dir": input_accepts_directory(&m, spec),
                            "max_bytes": spec.max_bytes.min(MAX_UPLOAD_BYTES),
                            "max_entries": MAX_DIR_ENTRIES,
                        }),
                    );
                }
                Err(e) => return err(StatusCode::BAD_REQUEST, e),
            },
            None if spec.required => {
                return err(
                    StatusCode::BAD_REQUEST,
                    format!("{} is required", spec.label),
                )
            }
            None => {}
        }
    }
    if let Some(sid) = req.session_id.as_deref() {
        if !is_slug(sid, 64) {
            return err(StatusCode::BAD_REQUEST, "bad session id");
        }
    }
    let cap = action
        .max_timeout_s
        .unwrap_or(action.timeout_s)
        .max(action.timeout_s);
    let timeout_s = req.timeout_s.unwrap_or(action.timeout_s).clamp(1, cap);

    let job_id = format!(
        "lab-{}-{}",
        now_ms(),
        state.labs.seq.fetch_add(1, Ordering::Relaxed)
    );
    let job_dir = labs_root(&state).join("jobs").join(&job_id);
    if let Err(e) = std::fs::create_dir_all(&job_dir) {
        return err(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("could not create the job folder: {e}"),
        );
    }
    let request = json!({
        "toolkit": m.id, "action": action.id, "entry": action.entry,
        "toolkit_dir": toolkits.join(&m.id).to_string_lossy(),
        "inputs": inputs, "input_limits": input_limits, "options": options,
    });
    let _ = std::fs::write(job_dir.join("request.json"), request.to_string());
    let (python, env_group) = state.labs.python_for(&state.envs, &m);
    let record = json!({
        "job_id": job_id, "toolkit": m.id, "action": action.id, "status": "queued",
        "session_id": req.session_id, "options": options, "timeout_s": timeout_s,
        "created_ms": now_ms(), "target": "local", "env_group": env_group,
    });
    write_state(&job_dir, &record);

    let cancel = Arc::new(AtomicBool::new(false));
    let notify = Arc::new(Notify::new());
    if let Ok(mut g) = state.labs.active.lock() {
        g.insert(job_id.clone(), (cancel.clone(), notify.clone()));
    }
    let runtime = toolkits.join("_runtime").join("halosight_lab_run.py");
    let st = state.clone();
    let id = job_id.clone();
    tokio::spawn(async move {
        execute_lab_job(
            &st,
            &job_dir,
            record,
            &python,
            &runtime,
            Duration::from_secs(timeout_s),
            cancel,
            notify,
        )
        .await;
        if let Ok(mut g) = st.labs.active.lock() {
            g.remove(&id);
        }
    });
    (
        StatusCode::ACCEPTED,
        Json(json!({ "ok": true, "job_id": job_id, "status": "queued" })),
    )
        .into_response()
}

#[allow(clippy::too_many_arguments)]
async fn execute_lab_job(
    state: &AppState,
    job_dir: &Path,
    mut record: Value,
    python: &str,
    runtime: &Path,
    timeout: Duration,
    cancel: Arc<AtomicBool>,
    notify: Arc<Notify>,
) {
    let finish = |record: &mut Value, status: &str, error: Option<String>, code: Option<i32>| {
        record["status"] = json!(status);
        record["error"] = json!(error);
        record["exit_code"] = json!(code);
        record["finished_ms"] = json!(now_ms());
        write_state(job_dir, record);
    };
    let sem = state.upstream_runner.concurrency_sem.clone();
    let _permit = tokio::select! {
        biased;
        _ = wait_cancel(&cancel, &notify) => return finish(&mut record, "cancelled", Some("cancelled while queued".into()), None),
        p = sem.acquire_owned() => match p { Ok(p) => p, Err(_) => return finish(&mut record, "failed", Some("runner shutting down".into()), None) },
    };
    let log = match std::fs::File::create(job_dir.join("log.txt")) {
        Ok(f) => f,
        Err(e) => return finish(&mut record, "failed", Some(format!("log file: {e}")), None),
    };
    let log_err = match log.try_clone() {
        Ok(f) => f,
        Err(e) => return finish(&mut record, "failed", Some(format!("log file: {e}")), None),
    };
    let mut cmd = Command::new(python);
    cmd.arg("-I").arg("-B").arg(runtime).arg("--job-dir").arg(job_dir);
    configure_sanitized_python_env(&mut cmd);
    cmd.env("MPLBACKEND", "Agg");
    #[cfg(unix)]
    cmd.process_group(0);
    cmd.current_dir(job_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err))
        .kill_on_drop(true);
    security::prepare_isolated_subprocess(&mut cmd);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return finish(
                &mut record,
                "failed",
                Some(format!("could not start {python}: {e}")),
                None,
            )
        }
    };
    let mut guard = security::ChildProcessGroupGuard::new(child.id());
    record["status"] = json!("running");
    record["started_ms"] = json!(now_ms());
    record["pid"] = json!(child.id());
    write_state(job_dir, &record);

    let outcome = tokio::select! {
        biased;
        _ = wait_cancel(&cancel, &notify) => Err(("cancelled", "cancelled by user".to_string())),
        _ = tokio::time::sleep(timeout) => Err(("failed", format!("stopped after the {} s time limit", timeout.as_secs()))),
        s = child.wait() => Ok(s),
    };
    match outcome {
        Ok(Ok(status)) => {
            guard.disarm();
            let done = read_events(job_dir)
                .0
                .into_iter()
                .rev()
                .find(|e| e["t"] == "done");
            let ok = status.success() && done.as_ref().is_some_and(|d| d["ok"] == true);
            let error = if ok {
                None
            } else {
                Some(
                    done.and_then(|d| d["error"].as_str().map(format_lab_job_error))
                        .unwrap_or_else(|| format!("process exited with {status}")),
                )
            };
            finish(
                &mut record,
                if ok { "succeeded" } else { "failed" },
                error,
                status.code(),
            );
        }
        Ok(Err(e)) => {
            guard.kill_now();
            guard.disarm();
            finish(
                &mut record,
                "failed",
                Some(format!("wait failed: {e}")),
                None,
            );
        }
        Err((status, msg)) => {
            guard.kill_now();
            let _ = child.kill().await;
            let _ = child.wait().await;
            guard.disarm();
            if let Ok(mut f) = std::fs::OpenOptions::new()
                .append(true)
                .open(job_dir.join("log.txt"))
            {
                let _ = writeln!(f, "[halosight] {msg}");
            }
            finish(&mut record, status, Some(msg), None);
        }
    }
}

async fn wait_cancel(flag: &AtomicBool, notify: &Notify) {
    loop {
        let n = notify.notified();
        if flag.load(Ordering::SeqCst) {
            return;
        }
        n.await;
    }
}

/// Parsed events plus a flag for a truncated file. Unparseable lines are skipped.
fn read_events(job_dir: &Path) -> (Vec<Value>, bool) {
    let path = job_dir.join("events.ndjson");
    let len = path.metadata().map(|m| m.len()).unwrap_or(0);
    let text = read_tail(&path, MAX_EVENTS_BYTES);
    let events = text
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .collect();
    (events, len > MAX_EVENTS_BYTES)
}

fn read_tail(path: &Path, max: u64) -> String {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(path) else {
        return String::new();
    };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    if len > max {
        let _ = f.seek(SeekFrom::Start(len - max));
    }
    let mut buf = Vec::new();
    let _ = f.take(max).read_to_end(&mut buf);
    String::from_utf8_lossy(&buf).into_owned()
}

fn job_dir_checked(state: &AppState, id: &str) -> Result<PathBuf, Response> {
    if !is_job_id(id) {
        return Err(err(StatusCode::BAD_REQUEST, "bad job id"));
    }
    let dir = labs_root(state).join("jobs").join(id);
    if dir.join("state.json").is_file() {
        Ok(dir)
    } else {
        Err(err(StatusCode::NOT_FOUND, "no such job"))
    }
}

/// The record, with a job that is not running in this server process reported as interrupted.
fn current_record(state: &AppState, id: &str, dir: &Path) -> Value {
    let mut rec = read_json(&dir.join("state.json")).unwrap_or_else(|| json!({ "job_id": id }));
    let live = matches!(rec["status"].as_str(), Some("queued" | "running"));
    if live && !state.labs.is_active(id) {
        rec["status"] = json!("interrupted");
        rec["error"] =
            json!("the server stopped while this job was running; partial results are kept");
        write_state(dir, &rec);
    }
    rec
}

fn job_view(state: &AppState, id: &str, dir: &Path) -> Value {
    let rec = current_record(state, id, dir);
    let (events, truncated) = read_events(dir);
    let mut progress = Value::Null;
    let mut stage = Value::Null;
    let mut engines = Vec::new();
    let mut artifacts = Vec::new();
    let mut logs = Vec::new();
    let mut summary = Value::Null;
    for e in &events {
        match e["t"].as_str() {
            Some("progress") => {
                progress = e["frac"].clone();
                stage = e["stage"].clone();
            }
            Some("engine") => engines.push(e.clone()),
            Some("artifact") => artifacts.push(e.clone()),
            Some("log") => logs.push(e["msg"].clone()),
            Some("done") => summary = e.get("summary").cloned().unwrap_or(Value::Null),
            _ => {}
        }
    }
    let skip = logs.len().saturating_sub(50);
    json!({
        "job": rec, "progress": progress, "stage": stage, "engines": engines, "artifacts": artifacts,
        "messages": &logs[skip..], "summary": summary, "events_truncated": truncated,
        "log_tail": read_tail(&dir.join("log.txt"), LOG_TAIL_BYTES),
    })
}

pub(crate) async fn lab_job_get_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match job_dir_checked(&state, &id) {
        Ok(dir) => Json(job_view(&state, &id, &dir)).into_response(),
        Err(r) => r,
    }
}

pub(crate) async fn lab_jobs_list_handler(State(state): State<AppState>) -> Response {
    let root = labs_root(&state).join("jobs");
    let mut ids: Vec<String> = std::fs::read_dir(&root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| is_job_id(n))
        .collect();
    // ids are lab-<ms>-<seq>; newest first
    ids.sort_by_key(|n| {
        std::cmp::Reverse(
            n.split('-')
                .nth(1)
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0),
        )
    });
    ids.truncate(MAX_LISTED);
    let jobs: Vec<Value> = ids
        .iter()
        .map(|id| current_record(&state, id, &root.join(id)))
        .collect();
    Json(json!({ "jobs": jobs })).into_response()
}

pub(crate) async fn lab_job_cancel_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    if let Err(r) = gate(&state) {
        return r;
    }
    if let Err(r) = job_dir_checked(&state, &id) {
        return r;
    }
    let entry = state
        .labs
        .active
        .lock()
        .ok()
        .and_then(|g| g.get(&id).cloned());
    match entry {
        Some((flag, notify)) => {
            flag.store(true, Ordering::SeqCst);
            notify.notify_waiters();
            Json(json!({ "ok": true, "cancel_requested": true })).into_response()
        }
        None => {
            Json(json!({ "ok": true, "cancel_requested": false, "note": "job is not running" }))
                .into_response()
        }
    }
}

pub(crate) async fn lab_job_log_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let dir = match job_dir_checked(&state, &id) {
        Ok(d) => d,
        Err(r) => return r,
    };
    let text = std::fs::read(dir.join("log.txt")).unwrap_or_default();
    (
        [
            (
                header::CONTENT_TYPE,
                "text/plain; charset=utf-8".to_string(),
            ),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{id}-log.txt\""),
            ),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        ],
        text,
    )
        .into_response()
}

/// Files a client may fetch: recorded artifacts plus run.py and provenance.json.
fn servable_files(dir: &Path) -> Vec<String> {
    let mut files: Vec<String> = read_events(dir)
        .0
        .iter()
        .filter(|e| e["t"] == "artifact")
        .filter_map(|e| e["path"].as_str().map(String::from))
        .collect();
    files.extend(["run.py".to_string(), "provenance.json".to_string()]);
    files
}

pub(crate) async fn lab_job_file_handler(
    State(state): State<AppState>,
    AxumPath((id, rel)): AxumPath<(String, String)>,
) -> Response {
    let dir = match job_dir_checked(&state, &id) {
        Ok(d) => d,
        Err(r) => return r,
    };
    if rel.contains("..") || !servable_files(&dir).contains(&rel) {
        return err(StatusCode::NOT_FOUND, "not an artifact of this job");
    }
    let path = dir.join(&rel);
    let Ok(canon) = std::fs::canonicalize(&path) else {
        return err(StatusCode::NOT_FOUND, "missing file");
    };
    if !std::fs::canonicalize(&dir).is_ok_and(|d| canon.starts_with(d)) {
        return err(StatusCode::NOT_FOUND, "not an artifact of this job");
    }
    let Ok(bytes) = std::fs::read(&canon) else {
        return err(StatusCode::NOT_FOUND, "missing file");
    };
    let lower = rel.to_ascii_lowercase();
    let (ctype, inline) = if lower.ends_with(".png") {
        ("image/png", true)
    } else if lower.ends_with(".json") {
        ("application/json", true)
    } else {
        ("application/octet-stream", false)
    };
    let name = sanitize_file_name(&rel).unwrap_or_else(|| "artifact".into());
    let disp = if inline {
        "inline".to_string()
    } else {
        format!("attachment; filename=\"{name}\"")
    };
    (
        [
            (header::CONTENT_TYPE, ctype.to_string()),
            (header::CONTENT_DISPOSITION, disp),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        ],
        bytes,
    )
        .into_response()
}

/// Maximum cumulative uncompressed input bytes buffered by [`build_export_zip`] (128 MiB).
pub const MAX_LAB_EXPORT_ZIP_INPUT_BYTES: u64 = 128 * 1024 * 1024;

/// `.hslab.zip`: inputs, artifacts, run.py, provenance, events, log and a citation note.
pub fn build_export_zip(
    dir: &Path,
    manifest: Option<&LabManifest>,
    session: Option<&Value>,
) -> std::io::Result<Vec<u8>> {
    build_export_zip_with_limit(dir, manifest, session, MAX_LAB_EXPORT_ZIP_INPUT_BYTES)
}

fn build_export_zip_with_limit(
    dir: &Path,
    manifest: Option<&LabManifest>,
    session: Option<&Value>,
    max_input_bytes: u64,
) -> std::io::Result<Vec<u8>> {
    use std::io::Read;

    let mut total_bytes: u64 = 0;
    let mut buf = std::io::Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut buf);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        let mut add = |total: &mut u64, name: &str, data: &[u8]| -> std::io::Result<()> {
            let next_total = total.saturating_add(data.len() as u64);
            if next_total > max_input_bytes {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!(
                        "lab export exceeds maximum allowed size ({max_input_bytes} bytes)"
                    ),
                ));
            }
            *total = next_total;
            zip.start_file(name, opts).map_err(std::io::Error::other)?;
            zip.write_all(data)
        };
        let read_bounded = |p: &Path, budget: u64| -> std::io::Result<Option<Vec<u8>>> {
            let meta = match std::fs::symlink_metadata(p) {
                Ok(m) => m,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(_) => return Ok(None),
            };
            if meta.file_type().is_symlink() || !meta.is_file() {
                return Ok(None);
            }
            if meta.len() > budget {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!(
                        "lab export exceeds maximum allowed size ({max_input_bytes} bytes)"
                    ),
                ));
            }
            let file = std::fs::File::open(p)?;
            let mut data = Vec::with_capacity(meta.len().min(budget) as usize);
            let limit = budget.saturating_add(1);
            file.take(limit).read_to_end(&mut data)?;
            if data.len() as u64 > budget {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!(
                        "lab export exceeds maximum allowed size ({max_input_bytes} bytes)"
                    ),
                ));
            }
            Ok(Some(data))
        };

        for name in [
            "run.py",
            "provenance.json",
            "events.ndjson",
            "log.txt",
            "state.json",
        ] {
            let remaining = max_input_bytes.saturating_sub(total_bytes);
            if let Some(data) = read_bounded(&dir.join(name), remaining)? {
                add(&mut total_bytes, name, &data)?;
            }
        }
        for sub in ["inputs", "artifacts"] {
            let mut stack = vec![(dir.join(sub), sub.to_string())];
            while let Some((cur_dir, prefix)) = stack.pop() {
                for e in std::fs::read_dir(&cur_dir)
                    .into_iter()
                    .flatten()
                    .flatten()
                {
                    let p = e.path();
                    let Some(n) = p.file_name().and_then(|n| n.to_str()) else {
                        continue;
                    };
                    let Ok(meta) = std::fs::symlink_metadata(&p) else {
                        continue;
                    };
                    if meta.file_type().is_symlink() {
                        continue;
                    }
                    let zip_name = format!("{prefix}/{n}");
                    if meta.is_dir() {
                        stack.push((p, zip_name));
                    } else if meta.is_file() {
                        let remaining = max_input_bytes.saturating_sub(total_bytes);
                        if let Some(data) = read_bounded(&p, remaining)? {
                            add(&mut total_bytes, &zip_name, &data)?;
                        }
                    }
                }
            }
        }
        if let Some(s) = session {
            add(&mut total_bytes, "session.json", s.to_string().as_bytes())?;
        }
        if let Some(m) = manifest {
            let u = &m.upstream;
            let note = format!(
                "Please cite {} when you use these results.\n{}\nADS: https://ui.adsabs.harvard.edu/abs/{}\n",
                u.package,
                u.citation.as_deref().unwrap_or(""),
                u.bibcode.as_deref().unwrap_or("").replace('&', "%26")
            );
            add(&mut total_bytes, "CITATION.txt", note.as_bytes())?;
        }
        zip.finish().map_err(std::io::Error::other)?;
    }
    Ok(buf.into_inner())
}

pub(crate) async fn lab_job_export_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let dir = match job_dir_checked(&state, &id) {
        Ok(d) => d,
        Err(r) => return r,
    };
    let rec = read_json(&dir.join("state.json")).unwrap_or(Value::Null);
    let toolkit = rec["toolkit"].as_str().unwrap_or("lab").to_string();
    let manifest = state
        .labs
        .toolkits_dir()
        .and_then(|t| load_manifest(&t, &toolkit).ok());
    let session = rec["session_id"]
        .as_str()
        .filter(|s| is_slug(s, 64))
        .and_then(|sid| {
            read_json(
                &labs_root(&state)
                    .join("sessions")
                    .join(sid)
                    .join("session.json"),
            )
        });
    let dir2 = dir.clone();
    let zipped = tokio::task::spawn_blocking(move || {
        build_export_zip(&dir2, manifest.as_ref(), session.as_ref())
    })
    .await;
    match zipped {
        Ok(Ok(bytes)) => (
            [
                (header::CONTENT_TYPE, "application/zip".to_string()),
                (
                    header::CONTENT_DISPOSITION,
                    format!("attachment; filename=\"{toolkit}-{id}.hslab.zip\""),
                ),
            ],
            bytes,
        )
            .into_response(),
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::InvalidData => err(
            StatusCode::PAYLOAD_TOO_LARGE,
            "lab export exceeds maximum allowed size",
        ),
        _ => err(
            StatusCode::INTERNAL_SERVER_ERROR,
            "could not build the export",
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    fn tmp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!(
            "cgs-labs-{tag}-{}-{}",
            std::process::id(),
            now_ms()
        ));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn repo_toolkits() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../toolkits")
            .canonicalize()
            .unwrap()
    }

    /// A throwaway toolkit: `echo` writes a table and an engine record, `slow` sleeps.
    fn demo_toolkits(root: &Path) -> PathBuf {
        let tk = root.join("toolkits");
        std::fs::create_dir_all(tk.join("_runtime")).unwrap();
        std::fs::copy(
            repo_toolkits().join("_runtime/halosight_lab_run.py"),
            tk.join("_runtime/halosight_lab_run.py"),
        )
        .unwrap();
        std::fs::create_dir_all(tk.join("demo")).unwrap();
        std::fs::write(
            tk.join("demo/toolkit.toml"),
            r#"id = "demo"
name = "Demo"
[upstream]
package = "demo-pkg"
import = "demo"
[[inputs]]
id = "data"
kind = "line_flux_table"
label = "Data"
required = true
extensions = [".dat"]
max_bytes = 1000
[[options]]
id = "scale"
type = "float"
label = "Scale"
default = 2.0
min = 0.0
max = 10.0
[[options]]
id = "mode"
type = "enum"
label = "Mode"
choices = ["a", "b"]
default = "a"
[[actions]]
id = "echo"
label = "Run"
entry = "adapter.py:echo"
timeout_s = 60
[[actions]]
id = "slow"
label = "Slow"
entry = "adapter.py:slow"
timeout_s = 60
"#,
        )
        .unwrap();
        std::fs::write(
            tk.join("demo/adapter.py"),
            r#"import time
def echo(ctx, inputs, options):
    n = len(open(inputs["data"]).read().split())
    ctx.engine("count", "demo-pkg", "9.9")
    rel = ctx.write_json("t.json", {"columns": [{"id": "n", "label": "N"}], "rows": [[n * options["scale"]]]})
    ctx.artifact("table", rel, "Counts")
    ctx.progress(1.0, "done")
    return {"n": n}
def slow(ctx, inputs, options):
    ctx.progress(None, "sleeping")
    time.sleep(60)
def run_script(action, inputs, options):
    return "print('standalone')\n"
"#,
        )
        .unwrap();
        tk
    }

    async fn call(app: &axum::Router, method: &str, uri: &str, body: Body) -> (StatusCode, Value) {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method)
                    .uri(uri)
                    .header("content-type", "application/json")
                    .body(body)
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = resp.status();
        let bytes = axum::body::to_bytes(resp.into_body(), 16 << 20)
            .await
            .unwrap();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    async fn wait_terminal(app: &axum::Router, id: &str) -> Value {
        for _ in 0..300 {
            let (_, v) = call(app, "GET", &format!("/api/labs/jobs/{id}"), Body::empty()).await;
            if matches!(
                v["job"]["status"].as_str(),
                Some("succeeded" | "failed" | "cancelled" | "interrupted")
            ) {
                return v;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("job {id} did not finish");
    }

    #[test]
    fn pyneb_manifest_loads_and_options_validate() {
        let m = load_manifest(&repo_toolkits(), "pyneb").expect("pyneb manifest");
        assert_eq!(m.upstream.import, "pyneb");
        let defaults = validate_options(&m, &Map::new()).unwrap();
        assert_eq!(defaults["temp_diag"], "[NII] 5755/6584");
        assert_eq!(defaults["mc_samples"], 0);

        let mut bad = Map::new();
        bad.insert("not_an_option".into(), json!(1));
        assert!(validate_options(&m, &bad)
            .unwrap_err()
            .contains("unknown option"));
        let mut bad = Map::new();
        bad.insert("balmer_ratio".into(), json!(9.0));
        assert!(validate_options(&m, &bad).is_err());
        let mut bad = Map::new();
        bad.insert("den_diag".into(), json!("[SII] 6731/6716; rm -rf"));
        assert!(validate_options(&m, &bad).is_err());
        let mut bad = Map::new();
        bad.insert("mc_samples".into(), json!(1.5));
        assert!(validate_options(&m, &bad).is_err());
    }

    #[test]
    fn manifest_validation_rejects_unsafe_entries_and_bad_defaults() {
        let mut m = load_manifest(&repo_toolkits(), "pyneb").unwrap();
        m.actions[0].entry = "../evil.py:run".into();
        assert!(validate_manifest(&m).is_err());
        let mut m = load_manifest(&repo_toolkits(), "pyneb").unwrap();
        m.options[0].default = json!("not_a_choice");
        assert!(validate_manifest(&m).is_err());
        assert!(load_manifest(&repo_toolkits(), "../etc").is_err());
    }

    #[test]
    fn line_flux_uploads_need_numeric_rows() {
        let ok = b"LINE A\nH1r_4861A 100\nO3_5007A 424.7\n";
        assert!(check_input_content("line_flux_table", "Line intensities", ok).is_ok());
        for bad in [&b"a b c\nd e f\n"[..], b"", b"# only comment\n", b"\xff\xfe"] {
            let e = check_input_content("line_flux_table", "Line intensities", bad).unwrap_err();
            assert!(e.starts_with("Line intensities"), "{e}");
        }
        assert!(check_input_content("other", "x", b"a b c").is_ok());
        assert!(check_text_table("a.csv", "Table", "x,y\n1,\u{b5}\n".as_bytes()).is_ok());
        assert!(check_text_table("a.CSV", "Table", &[0xff, 0xfe, 1]).unwrap_err().contains("a.CSV"));
        assert!(check_text_table("a.txt", "Table", b"x\0y").is_err());
        assert!(check_text_table("a.fits", "Image", &[0xff, 0]).is_ok());
        let opt = |v: f64| {
            let o: LabOption = serde_json::from_value(
                json!({"id":"h0","type":"float","label":"H0","default":70.0,"min":45.0,"max":95.0}),
            )
            .unwrap();
            check_option_value(&o, &json!(v))
        };
        assert!(opt(70.0).is_ok());
        assert_eq!(opt(951.0).unwrap_err(), "'h0' is 951; it must be between 45 and 95");
    }

    #[test]
    fn pyneb_uploads_reject_invalid_tables_with_clear_messages_and_strip_value_error_prefix() {
        let valid_rows = b"LINE DEMO_A\nH1r_4861A 100\nO3_5007A 424.7\n";
        assert!(check_pyneb_line_table("Line intensities", valid_rows).is_ok());

        let valid_cols = b"NAME,H1r_4861A,O3_5007A\nDEMO_A,100,424.7\n";
        assert!(check_pyneb_line_table("Line intensities", valid_cols).is_ok());

        // Single row, missing PyNeb labels, non-numeric, negative, and NaN rows must fail clearly.
        let single_row = check_pyneb_line_table("Line intensities", b"O3_5007A 424.7\n").unwrap_err();
        assert!(single_row.contains("header row"), "{single_row}");

        let bad_labels = check_pyneb_line_table("Line intensities", b"COL_A COL_B\nfoo 12.3\n").unwrap_err();
        assert!(bad_labels.contains("PyNeb line labels"), "{bad_labels}");

        let bad_num = check_pyneb_line_table("Line intensities", b"LINE A\nO3_5007A not_a_num\n").unwrap_err();
        assert!(bad_num.contains("non-numeric"), "{bad_num}");

        let bad_neg = check_pyneb_line_table("Line intensities", b"LINE A\nO3_5007A -5.0\n").unwrap_err();
        assert!(bad_neg.contains("negative"), "{bad_neg}");

        let missing_cell = check_pyneb_line_table("Line intensities", b"NAME,H1r_4861A,O3_5007A\nDEMO_A,,424.7\n").unwrap_err();
        assert!(missing_cell.contains("empty intensity"), "{missing_cell}");

        let mismatched_cols = check_pyneb_line_table("Line intensities", b"NAME,H1r_4861A,O3_5007A\nDEMO_A,100\n").unwrap_err();
        assert!(mismatched_cols.contains("expected 3"), "{mismatched_cols}");

        assert_eq!(
            format_lab_job_error("ValueError: H1r_6563A is needed for the Balmer-decrement extinction correction"),
            "H1r_6563A is needed for the Balmer-decrement extinction correction"
        );
        assert_eq!(
            format_lab_job_error("IndexError: list index out of range"),
            "list index out of range"
        );
        assert_eq!(
            format_lab_job_error("FileNotFoundError: [Errno 2] No such file or directory: '/var/tmp/secret/lines__demo.dat'"),
            "[Errno 2] No such file or directory: 'lines__demo.dat'"
        );
        assert_eq!(
            format_lab_job_error("PyNebError: bad table in /home/alice/inputs/demo.dat"),
            "bad table in demo.dat"
        );
        assert_eq!(
            format_lab_job_error("AttributeError: 'NoneType' object has no attribute 'obsIntens'"),
            "'NoneType' object has no attribute 'obsIntens'"
        );
        assert_eq!(
            format_lab_job_error("NameError: name 'foo' is not defined"),
            "name 'foo' is not defined"
        );
    }

    #[test]
    fn hdf5_spectrum_and_mesa_uploads_validate_cleanly() {
        assert!(check_input_content("hdf5", "Snapshot", b"\x89HDF\r\n\x1a\n\x00\x00").is_ok());
        for kind in ["hdf5", "tng_hdf5", "swift_hdf5", "gizmo_hdf5"] {
            let err = check_input_content(kind, "Snapshot", b"not hdf5").unwrap_err();
            assert!(err.contains("HDF5"), "{kind}: {err}");
        }

        let spec_ok = b"WAVE FLUX ERR\n1260.0 1.0 0.05\n1260.1 0.9 0.05\n";
        assert!(check_input_content("spectrum_table", "1D spectrum", spec_ok).is_ok());
        assert!(check_input_content("spectrum_table", "1D spectrum", b"SIMPLE  =                    T").is_ok());
        let mut gz_fits = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        std::io::Write::write_all(&mut gz_fits, b"SIMPLE  =                    T\n").unwrap();
        let gz_fits_bytes = gz_fits.finish().unwrap();
        assert!(check_input_content("spectrum_table", "1D spectrum", &gz_fits_bytes).is_ok());
        let mut gz_bad = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        std::io::Write::write_all(&mut gz_bad, b"NOT A FITS FILE\n").unwrap();
        let gz_bad_bytes = gz_bad.finish().unwrap();
        assert!(check_input_content("spectrum_table", "1D spectrum", &gz_bad_bytes).is_err());
        assert!(check_input_content("spectrum_table", "1D spectrum", b"bad\nonly text").is_err());

        let mesa_ok = b"1 2\nmodel_number star_age log_L log_Teff\n1 1e5 0.0 3.76\n";
        assert!(check_input_content("mesa_table", "MESA table", mesa_ok).is_ok());
        assert!(check_input_content("mesa_table", "MESA table", b"a b\n1 2\n").is_err());
    }

    #[test]
    fn wave2_tier1_manifests_load_and_validate() {
        let tk = repo_toolkits();
        for id in ["pyneb", "rbcodes", "arepo-sublink", "swift", "gizmo-fire", "mesa"] {
            let m = load_manifest(&tk, id).unwrap_or_else(|e| panic!("{id} failed: {e}"));
            let opts = validate_options(&m, &Map::new()).unwrap();
            assert!(!m.actions.is_empty(), "{id} has no actions");
            assert!(!opts.is_empty(), "{id} has no options");
        }
    }

    #[test]
    fn file_names_are_sanitised() {
        assert_eq!(
            sanitize_file_name("../../etc/passwd").as_deref(),
            Some("passwd")
        );
        assert_eq!(
            sanitize_file_name("..\\x y;$(z).dat").as_deref(),
            Some("xyz.dat")
        );
        assert_eq!(sanitize_file_name(".hidden").as_deref(), Some("hidden"));
        assert_eq!(sanitize_file_name("///"), None);
    }

    #[tokio::test]
    async fn http_lab_upload_run_artifacts_export_cancel_and_restart() {
        let root = tmp_dir("http");
        let tk = demo_toolkits(&root);
        let state = AppState::new(root.join("ui"), root.join("cache"));
        state.labs.set_overrides(Some("python3".into()), Some(tk));
        let app = crate::build_router(state.clone());
        let sid = "s-test-session-1";

        // manifest and engine probe (demo-pkg is not installed)
        let (code, v) = call(&app, "GET", "/api/labs/demo", Body::empty()).await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(v["manifest"]["options"][0]["id"], "scale");
        assert_eq!(v["engine"]["available"], false);

        // upload: traversal in the name is stripped, wrong extension and oversize refused
        let up =
            |name: &str| format!("/api/labs/sessions/{sid}/inputs/data?toolkit=demo&name={name}");
        let (code, v) = call(&app, "POST", &up("..%2F..%2Fx.dat"), Body::from("a 1 2")).await;
        assert_eq!(code, StatusCode::OK, "{v}");
        assert_eq!(v["ref"], format!("session:{sid}/data__x.dat"));
        let (code, _) = call(&app, "POST", &up("x.sh"), Body::from("a")).await;
        assert_eq!(code, StatusCode::BAD_REQUEST);
        let (code, v) = call(&app, "POST", &up("junk.dat"), Body::from("a b c\nd e f")).await;
        assert_eq!(code, StatusCode::BAD_REQUEST);
        assert!(v["error"].as_str().unwrap().contains("no numeric rows"), "{v}");
        let (code, _) = call(&app, "POST", &up("big.dat"), Body::from(vec![b'a'; 2000])).await;
        assert_eq!(code, StatusCode::PAYLOAD_TOO_LARGE);

        // run validation
        let run = |action: &str, options: Value, input: &str| {
            Body::from(json!({ "toolkit": "demo", "action": action, "session_id": sid, "inputs": { "data": input }, "options": options }).to_string())
        };
        let r#ref = format!("session:{sid}/data__x.dat");
        let (code, _) = call(
            &app,
            "POST",
            "/api/labs/run",
            run("echo", json!({ "bogus": 1 }), &r#ref),
        )
        .await;
        assert_eq!(code, StatusCode::BAD_REQUEST);
        let (code, _) = call(
            &app,
            "POST",
            "/api/labs/run",
            run("echo", json!({}), "path:/etc/passwd"),
        )
        .await;
        assert_eq!(code, StatusCode::BAD_REQUEST);
        let (code, _) = call(
            &app,
            "POST",
            "/api/labs/run",
            run("echo", json!({}), &format!("session:{sid}/../../x")),
        )
        .await;
        assert_eq!(code, StatusCode::BAD_REQUEST);

        // a real run: engine record, typed artifact, run.py, provenance
        let (code, v) = call(
            &app,
            "POST",
            "/api/labs/run",
            run("echo", json!({ "scale": 3.0 }), &r#ref),
        )
        .await;
        assert_eq!(code, StatusCode::ACCEPTED, "{v}");
        let id = v["job_id"].as_str().unwrap().to_string();
        let v = wait_terminal(&app, &id).await;
        assert_eq!(v["job"]["status"], "succeeded", "{v}");
        assert_eq!(v["engines"][0]["package"], "demo-pkg");
        assert_eq!(v["summary"]["n"], 3);
        let (code, t) = call(
            &app,
            "GET",
            &format!("/api/labs/jobs/{id}/files/artifacts/t.json"),
            Body::empty(),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(t["rows"][0][0], 9.0);
        let (code, _) = call(
            &app,
            "GET",
            &format!("/api/labs/jobs/{id}/files/request.json"),
            Body::empty(),
        )
        .await;
        assert_eq!(
            code,
            StatusCode::NOT_FOUND,
            "request.json holds server paths and is not served"
        );
        let (code, p) = call(
            &app,
            "GET",
            &format!("/api/labs/jobs/{id}/files/provenance.json"),
            Body::empty(),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(p["inputs"]["data"]["bytes"], 5);
        assert_eq!(p["inputs"]["data"]["sha256"].as_str().unwrap().len(), 64);

        let zip_bytes =
            build_export_zip(&root.join("cache/labs/jobs").join(&id), None, None).unwrap();
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(zip_bytes)).unwrap();
        for name in [
            "run.py",
            "provenance.json",
            "inputs/data__x.dat",
            "artifacts/t.json",
            "log.txt",
        ] {
            assert!(zip.by_name(name).is_ok(), "{name} missing from export");
        }

        // cancel kills the process group
        let (_, v) = call(
            &app,
            "POST",
            "/api/labs/run",
            run("slow", json!({}), &r#ref),
        )
        .await;
        let slow = v["job_id"].as_str().unwrap().to_string();
        let mut pid = None;
        for _ in 0..100 {
            let (_, v) = call(
                &app,
                "GET",
                &format!("/api/labs/jobs/{slow}"),
                Body::empty(),
            )
            .await;
            if v["stage"] == "sleeping" {
                pid = v["job"]["pid"].as_u64();
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let _pid = pid.expect("slow job started");
        let (code, _) = call(
            &app,
            "POST",
            &format!("/api/labs/jobs/{slow}/cancel"),
            Body::empty(),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        let v = wait_terminal(&app, &slow).await;
        assert_eq!(v["job"]["status"], "cancelled");
        #[cfg(unix)]
        {
            tokio::time::sleep(Duration::from_millis(200)).await;
            // SAFETY: signal 0 only checks whether the pid still exists.
            let alive = unsafe { libc::kill(_pid as i32, 0) } == 0;
            assert!(!alive, "cancelled job left process {_pid} behind");
        }

        // a record left "running" by a previous server process reads back as interrupted
        let ghost = root.join("cache/labs/jobs/lab-1-999");
        std::fs::create_dir_all(&ghost).unwrap();
        write_state(
            &ghost,
            &json!({ "job_id": "lab-1-999", "status": "running", "toolkit": "demo" }),
        );
        let (_, v) = call(&app, "GET", "/api/labs/jobs/lab-1-999", Body::empty()).await;
        assert_eq!(v["job"]["status"], "interrupted");
        let (code, _) = call(&app, "GET", "/api/labs/jobs/..%2Fetc", Body::empty()).await;
        assert_eq!(code, StatusCode::BAD_REQUEST);

        // sessions round-trip and list
        let (code, _) = call(
            &app,
            "PUT",
            &format!("/api/labs/sessions/{sid}"),
            Body::from(json!({ "toolkit": "demo", "title": "x.dat", "jobs": [id] }).to_string()),
        )
        .await;
        assert_eq!(code, StatusCode::OK);
        let (_, v) = call(
            &app,
            "GET",
            "/api/labs/sessions?toolkit=demo",
            Body::empty(),
        )
        .await;
        assert_eq!(v["sessions"][0]["id"], sid);
        let (code, _) = call(&app, "PUT", "/api/labs/sessions/BAD", Body::from("{}")).await;
        assert_eq!(code, StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn desktop_launch_token_allows_loopback_lab_run_while_remote_auth_token_refuses() {
        let root = tmp_dir("policy");
        let tk = demo_toolkits(&root);
        let run_body = |input_ref: Option<&str>| {
            let inputs = match input_ref {
                Some(r) => json!({ "data": r }),
                None => json!({}),
            };
            Body::from(
                json!({
                    "toolkit": "demo",
                    "action": "echo",
                    "inputs": inputs,
                    "options": { "scale": 2.0 },
                })
                .to_string(),
            )
        };
        async fn call_with_token(
            app: axum::Router,
            method: &str,
            uri: &str,
            token: Option<&str>,
            body: Body,
        ) -> (StatusCode, Value) {
            let mut req = Request::builder()
                .method(method)
                .uri(uri)
                .header("content-type", "application/json");
            if let Some(tok) = token {
                req = req.header("authorization", format!("Bearer {tok}"));
            }
            let resp = app.oneshot(req.body(body).unwrap()).await.unwrap();
            let status = resp.status();
            let bytes = axum::body::to_bytes(resp.into_body(), 1 << 20)
                .await
                .unwrap();
            (
                status,
                serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null),
            )
        }

        // 1. Desktop embedded server on loopback: requires Bearer token (401 without),
        //    and with token passes the execution policy gate and runs Python cleanly
        //    without writing __pycache__ into the toolkit directory.
        let desktop_state = AppState::new(root.join("ui"), root.join("cache-desktop"))
            .with_desktop_launch_token("desktop-launch-secret");
        desktop_state.notebook.set_bind_addr("127.0.0.1:49152");
        desktop_state
            .labs
            .set_overrides(Some("python3".into()), Some(tk.clone()));
        let desktop_app = crate::build_router(desktop_state);

        let (unauth_code, _) =
            call_with_token(desktop_app.clone(), "POST", "/api/labs/run", None, run_body(None))
                .await;
        assert_eq!(
            unauth_code,
            StatusCode::UNAUTHORIZED,
            "desktop embedded server must still require its per-launch Bearer token"
        );

        let sid = "s-desktop-policy-1";
        let (up_code, up_v) = call_with_token(
            desktop_app.clone(),
            "POST",
            &format!("/api/labs/sessions/{sid}/inputs/data?toolkit=demo&name=lines.dat"),
            Some("desktop-launch-secret"),
            Body::from("a 1 2"),
        )
        .await;
        assert_eq!(up_code, StatusCode::OK, "{up_v}");
        let input_ref = up_v["ref"].as_str().unwrap().to_string();

        let (desktop_code, desktop_v) = call_with_token(
            desktop_app.clone(),
            "POST",
            "/api/labs/run",
            Some("desktop-launch-secret"),
            run_body(Some(&input_ref)),
        )
        .await;
        assert_eq!(
            desktop_code,
            StatusCode::ACCEPTED,
            "desktop embedded loopback server must allow authenticated lab runs: {desktop_v}"
        );
        let job_id = desktop_v["job_id"].as_str().unwrap().to_string();
        let mut terminal = Value::Null;
        for _ in 0..300 {
            let (_, v) = call_with_token(
                desktop_app.clone(),
                "GET",
                &format!("/api/labs/jobs/{job_id}"),
                Some("desktop-launch-secret"),
                Body::empty(),
            )
            .await;
            if matches!(
                v["job"]["status"].as_str(),
                Some("succeeded" | "failed" | "cancelled" | "interrupted")
            ) {
                terminal = v;
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        assert_eq!(terminal["job"]["status"], "succeeded", "{terminal}");
        assert!(
            !tk.join("demo/__pycache__").exists() && !tk.join("_runtime/__pycache__").exists(),
            "python -B must prevent writing __pycache__ into read-only bundled toolkits"
        );

        // 2. Desktop launch token on a non-loopback bind must still refuse with 403.
        let desktop_non_loopback = AppState::new(root.join("ui"), root.join("cache-desktop-nl"))
            .with_desktop_launch_token("desktop-launch-secret");
        desktop_non_loopback.notebook.set_bind_addr("0.0.0.0:49152");
        desktop_non_loopback
            .labs
            .set_overrides(Some("python3".into()), Some(tk.clone()));
        let desktop_nl_app = crate::build_router(desktop_non_loopback);

        let (nl_code, nl_v) = call_with_token(
            desktop_nl_app,
            "POST",
            "/api/labs/run",
            Some("desktop-launch-secret"),
            run_body(None),
        )
        .await;
        assert_eq!(
            nl_code,
            StatusCode::FORBIDDEN,
            "non-loopback bind must still be refused: {nl_v}"
        );

        // 3. Remote worker (with_auth_token / CGS_AUTH_TOKEN) on loopback MUST still
        //    default-deny Python execution with 403 unless CGS_ALLOW_LOCAL_PYTHON=1.
        if std::env::var("CGS_ALLOW_LOCAL_PYTHON").ok().as_deref() != Some("1") {
            let remote_state = AppState::new(root.join("ui"), root.join("cache-remote"))
                .with_auth_token("remote-hpc-secret");
            remote_state.notebook.set_bind_addr("127.0.0.1:49153");
            remote_state
                .labs
                .set_overrides(Some("python3".into()), Some(tk));
            let remote_app = crate::build_router(remote_state);

            let (remote_code, remote_v) = call_with_token(
                remote_app,
                "POST",
                "/api/labs/run",
                Some("remote-hpc-secret"),
                run_body(None),
            )
            .await;
            assert_eq!(
                remote_code,
                StatusCode::FORBIDDEN,
                "remote worker with CGS_AUTH_TOKEN must still default-deny lab runs: {remote_v}"
            );
            assert!(
                remote_v["error"]
                    .as_str()
                    .unwrap_or("")
                    .contains("CGS_AUTH_TOKEN"),
                "remote worker refusal must still cite CGS_AUTH_TOKEN: {remote_v}"
            );
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn test_build_export_zip_enforces_cumulative_byte_cap() {
        let dir = tmp_dir("zip-cap");
        std::fs::create_dir_all(dir.join("artifacts")).unwrap();
        std::fs::write(dir.join("log.txt"), vec![b'a'; 512]).unwrap();
        std::fs::write(dir.join("artifacts/result.bin"), vec![b'b'; 1024]).unwrap();

        // Within cap succeeds
        let ok = build_export_zip_with_limit(&dir, None, None, 2048);
        assert!(ok.is_ok(), "export within byte cap must succeed: {ok:?}");

        // Exceeding cumulative cap fails with InvalidData before unbounded buffering
        let err = build_export_zip_with_limit(&dir, None, None, 1024).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidData);
        assert!(
            err.to_string().contains("maximum allowed size"),
            "unexpected error: {err}"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn labs_list_handler_supports_rfc9110_etag_304_and_invalidation() {
        let root = tmp_dir("labs-list-etag");
        let tk = demo_toolkits(&root);
        let state = AppState::new(root.join("ui"), root.join("cache"));
        state
            .labs
            .set_overrides(Some("nonexistent-python-for-etag-test".into()), Some(tk.clone()));
        let app = crate::build_router(state);

        // 1. Initial GET -> 200 OK with quoted strong SHA-256 ETag and MISS
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/labs")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);
        assert_eq!(
            r1.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("private, no-cache")
        );
        assert_eq!(
            r1.headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("MISS")
        );
        let etag1 = r1
            .headers()
            .get(header::ETAG)
            .and_then(|v| v.to_str().ok())
            .expect("GET /api/labs must emit ETag")
            .to_string();
        assert!(
            etag1.starts_with('"') && etag1.ends_with('"') && etag1.len() == 34,
            "expected quoted 32-hex SHA-256 ETag, got {etag1}"
        );
        let b1 = axum::body::to_bytes(r1.into_body(), 4 << 20).await.unwrap();
        let j1: Value = serde_json::from_slice(&b1).unwrap();
        assert_eq!(j1["labs"].as_array().unwrap().len(), 1);
        assert_eq!(j1["labs"][0]["id"], "demo");

        // 2. Conditional GET with exact If-None-Match -> 304 Not Modified with empty body
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/labs")
                    .header(header::IF_NONE_MATCH, &etag1)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(
            r2.headers().get(header::ETAG).and_then(|v| v.to_str().ok()),
            Some(etag1.as_str())
        );
        assert_eq!(
            r2.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("private, no-cache")
        );
        assert_eq!(
            r2.headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("HIT")
        );
        let b2 = axum::body::to_bytes(r2.into_body(), 4 << 20).await.unwrap();
        assert!(b2.is_empty(), "304 response must have empty body");

        // 3. Weak If-None-Match -> 304 Not Modified per RFC 9110 §13.1.2
        let r3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/labs")
                    .header(header::IF_NONE_MATCH, format!("W/{etag1}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r3.status(), StatusCode::NOT_MODIFIED);
        assert!(axum::body::to_bytes(r3.into_body(), 4 << 20)
            .await
            .unwrap()
            .is_empty());

        // 4. Non-matching If-None-Match -> 200 OK with MISS and same ETag
        let r4 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/labs")
                    .header(header::IF_NONE_MATCH, "\"00000000000000000000000000000000\"")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r4.status(), StatusCode::OK);
        assert_eq!(
            r4.headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("MISS")
        );
        assert_eq!(
            r4.headers().get(header::ETAG).and_then(|v| v.to_str().ok()),
            Some(etag1.as_str())
        );

        // 5. Mutate manifest -> stale ETag returns 200 OK with a new ETag
        let manifest_path = tk.join("demo/toolkit.toml");
        let updated = std::fs::read_to_string(&manifest_path)
            .unwrap()
            .replace("name = \"Demo\"", "name = \"Demo Updated\"");
        std::fs::write(&manifest_path, updated).unwrap();

        let r5 = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/labs")
                    .header(header::IF_NONE_MATCH, &etag1)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r5.status(), StatusCode::OK);
        let etag2 = r5
            .headers()
            .get(header::ETAG)
            .and_then(|v| v.to_str().ok())
            .expect("updated GET /api/labs must emit ETag")
            .to_string();
        assert_ne!(etag1, etag2, "ETag must change when lab manifest changes");
        let b5 = axum::body::to_bytes(r5.into_body(), 4 << 20).await.unwrap();
        let j5: Value = serde_json::from_slice(&b5).unwrap();
        assert_eq!(j5["labs"][0]["name"], "Demo Updated");

        let _ = std::fs::remove_dir_all(&root);
    }

    fn write_ramses_dir_toolkit(tk: &Path, id: &str, manifest_extra: &str, input_extra: &str) {
        std::fs::create_dir_all(tk.join(id)).unwrap();
        std::fs::write(
            tk.join(id).join("toolkit.toml"),
            format!(
                r#"id = "{id}"
name = "RAMSES Dir Test"
{manifest_extra}
[upstream]
package = "osyris"
import = "osyris"
[[inputs]]
id = "snapshot"
kind = "ramses_output"
label = "RAMSES Snapshot"
required = true
max_bytes = 65536
{input_extra}
[[actions]]
id = "inspect"
label = "Inspect"
entry = "adapter.py:inspect"
timeout_s = 60
"#
            ),
        )
        .unwrap();
        std::fs::write(
            tk.join(id).join("adapter.py"),
            r#"from pathlib import Path
def inspect(ctx, inputs, options):
    snap = Path(inputs["snapshot"])
    files = sorted(p.relative_to(snap).as_posix() for p in snap.rglob("*") if p.is_file())
    ctx.engine("inspect", "osyris", "0.0")
    rel = ctx.write_json("files.json", {"files": files})
    ctx.artifact("json", rel, "Files")
    ctx.progress(1.0, "done")
    return {"count": len(files), "files": files}
def run_script(action, inputs, options):
    return "print('ramses')\n"
"#,
        )
        .unwrap();
    }

    fn create_sample_ramses_output(dir: &Path) {
        std::fs::create_dir_all(dir.join("meta")).unwrap();
        std::fs::write(dir.join("info_00001.txt"), b"ncpu = 1\nndim = 3\n").unwrap();
        std::fs::write(dir.join("amr_00001.out00001"), b"AMRDATA").unwrap();
        std::fs::write(dir.join("hydro_00001.out00001"), b"HYDRODATA").unwrap();
        std::fs::write(dir.join("meta/notes.txt"), b"ok\n").unwrap();
    }

    #[tokio::test]
    async fn resolve_input_ref_allows_confined_directory_only_when_manifest_declares_it() {
        let root = tmp_dir("dir-input");
        let tk = demo_toolkits(&root);
        // 1. Toolkit declaring input_kind = "directory" on [[inputs]]
        write_ramses_dir_toolkit(&tk, "ramses_kind", "", "input_kind = \"directory\"");
        // 2. Toolkit declaring accepts_directory = true on [[inputs]]
        write_ramses_dir_toolkit(&tk, "ramses_flag", "", "accepts_directory = true");
        // 3. Toolkit declaring top-level accepts_directory = true on LabManifest
        write_ramses_dir_toolkit(&tk, "ramses_top", "accepts_directory = true", "");

        let state = AppState::new(root.join("ui"), root.join("cache"));
        state
            .labs
            .set_overrides(Some("python3".into()), Some(tk.clone()));
        let app = crate::build_router(state.clone());

        let ramses_dir = root.join("data/output_00001");
        create_sample_ramses_output(&ramses_dir);
        let dir_ref = format!("path:{}", ramses_dir.display());

        // Allowed directory passes for all three directory-accepting forms
        for id in ["ramses_kind", "ramses_flag", "ramses_top"] {
            let m = load_manifest(&tk, id).unwrap();
            let resolved = resolve_input_ref(&state, &tk, &m, &m.inputs[0], &dir_ref)
                .unwrap_or_else(|e| panic!("{id} should accept confined directory: {e}"));
            assert_eq!(resolved, std::fs::canonicalize(&ramses_dir).unwrap());
        }

        // End-to-end lab run + export zip succeeds with directory input
        let (code, v) = call(
            &app,
            "POST",
            "/api/labs/run",
            Body::from(
                json!({
                    "toolkit": "ramses_kind",
                    "action": "inspect",
                    "inputs": { "snapshot": dir_ref },
                    "options": {}
                })
                .to_string(),
            ),
        )
        .await;
        assert_eq!(code, StatusCode::ACCEPTED, "{v}");
        let job_id = v["job_id"].as_str().unwrap().to_string();
        let done = wait_terminal(&app, &job_id).await;
        assert_eq!(done["job"]["status"], "succeeded", "{done}");
        assert_eq!(done["summary"]["count"], 4, "{done}");

        let zip_bytes =
            build_export_zip(&root.join("cache/labs/jobs").join(&job_id), None, None).unwrap();
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(zip_bytes)).unwrap();
        assert!(
            zip.by_name("inputs/snapshot__output_00001/info_00001.txt")
                .is_ok(),
            "directory input members must be archived in export zip"
        );

        // Non-directory-accepting toolkit STILL rejects the directory
        let demo_m = load_manifest(&tk, "demo").unwrap();
        let demo_err =
            resolve_input_ref(&state, &tk, &demo_m, &demo_m.inputs[0], &dir_ref).unwrap_err();
        assert!(
            demo_err.contains("is not a file"),
            "non-directory toolkit must reject directory: {demo_err}"
        );
        let (rej_code, rej_v) = call(
            &app,
            "POST",
            "/api/labs/run",
            Body::from(
                json!({
                    "toolkit": "demo",
                    "action": "echo",
                    "inputs": { "data": dir_ref },
                    "options": {}
                })
                .to_string(),
            ),
        )
        .await;
        assert_eq!(rej_code, StatusCode::BAD_REQUEST, "{rej_v}");

        // Missing directory is rejected
        let m_kind = load_manifest(&tk, "ramses_kind").unwrap();
        let missing_ref = format!("path:{}", root.join("data/output_99999_missing").display());
        let missing_err =
            resolve_input_ref(&state, &tk, &m_kind, &m_kind.inputs[0], &missing_ref).unwrap_err();
        assert!(
            missing_err.contains("does not exist"),
            "missing dir must be rejected: {missing_err}"
        );

        // Directory outside allowed roots is rejected even when manifest accepts directories
        let outside_dir = root.join("outside_root/output_00002");
        create_sample_ramses_output(&outside_dir);
        let allowed_only = vec![std::fs::canonicalize(root.join("data")).unwrap()];
        let out_err = validate_confined_input_dir(
            &std::fs::canonicalize(&outside_dir).unwrap(),
            &allowed_only,
            "RAMSES Snapshot",
            65536,
        )
        .unwrap_err();
        assert!(
            out_err.contains("outside allowed input roots"),
            "directory outside allowed roots must be rejected: {out_err}"
        );

        // Invalid input_kind in manifest is rejected at load time
        write_ramses_dir_toolkit(&tk, "bad_kind", "", "input_kind = \"socket\"");
        assert!(load_manifest(&tk, "bad_kind").is_err());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn resolve_input_ref_rejects_escaping_and_broken_symlinks_in_directory() {
        use std::os::unix::fs::symlink;

        let root = tmp_dir("dir-symlink-escape");
        let tk = demo_toolkits(&root);
        write_ramses_dir_toolkit(&tk, "ramses", "", "input_kind = \"directory\"");
        let m = load_manifest(&tk, "ramses").unwrap();
        let state = AppState::new(root.join("ui"), root.join("cache"));

        // Sibling secret inside temp_dir (so inside allowed roots, but outside output_00001!)
        let outside_secret = root.join("secret.txt");
        std::fs::write(&outside_secret, b"TOP_SECRET\n").unwrap();
        let outside_subdir = root.join("outside_subdir");
        std::fs::create_dir_all(&outside_subdir).unwrap();
        std::fs::write(outside_subdir.join("leak.txt"), b"LEAK\n").unwrap();

        // 1. Escaping file symlink inside directory must be rejected
        let dir_file_escape = root.join("output_00001");
        create_sample_ramses_output(&dir_file_escape);
        symlink(&outside_secret, dir_file_escape.join("hydro_escape.out00001")).unwrap();
        let err = resolve_input_ref(
            &state,
            &tk,
            &m,
            &m.inputs[0],
            &format!("path:{}", dir_file_escape.display()),
        )
        .unwrap_err();
        assert!(
            err.contains("escaping the input directory"),
            "escaping file symlink must be rejected: {err}"
        );

        // 2. Escaping directory symlink inside directory must be rejected
        let dir_sub_escape = root.join("output_00002");
        create_sample_ramses_output(&dir_sub_escape);
        symlink(&outside_subdir, dir_sub_escape.join("sub_escape")).unwrap();
        let err = resolve_input_ref(
            &state,
            &tk,
            &m,
            &m.inputs[0],
            &format!("path:{}", dir_sub_escape.display()),
        )
        .unwrap_err();
        assert!(
            err.contains("escaping the input directory"),
            "escaping subdir symlink must be rejected: {err}"
        );

        // 3. Broken symlink inside directory must be rejected
        let dir_broken = root.join("output_00003");
        create_sample_ramses_output(&dir_broken);
        symlink(root.join("nonexistent_target"), dir_broken.join("broken_link")).unwrap();
        let err = resolve_input_ref(
            &state,
            &tk,
            &m,
            &m.inputs[0],
            &format!("path:{}", dir_broken.display()),
        )
        .unwrap_err();
        assert!(
            err.contains("unreadable or broken entry"),
            "broken symlink must be rejected: {err}"
        );

        // 4. Symlinked root pointing outside allowed roots (e.g. /etc) must be rejected
        let root_escape = root.join("output_etc_link");
        symlink(Path::new("/etc"), &root_escape).unwrap();
        let err = resolve_input_ref(
            &state,
            &tk,
            &m,
            &m.inputs[0],
            &format!("path:{}", root_escape.display()),
        )
        .unwrap_err();
        assert!(
            err.contains("outside allowed"),
            "root symlink escaping allowed roots must be rejected: {err}"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn enzo_grackle_preflight_metadata_documents_cp312_wheel_and_windows_caveat() {
        let caveat = lab_preflight_caveat("enzo-grackle")
            .expect("enzo-grackle preflight caveat must be registered");
        assert_eq!(caveat.package, "gracklepy");
        assert_eq!(caveat.pinned_version, "1.2");
        assert_eq!(caveat.python_abi, "cp312");
        assert_eq!(
            caveat.wheel_platforms,
            &["linux-x86_64", "macos-x86_64", "macos-arm64"]
        );
        assert_eq!(
            caveat.no_wheel_platforms,
            &["windows", "linux-aarch64"]
        );
        assert!(caveat.caveat.contains("gracklepy==1.2"));
        assert!(caveat.caveat.contains("cp312"));
        assert!(caveat.caveat.contains("linux-x86_64"));
        assert!(caveat.caveat.contains("Windows"));
        assert!(caveat.caveat.contains("aarch64"));

        let root = tmp_dir("preflight-meta");
        let tk = demo_toolkits(&root);
        std::fs::create_dir_all(tk.join("enzo-grackle")).unwrap();
        std::fs::write(
            tk.join("enzo-grackle/toolkit.toml"),
            r#"id = "enzo-grackle"
name = "Enzo / Grackle"
env = "cgm"
[upstream]
package = "gracklepy"
import = "pygrackle"
tested_version = "1.2"
[[actions]]
id = "cool"
label = "Cooling"
entry = "adapter.py:cool"
"#,
        )
        .unwrap();

        let state = AppState::new(root.join("ui"), root.join("cache"));
        state
            .labs
            .set_overrides(Some("nonexistent-python-for-preflight-test".into()), Some(tk));
        let app = crate::build_router(state);

        let (code, list_v) = call(&app, "GET", "/api/labs", Body::empty()).await;
        assert_eq!(code, StatusCode::OK);
        let caveats = list_v["preflight_caveats"]
            .as_array()
            .expect("GET /api/labs must include preflight_caveats");
        assert!(
            caveats.iter().any(|c| c["toolkit"] == "enzo-grackle"
                && c["package"] == "gracklepy"
                && c["pinned_version"] == "1.2"
                && c["python_abi"] == "cp312"),
            "{caveats:?}"
        );

        let (code, get_v) = call(&app, "GET", "/api/labs/enzo-grackle", Body::empty()).await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(get_v["engine"]["preflight"]["package"], "gracklepy");
        assert_eq!(get_v["engine"]["preflight"]["pinned_version"], "1.2");
        assert_eq!(get_v["engine"]["preflight"]["python_abi"], "cp312");
        assert_eq!(
            get_v["engine"]["preflight"]["wheel_platforms"],
            json!(["linux-x86_64", "macos-x86_64", "macos-arm64"])
        );
        assert_eq!(
            get_v["engine"]["preflight"]["no_wheel_platforms"],
            json!(["windows", "linux-aarch64"])
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn manifest_validation_rejects_contradictory_directory_flags_and_scopes_top_level_opt_in() {
        let root = tmp_dir("manifest-dir-flags");
        let tk = demo_toolkits(&root);

        // 1. Contradictory input_kind = "file" + accepts_directory = true on [[inputs]]
        write_ramses_dir_toolkit(
            &tk,
            "contra_slot",
            "",
            "input_kind = \"file\"\naccepts_directory = true",
        );
        let e1 = load_manifest(&tk, "contra_slot").unwrap_err();
        assert!(e1.contains("contradicts"), "{e1}");

        // 2. Contradictory input_kind = "file" + kind = "directory" on [[inputs]]
        std::fs::create_dir_all(tk.join("contra_kind")).unwrap();
        std::fs::write(
            tk.join("contra_kind/toolkit.toml"),
            r#"id = "contra_kind"
name = "Contra Kind"
[upstream]
package = "demo"
import = "demo"
[[inputs]]
id = "snap"
kind = "directory"
label = "Snap"
input_kind = "file"
[[actions]]
id = "a"
label = "A"
entry = "adapter.py:a"
"#,
        )
        .unwrap();
        let e2 = load_manifest(&tk, "contra_kind").unwrap_err();
        assert!(e2.contains("contradicts"), "{e2}");

        // 3. Contradictory top-level input_kind = "file" + accepts_directory = true
        write_ramses_dir_toolkit(
            &tk,
            "contra_top",
            "input_kind = \"file\"\naccepts_directory = true",
            "",
        );
        let e3 = load_manifest(&tk, "contra_top").unwrap_err();
        assert!(e3.contains("contradicts"), "{e3}");

        // 4. Multi-slot manifest with top-level accepts_directory = true does NOT implicitly
        //    grant directory acceptance to slots that didn't opt in at the slot level.
        std::fs::create_dir_all(tk.join("multi_top")).unwrap();
        std::fs::write(
            tk.join("multi_top/toolkit.toml"),
            r#"id = "multi_top"
name = "Multi Top"
accepts_directory = true
[upstream]
package = "demo"
import = "demo"
[[inputs]]
id = "snapshot"
kind = "ramses_output"
label = "Snapshot"
accepts_directory = true
[[inputs]]
id = "params"
kind = "config"
label = "Params"
extensions = [".dat"]
[[actions]]
id = "a"
label = "A"
entry = "adapter.py:a"
"#,
        )
        .unwrap();
        let m_multi = load_manifest(&tk, "multi_top").unwrap();
        assert!(input_accepts_directory(&m_multi, &m_multi.inputs[0]));
        assert!(!input_accepts_directory(&m_multi, &m_multi.inputs[1]));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn directory_input_confinement_covers_max_bytes_fifo_session_example_and_internal_symlinks()
    {
        let root = tmp_dir("dir-extra");
        let tk = demo_toolkits(&root);
        write_ramses_dir_toolkit(&tk, "ramses", "", "input_kind = \"directory\"");
        let state = AppState::new(root.join("ui"), root.join("cache"));
        state
            .labs
            .set_overrides(Some("python3".into()), Some(tk.clone()));
        let m = load_manifest(&tk, "ramses").unwrap();

        // 1. Multi-file directory max_bytes overflow is rejected
        let big_dir = root.join("data/output_big");
        std::fs::create_dir_all(&big_dir).unwrap();
        // Each file is below 65536, combined total exceeds 65536
        std::fs::write(big_dir.join("part1.bin"), vec![b'a'; 40_000]).unwrap();
        std::fs::write(big_dir.join("part2.bin"), vec![b'b'; 30_000]).unwrap();
        let err = resolve_input_ref(
            &state,
            &tk,
            &m,
            &m.inputs[0],
            &format!("path:{}", big_dir.display()),
        )
        .unwrap_err();
        assert!(
            err.contains("limited to 65536 bytes"),
            "cumulative directory overflow must be rejected: {err}"
        );

        // 2. session: and example directory confinement
        let sid = "s-dir-confinement-1";
        let sess_dir = root.join("cache/labs/sessions").join(sid).join("inputs/snapshot__output_00001");
        create_sample_ramses_output(&sess_dir);
        let sess_ref = format!("session:{sid}/snapshot__output_00001");
        let sess_resolved = resolve_input_ref(&state, &tk, &m, &m.inputs[0], &sess_ref)
            .expect("valid session directory must resolve");
        assert_eq!(sess_resolved, std::fs::canonicalize(&sess_dir).unwrap());
        let sess_escape = resolve_input_ref(
            &state,
            &tk,
            &m,
            &m.inputs[0],
            &format!("session:{sid}/../output_00001"),
        )
        .unwrap_err();
        assert!(sess_escape.contains("bad file name"), "{sess_escape}");

        // Example directory inside toolkit folder
        let ex_dir = tk.join("ramses/examples/output_ex");
        create_sample_ramses_output(&ex_dir);
        write_ramses_dir_toolkit(
            &tk,
            "ramses_ex",
            "",
            "input_kind = \"directory\"\nexample = \"examples/output_ex\"",
        );
        std::fs::create_dir_all(tk.join("ramses_ex/examples/output_ex")).unwrap();
        create_sample_ramses_output(&tk.join("ramses_ex/examples/output_ex"));
        let m_ex = load_manifest(&tk, "ramses_ex").unwrap();
        let ex_resolved = resolve_input_ref(&state, &tk, &m_ex, &m_ex.inputs[0], "example")
            .expect("confined example directory must resolve");
        assert_eq!(
            ex_resolved,
            std::fs::canonicalize(tk.join("ramses_ex/examples/output_ex")).unwrap()
        );

        // Escaping example directory is rejected
        write_ramses_dir_toolkit(
            &tk,
            "ramses_ex_esc",
            "",
            "input_kind = \"directory\"\nexample = \"../ramses/examples/output_ex\"",
        );
        let m_ex_esc = load_manifest(&tk, "ramses_ex_esc").unwrap();
        let ex_esc_err = resolve_input_ref(&state, &tk, &m_ex_esc, &m_ex_esc.inputs[0], "example")
            .unwrap_err();
        assert!(
            ex_esc_err.contains("escapes the toolkit folder"),
            "{ex_esc_err}"
        );

        #[cfg(unix)]
        {
            use std::ffi::CString;
            use std::os::unix::ffi::OsStrExt;
            use std::os::unix::fs::symlink;

            // 3. Non-file entry (FIFO) inside directory is rejected
            let fifo_dir = root.join("data/output_fifo");
            create_sample_ramses_output(&fifo_dir);
            let fifo_path = fifo_dir.join("pipe.fifo");
            let c_fifo = CString::new(fifo_path.as_os_str().as_bytes()).unwrap();
            let rc = unsafe { libc::mkfifo(c_fifo.as_ptr(), 0o600) };
            assert_eq!(rc, 0, "mkfifo failed");
            let fifo_err = resolve_input_ref(
                &state,
                &tk,
                &m,
                &m.inputs[0],
                &format!("path:{}", fifo_dir.display()),
            )
            .unwrap_err();
            assert!(
                fifo_err.contains("unsupported non-file entry"),
                "FIFO must be rejected: {fifo_err}"
            );

            // 4. Confined internal directory symlink MUST be explicitly rejected (not silently dropped)
            let internal_dir_sym = root.join("data/output_dir_symlink");
            create_sample_ramses_output(&internal_dir_sym);
            symlink(
                internal_dir_sym.join("meta"),
                internal_dir_sym.join("meta_alias"),
            )
            .unwrap();
            let dir_sym_err = resolve_input_ref(
                &state,
                &tk,
                &m,
                &m.inputs[0],
                &format!("path:{}", internal_dir_sym.display()),
            )
            .unwrap_err();
            assert!(
                dir_sym_err.contains("unsupported directory symlink"),
                "confined directory symlink must be explicitly rejected: {dir_sym_err}"
            );

            // 5. Confined internal regular-file symlink is accepted, materialized into job copy,
            //    included in provenance & export zip, while raw symlinks in job dir are skipped by zip
            let app = crate::build_router(state.clone());
            let internal_file_sym = root.join("data/output_file_symlink");
            create_sample_ramses_output(&internal_file_sym);
            symlink(
                internal_file_sym.join("info_00001.txt"),
                internal_file_sym.join("info_alias.txt"),
            )
            .unwrap();
            let (code, v) = call(
                &app,
                "POST",
                "/api/labs/run",
                Body::from(
                    json!({
                        "toolkit": "ramses",
                        "action": "inspect",
                        "inputs": { "snapshot": format!("path:{}", internal_file_sym.display()) },
                        "options": {}
                    })
                    .to_string(),
                ),
            )
            .await;
            assert_eq!(code, StatusCode::ACCEPTED, "{v}");
            let job_id = v["job_id"].as_str().unwrap().to_string();
            let job_dir = root.join("cache/labs/jobs").join(&job_id);
            let req_json = read_json(&job_dir.join("request.json")).unwrap();
            assert_eq!(req_json["input_limits"]["snapshot"]["allow_dir"], true);
            assert_eq!(req_json["input_limits"]["snapshot"]["max_bytes"], 65536);

            let done = wait_terminal(&app, &job_id).await;
            assert_eq!(done["job"]["status"], "succeeded", "{done}");
            assert_eq!(done["summary"]["count"], 5, "{done}");

            // Plant an extra symlink inside artifacts/ to verify build_export_zip skips symlinks
            symlink(Path::new("/etc/passwd"), job_dir.join("artifacts/sneaky_link")).unwrap();
            let zip_bytes = build_export_zip(&job_dir, None, None).unwrap();
            let mut zip = zip::ZipArchive::new(std::io::Cursor::new(zip_bytes)).unwrap();
            assert!(
                zip.by_name("inputs/snapshot__output_file_symlink/info_alias.txt")
                    .is_ok(),
                "materialized confined file symlink must be in export zip"
            );
            assert!(
                zip.by_name("artifacts/sneaky_link").is_err(),
                "symlinks inside job directory must be skipped by export zip"
            );
        }

        let _ = std::fs::remove_dir_all(&root);
    }
}
