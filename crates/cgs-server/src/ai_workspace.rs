//! Orca-style extensible BYO-AI Science Workspace backend (`cgs-server`).
//!
//! Exposes a modular, offline-safe API surface for external agents (Orca, Claude Code,
//! Codex, Antigravity) and user-configured BYO-LLM providers:
//! - `GET /api/ai/tools` — machine-readable JSON tool/MCP manifest of CGS scientific endpoints.
//! - `GET /api/ai/tasks`, `POST /api/ai/tasks`, `POST /api/ai/tasks/{id}/cancel` — tracked
//!   background science tasks with status, progress, tool-call trace, and cancellation.
//! - `GET /api/ai/artifacts`, `POST /api/ai/artifacts` — versioned scientific outputs linked
//!   to tasks (CSV, JSON fit tables, Markdown/BibTeX reports).
//! - `GET /api/ai/skills`, `POST /api/ai/skills` — built-in astrophysics starter skills plus
//!   path-traversal-safe user Markdown skills loaded from `~/.config/cosmic-gas-studio/skills/*.md`
//!   via `tokio::task::spawn_blocking`.
//! - `GET /api/ai/automations`, `POST /api/ai/automations` — declarative trigger rules
//!   (`on_snapshot_load`, `on_cutout_fetch`, `manual_pipeline`) chaining skills and tools.
//! - `POST /api/ai/proxy` — strict SSRF-validated BYO-LLM relay (Anthropic, OpenAI, Gemini,
//!   local Ollama / OpenAI-compatible) with an 8 MiB response cap, timeout, no redirects,
//!   and ZERO logging or persistence of API keys.

use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fmt;
use std::net::IpAddr;
use std::path::{Path as FsPath, PathBuf};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, RwLock,
};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::AppState;

pub const MAX_TASKS: usize = 500;
pub const MAX_ARTIFACTS: usize = 500;
pub const MAX_AUTOMATIONS: usize = 200;
pub const MAX_ARTIFACT_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_SKILL_BYTES: usize = 256 * 1024;
pub const MAX_PROXY_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
pub const DEFAULT_PROXY_TIMEOUT_SECS: u64 = 45;

const DEFAULT_ANTHROPIC_ENDPOINT: &str = "https://api.anthropic.com/v1/messages";
const DEFAULT_OPENAI_ENDPOINT: &str = "https://api.openai.com/v1/chat/completions";
const DEFAULT_GEMINI_BASE: &str = "https://generativelanguage.googleapis.com/v1beta/models";
const DEFAULT_OPENROUTER_ENDPOINT: &str = "https://openrouter.ai/api/v1/chat/completions";
const DEFAULT_OLLAMA_ENDPOINT: &str = "http://127.0.0.1:11434/v1/chat/completions";
const MAX_PROXY_TEST_RESPONSE_BYTES: usize = 64 * 1024;
const PROXY_TEST_TIMEOUT_SECS: u64 = 10;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Resolve the default user skills directory (`~/.config/cosmic-gas-studio/skills`).
pub fn default_skills_dir() -> PathBuf {
    if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
        let trimmed = xdg.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed)
                .join("cosmic-gas-studio")
                .join("skills");
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        let trimmed = home.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed)
                .join(".config")
                .join("cosmic-gas-studio")
                .join("skills");
        }
    }
    if let Ok(app_data) = std::env::var("APPDATA") {
        let trimmed = app_data.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed)
                .join("cosmic-gas-studio")
                .join("skills");
        }
    }
    std::env::temp_dir()
        .join("cosmic-gas-studio-config")
        .join("skills")
}

// ============================================================================
// Tool / MCP Manifest
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiToolSpec {
    pub name: String,
    pub title: String,
    pub category: String,
    pub method: String,
    pub endpoint: String,
    pub description: String,
    pub read_only: bool,
    pub requires_confirmation: bool,
    pub input_schema: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiToolsManifest {
    pub schema_version: String,
    pub server: String,
    pub mcp_compatible: bool,
    pub tools: Vec<AiToolSpec>,
}

pub fn build_tools_manifest() -> AiToolsManifest {
    AiToolsManifest {
        schema_version: "2025-03-26".into(),
        server: format!("cosmic-gas-studio/{}", cgs_core::ENGINE_VERSION),
        mcp_compatible: true,
        tools: vec![
            AiToolSpec {
                name: "raycast".into(),
                title: "Cast Sightline Ray".into(),
                category: "spectroscopy".into(),
                method: "POST".into(),
                endpoint: "/api/raycast".into(),
                description: "Cast a physical sightline through the loaded 3D gas snapshot and extract column densities, optical depths, and synthetic absorption spectra.".into(),
                read_only: true,
                requires_confirmation: false,
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                        "impact_kpc": { "type": "number", "minimum": 0.0, "maximum": 5000.0 },
                        "azimuth_deg": { "type": "number", "minimum": 0.0, "maximum": 360.0 },
                        "inclination_deg": { "type": "number", "minimum": 0.0, "maximum": 90.0 },
                        "ions": { "type": "array", "items": { "type": "string" } },
                        "snr": { "type": "number", "minimum": 1.0, "maximum": 1000.0 }
                    },
                    "required": ["impact_kpc"]
                }),
            },
            AiToolSpec {
                name: "voigt_fit".into(),
                title: "Voigt Profile Fit".into(),
                category: "spectroscopy".into(),
                method: "POST".into(),
                endpoint: "/api/voigt/fit".into(),
                description: "Fit multi-component Voigt profiles to an absorption spectrum, returning column densities log10(N), Doppler parameters b, velocity centroids, and reduced chi-squared.".into(),
                read_only: true,
                requires_confirmation: false,
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                        "ion": { "type": "string" },
                        "velocity_kms": { "type": "array", "items": { "type": "number" } },
                        "flux": { "type": "array", "items": { "type": "number" } },
                        "flux_err": { "type": "array", "items": { "type": "number" } },
                        "max_components": { "type": "integer", "minimum": 1, "maximum": 12 }
                    },
                    "required": ["ion", "velocity_kms", "flux"]
                }),
            },
            AiToolSpec {
                name: "tng_spectra".into(),
                title: "TNG SALSA Spectra".into(),
                category: "simulations".into(),
                method: "POST".into(),
                endpoint: "/api/tng/spectra".into(),
                description: "Synthesize Voronoi-exact SALSA absorption spectra from an IllustrisTNG halo cutout across selected UV, EUV, and X-ray ions.".into(),
                read_only: true,
                requires_confirmation: true,
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                        "simulation": { "type": "string" },
                        "snapshot": { "type": "integer", "minimum": 0, "maximum": 99 },
                        "subhalo_id": { "type": "integer", "minimum": 0 },
                        "ions": { "type": "array", "items": { "type": "string" } },
                        "n_sightlines": { "type": "integer", "minimum": 1, "maximum": 256 }
                    },
                    "required": ["simulation", "subhalo_id"]
                }),
            },
            AiToolSpec {
                name: "field_map".into(),
                title: "2D Physical Field Map".into(),
                category: "visualization".into(),
                method: "POST".into(),
                endpoint: "/api/maps/render".into(),
                description: "Render a 2D projected physical field map (density, temperature, metallicity, X-ray surface brightness, SZ y-parameter) of the loaded snapshot.".into(),
                read_only: true,
                requires_confirmation: false,
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                        "field": { "type": "string" },
                        "axis": { "type": "string", "enum": ["x", "y", "z"] },
                        "width_kpc": { "type": "number", "minimum": 1.0, "maximum": 20000.0 },
                        "resolution": { "type": "integer", "minimum": 64, "maximum": 1024 }
                    },
                    "required": ["field"]
                }),
            },
            AiToolSpec {
                name: "survey".into(),
                title: "Absorber Census Survey".into(),
                category: "statistics".into(),
                method: "POST".into(),
                endpoint: "/api/survey/absorber-catalog".into(),
                description: "Run a multi-sightline statistical absorber survey measuring covering fractions, radial column-density profiles, and equivalent width distributions.".into(),
                read_only: true,
                requires_confirmation: true,
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                        "n_rays": { "type": "integer", "minimum": 4, "maximum": 1000 },
                        "r_max_kpc": { "type": "number", "minimum": 5.0, "maximum": 5000.0 },
                        "ions": { "type": "array", "items": { "type": "string" } }
                    },
                    "required": ["n_rays"]
                }),
            },
            AiToolSpec {
                name: "export".into(),
                title: "Export Science Product".into(),
                category: "export".into(),
                method: "POST".into(),
                endpoint: "/api/spectrum/export".into(),
                description: "Export active spectra, Voigt fit tables, or provenance metadata as publication-ready CSV, JSON, FITS, or BibTeX artifacts.".into(),
                read_only: false,
                requires_confirmation: false,
                input_schema: json!({
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                        "format": { "type": "string", "enum": ["csv", "json", "fits", "bibtex", "markdown"] },
                        "include_fits": { "type": "boolean" },
                        "include_provenance": { "type": "boolean" }
                    },
                    "required": ["format"]
                }),
            },
        ],
    }
}

// ============================================================================
// Tasks Registry
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AiTaskStatus {
    Queued,
    Running,
    Completed,
    Failed,
    Cancelled,
}

impl AiTaskStatus {
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Completed | Self::Failed | Self::Cancelled)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolCallTrace {
    pub tool: String,
    pub status: String,
    pub summary: String,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiTask {
    pub id: String,
    pub title: String,
    pub status: AiTaskStatus,
    pub progress: u8,
    pub skill_id: Option<String>,
    pub automation_id: Option<String>,
    pub summary: String,
    pub tool_trace: Vec<ToolCallTrace>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateTaskRequest {
    pub title: String,
    #[serde(default)]
    pub status: Option<AiTaskStatus>,
    #[serde(default)]
    pub progress: Option<u8>,
    #[serde(default)]
    pub skill_id: Option<String>,
    #[serde(default)]
    pub automation_id: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub tool: Option<String>,
}

// ============================================================================
// Artifacts Store
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiArtifact {
    pub id: String,
    pub name: String,
    pub version: u32,
    pub format: String,
    pub mime_type: String,
    pub task_id: Option<String>,
    pub summary: String,
    pub content: String,
    pub size_bytes: usize,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateArtifactRequest {
    pub name: String,
    pub format: String,
    #[serde(default)]
    pub task_id: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct ArtifactsQuery {
    pub task_id: Option<String>,
}

fn mime_for_format(format: &str) -> Option<&'static str> {
    match format.trim().to_ascii_lowercase().as_str() {
        "csv" => Some("text/csv"),
        "json" => Some("application/json"),
        "markdown" | "md" => Some("text/markdown"),
        "bibtex" | "bib" => Some("application/x-bibtex"),
        "svg" => Some("image/svg+xml"),
        "fits" => Some("application/fits"),
        "text" | "txt" => Some("text/plain"),
        _ => None,
    }
}

// ============================================================================
// Skills Loader
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiSkill {
    pub id: String,
    pub title: String,
    pub description: String,
    pub source: String,
    pub tools: Vec<String>,
    pub body: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SaveSkillRequest {
    pub id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub tools: Vec<String>,
    pub body: String,
}

/// Strictly validate a skill slug to prevent any path traversal or hidden-file access.
pub fn validate_skill_slug(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err("Skill id must be 1 to 64 characters".into());
    }
    if trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains('\0')
        || trimmed.starts_with('.')
    {
        return Err("Skill id contains disallowed path characters".into());
    }
    let bytes = trimmed.as_bytes();
    if !bytes[0].is_ascii_lowercase() && !bytes[0].is_ascii_digit() {
        return Err("Skill id must start with a lowercase letter or digit".into());
    }
    if !bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-' || *b == b'_')
    {
        return Err("Skill id may contain only lowercase letters, digits, hyphens, and underscores".into());
    }
    Ok(trimmed.to_string())
}

pub fn builtin_skills() -> Vec<AiSkill> {
    vec![
        AiSkill {
            id: "cgm-absorber-census".into(),
            title: "CGM Absorber Census".into(),
            description: "Cast radial sightlines across impact parameters and compile covering fractions for H I, C IV, Si IV, and O VI.".into(),
            source: "builtin".into(),
            tools: vec!["survey".into(), "raycast".into(), "export".into()],
            body: "# CGM Absorber Census\n\n## Objective\nMeasure radial covering fractions and median column densities for multiphase circumgalactic tracers.\n\n## Steps\n1. Run `survey` across 64 sightlines out to R200c.\n2. Inspect outlier sightlines with `raycast` to separate cool (H I, Mg II) and warm-hot (O VI) phases.\n3. Emit a versioned CSV summary table via `export`.\n".into(),
        },
        AiSkill {
            id: "tng-salsa-compare".into(),
            title: "TNG SALSA Compare".into(),
            description: "Generate Voronoi-exact SALSA spectra for an IllustrisTNG subhalo and benchmark column densities against COS-Halos.".into(),
            source: "builtin".into(),
            tools: vec!["tng_spectra".into(), "field_map".into(), "export".into()],
            body: "# TNG SALSA Compare\n\n## Objective\nCompare Voronoi-exact IllustrisTNG synthetic spectra against observational CGM benchmarks.\n\n## Steps\n1. Render a 2D gas density and temperature `field_map` for context.\n2. Run `tng_spectra` on the target subhalo for H I, Si III, C IV, and O VI.\n3. Save a Markdown comparison report and BibTeX citations via `export`.\n".into(),
        },
        AiSkill {
            id: "voigt-doublet-deblend".into(),
            title: "Voigt Doublet Deblend".into(),
            description: "Fit coupled resonance doublets (C IV 1548/1550, O VI 1032/1038, Mg II 2796/2803) to flag saturation and contamination.".into(),
            source: "builtin".into(),
            tools: vec!["raycast".into(), "voigt_fit".into(), "export".into()],
            body: "# Voigt Doublet Deblend\n\n## Objective\nDecompose blended velocity components in resonance doublets while checking optical-depth ratios.\n\n## Steps\n1. Extract the sightline spectrum with `raycast`.\n2. Fit 1 to 6 Voigt components with `voigt_fit` and inspect reduced chi-squared.\n3. Store the fitted component table as a versioned JSON artifact.\n".into(),
        },
    ]
}

fn parse_markdown_skill(id: String, raw: &str) -> AiSkill {
    let mut title = id.replace(['-', '_'], " ");
    let mut description = String::new();
    let mut tools: Vec<String> = Vec::new();

    let mut body_start = 0usize;
    if let Some(rest) = raw.strip_prefix("---\n") {
        if let Some(end_idx) = rest.find("\n---") {
            let frontmatter = &rest[..end_idx];
            for line in frontmatter.lines() {
                if let Some((k, v)) = line.split_once(':') {
                    let key = k.trim().to_ascii_lowercase();
                    let val = v.trim().trim_matches('"').trim_matches('\'');
                    match key.as_str() {
                        "title" if !val.is_empty() => title = val.to_string(),
                        "description" if !val.is_empty() => description = val.to_string(),
                        "tools" => {
                            let cleaned = val.trim_matches(|c| c == '[' || c == ']');
                            tools = cleaned
                                .split(',')
                                .map(|s| s.trim().trim_matches('"').trim_matches('\'').to_string())
                                .filter(|s| !s.is_empty())
                                .collect();
                        }
                        _ => {}
                    }
                }
            }
            body_start = 4 + end_idx + 4;
        }
    }

    let body = raw.get(body_start..).unwrap_or(raw).trim_start().to_string();
    if title == id.replace(['-', '_'], " ") {
        if let Some(h1) = body.lines().find_map(|l| l.strip_prefix("# ")) {
            let h1 = h1.trim();
            if !h1.is_empty() {
                title = h1.to_string();
            }
        }
    }
    if description.is_empty() {
        description = body
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty() && !l.starts_with('#'))
            .unwrap_or("User Markdown science skill")
            .chars()
            .take(180)
            .collect();
    }

    AiSkill {
        id,
        title,
        description,
        source: "user".into(),
        tools,
        body: raw.to_string(),
    }
}

fn load_user_skills_blocking(skills_dir: &FsPath) -> Vec<AiSkill> {
    let Ok(entries) = std::fs::read_dir(skills_dir) else {
        return Vec::new();
    };
    let mut loaded = Vec::new();
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() || !ft.is_file() {
            continue;
        }
        let path = entry.path();
        if path.parent() != Some(skills_dir) {
            continue;
        }
        let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
            continue;
        };
        if !ext.eq_ignore_ascii_case("md") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let Ok(slug) = validate_skill_slug(stem) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.len() as usize > MAX_SKILL_BYTES {
            continue;
        }
        if let Ok(raw) = std::fs::read_to_string(&path) {
            loaded.push(parse_markdown_skill(slug, &raw));
        }
    }
    loaded.sort_by(|a, b| a.id.cmp(&b.id));
    loaded
}

fn save_user_skill_blocking(
    skills_dir: &FsPath,
    slug: &str,
    content: &str,
) -> Result<AiSkill, String> {
    std::fs::create_dir_all(skills_dir)
        .map_err(|e| format!("Failed to create skills directory: {e}"))?;
    let canon_dir = std::fs::canonicalize(skills_dir)
        .map_err(|e| format!("Failed to resolve skills directory: {e}"))?;
    let target = canon_dir.join(format!("{slug}.md"));
    if target.parent() != Some(canon_dir.as_path()) {
        return Err("Resolved skill path escaped skills directory".into());
    }
    if let Ok(meta) = std::fs::symlink_metadata(&target) {
        if meta.file_type().is_symlink() {
            return Err("Refusing to overwrite symlinked skill file".into());
        }
    }
    std::fs::write(&target, content)
        .map_err(|e| format!("Failed to write skill file: {e}"))?;
    Ok(parse_markdown_skill(slug.to_string(), content))
}

// ============================================================================
// Automations
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AutomationTrigger {
    OnSnapshotLoad,
    OnCutoutFetch,
    ManualPipeline,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutomationStep {
    pub kind: String,
    pub target: String,
    #[serde(default)]
    pub args: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiAutomation {
    pub id: String,
    pub name: String,
    pub trigger: AutomationTrigger,
    pub enabled: bool,
    pub require_confirmation: bool,
    pub description: String,
    pub steps: Vec<AutomationStep>,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SaveAutomationRequest {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub trigger: AutomationTrigger,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub require_confirmation: bool,
    #[serde(default)]
    pub description: Option<String>,
    pub steps: Vec<AutomationStep>,
}

fn default_true() -> bool {
    true
}

fn starter_automations() -> Vec<AiAutomation> {
    let ts = now_ms();
    vec![
        AiAutomation {
            id: "auto-snapshot-census".into(),
            name: "Snapshot Absorber Census".into(),
            trigger: AutomationTrigger::OnSnapshotLoad,
            enabled: false,
            require_confirmation: true,
            description: "Run CGM absorber census and store a versioned CSV summary when a new snapshot opens.".into(),
            steps: vec![
                AutomationStep {
                    kind: "skill".into(),
                    target: "cgm-absorber-census".into(),
                    args: json!({ "n_rays": 32 }),
                },
                AutomationStep {
                    kind: "tool".into(),
                    target: "export".into(),
                    args: json!({ "format": "csv", "include_provenance": true }),
                },
            ],
            updated_at_ms: ts,
        },
        AiAutomation {
            id: "auto-cutout-salsa".into(),
            name: "Cutout SALSA Benchmark".into(),
            trigger: AutomationTrigger::OnCutoutFetch,
            enabled: false,
            require_confirmation: true,
            description: "Synthesize Voronoi-exact TNG SALSA spectra after an IllustrisTNG halo cutout finishes downloading.".into(),
            steps: vec![
                AutomationStep {
                    kind: "skill".into(),
                    target: "tng-salsa-compare".into(),
                    args: json!({ "ions": ["H I", "C IV", "O VI"] }),
                },
            ],
            updated_at_ms: ts,
        },
    ]
}

// ============================================================================
// BYO-LLM Proxy (Strict SSRF + 8 MiB Cap + Zero Key Logging)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AiProvider {
    Anthropic,
    Openai,
    Gemini,
    Openrouter,
    Ollama,
    OpenaiCompatible,
}

#[derive(Clone, Deserialize)]
pub struct ProxyMessage {
    pub role: String,
    pub content: String,
}

impl fmt::Debug for ProxyMessage {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ProxyMessage")
            .field("role", &self.role)
            .field("content_len", &self.content.len())
            .finish()
    }
}

#[derive(Clone, Deserialize)]
pub struct AiProxyRequest {
    pub provider: AiProvider,
    pub model: String,
    #[serde(default)]
    pub endpoint_url: Option<String>,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub system: Option<String>,
    pub messages: Vec<ProxyMessage>,
    #[serde(default)]
    pub temperature: Option<f32>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
}

/// Privacy invariant: NEVER expose `api_key` or prompt text in Debug logs.
impl fmt::Debug for AiProxyRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AiProxyRequest")
            .field("provider", &self.provider)
            .field("model", &self.model)
            .field("endpoint_url", &self.endpoint_url)
            .field("api_key", &self.api_key.as_ref().map(|_| "[REDACTED]"))
            .field("message_count", &self.messages.len())
            .field("temperature", &self.temperature)
            .field("max_tokens", &self.max_tokens)
            .finish()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiProxyResponse {
    pub provider: AiProvider,
    pub model: String,
    pub content: String,
    pub latency_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<Value>,
}

#[derive(Clone, Deserialize)]
pub struct AiProxyTestRequest {
    pub provider: AiProvider,
    pub model: String,
    #[serde(default)]
    pub endpoint_url: Option<String>,
    #[serde(default)]
    pub api_key: Option<String>,
}

/// Privacy invariant: NEVER expose `api_key` in Debug logs.
impl fmt::Debug for AiProxyTestRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AiProxyTestRequest")
            .field("provider", &self.provider)
            .field("model", &self.model)
            .field("endpoint_url", &self.endpoint_url)
            .field("api_key", &self.api_key.as_ref().map(|_| "[REDACTED]"))
            .finish()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiProxyTestResponse {
    pub ok: bool,
    pub status: String,
    pub provider: AiProvider,
    pub model: String,
    pub latency_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub http_status: Option<u16>,
    pub message: String,
}

fn is_loopback_host(host: &str) -> bool {
    let lower = host.trim().to_ascii_lowercase();
    if lower == "localhost" {
        return true;
    }
    let unbracketed = lower
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(&lower);
    unbracketed
        .parse::<IpAddr>()
        .is_ok_and(|ip| ip.is_loopback())
}

/// Validate and resolve the upstream proxy URL against strict SSRF & provider allowlists.
pub fn resolve_and_validate_proxy_url(
    provider: AiProvider,
    model: &str,
    custom_endpoint: Option<&str>,
    allow_loopback_for_all: bool,
) -> Result<reqwest::Url, String> {
    let default_url = match provider {
        AiProvider::Anthropic => DEFAULT_ANTHROPIC_ENDPOINT.to_string(),
        AiProvider::Openai => DEFAULT_OPENAI_ENDPOINT.to_string(),
        AiProvider::Gemini => {
            let clean_model = model.trim();
            if clean_model.is_empty()
                || clean_model.contains('/')
                || clean_model.contains('?')
                || clean_model.contains('#')
                || clean_model.contains("..")
            {
                return Err("Invalid Gemini model identifier".into());
            }
            format!("{DEFAULT_GEMINI_BASE}/{clean_model}:generateContent")
        }
        AiProvider::Openrouter => DEFAULT_OPENROUTER_ENDPOINT.to_string(),
        AiProvider::Ollama | AiProvider::OpenaiCompatible => DEFAULT_OLLAMA_ENDPOINT.to_string(),
    };

    let raw = custom_endpoint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&default_url);

    let parsed = reqwest::Url::parse(raw).map_err(|_| "Invalid endpoint URL".to_string())?;

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Endpoint URL must not contain embedded credentials".into());
    }
    if parsed.fragment().is_some() {
        return Err("Endpoint URL must not contain fragments".into());
    }

    let scheme = parsed.scheme();
    let host = parsed
        .host_str()
        .ok_or_else(|| "Endpoint URL missing host".to_string())?
        .to_ascii_lowercase();

    if allow_loopback_for_all && (scheme == "http" || scheme == "https") && is_loopback_host(&host)
    {
        return Ok(parsed);
    }

    match provider {
        AiProvider::Anthropic => {
            if scheme != "https" || host != "api.anthropic.com" {
                return Err("Anthropic proxy only permits https://api.anthropic.com".into());
            }
        }
        AiProvider::Openai => {
            if scheme != "https" || host != "api.openai.com" {
                return Err("OpenAI proxy only permits https://api.openai.com".into());
            }
        }
        AiProvider::Gemini => {
            if scheme != "https" || host != "generativelanguage.googleapis.com" {
                return Err(
                    "Gemini proxy only permits https://generativelanguage.googleapis.com".into(),
                );
            }
        }
        AiProvider::Openrouter => {
            if scheme != "https" || host != "openrouter.ai" {
                return Err("OpenRouter proxy only permits https://openrouter.ai".into());
            }
        }
        AiProvider::Ollama | AiProvider::OpenaiCompatible => {
            if (scheme != "http" && scheme != "https") || !is_loopback_host(&host) {
                return Err(
                    "Local Ollama / OpenAI-compatible proxy only permits loopback hosts (127.0.0.1, localhost, ::1)".into(),
                );
            }
        }
    }

    Ok(parsed)
}

/// Resolve and SSRF-validate a lightweight health-check endpoint for `POST /api/ai/proxy/test`.
pub fn resolve_and_validate_proxy_test_url(
    provider: AiProvider,
    model: &str,
    custom_endpoint: Option<&str>,
    allow_loopback_for_all: bool,
) -> Result<reqwest::Url, String> {
    let default_probe = match provider {
        AiProvider::Anthropic => "https://api.anthropic.com/v1/models",
        AiProvider::Openai => "https://api.openai.com/v1/models",
        AiProvider::Gemini => DEFAULT_GEMINI_BASE,
        AiProvider::Openrouter => "https://openrouter.ai/api/v1/models",
        AiProvider::Ollama | AiProvider::OpenaiCompatible => "http://127.0.0.1:11434/v1/models",
    };

    let candidate = match custom_endpoint.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let trimmed = raw.trim_end_matches('/');
            if trimmed.ends_with("/models") {
                trimmed.to_string()
            } else if trimmed.ends_with("/v1/messages") {
                trimmed.replace("/v1/messages", "/v1/models")
            } else if trimmed.ends_with("/chat/completions") {
                trimmed.replace("/chat/completions", "/models")
            } else if matches!(provider, AiProvider::Anthropic) && !trimmed.ends_with("/v1") {
                format!("{trimmed}/v1/models")
            } else {
                format!("{trimmed}/models")
            }
        }
        None => default_probe.to_string(),
    };

    resolve_and_validate_proxy_url(provider, model, Some(&candidate), allow_loopback_for_all)
}

fn extract_provider_content(provider: AiProvider, body: &Value) -> (String, Option<Value>) {
    match provider {
        AiProvider::Anthropic => {
            let text = body
                .get("content")
                .and_then(|c| c.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|blk| blk.get("text").and_then(|t| t.as_str()))
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .unwrap_or_default();
            (text, body.get("usage").cloned())
        }
        AiProvider::Openai
        | AiProvider::Openrouter
        | AiProvider::Ollama
        | AiProvider::OpenaiCompatible => {
            let text = body
                .pointer("/choices/0/message/content")
                .and_then(|v| v.as_str())
                .or_else(|| body.pointer("/message/content").and_then(|v| v.as_str()))
                .or_else(|| body.get("response").and_then(|v| v.as_str()))
                .unwrap_or_default()
                .to_string();
            (text, body.get("usage").cloned())
        }
        AiProvider::Gemini => {
            let text = body
                .pointer("/candidates/0/content/parts")
                .and_then(|p| p.as_array())
                .map(|parts| {
                    parts
                        .iter()
                        .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .unwrap_or_default();
            (text, body.get("usageMetadata").cloned())
        }
    }
}

// ============================================================================
// Workspace State
// ============================================================================

#[derive(Clone)]
pub struct AiWorkspaceState {
    inner: Arc<AiWorkspaceInner>,
}

struct AiWorkspaceInner {
    next_id: AtomicU64,
    tasks: RwLock<Vec<AiTask>>,
    cancel_flags: RwLock<HashMap<String, Arc<AtomicBool>>>,
    artifacts: RwLock<Vec<AiArtifact>>,
    automations: RwLock<Vec<AiAutomation>>,
    skills_dir: PathBuf,
    proxy_client: reqwest::Client,
    proxy_timeout: Duration,
    proxy_max_bytes: usize,
    allow_loopback_for_all: bool,
}

impl Default for AiWorkspaceState {
    fn default() -> Self {
        Self::new(default_skills_dir())
    }
}

impl AiWorkspaceState {
    pub fn new(skills_dir: PathBuf) -> Self {
        let proxy_timeout = Duration::from_secs(DEFAULT_PROXY_TIMEOUT_SECS);
        let proxy_client = reqwest::Client::builder()
            .user_agent(format!("cosmic-gas-studio/{}", cgs_core::ENGINE_VERSION))
            .redirect(reqwest::redirect::Policy::none())
            .timeout(proxy_timeout)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            inner: Arc::new(AiWorkspaceInner {
                next_id: AtomicU64::new(1),
                tasks: RwLock::new(Vec::new()),
                cancel_flags: RwLock::new(HashMap::new()),
                artifacts: RwLock::new(Vec::new()),
                automations: RwLock::new(starter_automations()),
                skills_dir,
                proxy_client,
                proxy_timeout,
                proxy_max_bytes: MAX_PROXY_RESPONSE_BYTES,
                allow_loopback_for_all: false,
            }),
        }
    }

    pub fn with_proxy_test_config(
        skills_dir: PathBuf,
        timeout: Duration,
        max_bytes: usize,
        allow_loopback_for_all: bool,
    ) -> Self {
        let proxy_client = reqwest::Client::builder()
            .user_agent("cosmic-gas-studio-test")
            .redirect(reqwest::redirect::Policy::none())
            .timeout(timeout)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            inner: Arc::new(AiWorkspaceInner {
                next_id: AtomicU64::new(1),
                tasks: RwLock::new(Vec::new()),
                cancel_flags: RwLock::new(HashMap::new()),
                artifacts: RwLock::new(Vec::new()),
                automations: RwLock::new(starter_automations()),
                skills_dir,
                proxy_client,
                proxy_timeout: timeout,
                proxy_max_bytes: max_bytes,
                allow_loopback_for_all,
            }),
        }
    }

    fn alloc_id(&self, prefix: &str) -> String {
        let n = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        format!("{prefix}-{n}")
    }
}

// ============================================================================
// HTTP Handlers
// ============================================================================

fn json_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

/// `GET /api/ai/tools`
pub async fn tools_get_handler() -> Json<AiToolsManifest> {
    Json(build_tools_manifest())
}

/// `GET /api/ai/tasks`
pub async fn tasks_get_handler(State(state): State<AppState>) -> Response {
    let tasks = state
        .ai_workspace
        .inner
        .tasks
        .read()
        .map(|g| g.clone())
        .unwrap_or_default();
    Json(json!({ "tasks": tasks })).into_response()
}

/// `POST /api/ai/tasks`
pub async fn tasks_post_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateTaskRequest>,
) -> Response {
    let title = req.title.trim();
    if title.is_empty() || title.len() > 200 {
        return json_error(
            StatusCode::BAD_REQUEST,
            "Task title must be 1 to 200 characters",
        );
    }

    let id = state.ai_workspace.alloc_id("task");
    let ts = now_ms();
    let status = req.status.unwrap_or(AiTaskStatus::Running);
    let progress = req.progress.unwrap_or(match status {
        AiTaskStatus::Completed => 100,
        AiTaskStatus::Running => 15,
        _ => 0,
    }).min(100);

    let mut trace = Vec::new();
    if let Some(tool) = req.tool.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        trace.push(ToolCallTrace {
            tool: tool.to_string(),
            status: "started".into(),
            summary: format!("Queued tool {tool}"),
            timestamp_ms: ts,
        });
    } else {
        trace.push(ToolCallTrace {
            tool: "workspace".into(),
            status: "started".into(),
            summary: "Task created".into(),
            timestamp_ms: ts,
        });
    }

    let task = AiTask {
        id: id.clone(),
        title: title.to_string(),
        status,
        progress,
        skill_id: req.skill_id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        automation_id: req
            .automation_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        summary: req
            .summary
            .map(|s| s.trim().to_string())
            .unwrap_or_default(),
        tool_trace: trace,
        created_at_ms: ts,
        updated_at_ms: ts,
    };

    let cancel_flag = Arc::new(AtomicBool::new(false));
    if let Ok(mut flags) = state.ai_workspace.inner.cancel_flags.write() {
        flags.insert(id.clone(), cancel_flag);
    }
    if let Ok(mut guard) = state.ai_workspace.inner.tasks.write() {
        if guard.len() >= MAX_TASKS {
            let removed = guard.remove(0);
            if let Ok(mut flags) = state.ai_workspace.inner.cancel_flags.write() {
                flags.remove(&removed.id);
            }
        }
        guard.push(task.clone());
    }

    (StatusCode::CREATED, Json(json!({ "task": task }))).into_response()
}

/// `POST /api/ai/tasks/{id}/cancel`
pub async fn tasks_cancel_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Response {
    if let Ok(flags) = state.ai_workspace.inner.cancel_flags.read() {
        if let Some(flag) = flags.get(&id) {
            flag.store(true, Ordering::SeqCst);
        }
    }

    let updated = {
        let Ok(mut guard) = state.ai_workspace.inner.tasks.write() else {
            return json_error(StatusCode::INTERNAL_SERVER_ERROR, "Task store lock poisoned");
        };
        let Some(task) = guard.iter_mut().find(|t| t.id == id) else {
            return json_error(StatusCode::NOT_FOUND, format!("Unknown task id: {id}"));
        };
        if !task.status.is_terminal() {
            let ts = now_ms();
            task.status = AiTaskStatus::Cancelled;
            task.updated_at_ms = ts;
            task.tool_trace.push(ToolCallTrace {
                tool: "workspace".into(),
                status: "cancelled".into(),
                summary: "Cancelled by user".into(),
                timestamp_ms: ts,
            });
        }
        task.clone()
    };

    Json(json!({ "task": updated })).into_response()
}

/// `GET /api/ai/artifacts`
pub async fn artifacts_get_handler(
    State(state): State<AppState>,
    Query(query): Query<ArtifactsQuery>,
) -> Response {
    let filter_task = query
        .task_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let artifacts: Vec<AiArtifact> = state
        .ai_workspace
        .inner
        .artifacts
        .read()
        .map(|g| {
            g.iter()
                .filter(|a| filter_task.is_none_or(|tid| a.task_id.as_deref() == Some(tid)))
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    Json(json!({ "artifacts": artifacts })).into_response()
}

/// `POST /api/ai/artifacts`
pub async fn artifacts_post_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateArtifactRequest>,
) -> Response {
    let name = req.name.trim();
    if name.is_empty() || name.len() > 160 {
        return json_error(
            StatusCode::BAD_REQUEST,
            "Artifact name must be 1 to 160 characters",
        );
    }
    let Some(mime_type) = mime_for_format(&req.format) else {
        return json_error(
            StatusCode::BAD_REQUEST,
            "Unsupported artifact format (expected csv, json, markdown, bibtex, svg, fits, or text)",
        );
    };
    let size_bytes = req.content.len();
    if size_bytes > MAX_ARTIFACT_BYTES {
        return json_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Artifact content exceeds 2 MiB limit",
        );
    }

    let id = state.ai_workspace.alloc_id("art");
    let ts = now_ms();

    let artifact = {
        let Ok(mut guard) = state.ai_workspace.inner.artifacts.write() else {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Artifact store lock poisoned",
            );
        };
        let next_ver = guard
            .iter()
            .filter(|a| a.name == name)
            .map(|a| a.version)
            .max()
            .unwrap_or(0)
            + 1;
        let art = AiArtifact {
            id,
            name: name.to_string(),
            version: next_ver,
            format: req.format.trim().to_ascii_lowercase(),
            mime_type: mime_type.to_string(),
            task_id: req
                .task_id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            summary: req
                .summary
                .map(|s| s.trim().to_string())
                .unwrap_or_default(),
            content: req.content,
            size_bytes,
            created_at_ms: ts,
        };
        if guard.len() >= MAX_ARTIFACTS {
            guard.remove(0);
        }
        guard.push(art.clone());
        art
    };

    (StatusCode::CREATED, Json(json!({ "artifact": artifact }))).into_response()
}

/// `GET /api/ai/skills`
pub async fn skills_get_handler(State(state): State<AppState>) -> Response {
    let skills_dir = state.ai_workspace.inner.skills_dir.clone();
    let user_skills = tokio::task::spawn_blocking(move || load_user_skills_blocking(&skills_dir))
        .await
        .unwrap_or_default();

    let mut merged: HashMap<String, AiSkill> = HashMap::new();
    for s in builtin_skills() {
        merged.insert(s.id.clone(), s);
    }
    for s in user_skills {
        merged.insert(s.id.clone(), s);
    }
    let mut skills: Vec<AiSkill> = merged.into_values().collect();
    skills.sort_by(|a, b| a.source.cmp(&b.source).then_with(|| a.id.cmp(&b.id)));

    Json(json!({
        "skills_dir": state.ai_workspace.inner.skills_dir.display().to_string(),
        "skills": skills
    }))
    .into_response()
}

/// `POST /api/ai/skills`
pub async fn skills_post_handler(
    State(state): State<AppState>,
    Json(req): Json<SaveSkillRequest>,
) -> Response {
    let slug = match validate_skill_slug(&req.id) {
        Ok(s) => s,
        Err(msg) => return json_error(StatusCode::BAD_REQUEST, msg),
    };
    if req.body.trim().is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Skill Markdown body cannot be empty");
    }
    if req.body.len() > MAX_SKILL_BYTES {
        return json_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Skill Markdown exceeds 256 KiB limit",
        );
    }

    let content = if req.body.starts_with("---\n") {
        req.body.clone()
    } else if req.title.is_some() || req.description.is_some() || !req.tools.is_empty() {
        let mut header = String::from("---\n");
        if let Some(t) = req.title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            header.push_str(&format!("title: {}\n", t.replace('\n', " ")));
        }
        if let Some(d) = req
            .description
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            header.push_str(&format!("description: {}\n", d.replace('\n', " ")));
        }
        if !req.tools.is_empty() {
            let clean_tools: Vec<String> = req
                .tools
                .iter()
                .map(|t| t.trim().replace('\n', ""))
                .filter(|t| !t.is_empty())
                .collect();
            if !clean_tools.is_empty() {
                header.push_str(&format!("tools: [{}]\n", clean_tools.join(", ")));
            }
        }
        header.push_str("---\n");
        header.push_str(&req.body);
        header
    } else {
        req.body.clone()
    };

    if content.len() > MAX_SKILL_BYTES {
        return json_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Assembled skill Markdown exceeds 256 KiB limit",
        );
    }

    let skills_dir = state.ai_workspace.inner.skills_dir.clone();
    let slug_for_write = slug.clone();
    let result = tokio::task::spawn_blocking(move || {
        save_user_skill_blocking(&skills_dir, &slug_for_write, &content)
    })
    .await;

    match result {
        Ok(Ok(skill)) => (StatusCode::CREATED, Json(json!({ "skill": skill }))).into_response(),
        Ok(Err(msg)) => json_error(StatusCode::BAD_REQUEST, msg),
        Err(_) => json_error(StatusCode::INTERNAL_SERVER_ERROR, "Skill save task failed"),
    }
}

/// `GET /api/ai/automations`
pub async fn automations_get_handler(State(state): State<AppState>) -> Response {
    let automations = state
        .ai_workspace
        .inner
        .automations
        .read()
        .map(|g| g.clone())
        .unwrap_or_default();
    Json(json!({ "automations": automations })).into_response()
}

/// `POST /api/ai/automations`
pub async fn automations_post_handler(
    State(state): State<AppState>,
    Json(req): Json<SaveAutomationRequest>,
) -> Response {
    let name = req.name.trim();
    if name.is_empty() || name.len() > 160 {
        return json_error(
            StatusCode::BAD_REQUEST,
            "Automation name must be 1 to 160 characters",
        );
    }
    if req.steps.is_empty() || req.steps.len() > 16 {
        return json_error(
            StatusCode::BAD_REQUEST,
            "Automation must declare 1 to 16 steps",
        );
    }
    for step in &req.steps {
        let kind = step.kind.trim();
        if kind != "skill" && kind != "tool" {
            return json_error(
                StatusCode::BAD_REQUEST,
                "Automation step kind must be 'skill' or 'tool'",
            );
        }
        if step.target.trim().is_empty() {
            return json_error(StatusCode::BAD_REQUEST, "Automation step target cannot be empty");
        }
    }

    let id = req
        .id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| state.ai_workspace.alloc_id("auto"));

    let automation = AiAutomation {
        id: id.clone(),
        name: name.to_string(),
        trigger: req.trigger,
        enabled: req.enabled,
        require_confirmation: req.require_confirmation,
        description: req
            .description
            .map(|s| s.trim().to_string())
            .unwrap_or_default(),
        steps: req.steps,
        updated_at_ms: now_ms(),
    };

    let Ok(mut guard) = state.ai_workspace.inner.automations.write() else {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Automation store lock poisoned",
        );
    };
    if let Some(existing) = guard.iter_mut().find(|a| a.id == id) {
        *existing = automation.clone();
        return Json(json!({ "automation": automation })).into_response();
    }
    if guard.len() >= MAX_AUTOMATIONS {
        guard.remove(0);
    }
    guard.push(automation.clone());

    (StatusCode::CREATED, Json(json!({ "automation": automation }))).into_response()
}

/// `POST /api/ai/proxy`
pub async fn proxy_post_handler(
    State(state): State<AppState>,
    Json(req): Json<AiProxyRequest>,
) -> Response {
    let model = req.model.trim();
    if model.is_empty() || model.len() > 128 {
        return json_error(StatusCode::BAD_REQUEST, "Model identifier must be 1 to 128 characters");
    }
    if req.messages.is_empty() || req.messages.len() > 64 {
        return json_error(StatusCode::BAD_REQUEST, "Messages must contain 1 to 64 turns");
    }

    let url = match resolve_and_validate_proxy_url(
        req.provider,
        model,
        req.endpoint_url.as_deref(),
        state.ai_workspace.inner.allow_loopback_for_all,
    ) {
        Ok(u) => u,
        Err(msg) => return json_error(StatusCode::BAD_REQUEST, msg),
    };

    let api_key = req
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let requires_key = matches!(
        req.provider,
        AiProvider::Anthropic | AiProvider::Openai | AiProvider::Gemini | AiProvider::Openrouter
    ) && !state.ai_workspace.inner.allow_loopback_for_all;
    if requires_key && api_key.is_none() {
        return json_error(
            StatusCode::BAD_REQUEST,
            "An API key is required for cloud providers (never stored or logged by the server)",
        );
    }

    let max_tokens = req.max_tokens.unwrap_or(1024).clamp(1, 8192);
    let temperature = req.temperature.unwrap_or(0.2).clamp(0.0, 2.0);
    let started = Instant::now();

    let mut builder = state
        .ai_workspace
        .inner
        .proxy_client
        .post(url)
        .timeout(state.ai_workspace.inner.proxy_timeout);

    let payload = match req.provider {
        AiProvider::Anthropic => {
            if let Some(key) = api_key {
                builder = builder.header("x-api-key", key);
            }
            builder = builder.header("anthropic-version", "2023-06-01");
            let msgs: Vec<Value> = req
                .messages
                .iter()
                .map(|m| json!({ "role": m.role, "content": m.content }))
                .collect();
            let mut body = json!({
                "model": model,
                "max_tokens": max_tokens,
                "temperature": temperature,
                "messages": msgs,
            });
            if let Some(sys) = req.system.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                body["system"] = json!(sys);
            }
            body
        }
        AiProvider::Openai
        | AiProvider::Openrouter
        | AiProvider::Ollama
        | AiProvider::OpenaiCompatible => {
            if let Some(key) = api_key {
                builder = builder.bearer_auth(key);
            }
            let mut msgs: Vec<Value> = Vec::with_capacity(req.messages.len() + 1);
            if let Some(sys) = req.system.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                msgs.push(json!({ "role": "system", "content": sys }));
            }
            for m in &req.messages {
                msgs.push(json!({ "role": m.role, "content": m.content }));
            }
            json!({
                "model": model,
                "max_tokens": max_tokens,
                "temperature": temperature,
                "messages": msgs,
            })
        }
        AiProvider::Gemini => {
            if let Some(key) = api_key {
                builder = builder.header("x-goog-api-key", key);
            }
            let contents: Vec<Value> = req
                .messages
                .iter()
                .map(|m| {
                    let role = if m.role == "assistant" { "model" } else { "user" };
                    json!({ "role": role, "parts": [{ "text": m.content }] })
                })
                .collect();
            let mut body = json!({
                "contents": contents,
                "generationConfig": {
                    "temperature": temperature,
                    "maxOutputTokens": max_tokens,
                }
            });
            if let Some(sys) = req.system.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                body["systemInstruction"] = json!({ "parts": [{ "text": sys }] });
            }
            body
        }
    };

    let mut upstream = match builder
        .header("content-type", "application/json")
        .body(payload.to_string())
        .send()
        .await
    {
        Ok(resp) => resp,
        Err(err) => {
            let status = if err.is_timeout() {
                StatusCode::GATEWAY_TIMEOUT
            } else {
                StatusCode::BAD_GATEWAY
            };
            tracing::warn!(
                provider = ?req.provider,
                timeout = err.is_timeout(),
                "ai_workspace proxy upstream request failed"
            );
            return json_error(
                status,
                if err.is_timeout() {
                    "Upstream AI provider timed out"
                } else {
                    "Failed to reach upstream AI provider"
                },
            );
        }
    };

    let upstream_status = upstream.status();
    let max_bytes = state.ai_workspace.inner.proxy_max_bytes;
    let mut buf: Vec<u8> = Vec::new();
    loop {
        match upstream.chunk().await {
            Ok(Some(chunk)) => {
                if buf.len().saturating_add(chunk.len()) > max_bytes {
                    return json_error(
                        StatusCode::BAD_GATEWAY,
                        "Upstream response exceeded 8 MiB limit",
                    );
                }
                buf.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(err) => {
                let status = if err.is_timeout() {
                    StatusCode::GATEWAY_TIMEOUT
                } else {
                    StatusCode::BAD_GATEWAY
                };
                tracing::warn!(
                    provider = ?req.provider,
                    timeout = err.is_timeout(),
                    "ai_workspace proxy upstream response stream failed"
                );
                return json_error(
                    status,
                    if err.is_timeout() {
                        "Upstream AI provider timed out while streaming response"
                    } else {
                        "Upstream AI provider stream interrupted"
                    },
                );
            }
        }
    }

    if !upstream_status.is_success() {
        return json_error(
            StatusCode::BAD_GATEWAY,
            format!("Upstream provider returned HTTP {}", upstream_status.as_u16()),
        );
    }

    let parsed: Value = match serde_json::from_slice(&buf) {
        Ok(v) => v,
        Err(_) => {
            return json_error(
                StatusCode::BAD_GATEWAY,
                "Upstream provider returned invalid JSON",
            );
        }
    };

    let (content, usage) = extract_provider_content(req.provider, &parsed);
    let latency_ms = started.elapsed().as_millis() as u64;

    Json(AiProxyResponse {
        provider: req.provider,
        model: model.to_string(),
        content,
        latency_ms,
        usage,
    })
    .into_response()
}

/// `POST /api/ai/proxy/test`
/// Lightweight, non-billing provider connectivity probe with strict SSRF checks
/// and zero API key logging or persistence.
pub async fn proxy_test_handler(
    State(state): State<AppState>,
    Json(req): Json<AiProxyTestRequest>,
) -> Response {
    let model = req.model.trim();
    if model.is_empty() || model.len() > 128 {
        return json_error(
            StatusCode::BAD_REQUEST,
            "Model identifier must be 1 to 128 characters",
        );
    }

    let url = match resolve_and_validate_proxy_test_url(
        req.provider,
        model,
        req.endpoint_url.as_deref(),
        state.ai_workspace.inner.allow_loopback_for_all,
    ) {
        Ok(u) => u,
        Err(msg) => return json_error(StatusCode::BAD_REQUEST, msg),
    };

    let api_key = req
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let requires_key = matches!(
        req.provider,
        AiProvider::Anthropic | AiProvider::Openai | AiProvider::Gemini | AiProvider::Openrouter
    ) && !state.ai_workspace.inner.allow_loopback_for_all;
    if requires_key && api_key.is_none() {
        return Json(AiProxyTestResponse {
            ok: false,
            status: "missing_key".into(),
            provider: req.provider,
            model: model.to_string(),
            latency_ms: 0,
            http_status: None,
            message: "API key required for cloud provider".into(),
        })
        .into_response();
    }

    let timeout = Duration::from_secs(PROXY_TEST_TIMEOUT_SECS)
        .min(state.ai_workspace.inner.proxy_timeout);
    let started = Instant::now();

    let mut builder = state
        .ai_workspace
        .inner
        .proxy_client
        .get(url)
        .timeout(timeout);

    match req.provider {
        AiProvider::Anthropic => {
            if let Some(key) = api_key {
                builder = builder.header("x-api-key", key);
            }
            builder = builder.header("anthropic-version", "2023-06-01");
        }
        AiProvider::Openai
        | AiProvider::Openrouter
        | AiProvider::Ollama
        | AiProvider::OpenaiCompatible => {
            if let Some(key) = api_key {
                builder = builder.bearer_auth(key);
            }
        }
        AiProvider::Gemini => {
            if let Some(key) = api_key {
                builder = builder.header("x-goog-api-key", key);
            }
        }
    }

    let mut upstream = match builder.send().await {
        Ok(resp) => resp,
        Err(err) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            tracing::warn!(
                provider = ?req.provider,
                timeout = err.is_timeout(),
                "ai_workspace proxy_test upstream probe failed"
            );
            let (status, message) = if err.is_timeout() {
                ("timeout", "Provider probe timed out")
            } else {
                ("unreachable", "Unable to reach provider endpoint")
            };
            return Json(AiProxyTestResponse {
                ok: false,
                status: status.into(),
                provider: req.provider,
                model: model.to_string(),
                latency_ms,
                http_status: None,
                message: message.into(),
            })
            .into_response();
        }
    };

    let code = upstream.status().as_u16();
    let mut read_bytes = 0usize;
    while let Ok(Some(chunk)) = upstream.chunk().await {
        read_bytes = read_bytes.saturating_add(chunk.len());
        if read_bytes >= MAX_PROXY_TEST_RESPONSE_BYTES {
            break;
        }
    }
    let latency_ms = started.elapsed().as_millis() as u64;

    let (ok, status, message) = if upstream.status().is_success() {
        (true, "connected", format!("Connected (HTTP {code})"))
    } else if code == 401 || code == 403 {
        (
            false,
            "auth_error",
            format!("Authentication rejected (HTTP {code})"),
        )
    } else {
        (
            false,
            "http_error",
            format!("Endpoint returned HTTP {code}"),
        )
    };

    Json(AiProxyTestResponse {
        ok,
        status: status.into(),
        provider: req.provider,
        model: model.to_string(),
        latency_ms,
        http_status: Some(code),
        message,
    })
    .into_response()
}

// ============================================================================
// Offline Unit & Integration Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use axum::routing::post;
    use axum::Router;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_app_with_workspace(ws: AiWorkspaceState) -> Router {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-aiws-test-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let state = AppState::new(tmp.join("ui"), tmp.join("cache")).with_ai_workspace(ws);
        crate::build_router(state)
    }

    fn temp_skills_dir(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "cgs-aiws-skills-{tag}-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ))
    }

    async fn read_json(resp: axum::response::Response) -> Value {
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[tokio::test]
    async fn tools_manifest_exposes_all_core_scientific_tools() {
        let app = test_app_with_workspace(AiWorkspaceState::new(temp_skills_dir("tools")));
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/ai/tools")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json(resp).await;
        assert_eq!(body["mcp_compatible"], true);
        let names: Vec<&str> = body["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        for required in [
            "raycast",
            "voigt_fit",
            "tng_spectra",
            "field_map",
            "survey",
            "export",
        ] {
            assert!(names.contains(&required), "missing tool {required}");
        }
    }

    #[tokio::test]
    async fn tasks_create_list_and_cancel_lifecycle() {
        let ws = AiWorkspaceState::new(temp_skills_dir("tasks"));
        let app = test_app_with_workspace(ws);

        let create = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ai/tasks")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "title": "Census TNG50 halo 11",
                            "skill_id": "cgm-absorber-census",
                            "tool": "survey"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create.status(), StatusCode::CREATED);
        let created = read_json(create).await;
        let task_id = created["task"]["id"].as_str().unwrap().to_string();
        assert_eq!(created["task"]["status"], "running");

        let list = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/ai/tasks")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(list.status(), StatusCode::OK);
        let listed = read_json(list).await;
        assert_eq!(listed["tasks"].as_array().unwrap().len(), 1);

        let cancel = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/ai/tasks/{task_id}/cancel"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cancel.status(), StatusCode::OK);
        let cancelled = read_json(cancel).await;
        assert_eq!(cancelled["task"]["status"], "cancelled");
        assert!(cancelled["task"]["tool_trace"].as_array().unwrap().len() >= 2);

        let missing = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ai/tasks/task-99999/cancel")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn artifacts_auto_version_and_filter_by_task() {
        let app = test_app_with_workspace(AiWorkspaceState::new(temp_skills_dir("artifacts")));

        for (task_id, content) in [("task-1", "ion,logN\nHI,15.2\n"), ("task-1", "ion,logN\nHI,15.4\n")] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/ai/artifacts")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "name": "voigt_components.csv",
                                "format": "csv",
                                "task_id": task_id,
                                "content": content
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::CREATED);
        }

        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/ai/artifacts?task_id=task-1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json(resp).await;
        let arts = body["artifacts"].as_array().unwrap();
        assert_eq!(arts.len(), 2);
        assert_eq!(arts[0]["version"], 1);
        assert_eq!(arts[1]["version"], 2);
    }

    #[tokio::test]
    async fn skills_load_builtins_save_user_markdown_and_block_traversal() {
        let dir = temp_skills_dir("skills");
        let app = test_app_with_workspace(AiWorkspaceState::new(dir.clone()));

        let initial = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/ai/skills")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(initial.status(), StatusCode::OK);
        let init_json = read_json(initial).await;
        let ids: Vec<&str> = init_json["skills"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|s| s["id"].as_str())
            .collect();
        for builtin in [
            "cgm-absorber-census",
            "tng-salsa-compare",
            "voigt-doublet-deblend",
        ] {
            assert!(ids.contains(&builtin), "missing builtin skill {builtin}");
        }

        for bad_slug in ["../etc/passwd", "foo/bar", "foo\\bar", ".hidden", "UpperCase"] {
            let bad = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/ai/skills")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({ "id": bad_slug, "body": "# Nope" }).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                bad.status(),
                StatusCode::BAD_REQUEST,
                "slug {bad_slug} should be rejected"
            );
        }

        let save = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ai/skills")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "id": "custom-ovi-audit",
                            "title": "O VI Audit",
                            "description": "Audit warm-hot gas sightlines",
                            "tools": ["raycast", "voigt_fit"],
                            "body": "# O VI Audit\nCheck 1032/1038 doublet ratio."
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(save.status(), StatusCode::CREATED);

        let after = app
            .oneshot(
                Request::builder()
                    .uri("/api/ai/skills")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let after_json = read_json(after).await;
        assert!(after_json["skills"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["id"] == "custom-ovi-audit" && s["source"] == "user"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn automations_list_and_create_rule() {
        let app = test_app_with_workspace(AiWorkspaceState::new(temp_skills_dir("auto")));

        let save = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ai/automations")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "name": "Manual Voigt Pipeline",
                            "trigger": "manual_pipeline",
                            "enabled": true,
                            "require_confirmation": false,
                            "steps": [{ "kind": "skill", "target": "voigt-doublet-deblend" }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(save.status(), StatusCode::CREATED);

        let list = app
            .oneshot(
                Request::builder()
                    .uri("/api/ai/automations")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let body = read_json(list).await;
        assert!(body["automations"].as_array().unwrap().len() >= 3);
    }

    #[test]
    fn proxy_url_validator_blocks_ssrf_and_credentials() {
        assert!(resolve_and_validate_proxy_url(
            AiProvider::Ollama,
            "llama3",
            Some("http://169.254.169.254/latest/meta-data"),
            false
        )
        .is_err());
        assert!(resolve_and_validate_proxy_url(
            AiProvider::OpenaiCompatible,
            "local",
            Some("http://10.0.0.5:8080/v1/chat/completions"),
            false
        )
        .is_err());
        assert!(resolve_and_validate_proxy_url(
            AiProvider::Anthropic,
            "claude-sonnet-4-5",
            Some("https://evil.example.com/v1/messages"),
            false
        )
        .is_err());
        assert!(resolve_and_validate_proxy_url(
            AiProvider::Ollama,
            "llama3",
            Some("http://user:pass@127.0.0.1:11434/v1/chat/completions"),
            false
        )
        .is_err());
        assert!(resolve_and_validate_proxy_url(
            AiProvider::Ollama,
            "llama3",
            Some("http://127.0.0.1:11434/v1/chat/completions"),
            false
        )
        .is_ok());
    }

    #[test]
    fn proxy_request_debug_redacts_api_key() {
        let req = AiProxyRequest {
            provider: AiProvider::Anthropic,
            model: "claude-sonnet-4-5".into(),
            endpoint_url: None,
            api_key: Some("sk-ant-super-secret-value".into()),
            system: Some("secret system".into()),
            messages: vec![ProxyMessage {
                role: "user".into(),
                content: "secret prompt".into(),
            }],
            temperature: Some(0.1),
            max_tokens: Some(256),
        };
        let formatted = format!("{req:?}");
        assert!(!formatted.contains("sk-ant-super-secret-value"));
        assert!(!formatted.contains("secret prompt"));
        assert!(formatted.contains("[REDACTED]"));
    }

    #[tokio::test]
    async fn proxy_relays_mocked_upstream_and_enforces_size_cap() {
        let mock_router = Router::new()
            .route(
                "/v1/chat/completions",
                post(|| async {
                    Json(json!({
                        "choices": [{ "message": { "content": "Mocked CGM analysis complete." } }],
                        "usage": { "prompt_tokens": 12, "completion_tokens": 6 }
                    }))
                }),
            )
            .route(
                "/v1/oversized",
                post(|| async { "x".repeat(2048) }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, mock_router).await;
        });

        let ws = AiWorkspaceState::with_proxy_test_config(
            temp_skills_dir("proxy"),
            Duration::from_secs(5),
            1024,
            true,
        );
        let app = test_app_with_workspace(ws);

        let ok_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ai/proxy")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "provider": "ollama",
                            "model": "qwen2.5",
                            "endpoint_url": format!("http://{addr}/v1/chat/completions"),
                            "messages": [{ "role": "user", "content": "Analyze O VI" }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_resp.status(), StatusCode::OK);
        let ok_json = read_json(ok_resp).await;
        assert_eq!(ok_json["content"], "Mocked CGM analysis complete.");

        let big_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ai/proxy")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "provider": "ollama",
                            "model": "qwen2.5",
                            "endpoint_url": format!("http://{addr}/v1/oversized"),
                            "messages": [{ "role": "user", "content": "Too large" }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(big_resp.status(), StatusCode::BAD_GATEWAY);

        handle.abort();
    }

    #[tokio::test]
    async fn skills_reject_assembled_markdown_exceeding_max_skill_bytes() {
        let dir = temp_skills_dir("skills-assembled-limit");
        let app = test_app_with_workspace(AiWorkspaceState::new(dir.clone()));

        // Body alone fits under MAX_SKILL_BYTES, but prepended frontmatter pushes final payload over limit.
        let near_limit_body = "a".repeat(MAX_SKILL_BYTES - 16);
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ai/skills")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "id": "oversized-assembled",
                            "title": "Oversized Assembled Skill Title",
                            "description": "Frontmatter pushes total assembled Markdown above 256 KiB",
                            "tools": ["raycast", "voigt_fit"],
                            "body": near_limit_body
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
        assert!(
            !dir.join("oversized-assembled.md").exists(),
            "oversized assembled skill must not be written to disk"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn proxy_handles_mid_stream_timeout_and_disconnect_explicitly() {
        use tokio::io::AsyncWriteExt;

        // 1. Mid-stream timeout: server sends HTTP 200 headers + partial JSON body with a larger
        // Content-Length, then stalls past the proxy timeout.
        let timeout_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let timeout_addr = timeout_listener.local_addr().unwrap();
        let timeout_server = tokio::spawn(async move {
            if let Ok((mut sock, _)) = timeout_listener.accept().await {
                let mut req_buf = [0u8; 2048];
                let _ = tokio::io::AsyncReadExt::read(&mut sock, &mut req_buf).await;
                let partial = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 512\r\n\r\n{\"choices\":[";
                let _ = sock.write_all(partial).await;
                let _ = sock.flush().await;
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
        });

        // 2. Mid-stream abrupt disconnect: server promises Content-Length: 512, sends valid-looking
        // partial bytes, then immediately closes TCP connection.
        let reset_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let reset_addr = reset_listener.local_addr().unwrap();
        let reset_server = tokio::spawn(async move {
            if let Ok((mut sock, _)) = reset_listener.accept().await {
                let mut req_buf = [0u8; 2048];
                let _ = tokio::io::AsyncReadExt::read(&mut sock, &mut req_buf).await;
                let partial = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 512\r\n\r\n{\"choices\":[{\"message\":{\"content\":\"hi\"}}]}";
                let _ = sock.write_all(partial).await;
                let _ = sock.shutdown().await;
            }
        });

        let ws = AiWorkspaceState::with_proxy_test_config(
            temp_skills_dir("proxy-stream-err"),
            Duration::from_millis(250),
            64 * 1024,
            true,
        );
        let app = test_app_with_workspace(ws);

        let timeout_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ai/proxy")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "provider": "ollama",
                            "model": "qwen2.5",
                            "endpoint_url": format!("http://{timeout_addr}/v1/chat/completions"),
                            "messages": [{ "role": "user", "content": "Mid-stream timeout" }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(timeout_resp.status(), StatusCode::GATEWAY_TIMEOUT);
        let timeout_json = read_json(timeout_resp).await;
        assert!(
            timeout_json["error"]
                .as_str()
                .unwrap_or_default()
                .contains("timed out"),
            "expected timeout error message, got {timeout_json}"
        );

        let disconnect_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ai/proxy")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "provider": "ollama",
                            "model": "qwen2.5",
                            "endpoint_url": format!("http://{reset_addr}/v1/chat/completions"),
                            "messages": [{ "role": "user", "content": "Mid-stream disconnect" }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(disconnect_resp.status(), StatusCode::BAD_GATEWAY);
        let disconnect_json = read_json(disconnect_resp).await;
        assert!(
            disconnect_json["error"]
                .as_str()
                .unwrap_or_default()
                .contains("stream interrupted"),
            "expected stream interrupted error (not JSON parse fallback), got {disconnect_json}"
        );

        timeout_server.abort();
        reset_server.abort();
    }

    #[test]
    fn openrouter_and_proxy_test_url_validation() {
        assert!(resolve_and_validate_proxy_url(
            AiProvider::Openrouter,
            "anthropic/claude-sonnet-4",
            None,
            false,
        )
        .is_ok());
        assert!(resolve_and_validate_proxy_url(
            AiProvider::Openrouter,
            "anthropic/claude-sonnet-4",
            Some("https://evil.example/api/v1/chat/completions"),
            false,
        )
        .is_err());

        let probe_anthropic = resolve_and_validate_proxy_test_url(
            AiProvider::Anthropic,
            "claude-sonnet-4-20250514",
            Some("https://api.anthropic.com"),
            false,
        )
        .unwrap();
        assert_eq!(probe_anthropic.as_str(), "https://api.anthropic.com/v1/models");

        let probe_openrouter = resolve_and_validate_proxy_test_url(
            AiProvider::Openrouter,
            "anthropic/claude-sonnet-4",
            Some("https://openrouter.ai/api/v1"),
            false,
        )
        .unwrap();
        assert_eq!(probe_openrouter.as_str(), "https://openrouter.ai/api/v1/models");

        assert!(resolve_and_validate_proxy_test_url(
            AiProvider::Openai,
            "gpt-4.1",
            Some("https://user:pass@api.openai.com/v1"),
            false,
        )
        .is_err());
    }

    #[tokio::test]
    async fn proxy_test_handler_handles_missing_key_ssrf_and_loopback_probe() {
        let dir = temp_skills_dir("proxy-test");
        let app = test_app_with_workspace(AiWorkspaceState::new(dir));

        // 1. Missing key for cloud provider returns ok: false, status: "missing_key"
        let missing_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ai/proxy/test")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "provider": "openrouter",
                            "model": "anthropic/claude-sonnet-4",
                            "endpoint_url": "https://openrouter.ai/api/v1"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing_resp.status(), StatusCode::OK);
        let missing_json = read_json(missing_resp).await;
        assert_eq!(missing_json["ok"], false);
        assert_eq!(missing_json["status"], "missing_key");

        // 2. SSRF host rejected with 400
        let ssrf_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ai/proxy/test")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "provider": "ollama",
                            "model": "llama3.1:8b",
                            "endpoint_url": "http://169.254.169.254/latest/meta-data"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ssrf_resp.status(), StatusCode::BAD_REQUEST);

        // 3. Local loopback Ollama probe succeeds with 200 OK
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let mock_server = tokio::spawn(async move {
            let mock_router = axum::Router::new().route(
                "/v1/models",
                axum::routing::get(|| async { Json(json!({ "data": [{ "id": "llama3.1:8b" }] })) }),
            );
            let _ = axum::serve(listener, mock_router).await;
        });

        let ok_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ai/proxy/test")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "provider": "ollama",
                            "model": "llama3.1:8b",
                            "endpoint_url": format!("http://{addr}/v1")
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_resp.status(), StatusCode::OK);
        let ok_json = read_json(ok_resp).await;
        assert_eq!(ok_json["ok"], true);
        assert_eq!(ok_json["status"], "connected");
        assert_eq!(ok_json["http_status"], 200);
        mock_server.abort();
    }
}
