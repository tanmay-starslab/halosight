import '../../styles/detectability-strip.css';
import { formatPhysicalLength, getPhysicalRayBounds } from '../../api/coreClient';
import {
  formatObservedWavelengthA,
  getObservatoryState,
  isInObservatoryBand,
  observedWavelengthA,
} from '../../lib/observatories';
import { store } from '../../state/store';
import type { IonSpectrum, SpectralBand, StudioState } from '../../types';
import { drawMathText, escapeHtml, spaceIonLabel } from '../../utils/mathFormat';
import { uisfx } from '../../utils/uisfx';
import { UI_SANS } from '../../utils/typography';
import type {
  ActiveHostedSummary,
  DetectabilityLayout,
  FacilitySpec,
  IonMetrics,
  ThemePalette,
} from './spectraSharedTypes';

const UI_FONT =
  "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', 'Helvetica Neue', system-ui, sans-serif";

const FACILITIES: FacilitySpec[] = [
  { id: 'xrism', label: 'XRISM', band: 'X-ray', r: 1200, snr: 18, shape: 'square', labelDx: 0, labelDy: -18 },
  { id: 'athena', label: 'Athena X-IFU', band: 'X-ray', r: 2500, snr: 45, shape: 'diamond', labelDx: 0, labelDy: -18 },
  { id: 'lem', label: 'LEM', band: 'X-ray', r: 4000, snr: 28, shape: 'triangle', labelDx: 0, labelDy: 19 },
  { id: 'cos', label: 'COS', band: 'UV', r: 18000, snr: 20, shape: 'circle', labelDx: 0, labelDy: 19 },
  { id: 'magaox', label: 'MagAO-X', band: 'UV', r: 35000, snr: 35, shape: 'triangle', labelDx: -16, labelDy: 20 },
  { id: 'hwo', label: 'HWO', band: 'UV', r: 60000, snr: 55, shape: 'diamond', labelDx: 0, labelDy: -18 },
  { id: 'eelt', label: 'E-ELT', band: 'UV', r: 100000, snr: 85, shape: 'square', labelDx: -6, labelDy: -18 },
];

export interface DetectabilityHost {
  selectedIonId: string | null;
  activeHosted: ActiveHostedSummary | null;
  detectIonRailEl: HTMLElement | null;
  hoverDetectPt: { x: number; y: number } | null;
  setLastDetectLayout: (layout: DetectabilityLayout | null) => void;
  formatHostedImpact: (bKpc: number, st: StudioState, compact?: boolean) => string;
  formatCompactR: (r: number) => string;
  computeIonMetrics: (spec: IonSpectrum, state: StudioState) => IonMetrics;
}

export function drawDetectabilityCanvas(
  host: DetectabilityHost,
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  visible: IonSpectrum[],
  pal: ThemePalette,
  st: StudioState,
  omitHover = false,
): void {
  const c = st.spectraControls;
  const obsState = getObservatoryState();
  const showDomRail = w >= 420;
  const railW = showDomRail
    ? w >= 760
      ? 244
      : w >= 580
        ? 216
        : Math.max(176, Math.round(w * 0.36))
    : 0;
  const railGap = showDomRail ? 10 : 0;
  if (host.detectIonRailEl) {
    if (showDomRail) {
      host.detectIonRailEl.style.width = `${railW}px`;
    }
    host.detectIonRailEl.style.display = showDomRail ? '' : 'none';
  }

  const pad = { top: 38, right: showDomRail ? railW + railGap + 12 : 78, bottom: 52, left: 64 };
  const plotX = pad.left;
  const plotY = pad.top;
  const plotW = Math.max(120, w - pad.left - pad.right);
  const plotH = Math.max(110, h - pad.top - pad.bottom);

  const rMin = 200;
  const rMax = 200000;
  const snMin = 2;
  const snMax = 200;

  const logRMin = Math.log10(rMin);
  const logRMax = Math.log10(rMax);
  const logSnMin = Math.log10(snMin);
  const logSnMax = Math.log10(snMax);

  const mapX = (r: number) =>
    plotX + ((Math.log10(Math.max(rMin, Math.min(rMax, r))) - logRMin) / (logRMax - logRMin)) * plotW;
  const mapY = (sn: number) =>
    plotY + (1 - (Math.log10(Math.max(snMin, Math.min(snMax, sn))) - logSnMin) / (logSnMax - logSnMin)) * plotH;

  // Plot card background
  ctx.fillStyle = pal.cardBg;
  ctx.strokeStyle = pal.borderHairline;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(plotX, plotY, plotW, plotH, 8);
  ctx.fill();
  ctx.stroke();

  // Header title (humanist sans-serif, zero dots, clipped cleanly to plot width)
  const bounds = getPhysicalRayBounds(st.activeObject);
  const physB = st.ray.impactB * bounds.halfBox;
  const bHeader =
    host.activeHosted !== null
      ? `${host.activeHosted.sid} (b = ${host.formatHostedImpact(host.activeHosted.bKpc, st, true)})`
      : `b = ${formatPhysicalLength(physB, bounds.unit, true)}`;
  const titleSize = w >= 540 ? 13.5 : 12.5;
  ctx.font = `600 ${titleSize}px ${UI_FONT}`;
  ctx.fillStyle = pal.textPrimary;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const fullTitle = `5σ Detectability — ${obsState.preset.shortName} (z = ${obsState.zObs.toFixed(2)})   ${st.activeObject.name}, ${bHeader}`;
  const midTitle = `5σ Detectability — ${obsState.preset.shortName} (z = ${obsState.zObs.toFixed(2)})   ${st.activeObject.name}`;
  const shortTitle = `5σ Detectability — ${obsState.preset.shortName} (z = ${obsState.zObs.toFixed(2)})`;
  const maxTitleW = Math.max(120, w - plotX - 16);
  const titleText =
    ctx.measureText(fullTitle).width <= maxTitleW
      ? fullTitle
      : ctx.measureText(midTitle).width <= maxTitleW
        ? midTitle
        : shortTitle;
  ctx.save();
  ctx.beginPath();
  ctx.rect(plotX, 0, maxTitleW, pad.top);
  ctx.clip();
  ctx.fillText(titleText, plotX, 24);
  ctx.restore();

  // Log grid lines (R and S/N)
  const rTicks = [300, 1000, 3000, 10000, 30000, 100000];
  const snTicks = [2, 5, 10, 20, 50, 100, 200];

  ctx.strokeStyle = pal.gridLine;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const rt of rTicks) {
    const gx = Math.round(mapX(rt)) + 0.5;
    ctx.moveTo(gx, plotY);
    ctx.lineTo(gx, plotY + plotH);
  }
  for (const snt of snTicks) {
    const gy = Math.round(mapY(snt)) + 0.5;
    ctx.moveTo(plotX, gy);
    ctx.lineTo(plotX + plotW, gy);
  }
  ctx.stroke();

  // Subtle band regime separators on X-axis (X-ray < 6k, UV/Optical >= 6k)
  const xSplit = mapX(6000);
  ctx.save();
  ctx.strokeStyle = pal.borderHairline;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(xSplit, plotY);
  ctx.lineTo(xSplit, plotY + plotH);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.font = `600 11.5px ${UI_FONT}`;
  ctx.fillStyle = pal.textMuted;
  const leftSpace = xSplit - plotX - 16;
  const rightSpace = plotX + plotW - xSplit - 16;
  const leftRegime =
    ctx.measureText('X-ray Microcalorimeters').width <= leftSpace
      ? 'X-ray Microcalorimeters'
      : 'X-ray';
  const rightRegime =
    ctx.measureText('UV / Optical Spectrographs').width <= rightSpace
      ? 'UV / Optical Spectrographs'
      : 'UV / Optical';
  ctx.textAlign = 'right';
  ctx.fillText(leftRegime, xSplit - 9, plotY + plotH - 10);
  ctx.textAlign = 'left';
  ctx.fillText(rightRegime, xSplit + 9, plotY + plotH - 10);
  ctx.restore();

  // Select ions to trace on S/N vs. R diagram
  const flagshipIds = new Set([
    'HI_1216',
    'CIV_1548',
    'OVI_1032',
    'NeVIII_770',
    'OVII_21.6',
    'OVIII_18.97',
    'FeXVII_15.01',
  ]);
  let curveSpecs =
    c.bandFilter === 'ALL'
      ? visible.filter((s) => flagshipIds.has(s.ionId) || s.ionId === host.selectedIonId)
      : visible;
  if (curveSpecs.length === 0) curveSpecs = visible.slice(0, 6);

  const bandCounters: Record<SpectralBand, number> = { UV: 0, EUV: 0, 'X-ray': 0 };
  const curveEntries = curveSpecs.map((spec) => {
    const metrics = host.computeIonMetrics(spec, st);
    const palList = pal.curvePalette[spec.band];
    const color = palList[bandCounters[spec.band] % palList.length];
    bandCounters[spec.band]++;
    const isFocused = host.selectedIonId === spec.ionId;
    const lamObsA = observedWavelengthA(spec.wavelengthA, obsState.zObs);
    const inBand = isInObservatoryBand(lamObsA, obsState.preset);
    return { spec, metrics, color, isFocused, inBand };
  });

  // Determine primary focused curve for detectable-region shading
  const focusedEntry =
    curveEntries.find((e) => e.isFocused) ??
    curveEntries.find((e) => e.inBand) ??
    curveEntries.find((e) => e.spec.ionId === 'OVI_1032') ??
    curveEntries[0];

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(plotX + 1, plotY + 1, plotW - 2, plotH - 2, 7);
  ctx.clip();

  const nSamples = 110;
  const sampleRs: number[] = [];
  for (let i = 0; i <= nSamples; i++) {
    sampleRs.push(Math.pow(10, logRMin + (i / nSamples) * (logRMax - logRMin)));
  }

  // Translucent "Detectable >= 5 sigma" fill above focused curve
  if (focusedEntry) {
    ctx.beginPath();
    let started = false;
    for (const rVal of sampleRs) {
      const px = mapX(rVal);
      const py = mapY(focusedEntry.metrics.snrMin5(rVal));
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    ctx.lineTo(plotX + plotW, plotY);
    ctx.lineTo(plotX, plotY);
    ctx.closePath();
    ctx.fillStyle = pal.isLight ? 'rgba(3, 105, 161, 0.055)' : 'rgba(56, 189, 248, 0.065)';
    ctx.fill();

    // Subtle 3-sigma companion dashed curve for focused ion
    ctx.strokeStyle = focusedEntry.color;
    ctx.globalAlpha = pal.isLight ? 0.5 : 0.45;
    ctx.lineWidth = 1.1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    for (let i = 0; i < sampleRs.length; i++) {
      const px = mapX(sampleRs[i]);
      const py = mapY(focusedEntry.metrics.snrMin3(sampleRs[i]));
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  // Draw all 5-sigma curves (solid for IN BAND under active observatory + z_obs, dashed/muted for OUT OF BAND)
  const curveLabels: Array<{ text: string; color: string; y: number; bold: boolean }> = [];
  for (const entry of curveEntries) {
    const { spec, metrics, color, isFocused, inBand } = entry;
    const dimmed = (host.selectedIonId !== null && !isFocused) || (!isFocused && !inBand);
    ctx.strokeStyle = color;
    ctx.lineWidth = isFocused ? 2.4 : inBand ? 1.65 : 1.2;
    ctx.globalAlpha = isFocused ? 1 : dimmed ? 0.34 : 0.95;
    ctx.setLineDash(inBand || isFocused ? [] : [5, 4]);
    ctx.beginPath();
    let labelY = plotY + plotH * 0.5;
    for (let i = 0; i < sampleRs.length; i++) {
      const rVal = sampleRs[i];
      const snVal = metrics.snrMin5(rVal);
      const px = mapX(rVal);
      const py = mapY(snVal);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
      if (i === sampleRs.length - 1) labelY = py;
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    curveLabels.push({
      text: spaceIonLabel(spec.label).replace(/\s+\d+(?:\.\d+)?$/, ''),
      color,
      y: Math.max(plotY + 12, Math.min(plotY + plotH - 22, labelY)),
      bold: isFocused || inBand,
    });
  }

  // Pre-compute current studio spectrograph operating point so facility labels never cover the gold crosshair dot
  const rCurrent =
    c.bandFilter === 'EUV'
      ? c.rEUV
      : c.bandFilter === 'X-ray'
        ? c.rXray
        : obsState.preset.studioBand === 'X-ray' && c.bandFilter === 'ALL'
          ? c.rXray
          : c.rUV;
  const ux = mapX(rCurrent);
  const uy = mapY(c.snr);

  // Draw all 7 observatory markers with de-overlapped humanist pill labels
  const placedPills: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  const pillOverlaps = (x0: number, y0: number, x1: number, y1: number) =>
    placedPills.some((r) => x0 < r.x1 + 4 && x1 > r.x0 - 4 && y0 < r.y1 + 3 && y1 > r.y0 - 3);
  const overlapsOperatingDot = (x0: number, y0: number, x1: number, y1: number) =>
    x0 < ux + 12 && x1 > ux - 12 && y0 < uy + 12 && y1 > uy - 12;

  const facFontSize = plotW >= 340 ? 12 : 11.5;
  for (const fac of FACILITIES) {
    const fx = mapX(fac.r);
    const fy = mapY(fac.snr);
    const bandActive = c.bandFilter === 'ALL' || c.bandFilter === fac.band;
    const facCol = fac.band === 'X-ray' ? pal.bandXray : pal.bandUV;
    const alpha = bandActive ? 1 : 0.35;

    ctx.save();
    ctx.globalAlpha = alpha;

    // Subtle capability box halo
    ctx.fillStyle = pal.isLight ? 'rgba(24,24,27,0.04)' : 'rgba(255,255,255,0.04)';
    ctx.beginPath();
    ctx.arc(fx, fy, 11, 0, Math.PI * 2);
    ctx.fill();

    // Marker shape
    ctx.fillStyle = facCol;
    ctx.strokeStyle = pal.cardBg;
    ctx.lineWidth = 1.6;
    const s = 4.8;
    ctx.beginPath();
    if (fac.shape === 'circle') {
      ctx.arc(fx, fy, s, 0, Math.PI * 2);
    } else if (fac.shape === 'diamond') {
      ctx.moveTo(fx, fy - s - 1);
      ctx.lineTo(fx + s + 1, fy);
      ctx.lineTo(fx, fy + s + 1);
      ctx.lineTo(fx - s - 1, fy);
      ctx.closePath();
    } else if (fac.shape === 'square') {
      ctx.rect(fx - s + 0.5, fy - s + 0.5, (s - 0.5) * 2, (s - 0.5) * 2);
    } else {
      ctx.moveTo(fx, fy - s - 1);
      ctx.lineTo(fx + s + 0.8, fy + s);
      ctx.lineTo(fx - s - 0.8, fy + s);
      ctx.closePath();
    }
    ctx.fill();
    ctx.stroke();

    // High-contrast pill label for facility name with collision avoidance (pills + operating crosshair dot)
    ctx.font = `600 ${facFontSize}px ${UI_FONT}`;
    const tw = ctx.measureText(fac.label).width;
    const pillW = tw + 12;
    const pillH = 20;
    const clampLx = (cx: number) =>
      Math.max(plotX + pillW / 2 + 6, Math.min(plotX + plotW - pillW / 2 - 6, cx));
    const clampLy = (cy: number) =>
      Math.max(plotY + pillH / 2 + 6, Math.min(plotY + plotH - pillH / 2 - 26, cy));
    const baseDx = fac.labelDx ?? 0;
    const baseDy = fac.labelDy ?? -18;
    const candidateOffsets: Array<[number, number]> = [
      [baseDx, baseDy],
      [baseDx - 16, baseDy + (baseDy >= 0 ? 4 : -4)],
      [baseDx, -baseDy],
      [baseDx, baseDy + 24],
      [baseDx, baseDy - 24],
      [baseDx - 24, baseDy + 20],
      [baseDx + 24, baseDy + 20],
      [baseDx, -baseDy - 23],
      [baseDx, -baseDy + 23],
    ];
    let lx = clampLx(fx + baseDx);
    let ly = clampLy(fy + baseDy);
    for (const [dx, dy] of candidateOffsets) {
      const tryX = clampLx(fx + dx);
      const tryY = clampLy(fy + dy);
      const bx0 = tryX - pillW / 2;
      const by0 = tryY - pillH / 2;
      const bx1 = tryX + pillW / 2;
      const by1 = tryY + pillH / 2;
      if (!pillOverlaps(bx0, by0, bx1, by1) && !overlapsOperatingDot(bx0, by0, bx1, by1)) {
        lx = tryX;
        ly = tryY;
        break;
      }
    }
    placedPills.push({ x0: lx - pillW / 2, y0: ly - pillH / 2, x1: lx + pillW / 2, y1: ly + pillH / 2 });

    ctx.fillStyle = pal.isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(19, 19, 21, 0.90)';
    ctx.strokeStyle = bandActive ? facCol : pal.borderHairline;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.roundRect(lx - pillW / 2, ly - pillH / 2, pillW, pillH, 5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = pal.textPrimary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(fac.label, lx, ly + 0.5);
    ctx.restore();
  }

  // Current studio spectrograph operating point (live gold crosshair)
  ctx.save();
  ctx.strokeStyle = pal.gold;
  ctx.lineWidth = 1.2;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(ux, plotY);
  ctx.lineTo(ux, plotY + plotH);
  ctx.moveTo(plotX, uy);
  ctx.lineTo(plotX + plotW, uy);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = pal.gold;
  ctx.strokeStyle = pal.cardBg;
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.arc(ux, uy, 5.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.font = `600 12px ${UI_FONT}`;
  const curTxt = `${obsState.preset.shortName} (${host.formatCompactR(rCurrent)}, S/N ${c.snr})`;
  const curW = ctx.measureText(curTxt).width + 14;
  const curH = 22;
  const clampCurX = (x: number) => Math.max(plotX + 6, Math.min(plotX + plotW - curW - 6, x));
  const clampCurY = (y: number) => Math.max(plotY + 8, Math.min(plotY + plotH - curH - 28, y));
  const rightX = ux + 10 + curW <= plotX + plotW - 6 ? ux + 10 : clampCurX(ux - curW - 10);
  const leftX = clampCurX(ux - curW - 10);
  const curCandidates: Array<[number, number]> = [
    [rightX, clampCurY(uy - curH / 2)],
    [leftX, clampCurY(uy - curH / 2)],
    [leftX, clampCurY(uy - curH - 12)],
    [leftX, clampCurY(uy + 12)],
    [rightX, clampCurY(uy - curH - 12)],
    [rightX, clampCurY(uy + 12)],
    [clampCurX(ux - curW / 2), clampCurY(uy - curH - 26)],
    [clampCurX(ux - curW / 2), clampCurY(uy + 26)],
    [plotX + 8, plotY + 8],
  ];
  let curX = curCandidates[0][0];
  let curY = curCandidates[0][1];
  for (const [tryX, tryY] of curCandidates) {
    if (!pillOverlaps(tryX, tryY, tryX + curW, tryY + curH)) {
      curX = tryX;
      curY = tryY;
      break;
    }
  }
  ctx.fillStyle = pal.isLight ? 'rgba(252,250,242,0.96)' : 'rgba(20,18,13,0.93)';
  ctx.strokeStyle = pal.gold;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(curX, curY, curW, curH, 5);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = pal.accentText;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(curTxt, curX + 7, curY + curH / 2 + 0.5);
  ctx.restore();

  // Hover crosshair inside S/N vs. R plot
  if (!omitHover && host.hoverDetectPt) {
    ctx.save();
    ctx.strokeStyle = pal.borderStrong;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(host.hoverDetectPt.x, plotY);
    ctx.lineTo(host.hoverDetectPt.x, plotY + plotH);
    ctx.moveTo(plotX, host.hoverDetectPt.y);
    ctx.lineTo(plotX + plotW, host.hoverDetectPt.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  ctx.restore(); // end plot clip

  // De-overlapped curve end-tags on right margin when DOM rail is hidden
  if (!showDomRail) {
    curveLabels.sort((a, b) => a.y - b.y);
    const minGap = 16;
    for (let i = 1; i < curveLabels.length; i++) {
      if (curveLabels[i].y - curveLabels[i - 1].y < minGap) {
        curveLabels[i].y = curveLabels[i - 1].y + minGap;
      }
    }
    const maxBottom = plotY + plotH - 8;
    for (let i = curveLabels.length - 1; i >= 0; i--) {
      const limit = i === curveLabels.length - 1 ? maxBottom : curveLabels[i + 1].y - minGap;
      if (curveLabels[i].y > limit) curveLabels[i].y = limit;
    }
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (const lbl of curveLabels) {
      if (lbl.y < plotY + 6 || lbl.y > plotY + plotH) continue;
      ctx.font = `${lbl.bold ? '700' : '600'} 12px ${UI_FONT}`;
      ctx.fillStyle = lbl.color;
      ctx.fillText(lbl.text, plotX + plotW + 7, lbl.y);
    }
  }

  // X-axis ticks & title (humanist sans-serif, enlarged)
  ctx.textBaseline = 'alphabetic';
  ctx.font = `500 12px ${UI_FONT}`;
  ctx.fillStyle = pal.textSecondary;
  ctx.textAlign = 'center';
  for (const rt of rTicks) {
    ctx.fillText(host.formatCompactR(rt), mapX(rt), plotY + plotH + 18);
  }
  ctx.font = `500 12px ${UI_SANS}`;
  ctx.fillStyle = pal.textSecondary;
  drawMathText(ctx, 'Resolving Power  R = λ / Δλ', plotX + plotW / 2, plotY + plotH + 39, {
    align: 'center',
  });

  // Y-axis ticks & title (humanist sans-serif, enlarged)
  ctx.font = `500 12px ${UI_FONT}`;
  ctx.fillStyle = pal.textSecondary;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const snt of snTicks) {
    ctx.fillText(String(snt), plotX - 9, mapY(snt));
  }
  ctx.save();
  ctx.translate(18, plotY + plotH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.font = `600 12.5px ${UI_FONT}`;
  ctx.fillStyle = pal.textPrimary;
  ctx.textAlign = 'center';
  ctx.fillText('Min S/N per res. elem. (5σ)', 0, 0);
  ctx.restore();

  const railX = plotX + plotW + railGap;
  host.setLastDetectLayout({
    plotX,
    plotY,
    plotW,
    plotH,
    rMin,
    rMax,
    snMin,
    snMax,
    railX,
    railW,
    showRail: false,
    railRows: [],
  });
}

export interface DetectabilityRailHost {
  detectIonListEl: HTMLElement | null;
  obsInBandCountEl: HTMLElement | null;
  hoverReadout: HTMLElement;
  selectedIonId: string | null;
  getVisibleSpectra: () => IonSpectrum[];
  readThemePalette: (isLight: boolean) => ThemePalette;
  computeIonMetrics: (spec: IonSpectrum, state: StudioState) => IonMetrics;
  setSelectedIonId: (id: string | null) => void;
  syncInspector: () => void;
  syncDetectabilityIonSelection: () => void;
  syncSelectedHighlight: () => void;
  draw: () => void;
  openIonZoom: (spec: IonSpectrum) => void;
}

export function syncDetectabilityIonRailDom(host: DetectabilityRailHost): void {
  if (!host.detectIonListEl) return;
  const activeEl = document.activeElement as HTMLElement | null;
  const focusedIonId =
    activeEl && host.detectIonListEl.contains(activeEl)
      ? activeEl.closest<HTMLElement>('[data-obs-ion-row]')?.dataset.obsIonRow ?? null
      : null;
  const prevScrollTop = host.detectIonListEl.scrollTop;

  const obsState = getObservatoryState();
  const visible = host.getVisibleSpectra();
  const st = store.get();
  const pal = host.readThemePalette(st.theme === 'light');

  let inBandCount = 0;
  const rowsHtml = visible
    .map((spec) => {
      const m = host.computeIonMetrics(spec, st);
      const lamObsA = observedWavelengthA(spec.wavelengthA, obsState.zObs);
      const inBand = isInObservatoryBand(lamObsA, obsState.preset);
      if (inBand) inBandCount++;

      const isSel = host.selectedIonId === spec.ionId;
      const dotCol = m.nSigma >= 5 ? pal.detect5 : m.nSigma >= 3 ? pal.detect3 : pal.detectWeak;
      const sigCol = m.nSigma >= 5 ? pal.detect5 : m.nSigma >= 3 ? pal.detect3 : pal.textMuted;
      const sigStr = m.nSigma >= 20 ? `${Math.round(m.nSigma)}σ` : `${m.nSigma.toFixed(1)}σ`;
      const lamObsStr = formatObservedWavelengthA(lamObsA);
      const lamRestStr = formatObservedWavelengthA(spec.wavelengthA);
      const lamDetail =
        obsState.zObs > 0.001
          ? `λ<sub>obs</sub> <span data-obs-lambda>${lamObsStr} Å</span> (λ<sub>0</sub> ${lamRestStr})`
          : `λ<sub>obs</sub> <span data-obs-lambda>${lamObsStr} Å</span>`;
      const badgeClass = inBand ? 'is-in' : 'is-out';
      const badgeText = inBand ? 'IN BAND' : 'OUT OF BAND';

      return `
        <div
          class="obs-ion-row ${inBand ? 'is-in' : 'is-out'}${isSel ? ' is-selected' : ''}"
          data-obs-ion-row="${spec.ionId}"
          data-obs-in-band="${inBand ? 'true' : 'false'}"
          data-ion-id="${spec.ionId}"
          role="button"
          tabindex="0"
          aria-pressed="${isSel ? 'true' : 'false'}"
          data-tip-title="${escapeHtml(spaceIonLabel(spec.label))}"
          data-tip="λ_obs = ${lamObsStr} Å (${badgeText} for ${obsState.preset.name}), ${m.nSigma.toFixed(1)}σ — click to focus, double-click to zoom"
        >
          <div class="obs-ion-row-top">
            <span class="obs-ion-name-wrap">
              <span class="obs-ion-dot" style="background:${dotCol};"></span>
              <span class="obs-ion-name">${escapeHtml(spaceIonLabel(spec.label))}</span>
            </span>
            <span class="mono obs-ion-sig" style="color:${sigCol};">${sigStr}</span>
          </div>
          <div class="obs-ion-row-bot">
            <span class="mono obs-ion-lam">${lamDetail}</span>
            <span class="mono obs-band-badge ${badgeClass}" data-obs-band-badge>${badgeText}</span>
          </div>
        </div>
      `;
    })
    .join('');

  host.detectIonListEl.innerHTML = rowsHtml;

  if (host.obsInBandCountEl) {
    host.obsInBandCountEl.textContent = `${inBandCount}/${visible.length} in band`;
    host.obsInBandCountEl.classList.toggle('is-empty', inBandCount === 0);
  }

  let restoredRow: HTMLElement | null = null;
  host.detectIonListEl.querySelectorAll<HTMLElement>('[data-obs-ion-row]').forEach((row) => {
    const ionId = row.dataset.ionId;
    if (!ionId) return;
    if (focusedIonId && row.dataset.obsIonRow === focusedIonId) {
      restoredRow = row;
    }
    row.addEventListener('click', () => {
      const spec = host.getVisibleSpectra().find((s) => s.ionId === ionId);
      if (!spec) return;
      uisfx.play('select');
      host.setSelectedIonId(host.selectedIonId === spec.ionId ? null : spec.ionId);
      host.syncInspector();
      host.syncDetectabilityIonSelection();
      host.syncSelectedHighlight();
      host.draw();
      row.focus({ preventScroll: true });
    });
    row.addEventListener('dblclick', (e) => {
      const spec = host.getVisibleSpectra().find((s) => s.ionId === ionId);
      if (!spec) return;
      e.preventDefault();
      host.openIonZoom(spec);
    });
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        row.click();
      }
    });
    row.addEventListener('pointerenter', () => {
      const spec = host.getVisibleSpectra().find((s) => s.ionId === ionId);
      if (!spec) return;
      const m = host.computeIonMetrics(spec, store.get());
      const obs = getObservatoryState();
      const lamObs = observedWavelengthA(spec.wavelengthA, obs.zObs);
      const inB = isInObservatoryBand(lamObs, obs.preset);
      host.hoverReadout.textContent = `${spaceIonLabel(spec.label)}  λ_obs=${formatObservedWavelengthA(lamObs)} Å  [${inB ? 'IN BAND' : 'OUT OF BAND'}]  ${m.nSigma.toFixed(1)}σ  EW=${spec.ewMilliA.toFixed(1)} mÅ`;
      host.hoverReadout.classList.add('visible');
    });
    row.addEventListener('pointerleave', () => {
      host.hoverReadout.classList.remove('visible');
    });
  });

  host.detectIonListEl.scrollTop = prevScrollTop;
  if (restoredRow) {
    (restoredRow as HTMLElement).focus({ preventScroll: true });
  }
}

export interface EmissionStripLineSpec {
  id: string;
  short: string;
  facility: string;
  limitLogSb: number;
}

export interface EmissionSbLineEntry {
  logSb: number;
  logEmissivity: number;
  referenceFacility?: string;
  facilityLimitLogSb?: number;
  detectable?: boolean;
  label?: string;
}

export interface EmissionSbConditionsInput {
  scale: string;
  logNh: number;
  logT: number;
  logZ: number;
  pathKpc: number;
  redshift?: number;
}

export interface EmissionSbResultInput {
  redshift?: number;
  model?: string;
  modelLabel?: string;
  uvbRedshiftClampedToZ0?: boolean;
  uvbWarning?: string;
  linesById: Map<string, EmissionSbLineEntry>;
  linesByShort: Map<string, EmissionSbLineEntry>;
}

export function renderEmissionSbStripDom(
  el: HTMLElement,
  linesSpec: ReadonlyArray<EmissionStripLineSpec>,
  cond: EmissionSbConditionsInput,
  data: EmissionSbResultInput | null,
  normalizeRedshift: (z?: number) => number,
): void {
  const z = normalizeRedshift(data?.redshift ?? cond.redshift);
  const modelLabel = data?.modelLabel || (data?.model === 'c23-fg20' ? 'CLOUDY c23.01 / FG20' : 'CLOUDY c17.03');
  const uvbWarning =
    data?.uvbWarning ||
    (data?.uvbRedshiftClampedToZ0 && z > 0
      ? `Embedded CLOUDY c17.03 table uses the z = 0 FG11 UVB; at z = ${z.toFixed(2)}, only (1+z)⁻⁴ Tolman dimming is applied.`
      : undefined);

  el.dataset.emissionScale = cond.scale;
  el.dataset.emissionRedshift = String(z);
  el.dataset.emissionLoaded = data ? 'true' : 'false';
  if (data?.model) {
    el.dataset.emissionModel = data.model;
  } else {
    delete el.dataset.emissionModel;
  }

  const chipsHtml = linesSpec
    .map((spec) => {
      const entry =
        data?.linesById.get(spec.id.toLowerCase()) ??
        data?.linesByShort.get(spec.short.toLowerCase()) ??
        null;
      const logSb = entry ? entry.logSb : Number.NaN;
      const isFiniteVal = Number.isFinite(logSb);
      const isNegligible = Boolean(entry && entry.logEmissivity <= -59.5);
      const facility = entry?.referenceFacility || spec.facility;
      const limitLogSb = entry?.facilityLimitLogSb ?? spec.limitLogSb;
      const isDetectable =
        isFiniteVal &&
        !isNegligible &&
        (entry?.detectable !== undefined ? entry.detectable : logSb >= limitLogSb);
      const valText = !isFiniteVal ? '—' : isNegligible ? '< -30' : logSb.toFixed(1);
      const titleVal = !isFiniteVal
        ? 'loading'
        : isNegligible
          ? '< -30 (negligible)'
          : `${logSb.toFixed(2)} erg s⁻¹ cm⁻² arcsec⁻²`;
      const statusText = isDetectable
        ? `above ${facility} limit (${limitLogSb.toFixed(1)})`
        : `${facility} limit ${limitLogSb.toFixed(1)}`;
      const lineLabel = entry?.label || spec.short;
      const tooltip = `${lineLabel} (${modelLabel}, ${cond.scale}: log nH=${cond.logNh}, log T=${cond.logT}, log Z=${cond.logZ}, L=${cond.pathKpc} kpc, z=${z.toFixed(2)}), log₁₀ SB = ${titleVal}, ${statusText}`;

      return `
        <span
          class="emission-sb-chip${isDetectable ? ' is-detectable' : ''}"
          role="listitem"
          tabindex="0"
          data-emission-chip="${spec.id}"
          data-emission-facility="${facility.replace(/"/g, '&quot;')}"
          data-detectable="${isDetectable ? 'true' : 'false'}"
          data-log-sb="${isFiniteVal ? logSb.toFixed(2) : ''}"
          data-tip-title="${escapeHtml(lineLabel)}"
          data-tip="${tooltip.replace(/"/g, '&quot;')}"
        >
          <span class="emission-sb-line">${spec.short}</span>
          <span class="emission-sb-val mono">${valText}</span>
        </span>
      `;
    })
    .join('');

  const metaTitle = `${modelLabel} uniform slab surface brightness with (1+z)⁻⁴ Tolman dimming (log₁₀ erg s⁻¹ cm⁻² arcsec⁻², ${cond.scale}: log nH=${cond.logNh}, log T=${cond.logT}, log Z=${cond.logZ}, L=${cond.pathKpc} kpc, z=${z.toFixed(2)})`;
  const warningHtml = uvbWarning
    ? `<span class="emission-sb-warning" role="note" tabindex="0" data-uvb-warning="true" data-tip-title="UVB Redshift Note" data-tip="${escapeHtml(uvbWarning)}">z=0 UVB</span>`
    : '';
  el.innerHTML = `
    <div class="emission-sb-meta">
      <span class="emission-sb-title" data-tip-title="CLOUDY Surface Brightness" data-tip="${escapeHtml(metaTitle)}">Uniform model slab, not this object</span>
      <span class="v-sep" aria-hidden="true"></span>
      <span class="emission-sb-unit mono" data-tip-title="CLOUDY Surface Brightness" data-tip="${escapeHtml(metaTitle)}">log₁₀ erg s⁻¹ cm⁻² arcsec⁻²</span>
      ${warningHtml}
    </div>
    <div class="emission-sb-chips" role="list" aria-label="${escapeHtml(modelLabel)} emission line surface brightness">${chipsHtml}</div>
  `;
}
