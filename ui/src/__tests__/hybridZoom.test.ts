// Source-level on purpose: the shader grep checks GLSL text, and the planner tests above it are already pure-function tests; no covering test for shader compilation (e2e_smoke_qa.py boots the main app only and never loads a portal; e2e_hud_layout.py loads the standalone 3D page but measures layout, not shader build).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  planDetail,
  needsRebuild,
  nativeCellKpc,
  hostedVoxelKpc,
  bricksFromMeta,
  makeLru,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/hybrid_zoom.js';

const LEVELS = [
  { half: 400, n: 256 },
  { half: 100, n: 256 },
  { half: 25, n: 256 },
  { half: 6.25, n: 256 },
  { half: 1.5, n: 256 },
];
// one fine-celled satellite far off centre, one coarse CGM brick, one fine brick at the centre
const BRICKS = [
  { min: [90, 88, 70], max: [100, 98, 80], r10: 0.1 },
  { min: [-200, -200, -200], max: [200, 200, 200], r10: 2.5 },
  { min: [-3, -3, -3], max: [3, 3, 3], r10: 0.05 },
];

describe('hybrid zoom region planning', () => {
  test('an off-centre satellite zoom triggers a native brick finer than L0', () => {
    const p = planDetail({ target: [94.8, 93.1, 74.7], hv: 4, pxKpc: 8 / 800, levels: LEVELS, bricks: BRICKS });
    assert.ok(p, 'expected a plan');
    assert.equal(p.half, 5);
    assert.equal(p.dxHost, 3.125);
    assert.equal(p.dxNat, 0.1);
    assert.equal(p.n, 128);
    assert.ok((2 * p.half) / p.n < p.dxHost / 1.5);
  });

  test('the halo centre never triggers (L3/L4 are already finer than native)', () => {
    assert.equal(planDetail({ target: [0, 0, 0], hv: 1, pxKpc: 0.002, levels: LEVELS, bricks: BRICKS }), null);
  });

  test('a wide view does not trigger: the hosted voxel is sub-pixel', () => {
    assert.equal(planDetail({ target: [94.8, 93.1, 74.7], hv: 40, pxKpc: 80 / 800 * 50, levels: LEVELS, bricks: BRICKS }), null);
  });

  test('hysteresis follows clipmap.rs (pan 30 %, zoom 1.8x)', () => {
    const cur = { center: [0, 0, 0], half: 10 };
    assert.equal(needsRebuild(null, cur), true);
    assert.equal(needsRebuild(cur, { center: [2.9, 0, 0], half: 10 }), false);
    assert.equal(needsRebuild(cur, { center: [3.1, 0, 0], half: 10 }), true);
    assert.equal(needsRebuild(cur, { center: [0, 0, 0], half: 17 }), false);
    assert.equal(needsRebuild(cur, { center: [0, 0, 0], half: 19 }), true);
    assert.equal(needsRebuild(cur, { center: [0, 0, 0], half: 5 }), true);
  });

  test('helpers: native cell size, hosted voxel, meta parsing, LRU', () => {
    assert.equal(nativeCellKpc(BRICKS, [95, 93, 75], 1), 0.1);
    assert.equal(nativeCellKpc(BRICKS, [500, 500, 500], 1), Infinity);
    assert.equal(hostedVoxelKpc(LEVELS, [50, 0, 0], 10), 0.78125);
    const b = bricksFromMeta({ brick_boxes: [[0, 1, 2, 3, 4, 5]], brick_r10_kpc: [0.3] });
    assert.deepEqual(b, [{ min: [0, 1, 2], max: [3, 4, 5], r10: 0.3 }]);
    const lru = makeLru(2);
    lru.set('a', 1); lru.set('b', 2); lru.get('a'); lru.set('c', 3);
    assert.equal(lru.get('b'), undefined);
    assert.equal(lru.get('a'), 1);
    assert.equal(lru.size, 2);
  });

  test('viewer3d keeps the detail patch a no-op when uDetHave = 0 (single sub-segment, unchanged step)', () => {
    const src = readFileSync(resolve(process.cwd(), '../portals/cgm/js/viewer3d.js'), 'utf8');
    assert.match(src, /if \(sub > 0 && !detSeg\) break;/);
    assert.match(src, /int n = detSeg \? max\(1, int\(ceil\(tl \/ dts\)\)\) : nS; float h = detSeg \? tl \/ float\(n\) : hS;/);
    assert.match(src, /uDetHave > 0\.0 && !velMode \? slab\(o - uDetC, d, uDetH\) : vec2\(1\.0, 0\.0\)/);
  });
});
