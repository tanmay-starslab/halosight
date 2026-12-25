import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  AstroOrcaPanel,
  buildForkSubgraphRequest,
  classifyEdgeState,
  collectDownstreamNodeIds,
  computeBezierEdgePath,
  computeDagLayers,
  countPendingApprovals,
  estimateGateResourceImpact,
  extractNodeSbatchPreview,
  formatElapsedTime,
  formatNodeStatusLabel,
  formatSlurmResourceSummary,
  formatWorkerStateLabel,
  isSlurmTargetedNode,
  resolveKeyboardNextNodeId,
  type DagTemplate,
  type NodeSlurmStatusResponse,
  type WorkflowDag,
} from '../AstroOrcaPanel';
import { FloatingWindowManager } from '../FloatingWindowManager';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

class FakeComment {
  readonly nodeType = 8;
  parentNode: FakeDomElement | null = null;
  constructor(public data: string) {}
}

class FakeDomElement {
  readonly nodeType = 1;
  tagName: string;
  id = '';
  className = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  children: Array<FakeDomElement | FakeComment> = [];
  parentNode: FakeDomElement | null = null;
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  tabIndex = 0;
  hidden = false;
  disabled = false;
  selected = false;
  value = '';
  type = '';
  textContent = '';
  focused = false;
  private _innerHTML = '';

  classList = {
    set: new Set<string>(),
    add: (...cls: string[]) => {
      cls.forEach((c) => this.classList.set.add(c));
      this.className = Array.from(this.classList.set).join(' ');
    },
    remove: (...cls: string[]) => {
      cls.forEach((c) => this.classList.set.delete(c));
      this.className = Array.from(this.classList.set).join(' ');
    },
    contains: (c: string) => this.classList.set.has(c) || this.className.split(/\s+/).includes(c),
    toggle: (c: string, force?: boolean) => {
      const next = force ?? !this.classList.set.has(c);
      if (next) this.classList.set.add(c);
      else this.classList.set.delete(c);
      this.className = Array.from(this.classList.set).join(' ');
      return next;
    },
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get innerHTML(): string {
    return this._innerHTML;
  }

  set innerHTML(val: string) {
    this._innerHTML = val;
    if (val === '') {
      this.children = [];
    }
  }

  get isConnected(): boolean {
    let cur: FakeDomElement | null = this;
    while (cur) {
      if (cur.tagName === 'BODY' || cur.tagName === 'HTML') return true;
      cur = cur.parentNode;
    }
    return false;
  }

  append(...nodes: Array<FakeDomElement | FakeComment>): void {
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  appendChild<T extends FakeDomElement | FakeComment>(child: T): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore<T extends FakeDomElement | FakeComment>(
    child: T,
    ref: FakeDomElement | FakeComment | null,
  ): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    if (!ref) {
      this.children.push(child);
      return child;
    }
    const idx = this.children.indexOf(ref);
    if (idx === -1) this.children.push(child);
    else this.children.splice(idx, 0, child);
    return child;
  }

  removeChild<T extends FakeDomElement | FakeComment>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove(): void {
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'class') this.className = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    this.listeners.set(
      type,
      arr.filter((f) => f !== fn),
    );
  }

  focus(): void {
    this.focused = true;
  }

  dispatch(type: string, ev: Record<string, unknown> = {}): void {
    const eventObj = {
      type,
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      ...ev,
    };
    const handlers = this.listeners.get(type) ?? [];
    for (const h of handlers) {
      h(eventObj);
    }
  }

  findAll(predicate: (el: FakeDomElement) => boolean): FakeDomElement[] {
    const out: FakeDomElement[] = [];
    const walk = (node: FakeDomElement) => {
      for (const child of node.children) {
        if (child instanceof FakeDomElement) {
          if (predicate(child)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeDomElement | null {
    const attrEq = selector.match(/^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/);
    if (attrEq) {
      const [, attr, val] = attrEq;
      return this.findAll((el) => el.getAttribute(attr) === val)[0] ?? null;
    }
    const attrOnly = selector.match(/^\[([a-zA-Z0-9_-]+)\]$/);
    if (attrOnly) {
      const [, attr] = attrOnly;
      return this.findAll((el) => el.hasAttribute(attr))[0] ?? null;
    }
    return null;
  }
}

function installFakeDom(): { body: FakeDomElement; restore: () => void } {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;
  const body = new FakeDomElement('body');
  const fakeDoc = {
    body,
    activeElement: null,
    createElement: (tag: string) => new FakeDomElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeDomElement(tag),
    createComment: (data: string) => new FakeComment(data),
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: (sel: string) => body.querySelector(sel),
  };
  const fakeWin = {
    innerWidth: 1440,
    innerHeight: 900,
    location: { href: 'http://127.0.0.1:8790/' },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).HTMLElement = FakeDomElement;
  return {
    body,
    restore: () => {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
      if (prevHtmlEl === undefined) delete (globalThis as Record<string, unknown>).HTMLElement;
      else (globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl;
    },
  };
}

let cleanupDom: (() => void) | null = null;
afterEach(() => {
  cleanupDom?.();
  cleanupDom = null;
});

function sampleDag(): WorkflowDag {
  return {
    id: 'dag-0001',
    name: 'CGM Sightline-to-Voigt-to-CLOUDY Pipeline',
    description: 'End-to-end CGM sightline pipeline',
    template_id: 'cgm-sightline-voigt-cloudy',
    status: 'waiting_approval',
    worker_state: 'waiting_approval',
    topological_order: [
      'yt-ray',
      'trident-cos',
      'voigtfit-components',
      'cloudy-ionization',
      'publication-figure',
    ],
    ready_nodes: [],
    execution_log: [
      {
        timestamp_ms: 1000,
        node_id: 'voigtfit-components',
        event: 'pending_approval',
        message: 'Paused at approval gate',
      },
    ],
    created_at_ms: 1000,
    updated_at_ms: 5200,
    edges: [
      { from: 'yt-ray', to: 'trident-cos', artifact_key: 'sightline_ray_profile' },
      { from: 'trident-cos', to: 'voigtfit-components', artifact_key: 'synthetic_cos_spectrum' },
      { from: 'voigtfit-components', to: 'cloudy-ionization', artifact_key: 'voigt_component_table' },
      { from: 'voigtfit-components', to: 'publication-figure', artifact_key: 'voigt_overlay_curves' },
      { from: 'cloudy-ionization', to: 'publication-figure', artifact_key: 'cloudy_posterior_contours' },
    ],
    nodes: [
      {
        id: 'yt-ray',
        label: 'yt LightRay Extraction',
        tool: 'yt',
        role: 'Simulation Ray Worker',
        description: 'Cast sightline',
        params: { impact_kpc: 45, redshift: 0.25 },
        status: 'completed',
        worker_state: 'completed',
        approval_gate: null,
        started_at_ms: 1000,
        completed_at_ms: 2450,
        input_artifacts: [],
        output_artifact: {
          id: 'art-1',
          node_id: 'yt-ray',
          name: 'yt-ray-profile.json',
          kind: 'ray_profile',
          mime_type: 'application/json',
          summary: 'Extracted ray profile',
          payload: { cells: 240 },
          produced_at_ms: 2450,
        },
      },
      {
        id: 'trident-cos',
        label: 'Trident COS Spectrum',
        tool: 'trident',
        role: 'Synthetic Spectrograph Worker',
        description: 'Synthesize COS spectrum',
        params: { instrument: 'COS-G130M', snr: 25 },
        status: 'completed',
        worker_state: 'completed',
        approval_gate: null,
        started_at_ms: 2500,
        completed_at_ms: 4200,
        input_artifacts: [
          {
            id: 'art-1',
            node_id: 'yt-ray',
            name: 'yt-ray-profile.json',
            kind: 'ray_profile',
            mime_type: 'application/json',
            summary: 'Extracted ray profile',
            payload: { cells: 240 },
            produced_at_ms: 2450,
          },
        ],
        output_artifact: null,
      },
      {
        id: 'voigtfit-components',
        label: 'VoigtFit Components',
        tool: 'voigtfit',
        role: 'Line Profile Fitter',
        description: 'Fit Voigt components',
        params: { ions: ['H I', 'O VI'], max_components: 4 },
        status: 'pending_approval',
        worker_state: 'waiting_approval',
        approval_gate: {
          required: true,
          prompt: 'Review Voigt components before CLOUDY inversion.',
          status: 'pending',
        },
        started_at_ms: 4300,
        completed_at_ms: null,
        input_artifacts: [
          {
            id: 'art-2',
            node_id: 'trident-cos',
            name: 'cos-spectrum.fits',
            kind: 'spectrum',
            mime_type: 'application/fits',
            summary: 'Synthetic COS G130M spectrum',
            payload: { snr: 25 },
            produced_at_ms: 4200,
          },
        ],
        output_artifact: null,
      },
      {
        id: 'cloudy-ionization',
        label: 'CLOUDY Ionization Model',
        tool: 'cloudy',
        role: 'Photoionization Solver',
        description: 'Run CLOUDY inversion',
        params: { uvb: 'HM12', grid_points: 128 },
        status: 'pending',
        worker_state: 'idle',
        approval_gate: null,
        input_artifacts: [],
        output_artifact: null,
      },
      {
        id: 'publication-figure',
        label: 'Publication Figure',
        tool: 'figure',
        role: 'Publication Composer',
        description: 'Assemble figure',
        params: { format: 'pdf' },
        status: 'pending',
        worker_state: 'idle',
        approval_gate: null,
        input_artifacts: [],
        output_artifact: null,
      },
    ],
  };
}

describe('AstroOrcaPanel (Phase C3 Visual Science DAG Studio)', () => {
  it('computes left-to-right topological DAG layers and layer headers respecting longest-path depth', () => {
    const dag = sampleDag();
    const layout = computeDagLayers(dag);

    assert.equal(layout.nodes.length, 5);
    assert.equal(layout.layerCount, 5);
    assert.equal(layout.layers.length, 5);
    assert.equal(layout.byId.get('yt-ray')?.layer, 0);
    assert.equal(layout.byId.get('trident-cos')?.layer, 1);
    assert.equal(layout.byId.get('voigtfit-components')?.layer, 2);
    assert.equal(layout.byId.get('cloudy-ionization')?.layer, 3);
    assert.equal(layout.byId.get('publication-figure')?.layer, 4);
    assert.deepEqual(layout.layers[0].nodeIds, ['yt-ray']);
    assert.deepEqual(layout.layers[4].nodeIds, ['publication-figure']);
    assert.ok(layout.width > 1000, 'layout width should span all 5 layers');
    assert.ok(layout.height >= 144, 'layout height should fit node card plus header and padding');
  });

  it('computes curved Bezier dependency paths and classifies active/flowing/highlighted edges', () => {
    const dag = sampleDag();
    const layout = computeDagLayers(dag);
    const fromPos = layout.byId.get('trident-cos')!;
    const toPos = layout.byId.get('voigtfit-components')!;

    const path = computeBezierEdgePath(fromPos, toPos);
    assert.match(path, /^M \d+ \d+ C \d+ \d+, \d+ \d+, \d+ \d+$/);

    // Completed -> pending_approval edge should be active + flowing + highlighted when selected
    const gateEdge = classifyEdgeState(fromPos.node, toPos.node, 'voigtfit-components');
    assert.equal(gateEdge.active, true);
    assert.equal(gateEdge.flowing, true);
    assert.equal(gateEdge.highlighted, true);
    assert.ok(gateEdge.className.includes('is-flowing'));
    assert.ok(gateEdge.className.includes('is-highlighted'));

    // Pending -> pending edge should be idle
    const pendingEdge = classifyEdgeState(
      layout.byId.get('cloudy-ionization')!.node,
      layout.byId.get('publication-figure')!.node,
      'yt-ray',
    );
    assert.equal(pendingEdge.active, false);
    assert.equal(pendingEdge.flowing, false);
    assert.equal(pendingEdge.highlighted, false);
  });

  it('formats worker states, node statuses, pending approval counts, and elapsed time', () => {
    const dag = sampleDag();
    assert.equal(countPendingApprovals(dag), 1);
    assert.equal(countPendingApprovals(null), 0);
    assert.equal(formatWorkerStateLabel('waiting_approval'), 'Waiting Approval');
    assert.equal(formatWorkerStateLabel('completed'), 'Completed');
    assert.equal(formatNodeStatusLabel('pending_approval'), 'Pending Approval');
    assert.equal(formatNodeStatusLabel('rejected'), 'Rejected');

    assert.equal(formatElapsedTime(null, null), 'Not started');
    assert.equal(formatElapsedTime(1000, 1450), '450 ms');
    assert.equal(formatElapsedTime(1000, 2450), '1.45 s');
    assert.equal(formatElapsedTime(1000, 126_000), '2m 5s');
    assert.equal(formatElapsedTime(1000, 7_261_000), '2h 1m');
    assert.equal(formatElapsedTime(4300, null, 7300), 'Running (3.00 s)');
  });

  it('estimates Human-in-the-Loop Decision Gate HPC footprint (CPU-hours, Slurm partition, disk)', () => {
    const dag = sampleDag();
    const gateNode = dag.nodes.find((n) => n.id === 'voigtfit-components')!;
    const estimate = estimateGateResourceImpact(dag, gateNode);

    // Downstream of voigtfit-components: cloudy-ionization + publication-figure (2 downstream nodes)
    assert.equal(estimate.downstreamNodeCount, 2);
    assert.equal(estimate.slurmPartition, 'general');
    assert.ok(estimate.cpuHours > 5, 'should aggregate voigtfit + cloudy + figure CPU-hours');
    assert.match(estimate.cpuHoursLabel, /CPU-h$/);
    assert.match(estimate.diskLabel, /(GB|MB)$/);

    // Explicit parameter overrides on gate node take precedence
    const customGate = {
      ...gateNode,
      params: {
        ...gateNode.params,
        estimated_cpu_hours: 48.5,
        slurm_partition: 'gpu',
        disk_footprint_gb: 16.2,
      },
    };
    const customEstimate = estimateGateResourceImpact(dag, customGate);
    assert.equal(customEstimate.cpuHours, 48.5);
    assert.equal(customEstimate.cpuHoursLabel, '48.5 CPU-h');
    assert.equal(customEstimate.slurmPartition, 'gpu');
    assert.equal(customEstimate.diskLabel, '16.2 GB');
  });

  it('builds downstream fork subgraph payloads and navigates nodes via keyboard', () => {
    const dag = sampleDag();
    const downstream = collectDownstreamNodeIds(dag, 'voigtfit-components');
    assert.deepEqual(downstream, [
      'voigtfit-components',
      'cloudy-ionization',
      'publication-figure',
    ]);

    const forkReq = buildForkSubgraphRequest(dag, 'voigtfit-components');
    assert.ok(forkReq);
    assert.equal(forkReq.nodes.length, 3);
    assert.equal(forkReq.edges.length, 3);
    assert.equal(forkReq.nodes[0].params.forked_from_dag, 'dag-0001');
    assert.equal(forkReq.nodes[0].params.forked_from_node, 'voigtfit-components');
    assert.equal(buildForkSubgraphRequest(dag, 'missing-node'), null);

    const layout = computeDagLayers(dag);
    assert.equal(resolveKeyboardNextNodeId(layout, dag, 'yt-ray', 'ArrowRight'), 'trident-cos');
    assert.equal(resolveKeyboardNextNodeId(layout, dag, 'trident-cos', 'ArrowLeft'), 'yt-ray');
    assert.equal(resolveKeyboardNextNodeId(layout, dag, 'voigtfit-components', 'Home'), 'yt-ray');
    assert.equal(resolveKeyboardNextNodeId(layout, dag, 'yt-ray', 'End'), 'publication-figure');
  });

  it('drives orchestrator API lifecycle (templates, create, run, approve, fork, cancel) via fetch', async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const templates: DagTemplate[] = [
      {
        id: 'cgm-sightline-voigt-cloudy',
        name: 'CGM Sightline-to-Voigt-to-CLOUDY Pipeline',
        domain: 'CGM Spectroscopy',
        description: 'Starter pipeline',
        nodes: [],
        edges: [],
      },
    ];
    const dag = sampleDag();
    const forkedDag: WorkflowDag = {
      ...dag,
      id: 'dag-0002',
      name: `${dag.name} (Fork: VoigtFit Components)`,
      status: 'idle',
      worker_state: 'idle',
      nodes: dag.nodes.slice(2).map((n) => ({ ...n, status: 'pending', worker_state: 'idle' })),
      edges: dag.edges.slice(2),
      topological_order: ['voigtfit-components', 'cloudy-ionization', 'publication-figure'],
    };
    const completedDag: WorkflowDag = {
      ...dag,
      status: 'completed',
      worker_state: 'completed',
      nodes: dag.nodes.map((n) => ({
        ...n,
        status: 'completed',
        worker_state: 'completed',
      })),
    };
    const cancelledDag: WorkflowDag = {
      ...completedDag,
      status: 'cancelled',
      worker_state: 'cancelled',
    };

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? init.body : undefined;
      calls.push({ url, method, body });

      if (url.endsWith('/api/orchestrator/templates')) {
        return new Response(JSON.stringify({ templates }), { status: 200 });
      }
      if (url.endsWith('/api/orchestrator/dags') && method === 'GET') {
        return new Response(JSON.stringify({ dags: [] }), { status: 200 });
      }
      if (url.endsWith('/api/orchestrator/dags') && method === 'POST') {
        if (body?.includes('forked_from_node')) {
          return new Response(JSON.stringify({ dag: forkedDag }), { status: 201 });
        }
        return new Response(JSON.stringify({ dag }), { status: 201 });
      }
      if (url.endsWith('/api/orchestrator/dags/dag-0001/run')) {
        return new Response(JSON.stringify({ dag }), { status: 200 });
      }
      if (url.endsWith('/api/orchestrator/dags/dag-0001/nodes/voigtfit-components/approve')) {
        return new Response(JSON.stringify({ dag: completedDag }), { status: 200 });
      }
      if (url.endsWith('/api/orchestrator/dags/dag-0001/cancel')) {
        return new Response(JSON.stringify({ dag: cancelledDag }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
    };

    const counts: number[] = [];
    const panel = new AstroOrcaPanel({
      apiBase: 'http://127.0.0.1:8790',
      fetchImpl: mockFetch,
      onDagCountChange: (c) => counts.push(c),
    });

    await panel.refresh();
    assert.equal(panel.getTemplates().length, 1);
    assert.equal(panel.getDagCount(), 0);

    await panel.instantiateTemplate('cgm-sightline-voigt-cloudy');
    assert.equal(panel.getDagCount(), 1);
    assert.equal(counts[counts.length - 1], 1);

    await panel.runActiveDag();
    assert.equal(panel.getDags()[0].status, 'waiting_approval');

    await panel.decideApproval('dag-0001', 'voigtfit-components', true);
    assert.equal(panel.getDags()[0].status, 'completed');

    await panel.cancelActiveDag();
    assert.equal(panel.getDags()[0].status, 'cancelled');

    await panel.forkFromNode('dag-0001', 'voigtfit-components');
    assert.equal(panel.getDagCount(), 2);
    assert.equal(panel.getDags()[0].id, 'dag-0002');
    assert.equal(panel.getSelectedNodeId(), 'voigtfit-components');

    assert.ok(
      calls.some(
        (c) =>
          c.url.endsWith('/api/orchestrator/dags/dag-0001/nodes/voigtfit-components/approve') &&
          c.method === 'POST' &&
          c.body?.includes('"approved":true'),
      ),
      'should POST approval decision to node approve endpoint',
    );
    assert.ok(
      calls.some(
        (c) =>
          c.url.endsWith('/api/orchestrator/dags') &&
          c.method === 'POST' &&
          c.body?.includes('"forked_from_node":"voigtfit-components"'),
      ),
      'should POST forked subgraph to create DAG endpoint',
    );
  });

  it('renders layered SVG graph, Decision Gate banner, click-to-inspect drawer, keyboard nav, and Float DAG Studio', async () => {
    const dom = installFakeDom();
    cleanupDom = dom.restore;

    const dag = sampleDag();
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/api/orchestrator/templates')) {
        return new Response(
          JSON.stringify({
            templates: [
              {
                id: 'cgm-sightline-voigt-cloudy',
                name: 'CGM Sightline-to-Voigt-to-CLOUDY Pipeline',
                domain: 'CGM Spectroscopy',
                description: 'Starter pipeline',
                nodes: [],
                edges: [],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/orchestrator/dags')) {
        return new Response(JSON.stringify({ dags: [dag] }), { status: 200 });
      }
      return new Response(JSON.stringify({ dag }), { status: 200 });
    };

    const fwManager = new FloatingWindowManager({
      broadcastChannelFactory: () => null,
      syncStore: false,
      mountContainer: () => dom.body as unknown as HTMLElement,
    });
    const floatEvents: boolean[] = [];

    const panel = new AstroOrcaPanel({
      apiBase: 'http://127.0.0.1:8790',
      fetchImpl: mockFetch,
      floatingWindowManager: fwManager,
      onFloatChange: (floated) => floatEvents.push(floated),
    });

    const mountEl = new FakeDomElement('div');
    dom.body.appendChild(mountEl);
    panel.mount(mountEl as unknown as HTMLElement);
    await panel.refresh();

    // 1. Layered topological columns + Bezier SVG edges with animated flow
    const layerCols = mountEl.findAll((el) => el.hasAttribute('data-orca-layer-index'));
    assert.equal(layerCols.length, 5, 'should render 5 topological layer columns');

    const flowingEdges = mountEl.findAll(
      (el) => el.hasAttribute('data-orca-edge') && el.className.includes('is-flowing'),
    );
    assert.ok(flowingEdges.length >= 1, 'should render animated flowing Bezier edge into gated node');

    // 2. Rich Human-in-the-Loop Decision Gate banner with HPC resource metrics
    const banner = mountEl.querySelector('[data-orca-gate-banner="voigtfit-components"]');
    assert.ok(banner, 'should render Decision Gate banner for pending_approval node');
    assert.ok(mountEl.querySelector('[data-orca-gate-cpu-hours]'), 'should display estimated CPU-hours');
    assert.ok(mountEl.querySelector('[data-orca-gate-partition]'), 'should display Slurm partition');
    assert.ok(mountEl.querySelector('[data-orca-gate-disk]'), 'should display disk footprint');
    assert.ok(mountEl.querySelector('[data-orca-banner-approve="voigtfit-components"]'));
    assert.ok(mountEl.querySelector('[data-orca-banner-reject="voigtfit-components"]'));

    // 3. Click-to-inspect drawer shows artifacts, parameter summary, elapsed time, and Replay/Fork
    const drawer = mountEl.querySelector('[data-orca-inspector-drawer]');
    assert.ok(drawer, 'should render node inspector drawer');
    assert.ok(mountEl.querySelector('[data-orca-drawer-elapsed]'), 'should render elapsed time');
    assert.ok(mountEl.querySelector('[data-orca-param-summary="voigtfit-components"]'), 'should render parameter summary');
    assert.ok(mountEl.querySelector('[data-orca-input-artifacts="voigtfit-components"]'), 'should render input artifacts');
    assert.ok(mountEl.querySelector('[data-orca-fork-node="voigtfit-components"]'), 'should render Replay / Fork button');

    // 4. Keyboard navigation: ArrowLeft moves selection to trident-cos, Escape closes drawer, Enter re-opens
    const selectedNodeEl = mountEl.querySelector('[data-orca-node-select="voigtfit-components"]')!;
    selectedNodeEl.dispatch('keydown', { key: 'ArrowLeft' });
    assert.equal(panel.getSelectedNodeId(), 'trident-cos');

    const tridentEl = mountEl.querySelector('[data-orca-node-select="trident-cos"]')!;
    tridentEl.dispatch('keydown', { key: 'Escape' });
    assert.equal(panel.isDrawerOpen(), false);
    assert.equal(mountEl.querySelector('[data-orca-inspector-drawer]'), null);

    const tridentAfterEsc = mountEl.querySelector('[data-orca-node-select="trident-cos"]')!;
    tridentAfterEsc.dispatch('keydown', { key: 'Enter' });
    assert.equal(panel.isDrawerOpen(), true);
    assert.ok(mountEl.querySelector('[data-orca-inspector-drawer]'));

    // 5. 1-click Float DAG Studio via FloatingWindowManager
    const floatBtn = mountEl.querySelector('[data-orca-float-studio]')!;
    assert.ok(floatBtn, 'should render Float DAG Studio button');
    floatBtn.dispatch('click');

    assert.equal(panel.isFloated(), true);
    assert.deepEqual(floatEvents, [true]);
    assert.ok(mountEl.querySelector('[data-orca-floated-placeholder]'), 'docked container should show floated placeholder');
    assert.equal(fwManager.listWindows().length, 1);
    assert.equal(fwManager.listWindows()[0].id, 'astro-orca-dag-studio');

    // Dock back cleanly
    panel.dockStudio();
    assert.equal(panel.isFloated(), false);
    assert.deepEqual(floatEvents, [true, false]);
    assert.equal(fwManager.listWindows().length, 0);
    assert.ok(mountEl.querySelector('[data-orca-graph]'), 'graph should re-mount into docked container');

    fwManager.stopSync();
  });

  it('obeys HaloSight UI invariants: zero dots/emojis, unified data-tooltip only, WCAG AA CSS, wired into AgentDashboardModal', () => {
    const src = readSrc('components/AstroOrcaPanel.ts');
    const css = readSrc('styles/agent-dashboard.css');
    const modalSrc = readSrc('components/AgentDashboardModal.ts');

    assert.ok(!src.includes('\u00b7'), 'must not contain middle dot separators');
    assert.ok(!src.includes('\u2022'), 'must not contain bullet separators');
    assert.doesNotMatch(src, /[\u{1F300}-\u{1FAFF}]/u, 'must not contain emojis');
    assert.doesNotMatch(src, /\btitle="/, 'must not use native title attribute');
    assert.doesNotMatch(src, /setAttribute\(['"]title['"]/, 'must not set native title attribute');
    assert.doesNotMatch(src, /\.title\s*=/, 'must not assign .title property');
    assert.doesNotMatch(src, /data-tip=/, 'must not use data-tip alongside data-tooltip');
    assert.ok(src.includes('data-tooltip'), 'must use unified data-tooltip attributes');

    assert.ok(css.includes('.astro-orca-gate-banner'), 'CSS must style Decision Gate banner');
    assert.ok(css.includes("[data-theme='light'] .astro-orca-gate-banner"), 'CSS must define WCAG AA light-theme gate banner');
    assert.ok(css.includes('@keyframes astro-orca-edge-flow'), 'CSS must animate active/flowing Bezier edges');
    assert.ok(css.includes('prefers-reduced-motion: reduce'), 'CSS must respect reduced motion');

    assert.ok(
      modalSrc.includes("import { AstroOrcaPanel } from './AstroOrcaPanel'"),
      'AgentDashboardModal must import AstroOrcaPanel',
    );
    assert.ok(
      modalSrc.includes("label: 'Orchestrator DAG'"),
      'AgentDashboardModal must expose Orchestrator DAG tab',
    );
    assert.ok(
      modalSrc.includes('this.orcaPanel?.unmount()'),
      'AgentDashboardModal must unmount AstroOrcaPanel when switching tabs or closing',
    );
  });

  it('prevents stale in-flight refresh from overwriting another tab after unmount()', async () => {
    let resolveTemplates!: (res: Response) => void;
    let resolveDags!: (res: Response) => void;
    const mockFetch: typeof fetch = (input) => {
      const url = String(input);
      if (url.endsWith('/api/orchestrator/templates')) {
        return new Promise<Response>((r) => {
          resolveTemplates = r;
        });
      }
      return new Promise<Response>((r) => {
        resolveDags = r;
      });
    };

    let html = '';
    let renderWrites = 0;
    const fakeContainer = {
      get innerHTML() {
        return html;
      },
      set innerHTML(val: string) {
        html = val;
        renderWrites += 1;
      },
      append() {},
    } as unknown as HTMLElement;

    const panel = new AstroOrcaPanel({
      apiBase: 'http://127.0.0.1:8790',
      fetchImpl: mockFetch,
    });

    // Kick off in-flight refresh, attach container as if mounted, then unmount on tab switch.
    const refreshPromise = panel.refresh();
    (panel as unknown as { containerEl: HTMLElement | null }).containerEl = fakeContainer;
    panel.unmount();
    fakeContainer.innerHTML = '<div data-tasks-pane>Tasks Tab</div>';
    const writesAfterTabSwitch = renderWrites;

    resolveTemplates(new Response(JSON.stringify({ templates: [] }), { status: 200 }));
    resolveDags(new Response(JSON.stringify({ dags: [] }), { status: 200 }));
    await refreshPromise;

    assert.equal(
      renderWrites,
      writesAfterTabSwitch,
      'stale refresh must not re-render into container after unmount()',
    );
    assert.equal(fakeContainer.innerHTML, '<div data-tasks-pane>Tasks Tab</div>');
  });

  it('supports Phase C4 Slurm-targeted DAG nodes: badges, resource summary, sbatch preview, and live slurm-status polling', async () => {
    const slurmNode = {
      id: 'prospector-posterior',
      label: 'Prospector Posterior',
      tool: 'prospector',
      role: 'Bayesian SFH Sampler',
      description: 'Nested sampling on HPC',
      params: {},
      execution_target: 'slurm' as const,
      slurm_spec: {
        partition: 'public',
        cpus: 16,
        mem_gb: 48,
        gpus: 1,
        gpu_type: 'a100',
        walltime: '08:00:00',
        toolkit: 'prospector',
        nodes: 1,
      },
      slurm_status: 'preview_ready',
      slurm_job_id: null,
      status: 'pending_approval' as const,
      worker_state: 'waiting_approval' as const,
      approval_gate: {
        required: true,
        prompt: 'Review sbatch script before dispatch',
        status: 'pending' as const,
      },
      input_artifacts: [],
      output_artifact: {
        id: 'art-dag-0002-prospector-sbatch',
        node_id: 'prospector-posterior',
        name: 'hs_prospector.sbatch',
        kind: 'slurm_sbatch_preview',
        mime_type: 'text/x-shellscript',
        summary: 'Validated sbatch preview',
        payload: {
          script: '#!/usr/bin/env bash\n#SBATCH --partition=public\n#SBATCH --cpus-per-task=16\n',
        },
        produced_at_ms: 2000,
      },
    };

    assert.equal(isSlurmTargetedNode(slurmNode), true);
    assert.equal(
      isSlurmTargetedNode({ execution_target: 'local', slurm_spec: null }),
      false,
    );
    const summary = formatSlurmResourceSummary(slurmNode.slurm_spec);
    assert.ok(summary.includes('partition public'));
    assert.ok(summary.includes('16 CPUs'));
    assert.ok(summary.includes('48 GB RAM'));
    assert.ok(summary.includes('1 a100 GPUs'));
    assert.ok(summary.includes('08:00:00'));

    const preview = extractNodeSbatchPreview(slurmNode);
    assert.ok(preview?.includes('#SBATCH --cpus-per-task=16'));

    const liveStatus: NodeSlurmStatusResponse = {
      dag_id: 'dag-0002',
      node_id: 'prospector-posterior',
      node_status: 'completed',
      execution_target: 'slurm',
      slurm_available: true,
      slurm_status: 'running',
      slurm_job_id: '774201',
      slurm_spec: slurmNode.slurm_spec,
      script_path: '/tmp/slurm_jobs/hs_prospector.sbatch',
      script: preview,
      queue_job: {
        job_id: '774201',
        name: 'hs_prospector',
        partition: 'public',
        state: 'RUNNING',
        elapsed: '0:10:00',
        timelimit: '08:00:00',
        nodes: 1,
        cpus: 16,
        nodelist_or_reason: 'compute01',
        log_available: true,
      },
      log_available: true,
      stdout_tail: '[HaloSight] dynesty running\n',
      stderr_tail: '',
      warnings: [],
    };

    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/api/orchestrator/dags/dag-0002/nodes/prospector-posterior/slurm-status')) {
        return new Response(JSON.stringify(liveStatus), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
    };

    const panel = new AstroOrcaPanel({
      apiBase: 'http://127.0.0.1:8790',
      fetchImpl: mockFetch,
    });
    const fetched = await panel.refreshNodeSlurmStatus('dag-0002', 'prospector-posterior');
    assert.equal(fetched?.slurm_job_id, '774201');
    assert.equal(fetched?.slurm_status, 'running');
    assert.equal(
      panel.getNodeSlurmStatus('dag-0002', 'prospector-posterior')?.queue_job?.nodelist_or_reason,
      'compute01',
    );
    assert.ok(
      calls.some((u) =>
        u.endsWith('/api/orchestrator/dags/dag-0002/nodes/prospector-posterior/slurm-status'),
      ),
    );

    const src = readSrc('components/AstroOrcaPanel.ts');
    assert.ok(src.includes('data-orca-target-badge'), 'must render Slurm target badge');
    assert.ok(
      src.includes('data-orca-gate-resource-summary'),
      'must render resource summary inside approval gate',
    );
    assert.ok(
      src.includes('data-orca-gate-sbatch-preview'),
      'must render sbatch preview inside approval gate',
    );
  });

  it('preserves required join prerequisites when forking a downstream subgraph', () => {
    const dag = sampleDag();
    // Forking from cloudy-ionization includes publication-figure, which also
    // depends directly on voigtfit-components (and transitively trident-cos -> yt-ray).
    const forkReq = buildForkSubgraphRequest(dag, 'cloudy-ionization');
    assert.ok(forkReq);
    const nodeIds = forkReq.nodes.map((n) => n.id);
    assert.deepEqual(nodeIds, [
      'yt-ray',
      'trident-cos',
      'voigtfit-components',
      'cloudy-ionization',
      'publication-figure',
    ]);
    assert.ok(
      forkReq.edges.some((e) => e.from === 'voigtfit-components' && e.to === 'publication-figure'),
      'must preserve direct voigtfit-components -> publication-figure join dependency',
    );
    const cloudyNode = forkReq.nodes.find((n) => n.id === 'cloudy-ionization');
    assert.equal(cloudyNode?.params.forked_from_dag, 'dag-0001');
    assert.equal(cloudyNode?.params.forked_from_node, 'cloudy-ionization');
  });

  it('restores keyboard focus safely when custom node IDs contain CSS-significant characters', async () => {
    const dom = installFakeDom();
    cleanupDom = dom.restore;

    const trickyA = 'node-"a"]\\1';
    const trickyB = 'node-"b"]\\2';
    const customDag: WorkflowDag = {
      ...sampleDag(),
      id: 'dag-special',
      topological_order: [trickyA, trickyB],
      edges: [{ from: trickyA, to: trickyB, artifact_key: 'out' }],
      nodes: [
        { ...sampleDag().nodes[0], id: trickyA, label: 'Stage A' },
        { ...sampleDag().nodes[1], id: trickyB, label: 'Stage B' },
      ],
    };

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/api/orchestrator/templates')) {
        return new Response(JSON.stringify({ templates: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ dags: [customDag] }), { status: 200 });
    };

    const panel = new AstroOrcaPanel({
      apiBase: 'http://127.0.0.1:8790',
      fetchImpl: mockFetch,
    });
    const mountEl = new FakeDomElement('div');
    // Verify querySelector is never invoked with an unescaped CSS selector
    const origQuerySelector = mountEl.querySelector.bind(mountEl);
    mountEl.querySelector = (sel: string) => {
      if (sel.includes(trickyA) || sel.includes(trickyB)) {
        throw new SyntaxError(`Invalid selector: ${sel}`);
      }
      return origQuerySelector(sel);
    };

    dom.body.appendChild(mountEl);
    panel.mount(mountEl as unknown as HTMLElement);
    await panel.refresh();

    const nodeA = mountEl.findAll((el) => el.getAttribute('data-orca-node-select') === trickyA)[0];
    assert.ok(nodeA, 'should render custom node A');
    nodeA.dispatch('keydown', { key: 'ArrowRight' });
    assert.equal(panel.getSelectedNodeId(), trickyB);

    const nodeB = mountEl.findAll((el) => el.getAttribute('data-orca-node-select') === trickyB)[0];
    assert.ok(nodeB, 'should render custom node B');
    assert.equal(nodeB.focused, true, 'keyboard navigation must focus node B without CSS selector errors');

    nodeB.dispatch('keydown', { key: 'Escape' });
    assert.equal(panel.isDrawerOpen(), false);
    const nodeBAfterEsc = mountEl.findAll((el) => el.getAttribute('data-orca-node-select') === trickyB)[0];
    assert.equal(nodeBAfterEsc.focused, true, 'Escape must restore focus to node B');
  });

  it('Wave-74E: renders rejection note/error, retries rejected node, disables cancel on failed DAG, handles non-JSON 502, and supports destroy()', async () => {
    const dom = installFakeDom();
    cleanupDom = dom.restore;

    const failedDag: WorkflowDag = {
      id: 'dag-w74e',
      name: 'W74E Recovery DAG',
      description: 'Test rejection note & retry',
      status: 'failed',
      worker_state: 'failed',
      topological_order: ['n1', 'n2'],
      ready_nodes: [],
      execution_log: [],
      created_at_ms: 1,
      updated_at_ms: 2,
      edges: [{ from: 'n1', to: 'n2' }],
      nodes: [
        {
          id: 'n1',
          label: 'Ray',
          tool: 'yt',
          role: 'Worker',
          description: 'Step 1',
          params: {},
          status: 'completed',
          worker_state: 'completed',
          input_artifacts: [],
        },
        {
          id: 'n2',
          label: 'Voigt Gate',
          tool: 'voigtfit',
          role: 'Fitter',
          description: 'Step 2',
          params: { max_components: 2 },
          status: 'rejected',
          worker_state: 'failed',
          error: 'Adjust b-parameter range',
          approval_gate: {
            required: true,
            prompt: 'Check components',
            status: 'rejected',
            decided_by: 'reviewer',
            note: 'Adjust b-parameter range',
          },
          input_artifacts: [],
        },
      ],
    };

    const retriedDag: WorkflowDag = {
      ...failedDag,
      status: 'waiting_approval',
      worker_state: 'waiting_approval',
      nodes: [
        failedDag.nodes[0],
        {
          ...failedDag.nodes[1],
          status: 'pending_approval',
          worker_state: 'waiting_approval',
          error: null,
          approval_gate: {
            required: true,
            prompt: 'Check components',
            status: 'pending',
          },
        },
      ],
    };

    let retryCalled = false;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/orchestrator/templates')) {
        return new Response(JSON.stringify({ templates: [] }), { status: 200 });
      }
      if (url.endsWith('/api/orchestrator/dags')) {
        return new Response(JSON.stringify({ dags: [failedDag] }), { status: 200 });
      }
      if (url.endsWith('/api/orchestrator/dags/dag-w74e/nodes/n2/retry') && init?.method === 'POST') {
        retryCalled = true;
        return new Response(JSON.stringify({ dag: retriedDag }), { status: 200 });
      }
      if (url.endsWith('/api/orchestrator/dags/dag-w74e/run')) {
        return new Response('<html>502 Bad Gateway</html>', { status: 502 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    const mountEl = new FakeDomElement('div');
    const panel = new AstroOrcaPanel({ apiBase: 'http://127.0.0.1:8790', fetchImpl });
    panel.mount(mountEl as unknown as HTMLElement);
    await panel.refresh();

    // Cancel DAG must be disabled on failed DAG (A52B-10)
    const cancelBtn = mountEl.findAll((el) => el.getAttribute('data-orca-cancel') !== null)[0];
    assert.equal(cancelBtn.disabled, true, 'Cancel DAG must be disabled for failed DAGs');

    // Select rejected node n2 -> inspector shows error exactly once, decided_by, note, and Retry Node button (A52B-04)
    const n2SelectBtn = mountEl.findAll((el) => el.getAttribute('data-orca-node-select') === 'n2')[0];
    n2SelectBtn.dispatch('click');
    const nodeErrEls = mountEl.findAll((el) => el.getAttribute('data-orca-node-error') === 'n2');
    assert.equal(nodeErrEls.length, 1, 'must render exactly one node error alert without duplicate');
    assert.ok(nodeErrEls[0].textContent.includes('Adjust b-parameter range'));
    const metaEl = mountEl.findAll((el) => el.getAttribute('data-orca-gate-decision-meta') === 'n2')[0];
    assert.ok(metaEl && metaEl.textContent.includes('reviewer') && metaEl.textContent.includes('Adjust b-parameter range'));

    // Click Retry Node -> calls POST .../retry and transitions back to pending_approval
    await panel.retryNode('dag-w74e', 'n2');
    assert.equal(retryCalled, true);
    assert.equal(panel.getDags()[0].status, 'waiting_approval');

    // Non-JSON 502 error is surfaced cleanly (not misreported as generic Network error)
    await panel.runActiveDag();
    const alertEls = mountEl.findAll((el) => el.getAttribute('role') === 'alert');
    assert.ok(alertEls.some((el) => el.textContent.includes('502 Bad Gateway')));

    panel.destroy();
  });

  it('preserves Slurm execution_target/slurm_spec/execution_mode on fork, syncs Slurm completion via refresh, estimates gate slurm_spec, cancels while runActiveDag is busy, and labels Simulated vs Live mode', async () => {
    const dom = installFakeDom();
    cleanupDom = dom.restore;

    const slurmDag: WorkflowDag = {
      id: 'dag-slurm-r24',
      name: 'JWST High-z SED & Spectroscopy',
      description: 'Slurm pipeline',
      template_id: 'jwst-highz-sed-spec',
      execution_mode: 'simulated',
      status: 'running',
      worker_state: 'running',
      topological_order: ['galapy-dsps-sed', 'prospector-posterior'],
      ready_nodes: [],
      execution_log: [],
      created_at_ms: 1,
      updated_at_ms: 2,
      edges: [{ from: 'galapy-dsps-sed', to: 'prospector-posterior', artifact_key: 'panchromatic_sed_priors' }],
      nodes: [
        {
          id: 'galapy-dsps-sed',
          label: 'GalaPy / DSPS SED',
          tool: 'galapy_dsps',
          role: 'SED Worker',
          description: 'Forward SED',
          params: {},
          execution_target: 'local',
          status: 'pending_approval',
          worker_state: 'waiting_approval',
          approval_gate: { required: true, prompt: 'Check SED priors', status: 'pending' },
          input_artifacts: [],
          output_artifact: {
            id: 'art-sim-1',
            node_id: 'galapy-dsps-sed',
            name: 'galapy-sed.json',
            kind: 'sed_grid',
            mime_type: 'application/json',
            summary: 'Simulated SED grid',
            payload: { log_Mstar: 8.76 },
            produced_at_ms: 1,
          },
        },
        {
          id: 'prospector-posterior',
          label: 'Prospector Posterior',
          tool: 'prospector',
          role: 'Bayesian SFH Sampler',
          description: 'Nested sampling on HPC',
          params: {},
          execution_target: 'slurm',
          slurm_spec: {
            partition: 'public',
            cpus: 16,
            mem_gb: 48,
            gpus: 0,
            walltime: '08:00:00',
            toolkit: 'prospector',
            nodes: 1,
          },
          slurm_status: 'running',
          slurm_job_id: '991100',
          status: 'running',
          worker_state: 'running',
          input_artifacts: [],
        },
      ],
    };

    // 1. buildForkSubgraphRequest preserves execution_target, slurm_spec, and execution_mode (Finding 2)
    const forkReq = buildForkSubgraphRequest(slurmDag, 'prospector-posterior');
    assert.ok(forkReq);
    assert.equal(forkReq.execution_mode, 'simulated');
    assert.equal(forkReq.nodes[0].execution_target, 'slurm');
    assert.equal(forkReq.nodes[0].slurm_spec?.cpus, 16);
    assert.equal(forkReq.nodes[0].slurm_spec?.partition, 'public');
    assert.equal(forkReq.nodes[0].slurm_spec?.walltime, '08:00:00');

    // 2. estimateGateResourceImpact uses downstream slurm_spec cpus/walltime/partition (Finding 3)
    const gateEst = estimateGateResourceImpact(slurmDag, slurmDag.nodes[0]);
    assert.equal(gateEst.slurmPartition, 'public');
    assert.equal(gateEst.cpuHours, 131);
    assert.equal(gateEst.cpuHoursLabel, '131.0 CPU-h');

    // 3. refreshNodeSlurmStatus triggers panel.refresh() on terminal transition + cancelActiveDag works while runActiveDag is busy
    let currentDag: WorkflowDag = slurmDag;
    let cancelCalled = false;
    let resolveRun!: (res: Response) => void;
    let dagsFetchCount = 0;

    const fetchImpl: typeof fetch = (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/api/orchestrator/templates')) {
        return Promise.resolve(new Response(JSON.stringify({ templates: [] }), { status: 200 }));
      }
      if (url.endsWith('/api/orchestrator/dags') && method === 'GET') {
        dagsFetchCount += 1;
        return Promise.resolve(new Response(JSON.stringify({ dags: [currentDag] }), { status: 200 }));
      }
      if (url.endsWith('/api/orchestrator/dags/dag-slurm-r24/nodes/prospector-posterior/slurm-status')) {
        currentDag = {
          ...slurmDag,
          status: 'completed',
          worker_state: 'completed',
          nodes: [
            { ...slurmDag.nodes[0], status: 'completed', worker_state: 'completed' },
            { ...slurmDag.nodes[1], status: 'completed', worker_state: 'completed', slurm_status: 'completed' },
          ],
        };
        return Promise.resolve(
          new Response(
            JSON.stringify({
              dag_id: 'dag-slurm-r24',
              node_id: 'prospector-posterior',
              dag_status: 'completed',
              node_status: 'completed',
              execution_target: 'slurm',
              slurm_available: true,
              slurm_status: 'completed',
              slurm_job_id: '991100',
              stdout_tail: 'Done',
              stderr_tail: '',
              warnings: [],
            }),
            { status: 200 },
          ),
        );
      }
      if (url.endsWith('/api/orchestrator/dags/dag-slurm-r24/run') && method === 'POST') {
        return new Promise<Response>((resolve) => {
          resolveRun = resolve;
        });
      }
      if (url.endsWith('/api/orchestrator/dags/dag-slurm-r24/cancel') && method === 'POST') {
        cancelCalled = true;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              dag: { ...slurmDag, status: 'cancelled', worker_state: 'cancelled' },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    };

    const mountEl = new FakeDomElement('div');
    const panel = new AstroOrcaPanel({ apiBase: 'http://127.0.0.1:8790', fetchImpl });
    panel.mount(mountEl as unknown as HTMLElement);
    await panel.refresh();

    // Simulated badges rendered on DAG header & artifact (Finding 3)
    const simModeBadge = mountEl.findAll((el) => el.getAttribute('data-orca-execution-mode-badge') === 'simulated')[0];
    assert.ok(simModeBadge && simModeBadge.textContent === '[SIMULATED]');
    const artModeBadge = mountEl.findAll((el) => el.getAttribute('data-orca-artifact-mode-badge') === 'simulated')[0];
    assert.ok(artModeBadge && artModeBadge.textContent.includes('Dry run, no result'));

    // Cancel DAG stays enabled while runActiveDag() is pending and cancelActiveDag() dispatches POST .../cancel (Finding 2)
    const runPromise = panel.runActiveDag();
    const cancelBtn = mountEl.findAll((el) => el.getAttribute('data-orca-cancel') !== null)[0];
    assert.equal(cancelBtn.disabled, false, 'Cancel DAG must stay enabled while runActiveDag is busy');
    await panel.cancelActiveDag();
    assert.equal(cancelCalled, true, 'cancelActiveDag must dispatch POST /cancel while runActiveDag is busy');
    assert.equal(panel.getDags()[0].status, 'cancelled');
    resolveRun(new Response(JSON.stringify({ dag: slurmDag }), { status: 200 }));
    await runPromise;

    // Reset to running slurmDag and check refreshNodeSlurmStatus triggers panel.refresh()
    (panel as unknown as { dags: WorkflowDag[] }).dags = [slurmDag];
    const fetchesBeforeSlurmCheck = dagsFetchCount;
    await panel.refreshNodeSlurmStatus('dag-slurm-r24', 'prospector-posterior');
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(
      dagsFetchCount > fetchesBeforeSlurmCheck,
      'refreshNodeSlurmStatus must call refresh() when Slurm node transitions to terminal state',
    );
    assert.equal(panel.getDags()[0].status, 'completed');

    panel.destroy();
  });

  it('preserves execution_target, slurm_spec, and execution_mode on fork, uses slurm_spec in gate estimates, and aligns isSlurmTargetedNode', () => {
    const slurmDag: WorkflowDag = {
      id: 'dag-jwst-1',
      name: 'JWST High-z Pipeline',
      description: 'Test Slurm fork and resource estimation',
      execution_mode: 'live',
      status: 'waiting_approval',
      worker_state: 'waiting_approval',
      topological_order: ['galapy-dsps-sed', 'prospector-posterior'],
      ready_nodes: [],
      execution_log: [],
      created_at_ms: 1_700_000_000_000,
      updated_at_ms: 1_700_000_001_000,
      edges: [{ from: 'galapy-dsps-sed', to: 'prospector-posterior', artifact_key: 'sed_priors' }],
      nodes: [
        {
          id: 'galapy-dsps-sed',
          label: 'GalaPy / DSPS SED',
          tool: 'galapy_dsps',
          role: 'SED Worker',
          description: 'Forward SED grid',
          params: {},
          execution_target: 'local',
          slurm_spec: {
            partition: 'public',
            cpus: 4,
            mem_gb: 16,
            gpus: 0,
            walltime: '01:00:00',
            toolkit: 'custom_python',
          },
          status: 'pending_approval',
          worker_state: 'waiting_approval',
          approval_gate: { required: true, prompt: 'Verify SED priors', status: 'pending' },
          input_artifacts: [],
        },
        {
          id: 'prospector-posterior',
          label: 'Prospector Posterior',
          tool: 'prospector',
          role: 'Sampler',
          description: 'Nested sampling on Slurm',
          params: { sampler: 'dynesty' },
          execution_target: 'slurm',
          slurm_spec: {
            partition: 'public',
            cpus: 16,
            mem_gb: 48,
            gpus: 0,
            walltime: '08:00:00',
            toolkit: 'prospector',
            nodes: 1,
          },
          status: 'pending',
          worker_state: 'idle',
          approval_gate: { required: true, prompt: 'Approve Slurm dispatch', status: 'pending' },
          input_artifacts: [],
        },
      ],
    };

    // isSlurmTargetedNode must match backend semantics: only execution_target === 'slurm'
    assert.equal(isSlurmTargetedNode(slurmDag.nodes[0]), false);
    assert.equal(isSlurmTargetedNode(slurmDag.nodes[1]), true);

    // buildForkSubgraphRequest preserves execution_target, slurm_spec, and execution_mode
    const fork = buildForkSubgraphRequest(slurmDag, 'galapy-dsps-sed');
    assert.ok(fork);
    assert.equal(fork.execution_mode, 'live');
    const forkedProspector = fork.nodes.find((n) => n.id === 'prospector-posterior');
    assert.ok(forkedProspector);
    assert.equal(forkedProspector.execution_target, 'slurm');
    assert.equal(forkedProspector.slurm_spec?.cpus, 16);
    assert.equal(forkedProspector.slurm_spec?.walltime, '08:00:00');
    assert.equal(forkedProspector.slurm_spec?.partition, 'public');

    // estimateGateResourceImpact incorporates prospector slurm_spec (16 CPUs * 8h = 128 CPU-h, partition 'public')
    const estimate = estimateGateResourceImpact(slurmDag, slurmDag.nodes[1]);
    assert.equal(estimate.cpuHours, 128.0);
    assert.equal(estimate.slurmPartition, 'public');
  });

  it('wires execution_mode selection in instantiateTemplate and displays [SIMULATED]/[LIVE] mode badge', async () => {
    const dom = installFakeDom();
    const postedBodies: Array<Record<string, unknown>> = [];
    const templates: DagTemplate[] = [
      {
        id: 'live-cgm-raycast-voigt-export',
        name: 'Live CGM Pipeline',
        domain: 'CGM',
        description: 'Live pipeline',
        default_execution_mode: 'live',
        live_compatible: true,
        nodes: [],
        edges: [],
      },
    ];
    const createdLiveDag: WorkflowDag = {
      id: 'dag-live-1',
      name: 'Live CGM Pipeline',
      description: 'Live pipeline',
      template_id: 'live-cgm-raycast-voigt-export',
      execution_mode: 'live',
      status: 'idle',
      worker_state: 'idle',
      nodes: [],
      edges: [],
      topological_order: [],
      ready_nodes: [],
      execution_log: [],
      created_at_ms: 1_700_000_000_000,
      updated_at_ms: 1_700_000_000_000,
    };

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/orchestrator/templates')) {
        return new Response(JSON.stringify({ templates }), { status: 200 });
      }
      if (url.endsWith('/api/orchestrator/dags') && init?.method === 'POST') {
        postedBodies.push(JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ dag: createdLiveDag }), { status: 201 });
      }
      if (url.endsWith('/api/orchestrator/dags')) {
        return new Response(JSON.stringify({ dags: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    const mountEl = new FakeDomElement('div');
    const panel = new AstroOrcaPanel({ apiBase: 'http://127.0.0.1:8790', fetchImpl });
    panel.mount(mountEl as unknown as HTMLElement);
    await panel.refresh();

    const modeSelect = mountEl.findAll((el) => el.getAttribute('data-orca-execution-mode') !== null)[0];
    assert.ok(modeSelect, 'execution_mode selector must be rendered');
    modeSelect.value = 'live';
    modeSelect.dispatch('change');

    const createBtn = mountEl.findAll((el) => el.getAttribute('data-orca-instantiate') !== null)[0];
    createBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(postedBodies.length, 1);
    assert.equal(postedBodies[0].template_id, 'live-cgm-raycast-voigt-export');
    assert.equal(postedBodies[0].execution_mode, 'live');

    const modeBadge = mountEl.findAll((el) => el.getAttribute('data-orca-dag-mode') === 'live')[0];
    assert.ok(modeBadge, 'active DAG must render [LIVE] mode badge');
    assert.equal(modeBadge.textContent, '[LIVE]');

    panel.destroy();
    dom.restore();
  });
});
