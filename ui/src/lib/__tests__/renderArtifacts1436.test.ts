import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error -- plain JS portal module without type declarations
import { FRAG as SHARED_FRAG } from '../../../../portals/shared/js/raymarch.js';
// @ts-expect-error -- plain JS portal module without type declarations
import { FRAG as LEARN_FRAG } from '../../../../portals/learn/shared/js/raymarch.js';

// #1436 regression guards. CI has no WebGL, so each artifact is checked twice: the GLSL that removes it must be in every
// portal copy, and a CPU transcription of that GLSL must pass the pixel statistic the artifact fails (a radial luma
// profile without a dip; an edge-on transmission profile with one dust minimum).

const REPO_ROOT = resolve(process.cwd(), '..');
const read = (p: string) => readFileSync(resolve(REPO_ROOT, p), 'utf8');
const FRAGS: Record<string, string> = { shared: SHARED_FRAG, learn: LEARN_FRAG };

type V3 = [number, number, number];
const Y: V3 = [0.299, 0.587, 0.114];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mix3 = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const screen = (a: V3, b: V3): V3 => [1 - (1 - a[0]) * (1 - b[0]), 1 - (1 - a[1]) * (1 - b[1]), 1 - (1 - a[2]) * (1 - b[2])];
const smoothstep = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

/* The uCompMode 1 dark-background composite of raymarch.js main(), with (lift) or without the #1436 luma lift */
function composite(gas: V3, star: V3, bg: V3, gm: number, gasW: number, occAmp: number, occRange: [number, number], lift: boolean): V3 {
  const sm = Math.max(...star), occ = occAmp * smoothstep(occRange[0], occRange[1], sm);
  const g = mix3(bg, gas, gm * gasW * (1 - occ));
  let c = screen(g, star);
  if (lift && dot(bg, Y) <= 0.5) {
    const ungated: V3 = [0, 1, 2].map((i) => bg[i] + (g[i] - bg[i]) / Math.max(1 - occ, 1e-3)) as V3;
    const c0 = screen(ungated, star), l = dot(c, Y), l0 = dot(c0, Y);
    if (l0 > l && l > 1e-6) { const k = Math.min(l0 / l, 1 / Math.max(...c)); c = c.map((x) => x * k) as V3; }
  }
  return c;
}

/* A stellar body (exponential, yellow) over a gas layer of constant colour: the radial luma profile of the composite */
function radialProfile(gas: V3, lift: boolean): number[] {
  const bg: V3 = [5 / 255, 7 / 255, 11 / 255], hue: V3 = [1.0, 0.78, 0.45], out: number[] = [];
  for (let r = 0; r <= 400; r++) { const s = 0.9 * Math.exp(-r / 60); out.push(dot(composite(gas, [hue[0] * s, hue[1] * s, hue[2] * s], bg, 0.85, 1.0, 0.9, [0.08, 0.25], lift), Y)); }
  return out;
}
/* deepest rise of luma outward (a dark shell inside a brighter rim), 0 for a monotonic profile */
const worstDip = (p: number[]) => { let best = 0, minSoFar = Infinity; for (const v of p) { minSoFar = Math.min(minSoFar, v); best = Math.max(best, v - minSoFar); } return best; };

for (const [name, frag] of Object.entries(FRAGS)) test(`${name} raymarch.js lifts the occluded composite to the plain-screen luma (#1436)`, () => {
  const i = frag.indexOf('if (uCompMode == 1) {'), j = frag.indexOf('} else {', i);
  assert.ok(i > 0 && j > i, 'uCompMode 1 branch present');
  const branch = frag.slice(i, j);
  assert.ok(branch.includes('#1436'), 'luma lift block sits inside the uCompMode 1 branch');
  assert.ok(branch.indexOf('fragColor = vec4(') < branch.indexOf('#1436'), 'the lift runs after the composite is written');
  assert.ok(branch.includes('(g - uBg) / max(1.0 - occ, 1e-3)'), 'un-occluded gas recovered from g');
  assert.ok(branch.includes('if (l0 > l && l > 1e-6) fragColor.rgb *= min(l0 / l, 1.0 / max(fragColor.r, max(fragColor.g, fragColor.b)));'));
});

test('the stellar occlusion composite shows a dark shell without the lift and none with it (radial luma statistic)', () => {
  const gases: V3[] = [[0.55, 0.2, 0.5], [0.3, 0.1, 0.45], [0.2, 0.55, 0.6], [0.8, 0.8, 0.75], [0.05, 0.05, 0.1]];
  let sawShell = false;
  for (const gas of gases) {
    const before = worstDip(radialProfile(gas, false)), after = worstDip(radialProfile(gas, true));
    if (before > 0.02) sawShell = true;
    // below one 8-bit display code; over near-white gas the hue-keeping cap (brightest channel = 1) binds in the core, so a
    // yellow bulge can stay up to ~1 % luma under the white ring around it
    const tol = Math.max(...gas) < 0.7 ? 1 / 255 : 0.012;
    assert.ok(after < tol, `gas ${gas}: lifted profile rises outward by ${after} (unlifted ${before})`);
  }
  assert.ok(sawShell, 'the statistic detects the shell of the un-lifted composite (test is not vacuous)');
});

test('the lift never darkens and keeps every channel within [0, 1]', () => {
  let seed = 1436;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
  const bg: V3 = [5 / 255, 7 / 255, 11 / 255];
  for (let n = 0; n < 20000; n++) {
    const gas: V3 = [rnd(), rnd(), rnd()], star: V3 = [rnd(), rnd(), rnd()], amp = 0.9 * rnd(), gasW = 0.6 + 0.4 * rnd();
    const b = composite(gas, star, bg, 0.85, gasW, amp, [0.08, 0.25], true);
    const plain = screen(mix3(bg, gas, 0.85 * gasW), star);
    assert.ok(Math.max(...b) <= 1 + 1e-9 && Math.min(...b) >= 0);
    // as bright as the plain screen, unless the hue-keeping cap (brightest channel = 1) binds first
    assert.ok(dot(b, Y) >= dot(plain, Y) - 1e-9 || Math.max(...b) >= 1 - 1e-9, `luma ${dot(b, Y)} < ${dot(plain, Y)}`);
  }
});

/* dustDiskKv of the viewers: a level whose star cube carries no dust codes is the a = 255 sentinel (kvRaw < 0) */
function kvAt(z: number, level: 'sentinel' | 'deposited', dustObj: number): number {
  const analytic = Math.exp(-0.5 * (z / 0.12) ** 2) * 1.5;                // the analytic disk at the disk-frame midplane
  const deposited = Math.exp(-0.5 * ((z - 1.2) / 0.15) ** 2) * 1.5;       // the real (tilted / offset) dust of a finer level
  const kvRaw = level === 'sentinel' ? -1 : deposited;
  if (kvRaw >= 0) return kvRaw;
  if (dustObj === 1) return 0;
  return analytic;
}
/* edge-on: rays at height z cross the coarse level (sentinel) outside the fine box and the fine level (deposited) inside */
function transmissionProfile(dustObj: number): number[] {
  const out: number[] = [];
  for (let k = -300; k <= 300; k++) { const z = k * 0.01; out.push(Math.exp(-(kvAt(z, 'sentinel', dustObj) + kvAt(z, 'deposited', dustObj)) * 2.0)); }
  return out;
}
const minima = (p: number[]) => { let m = 0; for (let i = 1; i < p.length - 1; i++) if (p[i] < p[i - 1] && p[i] <= p[i + 1] && p[i] < 0.95) m++; return m; };

test('edge-on dust: one sheet once the object carries deposited dust, two with the per-level sentinel (#1436)', () => {
  assert.equal(minima(transmissionProfile(0)), 2, 'per-level sentinel mixes the analytic sheet with the deposited one');
  assert.equal(minima(transmissionProfile(1)), 1, 'object-level decision leaves only the deposited dust');
});

for (const p of ['cgm', 'icm', 'igm', 'ism']) test(`${p} viewer3d.js decides the dust sentinel per object, not per level (#1436)`, () => {
  const s = read(`portals/${p}/js/viewer3d.js`);
  assert.ok(s.includes('RM.uniforms.uDustObj = {value: String(manifest?.generator?.stars || "").startsWith("cgs-core.stars_gri") ? 1 : 0};'));
  assert.ok(/uniform vec3 uDustVec; uniform int uDustObj; in vec3 vPos;/.test(s), 'uDustObj declared in the shader patch');
  assert.ok(s.includes('  if (kvRaw >= 0.0) return kvRaw;\n  if (uDustObj == 1) return 0.0;\n'), 'dustDiskKv draws no analytic disk once dust is deposited');
  assert.ok(s.includes('if (d[i] > 0 && d[i] < 255) { hasDust = true; break; }\n      if (hasDust) U.uDustObj.value = 1;\n'), 'any dust-bearing level flips the object flag');
  // the shader patch target must still exist in the raymarch source, or the uniform is never declared
  assert.ok(SHARED_FRAG.includes('in vec3 vPos;'));
});

// v0.9.2 regression: the luma lift made every stellar body paler and washed the gas colour out, and the owner saw the
// stars and dust as wrong. The lift stays available but off by default, so the composite is the v0.8.2 one.
for (const [name, frag] of Object.entries(FRAGS)) test(`${name} raymarch.js luma lift is gated by uLumaLift, default 0 (v0.8.2 composite)`, () => {
  assert.ok(/uniform float [^;]*\buLumaLift\b/.test(frag), 'uLumaLift declared');
  assert.ok(frag.includes('if (uLumaLift > 0.5 && starOn && dot(uBg,'), 'lift runs only when uLumaLift is set');
  const src = read(name === 'shared' ? 'portals/shared/js/raymarch.js' : 'portals/learn/shared/js/raymarch.js');
  assert.ok(/uLumaLift: u\(0\)/.test(src), 'material default is 0');
});

test('with the lift off the composite is the plain occluded screen, as in v0.8.2 (dust still dims gas under stars)', () => {
  const bg: V3 = [5 / 255, 7 / 255, 11 / 255], gas: V3 = [0.55, 0.2, 0.5], star: V3 = [0.5, 0.39, 0.22];
  const off = dot(composite(gas, star, bg, 0.85, 1.0, 0.9, [0.08, 0.25], false), Y);
  const on = dot(composite(gas, star, bg, 0.85, 1.0, 0.9, [0.08, 0.25], true), Y);
  assert.ok(on > off + 0.02, `lift brightens (${off} -> ${on}); default must not apply it`);
});
