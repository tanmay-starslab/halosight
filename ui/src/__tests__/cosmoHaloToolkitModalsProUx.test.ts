import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';

function readUiFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 177A Cosmology & Halo Toolkit Modals Pro-Studio UX', () => {
  it('wires cold shimmer skeletons, dual-path error cleanup, semantic cursors, and >=24px targets in CambClassToolkitModal', () => {
    const src = readUiFile('src/components/CambClassToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /private restoreKpiCards\(\): void/);
    assert.match(src, /label: 'Loading CAMB and CLASS cosmological KPIs'/);
    assert.match(src, /label: 'Loading CAMB and CLASS derived cosmological parameters'/);
    assert.match(src, /label: 'Loading CAMB and CLASS export scripts'/);
    assert.match(src, /CAMB \/ CLASS derived parameters unavailable\./);
    assert.match(src, /CAMB \/ CLASS export script unavailable\./);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Every canvas carries semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 2, 'CambClassToolkitModal should have 2 plot canvases');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 4, 'CambClassToolkitModal should have 4 tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }

    // Interactive selects, buttons, and range sliders carry semantic pointer cursor
    assert.match(src, /class="camb-close-btn" data-cursor="pointer"/);
    assert.match(src, /class="camb-select" data-cursor="pointer"/);
    assert.match(src, /class="camb-chip-btn[^"]*" data-cursor="pointer"/);
    assert.match(src, /class="camb-range" data-cursor="pointer"/);

    // Both HTTP non-ok and catch error paths clear cold skeletons
    const clearCalls = src.match(/this\.clearColdSkeletons\(\);/g) ?? [];
    assert.ok(
      clearCalls.length >= 2,
      `CambClassToolkitModal should clear cold skeletons in both !res.ok and catch paths (found ${clearCalls.length})`,
    );

    // KPI cards restored before writing values after cold skeleton
    assert.match(src, /if \(!this\.root\.querySelector\('#camb-kpi-rd'\)\) \{\s*this\.restoreKpiCards\(\);\s*\}/);

    // WCAG >= 24px touch targets + dark/light + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme='light'\] \.camb-canvas-wrap/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('wires cold shimmer skeletons, dual-path error cleanup, semantic cursors, and >=24px targets in ColossusToolkitModal', () => {
    const src = readUiFile('src/components/ColossusToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading COLOSSUS cosmology and splashback KPIs'/);
    assert.match(src, /label: 'Loading COLOSSUS Python script'/);
    assert.match(src, /label: 'Loading COLOSSUS BibTeX citations'/);
    assert.match(src, /COLOSSUS Python script unavailable\./);
    assert.match(src, /COLOSSUS BibTeX citations unavailable\./);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Both plot canvases carry semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 2, 'ColossusToolkitModal should have 2 plot canvases');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All 4 tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 4, 'ColossusToolkitModal should have 4 tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }

    assert.match(src, /class="colossus-tk-btn" data-cursor="pointer"/);
    assert.match(src, /class="colossus-tk-select" data-cursor="pointer"/);
    assert.match(src, /class="colossus-tk-range" data-cursor="pointer"/);
    assert.match(src, /class="colossus-tk-check" data-cursor="pointer"/);

    // Both HTTP non-ok and catch error paths clear cold skeletons
    const clearCalls = src.match(/this\.clearColdSkeletons\(\);/g) ?? [];
    assert.ok(
      clearCalls.length >= 2,
      `ColossusToolkitModal should clear cold skeletons in both !resp.ok and catch paths (found ${clearCalls.length})`,
    );

    // WCAG >= 24px touch targets + dark/light + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme="light"\] \.colossus-tk-card/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('wires cold shimmer skeletons, error cleanup, semantic cursors, and >=24px targets in HalotoolsToolkitModal', () => {
    const src = readUiFile('src/components/HalotoolsToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /private restoreKpiBar\(\): void/);
    assert.match(src, /label: 'Loading halotools HOD and clustering KPIs'/);
    assert.match(src, /label: 'Loading halotools Python script'/);
    assert.match(src, /label: 'Loading halotools BibTeX citations'/);
    assert.match(src, /halotools Python script unavailable\./);
    assert.match(src, /halotools BibTeX citations unavailable\./);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // All 3 plot canvases carry semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 3, 'HalotoolsToolkitModal should have 3 plot canvases');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All 3 tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 3, 'HalotoolsToolkitModal should have 3 tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }

    assert.match(src, /class="ht-btn[^"]*" data-cursor="pointer"/);
    assert.match(src, /class="ht-select" data-cursor="pointer"/);
    assert.match(src, /class="ht-range" data-cursor="pointer"/);

    // Error path clears cold skeletons via clearResultsUi()
    assert.match(src, /private clearResultsUi\(\): void \{\s*if \(!this\.el\) return;\s*this\.clearColdSkeletons\(\);/);
    assert.match(src, /this\.clearResultsUi\(\);/);

    // KPI bar restored before writing values after cold skeleton
    assert.match(src, /if \(!this\.el\.querySelector\('#ht-kpi-ng'\)\) \{\s*this\.restoreKpiBar\(\);\s*\}/);

    // WCAG >= 24px touch targets + dark/light + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme="light"\] \.ht-pre/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('wires cold shimmer skeletons, dual-path error cleanup, semantic cursors, and >=24px targets in AgamaToolkitModal', () => {
    const src = readUiFile('src/components/AgamaToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /private restoreKpiCards\(\): void/);
    assert.match(src, /label: 'Loading Agama action-angle galactic dynamics KPIs'/);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Plot canvas carries semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 1, 'AgamaToolkitModal should have 1 plot canvas');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All 4 tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 4, 'AgamaToolkitModal should have 4 tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }

    assert.match(src, /class="hs-agama-btn[^"]*" data-cursor="pointer"/);
    assert.match(src, /id="hs-agama-preset" data-cursor="pointer"/);
    assert.match(src, /id="hs-agama-df" data-cursor="pointer"/);

    // Both HTTP non-ok and catch error paths clear cold skeletons
    const clearCalls = src.match(/this\.clearColdSkeletons\(\);/g) ?? [];
    assert.ok(
      clearCalls.length >= 2,
      `AgamaToolkitModal should clear cold skeletons in both !resp.ok and catch paths (found ${clearCalls.length})`,
    );

    // KPI cards restored before writing values after cold skeleton
    assert.match(src, /if \(!this\.el\.querySelector\('\[data-kpi="vc_solar"\]'\)\) \{\s*this\.restoreKpiCards\(\);\s*\}/);

    // WCAG >= 24px touch targets + dark/light + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme="light"\] \.hs-agama-modal/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('verifies generated skeleton markup and shared CSS accessibility invariants', () => {
    const cardHtml = renderSkeletonCardStack({
      label: 'Loading CAMB and CLASS cosmological KPIs',
      cards: [{ titleWidth: 44, lineWidths: [78, 60], compact: true }],
    });
    assert.match(cardHtml, /role="status"/);
    assert.match(cardHtml, /aria-busy="true"/);
    assert.match(cardHtml, /aria-hidden="true"/);
    assert.match(cardHtml, /aria-label="Loading CAMB and CLASS cosmological KPIs"/);

    const linesHtml = renderSkeletonLines({
      label: 'Loading COLOSSUS Python script',
      widths: [58, 86, 74, 64],
      includeTitle: true,
      compact: true,
    });
    assert.match(linesHtml, /role="status"/);
    assert.match(linesHtml, /aria-busy="true"/);
    assert.match(linesHtml, /aria-hidden="true"/);

    // None of the 4 modals injects aria-busy="true" directly onto an ancestor of aria-live
    for (const file of [
      'src/components/CambClassToolkitModal.ts',
      'src/components/ColossusToolkitModal.ts',
      'src/components/HalotoolsToolkitModal.ts',
      'src/components/AgamaToolkitModal.ts',
    ]) {
      const src = readUiFile(file);
      assert.doesNotMatch(
        src,
        /aria-busy="true"/,
        `${file} should delegate aria-busy="true" exclusively to skeletonMarkup leaf containers`,
      );
    }

    const loadingCss = readUiFile('src/styles/nonblocking-loading.css');
    assert.match(loadingCss, /\[data-theme='light'\] \.cgs-skeleton-card/);
    assert.match(loadingCss, /@media \(prefers-reduced-motion: reduce\)/);

    const cursorCss = readUiFile('src/styles/contextual-cursors.css');
    assert.match(cursorCss, /\[data-cursor="crosshair"\]/);
    assert.match(cursorCss, /\[data-cursor="pointer"\]/);
  });
});
