import {
  getPhysicalRayBounds,
  unitToKpcFactor,
  type HostedCatalog,
  type ObsPoint,
  type ObsSurvey,
} from '../../api/client';
import {
  formatShortCompareLabel,
  type BlinkFrameSide,
  type ComparisonViewMode,
  type PinnedComparisonRef,
} from '../../state/comparison';
import { evaluateSubsetsOnPoints, selectionStore } from '../../state/selection';
import type { AnalysisIonKey, CosmicObject, RadialSightlinePoint, StudioState } from '../../types';
import { UI_MONO, UI_SANS } from '../../utils/typography';
import {
  drawObsEnvelopeBand,
  drawObsPoints,
  getObsDrawPalette,
  type ObsScreenHit,
} from '../ObsOverlayPicker';
import {
  drawCardFrame as drawAnalysisCardFrame,
  drawPlotGridAndFrame,
  drawPlotHint,
  drawTagPill,
  drawXAxisTicksAndLabel,
  drawYAxisTicksAndLabel,
} from './analysisCanvasPrimitives';
import {
  computePlotRect,
  computeRadialPlotRanges,
  createPlotMappers,
} from './analysisPlotLayout';
import {
  drawRightAlignedLegendItems,
  fitsHeaderRightLegend,
  selectTitleAndCompareLegend,
} from './analysisPlotLegend';
import { niceTicks } from './analysisStats';
import {
  ION_OPTION_MAP,
  normalizeCloudyIonKey,
  type AnalysisPalette,
  type PlotRect,
  type RadialPlotCache,
} from './analysisTypes';

export interface RadialProfileBin {
  b: number;
  med: number;
  p16: number;
  p84: number;
}

export interface RadialIqrBin {
  b: number;
  med: number;
  p25: number;
  p75: number;
}

export function selectRadialDotRadius(pointCount: number): number {
  return pointCount > 220 ? 2.6 : pointCount > 90 ? 3.2 : 3.8;
}

export function interpolateRefMedian(
  refProfile: ReadonlyArray<{ b: number; med: number }>,
  bVal: number,
): number {
  if (refProfile.length === 0) return 0;
  if (bVal <= refProfile[0].b) return refProfile[0].med;
  const last = refProfile.length - 1;
  if (bVal >= refProfile[last].b) return refProfile[last].med;
  for (let k = 0; k < last; k++) {
    if (bVal >= refProfile[k].b && bVal <= refProfile[k + 1].b) {
      const span = Math.max(1e-9, refProfile[k + 1].b - refProfile[k].b);
      const t = (bVal - refProfile[k].b) / span;
      return refProfile[k].med + t * (refProfile[k + 1].med - refProfile[k].med);
    }
  }
  return refProfile[last].med;
}

export interface RadialProfileRenderParams {
  ctx: CanvasRenderingContext2D;
  card: PlotRect;
  pal: AnalysisPalette;
  st: StudioState;
  isExport: boolean;
  drawCardFrame?: boolean;
  selectedIon: AnalysisIonKey;
  radialPoints: RadialSightlinePoint[];
  hoveredRadialIdx: number | null;
  activeCatalog: HostedCatalog | null;
  pinnedRef: PinnedComparisonRef | null;
  compareMode: ComparisonViewMode;
  blinkSide: BlinkFrameSide;
  activeObsSurvey: ObsSurvey | null;
  activeObsSubSample: string | null;
  obsPts: ObsPoint[];
  hoveredObsPoint: ObsPoint | null;
  buildRefRadialPoints: (
    ref: PinnedComparisonRef,
    ion: AnalysisIonKey,
    targetUnit: 'AU' | 'pc' | 'kpc' | 'Mpc',
  ) => RadialSightlinePoint[];
  computeRunningProfile: (pts: RadialSightlinePoint[]) => RadialProfileBin[];
  computeRunningIqrProfile: (pts: RadialSightlinePoint[]) => RadialIqrBin[];
  mapObsXToPhysB: (
    xVal: number,
    xAlt: number | null,
    survey: ObsSurvey,
    obj: CosmicObject,
    targetUnit: 'AU' | 'pc' | 'kpc' | 'Mpc',
  ) => number;
}

export interface RadialProfileRenderResult {
  cache: RadialPlotCache;
  obsRadialHits: ObsScreenHit[] | null;
}

export function renderRadialProfile(params: RadialProfileRenderParams): RadialProfileRenderResult {
  const {
    ctx,
    card,
    pal,
    st,
    isExport,
    drawCardFrame = true,
    selectedIon,
    radialPoints,
    hoveredRadialIdx,
    activeCatalog,
    pinnedRef,
    compareMode,
    blinkSide,
    activeObsSurvey,
    activeObsSubSample,
    obsPts,
    hoveredObsPoint,
    buildRefRadialPoints,
    computeRunningProfile,
    computeRunningIqrProfile,
    mapObsXToPhysB,
  } = params;

  const obj = st.activeObject;
  const bounds = getPhysicalRayBounds(obj);
  const toKpc = unitToKpcFactor(bounds.unit);
  const ionOpt = ION_OPTION_MAP.get(selectedIon)!;

  // Card frame
  if (drawCardFrame) {
    drawAnalysisCardFrame(ctx, card, pal);
  }

  const plot = computePlotRect(card, { left: 60, top: 30, right: 14, bottom: 38 });

  // Compute optional pinned reference radial median + IQR profile
  const ref = pinnedRef;
  const refPts = ref ? buildRefRadialPoints(ref, selectedIon, bounds.unit) : [];
  const refProfile = refPts.length >= 4 ? computeRunningIqrProfile(refPts) : [];
  const hasRefOverlay = ref !== null && refProfile.length >= 2;

  const { bMin, bMax, yMin, yMax } = computeRadialPlotRanges(
    radialPoints,
    bounds.maxImpact,
    refProfile,
    hasRefOverlay && ref ? ref.scale : null,
    obj.scale,
    activeObsSurvey ? obsPts : [],
  );

  const { mapX, mapY } = createPlotMappers(plot, bMin, bMax, yMin, yMax);

  // Header title + non-overlapping compact top-right legend
  const fullTitleStr = `Radial Column Density — log₁₀ N(${selectedIon}) vs. b`;
  const midTitleStr = `Radial — log₁₀ N(${selectedIon}) vs. b`;
  const shortTitleStr = `log₁₀ N(${selectedIon}) vs. b`;
  const rightEdge = card.x + card.w - 12;

  if (hasRefOverlay && ref) {
    const actName14 = formatShortCompareLabel(obj.name, undefined, 13);
    const refName14 = formatShortCompareLabel(ref.label, undefined, 13);
    const actName8 = formatShortCompareLabel(obj.name, undefined, 8);
    const refName8 = formatShortCompareLabel(ref.label, undefined, 8);
    const legendVariants = [
      { act: `━ Active: ${actName14}`, refLbl: `┅ Ref: ${refName14}` },
      { act: `━ Active: ${actName8}`, refLbl: `┅ Ref: ${refName8}` },
      { act: '━ Active', refLbl: '┅ Ref' },
    ];
    const titleVariants = [fullTitleStr, midTitleStr, shortTitleStr];
    const legendGap = 12;
    const { title: chosenTitle, legend: chosenLegend } = selectTitleAndCompareLegend(
      titleVariants,
      legendVariants,
      plot.x,
      rightEdge,
      legendGap,
      (t) => {
        ctx.font = `600 13.5px ${UI_SANS}`;
        return ctx.measureText(t).width;
      },
      (l) => {
        ctx.font = `500 11.5px ${UI_MONO}`;
        return ctx.measureText(l).width;
      },
    );

    ctx.font = `600 13.5px ${UI_SANS}`;
    ctx.fillStyle = pal.textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(chosenTitle, plot.x, card.y + 19);

    if (chosenLegend) {
      drawRightAlignedLegendItems(
        ctx,
        [
          { text: chosenLegend.refLbl, color: pal.compareText },
          { text: chosenLegend.act, color: pal.activeCompareText },
        ],
        rightEdge,
        card.y + 18.5,
        legendGap,
        `500 11.5px ${UI_MONO}`,
      );
    }
  } else {
    ctx.font = `600 13.5px ${UI_SANS}`;
    const titleW = ctx.measureText(fullTitleStr).width;
    const useTitle = plot.x + titleW + 10 < rightEdge ? fullTitleStr : midTitleStr;
    ctx.fillStyle = pal.textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(useTitle, plot.x, card.y + 19);

    // Compact right legend inside card header
    ctx.font = `500 11.5px ${UI_MONO}`;
    const actLbl = '● Active Ray';
    const medLbl = '━ Median (16–84%)';
    const wActive = ctx.measureText(actLbl).width;
    const wMed = ctx.measureText(medLbl).width;
    const usedTitleW = (() => {
      ctx.font = `600 13.5px ${UI_SANS}`;
      return ctx.measureText(useTitle).width;
    })();
    if (fitsHeaderRightLegend(plot.x, usedTitleW, wActive + 12 + wMed, rightEdge, 16)) {
      drawRightAlignedLegendItems(
        ctx,
        [
          { text: actLbl, color: pal.accentText },
          { text: medLbl, color: pal.medianStroke },
        ],
        rightEdge,
        card.y + 18.5,
        12,
        `500 11.5px ${UI_MONO}`,
      );
    }
  }

  // Plot interior background & gridlines
  const xTicks = niceTicks(bMin, bMax, Math.min(7, Math.max(4, Math.floor(plot.w / 70))));
  const yTicks = niceTicks(yMin, yMax, Math.min(6, Math.max(3, Math.floor(plot.h / 34))));

  drawPlotGridAndFrame(ctx, plot, pal, xTicks, yTicks, mapX, mapY);

  // Clipped plot content
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
  ctx.clip();

  // Subtle R_200c vertical reference marker when within range
  const r200Kpc =
    activeCatalog?.galaxy?.R200c_kpc ??
    (obj.r200c && obj.r200c > 0 ? obj.r200c : null);
  if (r200Kpc && toKpc > 0) {
    const r200Phys = r200Kpc / toKpc;
    if (r200Phys > bMin + (bMax - bMin) * 0.08 && r200Phys < bMax * 0.96) {
      const rx = mapX(r200Phys);
      ctx.save();
      ctx.strokeStyle = pal.r200Stroke;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(rx, plot.y);
      ctx.lineTo(rx, plot.y + plot.h);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `600 11.5px ${UI_MONO}`;
      ctx.fillStyle = pal.accentText;
      ctx.textAlign = rx > plot.x + plot.w - 48 ? 'right' : 'left';
      ctx.fillText('R₂₀₀c', rx + (rx > plot.x + plot.w - 48 ? -5 : 5), plot.y + 14);
      ctx.restore();
    }
  }

  // Pinned reference binned radial median + IQR band (Overlay | Δ Diff | Blink)
  const cmpMode = hasRefOverlay ? compareMode : 'overlay';
  const profile = computeRunningProfile(radialPoints);

  if (cmpMode === 'diff' && hasRefOverlay && profile.length >= 2) {
    // Plot Δlog10 N(b) = log10 N_active(b) - log10 N_ref(b) centered on 0.0
    const diffs = profile.map((p) => ({ b: p.b, d: p.med - interpolateRefMedian(refProfile, p.b) }));
    const maxAbs = Math.max(0.5, ...diffs.map((pt) => Math.abs(pt.d)));
    const mapDiffY = (d: number) =>
      plot.y + (1 - (Math.max(-maxAbs, Math.min(maxAbs, d)) + maxAbs) / (2 * maxAbs)) * plot.h;

    // Clear standard grid interior & draw Δ = 0 baseline
    ctx.save();
    ctx.fillStyle = pal.cardBg;
    ctx.fillRect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
    const yZero = mapDiffY(0);
    ctx.strokeStyle = pal.borderStrong;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(plot.x, yZero);
    ctx.lineTo(plot.x + plot.w, yZero);
    ctx.stroke();
    ctx.setLineDash([]);

    // Filled Δlog N(b) area vs 0
    ctx.beginPath();
    ctx.moveTo(mapX(diffs[0].b), yZero);
    for (const pt of diffs) ctx.lineTo(mapX(pt.b), mapDiffY(pt.d));
    ctx.lineTo(mapX(diffs[diffs.length - 1].b), yZero);
    ctx.closePath();
    ctx.fillStyle = pal.activeCompareBandFill;
    ctx.fill();

    // Δlog N(b) line
    ctx.strokeStyle = pal.activeCompareLine;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (let i = 0; i < diffs.length; i++) {
      const sx = mapX(diffs[i].b);
      const sy = mapDiffY(diffs[i].d);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.stroke();

    // Compact Δ-scale badge inside plot
    ctx.font = `600 11px ${UI_MONO}`;
    ctx.fillStyle = pal.activeCompareText;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`Δlog₁₀ N(b) = Active − Ref  [±${maxAbs.toFixed(2)} dex]`, plot.x + 8, plot.y + 6);
    ctx.restore();
  } else {
    const showRefCurve =
      hasRefOverlay && (cmpMode === 'overlay' || (cmpMode === 'blink' && blinkSide === 'ref'));
    const showActCurve =
      !hasRefOverlay || cmpMode === 'overlay' || (cmpMode === 'blink' && blinkSide === 'active');

    if (showRefCurve) {
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < refProfile.length; i++) {
        const sx = mapX(refProfile[i].b);
        const sy = mapY(refProfile[i].p75);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      for (let i = refProfile.length - 1; i >= 0; i--) {
        ctx.lineTo(mapX(refProfile[i].b), mapY(refProfile[i].p25));
      }
      ctx.closePath();
      ctx.fillStyle = pal.compareBandFill;
      ctx.fill();

      // Subtle IQR edges
      ctx.strokeStyle = pal.compareBandStroke;
      ctx.lineWidth = 0.85;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      for (let i = 0; i < refProfile.length; i++) {
        const sx = mapX(refProfile[i].b);
        const sy = mapY(refProfile[i].p75);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      ctx.beginPath();
      for (let i = 0; i < refProfile.length; i++) {
        const sx = mapX(refProfile[i].b);
        const sy = mapY(refProfile[i].p25);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();

      // Crisp dashed reference median curve
      ctx.strokeStyle = pal.compareLine;
      ctx.lineWidth = 2.0;
      ctx.setLineDash(cmpMode === 'blink' ? [] : [6, 4]);
      ctx.beginPath();
      for (let i = 0; i < refProfile.length; i++) {
        const sx = mapX(refProfile[i].b);
        const sy = mapY(refProfile[i].med);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      if (cmpMode === 'blink') {
        ctx.font = `600 10.5px ${UI_MONO}`;
        ctx.fillStyle = pal.compareText;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText('BLINK: REF', plot.x + 8, plot.y + 6);
      }
      ctx.restore();
    }

    // Running median + 16-84th percentile shaded band (gold when comparing against a pinned ref)
    if (showActCurve && profile.length >= 2) {
      ctx.beginPath();
      for (let i = 0; i < profile.length; i++) {
        const sx = mapX(profile[i].b);
        const sy = mapY(profile[i].p84);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      for (let i = profile.length - 1; i >= 0; i--) {
        ctx.lineTo(mapX(profile[i].b), mapY(profile[i].p16));
      }
      ctx.closePath();
      ctx.fillStyle = hasRefOverlay ? pal.activeCompareBandFill : pal.bandFill;
      ctx.fill();

      ctx.strokeStyle = hasRefOverlay ? pal.activeCompareBandStroke : pal.bandStroke;
      ctx.lineWidth = 0.9;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      for (let i = 0; i < profile.length; i++) {
        const sx = mapX(profile[i].b);
        const sy = mapY(profile[i].p84);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      ctx.beginPath();
      for (let i = 0; i < profile.length; i++) {
        const sx = mapX(profile[i].b);
        const sy = mapY(profile[i].p16);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.strokeStyle = hasRefOverlay ? pal.activeCompareLine : pal.medianStroke;
      ctx.lineWidth = hasRefOverlay ? 2.2 : 2;
      ctx.beginPath();
      for (let i = 0; i < profile.length; i++) {
        const sx = mapX(profile[i].b);
        const sy = mapY(profile[i].med);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      if (cmpMode === 'blink') {
        ctx.font = `600 10.5px ${UI_MONO}`;
        ctx.fillStyle = pal.activeCompareText;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText('BLINK: ACTIVE', plot.x + 8, plot.y + 6);
      }
    }
  }

  // Plot all catalogued sightline dots
  const screenPts: Array<{ pt: RadialSightlinePoint; sx: number; sy: number }> = [];
  let activeScreen: { pt: RadialSightlinePoint; sx: number; sy: number } | null = null;
  const dotRadius = selectRadialDotRadius(radialPoints.length);

  if (cmpMode !== 'diff' && !(cmpMode === 'blink' && blinkSide === 'ref')) {
    const selSt = selectionStore.get();
    const hasSubset = !isExport && selSt.subsets.some((s) => s.enabled);
    const activeSubsetColor =
      selSt.subsets.filter((s) => s.enabled).slice(-1)[0]?.color ?? '#38bdf8';
    const hasRadialPred =
      hasSubset &&
      selSt.subsets.some(
        (s) =>
          s.enabled &&
          s.predicates.some(
            (p) =>
              (p.kind === 'range1d' && p.field === 'radius_kpc') ||
              (p.kind === 'box2d' && p.x_field === 'radius_kpc'),
          ),
      );
    const radialMatchMask = hasRadialPred
      ? evaluateSubsetsOnPoints(selSt.subsets, radialPoints, (pt) => ({
          radius_kpc: pt.bKpc,
        }))
      : null;
    const evalBbox = selSt.evaluation?.combined.bbox_kpc ?? null;
    const maxRFromBbox = evalBbox
      ? Math.hypot(
          Math.max(Math.abs(evalBbox[0]), Math.abs(evalBbox[3])),
          Math.max(Math.abs(evalBbox[1]), Math.abs(evalBbox[4])),
        )
      : null;

    for (let i = 0; i < radialPoints.length; i++) {
      const pt = radialPoints[i];
      const sx = mapX(pt.bPhys);
      const sy = mapY(pt.logN);
      screenPts.push({ pt, sx, sy });
      if (pt.isActive) {
        activeScreen = { pt, sx, sy };
        continue;
      }

      const isHov = !isExport && hoveredRadialIdx === i;
      const isMatched = !hasSubset
        ? true
        : radialMatchMask
          ? radialMatchMask[i]
          : maxRFromBbox !== null
            ? pt.bKpc <= maxRFromBbox * 1.05
            : true;

      ctx.save();
      if (hasSubset && !isMatched && !isHov) {
        ctx.globalAlpha = 0.22;
      }
      ctx.beginPath();
      ctx.arc(
        sx,
        sy,
        isHov ? dotRadius + 2.2 : hasSubset && isMatched ? dotRadius + 0.8 : dotRadius,
        0,
        Math.PI * 2,
      );
      if (hasSubset && isMatched) {
        ctx.fillStyle = isHov ? pal.dotHover : activeSubsetColor;
        ctx.fill();
        ctx.strokeStyle = isHov ? pal.gold : pal.cardBg;
        ctx.lineWidth = isHov ? 1.6 : 1.0;
        ctx.stroke();
      } else if (st.colorblindSafe && pt.isEstimated) {
        ctx.fillStyle = pal.cardBg;
        ctx.fill();
        ctx.strokeStyle = isHov ? pal.gold : pal.medianStroke;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else {
        ctx.fillStyle = isHov ? pal.dotHover : pal.dotFill;
        ctx.fill();
        ctx.strokeStyle = isHov ? pal.gold : pal.dotStroke;
        ctx.lineWidth = isHov ? 1.6 : 0.8;
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // Observational survey real-data overlay (error bars, limit arrows, 1-sigma band)
  let obsRadialHits: ObsScreenHit[] | null = isExport ? null : [];
  if (activeObsSurvey && cmpMode !== 'diff') {
    const obsPal = getObsDrawPalette(pal.isLight, Boolean(st.colorblindSafe));
    const obsIonKey = normalizeCloudyIonKey(selectedIon).toLowerCase();
    for (const band of activeObsSurvey.bands) {
      if (band.quantity.toLowerCase() !== obsIonKey) continue;
      if (
        activeObsSubSample &&
        band.sub_sample.toLowerCase() !== activeObsSubSample.toLowerCase()
      ) {
        continue;
      }
      drawObsEnvelopeBand(ctx, band, mapX, mapY, obsPal, {
        isSecondary: band.sub_sample.toLowerCase() === 'passive',
        xTransform: (xv) => mapObsXToPhysB(xv, null, activeObsSurvey, obj, bounds.unit),
      });
    }
    if (obsPts.length > 0) {
      const hits = drawObsPoints(ctx, obsPts, activeObsSurvey, mapX, mapY, obsPal, {
        xTransform: (p) => mapObsXToPhysB(p.x, p.x_alt ?? null, activeObsSurvey, obj, bounds.unit),
        hoveredPt: isExport ? null : hoveredObsPoint,
      });
      if (!isExport) {
        obsRadialHits = hits;
      }
    }
  }

  // Hover crosshair drop-lines
  if (!isExport && hoveredRadialIdx !== null && screenPts[hoveredRadialIdx]) {
    const h = screenPts[hoveredRadialIdx];
    ctx.save();
    ctx.strokeStyle = pal.borderStrong;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(h.sx, plot.y);
    ctx.lineTo(h.sx, plot.y + plot.h);
    ctx.moveTo(plot.x, h.sy);
    ctx.lineTo(plot.x + plot.w, h.sy);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // Glowing gold highlight on the active sightline
  if (activeScreen) {
    const { sx, sy, pt } = activeScreen;
    // Subtle guide crosshairs to axes
    ctx.save();
    ctx.strokeStyle = pal.accentBorder;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx, plot.y + plot.h);
    ctx.moveTo(plot.x, sy);
    ctx.lineTo(sx, sy);
    ctx.stroke();
    ctx.setLineDash([]);

    // Radial gold glow halo
    const grad = ctx.createRadialGradient(sx, sy, 2, sx, sy, 15);
    grad.addColorStop(0, pal.goldGlow);
    grad.addColorStop(1, 'rgba(251, 191, 36, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(sx, sy, 15, 0, Math.PI * 2);
    ctx.fill();

    // Outer ring + crisp gold core
    ctx.strokeStyle = pal.goldBright;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(sx, sy, 7.2, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = pal.goldBright;
    ctx.strokeStyle = pal.cardBg;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(sx, sy, 4.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Compact active callout tag
    drawTagPill(ctx, {
      text: `logN ${pt.logN.toFixed(2)}`,
      anchorX: sx,
      anchorY: sy,
      plot,
      fillStyle: pal.isLight ? 'rgba(252,250,242,0.94)' : 'rgba(20,18,13,0.92)',
      strokeStyle: pal.gold,
      textColor: pal.accentText,
    });
    ctx.restore();
  }

  // Subtle "Click any dot to jump sightline" hint in bottom-left of plot if uncluttered
  drawPlotHint(ctx, plot, pal, 'Click any sightline dot to jump 3D ray & spectra', { isExport });

  ctx.restore(); // end radial clip

  // X-axis & Y-axis ticks & titles
  drawXAxisTicksAndLabel(ctx, plot, pal, xTicks, mapX, `Impact Parameter  b  [${bounds.unit}]`);
  drawYAxisTicksAndLabel(ctx, plot, card, pal, yTicks, mapY, `log₁₀ N(${ionOpt.key}) [cm⁻²]`);

  return {
    cache: { rect: plot, bMin, bMax, yMin, yMax, unit: bounds.unit, screenPts },
    obsRadialHits,
  };
}
