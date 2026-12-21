import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSembachSavageKinematics,
  drawContinuumOverlay,
  fitLegendreContinuum,
  resolveContinuumFluxErr,
  suggestContinuumWindows,
  type ContinuumWindow,
} from '../continuumFit';
import { AOD_CONST, C_KMS } from '../kinematics';

function uniformGrid(vMin: number, vMax: number, dv: number): Float64Array {
  const n = Math.floor((vMax - vMin) / dv) + 1;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = vMin + i * dv;
  return out;
}

test('fitLegendreContinuum recovers constant, linear, and quadratic continua exactly', () => {
  const v = uniformGrid(-300, 300, 2);
  const fluxErr = new Float64Array(v.length).fill(0.02);
  const windows: Array<[number, number]> = [
    [-300, -100],
    [100, 300],
  ];

  // Absorption trough in [-80, +80] km/s
  const absProfile = Float64Array.from(v, (vi) => Math.exp(-1.1 * Math.exp(-((vi / 22) ** 2))));

  // Degree 0: C(v) = 2.4
  const c0 = new Float64Array(v.length).fill(2.4);
  const f0 = Float64Array.from(v, (_, i) => c0[i] * absProfile[i]);
  const fit0 = fitLegendreContinuum(v, f0, fluxErr, windows, 0, 3.0, 5);
  assert.equal(fit0.degree, 0);
  const expectedSig0 = 0.02 / Math.sqrt(fit0.nAnchorPixels);
  for (let i = 0; i < v.length; i++) {
    assert.ok(Math.abs(fit0.continuumCurve[i] - c0[i]) < 1e-8);
    assert.ok(Math.abs(fit0.continuumErr[i] - expectedSig0) < 1e-9);
  }

  // Degree 1: C(v) = 1.3 + 0.0015 * v
  const c1 = Float64Array.from(v, (vi) => 1.3 + 0.0015 * vi);
  const f1 = Float64Array.from(v, (_, i) => c1[i] * absProfile[i]);
  const fit1 = fitLegendreContinuum(v, f1, fluxErr, windows, 1, 3.0, 5);
  assert.equal(fit1.degree, 1);
  for (let i = 0; i < v.length; i++) {
    assert.ok(Math.abs(fit1.continuumCurve[i] - c1[i]) < 1e-8);
    assert.ok(Math.abs(fit1.normalizedFlux[i] - absProfile[i]) < 1e-8);
  }

  // Degree 2: C(v) = 1.6 - 0.0008 * v + 4e-6 * v^2
  const c2 = Float64Array.from(v, (vi) => 1.6 - 0.0008 * vi + 4e-6 * vi * vi);
  const f2 = Float64Array.from(v, (_, i) => c2[i] * absProfile[i]);
  const fit2 = fitLegendreContinuum(v, f2, fluxErr, windows, 2, 3.0, 5);
  assert.equal(fit2.degree, 2);
  for (let i = 0; i < v.length; i++) {
    assert.ok(Math.abs(fit2.continuumCurve[i] - c2[i]) < 1e-7);
    assert.ok(Math.abs(fit2.normalizedFlux[i] - absProfile[i]) < 1e-7);
  }

  // Unmasked sigma-clipping rejects absorption pixels automatically
  const fitClip = fitLegendreContinuum(v, f1, fluxErr, [], 1, 3.0, 8);
  assert.ok(fitClip.nClippedPixels > 20);
  for (let i = 0; i < v.length; i++) {
    assert.ok(Math.abs(fitClip.continuumCurve[i] - c1[i]) < 0.01);
  }
  const f1Box = Float64Array.from(v, (vi, i) => (Math.abs(vi) <= 40 ? c1[i] * 0.4 : c1[i]));
  const fitBox = fitLegendreContinuum(v, f1Box, fluxErr, [], 1, 3.0, 8);
  assert.ok(fitBox.nClippedPixels >= 40);
  for (let i = 0; i < v.length; i++) {
    assert.ok(Math.abs(fitBox.continuumCurve[i] - c1[i]) < 1e-8);
  }
});

test('computeSembachSavageKinematics matches exact Sembach & Savage (1992) error bounds', () => {
  const lambda0A = 1031.9261;
  const fOsc = 0.1325;
  const v = uniformGrid(-200, 200, 2);
  const fluxNorm = Float64Array.from(v, (vi) => Math.exp(-0.35 * Math.exp(-((vi / 24) ** 2))));

  const epsC = 0.03;
  const constContErr = new Float64Array(v.length).fill(epsC);
  const snr = 25;

  const kinNoCont = computeSembachSavageKinematics(v, fluxNorm, lambda0A, fOsc, snr, null, [-60, 60]);
  const kinWithCont = computeSembachSavageKinematics(
    v,
    fluxNorm,
    lambda0A,
    fOsc,
    snr,
    constContErr,
    [-60, 60],
  );

  // Exact quadrature identities
  assert.equal(kinNoCont.ewErrContMa, 0);
  assert.equal(kinNoCont.logNAodErrCont, 0);
  assert.ok(Math.abs(kinWithCont.ewErrStatMa - kinNoCont.ewErrStatMa) < 1e-12);
  assert.ok(
    Math.abs(kinWithCont.ewErrMa - Math.hypot(kinWithCont.ewErrStatMa, kinWithCont.ewErrContMa)) <
      1e-12,
  );
  assert.ok(
    Math.abs(
      kinWithCont.logNAodErr - Math.hypot(kinWithCont.logNAodErrStat, kinWithCont.logNAodErrCont),
    ) < 1e-12,
  );

  // Exact Sembach & Savage Eq. 7: sigma_W^cont = eps_c * (1000 * lambda0 / c * Delta_v - W_r)
  const velToMa = 1000 * (lambda0A / C_KMS);
  const expectedEwCont = epsC * (velToMa * 120 - kinWithCont.ewMa);
  assert.ok(Math.abs(kinWithCont.ewErrContMa - expectedEwCont) < 1e-5);

  // Exact Sembach & Savage Eq. 8: sigma_logN^cont = (K * eps_c * Delta_v) / (N_a * ln 10)
  const nAod = Math.pow(10, kinWithCont.logNAod);
  const kAod = AOD_CONST / (fOsc * lambda0A);
  const expectedLogNCont = (kAod * epsC * 120) / (nAod * Math.LN10);
  assert.ok(Math.abs(kinWithCont.logNAodErrCont - expectedLogNCont) < 1e-5);
});

test('suggestContinuumWindows proposes clean sideband windows outside absorption trough', () => {
  const v = uniformGrid(-300, 300, 2);
  const flux = Float64Array.from(v, (vi) => Math.exp(-0.9 * Math.exp(-((vi / 25) ** 2))));
  const wins = suggestContinuumWindows(v, flux);
  assert.equal(wins.length, 2);
  assert.ok(wins[0][1] < -20, 'left window must stay blueward of trough');
  assert.ok(wins[1][0] > 20, 'right window must stay redward of trough');
});

test('resolveContinuumFluxErr guards invalid lengths, mismatched arrays, and bad sigma/SNR values', () => {
  assert.equal(resolveContinuumFluxErr(0, undefined, 25).length, 0);
  assert.equal(resolveContinuumFluxErr(-5, [0.1], 25).length, 0);
  assert.equal(resolveContinuumFluxErr(Number.NaN, [0.1], 25).length, 0);
  assert.equal(resolveContinuumFluxErr(Number.POSITIVE_INFINITY, [0.1], 25).length, 0);

  const frac = resolveContinuumFluxErr(3.8, [0.1, 0.2, 0.3], 50);
  assert.deepEqual(Array.from(frac), [0.1, 0.2, 0.3]);

  // Mismatched length falls back uniformly to 1 / pixelSnr
  const mismatch = resolveContinuumFluxErr(4, [0.5, 0.6], 20);
  assert.deepEqual(Array.from(mismatch), [0.05, 0.05, 0.05, 0.05]);

  // Non-finite, zero, and negative entries use fallback; invalid/subnormal SNR falls back to 1/25
  const mixed = resolveContinuumFluxErr(5, [0.2, 0, -0.3, Number.NaN, Number.POSITIVE_INFINITY], 1e-320);
  assert.deepEqual(Array.from(mixed), [0.2, 0.04, 0.04, 0.04, 0.04]);

  for (const badSnr of [0, -10, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const out = resolveContinuumFluxErr(2, undefined, badSnr);
    assert.deepEqual(Array.from(out), [0.04, 0.04]);
  }
});

test('fitLegendreContinuum hardens empty, mismatched, degenerate, non-monotonic, and extreme inputs', () => {
  // Empty and null/undefined inputs
  const empty = fitLegendreContinuum([], []);
  assert.equal(empty.nAnchorPixels, 0);
  assert.equal(empty.continuumCurve.length, 0);
  assert.equal(empty.degree, 1);

  const nullFit = fitLegendreContinuum(
    null as unknown as number[],
    undefined as unknown as number[],
    null as unknown as number[],
    null as unknown as ContinuumWindow[],
    Number.NaN,
  );
  assert.equal(nullFit.nAnchorPixels, 0);
  assert.equal(nullFit.degree, 1);
  assert.equal(nullFit.coeffs.length, 2);

  // Out-of-range and non-finite degree clamping
  const v = uniformGrid(-100, 100, 20);
  const f = Float64Array.from(v, (vi) => 1.5 + 0.002 * vi);
  assert.equal(fitLegendreContinuum(v, f, [], [], -3).degree, 0);
  assert.equal(fitLegendreContinuum(v, f, [], [], 99).degree, 4);
  assert.equal(fitLegendreContinuum(v, f, [], [], Number.NaN).degree, 1);
  assert.equal(fitLegendreContinuum(v, f, [], [], Number.POSITIVE_INFINITY).degree, 1);

  // Mismatched lengths, malformed windows, NaN/Inf sigmaClip & maxIter
  const fitMismatch = fitLegendreContinuum(
    v,
    f.subarray(0, 5),
    [0.05, Number.NaN, -1],
    [
      null as unknown as ContinuumWindow,
      [Number.NaN, 0],
      [100, -100],
    ],
    2,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  );
  assert.equal(fitMismatch.continuumCurve.length, 5);
  assert.ok(fitMismatch.continuumCurve.every(Number.isFinite));
  assert.ok(fitMismatch.normalizedFlux.every(Number.isFinite));

  // Non-monotonic permutation invariance vs sorted grid
  const vSorted = [-100, -60, -20, 20, 60, 100];
  const fSorted = vSorted.map((vi) => 1.2 + 0.003 * vi - 1e-5 * vi * vi);
  const eSorted = [0.02, 0.03, 0.02, 0.04, 0.02, 0.03];
  const perm = [4, 1, 5, 0, 3, 2];
  const fitSorted = fitLegendreContinuum(vSorted, fSorted, eSorted, [], 2, 0, 0);
  const fitPerm = fitLegendreContinuum(
    perm.map((i) => vSorted[i]),
    perm.map((i) => fSorted[i]),
    perm.map((i) => eSorted[i]),
    [],
    2,
    0,
    0,
  );
  for (let i = 0; i < perm.length; i++) {
    assert.ok(Math.abs(fitPerm.continuumCurve[i] - fitSorted.continuumCurve[perm[i]]) < 1e-10);
  }

  // Degenerate all-identical velocities and rank-deficient 2-point velocities
  const fitSameV = fitLegendreContinuum([50, 50, 50, 50], [2, 2, 4, 4], [1, 1, 1, 1], [], 3, 3, 5);
  assert.equal(fitSameV.nAnchorPixels, 4);
  for (let i = 0; i < 4; i++) {
    assert.ok(Math.abs(fitSameV.continuumCurve[i] - 3) < 1e-12);
    assert.ok(Math.abs(fitSameV.continuumErr[i] - 0.5) < 1e-12);
  }

  const fitRank2 = fitLegendreContinuum([-10, -10, 10, 10], [1, 1, 3, 3], [0.1, 0.1, 0.1, 0.1], [], 3, 0, 0);
  assert.ok(fitRank2.continuumCurve.every(Number.isFinite));
  assert.ok(fitRank2.normalizedFlux.every(Number.isFinite));
  assert.ok(fitRank2.continuumErr.every(Number.isFinite));

  // All non-finite velocities/fluxes -> safe fallback with nAnchorPixels = 0
  const fitAllBad = fitLegendreContinuum(
    [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
    [1, Number.NaN, Number.POSITIVE_INFINITY],
    [0, -1, Number.NaN],
    [],
    2,
  );
  assert.equal(fitAllBad.nAnchorPixels, 0);
  assert.ok(fitAllBad.continuumCurve.every((c) => c === 1));
  assert.ok(fitAllBad.normalizedFlux.every((x) => x === 1));
  assert.ok(fitAllBad.normalizedErr.every((e) => e === 1));

  // Zero-continuum fit never divides by zero
  const fitZero = fitLegendreContinuum([-10, 0, 10], [0, 0, 0], [0.1, 0.1, 0.1], [], 1, 3, 5);
  assert.ok(fitZero.normalizedFlux.every((x) => x === 1));
  assert.ok(fitZero.continuumRelErr.every((x) => x === 0));
  assert.ok(fitZero.normalizedErr.every(Number.isFinite));

  // Subnormal fluxErr (1e-200 where 1/sigma^2 overflows) falls back cleanly to finite unweighted mean
  const fitSubnormal = fitLegendreContinuum([-10, 0, 10], [2, 2, 2], [1e-200, 1e-200, 1e-200], [], 1, 0, 0);
  assert.ok(fitSubnormal.continuumCurve.every((c) => Math.abs(c - 2) < 1e-12));
  assert.ok(fitSubnormal.continuumErr.every(Number.isFinite));
  assert.ok(fitSubnormal.normalizedFlux.every((x) => Math.abs(x - 1) < 1e-12));

  // Mixed overflowing and normal fluxErr must not drop the tiny-sigma pixels in the constant fallback
  const fitMixedSigma = fitLegendreContinuum([-10, 0, 10], [1, 1, 100], [1e-200, 1e-200, 10], [], 1, 0, 0);
  assert.ok(fitMixedSigma.continuumCurve.every((c) => Number.isFinite(c) && Math.abs(c - 34) < 1e-12));
  assert.ok(fitMixedSigma.continuumErr.every(Number.isFinite));

  // Extreme velocity span [-1e308, 1e308] and finite-span > MAX_VALUE/2 avoid 2*(v-vMin) overflow
  const fitExtremeV = fitLegendreContinuum([-1e308, 0, 1e308], [1, 2, 3], [0.1, 0.1, 0.1], [], 1, 0, 0);
  assert.ok(fitExtremeV.continuumCurve.every(Number.isFinite));
  assert.ok(Math.abs(fitExtremeV.continuumCurve[0] - 1) < 1e-9);
  assert.ok(Math.abs(fitExtremeV.continuumCurve[1] - 2) < 1e-9);
  assert.ok(Math.abs(fitExtremeV.continuumCurve[2] - 3) < 1e-9);

  for (const vSpanHalfOverflow of [
    [0, 5e307, 1e308],
    [-5e307, 0, 5e307],
  ]) {
    const fitHalfOv = fitLegendreContinuum(vSpanHalfOverflow, [1, 2, 3], [0.1, 0.1, 0.1], [], 1, 0, 0);
    assert.ok(fitHalfOv.continuumCurve.every(Number.isFinite));
    assert.ok(Math.abs(fitHalfOv.continuumCurve[0] - 1) < 1e-9);
    assert.ok(Math.abs(fitHalfOv.continuumCurve[1] - 2) < 1e-9);
    assert.ok(Math.abs(fitHalfOv.continuumCurve[2] - 3) < 1e-9);
  }

  // Extreme finite flux divided by small continuum stays finite
  const fitExtremeF = fitLegendreContinuum([-10, 0, 10], [1e300, -1e300, 1e-10], [1, 1, 1], [], 1, 0, 0);
  assert.ok(fitExtremeF.normalizedFlux.every(Number.isFinite));
  assert.ok(fitExtremeF.normalizedErr.every(Number.isFinite));
  assert.ok(fitExtremeF.continuumRelErr.every(Number.isFinite));
});

test('computeSembachSavageKinematics handles empty, mismatched, duplicate, non-finite, and invalid parameters', () => {
  const zeroCheck = (r: ReturnType<typeof computeSembachSavageKinematics>) => {
    assert.equal(r.ewMa, 0);
    assert.equal(r.ewErrMa, 0);
    assert.equal(r.dv90Kms, 0);
    assert.equal(r.logNAod, 0);
    assert.equal(r.logNAodErr, 0);
  };

  zeroCheck(computeSembachSavageKinematics([], [], 1215.67, 0.4164));
  zeroCheck(computeSembachSavageKinematics([0], [0.5], 1215.67, 0.4164));
  zeroCheck(computeSembachSavageKinematics(null as unknown as number[], null as unknown as number[], 1215.67, 0.4164));
  zeroCheck(computeSembachSavageKinematics([-10, 10], [0.5], 1215.67, 0.4164));
  zeroCheck(computeSembachSavageKinematics([-10, 10], [0.5, 0.5], 0, 0.4164));
  zeroCheck(computeSembachSavageKinematics([-10, 10], [0.5, 0.5], -1215, 0.4164));
  zeroCheck(computeSembachSavageKinematics([-10, 10], [0.5, 0.5], Number.NaN, 0.4164));
  zeroCheck(computeSembachSavageKinematics([-10, 10], [0.5, 0.5], Number.POSITIVE_INFINITY, 0.4164));

  // Duplicate identical velocities produce zero EW/dv90/logNAod with saturation preserved
  const dup = computeSembachSavageKinematics([10, 10, 10], [0.01, 0.01, 0.01], 1215.67, 0.4164, 25, [0.05]);
  zeroCheck(dup);
  assert.equal(dup.saturated, true);

  // Zero/negative/NaN/subnormal snr & fOsc; bad continuumRelErr entries
  const kBadParams = computeSembachSavageKinematics(
    [-20, 0, 20],
    [1, 0.4, 1],
    1215.6701,
    0,
    1e-320,
    [Number.NaN, -0.5, Number.POSITIVE_INFINITY],
    [20, -20],
  );
  assert.ok(kBadParams.ewMa > 0);
  assert.equal(kBadParams.ewErrStatMa, 0);
  assert.equal(kBadParams.ewErrContMa, 0);
  assert.equal(kBadParams.logNAod, 0);
  assert.ok(Number.isFinite(kBadParams.dv90Kms));

  // Zero-width, non-finite, and out-of-range windows return zero
  zeroCheck(computeSembachSavageKinematics([-20, 0, 20], [1, 0.4, 1], 1215.67, 0.4164, 25, null, [0, 0]));
  zeroCheck(computeSembachSavageKinematics([-20, 0, 20], [1, 0.4, 1], 1215.67, 0.4164, 25, null, [Number.NaN, 10]));
  zeroCheck(computeSembachSavageKinematics([-20, 0, 20], [1, 0.4, 1], 1215.67, 0.4164, 25, null, [50, 100]));

  // Duplicate interior velocity with non-monotonic ordering matches clean grid
  const kDup = computeSembachSavageKinematics(
    [20, 0, Number.NaN, 0, -20],
    [1, 0.5, 0.0, 0.5, 1],
    1215.6701,
    0.4164,
    25,
    [0.02, 0.02, Number.NaN, 0.02, 0.02],
    [-15, 15],
  );
  const kClean = computeSembachSavageKinematics(
    [-20, 0, 20],
    [1, 0.5, 1],
    1215.6701,
    0.4164,
    25,
    [0.02, 0.02, 0.02],
    [-15, 15],
  );
  assert.ok(Math.abs(kDup.ewMa - kClean.ewMa) < 1e-12);
  assert.ok(Math.abs(kDup.ewErrContMa - kClean.ewErrContMa) < 1e-12);
  assert.ok(Math.abs(kDup.logNAod - kClean.logNAod) < 1e-12);
});

test('suggestContinuumWindows guards empty, short, duplicate, non-finite, and overflow grids', () => {
  assert.deepEqual(suggestContinuumWindows([], []), []);
  assert.deepEqual(suggestContinuumWindows([0, 1, 2], [1, 1, 1]), []);
  assert.deepEqual(suggestContinuumWindows(null as unknown as number[], [1, 2, 3, 4]), []);
  assert.deepEqual(suggestContinuumWindows([0, 1, 2, 3, 4], [1, 2]), []);
  assert.deepEqual(suggestContinuumWindows([5, 5, 5, 5], [1, 0.5, 0.5, 1]), []);
  assert.deepEqual(
    suggestContinuumWindows([-100, -50, 50, 100], [Number.NaN, Number.POSITIVE_INFINITY, Number.NaN, Number.NEGATIVE_INFINITY]),
    [],
  );
  assert.deepEqual(suggestContinuumWindows([-1e308, -1e307, 1e307, 1e308], [1, 1, 1, 1]), []);
});

test('drawContinuumOverlay skips non-finite coordinates, malformed windows, and short error arrays', () => {
  const coords: number[] = [];
  const ctx = {
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    fill() {},
    stroke() {},
    clip() {},
    setLineDash() {},
    rect(x: number, y: number, w: number, h: number) {
      coords.push(x, y, w, h);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      coords.push(x, y, w, h);
    },
    moveTo(x: number, y: number) {
      coords.push(x, y);
    },
    lineTo(x: number, y: number) {
      coords.push(x, y);
    },
  } as unknown as CanvasRenderingContext2D;

  const fit = fitLegendreContinuum([-100, -50, 0, 50, 100], [1, 1, 0.5, 1, 1]);
  fit.continuumCurve[2] = Number.NaN;
  fit.continuumErr = new Float64Array([0.05, Number.POSITIVE_INFINITY]);
  fit.continuumRelErr = new Float64Array([Number.NaN]);

  drawContinuumOverlay(ctx, {
    vGrid: [-100, Number.NaN, 0, 50, 100],
    fit,
    windows: [
      [-100, -60],
      [Number.NaN, 0],
      null as unknown as ContinuumWindow,
    ],
    showNormalized: false,
    isLight: false,
    plotX: 10,
    plotW: 200,
    topY: 10,
    topH: 100,
    vToX: (v) => 110 + v,
    fToY: (f) => 100 - f * 50,
  });
  assert.ok(coords.length > 0);
  assert.ok(coords.every(Number.isFinite), `found non-finite canvas coord in ${coords}`);

  // Zero plotW / < 2 points early return emits nothing
  const before = coords.length;
  drawContinuumOverlay(ctx, {
    vGrid: [0],
    fit,
    windows: [],
    showNormalized: true,
    isLight: true,
    plotX: 0,
    plotW: 0,
    topY: 0,
    topH: 100,
    vToX: (v) => v,
    fToY: (f) => f,
  });
  assert.equal(coords.length, before);
});
