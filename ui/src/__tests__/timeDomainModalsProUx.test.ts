import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { ExoplanetSpecModal } from '../components/ExoplanetSpecModal';
import { HabitabilityEbmModal } from '../components/HabitabilityEbmModal';
import { TimeSeriesStudioModal } from '../components/TimeSeriesStudioModal';
import { TransientsModal } from '../components/TransientsModal';
import { itSharedSkeletonCss, itToolkitModalProUx, mounted, visibleSkeletons, waitFor } from '../test/toolkitModalProUx';

const epoch = (i: number) => ({
  epoch_idx: i,
  snap_num: 90 + i,
  redshift: 0.5 - 0.5 * i,
  scale_factor: 1 / (1.5 - 0.5 * i),
  lookback_gyr: 5 - 5 * i,
  label: `snap ${90 + i}`,
  applied_center_kpc: [0, 0, 0] as [number, number, number],
  num_cells: 1000,
});

/** Minimal /api/timeseries/open manifest: two epochs, so epoch ticks render before the frame request. */
const TS_MANIFEST = {
  sequence: {
    sequence_id: 'demo-seq',
    title: 'Demo sequence',
    source_kind: 'demo',
    grid_size: 8,
    half_extent_kpc: 100,
    scale_bar_kpc: 50,
    recenter_mpb: true,
    epochs: [epoch(0), epoch(1)],
    metric_track: { epochs: [] },
  },
  active_field: 'density',
  active_field_label: 'Gas density',
  active_field_units: 'g cm^-3',
  active_view: 'projection',
  locked_joint_bounds: [0, 1],
  cached_frames: 0,
  max_cached_frames: 8,
  cache_hits: 0,
  cache_misses: 0,
  cache_evictions: 0,
  elapsed_ms: 1,
};

describe('Wave 172E Time-Domain & Exoplanet Modals Pro-Studio UX (mounted)', () => {
  itToolkitModalProUx({
    name: 'TimeSeriesStudioModal',
    create: () => new TimeSeriesStudioModal(),
    runPath: '/api/timeseries/open',
    skeletonLabels: [
      'Loading time-series evolution sequence',
      'Loading epoch telemetry metrics',
      'Loading evolution epoch timeline',
    ],
    canvases: 4,
    tabs: 0,
    pointerSelectors: ['.ts-btn', '.ts-seg-btn', '.ts-select'],
    lightSelector: '.ts-viewport-skeleton',
    errorTexts: ['Sequence telemetry unavailable.'],
  });

  it('TimeSeriesStudioModal: a failed epoch frame after a good manifest renders pointer epoch ticks and clears skeletons', async () => {
    await mounted(
      {
        name: 'TimeSeriesStudioModal',
        create: () => new TimeSeriesStudioModal(),
        runPath: '/api/timeseries/frame',
        routes: { '/api/timeseries/open': () => TS_MANIFEST },
        skeletonLabels: [],
        canvases: 0,
        tabs: 0,
        pointerSelectors: [],
      },
      'error500',
      async (body) => {
        await waitFor(() => (body.textContent ?? '').includes('Epoch telemetry unavailable.'), 'epoch failure copy');
        const ticks = Array.from(body.querySelectorAll<HTMLElement>('.ts-epoch-tick'));
        assert.equal(ticks.length, 2, 'one epoch tick per manifest epoch');
        for (const tick of ticks) assert.equal(getComputedStyle(tick).cursor, 'pointer');
        assert.equal(visibleSkeletons(body).length, 0, 'no shimmer skeleton left after the frame failure');
      },
    );
  });

  itToolkitModalProUx({
    name: 'TransientsModal',
    create: () => new TransientsModal(),
    runPath: '/api/transients/lightcurve',
    skeletonLabels: [
      'Loading transient KPI diagnostics',
      'Loading survey detectability diagnostics',
      'Loading AT2017gfo kilonova ejecta diagnostics',
      'Loading TDE observational benchmarks',
      'Loading Sedov-Taylor SNR feedback diagnostics',
    ],
    canvases: 8,
    tabs: 4,
    pointerSelectors: ['.trn-select', '.trn-btn', '.trn-close-btn'],
    targets24: false,
  });

  itToolkitModalProUx({
    name: 'ExoplanetSpecModal',
    create: () => new ExoplanetSpecModal(),
    runPath: '/api/exoplanet/analyze',
    routes: {
      '/api/exoplanet/benchmarks': () => ({
        presets: [{ id: 'wasp39b', name: 'WASP-39 b' }],
        benchmarks: [
          {
            planet_name: 'WASP-39 b',
            preset_id: 'wasp39b',
            instrument: 'NIRSpec PRISM',
            r_p_label: '1.27 R_J',
            t_eq_k: 1166,
            scale_height_km: 1000,
            key_detections: 'CO2, SO2',
            flagship_sigma: '26',
            citation: 'JWST ERS 2023',
          },
        ],
      }),
    },
    skeletonLabels: [
      'Loading JWST exoplanet spectroscopy KPIs',
      'Loading molecular species detection budget',
      'Loading molecular opacity toggles',
      'Loading JWST exoplanet benchmarks',
    ],
    canvases: 7,
    tabs: 4,
    // Benchmark rows render once both requests settle (Promise.allSettled), so check them after a failed analyze.
    cursorRun: 'error500',
    pointerSelectors: ['.exospec-bench-click'],
    targets24: false,
  });

  itToolkitModalProUx({
    name: 'HabitabilityEbmModal',
    create: () => new HabitabilityEbmModal(),
    runPath: '/api/habitability/analyze',
    skeletonLabels: [
      'Loading 1D climate EBM KPI metrics',
      'Loading habitable-zone exoplanet benchmarks',
      'Loading Earth Similarity Index breakdown',
      'Loading astrophysical habitability literature citations',
    ],
    canvases: 6,
    tabs: 4,
    pointerSelectors: [],
    targets24: false,
  });

  it('result-only species chips and scorecard rows keep the pointer cursor hook (residual source check)', () => {
    // Both render only from a full /analyze result; there is no fixture for those payloads yet.
    const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');
    assert.match(read('src/components/ExoplanetSpecModal.ts'), /class="exospec-chip [^"]*" data-cursor="pointer"/);
    assert.match(read('src/components/HabitabilityEbmModal.ts'), /class="hab-row-click [^"]*" data-cursor="pointer"/);
  });

  itSharedSkeletonCss('Loading transient KPI diagnostics');
});
