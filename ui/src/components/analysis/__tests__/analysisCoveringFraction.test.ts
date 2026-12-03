import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CosmicObject, RadialSightlinePoint, StudioState } from '../../../types';
import {
  nearestRefBinFc,
  renderCoveringFraction,
  type CoveringFractionSummary,
} from '../analysisCoveringFraction';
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
    lineCap: 'butt',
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

function makeSummary(): CoveringFractionSummary {
  return {
    bins: [
      { binIndex: 0, bLo: 0, bHi: 75, bMid: 37.5, bMedian: 35, k: 8, n: 10, fc: 0.8, lo: 0.65, hi: 0.9 },
      { binIndex: 1, bLo: 75, bHi: 150, bMid: 112.5, bMedian: 110, k: 4, n: 10, fc: 0.4, lo: 0.26, hi: 0.56 },
    ],
    overallK: 12,
    overallN: 20,
    overallFc: 0.6,
    overallLo: 0.49,
    overallHi: 0.7,
  };
}

function makeMockState(): StudioState {
  const activeObject = {
    id: 'tng50_halo_1',
    name: 'TNG50 Halo 1',
    scale: 'cgm',
    r200c: 200,
    boxSizeKpc: 600,
  } as unknown as CosmicObject;
  return {
    activeObject,
    colorblindSafe: false,
  } as unknown as StudioState;
}

describe('analysisCoveringFraction', () => {
  it('nearestRefBinFc selects the closest radial annulus bin', () => {
    const bins = [
      { bMid: 25, fc: 0.9 },
      { bMid: 100, fc: 0.45 },
      { bMid: 180, fc: 0.1 },
    ];
    assert.equal(nearestRefBinFc([], 50), 0);
    assert.equal(nearestRefBinFc(bins, 30), 0.9);
    assert.equal(nearestRefBinFc(bins, 90), 0.45);
    assert.equal(nearestRefBinFc(bins, 160), 0.1);
  });

  it('renderCoveringFraction renders bins, Wilson CI bars, map pixel curve, and returns cache', () => {
    const { ctx, calls } = createMockCtx();
    const card: PlotRect = { x: 0, y: 0, w: 540, h: 300 };
    const pts: RadialSightlinePoint[] = [
      {
        id: 'sl_1',
        index: 0,
        bPhys: 40,
        bKpc: 40,
        logN: 14.5,
        azimuthDeg: 15,
        inclinationDeg: 60,
        orientation: 'edge-on',
        isActive: true,
        isStarred: false,
        isEstimated: false,
        nComp: 1,
      },
    ];

    const res = renderCoveringFraction({
      ctx,
      card,
      pal: makePalette(),
      st: makeMockState(),
      isExport: false,
      selectedIon: 'OVI',
      fcThreshold: 14.0,
      radialPoints: pts,
      hoveredFcBinIdx: 0,
      activeCatalog: null,
      pinnedRef: null,
      compareMode: 'overlay',
      blinkSide: 'active',
      activeObsSurvey: null,
      obsFcPts: [],
      hoveredObsPoint: null,
      mapFcCurve: [
        { rKpc: 20, fc: 0.92 },
        { rKpc: 80, fc: 0.55 },
        { rKpc: 150, fc: null },
      ],
      buildRefRadialPoints: () => [],
      computeCoveringFractionBins: () => makeSummary(),
      mapObsXToPhysB: (x) => x,
    });

    assert.equal(res.cache.bins.length, 2);
    assert.equal(res.cache.overallK, 12);
    assert.equal(res.cache.overallN, 20);
    assert.equal(res.cache.overallFc, 0.6);
    assert.deepEqual(res.obsFcHits, []);

    const texts = calls.filter((c) => c.op === 'fillText').map((c) => String(c.args[0]));
    assert.ok(texts.some((t) => t === 'Map pixels'));
    assert.ok(texts.some((t) => t === '8/10'));
  });

  it('renderCoveringFraction renders pinned-reference diff mode without throwing', () => {
    const { ctx } = createMockCtx();
    const card: PlotRect = { x: 0, y: 0, w: 520, h: 280 };
    const pts: RadialSightlinePoint[] = [
      {
        id: 'sl_1',
        index: 0,
        bPhys: 40,
        bKpc: 40,
        logN: 14.5,
        azimuthDeg: 15,
        inclinationDeg: 60,
        orientation: 'edge-on',
        isActive: false,
        isStarred: false,
        isEstimated: false,
        nComp: 1,
      },
    ];
    const res = renderCoveringFraction({
      ctx,
      card,
      pal: makePalette(),
      st: makeMockState(),
      isExport: true,
      selectedIon: 'CIV',
      fcThreshold: 13.5,
      radialPoints: pts,
      hoveredFcBinIdx: null,
      activeCatalog: null,
      pinnedRef: { id: 'ref_1', label: 'Ref Halo', scale: 'cgm' } as never,
      compareMode: 'diff',
      blinkSide: 'active',
      activeObsSurvey: null,
      obsFcPts: [],
      hoveredObsPoint: null,
      mapFcCurve: null,
      buildRefRadialPoints: () => pts,
      computeCoveringFractionBins: () => makeSummary(),
      mapObsXToPhysB: (x) => x,
    });

    assert.equal(res.obsFcHits, null);
    assert.equal(res.cache.bins.length, 2);
  });
});
