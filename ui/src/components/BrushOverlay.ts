import {
  selectionStore,
  SUBSET_OP_SYMBOLS,
  type BrushTool,
  type CombineMode,
  type Highlight3dMode,
  type SelectionField,
  type SelectionState,
  type SelectionSubset,
} from '../state/selection';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';

const DEFAULT_SUBSET_SWATCH_COLOR = '#38bdf8';
const SAFE_CSS_COLOR_RE =
  /^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|(?:rgb|hsl)a?\(\s*\d{1,3}%?(?:\s*,\s*\d{1,3}%?){2}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))$/;

/** Strict CSS color allowlist for subset swatch inline style interpolation. */
export function sanitizeCssColor(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_SUBSET_SWATCH_COLOR;
  const trimmed = raw.trim();
  return SAFE_CSS_COLOR_RE.test(trimmed) ? trimmed : DEFAULT_SUBSET_SWATCH_COLOR;
}

const BRUSH_STYLE_ID = 'cgs-linked-brush-styles';

export function ensureBrushStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(BRUSH_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = BRUSH_STYLE_ID;
  style.textContent = `
    .cgs-brush-svg {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      z-index: 8;
      pointer-events: none;
      overflow: visible;
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
    }
    .cgs-brush-svg.is-interactive {
      pointer-events: all;
      cursor: crosshair;
    }
    .cgs-brush-live-badge {
      position: absolute;
      z-index: 9;
      pointer-events: none;
      padding: 2px 7px;
      border-radius: 5px;
      font-size: 10.5px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      background: rgba(14, 15, 20, 0.90);
      color: #f4f5f7;
      border: 1px solid rgba(56, 189, 248, 0.55);
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.38);
    }
    [data-theme="light"] .cgs-brush-live-badge {
      background: rgba(252, 252, 249, 0.96);
      color: #111318;
      border-color: rgba(2, 132, 199, 0.55);
      box-shadow: 0 4px 12px rgba(17, 19, 24, 0.14);
    }

    /* Compact GlueViz Subset Pill Tray */
    .cgs-subset-tray {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 4px 10px 5px;
      border-bottom: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      font-family: var(--font-sans);
      font-size: 11px;
      min-width: 0;
      flex-shrink: 0;
    }
    .cgs-subset-tray[hidden] {
      display: none !important;
    }
    .cgs-subset-tray-controls {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 4px 6px;
      min-width: 0;
    }
    .cgs-subset-tray-group {
      display: inline-flex;
      align-items: center;
      flex-wrap: nowrap;
      gap: 4px;
      min-width: 0;
    }
    .cgs-subset-seg {
      display: inline-flex;
      align-items: center;
      gap: 1px;
      height: 30px;
      padding: 2px;
      border-radius: 6px;
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      flex-shrink: 0;
    }
    .cgs-subset-seg-btn {
      height: 24px;
      min-width: 24px;
      padding: 0 6px;
      border-radius: 4px;
      font-size: 10.5px;
      font-weight: 500;
      color: var(--text-secondary);
      white-space: nowrap;
      display: inline-flex;
      align-items: center;
      gap: 3px;
      line-height: 1;
    }
    .cgs-subset-seg-btn:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
    }
    .cgs-subset-seg-btn.active {
      background: var(--accent-soft);
      color: var(--accent-text);
      font-weight: 600;
      box-shadow: inset 0 0 0 1px var(--accent-border);
    }
    .cgs-subset-mini-btn {
      height: 24px;
      padding: 0 7px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface-2);
      color: var(--text-secondary);
      font-size: 10.5px;
      font-weight: 500;
      white-space: nowrap;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .cgs-subset-mini-btn:hover:not(:disabled) {
      color: var(--text-primary);
      border-color: var(--border-strong);
      background: var(--bg-hover);
    }
    .cgs-subset-mini-btn:disabled {
      opacity: 0.45;
      cursor: default;
    }
    .cgs-subset-chips-row {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 4px 5px;
      min-width: 0;
    }
    .cgs-subset-chips-row[hidden] {
      display: none !important;
    }
    .cgs-subset-chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      min-height: 24px;
      height: 24px;
      padding: 0 4px 0 7px;
      border-radius: 999px;
      border: 1px solid var(--border-strong);
      background: var(--bg-surface-2);
      color: var(--text-primary);
      font-size: 10.5px;
      font-variant-numeric: tabular-nums;
      max-width: 100%;
    }
    .cgs-subset-chip.is-disabled {
      opacity: 0.48;
    }
    .cgs-subset-chip-swatch {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .cgs-subset-chip-op {
      display: inline-flex;
      align-items: center;
      min-height: 24px;
      font-size: 10.5px;
      font-weight: 700;
      color: var(--text-secondary);
      padding: 0 3px;
      border-radius: 4px;
      cursor: pointer;
    }
    .cgs-subset-chip-op:hover {
      background: var(--bg-hover);
      color: var(--text-primary);
    }
    .cgs-subset-chip-name {
      display: inline-flex;
      align-items: center;
      min-height: 24px;
      font-weight: 600;
      color: var(--text-primary);
      cursor: pointer;
      white-space: nowrap;
    }
    .cgs-subset-chip-kpi {
      color: var(--text-secondary);
      font-size: 10px;
      white-space: nowrap;
    }
    .cgs-subset-chip-del {
      width: 24px;
      height: 24px;
      min-width: 24px;
      min-height: 24px;
      border-radius: 50%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--text-muted);
      font-size: 11px;
      font-weight: 700;
      line-height: 1;
    }
    .cgs-subset-chip-del:hover {
      background: var(--bg-active);
      color: var(--text-primary);
    }
    .cgs-subset-combined-kpi {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 22px;
      padding: 0 8px;
      border-radius: 6px;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
      font-size: 10.5px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .cgs-subset-label-tag {
      color: var(--text-muted);
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      white-space: nowrap;
      flex-shrink: 0;
    }
  `;
  document.head.appendChild(style);
}

export interface BrushPlotGeometry {
  rect: { x: number; y: number; w: number; h: number };
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export interface BrushOverlayOptions {
  hostEl: HTMLElement;
  xField: SelectionField | string;
  yField: SelectionField | string;
  xLabel?: string;
  yLabel?: string;
  getGeometry: () => BrushPlotGeometry | null;
  getTool?: () => BrushTool;
  getPersistedSubsets?: () => SelectionSubset[];
  onCommitBox: (xMin: number, xMax: number, yMin: number, yMax: number) => void;
  onCommitLasso: (vertices: Array<[number, number]>) => void;
  onLiveDrag?: (active: boolean) => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function hexToRgba(hex: string, alpha: number): string {
  const safeAlpha = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 0.15;
  const safe = sanitizeCssColor(hex);
  const clean = safe.replace('#', '');
  if (clean.length === 3 || clean.length === 4) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
    }
  }
  if (clean.length === 6 || clean.length === 8) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
    }
  }
  return `rgba(56, 189, 248, ${safeAlpha})`;
}

function hasValidPlotRect(g: BrushPlotGeometry | null | undefined): g is BrushPlotGeometry {
  if (!g || !g.rect) return false;
  const { x, y, w, h } = g.rect;
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    Number.isFinite(w) &&
    Number.isFinite(h) &&
    w > 0 &&
    h > 0
  );
}

function hasValidDataBounds(g: BrushPlotGeometry): boolean {
  if (
    !Number.isFinite(g.xMin) ||
    !Number.isFinite(g.xMax) ||
    !Number.isFinite(g.yMin) ||
    !Number.isFinite(g.yMax)
  ) {
    return false;
  }
  const xSpan = g.xMax - g.xMin;
  const ySpan = g.yMax - g.yMin;
  return (
    Number.isFinite(xSpan) &&
    Number.isFinite(ySpan) &&
    Math.abs(xSpan) >= 1e-12 &&
    Math.abs(ySpan) >= 1e-12
  );
}

/**
 * Interactive SVG Box & Freehand Lasso Brush Overlay mounted over any 2D plot canvas.
 * Transparent (`pointer-events: none`) in Pointer mode so normal hover/click is untouched.
 */
export class BrushOverlay {
  readonly svg: SVGSVGElement;
  private readonly persistedGroup: SVGGElement;
  private readonly draftGroup: SVGGElement;
  private readonly liveBadge: HTMLDivElement;
  private readonly opts: BrushOverlayOptions;

  private dragging = false;
  private disposed = false;
  private dragTool: BrushTool | null = null;
  private activePointerId: number | null = null;
  private startPx: [number, number] | null = null;
  private curPx: [number, number] | null = null;
  private lassoPx: Array<[number, number]> = [];
  private unsub: (() => void) | null = null;
  private abortActiveDrag: (() => void) | null = null;
  private pointerDownHandler: ((e: PointerEvent) => void) | null = null;

  constructor(opts: BrushOverlayOptions) {
    ensureBrushStyles();
    this.opts = opts;

    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const cs = window.getComputedStyle(opts.hostEl);
      if (!opts.hostEl.style.position && (!cs.position || cs.position === 'static')) {
        opts.hostEl.style.position = 'relative';
      }
    }

    this.svg = svgEl('svg', { class: 'cgs-brush-svg', 'aria-hidden': 'true' });
    const hitRect = svgEl('rect', {
      x: 0,
      y: 0,
      width: '100%',
      height: '100%',
      fill: 'transparent',
      'data-brush-hit': '',
    });
    this.persistedGroup = svgEl('g', { 'data-brush-persisted': '' });
    this.draftGroup = svgEl('g', { 'data-brush-draft': '' });
    this.svg.appendChild(hitRect);
    this.svg.appendChild(this.persistedGroup);
    this.svg.appendChild(this.draftGroup);

    this.liveBadge = document.createElement('div');
    this.liveBadge.className = 'cgs-brush-live-badge mono';
    this.liveBadge.hidden = true;

    opts.hostEl.appendChild(this.svg);
    opts.hostEl.appendChild(this.liveBadge);

    this.bindPointerEvents();
    this.syncInteractivity();
    this.unsub = selectionStore.subscribe(() => {
      if (this.disposed) return;
      this.syncInteractivity();
      this.redrawPersisted();
    });
  }

  private currentTool(): BrushTool {
    return this.opts.getTool ? this.opts.getTool() : selectionStore.get().activeTool;
  }

  syncInteractivity(): void {
    if (this.disposed) return;
    const tool = this.currentTool();
    if (this.dragging && this.dragTool !== null && tool !== this.dragTool) {
      this.abortActiveDrag?.();
    }
    const interactive = tool === 'box' || tool === 'lasso';
    this.svg.classList.toggle('is-interactive', interactive);
    this.svg.dataset.brushTool = tool;
  }

  private screenToData(
    sx: number,
    sy: number,
    g: BrushPlotGeometry,
  ): [number, number] | null {
    if (!hasValidPlotRect(g) || !hasValidDataBounds(g)) return null;
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) return null;
    const cx = Math.max(g.rect.x, Math.min(g.rect.x + g.rect.w, sx));
    const cy = Math.max(g.rect.y, Math.min(g.rect.y + g.rect.h, sy));
    const xVal = g.xMin + ((cx - g.rect.x) / g.rect.w) * (g.xMax - g.xMin);
    const yVal = g.yMin + (1 - (cy - g.rect.y) / g.rect.h) * (g.yMax - g.yMin);
    if (!Number.isFinite(xVal) || !Number.isFinite(yVal)) return null;
    return [xVal, yVal];
  }

  private dataToScreen(
    xv: number,
    yv: number,
    g: BrushPlotGeometry,
  ): [number, number] | null {
    if (!hasValidPlotRect(g) || !hasValidDataBounds(g)) return null;
    if (!Number.isFinite(xv) || !Number.isFinite(yv)) return null;
    const sx = g.rect.x + ((xv - g.xMin) / (g.xMax - g.xMin)) * g.rect.w;
    const sy = g.rect.y + (1 - (yv - g.yMin) / (g.yMax - g.yMin)) * g.rect.h;
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) return null;
    return [sx, sy];
  }

  redrawPersisted(): void {
    while (this.persistedGroup.firstChild) {
      this.persistedGroup.removeChild(this.persistedGroup.firstChild);
    }
    if (this.disposed) return;
    const g = this.opts.getGeometry();
    if (!hasValidPlotRect(g) || g.rect.w <= 8 || g.rect.h <= 8 || !hasValidDataBounds(g)) return;

    const subsets = this.opts.getPersistedSubsets
      ? this.opts.getPersistedSubsets()
      : selectionStore.get().subsets;
    if (!Array.isArray(subsets)) return;

    for (const sub of subsets) {
      if (!sub || !sub.enabled || !Array.isArray(sub.predicates)) continue;
      const safeStroke = sanitizeCssColor(sub.color);
      for (const pred of sub.predicates) {
        if (!pred || typeof pred !== 'object') continue;
        if (
          pred.kind === 'box2d' &&
          pred.x_field === this.opts.xField &&
          pred.y_field === this.opts.yField
        ) {
          if (
            !Number.isFinite(pred.x_min) ||
            !Number.isFinite(pred.x_max) ||
            !Number.isFinite(pred.y_min) ||
            !Number.isFinite(pred.y_max) ||
            pred.x_min === pred.x_max ||
            pred.y_min === pred.y_max
          ) {
            continue;
          }
          const p0 = this.dataToScreen(pred.x_min, pred.y_max, g);
          const p1 = this.dataToScreen(pred.x_max, pred.y_min, g);
          if (!p0 || !p1) continue;
          const [x0, y0] = p0;
          const [x1, y1] = p1;
          const rx = Math.max(g.rect.x, Math.min(x0, x1));
          const ry = Math.max(g.rect.y, Math.min(y0, y1));
          const rx2 = Math.min(g.rect.x + g.rect.w, Math.max(x0, x1));
          const ry2 = Math.min(g.rect.y + g.rect.h, Math.max(y0, y1));
          if (rx2 - rx < 2 || ry2 - ry < 2) continue;

          const rectEl = svgEl('rect', {
            x: rx.toFixed(1),
            y: ry.toFixed(1),
            width: (rx2 - rx).toFixed(1),
            height: (ry2 - ry).toFixed(1),
            rx: 2,
            fill: hexToRgba(safeStroke, 0.13),
            stroke: safeStroke,
            'stroke-width': 1.6,
            'stroke-dasharray': sub.combine_op === 'subtract' ? '3 3' : '5 3',
          });
          this.persistedGroup.appendChild(rectEl);
        } else if (
          pred.kind === 'polygon2d' &&
          pred.x_field === this.opts.xField &&
          pred.y_field === this.opts.yField &&
          Array.isArray(pred.vertices) &&
          pred.vertices.length >= 3
        ) {
          const validPts: string[] = [];
          for (const v of pred.vertices) {
            if (!Array.isArray(v) || v.length < 2) continue;
            const scr = this.dataToScreen(v[0], v[1], g);
            if (!scr) continue;
            const clx = Math.max(g.rect.x, Math.min(g.rect.x + g.rect.w, scr[0]));
            const cly = Math.max(g.rect.y, Math.min(g.rect.y + g.rect.h, scr[1]));
            validPts.push(`${clx.toFixed(1)},${cly.toFixed(1)}`);
          }
          if (validPts.length < 3) continue;
          const polyEl = svgEl('polygon', {
            points: validPts.join(' '),
            fill: hexToRgba(safeStroke, 0.14),
            stroke: safeStroke,
            'stroke-width': 1.6,
            'stroke-linejoin': 'round',
            'stroke-dasharray': sub.combine_op === 'subtract' ? '3 3' : '5 3',
          });
          this.persistedGroup.appendChild(polyEl);
        }
      }
    }
  }

  private clearDraft(): void {
    while (this.draftGroup.firstChild) {
      this.draftGroup.removeChild(this.draftGroup.firstChild);
    }
    this.liveBadge.hidden = true;
  }

  private renderDraft(g: BrushPlotGeometry, tool: BrushTool): void {
    while (this.draftGroup.firstChild) {
      this.draftGroup.removeChild(this.draftGroup.firstChild);
    }
    if (!hasValidPlotRect(g)) {
      this.liveBadge.hidden = true;
      return;
    }
    const accent = '#38bdf8';

    if (tool === 'box' && this.startPx && this.curPx) {
      const x0 = Math.max(g.rect.x, Math.min(g.rect.x + g.rect.w, Math.min(this.startPx[0], this.curPx[0])));
      const x1 = Math.max(g.rect.x, Math.min(g.rect.x + g.rect.w, Math.max(this.startPx[0], this.curPx[0])));
      const y0 = Math.max(g.rect.y, Math.min(g.rect.y + g.rect.h, Math.min(this.startPx[1], this.curPx[1])));
      const y1 = Math.max(g.rect.y, Math.min(g.rect.y + g.rect.h, Math.max(this.startPx[1], this.curPx[1])));
      const rEl = svgEl('rect', {
        x: x0.toFixed(1),
        y: y0.toFixed(1),
        width: Math.max(1, x1 - x0).toFixed(1),
        height: Math.max(1, y1 - y0).toFixed(1),
        rx: 2,
        fill: hexToRgba(accent, 0.18),
        stroke: accent,
        'stroke-width': 1.8,
        'stroke-dasharray': '5 3',
      });
      this.draftGroup.appendChild(rEl);

      const d0 = this.screenToData(x0, y0, g);
      const d1 = this.screenToData(x1, y1, g);
      if (d0 && d1) {
        const dxLo = Math.min(d0[0], d1[0]);
        const dxHi = Math.max(d0[0], d1[0]);
        const dyLo = Math.min(d0[1], d1[1]);
        const dyHi = Math.max(d0[1], d1[1]);
        const xLbl = this.opts.xLabel ?? String(this.opts.xField);
        const yLbl = this.opts.yLabel ?? String(this.opts.yField);
        this.liveBadge.textContent = `${xLbl} [${dxLo.toFixed(2)}, ${dxHi.toFixed(2)}]  ${yLbl} [${dyLo.toFixed(2)}, ${dyHi.toFixed(2)}]`;
        const left = Math.max(8, Math.min(g.rect.x + g.rect.w - 220, x0 + 6));
        const top = Math.max(4, y0 - 24);
        this.liveBadge.style.left = `${Number.isFinite(left) ? left : 8}px`;
        this.liveBadge.style.top = `${Number.isFinite(top) ? top : 4}px`;
        this.liveBadge.hidden = false;
      } else {
        this.liveBadge.hidden = true;
      }
    } else if (tool === 'lasso' && this.lassoPx.length >= 2) {
      const pts = this.lassoPx
        .map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`)
        .join(' ');
      const poly = svgEl('polygon', {
        points: pts,
        fill: hexToRgba(accent, 0.16),
        stroke: accent,
        'stroke-width': 1.8,
        'stroke-linejoin': 'round',
        'stroke-dasharray': '4 3',
      });
      this.draftGroup.appendChild(poly);
      const last = this.lassoPx[this.lassoPx.length - 1];
      this.liveBadge.textContent = `Lasso ${this.lassoPx.length} pts (release to commit)`;
      const left = Math.max(8, Math.min(g.rect.x + g.rect.w - 190, last[0] + 10));
      const top = Math.max(4, last[1] - 24);
      this.liveBadge.style.left = `${Number.isFinite(left) ? left : 8}px`;
      this.liveBadge.style.top = `${Number.isFinite(top) ? top : 4}px`;
      this.liveBadge.hidden = false;
    } else {
      this.liveBadge.hidden = true;
    }
  }

  private bindPointerEvents(): void {
    const getRelPos = (e: PointerEvent): [number, number] | null => {
      if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return null;
      const rect = this.svg.getBoundingClientRect();
      if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top)) return null;
      const rx = e.clientX - rect.left;
      const ry = e.clientY - rect.top;
      if (!Number.isFinite(rx) || !Number.isFinite(ry)) return null;
      return [rx, ry];
    };

    const removeWindowDragListeners = () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('blur', onBlur);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };

    const onBlur = () => {
      this.abortActiveDrag?.();
    };

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        this.abortActiveDrag?.();
      }
    };

    const onMove = (e: PointerEvent) => {
      if (!this.dragging) return;
      if (this.disposed || !this.svg.isConnected || !this.opts.hostEl.isConnected) {
        this.abortActiveDrag?.();
        return;
      }
      if (this.activePointerId !== null && e.pointerId !== this.activePointerId) return;
      const tool = this.currentTool();
      if (this.dragTool !== null && tool !== this.dragTool) {
        this.abortActiveDrag?.();
        return;
      }
      const g = this.opts.getGeometry();
      if (!hasValidPlotRect(g)) {
        this.clearDraft();
        return;
      }
      const pos = getRelPos(e);
      if (!pos) return;
      const [px, py] = pos;
      const cx = Math.max(g.rect.x, Math.min(g.rect.x + g.rect.w, px));
      const cy = Math.max(g.rect.y, Math.min(g.rect.y + g.rect.h, py));
      this.curPx = [cx, cy];
      if (tool === 'lasso') {
        const last = this.lassoPx[this.lassoPx.length - 1];
        if (!last || Math.hypot(cx - last[0], cy - last[1]) >= 4) {
          this.lassoPx.push([cx, cy]);
        }
      }
      this.renderDraft(g, tool);
    };

    const finishDrag = (e: PointerEvent, commit: boolean) => {
      if (!this.dragging) return;
      if (this.activePointerId !== null && e.pointerId !== this.activePointerId) return;
      const tool = this.dragTool ?? this.currentTool();
      const toolMatches = tool === this.currentTool();
      const mounted = !this.disposed && this.svg.isConnected && this.opts.hostEl.isConnected;
      this.dragging = false;
      this.dragTool = null;
      this.activePointerId = null;
      removeWindowDragListeners();
      const g = this.opts.getGeometry();
      const start = this.startPx;
      const end = this.curPx;
      const lasso = this.lassoPx;
      this.startPx = null;
      this.curPx = null;
      this.lassoPx = [];
      this.clearDraft();
      this.opts.onLiveDrag?.(false);

      if (!commit || !mounted || !toolMatches || !hasValidPlotRect(g) || !hasValidDataBounds(g)) {
        return;
      }

      if (tool === 'box' && start && end) {
        const dxPx = Math.abs(end[0] - start[0]);
        const dyPx = Math.abs(end[1] - start[1]);
        if (dxPx >= 6 && dyPx >= 6) {
          const pA = this.screenToData(start[0], start[1], g);
          const pB = this.screenToData(end[0], end[1], g);
          if (!pA || !pB) return;
          const xMin = Math.min(pA[0], pB[0]);
          const xMax = Math.max(pA[0], pB[0]);
          const yMin = Math.min(pA[1], pB[1]);
          const yMax = Math.max(pA[1], pB[1]);
          if (
            Number.isFinite(xMin) &&
            Number.isFinite(xMax) &&
            Number.isFinite(yMin) &&
            Number.isFinite(yMax) &&
            xMax > xMin &&
            yMax > yMin
          ) {
            uisfx.play('select');
            this.opts.onCommitBox(xMin, xMax, yMin, yMax);
          }
        }
      } else if (tool === 'lasso' && lasso.length >= 3) {
        const verts: Array<[number, number]> = [];
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const [lx, ly] of lasso) {
          const pt = this.screenToData(lx, ly, g);
          if (!pt) continue;
          verts.push(pt);
          if (pt[0] < minX) minX = pt[0];
          if (pt[0] > maxX) maxX = pt[0];
          if (pt[1] < minY) minY = pt[1];
          if (pt[1] > maxY) maxY = pt[1];
        }
        if (verts.length >= 3 && maxX > minX && maxY > minY) {
          uisfx.play('select');
          this.opts.onCommitLasso(verts);
        }
      }
    };

    const onUp = (e: PointerEvent) => finishDrag(e, true);
    const onCancel = (e: PointerEvent) => finishDrag(e, false);

    this.abortActiveDrag = () => {
      removeWindowDragListeners();
      if (!this.dragging) return;
      this.dragging = false;
      this.dragTool = null;
      this.activePointerId = null;
      this.startPx = null;
      this.curPx = null;
      this.lassoPx = [];
      this.clearDraft();
      this.opts.onLiveDrag?.(false);
    };

    this.pointerDownHandler = (e: PointerEvent) => {
      if (this.disposed || e.button !== 0) return;
      const tool = this.currentTool();
      if (tool !== 'box' && tool !== 'lasso') return;
      const g = this.opts.getGeometry();
      if (!hasValidPlotRect(g)) return;
      const pos = getRelPos(e);
      if (!pos) return;
      const [px, py] = pos;
      if (
        px < g.rect.x - 4 ||
        px > g.rect.x + g.rect.w + 4 ||
        py < g.rect.y - 4 ||
        py > g.rect.y + g.rect.h + 4
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (this.dragging) {
        this.abortActiveDrag?.();
      }
      this.dragging = true;
      this.dragTool = tool;
      this.activePointerId = e.pointerId;
      if (typeof window !== 'undefined') {
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
        window.addEventListener('blur', onBlur);
      }
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibilityChange);
      }
      const cx = Math.max(g.rect.x, Math.min(g.rect.x + g.rect.w, px));
      const cy = Math.max(g.rect.y, Math.min(g.rect.y + g.rect.h, py));
      this.startPx = [cx, cy];
      this.curPx = [cx, cy];
      this.lassoPx = [[cx, cy]];
      this.opts.onLiveDrag?.(true);
      this.renderDraft(g, tool);
    };
    this.svg.addEventListener('pointerdown', this.pointerDownHandler);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abortActiveDrag?.();
    this.abortActiveDrag = null;
    if (this.pointerDownHandler) {
      this.svg.removeEventListener('pointerdown', this.pointerDownHandler);
      this.pointerDownHandler = null;
    }
    this.unsub?.();
    this.unsub = null;
    this.svg.remove();
    this.liveBadge.remove();
  }
}

export interface SubsetPillTrayOptions {
  onExportCsv?: () => void;
  onStateChange?: (st: SelectionState) => void;
}

function fmtPct(frac: number): string {
  const pct = frac * 100;
  if (!Number.isFinite(pct) || pct <= 0) return '0.0%';
  if (pct < 0.1) return '<0.1%';
  if (pct >= 10) return `${pct.toFixed(1)}%`;
  return `${pct.toFixed(2)}%`;
}

/**
 * Compact GlueViz Linked Subset Pill Tray mounted right under the Phase Diagram toolbar.
 * Provides Pointer / Box / Lasso tool switcher, Boolean algebra (New / ∪ / ∩ / − / ¬),
 * 3D viewport mode (Dim Rest / Isolate / Off), color-coded subset chips with live f_M / f_V,
 * and one-click CSV export & Esc clear.
 */
export class SubsetPillTray {
  readonly el: HTMLElement;
  private readonly chipsRowEl: HTMLElement;
  private readonly clearBtn: HTMLButtonElement;
  private readonly exportBtn: HTMLButtonElement;
  private readonly opts: SubsetPillTrayOptions;
  private unsub: (() => void) | null = null;
  private disposed = false;

  constructor(opts: SubsetPillTrayOptions = {}) {
    ensureBrushStyles();
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'cgs-subset-tray';
    this.el.setAttribute('data-slot', 'subset-pill-tray');
    this.el.setAttribute('role', 'region');
    this.el.setAttribute('aria-label', 'Linked phase-space brush and subset controls');

    this.el.innerHTML = `
      <div class="cgs-subset-tray-controls">
        <div class="cgs-subset-tray-group">
          <span class="cgs-subset-label-tag">Brush</span>
          <div class="cgs-subset-seg" role="group" aria-label="Brush selection tool">
            <button type="button" class="cgs-subset-seg-btn active" data-brush-tool="pointer" aria-pressed="true" data-tooltip="Pointer mode (hover and click sightlines)">Pointer</button>
            <button type="button" class="cgs-subset-seg-btn" data-brush-tool="box" aria-pressed="false" data-tooltip="Drag rectangular Box brush on Phase or Radial plot">Box</button>
            <button type="button" class="cgs-subset-seg-btn" data-brush-tool="lasso" aria-pressed="false" data-tooltip="Draw freehand Polygon Lasso on Phase or Radial plot">Lasso</button>
          </div>
          <div class="cgs-subset-seg" role="group" aria-label="Subset boolean combine operator">
            <button type="button" class="cgs-subset-seg-btn active" data-combine-mode="new" aria-pressed="true" data-tooltip="Replace with new subset">New</button>
            <button type="button" class="cgs-subset-seg-btn" data-combine-mode="union" aria-pressed="false" aria-label="Union with active subsets" data-tooltip="Union with active subsets (A ∪ B)">∪</button>
            <button type="button" class="cgs-subset-seg-btn" data-combine-mode="intersect" aria-pressed="false" aria-label="Intersect with active subsets" data-tooltip="Intersect with active subsets (A ∩ B)">∩</button>
            <button type="button" class="cgs-subset-seg-btn" data-combine-mode="subtract" aria-pressed="false" aria-label="Subtract from active subsets" data-tooltip="Subtract from active subsets (A − B)">−</button>
            <button type="button" class="cgs-subset-seg-btn" data-combine-mode="invert" aria-pressed="false" aria-label="Invert active selection" data-tooltip="Invert active selection (¬S)">¬</button>
          </div>
        </div>
        <div class="cgs-subset-tray-group">
          <div class="cgs-subset-seg" role="group" aria-label="3D viewport linked highlight mode">
            <button type="button" class="cgs-subset-seg-btn active" data-3d-mode="dim" aria-pressed="true" data-tooltip="Highlight brushed gas cells in 3D and dim unselected gas">3D Dim</button>
            <button type="button" class="cgs-subset-seg-btn" data-3d-mode="isolate" aria-pressed="false" data-tooltip="Isolate brushed gas cells in 3D viewport">Isolate</button>
            <button type="button" class="cgs-subset-seg-btn" data-3d-mode="off" aria-pressed="false" data-tooltip="Disable 3D subset overlay">Off</button>
          </div>
          <button type="button" class="cgs-subset-mini-btn" data-subset-export disabled data-tooltip="Export brushed subset cells as CSV">Export CSV</button>
          <button type="button" class="cgs-subset-mini-btn" data-subset-clear disabled data-tooltip="Clear all brushed subsets (Esc)">Clear</button>
        </div>
      </div>
      <div class="cgs-subset-chips-row" data-slot="subset-chips-row" hidden></div>
    `;

    this.chipsRowEl = this.el.querySelector('[data-slot="subset-chips-row"]')!;
    this.clearBtn = this.el.querySelector('[data-subset-clear]')!;
    this.exportBtn = this.el.querySelector('[data-subset-export]')!;

    this.bindEvents();
    this.sync(selectionStore.get());
    this.unsub = selectionStore.subscribe((st) => {
      if (this.disposed) return;
      this.sync(st);
      this.opts.onStateChange?.(st);
    });
  }

  private bindEvents(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-brush-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tool = btn.dataset.brushTool as BrushTool;
        uisfx.play('select');
        selectionStore.setTool(tool);
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-combine-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.combineMode as CombineMode;
        uisfx.play('select');
        if (mode === 'invert' && selectionStore.hasActiveSubsets()) {
          selectionStore.invertCurrentSelection();
        } else {
          selectionStore.setCombineMode(mode);
        }
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-3d-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset['3dMode'] as Highlight3dMode;
        uisfx.play('select');
        selectionStore.setHighlight3dMode(mode);
      });
    });

    this.clearBtn.addEventListener('click', () => {
      uisfx.play('click');
      selectionStore.clearAll();
    });

    this.exportBtn.addEventListener('click', () => {
      uisfx.play('click');
      if (this.opts.onExportCsv) {
        this.opts.onExportCsv();
      } else {
        void selectionStore.exportSubset('csv');
      }
    });
  }

  private sync(st: SelectionState): void {
    if (!st || !Array.isArray(st.subsets)) return;
    this.el.querySelectorAll<HTMLButtonElement>('[data-brush-tool]').forEach((btn) => {
      const act = btn.dataset.brushTool === st.activeTool;
      btn.classList.toggle('active', act);
      btn.setAttribute('aria-pressed', String(act));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-combine-mode]').forEach((btn) => {
      const act = btn.dataset.combineMode === st.combineMode;
      btn.classList.toggle('active', act);
      btn.setAttribute('aria-pressed', String(act));
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-3d-mode]').forEach((btn) => {
      const act = btn.dataset['3dMode'] === st.highlight3dMode;
      btn.classList.toggle('active', act);
      btn.setAttribute('aria-pressed', String(act));
    });

    const validSubsets = st.subsets.filter((sub): sub is SelectionSubset =>
      Boolean(sub && typeof sub.id === 'string'),
    );
    const hasAny = validSubsets.length > 0;
    this.clearBtn.disabled = !hasAny;
    this.exportBtn.disabled = !validSubsets.some((s) => Boolean(s.enabled));

    if (!hasAny) {
      this.chipsRowEl.hidden = true;
      this.chipsRowEl.innerHTML = '';
      return;
    }

    this.chipsRowEl.hidden = false;
    const rawPerSubset = st.evaluation?.per_subset;
    const perMap = new Map(
      Array.isArray(rawPerSubset)
        ? rawPerSubset
            .filter((p): p is NonNullable<typeof p> => Boolean(p && typeof p.id === 'string'))
            .map((p) => [p.id, p.summary])
        : [],
    );
    const chipsHtml = validSubsets
      .map((sub, idx) => {
        const sum = perMap.get(sub.id);
        const opSym = idx > 0 || sub.combine_op === 'invert' ? SUBSET_OP_SYMBOLS[sub.combine_op] : '';
        const countStr =
          sum && Number.isFinite(sum.cell_count) ? sum.cell_count.toLocaleString('en-US') : 'N/A';
        const kpi = sum
          ? `${countStr} cells\u2003f_M ${fmtPct(sum.mass_fraction)}\u2003f_V ${fmtPct(sum.volume_fraction)}`
          : st.evaluating
            ? 'evaluating…'
            : 'active';
        const safeId = escapeHtml(sub.id);
        const safeName = escapeHtml(typeof sub.name === 'string' ? sub.name : sub.id);
        const safeColor = sanitizeCssColor(sub.color);
        return `
          <span class="cgs-subset-chip${sub.enabled ? '' : ' is-disabled'}" data-subset-chip="${safeId}">
            <span class="cgs-subset-chip-swatch" style="background:${safeColor};"></span>
            ${opSym ? `<button type="button" class="cgs-subset-chip-op" data-chip-op="${safeId}" data-tooltip="Click to cycle boolean operator (∪ / ∩ / − / ¬)">${escapeHtml(opSym)}</button>` : ''}
            <button type="button" class="cgs-subset-chip-name" data-chip-toggle="${safeId}" data-tooltip="Click to toggle subset visibility">${safeName}</button>
            <span class="cgs-subset-chip-kpi mono">${escapeHtml(kpi)}</span>
            <button type="button" class="cgs-subset-chip-del" data-chip-del="${safeId}" aria-label="Remove ${safeName}" data-tooltip="Remove subset">×</button>
          </span>
        `;
      })
      .join('');

    const comb = st.evaluation?.combined;
    const enabledCount = validSubsets.filter((s) => Boolean(s.enabled)).length;
    const combCellStr =
      comb && Number.isFinite(comb.cell_count) ? comb.cell_count.toLocaleString('en-US') : 'N/A';
    const combTotalStr =
      comb && Number.isFinite(comb.total_cells) ? comb.total_cells.toLocaleString('en-US') : 'N/A';
    const combHtml =
      comb && enabledCount >= 2
        ? `<span class="cgs-subset-combined-kpi mono" data-slot="subset-combined-kpi">Combined: ${combCellStr} / ${combTotalStr}\u2003f_M ${fmtPct(comb.mass_fraction)}\u2003f_V ${fmtPct(comb.volume_fraction)}</span>`
        : '';

    this.chipsRowEl.innerHTML = `${chipsHtml}${combHtml}`;

    this.chipsRowEl.querySelectorAll<HTMLButtonElement>('[data-chip-toggle]').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.dataset.chipToggle;
        if (!id) return;
        uisfx.play('click');
        selectionStore.toggleSubset(id);
      });
    });
    this.chipsRowEl.querySelectorAll<HTMLButtonElement>('[data-chip-op]').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.dataset.chipOp;
        if (!id) return;
        uisfx.play('select');
        selectionStore.cycleSubsetOp(id);
      });
    });
    this.chipsRowEl.querySelectorAll<HTMLButtonElement>('[data-chip-del]').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.dataset.chipDel;
        if (!id) return;
        uisfx.play('click');
        selectionStore.removeSubset(id);
      });
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsub?.();
    this.unsub = null;
    this.el.remove();
  }
}
