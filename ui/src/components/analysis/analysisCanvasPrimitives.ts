/**
 * Pure Canvas 2D drawing primitives for AnalysisView plots:
 * card frames, grids, axes, colorbars, dashed reference lines,
 * synchronized crosshairs, tag pills, and subtle plot hints.
 */

import { drawMathText } from '../../utils/mathFormat';
import { UI_MONO, UI_SANS } from '../../utils/typography';
import { formatTickValue } from './analysisExport';
import type { AnalysisPalette, PlotRect } from './analysisTypes';

/** Draw a rounded card container frame using the active analysis palette. */
export function drawCardFrame(
  ctx: CanvasRenderingContext2D,
  card: PlotRect,
  pal: Pick<AnalysisPalette, 'cardBg' | 'borderHairline'>,
  radius = 8,
): void {
  ctx.fillStyle = pal.cardBg;
  ctx.strokeStyle = pal.borderHairline;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(card.x, card.y, card.w, card.h, radius);
  ctx.fill();
  ctx.stroke();
}

/** Draw pixel-snapped interior gridlines and a 1px plot border frame. */
export function drawPlotGridAndFrame(
  ctx: CanvasRenderingContext2D,
  plot: PlotRect,
  pal: Pick<AnalysisPalette, 'gridLine' | 'borderHairline'>,
  xTicks: readonly number[],
  yTicks: readonly number[],
  mapX: (v: number) => number,
  mapY: (v: number) => number,
): void {
  ctx.strokeStyle = pal.gridLine;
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

  ctx.strokeStyle = pal.borderHairline;
  ctx.strokeRect(plot.x + 0.5, plot.y + 0.5, plot.w - 1, plot.h - 1);
}

export interface XAxisDrawOptions {
  useMathLabel?: boolean;
  formatTick?: (v: number) => string;
  tickFont?: string;
  labelFont?: string;
  tickOffsetY?: number;
  labelOffsetY?: number;
  tickBaseline?: CanvasTextBaseline;
  clipPad?: number;
}

/** Draw bottom X-axis tick labels and centered axis title. */
export function drawXAxisTicksAndLabel(
  ctx: CanvasRenderingContext2D,
  plot: PlotRect,
  pal: Pick<AnalysisPalette, 'textMuted' | 'textSecondary'>,
  xTicks: readonly number[],
  mapX: (v: number) => number,
  label: string,
  opts: XAxisDrawOptions = {},
): void {
  const {
    useMathLabel = true,
    formatTick = formatTickValue,
    tickFont = `500 11.5px ${UI_MONO}`,
    labelFont = `500 12px ${UI_SANS}`,
    tickOffsetY = 15,
    labelOffsetY = 32,
    tickBaseline = 'alphabetic',
    clipPad = 2,
  } = opts;

  ctx.textBaseline = tickBaseline;
  ctx.font = tickFont;
  ctx.fillStyle = pal.textMuted;
  ctx.textAlign = 'center';
  for (const xt of xTicks) {
    const gx = mapX(xt);
    if (gx < plot.x - clipPad || gx > plot.x + plot.w + clipPad) continue;
    ctx.fillText(formatTick(xt), gx, plot.y + plot.h + tickOffsetY);
  }

  ctx.font = labelFont;
  ctx.fillStyle = pal.textSecondary;
  const cx = plot.x + plot.w / 2;
  const cy = plot.y + plot.h + labelOffsetY;
  if (useMathLabel) {
    drawMathText(ctx, label, cx, cy, { align: 'center' });
  } else {
    ctx.fillText(label, cx, cy);
  }
}

export interface YAxisDrawOptions {
  side?: 'left' | 'right';
  useMathLabel?: boolean;
  formatTick?: (v: number) => string;
  tickFont?: string;
  tickColor?: string;
  labelFont?: string;
  labelColor?: string;
  labelSize?: number;
  labelWeight?: number;
  titleX?: number;
  tickOffsetX?: number;
  clipPad?: number;
  skipOutOfBounds?: boolean;
}

/** Draw left or right Y-axis tick labels and rotated Y-axis title. */
export function drawYAxisTicksAndLabel(
  ctx: CanvasRenderingContext2D,
  plot: PlotRect,
  card: PlotRect,
  pal: Pick<AnalysisPalette, 'textMuted' | 'textSecondary'>,
  yTicks: readonly number[],
  mapY: (v: number) => number,
  label: string,
  opts: YAxisDrawOptions = {},
): void {
  const side = opts.side ?? 'left';
  const isRight = side === 'right';
  const useMathLabel = opts.useMathLabel ?? true;
  const formatTick = opts.formatTick ?? formatTickValue;
  const tickFont = opts.tickFont ?? `500 11.5px ${UI_MONO}`;
  const tickColor = opts.tickColor ?? pal.textMuted;
  const labelFont = opts.labelFont ?? `500 12px ${UI_SANS}`;
  const labelColor = opts.labelColor ?? pal.textSecondary;
  const tickOffsetX = opts.tickOffsetX ?? 7;
  const clipPad = opts.clipPad ?? 2;
  const skipOutOfBounds = opts.skipOutOfBounds ?? true;

  ctx.font = tickFont;
  ctx.fillStyle = tickColor;
  ctx.textAlign = isRight ? 'left' : 'right';
  ctx.textBaseline = 'middle';
  const tickX = isRight ? plot.x + plot.w + tickOffsetX : plot.x - tickOffsetX;
  for (const yt of yTicks) {
    const gy = mapY(yt);
    if (skipOutOfBounds && (gy < plot.y - clipPad || gy > plot.y + plot.h + clipPad)) continue;
    ctx.fillText(formatTick(yt), tickX, gy);
  }

  const titleX = opts.titleX ?? (isRight ? card.x + card.w - 14 : card.x + 16);
  ctx.save();
  ctx.translate(titleX, plot.y + plot.h / 2);
  ctx.rotate(isRight ? Math.PI / 2 : -Math.PI / 2);
  ctx.font = labelFont;
  ctx.fillStyle = labelColor;
  ctx.textAlign = 'center';
  if (useMathLabel) {
    drawMathText(ctx, label, 0, 0, {
      align: 'center',
      baseline: 'middle',
      color: labelColor,
      ...(opts.labelSize !== undefined ? { size: opts.labelSize } : {}),
      ...(opts.labelWeight !== undefined ? { weight: opts.labelWeight } : {}),
    });
  } else {
    ctx.fillText(label, 0, 0);
  }
  ctx.restore();
}

export interface ColorbarLabelSpec {
  text: string;
  y: number;
  baseline?: CanvasTextBaseline;
}

export interface VerticalColorbarOptions {
  x: number;
  y: number;
  w: number;
  h: number;
  mode: 'gradient' | 'steps';
  steps: number;
  colorAt: (frac: number) => string;
  borderColor: string;
  borderWidth?: number;
  radius?: number;
  title?: {
    text: string;
    x: number;
    y: number;
    maxWidth?: number;
    font?: string;
    color: string;
    align?: CanvasTextAlign;
    baseline?: CanvasTextBaseline;
  };
  labels: readonly ColorbarLabelSpec[];
  labelFont?: string;
  labelColor: string;
  labelOffsetX?: number;
}

/** Draw a vertical gradient or discrete-step colorbar with optional title and tick labels. */
export function drawVerticalColorbar(
  ctx: CanvasRenderingContext2D,
  opts: VerticalColorbarOptions,
): void {
  const {
    x,
    y,
    w,
    h,
    mode,
    steps,
    colorAt,
    borderColor,
    borderWidth = 0.8,
    radius = 3,
    title,
    labels,
    labelFont = `500 11px ${UI_MONO}`,
    labelColor,
    labelOffsetX = 4,
  } = opts;

  if (title) {
    ctx.font = title.font ?? `600 10.5px ${UI_MONO}`;
    ctx.fillStyle = title.color;
    ctx.textAlign = title.align ?? 'left';
    ctx.textBaseline = title.baseline ?? 'top';
    if (title.maxWidth !== undefined) {
      ctx.fillText(title.text, title.x, title.y, title.maxWidth);
    } else {
      ctx.fillText(title.text, title.x, title.y);
    }
  }

  if (mode === 'gradient') {
    const grad = ctx.createLinearGradient(0, y + h, 0, y);
    const n = Math.max(1, steps);
    for (let i = 0; i <= n; i++) {
      const frac = i / n;
      grad.addColorStop(frac, colorAt(frac));
    }
    ctx.fillStyle = grad;
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = borderWidth;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fill();
    ctx.stroke();
  } else {
    const n = Math.max(2, steps);
    for (let s = 0; s < n; s++) {
      const t = 1 - s / (n - 1);
      const y0 = y + (s / n) * h;
      const segH = h / n + 0.8;
      ctx.fillStyle = colorAt(t);
      ctx.fillRect(x, y0, w, segH);
    }
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = borderWidth;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }

  ctx.font = labelFont;
  ctx.fillStyle = labelColor;
  ctx.textAlign = 'left';
  for (const lbl of labels) {
    ctx.textBaseline = lbl.baseline ?? 'middle';
    ctx.fillText(lbl.text, x + w + labelOffsetX, lbl.y);
  }
}

export interface DashedRefLineOptions {
  orientation: 'horizontal' | 'vertical';
  coord: number;
  plot: PlotRect;
  strokeStyle: string;
  lineWidth?: number;
  dash?: number[];
  label?: {
    text: string;
    x: number;
    y: number;
    align: CanvasTextAlign;
    baseline: CanvasTextBaseline;
    textColor: string;
    haloColor: string;
    haloWidth?: number;
    font?: string;
  };
}

/** Draw a horizontal or vertical dashed reference line with an optional halo-stroked text label. */
export function drawDashedRefLineWithLabel(
  ctx: CanvasRenderingContext2D,
  opts: DashedRefLineOptions,
): void {
  const {
    orientation,
    coord,
    plot,
    strokeStyle,
    lineWidth = 1.1,
    dash = [4, 3],
    label,
  } = opts;

  ctx.save();
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.setLineDash(dash);
  ctx.beginPath();
  if (orientation === 'horizontal') {
    ctx.moveTo(plot.x, coord);
    ctx.lineTo(plot.x + plot.w, coord);
  } else {
    ctx.moveTo(coord, plot.y);
    ctx.lineTo(coord, plot.y + plot.h);
  }
  ctx.stroke();
  ctx.setLineDash([]);

  if (label) {
    ctx.font = label.font ?? `600 10.5px ${UI_MONO}`;
    ctx.textAlign = label.align;
    ctx.textBaseline = label.baseline;
    ctx.lineJoin = 'round';
    ctx.lineWidth = label.haloWidth ?? 2.6;
    ctx.strokeStyle = label.haloColor;
    ctx.fillStyle = label.textColor;
    ctx.strokeText(label.text, label.x, label.y);
    ctx.fillText(label.text, label.x, label.y);
  }
  ctx.restore();
}

export interface CrosshairDotSpec {
  y: number;
  fill: string;
  radius?: number;
  outerRingColor?: string;
  outerRingRadius?: number;
}

export interface VerticalCrosshairOptions {
  x: number;
  plot: PlotRect;
  lineColor: string;
  cardBg: string;
  dots: readonly CrosshairDotSpec[];
}

/** Draw a synchronized vertical dashed hover crosshair with outlined curve readout dot(s). */
export function drawVerticalHoverCrosshair(
  ctx: CanvasRenderingContext2D,
  opts: VerticalCrosshairOptions,
): void {
  const { x, plot, lineColor, cardBg, dots } = opts;
  ctx.save();
  ctx.strokeStyle = lineColor;
  ctx.lineWidth = 1.25;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(x, plot.y);
  ctx.lineTo(x, plot.y + plot.h);
  ctx.stroke();
  ctx.setLineDash([]);

  for (const dot of dots) {
    if (dot.outerRingColor) {
      ctx.strokeStyle = dot.outerRingColor;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(x, dot.y, dot.outerRingRadius ?? 7.2, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = dot.fill;
    ctx.strokeStyle = cardBg;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(x, dot.y, dot.radius ?? 4.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

/** Draw a subtle bottom-left interactive hint inside a plot when uncluttered. */
export function drawPlotHint(
  ctx: CanvasRenderingContext2D,
  plot: PlotRect,
  pal: Pick<AnalysisPalette, 'textMuted'>,
  text: string,
  opts: { isExport?: boolean; minW?: number; minH?: number } = {},
): void {
  const { isExport = false, minW = 260, minH = 95 } = opts;
  if (isExport || plot.w < minW || plot.h < minH) return;
  ctx.font = `500 11.5px ${UI_SANS}`;
  ctx.fillStyle = pal.textMuted;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText(text, plot.x + 8, plot.y + plot.h - 6);
}

export interface TagPillOptions {
  text: string;
  anchorX: number;
  anchorY: number;
  plot: PlotRect;
  fillStyle: string;
  strokeStyle: string;
  textColor: string;
  font?: string;
  height?: number;
  radius?: number;
}

/** Draw an inline rounded tag pill clamped within a plot rectangle. */
export function drawTagPill(
  ctx: CanvasRenderingContext2D,
  opts: TagPillOptions,
): { x: number; y: number; w: number; h: number } {
  const {
    text,
    anchorX,
    anchorY,
    plot,
    fillStyle,
    strokeStyle,
    textColor,
    font = `600 11.5px ${UI_MONO}`,
    height = 19,
    radius = 4,
  } = opts;

  ctx.save();
  ctx.font = font;
  const tw = ctx.measureText(text).width + 10;
  const tx = anchorX + 11 + tw > plot.x + plot.w - 2 ? anchorX - tw - 10 : anchorX + 10;
  const ty = Math.max(plot.y + 4, Math.min(plot.y + plot.h - (height + 3), anchorY - height * 0.5));
  ctx.fillStyle = fillStyle;
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(tx, ty, tw, height, radius);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = textColor;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, tx + 5, ty + height * 0.5 + 0.5);
  ctx.restore();
  return { x: tx, y: ty, w: tw, h: height };
}
