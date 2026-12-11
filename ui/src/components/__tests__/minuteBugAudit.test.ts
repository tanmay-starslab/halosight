// Source-level on purpose: the remaining checks assert studio.css rules (WCAG colours, 24px boxes), a canvas label and safeFormat imports, none of which happy-dom lays out or rasterises; no covering test (e2e_a11y_smoke.py checks axe contrast and target size only on its audited surfaces, not these selectors).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const UI_SRC = resolve(process.cwd(), 'src');

function readUi(relPath: string): string {
  return readFileSync(resolve(UI_SRC, relPath), 'utf8');
}

describe('UI minute-bug audit regressions', () => {
  // Modal destroy() listener/ResizeObserver cleanup and the icon-only aria-labels are mounted in
  // memoryListenerTimerCleanupMounted.test.ts and minuteBugAuditMounted.test.ts.

  it('uses proper solar mass symbol and theme-aware strokes in StarforgeGmcModal', () => {
    const src = readUi('components/StarforgeGmcModal.ts');
    assert.equal(src.includes('Msun)'), false, 'StarforgeGmcModal must not render raw Msun');
    assert.match(src, /O-Star \(\\u22658 M\\u2609\)/, 'Expected proper Unicode solar mass label');
    assert.match(
      src,
      /Active epoch dot on SFE[\s\S]{0,120}ctx\.strokeStyle = c\.bg;/,
      'Active epoch dot ring should use theme background color instead of hardcoded #ffffff',
    );
  });

  it('enforces Light-mode WCAG AA contrast and >= 24px target sizes in studio.css', () => {
    const css = [
      readUi('styles/studio.css'),
      readUi('styles/hdf5-modal.css'),
      readUi('styles/settings-modal.css'),
      readUi('styles/remote-compute-modal.css'),
      readUi('styles/scaling-explorer-modal.css'),
      readUi('styles/spectra-caliper-overlay.css'),
      readUi('styles/velocity-stack-xcorr.css'),
    ].join('\n');

    assert.match(
      css,
      /\[data-theme='light'\]\s+\.hf-status\.error\s*\{[^}]*color:\s*#b91c1c;/,
      'Light mode .hf-status.error must override pastel #f87171 with WCAG AA #b91c1c',
    );
    assert.match(
      css,
      /\[data-theme='light'\]\s+\.rcm-del-btn:hover\s*\{[^}]*color:\s*#b91c1c;/,
      'Light mode .rcm-del-btn:hover must override pastel #f87171 with WCAG AA #b91c1c',
    );

    const square24 = [
      '.rail-fav-btn',
      '.tng-filter-chip-rm',
      '.se-ref-clear',
      '.settings-search-clear',
      '.rcm-del-btn',
    ];
    for (const sel of square24) {
      const escaped = sel.replace('.', '\\.');
      const re = new RegExp(`${escaped}\\s*\\{[^}]*width:\\s*24px;[^}]*height:\\s*24px;`);
      assert.match(css, re, `${sel} must meet WCAG 2.2 AA 24x24px target size`);
    }

    assert.match(
      css,
      /\.spectra-caliper-clear,\s*\[data-caliper-latex\],\s*\.spectra-caliper-latex\s*\{[^}]*min-height:\s*24px;/,
      'Spectra caliper buttons must have min-height: 24px',
    );
    assert.match(
      css,
      /\.spectra-xcorr-ref-btn\s*\{[^}]*min-height:\s*24px;/,
      '.spectra-xcorr-ref-btn must have min-height: 24px',
    );
  });

  it('guards KPI formatting with safeFormat across formerly unguarded lab modals', () => {
    const guarded = [
      'components/AdaptiveLodModal.ts',
      'components/ExoplanetSpecModal.ts',
      'components/LyaMcrtModal.ts',
      'components/ProtoDiskModal.ts',
      'components/ReionizationModal.ts',
      'components/StellarEvoModal.ts',
      'components/LensingPhaseSpaceModal.ts',
      'components/OutflowsLabModal.ts',
      'components/BlazarNeutrinoModal.ts',
    ];
    for (const file of guarded) {
      const src = readUi(file);
      assert.match(src, /from '\.\.\/utils\/safeFormat'/, `${file} must import safeFormat`);
    }
  });
});
