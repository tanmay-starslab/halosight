/**
 * Pure plotting geometry, axis mapping, bounds computation, card/grid drawing,
 * and tooltip clamping helpers extracted from AnalysisView (Wave-74C Part 2).
 */
import {
  getPhysicalRayBounds,
  unitToKpcFactor,
  type ObsPoint,
  type ObsSurvey,
} from '../../api/client';
import type {
  CosmicObject,
  RadialSightlinePoint,
  ScaleId,
} from '../../types';

export interface AnalysisPlotRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlotInsets {
  left: number;
  top: number;
  right: number;
  bottom: number;
  minW?: number;
  minH?: number;
}

export interface PhaseBounds {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export interface RadialPlotRanges {
  bMin: number;
  bMax: number;
  yMin: number;
  yMax: number;
}

export interface LosPathBounds {
  sMin: number;
  sMax: number;
}

export interface TooltipPosition {
  tipX: number;
  tipY: number;
}

/** Compute an interior plot rectangle inside a card with safe minimum dimensions. */
export function computePlotRect(card: AnalysisPlotRect, insets: PlotInsets): AnalysisPlotRect {
  const minW = insets.minW ?? 60;
  const minH = insets.minH ?? 40;
  return {
    x: card.x + insets.left,
    y: card.y + insets.top,
    w: Math.max(minW, card.w - insets.left - insets.right),
    h: Math.max(minH, card.h - insets.top - insets.bottom),
  };
}

/** Build linear X and Y data-to-canvas coordinate mappers for a plot rectangle. */
export function createPlotMappers(
  plot: AnalysisPlotRect,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  yPad = 0,
): { mapX: (x: number) => number; mapY: (y: number) => number } {
  const xSpan = Math.max(1e-9, xMax - xMin);
  const ySpan = Math.max(1e-9, yMax - yMin);
  const innerH = plot.h - yPad * 2;
  return {
    mapX: (x: number) => plot.x + ((x - xMin) / xSpan) * plot.w,
    mapY: (y: number) => plot.y + yPad + (1 - (y - yMin) / ySpan) * innerH,
  };
}

/** Return the canonical (log n_H, log T) phase-diagram bounds for a cosmic scale. */
export function getPhaseBoundsForScale(scale: ScaleId): PhaseBounds {
  if (scale === 'ISM') return { xMin: -3.2, xMax: 4.2, yMin: 2.0, yMax: 7.4 };
  if (scale === 'ICM') return { xMin: -6.4, xMax: 0.6, yMin: 3.8, yMax: 8.6 };
  if (scale === 'IGM') return { xMin: -7.2, xMax: -0.6, yMin: 3.2, yMax: 7.8 };
  return { xMin: -6.4, xMax: 1.2, yMin: 3.4, yMax: 7.8 };
}

/** Compute line-of-sight path bounds [sMin, sMax] in kpc from samples or active object geometry. */
export function computeLosPathBounds(
  samples: ReadonlyArray<{ s_kpc: number }>,
  activeObject: CosmicObject | null | undefined,
): LosPathBounds {
  if (samples.length >= 2) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const s of samples) {
      if (s.s_kpc < lo) lo = s.s_kpc;
      if (s.s_kpc > hi) hi = s.s_kpc;
    }
    if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo + 1e-6) {
      return { sMin: lo, sMax: hi };
    }
  }
  if (activeObject) {
    const bounds = getPhysicalRayBounds(activeObject);
    const halfKpc = Math.max(0.05, bounds.halfBox * bounds.toKpc * 1.05);
    return { sMin: -halfKpc, sMax: halfKpc };
  }
  return { sMin: -200, sMax: 200 };
}

/** Compute radial profile axis ranges (bMin, bMax, yMin, yMax) including reference & observational overlays. */
export function computeRadialPlotRanges(
  radialPoints: ReadonlyArray<Pick<RadialSightlinePoint, 'bPhys' | 'logN'>>,
  boundsMaxImpact: number,
  refProfile: ReadonlyArray<{ b: number; p25: number; p75: number }>,
  refScale: ScaleId | null,
  objScale: ScaleId,
  obsPts: ReadonlyArray<Pick<ObsPoint, 'y' | 'y_err_lo' | 'y_err_hi'>>,
): RadialPlotRanges {
  let dataBMax = boundsMaxImpact;
  let dataYMin = Infinity;
  let dataYMax = -Infinity;
  for (const p of radialPoints) {
    if (p.bPhys > dataBMax) dataBMax = p.bPhys;
    if (p.logN < dataYMin) dataYMin = p.logN;
    if (p.logN > dataYMax) dataYMax = p.logN;
  }
  if (refScale !== null && refProfile.length >= 2) {
    let refBMax = 0;
    for (const rp of refProfile) {
      if (rp.b > refBMax) refBMax = rp.b;
      if (rp.p25 < dataYMin) dataYMin = rp.p25;
      if (rp.p75 > dataYMax) dataYMax = rp.p75;
    }
    if ((refScale === objScale || refBMax <= boundsMaxImpact * 4) && refBMax > dataBMax) {
      dataBMax = refBMax;
    }
  }
  const bMin = 0;
  const bMax = Math.max(1e-3, dataBMax * 1.05);

  for (const op of obsPts) {
    if (Number.isFinite(op.y)) {
      if (op.y - op.y_err_lo < dataYMin) dataYMin = op.y - op.y_err_lo;
      if (op.y + op.y_err_hi > dataYMax) dataYMax = op.y + op.y_err_hi;
    }
  }

  if (!Number.isFinite(dataYMin) || !Number.isFinite(dataYMax)) {
    dataYMin = 12.0;
    dataYMax = 16.0;
  }
  let yMin = Math.floor((dataYMin - 0.45) * 2) / 2;
  let yMax = Math.ceil((dataYMax + 0.55) * 2) / 2;
  if (yMax - yMin < 2.8) {
    const mid = (yMin + yMax) * 0.5;
    yMin = Math.floor((mid - 1.5) * 2) / 2;
    yMax = Math.ceil((mid + 1.5) * 2) / 2;
  }

  return { bMin, bMax, yMin, yMax };
}

/** Compute covering fraction x-axis upper bound (bMax) including optional pinned reference bins. */
export function computeCoveringFractionBMax(
  radialPoints: ReadonlyArray<Pick<RadialSightlinePoint, 'bPhys'>>,
  boundsMaxImpact: number,
  refBins: ReadonlyArray<{ bHi: number }> | null,
  refScale: ScaleId | null,
  objScale: ScaleId,
): number {
  let dataBMax = boundsMaxImpact;
  for (const p of radialPoints) {
    if (p.bPhys > dataBMax) dataBMax = p.bPhys;
  }
  if (refScale !== null && refBins && refBins.length >= 1) {
    let refBMax = 0;
    for (const b of refBins) {
      if (b.bHi > refBMax) refBMax = b.bHi;
    }
    if ((refScale === objScale || refBMax <= boundsMaxImpact * 4) && refBMax > dataBMax) {
      dataBMax = refBMax;
    }
  }
  return Math.max(1e-3, dataBMax * 1.05);
}

/** Map an observational survey X value (R/R_vir, kpc, or native units) to the active object's physical impact parameter. */
export function mapObsXToPhysB(
  x: number,
  xAlt: number | null,
  survey: Pick<ObsSurvey, 'x_unit'>,
  obj: CosmicObject,
  unit: CosmicObject['unit'],
  catalogR200Kpc: number | null | undefined,
): number {
  const toKpc = unitToKpcFactor(unit);
  const r200Kpc =
    catalogR200Kpc ??
    (obj.r200c && obj.r200c > 0 ? obj.r200c : null);
  const xUnitLow = survey.x_unit.toLowerCase();
  if (xUnitLow.includes('r_vir') || xUnitLow.includes('r200') || xUnitLow.includes('rvir')) {
    if (r200Kpc && toKpc > 0) {
      return (x * r200Kpc) / toKpc;
    }
    if (xAlt !== null && Number.isFinite(xAlt) && toKpc > 0) {
      return xAlt / toKpc;
    }
    const bounds = getPhysicalRayBounds(obj);
    return x * bounds.maxImpact;
  }
  if (xUnitLow === 'kpc' && toKpc > 0) {
    return x / toKpc;
  }
  return x;
}

/** Compute clamped tooltip (left, top) coordinates within either a plot card rect or the grid container. */
export function computeTooltipPosition(
  gx: number,
  gy: number,
  tipW: number,
  tipH: number,
  wrapW: number,
  wrapH: number,
  offsetX: number,
  offsetY: number,
  clampRect?: AnalysisPlotRect,
): TooltipPosition {
  let tipX: number;
  let tipY: number;
  if (clampRect) {
    const plotLeft = offsetX + clampRect.x;
    const plotRight = plotLeft + clampRect.w;
    const plotTop = offsetY + clampRect.y;
    const plotBottom = plotTop + clampRect.h;
    const preferredX = gx + 12 + tipW <= plotRight - 8 ? gx + 12 : gx - tipW - 12;
    const minX = plotLeft + 8;
    const maxX = Math.max(minX, plotRight - tipW - 8);
    tipX = Math.max(minX, Math.min(maxX, preferredX));

    const preferredY = gy - tipH - 10 >= plotTop + 4 ? gy - tipH - 10 : gy + 12;
    const minY = Math.max(6, plotTop + 4);
    const maxY = Math.max(minY, Math.min(wrapH - tipH - 8, plotBottom - tipH - 4));
    tipY = Math.max(minY, Math.min(maxY, preferredY));
  } else {
    tipX = Math.max(8, Math.min(wrapW - tipW - 8, gx + 12));
    tipY = gy - tipH - 10 >= 6 ? gy - tipH - 10 : Math.min(wrapH - tipH - 8, gy + 14);
  }
  return { tipX: Math.round(tipX), tipY: Math.round(tipY) };
}

/** Draw a standard rounded-rectangle analysis card background and border. */
export function drawPlotCardFrame(
  ctx: CanvasRenderingContext2D,
  card: AnalysisPlotRect,
  cardBg: string,
  borderHairline: string,
  radius = 8,
): void {
  ctx.fillStyle = cardBg;
  ctx.strokeStyle = borderHairline;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(card.x, card.y, card.w, card.h, radius);
  ctx.fill();
  ctx.stroke();
}

/** Draw interior vertical/horizontal gridlines and a 1px hairline plot frame. */
export function drawPlotGridAndFrame(
  ctx: CanvasRenderingContext2D,
  plot: AnalysisPlotRect,
  xTicks: ReadonlyArray<number>,
  yTicks: ReadonlyArray<number>,
  mapX: (x: number) => number,
  mapY: (y: number) => number,
  gridColor: string,
  borderColor: string,
): void {
  ctx.strokeStyle = gridColor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const xt of xTicks) {
    const gx = Math.round(mapX(xt)) + 0.5;
    if (gx >= plot.x && gx <= plot.x + plot.w) {
      ctx.moveTo(gx, plot.y);
      ctx.lineTo(gx, plot.y + plot.h);
    }
  }
  for (const yt of yTicks) {
    const gy = Math.round(mapY(yt)) + 0.5;
    if (gy >= plot.y && gy <= plot.y + plot.h) {
      ctx.moveTo(plot.x, gy);
      ctx.lineTo(plot.x + plot.w, gy);
    }
  }
  ctx.stroke();

  ctx.strokeStyle = borderColor;
  ctx.strokeRect(plot.x + 0.5, plot.y + 0.5, plot.w - 1, plot.h - 1);
}
