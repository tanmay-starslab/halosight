import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { PPXF_PRESETS } from '../PpxfToolkitModal';

const uiSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('PpxfToolkitModal presets, accessibility, and Dual-Engine invariants', () => {
  it('defines all four canonical galaxy presets with physically bounded kinematics', () => {
    const ids = PPXF_PRESETS.map((p) => p.id);
    assert.deepEqual(ids, [
      'star_forming_spiral',
      'early_type_elliptical',
      'seyfert_agn',
      'post_starburst_ea',
    ]);

    for (const preset of PPXF_PRESETS) {
      assert.ok(preset.label.length > 0);
      assert.ok(Number.isFinite(preset.v_kms) && Math.abs(preset.v_kms) <= 600);
      assert.ok(Number.isFinite(preset.sigma_kms) && preset.sigma_kms >= 30 && preset.sigma_kms <= 450);
      assert.ok(Number.isFinite(preset.h3) && Math.abs(preset.h3) <= 0.25);
      assert.ok(Number.isFinite(preset.h4) && Math.abs(preset.h4) <= 0.25);
      assert.ok(!preset.label.includes('\u00b7') && !preset.label.includes('\u2022'));
    }
  });

  it('enforces WCAG 2.2 AA semantics, zero dot separators, and zero raw LaTeX in canvas fillText', () => {
    const src = uiSrc('components/PpxfToolkitModal.ts');
    assert.ok(!src.includes('\u00b7'), 'Must not contain middle dot U+00B7');
    assert.ok(!src.includes('\u2022'), 'Must not contain bullet U+2022');
    assert.match(src, /setAttribute\('role',\s*'dialog'\)/);
    assert.match(src, /setAttribute\('aria-modal',\s*'true'\)/);
    assert.match(src, /role="tablist"/);
    assert.match(src, /handleRovingTablistKeydown/);
    assert.match(src, /syncRovingTablistState/);
    assert.match(src, /:focus-visible/);
    assert.doesNotMatch(src, /fillText\(\s*['"`][^'"`\n]*\$(?!\{)[^$\n]+\$/);
  });

  it('wires Dual-Engine API endpoints, pop-out registry parity, and AbortController stale-response guard', () => {
    const modalSrc = uiSrc('components/PpxfToolkitModal.ts');
    const hubSrc = uiSrc('components/LabsHubModal.ts');
    const mainSrc = uiSrc('main.ts');
    const registrySrc = uiSrc('lib/toolkitRegistry.ts');

    assert.match(modalSrc, /\/api\/toolkits\/ppxf\/run/);
    assert.match(modalSrc, /\/api\/toolkits\/ppxf\/status/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /fitRequestGen/);
    assert.match(modalSrc, /cancelInFlightFit\(\)/);
    assert.match(hubSrc, /id:\s*'ppxf-toolkit'/);
    assert.match(hubSrc, /actionKey:\s*'onOpenPpxfToolkit'/);
    assert.match(mainSrc, /createLazyModal\(\s*'ppxfToolkit'/);
    assert.match(mainSrc, /activateToolkitPopout\(/);
    assert.doesNotMatch(mainSrc, /const dlToolkit\s*=/);
    assert.match(registrySrc, /id:\s*'ppxf'[\s\S]*?deepLinkLabId:\s*'ppxf'/);
  });
});
