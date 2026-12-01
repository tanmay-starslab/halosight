import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_CLOUDY_PARAMS, formatSigned } from '../CloudyToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';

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
    assert.equal(DEFAULT_CLOUDY_PARAMS.sed, 'hm12');
    assert.ok(DEFAULT_CLOUDY_PARAMS.redshift >= 0 && DEFAULT_CLOUDY_PARAMS.redshift <= 6);
    assert.ok(DEFAULT_CLOUDY_PARAMS.log_nh >= -6 && DEFAULT_CLOUDY_PARAMS.log_nh <= 4);
    assert.ok(DEFAULT_CLOUDY_PARAMS.stop_column_density >= 14 && DEFAULT_CLOUDY_PARAMS.stop_column_density <= 24);
    assert.ok(DEFAULT_CLOUDY_PARAMS.t_grid_points >= 25);
  });

  it('registers CloudyToolkitModal cleanly in LabsHubModal and main.ts with ?toolkit=cloudy pop-out', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'cloudy-toolkit');
    assert.ok(entry, 'cloudy-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenCloudyToolkit');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'cloudyToolkit'/);
    assert.match(mainSrc, /onOpenCloudyToolkit:\s*\(\)\s*=>\s*openCloudyToolkit\(\)/);
    assert.match(mainSrc, /case\s+'cloudy-toolkit':/);
    assert.match(mainSrc, /dlToolkit\s*===\s*'cloudy'/);
  });

  it('meets WCAG 2.2 AA, toast z-index, Dual-Engine badge, and zero-dot/zero-LaTeX invariants', () => {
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

    // Backdrop z-index must stay <= 100 so .cgs-toast (z-index: 160) is never occluded
    const zMatch = modalSrc.match(/\.cloudy-tk-backdrop\s*\{[\s\S]*?z-index:\s*(\d+)/);
    assert.ok(zMatch, '.cloudy-tk-backdrop z-index rule not found');
    assert.ok(Number(zMatch[1]) <= 100, `Expected backdrop z-index <= 100, got ${zMatch[1]}`);

    // Keyboard accessibility and Dual-Engine bridge UI
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /e\.key\s*===\s*'Escape'/);
    assert.match(modalSrc, /data-slot="engine"/);
    assert.match(modalSrc, /escapeHtml\(/);
  });
});
