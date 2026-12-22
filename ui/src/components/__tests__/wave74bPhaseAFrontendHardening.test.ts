import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  AstroOrcaPanel,
  type DagTemplate,
  type WorkflowDag,
} from '../AstroOrcaPanel';
import {
  ClusterWorkbenchPanel,
  createDefaultSbatchDraft,
  validateSbatchFormDraft,
  type ClusterStatusResponse,
  type SbatchPreviewResponse,
  type SbatchSubmitResponse,
} from '../ClusterWorkbenchPanel';
import {
  BASE_FLOATING_Z_INDEX,
  FloatingWindowManager,
  buildPopOutUrl,
  clampWindowRect,
} from '../FloatingWindowManager';
import {
  buildBulkMissingBackendsCommand,
  type BackendPackageStatusItem,
} from '../SettingsModal';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

class MiniElement {
  readonly tagName: string;
  id = '';
  className = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: MiniElement[] = [];
  parentNode: MiniElement | null = null;
  hidden = false;
  tabIndex = 0;
  type = '';
  value = '';
  checked = false;
  disabled = false;
  private _text = '';
  private _innerHTML = '';
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  focused = false;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  get isConnected(): boolean {
    return this.parentNode !== null || this.tagName === 'BODY';
  }

  get textContent(): string {
    return this._text;
  }
  set textContent(v: string) {
    this._text = String(v ?? '');
  }

  get innerHTML(): string {
    return this._innerHTML;
  }
  set innerHTML(v: string) {
    this._innerHTML = String(v ?? '');
    if (v === '') this.children = [];
  }

  classList = {
    add: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const n of names) set.add(n);
      this.className = Array.from(set).join(' ');
    },
    remove: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const n of names) set.delete(n);
      this.className = Array.from(set).join(' ');
    },
    toggle: (name: string, force?: boolean) => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      const has = set.has(name);
      const next = force ?? !has;
      if (next) set.add(name);
      else set.delete(name);
      this.className = Array.from(set).join(' ');
      return next;
    },
    contains: (name: string) => this.className.split(/\s+/).filter(Boolean).includes(name),
  };

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }

  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }

  appendChild(child: MiniElement): MiniElement {
    if (child.parentNode) {
      const i = child.parentNode.children.indexOf(child);
      if (i !== -1) child.parentNode.children.splice(i, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: MiniElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  removeChild(child: MiniElement): MiniElement {
    const i = this.children.indexOf(child);
    if (i !== -1) this.children.splice(i, 1);
    child.parentNode = null;
    return child;
  }

  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const i = list.indexOf(fn);
    if (i !== -1) list.splice(i, 1);
  }

  dispatch(type: string, ev: Record<string, unknown> = {}): void {
    const event = {
      target: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      ...ev,
    };
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(event);
    }
  }

  contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }

  closest(selector: string): MiniElement | null {
    let cur: MiniElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  matches(selector: string): boolean {
    for (const part of selector.split(',').map((s) => s.trim())) {
      if (part === 'button' && this.tagName === 'BUTTON') return true;
      if (part.startsWith('.') && this.classList.contains(part.slice(1))) return true;
      const attrMatch = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);
      if (attrMatch) {
        const [, attr, val] = attrMatch;
        let actual = this.getAttribute(attr);
        if (actual === null && attr.startsWith('data-')) {
          const camel = attr.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
          if (camel in this.dataset) actual = this.dataset[camel];
        }
        if (val === undefined && actual !== null) return true;
        if (val !== undefined && actual === val) return true;
      }
    }
    return false;
  }

  querySelector(selector: string): MiniElement | null {
    for (const c of this.children) {
      if (c.matches(selector)) return c;
      const hit = c.querySelector(selector);
      if (hit) return hit;
    }
    return null;
  }

  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    for (const c of this.children) {
      if (c.matches(selector)) out.push(c);
      out.push(...c.querySelectorAll(selector));
    }
    return out;
  }

  focus(): void {
    this.focused = true;
  }
}

function installMiniDom(): {
  body: MiniElement;
  winListeners: Map<string, Array<(ev: unknown) => void>>;
  dispatchWin: (type: string, ev?: Record<string, unknown>) => void;
  restore: () => void;
} {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevHTMLElement = globalThis.HTMLElement;
  const body = new MiniElement('body');
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();

  const fakeDoc = {
    body,
    activeElement: null as MiniElement | null,
    createElement: (tag: string) => new MiniElement(tag),
    createElementNS: (_ns: string, tag: string) => new MiniElement(tag),
    createComment: (txt: string) => {
      const c = new MiniElement('#comment');
      c.textContent = txt;
      return c;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: (s: string) => body.querySelector(s),
    querySelectorAll: (s: string) => body.querySelectorAll(s),
  };

  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 800,
    location: { href: 'http://localhost:5173/' },
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = winListeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i !== -1) list.splice(i, 1);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  (globalThis as unknown as Record<string, unknown>).document = fakeDoc;
  (globalThis as unknown as Record<string, unknown>).window = fakeWin;
  (globalThis as unknown as Record<string, unknown>).HTMLElement = MiniElement;

  return {
    body,
    winListeners,
    dispatchWin: (type: string, ev: Record<string, unknown> = {}) => {
      for (const fn of [...(winListeners.get(type) ?? [])]) {
        fn(ev);
      }
    },
    restore: () => {
      (globalThis as unknown as Record<string, unknown>).document = prevDoc;
      (globalThis as unknown as Record<string, unknown>).window = prevWin;
      (globalThis as unknown as Record<string, unknown>).HTMLElement = prevHTMLElement;
    },
  };
}

describe('Wave-74B Phase A: FloatingWindowManager hardening', () => {
  it('blocks unsafe customUrl schemes and cross-origin URLs in buildPopOutUrl, omits noopener, and detects blocked popups', () => {
    const base = 'https://studio.halosight.org/app';
    const jsUrl = buildPopOutUrl(
      { windowId: 'w1', customUrl: 'javascript:alert(1)' },
      base,
    );
    assert.ok(jsUrl.startsWith('https://studio.halosight.org/'), 'javascript: URL must be rejected');
    assert.ok(!jsUrl.includes('javascript:'));

    const dataUrl = buildPopOutUrl(
      { windowId: 'w1', customUrl: 'data:text/html,<script>alert(1)</script>' },
      base,
    );
    assert.ok(dataUrl.startsWith('https://studio.halosight.org/'), 'data: URL must be rejected');

    const crossOrigin = buildPopOutUrl(
      { windowId: 'w1', customUrl: 'https://evil.example/steal' },
      base,
    );
    assert.ok(crossOrigin.startsWith('https://studio.halosight.org/'), 'cross-origin URL must be rejected');

    const sameOrigin = buildPopOutUrl(
      { windowId: 'w1', customUrl: '/companion?toolkit=cloudy' },
      base,
    );
    assert.equal(sameOrigin, 'https://studio.halosight.org/companion?toolkit=cloudy');

    const dom = installMiniDom();
    try {
      const calls: Array<{ url: string; features: string }> = [];
      const broadcasts: unknown[] = [];
      const popOutEvents: Array<{ id: string; popup: Window | null; opened?: boolean }> = [];
      let nextPopup: ({ closed: boolean; opener: unknown } & Record<string, unknown>) | null = null;
      const mgr = new FloatingWindowManager({
        broadcastChannelFactory: () => ({
          onmessage: null,
          postMessage: (msg: unknown) => broadcasts.push(msg),
          addEventListener: () => {},
          removeEventListener: () => {},
          close: () => {},
        }),
        windowOpener: (url, _target, features) => {
          calls.push({ url, features });
          return nextPopup as unknown as Window | null;
        },
        syncStore: false,
      });

      // Blocked popup (window.open returns null) must NOT mark poppedOut=true or close the floating window
      const h = mgr.openWindow({
        id: 'pop-sec',
        title: 'Popout Sec',
        popOutUrl: 'javascript:void(0)',
        onPopOut: (id, popup, opened) => popOutEvents.push({ id, popup, opened }),
      });
      mgr.popOutWindow(h.id, { closeFloatingOnSuccess: true });
      assert.equal(calls.length, 1);
      assert.ok(!calls[0].url.startsWith('javascript:'));
      assert.ok(!calls[0].features.includes('noopener'), 'popOutWindow must omit noopener so null detects blocked popups');
      assert.ok(mgr.getWindow('pop-sec') !== null, 'blocked popup must leave floating window open');
      assert.equal(h.getSnapshot()?.poppedOut, false, 'blocked popup returning null must keep poppedOut=false');
      assert.equal(
        broadcasts.filter((m) => (m as { kind?: string }).kind === 'sync').length,
        0,
        'blocked popup must not broadcast sync state',
      );
      assert.deepEqual(popOutEvents, [{ id: 'pop-sec', popup: null, opened: false }]);

      // Successful popup clears popup.opener = null, tracks closed state, and honors closeFloatingOnSuccess
      const fakePopup = { closed: false, opener: { sentinel: true } };
      nextPopup = fakePopup;
      mgr.popOutWindow(h.id);
      assert.equal(fakePopup.opener, null, 'popOutWindow must sever popup.opener after opening');
      assert.equal(h.getSnapshot()?.poppedOut, true);
      assert.ok(
        broadcasts.some((m) => (m as { kind?: string }).kind === 'sync'),
        'opened popup must broadcast initial sync state',
      );
      fakePopup.closed = true;
      assert.equal(h.getSnapshot()?.poppedOut, false, 'toSnapshot must clear poppedOut when popup.closed is true');

      const fakePopup2 = { closed: false, opener: { sentinel: true } };
      nextPopup = fakePopup2;
      const h2 = mgr.openWindow({ id: 'pop-close', title: 'Popout Close' });
      mgr.popOutWindow(h2.id, { closeFloatingOnSuccess: true });
      assert.equal(fakePopup2.opener, null);
      assert.equal(mgr.getWindow('pop-close'), null, 'closeFloatingOnSuccess must close window when popup opens');
      mgr.dispose();
    } finally {
      dom.restore();
    }
  });

  it('uses textContent for string content, avoids duplicate listeners, cleans up on blur, and bounds z-index below --z-modal', () => {
    assert.ok(BASE_FLOATING_Z_INDEX < 200, 'BASE_FLOATING_Z_INDEX must be below --z-modal (200)');
    const fwCss = readSrc('styles/floating-windows.css');
    assert.match(fwCss, /z-index:\s*var\(--z-floating,\s*120\)/);
    assert.match(fwCss, /z-index:\s*var\(--z-floating-dock,\s*180\)/);

    const dom = installMiniDom();
    try {
      const mgr = new FloatingWindowManager({
        broadcastChannelFactory: () => null,
        syncStore: false,
      });

      let focusCount = 0;
      const h1 = mgr.openWindow({
        id: 'sec-win',
        title: 'XSS Guard',
        content: '<img src=x onerror=alert(1)>',
        onFocus: () => {
          focusCount += 1;
        },
      });
      const bodyEl = h1.bodyEl as unknown as MiniElement;
      assert.equal(bodyEl.innerHTML, '', 'string content must not be assigned via innerHTML');
      assert.equal(bodyEl.textContent, '<img src=x onerror=alert(1)>');

      const winEl = h1.el as unknown as MiniElement;
      const hasPointer = (winEl.listeners.get('pointerdown')?.length ?? 0) > 0;
      const hasMouse = (winEl.listeners.get('mousedown')?.length ?? 0) > 0;
      assert.notEqual(hasPointer, hasMouse, 'must register only pointer OR mouse down, never both');

      // Drag cleanup on window blur
      const titlebar = winEl.querySelector('.cgs-fw-titlebar')!;
      titlebar.dispatch('pointerdown', { button: 0, clientX: 100, clientY: 100 });
      assert.equal(winEl.classList.contains('is-dragging'), true);
      dom.dispatchWin('blur');
      assert.equal(winEl.classList.contains('is-dragging'), false);
      assert.equal(dom.winListeners.get('pointermove')?.length ?? 0, 0);

      // Titlebar keydown ignores bubbled events from child buttons
      const beforeX = h1.getSnapshot()!.rect.x;
      const closeBtn = winEl.querySelector('[data-action="close"]')!;
      titlebar.dispatch('keydown', { key: 'ArrowRight', target: closeBtn });
      assert.equal(h1.getSnapshot()!.rect.x, beforeX, 'bubbled keydown from child button must not nudge window');

      // tileAll syncs maximize button state
      h1.toggleMaximize();
      const maxBtn = winEl.querySelector('[data-action="maximize"]')!;
      assert.match(maxBtn.getAttribute('aria-label') ?? '', /^Restore /);
      mgr.tileAll('left-right');
      assert.match(maxBtn.getAttribute('aria-label') ?? '', /^Maximize /);

      // Repeated focus compacts z-index within bounded range (< 180)
      const h2 = mgr.openWindow({ id: 'z-win-2', title: 'Second' });
      for (let i = 0; i < 80; i++) {
        mgr.focusWindow(i % 2 === 0 ? h1.id : h2.id);
      }
      assert.ok(h1.getSnapshot()!.zIndex < 180, 'zIndex must remain compacted below dock/modal layer');
      assert.ok(h2.getSnapshot()!.zIndex < 180, 'zIndex must remain compacted below dock/modal layer');
      assert.ok(focusCount > 0);

      mgr.dispose();
    } finally {
      dom.restore();
    }
  });

  it('clamps narrow viewports so windows and right-side titlebar controls never overflow', () => {
    const narrow = clampWindowRect(
      { x: 500, y: 10, width: 600, height: 500 },
      { width: 320, height: 480, topInset: 48, bottomInset: 56, sideInset: 12 },
    );
    assert.ok(narrow.width <= 320 - 24, 'width must fit narrow viewport');
    assert.ok(narrow.x >= 12, 'left edge must respect sideInset');
    assert.ok(narrow.x + narrow.width <= 320 - 12, 'right edge must remain inside viewport');
  });
});

describe('Wave-74B Phase A: ClusterWorkbenchPanel hardening', () => {
  it('rejects shell metacharacters in gpuType and rejects NaN numeric fields', () => {
    const draft = createDefaultSbatchDraft('powderday');
    assert.ok(validateSbatchFormDraft({ ...draft, gpuType: 'a100; id' }));
    assert.ok(validateSbatchFormDraft({ ...draft, nodes: Number.NaN }));
    assert.ok(validateSbatchFormDraft({ ...draft, cpusPerTask: Number.NaN }));
    assert.equal(validateSbatchFormDraft({ ...draft, gpus: 1, gpuType: 'a100' }), null);
  });

  it('rejects non-JSON 2xx responses without corrupting status, guards submitBatchJob re-entrancy, and aborts preview on edit/unmount', async () => {
    let statusCalls = 0;
    let submitCalls = 0;
    let resolveSubmit!: (r: Response) => void;
    let previewAborted = false;
    let statusAborted = false;

    const validStatus: ClusterStatusResponse = {
      slurm_available: true,
      binaries: { squeue: true, sinfo: true, sacct: true, sbatch: true },
      hostname: 'compute01',
      cpu_cores: 32,
      ram_total_mb: 320000,
      ram_available_mb: 250000,
      workspace_jobs_dir: '/tmp/jobs',
      partitions: [
        {
          name: 'public',
          availability: 'up',
          timelimit: '1-00:00:00',
          nodes: 10,
          state: 'idle',
          cpus_per_node: '32',
          memory_mb: '256000',
          gres: 'none',
        },
      ],
      active_jobs: [],
      warnings: [],
    };
    const previewResp: SbatchPreviewResponse = {
      toolkit: 'yt',
      job_name: 'halosight_yt',
      partition: 'public',
      nodes: 1,
      cpus_per_task: 16,
      mem_gb: 64,
      gpus: 0,
      walltime: '02:00:00',
      output_dir: '/tmp/jobs',
      script_filename: 'halosight_yt.sbatch',
      script: '#!/usr/bin/env bash\n',
      estimated_command: 'python3 -m yt',
      warnings: [],
    };
    const submitResp: SbatchSubmitResponse = {
      job_id: '9001',
      job_name: 'halosight_yt',
      toolkit: 'yt',
      script_path: '/tmp/jobs/halosight_yt.sbatch',
      log_path: '/tmp/jobs/9001.out',
      err_path: '/tmp/jobs/9001.err',
      script: '#!/usr/bin/env bash\n',
    };

    const fetchImpl: typeof fetch = (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/cluster/status')) {
        statusCalls += 1;
        if (statusCalls === 1) {
          return Promise.resolve(new Response('<html>502 Bad Gateway</html>', { status: 200 }));
        }
        if (statusCalls === 2) {
          return Promise.resolve(new Response(JSON.stringify(validStatus), { status: 200 }));
        }
        return new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener('abort', () => {
            statusAborted = true;
            rej(new DOMException('Aborted', 'AbortError'));
          });
        });
      }
      if (url.endsWith('/api/cluster/sbatch/preview')) {
        if (init?.signal) {
          init.signal.addEventListener('abort', () => {
            previewAborted = true;
          });
        }
        return Promise.resolve(new Response(JSON.stringify(previewResp), { status: 200 }));
      }
      if (url.endsWith('/api/cluster/sbatch/submit')) {
        submitCalls += 1;
        return new Promise<Response>((r) => {
          resolveSubmit = r;
        });
      }
      return Promise.resolve(new Response('{}', { status: 200 }));
    };

    const panel = new ClusterWorkbenchPanel({ fetchImpl });

    // Non-JSON 200 must NOT corrupt status
    await panel.refreshStatus();
    assert.equal(panel.getActiveJobCount(), 0);
    assert.ok((panel as unknown as { statusError: string }).statusError.includes('Invalid JSON'));

    // Valid status + preview
    await panel.refreshStatus();
    await panel.requestPreview();
    assert.equal(panel.hasCurrentPreview(), true);

    // Re-entrant submitBatchJob must not fire a second POST
    (panel as unknown as { confirmChecked: boolean }).confirmChecked = true;
    const p1 = panel.submitBatchJob();
    const p2 = panel.submitBatchJob();
    await p2;
    assert.equal(submitCalls, 1, 'second concurrent submitBatchJob call must be ignored');
    resolveSubmit(new Response(JSON.stringify(submitResp), { status: 200 }));
    await p1;

    // unmount() aborts in-flight status fetch
    const pendingStatus = panel.refreshStatus();
    panel.unmount();
    await pendingStatus;
    assert.equal(statusAborted, true, 'unmount() must abort in-flight statusAbort');

    // invalidatePreview() aborts in-flight preview
    const previewPanel = new ClusterWorkbenchPanel({
      fetchImpl: (_input, init) =>
        new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener('abort', () => {
            previewAborted = true;
            rej(new DOMException('Aborted', 'AbortError'));
          });
        }),
    });
    const pendingPreview = previewPanel.requestPreview();
    (previewPanel as unknown as { invalidatePreview: () => void }).invalidatePreview();
    await pendingPreview;
    assert.equal(previewAborted, true, 'invalidatePreview() must abort in-flight previewAbort');

    // Keyboard-accessible partition rows & in-place confirm check in source
    const src = readSrc('components/ClusterWorkbenchPanel.ts');
    assert.match(src, /class="cluster-wb-part-row" tabindex="0" role="button"/);
    assert.match(src, /ev\.key === 'Enter' \|\| ev\.key === ' '/);
    panel.destroy();
    previewPanel.destroy();
  });
});

describe('Wave-74B Phase A: AstroOrcaPanel hardening', () => {
  function failedDag(): WorkflowDag {
    return {
      id: 'dag-err',
      name: 'Failed Pipeline',
      description: 'Test error display',
      template_id: 'tpl-1',
      status: 'failed',
      worker_state: 'failed',
      topological_order: ['n1'],
      ready_nodes: [],
      execution_log: [],
      created_at_ms: 1,
      updated_at_ms: 1,
      edges: [],
      nodes: [
        {
          id: 'n1',
          label: 'VoigtFit Step',
          tool: 'voigtfit',
          role: 'Fitter',
          description: 'Fit lines',
          params: {},
          status: 'pending_approval',
          worker_state: 'waiting_approval',
          approval_gate: { required: true, prompt: 'Check fit', status: 'pending' },
          input_artifacts: [],
          output_artifact: null,
          error: 'Chi-squared diverged on Mg II doublet',
        },
      ],
    };
  }

  it('tracks transient refresh failures without locking loadedOnce, accumulates errors, and handles non-JSON mutation errors', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/orchestrator/templates')) {
        return new Response('Service Unavailable', { status: 503 });
      }
      if (url.endsWith('/api/orchestrator/dags') && (init?.method ?? 'GET') === 'GET') {
        return new Response('Bad Gateway', { status: 502 });
      }
      if (url.endsWith('/api/orchestrator/dags') && init?.method === 'POST') {
        return new Response('<html>504 Gateway Timeout</html>', { status: 504 });
      }
      return new Response('{}', { status: 200 });
    };

    const panel = new AstroOrcaPanel({ fetchImpl });
    await panel.refresh();

    assert.equal((panel as unknown as { loadedOnce: boolean }).loadedOnce, false);
    const errMsg = (panel as unknown as { errorMessage: string }).errorMessage;
    assert.ok(errMsg.includes('HTTP 503'), 'must include templates HTTP error');
    assert.ok(errMsg.includes('HTTP 502'), 'must include dags HTTP error');

    // Non-JSON 504 on mutation must report HTTP 504, not generic Network error
    await panel.instantiateTemplate('tpl-1');
    const mutErr = (panel as unknown as { errorMessage: string }).errorMessage;
    assert.ok(mutErr.includes('HTTP 504'), `expected HTTP 504 error, got: ${mutErr}`);
  });

  it('renders non-nested node select and approval buttons, Refresh/Retry button, and node error alert', () => {
    const dom = installMiniDom();
    try {
      const container = new MiniElement('div');
      dom.body.appendChild(container);
      const templates: DagTemplate[] = [];
      const panel = new AstroOrcaPanel({
        fetchImpl: async () => new Response(JSON.stringify({ templates, dags: [] }), { status: 200 }),
      });
      (panel as unknown as { dags: WorkflowDag[]; activeDagId: string; selectedNodeId: string; loadedOnce: boolean }).dags = [
        failedDag(),
      ];
      (panel as unknown as { activeDagId: string }).activeDagId = 'dag-err';
      (panel as unknown as { selectedNodeId: string }).selectedNodeId = 'n1';
      (panel as unknown as { loadedOnce: boolean }).loadedOnce = true;

      panel.mount(container as unknown as HTMLElement);

      // Retry/Refresh button exists
      assert.ok(container.querySelector('[data-orca-refresh]'), 'Refresh/Retry button must exist');

      // Node card is <article> (not role="button") with sibling select & approve buttons
      const nodeEl = container.querySelector('[data-orca-node-id="n1"]')!;
      assert.equal(nodeEl.tagName, 'ARTICLE');
      assert.equal(nodeEl.getAttribute('role'), null);
      const selectBtn = nodeEl.querySelector('[data-orca-node-select="n1"]')!;
      const approveBtn = nodeEl.querySelector('[data-orca-approve-node="n1"]')!;
      assert.equal(selectBtn.tagName, 'BUTTON');
      assert.equal(approveBtn.tagName, 'BUTTON');
      assert.equal(selectBtn.contains(approveBtn), false, 'Approve button must NOT be nested inside select button');

      // Node error alert is rendered in Step Inspector
      const errAlert = container.querySelector('[data-orca-node-error="n1"]')!;
      assert.ok(errAlert, 'selected.error must be rendered in Step Inspector');
      assert.equal(errAlert.getAttribute('role'), 'alert');
      assert.equal(errAlert.textContent, 'Chi-squared diverged on Mg II doublet');
    } finally {
      dom.restore();
    }
  });
});

describe('Wave-74B Phase A: SettingsModal Scientific Backends & UX hardening', () => {
  it('keeps source-build hints out of the bulk install command (89C)', () => {
    const base = { toolkit_id: 'x', category: 'c', kind: 'python', import_name: 'x', installed: false, version: null, mode: 'auto' as const };
    const pkgs = [
      { ...base, id: 'rbcodes', name: 'rbcodes', pip_package: 'rbcodes', install_cmd: 'pip install git+https://github.com/rongmon/rbcodes.git' },
      { ...base, id: 'rascas', name: 'RASCAS', pip_package: 'rascas', install_cmd: 'No pip package: build RASCAS from source' },
      { ...base, id: 'emcee', name: 'emcee', pip_package: 'emcee', install_cmd: 'pip install emcee' },
    ];
    assert.equal(
      buildBulkMissingBackendsCommand(pkgs, 'pip'),
      'pip install git+https://github.com/rongmon/rbcodes.git emcee',
    );
  });

  it('handles missing install_cmd safely in buildBulkMissingBackendsCommand', () => {
    const pkgs = [
      {
        id: 'PyNeb',
        toolkit_id: 'pyneb',
        name: 'PyNeb',
        category: 'Nebular',
        kind: 'python',
        import_name: 'pyneb',
        pip_package: 'PyNeb',
        install_cmd: undefined as unknown as string,
        installed: false,
        version: null,
        mode: 'auto',
        effective_mode: 'preview',
      } as BackendPackageStatusItem,
    ];
    assert.equal(buildBulkMissingBackendsCommand(pkgs, 'pip'), null);
  });

  it('verifies abort helpers, aria-pressed, normalized keys, clipboard fallback, focus trap order, and reset confirmation in SettingsModal.ts', () => {
    const src = readSrc('components/SettingsModal.ts');
    assert.match(src, /private abortBackendsProbe\(\): void/);
    assert.match(src, /private abortDetectProbe\(\): void/);
    assert.match(src, /this\.abortBackendsProbe\(\);/);
    assert.match(src, /this\.abortDetectProbe\(\);/);
    assert.match(src, /data-backends-filter="all" aria-pressed="true"/);
    assert.match(src, /data-backends-cmd-flavor="pip" aria-pressed="true"/);
    assert.match(src, /private async writeClipboardText\(/);
    assert.match(src, /btn\.dataset\.origLabel/);
    assert.match(src, /btn\.dataset\.resetArmed !== 'true'/);
    assert.match(src, /Array\.isArray\(data\.packages\)\s*\?\s*data\.packages(?:\.filter\([\s\S]*?\))?\s*:\s*\[\]/);
    assert.match(src, /const normKey = (?:pkg\.id|pkgId)\.trim\(\)\.toLowerCase\(\);/);
    assert.doesNotMatch(src, /private previousFocus:/);
    // Focus trap activates AFTER aria-hidden="false"
    const ariaFalseIdx = src.indexOf("this.el.setAttribute('aria-hidden', 'false')");
    const activateMatch = /\(this\._focusTrap \?\?= (?:new ModalFocusTrap\(this\.el\)|this\.createFocusTrap\(\))\)\.activate\(\);/.exec(
      src.slice(Math.max(0, ariaFalseIdx)),
    );
    assert.ok(ariaFalseIdx > 0 && activateMatch !== null, '_focusTrap.activate() must run after aria-hidden="false"');
  });
});
