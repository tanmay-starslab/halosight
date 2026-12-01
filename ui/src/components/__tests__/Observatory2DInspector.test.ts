import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  Observatory2DInspector,
  type Map2DDescriptor,
  type RegionStatsPayload,
} from '../Observatory2DInspector';
import type { WcsParams } from '../../lib/fitsObservatoryMath';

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
    assert.equal(inspector.resolveMapWcs(sinMap).projection, 'SIN');
    assert.equal(inspector.getWcsProjection(), 'SIN');

    // Explicit user override takes effect
    inspector.setWcsProjection('TAN');
    assert.equal(inspector.resolveMapWcs(sinMap).projection, 'TAN');
    assert.equal(inspector.getWcsProjection(), 'TAN');
    assert.equal(internals.wcsProjSelectEl.value, 'TAN');

    // Switching to a new map with explicit CAR WCS resets override and syncs selector
    const carMap = makeMap(carWcs);
    setActiveMap(carMap);
    inspector.onMapDataUpdated();
    assert.equal(inspector.resolveMapWcs(carMap).projection, 'CAR');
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
