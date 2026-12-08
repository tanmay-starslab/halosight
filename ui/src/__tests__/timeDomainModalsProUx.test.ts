import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';

function readUiFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 172E Time-Domain & Exoplanet Modals Pro-Studio UX', () => {
  it('wires shimmer skeletons, semantic cursors, and >=24px touch targets in TimeSeriesStudioModal', () => {
    const src = readUiFile('src/components/TimeSeriesStudioModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /label: 'Loading time-series evolution sequence'/);
    assert.match(src, /label: 'Loading epoch telemetry metrics'/);
    assert.match(src, /label: 'Loading evolution epoch timeline'/);
    assert.doesNotMatch(src, />Loading sequence\.\.\.</);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Every canvas in TimeSeriesStudioModal must carry semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 4, 'TimeSeriesStudioModal should have 1 main + 3 sparkline canvases');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // Interactive controls & dynamic epoch ticks carry pointer cursor
    assert.match(src, /class="ts-btn" data-cursor="pointer"/);
    assert.match(src, /class="ts-seg-btn active" data-cursor="pointer"/);
    assert.match(src, /class="ts-select" data-cursor="pointer"/);
    assert.match(src, /class="ts-epoch-tick" data-cursor="pointer"/);

    // WCAG >= 24px touch targets + dark/light + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme='light'\] \.ts-viewport-skeleton/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);

    // Terminal failure paths clear readout & epoch skeletons instead of leaving aria-busy stuck
    assert.match(src, /Sequence telemetry unavailable\./);
    assert.match(src, /Epoch telemetry unavailable\./);
  });

  it('wires cold shimmer skeletons and semantic cursors in TransientsModal', () => {
    const src = readUiFile('src/components/TransientsModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading transient KPI diagnostics'/);
    assert.match(src, /label: 'Loading survey detectability diagnostics'/);
    assert.match(src, /label: 'Loading AT2017gfo kilonova ejecta diagnostics'/);
    assert.match(src, /label: 'Loading TDE observational benchmarks'/);
    assert.match(src, /label: 'Loading Sedov-Taylor SNR feedback diagnostics'/);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // All 8 plot canvases carry semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 8, 'TransientsModal should have 8 plot canvases');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // Tabs, buttons, selects, sliders carry semantic pointer cursor
    const tabTags = src.match(/class="trn-tab-btn[^"]*"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 4, 'TransientsModal should have 4 tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="trn-select" data-cursor="pointer"/);
    assert.match(src, /class="trn-btn" data-cursor="pointer"/);
    assert.match(src, /class="trn-close-btn" data-cursor="pointer"/);
  });

  it('wires cold shimmer skeletons and semantic cursors in ExoplanetSpecModal', () => {
    const src = readUiFile('src/components/ExoplanetSpecModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading JWST exoplanet spectroscopy KPIs'/);
    assert.match(src, /label: 'Loading molecular species detection budget'/);
    assert.match(src, /label: 'Loading molecular opacity toggles'/);
    assert.match(src, /label: 'Loading JWST exoplanet benchmarks'/);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // All 7 plot canvases carry semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 7, 'ExoplanetSpecModal should have 7 plot canvases');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // Tabs, controls, species chips, and clickable benchmark rows carry pointer cursor
    const tabTags = src.match(/class="exospec-tab-btn[^"]*"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 4, 'ExoplanetSpecModal should have 4 tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="exospec-chip [^"]*" data-cursor="pointer"/);
    assert.match(src, /class="exospec-bench-click [^"]*" data-cursor="pointer"/);

    // Independent settlement prevents partial failures from stranding skeletons
    assert.match(src, /Promise\.allSettled\(\[analyzePromise, benchPromise\]\)/);
  });

  it('wires cold shimmer skeletons, replaces raw Loading citations text, and adds semantic cursors in HabitabilityEbmModal', () => {
    const src = readUiFile('src/components/HabitabilityEbmModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading 1D climate EBM KPI metrics'/);
    assert.match(src, /label: 'Loading habitable-zone exoplanet benchmarks'/);
    assert.match(src, /label: 'Loading Earth Similarity Index breakdown'/);
    assert.match(src, /label: 'Loading astrophysical habitability literature citations'/);
    assert.doesNotMatch(src, /Loading Kopparapu\+13\/14/);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // All 6 plot canvases carry semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 6, 'HabitabilityEbmModal should have 6 plot canvases');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // Tabs, controls, and clickable benchmark rows carry pointer cursor
    const tabTags = src.match(/class="hab-tab-btn[^"]*"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 4, 'HabitabilityEbmModal should have 4 tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="hab-row-click [^"]*" data-cursor="pointer"/);
  });

  it('verifies generated skeleton markup and shared CSS accessibility invariants', () => {
    const cardHtml = renderSkeletonCardStack({
      label: 'Loading transient KPI diagnostics',
      cards: [{ titleWidth: 42, lineWidths: [82, 60], compact: true }],
    });
    assert.match(cardHtml, /role="status"/);
    assert.match(cardHtml, /aria-busy="true"/);
    assert.match(cardHtml, /aria-label="Loading transient KPI diagnostics"/);

    const linesHtml = renderSkeletonLines({
      label: 'Loading astrophysical habitability literature citations',
      widths: [64, 88, 72],
      compact: true,
    });
    assert.match(linesHtml, /role="status"/);
    assert.match(linesHtml, /aria-busy="true"/);

    const loadingCss = readUiFile('src/styles/nonblocking-loading.css');
    assert.match(loadingCss, /\[data-theme='light'\] \.cgs-skeleton-card/);
    assert.match(loadingCss, /@media \(prefers-reduced-motion: reduce\)/);

    const cursorCss = readUiFile('src/styles/contextual-cursors.css');
    assert.match(cursorCss, /\[data-cursor="crosshair"\]/);
    assert.match(cursorCss, /\[data-cursor="pointer"\]/);
    assert.match(cursorCss, /\[data-cursor="ew-resize"\]/);
  });
});
