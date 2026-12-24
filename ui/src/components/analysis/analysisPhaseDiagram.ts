import { evaluateSubsetsOnPoints, selectionStore } from '../../state/selection';
import type { AnalysisIonKey, PhaseParcelPoint, StudioState } from '../../types';
import { UI_MONO, UI_SANS } from '../../utils/typography';
import {
  drawCardFrame as drawAnalysisCardFrame,
  drawPlotGridAndFrame,
  drawVerticalColorbar,
  drawXAxisTicksAndLabel,
  drawYAxisTicksAndLabel,
} from './analysisCanvasPrimitives';
import { computePlotRect, createPlotMappers } from './analysisPlotLayout';
import { drawRightAlignedLegendItems, fitsHeaderRightLegend } from './analysisPlotLegend';
import {
  fionColor,
  lruPut,
  metallicityColor,
  niceTicks,
  phaseColor,
  sampleCloudyFion,
  sampleCloudyGrid,
  smoothstep,
} from './analysisStats';
import {
  normalizeCloudyIonKey,
  type AnalysisPalette,
  type AnalysisPhaseColorMode,
  type CloudyContourPolyline,
  type CloudyIonLocusSlice,
  type CloudyModelId,
  type CloudyModelSpec,
  type PhasePlotCache,
  type PlotRect,
} from './analysisTypes';

export interface PhaseContourRegion {
  label: string;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  rotDeg?: number;
}

export const PHASE_CONTOUR_REGIONS: readonly PhaseContourRegion[] = [
  { label: 'Cool Cloud', cx: -2.0, cy: 4.15, rx: 1.35, ry: 0.42, rotDeg: -4 },
  { label: 'Warm–Hot CGM', cx: -4.1, cy: 5.25, rx: 1.3, ry: 0.55, rotDeg: -10 },
  { label: 'Virial / ICM', cx: -3.7, cy: 6.75, rx: 1.65, ry: 0.85, rotDeg: 6 },
  { label: 'eEOS Disk', cx: 0.35, cy: 4.45, rx: 1.15, ry: 0.42, rotDeg: -16 },
];

export const PHASE_ISOBAR_LOG_P: readonly number[] = [-1, 1, 3, 5];

const cloudyBandCanvasCache = new Map<string, HTMLCanvasElement>();

export function clearCloudyBandCanvasCache(): void {
  cloudyBandCanvasCache.clear();
}

export function computePhaseIsobarEndpoints(
  logP: number,
  xMin: number,
  xMax: number,
): { yAtLeft: number; yAtRight: number } {
  return {
    yAtLeft: logP - xMin,
    yAtRight: logP - xMax,
  };
}

export function selectCloudyBadgeText(
  modelSpec: Pick<CloudyModelSpec, 'badgeLong' | 'badgeShort'>,
  slice: Pick<CloudyIonLocusSlice, 'ion' | 'fMax' | 'ciePeakLogT'>,
  maxBadgeW: number,
  measureWidth: (text: string) => number,
): string {
  const fullTag = `${modelSpec.badgeLong} ${slice.ion}  f_max=${slice.fMax.toFixed(2)}  CIE logT=${slice.ciePeakLogT.toFixed(2)}`;
  const midTag = `${modelSpec.badgeShort} ${slice.ion}  f_max=${slice.fMax.toFixed(2)}  CIE logT=${slice.ciePeakLogT.toFixed(1)}`;
  const shortTag = `${modelSpec.badgeShort} ${slice.ion}  f=${slice.fMax.toFixed(2)}`;
  if (measureWidth(fullTag) + 20 <= maxBadgeW) return fullTag;
  if (measureWidth(midTag) + 20 <= maxBadgeW) return midTag;
  return shortTag;
}

export function getCloudyBandCanvas(
  slice: CloudyIonLocusSlice,
  sliceKey: string,
  isLight: boolean,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number,
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const cacheKey = `${sliceKey}|${isLight ? 'L' : 'D'}|${xMin.toFixed(2)}:${xMax.toFixed(2)}:${yMin.toFixed(2)}:${yMax.toFixed(2)}`;
  const cached = cloudyBandCanvasCache.get(cacheKey);
  if (cached) {
    lruPut(cloudyBandCanvasCache, cacheKey, cached, 16);
    return cached;
  }

  const bufW = 280;
  const bufH = 190;
  const canvas = document.createElement('canvas');
  canvas.width = bufW;
  canvas.height = bufH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const img = ctx.createImageData(bufW, bufH);
  const data = img.data;

  // WCAG-calibrated palette for Dark Obsidian vs Light Alabaster
  // Band 1 (>= 0.05): subtle cyan/emerald wash
  const r1 = isLight ? 13 : 45;
  const g1 = isLight ? 148 : 212;
  const b1 = isLight ? 136 : 191;
  const a1 = isLight ? 0.095 : 0.105;

  // Band 2 (>= 0.25): medium sky/cyan contour wash
  const r2 = isLight ? 2 : 56;
  const g2 = isLight ? 132 : 189;
  const b2 = isLight ? 199 : 248;
  const a2 = isLight ? 0.165 : 0.185;

  // Band 3 (>= 0.50): brighter peak core wash
  const r3 = isLight ? 2 : 56;
  const g3 = isLight ? 132 : 189;
  const b3 = isLight ? 199 : 248;
  const a3 = isLight ? 0.255 : 0.285;

  const xSpan = xMax - xMin;
  const ySpan = yMax - yMin;

  for (let py = 0; py < bufH; py++) {
    const logT = yMax - ((py + 0.5) / bufH) * ySpan;
    const rowOff = py * bufW * 4;
    for (let px = 0; px < bufW; px++) {
      const logNh = xMin + ((px + 0.5) / bufW) * xSpan;
      const f = sampleCloudyGrid(slice, logNh, logT);
      if (f <= 0.042) continue;

      const w1 = smoothstep(0.044, 0.056, f);
      const w2 = smoothstep(0.24, 0.26, f);
      const w3 = smoothstep(0.488, 0.512, f);

      // Smoothly transition across nested bands without stair-stepping
      let r = r1;
      let g = g1;
      let b = b1;
      let a = a1 * w1;
      if (w2 > 0) {
        r = r + (r2 - r) * w2;
        g = g + (g2 - g) * w2;
        b = b + (b2 - b) * w2;
        a = a + (a2 - a) * w2;
      }
      if (w3 > 0) {
        r = r + (r3 - r) * w3;
        g = g + (g3 - g) * w3;
        b = b + (b3 - b) * w3;
        a = a + (a3 - a) * w3;
      }

      const idx = rowOff + px * 4;
      data[idx] = Math.round(r);
      data[idx + 1] = Math.round(g);
      data[idx + 2] = Math.round(b);
      data[idx + 3] = Math.round(Math.max(0, Math.min(1, a)) * 255);
    }
  }

  ctx.putImageData(img, 0, 0);
  lruPut(cloudyBandCanvasCache, cacheKey, canvas, 16);
  return canvas;
}

export interface PhaseDiagramRenderParams {
  ctx: CanvasRenderingContext2D;
  card: PlotRect;
  pal: AnalysisPalette;
  st: StudioState;
  isExport: boolean;
  drawCardFrame?: boolean;
  bounds: { xMin: number; xMax: number; yMin: number; yMax: number };
  selectedIon: AnalysisIonKey;
  phaseColorMode: AnalysisPhaseColorMode;
  phaseFromRustSamples: boolean;
  phaseParcels: PhaseParcelPoint[];
  hoveredPhaseIdx: number | null;
  showCloudyContours: boolean;
  activeCloudySlice: CloudyIonLocusSlice | null;
  activeCloudySliceKey: string | null;
  selectedCloudyModel: CloudyModelId;
  cloudyModelSpecs: Record<CloudyModelId, CloudyModelSpec>;
}

export interface PhaseDiagramRenderResult {
  cache: PhasePlotCache;
  cloudyBadge: { modelId: CloudyModelId; label: string } | null;
}

/** Says why a plot of the gas along the ray is empty. */
export function drawPlotNote(
  ctx: CanvasRenderingContext2D,
  plot: { x: number; y: number; w: number; h: number },
  pal: AnalysisPalette,
): void {
  ctx.save();
  ctx.font = `500 12px ${UI_SANS}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const text = 'No gas samples for this ray. Move a ray slider in Spectra to cast it';
  // On a plate above the middle, clear of the plots' own labels and zero lines.
  const y = plot.y + plot.h * 0.3;
  const w = Math.min(plot.w - 4, ctx.measureText(text).width + 16);
  ctx.fillStyle = pal.cardBg;
  ctx.fillRect(plot.x + (plot.w - w) / 2, y - 12, w, 24);
  ctx.fillStyle = pal.textSecondary;
  ctx.fillText(text, plot.x + plot.w / 2, y, plot.w - 12);
  ctx.restore();
}

export function renderPhaseDiagram(params: PhaseDiagramRenderParams): PhaseDiagramRenderResult {
  const {
    ctx,
    card,
    pal,
    isExport,
    drawCardFrame = true,
    bounds,
    selectedIon,
    phaseColorMode,
    phaseFromRustSamples,
    phaseParcels,
    hoveredPhaseIdx,
    showCloudyContours,
    activeCloudySlice,
    activeCloudySliceKey,
    selectedCloudyModel,
    cloudyModelSpecs,
  } = params;
  const { xMin, xMax, yMin, yMax } = bounds;

  // Card frame
  if (drawCardFrame) {
    drawAnalysisCardFrame(ctx, card, pal);
  }

  const activeLocus = activeCloudySlice;
  const fIonKey = activeLocus?.ion ?? normalizeCloudyIonKey(selectedIon);
  const fIonMax = Math.max(0.25, activeLocus?.fMax ?? 0.25);

  const showColorbar =
    (phaseColorMode === 'metallicity' || phaseColorMode === 'fion') && card.w >= 320;
  const cbWidth = showColorbar ? (phaseColorMode === 'fion' ? 60 : 52) : 0;

  const plot = computePlotRect(card, { left: 60, top: 30, right: 14 + cbWidth, bottom: 38 });
  const { mapX, mapY } = createPlotMappers(plot, xMin, xMax, yMin, yMax);

  // Header title + phase/source legend
  ctx.font = `600 13.5px ${UI_SANS}`;
  ctx.fillStyle = pal.textPrimary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const phaseTitle = `Sightline T–nH Phase Diagram${phaseFromRustSamples ? ' — Gas Cells' : ''}`;
  ctx.fillText(phaseTitle, plot.x, card.y + 19);
  const phaseTitleW = ctx.measureText(phaseTitle).width;
  const phaseRightEdge = card.x + card.w - 12;

  if (phaseColorMode === 'phase') {
    ctx.font = `500 11.5px ${UI_MONO}`;
    const hotLbl = '● Hot >5.5';
    const warmLbl = '● Warm 4.5–5.5';
    const coldLbl = '● Cold <4.5';
    const wHot = ctx.measureText(hotLbl).width;
    const wWarm = ctx.measureText(warmLbl).width;
    const wCold = ctx.measureText(coldLbl).width;
    if (fitsHeaderRightLegend(plot.x, phaseTitleW, wHot + wWarm + wCold + 24, phaseRightEdge, 16)) {
      drawRightAlignedLegendItems(
        ctx,
        [
          { text: hotLbl, color: pal.phaseHot },
          { text: warmLbl, color: pal.phaseWarm },
          { text: coldLbl, color: pal.phaseCold },
        ],
        phaseRightEdge,
        card.y + 18.5,
        12,
        `500 11.5px ${UI_MONO}`,
      );
    }
  } else if (phaseColorMode === 'metallicity') {
    ctx.font = `500 11.5px ${UI_MONO}`;
    const legTxt = '◆ Voigt comps  log₁₀(Z/Z☉)';
    if (plot.x + phaseTitleW + 16 + ctx.measureText(legTxt).width <= phaseRightEdge) {
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'right';
      ctx.fillText(legTxt, phaseRightEdge, card.y + 18.5);
      ctx.textAlign = 'left';
    }
  } else if (phaseColorMode === 'fion') {
    ctx.font = `500 11.5px ${UI_MONO}`;
    const legTxt = `◆ Voigt comps  CLOUDY f(${fIonKey})`;
    if (plot.x + phaseTitleW + 16 + ctx.measureText(legTxt).width <= phaseRightEdge) {
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'right';
      ctx.fillText(legTxt, phaseRightEdge, card.y + 18.5);
      ctx.textAlign = 'left';
    }
  }

  // Gridlines
  const xTicks = niceTicks(xMin, xMax, Math.min(7, Math.max(4, Math.floor(plot.w / 68))));
  const yTicks = niceTicks(yMin, yMax, Math.min(6, Math.max(3, Math.floor(plot.h / 34))));

  drawPlotGridAndFrame(ctx, plot, pal, xTicks, yTicks, mapX, mapY);

  // Clipped phase-diagram content
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
  ctx.clip();

  // Subtle constant thermal-pressure isobars (log10(P/k_B) = log nH + log T)
  ctx.save();
  ctx.strokeStyle = pal.isobarStroke;
  ctx.lineWidth = 0.9;
  ctx.setLineDash([2, 4]);
  for (const logP of PHASE_ISOBAR_LOG_P) {
    const { yAtLeft, yAtRight } = computePhaseIsobarEndpoints(logP, xMin, xMax);
    ctx.beginPath();
    ctx.moveTo(mapX(xMin), mapY(yAtLeft));
    ctx.lineTo(mapX(xMax), mapY(yAtRight));
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.restore();

  // Annotated ISM / CGM / ICM Phase Contours
  const contourLabels: Array<{ text: string; x: number; y: number }> = [];
  ctx.save();
  for (const reg of PHASE_CONTOUR_REGIONS) {
    const cxPx = mapX(reg.cx);
    const cyPx = mapY(reg.cy);
    const rxPx = (reg.rx / (xMax - xMin)) * plot.w;
    const ryPx = (reg.ry / (yMax - yMin)) * plot.h;
    if (cxPx + rxPx < plot.x || cxPx - rxPx > plot.x + plot.w) continue;
    if (cyPx + ryPx < plot.y || cyPx - ryPx > plot.y + plot.h) continue;

    ctx.save();
    ctx.translate(cxPx, cyPx);
    if (reg.rotDeg) ctx.rotate((reg.rotDeg * Math.PI) / 180);
    ctx.fillStyle = pal.contourFill;
    ctx.strokeStyle = pal.contourStroke;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.ellipse(0, 0, Math.max(8, rxPx), Math.max(6, ryPx), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Subtle phase label inside/near contour (painted over parcels with crisp halo)
    const lblX = Math.max(plot.x + 28, Math.min(plot.x + plot.w - 30, cxPx));
    const lblY = Math.max(plot.y + 12, Math.min(plot.y + plot.h - 8, cyPx - ryPx * 0.45));
    contourLabels.push({ text: reg.label, x: lblX, y: lblY });
  }
  ctx.restore();

  // Exact CLOUDY c17.03 Ionization Fraction Contours (f_ion >= 0.05, 0.25, 0.50) behind gas cells
  const cloudySlice = showCloudyContours ? activeCloudySlice : null;
  if (cloudySlice && activeCloudySliceKey) {
    const bandCanvas = getCloudyBandCanvas(
      cloudySlice,
      activeCloudySliceKey,
      pal.isLight,
      xMin,
      xMax,
      yMin,
      yMax,
    );
    if (bandCanvas) {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(bandCanvas, plot.x, plot.y, plot.w, plot.h);
      ctx.restore();
    }

    const strokePolylines = (
      lines: CloudyContourPolyline[],
      strokeStyle: string,
      lineWidth: number,
      dash: number[],
    ): void => {
      if (lines.length === 0) return;
      ctx.save();
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = lineWidth;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.setLineDash(dash);
      ctx.beginPath();
      for (const poly of lines) {
        if (poly.length < 2) continue;
        ctx.moveTo(mapX(poly[0][0]), mapY(poly[0][1]));
        for (let k = 1; k < poly.length; k++) {
          ctx.lineTo(mapX(poly[k][0]), mapY(poly[k][1]));
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    };

    // f_ion = 0.05 outer boundary (subtle cyan/emerald hairline)
    strokePolylines(
      cloudySlice.contours05,
      pal.isLight ? 'rgba(2, 132, 199, 0.44)' : 'rgba(56, 189, 248, 0.38)',
      0.9,
      [],
    );
    // f_ion = 0.25 medium contour (dashed boundary)
    strokePolylines(
      cloudySlice.contours25,
      pal.isLight ? 'rgba(2, 132, 199, 0.80)' : 'rgba(56, 189, 248, 0.74)',
      1.25,
      [5, 3.5],
    );
    // f_ion = 0.50 peak core boundary (brighter solid curve)
    strokePolylines(
      cloudySlice.contours50,
      pal.isLight ? 'rgba(3, 105, 161, 0.94)' : 'rgba(125, 211, 252, 0.92)',
      1.6,
      [],
    );
  }

  // Temperature phase divider lines when in T-phase mode (log T = 4.5, 5.5)
  if (phaseColorMode === 'phase') {
    ctx.save();
    ctx.strokeStyle = pal.borderStrong;
    ctx.lineWidth = 0.8;
    ctx.setLineDash([3, 4]);
    for (const tSplit of [4.5, 5.5]) {
      const sy = mapY(tSplit);
      if (sy > plot.y + 4 && sy < plot.y + plot.h - 4) {
        ctx.beginPath();
        ctx.moveTo(plot.x, sy);
        ctx.lineTo(plot.x + plot.w, sy);
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  // Plot gas parcels (ambient first, Voigt component anchors on top)
  const parcelFillColor = (parcel: PhaseParcelPoint): string => {
    if (phaseColorMode === 'metallicity') {
      return metallicityColor(parcel.logZ, pal.isLight);
    }
    if (phaseColorMode === 'fion') {
      const fVal = sampleCloudyFion(activeLocus, parcel.logNh, parcel.logT);
      return fionColor(fVal, fIonMax, pal.isLight);
    }
    return phaseColor(parcel.logT, pal);
  };

  const selState = selectionStore.get();
  const hasPhaseSubset = !isExport && selState.subsets.some((s) => s.enabled);
  const activePhaseSubsetColor =
    selState.subsets.filter((s) => s.enabled).slice(-1)[0]?.color ?? '#38bdf8';
  const phaseMatchMask = hasPhaseSubset
    ? evaluateSubsetsOnPoints(selState.subsets, phaseParcels, (parcel) => ({
        log10_nh: parcel.logNh,
        log10_t: parcel.logT,
        log10_z: parcel.logZ,
        vlos_kms: parcel.vLosKms ?? 0,
      }))
    : null;

  const screenPts: Array<{ parcel: PhaseParcelPoint; sx: number; sy: number }> = [];
  if (!phaseFromRustSamples) drawPlotNote(ctx, plot, pal);
  for (let i = 0; i < phaseParcels.length; i++) {
    const parcel = phaseParcels[i];
    const sx = mapX(parcel.logNh);
    const sy = mapY(parcel.logT);
    screenPts.push({ parcel, sx, sy });
    if (parcel.isComponent) continue;

    const isHov = !isExport && hoveredPhaseIdx === i;
    const isMatched = !hasPhaseSubset || Boolean(phaseMatchMask?.[i]);
    const col = parcelFillColor(parcel);
    const rad =
      2.2 + parcel.weight * 2.2 + (isHov ? 2.2 : hasPhaseSubset && isMatched ? 1.1 : 0);

    ctx.save();
    ctx.globalAlpha = isHov
      ? 1.0
      : hasPhaseSubset
        ? isMatched
          ? 0.96
          : 0.16
        : phaseColorMode === 'fion'
          ? pal.isLight
            ? 0.78
            : 0.84
          : pal.isLight
            ? 0.72
            : 0.78;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(sx, sy, rad, 0, Math.PI * 2);
    ctx.fill();
    if (isHov) {
      ctx.strokeStyle = pal.textPrimary;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    } else if (hasPhaseSubset && isMatched) {
      ctx.strokeStyle = activePhaseSubsetColor;
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }
    ctx.restore();
  }

  // Draw Voigt component anchor diamonds on top
  for (let i = 0; i < screenPts.length; i++) {
    const { parcel, sx, sy } = screenPts[i];
    if (!parcel.isComponent) continue;
    const isHov = !isExport && hoveredPhaseIdx === i;
    const isMatched = !hasPhaseSubset || Boolean(phaseMatchMask?.[i]);
    const col = parcelFillColor(parcel);
    const r = isHov ? 6.2 : hasPhaseSubset && isMatched ? 5.2 : 4.4;

    ctx.save();
    if (hasPhaseSubset && !isMatched && !isHov) {
      ctx.globalAlpha = 0.2;
    }
    ctx.fillStyle = col;
    ctx.strokeStyle = isHov
      ? pal.goldBright
      : hasPhaseSubset && isMatched
        ? activePhaseSubsetColor
        : pal.cardBg;
    ctx.lineWidth = isHov ? 1.8 : hasPhaseSubset && isMatched ? 1.7 : 1.3;
    ctx.beginPath();
    ctx.moveTo(sx, sy - r);
    ctx.lineTo(sx + r, sy);
    ctx.lineTo(sx, sy + r);
    ctx.lineTo(sx - r, sy);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // Draw contour labels on top with subtle halo so they stay legible over dense parcel clusters
  if (contourLabels.length > 0) {
    ctx.save();
    ctx.font = `600 11.5px ${UI_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = pal.cardBg;
    ctx.fillStyle = pal.contourLabel;
    for (const lbl of contourLabels) {
      ctx.strokeText(lbl.text, lbl.x, lbl.y);
      ctx.fillText(lbl.text, lbl.x, lbl.y);
    }
    ctx.restore();
  }

  // Non-overlapping top-left CLOUDY micro-tag & compact contour key
  let cloudyBadge: { modelId: CloudyModelId; label: string } | null = null;
  if (cloudySlice && plot.w >= 170 && plot.h >= 70) {
    ctx.save();
    const modelSpec = cloudyModelSpecs[cloudySlice.model ?? selectedCloudyModel];
    ctx.font = `600 11.5px ${UI_MONO}`;
    const maxBadgeW = plot.w - 14;
    const tagText = selectCloudyBadgeText(
      modelSpec,
      cloudySlice,
      maxBadgeW,
      (t) => ctx.measureText(t).width,
    );
    if (!isExport) {
      cloudyBadge = { modelId: modelSpec.id, label: tagText };
    }
    const bw = Math.min(maxBadgeW, ctx.measureText(tagText).width + 20);
    const bh = 20;
    const bx = plot.x + 6;
    const by = plot.y + 6;

    ctx.fillStyle = pal.isLight ? 'rgba(248, 251, 253, 0.93)' : 'rgba(13, 18, 28, 0.88)';
    ctx.strokeStyle = pal.isLight ? 'rgba(2, 132, 199, 0.48)' : 'rgba(56, 189, 248, 0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 4);
    ctx.fill();
    ctx.stroke();

    // Subtle cyan/sky indicator dot
    ctx.fillStyle = pal.isLight ? '#0284c7' : '#38bdf8';
    ctx.beginPath();
    ctx.arc(bx + 8, by + bh * 0.5, 2.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = pal.isLight ? '#075985' : '#bae6fd';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(tagText, bx + 15, by + bh * 0.5 + 0.5);

    // Compact bottom-left contour level key (f_ion >= 0.05 / 0.25 / 0.50)
    if (plot.w >= 260 && plot.h >= 104) {
      const keyText = 'f_ion: ≥0.05   ┄0.25   ━0.50';
      ctx.font = `500 11.5px ${UI_MONO}`;
      const kw = ctx.measureText(keyText).width + 12;
      const kh = 19;
      const kx = plot.x + 6;
      const ky = plot.y + plot.h - kh - 6;
      ctx.fillStyle = pal.isLight ? 'rgba(248, 251, 253, 0.88)' : 'rgba(13, 18, 28, 0.82)';
      ctx.strokeStyle = pal.isLight ? 'rgba(2, 132, 199, 0.30)' : 'rgba(56, 189, 248, 0.30)';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.roundRect(kx, ky, kw, kh, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = pal.isLight ? '#0369a1' : '#7dd3fc';
      ctx.fillText(keyText, kx + 6, ky + kh * 0.5 + 0.5);
    }
    ctx.restore();
  }

  ctx.restore(); // end phase clip

  // Metallicity or CLOUDY f_ion Colorbar on right edge of phase plot
  if (showColorbar) {
    const cbX = plot.x + plot.w + 9;
    const cbW = 8;
    if (phaseColorMode === 'fion') {
      const cbY = plot.y + 18;
      const cbH = Math.max(24, plot.h - 22);
      const labels = [
        { text: fIonMax.toFixed(2), y: cbY + 5 },
        ...(cbH >= 44 ? [{ text: (fIonMax * 0.5).toFixed(2), y: cbY + cbH * 0.5 }] : []),
        { text: '0.00', y: cbY + cbH - 5 },
      ];
      drawVerticalColorbar(ctx, {
        x: cbX,
        y: cbY,
        w: cbW,
        h: cbH,
        mode: 'gradient',
        steps: 10,
        colorAt: (frac) => fionColor(frac * fIonMax, fIonMax, pal.isLight),
        borderColor: pal.borderHairline,
        title: {
          text: `f(${fIonKey})`,
          x: cbX,
          y: plot.y + 2,
          maxWidth: Math.max(36, card.x + card.w - cbX - 4),
          color: pal.textSecondary,
        },
        labels,
        labelFont: `500 11px ${UI_MONO}`,
        labelColor: pal.textMuted,
      });
    } else {
      const cbY = plot.y + 4;
      const cbH = Math.max(24, plot.h - 8);
      drawVerticalColorbar(ctx, {
        x: cbX,
        y: cbY,
        w: cbW,
        h: cbH,
        mode: 'gradient',
        steps: 8,
        colorAt: (frac) => metallicityColor(-2.5 + frac * 2.8, pal.isLight),
        borderColor: pal.borderHairline,
        labels: [
          { text: '+0.3', y: cbY + 5 },
          { text: '-1.1', y: cbY + cbH * 0.5 },
          { text: '-2.5', y: cbY + cbH - 5 },
        ],
        labelFont: `500 11.5px ${UI_MONO}`,
        labelColor: pal.textMuted,
      });
    }
  }

  // X-axis & Y-axis ticks & titles
  drawXAxisTicksAndLabel(ctx, plot, pal, xTicks, mapX, 'Hydrogen Density  log₁₀ n_H  [cm⁻³]');
  drawYAxisTicksAndLabel(ctx, plot, card, pal, yTicks, mapY, 'Temperature  log₁₀ T  [K]');

  return {
    cache: { rect: plot, xMin, xMax, yMin, yMax, screenPts },
    cloudyBadge,
  };
}
