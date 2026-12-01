import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { GALFIT_PRESETS, stretchValue } from '../GalfitToolkitModal';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById } from '../../lib/toolkitRegistry';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('GALFIT / statmorph 2D Morphology Studio UI', () => {
  it('defines unique built-in morphology benchmark presets', () => {
    assert.ok(GALFIT_PRESETS.length >= 5);
    const ids = new Set(GALFIT_PRESETS.map((p) => p.id));
    assert.equal(ids.size, GALFIT_PRESETS.length);
    assert.ok(ids.has('exp_disk_n1'));
    assert.ok(ids.has('devaucouleurs_n4'));
    assert.ok(ids.has('bulge_disk_spiral'));
    assert.ok(ids.has('merger_asymmetric'));
  });

  it('stretchValue is monotonic, bounded in [0, 1], and NaN/Inf-safe across modes', () => {
    const modes: Array<'asinh' | 'log' | 'linear'> = ['asinh', 'log', 'linear'];
    for (const mode of modes) {
      assert.equal(stretchValue(0, 0, 100, mode), 0);
      assert.ok(Math.abs(stretchValue(100, 0, 100, mode) - 1) < 1e-12);
      assert.equal(stretchValue(-50, 0, 100, mode), 0);
      assert.ok(Math.abs(stretchValue(500, 0, 100, mode) - 1) < 1e-12);
      assert.equal(stretchValue(Number.NaN, 0, 100, mode), 0);
      assert.equal(stretchValue(Number.POSITIVE_INFINITY, 0, 100, mode), 0);

      let prev = -1;
      for (let v = 0; v <= 100; v += 10) {
        const s = stretchValue(v, 0, 100, mode);
        assert.ok(s >= prev && s >= 0 && s <= 1, `${mode} stretch not monotonic at ${v}`);
        prev = s;
      }
    }
  });

  it('registers in LabsHubModal, toolkitRegistry, and main.ts without clashing ?toolkit= routing', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'galfit-toolkit');
    assert.ok(entry, 'galfit-toolkit missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenGalfitToolkit');

    const toolkitSpec = getToolkitById('galfit');
    assert.ok(toolkitSpec, 'galfit missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'galfit');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'galfitToolkit'/);
    assert.match(mainSrc, /case 'galfit':/);
    assert.match(mainSrc, /activateToolkitPopout\(/);
    assert.ok(
      !mainSrc.includes("dlToolkit === 'galfit'"),
      'main.ts must not duplicate ?toolkit=galfit routing on top of activateToolkitPopout',
    );
    assert.match(mainSrc, /onOpenGalfitToolkit:/);
  });

  it('enforces WCAG 2.2 AA semantics, AbortController request cancellation, Dual-Engine endpoints, and zero dot separators', () => {
    const modalSrc = src('components/GalfitToolkitModal.ts');
    assert.ok(!modalSrc.includes('\u00b7'), 'Middle dot U+00B7 forbidden in UI');
    assert.ok(!modalSrc.includes('\u2022'), 'Bullet U+2022 forbidden in UI');
    assert.match(modalSrc, /role="tablist"/);
    assert.match(modalSrc, /role="tab"/);
    assert.match(modalSrc, /aria-selected="/);
    assert.match(modalSrc, /aria-modal', 'true'/);
    assert.match(modalSrc, /:focus-visible/);
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /fitRequestGen/);
    assert.match(modalSrc, /\/api\/toolkits\/galfit\/run/);
    assert.match(modalSrc, /\/api\/toolkits\/galfit\/status/);
  });
});
