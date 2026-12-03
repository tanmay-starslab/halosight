import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AzimuthalProfileResult } from '../../../api/client';
import type { CosmicObject, RadialSightlinePoint, StudioState } from '../../../types';
import {
  computeAzimuthalLogNRange,
  computePolarColorRange,
  computePolarRingLayout,
  renderAzimuthalBimodalityProfile,
  renderAzimuthalPolarMap,
} from '../analysisAzimuthal';
import type { AnalysisPalette, PlotRect } from '../analysisTypes';

interface RecordedCall {
  op: string;
  args: unknown[];
}

function createMockCtx() {
  const calls: RecordedCall[] = [];
  const state: Record<string, unknown> = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  };
  const ctx = new Proxy(
    {
      save: () => calls.push({ op: 'save', args: [] }),
      restore: () => calls.push({ op: 'restore', args: [] }),
      beginPath: () => calls.push({ op: 'beginPath', args: [] }),
      closePath: () => calls.push({ op: 'closePath', args: [] }),
      moveTo: (x: number, y: number) => calls.push({ op: 'moveTo', args: [x, y] }),
      lineTo: (x: number, y: number) => calls.push({ op: 'lineTo', args: [x, y] }),
      arc: (...args: unknown[]) => calls.push({ op: 'arc', args }),
      ellipse: (...args: unknown[]) => calls.push({ op: 'ellipse', args }),
      rect: (...args: unknown[]) => calls.push({ op: 'rect', args }),
      roundRect: (...args: unknown[]) => calls.push({ op: 'roundRect', args }),
      clip: () => calls.push({ op: 'clip', args: [] }),
      fill: () => calls.push({ op: 'fill', args: [] }),
      stroke: () => calls.push({ op: 'stroke', args: [] }),
      fillRect: (...args: unknown[]) => calls.push({ op: 'fillRect', args }),
      strokeRect: (...args: unknown[]) => calls.push({ op: 'strokeRect', args }),
      setLineDash: (d: number[]) => calls.push({ op: 'setLineDash', args: [d] }),
      translate: (x: number, y: number) => calls.push({ op: 'translate', args: [x, y] }),
      rotate: (a: number) => calls.push({ op: 'rotate', args: [a] }),
      fillText: (text: string, x: number, y: number) =>
        calls.push({ op: 'fillText', args: [text, x, y] }),
      strokeText: (text: string, x: number, y: number) =>
        calls.push({ op: 'strokeText', args: [text, x, y] }),
      measureText: (text: string) => ({ width: text.length * 6.5 }),
    },
    {
      get(target, prop: string) {
        if (prop in target) return (target as Record<string, unknown>)[prop];
        return state[prop];
      },
      set(_target, prop: string, value: unknown) {
        state[prop] = value;
        return true;
      },
    },
  );
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

function makePalette(): AnalysisPalette {
  return {
    isLight: false,
    canvasBg: '#07080b',
    cardBg: '#111216',
    surface2: '#1a1c24',
    borderHairline: 'rgba(255,255,255,0.08)',
    borderStrong: 'rgba(255,255,255,0.16)',
    gridLine: 'rgba(255,255,255,0.06)',
    textPrimary: '#f4f5f7',
    textSecondary: '#b0b5c0',
    textMuted: '#7f8696',
    gold: '#dca843',
    goldBright: '#fbbf24',
    goldGlow: 'rgba(251,191,36,0.34)',
    accentText: '#f0cb78',
    accentBorder: 'rgba(217,164,65,0.44)',
    accentSoft: 'rgba(217,164,65,0.14)',
    dotFill: 'rgba(56,189,248,0.72)',
    dotStroke: 'rgba(186,230,253,0.35)',
    dotHover: '#e0f2fe',
    medianStroke: '#38bdf8',
    bandFill: 'rgba(56,189,248,0.14)',
    bandStroke: 'rgba(56,189,248,0.28)',
    contourStroke: 'rgba(228,228,231,0.24)',
    contourFill: 'rgba(255,255,255,0.025)',
    contourLabel: 'rgba(176,181,192,0.78)',
    isobarStroke: 'rgba(255,255,255,0.055)',
    phaseCold: '#38bdf8',
    phaseWarm: '#fbbf24',
    phaseHot: '#f87171',
    r200Stroke: 'rgba(220,168,67,0.42)',
    compareLine: '#38bdf8',
    compareBandFill: 'rgba(56,189,248,0.14)',
    compareBandStroke: 'rgba(56,189,248,0.34)',
    compareText: '#38bdf8',
    activeCompareLine: '#fbbf24',
    activeCompareBandFill: 'rgba(251,191,36,0.14)',
    activeCompareBandStroke: 'rgba(251,191,36,0.36)',
    activeCompareText: '#fbbf24',
    losNhLine: '#f59e0b',
    losNhFill: 'rgba(245,158,11,0.10)',
    losNhText: '#fbbf24',
    losTLine: '#22d3ee',
    losTText: '#67e8f9',
    losCoolBandFill: 'rgba(56,189,248,0.085)',
    losCoolBandStroke: 'rgba(56,189,248,0.34)',
    losCoolBandText: '#7dd3fc',
    losWarmBandFill: 'rgba(251,191,36,0.075)',
    losWarmBandStroke: 'rgba(251,191,36,0.34)',
    losWarmBandText: '#fcd34d',
    losRefLine: 'rgba(226,232,240,0.42)',
    losRefText: '#cbd5e1',
    losCrosshair: 'rgba(251,191,36,0.88)',
  };
}

function makeMockState(colorblindSafe = false): StudioState {
  const activeObject = {
    id: 'tng50_halo_1',
    name: 'TNG50 Halo 1',
    scale: 'cgm',
    r200c: 200,
    boxSizeKpc: 600,
  } as unknown as CosmicObject;
  return {
    activeObject,
    colorblindSafe,
  } as unknown as StudioState;
}

function makePt(bPhys: number, azimuthDeg: number, logN: number, isActive = false): RadialSightlinePoint {
  return {
    id: `az_${bPhys}_${azimuthDeg}`,
    index: 0,
    bPhys,
    bKpc: bPhys,
    logN,
    azimuthDeg,
    inclinationDeg: 60,
    orientation: 'edge-on',
    isActive,
    isStarred: false,
    isEstimated: false,
    nComp: 1,
  };
}

function makeAzResult(): AzimuthalProfileResult {
  return {
    threshold: 14.0,
    total_rays: 12,
    major_n_rays: 6,
    minor_n_rays: 6,
    major_median: 13.7,
    minor_median: 14.5,
    delta_log_n: 0.8,
    major_fc: 0.33,
    major_fc_lo68: 0.17,
    major_fc_hi68: 0.54,
    minor_fc: 0.83,
    minor_fc_lo68: 0.63,
    minor_fc_hi68: 0.94,
    mann_whitney_u: 4,
    mann_whitney_z: 2.6,
    p_value: 0.009,
    bins: [
      {
        phi_lo: 0,
        phi_hi: 30,
        n_rays: 6,
        n_detected: 2,
        fc: 0.33,
        fc_lo68: 0.17,
        fc_hi68: 0.54,
        median_log_n: 13.7,
        p25_log_n: 13.4,
        p75_log_n: 14.0,
      },
      {
        phi_lo: 60,
        phi_hi: 90,
        n_rays: 6,
        n_detected: 5,
        fc: 0.83,
        fc_lo68: 0.63,
        fc_hi68: 0.94,
        median_log_n: 14.5,
        p25_log_n: 14.2,
        p75_log_n: 14.8,
      },
    ],
  };
}

describe('analysisAzimuthal', () => {
  it('computePolarColorRange handles empty, single, narrow, and wide logN distributions', () => {
    assert.deepEqual(computePolarColorRange([]), { cMin: 12.0, cMax: 15.5 });
    assert.deepEqual(computePolarColorRange([{ logN: 14.0 }]), { cMin: 13.5, cMax: 14.5 });
    const narrow = computePolarColorRange([{ logN: 14.0 }, { logN: 14.1 }]);
    assert.ok(narrow.cMax - narrow.cMin >= 0.8);
    const wide = computePolarColorRange([{ logN: 12.2 }, { logN: 14.0 }, { logN: 15.8 }]);
    assert.ok(wide.cMin <= 12.5 && wide.cMax >= 15.5);
  });

  it('computePolarRingLayout uses clean 50-kpc rings for CGM kpc halos and niceTicks otherwise', () => {
    const cgm = computePolarRingLayout([{ bPhys: 180 }], 200, 'kpc');
    assert.equal(cgm.bMax, 200);
    assert.deepEqual(cgm.ringValues, [50, 100, 150, 200]);

    const other = computePolarRingLayout([{ bPhys: 12 }], 15, 'pc');
    assert.ok(other.bMax >= 14);
    assert.ok(other.ringValues.length >= 2);
  });

  it('computeAzimuthalLogNRange spans data and threshold with minimum 1.0 dex height', () => {
    const empty = computeAzimuthalLogNRange([], 14.0);
    assert.equal(empty.yLo, 12.8);
    assert.equal(empty.yHi, 15.2);

    const tight = computeAzimuthalLogNRange([{ logN: 14.0 }, { logN: 14.05 }], 14.0);
    assert.ok(tight.yHi - tight.yLo >= 1.0);
  });

  it('renderAzimuthalPolarMap projects sightlines and renders CVD badge when colorblindSafe is set', () => {
    const { ctx, calls } = createMockCtx();
    const card: PlotRect = { x: 0, y: 0, w: 360, h: 320 };
    const pts = [
      makePt(50, 15, 13.8, false),
      makePt(110, 85, 14.7, true),
      makePt(140, 210, 14.1, false),
    ];

    const cache = renderAzimuthalPolarMap({
      ctx,
      card,
      pal: makePalette(),
      st: makeMockState(true),
      isExport: false,
      selectedIon: 'OVI',
      radialPoints: pts,
      hoveredAzPolarIdx: 0,
    });

    assert.equal(cache.screenPts.length, 3);
    assert.ok(cache.radiusPx >= 32);
    const texts = calls.filter((c) => c.op === 'fillText').map((c) => String(c.args[0]));
    assert.ok(texts.some((t) => t === '90° Outflow'));
    assert.ok(texts.some((t) => t === 'cividis (CVD)'));
  });

  it('renderAzimuthalBimodalityProfile renders top logN and bottom fc tiers with stat pill', () => {
    const { ctx, calls } = createMockCtx();
    const card: PlotRect = { x: 0, y: 0, w: 500, h: 320 };
    const pts = [
      makePt(50, 15, 13.6, false),
      makePt(110, 82, 14.6, true),
    ];

    const res = renderAzimuthalBimodalityProfile({
      ctx,
      card,
      pal: makePalette(),
      st: makeMockState(false),
      isExport: false,
      selectedIon: 'OVI',
      fcThreshold: 14.0,
      radialPoints: pts,
      srcPts: pts,
      result: makeAzResult(),
      hoveredAzBinIdx: 1,
      activeObsSurvey: null,
      obsAzPts: [],
      hoveredObsPoint: null,
    });

    assert.equal(res.cache.bins.length, 2);
    assert.deepEqual(res.obsAzHits, []);
    const texts = calls.filter((c) => c.op === 'fillText').map((c) => String(c.args[0]));
    assert.ok(texts.some((t) => t === 'Major (Disk)'));
    assert.ok(texts.some((t) => t === 'Minor (Outflow)'));
    assert.ok(texts.some((t) => t.includes('+0.80')));
  });
});
