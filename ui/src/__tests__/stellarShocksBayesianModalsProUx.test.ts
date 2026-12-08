import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { BayesianAbsorberModal } from '../components/BayesianAbsorberModal';
import { CosmicRaysModal } from '../components/CosmicRaysModal';
import { ShocksCavitiesModal } from '../components/ShocksCavitiesModal';
import { StellarEvoModal } from '../components/StellarEvoModal';

function readUiFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 174G stellar, cosmic-ray, shocks, and Bayesian modals Pro-Studio UX', () => {
  it('StellarEvoModal wires shared shimmer skeletons, crosshair canvases, and pointer controls', () => {
    const src = readUiFile('src/components/StellarEvoModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );

    for (const canvas of ['cmd', 'hrd', 'tracks', 'evolution', 'lifetime', 'dpi', 'psd']) {
      assert.match(
        src,
        new RegExp(`data-canvas="${canvas}"\\s+data-cursor="crosshair"`),
        `Expected data-cursor="crosshair" on StellarEvoModal canvas "${canvas}"`,
      );
    }

    for (const action of ['export-csv', 'export-latex', 'export-bibtex', 'close']) {
      assert.match(
        src,
        new RegExp(`data-action="${action}"\\s+data-cursor="pointer"`),
        `Expected data-cursor="pointer" on StellarEvoModal action "${action}"`,
      );
    }

    for (const tab of ['cmd', 'tracks', 'seismo', 'benchmarks']) {
      assert.match(
        src,
        new RegExp(`data-tab="${tab}"\\s+data-cursor="pointer"`),
        `Expected data-cursor="pointer" on StellarEvoModal tab "${tab}"`,
      );
    }

    assert.match(src, /data-preset="\$\{escapeHtml\(row\.preset_id\)\}"\s+data-cursor="pointer"/);
    assert.doesNotMatch(src, /\/api\/backends\/status/);
    assert.doesNotMatch(src, /\/api\/envs\b/);
  });

  it('StellarEvoModal.renderColdSkeletons renders accessible shimmer skeletons in KPI strip and tables', () => {
    const modal = Object.create(StellarEvoModal.prototype) as Record<string, unknown>;
    modal.kpiStripEl = { innerHTML: '' };
    modal.clusterTableBodyEl = { innerHTML: '' };
    modal.budgetTableBodyEl = { innerHTML: '' };

    (modal as unknown as { renderColdSkeletons: () => void }).renderColdSkeletons();

    const kpiHtml = (modal.kpiStripEl as { innerHTML: string }).innerHTML;
    const clusterHtml = (modal.clusterTableBodyEl as { innerHTML: string }).innerHTML;
    const budgetHtml = (modal.budgetTableBodyEl as { innerHTML: string }).innerHTML;

    assert.match(kpiHtml, /class="cgs-skeleton-stack"/);
    assert.match(kpiHtml, /role="status"/);
    assert.match(kpiHtml, /aria-busy="true"/);
    assert.match(kpiHtml, /aria-label="Loading stellar evolution and asteroseismology metrics"/);
    assert.doesNotMatch(kpiHtml, /aria-live=/);

    assert.match(clusterHtml, /class="cgs-skeleton-stack"/);
    assert.match(clusterHtml, /aria-label="Loading Gaia DR3 cluster benchmarks"/);
    assert.match(budgetHtml, /class="cgs-skeleton-stack"/);
    assert.match(budgetHtml, /aria-label="Loading asteroseismic calibration budget"/);
  });

  it('StellarEvoModal.refreshAll clears cold shimmer skeletons on terminal fetch failure', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('offline');
    }) as typeof fetch;

    try {
      const modal = Object.create(StellarEvoModal.prototype) as Record<string, unknown>;
      modal.abortCtrl = null;
      modal.reqSeq = 0;
      modal.data = null;
      modal.benchmarks = null;
      modal.opts = {};
      modal.statusEl = { textContent: '' };
      modal.kpiStripEl = { innerHTML: '' };
      modal.clusterTableBodyEl = { innerHTML: '' };
      modal.budgetTableBodyEl = { innerHTML: '' };
      modal.buildPayload = () => ({});

      await (modal as unknown as { refreshAll: (b: boolean) => Promise<void> }).refreshAll(false);

      assert.equal((modal.statusEl as { textContent: string }).textContent, 'Error');
      assert.doesNotMatch((modal.kpiStripEl as { innerHTML: string }).innerHTML, /aria-busy="true"/);
      assert.doesNotMatch((modal.clusterTableBodyEl as { innerHTML: string }).innerHTML, /aria-busy="true"/);
      assert.doesNotMatch((modal.budgetTableBodyEl as { innerHTML: string }).innerHTML, /aria-busy="true"/);
      assert.match((modal.kpiStripEl as { innerHTML: string }).innerHTML, /role="alert"/);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('CosmicRaysModal.runCompute clears cold sidebar shimmer skeleton on terminal fetch failure', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error('solver unavailable');
    }) as typeof fetch;

    try {
      const modal = Object.create(CosmicRaysModal.prototype) as Record<string, unknown>;
      modal.abortCtrl = null;
      modal.fetchSeq = 0;
      modal.result = null;
      modal.presetId = 'fire2_m12i';
      modal.transportMode = 'combined';
      modal.log10Kappa = 29.48;
      modal.epsilonCr = 0.1;
      modal.sfrMsunYr = 2.5;
      modal.statusPillEl = { textContent: '' };
      modal.captionEl = { textContent: '' };
      modal.sidePaneEl = { innerHTML: '' };

      (modal as unknown as { renderSidebar: () => void }).renderSidebar();
      assert.match((modal.sidePaneEl as { innerHTML: string }).innerHTML, /aria-busy="true"/);

      await (modal as unknown as { runCompute: () => Promise<void> }).runCompute();
      const html = (modal.sidePaneEl as { innerHTML: string }).innerHTML;
      assert.doesNotMatch(html, /aria-busy="true"/);
      assert.match(html, /role="alert"/);
      assert.match(html, /solver unavailable/);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('CosmicRaysModal wires shared shimmer skeleton, crosshair plot, and pointer controls', () => {
    const src = readUiFile('src/components/CosmicRaysModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /data-slot="canvas"\s+data-cursor="crosshair"/);
    assert.match(src, /data-action="close"[\s\S]*?data-cursor="pointer"/);

    for (const mode of ['combined', 'diffusion', 'streaming']) {
      assert.match(
        src,
        new RegExp(`data-mode="${mode}"\\s+data-cursor="pointer"`),
        `Expected data-cursor="pointer" on CosmicRaysModal transport mode "${mode}"`,
      );
    }

    for (const tab of ['support', 'calorimetry', 'instability', 'spectrum']) {
      assert.match(
        src,
        new RegExp(`data-tab="${tab}"[\\s\\S]*?data-cursor="pointer"`),
        `Expected data-cursor="pointer" on CosmicRaysModal tab "${tab}"`,
      );
    }

    for (const exp of ['csv', 'latex', 'copy-latex']) {
      assert.match(
        src,
        new RegExp(`data-export="${exp}"\\s+data-cursor="pointer"`),
        `Expected data-cursor="pointer" on CosmicRaysModal export button "${exp}"`,
      );
    }

    assert.doesNotMatch(src, /<div class="cr-section-box">Solving spherical cosmic ray transport\.\.\.<\/div>/);
    assert.doesNotMatch(src, /\/api\/backends\/status/);
    assert.doesNotMatch(src, /\/api\/envs\b/);
  });

  it('CosmicRaysModal.renderSidebar renders accessible shimmer skeleton before results arrive', () => {
    const modal = Object.create(CosmicRaysModal.prototype) as Record<string, unknown>;
    modal.result = null;
    modal.sidePaneEl = { innerHTML: '' };

    (modal as unknown as { renderSidebar: () => void }).renderSidebar();
    const html = (modal.sidePaneEl as { innerHTML: string }).innerHTML;

    assert.match(html, /class="cgs-skeleton-stack"/);
    assert.match(html, /role="status"/);
    assert.match(html, /aria-busy="true"/);
    assert.match(html, /aria-label="Solving spherical cosmic ray transport"/);
    assert.doesNotMatch(html, /aria-live=/);
  });

  it('ShocksCavitiesModal replaces raw loading banners with shimmer skeletons and semantic cursors', () => {
    const src = readUiFile('src/components/ShocksCavitiesModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack \} from '\.\.\/lib\/skeletonMarkup';/,
    );

    for (const canvas of [
      'shock-spectrum',
      'shock-map',
      'rps-profile',
      'rps-compass',
      'cav-raw',
      'cav-residual',
    ]) {
      assert.match(
        src,
        new RegExp(`data-canvas="${canvas}"\\s+data-cursor="crosshair"`),
        `Expected data-cursor="crosshair" on ShocksCavitiesModal canvas "${canvas}"`,
      );
    }

    for (const tab of ['shocks', 'rps', 'cavities']) {
      assert.match(
        src,
        new RegExp(`data-sc-tab="${tab}"\\s+data-cursor="pointer"`),
        `Expected data-cursor="pointer" on ShocksCavitiesModal tab "${tab}"`,
      );
    }

    for (const action of ['export-csv', 'export-latex', 'close']) {
      assert.match(
        src,
        new RegExp(`data-action="${action}"\\s+data-cursor="pointer"`),
        `Expected data-cursor="pointer" on ShocksCavitiesModal action "${action}"`,
      );
    }

    assert.doesNotMatch(src, /Computing 3D Rankine-Hugoniot shock surfaces and Kang\+07 dissipation\.\.\./);
    assert.doesNotMatch(src, /Computing Gunn &amp; Gott \(1972\) ram-pressure stripping profile\.\.\./);
    assert.doesNotMatch(src, /Fitting azimuthal beta-model and detecting AGN X-ray cavities\.\.\./);
    assert.doesNotMatch(src, /\/api\/backends\/status/);
    assert.doesNotMatch(src, /\/api\/envs\b/);
  });

  it('ShocksCavitiesModal.renderBody renders accessible shimmer skeletons for all three tabs', () => {
    const modal = Object.create(ShocksCavitiesModal.prototype) as Record<string, unknown>;
    modal.errorMsg = null;
    modal.shocksData = null;
    modal.rpsData = null;
    modal.cavitiesData = null;
    modal.bodyEl = { innerHTML: '' };

    const expected: Array<[string, RegExp]> = [
      ['shocks', /aria-label="Computing 3D Rankine-Hugoniot shock surfaces and Kang\+07 dissipation"/],
      ['rps', /aria-label="Computing Gunn and Gott \(1972\) ram-pressure stripping profile"/],
      ['cavities', /aria-label="Fitting azimuthal beta-model and detecting AGN X-ray cavities"/],
    ];

    for (const [tab, labelRe] of expected) {
      modal.activeTab = tab;
      (modal as unknown as { renderBody: () => void }).renderBody();
      const html = (modal.bodyEl as { innerHTML: string }).innerHTML;
      assert.match(html, /class="cgs-skeleton-stack"/);
      assert.match(html, /role="status"/);
      assert.match(html, /aria-busy="true"/);
      assert.match(html, labelRe);
      assert.doesNotMatch(html, /aria-live=/);
    }
  });

  it('BayesianAbsorberModal wires shimmer skeletons, crosshair canvases, and pointer controls', () => {
    const src = readUiFile('src/components/BayesianAbsorberModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );

    for (const canvas of ['corner', 'predictive', 'evidence', 'chains']) {
      assert.match(
        src,
        new RegExp(`data-canvas="${canvas}"\\s+data-cursor="crosshair"`),
        `Expected data-cursor="crosshair" on BayesianAbsorberModal canvas "${canvas}"`,
      );
    }

    for (const tab of ['corner', 'predictive', 'evidence', 'chains']) {
      assert.match(
        src,
        new RegExp(`data-tab="${tab}"\\s+data-cursor="pointer"`),
        `Expected data-cursor="pointer" on BayesianAbsorberModal tab "${tab}"`,
      );
    }

    for (const action of [
      'export-latex',
      'export-csv',
      'export-png',
      'run-mcmc',
      'close',
      'import-sightline',
      'add-ion',
      'compare-models',
      'copy-latex',
    ]) {
      assert.match(
        src,
        new RegExp(`data-action="${action}"\\s+data-cursor="pointer"`),
        `Expected data-cursor="pointer" on BayesianAbsorberModal action "${action}"`,
      );
    }

    assert.match(src, /data-col="flag"\s+data-cursor="pointer"/);
    assert.match(src, /data-col="del"\s+data-cursor="pointer"/);
    assert.doesNotMatch(src, /\/api\/backends\/status/);
    assert.doesNotMatch(src, /\/api\/envs\b/);
  });

  it('BayesianAbsorberModal renders shimmer skeletons while MCMC or nested sampling is running', () => {
    const modal = Object.create(BayesianAbsorberModal.prototype) as Record<string, unknown>;
    modal.result = null;
    modal.comparison = null;
    modal.running = true;
    modal.comparing = true;
    modal.metricsStripEl = { innerHTML: '' };
    modal.predTableBodyEl = { innerHTML: '' };
    modal.evTableBodyEl = { innerHTML: '' };

    (modal as unknown as { renderMetricsStrip: () => void }).renderMetricsStrip();
    (modal as unknown as { renderPredictiveTable: () => void }).renderPredictiveTable();
    (modal as unknown as { renderEvidenceTable: () => void }).renderEvidenceTable();

    const metricsHtml = (modal.metricsStripEl as { innerHTML: string }).innerHTML;
    const predHtml = (modal.predTableBodyEl as { innerHTML: string }).innerHTML;
    const evHtml = (modal.evTableBodyEl as { innerHTML: string }).innerHTML;

    assert.match(metricsHtml, /class="cgs-skeleton-stack"/);
    assert.match(metricsHtml, /role="status"/);
    assert.match(metricsHtml, /aria-busy="true"/);
    assert.match(metricsHtml, /aria-label="Sampling CLOUDY MCMC posterior metrics"/);
    assert.doesNotMatch(metricsHtml, /aria-live=/);

    assert.match(predHtml, /class="cgs-skeleton-stack"/);
    assert.match(predHtml, /aria-label="Computing posterior predictive ion column densities"/);

    assert.match(evHtml, /class="cgs-skeleton-stack"/);
    assert.match(evHtml, /aria-label="Running Skilling nested sampling model evidence"/);

    // Idle fallback clears skeletons cleanly
    modal.running = false;
    modal.comparing = false;
    (modal as unknown as { renderMetricsStrip: () => void }).renderMetricsStrip();
    (modal as unknown as { renderPredictiveTable: () => void }).renderPredictiveTable();
    (modal as unknown as { renderEvidenceTable: () => void }).renderEvidenceTable();

    assert.doesNotMatch((modal.metricsStripEl as { innerHTML: string }).innerHTML, /cgs-skeleton-stack/);
    assert.equal((modal.predTableBodyEl as { innerHTML: string }).innerHTML, '');
    assert.equal((modal.evTableBodyEl as { innerHTML: string }).innerHTML, '');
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
