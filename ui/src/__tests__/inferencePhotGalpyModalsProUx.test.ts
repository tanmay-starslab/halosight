import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { EmceeDynestyToolkitModal } from '../components/EmceeDynestyToolkitModal';
import { EazySextractorToolkitModal } from '../components/EazySextractorToolkitModal';
import { GalfitToolkitModal } from '../components/GalfitToolkitModal';
import { GalpyToolkitModal } from '../components/GalpyToolkitModal';

function readUiFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

interface MockSlot {
  hidden: boolean;
  disabled: boolean;
  innerHTML: string;
  textContent: string;
  style: Record<string, string>;
  dataset: Record<string, string>;
  classList: {
    toggle: () => void;
    add: () => void;
    remove: () => void;
  };
  setAttribute: () => void;
  removeAttribute: () => void;
  addEventListener: () => void;
  querySelector: (sel: string) => MockSlot | null;
  querySelectorAll: () => MockSlot[];
}

function makeMockSlot(): MockSlot {
  const slot: MockSlot = {
    hidden: true,
    disabled: false,
    innerHTML: '',
    textContent: '',
    style: {},
    dataset: {},
    classList: {
      toggle: () => {},
      add: () => {},
      remove: () => {},
    },
    setAttribute: () => {},
    removeAttribute: () => {},
    addEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  return slot;
}

describe('Wave 177C inference, photometry, morphology & galactic orbits modals pro-studio UX', () => {
  it('EmceeDynestyToolkitModal wires shimmer skeletons outside aria-live, semantic cursors, and WCAG touch targets', () => {
    const src = readUiFile('src/components/EmceeDynestyToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /data-canvas="corner"\s+data-cursor="crosshair"/);
    assert.match(src, /data-canvas="fit"\s+data-cursor="crosshair"/);
    assert.match(src, /data-canvas="diagnostics"\s+data-cursor="crosshair"/);
    assert.match(src, /data-action="close"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="run"\s+data-cursor="pointer"/);
    assert.match(src, /data-action="reseed"\s+data-cursor="pointer"/);
    assert.match(src, /data-tab="corner"\s+data-cursor="pointer"/);
    assert.match(src, /data-tab="fit"\s+data-cursor="pointer"/);
    assert.match(src, /data-tab="diagnostics"\s+data-cursor="pointer"/);
    assert.match(src, /data-tab="export"\s+data-cursor="pointer"/);
    assert.match(src, /data-role="kpi-skeleton"\s+hidden><\/div>\s*<div class="kpi-strip" data-role="kpi-strip" aria-live="polite">/);
    assert.match(src, /min-width:\s*28px;\s*min-height:\s*28px;/);
    assert.match(src, /\[data-theme='light'\] \.ed-plot-skeleton/);
    assert.doesNotMatch(src, /style="[^"]*cursor:/);
    assert.doesNotMatch(src, />Loading\.\.\.<|>Loading…/);
  });

  it('EmceeDynestyToolkitModal populates and clears all cold skeletons on setColdLoading and error paths', async () => {
    const roles: Record<string, MockSlot> = {
      'corner-skeleton': makeMockSlot(),
      'fit-skeleton': makeMockSlot(),
      'diagnostics-skeleton': makeMockSlot(),
      'kpi-skeleton': makeMockSlot(),
      'kpi-strip': makeMockSlot(),
      'param-table': makeMockSlot(),
      'evidence-banner': makeMockSlot(),
    };
    roles['kpi-strip'].hidden = false;

    const modal = Object.create(EmceeDynestyToolkitModal.prototype) as Record<string, unknown>;
    modal.dialog = {
      querySelector: (sel: string) => {
        const m = sel.match(/\[data-role="([^"]+)"\]/);
        return m ? (roles[m[1]] ?? null) : null;
      },
    };
    modal.isOpen = true;
    modal.runGeneration = 0;
    modal.runAbort = null;
    modal.lastResponse = null;
    modal.lastUpstreamResult = null;
    modal.params = {
      preset: 'exoplanet_rv',
      model: 'exoplanet_rv',
      nWalkers: 24,
      nSteps: 360,
      burnInFrac: 0.3,
      stretchA: 2.0,
      nLive: 60,
      dlogzTol: 0.1,
      dynamicNested: true,
      noiseScale: 1.0,
      nData: 24,
      seed: 42,
    };
    const notifications: string[] = [];
    modal.opts = {
      onNotify: (msg: string) => notifications.push(msg),
    };

    const setColdLoading = (
      modal as unknown as { setColdLoading: (active: boolean) => void }
    ).setColdLoading.bind(modal);

    setColdLoading(true);
    assert.equal(roles['corner-skeleton'].hidden, false);
    assert.match(roles['corner-skeleton'].innerHTML, /class="cgs-skeleton-stack"/);
    assert.match(roles['corner-skeleton'].innerHTML, /role="status"/);
    assert.match(roles['corner-skeleton'].innerHTML, /aria-busy="true"/);
    assert.equal(roles['kpi-skeleton'].hidden, false);
    assert.equal(roles['kpi-strip'].hidden, true);
    assert.match(roles['param-table'].innerHTML, /cgs-skeleton-stack/);
    assert.match(roles['evidence-banner'].innerHTML, /cgs-skeleton-stack/);

    setColdLoading(false);
    assert.equal(roles['corner-skeleton'].hidden, true);
    assert.equal(roles['corner-skeleton'].innerHTML, '');
    assert.equal(roles['fit-skeleton'].hidden, true);
    assert.equal(roles['diagnostics-skeleton'].hidden, true);
    assert.equal(roles['kpi-skeleton'].hidden, true);
    assert.equal(roles['kpi-strip'].hidden, false);
    assert.equal(roles['param-table'].innerHTML, '');
    assert.equal(roles['evidence-banner'].innerHTML, '');

    // Verify terminal error path in runInference() clears all cold skeletons
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('network down');
    }) as typeof fetch;
    try {
      const runInference = (
        modal as unknown as { runInference: () => Promise<void> }
      ).runInference.bind(modal);
      await runInference();
      assert.equal(roles['corner-skeleton'].hidden, true);
      assert.equal(roles['corner-skeleton'].innerHTML, '');
      assert.equal(roles['kpi-skeleton'].hidden, true);
      assert.equal(roles['kpi-strip'].hidden, false);
      assert.equal(roles['param-table'].innerHTML, '');
      assert.equal(roles['evidence-banner'].innerHTML, '');
      assert.equal(notifications.length, 1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('EazySextractorToolkitModal wires shimmer skeletons, crosshair canvases, pointer controls, and WCAG touch targets', () => {
    const src = readUiFile('src/components/EazySextractorToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /id="ezs-pz-canvas"\s+data-cursor="crosshair"/);
    assert.match(src, /id="ezs-sed-canvas"\s+data-cursor="crosshair"/);
    assert.match(src, /id="ezs-field-canvas"\s+data-cursor="crosshair"/);
    assert.match(src, /data-tab="eazy"\s+data-cursor="pointer"/);
    assert.match(src, /data-tab="sextractor"\s+data-cursor="pointer"/);
    assert.match(src, /data-tab="exports"\s+data-cursor="pointer"/);
    assert.match(src, /class="ezs-close"\s+data-cursor="pointer"/);
    assert.match(src, /id="ezs-run-btn"\s+data-cursor="pointer"/);
    assert.match(src, /id="ezs-sep-run"\s+data-cursor="pointer"/);
    assert.match(src, /data-src-id="\$\{s\.id\}"\s+data-cursor="pointer"/);
    assert.match(src, /\.ezs-tab\s*\{[\s\S]*?min-height:\s*28px;/);
    assert.match(src, /\.ezs-btn\s*\{[\s\S]*?min-height:\s*28px;/);
    assert.doesNotMatch(src, /style="[^"]*cursor:/);
    assert.doesNotMatch(src, />Loading\.\.\.<|>Loading…/);
  });

  it('EazySextractorToolkitModal renders cold shimmer skeletons across all tabs and clears them on terminal error', () => {
    const bodyEl = makeMockSlot();
    bodyEl.querySelector = () => makeMockSlot();
    const badgeEl = makeMockSlot();
    const bannerEl = makeMockSlot();

    const modal = Object.create(EazySextractorToolkitModal.prototype) as Record<string, unknown>;
    modal.el = {
      querySelector: (sel: string) => {
        if (sel === '[data-ezs-engine-badge]') return badgeEl;
        if (sel === '[data-ezs-fallback-banner]') return bannerEl;
        return null;
      },
    };
    modal.bodyEl = bodyEl;
    modal.data = null;
    modal.loading = true;
    modal.errorMsg = null;
    modal.preset = 'jwst_highz_dropout';
    modal.zMax = 15.0;
    modal.zStep = 0.05;
    modal.sysErr = 0.03;
    modal.applyPrior = false;
    modal.detectThresh = 2.5;
    modal.minArea = 5;
    modal.backSize = 24;
    modal.deblendMincont = 0.005;
    modal.kronK = 2.5;
    modal.sepViewMode = 'sub';
    modal.activeExportDoc = 'zphot_param';
    modal.selectedSourceId = null;
    modal.realToolsMode = 'analytical_preview';
    modal.realToolsBadgeLabel = null;

    const render = (modal as unknown as { render: () => void }).render.bind(modal);

    modal.activeTab = 'eazy';
    render();
    assert.match(bodyEl.innerHTML, /class="cgs-skeleton-stack ezs-kpi-skeleton"/);
    assert.match(bodyEl.innerHTML, /aria-label="Computing EAZY redshift posterior p\(z\)"/);
    assert.match(bodyEl.innerHTML, /aria-label="Fitting broadband SED NNLS templates"/);

    modal.activeTab = 'sextractor';
    render();
    assert.match(bodyEl.innerHTML, /aria-label="Extracting 2D SExtractor source field"/);
    assert.match(bodyEl.innerHTML, /aria-label="Loading SExtractor source catalog"/);

    modal.activeTab = 'exports';
    render();
    assert.match(bodyEl.innerHTML, /aria-label="Generating EAZY and SExtractor export configs"/);

    // Terminal error state: loading = false, errorMsg set -> zero skeletons remain
    modal.loading = false;
    modal.errorMsg = 'HTTP 500: solver unavailable';
    modal.activeTab = 'eazy';
    render();
    assert.doesNotMatch(bodyEl.innerHTML, /cgs-skeleton-stack/);
    assert.match(bodyEl.innerHTML, /role="alert"/);
    assert.match(bodyEl.innerHTML, /HTTP 500: solver unavailable/);
  });

  it('GalfitToolkitModal wires shimmer skeletons, crosshair canvases, pointer controls, and WCAG touch targets', () => {
    const src = readUiFile('src/components/GalfitToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /data-gf-triptych\s+data-cursor="crosshair"/);
    assert.match(src, /data-gf-gm20\s+data-cursor="crosshair"/);
    assert.match(src, /data-gf-preset\s+data-cursor="pointer"/);
    assert.match(src, /data-gf-stretch\s+data-cursor="pointer"/);
    assert.match(src, /data-gf-run\s+data-cursor="pointer"/);
    assert.match(src, /data-gf-popout\s+data-cursor="pointer"/);
    assert.match(src, /data-gf-close\s+data-cursor="pointer"/);
    assert.match(src, /data-gf-tab="feedme"\s+data-cursor="pointer"/);
    assert.match(src, /data-gf-tab="statmorph"\s+data-cursor="pointer"/);
    assert.match(src, /data-gf-tab="bibtex"\s+data-cursor="pointer"/);
    assert.match(src, /\.gf-btn\s*\{[\s\S]*?min-height:\s*28px;/);
    assert.match(src, /\.gf-tab\s*\{[\s\S]*?min-height:\s*28px;/);
    assert.match(src, /\[data-theme='light'\] \.gf-plot-skeleton/);
    assert.doesNotMatch(src, /style="[^"]*cursor:/);
    assert.doesNotMatch(src, />Loading\.\.\.<|>Loading…/);
  });

  it('GalfitToolkitModal populates and clears all cold skeletons on setColdLoading and error paths', async () => {
    const slots: Record<string, MockSlot> = {
      '[data-gf-triptych-skeleton]': makeMockSlot(),
      '[data-gf-gm20-skeleton]': makeMockSlot(),
      '[data-gf-metrics]': makeMockSlot(),
      '[data-gf-code-skeleton]': makeMockSlot(),
      '[data-gf-code]': makeMockSlot(),
      '[data-gf-status]': makeMockSlot(),
    };
    slots['[data-gf-code]'].hidden = false;

    const modal = Object.create(GalfitToolkitModal.prototype) as Record<string, unknown>;
    modal.el = {
      querySelector: (sel: string) => slots[sel] ?? null,
    };
    modal.isOpenFlag = true;
    modal.fitRequestGen = 0;
    modal.fitAbortController = null;
    modal.lastResult = null;
    modal.upstreamStatmorph = null;
    modal.uploadedImage = null;
    modal.presetId = 'exp_disk_n1';
    modal.psfFwhmPx = 2.2;
    modal.snr = 80;
    modal.includeExpDisk = false;
    const notifications: string[] = [];
    modal.opts = {
      onNotify: (msg: string) => notifications.push(msg),
    };

    const setColdLoading = (
      modal as unknown as { setColdLoading: (active: boolean) => void }
    ).setColdLoading.bind(modal);

    setColdLoading(true);
    assert.equal(slots['[data-gf-triptych-skeleton]'].hidden, false);
    assert.match(slots['[data-gf-triptych-skeleton]'].innerHTML, /class="cgs-skeleton-stack"/);
    assert.match(slots['[data-gf-triptych-skeleton]'].innerHTML, /role="status"/);
    assert.match(slots['[data-gf-triptych-skeleton]'].innerHTML, /aria-busy="true"/);
    assert.equal(slots['[data-gf-gm20-skeleton]'].hidden, false);
    assert.match(slots['[data-gf-metrics]'].innerHTML, /cgs-skeleton-stack/);
    assert.equal(slots['[data-gf-code-skeleton]'].hidden, false);
    assert.equal(slots['[data-gf-code]'].hidden, true);

    setColdLoading(false);
    assert.equal(slots['[data-gf-triptych-skeleton]'].hidden, true);
    assert.equal(slots['[data-gf-triptych-skeleton]'].innerHTML, '');
    assert.equal(slots['[data-gf-gm20-skeleton]'].hidden, true);
    assert.equal(slots['[data-gf-metrics]'].innerHTML, '');
    assert.equal(slots['[data-gf-code-skeleton]'].hidden, true);
    assert.equal(slots['[data-gf-code]'].hidden, false);

    // Verify terminal error path in runFit() clears all cold skeletons
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response('internal solver error', { status: 500 })) as typeof fetch;
    try {
      const runFit = (modal as unknown as { runFit: () => Promise<void> }).runFit.bind(modal);
      await runFit();
      assert.equal(slots['[data-gf-triptych-skeleton]'].hidden, true);
      assert.equal(slots['[data-gf-triptych-skeleton]'].innerHTML, '');
      assert.equal(slots['[data-gf-gm20-skeleton]'].hidden, true);
      assert.equal(slots['[data-gf-metrics]'].innerHTML, '');
      assert.equal(slots['[data-gf-code-skeleton]'].hidden, true);
      assert.equal(slots['[data-gf-code]'].hidden, false);
      assert.match(slots['[data-gf-status]'].textContent, /Fit error:/);
      assert.equal(notifications.length, 1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('GalpyToolkitModal wires shimmer skeletons, crosshair canvases, pointer controls, and WCAG touch targets', () => {
    const src = readUiFile('src/components/GalpyToolkitModal.ts');

    assert.match(src, /import \{ renderSkeletonCardStack \} from '\.\.\/lib\/skeletonMarkup';/);
    assert.match(src, /id="galpy-canvas-xy" class="galpy-tk-canvas" data-cursor="crosshair"/);
    assert.match(src, /id="galpy-canvas-rz" class="galpy-tk-canvas" data-cursor="crosshair"/);
    assert.match(src, /id="galpy-canvas-vc" class="galpy-tk-canvas" data-cursor="crosshair"/);
    assert.match(src, /id="galpy-canvas-ej" class="galpy-tk-canvas" data-cursor="crosshair"/);
    assert.match(src, /id="galpy-run-btn" class="galpy-tk-btn primary" data-cursor="pointer"/);
    assert.match(src, /id="galpy-tk-close" data-cursor="pointer"/);
    assert.match(src, /data-tab="orbit" data-cursor="pointer"/);
    assert.match(src, /data-tab="rotcurve" data-cursor="pointer"/);
    assert.match(src, /data-tab="conservation" data-cursor="pointer"/);
    assert.match(src, /data-tab="export" data-cursor="pointer"/);
    assert.match(src, /\.galpy-tk-btn\s*\{[\s\S]*?min-height:\s*28px;/);
    assert.match(src, /\.galpy-tk-tab\s*\{[\s\S]*?min-height:\s*28px;/);
    assert.doesNotMatch(src, /style="[^"]*cursor:/);
    assert.doesNotMatch(src, />Loading\.\.\.<|>Loading…/);
  });

  it('GalpyToolkitModal populates and clears all cold skeletons on setColdLoading and error paths', async () => {
    const slots: Record<string, MockSlot> = {
      '#galpy-kpis': makeMockSlot(),
      '#galpy-stage': makeMockSlot(),
      '#galpy-run-btn': makeMockSlot(),
      '#galpy-status-text': makeMockSlot(),
      '#galpy-timing-text': makeMockSlot(),
      '#galpy-error-box': makeMockSlot(),
    };

    const modal = Object.create(GalpyToolkitModal.prototype) as Record<string, unknown>;
    modal.backdrop = {
      querySelector: (sel: string) => slots[sel] ?? null,
    };
    modal.isOpen = true;
    modal.runRequestGen = 0;
    modal.runAbort = null;
    modal.result = null;
    modal.upstreamResult = null;
    modal.errorMessage = null;
    modal.req = { preset_id: 'gd1_stream' };

    const setColdLoading = (
      modal as unknown as { setColdLoading: (active: boolean) => void }
    ).setColdLoading.bind(modal);

    setColdLoading(true);
    assert.match(slots['#galpy-kpis'].innerHTML, /class="cgs-skeleton-stack galpy-kpi-skeleton"/);
    assert.match(slots['#galpy-kpis'].innerHTML, /role="status"/);
    assert.match(slots['#galpy-kpis'].innerHTML, /aria-busy="true"/);
    assert.match(
      slots['#galpy-stage'].innerHTML,
      /aria-label="Integrating 3D galactic orbit and tidal stream"/,
    );

    setColdLoading(false);
    assert.equal(slots['#galpy-kpis'].innerHTML, '');
    assert.equal(slots['#galpy-stage'].innerHTML, '');

    // Verify terminal error path in runSimulation() clears all cold skeletons
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'orbit solver offline' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    try {
      const runSimulation = (
        modal as unknown as { runSimulation: () => Promise<void> }
      ).runSimulation.bind(modal);
      await runSimulation();
      assert.equal(slots['#galpy-kpis'].innerHTML, '');
      assert.equal(slots['#galpy-stage'].innerHTML, '');
      assert.equal(slots['#galpy-error-box'].textContent, 'orbit solver offline');
      assert.equal(slots['#galpy-run-btn'].disabled, false);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('preserves reduced-motion, dark/light skeleton contrast, and contextual cursor CSS rules', () => {
    const skeletonCss = readUiFile('src/styles/nonblocking-loading.css');
    const cursorCss = readUiFile('src/styles/contextual-cursors.css');

    assert.match(skeletonCss, /\[data-theme='light'\] \.cgs-skeleton-card\b/);
    assert.match(skeletonCss, /\[data-theme='light'\] \.cgs-skeleton-line\b/);
    assert.match(skeletonCss, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(cursorCss, /\[data-cursor="crosshair"\]/);
    assert.match(cursorCss, /\[data-cursor="pointer"\]/);
  });
});
