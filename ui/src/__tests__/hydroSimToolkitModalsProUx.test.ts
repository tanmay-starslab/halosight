import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';

function readUiFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 176G Hydro Simulation Toolkit Modals Pro-Studio UX', () => {
  it('wires cold shimmer skeletons, error cleanup, semantic cursors, and >=24px targets in AthenaToolkitModal', () => {
    const src = readUiFile('src/components/AthenaToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading Athena\+\+ and PLUTO MHD summary metrics'/);
    assert.match(src, /label: 'Loading Athena\+\+ and PLUTO conservation diagnostics'/);
    assert.match(src, /label: 'Loading Athena\+\+ athinput deck preview'/);
    assert.match(src, /label: 'Loading PLUTO 4\.4 pluto\.ini deck preview'/);
    assert.match(src, /Athena\+\+ athinput preview unavailable\./);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Both plot canvases carry semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 2, 'AthenaToolkitModal should have 2 plot canvases');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 3, 'AthenaToolkitModal should have 3 view tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="athena-preset-btn" data-cursor="pointer"/);
    assert.match(src, /class="athena-chip is-active" data-cursor="pointer"/);
    assert.match(src, /id="athena-solver-select" data-cursor="pointer"/);
    assert.match(src, /type="range" data-cursor="pointer"/);

    // KPI strip is not wrapped in aria-live="polite"
    assert.match(src, /<div class="athena-kpi-strip" data-role="kpi-strip" aria-label="Simulation summary metrics"><\/div>/);

    // Error path clears cold skeletons
    assert.match(src, /if \(!this\.result\) \{\s*this\.clearColdSkeletons\(\);\s*\}/);

    // WCAG >= 24px touch targets + dark/light + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme="light"\] \.athena-kpi-card/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('wires cold shimmer skeletons, error cleanup, semantic cursors, and >=24px targets in EnzoGrackleToolkitModal', () => {
    const src = readUiFile('src/components/EnzoGrackleToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading Enzo and Grackle primordial cooling and AMR KPIs'/);
    assert.match(src, /label: 'Loading Enzo parameter file and Grackle script preview'/);
    assert.match(src, /Enzo \/ Grackle export preview unavailable\./);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Plot canvas carries semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 1, 'EnzoGrackleToolkitModal should have 1 plot canvas');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 3, 'EnzoGrackleToolkitModal should have 3 diagnostic tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="enzo-btn enzo-btn-primary" data-cursor="pointer"/);
    assert.match(src, /class="enzo-close" data-cursor="pointer"/);
    assert.match(src, /id="enzo-preset" data-cursor="pointer"/);
    assert.match(src, /type="range" data-cursor="pointer"/);

    // KPI strip must not carry aria-live="polite" (aria-busy leaf skeleton stays outside aria-live)
    assert.match(src, /<div class="enzo-kpi-strip" data-role="kpi-strip"><\/div>/);
    assert.doesNotMatch(src, /data-role="kpi-strip"[^>]*aria-live="polite"/);

    // Error path clears cold skeletons
    assert.match(src, /if \(!this\.data\) \{\s*this\.clearColdSkeletons\(\);\s*\}/);

    // WCAG >= 24px touch targets + dark/light + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme="light"\] \.enzo-kpi/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('wires cold shimmer skeletons, error cleanup, semantic cursors, and >=24px targets in GizmoFireToolkitModal', () => {
    const src = readUiFile('src/components/GizmoFireToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading GIZMO FIRE-2 feedback and outflow KPIs'/);
    assert.match(src, /label: 'Loading gizmo_analysis Python script preview'/);
    assert.match(src, /label: 'Loading fire_studio rendering script preview'/);
    assert.match(src, /gizmo_analysis script preview unavailable\./);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Plot canvas carries semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 1, 'GizmoFireToolkitModal should have 1 plot canvas');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All 4 tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 4, 'GizmoFireToolkitModal should have 4 analysis tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="gizmo-fire-btn" data-cursor="pointer"/);
    assert.match(src, /id="gf-preset" data-cursor="pointer"/);
    assert.match(src, /type="range" data-cursor="pointer"/);
    assert.match(src, /class="gizmo-fire-checkbox-row" data-cursor="pointer"/);

    // KPI grid must not carry aria-live="polite" (aria-busy leaf skeleton stays outside aria-live)
    assert.match(src, /<div class="gizmo-fire-kpi-grid" id="gf-kpi-grid"><\/div>/);
    assert.doesNotMatch(src, /id="gf-kpi-grid"[^>]*aria-live="polite"/);

    // Error path clears cold skeletons
    assert.match(src, /if \(!this\.result\) \{\s*this\.clearColdSkeletons\(\);\s*\}/);

    // WCAG >= 24px touch targets + dark/light + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme='light'\] \.gizmo-fire-kpi/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('wires cold shimmer skeletons, error cleanup, semantic cursors, and >=24px targets in SwiftToolkitModal', () => {
    const src = readUiFile('src/components/SwiftToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading SWIFT cosmological SPH diagnostics'/);
    assert.match(src, /SWIFT cosmological diagnostics unavailable\./);
    assert.doesNotMatch(src, /Loading SWIFT cosmological diagnostics\.\.\./);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // All 5 plot canvases carry semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 5, 'SwiftToolkitModal should have 5 plot canvases');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All 7 tabs (4 main + 3 export) carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 7, 'SwiftToolkitModal should have 4 main + 3 export tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="swt-btn" data-cursor="pointer"/);
    assert.match(src, /class="swt-preset-btn" data-cursor="pointer"/);
    assert.match(src, /class="swt-select" data-cursor="pointer"/);
    assert.match(src, /type="range" data-cursor="pointer"/);

    // Both HTTP non-ok and catch error paths clear cold skeletons (plus renderStage when lastError set)
    const clearCalls = src.match(/this\.clearColdSkeletons\(\);/g) ?? [];
    assert.ok(
      clearCalls.length >= 3,
      `SwiftToolkitModal should clear cold skeletons in !resp.ok, catch, and renderStage error paths (found ${clearCalls.length})`,
    );

    // WCAG >= 24px touch targets + dark/light + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme="light"\] \.swt-code-pre/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('verifies generated skeleton markup and shared CSS accessibility invariants', () => {
    const cardHtml = renderSkeletonCardStack({
      label: 'Loading SWIFT cosmological SPH diagnostics',
      cards: [{ titleWidth: 46, lineWidths: [82, 64], compact: true }],
    });
    assert.match(cardHtml, /role="status"/);
    assert.match(cardHtml, /aria-busy="true"/);
    assert.match(cardHtml, /aria-hidden="true"/);
    assert.match(cardHtml, /aria-label="Loading SWIFT cosmological SPH diagnostics"/);

    const linesHtml = renderSkeletonLines({
      label: 'Loading Athena++ athinput deck preview',
      widths: [56, 84, 72, 60],
      includeTitle: true,
      compact: true,
    });
    assert.match(linesHtml, /role="status"/);
    assert.match(linesHtml, /aria-busy="true"/);
    assert.match(linesHtml, /aria-hidden="true"/);

    // None of the 4 modals injects aria-busy="true" directly onto an ancestor of aria-live
    for (const file of [
      'src/components/AthenaToolkitModal.ts',
      'src/components/EnzoGrackleToolkitModal.ts',
      'src/components/GizmoFireToolkitModal.ts',
      'src/components/SwiftToolkitModal.ts',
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
