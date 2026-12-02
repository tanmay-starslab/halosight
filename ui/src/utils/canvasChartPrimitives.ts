/**
 * Shared Canvas 2D chart chrome primitives:
 * - Light/dark theme palette reader matching HaloSight's WCAG AA tokens
 * - Plot background, frame/gridlines, linear tick generator, empty-state banner,
 *   and compact legend drawer.
 */

import { UI_SANS } from './typography';

export interface CanvasChartTheme {
  isLight: boolean;
  bg: string;
  surface: string;
  grid: string;
  axis: string;
  text: string;
  muted: string;
  accent: string;
}

export interface ChartRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ChartFrameOptions {
  xMin?: number;
  xMax?: number;
  yMin?: number;
  yMax?: number;
  dash?: number[];
  drawBorder?: boolean;
}

export interface ChartLegendItem {
  label: string;
  color: string;
  dashed?: boolean;
}

export type ChartLegendAnchor = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';

const DARK_CHART_THEME: CanvasChartTheme = {
  isLight: false,
  bg: '#090c14',
  surface: '#111622',
  grid: 'rgba(148, 163, 184, 0.16)',
  axis: 'rgba(203, 213, 225, 0.45)',
  text: '#e2e8f0',
  muted: '#94a3b8',
  accent: '#38bdf8',
};

const LIGHT_CHART_THEME: CanvasChartTheme = {
  isLight: true,
  bg: '#fafaf6',
  surface: '#f1f1eb',
  grid: 'rgba(17, 19, 24, 0.10)',
  axis: 'rgba(17, 19, 24, 0.42)',
  text: '#111318',
  muted: '#4b515e',
  accent: '#0369a1',
};

/**
 * Read the active HaloSight light/dark theme from `document.documentElement[data-theme]`
 * and return a WCAG AA-calibrated Canvas 2D chart palette.
 */
export function readCanvasChartTheme(explicitLight?: boolean): CanvasChartTheme {
  const isLight =
    explicitLight !== undefined
      ? explicitLight
      : typeof document !== 'undefined' &&
        document.documentElement?.getAttribute?.('data-theme') === 'light';
  return isLight ? { ...LIGHT_CHART_THEME } : { ...DARK_CHART_THEME };
}

/**
 * Fill the full logical canvas area with the theme background color.
 */
export function drawChartBackground(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  theme: CanvasChartTheme = readCanvasChartTheme(),
): void {
  ctx.fillStyle = theme.bg;
  ctx.fillRect(0, 0, w, h);
}

/**
 * Compute evenly spaced "nice" linear ticks spanning `[min, max]`.
 * Always returns finite, ascending values; falls back to `[min]` if degenerate.
 */
export function computeLinearTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  const n = Math.max(2, Math.floor(count));
  if (Math.abs(max - min) <= 1e-12) return [min];

  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  const rawStep = (hi - lo) / (n - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const residual = rawStep / mag;
  const niceNorm = residual <= 1.5 ? 1 : residual <= 3 ? 2 : residual <= 7 ? 5 : 10;
  const step = niceNorm * mag;

  const start = Math.ceil(lo / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let v = start; v <= hi + step * 1e-6; v += step) {
    const clean = Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(10));
    ticks.push(clean);
    if (ticks.length > 64) break;
  }
  return ticks.length >= 2 ? ticks : [lo, hi];
}

/**
 * Draw dashed gridlines for `xTicks` and `yTicks` plus the plot frame border.
 */
export function drawChartFrameAndGrid(
  ctx: CanvasRenderingContext2D,
  rect: ChartRect,
  xTicks: readonly number[],
  yTicks: readonly number[],
  theme: CanvasChartTheme = readCanvasChartTheme(),
  opts: ChartFrameOptions = {},
): void {
  const xMin = opts.xMin ?? (xTicks.length > 0 ? xTicks[0] : 0);
  const xMax = opts.xMax ?? (xTicks.length > 1 ? xTicks[xTicks.length - 1] : xMin + 1);
  const yMin = opts.yMin ?? (yTicks.length > 0 ? yTicks[0] : 0);
  const yMax = opts.yMax ?? (yTicks.length > 1 ? yTicks[yTicks.length - 1] : yMin + 1);
  const xSpan = Math.abs(xMax - xMin) > 1e-12 ? xMax - xMin : 1;
  const ySpan = Math.abs(yMax - yMin) > 1e-12 ? yMax - yMin : 1;

  ctx.save();
  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = 1;
  if (opts.dash && opts.dash.length > 0) {
    ctx.setLineDash(opts.dash);
  } else {
    ctx.setLineDash([3, 3]);
  }

  for (const xv of xTicks) {
    const frac = (xv - xMin) / xSpan;
    if (frac < -1e-6 || frac > 1 + 1e-6) continue;
    const px = rect.x + frac * rect.w;
    ctx.beginPath();
    ctx.moveTo(px, rect.y);
    ctx.lineTo(px, rect.y + rect.h);
    ctx.stroke();
  }

  for (const yv of yTicks) {
    const frac = (yv - yMin) / ySpan;
    if (frac < -1e-6 || frac > 1 + 1e-6) continue;
    const py = rect.y + rect.h - frac * rect.h;
    ctx.beginPath();
    ctx.moveTo(rect.x, py);
    ctx.lineTo(rect.x + rect.w, py);
    ctx.stroke();
  }

  ctx.setLineDash([]);
  if (opts.drawBorder !== false) {
    ctx.strokeStyle = theme.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
  }
  ctx.restore();
}

/**
 * Render a centered empty/loading state message on a cleared chart canvas.
 */
export function drawChartEmptyState(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  message: string,
  theme: CanvasChartTheme = readCanvasChartTheme(),
): void {
  drawChartBackground(ctx, w, h, theme);
  ctx.save();
  ctx.fillStyle = theme.muted;
  ctx.font = `12px ${UI_SANS}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(message, w * 0.5, h * 0.5);
  ctx.restore();
}

/**
 * Draw a compact series legend anchored inside a plot rectangle.
 */
export function drawChartLegend(
  ctx: CanvasRenderingContext2D,
  items: readonly ChartLegendItem[],
  rect: ChartRect,
  anchor: ChartLegendAnchor = 'top-right',
  theme: CanvasChartTheme = readCanvasChartTheme(),
): void {
  if (items.length === 0) return;
  ctx.save();
  ctx.font = `11px ${UI_SANS}`;
  const rowH = 16;
  const padX = 8;
  const padY = 6;
  const swatchW = 14;
  const gap = 6;

  let maxLabelW = 0;
  for (const item of items) {
    const m = typeof ctx.measureText === 'function' ? ctx.measureText(item.label).width : item.label.length * 6.5;
    if (m > maxLabelW) maxLabelW = m;
  }

  const boxW = padX * 2 + swatchW + gap + maxLabelW;
  const boxH = padY * 2 + items.length * rowH;
  const margin = 8;
  const bx = anchor.endsWith('right') ? rect.x + rect.w - boxW - margin : rect.x + margin;
  const by = anchor.startsWith('bottom') ? rect.y + rect.h - boxH - margin : rect.y + margin;

  ctx.fillStyle = theme.surface;
  ctx.globalAlpha = 0.9;
  ctx.fillRect(bx, by, boxW, boxH);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = 1;
  ctx.strokeRect(bx, by, boxW, boxH);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  items.forEach((item, idx) => {
    const cy = by + padY + idx * rowH + rowH * 0.5;
    ctx.strokeStyle = item.color;
    ctx.lineWidth = 2;
    ctx.setLineDash(item.dashed ? [4, 2] : []);
    ctx.beginPath();
    ctx.moveTo(bx + padX, cy);
    ctx.lineTo(bx + padX + swatchW, cy);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = theme.text;
    ctx.fillText(item.label, bx + padX + swatchW + gap, cy);
  });
  ctx.restore();
}
