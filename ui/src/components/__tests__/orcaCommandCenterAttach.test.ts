import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { AgentDashboardModal } from '../AgentDashboardModal';
import type { WorkflowDag } from '../AstroOrcaPanel';
import {
  buildWorkerInspectionSnippets,
  normalizeWorkbenchPath,
  type TerminalSessionSummary,
} from '../TerminalWorkbenchPanel';
import {
  matchWorkerForDagHint,
  type WorkerHealthResponse,
  type WorkerListResponse,
  type WorkerRecord,
} from '../WorkerSupervisorPanel';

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
  checked = false;
  value = '';
  type = '';
  autocomplete = '';
  spellcheck = false;
  placeholder = '';
  required = false;
  textContent = '';
  scrollTop = 0;
  scrollHeight = 100;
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
    toggle: (cls: string, force?: boolean): boolean => {
      const next = force ?? !this.classList.set.has(cls);
      if (next) {
        this.classList.set.add(cls);
      } else {
        this.classList.set.delete(cls);
      }
      this.className = Array.from(this.classList.set).join(' ');
      return next;
    },
    contains: (c: string) =>
      this.classList.set.has(c) || this.className.split(/\s+/).includes(c),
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

  setSelectionRange(): void {}

  click(): void {
    this.dispatch('click');
  }

  dispatch(type: string, ev: Record<string, unknown> = {}): void {
    let stopped = false;
    const eventObj = {
      type,
      target: this,
      currentTarget: this,
      preventDefault: () => {},
      stopPropagation: () => {
        stopped = true;
      },
      ...ev,
    };
    const arr = this.listeners.get(type) ?? [];
    for (const fn of [...arr]) {
      fn(eventObj);
    }
    if (!stopped && this.parentNode && type === 'click') {
      this.parentNode.dispatch(type, { ...ev, target: eventObj.target });
    }
  }

  private matchesSelector(sel: string): boolean {
    const trimmed = sel.trim();
    const attrEq = /^\[([^=\]]+)="([^"]*)"\]$/.exec(trimmed);
    if (attrEq) {
      return this.getAttribute(attrEq[1]) === attrEq[2];
    }
    const attrOnly = /^\[([^=\]]+)\]$/.exec(trimmed);
    if (attrOnly) {
      return this.hasAttribute(attrOnly[1]);
    }
    if (trimmed.startsWith('.')) {
      return this.classList.contains(trimmed.slice(1));
    }
    if (trimmed.startsWith('#')) {
      return this.id === trimmed.slice(1);
    }
    return this.tagName === trimmed.toUpperCase();
  }

  querySelectorAll(sel: string): FakeDomElement[] {
    const out: FakeDomElement[] = [];
    const walk = (node: FakeDomElement) => {
      for (const child of node.children) {
        if (child instanceof FakeDomElement) {
          if (child.matchesSelector(sel)) {
            out.push(child);
          }
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }

  querySelector(sel: string): FakeDomElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }

  closest(sel: string): FakeDomElement | null {
    let cur: FakeDomElement | null = this;
    while (cur) {
      if (cur.matchesSelector(sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
}

const origDocument = (globalThis as Record<string, unknown>).document;
const origWindow = (globalThis as Record<string, unknown>).window;
const origHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;

function installFakeDom(): { body: FakeDomElement } {
  const body = new FakeDomElement('body');
  const fakeDoc = {
    body,
    activeElement: null,
    contains: () => true,
    createElement: (tag: string) => new FakeDomElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeDomElement(tag),
    createComment: (data: string) => new FakeComment(data),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    fetch: globalThis.fetch,
  };
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).HTMLElement = FakeDomElement;
  return { body };
}

afterEach(() => {
  (globalThis as Record<string, unknown>).document = origDocument;
  (globalThis as Record<string, unknown>).window = origWindow;
  (globalThis as Record<string, unknown>).HTMLElement = origHTMLElement;
});

function makeWorker(overrides: Partial<WorkerRecord> = {}): WorkerRecord {
  return {
    id: 'worker-1',
    name: 'cloudy-grid-slurm',
    role: 'cloudy',
    kind: 'slurm_job',
    workdir: '/scratch/astro/worker_slots/worker-1',
    status: 'running',
    heartbeat_ms: 1700000000000,
    heartbeat_age_ms: 1200,
    created_at_ms: 1699999990000,
    finished_at_ms: null,
    exit_code: null,
    error: null,
    pid: 9876,
    command_preview: 'squeue --me -j 842190',
    stdout_tail: ['Job 842190 RUNNING on general'],
    artifacts: [],
    messages: [],
    ...overrides,
  };
}

function makeSlurmDag(): WorkflowDag {
  return {
    id: 'dag-slurm-1',
    name: 'CLOUDY Photoionization Grid',
    description: 'Slurm-dispatched ionization grid',
    template_id: 'cloudy_grid',
    status: 'running',
    worker_state: 'running',
    nodes: [
      {
        id: 'cloudy_dispatch',
        label: 'CLOUDY Slurm Dispatch',
        tool: 'cloudy',
        role: 'photoionization_runner',
        description: 'Run CLOUDY grid on Slurm general partition',
        params: { partition: 'general' },
        execution_target: 'slurm',
        slurm_spec: {
          partition: 'general',
          cpus: 16,
          mem_gb: 64,
          gpus: 0,
          walltime: '04:00:00',
          toolkit: 'cloudy',
          nodes: 1,
        },
        slurm_job_id: '842190',
        slurm_status: 'RUNNING',
        slurm_script_path: '/scratch/astro/jobs/cloudy_842190.sbatch',
        status: 'running',
        worker_state: 'running',
        approval_gate: null,
        input_artifacts: [],
        output_artifact: null,
        started_at_ms: 1700000000000,
        completed_at_ms: null,
        error: null,
      },
    ],
    edges: [],
    topological_order: ['cloudy_dispatch'],
    ready_nodes: [],
    execution_log: [],
    created_at_ms: 1699999990000,
    updated_at_ms: 1700000001000,
  };
}

describe('Wave-75C Astro-Orca Worker & Terminal Command Center Cross-Tab Attach', () => {
  it('builds tailored worker quick inspection snippets and normalizes paths', () => {
    assert.equal(normalizeWorkbenchPath('/scratch/astro/slots/w1///'), '/scratch/astro/slots/w1');
    assert.equal(normalizeWorkbenchPath('/'), '/');

    const slurmSnips = buildWorkerInspectionSnippets({
      cwd: '/scratch/astro/slots/w1',
      workerId: 'worker-1',
      workerName: 'cloudy-grid-slurm',
      workerKind: 'slurm_job',
      pid: 9876,
    });
    assert.ok(slurmSnips.some((s) => s.id === 'worker-inspect-workdir' && s.command === 'pwd && ls -lah'));
    assert.ok(slurmSnips.some((s) => s.id === 'worker-recent-artifacts'));
    assert.ok(slurmSnips.some((s) => s.id === 'worker-tail-logs'));
    assert.ok(slurmSnips.some((s) => s.id === 'worker-inspect-pid' && s.command.includes('9876')));
    assert.ok(slurmSnips.some((s) => s.id === 'worker-slurm-queue' && s.command.includes('squeue')));
  });

  it('matches workers for DAG node handoff hints by Slurm job ID, node/tool, or kind', () => {
    const w1 = makeWorker({ id: 'worker-1', name: 'voigt-local', role: 'voigtfit', kind: 'python_science', command_preview: 'python3 -m platform' });
    const w2 = makeWorker({ id: 'worker-2', name: 'cloudy-slurm', role: 'cloudy', kind: 'slurm_job', command_preview: 'squeue -j 842190' });

    assert.equal(matchWorkerForDagHint([w1, w2], { slurmJobId: '842190' })?.id, 'worker-2');
    assert.equal(matchWorkerForDagHint([w1, w2], { tool: 'voigtfit' })?.id, 'worker-1');
    assert.equal(matchWorkerForDagHint([w1, w2], { kind: 'slurm_job' })?.id, 'worker-2');
  });

  it('connects WorkerSupervisorPanel Attach Terminal -> TerminalWorkbenchPanel with workdir reuse and quick inspection snippets', async () => {
    const { body } = installFakeDom();
    const workers = [makeWorker()];
    const terminalSessions: TerminalSessionSummary[] = [];
    const createdBodies: Array<Record<string, unknown>> = [];
    let sessionSeq = 1;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';

      if (url.endsWith('/api/workers') && method === 'GET') {
        const res: WorkerListResponse = {
          workers,
          total: workers.length,
          running: 1,
          stalled: 0,
          idle: 0,
          completed: 0,
          failed: 0,
          killed: 0,
          stall_threshold_ms: 30000,
        };
        return new Response(JSON.stringify(res), { status: 200 });
      }
      if (url.endsWith('/api/workers/health') && method === 'GET') {
        const res: WorkerHealthResponse = {
          ok: true,
          total: 1,
          running: 1,
          stalled: 0,
          idle: 0,
          completed: 0,
          failed: 0,
          killed: 0,
          stall_threshold_ms: 30000,
          stalled_workers: [],
          checked_at_ms: 1700000005000,
        };
        return new Response(JSON.stringify(res), { status: 200 });
      }
      if (url.endsWith('/api/terminal/sessions') && method === 'GET') {
        return new Response(
          JSON.stringify({
            enabled: true,
            requires_auth: false,
            loopback_bind: true,
            active_env: 'astro-py312',
            allowed_roots: ['/scratch/astro'],
            sessions: terminalSessions,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/terminal/sessions') && method === 'POST') {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        createdBodies.push(parsed);
        const sess: TerminalSessionSummary = {
          id: `term-${sessionSeq++}`,
          label: String(parsed.label ?? 'Shell'),
          cwd: String(parsed.cwd ?? '/scratch/astro'),
          activate_env: true,
          active_env: 'astro-py312',
          running: false,
          command_count: 0,
          last_exit_code: null,
          buffered_bytes: 0,
          next_seq: 1,
          created_at_ms: Date.now(),
          updated_at_ms: Date.now(),
        };
        terminalSessions.push(sess);
        return new Response(JSON.stringify(sess), { status: 201 });
      }
      if (url.includes('/api/terminal/sessions/') && url.endsWith('/output')) {
        const sid = url.split('/api/terminal/sessions/')[1].split('/output')[0];
        const sess = terminalSessions.find((s) => s.id === sid) ?? terminalSessions[0];
        return new Response(
          JSON.stringify({
            session_id: sess?.id ?? sid,
            label: sess?.label ?? 'Shell',
            cwd: sess?.cwd ?? '/scratch/astro',
            active_env: 'astro-py312',
            running: false,
            chunks: [],
            next_seq: 1,
            dropped_chunks: 0,
            total_bytes: 0,
            max_bytes: 65536,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ tasks: [], artifacts: [], skills: [], automations: [], tools: [] }), {
        status: 200,
      });
    };

    const modal = new AgentDashboardModal({
      apiBase: 'http://127.0.0.1:8790',
      fetchImpl: mockFetch,
    });
    try {
      body.append(modal.el as unknown as FakeDomElement);
      modal.open('workers');
      await modal.getWorkerPanel().refreshAll();

      const attachBtn = (modal.el as unknown as FakeDomElement).querySelector(
        '[data-worker-attach-terminal="worker-1"]',
      );
      assert.ok(attachBtn, 'Worker card must render Attach Terminal button');

      // Trigger click on Attach Terminal button
      attachBtn.click();
      // Wait for async attach handoff microtasks
      await new Promise((r) => setTimeout(r, 25));

      assert.equal(modal.getActiveTab(), 'terminal');
      assert.equal(createdBodies.length, 1);
      assert.equal(createdBodies[0].cwd, '/scratch/astro/worker_slots/worker-1');
      assert.equal(createdBodies[0].label, 'worker: cloudy-grid-slurm');

      const termPanel = modal.getTerminalPanel();
      assert.ok(termPanel);
      assert.equal(termPanel.getActiveSession()?.cwd, '/scratch/astro/worker_slots/worker-1');
      assert.equal(termPanel.getAttachedContext()?.workerId, 'worker-1');

      const termEl = termPanel.el as unknown as FakeDomElement;
      const workerSnippets = termEl.querySelectorAll('[data-worker-snippet="true"]');
      assert.ok(workerSnippets.length >= 4, 'Must surface worker quick inspection snippets');
      const attachedBadge = termEl.querySelector('[data-tw-attached-worker="worker-1"]');
      assert.ok(attachedBadge, 'Breadcrumb bar must show attached worker badge');

      // Re-attaching to the same worker reuses the existing session without creating a duplicate
      const reused = await modal.attachWorkerTerminal(workers[0]);
      assert.equal(reused?.id, 'term-1');
      assert.equal(createdBodies.length, 1, 'Must reuse existing terminal session for same workdir');
    } finally {
      modal.destroy();
    }
  });

  it('connects AstroOrcaPanel Slurm DAG node -> View in Workers and Open Slurm Tab with state handoff', async () => {
    const { body } = installFakeDom();
    const dag = makeSlurmDag();
    const workers = [makeWorker()];
    const logRequests: string[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/orchestrator/templates')) {
        return new Response(JSON.stringify({ templates: [] }), { status: 200 });
      }
      if (url.endsWith('/api/orchestrator/dags')) {
        return new Response(JSON.stringify({ dags: [dag] }), { status: 200 });
      }
      if (url.endsWith('/api/workers')) {
        return new Response(
          JSON.stringify({
            workers,
            total: 1,
            running: 1,
            stalled: 0,
            idle: 0,
            completed: 0,
            failed: 0,
            killed: 0,
            stall_threshold_ms: 30000,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/workers/health')) {
        return new Response(
          JSON.stringify({
            ok: true,
            total: 1,
            running: 1,
            stalled: 0,
            idle: 0,
            completed: 0,
            failed: 0,
            killed: 0,
            stall_threshold_ms: 30000,
            stalled_workers: [],
            checked_at_ms: 1700000005000,
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/cluster/status')) {
        return new Response(
          JSON.stringify({
            slurm_available: true,
            binaries: { squeue: true, sinfo: true, sacct: true, sbatch: true },
            hostname: 'compute01',
            cpu_cores: 32,
            ram_total_mb: 320000,
            ram_available_mb: 250000,
            workspace_jobs_dir: '/scratch/astro/jobs',
            partitions: [],
            active_jobs: [],
            warnings: [],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/cluster/jobs/') && url.includes('/logs')) {
        logRequests.push(url);
        const requestedJobId = url.split('/api/cluster/jobs/')[1]?.split('/logs')[0] || '842190';
        return new Response(
          JSON.stringify({
            job_id: requestedJobId,
            stdout_path: `/scratch/astro/jobs/${requestedJobId}.out`,
            stderr_path: null,
            stdout: `CLOUDY job ${requestedJobId} step 1 ok`,
            stderr: '',
            stdout_truncated: false,
            stderr_truncated: false,
            tail_lines: 200,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ tasks: [], artifacts: [], skills: [], automations: [], tools: [] }), {
        status: 200,
      });
    };

    const modal = new AgentDashboardModal({
      apiBase: 'http://127.0.0.1:8790',
      fetchImpl: mockFetch,
    });
    body.append(modal.el as unknown as FakeDomElement);
    modal.open('orchestrator');
    await modal.getOrcaPanel().refresh();

    // 1. Click 'View in Workers' on the Slurm-targeted DAG node card
    const viewWorkersBtn = (modal.el as unknown as FakeDomElement).querySelector(
      '[data-orca-view-workers="cloudy_dispatch"]',
    );
    assert.ok(viewWorkersBtn, 'Slurm DAG node card must render View in Workers button');
    viewWorkersBtn.click();
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(modal.getActiveTab(), 'workers');
    assert.equal(modal.getWorkerPanel().getFocusHint()?.nodeId, 'cloudy_dispatch');
    assert.equal(modal.getWorkerPanel().getSelectedWorkerId(), 'worker-1');
    const handoffBanner = (modal.el as unknown as FakeDomElement).querySelector(
      '[data-worker-handoff-banner="cloudy_dispatch"]',
    );
    assert.ok(handoffBanner, 'Workers tab must render Orchestrator handoff banner');

    // 2. Switch back to Orchestrator DAG and click 'Open Slurm Tab'
    modal.setTab('orchestrator');
    const openSlurmBtn = (modal.el as unknown as FakeDomElement).querySelector(
      '[data-orca-open-slurm="cloudy_dispatch"]',
    );
    assert.ok(openSlurmBtn, 'Slurm DAG node card must render Open Slurm Tab button');
    openSlurmBtn.click();
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(modal.getActiveTab(), 'cluster');
    const focusedTarget = modal.getClusterPanel().getFocusedDagTarget();
    assert.equal(focusedTarget?.dagId, 'dag-slurm-1');
    assert.equal(focusedTarget?.nodeId, 'cloudy_dispatch');
    assert.equal(focusedTarget?.slurmJobId, '842190');
    assert.ok(
      logRequests.some((u) => u.includes('/api/cluster/jobs/842190/logs')),
      'Cluster tab must auto-load Slurm logs for the focused DAG node job ID',
    );

    // 3. Switch away from Cluster tab, then jump to a DIFFERENT Slurm job ID;
    //    Cluster tab must reload logs for the new job rather than showing stale logs from 842190.
    modal.setTab('orchestrator');
    modal.openClusterForDagNode({
      dagId: 'dag-slurm-1',
      dagName: 'CGM Slurm Pipeline',
      node: {
        ...dag.nodes[0],
        id: 'cloudy_dispatch_2',
        label: 'Cloudy Grid Slurm Batch 2',
        slurm_job_id: '842191',
      },
    });
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(modal.getActiveTab(), 'cluster');
    assert.equal(modal.getClusterPanel().getFocusedDagTarget()?.slurmJobId, '842191');
    assert.ok(
      logRequests.some((u) => u.includes('/api/cluster/jobs/842191/logs')),
      'Cluster tab must reload Slurm logs when focused Slurm job ID changes across unmounts',
    );

    modal.destroy();
  });

  it('preserves strict HaloSight UI invariants across all connected Command Center components', () => {
    for (const rel of [
      'components/AgentDashboardModal.ts',
      'components/WorkerSupervisorPanel.ts',
      'components/AstroOrcaPanel.ts',
      'components/TerminalWorkbenchPanel.ts',
      'components/ClusterWorkbenchPanel.ts',
    ]) {
      const code = readSrc(rel);
      assert.ok(!code.includes('\u00b7'), `${rel} must not contain middle-dot separators`);
      assert.ok(!code.includes('\u2022'), `${rel} must not contain bullet separators`);
    }
  });
});
