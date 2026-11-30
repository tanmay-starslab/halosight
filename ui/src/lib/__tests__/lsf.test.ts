import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mapRustSpectraPayload } from '../../api/client';
import type { IonSpectrum } from '../../types';
import {
  activeResolvingPower,
  bandResolvingPower,
  reconvolveServerSpectrum,
  serverIonIndex,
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
      assert.equal(out.voigtFit.length, c.flux_lsf.length);
      for (let i = 0; i < c.flux_lsf.length; i++) {
        assert.ok(Math.abs(out.voigtFit[i] - c.flux_lsf[i]) < 1e-6, `flux_lsf[${i}]`);
        assert.ok(Math.abs(out.noisy[i] - c.flux_observed[i]) < 1e-6, `flux_observed[${i}]`);
      }
    });
  }

  it('picks the resolving power the cast request sends', () => {
    const base = { rUV: 20000, rEUV: 5000, rXray: 800, snr: 10, velWindow: 500 };
    const ui = { showIntrinsic: true, showNoise: true, showVoigtFit: true };
    assert.equal(activeResolvingPower({ ...base, ...ui, bandFilter: 'ALL' }), 20000);
    assert.equal(activeResolvingPower({ ...base, ...ui, bandFilter: 'EUV' }), 5000);
    assert.equal(activeResolvingPower({ ...base, ...ui, bandFilter: 'X-ray' }), 800);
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
});
