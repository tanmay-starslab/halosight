import { columnValue } from './columnLabel';
import '../../styles/velocity-stack-xcorr.css';
import { selectionStore } from '../../state/selection';
import {
  extractActiveVelocityRange,
  resolveSubsetOverlaySeries,
  resolveSubsetStrokeColor,
  type SubsetFluxOverlaySeries,
} from '../../lib/velocityBrush';
import type { IonSpectrum, LosProfileSample, SpectralBand, StudioState } from '../../types';
import { lineTags } from '../../lib/lineCatalog';
import { drawMathText, measureMathText, spaceIonLabel } from '../../utils/mathFormat';
import { UI_MONO, UI_SANS } from '../../utils/typography';
import type {
  ActiveHostedSummary,
  CaliperDragState,
  CaliperKinematicsEntry,
  StackLayout,
  ThemePalette,
} from './spectraSharedTypes';

export interface VelocityStackHost {
  selectedIonId: string | null;
  hoverIonIdx: number | null;
  hoverVel: number | null;
  caliperRange: [number, number] | null;
  caliperDrag: CaliperDragState | null;
  velocityBrushDrag: {
    dragging: boolean;
    startVel: number;
    curVel: number;
  } | null;
  lastLosProfile: LosProfileSample[] | null;
  activeHosted: ActiveHostedSummary | null;
  setLastStackLayout: (layout: StackLayout | null) => void;
  getOrderedStackSpectra: () => IonSpectrum[];
  computeStackLayout: (
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    ordered: IonSpectrum[],
    vWin: number,
    caliperActive: boolean,
  ) => StackLayout;
  getVelocityFrameInfo: () => { isObsFrame: boolean; scale: number; vTag: string };
  syncCaliperBadge: (
    ordered: ReadonlyArray<IonSpectrum>,
    caliperKinByIdx: ReadonlyArray<CaliperKinematicsEntry | null>,
    maxBadgeWidthPx: number,
  ) => void;
  findMatchingRefSpectrum: (spec: IonSpectrum) => IonSpectrum | null;
  drawSubsetFluxOverlay: (
    ctx: CanvasRenderingContext2D,
    series: SubsetFluxOverlaySeries,
    mapX: (v: number) => number,
    mapY: (f: number) => number,
    yContinuum: number,
    clipX: number,
    clipY: number,
    clipW: number,
    clipH: number,
    isLight: boolean,
  ) => void;
  computeWindowedKinematicsForIon: (
    spec: IonSpectrum,
    vMinRaw: number,
    vMaxRaw: number,
    snr: number,
  ) => CaliperKinematicsEntry;
  formatSignedVelocity: (v: number) => string;
  formatCaliperEw: (ewMa: number) => string;
}

export function drawVelocityStackCanvas(
  host: VelocityStackHost,
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  pal: ThemePalette,
  st: StudioState,
  omitHover = false,
): void {
  const ordered = host.getOrderedStackSpectra();
  if (ordered.length === 0) {
    host.setLastStackLayout(null);
    return;
  }

  const c = st.spectraControls;
  const vWin = c.velWindow;
  const caliperActive = host.caliperRange !== null;
  const layout = host.computeStackLayout(ctx, w, h, ordered, vWin, caliperActive);
  host.setLastStackLayout(layout);

  const { plotX, plotY, plotW, plotH, axisY, strips } = layout;
  const mapX = (v: number) => plotX + ((v + vWin) / (2 * vWin)) * plotW;
  const bandColor = (band: SpectralBand): string =>
    band === 'UV' ? pal.bandUV : band === 'EUV' ? pal.bandEUV : pal.bandXray;

  // Crisp top column headers inside the reserved 32px header lane (zero layout jump when caliper or xcorr activates)
  ctx.save();
  ctx.textBaseline = 'middle';
  const headerMidY = 17;
  const xcorrVisible = !caliperActive && ordered.length >= 2;
  if (!caliperActive && !xcorrVisible) {
    ctx.font = `600 10.5px ${UI_SANS}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'left';
    ctx.fillText('TRANSITION', layout.padLeft + 14, headerMidY);

    const hintTxt =
      plotW >= 240 ? 'Drag horizontally to measure [v1, v2]' : 'Drag to integrate [v1, v2]';
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.fillStyle = pal.textMuted;
    ctx.textAlign = 'center';
    ctx.fillText(hintTxt, plotX + plotW * 0.5, headerMidY);
  }
  ctx.font = `600 10.5px ${UI_SANS}`;
  const rightHdrText = caliperActive ? 'W_{r}  log₁₀ N_{AOD}' : 'log₁₀ N [cm⁻²]';
  const rightHdrWidth = Math.ceil(measureMathText(ctx, rightHdrText).width);
  ctx.fillStyle = caliperActive ? pal.accentText : pal.textMuted;
  drawMathText(ctx, rightHdrText, w - layout.padRight - 2, headerMidY, {
    align: 'right',
    baseline: 'middle',
  });
  ctx.restore();

  // Unified publication-grade stack frame behind the aligned velocity panels
  ctx.fillStyle = pal.cardBg;
  ctx.strokeStyle = pal.borderHairline;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(plotX, plotY, plotW, plotH, 6);
  ctx.fill();
  ctx.stroke();

  // Alternating subtle strip backgrounds & hover/selection row highlights across full width
  for (const strip of strips) {
    const isSelected = host.selectedIonId === strip.spec.ionId;
    const isHovered = host.hoverIonIdx === strip.idx;
    if (isSelected) {
      ctx.fillStyle = pal.cardBgSelected;
      ctx.fillRect(layout.padLeft, strip.y, w - layout.padLeft - layout.padRight, strip.h);
      ctx.fillStyle = pal.gold;
      ctx.fillRect(layout.padLeft, strip.y + 2, 2.5, Math.max(4, strip.h - 4));
    } else if (isHovered) {
      ctx.fillStyle = pal.isLight ? 'rgba(154, 101, 8, 0.065)' : 'rgba(220, 168, 67, 0.065)';
      ctx.fillRect(layout.padLeft, strip.y, w - layout.padLeft - layout.padRight, strip.h);
    } else if (strip.idx % 2 === 1) {
      ctx.fillStyle = pal.isLight ? 'rgba(17, 19, 24, 0.022)' : 'rgba(255, 255, 255, 0.016)';
      ctx.fillRect(layout.padLeft, strip.y, w - layout.padLeft - layout.padRight, strip.h);
    }
  }

  // Determine clean major velocity tick positions in the active velocity frame
  const vf = host.getVelocityFrameInfo();
  const vWinDisp = vWin * vf.scale;
  const tickStep = vWinDisp <= 250 ? 100 : vWinDisp <= 650 ? 200 : vWinDisp <= 1050 ? 250 : 500;
  const rawTicks: Array<{ velRest: number; labelVal: number }> = [];
  for (let vd = -Math.floor(vWinDisp / tickStep) * tickStep; vd <= vWinDisp; vd += tickStep) {
    rawTicks.push({ velRest: vd / vf.scale, labelVal: vd });
  }
  if (!rawTicks.some((t) => t.labelVal === 0)) rawTicks.push({ velRest: 0, labelVal: 0 });

  // Continuous vertical major gridlines running across ALL strips
  ctx.save();
  ctx.strokeStyle = pal.gridLine;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const tk of rawTicks) {
    if (tk.labelVal === 0) continue;
    const gx = Math.round(mapX(tk.velRest)) + 0.5;
    if (gx <= plotX + 2 || gx >= plotX + plotW - 2) continue;
    ctx.moveTo(gx, plotY + 1);
    ctx.lineTo(gx, axisY - 1);
  }
  ctx.stroke();

  // Continuous vertical v = 0 km/s systemic velocity line across ALL strips
  const xZero = Math.round(mapX(0)) + 0.5;
  ctx.strokeStyle = pal.isLight ? 'rgba(17, 19, 24, 0.30)' : 'rgba(244, 245, 247, 0.24)';
  ctx.lineWidth = 1.15;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(xZero, plotY + 1);
  ctx.lineTo(xZero, axisY - 1);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();

  // Active GlueViz bidirectional velocity-window brush band [v_min, v_max] across all stacked strips
  const selStateStack = selectionStore.get();
  const liveBrushWinStack: [number, number] | null = host.velocityBrushDrag?.dragging
    ? [
        Math.min(host.velocityBrushDrag.startVel, host.velocityBrushDrag.curVel),
        Math.max(host.velocityBrushDrag.startVel, host.velocityBrushDrag.curVel),
      ]
    : null;
  const activeVelBrushStack = liveBrushWinStack
    ? {
        vMin: liveBrushWinStack[0],
        vMax: liveBrushWinStack[1],
        color: selStateStack.subsets.filter((s) => s.enabled).slice(-1)[0]?.color ?? '#38bdf8',
      }
    : extractActiveVelocityRange(selStateStack.subsets);
  if (activeVelBrushStack) {
    const bx0 = Math.max(plotX + 1, Math.min(plotX + plotW - 1, mapX(activeVelBrushStack.vMin)));
    const bx1 = Math.max(plotX + 1, Math.min(plotX + plotW - 1, mapX(activeVelBrushStack.vMax)));
    const bw = Math.max(1, bx1 - bx0);
    const bandColStack = resolveSubsetStrokeColor(activeVelBrushStack.color, pal.isLight);
    ctx.save();
    ctx.fillStyle = bandColStack;
    ctx.globalAlpha = pal.isLight ? 0.12 : 0.14;
    ctx.fillRect(bx0, plotY + 1, bw, plotH - 2);
    ctx.globalAlpha = pal.isLight ? 0.76 : 0.8;
    ctx.strokeStyle = bandColStack;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(bx0, plotY);
    ctx.lineTo(bx0, axisY);
    ctx.moveTo(bx1, plotY);
    ctx.lineTo(bx1, axisY);
    ctx.stroke();
    ctx.restore();
  }

  // Interactive Drag Caliper shaded integration window [v_min, v_max] across ALL strips simultaneously
  if (host.caliperRange) {
    const vLo = Math.min(host.caliperRange[0], host.caliperRange[1]);
    const vHi = Math.max(host.caliperRange[0], host.caliperRange[1]);
    const cx0 = Math.max(plotX + 1, Math.min(plotX + plotW - 1, mapX(vLo)));
    const cx1 = Math.max(plotX + 1, Math.min(plotX + plotW - 1, mapX(vHi)));
    const cw = Math.max(1, cx1 - cx0);

    ctx.save();
    ctx.fillStyle = host.caliperDrag?.dragging
      ? pal.isLight
        ? 'rgba(154, 101, 8, 0.18)'
        : 'rgba(220, 168, 67, 0.19)'
      : pal.isLight
        ? 'rgba(154, 101, 8, 0.13)'
        : 'rgba(220, 168, 67, 0.14)';
    ctx.fillRect(cx0, plotY + 1, cw, plotH - 2);

    // Crisp caliper jaw boundaries & bracket serifs
    ctx.strokeStyle = pal.gold;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(cx0, plotY);
    ctx.lineTo(cx0, axisY);
    ctx.moveTo(cx1, plotY);
    ctx.lineTo(cx1, axisY);
    const serif = Math.min(6, cw * 0.4);
    ctx.moveTo(cx0, plotY + 1);
    ctx.lineTo(cx0 + serif, plotY + 1);
    ctx.moveTo(cx1, plotY + 1);
    ctx.lineTo(cx1 - serif, plotY + 1);
    ctx.moveTo(cx0, axisY - 1);
    ctx.lineTo(cx0 + serif, axisY - 1);
    ctx.moveTo(cx1, axisY - 1);
    ctx.lineTo(cx1 - serif, axisY - 1);
    ctx.stroke();
    ctx.restore();
  }

  // Precompute windowed kinematics for every stacked ion when caliper is active
  const caliperKinByIdx: Array<CaliperKinematicsEntry | null> = host.caliperRange
    ? strips.map((s) =>
        host.computeWindowedKinematicsForIon(
          s.spec,
          host.caliperRange![0],
          host.caliperRange![1],
          c.snr,
        ),
      )
    : strips.map(() => null);

  // Sync caliper badge, per-cloud ratios, and horizontal clearance from right W_r / log N_AOD header
  const maxBadgeWidthPx = Math.max(180, Math.floor(w - rightHdrWidth - layout.padRight - 24));
  host.syncCaliperBadge(ordered, caliperKinByIdx, maxBadgeWidthPx);

  // Choose consistent right-hand font size so inline caliper readout never clips
  let rightFontPx = caliperActive ? (w >= 540 ? 11.5 : w >= 450 ? 10.5 : 9.5) : 11.5;
  if (caliperActive) {
    const maxRightAvail = layout.rightMetricW - 6;
    for (const candidatePx of [11.5, 11, 10.5, 10, 9.5]) {
      ctx.font = `500 ${candidatePx}px ${UI_MONO}`;
      let widest = 0;
      for (let i = 0; i < strips.length; i++) {
        const kin = caliperKinByIdx[i];
        if (!kin) continue;
        const nStr = kin.logNAod > 0 ? `${kin.saturated ? '>' : ''}${kin.logNAod.toFixed(2)}` : '—';
        const txt = `W ${host.formatCaliperEw(kin.ewMa)} mÅ  N ${nStr}`;
        const tw = ctx.measureText(txt).width;
        if (tw > widest) widest = tw;
      }
      rightFontPx = candidatePx;
      if (widest <= maxRightAvail) break;
    }
  }

  // Render each stacked ion strip
  for (let i = 0; i < strips.length; i++) {
    const strip = strips[i];
    const spec = strip.spec;
    const isSelected = host.selectedIonId === spec.ionId;
    const isHovered = host.hoverIonIdx === strip.idx;
    const bCol = bandColor(spec.band);

    const mapY = (f: number) =>
      strip.plotY + (1 - Math.max(-0.08, Math.min(1.18, f)) / 1.18) * strip.plotH;
    const y1 = mapY(1.0);
    const y0Line = mapY(0.0);

    // Hairline divider between stacked strips
    if (i > 0) {
      ctx.strokeStyle = pal.borderHairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      const divY = Math.round(strip.y - 0.5) + 0.5;
      ctx.moveTo(plotX + 1, divY);
      ctx.lineTo(plotX + plotW - 1, divY);
      ctx.stroke();
    }

    // Clipped spectral traces inside strip plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotX + 1, strip.y, plotW - 2, strip.h);
    ctx.clip();

    // Continuum (F=1.0) & zero-flux (F=0.0) subtle reference hairlines
    ctx.strokeStyle = pal.gridLine;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.moveTo(plotX + 1, y1);
    ctx.lineTo(plotX + plotW - 1, y1);
    ctx.moveTo(plotX + 1, y0Line);
    ctx.lineTo(plotX + plotW - 1, y0Line);
    ctx.stroke();

    // Subtle absorption shading under F=1.0 for immediate visual legibility across the stack
    const fillSource =
      c.showVoigtFit && spec.voigtFit.length > 1
        ? spec.voigtFit
        : c.showIntrinsic && spec.intrinsic.length > 1
          ? spec.intrinsic
          : null;
    if (fillSource && spec.velocity.length > 1) {
      ctx.save();
      ctx.fillStyle = bCol;
      ctx.globalAlpha = pal.isLight ? 0.08 : 0.095;
      ctx.beginPath();
      ctx.moveTo(mapX(spec.velocity[0]), y1);
      for (let k = 0; k < spec.velocity.length; k++) {
        ctx.lineTo(mapX(spec.velocity[k]), mapY(Math.min(1.0, fillSource[k])));
      }
      ctx.lineTo(mapX(spec.velocity[spec.velocity.length - 1]), y1);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // 0) Pinned reference sightline overlay (dashed teal)
    const refSpec = host.findMatchingRefSpectrum(spec);
    if (refSpec && refSpec.velocity.length > 1) {
      const refFlux =
        refSpec.intrinsic.length === refSpec.velocity.length
          ? refSpec.intrinsic
          : refSpec.voigtFit.length === refSpec.velocity.length
            ? refSpec.voigtFit
            : null;
      if (refFlux) {
        ctx.strokeStyle = pal.isLight ? 'rgba(3, 105, 161, 0.68)' : 'rgba(56, 189, 248, 0.72)';
        ctx.lineWidth = 1.15;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        for (let k = 0; k < refSpec.velocity.length; k++) {
          const px = mapX(refSpec.velocity[k]);
          const py = mapY(refFlux[k]);
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // 1) Noisy spectrum
    if (c.showNoise && spec.noisy.length > 1) {
      ctx.strokeStyle = pal.noiseStroke;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let k = 0; k < spec.velocity.length; k++) {
        const px = mapX(spec.velocity[k]);
        const py = mapY(spec.noisy[k]);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }

    // 2) Intrinsic unconvolved profile
    if (c.showIntrinsic && spec.intrinsic.length > 1) {
      ctx.strokeStyle = pal.intrinsicStroke;
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      for (let k = 0; k < spec.velocity.length; k++) {
        const px = mapX(spec.velocity[k]);
        const py = mapY(spec.intrinsic[k]);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }

    // 3) Voigt fit (LSF-convolved)
    if (c.showVoigtFit && spec.voigtFit.length > 1) {
      ctx.strokeStyle = pal.voigtStroke;
      ctx.lineWidth = isSelected || isHovered ? 1.9 : 1.5;
      ctx.beginPath();
      for (let k = 0; k < spec.velocity.length; k++) {
        const px = mapX(spec.velocity[k]);
        const py = mapY(spec.voigtFit[k]);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }

    // 3b) GlueViz subset-isolated flux overlay F_subset(v) = exp(-tau_subset(v))
    const stackLosIsRef =
      !host.lastLosProfile ||
      host.lastLosProfile.length === 0 ||
      Boolean(selStateStack.evaluation?.los_is_reference);
    const stackSubsetOverlay = resolveSubsetOverlaySeries(
      spec,
      selStateStack.subsets,
      selStateStack.evaluation?.subset_ion_profiles,
      liveBrushWinStack,
      stackLosIsRef,
    );
    if (stackSubsetOverlay) {
      host.drawSubsetFluxOverlay(
        ctx,
        stackSubsetOverlay,
        mapX,
        mapY,
        y1,
        plotX + 1,
        strip.y,
        plotW - 2,
        strip.h,
        pal.isLight,
      );
    }

    // 4) Voigt component velocity ticks at top of strip
    if (spec.components.length > 0 && (isSelected || host.activeHosted !== null)) {
      const yTickTop = mapY(1.15);
      const yTickBot = mapY(1.03);
      const detailComps = host.activeHosted?.componentsByIonId[spec.ionId];
      ctx.save();
      ctx.strokeStyle = pal.gold;
      ctx.globalAlpha = isSelected || isHovered ? 1.0 : 0.65;
      ctx.lineWidth = isSelected || isHovered ? 1.35 : 1.05;
      for (let ci = 0; ci < spec.components.length; ci++) {
        const comp = spec.components[ci];
        if (comp.vCenter < -vWin || comp.vCenter > vWin) continue;
        const cx = mapX(comp.vCenter);
        const isLim = Boolean(detailComps?.[ci]?.isLowerLimit);
        ctx.beginPath();
        if (isLim) ctx.setLineDash([2, 1.5]);
        else ctx.setLineDash([]);
        ctx.moveTo(cx, yTickTop);
        ctx.lineTo(cx, yTickBot);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Subtle normalized 1 / 0 y-scale ticks on the left inside edge of first & bottom strips (or all when spacious)
    if (strip.plotH >= 32 || i === 0 || i === strips.length - 1) {
      ctx.font = `500 9px ${UI_MONO}`;
      ctx.fillStyle = pal.textMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('1', plotX + 4, Math.max(strip.y + 6, y1));
      ctx.fillText('0', plotX + 4, Math.min(strip.y + strip.h - 5, y0Line));
    }

    ctx.restore();

    // Left-aligned band dot + crisp 12px semibold ion name + rest wavelength
    const midY = strip.y + strip.h * 0.5;
    const dotX = layout.padLeft + 7;
    ctx.fillStyle = bCol;
    ctx.beginPath();
    ctx.arc(dotX, midY, 2.7, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.rect(dotX + 6, strip.y, Math.max(20, plotX - (dotX + 10)), strip.h);
    ctx.clip();
    ctx.font = `600 12px ${UI_SANS}`;
    ctx.fillStyle = isSelected ? pal.accentText : pal.textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const tag = spec.line && strip.h >= 30 ? lineTags(spec.line).pop() : undefined;
    ctx.fillText(spaceIonLabel(spec.label), dotX + 7, midY + (tag ? -6 : 0.5));
    if (tag) {
      ctx.font = `500 10.5px ${UI_SANS}`;
      ctx.fillStyle = pal.textMuted;
      ctx.fillText(tag, dotX + 7, midY + 8);
    }
    ctx.restore();

    // Right-aligned tabular log N (11.5px) OR inline windowed caliper readout (W ... mÅ  N ...)
    const rightEdge = w - layout.padRight - 2;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    const kin = caliperKinByIdx[i];
    if (kin) {
      const ewStr = host.formatCaliperEw(kin.ewMa);
      const nStr =
        kin.logNAod > 0 ? `${kin.saturated ? '>' : ''}${kin.logNAod.toFixed(2)}` : '—';
      const readout = `W ${ewStr} mÅ  N ${nStr}`;
      ctx.font = `600 ${rightFontPx}px ${UI_MONO}`;
      ctx.fillStyle = kin.ewMa > 0.2 || kin.logNAod > 0 ? pal.accentText : pal.textMuted;
      ctx.fillText(readout, rightEdge, midY + 0.5);
    } else {
      const useFullLogN = layout.rightMetricW >= 78;
      const logNLabel = useFullLogN ? `log_{10} N ${columnValue(spec, 2)}` : `N ${columnValue(spec, 2)}`;
      ctx.font = `500 11px ${UI_SANS}`;
      ctx.fillStyle = isSelected ? pal.accentText : pal.textSecondary;
      drawMathText(ctx, logNLabel, rightEdge, midY + 0.5, { align: 'right', baseline: 'middle' });
    }
  }

  // Re-stroke outer frame spine cleanly on top of strip dividers
  ctx.strokeStyle = pal.borderHairline;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(plotX, plotY, plotW, plotH, 6);
  ctx.stroke();

  // Synchronized vertical gold velocity crosshair across ALL stacked ions simultaneously
  if (!omitHover && host.hoverVel !== null) {
    const hx = Math.max(plotX + 1, Math.min(plotX + plotW - 1, mapX(host.hoverVel)));
    ctx.save();
    ctx.strokeStyle = pal.gold;
    ctx.globalAlpha = 0.92;
    ctx.lineWidth = 1.35;
    ctx.beginPath();
    ctx.moveTo(hx, plotY);
    ctx.lineTo(hx, axisY);
    ctx.stroke();

    // Live v = +XX km/s pill anchored cleanly at the bottom axis
    const vPillTxt = `${vf.vTag} = ${host.formatSignedVelocity(host.hoverVel * vf.scale)} km/s`;
    ctx.font = `600 10.5px ${UI_MONO}`;
    const pillW = Math.ceil(ctx.measureText(vPillTxt).width) + 10;
    const pillH = 17;
    const pillX = Math.max(plotX + 2, Math.min(plotX + plotW - pillW - 2, hx - pillW / 2));
    const pillY = axisY + 3;

    ctx.globalAlpha = 1;
    ctx.fillStyle = pal.isLight ? '#fffdf7' : '#18150f';
    ctx.strokeStyle = pal.gold;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, 4);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = pal.accentText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(vPillTxt, pillX + pillW / 2, pillY + pillH / 2 + 0.5);
    ctx.restore();
  }

  // Shared aligned bottom v [km/s] x-axis ticks & title
  ctx.save();
  ctx.strokeStyle = pal.borderStrong;
  ctx.lineWidth = 1;
  ctx.font = `500 11px ${UI_MONO}`;
  ctx.fillStyle = pal.textSecondary;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';

  // Filter ticks so adjacent labels never collide on narrow viewports
  const minLabelGapPx = 46;
  let lastDrawnX = -Infinity;
  for (const tk of rawTicks) {
    const tx = mapX(tk.velRest);
    if (tx < plotX + 4 || tx > plotX + plotW - 4) continue;

    ctx.beginPath();
    ctx.moveTo(tx, axisY);
    ctx.lineTo(tx, axisY + 4);
    ctx.stroke();

    // Hide static tick text directly underneath live hover velocity pill to avoid overlap
    const blockedByHoverPill =
      host.hoverVel !== null && Math.abs(tx - mapX(host.hoverVel)) < 46;
    if (!blockedByHoverPill && tx - lastDrawnX >= minLabelGapPx) {
      const lbl = tk.labelVal === 0 ? '0' : tk.labelVal > 0 ? `+${tk.labelVal}` : `${tk.labelVal}`;
      ctx.fillText(lbl, tx, axisY + 16);
      lastDrawnX = tx;
    }
  }

  ctx.font = `500 11.5px ${UI_SANS}`;
  ctx.fillStyle = pal.textMuted;
  drawMathText(
    ctx,
    vf.isObsFrame ? 'v_obs [km s^-1]' : 'v [km s^-1]',
    plotX + plotW / 2,
    axisY + 30,
    { align: 'center' },
  );
  ctx.restore();
}
