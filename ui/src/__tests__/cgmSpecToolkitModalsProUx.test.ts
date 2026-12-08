import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LinetoolsToolkitModal } from '../components/LinetoolsToolkitModal';
import { PyigmToolkitModal } from '../components/PyigmToolkitModal';
import { RbcodesToolkitModal } from '../components/RbcodesToolkitModal';
import { PpxfToolkitModal } from '../components/PpxfToolkitModal';

function readUiFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 176E CGM spectroscopy toolkit modals shimmer skeletons & semantic cursors', () => {
  it('LinetoolsToolkitModal wires shared shimmer skeletons, semantic cursors, and WCAG touch targets', () => {
    const src = readUiFile('src/components/LinetoolsToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /id="lt-preset" class="lt-tk-select" data-cursor="pointer"/);
    assert.match(src, /data-act="run" data-cursor="pointer"/);
    assert.match(src, /data-act="csv" data-cursor="pointer"/);
    assert.match(src, /data-act="json" data-cursor="pointer"/);
    assert.match(src, /data-act="python" data-cursor="pointer"/);
    assert.match(src, /data-act="close" data-cursor="pointer"/);
    assert.match(src, /data-remove-line="\$\{escapeHtml\(id\)\}" data-cursor="pointer"/);
    assert.match(src, /data-toggle-line="\$\{escapeHtml\(t\.id\)\}" data-cursor="pointer"/);

    for (const tab of ['stack', 'aodm', 'catalog', 'export']) {
      assert.match(src, new RegExp(`data-tab="${tab}" data-cursor="pointer"`));
    }
    assert.match(src, /id="lt-stack-canvas" class="lt-tk-canvas" data-cursor="crosshair"/);
    assert.match(src, /id="lt-aodm-canvas" class="lt-tk-canvas" data-cursor="crosshair"/);

    assert.match(src, /label: 'Loading linetools AbsSystem summary metrics'/);
    assert.match(src, /label: 'Running linetools CGM absorption line analysis'/);
    assert.match(src, /\.lt-tk-chip \{[\s\S]*?min-height: 24px;[\s\S]*?min-width: 24px;/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(src, /\[data-theme="light"\] \.lt-tk-dialog/);

    assert.doesNotMatch(src, /Running native Rust linetools engine\.\.\./);
    assert.doesNotMatch(src, /\.style\.cursor\s*=/);
  });

  it('LinetoolsToolkitModal.runAnalysis shows accessible shimmer on cold load and clears it on HTTP error and network failure', async () => {
    const origFetch = globalThis.fetch;

    try {
      // 1. Cold load -> HTTP 500 error path
      let resolveErrFetch!: (res: Response) => void;
      globalThis.fetch = (async () =>
        new Promise<Response>((res) => {
          resolveErrFetch = res;
        })) as typeof fetch;

      const modal = Object.create(LinetoolsToolkitModal.prototype) as Record<string, unknown>;
      modal.runController = null;
      modal.runRequestGen = 0;
      modal.result = null;
      modal.loading = false;
      modal.errorMessage = null;
      modal.activeTab = 'stack';
      modal.request = { preset_id: 'cos_halos_lstar', transitions: ['HI 1215'] };
      const renderedTabStates: string[] = [];
      modal.render = () => {
        const html = (modal as unknown as { renderTabContent: () => string }).renderTabContent();
        renderedTabStates.push(html);
      };

      const req = (modal as unknown as { runAnalysis: () => Promise<void> }).runAnalysis();
      assert.equal(modal.loading, true);
      assert.equal(renderedTabStates.length, 1);
      assert.match(renderedTabStates[0], /class="cgs-skeleton-stack"/);
      assert.match(renderedTabStates[0], /role="status"/);
      assert.match(renderedTabStates[0], /aria-busy="true"/);
      assert.match(renderedTabStates[0], /aria-label="Running linetools CGM absorption line analysis"/);

      resolveErrFetch(
        new Response(JSON.stringify({ error: 'backend error' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await req;

      assert.equal(modal.loading, false);
      assert.equal(modal.errorMessage, 'backend error');
      const afterErrHtml = renderedTabStates[renderedTabStates.length - 1];
      assert.doesNotMatch(afterErrHtml, /cgs-skeleton-stack/);
      assert.doesNotMatch(afterErrHtml, /aria-busy="true"/);

      // 2. Network rejection path
      globalThis.fetch = (async () => {
        throw new Error('network offline');
      }) as typeof fetch;

      await (modal as unknown as { runAnalysis: () => Promise<void> }).runAnalysis();
      assert.equal(modal.loading, false);
      assert.match(String(modal.errorMessage), /Unable to reach linetools/);
      const afterCatchHtml = renderedTabStates[renderedTabStates.length - 1];
      assert.doesNotMatch(afterCatchHtml, /cgs-skeleton-stack/);
      assert.doesNotMatch(afterCatchHtml, /aria-busy="true"/);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('PyigmToolkitModal wires shared shimmer skeletons, semantic cursors, and WCAG touch targets', () => {
    const src = readUiFile('src/components/PyigmToolkitModal.ts');

    assert.match(src, /import \{ renderSkeletonCardStack \} from '\.\.\/lib\/skeletonMarkup';/);
    assert.match(src, /data-action="run" data-cursor="pointer"/);
    assert.match(src, /data-action="export-csv" data-cursor="pointer"/);
    assert.match(src, /data-action="export-json" data-cursor="pointer"/);
    assert.match(src, /data-action="export-py" data-cursor="pointer"/);
    assert.match(src, /data-action="popout" data-cursor="pointer"/);
    assert.match(src, /data-action="close" data-cursor="pointer"/);
    assert.match(src, /data-input="preset_id" data-cursor="pointer"/);
    assert.match(src, /data-input="cddf_model" data-cursor="pointer"/);
    assert.match(src, /data-input="galaxy_population" data-cursor="pointer"/);

    for (const tab of ['cddf', 'incidence', 'cgm', 'export']) {
      assert.match(src, new RegExp(`data-tab="${tab}" data-cursor="pointer"`));
    }
    assert.match(src, /data-slot="canvas" data-cursor="crosshair"/);
    assert.match(src, /data-slot="loading"/);
    assert.match(src, /label: 'Computing pyigm H I CDDF, cosmic incidence, and CGM profiles'/);
    assert.match(src, /\.pyigm-tk-btn \{[\s\S]*?min-height: 28px;[\s\S]*?min-width: 24px;/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(src, /\[data-theme="light"\] \.pyigm-tk-loading/);
    assert.doesNotMatch(src, /\.style\.cursor\s*=/);
  });

  it('PyigmToolkitModal.runCalculation shows cold-load shimmer and clears it on success, HTTP error, and network failure', async () => {
    const origFetch = globalThis.fetch;

    try {
      const loadingEl = { hidden: true, innerHTML: '' };
      let lastError = '';
      const modal = Object.create(PyigmToolkitModal.prototype) as Record<string, unknown>;
      modal.runAbort = null;
      modal.upstreamAbort = null;
      modal.runRequestGen = 0;
      modal.upstreamRequestGen = 0;
      modal.result = null;
      modal.req = { preset_id: 'kbss_z24' };
      modal.activeTab = 'cddf';
      modal.overlay = {
        querySelector: (sel: string) => (sel === '[data-slot="loading"]' ? loadingEl : null),
      };
      modal.setError = (msg: string) => {
        lastError = msg;
      };
      modal.renderBridgeBadge = () => {};
      modal.renderSummary = () => {};
      modal.renderExportPanels = () => {};
      modal.renderCanvas = () => {};

      // 1. Cold load -> HTTP 500 error
      let resolveFetch!: (res: Response) => void;
      globalThis.fetch = (async () =>
        new Promise<Response>((res) => {
          resolveFetch = res;
        })) as typeof fetch;

      const errReq = (modal as unknown as { runCalculation: () => Promise<void> }).runCalculation();
      assert.equal(loadingEl.hidden, false);
      assert.match(loadingEl.innerHTML, /class="cgs-skeleton-stack"/);
      assert.match(loadingEl.innerHTML, /role="status"/);
      assert.match(loadingEl.innerHTML, /aria-busy="true"/);

      resolveFetch(
        new Response(JSON.stringify({ error: 'pyigm failed' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await errReq;
      assert.equal(loadingEl.hidden, true);
      assert.equal(loadingEl.innerHTML, '');
      assert.equal(lastError, 'pyigm failed');

      // 2. Network rejection
      globalThis.fetch = (async () => {
        throw new Error('socket hangup');
      }) as typeof fetch;

      await (modal as unknown as { runCalculation: () => Promise<void> }).runCalculation();
      assert.equal(loadingEl.hidden, true);
      assert.equal(loadingEl.innerHTML, '');
      assert.equal(lastError, 'socket hangup');

      // 3. Success
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ summary: {}, cddf_curve: [], incidence_curve: [], cgm_profile: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;

      await (modal as unknown as { runCalculation: () => Promise<void> }).runCalculation();
      assert.equal(loadingEl.hidden, true);
      assert.equal(loadingEl.innerHTML, '');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('RbcodesToolkitModal wires shared shimmer skeletons, semantic cursors, and WCAG touch targets', () => {
    const src = readUiFile('src/components/RbcodesToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /id="rbc-preset" data-cursor="pointer"/);
    assert.match(src, /id="rbc-instrument" data-cursor="pointer"/);
    assert.match(src, /id="rbc-basis" data-cursor="pointer"/);
    assert.match(src, /id="rbc-run-btn" data-cursor="pointer"/);
    assert.match(src, /id="rbc-close-btn" data-cursor="pointer"/);

    for (const tab of ['spectrum', 'aodm', 'code']) {
      assert.match(src, new RegExp(`data-tab="${tab}" data-cursor="pointer"`));
    }
    for (const canvasId of ['rbc-raw-canvas', 'rbc-norm-canvas', 'rbc-aodm-canvas']) {
      assert.match(src, new RegExp(`id="${canvasId}" data-cursor="crosshair"`));
    }

    assert.match(src, /data-rbc-loading/);
    assert.match(src, /label: 'Running rbcodes continuum fit and AODM analysis'/);
    assert.match(src, /label: 'Loading rbcodes kinematics diagnostics'/);
    assert.match(src, /\.rbc-tk-icon-btn \{[\s\S]*?min-height: 28px;[\s\S]*?min-width: 24px;/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(src, /\[data-theme="light"\] \.rbc-tk-loading/);
    assert.doesNotMatch(src, /\.style\.cursor\s*=/);
  });

  it('RbcodesToolkitModal.runAnalysis shows cold-load shimmers and clears both panel and table skeletons on error', async () => {
    const origFetch = globalThis.fetch;

    try {
      const loadingEl = { hidden: true, innerHTML: '' };
      const tbodyEl = { innerHTML: '' };
      let lastError: string | null = null;
      const modal = Object.create(RbcodesToolkitModal.prototype) as Record<string, unknown>;
      modal.runAbortController = null;
      modal.runRequestGen = 0;
      modal.lastResult = null;
      modal.request = { preset_id: 'cos_ovi_cgm' };
      modal.backdrop = {
        querySelector: (sel: string) => {
          if (sel === '[data-rbc-loading]') return loadingEl;
          if (sel === '#rbc-kin-tbody') return tbodyEl;
          return null;
        },
      };
      modal.setError = (msg: string | null) => {
        lastError = msg;
      };
      modal.renderEngineBadge = () => {};
      modal.renderResult = () => {};

      let resolveFetch!: (res: Response) => void;
      globalThis.fetch = (async () =>
        new Promise<Response>((res) => {
          resolveFetch = res;
        })) as typeof fetch;

      const req = (modal as unknown as { runAnalysis: () => Promise<void> }).runAnalysis();
      assert.equal(loadingEl.hidden, false);
      assert.match(loadingEl.innerHTML, /class="cgs-skeleton-stack"/);
      assert.match(loadingEl.innerHTML, /role="status"/);
      assert.match(loadingEl.innerHTML, /aria-busy="true"/);
      assert.match(tbodyEl.innerHTML, /class="cgs-skeleton-stack"/);
      assert.match(tbodyEl.innerHTML, /aria-label="Loading rbcodes kinematics diagnostics"/);

      resolveFetch(
        new Response(JSON.stringify({ error: 'rbcodes error' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await req;

      assert.equal(loadingEl.hidden, true);
      assert.equal(loadingEl.innerHTML, '');
      assert.equal(tbodyEl.innerHTML, '');
      assert.equal(lastError, 'rbcodes error');

      // Network rejection clears skeletons
      globalThis.fetch = (async () => {
        throw new Error('timeout');
      }) as typeof fetch;

      await (modal as unknown as { runAnalysis: () => Promise<void> }).runAnalysis();
      assert.equal(loadingEl.hidden, true);
      assert.equal(loadingEl.innerHTML, '');
      assert.equal(tbodyEl.innerHTML, '');
      assert.match(String(lastError), /timeout/);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('PpxfToolkitModal wires shared shimmer skeletons, semantic cursors, reduced-motion, and light-theme contrast', () => {
    const src = readUiFile('src/components/PpxfToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /data-ppxf-run data-cursor="pointer"/);
    assert.match(src, /data-ppxf-close data-cursor="pointer"/);
    assert.match(src, /data-ppxf-popout data-cursor="pointer"/);
    assert.match(src, /data-ppxf-engine-mode data-cursor="pointer"/);
    assert.match(src, /data-ppxf-preset data-cursor="pointer"/);

    for (const tab of ['spectrum', 'losvd-gas', 'export']) {
      assert.match(src, new RegExp(`data-ppxf-tab="${tab}" data-cursor="pointer"`));
    }
    assert.match(src, /data-ppxf-spec-canvas data-cursor="crosshair"/);
    assert.match(src, /data-ppxf-losvd-canvas data-cursor="crosshair"/);

    assert.match(src, /label: 'Loading pPXF stellar and gas kinematics metrics'/);
    assert.match(src, /label: 'Running pPXF full-spectrum stellar kinematics fit'/);
    assert.match(src, /label: 'Computing pPXF LOSVD and emission-line fluxes'/);
    assert.match(src, /\.ppxf-btn \{[\s\S]*?min-height: 28px;[\s\S]*?min-width: 24px;/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(src, /\[data-theme="light"\] \.ppxf-error/);

    assert.doesNotMatch(src, /Running pPXF fit\.\.\./);
    assert.doesNotMatch(src, /\.style\.cursor\s*=/);
  });

  it('PpxfToolkitModal.runFit shows KPI & body shimmer skeletons on cold load and clears them on error without wrapping aria-live in aria-busy', async () => {
    const origFetch = globalThis.fetch;

    try {
      const kpisEl = { innerHTML: '' };
      const bodyEl = {
        innerHTML: '',
        querySelector: () => null,
      };
      const statusEl = { textContent: '' };

      const modal = Object.create(PpxfToolkitModal.prototype) as Record<string, unknown>;
      modal.fitAbortController = null;
      modal.fitRequestGen = 0;
      modal.loading = false;
      modal.errorMsg = null;
      modal.result = null;
      modal.activeTab = 'spectrum';
      modal.preset = 'star_forming_spiral';
      modal.engineMode = 'auto';
      modal.velscaleKms = 65;
      modal.degree = 2;
      modal.mdegree = 2;
      modal.fitGas = true;
      modal.tieGas = false;
      modal.customSpectrum = null;
      modal.trueV = -85;
      modal.trueSigma = 115;
      modal.trueH3 = 0.05;
      modal.trueH4 = -0.02;
      modal.trueGasV = -85;
      modal.trueGasSigma = 75;
      modal.gasScale = 1.0;
      modal.snr = 45;
      modal.resizeObserver = null;
      modal.el = {
        querySelector: (sel: string) => {
          if (sel === '[data-ppxf-kpis]') return kpisEl;
          if (sel === '[data-ppxf-body]') return bodyEl;
          if (sel === '[data-ppxf-status]') return statusEl;
          return null;
        },
      };

      let resolveFetch!: (res: Response) => void;
      globalThis.fetch = (async () =>
        new Promise<Response>((res) => {
          resolveFetch = res;
        })) as typeof fetch;

      const req = (modal as unknown as { runFit: () => Promise<void> }).runFit();

      assert.match(kpisEl.innerHTML, /class="cgs-skeleton-stack"/);
      assert.match(kpisEl.innerHTML, /role="status"/);
      assert.match(kpisEl.innerHTML, /aria-busy="true"/);
      assert.match(bodyEl.innerHTML, /class="cgs-skeleton-stack"/);
      assert.match(bodyEl.innerHTML, /aria-label="Running pPXF full-spectrum stellar kinematics fit"/);

      resolveFetch(
        new Response(JSON.stringify({ error: 'ppxf backend error' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await req;

      // Both KPI and body skeletons must be cleared on error, and error alert must not be nested inside aria-busy
      assert.equal(modal.loading, false);
      assert.doesNotMatch(kpisEl.innerHTML, /cgs-skeleton-stack/);
      assert.doesNotMatch(kpisEl.innerHTML, /aria-busy="true"/);
      assert.doesNotMatch(bodyEl.innerHTML, /cgs-skeleton-stack/);
      assert.doesNotMatch(bodyEl.innerHTML, /aria-busy="true"/);
      assert.match(bodyEl.innerHTML, /role="alert" aria-live="polite"/);
      assert.match(bodyEl.innerHTML, /ppxf backend error/);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
