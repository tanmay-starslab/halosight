import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { GalacticDynamicsModal } from '../components/GalacticDynamicsModal';
import { GalaxToolkitModal } from '../components/GalaxToolkitModal';
import { GalapyToolkitModal } from '../components/GalapyToolkitModal';
import { LensingPhaseSpaceModal } from '../components/LensingPhaseSpaceModal';

function readUiFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 174A galaxy, dynamics, and lensing modals shimmer skeletons & semantic cursors', () => {
  it('GalacticDynamicsModal wires shared shimmer skeletons and semantic data-cursor attributes', () => {
    const src = readUiFile('src/components/GalacticDynamicsModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /data-slot="preset-select"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="export-csv"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="export-latex"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="export-bibtex"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="close"\s+data-cursor="pointer"/);

    for (const tab of ['orbit', 'gaia', 'rotation', 'catalog']) {
      assert.match(src, new RegExp(`data-tab="${tab}"\\s+data-cursor="pointer"`));
    }
    for (const canvas of ['xy', 'rz', 'lindblad', 'toomre', 'rot', 'actions', 'energy']) {
      assert.match(src, new RegExp(`data-canvas="${canvas}"\\s+data-cursor="crosshair"`));
    }

    assert.match(src, /data-bench-id="\$\{escapeHtml\(b\.id\)\}"\s+data-cursor="pointer"/);
    assert.match(src, /label: 'Loading orbital integrals and action-angle metrics'/);
    assert.match(src, /label: 'Loading Gaia DR3 halo benchmarks'/);
    assert.doesNotMatch(src, /\.style\.cursor\s*=/);
  });

  it('GalacticDynamicsModal.refreshAll renders accessible shimmer skeletons on cold load', async () => {
    const origFetch = globalThis.fetch;
    let resolveFetch!: (res: Response) => void;
    const pendingFetch = new Promise<Response>((res) => {
      resolveFetch = res;
    });
    globalThis.fetch = (async () => pendingFetch) as typeof fetch;

    try {
      const modal = Object.create(GalacticDynamicsModal.prototype) as Record<string, unknown>;
      modal.destroyed = false;
      modal.pendingRefresh = false;
      modal.integrateAbortController = null;
      modal.reqSeq = 0;
      modal.data = null;
      modal.statusEl = { textContent: '' };
      modal.kpiStripEl = { innerHTML: '' };
      modal.benchTableBodyEl = { innerHTML: '' };
      modal.buildPayload = () => ({ preset: 'gd1_stream' });
      modal.renderKpis = () => {};
      modal.renderBadges = () => {};
      modal.renderBenchmarkTable = () => {};
      modal.redrawActiveTab = () => {};
      modal.opts = {};

      const req = (modal as unknown as { refreshAll: () => Promise<void> }).refreshAll();
      const kpiHtml = (modal.kpiStripEl as { innerHTML: string }).innerHTML;
      const tableHtml = (modal.benchTableBodyEl as { innerHTML: string }).innerHTML;

      assert.match(kpiHtml, /class="cgs-skeleton-stack"/);
      assert.match(kpiHtml, /role="status"/);
      assert.match(kpiHtml, /aria-busy="true"/);
      assert.match(kpiHtml, /aria-label="Loading orbital integrals and action-angle metrics"/);

      assert.match(tableHtml, /class="cgs-skeleton-stack"/);
      assert.match(tableHtml, /role="status"/);
      assert.match(tableHtml, /aria-busy="true"/);
      assert.match(tableHtml, /aria-label="Loading Gaia DR3 halo benchmarks"/);

      resolveFetch(
        new Response(
          JSON.stringify({
            diagnostics: { max_rel_energy_err: 1e-11 },
            stream_particles: [],
            elapsed_ms: 4.2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      await req;
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('GalaxToolkitModal wires shared shimmer skeletons and semantic data-cursor attributes', () => {
    const src = readUiFile('src/components/GalaxToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /data-galax-run\s+data-cursor="pointer"/);
    assert.match(src, /data-galax-popout\s+data-cursor="pointer"/);
    assert.match(src, /data-galax-close\s+data-cursor="pointer"/);
    assert.match(src, /data-galax-loading/);
    assert.match(src, /label: 'Integrating galax orbit and tidal stream'/);
    assert.match(src, /label: 'Loading forward-mode autodiff gradients'/);

    for (const tab of ['orbits', 'conservation', 'gradients', 'export']) {
      assert.match(src, new RegExp(`data-galax-tab="${tab}"\\s+data-cursor="pointer"`));
    }
    for (const canvas of ['xy', 'rz', 'drift', 'rotcurve', 'grad']) {
      assert.match(src, new RegExp(`data-galax-canvas="${canvas}"\\s+data-cursor="crosshair"`));
    }
    for (const exp of ['csv', 'stream_csv', 'rotcurve_csv', 'latex', 'png', 'json', 'py', 'bib']) {
      assert.match(src, new RegExp(`data-galax-export="${exp}"\\s+data-cursor="pointer"`));
    }
    assert.doesNotMatch(src, /\.style\.cursor\s*=/);
  });

  it('GalaxToolkitModal.runSimulation toggles cold-loading shimmer visibility across fetch lifecycle', async () => {
    const origFetch = globalThis.fetch;
    let resolveFetch!: (res: Response) => void;
    const pendingFetch = new Promise<Response>((res) => {
      resolveFetch = res;
    });
    globalThis.fetch = (async () => pendingFetch) as typeof fetch;

    try {
      const loadingEl = { hidden: true };
      const modal = Object.create(GalaxToolkitModal.prototype) as Record<string, unknown>;
      modal.runAbort = null;
      modal.runRequestGen = 0;
      modal.lastResult = null;
      modal.request = { preset_id: 'gd1_stream' };
      modal.backdrop = {
        querySelector: (sel: string) => (sel === '[data-galax-loading]' ? loadingEl : null),
      };
      modal.setError = () => {};
      modal.renderResults = () => {};

      const req = (modal as unknown as { runSimulation: () => Promise<void> }).runSimulation();
      assert.equal(loadingEl.hidden, false, 'cold-loading shimmer must be visible while initial fetch is pending');

      resolveFetch(
        new Response(JSON.stringify({ summary: {}, run_galax_py: '', bibtex: '' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await req;
      assert.equal(loadingEl.hidden, true, 'cold-loading shimmer must hide once results arrive');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('GalapyToolkitModal wires shared shimmer skeletons and semantic data-cursor attributes', () => {
    const src = readUiFile('src/components/GalapyToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /data-action="run"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="close"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="toggle-sed-mode"\s+data-cursor="pointer"/);
    assert.match(src, /label: 'Loading GalaPy SED summary metrics'/);
    assert.match(src, /label: 'Synthesizing GalaPy panchromatic SED'/);

    for (const tab of ['sed', 'sfh', 'photometry', 'export']) {
      assert.match(src, new RegExp(`data-tab="${tab}"\\s+data-cursor="pointer"`));
    }
    for (const canvas of ['sed', 'sfh']) {
      assert.match(src, new RegExp(`data-canvas="${canvas}"\\s+data-cursor="crosshair"`));
    }
    assert.doesNotMatch(src, /\.style\.cursor\s*=/);
  });

  it('GalapyToolkitModal.runModel renders accessible shimmer skeletons on cold load', async () => {
    const origFetch = globalThis.fetch;
    let resolveFetch!: (res: Response) => void;
    const pendingFetch = new Promise<Response>((res) => {
      resolveFetch = res;
    });
    globalThis.fetch = (async () => pendingFetch) as typeof fetch;

    try {
      const kpisEl = { innerHTML: '' };
      const panelEl = { innerHTML: '' };
      const statusEl = { textContent: '' };
      const modal = Object.create(GalapyToolkitModal.prototype) as Record<string, unknown>;
      modal.runController = null;
      modal.runRequestGen = 0;
      modal.result = null;
      modal.req = { preset_id: 'highz_dsfg' };
      modal.backdrop = {
        querySelector: (sel: string) => {
          if (sel === '[data-slot="kpis"]') return kpisEl;
          if (sel === '[data-slot="panel"]') return panelEl;
          if (sel === '[data-slot="status-text"]') return statusEl;
          return null;
        },
      };
      modal.clearErrorBanner = () => {};
      modal.renderEngineBadge = () => {};
      modal.renderKpis = () => {};
      modal.renderActivePanel = () => {};

      const req = (modal as unknown as { runModel: () => Promise<void> }).runModel();

      assert.match(kpisEl.innerHTML, /class="cgs-skeleton-stack"/);
      assert.match(kpisEl.innerHTML, /role="status"/);
      assert.match(kpisEl.innerHTML, /aria-busy="true"/);
      assert.match(kpisEl.innerHTML, /aria-label="Loading GalaPy SED summary metrics"/);

      assert.match(panelEl.innerHTML, /class="cgs-skeleton-stack"/);
      assert.match(panelEl.innerHTML, /role="status"/);
      assert.match(panelEl.innerHTML, /aria-busy="true"/);
      assert.match(panelEl.innerHTML, /aria-label="Synthesizing GalaPy panchromatic SED"/);

      resolveFetch(
        new Response(
          JSON.stringify({
            engine_mode: 'analytical_preview',
            summary: { energy_balance_ratio: 1.0 },
            sed: [],
            photometry: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
      await req;
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('LensingPhaseSpaceModal replaces raw loading banners with shimmer skeletons, wires semantic cursors, and enforces >=24px touch targets', () => {
    const src = readUiFile('src/components/LensingPhaseSpaceModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(
      src,
      /import \{ lockGlobalCursor, setElementCursor \} from '\.\.\/lib\/cursorState';/,
    );
    assert.match(src, /data-tab="lensing"\s+data-cursor="pointer"/);
    assert.match(src, /data-tab="phase-space"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="close"\s+data-cursor="pointer"/);

    for (const canvas of ['lensing-map', 'delta-sigma', 'phase-space', 'zone-bars']) {
      assert.match(src, new RegExp(`data-canvas="${canvas}"\\s+data-cursor="crosshair"`));
    }
    for (const jump of ['ring', 'arc', 'quad']) {
      assert.match(src, new RegExp(`data-src-jump="${jump}"\\s+data-cursor="pointer"`));
    }

    assert.match(src, /setElementCursor\(canvas, 'grabbing'\)/);
    assert.match(src, /lockGlobalCursor\('grabbing'\)/);
    assert.match(src, /setElementCursor\(canvas, 'crosshair'\)/);
    assert.match(src, /setElementCursor\(canvas, best \? 'pointer' : 'crosshair'\)/);
    assert.match(src, /addEventListener\('lostpointercapture'/);
    assert.match(src, /releaseSourceDragLock\(\)/);
    assert.match(src, /\.lp-btn-xs \{[\s\S]*?min-height: 24px;[\s\S]*?min-width: 24px;/);

    assert.doesNotMatch(src, /Computing gravitational lensing maps\.\.\./);
    assert.doesNotMatch(src, /Solving 2D FFT gravitational lensing potential and ray-tracing arcs\.\.\./);
    assert.doesNotMatch(src, /Projecting cluster satellites into Rhee\+17 phase space\.\.\./);
    assert.doesNotMatch(src, /\.style\.cursor\s*=/);
  });

  it('LensingPhaseSpaceModal.fetchLensingAnalysis and fetchPhaseSpaceAnalysis render accessible shimmer skeletons on cold load', async () => {
    const origFetch = globalThis.fetch;

    try {
      let resolveLensing!: (res: Response) => void;
      const pendingLensing = new Promise<Response>((res) => {
        resolveLensing = res;
      });
      globalThis.fetch = (async () => pendingLensing) as typeof fetch;

      const modal = Object.create(LensingPhaseSpaceModal.prototype) as Record<string, unknown>;
      modal.destroyed = false;
      modal.pendingLensRefresh = false;
      modal.analyzeAbortController = null;
      modal.reqSeq = 0;
      modal.errorMsg = null;
      modal.activeTab = 'lensing';
      modal.lensingPreset = 'cluster_macs_nfw';
      modal.zLens = 0.35;
      modal.zSource = 1.5;
      modal.lensingData = null;
      modal.phasePreset = 'tng_cluster';
      modal.phaseData = null;
      modal.bodyEl = { innerHTML: '' };
      modal.renderLensingBody = () => {};
      modal.renderPhaseSpaceBody = () => {};

      const lensReq = (modal as unknown as { fetchLensingAnalysis: () => Promise<void> }).fetchLensingAnalysis();
      const lensHtml = (modal.bodyEl as { innerHTML: string }).innerHTML;
      assert.match(lensHtml, /class="cgs-skeleton-stack"/);
      assert.match(lensHtml, /role="status"/);
      assert.match(lensHtml, /aria-busy="true"/);
      assert.match(
        lensHtml,
        /aria-label="Solving 2D FFT gravitational lensing potential and ray-tracing arcs"/,
      );

      resolveLensing(
        new Response(JSON.stringify({ source_label: 'mock' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await lensReq;

      let resolvePhase!: (res: Response) => void;
      const pendingPhase = new Promise<Response>((res) => {
        resolvePhase = res;
      });
      globalThis.fetch = (async () => pendingPhase) as typeof fetch;
      modal.activeTab = 'phase-space';

      const phaseReq = (modal as unknown as { fetchPhaseSpaceAnalysis: () => Promise<void> }).fetchPhaseSpaceAnalysis();
      const phaseHtml = (modal.bodyEl as { innerHTML: string }).innerHTML;
      assert.match(phaseHtml, /class="cgs-skeleton-stack"/);
      assert.match(phaseHtml, /role="status"/);
      assert.match(phaseHtml, /aria-busy="true"/);
      assert.match(
        phaseHtml,
        /aria-label="Projecting cluster satellites into Rhee\+17 phase space"/,
      );

      resolvePhase(
        new Response(JSON.stringify({ source_label: 'mock', zone_stats: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await phaseReq;
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('clears cold-load skeletons on non-aborted fetch errors in GalacticDynamicsModal and GalapyToolkitModal', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'backend unavailable' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    try {
      const gdModal = Object.create(GalacticDynamicsModal.prototype) as Record<string, unknown>;
      gdModal.destroyed = false;
      gdModal.pendingRefresh = false;
      gdModal.integrateAbortController = null;
      gdModal.reqSeq = 0;
      gdModal.data = null;
      gdModal.statusEl = { textContent: '' };
      gdModal.kpiStripEl = { innerHTML: '' };
      gdModal.benchTableBodyEl = { innerHTML: '' };
      gdModal.buildPayload = () => ({ preset: 'gd1_stream' });
      gdModal.opts = {};

      await (gdModal as unknown as { refreshAll: () => Promise<void> }).refreshAll();
      assert.equal((gdModal.kpiStripEl as { innerHTML: string }).innerHTML, '');
      assert.equal((gdModal.benchTableBodyEl as { innerHTML: string }).innerHTML, '');

      const gpKpisEl = { innerHTML: '' };
      const gpPanelEl = { innerHTML: '' };
      const gpStatusEl = { textContent: '' };
      const gpModal = Object.create(GalapyToolkitModal.prototype) as Record<string, unknown>;
      gpModal.runController = null;
      gpModal.runRequestGen = 0;
      gpModal.result = null;
      gpModal.req = { preset_id: 'highz_dsfg' };
      gpModal.backdrop = {
        querySelector: (sel: string) => {
          if (sel === '[data-slot="kpis"]') return gpKpisEl;
          if (sel === '[data-slot="panel"]') return gpPanelEl;
          if (sel === '[data-slot="status-text"]') return gpStatusEl;
          return null;
        },
      };
      gpModal.showErrorBanner = () => {};

      await (gpModal as unknown as { runModel: () => Promise<void> }).runModel();
      assert.equal(gpKpisEl.innerHTML, '');
      assert.equal(gpPanelEl.innerHTML, '');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('LensingPhaseSpaceModal releases draggingSource and global cursor lock when fetchLensingAnalysis replaces body on error', async () => {
    const origFetch = globalThis.fetch;
    const origDoc = globalThis.document;
    const dataset: Record<string, string | undefined> = { cursorLock: 'grabbing' };
    (globalThis as unknown as { document: unknown }).document = {
      documentElement: { dataset },
    };
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'fft failed' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    try {
      const modal = Object.create(LensingPhaseSpaceModal.prototype) as Record<string, unknown>;
      modal.destroyed = false;
      modal.pendingLensRefresh = false;
      modal.analyzeAbortController = null;
      modal.reqSeq = 0;
      modal.errorMsg = null;
      modal.activeTab = 'lensing';
      modal.lensingPreset = 'cluster_macs_nfw';
      modal.zLens = 0.35;
      modal.zSource = 1.5;
      modal.lensingData = { cache_key: 'existing' };
      modal.draggingSource = true;
      modal.bodyEl = { innerHTML: '' };

      await (modal as unknown as { fetchLensingAnalysis: () => Promise<void> }).fetchLensingAnalysis();
      assert.equal(modal.draggingSource, false);
      assert.equal(dataset.cursorLock, undefined);
    } finally {
      globalThis.fetch = origFetch;
      (globalThis as unknown as { document: unknown }).document = origDoc;
    }
  });
});
