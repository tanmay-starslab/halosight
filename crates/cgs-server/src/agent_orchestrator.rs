//! Phase A5: Astro-Orca Multi-Agent Science DAG Orchestrator (`cgs-server`).
//!
//! Provides a directed acyclic graph (DAG) execution engine for multi-step
//! astrophysics workflows with:
//! - Kahn's topological sort and strict cycle rejection (HTTP 400).
//! - Ready-node scheduling respecting upstream dependency completion.
//! - Human-in-the-loop approval gates (`pending_approval` -> approve/reject).
//! - Worker status tracking (`idle`, `running`, `waiting_approval`, `completed`, `failed`, `cancelled`).
//! - Upstream-to-downstream artifact handoff across DAG edges.
//! - Three built-in astrophysics starter pipeline templates.

use axum::{
    extract::{rejection::JsonRejection, Path, State},
    http::StatusCode,
    Json,
};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::ops::Deref;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex, RwLock,
};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::slurm_cluster::{
    self, SbatchPreviewRequest, SlurmClusterState, SlurmDispatchOutcome, SUPPORTED_TOOLKITS,
};
use crate::AppState;

const MAX_DAGS_STORED: usize = 64;
const MAX_NODES_PER_DAG: usize = 64;
const MAX_EDGES_PER_DAG: usize = 256;
const MAX_NODE_ID_LEN: usize = 64;
const MAX_SHORT_FIELD_LEN: usize = 256;
const MAX_TEXT_FIELD_LEN: usize = 2048;
const MAX_NODE_PARAMS_BYTES: usize = 16 * 1024;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkerState {
    Idle,
    Running,
    WaitingApproval,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeStatus {
    Pending,
    Ready,
    Running,
    PendingApproval,
    Completed,
    Failed,
    Rejected,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalDecision {
    Pending,
    Approved,
    Rejected,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApprovalGate {
    pub required: bool,
    pub prompt: String,
    #[serde(default = "default_approval_decision")]
    pub status: ApprovalDecision,
    #[serde(default)]
    pub decided_by: Option<String>,
    #[serde(default)]
    pub decided_at_ms: Option<u64>,
    #[serde(default)]
    pub note: Option<String>,
}

fn default_approval_decision() -> ApprovalDecision {
    ApprovalDecision::Pending
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NodeArtifact {
    pub id: String,
    pub node_id: String,
    pub name: String,
    pub kind: String,
    pub mime_type: String,
    pub summary: String,
    pub payload: Value,
    pub produced_at_ms: u64,
}

/// Reference-counted wrapper around [`NodeArtifact`] to avoid O(E) deep cloning
/// of artifact payloads across downstream DAG edges and `GET /api/orchestrator/dags`.
#[derive(Debug, Clone)]
pub struct SharedArtifact(pub Arc<NodeArtifact>);

impl SharedArtifact {
    pub fn new(artifact: NodeArtifact) -> Self {
        Self(Arc::new(artifact))
    }
}

impl Deref for SharedArtifact {
    type Target = NodeArtifact;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl Serialize for SharedArtifact {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        self.0.as_ref().serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for SharedArtifact {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        NodeArtifact::deserialize(deserializer).map(Self::new)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionTarget {
    #[default]
    Local,
    Slurm,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionMode {
    #[default]
    Simulated,
    Live,
}

fn default_slurm_partition() -> String {
    "public".to_string()
}

fn default_slurm_cpus() -> u32 {
    8
}

fn default_slurm_mem_gb() -> u32 {
    32
}

fn default_slurm_walltime() -> String {
    "02:00:00".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SlurmJobSpec {
    #[serde(default = "default_slurm_partition")]
    pub partition: String,
    #[serde(default = "default_slurm_cpus", alias = "cpus_per_task")]
    pub cpus: u32,
    #[serde(default = "default_slurm_mem_gb")]
    pub mem_gb: u32,
    #[serde(default)]
    pub gpus: u32,
    #[serde(default = "default_slurm_walltime")]
    pub walltime: String,
    #[serde(default)]
    pub toolkit: String,
    #[serde(default)]
    pub nodes: Option<u32>,
    #[serde(default)]
    pub ntasks_per_node: Option<u32>,
    #[serde(default)]
    pub account: Option<String>,
    #[serde(default)]
    pub qos: Option<String>,
    #[serde(default)]
    pub gpu_type: Option<String>,
    #[serde(default)]
    pub job_name: Option<String>,
    #[serde(default)]
    pub output_dir: Option<String>,
    #[serde(default)]
    pub working_dir: Option<String>,
    #[serde(default)]
    pub input_path: Option<String>,
    #[serde(default)]
    pub modules: Option<Vec<String>>,
    #[serde(default)]
    pub conda_env: Option<String>,
    #[serde(default)]
    pub extra_args: Option<Vec<String>>,
    #[serde(default)]
    pub python_command: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DagNode {
    pub id: String,
    pub label: String,
    pub tool: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub params: Value,
    #[serde(default)]
    pub execution_target: ExecutionTarget,
    #[serde(default)]
    pub slurm_spec: Option<SlurmJobSpec>,
    #[serde(default)]
    pub slurm_job_id: Option<String>,
    #[serde(default)]
    pub slurm_status: Option<String>,
    #[serde(default)]
    pub slurm_script_path: Option<String>,
    pub status: NodeStatus,
    pub worker_state: WorkerState,
    #[serde(default)]
    pub approval_gate: Option<ApprovalGate>,
    #[serde(default)]
    pub input_artifacts: Vec<SharedArtifact>,
    #[serde(default)]
    pub output_artifact: Option<SharedArtifact>,
    #[serde(default)]
    pub started_at_ms: Option<u64>,
    #[serde(default)]
    pub completed_at_ms: Option<u64>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DagEdge {
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub artifact_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutionLogEntry {
    pub timestamp_ms: u64,
    pub node_id: Option<String>,
    pub event: String,
    pub message: String,
}

/// Maximum number of retained `ExecutionLogEntry` items per `WorkflowDag` (AUDIT53B-07).
pub const MAX_EXECUTION_LOG_ENTRIES: usize = 500;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowDag {
    pub id: String,
    pub name: String,
    pub description: String,
    #[serde(default)]
    pub template_id: Option<String>,
    #[serde(default)]
    pub execution_mode: ExecutionMode,
    pub status: WorkerState,
    pub worker_state: WorkerState,
    pub nodes: Vec<DagNode>,
    pub edges: Vec<DagEdge>,
    pub topological_order: Vec<String>,
    pub ready_nodes: Vec<String>,
    pub execution_log: Vec<ExecutionLogEntry>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

impl WorkflowDag {
    /// Append an execution log entry while bounding `execution_log` to
    /// `MAX_EXECUTION_LOG_ENTRIES` by draining the oldest entries when at capacity.
    pub fn push_log(&mut self, entry: ExecutionLogEntry) {
        if self.execution_log.len() >= MAX_EXECUTION_LOG_ENTRIES {
            let drain_count = self.execution_log.len() - MAX_EXECUTION_LOG_ENTRIES + 1;
            self.execution_log.drain(0..drain_count);
        }
        self.execution_log.push(entry);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DagTemplateNodeSpec {
    pub id: String,
    pub label: String,
    pub tool: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub params: Value,
    #[serde(default)]
    pub execution_target: ExecutionTarget,
    #[serde(default)]
    pub slurm_spec: Option<SlurmJobSpec>,
    #[serde(default)]
    pub approval_gate: Option<ApprovalGateSpec>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApprovalGateSpec {
    #[serde(default = "default_true")]
    pub required: bool,
    pub prompt: String,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DagTemplate {
    pub id: String,
    pub name: String,
    pub domain: String,
    pub description: String,
    #[serde(default)]
    pub default_execution_mode: ExecutionMode,
    #[serde(default)]
    pub live_compatible: bool,
    pub nodes: Vec<DagTemplateNodeSpec>,
    pub edges: Vec<DagEdge>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateDagRequest {
    #[serde(default)]
    pub template_id: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub execution_mode: Option<ExecutionMode>,
    #[serde(default)]
    pub nodes: Option<Vec<DagTemplateNodeSpec>>,
    #[serde(default)]
    pub edges: Option<Vec<DagEdge>>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ApproveNodeRequest {
    pub approved: bool,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub decided_by: Option<String>,
    #[serde(default = "default_true")]
    pub auto_resume: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RetryNodeRequest {
    #[serde(default)]
    pub params: Option<Value>,
    #[serde(default = "default_true")]
    pub auto_resume: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DagValidationError {
    EmptyDag,
    TooManyNodes(usize),
    TooManyEdges(usize),
    EmptyNodeId,
    InvalidNodeId(String),
    EmptyTool(String),
    FieldTooLong { field: String, max_len: usize },
    DuplicateNodeId(String),
    UnknownEdgeEndpoint { from: String, to: String },
    SelfLoop(String),
    CycleDetected { cycle_nodes: Vec<String> },
}

impl DagValidationError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::EmptyDag => "EMPTY_DAG",
            Self::TooManyNodes(_) => "TOO_MANY_NODES",
            Self::TooManyEdges(_) => "TOO_MANY_EDGES",
            Self::EmptyNodeId => "EMPTY_NODE_ID",
            Self::InvalidNodeId(_) => "INVALID_NODE_ID",
            Self::EmptyTool(_) => "EMPTY_TOOL",
            Self::FieldTooLong { .. } => "FIELD_TOO_LONG",
            Self::DuplicateNodeId(_) => "DUPLICATE_NODE_ID",
            Self::UnknownEdgeEndpoint { .. } => "UNKNOWN_EDGE_ENDPOINT",
            Self::SelfLoop(_) => "SELF_LOOP",
            Self::CycleDetected { .. } => "CYCLE_DETECTED",
        }
    }

    pub fn message(&self) -> String {
        match self {
            Self::EmptyDag => "Workflow DAG must contain at least one node.".to_string(),
            Self::TooManyNodes(n) => {
                format!("Workflow DAG exceeds maximum node limit ({n} > {MAX_NODES_PER_DAG}).")
            }
            Self::TooManyEdges(n) => {
                format!("Workflow DAG exceeds maximum edge limit ({n} > {MAX_EDGES_PER_DAG}).")
            }
            Self::EmptyNodeId => "Every DAG node must have a non-empty id.".to_string(),
            Self::InvalidNodeId(id) => format!(
                "Invalid DAG node id '{id}': must be 1..={MAX_NODE_ID_LEN} URL-safe ASCII characters [A-Za-z0-9._-] without '..'."
            ),
            Self::EmptyTool(id) => {
                format!("DAG node '{id}' must specify a non-empty tool name.")
            }
            Self::FieldTooLong { field, max_len } => {
                format!("DAG field '{field}' exceeds maximum length ({max_len} characters).")
            }
            Self::DuplicateNodeId(id) => format!("Duplicate DAG node id '{id}'."),
            Self::UnknownEdgeEndpoint { from, to } => {
                format!("Edge '{from}' -> '{to}' references an unknown node id.")
            }
            Self::SelfLoop(id) => format!("Self-loop detected on node '{id}'."),
            Self::CycleDetected { cycle_nodes } => format!(
                "Cycle detected in workflow DAG via Kahn's topological sort; involved nodes: {}",
                cycle_nodes.join(", ")
            ),
        }
    }
}

fn is_valid_node_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_NODE_ID_LEN
        && !id.contains("..")
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// Validate a workflow DAG and compute a deterministic topological ordering using
/// Kahn's algorithm. Rejects cycles, self-loops, unknown endpoints, and duplicate IDs.
pub fn kahn_topological_sort(
    nodes: &[DagNode],
    edges: &[DagEdge],
) -> Result<Vec<String>, DagValidationError> {
    if nodes.is_empty() {
        return Err(DagValidationError::EmptyDag);
    }
    if nodes.len() > MAX_NODES_PER_DAG {
        return Err(DagValidationError::TooManyNodes(nodes.len()));
    }
    if edges.len() > MAX_EDGES_PER_DAG {
        return Err(DagValidationError::TooManyEdges(edges.len()));
    }

    let mut node_index: HashMap<&str, usize> = HashMap::with_capacity(nodes.len());
    for (idx, node) in nodes.iter().enumerate() {
        let id = node.id.trim();
        if id.is_empty() {
            return Err(DagValidationError::EmptyNodeId);
        }
        if !is_valid_node_id(id) {
            return Err(DagValidationError::InvalidNodeId(id.to_string()));
        }
        if node.tool.trim().is_empty() {
            return Err(DagValidationError::EmptyTool(id.to_string()));
        }
        if node.description.len() > MAX_TEXT_FIELD_LEN {
            return Err(DagValidationError::FieldTooLong {
                field: format!("nodes.{id}.description"),
                max_len: MAX_TEXT_FIELD_LEN,
            });
        }
        if let Some(gate) = &node.approval_gate {
            if gate.prompt.len() > MAX_TEXT_FIELD_LEN {
                return Err(DagValidationError::FieldTooLong {
                    field: format!("nodes.{id}.approval_gate.prompt"),
                    max_len: MAX_TEXT_FIELD_LEN,
                });
            }
        }
        if node_index.insert(id, idx).is_some() {
            return Err(DagValidationError::DuplicateNodeId(id.to_string()));
        }
    }

    let mut in_degree: Vec<usize> = vec![0; nodes.len()];
    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); nodes.len()];
    let mut seen_edges: HashSet<(usize, usize)> = HashSet::with_capacity(edges.len());

    for edge in edges {
        let from_id = edge.from.trim();
        let to_id = edge.to.trim();
        let (Some(&u), Some(&v)) = (node_index.get(from_id), node_index.get(to_id)) else {
            return Err(DagValidationError::UnknownEdgeEndpoint {
                from: edge.from.clone(),
                to: edge.to.clone(),
            });
        };
        if u == v {
            return Err(DagValidationError::SelfLoop(from_id.to_string()));
        }
        if seen_edges.insert((u, v)) {
            adj[u].push(v);
            in_degree[v] += 1;
        }
    }

    let mut queue: VecDeque<usize> = VecDeque::new();
    for (idx, &deg) in in_degree.iter().enumerate() {
        if deg == 0 {
            queue.push_back(idx);
        }
    }

    let mut order: Vec<String> = Vec::with_capacity(nodes.len());
    while let Some(u) = queue.pop_front() {
        order.push(nodes[u].id.clone());
        for &v in &adj[u] {
            in_degree[v] -= 1;
            if in_degree[v] == 0 {
                queue.push_back(v);
            }
        }
    }

    if order.len() != nodes.len() {
        let cycle_nodes: Vec<String> = in_degree
            .iter()
            .enumerate()
            .filter(|(_, &deg)| deg > 0)
            .map(|(idx, _)| nodes[idx].id.clone())
            .collect();
        return Err(DagValidationError::CycleDetected { cycle_nodes });
    }

    Ok(order)
}

/// Built-in astrophysics starter DAG templates.
pub fn builtin_templates() -> Vec<DagTemplate> {
    vec![
        DagTemplate {
            id: "cgm-sightline-voigt-cloudy".to_string(),
            name: "CGM Sightline-to-Voigt-to-CLOUDY Pipeline".to_string(),
            domain: "Circumgalactic Medium Spectroscopy".to_string(),
            description: "End-to-end synthetic sightline workflow: yt LightRay extraction, Trident HST/COS synthetic spectrum, VoigtFit component decomposition (with human approval gate), CLOUDY photoionization inversion, and publication figure assembly.".to_string(),
            default_execution_mode: ExecutionMode::Simulated,
            live_compatible: false,
            nodes: vec![
                DagTemplateNodeSpec {
                    id: "yt-ray".to_string(),
                    label: "yt LightRay Extraction".to_string(),
                    tool: "yt".to_string(),
                    role: "Simulation Ray Worker".to_string(),
                    description: "Cast a 150 kpc impact-parameter sightline through the cosmological halo and sample T, n_H, Z, and v_los.".to_string(),
                    params: json!({
                        "impact_parameter_kpc": 75.0,
                        "redshift": 0.25,
                        "fields": ["temperature", "H_nuclei_density", "metallicity", "los_velocity"]
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: None,
                },
                DagTemplateNodeSpec {
                    id: "trident-cos".to_string(),
                    label: "Trident COS Spectrum".to_string(),
                    tool: "trident".to_string(),
                    role: "Synthetic Spectrograph Worker".to_string(),
                    description: "Synthesize HST/COS G130M+G160M absorption profiles for H I, O VI, C IV, and Si III with instrument LSF and SNR=25.".to_string(),
                    params: json!({
                        "instrument": "COS-G130M",
                        "snr": 25.0,
                        "ions": ["H I", "O VI", "C IV", "Si III"]
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: None,
                },
                DagTemplateNodeSpec {
                    id: "voigtfit-components".to_string(),
                    label: "VoigtFit Components".to_string(),
                    tool: "voigtfit".to_string(),
                    role: "Line Profile Fitter".to_string(),
                    description: "Decompose blended CGM absorption troughs into multi-component Voigt profiles (log N, b, v_c) and estimate chi-squared.".to_string(),
                    params: json!({
                        "max_components": 4,
                        "tie_kinematics": true
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: Some(ApprovalGateSpec {
                        required: true,
                        prompt: "Review VoigtFit component count, column densities, and Doppler b-parameters before running CLOUDY photoionization inversion.".to_string(),
                    }),
                },
                DagTemplateNodeSpec {
                    id: "cloudy-ionization".to_string(),
                    label: "CLOUDY Ionization Model".to_string(),
                    tool: "cloudy".to_string(),
                    role: "Photoionization Solver".to_string(),
                    description: "Invert observed ionic column density ratios against HM12/FG20 UV background CLOUDY grids to infer log U, log n_H, and [Z/H].".to_string(),
                    params: json!({
                        "uvb": "FG20",
                        "log_nH_grid": [-5.0, -1.0],
                        "metallicity_prior": [-2.5, 0.5]
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: None,
                },
                DagTemplateNodeSpec {
                    id: "publication-figure".to_string(),
                    label: "Publication Figure".to_string(),
                    tool: "figure".to_string(),
                    role: "Publication Composer".to_string(),
                    description: "Assemble a multi-panel velocity-stack spectrum + CLOUDY ionization posterior figure ready for ApJ/MNRAS.".to_string(),
                    params: json!({
                        "journal_preset": "ApJ-2col",
                        "format": "pdf+png"
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: None,
                },
            ],
            edges: vec![
                DagEdge {
                    from: "yt-ray".to_string(),
                    to: "trident-cos".to_string(),
                    artifact_key: Some("sightline_ray_profile".to_string()),
                },
                DagEdge {
                    from: "trident-cos".to_string(),
                    to: "voigtfit-components".to_string(),
                    artifact_key: Some("synthetic_cos_spectrum".to_string()),
                },
                DagEdge {
                    from: "voigtfit-components".to_string(),
                    to: "cloudy-ionization".to_string(),
                    artifact_key: Some("voigt_component_table".to_string()),
                },
                DagEdge {
                    from: "voigtfit-components".to_string(),
                    to: "publication-figure".to_string(),
                    artifact_key: Some("voigt_overlay_curves".to_string()),
                },
                DagEdge {
                    from: "cloudy-ionization".to_string(),
                    to: "publication-figure".to_string(),
                    artifact_key: Some("cloudy_posterior_contours".to_string()),
                },
            ],
        },
        DagTemplate {
            id: "jwst-highz-sed-spec".to_string(),
            name: "JWST High-z Galaxy SED & Spectroscopy Pipeline".to_string(),
            domain: "High-Redshift Extragalactic".to_string(),
            description: "Joint spectroscopic and panchromatic SED pipeline for z > 6 galaxies: msaexp NIRSpec extraction, grizli NIRCam grism line mapping, GalaPy/DSPS forward SED modeling (with human approval gate), and Prospector Bayesian SFH posterior.".to_string(),
            default_execution_mode: ExecutionMode::Simulated,
            live_compatible: false,
            nodes: vec![
                DagTemplateNodeSpec {
                    id: "msaexp-extract".to_string(),
                    label: "msaexp Extraction".to_string(),
                    tool: "msaexp".to_string(),
                    role: "NIRSpec Reduction Worker".to_string(),
                    description: "Extract optimal 1D/2D JWST NIRSpec PRISM and G395M spectra with slit-loss correction.".to_string(),
                    params: json!({
                        "grating": "PRISM/CLEAR",
                        "z_init": 7.42
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: None,
                },
                DagTemplateNodeSpec {
                    id: "grizli-grism".to_string(),
                    label: "grizli Grism".to_string(),
                    tool: "grizli".to_string(),
                    role: "WFSS Grism Worker".to_string(),
                    description: "Model NIRCam WFSS contamination and extract spatially resolved [O III] + H-beta emission-line maps.".to_string(),
                    params: json!({
                        "filter": "F444W",
                        "lines": ["OIII-5007", "Hbeta"]
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: None,
                },
                DagTemplateNodeSpec {
                    id: "galapy-dsps-sed".to_string(),
                    label: "GalaPy / DSPS SED".to_string(),
                    tool: "galapy_dsps".to_string(),
                    role: "Panchromatic SED Worker".to_string(),
                    description: "Generate differentiable UV-to-FIR stellar + nebular + dust SED grids combining GalaPy and DSPS.".to_string(),
                    params: json!({
                        "imf": "Chabrier",
                        "dust_law": "Calzetti",
                        "nebular": true
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: Some(ApprovalGateSpec {
                        required: true,
                        prompt: "Verify spectroscopic redshift, dust attenuation law, and nebular line flux calibration before launching Prospector posterior sampling.".to_string(),
                    }),
                },
                DagTemplateNodeSpec {
                    id: "prospector-posterior".to_string(),
                    label: "Prospector Posterior".to_string(),
                    tool: "prospector".to_string(),
                    role: "Bayesian SFH Sampler".to_string(),
                    description: "Run nested sampling over non-parametric star formation history, stellar mass, dust optical depth, and ionization parameter on Slurm HPC.".to_string(),
                    params: json!({
                        "sampler": "dynesty",
                        "sfh_bins": 6
                    }),
                    execution_target: ExecutionTarget::Slurm,
                    slurm_spec: Some(SlurmJobSpec {
                        partition: "public".to_string(),
                        cpus: 16,
                        mem_gb: 48,
                        gpus: 0,
                        walltime: "08:00:00".to_string(),
                        toolkit: "prospector".to_string(),
                        nodes: Some(1),
                        job_name: Some("hs_prospector_posterior".to_string()),
                        input_path: Some("run_prospector.py".to_string()),
                        ..Default::default()
                    }),
                    approval_gate: Some(ApprovalGateSpec {
                        required: true,
                        prompt: "Review validated Prospector sbatch script and HPC resource allocation (16 CPUs, 48 GB RAM, 08:00:00) before dispatching to Slurm.".to_string(),
                    }),
                },
            ],
            edges: vec![
                DagEdge {
                    from: "msaexp-extract".to_string(),
                    to: "grizli-grism".to_string(),
                    artifact_key: Some("nirspec_1d_redshift".to_string()),
                },
                DagEdge {
                    from: "msaexp-extract".to_string(),
                    to: "galapy-dsps-sed".to_string(),
                    artifact_key: Some("nirspec_continuum_flux".to_string()),
                },
                DagEdge {
                    from: "grizli-grism".to_string(),
                    to: "galapy-dsps-sed".to_string(),
                    artifact_key: Some("grism_emission_fluxes".to_string()),
                },
                DagEdge {
                    from: "galapy-dsps-sed".to_string(),
                    to: "prospector-posterior".to_string(),
                    artifact_key: Some("panchromatic_sed_priors".to_string()),
                },
            ],
        },
        DagTemplate {
            id: "galactic-halo-dynamics-stream".to_string(),
            name: "Galactic Halo Dynamics & Stream Pipeline".to_string(),
            domain: "Galactic Dynamics & Dark Matter".to_string(),
            description: "Action-angle halo potential to tidal stream perturbation workflow: Agama potential multipole expansion, galax orbit and stream integration (with human approval gate), and halox HMF subhalo perturbation comparison.".to_string(),
            default_execution_mode: ExecutionMode::Simulated,
            live_compatible: false,
            nodes: vec![
                DagTemplateNodeSpec {
                    id: "agama-potential".to_string(),
                    label: "Agama Potential".to_string(),
                    tool: "agama".to_string(),
                    role: "Potential & Action Worker".to_string(),
                    description: "Construct a multi-component Milky Way NFW halo + Miyamoto-Nagai disk + bulge potential and Staeckel fudge action map.".to_string(),
                    params: json!({
                        "m_vir_msun": 1.15e12,
                        "concentration": 12.0,
                        "disk_mass_msun": 5.5e10
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: None,
                },
                DagTemplateNodeSpec {
                    id: "galax-stream".to_string(),
                    label: "galax Orbit & Stream".to_string(),
                    tool: "galax".to_string(),
                    role: "Stream Integrator Worker".to_string(),
                    description: "Integrate GD-1-like progenitor orbit and release mock tidal stream particles via Lagrange-point stripping.".to_string(),
                    params: json!({
                        "progenitor": "GD-1",
                        "integration_gyr": 3.5,
                        "n_particles": 4000
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: Some(ApprovalGateSpec {
                        required: true,
                        prompt: "Confirm stream track geometry and progenitor mass before comparing subhalo encounter rates with halox HMF.".to_string(),
                    }),
                },
                DagTemplateNodeSpec {
                    id: "halox-hmf".to_string(),
                    label: "halox HMF Comparison".to_string(),
                    tool: "halox".to_string(),
                    role: "Halo Mass Function Worker".to_string(),
                    description: "Compute CDM vs WDM subhalo mass functions and compare predicted stream gap statistics against the integrated stream.".to_string(),
                    params: json!({
                        "hmf_model": "Tinker08",
                        "wdm_mass_kev": 3.5
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: None,
                },
            ],
            edges: vec![
                DagEdge {
                    from: "agama-potential".to_string(),
                    to: "galax-stream".to_string(),
                    artifact_key: Some("agama_potential_spec".to_string()),
                },
                DagEdge {
                    from: "galax-stream".to_string(),
                    to: "halox-hmf".to_string(),
                    artifact_key: Some("tidal_stream_phase_space".to_string()),
                },
            ],
        },
        DagTemplate {
            id: "live-cgm-raycast-voigt-export".to_string(),
            name: "Live CGM Raycast, VoigtFit & Export Pipeline".to_string(),
            domain: "Circumgalactic Medium Spectroscopy (Live)".to_string(),
            description: "Live local execution workflow: real HaloSight physical raycast sightline synthesis, gated Levenberg-Marquardt Voigt profile decomposition, and reproducible spectrum export.".to_string(),
            default_execution_mode: ExecutionMode::Live,
            live_compatible: true,
            nodes: vec![
                DagTemplateNodeSpec {
                    id: "live-raycast".to_string(),
                    label: "Live Physical Raycast".to_string(),
                    tool: "raycast".to_string(),
                    role: "Spectroscopy Ray Worker".to_string(),
                    description: "Cast a real physical sightline through the loaded CGM snapshot at 50 kpc impact parameter.".to_string(),
                    params: json!({
                        "impact_kpc": 50.0,
                        "snr": 25.0,
                        "ions": ["HI"]
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: None,
                },
                DagTemplateNodeSpec {
                    id: "live-voigt-fit".to_string(),
                    label: "Live VoigtFit Decomposition".to_string(),
                    tool: "voigt_fit".to_string(),
                    role: "Line Profile Fitter".to_string(),
                    description: "Fit multi-component Voigt profiles directly to the upstream live raycast spectrum.".to_string(),
                    params: json!({
                        "max_iterations": 80
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: Some(ApprovalGateSpec {
                        required: true,
                        prompt: "Review upstream live raycast spectrum before executing Levenberg-Marquardt Voigt profile fitting.".to_string(),
                    }),
                },
                DagTemplateNodeSpec {
                    id: "live-export".to_string(),
                    label: "Export Citations & Summary".to_string(),
                    tool: "export".to_string(),
                    role: "Publication Exporter".to_string(),
                    description: "Export reproducible BibTeX and methods metadata for the live CGM workflow.".to_string(),
                    params: json!({
                        "format": "bibtex"
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: None,
                },
            ],
            edges: vec![
                DagEdge {
                    from: "live-raycast".to_string(),
                    to: "live-voigt-fit".to_string(),
                    artifact_key: Some("synthetic_cos_spectrum".to_string()),
                },
                DagEdge {
                    from: "live-voigt-fit".to_string(),
                    to: "live-export".to_string(),
                    artifact_key: Some("voigt_component_table".to_string()),
                },
            ],
        },
        DagTemplate {
            id: "live-cgm-census-voigt-toolkit-export".to_string(),
            name: "Live CGM Census -> Voigt -> Upstream Toolkit -> Provenance Bundle".to_string(),
            domain: "Circumgalactic Medium Spectroscopy (Live)".to_string(),
            description: "Full multi-step live scientific workflow: multi-sightline absorber census (survey_catalog), physical raycast synthesis, chained Voigt profile fitting, approval-gated real-upstream toolkit execution (pyigm), and citation/provenance bundle export.".to_string(),
            default_execution_mode: ExecutionMode::Live,
            live_compatible: true,
            nodes: vec![
                DagTemplateNodeSpec {
                    id: "live-sightline-census".to_string(),
                    label: "Live Sightline Census".to_string(),
                    tool: "survey_catalog".to_string(),
                    role: "Sightline Census Worker".to_string(),
                    description: "Cast a radial multi-sightline CGM absorber survey across 20-150 kpc impact parameters.".to_string(),
                    params: json!({
                        "num_rays": 4,
                        "b_min_kpc": 20.0,
                        "b_max_kpc": 150.0,
                        "seed": 42
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: Some(ApprovalGateSpec {
                        required: true,
                        prompt: "Confirm multi-sightline CGM census parameters before launching radial survey_catalog.".to_string(),
                    }),
                },
                DagTemplateNodeSpec {
                    id: "live-raycast".to_string(),
                    label: "Live Physical Raycast".to_string(),
                    tool: "raycast".to_string(),
                    role: "Spectroscopy Ray Worker".to_string(),
                    description: "Synthesize a high-SNR H I sightline spectrum at b = 50 kpc for detailed Voigt decomposition.".to_string(),
                    params: json!({
                        "impact_kpc": 50.0,
                        "snr": 25.0,
                        "ions": ["HI"]
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: None,
                },
                DagTemplateNodeSpec {
                    id: "live-voigt-fit".to_string(),
                    label: "Live VoigtFit Decomposition".to_string(),
                    tool: "voigt_fit".to_string(),
                    role: "Line Profile Fitter".to_string(),
                    description: "Fit multi-component Voigt profiles directly to the upstream live raycast spectrum.".to_string(),
                    params: json!({
                        "max_iterations": 60
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: None,
                },
                DagTemplateNodeSpec {
                    id: "live-upstream-toolkit".to_string(),
                    label: "Real-Upstream pyigm Toolkit".to_string(),
                    tool: "toolkit_run".to_string(),
                    role: "Upstream Toolkit Worker".to_string(),
                    description: "Execute the pyigm dual-engine toolkit preferring the uv-managed real upstream package with structured provenance.".to_string(),
                    params: json!({
                        "toolkit_id": "pyigm",
                        "prefer_upstream": true,
                        "engine_mode": "auto",
                        "payload": {}
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: Some(ApprovalGateSpec {
                        required: true,
                        prompt: "Review upstream sightline census and Voigt fit before executing the real-upstream pyigm toolkit.".to_string(),
                    }),
                },
                DagTemplateNodeSpec {
                    id: "live-provenance-export".to_string(),
                    label: "Citation & Provenance Bundle".to_string(),
                    tool: "export_citations".to_string(),
                    role: "Publication Exporter".to_string(),
                    description: "Export reproducible BibTeX citations and structured multi-step workflow provenance bundle.".to_string(),
                    params: json!({
                        "format": "bibtex"
                    }),
                    execution_target: ExecutionTarget::Local,
                    slurm_spec: None,
                    approval_gate: None,
                },
            ],
            edges: vec![
                DagEdge {
                    from: "live-sightline-census".to_string(),
                    to: "live-raycast".to_string(),
                    artifact_key: Some("sightline_census_catalog".to_string()),
                },
                DagEdge {
                    from: "live-raycast".to_string(),
                    to: "live-voigt-fit".to_string(),
                    artifact_key: Some("synthetic_cos_spectrum".to_string()),
                },
                DagEdge {
                    from: "live-voigt-fit".to_string(),
                    to: "live-upstream-toolkit".to_string(),
                    artifact_key: Some("voigt_component_table".to_string()),
                },
                DagEdge {
                    from: "live-upstream-toolkit".to_string(),
                    to: "live-provenance-export".to_string(),
                    artifact_key: Some("upstream_toolkit_provenance".to_string()),
                },
            ],
        },
    ]
}

fn sanitize_slurm_job_name(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(64));
    for c in raw.chars() {
        if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
            out.push(c);
        } else {
            out.push('_');
        }
        if out.len() >= 60 {
            break;
        }
    }
    let trimmed = out.trim_start_matches('-');
    if trimmed.is_empty() {
        "halosight_dag_job".to_string()
    } else {
        trimmed.to_string()
    }
}

fn default_slurm_spec_for_tool(tool: &str) -> SlurmJobSpec {
    let trimmed = tool.trim();
    let normalized = trimmed.to_ascii_lowercase();
    let (toolkit, python_command) = if SUPPORTED_TOOLKITS.contains(&normalized.as_str()) {
        (normalized, None)
    } else if let Ok(valid_mod) = crate::upstream_runner::validate_upstream_module(trimmed)
        .or_else(|_| crate::upstream_runner::validate_upstream_module(&normalized))
        .or_else(|_| {
            let root = normalized
                .split(['_', '-'])
                .next()
                .unwrap_or(&normalized);
            crate::upstream_runner::validate_upstream_module(root)
        })
    {
        ("custom_python".to_string(), Some(format!("-m {valid_mod}")))
    } else {
        let safe_tool = sanitize_slurm_job_name(tool);
        (
            "custom_python".to_string(),
            Some(format!("run_{safe_tool}.py")),
        )
    };
    SlurmJobSpec {
        partition: default_slurm_partition(),
        cpus: default_slurm_cpus(),
        mem_gb: default_slurm_mem_gb(),
        gpus: 0,
        walltime: default_slurm_walltime(),
        toolkit,
        nodes: Some(1),
        python_command,
        ..Default::default()
    }
}

pub fn build_sbatch_request_for_node(dag_id: &str, node: &DagNode) -> SbatchPreviewRequest {
    let fallback = default_slurm_spec_for_tool(&node.tool);
    let spec = node.slurm_spec.as_ref().unwrap_or(&fallback);
    let toolkit_raw = spec.toolkit.trim();
    let (toolkit, python_command) = if toolkit_raw.is_empty() {
        (
            fallback.toolkit.clone(),
            spec.python_command
                .clone()
                .or_else(|| fallback.python_command.clone()),
        )
    } else {
        (toolkit_raw.to_string(), spec.python_command.clone())
    };
    let job_name = spec
        .job_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| sanitize_slurm_job_name(&format!("hs_{dag_id}_{}", node.id)));

    SbatchPreviewRequest {
        toolkit,
        job_name: Some(job_name),
        partition: Some(spec.partition.clone()),
        account: spec.account.clone(),
        qos: spec.qos.clone(),
        nodes: spec.nodes.or(Some(1)),
        ntasks_per_node: spec.ntasks_per_node,
        cpus_per_task: Some(spec.cpus),
        mem_gb: Some(spec.mem_gb),
        gpus: Some(spec.gpus),
        gpu_type: spec.gpu_type.clone(),
        walltime: Some(spec.walltime.clone()),
        output_dir: spec.output_dir.clone(),
        working_dir: spec.working_dir.clone(),
        input_path: spec.input_path.clone(),
        modules: spec.modules.clone(),
        conda_env: spec.conda_env.clone(),
        extra_args: spec.extra_args.clone(),
        python_command,
    }
}

fn build_nodes_from_specs(specs: Vec<DagTemplateNodeSpec>) -> Vec<DagNode> {
    specs
        .into_iter()
        .map(|spec| {
            let execution_target = spec.execution_target;
            let slurm_spec = match execution_target {
                ExecutionTarget::Slurm => {
                    let mut s = spec
                        .slurm_spec
                        .unwrap_or_else(|| default_slurm_spec_for_tool(&spec.tool));
                    if s.toolkit.trim().is_empty() {
                        let def = default_slurm_spec_for_tool(&spec.tool);
                        s.toolkit = def.toolkit;
                        if s.python_command.is_none() {
                            s.python_command = def.python_command;
                        }
                    }
                    Some(s)
                }
                ExecutionTarget::Local => spec.slurm_spec,
            };

            let approval_gate = match spec.approval_gate {
                Some(g) => Some(ApprovalGate {
                    required: g.required,
                    prompt: g.prompt,
                    status: ApprovalDecision::Pending,
                    decided_by: None,
                    decided_at_ms: None,
                    note: None,
                }),
                None if execution_target == ExecutionTarget::Slurm => Some(ApprovalGate {
                    required: true,
                    prompt: "Review validated Slurm sbatch script and cluster resource allocation before submitting to HPC.".to_string(),
                    status: ApprovalDecision::Pending,
                    decided_by: None,
                    decided_at_ms: None,
                    note: None,
                }),
                None => None,
            };

            DagNode {
                id: spec.id.trim().to_string(),
                label: if spec.label.trim().is_empty() {
                    spec.id.trim().to_string()
                } else {
                    spec.label.trim().to_string()
                },
                tool: spec.tool.trim().to_string(),
                role: if spec.role.trim().is_empty() {
                    "Science Worker".to_string()
                } else {
                    spec.role.trim().to_string()
                },
                description: spec.description,
                params: if spec.params.is_null() {
                    json!({})
                } else {
                    spec.params
                },
                execution_target,
                slurm_spec,
                slurm_job_id: None,
                slurm_status: None,
                slurm_script_path: None,
                status: NodeStatus::Pending,
                worker_state: WorkerState::Idle,
                approval_gate,
                input_artifacts: Vec::new(),
                output_artifact: None,
                started_at_ms: None,
                completed_at_ms: None,
                error: None,
            }
        })
        .collect()
}

/// Compute IDs of nodes that are ready to run (Pending/Ready and all upstream edges Completed).
pub fn compute_ready_nodes(dag: &WorkflowDag) -> Vec<String> {
    if dag.status == WorkerState::Cancelled {
        return Vec::new();
    }

    let status_map: HashMap<&str, NodeStatus> = dag
        .nodes
        .iter()
        .map(|n| (n.id.as_str(), n.status))
        .collect();

    let mut ready = Vec::new();
    for node_id in &dag.topological_order {
        let Some(&st) = status_map.get(node_id.as_str()) else {
            continue;
        };
        if !matches!(st, NodeStatus::Pending | NodeStatus::Ready) {
            continue;
        }
        let all_deps_done = dag
            .edges
            .iter()
            .filter(|e| e.to == *node_id)
            .all(|e| status_map.get(e.from.as_str()) == Some(&NodeStatus::Completed));
        if all_deps_done {
            ready.push(node_id.clone());
        }
    }
    ready
}

fn param_f64(params: &Value, key: &str, default: f64) -> f64 {
    params.get(key).and_then(Value::as_f64).unwrap_or(default)
}

fn param_u64(params: &Value, key: &str, default: u64) -> u64 {
    params.get(key).and_then(Value::as_u64).unwrap_or(default)
}

fn param_str<'a>(params: &'a Value, key: &str, default: &'a str) -> &'a str {
    params
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(default)
}

fn synthesize_node_artifact(
    dag_id: &str,
    node: &DagNode,
    upstream_artifacts: &[SharedArtifact],
    ts: u64,
) -> SharedArtifact {
    let upstream_ids: Vec<&str> = upstream_artifacts.iter().map(|a| a.id.as_str()).collect();
    let (kind, name, summary, payload) = match node.tool.as_str() {
        "yt" => {
            let b_kpc = param_f64(&node.params, "impact_parameter_kpc", 75.0);
            let z = param_f64(&node.params, "redshift", 0.25);
            let path_len = (4.0 * b_kpc).max(50.0);
            let cells = ((path_len / 1.25).round() as u64).clamp(64, 4096);
            (
                "ray_profile",
                format!("{}-ray-profile.json", node.id),
                format!(
                    "Extracted {cells}-cell CGM LightRay profile (b = {b_kpc:.1} kpc, z = {z:.2})."
                ),
                json!({
                    "cells": cells,
                    "path_length_kpc": path_len,
                    "impact_parameter_kpc": b_kpc,
                    "redshift": z,
                    "log_T_median_K": 5.38,
                    "log_nH_median_cm3": -3.92,
                    "upstream_artifacts": upstream_ids,
                    "params": node.params
                }),
            )
        }
        "trident" => {
            let instrument = param_str(&node.params, "instrument", "COS-G130M");
            let snr = param_f64(&node.params, "snr", 25.0);
            let ions: Vec<String> = node
                .params
                .get("ions")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .filter(|v: &Vec<String>| !v.is_empty())
                .unwrap_or_else(|| {
                    vec![
                        "H I".to_string(),
                        "O VI".to_string(),
                        "C IV".to_string(),
                        "Si III".to_string(),
                    ]
                });
            (
                "synthetic_spectrum",
                format!("{}-cos-spectrum.json", node.id),
                format!(
                    "Synthesized HST/{instrument} spectrum ({}; SNR = {snr:.0}).",
                    ions.join(", ")
                ),
                json!({
                    "instrument": instrument,
                    "wavelength_range_angstrom": [1150.0, 1450.0],
                    "snr": snr,
                    "detected_ions": ions,
                    "upstream_artifacts": upstream_ids,
                    "params": node.params
                }),
            )
        }
        "voigtfit" => {
            let max_comp = param_u64(&node.params, "max_components", 4).clamp(1, 8);
            let n_fit = max_comp.min(3);
            let all_comps = [
                json!({"v_km_s": -38.4, "log_N_HI": 15.12, "b_km_s": 21.5}),
                json!({"v_km_s": 4.2, "log_N_HI": 16.05, "b_km_s": 18.0}),
                json!({"v_km_s": 47.9, "log_N_HI": 14.68, "b_km_s": 26.2}),
            ];
            let comps = &all_comps[..n_fit as usize];
            (
                "voigt_components",
                format!("{}-voigt-fit.json", node.id),
                format!("Fitted {n_fit} kinematically tied Voigt components (reduced chi2 = 1.08)."),
                json!({
                    "components": comps,
                    "max_components": max_comp,
                    "reduced_chi2": 1.08,
                    "upstream_artifacts": upstream_ids,
                    "params": node.params
                }),
            )
        }
        "cloudy" => {
            let uvb = param_str(&node.params, "uvb", "FG20");
            (
                "cloudy_posterior",
                format!("{}-cloudy-model.json", node.id),
                format!(
                    "CLOUDY ({uvb}) photoionization inversion converged: log U = -2.14, [Z/H] = -0.62."
                ),
                json!({
                    "uvb": uvb,
                    "log_U": -2.14,
                    "log_nH_cm3": -3.85,
                    "metallicity_dex": -0.62,
                    "cloud_size_kpc": 3.4,
                    "upstream_artifacts": upstream_ids,
                    "params": node.params
                }),
            )
        }
        "figure" => {
            let preset = param_str(&node.params, "journal_preset", "ApJ-2col");
            (
                "publication_figure",
                format!("{}-apj-figure.json", node.id),
                format!("Assembled {preset} velocity-stack and CLOUDY posterior figure bundle."),
                json!({
                    "layout": preset,
                    "panels": ["velocity_stack", "voigt_residuals", "cloudy_corner"],
                    "dpi": 300,
                    "upstream_artifacts": upstream_ids,
                    "params": node.params
                }),
            )
        }
        "msaexp" => {
            let z_init = param_f64(&node.params, "z_init", 7.42);
            let z_spec = (z_init * 1000.0 + 8.0) / 1000.0;
            let grating = param_str(&node.params, "grating", "PRISM/CLEAR");
            (
                "nirspec_1d",
                format!("{}-nirspec-1d.json", node.id),
                format!(
                    "Extracted JWST NIRSpec {grating} 1D spectrum at z_spec = {z_spec:.3} +/- 0.003."
                ),
                json!({
                    "grating": grating,
                    "z_spec": z_spec,
                    "z_err": 0.003,
                    "snr_oiii": 18.4,
                    "upstream_artifacts": upstream_ids,
                    "params": node.params
                }),
            )
        }
        "grizli" => {
            let filter = param_str(&node.params, "filter", "F444W");
            (
                "grism_line_map",
                format!("{}-grizli-lines.json", node.id),
                format!(
                    "Extracted contamination-subtracted NIRCam {filter} [O III] and H-beta maps."
                ),
                json!({
                    "filter": filter,
                    "flux_oiii_5007_cgs": 4.2e-18,
                    "flux_hbeta_cgs": 6.8e-19,
                    "o3_hb_ratio": 6.18,
                    "upstream_artifacts": upstream_ids,
                    "params": node.params
                }),
            )
        }
        "galapy_dsps" => {
            let imf = param_str(&node.params, "imf", "Chabrier");
            let dust_law = param_str(&node.params, "dust_law", "Calzetti");
            (
                "sed_grid",
                format!("{}-sed-model.json", node.id),
                format!(
                    "Evaluated GalaPy/DSPS panchromatic SED grid ({imf}, {dust_law}; UV slope beta = -2.18)."
                ),
                json!({
                    "imf": imf,
                    "dust_law": dust_law,
                    "uv_beta": -2.18,
                    "av_mag": 0.24,
                    "log_Mstar_init": 8.72,
                    "upstream_artifacts": upstream_ids,
                    "params": node.params
                }),
            )
        }
        "prospector" => {
            let sampler = param_str(&node.params, "sampler", "dynesty");
            let sfh_bins = param_u64(&node.params, "sfh_bins", 6);
            (
                "sfh_posterior",
                format!("{}-prospector-posterior.json", node.id),
                format!(
                    "Prospector {sampler} ({sfh_bins}-bin SFH) posterior converged: log(M*/Msun) = 8.76, SFR_10 = 14.2 Msun/yr."
                ),
                json!({
                    "sampler": sampler,
                    "sfh_bins": sfh_bins,
                    "log_Mstar": 8.76,
                    "sfr_10myr": 14.2,
                    "log_Z_sol": -0.95,
                    "effective_samples": 2450,
                    "upstream_artifacts": upstream_ids,
                    "params": node.params
                }),
            )
        }
        "agama" => {
            let m_vir = param_f64(&node.params, "m_vir_msun", 1.15e12);
            let v_circ = 231.4 * (m_vir / 1.15e12).cbrt();
            (
                "galactic_potential",
                format!("{}-agama-potential.json", node.id),
                format!(
                    "Constructed Agama multipole halo potential (v_circ(8.2 kpc) = {v_circ:.1} km/s)."
                ),
                json!({
                    "m_vir_msun": m_vir,
                    "v_circ_solar_km_s": (v_circ * 10.0).round() / 10.0,
                    "r_vir_kpc": 268.0,
                    "action_grid_ready": true,
                    "upstream_artifacts": upstream_ids,
                    "params": node.params
                }),
            )
        }
        "galax" => {
            let progenitor = param_str(&node.params, "progenitor", "GD-1");
            let gyr = param_f64(&node.params, "integration_gyr", 3.5);
            let n_part = param_u64(&node.params, "n_particles", 4000);
            (
                "tidal_stream",
                format!("{}-galax-stream.json", node.id),
                format!(
                    "Integrated {n_part}-particle {progenitor}-like tidal stream over {gyr:.1} Gyr (length = 64 deg)."
                ),
                json!({
                    "progenitor": progenitor,
                    "integration_gyr": gyr,
                    "stream_length_deg": 64.2,
                    "pericenter_kpc": 13.8,
                    "apocenter_kpc": 27.4,
                    "n_particles": n_part,
                    "upstream_artifacts": upstream_ids,
                    "params": node.params
                }),
            )
        }
        "halox" => {
            let hmf_model = param_str(&node.params, "hmf_model", "Tinker08");
            let wdm_kev = param_f64(&node.params, "wdm_mass_kev", 3.5);
            (
                "hmf_comparison",
                format!("{}-halox-hmf.json", node.id),
                format!(
                    "Computed CDM vs {wdm_kev:.1} keV WDM ({hmf_model}) subhalo encounter rates (expected gaps: 4.1 vs 1.3)."
                ),
                json!({
                    "cdm_expected_gaps": 4.1,
                    "wdm_expected_gaps": 1.3,
                    "hmf_model": hmf_model,
                    "wdm_mass_kev": wdm_kev,
                    "upstream_artifacts": upstream_ids,
                    "params": node.params
                }),
            )
        }
        other => (
            "science_artifact",
            format!("{}-{other}.json", node.id),
            format!("Completed '{other}' worker node '{}'.", node.label),
            json!({
                "tool": other,
                "upstream_artifacts": upstream_ids,
                "params": node.params
            }),
        ),
    };

    let mut payload = payload;
    if let Some(obj) = payload.as_object_mut() {
        obj.insert("simulated".to_string(), json!(true));
        obj.insert("execution_mode".to_string(), json!("simulated"));
        obj.insert("provenance".to_string(), json!("synthetic_stub"));
    }

    SharedArtifact::new(NodeArtifact {
        id: format!("art-{dag_id}-{}", node.id),
        node_id: node.id.clone(),
        name,
        kind: kind.to_string(),
        mime_type: "application/json".to_string(),
        summary: format!("[SIMULATED] {summary}"),
        payload,
        produced_at_ms: ts,
    })
}

fn recompute_dag_state(dag: &mut WorkflowDag) {
    if dag.status == WorkerState::Cancelled {
        dag.worker_state = WorkerState::Cancelled;
        dag.ready_nodes.clear();
        dag.updated_at_ms = now_ms();
        return;
    }

    let any_running = dag
        .nodes
        .iter()
        .any(|n| n.status == NodeStatus::Running);
    let any_pending_approval = dag
        .nodes
        .iter()
        .any(|n| n.status == NodeStatus::PendingApproval);
    let any_failed = dag
        .nodes
        .iter()
        .any(|n| matches!(n.status, NodeStatus::Failed | NodeStatus::Rejected));
    let all_completed = dag
        .nodes
        .iter()
        .all(|n| n.status == NodeStatus::Completed);
    let ready = compute_ready_nodes(dag);

    if any_running {
        dag.status = WorkerState::Running;
        dag.worker_state = WorkerState::Running;
    } else if any_pending_approval {
        dag.status = WorkerState::WaitingApproval;
        dag.worker_state = WorkerState::WaitingApproval;
    } else if any_failed && ready.is_empty() {
        dag.status = WorkerState::Failed;
        dag.worker_state = WorkerState::Failed;
    } else if all_completed {
        dag.status = WorkerState::Completed;
        dag.worker_state = WorkerState::Completed;
    } else {
        dag.status = WorkerState::Idle;
        dag.worker_state = WorkerState::Idle;
    }

    dag.ready_nodes = ready;
    dag.updated_at_ms = now_ms();
}

/// Extract velocity/flux arrays from the most recent upstream raycast artifact when a
/// downstream `voigt_fit` or `export` node relies on chained spectrum handoff.
fn extract_upstream_spectrum(
    upstream_artifacts: &[SharedArtifact],
) -> Option<(Value, Value, Option<Value>, Option<String>)> {
    for art in upstream_artifacts.iter().rev() {
        let root = art.payload.get("result").unwrap_or(&art.payload);
        if let Some(spectra) = root.get("spectra").and_then(Value::as_array) {
            if let Some(first) = spectra.first() {
                let vel = first.get("velocity_kms").or_else(|| first.get("vel_kms"));
                let flux = first
                    .get("flux_observed")
                    .or_else(|| first.get("flux"))
                    .or_else(|| first.get("flux_lsf"))
                    .or_else(|| first.get("flux_true"));
                if let (Some(v), Some(f)) = (vel, flux) {
                    let flux_err = first.get("flux_err").cloned();
                    let ion = first
                        .get("ion")
                        .or_else(|| first.get("name"))
                        .or_else(|| first.get("species"))
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    return Some((v.clone(), f.clone(), flux_err, ion));
                }
            }
        }
        let vel = root.get("velocity_kms").or_else(|| root.get("vel_kms"));
        let flux = root
            .get("flux_observed")
            .or_else(|| root.get("flux"))
            .or_else(|| root.get("flux_lsf"))
            .or_else(|| root.get("flux_true"));
        if let (Some(v), Some(f)) = (vel, flux) {
            let flux_err = root.get("flux_err").cloned();
            let ion = root
                .get("ion")
                .or_else(|| root.get("name"))
                .and_then(Value::as_str)
                .map(str::to_string);
            return Some((v.clone(), f.clone(), flux_err, ion));
        }
    }
    None
}

fn prepare_live_tool_args(
    canonical_tool: &str,
    params: &Value,
    upstream_artifacts: &[SharedArtifact],
) -> Value {
    let mut args = if params.is_object() {
        params.clone()
    } else {
        json!({})
    };
    let Some(obj) = args.as_object_mut() else {
        return args;
    };
    match canonical_tool {
        "raycast" => {
            if !obj.contains_key("impact_kpc") {
                if let Some(b) = obj.get("impact_parameter_kpc").cloned() {
                    obj.insert("impact_kpc".to_string(), b);
                }
            }
        }
        "voigt_fit" => {
            let missing_spec = !obj.contains_key("velocity_kms") || !obj.contains_key("flux");
            if missing_spec {
                if let Some((vel, flux, flux_err, ion)) =
                    extract_upstream_spectrum(upstream_artifacts)
                {
                    obj.entry("velocity_kms".to_string()).or_insert(vel);
                    obj.entry("flux".to_string()).or_insert(flux);
                    if let Some(err) = flux_err {
                        obj.entry("flux_err".to_string()).or_insert(err);
                    }
                    if let Some(ion_name) = ion {
                        obj.entry("ion".to_string()).or_insert_with(|| json!(ion_name));
                    }
                }
            }
        }
        "export" => {
            let fmt = obj
                .get("format")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_ascii_lowercase())
                .unwrap_or_default();
            let needs_spec = !matches!(fmt.as_str(), "bibtex" | "markdown" | "methods");
            let missing_spec = !obj.contains_key("vel_kms")
                && !obj.contains_key("velocity_kms")
                || !obj.contains_key("flux");
            if needs_spec && missing_spec {
                if let Some((vel, flux, _flux_err, ion)) =
                    extract_upstream_spectrum(upstream_artifacts)
                {
                    obj.entry("vel_kms".to_string()).or_insert(vel);
                    obj.entry("flux".to_string()).or_insert(flux);
                    if let Some(ion_name) = ion {
                        obj.entry("ion".to_string()).or_insert_with(|| json!(ion_name));
                    }
                }
            }
        }
        "toolkit_run" if !obj.contains_key("payload") => {
            obj.insert("payload".to_string(), json!({}));
        }
        _ => {}
    }
    args
}

async fn execute_live_local_node(
    state: &AppState,
    dag_id: &str,
    node_id: &str,
    node_label: &str,
    node_tool: &str,
    node_params: &Value,
    upstream_artifacts: &[SharedArtifact],
) -> Result<SharedArtifact, String> {
    let Some(canonical_tool) = crate::ai_workspace::resolve_live_dag_tool(node_tool) else {
        let supported = crate::ai_workspace::live_dag_tool_names().join(", ");
        return Err(format!(
            "Local tool '{node_tool}' has no live local executor (supported live local tools: {supported}; or set execution_target='slurm')."
        ));
    };

    let args = prepare_live_tool_args(canonical_tool, node_params, upstream_artifacts);
    let task_id = format!("dag-{dag_id}-{node_id}");
    let (mut status, mut result_val, _created_art) =
        crate::ai_workspace::execute_scientific_tool(state, canonical_tool, &args, &task_id).await;

    if !status.is_success() {
        let detail = result_val
            .get("error")
            .or_else(|| result_val.get("detail"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| result_val.to_string());
        return Err(format!(
            "Live local tool '{canonical_tool}' for node '{node_label}' failed (HTTP {}): {detail}",
            status.as_u16()
        ));
    }

    // `labs_run` spawns an asynchronous background lab job and returns `202 Accepted`
    // `{ ok: true, job_id, status: "queued" }`. Poll `labs_job_status` until the job
    // reaches a terminal state so downstream DAG nodes never receive an unfinished job handle.
    let initial_http_status = status.as_u16();
    if canonical_tool == "labs_run" && status == StatusCode::ACCEPTED {
        let Some(job_id) = result_val
            .get("job_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
        else {
            return Err(format!(
                "Live local tool 'labs_run' for node '{node_label}' returned 202 Accepted without a job_id."
            ));
        };

        let poll_timeout_secs = args
            .get("timeout_s")
            .and_then(Value::as_u64)
            .unwrap_or(120)
            .clamp(5, 600)
            .saturating_add(15);
        let deadline = tokio::time::Instant::now()
            + std::time::Duration::from_secs(poll_timeout_secs);

        loop {
            let (poll_status, poll_val, _) = crate::ai_workspace::execute_scientific_tool(
                state,
                "labs_job_status",
                &json!({ "job_id": job_id }),
                &task_id,
            )
            .await;

            if !poll_status.is_success() {
                let detail = poll_val
                    .get("error")
                    .or_else(|| poll_val.get("detail"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| poll_val.to_string());
                return Err(format!(
                    "Polling labs_run job '{job_id}' for node '{node_label}' failed (HTTP {}): {detail}",
                    poll_status.as_u16()
                ));
            }

            let job_status = poll_val
                .get("status")
                .or_else(|| poll_val.get("job").and_then(|j| j.get("status")))
                .and_then(Value::as_str)
                .unwrap_or("unknown");

            match job_status {
                "succeeded" => {
                    status = poll_status;
                    result_val = poll_val;
                    break;
                }
                "failed" | "cancelled" | "interrupted" => {
                    let detail = poll_val
                        .get("error")
                        .or_else(|| poll_val.get("job").and_then(|j| j.get("error")))
                        .and_then(Value::as_str)
                        .unwrap_or("lab job did not succeed");
                    return Err(format!(
                        "Live labs_run job '{job_id}' for node '{node_label}' ended with status '{job_status}': {detail}"
                    ));
                }
                _ => {
                    if tokio::time::Instant::now() >= deadline {
                        return Err(format!(
                            "Timed out waiting for live labs_run job '{job_id}' (last status: '{job_status}')."
                        ));
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                }
            }
        }
    }

    let env_group = if canonical_tool == "labs_run" {
        args.get("toolkit")
            .and_then(Value::as_str)
            .and_then(crate::envs::group_for_toolkit)
    } else {
        crate::envs::group_for_toolkit(node_tool)
            .or_else(|| crate::envs::group_for_toolkit(canonical_tool))
    };

    let ts = now_ms();
    let upstream_ids: Vec<&str> = upstream_artifacts.iter().map(|a| a.id.as_str()).collect();
    let summary = format!(
        "Executed live local tool '{canonical_tool}' for '{node_label}' (HTTP {}).",
        status.as_u16()
    );
    let mut artifact_payload = json!({
        "simulated": false,
        "execution_mode": "live",
        "execution_target": "local",
        "tool": canonical_tool,
        "env_group": env_group,
        "http_status": status.as_u16(),
        "initial_http_status": initial_http_status,
        "upstream_artifacts": upstream_ids,
        "params": args,
        "result": result_val,
    });
    if let Some(obj) = artifact_payload.as_object_mut() {
        if canonical_tool == "toolkit_run" {
            let toolkit_id = args
                .get("toolkit_id")
                .and_then(Value::as_str)
                .unwrap_or("");
            let prov = result_val
                .get("toolkit_provenance")
                .cloned()
                .unwrap_or_else(|| {
                    crate::ai_workspace::extract_toolkit_provenance(toolkit_id, &result_val)
                });
            obj.insert("toolkit_provenance".to_string(), prov);
        }

        // Propagate transitive ancestor lineage through intermediate live artifacts so
        // downstream export/provenance nodes capture the full multi-step scientific DAG.
        let mut seen_nodes: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut lineage: Vec<Value> = Vec::new();
        for art in upstream_artifacts {
            if let Some(prev_lineage) = art
                .payload
                .get("workflow_lineage")
                .and_then(Value::as_array)
            {
                for item in prev_lineage {
                    if let Some(nid) = item.get("node_id").and_then(Value::as_str) {
                        if seen_nodes.insert(nid.to_string()) {
                            lineage.push(item.clone());
                        }
                    }
                }
            }
            if seen_nodes.insert(art.node_id.clone()) {
                let mut entry = json!({
                    "artifact_id": art.id,
                    "node_id": art.node_id,
                    "tool": art.payload.get("tool").cloned().unwrap_or(Value::Null),
                    "execution_mode": art.payload.get("execution_mode").cloned().unwrap_or(Value::Null),
                });
                if let Some(tk_prov) = art.payload.get("toolkit_provenance") {
                    entry["toolkit_provenance"] = tk_prov.clone();
                }
                lineage.push(entry);
            }
        }
        if !lineage.is_empty() {
            obj.insert("workflow_lineage".to_string(), Value::Array(lineage.clone()));
        }
        if matches!(canonical_tool, "export_citations" | "export") {
            obj.insert("workflow_provenance".to_string(), Value::Array(lineage));
        }
    }
    Ok(SharedArtifact::new(NodeArtifact {
        id: format!("art-{dag_id}-{node_id}"),
        node_id: node_id.to_string(),
        name: format!("{node_id}-{canonical_tool}.json"),
        kind: format!("live_{canonical_tool}_result"),
        mime_type: "application/json".to_string(),
        summary,
        payload: artifact_payload,
        produced_at_ms: ts,
    }))
}

/// Advance a DAG as far as possible across ready nodes, pausing at any unapproved
/// human-in-the-loop approval gate.
pub fn advance_dag(dag: &mut WorkflowDag) {
    let default_dir = std::env::temp_dir().join("halosight_slurm_jobs");
    advance_dag_with_slurm_dir(dag, &default_dir);
}

/// Advance a DAG using `slurm_jobs_dir` for validating and rendering `sbatch` previews
/// on Slurm-targeted nodes.
pub fn advance_dag_with_slurm_dir(dag: &mut WorkflowDag, slurm_jobs_dir: &std::path::Path) {
    if matches!(dag.status, WorkerState::Cancelled | WorkerState::Failed) {
        dag.ready_nodes.clear();
        return;
    }

    dag.status = WorkerState::Running;
    dag.worker_state = WorkerState::Running;

    // Loop until no more ready nodes can execute (all remaining are either
    // waiting on an approval gate, completed, failed, or blocked downstream).
    loop {
        let ready = compute_ready_nodes(dag);
        if ready.is_empty() {
            break;
        }

        let mut made_progress = false;
        for node_id in ready {
            // Gather upstream artifacts from completed predecessor nodes.
            let upstream_ids: Vec<String> = dag
                .edges
                .iter()
                .filter(|e| e.to == node_id)
                .map(|e| e.from.clone())
                .collect();
            let upstream_artifacts: Vec<SharedArtifact> = dag
                .nodes
                .iter()
                .filter(|n| upstream_ids.contains(&n.id))
                .filter_map(|n| n.output_artifact.clone())
                .collect();

            let Some(node_idx) = dag.nodes.iter().position(|n| n.id == node_id) else {
                continue;
            };

            let ts = now_ms();
            let is_slurm = dag.nodes[node_idx].execution_target == ExecutionTarget::Slurm;
            let needs_approval = is_slurm
                || dag.nodes[node_idx]
                    .approval_gate
                    .as_ref()
                    .is_some_and(|g| g.required && g.status == ApprovalDecision::Pending);

            if needs_approval {
                let dag_id_clone = dag.id.clone();
                let node = &mut dag.nodes[node_idx];
                node.started_at_ms = Some(ts);
                node.input_artifacts = upstream_artifacts.clone();

                if is_slurm {
                    let sbatch_req = build_sbatch_request_for_node(&dag_id_clone, node);
                    match slurm_cluster::preview_sbatch_for_spec(&sbatch_req, slurm_jobs_dir) {
                        Ok(preview) => {
                            let upstream_art_ids: Vec<&str> =
                                upstream_artifacts.iter().map(|a| a.id.as_str()).collect();
                            let summary = format!(
                                "Validated Slurm sbatch preview for {} ({}N, {} CPUs, {} GB, {}, partition={}).",
                                preview.toolkit,
                                preview.nodes,
                                preview.cpus_per_task,
                                preview.mem_gb,
                                preview.walltime,
                                preview.partition
                            );
                            let artifact = SharedArtifact::new(NodeArtifact {
                                id: format!("art-{dag_id_clone}-{}-sbatch", node.id),
                                node_id: node.id.clone(),
                                name: preview.script_filename.clone(),
                                kind: "slurm_sbatch_preview".to_string(),
                                mime_type: "text/x-shellscript".to_string(),
                                summary: summary.clone(),
                                payload: json!({
                                    "execution_target": "slurm",
                                    "slurm_status": "preview_ready",
                                    "toolkit": preview.toolkit,
                                    "job_name": preview.job_name,
                                    "partition": preview.partition,
                                    "nodes": preview.nodes,
                                    "cpus": preview.cpus_per_task,
                                    "cpus_per_task": preview.cpus_per_task,
                                    "mem_gb": preview.mem_gb,
                                    "gpus": preview.gpus,
                                    "walltime": preview.walltime,
                                    "output_dir": preview.output_dir,
                                    "script_filename": preview.script_filename,
                                    "estimated_command": preview.estimated_command,
                                    "warnings": preview.warnings,
                                    "script": preview.script,
                                    "upstream_artifacts": upstream_art_ids,
                                }),
                                produced_at_ms: ts,
                            });
                            node.output_artifact = Some(artifact);
                            node.slurm_status = Some("preview_ready".to_string());
                            node.status = NodeStatus::PendingApproval;
                            node.worker_state = WorkerState::WaitingApproval;
                            let prompt = node
                                .approval_gate
                                .as_ref()
                                .map(|g| g.prompt.clone())
                                .unwrap_or_else(|| {
                                    "Review validated Slurm sbatch script before dispatch."
                                        .to_string()
                                });
                            dag.push_log(ExecutionLogEntry {
                                timestamp_ms: ts,
                                node_id: Some(node_id.clone()),
                                event: "pending_approval".to_string(),
                                message: format!(
                                    "Generated validated Slurm sbatch preview ({summary}). Paused at approval gate: {prompt}"
                                ),
                            });
                        }
                        Err(err_msg) => {
                            node.slurm_status = Some("invalid_spec".to_string());
                            node.status = NodeStatus::Failed;
                            node.worker_state = WorkerState::Failed;
                            node.error = Some(err_msg.clone());
                            dag.push_log(ExecutionLogEntry {
                                timestamp_ms: ts,
                                node_id: Some(node_id.clone()),
                                event: "slurm_spec_invalid".to_string(),
                                message: format!("Slurm sbatch validation failed: {err_msg}"),
                            });
                        }
                    }
                    made_progress = true;
                    continue;
                }

                if dag.execution_mode == ExecutionMode::Live {
                    node.status = NodeStatus::Failed;
                    node.worker_state = WorkerState::Failed;
                    node.error = Some(
                        "Live execution_mode is only supported for Slurm-targeted nodes; local execution is simulated."
                            .to_string(),
                    );
                    let node_label = node.label.clone();
                    dag.push_log(ExecutionLogEntry {
                        timestamp_ms: ts,
                        node_id: Some(node_id.clone()),
                        event: "live_local_unsupported".to_string(),
                        message: format!(
                            "Refused to synthesize simulated candidate artifact for '{node_label}' in live execution_mode."
                        ),
                    });
                    made_progress = true;
                    continue;
                }

                let artifact =
                    synthesize_node_artifact(&dag_id_clone, node, &upstream_artifacts, ts);
                let summary = artifact.summary.clone();
                node.output_artifact = Some(artifact);
                node.status = NodeStatus::PendingApproval;
                node.worker_state = WorkerState::WaitingApproval;
                let prompt = node
                    .approval_gate
                    .as_ref()
                    .map(|g| g.prompt.clone())
                    .unwrap_or_else(|| "Human approval required.".to_string());
                dag.push_log(ExecutionLogEntry {
                    timestamp_ms: ts,
                    node_id: Some(node_id.clone()),
                    event: "pending_approval".to_string(),
                    message: format!(
                        "Produced candidate artifact for review ({summary}). Paused at approval gate: {prompt}"
                    ),
                });
                made_progress = true;
                continue;
            }

            // Execute local node and produce handoff artifact.
            let dag_id_clone = dag.id.clone();
            let is_live_mode = dag.execution_mode == ExecutionMode::Live;
            let node = &mut dag.nodes[node_idx];
            if is_live_mode {
                node.status = NodeStatus::Failed;
                node.worker_state = WorkerState::Failed;
                node.error = Some(
                    "Live execution_mode is only supported for Slurm-targeted nodes; local execution is simulated."
                        .to_string(),
                );
                let node_label = node.label.clone();
                dag.push_log(ExecutionLogEntry {
                    timestamp_ms: ts,
                    node_id: Some(node_id.clone()),
                    event: "live_local_unsupported".to_string(),
                    message: format!(
                        "Refused to run simulated local execution for '{node_label}' in live execution_mode."
                    ),
                });
                made_progress = true;
                continue;
            }
            node.status = NodeStatus::Running;
            node.worker_state = WorkerState::Running;
            node.started_at_ms = Some(ts);
            node.input_artifacts = upstream_artifacts.clone();
            let artifact = synthesize_node_artifact(&dag_id_clone, node, &upstream_artifacts, ts);
            let summary = artifact.summary.clone();
            let node_label = node.label.clone();
            node.output_artifact = Some(artifact);
            node.status = NodeStatus::Completed;
            node.worker_state = WorkerState::Completed;
            node.completed_at_ms = Some(ts);

            dag.push_log(ExecutionLogEntry {
                timestamp_ms: ts,
                node_id: Some(node_id.clone()),
                event: "node_completed".to_string(),
                message: format!(
                    "Completed '{}' (handed off {} upstream artifact(s)): {}",
                    node_label,
                    upstream_artifacts.len(),
                    summary
                ),
            });
            made_progress = true;
        }

        if !made_progress {
            break;
        }
    }

    let any_running = dag
        .nodes
        .iter()
        .any(|n| n.status == NodeStatus::Running);
    let any_pending_approval = dag
        .nodes
        .iter()
        .any(|n| n.status == NodeStatus::PendingApproval);
    let any_failed = dag
        .nodes
        .iter()
        .any(|n| matches!(n.status, NodeStatus::Failed | NodeStatus::Rejected));
    let all_completed = dag
        .nodes
        .iter()
        .all(|n| n.status == NodeStatus::Completed);

    if any_running {
        dag.status = WorkerState::Running;
        dag.worker_state = WorkerState::Running;
    } else if any_pending_approval {
        dag.status = WorkerState::WaitingApproval;
        dag.worker_state = WorkerState::WaitingApproval;
    } else if any_failed {
        dag.status = WorkerState::Failed;
        dag.worker_state = WorkerState::Failed;
    } else if all_completed {
        dag.status = WorkerState::Completed;
        dag.worker_state = WorkerState::Completed;
    } else {
        dag.status = WorkerState::Idle;
        dag.worker_state = WorkerState::Idle;
    }

    dag.ready_nodes = compute_ready_nodes(dag);
    dag.updated_at_ms = now_ms();
}

#[derive(Clone)]
pub struct AgentOrchestratorState {
    dags: Arc<RwLock<Vec<WorkflowDag>>>,
    seq: Arc<AtomicU64>,
    storage_path: Option<std::path::PathBuf>,
    persist_lock: Arc<Mutex<()>>,
    persist_seq: Arc<AtomicU64>,
}

impl Default for AgentOrchestratorState {
    fn default() -> Self {
        Self::new()
    }
}

impl AgentOrchestratorState {
    pub fn new() -> Self {
        Self {
            dags: Arc::new(RwLock::new(Vec::new())),
            seq: Arc::new(AtomicU64::new(1)),
            storage_path: None,
            persist_lock: Arc::new(Mutex::new(())),
            persist_seq: Arc::new(AtomicU64::new(1)),
        }
    }

    pub fn with_storage(storage_path: std::path::PathBuf) -> Self {
        let mut loaded: Vec<WorkflowDag> = std::fs::read(&storage_path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Vec<WorkflowDag>>(&bytes).ok())
            .unwrap_or_default();

        // Recover any local (or unsubmitted Slurm) nodes that were mid-flight `Running`
        // when the server stopped so DAGs are never permanently wedged across restarts.
        let mut recovered_any = false;
        let ts = now_ms();
        for dag in &mut loaded {
            if dag.status == WorkerState::Cancelled {
                continue;
            }
            let mut dag_recovered = false;
            let mut interrupted_ids: Vec<String> = Vec::new();
            for node in &mut dag.nodes {
                let stale_running = node.status == NodeStatus::Running
                    && (node.execution_target == ExecutionTarget::Local
                        || (node.execution_target == ExecutionTarget::Slurm
                            && node.slurm_job_id.is_none()));
                if stale_running {
                    node.status = NodeStatus::Failed;
                    node.worker_state = WorkerState::Failed;
                    node.completed_at_ms = Some(ts);
                    node.error = Some(
                        "Interrupted by server restart while running; retry node to re-execute."
                            .to_string(),
                    );
                    interrupted_ids.push(node.id.clone());
                    dag_recovered = true;
                }
            }
            if dag_recovered {
                for node_id in interrupted_ids {
                    dag.push_log(ExecutionLogEntry {
                        timestamp_ms: ts,
                        node_id: Some(node_id.clone()),
                        event: "node_interrupted".to_string(),
                        message: format!(
                            "Node '{node_id}' was running across a server restart and was marked failed for retry."
                        ),
                    });
                }
                recompute_dag_state(dag);
                recovered_any = true;
            }
        }

        let max_seq = loaded
            .iter()
            .filter_map(|d| d.id.strip_prefix("dag-")?.parse::<u64>().ok())
            .max()
            .unwrap_or(0);
        let state = Self {
            dags: Arc::new(RwLock::new(loaded)),
            seq: Arc::new(AtomicU64::new(max_seq.saturating_add(1))),
            storage_path: Some(storage_path),
            persist_lock: Arc::new(Mutex::new(())),
            persist_seq: Arc::new(AtomicU64::new(1)),
        };
        if recovered_any {
            state.persist_current_state();
        }
        state
    }

    /// Serialize snapshot persistence so concurrent mutations cannot rename an older snapshot
    /// over a newer one, and use a monotonic sequence number so temp filenames never collide.
    fn persist_current_state(&self) {
        let Some(ref path) = self.storage_path else {
            return;
        };
        let _persist_guard = self
            .persist_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let snapshot = match self.dags.read() {
            Ok(guard) => guard.clone(),
            Err(_) => return,
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(bytes) = serde_json::to_vec_pretty(&snapshot) {
            let pid = std::process::id();
            let seq = self.persist_seq.fetch_add(1, Ordering::Relaxed);
            let tmp = path.with_extension(format!("json.{pid}.{}.{seq}.tmp", now_ms()));
            if let Err(e) = std::fs::write(&tmp, &bytes).and_then(|_| std::fs::rename(&tmp, path)) {
                let _ = std::fs::remove_file(&tmp);
                tracing::warn!(
                    path = %path.display(),
                    error = %e,
                    "Failed to persist orchestrator DAG state"
                );
            }
        }
    }

    /// Offload blocking snapshot persistence onto Tokio's blocking thread pool so async
    /// handlers never stall worker threads on `persist_lock` or disk I/O.
    async fn persist_current_state_async(&self) {
        if self.storage_path.is_none() {
            return;
        }
        let this = self.clone();
        let _ = tokio::task::spawn_blocking(move || {
            this.persist_current_state();
        })
        .await;
    }

    fn next_id(&self) -> String {
        let n = self.seq.fetch_add(1, Ordering::SeqCst);
        format!("dag-{n:04}")
    }

    pub fn list_templates(&self) -> Vec<DagTemplate> {
        builtin_templates()
    }

    pub fn list_dags(&self) -> Vec<WorkflowDag> {
        self.try_list_dags().unwrap_or_default()
    }

    pub fn try_list_dags(&self) -> Result<Vec<WorkflowDag>, (StatusCode, Value)> {
        self.dags
            .read()
            .map(|guard| guard.iter().rev().cloned().collect())
            .map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": "Orchestrator state lock poisoned." }),
                )
            })
    }

    pub fn create_dag(&self, req: CreateDagRequest) -> Result<WorkflowDag, (StatusCode, Value)> {
        let default_dir = std::env::temp_dir().join("halosight_slurm_jobs");
        self.create_dag_with_slurm_dir(req, &default_dir)
    }

    pub fn create_dag_with_slurm_dir(
        &self,
        req: CreateDagRequest,
        slurm_jobs_dir: &std::path::Path,
    ) -> Result<WorkflowDag, (StatusCode, Value)> {
        let (name, description, template_id, template_default_mode, node_specs, edges) =
            if let Some(tid) = req.template_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                let templates = builtin_templates();
                let Some(tpl) = templates.into_iter().find(|t| t.id == tid) else {
                    return Err((
                        StatusCode::NOT_FOUND,
                        json!({
                            "error": format!("Unknown orchestrator template '{tid}'."),
                            "code": "TEMPLATE_NOT_FOUND"
                        }),
                    ));
                };
                let name = req
                    .name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&tpl.name)
                    .to_string();
                let description = req
                    .description
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&tpl.description)
                    .to_string();
                (
                    name,
                    description,
                    Some(tpl.id),
                    tpl.default_execution_mode,
                    req.nodes.unwrap_or(tpl.nodes),
                    req.edges.unwrap_or(tpl.edges),
                )
            } else {
                let name = req
                    .name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Custom Astrophysics DAG")
                    .to_string();
                let description = req.description.unwrap_or_default();
                let nodes = req.nodes.unwrap_or_default();
                let edges = req.edges.unwrap_or_default();
                (
                    name,
                    description,
                    None,
                    ExecutionMode::Simulated,
                    nodes,
                    edges,
                )
            };

        let execution_mode = req.execution_mode.unwrap_or(template_default_mode);
        let mut nodes = build_nodes_from_specs(node_specs);
        let mut seen_edge_keys: HashSet<(String, String, Option<String>)> = HashSet::new();
        let edges: Vec<DagEdge> = edges
            .into_iter()
            .map(|e| DagEdge {
                from: e.from.trim().to_string(),
                to: e.to.trim().to_string(),
                artifact_key: e
                    .artifact_key
                    .map(|k| k.trim().to_string())
                    .filter(|k| !k.is_empty()),
            })
            .filter(|e| seen_edge_keys.insert((e.from.clone(), e.to.clone(), e.artifact_key.clone())))
            .collect();

        if name.len() > MAX_SHORT_FIELD_LEN {
            return Err((
                StatusCode::BAD_REQUEST,
                json!({
                    "error": format!("DAG name exceeds maximum length ({MAX_SHORT_FIELD_LEN} bytes)."),
                    "code": "FIELD_TOO_LARGE"
                }),
            ));
        }
        if description.len() > MAX_TEXT_FIELD_LEN {
            return Err((
                StatusCode::BAD_REQUEST,
                json!({
                    "error": format!("DAG description exceeds maximum length ({MAX_TEXT_FIELD_LEN} bytes)."),
                    "code": "FIELD_TOO_LARGE"
                }),
            ));
        }
        for node in &nodes {
            if node.tool.is_empty() || node.tool.len() > MAX_SHORT_FIELD_LEN {
                return Err((
                    StatusCode::BAD_REQUEST,
                    json!({
                        "error": format!("Node '{}' tool must be 1..={MAX_SHORT_FIELD_LEN} bytes.", node.id),
                        "code": "INVALID_NODE_TOOL"
                    }),
                ));
            }
            if node.label.len() > MAX_SHORT_FIELD_LEN || node.role.len() > MAX_SHORT_FIELD_LEN {
                return Err((
                    StatusCode::BAD_REQUEST,
                    json!({
                        "error": format!("Node '{}' label/role exceeds maximum length ({MAX_SHORT_FIELD_LEN} bytes).", node.id),
                        "code": "FIELD_TOO_LARGE"
                    }),
                ));
            }
            if node.description.len() > MAX_TEXT_FIELD_LEN {
                return Err((
                    StatusCode::BAD_REQUEST,
                    json!({
                        "error": format!("Node '{}' description exceeds maximum length ({MAX_TEXT_FIELD_LEN} bytes).", node.id),
                        "code": "FIELD_TOO_LARGE"
                    }),
                ));
            }
            if let Some(gate) = &node.approval_gate {
                if gate.prompt.len() > MAX_TEXT_FIELD_LEN {
                    return Err((
                        StatusCode::BAD_REQUEST,
                        json!({
                            "error": format!("Node '{}' approval prompt exceeds maximum length ({MAX_TEXT_FIELD_LEN} bytes).", node.id),
                            "code": "FIELD_TOO_LARGE"
                        }),
                    ));
                }
            }
            let params_bytes = serde_json::to_vec(&node.params).map(|b| b.len()).unwrap_or(usize::MAX);
            if params_bytes > MAX_NODE_PARAMS_BYTES {
                return Err((
                    StatusCode::BAD_REQUEST,
                    json!({
                        "error": format!("Node '{}' params exceed maximum serialized size ({MAX_NODE_PARAMS_BYTES} bytes).", node.id),
                        "code": "PARAMS_TOO_LARGE"
                    }),
                ));
            }
        }
        for edge in &edges {
            if edge.artifact_key.as_deref().is_some_and(|k| k.len() > MAX_SHORT_FIELD_LEN) {
                return Err((
                    StatusCode::BAD_REQUEST,
                    json!({
                        "error": format!("Edge artifact_key exceeds maximum length ({MAX_SHORT_FIELD_LEN} bytes)."),
                        "code": "FIELD_TOO_LARGE"
                    }),
                ));
            }
        }

        let topological_order = kahn_topological_sort(&nodes, &edges).map_err(|err| {
            let mut body = json!({
                "error": err.message(),
                "code": err.code(),
            });
            if let DagValidationError::CycleDetected { cycle_nodes } = err {
                body["cycle_nodes"] = json!(cycle_nodes);
            }
            (StatusCode::BAD_REQUEST, body)
        })?;

        // In Live mode, every ExecutionTarget::Local node must map to a real executable tool
        // in ai_workspace::execute_scientific_tool so simulated stubs are never presented as live runs.
        if execution_mode == ExecutionMode::Live {
            for node in &nodes {
                if node.execution_target == ExecutionTarget::Local
                    && crate::ai_workspace::resolve_live_dag_tool(&node.tool).is_none()
                {
                    let supported = crate::ai_workspace::live_dag_tool_names();
                    return Err((
                        StatusCode::BAD_REQUEST,
                        json!({
                            "error": format!(
                                "Live execution_mode local node '{}' uses unsupported tool '{}'; supported live local tools: {}. Use execution_target='slurm' for external HPC tools.",
                                node.id,
                                node.tool,
                                supported.join(", ")
                            ),
                            "code": "LIVE_LOCAL_TOOL_UNSUPPORTED",
                            "node_id": node.id,
                            "tool": node.tool,
                            "supported_tools": supported,
                        }),
                    ));
                }
            }
        }

        // Validate Slurm job specifications up front so shell injection or invalid
        // resource requests are rejected before the DAG is created.
        for node in &nodes {
            if node.execution_target == ExecutionTarget::Slurm {
                let sbatch_req = build_sbatch_request_for_node("validate", node);
                if let Err(err_msg) =
                    slurm_cluster::preview_sbatch_for_spec(&sbatch_req, slurm_jobs_dir)
                {
                    return Err((
                        StatusCode::BAD_REQUEST,
                        json!({
                            "error": format!("Invalid Slurm spec on node '{}': {err_msg}", node.id),
                            "code": "INVALID_SLURM_SPEC",
                            "node_id": node.id,
                        }),
                    ));
                }
            }
        }

        let ts = now_ms();
        let id = self.next_id();

        // Mark initial root nodes as Ready.
        let mut dag = WorkflowDag {
            id: id.clone(),
            name: name.clone(),
            description,
            template_id,
            execution_mode,
            status: WorkerState::Idle,
            worker_state: WorkerState::Idle,
            nodes: std::mem::take(&mut nodes),
            edges,
            topological_order,
            ready_nodes: Vec::new(),
            execution_log: vec![ExecutionLogEntry {
                timestamp_ms: ts,
                node_id: None,
                event: "dag_created".to_string(),
                message: format!("Created workflow DAG '{name}' ({id})."),
            }],
            created_at_ms: ts,
            updated_at_ms: ts,
        };

        let initial_ready = compute_ready_nodes(&dag);
        for node in &mut dag.nodes {
            if initial_ready.contains(&node.id) {
                node.status = NodeStatus::Ready;
            }
        }
        dag.ready_nodes = initial_ready;

        {
            let mut guard = self.dags.write().map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": "Orchestrator state lock poisoned." }),
                )
            })?;
            guard.push(dag.clone());
            if guard.len() > MAX_DAGS_STORED {
                let overflow = guard.len() - MAX_DAGS_STORED;
                guard.drain(0..overflow);
            }
        }
        self.persist_current_state();

        Ok(dag)
    }

    pub fn run_dag(&self, dag_id: &str) -> Result<WorkflowDag, (StatusCode, Value)> {
        let default_dir = std::env::temp_dir().join("halosight_slurm_jobs");
        self.run_dag_with_slurm_dir(dag_id, &default_dir)
    }

    pub fn run_dag_with_slurm_dir(
        &self,
        dag_id: &str,
        slurm_jobs_dir: &std::path::Path,
    ) -> Result<WorkflowDag, (StatusCode, Value)> {
        let mut guard = self.dags.write().map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": "Orchestrator state lock poisoned." }),
            )
        })?;
        let Some(dag) = guard.iter_mut().find(|d| d.id == dag_id) else {
            return Err((
                StatusCode::NOT_FOUND,
                json!({ "error": format!("Workflow DAG '{dag_id}' not found.") }),
            ));
        };

        if dag.status == WorkerState::Cancelled {
            return Err((
                StatusCode::CONFLICT,
                json!({
                    "error": format!("Workflow DAG '{dag_id}' has been cancelled and cannot be resumed."),
                    "code": "DAG_CANCELLED"
                }),
            ));
        }
        if dag.status == WorkerState::Failed {
            return Err((
                StatusCode::CONFLICT,
                json!({
                    "error": format!("Workflow DAG '{dag_id}' is in failed state."),
                    "code": "DAG_FAILED"
                }),
            ));
        }

        if dag.status != WorkerState::Completed {
            advance_dag_with_slurm_dir(dag, slurm_jobs_dir);
        }
        let result = dag.clone();
        drop(guard);
        self.persist_current_state();
        Ok(result)
    }

    pub fn approve_node(
        &self,
        dag_id: &str,
        node_id: &str,
        req: ApproveNodeRequest,
    ) -> Result<WorkflowDag, (StatusCode, Value)> {
        let default_dir = std::env::temp_dir().join("halosight_slurm_jobs");
        self.approve_node_with_slurm_dir(dag_id, node_id, req, &default_dir)
    }

    pub fn approve_node_with_slurm_dir(
        &self,
        dag_id: &str,
        node_id: &str,
        req: ApproveNodeRequest,
        slurm_jobs_dir: &std::path::Path,
    ) -> Result<WorkflowDag, (StatusCode, Value)> {
        let mut guard = self.dags.write().map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": "Orchestrator state lock poisoned." }),
            )
        })?;
        let Some(dag) = guard.iter_mut().find(|d| d.id == dag_id) else {
            return Err((
                StatusCode::NOT_FOUND,
                json!({ "error": format!("Workflow DAG '{dag_id}' not found.") }),
            ));
        };

        if dag.status == WorkerState::Cancelled {
            return Err((
                StatusCode::CONFLICT,
                json!({
                    "error": format!("Workflow DAG '{dag_id}' has been cancelled."),
                    "code": "DAG_CANCELLED"
                }),
            ));
        }
        if dag.status == WorkerState::Failed {
            return Err((
                StatusCode::CONFLICT,
                json!({
                    "error": format!("Workflow DAG '{dag_id}' is in failed state."),
                    "code": "DAG_FAILED"
                }),
            ));
        }

        if req.note.as_deref().is_some_and(|s| s.len() > MAX_TEXT_FIELD_LEN) {
            return Err((
                StatusCode::BAD_REQUEST,
                json!({
                    "error": format!("Approval note exceeds maximum length ({MAX_TEXT_FIELD_LEN} bytes)."),
                    "code": "FIELD_TOO_LARGE"
                }),
            ));
        }
        if req.decided_by.as_deref().is_some_and(|s| s.len() > MAX_SHORT_FIELD_LEN) {
            return Err((
                StatusCode::BAD_REQUEST,
                json!({
                    "error": format!("Approval decided_by exceeds maximum length ({MAX_SHORT_FIELD_LEN} bytes)."),
                    "code": "FIELD_TOO_LARGE"
                }),
            ));
        }

        let Some(node_idx) = dag.nodes.iter().position(|n| n.id == node_id) else {
            return Err((
                StatusCode::NOT_FOUND,
                json!({ "error": format!("Node '{node_id}' not found in DAG '{dag_id}'.") }),
            ));
        };

        if dag.nodes[node_idx].status != NodeStatus::PendingApproval {
            return Err((
                StatusCode::CONFLICT,
                json!({
                    "error": format!("Node '{node_id}' is not waiting for approval."),
                    "code": "NODE_NOT_PENDING_APPROVAL"
                }),
            ));
        }

        let ts = now_ms();
        let decided_by = req
            .decided_by
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("astronomer")
            .to_string();

        if req.approved {
            let dag_id_clone = dag.id.clone();
            let node = &mut dag.nodes[node_idx];
            if let Some(gate) = node.approval_gate.as_mut() {
                gate.status = ApprovalDecision::Approved;
                gate.decided_by = Some(decided_by.clone());
                gate.decided_at_ms = Some(ts);
                gate.note = req.note.clone();
            }
            if node.output_artifact.is_none() {
                if dag.execution_mode == ExecutionMode::Live {
                    return Err((
                        StatusCode::BAD_REQUEST,
                        json!({
                            "error": "Live execution_mode is only supported for Slurm-targeted nodes; local execution is simulated.",
                            "code": "LIVE_LOCAL_EXECUTION_UNSUPPORTED",
                        }),
                    ));
                }
                let upstream_artifacts = node.input_artifacts.clone();
                let artifact =
                    synthesize_node_artifact(&dag_id_clone, node, &upstream_artifacts, ts);
                node.output_artifact = Some(artifact);
            }
            if node.started_at_ms.is_none() {
                node.started_at_ms = Some(ts);
            }
            node.status = NodeStatus::Completed;
            node.worker_state = WorkerState::Completed;
            node.completed_at_ms = Some(ts);
            let node_label = node.label.clone();
            dag.push_log(ExecutionLogEntry {
                timestamp_ms: ts,
                node_id: Some(node_id.to_string()),
                event: "gate_approved".to_string(),
                message: format!(
                    "Approval gate for '{node_label}' approved by {decided_by}; artifact released to downstream nodes."
                ),
            });
            if req.auto_resume {
                advance_dag_with_slurm_dir(dag, slurm_jobs_dir);
            } else {
                let any_failed = dag
                    .nodes
                    .iter()
                    .any(|n| matches!(n.status, NodeStatus::Failed | NodeStatus::Rejected));
                let any_pending_approval = dag
                    .nodes
                    .iter()
                    .any(|n| n.status == NodeStatus::PendingApproval);
                let all_completed = dag
                    .nodes
                    .iter()
                    .all(|n| n.status == NodeStatus::Completed);
                if any_failed {
                    dag.status = WorkerState::Failed;
                    dag.worker_state = WorkerState::Failed;
                } else if all_completed {
                    dag.status = WorkerState::Completed;
                    dag.worker_state = WorkerState::Completed;
                } else if any_pending_approval {
                    dag.status = WorkerState::WaitingApproval;
                    dag.worker_state = WorkerState::WaitingApproval;
                } else {
                    dag.status = WorkerState::Idle;
                    dag.worker_state = WorkerState::Idle;
                }
                let next_ready = compute_ready_nodes(dag);
                for node in &mut dag.nodes {
                    if node.status == NodeStatus::Pending && next_ready.contains(&node.id) {
                        node.status = NodeStatus::Ready;
                    }
                }
                dag.ready_nodes = next_ready;
                dag.updated_at_ms = ts;
            }
        } else {
            let node = &mut dag.nodes[node_idx];
            if let Some(gate) = node.approval_gate.as_mut() {
                gate.status = ApprovalDecision::Rejected;
                gate.decided_by = Some(decided_by.clone());
                gate.decided_at_ms = Some(ts);
                gate.note = req.note.clone();
            }
            node.status = NodeStatus::Rejected;
            node.worker_state = WorkerState::Failed;
            node.error = Some(
                req.note
                    .clone()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "Rejected at human-in-the-loop approval gate.".to_string()),
            );

            // Preserve unrelated parallel branches that are still running, waiting approval, or ready.
            let remaining_ready = compute_ready_nodes(dag);
            let other_running = dag.nodes.iter().any(|n| n.status == NodeStatus::Running);
            let other_pending_approval = dag
                .nodes
                .iter()
                .any(|n| n.status == NodeStatus::PendingApproval);

            if other_running {
                dag.status = WorkerState::Running;
                dag.worker_state = WorkerState::Running;
                dag.ready_nodes = remaining_ready;
            } else if other_pending_approval {
                dag.status = WorkerState::WaitingApproval;
                dag.worker_state = WorkerState::WaitingApproval;
                dag.ready_nodes = remaining_ready;
            } else if !remaining_ready.is_empty() {
                dag.status = WorkerState::Idle;
                dag.worker_state = WorkerState::Idle;
                dag.ready_nodes = remaining_ready;
            } else {
                dag.status = WorkerState::Failed;
                dag.worker_state = WorkerState::Failed;
                dag.ready_nodes.clear();
            }

            dag.updated_at_ms = ts;
            dag.push_log(ExecutionLogEntry {
                timestamp_ms: ts,
                node_id: Some(node_id.to_string()),
                event: "gate_rejected".to_string(),
                message: format!("Approval gate rejected by {decided_by}."),
            });
        }

        let result = dag.clone();
        drop(guard);
        self.persist_current_state();
        Ok(result)
    }

    /// Retry a failed or rejected DAG node (and reset its downstream descendants),
    /// optionally overriding `node.params` and auto-resuming execution.
    pub fn retry_node(
        &self,
        dag_id: &str,
        node_id: &str,
        req: RetryNodeRequest,
        slurm_jobs_dir: &std::path::Path,
    ) -> Result<WorkflowDag, (StatusCode, Value)> {
        let mut guard = self.dags.write().map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": "Orchestrator state lock poisoned." }),
            )
        })?;
        let Some(dag) = guard.iter_mut().find(|d| d.id == dag_id) else {
            return Err((
                StatusCode::NOT_FOUND,
                json!({ "error": format!("Workflow DAG '{dag_id}' not found.") }),
            ));
        };

        if dag.status == WorkerState::Cancelled {
            return Err((
                StatusCode::CONFLICT,
                json!({
                    "error": format!("Workflow DAG '{dag_id}' has been cancelled and cannot retry nodes."),
                    "code": "DAG_CANCELLED"
                }),
            ));
        }

        let Some(target_idx) = dag.nodes.iter().position(|n| n.id == node_id) else {
            return Err((
                StatusCode::NOT_FOUND,
                json!({ "error": format!("Node '{node_id}' not found in DAG '{dag_id}'.") }),
            ));
        };

        if !matches!(
            dag.nodes[target_idx].status,
            NodeStatus::Failed | NodeStatus::Rejected
        ) {
            return Err((
                StatusCode::CONFLICT,
                json!({
                    "error": format!("Node '{node_id}' is not in a failed or rejected state."),
                    "code": "NODE_NOT_RETRYABLE"
                }),
            ));
        }

        // Apply optional parameter override on the retried node after validating size bounds.
        if let Some(new_params) = req.params {
            let mut merged_params = dag.nodes[target_idx].params.clone();
            if let (Some(existing_obj), Some(patch_obj)) = (
                merged_params.as_object_mut(),
                new_params.as_object(),
            ) {
                for (k, v) in patch_obj {
                    existing_obj.insert(k.clone(), v.clone());
                }
            } else {
                merged_params = new_params;
            }
            let params_bytes = serde_json::to_vec(&merged_params)
                .map(|b| b.len())
                .unwrap_or(usize::MAX);
            if params_bytes > MAX_NODE_PARAMS_BYTES {
                return Err((
                    StatusCode::BAD_REQUEST,
                    json!({
                        "error": format!(
                            "Node '{node_id}' params exceed maximum serialized size ({MAX_NODE_PARAMS_BYTES} bytes)."
                        ),
                        "code": "PARAMS_TOO_LARGE"
                    }),
                ));
            }
            dag.nodes[target_idx].params = merged_params;
        }

        // Collect target node and all downstream descendants via BFS.
        let mut to_reset: HashSet<String> = HashSet::new();
        let mut queue: VecDeque<String> = VecDeque::new();
        to_reset.insert(node_id.to_string());
        queue.push_back(node_id.to_string());
        while let Some(curr) = queue.pop_front() {
            for edge in &dag.edges {
                if edge.from == curr && to_reset.insert(edge.to.clone()) {
                    queue.push_back(edge.to.clone());
                }
            }
        }

        let ts = now_ms();
        for node in &mut dag.nodes {
            if to_reset.contains(&node.id) {
                node.status = NodeStatus::Pending;
                node.worker_state = WorkerState::Idle;
                node.error = None;
                node.output_artifact = None;
                node.started_at_ms = None;
                node.completed_at_ms = None;
                node.slurm_job_id = None;
                node.slurm_status = None;
                node.slurm_script_path = None;
                if let Some(gate) = node.approval_gate.as_mut() {
                    gate.status = ApprovalDecision::Pending;
                    gate.decided_by = None;
                    gate.decided_at_ms = None;
                    gate.note = None;
                }
            }
        }

        let ready = compute_ready_nodes(dag);
        for node in &mut dag.nodes {
            if ready.contains(&node.id) {
                node.status = NodeStatus::Ready;
            }
        }
        dag.ready_nodes = ready;

        // Recompute aggregate DAG status from all branches so unrelated running or
        // approval-gated parallel branches are preserved when `auto_resume` is false.
        let any_running = dag.nodes.iter().any(|n| n.status == NodeStatus::Running);
        let any_pending_approval = dag
            .nodes
            .iter()
            .any(|n| n.status == NodeStatus::PendingApproval);
        let any_failed = dag
            .nodes
            .iter()
            .any(|n| matches!(n.status, NodeStatus::Failed | NodeStatus::Rejected));
        let all_completed = !dag.nodes.is_empty()
            && dag.nodes.iter().all(|n| n.status == NodeStatus::Completed);
        let aggregate_state = if any_running {
            WorkerState::Running
        } else if any_pending_approval {
            WorkerState::WaitingApproval
        } else if !dag.ready_nodes.is_empty() {
            WorkerState::Idle
        } else if any_failed {
            WorkerState::Failed
        } else if all_completed {
            WorkerState::Completed
        } else {
            WorkerState::Idle
        };
        dag.status = aggregate_state;
        dag.worker_state = aggregate_state;
        dag.updated_at_ms = ts;
        dag.push_log(ExecutionLogEntry {
            timestamp_ms: ts,
            node_id: Some(node_id.to_string()),
            event: "node_retried".to_string(),
            message: format!(
                "Reset node '{node_id}' and {} downstream node(s) for retry.",
                to_reset.len().saturating_sub(1)
            ),
        });

        if req.auto_resume {
            advance_dag_with_slurm_dir(dag, slurm_jobs_dir);
        }

        let result = dag.clone();
        drop(guard);
        self.persist_current_state();
        Ok(result)
    }

    /// Approve or reject a DAG node, atomically reserving Slurm-targeted nodes before
    /// dispatching through `slurm_cluster::dispatch_sbatch_spec` without holding state
    /// locks across `.await`.
    pub async fn approve_node_with_slurm(
        &self,
        dag_id: &str,
        node_id: &str,
        req: ApproveNodeRequest,
        slurm_cluster: &SlurmClusterState,
    ) -> Result<WorkflowDag, (StatusCode, Value)> {
        self.approve_node_with_slurm_policy(dag_id, node_id, req, slurm_cluster, (true, String::new()))
            .await
    }

    /// Approve or reject a DAG node with explicit execution-policy enforcement for
    /// Slurm-targeted dispatches.
    pub async fn approve_node_with_slurm_policy(
        &self,
        dag_id: &str,
        node_id: &str,
        req: ApproveNodeRequest,
        slurm_cluster: &SlurmClusterState,
        execution_policy: (bool, String),
    ) -> Result<WorkflowDag, (StatusCode, Value)> {
        let reserve_ts = now_ms();
        let pending_slurm_req: Option<SbatchPreviewRequest> = {
            let mut guard = self.dags.write().map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": "Orchestrator state lock poisoned." }),
                )
            })?;
            let Some(dag) = guard.iter_mut().find(|d| d.id == dag_id) else {
                return Err((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("Workflow DAG '{dag_id}' not found.") }),
                ));
            };
            if dag.status == WorkerState::Cancelled {
                return Err((
                    StatusCode::CONFLICT,
                    json!({
                        "error": format!("Workflow DAG '{dag_id}' has been cancelled."),
                        "code": "DAG_CANCELLED"
                    }),
                ));
            }
            if dag.status == WorkerState::Failed {
                return Err((
                    StatusCode::CONFLICT,
                    json!({
                        "error": format!("Workflow DAG '{dag_id}' has failed and cannot be approved."),
                        "code": "DAG_FAILED"
                    }),
                ));
            }
            let Some(node_idx) = dag.nodes.iter().position(|n| n.id == node_id) else {
                return Err((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("Node '{node_id}' not found in DAG '{dag_id}'.") }),
                ));
            };
            if dag.nodes[node_idx].status != NodeStatus::PendingApproval {
                return Err((
                    StatusCode::CONFLICT,
                    json!({
                        "error": format!("Node '{node_id}' is not waiting for approval."),
                        "code": "NODE_NOT_PENDING_APPROVAL"
                    }),
                ));
            }
            if req.approved && dag.nodes[node_idx].execution_target == ExecutionTarget::Slurm {
                let (allowed, reason) = execution_policy;
                if !allowed {
                    return Err((
                        StatusCode::FORBIDDEN,
                        json!({
                            "error": reason,
                            "code": "EXECUTION_POLICY_DISABLED"
                        }),
                    ));
                }
                let sbatch_req = build_sbatch_request_for_node(dag_id, &dag.nodes[node_idx]);
                // Atomically reserve the node before releasing the lock so concurrent
                // approval requests cannot submit duplicate sbatch jobs.
                let node = &mut dag.nodes[node_idx];
                node.status = NodeStatus::Running;
                node.worker_state = WorkerState::Running;
                node.slurm_status = Some("submitting".to_string());
                if node.started_at_ms.is_none() {
                    node.started_at_ms = Some(reserve_ts);
                }
                dag.status = WorkerState::Running;
                dag.worker_state = WorkerState::Running;
                dag.updated_at_ms = reserve_ts;
                Some(sbatch_req)
            } else {
                None
            }
        };

        let Some(sbatch_req) = pending_slurm_req else {
            let this = self.clone();
            let dag_id_owned = dag_id.to_string();
            let node_id_owned = node_id.to_string();
            let jobs_dir = slurm_cluster.jobs_dir.clone();
            return tokio::task::spawn_blocking(move || {
                this.approve_node_with_slurm_dir(&dag_id_owned, &node_id_owned, req, &jobs_dir)
            })
            .await
            .map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": format!("Orchestrator approve task failed: {e}") }),
                )
            })?;
        };

        // Dispatch outside the RwLock guard so async sbatch submission does not block readers.
        let outcome = slurm_cluster::dispatch_sbatch_spec(slurm_cluster, &sbatch_req).await;

        let result = {
            let mut guard = self.dags.write().map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": "Orchestrator state lock poisoned." }),
                )
            })?;
        let Some(dag) = guard.iter_mut().find(|d| d.id == dag_id) else {
            return Err((
                StatusCode::NOT_FOUND,
                json!({ "error": format!("Workflow DAG '{dag_id}' not found.") }),
            ));
        };
        if dag.status == WorkerState::Cancelled {
            return Err((
                StatusCode::CONFLICT,
                json!({
                    "error": format!("Workflow DAG '{dag_id}' has been cancelled."),
                    "code": "DAG_CANCELLED"
                }),
            ));
        }
        let Some(node_idx) = dag.nodes.iter().position(|n| n.id == node_id) else {
            return Err((
                StatusCode::NOT_FOUND,
                json!({ "error": format!("Node '{node_id}' not found in DAG '{dag_id}'.") }),
            ));
        };
        if dag.nodes[node_idx].status != NodeStatus::Running {
            return Err((
                StatusCode::CONFLICT,
                json!({
                    "error": format!("Node '{node_id}' is no longer reserved for Slurm submission."),
                    "code": "NODE_NOT_PENDING_APPROVAL"
                }),
            ));
        }

        let ts = now_ms();
        let decided_by = req
            .decided_by
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("astronomer")
            .to_string();

        let dag_id_clone = dag.id.clone();
        let node = &mut dag.nodes[node_idx];
        if let Some(gate) = node.approval_gate.as_mut() {
            gate.status = ApprovalDecision::Approved;
            gate.decided_by = Some(decided_by.clone());
            gate.decided_at_ms = Some(ts);
            gate.note = req.note.clone();
        }
        if node.started_at_ms.is_none() {
            node.started_at_ms = Some(ts);
        }
        let upstream_ids: Vec<String> = node
            .input_artifacts
            .iter()
            .map(|a| a.id.clone())
            .collect();
        let node_label = node.label.clone();

        match outcome {
            SlurmDispatchOutcome::Submitted(resp) => {
                node.slurm_job_id = Some(resp.job_id.clone());
                node.slurm_status = Some("submitted".to_string());
                node.slurm_script_path = Some(resp.script_path.clone());
                node.output_artifact = Some(SharedArtifact::new(NodeArtifact {
                    id: format!("art-{dag_id_clone}-{}-slurm-{}", node.id, resp.job_id),
                    node_id: node.id.clone(),
                    name: format!("{}-slurm-{}.json", node.id, resp.job_id),
                    kind: "slurm_job_submission".to_string(),
                    mime_type: "application/json".to_string(),
                    summary: format!(
                        "Submitted Slurm job {} ({}) via sbatch; awaiting terminal completion.",
                        resp.job_id, resp.job_name
                    ),
                    payload: json!({
                        "execution_target": "slurm",
                        "slurm_available": true,
                        "slurm_status": "submitted",
                        "slurm_job_id": resp.job_id,
                        "job_name": resp.job_name,
                        "toolkit": resp.toolkit,
                        "script_path": resp.script_path,
                        "log_path": resp.log_path,
                        "err_path": resp.err_path,
                        "script": resp.script,
                        "upstream_artifacts": upstream_ids,
                    }),
                    produced_at_ms: ts,
                }));
                // Keep the node running until Slurm accounting confirms terminal completion;
                // downstream dependents must not execute while the HPC job is queued/running.
                node.status = NodeStatus::Running;
                node.worker_state = WorkerState::Running;
                node.completed_at_ms = None;
                let job_id_log = resp.job_id.clone();
                dag.status = WorkerState::Running;
                dag.worker_state = WorkerState::Running;
                dag.ready_nodes = compute_ready_nodes(dag);
                dag.updated_at_ms = ts;
                dag.push_log(ExecutionLogEntry {
                    timestamp_ms: ts,
                    node_id: Some(node_id.to_string()),
                    event: "slurm_submitted".to_string(),
                    message: format!(
                        "Approval gate for '{node_label}' approved by {decided_by}; dispatched Slurm job {job_id_log} (awaiting completion)."
                    ),
                });
            }
            SlurmDispatchOutcome::SlurmUnavailable {
                preview,
                script_path,
                reason,
            } => {
                node.slurm_job_id = None;
                node.slurm_status = Some("slurm_unavailable".to_string());
                node.slurm_script_path = script_path.clone();
                node.output_artifact = Some(SharedArtifact::new(NodeArtifact {
                    id: format!("art-{dag_id_clone}-{}-sbatch-ready", node.id),
                    node_id: node.id.clone(),
                    name: preview.script_filename.clone(),
                    kind: "slurm_script_ready".to_string(),
                    mime_type: "text/x-shellscript".to_string(),
                    summary: format!(
                        "Slurm unavailable on this host; ready-to-run script {} prepared ({} CPUs, {} GB, {}).",
                        preview.script_filename, preview.cpus_per_task, preview.mem_gb, preview.walltime
                    ),
                    payload: json!({
                        "execution_target": "slurm",
                        "slurm_available": false,
                        "slurm_status": "slurm_unavailable",
                        "reason": reason,
                        "toolkit": preview.toolkit,
                        "job_name": preview.job_name,
                        "partition": preview.partition,
                        "nodes": preview.nodes,
                        "cpus": preview.cpus_per_task,
                        "cpus_per_task": preview.cpus_per_task,
                        "mem_gb": preview.mem_gb,
                        "gpus": preview.gpus,
                        "walltime": preview.walltime,
                        "script_filename": preview.script_filename,
                        "script_path": script_path,
                        "estimated_command": preview.estimated_command,
                        "warnings": preview.warnings,
                        "script": preview.script,
                        "upstream_artifacts": upstream_ids,
                    }),
                    produced_at_ms: ts,
                }));
                // Transition out of Running so the DAG cannot wedge permanently when Slurm is
                // unavailable on this host. The prepared sbatch script remains attached as an
                // artifact, and the node can be retried once Slurm is reachable.
                node.status = NodeStatus::Failed;
                node.worker_state = WorkerState::Failed;
                node.error = Some(reason.clone());
                node.completed_at_ms = None;
                recompute_dag_state(dag);
                dag.push_log(ExecutionLogEntry {
                    timestamp_ms: ts,
                    node_id: Some(node_id.to_string()),
                    event: "slurm_unavailable".to_string(),
                    message: format!(
                        "Approved '{node_label}' by {decided_by}; Slurm is unavailable on this host (status=slurm_unavailable). Ready-to-run sbatch script '{}' attached as artifact; node marked failed and retryable.",
                        preview.script_filename
                    ),
                });
            }
            SlurmDispatchOutcome::Failed { message, .. } => {
                node.slurm_status = Some("submission_failed".to_string());
                node.status = NodeStatus::Failed;
                node.worker_state = WorkerState::Failed;
                node.error = Some(message.clone());
                dag.status = WorkerState::Failed;
                dag.worker_state = WorkerState::Failed;
                dag.ready_nodes.clear();
                dag.updated_at_ms = ts;
                dag.push_log(ExecutionLogEntry {
                    timestamp_ms: ts,
                    node_id: Some(node_id.to_string()),
                    event: "slurm_failed".to_string(),
                    message: format!("Slurm dispatch failed for '{node_label}': {message}"),
                });
            }
        }

            dag.clone()
        };
        self.persist_current_state_async().await;
        Ok(result)
    }
    ///
    /// When Slurm accounting confirms terminal success (`completed` with exit code `0:0`),
    /// transitions the running node to `Completed`, records collected result metadata, and
    /// advances downstream dependents. Verified terminal failures transition the node and
    /// DAG to `Failed`.
    pub async fn get_node_slurm_status(
        &self,
        dag_id: &str,
        node_id: &str,
        slurm_cluster: &SlurmClusterState,
    ) -> Result<Value, (StatusCode, Value)> {
        let (mut node_snapshot, mut dag_status): (DagNode, WorkerState) = {
            let guard = self.dags.read().map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": "Orchestrator state lock poisoned." }),
                )
            })?;
            let Some(dag) = guard.iter().find(|d| d.id == dag_id) else {
                return Err((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("Workflow DAG '{dag_id}' not found.") }),
                ));
            };
            let Some(node) = dag.nodes.iter().find(|n| n.id == node_id) else {
                return Err((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("Node '{node_id}' not found in DAG '{dag_id}'.") }),
                ));
            };
            (node.clone(), dag.status)
        };

        let binaries = slurm_cluster.backend.probe_binaries();
        let slurm_available = binaries.any_available();

        let (live_status, resolved_slurm_status, script_path) =
            if let Some(ref job_id) = node_snapshot.slurm_job_id {
                let live = slurm_cluster::query_slurm_job_live_status(slurm_cluster, job_id).await;
                let state_str = live.queue_state.clone();
                let sp = live
                    .script_path
                    .clone()
                    .or_else(|| node_snapshot.slurm_script_path.clone());
                let ts = now_ms();
                // Sync latest observed Slurm state and advance DAG only on verified terminal state.
                let mut should_persist = false;
                if let Ok(mut guard) = self.dags.write() {
                    if let Some(dag) = guard.iter_mut().find(|d| d.id == dag_id) {
                        if let Some(node_idx) = dag.nodes.iter().position(|n| n.id == node_id) {
                            dag.nodes[node_idx].slurm_status = Some(state_str.clone());
                            let is_running = dag.nodes[node_idx].status == NodeStatus::Running;
                            if is_running && state_str == "completed" {
                                let node_label = dag.nodes[node_idx].label.clone();
                                let prev_payload = dag.nodes[node_idx]
                                    .output_artifact
                                    .as_ref()
                                    .map(|a| a.payload.clone())
                                    .unwrap_or_else(|| json!({}));
                                let mut payload_obj = prev_payload
                                    .as_object()
                                    .cloned()
                                    .unwrap_or_default();
                                payload_obj.insert("slurm_status".to_string(), json!("completed"));
                                payload_obj.insert("slurm_job_id".to_string(), json!(job_id));
                                payload_obj.insert("exit_code".to_string(), json!(live.exit_code));
                                payload_obj.insert("log_available".to_string(), json!(live.log_available));
                                payload_obj.insert("stdout_path".to_string(), json!(live.stdout_path));
                                payload_obj.insert("stderr_path".to_string(), json!(live.stderr_path));
                                payload_obj.insert("stdout_tail".to_string(), json!(live.stdout_tail));
                                payload_obj.insert("stderr_tail".to_string(), json!(live.stderr_tail));
                                dag.nodes[node_idx].output_artifact = Some(SharedArtifact::new(NodeArtifact {
                                    id: format!("art-{dag_id}-{node_id}-slurm-{job_id}-result"),
                                    node_id: node_id.to_string(),
                                    name: format!("{node_id}-slurm-{job_id}-result.json"),
                                    kind: "slurm_job_result".to_string(),
                                    mime_type: "application/json".to_string(),
                                    summary: format!(
                                        "Slurm job {job_id} completed successfully (exit_code={}).",
                                        live.exit_code.as_deref().unwrap_or("0:0")
                                    ),
                                    payload: Value::Object(payload_obj),
                                    produced_at_ms: ts,
                                }));
                                dag.nodes[node_idx].status = NodeStatus::Completed;
                                dag.nodes[node_idx].worker_state = WorkerState::Completed;
                                dag.nodes[node_idx].completed_at_ms = Some(ts);
                                dag.push_log(ExecutionLogEntry {
                                    timestamp_ms: ts,
                                    node_id: Some(node_id.to_string()),
                                    event: "slurm_completed".to_string(),
                                    message: format!(
                                        "Slurm job {job_id} for '{node_label}' verified completed via accounting; advancing downstream nodes."
                                    ),
                                });
                                advance_dag_with_slurm_dir(dag, &slurm_cluster.jobs_dir);
                            } else if is_running
                                && matches!(
                                    state_str.as_str(),
                                    "failed"
                                        | "cancelled"
                                        | "timeout"
                                        | "out_of_memory"
                                        | "node_fail"
                                        | "preempted"
                                        | "boot_fail"
                                        | "deadline"
                                )
                            {
                                let node_label = dag.nodes[node_idx].label.clone();
                                let exit_suffix = live
                                    .exit_code
                                    .as_deref()
                                    .map(|c| format!(" (exit_code={c})"))
                                    .unwrap_or_default();
                                let err_msg = format!(
                                    "Slurm job {job_id} terminated with state '{state_str}'{exit_suffix}."
                                );
                                dag.nodes[node_idx].status = NodeStatus::Failed;
                                dag.nodes[node_idx].worker_state = WorkerState::Failed;
                                dag.nodes[node_idx].error = Some(err_msg.clone());
                                dag.status = WorkerState::Failed;
                                dag.worker_state = WorkerState::Failed;
                                dag.ready_nodes.clear();
                                dag.updated_at_ms = ts;
                                dag.push_log(ExecutionLogEntry {
                                    timestamp_ms: ts,
                                    node_id: Some(node_id.to_string()),
                                    event: "slurm_failed".to_string(),
                                    message: format!("Slurm job for '{node_label}' failed: {err_msg}"),
                                });
                            }
                            node_snapshot = dag.nodes[node_idx].clone();
                            dag_status = dag.status;
                        }
                    }
                    should_persist = true;
                }
                if should_persist {
                    self.persist_current_state_async().await;
                }
                (Some(live), state_str, sp)
            } else {
                let st = node_snapshot.slurm_status.clone().unwrap_or_else(|| {
                    if node_snapshot.execution_target == ExecutionTarget::Slurm {
                        if slurm_available {
                            "pending".to_string()
                        } else {
                            "slurm_unavailable".to_string()
                        }
                    } else {
                        "local".to_string()
                    }
                });
                (None, st, node_snapshot.slurm_script_path.clone())
            };

        let script_preview = node_snapshot
            .output_artifact
            .as_ref()
            .and_then(|a| a.payload.get("script"))
            .and_then(Value::as_str)
            .map(str::to_string);

        Ok(json!({
            "dag_id": dag_id,
            "node_id": node_id,
            "dag_status": dag_status,
            "node_status": node_snapshot.status,
            "execution_target": node_snapshot.execution_target,
            "slurm_available": slurm_available,
            "binaries": binaries,
            "slurm_status": resolved_slurm_status,
            "exit_code": live_status.as_ref().and_then(|l| l.exit_code.clone()),
            "slurm_job_id": node_snapshot.slurm_job_id,
            "slurm_spec": node_snapshot.slurm_spec,
            "script_path": script_path,
            "script": script_preview,
            "queue_job": live_status.as_ref().and_then(|l| l.queue_job.clone()),
            "log_available": live_status.as_ref().is_some_and(|l| l.log_available),
            "stdout_path": live_status.as_ref().and_then(|l| l.stdout_path.clone()),
            "stderr_path": live_status.as_ref().and_then(|l| l.stderr_path.clone()),
            "stdout_tail": live_status.as_ref().map(|l| l.stdout_tail.clone()).unwrap_or_default(),
            "stderr_tail": live_status.as_ref().map(|l| l.stderr_tail.clone()).unwrap_or_default(),
            "warnings": live_status.as_ref().map(|l| l.warnings.clone()).unwrap_or_default(),
            "output_artifact": node_snapshot.output_artifact,
        }))
    }

    pub fn cancel_dag(&self, dag_id: &str) -> Result<WorkflowDag, (StatusCode, Value)> {
        let mut guard = self.dags.write().map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": "Orchestrator state lock poisoned." }),
            )
        })?;
        let Some(dag) = guard.iter_mut().find(|d| d.id == dag_id) else {
            return Err((
                StatusCode::NOT_FOUND,
                json!({ "error": format!("Workflow DAG '{dag_id}' not found.") }),
            ));
        };

        if dag.status == WorkerState::Cancelled {
            return Ok(dag.clone());
        }

        let ts = now_ms();
        for node in &mut dag.nodes {
            if !matches!(
                node.status,
                NodeStatus::Completed | NodeStatus::Failed | NodeStatus::Rejected
            ) {
                node.status = NodeStatus::Cancelled;
                node.worker_state = WorkerState::Cancelled;
            }
        }
        dag.status = WorkerState::Cancelled;
        dag.worker_state = WorkerState::Cancelled;
        dag.ready_nodes.clear();
        dag.updated_at_ms = ts;
        dag.push_log(ExecutionLogEntry {
            timestamp_ms: ts,
            node_id: None,
            event: "dag_cancelled".to_string(),
            message: format!("Workflow DAG '{dag_id}' cancelled."),
        });

        let result = dag.clone();
        drop(guard);
        self.persist_current_state();
        Ok(result)
    }

    /// Run/advance a DAG using full `AppState` so `ExecutionMode::Live` local nodes
    /// execute real scientific tools via `ai_workspace::execute_scientific_tool`.
    pub async fn run_dag_with_state(
        &self,
        dag_id: &str,
        state: &AppState,
    ) -> Result<WorkflowDag, (StatusCode, Value)> {
        let mode = {
            let guard = self.dags.read().map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": "Orchestrator state lock poisoned." }),
                )
            })?;
            let Some(dag) = guard.iter().find(|d| d.id == dag_id) else {
                return Err((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("Workflow DAG '{dag_id}' not found.") }),
                ));
            };
            if dag.status == WorkerState::Cancelled {
                return Err((
                    StatusCode::CONFLICT,
                    json!({
                        "error": format!("Workflow DAG '{dag_id}' has been cancelled and cannot be resumed."),
                        "code": "DAG_CANCELLED"
                    }),
                ));
            }
            if dag.status == WorkerState::Failed {
                return Err((
                    StatusCode::CONFLICT,
                    json!({
                        "error": format!("Workflow DAG '{dag_id}' is in failed state."),
                        "code": "DAG_FAILED"
                    }),
                ));
            }
            if dag.status == WorkerState::Completed {
                return Ok(dag.clone());
            }
            dag.execution_mode
        };

        if mode == ExecutionMode::Simulated {
            let orchestrator = self.clone();
            let id_owned = dag_id.to_string();
            let jobs_dir = state.slurm_cluster.jobs_dir.clone();
            return tokio::task::spawn_blocking(move || {
                orchestrator.run_dag_with_slurm_dir(&id_owned, &jobs_dir)
            })
            .await
            .map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": format!("Orchestrator run task failed: {e}") }),
                )
            })?;
        }

        // ExecutionMode::Live — execute local nodes asynchronously via execute_scientific_tool
        // without holding the RwLock across `.await` points.
        let slurm_jobs_dir = state.slurm_cluster.jobs_dir.clone();
        loop {
            let next_local_task: Option<(String, String, String, Value, Vec<SharedArtifact>)> = {
                let mut guard = self.dags.write().map_err(|_| {
                    (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        json!({ "error": "Orchestrator state lock poisoned." }),
                    )
                })?;
                let Some(dag) = guard.iter_mut().find(|d| d.id == dag_id) else {
                    return Err((
                        StatusCode::NOT_FOUND,
                        json!({ "error": format!("Workflow DAG '{dag_id}' not found.") }),
                    ));
                };
                if matches!(dag.status, WorkerState::Cancelled | WorkerState::Failed) {
                    dag.ready_nodes.clear();
                    break;
                }

                let ready = compute_ready_nodes(dag);
                if ready.is_empty() {
                    recompute_dag_state(dag);
                    break;
                }

                let mut spawned_local = None;
                let mut made_sync_progress = false;

                for node_id in ready {
                    let upstream_ids: Vec<String> = dag
                        .edges
                        .iter()
                        .filter(|e| e.to == node_id)
                        .map(|e| e.from.clone())
                        .collect();
                    let upstream_artifacts: Vec<SharedArtifact> = dag
                        .nodes
                        .iter()
                        .filter(|n| upstream_ids.contains(&n.id))
                        .filter_map(|n| n.output_artifact.clone())
                        .collect();

                    let Some(node_idx) = dag.nodes.iter().position(|n| n.id == node_id) else {
                        continue;
                    };
                    let ts = now_ms();
                    let is_slurm = dag.nodes[node_idx].execution_target == ExecutionTarget::Slurm;
                    let tool_requires_confirm = !is_slurm
                        && crate::ai_workspace::live_dag_tool_requires_confirmation(
                            &dag.nodes[node_idx].tool,
                        );
                    let gate_already_approved = dag.nodes[node_idx]
                        .approval_gate
                        .as_ref()
                        .is_some_and(|g| g.status == ApprovalDecision::Approved);
                    let needs_approval = is_slurm
                        || dag.nodes[node_idx]
                            .approval_gate
                            .as_ref()
                            .is_some_and(|g| g.required && g.status == ApprovalDecision::Pending)
                        || (tool_requires_confirm && !gate_already_approved);

                    if is_slurm {
                        let dag_id_clone = dag.id.clone();
                        let node = &mut dag.nodes[node_idx];
                        node.started_at_ms = Some(ts);
                        node.input_artifacts = upstream_artifacts.clone();
                        let sbatch_req = build_sbatch_request_for_node(&dag_id_clone, node);
                        match slurm_cluster::preview_sbatch_for_spec(&sbatch_req, &slurm_jobs_dir) {
                            Ok(preview) => {
                                let upstream_art_ids: Vec<&str> =
                                    upstream_artifacts.iter().map(|a| a.id.as_str()).collect();
                                let summary = format!(
                                    "Validated Slurm sbatch preview for {} ({}N, {} CPUs, {} GB, {}, partition={}).",
                                    preview.toolkit,
                                    preview.nodes,
                                    preview.cpus_per_task,
                                    preview.mem_gb,
                                    preview.walltime,
                                    preview.partition
                                );
                                node.output_artifact = Some(SharedArtifact::new(NodeArtifact {
                                    id: format!("art-{dag_id_clone}-{}-sbatch", node.id),
                                    node_id: node.id.clone(),
                                    name: preview.script_filename.clone(),
                                    kind: "slurm_sbatch_preview".to_string(),
                                    mime_type: "text/x-shellscript".to_string(),
                                    summary: summary.clone(),
                                    payload: json!({
                                        "simulated": false,
                                        "execution_mode": "live",
                                        "execution_target": "slurm",
                                        "slurm_status": "preview_ready",
                                        "toolkit": preview.toolkit,
                                        "job_name": preview.job_name,
                                        "partition": preview.partition,
                                        "nodes": preview.nodes,
                                        "cpus": preview.cpus_per_task,
                                        "cpus_per_task": preview.cpus_per_task,
                                        "mem_gb": preview.mem_gb,
                                        "gpus": preview.gpus,
                                        "walltime": preview.walltime,
                                        "output_dir": preview.output_dir,
                                        "script_filename": preview.script_filename,
                                        "estimated_command": preview.estimated_command,
                                        "warnings": preview.warnings,
                                        "script": preview.script,
                                        "upstream_artifacts": upstream_art_ids,
                                    }),
                                    produced_at_ms: ts,
                                }));
                                node.slurm_status = Some("preview_ready".to_string());
                                node.status = NodeStatus::PendingApproval;
                                node.worker_state = WorkerState::WaitingApproval;
                                let prompt = node
                                    .approval_gate
                                    .as_ref()
                                    .map(|g| g.prompt.clone())
                                    .unwrap_or_else(|| {
                                        "Review validated Slurm sbatch script before dispatch."
                                            .to_string()
                                    });
                                dag.push_log(ExecutionLogEntry {
                                    timestamp_ms: ts,
                                    node_id: Some(node_id.clone()),
                                    event: "pending_approval".to_string(),
                                    message: format!(
                                        "Generated validated Slurm sbatch preview ({summary}). Paused at approval gate: {prompt}"
                                    ),
                                });
                            }
                            Err(err_msg) => {
                                node.slurm_status = Some("invalid_spec".to_string());
                                node.status = NodeStatus::Failed;
                                node.worker_state = WorkerState::Failed;
                                node.error = Some(err_msg.clone());
                                dag.push_log(ExecutionLogEntry {
                                    timestamp_ms: ts,
                                    node_id: Some(node_id.clone()),
                                    event: "slurm_spec_invalid".to_string(),
                                    message: format!("Slurm sbatch validation failed: {err_msg}"),
                                });
                            }
                        }
                        made_sync_progress = true;
                        continue;
                    }

                    if needs_approval {
                        let dag_id_clone = dag.id.clone();
                        let node = &mut dag.nodes[node_idx];
                        if node.approval_gate.is_none() {
                            node.approval_gate = Some(ApprovalGate {
                                required: true,
                                prompt: format!(
                                    "Live tool '{}' requires explicit human confirmation before execution.",
                                    node.tool
                                ),
                                status: ApprovalDecision::Pending,
                                decided_by: None,
                                decided_at_ms: None,
                                note: None,
                            });
                        }
                        node.started_at_ms = Some(ts);
                        node.input_artifacts = upstream_artifacts.clone();
                        let upstream_art_ids: Vec<&str> =
                            upstream_artifacts.iter().map(|a| a.id.as_str()).collect();
                        let prompt = node
                            .approval_gate
                            .as_ref()
                            .map(|g| g.prompt.clone())
                            .unwrap_or_else(|| "Human approval required before live execution.".to_string());
                        node.output_artifact = Some(SharedArtifact::new(NodeArtifact {
                            id: format!("art-{dag_id_clone}-{}-preview", node.id),
                            node_id: node.id.clone(),
                            name: format!("{}-live-preview.json", node.id),
                            kind: "live_execution_preview".to_string(),
                            mime_type: "application/json".to_string(),
                            summary: format!(
                                "Awaiting approval to execute live local tool '{}' for '{}'.",
                                node.tool, node.label
                            ),
                            payload: json!({
                                "simulated": false,
                                "execution_mode": "live",
                                "execution_target": "local",
                                "status": "pending_approval",
                                "tool": node.tool,
                                "params": node.params,
                                "upstream_artifacts": upstream_art_ids,
                            }),
                            produced_at_ms: ts,
                        }));
                        let node_label = node.label.clone();
                        node.status = NodeStatus::PendingApproval;
                        node.worker_state = WorkerState::WaitingApproval;
                        dag.push_log(ExecutionLogEntry {
                            timestamp_ms: ts,
                            node_id: Some(node_id.clone()),
                            event: "pending_approval".to_string(),
                            message: format!(
                                "Paused before live local execution of '{node_label}': {prompt}"
                            ),
                        });
                        made_sync_progress = true;
                        continue;
                    }

                    // Reserve this local node for async live execution outside the lock.
                    let node = &mut dag.nodes[node_idx];
                    node.status = NodeStatus::Running;
                    node.worker_state = WorkerState::Running;
                    node.started_at_ms = Some(ts);
                    node.input_artifacts = upstream_artifacts.clone();
                    dag.status = WorkerState::Running;
                    dag.worker_state = WorkerState::Running;
                    spawned_local = Some((
                        node.id.clone(),
                        node.label.clone(),
                        node.tool.clone(),
                        node.params.clone(),
                        upstream_artifacts,
                    ));
                    break;
                }

                if spawned_local.is_none() && !made_sync_progress {
                    recompute_dag_state(dag);
                    break;
                }
                spawned_local
            };

            let Some((node_id, node_label, node_tool, node_params, upstream_artifacts)) =
                next_local_task
            else {
                continue;
            };

            let exec_res = execute_live_local_node(
                state,
                dag_id,
                &node_id,
                &node_label,
                &node_tool,
                &node_params,
                &upstream_artifacts,
            )
            .await;

            let end_ts = now_ms();
            let mut guard = self.dags.write().map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": "Orchestrator state lock poisoned." }),
                )
            })?;
            let Some(dag) = guard.iter_mut().find(|d| d.id == dag_id) else {
                return Err((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("Workflow DAG '{dag_id}' not found.") }),
                ));
            };
            if dag.status == WorkerState::Cancelled {
                break;
            }
            if let Some(node) = dag.nodes.iter_mut().find(|n| n.id == node_id) {
                match exec_res {
                    Ok(artifact) => {
                        let summary = artifact.summary.clone();
                        node.output_artifact = Some(artifact);
                        node.status = NodeStatus::Completed;
                        node.worker_state = WorkerState::Completed;
                        node.completed_at_ms = Some(end_ts);
                        node.error = None;
                        dag.push_log(ExecutionLogEntry {
                            timestamp_ms: end_ts,
                            node_id: Some(node_id.clone()),
                            event: "node_completed".to_string(),
                            message: format!(
                                "Completed live local node '{}' (handed off {} upstream artifact(s)): {}",
                                node_label,
                                upstream_artifacts.len(),
                                summary
                            ),
                        });
                    }
                    Err(err_msg) => {
                        node.status = NodeStatus::Failed;
                        node.worker_state = WorkerState::Failed;
                        node.completed_at_ms = Some(end_ts);
                        node.error = Some(err_msg.clone());
                        dag.push_log(ExecutionLogEntry {
                            timestamp_ms: end_ts,
                            node_id: Some(node_id.clone()),
                            event: "node_failed".to_string(),
                            message: err_msg,
                        });
                    }
                }
            }
            recompute_dag_state(dag);
        }

        let result = {
            let mut guard = self.dags.write().map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": "Orchestrator state lock poisoned." }),
                )
            })?;
            let Some(dag) = guard.iter_mut().find(|d| d.id == dag_id) else {
                return Err((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("Workflow DAG '{dag_id}' not found.") }),
                ));
            };
            if dag.status != WorkerState::Cancelled {
                recompute_dag_state(dag);
            }
            dag.clone()
        };
        self.persist_current_state_async().await;
        Ok(result)
    }

    /// Approve/reject a node with full `AppState` support: dispatches Slurm jobs for
    /// Slurm-targeted nodes and executes real local tools for `ExecutionMode::Live` local nodes.
    pub async fn approve_node_with_state(
        &self,
        dag_id: &str,
        node_id: &str,
        req: ApproveNodeRequest,
        state: &AppState,
    ) -> Result<WorkflowDag, (StatusCode, Value)> {
        let is_live_local_approve = {
            let guard = self.dags.read().map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": "Orchestrator state lock poisoned." }),
                )
            })?;
            guard
                .iter()
                .find(|d| d.id == dag_id)
                .is_some_and(|dag| {
                    req.approved
                        && dag.execution_mode == ExecutionMode::Live
                        && dag.nodes.iter().any(|n| {
                            n.id == node_id && n.execution_target == ExecutionTarget::Local
                        })
                })
        };

        if !is_live_local_approve {
            return self
                .approve_node_with_slurm_policy(
                    dag_id,
                    node_id,
                    req,
                    &state.slurm_cluster,
                    state.notebook.execution_policy(),
                )
                .await;
        }

        // Validate field lengths before mutating state.
        if req.note.as_deref().is_some_and(|s| s.len() > MAX_TEXT_FIELD_LEN) {
            return Err((
                StatusCode::BAD_REQUEST,
                json!({
                    "error": format!("Approval note exceeds maximum length ({MAX_TEXT_FIELD_LEN} bytes)."),
                    "code": "FIELD_TOO_LARGE"
                }),
            ));
        }
        if req.decided_by.as_deref().is_some_and(|s| s.len() > MAX_SHORT_FIELD_LEN) {
            return Err((
                StatusCode::BAD_REQUEST,
                json!({
                    "error": format!("Approval decided_by exceeds maximum length ({MAX_SHORT_FIELD_LEN} bytes)."),
                    "code": "FIELD_TOO_LARGE"
                }),
            ));
        }

        let decided_by = req
            .decided_by
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("astronomer")
            .to_string();
        let ts = now_ms();

        let (node_label, node_tool, node_params, upstream_artifacts) = {
            let mut guard = self.dags.write().map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": "Orchestrator state lock poisoned." }),
                )
            })?;
            let Some(dag) = guard.iter_mut().find(|d| d.id == dag_id) else {
                return Err((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("Workflow DAG '{dag_id}' not found.") }),
                ));
            };
            if dag.status == WorkerState::Cancelled {
                return Err((
                    StatusCode::CONFLICT,
                    json!({
                        "error": format!("Workflow DAG '{dag_id}' has been cancelled."),
                        "code": "DAG_CANCELLED"
                    }),
                ));
            }
            if dag.status == WorkerState::Failed {
                return Err((
                    StatusCode::CONFLICT,
                    json!({
                        "error": format!("Workflow DAG '{dag_id}' is in failed state."),
                        "code": "DAG_FAILED"
                    }),
                ));
            }
            let Some(node_idx) = dag.nodes.iter().position(|n| n.id == node_id) else {
                return Err((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("Node '{node_id}' not found in DAG '{dag_id}'.") }),
                ));
            };
            if dag.nodes[node_idx].status != NodeStatus::PendingApproval {
                return Err((
                    StatusCode::CONFLICT,
                    json!({
                        "error": format!("Node '{node_id}' is not waiting for approval."),
                        "code": "NODE_NOT_PENDING_APPROVAL"
                    }),
                ));
            }
            let node = &mut dag.nodes[node_idx];
            if let Some(gate) = node.approval_gate.as_mut() {
                gate.status = ApprovalDecision::Approved;
                gate.decided_by = Some(decided_by.clone());
                gate.decided_at_ms = Some(ts);
                gate.note = req.note.clone();
            }
            node.status = NodeStatus::Running;
            node.worker_state = WorkerState::Running;
            if node.started_at_ms.is_none() {
                node.started_at_ms = Some(ts);
            }
            dag.status = WorkerState::Running;
            dag.worker_state = WorkerState::Running;
            dag.updated_at_ms = ts;
            (
                node.label.clone(),
                node.tool.clone(),
                node.params.clone(),
                node.input_artifacts.clone(),
            )
        };

        let exec_res = execute_live_local_node(
            state,
            dag_id,
            node_id,
            &node_label,
            &node_tool,
            &node_params,
            &upstream_artifacts,
        )
        .await;

        let end_ts = now_ms();
        let (dag_after, should_resume) = {
            let mut guard = self.dags.write().map_err(|_| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "error": "Orchestrator state lock poisoned." }),
                )
            })?;
            let Some(dag) = guard.iter_mut().find(|d| d.id == dag_id) else {
                return Err((
                    StatusCode::NOT_FOUND,
                    json!({ "error": format!("Workflow DAG '{dag_id}' not found.") }),
                ));
            };
            if dag.status == WorkerState::Cancelled
                || dag
                    .nodes
                    .iter()
                    .find(|n| n.id == node_id)
                    .is_some_and(|n| n.status == NodeStatus::Cancelled)
            {
                return Err((
                    StatusCode::CONFLICT,
                    json!({
                        "error": format!("Workflow DAG '{dag_id}' has been cancelled."),
                        "code": "DAG_CANCELLED"
                    }),
                ));
            }
            let succeeded = if let Some(node) = dag.nodes.iter_mut().find(|n| n.id == node_id) {
                match exec_res {
                    Ok(artifact) => {
                        let summary = artifact.summary.clone();
                        node.output_artifact = Some(artifact);
                        node.status = NodeStatus::Completed;
                        node.worker_state = WorkerState::Completed;
                        node.completed_at_ms = Some(end_ts);
                        node.error = None;
                        dag.push_log(ExecutionLogEntry {
                            timestamp_ms: end_ts,
                            node_id: Some(node_id.to_string()),
                            event: "gate_approved".to_string(),
                            message: format!(
                                "Approval gate for '{node_label}' approved by {decided_by}; executed live local tool: {summary}"
                            ),
                        });
                        true
                    }
                    Err(err_msg) => {
                        node.status = NodeStatus::Failed;
                        node.worker_state = WorkerState::Failed;
                        node.completed_at_ms = Some(end_ts);
                        node.error = Some(err_msg.clone());
                        dag.push_log(ExecutionLogEntry {
                            timestamp_ms: end_ts,
                            node_id: Some(node_id.to_string()),
                            event: "node_failed".to_string(),
                            message: err_msg,
                        });
                        false
                    }
                }
            } else {
                false
            };
            recompute_dag_state(dag);
            let should_resume = succeeded && req.auto_resume;
            if !should_resume {
                let next_ready = dag.ready_nodes.clone();
                for node in &mut dag.nodes {
                    if node.status == NodeStatus::Pending && next_ready.contains(&node.id) {
                        node.status = NodeStatus::Ready;
                    }
                }
            }
            (dag.clone(), should_resume)
        };

        self.persist_current_state_async().await;
        if should_resume {
            self.run_dag_with_state(dag_id, state).await
        } else {
            Ok(dag_after)
        }
    }

    /// Retry a failed/rejected node and resume in Live or Simulated mode.
    pub async fn retry_node_with_state(
        &self,
        dag_id: &str,
        node_id: &str,
        req: RetryNodeRequest,
        state: &AppState,
    ) -> Result<WorkflowDag, (StatusCode, Value)> {
        let auto_resume = req.auto_resume;
        let is_live = self
            .dags
            .read()
            .ok()
            .and_then(|g| g.iter().find(|d| d.id == dag_id).map(|d| d.execution_mode))
            == Some(ExecutionMode::Live);

        let reset_req = RetryNodeRequest {
            params: req.params,
            auto_resume: if is_live { false } else { auto_resume },
        };

        let orchestrator = self.clone();
        let dag_id_owned = dag_id.to_string();
        let node_id_owned = node_id.to_string();
        let jobs_dir = state.slurm_cluster.jobs_dir.clone();
        let dag = tokio::task::spawn_blocking(move || {
            orchestrator.retry_node(&dag_id_owned, &node_id_owned, reset_req, &jobs_dir)
        })
        .await
        .map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": format!("Orchestrator retry task failed: {e}") }),
            )
        })??;

        if is_live && auto_resume {
            self.run_dag_with_state(dag_id, state).await
        } else {
            Ok(dag)
        }
    }
}

fn mirror_dag_artifacts_to_workspace(state: &AppState, dag: &WorkflowDag) {
    for node in &dag.nodes {
        if node.status != NodeStatus::Completed {
            continue;
        }
        let Some(ref art) = node.output_artifact else {
            continue;
        };
        let content = serde_json::to_string_pretty(&art.payload)
            .unwrap_or_else(|_| art.payload.to_string());
        state.ai_workspace.upsert_external_artifact(
            art.id.clone(),
            art.name.clone(),
            "json".to_string(),
            art.mime_type.clone(),
            Some(dag.id.clone()),
            art.summary.clone(),
            content,
            art.produced_at_ms,
        );
    }
}

// ---------------------------------------------------------------------------
// Axum HTTP handlers
// ---------------------------------------------------------------------------

pub async fn templates_get_handler(State(state): State<AppState>) -> Json<Value> {
    Json(json!({
        "templates": state.agent_orchestrator.list_templates()
    }))
}

pub async fn dags_get_handler(
    State(state): State<AppState>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    match state.agent_orchestrator.try_list_dags() {
        Ok(dags) => Ok(Json(json!({ "dags": dags }))),
        Err((status, body)) => Err((status, Json(body))),
    }
}

pub async fn dags_post_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateDagRequest>,
) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    let orchestrator = state.agent_orchestrator.clone();
    let jobs_dir = state.slurm_cluster.jobs_dir.clone();
    let res = tokio::task::spawn_blocking(move || {
        orchestrator.create_dag_with_slurm_dir(req, &jobs_dir)
    })
        .await
        .map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("Orchestrator create task failed: {e}") })),
            )
        })?;
    match res {
        Ok(dag) => Ok((StatusCode::CREATED, Json(json!({ "dag": dag })))),
        Err((status, body)) => Err((status, Json(body))),
    }
}

pub async fn dag_run_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    match state
        .agent_orchestrator
        .run_dag_with_state(&id, &state)
        .await
    {
        Ok(dag) => {
            mirror_dag_artifacts_to_workspace(&state, &dag);
            Ok(Json(json!({ "dag": dag })))
        }
        Err((status, body)) => Err((status, Json(body))),
    }
}

pub async fn dag_node_approve_handler(
    State(state): State<AppState>,
    Path((id, node_id)): Path<(String, String)>,
    body: Result<Json<ApproveNodeRequest>, JsonRejection>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let Json(req) = match body {
        Ok(extracted) => extracted,
        Err(JsonRejection::MissingJsonContentType(err)) => {
            return Err((
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                Json(json!({
                    "error": format!("Approval request requires Content-Type: application/json ({err})."),
                    "code": "INVALID_CONTENT_TYPE"
                })),
            ));
        }
        Err(err) => {
            return Err((
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "error": format!("Invalid approval JSON payload; explicit boolean 'approved' field is required ({err})."),
                    "code": "INVALID_APPROVAL_PAYLOAD"
                })),
            ));
        }
    };
    match state
        .agent_orchestrator
        .approve_node_with_state(&id, &node_id, req, &state)
        .await
    {
        Ok(dag) => {
            mirror_dag_artifacts_to_workspace(&state, &dag);
            Ok(Json(json!({ "dag": dag })))
        }
        Err((status, body)) => Err((status, Json(body))),
    }
}

pub async fn dag_node_retry_handler(
    State(state): State<AppState>,
    Path((id, node_id)): Path<(String, String)>,
    body: Option<Json<RetryNodeRequest>>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let req = body.map(|Json(b)| b).unwrap_or(RetryNodeRequest {
        params: None,
        auto_resume: true,
    });
    match state
        .agent_orchestrator
        .retry_node_with_state(&id, &node_id, req, &state)
        .await
    {
        Ok(dag) => {
            mirror_dag_artifacts_to_workspace(&state, &dag);
            Ok(Json(json!({ "dag": dag })))
        }
        Err((status, body)) => Err((status, Json(body))),
    }
}

pub async fn dag_node_slurm_status_handler(
    State(state): State<AppState>,
    Path((id, node_id)): Path<(String, String)>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    match state
        .agent_orchestrator
        .get_node_slurm_status(&id, &node_id, &state.slurm_cluster)
        .await
    {
        Ok(payload) => {
            if let Ok(dags) = state.agent_orchestrator.try_list_dags() {
                if let Some(dag) = dags.iter().find(|d| d.id == id) {
                    mirror_dag_artifacts_to_workspace(&state, dag);
                }
            }
            Ok(Json(payload))
        }
        Err((status, body)) => Err((status, Json(body))),
    }
}

pub async fn dag_cancel_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let orchestrator = state.agent_orchestrator.clone();
    let res = tokio::task::spawn_blocking(move || orchestrator.cancel_dag(&id))
        .await
        .map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("Orchestrator cancel task failed: {e}") })),
            )
        })?;
    match res {
        Ok(dag) => Ok(Json(json!({ "dag": dag }))),
        Err((status, body)) => Err((status, Json(body))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Body,
        http::{Method, Request},
    };
    use tower::ServiceExt;

    fn make_node(id: &str, tool: &str, gated: bool) -> DagTemplateNodeSpec {
        DagTemplateNodeSpec {
            id: id.to_string(),
            label: format!("Node {id}"),
            tool: tool.to_string(),
            role: "Worker".to_string(),
            description: format!("Step {id}"),
            params: json!({}),
            execution_target: ExecutionTarget::Local,
            slurm_spec: None,
            approval_gate: if gated {
                Some(ApprovalGateSpec {
                    required: true,
                    prompt: format!("Approve {id}?"),
                })
            } else {
                None
            },
        }
    }

    #[test]
    fn kahn_rejects_cyclic_dag_and_self_loop() {
        let nodes = build_nodes_from_specs(vec![
            make_node("a", "yt", false),
            make_node("b", "trident", false),
            make_node("c", "voigtfit", false),
        ]);
        let cyclic_edges = vec![
            DagEdge { from: "a".into(), to: "b".into(), artifact_key: None },
            DagEdge { from: "b".into(), to: "c".into(), artifact_key: None },
            DagEdge { from: "c".into(), to: "a".into(), artifact_key: None },
        ];
        let err = kahn_topological_sort(&nodes, &cyclic_edges).unwrap_err();
        assert_eq!(err.code(), "CYCLE_DETECTED");

        let self_loop = vec![DagEdge { from: "a".into(), to: "a".into(), artifact_key: None }];
        let err2 = kahn_topological_sort(&nodes, &self_loop).unwrap_err();
        assert_eq!(err2.code(), "SELF_LOOP");
    }

    #[test]
    fn kahn_computes_valid_topological_order_for_all_builtin_templates() {
        let templates = builtin_templates();
        assert_eq!(templates.len(), 5);
        for tpl in templates {
            let nodes = build_nodes_from_specs(tpl.nodes);
            let order = kahn_topological_sort(&nodes, &tpl.edges)
                .unwrap_or_else(|e| panic!("template {} failed validation: {}", tpl.id, e.message()));
            assert_eq!(order.len(), nodes.len());
            let pos: HashMap<&str, usize> = order
                .iter()
                .enumerate()
                .map(|(i, id)| (id.as_str(), i))
                .collect();
            for edge in &tpl.edges {
                assert!(
                    pos[edge.from.as_str()] < pos[edge.to.as_str()],
                    "edge {} -> {} violated topological order in {}",
                    edge.from,
                    edge.to,
                    tpl.id
                );
            }
        }
    }

    #[test]
    fn approval_gate_blocks_then_resumes_and_hands_off_artifacts() {
        let state = AgentOrchestratorState::new();
        let dag = state
            .create_dag(CreateDagRequest {
                template_id: Some("cgm-sightline-voigt-cloudy".to_string()),
                ..Default::default()
            })
            .expect("create template dag");
        assert_eq!(dag.status, WorkerState::Idle);
        assert_eq!(dag.ready_nodes, vec!["yt-ray".to_string()]);

        // First run pauses at voigtfit-components approval gate.
        let paused = state.run_dag(&dag.id).expect("run dag");
        assert_eq!(paused.status, WorkerState::WaitingApproval);
        assert_eq!(paused.worker_state, WorkerState::WaitingApproval);
        let yt = paused.nodes.iter().find(|n| n.id == "yt-ray").unwrap();
        let trident = paused.nodes.iter().find(|n| n.id == "trident-cos").unwrap();
        let voigt = paused.nodes.iter().find(|n| n.id == "voigtfit-components").unwrap();
        let cloudy = paused.nodes.iter().find(|n| n.id == "cloudy-ionization").unwrap();
        assert_eq!(yt.status, NodeStatus::Completed);
        assert_eq!(trident.status, NodeStatus::Completed);
        assert_eq!(trident.input_artifacts.len(), 1);
        assert_eq!(trident.input_artifacts[0].node_id, "yt-ray");
        assert_eq!(voigt.status, NodeStatus::PendingApproval);
        assert_eq!(voigt.worker_state, WorkerState::WaitingApproval);
        assert_eq!(voigt.input_artifacts.len(), 1);
        assert_eq!(voigt.input_artifacts[0].node_id, "trident-cos");
        // Candidate artifact must be produced before human approval so the astronomer can inspect it.
        let candidate_voigt_art = voigt
            .output_artifact
            .as_ref()
            .expect("gated node must produce candidate output artifact prior to approval");
        assert_eq!(candidate_voigt_art.kind, "voigt_components");
        assert_eq!(cloudy.status, NodeStatus::Pending);

        // Approve voigtfit-components -> releases reviewed artifact and completes remaining nodes.
        let finished = state
            .approve_node(
                &dag.id,
                "voigtfit-components",
                ApproveNodeRequest {
                    approved: true,
                    note: Some("Looks physically consistent".to_string()),
                    decided_by: Some("observer".to_string()),
                    auto_resume: true,
                },
            )
            .expect("approve node");
        assert_eq!(finished.status, WorkerState::Completed);
        assert_eq!(finished.worker_state, WorkerState::Completed);
        assert!(finished.nodes.iter().all(|n| n.status == NodeStatus::Completed));
        let finished_cloudy = finished
            .nodes
            .iter()
            .find(|n| n.id == "cloudy-ionization")
            .unwrap();
        assert_eq!(finished_cloudy.input_artifacts.len(), 1);
        assert_eq!(finished_cloudy.input_artifacts[0].id, candidate_voigt_art.id);
        let fig = finished.nodes.iter().find(|n| n.id == "publication-figure").unwrap();
        assert_eq!(fig.input_artifacts.len(), 2);
        assert!(fig.output_artifact.is_some());
    }

    #[test]
    fn normalizes_whitespace_edge_endpoints_before_scheduling() {
        let state = AgentOrchestratorState::new();
        let dag = state
            .create_dag(CreateDagRequest {
                name: Some("Whitespace Edge Normalization".to_string()),
                nodes: Some(vec![
                    make_node(" parent ", "yt", false),
                    make_node(" child ", "trident", false),
                ]),
                edges: Some(vec![DagEdge {
                    from: " parent ".to_string(),
                    to: " child ".to_string(),
                    artifact_key: Some(" ray_profile ".to_string()),
                }]),
                ..Default::default()
            })
            .expect("create dag with padded edge endpoints");

        assert_eq!(dag.edges.len(), 1);
        assert_eq!(dag.edges[0].from, "parent");
        assert_eq!(dag.edges[0].to, "child");
        assert_eq!(dag.edges[0].artifact_key.as_deref(), Some("ray_profile"));
        // Only root 'parent' should be initially ready; 'child' must wait on 'parent'.
        assert_eq!(dag.ready_nodes, vec!["parent".to_string()]);

        let finished = state.run_dag(&dag.id).expect("run normalized dag");
        assert_eq!(finished.status, WorkerState::Completed);
        let child = finished.nodes.iter().find(|n| n.id == "child").unwrap();
        assert_eq!(child.input_artifacts.len(), 1);
        assert_eq!(child.input_artifacts[0].node_id, "parent");
    }

    #[test]
    fn rejection_and_cancellation_transitions() {
        let state = AgentOrchestratorState::new();
        let dag = state
            .create_dag(CreateDagRequest {
                template_id: Some("galactic-halo-dynamics-stream".to_string()),
                ..Default::default()
            })
            .expect("create halo dag");
        let paused = state.run_dag(&dag.id).expect("run halo dag");
        assert_eq!(paused.status, WorkerState::WaitingApproval);

        // Reject at galax-stream gate.
        let rejected = state
            .approve_node(
                &dag.id,
                "galax-stream",
                ApproveNodeRequest {
                    approved: false,
                    note: Some("Adjust pericenter".to_string()),
                    decided_by: Some("reviewer".to_string()),
                    auto_resume: true,
                },
            )
            .expect("reject gate");
        assert_eq!(rejected.status, WorkerState::Failed);
        let galax = rejected.nodes.iter().find(|n| n.id == "galax-stream").unwrap();
        assert_eq!(galax.status, NodeStatus::Rejected);

        // Create second DAG and cancel it while waiting approval.
        let dag2 = state
            .create_dag(CreateDagRequest {
                template_id: Some("jwst-highz-sed-spec".to_string()),
                ..Default::default()
            })
            .expect("create jwst dag");
        state.run_dag(&dag2.id).expect("run jwst dag");
        let cancelled = state.cancel_dag(&dag2.id).expect("cancel jwst dag");
        assert_eq!(cancelled.status, WorkerState::Cancelled);
        assert_eq!(cancelled.worker_state, WorkerState::Cancelled);
        let prospector = cancelled
            .nodes
            .iter()
            .find(|n| n.id == "prospector-posterior")
            .unwrap();
        assert_eq!(prospector.status, NodeStatus::Cancelled);

        // Running a cancelled DAG returns 409 Conflict.
        let (code, _) = state.run_dag(&dag2.id).unwrap_err();
        assert_eq!(code, StatusCode::CONFLICT);
    }

    #[tokio::test]
    async fn http_contract_cycle_rejection_and_full_lifecycle() {
        let tmp = std::env::temp_dir().join(format!("cgs-pa5-http-test-{}", now_ms()));
        let app = crate::build_router(AppState::new(&tmp, &tmp));

        // 1. GET /api/orchestrator/templates
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/orchestrator/templates")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["templates"].as_array().unwrap().len(), 5);

        // 2. POST /api/orchestrator/dags with a cyclic DAG -> HTTP 400
        let cyclic_payload = json!({
            "name": "Cyclic Test",
            "nodes": [
                { "id": "n1", "label": "N1", "tool": "yt" },
                { "id": "n2", "label": "N2", "tool": "trident" }
            ],
            "edges": [
                { "from": "n1", "to": "n2" },
                { "from": "n2", "to": "n1" }
            ]
        });
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/orchestrator/dags")
                    .header("content-type", "application/json")
                    .body(Body::from(cyclic_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);
        let bytes = axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap();
        let err_body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(err_body["code"], "CYCLE_DETECTED");

        // 3. POST /api/orchestrator/dags from template -> HTTP 201
        let create_payload = json!({ "template_id": "cgm-sightline-voigt-cloudy" });
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/orchestrator/dags")
                    .header("content-type", "application/json")
                    .body(Body::from(create_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);
        let bytes = axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap();
        let created: Value = serde_json::from_slice(&bytes).unwrap();
        let dag_id = created["dag"]["id"].as_str().unwrap().to_string();

        // 4. GET /api/orchestrator/dags lists it
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/orchestrator/dags")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap();
        let list_body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(list_body["dags"].as_array().unwrap().len(), 1);

        // 5. POST /api/orchestrator/dags/{id}/run -> pauses at approval gate
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/orchestrator/dags/{dag_id}/run"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap();
        let run_body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(run_body["dag"]["status"], "waiting_approval");

        // 6. POST /api/orchestrator/dags/{id}/nodes/voigtfit-components/approve -> completes
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!(
                        "/api/orchestrator/dags/{dag_id}/nodes/voigtfit-components/approve"
                    ))
                    .header("content-type", "application/json")
                    .body(Body::from(json!({ "approved": true }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap();
        let approve_body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(approve_body["dag"]["status"], "completed");

        // 7. POST /api/orchestrator/dags/{id}/cancel -> cancelled
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/orchestrator/dags/{dag_id}/cancel"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap();
        let cancel_body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(cancel_body["dag"]["status"], "cancelled");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn approval_gate_is_fail_closed_on_malformed_or_missing_payload() {
        let tmp = std::env::temp_dir().join(format!("cgs-pa5-failclosed-{}", now_ms()));
        let state = AppState::new(&tmp, &tmp);
        let dag = state
            .agent_orchestrator
            .create_dag(CreateDagRequest {
                template_id: Some("cgm-sightline-voigt-cloudy".to_string()),
                ..Default::default()
            })
            .expect("create dag");
        let paused = state.agent_orchestrator.run_dag(&dag.id).expect("run dag");
        assert_eq!(paused.status, WorkerState::WaitingApproval);

        let app = crate::build_router(state.clone());
        let uri = format!(
            "/api/orchestrator/dags/{}/nodes/voigtfit-components/approve",
            dag.id
        );

        // 1. Malformed JSON -> 400 Bad Request (must NOT approve)
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(&uri)
                    .header("content-type", "application/json")
                    .body(Body::from("{not valid json"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        // 2. Wrong field type {"approved": "false"} -> 400 Bad Request
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(&uri)
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"approved":"false"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        // 3. Missing required 'approved' field {} -> 400 Bad Request
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(&uri)
                    .header("content-type", "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        // 4. Missing Content-Type header -> 415 Unsupported Media Type
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(&uri)
                    .body(Body::from(r#"{"approved":false}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);

        // Verify DAG is STILL waiting_approval (never silently approved!)
        let dags = state.agent_orchestrator.list_dags();
        let current = dags.iter().find(|d| d.id == dag.id).unwrap();
        assert_eq!(current.status, WorkerState::WaitingApproval);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn failed_dag_cannot_be_revived_by_parallel_approval_gate() {
        let state = AgentOrchestratorState::new();
        let dag = state
            .create_dag(CreateDagRequest {
                name: Some("Parallel Gates".to_string()),
                nodes: Some(vec![
                    make_node("gate-a", "yt", true),
                    make_node("gate-b", "trident", true),
                    make_node("final", "figure", false),
                ]),
                edges: Some(vec![
                    DagEdge { from: "gate-a".into(), to: "final".into(), artifact_key: None },
                    DagEdge { from: "gate-b".into(), to: "final".into(), artifact_key: None },
                ]),
                ..Default::default()
            })
            .expect("create parallel gates dag");

        let paused = state.run_dag(&dag.id).expect("run parallel gates");
        assert_eq!(paused.status, WorkerState::WaitingApproval);

        // Reject gate-a -> gate-b is still pending_approval so DAG preserves unrelated branch (Wave-74E A52B-04)
        let still_waiting = state
            .approve_node(
                &dag.id,
                "gate-a",
                ApproveNodeRequest {
                    approved: false,
                    note: Some("Bad fit".to_string()),
                    decided_by: Some("reviewer".to_string()),
                    auto_resume: false,
                },
            )
            .expect("reject gate-a");
        assert_eq!(still_waiting.status, WorkerState::WaitingApproval);

        // Reject gate-b as well -> no active branches remain so DAG becomes Failed
        let failed = state
            .approve_node(
                &dag.id,
                "gate-b",
                ApproveNodeRequest {
                    approved: false,
                    note: Some("Also bad".to_string()),
                    decided_by: Some("reviewer".to_string()),
                    auto_resume: false,
                },
            )
            .expect("reject gate-b");
        assert_eq!(failed.status, WorkerState::Failed);

        // Approving any gate on a Failed DAG must be rejected with 409 CONFLICT (DAG_FAILED)
        let (status, body) = state
            .approve_node(
                &dag.id,
                "gate-b",
                ApproveNodeRequest {
                    approved: true,
                    note: None,
                    decided_by: Some("reviewer".to_string()),
                    auto_resume: false,
                },
            )
            .unwrap_err();
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body["code"], "DAG_FAILED");
    }

    #[test]
    fn enforces_field_size_limits_url_safe_node_ids_and_arc_artifact_sharing() {
        let state = AgentOrchestratorState::new();

        // Oversized params (>16 KiB) must be rejected
        let mut big_node = make_node("n1", "yt", false);
        big_node.params = json!({ "blob": "x".repeat(MAX_NODE_PARAMS_BYTES + 128) });
        let (status, body) = state
            .create_dag(CreateDagRequest {
                name: Some("Too Big".to_string()),
                nodes: Some(vec![big_node]),
                edges: Some(vec![]),
                ..Default::default()
            })
            .unwrap_err();
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["code"], "PARAMS_TOO_LARGE");

        // Slash in node id must be rejected
        let (status, body) = state
            .create_dag(CreateDagRequest {
                name: Some("Bad ID".to_string()),
                nodes: Some(vec![make_node("bad/id", "yt", false)]),
                edges: Some(vec![]),
                ..Default::default()
            })
            .unwrap_err();
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["code"], "INVALID_NODE_ID");

        // Upstream artifact is shared via Arc (no deep payload clone)
        let dag = state
            .create_dag(CreateDagRequest {
                name: Some("Arc Sharing".to_string()),
                nodes: Some(vec![
                    make_node("up", "yt", false),
                    make_node("down", "trident", false),
                ]),
                edges: Some(vec![DagEdge {
                    from: "up".into(),
                    to: "down".into(),
                    artifact_key: None,
                }]),
                ..Default::default()
            })
            .expect("create arc sharing dag");
        let done = state.run_dag(&dag.id).expect("run arc sharing dag");
        let up = done.nodes.iter().find(|n| n.id == "up").unwrap();
        let down = done.nodes.iter().find(|n| n.id == "down").unwrap();
        assert!(Arc::ptr_eq(
            &up.output_artifact.as_ref().unwrap().0,
            &down.input_artifacts[0].0
        ));
    }

    struct MockSlurmBackend {
        online: bool,
        job_id: String,
        squeue_output: Arc<RwLock<String>>,
        sacct_output: Arc<RwLock<Option<String>>>,
        submit_calls: Arc<AtomicU64>,
        submit_delay_ms: u64,
    }

    impl MockSlurmBackend {
        fn new(online: bool, job_id: &str, squeue_output: &str) -> Self {
            Self {
                online,
                job_id: job_id.to_string(),
                squeue_output: Arc::new(RwLock::new(squeue_output.to_string())),
                sacct_output: Arc::new(RwLock::new(None)),
                submit_calls: Arc::new(AtomicU64::new(0)),
                submit_delay_ms: 0,
            }
        }
    }

    impl crate::slurm_cluster::SlurmBackend for MockSlurmBackend {
        fn probe_binaries(&self) -> crate::slurm_cluster::SlurmBinariesStatus {
            crate::slurm_cluster::SlurmBinariesStatus {
                squeue: self.online,
                sinfo: self.online,
                sacct: self.online,
                sbatch: self.online,
                scancel: self.online,
            }
        }

        fn query_squeue(&self) -> crate::slurm_cluster::BoxFuture<'_, Result<String, String>> {
            let out = self.squeue_output.read().unwrap().clone();
            let online = self.online;
            Box::pin(async move {
                if online {
                    Ok(out)
                } else {
                    Err("squeue binary not found".to_string())
                }
            })
        }

        fn query_sinfo(&self) -> crate::slurm_cluster::BoxFuture<'_, Result<String, String>> {
            Box::pin(async move { Ok("public*|up|7-00:00:00|12|mix|64|256000|(null)\n".to_string()) })
        }

        fn query_sacct(&self, _job_id: &str) -> crate::slurm_cluster::BoxFuture<'_, Result<String, String>> {
            let out = self.sacct_output.read().unwrap().clone();
            let online = self.online;
            Box::pin(async move {
                if !online {
                    return Err("sacct binary not found".to_string());
                }
                match out {
                    Some(text) => Ok(text),
                    None => Err("sacct accounting unavailable".to_string()),
                }
            })
        }

        fn submit_sbatch(
            &self,
            _script_path: &std::path::Path,
        ) -> crate::slurm_cluster::BoxFuture<'_, Result<String, String>> {
            let id = self.job_id.clone();
            let online = self.online;
            let delay_ms = self.submit_delay_ms;
            self.submit_calls.fetch_add(1, Ordering::SeqCst);
            Box::pin(async move {
                if delay_ms > 0 {
                    tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                }
                if online {
                    Ok(format!("{id};sol\n"))
                } else {
                    Err("sbatch binary not found".to_string())
                }
            })
        }
    }

    #[test]
    fn slurm_node_rejects_injection_in_spec() {
        let state = AgentOrchestratorState::new();
        let err = state
            .create_dag(CreateDagRequest {
                name: Some("Bad Slurm Spec".to_string()),
                nodes: Some(vec![DagTemplateNodeSpec {
                    id: "bad-slurm".to_string(),
                    label: "Injected Slurm".to_string(),
                    tool: "cloudy".to_string(),
                    role: "HPC Worker".to_string(),
                    description: "Should be rejected".to_string(),
                    params: json!({}),
                    execution_target: ExecutionTarget::Slurm,
                    slurm_spec: Some(SlurmJobSpec {
                        partition: "public; rm -rf /".to_string(),
                        cpus: 8,
                        mem_gb: 32,
                        gpus: 0,
                        walltime: "01:00:00".to_string(),
                        toolkit: "cloudy".to_string(),
                        nodes: Some(1),
                        ..Default::default()
                    }),
                    approval_gate: None,
                }]),
                edges: Some(vec![]),
                ..Default::default()
            })
            .unwrap_err();
        assert_eq!(err.0, StatusCode::BAD_REQUEST);
        assert_eq!(err.1["code"], "INVALID_SLURM_SPEC");
    }

    #[tokio::test]
    async fn http_contract_slurm_dag_offline_graceful_fallback() {
        let tmp = std::env::temp_dir().join(format!("cgs-pc4-offline-{}", now_ms()));
        std::fs::create_dir_all(&tmp).unwrap();
        let mut app_state = AppState::new(&tmp, &tmp);
        app_state.slurm_cluster = SlurmClusterState::with_backend(
            tmp.join("slurm_jobs"),
            Arc::new(MockSlurmBackend::new(false, "", "")),
        );
        let app = crate::build_router(app_state);

        // Create a 2-node DAG where the second node targets Slurm.
        let payload = json!({
            "name": "Slurm Offline Fallback DAG",
            "nodes": [
                { "id": "prep", "label": "Prep Inputs", "tool": "yt" },
                {
                    "id": "cloudy-hpc",
                    "label": "CLOUDY HPC Grid",
                    "tool": "cloudy",
                    "execution_target": "slurm",
                    "slurm_spec": {
                        "partition": "public",
                        "cpus": 16,
                        "mem_gb": 64,
                        "gpus": 0,
                        "walltime": "04:00:00",
                        "toolkit": "cloudy",
                        "input_path": "cgm_grid"
                    }
                }
            ],
            "edges": [{ "from": "prep", "to": "cloudy-hpc" }]
        });

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/orchestrator/dags")
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);
        let created: Value =
            serde_json::from_slice(&axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap())
                .unwrap();
        let dag_id = created["dag"]["id"].as_str().unwrap().to_string();

        // Run -> prep completes, cloudy-hpc pauses at PendingApproval with sbatch preview.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/orchestrator/dags/{dag_id}/run"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let paused: Value =
            serde_json::from_slice(&axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(paused["dag"]["status"], "waiting_approval");
        let slurm_node = paused["dag"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == "cloudy-hpc")
            .unwrap();
        assert_eq!(slurm_node["status"], "pending_approval");
        assert_eq!(slurm_node["execution_target"], "slurm");
        assert_eq!(slurm_node["slurm_status"], "preview_ready");
        assert_eq!(slurm_node["output_artifact"]["kind"], "slurm_sbatch_preview");
        let preview_script = slurm_node["output_artifact"]["payload"]["script"]
            .as_str()
            .unwrap();
        assert!(preview_script.contains("#SBATCH --cpus-per-task=16"));
        assert!(preview_script.contains("#SBATCH --mem=64G"));
        assert!(preview_script.contains("cloudy.exe -r 'cgm_grid'"));

        // Approve on offline host -> slurm_unavailable + ready-to-run script artifact,
        // without falsely marking the node or DAG completed.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/orchestrator/dags/{dag_id}/nodes/cloudy-hpc/approve"))
                    .header("content-type", "application/json")
                    .body(Body::from(json!({ "approved": true }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let approved: Value =
            serde_json::from_slice(&axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(approved["dag"]["status"], "failed");
        let done_node = approved["dag"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == "cloudy-hpc")
            .unwrap();
        assert_eq!(done_node["status"], "failed");
        assert_eq!(done_node["slurm_status"], "slurm_unavailable");
        assert!(done_node["slurm_job_id"].is_null());
        assert_eq!(done_node["output_artifact"]["kind"], "slurm_script_ready");

        // GET /api/orchestrator/dags/{id}/nodes/{node_id}/slurm-status
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!(
                        "/api/orchestrator/dags/{dag_id}/nodes/cloudy-hpc/slurm-status"
                    ))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let st: Value =
            serde_json::from_slice(&axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(st["slurm_available"], false);
        assert_eq!(st["slurm_status"], "slurm_unavailable");
        assert!(st["script"].as_str().unwrap().contains("#SBATCH --partition=public"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn http_contract_slurm_dag_online_dispatch_and_live_status() {
        let tmp = std::env::temp_dir().join(format!("cgs-pc4-online-{}", now_ms()));
        let jobs_dir = tmp.join("slurm_jobs");
        std::fs::create_dir_all(&jobs_dir).unwrap();
        let mut app_state = AppState::new(&tmp, &tmp);
        let backend = Arc::new(MockSlurmBackend::new(
            true,
            "774201",
            "774201|hs_prospector|public|RUNNING|0:14:22|08:00:00|1|16|compute01\n",
        ));
        app_state.slurm_cluster = SlurmClusterState::with_backend(
            jobs_dir.clone(),
            backend.clone(),
        );
        let app = crate::build_router(app_state);

        // Instantiate built-in JWST template which has Slurm-targeted prospector-posterior node.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/orchestrator/dags")
                    .header("content-type", "application/json")
                    .body(Body::from(json!({ "template_id": "jwst-highz-sed-spec" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);
        let created: Value =
            serde_json::from_slice(&axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap())
                .unwrap();
        let dag_id = created["dag"]["id"].as_str().unwrap().to_string();

        // Run -> pauses at galapy-dsps-sed local gate.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/orchestrator/dags/{dag_id}/run"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);

        // Approve galapy-dsps-sed -> auto-resumes into prospector-posterior Slurm gate.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!(
                        "/api/orchestrator/dags/{dag_id}/nodes/galapy-dsps-sed/approve"
                    ))
                    .header("content-type", "application/json")
                    .body(Body::from(json!({ "approved": true }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let paused_slurm: Value =
            serde_json::from_slice(&axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(paused_slurm["dag"]["status"], "waiting_approval");
        let prospector = paused_slurm["dag"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == "prospector-posterior")
            .unwrap();
        assert_eq!(prospector["status"], "pending_approval");
        assert_eq!(prospector["slurm_status"], "preview_ready");

        // Approve prospector-posterior -> dispatches via sbatch and tracks slurm_job_id 774201.
        // Node & DAG must stay running until Slurm accounting confirms terminal completion.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!(
                        "/api/orchestrator/dags/{dag_id}/nodes/prospector-posterior/approve"
                    ))
                    .header("content-type", "application/json")
                    .body(Body::from(json!({ "approved": true }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let dispatched: Value =
            serde_json::from_slice(&axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(dispatched["dag"]["status"], "running");
        let done_prospector = dispatched["dag"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == "prospector-posterior")
            .unwrap();
        assert_eq!(done_prospector["status"], "running");
        assert_eq!(done_prospector["slurm_job_id"], "774201");
        assert_eq!(done_prospector["slurm_status"], "submitted");
        assert_eq!(
            done_prospector["output_artifact"]["kind"],
            "slurm_job_submission"
        );

        // Write a simulated stdout log file so live slurm-status picks up log_available + tail.
        let log_path = done_prospector["output_artifact"]["payload"]["log_path"]
            .as_str()
            .unwrap();
        std::fs::write(log_path, "[HaloSight] dynesty nested sampling iter 500\n").unwrap();

        // Query live status while RUNNING -> node stays running.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!(
                        "/api/orchestrator/dags/{dag_id}/nodes/prospector-posterior/slurm-status"
                    ))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let live: Value =
            serde_json::from_slice(&axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(live["slurm_available"], true);
        assert_eq!(live["slurm_job_id"], "774201");
        assert_eq!(live["slurm_status"], "running");
        assert_eq!(live["node_status"], "running");
        assert_eq!(live["dag_status"], "running");
        assert_eq!(live["queue_job"]["nodelist_or_reason"], "compute01");
        assert_eq!(live["log_available"], true);
        assert!(live["stdout_tail"]
            .as_str()
            .unwrap()
            .contains("dynesty nested sampling"));

        // Job leaves squeue without sacct confirmation -> must NOT infer completion from logs!
        *backend.squeue_output.write().unwrap() = String::new();
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!(
                        "/api/orchestrator/dags/{dag_id}/nodes/prospector-posterior/slurm-status"
                    ))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let indeterminate: Value =
            serde_json::from_slice(&axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(indeterminate["slurm_status"], "exited_unknown");
        assert_eq!(indeterminate["node_status"], "running");
        assert_eq!(indeterminate["dag_status"], "running");

        // Now sacct reports COMPLETED with 0:0 -> node and DAG transition to completed.
        *backend.sacct_output.write().unwrap() = Some("774201|COMPLETED|0:0\n".to_string());
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!(
                        "/api/orchestrator/dags/{dag_id}/nodes/prospector-posterior/slurm-status"
                    ))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let completed: Value =
            serde_json::from_slice(&axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(completed["slurm_status"], "completed");
        assert_eq!(completed["exit_code"], "0:0");
        assert_eq!(completed["node_status"], "completed");
        assert_eq!(completed["dag_status"], "completed");
        assert_eq!(completed["output_artifact"]["kind"], "slurm_job_result");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn slurm_approval_reserves_node_against_concurrent_duplicate_submit() {
        let tmp = std::env::temp_dir().join(format!("cgs-pc4-race-{}", now_ms()));
        let jobs_dir = tmp.join("slurm_jobs");
        std::fs::create_dir_all(&jobs_dir).unwrap();
        let mut backend = MockSlurmBackend::new(true, "881001", "");
        backend.submit_delay_ms = 60;
        let submit_calls = backend.submit_calls.clone();
        let slurm_cluster = SlurmClusterState::with_backend(jobs_dir.clone(), Arc::new(backend));
        let orch = AgentOrchestratorState::new();

        let dag = orch
            .create_dag(CreateDagRequest {
                name: Some("Concurrent Approval Race".to_string()),
                nodes: Some(vec![
                    DagTemplateNodeSpec {
                        id: "hpc-step".to_string(),
                        label: "HPC Step".to_string(),
                        tool: "cloudy".to_string(),
                        role: "HPC".to_string(),
                        description: "Slurm node".to_string(),
                        params: json!({}),
                        execution_target: ExecutionTarget::Slurm,
                        slurm_spec: Some(SlurmJobSpec {
                            partition: "public".to_string(),
                            cpus: 8,
                            mem_gb: 32,
                            gpus: 0,
                            walltime: "01:00:00".to_string(),
                            toolkit: "cloudy".to_string(),
                            nodes: Some(1),
                            ..Default::default()
                        }),
                        approval_gate: None,
                    },
                    DagTemplateNodeSpec {
                        id: "downstream".to_string(),
                        label: "Downstream Summary".to_string(),
                        tool: "yt".to_string(),
                        role: "Post".to_string(),
                        description: "Must wait for Slurm completion".to_string(),
                        params: json!({}),
                        execution_target: ExecutionTarget::Local,
                        slurm_spec: None,
                        approval_gate: None,
                    },
                ]),
                edges: Some(vec![DagEdge {
                    from: "hpc-step".to_string(),
                    to: "downstream".to_string(),
                    artifact_key: None,
                }]),
                ..Default::default()
            })
            .unwrap();

        let paused = orch.run_dag_with_slurm_dir(&dag.id, &jobs_dir).unwrap();
        assert_eq!(paused.status, WorkerState::WaitingApproval);

        let (r1, r2) = tokio::join!(
            orch.approve_node_with_slurm(
                &dag.id,
                "hpc-step",
                ApproveNodeRequest {
                    approved: true,
                    decided_by: Some("user-a".to_string()),
                    note: None,
                    auto_resume: true,
                },
                &slurm_cluster,
            ),
            orch.approve_node_with_slurm(
                &dag.id,
                "hpc-step",
                ApproveNodeRequest {
                    approved: true,
                    decided_by: Some("user-b".to_string()),
                    note: None,
                    auto_resume: true,
                },
                &slurm_cluster,
            ),
        );

        // Exactly one approval succeeds and exactly one sbatch submission is invoked.
        assert_eq!(submit_calls.load(Ordering::SeqCst), 1);
        let (ok_dag, err) = match (r1, r2) {
            (Ok(d), Err(e)) | (Err(e), Ok(d)) => (d, e),
            other => panic!("Expected one Ok and one Err conflict, got: {other:?}"),
        };
        assert_eq!(err.0, StatusCode::CONFLICT);
        assert_eq!(err.1["code"], "NODE_NOT_PENDING_APPROVAL");

        // Downstream node must NOT have executed yet while Slurm job is still running.
        let downstream = ok_dag.nodes.iter().find(|n| n.id == "downstream").unwrap();
        assert_eq!(downstream.status, NodeStatus::Pending);
        assert_eq!(ok_dag.status, WorkerState::Running);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn slurm_submit_handler_offline_does_not_write_discarded_scripts() {
        let tmp = std::env::temp_dir().join(format!("cgs-pc4-no-leak-{}", now_ms()));
        let jobs_dir = tmp.join("slurm_jobs");
        std::fs::create_dir_all(&jobs_dir).unwrap();
        let mut app_state = AppState::new(&tmp, &tmp);
        app_state.slurm_cluster = SlurmClusterState::with_backend(
            jobs_dir.clone(),
            Arc::new(MockSlurmBackend::new(false, "", "")),
        );
        let app = crate::build_router(app_state);

        let submit_body = json!({
            "confirm": true,
            "toolkit": "cloudy",
            "partition": "public",
            "cpus_per_task": 8,
            "mem_gb": 32,
            "gpus": 0,
            "walltime": "01:00:00"
        });
        let res = app
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/cluster/sbatch/submit")
                    .header("content-type", "application/json")
                    .body(Body::from(submit_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE);

        // No orphaned .sbatch scripts should have been created on disk.
        let entries: Vec<_> = std::fs::read_dir(&jobs_dir)
            .unwrap()
            .filter_map(Result::ok)
            .collect();
        assert!(
            entries.is_empty(),
            "Expected zero discarded scripts in jobs_dir on offline 503, found {entries:?}"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_audit53b07_workflow_dag_execution_log_is_bounded() {
        let mut dag = WorkflowDag {
            id: "dag-cap-test".into(),
            name: "Bounded Log".into(),
            description: "Verifies execution_log ring cap".into(),
            template_id: None,
            execution_mode: ExecutionMode::default(),
            status: WorkerState::Idle,
            worker_state: WorkerState::Idle,
            nodes: Vec::new(),
            edges: Vec::new(),
            topological_order: Vec::new(),
            ready_nodes: Vec::new(),
            execution_log: Vec::new(),
            created_at_ms: 0,
            updated_at_ms: 0,
        };
        let total = MAX_EXECUTION_LOG_ENTRIES + 75;
        for i in 0..total {
            dag.push_log(ExecutionLogEntry {
                timestamp_ms: i as u64,
                node_id: None,
                event: "step".into(),
                message: format!("entry-{i}"),
            });
        }
        assert_eq!(dag.execution_log.len(), MAX_EXECUTION_LOG_ENTRIES);
        assert_eq!(dag.execution_log.first().unwrap().message, "entry-75");
        assert_eq!(
            dag.execution_log.last().unwrap().message,
            format!("entry-{}", total - 1)
        );
    }

    #[tokio::test]
    async fn w74e_retry_node_preserves_parallel_branches_and_mirrors_workspace_artifacts() {
        let tmp = std::env::temp_dir().join(format!("cgs-w74e-orch-{}", now_ms()));
        let app = crate::build_router(AppState::new(&tmp, &tmp));

        // 1. Create a DAG with two parallel gated branches + custom params
        let payload = json!({
            "name": "Parallel Recovery DAG",
            "nodes": [
                {
                    "id": "ray-a",
                    "label": "Ray A",
                    "tool": "yt",
                    "params": { "impact_parameter_kpc": 120.0, "redshift": 0.4 }
                },
                {
                    "id": "gate-a",
                    "label": "Gate A",
                    "tool": "voigtfit",
                    "params": { "max_components": 2 },
                    "approval_gate": { "required": true, "prompt": "Check branch A" }
                },
                {
                    "id": "gate-b",
                    "label": "Gate B",
                    "tool": "cloudy",
                    "params": { "uvb": "HM12" },
                    "approval_gate": { "required": true, "prompt": "Check branch B" }
                }
            ],
            "edges": [
                { "from": "ray-a", "to": "gate-a" },
                { "from": "ray-a", "to": "gate-a" }
            ]
        });

        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/orchestrator/dags")
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);
        let bytes = axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap();
        let created: Value = serde_json::from_slice(&bytes).unwrap();
        // Duplicate edge deduplicated (A52B-12)
        assert_eq!(created["dag"]["edges"].as_array().unwrap().len(), 1);
        let dag_id = created["dag"]["id"].as_str().unwrap().to_string();

        // 2. Run DAG -> ray-a completes with dynamic params (b = 120.0 kpc), both gates pause
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/orchestrator/dags/{dag_id}/run"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap();
        let ran: Value = serde_json::from_slice(&bytes).unwrap();
        let ray_a = ran["dag"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == "ray-a")
            .unwrap();
        assert_eq!(
            ray_a["output_artifact"]["payload"]["impact_parameter_kpc"],
            120.0
        );

        // Completed artifact mirrored to /api/ai/artifacts (A52B-03)
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/ai/artifacts")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap();
        let arts: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(arts["artifacts"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a["id"] == format!("art-{dag_id}-ray-a")));

        // 3. Reject gate-a -> gate-b remains PendingApproval so DAG stays WaitingApproval
        let reject_body = json!({ "approved": false, "note": "Need 3 components", "decided_by": "pi" });
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/orchestrator/dags/{dag_id}/nodes/gate-a/approve"))
                    .header("content-type", "application/json")
                    .body(Body::from(reject_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap();
        let rejected: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(rejected["dag"]["status"], "waiting_approval");

        // 4. Retry gate-a with updated params -> transitions back to pending_approval with new params
        let retry_body = json!({ "params": { "max_components": 3 }, "auto_resume": true });
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/orchestrator/dags/{dag_id}/nodes/gate-a/retry"))
                    .header("content-type", "application/json")
                    .body(Body::from(retry_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap();
        let retried: Value = serde_json::from_slice(&bytes).unwrap();
        let gate_a = retried["dag"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == "gate-a")
            .unwrap();
        assert_eq!(gate_a["status"], "pending_approval");
        assert_eq!(gate_a["params"]["max_components"], 3);
        assert!(gate_a["error"].is_null());

        // 5. Disk persistence survives restart (A52B-09)
        let reloaded = AgentOrchestratorState::with_storage(tmp.join("orchestrator_dags.json"));
        assert_eq!(reloaded.list_dags().len(), 1);
        assert_eq!(reloaded.list_dags()[0].id, dag_id);

        // 6. Custom DAG validation rejects empty tool and unsafe node ID (A52B-12)
        let bad_tool = json!({
            "nodes": [{ "id": "ok-node", "label": "Bad", "tool": "  " }],
            "edges": []
        });
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/orchestrator/dags")
                    .header("content-type", "application/json")
                    .body(Body::from(bad_tool.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        let bad_id = json!({
            "nodes": [{ "id": "../bad/id", "label": "Bad", "tool": "yt" }],
            "edges": []
        });
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/orchestrator/dags")
                    .header("content-type", "application/json")
                    .body(Body::from(bad_id.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        // 7. Live execution_mode rejects local-only nodes so simulated outputs are never passed off as live
        let live_local = json!({
            "name": "Live Local Reject",
            "execution_mode": "live",
            "nodes": [{ "id": "local-yt", "label": "Local YT", "tool": "yt" }],
            "edges": []
        });
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/orchestrator/dags")
                    .header("content-type", "application/json")
                    .body(Body::from(live_local.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        // 8. Retry with auto_resume=false preserves unrelated waiting_approval branch state
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/orchestrator/dags/{dag_id}/nodes/gate-a/approve"))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({ "approved": false, "note": "reject again" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/orchestrator/dags/{dag_id}/nodes/gate-a/retry"))
                    .header("content-type", "application/json")
                    .body(Body::from(json!({ "auto_resume": false }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap();
        let paused_retry: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(paused_retry["dag"]["status"], "waiting_approval");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn live_local_dag_executes_real_raycast_and_chained_voigt_fit() {
        let tmp = std::env::temp_dir().join(format!("cgs-live-local-dag-{}", now_ms()));
        std::fs::create_dir_all(&tmp).unwrap();
        let app_state = AppState::new(&tmp, &tmp);
        let app = crate::build_router(app_state);

        // Load a real CGM demo snapshot so live raycast executes against physical gas cells.
        let open_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/snapshot/open")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "path_or_preset": "demo-cgm",
                            "num_cells": 4000
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(open_res.status(), StatusCode::OK);

        // 1. Create a Live DAG with two local nodes: raycast -> gated voigt_fit.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/orchestrator/dags")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "name": "Live Local Raycast -> VoigtFit",
                            "execution_mode": "live",
                            "nodes": [
                                {
                                    "id": "ray-1",
                                    "label": "Real Raycast",
                                    "tool": "raycast",
                                    "role": "Spectroscopy",
                                    "description": "Cast a real physical sightline",
                                    "params": { "impact_kpc": 50.0, "ions": ["HI"], "snr": 25.0 },
                                    "execution_target": "local"
                                },
                                {
                                    "id": "voigt-1",
                                    "label": "Real VoigtFit",
                                    "tool": "voigt_fit",
                                    "role": "Fitter",
                                    "description": "Fit Voigt profile to upstream raycast spectrum",
                                    "params": { "max_components": 2 },
                                    "execution_target": "local",
                                    "approval_gate": {
                                        "required": true,
                                        "prompt": "Approve live Voigt profile fitting."
                                    }
                                }
                            ],
                            "edges": [
                                { "from": "ray-1", "to": "voigt-1" }
                            ]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);
        let created: Value =
            serde_json::from_slice(&axum::body::to_bytes(res.into_body(), 1024 * 1024).await.unwrap())
                .unwrap();
        let dag_id = created["dag"]["id"].as_str().unwrap().to_string();
        assert_eq!(created["dag"]["execution_mode"], "live");

        // 2. Run DAG: ray-1 executes real raycast; voigt-1 pauses at approval gate.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/orchestrator/dags/{dag_id}/run"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let ran: Value =
            serde_json::from_slice(&axum::body::to_bytes(res.into_body(), 4 * 1024 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(
            ran["dag"]["status"],
            "waiting_approval",
            "unexpected dag state: {}",
            serde_json::to_string_pretty(&ran["dag"]).unwrap()
        );
        let ray_node = ran["dag"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == "ray-1")
            .unwrap();
        assert_eq!(ray_node["status"], "completed");
        assert_eq!(ray_node["output_artifact"]["payload"]["simulated"], false);
        assert_eq!(ray_node["output_artifact"]["payload"]["execution_mode"], "live");
        assert_eq!(ray_node["output_artifact"]["payload"]["tool"], "raycast");
        assert_eq!(ray_node["output_artifact"]["payload"]["http_status"], 200);
        assert!(ray_node["output_artifact"]["payload"]["result"].is_object());

        let voigt_paused = ran["dag"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == "voigt-1")
            .unwrap();
        assert_eq!(voigt_paused["status"], "pending_approval");
        assert_eq!(voigt_paused["output_artifact"]["kind"], "live_execution_preview");
        assert_eq!(voigt_paused["output_artifact"]["payload"]["simulated"], false);

        // 3. Approve voigt-1 -> executes real voigt_fit using upstream raycast spectrum.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/orchestrator/dags/{dag_id}/nodes/voigt-1/approve"))
                    .header("content-type", "application/json")
                    .body(Body::from(json!({ "approved": true }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let completed: Value =
            serde_json::from_slice(&axum::body::to_bytes(res.into_body(), 4 * 1024 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(completed["dag"]["status"], "completed");
        let voigt_done = completed["dag"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == "voigt-1")
            .unwrap();
        assert_eq!(voigt_done["status"], "completed");
        assert_eq!(voigt_done["output_artifact"]["payload"]["simulated"], false);
        assert_eq!(voigt_done["output_artifact"]["payload"]["tool"], "voigt_fit");
        assert_eq!(voigt_done["output_artifact"]["payload"]["http_status"], 200);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn live_local_dag_rejects_unsupported_tool_and_simulated_marks_artifacts() {
        let state = AgentOrchestratorState::new();

        // Live mode rejects local node with unsupported external tool (e.g. cloudy).
        let err = state
            .create_dag(CreateDagRequest {
                template_id: None,
                name: Some("Invalid Live Local".into()),
                description: None,
                execution_mode: Some(ExecutionMode::Live),
                nodes: Some(vec![make_node("c1", "cloudy", false)]),
                edges: Some(vec![]),
            })
            .unwrap_err();
        assert_eq!(err.0, StatusCode::BAD_REQUEST);
        assert_eq!(err.1["code"], "LIVE_LOCAL_TOOL_UNSUPPORTED");

        // Simulated mode explicitly marks every artifact payload with simulated=true.
        let sim_dag = state
            .create_dag(CreateDagRequest {
                template_id: None,
                name: Some("Simulated Test".into()),
                description: None,
                execution_mode: Some(ExecutionMode::Simulated),
                nodes: Some(vec![make_node("y1", "yt", false)]),
                edges: Some(vec![]),
            })
            .unwrap();
        let ran = state.run_dag(&sim_dag.id).unwrap();
        let art = ran.nodes[0].output_artifact.as_ref().unwrap();
        assert_eq!(art.payload["simulated"], json!(true));
        assert_eq!(art.payload["execution_mode"], json!("simulated"));
        assert!(art.summary.starts_with("[SIMULATED]"));
    }

    #[test]
    fn default_slurm_spec_for_tool_passes_validation_for_non_supported_toolkits() {
        let state = AgentOrchestratorState::new();
        let tmp = std::env::temp_dir().join(format!("cgs-slurm-default-spec-{}", now_ms()));
        std::fs::create_dir_all(&tmp).unwrap();

        // Allowlisted upstream module (not in SUPPORTED_TOOLKITS) -> `-m <module>`
        let galax_spec = default_slurm_spec_for_tool("galax");
        assert_eq!(galax_spec.toolkit, "custom_python");
        assert_eq!(galax_spec.python_command.as_deref(), Some("-m galax"));

        // Compound name whose root is allowlisted (`galapy_dsps` -> `-m galapy`)
        let galapy_spec = default_slurm_spec_for_tool("galapy_dsps");
        assert_eq!(galapy_spec.toolkit, "custom_python");
        assert_eq!(galapy_spec.python_command.as_deref(), Some("-m galapy"));

        // Arbitrary unknown tool -> confined `.py` script (never non-allowlisted `-m halosight_worker`)
        let custom_spec = default_slurm_spec_for_tool("my_custom_solver");
        assert_eq!(custom_spec.toolkit, "custom_python");
        assert_eq!(
            custom_spec.python_command.as_deref(),
            Some("run_my_custom_solver.py")
        );

        // Creating a DAG with Slurm-targeted nodes omitting `slurm_spec` succeeds for all three.
        let mut n1 = make_node("g1", "galax", false);
        n1.execution_target = ExecutionTarget::Slurm;
        let mut n2 = make_node("g2", "galapy_dsps", false);
        n2.execution_target = ExecutionTarget::Slurm;
        let mut n3 = make_node("g3", "my_custom_solver", false);
        n3.execution_target = ExecutionTarget::Slurm;

        let dag = state
            .create_dag_with_slurm_dir(
                CreateDagRequest {
                    name: Some("Slurm Default Spec Test".into()),
                    execution_mode: Some(ExecutionMode::Live),
                    nodes: Some(vec![n1, n2, n3]),
                    edges: Some(vec![]),
                    ..Default::default()
                },
                &tmp,
            )
            .expect("default Slurm specs for non-SUPPORTED_TOOLKITS tools must pass validation");
        assert_eq!(dag.nodes.len(), 3);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn builtin_live_template_executes_end_to_end() {
        let tmp = std::env::temp_dir().join(format!("cgs-live-template-{}", now_ms()));
        std::fs::create_dir_all(&tmp).unwrap();
        let app_state = AppState::new(&tmp, &tmp);
        let app = crate::build_router(app_state);

        // Load demo CGM snapshot for real physical raycast.
        let open_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/snapshot/open")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({ "path_or_preset": "demo-cgm", "num_cells": 2000 }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(open_res.status(), StatusCode::OK);

        // Instantiate the built-in live template without overriding execution_mode.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/orchestrator/dags")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({ "template_id": "live-cgm-raycast-voigt-export" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CREATED);
        let created: Value = serde_json::from_slice(
            &axum::body::to_bytes(res.into_body(), 2 * 1024 * 1024)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(created["dag"]["execution_mode"], "live");
        let dag_id = created["dag"]["id"].as_str().unwrap().to_string();

        // Run -> raycast completes, voigt_fit pauses at gate.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/orchestrator/dags/{dag_id}/run"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let paused: Value = serde_json::from_slice(
            &axum::body::to_bytes(res.into_body(), 4 * 1024 * 1024)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(paused["dag"]["status"], "waiting_approval");

        // Approve voigt_fit with auto_resume=false -> downstream live-export transitions Pending -> Ready.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!(
                        "/api/orchestrator/dags/{dag_id}/nodes/live-voigt-fit/approve"
                    ))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({ "approved": true, "auto_resume": false }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let after_approve: Value = serde_json::from_slice(
            &axum::body::to_bytes(res.into_body(), 4 * 1024 * 1024)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(after_approve["dag"]["status"], "idle");
        let export_node = after_approve["dag"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == "live-export")
            .unwrap();
        assert_eq!(
            export_node["status"], "ready",
            "downstream node must transition from pending to ready when auto_resume=false"
        );

        // Resume -> completes live-export.
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/orchestrator/dags/{dag_id}/run"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let done: Value = serde_json::from_slice(
            &axum::body::to_bytes(res.into_body(), 4 * 1024 * 1024)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(done["dag"]["status"], "completed");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn live_mutating_tool_requires_confirmation_and_labs_run_polls_to_terminal() {
        let tmp = std::env::temp_dir().join(format!("cgs-live-labs-poll-{}", now_ms()));
        let tk_root = tmp.join("toolkits");
        let runtime_dir = tk_root.join("_runtime");
        let demo_dir = tk_root.join("mini");
        std::fs::create_dir_all(&runtime_dir).unwrap();
        std::fs::create_dir_all(&demo_dir).unwrap();

        // Copy real runtime runner from repo or write minimal compliant lab runner script.
        std::fs::write(
            runtime_dir.join("halosight_lab_run.py"),
            r#"import argparse, json, pathlib, sys
p = argparse.ArgumentParser()
p.add_argument("--job-dir", required=True)
jd = pathlib.Path(p.parse_args().job_dir)
req = json.loads((jd / "request.json").read_text())
fail = bool(req.get("options", {}).get("should_fail", False))
with (jd / "events.ndjson").open("w") as f:
    if fail:
        f.write(json.dumps({"t": "done", "ok": False, "error": "intentional lab failure"}) + "\n")
    else:
        f.write(json.dumps({"t": "done", "ok": True, "summary": {"answer": 42}}) + "\n")
sys.exit(1 if fail else 0)
"#,
        )
        .unwrap();
        std::fs::write(
            demo_dir.join("toolkit.toml"),
            r#"id = "mini"
name = "Mini Test Lab"
summary = "Minimal test lab for DAG async polling"

[upstream]
package = "mini-pkg"
import = "json"
redistributable = true

[[options]]
id = "should_fail"
label = "Should Fail"
type = "bool"
default = false

[[actions]]
id = "run"
label = "Run"
entry = "run.py:run"
"#,
        )
        .unwrap();
        std::fs::write(demo_dir.join("run.py"), "def run(ctx):\n    pass\n").unwrap();

        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        state.labs.set_overrides(Some("python3".into()), Some(tk_root));

        // 1. Ungated Live `labs_run` node must pause for confirmation (no confirmation bypass).
        let dag = state
            .agent_orchestrator
            .create_dag_with_slurm_dir(
                CreateDagRequest {
                    name: Some("Live Labs Poll Success".into()),
                    execution_mode: Some(ExecutionMode::Live),
                    nodes: Some(vec![DagTemplateNodeSpec {
                        id: "lab-1".into(),
                        label: "Mini Lab".into(),
                        tool: "labs_run".into(),
                        role: "Lab Worker".into(),
                        description: "Run mini lab".into(),
                        params: json!({
                            "toolkit": "mini",
                            "action": "run",
                            "options": { "should_fail": false }
                        }),
                        execution_target: ExecutionTarget::Local,
                        slurm_spec: None,
                        approval_gate: None,
                    }]),
                    edges: Some(vec![]),
                    ..Default::default()
                },
                &state.slurm_cluster.jobs_dir,
            )
            .unwrap();

        let paused = state
            .agent_orchestrator
            .run_dag_with_state(&dag.id, &state)
            .await
            .unwrap();
        assert_eq!(paused.status, WorkerState::WaitingApproval);
        assert_eq!(paused.nodes[0].status, NodeStatus::PendingApproval);
        assert!(paused.nodes[0].approval_gate.is_some());

        // 2. Approving executes `labs_run` (202 Accepted) and polls until `succeeded`.
        let done = state
            .agent_orchestrator
            .approve_node_with_state(
                &dag.id,
                "lab-1",
                ApproveNodeRequest {
                    approved: true,
                    note: None,
                    decided_by: Some("tester".into()),
                    auto_resume: true,
                },
                &state,
            )
            .await
            .unwrap();
        assert_eq!(done.status, WorkerState::Completed);
        let art = done.nodes[0].output_artifact.as_ref().unwrap();
        assert_eq!(art.payload["initial_http_status"], 202);
        assert_eq!(art.payload["http_status"], 200);
        assert_eq!(art.payload["result"]["job"]["status"], "succeeded");

        // 3. A failing lab job must fail the DAG node rather than succeeding on 202.
        let fail_dag = state
            .agent_orchestrator
            .create_dag_with_slurm_dir(
                CreateDagRequest {
                    name: Some("Live Labs Poll Failure".into()),
                    execution_mode: Some(ExecutionMode::Live),
                    nodes: Some(vec![DagTemplateNodeSpec {
                        id: "lab-fail".into(),
                        label: "Failing Mini Lab".into(),
                        tool: "labs_run".into(),
                        role: "Lab Worker".into(),
                        description: "Run failing mini lab".into(),
                        params: json!({
                            "toolkit": "mini",
                            "action": "run",
                            "options": { "should_fail": true }
                        }),
                        execution_target: ExecutionTarget::Local,
                        slurm_spec: None,
                        approval_gate: None,
                    }]),
                    edges: Some(vec![]),
                    ..Default::default()
                },
                &state.slurm_cluster.jobs_dir,
            )
            .unwrap();
        let _ = state
            .agent_orchestrator
            .run_dag_with_state(&fail_dag.id, &state)
            .await
            .unwrap();
        let failed = state
            .agent_orchestrator
            .approve_node_with_state(
                &fail_dag.id,
                "lab-fail",
                ApproveNodeRequest {
                    approved: true,
                    note: None,
                    decided_by: Some("tester".into()),
                    auto_resume: true,
                },
                &state,
            )
            .await
            .unwrap();
        assert_eq!(failed.status, WorkerState::Failed);
        assert_eq!(failed.nodes[0].status, NodeStatus::Failed);
        assert!(failed.nodes[0]
            .error
            .as_deref()
            .unwrap_or("")
            .contains("failed"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn cancel_dag_race_never_resurrects_cancelled_state() {
        let tmp = std::env::temp_dir().join(format!("cgs-cancel-race-{}", now_ms()));
        std::fs::create_dir_all(&tmp).unwrap();
        let state = AppState::new(&tmp, &tmp);

        // 1. Direct unit check: recompute_dag_state preserves Cancelled.
        let mut dag = state
            .agent_orchestrator
            .create_dag(CreateDagRequest {
                name: Some("Recompute Cancel Guard".into()),
                nodes: Some(vec![make_node("n1", "yt", false)]),
                edges: Some(vec![]),
                ..Default::default()
            })
            .unwrap();
        dag.status = WorkerState::Cancelled;
        dag.worker_state = WorkerState::Cancelled;
        dag.nodes[0].status = NodeStatus::Cancelled;
        recompute_dag_state(&mut dag);
        assert_eq!(dag.status, WorkerState::Cancelled);
        assert_eq!(dag.worker_state, WorkerState::Cancelled);

        // 2. Concurrent race: cancel_dag() vs run_dag_with_state() on a Live DAG.
        let live_dag = state
            .agent_orchestrator
            .create_dag_with_slurm_dir(
                CreateDagRequest {
                    name: Some("Concurrent Cancel vs Run".into()),
                    execution_mode: Some(ExecutionMode::Live),
                    nodes: Some(vec![DagTemplateNodeSpec {
                        id: "exp-1".into(),
                        label: "Export".into(),
                        tool: "export".into(),
                        role: "Exporter".into(),
                        description: "Export bibtex".into(),
                        params: json!({ "format": "bibtex" }),
                        execution_target: ExecutionTarget::Local,
                        slurm_spec: None,
                        approval_gate: None,
                    }]),
                    edges: Some(vec![]),
                    ..Default::default()
                },
                &state.slurm_cluster.jobs_dir,
            )
            .unwrap();
        let orch = state.agent_orchestrator.clone();
        let dag_id = live_dag.id.clone();
        let (run_res, cancel_res) = tokio::join!(
            orch.run_dag_with_state(&dag_id, &state),
            async {
                tokio::task::yield_now().await;
                orch.cancel_dag(&dag_id)
            }
        );
        assert!(cancel_res.is_ok());
        // Regardless of interleaving, final persisted state MUST remain Cancelled (never Idle).
        let final_dag = orch
            .list_dags()
            .into_iter()
            .find(|d| d.id == dag_id)
            .unwrap();
        assert_eq!(final_dag.status, WorkerState::Cancelled);
        assert_eq!(final_dag.worker_state, WorkerState::Cancelled);
        if let Ok(r) = run_res {
            assert_ne!(r.status, WorkerState::Idle);
        }

        // 3. Concurrent race: cancel_dag() vs approve_node_with_state() on a gated Live node.
        let gated_dag = state
            .agent_orchestrator
            .create_dag_with_slurm_dir(
                CreateDagRequest {
                    name: Some("Concurrent Cancel vs Approve".into()),
                    execution_mode: Some(ExecutionMode::Live),
                    nodes: Some(vec![DagTemplateNodeSpec {
                        id: "exp-gate".into(),
                        label: "Gated Export".into(),
                        tool: "export".into(),
                        role: "Exporter".into(),
                        description: "Export bibtex".into(),
                        params: json!({ "format": "bibtex" }),
                        execution_target: ExecutionTarget::Local,
                        slurm_spec: None,
                        approval_gate: Some(ApprovalGateSpec {
                            required: true,
                            prompt: "Approve export".into(),
                        }),
                    }]),
                    edges: Some(vec![]),
                    ..Default::default()
                },
                &state.slurm_cluster.jobs_dir,
            )
            .unwrap();
        let paused = orch
            .run_dag_with_state(&gated_dag.id, &state)
            .await
            .unwrap();
        assert_eq!(paused.status, WorkerState::WaitingApproval);

        let gated_id = gated_dag.id.clone();
        let (_approve_res, cancel_res2) = tokio::join!(
            orch.approve_node_with_state(
                &gated_id,
                "exp-gate",
                ApproveNodeRequest {
                    approved: true,
                    note: None,
                    decided_by: Some("tester".into()),
                    auto_resume: true,
                },
                &state,
            ),
            async {
                tokio::task::yield_now().await;
                orch.cancel_dag(&gated_id)
            }
        );
        assert!(cancel_res2.is_ok());
        let final_gated = orch
            .list_dags()
            .into_iter()
            .find(|d| d.id == gated_id)
            .unwrap();
        assert_eq!(final_gated.status, WorkerState::Cancelled);
        assert_eq!(final_gated.worker_state, WorkerState::Cancelled);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn with_storage_recovers_interrupted_running_local_nodes_for_retry() {
        let tmp = std::env::temp_dir().join(format!("cgs-restart-recover-{}", now_ms()));
        std::fs::create_dir_all(&tmp).unwrap();
        let storage_path = tmp.join("orchestrator_dags.json");

        // Create a DAG and simulate a mid-flight server crash while local node is Running.
        let orch1 = AgentOrchestratorState::with_storage(storage_path.clone());
        let dag = orch1
            .create_dag(CreateDagRequest {
                name: Some("Crash Recovery DAG".into()),
                nodes: Some(vec![make_node("n1", "yt", false)]),
                edges: Some(vec![]),
                ..Default::default()
            })
            .unwrap();
        {
            let mut guard = orch1.dags.write().unwrap();
            guard[0].status = WorkerState::Running;
            guard[0].worker_state = WorkerState::Running;
            guard[0].nodes[0].status = NodeStatus::Running;
            guard[0].nodes[0].worker_state = WorkerState::Running;
        }
        orch1.persist_current_state();

        // Reload via with_storage() -> interrupted Running node must become retryable Failed.
        let orch2 = AgentOrchestratorState::with_storage(storage_path);
        let reloaded = orch2
            .list_dags()
            .into_iter()
            .find(|d| d.id == dag.id)
            .unwrap();
        assert_eq!(reloaded.status, WorkerState::Failed);
        assert_eq!(reloaded.nodes[0].status, NodeStatus::Failed);
        assert!(reloaded.nodes[0]
            .error
            .as_deref()
            .unwrap_or("")
            .contains("restart"));
        assert!(reloaded
            .execution_log
            .iter()
            .any(|e| e.event == "node_interrupted"));

        // Retrying the recovered node succeeds!
        let retried = orch2
            .retry_node(
                &dag.id,
                "n1",
                RetryNodeRequest {
                    params: None,
                    auto_resume: true,
                },
                &tmp,
            )
            .unwrap();
        assert_eq!(retried.status, WorkerState::Completed);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn custom_slurm_jobs_dir_retry_params_limit_and_validation_edges() {
        let tmp = std::env::temp_dir().join(format!("cgs-validation-caps-{}", now_ms()));
        let custom_jobs_dir = tmp.join("custom_slurm_jobs");
        std::fs::create_dir_all(&custom_jobs_dir).unwrap();
        let state = AgentOrchestratorState::new();

        // 1. Custom slurm_jobs_dir is honored in create_dag_with_slurm_dir and approve_node_with_slurm_dir.
        let jwst = state
            .create_dag_with_slurm_dir(
                CreateDagRequest {
                    template_id: Some("jwst-highz-sed-spec".into()),
                    ..Default::default()
                },
                &custom_jobs_dir,
            )
            .unwrap();
        let paused = state
            .run_dag_with_slurm_dir(&jwst.id, &custom_jobs_dir)
            .unwrap();
        assert_eq!(paused.status, WorkerState::WaitingApproval);
        let after_gate = state
            .approve_node_with_slurm_dir(
                &jwst.id,
                "galapy-dsps-sed",
                ApproveNodeRequest {
                    approved: true,
                    note: None,
                    decided_by: Some("tester".into()),
                    auto_resume: true,
                },
                &custom_jobs_dir,
            )
            .unwrap();
        let prospector = after_gate
            .nodes
            .iter()
            .find(|n| n.id == "prospector-posterior")
            .unwrap();
        let output_dir = prospector
            .output_artifact
            .as_ref()
            .unwrap()
            .payload["output_dir"]
            .as_str()
            .unwrap();
        assert!(
            output_dir.contains("custom_slurm_jobs"),
            "expected custom_slurm_jobs in preview output_dir, got: {output_dir}"
        );

        // 2. retry_node enforces MAX_NODE_PARAMS_BYTES and bounds execution_log.
        let rejected = state
            .approve_node_with_slurm_dir(
                &jwst.id,
                "prospector-posterior",
                ApproveNodeRequest {
                    approved: false,
                    note: Some("reject to test retry".into()),
                    decided_by: Some("tester".into()),
                    auto_resume: false,
                },
                &custom_jobs_dir,
            )
            .unwrap();
        assert_eq!(rejected.status, WorkerState::Failed);

        let oversized = "x".repeat(MAX_NODE_PARAMS_BYTES + 128);
        let (code, body) = state
            .retry_node(
                &jwst.id,
                "prospector-posterior",
                RetryNodeRequest {
                    params: Some(json!({ "blob": oversized })),
                    auto_resume: false,
                },
                &custom_jobs_dir,
            )
            .unwrap_err();
        assert_eq!(code, StatusCode::BAD_REQUEST);
        assert_eq!(body["code"], "PARAMS_TOO_LARGE");

        // Fill execution_log to capacity and verify retry_node uses push_log cap.
        {
            let mut guard = state.dags.write().unwrap();
            let d = guard.iter_mut().find(|d| d.id == jwst.id).unwrap();
            for i in 0..MAX_EXECUTION_LOG_ENTRIES {
                d.push_log(ExecutionLogEntry {
                    timestamp_ms: i as u64,
                    node_id: None,
                    event: "filler".into(),
                    message: "filler".into(),
                });
            }
        }
        let retried = state
            .retry_node(
                &jwst.id,
                "prospector-posterior",
                RetryNodeRequest {
                    params: Some(json!({ "sfh_bins": 8 })),
                    auto_resume: false,
                },
                &custom_jobs_dir,
            )
            .unwrap();
        assert_eq!(retried.execution_log.len(), MAX_EXECUTION_LOG_ENTRIES);

        // 3. Validation error codes: EmptyDag, DuplicateNodeId, UnknownEdgeEndpoint, TooManyNodes, FieldTooLong.
        let (_, e_empty) = state
            .create_dag(CreateDagRequest {
                name: Some("Empty".into()),
                nodes: Some(vec![]),
                edges: Some(vec![]),
                ..Default::default()
            })
            .unwrap_err();
        assert_eq!(e_empty["code"], "EMPTY_DAG");

        let (_, e_dup) = state
            .create_dag(CreateDagRequest {
                name: Some("Dup".into()),
                nodes: Some(vec![make_node("a", "yt", false), make_node("a", "yt", false)]),
                edges: Some(vec![]),
                ..Default::default()
            })
            .unwrap_err();
        assert_eq!(e_dup["code"], "DUPLICATE_NODE_ID");

        let (_, e_edge) = state
            .create_dag(CreateDagRequest {
                name: Some("Unknown Edge".into()),
                nodes: Some(vec![make_node("a", "yt", false)]),
                edges: Some(vec![DagEdge {
                    from: "a".into(),
                    to: "missing".into(),
                    artifact_key: None,
                }]),
                ..Default::default()
            })
            .unwrap_err();
        assert_eq!(e_edge["code"], "UNKNOWN_EDGE_ENDPOINT");

        let many_nodes: Vec<DagTemplateNodeSpec> = (0..=MAX_NODES_PER_DAG)
            .map(|i| make_node(&format!("n{i}"), "yt", false))
            .collect();
        let (_, e_many) = state
            .create_dag(CreateDagRequest {
                name: Some("Too Many".into()),
                nodes: Some(many_nodes),
                edges: Some(vec![]),
                ..Default::default()
            })
            .unwrap_err();
        assert_eq!(e_many["code"], "TOO_MANY_NODES");

        let (_, e_field) = state
            .create_dag(CreateDagRequest {
                name: Some("x".repeat(MAX_SHORT_FIELD_LEN + 1)),
                nodes: Some(vec![make_node("a", "yt", false)]),
                edges: Some(vec![]),
                ..Default::default()
            })
            .unwrap_err();
        assert_eq!(e_field["code"], "FIELD_TOO_LARGE");

        // 4. MAX_DAGS_STORED (64) eviction cap.
        for i in 0..(MAX_DAGS_STORED + 5) {
            state
                .create_dag(CreateDagRequest {
                    name: Some(format!("Evict DAG {i}")),
                    nodes: Some(vec![make_node("a", "yt", false)]),
                    edges: Some(vec![]),
                    ..Default::default()
                })
                .unwrap();
        }
        assert_eq!(state.list_dags().len(), MAX_DAGS_STORED);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// The approve handler calls the router again from inside a tool, which takes about 1.9 MiB of stack in a
    /// debug build: use the 8 MiB `cgs serve` gives its threads, not the 2 MiB of a test thread.
    #[test]
    fn live_cgm_census_voigt_toolkit_export_template_executes_end_to_end() {
        std::thread::Builder::new()
            .stack_size(8 * 1024 * 1024)
            .spawn(|| {
                tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap()
                    .block_on(live_cgm_census_end_to_end());
            })
            .unwrap()
            .join()
            .unwrap();
    }

    async fn live_cgm_census_end_to_end() {
        use axum::body::to_bytes;
        let tmp = std::env::temp_dir().join(format!("cgs-live-w159-{}", now_ms()));
        std::fs::create_dir_all(&tmp).unwrap();
        let app_state = AppState::new(&tmp, &tmp);
        let app = crate::build_router(app_state);

        // Load demo CGM snapshot for real physical survey_catalog & raycast.
        let open_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/snapshot/open")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({ "path_or_preset": "demo-cgm", "num_cells": 2000 }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(open_res.status(), StatusCode::OK);

        // 1. Create DAG from the live 5-step scientific workflow template
        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/orchestrator/dags")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({ "template_id": "live-cgm-census-voigt-toolkit-export" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let created_bytes = to_bytes(create_resp.into_body(), 2 * 1024 * 1024).await.unwrap();
        let created: Value = serde_json::from_slice(&created_bytes).unwrap();
        assert_eq!(created["dag"]["execution_mode"], "live");
        let dag_id = created["dag"]["id"].as_str().unwrap().to_string();

        // 2. Run pauses at live-sightline-census approval gate
        let run_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/orchestrator/dags/{dag_id}/run"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(run_resp.status(), StatusCode::OK);
        let paused1_bytes = to_bytes(run_resp.into_body(), 2 * 1024 * 1024).await.unwrap();
        let paused1: Value = serde_json::from_slice(&paused1_bytes).unwrap();
        assert_eq!(paused1["dag"]["status"], "waiting_approval");

        // 3. Approve live-sightline-census -> runs census, raycast, voigt_fit, pauses at live-upstream-toolkit
        let approve1_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!(
                        "/api/orchestrator/dags/{dag_id}/nodes/live-sightline-census/approve"
                    ))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({ "approved": true, "auto_resume": true }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(approve1_resp.status(), StatusCode::OK);
        let paused2_bytes = to_bytes(approve1_resp.into_body(), 2 * 1024 * 1024).await.unwrap();
        let paused2: Value = serde_json::from_slice(&paused2_bytes).unwrap();
        assert_eq!(paused2["dag"]["status"], "waiting_approval");

        // 4. Approve live-upstream-toolkit -> runs pyigm toolkit_run + export_citations to completion
        let approve2_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!(
                        "/api/orchestrator/dags/{dag_id}/nodes/live-upstream-toolkit/approve"
                    ))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({ "approved": true, "auto_resume": true }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(approve2_resp.status(), StatusCode::OK);
        let completed_bytes = to_bytes(approve2_resp.into_body(), 2 * 1024 * 1024).await.unwrap();
        let completed: Value = serde_json::from_slice(&completed_bytes).unwrap();
        assert_eq!(completed["dag"]["status"], "completed");

        let nodes = completed["dag"]["nodes"].as_array().unwrap();
        assert_eq!(nodes.len(), 5);
        for n in nodes {
            assert_eq!(n["status"], "completed", "node {} not completed", n["id"]);
        }

        let tk_node = nodes
            .iter()
            .find(|n| n["id"] == "live-upstream-toolkit")
            .unwrap();
        let tk_prov = &tk_node["output_artifact"]["payload"]["toolkit_provenance"];
        assert_eq!(tk_prov["toolkit_id"], "pyigm");
        assert_eq!(tk_prov["real_upstream_supported"], true);
        assert!(tk_prov["upstream_executed"].is_boolean());

        let export_node = nodes
            .iter()
            .find(|n| n["id"] == "live-provenance-export")
            .unwrap();
        let wf_prov = export_node["output_artifact"]["payload"]["workflow_provenance"]
            .as_array()
            .expect("workflow_provenance array on export artifact");
        let wf_node_ids: Vec<&str> = wf_prov
            .iter()
            .filter_map(|e| e["node_id"].as_str())
            .collect();
        assert_eq!(
            wf_node_ids,
            vec![
                "live-sightline-census",
                "live-raycast",
                "live-voigt-fit",
                "live-upstream-toolkit"
            ],
            "export workflow_provenance must preserve full transitive multi-step lineage: {wf_prov:?}"
        );
        assert!(
            wf_prov
                .iter()
                .any(|e| e["node_id"] == "live-upstream-toolkit" && e["toolkit_provenance"]["toolkit_id"] == "pyigm"),
            "export workflow_provenance must propagate upstream toolkit_provenance: {wf_prov:?}"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
