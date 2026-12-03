import {
  foldAzimuthDeg,
  getPhysicalRayBounds,
  type AzimuthalProfileResult,
  type ObsPoint,
  type ObsSurvey,
} from '../../api/client';
import type { AnalysisIonKey, RadialSightlinePoint, StudioState } from '../../types';
import { drawMathText } from '../../utils/mathFormat';
import { UI_MONO, UI_SANS } from '../../utils/typography';
import { drawObsPoints, getObsDrawPalette, type ObsScreenHit } from '../ObsOverlayPicker';
import {
  drawCardFrame as drawAnalysisCardFrame,
  drawVerticalColorbar,
} from './analysisCanvasPrimitives';
import { formatAzimuthalPValue, formatTickValue } from './analysisExport';
import { niceTicks, quantileSorted, sampleAzimuthalLogNColor } from './analysisStats';
import {
  ION_OPTION_MAP,
  type AnalysisPalette,
  type AzimuthalPolarPlotCache,
  type AzimuthalProfilePlotCache,
  type PlotRect,
} from './analysisTypes';

export function computePolarColorRange(
  pts: ReadonlyArray<Pick<RadialSightlinePoint, 'logN'>>,
): { cMin: number; cMax: number } {
  const validLogN = pts.map((p) => p.logN).filter(Number.isFinite).sort((a, b) => a - b);
  let cMin = 12.0;
  let cMax = 15.5;
  if (validLogN.length >= 2) {
    cMin = Math.floor(quantileSorted(validLogN, 0.04) * 2) / 2;
    cMax = Math.ceil(quantileSorted(validLogN, 0.96) * 2) / 2;
    if (cMax - cMin < 0.8) {
      const mid = 0.5 * (cMin + cMax);
      cMin = mid - 0.5;
      cMax = mid + 0.5;
    }
  } else if (validLogN.length === 1) {
    cMin = validLogN[0] - 0.5;
    cMax = validLogN[0] + 0.5;
  }
  return { cMin, cMax };
}

export function computePolarRingLayout(
  pts: ReadonlyArray<Pick<RadialSightlinePoint, 'bPhys'>>,
  maxImpact: number,
  unit: string,
): { bMax: number; ringValues: number[] } {
  let dataBMax = 0;
  for (const p of pts) {
    if (Number.isFinite(p.bPhys) && p.bPhys > dataBMax) dataBMax = p.bPhys;
  }
  const refMax = Math.max(dataBMax, maxImpact * 0.95);
  let ringValues: number[];
  let bMax: number;
  if (unit === 'kpc' && refMax >= 120 && refMax <= 265) {
    bMax = refMax <= 205 ? 200 : Math.ceil(refMax / 50) * 50;
    ringValues = bMax >= 250 ? [50, 100, 150, 200, 250] : [50, 100, 150, 200];
  } else {
    const safeRef = Math.max(1e-3, refMax);
    const rawTicks = niceTicks(0, safeRef * 1.04, 4).filter((v) => v > 0);
    ringValues =
      rawTicks.length > 0
        ? rawTicks.slice(0, 5)
        : [safeRef * 0.25, safeRef * 0.5, safeRef * 0.75, safeRef];
    bMax = Math.max(safeRef * 1.03, ringValues[ringValues.length - 1] ?? safeRef);
  }
  return { bMax, ringValues };
}

export function computeAzimuthalLogNRange(
  srcPts: ReadonlyArray<Pick<RadialSightlinePoint, 'logN'>>,
  fcThreshold: number,
): { yLo: number; yHi: number } {
  let yLo = Infinity;
  let yHi = -Infinity;
  for (const p of srcPts) {
    if (Number.isFinite(p.logN)) {
      if (p.logN < yLo) yLo = p.logN;
      if (p.logN > yHi) yHi = p.logN;
    }
  }
  if (!Number.isFinite(yLo) || !Number.isFinite(yHi)) {
    yLo = fcThreshold - 1.2;
    yHi = fcThreshold + 1.2;
  } else {
    yLo = Math.min(yLo, fcThreshold - 0.3);
    yHi = Math.max(yHi, fcThreshold + 0.3);
    const pad = Math.max(0.35, (yHi - yLo) * 0.14);
    yLo = Math.floor((yLo - pad) * 2) / 2;
    yHi = Math.ceil((yHi + pad) * 2) / 2;
  }
  if (yHi - yLo < 1.0) {
    const mid = 0.5 * (yLo + yHi);
    yLo = mid - 0.6;
    yHi = mid + 0.6;
  }
  return { yLo, yHi };
}

export interface AzimuthalPolarRenderParams {
  ctx: CanvasRenderingContext2D;
  card: PlotRect;
  pal: AnalysisPalette;
  st: StudioState;
  isExport: boolean;
  drawCardFrame?: boolean;
  selectedIon: AnalysisIonKey;
  radialPoints: RadialSightlinePoint[];
  hoveredAzPolarIdx: number | null;
}

export function renderAzimuthalPolarMap(params: AzimuthalPolarRenderParams): AzimuthalPolarPlotCache {
  const {
    ctx,
    card,
    pal,
    st,
    isExport,
    drawCardFrame = true,
    selectedIon,
    radialPoints: pts,
    hoveredAzPolarIdx,
  } = params;

  const obj = st.activeObject;
  const bounds = getPhysicalRayBounds(obj);
  const ionOpt = ION_OPTION_MAP.get(selectedIon)!;
  const cvd = Boolean(st.colorblindSafe);

  if (drawCardFrame) {
    drawAnalysisCardFrame(ctx, card, pal);
  }

  // Header title (adaptive width so never collides with colorbar or edges)
  const fullTitle = `Polar Sky Map — ${ionOpt.key} (b cos θ, b sin θ)`;
  const shortTitle = `Polar Sky Map — ${ionOpt.key}`;
  ctx.font = `600 13px ${UI_SANS}`;
  const chosenTitle = ctx.measureText(fullTitle).width + 24 <= card.w ? fullTitle : shortTitle;
  ctx.fillStyle = pal.textPrimary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(chosenTitle, card.x + 12, card.y + 20);

  // Compute dynamic log N color range (5th-95th percentile clamped nicely)
  const { cMin, cMax } = computePolarColorRange(pts);

  // Determine outer physical radius and concentric rings
  const { bMax, ringValues } = computePolarRingLayout(pts, bounds.maxImpact, bounds.unit);

  // Layout polar circle + right vertical colorbar cleanly with zero overlap
  const cbarW = 10;
  const cbarAreaW = card.w >= 260 ? 50 : 38;
  const padTop = 40;
  const padBot = 28;
  const padLeft = 36;
  const padRight = cbarAreaW + 46;
  const availW = Math.max(70, card.w - padLeft - padRight);
  const availH = Math.max(70, card.h - padTop - padBot);
  const radiusPx = Math.max(32, Math.min(availW, availH) * 0.5);
  const cx = card.x + padLeft + availW * 0.5;
  const cy = card.y + padTop + availH * 0.5;

  // Zone colors (Major-axis disk vs Minor-axis bipolar outflow; CVD-safe Okabe-Ito aligned)
  const majorWedgeFill = cvd
    ? pal.isLight
      ? 'rgba(0, 114, 178, 0.11)'
      : 'rgba(0, 114, 178, 0.16)'
    : pal.isLight
      ? 'rgba(3, 105, 161, 0.09)'
      : 'rgba(56, 189, 248, 0.11)';
  const minorWedgeFill = cvd
    ? pal.isLight
      ? 'rgba(230, 159, 0, 0.14)'
      : 'rgba(230, 159, 0, 0.17)'
    : pal.isLight
      ? 'rgba(180, 83, 9, 0.11)'
      : 'rgba(245, 158, 11, 0.13)';
  const majorAxisStroke = cvd
    ? pal.isLight
      ? 'rgba(0, 114, 178, 0.58)'
      : 'rgba(86, 180, 233, 0.55)'
    : pal.isLight
      ? 'rgba(3, 105, 161, 0.55)'
      : 'rgba(56, 189, 248, 0.50)';
  const minorAxisStroke = cvd
    ? pal.isLight
      ? 'rgba(180, 110, 0, 0.65)'
      : 'rgba(230, 159, 0, 0.62)'
    : pal.isLight
      ? 'rgba(180, 83, 9, 0.58)'
      : 'rgba(251, 191, 36, 0.54)';

  // Base disk background
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radiusPx, 0, Math.PI * 2);
  ctx.fillStyle = pal.isLight ? 'rgba(241, 241, 235, 0.65)' : 'rgba(18, 20, 27, 0.72)';
  ctx.fill();
  ctx.clip();

  const DEG = Math.PI / 180;
  const fillWedge = (degLo: number, degHi: number, fillStyle: string) => {
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, radiusPx, -degHi * DEG, -degLo * DEG, false);
    ctx.closePath();
    ctx.fillStyle = fillStyle;
    ctx.fill();
  };

  // Shaded +/-30 deg major-axis disk plane wedges (0 deg & 180 deg)
  fillWedge(-30, 30, majorWedgeFill);
  fillWedge(150, 210, majorWedgeFill);

  // Shaded +/-30 deg minor-axis bipolar outflow cones (90 deg & 270 deg)
  fillWedge(60, 120, minorWedgeFill);
  fillWedge(240, 300, minorWedgeFill);

  // Subtle 30° / 60° wedge boundary spokes
  ctx.strokeStyle = pal.gridLine;
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 3]);
  for (const ang of [30, 60, 120, 150]) {
    const rRad = ang * DEG;
    ctx.beginPath();
    ctx.moveTo(cx - Math.cos(rRad) * radiusPx, cy + Math.sin(rRad) * radiusPx);
    ctx.lineTo(cx + Math.cos(rRad) * radiusPx, cy - Math.sin(rRad) * radiusPx);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Concentric impact-parameter circles
  for (const rv of ringValues) {
    const rPx = (rv / bMax) * radiusPx;
    if (rPx <= 4 || rPx > radiusPx + 1) continue;
    ctx.beginPath();
    ctx.arc(cx, cy, rPx, 0, Math.PI * 2);
    ctx.strokeStyle = pal.isLight ? 'rgba(17, 19, 24, 0.14)' : 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Major-axis horizontal reference (0 deg / 180 deg Disk Plane)
  ctx.beginPath();
  ctx.moveTo(cx - radiusPx, cy);
  ctx.lineTo(cx + radiusPx, cy);
  ctx.strokeStyle = majorAxisStroke;
  ctx.lineWidth = 1.25;
  ctx.setLineDash([5, 3]);
  ctx.stroke();

  // Minor-axis vertical reference (90 deg / 270 deg Bipolar Outflow)
  ctx.beginPath();
  ctx.moveTo(cx, cy - radiusPx);
  ctx.lineTo(cx, cy + radiusPx);
  ctx.strokeStyle = minorAxisStroke;
  ctx.lineWidth = 1.25;
  ctx.setLineDash([5, 3]);
  ctx.stroke();
  ctx.setLineDash([]);

  // Subtle central edge-on disk ellipse icon aligned horizontally along major axis
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(cx, cy, Math.max(6, radiusPx * 0.085), Math.max(2.4, radiusPx * 0.026), 0, 0, Math.PI * 2);
  ctx.fillStyle = pal.isLight ? 'rgba(17, 19, 24, 0.22)' : 'rgba(244, 245, 247, 0.28)';
  ctx.fill();
  ctx.strokeStyle = pal.textSecondary;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  ctx.restore(); // end circle clip

  // Outer circle hairline
  ctx.beginPath();
  ctx.arc(cx, cy, radiusPx, 0, Math.PI * 2);
  ctx.strokeStyle = pal.borderStrong;
  ctx.lineWidth = 1.1;
  ctx.stroke();

  // Cardinal axis annotations outside circle
  ctx.font = `600 10.5px ${UI_SANS}`;
  ctx.fillStyle = pal.isLight ? '#7c3f00' : '#fbbf24';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText('90° Outflow', cx, cy - radiusPx - 5);

  ctx.fillStyle = pal.textMuted;
  ctx.textBaseline = 'top';
  ctx.fillText('270°', cx, cy + radiusPx + 5);

  ctx.fillStyle = cvd
    ? pal.isLight
      ? '#005688'
      : '#56B4E9'
    : pal.isLight
      ? '#0369a1'
      : '#38bdf8';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  if (card.w >= 300) {
    ctx.fillText('0°', cx + radiusPx + 6, cy - 6);
    ctx.fillText('Disk', cx + radiusPx + 6, cy + 6);
  } else {
    ctx.fillText('0°', cx + radiusPx + 5, cy);
  }

  ctx.fillStyle = pal.textMuted;
  ctx.textAlign = 'right';
  ctx.fillText('180°', cx - radiusPx - 5, cy);

  // Plot sightlines at full 0°-360° polar coordinates (b cos theta, b sin theta)
  const screenPts: AzimuthalPolarPlotCache['screenPts'] = [];
  const spanLogN = Math.max(1e-6, cMax - cMin);
  const dotRadius = pts.length > 350 ? 2.8 : pts.length > 120 ? 3.4 : 4.2;

  let activeEntry: { pt: RadialSightlinePoint; sx: number; sy: number; phiDeg: number } | null = null;
  let hoveredEntry: { pt: RadialSightlinePoint; sx: number; sy: number; phiDeg: number } | null = null;

  for (let i = 0; i < pts.length; i++) {
    const pt = pts[i];
    const rad = (pt.azimuthDeg * Math.PI) / 180;
    const rNorm = Math.min(1.0, Math.max(0, pt.bPhys / Math.max(1e-9, bMax)));
    const sx = cx + rNorm * radiusPx * Math.cos(rad);
    const sy = cy - rNorm * radiusPx * Math.sin(rad);
    const phiDeg = foldAzimuthDeg(pt.azimuthDeg);
    const rec = { pt, sx, sy, phiDeg };
    screenPts.push(rec);

    if (pt.isActive) {
      activeEntry = rec;
      continue;
    }
    if (!isExport && hoveredAzPolarIdx === i) {
      hoveredEntry = rec;
      continue;
    }

    const tNorm = (pt.logN - cMin) / spanLogN;
    ctx.beginPath();
    ctx.arc(sx, sy, dotRadius, 0, Math.PI * 2);
    ctx.fillStyle = sampleAzimuthalLogNColor(tNorm, cvd, pal.isLight);
    ctx.fill();
    ctx.strokeStyle = pal.isLight ? 'rgba(17, 19, 24, 0.28)' : 'rgba(8, 10, 14, 0.55)';
    ctx.lineWidth = 0.75;
    ctx.stroke();
  }

  // Radial ring tick labels along the 45° diagonal (drawn over scatter with crisp halo)
  ctx.font = `600 9.5px ${UI_MONO}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const diagCos = Math.SQRT1_2;
  const diagSin = Math.SQRT1_2;
  for (let idx = 0; idx < ringValues.length; idx++) {
    const rv = ringValues[idx];
    const rPx = (rv / bMax) * radiusPx;
    if (rPx < 18 || rPx > radiusPx + 1) continue;
    if (radiusPx < 78 && idx % 2 === 0 && idx < ringValues.length - 1) continue;
    const lbl = idx === ringValues.length - 1 ? `${formatTickValue(rv)} ${bounds.unit}` : formatTickValue(rv);
    const lx = cx + rPx * diagCos + 3;
    const ly = cy - rPx * diagSin - 3;
    ctx.save();
    ctx.strokeStyle = pal.cardBg;
    ctx.lineWidth = 3.2;
    ctx.lineJoin = 'round';
    ctx.strokeText(lbl, lx, ly);
    ctx.fillStyle = pal.textSecondary;
    ctx.fillText(lbl, lx, ly);
    ctx.restore();
  }

  // Hovered sightline highlight
  if (hoveredEntry) {
    const tNorm = (hoveredEntry.pt.logN - cMin) / spanLogN;
    ctx.beginPath();
    ctx.arc(hoveredEntry.sx, hoveredEntry.sy, dotRadius + 2.4, 0, Math.PI * 2);
    ctx.fillStyle = sampleAzimuthalLogNColor(tNorm, cvd, pal.isLight);
    ctx.fill();
    ctx.strokeStyle = pal.textPrimary;
    ctx.lineWidth = 1.8;
    ctx.stroke();
  }

  // Active sightline bold glowing gold ring
  if (activeEntry) {
    const tNorm = (activeEntry.pt.logN - cMin) / spanLogN;
    ctx.save();
    ctx.beginPath();
    ctx.arc(activeEntry.sx, activeEntry.sy, dotRadius + 5.5, 0, Math.PI * 2);
    ctx.fillStyle = pal.goldGlow;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(activeEntry.sx, activeEntry.sy, dotRadius + 2.5, 0, Math.PI * 2);
    ctx.fillStyle = sampleAzimuthalLogNColor(tNorm, cvd, pal.isLight);
    ctx.fill();
    ctx.strokeStyle = pal.goldBright;
    ctx.lineWidth = 2.4;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(activeEntry.sx, activeEntry.sy, dotRadius + 4.1, 0, Math.PI * 2);
    ctx.strokeStyle = pal.isLight ? '#111318' : '#ffffff';
    ctx.lineWidth = 0.9;
    ctx.stroke();
    ctx.restore();
  }

  // Compact vertical log N colorbar on right edge
  const cbarH = Math.max(64, Math.min(165, radiusPx * 1.45));
  const cbarX = card.x + card.w - cbarAreaW + 6;
  const cbarY = cy - cbarH * 0.5;
  drawVerticalColorbar(ctx, {
    x: cbarX,
    y: cbarY,
    w: cbarW,
    h: cbarH,
    mode: 'steps',
    steps: 40,
    colorAt: (t) => sampleAzimuthalLogNColor(t, cvd, pal.isLight),
    borderColor: pal.borderStrong,
    borderWidth: 1,
    title: {
      text: 'log N',
      x: cbarX + cbarW * 0.5,
      y: cbarY - 4,
      font: `600 9.5px ${UI_MONO}`,
      color: pal.textSecondary,
      align: 'center',
      baseline: 'bottom',
    },
    labels: [
      { text: cMax.toFixed(1), y: cbarY, baseline: 'top' },
      { text: ((cMin + cMax) * 0.5).toFixed(1), y: cbarY + cbarH * 0.5, baseline: 'middle' },
      { text: cMin.toFixed(1), y: cbarY + cbarH, baseline: 'bottom' },
    ],
    labelFont: `500 9.5px ${UI_MONO}`,
    labelColor: pal.textMuted,
  });

  // Subtle CVD badge if colorblindSafe is active
  if (cvd && card.w >= 260) {
    ctx.font = `600 9.5px ${UI_MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText('cividis (CVD)', card.x + 12, card.y + card.h - 7);
  }

  return {
    card,
    cx,
    cy,
    radiusPx,
    bMax,
    unit: bounds.unit,
    screenPts,
  };
}

export interface AzimuthalProfileRenderParams {
  ctx: CanvasRenderingContext2D;
  card: PlotRect;
  pal: AnalysisPalette;
  st: StudioState;
  isExport: boolean;
  drawCardFrame?: boolean;
  selectedIon: AnalysisIonKey;
  fcThreshold: number;
  radialPoints: RadialSightlinePoint[];
  srcPts: RadialSightlinePoint[];
  result: AzimuthalProfileResult;
  hoveredAzBinIdx: number | null;
  activeObsSurvey: ObsSurvey | null;
  obsAzPts: ObsPoint[];
  hoveredObsPoint: ObsPoint | null;
}

export interface AzimuthalProfileRenderResult {
  cache: AzimuthalProfilePlotCache;
  obsAzHits: ObsScreenHit[] | null;
}

export function renderAzimuthalBimodalityProfile(
  params: AzimuthalProfileRenderParams,
): AzimuthalProfileRenderResult {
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
    srcPts,
    result,
    hoveredAzBinIdx,
    activeObsSurvey,
    obsAzPts,
    hoveredObsPoint,
  } = params;

  const ionOpt = ION_OPTION_MAP.get(selectedIon)!;
  const cvd = Boolean(st.colorblindSafe);

  if (drawCardFrame) {
    drawAnalysisCardFrame(ctx, card, pal);
  }

  const leftMargin = 52;
  const rightMargin = 14;
  const topHeaderH = 30;
  const bottomAxisH = 34;
  const tierGap = 9;
  const plotW = Math.max(60, card.w - leftMargin - rightMargin);
  const totalPlotH = Math.max(76, card.h - topHeaderH - bottomAxisH - tierGap);
  const topH = Math.max(42, Math.floor(totalPlotH * 0.55));
  const botH = Math.max(34, totalPlotH - topH);

  const topRect: PlotRect = {
    x: card.x + leftMargin,
    y: card.y + topHeaderH,
    w: plotW,
    h: topH,
  };
  const botRect: PlotRect = {
    x: card.x + leftMargin,
    y: topRect.y + topRect.h + tierGap,
    w: plotW,
    h: botH,
  };

  // Header title + adaptive Minor-Major statistical readout pill (ZERO middle dots!)
  const fullTitle = `Azimuthal Profile — ${ionOpt.key}`;
  const shortTitle = `Azimuthal (${ionOpt.key})`;
  const rightEdge = card.x + card.w - 10;

  const hasStat = result.delta_log_n !== null && result.major_n_rays > 0 && result.minor_n_rays > 0;
  const delta = result.delta_log_n ?? 0;
  const deltaSign = delta >= 0 ? '+' : '';
  const zStr = Math.abs(result.mann_whitney_z).toFixed(1);
  const pStr = formatAzimuthalPValue(result.p_value);
  const fullPill = hasStat
    ? `Minor - Major: ${deltaSign}${delta.toFixed(2)} dex  z = ${zStr}  ${pStr}`
    : `Major (0-30°): ${result.major_n_rays}  Minor (60-90°): ${result.minor_n_rays}`;
  const compactPill = hasStat
    ? `Δ ${deltaSign}${delta.toFixed(2)} dex  z = ${zStr}  ${pStr}`
    : `N = ${result.total_rays}`;
  const miniPill = hasStat ? `Δ ${deltaSign}${delta.toFixed(2)}  ${pStr}` : `N = ${result.total_rays}`;

  let chosenTitle = shortTitle;
  let chosenPill: string | null = miniPill;
  outerHeader: for (const tc of [fullTitle, shortTitle]) {
    ctx.font = `600 13px ${UI_SANS}`;
    const tw = ctx.measureText(tc).width;
    const availW = rightEdge - (card.x + 12 + tw + 10);
    ctx.font = `600 10.5px ${UI_MONO}`;
    for (const pc of [fullPill, compactPill, miniPill]) {
      if (ctx.measureText(pc).width + 14 <= availW) {
        chosenTitle = tc;
        chosenPill = pc;
        break outerHeader;
      }
    }
  }

  ctx.font = `600 13px ${UI_SANS}`;
  ctx.fillStyle = pal.textPrimary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(chosenTitle, card.x + 12, card.y + 19);

  if (chosenPill) {
    const isSignificant = hasStat && result.p_value < 0.05;
    ctx.save();
    ctx.font = `600 10.5px ${UI_MONO}`;
    const bw = Math.min(rightEdge - (card.x + 12), ctx.measureText(chosenPill).width + 12);
    const bh = 19;
    const bx = rightEdge - bw;
    const by = card.y + 5;
    ctx.fillStyle = isSignificant
      ? pal.accentSoft
      : pal.isLight
        ? 'rgba(17, 19, 24, 0.055)'
        : 'rgba(255, 255, 255, 0.065)';
    ctx.strokeStyle = isSignificant ? pal.accentBorder : pal.borderStrong;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = isSignificant ? pal.accentText : pal.textPrimary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(chosenPill, bx + bw * 0.5, by + bh * 0.5 + 0.5);
    ctx.restore();
  }

  // X mapping shared across both tiers: Phi in [0, 90] deg
  const mapX = (phi: number) => topRect.x + (Math.max(0, Math.min(90, phi)) / 90) * topRect.w;

  // Y range for top tier: log10 N
  const { yLo, yHi } = computeAzimuthalLogNRange(srcPts, fcThreshold);

  const mapYTop = (ln: number) =>
    topRect.y + (1 - (ln - yLo) / Math.max(1e-9, yHi - yLo)) * topRect.h;

  const fcPad = Math.max(5, Math.min(8, botRect.h * 0.08));
  const mapYBot = (fc: number) =>
    botRect.y + fcPad + (1 - Math.max(0, Math.min(1, fc))) * (botRect.h - fcPad * 2);

  const majorZoneFill = cvd
    ? pal.isLight
      ? 'rgba(0, 114, 178, 0.09)'
      : 'rgba(0, 114, 178, 0.13)'
    : pal.isLight
      ? 'rgba(3, 105, 161, 0.075)'
      : 'rgba(56, 189, 248, 0.09)';
  const minorZoneFill = cvd
    ? pal.isLight
      ? 'rgba(230, 159, 0, 0.11)'
      : 'rgba(230, 159, 0, 0.13)'
    : pal.isLight
      ? 'rgba(180, 83, 9, 0.085)'
      : 'rgba(245, 158, 11, 0.105)';

  const drawZones = (rect: PlotRect) => {
    const x0 = mapX(0);
    const x30 = mapX(30);
    const x60 = mapX(60);
    const x90 = mapX(90);
    ctx.fillStyle = majorZoneFill;
    ctx.fillRect(x0, rect.y, x30 - x0, rect.h);
    ctx.fillStyle = minorZoneFill;
    ctx.fillRect(x60, rect.y, x90 - x60, rect.h);
  };

  drawZones(topRect);
  drawZones(botRect);

  // Hovered azimuthal bin vertical highlight across both tiers
  if (!isExport && hoveredAzBinIdx !== null && result.bins[hoveredAzBinIdx]) {
    const hb = result.bins[hoveredAzBinIdx];
    const hx0 = mapX(hb.phi_lo);
    const hx1 = mapX(hb.phi_hi);
    ctx.fillStyle = pal.isLight ? 'rgba(17, 19, 24, 0.065)' : 'rgba(255, 255, 255, 0.07)';
    ctx.fillRect(hx0, topRect.y, hx1 - hx0, topRect.h);
    ctx.fillRect(hx0, botRect.y, hx1 - hx0, botRect.h);
  }

  // Gridlines for both tiers
  const xTicks = [0, 15, 30, 45, 60, 75, 90];
  const yTopTicks = niceTicks(yLo, yHi, Math.max(3, Math.min(5, Math.floor(topRect.h / 28))));
  const yBotTicks = [0, 0.5, 1.0];

  ctx.strokeStyle = pal.gridLine;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const xt of xTicks) {
    const gx = Math.round(mapX(xt)) + 0.5;
    ctx.moveTo(gx, topRect.y);
    ctx.lineTo(gx, topRect.y + topRect.h);
    ctx.moveTo(gx, botRect.y);
    ctx.lineTo(gx, botRect.y + botRect.h);
  }
  for (const yt of yTopTicks) {
    const gy = Math.round(mapYTop(yt)) + 0.5;
    if (gy >= topRect.y && gy <= topRect.y + topRect.h) {
      ctx.moveTo(topRect.x, gy);
      ctx.lineTo(topRect.x + topRect.w, gy);
    }
  }
  for (const yt of yBotTicks) {
    const gy = Math.round(mapYBot(yt)) + 0.5;
    ctx.moveTo(botRect.x, gy);
    ctx.lineTo(botRect.x + botRect.w, gy);
  }
  ctx.stroke();

  // Subtle zone labels inside top tier
  ctx.font = `600 9.5px ${UI_SANS}`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'center';
  ctx.fillStyle = cvd
    ? pal.isLight
      ? '#005688'
      : '#56B4E9'
    : pal.isLight
      ? '#0369a1'
      : '#7dd3fc';
  ctx.fillText('Major (Disk)', mapX(15), topRect.y + 4);
  ctx.fillStyle = cvd
    ? pal.isLight
      ? '#8c5a00'
      : '#E69F00'
    : pal.isLight
      ? '#92400e'
      : '#fcd34d';
  ctx.fillText('Minor (Outflow)', mapX(75), topRect.y + 4);

  // --- TOP TIER: log N(Phi) scatter + threshold + shaded IQR + median ---
  ctx.save();
  ctx.beginPath();
  ctx.rect(topRect.x + 1, topRect.y + 1, topRect.w - 2, topRect.h - 2);
  ctx.clip();

  // Individual sightlines (faint background dots)
  const activePt = radialPoints.find((p) => p.isActive) ?? null;
  ctx.fillStyle = pal.isLight ? 'rgba(30, 41, 59, 0.22)' : 'rgba(203, 213, 225, 0.22)';
  for (const p of srcPts) {
    if (p.isActive) continue;
    const sx = mapX(foldAzimuthDeg(p.azimuthDeg));
    const sy = mapYTop(p.logN);
    ctx.beginPath();
    ctx.arc(sx, sy, 2.0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Detection threshold dashed line
  const yThresh = Math.round(mapYTop(fcThreshold)) + 0.5;
  if (yThresh >= topRect.y && yThresh <= topRect.y + topRect.h) {
    ctx.strokeStyle = pal.isLight ? 'rgba(154, 101, 8, 0.55)' : 'rgba(251, 191, 36, 0.50)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(topRect.x, yThresh);
    ctx.lineTo(topRect.x + topRect.w, yThresh);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `600 9.5px ${UI_MONO}`;
    ctx.fillStyle = pal.accentText;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    drawMathText(ctx, `N_{th} ${fcThreshold.toFixed(1)}`, topRect.x + topRect.w - 5, yThresh - 2, {
      align: 'right',
      baseline: 'bottom',
      color: pal.accentText,
    });
  }

  const validBins = result.bins.filter(
    (b) =>
      b.n_rays > 0 &&
      b.median_log_n !== null &&
      b.p25_log_n !== null &&
      b.p75_log_n !== null,
  );

  // Shaded IQR [p25, p75] band
  if (validBins.length >= 2) {
    ctx.beginPath();
    validBins.forEach((b, idx) => {
      const sx = mapX(0.5 * (b.phi_lo + b.phi_hi));
      const sy = mapYTop(b.p75_log_n!);
      if (idx === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    for (let idx = validBins.length - 1; idx >= 0; idx--) {
      const b = validBins[idx];
      ctx.lineTo(mapX(0.5 * (b.phi_lo + b.phi_hi)), mapYTop(b.p25_log_n!));
    }
    ctx.closePath();
    ctx.fillStyle = pal.bandFill;
    ctx.fill();
    ctx.strokeStyle = pal.bandStroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Median log N(Phi) curve + nodes
  const medColor = pal.medianStroke;
  if (validBins.length >= 2) {
    ctx.beginPath();
    validBins.forEach((b, idx) => {
      const sx = mapX(0.5 * (b.phi_lo + b.phi_hi));
      const sy = mapYTop(b.median_log_n!);
      if (idx === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.strokeStyle = medColor;
    ctx.lineWidth = 2.2;
    ctx.stroke();
  }

  for (let i = 0; i < result.bins.length; i++) {
    const b = result.bins[i];
    if (b.n_rays === 0 || b.median_log_n === null) continue;
    const sx = mapX(0.5 * (b.phi_lo + b.phi_hi));
    const sy = mapYTop(b.median_log_n);
    const isHov = !isExport && hoveredAzBinIdx === i;
    ctx.beginPath();
    ctx.arc(sx, sy, isHov ? 4.8 : 3.6, 0, Math.PI * 2);
    ctx.fillStyle = medColor;
    ctx.fill();
    ctx.strokeStyle = pal.cardBg;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  // Observational azimuthal overlay
  let obsAzHits: ObsScreenHit[] | null = isExport ? null : [];
  if (activeObsSurvey) {
    const obsPal = getObsDrawPalette(pal.isLight, Boolean(st.colorblindSafe));
    if (obsAzPts.length > 0) {
      const hits = drawObsPoints(ctx, obsAzPts, activeObsSurvey, mapX, mapYTop, obsPal, {
        xTransform: (p) => Math.max(0, Math.min(90, p.x)),
        hoveredPt: isExport ? null : hoveredObsPoint,
      });
      if (!isExport) obsAzHits = hits;
    }
  }

  // Active sightline gold dot on top tier
  if (activePt && Number.isFinite(activePt.logN)) {
    const ax = mapX(foldAzimuthDeg(activePt.azimuthDeg));
    const ay = mapYTop(activePt.logN);
    ctx.beginPath();
    ctx.arc(ax, ay, 5.2, 0, Math.PI * 2);
    ctx.fillStyle = pal.goldGlow;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ax, ay, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = pal.goldBright;
    ctx.fill();
    ctx.strokeStyle = pal.isLight ? '#111318' : '#ffffff';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  ctx.restore(); // end top tier clip

  // --- BOTTOM TIER: Covering fraction f_c(Phi) with 68% Wilson CI ---
  ctx.save();
  ctx.beginPath();
  ctx.rect(botRect.x + 1, botRect.y + 1, botRect.w - 2, botRect.h - 2);
  ctx.clip();

  // f_c = 0.5 dashed reference
  const yFcHalf = Math.round(mapYBot(0.5)) + 0.5;
  ctx.strokeStyle = pal.borderStrong;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(botRect.x, yFcHalf);
  ctx.lineTo(botRect.x + botRect.w, yFcHalf);
  ctx.stroke();
  ctx.setLineDash([]);

  const fcColor = cvd
    ? pal.isLight
      ? '#B46900'
      : '#E69F00'
    : pal.isLight
      ? '#b45309'
      : '#f59e0b';
  const fcFill = cvd
    ? pal.isLight
      ? 'rgba(230, 159, 0, 0.14)'
      : 'rgba(230, 159, 0, 0.15)'
    : pal.isLight
      ? 'rgba(180, 83, 9, 0.12)'
      : 'rgba(245, 158, 11, 0.14)';

  const nonEmptyBins = result.bins.filter((b) => b.n_rays > 0);
  if (nonEmptyBins.length >= 2) {
    ctx.beginPath();
    nonEmptyBins.forEach((b, idx) => {
      const sx = mapX(0.5 * (b.phi_lo + b.phi_hi));
      const sy = mapYBot(b.fc_hi68);
      if (idx === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    for (let idx = nonEmptyBins.length - 1; idx >= 0; idx--) {
      const b = nonEmptyBins[idx];
      ctx.lineTo(mapX(0.5 * (b.phi_lo + b.phi_hi)), mapYBot(b.fc_lo68));
    }
    ctx.closePath();
    ctx.fillStyle = fcFill;
    ctx.fill();

    ctx.beginPath();
    nonEmptyBins.forEach((b, idx) => {
      const sx = mapX(0.5 * (b.phi_lo + b.phi_hi));
      const sy = mapYBot(b.fc);
      if (idx === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    });
    ctx.strokeStyle = fcColor;
    ctx.lineWidth = 2.0;
    ctx.stroke();
  }

  const binCaches: AzimuthalProfilePlotCache['bins'] = [];
  for (let i = 0; i < result.bins.length; i++) {
    const b = result.bins[i];
    const sxLo = mapX(b.phi_lo);
    const sxHi = mapX(b.phi_hi);
    const sxMid = mapX(0.5 * (b.phi_lo + b.phi_hi));
    const syMed = b.median_log_n !== null ? mapYTop(b.median_log_n) : null;
    const syFc = mapYBot(b.fc);
    binCaches.push({ bin: b, sxLo, sxHi, sxMid, syMed, syFc });

    if (b.n_rays === 0) continue;
    const syLo = mapYBot(b.fc_lo68);
    const syHi = mapYBot(b.fc_hi68);
    const isHov = !isExport && hoveredAzBinIdx === i;

    // 68% Wilson CI vertical bar + caps
    ctx.strokeStyle = fcColor;
    ctx.lineWidth = isHov ? 2.0 : 1.5;
    ctx.beginPath();
    ctx.moveTo(sxMid, syLo);
    ctx.lineTo(sxMid, syHi);
    ctx.moveTo(sxMid - 3.5, syLo);
    ctx.lineTo(sxMid + 3.5, syLo);
    ctx.moveTo(sxMid - 3.5, syHi);
    ctx.lineTo(sxMid + 3.5, syHi);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(sxMid, syFc, isHov ? 4.8 : 3.6, 0, Math.PI * 2);
    ctx.fillStyle = fcColor;
    ctx.fill();
    ctx.strokeStyle = pal.cardBg;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  ctx.restore(); // end bottom tier clip

  // Plot frames
  ctx.strokeStyle = pal.borderHairline;
  ctx.lineWidth = 1;
  ctx.strokeRect(topRect.x + 0.5, topRect.y + 0.5, topRect.w - 1, topRect.h - 1);
  ctx.strokeRect(botRect.x + 0.5, botRect.y + 0.5, botRect.w - 1, botRect.h - 1);

  // Y-axis tick labels (top tier: log10 N)
  ctx.font = `500 10px ${UI_MONO}`;
  ctx.fillStyle = pal.textMuted;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const yt of yTopTicks) {
    const gy = mapYTop(yt);
    if (gy >= topRect.y + 5 && gy <= topRect.y + topRect.h - 5) {
      ctx.fillText(yt.toFixed(1), topRect.x - 6, gy);
    }
  }

  // Y-axis tick labels (bottom tier: f_c)
  for (const yt of yBotTicks) {
    const gy = mapYBot(yt);
    ctx.fillText(yt.toFixed(1), botRect.x - 6, gy);
  }

  // Rotated Y-axis titles
  ctx.save();
  ctx.font = `600 10.5px ${UI_SANS}`;
  ctx.fillStyle = pal.textSecondary;
  ctx.translate(card.x + 14, topRect.y + topRect.h * 0.5);
  ctx.rotate(-Math.PI * 0.5);
  drawMathText(ctx, 'log_10 N', 0, 0, { align: 'center', baseline: 'middle' });
  ctx.restore();

  ctx.save();
  ctx.font = `600 10.5px ${UI_SANS}`;
  ctx.fillStyle = pal.textSecondary;
  ctx.translate(card.x + 14, botRect.y + botRect.h * 0.5);
  ctx.rotate(-Math.PI * 0.5);
  drawMathText(ctx, 'f_c (68% CI)', 0, 0, { align: 'center', baseline: 'middle' });
  ctx.restore();

  // Shared bottom X-axis ticks and label
  ctx.font = `500 10px ${UI_MONO}`;
  ctx.fillStyle = pal.textMuted;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const xt of xTicks) {
    const gx = mapX(xt);
    ctx.fillText(`${xt}°`, gx, botRect.y + botRect.h + 4);
  }

  ctx.font = `600 10.5px ${UI_SANS}`;
  ctx.fillStyle = pal.textSecondary;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  const xAxisLbl =
    plotW >= 320
      ? 'Folded Azimuth Φ [deg]  (0° Major / Disk — 90° Minor / Outflow)'
      : 'Folded Azimuth Φ [deg]  (0° Disk — 90° Outflow)';
  ctx.fillText(xAxisLbl, botRect.x + botRect.w * 0.5, card.y + card.h - 3);

  return {
    cache: {
      card,
      topRect,
      botRect,
      result,
      bins: binCaches,
    },
    obsAzHits,
  };
}
