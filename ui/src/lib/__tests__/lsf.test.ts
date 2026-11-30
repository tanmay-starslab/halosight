import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { IonSpectrum } from '../../types';
import { activeResolvingPower, reconvolveServerSpectrum, serverIonIndex } from '../lsf';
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
  });
});
