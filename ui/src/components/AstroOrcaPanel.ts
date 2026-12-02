/**
 * Phase A5: Astro-Orca Multi-Agent Science DAG Orchestrator Panel.
 *
 * Interactive directed acyclic graph (DAG) workbench mounted inside the
 * `Orchestrator DAG` tab of `AgentDashboardModal`. Provides:
 * - Built-in astrophysics starter pipeline template picker.
 * - Layered SVG + tactile node-card interactive DAG graph with dependency arrows
 *   and status pills.
 * - One-click Approve / Reject controls on human-in-the-loop approval gates.
 * - Step-by-step upstream/downstream artifact handoff inspector and audit log.
 *
 * UI invariants enforced:
 * - Zero middle-dot or bullet separators, zero emojis.
 * - Single unified `data-tooltip` only (never native `title` or `data-tip`).
 * - WCAG 2.2 AA contrast using HaloSight Tactile Elevated CSS tokens.
 */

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

export interface DagLayoutResult {
  nodes: DagLayoutNode[];
  byId: Map<string, DagLayoutNode>;
  width: number;
  height: number;
  layerCount: number;
}

const NODE_CARD_W = 212;
const NODE_CARD_H = 104;
const LAYER_GAP_X = 68;
const ROW_GAP_Y = 28;
const GRAPH_PAD_X = 20;
const GRAPH_PAD_Y = 20;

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

export function isSlurmTargetedNode(
  node: Pick<DagNode, 'execution_target' | 'slurm_spec'>,
): boolean {
  return node.execution_target === 'slurm' || Boolean(node.slurm_spec);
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
 * Compute deterministic left-to-right topological layers and pixel coordinates
 * for rendering an interactive DAG graph with SVG dependency arrows.
 */
export function computeDagLayers(dag: WorkflowDag): DagLayoutResult {
  const depth = new Map<string, number>();
  const order =
    dag.topological_order.length === dag.nodes.length
      ? dag.topological_order
      : dag.nodes.map((n) => n.id);

  for (const id of order) {
    depth.set(id, 0);
  }
  for (const id of order) {
    const incoming = dag.edges.filter((e) => e.to === id);
    let maxParent = -1;
    for (const edge of incoming) {
      const parentDepth = depth.get(edge.from) ?? 0;
      if (parentDepth > maxParent) maxParent = parentDepth;
    }
    depth.set(id, maxParent + 1);
  }

  const nodeMap = new Map<string, DagNode>();
  for (const node of dag.nodes) {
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
  const totalHeight =
    GRAPH_PAD_Y * 2 + maxRows * NODE_CARD_H + Math.max(0, maxRows - 1) * ROW_GAP_Y;

  for (let layerIdx = 0; layerIdx <= maxLayer; layerIdx++) {
    const bucket = layers.get(layerIdx) ?? [];
    const colHeight =
      bucket.length * NODE_CARD_H + Math.max(0, bucket.length - 1) * ROW_GAP_Y;
    const startY = Math.max(GRAPH_PAD_Y, Math.round((totalHeight - colHeight) / 2));

    bucket.forEach((node, rowIdx) => {
      const x = GRAPH_PAD_X + layerIdx * (NODE_CARD_W + LAYER_GAP_X);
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
    width: totalWidth,
    height: totalHeight,
    layerCount,
  };
}

export interface AstroOrcaPanelOptions {
  apiBase?: string;
  fetchImpl?: typeof fetch;
  onNotify?: (title: string, subtitle?: string) => void;
  onDagCountChange?: (count: number) => void;
}

export class AstroOrcaPanel {
  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;
  private readonly onNotify?: (title: string, subtitle?: string) => void;
  private readonly onDagCountChange?: (count: number) => void;

  private containerEl: HTMLElement | null = null;
  private templates: DagTemplate[] = [];
  private dags: WorkflowDag[] = [];
  private selectedTemplateId = '';
  private activeDagId: string | null = null;
  private selectedNodeId: string | null = null;
  private busy = false;
  private errorMessage = '';
  private loadedOnce = false;
  private nodeSlurmStatus = new Map<string, NodeSlurmStatusResponse>();
  private loadingSlurmStatus = false;

  constructor(options: AstroOrcaPanelOptions = {}) {
    this.apiBase = (options.apiBase ?? '').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.onNotify = options.onNotify;
    this.onDagCountChange = options.onDagCountChange;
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

  async refreshNodeSlurmStatus(
    dagId: string,
    nodeId: string,
  ): Promise<NodeSlurmStatusResponse | null> {
    this.loadingSlurmStatus = true;
    this.render();
    try {
      const res = await this.fetchImpl(
        this.apiUrl(
          `/api/orchestrator/dags/${encodeURIComponent(dagId)}/nodes/${encodeURIComponent(nodeId)}/slurm-status`,
        ),
      );
      if (!res.ok) {
        this.errorMessage = `Failed to load Slurm status (HTTP ${res.status}).`;
        return null;
      }
      const data = (await res.json()) as NodeSlurmStatusResponse;
      this.nodeSlurmStatus.set(`${dagId}:${nodeId}`, data);
      return data;
    } catch {
      this.errorMessage = 'Network error querying node Slurm status.';
      return null;
    } finally {
      this.loadingSlurmStatus = false;
      this.render();
    }
  }

  mount(container: HTMLElement): void {
    this.containerEl = container;
    this.render();
    if (!this.loadedOnce) {
      void this.refresh();
    }
  }

  unmount(): void {
    this.containerEl = null;
  }

  async refresh(): Promise<void> {
    this.busy = true;
    this.errorMessage = '';
    this.render();
    try {
      const [tplRes, dagRes] = await Promise.all([
        this.fetchImpl(this.apiUrl('/api/orchestrator/templates')),
        this.fetchImpl(this.apiUrl('/api/orchestrator/dags')),
      ]);

      if (tplRes.ok) {
        const tplData = (await tplRes.json()) as { templates?: DagTemplate[] };
        this.templates = Array.isArray(tplData.templates) ? tplData.templates : [];
        if (!this.selectedTemplateId && this.templates.length > 0) {
          this.selectedTemplateId = this.templates[0].id;
        }
      } else {
        this.errorMessage = `Failed to load starter templates (HTTP ${tplRes.status}).`;
      }

      if (dagRes.ok) {
        const dagData = (await dagRes.json()) as { dags?: WorkflowDag[] };
        this.dags = Array.isArray(dagData.dags) ? dagData.dags : [];
        this.onDagCountChange?.(this.dags.length);
        if (this.activeDagId && !this.dags.some((d) => d.id === this.activeDagId)) {
          this.activeDagId = this.dags[0]?.id ?? null;
        } else if (!this.activeDagId && this.dags.length > 0) {
          this.activeDagId = this.dags[0].id;
        }
      } else {
        this.errorMessage = `Failed to load workflow DAGs (HTTP ${dagRes.status}).`;
      }

      this.loadedOnce = true;
    } catch {
      this.errorMessage = 'Unable to reach Astro-Orca orchestrator API.';
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private getActiveDag(): WorkflowDag | null {
    if (!this.activeDagId) return this.dags[0] ?? null;
    return this.dags.find((d) => d.id === this.activeDagId) ?? this.dags[0] ?? null;
  }

  private upsertDag(dag: WorkflowDag): void {
    const idx = this.dags.findIndex((d) => d.id === dag.id);
    if (idx >= 0) {
      this.dags[idx] = dag;
    } else {
      this.dags.unshift(dag);
    }
    this.activeDagId = dag.id;
    if (!this.selectedNodeId || !dag.nodes.some((n) => n.id === this.selectedNodeId)) {
      const pending = dag.nodes.find((n) => n.status === 'pending_approval');
      this.selectedNodeId = pending?.id ?? dag.nodes[0]?.id ?? null;
    }
    this.onDagCountChange?.(this.dags.length);
  }

  async instantiateTemplate(templateId: string): Promise<void> {
    if (!templateId || this.busy) return;
    this.busy = true;
    this.errorMessage = '';
    this.render();
    try {
      const res = await this.fetchImpl(this.apiUrl('/api/orchestrator/dags'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template_id: templateId }),
      });
      const body = (await res.json()) as { dag?: WorkflowDag; error?: string };
      if (!res.ok || !body.dag) {
        this.errorMessage = body.error ?? `Failed to create DAG (HTTP ${res.status}).`;
      } else {
        this.upsertDag(body.dag);
        this.onNotify?.('Workflow DAG Created', body.dag.name);
      }
    } catch {
      this.errorMessage = 'Network error creating workflow DAG.';
    } finally {
      this.busy = false;
      this.render();
    }
  }

  async runActiveDag(): Promise<void> {
    const dag = this.getActiveDag();
    if (!dag || this.busy) return;
    this.busy = true;
    this.errorMessage = '';
    this.render();
    try {
      const res = await this.fetchImpl(
        this.apiUrl(`/api/orchestrator/dags/${encodeURIComponent(dag.id)}/run`),
        { method: 'POST' },
      );
      const body = (await res.json()) as { dag?: WorkflowDag; error?: string };
      if (!res.ok || !body.dag) {
        this.errorMessage = body.error ?? `Failed to run DAG (HTTP ${res.status}).`;
      } else {
        this.upsertDag(body.dag);
        const pendingCount = countPendingApprovals(body.dag);
        if (pendingCount > 0) {
          this.onNotify?.(
            'Approval Gate Reached',
            `${body.dag.name} paused for human review`,
          );
        } else {
          this.onNotify?.('Workflow DAG Updated', formatWorkerStateLabel(body.dag.status));
        }
      }
    } catch {
      this.errorMessage = 'Network error running workflow DAG.';
    } finally {
      this.busy = false;
      this.render();
    }
  }

  async decideApproval(dagId: string, nodeId: string, approved: boolean): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.errorMessage = '';
    this.render();
    try {
      const res = await this.fetchImpl(
        this.apiUrl(
          `/api/orchestrator/dags/${encodeURIComponent(dagId)}/nodes/${encodeURIComponent(nodeId)}/approve`,
        ),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            approved,
            auto_resume: true,
            decided_by: 'astronomer',
          }),
        },
      );
      const body = (await res.json()) as { dag?: WorkflowDag; error?: string };
      if (!res.ok || !body.dag) {
        this.errorMessage = body.error ?? `Approval decision failed (HTTP ${res.status}).`;
      } else {
        this.upsertDag(body.dag);
        this.onNotify?.(
          approved ? 'Gate Approved' : 'Gate Rejected',
          `${nodeId} (${formatWorkerStateLabel(body.dag.status)})`,
        );
      }
    } catch {
      this.errorMessage = 'Network error submitting approval decision.';
    } finally {
      this.busy = false;
      this.render();
    }
  }

  async cancelActiveDag(): Promise<void> {
    const dag = this.getActiveDag();
    if (!dag || this.busy) return;
    this.busy = true;
    this.errorMessage = '';
    this.render();
    try {
      const res = await this.fetchImpl(
        this.apiUrl(`/api/orchestrator/dags/${encodeURIComponent(dag.id)}/cancel`),
        { method: 'POST' },
      );
      const body = (await res.json()) as { dag?: WorkflowDag; error?: string };
      if (!res.ok || !body.dag) {
        this.errorMessage = body.error ?? `Cancel failed (HTTP ${res.status}).`;
      } else {
        this.upsertDag(body.dag);
        this.onNotify?.('Workflow DAG Cancelled', body.dag.name);
      }
    } catch {
      this.errorMessage = 'Network error cancelling workflow DAG.';
    } finally {
      this.busy = false;
      this.render();
    }
  }

  render(): void {
    if (!this.containerEl) return;
    this.containerEl.innerHTML = '';

    const root = document.createElement('div');
    root.className = 'astro-orca-panel';
    root.setAttribute('data-astro-orca-panel', '');

    if (this.errorMessage) {
      const err = document.createElement('div');
      err.className = 'agent-ws-status is-error';
      err.setAttribute('role', 'alert');
      err.textContent = this.errorMessage;
      root.append(err);
    }

    root.append(this.buildTemplatePickerCard());

    const activeDag = this.getActiveDag();
    if (activeDag) {
      root.append(this.buildActiveDagCard(activeDag));
      root.append(this.buildInspectorCard(activeDag));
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

    this.containerEl.append(root);
  }

  private buildTemplatePickerCard(): HTMLElement {
    const card = document.createElement('section');
    card.className = 'agent-ws-form-card astro-orca-launcher';
    card.setAttribute('aria-label', 'Astrophysics Starter DAG Templates');

    const head = document.createElement('div');
    head.className = 'agent-ws-section-head';
    const h4 = document.createElement('h4');
    h4.textContent = 'Astro-Orca Multi-Agent Science DAG Orchestrator';
    const badge = document.createElement('span');
    badge.className = 'astro-orca-pill is-neutral';
    badge.textContent = `${this.templates.length} Starter Pipelines`;
    head.append(h4, badge);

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
      this.render();
    });
    tplField.append(tplLabel, tplSelect);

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
      void this.instantiateTemplate(this.selectedTemplateId);
    });

    row.append(tplField, createBtn);

    const selectedTpl = this.templates.find((t) => t.id === this.selectedTemplateId);
    const tplDesc = document.createElement('p');
    tplDesc.className = 'astro-orca-muted';
    tplDesc.textContent = selectedTpl
      ? `${selectedTpl.domain}: ${selectedTpl.description}`
      : 'Loading astrophysics DAG templates...';

    card.append(head, row, tplDesc);
    return card;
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

    const actions = document.createElement('div');
    actions.className = 'agent-ws-card-actions';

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
    cancelBtn.disabled =
      this.busy || dag.status === 'cancelled' || dag.status === 'completed';
    cancelBtn.setAttribute('data-orca-cancel', '');
    cancelBtn.setAttribute(
      'data-tooltip',
      'Cancel remaining uncompleted nodes in this workflow DAG',
    );
    cancelBtn.addEventListener('click', () => {
      void this.cancelActiveDag();
    });

    actions.append(runBtn, cancelBtn);
    head.append(left, actions);
    card.append(head);

    // Interactive SVG + Node Graph Viewport
    const layout = computeDagLayers(dag);
    const viewport = document.createElement('div');
    viewport.className = 'astro-orca-graph-viewport';
    viewport.setAttribute('data-orca-graph', '');

    const stage = document.createElement('div');
    stage.className = 'astro-orca-graph-stage';
    stage.style.width = `${layout.width}px`;
    stage.style.height = `${layout.height}px`;

    // SVG dependency arrows layer
    const svgNs = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('class', 'astro-orca-edges-svg');
    svg.setAttribute('width', String(layout.width));
    svg.setAttribute('height', String(layout.height));
    svg.setAttribute('viewBox', `0 0 ${layout.width} ${layout.height}`);
    svg.setAttribute('aria-hidden', 'true');

    const defs = document.createElementNS(svgNs, 'defs');
    const marker = document.createElementNS(svgNs, 'marker');
    marker.setAttribute('id', `orca-arrow-${dag.id}`);
    marker.setAttribute('viewBox', '0 0 10 10');
    marker.setAttribute('refX', '9');
    marker.setAttribute('refY', '5');
    marker.setAttribute('markerWidth', '7');
    marker.setAttribute('markerHeight', '7');
    marker.setAttribute('orient', 'auto-start-reverse');
    const arrowPath = document.createElementNS(svgNs, 'path');
    arrowPath.setAttribute('d', 'M 0 1 L 10 5 L 0 9 z');
    arrowPath.setAttribute('fill', 'currentColor');
    marker.append(arrowPath);
    defs.append(marker);
    svg.append(defs);

    for (const edge of dag.edges) {
      const fromPos = layout.byId.get(edge.from);
      const toPos = layout.byId.get(edge.to);
      if (!fromPos || !toPos) continue;

      const x1 = fromPos.x + fromPos.width;
      const y1 = fromPos.y + Math.round(fromPos.height / 2);
      const x2 = toPos.x - 4;
      const y2 = toPos.y + Math.round(toPos.height / 2);
      const midX = Math.round((x1 + x2) / 2);

      const path = document.createElementNS(svgNs, 'path');
      path.setAttribute('d', `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`);
      const edgeActive = fromPos.node.status === 'completed';
      path.setAttribute(
        'class',
        edgeActive ? 'astro-orca-edge is-active' : 'astro-orca-edge',
      );
      path.setAttribute('marker-end', `url(#orca-arrow-${dag.id})`);
      svg.append(path);
    }

    stage.append(svg);

    // Interactive DAG Node Cards
    for (const item of layout.nodes) {
      const node = item.node;
      const isSelected = this.selectedNodeId === node.id;
      const nodeEl = document.createElement('div');
      nodeEl.className = `astro-orca-node is-${node.status}${isSelected ? ' is-selected' : ''}`;
      nodeEl.style.left = `${item.x}px`;
      nodeEl.style.top = `${item.y}px`;
      nodeEl.style.width = `${item.width}px`;
      nodeEl.style.minHeight = `${item.height}px`;
      nodeEl.tabIndex = 0;
      nodeEl.setAttribute('role', 'button');
      nodeEl.setAttribute('data-orca-node-id', node.id);
      nodeEl.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      nodeEl.setAttribute(
        'data-tooltip',
        `${node.label} (${node.tool}): ${formatNodeStatusLabel(node.status)}`,
      );

      nodeEl.addEventListener('click', () => {
        this.selectedNodeId = node.id;
        this.render();
      });
      nodeEl.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          this.selectedNodeId = node.id;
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

      const roleEl = document.createElement('div');
      roleEl.className = 'astro-orca-node-role';
      roleEl.textContent = node.role;

      nodeEl.append(topRow, labelEl, roleEl);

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
        nodeEl.append(slurmMeta);
      }

      // One-click Approve / Reject controls directly on gated nodes awaiting review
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
    }

    viewport.append(stage);
    card.append(viewport);
    return card;
  }

  private buildInspectorCard(dag: WorkflowDag): HTMLElement {
    const card = document.createElement('section');
    card.className = 'agent-ws-card astro-orca-inspector';
    card.setAttribute('aria-label', 'Node and Artifact Inspector');

    const selected =
      dag.nodes.find((n) => n.id === this.selectedNodeId) ?? dag.nodes[0] ?? null;

    const head = document.createElement('div');
    head.className = 'agent-ws-section-head';
    const h4 = document.createElement('h4');
    h4.textContent = selected
      ? `Step Inspector: ${selected.label}`
      : 'Step Inspector';
    head.append(h4);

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
      head.append(headBadges);
    }
    card.append(head);

    if (selected) {
      const desc = document.createElement('p');
      desc.className = 'astro-orca-muted';
      desc.textContent = selected.description || `Tool: ${selected.tool}`;
      card.append(desc);

      const selectedIsSlurm = isSlurmTargetedNode(selected);
      if (selectedIsSlurm) {
        const slurmBar = document.createElement('div');
        slurmBar.className = 'astro-orca-slurm-bar';
        slurmBar.setAttribute('data-orca-inspector-slurm-summary', selected.id);

        const summaryText = document.createElement('div');
        summaryText.className = 'astro-orca-slurm-bar-text';
        const jobPart = selected.slurm_job_id
          ? ` | Job ID: ${selected.slurm_job_id}`
          : '';
        const statusPart = selected.slurm_status
          ? ` | Status: ${selected.slurm_status}`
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

        slurmBar.append(summaryText, refreshSlurmBtn);
        card.append(slurmBar);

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
            logPre.textContent = live.stdout_tail;
            liveBox.append(logPre);
          }
          card.append(liveBox);
        }
      }

      if (selected.approval_gate) {
        const gateBox = document.createElement('div');
        gateBox.className = 'astro-orca-gate-box';
        const gateTitle = document.createElement('strong');
        gateTitle.textContent = selectedIsSlurm
          ? `Slurm HPC Approval Gate (${selected.approval_gate.status})`
          : `Human Approval Gate (${selected.approval_gate.status})`;
        const gatePrompt = document.createElement('p');
        gatePrompt.textContent = selected.approval_gate.prompt;
        gateBox.append(gateTitle, gatePrompt);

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
            pre.setAttribute('data-orca-gate-sbatch-preview', selected.id);
            pre.textContent = sbatchPreview;
            gateBox.append(preLabel, pre);
          }
        }

        if (selected.status === 'pending_approval') {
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
        card.append(gateBox);
      }

      // Upstream Handoff Artifacts
      const handoffHeading = document.createElement('h5');
      handoffHeading.className = 'astro-orca-subhead';
      handoffHeading.textContent = `Upstream Handoff Artifacts (${selected.input_artifacts.length})`;
      card.append(handoffHeading);

      if (selected.input_artifacts.length === 0) {
        const noneEl = document.createElement('p');
        noneEl.className = 'astro-orca-muted';
        noneEl.textContent = 'No upstream artifacts attached yet.';
        card.append(noneEl);
      } else {
        const list = document.createElement('ul');
        list.className = 'astro-orca-artifact-list';
        for (const art of selected.input_artifacts) {
          const li = document.createElement('li');
          li.textContent = `${art.name} (from ${art.node_id}): ${art.summary}`;
          list.append(li);
        }
        card.append(list);
      }

      // Output Artifact Inspector
      const outHeading = document.createElement('h5');
      outHeading.className = 'astro-orca-subhead';
      outHeading.textContent = 'Output Artifact';
      card.append(outHeading);

      if (selected.output_artifact) {
        const summary = document.createElement('p');
        summary.className = 'astro-orca-muted';
        summary.textContent = `${selected.output_artifact.name}: ${selected.output_artifact.summary}`;
        const pre = document.createElement('pre');
        pre.className = 'astro-orca-artifact-pre';
        pre.setAttribute('data-orca-artifact-preview', selected.output_artifact.id);
        pre.textContent = JSON.stringify(selected.output_artifact.payload, null, 2);
        card.append(summary, pre);
      } else {
        const pendingOut = document.createElement('p');
        pendingOut.className = 'astro-orca-muted';
        pendingOut.textContent =
          'No output artifact produced yet. Run or approve this node to generate its science artifact.';
        card.append(pendingOut);
      }
    }

    // Execution Audit Log
    const logHeading = document.createElement('h5');
    logHeading.className = 'astro-orca-subhead';
    logHeading.textContent = `Execution Log (${dag.execution_log.length} events)`;
    card.append(logHeading);

    const logList = document.createElement('ul');
    logList.className = 'astro-orca-log-list';
    for (const entry of dag.execution_log.slice(-8).reverse()) {
      const li = document.createElement('li');
      const scope = entry.node_id ? `[${entry.node_id}] ` : '';
      li.textContent = `${scope}${entry.message}`;
      logList.append(li);
    }
    card.append(logList);

    return card;
  }
}
