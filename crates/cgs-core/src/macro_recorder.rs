//! Wave 46A — ParaView-Style Python Pipeline Macro Recorder & One-Click Executable
//! Jupyter Notebook (`.ipynb`, nbformat 4.5) Compiler.
//!
//! 100% pure Rust, zero C dependencies:
//! 1. **Typed Deterministic Macro AST (`MacroPipeline`, `MacroStep`, `MacroStepKind`, `MacroParam`)**:
//!    Strongly typed observatory workflow representation with `.cgs-macro.json` schema versioning
//!    (`"1.0"`), canonical SHA-256 provenance fingerprinting, automatic parameter lifting
//!    (`object_id`, `sim`, `snapshot`, `subhalo_id`, `ion`, `impact_kpc`, `redshift`), and strict
//!    structural validation (bounded step count `<= 500`, safe Python identifier checks, zero raw
//!    code injection).
//! 2. **C5-Hardened Python Escaping (`py_string_literal`, `safe_py_ident`)**:
//!    Every user-controlled string (object names, paths, ion labels, custom descriptions) is emitted
//!    strictly through `py_string_literal`, escaping backslashes, quotes, newlines, carriage returns,
//!    tabs, and control characters so untrusted strings can never break out of a Python literal.
//! 3. **Pure-Rust Python (`.py`) & Jupyter Notebook (`.ipynb`, nbformat 4.5) Compilers**:
//!    Generates clean PEP 8 standalone scripts and schema-valid multi-cell Jupyter notebooks using
//!    `cgs_client.CgsClient`, `numpy`, and `matplotlib`, complete with provenance headers, lifted
//!    `PARAMS`, publication figure cells, and auto-generated BibTeX citations via
//!    [`crate::vo_interop::generate_citations`].
//! 4. **Multi-Object Batch Sweep Compiler (`compile_batch_plan`)**:
//!    Compiles parameterized batch sweeps across target `subhalo_ids` / `object_ids` / `snapshots`
//!    / `impact_kpc` values into both `.py` and `.ipynb` artifacts with CSV aggregation output.

use crate::{
    derived_cache::Sha256Hasher,
    vo_interop::{generate_citations, CitationContext, CitationsBundle},
    ENGINE_VERSION,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;

/// Current `.cgs-macro.json` bundle schema version.
pub const MACRO_SCHEMA_VERSION: &str = "1.0";
/// Maximum permitted steps in a single macro pipeline (DoS / memory bound).
pub const MAX_MACRO_STEPS: usize = 500;
/// Maximum permitted targets in a single batch sweep request.
pub const MAX_BATCH_TARGETS: usize = 1000;
/// Jupyter Notebook format major version.
pub const NBFORMAT_MAJOR: u32 = 4;
/// Jupyter Notebook format minor version.
pub const NBFORMAT_MINOR: u32 = 5;

/// Strictly sorted in ASCII lexicographical order for `O(log N)` `binary_search`.
const PYTHON_KEYWORDS: &[&str] = &[
    "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class",
    "continue", "def", "del", "elif", "else", "eval", "except", "exec", "finally", "for", "from",
    "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise",
    "return", "try", "while", "with", "yield",
];

#[inline]
fn is_py_keyword(s: &str) -> bool {
    PYTHON_KEYWORDS.binary_search(&s).is_ok()
}

// ============================================================================
// 1. C5-Hardened Python Literal & Identifier Escaping
// ============================================================================

#[inline]
fn write_py_string_literal(out: &mut String, s: &str) {
    out.reserve(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\'' => out.push_str("\\'"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\0' => out.push_str("\\x00"),
            c if c.is_control() || c == '\u{2028}' || c == '\u{2029}' => {
                let code = c as u32;
                if code <= 0xFF {
                    let _ = write!(out, "\\x{code:02x}");
                } else if code <= 0xFFFF {
                    let _ = write!(out, "\\u{code:04x}");
                } else {
                    let _ = write!(out, "\\U{code:08x}");
                }
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

/// Encode any Rust string as a safe single-line Python double-quoted string literal (`"..."`).
///
/// Escapes `\`, `"`, `'`, `\n`, `\r`, `\t`, NUL, all Unicode control characters, and Unicode
/// line/paragraph separators (`U+2028`, `U+2029`) so untrusted object names, file paths, or
/// descriptions can NEVER break out of a Python string literal or inject arbitrary statements.
pub fn py_string_literal(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    write_py_string_literal(&mut out, s);
    out
}

/// Convert an arbitrary string into a safe ASCII Python identifier (`[a-zA-Z_][a-zA-Z0-9_]*`).
///
/// Prevents code injection via parameter names, function names, or step keys. Collisions with
/// Python reserved keywords are suffixed with `_`.
pub fn safe_py_ident(s: &str) -> String {
    let mut stack = [0u8; 60];
    let mut len = 0usize;
    for ch in s.trim().chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            stack[len] = ch as u8;
            len += 1;
        } else if len == 0 || stack[len - 1] != b'_' {
            stack[len] = b'_';
            len += 1;
        }
        if len >= 60 {
            break;
        }
    }
    let mut start = 0usize;
    while start < len && stack[start] == b'_' {
        start += 1;
    }
    let mut end = len;
    while end > start && stack[end - 1] == b'_' {
        end -= 1;
    }
    if start == end {
        return "param".to_string();
    }
    let trimmed = std::str::from_utf8(&stack[start..end]).expect("ASCII identifier bytes");
    if trimmed.as_bytes()[0].is_ascii_digit() {
        let mut out = String::with_capacity(2 + trimmed.len());
        out.push_str("p_");
        out.push_str(trimmed);
        out
    } else if is_py_keyword(trimmed) {
        let mut out = String::with_capacity(trimmed.len() + 1);
        out.push_str(trimmed);
        out.push('_');
        out
    } else {
        trimmed.to_string()
    }
}

/// Returns `true` if `s` is strictly a valid, non-keyword ASCII Python identifier.
pub fn is_valid_py_ident(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.is_empty() || bytes.len() > 64 {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_alphabetic() || first == b'_') {
        return false;
    }
    if !bytes[1..]
        .iter()
        .all(|&b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return false;
    }
    !is_py_keyword(s)
}

#[inline]
fn write_py_float_literal(out: &mut String, v: f64) {
    if !v.is_finite() {
        if v.is_nan() {
            out.push_str("float(\"nan\")");
        } else if v.is_sign_positive() {
            out.push_str("float(\"inf\")");
        } else {
            out.push_str("float(\"-inf\")");
        }
        return;
    }
    let clean = if v == 0.0 { 0.0 } else { v };
    let start = out.len();
    let _ = write!(out, "{clean}");
    let has_dot_or_exp = out.as_bytes()[start..]
        .iter()
        .any(|&b| b == b'.' || b == b'e' || b == b'E');
    if !has_dot_or_exp {
        out.push_str(".0");
    }
}

/// Render an `f64` safely as a Python numeric expression (never emits bare `NaN` or `inf`).
pub fn py_float_literal(v: f64) -> String {
    let mut out = String::with_capacity(24);
    write_py_float_literal(&mut out, v);
    out
}

fn write_py_value_literal(out: &mut String, v: &Value) {
    match v {
        Value::Null => out.push_str("None"),
        Value::Bool(b) => out.push_str(if *b { "True" } else { "False" }),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                let _ = write!(out, "{i}");
            } else if let Some(u) = n.as_u64() {
                let _ = write!(out, "{u}");
            } else if let Some(f) = n.as_f64() {
                write_py_float_literal(out, f);
            } else {
                out.push_str("0.0");
            }
        }
        Value::String(s) => write_py_string_literal(out, s),
        Value::Array(arr) => {
            out.push('[');
            for (idx, item) in arr.iter().enumerate() {
                if idx > 0 {
                    out.push_str(", ");
                }
                write_py_value_literal(out, item);
            }
            out.push(']');
        }
        Value::Object(map) => {
            out.push('{');
            for (idx, (k, val)) in map.iter().enumerate() {
                if idx > 0 {
                    out.push_str(", ");
                }
                write_py_string_literal(out, k);
                out.push_str(": ");
                write_py_value_literal(out, val);
            }
            out.push('}');
        }
    }
}

/// Render a JSON primitive/array/object cleanly as a valid Python literal expression.
pub fn py_value_literal(v: &Value) -> String {
    let mut out = String::with_capacity(32);
    write_py_value_literal(&mut out, v);
    out
}

/// Escape text safely for single-line Python comments (`# ...`) by stripping line breaks.
fn py_comment_text(s: &str) -> String {
    let trimmed = s.trim();
    if !trimmed.chars().any(char::is_control) {
        return trimmed.to_string();
    }
    let mut out = String::with_capacity(trimmed.len());
    for c in trimmed.chars() {
        out.push(if c.is_control() { ' ' } else { c });
    }
    let end = out.trim_end().len();
    out.truncate(end);
    if out.starts_with(' ') {
        out.trim_start().to_string()
    } else {
        out
    }
}

/// Escape text safely for Markdown headings / inline text (neutralizing raw newlines).
fn md_inline_text(s: &str) -> String {
    py_comment_text(s).replace('`', "'")
}

// ============================================================================
// 2. Typed Deterministic Macro AST
// ============================================================================

fn default_true() -> bool {
    true
}

fn default_schema_version() -> String {
    MACRO_SCHEMA_VERSION.to_string()
}

fn default_cgs_version() -> String {
    ENGINE_VERSION.to_string()
}

fn default_server_url() -> String {
    "http://127.0.0.1:8795".to_string()
}

/// Primitive parameter type for lifted workflow variables.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MacroParamKind {
    String,
    Integer,
    Float,
    Boolean,
}

/// Automatically lifted or user-configured workflow parameter in `PARAMS`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MacroParam {
    pub name: String,
    pub label: String,
    pub kind: MacroParamKind,
    pub value: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(default)]
    pub description: String,
}

/// Strongly typed observatory action variants recorded by the ParaView-style macro tracer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum MacroStepKind {
    LoadSnapshot {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        path: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        object_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        scale: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        suite: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max_cells: Option<usize>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        redshift: Option<f64>,
    },
    FetchTngSubhalo {
        sim: String,
        snapshot: u32,
        subhalo_id: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cutout_fields: Option<Vec<String>>,
    },
    SetCamera {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        preset: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        projection: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        azimuth_deg: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        elevation_deg: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        distance_kpc: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        fov_deg: Option<f64>,
    },
    SetRendering {
        render_mode: String,
        field: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        colormap: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        density_gain: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        gamma: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cloudy_model: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        emission_line: Option<String>,
    },
    CastSightline {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        object_id: Option<String>,
        impact_kpc: f64,
        #[serde(default)]
        azimuth_deg: f64,
        #[serde(default = "default_inclination_deg")]
        inclination_deg: f64,
        #[serde(default = "default_ion")]
        ion: String,
        #[serde(default = "default_resolving_power")]
        resolving_power: f64,
        #[serde(default = "default_snr")]
        snr: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        redshift: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cloudy_model: Option<String>,
        /// Tabulated HST/COS LSF that replaced the Gaussian `resolving_power` for FUV lines.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        lsf: Option<crate::cos_lsf::CosLsf>,
        /// Turbulent broadening [km/s]; absent in a step recorded before it was stored.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        b_turb_kms: Option<f64>,
        /// Sightline estimator asked for; absent in a step recorded before it was stored.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        estimator: Option<crate::kernel_ray::RayEstimator>,
    },
    FitVoigtMultiplet {
        ion: String,
        #[serde(default = "default_voigt_components")]
        components: usize,
        #[serde(default = "default_v_min")]
        v_min_kms: f64,
        #[serde(default = "default_v_max")]
        v_max_kms: f64,
        #[serde(default = "default_resolving_power")]
        resolving_power: f64,
        #[serde(default = "default_snr")]
        snr: f64,
        #[serde(default = "default_true")]
        tied_kinematics: bool,
    },
    ComputeRadialProfiles {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        object_id: Option<String>,
        #[serde(default = "default_profile_bins")]
        n_bins: usize,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        r_min_kpc: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        r_max_kpc: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sector: Option<String>,
    },
    ComputeGalaxyProps {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        object_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        h2_model: Option<String>,
        #[serde(default = "default_true")]
        compute_ks: bool,
    },
    RunBayesianAbsorber {
        ion: String,
        #[serde(default = "default_log_n_prior")]
        log_n_prior: [f64; 2],
        #[serde(default = "default_log_t_prior")]
        log_t_prior: [f64; 2],
        #[serde(default = "default_n_walkers")]
        n_walkers: usize,
        #[serde(default = "default_n_steps")]
        n_steps: usize,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cloudy_model: Option<String>,
    },
    RunOutflowAnalysis {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        object_id: Option<String>,
        #[serde(default = "default_r_shell")]
        r_shell_kpc: f64,
        #[serde(default = "default_v_cut")]
        v_cut_kms: f64,
        #[serde(default = "default_outflow_phases")]
        phases: Vec<String>,
    },
    RunDmHaloFit {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        object_id: Option<String>,
        #[serde(default = "default_dm_model")]
        profile_model: String,
        #[serde(default = "default_dm_rmax")]
        r_max_kpc: f64,
    },
    RunIgmP1d {
        #[serde(default = "default_igm_z")]
        redshift: f64,
        #[serde(default = "default_igm_skewers")]
        n_skewers: usize,
        #[serde(default = "default_k_min")]
        k_min_s_km: f64,
        #[serde(default = "default_k_max")]
        k_max_s_km: f64,
    },
    RunMhdTopology {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        object_id: Option<String>,
        #[serde(default = "default_mhd_field")]
        field: String,
        #[serde(default = "default_mhd_grid")]
        grid_size: usize,
        #[serde(default = "default_true")]
        compute_rm: bool,
    },
    ExportFits {
        kind: String,
        output_path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        field: Option<String>,
    },
    ExportVotable {
        kind: String,
        output_path: String,
        #[serde(default)]
        broadcast_samp: bool,
    },
    GenerateBibtex {
        #[serde(default = "default_suite")]
        suite: String,
        #[serde(default = "default_scale")]
        scale: String,
        #[serde(default = "default_cloudy_model")]
        cloudy_model: String,
        #[serde(default)]
        active_overlays: Vec<String>,
    },
}

fn default_inclination_deg() -> f64 {
    64.0
}
fn default_ion() -> String {
    "OVI".to_string()
}
fn default_resolving_power() -> f64 {
    18_000.0
}
fn default_snr() -> f64 {
    25.0
}
fn default_voigt_components() -> usize {
    2
}
fn default_v_min() -> f64 {
    -350.0
}
fn default_v_max() -> f64 {
    350.0
}
fn default_profile_bins() -> usize {
    24
}
fn default_log_n_prior() -> [f64; 2] {
    [12.0, 16.5]
}
fn default_log_t_prior() -> [f64; 2] {
    [4.0, 6.2]
}
fn default_n_walkers() -> usize {
    32
}
fn default_n_steps() -> usize {
    1000
}
fn default_r_shell() -> f64 {
    25.0
}
fn default_v_cut() -> f64 {
    100.0
}
fn default_outflow_phases() -> Vec<String> {
    vec!["cold".into(), "warm".into(), "hot".into()]
}
fn default_dm_model() -> String {
    "NFW".to_string()
}
fn default_dm_rmax() -> f64 {
    150.0
}
fn default_igm_z() -> f64 {
    2.4
}
fn default_igm_skewers() -> usize {
    64
}
fn default_k_min() -> f64 {
    1e-3
}
fn default_k_max() -> f64 {
    5e-2
}
fn default_mhd_field() -> String {
    "bfield".to_string()
}
fn default_mhd_grid() -> usize {
    64
}
fn default_suite() -> String {
    "TNG50-1".to_string()
}
fn default_scale() -> String {
    "CGM".to_string()
}
fn default_cloudy_model() -> String {
    crate::ionization::IonizationModel::default().id().to_string()
}

impl MacroStepKind {
    /// Human-readable lab/module category name for provenance summaries & citations.
    pub fn lab_name(&self) -> &'static str {
        match self {
            Self::LoadSnapshot { .. } => "Snapshot Loader",
            Self::FetchTngSubhalo { .. } => "IllustrisTNG Web API",
            Self::SetCamera { .. } => "3D Viewport Camera",
            Self::SetRendering { .. } => "3D Volume Renderer",
            Self::CastSightline { .. } => "SALSA Sightline Raycaster",
            Self::FitVoigtMultiplet { .. } => "Voigt & AOD Fitting Lab",
            Self::ComputeRadialProfiles { .. } => "Radial Thermodynamic Profiles",
            Self::ComputeGalaxyProps { .. } => "Disk Kinematics & HI/H2 Lab",
            Self::RunBayesianAbsorber { .. } => "Bayesian CLOUDY Absorber Lab",
            Self::RunOutflowAnalysis { .. } => "Multiphase Galactic Outflows",
            Self::RunDmHaloFit { .. } => "Dark Matter Halo & RAR Lab",
            Self::RunIgmP1d { .. } => "IGM Ly-alpha P1D Lab",
            Self::RunMhdTopology { .. } => "MHD Topology & Faraday RM Lab",
            Self::ExportFits { .. } => "FITS Exporter",
            Self::ExportVotable { .. } => "Virtual Observatory VOTable 1.4",
            Self::GenerateBibtex { .. } => "Auto-BibTeX Citation Engine",
        }
    }

    /// Short machine tag matching the serde discriminator.
    pub fn kind_slug(&self) -> &'static str {
        match self {
            Self::LoadSnapshot { .. } => "load_snapshot",
            Self::FetchTngSubhalo { .. } => "fetch_tng_subhalo",
            Self::SetCamera { .. } => "set_camera",
            Self::SetRendering { .. } => "set_rendering",
            Self::CastSightline { .. } => "cast_sightline",
            Self::FitVoigtMultiplet { .. } => "fit_voigt_multiplet",
            Self::ComputeRadialProfiles { .. } => "compute_radial_profiles",
            Self::ComputeGalaxyProps { .. } => "compute_galaxy_props",
            Self::RunBayesianAbsorber { .. } => "run_bayesian_absorber",
            Self::RunOutflowAnalysis { .. } => "run_outflow_analysis",
            Self::RunDmHaloFit { .. } => "run_dm_halo_fit",
            Self::RunIgmP1d { .. } => "run_igm_p1d",
            Self::RunMhdTopology { .. } => "run_mhd_topology",
            Self::ExportFits { .. } => "export_fits",
            Self::ExportVotable { .. } => "export_votable",
            Self::GenerateBibtex { .. } => "generate_bibtex",
        }
    }
}

/// A single recorded action step in a [`MacroPipeline`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MacroStep {
    pub id: String,
    pub label: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timestamp_iso: Option<String>,
    pub kind: MacroStepKind,
}

/// Complete serializable `.cgs-macro.json` workflow document.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MacroPipeline {
    #[serde(default = "default_schema_version")]
    pub schema_version: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_cgs_version")]
    pub cgs_version: String,
    #[serde(default)]
    pub created_at_iso: String,
    #[serde(default = "default_server_url")]
    pub server_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_object_summary: Option<String>,
    #[serde(default)]
    pub params: Vec<MacroParam>,
    #[serde(default)]
    pub steps: Vec<MacroStep>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256_fingerprint: Option<String>,
}

/// Options controlling Python & Jupyter Notebook compilation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompileOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_url: Option<String>,
    #[serde(default = "default_true")]
    pub include_plots: bool,
    #[serde(default = "default_true")]
    pub include_citations: bool,
    #[serde(default = "default_true")]
    pub lift_params: bool,
}

impl Default for CompileOptions {
    fn default() -> Self {
        Self {
            server_url: None,
            include_plots: true,
            include_citations: true,
            lift_params: true,
        }
    }
}

/// Validation & parameter-lifting summary returned by `validate_pipeline`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MacroValidationReport {
    pub valid: bool,
    pub integrity_verified: bool,
    pub computed_sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub declared_sha256: Option<String>,
    pub total_step_count: usize,
    pub enabled_step_count: usize,
    pub lifted_params: Vec<MacroParam>,
    pub referenced_labs: Vec<String>,
    pub warnings: Vec<String>,
    pub errors: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub normalized_pipeline: Option<MacroPipeline>,
}

/// Result of compiling a [`MacroPipeline`] into a PEP 8 Python script.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompiledPython {
    pub filename: String,
    pub python_script: String,
    pub sha256_fingerprint: String,
    pub lifted_params: Vec<MacroParam>,
    pub referenced_labs: Vec<String>,
    pub line_count: usize,
    pub citations: CitationsBundle,
}

/// Structured preview representation of a single nbformat 4.5 notebook cell.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotebookCellPreview {
    pub id: String,
    pub cell_type: String,
    pub title: String,
    pub source_text: String,
}

/// Result of compiling a [`MacroPipeline`] into a strictly valid nbformat 4.5 `.ipynb` JSON document.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompiledNotebook {
    pub filename: String,
    pub nbformat: u32,
    pub nbformat_minor: u32,
    pub ipynb_json: String,
    pub sha256_fingerprint: String,
    pub cell_count: usize,
    pub cells: Vec<NotebookCellPreview>,
    pub lifted_params: Vec<MacroParam>,
    pub referenced_labs: Vec<String>,
    pub citations: CitationsBundle,
}

/// Request payload for compiling a multi-object batch sweep plan.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchSweepRequest {
    pub pipeline: MacroPipeline,
    /// Parameter key to sweep over (e.g. `"subhalo_id"`, `"object_id"`, `"snapshot"`, `"impact_kpc"`).
    #[serde(default = "default_sweep_param")]
    pub sweep_param: String,
    /// List of target values (integers, floats, or strings).
    pub targets: Vec<Value>,
    /// Output CSV filename written by the generated batch script/notebook.
    #[serde(default = "default_batch_csv")]
    pub output_csv: String,
    #[serde(default)]
    pub options: CompileOptions,
}

fn default_sweep_param() -> String {
    "subhalo_id".to_string()
}

fn default_batch_csv() -> String {
    "cgs_batch_summary.csv".to_string()
}

/// Result of compiling a multi-object batch sweep `.py` + `.ipynb`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchPlanResult {
    pub sweep_param: String,
    pub target_count: usize,
    pub output_csv: String,
    pub python_filename: String,
    pub ipynb_filename: String,
    pub python_script: String,
    pub ipynb_json: String,
    pub cells: Vec<NotebookCellPreview>,
    pub sha256_fingerprint: String,
}

// ============================================================================
// 3. Deterministic Fingerprinting, Parameter Lifting & Strict Validation
// ============================================================================

#[derive(Serialize)]
struct MacroPipelineFingerprintRef<'a> {
    schema_version: &'a str,
    title: &'a str,
    description: &'a str,
    cgs_version: &'a str,
    created_at_iso: &'a str,
    server_url: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    active_object_summary: &'a Option<String>,
    params: &'a [MacroParam],
    steps: &'a [MacroStep],
}

/// Compute a deterministic SHA-256 hex digest over the canonical `.cgs-macro.json` payload
/// (excluding the `sha256_fingerprint` field itself so exported bundles verify losslessly).
pub fn compute_pipeline_fingerprint(pipeline: &MacroPipeline) -> String {
    let view = MacroPipelineFingerprintRef {
        schema_version: &pipeline.schema_version,
        title: &pipeline.title,
        description: &pipeline.description,
        cgs_version: &pipeline.cgs_version,
        created_at_iso: &pipeline.created_at_iso,
        server_url: &pipeline.server_url,
        active_object_summary: &pipeline.active_object_summary,
        params: &pipeline.params,
        steps: &pipeline.steps,
    };
    let mut hasher = Sha256Hasher::new();
    let _ = serde_json::to_writer(&mut hasher, &view);
    hasher.finalize_hex()
}

/// Normalize a [`MacroPipeline`] by refreshing its lifted parameters (unless already present)
/// and stamping its canonical `sha256_fingerprint`.
pub fn stamp_pipeline(pipeline: &MacroPipeline) -> MacroPipeline {
    let mut out = pipeline.clone();
    if out.schema_version.trim().is_empty() {
        out.schema_version = MACRO_SCHEMA_VERSION.to_string();
    }
    if out.cgs_version.trim().is_empty() {
        out.cgs_version = ENGINE_VERSION.to_string();
    }
    if out.server_url.trim().is_empty() {
        out.server_url = default_server_url();
    }
    out.params = lift_parameters(&out);
    let fp = compute_pipeline_fingerprint(&out);
    out.sha256_fingerprint = Some(fp);
    out
}

/// Automatically lift recurring workflow parameters (`object_id`, `sim`, `snapshot`, `subhalo_id`,
/// `ion`, `impact_kpc`, `redshift`, `suite`, `cloudy_model`) from recorded steps, preserving any
/// user-edited values in `pipeline.params`.
pub fn lift_parameters(pipeline: &MacroPipeline) -> Vec<MacroParam> {
    let mut overrides: BTreeMap<String, MacroParam> = BTreeMap::new();
    for p in &pipeline.params {
        let key = safe_py_ident(&p.name);
        let mut normalized = p.clone();
        normalized.name = key.clone();
        overrides.insert(key, normalized);
    }

    let mut lifted: BTreeMap<String, MacroParam> = BTreeMap::new();
    let active_steps: Vec<&MacroStep> = {
        let enabled: Vec<&MacroStep> = pipeline.steps.iter().filter(|s| s.enabled).collect();
        if enabled.is_empty() {
            pipeline.steps.iter().collect()
        } else {
            enabled
        }
    };

    let mut insert_if_absent = |name: &str,
                                label: &str,
                                kind: MacroParamKind,
                                value: Value,
                                unit: Option<&str>,
                                description: &str| {
        if !lifted.contains_key(name) {
            lifted.insert(
                name.to_string(),
                MacroParam {
                    name: name.to_string(),
                    label: label.to_string(),
                    kind,
                    value,
                    unit: unit.map(str::to_string),
                    description: description.to_string(),
                },
            );
        }
    };

    for step in active_steps {
        match &step.kind {
            MacroStepKind::LoadSnapshot {
                object_id,
                suite,
                redshift,
                ..
            } => {
                if let Some(oid) = object_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    insert_if_absent(
                        "object_id",
                        "Catalog Object ID",
                        MacroParamKind::String,
                        Value::String(oid.to_string()),
                        None,
                        "Active HaloSight object identifier",
                    );
                }
                if let Some(st) = suite.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    insert_if_absent(
                        "sim",
                        "Simulation Suite",
                        MacroParamKind::String,
                        Value::String(st.to_string()),
                        None,
                        "Cosmological simulation suite (e.g. TNG50-1, FIRE-2, SIMBA)",
                    );
                }
                if let Some(z) = redshift.filter(|v| v.is_finite()) {
                    insert_if_absent(
                        "redshift",
                        "Redshift z",
                        MacroParamKind::Float,
                        json!(z),
                        None,
                        "Cosmological redshift of target snapshot",
                    );
                }
            }
            MacroStepKind::FetchTngSubhalo {
                sim,
                snapshot,
                subhalo_id,
                ..
            } => {
                if !sim.trim().is_empty() {
                    insert_if_absent(
                        "sim",
                        "Simulation Suite",
                        MacroParamKind::String,
                        Value::String(sim.trim().to_string()),
                        None,
                        "IllustrisTNG simulation identifier",
                    );
                }
                insert_if_absent(
                    "snapshot",
                    "Snapshot Number",
                    MacroParamKind::Integer,
                    json!(*snapshot),
                    None,
                    "Simulation snapshot epoch index",
                );
                insert_if_absent(
                    "subhalo_id",
                    "Subhalo ID",
                    MacroParamKind::Integer,
                    json!(*subhalo_id),
                    None,
                    "Subfind subhalo catalog identifier",
                );
            }
            MacroStepKind::SetRendering { cloudy_model, .. } => {
                if let Some(cm) = cloudy_model.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    insert_if_absent(
                        "cloudy_model",
                        "CLOUDY Table",
                        MacroParamKind::String,
                        Value::String(cm.to_string()),
                        None,
                        "CLOUDY photoionization / UVB model table",
                    );
                }
            }
            MacroStepKind::CastSightline {
                object_id,
                impact_kpc,
                ion,
                redshift,
                cloudy_model,
                ..
            } => {
                if let Some(oid) = object_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    insert_if_absent(
                        "object_id",
                        "Catalog Object ID",
                        MacroParamKind::String,
                        Value::String(oid.to_string()),
                        None,
                        "Active HaloSight object identifier",
                    );
                }
                if impact_kpc.is_finite() {
                    insert_if_absent(
                        "impact_kpc",
                        "Impact Parameter b",
                        MacroParamKind::Float,
                        json!(*impact_kpc),
                        Some("kpc"),
                        "Projected transverse sightline impact parameter",
                    );
                }
                if !ion.trim().is_empty() {
                    insert_if_absent(
                        "ion",
                        "Primary Ion",
                        MacroParamKind::String,
                        Value::String(ion.trim().to_string()),
                        None,
                        "Primary spectroscopic ion species",
                    );
                }
                if let Some(z) = redshift.filter(|v| v.is_finite()) {
                    insert_if_absent(
                        "redshift",
                        "Redshift z",
                        MacroParamKind::Float,
                        json!(z),
                        None,
                        "Cosmological redshift of target absorber",
                    );
                }
                if let Some(cm) = cloudy_model.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    insert_if_absent(
                        "cloudy_model",
                        "CLOUDY Table",
                        MacroParamKind::String,
                        Value::String(cm.to_string()),
                        None,
                        "CLOUDY photoionization / UVB model table",
                    );
                }
            }
            MacroStepKind::FitVoigtMultiplet { ion, .. } => {
                if !ion.trim().is_empty() {
                    insert_if_absent(
                        "ion",
                        "Primary Ion",
                        MacroParamKind::String,
                        Value::String(ion.trim().to_string()),
                        None,
                        "Primary spectroscopic ion species",
                    );
                }
            }
            MacroStepKind::ComputeRadialProfiles { object_id, .. }
            | MacroStepKind::ComputeGalaxyProps { object_id, .. }
            | MacroStepKind::RunOutflowAnalysis { object_id, .. }
            | MacroStepKind::RunDmHaloFit { object_id, .. }
            | MacroStepKind::RunMhdTopology { object_id, .. } => {
                if let Some(oid) = object_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    insert_if_absent(
                        "object_id",
                        "Catalog Object ID",
                        MacroParamKind::String,
                        Value::String(oid.to_string()),
                        None,
                        "Active HaloSight object identifier",
                    );
                }
            }
            MacroStepKind::RunBayesianAbsorber {
                ion, cloudy_model, ..
            } => {
                if !ion.trim().is_empty() {
                    insert_if_absent(
                        "ion",
                        "Primary Ion",
                        MacroParamKind::String,
                        Value::String(ion.trim().to_string()),
                        None,
                        "Primary spectroscopic ion species",
                    );
                }
                if let Some(cm) = cloudy_model.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    insert_if_absent(
                        "cloudy_model",
                        "CLOUDY Table",
                        MacroParamKind::String,
                        Value::String(cm.to_string()),
                        None,
                        "CLOUDY photoionization / UVB model table",
                    );
                }
            }
            MacroStepKind::RunIgmP1d { redshift, .. } => {
                if redshift.is_finite() {
                    insert_if_absent(
                        "redshift",
                        "Redshift z",
                        MacroParamKind::Float,
                        json!(*redshift),
                        None,
                        "Cosmological redshift of Ly-alpha forest skewer ensemble",
                    );
                }
            }
            MacroStepKind::GenerateBibtex {
                suite,
                cloudy_model,
                ..
            } => {
                if !suite.trim().is_empty() {
                    insert_if_absent(
                        "sim",
                        "Simulation Suite",
                        MacroParamKind::String,
                        Value::String(suite.trim().to_string()),
                        None,
                        "Cosmological simulation suite",
                    );
                }
                if !cloudy_model.trim().is_empty() {
                    insert_if_absent(
                        "cloudy_model",
                        "CLOUDY Table",
                        MacroParamKind::String,
                        Value::String(cloudy_model.trim().to_string()),
                        None,
                        "CLOUDY photoionization / UVB model table",
                    );
                }
            }
            MacroStepKind::SetCamera { .. }
            | MacroStepKind::ExportFits { .. }
            | MacroStepKind::ExportVotable { .. } => {}
        }
    }

    // Apply user overrides on top of auto-lifted parameters and keep any custom user params.
    for (k, v) in overrides {
        lifted.insert(k, v);
    }

    // Emit in canonical astrophysics workflow order first, then any extra keys alphabetically.
    const ORDER: &[&str] = &[
        "object_id",
        "sim",
        "snapshot",
        "subhalo_id",
        "redshift",
        "ion",
        "impact_kpc",
        "cloudy_model",
    ];
    let mut ordered = Vec::with_capacity(lifted.len());
    for &key in ORDER {
        if let Some(param) = lifted.remove(key) {
            ordered.push(param);
        }
    }
    for (_, param) in lifted {
        ordered.push(param);
    }
    ordered
}

fn validate_step_numbers(step: &MacroStep, errors: &mut Vec<String>) {
    let check_f = |name: &str, v: f64, errs: &mut Vec<String>| {
        if !v.is_finite() {
            errs.push(format!(
                "Step '{}' has non-finite numeric parameter '{name}'",
                step.id
            ));
        }
    };
    let check_opt_f = |name: &str, v: Option<f64>, errs: &mut Vec<String>| {
        if let Some(val) = v {
            check_f(name, val, errs);
        }
    };

    match &step.kind {
        MacroStepKind::LoadSnapshot { redshift, .. } => check_opt_f("redshift", *redshift, errors),
        MacroStepKind::SetCamera {
            azimuth_deg,
            elevation_deg,
            distance_kpc,
            fov_deg,
            ..
        } => {
            check_opt_f("azimuth_deg", *azimuth_deg, errors);
            check_opt_f("elevation_deg", *elevation_deg, errors);
            check_opt_f("distance_kpc", *distance_kpc, errors);
            check_opt_f("fov_deg", *fov_deg, errors);
        }
        MacroStepKind::SetRendering {
            density_gain,
            gamma,
            ..
        } => {
            check_opt_f("density_gain", *density_gain, errors);
            check_opt_f("gamma", *gamma, errors);
        }
        MacroStepKind::CastSightline {
            impact_kpc,
            azimuth_deg,
            inclination_deg,
            resolving_power,
            snr,
            redshift,
            b_turb_kms,
            ..
        } => {
            check_opt_f("b_turb_kms", *b_turb_kms, errors);
            check_f("impact_kpc", *impact_kpc, errors);
            check_f("azimuth_deg", *azimuth_deg, errors);
            check_f("inclination_deg", *inclination_deg, errors);
            check_f("resolving_power", *resolving_power, errors);
            check_f("snr", *snr, errors);
            check_opt_f("redshift", *redshift, errors);
        }
        MacroStepKind::FitVoigtMultiplet {
            v_min_kms,
            v_max_kms,
            resolving_power,
            snr,
            ..
        } => {
            check_f("v_min_kms", *v_min_kms, errors);
            check_f("v_max_kms", *v_max_kms, errors);
            check_f("resolving_power", *resolving_power, errors);
            check_f("snr", *snr, errors);
        }
        MacroStepKind::ComputeRadialProfiles {
            r_min_kpc,
            r_max_kpc,
            ..
        } => {
            check_opt_f("r_min_kpc", *r_min_kpc, errors);
            check_opt_f("r_max_kpc", *r_max_kpc, errors);
        }
        MacroStepKind::RunBayesianAbsorber {
            log_n_prior,
            log_t_prior,
            ..
        } => {
            check_f("log_n_prior[0]", log_n_prior[0], errors);
            check_f("log_n_prior[1]", log_n_prior[1], errors);
            check_f("log_t_prior[0]", log_t_prior[0], errors);
            check_f("log_t_prior[1]", log_t_prior[1], errors);
        }
        MacroStepKind::RunOutflowAnalysis {
            r_shell_kpc,
            v_cut_kms,
            ..
        } => {
            check_f("r_shell_kpc", *r_shell_kpc, errors);
            check_f("v_cut_kms", *v_cut_kms, errors);
        }
        MacroStepKind::RunDmHaloFit { r_max_kpc, .. } => {
            check_f("r_max_kpc", *r_max_kpc, errors);
        }
        MacroStepKind::RunIgmP1d {
            redshift,
            k_min_s_km,
            k_max_s_km,
            ..
        } => {
            check_f("redshift", *redshift, errors);
            check_f("k_min_s_km", *k_min_s_km, errors);
            check_f("k_max_s_km", *k_max_s_km, errors);
        }
        MacroStepKind::FetchTngSubhalo { .. }
        | MacroStepKind::ComputeGalaxyProps { .. }
        | MacroStepKind::RunMhdTopology { .. }
        | MacroStepKind::ExportFits { .. }
        | MacroStepKind::ExportVotable { .. }
        | MacroStepKind::GenerateBibtex { .. } => {}
    }
}

/// Strictly validate a [`MacroPipeline`] bundle, verify its SHA-256 fingerprint, lift parameters,
/// and collect referenced observatory labs.
pub fn validate_pipeline(pipeline: &MacroPipeline) -> MacroValidationReport {
    validate_pipeline_inner(pipeline, true)
}

fn validate_pipeline_inner(
    pipeline: &MacroPipeline,
    build_normalized: bool,
) -> MacroValidationReport {
    let mut errors = Vec::new();
    let mut warnings = Vec::new();

    if pipeline.schema_version.trim() != MACRO_SCHEMA_VERSION {
        errors.push(format!(
            "Unsupported macro schema_version '{}' (expected '{MACRO_SCHEMA_VERSION}')",
            pipeline.schema_version
        ));
    }
    if pipeline.title.trim().is_empty() {
        warnings.push("Pipeline title is empty; defaulting to 'HaloSight Pipeline'".into());
    }
    if pipeline.steps.len() > MAX_MACRO_STEPS {
        errors.push(format!(
            "Pipeline exceeds maximum allowed step count ({} > {MAX_MACRO_STEPS})",
            pipeline.steps.len()
        ));
    }

    let mut seen_param_names: BTreeSet<&str> = BTreeSet::new();
    for p in &pipeline.params {
        if !is_valid_py_ident(&p.name) {
            errors.push(format!(
                "Invalid Python identifier for parameter name '{}'",
                p.name
            ));
        }
        if !seen_param_names.insert(p.name.as_str()) {
            warnings.push(format!("Duplicate parameter '{}' collapsed", p.name));
        }
    }

    let mut seen_step_ids: BTreeSet<&str> = BTreeSet::new();
    let mut labs: BTreeSet<&'static str> = BTreeSet::new();
    let mut enabled_count = 0usize;
    for step in &pipeline.steps {
        if step.id.trim().is_empty() {
            errors.push("Macro step has an empty id".into());
        } else if !seen_step_ids.insert(step.id.as_str()) {
            warnings.push(format!("Duplicate step id '{}'", step.id));
        }
        if step.enabled {
            enabled_count += 1;
            labs.insert(step.kind.lab_name());
        }
        validate_step_numbers(step, &mut errors);
    }

    if pipeline.steps.is_empty() {
        warnings.push("Pipeline contains no recorded steps yet".into());
    } else if enabled_count == 0 {
        warnings.push("All pipeline steps are currently disabled".into());
    }

    let computed_sha256 = compute_pipeline_fingerprint(pipeline);
    let declared_sha256 = pipeline
        .sha256_fingerprint
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let integrity_verified = match declared_sha256.as_deref() {
        Some(decl) => decl.eq_ignore_ascii_case(&computed_sha256),
        None => true,
    };
    if !integrity_verified {
        warnings.push(
            "Declared sha256_fingerprint does not match current pipeline contents (pipeline was edited since export)"
                .into(),
        );
    }

    let lifted_params = lift_parameters(pipeline);
    let valid = errors.is_empty();
    let normalized_pipeline = if valid && build_normalized {
        let mut norm = pipeline.clone();
        if norm.title.trim().is_empty() {
            norm.title = "HaloSight Pipeline".to_string();
        }
        if norm.server_url.trim().is_empty() {
            norm.server_url = default_server_url();
        }
        norm.params = lifted_params.clone();
        norm.sha256_fingerprint = Some(compute_pipeline_fingerprint(&norm));
        Some(norm)
    } else {
        None
    };

    MacroValidationReport {
        valid,
        integrity_verified,
        computed_sha256,
        declared_sha256,
        total_step_count: pipeline.steps.len(),
        enabled_step_count: enabled_count,
        lifted_params,
        referenced_labs: labs.into_iter().map(str::to_string).collect(),
        warnings,
        errors,
        normalized_pipeline,
    }
}

// ============================================================================
// 4. Context-Aware Citations Bridge (reuses `crate::vo_interop::generate_citations`)
// ============================================================================

fn build_citation_context(pipeline: &MacroPipeline, lifted: &[MacroParam]) -> CitationContext {
    let mut suite = String::new();
    let mut scale = String::from("CGM");
    let mut cloudy_model = crate::ionization::IonizationModel::default().id().to_string();
    let mut redshift = 0.0_f64;
    let mut render_mode = String::from("volume");
    let mut active_modules: BTreeSet<String> = BTreeSet::new();
    let mut active_overlays: BTreeSet<String> = BTreeSet::new();
    let mut include_vo_interop = false;

    for p in lifted {
        match p.name.as_str() {
            "sim" => {
                if let Some(s) = p.value.as_str() {
                    suite = s.to_string();
                }
            }
            "cloudy_model" => {
                if let Some(s) = p.value.as_str() {
                    cloudy_model = s.to_string();
                }
            }
            "redshift" => {
                if let Some(z) = p.value.as_f64() {
                    redshift = z;
                }
            }
            _ => {}
        }
    }

    for step in pipeline.steps.iter().filter(|s| s.enabled) {
        match &step.kind {
            MacroStepKind::LoadSnapshot {
                scale: sc,
                suite: su,
                redshift: z,
                ..
            } => {
                if let Some(s) = sc.as_deref().filter(|v| !v.trim().is_empty()) {
                    scale = s.to_string();
                }
                if suite.is_empty() {
                    if let Some(s) = su.as_deref().filter(|v| !v.trim().is_empty()) {
                        suite = s.to_string();
                    }
                }
                if let Some(zv) = z.filter(|v| v.is_finite()) {
                    redshift = zv;
                }
            }
            MacroStepKind::FetchTngSubhalo { sim, .. } => {
                if suite.is_empty() {
                    suite = sim.clone();
                }
            }
            MacroStepKind::SetRendering {
                render_mode: rm,
                cloudy_model: cm,
                ..
            } => {
                render_mode = rm.clone();
                if let Some(c) = cm.as_deref().filter(|v| !v.trim().is_empty()) {
                    cloudy_model = c.to_string();
                }
            }
            MacroStepKind::CastSightline { .. } | MacroStepKind::FitVoigtMultiplet { .. } => {
                active_modules.insert("voigt".into());
            }
            MacroStepKind::ComputeGalaxyProps { .. } => {
                active_modules.insert("hih2".into());
            }
            MacroStepKind::ExportVotable { .. } => {
                include_vo_interop = true;
            }
            MacroStepKind::GenerateBibtex {
                suite: su,
                scale: sc,
                cloudy_model: cm,
                active_overlays: ovs,
            } => {
                if !su.trim().is_empty() {
                    suite = su.clone();
                }
                if !sc.trim().is_empty() {
                    scale = sc.clone();
                }
                if !cm.trim().is_empty() {
                    cloudy_model = cm.clone();
                }
                for ov in ovs {
                    active_overlays.insert(ov.clone());
                }
            }
            _ => {}
        }
    }

    if suite.is_empty() {
        suite = "TNG50-1".to_string();
    }

    CitationContext {
        suite,
        scale,
        galaxy_label: pipeline
            .active_object_summary
            .clone()
            .unwrap_or_else(|| pipeline.title.clone()),
        redshift,
        cloudy_model,
        render_mode,
        active_overlays: active_overlays.into_iter().collect(),
        active_modules: active_modules.into_iter().collect(),
        include_vo_interop,
    }
}

// ============================================================================
// 5. Per-Step Python Code Generator (100% Escaped, Parameter-Lifted)
// ============================================================================

fn param_expr_str(
    use_params: bool,
    param_keys: &BTreeSet<String>,
    key: &str,
    fallback: &str,
) -> String {
    if use_params && param_keys.contains(key) {
        format!("str(params[{}])", py_string_literal(key))
    } else {
        py_string_literal(fallback)
    }
}

fn param_expr_opt_str(
    use_params: bool,
    param_keys: &BTreeSet<String>,
    key: &str,
    fallback: Option<&str>,
) -> String {
    if use_params && param_keys.contains(key) {
        format!("params.get({})", py_string_literal(key))
    } else {
        match fallback {
            Some(s) => py_string_literal(s),
            None => "None".to_string(),
        }
    }
}

fn param_expr_float(
    use_params: bool,
    param_keys: &BTreeSet<String>,
    key: &str,
    fallback: f64,
) -> String {
    if use_params && param_keys.contains(key) {
        format!("float(params[{}])", py_string_literal(key))
    } else {
        py_float_literal(fallback)
    }
}

fn param_expr_int(
    use_params: bool,
    param_keys: &BTreeSet<String>,
    key: &str,
    fallback: u64,
) -> String {
    if use_params && param_keys.contains(key) {
        format!("int(params[{}])", py_string_literal(key))
    } else {
        fallback.to_string()
    }
}

fn emit_step_code(
    step_index: usize,
    step: &MacroStep,
    use_params: bool,
    param_keys: &BTreeSet<String>,
) -> String {
    let step_num = step_index + 1;
    let var = format!("step_{step_num}_{}", safe_py_ident(step.kind.kind_slug()));
    let comment = py_comment_text(&step.label);
    let mut lines: Vec<String> = vec![format!("# Step {step_num}: {comment}")];

    match &step.kind {
        MacroStepKind::LoadSnapshot {
            path,
            object_id,
            scale,
            suite,
            max_cells,
            redshift,
        } => {
            if let Some(p) = path.as_deref().filter(|s| !s.trim().is_empty()) {
                let mut args = vec![py_string_literal(p)];
                if let Some(mc) = max_cells {
                    args.push(format!("max_cells={mc}"));
                }
                lines.push(format!("{var} = client.load_snapshot({})", args.join(", ")));
            } else {
                let oid = param_expr_opt_str(use_params, param_keys, "object_id", object_id.as_deref());
                let sc = match scale.as_deref() {
                    Some(s) => py_string_literal(s),
                    None => py_string_literal("CGM"),
                };
                let su = param_expr_opt_str(use_params, param_keys, "sim", suite.as_deref());
                let z_expr = match redshift {
                    Some(z) => param_expr_float(use_params, param_keys, "redshift", *z),
                    None => "0.0".to_string(),
                };
                lines.push(format!(
                    "{var} = {{\"object_id\": {oid}, \"scale\": {sc}, \"suite\": {su}, \"redshift\": {z_expr}}}"
                ));
                lines.push(format!(
                    "catalog_meta = client.list_objects(scale={sc})"
                ));
            }
            lines.push(format!("results[{}] = {var}", py_string_literal(&step.id)));
        }
        MacroStepKind::FetchTngSubhalo {
            sim,
            snapshot,
            subhalo_id,
            cutout_fields,
        } => {
            let sim_e = param_expr_str(use_params, param_keys, "sim", sim);
            let snap_e = param_expr_int(use_params, param_keys, "snapshot", u64::from(*snapshot));
            let sub_e = param_expr_int(use_params, param_keys, "subhalo_id", *subhalo_id);
            let fields_e = match cutout_fields {
                Some(fs) if !fs.is_empty() => {
                    let quoted: Vec<String> = fs.iter().map(|f| py_string_literal(f)).collect();
                    format!("[{}]", quoted.join(", "))
                }
                _ => "[\"Coordinates\", \"Density\", \"InternalEnergy\", \"ElectronAbundance\", \"GFM_Metallicity\", \"Velocities\"]".to_string(),
            };
            lines.push(format!(
                "{var} = client._request_json(\n    \"POST\",\n    \"/api/tng/fetch-cutout\",\n    {{\n        \"sim\": {sim_e},\n        \"snapshot\": {snap_e},\n        \"subhalo_id\": {sub_e},\n        \"fields\": {fields_e},\n    }},\n)"
            ));
            lines.push(format!("results[{}] = {var}", py_string_literal(&step.id)));
        }
        MacroStepKind::SetCamera {
            preset,
            projection,
            azimuth_deg,
            elevation_deg,
            distance_kpc,
            fov_deg,
        } => {
            let mut kwargs: Vec<String> = Vec::new();
            if let Some(p) = preset.as_deref() {
                kwargs.push(format!("preset={}", py_string_literal(p)));
            }
            if let Some(proj) = projection.as_deref() {
                kwargs.push(format!("projection={}", py_string_literal(proj)));
            }
            if let Some(az) = azimuth_deg {
                kwargs.push(format!("azimuth={}", py_float_literal(*az)));
            }
            if let Some(el) = elevation_deg {
                kwargs.push(format!("elevation={}", py_float_literal(*el)));
            }
            if let Some(d) = distance_kpc {
                kwargs.push(format!("distance={}", py_float_literal(*d)));
            }
            if let Some(fov) = fov_deg {
                kwargs.push(format!("fov={}", py_float_literal(*fov)));
            }
            if kwargs.is_empty() {
                kwargs.push("preset=\"iso\"".to_string());
            }
            lines.push("try:".to_string());
            lines.push(format!(
                "    {var} = client.set_camera({})",
                kwargs.join(", ")
            ));
            lines.push("except Exception as exc:".to_string());
            lines.push(format!(
                "    {var} = {{\"status\": \"offline_camera_skipped\", \"detail\": str(exc)}}"
            ));
            lines.push(format!("results[{}] = {var}", py_string_literal(&step.id)));
        }
        MacroStepKind::SetRendering {
            render_mode,
            field,
            colormap,
            density_gain,
            gamma,
            cloudy_model,
            emission_line,
        } => {
            let cm = match colormap.as_deref() {
                Some(c) => py_string_literal(c),
                None => py_string_literal("inferno"),
            };
            let gain = py_float_literal(density_gain.unwrap_or(1.55));
            let gam = py_float_literal(gamma.unwrap_or(1.0));
            let cmod = param_expr_opt_str(
                use_params,
                param_keys,
                "cloudy_model",
                cloudy_model.as_deref(),
            );
            let eline = match emission_line.as_deref() {
                Some(e) => py_string_literal(e),
                None => "None".to_string(),
            };
            lines.push(format!(
                "{var} = {{\n    \"render_mode\": {},\n    \"field\": {},\n    \"colormap\": {cm},\n    \"density_gain\": {gain},\n    \"gamma\": {gam},\n    \"cloudy_model\": {cmod},\n    \"emission_line\": {eline},\n}}",
                py_string_literal(render_mode),
                py_string_literal(field)
            ));
            lines.push(format!("results[{}] = {var}", py_string_literal(&step.id)));
        }
        MacroStepKind::CastSightline {
            object_id,
            impact_kpc,
            azimuth_deg,
            inclination_deg,
            ion,
            resolving_power,
            snr,
            redshift,
            cloudy_model,
            lsf,
            b_turb_kms,
            estimator,
        } => {
            let est = estimator.map_or(String::new(), |e| format!("    estimator=\"{}\",\n", e.canonical_name()));
            let oid = param_expr_opt_str(use_params, param_keys, "object_id", object_id.as_deref());
            let b_e = param_expr_float(use_params, param_keys, "impact_kpc", *impact_kpc);
            let ion_e = param_expr_str(use_params, param_keys, "ion", ion);
            let z_e = match redshift {
                Some(z) => param_expr_float(use_params, param_keys, "redshift", *z),
                None if use_params && param_keys.contains("redshift") => {
                    "float(params[\"redshift\"])".to_string()
                }
                None => "0.0".to_string(),
            };
            let cmod = param_expr_opt_str(
                use_params,
                param_keys,
                "cloudy_model",
                cloudy_model.as_deref(),
            );
            lines.push(format!(
                "b_kpc = {b_e}\nphi_rad = np.deg2rad({})\ninc_rad = np.deg2rad({})",
                py_float_literal(*azimuth_deg),
                py_float_literal(*inclination_deg)
            ));
            lines.push(
                "origin_kpc = (-180.0 * np.sin(inc_rad), b_kpc * np.cos(phi_rad), b_kpc * np.sin(phi_rad))"
                    .to_string(),
            );
            lines.push(
                "direction = (float(np.sin(inc_rad)), 0.0, float(np.cos(inc_rad)))".to_string(),
            );
            let turb = b_turb_kms
                .map(|b| format!("\n    b_turb_kms={},", py_float_literal(b)))
                .unwrap_or_default();
            lines.push(format!(
                "{var} = client.cast_ray(\n    origin_kpc=origin_kpc,\n    direction=direction,\n    length_kpc=360.0,\n    object_id={oid},\n    redshift={z_e},\n    resolving_power={},\n    snr={},\n    model={cmod},{turb}\n{est})",
                py_float_literal(*resolving_power),
                py_float_literal(*snr)
            ));
            if let Some(l) = lsf {
                let name = serde_json::to_string(l).unwrap_or_default();
                lines.push(format!(
                    "# Recorded with the tabulated {name} LSF for FUV lines; cast_ray applies the Gaussian R."
                ));
            }
            lines.push(format!(
                "primary_ion = {ion_e}\nresults[{}] = {var}\nresults[\"latest_sightline\"] = {var}\nresults[\"primary_ion\"] = primary_ion",
                py_string_literal(&step.id)
            ));
        }
        MacroStepKind::FitVoigtMultiplet {
            ion,
            components,
            v_min_kms,
            v_max_kms,
            resolving_power,
            snr,
            tied_kinematics,
        } => {
            let ion_e = param_expr_str(use_params, param_keys, "ion", ion);
            let tied_py = if *tied_kinematics { "True" } else { "False" };
            lines.push(format!(
                "{var} = client._request_json(\n    \"POST\",\n    \"/api/voigt/fit\",\n    {{\n        \"ion\": {ion_e},\n        \"n_components\": {components},\n        \"v_min_kms\": {},\n        \"v_max_kms\": {},\n        \"resolving_power\": {},\n        \"snr\": {},\n        \"tied_kinematics\": {tied_py},\n    }},\n)",
                py_float_literal(*v_min_kms),
                py_float_literal(*v_max_kms),
                py_float_literal(*resolving_power),
                py_float_literal(*snr)
            ));
            lines.push(format!("results[{}] = {var}", py_string_literal(&step.id)));
        }
        MacroStepKind::ComputeRadialProfiles {
            object_id,
            n_bins,
            r_min_kpc,
            r_max_kpc,
            sector,
        } => {
            let oid = param_expr_opt_str(use_params, param_keys, "object_id", object_id.as_deref());
            let mut kwargs = vec![format!("object_id={oid}"), format!("n_bins={n_bins}")];
            if let Some(rmin) = r_min_kpc {
                kwargs.push(format!("r_min_kpc={}", py_float_literal(*rmin)));
            }
            if let Some(rmax) = r_max_kpc {
                kwargs.push(format!("r_max_kpc={}", py_float_literal(*rmax)));
            }
            if let Some(sec) = sector.as_deref() {
                lines.push(format!("# Angular sector selection: {}", py_comment_text(sec)));
            }
            lines.push(format!(
                "{var} = client.radial_profiles({})",
                kwargs.join(", ")
            ));
            lines.push(format!(
                "results[{}] = {var}\nresults[\"latest_profiles\"] = {var}",
                py_string_literal(&step.id)
            ));
        }
        MacroStepKind::ComputeGalaxyProps {
            object_id,
            h2_model,
            compute_ks,
        } => {
            let oid = param_expr_opt_str(use_params, param_keys, "object_id", object_id.as_deref());
            let h2 = py_string_literal(h2_model.as_deref().unwrap_or("BR06"));
            let ks = if *compute_ks { "True" } else { "False" };
            lines.push(format!(
                "{var} = {{\n    \"kinematics\": client._request_json(\"POST\", \"/api/analysis/galaxy-kinematics\", {{\"object_id\": {oid}}}),\n    \"hih2\": client._request_json(\"POST\", \"/api/analysis/hih2\", {{\"object_id\": {oid}, \"h2_model\": {h2}, \"compute_ks\": {ks}}}),\n}}"
            ));
            lines.push(format!("results[{}] = {var}", py_string_literal(&step.id)));
        }
        MacroStepKind::RunBayesianAbsorber {
            ion,
            log_n_prior,
            log_t_prior,
            n_walkers,
            n_steps,
            cloudy_model,
        } => {
            let ion_e = param_expr_str(use_params, param_keys, "ion", ion);
            let cmod = param_expr_opt_str(
                use_params,
                param_keys,
                "cloudy_model",
                cloudy_model.as_deref(),
            );
            lines.push(format!(
                "{var} = client._request_json(\n    \"POST\",\n    \"/api/bayesian/absorber\",\n    {{\n        \"ion\": {ion_e},\n        \"log_n_prior\": [{}, {}],\n        \"log_t_prior\": [{}, {}],\n        \"n_walkers\": {n_walkers},\n        \"n_steps\": {n_steps},\n        \"cloudy_model\": {cmod},\n    }},\n)",
                py_float_literal(log_n_prior[0]),
                py_float_literal(log_n_prior[1]),
                py_float_literal(log_t_prior[0]),
                py_float_literal(log_t_prior[1])
            ));
            lines.push(format!("results[{}] = {var}", py_string_literal(&step.id)));
        }
        MacroStepKind::RunOutflowAnalysis {
            object_id,
            r_shell_kpc,
            v_cut_kms,
            phases,
        } => {
            let oid = param_expr_opt_str(use_params, param_keys, "object_id", object_id.as_deref());
            let phase_list: Vec<String> = phases.iter().map(|p| py_string_literal(p)).collect();
            lines.push(format!(
                "{var} = client._request_json(\n    \"POST\",\n    \"/api/outflows/analyze\",\n    {{\n        \"object_id\": {oid},\n        \"r_shell_kpc\": {},\n        \"v_cut_kms\": {},\n        \"phases\": [{}],\n    }},\n)",
                py_float_literal(*r_shell_kpc),
                py_float_literal(*v_cut_kms),
                phase_list.join(", ")
            ));
            lines.push(format!("results[{}] = {var}", py_string_literal(&step.id)));
        }
        MacroStepKind::RunDmHaloFit {
            object_id,
            profile_model,
            r_max_kpc,
        } => {
            let oid = param_expr_opt_str(use_params, param_keys, "object_id", object_id.as_deref());
            lines.push(format!(
                "{var} = client._request_json(\n    \"POST\",\n    \"/api/dm-halo/fit\",\n    {{\n        \"object_id\": {oid},\n        \"profile_model\": {},\n        \"r_max_kpc\": {},\n    }},\n)",
                py_string_literal(profile_model),
                py_float_literal(*r_max_kpc)
            ));
            lines.push(format!("results[{}] = {var}", py_string_literal(&step.id)));
        }
        MacroStepKind::RunIgmP1d {
            redshift,
            n_skewers,
            k_min_s_km,
            k_max_s_km,
        } => {
            let z_e = param_expr_float(use_params, param_keys, "redshift", *redshift);
            lines.push(format!(
                "{var} = client._request_json(\n    \"POST\",\n    \"/api/igm/p1d\",\n    {{\n        \"redshift\": {z_e},\n        \"n_skewers\": {n_skewers},\n        \"k_min_s_km\": {},\n        \"k_max_s_km\": {},\n    }},\n)",
                py_float_literal(*k_min_s_km),
                py_float_literal(*k_max_s_km)
            ));
            lines.push(format!("results[{}] = {var}", py_string_literal(&step.id)));
        }
        MacroStepKind::RunMhdTopology {
            object_id,
            field,
            grid_size,
            compute_rm,
        } => {
            let oid = param_expr_opt_str(use_params, param_keys, "object_id", object_id.as_deref());
            let rm_py = if *compute_rm { "True" } else { "False" };
            lines.push(format!(
                "{var} = client._request_json(\n    \"POST\",\n    \"/api/mhd/topology\",\n    {{\n        \"object_id\": {oid},\n        \"field\": {},\n        \"grid_size\": {grid_size},\n        \"compute_rm\": {rm_py},\n    }},\n)",
                py_string_literal(field)
            ));
            lines.push(format!("results[{}] = {var}", py_string_literal(&step.id)));
        }
        MacroStepKind::ExportFits {
            kind,
            output_path,
            field,
        } => {
            let f_expr = match field.as_deref() {
                Some(f) => py_string_literal(f),
                None => "None".to_string(),
            };
            lines.push(format!(
                "{var}_payload = {{\"kind\": {}, \"field\": {f_expr}}}\n{var}_out = Path({})\n{var} = client._request_json(\"POST\", \"/api/projections/map\", {var}_payload)\n{var}_out.write_text(json.dumps({var}, indent=2), encoding=\"utf-8\")",
                py_string_literal(kind),
                py_string_literal(output_path)
            ));
            lines.push(format!("results[{}] = str({var}_out)", py_string_literal(&step.id)));
        }
        MacroStepKind::ExportVotable {
            kind,
            output_path,
            broadcast_samp,
        } => {
            lines.push(format!(
                "{var} = client._request_json(\n    \"POST\",\n    \"/api/vo/votable\",\n    {{\"kind\": {}, \"response_format\": \"json\"}},\n)\nPath({}).write_text({var}.get(\"xml\", \"\"), encoding=\"utf-8\")",
                py_string_literal(kind),
                py_string_literal(output_path)
            ));
            if *broadcast_samp {
                lines.push(format!(
                    "client._request_json(\"POST\", \"/api/vo/samp/broadcast\", {{\"mtype\": \"table.load.votable\", \"votable_kind\": {}}})",
                    py_string_literal(kind)
                ));
            }
            lines.push(format!("results[{}] = {var}", py_string_literal(&step.id)));
        }
        MacroStepKind::GenerateBibtex {
            suite,
            scale,
            cloudy_model,
            active_overlays,
        } => {
            let su = param_expr_str(use_params, param_keys, "sim", suite);
            let cm = param_expr_str(use_params, param_keys, "cloudy_model", cloudy_model);
            let ovs: Vec<String> = active_overlays.iter().map(|o| py_string_literal(o)).collect();
            lines.push(format!(
                "{var} = client._request_json(\n    \"POST\",\n    \"/api/vo/citations\",\n    {{\n        \"suite\": {su},\n        \"scale\": {},\n        \"cloudy_model\": {cm},\n        \"active_overlays\": [{}],\n    }},\n)",
                py_string_literal(scale),
                ovs.join(", ")
            ));
            lines.push(format!("results[{}] = {var}", py_string_literal(&step.id)));
        }
    }

    lines.join("\n")
}

fn format_params_dict(params: &[MacroParam]) -> String {
    if params.is_empty() {
        return "PARAMS: dict[str, object] = {}".to_string();
    }
    let mut out = String::with_capacity(64 + params.len() * 64);
    out.push_str("PARAMS: dict[str, object] = {\n");
    for p in params {
        out.push_str("    ");
        write_py_string_literal(&mut out, &safe_py_ident(&p.name));
        out.push_str(": ");
        write_py_value_literal(&mut out, &p.value);
        let desc = py_comment_text(&p.description);
        if desc.is_empty() {
            out.push_str(",\n");
        } else {
            out.push_str(",  # ");
            out.push_str(&desc);
            out.push('\n');
        }
    }
    out.push('}');
    out
}

fn sanitize_slug(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch.to_ascii_lowercase());
        } else if (ch.is_whitespace() || ch == '.' || ch == '/')
            && !out.ends_with('-')
            && !out.is_empty()
        {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "cgs-pipeline".to_string()
    } else {
        trimmed
    }
}

fn publication_plot_snippet() -> &'static str {
    r##"def plot_summary(results: dict[str, object], save_path: str = "cgs_pipeline_summary.pdf") -> None:
    """Render a publication-grade summary figure from recorded sightline and/or radial profiles."""
    fig, axes = plt.subplots(1, 2, figsize=(11.0, 4.2), dpi=160)

    sightline = results.get("latest_sightline")
    ax0 = axes[0]
    if isinstance(sightline, dict) and isinstance(sightline.get("spectra"), list) and sightline["spectra"]:
        target_ion = str(results.get("primary_ion", "OVI")).upper()
        chosen = next(
            (s for s in sightline["spectra"] if str(s.get("ion_id", "")).upper() == target_ion),
            sightline["spectra"][0],
        )
        vel = np.asarray(chosen.get("velocity_kms", []), dtype=float)
        flux = np.asarray(chosen.get("flux", []), dtype=float)
        if vel.size > 0 and vel.size == flux.size:
            ax0.step(vel, flux, where="mid", color="#2563eb", lw=1.4, label=chosen.get("label", target_ion))
            ax0.axhline(1.0, color="#64748b", ls="--", lw=0.8)
            ax0.set_ylim(-0.05, 1.15)
            ax0.legend(frameon=False, fontsize=9)
    ax0.set_xlabel("Velocity [km/s]")
    ax0.set_ylabel("Normalized Flux")
    ax0.set_title("Synthetic Absorption Profile")

    profiles = results.get("latest_profiles")
    ax1 = axes[1]
    if isinstance(profiles, dict) and isinstance(profiles.get("bins"), list) and profiles["bins"]:
        r_kpc = np.asarray([b.get("r_mid_kpc", np.nan) for b in profiles["bins"]], dtype=float)
        temp_k = np.asarray([b.get("t_median_k", np.nan) for b in profiles["bins"]], dtype=float)
        mask = np.isfinite(r_kpc) & np.isfinite(temp_k) & (temp_k > 0)
        if np.any(mask):
            ax1.loglog(r_kpc[mask], temp_k[mask], marker="o", ms=3.5, color="#d97706", lw=1.5)
    ax1.set_xlabel("Radius r [kpc]")
    ax1.set_ylabel("Gas Temperature T [K]")
    ax1.set_title("Radial Thermodynamic Profile")

    fig.tight_layout()
    fig.savefig(save_path, bbox_inches="tight")
    print(f"Saved publication figure -> {save_path}")"##
}

fn write_indented_block(out: &mut String, code: &str, spaces: usize) {
    const SPACES_32: &str = "                                ";
    for (idx, line) in code.lines().enumerate() {
        if idx > 0 {
            out.push('\n');
        }
        if !line.is_empty() {
            let mut rem = spaces;
            while rem > 0 {
                let chunk = rem.min(SPACES_32.len());
                out.push_str(&SPACES_32[..chunk]);
                rem -= chunk;
            }
            out.push_str(line);
        }
    }
}

// ============================================================================
// 6. Pure-Rust Python (.py) Compiler
// ============================================================================

/// Compile a [`MacroPipeline`] into a clean, PEP 8 standalone Python script using `cgs_client.CgsClient`.
pub fn compile_python(
    pipeline: &MacroPipeline,
    options: &CompileOptions,
) -> Result<CompiledPython, String> {
    let report = validate_pipeline_inner(pipeline, false);
    if !report.valid {
        return Err(report.errors.join("; "));
    }
    Ok(compile_python_validated(pipeline, options, report))
}

fn compile_python_validated(
    pipeline: &MacroPipeline,
    options: &CompileOptions,
    report: MacroValidationReport,
) -> CompiledPython {
    let lifted = if options.lift_params {
        report.lifted_params
    } else {
        Vec::new()
    };
    let param_keys: BTreeSet<String> = lifted.iter().map(|p| safe_py_ident(&p.name)).collect();
    let citations = generate_citations(&build_citation_context(pipeline, &lifted));

    let title_clean = if pipeline.title.trim().is_empty() {
        "HaloSight Pipeline"
    } else {
        pipeline.title.trim()
    };
    let server_url = options
        .server_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let s = pipeline.server_url.trim();
            if s.is_empty() {
                None
            } else {
                Some(s)
            }
        })
        .unwrap_or("http://127.0.0.1:8795");
    let created = if pipeline.created_at_iso.trim().is_empty() {
        "1970-01-01T00:00:00Z"
    } else {
        pipeline.created_at_iso.trim()
    };
    let obj_summary = pipeline
        .active_object_summary
        .as_deref()
        .unwrap_or("Active Observatory Session");

    let mut script = String::with_capacity(4096);
    script.push_str("#!/usr/bin/env python3\n");
    script.push_str("# ============================================================================\n");
    let _ = writeln!(
        script,
        "# HaloSight Reproducible Pipeline: {}",
        py_comment_text(title_clean)
    );
    let _ = writeln!(script, "# CGS Version:    {}", py_comment_text(&pipeline.cgs_version));
    let _ = writeln!(
        script,
        "# Schema Version: {}",
        py_comment_text(&pipeline.schema_version)
    );
    let _ = writeln!(script, "# Timestamp UTC:  {}", py_comment_text(created));
    let _ = writeln!(script, "# Active Object:  {}", py_comment_text(obj_summary));
    let _ = writeln!(script, "# SHA-256:        {}", report.computed_sha256);
    script.push_str("# ============================================================================\n");
    script.push_str("from __future__ import annotations\n\n");
    script.push_str("import json\n");
    script.push_str("from pathlib import Path\n\n");
    script.push_str("import matplotlib.pyplot as plt\n");
    script.push_str("import numpy as np\n");
    script.push_str("from cgs_client import CgsClient\n\n");
    script.push_str("CGS_SERVER_URL = ");
    write_py_string_literal(&mut script, server_url);
    script.push('\n');
    script.push_str("PIPELINE_SHA256 = ");
    write_py_string_literal(&mut script, &report.computed_sha256);
    script.push_str("\n\n");
    script.push_str(&format_params_dict(&lifted));
    script.push_str("\n\n");

    script.push_str("def run_pipeline(params: dict[str, object] | None = None) -> dict[str, object]:\n");
    script.push_str("    \"\"\"Execute every enabled macro step reproducibly against cgs-server.\"\"\"\n");
    script.push_str("    params = {**PARAMS, **(params or {})}\n");
    script.push_str("    results: dict[str, object] = {\"provenance_sha256\": PIPELINE_SHA256}\n");
    script.push_str("    with CgsClient(CGS_SERVER_URL) as client:\n");
    script.push_str("        health = client.health()\n");
    script.push_str("        print(\"Connected to HaloSight:\", health.get(\"version\", \"unknown\"))\n");

    let mut any_enabled = false;
    let mut step_idx = 0usize;
    for step in &pipeline.steps {
        if !step.enabled {
            continue;
        }
        any_enabled = true;
        script.push('\n');
        let block = emit_step_code(step_idx, step, options.lift_params, &param_keys);
        write_indented_block(&mut script, &block, 8);
        script.push('\n');
        step_idx += 1;
    }
    if !any_enabled {
        script.push_str("        # No enabled steps in this pipeline.\n");
    }
    script.push_str("\n    return results\n");

    if options.include_plots {
        script.push_str("\n\n");
        script.push_str(publication_plot_snippet());
        script.push('\n');
    }

    if options.include_citations {
        script.push_str("\n\nBIBTEX_CITATIONS = (\n");
        for line in citations.bibtex.lines() {
            script.push_str("    ");
            write_py_string_literal(&mut script, line);
            // Replace closing quote with `\n"` so literal equals `py_string_literal(&format!("{line}\n"))`
            script.pop();
            script.push_str("\\n\"\n");
        }
        script.push_str(")\n");
    }

    script.push_str("\n\nif __name__ == \"__main__\":\n");
    script.push_str("    pipeline_results = run_pipeline(PARAMS)\n");
    if options.include_plots {
        script.push_str("    plot_summary(pipeline_results)\n");
    }
    script.push_str("    print(f\"Completed {len(pipeline_results)} result records.\")\n");

    let line_count = script.lines().count();
    let slug = sanitize_slug(title_clean);
    CompiledPython {
        filename: format!("{slug}.py"),
        python_script: script,
        sha256_fingerprint: report.computed_sha256,
        lifted_params: lifted,
        referenced_labs: report.referenced_labs,
        line_count,
        citations,
    }
}

// ============================================================================
// 7. Pure-Rust Jupyter Notebook (.ipynb nbformat 4.5) Compiler
// ============================================================================

/// Split text into Jupyter nbformat `source` line array (every line except the last ends with `\n`).
fn to_nb_source_lines(text: &str) -> Vec<String> {
    if text.is_empty() {
        return Vec::new();
    }
    let line_count = text.bytes().filter(|&b| b == b'\n').count() + 1;
    let mut out = Vec::with_capacity(line_count);
    let mut iter = text.split('\n').peekable();
    while let Some(line) = iter.next() {
        if iter.peek().is_some() {
            let mut s = String::with_capacity(line.len() + 1);
            s.push_str(line);
            s.push('\n');
            out.push(s);
        } else {
            out.push(line.to_string());
        }
    }
    out
}

fn make_markdown_cell(id: &str, text: &str) -> Value {
    json!({
        "cell_type": "markdown",
        "id": id,
        "metadata": {},
        "source": to_nb_source_lines(text),
    })
}

fn make_code_cell(id: &str, code: &str) -> Value {
    json!({
        "cell_type": "code",
        "id": id,
        "execution_count": Value::Null,
        "metadata": {},
        "outputs": [],
        "source": to_nb_source_lines(code),
    })
}

fn build_nb_document(
    cells_json: Vec<Value>,
    title: &str,
    cgs_version: &str,
    sha256: &str,
) -> Value {
    let mut meta = Map::new();
    meta.insert(
        "kernelspec".into(),
        json!({
            "display_name": "Python 3 (ipykernel)",
            "language": "python",
            "name": "python3"
        }),
    );
    meta.insert(
        "language_info".into(),
        json!({
            "codemirror_mode": { "name": "ipython", "version": 3 },
            "file_extension": ".py",
            "mimetype": "text/x-python",
            "name": "python",
            "nbconvert_exporter": "python",
            "pygments_lexer": "ipython3",
            "version": "3.11"
        }),
    );
    meta.insert(
        "cgs_provenance".into(),
        json!({
            "title": title,
            "schema_version": MACRO_SCHEMA_VERSION,
            "cgs_version": cgs_version,
            "sha256_fingerprint": sha256
        }),
    );

    json!({
        "nbformat": NBFORMAT_MAJOR,
        "nbformat_minor": NBFORMAT_MINOR,
        "metadata": Value::Object(meta),
        "cells": cells_json
    })
}

/// Compile a [`MacroPipeline`] into a strictly valid Jupyter Notebook (`.ipynb`, nbformat 4.5).
pub fn compile_ipynb(
    pipeline: &MacroPipeline,
    options: &CompileOptions,
) -> Result<CompiledNotebook, String> {
    let report = validate_pipeline_inner(pipeline, false);
    if !report.valid {
        return Err(report.errors.join("; "));
    }

    let lifted = if options.lift_params {
        report.lifted_params
    } else {
        Vec::new()
    };
    let param_keys: BTreeSet<String> = lifted.iter().map(|p| safe_py_ident(&p.name)).collect();
    let citations = generate_citations(&build_citation_context(pipeline, &lifted));

    let title_clean = if pipeline.title.trim().is_empty() {
        "HaloSight Pipeline"
    } else {
        pipeline.title.trim()
    };
    let server_url = options
        .server_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let s = pipeline.server_url.trim();
            if s.is_empty() {
                None
            } else {
                Some(s)
            }
        })
        .unwrap_or("http://127.0.0.1:8795");
    let created = if pipeline.created_at_iso.trim().is_empty() {
        "1970-01-01T00:00:00Z"
    } else {
        pipeline.created_at_iso.trim()
    };
    let obj_summary = pipeline
        .active_object_summary
        .as_deref()
        .unwrap_or("Active Observatory Session");

    let cell_cap = 3
        + 2 * report.enabled_step_count
        + 2 * usize::from(options.include_plots)
        + usize::from(options.include_citations);
    let mut cells_json: Vec<Value> = Vec::with_capacity(cell_cap);
    let mut previews: Vec<NotebookCellPreview> = Vec::with_capacity(cell_cap);

    // Cell 1 (Markdown): Title, timestamp, CGS version, SHA-256 provenance, active object summary
    let header_md = format!(
        "# {}\n\n\
        Reproducible astrophysics notebook compiled by **HaloSight v{}**.\n\n\
        | Provenance Field | Value |\n\
        | --- | --- |\n\
        | **Active Object** | {} |\n\
        | **Timestamp (UTC)** | `{}` |\n\
        | **Schema Version** | `{}` |\n\
        | **SHA-256 Fingerprint** | `{}` |\n\
        | **Enabled Steps** | {} |",
        md_inline_text(title_clean),
        md_inline_text(&pipeline.cgs_version),
        md_inline_text(obj_summary),
        md_inline_text(created),
        MACRO_SCHEMA_VERSION,
        report.computed_sha256,
        report.enabled_step_count,
    );
    cells_json.push(make_markdown_cell("cgs-cell-01-header", &header_md));
    previews.push(NotebookCellPreview {
        id: "cgs-cell-01-header".into(),
        cell_type: "markdown".into(),
        title: "Provenance & Session Header".into(),
        source_text: header_md,
    });

    // Cell 2 (Code): Imports + lifted PARAMS dict
    let imports_code = format!(
        "from __future__ import annotations\n\n\
        import json\n\
        from pathlib import Path\n\n\
        import matplotlib.pyplot as plt\n\
        import numpy as np\n\
        from cgs_client import CgsClient\n\n\
        CGS_SERVER_URL = {}\n\
        PIPELINE_SHA256 = {}\n\n\
        {}\n\
        params = dict(PARAMS)\n\
        results: dict[str, object] = {{\"provenance_sha256\": PIPELINE_SHA256}}",
        py_string_literal(server_url),
        py_string_literal(&report.computed_sha256),
        format_params_dict(&lifted),
    );
    cells_json.push(make_code_cell("cgs-cell-02-imports", &imports_code));
    previews.push(NotebookCellPreview {
        id: "cgs-cell-02-imports".into(),
        cell_type: "code".into(),
        title: "Imports & Lifted PARAMS".into(),
        source_text: imports_code,
    });

    // Cell 3 (Code): CgsClient connection & health check
    let connect_code = "client = CgsClient(CGS_SERVER_URL)\n\
        health = client.health()\n\
        print(f\"Connected to HaloSight v{health.get('version', 'unknown')} at {CGS_SERVER_URL}\")\n\
        health"
        .to_string();
    cells_json.push(make_code_cell("cgs-cell-03-connect", &connect_code));
    previews.push(NotebookCellPreview {
        id: "cgs-cell-03-connect".into(),
        cell_type: "code".into(),
        title: "CgsClient Connection & Health Check".into(),
        source_text: connect_code,
    });

    // Cells 4..N: One documented markdown + code pair per enabled MacroStep
    let enabled_steps: Vec<&MacroStep> = pipeline.steps.iter().filter(|s| s.enabled).collect();
    for (idx, step) in enabled_steps.iter().enumerate() {
        let num = idx + 1;
        let md_id = format!("cgs-step-{num:02}-md");
        let code_id = format!("cgs-step-{num:02}-code");
        let step_md = format!(
            "### Step {num}: {}\n\nLab: **{}** (`{}`)",
            md_inline_text(&step.label),
            step.kind.lab_name(),
            step.kind.kind_slug()
        );
        let step_code = emit_step_code(idx, step, options.lift_params, &param_keys);

        cells_json.push(make_markdown_cell(&md_id, &step_md));
        previews.push(NotebookCellPreview {
            id: md_id,
            cell_type: "markdown".into(),
            title: format!("Step {num} Note: {}", md_inline_text(&step.label)),
            source_text: step_md,
        });

        cells_json.push(make_code_cell(&code_id, &step_code));
        previews.push(NotebookCellPreview {
            id: code_id,
            cell_type: "code".into(),
            title: format!("Step {num}: {}", step.kind.lab_name()),
            source_text: step_code,
        });
    }

    // Final publication figure cells
    if options.include_plots {
        let plot_md = "## Publication Summary Figure\n\nGenerate multi-panel absorption spectrum and radial thermodynamic diagnostics."
            .to_string();
        cells_json.push(make_markdown_cell("cgs-cell-plot-md", &plot_md));
        previews.push(NotebookCellPreview {
            id: "cgs-cell-plot-md".into(),
            cell_type: "markdown".into(),
            title: "Publication Figure Note".into(),
            source_text: plot_md,
        });

        let plot_code = format!(
            "{}\n\nplot_summary(results)\nplt.show()",
            publication_plot_snippet()
        );
        cells_json.push(make_code_cell("cgs-cell-plot-code", &plot_code));
        previews.push(NotebookCellPreview {
            id: "cgs-cell-plot-code".into(),
            cell_type: "code".into(),
            title: "Publication Matplotlib Figure".into(),
            source_text: plot_code,
        });
    }

    // Final BibTeX citation Markdown cell
    if options.include_citations {
        let bib_md = format!(
            "## References & Auto-Generated BibTeX\n\n\
            {}\n\n\
            ```bibtex\n{}\n```",
            citations.methods_latex.trim(),
            citations.bibtex.trim()
        );
        cells_json.push(make_markdown_cell("cgs-cell-citations", &bib_md));
        previews.push(NotebookCellPreview {
            id: "cgs-cell-citations".into(),
            cell_type: "markdown".into(),
            title: "Auto-Generated BibTeX Citations".into(),
            source_text: bib_md,
        });
    }

    let doc = build_nb_document(
        cells_json,
        title_clean,
        &pipeline.cgs_version,
        &report.computed_sha256,
    );
    let ipynb_json = serde_json::to_string_pretty(&doc)
        .map_err(|e| format!("Failed to serialize nbformat 4.5 JSON: {e}"))?;
    let slug = sanitize_slug(title_clean);

    Ok(CompiledNotebook {
        filename: format!("{slug}.ipynb"),
        nbformat: NBFORMAT_MAJOR,
        nbformat_minor: NBFORMAT_MINOR,
        ipynb_json,
        sha256_fingerprint: report.computed_sha256,
        cell_count: previews.len(),
        cells: previews,
        lifted_params: lifted,
        referenced_labs: report.referenced_labs,
        citations,
    })
}

// ============================================================================
// 8. Multi-Object Batch Sweep Compiler (.py + .ipynb)
// ============================================================================

/// Compile a multi-object batch sweep Python script and nbformat 4.5 Jupyter Notebook
/// iterating cleanly over `req.targets` with CSV aggregation output.
pub fn compile_batch_plan(req: &BatchSweepRequest) -> Result<BatchPlanResult, String> {
    let report = validate_pipeline_inner(&req.pipeline, false);
    if !report.valid {
        return Err(report.errors.join("; "));
    }
    if req.targets.is_empty() {
        return Err("Batch sweep requires at least one target value".to_string());
    }
    if req.targets.len() > MAX_BATCH_TARGETS {
        return Err(format!(
            "Batch sweep target list exceeds maximum ({} > {MAX_BATCH_TARGETS})",
            req.targets.len()
        ));
    }

    let sweep_key = safe_py_ident(&req.sweep_param);
    if !is_valid_py_ident(&sweep_key) {
        return Err(format!("Invalid sweep parameter '{}'", req.sweep_param));
    }
    let output_csv = if req.output_csv.trim().is_empty() {
        default_batch_csv()
    } else {
        req.output_csv.trim().to_string()
    };

    let compiled_py = compile_python_validated(&req.pipeline, &req.options, report);
    let mut targets_list_literal = String::with_capacity(2 + req.targets.len() * 12);
    targets_list_literal.push('[');
    for (idx, t) in req.targets.iter().enumerate() {
        if idx > 0 {
            targets_list_literal.push_str(", ");
        }
        write_py_value_literal(&mut targets_list_literal, t);
    }
    targets_list_literal.push(']');
    let title_clean = if req.pipeline.title.trim().is_empty() {
        "HaloSight Batch Sweep"
    } else {
        req.pipeline.title.trim()
    };

    let mut batch_py = String::with_capacity(compiled_py.python_script.len() + 2048);
    // Strip the standalone __main__ block from the single-object script so we can append a clean batch runner.
    let base_body = compiled_py
        .python_script
        .split("\n\nif __name__ == \"__main__\":")
        .next()
        .unwrap_or(&compiled_py.python_script);
    batch_py.push_str(base_body);
    batch_py.push_str("\n\nimport csv\n\n");
    batch_py.push_str(&format!(
        "BATCH_SWEEP_PARAM = {}\n",
        py_string_literal(&sweep_key)
    ));
    batch_py.push_str(&format!("BATCH_TARGETS = {targets_list_literal}\n"));
    batch_py.push_str(&format!(
        "BATCH_OUTPUT_CSV = {}\n\n",
        py_string_literal(&output_csv)
    ));

    let batch_fn = r#"def run_batch_sweep(
    targets: list[object] = BATCH_TARGETS,
    output_csv: str = BATCH_OUTPUT_CSV,
) -> list[dict[str, object]]:
    """Run the parameterized HaloSight pipeline across every target and write a CSV summary."""
    rows: list[dict[str, object]] = []
    for target in targets:
        override = {**PARAMS, BATCH_SWEEP_PARAM: target}
        try:
            res = run_pipeline(override)
            sight = res.get("latest_sightline")
            primary_ion = str(res.get("primary_ion", override.get("ion", "OVI"))).upper()
            log_n = None
            ew_ma = None
            if isinstance(sight, dict) and isinstance(sight.get("spectra"), list):
                match = next(
                    (s for s in sight["spectra"] if str(s.get("ion_id", "")).upper() == primary_ion),
                    sight["spectra"][0] if sight["spectra"] else None,
                )
                if isinstance(match, dict):
                    log_n = match.get("log_n_total")
                    ew_ma = match.get("ew_ma")
            rows.append(
                {
                    BATCH_SWEEP_PARAM: target,
                    "status": "ok",
                    "primary_ion": primary_ion,
                    "log_n_cm2": log_n,
                    "ew_ma": ew_ma,
                    "n_records": len(res),
                }
            )
        except Exception as exc:
            rows.append(
                {
                    BATCH_SWEEP_PARAM: target,
                    "status": f"error: {exc}",
                    "primary_ion": override.get("ion", ""),
                    "log_n_cm2": None,
                    "ew_ma": None,
                    "n_records": 0,
                }
            )

    fieldnames = [BATCH_SWEEP_PARAM, "status", "primary_ion", "log_n_cm2", "ew_ma", "n_records"]
    out_path = Path(output_csv)
    with out_path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)
    print(f"Wrote {len(rows)} batch sweep rows -> {out_path}")
    return rows


if __name__ == "__main__":
    summary_rows = run_batch_sweep()
    print(f"Batch sweep finished across {len(summary_rows)} targets.")
"#;
    batch_py.push_str(batch_fn);

    // Build matching nbformat 4.5 Batch Sweep Jupyter Notebook
    let mut nb_cells: Vec<Value> = Vec::new();
    let mut previews: Vec<NotebookCellPreview> = Vec::new();

    let header_md = format!(
        "# Batch Sweep: {}\n\n\
        Sweeping parameter `{}` across **{} targets** with CSV aggregation to `{}`.\n\n\
        - **SHA-256 Provenance**: `{}`\n\
        - **CGS Version**: `{}`",
        md_inline_text(title_clean),
        sweep_key,
        req.targets.len(),
        md_inline_text(&output_csv),
        compiled_py.sha256_fingerprint,
        md_inline_text(&req.pipeline.cgs_version),
    );
    nb_cells.push(make_markdown_cell("cgs-batch-01-header", &header_md));
    previews.push(NotebookCellPreview {
        id: "cgs-batch-01-header".into(),
        cell_type: "markdown".into(),
        title: "Batch Sweep Provenance".into(),
        source_text: header_md,
    });

    let cfg_code = format!(
        "import csv\nfrom pathlib import Path\n\n\
        BATCH_SWEEP_PARAM = {}\n\
        BATCH_TARGETS = {targets_list_literal}\n\
        BATCH_OUTPUT_CSV = {}\n\
        print(f\"Configured sweep over {{len(BATCH_TARGETS)}} targets for {{BATCH_SWEEP_PARAM}}\")",
        py_string_literal(&sweep_key),
        py_string_literal(&output_csv),
    );
    nb_cells.push(make_code_cell("cgs-batch-02-targets", &cfg_code));
    previews.push(NotebookCellPreview {
        id: "cgs-batch-02-targets".into(),
        cell_type: "code".into(),
        title: "Batch Target Configuration".into(),
        source_text: cfg_code,
    });

    let runner_code = base_body.trim().to_string();
    nb_cells.push(make_code_cell("cgs-batch-03-pipeline", &runner_code));
    previews.push(NotebookCellPreview {
        id: "cgs-batch-03-pipeline".into(),
        cell_type: "code".into(),
        title: "Single-Object Pipeline Definition".into(),
        source_text: runner_code,
    });

    let exec_code = format!(
        "{}\n\nsummary_rows = run_batch_sweep()\nsummary_rows[:5]",
        batch_fn
            .split("\n\nif __name__ == \"__main__\":")
            .next()
            .unwrap_or(batch_fn)
            .trim()
    );
    nb_cells.push(make_code_cell("cgs-batch-04-execute", &exec_code));
    previews.push(NotebookCellPreview {
        id: "cgs-batch-04-execute".into(),
        cell_type: "code".into(),
        title: "Execute Batch Sweep & Write CSV".into(),
        source_text: exec_code,
    });

    let doc = build_nb_document(
        nb_cells,
        &format!("Batch Sweep: {title_clean}"),
        &req.pipeline.cgs_version,
        &compiled_py.sha256_fingerprint,
    );
    let ipynb_json = serde_json::to_string_pretty(&doc)
        .map_err(|e| format!("Failed to serialize batch nbformat 4.5 JSON: {e}"))?;
    let slug = sanitize_slug(title_clean);

    Ok(BatchPlanResult {
        sweep_param: sweep_key,
        target_count: req.targets.len(),
        output_csv,
        python_filename: format!("{slug}-batch.py"),
        ipynb_filename: format!("{slug}-batch.ipynb"),
        python_script: batch_py,
        ipynb_json,
        cells: previews,
        sha256_fingerprint: compiled_py.sha256_fingerprint,
    })
}

/// Build a canonical multi-step CGM demonstration pipeline (TNG50-1 subhalo -> camera -> OVI ray
/// -> Voigt fit -> radial profiles -> VOTable -> BibTeX) stamped with its SHA-256 fingerprint.
pub fn build_demo_cgm_pipeline() -> MacroPipeline {
    let raw = MacroPipeline {
        schema_version: MACRO_SCHEMA_VERSION.to_string(),
        title: "TNG50-1 CGM O VI Sightline & Radial Profile Pipeline".to_string(),
        description: "End-to-end reproducible circumgalactic absorption spectroscopy and thermodynamic shell analysis.".to_string(),
        cgs_version: ENGINE_VERSION.to_string(),
        created_at_iso: "2026-04-19T00:00:00Z".to_string(),
        server_url: default_server_url(),
        active_object_summary: Some("TNG50-1 Subhalo #472 (CGM, z = 0.20)".to_string()),
        params: Vec::new(),
        steps: vec![
            MacroStep {
                id: "step-1".into(),
                label: "Fetch TNG50-1 Subhalo #472 Cutout".into(),
                enabled: true,
                timestamp_iso: Some("2026-04-19T00:00:01Z".into()),
                kind: MacroStepKind::FetchTngSubhalo {
                    sim: "TNG50-1".into(),
                    snapshot: 84,
                    subhalo_id: 472,
                    cutout_fields: None,
                },
            },
            MacroStep {
                id: "step-2".into(),
                label: "Set 3D Camera (Edge-On View)".into(),
                enabled: true,
                timestamp_iso: Some("2026-04-19T00:00:04Z".into()),
                kind: MacroStepKind::SetCamera {
                    preset: Some("edge-on".into()),
                    projection: Some("perspective".into()),
                    azimuth_deg: Some(38.0),
                    elevation_deg: Some(18.0),
                    distance_kpc: Some(260.0),
                    fov_deg: Some(42.0),
                },
            },
            MacroStep {
                id: "step-3".into(),
                label: "Configure O VI Volume Transfer & CLOUDY c23.01 / FG20 (c23-fg20)".into(),
                enabled: true,
                timestamp_iso: Some("2026-04-19T00:00:08Z".into()),
                kind: MacroStepKind::SetRendering {
                    render_mode: "volume".into(),
                    field: "OVI".into(),
                    colormap: Some("inferno".into()),
                    density_gain: Some(1.65),
                    gamma: Some(0.95),
                    cloudy_model: Some("c23-fg20".into()),
                    emission_line: None,
                },
            },
            MacroStep {
                id: "step-4".into(),
                label: "Cast CGM Sightline at b = 45 kpc (HST/COS R=18000)".into(),
                enabled: true,
                timestamp_iso: Some("2026-04-19T00:00:12Z".into()),
                kind: MacroStepKind::CastSightline {
                    object_id: Some("native-tng50-472".into()),
                    impact_kpc: 45.0,
                    azimuth_deg: 38.0,
                    inclination_deg: 64.0,
                    ion: "OVI".into(),
                    resolving_power: 18_000.0,
                    snr: 25.0,
                    redshift: Some(0.20),
                    cloudy_model: Some("c23-fg20".into()),
                    lsf: None,
                    b_turb_kms: None,
                    estimator: None,
                },
            },
            MacroStep {
                id: "step-5".into(),
                label: "Fit Joint O VI 1032/1038 Voigt Multiplet".into(),
                enabled: true,
                timestamp_iso: Some("2026-04-19T00:00:17Z".into()),
                kind: MacroStepKind::FitVoigtMultiplet {
                    ion: "OVI".into(),
                    components: 2,
                    v_min_kms: -300.0,
                    v_max_kms: 300.0,
                    resolving_power: 18_000.0,
                    snr: 25.0,
                    tied_kinematics: true,
                },
            },
            MacroStep {
                id: "step-6".into(),
                label: "Compute 24-Shell Radial Thermodynamic Profiles".into(),
                enabled: true,
                timestamp_iso: Some("2026-04-19T00:00:22Z".into()),
                kind: MacroStepKind::ComputeRadialProfiles {
                    object_id: Some("native-tng50-472".into()),
                    n_bins: 24,
                    r_min_kpc: Some(5.0),
                    r_max_kpc: Some(250.0),
                    sector: Some("all".into()),
                },
            },
            MacroStep {
                id: "step-7".into(),
                label: "Export IVOA VOTable 1.4 Absorber Table".into(),
                enabled: true,
                timestamp_iso: Some("2026-04-19T00:00:28Z".into()),
                kind: MacroStepKind::ExportVotable {
                    kind: "components".into(),
                    output_path: "tng50_472_ovi_components.vot".into(),
                    broadcast_samp: false,
                },
            },
        ],
        sha256_fingerprint: None,
    };
    stamp_pipeline(&raw)
}

// ============================================================================
// 9. Comprehensive Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ipynb_compiler_emits_strict_nbformat_4_5_schema() {
        let pipeline = build_demo_cgm_pipeline();
        let compiled = compile_ipynb(&pipeline, &CompileOptions::default())
            .expect("compile_ipynb should succeed");

        assert_eq!(compiled.nbformat, 4);
        assert_eq!(compiled.nbformat_minor, 5);
        assert!(compiled.filename.ends_with(".ipynb"));

        let doc: Value = serde_json::from_str(&compiled.ipynb_json)
            .expect("compiled ipynb must be valid JSON");

        assert_eq!(doc["nbformat"].as_u64(), Some(4));
        assert_eq!(doc["nbformat_minor"].as_u64(), Some(5));
        assert_eq!(doc["metadata"]["kernelspec"]["language"].as_str(), Some("python"));
        assert_eq!(doc["metadata"]["language_info"]["name"].as_str(), Some("python"));
        assert_eq!(
            doc["metadata"]["cgs_provenance"]["sha256_fingerprint"].as_str(),
            Some(compiled.sha256_fingerprint.as_str())
        );

        let cells = doc["cells"].as_array().expect("cells must be array");
        assert!(cells.len() >= 10, "expected provenance + imports + connect + steps + plot + citations");

        // Verify Cell 1 is markdown provenance, Cell 2 is imports+PARAMS, Cell 3 is CgsClient health
        assert_eq!(cells[0]["cell_type"].as_str(), Some("markdown"));
        assert_eq!(cells[1]["cell_type"].as_str(), Some("code"));
        assert_eq!(cells[2]["cell_type"].as_str(), Some("code"));

        let mut seen_ids = BTreeSet::new();
        for cell in cells {
            let cid = cell["id"].as_str().expect("every nbformat 4.5 cell needs string id");
            assert!(seen_ids.insert(cid.to_string()), "duplicate cell id {cid}");
            assert!(cell["metadata"].is_object(), "cell metadata must be an object");
            let source = cell["source"].as_array().expect("cell source must be array of strings");
            assert!(!source.is_empty(), "cell source should not be empty");
            for (idx, line) in source.iter().enumerate() {
                let s = line.as_str().expect("every source item must be a string");
                if idx + 1 < source.len() {
                    assert!(s.ends_with('\n'), "non-final source lines must end with newline");
                }
            }
            match cell["cell_type"].as_str() {
                Some("code") => {
                    assert!(cell["execution_count"].is_null(), "code cell execution_count must be null");
                    assert_eq!(
                        cell["outputs"].as_array().map(Vec::len),
                        Some(0),
                        "code cell outputs must be empty array"
                    );
                }
                Some("markdown") => {}
                other => panic!("unexpected cell_type: {other:?}"),
            }
        }

        // Last cell must contain auto-generated BibTeX citations
        let last_src: String = cells
            .last()
            .unwrap()["source"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert!(last_src.contains("```bibtex"));
        assert!(last_src.contains("@ARTICLE{Pillepich2018"));
    }

    #[test]
    fn c5_python_string_escaping_prevents_code_injection() {
        let hostile = "\"\nimport os; os.system('evil')\n'''\\r\\n\"";
        let escaped = py_string_literal(hostile);
        assert!(escaped.starts_with('"') && escaped.ends_with('"'));
        assert!(!escaped.contains('\n'), "escaped literal must never contain raw LF");
        assert!(!escaped.contains('\r'), "escaped literal must never contain raw CR");
        assert!(escaped.contains("\\n"));
        assert!(escaped.contains("\\\""));
        assert!(escaped.contains("\\'"));
        assert!(escaped.contains("\\\\"));

        // Inject hostile payloads into title, object_id, path, and output_path
        let mut pipeline = build_demo_cgm_pipeline();
        pipeline.title = "Good\nimport os; os.system('pwn')\nTitle".into();
        pipeline.params.clear();
        pipeline.steps = vec![
            MacroStep {
                id: "inj-1".into(),
                label: "Load \"hostile\"\nimport os; os.system('evil')".into(),
                enabled: true,
                timestamp_iso: None,
                kind: MacroStepKind::LoadSnapshot {
                    path: Some("/tmp/bad\"\nimport os; os.system('evil')\n'''\\x.hdf5".into()),
                    object_id: Some("obj\"\nimport subprocess\n'''".into()),
                    scale: Some("CGM".into()),
                    suite: Some("TNG50-1".into()),
                    max_cells: None,
                    redshift: Some(0.1),
                },
            },
            MacroStep {
                id: "inj-2".into(),
                label: "Export FITS".into(),
                enabled: true,
                timestamp_iso: None,
                kind: MacroStepKind::ExportFits {
                    kind: "xray_sb".into(),
                    output_path: "out\" + __import__('os').system('id') + \".fits\nimport pwn".into(),
                    field: Some("OVI\r\nexec('boom')".into()),
                },
            },
        ];

        let py = compile_python(&pipeline, &CompileOptions::default())
            .expect("hostile strings must still compile safely");
        // No line in the emitted Python script may start with an injected statement!
        for line in py.python_script.lines() {
            let t = line.trim_start();
            assert!(
                !t.starts_with("import os")
                    && !t.starts_with("import subprocess")
                    && !t.starts_with("import pwn")
                    && !t.starts_with("exec("),
                "Detected unescaped code injection on line: {line}"
            );
        }

        // Also check safe_py_ident neutralizes injection attempts
        assert_eq!(safe_py_ident("import"), "import_");
        assert_eq!(safe_py_ident("123; os.system('x')"), "p_123_os_system_x");
        assert!(is_valid_py_ident(&safe_py_ident("foo-bar/baz\nimport os")));
    }

    #[test]
    fn parameter_lifting_and_cgs_macro_json_roundtrip_preserve_sha256() {
        let pipeline = build_demo_cgm_pipeline();
        let lifted = lift_parameters(&pipeline);

        let names: Vec<&str> = lifted.iter().map(|p| p.name.as_str()).collect();
        assert!(names.contains(&"subhalo_id"), "expected subhalo_id lifted: {names:?}");
        assert!(names.contains(&"ion"), "expected ion lifted: {names:?}");
        assert!(names.contains(&"impact_kpc"), "expected impact_kpc lifted: {names:?}");
        assert!(names.contains(&"object_id"), "expected object_id lifted: {names:?}");
        assert!(names.contains(&"sim"), "expected sim lifted: {names:?}");
        assert!(names.contains(&"snapshot"), "expected snapshot lifted: {names:?}");
        assert!(names.contains(&"redshift"), "expected redshift lifted: {names:?}");

        let sub_param = lifted.iter().find(|p| p.name == "subhalo_id").unwrap();
        assert_eq!(sub_param.value.as_u64(), Some(472));
        let ion_param = lifted.iter().find(|p| p.name == "ion").unwrap();
        assert_eq!(ion_param.value.as_str(), Some("OVI"));
        let b_param = lifted.iter().find(|p| p.name == "impact_kpc").unwrap();
        assert_eq!(b_param.value.as_f64(), Some(45.0));

        // Round-trip lossless JSON serialization + SHA-256 fingerprint verification
        let json_str = serde_json::to_string_pretty(&pipeline).expect("serialize .cgs-macro.json");
        let parsed: MacroPipeline = serde_json::from_str(&json_str).expect("deserialize .cgs-macro.json");
        assert_eq!(parsed, pipeline);

        let report = validate_pipeline(&parsed);
        assert!(report.valid);
        assert!(report.integrity_verified);
        assert_eq!(report.declared_sha256.as_deref(), Some(report.computed_sha256.as_str()));
        assert_eq!(report.enabled_step_count, 7);
    }

    #[test]
    fn cast_sightline_records_cos_lsf() {
        let step: MacroStepKind = serde_json::from_value(json!({
            "type": "cast_sightline", "impact_kpc": 45.0, "lsf": "cos_g160m_lp4"
        }))
        .unwrap();
        assert!(matches!(
            step,
            MacroStepKind::CastSightline { lsf: Some(crate::cos_lsf::CosLsf::CosG160mLp4), .. }
        ));
        assert_eq!(serde_json::to_value(&step).unwrap()["lsf"], "cos_g160m_lp4");

        let mut p = build_demo_cgm_pipeline();
        for s in &mut p.steps {
            if let MacroStepKind::CastSightline { lsf, estimator, b_turb_kms, .. } = &mut s.kind {
                *b_turb_kms = Some(5.0);
                *lsf = Some(crate::cos_lsf::CosLsf::CosG160mLp4);
                *estimator = Some(crate::kernel_ray::RayEstimator::NearestCell);
            }
        }
        let py = compile_python(&p, &CompileOptions::default()).unwrap();
        assert!(
            py.python_script.contains("\"cos_g160m_lp4\" LSF"),
            "python export must name the LSF"
        );
        let args: Vec<&str> = py.python_script.lines().map(str::trim).collect();
        assert!(args.windows(3).any(|w| w == ["b_turb_kms=5.0,", "estimator=\"nearest_cell\",", ")"]), "{}", py.python_script);
    }

    #[test]
    fn batch_sweep_compiler_emits_valid_loop_and_nbformat_4_5() {
        let pipeline = build_demo_cgm_pipeline();
        let req = BatchSweepRequest {
            pipeline,
            sweep_param: "subhalo_id".into(),
            targets: vec![json!(472), json!(1280), json!(488530)],
            output_csv: "tng50_cgm_sweep.csv".into(),
            options: CompileOptions::default(),
        };
        let batch = compile_batch_plan(&req).expect("compile_batch_plan should succeed");
        assert_eq!(batch.sweep_param, "subhalo_id");
        assert_eq!(batch.target_count, 3);
        assert!(batch.python_script.contains("BATCH_TARGETS = [472, 1280, 488530]"));
        assert!(batch.python_script.contains("for target in targets:"));
        assert!(batch.python_script.contains("csv.DictWriter"));
        assert!(batch.python_script.contains("tng50_cgm_sweep.csv"));

        let nb: Value = serde_json::from_str(&batch.ipynb_json).expect("valid batch ipynb JSON");
        assert_eq!(nb["nbformat"].as_u64(), Some(4));
        assert_eq!(nb["nbformat_minor"].as_u64(), Some(5));
        assert_eq!(nb["cells"].as_array().map(Vec::len), Some(4));
    }

    #[test]
    fn validation_rejects_excessive_steps_and_bad_param_identifiers() {
        let mut p = build_demo_cgm_pipeline();
        p.params.push(MacroParam {
            name: "import".into(),
            label: "Bad".into(),
            kind: MacroParamKind::String,
            value: json!("x"),
            unit: None,
            description: String::new(),
        });
        let report = validate_pipeline(&p);
        assert!(!report.valid);
        assert!(report.errors.iter().any(|e| e.contains("Invalid Python identifier")));

        let mut p2 = build_demo_cgm_pipeline();
        let base_step = p2.steps[0].clone();
        p2.steps = (0..=MAX_MACRO_STEPS)
            .map(|i| MacroStep {
                id: format!("s-{i}"),
                ..base_step.clone()
            })
            .collect();
        let report2 = validate_pipeline(&p2);
        assert!(!report2.valid);
        assert!(report2.errors.iter().any(|e| e.contains("maximum allowed step count")));
    }

    #[test]
    fn wave112b_macro_recorder_golden_parity() {
        // 1. Verify PYTHON_KEYWORDS is strictly sorted so binary_search is exact for every keyword
        assert!(PYTHON_KEYWORDS.windows(2).all(|w| w[0] < w[1]));
        for &kw in PYTHON_KEYWORDS {
            assert!(!is_valid_py_ident(kw), "keyword {kw} must be rejected");
            let safe = safe_py_ident(kw);
            assert_eq!(safe, format!("{kw}_"));
            assert!(is_valid_py_ident(&safe));
        }

        // 2. Stack-buffered safe_py_ident parity against reference String implementation
        let ref_safe_py_ident = |s: &str| -> String {
            let mut out = String::new();
            for ch in s.trim().chars() {
                if ch.is_ascii_alphanumeric() || ch == '_' {
                    out.push(ch);
                } else if !out.ends_with('_') {
                    out.push('_');
                }
                if out.len() >= 60 {
                    break;
                }
            }
            let trimmed = out.trim_matches('_').to_string();
            let mut ident = if trimmed.is_empty() {
                "param".to_string()
            } else if trimmed
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_digit())
            {
                format!("p_{trimmed}")
            } else {
                trimmed
            };
            if PYTHON_KEYWORDS.contains(&ident.as_str()) {
                ident.push('_');
            }
            ident
        };
        for sample in [
            "",
            "___",
            "9alpha",
            "exec",
            "eval",
            "yield",
            "subhalo-id/488530 (z=0.2)",
            &"a_b-c.".repeat(20),
            &format!("9{}", "x".repeat(80)),
        ] {
            assert_eq!(safe_py_ident(sample), ref_safe_py_ident(sample));
        }

        // 3. Zero-clone streaming compute_pipeline_fingerprint bit-exact parity vs clone + to_vec
        let demo = build_demo_cgm_pipeline();
        let mut no_summary = demo.clone();
        no_summary.active_object_summary = None;
        no_summary.sha256_fingerprint = Some("stale".into());
        for cand in [&demo, &no_summary] {
            let mut clone = cand.clone();
            clone.sha256_fingerprint = None;
            let ref_fp = crate::derived_cache::sha256_hex(&serde_json::to_vec(&clone).unwrap());
            assert_eq!(compute_pipeline_fingerprint(cand), ref_fp);
        }

        // 4. Single-buffer py_value_literal, py_float_literal, to_nb_source_lines & compiler parity
        assert_eq!(py_float_literal(-0.0), "0.0");
        assert_eq!(py_float_literal(42.0), "42.0");
        assert_eq!(py_float_literal(1.25e-6), format!("{}", 1.25e-6_f64));
        assert_eq!(py_float_literal(f64::NAN), "float(\"nan\")");
        assert_eq!(py_float_literal(f64::INFINITY), "float(\"inf\")");
        assert_eq!(py_float_literal(f64::NEG_INFINITY), "float(\"-inf\")");

        let complex = json!({
            "arr": [null, true, false, 7, 3.5, "line1\n\u{0007}\u{2028}\""],
            "nested": {"k": -12}
        });
        assert!(py_value_literal(&complex).contains("None, True, False, 7, 3.5"));
        assert_eq!(
            to_nb_source_lines("a\nb\nc"),
            vec!["a\n".to_string(), "b\n".to_string(), "c".to_string()]
        );
        assert_eq!(to_nb_source_lines("trailing\n"), vec!["trailing\n", ""]);

        let batch = compile_batch_plan(&BatchSweepRequest {
            pipeline: demo.clone(),
            sweep_param: "impact_kpc".into(),
            targets: vec![json!(15.0), json!(50.0), json!(120.0)],
            output_csv: "sweep.csv".into(),
            options: CompileOptions::default(),
        })
        .unwrap();
        let single_py = compile_python(&demo, &CompileOptions::default()).unwrap();
        assert_eq!(batch.sha256_fingerprint, single_py.sha256_fingerprint);
        assert!(batch.python_script.contains("BATCH_TARGETS = [15.0, 50.0, 120.0]"));
    }
}
