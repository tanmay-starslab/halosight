/**
 * Phase C3: Visual Science DAG Studio (Upgraded Astro-Orca Multi-Agent Orchestrator).
 *
 * Interactive directed acyclic graph (DAG) studio mounted inside the
 * `Orchestrator DAG` tab of `AgentDashboardModal` and floatable alongside the
 * 3D Render Studio via `FloatingWindowManager`. Provides:
 * - Built-in astrophysics starter pipeline template picker.
 * - Layered SVG + HTML node-graph canvas showing topological layers, curved
 *   Bezier dependency edges with animated flow on active/running nodes, and
 *   full keyboard navigation (Arrow keys, Home/End, Enter/Space, Escape).
 * - Click-to-inspect node drawer with live input/output artifacts, parameter
 *   summary, elapsed time, and 1-click Replay / Fork from Node.
 * - Rich Human-in-the-Loop Decision Gate banner highlighting estimated
 *   CPU-hours, Slurm partition, and disk footprint before Approve or Reject.
 * - 1-click Float DAG Studio integration with `FloatingWindowManager`.
 *
 * UI invariants enforced:
 * - Zero middle-dot or bullet separators, zero emojis.
 * - Single unified `data-tooltip` only (never native `title` or `data-tip`).
 * - WCAG 2.2 AA contrast using HaloSight Tactile Elevated CSS tokens.
 */

import {
  floatingWindowManager as defaultFloatingWindowManager,
  type FloatingWindowHandle,
  type FloatingWindowManager,
} from './FloatingWindowManager';

export type WorkerState =
  | 'idle'
  | 'running'
  | 'waiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type NodeStatus =
  | 'pending'
  | 'ready'
  | 'running'
  | 'pending_approval'
  | 'completed'
  | 'failed'
  | 'rejected'
  | 'cancelled';

export type ApprovalDecision = 'pending' | 'approved' | 'rejected';

export type ExecutionTarget = 'local' | 'slurm';

export type ExecutionMode = 'simulated' | 'live';

export interface SlurmJobSpec {
  partition: string;
  cpus: number;
  mem_gb: number;
  gpus: number;
  walltime: string;
  toolkit: string;
  nodes?: number | null;
  account?: string | null;
  gpu_type?: string | null;
  job_name?: string | null;
  output_dir?: string | null;
  input_path?: string | null;
  extra_args?: string[] | null;
  python_command?: string | null;
}

export interface NodeSlurmStatusResponse {
  dag_id: string;
  node_id: string;
  dag_status?: WorkerState;
  node_status: NodeStatus;
  execution_target: ExecutionTarget;
  slurm_available: boolean;
  slurm_status: string;
  slurm_job_id?: string | null;
  slurm_spec?: SlurmJobSpec | null;
  script_path?: string | null;
  script?: string | null;
  queue_job?: {
    job_id: string;
    name: string;
    partition: string;
    state: string;
    elapsed: string;
    timelimit: string;
    nodes: number;
    cpus: number;
    nodelist_or_reason: string;
    log_available: boolean;
  } | null;
  log_available: boolean;
  stdout_path?: string | null;
  stderr_path?: string | null;
  stdout_tail: string;
  stderr_tail: string;
  warnings: string[];
}

export interface ApprovalGate {
  required: boolean;
  prompt: string;
  status: ApprovalDecision;
  decided_by?: string | null;
  decided_at_ms?: number | null;
  note?: string | null;
}

export interface NodeArtifact {
  id: string;
  node_id: string;
  name: string;
  kind: string;
  mime_type: string;
  summary: string;
  payload: Record<string, unknown>;
  produced_at_ms: number;
}

export interface DagNode {
  id: string;
  label: string;
  tool: string;
  role: string;
  description: string;
  params: Record<string, unknown>;
  execution_target?: ExecutionTarget;
  slurm_spec?: SlurmJobSpec | null;
  slurm_job_id?: string | null;
  slurm_status?: string | null;
  slurm_script_path?: string | null;
  status: NodeStatus;
  worker_state: WorkerState;
  approval_gate?: ApprovalGate | null;
  input_artifacts: NodeArtifact[];
  output_artifact?: NodeArtifact | null;
  started_at_ms?: number | null;
  completed_at_ms?: number | null;
  error?: string | null;
}

export interface DagEdge {
  from: string;
  to: string;
  artifact_key?: string | null;
}

export interface ExecutionLogEntry {
  timestamp_ms: number;
  node_id?: string | null;
  event: string;
  message: string;
}

export interface WorkflowDag {
  id: string;
  name: string;
  description: string;
  template_id?: string | null;
  execution_mode?: ExecutionMode;
  status: WorkerState;
  worker_state: WorkerState;
  nodes: DagNode[];
  edges: DagEdge[];
  topological_order: string[];
  ready_nodes: string[];
  execution_log: ExecutionLogEntry[];
  created_at_ms: number;
  updated_at_ms: number;
}

export interface DagTemplateNodeSpec {
  id: string;
  label: string;
  tool: string;
  role: string;
  description: string;
  params: Record<string, unknown>;
  execution_target?: ExecutionTarget;
  slurm_spec?: SlurmJobSpec | null;
  approval_gate?: { required: boolean; prompt: string } | null;
}

export interface DagTemplate {
  id: string;
  name: string;
  domain: string;
  description: string;
  execution_mode?: ExecutionMode;
  default_execution_mode?: ExecutionMode;
  live_compatible?: boolean;
  nodes: DagTemplateNodeSpec[];
  edges: DagEdge[];
}

export interface DagLayoutNode {
  node: DagNode;
  layer: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DagLayerSummary {
  index: number;
  x: number;
  width: number;
  nodeIds: string[];
}

export interface DagLayoutResult {
  nodes: DagLayoutNode[];
  byId: Map<string, DagLayoutNode>;
  layers: DagLayerSummary[];
  width: number;
  height: number;
  layerCount: number;
}

export interface EdgeVisualState {
  active: boolean;
  flowing: boolean;
  highlighted: boolean;
  className: string;
}

export interface GateResourceEstimate {
  cpuHours: number;
  cpuHoursLabel: string;
  slurmPartition: string;
  diskGb: number;
  diskLabel: string;
  downstreamNodeCount: number;
}

export interface ForkSubgraphPayload {
  name: string;
  description: string;
  execution_mode?: ExecutionMode;
  nodes: DagTemplateNodeSpec[];
  edges: DagEdge[];
}

const NODE_CARD_W = 224;
const NODE_CARD_H = 116;
const LAYER_GAP_X = 72;
const ROW_GAP_Y = 26;
const GRAPH_PAD_X = 20;
const GRAPH_PAD_Y = 18;
const LAYER_HEADER_H = 34;
const FLOATING_DAG_WINDOW_ID = 'astro-orca-dag-studio';

export const WORKER_STATE_LABELS: Record<WorkerState, string> = {
  idle: 'Idle',
  running: 'Running',
  waiting_approval: 'Waiting Approval',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

export const NODE_STATUS_LABELS: Record<NodeStatus, string> = {
  pending: 'Pending',
  ready: 'Ready',
  running: 'Running',
  pending_approval: 'Pending Approval',
  completed: 'Completed',
  failed: 'Failed',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
};

interface ToolResourceProfile {
  cpuHours: number;
  partition: string;
  diskGb: number;
  partitionRank: number;
}

const TOOL_RESOURCE_PROFILES: Record<string, ToolResourceProfile> = {
  cloudy: { cpuHours: 6.0, partition: 'general', diskGb: 1.4, partitionRank: 2 },
  gizmo: { cpuHours: 24.0, partition: 'highmem', diskGb: 12.0, partitionRank: 3 },
  arepo: { cpuHours: 22.0, partition: 'highmem', diskGb: 10.5, partitionRank: 3 },
  enzo: { cpuHours: 18.0, partition: 'highmem', diskGb: 9.2, partitionRank: 3 },
  radmc3d: { cpuHours: 14.0, partition: 'gpu', diskGb: 4.8, partitionRank: 4 },
  skirt: { cpuHours: 12.0, partition: 'gpu', diskGb: 4.2, partitionRank: 4 },
  prospector: { cpuHours: 64.0, partition: 'public', diskGb: 6.0, partitionRank: 3 },
  msaexp: { cpuHours: 2.0, partition: 'htc', diskGb: 1.2, partitionRank: 1 },
  grizli: { cpuHours: 4.0, partition: 'general', diskGb: 2.5, partitionRank: 2 },
  galapy_dsps: { cpuHours: 3.0, partition: 'general', diskGb: 1.0, partitionRank: 2 },
  agama: { cpuHours: 2.5, partition: 'htc', diskGb: 0.8, partitionRank: 1 },
  galax: { cpuHours: 4.0, partition: 'gpu', diskGb: 1.5, partitionRank: 4 },
  halox: { cpuHours: 3.5, partition: 'gpu', diskGb: 1.2, partitionRank: 4 },
  yt: { cpuHours: 2.5, partition: 'htc', diskGb: 1.8, partitionRank: 1 },
  trident: { cpuHours: 1.8, partition: 'htc', diskGb: 0.9, partitionRank: 1 },
  voigtfit: { cpuHours: 1.2, partition: 'htc', diskGb: 0.4, partitionRank: 1 },
  figure: { cpuHours: 0.2, partition: 'htc', diskGb: 0.15, partitionRank: 1 },
};

const DEFAULT_TOOL_PROFILE: ToolResourceProfile = {
  cpuHours: 1.5,
  partition: 'htc',
  diskGb: 0.5,
  partitionRank: 1,
};

export function formatWorkerStateLabel(state: WorkerState): string {
  return WORKER_STATE_LABELS[state] ?? state;
}

export function formatNodeStatusLabel(status: NodeStatus): string {
  return NODE_STATUS_LABELS[status] ?? status;
}

export function countPendingApprovals(dag: WorkflowDag | null): number {
  if (!dag) return 0;
  return dag.nodes.filter((n) => n.status === 'pending_approval').length;
}

const LIVE_EXECUTABLE_LOCAL_TOOLS: ReadonlySet<string> = new Set([
  'raycast',
  'voigt_fit',
  'voigtfit',
  'tng_spectra',
  'field_map',
  'survey',
  'export',
  'tng_spectra_catalog',
  'obs_crossmatch',
  'survey_catalog',
  'export_citations',
  'list_artifacts',
  'save_artifact',
  'maps_render',
  'maps_fits',
  'export_fits_2d',
  'export_fits_cube',
  'spectrum_export',
  'envs_status',
  'envs_action',
  'labs_list',
  'labs_run',
  'labs_job_status',
  'labs_job_cancel',
]);

export function isDagLiveCompatible(
  dagOrTpl:
    | {
        live_compatible?: boolean;
        nodes: ReadonlyArray<Pick<DagTemplateNodeSpec, 'tool' | 'execution_target' | 'slurm_spec'>>;
      }
    | null
    | undefined,
): boolean {
  if (!dagOrTpl) return false;
  if (dagOrTpl.live_compatible === true) return true;
  if (dagOrTpl.live_compatible === false) return false;
  if (!Array.isArray(dagOrTpl.nodes) || dagOrTpl.nodes.length === 0) return false;
  return dagOrTpl.nodes.every(
    (node) =>
      isSlurmTargetedNode(node) ||
      LIVE_EXECUTABLE_LOCAL_TOOLS.has(node.tool.trim().toLowerCase()),
  );
}

export function getDagExecutionMode(
  dag: Pick<WorkflowDag, 'execution_mode'> | null | undefined,
): ExecutionMode {
  return dag?.execution_mode === 'live' ? 'live' : 'simulated';
}

export function isSimulatedNodeArtifact(
  dag: Pick<WorkflowDag, 'execution_mode'>,
  node: Pick<DagNode, 'output_artifact'>,
): boolean {
  const art = node.output_artifact;
  if (!art) return false;
  if (art.payload?.simulated === false) return false;
  if (art.kind === 'slurm_sbatch_preview' || art.kind === 'slurm_job_result') return false;
  if (art.payload?.execution_mode === 'live') return false;
  if (art.payload?.execution_mode === 'simulated' || art.payload?.simulated === true) return true;
  return getDagExecutionMode(dag) === 'simulated';
}

export function parseSlurmWalltimeHours(walltime?: string | null): number | null {
  if (typeof walltime !== 'string') return null;
  const trimmed = walltime.trim();
  if (!trimmed) return null;
  let days = 0;
  let timePart = trimmed;
  const dashIdx = trimmed.indexOf('-');
  if (dashIdx !== -1) {
    const d = Number(trimmed.slice(0, dashIdx));
    if (!Number.isFinite(d) || d < 0) return null;
    days = d;
    timePart = trimmed.slice(dashIdx + 1);
  }
  const segs = timePart.split(':').map((s) => Number(s));
  if (segs.some((n) => !Number.isFinite(n) || n < 0)) return null;
  let hours = 0;
  if (segs.length === 3) {
    hours = segs[0] + segs[1] / 60 + segs[2] / 3600;
  } else if (segs.length === 2) {
    hours = segs[0] / 60 + segs[1] / 3600;
  } else if (segs.length === 1) {
    hours = segs[0] / 60;
  } else {
    return null;
  }
  const total = days * 24 + hours;
  return Number.isFinite(total) && total > 0 ? total : null;
}

export function isSlurmTargetedNode(
  node: Pick<DagNode, 'execution_target' | 'slurm_spec'>,
): boolean {
  return node.execution_target === 'slurm';
}

export function formatSlurmResourceSummary(spec: SlurmJobSpec | null | undefined): string {
  if (!spec) return 'Slurm HPC target';
  const parts: string[] = [];
  if (spec.partition) parts.push(`partition ${spec.partition}`);
  const nodes = spec.nodes && spec.nodes > 0 ? spec.nodes : 1;
  parts.push(`${nodes}N`);
  parts.push(`${spec.cpus} CPUs`);
  parts.push(`${spec.mem_gb} GB RAM`);
  if (spec.gpus > 0) {
    parts.push(spec.gpu_type ? `${spec.gpus} ${spec.gpu_type} GPUs` : `${spec.gpus} GPUs`);
  }
  if (spec.walltime) parts.push(spec.walltime);
  return parts.join(', ');
}

export function extractNodeSbatchPreview(node: DagNode): string | null {
  const script = node.output_artifact?.payload?.script;
  if (typeof script === 'string' && script.trim().length > 0) {
    return script;
  }
  return null;
}

/**
 * Format elapsed runtime for a DAG node given its start/completion epoch timestamps.
 */
export function formatElapsedTime(
  startedAtMs?: number | null,
  completedAtMs?: number | null,
  nowMs: number = Date.now(),
): string {
  if (typeof startedAtMs !== 'number' || !Number.isFinite(startedAtMs) || startedAtMs <= 0) {
    return 'Not started';
  }
  const endMs =
    typeof completedAtMs === 'number' && Number.isFinite(completedAtMs) && completedAtMs >= startedAtMs
      ? completedAtMs
      : Math.max(startedAtMs, nowMs);
  const elapsedMs = Math.max(0, Math.round(endMs - startedAtMs));

  let formatted: string;
  if (elapsedMs < 1000) {
    formatted = `${elapsedMs} ms`;
  } else if (elapsedMs < 60_000) {
    formatted = `${(elapsedMs / 1000).toFixed(2)} s`;
  } else if (elapsedMs < 3_600_000) {
    const mins = Math.floor(elapsedMs / 60_000);
    const secs = Math.round((elapsedMs % 60_000) / 1000);
    formatted = `${mins}m ${secs}s`;
  } else {
    const hrs = Math.floor(elapsedMs / 3_600_000);
    const mins = Math.round((elapsedMs % 3_600_000) / 60_000);
    formatted = `${hrs}h ${mins}m`;
  }

  return typeof completedAtMs === 'number' && Number.isFinite(completedAtMs)
    ? formatted
    : `Running (${formatted})`;
}

/**
 * Compute deterministic left-to-right topological layers and pixel coordinates
 * for rendering an interactive DAG graph with SVG Bezier dependency edges.
 */
export function computeDagLayers(dag: WorkflowDag): DagLayoutResult {
  const dagNodes = Array.isArray(dag.nodes) ? dag.nodes : [];
  const dagEdges = Array.isArray(dag.edges) ? dag.edges : [];
  const topoOrder = Array.isArray(dag.topological_order) ? dag.topological_order : [];
  const depth = new Map<string, number>();
  const order =
    topoOrder.length === dagNodes.length
      ? topoOrder
      : dagNodes.map((n) => n.id);

  for (const id of order) {
    depth.set(id, 0);
  }
  for (const id of order) {
    const incoming = dagEdges.filter((e) => e.to === id);
    let maxParent = -1;
    for (const edge of incoming) {
      const parentDepth = depth.get(edge.from) ?? 0;
      if (parentDepth > maxParent) maxParent = parentDepth;
    }
    depth.set(id, maxParent + 1);
  }

  const nodeMap = new Map<string, DagNode>();
  for (const node of dagNodes) {
    nodeMap.set(node.id, node);
  }

  const layers = new Map<number, DagNode[]>();
  let maxLayer = 0;
  for (const id of order) {
    const node = nodeMap.get(id);
    if (!node) continue;
    const layer = depth.get(id) ?? 0;
    if (layer > maxLayer) maxLayer = layer;
    const bucket = layers.get(layer) ?? [];
    bucket.push(node);
    layers.set(layer, bucket);
  }

  let maxRows = 1;
  for (const bucket of layers.values()) {
    if (bucket.length > maxRows) maxRows = bucket.length;
  }

  const layoutNodes: DagLayoutNode[] = [];
  const byId = new Map<string, DagLayoutNode>();
  const layerSummaries: DagLayerSummary[] = [];
  const bodyHeight =
    maxRows * NODE_CARD_H + Math.max(0, maxRows - 1) * ROW_GAP_Y;
  const totalHeight = GRAPH_PAD_Y * 2 + LAYER_HEADER_H + bodyHeight;

  for (let layerIdx = 0; layerIdx <= maxLayer; layerIdx++) {
    const bucket = layers.get(layerIdx) ?? [];
    const colHeight =
      bucket.length * NODE_CARD_H + Math.max(0, bucket.length - 1) * ROW_GAP_Y;
    const x = GRAPH_PAD_X + layerIdx * (NODE_CARD_W + LAYER_GAP_X);
    const startY =
      GRAPH_PAD_Y +
      LAYER_HEADER_H +
      Math.max(0, Math.round((bodyHeight - colHeight) / 2));

    layerSummaries.push({
      index: layerIdx,
      x,
      width: NODE_CARD_W,
      nodeIds: bucket.map((n) => n.id),
    });

    bucket.forEach((node, rowIdx) => {
      const y = startY + rowIdx * (NODE_CARD_H + ROW_GAP_Y);
      const entry: DagLayoutNode = {
        node,
        layer: layerIdx,
        row: rowIdx,
        x,
        y,
        width: NODE_CARD_W,
        height: NODE_CARD_H,
      };
      layoutNodes.push(entry);
      byId.set(node.id, entry);
    });
  }

  const layerCount = maxLayer + 1;
  const totalWidth =
    GRAPH_PAD_X * 2 + layerCount * NODE_CARD_W + Math.max(0, layerCount - 1) * LAYER_GAP_X;

  return {
    nodes: layoutNodes,
    byId,
    layers: layerSummaries,
    width: totalWidth,
    height: totalHeight,
    layerCount,
  };
}

/**
 * Compute a smooth cubic Bezier SVG path string connecting two positioned DAG nodes.
 */
export function computeBezierEdgePath(
  fromPos: DagLayoutNode,
  toPos: DagLayoutNode,
): string {
  const x1 = fromPos.x + fromPos.width;
  const y1 = fromPos.y + Math.round(fromPos.height / 2);
  const x2 = toPos.x - 4;
  const y2 = toPos.y + Math.round(toPos.height / 2);
  const spanX = Math.max(36, Math.round(Math.abs(x2 - x1) * 0.48));
  const c1x = x1 + spanX;
  const c2x = x2 - spanX;
  return `M ${x1} ${y1} C ${c1x} ${y1}, ${c2x} ${y2}, ${x2} ${y2}`;
}

/**
 * Classify visual state for a dependency edge (active, animated flowing, highlighted).
 */
export function classifyEdgeState(
  fromNode: DagNode,
  toNode: DagNode,
  selectedNodeId: string | null,
): EdgeVisualState {
  const active = fromNode.status === 'completed' || fromNode.status === 'running';
  const flowing =
    fromNode.status === 'running' ||
    toNode.status === 'running' ||
    (fromNode.status === 'completed' &&
      (toNode.status === 'ready' || toNode.status === 'pending_approval'));
  const highlighted =
    selectedNodeId !== null &&
    (fromNode.id === selectedNodeId || toNode.id === selectedNodeId);

  const classes = ['astro-orca-edge'];
  if (active) classes.push('is-active');
  if (flowing) classes.push('is-flowing');
  if (highlighted) classes.push('is-highlighted');

  return {
    active,
    flowing,
    highlighted,
    className: classes.join(' '),
  };
}

/**
 * Collect the reachable downstream node IDs starting from `startNodeId` (inclusive).
 */
export function collectDownstreamNodeIds(dag: WorkflowDag, startNodeId: string): string[] {
  const edges = Array.isArray(dag?.edges) ? dag.edges : [];
  const nodes = Array.isArray(dag?.nodes) ? dag.nodes : [];
  const topoOrder = Array.isArray(dag?.topological_order) ? dag.topological_order : [];
  const visited = new Set<string>();
  const queue: string[] = [startNodeId];
  visited.add(startNodeId);

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) continue;
    for (const edge of edges) {
      if (edge.from === current && !visited.has(edge.to)) {
        visited.add(edge.to);
        queue.push(edge.to);
      }
    }
  }

  const order =
    topoOrder.length === nodes.length
      ? topoOrder
      : nodes.map((n) => n.id);
  const ordered = order.filter((id) => visited.has(id));
  for (const id of visited) {
    if (!ordered.includes(id)) ordered.push(id);
  }
  return ordered;
}

/**
 * Estimate HPC resource footprint (CPU-hours, Slurm partition, disk footprint)
 * for approving a Human-in-the-Loop gate and unlocking its downstream subgraph.
 */
export function estimateGateResourceImpact(
  dag: WorkflowDag,
  gateNode: DagNode,
): GateResourceEstimate {
  const dagNodes = Array.isArray(dag?.nodes) ? dag.nodes : [];
  const reachableIds = collectDownstreamNodeIds(dag, gateNode.id);
  const nodeMap = new Map(dagNodes.map((n) => [n.id, n]));

  let totalCpu = 0;
  let totalDisk = 0;
  let bestPartition = DEFAULT_TOOL_PROFILE.partition;
  let bestRank = 0;

  for (const id of reachableIds) {
    const n = nodeMap.get(id);
    if (!n) continue;
    const key = n.tool.trim().toLowerCase();
    const profile = TOOL_RESOURCE_PROFILES[key] ?? DEFAULT_TOOL_PROFILE;
    const nodeCpu = readPositiveNumber(n.params, ['estimated_cpu_hours', 'cpu_hours']);
    const nodeDisk = readPositiveNumber(n.params, ['disk_footprint_gb', 'disk_gb']);
    const nodePart = readNonEmptyString(n.params, ['slurm_partition', 'partition']);

    let slurmCpuHours: number | null = null;
    let slurmDiskGb: number | null = null;
    let slurmPart: string | null = null;
    if (isSlurmTargetedNode(n) && n.slurm_spec) {
      const walltimeHours = parseSlurmWalltimeHours(n.slurm_spec.walltime);
      const slurmNodes =
        n.slurm_spec.nodes && n.slurm_spec.nodes > 0 ? n.slurm_spec.nodes : 1;
      if (walltimeHours !== null && n.slurm_spec.cpus > 0) {
        slurmCpuHours = slurmNodes * n.slurm_spec.cpus * walltimeHours;
      } else if (n.slurm_spec.cpus > 0) {
        slurmCpuHours = slurmNodes * n.slurm_spec.cpus;
      }
      if (n.slurm_spec.mem_gb > 0) {
        slurmDiskGb = Math.max(profile.diskGb, Number((n.slurm_spec.mem_gb * 0.25).toFixed(2)));
      }
      if (n.slurm_spec.partition && n.slurm_spec.partition.trim()) {
        slurmPart = n.slurm_spec.partition.trim();
      }
    }

    totalCpu += nodeCpu ?? slurmCpuHours ?? profile.cpuHours;
    totalDisk += nodeDisk ?? slurmDiskGb ?? profile.diskGb;

    const resolvedPart = nodePart ?? slurmPart;
    if (resolvedPart) {
      bestPartition = resolvedPart;
      bestRank = 99;
    } else if (slurmPart && bestRank < 90) {
      bestPartition = slurmPart;
      bestRank = 90;
    } else if (profile.partitionRank > bestRank) {
      bestRank = profile.partitionRank;
      bestPartition = profile.partition;
    }
  }

  const explicitCpu = readPositiveNumber(gateNode.params, ['estimated_cpu_hours', 'cpu_hours']);
  const explicitDisk = readPositiveNumber(gateNode.params, ['disk_footprint_gb', 'disk_gb']);
  const explicitPart = readNonEmptyString(gateNode.params, ['slurm_partition', 'partition']);

  const cpuHours = Number((explicitCpu ?? totalCpu).toFixed(1));
  const diskGb = Number((explicitDisk ?? totalDisk).toFixed(2));
  const slurmPartition = explicitPart ?? bestPartition;

  return {
    cpuHours,
    cpuHoursLabel: `${cpuHours.toFixed(1)} CPU-h`,
    slurmPartition,
    diskGb,
    diskLabel: diskGb >= 1 ? `${diskGb.toFixed(1)} GB` : `${Math.round(diskGb * 1024)} MB`,
    downstreamNodeCount: Math.max(0, reachableIds.length - 1),
  };
}

function readPositiveNumber(
  obj: Record<string, unknown> | null | undefined,
  keys: string[],
): number | null {
  if (!obj || typeof obj !== 'object') return null;
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      return val;
    }
  }
  return null;
}

function readNonEmptyString(
  obj: Record<string, unknown> | null | undefined,
  keys: string[],
): string | null {
  if (!obj || typeof obj !== 'object') return null;
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

/**
 * Build a clean `POST /api/orchestrator/dags` payload that forks/replays the
 * workflow starting from `startNodeId` and including all downstream dependents
 * plus any required upstream prerequisites of downstream join nodes so no
 * retained stage is submitted with stripped inputs.
 */
export function buildForkSubgraphRequest(
  dag: WorkflowDag,
  startNodeId: string,
): ForkSubgraphPayload | null {
  if (!dag || !Array.isArray(dag.nodes) || !startNodeId) return null;
  const dagEdges = Array.isArray(dag.edges) ? dag.edges : [];
  const topoOrder = Array.isArray(dag.topological_order) ? dag.topological_order : [];
  const startNode = dag.nodes.find((n) => n.id === startNodeId);
  if (!startNode) return null;

  const downstreamIds = collectDownstreamNodeIds(dag, startNodeId);
  const idSet = new Set(downstreamIds);

  // Pull in transitive upstream prerequisites for any downstream join node
  // (excluding `startNodeId` itself) whose input comes from outside the
  // downstream subgraph so join nodes never execute with missing artifacts.
  const prereqQueue: string[] = downstreamIds.filter((id) => id !== startNodeId);
  while (prereqQueue.length > 0) {
    const current = prereqQueue.shift();
    if (!current) continue;
    for (const edge of dagEdges) {
      if (edge.to === current && !idSet.has(edge.from)) {
        idSet.add(edge.from);
        prereqQueue.push(edge.from);
      }
    }
  }

  const order =
    topoOrder.length === dag.nodes.length
      ? topoOrder
      : dag.nodes.map((n) => n.id);
  const includedIds = order.filter((id) => idSet.has(id));
  for (const id of idSet) {
    if (!includedIds.includes(id)) includedIds.push(id);
  }

  const nodeMap = new Map(dag.nodes.map((n) => [n.id, n]));

  const nodes: DagTemplateNodeSpec[] = [];
  for (const id of includedIds) {
    const n = nodeMap.get(id);
    if (!n) continue;
    const nextParams: Record<string, unknown> = { ...(n.params ?? {}) };
    if (n.id === startNodeId) {
      nextParams.forked_from_dag = dag.id;
      nextParams.forked_from_node = startNodeId;
    }
    nodes.push({
      id: n.id,
      label: n.label,
      tool: n.tool,
      role: n.role,
      description: n.description,
      params: nextParams,
      execution_target: n.execution_target ?? 'local',
      slurm_spec: n.slurm_spec ? { ...n.slurm_spec } : null,
      approval_gate: n.approval_gate
        ? { required: n.approval_gate.required, prompt: n.approval_gate.prompt }
        : null,
    });
  }

  const edges: DagEdge[] = dagEdges
    .filter((e) => idSet.has(e.from) && idSet.has(e.to))
    .map((e) => ({
      from: e.from,
      to: e.to,
      artifact_key: e.artifact_key ?? null,
    }));

  return {
    name: `${dag.name} (Fork: ${startNode.label})`,
    description: `Forked from ${dag.id} starting at node ${startNode.id} (${nodes.length} nodes).`,
    ...(dag.execution_mode ? { execution_mode: dag.execution_mode } : {}),
    nodes,
    edges,
  };
}

/**
 * Resolve keyboard navigation target node ID across topological layers and rows.
 */
export function resolveKeyboardNextNodeId(
  layout: DagLayoutResult,
  dag: WorkflowDag,
  currentNodeId: string,
  key: string,
): string | null {
  if (layout.nodes.length === 0) return null;
  const current = layout.byId.get(currentNodeId);
  if (!current) return layout.nodes[0]?.node.id ?? null;

  if (key === 'Home') {
    return layout.nodes[0]?.node.id ?? null;
  }
  if (key === 'End') {
    return layout.nodes[layout.nodes.length - 1]?.node.id ?? null;
  }

  if (key === 'ArrowDown' || key === 'ArrowUp') {
    const layer = layout.layers[current.layer];
    if (!layer || layer.nodeIds.length <= 1) return currentNodeId;
    const delta = key === 'ArrowDown' ? 1 : -1;
    const nextIdx = (current.row + delta + layer.nodeIds.length) % layer.nodeIds.length;
    return layer.nodeIds[nextIdx] ?? currentNodeId;
  }

  if (key === 'ArrowRight') {
    const dagEdges = Array.isArray(dag?.edges) ? dag.edges : [];
    const directChildren = dagEdges
      .filter((e) => e.from === currentNodeId)
      .map((e) => layout.byId.get(e.to))
      .filter((entry): entry is DagLayoutNode => Boolean(entry))
      .sort((a, b) => a.layer - b.layer || a.row - b.row);
    if (directChildren.length > 0) {
      return directChildren[0].node.id;
    }
    const nextLayer = layout.layers[current.layer + 1];
    if (nextLayer && nextLayer.nodeIds.length > 0) {
      return nextLayer.nodeIds[Math.min(current.row, nextLayer.nodeIds.length - 1)] ?? null;
    }
    return currentNodeId;
  }

  if (key === 'ArrowLeft') {
    const dagEdges = Array.isArray(dag?.edges) ? dag.edges : [];
    const directParents = dagEdges
      .filter((e) => e.to === currentNodeId)
      .map((e) => layout.byId.get(e.from))
      .filter((entry): entry is DagLayoutNode => Boolean(entry))
      .sort((a, b) => b.layer - a.layer || a.row - b.row);
    if (directParents.length > 0) {
      return directParents[0].node.id;
    }
    const prevLayer = layout.layers[current.layer - 1];
    if (prevLayer && prevLayer.nodeIds.length > 0) {
      return prevLayer.nodeIds[Math.min(current.row, prevLayer.nodeIds.length - 1)] ?? null;
    }
    return currentNodeId;
  }

  return null;
}

export interface DagNodeHandoffTarget {
  dagId: string;
  dagName: string;
  node: DagNode;
}

const MAX_DAG_TEMPLATES = 100;
const MAX_DAGS_LIST = 100;
const MAX_DAG_LOG_ENTRIES = 200;
const MAX_NODE_ARTIFACTS = 100;
const MAX_ARTIFACT_PREVIEW_CHARS = 16_000;
const MAX_SBATCH_PREVIEW_CHARS = 16_000;
const MAX_SLURM_LOG_CHARS = 16_000;
const MAX_SLURM_WARNINGS = 50;
const MAX_DAG_NODES = 200;
const MAX_DAG_EDGES = 500;
const MAX_ORCA_ERROR_CHARS = 400;
const ORCA_SECRET_LITERAL_RE =
  /(?:[Bb][Ee][Aa][Rr][Ee][Rr]\s+[A-Za-z0-9._~+/=-]{6,}|[Bb][Aa][Ss][Ii][Cc]\s+[A-Za-z0-9._~+/=-]{8,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}|(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b)/g;
const ORCA_SECRET_QUERY_RE =
  /(?:(?<![A-Za-z0-9_-])|(?<=%(?:3[Ff]|26|3[Bb]|20|22|27)))(x-tng-api-key|live[_-]?token|session[_-]?token|auth[_-]?token|bearer[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|api[_-]?key|code[_-]?verifier|password|secret|token)(=|%3[Dd])(?:(?!%(?:26|23|3[Bb]|20|22|27))[^\s&;#"'<>])+/gi;
const ORCA_SECRET_KV_RE =
  /(\\"|["']?)\b(x-tng-api-key|proxy-authorization|authorization|set-cookie|cookie|passwd|pwd|password|client[_-]?secret|live[_-]?token|session[_-]?token|auth[_-]?token|bearer[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|code[_-]?verifier|api[_-]?key|secret|token)\1\s*([:=])\s*(?:\\"(?:[^"\\]|\\.)*\\"|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?:(?:bearer|basic|token|api[_-]?key|key|oauth)\s+)?[^\s&,;}\]"'<>]+)/gi;
const ORCA_URL_USERINFO_RE = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/\s@?#]+@/g;

function sanitizeOrcaErrorText(raw: string, maxLen = MAX_ORCA_ERROR_CHARS): string {
  if (typeof raw !== 'string') return '';
  const bounded = raw.length > 4096 ? raw.slice(0, 4096) : raw;
  let stripped = '';
  for (let i = 0; i < bounded.length; i += 1) {
    const code = bounded.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      stripped += ' ';
    } else if (code >= 0x20 && code !== 0x7f) {
      stripped += bounded[i];
    }
  }
  const redacted = stripped
    .replace(ORCA_URL_USERINFO_RE, '$1[redacted]@')
    .replace(ORCA_SECRET_LITERAL_RE, '[redacted]')
    .replace(ORCA_SECRET_QUERY_RE, '$1$2[redacted]')
    .replace(ORCA_SECRET_KV_RE, '$1$2$1$3[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  if (redacted.length <= maxLen) return redacted;
  return `${redacted.slice(0, Math.max(1, maxLen - 3)).trimEnd()}...`;
}

const VALID_WORKER_STATES: ReadonlySet<WorkerState> = new Set([
  'idle',
  'running',
  'waiting_approval',
  'completed',
  'failed',
  'cancelled',
]);
const VALID_NODE_STATUSES: ReadonlySet<NodeStatus> = new Set([
  'pending',
  'ready',
  'running',
  'pending_approval',
  'completed',
  'failed',
  'rejected',
  'cancelled',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return err instanceof Error && err.name === 'AbortError';
}

function truncateHead(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... (truncated)`;
}

function truncateTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `... (truncated)\n${text.slice(-maxChars)}`;
}

function safePrettyJson(value: unknown, maxChars: number): string {
  try {
    const formatted = JSON.stringify(value ?? {}, null, 2);
    return truncateHead(formatted, maxChars);
  } catch {
    return '[Unserializable payload]';
  }
}

function normalizeNodeArtifact(raw: unknown): NodeArtifact | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id : '';
  const name = typeof raw.name === 'string' ? raw.name : id;
  if (!id && !name) return null;
  return {
    id,
    node_id: typeof raw.node_id === 'string' ? raw.node_id : '',
    name,
    kind: typeof raw.kind === 'string' ? raw.kind : 'artifact',
    mime_type: typeof raw.mime_type === 'string' ? raw.mime_type : 'application/octet-stream',
    summary: typeof raw.summary === 'string' ? raw.summary : '',
    payload: isRecord(raw.payload) ? raw.payload : {},
    produced_at_ms:
      typeof raw.produced_at_ms === 'number' && Number.isFinite(raw.produced_at_ms)
        ? raw.produced_at_ms
        : 0,
  };
}

function normalizeDagNode(raw: unknown): DagNode | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id.trim()) return null;
  const rawStatus = typeof raw.status === 'string' ? raw.status : '';
  const status: NodeStatus = VALID_NODE_STATUSES.has(rawStatus as NodeStatus)
    ? (rawStatus as NodeStatus)
    : 'pending';
  const rawWorkerState = typeof raw.worker_state === 'string' ? raw.worker_state : '';
  const workerState: WorkerState = VALID_WORKER_STATES.has(rawWorkerState as WorkerState)
    ? (rawWorkerState as WorkerState)
    : 'idle';
  const gate = isRecord(raw.approval_gate)
    ? {
        required: Boolean(raw.approval_gate.required),
        prompt: typeof raw.approval_gate.prompt === 'string' ? raw.approval_gate.prompt : '',
        status:
          raw.approval_gate.status === 'approved' || raw.approval_gate.status === 'rejected'
            ? raw.approval_gate.status
            : ('pending' as ApprovalDecision),
        decided_by:
          typeof raw.approval_gate.decided_by === 'string'
            ? raw.approval_gate.decided_by
            : null,
        decided_at_ms:
          typeof raw.approval_gate.decided_at_ms === 'number' &&
          Number.isFinite(raw.approval_gate.decided_at_ms)
            ? raw.approval_gate.decided_at_ms
            : null,
        note: typeof raw.approval_gate.note === 'string' ? raw.approval_gate.note : null,
      }
    : null;
  const inputArtifacts = Array.isArray(raw.input_artifacts)
    ? raw.input_artifacts
        .map(normalizeNodeArtifact)
        .filter((a): a is NodeArtifact => a !== null)
        .slice(0, MAX_NODE_ARTIFACTS)
    : [];
  const executionTarget: ExecutionTarget | undefined =
    raw.execution_target === 'slurm'
      ? 'slurm'
      : raw.execution_target === 'local'
        ? 'local'
        : undefined;
  return {
    id: raw.id,
    label: typeof raw.label === 'string' && raw.label.trim() ? raw.label : raw.id,
    tool: typeof raw.tool === 'string' ? raw.tool : '',
    role: typeof raw.role === 'string' ? raw.role : '',
    description: typeof raw.description === 'string' ? raw.description : '',
    params: isRecord(raw.params) ? raw.params : {},
    ...(executionTarget ? { execution_target: executionTarget } : {}),
    slurm_spec: isRecord(raw.slurm_spec) ? (raw.slurm_spec as unknown as SlurmJobSpec) : null,
    slurm_job_id: typeof raw.slurm_job_id === 'string' ? raw.slurm_job_id : null,
    slurm_status: typeof raw.slurm_status === 'string' ? raw.slurm_status : null,
    slurm_script_path: typeof raw.slurm_script_path === 'string' ? raw.slurm_script_path : null,
    status,
    worker_state: workerState,
    approval_gate: gate,
    input_artifacts: inputArtifacts,
    output_artifact: normalizeNodeArtifact(raw.output_artifact),
    started_at_ms:
      typeof raw.started_at_ms === 'number' && Number.isFinite(raw.started_at_ms)
        ? raw.started_at_ms
        : null,
    completed_at_ms:
      typeof raw.completed_at_ms === 'number' && Number.isFinite(raw.completed_at_ms)
        ? raw.completed_at_ms
        : null,
    error: typeof raw.error === 'string' ? sanitizeOrcaErrorText(raw.error) : null,
  };
}

function normalizeDagEdge(raw: unknown): DagEdge | null {
  if (!isRecord(raw) || typeof raw.from !== 'string' || typeof raw.to !== 'string') return null;
  return {
    from: raw.from,
    to: raw.to,
    artifact_key: typeof raw.artifact_key === 'string' ? raw.artifact_key : null,
  };
}

function normalizeWorkflowDag(raw: unknown): WorkflowDag | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id.trim()) return null;
  const rawStatus = typeof raw.status === 'string' ? raw.status : '';
  const status: WorkerState = VALID_WORKER_STATES.has(rawStatus as WorkerState)
    ? (rawStatus as WorkerState)
    : 'idle';
  const rawWorkerState = typeof raw.worker_state === 'string' ? raw.worker_state : '';
  const workerState: WorkerState = VALID_WORKER_STATES.has(rawWorkerState as WorkerState)
    ? (rawWorkerState as WorkerState)
    : status;
  const nodes = Array.isArray(raw.nodes)
    ? raw.nodes
        .map(normalizeDagNode)
        .filter((n): n is DagNode => n !== null)
        .slice(0, MAX_DAG_NODES)
    : [];
  const edges = Array.isArray(raw.edges)
    ? raw.edges
        .map(normalizeDagEdge)
        .filter((e): e is DagEdge => e !== null)
        .slice(0, MAX_DAG_EDGES)
    : [];
  const executionLog: ExecutionLogEntry[] = Array.isArray(raw.execution_log)
    ? raw.execution_log
        .filter(isRecord)
        .slice(-MAX_DAG_LOG_ENTRIES)
        .map((entry) => ({
          timestamp_ms:
            typeof entry.timestamp_ms === 'number' && Number.isFinite(entry.timestamp_ms)
              ? entry.timestamp_ms
              : 0,
          node_id: typeof entry.node_id === 'string' ? entry.node_id : null,
          event: typeof entry.event === 'string' ? entry.event : '',
          message: typeof entry.message === 'string' ? entry.message : '',
        }))
    : [];
  const executionMode: ExecutionMode | undefined =
    raw.execution_mode === 'live'
      ? 'live'
      : raw.execution_mode === 'simulated'
        ? 'simulated'
        : undefined;
  return {
    id: raw.id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : raw.id,
    description: typeof raw.description === 'string' ? raw.description : '',
    template_id: typeof raw.template_id === 'string' ? raw.template_id : null,
    ...(executionMode ? { execution_mode: executionMode } : {}),
    status,
    worker_state: workerState,
    nodes,
    edges,
    topological_order: Array.isArray(raw.topological_order)
      ? raw.topological_order.filter((id): id is string => typeof id === 'string')
      : [],
    ready_nodes: Array.isArray(raw.ready_nodes)
      ? raw.ready_nodes.filter((id): id is string => typeof id === 'string')
      : [],
    execution_log: executionLog,
    created_at_ms:
      typeof raw.created_at_ms === 'number' && Number.isFinite(raw.created_at_ms)
        ? raw.created_at_ms
        : 0,
    updated_at_ms:
      typeof raw.updated_at_ms === 'number' && Number.isFinite(raw.updated_at_ms)
        ? raw.updated_at_ms
        : 0,
  };
}

function normalizeDagTemplate(raw: unknown): DagTemplate | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id.trim()) return null;
  const nodes = Array.isArray(raw.nodes)
    ? raw.nodes.filter(isRecord).map((n) => n as unknown as DagTemplateNodeSpec)
    : [];
  const edges = Array.isArray(raw.edges)
    ? raw.edges.map(normalizeDagEdge).filter((e): e is DagEdge => e !== null)
    : [];
  return {
    id: raw.id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : raw.id,
    domain: typeof raw.domain === 'string' ? raw.domain : 'General',
    description: typeof raw.description === 'string' ? raw.description : '',
    execution_mode:
      raw.execution_mode === 'live' || raw.execution_mode === 'simulated'
        ? raw.execution_mode
        : undefined,
    default_execution_mode:
      raw.default_execution_mode === 'live' || raw.default_execution_mode === 'simulated'
        ? raw.default_execution_mode
        : undefined,
    live_compatible: typeof raw.live_compatible === 'boolean' ? raw.live_compatible : undefined,
    nodes,
    edges,
  };
}

function normalizeNodeSlurmStatus(
  raw: unknown,
  fallbackDagId: string,
  fallbackNodeId: string,
): NodeSlurmStatusResponse | null {
  if (!isRecord(raw)) return null;
  const rawNodeStatus = typeof raw.node_status === 'string' ? raw.node_status : '';
  if (!VALID_NODE_STATUSES.has(rawNodeStatus as NodeStatus)) return null;
  if (typeof raw.slurm_status !== 'string' || !raw.slurm_status.trim()) return null;
  const nodeStatus = rawNodeStatus as NodeStatus;
  const rawDagStatus = typeof raw.dag_status === 'string' ? raw.dag_status : '';
  const dagStatus = VALID_WORKER_STATES.has(rawDagStatus as WorkerState)
    ? (rawDagStatus as WorkerState)
    : undefined;
  return {
    dag_id: typeof raw.dag_id === 'string' && raw.dag_id ? raw.dag_id : fallbackDagId,
    node_id: typeof raw.node_id === 'string' && raw.node_id ? raw.node_id : fallbackNodeId,
    ...(dagStatus ? { dag_status: dagStatus } : {}),
    node_status: nodeStatus,
    execution_target: raw.execution_target === 'local' ? 'local' : 'slurm',
    slurm_available: Boolean(raw.slurm_available),
    slurm_status: raw.slurm_status,
    slurm_job_id: typeof raw.slurm_job_id === 'string' ? raw.slurm_job_id : null,
    slurm_spec: isRecord(raw.slurm_spec) ? (raw.slurm_spec as unknown as SlurmJobSpec) : null,
    script_path: typeof raw.script_path === 'string' ? raw.script_path : null,
    script: typeof raw.script === 'string' ? truncateHead(raw.script, MAX_SBATCH_PREVIEW_CHARS) : null,
    queue_job: isRecord(raw.queue_job)
      ? (raw.queue_job as unknown as NodeSlurmStatusResponse['queue_job'])
      : null,
    log_available: Boolean(raw.log_available),
    stdout_path: typeof raw.stdout_path === 'string' ? raw.stdout_path : null,
    stderr_path: typeof raw.stderr_path === 'string' ? raw.stderr_path : null,
    stdout_tail:
      typeof raw.stdout_tail === 'string'
        ? truncateTail(raw.stdout_tail, MAX_SLURM_LOG_CHARS)
        : '',
    stderr_tail:
      typeof raw.stderr_tail === 'string'
        ? truncateTail(raw.stderr_tail, MAX_SLURM_LOG_CHARS)
        : '',
    warnings: Array.isArray(raw.warnings)
      ? raw.warnings
          .filter((w): w is string => typeof w === 'string')
          .slice(0, MAX_SLURM_WARNINGS)
      : [],
  };
}

export interface AstroOrcaPanelOptions {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  onNotify?: (title: string, subtitle?: string) => void;
  onDagCountChange?: (count: number) => void;
  floatingWindowManager?: FloatingWindowManager;
  onBeforeFloat?: () => void;
  onFloatChange?: (floated: boolean) => void;
  onViewInWorkers?: (target: DagNodeHandoffTarget) => void;
  onOpenSlurmTab?: (target: DagNodeHandoffTarget) => void;
}

export class AstroOrcaPanel {
  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;
  private readonly onNotify?: (title: string, subtitle?: string) => void;
  private readonly onDagCountChange?: (count: number) => void;
  private readonly windowManager: FloatingWindowManager;
  private readonly onBeforeFloat?: () => void;
  private readonly onFloatChange?: (floated: boolean) => void;
  private readonly onViewInWorkers?: (target: DagNodeHandoffTarget) => void;
  private readonly onOpenSlurmTab?: (target: DagNodeHandoffTarget) => void;

  private containerEl: HTMLElement | null = null;
  private floatingHostEl: HTMLElement | null = null;
  private floatingHandle: FloatingWindowHandle | null = null;
  private templates: DagTemplate[] = [];
  private dags: WorkflowDag[] = [];
  private selectedTemplateId = '';
  private selectedExecutionMode: ExecutionMode = 'simulated';
  private activeDagId: string | null = null;
  private selectedNodeId: string | null = null;
  private drawerOpen = true;
  private pendingFocusNodeId: string | null = null;
  private renderedNodeEls = new Map<string, HTMLElement>();
  private busy = false;
  private runningDagId: string | null = null;
  private cancelling = false;
  private errorMessage = '';
  private loadedOnce = false;
  private activeAbort: AbortController | null = null;
  private activeKind: 'refresh' | 'mutation' | null = null;
  private requestSeq = 0;
  private nodeSlurmStatus = new Map<string, NodeSlurmStatusResponse>();
  private loadingSlurmStatus = false;
  private gateNotes = new Map<string, string>();
  private slurmStatusAbort: AbortController | null = null;
  private slurmPollTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor(options: AstroOrcaPanelOptions = {}) {
    this.apiBase = (options.apiBase ?? '').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.onNotify = options.onNotify;
    this.onDagCountChange = options.onDagCountChange;
    this.windowManager = options.floatingWindowManager ?? defaultFloatingWindowManager;
    this.onBeforeFloat = options.onBeforeFloat;
    this.onFloatChange = options.onFloatChange;
    this.onViewInWorkers = options.onViewInWorkers;
    this.onOpenSlurmTab = options.onOpenSlurmTab;
  }

  private apiUrl(path: string): string {
    return `${this.apiBase}${path}`;
  }

  getDagCount(): number {
    return this.dags.length;
  }

  getDags(): WorkflowDag[] {
    return this.dags;
  }

  getTemplates(): DagTemplate[] {
    return this.templates;
  }

  getNodeSlurmStatus(dagId: string, nodeId: string): NodeSlurmStatusResponse | null {
    return this.nodeSlurmStatus.get(`${dagId}:${nodeId}`) ?? null;
  }

  private async fetchJson<T>(
    path: string,
    init: RequestInit | undefined,
    signal: AbortSignal,
  ): Promise<T> {
    const res = await this.fetchImpl(this.apiUrl(path), { ...init, signal });
    let parsed: unknown = null;
    let invalidJson = false;
    let textFallbackError = '';
    if (typeof res.text === 'function') {
      const text = await res.text();
      if (text.trim()) {
        try {
          parsed = JSON.parse(text);
        } catch {
          invalidJson = true;
          textFallbackError = text.trim().slice(0, 240);
        }
      } else {
        invalidJson = true;
      }
    } else if (typeof res.json === 'function') {
      try {
        parsed = await res.json();
      } catch {
        invalidJson = true;
      }
    }
    if (!res.ok) {
      const detailRaw =
        isRecord(parsed) && typeof parsed.error === 'string' && parsed.error.trim()
          ? parsed.error.trim()
          : textFallbackError;
      const detail = detailRaw ? sanitizeOrcaErrorText(detailRaw) : '';
      const msg = detail
        ? detail.includes(`HTTP ${res.status}`)
          ? detail
          : `HTTP ${res.status}: ${detail}`
        : `Request failed with HTTP ${res.status}.`;
      throw new Error(msg);
    }
    if (invalidJson || !isRecord(parsed)) {
      throw new Error('Received invalid JSON payload.');
    }
    return parsed as T;
  }

  async refreshNodeSlurmStatus(
    dagId: string,
    nodeId: string,
  ): Promise<NodeSlurmStatusResponse | null> {
    if (this.destroyed) return null;
    this.slurmStatusAbort?.abort();
    const ctrl = new AbortController();
    this.slurmStatusAbort = ctrl;
    this.loadingSlurmStatus = true;
    this.render();
    let shouldRefreshDag = false;
    try {
      const rawData = await this.fetchJson<unknown>(
        `/api/orchestrator/dags/${encodeURIComponent(dagId)}/nodes/${encodeURIComponent(nodeId)}/slurm-status`,
        undefined,
        ctrl.signal,
      );
      if (ctrl.signal.aborted || this.destroyed || this.slurmStatusAbort !== ctrl) return null;
      const data = normalizeNodeSlurmStatus(rawData, dagId, nodeId);
      if (!data) {
        this.errorMessage = 'Received invalid Slurm status payload.';
        return null;
      }
      this.nodeSlurmStatus.set(`${dagId}:${nodeId}`, data);

      const localDag = this.dags.find((d) => d.id === dagId) ?? null;
      const localNode = localDag?.nodes.find((n) => n.id === nodeId) ?? null;
      if (localNode) {
        if (data.slurm_status) {
          localNode.slurm_status = data.slurm_status;
        }
        if (data.slurm_job_id !== undefined) {
          localNode.slurm_job_id = data.slurm_job_id;
        }
        const isTerminal =
          data.node_status === 'completed' ||
          data.node_status === 'failed' ||
          data.node_status === 'cancelled' ||
          data.node_status === 'rejected';
        if (
          localNode.status !== data.node_status ||
          (data.dag_status && localDag && localDag.status !== data.dag_status) ||
          (isTerminal && localNode.status === 'running')
        ) {
          shouldRefreshDag = true;
        }
      }
      return data;
    } catch (err) {
      if (isAbortError(err, ctrl.signal) || this.destroyed || this.slurmStatusAbort !== ctrl) {
        return null;
      }
      this.errorMessage = sanitizeOrcaErrorText(
        err instanceof Error ? err.message : 'Unable to query node Slurm status.',
      );
      return null;
    } finally {
      if (this.slurmStatusAbort === ctrl) {
        this.slurmStatusAbort = null;
        this.loadingSlurmStatus = false;
        if (!ctrl.signal.aborted && !this.destroyed) {
          this.render();
          if (shouldRefreshDag) {
            void this.refresh();
          }
        }
      }
    }
  }

  private clearSlurmPollTimer(): void {
    if (this.slurmPollTimer !== null) {
      clearTimeout(this.slurmPollTimer);
      this.slurmPollTimer = null;
    }
  }

  private syncSlurmPolling(): void {
    this.clearSlurmPollTimer();
    if (this.destroyed || this.loadingSlurmStatus) return;
    if (this.containerEl === null && !this.isFloated()) return;
    const active = this.getActiveDag();
    if (!active) return;
    const runningSlurmNode = active.nodes.find(
      (n) => isSlurmTargetedNode(n) && n.status === 'running',
    );
    if (!runningSlurmNode) return;
    const dagId = active.id;
    const nodeId = runningSlurmNode.id;
    this.slurmPollTimer = setTimeout(() => {
      this.slurmPollTimer = null;
      if (!this.destroyed && (this.containerEl !== null || this.isFloated())) {
        void this.refreshNodeSlurmStatus(dagId, nodeId);
      }
    }, 4000);
  }

  isFloated(): boolean {
    return this.floatingHandle !== null && this.floatingHostEl !== null;
  }

  getSelectedNodeId(): string | null {
    return this.selectedNodeId;
  }

  isDrawerOpen(): boolean {
    return this.drawerOpen;
  }

  mount(container: HTMLElement): void {
    if (this.destroyed) return;
    this.containerEl = container;
    this.render();
    if (!this.loadedOnce) {
      void this.refresh();
    }
  }

  detachContainer(): void {
    this.containerEl = null;
    if (!this.isFloated()) {
      this.clearSlurmPollTimer();
    }
  }

  unmount(): void {
    if (this.isFloated()) {
      this.containerEl = null;
      return;
    }
    this.clearSlurmPollTimer();
    this.requestSeq += 1;
    this.activeAbort?.abort();
    this.activeAbort = null;
    this.activeKind = null;
    this.slurmStatusAbort?.abort();
    this.slurmStatusAbort = null;
    this.busy = false;
    this.runningDagId = null;
    this.cancelling = false;
    this.loadingSlurmStatus = false;
    this.renderedNodeEls.clear();
    this.containerEl = null;
  }

  isMountedIn(container: HTMLElement): boolean {
    return (
      !this.destroyed &&
      this.containerEl === container &&
      (container.querySelector('[data-astro-orca-panel]') !== null ||
        container.querySelector('[data-orca-floated-placeholder]') !== null)
    );
  }

  destroy(): void {
    this.destroyed = true;
    this.clearSlurmPollTimer();
    this.requestSeq += 1;
    this.activeAbort?.abort();
    this.activeAbort = null;
    this.activeKind = null;
    this.slurmStatusAbort?.abort();
    this.slurmStatusAbort = null;
    this.busy = false;
    this.runningDagId = null;
    this.cancelling = false;
    this.loadingSlurmStatus = false;
    this.renderedNodeEls.clear();
    this.containerEl = null;
    this.dockStudio();
  }

  /**
   * Float the interactive Visual Science DAG Studio inside a `FloatingWindowManager`
   * window so users can position it right next to the 3D Render Studio.
   */
  floatStudio(): FloatingWindowHandle | null {
    if (this.destroyed) return null;
    this.onBeforeFloat?.();
    if (this.floatingHandle) {
      this.floatingHandle.restore();
      this.floatingHandle.focus();
      return this.floatingHandle;
    }

    const host = document.createElement('div');
    host.className = 'astro-orca-floating-host';
    host.setAttribute('data-orca-floating-host', '');
    this.floatingHostEl = host;

    let handle: FloatingWindowHandle;
    try {
      handle = this.windowManager.openWindow({
        id: FLOATING_DAG_WINDOW_ID,
        title: 'Visual Science DAG',
        badge: 'Astro-Orca',
        content: host,
        width: 920,
        height: 640,
        minWidth: 520,
        minHeight: 380,
        onClose: () => {
          if (this.floatingHandle === null && this.floatingHostEl === null) return;
          this.floatingHandle = null;
          this.floatingHostEl = null;
          if (!this.containerEl) {
            this.clearSlurmPollTimer();
            this.slurmStatusAbort?.abort();
            this.slurmStatusAbort = null;
            this.loadingSlurmStatus = false;
          }
          this.onFloatChange?.(false);
          this.render();
        },
      });
    } catch (err) {
      this.floatingHostEl = null;
      throw err;
    }

    this.floatingHandle = handle;
    this.onFloatChange?.(true);
    this.onNotify?.(
      'DAG Studio Floated',
      'Drag or snap alongside the 3D Render Studio',
    );
    this.render();
    return handle;
  }

  /**
   * Dock the Visual Science DAG Studio back from its floating window.
   */
  dockStudio(): void {
    const handle = this.floatingHandle;
    if (!handle) return;
    const closed = handle.close();
    if (!closed && (this.floatingHandle !== null || this.floatingHostEl !== null)) {
      this.floatingHandle = null;
      this.floatingHostEl = null;
      this.onFloatChange?.(false);
      this.render();
    }
  }

  async refresh(): Promise<void> {
    if (this.destroyed || this.activeKind === 'mutation') return;
    this.activeAbort?.abort();
    const ctrl = new AbortController();
    const seq = ++this.requestSeq;
    this.activeAbort = ctrl;
    this.activeKind = 'refresh';
    this.busy = true;
    this.errorMessage = '';
    this.render();
    try {
      const [tplRes, dagRes] = await Promise.all([
        this.fetchJson<{ templates?: DagTemplate[] }>('/api/orchestrator/templates', undefined, ctrl.signal)
          .then((data) => ({ ok: true as const, data }))
          .catch((err: unknown) => ({ ok: false as const, err })),
        this.fetchJson<{ dags?: WorkflowDag[] }>('/api/orchestrator/dags', undefined, ctrl.signal)
          .then((data) => ({ ok: true as const, data }))
          .catch((err: unknown) => ({ ok: false as const, err })),
      ]);
      if (seq !== this.requestSeq || ctrl.signal.aborted || this.destroyed) return;

      const errors: string[] = [];
      let tplOk = false;
      let dagOk = false;

      if (tplRes.ok) {
        if (!isRecord(tplRes.data) || !Array.isArray(tplRes.data.templates)) {
          errors.push('Failed to load starter templates: unexpected response payload.');
        } else {
          this.templates = tplRes.data.templates
            .map(normalizeDagTemplate)
            .filter((t): t is DagTemplate => t !== null)
            .slice(0, MAX_DAG_TEMPLATES);
          if (!this.selectedTemplateId && this.templates.length > 0) {
            this.selectedTemplateId = this.templates[0].id;
          }
          tplOk = true;
        }
      } else {
        errors.push(
          tplRes.err instanceof Error
            ? `Failed to load starter templates: ${sanitizeOrcaErrorText(tplRes.err.message)}`
            : 'Failed to load starter templates.',
        );
      }

      if (dagRes.ok) {
        if (!isRecord(dagRes.data) || !Array.isArray(dagRes.data.dags)) {
          errors.push('Failed to load workflow DAGs: unexpected response payload.');
        } else {
          this.dags = dagRes.data.dags
            .map(normalizeWorkflowDag)
            .filter((d): d is WorkflowDag => d !== null)
            .slice(0, MAX_DAGS_LIST);
          const liveDagIds = new Set(this.dags.map((d) => d.id));
          for (const key of Array.from(this.nodeSlurmStatus.keys())) {
            const sep = key.indexOf(':');
            const keyDagId = sep >= 0 ? key.slice(0, sep) : key;
            if (!liveDagIds.has(keyDagId)) {
              this.nodeSlurmStatus.delete(key);
            }
          }
          for (const key of Array.from(this.gateNotes.keys())) {
            const sep = key.indexOf(':');
            const keyDagId = sep >= 0 ? key.slice(0, sep) : key;
            if (!liveDagIds.has(keyDagId)) {
              this.gateNotes.delete(key);
            }
          }
          this.onDagCountChange?.(this.dags.length);
          if (this.activeDagId && !this.dags.some((d) => d.id === this.activeDagId)) {
            this.activeDagId = this.dags[0]?.id ?? null;
          } else if (!this.activeDagId && this.dags.length > 0) {
            this.activeDagId = this.dags[0].id;
          }
          const active = this.getActiveDag();
          if (active && (!this.selectedNodeId || !active.nodes.some((n) => n.id === this.selectedNodeId))) {
            const pending = active.nodes.find((n) => n.status === 'pending_approval');
            this.selectedNodeId = pending?.id ?? active.nodes[0]?.id ?? null;
          }
          dagOk = true;
        }
      } else {
        errors.push(
          dagRes.err instanceof Error
            ? `Failed to load workflow DAGs: ${sanitizeOrcaErrorText(dagRes.err.message)}`
            : 'Failed to load workflow DAGs.',
        );
      }

      this.errorMessage = errors.join(' ');
      if (tplOk && dagOk) {
        this.loadedOnce = true;
      }
    } catch (err) {
      if (seq !== this.requestSeq || ctrl.signal.aborted || this.destroyed) return;
      this.errorMessage = sanitizeOrcaErrorText(
        err instanceof Error ? err.message : 'Unable to reach Astro-Orca orchestrator API.',
      );
    } finally {
      if (seq === this.requestSeq && !ctrl.signal.aborted && !this.destroyed) {
        this.busy = false;
        this.activeKind = null;
        this.activeAbort = null;
        this.render();
      }
    }
  }

  private getActiveDag(): WorkflowDag | null {
    if (!this.activeDagId) return this.dags[0] ?? null;
    return this.dags.find((d) => d.id === this.activeDagId) ?? this.dags[0] ?? null;
  }

  private upsertDag(dag: WorkflowDag, preferredNodeId?: string | null): void {
    const idx = this.dags.findIndex((d) => d.id === dag.id);
    if (idx >= 0) {
      this.dags[idx] = dag;
    } else {
      this.dags.unshift(dag);
      if (this.dags.length > MAX_DAGS_LIST) {
        this.dags = this.dags.slice(0, MAX_DAGS_LIST);
      }
    }
    this.activeDagId = dag.id;
    if (preferredNodeId && dag.nodes.some((n) => n.id === preferredNodeId)) {
      this.selectedNodeId = preferredNodeId;
    } else if (!this.selectedNodeId || !dag.nodes.some((n) => n.id === this.selectedNodeId)) {
      const pending = dag.nodes.find((n) => n.status === 'pending_approval');
      this.selectedNodeId = pending?.id ?? dag.nodes[0]?.id ?? null;
    }
    this.onDagCountChange?.(this.dags.length);
  }

  async instantiateTemplate(templateId: string, executionMode?: ExecutionMode): Promise<void> {
    if (!templateId || this.busy || this.destroyed) return;
    const tpl = this.templates.find((t) => t.id === templateId);
    const requestedMode = executionMode ?? this.selectedExecutionMode;
    const resolvedMode: ExecutionMode =
      requestedMode === 'live' && isDagLiveCompatible(tpl) ? 'live' : 'simulated';
    this.activeAbort?.abort();
    const ctrl = new AbortController();
    const seq = ++this.requestSeq;
    this.activeAbort = ctrl;
    this.activeKind = 'mutation';
    this.busy = true;
    this.errorMessage = '';
    this.render();
    try {
      const body = await this.fetchJson<{ dag?: WorkflowDag }>(
        '/api/orchestrator/dags',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ template_id: templateId, execution_mode: resolvedMode }),
        },
        ctrl.signal,
      );
      if (seq !== this.requestSeq || ctrl.signal.aborted || this.destroyed) return;
      const dag = normalizeWorkflowDag(body.dag);
      if (!dag) {
        this.errorMessage = 'Failed to create DAG (missing dag payload).';
      } else {
        this.upsertDag(dag);
        this.drawerOpen = true;
        this.onNotify?.('Workflow DAG Created', dag.name);
      }
    } catch (err) {
      if (seq !== this.requestSeq || ctrl.signal.aborted || this.destroyed) return;
      this.errorMessage = sanitizeOrcaErrorText(
        err instanceof Error ? err.message : 'Unable to create workflow DAG.',
      );
    } finally {
      if (seq === this.requestSeq && !ctrl.signal.aborted && !this.destroyed) {
        this.busy = false;
        this.activeKind = null;
        this.activeAbort = null;
        this.render();
      }
    }
  }

  /**
   * 1-click Replay / Fork from Node: creates a new runnable DAG containing the
   * selected node and all downstream dependent nodes.
   */
  async forkFromNode(dagId: string, nodeId: string): Promise<void> {
    if (this.busy || this.destroyed) return;
    const sourceDag = this.dags.find((d) => d.id === dagId) ?? this.getActiveDag();
    if (!sourceDag) return;
    const payload = buildForkSubgraphRequest(sourceDag, nodeId);
    if (!payload) {
      this.errorMessage = `Unable to fork from unknown node '${nodeId}'.`;
      this.render();
      return;
    }

    this.activeAbort?.abort();
    const ctrl = new AbortController();
    const seq = ++this.requestSeq;
    this.activeAbort = ctrl;
    this.activeKind = 'mutation';
    this.busy = true;
    this.errorMessage = '';
    this.render();
    try {
      const body = await this.fetchJson<{ dag?: WorkflowDag }>(
        '/api/orchestrator/dags',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        ctrl.signal,
      );
      if (seq !== this.requestSeq || ctrl.signal.aborted || this.destroyed) return;
      const dag = normalizeWorkflowDag(body.dag);
      if (!dag) {
        this.errorMessage = 'Failed to fork DAG from node (missing dag payload).';
      } else {
        this.upsertDag(dag, nodeId);
        this.drawerOpen = true;
        this.onNotify?.('DAG Forked from Node', dag.name);
      }
    } catch (err) {
      if (seq !== this.requestSeq || ctrl.signal.aborted || this.destroyed) return;
      this.errorMessage = sanitizeOrcaErrorText(
        err instanceof Error ? err.message : 'Unable to fork workflow DAG.',
      );
    } finally {
      if (seq === this.requestSeq && !ctrl.signal.aborted && !this.destroyed) {
        this.busy = false;
        this.activeKind = null;
        this.activeAbort = null;
        this.render();
      }
    }
  }

  async toggleActiveDagExecutionMode(dag: WorkflowDag): Promise<void> {
    if (this.busy || this.destroyed) return;
    const currentMode = getDagExecutionMode(dag);
    const targetMode: ExecutionMode = currentMode === 'live' ? 'simulated' : 'live';
    if (targetMode === 'live' && !isDagLiveCompatible(dag)) {
      this.errorMessage =
        'This DAG includes tools without live local executors and must run in Simulated mode (or target Slurm HPC).';
      this.render();
      return;
    }
    const basePayload = buildForkSubgraphRequest(dag, dag.nodes[0]?.id ?? '');
    if (!basePayload) return;
    basePayload.name = `${dag.name.replace(/\s*\((?:Live|Simulated)\)$/i, '')} (${targetMode === 'live' ? 'Live' : 'Simulated'})`;
    basePayload.execution_mode = targetMode;

    this.activeAbort?.abort();
    const ctrl = new AbortController();
    const seq = ++this.requestSeq;
    this.activeAbort = ctrl;
    this.activeKind = 'mutation';
    this.busy = true;
    this.errorMessage = '';
    this.render();
    try {
      const body = await this.fetchJson<{ dag?: WorkflowDag }>(
        '/api/orchestrator/dags',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(basePayload),
        },
        ctrl.signal,
      );
      if (seq !== this.requestSeq || ctrl.signal.aborted || this.destroyed) return;
      const nextDag = normalizeWorkflowDag(body.dag);
      if (!nextDag) {
        this.errorMessage = 'Failed to clone DAG in requested execution mode.';
      } else {
        this.upsertDag(nextDag);
        this.onNotify?.(
          `DAG Switched to ${targetMode === 'live' ? 'Live' : 'Simulated'}`,
          nextDag.name,
        );
      }
    } catch (err) {
      if (seq !== this.requestSeq || ctrl.signal.aborted || this.destroyed) return;
      this.errorMessage = sanitizeOrcaErrorText(
        err instanceof Error ? err.message : 'Unable to switch execution mode.',
      );
    } finally {
      if (seq === this.requestSeq && !ctrl.signal.aborted && !this.destroyed) {
        this.busy = false;
        this.activeKind = null;
        this.activeAbort = null;
        this.render();
      }
    }
  }

  async runActiveDag(): Promise<void> {
    const dag = this.getActiveDag();
    if (!dag || this.busy || this.destroyed) return;
    this.activeAbort?.abort();
    const ctrl = new AbortController();
    const seq = ++this.requestSeq;
    this.activeAbort = ctrl;
    this.activeKind = 'mutation';
    this.runningDagId = dag.id;
    this.busy = true;
    this.errorMessage = '';
    this.render();
    try {
      const body = await this.fetchJson<{ dag?: WorkflowDag }>(
        `/api/orchestrator/dags/${encodeURIComponent(dag.id)}/run`,
        { method: 'POST' },
        ctrl.signal,
      );
      if (seq !== this.requestSeq || ctrl.signal.aborted || this.destroyed) return;
      const nextDag = normalizeWorkflowDag(body.dag);
      if (!nextDag) {
        this.errorMessage = 'Failed to run DAG (missing dag payload).';
      } else {
        const firstPending =
          nextDag.status === 'waiting_approval'
            ? nextDag.nodes.find((n) => n.status === 'pending_approval')?.id ?? null
            : null;
        this.upsertDag(nextDag, firstPending);
        const pendingCount = countPendingApprovals(nextDag);
        if (pendingCount > 0) {
          this.drawerOpen = true;
          this.onNotify?.(
            'Approval Gate Reached',
            `${nextDag.name} paused for human review`,
          );
        } else {
          this.onNotify?.('Workflow DAG Updated', formatWorkerStateLabel(nextDag.status));
        }
      }
    } catch (err) {
      if (seq !== this.requestSeq || ctrl.signal.aborted || this.destroyed) return;
      this.errorMessage = sanitizeOrcaErrorText(
        err instanceof Error ? err.message : 'Unable to run workflow DAG.',
      );
    } finally {
      if (seq === this.requestSeq && !ctrl.signal.aborted && !this.destroyed) {
        this.runningDagId = null;
        this.busy = false;
        this.activeKind = null;
        this.activeAbort = null;
        this.render();
      }
    }
  }

  async decideApproval(
    dagId: string,
    nodeId: string,
    approved: boolean,
    note?: string,
  ): Promise<void> {
    if (this.busy || this.destroyed) return;
    this.activeAbort?.abort();
    const ctrl = new AbortController();
    const seq = ++this.requestSeq;
    this.activeAbort = ctrl;
    this.activeKind = 'mutation';
    this.busy = true;
    this.errorMessage = '';
    this.render();
    const resolvedNote = (note ?? this.gateNotes.get(`${dagId}:${nodeId}`) ?? '').trim();
    try {
      const body = await this.fetchJson<{ dag?: WorkflowDag }>(
        `/api/orchestrator/dags/${encodeURIComponent(dagId)}/nodes/${encodeURIComponent(nodeId)}/approve`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            approved,
            note: resolvedNote || undefined,
            auto_resume: true,
            decided_by: 'astronomer',
          }),
        },
        ctrl.signal,
      );
      if (seq !== this.requestSeq || ctrl.signal.aborted || this.destroyed) return;
      const nextDag = normalizeWorkflowDag(body.dag);
      if (!nextDag) {
        this.errorMessage = 'Approval decision failed (missing dag payload).';
      } else {
        this.gateNotes.delete(`${dagId}:${nodeId}`);
        this.upsertDag(nextDag, nodeId);
        this.onNotify?.(
          approved ? 'Gate Approved' : 'Gate Rejected',
          `${nodeId} (${formatWorkerStateLabel(nextDag.status)})`,
        );
      }
    } catch (err) {
      if (seq !== this.requestSeq || ctrl.signal.aborted || this.destroyed) return;
      this.errorMessage = sanitizeOrcaErrorText(
        err instanceof Error ? err.message : 'Unable to submit approval decision.',
      );
    } finally {
      if (seq === this.requestSeq && !ctrl.signal.aborted && !this.destroyed) {
        this.busy = false;
        this.activeKind = null;
        this.activeAbort = null;
        this.render();
      }
    }
  }

  async retryNode(
    dagId: string,
    nodeId: string,
    params?: Record<string, unknown>,
  ): Promise<void> {
    if (this.busy || this.destroyed) return;
    this.activeAbort?.abort();
    const ctrl = new AbortController();
    const seq = ++this.requestSeq;
    this.activeAbort = ctrl;
    this.activeKind = 'mutation';
    this.busy = true;
    this.errorMessage = '';
    this.render();
    try {
      const body = await this.fetchJson<{ dag?: WorkflowDag }>(
        `/api/orchestrator/dags/${encodeURIComponent(dagId)}/nodes/${encodeURIComponent(nodeId)}/retry`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            params,
            auto_resume: true,
          }),
        },
        ctrl.signal,
      );
      if (seq !== this.requestSeq || ctrl.signal.aborted || this.destroyed) return;
      const nextDag = normalizeWorkflowDag(body.dag);
      if (!nextDag) {
        this.errorMessage = 'Node retry failed (missing dag payload).';
      } else {
        this.upsertDag(nextDag, nodeId);
        this.onNotify?.('Node Retried', `${nodeId} (${formatWorkerStateLabel(nextDag.status)})`);
      }
    } catch (err) {
      if (seq !== this.requestSeq || ctrl.signal.aborted || this.destroyed) return;
      this.errorMessage = sanitizeOrcaErrorText(
        err instanceof Error ? err.message : 'Unable to retry node.',
      );
    } finally {
      if (seq === this.requestSeq && !ctrl.signal.aborted && !this.destroyed) {
        this.busy = false;
        this.activeKind = null;
        this.activeAbort = null;
        this.render();
      }
    }
  }

  async cancelActiveDag(): Promise<void> {
    const dag = this.getActiveDag();
    if (!dag || this.destroyed || this.cancelling) return;
    this.activeAbort?.abort();
    const ctrl = new AbortController();
    const seq = ++this.requestSeq;
    this.activeAbort = ctrl;
    this.activeKind = 'mutation';
    this.runningDagId = null;
    this.cancelling = true;
    this.busy = true;
    this.errorMessage = '';
    this.render();
    try {
      const body = await this.fetchJson<{ dag?: WorkflowDag }>(
        `/api/orchestrator/dags/${encodeURIComponent(dag.id)}/cancel`,
        { method: 'POST' },
        ctrl.signal,
      );
      if (seq !== this.requestSeq || ctrl.signal.aborted || this.destroyed) return;
      const nextDag = normalizeWorkflowDag(body.dag);
      if (!nextDag) {
        this.errorMessage = 'Cancel failed (missing dag payload).';
      } else {
        this.upsertDag(nextDag);
        this.onNotify?.('Workflow DAG Cancelled', nextDag.name);
      }
    } catch (err) {
      if (seq !== this.requestSeq || ctrl.signal.aborted || this.destroyed) return;
      this.errorMessage = sanitizeOrcaErrorText(
        err instanceof Error ? err.message : 'Unable to cancel workflow DAG.',
      );
    } finally {
      if (seq === this.requestSeq && !ctrl.signal.aborted && !this.destroyed) {
        this.cancelling = false;
        this.busy = false;
        this.activeKind = null;
        this.activeAbort = null;
        this.render();
      }
    }
  }

  private captureFocusSelector(
    container: HTMLElement,
  ): { selector: string; selectionStart: number | null; selectionEnd: number | null } | null {
    if (typeof document === 'undefined') return null;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || typeof container.contains !== 'function' || !container.contains(active)) {
      return null;
    }
    const esc = (v: string) =>
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(v)
        : v.replace(/["\\]/g, '\\$&');
    let selector: string | null = null;
    const nodeSelect = active.getAttribute('data-orca-node-select');
    const nodeId = active.getAttribute('data-orca-node-id');
    const bannerNote = active.getAttribute('data-orca-banner-note');
    const inspectorNote = active.getAttribute('data-orca-inspector-note');
    const bannerApprove = active.getAttribute('data-orca-banner-approve');
    const bannerReject = active.getAttribute('data-orca-banner-reject');
    const bannerInspect = active.getAttribute('data-orca-banner-inspect');
    const inspectorApprove = active.getAttribute('data-orca-inspector-approve');
    const inspectorReject = active.getAttribute('data-orca-inspector-reject');
    const forkNode = active.getAttribute('data-orca-fork-node');
    const retryNode = active.getAttribute('data-orca-retry-node');
    const refreshSlurm = active.getAttribute('data-orca-refresh-slurm-status');
    if (nodeSelect) selector = `[data-orca-node-select="${esc(nodeSelect)}"]`;
    else if (nodeId) selector = `[data-orca-node-select="${esc(nodeId)}"]`;
    else if (bannerNote) selector = `[data-orca-banner-note="${esc(bannerNote)}"]`;
    else if (inspectorNote) selector = `[data-orca-inspector-note="${esc(inspectorNote)}"]`;
    else if (bannerApprove) selector = `[data-orca-banner-approve="${esc(bannerApprove)}"]`;
    else if (bannerReject) selector = `[data-orca-banner-reject="${esc(bannerReject)}"]`;
    else if (bannerInspect) selector = `[data-orca-banner-inspect="${esc(bannerInspect)}"]`;
    else if (inspectorApprove) selector = `[data-orca-inspector-approve="${esc(inspectorApprove)}"]`;
    else if (inspectorReject) selector = `[data-orca-inspector-reject="${esc(inspectorReject)}"]`;
    else if (forkNode) selector = `[data-orca-fork-node="${esc(forkNode)}"]`;
    else if (retryNode) selector = `[data-orca-retry-node="${esc(retryNode)}"]`;
    else if (refreshSlurm) selector = `[data-orca-refresh-slurm-status="${esc(refreshSlurm)}"]`;
    else if (active.hasAttribute('data-orca-template-select')) selector = '[data-orca-template-select]';
    else if (active.hasAttribute('data-orca-execution-mode')) selector = '[data-orca-execution-mode]';
    else if (active.hasAttribute('data-orca-dag-select')) selector = '[data-orca-dag-select]';
    else if (active.hasAttribute('data-orca-toggle-mode')) selector = '[data-orca-toggle-mode]';
    else if (active.hasAttribute('data-orca-toggle-drawer')) selector = '[data-orca-toggle-drawer]';
    else if (active.hasAttribute('data-orca-close-drawer')) selector = '[data-orca-close-drawer]';
    else if (active.hasAttribute('data-orca-float-studio')) selector = '[data-orca-float-studio]';
    else if (active.hasAttribute('data-orca-dock-studio')) selector = '[data-orca-dock-studio]';
    else if (active.hasAttribute('data-orca-refresh')) selector = '[data-orca-refresh]';
    else if (active.hasAttribute('data-orca-instantiate')) selector = '[data-orca-instantiate]';
    else if (active.hasAttribute('data-orca-run')) selector = '[data-orca-run]';
    else if (active.hasAttribute('data-orca-cancel')) selector = '[data-orca-cancel]';
    if (!selector) return null;
    const isTextInput =
      typeof HTMLInputElement !== 'undefined' &&
      active instanceof HTMLInputElement &&
      active.type === 'text';
    return {
      selector,
      selectionStart: isTextInput ? active.selectionStart : null,
      selectionEnd: isTextInput ? active.selectionEnd : null,
    };
  }

  render(): void {
    if (this.destroyed) return;
    const isFloated = this.isFloated();

    if (isFloated && this.floatingHostEl) {
      this.renderStudioInto(this.floatingHostEl, true);
      if (this.containerEl) {
        this.renderDockedPlaceholder(this.containerEl);
      }
      this.syncSlurmPolling();
      return;
    }

    if (!this.containerEl) return;
    this.renderStudioInto(this.containerEl, false);
    this.syncSlurmPolling();
  }

  private renderDockedPlaceholder(target: HTMLElement): void {
    target.innerHTML = '';
    const card = document.createElement('section');
    card.className = 'agent-ws-card astro-orca-floated-placeholder';
    card.setAttribute('data-orca-floated-placeholder', '');
    card.setAttribute('aria-label', 'Floating DAG Studio Status');

    const title = document.createElement('h4');
    title.textContent = 'Visual Science DAG Studio is Floating';

    const desc = document.createElement('p');
    desc.className = 'astro-orca-muted';
    desc.textContent =
      'The interactive DAG canvas and node inspector are active in a floating window alongside the 3D Render Studio.';

    const actions = document.createElement('div');
    actions.className = 'agent-ws-card-actions';

    const focusBtn = document.createElement('button');
    focusBtn.type = 'button';
    focusBtn.className = 'agent-ws-btn is-primary';
    focusBtn.textContent = 'Focus Floating Window';
    focusBtn.setAttribute('data-orca-focus-float', '');
    focusBtn.setAttribute(
      'data-tooltip',
      'Bring the floating Visual Science DAG Studio window to the front',
    );
    focusBtn.addEventListener('click', () => {
      this.onBeforeFloat?.();
      this.floatingHandle?.restore();
      this.floatingHandle?.focus();
    });

    const dockBtn = document.createElement('button');
    dockBtn.type = 'button';
    dockBtn.className = 'agent-ws-btn';
    dockBtn.textContent = 'Dock Back Here';
    dockBtn.setAttribute('data-orca-dock-studio', '');
    dockBtn.setAttribute(
      'data-tooltip',
      'Close the floating window and dock the DAG Studio back into this tab',
    );
    dockBtn.addEventListener('click', () => {
      this.dockStudio();
    });

    actions.append(focusBtn, dockBtn);
    card.append(title, desc, actions);
    target.append(card);
  }

  private renderStudioInto(target: HTMLElement, floatedMode: boolean): void {
    const focusState = this.captureFocusSelector(target);
    target.innerHTML = '';
    this.renderedNodeEls.clear();

    const root = document.createElement('div');
    root.className = floatedMode
      ? 'astro-orca-panel is-floated'
      : 'astro-orca-panel';
    root.setAttribute('data-astro-orca-panel', '');
    if (floatedMode) {
      root.setAttribute('data-orca-floated', 'true');
    }

    if (this.errorMessage) {
      const err = document.createElement('div');
      err.className = 'agent-ws-status is-error';
      err.setAttribute('role', 'alert');
      err.textContent = this.errorMessage;
      root.append(err);
    }

    root.append(this.buildTemplatePickerCard(floatedMode));

    const activeDag = this.getActiveDag();
    if (activeDag) {
      const pendingGates = activeDag.nodes.filter((n) => n.status === 'pending_approval');
      if (pendingGates.length > 0) {
        root.append(this.buildDecisionGateBanner(activeDag, pendingGates[0]));
      }

      const workspace = document.createElement('div');
      workspace.className = this.drawerOpen
        ? 'astro-orca-studio-workspace has-drawer'
        : 'astro-orca-studio-workspace';
      workspace.setAttribute('data-orca-studio-workspace', '');

      workspace.append(this.buildActiveDagCard(activeDag));

      if (this.drawerOpen) {
        workspace.append(this.buildInspectorDrawer(activeDag));
      }

      root.append(workspace);
    } else {
      const empty = document.createElement('section');
      empty.className = 'agent-ws-card astro-orca-empty';
      const title = document.createElement('h4');
      title.textContent = 'No Active Science Workflow DAGs';
      const desc = document.createElement('p');
      desc.className = 'astro-orca-muted';
      desc.textContent =
        'Select one of the astrophysics starter templates above and click Instantiate Pipeline to launch a multi-agent DAG.';
      empty.append(title, desc);
      root.append(empty);
    }

    target.append(root);

    if (this.pendingFocusNodeId) {
      const focusId = this.pendingFocusNodeId;
      this.pendingFocusNodeId = null;
      const focusEl = this.renderedNodeEls.get(focusId) ?? null;
      focusEl?.focus?.();
    } else if (focusState && typeof target.querySelector === 'function') {
      try {
        const focusTarget = target.querySelector<HTMLElement>(focusState.selector);
        if (
          focusTarget &&
          typeof focusTarget.focus === 'function' &&
          !(focusTarget as HTMLButtonElement).disabled
        ) {
          focusTarget.focus({ preventScroll: true });
          if (
            typeof HTMLInputElement !== 'undefined' &&
            focusTarget instanceof HTMLInputElement &&
            focusTarget.type === 'text' &&
            focusState.selectionStart !== null &&
            focusState.selectionEnd !== null
          ) {
            focusTarget.setSelectionRange(focusState.selectionStart, focusState.selectionEnd);
          }
        }
      } catch {
        // Ignore focus/selector errors in non-interactive environments
      }
    }
  }

  private buildTemplatePickerCard(floatedMode: boolean): HTMLElement {
    const card = document.createElement('section');
    card.className = 'agent-ws-form-card astro-orca-launcher';
    card.setAttribute('aria-label', 'Astrophysics Starter DAG Templates');

    const head = document.createElement('div');
    head.className = 'agent-ws-section-head';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'astro-orca-dag-header-left';

    const h4 = document.createElement('h4');
    h4.textContent = 'Visual Science DAG';
    const badge = document.createElement('span');
    badge.className = 'astro-orca-pill is-neutral';
    badge.textContent = `${this.templates.length} Starter Pipelines`;
    titleWrap.append(h4, badge);

    const headActions = document.createElement('div');
    headActions.className = 'agent-ws-card-actions';

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'agent-ws-btn';
    refreshBtn.textContent = this.busy ? 'Refreshing...' : this.errorMessage ? 'Retry' : 'Refresh';
    refreshBtn.disabled = this.busy;
    refreshBtn.setAttribute('data-orca-refresh', '');
    refreshBtn.setAttribute(
      'data-tooltip',
      'Refresh starter DAG templates and active workflow pipelines',
    );
    refreshBtn.addEventListener('click', () => {
      void this.refresh();
    });
    headActions.append(refreshBtn);

    if (floatedMode) {
      const dockBtn = document.createElement('button');
      dockBtn.type = 'button';
      dockBtn.className = 'agent-ws-btn';
      dockBtn.textContent = 'Dock';
      dockBtn.setAttribute('data-orca-dock-studio', '');
      dockBtn.setAttribute(
        'data-tooltip',
        'Return the Visual Science DAG Studio to the Orchestrator tab',
      );
      dockBtn.addEventListener('click', () => {
        this.dockStudio();
      });
      headActions.append(dockBtn);
    } else {
      const floatBtn = document.createElement('button');
      floatBtn.type = 'button';
      floatBtn.className = 'agent-ws-btn astro-orca-float-btn';
      floatBtn.textContent = 'Float DAG';
      floatBtn.setAttribute('data-orca-float-studio', '');
      floatBtn.setAttribute(
        'data-tooltip',
        'Open the Visual Science DAG Studio in a floating window next to the 3D Render Studio',
      );
      floatBtn.addEventListener('click', () => {
        this.floatStudio();
      });
      headActions.append(floatBtn);
    }

    head.append(titleWrap, headActions);

    const row = document.createElement('div');
    row.className = 'agent-ws-form-row';

    const tplField = document.createElement('label');
    tplField.className = 'agent-ws-field agent-ws-grow';
    const tplLabel = document.createElement('span');
    tplLabel.textContent = 'Starter Astrophysics Pipeline Template';
    const tplSelect = document.createElement('select');
    tplSelect.setAttribute('data-orca-template-select', '');
    tplSelect.setAttribute(
      'data-tooltip',
      'Choose a curated multi-stage astrophysics DAG template',
    );
    for (const tpl of this.templates) {
      const opt = document.createElement('option');
      opt.value = tpl.id;
      opt.textContent = `${tpl.name} (${tpl.nodes.length} nodes)`;
      if (tpl.id === this.selectedTemplateId) opt.selected = true;
      tplSelect.append(opt);
    }
    tplSelect.addEventListener('change', () => {
      this.selectedTemplateId = tplSelect.value;
      const chosen = this.templates.find((t) => t.id === this.selectedTemplateId);
      if (chosen?.default_execution_mode) {
        this.selectedExecutionMode = chosen.default_execution_mode;
      }
      this.render();
    });
    tplField.append(tplLabel, tplSelect);

    const selectedTpl = this.templates.find((t) => t.id === this.selectedTemplateId);
    const tplLiveCompatible = isDagLiveCompatible(selectedTpl);
    if (!tplLiveCompatible && this.selectedExecutionMode === 'live') {
      this.selectedExecutionMode = 'simulated';
    }

    const modeField = document.createElement('label');
    modeField.className = 'agent-ws-field';
    const modeLabel = document.createElement('span');
    modeLabel.textContent = 'Execution Mode';
    const modeSelect = document.createElement('select');
    modeSelect.setAttribute('aria-label', 'Select DAG execution mode');
    modeSelect.setAttribute('data-orca-execution-mode', '');
    modeSelect.setAttribute(
      'data-tooltip',
      'Choose Simulated preview (deterministic synthetic outputs) or Live execution (real local/Slurm tools)',
    );
    const simOpt = document.createElement('option');
    simOpt.value = 'simulated';
    simOpt.textContent = 'Simulated (Preview)';
    simOpt.selected = this.selectedExecutionMode === 'simulated';
    const liveOpt = document.createElement('option');
    liveOpt.value = 'live';
    liveOpt.textContent = tplLiveCompatible
      ? 'Live (Real Execution)'
      : 'Live Execution (Slurm/live tools only)';
    liveOpt.disabled = !tplLiveCompatible;
    liveOpt.selected = tplLiveCompatible && this.selectedExecutionMode === 'live';
    modeSelect.append(simOpt, liveOpt);
    modeSelect.addEventListener('change', () => {
      this.selectedExecutionMode =
        modeSelect.value === 'live' && tplLiveCompatible ? 'live' : 'simulated';
      this.render();
    });
    modeField.append(modeLabel, modeSelect);

    const createBtn = document.createElement('button');
    createBtn.type = 'button';
    createBtn.className = 'agent-ws-btn is-primary';
    createBtn.textContent = 'Instantiate Pipeline';
    createBtn.disabled = this.busy || !this.selectedTemplateId;
    createBtn.setAttribute('data-orca-instantiate', '');
    createBtn.setAttribute(
      'data-tooltip',
      'Validate DAG with Kahn topological sort and create a runnable workflow instance',
    );
    createBtn.addEventListener('click', () => {
      void this.instantiateTemplate(this.selectedTemplateId, this.selectedExecutionMode);
    });

    row.append(tplField, modeField, createBtn);

    const tplDesc = document.createElement('p');
    tplDesc.className = 'astro-orca-muted';
    tplDesc.textContent = selectedTpl
      ? `${selectedTpl.domain}: ${selectedTpl.description}${tplLiveCompatible ? '' : ' (Starter template runs in Simulated preview mode.)'}`
      : this.busy
        ? 'Loading astrophysics DAG templates...'
        : 'No starter templates available.';

    card.append(head, row, tplDesc);
    return card;
  }

  private buildDecisionGateBanner(dag: WorkflowDag, gateNode: DagNode): HTMLElement {
    const estimate = estimateGateResourceImpact(dag, gateNode);
    const banner = document.createElement('section');
    banner.className = 'astro-orca-gate-banner';
    banner.setAttribute('role', 'region');
    banner.setAttribute('aria-label', 'Human-in-the-Loop Decision Gate');
    banner.setAttribute('data-orca-gate-banner', gateNode.id);

    const top = document.createElement('div');
    top.className = 'astro-orca-gate-banner-head';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'astro-orca-gate-banner-title';
    const eyebrow = document.createElement('span');
    eyebrow.className = 'astro-orca-pill is-pending_approval';
    eyebrow.textContent = 'Human-in-the-Loop Decision Gate';
    const heading = document.createElement('h4');
    heading.textContent = `Awaiting Review: ${gateNode.label}`;
    titleGroup.append(eyebrow, heading);

    const actions = document.createElement('div');
    actions.className = 'agent-ws-card-actions';

    const inspectBtn = document.createElement('button');
    inspectBtn.type = 'button';
    inspectBtn.className = 'agent-ws-btn';
    inspectBtn.textContent = 'Inspect Node';
    inspectBtn.setAttribute('data-orca-banner-inspect', gateNode.id);
    inspectBtn.setAttribute(
      'data-tooltip',
      'Open the node inspector drawer for this approval gate',
    );
    inspectBtn.addEventListener('click', () => {
      this.selectedNodeId = gateNode.id;
      this.drawerOpen = true;
      this.render();
    });

    const approveBtn = document.createElement('button');
    approveBtn.type = 'button';
    approveBtn.className = 'agent-ws-btn is-primary';
    approveBtn.textContent = 'Approve and Resume';
    approveBtn.disabled = this.busy;
    approveBtn.setAttribute('data-orca-banner-approve', gateNode.id);
    approveBtn.setAttribute(
      'data-tooltip',
      `Approve gate (${estimate.cpuHoursLabel} on ${estimate.slurmPartition}) and resume downstream nodes`,
    );
    approveBtn.addEventListener('click', () => {
      void this.decideApproval(dag.id, gateNode.id, true);
    });

    const rejectBtn = document.createElement('button');
    rejectBtn.type = 'button';
    rejectBtn.className = 'agent-ws-btn is-danger';
    rejectBtn.textContent = 'Reject Gate';
    rejectBtn.disabled = this.busy;
    rejectBtn.setAttribute('data-orca-banner-reject', gateNode.id);
    rejectBtn.setAttribute(
      'data-tooltip',
      'Reject this gate and halt downstream science execution',
    );
    rejectBtn.addEventListener('click', () => {
      void this.decideApproval(dag.id, gateNode.id, false);
    });

    actions.append(inspectBtn, approveBtn, rejectBtn);
    top.append(titleGroup, actions);

    const promptEl = document.createElement('p');
    promptEl.className = 'astro-orca-gate-banner-prompt';
    promptEl.textContent =
      gateNode.approval_gate?.prompt ||
      'Review upstream outputs and compute resource footprint before approving downstream execution.';

    const metrics = document.createElement('div');
    metrics.className = 'astro-orca-gate-metrics';
    metrics.setAttribute('data-orca-gate-metrics', '');

    const makeMetric = (label: string, value: string, attr: string, tip: string): HTMLElement => {
      const box = document.createElement('div');
      box.className = 'astro-orca-gate-metric';
      box.setAttribute(attr, value);
      box.setAttribute('data-tooltip', tip);
      const lbl = document.createElement('span');
      lbl.className = 'astro-orca-gate-metric-label';
      lbl.textContent = label;
      const val = document.createElement('strong');
      val.className = 'astro-orca-gate-metric-value';
      val.textContent = value;
      box.append(lbl, val);
      return box;
    };

    metrics.append(
      makeMetric(
        'Estimated Compute',
        estimate.cpuHoursLabel,
        'data-orca-gate-cpu-hours',
        'Estimated CPU-hours for this gated node and all downstream stages',
      ),
      makeMetric(
        'Slurm Partition',
        estimate.slurmPartition,
        'data-orca-gate-partition',
        'Target HPC Slurm partition required for downstream science workloads',
      ),
      makeMetric(
        'Disk Footprint',
        estimate.diskLabel,
        'data-orca-gate-disk',
        'Estimated scratch and output artifact storage footprint',
      ),
      makeMetric(
        'Downstream Stages',
        `${estimate.downstreamNodeCount} nodes`,
        'data-orca-gate-downstream',
        'Number of downstream DAG nodes unlocked if approved',
      ),
    );

    const noteKey = `${dag.id}:${gateNode.id}`;
    const noteRow = document.createElement('label');
    noteRow.className = 'agent-ws-field';
    const noteLabel = document.createElement('span');
    noteLabel.textContent = 'Review / Rejection Note (optional)';
    const noteInput = document.createElement('input');
    noteInput.type = 'text';
    noteInput.placeholder = 'Optional rationale for approval or rejection';
    noteInput.value = this.gateNotes.get(noteKey) ?? '';
    noteInput.setAttribute('data-orca-banner-note', gateNode.id);
    noteInput.addEventListener('input', () => {
      this.gateNotes.set(noteKey, noteInput.value);
    });
    noteRow.append(noteLabel, noteInput);

    banner.append(top, promptEl, noteRow, metrics);
    return banner;
  }

  private buildActiveDagCard(dag: WorkflowDag): HTMLElement {
    const card = document.createElement('section');
    card.className = 'agent-ws-card astro-orca-graph-card';
    card.setAttribute('aria-label', 'Interactive DAG Execution Graph');

    const head = document.createElement('div');
    head.className = 'agent-ws-section-head';

    const left = document.createElement('div');
    left.className = 'astro-orca-dag-header-left';

    if (this.dags.length > 1) {
      const dagSelect = document.createElement('select');
      dagSelect.className = 'astro-orca-dag-select';
      dagSelect.setAttribute('aria-label', 'Select active workflow DAG');
      dagSelect.setAttribute('data-orca-dag-select', '');
      dagSelect.setAttribute('data-tooltip', 'Switch between instantiated workflow DAGs');
      for (const item of this.dags) {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = `${item.id}: ${item.name}`;
        if (item.id === dag.id) opt.selected = true;
        dagSelect.append(opt);
      }
      dagSelect.addEventListener('change', () => {
        this.activeDagId = dagSelect.value;
        const nextDag = this.getActiveDag();
        this.selectedNodeId = nextDag?.nodes[0]?.id ?? null;
        this.render();
      });
      left.append(dagSelect);
    } else {
      const title = document.createElement('h4');
      title.textContent = `${dag.name} (${dag.id})`;
      left.append(title);
    }

    const statusPill = document.createElement('span');
    statusPill.className = `astro-orca-pill is-${dag.status}`;
    statusPill.setAttribute('data-orca-dag-status', dag.status);
    statusPill.textContent = formatWorkerStateLabel(dag.status);
    left.append(statusPill);

    const execMode = getDagExecutionMode(dag);
    const modeBadge = document.createElement('span');
    modeBadge.className = `astro-orca-pill is-${execMode}-mode is-mode-${execMode}`;
    modeBadge.setAttribute('data-orca-execution-mode-badge', execMode);
    modeBadge.setAttribute('data-orca-dag-mode', execMode);
    modeBadge.setAttribute(
      'data-tooltip',
      execMode === 'live'
        ? 'Live mode: executes real local CGS scientific tools and validated Slurm HPC jobs'
        : 'Simulated mode: synthesizes deterministic preview artifacts (not live solver output)',
    );
    modeBadge.textContent = execMode === 'live' ? '[LIVE]' : '[SIMULATED]';
    left.append(modeBadge);

    if (isDagLiveCompatible(dag)) {
      const modeToggleBtn = document.createElement('button');
      modeToggleBtn.type = 'button';
      modeToggleBtn.className = 'agent-ws-btn astro-orca-mini-btn';
      modeToggleBtn.textContent = execMode === 'live' ? 'Switch to Simulated' : 'Switch to Live';
      modeToggleBtn.disabled = this.busy;
      modeToggleBtn.setAttribute('data-orca-toggle-mode', execMode === 'live' ? 'simulated' : 'live');
      modeToggleBtn.setAttribute(
        'data-tooltip',
        execMode === 'live'
          ? 'Create a Simulated preview copy of this workflow DAG'
          : 'Create a Live executable copy of this workflow DAG',
      );
      modeToggleBtn.addEventListener('click', () => {
        void this.toggleActiveDagExecutionMode(dag);
      });
      left.append(modeToggleBtn);
    }

    const actions = document.createElement('div');
    actions.className = 'agent-ws-card-actions';

    const toggleDrawerBtn = document.createElement('button');
    toggleDrawerBtn.type = 'button';
    toggleDrawerBtn.className = 'agent-ws-btn';
    toggleDrawerBtn.textContent = this.drawerOpen ? 'Hide Inspector' : 'Inspect Node';
    toggleDrawerBtn.setAttribute('data-orca-toggle-drawer', '');
    toggleDrawerBtn.setAttribute('aria-expanded', this.drawerOpen ? 'true' : 'false');
    toggleDrawerBtn.setAttribute(
      'data-tooltip',
      'Toggle the click-to-inspect node drawer for artifacts, parameters, and replay controls',
    );
    toggleDrawerBtn.addEventListener('click', () => {
      this.drawerOpen = !this.drawerOpen;
      this.render();
    });

    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'agent-ws-btn is-primary';
    runBtn.textContent = dag.status === 'idle' ? 'Run DAG' : 'Resume DAG';
    runBtn.disabled =
      this.busy ||
      dag.status === 'completed' ||
      dag.status === 'cancelled' ||
      dag.status === 'failed';
    runBtn.setAttribute('data-orca-run', '');
    runBtn.setAttribute(
      'data-tooltip',
      'Execute ready nodes in topological order until completion or an approval gate',
    );
    runBtn.addEventListener('click', () => {
      void this.runActiveDag();
    });

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'agent-ws-btn is-danger';
    cancelBtn.textContent = 'Cancel DAG';
    const isRunningThisDag = this.runningDagId === dag.id;
    cancelBtn.disabled =
      this.cancelling ||
      (!isRunningThisDag && this.busy) ||
      dag.status === 'cancelled' ||
      dag.status === 'completed' ||
      dag.status === 'failed';
    cancelBtn.setAttribute('data-orca-cancel', '');
    cancelBtn.setAttribute(
      'data-tooltip',
      'Cancel remaining uncompleted nodes in this workflow DAG',
    );
    cancelBtn.addEventListener('click', () => {
      void this.cancelActiveDag();
    });

    actions.append(toggleDrawerBtn, runBtn, cancelBtn);
    head.append(left, actions);
    card.append(head);

    // Interactive Layered SVG + HTML Node Graph Canvas
    const layout = computeDagLayers(dag);
    const viewport = document.createElement('div');
    viewport.className = 'astro-orca-graph-viewport';
    viewport.tabIndex = 0;
    viewport.setAttribute('data-orca-graph', '');
    viewport.setAttribute('role', 'region');
    viewport.setAttribute(
      'aria-label',
      `DAG topology canvas with ${layout.layerCount} topological layers and ${dag.nodes.length} nodes`,
    );

    const stage = document.createElement('div');
    stage.className = 'astro-orca-graph-stage';
    stage.style.width = `${layout.width}px`;
    stage.style.height = `${layout.height}px`;

    // Topological Layer Columns & Headers
    for (const layerInfo of layout.layers) {
      const col = document.createElement('div');
      col.className = 'astro-orca-layer-column';
      col.style.left = `${layerInfo.x - 6}px`;
      col.style.top = `${GRAPH_PAD_Y - 4}px`;
      col.style.width = `${layerInfo.width + 12}px`;
      col.style.height = `${layout.height - GRAPH_PAD_Y * 2 + 8}px`;
      col.setAttribute('data-orca-layer-index', String(layerInfo.index));
      col.setAttribute('aria-hidden', 'true');

      const colHeader = document.createElement('div');
      colHeader.className = 'astro-orca-layer-header';
      const layerTitle = document.createElement('span');
      layerTitle.className = 'astro-orca-layer-title';
      layerTitle.textContent = `Layer ${layerInfo.index + 1}`;
      const layerCount = document.createElement('span');
      layerCount.className = 'astro-orca-layer-count';
      layerCount.textContent = `${layerInfo.nodeIds.length}`;
      colHeader.append(layerTitle, layerCount);
      col.append(colHeader);
      stage.append(col);
    }

    // SVG Curved Bezier Dependency Edges Layer
    const svgNs = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('class', 'astro-orca-edges-svg');
    svg.setAttribute('width', String(layout.width));
    svg.setAttribute('height', String(layout.height));
    svg.setAttribute('viewBox', `0 0 ${layout.width} ${layout.height}`);
    svg.setAttribute('aria-hidden', 'true');

    const defs = document.createElementNS(svgNs, 'defs');
    const makeMarker = (id: string, colorClass: string): SVGMarkerElement => {
      const marker = document.createElementNS(svgNs, 'marker');
      marker.setAttribute('id', id);
      marker.setAttribute('viewBox', '0 0 10 10');
      marker.setAttribute('refX', '9');
      marker.setAttribute('refY', '5');
      marker.setAttribute('markerWidth', '7');
      marker.setAttribute('markerHeight', '7');
      marker.setAttribute('orient', 'auto-start-reverse');
      const arrowPath = document.createElementNS(svgNs, 'path');
      arrowPath.setAttribute('d', 'M 0 1 L 10 5 L 0 9 z');
      arrowPath.setAttribute('class', colorClass);
      arrowPath.setAttribute('fill', 'currentColor');
      marker.append(arrowPath);
      return marker;
    };
    const safeDagMarkerId = dag.id.replace(/[^A-Za-z0-9_-]/g, '_');
    defs.append(
      makeMarker(`orca-arrow-${safeDagMarkerId}`, 'astro-orca-arrow-idle'),
      makeMarker(`orca-arrow-active-${safeDagMarkerId}`, 'astro-orca-arrow-active'),
    );
    svg.append(defs);

    for (const edge of dag.edges) {
      const fromPos = layout.byId.get(edge.from);
      const toPos = layout.byId.get(edge.to);
      if (!fromPos || !toPos) continue;

      const d = computeBezierEdgePath(fromPos, toPos);
      const edgeState = classifyEdgeState(fromPos.node, toPos.node, this.selectedNodeId);

      const path = document.createElementNS(svgNs, 'path');
      path.setAttribute('d', d);
      path.setAttribute('class', edgeState.className);
      path.setAttribute('data-orca-edge', `${edge.from}->${edge.to}`);
      path.setAttribute(
        'marker-end',
        edgeState.active || edgeState.flowing
          ? `url(#orca-arrow-active-${safeDagMarkerId})`
          : `url(#orca-arrow-${safeDagMarkerId})`,
      );
      svg.append(path);
    }

    stage.append(svg);

    // Interactive Tactile DAG Node Cards
    for (const item of layout.nodes) {
      const node = item.node;
      const isSelected = this.selectedNodeId === node.id;
      const elapsedText = formatElapsedTime(node.started_at_ms, node.completed_at_ms);

      const nodeEl = document.createElement('article');
      nodeEl.className = `astro-orca-node is-${node.status}${isSelected ? ' is-selected' : ''}`;
      nodeEl.style.left = `${item.x}px`;
      nodeEl.style.top = `${item.y}px`;
      nodeEl.style.width = `${item.width}px`;
      nodeEl.style.minHeight = `${item.height}px`;
      nodeEl.setAttribute('data-orca-node-id', node.id);
      nodeEl.setAttribute('data-orca-layer', String(item.layer));

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'astro-orca-node-select';
      selectBtn.tabIndex = isSelected ? 0 : -1;
      if (!this.selectedNodeId && item.layer === 0 && item.row === 0) {
        selectBtn.tabIndex = 0;
      }
      selectBtn.setAttribute('data-orca-node-select', node.id);
      selectBtn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      selectBtn.setAttribute(
        'aria-label',
        `${node.label}, tool ${node.tool}, status ${formatNodeStatusLabel(node.status)}, layer ${item.layer + 1}`,
      );
      selectBtn.setAttribute(
        'data-tooltip',
        `${node.label} (${node.tool}): ${formatNodeStatusLabel(node.status)}, ${elapsedText}`,
      );
      selectBtn.addEventListener('click', () => {
        this.selectedNodeId = node.id;
        this.drawerOpen = true;
        this.render();
      });
      selectBtn.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          this.selectedNodeId = node.id;
          this.drawerOpen = true;
          this.pendingFocusNodeId = node.id;
          this.render();
          return;
        }
        if (ev.key === 'Escape' && this.drawerOpen) {
          ev.preventDefault();
          this.drawerOpen = false;
          this.pendingFocusNodeId = node.id;
          this.render();
          return;
        }
        const nextId = resolveKeyboardNextNodeId(layout, dag, node.id, ev.key);
        if (nextId && nextId !== node.id) {
          ev.preventDefault();
          this.selectedNodeId = nextId;
          this.pendingFocusNodeId = nextId;
          this.render();
        }
      });

      const topRow = document.createElement('div');
      topRow.className = 'astro-orca-node-top';
      const tagGroup = document.createElement('div');
      tagGroup.className = 'astro-orca-tag-group';
      const toolTag = document.createElement('span');
      toolTag.className = 'astro-orca-tool-tag';
      toolTag.textContent = node.tool;
      tagGroup.append(toolTag);

      const isSlurm = isSlurmTargetedNode(node);
      if (isSlurm) {
        const slurmBadge = document.createElement('span');
        slurmBadge.className = 'astro-orca-target-badge is-slurm';
        slurmBadge.setAttribute('data-orca-target-badge', 'slurm');
        slurmBadge.setAttribute(
          'data-tooltip',
          `Slurm HPC target: ${formatSlurmResourceSummary(node.slurm_spec)}`,
        );
        slurmBadge.textContent = 'Slurm';
        tagGroup.append(slurmBadge);
      }

      const pill = document.createElement('span');
      pill.className = `astro-orca-pill is-${node.status}`;
      pill.textContent = formatNodeStatusLabel(node.status);
      topRow.append(tagGroup, pill);

      const labelEl = document.createElement('div');
      labelEl.className = 'astro-orca-node-label';
      labelEl.textContent = node.label;

      const metaRow = document.createElement('div');
      metaRow.className = 'astro-orca-node-meta';
      const roleEl = document.createElement('span');
      roleEl.className = 'astro-orca-node-role';
      roleEl.textContent = node.role;
      const timeEl = document.createElement('span');
      timeEl.className = 'astro-orca-node-elapsed';
      timeEl.setAttribute('data-orca-node-elapsed', node.id);
      timeEl.textContent = elapsedText;
      metaRow.append(roleEl, timeEl);

      selectBtn.append(topRow, labelEl, metaRow);

      if (isSlurm) {
        const slurmMeta = document.createElement('div');
        slurmMeta.className = 'astro-orca-slurm-meta';
        slurmMeta.setAttribute('data-orca-slurm-summary', node.id);
        const resParts: string[] = [];
        if (node.slurm_spec) {
          resParts.push(`${node.slurm_spec.cpus}C`);
          resParts.push(`${node.slurm_spec.mem_gb}GB`);
          if (node.slurm_spec.gpus > 0) resParts.push(`${node.slurm_spec.gpus}GPU`);
          resParts.push(node.slurm_spec.walltime);
        }
        if (node.slurm_job_id) {
          resParts.push(`Job ${node.slurm_job_id}`);
        } else if (node.slurm_status) {
          resParts.push(node.slurm_status);
        }
        slurmMeta.textContent = resParts.join(' / ');
        selectBtn.append(slurmMeta);
      }

      nodeEl.append(selectBtn);

      if (isSlurm) {
        const navRow = document.createElement('div');
        navRow.className = 'astro-orca-slurm-nav-actions';

        const viewWorkersBtn = document.createElement('button');
        viewWorkersBtn.type = 'button';
        viewWorkersBtn.className = 'agent-ws-btn astro-orca-mini-btn';
        viewWorkersBtn.textContent = 'View in Workers';
        viewWorkersBtn.setAttribute('data-orca-view-workers', node.id);
        viewWorkersBtn.setAttribute(
          'data-tooltip',
          `Jump to the Workers tab for ${node.label}`,
        );
        viewWorkersBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this.onViewInWorkers?.({ dagId: dag.id, dagName: dag.name, node });
        });

        const openSlurmBtn = document.createElement('button');
        openSlurmBtn.type = 'button';
        openSlurmBtn.className = 'agent-ws-btn astro-orca-mini-btn';
        openSlurmBtn.textContent = 'Open Slurm Tab';
        openSlurmBtn.setAttribute('data-orca-open-slurm', node.id);
        openSlurmBtn.setAttribute(
          'data-tooltip',
          `Jump to the Cluster / Slurm tab for ${node.label}`,
        );
        openSlurmBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this.onOpenSlurmTab?.({ dagId: dag.id, dagName: dag.name, node });
        });

        navRow.append(viewWorkersBtn, openSlurmBtn);
        nodeEl.append(navRow);
      }

      // One-click Approve / Reject controls as sibling buttons (never nested inside another interactive control)
      if (node.status === 'pending_approval') {
        const gateRow = document.createElement('div');
        gateRow.className = 'astro-orca-gate-actions';

        const approveBtn = document.createElement('button');
        approveBtn.type = 'button';
        approveBtn.className = 'agent-ws-btn is-primary astro-orca-mini-btn';
        approveBtn.textContent = 'Approve';
        approveBtn.disabled = this.busy;
        approveBtn.setAttribute('data-orca-approve-node', node.id);
        approveBtn.setAttribute(
          'data-tooltip',
          'Approve this gate and resume downstream science nodes',
        );
        approveBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void this.decideApproval(dag.id, node.id, true);
        });

        const rejectBtn = document.createElement('button');
        rejectBtn.type = 'button';
        rejectBtn.className = 'agent-ws-btn is-danger astro-orca-mini-btn';
        rejectBtn.textContent = 'Reject';
        rejectBtn.disabled = this.busy;
        rejectBtn.setAttribute('data-orca-reject-node', node.id);
        rejectBtn.setAttribute(
          'data-tooltip',
          'Reject this gate and halt downstream execution',
        );
        rejectBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void this.decideApproval(dag.id, node.id, false);
        });

        gateRow.append(approveBtn, rejectBtn);
        nodeEl.append(gateRow);
      }

      stage.append(nodeEl);
      this.renderedNodeEls.set(node.id, selectBtn);
    }

    viewport.append(stage);

    const kbdHint = document.createElement('p');
    kbdHint.className = 'astro-orca-kbd-hint';
    kbdHint.textContent =
      'Keyboard: Arrow keys move across topological layers and nodes, Enter inspects node, Escape closes inspector drawer.';

    card.append(viewport, kbdHint);
    return card;
  }

  private buildInspectorDrawer(dag: WorkflowDag): HTMLElement {
    const drawer = document.createElement('aside');
    drawer.className = 'agent-ws-card astro-orca-inspector astro-orca-drawer';
    drawer.setAttribute('aria-label', 'Node and Artifact Inspector Drawer');
    drawer.setAttribute('data-orca-inspector-drawer', '');

    const selected =
      dag.nodes.find((n) => n.id === this.selectedNodeId) ?? dag.nodes[0] ?? null;

    const head = document.createElement('div');
    head.className = 'agent-ws-section-head';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'astro-orca-dag-header-left';

    const h4 = document.createElement('h4');
    h4.textContent = selected ? `Node Inspector: ${selected.label}` : 'Node Inspector';
    titleWrap.append(h4);

    if (selected) {
      const headBadges = document.createElement('div');
      headBadges.className = 'astro-orca-tag-group';
      if (isSlurmTargetedNode(selected)) {
        const slurmBadge = document.createElement('span');
        slurmBadge.className = 'astro-orca-target-badge is-slurm';
        slurmBadge.setAttribute('data-orca-inspector-slurm-badge', selected.id);
        slurmBadge.setAttribute(
          'data-tooltip',
          'This DAG node executes via the HaloSight Slurm HPC Cluster Orchestrator',
        );
        slurmBadge.textContent = 'Slurm';
        headBadges.append(slurmBadge);
      }
      const workerPill = document.createElement('span');
      workerPill.className = `astro-orca-pill is-${selected.worker_state}`;
      workerPill.textContent = `Worker: ${formatWorkerStateLabel(selected.worker_state)}`;
      headBadges.append(workerPill);
      titleWrap.append(headBadges);
    }

    const headRight = document.createElement('div');
    headRight.className = 'agent-ws-card-actions';

    if (selected) {
      if (selected.status === 'failed' || selected.status === 'rejected') {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'agent-ws-btn is-primary';
        retryBtn.textContent = 'Retry Node';
        retryBtn.disabled = this.busy;
        retryBtn.setAttribute('data-orca-retry-node', selected.id);
        retryBtn.setAttribute(
          'data-tooltip',
          'Reset this failed or rejected node and its downstream dependents to retry execution',
        );
        retryBtn.addEventListener('click', () => {
          void this.retryNode(dag.id, selected.id);
        });
        headRight.append(retryBtn);
      }

      const forkBtn = document.createElement('button');
      forkBtn.type = 'button';
      forkBtn.className = 'agent-ws-btn';
      forkBtn.textContent = 'Replay / Fork from Node';
      forkBtn.disabled = this.busy;
      forkBtn.setAttribute('data-orca-fork-node', selected.id);
      forkBtn.setAttribute(
        'data-tooltip',
        'Create a new runnable DAG starting from this node and its downstream dependents',
      );
      forkBtn.addEventListener('click', () => {
        void this.forkFromNode(dag.id, selected.id);
      });
      headRight.append(forkBtn);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'agent-ws-btn astro-orca-mini-btn';
    closeBtn.textContent = 'Close';
    closeBtn.setAttribute('data-orca-close-drawer', '');
    closeBtn.setAttribute('aria-label', 'Close node inspector drawer');
    closeBtn.setAttribute('data-tooltip', 'Close node inspector drawer (Escape)');
    closeBtn.addEventListener('click', () => {
      this.drawerOpen = false;
      this.pendingFocusNodeId = this.selectedNodeId;
      this.render();
    });
    headRight.append(closeBtn);

    head.append(titleWrap, headRight);
    drawer.append(head);

    if (selected) {
      const desc = document.createElement('p');
      desc.className = 'astro-orca-muted';
      desc.textContent = selected.description || `Tool: ${selected.tool}`;
      drawer.append(desc);

      if (selected.error && selected.error.trim()) {
        const errBox = document.createElement('div');
        errBox.className = 'agent-ws-status is-error';
        errBox.setAttribute('role', 'alert');
        errBox.setAttribute('data-orca-node-error', selected.id);
        errBox.textContent = selected.error;
        drawer.append(errBox);
      }

      // Telemetry Summary Strip (Elapsed Time, Tool, Status, Artifacts)
      const telemetry = document.createElement('div');
      telemetry.className = 'astro-orca-drawer-telemetry';
      telemetry.setAttribute('data-orca-drawer-telemetry', selected.id);

      const addStat = (label: string, value: string, attr?: string) => {
        const cell = document.createElement('div');
        cell.className = 'astro-orca-stat-cell';
        if (attr) cell.setAttribute(attr, value);
        const lbl = document.createElement('span');
        lbl.className = 'astro-orca-stat-label';
        lbl.textContent = label;
        const val = document.createElement('strong');
        val.className = 'astro-orca-stat-value';
        val.textContent = value;
        cell.append(lbl, val);
        telemetry.append(cell);
      };

      addStat(
        'Elapsed Time',
        formatElapsedTime(selected.started_at_ms, selected.completed_at_ms),
        'data-orca-drawer-elapsed',
      );
      addStat('Science Tool', selected.tool);
      addStat('Node Status', formatNodeStatusLabel(selected.status));
      addStat('Inputs / Output', `${selected.input_artifacts.length} in / ${selected.output_artifact ? 1 : 0} out`);
      drawer.append(telemetry);

      const selectedIsSlurm = isSlurmTargetedNode(selected);
      if (selectedIsSlurm) {
        const slurmBar = document.createElement('div');
        slurmBar.className = 'astro-orca-slurm-bar';
        slurmBar.setAttribute('data-orca-inspector-slurm-summary', selected.id);

        const summaryText = document.createElement('div');
        summaryText.className = 'astro-orca-slurm-bar-text';
        const jobPart = selected.slurm_job_id
          ? `\u2003Job ID: ${selected.slurm_job_id}`
          : '';
        const statusPart = selected.slurm_status
          ? `\u2003Status: ${selected.slurm_status}`
          : '';
        summaryText.textContent = `Slurm Resources: ${formatSlurmResourceSummary(selected.slurm_spec)}${statusPart}${jobPart}`;

        const refreshSlurmBtn = document.createElement('button');
        refreshSlurmBtn.type = 'button';
        refreshSlurmBtn.className = 'agent-ws-btn astro-orca-mini-btn';
        refreshSlurmBtn.textContent = this.loadingSlurmStatus
          ? 'Checking Slurm...'
          : 'Check Slurm Status';
        refreshSlurmBtn.disabled = this.loadingSlurmStatus;
        refreshSlurmBtn.setAttribute('data-orca-refresh-slurm-status', selected.id);
        refreshSlurmBtn.setAttribute(
          'data-tooltip',
          'Query live Slurm queue state and job log tail for this DAG node',
        );
        refreshSlurmBtn.addEventListener('click', () => {
          void this.refreshNodeSlurmStatus(dag.id, selected.id);
        });

        const slurmBarActions = document.createElement('div');
        slurmBarActions.className = 'agent-ws-card-actions';

        const viewWorkersBtn = document.createElement('button');
        viewWorkersBtn.type = 'button';
        viewWorkersBtn.className = 'agent-ws-btn astro-orca-mini-btn';
        viewWorkersBtn.textContent = 'View in Workers';
        viewWorkersBtn.setAttribute('data-orca-inspector-view-workers', selected.id);
        viewWorkersBtn.setAttribute(
          'data-tooltip',
          `Jump to the Workers tab for ${selected.label}`,
        );
        viewWorkersBtn.addEventListener('click', () => {
          this.onViewInWorkers?.({ dagId: dag.id, dagName: dag.name, node: selected });
        });

        const openSlurmBtn = document.createElement('button');
        openSlurmBtn.type = 'button';
        openSlurmBtn.className = 'agent-ws-btn astro-orca-mini-btn';
        openSlurmBtn.textContent = 'Open Slurm Tab';
        openSlurmBtn.setAttribute('data-orca-inspector-open-slurm', selected.id);
        openSlurmBtn.setAttribute(
          'data-tooltip',
          `Jump to the Cluster / Slurm tab for ${selected.label}`,
        );
        openSlurmBtn.addEventListener('click', () => {
          this.onOpenSlurmTab?.({ dagId: dag.id, dagName: dag.name, node: selected });
        });

        slurmBarActions.append(refreshSlurmBtn, viewWorkersBtn, openSlurmBtn);
        slurmBar.append(summaryText, slurmBarActions);
        drawer.append(slurmBar);

        const live = this.getNodeSlurmStatus(dag.id, selected.id);
        if (live) {
          const liveBox = document.createElement('div');
          liveBox.className = 'astro-orca-slurm-live';
          liveBox.setAttribute('data-orca-slurm-live-status', selected.id);
          const liveHead = document.createElement('strong');
          liveHead.textContent = `Live Slurm Status: ${live.slurm_status}${live.slurm_job_id ? ` (Job ${live.slurm_job_id})` : ''}`;
          liveBox.append(liveHead);
          if (live.queue_job) {
            const qInfo = document.createElement('p');
            qInfo.className = 'astro-orca-muted';
            qInfo.textContent = `Queue: ${live.queue_job.state} on ${live.queue_job.partition} (${live.queue_job.elapsed} / ${live.queue_job.timelimit}, node ${live.queue_job.nodelist_or_reason})`;
            liveBox.append(qInfo);
          } else if (!live.slurm_available) {
            const offlineInfo = document.createElement('p');
            offlineInfo.className = 'astro-orca-muted';
            offlineInfo.textContent =
              'Slurm binaries are unavailable on this host. Use the ready-to-run sbatch script artifact on an HPC login node.';
            liveBox.append(offlineInfo);
          }
          if (live.stdout_tail) {
            const logPre = document.createElement('pre');
            logPre.className = 'astro-orca-artifact-pre';
            logPre.tabIndex = 0;
            logPre.setAttribute('role', 'log');
            logPre.setAttribute('aria-label', 'Live Slurm stdout log tail');
            logPre.textContent = truncateTail(live.stdout_tail, MAX_SLURM_LOG_CHARS);
            liveBox.append(logPre);
          }
          drawer.append(liveBox);
        }
      }

      if (selected.approval_gate) {
        const estimate = estimateGateResourceImpact(dag, selected);
        const gateBox = document.createElement('div');
        gateBox.className = 'astro-orca-gate-box';
        const gateTitle = document.createElement('strong');
        gateTitle.textContent = selectedIsSlurm
          ? `Slurm HPC Approval Gate (${selected.approval_gate.status})`
          : `Human Approval Gate (${selected.approval_gate.status})`;
        const gatePrompt = document.createElement('p');
        gatePrompt.textContent = selected.approval_gate.prompt;

        const gateFootprint = document.createElement('p');
        gateFootprint.className = 'astro-orca-muted';
        gateFootprint.textContent = `Estimated HPC footprint: ${estimate.cpuHoursLabel}, partition ${estimate.slurmPartition}, disk ${estimate.diskLabel}.`;

        gateBox.append(gateTitle, gatePrompt, gateFootprint);

        if (selected.approval_gate.decided_by || selected.approval_gate.note) {
          const decisionMeta = document.createElement('p');
          decisionMeta.className = 'astro-orca-muted';
          decisionMeta.setAttribute('data-orca-gate-decision-meta', selected.id);
          const metaParts: string[] = [];
          if (selected.approval_gate.decided_by) {
            metaParts.push(`Decided by: ${selected.approval_gate.decided_by}`);
          }
          if (selected.approval_gate.note) {
            metaParts.push(`Note: ${selected.approval_gate.note}`);
          }
          decisionMeta.textContent = metaParts.join('\u2003');
          gateBox.append(decisionMeta);
        }

        if (selectedIsSlurm) {
          const gateRes = document.createElement('div');
          gateRes.className = 'astro-orca-gate-slurm-res';
          gateRes.setAttribute('data-orca-gate-resource-summary', selected.id);
          gateRes.textContent = `Requested Cluster Allocation: ${formatSlurmResourceSummary(selected.slurm_spec)}`;
          gateBox.append(gateRes);

          const sbatchPreview = extractNodeSbatchPreview(selected);
          if (sbatchPreview) {
            const preLabel = document.createElement('div');
            preLabel.className = 'astro-orca-subhead';
            preLabel.textContent = 'Validated sbatch Script Preview';
            const pre = document.createElement('pre');
            pre.className = 'astro-orca-artifact-pre astro-orca-sbatch-pre';
            pre.tabIndex = 0;
            pre.setAttribute('aria-label', 'Validated sbatch script preview');
            pre.setAttribute('data-orca-gate-sbatch-preview', selected.id);
            pre.textContent = truncateHead(sbatchPreview, MAX_SBATCH_PREVIEW_CHARS);
            gateBox.append(preLabel, pre);
          }
        }

        if (selected.status === 'pending_approval') {
          const noteKey = `${dag.id}:${selected.id}`;
          const noteField = document.createElement('label');
          noteField.className = 'agent-ws-field';
          const noteSpan = document.createElement('span');
          noteSpan.textContent = 'Decision / Rejection Note (optional)';
          const noteInput = document.createElement('input');
          noteInput.type = 'text';
          noteInput.placeholder = 'Optional note recorded with this decision';
          noteInput.value = this.gateNotes.get(noteKey) ?? '';
          noteInput.setAttribute('data-orca-inspector-note', selected.id);
          noteInput.addEventListener('input', () => {
            this.gateNotes.set(noteKey, noteInput.value);
          });
          noteField.append(noteSpan, noteInput);
          gateBox.append(noteField);

          const btnRow = document.createElement('div');
          btnRow.className = 'agent-ws-card-actions';

          const approveBtn = document.createElement('button');
          approveBtn.type = 'button';
          approveBtn.className = 'agent-ws-btn is-primary';
          approveBtn.textContent = selectedIsSlurm
            ? 'Approve and Dispatch Slurm'
            : 'Approve and Resume';
          approveBtn.disabled = this.busy;
          approveBtn.setAttribute('data-orca-inspector-approve', selected.id);
          approveBtn.setAttribute(
            'data-tooltip',
            selectedIsSlurm
              ? 'Approve validated sbatch script and dispatch job via Slurm orchestrator'
              : 'Approve this human-in-the-loop gate and resume pipeline execution',
          );
          approveBtn.addEventListener('click', () => {
            void this.decideApproval(dag.id, selected.id, true);
          });

          const rejectBtn = document.createElement('button');
          rejectBtn.type = 'button';
          rejectBtn.className = 'agent-ws-btn is-danger';
          rejectBtn.textContent = 'Reject Gate';
          rejectBtn.disabled = this.busy;
          rejectBtn.setAttribute('data-orca-inspector-reject', selected.id);
          rejectBtn.setAttribute(
            'data-tooltip',
            'Reject this gate and mark the workflow failed',
          );
          rejectBtn.addEventListener('click', () => {
            void this.decideApproval(dag.id, selected.id, false);
          });

          btnRow.append(approveBtn, rejectBtn);
          gateBox.append(btnRow);
        }
        drawer.append(gateBox);
      }

      // Parameter Summary
      const paramEntries = Object.entries(selected.params ?? {});
      const paramHeading = document.createElement('h5');
      paramHeading.className = 'astro-orca-subhead';
      paramHeading.textContent = `Parameter Summary (${paramEntries.length})`;
      drawer.append(paramHeading);

      if (paramEntries.length === 0) {
        const noParams = document.createElement('p');
        noParams.className = 'astro-orca-muted';
        noParams.textContent = 'Using default tool parameters for this stage.';
        drawer.append(noParams);
      } else {
        const paramGrid = document.createElement('dl');
        paramGrid.className = 'astro-orca-param-grid';
        paramGrid.setAttribute('data-orca-param-summary', selected.id);
        for (const [key, value] of paramEntries) {
          const dt = document.createElement('dt');
          dt.textContent = key;
          const dd = document.createElement('dd');
          dd.textContent =
            typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
              ? String(value)
              : safePrettyJson(value, 500);
          paramGrid.append(dt, dd);
        }
        drawer.append(paramGrid);
      }

      // Upstream Handoff Artifacts
      const handoffHeading = document.createElement('h5');
      handoffHeading.className = 'astro-orca-subhead';
      handoffHeading.textContent = `Input Artifacts (${selected.input_artifacts.length})`;
      drawer.append(handoffHeading);

      if (selected.input_artifacts.length === 0) {
        const noneEl = document.createElement('p');
        noneEl.className = 'astro-orca-muted';
        noneEl.textContent = 'No upstream artifacts attached yet.';
        drawer.append(noneEl);
      } else {
        const list = document.createElement('ul');
        list.className = 'astro-orca-artifact-list';
        list.setAttribute('data-orca-input-artifacts', selected.id);
        for (const art of selected.input_artifacts) {
          const li = document.createElement('li');
          li.textContent = `${art.name} (${art.kind}, from ${art.node_id}): ${art.summary}`;
          list.append(li);
        }
        drawer.append(list);
      }

      // Output Artifact Inspector
      const outHeading = document.createElement('h5');
      outHeading.className = 'astro-orca-subhead';
      outHeading.textContent = 'Output Artifact';
      drawer.append(outHeading);

      if (selected.output_artifact) {
        const artSimulated = isSimulatedNodeArtifact(dag, selected);
        const artModeBadge = document.createElement('span');
        artModeBadge.className = `astro-orca-pill is-${artSimulated ? 'simulated-mode' : 'live-mode'}`;
        artModeBadge.setAttribute(
          'data-orca-artifact-mode-badge',
          artSimulated ? 'simulated' : 'live',
        );
        artModeBadge.textContent = artSimulated
          ? 'Simulated Artifact (synthetic preview)'
          : 'Live Execution Artifact';
        const summary = document.createElement('p');
        summary.className = 'astro-orca-muted';
        summary.textContent = `${selected.output_artifact.name} (${selected.output_artifact.mime_type}): ${selected.output_artifact.summary}`;
        const pre = document.createElement('pre');
        pre.className = 'astro-orca-artifact-pre';
        pre.tabIndex = 0;
        pre.setAttribute('aria-label', 'Node output artifact JSON preview');
        pre.setAttribute('data-orca-artifact-preview', selected.output_artifact.id);
        pre.textContent = safePrettyJson(selected.output_artifact.payload, MAX_ARTIFACT_PREVIEW_CHARS);
        drawer.append(artModeBadge, summary, pre);
      } else {
        const pendingOut = document.createElement('p');
        pendingOut.className = 'astro-orca-muted';
        pendingOut.textContent =
          'No output artifact produced yet. Run or approve this node to generate its science artifact.';
        drawer.append(pendingOut);
      }
    }

    // Execution Audit Log
    const logHeading = document.createElement('h5');
    logHeading.className = 'astro-orca-subhead';
    logHeading.textContent = `Execution Log (${dag.execution_log.length} events)`;
    drawer.append(logHeading);

    const logList = document.createElement('ul');
    logList.className = 'astro-orca-log-list';
    for (const entry of dag.execution_log.slice(-8).reverse()) {
      const li = document.createElement('li');
      const scope = entry.node_id ? `[${entry.node_id}] ` : '';
      li.textContent = `${scope}${entry.message}`;
      logList.append(li);
    }
    drawer.append(logList);

    return drawer;
  }
}
