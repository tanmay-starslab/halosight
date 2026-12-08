import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';

function readUiFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

describe('Wave 177E JWST Slitless, Lensing & MESA Toolkit Modals Pro-Studio UX', () => {
  it('wires cold shimmer skeletons, error cleanup, semantic cursors, and >=24px targets in GrizliToolkitModal', () => {
    const src = readUiFile('src/components/GrizliToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading grizli slitless grism redshift and contamination KPIs'/);
    assert.match(src, /label: 'Loading grizli 2D grism beams, spectrum, and p\(z\) diagnostics'/);
    assert.match(src, /grizli grism diagnostics unavailable\./);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Every canvas in GrizliToolkitModal carries semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 2, 'GrizliToolkitModal should have 2 diagnostic plot canvases');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All 4 tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 4, 'GrizliToolkitModal should have 4 tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="hs-grizli-btn" data-cursor="pointer"/);
    assert.match(src, /class="hs-grizli-select" data-cursor="pointer"/);
    assert.match(src, /type="range"[^>]*data-cursor="pointer"/);

    // Error path clears cold skeletons
    assert.match(src, /if \(!this\.result\) \{\s*this\.clearColdSkeletons\(\);\s*\}/);

    // WCAG >= 24px touch targets + dark/light + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme="light"\] \.hs-grizli-window/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('wires cold shimmer skeletons, dual-path error cleanup, semantic cursors, and >=24px targets in MsaexpToolkitModal', () => {
    const src = readUiFile('src/components/MsaexpToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading msaexp JWST NIRSpec redshift and Balmer KPIs'/);
    assert.match(src, /label: 'Loading msaexp nebular emission-line measurements'/);
    assert.match(src, /msaexp emission-line table unavailable\./);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Both plot canvases carry semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 2, 'MsaexpToolkitModal should have 2 plot canvases (spectrum + pz)');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // Interactive controls carry semantic pointer cursor
    assert.match(src, /class="msaexp-btn" data-cursor="pointer"/);
    assert.match(src, /class="msaexp-preset-btn[^"]*" data-cursor="pointer"/);
    assert.match(src, /class="msaexp-select" data-cursor="pointer"/);
    assert.match(src, /type="range"[^>]*data-cursor="pointer"/);

    // Both !resp.ok and catch paths clear cold skeletons
    const clearCalls = src.match(/this\.clearColdSkeletons\(\);/g) ?? [];
    assert.ok(
      clearCalls.length >= 2,
      `MsaexpToolkitModal should clear cold skeletons in both !resp.ok and catch paths (found ${clearCalls.length})`,
    );

    // WCAG >= 24px touch targets + dark/light + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme="light"\] \.msaexp-dialog/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('wires cold shimmer skeletons, dual-path error cleanup, semantic cursors, and >=24px targets in LenstronomyToolkitModal', () => {
    const src = readUiFile('src/components/LenstronomyToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(\): void/);
    assert.match(src, /label: 'Loading lenstronomy strong-lensing KPIs and cosmology summary'/);
    assert.match(src, /label: 'Loading lenstronomy multiple-image positions and Fermat time delays'/);
    assert.match(src, /label: 'Loading lenstronomy Python reproduction script'/);
    assert.match(src, /label: 'Loading lenstronomy BibTeX citation'/);
    assert.match(src, /lenstronomy multiple-image table unavailable\./);
    assert.match(src, /lenstronomy script unavailable\./);
    assert.match(src, /lenstronomy BibTeX unavailable\./);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // Main lensing canvas carries semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 1, 'LenstronomyToolkitModal should have 1 lensing canvas');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All 4 diagnostic tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 4, 'LenstronomyToolkitModal should have 4 tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="lenstronomy-close" data-cursor="pointer"/);
    assert.match(src, /class="lenstronomy-btn" data-cursor="pointer"/);
    assert.match(src, /id="lens-preset" data-cursor="pointer"/);
    assert.match(src, /type="range"[^>]*data-cursor="pointer"/);
    assert.match(src, /type="checkbox"[^>]*data-cursor="pointer"/);

    // Both !res.ok and catch paths clear cold skeletons
    const clearCalls = src.match(/this\.clearColdSkeletons\(\);/g) ?? [];
    assert.ok(
      clearCalls.length >= 2,
      `LenstronomyToolkitModal should clear cold skeletons in both !res.ok and catch paths (found ${clearCalls.length})`,
    );

    // WCAG >= 24px touch targets + dark/light + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme="light"\] \.lenstronomy-modal/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('wires cold shimmer skeletons, error cleanup, semantic cursors, and >=24px targets in MesaToolkitModal', () => {
    const src = readUiFile('src/components/MesaToolkitModal.ts');

    assert.match(
      src,
      /import \{ renderSkeletonCardStack, renderSkeletonLines \} from '\.\.\/lib\/skeletonMarkup';/,
    );
    assert.match(src, /private renderColdSkeletons\(\): void/);
    assert.match(src, /private clearColdSkeletons\(errorMessage\?: string\): void/);
    assert.match(src, /label: 'Loading MESA stellar evolution summary KPIs'/);
    assert.match(src, /label: 'Loading MESA evolutionary phase milestones'/);
    assert.match(src, /label: 'Loading MESA inlist_project Fortran namelist'/);
    assert.match(src, /label: 'Loading MESA run_mesa\.sh launcher script'/);
    assert.match(src, /label: 'Loading MESA BibTeX citations'/);
    assert.match(src, /MESA inlist_project unavailable\./);
    assert.match(src, /MESA run_mesa\.sh unavailable\./);
    assert.match(src, /MESA BibTeX unavailable\./);
    assert.doesNotMatch(src, />Loading…<|>Loading\.\.\.</);

    // All 3 evolutionary canvases (HR, Kippenhahn, Core Tc-rhoc) carry semantic crosshair cursor
    const canvasTags = src.match(/<canvas\b[^>]*>/g) ?? [];
    assert.equal(canvasTags.length, 3, 'MesaToolkitModal should have 3 diagnostic plot canvases');
    for (const tag of canvasTags) {
      assert.match(tag, /data-cursor="crosshair"/, `Canvas missing crosshair cursor: ${tag}`);
    }

    // All 4 tabs carry semantic pointer cursor
    const tabTags = src.match(/<button\b[^>]*role="tab"[^>]*>/g) ?? [];
    assert.equal(tabTags.length, 4, 'MesaToolkitModal should have 4 tabs');
    for (const tag of tabTags) {
      assert.match(tag, /data-cursor="pointer"/, `Tab missing pointer cursor: ${tag}`);
    }
    assert.match(src, /class="mesa-preset-btn" data-cursor="pointer"/);
    assert.match(src, /id="mesa-wind-select" data-cursor="pointer"/);
    assert.match(src, /type="range"[^>]*data-cursor="pointer"/);

    // Error path clears cold skeletons
    assert.match(src, /this\.clearColdSkeletons\(this\.errorMsg\);/);

    // Must never set aria-busy directly on the modal root (ancestor of aria-live="polite")
    assert.doesNotMatch(src, /setAttribute\('aria-busy'/);

    // WCAG >= 24px touch targets + dark/light + reduced motion
    assert.match(src, /min-height:\s*24px;/);
    assert.match(src, /min-width:\s*24px;/);
    assert.match(src, /\[data-theme="light"\] \.mesa-modal-card/);
    assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
  });

  it('verifies generated skeleton markup and shared CSS accessibility invariants', () => {
    const cardHtml = renderSkeletonCardStack({
      label: 'Loading grizli slitless grism redshift and contamination KPIs',
      cards: [{ titleWidth: 42, lineWidths: [78, 60], compact: true }],
    });
    assert.match(cardHtml, /role="status"/);
    assert.match(cardHtml, /aria-busy="true"/);
    assert.match(cardHtml, /aria-hidden="true"/);
    assert.match(
      cardHtml,
      /aria-label="Loading grizli slitless grism redshift and contamination KPIs"/,
    );

    const linesHtml = renderSkeletonLines({
      label: 'Loading MESA inlist_project Fortran namelist',
      widths: [54, 84, 72, 64],
      includeTitle: true,
      compact: true,
    });
    assert.match(linesHtml, /role="status"/);
    assert.match(linesHtml, /aria-busy="true"/);
    assert.match(linesHtml, /aria-hidden="true"/);

    // None of the 4 modals injects aria-busy="true" directly onto an ancestor of aria-live
    for (const file of [
      'src/components/GrizliToolkitModal.ts',
      'src/components/MsaexpToolkitModal.ts',
      'src/components/LenstronomyToolkitModal.ts',
      'src/components/MesaToolkitModal.ts',
    ]) {
      const src = readUiFile(file);
      assert.doesNotMatch(
        src,
        /aria-busy="true"/,
        `${file} should delegate aria-busy="true" exclusively to skeletonMarkup leaf containers`,
      );
      assert.doesNotMatch(
        src,
        /setAttribute\(['"]aria-busy['"]/,
        `${file} must not toggle aria-busy on modal ancestors of aria-live="polite"`,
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
