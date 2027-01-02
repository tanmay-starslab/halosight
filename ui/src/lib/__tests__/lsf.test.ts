import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mapRustSpectraPayload } from '../../api/client';
import type { IonSpectrum } from '../../types';
import {
  applyPhotonNoise,
  bandResolvingPower,
  continuumPixelSnr,
  convolveLsf,
  photonSigma,
  reconvolveServerSpectrum,
  serverIonIndex,
  serverIonNoiseSeed,
} from '../lsf';
import fixture from './fixtures/server_lsf_noise.json';

// Fixture written by cgs-core `test_lsf_noise_matches_ui_port_fixture` from the server's
// own convolve_lsf + apply_photon_noise.
function serverSpectrum(): IonSpectrum {
  return {
    ionId: 'x',
    label: 'x',
    band: 'UV',
    wavelengthA: 1548,
    // The client receives these as Float32Array, so test through the same precision loss.
    velocity: new Float32Array(fixture.velocity_kms),
    intrinsic: new Float32Array(fixture.flux_true),
    noisy: new Float32Array(0),
    voigtFit: new Float32Array(0),
    logNTotal: 0,
    ewMilliA: 0,
    components: [],
  };
}

describe('client-side re-convolution', () => {
  for (const c of fixture.cases) {
    it(`matches server flux_lsf and flux_observed at R=${c.resolving_power}, S/N=${c.snr}`, () => {
      // The pane maps server ion names to the Rust IonId::index() the seed depends on.
      assert.equal(serverIonIndex(c.ion), c.ion_index);
      const out = reconvolveServerSpectrum(
        serverSpectrum(),
        serverIonIndex(c.ion),
        c.resolving_power,
        c.snr,
        BigInt(fixture.noise_seed),
      );
      assert.deepEqual(out.lsf, { r: c.resolving_power }, 'files name the new R');
      assert.equal(out.voigtFit.length, c.flux_lsf.length);
      for (let i = 0; i < c.flux_lsf.length; i++) {
        assert.ok(Math.abs(out.voigtFit[i] - c.flux_lsf[i]) < 1e-6, `flux_lsf[${i}]`);
        assert.ok(Math.abs(out.noisy[i] - c.flux_observed[i]) < 1e-6, `flux_observed[${i}]`);
      }
    });
  }

  it('picks the resolving power per band', () => {
    const base = { rUV: 20000, rEUV: 5000, rXray: 800, snr: 10, velWindow: 500 };
    const ui = { showIntrinsic: true, showNoise: true, showVoigtFit: true };
    assert.equal(bandResolvingPower('UV', { ...base, ...ui, bandFilter: 'ALL' }), 20000);
    assert.equal(bandResolvingPower('EUV', { ...base, ...ui, bandFilter: 'ALL' }), 5000);
    assert.equal(bandResolvingPower('X-ray', { ...base, ...ui, bandFilter: 'ALL' }), 800);
  });

  it('maps backend-ordered spectra by ion name rather than array index', () => {
    // Backend ALL_IONS order (differs from UI IONS_16: includes OI/FeII, omits MgX/NeIX).
    const backendIons = [
      { name: 'HI', band: 'UV', lambda_a: 1215.67 },
      { name: 'OI', band: 'UV', lambda_a: 1302.17 },
      { name: 'MgII', band: 'UV', lambda_a: 2796.35 },
      { name: 'FeII', band: 'UV', lambda_a: 2600.17 },
      { name: 'SiII', band: 'UV', lambda_a: 1260.42 },
      { name: 'CII', band: 'UV', lambda_a: 1334.53 },
      { name: 'SiIII', band: 'UV', lambda_a: 1206.5 },
      { name: 'CIII', band: 'UV', lambda_a: 977.02 },
      { name: 'SiIV', band: 'UV', lambda_a: 1393.76 },
      { name: 'CIV', band: 'UV', lambda_a: 1548.2 },
      { name: 'NV', band: 'UV', lambda_a: 1238.82 },
      // Omit `band` on OVI and NeVIII to prove name-based fallback does not mislabel by index.
      { name: 'OVI', lambda_a: 1031.93 },
      { name: 'NeVIII', lambda_a: 770.41 },
      { name: 'OVII', band: 'X-ray', lambda_a: 21.602 },
      { name: 'OVIII', band: 'X-ray', lambda_a: 18.969 },
      { name: 'FeXVII', band: 'X-ray', lambda_a: 15.014 },
    ];
    const mapped = mapRustSpectraPayload(backendIons);
    const byId = new Map(mapped.map((s) => [s.ionId, s]));
    assert.equal(byId.get('OVI_1032')?.band, 'UV');
    assert.equal(byId.get('NeVIII_770')?.band, 'EUV');
    assert.equal(byId.get('OVII_21.6')?.band, 'X-ray');
    assert.equal(byId.get('OI')?.band, 'UV');
    assert.equal(byId.get('FeII')?.band, 'UV');
    assert.equal(serverIonIndex('OVI_1032'), 11);
    assert.equal(serverIonIndex('NeVIII_770'), 12);
  });

  it('guards serverIonIndex and serverIonNoiseSeed against empty, unknown, and non-finite inputs', () => {
    assert.equal(serverIonIndex(''), -1);
    assert.equal(serverIonIndex('UNKNOWN_1234'), -1);
    assert.equal(serverIonIndex(null as unknown as string), -1);
    assert.equal(serverIonIndex(undefined as unknown as string), -1);

    const base = 42n;
    assert.equal(serverIonNoiseSeed(base, Number.NaN), serverIonNoiseSeed(base, 0));
    assert.equal(serverIonNoiseSeed(base, Number.POSITIVE_INFINITY), serverIonNoiseSeed(base, 0));
    assert.equal(serverIonNoiseSeed(base, 2.9), serverIonNoiseSeed(base, 2));
  });

  it('hardens convolveLsf against empty, short, invalid dv/R, and NaN/Inf flux in direct & coarse branches', () => {
    assert.equal(convolveLsf([], 2, 20000).length, 0);
    assert.equal(convolveLsf(null as unknown as number[], 2, 20000).length, 0);
    assert.deepEqual(Array.from(convolveLsf([1, 0.5], 2, 20000)), [1, 0.5]);

    const flux = [1, 1, 0.2, 1, 1, 1, 1, 1, 1];
    for (const [dv, r] of [
      [0, 20000],
      [-2, 20000],
      [Number.NaN, 20000],
      [Number.POSITIVE_INFINITY, 20000],
      [2, 0],
      [2, -1000],
      [2, Number.NaN],
      [2, Number.POSITIVE_INFINITY],
      [100, 1e6], // sigmaPix < 0.15
    ] as const) {
      assert.deepEqual(Array.from(convolveLsf(flux, dv, r)), flux);
    }

    // NaN/Inf inside direct convolution window must not poison neighboring pixels
    const withBad = [1, 1, Number.NaN, 0.5, Number.POSITIVE_INFINITY, 1, 1, 1, 1, 1];
    const directOut = convolveLsf(withBad, 2, 20000);
    assert.ok(directOut.every(Number.isFinite));
    assert.ok(Math.abs(directOut[9] - 1) < 1e-12);

    // Wide LSF coarse-grid branch (sigmaPix > 32) with NaN/Inf entries stays finite
    const longFlux = new Float64Array(400).fill(1.0);
    longFlux[100] = Number.NaN;
    longFlux[250] = Number.NEGATIVE_INFINITY;
    const coarseOut = convolveLsf(longFlux, 0.2, 1000); // sigmaPix ~ 636 > 32
    assert.equal(coarseOut.length, 400);
    assert.ok(coarseOut.every(Number.isFinite));
    assert.ok(Math.abs(coarseOut[10] - 1.0) < 1e-9);

    // Wide masked gap in coarse-grid branch (count === 0 coarse bins) must not create phantom F=0 absorption
    const wideGapFlux = new Float64Array(400).fill(1.0);
    wideGapFlux.fill(Number.NaN, 150, 251);
    const wideGapOut = convolveLsf(wideGapFlux, 0.2, 1000); // sigmaPix ~ 636 > 32
    assert.equal(wideGapOut.length, 400);
    assert.ok(wideGapOut.every((v) => Number.isFinite(v) && Math.abs(v - 1.0) < 1e-9));

    // All-non-finite input yields finite zeros (both direct and coarse branches)
    const allBad = convolveLsf([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN], 2, 20000);
    assert.ok(allBad.every((v) => v === 0));
    const allBadCoarse = convolveLsf(new Float64Array(400).fill(Number.NaN), 0.2, 1000);
    assert.ok(allBadCoarse.every((v) => v === 0));

    // Subnormal positive dv stays finite (falls through to edge-clamped uniform kernel)
    const subnormalOut = convolveLsf([1, 2, 3, 4], 1e-320, 100);
    assert.ok(subnormalOut.every((v) => Number.isFinite(v) && v >= 1 && v <= 4));
    assert.ok(Math.abs(subnormalOut[0] - 1.6) < 1e-12);
  });

  it('photonSigma and applyPhotonNoise match Rust voigt.rs edge-case semantics', () => {
    const floorSigma = photonSigma(1, 1e-3);
    assert.ok(Math.abs(photonSigma(1, 0) - floorSigma) < 1e-12);
    assert.ok(Math.abs(photonSigma(1, -20) - floorSigma) < 1e-12);
    assert.ok(Math.abs(photonSigma(1, Number.NaN) - floorSigma) < 1e-12);
    assert.ok(Math.abs(photonSigma(1, Number.NEGATIVE_INFINITY) - floorSigma) < 1e-12);
    assert.ok(Math.abs(photonSigma(1, Number.POSITIVE_INFINITY) - photonSigma(1, 1e4)) < 1e-12);
    assert.ok(Math.abs(photonSigma(Number.NaN, 25) - photonSigma(0, 25)) < 1e-12);
    assert.ok(Math.abs(photonSigma(Number.POSITIVE_INFINITY, 25) - photonSigma(0, 25)) < 1e-12);
    assert.ok(Math.abs(photonSigma(-5, 25) - photonSigma(0, 25)) < 1e-12);

    assert.equal(applyPhotonNoise([], 25, 1n).length, 0);
    assert.equal(applyPhotonNoise(null as unknown as number[], 25, 1n).length, 0);
    const clean = applyPhotonNoise([0, 0, 1], 25, 99n);
    const dirty = applyPhotonNoise([Number.NaN, Number.POSITIVE_INFINITY, 1], 25, 99n);
    assert.ok(dirty.every(Number.isFinite));
    assert.deepEqual(Array.from(dirty), Array.from(clean));
    assert.ok(applyPhotonNoise([1, 0.5, 1], Number.NaN, 7n).every(Number.isFinite));
    assert.ok(applyPhotonNoise([1, 0.5, 1], Number.POSITIVE_INFINITY, 7n).every(Number.isFinite));
  });

  it('continuumPixelSnr handles missing/bad fluxErr, duplicate leading velocities, and NaN edges', () => {
    const empty = continuumPixelSnr(
      { velocity: new Float32Array(0), voigtFit: new Float32Array(0), intrinsic: new Float32Array(0) },
      30,
      20000,
    );
    assert.equal(empty, 30);

    // Leading duplicate and NaN velocities still discover dv = 2 km/s
    const dupLead = continuumPixelSnr(
      {
        velocity: new Float32Array([Number.NaN, 0, 0, 2, 4]),
        voigtFit: new Float32Array(5),
        intrinsic: new Float32Array(5),
        fluxErr: new Float32Array([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 0]),
      },
      30,
      20000,
    );
    const cleanRef = continuumPixelSnr(
      {
        velocity: new Float32Array([0, 2, 4, 6]),
        voigtFit: new Float32Array(4),
        intrinsic: new Float32Array(4),
      },
      30,
      20000,
    );
    assert.ok(Math.abs(dupLead - cleanRef) < 1e-12);

    // Subnormal fluxErr (1 / err = Infinity) falls back cleanly instead of returning Infinity
    const subErr = continuumPixelSnr(
      {
        velocity: new Float32Array([0, 2, 4]),
        voigtFit: new Float32Array([1, 1, 1]),
        intrinsic: new Float32Array([1, 1, 1]),
        fluxErr: new Float64Array([1e-320, 1e-320, 1e-320]) as unknown as Float32Array,
      },
      30,
      20000,
    );
    assert.ok(Number.isFinite(subErr) && subErr > 0);
    assert.ok(Math.abs(subErr - cleanRef) < 1e-12);

    // All-duplicate velocities stay finite
    const allSame = continuumPixelSnr(
      { velocity: new Float32Array([5, 5, 5]), voigtFit: new Float32Array(3), intrinsic: new Float32Array(3) },
      30,
      20000,
    );
    assert.equal(allSame, 30);

    // Null spec guard
    assert.equal(continuumPixelSnr(null as unknown as IonSpectrum, 25, 18000), 25);
  });

  it('reconvolveServerSpectrum handles descending grids, mismatched lengths, NaN endpoints, and invalid R/SNR', () => {
    const base = serverSpectrum();
    const asc = reconvolveServerSpectrum(base, 11, 20000, 25, 123n);
    const descSpec: IonSpectrum = {
      ...base,
      velocity: Float32Array.from(Array.from(base.velocity).reverse()),
      intrinsic: Float32Array.from(Array.from(base.intrinsic).reverse()),
    };
    const desc = reconvolveServerSpectrum(descSpec, 11, 20000, 25, 123n);
    assert.equal(desc.voigtFit.length, asc.voigtFit.length);
    for (let i = 0; i < asc.voigtFit.length; i++) {
      assert.ok(
        Math.abs(desc.voigtFit[i] - asc.voigtFit[asc.voigtFit.length - 1 - i]) < 1e-6,
        `descending voigtFit mismatch at ${i}`,
      );
    }

    // Short / mismatched lengths
    const tiny: IonSpectrum = { ...base, velocity: new Float32Array([0]), intrinsic: new Float32Array([1]) };
    assert.equal(reconvolveServerSpectrum(tiny, 0, 20000, 25, 1n), tiny);

    const mismatch: IonSpectrum = {
      ...base,
      velocity: base.velocity.subarray(0, 10),
      intrinsic: base.intrinsic.subarray(0, 25),
    };
    const outMis = reconvolveServerSpectrum(mismatch, 0, 20000, 25, 1n);
    assert.equal(outMis.voigtFit.length, 10);
    assert.ok(outMis.voigtFit.every(Number.isFinite));

    // NaN velocity endpoint & invalid R/SNR stay finite
    const nanVel: IonSpectrum = { ...base, velocity: Float32Array.from(base.velocity) };
    nanVel.velocity[0] = Number.NaN;
    const outNan = reconvolveServerSpectrum(nanVel, 0, Number.NaN, Number.NaN, 1n);
    assert.equal(outNan.fluxErr, undefined);
    assert.ok(outNan.voigtFit.every(Number.isFinite));
    assert.ok(outNan.noisy.every(Number.isFinite));

    const outInfR = reconvolveServerSpectrum(base, 0, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, 1n);
    assert.ok(outInfR.voigtFit.every(Number.isFinite));
    assert.ok(outInfR.noisy.every(Number.isFinite));
    assert.ok(outInfR.fluxErr && outInfR.fluxErr.every((e) => Number.isFinite(e) && e > 0));
  });
});
