//! Axum HTTP handlers & persistent Python worker manager for Phase B1:
//! Full Native `yt` Workbench GUI.
//!
//! Endpoints:
//! - `GET  /api/yt-workbench/status`: checks real `yt` + `unyt` availability in the active
//!   Python environment (without `-I`) and reports supported simulation frontends.
//! - `GET  /api/yt-workbench/browse`: root-confined directory browser with `yt` dataset hints.
//! - `POST /api/yt-workbench/load`: root-confined `yt.load(path)` returning dataset metadata,
//!   or graceful 503 when `yt` is not installed.
//! - `POST /api/yt-workbench/execute`: declarative JSON AST execution (zero `eval()`) for
//!   data containers, `cut_region`, boolean regions, AST-whitelisted `unyt`-validated derived
//!   fields, 6 plot/product modes, numeric FRB readout, and PEP 8 `import yt` script export.

use crate::{
    pyneb_toolkit_api::TOOLKIT_PROBE_MAX_STDOUT_BYTES,
    resolve_python_executable,
    security::{
        allowed_data_roots, is_sensitive_home_path, is_within_allowed_roots, sanitized_path_label,
        validate_confined_local_path,
    },
    AppState,
};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::Mutex;

const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const STATUS_CACHE_TTL: Duration = Duration::from_secs(60);
const WORKER_LOAD_TIMEOUT: Duration = Duration::from_secs(45);
const WORKER_EXECUTE_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_WORKER_LINE_BYTES: usize = 32 * 1024 * 1024;
const MAX_CONTAINER_DEPTH: usize = 6;
const MAX_CONTAINER_NODES: usize = 16;
const MAX_DERIVED_FIELDS: usize = 16;

type StatusCacheKey = (String, Option<String>);
static STATUS_CACHE: OnceLock<Mutex<Option<(Instant, StatusCacheKey, YtWorkbenchStatus)>>> =
    OnceLock::new();
static WORKER_MANAGER: OnceLock<Arc<YtWorkerManager>> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SupportedFrontendInfo {
    pub code: String,
    pub frontend: String,
    pub pattern: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YtWorkbenchStatus {
    pub yt_available: bool,
    pub unyt_available: bool,
    pub yt_version: Option<String>,
    pub unyt_version: Option<String>,
    pub python_executable: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env_group: Option<String>,
    pub worker_script_available: bool,
    pub supported_frontends: Vec<SupportedFrontendInfo>,
    pub install_command: String,
}

#[derive(Debug, Deserialize)]
pub struct StatusQuery {
    #[serde(default)]
    pub refresh: Option<u8>,
}

#[derive(Debug, Deserialize)]
pub struct BrowseQuery {
    #[serde(default)]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YtDatasetHint {
    pub detected: bool,
    pub code: String,
    pub entrypoint_path: String,
    pub badge: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YtBrowseEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub yt_dataset_hint: Option<YtDatasetHint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YtBrowseResponse {
    pub current_path: String,
    pub parent_path: Option<String>,
    pub roots: Vec<String>,
    pub entries: Vec<YtBrowseEntry>,
}

#[derive(Debug, Deserialize)]
pub struct YtLoadRequest {
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YtCutCondition {
    pub field: [String; 2],
    pub op: String,
    pub value: f64,
    #[serde(default)]
    pub units: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum YtContainerAst {
    AllData {},
    Sphere {
        #[serde(default = "default_center")]
        center: serde_json::Value,
        #[serde(default)]
        center_units: Option<String>,
        #[serde(default = "default_radius")]
        radius: f64,
        #[serde(default = "default_code_length")]
        radius_units: String,
    },
    Disk {
        #[serde(default = "default_center")]
        center: serde_json::Value,
        #[serde(default)]
        center_units: Option<String>,
        #[serde(default = "default_normal")]
        normal: [f64; 3],
        #[serde(default = "default_radius")]
        radius: f64,
        #[serde(default = "default_code_length")]
        radius_units: String,
        #[serde(default = "default_height")]
        height: f64,
        #[serde(default = "default_code_length")]
        height_units: String,
    },
    Box {
        left_edge: [f64; 3],
        right_edge: [f64; 3],
        #[serde(default = "default_code_length")]
        units: String,
    },
    Ray {
        start_point: [f64; 3],
        end_point: [f64; 3],
        #[serde(default = "default_code_length")]
        units: String,
    },
    OrthoRay {
        axis: String,
        coords: [f64; 2],
        #[serde(default = "default_code_length")]
        units: String,
    },
    CutRegion {
        source: Box<YtContainerAst>,
        #[serde(default = "default_and")]
        combinator: String,
        #[serde(default)]
        conditions: Vec<YtCutCondition>,
    },
    Boolean {
        op: String,
        children: Vec<YtContainerAst>,
    },
}

fn default_center() -> serde_json::Value {
    serde_json::Value::String("c".to_string())
}
fn default_radius() -> f64 {
    0.25
}
fn default_height() -> f64 {
    0.1
}
fn default_normal() -> [f64; 3] {
    [0.0, 0.0, 1.0]
}
fn default_code_length() -> String {
    "code_length".to_string()
}
fn default_and() -> String {
    "and".to_string()
}
fn default_gas() -> String {
    "gas".to_string()
}
fn default_dimensionless() -> String {
    "dimensionless".to_string()
}
fn default_local() -> String {
    "local".to_string()
}
fn default_plot_mode() -> String {
    "slice".to_string()
}
fn default_axis() -> String {
    "z".to_string()
}
fn default_colormap() -> String {
    "viridis".to_string()
}
fn default_true() -> bool {
    true
}
fn default_resolution() -> usize {
    256
}
fn default_n_bins() -> usize {
    64
}
fn default_method() -> String {
    "integrate".to_string()
}
fn default_field() -> [String; 2] {
    ["gas".to_string(), "density".to_string()]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YtDerivedFieldSpec {
    #[serde(default = "default_gas")]
    pub ftype: String,
    pub name: String,
    pub formula: String,
    #[serde(default = "default_dimensionless")]
    pub units: String,
    #[serde(default)]
    pub aliases: BTreeMap<String, [String; 2]>,
    #[serde(default = "default_local")]
    pub sampling_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YtPlotSpec {
    #[serde(default = "default_plot_mode")]
    pub mode: String,
    #[serde(default = "default_field")]
    pub field: [String; 2],
    #[serde(default = "default_axis")]
    pub axis: String,
    #[serde(default)]
    pub center: Option<serde_json::Value>,
    #[serde(default)]
    pub center_units: Option<String>,
    #[serde(default)]
    pub width: Option<f64>,
    #[serde(default)]
    pub width_units: Option<String>,
    #[serde(default)]
    pub weight_field: Option<[String; 2]>,
    #[serde(default = "default_method")]
    pub method: String,
    #[serde(default = "default_colormap")]
    pub colormap: String,
    #[serde(default = "default_true")]
    pub log_scale: bool,
    #[serde(default)]
    pub zlim: Option<[f64; 2]>,
    #[serde(default = "default_resolution")]
    pub resolution: usize,
    #[serde(default)]
    pub x_field: Option<[String; 2]>,
    #[serde(default)]
    pub y_field: Option<[String; 2]>,
    #[serde(default)]
    pub z_field: Option<[String; 2]>,
    #[serde(default = "default_n_bins")]
    pub n_bins: usize,
    #[serde(default = "default_true")]
    pub x_log: bool,
    #[serde(default = "default_true")]
    pub y_log: bool,
    #[serde(default)]
    pub ptype: Option<String>,
    #[serde(default)]
    pub annotations: Vec<String>,
}

impl Default for YtPlotSpec {
    fn default() -> Self {
        Self {
            mode: default_plot_mode(),
            field: default_field(),
            axis: default_axis(),
            center: None,
            center_units: None,
            width: None,
            width_units: None,
            weight_field: None,
            method: default_method(),
            colormap: default_colormap(),
            log_scale: true,
            zlim: None,
            resolution: default_resolution(),
            x_field: None,
            y_field: None,
            z_field: None,
            n_bins: default_n_bins(),
            x_log: true,
            y_log: true,
            ptype: None,
            annotations: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct YtExecuteRequest {
    #[serde(default)]
    pub dataset_id: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default = "default_container")]
    pub container: YtContainerAst,
    #[serde(default)]
    pub derived_fields: Vec<YtDerivedFieldSpec>,
    #[serde(default)]
    pub plot: YtPlotSpec,
}

fn default_container() -> YtContainerAst {
    YtContainerAst::AllData {}
}

pub fn supported_frontends_catalog() -> Vec<SupportedFrontendInfo> {
    vec![
        SupportedFrontendInfo {
            code: "Enzo".into(),
            frontend: "EnzoDataset".into(),
            pattern: "DDxxxx/DDxxxx (.hierarchy)".into(),
        },
        SupportedFrontendInfo {
            code: "AREPO".into(),
            frontend: "ArepoHDF5Dataset".into(),
            pattern: "snap_xxx.0.hdf5 / cutout.hdf5".into(),
        },
        SupportedFrontendInfo {
            code: "Gizmo".into(),
            frontend: "GizmoDataset".into(),
            pattern: "snapshot_xxx.0.hdf5 (FIRE/SIMBA)".into(),
        },
        SupportedFrontendInfo {
            code: "RAMSES".into(),
            frontend: "RamsesDataset".into(),
            pattern: "output_XXXXX/info_XXXXX.txt".into(),
        },
        SupportedFrontendInfo {
            code: "FLASH".into(),
            frontend: "FLASHDataset".into(),
            pattern: "*_hdf5_plt_cnt_* / *_hdf5_chk_*".into(),
        },
        SupportedFrontendInfo {
            code: "Athena++".into(),
            frontend: "AthenaPPDataset".into(),
            pattern: "*.athdf".into(),
        },
        SupportedFrontendInfo {
            code: "Gadget".into(),
            frontend: "GadgetHDF5Dataset".into(),
            pattern: "snap_xxx.hdf5 / binary".into(),
        },
        SupportedFrontendInfo {
            code: "Nyx".into(),
            frontend: "NyxDataset".into(),
            pattern: "pltXXXXX/ (Header + Level_0)".into(),
        },
        SupportedFrontendInfo {
            code: "SWIFT".into(),
            frontend: "SWIFTDataset".into(),
            pattern: "snapshot_xxxx.hdf5".into(),
        },
        SupportedFrontendInfo {
            code: "AMReX/BoxLib".into(),
            frontend: "BoxlibDataset".into(),
            pattern: "pltXXXXX/Header".into(),
        },
        SupportedFrontendInfo {
            code: "Chombo".into(),
            frontend: "ChomboDataset".into(),
            pattern: "*.hdf5".into(),
        },
        SupportedFrontendInfo {
            code: "Tipsy".into(),
            frontend: "TipsyDataset".into(),
            pattern: "*.std / *.bin".into(),
        },
    ]
}

fn sanitize_executable_label(raw: &str) -> String {
    let base = raw
        .trim()
        .trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("python3");
    let cleaned: String = base
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .take(32)
        .collect();
    if cleaned.is_empty() || cleaned.chars().all(|c| c == '.') {
        "python3".to_string()
    } else {
        cleaned
    }
}

pub fn locate_yt_worker_script() -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("CGS_YT_WORKBENCH_WORKER") {
        let p = PathBuf::from(env_path);
        if p.is_file() {
            return Some(p);
        }
    }
    let candidates = crate::api_helpers::script_candidates("yt_workbench_worker.py");
    candidates.into_iter().find(|c| c.is_file())
}

// ---------------------------------------------------------------------------
// Strict Rust-side Declarative AST Validation (Defense in Depth)
// ---------------------------------------------------------------------------

fn validate_field_ident(s: &str, label: &str) -> Result<(), String> {
    let t = s.trim();
    if t.is_empty() || t.len() > 96 {
        return Err(format!("{label} must be 1..96 characters"));
    }
    if !t
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | ' ' | '.' | '-'))
    {
        return Err(format!("{label} contains disallowed characters"));
    }
    Ok(())
}

fn validate_alias_ident(s: &str) -> Result<(), String> {
    let t = s.trim();
    if t.is_empty() || t.len() > 48 {
        return Err("Derived field alias must be 1..48 characters".into());
    }
    let mut chars = t.chars();
    let first = chars.next().unwrap_or(' ');
    if !(first.is_ascii_alphabetic() || first == '_') {
        return Err(format!("Invalid derived field alias '{t}'"));
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return Err(format!("Invalid derived field alias '{t}'"));
    }
    Ok(())
}

fn validate_unit_str(s: &str, label: &str) -> Result<(), String> {
    if s.len() > 64 {
        return Err(format!("{label} exceeds 64 character limit"));
    }
    if s.chars().any(|c| c.is_control()) {
        return Err(format!("{label} contains control characters"));
    }
    Ok(())
}

fn validate_center_value(val: &serde_json::Value, label: &str) -> Result<(), String> {
    match val {
        serde_json::Value::String(s) => {
            if matches!(s.as_str(), "c" | "center" | "max" | "min") {
                Ok(())
            } else {
                Err(format!(
                    "{label} must be 'c', 'center', 'max', 'min', or a finite 3-float array"
                ))
            }
        }
        serde_json::Value::Array(arr) if arr.len() == 3 => {
            for elem in arr {
                let Some(v) = elem.as_f64() else {
                    return Err(format!("{label} array elements must be finite numbers"));
                };
                if !v.is_finite() {
                    return Err(format!("{label} coordinates must be finite"));
                }
            }
            Ok(())
        }
        _ => Err(format!(
            "{label} must be 'c', 'center', 'max', 'min', or a finite 3-float array"
        )),
    }
}

pub fn validate_container_ast(node: &YtContainerAst) -> Result<(), String> {
    let mut total_nodes = 0usize;
    fn walk(n: &YtContainerAst, depth: usize, total: &mut usize) -> Result<(), String> {
        *total += 1;
        if depth > MAX_CONTAINER_DEPTH {
            return Err(format!(
                "Container nesting exceeds maximum depth ({MAX_CONTAINER_DEPTH})"
            ));
        }
        if *total > MAX_CONTAINER_NODES {
            return Err(format!(
                "Container tree exceeds maximum node count ({MAX_CONTAINER_NODES})"
            ));
        }
        match n {
            YtContainerAst::AllData {} => Ok(()),
            YtContainerAst::Sphere {
                center,
                center_units,
                radius,
                radius_units,
            } => {
                validate_center_value(center, "Sphere center")?;
                if let Some(cu) = center_units {
                    validate_unit_str(cu, "Sphere center_units")?;
                }
                validate_unit_str(radius_units, "Sphere radius_units")?;
                if !radius.is_finite() || *radius <= 0.0 {
                    return Err("Sphere radius must be positive and finite".into());
                }
                Ok(())
            }
            YtContainerAst::Disk {
                center,
                center_units,
                normal,
                radius,
                radius_units,
                height,
                height_units,
            } => {
                validate_center_value(center, "Disk center")?;
                if let Some(cu) = center_units {
                    validate_unit_str(cu, "Disk center_units")?;
                }
                validate_unit_str(radius_units, "Disk radius_units")?;
                validate_unit_str(height_units, "Disk height_units")?;
                if !normal.iter().all(|v| v.is_finite())
                    || normal.iter().map(|v| v * v).sum::<f64>() <= 0.0
                {
                    return Err("Disk normal must be a finite non-zero 3-vector".into());
                }
                if !radius.is_finite() || *radius <= 0.0 || !height.is_finite() || *height <= 0.0 {
                    return Err("Disk radius and height must be positive and finite".into());
                }
                Ok(())
            }
            YtContainerAst::Box {
                left_edge,
                right_edge,
                units,
            } => {
                validate_unit_str(units, "Box units")?;
                if !left_edge.iter().all(|v| v.is_finite())
                    || !right_edge.iter().all(|v| v.is_finite())
                {
                    return Err("Box edges must be finite".into());
                }
                for i in 0..3 {
                    if left_edge[i] >= right_edge[i] {
                        return Err("Box left_edge must be strictly less than right_edge".into());
                    }
                }
                Ok(())
            }
            YtContainerAst::Ray {
                start_point,
                end_point,
                units,
            } => {
                validate_unit_str(units, "Ray units")?;
                if !start_point.iter().all(|v| v.is_finite())
                    || !end_point.iter().all(|v| v.is_finite())
                {
                    return Err("Ray endpoints must be finite".into());
                }
                let dist_sq: f64 = (0..3)
                    .map(|i| {
                        let d = end_point[i] - start_point[i];
                        d * d
                    })
                    .sum();
                if dist_sq <= 0.0 {
                    return Err("Ray start_point and end_point must be distinct".into());
                }
                Ok(())
            }
            YtContainerAst::OrthoRay {
                axis,
                coords,
                units,
            } => {
                validate_unit_str(units, "ortho_ray units")?;
                if !matches!(axis.as_str(), "x" | "y" | "z" | "0" | "1" | "2") {
                    return Err("ortho_ray axis must be one of x, y, z".into());
                }
                if !coords.iter().all(|v| v.is_finite()) {
                    return Err("ortho_ray coords must be finite".into());
                }
                Ok(())
            }
            YtContainerAst::CutRegion {
                source,
                combinator,
                conditions,
            } => {
                if !matches!(combinator.to_ascii_lowercase().as_str(), "and" | "or") {
                    return Err("cut_region combinator must be 'and' or 'or'".into());
                }
                if conditions.len() > 12 {
                    return Err("cut_region supports at most 12 conditions".into());
                }
                for cond in conditions {
                    validate_field_ident(&cond.field[0], "cut_region field type")?;
                    validate_field_ident(&cond.field[1], "cut_region field name")?;
                    if !matches!(cond.op.as_str(), "<" | "<=" | ">" | ">=" | "==" | "!=") {
                        return Err(format!("Disallowed comparison operator '{}'", cond.op));
                    }
                    if !cond.value.is_finite() {
                        return Err("cut_region threshold must be finite".into());
                    }
                    if cond.units.len() > 64 {
                        return Err("cut_region units string is too long".into());
                    }
                }
                walk(source, depth + 1, total)
            }
            YtContainerAst::Boolean { op, children } => {
                let op_upper = op.trim().to_ascii_uppercase();
                if !matches!(
                    op_upper.as_str(),
                    "AND" | "OR" | "NOT" | "INTERSECTION" | "UNION" | "DIFFERENCE" | "COMPLEMENT"
                ) {
                    return Err(format!("Unsupported boolean operator '{op}'"));
                }
                if children.is_empty() {
                    return Err("Boolean container requires at least one child".into());
                }
                for child in children {
                    walk(child, depth + 1, total)?;
                }
                Ok(())
            }
        }
    }
    walk(node, 1, &mut total_nodes)
}

pub fn validate_execute_request(req: &YtExecuteRequest) -> Result<(), String> {
    if req
        .dataset_id
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .is_empty()
        && req.path.as_deref().map(str::trim).unwrap_or("").is_empty()
    {
        return Err("Either dataset_id or path must be provided".into());
    }

    validate_container_ast(&req.container)?;

    if req.derived_fields.len() > MAX_DERIVED_FIELDS {
        return Err(format!(
            "At most {MAX_DERIVED_FIELDS} derived fields are permitted"
        ));
    }
    for df in &req.derived_fields {
        validate_field_ident(&df.ftype, "derived field type")?;
        validate_field_ident(&df.name, "derived field name")?;
        let f = df.formula.trim();
        if f.is_empty() || f.len() > 512 {
            return Err("Derived field formula must be 1..512 characters".into());
        }
        // Defense-in-depth rejection before hitting Python's strict AST whitelist
        for forbidden in [
            "__",
            "import",
            "eval(",
            "exec(",
            "open(",
            "getattr(",
            "setattr(",
            "lambda",
            "os.",
            "sys.",
        ] {
            if f.contains(forbidden) {
                return Err(format!(
                    "Disallowed token '{forbidden}' in derived field formula"
                ));
            }
        }
        if !matches!(df.sampling_type.as_str(), "local" | "cell" | "particle") {
            return Err("sampling_type must be local, cell, or particle".into());
        }
        validate_unit_str(&df.units, "derived field units")?;
        if df.aliases.len() > 12 {
            return Err("Derived field supports at most 12 aliases".into());
        }
        for (alias, fpair) in &df.aliases {
            validate_alias_ident(alias)?;
            validate_field_ident(&fpair[0], "derived field alias ftype")?;
            validate_field_ident(&fpair[1], "derived field alias fname")?;
        }
    }

    let mode = req.plot.mode.trim().to_ascii_lowercase();
    if !matches!(
        mode.as_str(),
        "slice" | "projection" | "profile_1d" | "phase_2d" | "particle" | "volume_stats"
    ) {
        return Err(format!("Unsupported plot mode '{}'", req.plot.mode));
    }
    validate_field_ident(&req.plot.field[0], "plot field type")?;
    validate_field_ident(&req.plot.field[1], "plot field name")?;
    if let Some(ref xf) = req.plot.x_field {
        validate_field_ident(&xf[0], "plot x_field type")?;
        validate_field_ident(&xf[1], "plot x_field name")?;
    }
    if let Some(ref yf) = req.plot.y_field {
        validate_field_ident(&yf[0], "plot y_field type")?;
        validate_field_ident(&yf[1], "plot y_field name")?;
    }
    if let Some(ref zf) = req.plot.z_field {
        validate_field_ident(&zf[0], "plot z_field type")?;
        validate_field_ident(&zf[1], "plot z_field name")?;
    }
    if let Some(ref wf) = req.plot.weight_field {
        validate_field_ident(&wf[0], "plot weight_field type")?;
        validate_field_ident(&wf[1], "plot weight_field name")?;
    }
    if let Some(ref center) = req.plot.center {
        validate_center_value(center, "plot center")?;
    }
    if let Some(ref cu) = req.plot.center_units {
        validate_unit_str(cu, "plot center_units")?;
    }
    if let Some(w) = req.plot.width {
        if !w.is_finite() || w <= 0.0 {
            return Err("plot width must be positive and finite".into());
        }
    }
    if let Some(ref wu) = req.plot.width_units {
        validate_unit_str(wu, "plot width_units")?;
    }
    if let Some(ref ptype) = req.plot.ptype {
        validate_field_ident(ptype, "plot ptype")?;
    }
    if req.plot.annotations.len() > 16 {
        return Err("plot annotations supports at most 16 items".into());
    }
    for ann in &req.plot.annotations {
        if !matches!(
            ann.as_str(),
            "grids"
                | "velocity"
                | "magnetic_field"
                | "particles"
                | "timestamp"
                | "scale"
                | "sphere"
                | "contour"
        ) {
            return Err(format!("Unsupported plot annotation '{ann}'"));
        }
    }
    if !matches!(req.plot.axis.as_str(), "x" | "y" | "z" | "0" | "1" | "2") {
        return Err("plot axis must be x, y, or z".into());
    }
    if !matches!(
        req.plot.method.to_ascii_lowercase().as_str(),
        "integrate" | "mip" | "sum"
    ) {
        return Err("projection method must be integrate, mip, or sum".into());
    }
    if !(64..=1024).contains(&req.plot.resolution) {
        return Err("plot resolution must be within 64..=1024".into());
    }
    if !(8..=256).contains(&req.plot.n_bins) {
        return Err("plot n_bins must be within 8..=256".into());
    }
    if let Some([z0, z1]) = req.plot.zlim {
        if !z0.is_finite() || !z1.is_finite() || z0 >= z1 {
            return Err("zlim must be [min, max] with finite min < max".into());
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Persistent Async Python Worker Manager
// ---------------------------------------------------------------------------

struct WorkerProcess {
    child: Child,
    pgid: Option<u32>,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    python: String,
    group: Option<String>,
}

impl Drop for WorkerProcess {
    fn drop(&mut self) {
        if let Some(pid) = self.pgid {
            crate::security::kill_process_group(pid);
        }
    }
}

pub struct YtWorkerManager {
    inner: Mutex<Option<WorkerProcess>>,
    next_id: AtomicU64,
}

impl YtWorkerManager {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
            next_id: AtomicU64::new(1),
        }
    }

    fn spawn_process(python: &str, group: Option<&str>) -> Result<WorkerProcess, String> {
        let script = locate_yt_worker_script().ok_or_else(|| {
            "Could not locate scripts/yt_workbench_worker.py; set CGS_YT_WORKBENCH_WORKER"
                .to_string()
        })?;
        let mut cmd = Command::new(python);
        cmd.arg(&script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        crate::security::prepare_isolated_subprocess(&mut cmd);
        crate::envs::isolate_managed_python(&mut cmd, group);
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn yt workbench worker ({python}): {e}"))?;
        let pgid = child.id();
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Worker stdin unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Worker stdout unavailable".to_string())?;
        Ok(WorkerProcess {
            child,
            pgid,
            stdin,
            stdout: BufReader::new(stdout),
            python: python.to_string(),
            group: group.map(str::to_string),
        })
    }

    pub async fn call(
        &self,
        (python, group): (&str, Option<&str>),
        op: &str,
        params: serde_json::Value,
        timeout: Duration,
    ) -> Result<serde_json::Value, String> {
        let req_id = format!("yt-{}", self.next_id.fetch_add(1, Ordering::Relaxed));
        let payload = serde_json::json!({
            "id": req_id,
            "op": op,
            "params": params,
        });
        let mut line_out = serde_json::to_string(&payload)
            .map_err(|e| format!("Failed to serialize worker RPC request: {e}"))?;
        line_out.push('\n');

        let mut guard = self.inner.lock().await;

        // Check if existing child exited or if the resolved interpreter / managed env changed; respawn if needed.
        let need_spawn = match guard.as_mut() {
            None => true,
            Some(proc) => {
                proc.python != python
                    || proc.group.as_deref() != group
                    || matches!(proc.child.try_wait(), Ok(Some(_)) | Err(_))
            }
        };
        if need_spawn {
            if let Some(mut old) = guard.take() {
                if let Some(pid) = old.pgid {
                    crate::security::kill_process_group(pid);
                }
                let _ = old.child.kill().await;
                let _ = old.child.wait().await;
            }
        }
        let proc = if let Some(existing) = guard.as_mut() {
            existing
        } else {
            guard.insert(Self::spawn_process(python, group)?)
        };

        let io_fut = async {
            proc.stdin
                .write_all(line_out.as_bytes())
                .await
                .map_err(|e| format!("Failed writing to yt worker: {e}"))?;
            proc.stdin
                .flush()
                .await
                .map_err(|e| format!("Failed flushing yt worker stdin: {e}"))?;

            let mut buf = Vec::with_capacity(4096);
            loop {
                let available = proc
                    .stdout
                    .fill_buf()
                    .await
                    .map_err(|e| format!("Failed reading yt worker stdout: {e}"))?;
                if available.is_empty() {
                    return Err("yt workbench worker closed stdout unexpectedly".to_string());
                }
                if let Some(pos) = available.iter().position(|&b| b == b'\n') {
                    let take = pos + 1;
                    if buf.len().saturating_add(take) > MAX_WORKER_LINE_BYTES {
                        return Err("yt worker response exceeded maximum byte limit".to_string());
                    }
                    buf.extend_from_slice(&available[..pos]);
                    proc.stdout.consume(take);
                    break;
                }
                let len = available.len();
                if buf.len().saturating_add(len) > MAX_WORKER_LINE_BYTES {
                    return Err("yt worker response exceeded maximum byte limit".to_string());
                }
                buf.extend_from_slice(available);
                proc.stdout.consume(len);
            }
            serde_json::from_slice::<serde_json::Value>(&buf)
                .map_err(|e| format!("Invalid JSON from yt workbench worker: {e}"))
        };

        match tokio::time::timeout(timeout, io_fut).await {
            Ok(Ok(val)) => Ok(val),
            Ok(Err(e)) => {
                if let Some(mut p) = guard.take() {
                    if let Some(pid) = p.pgid {
                        crate::security::kill_process_group(pid);
                    }
                    let _ = p.child.kill().await;
                    let _ = p.child.wait().await;
                }
                Err(e)
            }
            Err(_) => {
                if let Some(mut p) = guard.take() {
                    if let Some(pid) = p.pgid {
                        crate::security::kill_process_group(pid);
                    }
                    let _ = p.child.kill().await;
                    let _ = p.child.wait().await;
                }
                Err(format!(
                    "yt workbench worker timed out after {}s",
                    timeout.as_secs()
                ))
            }
        }
    }
}

impl Default for YtWorkerManager {
    fn default() -> Self {
        Self::new()
    }
}

fn worker_manager() -> Arc<YtWorkerManager> {
    WORKER_MANAGER
        .get_or_init(|| Arc::new(YtWorkerManager::new()))
        .clone()
}

// ---------------------------------------------------------------------------
// Dataset Auto-Detection Hints for Local Browser
// ---------------------------------------------------------------------------

fn path_confined_if_roots(path: &Path, allowed_roots: Option<&[PathBuf]>) -> bool {
    let Some(roots) = allowed_roots else {
        return true;
    };
    match std::fs::canonicalize(path) {
        Ok(canon) => is_within_allowed_roots(&canon, roots),
        Err(_) => false,
    }
}

pub fn detect_yt_dataset_hint(entry_path: &Path) -> Option<YtDatasetHint> {
    detect_yt_dataset_hint_confined(entry_path, None)
}

pub fn detect_yt_dataset_hint_confined(
    entry_path: &Path,
    allowed_roots: Option<&[PathBuf]>,
) -> Option<YtDatasetHint> {
    if !path_confined_if_roots(entry_path, allowed_roots) {
        return None;
    }
    let name = entry_path.file_name()?.to_str()?;
    let low = name.to_ascii_lowercase();

    if entry_path.is_dir() {
        // RAMSES: output_XXXXX/info_XXXXX.txt
        if let Some(suffix) = name.strip_prefix("output_") {
            if !suffix.is_empty() && suffix.chars().all(|c| c.is_ascii_digit()) {
                let info = entry_path.join(format!("info_{suffix}.txt"));
                if path_confined_if_roots(&info, allowed_roots) && info.is_file() {
                    return Some(YtDatasetHint {
                        detected: true,
                        code: "RAMSES".into(),
                        entrypoint_path: info.to_string_lossy().into_owned(),
                        badge: "RAMSES".into(),
                    });
                }
            }
        }
        // Enzo: DDxxxx/DDxxxx + .hierarchy
        if (name.starts_with("DD") || name.starts_with("RD"))
            && name[2..].chars().all(|c| c.is_ascii_digit())
            && name.len() >= 4
        {
            let param = entry_path.join(name);
            let hier = entry_path.join(format!("{name}.hierarchy"));
            if path_confined_if_roots(&param, allowed_roots)
                && path_confined_if_roots(&hier, allowed_roots)
                && param.is_file()
                && hier.is_file()
            {
                return Some(YtDatasetHint {
                    detected: true,
                    code: "Enzo".into(),
                    entrypoint_path: param.to_string_lossy().into_owned(),
                    badge: "Enzo".into(),
                });
            }
        }
        // Nyx / AMReX: pltXXXXX/Header + Level_0
        let header = entry_path.join("Header");
        let level0 = entry_path.join("Level_0");
        if path_confined_if_roots(&header, allowed_roots)
            && path_confined_if_roots(&level0, allowed_roots)
            && header.is_file()
            && level0.is_dir()
        {
            return Some(YtDatasetHint {
                detected: true,
                code: "Nyx".into(),
                entrypoint_path: entry_path.to_string_lossy().into_owned(),
                badge: "Nyx/AMReX".into(),
            });
        }
        // Multi-file HDF5 snapdir_XXX
        if low.starts_with("snapdir_") {
            if let Ok(rd) = std::fs::read_dir(entry_path) {
                for sub in rd.flatten() {
                    let p = sub.path();
                    if !path_confined_if_roots(&p, allowed_roots) {
                        continue;
                    }
                    if let Some(n) = p.file_name().and_then(|s| s.to_str()) {
                        if n.ends_with(".0.hdf5") || n.ends_with(".0.h5") {
                            let code = if n.to_ascii_lowercase().starts_with("snapshot_") {
                                "Gizmo/Gadget"
                            } else {
                                "AREPO/HDF5"
                            };
                            return Some(YtDatasetHint {
                                detected: true,
                                code: code.into(),
                                entrypoint_path: p.to_string_lossy().into_owned(),
                                badge: code.into(),
                            });
                        }
                    }
                }
            }
        }
        return None;
    }

    // File-level detection
    if low.ends_with(".athdf") {
        return Some(YtDatasetHint {
            detected: true,
            code: "Athena++".into(),
            entrypoint_path: entry_path.to_string_lossy().into_owned(),
            badge: "Athena++".into(),
        });
    }
    if low.contains("_hdf5_plt_cnt_") || low.contains("_hdf5_chk_") {
        return Some(YtDatasetHint {
            detected: true,
            code: "FLASH".into(),
            entrypoint_path: entry_path.to_string_lossy().into_owned(),
            badge: "FLASH".into(),
        });
    }
    if low.ends_with(".hdf5") || low.ends_with(".h5") {
        let code = if low.contains("gizmo") || low.contains("fire") {
            "Gizmo"
        } else if low.contains("swift") {
            "SWIFT"
        } else if low.contains("gadget") {
            "Gadget"
        } else {
            "AREPO/HDF5"
        };
        return Some(YtDatasetHint {
            detected: true,
            code: code.into(),
            entrypoint_path: entry_path.to_string_lossy().into_owned(),
            badge: code.into(),
        });
    }
    if name.starts_with("info_") && name.ends_with(".txt") {
        return Some(YtDatasetHint {
            detected: true,
            code: "RAMSES".into(),
            entrypoint_path: entry_path.to_string_lossy().into_owned(),
            badge: "RAMSES".into(),
        });
    }
    None
}

// ---------------------------------------------------------------------------
// HTTP Handlers
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct PyYtProbeOutput {
    python: Option<String>,
    yt: Option<String>,
    unyt: Option<String>,
}

/// Probe active Python environment (default interpreter, respecting `CGS_PYTHON`, WITHOUT `-I`).
pub async fn probe_yt_environment() -> YtWorkbenchStatus {
    let python = resolve_python_executable();
    probe_yt_environment_for(&python, None).await
}

/// Probe `yt` and `unyt` availability in a specific Python interpreter (and optional managed env group).
pub async fn probe_yt_environment_for(python: &str, group: Option<&str>) -> YtWorkbenchStatus {
    const PROBE_CODE: &str = r#"import importlib.metadata as md, importlib.util as iu, json, sys
def pkg_ver(name):
    if iu.find_spec(name) is None:
        return None
    try:
        return md.version(name)
    except Exception:
        return "installed"
print(json.dumps({"python": sys.executable, "yt": pkg_ver("yt"), "unyt": pkg_ver("unyt")}))"#;

    let worker_available = locate_yt_worker_script().is_some();
    let mut cmd = Command::new(python);
    cmd.args(["-c", PROBE_CODE])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    crate::security::prepare_isolated_subprocess(&mut cmd);
    crate::envs::isolate_managed_python(&mut cmd, group);

    let probe = async {
        let mut child = cmd.spawn().ok()?;
        let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());
        let stdout_pipe = child.stdout.take()?;
        let work = async {
            let (out_res, status_res) = tokio::join!(
                crate::upstream_runner::read_bounded_and_drain(
                    stdout_pipe,
                    TOOLKIT_PROBE_MAX_STDOUT_BYTES
                ),
                child.wait()
            );
            (out_res, status_res)
        };
        let (out_res, status_res) = match tokio::time::timeout(PROBE_TIMEOUT, work).await {
            Ok(pair) => {
                pg_guard.disarm();
                pair
            }
            Err(_) => {
                pg_guard.kill_now();
                let _ = child.start_kill();
                let _ = tokio::time::timeout(Duration::from_millis(200), child.wait()).await;
                pg_guard.disarm();
                return None;
            }
        };
        let status = status_res.ok()?;
        let (stdout, truncated) = out_res.ok()?;
        if truncated || !status.success() {
            return None;
        }
        serde_json::from_slice::<PyYtProbeOutput>(&stdout).ok()
    }
    .await;

    let env_group = group.map(str::to_string);
    match probe {
        Some(p) => YtWorkbenchStatus {
            yt_available: p.yt.is_some(),
            unyt_available: p.unyt.is_some(),
            yt_version: p.yt,
            unyt_version: p.unyt,
            python_executable: p.python.as_deref().map(sanitize_executable_label),
            env_group,
            worker_script_available: worker_available,
            supported_frontends: supported_frontends_catalog(),
            install_command: "pip install yt unyt".to_string(),
        },
        None => YtWorkbenchStatus {
            yt_available: false,
            unyt_available: false,
            yt_version: None,
            unyt_version: None,
            python_executable: None,
            env_group,
            worker_script_available: worker_available,
            supported_frontends: supported_frontends_catalog(),
            install_command: "pip install yt unyt".to_string(),
        },
    }
}

/// `GET /api/yt-workbench/status`
pub async fn yt_workbench_status_handler(
    State(state): State<AppState>,
    Query(q): Query<StatusQuery>,
) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": reason, "code": "EXECUTION_DISABLED" })),
        )
            .into_response();
    }
    let (python, group) = state.envs.toolkit_python("yt", resolve_python_executable);
    let cache_key: StatusCacheKey = (python.clone(), group.map(str::to_string));

    let cache = STATUS_CACHE.get_or_init(|| Mutex::new(None));
    let mut guard = cache.lock().await;
    let force_refresh = q.refresh.unwrap_or(0) != 0;
    if !force_refresh {
        if let Some((cached_at, ref cached_key, ref status)) = *guard {
            if cached_at.elapsed() < STATUS_CACHE_TTL && *cached_key == cache_key {
                return (StatusCode::OK, Json(status.clone())).into_response();
            }
        }
    }
    let status = probe_yt_environment_for(&python, group).await;
    *guard = Some((Instant::now(), cache_key, status.clone()));
    (StatusCode::OK, Json(status)).into_response()
}

/// Returns `true` if `canon` has a scientific dataset/table file extension or yt naming pattern
/// permitted in `/api/yt-workbench/browse` listings (consistent with `browse_upstream_dir`).
fn is_allowed_yt_browse_file(canon: &Path, name: &str) -> bool {
    let lower_name = name.to_ascii_lowercase();
    if lower_name.ends_with(".fits.gz")
        || lower_name.ends_with(".fit.gz")
        || lower_name.contains("_hdf5_plt_cnt_")
        || lower_name.contains("_hdf5_chk_")
        || (name.len() >= 4
            && (name.starts_with("DD") || name.starts_with("RD"))
            && name[2..].chars().all(|c| c.is_ascii_digit()))
    {
        return true;
    }
    canon
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|raw_ext| {
            crate::upstream_runner::BROWSE_FILE_EXTENSIONS
                .iter()
                .any(|allowed| raw_ext.eq_ignore_ascii_case(allowed))
        })
}

/// `GET /api/yt-workbench/browse`
pub async fn yt_workbench_browse_handler(
    State(state): State<AppState>,
    Query(q): Query<BrowseQuery>,
) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": reason, "code": "EXECUTION_DISABLED" })),
        )
            .into_response();
    }

    let cache_root = state.cache.root().to_path_buf();
    let requested_path = q.path.clone();

    let browse_result =
        tokio::task::spawn_blocking(move || -> Result<YtBrowseResponse, (StatusCode, String)> {
            let roots = allowed_data_roots(Some(&cache_root), true);
            let target_dir = match requested_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(raw) => validate_confined_local_path(raw, &roots, true)
                    .map_err(|msg| (StatusCode::BAD_REQUEST, msg))?,
                None => roots.first().cloned().ok_or_else(|| {
                    (
                        StatusCode::BAD_REQUEST,
                        "No allowed data roots configured".to_string(),
                    )
                })?,
            };

            if is_sensitive_home_path(&target_dir) {
                let label = sanitized_path_label(&target_dir);
                return Err((
                    StatusCode::FORBIDDEN,
                    format!("Access denied: '{label}' is in a restricted sensitive location"),
                ));
            }

            if !target_dir.is_dir() {
                let label = sanitized_path_label(&target_dir);
                return Err((StatusCode::BAD_REQUEST, format!("'{label}' is not a directory")));
            }

            let mut entries = Vec::new();
            if let Ok(rd) = std::fs::read_dir(&target_dir) {
                for entry in rd.flatten() {
                    if entries.len() >= 250 {
                        break;
                    }
                    let p = entry.path();
                    let name = entry.file_name().to_string_lossy().into_owned();
                    if name.starts_with('.') {
                        continue;
                    }
                    // Resolve symlinks and enforce root confinement + sensitive-path exclusion on every entry
                    let canon = match std::fs::canonicalize(&p) {
                        Ok(c) if is_within_allowed_roots(&c, &roots) => c,
                        _ => continue,
                    };
                    if is_sensitive_home_path(&canon) {
                        continue;
                    }
                    let meta = match std::fs::metadata(&canon) {
                        Ok(m) => m,
                        Err(_) => continue,
                    };
                    let hint = detect_yt_dataset_hint_confined(&canon, Some(&roots));
                    if meta.is_file()
                        && hint.is_none()
                        && !is_allowed_yt_browse_file(&canon, &name)
                    {
                        continue;
                    }
                    entries.push(YtBrowseEntry {
                        name,
                        path: canon.to_string_lossy().into_owned(),
                        is_dir: meta.is_dir(),
                        size_bytes: if meta.is_file() { meta.len() } else { 0 },
                        yt_dataset_hint: hint,
                    });
                }
            }
            entries.sort_by(|a, b| {
                b.yt_dataset_hint
                    .is_some()
                    .cmp(&a.yt_dataset_hint.is_some())
                    .then_with(|| b.is_dir.cmp(&a.is_dir))
                    .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            });

            let parent_path = target_dir
                .parent()
                .and_then(|parent| std::fs::canonicalize(parent).ok())
                .filter(|parent| {
                    is_within_allowed_roots(parent, &roots) && !is_sensitive_home_path(parent)
                })
                .map(|parent| parent.to_string_lossy().into_owned());

            Ok(YtBrowseResponse {
                current_path: target_dir.to_string_lossy().into_owned(),
                parent_path,
                roots: roots
                    .iter()
                    .map(|r| r.to_string_lossy().into_owned())
                    .collect(),
                entries,
            })
        })
        .await;

    match browse_result {
        Ok(Ok(resp)) => (StatusCode::OK, Json(resp)).into_response(),
        Ok(Err((status, msg))) => (status, Json(serde_json::json!({ "error": msg }))).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Directory browse task failed: {e}") })),
        )
            .into_response(),
    }
}

fn map_worker_response(val: serde_json::Value) -> Response {
    if val.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        let result = val
            .get("result")
            .cloned()
            .unwrap_or_else(|| serde_json::json!({}));
        return (StatusCode::OK, Json(result)).into_response();
    }
    let err = val.get("error").cloned().unwrap_or_default();
    let code = err
        .get("code")
        .and_then(|v| v.as_str())
        .unwrap_or("WORKER_ERROR");
    let message = err
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or("yt workbench worker returned an error");

    let status = match code {
        "YT_NOT_INSTALLED" => StatusCode::SERVICE_UNAVAILABLE,
        "INVALID_PATH" | "PATH_CONFINEMENT" | "INVALID_FIELD" | "UNIT_ERROR"
        | "INVALID_CONTAINER" | "BAD_JSON" => StatusCode::BAD_REQUEST,
        "LOAD_FAILED" | "PLOT_ERROR" => StatusCode::UNPROCESSABLE_ENTITY,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };

    (
        status,
        Json(serde_json::json!({
            "error": message,
            "code": code,
            "install_command": if code == "YT_NOT_INSTALLED" { Some("pip install yt unyt") } else { None },
        })),
    )
        .into_response()
}

/// `POST /api/yt-workbench/load`
pub async fn yt_workbench_load_handler(
    State(state): State<AppState>,
    Json(req): Json<YtLoadRequest>,
) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": reason, "code": "EXECUTION_DISABLED" })),
        )
            .into_response();
    }

    let roots = allowed_data_roots(Some(state.cache.root()), true);
    let canonical = match validate_confined_local_path(&req.path, &roots, true) {
        Ok(p) => p,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg, "code": "PATH_CONFINEMENT" })),
            )
                .into_response();
        }
    };
    if is_sensitive_home_path(&canonical) {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({
                "error": "Access denied: path is in a restricted sensitive location",
                "code": "PATH_CONFINEMENT"
            })),
        )
            .into_response();
    }

    let allowed_root_strs: Vec<String> = roots
        .iter()
        .map(|r| r.to_string_lossy().into_owned())
        .collect();
    let params = serde_json::json!({
        "path": canonical.to_string_lossy(),
        "allowed_roots": allowed_root_strs,
    });

    let (python, group) = state.envs.toolkit_python("yt", resolve_python_executable);
    match worker_manager()
        .call((&python, group), "load", params, WORKER_LOAD_TIMEOUT)
        .await
    {
        Ok(val) => map_worker_response(val),
        Err(msg) => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({
                "error": msg,
                "code": "WORKER_UNAVAILABLE",
                "install_command": "pip install yt unyt",
            })),
        )
            .into_response(),
    }
}

/// `POST /api/yt-workbench/execute`
pub async fn yt_workbench_execute_handler(
    State(state): State<AppState>,
    Json(mut req): Json<YtExecuteRequest>,
) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": reason, "code": "EXECUTION_DISABLED" })),
        )
            .into_response();
    }

    if let Err(msg) = validate_execute_request(&req) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg, "code": "INVALID_REQUEST" })),
        )
            .into_response();
    }

    let roots = allowed_data_roots(Some(state.cache.root()), true);
    if let Some(raw_path) = req.path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        match validate_confined_local_path(raw_path, &roots, true) {
            Ok(p) => {
                if is_sensitive_home_path(&p) {
                    return (
                        StatusCode::FORBIDDEN,
                        Json(serde_json::json!({
                            "error": "Access denied: path is in a restricted sensitive location",
                            "code": "PATH_CONFINEMENT"
                        })),
                    )
                        .into_response();
                }
                req.path = Some(p.to_string_lossy().into_owned());
            }
            Err(msg) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": msg, "code": "PATH_CONFINEMENT" })),
                )
                    .into_response();
            }
        }
    }

    let mut params = match serde_json::to_value(&req) {
        Ok(v) => v,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": format!("Invalid request payload: {e}") })),
            )
                .into_response();
        }
    };
    if let Some(obj) = params.as_object_mut() {
        obj.insert(
            "allowed_roots".to_string(),
            serde_json::json!(roots
                .iter()
                .map(|r| r.to_string_lossy().into_owned())
                .collect::<Vec<_>>()),
        );
    }

    let (python, group) = state.envs.toolkit_python("yt", resolve_python_executable);
    match worker_manager()
        .call((&python, group), "execute", params, WORKER_EXECUTE_TIMEOUT)
        .await
    {
        Ok(val) => map_worker_response(val),
        Err(msg) => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({
                "error": msg,
                "code": "WORKER_UNAVAILABLE",
                "install_command": "pip install yt unyt",
            })),
        )
            .into_response(),
    }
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

    fn make_temp_state() -> (PathBuf, AppState) {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-yt-workbench-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        (tmp, state)
    }

    #[test]
    fn sanitize_executable_label_strips_host_paths() {
        assert_eq!(
            sanitize_executable_label("/home/alice/miniforge3/envs/astro/bin/python3.12"),
            "python3.12"
        );
        assert_eq!(
            sanitize_executable_label(r"C:\Users\bob\venv\Scripts\python.exe"),
            "python.exe"
        );
        assert_eq!(sanitize_executable_label("..."), "python3");
    }

    #[test]
    fn detect_yt_dataset_hint_recognizes_enzo_ramses_flash_athena_nyx() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-yt-hint-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);

        // Enzo DD0010
        let enzo_dir = tmp.join("DD0010");
        std::fs::create_dir_all(&enzo_dir).unwrap();
        std::fs::write(enzo_dir.join("DD0010"), b"enzo").unwrap();
        std::fs::write(enzo_dir.join("DD0010.hierarchy"), b"hier").unwrap();
        assert_eq!(
            detect_yt_dataset_hint(&enzo_dir).map(|h| h.code),
            Some("Enzo".to_string())
        );

        // RAMSES output_00042
        let ramses_dir = tmp.join("output_00042");
        std::fs::create_dir_all(&ramses_dir).unwrap();
        std::fs::write(ramses_dir.join("info_00042.txt"), b"ncpu = 1").unwrap();
        assert_eq!(
            detect_yt_dataset_hint(&ramses_dir).map(|h| h.code),
            Some("RAMSES".to_string())
        );

        // Nyx plt00100
        let nyx_dir = tmp.join("plt00100");
        std::fs::create_dir_all(nyx_dir.join("Level_0")).unwrap();
        std::fs::write(nyx_dir.join("Header"), b"HyperCLaw").unwrap();
        assert_eq!(
            detect_yt_dataset_hint(&nyx_dir).map(|h| h.code),
            Some("Nyx".to_string())
        );

        // Athena++ .athdf
        let athdf = tmp.join("disk.out1.00010.athdf");
        std::fs::write(&athdf, b"hdf5").unwrap();
        assert_eq!(
            detect_yt_dataset_hint(&athdf).map(|h| h.code),
            Some("Athena++".to_string())
        );

        // FLASH plt_cnt
        let flash = tmp.join("sedov_hdf5_plt_cnt_0005");
        std::fs::write(&flash, b"hdf5").unwrap();
        assert_eq!(
            detect_yt_dataset_hint(&flash).map(|h| h.code),
            Some("FLASH".to_string())
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn validate_execute_request_rejects_injection_and_bad_ast() {
        let bad_df = YtExecuteRequest {
            dataset_id: Some("ds123".into()),
            path: None,
            container: YtContainerAst::AllData {},
            derived_fields: vec![YtDerivedFieldSpec {
                ftype: "gas".into(),
                name: "evil".into(),
                formula: "__import__('os').system('id')".into(),
                units: "dimensionless".into(),
                aliases: BTreeMap::new(),
                sampling_type: "local".into(),
            }],
            plot: YtPlotSpec::default(),
        };
        assert!(validate_execute_request(&bad_df).is_err());

        // Bad comparison operator in cut_region
        let bad_cut = YtExecuteRequest {
            dataset_id: Some("ds123".into()),
            path: None,
            container: YtContainerAst::CutRegion {
                source: Box::new(YtContainerAst::AllData {}),
                combinator: "and".into(),
                conditions: vec![YtCutCondition {
                    field: ["gas".into(), "temperature".into()],
                    op: "in".into(),
                    value: 1e4,
                    units: "K".into(),
                }],
            },
            derived_fields: vec![],
            plot: YtPlotSpec::default(),
        };
        assert!(validate_execute_request(&bad_cut).is_err());

        // Valid complex boolean + cut_region + derived field passes
        let good = YtExecuteRequest {
            dataset_id: Some("ds123".into()),
            path: None,
            container: YtContainerAst::Boolean {
                op: "AND".into(),
                children: vec![
                    YtContainerAst::Sphere {
                        center: serde_json::json!("c"),
                        center_units: None,
                        radius: 100.0,
                        radius_units: "kpc".into(),
                    },
                    YtContainerAst::CutRegion {
                        source: Box::new(YtContainerAst::AllData {}),
                        combinator: "and".into(),
                        conditions: vec![YtCutCondition {
                            field: ["gas".into(), "temperature".into()],
                            op: ">".into(),
                            value: 1e4,
                            units: "K".into(),
                        }],
                    },
                ],
            },
            derived_fields: vec![YtDerivedFieldSpec {
                ftype: "gas".into(),
                name: "pressure_kb".into(),
                formula: "(rho / (0.6 * m_p)) * T".into(),
                units: "K/cm**3".into(),
                aliases: BTreeMap::from([
                    ("rho".into(), ["gas".into(), "density".into()]),
                    ("T".into(), ["gas".into(), "temperature".into()]),
                ]),
                sampling_type: "local".into(),
            }],
            plot: YtPlotSpec::default(),
        };
        assert!(validate_execute_request(&good).is_ok());
    }

    #[tokio::test]
    async fn api_yt_workbench_status_and_confinement_contracts() {
        let (tmp, state) = make_temp_state();
        let app = build_router(state);

        // 1. GET /api/yt-workbench/status
        let status_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/yt-workbench/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert!(val["supported_frontends"].as_array().unwrap().len() >= 8);
        assert_eq!(val["install_command"], "pip install yt unyt");

        // 2. POST /api/yt-workbench/load rejects path traversal
        let trav_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/yt-workbench/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "path": "../../../etc/passwd" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(trav_resp.status(), StatusCode::BAD_REQUEST);

        // 3. POST /api/yt-workbench/load rejects out-of-root path
        let oor_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/yt-workbench/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "path": "/etc/hosts" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(oor_resp.status(), StatusCode::BAD_REQUEST);

        // 4. POST /api/yt-workbench/execute rejects AST injection
        let inj_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/yt-workbench/execute")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "dataset_id": "ds1",
                            "container": { "kind": "all_data" },
                            "derived_fields": [{
                                "ftype": "gas",
                                "name": "bad",
                                "formula": "eval('1+1')",
                                "units": "dimensionless",
                                "aliases": {}
                            }],
                            "plot": { "mode": "slice", "field": ["gas", "density"] }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(inj_resp.status(), StatusCode::BAD_REQUEST);

        // 5. GET /api/yt-workbench/browse succeeds on allowed temp dir
        let browse_resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/yt-workbench/browse?path={}", tmp.display()))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(browse_resp.status(), StatusCode::OK);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn browse_and_hint_reject_symlinks_escaping_allowed_roots() {
        use std::os::unix::fs::symlink;

        let (allowed, state) = make_temp_state();
        let outside = std::env::temp_dir().join(format!(
            "cgs-yt-outside-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let ramses_out = outside.join("output_00001");
        std::fs::create_dir_all(&ramses_out).unwrap();
        std::fs::write(ramses_out.join("info_00001.txt"), b"ncpu = 1").unwrap();

        let escape_link = allowed.join("output_00001");
        symlink(&ramses_out, &escape_link).unwrap();

        let roots = vec![std::fs::canonicalize(&allowed).unwrap()];
        assert!(
            detect_yt_dataset_hint_confined(&escape_link, Some(&roots)).is_none(),
            "Symlink escaping allowed root must not return a dataset hint"
        );

        // Symlink to /etc (guaranteed outside allowed_data_roots) must be filtered out by /browse
        let sys_escape_link = allowed.join("etc_escape");
        symlink("/etc", &sys_escape_link).unwrap();

        let app = build_router(state);
        let resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/yt-workbench/browse?path={}", allowed.display()))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let entries = body["entries"].as_array().unwrap();
        assert!(
            !entries.iter().any(|e| e["name"] == "etc_escape"),
            "Escaping symlink must be filtered out of browse entries"
        );

        let _ = std::fs::remove_dir_all(&allowed);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[tokio::test]
    async fn browse_filters_non_scientific_files_and_keeps_datasets_and_dirs() {
        let (tmp, state) = make_temp_state();
        std::fs::create_dir_all(tmp.join("subdir")).unwrap();
        std::fs::write(tmp.join("snapshot_001.hdf5"), b"fake-hdf5").unwrap();
        std::fs::write(tmp.join("sedov_hdf5_plt_cnt_0001"), b"fake-flash").unwrap();
        std::fs::write(tmp.join("DD0001"), b"fake-enzo").unwrap();
        std::fs::write(tmp.join("spectrum.fits.gz"), b"fake-fits").unwrap();
        std::fs::write(tmp.join("secrets.pem"), b"PRIVATE KEY").unwrap();
        std::fs::write(tmp.join("id_rsa"), b"SSH KEY").unwrap();
        std::fs::write(tmp.join("notes.pdf"), b"%PDF").unwrap();

        let app = build_router(state);
        let resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/yt-workbench/browse?path={}", tmp.display()))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let names: Vec<&str> = body["entries"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|e| e["name"].as_str())
            .collect();

        assert!(names.contains(&"subdir"), "directories must be listed: {names:?}");
        assert!(names.contains(&"snapshot_001.hdf5"), "HDF5 must be listed: {names:?}");
        assert!(
            names.contains(&"sedov_hdf5_plt_cnt_0001"),
            "FLASH dataset must be listed: {names:?}"
        );
        assert!(names.contains(&"DD0001"), "Enzo entrypoint must be listed: {names:?}");
        assert!(names.contains(&"spectrum.fits.gz"), "FITS.gz must be listed: {names:?}");
        assert!(!names.contains(&"secrets.pem"), "non-scientific .pem must be filtered: {names:?}");
        assert!(!names.contains(&"id_rsa"), "extensionless non-dataset file must be filtered: {names:?}");
        assert!(!names.contains(&"notes.pdf"), "non-scientific .pdf must be filtered: {names:?}");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn validate_execute_request_enforces_center_units_aliases_and_plot_bounds() {
        let mut req = YtExecuteRequest {
            dataset_id: Some("ds-1".into()),
            path: None,
            container: YtContainerAst::Sphere {
                center: serde_json::json!("bad_center"),
                center_units: None,
                radius: 0.25,
                radius_units: "code_length".into(),
            },
            derived_fields: vec![],
            plot: YtPlotSpec::default(),
        };
        assert!(validate_execute_request(&req).is_err());

        req.container = YtContainerAst::Sphere {
            center: serde_json::json!([0.5, 0.5, 0.5]),
            center_units: Some("kpc".into()),
            radius: 0.25,
            radius_units: "kpc".into(),
        };
        assert!(validate_execute_request(&req).is_ok());

        // Bad alias identifier
        req.derived_fields = vec![YtDerivedFieldSpec {
            ftype: "gas".into(),
            name: "test_f".into(),
            formula: "1.0".into(),
            units: "dimensionless".into(),
            aliases: BTreeMap::from([("123bad".into(), ["gas".into(), "density".into()])]),
            sampling_type: "local".into(),
        }];
        assert!(validate_execute_request(&req).is_err());

        // Non-positive plot width
        req.derived_fields.clear();
        req.plot.width = Some(-10.0);
        assert!(validate_execute_request(&req).is_err());

        // Disallowed annotation
        req.plot.width = Some(50.0);
        req.plot.annotations = vec!["exec_shell".into()];
        assert!(validate_execute_request(&req).is_err());

        req.plot.annotations = vec!["grids".into(), "scale".into()];
        assert!(validate_execute_request(&req).is_ok());
    }

    #[tokio::test]
    async fn map_worker_response_maps_ok_and_error_codes_to_expected_http_statuses() {
        let ok_resp = map_worker_response(serde_json::json!({
            "ok": true,
            "result": { "dataset_id": "ds-ok" }
        }));
        assert_eq!(ok_resp.status(), StatusCode::OK);
        let ok_bytes = ok_resp.into_body().collect().await.unwrap().to_bytes();
        let ok_json: serde_json::Value = serde_json::from_slice(&ok_bytes).unwrap();
        assert_eq!(ok_json["dataset_id"], "ds-ok");

        let cases = [
            ("YT_NOT_INSTALLED", StatusCode::SERVICE_UNAVAILABLE),
            ("INVALID_FIELD", StatusCode::BAD_REQUEST),
            ("INVALID_CONTAINER", StatusCode::BAD_REQUEST),
            ("UNIT_ERROR", StatusCode::BAD_REQUEST),
            ("LOAD_FAILED", StatusCode::UNPROCESSABLE_ENTITY),
            ("PLOT_ERROR", StatusCode::UNPROCESSABLE_ENTITY),
            ("INTERNAL_ERROR", StatusCode::INTERNAL_SERVER_ERROR),
        ];
        for (code, expected_status) in cases {
            let resp = map_worker_response(serde_json::json!({
                "ok": false,
                "error": { "code": code, "message": format!("msg for {code}") }
            }));
            assert_eq!(resp.status(), expected_status, "code {code}");
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(body["code"], code);
            if code == "YT_NOT_INSTALLED" {
                assert_eq!(body["install_command"], "pip install yt unyt");
            }
        }
    }

    #[tokio::test]
    async fn worker_manager_ipc_calls_subprocess_and_recycles_when_python_changes() {
        let mgr = YtWorkerManager::new();
        let python = resolve_python_executable();
        let status_val = mgr
            .call((&python, None), "status", serde_json::json!({}), PROBE_TIMEOUT)
            .await
            .expect("worker status call should succeed over stdio IPC");
        assert_eq!(status_val["ok"], serde_json::json!(true));
        assert!(status_val["result"].is_object());

        let err_val = mgr
            .call(
                (&python, None),
                "unknown_op",
                serde_json::json!({}),
                PROBE_TIMEOUT,
            )
            .await
            .expect("worker unknown_op should return structured JSON error");
        assert_eq!(err_val["ok"], serde_json::json!(false));
        assert_eq!(err_val["error"]["code"], serde_json::json!("UNKNOWN_OP"));

        // Switching group recycles the persistent worker cleanly
        let status_iso = mgr
            .call((&python, Some("cgm")), "status", serde_json::json!({}), PROBE_TIMEOUT)
            .await
            .expect("worker call after recycling with group=Some(cgm) should succeed");
        assert_eq!(status_iso["ok"], serde_json::json!(true));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn status_handler_uses_managed_cgm_env_and_invalidates_cache_on_install() {
        use std::os::unix::fs::PermissionsExt;

        let (tmp, base_state) = make_temp_state();
        let envs_root = tmp.join("managed_envs");
        let state = base_state
            .with_envs_manager(crate::envs::EnvsManager::new(Some(envs_root.clone()), vec![]));
        let app = build_router(state.clone());

        // 1. Before cgm env is installed, env_group is None.
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/yt-workbench/status?refresh=1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);
        let b1 = r1.into_body().collect().await.unwrap().to_bytes();
        let s1: YtWorkbenchStatus = serde_json::from_slice(&b1).unwrap();
        assert_eq!(s1.env_group, None);

        // 2. Install a fake cgm env interpreter that reports managed yt + unyt versions.
        let env_name = "0123456789abcdef-fedcba9876543210";
        let py_path = crate::envs::venv_python(&envs_root.join("envs/cgm").join(env_name));
        std::fs::create_dir_all(py_path.parent().unwrap()).unwrap();
        std::fs::write(
            &py_path,
            "#!/bin/sh\necho '{\"python\":\"/managed/cgm/python\",\"yt\":\"4.3.1-managed\",\"unyt\":\"3.0.1-managed\"}'\n",
        )
        .unwrap();
        std::fs::set_permissions(&py_path, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(envs_root.join("envs/cgm/current"), env_name).unwrap();

        // 3. Call /api/yt-workbench/status WITHOUT refresh=1; cache must invalidate because
        //    the resolved (python, group) changed to (".../bin/python", Some("cgm")).
        let r2 = app
            .oneshot(
                Request::builder()
                    .uri("/api/yt-workbench/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::OK);
        let b2 = r2.into_body().collect().await.unwrap().to_bytes();
        let s2: YtWorkbenchStatus = serde_json::from_slice(&b2).unwrap();
        assert!(s2.yt_available);
        assert!(s2.unyt_available);
        assert_eq!(s2.yt_version.as_deref(), Some("4.3.1-managed"));
        assert_eq!(s2.unyt_version.as_deref(), Some("3.0.1-managed"));
        assert_eq!(s2.env_group.as_deref(), Some("cgm"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn worker_manager_respawns_when_interpreter_changes() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-yt-respawn-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let py_a = tmp.join("py_a.sh");
        let py_b = tmp.join("py_b.sh");
        std::fs::write(
            &py_a,
            "#!/bin/sh\nwhile read line; do echo '{\"ok\":true,\"result\":{\"interp\":\"A\"}}'; done\n",
        )
        .unwrap();
        std::fs::write(
            &py_b,
            "#!/bin/sh\nwhile read line; do echo '{\"ok\":true,\"result\":{\"interp\":\"B\"}}'; done\n",
        )
        .unwrap();
        std::fs::set_permissions(&py_a, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::set_permissions(&py_b, std::fs::Permissions::from_mode(0o755)).unwrap();

        let mgr = YtWorkerManager::new();
        let res_a = mgr
            .call(
                (py_a.to_str().unwrap(), None),
                "ping",
                serde_json::json!({}),
                Duration::from_secs(5),
            )
            .await
            .unwrap();
        assert_eq!(res_a["result"]["interp"], "A");

        let res_b = mgr
            .call(
                (py_b.to_str().unwrap(), Some("cgm")),
                "ping",
                serde_json::json!({}),
                Duration::from_secs(5),
            )
            .await
            .unwrap();
        assert_eq!(res_b["result"]["interp"], "B");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
