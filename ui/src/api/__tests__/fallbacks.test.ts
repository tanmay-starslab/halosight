import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { CosmicObject, SpectraControls } from '../../types';
import { castSightlineRay, fetchRadialProfiles, openNativeSnapshot } from '../client';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubFetch(status: number, body: unknown): void {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
}

const object: CosmicObject = {
  id: 'native-test',
  name: 'test',
  scale: 'CGM',
  suite: 'Local HDF5',
  redshift: 0,
  massLabel: '',
  boxSize: 320,
  unit: 'kpc',
  cells: 0,
};

function controls(r: number): SpectraControls {
  return {
    rUV: r,
    rEUV: r,
    rXray: r,
    snr: 20,
    velWindow: 800,
    showIntrinsic: true,
    showNoise: true,
    showVoigtFit: true,
    bandFilter: 'ALL',
  };
}

async function castWithServerError(r: number) {
  stubFetch(500, { error: 'ray cast failed' });
  return castSightlineRay({
    engineMode: 'rust-local',
    object,
    ray: { impactB: 0.1, azimuthDeg: 30, inclinationDeg: 60 },
    controls: controls(r),
  });
}

describe('offline spectra fallback', () => {
  it('is labelled as an offline preview and carries the server error', async () => {
    const res = await castWithServerError(20000);
    assert.equal(res.source, 'synthetic');
    assert.doesNotMatch(res.provenance, /Rust|SALSA|CLOUDY/);
    assert.match(res.error ?? '', /500/);
    assert.match(res.error ?? '', /ray cast failed/);
  });

  it('applies the LSF to the flux, so convolution conserves equivalent width', async () => {
    // A tau-space LSF (the old behaviour) inflates the EW of saturated lines such as H I.
    const res = await castWithServerError(3000);
    let checked = 0;
    const ew = (flux: Float32Array, dv: number) => flux.reduce((acc, f) => acc + (1 - f) * dv, 0);
    for (const s of res.spectra) {
      const dv = s.velocity[1] - s.velocity[0];
      const ewIntrinsic = ew(s.intrinsic, dv);
      if (ewIntrinsic < 5) continue;
      const ewConvolved = ew(s.voigtFit, dv);
      assert.ok(
        Math.abs(ewConvolved - ewIntrinsic) / ewIntrinsic < 0.02,
        `${s.label}: convolved EW ${ewConvolved.toFixed(2)} km/s vs intrinsic ${ewIntrinsic.toFixed(2)} km/s`,
      );
      checked++;
    }
    assert.ok(checked > 0);
  });
});

describe('openNativeSnapshot', () => {
  it('rejects with the server error instead of inventing a load', async () => {
    stubFetch(400, { error: 'unsupported format' });
    await assert.rejects(openNativeSnapshot('/data/snap.xyz'), /unsupported format/);
  });

  it('rejects when cgs-server is unreachable', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    await assert.rejects(openNativeSnapshot('/data/snap_099.hdf5'), /not reachable/);
  });
});

describe('offline virial radial profile fallback', () => {
  it('clamps non-finite, negative, zero, and inverted radial bounds to finite physical values', async () => {
    stubFetch(503, { error: 'offline' });
    const res = await fetchRadialProfiles({
      n_bins: Number.NaN,
      r200c_kpc: -50,
      m200c_msun: 0,
      r_min_kpc: -10,
      r_max_kpc: Number.NaN,
      halo_meta: {
        scale: 'CGM',
        r200c: Number.NaN,
        m200c: Number.POSITIVE_INFINITY,
        redshift: Number.NaN,
      },
    });

    assert.equal(res.bins.length, 24);
    assert.ok(res.r200c_kpc > 0 && Number.isFinite(res.r200c_kpc));
    assert.ok(res.m200c_msun > 0 && Number.isFinite(res.m200c_msun));
    assert.equal(res.redshift, 0);
    assert.ok(res.latex.includes('% HaloSight Virial Reference Table'));
    assert.equal(res.latex.includes('Cosmic Gas Studio'), false);

    for (const bin of res.bins) {
      assert.ok(Number.isFinite(bin.r_inner_kpc) && bin.r_inner_kpc > 0);
      assert.ok(Number.isFinite(bin.r_mid_kpc) && bin.r_mid_kpc > bin.r_inner_kpc);
      assert.ok(Number.isFinite(bin.r_outer_kpc) && bin.r_outer_kpc > bin.r_mid_kpc);
      assert.ok(Number.isFinite(bin.ne_cm3) && bin.ne_cm3 > 0);
      assert.ok(Number.isFinite(bin.t_mw_k) && bin.t_mw_k > 0);
      assert.ok(Number.isFinite(bin.entropy_kev_cm2));
      assert.ok(Number.isFinite(bin.tcool_over_tff));
    }

    // Also test inverted r_min_kpc > r_max_kpc and tiny r_min_kpc
    const inverted = await fetchRadialProfiles({
      r_min_kpc: 500,
      r_max_kpc: 10,
      r200c_kpc: 200,
      m200c_msun: 1e12,
    });
    assert.ok(inverted.bins[0].r_inner_kpc >= 500 - 1e-6);
    assert.ok(inverted.bins[inverted.bins.length - 1].r_outer_kpc >= 500 * 1.1 - 1e-6);
    for (const bin of inverted.bins) {
      assert.ok(Number.isFinite(bin.r_mid_kpc));
      assert.ok(bin.r_outer_kpc > bin.r_inner_kpc);
    }
  });
});
