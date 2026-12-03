/**
 * Pure 2D and 1D hit-testing helpers for AnalysisView plots (Wave-74C Part 2).
 */
import type { ObsScreenHit } from '../ObsOverlayPicker';
import type { AnalysisPlotRect } from './analysisPlotLayout';

export interface ScreenXY {
  sx: number;
  sy: number;
}

export interface PhaseScreenPoint extends ScreenXY {
  parcel: { isComponent?: boolean };
}

export interface HorizontalBinSpan {
  sxLo: number;
  sxHi: number;
  sxMid?: number;
}

/** Check whether a point (x, y) lies inside `rect` expanded by `pad` pixels on every side. */
export function isPointInRect(
  x: number,
  y: number,
  rect: AnalysisPlotRect,
  pad = 0,
): boolean {
  return (
    x >= rect.x - pad &&
    x <= rect.x + rect.w + pad &&
    y >= rect.y - pad &&
    y <= rect.y + rect.h + pad
  );
}

/** Find the index of the nearest 2D screen point within `maxRadius` pixels (optionally gated by a plot rect). */
export function findNearestScreenPoint(
  screenPts: ReadonlyArray<ScreenXY>,
  x: number,
  y: number,
  maxRadius: number,
  rect?: AnalysisPlotRect,
  rectPad = 10,
): number | null {
  if (rect && !isPointInRect(x, y, rect, rectPad)) {
    return null;
  }
  let bestIdx: number | null = null;
  let bestD2 = maxRadius * maxRadius;
  for (let i = 0; i < screenPts.length; i++) {
    const p = screenPts[i];
    const dx = p.sx - x;
    const dy = p.sy - y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= bestD2) {
      bestD2 = d2;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/** Find the nearest phase-diagram parcel, giving Voigt component anchors a 0.65x distance bias. */
export function findNearestPhasePoint(
  screenPts: ReadonlyArray<PhaseScreenPoint>,
  x: number,
  y: number,
  maxRadius: number,
  rect: AnalysisPlotRect,
): number | null {
  if (!isPointInRect(x, y, rect, 6)) {
    return null;
  }
  let bestIdx: number | null = null;
  let bestD2 = maxRadius * maxRadius;
  for (let i = 0; i < screenPts.length; i++) {
    const sp = screenPts[i];
    const dx = sp.sx - x;
    const dy = sp.sy - y;
    const d2 = dx * dx + dy * dy;
    const bias = sp.parcel.isComponent ? 0.65 : 1.0;
    if (d2 * bias <= bestD2) {
      bestD2 = d2 * bias;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/** Find the hovered azimuthal bin index across the stacked top/bottom bimodality panels. */
export function findNearestAzBinIndex(
  bins: ReadonlyArray<HorizontalBinSpan>,
  topRect: AnalysisPlotRect,
  botRect: AnalysisPlotRect,
  x: number,
  y: number,
): number | null {
  if (!isPointInRect(x, y, topRect, 0) && !isPointInRect(x, y, botRect, 0)) {
    return null;
  }
  for (let i = 0; i < bins.length; i++) {
    const b = bins[i];
    if (x >= b.sxLo && x <= b.sxHi + 0.5) return i;
  }
  return null;
}

/** Find the hovered covering-fraction bin index, falling back to nearest bin midpoint within 24px. */
export function findNearestFcBinIndex(
  bins: ReadonlyArray<HorizontalBinSpan & { sxMid: number }>,
  rect: AnalysisPlotRect,
  x: number,
  y: number,
): number | null {
  if (!isPointInRect(x, y, rect, 6)) {
    return null;
  }
  for (let i = 0; i < bins.length; i++) {
    const b = bins[i];
    if (x >= b.sxLo - 2 && x <= b.sxHi + 2) {
      return i;
    }
  }
  let bestIdx: number | null = null;
  let bestDist = 24;
  for (let i = 0; i < bins.length; i++) {
    const d = Math.abs(bins[i].sxMid - x);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/** Find the nearest 1D line-of-sight sample index along the horizontal axis within `rect`. */
export function findNearestLosSampleIndex(
  screenPts: ReadonlyArray<{ sx: number }>,
  rect: AnalysisPlotRect,
  x: number,
  y: number,
): number | null {
  if (screenPts.length === 0 || !isPointInRect(x, y, rect, 6)) {
    return null;
  }
  let bestIdx = 0;
  let bestDx = Infinity;
  for (let i = 0; i < screenPts.length; i++) {
    const dx = Math.abs(screenPts[i].sx - x);
    if (dx < bestDx) {
      bestDx = dx;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/** Find the nearest observational survey overlay hit within `maxDistPx` pixels (strict `<`). */
export function findNearestObsScreenHit(
  hits: ReadonlyArray<ObsScreenHit>,
  mx: number,
  my: number,
  maxDistPx: number,
): ObsScreenHit | null {
  let best: ObsScreenHit | null = null;
  let bestD2 = maxDistPx * maxDistPx;
  for (const h of hits) {
    const dx = h.sx - mx;
    const dy = h.sy - my;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = h;
    }
  }
  return best;
}
