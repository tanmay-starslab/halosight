import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CosmicObject, RadialSightlinePoint, StudioState } from '../../../types';
import {
  interpolateRefMedian,
  renderRadialProfile,
  selectRadialDotRadius,
} from '../analysisRadialProfile';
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
    globalAlpha: 1,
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
      createRadialGradient: () => ({ addColorStop: () => {} }),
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

function makeRadialPoint(bPhys: number, logN: number, isActive = false): RadialSightlinePoint {
  return {
    id: `sl_${bPhys}`,
    index: 0,
    bPhys,
    bKpc: bPhys,
    logN,
    azimuthDeg: 30,
    inclinationDeg: 60,
    orientation: 'edge-on',
    isActive,
    isStarred: false,
    isEstimated: false,
    nComp: 2,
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

describe('analysisRadialProfile', () => {
  it('selectRadialDotRadius scales down for dense sightline catalogs', () => {
    assert.equal(selectRadialDotRadius(40), 3.8);
    assert.equal(selectRadialDotRadius(120), 3.2);
    assert.equal(selectRadialDotRadius(300), 2.6);
  });

  it('interpolateRefMedian clamps endpoints and linearly interpolates interior points', () => {
    const profile = [
      { b: 20, med: 15.0 },
      { b: 100, med: 13.0 },
    ];
    assert.equal(interpolateRefMedian([], 50), 0);
    assert.equal(interpolateRefMedian(profile, 5), 15.0);
    assert.equal(interpolateRefMedian(profile, 200), 13.0);
    assert.ok(Math.abs(interpolateRefMedian(profile, 60) - 14.0) < 1e-9);
  });

  it('renderRadialProfile renders sightlines, active highlight, and returns screen coordinates', () => {
    const { ctx, calls } = createMockCtx();
    const card: PlotRect = { x: 0, y: 0, w: 540, h: 320 };
    const pts = [
      makeRadialPoint(25, 14.8, false),
      makeRadialPoint(75, 14.2, true),
      makeRadialPoint(140, 13.5, false),
      makeRadialPoint(190, 13.1, false),
    ];

    const res = renderRadialProfile({
      ctx,
      card,
      pal: makePalette(),
      st: makeMockState(),
      isExport: false,
      selectedIon: 'OVI',
      radialPoints: pts,
      hoveredRadialIdx: 0,
      activeCatalog: null,
      pinnedRef: null,
      compareMode: 'overlay',
      blinkSide: 'active',
      activeObsSurvey: null,
      activeObsSubSample: null,
      obsPts: [],
      hoveredObsPoint: null,
      buildRefRadialPoints: () => [],
      computeRunningProfile: () => [
        { b: 30, med: 14.7, p16: 14.3, p84: 15.0 },
        { b: 150, med: 13.4, p16: 13.0, p84: 13.8 },
      ],
      computeRunningIqrProfile: () => [],
      mapObsXToPhysB: (x) => x,
    });

    assert.equal(res.cache.screenPts.length, 4);
    assert.deepEqual(res.obsRadialHits, []);
    const texts = calls.filter((c) => c.op === 'fillText').map((c) => String(c.args[0]));
    assert.ok(texts.some((t) => t.includes('logN 14.20')));
    assert.ok(texts.some((t) => t.includes('OVI')));
  });

  it('renderRadialProfile renders diff mode cleanly when a pinned reference is present', () => {
    const { ctx, calls } = createMockCtx();
    const card: PlotRect = { x: 0, y: 0, w: 540, h: 320 };
    const pts = [
      makeRadialPoint(25, 14.8),
      makeRadialPoint(75, 14.2),
      makeRadialPoint(140, 13.5),
      makeRadialPoint(190, 13.1),
    ];

    const res = renderRadialProfile({
      ctx,
      card,
      pal: makePalette(),
      st: makeMockState(),
      isExport: true,
      selectedIon: 'HI',
      radialPoints: pts,
      hoveredRadialIdx: null,
      activeCatalog: null,
      pinnedRef: {
        id: 'ref_1',
        label: 'Illustris Ref',
        scale: 'cgm',
      } as never,
      compareMode: 'diff',
      blinkSide: 'active',
      activeObsSurvey: null,
      activeObsSubSample: null,
      obsPts: [],
      hoveredObsPoint: null,
      buildRefRadialPoints: () => pts,
      computeRunningProfile: () => [
        { b: 30, med: 14.7, p16: 14.3, p84: 15.0 },
        { b: 150, med: 13.4, p16: 13.0, p84: 13.8 },
      ],
      computeRunningIqrProfile: () => [
        { b: 30, med: 14.3, p25: 14.0, p75: 14.6 },
        { b: 150, med: 13.2, p25: 12.9, p75: 13.5 },
      ],
      mapObsXToPhysB: (x) => x,
    });

    assert.equal(res.obsRadialHits, null);
    assert.equal(res.cache.screenPts.length, 0);
    const texts = calls.filter((c) => c.op === 'fillText').map((c) => String(c.args[0]));
    assert.ok(texts.some((t) => t.includes('Active − Ref')));
  });
});
