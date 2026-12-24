// v0.9.0 lag regressions: IGM mount crash, host<->iframe projection echo loop, LOD queue spin, stale "Refining" pill.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createLodQueue,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/progressive_lod.js';

const ROOT = resolve(process.cwd(), '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

describe('v0.9.0 lag regressions', () => {
  test('LOD queue does not re-request a key whose fetch resolved or was cancelled but is not ready', async () => {
    for (const mode of ['resolve', 'cancel'] as const) {
      let calls = 0;
      const timers: Array<() => void> = [];
      const q = createLodQueue({
        par: 2,
        isReady: () => false,
        isPending: () => false,
        fetch: () => {
          calls++;
          return mode === 'resolve' ? Promise.resolve() : Promise.reject(Object.assign(new Error('c'), { cancelled: true }));
        },
        setTimer: (fn: () => void) => timers.push(fn),
      });
      q.setPlan(['a'], ['a']);
      q.wait('a').catch(() => {});
      for (let i = 0; i < 50; i++) await new Promise<void>((r) => setTimeout(r, 0));
      assert.equal(calls, 3, `${mode}: bounded to 3 attempts until the cooldown timer fires`);
      timers.shift()!();
      for (let i = 0; i < 5; i++) await new Promise<void>((r) => setTimeout(r, 0));
      assert.equal(calls, 4, `${mode}: retried after the cooldown`);
    }
  });

  test('every 3D viewer fires projection and depth hooks only on a real change', () => {
    for (const p of ['cgm', 'icm', 'ism', 'igm']) {
      const s = read(`portals/${p}/js/viewer3d.js`);
      assert.ok(s.includes('if (projMode !== prevMode) viewer?.hooks?.onProjectionChanged'), `${p} setProjectionMode`);
      assert.ok(s.includes('if (fovChanged) viewer?.hooks?.onProjectionChanged'), `${p} setFov`);
      assert.ok(s.includes('if (depthBounds[0] !== prevBounds[0]'), `${p} setDepthBounds`);
    }
  });

  test('every 3D viewer defines what it exports as setEmissionLine', () => {
    for (const p of ['cgm', 'icm', 'ism', 'igm']) {
      const s = read(`portals/${p}/js/viewer3d.js`);
      const m = s.match(/\bsetEmissionLine(?:: (\w+))?,/);
      assert.ok(m, `${p} exports setEmissionLine`);
      const fn = m![1] || 'setEmissionLine';
      assert.ok(new RegExp(`function ${fn}\\(`).test(s), `${p}: function ${fn} is defined`);
    }
  });

  test('the host hides the old Refining pill when the stage reloads', () => {
    const s = read('ui/src/components/Viewport3D.ts');
    assert.ok(/if \(this\.lodHudEl\) this\.lodHudEl\.hidden = true;\n\s+this\.navigateFrame\(url\.toString\(\)\);/.test(s));
  });
});
