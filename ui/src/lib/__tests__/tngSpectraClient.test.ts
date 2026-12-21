import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  buildSalsaProvenanceLabel,
  buildSalsaSpectraOnlyProvenance,
  classifyTngHttpError,
  exportTngSightlines,
  FALLBACK_SALSA_CATALOG,
  FALLBACK_SALSA_CONFIGS,
  FALLBACK_SALSA_INSTRUMENTS,
  FALLBACK_SALSA_IONS,
  FALLBACK_SALSA_REDSHIFTS,
  FALLBACK_SALSA_SIMULATIONS,
  fetchTngSightlines,
  fetchTngSpectraCache,
  fetchTngSpectraCatalog,
  fetchTngSpectraFiles,
  fetchTngSpectrum,
  fetchWithRetryBackoff,
  filterConfigsForSimulation,
  filterIntegralFieldsForSimulation,
  filterSalsaHostedFiles,
  findMatchingCgsSpectrum,
  formatArchiveProgress,
  formatSalsaLineSummary,
  loadLocalTngSpectra,
  matchesSalsaArchiveSelection,
  matchesSalsaSightlineContext,
  parseContentDispositionFilename,
  pollTngArchiveDownload,
  resolveActiveCutoutPosForSelection,
  resolveEffectiveSalsaLocalPath,
  resolveReusableMatchedSightlines,
  resolveSalsaPickRequest,
  resolveSimulationSelectionForLoadMode,
  salsaArchiveSelectionKey,
  salsaPayloadToIonSpectra,
  salsaPayloadToPinnedRef,
  salsaSightlinesToHostedEntries,
  shouldAutoPopulateSalsaLocalPath,
  shouldClearSalsaLocalPathOnSelectionChange,
  snapForSalsaRedshift,
  startTngArchiveDownload,
  type ActiveTngCutoutPos,
  type SalsaArchiveSelection,
  type SalsaSightlineMatchContext,
  type TemetConvertedLine,
  type TngArchiveDownloadJob,
  type TngSightlineEntry,
  type TngSpectraFileEntry,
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
  it('covers all 9 instruments, 22 ions, 3 configs, 15 epochs, and 4 simulations', () => {
    assert.equal(FALLBACK_SALSA_SIMULATIONS.length, 4);
    assert.equal(FALLBACK_SALSA_REDSHIFTS.length, 15);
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

function makeArchiveJob(overrides?: Partial<TngArchiveDownloadJob>): TngArchiveDownloadJob {
  return {
    job_id: 'tng-archive-1',
    filename: 'abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_COS-G130M_OVI.hdf5',
    sim: 'TNG50-1',
    snapshot: 99,
    redshift: 0.0,
    z_tag: '0.0',
    config: 'n1000d2-fullbox',
    instrument: 'COS-G130M',
    ion: 'OVI',
    integral_field: null,
    status: 'downloading',
    bytes_downloaded: 12 * 1024 * 1024,
    total_bytes: 48 * 1024 * 1024,
    max_bytes: 2 * 1024 * 1024 * 1024,
    cache_hit: false,
    local_path: null,
    error: null,
    created_unix_s: 1700000000,
    updated_unix_s: 1700000005,
    ...overrides,
  };
}

describe('Phase 4 archive download polling and sightline export helpers', () => {
  it('starts archive download with x-tng-api-key header and polls status until completion', async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];
    const responses: TngArchiveDownloadJob[] = [
      makeArchiveJob({ status: 'pending', bytes_downloaded: 0 }),
      makeArchiveJob({ status: 'downloading', bytes_downloaded: 24 * 1024 * 1024 }),
      makeArchiveJob({
        status: 'completed',
        bytes_downloaded: 48 * 1024 * 1024,
        local_path: '/tmp/cache/tng-spectra/abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_COS-G130M_OVI.hdf5',
      }),
    ];
    let idx = 0;

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, method, headers, body: typeof init?.body === 'string' ? init.body : undefined });
      const payload = responses[idx++];
      return new Response(JSON.stringify(payload), {
        status: idx === 1 ? 202 : 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const started = await startTngArchiveDownload(
      { sim: 'TNG50-1', snap: 99, config: 'n1000d2-fullbox', instrument: 'COS-G130M', ion: 'OVI' },
      'phase4-secret-key',
      { apiBase: 'http://127.0.0.1:19148', fetchImpl: mockFetch },
    );
    assert.equal(started.job_id, 'tng-archive-1');
    assert.equal(started.status, 'pending');

    const mid = await pollTngArchiveDownload(started.job_id, {
      apiBase: 'http://127.0.0.1:19148',
      fetchImpl: mockFetch,
    });
    assert.equal(mid.status, 'downloading');
    assert.equal(mid.bytes_downloaded, 24 * 1024 * 1024);

    const done = await pollTngArchiveDownload(started.job_id, {
      apiBase: 'http://127.0.0.1:19148',
      fetchImpl: mockFetch,
    });
    assert.equal(done.status, 'completed');
    assert.ok(done.local_path?.endsWith('.hdf5'));

    assert.equal(calls.length, 3);
    assert.equal(calls[0].url, 'http://127.0.0.1:19148/api/tng/spectra/download-archive');
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].headers['x-tng-api-key'], 'phase4-secret-key');
    assert.equal(calls[1].url, 'http://127.0.0.1:19148/api/tng/spectra/download-archive/tng-archive-1');
    assert.equal(calls[1].method, 'GET');
    assert.equal(calls[1].headers['x-tng-api-key'], undefined);
  });

  it('surfaces archive download capacity / not-found errors and rejects blank job IDs', async () => {
    const mock429: typeof fetch = (async () =>
      new Response(JSON.stringify({ error: 'Too many concurrent TNG archive downloads in flight (2/2).' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    await assert.rejects(
      () =>
        startTngArchiveDownload(
          { sim: 'TNG50-1', snap: 99, ion: 'OVI' },
          'k',
          { apiBase: 'http://127.0.0.1:19148', fetchImpl: mock429 },
        ),
      /Too many concurrent TNG archive downloads/,
    );

    const mock404: typeof fetch = (async () =>
      new Response(JSON.stringify({ error: 'Archive download job `missing` not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    await assert.rejects(
      () =>
        pollTngArchiveDownload('missing', {
          apiBase: 'http://127.0.0.1:19148',
          fetchImpl: mock404,
        }),
      /not found/,
    );

    await assert.rejects(() => pollTngArchiveDownload('   '), /job ID is required/i);
  });

  it('formats archive progress cleanly across states without dot separators', () => {
    const dl = formatArchiveProgress(makeArchiveJob({ status: 'downloading', bytes_downloaded: 12 * 1024 * 1024, total_bytes: 48 * 1024 * 1024 }));
    assert.equal(dl.statusLabel, 'Downloading');
    assert.equal(dl.percent, 25);
    assert.equal(dl.isTerminal, false);
    assert.equal(dl.bytesText, '12.0 MB / 48.0 MB (25%)');
    assert.ok(!dl.summaryText.includes('\u00b7'));
    assert.ok(!dl.summaryText.includes('\u2022'));

    const unknownTotal = formatArchiveProgress(makeArchiveJob({ status: 'downloading', bytes_downloaded: 5 * 1024 * 1024, total_bytes: null }));
    assert.equal(unknownTotal.percent, null);
    assert.equal(unknownTotal.bytesText, '5.0 MB downloaded');

    const cached = formatArchiveProgress(makeArchiveJob({ status: 'completed', cache_hit: true, bytes_downloaded: 48 * 1024 * 1024 }));
    assert.equal(cached.statusLabel, 'Cached');
    assert.equal(cached.percent, 100);
    assert.equal(cached.isTerminal, true);

    const failed = formatArchiveProgress(makeArchiveJob({ status: 'failed', error: 'Upstream 502' }));
    assert.equal(failed.statusLabel, 'Failed');
    assert.equal(failed.isTerminal, true);
    assert.match(failed.summaryText, /Upstream 502/);
  });

  it('sanitizes Content-Disposition filenames and falls back on empty or unsafe values', () => {
    assert.equal(
      parseContentDispositionFilename('attachment; filename="tng_salsa_sightlines_TNG50-1_z0.0.csv"', 'fallback.csv'),
      'tng_salsa_sightlines_TNG50-1_z0.0.csv',
    );
    assert.equal(parseContentDispositionFilename(null, 'fallback.csv'), 'fallback.csv');
    assert.equal(parseContentDispositionFilename('attachment; filename=""', 'fallback.csv'), 'fallback.csv');
    assert.equal(parseContentDispositionFilename('attachment; filename="   "', 'fallback.csv'), 'fallback.csv');
    assert.equal(parseContentDispositionFilename('attachment; filename="../../etc/passwd"', 'fallback.csv'), 'passwd');
    assert.equal(
      parseContentDispositionFilename('attachment; filename="dir\\evil\r\n.csv"', 'fallback.csv'),
      'evil.csv',
    );
    assert.equal(
      parseContentDispositionFilename('attachment; filename=".hidden.csv"', 'fallback.csv'),
      'hidden.csv',
    );
    assert.equal(parseContentDispositionFilename('attachment; filename=".."', 'fallback.csv'), 'fallback.csv');
    assert.equal(parseContentDispositionFilename('attachment; filename="..."', 'fallback.csv'), 'fallback.csv');
    assert.equal(parseContentDispositionFilename('attachment; filename="dir/"', 'fallback.csv'), 'fallback.csv');
    assert.equal(
      parseContentDispositionFilename('attachment; filename="bad<>:|?*.csv"', 'fallback.csv'),
      'bad.csv',
    );
    assert.equal(
      parseContentDispositionFilename('attachment; filename="<>:|?*"', 'fallback.csv'),
      'fallback.csv',
    );
    assert.equal(
      parseContentDispositionFilename('attachment; filename="foo..bar.csv"', 'fallback.csv'),
      'foo.bar.csv',
    );
  });

  it('exports sightlines as CSV and JSON with Content-Disposition filename parsing and error handling', async () => {
    assert.equal(
      parseContentDispositionFilename('attachment; filename="tng_salsa_sightlines_TNG50-1_z0.0.csv"', 'fallback.csv'),
      'tng_salsa_sightlines_TNG50-1_z0.0.csv',
    );
    assert.equal(parseContentDispositionFilename(null, 'fallback.csv'), 'fallback.csv');

    const sightlines = makeSampleSightlines();
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];

    const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'POST';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const bodyStr = typeof init?.body === 'string' ? init.body : undefined;
      calls.push({ url, method, headers, body: bodyStr });
      const parsed = bodyStr ? (JSON.parse(bodyStr) as { format?: string }) : {};
      if (parsed.format === 'json') {
        const jsonDoc = {
          sim: 'TNG50-1',
          snapshot: 99,
          redshift: 0.0,
          z_tag: '0.0',
          config: 'n1000d2-fullbox',
          matching_mode: 'provided',
          summary: {
            total_sightlines: 1,
            min_b_kpc: 48.2,
            median_b_kpc: 48.2,
            max_b_kpc: 48.2,
            per_line: [
              {
                line_name: 'OVI_1031',
                n_sightlines_with_line: 1,
                ew_rest_a_median: 0.145,
                ew_rest_a_mean: 0.145,
                log10_n_cm2_median: 14.32,
                log10_n_cm2_mean: 14.32,
                v90_kms_median: 84.5,
                v90_kms_mean: 84.5,
              },
            ],
          },
          sightlines,
        };
        return new Response(JSON.stringify(jsonDoc), {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': 'attachment; filename="tng_salsa_sightlines_TNG50-1_z0.0.json"',
          },
        });
      }
      return new Response('ray_index,b_kpc,azimuth_deg\n42,48.2,132.5\n', {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="tng_salsa_sightlines_TNG50-1_z0.0.csv"',
        },
      });
    }) as typeof fetch;

    const csvRes = await exportTngSightlines(
      { format: 'csv', sim: 'TNG50-1', snap: 99, sightlines },
      'export-secret-key',
      { apiBase: 'http://127.0.0.1:19148', fetchImpl: mockFetch },
    );
    assert.equal(csvRes.format, 'csv');
    assert.equal(csvRes.filename, 'tng_salsa_sightlines_TNG50-1_z0.0.csv');
    assert.equal(csvRes.json, null);
    assert.ok(csvRes.text.includes('ray_index,b_kpc,azimuth_deg'));

    const jsonRes = await exportTngSightlines(
      { format: 'json', sim: 'TNG50-1', snap: 99, sightlines },
      'export-secret-key',
      { apiBase: 'http://127.0.0.1:19148', fetchImpl: mockFetch },
    );
    assert.equal(jsonRes.format, 'json');
    assert.equal(jsonRes.filename, 'tng_salsa_sightlines_TNG50-1_z0.0.json');
    assert.equal(jsonRes.json?.summary.total_sightlines, 1);
    assert.equal(jsonRes.json?.sightlines[0].ray_index, 42);

    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'http://127.0.0.1:19148/api/tng/spectra/export-sightlines');
    assert.equal(calls[0].headers['x-tng-api-key'], 'export-secret-key');

    const mockErr: typeof fetch = (async () =>
      new Response(JSON.stringify({ error: 'Provide either `sightlines` or (`sim` and `subhalo_pos_ckpc_h`) to export' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    await assert.rejects(
      () =>
        exportTngSightlines(
          { format: 'csv', sim: 'TNG50-1' },
          '',
          { apiBase: 'http://127.0.0.1:19148', fetchImpl: mockErr },
        ),
      /Provide either `sightlines`/,
    );
  });

  it('exposes full 4-sim, 3-config, 14-z, 9-instrument, 22-ion, and DM/FRM catalog + 404 recovery', async () => {
    const {
      FALLBACK_SALSA_CATALOG,
      TngSpectraNotFoundError,
      preferredSimulationForConfig,
      zTagForSalsaSnapshot,
    } = await import('../tngSpectraClient');

    assert.deepEqual(
      FALLBACK_SALSA_CATALOG.simulations.map((s) => s.name),
      ['TNG50-1', 'Eagle100-1', 'Simba100-1', 'TNG-Cluster'],
    );
    assert.deepEqual(
      FALLBACK_SALSA_CATALOG.sightline_configs.map((c) => c.key),
      ['n1000d2-fullbox', 'n2000d2-rndfullbox', 'n50d2-rndzoomhalos'],
    );
    assert.equal(FALLBACK_SALSA_CATALOG.redshifts.length, 15);
    assert.equal(FALLBACK_SALSA_CATALOG.instruments.length, 9);
    assert.equal(FALLBACK_SALSA_CATALOG.ions.length, 22);
    assert.deepEqual(
      FALLBACK_SALSA_CATALOG.integral_fields.map((f) => f.key),
      ['dm', 'frm'],
    );

    assert.equal(preferredSimulationForConfig('n50d2-rndzoomhalos', 'TNG50-1'), 'TNG-Cluster');
    assert.equal(preferredSimulationForConfig('n2000d2-rndfullbox', 'Eagle100-1'), 'TNG50-1');
    assert.equal(preferredSimulationForConfig('n1000d2-fullbox', 'Simba100-1'), 'Simba100-1');

    assert.equal(zTagForSalsaSnapshot(99), '0.0');
    assert.equal(zTagForSalsaSnapshot(59), '0.7');
    assert.equal(zTagForSalsaSnapshot(13), '6.0');

    const mock404Fetch: typeof fetch = (async () =>
      new Response(
        JSON.stringify({
          error: 'SALSA file not hosted',
          requested_filename: 'abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_COS-G130M_OVI.hdf5',
          available_files: [
            {
              filename: 'abs_spectra_TNG50-1_z0.1_n1000d2-fullbox_COS-G130M_OVI.hdf5',
              sim: 'TNG50-1',
              z_tag: '0.1',
              redshift: 0.1,
              snapshot: 91,
              config: 'n1000d2-fullbox',
              instrument: 'COS-G130M',
              ion: 'OVI',
              ext: 'hdf5',
              is_integral: false,
              url: null,
              size_bytes: null,
              cached_locally: false,
              local_path: null,
            },
          ],
        }),
        { status: 404, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    await assert.rejects(
      () =>
        fetchTngSpectrum(
          { sim: 'TNG50-1', snap: 99, instrument: 'COS-G130M', ion: 'OVI', index: 0 },
          'key',
          { apiBase: 'http://127.0.0.1:19148', fetchImpl: mock404Fetch },
        ),
      (err: unknown) => {
        assert.ok(err instanceof TngSpectraNotFoundError);
        assert.equal(
          err.requestedFilename,
          'abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_COS-G130M_OVI.hdf5',
        );
        assert.equal(err.availableFiles.length, 1);
        assert.equal(err.availableFiles[0].z_tag, '0.1');
        return true;
      },
    );
  });
});

describe('PR #502 review fixes: simulation mode gating, integral filtering, full file browser & WCAG row target', () => {
  it('excludes spectra-only partner simulations (Eagle100-1, Simba100-1) in cutout_only and cutout_and_spectra modes', () => {
    const cutoutSims = [
      { name: 'TNG50-1' },
      { name: 'TNG100-1' },
      { name: 'TNG300-1' },
      { name: 'TNG-Cluster' },
    ];

    for (const mode of ['cutout_only', 'cutout_and_spectra'] as const) {
      const fromPartner = resolveSimulationSelectionForLoadMode(
        mode,
        cutoutSims,
        FALLBACK_SALSA_SIMULATIONS,
        'Eagle100-1',
      );
      assert.equal(fromPartner.mode, 'cutout');
      assert.ok(!fromPartner.allowedNames.includes('Eagle100-1'));
      assert.ok(!fromPartner.allowedNames.includes('Simba100-1'));
      assert.equal(fromPartner.selectedSim, 'TNG50-1');

      const fromValid = resolveSimulationSelectionForLoadMode(
        mode,
        cutoutSims,
        FALLBACK_SALSA_SIMULATIONS,
        'TNG-Cluster',
      );
      assert.equal(fromValid.selectedSim, 'TNG-Cluster');
    }

    const spectraOnly = resolveSimulationSelectionForLoadMode(
      'spectra_only',
      cutoutSims,
      FALLBACK_SALSA_SIMULATIONS,
      'Simba100-1',
    );
    assert.equal(spectraOnly.mode, 'spectra_only');
    assert.deepEqual(spectraOnly.allowedNames, [
      'TNG50-1',
      'Eagle100-1',
      'Simba100-1',
      'TNG-Cluster',
    ]);
    assert.equal(spectraOnly.selectedSim, 'Simba100-1');

    const spectraFallback = resolveSimulationSelectionForLoadMode(
      'spectra_only',
      cutoutSims,
      FALLBACK_SALSA_SIMULATIONS,
      'TNG100-1',
    );
    assert.equal(spectraFallback.selectedSim, 'TNG50-1');
  });

  it('filters integral fields per simulation and returns empty when a simulation hosts no integrals', () => {
    const allFields = FALLBACK_SALSA_CATALOG.integral_fields;
    assert.deepEqual(
      filterIntegralFieldsForSimulation('TNG50-1', allFields).map((f) => f.key),
      ['dm', 'frm'],
    );
    assert.deepEqual(
      filterIntegralFieldsForSimulation('Eagle100-1', allFields).map((f) => f.key),
      ['dm'],
    );
    assert.deepEqual(
      filterIntegralFieldsForSimulation('Simba100-1', allFields).map((f) => f.key),
      ['dm'],
    );
    assert.deepEqual(filterIntegralFieldsForSimulation('TNG-Cluster', allFields), []);
    assert.deepEqual(filterIntegralFieldsForSimulation('TNG100-1', allFields), []);

    const tabSrc = readFileSync(resolve(process.cwd(), 'src/components/TngApiTab.ts'), 'utf8');
    assert.ok(
      tabSrc.includes('this.salsaIntegralFieldSelect.disabled = busy || this.archivePolling || noIntegrals'),
      'setBusy must keep salsaIntegralFieldSelect disabled when no integrals are supported',
    );
    assert.ok(
      tabSrc.includes('this.salsaDownloadIntegralBtn.disabled = busy || this.archivePolling || noIntegrals'),
      'setBusy must keep salsaDownloadIntegralBtn disabled when no integrals are supported',
    );
    assert.ok(
      tabSrc.includes('this.salsaIntegralFieldSelect.disabled = this.busy || noIntegrals'),
      'stopArchivePolling must keep salsaIntegralFieldSelect disabled when no integrals are supported',
    );
    assert.ok(
      tabSrc.includes('this.salsaDownloadIntegralBtn.disabled = this.busy || noIntegrals'),
      'stopArchivePolling must keep salsaDownloadIntegralBtn disabled when no integrals are supported',
    );
  });

  it('exposes all hosted SALSA files without silent 60-item truncation and supports multi-token filtering', () => {
    const entries: TngSpectraFileEntry[] = [];
    for (let i = 0; i < 120; i += 1) {
      entries.push({
        filename: `abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_idealized_ION${i}.hdf5`,
        sim: 'TNG50-1',
        z_tag: '0.0',
        redshift: 0.0,
        snapshot: 99,
        config: 'n1000d2-fullbox',
        instrument: 'idealized',
        ion: `ION${i}`,
        ext: 'hdf5',
        is_integral: false,
        url: null,
        size_bytes: null,
        cached_locally: false,
        local_path: null,
      });
    }
    entries.push({
      filename: 'integral_dm_TNG50-1_z0.5_n1000d2-fullbox.hdf5',
      sim: 'TNG50-1',
      z_tag: '0.5',
      redshift: 0.5,
      snapshot: 67,
      config: 'n1000d2-fullbox',
      instrument: 'integral',
      ion: 'dm',
      ext: 'hdf5',
      is_integral: true,
      url: null,
      size_bytes: null,
      cached_locally: true,
      local_path: '/cache/integral_dm.hdf5',
    });
    entries.push({
      filename: 'integral_frm_TNG50-1_z2.0_n2000d2-rndfullbox.hdf5',
      sim: 'TNG50-1',
      z_tag: '2.0',
      redshift: 2.0,
      snapshot: 33,
      config: 'n2000d2-rndfullbox',
      instrument: 'integral',
      ion: 'frm',
      ext: 'hdf5',
      is_integral: true,
      url: null,
      size_bytes: null,
      cached_locally: false,
      local_path: null,
    });

    assert.equal(filterSalsaHostedFiles(entries, '').length, 122);
    assert.deepEqual(
      filterSalsaHostedFiles(entries, 'z=0.5 dm').map((f) => f.filename),
      ['integral_dm_TNG50-1_z0.5_n1000d2-fullbox.hdf5'],
    );
    assert.deepEqual(
      filterSalsaHostedFiles(entries, 'integral frm').map((f) => f.filename),
      ['integral_frm_TNG50-1_z2.0_n2000d2-rndfullbox.hdf5'],
    );
    assert.equal(filterSalsaHostedFiles(entries, 'nonexistent-token').length, 0);

    const tabSrc = readFileSync(resolve(process.cwd(), 'src/components/TngApiTab.ts'), 'utf8');
    assert.ok(!tabSrc.includes('files.slice(0, 60)'), 'must not silently truncate hosted files at 60');
    assert.ok(tabSrc.includes('tng-salsa-files-filter'), 'must render hosted-files filter input');
  });

  it('meets WCAG 2.2 AA 24px minimum target height on .tng-salsa-file-item', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/hdf5-modal.css'), 'utf8');
    const match = css.match(/\.tng-salsa-file-item\s*\{([^}]+)\}/);
    assert.ok(match, '.tng-salsa-file-item rule must exist in hdf5-modal.css');
    const body = match[1];
    assert.ok(body.includes('min-height: 24px'), '.tng-salsa-file-item must set min-height: 24px');
    assert.ok(body.includes('display: flex'), '.tng-salsa-file-item must use flex layout');
    assert.ok(body.includes('align-items: center'), '.tng-salsa-file-item must vertically center text');
  });
});

describe('PR #459 follow-up: stale SALSA local path and matched sightline invalidation', () => {
  const baseSelection: SalsaArchiveSelection = {
    sim: 'TNG50-1',
    snap: 99,
    config: 'n1000d2-fullbox',
    instrument: 'COS-G130M',
    ion: 'OVI',
  };

  it('only auto-populates local_path when the finished spectra archive matches the current selection', () => {
    const completedJob = {
      local_path: '/cache/abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_COS-G130M_OVI.hdf5',
      integral_field: null,
    };

    assert.equal(
      shouldAutoPopulateSalsaLocalPath(completedJob, baseSelection, { ...baseSelection }),
      true,
    );
    assert.equal(
      matchesSalsaArchiveSelection(baseSelection, { ...baseSelection }),
      true,
    );
    assert.equal(
      salsaArchiveSelectionKey(baseSelection),
      'TNG50-1|99|n1000d2-fullbox|COS-G130M|OVI',
    );

    // Changing any of simulation, snapshot, config, instrument, or ion during download blocks auto-populate
    const changedSelections: SalsaArchiveSelection[] = [
      { ...baseSelection, sim: 'TNG100-1' },
      { ...baseSelection, snap: 67 },
      { ...baseSelection, config: 'n2000d2-rndfullbox' },
      { ...baseSelection, instrument: 'idealized' },
      { ...baseSelection, ion: 'CIV' },
    ];
    for (const changed of changedSelections) {
      assert.equal(
        shouldAutoPopulateSalsaLocalPath(completedJob, baseSelection, changed),
        false,
      );
    }

    // Integral downloads and empty local paths must not populate the spectra local-path input
    assert.equal(
      shouldAutoPopulateSalsaLocalPath(
        { local_path: '/cache/integral_dm.hdf5', integral_field: 'dm' },
        baseSelection,
        baseSelection,
      ),
      false,
    );
    assert.equal(
      shouldAutoPopulateSalsaLocalPath(
        { local_path: '   ', integral_field: null },
        baseSelection,
        baseSelection,
      ),
      false,
    );
    assert.equal(
      shouldAutoPopulateSalsaLocalPath(completedJob, null, baseSelection),
      false,
    );
  });

  it('suppresses auto-populated local_path when the target request selection differs', () => {
    const path = '/cache/abs_spectra_TNG50-1_z0.0_n1000d2-fullbox_COS-G130M_OVI.hdf5';
    assert.equal(resolveEffectiveSalsaLocalPath(path, baseSelection, baseSelection), path);
    assert.equal(
      resolveEffectiveSalsaLocalPath(path, baseSelection, { ...baseSelection, ion: 'MgII' }),
      undefined,
    );
    assert.equal(
      resolveEffectiveSalsaLocalPath(path, baseSelection, { ...baseSelection, sim: 'TNG100-1' }),
      undefined,
    );
    // Manually entered (unbound) path is still forwarded when non-empty
    assert.equal(
      resolveEffectiveSalsaLocalPath(`  ${path}  `, null, { ...baseSelection, ion: 'MgII' }),
      path,
    );
    assert.equal(resolveEffectiveSalsaLocalPath('   ', null, baseSelection), undefined);
  });

  it('invalidates cached matched sightlines when selection or active cutout position changes', () => {
    const sightlines = makeSampleSightlines();
    const matchedCtx: SalsaSightlineMatchContext = {
      ...baseSelection,
      subhaloPosCkpcH: [12500, 18400, 1000],
    };

    assert.equal(matchesSalsaSightlineContext(matchedCtx, { ...matchedCtx }), true);
    assert.deepEqual(
      resolveReusableMatchedSightlines(sightlines, matchedCtx, {
        ...matchedCtx,
        subhaloPosCkpcH: [12500, 18400, 1000],
      }),
      sightlines,
    );

    // Changing sim, snap, config, instrument, ion, or active cutout pos invalidates reuse
    const staleContexts: SalsaSightlineMatchContext[] = [
      { ...matchedCtx, sim: 'TNG100-1' },
      { ...matchedCtx, snap: 67 },
      { ...matchedCtx, config: 'n2000d2-rndfullbox' },
      { ...matchedCtx, instrument: 'idealized' },
      { ...matchedCtx, ion: 'HI' },
      { ...matchedCtx, subhaloPosCkpcH: [9999, 18400, 1000] },
      { ...matchedCtx, subhaloPosCkpcH: null },
    ];
    for (const ctx of staleContexts) {
      assert.equal(resolveReusableMatchedSightlines(sightlines, matchedCtx, ctx), null);
    }

    // Empty sightlines or missing stored context must not be reused
    assert.equal(resolveReusableMatchedSightlines([], matchedCtx, matchedCtx), null);
    assert.equal(resolveReusableMatchedSightlines(sightlines, null, matchedCtx), null);
  });

  it('binds active cutout position to its (sim, snap) so export never rematches across simulations/snapshots', () => {
    const active: ActiveTngCutoutPos = {
      sim: 'TNG100-1',
      snap: 67,
      posCkpcH: [12500, 18400, 1000],
    };

    assert.deepEqual(
      resolveActiveCutoutPosForSelection(active, { sim: 'TNG100-1', snap: 67 }),
      [12500, 18400, 1000],
    );
    // Different simulation or snapshot must NOT reuse the active cutout's coordinates
    assert.equal(
      resolveActiveCutoutPosForSelection(active, { sim: 'TNG50-1', snap: 67 }),
      null,
    );
    assert.equal(
      resolveActiveCutoutPosForSelection(active, { sim: 'TNG100-1', snap: 99 }),
      null,
    );
    assert.equal(
      resolveActiveCutoutPosForSelection(null, { sim: 'TNG100-1', snap: 67 }),
      null,
    );
  });

  it('clears auto-populated local_path on selection change while preserving manually entered paths', () => {
    assert.equal(
      shouldClearSalsaLocalPathOnSelectionChange(baseSelection, { ...baseSelection, ion: 'CIV' }),
      true,
    );
    assert.equal(
      shouldClearSalsaLocalPathOnSelectionChange(baseSelection, { ...baseSelection, sim: 'TNG100-1' }),
      true,
    );
    assert.equal(
      shouldClearSalsaLocalPathOnSelectionChange(baseSelection, { ...baseSelection }),
      false,
    );
    // Unbound (manually typed) path must NOT be cleared on selection change
    assert.equal(
      shouldClearSalsaLocalPathOnSelectionChange(null, { ...baseSelection, ion: 'CIV' }),
      false,
    );
  });

  it('wires selection invalidation and cutout context checks into TngApiTab', () => {
    const tabSrc = readFileSync(resolve(process.cwd(), 'src/components/TngApiTab.ts'), 'utf8');
    assert.ok(
      tabSrc.includes('this.salsaInstrumentSelect.addEventListener(\'change\''),
      'TngApiTab must listen for instrument changes to invalidate stale local_path/sightlines',
    );
    assert.ok(
      tabSrc.includes('this.salsaIonSelect.addEventListener(\'change\''),
      'TngApiTab must listen for ion changes to invalidate stale local_path/sightlines',
    );
    assert.ok(
      tabSrc.includes('shouldAutoPopulateSalsaLocalPath('),
      'finishArchiveDownload must gate local_path auto-population on selection match',
    );
    assert.ok(
      tabSrc.includes('resolveReusableMatchedSightlines('),
      'handleExportSalsaSightlines must verify sightline match context before reusing cached sightlines',
    );
    assert.ok(
      tabSrc.includes('this.syncSimSnapSelectors(item.sim, item.snap)'),
      'cached cutout open/refetch handlers must sync sim/snap selectors',
    );
    assert.ok(
      tabSrc.includes('this.setActiveCutoutPos(item.sim, item.snap, item.meta?.pos_ckpc_h ?? null)'),
      'opening a cached cutout must bind active cutout pos to (sim, snap) and invalidate sightlines',
    );
    assert.ok(
      tabSrc.includes('this.setActiveCutoutPos(res.sim, res.snap, res.meta?.pos_ckpc_h ?? null)'),
      'fetching a new cutout must bind active cutout pos to (sim, snap) and invalidate sightlines',
    );
    assert.ok(
      tabSrc.includes('resolveActiveCutoutPosForSelection(this.activeCutoutPos, selection)') ||
        tabSrc.includes('resolveActiveCutoutPosForSelection(\n      this.activeCutoutPos,\n      selection,'),
      'export and nearest-ray selection must gate active cutout pos on (sim, snap)',
    );

    // Verify syncSalsaSelectionState clears matched sightlines unconditionally on key change
    // (bumping sightlineMatchEpoch even while fetchTngSightlines is in flight) and only wipes
    // salsaLocalPathInput when salsaLocalPathSelection !== null.
    const syncBlockMatch = tabSrc.match(
      /private syncSalsaSelectionState\(\): void \{([\s\S]*?)\n  \}/,
    );
    assert.ok(syncBlockMatch, 'syncSalsaSelectionState method must exist');
    const syncBody = syncBlockMatch[1];
    const keyChangeMatch = syncBody.match(
      /if \(this\.lastSalsaSelectionKey !== null && key !== this\.lastSalsaSelectionKey\) \{([\s\S]*?)\n    \}/,
    );
    assert.ok(keyChangeMatch, 'syncSalsaSelectionState must check lastSalsaSelectionKey change');
    const keyChangeBody = keyChangeMatch[1];
    assert.ok(
      keyChangeBody.includes('this.clearMatchedSightlines();'),
      'syncSalsaSelectionState must call clearMatchedSightlines() unconditionally on selection key change',
    );
    assert.ok(
      keyChangeBody.includes('this.salsaLocalPathSelection !== null'),
      'syncSalsaSelectionState must guard salsaLocalPathInput clearing on salsaLocalPathSelection !== null',
    );
  });

  it('classifies 401, 429, 500, and 502 in parseJsonOrThrow and retries 500 / Retry-After 429', async () => {
    for (const [status, pattern] of [
      [401, /tng-project\.org\/users\/profile/],
      [429, /Rate limit reached/],
      [500, /Transient upstream server error/],
      [502, /Transient upstream gateway error/],
    ] as const) {
      await assert.rejects(
        () =>
          fetchTngSpectraFiles(
            { sim: 'TNG50-1' },
            'test-key',
            {
              apiBase: 'http://127.0.0.1:19150',
              fetchImpl: async () =>
                new Response(JSON.stringify({ error: `Backend ${status}` }), {
                  status,
                  headers: { 'Content-Type': 'application/json' },
                }),
            },
          ),
        pattern,
      );
    }

    let calls = 0;
    const t0 = Date.now();
    const res = await fetchWithRetryBackoff(
      'http://127.0.0.1:19150/api/tng/spectra/files?sim=TNG50-1',
      { method: 'GET' },
      {
        maxRetries: 2,
        retryDelayMs: 1,
        fetchImpl: async () => {
          calls += 1;
          if (calls === 1) {
            return new Response('rate limit', {
              status: 429,
              headers: { 'Retry-After': '0.02' },
            });
          }
          if (calls === 2) {
            return new Response('server error', { status: 500 });
          }
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      },
    );
    assert.equal(res.status, 200);
    assert.equal(calls, 3);
    assert.ok(Date.now() - t0 >= 15, 'Retry-After header must delay backoff');
  });
});

describe('R8 hardening: abort/timeout cleanup, secret redaction, safe JSON parsing, and corrupt payloads', () => {
  it('aborts promptly during Retry-After sleep, rejects pre-aborted signals, handles NaN retries, and times out hanging attempts', async () => {
    // Pre-aborted opts.signal never calls fetch
    const pre = new AbortController();
    pre.abort();
    let preCalls = 0;
    await assert.rejects(
      () =>
        fetchWithRetryBackoff(
          'http://127.0.0.1:19150/api/tng/spectra/catalog',
          { method: 'GET' },
          {
            signal: pre.signal,
            fetchImpl: async () => {
              preCalls += 1;
              return new Response('{}', { status: 200 });
            },
          },
        ),
      (err: unknown) => err instanceof Error && err.name === 'AbortError',
    );
    assert.equal(preCalls, 0);

    // Partial-abort linking cleans up listener on unaborted signal
    const unaborted = new AbortController();
    const aborted = new AbortController();
    aborted.abort();
    let removed = 0;
    const origRemove = unaborted.signal.removeEventListener.bind(unaborted.signal);
    unaborted.signal.removeEventListener = ((...args: Parameters<AbortSignal['removeEventListener']>) => {
      removed += 1;
      origRemove(...args);
    }) as AbortSignal['removeEventListener'];
    await assert.rejects(
      () =>
        fetchWithRetryBackoff(
          'http://127.0.0.1:19150/api/tng/spectra/catalog',
          { method: 'GET', signal: unaborted.signal },
          { signal: aborted.signal, fetchImpl: async () => new Response('{}', { status: 200 }) },
        ),
      (err: unknown) => err instanceof Error && err.name === 'AbortError',
    );
    assert.ok(removed >= 1, 'listener on unaborted signal must be removed when a sibling signal is already aborted');

    // Aborting during a 10s Retry-After backoff cancels sleep immediately and stops retrying
    const ctrl = new AbortController();
    let retryCalls = 0;
    const t0 = Date.now();
    const cancelTimer = setTimeout(() => ctrl.abort(), 25);
    try {
      await assert.rejects(
        () =>
          fetchWithRetryBackoff(
            'http://127.0.0.1:19150/api/tng/spectra/catalog',
            { method: 'GET' },
            {
              maxRetries: 2,
              retryDelayMs: 5000,
              signal: ctrl.signal,
              fetchImpl: async () => {
                retryCalls += 1;
                return new Response('busy', { status: 429, headers: { 'Retry-After': '10' } });
              },
            },
          ),
        (err: unknown) => err instanceof Error && err.name === 'AbortError',
      );
    } finally {
      clearTimeout(cancelTimer);
    }
    assert.equal(retryCalls, 1);
    assert.ok(Date.now() - t0 < 1000, 'backoff sleep must abort promptly');

    // NaN maxRetries/retryDelayMs safely executes one attempt
    let nanCalls = 0;
    const nanRes = await fetchWithRetryBackoff(
      'http://127.0.0.1:19150/api/tng/spectra/catalog',
      { method: 'GET' },
      {
        maxRetries: Number.NaN,
        retryDelayMs: Number.NaN,
        fetchImpl: async () => {
          nanCalls += 1;
          return new Response('{}', { status: 200 });
        },
      },
    );
    assert.equal(nanRes.status, 200);
    assert.equal(nanCalls, 1);

    // Per-attempt timeout aborts hanging fetchImpl with TimeoutError
    await assert.rejects(
      () =>
        fetchWithRetryBackoff(
          'http://127.0.0.1:19150/api/tng/spectra/catalog',
          { method: 'GET' },
          {
            timeoutMs: 25,
            fetchImpl: async (_url, init) =>
              new Promise<Response>((_res, reject) => {
                init?.signal?.addEventListener(
                  'abort',
                  () => reject(init.signal?.reason ?? new Error('aborted')),
                  { once: true },
                );
              }),
          },
        ),
      (err: unknown) => err instanceof Error && err.name === 'TimeoutError',
    );
  });

  it('redacts API keys/tokens in non-2xx JSON and plain-text errors and suppresses HTML bodies', async () => {
    const customKey = 'tng_custom_key_abc123456';
    const bearer = 'Bearer super_secret_bearer_token_99';

    // classifyTngHttpError redacts secrets directly
    const classified = classifyTngHttpError(
      403,
      `Bad header ${bearer} key=${customKey}`,
      `Retry with x-tng-api-key=${customKey}`,
      [customKey],
    );
    assert.ok(!classified.message.includes('super_secret_bearer_token_99'));
    assert.ok(!classified.message.includes(customKey));
    assert.ok(!classified.hint.includes(customKey));

    // fetchTngSpectrum redacts caller apiKey from JSON error
    await assert.rejects(
      () =>
        fetchTngSpectrum(
          { sim: 'TNG50-1', snap: 99, ion: 'OVI', index: 0 },
          customKey,
          {
            apiBase: 'http://127.0.0.1:19150',
            fetchImpl: async () =>
              new Response(
                JSON.stringify({ error: `Invalid key ${customKey} (${bearer})` }),
                { status: 401, headers: { 'Content-Type': 'application/json' } },
              ),
          },
        ),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.ok(!msg.includes(customKey), `API key leaked: ${msg}`);
        assert.ok(!msg.includes('super_secret_bearer_token_99'), `bearer leaked: ${msg}`);
        assert.ok(msg.includes('[redacted]'));
        return true;
      },
    );

    // HTML error body is suppressed rather than echoed raw
    await assert.rejects(
      () =>
        fetchTngSpectraCatalog({
          apiBase: 'http://127.0.0.1:19150',
          fetchImpl: async () =>
            new Response('<html><body>Internal Oops</body></html>', {
              status: 503,
              headers: { 'Content-Type': 'text/html' },
            }),
        }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.ok(!msg.includes('<html>'));
        assert.ok(msg.includes('HTTP 503'));
        return true;
      },
    );

    // 2xx HTML or malformed JSON rejected safely
    await assert.rejects(
      () =>
        fetchTngSpectraCatalog({
          apiBase: 'http://127.0.0.1:19150',
          fetchImpl: async () =>
            new Response('<html>login</html>', {
              status: 200,
              headers: { 'Content-Type': 'text/html' },
            }),
        }),
      /Expected JSON but received HTML/,
    );
    await assert.rejects(
      () =>
        loadLocalTngSpectra(
          { path: '/tmp/test.hdf5', action: 'inspect' },
          {
            apiBase: 'http://127.0.0.1:19150',
            fetchImpl: async () =>
              new Response('{broken', {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
          },
        ),
      /Malformed JSON response/,
    );

    // exportTngSightlines redacts custom key on error, rejects non-object JSON 2xx, and supports abort
    await assert.rejects(
      () =>
        exportTngSightlines(
          { format: 'csv', sim: 'TNG50-1', sightlines: makeSampleSightlines() },
          customKey,
          {
            apiBase: 'http://127.0.0.1:19150',
            fetchImpl: async () =>
              new Response(`Proxy rejected ${customKey}`, {
                status: 403,
                headers: { 'Content-Type': 'text/plain' },
              }),
          },
        ),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        assert.ok(!msg.includes(customKey), `API key leaked in export error: ${msg}`);
        assert.ok(msg.includes('[redacted]'));
        return true;
      },
    );

    await assert.rejects(
      () =>
        exportTngSightlines(
          { format: 'json', sim: 'TNG50-1', sightlines: makeSampleSightlines() },
          '',
          {
            apiBase: 'http://127.0.0.1:19150',
            fetchImpl: async () =>
              new Response('[]', {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
          },
        ),
      /invalid JSON/i,
    );

    await assert.rejects(() => pollTngArchiveDownload('job\n123'), /job ID is required/i);
    await assert.rejects(() => pollTngArchiveDownload('.'), /job ID is required/i);
    await assert.rejects(() => pollTngArchiveDownload('..'), /job ID is required/i);
  });

  it('keeps timeout and caller abort signals active through streaming response body consumption', async () => {
    const encoder = new TextEncoder();
    const makeSlowStreamFetch = (delayMs: number, onAbortSeen: () => void): typeof fetch =>
      (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            let done = false;
            const timer = setTimeout(() => {
              if (done) return;
              done = true;
              controller.enqueue(encoder.encode(JSON.stringify({ ok: true, lines: [] })));
              controller.close();
            }, delayMs);
            init?.signal?.addEventListener(
              'abort',
              () => {
                onAbortSeen();
                if (done) return;
                done = true;
                clearTimeout(timer);
                controller.error(init.signal?.reason ?? new Error('aborted'));
              },
              { once: true },
            );
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

    // 1) timeoutMs must abort stalled body reads for both fetchTngSpectrum and direct fetchWithRetryBackoff
    let wrapperTimeoutAbortSeen = false;
    await assert.rejects(
      () =>
        fetchTngSpectrum(
          { sim: 'TNG50-1', snap: 99, ion: 'OVI', index: 0 },
          '',
          {
            apiBase: 'http://127.0.0.1:19150',
            timeoutMs: 25,
            fetchImpl: makeSlowStreamFetch(80, () => {
              wrapperTimeoutAbortSeen = true;
            }),
          },
        ),
      (err: unknown) => err instanceof Error && err.name === 'TimeoutError',
    );
    assert.equal(wrapperTimeoutAbortSeen, true);

    let directTimeoutAbortSeen = false;
    const directTimeoutRes = await fetchWithRetryBackoff(
      'http://127.0.0.1:19150/api/tng/spectra/catalog',
      { method: 'GET' },
      {
        timeoutMs: 25,
        fetchImpl: makeSlowStreamFetch(80, () => {
          directTimeoutAbortSeen = true;
        }),
      },
    );
    await assert.rejects(
      () => directTimeoutRes.json(),
      (err: unknown) => err instanceof Error && err.name === 'TimeoutError',
    );
    assert.equal(directTimeoutAbortSeen, true);

    // 2) Caller abort via opts.signal (wrapper) and init.signal (direct fetchWithRetryBackoff) during body read
    const wrapperCtrl = new AbortController();
    let wrapperAbortSeen = false;
    const wrapperTimer = setTimeout(() => wrapperCtrl.abort(), 10);
    try {
      await assert.rejects(
        () =>
          fetchTngSpectrum(
            { sim: 'TNG50-1', snap: 99, ion: 'OVI', index: 0 },
            '',
            {
              apiBase: 'http://127.0.0.1:19150',
              signal: wrapperCtrl.signal,
              fetchImpl: makeSlowStreamFetch(80, () => {
                wrapperAbortSeen = true;
              }),
            },
          ),
        (err: unknown) => err instanceof Error && err.name === 'AbortError',
      );
    } finally {
      clearTimeout(wrapperTimer);
    }
    assert.equal(wrapperAbortSeen, true);

    const directCtrl = new AbortController();
    let directAbortSeen = false;
    const directRes = await fetchWithRetryBackoff(
      'http://127.0.0.1:19150/api/tng/spectra/catalog',
      { method: 'GET', signal: directCtrl.signal },
      {
        fetchImpl: makeSlowStreamFetch(80, () => {
          directAbortSeen = true;
        }),
      },
    );
    const directTimer = setTimeout(() => directCtrl.abort(), 10);
    try {
      await assert.rejects(
        () => directRes.json(),
        (err: unknown) => err instanceof Error && err.name === 'AbortError',
      );
    } finally {
      clearTimeout(directTimer);
    }
    assert.equal(directAbortSeen, true);

    // 3) Reader consumption on direct fetchWithRetryBackoff succeeds and cleans up listeners
    const cleanCtrl = new AbortController();
    const cleanRes = await fetchWithRetryBackoff(
      'http://127.0.0.1:19150/api/tng/spectra/catalog',
      { method: 'GET', signal: cleanCtrl.signal },
      {
        timeoutMs: 500,
        fetchImpl: makeSlowStreamFetch(5, () => {}),
      },
    );
    const reader = cleanRes.body!.getReader();
    const chunks: Uint8Array[] = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) chunks.push(value);
    }
    const text = new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
    assert.equal(JSON.parse(text).ok, true);
  });

  it('guards converters against corrupt lines, mismatched flux arrays, missing geometry, and non-finite coords', () => {
    const payload = makeSamplePayload({
      lines: [
        null as unknown as TemetConvertedLine,
        makeLine({
          line_name: 'BAD_FLUX',
          velocity_kms: [-100, 0, 100],
          flux_true: undefined as unknown as number[],
          flux_lsf: undefined as unknown as number[],
        }),
        makeLine({
          line_name: 'BAD_LEN',
          velocity_kms: [-100, 0, 100],
          flux_true: [1],
          flux_lsf: [1, 0.5],
        }),
        makeLine({
          line_name: 'OVI_1031',
          ion_key: 'OVI',
          cgs_ion: 'OVI',
          lambda0_a: 1031.9261,
          velocity_kms: [-100, 0, 100],
          flux_true: undefined as unknown as number[],
          flux_lsf: [1, 0.4, 1],
        }),
      ],
    });
    const spectra = salsaPayloadToIonSpectra(payload);
    assert.equal(spectra.length, 1);
    assert.equal(spectra[0].ionId, 'OVI');

    const badSightlines = [
      null as unknown as TngSightlineEntry,
      { ...makeSampleSightlines()[0], cutout_geometry: undefined as unknown as TngSightlineEntry['cutout_geometry'] },
      {
        ...makeSampleSightlines()[0],
        lines: {
          BAD: null as unknown as TngSightlineEntry['lines'][string],
          OVI_1031: { ew_obs_a: 0.1, ew_rest_a: 0.1, n_cm2: 1e14, log10_n_cm2: 14.0, v90_kms: 80 },
        },
      },
    ];
    const hosted = salsaSightlinesToHostedEntries(badSightlines);
    assert.equal(hosted.length, 1);
    assert.equal(hosted[0].rank, 1);
    assert.equal(hosted[0].logN?.OVI_1031, 14.0);

    assert.equal(
      resolveActiveCutoutPosForSelection(
        { sim: 'TNG50-1', snap: 99, posCkpcH: [1, Number.NaN, 3] },
        { sim: 'TNG50-1', snap: 99 },
      ),
      null,
    );
    assert.equal(
      resolveActiveCutoutPosForSelection(
        { sim: 'TNG50-1', snap: 99, posCkpcH: [1, 2] as unknown as [number, number, number] },
        { sim: 'TNG50-1', snap: 99 },
      ),
      null,
    );
    assert.equal(
      resolveActiveCutoutPosForSelection(
        { sim: 123 as unknown as string, snap: 99, posCkpcH: [1, 2, 3] },
        { sim: 'TNG50-1', snap: 99 },
      ),
      null,
    );
    assert.equal(
      resolveActiveCutoutPosForSelection(
        { sim: 'TNG50-1', snap: 99, posCkpcH: [1, 2, 3] },
        { sim: undefined as unknown as string, snap: 99 },
      ),
      null,
    );
  });
});
