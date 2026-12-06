import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_CLOUDY_PARAMS, formatSigned } from '../CloudyToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { FLAGSHIP_TOOLKIT_SPECS } from '../../lib/toolkitRegistry';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('CloudyToolkitModal helpers and registration invariants', () => {
  it('formats signed numbers with Unicode minus and guards non-finite inputs', () => {
    assert.equal(formatSigned(-3.0), '\u22123.00');
    assert.equal(formatSigned(0.25), '0.25');
    assert.equal(formatSigned(0), '0.00');
    assert.equal(formatSigned(Number.NaN), '0.00');
    assert.equal(formatSigned(Number.POSITIVE_INFINITY), '0.00');
    assert.equal(formatSigned(Number.NEGATIVE_INFINITY), '0.00');
  });

  it('provides physically bounded default CLOUDY studio parameters', () => {
    assert.equal(DEFAULT_CLOUDY_PARAMS.sed, 'fg11');
    assert.ok(DEFAULT_CLOUDY_PARAMS.redshift >= 0 && DEFAULT_CLOUDY_PARAMS.redshift <= 6);
    assert.ok(DEFAULT_CLOUDY_PARAMS.log_nh >= -6 && DEFAULT_CLOUDY_PARAMS.log_nh <= 4);
    assert.ok(DEFAULT_CLOUDY_PARAMS.stop_column_density >= 14 && DEFAULT_CLOUDY_PARAMS.stop_column_density <= 24);
    assert.ok(DEFAULT_CLOUDY_PARAMS.t_grid_points >= 25);
  });

  it('registers CloudyToolkitModal cleanly in LabsHubModal, toolkitRegistry, and main.ts without duplicate ?toolkit= routing', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'cloudy-toolkit');
    assert.ok(entry, 'cloudy-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenCloudyToolkit');

    const toolkitSpec = FLAGSHIP_TOOLKIT_SPECS.find((s) => s.id === 'cloudy');
    assert.ok(toolkitSpec, 'cloudy entry missing from FLAGSHIP_TOOLKIT_SPECS');
    assert.equal(toolkitSpec.deepLinkLabId, 'cloudy-toolkit');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'cloudyToolkit'/);
    assert.match(mainSrc, /onOpenCloudyToolkit:\s*\(\)\s*=>\s*openCloudyToolkit\(\)/);
    assert.match(mainSrc, /case\s+'cloudy-toolkit':/);
    assert.ok(
      !mainSrc.includes('const dlToolkit'),
      'main.ts must not duplicate ?toolkit= routing outside workspaceRouter.getActiveToolkit()',
    );
  });

  it('meets WCAG 2.2 AA, AbortController teardown, null T_eq handling, popout URL hygiene, and zero-dot/zero-LaTeX invariants', () => {
    const modalSrc = src('components/CloudyToolkitModal.ts');

    // Zero dot separators
    assert.ok(!modalSrc.includes('\u00b7'), 'Forbidden middle dot U+00B7 in CloudyToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u2022'), 'Forbidden bullet U+2022 in CloudyToolkitModal.ts');

    // Zero raw $...$ LaTeX in canvas fillText()
    const fillTextCalls = Array.from(modalSrc.matchAll(/fillText\(([^)]+)\)/g), (m) => m[1]);
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText() calls');
    for (const call of fillTextCalls) {
      assert.ok(!/\$[^$]+\$/.test(call), `Raw LaTeX found in canvas fillText(): ${call}`);
    }

    // Backdrop z-index must use the unified --z-modal token so Command Palette, DnD, and Toasts stack above it
    assert.match(
      modalSrc,
      /\.cloudy-tk-backdrop\s*\{[\s\S]*?z-index:\s*var\(--z-modal(?:,\s*\d+)?\)/,
      '.cloudy-tk-backdrop must use var(--z-modal)',
    );

    // Keyboard accessibility, labeled log_u slider, and Dual-Engine bridge UI
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /e\.key\s*===\s*'Escape'/);
    assert.match(modalSrc, /data-slot="engine"/);
    assert.match(modalSrc, /escapeHtml\(/);
    assert.match(modalSrc, /data-ctrl="log_u"[^>]*aria-label=/);

    // AbortController + close() teardown + null log_t_eq + popout URL cleanup
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /signal:\s*ctrl\.signal/);
    assert.match(modalSrc, /this\.abortCtrl\?\.abort\(\)/);
    assert.match(modalSrc, /log_t_eq:\s*number\s*\|\s*null/);
    assert.match(modalSrc, /'N\/A'/);
    assert.match(modalSrc, /url\.searchParams\.delete\('workflow'\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('step'\)/);
    assert.match(modalSrc, /url\.searchParams\.delete\('lab'\)/);
    assert.match(modalSrc, /createRealDataBridgeBar/);
    assert.match(modalSrc, /resolveHonestEngineProvenance/);
    assert.match(modalSrc, /augmentScriptWithUpload/);
    assert.match(modalSrc, /Analytical Preview/);
  });
});
