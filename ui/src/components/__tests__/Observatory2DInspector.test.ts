import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  Observatory2DInspector,
  type Map2DDescriptor,
  type PvSlicePayload,
  type RegionStatsPayload,
} from '../Observatory2DInspector';
import { decodeBinaryPayload } from '../../api/binaryPayload';
import type { Region2D } from '../../lib/apertureHistory';
import type { WcsParams } from '../../lib/fitsObservatoryMath';
import { withDom } from '../../test/domHarness';

function makeMap(wcs?: WcsParams): Map2DDescriptor {
  return {
    values: new Float32Array(16 * 16).fill(1.0),
    width: 16,
    height: 16,
    label: 'Test Map',
    unit: 'Jy/beam',
    halfExtentKpc: 10,
    redshift: 0.01,
    distanceMpc: 20,
    yUp: true,
    wcs,
  };
}

interface InspectorInternalState {
  opts: {
    getActiveMap: () => Map2DDescriptor | null;
    onRedraw: () => void;
    enablePvSlit?: boolean;
  };
  wcsProjection: string;
  wcsProjectionOverride: string | null;
  lastExplicitWcs: WcsParams | null;
  wcsProjSelectEl: { value: string; style: { display: string } };
  statsMetaEl: { textContent: string };
  regions: unknown[];
  activeRegionIdx: number;
  lastStats: RegionStatsPayload | null;
  lastPhotometry: unknown;
  statsReqSeq: number;
  statsAbort: AbortController | null;
  showContours: boolean;
  redrawProfiler: () => void;
  renderStatsPanel: () => void;
  fetchRegionStats: () => Promise<void>;
  fetchContours: () => Promise<void>;
  fetchPvSlice: () => Promise<void>;
}

/**
 * Create a lightweight Observatory2DInspector test harness bound to the real prototype
 * methods without requiring a full browser DOM.
 */
function createInspectorHarness(initialMap: Map2DDescriptor | null) {
  let activeMap = initialMap;
  let redrawCount = 0;
  let renderStatsCalls = 0;
  let fetchStatsCalls = 0;

  const wcsProjSelectEl = { value: 'TAN', style: { display: '' } };
  const statsMetaEl = { textContent: '' };

  const inspector = Object.create(Observatory2DInspector.prototype) as Observatory2DInspector;
  const internals = inspector as unknown as InspectorInternalState;

  internals.opts = {
    getActiveMap: () => activeMap,
    onRedraw: () => {
      redrawCount++;
    },
    enablePvSlit: false,
  };
  internals.wcsProjection = initialMap?.wcs?.projection ?? 'TAN';
  internals.wcsProjectionOverride = null;
  internals.lastExplicitWcs = initialMap?.wcs ?? null;
  internals.wcsProjSelectEl = wcsProjSelectEl;
  internals.wcsProjSelectEl.value = internals.wcsProjection;
  internals.statsMetaEl = statsMetaEl;
  internals.regions = [];
  internals.activeRegionIdx = -1;
  internals.lastStats = null;
  internals.lastPhotometry = null;
  internals.statsReqSeq = 0;
  internals.statsAbort = null;
  internals.showContours = false;
  internals.redrawProfiler = () => {};
  internals.renderStatsPanel = () => {
    renderStatsCalls++;
  };
  internals.fetchRegionStats = async () => {
    fetchStatsCalls++;
  };
  internals.fetchContours = async () => {};
  internals.fetchPvSlice = async () => {};

  return {
    inspector,
    internals,
    setActiveMap(next: Map2DDescriptor | null) {
      activeMap = next;
    },
    getCounts() {
      return { redrawCount, renderStatsCalls, fetchStatsCalls };
    },
  };
}

describe('Observatory2DInspector: Explicit WCS Projection Handling', () => {
  it('honors explicit SIN/CAR map.wcs.projection by default and syncs on map change', () => {
    const sinWcs: WcsParams = {
      projection: 'SIN',
      crpix1: 8.5,
      crpix2: 8.5,
      crval1: 53.1625,
      crval2: -27.7914,
      cd1_1: -0.0005,
      cd1_2: 0,
      cd2_1: 0,
      cd2_2: 0.0005,
    };
    const carWcs: WcsParams = {
      projection: 'CAR',
      crpix1: 8.5,
      crpix2: 8.5,
      crval1: 180,
      crval2: 0,
      cdelt1: -0.01,
      cdelt2: 0.01,
    };

    const sinMap = makeMap(sinWcs);
    const { inspector, internals, setActiveMap } = createInspectorHarness(sinMap);

    // Must preserve explicit SIN instead of clobbering with default TAN
    assert.equal(inspector.resolveMapWcs(sinMap)?.projection, 'SIN');
    assert.equal(inspector.getWcsProjection(), 'SIN');

    // Explicit user override takes effect
    inspector.setWcsProjection('TAN');
    assert.equal(inspector.resolveMapWcs(sinMap)?.projection, 'TAN');
    assert.equal(inspector.getWcsProjection(), 'TAN');
    assert.equal(internals.wcsProjSelectEl.value, 'TAN');

    // Switching to a new map with explicit CAR WCS resets override and syncs selector
    const carMap = makeMap(carWcs);
    setActiveMap(carMap);
    inspector.onMapDataUpdated();
    assert.equal(inspector.resolveMapWcs(carMap)?.projection, 'CAR');
    assert.equal(inspector.getWcsProjection(), 'CAR');
    assert.equal(internals.wcsProjSelectEl.value, 'CAR');
  });
});

describe('Observatory2DInspector: Ellipse Statistics Clearing', () => {
  it('clears stale lastStats and aborts in-flight stats requests when selecting an ellipse', () => {
    const map = makeMap();
    const { inspector, internals, getCounts } = createInspectorHarness(map);

    // Seed prior stats and an in-flight AbortController from an earlier region
    const priorAbort = new AbortController();
    internals.statsAbort = priorAbort;
    internals.statsReqSeq = 3;
    internals.lastStats = {
      pixel_count: 10,
      finite_count: 10,
      sum: 42,
      mean: 4.2,
      median: 4.0,
      std_dev: 0.5,
      mad_rms: 0.4,
      min: 3.0,
      max: 5.0,
      peak_xy: [8, 8],
      min_xy: [0, 0],
      snr: 10.5,
      histogram_64: [],
      hist_edges: [3.0, 5.0],
      radial_profile: [],
    };

    inspector.addRegion({
      kind: 'ellipse',
      cx: 8,
      cy: 8,
      rx: 4,
      ry: 2,
      angle_deg: 30,
    });

    assert.equal(priorAbort.signal.aborted, true, 'in-flight stats request must be aborted');
    assert.equal(internals.lastStats, null, 'stale lastStats must be cleared for ellipse');
    assert.equal(internals.statsReqSeq, 4, 'statsReqSeq must advance to invalidate late responses');
    assert.equal(getCounts().fetchStatsCalls, 0, 'ellipse must not trigger fetchRegionStats');
    assert.ok(
      internals.statsMetaEl.textContent.toUpperCase().includes('ELLIPSE'),
      `expected ellipse meta status, got "${internals.statsMetaEl.textContent}"`,
    );
  });
});

function makePvPayload(opts: {
  nPos?: number;
  velocityKms: number[];
  values: number[];
  vCentroidKms?: Array<number | null>;
  widthPx?: number;
}): PvSlicePayload {
  const nPos = opts.nPos ?? 3;
  const nVel = opts.velocityKms.length;
  let vmin = Infinity;
  let vmax = -Infinity;
  for (const v of opts.values) {
    if (v < vmin) vmin = v;
    if (v > vmax) vmax = v;
  }
  const offsetPx = Array.from({ length: nPos }, (_, i) => i - (nPos - 1) * 0.5);
  return {
    n_pos: nPos,
    n_vel: nVel,
    offset_px: offsetPx,
    offset_kpc: offsetPx.map((p) => p * 0.5),
    offset_arcsec: offsetPx.map((p) => p * 0.5),
    velocity_kms: opts.velocityKms,
    values: opts.values,
    v_centroid_kms: opts.vCentroidKms ?? Array.from({ length: nPos }, () => null),
    vmin,
    vmax,
    slit_length_px: nPos - 1,
    slit_length_kpc: (nPos - 1) * 0.5,
    slit_pa_deg: 45,
    width_px: opts.widthPx ?? 3.0,
  };
}

describe('Observatory2DInspector: PV Diagram Axis Mapping & Async State Hardening', () => {
  it('aligns drawPvDiagram heatmap rows with yOf(vel) for descending (FREQ) and non-uniform (WAVE-LOG) axes', async () => {
    await withDom(async () => {
      const map = makeMap();
      const insp = new Observatory2DInspector({
        scopeId: 'test-pv-draw',
        enablePvSlit: true,
        isHostOpen: () => true,
        getActiveMap: () => map,
        onRedraw: () => {},
      });

      const pvCanvas = insp.pvPanelEl.querySelector<HTMLCanvasElement>('[data-obs2d-pv-canvas]')!;
      pvCanvas.getBoundingClientRect = () =>
        ({
          width: 320,
          height: 220,
          top: 0,
          left: 0,
          right: 320,
          bottom: 220,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect;

      // Capture the ImageData written to the offscreen raster buffer
      let lastImg: { width: number; height: number; data: Uint8ClampedArray } | null = null;
      const origCreate = document.createElement.bind(document);
      (document as unknown as { createElement: (tag: string) => HTMLElement }).createElement = (tag: string) => {
        const el = origCreate(tag);
        if (tag.toLowerCase() === 'canvas') {
          const canvasEl = el as unknown as HTMLCanvasElement;
          const origGetCtx = canvasEl.getContext.bind(canvasEl);
          (canvasEl as unknown as { getContext: (id: string) => unknown }).getContext = (id: string) => {
            const ctx = origGetCtx(id as '2d') as unknown as Record<string, unknown> | null;
            if (!ctx) return null;
            ctx.putImageData = (img: { width: number; height: number; data: Uint8ClampedArray }) => {
              lastImg = {
                width: img.width,
                height: img.height,
                data: new Uint8ClampedArray(img.data),
              };
            };
            return ctx;
          };
        }
        return el;
      };

      const brightnessOfRow = (img: { width: number; height: number; data: Uint8ClampedArray }, row: number, col = 1) => {
        const idx = (row * img.width + col) * 4;
        return img.data[idx] + img.data[idx + 1] + img.data[idx + 2];
      };
      const brightestRow = (img: { width: number; height: number; data: Uint8ClampedArray }, col = 1) => {
        let bestR = 0;
        let bestLum = -1;
        for (let r = 0; r < img.height; r++) {
          const lum = brightnessOfRow(img, r, col);
          if (lum > bestLum) {
            bestLum = lum;
            bestR = r;
          }
        }
        return bestR;
      };

      try {
        // 1. Descending velocity axis (e.g. FREQ with CDELT3 > 0): [+300, +150, 0, -150, -300]
        // Peak placed at channel 1 (v = +150 km/s), which must render in upper half (row 1 of 5, NOT row 3).
        const descVel = [300, 150, 0, -150, -300];
        const descVals = new Array(3 * descVel.length).fill(0);
        descVals[1 * 3 + 1] = 100; // channel iv=1 (+150 km/s) at center pos
        const inspInternals = insp as unknown as { lastPv: PvSlicePayload | null };
        inspInternals.lastPv = makePvPayload({
          velocityKms: descVel,
          values: descVals,
          vCentroidKms: [null, 150, null],
        });
        insp.drawPvDiagram();
        assert.ok(lastImg, 'drawPvDiagram must rasterize descending velocity PV');
        const descImg = lastImg as { width: number; height: number; data: Uint8ClampedArray };
        assert.equal(descImg.height, 5);
        assert.equal(
          brightestRow(descImg, 1),
          1,
          'descending axis peak at +150 km/s must appear at upper row 1 (matching yOf(+150))',
        );

        // 2. Non-uniform logarithmic velocity axis (WAVE-LOG): [-200, -150, -50, 100, 300]
        // Peak at channel iv=2 (v_peak = -50 km/s).
        // Linear velocity fraction from top (vMax=300, vMin=-200, span=500):
        // yFrac = (300 - (-50)) / 500 = 0.70 (lower half!), whereas channel index 2/4 would wrongly be 0.50.
        const logVel = [-200, -150, -50, 100, 300];
        const logVals = new Array(3 * logVel.length).fill(0);
        logVals[2 * 3 + 1] = 100; // iv=2 -> v=-50 km/s
        lastImg = null;
        inspInternals.lastPv = makePvPayload({
          velocityKms: logVel,
          values: logVals,
          vCentroidKms: [null, -50, null],
        });
        insp.drawPvDiagram();
        assert.ok(lastImg, 'drawPvDiagram must rasterize non-uniform WAVE-LOG PV');
        const logImg = lastImg as { width: number; height: number; data: Uint8ClampedArray };
        assert.ok(logImg.height > 5, 'non-uniform axis must resample onto uniform ascending grid');
        const peakRow = brightestRow(logImg, 1);
        const actualYFrac = peakRow / (logImg.height - 1);
        const expectedYFrac = (300 - -50) / (300 - -200);
        assert.ok(
          Math.abs(actualYFrac - expectedYFrac) < 0.02,
          `non-uniform WAVE-LOG peak yFrac=${actualYFrac.toFixed(3)} must match yOf(-50) frac=${expectedYFrac.toFixed(3)}`,
        );
      } finally {
        insp.destroy();
      }
    });
  });

  it('never fetches demo MUSE cube when getActiveMap() is null and clears pvCanvas on pvSource=none and HTTP error', async () => {
    await withDom(async () => {
      let activeMap: Map2DDescriptor | null = null;
      const pvEvents: Array<PvSlicePayload | null> = [];
      const pvFetchUrls: string[] = [];
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (url: unknown) => {
        const u = String(url);
        if (u.includes('/api/regions/pv-slice')) {
          pvFetchUrls.push(u);
        }
        return new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
      }) as typeof fetch;

      const insp = new Observatory2DInspector({
        scopeId: 'test-pv-null-none',
        enablePvSlit: true,
        isHostOpen: () => true,
        getActiveMap: () => activeMap,
        onRedraw: () => {},
        onPvChange: (pv) => pvEvents.push(pv),
      });

      const pvCanvas = insp.pvPanelEl.querySelector<HTMLCanvasElement>('[data-obs2d-pv-canvas]')!;
      pvCanvas.width = 200;
      pvCanvas.height = 120;
      let clearRectCalls = 0;
      const ctx = pvCanvas.getContext('2d') as unknown as Record<string, unknown>;
      ctx.clearRect = () => {
        clearRectCalls++;
      };
      (pvCanvas as unknown as { getContext: (id: string) => unknown }).getContext = (id: string) =>
        id === '2d' ? ctx : null;

      const seedStalePv = () => {
        (insp as unknown as { lastPv: PvSlicePayload | null }).lastPv = makePvPayload({
          velocityKms: [-100, 100],
          values: [1, 2, 3, 4, 5, 6],
        });
        insp.pvPanelEl.classList.add('visible');
      };

      try {
        // 1. map === null must perform ZERO PV fetches and keep panel hidden
        seedStalePv();
        insp.addRegion({ kind: 'slit', x0: 1, y0: 2, x1: 10, y1: 2, width_px: 3 });
        assert.equal(pvFetchUrls.length, 0, 'map === null must never hit /api/regions/pv-slice');
        assert.equal(insp.getLastPv(), null);
        assert.equal(insp.pvPanelEl.classList.contains('visible'), false);
        assert.ok(clearRectCalls >= 1);

        // 2. map.pvSource === 'none' must perform ZERO PV fetches, clear pvCanvas & lastPv, and show unavailable text
        const clearsBeforeNone = clearRectCalls;
        seedStalePv();
        activeMap = { ...makeMap(), pvSource: 'none', pvNoneReason: 'No velocity axis in 2D FITS' };
        insp.onMapDataUpdated();
        assert.equal(pvFetchUrls.length, 0, 'pvSource === none must never hit /api/regions/pv-slice');
        assert.equal(insp.getLastPv(), null);
        assert.equal(insp.pvPanelEl.classList.contains('visible'), true);
        assert.ok(clearRectCalls > clearsBeforeNone, 'pvSource === none must clear pvCanvas');
        assert.equal(pvEvents[pvEvents.length - 1], null);

        // 3. HTTP 500 error must clear stale lastPv, clear pvCanvas, and notify onPvChange(null)
        const clearsBeforeErr = clearRectCalls;
        seedStalePv();
        activeMap = { ...makeMap(), pvSource: 'ifu' };
        insp.onMapDataUpdated();
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(pvFetchUrls.length, 1);
        assert.equal(insp.getLastPv(), null, 'HTTP error must clear stale lastPv');
        assert.ok(clearRectCalls > clearsBeforeErr, 'HTTP error must clear pvCanvas');
        assert.equal(pvEvents[pvEvents.length - 1], null, 'HTTP error must notify onPvChange(null)');
      } finally {
        globalThis.fetch = origFetch;
        insp.destroy();
      }
    });
  });

  it('aborts and invalidates in-flight fetchPvSlice on clearRegions() and PV Close button click', async () => {
    await withDom(async () => {
      const map: Map2DDescriptor = { ...makeMap(), pvSource: 'ifu', distanceMpc: 42 };
      const pvEvents: Array<PvSlicePayload | null> = [];
      let lastSignal: AbortSignal | undefined;
      let resolveFetch!: (resp: Response) => void;
      const capturedBodies: Array<Record<string, unknown>> = [];

      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        if (!u.includes('/api/regions/pv-slice')) {
          return new Response(JSON.stringify({ status: 'ok', stats: null }), { status: 200 });
        }
        if (typeof init?.body === 'string') {
          capturedBodies.push(JSON.parse(init.body));
        }
        lastSignal = init?.signal ?? undefined;
        return new Promise<Response>((res) => {
          resolveFetch = res;
        });
      }) as typeof fetch;

      const insp = new Observatory2DInspector({
        scopeId: 'test-pv-races',
        enablePvSlit: true,
        isHostOpen: () => true,
        getActiveMap: () => map,
        onRedraw: () => {},
        onPvChange: (pv) => pvEvents.push(pv),
      });

      const okBody = JSON.stringify({
        status: 'ok',
        cube_name: 'MUSE-test',
        flux_unit: '1e-17 erg/s/cm2/A',
        pv: makePvPayload({ velocityKms: [-100, 0, 100], values: new Array(9).fill(5), widthPx: 0.75 }),
        elapsed_ms: 4.2,
      });

      try {
        // Race A: clearRegions() while fetchPvSlice is in flight
        insp.addRegion({ kind: 'slit', x0: 2, y0: 4, x1: 12, y1: 8, width_px: 3 });
        assert.ok(lastSignal, 'fetchPvSlice must attach AbortSignal');
        assert.equal(capturedBodies[0].distance_mpc, 42);
        const signalA = lastSignal!;
        const resolveA = resolveFetch;

        insp.clearRegions();
        assert.equal(signalA.aborted, true, 'clearRegions() must abort in-flight pvAbort');
        assert.equal(insp.pvPanelEl.classList.contains('visible'), false);

        // Even if fetch resolves late (mock ignoring abort signal), sequence guard must drop it
        resolveA(new Response(okBody, { status: 200 }));
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(insp.getLastPv(), null, 'late resolved PV after clearRegions must be ignored');
        assert.equal(insp.pvPanelEl.classList.contains('visible'), false);

        // Race B: PV Close button while fetchPvSlice is in flight
        insp.addRegion({ kind: 'slit', x0: 2, y0: 4, x1: 12, y1: 8, width_px: 3 });
        const signalB = lastSignal!;
        const resolveB = resolveFetch;
        const closeBtn = insp.pvPanelEl.querySelector<HTMLButtonElement>('[data-obs2d-pv-close]')!;
        closeBtn.click();
        assert.equal(signalB.aborted, true, 'PV Close button must abort in-flight pvAbort');
        assert.equal(insp.pvPanelEl.classList.contains('visible'), false);

        resolveB(new Response(okBody, { status: 200 }));
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(insp.getLastPv(), null, 'late resolved PV after PV Close must be ignored');
        assert.equal(pvEvents.some((e) => e !== null), false, 'canceled requests must never emit non-null PV');

        // Happy path: completes normally and formats sub-pixel width without rounding 0.75 -> 1
        insp.addRegion({ kind: 'slit', x0: 2, y0: 4, x1: 12, y1: 8, width_px: 3 });
        resolveFetch(new Response(okBody, { status: 200 }));
        await new Promise((r) => setTimeout(r, 15));
        assert.ok(insp.getLastPv() !== null, 'un-canceled fetchPvSlice must populate lastPv');
        assert.equal(pvEvents[pvEvents.length - 1]?.n_vel, 3);
        const meta = insp.pvPanelEl.querySelector('[data-obs2d-pv-meta]')!.textContent ?? '';
        assert.ok(meta.includes('w = 0.75 px'), `expected fractional width in meta, got "${meta}"`);
      } finally {
        globalThis.fetch = origFetch;
        insp.destroy();
      }
    });
  });

  it('pvSource=hosted-cube computes PV client-side without hitting /api/regions/pv-slice (#1496)', async () => {
    await withDom(async () => {
      const pvFetchUrls: string[] = [];
      let hostedCalls = 0;
      const pvEvents: Array<PvSlicePayload | null> = [];
      const mockPv: PvSlicePayload = {
        n_pos: 4,
        n_vel: 3,
        offset_px: [0, 3, 6, 9],
        offset_kpc: [-15, -5, 5, 15],
        offset_arcsec: [-15, -5, 5, 15],
        velocity_kms: [-200, 0, 200],
        values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
        v_centroid_kms: [-150, -50, 50, 150],
        vmin: 1,
        vmax: 12,
        slit_length_px: 9,
        slit_length_kpc: 30,
        slit_pa_deg: 90,
        width_px: 3,
      };
      const map: Map2DDescriptor = {
        ...makeMap(),
        pvSource: 'hosted-cube',
        computeHostedPv: async () => {
          hostedCalls++;
          return {
            cube_name: 'TNG50 488530 (hosted xy)',
            flux_unit: 'Msun / (kpc km/s)',
            pv: mockPv,
            elapsed_ms: 4.2,
          };
        },
      };

      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (url: unknown) => {
        const u = String(url);
        if (u.includes('pv-slice')) pvFetchUrls.push(u);
        return new Response('{}', { status: 500 });
      }) as typeof fetch;

      const insp = new Observatory2DInspector({
        scopeId: 'test-hosted-pv',
        enablePvSlit: true,
        isHostOpen: () => true,
        getActiveMap: () => map,
        onRedraw: () => {},
        onPvChange: (pv) => pvEvents.push(pv),
      });

      try {
        insp.addRegion({ kind: 'slit', x0: 1, y0: 4, x1: 10, y1: 4, width_px: 3 });
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(hostedCalls, 1, 'computeHostedPv must be called once');
        assert.equal(pvFetchUrls.length, 0, 'hosted-cube PV must never hit /api/regions/pv-slice or demo snapshot');
        assert.deepEqual(insp.getLastPv(), mockPv);
        assert.equal(pvEvents[pvEvents.length - 1]?.slit_length_kpc, 30);
      } finally {
        globalThis.fetch = origFetch;
        insp.destroy();
      }
    });
  });

  it('sends only the pixels around a region, at every map size, and says why contours are missing', async () => {
    await withDom(async () => {
      const bodies: Array<Record<string, unknown>> = [];
      const notes: string[] = [];
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
        const body = init?.body as Uint8Array<ArrayBuffer>;
        assert.ok(body.byteLength < 100_000, `${String(url)}: ${body.byteLength} bytes`);
        bodies.push(decodeBinaryPayload(body.buffer) as Record<string, unknown>);
        return new Response('{"error":"plain words"}', { status: 400 });
      }) as typeof fetch;
      let map: Map2DDescriptor = makeMap();
      const insp = new Observatory2DInspector({
        scopeId: 'test-window',
        isHostOpen: () => true,
        getActiveMap: () => map,
        onRedraw: () => {},
        onNotify: (_title, sub) => notes.push(sub ?? ''),
      });
      try {
        const [w, h] = [2048, 1024];
        const values = Float32Array.from({ length: w * h }, (_, i) => i % 65_521);
        values[500 * w + 1000] = NaN;
        // a log map has no photometry, whose text would replace the error
        map = { ...makeMap(), width: w, height: h, values, unit: 'log cm^-2' };
        const regions: Region2D[] = [
          { kind: 'circle', cx: 1000.5, cy: 500.5, r: 20 },
          { kind: 'annulus', cx: 1000.5, cy: 500.5, r_inner: 30, r_outer: 5 },
          { kind: 'box', cx: 1000.5, cy: 500.5, width: 40, height: 10, angle_deg: 30 },
          { kind: 'polygon', vertices: [[980, 480], [1030, 490], [1000, 530]] },
          { kind: 'slit', x0: 980, y0: 490, x1: 1020, y1: 510, width_px: 5 },
          { kind: 'circle', cx: 2047, cy: 2, r: 9 },
        ];
        for (const region of regions) {
          bodies.length = 0;
          insp.addRegion(region);
          await new Promise((r) => setTimeout(r, 5));
          const b = bodies[0] as { data: Float32Array; width: number; height: number; origin: number[]; map_size: number[] };
          assert.deepEqual(b.map_size, [w, h]);
          assert.equal(b.data.length, b.width * b.height);
          assert.ok(b.data instanceof Float32Array);
          for (let i = 0; i < b.data.length; i++) {
            const at = (b.origin[1] + Math.floor(i / b.width)) * w + b.origin[0] + (i % b.width);
            assert.ok(Object.is(b.data[i], values[at]), `${region.kind} pixel ${i}`);
          }
        }
        const state = insp as unknown as InspectorInternalState;
        assert.equal(state.statsMetaEl.textContent, 'Stats error: plain words');
        bodies.length = 0;
        await state.fetchContours();
        await state.fetchContours();
        assert.equal(bodies.length, 0);
        map = makeMap();
        await state.fetchContours();
        const tooLarge = 'This tool works on maps up to 1024 px. This map has 2048 x 1024 px';
        assert.deepEqual(notes, [tooLarge, 'plain words']);
        // contours that were drawn in between vanish on the next large map, so the reason is given again
        const large = { ...makeMap(), width: w, height: h, values };
        map = large;
        await state.fetchContours();
        globalThis.fetch = (async () => new Response('{"levels":[]}')) as typeof fetch;
        map = makeMap();
        state.showContours = true;
        await state.fetchContours();
        map = large;
        await state.fetchContours();
        assert.deepEqual(notes, [tooLarge, 'plain words', tooLarge, tooLarge]);
      } finally {
        globalThis.fetch = origFetch;
        insp.destroy();
      }
    });
  });
});
