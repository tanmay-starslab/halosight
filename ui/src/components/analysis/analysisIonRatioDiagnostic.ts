import type { AnalysisIonKey } from '../../types';
import { formatCloudyRatioMetallicityTag, formatRatioGuideLabel } from './analysisExport';
import {
  normalizeCloudyIonKey,
  type CloudyIonRatioBand,
  type CloudyModelId,
  type CloudyModelSpec,
  type IonIonPlotCache,
  type IonIonPoint,
  type PlotRect,
} from './analysisTypes';

export const CLOUDY_MODEL_SPECS: Record<CloudyModelId, CloudyModelSpec> = {
  'c17-fg11': {
    id: 'c17-fg11',
    selectLabel: 'c17.03 FG11',
    badgeLong: 'CLOUDY c17.03 FG11',
    badgeShort: 'CLOUDY c17.03',
  },
  'c23-fg20': {
    id: 'c23-fg20',
    selectLabel: 'FG20 approx.',
    badgeLong: 'FG20 approx. (c17.03 + offsets)',
    badgeShort: 'FG20 approx.',
  },
};

export interface IonIonAxisBounds {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  bMin: number;
  bMax: number;
}

export interface IonRatioGuideSegment {
  decadeOffset: number;
  xStart: number;
  yStart: number;
  xEnd: number;
  yEnd: number;
  isUnity: boolean;
  isPrimary: boolean;
  label: {
    text: string;
    x: number;
    y: number;
    isPrimary: boolean;
  } | null;
}

export type CloudyRatioRegime = 'CIE/PIE' | 'CIE' | 'PIE' | null;

export interface CloudyRatioBadgeLayout {
  rect: PlotRect;
  compactSingleRow: boolean;
  headerText: string;
  cieText: string | null;
  pieText: string | null;
  modelSpec: CloudyModelSpec;
}

export interface CloudyRatioBadgeLayoutInput {
  cloudyRatio: CloudyIonRatioBand;
  selectedCloudyModel: CloudyModelId;
  plot: PlotRect;
  screenPts: IonIonPlotCache['screenPts'];
  activeTagRect: PlotRect | null;
  showFcThreshLine: boolean;
  fcThreshY: number;
  isExport: boolean;
  measureHeaderWidth: (text: string) => number;
  measureRow2TextWidth: (text: string) => number;
}

/**
 * Normalize a raw CLOUDY model identifier string into a canonical CloudyModelId.
 */
export function normalizeCloudyModelId(raw: string | null | undefined): CloudyModelId {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'c23-fg20' || v === 'c23' || v === 'c23.01' || v === 'fg20' || v.includes('c23')) {
    return 'c23-fg20';
  }
  return 'c17-fg11';
}

/**
 * Compute padded half-dex-aligned X/Y and impact-parameter bounds for the Ion-Ion scatter plot.
 */
export function computeIonIonAxisBounds(
  points: IonIonPoint[],
  defaultMaxImpact: number,
): IonIonAxisBounds {
  let dataXMin = Infinity;
  let dataXMax = -Infinity;
  let dataYMin = Infinity;
  let dataYMax = -Infinity;
  let dataBMax = defaultMaxImpact;

  for (const item of points) {
    if (item.logNX < dataXMin) dataXMin = item.logNX;
    if (item.logNX > dataXMax) dataXMax = item.logNX;
    if (item.logNY < dataYMin) dataYMin = item.logNY;
    if (item.logNY > dataYMax) dataYMax = item.logNY;
    if (item.pt.bPhys > dataBMax) dataBMax = item.pt.bPhys;
  }

  if (!Number.isFinite(dataXMin) || !Number.isFinite(dataXMax)) {
    dataXMin = 12.0;
    dataXMax = 18.0;
  }
  if (!Number.isFinite(dataYMin) || !Number.isFinite(dataYMax)) {
    dataYMin = 12.0;
    dataYMax = 16.0;
  }

  let xMin = Math.floor((dataXMin - 0.45) * 2) / 2;
  let xMax = Math.ceil((dataXMax + 0.45) * 2) / 2;
  if (xMax - xMin < 2.5) {
    const mid = (xMin + xMax) * 0.5;
    xMin = Math.floor((mid - 1.35) * 2) / 2;
    xMax = Math.ceil((mid + 1.35) * 2) / 2;
  }

  let yMin = Math.floor((dataYMin - 0.45) * 2) / 2;
  let yMax = Math.ceil((dataYMax + 0.55) * 2) / 2;
  if (yMax - yMin < 2.5) {
    const mid = (yMin + yMax) * 0.5;
    yMin = Math.floor((mid - 1.35) * 2) / 2;
    yMax = Math.ceil((mid + 1.35) * 2) / 2;
  }

  const bMin = 0;
  const bMax = Math.max(1e-3, dataBMax);
  return { xMin, xMax, yMin, yMax, bMin, bMax };
}

/**
 * Compute clipped diagonal constant-ratio guide segments y = x + d and their label anchors.
 */
export function computeIonRatioGuideLines(
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
  plot: PlotRect,
  mapX: (v: number) => number,
  mapY: (v: number) => number,
): IonRatioGuideSegment[] {
  const minOffset = Math.ceil(yMin - xMax);
  const maxOffset = Math.floor(yMax - xMin);
  const segments: IonRatioGuideSegment[] = [];

  for (let d = Math.max(-6, minOffset); d <= Math.min(4, maxOffset); d++) {
    const xStart = Math.max(xMin, yMin - d);
    const xEnd = Math.min(xMax, yMax - d);
    if (!(xEnd > xStart + 0.05)) continue;
    const yStart = xStart + d;
    const yEnd = xEnd + d;
    const isUnity = d === 0;
    const isPrimary = d === -1 || d === 0 || d === 1;

    const frac = 0.84;
    const lx = mapX(xStart + (xEnd - xStart) * frac);
    const ly = mapY(yStart + (yEnd - yStart) * frac);
    const label =
      lx > plot.x + 18 &&
      lx < plot.x + plot.w - 18 &&
      ly > plot.y + 12 &&
      ly < plot.y + plot.h - 14
        ? { text: formatRatioGuideLabel(d), x: lx, y: ly, isPrimary }
        : null;

    segments.push({
      decadeOffset: d,
      xStart,
      yStart,
      xEnd,
      yEnd,
      isUnity,
      isPrimary,
      label,
    });
  }

  return segments;
}

/**
 * Return the active CLOUDY ratio band only when enabled and matching the current (Y, X) ion pair.
 */
export function resolveActiveCloudyRatioBand(
  showCloudyRatio: boolean,
  selectedIonY: AnalysisIonKey,
  selectedIonX: AnalysisIonKey,
  activeCloudyRatio: CloudyIonRatioBand | null,
): CloudyIonRatioBand | null {
  if (
    !showCloudyRatio ||
    selectedIonY === selectedIonX ||
    !activeCloudyRatio ||
    activeCloudyRatio.ionNum !== normalizeCloudyIonKey(selectedIonY) ||
    activeCloudyRatio.ionDen !== normalizeCloudyIonKey(selectedIonX)
  ) {
    return null;
  }
  return activeCloudyRatio;
}

/**
 * Classify whether a sightline's log(Y/X) ratio falls within the CLOUDY CIE and/or PIE bands.
 */
export function classifyIonRatioCloudyRegime(
  logRatio: number,
  cloudyRatio: CloudyIonRatioBand | null,
  showCloudyRatio: boolean,
): CloudyRatioRegime {
  if (!showCloudyRatio || !cloudyRatio) return null;
  const inCie =
    cloudyRatio.cieRatioMin !== null &&
    cloudyRatio.cieRatioMax !== null &&
    logRatio >= cloudyRatio.cieRatioMin &&
    logRatio <= cloudyRatio.cieRatioMax;
  const inPie =
    cloudyRatio.pieRatioMin !== null &&
    cloudyRatio.pieRatioMax !== null &&
    logRatio >= cloudyRatio.pieRatioMin &&
    logRatio <= cloudyRatio.pieRatioMax;
  if (inCie && inPie) return 'CIE/PIE';
  if (inCie) return 'CIE';
  if (inPie) return 'PIE';
  return null;
}

/**
 * Choose scatter dot radius based on total number of ion-ion sightline points.
 */
export function computeIonIonDotRadius(pointCount: number): number {
  return pointCount > 220 ? 2.7 : pointCount > 90 ? 3.3 : 3.9;
}

/**
 * Format the active sightline's log(Y/X) pill label and compute its clamped bounding box.
 */
export function computeActiveIonTagRect(
  sx: number,
  sy: number,
  logRatio: number,
  plot: PlotRect,
  measureTagWidth: (tag: string) => number,
): { tag: string; rect: PlotRect } {
  const sign = logRatio >= 0 ? '+' : '';
  const tag = `log Y/X ${sign}${logRatio.toFixed(2)}`;
  const tw = measureTagWidth(tag) + 10;
  const tx = sx + 11 + tw > plot.x + plot.w - 2 ? sx - tw - 10 : sx + 10;
  const ty = Math.max(plot.y + 4, Math.min(plot.y + plot.h - 22, sy - 9.5));
  return { tag, rect: { x: tx, y: ty, w: tw, h: 19 } };
}

function rectsOverlap(a: PlotRect, b: PlotRect, pad = 2): boolean {
  return (
    a.x - pad < b.x + b.w &&
    a.x + a.w + pad > b.x &&
    a.y - pad < b.y + b.h &&
    a.y + a.h + pad > b.y
  );
}

/**
 * Compute non-overlapping placement and responsive text layout for the CLOUDY CIE/PIE ratio badge.
 */
export function computeCloudyRatioBadgeLayout(
  input: CloudyRatioBadgeLayoutInput,
): CloudyRatioBadgeLayout | null {
  const {
    cloudyRatio,
    selectedCloudyModel,
    plot,
    screenPts,
    activeTagRect,
    showFcThreshLine,
    fcThreshY,
    isExport,
    measureHeaderWidth,
    measureRow2TextWidth,
  } = input;

  if (plot.w < 175 || plot.h < 74) return null;

  const fmtPeak = (v: number | null): string | null => {
    if (v === null) return null;
    return `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;
  };
  const ciePeakStr = fmtPeak(cloudyRatio.cieRatioPeak);
  const piePeakStr = fmtPeak(cloudyRatio.pieRatioPeak);
  const cieFullText = ciePeakStr !== null ? `CIE log(Y/X) = ${ciePeakStr}` : null;
  const pieFullText =
    piePeakStr !== null
      ? cieFullText !== null
        ? `PIE = ${piePeakStr}`
        : `PIE log(Y/X) = ${piePeakStr}`
      : null;
  const cieCompactText = ciePeakStr !== null ? `CIE = ${ciePeakStr}` : null;
  const pieCompactText = piePeakStr !== null ? `PIE = ${piePeakStr}` : null;

  if (cieCompactText === null && pieCompactText === null) return null;

  const modelSpec = CLOUDY_MODEL_SPECS[cloudyRatio.model ?? selectedCloudyModel];
  const zTag = formatCloudyRatioMetallicityTag(cloudyRatio);
  const fullHeader = `${modelSpec.badgeLong}  ${zTag}`;
  const shortHeader = modelSpec.badgeShort;
  const compactSingleRow = plot.h < 108;

  const headerW = measureHeaderWidth(fullHeader);
  const shortHeaderW = measureHeaderWidth(shortHeader);
  const swatchW = 16;
  const row2Gap = cieCompactText && pieCompactText ? 10 : 0;
  const measureRow2 = (cTxt: string | null, pTxt: string | null): number =>
    (cTxt ? swatchW + measureRow2TextWidth(cTxt) : 0) +
    (cTxt && pTxt ? row2Gap : 0) +
    (pTxt ? swatchW + measureRow2TextWidth(pTxt) : 0);

  const row2FullW = measureRow2(cieFullText, pieFullText);
  const row2CompactW = measureRow2(cieCompactText, pieCompactText);

  const maxAllowedW = plot.w - 14;
  let headerText = fullHeader;
  let cieText = cieFullText;
  let pieText = pieFullText;
  let bw: number;
  let bh: number;

  if (compactSingleRow) {
    const singleFullW = shortHeaderW + 10 + row2FullW + 14;
    const singleCompactW = shortHeaderW + 10 + row2CompactW + 14;
    if (singleFullW <= maxAllowedW) {
      bw = Math.max(120, singleFullW);
    } else {
      cieText = cieCompactText;
      pieText = pieCompactText;
      bw = Math.min(maxAllowedW, Math.max(120, singleCompactW));
    }
    bh = 22;
    headerText = shortHeader;
  } else {
    const desiredFullW = Math.max(headerW, row2FullW) + 16;
    if (desiredFullW <= maxAllowedW) {
      bw = desiredFullW;
    } else {
      cieText = cieCompactText;
      pieText = pieCompactText;
      const desiredCompactW = Math.max(headerW, row2CompactW) + 16;
      if (desiredCompactW <= maxAllowedW) {
        bw = desiredCompactW;
      } else {
        headerText = shortHeader;
        bw = Math.min(maxAllowedW, Math.max(shortHeaderW, row2CompactW) + 16);
      }
    }
    bh = 36;
  }

  const nThRect: PlotRect | null = showFcThreshLine
    ? { x: plot.x + plot.w - 78, y: fcThreshY - 20, w: 76, h: 20 }
    : null;
  const hintRect: PlotRect | null =
    !isExport && plot.w >= 260 && plot.h >= 95
      ? { x: plot.x + 6, y: plot.y + plot.h - 22, w: 280, h: 20 }
      : null;

  const scoreCorner = (cand: PlotRect, preferBonus: number): number => {
    let score = preferBonus;
    for (const sp of screenPts) {
      if (
        sp.sx >= cand.x - 5 &&
        sp.sx <= cand.x + cand.w + 5 &&
        sp.sy >= cand.y - 5 &&
        sp.sy <= cand.y + cand.h + 5
      ) {
        score += sp.item.pt.isActive ? 250 : 12;
      }
    }
    if (activeTagRect && rectsOverlap(cand, activeTagRect, 4)) score += 600;
    if (nThRect && rectsOverlap(cand, nThRect, 4)) score += 900;
    if (hintRect && rectsOverlap(cand, hintRect, 4)) score += 500;
    return score;
  };

  const topLeftRect: PlotRect = { x: plot.x + 6, y: plot.y + 6, w: bw, h: bh };
  const botRightRect: PlotRect = {
    x: Math.max(plot.x + 6, plot.x + plot.w - bw - 6),
    y: Math.max(plot.y + 6, plot.y + plot.h - bh - 6),
    w: bw,
    h: bh,
  };

  const tlScore = scoreCorner(topLeftRect, -1);
  const brScore = scoreCorner(botRightRect, 0);
  const chosenRect = brScore < tlScore ? botRightRect : topLeftRect;

  return {
    rect: chosenRect,
    compactSingleRow,
    headerText,
    cieText,
    pieText,
    modelSpec,
  };
}

/**
 * Check whether a diagonal ratio guide label collides with the CLOUDY CIE/PIE badge rectangle.
 */
export function isRatioLabelCollidingWithBadge(
  label: { x: number; y: number },
  badgeRect: PlotRect,
): boolean {
  return (
    label.x >= badgeRect.x - 16 &&
    label.x <= badgeRect.x + badgeRect.w + 16 &&
    label.y >= badgeRect.y - 9 &&
    label.y <= badgeRect.y + badgeRect.h + 9
  );
}
