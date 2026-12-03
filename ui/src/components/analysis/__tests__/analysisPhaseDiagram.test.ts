import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CosmicObject, PhaseParcelPoint, StudioState } from '../../../types';
import {
  PHASE_CONTOUR_REGIONS,
  PHASE_ISOBAR_LOG_P,
  clearCloudyBandCanvasCache,
  computePhaseIsobarEndpoints,
  getCloudyBandCanvas,
  renderPhaseDiagram,
  selectCloudyBadgeText,
} from '../analysisPhaseDiagram';
import type {
  AnalysisPalette,
  CloudyIonLocusSlice,
  CloudyModelId,
  CloudyModelSpec,
  PlotRect,
} from '../analysisTypes';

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
    globalAlpha: 1,
    imageSmoothingEnabled: true,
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
      drawImage: (...args: unknown[]) => calls.push({ op: 'drawImage', args }),
      fillText: (text: string, x: number, y: number) =>
        calls.push({ op: 'fillText', args: [text, x, y] }),
      strokeText: (text: string, x: number, y: number) =>
        calls.push({ op: 'strokeText', args: [text, x, y] }),
      measureText: (text: string) => ({ width: text.length * 6.5 }),
      createLinearGradient: () => ({ addColorStop: () => {} }),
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

function makePalette(isLight = false): AnalysisPalette {
  return {
    isLight,
    canvasBg: isLight ? '#ebebe5' : '#07080b',
    cardBg: isLight ? '#fcfcf9' : '#111216',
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

const MODEL_SPECS: Record<CloudyModelId, CloudyModelSpec> = {
  'c17-fg11': {
    id: 'c17-fg11',
    selectLabel: 'CLOUDY c17.03 (FG11)',
    badgeLong: 'CLOUDY c17.03 (FG11)',
    badgeShort: 'c17 FG11',
  },
  'c23-fg20': {
    id: 'c23-fg20',
    selectLabel: 'FG20 approx.',
    badgeLong: 'FG20 approx. (c17.03 + offsets)',
    badgeShort: 'FG20 approx.',
  },
};

function makeMockState(): StudioState {
  const activeObject = {
    id: 'tng50_halo_1',
    name: 'TNG50 Halo 1',
    scale: 'cgm',
    r200c: 210,
  } as unknown as CosmicObject;
  return {
    activeObject,
    colorblindSafe: false,
  } as unknown as StudioState;
}

describe('analysisPhaseDiagram', () => {
  it('computePhaseIsobarEndpoints satisfies log10(P/kB) = log nH + log T', () => {
    const { yAtLeft, yAtRight } = computePhaseIsobarEndpoints(3, -6, 1);
    assert.equal(yAtLeft, 9);
    assert.equal(yAtRight, 2);
    assert.equal(PHASE_ISOBAR_LOG_P.length, 4);
    assert.equal(PHASE_CONTOUR_REGIONS.length, 4);
  });

  it('selectCloudyBadgeText degrades cleanly from full -> mid -> short as width shrinks', () => {
    const slice = { ion: 'OVI', fMax: 0.22, ciePeakLogT: 5.45 };
    const measure = (t: string) => t.length * 7;
    const full = selectCloudyBadgeText(MODEL_SPECS['c17-fg11'], slice, 500, measure);
    assert.ok(full.includes('CLOUDY c17.03 (FG11)'));
    assert.ok(full.includes('5.45'));

    const mid = selectCloudyBadgeText(MODEL_SPECS['c17-fg11'], slice, 300, measure);
    assert.ok(mid.startsWith('c17 FG11'));
    assert.ok(mid.includes('5.5'));

    const short = selectCloudyBadgeText(MODEL_SPECS['c17-fg11'], slice, 160, measure);
    assert.equal(short, 'c17 FG11 OVI  f=0.22');
  });

  it('getCloudyBandCanvas returns null safely when document is undefined (Node/SSR)', () => {
    clearCloudyBandCanvasCache();
    const slice: CloudyIonLocusSlice = {
      ion: 'OVI',
      z: 0.2,
      model: 'c17-fg11',
      logNhAxis: [-6, -4, -2],
      logTAxis: [4, 5, 6],
      values: new Float32Array([0.01, 0.1, 0.02, 0.05, 0.55, 0.12, 0.01, 0.08, 0.01]),
      nT: 3,
      nNh: 3,
      fMax: 0.55,
      ciePeakLogT: 5.45,
      piePeakLogNh: -4.2,
      contours05: [],
      contours25: [],
      contours50: [],
    };
    const canvas = getCloudyBandCanvas(slice, 'OVI|0.200|c17-fg11', false, -6.5, 1.5, 3.4, 7.6);
    assert.equal(canvas, null);
  });

  it('renderPhaseDiagram renders parcels, Voigt diamonds, CLOUDY contours, and colorbar cleanly', () => {
    const { ctx, calls } = createMockCtx();
    const card: PlotRect = { x: 0, y: 0, w: 520, h: 320 };
    const parcels: PhaseParcelPoint[] = [
      { logNh: -4.2, logT: 5.3, logZ: -0.6, dlKpc: 1.5, weight: 0.7, isComponent: false, vLosKms: -35 },
      { logNh: -2.1, logT: 4.2, logZ: -0.2, dlKpc: 0.8, weight: 1.0, isComponent: true, vLosKms: 12 },
    ];
    const slice: CloudyIonLocusSlice = {
      ion: 'OVI',
      z: 0.2,
      model: 'c17-fg11',
      logNhAxis: [-6, -4, -2],
      logTAxis: [4, 5, 6],
      values: new Float32Array([0.01, 0.1, 0.02, 0.05, 0.55, 0.12, 0.01, 0.08, 0.01]),
      nT: 3,
      nNh: 3,
      fMax: 0.55,
      ciePeakLogT: 5.45,
      piePeakLogNh: -4.2,
      contours05: [[[-5, 5], [-3, 5.5]]],
      contours25: [[[-4.5, 5.2], [-3.5, 5.4]]],
      contours50: [[[-4.2, 5.3], [-3.8, 5.35]]],
    };

    const res = renderPhaseDiagram({
      ctx,
      card,
      pal: makePalette(false),
      st: makeMockState(),
      isExport: false,
      bounds: { xMin: -6.5, xMax: 1.5, yMin: 3.4, yMax: 7.6 },
      selectedIon: 'OVI',
      phaseColorMode: 'fion',
      phaseFromRustSamples: true,
      phaseParcels: parcels,
      hoveredPhaseIdx: 1,
      showCloudyContours: true,
      activeCloudySlice: slice,
      activeCloudySliceKey: 'OVI|0.200|c17-fg11',
      selectedCloudyModel: 'c17-fg11',
      cloudyModelSpecs: MODEL_SPECS,
    });

    assert.equal(res.cache.screenPts.length, 2);
    assert.ok(res.cloudyBadge !== null);
    assert.equal(res.cloudyBadge.modelId, 'c17-fg11');
    assert.ok(res.cloudyBadge.label.includes('OVI'));

    const texts = calls.filter((c) => c.op === 'fillText').map((c) => String(c.args[0]));
    assert.ok(texts.some((t) => t.includes('Voronoi Cells')));
    assert.ok(texts.some((t) => t.includes('f_ion:')));
  });

  it('renderPhaseDiagram omits cloudyBadge mutation during export mode', () => {
    const { ctx } = createMockCtx();
    const card: PlotRect = { x: 0, y: 0, w: 480, h: 300 };
    const slice: CloudyIonLocusSlice = {
      ion: 'CIV',
      z: 0.1,
      model: 'c23-fg20',
      logNhAxis: [-6, -2],
      logTAxis: [4, 6],
      values: new Float32Array([0.1, 0.3, 0.2, 0.05]),
      nT: 2,
      nNh: 2,
      fMax: 0.3,
      ciePeakLogT: 5.0,
      piePeakLogNh: -4.0,
      contours05: [],
      contours25: [],
      contours50: [],
    };
    const res = renderPhaseDiagram({
      ctx,
      card,
      pal: makePalette(true),
      st: makeMockState(),
      isExport: true,
      bounds: { xMin: -6.5, xMax: 1.5, yMin: 3.4, yMax: 7.6 },
      selectedIon: 'CIV',
      phaseColorMode: 'metallicity',
      phaseFromRustSamples: false,
      phaseParcels: [],
      hoveredPhaseIdx: null,
      showCloudyContours: true,
      activeCloudySlice: slice,
      activeCloudySliceKey: 'CIV|0.100|c23-fg20',
      selectedCloudyModel: 'c23-fg20',
      cloudyModelSpecs: MODEL_SPECS,
    });
    assert.equal(res.cloudyBadge, null);
    assert.equal(res.cache.screenPts.length, 0);
  });
});
