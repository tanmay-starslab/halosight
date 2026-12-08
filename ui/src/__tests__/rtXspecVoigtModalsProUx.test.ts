import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';

function readUiFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 175B RT & X-Ray/Voigt Toolkit Modals Pro-Studio UX', () => {
  it('wires cold shimmer skeletons, error cleanup, semantic cursors, and >=24px targets in SkirtToolkitModal', () => {
    const src = readUiFile('src/components/SkirtToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading SKIRT and RADMC-3D radiative transfer KPIs'/);
    assert.match(src, /label: 'Loading SKIRT \.ski and RADMC-3D export preview'/);
    assert.match(src, /SKIRT \/ RADMC-3D preview unavailable\./);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Every canvas in SkirtToolkitModal carries semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 5, 'SkirtToolkitModal should have 3 map + 2 SED/inc canvases');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 3, 'SkirtToolkitModal should have 3 tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="skirt-btn" data-cursor="pointer"/);
    assert.match(src, /class="skirt-select" data-cursor="pointer"/);
    assert.match(src, /class="icon-btn" data-cursor="pointer"/);

    // Error path clears cold skeletons
    assert.match(src, /if \(!this\.data\) \{\s*this\.clearColdSkeletons\(\);\s*\}/);

    // WCAG >= 24px touch targets + dark/light + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme="light"\] \.skirt-card/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('wires cold shimmer skeletons, error cleanup, semantic cursors, and >=24px targets in ThorToolkitModal', () => {
    const src = readUiFile('src/components/ThorToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading THOR Voronoi MCRT escape and scattering KPIs'/);
    assert.match(src, /label: 'Loading THOR scattering and Voronoi shell diagnostics'/);
    assert.match(src, /THOR Voronoi MCRT diagnostics unavailable\./);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Both plot canvases carry semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 2, 'ThorToolkitModal should have 2 plot canvases');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All diagnostic tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 3, 'ThorToolkitModal should have 3 diagnostic tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="thor-btn" data-cursor="pointer"/);
    assert.match(src, /class="thor-select" data-cursor="pointer"/);
    assert.match(src, /class="thor-range" data-cursor="pointer"/);
    assert.match(src, /class="thor-preset-btn[^"]*" data-cursor="pointer"/);

    // Error path clears cold skeletons
    assert.match(src, /if \(!this\.result\) \{\s*this\.clearColdSkeletons\(\);\s*\}/);

    // WCAG >= 24px touch targets + dark/light + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme="light"\] \.thor-shell/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('wires cold shimmer skeletons, error cleanup, semantic cursors, and >=24px targets in XspecToolkitModal', () => {
    const src = readUiFile('src/components/XspecToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading XSPEC X-ray spectral fit statistics and fluxes'/);
    assert.match(src, /label: 'Loading XSPEC and Sherpa spectral fitting script'/);
    assert.match(src, /XSPEC \/ Sherpa script unavailable\./);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Spectral plot canvas carries semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 1, 'XspecToolkitModal should have 1 plot canvas');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All script tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 3, 'XspecToolkitModal should have 3 script tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="xspec-btn" data-cursor="pointer"/);
    assert.match(src, /class="xspec-close-btn" data-cursor="pointer"/);
    assert.match(src, /id="xspec-preset" data-cursor="pointer"/);

    // Error path clears cold skeletons
    assert.match(src, /if \(!this\.lastResult\) \{\s*this\.clearColdSkeletons\(\);\s*\}/);

    // WCAG >= 24px touch targets + dark/light + reduced motion
    assert.match(src, /min-height:\s*28px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme='light'\] \.xspec-card/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('wires cold shimmer skeletons, dual-path error cleanup, semantic cursors, and >=24px targets in VoigtfitToolkitModal', () => {
    const src = readUiFile('src/components/VoigtfitToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading VoigtFit transition velocity profiles'/);
    assert.match(src, /label: 'Loading VoigtFit tied-component parameters'/);
    assert.match(src, /label: 'Loading VoigtFit LaTeX and Python export deck'/);
    assert.match(src, /VoigtFit component table unavailable\./);
    assert.match(src, /VoigtFit export unavailable\./);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Velocity profile canvas carries semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 1, 'VoigtfitToolkitModal should have 1 plot canvas');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All 4 export tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 4, 'VoigtfitToolkitModal should have 4 export tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="vf-tk-btn" data-cursor="pointer"/);
    assert.match(src, /class="vf-tk-select" data-cursor="pointer"/);
    assert.match(src, /class="vf-tk-line-chip" data-cursor="pointer"/);
    assert.match(src, /class="vf-tk-line-pill" data-cursor="pointer"/);

    // Both HTTP non-ok and catch error paths clear cold skeletons
    const clearCalls = src.match(/this\.clearColdSkeletons\(\);/g) ?? [];
    assert.ok(
      clearCalls.length >= 2,
      `VoigtfitToolkitModal should clear cold skeletons in both !res.ok and catch paths (found ${clearCalls.length})`,
    );

    // WCAG >= 24px touch targets + dark/light + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme="light"\] \.vf-tk-btn/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('verifies generated skeleton markup and shared CSS accessibility invariants', () => {
    const cardHtml = renderSkeletonCardStack({
      label: 'Loading SKIRT and RADMC-3D radiative transfer KPIs',
      cards: [{ titleWidth: 42, lineWidths: [78, 60], compact: true }],
    });
    assert.match(cardHtml, /role="status"/);
    assert.match(cardHtml, /aria-busy="true"/);
    assert.match(cardHtml, /aria-hidden="true"/);
    assert.match(cardHtml, /aria-label="Loading SKIRT and RADMC-3D radiative transfer KPIs"/);

    const linesHtml = renderSkeletonLines({
      label: 'Loading XSPEC and Sherpa spectral fitting script',
      widths: [58, 86, 72, 64],
      includeTitle: true,
      compact: true,
    });
    assert.match(linesHtml, /role="status"/);
    assert.match(linesHtml, /aria-busy="true"/);
    assert.match(linesHtml, /aria-hidden="true"/);

    // None of the 4 modals injects aria-busy="true" directly onto an ancestor of aria-live
    for (const file of [
      'src/components/SkirtToolkitModal.ts',
      'src/components/ThorToolkitModal.ts',
      'src/components/XspecToolkitModal.ts',
      'src/components/VoigtfitToolkitModal.ts',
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
