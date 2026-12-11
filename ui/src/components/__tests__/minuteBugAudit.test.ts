// Source-level on purpose: asserts CSS rules, window listener and ResizeObserver cleanup counts and formatter call sites that happy-dom cannot lay out or observe; real behaviour covered by the Playwright smoke and sweep jobs (e2e_smoke_qa.py, e2e_a11y_smoke.py, tooltip_sweep.py).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const UI_SRC = resolve(process.cwd(), 'src');

function readUi(relPath: string): string {
  return readFileSync(resolve(UI_SRC, relPath), 'utf8');
}

describe('UI minute-bug audit regressions', () => {
  it('cleans up window listeners and ResizeObservers in modal destroy() methods', () => {
    const modals = [
      'components/VoigtLabModal.ts',
      'components/MultiMessengerModal.ts',
      'components/RadioObservatoryModal.ts',
      'components/AgentDashboardModal.ts',
      'components/LensingPhaseSpaceModal.ts',
      'components/ShocksCavitiesModal.ts',
      'components/TimeSeriesStudioModal.ts',
      'components/RemoteComputeModal.ts',
    ];

    for (const file of modals) {
      const src = readUi(file);
      const added = (src.match(/window\.addEventListener\(/g) ?? []).length;
      const removed = (src.match(/window\.removeEventListener\(/g) ?? []).length;
      assert.ok(
        removed >= added,
        `${file}: expected removeEventListener (${removed}) >= addEventListener (${added})`,
      );
      if (added === 0) {
        assert.match(src, /focusTrap\??\.destroy\(\)/, `${file}: must clean up focusTrap in destroy()`);
      }
      assert.match(src, /\bdestroy\s*\(\s*\)\s*:\s*void/, `${file}: missing destroy(): void`);
      if (src.includes('new ResizeObserver(')) {
        assert.match(src, /\.disconnect\(\)/, `${file}: ResizeObserver must call disconnect()`);
      }
    }
  });

  it('wires aria-label on all icon-only buttons in BrushOverlay and BayesianAbsorberModal', () => {
    const brush = readUi('components/BrushOverlay.ts');
    for (const mode of ['union', 'intersect', 'subtract', 'invert']) {
      const re = new RegExp(`data-combine-mode="${mode}"[^>]*aria-label="[^"]+"`);
      assert.match(brush, re, `BrushOverlay button ${mode} must define aria-label`);
    }

    const bayes = readUi('components/BayesianAbsorberModal.ts');
    assert.match(
      bayes,
      /class="ba-del-btn"[^>]*aria-label="Remove ion constraint"/,
      'BayesianAbsorberModal delete button must define aria-label',
    );
  });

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
