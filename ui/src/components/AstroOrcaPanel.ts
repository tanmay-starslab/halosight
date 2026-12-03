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
  private activeAbort: AbortController | null = null;
  private activeKind: 'refresh' | 'mutation' | null = null;
  private requestSeq = 0;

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

  mount(container: HTMLElement): void {
    this.containerEl = container;
    this.render();
    if (!this.loadedOnce) {
      void this.refresh();
    }
  }

  unmount(): void {
    this.requestSeq += 1;
    this.activeAbort?.abort();
    this.activeAbort = null;
    this.activeKind = null;
    this.busy = false;
    this.containerEl = null;
  }

  async refresh(): Promise<void> {
    if (this.activeKind === 'mutation') return;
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
        this.fetchImpl(this.apiUrl('/api/orchestrator/templates'), { signal: ctrl.signal }),
        this.fetchImpl(this.apiUrl('/api/orchestrator/dags'), { signal: ctrl.signal }),
      ]);
      if (seq !== this.requestSeq || ctrl.signal.aborted) return;

      const errors: string[] = [];
      let tplOk = false;
      let dagOk = false;

      if (tplRes.ok) {
        const tplData = (await tplRes.json().catch(() => null)) as { templates?: DagTemplate[] } | null;
        if (seq !== this.requestSeq || ctrl.signal.aborted) return;
        if (tplData && typeof tplData === 'object') {
          this.templates = Array.isArray(tplData.templates) ? tplData.templates : [];
          if (!this.selectedTemplateId && this.templates.length > 0) {
            this.selectedTemplateId = this.templates[0].id;
          }
          tplOk = true;
        } else {
          errors.push('Failed to parse starter templates response.');
        }
      } else {
        errors.push(`Failed to load starter templates (HTTP ${tplRes.status}).`);
      }

      if (dagRes.ok) {
        const dagData = (await dagRes.json().catch(() => null)) as { dags?: WorkflowDag[] } | null;
        if (seq !== this.requestSeq || ctrl.signal.aborted) return;
        if (dagData && typeof dagData === 'object') {
          this.dags = Array.isArray(dagData.dags) ? dagData.dags : [];
          this.onDagCountChange?.(this.dags.length);
          if (this.activeDagId && !this.dags.some((d) => d.id === this.activeDagId)) {
            this.activeDagId = this.dags[0]?.id ?? null;
          } else if (!this.activeDagId && this.dags.length > 0) {
            this.activeDagId = this.dags[0].id;
          }
          dagOk = true;
        } else {
          errors.push('Failed to parse workflow DAGs response.');
        }
      } else {
        errors.push(`Failed to load workflow DAGs (HTTP ${dagRes.status}).`);
      }

      this.errorMessage = errors.join(' ');
      if (tplOk && dagOk) {
        this.loadedOnce = true;
      }
    } catch {
      if (seq !== this.requestSeq || ctrl.signal.aborted) return;
      this.errorMessage = 'Unable to reach Astro-Orca orchestrator API.';
    } finally {
      if (seq === this.requestSeq && !ctrl.signal.aborted) {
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
    const ctrl = new AbortController();
    const seq = ++this.requestSeq;
    this.activeAbort = ctrl;
    this.activeKind = 'mutation';
    this.busy = true;
    this.errorMessage = '';
    this.render();
    try {
      const res = await this.fetchImpl(this.apiUrl('/api/orchestrator/dags'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ template_id: templateId }),
        signal: ctrl.signal,
      });
      if (seq !== this.requestSeq || ctrl.signal.aborted) return;
      const body = (await res.json().catch(() => ({}))) as { dag?: WorkflowDag; error?: string };
      if (seq !== this.requestSeq || ctrl.signal.aborted) return;
      if (!res.ok || !body.dag) {
        this.errorMessage = body.error ?? `Failed to create DAG (HTTP ${res.status}).`;
      } else {
        this.upsertDag(body.dag);
        this.onNotify?.('Workflow DAG Created', body.dag.name);
      }
    } catch {
      if (seq !== this.requestSeq || ctrl.signal.aborted) return;
      this.errorMessage = 'Network error creating workflow DAG.';
    } finally {
      if (seq === this.requestSeq && !ctrl.signal.aborted) {
        this.busy = false;
        this.activeKind = null;
        this.activeAbort = null;
        this.render();
      }
    }
  }

  async runActiveDag(): Promise<void> {
    const dag = this.getActiveDag();
    if (!dag || this.busy) return;
    const ctrl = new AbortController();
    const seq = ++this.requestSeq;
    this.activeAbort = ctrl;
    this.activeKind = 'mutation';
    this.busy = true;
    this.errorMessage = '';
    this.render();
    try {
      const res = await this.fetchImpl(
        this.apiUrl(`/api/orchestrator/dags/${encodeURIComponent(dag.id)}/run`),
        { method: 'POST', signal: ctrl.signal },
      );
      if (seq !== this.requestSeq || ctrl.signal.aborted) return;
      const body = (await res.json().catch(() => ({}))) as { dag?: WorkflowDag; error?: string };
      if (seq !== this.requestSeq || ctrl.signal.aborted) return;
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
      if (seq !== this.requestSeq || ctrl.signal.aborted) return;
      this.errorMessage = 'Network error running workflow DAG.';
    } finally {
      if (seq === this.requestSeq && !ctrl.signal.aborted) {
        this.busy = false;
        this.activeKind = null;
        this.activeAbort = null;
        this.render();
      }
    }
  }

  async decideApproval(dagId: string, nodeId: string, approved: boolean): Promise<void> {
    if (this.busy) return;
    const ctrl = new AbortController();
    const seq = ++this.requestSeq;
    this.activeAbort = ctrl;
    this.activeKind = 'mutation';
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
          signal: ctrl.signal,
        },
      );
      if (seq !== this.requestSeq || ctrl.signal.aborted) return;
      const body = (await res.json().catch(() => ({}))) as { dag?: WorkflowDag; error?: string };
      if (seq !== this.requestSeq || ctrl.signal.aborted) return;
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
      if (seq !== this.requestSeq || ctrl.signal.aborted) return;
      this.errorMessage = 'Network error submitting approval decision.';
    } finally {
      if (seq === this.requestSeq && !ctrl.signal.aborted) {
        this.busy = false;
        this.activeKind = null;
        this.activeAbort = null;
        this.render();
      }
    }
  }

  async cancelActiveDag(): Promise<void> {
    const dag = this.getActiveDag();
    if (!dag || this.busy) return;
    const ctrl = new AbortController();
    const seq = ++this.requestSeq;
    this.activeAbort = ctrl;
    this.activeKind = 'mutation';
    this.busy = true;
    this.errorMessage = '';
    this.render();
    try {
      const res = await this.fetchImpl(
        this.apiUrl(`/api/orchestrator/dags/${encodeURIComponent(dag.id)}/cancel`),
        { method: 'POST', signal: ctrl.signal },
      );
      if (seq !== this.requestSeq || ctrl.signal.aborted) return;
      const body = (await res.json().catch(() => ({}))) as { dag?: WorkflowDag; error?: string };
      if (seq !== this.requestSeq || ctrl.signal.aborted) return;
      if (!res.ok || !body.dag) {
        this.errorMessage = body.error ?? `Cancel failed (HTTP ${res.status}).`;
      } else {
        this.upsertDag(body.dag);
        this.onNotify?.('Workflow DAG Cancelled', body.dag.name);
      }
    } catch {
      if (seq !== this.requestSeq || ctrl.signal.aborted) return;
      this.errorMessage = 'Network error cancelling workflow DAG.';
    } finally {
      if (seq === this.requestSeq && !ctrl.signal.aborted) {
        this.busy = false;
        this.activeKind = null;
        this.activeAbort = null;
        this.render();
      }
    }
  }

  private captureFocusSelector(container: HTMLElement): string | null {
    if (typeof document === 'undefined') return null;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || typeof container.contains !== 'function' || !container.contains(active)) {
      return null;
    }
    const esc = (v: string) =>
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(v)
        : v.replace(/["\\]/g, '\\$&');
    const nodeSelect = active.getAttribute('data-orca-node-select');
    if (nodeSelect) return `[data-orca-node-select="${esc(nodeSelect)}"]`;
    const nodeId = active.getAttribute('data-orca-node-id');
    if (nodeId) return `[data-orca-node-select="${esc(nodeId)}"]`;
    if (active.hasAttribute('data-orca-template-select')) return '[data-orca-template-select]';
    if (active.hasAttribute('data-orca-dag-select')) return '[data-orca-dag-select]';
    if (active.hasAttribute('data-orca-refresh')) return '[data-orca-refresh]';
    if (active.hasAttribute('data-orca-instantiate')) return '[data-orca-instantiate]';
    if (active.hasAttribute('data-orca-run')) return '[data-orca-run]';
    if (active.hasAttribute('data-orca-cancel')) return '[data-orca-cancel]';
    return null;
  }

  render(): void {
    if (!this.containerEl) return;
    const focusSelector = this.captureFocusSelector(this.containerEl);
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

    if (focusSelector && typeof this.containerEl.querySelector === 'function') {
      const target = this.containerEl.querySelector<HTMLElement>(focusSelector);
      if (target && typeof target.focus === 'function' && !(target as HTMLButtonElement).disabled) {
        try {
          target.focus({ preventScroll: true });
        } catch {
          // Ignore focus errors in non-interactive environments
        }
      }
    }
  }

  private buildTemplatePickerCard(): HTMLElement {
    const card = document.createElement('section');
    card.className = 'agent-ws-form-card astro-orca-launcher';
    card.setAttribute('aria-label', 'Astrophysics Starter DAG Templates');

    const head = document.createElement('div');
    head.className = 'agent-ws-section-head';
    const h4 = document.createElement('h4');
    h4.textContent = 'Astro-Orca Multi-Agent Science DAG Orchestrator';
    const headActions = document.createElement('div');
    headActions.className = 'agent-ws-card-actions';
    const badge = document.createElement('span');
    badge.className = 'astro-orca-pill is-neutral';
    badge.textContent = `${this.templates.length} Starter Pipelines`;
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
    headActions.append(badge, refreshBtn);
    head.append(h4, headActions);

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
      : this.busy
        ? 'Loading astrophysics DAG templates...'
        : 'No starter templates available.';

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
      const nodeEl = document.createElement('article');
      nodeEl.className = `astro-orca-node is-${node.status}${isSelected ? ' is-selected' : ''}`;
      nodeEl.style.left = `${item.x}px`;
      nodeEl.style.top = `${item.y}px`;
      nodeEl.style.width = `${item.width}px`;
      nodeEl.style.minHeight = `${item.height}px`;
      nodeEl.setAttribute('data-orca-node-id', node.id);

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'astro-orca-node-select';
      selectBtn.setAttribute('data-orca-node-select', node.id);
      selectBtn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      selectBtn.setAttribute(
        'data-tooltip',
        `${node.label} (${node.tool}): ${formatNodeStatusLabel(node.status)}`,
      );
      selectBtn.addEventListener('click', () => {
        this.selectedNodeId = node.id;
        this.render();
      });

      const topRow = document.createElement('div');
      topRow.className = 'astro-orca-node-top';
      const toolTag = document.createElement('span');
      toolTag.className = 'astro-orca-tool-tag';
      toolTag.textContent = node.tool;
      const pill = document.createElement('span');
      pill.className = `astro-orca-pill is-${node.status}`;
      pill.textContent = formatNodeStatusLabel(node.status);
      topRow.append(toolTag, pill);

      const labelEl = document.createElement('div');
      labelEl.className = 'astro-orca-node-label';
      labelEl.textContent = node.label;

      const roleEl = document.createElement('div');
      roleEl.className = 'astro-orca-node-role';
      roleEl.textContent = node.role;

      selectBtn.append(topRow, labelEl, roleEl);
      nodeEl.append(selectBtn);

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
      const workerPill = document.createElement('span');
      workerPill.className = `astro-orca-pill is-${selected.worker_state}`;
      workerPill.textContent = `Worker: ${formatWorkerStateLabel(selected.worker_state)}`;
      head.append(workerPill);
    }
    card.append(head);

    if (selected) {
      const desc = document.createElement('p');
      desc.className = 'astro-orca-muted';
      desc.textContent = selected.description || `Tool: ${selected.tool}`;
      card.append(desc);

      if (selected.error && selected.error.trim()) {
        const nodeErr = document.createElement('div');
        nodeErr.className = 'agent-ws-status is-error';
        nodeErr.setAttribute('role', 'alert');
        nodeErr.setAttribute('data-orca-node-error', selected.id);
        nodeErr.textContent = selected.error;
        card.append(nodeErr);
      }

      if (selected.approval_gate) {
        const gateBox = document.createElement('div');
        gateBox.className = 'astro-orca-gate-box';
        const gateTitle = document.createElement('strong');
        gateTitle.textContent = `Human Approval Gate (${selected.approval_gate.status})`;
        const gatePrompt = document.createElement('p');
        gatePrompt.textContent = selected.approval_gate.prompt;
        gateBox.append(gateTitle, gatePrompt);

        if (selected.status === 'pending_approval') {
          const btnRow = document.createElement('div');
          btnRow.className = 'agent-ws-card-actions';

          const approveBtn = document.createElement('button');
          approveBtn.type = 'button';
          approveBtn.className = 'agent-ws-btn is-primary';
          approveBtn.textContent = 'Approve and Resume';
          approveBtn.disabled = this.busy;
          approveBtn.setAttribute('data-orca-inspector-approve', selected.id);
          approveBtn.setAttribute(
            'data-tooltip',
            'Approve this human-in-the-loop gate and resume pipeline execution',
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
