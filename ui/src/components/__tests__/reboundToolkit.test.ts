import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_REBOUND_PARAMS,
  formatFinite,
  formatSci,
} from '../ReboundToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById, generateCanonicalDeckPreview } from '../../lib/toolkitRegistry';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('ReboundToolkitModal helpers, registration, and UI invariants', () => {
  it('formats scientific and finite numbers safely and rejects NaN/Inf', () => {
    assert.equal(formatSci(Number.NaN), 'N/A');
    assert.equal(formatSci(Number.POSITIVE_INFINITY), 'N/A');
    assert.equal(formatSci(0), '0.00');
    assert.equal(formatSci(1.25e-6, 2), '1.25e\u22126');
    assert.equal(formatFinite(-0.1234, 3), '\u22120.123');
    assert.equal(formatFinite(null), 'N/A');
    assert.equal(formatFinite(Number.NaN), 'N/A');
  });

  it('provides physically bounded default REBOUND studio parameters', () => {
    assert.equal(DEFAULT_REBOUND_PARAMS.preset, 'exoplanet_resonant');
    assert.equal(DEFAULT_REBOUND_PARAMS.integrator, 'whfast');
    assert.ok(DEFAULT_REBOUND_PARAMS.t_end >= 1 && DEFAULT_REBOUND_PARAMS.t_end <= 5000);
    assert.ok(DEFAULT_REBOUND_PARAMS.dt > 0 && DEFAULT_REBOUND_PARAMS.dt <= 1);
    assert.equal(DEFAULT_REBOUND_PARAMS.enable_megno, true);
  });

  it('registers ReboundToolkitModal cleanly in toolkitRegistry, LabsHubModal, and main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'rebound-toolkit');
    assert.ok(entry, 'rebound-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenReboundToolkit');

    const spec = getToolkitById('rebound');
    assert.ok(spec, 'rebound entry missing from toolkitRegistry');
    assert.equal(spec.deepLinkLabId, 'rebound-toolkit');
    assert.equal(spec.canonicalDeckFilename, 'run_rebound.py');

    const preview = generateCanonicalDeckPreview(spec, { objectName: 'TRAPPIST-1' });
    assert.ok(preview.includes('import rebound'));
    assert.ok(preview.includes('sim.init_megno()'));

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'reboundToolkit'/);
    assert.match(mainSrc, /onOpenReboundToolkit:\s*\(\)\s*=>\s*openReboundToolkit\(\)/);
    assert.match(mainSrc, /case\s+'rebound-toolkit':/);
    assert.ok(
      !mainSrc.includes('const dlToolkit'),
      'main.ts must not duplicate ?toolkit= routing outside workspaceRouter.getActiveToolkit()',
    );
  });

  it('meets WCAG 2.2 AA, AbortController teardown, popout hygiene, and zero-dot/zero-LaTeX invariants', () => {
    const modalSrc = src('components/ReboundToolkitModal.ts');

    // Zero dot separators
    assert.ok(!modalSrc.includes('\u00b7'), 'Forbidden middle dot U+00B7 in ReboundToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u2022'), 'Forbidden bullet U+2022 in ReboundToolkitModal.ts');

    // Zero raw $...$ LaTeX in canvas fillText()
    const fillTextCalls = Array.from(modalSrc.matchAll(/fillText\(([^)]+)\)/g), (m) => m[1]);
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText() calls');
    for (const call of fillTextCalls) {
      assert.ok(!/\$[^$]+\$/.test(call), `Raw LaTeX found in canvas fillText(): ${call}`);
    }

    // Backdrop z-index <= 100
    const zMatch = modalSrc.match(/\.rebound-tk-backdrop\s*\{[\s\S]*?z-index:\s*(\d+)/);
    assert.ok(zMatch, '.rebound-tk-backdrop z-index rule not found');
    assert.ok(Number(zMatch[1]) <= 100, `Expected backdrop z-index <= 100, got ${zMatch[1]}`);

    // Accessibility, Dual-Engine badge, AbortController + monotonic guard, popout URL cleanup
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /e\.key\s*===\s*'Escape'/);
    assert.match(modalSrc, /data-slot="engine"/);
    assert.match(modalSrc, /escapeHtml\(/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /signal:\s*ctrl\.signal/);
    assert.match(modalSrc, /this\.abortCtrl\?\.abort\(\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('workflow'\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('step'\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('lab'\)/);

    // Non-snapping slider steps for all presets (dt=0.025, inc=1.77, ecc=0.056)
    assert.match(modalSrc, /id="rebound-dt"[^>]*step="0\.001"/);
    assert.match(modalSrc, /id="rebound-inc"[^>]*step="0\.01"/);
    assert.match(modalSrc, /id="rebound-ecc"[^>]*step="0\.001"/);

    // WAI-ARIA Tabs parity: roving tabindex + Left/Right/Home/End keyboard navigation
    assert.match(modalSrc, /role="tab"[^>]*tabindex="0"/);
    assert.match(modalSrc, /role="tab"[^>]*tabindex="-1"/);
    assert.match(modalSrc, /e\.key\s*===\s*'ArrowRight'/);
    assert.match(modalSrc, /e\.key\s*===\s*'ArrowLeft'/);
    assert.match(modalSrc, /setAttribute\('tabindex'/);
  });
});
