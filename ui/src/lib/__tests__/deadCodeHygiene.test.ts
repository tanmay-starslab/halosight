import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { sampleRgb, type RgbStop } from '../../utils/colorScale';
import { escapeHtml } from '../../utils/mathFormat';

const UI_ROOT = process.cwd();

describe('dead-code & shared-utility hygiene', () => {
  it('removes unused three/@types/three deps and orphaned handsFree/TooltipManager shims', () => {
    const pkg = JSON.parse(readFileSync(resolve(UI_ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    assert.equal(pkg.dependencies?.three, undefined, 'three must not be a UI runtime dependency');
    assert.equal(
      pkg.devDependencies?.['@types/three'],
      undefined,
      '@types/three must not be a UI devDependency',
    );
    assert.equal(
      existsSync(resolve(UI_ROOT, 'src/engine/handsFree.ts')),
      false,
      'orphaned handsFree.ts must stay deleted',
    );
    assert.equal(
      existsSync(resolve(UI_ROOT, 'src/components/TooltipManager.ts')),
      false,
      'legacy TooltipManager.ts re-export shim must stay deleted',
    );
  });

  it('sampleRgb interpolates stops and clamps out-of-range / non-finite inputs', () => {
    const stops: readonly RgbStop[] = [
      [0, 10, 20],
      [100, 110, 120],
      [200, 210, 220],
    ];
    assert.deepEqual(sampleRgb(stops, 0), [0, 10, 20]);
    assert.deepEqual(sampleRgb(stops, 0.5), [100, 110, 120]);
    assert.deepEqual(sampleRgb(stops, 1), [200, 210, 220]);
    assert.deepEqual(sampleRgb(stops, 0.25), [50, 60, 70]);
    assert.deepEqual(sampleRgb(stops, -5), [0, 10, 20]);
    assert.deepEqual(sampleRgb(stops, 5), [200, 210, 220]);
    assert.deepEqual(sampleRgb(stops, Number.NaN), [0, 10, 20]);
  });

  it('canonical escapeHtml escapes all HTML special characters', () => {
    assert.equal(
      escapeHtml(`<script a="1" b='2'>&</script>`),
      '&lt;script a=&quot;1&quot; b=&#39;2&#39;&gt;&amp;&lt;/script&gt;',
    );
  });
});
