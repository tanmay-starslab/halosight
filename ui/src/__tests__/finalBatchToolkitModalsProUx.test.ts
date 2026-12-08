import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';

function readUiFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 177F Final-Batch Toolkit Modals Pro-Studio UX', () => {
  it('wires cold shimmer skeletons, error-path role="alert" cleanup, semantic cursors, and >=24px targets in PianistpyToolkitModal', () => {
    const src = readUiFile('src/components/PianistpyToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(errorMessage\?: string\): void/);
    assert.match(src, /label: 'Loading PIANISTpy equilibrium halo KPI'/);
    assert.match(
      src,
      /label: 'Loading PIANISTpy anisotropic halo profiles and phase-space diagnostics'/,
    );
    assert.match(src, /data-role="error-banner" role="alert"/);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Every canvas carries semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 1, 'PianistpyToolkitModal should have 1 plot canvas');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All 4 diagnostic tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 4, 'PianistpyToolkitModal should have 4 tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="hs-pianistpy-btn" data-cursor="pointer"/);
    assert.match(src, /id="pianistpy-preset" data-cursor="pointer"/);

    // Both !resp.ok and catch error paths clear cold skeletons with error message
    const clearErrCalls = src.match(/this\.clearColdSkeletons\(msg\);/g) ?? [];
    assert.ok(
      clearErrCalls.length >= 2,
      `PianistpyToolkitModal should clear cold skeletons in both !resp.ok and catch paths (found ${clearErrCalls.length})`,
    );

    // WCAG >= 24px touch targets + light contrast + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme="light"\] \.hs-pianistpy-error-box/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('wires cold shimmer skeletons, error-path role="alert" cleanup, semantic cursors, and >=24px targets in PowderdayToolkitModal', () => {
    const src = readUiFile('src/components/PowderdayToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(errorMessage\?: string\): void/);
    assert.match(
      src,
      /label: 'Loading Powderday dust radiative transfer and Firefly KPIs'/,
    );
    assert.match(
      src,
      /label: 'Loading Powderday panchromatic SED and Firefly inversion diagnostics'/,
    );
    assert.match(src, /data-pd-error role="alert"/);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Plot canvas carries semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 1, 'PowderdayToolkitModal should have 1 plot canvas');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All 4 tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 4, 'PowderdayToolkitModal should have 4 tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="pd-btn" data-cursor="pointer"/);
    assert.match(src, /class="pd-select" data-cursor="pointer"/);
    assert.match(src, /class="pd-range" type="range" data-cursor="pointer"/);

    // Both !resp.ok and catch error paths clear cold skeletons with error message
    const clearErrCalls = src.match(/this\.clearColdSkeletons\(msg\);/g) ?? [];
    assert.ok(
      clearErrCalls.length >= 2,
      `PowderdayToolkitModal should clear cold skeletons in both !resp.ok and catch paths (found ${clearErrCalls.length})`,
    );

    // WCAG >= 24px touch targets + light contrast + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme="light"\] \.pd-error-banner/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('wires cold shimmer skeletons, error-path role="alert" cleanup, semantic cursors, and >=24px targets in ReboundToolkitModal', () => {
    const src = readUiFile('src/components/ReboundToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading REBOUND symplectic integration KPIs'/);
    assert.match(src, /label: 'Loading REBOUND osculating orbital elements table'/);
    assert.match(src, /label: 'Loading REBOUND Python integration script'/);
    assert.match(src, /label: 'Loading REBOUND BibTeX citations'/);
    assert.match(src, /class="rebound-tk-banner error" role="alert" data-slot="error"/);
    assert.match(src, /REBOUND Python export unavailable\./);
    assert.match(src, /REBOUND BibTeX unavailable\./);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // All 4 plot canvases carry semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 4, 'ReboundToolkitModal should have 4 plot canvases');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All 3 tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 3, 'ReboundToolkitModal should have 3 tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="rebound-tk-btn" data-cursor="pointer"/);
    assert.match(src, /class="rebound-tk-select" data-cursor="pointer"/);
    assert.match(src, /class="rebound-tk-range" type="range" data-cursor="pointer"/);

    // Error path clears cold skeletons and displays role="alert" banner
    assert.match(src, /this\.showErrorBanner\(message\);[\s\S]*this\.clearColdSkeletons\(\);/);

    // WCAG >= 24px touch targets + light contrast + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme="light"\] \.rebound-tk-card/);
    assert.match(src, /\[data-theme="light"\] \.rebound-tk-banner\.error/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('wires cold shimmer skeletons, error-path role="alert" cleanup, semantic cursors, and >=24px targets in SmartToolkitModal', () => {
    const src = readUiFile('src/components/SmartToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading SMART Bayesian MCMC posterior KPI'/);
    assert.match(src, /label: 'Loading SMART radiative-transfer SED decomposition'/);
    assert.match(src, /label: 'Loading SMART MCMC posterior corner plot'/);
    assert.match(src, /label: 'Loading SMART posterior credible intervals and photometric bands'/);
    assert.match(src, /label: 'Loading SMART Python bridge script and BibTeX'/);
    assert.match(src, /class="sm-tk-error" role="alert"/);
    assert.match(src, /SMART posterior tables unavailable\./);
    assert.match(src, /SMART Python bridge export unavailable\./);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Both plot canvases carry semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 2, 'SmartToolkitModal should have 2 plot canvases');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All 4 analysis tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 4, 'SmartToolkitModal should have 4 tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="sm-tk-btn" data-cursor="pointer"/);
    assert.match(src, /class="sm-tk-select" data-cursor="pointer"/);
    assert.match(src, /type="range" data-cursor="pointer"/);

    // Error catch path clears cold skeletons before rendering role="alert" error box
    assert.match(src, /this\.clearColdSkeletons\(\);\s*this\.renderErrorBox\(\);/);

    // WCAG >= 24px touch targets + light contrast + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme="light"\] \.sm-tk-error/);
    assert.match(src, /\[data-theme="light"\] \.sm-tk-skeleton-layer/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('wires cold shimmer skeletons, dual-path role="alert" cleanup, semantic cursors, and >=24px targets in VpfitToolkitModal', () => {
    const src = readUiFile('src/components/VpfitToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading VPFIT reduced chi-squared and absorber metrics'/);
    assert.match(src, /label: 'Loading VPFIT thermal and turbulent tie groups'/);
    assert.match(src, /label: 'Loading VPFIT multi-component Voigt table'/);
    assert.match(src, /label: 'Loading VPFIT multi-ion velocity profiles and residuals'/);
    assert.match(src, /label: 'Loading VPFIT f26 and VoigtFit export deck'/);
    assert.match(src, /VPFIT \/ VoigtFit export unavailable\./);
    assert.match(src, /data-vpfit-error hidden role="alert"/);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Velocity profile canvas carries semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 1, 'VpfitToolkitModal should have 1 plot canvas');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All 3 export tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 3, 'VpfitToolkitModal should have 3 export tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="vpfit-btn" data-cursor="pointer"/);
    assert.match(src, /class="vpfit-select" data-cursor="pointer"/);
    assert.match(src, /class="vpfit-cell-select" data-cursor="pointer"/);
    assert.match(src, /class="vpfit-del-btn" data-cursor="pointer"/);

    // Both !res.ok and catch error paths plus success path invoke clearColdSkeletons
    const clearCalls = src.match(/this\.clearColdSkeletons\(\);/g) ?? [];
    assert.ok(
      clearCalls.length >= 3,
      `VpfitToolkitModal should clear cold skeletons on success, !res.ok, and catch paths (found ${clearCalls.length})`,
    );

    // WCAG >= 24px touch targets + light contrast + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme='light'\] \.vpfit-status-err/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('verifies generated skeleton markup and shared CSS accessibility invariants', () => {
    const cardHtml = renderSkeletonCardStack({
      label: 'Loading PIANISTpy anisotropic halo profiles and phase-space diagnostics',
      cards: [{ titleWidth: 44, lineWidths: [82, 64], compact: true }],
    });
    assert.match(cardHtml, /role="status"/);
    assert.match(cardHtml, /aria-busy="true"/);
    assert.match(cardHtml, /aria-hidden="true"/);
    assert.match(
      cardHtml,
      /aria-label="Loading PIANISTpy anisotropic halo profiles and phase-space diagnostics"/,
    );

    const linesHtml = renderSkeletonLines({
      label: 'Loading VPFIT f26 and VoigtFit export deck',
      widths: [56, 84, 70, 62],
      includeTitle: true,
      compact: true,
    });
    assert.match(linesHtml, /role="status"/);
    assert.match(linesHtml, /aria-busy="true"/);
    assert.match(linesHtml, /aria-hidden="true"/);

    // None of the 5 modals injects aria-busy="true" directly onto an ancestor of aria-live
    for (const file of [
      'src/components/PianistpyToolkitModal.ts',
      'src/components/PowderdayToolkitModal.ts',
      'src/components/ReboundToolkitModal.ts',
      'src/components/SmartToolkitModal.ts',
      'src/components/VpfitToolkitModal.ts',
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
