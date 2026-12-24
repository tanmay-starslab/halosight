import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { CosmicObject, SpectraControls } from '../../types';
import { castSightlineRay, fetchRadialProfiles, openNativeSnapshot, SpectraUnavailableError } from '../client';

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

const cast = (obj: CosmicObject, extra: Partial<Parameters<typeof castSightlineRay>[0]> = {}) =>
  castSightlineRay({
    engineMode: obj.hdf5Path || obj.id.startsWith('native-') ? 'rust-local' : 'hf-cloud',
    object: obj,
    ray: { impactB: 0.1, azimuthDeg: 30, inclinationDeg: 60 },
    controls: controls(20000),
    ...extra,
  });

/** One spectrum the server says came from its procedural gas. */
const procedural = {
  source: 'rust-object-local',
  synthetic: true,
  data_provenance: 'procedural_stand_in',
  provenance: { snapshot_format: 'Synthetic' },
  spectra: [{ name: 'H I 1216', velocity_kms: [0, 1], flux_true: [1, 0.9], flux_observed: [1, 0.9] }],
};

describe('no spectrum is ever invented', () => {
  const hosted: CosmicObject = {
    ...object,
    id: 'cgm-358609',
    name: 'Subhalo 358609',
    suite: 'TNG50-1',
    baseUrl: 'https://huggingface.co/datasets/x/y/resolve/main/358609/',
  };
  const failure = (match: RegExp, unreachable: boolean) => (err: unknown) => {
    assert.ok(err instanceof SpectraUnavailableError, String(err));
    assert.match(err.message, match);
    assert.equal(err.unreachable, unreachable);
    return true;
  };

  it('a server error on a local file is the error, not a preview', async () => {
    stubFetch(500, { error: 'ray cast failed' });
    await assert.rejects(cast(object), failure(/500.*ray cast failed/, false));
  });

  it('an unreachable server gives no spectrum for a library ray, a moved ray or a local file', async () => {
    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    await assert.rejects(cast(hosted), failure(/not reachable/, true));
    await assert.rejects(cast(hosted, { customRay: true }), failure(/not reachable/, true));
    await assert.rejects(cast(object), failure(/not reachable/, true));
  });

  it('a stored sightline that cannot be fetched is not replaced by a cast on its angles', async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (u: string) => {
      urls.push(String(u));
      return new Response(JSON.stringify(procedural), { status: String(u).includes('catalog.json') ? 502 : 200 });
    }) as typeof fetch;
    await assert.rejects(cast(hosted), failure(/stored sightline/, false));
    assert.ok(!urls.some((u) => /raycast|api\/spectrum/.test(u)), urls.join(' '));
  });

  it("never asks for or accepts the server's procedural gas under a real name", async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (u: string) => {
      urls.push(String(u));
      return new Response(JSON.stringify(procedural), { status: 200 });
    }) as typeof fetch;
    await assert.rejects(cast(hosted, { customRay: true }), failure(/no gas cells/, false));
    assert.ok(!urls.some((u) => u.endsWith('/api/spectrum')), urls.join(' '));
    // a restarted server answers a local file's cast from its demo gas
    await assert.rejects(cast(object), failure(/no longer holds this file/, false));
  });

  it('a demo the user opened is still drawn, and labelled', async () => {
    stubFetch(200, procedural);
    const res = await cast({ ...object, suite: 'Synthetic Demo' });
    assert.equal(res.serverSynthetic, true);
    assert.match(res.provenance, /not simulation data/);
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
