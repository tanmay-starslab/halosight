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
import type { AnalysisIonKey, CosmicObject, RadialSightlinePoint, StudioState } from '../../types';
import { drawMathText, measureMathText } from '../../utils/mathFormat';
import { UI_MONO, UI_SANS } from '../../utils/typography';
import { drawObsPoints, getObsDrawPalette, type ObsScreenHit } from '../ObsOverlayPicker';
import {
  drawCardFrame as drawAnalysisCardFrame,
  drawPlotGridAndFrame,
  drawXAxisTicksAndLabel,
  drawYAxisTicksAndLabel,
} from './analysisCanvasPrimitives';
import {
  computeCoveringFractionBMax,
  computePlotRect,
  createPlotMappers,
} from './analysisPlotLayout';
import { selectTitleAndCompareLegend } from './analysisPlotLegend';
import { niceTicks } from './analysisStats';
import {
  ION_OPTION_MAP,
  type AnalysisPalette,
  type CoveringFractionBin,
  type CoveringFractionPlotCache,
  type PlotRect,
} from './analysisTypes';

export interface CoveringFractionSummary {
  bins: CoveringFractionBin[];
  overallK: number;
  overallN: number;
  overallFc: number;
  overallLo: number;
  overallHi: number;
}

export interface MapFcCurvePoint {
  rKpc: number;
  fc: number | null;
}

export function nearestRefBinFc(
  refBins: ReadonlyArray<Pick<CoveringFractionBin, 'bMid' | 'fc'>>,
  bMid: number,
): number {
  if (refBins.length === 0) return 0;
  let best = refBins[0];
  let bestDist = Math.abs(bMid - refBins[0].bMid);
  for (const rb of refBins) {
    const d = Math.abs(bMid - rb.bMid);
    if (d < bestDist) {
      bestDist = d;
      best = rb;
    }
  }
  return best.fc;
}

export interface CoveringFractionRenderParams {
  ctx: CanvasRenderingContext2D;
  card: PlotRect;
  pal: AnalysisPalette;
  st: StudioState;
  isExport: boolean;
  drawCardFrame?: boolean;
  selectedIon: AnalysisIonKey;
  fcThreshold: number;
  radialPoints: RadialSightlinePoint[];
  hoveredFcBinIdx: number | null;
  activeCatalog: HostedCatalog | null;
  pinnedRef: PinnedComparisonRef | null;
  compareMode: ComparisonViewMode;
  blinkSide: BlinkFrameSide;
  activeObsSurvey: ObsSurvey | null;
  obsFcPts: ObsPoint[];
  hoveredObsPoint: ObsPoint | null;
  mapFcCurve: MapFcCurvePoint[] | null;
  buildRefRadialPoints: (
    ref: PinnedComparisonRef,
    ion: AnalysisIonKey,
    targetUnit: 'AU' | 'pc' | 'kpc' | 'Mpc',
  ) => RadialSightlinePoint[];
  computeCoveringFractionBins: (
    pts: RadialSightlinePoint[],
    threshold: number,
  ) => CoveringFractionSummary;
  mapObsXToPhysB: (
    xVal: number,
    xAlt: number | null,
    survey: ObsSurvey,
    obj: CosmicObject,
    targetUnit: 'AU' | 'pc' | 'kpc' | 'Mpc',
  ) => number;
}

export interface CoveringFractionRenderResult {
  cache: CoveringFractionPlotCache;
  obsFcHits: ObsScreenHit[] | null;
}

export function renderCoveringFraction(
  params: CoveringFractionRenderParams,
): CoveringFractionRenderResult {
  const {
    ctx,
    card,
    pal,
    st,
    isExport,
    drawCardFrame = true,
    selectedIon,
    fcThreshold,
    radialPoints,
    hoveredFcBinIdx,
    activeCatalog,
    pinnedRef,
    compareMode,
    blinkSide,
    activeObsSurvey,
    obsFcPts,
    hoveredObsPoint,
    mapFcCurve,
    buildRefRadialPoints,
    computeCoveringFractionBins,
    mapObsXToPhysB,
  } = params;

  const obj = st.activeObject;
  const bounds = getPhysicalRayBounds(obj);
  const toKpc = unitToKpcFactor(bounds.unit);
  const ionOpt = ION_OPTION_MAP.get(selectedIon)!;

  if (drawCardFrame) {
    drawAnalysisCardFrame(ctx, card, pal);
  }

  const plot = computePlotRect(card, { left: 60, top: 32, right: 14, bottom: 38 });

  // Compute optional pinned reference covering fraction with the exact same N_th slider and ionY
  const ref = pinnedRef;
  const refPts = ref ? buildRefRadialPoints(ref, selectedIon, bounds.unit) : [];
  const refFcData = refPts.length > 0 ? computeCoveringFractionBins(refPts, fcThreshold) : null;
  const hasRefOverlay = ref !== null && refFcData !== null && refFcData.bins.length >= 1;

  const bMin = 0;
  const bMax = computeCoveringFractionBMax(
    radialPoints,
    bounds.maxImpact,
    refFcData?.bins ?? null,
    hasRefOverlay && ref ? ref.scale : null,
    obj.scale,
  );

  const { bins, overallK, overallN, overallFc, overallLo, overallHi } =
    computeCoveringFractionBins(radialPoints, fcThreshold);

  // Slight vertical margin inside plot so markers at f_c = 0.0 and 1.0 are never clipped in half
  const yPad = Math.max(6, Math.min(10, plot.h * 0.055));
  const { mapX, mapY: rawMapY } = createPlotMappers(plot, bMin, bMax, 0, 1, yPad);
  const mapY = (fc: number) => rawMapY(Math.max(0, Math.min(1, fc)));

  // Header title + top-right legend / overall f_c pill (zero overlap guaranteed)
  const titleStr = `Radial Covering Fraction — f_c(${ionOpt.key} > 10^${fcThreshold.toFixed(1)} cm⁻²)`;
  const compactTitleStr = `Covering Fraction — f_c(${ionOpt.key} > ${fcThreshold.toFixed(1)})`;
  const miniTitleStr = `f_c(${ionOpt.key} > ${fcThreshold.toFixed(1)})`;

  if (hasRefOverlay && ref && refFcData) {
    const rightEdge = card.x + card.w - 10;
    const refShort = formatShortCompareLabel(ref.label, undefined, 10);
    const legendPairs = [
      { act: `━ Active ${overallFc.toFixed(2)}`, refLbl: `┅ Ref ${refShort} ${refFcData.overallFc.toFixed(2)}` },
      { act: `━ Active ${overallFc.toFixed(2)}`, refLbl: `┅ Ref ${refFcData.overallFc.toFixed(2)}` },
      { act: '━ Active', refLbl: '┅ Ref' },
    ];
    const titleCandidates = [titleStr, compactTitleStr, miniTitleStr];
    const sepGap = 12;

    const { title: chosenTitle, legend: chosenPair } = selectTitleAndCompareLegend(
      titleCandidates,
      legendPairs,
      plot.x,
      rightEdge,
      sepGap,
      (tc) => {
        ctx.font = `600 13.5px ${UI_SANS}`;
        return measureMathText(ctx, tc).width;
      },
      (txt) => {
        ctx.font = `500 11.5px ${UI_MONO}`;
        return ctx.measureText(txt).width;
      },
      16,
    );

    ctx.font = `600 13.5px ${UI_SANS}`;
    drawMathText(ctx, chosenTitle, plot.x, card.y + 20, {
      align: 'left',
      baseline: 'alphabetic',
      color: pal.textPrimary,
    });

    if (chosenPair) {
      ctx.save();
      ctx.font = `500 11.5px ${UI_MONO}`;
      const wAct = ctx.measureText(chosenPair.act).width;
      const wRef = ctx.measureText(chosenPair.refLbl).width;
      const bw = wAct + sepGap + wRef + 16;
      const bh = 20;
      const bx = rightEdge - bw;
      const by = card.y + 5;
      ctx.fillStyle = pal.isLight ? 'rgba(244, 244, 238, 0.94)' : 'rgba(22, 24, 30, 0.92)';
      ctx.strokeStyle = pal.borderStrong;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, 5);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = pal.activeCompareText;
      ctx.fillText(chosenPair.act, bx + 8, by + bh * 0.5 + 0.5);
      ctx.fillStyle = pal.compareText;
      ctx.fillText(chosenPair.refLbl, bx + 8 + wAct + sepGap, by + bh * 0.5 + 0.5);
      ctx.restore();
    }
  } else {
    const rightEdge = card.x + card.w - 10;
    const plusErr = Math.max(0, overallHi - overallFc);
    const minusErr = Math.max(0, overallFc - overallLo);
    const fullBadge = `Overall f_c = ${overallFc.toFixed(2)} (+${plusErr.toFixed(2)}/−${minusErr.toFixed(2)})  (${overallK}/${overallN})`;
    const shortBadge = `f_c = ${overallFc.toFixed(2)}  (${overallK}/${overallN})`;

    let chosenTitle = miniTitleStr;
    let chosenBadge: string | null = overallN > 0 ? shortBadge : null;
    const titleCandidates = [titleStr, compactTitleStr, miniTitleStr];
    const badgeCandidates = overallN > 0 ? [fullBadge, shortBadge] : [];
    if (overallN > 0) {
      outerSingle: for (const tc of titleCandidates) {
        ctx.font = `600 13.5px ${UI_SANS}`;
        const tw = measureMathText(ctx, tc).width;
        const availW = rightEdge - (plot.x + tw + 12);
        ctx.font = `500 11.5px ${UI_MONO}`;
        for (const bc of badgeCandidates) {
          if (measureMathText(ctx, bc).width + 16 <= availW) {
            chosenTitle = tc;
            chosenBadge = bc;
            break outerSingle;
          }
        }
      }
    } else {
      chosenTitle = card.w >= 460 ? titleStr : compactTitleStr;
    }

    ctx.font = `600 13.5px ${UI_SANS}`;
    drawMathText(ctx, chosenTitle, plot.x, card.y + 20, {
      align: 'left',
      baseline: 'alphabetic',
      color: pal.textPrimary,
    });

    // Integrated overall f_c pill badge in top-right header
    if (chosenBadge) {
      ctx.save();
      ctx.font = `500 11.5px ${UI_MONO}`;
      const bw = measureMathText(ctx, chosenBadge).width + 14;
      const bh = 20;
      const bx = rightEdge - bw;
      const by = card.y + 5;
      ctx.fillStyle = pal.accentSoft;
      ctx.strokeStyle = pal.accentBorder;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, 5);
      ctx.fill();
      ctx.stroke();
      drawMathText(ctx, chosenBadge, bx + bw * 0.5, by + bh * 0.5 + 0.5, {
        align: 'center',
        baseline: 'middle',
        color: pal.accentText,
      });
      ctx.restore();
    }
  }

  // Gridlines
  const xTicks = niceTicks(bMin, bMax, Math.min(7, Math.max(4, Math.floor(plot.w / 70))));
  const yTicks = [0, 0.25, 0.5, 0.75, 1.0];

  drawPlotGridAndFrame(ctx, plot, pal, xTicks, yTicks, mapX, mapY);

  // Clipped plot interior
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
  ctx.clip();

  // Subtle f_c = 0.5 reference line
  const yHalf = Math.round(mapY(0.5)) + 0.5;
  ctx.save();
  ctx.strokeStyle = pal.borderStrong;
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(plot.x, yHalf);
  ctx.lineTo(plot.x + plot.w, yHalf);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.font = `600 11.5px ${UI_SANS}`;
  ctx.fillStyle = pal.textMuted;
  drawMathText(ctx, 'f_c = 0.5', plot.x + plot.w - 6, yHalf - 4, { align: 'right', baseline: 'bottom' });
  ctx.restore();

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
      ctx.font = `600 11.5px ${UI_SANS}`;
      ctx.fillStyle = pal.accentText;
      drawMathText(
        ctx,
        'R_200c',
        rx + (rx > plot.x + plot.w - 48 ? -5 : 5),
        plot.y + 14,
        { align: rx > plot.x + plot.w - 48 ? 'right' : 'left', baseline: 'alphabetic' },
      );
      ctx.restore();
    }
  }

  // Pixel f_c(R) from the full-precision ion column map (one sightline per map pixel)
  const mapFc = toKpc > 0 ? mapFcCurve : null;
  if (mapFc) {
    ctx.save();
    ctx.strokeStyle = pal.accentText;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.setLineDash([0.5, 4]);
    ctx.beginPath();
    let penDown = false;
    let firstPt: { x: number; y: number } | null = null;
    for (const p of mapFc) {
      if (p.fc === null) {
        penDown = false;
        continue;
      }
      const x = mapX(p.rKpc / toKpc);
      const y = mapY(p.fc);
      if (penDown) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      penDown = true;
      firstPt ??= { x, y };
    }
    ctx.stroke();
    // Name the curve so it is not read as the dashed pinned-reference overlay.
    if (firstPt) {
      ctx.setLineDash([]);
      ctx.font = `500 11px ${UI_SANS}`;
      ctx.fillStyle = pal.accentText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText('Map pixels', firstPt.x + 6, Math.max(firstPt.y - 4, 12));
    }
    ctx.restore();
  }

  // Active sightline vertical impact-parameter marker (diamond drawn on bottom spine after clip)
  const activePt = radialPoints.find((p) => p.isActive);
  if (activePt) {
    const ax = mapX(activePt.bPhys);
    ctx.save();
    ctx.strokeStyle = pal.accentBorder;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(ax, plot.y);
    ctx.lineTo(ax, plot.y + plot.h);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  const screenBins: CoveringFractionPlotCache['bins'] = [];
  for (const bin of bins) {
    screenBins.push({
      bin,
      sxLo: mapX(bin.bLo),
      sxHi: mapX(bin.bHi),
      sxMid: mapX(bin.bMid),
      syFc: mapY(bin.fc),
      syLo: mapY(bin.lo),
      syHi: mapY(bin.hi),
    });
  }

  // Highlight hovered annulus strip
  if (!isExport && hoveredFcBinIdx !== null && screenBins[hoveredFcBinIdx]) {
    const hb = screenBins[hoveredFcBinIdx];
    ctx.save();
    ctx.fillStyle = pal.isLight ? 'rgba(154, 101, 8, 0.08)' : 'rgba(251, 191, 36, 0.08)';
    ctx.fillRect(hb.sxLo, plot.y, Math.max(2, hb.sxHi - hb.sxLo), plot.h);
    ctx.restore();
  }

  // Pinned reference covering fraction step/line overlay (crisp dashed teal underneath active curve)
  if (hasRefOverlay && refFcData) {
    const refScreenBins = refFcData.bins.map((bin) => ({
      sxLo: mapX(bin.bLo),
      sxHi: mapX(bin.bHi),
      sxMid: mapX(bin.bMid),
      syFc: mapY(bin.fc),
      syLo: mapY(bin.lo),
      syHi: mapY(bin.hi),
    }));
    const fcCmpMode = hasRefOverlay ? compareMode : 'overlay';
    if (fcCmpMode === 'diff' && refScreenBins.length >= 1 && screenBins.length >= 1) {
      // Draw Δf_c(b) = f_c,active(b) - f_c,ref(b) over [-1, +1]
      const mapDiffFcY = (dfc: number) =>
        plot.y + yPad + (1 - (Math.max(-1, Math.min(1, dfc)) + 1) * 0.5) * (plot.h - yPad * 2);
      const yZeroFc = mapDiffFcY(0);
      ctx.save();
      ctx.fillStyle = pal.cardBg;
      ctx.fillRect(plot.x + 1, plot.y + 1, plot.w - 2, plot.h - 2);
      ctx.strokeStyle = pal.borderStrong;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(plot.x, yZeroFc);
      ctx.lineTo(plot.x + plot.w, yZeroFc);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.strokeStyle = pal.activeCompareLine;
      ctx.lineWidth = 2.1;
      ctx.beginPath();
      for (let i = 0; i < screenBins.length; i++) {
        const sb = screenBins[i];
        const dfc = sb.bin.fc - nearestRefBinFc(refFcData.bins, sb.bin.bMid);
        const sy = mapDiffFcY(dfc);
        if (i === 0) ctx.moveTo(sb.sxLo, sy);
        else ctx.lineTo(sb.sxLo, sy);
        ctx.lineTo(sb.sxHi, sy);
      }
      ctx.stroke();
      ctx.font = `600 11px ${UI_MONO}`;
      ctx.fillStyle = pal.activeCompareText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      drawMathText(ctx, 'Δf_{c}(b) = Active − Ref  [−1.0 .. +1.0]', plot.x + 8, plot.y + 6, {
        align: 'left',
        baseline: 'top',
        color: pal.activeCompareText,
      });
      ctx.restore();
    } else if (
      refScreenBins.length >= 1 &&
      (fcCmpMode === 'overlay' || (fcCmpMode === 'blink' && blinkSide === 'ref'))
    ) {
      ctx.save();
      // Subtle reference 68% Wilson envelope
      ctx.beginPath();
      ctx.moveTo(refScreenBins[0].sxLo, refScreenBins[0].syHi);
      for (const rsb of refScreenBins) ctx.lineTo(rsb.sxMid, rsb.syHi);
      ctx.lineTo(refScreenBins[refScreenBins.length - 1].sxHi, refScreenBins[refScreenBins.length - 1].syHi);
      ctx.lineTo(refScreenBins[refScreenBins.length - 1].sxHi, refScreenBins[refScreenBins.length - 1].syLo);
      for (let i = refScreenBins.length - 1; i >= 0; i--) {
        ctx.lineTo(refScreenBins[i].sxMid, refScreenBins[i].syLo);
      }
      ctx.lineTo(refScreenBins[0].sxLo, refScreenBins[0].syLo);
      ctx.closePath();
      ctx.fillStyle = pal.compareBandFill;
      ctx.fill();

      // Crisp dashed reference step curve
      ctx.strokeStyle = pal.compareLine;
      ctx.lineWidth = 2.0;
      ctx.lineJoin = 'round';
      ctx.setLineDash(fcCmpMode === 'blink' ? [] : [6, 4]);
      ctx.beginPath();
      for (let i = 0; i < refScreenBins.length; i++) {
        const rsb = refScreenBins[i];
        if (i === 0) ctx.moveTo(rsb.sxLo, rsb.syFc);
        else ctx.lineTo(rsb.sxLo, rsb.syFc);
        ctx.lineTo(rsb.sxHi, rsb.syFc);
      }
      ctx.stroke();
      ctx.setLineDash([]);

      // Ringed reference bin markers
      for (const rsb of refScreenBins) {
        ctx.beginPath();
        ctx.arc(rsb.sxMid, rsb.syFc, 2.8, 0, Math.PI * 2);
        ctx.fillStyle = pal.cardBg;
        ctx.fill();
        ctx.strokeStyle = pal.compareLine;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  const activeFcStroke = hasRefOverlay ? pal.activeCompareLine : pal.medianStroke;
  const activeFcBandFill = hasRefOverlay ? pal.activeCompareBandFill : pal.bandFill;
  const activeFcBandStroke = hasRefOverlay ? pal.activeCompareBandStroke : pal.bandStroke;
  const hideActiveFc =
    hasRefOverlay && (compareMode === 'diff' || (compareMode === 'blink' && blinkSide === 'ref'));

  if (!hideActiveFc && screenBins.length >= 1) {
    // Shaded 68% Wilson confidence envelope spanning radial annuli
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(screenBins[0].sxLo, screenBins[0].syHi);
    for (let i = 0; i < screenBins.length; i++) {
      ctx.lineTo(screenBins[i].sxMid, screenBins[i].syHi);
    }
    ctx.lineTo(screenBins[screenBins.length - 1].sxHi, screenBins[screenBins.length - 1].syHi);
    ctx.lineTo(screenBins[screenBins.length - 1].sxHi, screenBins[screenBins.length - 1].syLo);
    for (let i = screenBins.length - 1; i >= 0; i--) {
      ctx.lineTo(screenBins[i].sxMid, screenBins[i].syLo);
    }
    ctx.lineTo(screenBins[0].sxLo, screenBins[0].syLo);
    ctx.closePath();
    ctx.fillStyle = activeFcBandFill;
    ctx.fill();

    // Subtle dashed 68% Wilson envelope boundaries
    ctx.strokeStyle = activeFcBandStroke;
    ctx.lineWidth = 0.9;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(screenBins[0].sxLo, screenBins[0].syHi);
    for (const sb of screenBins) ctx.lineTo(sb.sxMid, sb.syHi);
    ctx.lineTo(screenBins[screenBins.length - 1].sxHi, screenBins[screenBins.length - 1].syHi);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(screenBins[0].sxLo, screenBins[0].syLo);
    for (const sb of screenBins) ctx.lineTo(sb.sxMid, sb.syLo);
    ctx.lineTo(screenBins[screenBins.length - 1].sxHi, screenBins[screenBins.length - 1].syLo);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Step profile across radial annuli
    ctx.save();
    ctx.strokeStyle = activeFcStroke;
    ctx.lineWidth = hasRefOverlay ? 2.1 : 1.9;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let i = 0; i < screenBins.length; i++) {
      const sb = screenBins[i];
      if (i === 0) {
        ctx.moveTo(sb.sxLo, sb.syFc);
      } else {
        ctx.lineTo(sb.sxLo, sb.syFc);
      }
      ctx.lineTo(sb.sxHi, sb.syFc);
    }
    ctx.stroke();
    ctx.restore();

    // Connected bin-center markers + exact 68% Wilson vertical error bars
    for (let i = 0; i < screenBins.length; i++) {
      const sb = screenBins[i];
      const isHov = !isExport && hoveredFcBinIdx === i;

      // Vertical Wilson error bar + horizontal caps
      ctx.save();
      ctx.strokeStyle = isHov ? pal.goldBright : activeFcStroke;
      ctx.lineWidth = isHov ? 2.0 : 1.35;
      ctx.beginPath();
      ctx.moveTo(sb.sxMid, sb.syHi);
      ctx.lineTo(sb.sxMid, sb.syLo);
      ctx.moveTo(sb.sxMid - 3.5, sb.syHi);
      ctx.lineTo(sb.sxMid + 3.5, sb.syHi);
      ctx.moveTo(sb.sxMid - 3.5, sb.syLo);
      ctx.lineTo(sb.sxMid + 3.5, sb.syLo);
      ctx.stroke();

      // Bin marker
      ctx.beginPath();
      ctx.arc(sb.sxMid, sb.syFc, isHov ? 5.2 : 3.8, 0, Math.PI * 2);
      ctx.fillStyle = isHov ? pal.goldBright : activeFcStroke;
      ctx.fill();
      ctx.strokeStyle = pal.cardBg;
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Subtle k/n sample count label above/below marker on sufficiently wide plots
      if (plot.w >= 380 && sb.sxHi - sb.sxLo >= 40) {
        ctx.font = `500 11.5px ${UI_MONO}`;
        ctx.fillStyle = isHov ? pal.accentText : pal.textMuted;
        ctx.textAlign = 'center';
        const putBelow = sb.syHi < plot.y + 18;
        ctx.textBaseline = putBelow ? 'top' : 'bottom';
        const ly = putBelow ? Math.min(plot.y + plot.h - 16, sb.syLo + 5) : Math.max(plot.y + 15, sb.syHi - 4);
        ctx.fillText(`${sb.bin.k}/${sb.bin.n}`, sb.sxMid, ly);
      }
      ctx.restore();
    }
  }

  // Observational covering-fraction overlay
  let obsFcHits: ObsScreenHit[] | null = isExport ? null : [];
  if (activeObsSurvey) {
    const obsPal = getObsDrawPalette(pal.isLight, Boolean(st.colorblindSafe));
    if (obsFcPts.length > 0) {
      const hits = drawObsPoints(ctx, obsFcPts, activeObsSurvey, mapX, mapY, obsPal, {
        xTransform: (p) => mapObsXToPhysB(p.x, p.x_alt ?? null, activeObsSurvey, obj, bounds.unit),
        hoveredPt: isExport ? null : hoveredObsPoint,
      });
      if (!isExport) obsFcHits = hits;
    }
  }

  // The map curve runs along f_c = 0 at large R, so the caption would sit under it.
  if (!isExport && !mapFc && plot.w >= 280 && plot.h >= 95) {
    ctx.font = `500 11.5px ${UI_SANS}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText('68% Wilson binomial CI — adjust threshold slider above', plot.x + 8, plot.y + plot.h - 5);
  }

  ctx.restore(); // end covering fraction clip

  // Active sightline diamond indicator centered on the bottom axis spine (never overlaps interior text)
  if (activePt) {
    const ax = mapX(activePt.bPhys);
    if (ax >= plot.x && ax <= plot.x + plot.w) {
      const detected = activePt.logN > fcThreshold;
      const dy = plot.y + plot.h;
      ctx.save();
      ctx.fillStyle = detected ? pal.goldBright : pal.cardBg;
      ctx.strokeStyle = pal.goldBright;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(ax, dy - 4);
      ctx.lineTo(ax + 4, dy);
      ctx.lineTo(ax, dy + 4);
      ctx.lineTo(ax - 4, dy);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  // X-axis & Y-axis ticks & titles
  drawXAxisTicksAndLabel(ctx, plot, pal, xTicks, mapX, `Impact Parameter  b  [${bounds.unit}]`);
  drawYAxisTicksAndLabel(ctx, plot, card, pal, yTicks, mapY, 'Covering Fraction  f_c', {
    formatTick: (yt) => yt.toFixed(2),
    skipOutOfBounds: false,
  });

  return {
    cache: {
      rect: plot,
      bMin,
      bMax,
      unit: bounds.unit,
      bins: screenBins,
      overallK,
      overallN,
      overallFc,
      overallLo,
      overallHi,
    },
    obsFcHits,
  };
}
