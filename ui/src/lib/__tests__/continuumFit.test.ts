import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSembachSavageKinematics,
  fitLegendreContinuum,
  suggestContinuumWindows,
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
