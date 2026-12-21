import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  NELSON16 as TS_NELSON16,
  PRESET_LABELS as TS_PRESET_LABELS,
  THOR as TS_THOR,
} from '../engine/tf';
import { lut as sampleColormapLut } from '../engine/colormaps';
import {
  buildTransferFunction2DLut,
  evaluateWidget2D,
  getTransferFunction2DPreset,
  sampleTransferFunction2DLut,
  sanitizeTransferFunction2DConfig,
  type GaussianWidget2D,
  type TrapezoidWidget2D,
} from '../lib/transferFunction2d';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = (() => {
  let dir = __dirname;
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, 'portals', 'shared', 'js', 'tf.js'))) return dir;
    dir = path.dirname(dir);
  }
  return path.resolve(process.cwd(), '..');
})();

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function assertValidEval(out: number[], label: string): void {
  assert.equal(out.length, 4, `${label}: expected RGBA tuple`);
  for (let c = 0; c < 3; c++) {
    assert.ok(Number.isFinite(out[c]), `${label}: channel ${c} must be finite, got ${out[c]}`);
    assert.ok(out[c] >= 0 && out[c] <= 255, `${label}: channel ${c} out of [0, 255], got ${out[c]}`);
  }
  assert.ok(Number.isFinite(out[3]), `${label}: alpha must be finite, got ${out[3]}`);
  assert.ok(out[3] >= 0 && out[3] <= 1, `${label}: alpha out of [0, 1], got ${out[3]}`);
}

function assertValidTfBytes(bytes: Uint8Array, expectedLen: number, label: string): void {
  assert.equal(bytes.length, expectedLen, `${label}: unexpected LUT byte length`);
  for (let i = 0; i < bytes.length; i++) {
    const v = bytes[i];
    assert.ok(Number.isFinite(v) && Number.isInteger(v) && v >= 0 && v <= 255, `${label}: invalid byte ${v} at ${i}`);
  }
}

test('R5 TF parity: portals/shared/js/tf.js and portals/learn/shared/js/tf.js match exactly; icm uses shared; ui/src/engine/tf.ts matches constants', async () => {
  const sharedSrc = readRepoFile('portals/shared/js/tf.js');
  const learnSrc = readRepoFile('portals/learn/shared/js/tf.js');
  assert.equal(learnSrc, sharedSrc, 'portals/learn/shared/js/tf.js must stay identical to portals/shared/js/tf.js');

  // ICM/IGM/ISM/CGM consolidate onto portals/shared/js/tf.js (no forked copy under portals/icm/js/tf.js)
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'portals/icm/js/tf.js')), false);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'portals/cgm/js/tf.js')), false);
  const icmViewer = readRepoFile('portals/icm/js/viewer3d.js');
  assert.match(icmViewer, /from "\.\/tf\.js(\?v=[^"]+)?"/);

  const shared = await import(pathToFileURL(path.join(REPO_ROOT, 'portals/shared/js/tf.js')).href);
  const learn = await import(pathToFileURL(path.join(REPO_ROOT, 'portals/learn/shared/js/tf.js')).href);

  // TS preset constants in ui/src/engine/tf.ts match JS modules exactly
  assert.deepEqual(TS_PRESET_LABELS, shared.PRESET_LABELS);
  assert.deepEqual(TS_THOR, shared.THOR);
  assert.deepEqual(TS_NELSON16, shared.NELSON16);
  assert.deepEqual(TS_THOR, learn.THOR);
  assert.deepEqual(TS_NELSON16, learn.NELSON16);

  // Behavioral parity across presets, evalTF, buildTF, gradMask, encodeTF/decodeTF, sanitizeTF, histograms
  const ctx = { vmin: -5.5, vmax: 0.5, volWin: [-4.4, 0.4] };
  const cmap = sampleColormapLut('viridis', 256);
  for (const name of shared.PRESETS) {
    const a = shared.preset(name, ctx);
    const b = learn.preset(name, ctx);
    assert.deepEqual(a, b, `preset(${name}) mismatch`);
    const bytesA = shared.buildTF(a, cmap, a.win);
    const bytesB = learn.buildTF(b, cmap, b.win);
    assert.deepEqual(bytesA, bytesB, `buildTF(${name}) mismatch`);
    assert.equal(shared.encodeTF(a, ctx), learn.encodeTF(b, ctx), `encodeTF(${name}) mismatch`);
    assert.deepEqual(shared.decodeTF(`P${name}`, ctx), learn.decodeTF(`P${name}`, ctx), `decodeTF(P${name}) mismatch`);
  }
  assert.equal(shared.gradMask({ g: [0.8, 0.2] }, 0.5), learn.gradMask({ g: [0.8, 0.2] }, 0.5));
  assert.deepEqual(
    shared.evalTF({ twoD: true, win: [-4, 0], bands: [{ c: -2, w: 0, a: 1.5, rgb: [300, -10, 128], g: [0.9, 0.1] }] }, -2, 0.5, cmap),
    learn.evalTF({ twoD: true, win: [-4, 0], bands: [{ c: -2, w: 0, a: 1.5, rgb: [300, -10, 128], g: [0.9, 0.1] }] }, -2, 0.5, cmap),
  );
});

test('R5 TF zero-width & overlapping control points: no div-by-zero, NaN, or Inf', async () => {
  const { evalTF, buildTF, gradMask, posW, wPos, preset, TF_W, TF_H, W_MIN, W_MAX } = await import(
    pathToFileURL(path.join(REPO_ROOT, 'portals/shared/js/tf.js')).href
  );

  // Slider helpers
  assert.equal(posW(Number.NaN), W_MIN);
  assert.equal(posW(Number.NEGATIVE_INFINITY), W_MIN);
  assert.equal(posW(Number.POSITIVE_INFINITY), W_MAX);
  assert.equal(wPos(Number.NaN), Math.log10(W_MIN));
  assert.equal(wPos(0), Math.log10(W_MIN));
  assert.equal(wPos(-2), Math.log10(W_MIN));
  assert.equal(wPos(Number.POSITIVE_INFINITY), Math.log10(W_MAX));

  // Zero-width, unsorted, and NaN gradient masks
  const gmZero = gradMask({ g: [0.5, 0.5] }, 0.5);
  assert.ok(Number.isFinite(gmZero) && gmZero >= 0 && gmZero <= 1);
  assert.equal(gmZero, 0.25);
  assert.equal(gradMask({ g: [0.8, 0.2] }, 0.5), gradMask({ g: [0.2, 0.8] }, 0.5));
  assert.equal(gradMask({ g: [Number.NaN, 0.5] }, 0.5), 1);
  assert.equal(gradMask(null, 0.5), 1);
  for (const g of [Number.NaN, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY, -1, 2]) {
    const gm = gradMask({ g: [0.2, 0.8] }, g);
    assert.ok(Number.isFinite(gm) && gm >= 0 && gm <= 1, `gradMask for g=${g} invalid: ${gm}`);
  }
  // Finite out-of-range g preserves smooth falloff outside [0, 1]
  assert.equal(gradMask({ g: [0.02, 1] }, -0.1), 0);

  // Zero-width ramp + inverted ramp
  const zeroRamp = { twoD: false, win: [0, 10], ramp: { lo: 5, hi: 5, a: 0.8 }, bands: [] };
  assertValidEval(evalTF(zeroRamp, 5, 0, null), 'zeroRamp at lo');
  assertValidEval(evalTF(zeroRamp, 5.01, 0, null), 'zeroRamp above lo');
  assertValidEval(evalTF(zeroRamp, 4.99, 0, null), 'zeroRamp below lo');
  assertValidTfBytes(buildTF(zeroRamp, null, [5, 5]), TF_W * TF_H * 4, 'zeroRamp + zeroWin');

  const invRamp = { twoD: false, win: [0, 10], ramp: { lo: 8, hi: 2, a: 0.8 }, bands: [] };
  const normRamp = { twoD: false, win: [0, 10], ramp: { lo: 2, hi: 8, a: 0.8 }, bands: [] };
  assert.deepEqual(evalTF(invRamp, 5, 0, null), evalTF(normRamp, 5, 0, null));

  // Zero-width, negative-width, and NaN-width bands + zero-width window
  const degBandState = {
    twoD: false,
    win: [5, 5],
    ramp: null,
    bands: [
      { c: 5, w: 0, a: 0.8, rgb: [255, 0, 0] },
      { c: 5, w: -0.2, a: 0.6, rgb: [0, 255, 0] },
      { c: 5, w: Number.NaN, a: 0.4, rgb: [0, 0, 255] },
    ],
  };
  const atCenter = evalTF(degBandState, 5, 0, null);
  assertValidEval(atCenter, 'degenerate bands at center');
  assert.equal(atCenter[3], 1, 'overlapping bands sum >= 1 and clamp to 1');
  assertValidTfBytes(buildTF(degBandState, null, [5, 5]), TF_W * TF_H * 4, 'degBandState zeroWin');

  // Overlapping identical bands mix colors accurately and clamp alpha to 1
  const overlap = {
    twoD: false,
    win: [0, 10],
    ramp: null,
    bands: [
      { c: 5, w: 0.5, a: 0.8, rgb: [255, 0, 0] },
      { c: 5, w: 0.5, a: 0.8, rgb: [0, 0, 255] },
    ],
  };
  const mixed = evalTF(overlap, 5, 0, null);
  assert.ok(Math.abs(mixed[0] - 127.5) < 1e-9);
  assert.equal(mixed[1], 0);
  assert.ok(Math.abs(mixed[2] - 127.5) < 1e-9);
  assert.equal(mixed[3], 1);

  // Degenerate iso & inverted high-T presets
  const degIso = preset('iso', { vmin: 3, vmax: 3, volWin: [3, 3] });
  assert.ok(degIso.bands.every((b: { w: number }) => Number.isFinite(b.w) && b.w >= W_MIN));
  const normIso = preset('iso', { vmin: -4, vmax: 0, volWin: [-4, 0] });
  assert.equal(normIso.bands[0].w, 0.025 * 4);
  const invHiT = preset('thor', { vmin: 8.5, vmax: 6.0 });
  assert.ok(invHiT.win[0] <= invHiT.win[1]);
  const nullCtxPreset = preset('ramp', null);
  assert.deepEqual(nullCtxPreset.win, [0, 1]);
  assertValidTfBytes(buildTF(nullCtxPreset), TF_W * TF_H * 4, 'nullCtxPreset');
});

test('R5 TF LUT bounds, clamping, empty/single/unsorted points, codec, sanitizeTF, histograms, and uniforms', async () => {
  const {
    evalTF,
    buildTF,
    encodeTF,
    decodeTF,
    sanitizeTF,
    histogram,
    histogram2D,
    gradAt,
    tfUniforms,
    preset,
    TF_W,
    TF_H,
  } = await import(pathToFileURL(path.join(REPO_ROOT, 'portals/shared/js/tf.js')).href);

  const expectedLen = TF_W * TF_H * 4;

  // Empty / null states and decodeTF('X', null) -> buildTF without crashing
  assert.deepEqual(evalTF(null, 0), [0, 0, 0, 0]);
  assert.deepEqual(evalTF({}, 0), [0, 0, 0, 0]);
  assertValidTfBytes(buildTF(null), expectedLen, 'buildTF(null)');
  const emptyDec = decodeTF('X', null);
  assert.ok(emptyDec);
  const emptyBytes = buildTF(emptyDec);
  assertValidTfBytes(emptyBytes, expectedLen, 'buildTF(decodeTF(X, null))');
  assert.ok(emptyBytes.every((b: number) => b === 0));

  // Non-finite v returns [0, 0, 0, 0]
  const thor = preset('thor', { vmin: 3.9, vmax: 6.3 });
  for (const v of [Number.NaN, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(evalTF(thor, v, 0.5, null), [0, 0, 0, 0]);
  }

  // Single band & unsorted bands produce identical LUT regardless of order
  const single = { twoD: false, win: [0, 4], ramp: null, bands: [{ c: 2, w: 0.3, a: 0.7, rgb: [10, 120, 240] }] };
  assertValidTfBytes(buildTF(single), expectedLen, 'single band');
  const b1 = { c: 1, w: 0.2, a: 0.5, rgb: [255, 50, 0] };
  const b2 = { c: 2, w: 0.2, a: 0.4, rgb: [0, 200, 100] };
  const b3 = { c: 3, w: 0.2, a: 0.6, rgb: [40, 80, 255] };
  assert.deepEqual(
    buildTF({ twoD: false, win: [0, 4], ramp: null, bands: [b3, b1, b2] }),
    buildTF({ twoD: false, win: [0, 4], ramp: null, bands: [b1, b2, b3] }),
  );

  // Inverted win in buildTF matches sorted win; huge win avoids Infinity overflow
  assert.deepEqual(buildTF(single, null, [4, 0]), buildTF(single, null, [0, 4]));
  assertValidTfBytes(buildTF({ twoD: false, win: [-1e308, 1e308], ramp: { lo: -1e308, hi: 1e308, a: 0.5 }, bands: [{ c: 0, w: 1e307, a: 0.5, rgb: [100, 150, 200] }] }), expectedLen, 'huge win');

  // Out-of-range / NaN / Infinity opacity, RGB, null entries, short LUT
  const wildState = {
    twoD: true,
    win: [0, 10],
    ramp: { lo: 1, hi: 9, a: Number.POSITIVE_INFINITY, g: [0.2, 0.8] },
    bands: [
      null,
      { c: Number.NaN, w: 0.5, a: 0.9, rgb: [255, 0, 0] },
      { c: 3, w: 0.4, a: -0.7, rgb: [-50, 400, Number.NaN] },
      { c: 5, w: 0.4, a: Number.POSITIVE_INFINITY, rgb: [Number.NEGATIVE_INFINITY, 128, Number.POSITIVE_INFINITY] },
      { c: 7, w: 0.4, a: Number.NaN, rgb: [10] },
    ],
  };
  for (const v of [0, 1, 3, 5, 7, 10]) {
    assertValidEval(evalTF(wildState, v, 0.5, new Uint8Array([10, 20])), `wildState v=${v}`);
  }
  assertValidTfBytes(buildTF(wildState, new Uint8Array([10, 20])), expectedLen, 'wildState short LUT');

  // encodeTF never emits NaN hex tokens and skips null bands / null state
  assert.equal(encodeTF(null), 'X');
  const encWild = encodeTF({
    twoD: false,
    win: [0, 1],
    ramp: null,
    bands: [null, { c: 0.5, w: 0.1, a: 0.5, rgb: [Number.NaN, -20, 999] }, { c: 0.8, w: 0.1, a: 0.5, rgb: [10, 20] }],
  });
  assert.doesNotMatch(encWild, /NaN|Infinity/i);
  assert.ok(decodeTF(encWild, { vmin: 0, vmax: 1 }), `encoded wild TF must decode cleanly: ${encWild}`);

  // sanitizeTF drops non-object band entries instead of inventing phantom midpoint bands
  const cleaned = sanitizeTF({ bands: [null, undefined, { c: -2, w: 0, a: 2.0, rgb: [300, -5, 100] }] }, { vmin: -6, vmax: 0 });
  assert.equal(cleaned.bands.length, 1);
  assert.deepEqual(cleaned.bands[0].rgb, [255, 0, 100]);
  assert.equal(cleaned.bands[0].a, 1);

  // 1D presets have identical rows; 2D clouds preset differs across gradient rows
  const clouds = preset('clouds', { vmin: -5, vmax: 0, volWin: [-4, -1] });
  const cloudsBytes = buildTF(clouds);
  assertValidTfBytes(cloudsBytes, expectedLen, 'clouds 2D');
  const row0 = cloudsBytes.subarray(0, TF_W * 4);
  const rowLast = cloudsBytes.subarray((TF_H - 1) * TF_W * 4, TF_H * TF_W * 4);
  assert.notDeepEqual(row0, rowLast, '2D clouds preset must vary with gradient magnitude');

  const thorBytes = buildTF(thor);
  assertValidTfBytes(thorBytes, expectedLen, 'thor 1D');
  assert.deepEqual(thorBytes.subarray(0, TF_W * 4), thorBytes.subarray((TF_H - 1) * TF_W * 4));

  // histogram / gradAt / histogram2D guard stride <= 0, NaN, empty cube
  const cube = new Uint8Array(64).fill(100);
  const hBad = histogram(cube, -4, 0, [-4, 0], 0, 0);
  assert.equal(hBad.counts.length, 1);
  assert.ok(hBad.counts.every((x: number) => Number.isFinite(x)));
  const hNan = histogram(cube, Number.NaN, 0, [Number.NaN, 0], 16, -2);
  assert.ok(hNan.counts.every((x: number) => x === 0));
  assert.equal(gradAt(cube, 4, Number.NaN, 0, 1, 1, 1), -1);
  assert.equal(gradAt(null, 4, -4, 0, 1, 1, 1), -1);
  const h2Bad = histogram2D(cube, 4, -4, 0, [Number.NaN, Number.NaN], Number.NaN, 0, 0, -1);
  assert.equal(h2Bad.counts.length, 1);
  assert.ok(h2Bad.counts.every((x: number) => Number.isFinite(x)));
  assert.ok(Number.isFinite(h2Bad.p99));

  // tfUniforms handles null / NaN / negative gmax safely
  const uNull = tfUniforms(null, { vmin: -4, vmax: 0 });
  assert.equal(uNull.uGradMax, 0.5);
  assert.equal(uNull.uShade, 0);
  const uBad = tfUniforms({ emis: 'nH', gamma: Number.NaN, gmax: -1, shade: Number.NaN });
  assert.equal(uBad.uGamma, 0);
  assert.equal(uBad.uGradMax, 0.5);
  assert.equal(uBad.uShade, 0);
});

test('R5 2D TF helper edge cases: empty widgets, zero-width trapezoid, overlapping widgets, and non-finite inputs', () => {
  // Empty widget array with zero and non-zero floor
  const emptyCfg = sanitizeTransferFunction2DConfig({
    baseOpacityFloor: 0,
    widgets: [],
  });
  const emptyLut = buildTransferFunction2DLut(emptyCfg, { valueBins: 32, gradientBins: 16 });
  assertValidTfBytes(emptyLut.rgba, 32 * 16 * 4, 'empty 2D TF');
  assert.equal(emptyLut.stats.maxAlpha, 0);
  assert.ok(Number.isFinite(emptyLut.stats.boundaryContrastRatio));

  // Single zero-width trapezoid widget with topWidthScale > 1
  const zeroTrap: TrapezoidWidget2D = {
    id: 'zero-trap',
    label: 'Zero Trapezoid',
    kind: 'trapezoid',
    enabled: true,
    valueMin: 0.5,
    valueLow: 0.5,
    valueHigh: 0.5,
    valueMax: 0.5,
    gradientMin: 0.5,
    gradientLow: 0.5,
    gradientHigh: 0.5,
    gradientMax: 0.5,
    topWidthScale: 2.0,
    colorLow: [0.2, 0.6, 0.9],
    colorHigh: [1.0, 0.8, 0.2],
    opacity: 0.9,
    gradientPower: 1.5,
  };
  const evZero = evaluateWidget2D(zeroTrap, 0.5, 0.5);
  for (const ch of [evZero.r, evZero.g, evZero.b, evZero.a]) {
    assert.ok(Number.isFinite(ch) && ch >= 0 && ch <= 1);
  }
  const zeroTrapLut = buildTransferFunction2DLut(
    sanitizeTransferFunction2DConfig({ baseOpacityFloor: 0, widgets: [zeroTrap] }),
    { valueBins: 33, gradientBins: 17 },
  );
  assertValidTfBytes(zeroTrapLut.rgba, 33 * 17 * 4, 'zeroTrap 2D TF');
  // Zero-alpha texels bordering enabled widget retain nearest widget RGB (no black bleed)
  for (let i = 0; i < 33 * 17; i++) {
    const off = i * 4;
    if (zeroTrapLut.rgba[off + 3] === 0) {
      assert.ok(zeroTrapLut.rgba[off] + zeroTrapLut.rgba[off + 1] + zeroTrapLut.rgba[off + 2] > 0);
    }
  }

  // Overlapping trapezoid + Gaussian with non-finite options and unsorted/extreme inputs
  const overlapGauss: GaussianWidget2D = {
    id: 'ov-gauss',
    label: 'Overlap Gauss',
    kind: 'gaussian',
    enabled: true,
    valueCenter: 0.5,
    valueSigma: 0,
    gradientCenter: 0.5,
    gradientSigma: -1,
    tilt: Number.NaN,
    color: [-1, 0.5, 4],
    edgeColor: [Number.NaN, 1.5, -0.2],
    opacity: 5,
  };
  const ovLut = buildTransferFunction2DLut(
    sanitizeTransferFunction2DConfig({
      baseOpacityFloor: Number.POSITIVE_INFINITY,
      widgets: [null as unknown as TrapezoidWidget2D, zeroTrap, overlapGauss],
      shading: { ...getTransferFunction2DPreset('filament-shock-boundaries').shading, opacityScale: 2, gradientEmphasis: 4, emissionBoost: 2 },
    }),
    { valueBins: Number.NaN, gradientBins: Number.POSITIVE_INFINITY },
  );
  assertValidTfBytes(ovLut.rgba, ovLut.valueBins * ovLut.gradientBins * 4, 'overlapping 2D TF');

  // Out-of-range / NaN sampling clamps cleanly
  for (const [v, g] of [
    [Number.NaN, 0.5],
    [0.5, Number.NaN],
    [-10, 10],
    [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
  ]) {
    const px = sampleTransferFunction2DLut(ovLut, v, g);
    assert.equal(px.length, 4);
    for (const ch of px) {
      assert.ok(Number.isFinite(ch) && ch >= 0 && ch <= 255);
    }
  }
});
