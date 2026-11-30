import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSalsaProvenanceLabel,
  FALLBACK_SALSA_CONFIGS,
  FALLBACK_SALSA_INSTRUMENTS,
  FALLBACK_SALSA_IONS,
  FALLBACK_SALSA_REDSHIFTS,
  FALLBACK_SALSA_SIMULATIONS,
  fetchTngSightlines,
  fetchTngSpectraCache,
  fetchTngSpectraCatalog,
  fetchTngSpectrum,
  filterConfigsForSimulation,
  formatSalsaLineSummary,
  loadLocalTngSpectra,
  salsaPayloadToIonSpectra,
  salsaPayloadToPinnedRef,
  salsaSightlinesToHostedEntries,
  snapForSalsaRedshift,
  type TngSightlineEntry,
  type TngSpectrumPayload,
} from '../tngSpectraClient';

function makeSamplePayload(overrides?: Partial<TngSpectrumPayload>): TngSpectrumPayload {
  return {
    source: 'tng_api',
    cache_hit: false,
    cache_path: '/tmp/cache/tng_spectra/ray_42.json',
    sim: 'TNG50-1',
    snapshot: 99,
    redshift: 0.0,
    z_tag: '0.0',
    config: 'n1000d2-fullbox',
    instrument: 'COS-G130M',
    ion: 'OVI',
    ray_index: 42,
    count: 1000000,
    wave_obs_a: [1031.0, 1031.9261, 1032.8],
    flux: [0.99, 0.35, 0.98],
    lines: [
      {
        line_name: 'OVI_1031',
        ion_key: 'OVI',
        cgs_ion: 'OVI',
        lambda0_a: 1031.9261,
        velocity_kms: [-200, 0, 200],
        tau: [0.01, 1.05, 0.02],
        flux_true: [0.99, 0.35, 0.98],
        flux_lsf: [0.995, 0.42, 0.985],
        ew_rest_a: 0.145,
        log10_n_cm2: 14.32,
        has_native_n: true,
        dv90_kms: 84.5,
        has_native_v90: true,
        v_centroid_kms: -6.2,
      },
    ],
    ray_pos_ckpc_h: [12500, 18400, 0],
    ray_dir: [0, 0, 1],
    ray_total_dl_ckpc_h: 35000,
    cutout_geometry: {
      b_kpc: 48.2,
      azimuth_deg: 132.5,
      p0_kpc: [32.4, -35.6, -250],
      p1_kpc: [32.4, -35.6, 250],
      full_ray_length_kpc: 51668,
    },
    units: {
      wave: 'Angstrom (observed vacuum)',
      velocity: 'km/s',
      flux: 'normalized (continuum=1)',
      tau: 'dimensionless',
      ew: 'Angstrom (rest-frame)',
      column_density: 'log10(cm^-2)',
      dv90: 'km/s',
      ray_pos: 'ckpc/h',
      b_kpc: 'kpc (physical)',
    },
    ...overrides,
  };
}

function makeSampleSightlines(): TngSightlineEntry[] {
  return [
    {
      ray_index: 42,
      b_kpc: 48.2,
      azimuth_deg: 132.5,
      ray_pos_ckpc_h: [12500, 18400, 0],
      cutout_geometry: {
        b_kpc: 48.2,
        azimuth_deg: 132.5,
        p0_kpc: [32.4, -35.6, -250],
        p1_kpc: [32.4, -35.6, 250],
        full_ray_length_kpc: 51668,
      },
      cached: true,
      lines: {
        OVI_1031: {
          ew_obs_a: 0.145,
          ew_rest_a: 0.145,
          n_cm2: 2.09e14,
          log10_n_cm2: 14.32,
          v90_kms: 84.5,
        },
      },
    },
  ];
}

describe('tngSpectraClient static registry coverage', () => {
  it('covers all 9 instruments, 22 ions, 3 configs, 14 epochs, and 4 simulations', () => {
    assert.equal(FALLBACK_SALSA_SIMULATIONS.length, 4);
    assert.equal(FALLBACK_SALSA_REDSHIFTS.length, 14);
    assert.equal(FALLBACK_SALSA_INSTRUMENTS.length, 9);
    assert.equal(FALLBACK_SALSA_IONS.length, 22);
    assert.equal(FALLBACK_SALSA_CONFIGS.length, 3);
    assert.deepEqual(
      FALLBACK_SALSA_CONFIGS.map((c) => c.key),
      ['n1000d2-fullbox', 'n2000d2-rndfullbox', 'n50d2-rndzoomhalos'],
    );
  });

  it('filters sightline configs per simulation cleanly', () => {
    const clusterConfigs = filterConfigsForSimulation(
      'TNG-Cluster',
      FALLBACK_SALSA_CONFIGS,
      FALLBACK_SALSA_SIMULATIONS,
    );
    assert.deepEqual(
      clusterConfigs.map((c) => c.key),
      ['n50d2-rndzoomhalos'],
    );

    const tng50Configs = filterConfigsForSimulation(
      'TNG50-1',
      FALLBACK_SALSA_CONFIGS,
      FALLBACK_SALSA_SIMULATIONS,
    );
    assert.deepEqual(
      tng50Configs.map((c) => c.key),
      ['n1000d2-fullbox', 'n2000d2-rndfullbox'],
    );
  });

  it('maps SALSA z_tag to TNG snapshot numbers', () => {
    assert.equal(snapForSalsaRedshift('0.0'), 99);
    assert.equal(snapForSalsaRedshift('0.5'), 67);
    assert.equal(snapForSalsaRedshift('2.0'), 33);
    assert.equal(snapForSalsaRedshift('6.0'), 13);
    assert.equal(snapForSalsaRedshift('9.9'), null);
  });
});

describe('tngSpectraClient payload converters', () => {
  it('converts TngSpectrumPayload into IonSpectrum[] with exact units and arrays', () => {
    const payload = makeSamplePayload();
    const spectra = salsaPayloadToIonSpectra(payload);
    assert.equal(spectra.length, 1);
    const sp = spectra[0];
    assert.equal(sp.ionId, 'OVI');
    assert.equal(sp.label, 'O VI 1032');
    assert.equal(sp.band, 'UV');
    assert.equal(sp.wavelengthA, 1031.9261);
    assert.equal(sp.logNTotal, 14.32);
    assert.ok(Math.abs(sp.ewMilliA - 145) < 1e-6);
    assert.deepEqual(Array.from(sp.velocity), [-200, 0, 200]);
    assert.ok(Math.abs(sp.intrinsic[1] - 0.35) < 1e-5);
    assert.ok(Math.abs(sp.noisy[1] - 0.42) < 1e-5);
    assert.equal(sp.components.length, 1);
  });

  it('converts matched sightlines to HostedSightlineEntry with exact 3D cutout endpoints', () => {
    const entries = salsaSightlinesToHostedEntries(makeSampleSightlines(), {
      sim: 'TNG50-1',
      config: 'n1000d2-fullbox',
    });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].id, 'salsa_r42');
    assert.equal(entries[0].b_kpc, 48.2);
    assert.equal(entries[0].azimuth_deg, 132.5);
    assert.deepEqual(entries[0].p0, [32.4, -35.6, -250]);
    assert.deepEqual(entries[0].p1, [32.4, -35.6, 250]);
    assert.equal(entries[0].logN?.OVI_1031, 14.32);
  });

  it('builds dot-free provenance label and PinnedComparisonRef', () => {
    const payload = makeSamplePayload({ cache_hit: true });
    const prov = buildSalsaProvenanceLabel(payload);
    assert.ok(!prov.includes('\u00b7'));
    assert.ok(!prov.includes('\u2022'));
    assert.ok(prov.includes('IllustrisTNG SALSA'));
    assert.ok(prov.includes('TNG50-1'));
    assert.ok(prov.includes('COS-G130M'));
    assert.ok(prov.includes('Ray #42'));

    const ref = salsaPayloadToPinnedRef(payload, makeSampleSightlines());
    assert.equal(ref.bKpc, 48.2);
    assert.equal(ref.scale, 'CGM');
    assert.equal(ref.spectrum?.length, 1);
    assert.equal(ref.catalog.length, 1);

    const summary = formatSalsaLineSummary(payload.lines[0]);
    assert.equal(summary.logNText, '14.32');
    assert.equal(summary.ewText, '145 mA');
    assert.equal(summary.dv90Text, '85 km/s');
    assert.equal(summary.nSource, 'SALSA native N');
  });
});

describe('tngSpectraClient HTTP route wrappers', () => {
  it('calls /api/tng/spectra/catalog, /fetch, /sightlines, /load-local, and /cache with correct methods and headers', async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];
    const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, method, headers, body: typeof init?.body === 'string' ? init.body : undefined });
      return new Response(JSON.stringify({ ok: true, lines: [], sightlines: [], spectra_entries: [], hdf5_files: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    await fetchTngSpectraCatalog({ apiBase: 'http://127.0.0.1:19136', fetchImpl: mockFetch });
    await fetchTngSpectrum(
      { sim: 'TNG50-1', snap: 99, config: 'n1000d2-fullbox', instrument: 'COS-G130M', ion: 'OVI', index: 42 },
      'secret-key-123',
      { apiBase: 'http://127.0.0.1:19136', fetchImpl: mockFetch },
    );
    await fetchTngSightlines(
      { sim: 'TNG50-1', snap: 99, subhalo_pos_ckpc_h: [1000, 2000, 3000], max_b_kpc: 200, limit: 16 },
      'secret-key-123',
      { apiBase: 'http://127.0.0.1:19136', fetchImpl: mockFetch },
    );
    await loadLocalTngSpectra(
      { path: '/tmp/abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_idealized_OVI.hdf5', action: 'inspect' },
      { apiBase: 'http://127.0.0.1:19136', fetchImpl: mockFetch },
    );
    await fetchTngSpectraCache({ apiBase: 'http://127.0.0.1:19136', fetchImpl: mockFetch });

    assert.equal(calls.length, 5);
    assert.equal(calls[0].url, 'http://127.0.0.1:19136/api/tng/spectra/catalog');
    assert.equal(calls[0].method, 'GET');

    assert.equal(calls[1].url, 'http://127.0.0.1:19136/api/tng/spectra/fetch');
    assert.equal(calls[1].method, 'POST');
    assert.equal(calls[1].headers['x-tng-api-key'], 'secret-key-123');
    assert.equal(JSON.parse(calls[1].body!).index, 42);

    assert.equal(calls[2].url, 'http://127.0.0.1:19136/api/tng/spectra/sightlines');
    assert.equal(calls[2].method, 'POST');
    assert.deepEqual(JSON.parse(calls[2].body!).subhalo_pos_ckpc_h, [1000, 2000, 3000]);

    assert.equal(calls[3].url, 'http://127.0.0.1:19136/api/tng/spectra/load-local');
    assert.equal(calls[3].method, 'POST');
    assert.equal(JSON.parse(calls[3].body!).action, 'inspect');

    assert.equal(calls[4].url, 'http://127.0.0.1:19136/api/tng/spectra/cache');
    assert.equal(calls[4].method, 'GET');
  });

  it('surfaces backend error JSON messages cleanly', async () => {
    const mockFetch: typeof fetch = (async () =>
      new Response(JSON.stringify({ error: 'TNG API key required' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    await assert.rejects(
      () =>
        fetchTngSpectrum(
          { sim: 'TNG50-1', snap: 99, ion: 'OVI', index: 'random' },
          '',
          { apiBase: 'http://127.0.0.1:19136', fetchImpl: mockFetch },
        ),
      /TNG API key required/,
    );
  });
});
