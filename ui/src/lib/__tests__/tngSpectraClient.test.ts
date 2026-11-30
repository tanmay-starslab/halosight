import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSalsaProvenanceLabel,
  buildSalsaSpectraOnlyProvenance,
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
  findMatchingCgsSpectrum,
  formatSalsaLineSummary,
  loadLocalTngSpectra,
  resolveSalsaPickRequest,
  salsaPayloadToIonSpectra,
  salsaPayloadToPinnedRef,
  salsaSightlinesToHostedEntries,
  snapForSalsaRedshift,
  type TemetConvertedLine,
  type TngSightlineEntry,
  type TngSpectrumPayload,
} from '../tngSpectraClient';
import type { IonSpectrum } from '../../types';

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

function makeCgsIonSpectrum(ionId: string, label: string, logNTotal = 14.1): IonSpectrum {
  return {
    ionId,
    label,
    band: 'UV',
    wavelengthA: 1031.93,
    velocity: new Float32Array([-100, 0, 100]),
    intrinsic: new Float32Array([1, 0.5, 1]),
    noisy: new Float32Array([1, 0.52, 1]),
    voigtFit: new Float32Array([1, 0.5, 1]),
    logNTotal,
    ewMilliA: 120,
    components: [],
  };
}

function makeLine(overrides: Partial<TemetConvertedLine>): TemetConvertedLine {
  return {
    line_name: 'OI_1302',
    ion_key: 'OI',
    cgs_ion: null,
    lambda0_a: 1302.1685,
    velocity_kms: [-100, 0, 100],
    tau: [0, 0.5, 0],
    flux_true: [1, 0.6, 1],
    flux_lsf: [1, 0.65, 1],
    ew_rest_a: 0.08,
    log10_n_cm2: 14.0,
    has_native_n: true,
    dv90_kms: 45,
    has_native_v90: true,
    v_centroid_kms: 0,
    ...overrides,
  };
}

describe('PR #428 must-fix guards and helpers', () => {
  it('matches SALSA ions strictly by exact ion identity (O I != O VI, N II != N V, C I != C IV, S III != Si II)', () => {
    const cgsSpectra: IonSpectrum[] = [
      makeCgsIonSpectrum('OVI', 'O VI 1032', 14.4),
      makeCgsIonSpectrum('NV', 'N V 1239', 13.8),
      makeCgsIonSpectrum('NeVIII', 'Ne VIII 770', 13.6),
      makeCgsIonSpectrum('CIV', 'C IV 1548', 14.2),
      makeCgsIonSpectrum('CII', 'C II 1335', 14.5),
      makeCgsIonSpectrum('SiII', 'Si II 1260', 13.9),
      makeCgsIonSpectrum('SiIV', 'Si IV 1394', 13.7),
    ];

    // Absent ions must NEVER match another ionization state or element sharing a prefix
    assert.equal(
      findMatchingCgsSpectrum(cgsSpectra, makeLine({ line_name: 'OI_1302', ion_key: 'OI', cgs_ion: null })),
      undefined,
    );
    assert.equal(
      findMatchingCgsSpectrum(cgsSpectra, makeLine({ line_name: 'NII_1084', ion_key: 'NII', cgs_ion: null })),
      undefined,
    );
    assert.equal(
      findMatchingCgsSpectrum(cgsSpectra, makeLine({ line_name: 'CI_1657', ion_key: 'CI', cgs_ion: null })),
      undefined,
    );
    assert.equal(
      findMatchingCgsSpectrum(cgsSpectra, makeLine({ line_name: 'SIII_1190', ion_key: 'SIII', cgs_ion: null })),
      undefined,
    );

    // Exact matches MUST succeed via cgs_ion, ion_key, or exact Element RomanNumeral label
    const oviMatch = findMatchingCgsSpectrum(
      cgsSpectra,
      makeLine({ line_name: 'OVI_1031', ion_key: 'OVI', cgs_ion: 'OVI' }),
    );
    assert.equal(oviMatch?.ionId, 'OVI');

    const siivMatch = findMatchingCgsSpectrum(
      cgsSpectra,
      makeLine({ line_name: 'SiIV_1393', ion_key: 'SiIV', cgs_ion: null }),
    );
    assert.equal(siivMatch?.ionId, 'SiIV');
  });

  it('guards nearest sightline picker in spectra_only and when no active cutout position exists', () => {
    const inSpectraOnly = resolveSalsaPickRequest({
      loadMode: 'spectra_only',
      pickMode: 'nearest',
      rayIndexInput: '0',
      activeCutoutPosCkpcH: [12000, 18000, 24000],
    });
    assert.equal(inSpectraOnly.ok, false);
    assert.match(inSpectraOnly.error ?? '', /Spectra Only/i);

    const noCutoutPos = resolveSalsaPickRequest({
      loadMode: 'cutout_and_spectra',
      pickMode: 'nearest',
      rayIndexInput: '0',
      activeCutoutPosCkpcH: null,
    });
    assert.equal(noCutoutPos.ok, false);
    assert.match(noCutoutPos.error ?? '', /Load a cutout first/i);

    const withCutoutPos = resolveSalsaPickRequest({
      loadMode: 'cutout_and_spectra',
      pickMode: 'nearest',
      rayIndexInput: '0',
      activeCutoutPosCkpcH: [12000, 18000, 24000],
    });
    assert.equal(withCutoutPos.ok, true);
    assert.equal(withCutoutPos.index, 'nearest');
    assert.deepEqual(withCutoutPos.subhaloPos, [12000, 18000, 24000]);

    const byIndex = resolveSalsaPickRequest({
      loadMode: 'spectra_only',
      pickMode: 'index',
      rayIndexInput: '42',
      activeCutoutPosCkpcH: null,
    });
    assert.equal(byIndex.ok, true);
    assert.equal(byIndex.index, 42);
  });

  it('builds spectra_only provenance with IllustrisTNG SALSA and omits unrelated Atlas b_kpc', () => {
    const payload = makeSamplePayload({
      sim: 'TNG50-1',
      z_tag: '0.0',
      instrument: 'COS-G130M',
      ray_index: 0,
      cache_hit: false,
      source: 'local_hdf5',
    });
    const prov = buildSalsaSpectraOnlyProvenance(payload);
    assert.equal(prov.badgeText, 'IllustrisTNG SALSA');
    const joined = prov.segments.join(' | ');
    assert.ok(joined.includes('TNG50-1 z=0.0'));
    assert.ok(joined.includes('COS-G130M'));
    assert.ok(joined.includes('Ray #0'));
    assert.ok(joined.includes('Local HDF5'));
    assert.ok(!joined.includes('b ='));
    assert.ok(!joined.includes('kpc'));
    assert.ok(!joined.includes('\u00b7'));
    assert.ok(!joined.includes('\u2022'));
  });
});
