import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error -- plain JS portal modules without type declarations
import * as cgm from '../../../../portals/cgm/js/raymarch.js';
// @ts-expect-error -- plain JS portal modules without type declarations
import * as icm from '../../../../portals/icm/js/raymarch.js';
// @ts-expect-error -- plain JS portal modules without type declarations
import * as igm from '../../../../portals/igm/js/raymarch.js';
// @ts-expect-error -- plain JS portal modules without type declarations
import * as ism from '../../../../portals/ism/js/raymarch.js';
// @ts-expect-error -- plain JS portal modules without type declarations
import * as learn from '../../../../portals/learn/shared/js/raymarch.js';

const PORTALS = '../portals';
const read = (rel: string) => readFileSync(resolve(process.cwd(), PORTALS, rel), 'utf8');
const MODS: Record<string, { FRAG: string; FRAG_STORY?: string }> = { cgm, icm, igm, ism, learn };
const VIEWER_PORTALS = ['cgm', 'icm', 'igm', 'ism'];
const HALF: Record<string, number> = { L0: 400, L1: 100, L2: 25, L3: 6.25, L4: 1.5625 };

test('lodWindow: volume mode slides all three slots, a column keeps L0 / S0 in slot 0', () => {
  assert.deepEqual(cgm.lodWindow(0, false), ['L0', 'L1', 'L2']);
  assert.deepEqual(cgm.lodWindow(1, false), ['L1', 'L2', 'L3']);
  assert.deepEqual(cgm.lodWindow(2, false), ['L2', 'L3', 'L4']);
  assert.deepEqual(cgm.lodWindow(0, true), ['L0', 'L1', 'L2']);
  assert.deepEqual(cgm.lodWindow(1, true), ['L0', 'L2', 'L3']);
  assert.deepEqual(cgm.lodWindow(2, true), ['L0', 'L3', 'L4']);
  assert.deepEqual(cgm.lodWindow(2, true, 'S'), ['S0', 'S3', 'S4']);
  for (const column of [false, true]) {
    for (const w of [0, 1, 2]) {
      const h = cgm.lodWindow(w, column).map((L: string) => HALF[L]);
      assert.ok(h[0] > h[1] && h[1] > h[2], `slots must stay nested (uHalf.x > y > z) at window ${w}`);
    }
  }
});

test('lodWindow: the ortho chord of a column (slab of uHalf.x) does not change with the LOD window', () => {
  // the shader cuts every ray to slab(o, d, uHalf.x): a central ortho ray through a constant cube integrates 2 uHalf.x
  const n = 0.01, kpc = 3.0857e21, col = (w: number) => Math.log10(n * 2 * HALF[cgm.lodWindow(w, true)[0]] * kpc);
  assert.ok(Math.abs(col(0) - 22.39) < 0.01);
  assert.equal(col(1), col(0));
  assert.equal(col(2), col(0));
});

test('strictPatch throws on a missing target instead of silently dropping the patch', () => {
  assert.equal(cgm.strictPatch('a b c').replace('b', 'B').replace('c', 'C').src, 'a B C');
  assert.throws(() => cgm.strictPatch('a b c').replace('b', 'B').replace('zz', 'Z'), /patch target missing: zz/);
});

/* every RM.material.fragmentShader patch chain of the four viewers, evaluated in order against its portal's FRAG */
function patchedShader(portal: string): { src: string; chains: number } {
  const viewer = read(`${portal}/js/viewer3d.js`);
  const re = /RM\.material\.fragmentShader = (strictPatch\([\s\S]*?\)\.src);/g;
  let fs = MODS[portal].FRAG, chains = 0, m: RegExpExecArray | null;
  while ((m = re.exec(viewer))) {
    chains++;
    const RM = { material: { fragmentShader: fs } };
    const mustHave = (t: string) => { if (!RM.material.fragmentShader.includes(t)) throw new Error(`mustHave ${t}`); return t; };
    fs = new Function('strictPatch', 'applyEmissionMode', 'mustHave', 'RM', 'boxScale', `return ${m[1]}`)(
      cgm.strictPatch, cgm.applyEmissionMode, mustHave, RM, 1);
  }
  return { src: fs, chains };
}

for (const portal of VIEWER_PORTALS) {
  test(`${portal} viewer: every fragment-shader patch is strict and lands on the current FRAG`, () => {
    const viewer = read(`${portal}/js/viewer3d.js`);
    const assigns = (viewer.match(/RM\.material\.fragmentShader = /g) || []).length;
    const { src, chains } = patchedShader(portal);
    assert.ok(chains >= 1);
    assert.equal(chains, assigns, 'every RM.material.fragmentShader assignment must go through strictPatch(...).src');
    assert.ok(src.includes('uniform float uDust'), 'dust uniforms declared');
    assert.ok(src.includes('float decDust('), 'dust decoder inserted');
  });

  test(`${portal} viewer: bindAll keeps the column line of sight on the L0 box at every LOD window`, () => {
    const viewer = read(`${portal}/js/viewer3d.js`);
    assert.ok(viewer.includes('lodWindow(winIdx, mode !== "volume")'));
    assert.equal(/\["L0", "L1", "L2", "L3", "L4"\]\.slice\(winIdx/.test(viewer), false, 'no window slice that drops L0 in a column');
    assert.ok(viewer.includes('U.uMask0.value = gWin[0] === "L0"'), 'r_mask sphere stays on while slot 0 holds L0');
    // slot 1 of a column window is the inner box: slide only once the whole frame fits in it, or its edge drops to L0
    const win = viewer.slice(viewer.indexOf('function calcWinIdx'), viewer.indexOf('const isBound'));
    assert.ok(win.includes('mode !== "volume"') && win.includes('hVis() * Math.hypot(1, perspCam.aspect || 1) + controls.target.length()'),
      'column window gated on the frame half-diagonal and target offset');
    assert.ok(viewer.includes('mode !== "volume" && calcWinIdx() > 0 && !keys.includes(keyOf("stars", "", "S0"))'), 'S0 requested for a slid column');
  });
}

test('ISM viewer: the dead footprint replace (already in raymarch.js) is gone', () => {
  assert.equal(read('ism/js/viewer3d.js').includes('max(length(pm - o), 1e-4 * uHalf.x)'), false);
});

for (const [name, mod] of Object.entries(MODS)) {
  for (const [variant, src] of [['FRAG', mod.FRAG], ['FRAG_STORY', mod.FRAG_STORY]] as const) {
    if (!src) continue;
    test(`${name} ${variant}: shader hardening (limb smoothstep, TF weight clamp, 1e30 cap, zero-length ray)`, () => {
      assert.equal(src.includes('smoothstep(uMask0, 0.75 * uMask0'), false, 'reversed smoothstep edges are undefined in GLSL ES 3.00');
      if (src.includes('bimp')) assert.ok(src.includes('1.0 - smoothstep(0.75 * uMask0, uMask0, bimp)'));
      assert.equal(/exp2\(uGamma \*/.test(src), false, 'TF emissivity weight exp2 must be clamped');
      if (src.includes('uGamma')) assert.ok(src.includes('exp2(clamp(uGamma * (log2(w) - LOG2_10 * uWRef), -40.0, 40.0))'));
      assert.equal(src.includes('vec3 e = C * uVolGain;'), false, 'emissive sum must be capped before the soft knee');
      if (src.includes('C * uVolGain')) assert.ok(src.includes('min(C * uVolGain, vec3(1e30))'));
      assert.equal(src.includes('normalize(vPos - uCamDisk)'), false, 'zero-length camera ray must be guarded');
      assert.ok(src.includes('dlen < 1e-6'));
      if (src.includes('uOrtho == 1')) {
        assert.ok(/uniform float uBoxHalf/.test(src), 'uBoxHalf declared');
        assert.ok(src.includes('o = vPos - d * (4.0 * uBoxHalf)'), 'ortho origin set back from the L0 mesh, not the window box');
        assert.equal(src.includes('4.0 * uHalf.x'), false);
      }
    });
  }
}
