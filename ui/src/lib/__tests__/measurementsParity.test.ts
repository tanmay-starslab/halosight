import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AOD_CONST,
  computeKinematics,
  computeRadialEnsembleStats,
  snrPerPixel,
} from '../kinematics';
import {
  computeSembachSavageKinematics,
  fitLegendreContinuum,
  resolveContinuumFluxErr,
} from '../continuumFit';
import { computeAzimuthalProfileLocal } from '../../api/client';
import { computeVelocityXcorrLocal } from '../../api/coreClient';

describe('R16 science.measurements parity & edge-case regressions (#1817)', () => {
  it('computeKinematics matches computeSembachSavageKinematics on saturated (F < 0.01), negative-flux, and 3-pixel grids', () => {
    const lambda0A = 1031.9261;
    const fOsc = 0.1325;
    const snr = 25;

    // 1. Saturated profile with F < 0.01 (tests FLUX_TAU_FLOOR = 1e-4 parity, no 0.301 dex jump)
    const vSat = Float64Array.from({ length: 201 }, (_, i) => -100 + i);
    const fSat = Float64Array.from(vSat, (v) => Math.exp(-8.0 * Math.exp(-((v / 15) ** 2))));
    const kBase = computeKinematics(vSat, fSat, lambda0A, fOsc, snr);
    const kSS = computeSembachSavageKinematics(vSat, fSat, lambda0A, fOsc, snr, null, null);
    assert.ok(Math.abs(kBase.logNAod - kSS.logNAod) < 1e-12, `logNAod mismatch: ${kBase.logNAod} vs ${kSS.logNAod}`);
    assert.ok(Math.abs(kBase.ewMa - kSS.ewMa) < 1e-12);
    assert.ok(Math.abs(kBase.ewErrMa - kSS.ewErrMa) < 1e-12);
    assert.ok(Math.abs(kBase.v05Kms - kSS.v05Kms) < 1e-12);
    assert.ok(Math.abs(kBase.v95Kms - kSS.v95Kms) < 1e-12);
    assert.ok(Math.abs(kBase.dv90Kms - kSS.dv90Kms) < 1e-12);
    assert.ok(kBase.saturated);

    // 2. Negative noisy flux and > 1.2 continuum excursions (tests unclamped EW parity)
    const vNoisy = [-30, -20, -10, 0, 10, 20, 30];
    const fNoisy = [1.35, 1.05, 0.4, -0.08, 0.35, 1.02, 1.28];
    const kNoisy = computeKinematics(vNoisy, fNoisy, lambda0A, fOsc, snr);
    const kNoisySS = computeSembachSavageKinematics(vNoisy, fNoisy, lambda0A, fOsc, snr, null, null);
    assert.ok(Math.abs(kNoisy.ewMa - kNoisySS.ewMa) < 1e-12);
    assert.ok(Math.abs(kNoisy.ewErrMa - kNoisySS.ewErrMa) < 1e-12);
    assert.ok(Math.abs(kNoisy.logNAod - kNoisySS.logNAod) < 1e-12);

    // 3. 3-pixel caliper window (tests nodal quadrature sqrt(m - 1.5) vs interval sqrt(m - 1))
    const v3 = [-10, 0, 10];
    const f3 = [0.9, 0.4, 0.9];
    const k3 = computeKinematics(v3, f3, lambda0A, fOsc, snr);
    const k3SS = computeSembachSavageKinematics(v3, f3, lambda0A, fOsc, snr, null, null);
    assert.ok(Math.abs(k3.ewErrMa - k3SS.ewErrMa) < 1e-12);
    assert.ok(Math.abs(k3.ewMa - k3SS.ewMa) < 1e-12);
    // Nodal weights for [-10, 0, 10] are [5, 10, 5] => sqrt(sum w^2) = sqrt(150)
    const expectedErr3 = (1000 * (lambda0A / 299792.458)) * Math.sqrt(150) * (1 / snr);
    assert.ok(Math.abs(k3.ewErrMa - expectedErr3) < 1e-12);
  });

  it('computeSembachSavageKinematics handles descending grids with NaN endpoints and non-monotonic interior', () => {
    const vAsc = Array.from({ length: 101 }, (_, i) => -100 + i * 2);
    const fAsc = vAsc.map((v) => Math.exp(-0.7 * Math.exp(-(((v + 20) / 18) ** 2))));
    const kAsc = computeSembachSavageKinematics(vAsc, fAsc, 1215.6701, 0.4164, 30, null, [-70, 50]);

    const vDescNan = [Number.NaN, ...vAsc.slice().reverse(), Number.NaN];
    const fDescNan = [1.0, ...fAsc.slice().reverse(), 1.0];
    const kDescNan = computeSembachSavageKinematics(
      vDescNan,
      fDescNan,
      1215.6701,
      0.4164,
      30,
      null,
      [-70, 50],
    );
    assert.ok(kDescNan.ewMa > 0);
    assert.ok(kDescNan.v05Kms < kDescNan.v95Kms);
    assert.ok(Math.abs(kAsc.ewMa - kDescNan.ewMa) < 1e-10);
    assert.ok(Math.abs(kAsc.v05Kms - kDescNan.v05Kms) < 1e-10);
    assert.ok(Math.abs(kAsc.v95Kms - kDescNan.v95Kms) < 1e-10);
    assert.ok(Math.abs(kAsc.logNAod - kDescNan.logNAod) < 1e-10);
  });

  it('computeSembachSavageKinematics bounds logNAodErrStat and enforces non-negative logNAod sentinel', () => {
    const v = Array.from({ length: 1001 }, (_, i) => -500 + i);
    const fTiny = new Float64Array(v.length).fill(1.0);
    fTiny[500] = 1.0 - 1.1e-12;
    const kTiny = computeSembachSavageKinematics(v, fTiny, 1215.6701, 0.4164, 30, null, null);
    assert.equal(kTiny.logNAod, 0);
    assert.equal(kTiny.logNAodErrStat, 0);
    assert.equal(kTiny.logNAodErr, 0);

    const fWeak = new Float64Array(v.length).fill(1.0);
    fWeak[500] = Math.exp(-1e-4);
    const kWeak = computeSembachSavageKinematics(v, fWeak, 1215.6701, 0.4164, 30, null, null);
    assert.ok(kWeak.logNAod > 0);
    assert.ok(kWeak.logNAodErrStat <= 2.0 + 1e-12);
    assert.ok(kWeak.logNAodErr <= 2.0 + 1e-12);
  });

  it('computeRadialEnsembleStats drops NaN/+Inf and returns null quartiles for -Infinity-dominated bins', () => {
    const stats = computeRadialEnsembleStats(
      'Halo',
      'OVI',
      [
        { bKpc: 25, logN: -Infinity },
        { bKpc: 30, logN: -Infinity },
        { bKpc: 35, logN: -Infinity },
        { bKpc: 40, logN: 14.5 },
        { bKpc: 20, logN: Number.NaN },
        { bKpc: 22, logN: Infinity },
      ],
      [0, 100],
      13.5,
    );
    assert.equal(stats.totalRays, 4);
    assert.equal(stats.totalDetected, 1);
    assert.equal(stats.bins[0].nRays, 4);
    assert.equal(stats.bins[0].nDetected, 1);
    assert.equal(stats.bins[0].coveringFraction, 0.25);
    assert.equal(stats.bins[0].p25LogN, null);
    assert.equal(stats.bins[0].medianLogN, null);
    assert.equal(stats.bins[0].p75LogN, null);
    assert.equal(stats.bins[0].iqrLogN, null);
    assert.equal(stats.overallMedianLogN, null);
  });

  it('computeAzimuthalProfileLocal retains -Infinity zero-column rays as non-detections with censored quartiles', () => {
    const az = [10, 15, 20, 25, 70, 75, 80, 85, 12, 78];
    const logN = [-Infinity, -Infinity, -Infinity, 14.5, -Infinity, 14.2, 14.6, 15.0, Number.NaN, Infinity];
    const prof = computeAzimuthalProfileLocal(az, logN, 13.5, 3);
    assert.equal(prof.total_rays, 8);
    assert.equal(prof.major_n_rays, 4);
    assert.equal(prof.minor_n_rays, 4);
    assert.equal(prof.major_fc, 0.25);
    assert.equal(prof.minor_fc, 0.75);
    assert.equal(prof.major_median, null);
    assert.ok(prof.minor_median !== null && Math.abs(prof.minor_median - 14.4) < 1e-12);
    assert.equal(prof.delta_log_n, null);
    assert.ok(prof.mann_whitney_z > 0 && Number.isFinite(prof.mann_whitney_z));
  });

  it('computeVelocityXcorrLocal filters NaN velocities, resamples non-uniform grids, and guards truncated FWHM', () => {
    const vNonUnif: number[] = [];
    for (let v = -200, step = 1.5; v <= 200; v += step, step = step < 2.5 ? 2.8 : 1.4) {
      vNonUnif.push(v);
    }
    const fa = vNonUnif.map((x) => 1 - 0.75 * Math.exp(-((x / 20) ** 2)));
    const fb = vNonUnif.map((x) => 1 - 0.75 * Math.exp(-(((x - 16) / 20) ** 2)));

    const resAsc = computeVelocityXcorrLocal(vNonUnif, fa, fb, 100);
    assert.ok(Math.abs(resAsc.dv_peak_kms - 16) < 0.6, `dv_peak=${resAsc.dv_peak_kms}`);
    assert.ok(resAsc.r_max > 0.98);

    const vDescNan = [Number.NaN, ...vNonUnif.slice().reverse(), Number.NaN];
    const faDescNan = [1, ...fa.slice().reverse(), 1];
    const fbDescNan = [1, ...fb.slice().reverse(), 1];
    const resDescNan = computeVelocityXcorrLocal(vDescNan, faDescNan, fbDescNan, 100);
    assert.ok(Math.abs(resAsc.dv_peak_kms - resDescNan.dv_peak_kms) < 1e-9);
    assert.ok(Math.abs(resAsc.r_max - resDescNan.r_max) < 1e-9);

    // Narrow lag window where xi stays above 0.5 * r_max => fwhm_kms == 0
    const vU = Array.from({ length: 401 }, (_, i) => -200 + i);
    const fBroad = vU.map((x) => 1 - 0.7 * Math.exp(-((x / 60) ** 2)));
    const resNarrow = computeVelocityXcorrLocal(vU, fBroad, fBroad, 10);
    assert.equal(resNarrow.fwhm_kms, 0);
  });

  it('resolveContinuumFluxErr uses spec.fluxErr or per-pixel 1/pixelSnr so reducedChi2 ~ 1 on continuum noise', () => {
    const n = 401;
    const v = Float64Array.from({ length: n }, (_, i) => -200 + i);
    const snrRes = 30;
    const R = 18000;
    const pixSnr = snrPerPixel(snrRes, 1.0, R);
    assert.ok(pixSnr < snrRes / 3, `expected pixSnr << snrRes, got ${pixSnr}`);

    // Fallback to 1 / pixSnr when spec.fluxErr is absent
    const fallbackErr = resolveContinuumFluxErr(n, undefined, pixSnr);
    assert.ok(Math.abs(fallbackErr[0] - 1 / pixSnr) < 1e-12);

    // Deterministic +/-1 sigma continuum noise => reducedChi2 ~ 1 with per-pixel sigma
    const sigma = 1 / pixSnr;
    const noisy = Float64Array.from(v, (_, i) => 1.0 + (i % 2 === 0 ? sigma : -sigma));
    const fit = fitLegendreContinuum(v, noisy, fallbackErr, [[-200, 200]], 0, 3.0, 5);
    assert.ok(
      Math.abs(fit.reducedChi2 - 1.0) < 0.05,
      `expected reducedChi2 ~ 1.0 with per-pixel sigma, got ${fit.reducedChi2}`,
    );

    // Explicit spec.fluxErr overrides fallback
    const customErr = new Float32Array(n).fill(0.08);
    const resolved = resolveContinuumFluxErr(n, customErr, pixSnr);
    assert.ok(Math.abs(resolved[0] - 0.08) < 1e-6);
  });

  it('sightlineFit.ts uses exact CODATA 2018 AOD_CONST from kinematics.ts', () => {
    assert.equal(AOD_CONST, 3.767885e14);
    const src = readFileSync(
      join(process.cwd(), 'src/components/spectra/sightlineFit.ts'),
      'utf8',
    );
    assert.ok(
      src.includes('AOD_CONST') && !src.includes('3.768e14'),
      'sightlineFit.ts should import exact AOD_CONST rather than local rounded 3.768e14',
    );
  });
});
