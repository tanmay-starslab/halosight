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
    Arc, RwLock,
};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::AppState;

const MAX_DAGS_STORED: usize = 64;
const MAX_NODES_PER_DAG: usize = 64;
const MAX_EDGES_PER_DAG: usize = 256;
const MAX_NODE_ID_LEN: usize = 64;
const MAX_SHORT_FIELD_LEN: usize = 256;
const MAX_TEXT_FIELD_LEN: usize = 2048;
const MAX_NODE_PARAMS_BYTES: usize = 16 * 1024;
const MAX_EXECUTION_LOG_ENTRIES: usize = 512;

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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowDag {
    pub id: String,
    pub name: String,
    pub description: String,
    #[serde(default)]
    pub template_id: Option<String>,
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
    pub nodes: Vec<DagTemplateNodeSpec>,
    pub edges: Vec<DagEdge>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateDagRequest {
    #[serde(default)]
    pub template_id: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DagValidationError {
    EmptyDag,
    TooManyNodes(usize),
    TooManyEdges(usize),
    EmptyNodeId,
    InvalidNodeId(String),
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
                "Invalid DAG node id '{id}': must be 1..={MAX_NODE_ID_LEN} URL-safe ASCII characters [A-Za-z0-9._-]."
            ),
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
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn push_execution_log(dag: &mut WorkflowDag, entry: ExecutionLogEntry) {
    if dag.execution_log.len() >= MAX_EXECUTION_LOG_ENTRIES {
        let overflow = dag.execution_log.len() + 1 - MAX_EXECUTION_LOG_ENTRIES;
        dag.execution_log.drain(0..overflow);
    }
    dag.execution_log.push(entry);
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
                    description: "Run nested sampling over non-parametric star formation history, stellar mass, dust optical depth, and ionization parameter.".to_string(),
                    params: json!({
                        "sampler": "dynesty",
                        "sfh_bins": 6
                    }),
                    approval_gate: None,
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
    ]
}

fn build_nodes_from_specs(specs: Vec<DagTemplateNodeSpec>) -> Vec<DagNode> {
    specs
        .into_iter()
        .map(|spec| {
            let approval_gate = spec.approval_gate.map(|g| ApprovalGate {
                required: g.required,
                prompt: g.prompt,
                status: ApprovalDecision::Pending,
                decided_by: None,
                decided_at_ms: None,
                note: None,
            });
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
    if matches!(dag.status, WorkerState::Cancelled | WorkerState::Failed) {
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

fn synthesize_node_artifact(
    dag_id: &str,
    node: &DagNode,
    upstream_artifacts: &[SharedArtifact],
    ts: u64,
) -> SharedArtifact {
    let upstream_ids: Vec<&str> = upstream_artifacts.iter().map(|a| a.id.as_str()).collect();
    let (kind, name, summary, payload) = match node.tool.as_str() {
        "yt" => (
            "ray_profile",
            format!("{}-ray-profile.json", node.id),
            "Extracted 240-cell CGM LightRay profile (b = 75 kpc, z = 0.25).".to_string(),
            json!({
                "cells": 240,
                "path_length_kpc": 300.0,
                "impact_parameter_kpc": 75.0,
                "log_T_median_K": 5.38,
                "log_nH_median_cm3": -3.92,
                "upstream_artifacts": upstream_ids,
                "params": node.params
            }),
        ),
        "trident" => (
            "synthetic_spectrum",
            format!("{}-cos-spectrum.json", node.id),
            "Synthesized HST/COS G130M spectrum (H I, O VI, C IV, Si III; SNR = 25).".to_string(),
            json!({
                "instrument": "COS-G130M",
                "wavelength_range_angstrom": [1150.0, 1450.0],
                "snr": 25.0,
                "detected_ions": ["H I", "O VI", "C IV", "Si III"],
                "upstream_artifacts": upstream_ids,
                "params": node.params
            }),
        ),
        "voigtfit" => (
            "voigt_components",
            format!("{}-voigt-fit.json", node.id),
            "Fitted 3 kinematically tied Voigt components (reduced chi2 = 1.08).".to_string(),
            json!({
                "components": [
                    {"v_km_s": -38.4, "log_N_HI": 15.12, "b_km_s": 21.5},
                    {"v_km_s": 4.2, "log_N_HI": 16.05, "b_km_s": 18.0},
                    {"v_km_s": 47.9, "log_N_HI": 14.68, "b_km_s": 26.2}
                ],
                "reduced_chi2": 1.08,
                "upstream_artifacts": upstream_ids,
                "params": node.params
            }),
        ),
        "cloudy" => (
            "cloudy_posterior",
            format!("{}-cloudy-model.json", node.id),
            "CLOUDY photoionization inversion converged: log U = -2.14, [Z/H] = -0.62.".to_string(),
            json!({
                "log_U": -2.14,
                "log_nH_cm3": -3.85,
                "metallicity_dex": -0.62,
                "cloud_size_kpc": 3.4,
                "upstream_artifacts": upstream_ids,
                "params": node.params
            }),
        ),
        "figure" => (
            "publication_figure",
            format!("{}-apj-figure.json", node.id),
            "Assembled 2-column ApJ velocity-stack and CLOUDY posterior figure bundle.".to_string(),
            json!({
                "layout": "ApJ-2col",
                "panels": ["velocity_stack", "voigt_residuals", "cloudy_corner"],
                "dpi": 300,
                "upstream_artifacts": upstream_ids,
                "params": node.params
            }),
        ),
        "msaexp" => (
            "nirspec_1d",
            format!("{}-nirspec-1d.json", node.id),
            "Extracted JWST NIRSpec PRISM 1D spectrum at z_spec = 7.428 +/- 0.003.".to_string(),
            json!({
                "z_spec": 7.428,
                "z_err": 0.003,
                "snr_oiii": 18.4,
                "upstream_artifacts": upstream_ids,
                "params": node.params
            }),
        ),
        "grizli" => (
            "grism_line_map",
            format!("{}-grizli-lines.json", node.id),
            "Extracted contamination-subtracted NIRCam F444W [O III] and H-beta maps.".to_string(),
            json!({
                "flux_oiii_5007_cgs": 4.2e-18,
                "flux_hbeta_cgs": 6.8e-19,
                "o3_hb_ratio": 6.18,
                "upstream_artifacts": upstream_ids,
                "params": node.params
            }),
        ),
        "galapy_dsps" => (
            "sed_grid",
            format!("{}-sed-model.json", node.id),
            "Evaluated GalaPy/DSPS panchromatic SED grid (UV slope beta = -2.18).".to_string(),
            json!({
                "uv_beta": -2.18,
                "av_mag": 0.24,
                "log_Mstar_init": 8.72,
                "upstream_artifacts": upstream_ids,
                "params": node.params
            }),
        ),
        "prospector" => (
            "sfh_posterior",
            format!("{}-prospector-posterior.json", node.id),
            "Prospector dynesty posterior converged: log(M*/Msun) = 8.76, SFR_10 = 14.2 Msun/yr.".to_string(),
            json!({
                "log_Mstar": 8.76,
                "sfr_10myr": 14.2,
                "log_Z_sol": -0.95,
                "effective_samples": 2450,
                "upstream_artifacts": upstream_ids,
                "params": node.params
            }),
        ),
        "agama" => (
            "galactic_potential",
            format!("{}-agama-potential.json", node.id),
            "Constructed Agama multipole Milky Way potential (v_circ(8.2 kpc) = 231.4 km/s).".to_string(),
            json!({
                "v_circ_solar_km_s": 231.4,
                "r_vir_kpc": 268.0,
                "action_grid_ready": true,
                "upstream_artifacts": upstream_ids,
                "params": node.params
            }),
        ),
        "galax" => (
            "tidal_stream",
            format!("{}-galax-stream.json", node.id),
            "Integrated 4,000-particle GD-1-like tidal stream over 3.5 Gyr (length = 64 deg).".to_string(),
            json!({
                "stream_length_deg": 64.2,
                "pericenter_kpc": 13.8,
                "apocenter_kpc": 27.4,
                "n_particles": 4000,
                "upstream_artifacts": upstream_ids,
                "params": node.params
            }),
        ),
        "halox" => (
            "hmf_comparison",
            format!("{}-halox-hmf.json", node.id),
            "Computed CDM vs 3.5 keV WDM subhalo encounter rates (expected gaps: 4.1 vs 1.3).".to_string(),
            json!({
                "cdm_expected_gaps": 4.1,
                "wdm_expected_gaps": 1.3,
                "hmf_model": "Tinker08",
                "upstream_artifacts": upstream_ids,
                "params": node.params
            }),
        ),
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

    SharedArtifact::new(NodeArtifact {
        id: format!("art-{dag_id}-{}", node.id),
        node_id: node.id.clone(),
        name,
        kind: kind.to_string(),
        mime_type: "application/json".to_string(),
        summary,
        payload,
        produced_at_ms: ts,
    })
}

/// Advance a DAG as far as possible across ready nodes, pausing at any unapproved
/// human-in-the-loop approval gate.
pub fn advance_dag(dag: &mut WorkflowDag) {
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
            let needs_approval = dag.nodes[node_idx]
                .approval_gate
                .as_ref()
                .is_some_and(|g| g.required && g.status == ApprovalDecision::Pending);

            if needs_approval {
                let dag_id_clone = dag.id.clone();
                let node = &mut dag.nodes[node_idx];
                node.started_at_ms = Some(ts);
                node.input_artifacts = upstream_artifacts.clone();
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
                push_execution_log(
                    dag,
                    ExecutionLogEntry {
                        timestamp_ms: ts,
                        node_id: Some(node_id.clone()),
                        event: "pending_approval".to_string(),
                        message: format!(
                            "Produced candidate artifact for review ({summary}). Paused at approval gate: {prompt}"
                        ),
                    },
                );
                made_progress = true;
                continue;
            }

            // Execute node and produce handoff artifact.
            let dag_id_clone = dag.id.clone();
            let node = &mut dag.nodes[node_idx];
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

            push_execution_log(
                dag,
                ExecutionLogEntry {
                    timestamp_ms: ts,
                    node_id: Some(node_id.clone()),
                    event: "node_completed".to_string(),
                    message: format!(
                        "Completed '{}' (handed off {} upstream artifact(s)): {}",
                        node_label,
                        upstream_artifacts.len(),
                        summary
                    ),
                },
            );
            made_progress = true;
        }

        if !made_progress {
            break;
        }
    }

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

    if any_failed {
        dag.status = WorkerState::Failed;
        dag.worker_state = WorkerState::Failed;
    } else if any_pending_approval {
        dag.status = WorkerState::WaitingApproval;
        dag.worker_state = WorkerState::WaitingApproval;
    } else if all_completed {
        dag.status = WorkerState::Completed;
        dag.worker_state = WorkerState::Completed;
    } else {
        dag.status = WorkerState::Running;
        dag.worker_state = WorkerState::Running;
    }

    dag.ready_nodes = compute_ready_nodes(dag);
    dag.updated_at_ms = now_ms();
}

#[derive(Clone)]
pub struct AgentOrchestratorState {
    dags: Arc<RwLock<Vec<WorkflowDag>>>,
    seq: Arc<AtomicU64>,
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
        }
    }

    fn next_id(&self) -> String {
        let n = self.seq.fetch_add(1, Ordering::SeqCst);
        format!("dag-{n:04}")
    }

    pub fn list_templates(&self) -> Vec<DagTemplate> {
        builtin_templates()
    }

    pub fn list_dags(&self) -> Vec<WorkflowDag> {
        self.dags
            .read()
            .map(|guard| guard.iter().rev().cloned().collect())
            .unwrap_or_default()
    }

    pub fn create_dag(&self, req: CreateDagRequest) -> Result<WorkflowDag, (StatusCode, Value)> {
        let (name, description, template_id, node_specs, edges) =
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
                (name, description, None, nodes, edges)
            };

        let mut nodes = build_nodes_from_specs(node_specs);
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

        let ts = now_ms();
        let id = self.next_id();

        // Mark initial root nodes as Ready.
        let mut dag = WorkflowDag {
            id: id.clone(),
            name: name.clone(),
            description,
            template_id,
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

        Ok(dag)
    }

    pub fn run_dag(&self, dag_id: &str) -> Result<WorkflowDag, (StatusCode, Value)> {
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
            advance_dag(dag);
        }
        Ok(dag.clone())
    }

    pub fn approve_node(
        &self,
        dag_id: &str,
        node_id: &str,
        req: ApproveNodeRequest,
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
            push_execution_log(
                dag,
                ExecutionLogEntry {
                    timestamp_ms: ts,
                    node_id: Some(node_id.to_string()),
                    event: "gate_approved".to_string(),
                    message: format!(
                        "Approval gate for '{node_label}' approved by {decided_by}; artifact released to downstream nodes."
                    ),
                },
            );
            if req.auto_resume {
                advance_dag(dag);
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
            dag.status = WorkerState::Failed;
            dag.worker_state = WorkerState::Failed;
            dag.ready_nodes.clear();
            dag.updated_at_ms = ts;
            push_execution_log(
                dag,
                ExecutionLogEntry {
                    timestamp_ms: ts,
                    node_id: Some(node_id.to_string()),
                    event: "gate_rejected".to_string(),
                    message: format!("Approval gate rejected by {decided_by}."),
                },
            );
        }

        Ok(dag.clone())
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
        push_execution_log(
            dag,
            ExecutionLogEntry {
                timestamp_ms: ts,
                node_id: None,
                event: "dag_cancelled".to_string(),
                message: format!("Workflow DAG '{dag_id}' cancelled."),
            },
        );

        Ok(dag.clone())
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

pub async fn dags_get_handler(State(state): State<AppState>) -> Json<Value> {
    Json(json!({
        "dags": state.agent_orchestrator.list_dags()
    }))
}

pub async fn dags_post_handler(
    State(state): State<AppState>,
    Json(req): Json<CreateDagRequest>,
) -> Result<(StatusCode, Json<Value>), (StatusCode, Json<Value>)> {
    match state.agent_orchestrator.create_dag(req) {
        Ok(dag) => Ok((StatusCode::CREATED, Json(json!({ "dag": dag })))),
        Err((status, body)) => Err((status, Json(body))),
    }
}

pub async fn dag_run_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    match state.agent_orchestrator.run_dag(&id) {
        Ok(dag) => Ok(Json(json!({ "dag": dag }))),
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
    match state.agent_orchestrator.approve_node(&id, &node_id, req) {
        Ok(dag) => Ok(Json(json!({ "dag": dag }))),
        Err((status, body)) => Err((status, Json(body))),
    }
}

pub async fn dag_cancel_handler(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    match state.agent_orchestrator.cancel_dag(&id) {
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
        assert_eq!(templates.len(), 3);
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
                name: None,
                description: None,
                nodes: None,
                edges: None,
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
                template_id: None,
                name: Some("Whitespace Edge Normalization".to_string()),
                description: None,
                nodes: Some(vec![
                    make_node(" parent ", "yt", false),
                    make_node(" child ", "trident", false),
                ]),
                edges: Some(vec![DagEdge {
                    from: " parent ".to_string(),
                    to: " child ".to_string(),
                    artifact_key: Some(" ray_profile ".to_string()),
                }]),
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
                name: None,
                description: None,
                nodes: None,
                edges: None,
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
                name: None,
                description: None,
                nodes: None,
                edges: None,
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
        assert_eq!(body["templates"].as_array().unwrap().len(), 3);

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
                name: None,
                description: None,
                nodes: None,
                edges: None,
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
                template_id: None,
                name: Some("Parallel Gates".to_string()),
                description: None,
                nodes: Some(vec![
                    make_node("gate-a", "yt", true),
                    make_node("gate-b", "trident", true),
                    make_node("final", "figure", false),
                ]),
                edges: Some(vec![
                    DagEdge { from: "gate-a".into(), to: "final".into(), artifact_key: None },
                    DagEdge { from: "gate-b".into(), to: "final".into(), artifact_key: None },
                ]),
            })
            .expect("create parallel gates dag");

        let paused = state.run_dag(&dag.id).expect("run parallel gates");
        assert_eq!(paused.status, WorkerState::WaitingApproval);

        // Reject gate-a -> DAG becomes Failed
        let failed = state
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
        assert_eq!(failed.status, WorkerState::Failed);

        // Approving gate-b must be rejected with 409 CONFLICT (DAG_FAILED)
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
                template_id: None,
                name: Some("Too Big".to_string()),
                description: None,
                nodes: Some(vec![big_node]),
                edges: Some(vec![]),
            })
            .unwrap_err();
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["code"], "PARAMS_TOO_LARGE");

        // Slash in node id must be rejected
        let (status, body) = state
            .create_dag(CreateDagRequest {
                template_id: None,
                name: Some("Bad ID".to_string()),
                description: None,
                nodes: Some(vec![make_node("bad/id", "yt", false)]),
                edges: Some(vec![]),
            })
            .unwrap_err();
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(body["code"], "INVALID_NODE_ID");

        // Upstream artifact is shared via Arc (no deep payload clone)
        let dag = state
            .create_dag(CreateDagRequest {
                template_id: None,
                name: Some("Arc Sharing".to_string()),
                description: None,
                nodes: Some(vec![
                    make_node("up", "yt", false),
                    make_node("down", "trident", false),
                ]),
                edges: Some(vec![DagEdge {
                    from: "up".into(),
                    to: "down".into(),
                    artifact_key: None,
                }]),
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
}
