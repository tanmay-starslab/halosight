/**
 * Semantic contextual cursor system for HaloSight.
 *
 * Uses `data-cursor` attributes (and `data-cursor-lock` on `<html>` during active drags)
 * backed by `ui/src/styles/contextual-cursors.css` so components never fight inline
 * `style.cursor` overrides.
 */

export type CursorToken =
  | 'default'
  | 'pointer'
  | 'grab'
  | 'grabbing'
  | 'crosshair'
  | 'col-resize'
  | 'row-resize'
  | 'ew-resize'
  | 'ns-resize'
  | 'move'
  | 'nwse-resize'
  | 'nesw-resize'
  | 'zoom-in'
  | 'zoom-out'
  | 'help'
  | 'not-allowed';

export const ALL_CURSOR_TOKENS: readonly CursorToken[] = [
  'default',
  'pointer',
  'grab',
  'grabbing',
  'crosshair',
  'col-resize',
  'row-resize',
  'ew-resize',
  'ns-resize',
  'move',
  'nwse-resize',
  'nesw-resize',
  'zoom-in',
  'zoom-out',
  'help',
  'not-allowed',
] as const;

const VALID_CURSOR_TOKENS: ReadonlySet<string> = new Set<string>(ALL_CURSOR_TOKENS);

const VALID_MAP2D_TOOLS: ReadonlySet<string> = new Set<Map2DToolKind>([
  'cursor',
  'circle',
  'annulus',
  'box',
  'polygon',
  'slit',
  'ruler',
  'sightline',
]);

function isValidCursorToken(value: unknown): value is CursorToken {
  return typeof value === 'string' && VALID_CURSOR_TOKENS.has(value);
}

/**
 * Apply a semantic cursor token to an element via `data-cursor`, clearing any stale
 * inline `style.cursor` so CSS rules remain the single source of truth.
 */
export function setElementCursor(
  el: HTMLElement | null | undefined,
  cursor: CursorToken | null | undefined,
): void {
  if (!el) return;
  if (el.style && el.style.cursor) {
    el.style.cursor = '';
  }
  if (!el.dataset) return;
  if (!isValidCursorToken(cursor) || cursor === 'default') {
    if (el.dataset.cursor !== undefined) {
      delete el.dataset.cursor;
    }
    return;
  }
  if (el.dataset.cursor !== cursor) {
    el.dataset.cursor = cursor;
  }
}

/**
 * Read the semantic cursor token currently applied to an element.
 */
export function getElementCursor(el: HTMLElement | null | undefined): CursorToken {
  const raw = el?.dataset?.cursor;
  return isValidCursorToken(raw) ? raw : 'default';
}

/**
 * Lock the cursor across the document root during an active pointer drag (e.g. pane
 * divider resize, modal titlebar drag, map pan, or spectral caliper drag) so fast
 * pointer movement never flickers back to the default arrow.
 */
export function lockGlobalCursor(
  cursor: CursorToken | null,
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : null,
): void {
  const root = doc?.documentElement;
  if (!root?.dataset) return;
  if (!isValidCursorToken(cursor) || cursor === 'default') {
    if (root.dataset.cursorLock !== undefined) {
      delete root.dataset.cursorLock;
    }
    return;
  }
  if (root.dataset.cursorLock !== cursor) {
    root.dataset.cursorLock = cursor;
  }
}

export interface Cursor3DState {
  /** True during active orbit or pan drag on the 3D canvas. */
  dragging?: boolean;
  /** True when two-point custom sightline placement, measurement, ROI probe, or Shift-aim is active. */
  crosshairMode?: boolean;
  /** True when hovering a clickable halo or sightline marker in 3D space. */
  hoveringMarker?: boolean;
}

export function resolve3DCursor(state: Cursor3DState): CursorToken {
  if (!state || typeof state !== 'object') return 'grab';
  if (state.crosshairMode === true) return 'crosshair';
  if (state.dragging === true) return 'grabbing';
  if (state.hoveringMarker === true) return 'pointer';
  return 'grab';
}

export type Map2DToolKind =
  | 'cursor'
  | 'circle'
  | 'annulus'
  | 'box'
  | 'polygon'
  | 'slit'
  | 'ruler'
  | 'sightline';

export interface Cursor2DMapState {
  /** Active map tool mode. */
  tool: Map2DToolKind;
  /** True when actively panning the 2D map. */
  panning?: boolean;
  /** True when the map is zoomed/pannable in cursor mode. */
  canPan?: boolean;
  /** True when pointer is within the rendered map rectangle. */
  inMapRect?: boolean;
  /** Active zoom tool direction, if any. */
  zoomTool?: 'in' | 'out' | null;
  /** Active or hovered aperture handle interaction. */
  apertureHandle?: 'move' | 'resize' | null;
  /** True when hovering a clickable sightline/halo marker or overlay control. */
  hoveringMarker?: boolean;
}

export function resolve2DMapCursor(state: Cursor2DMapState): CursorToken {
  if (!state || typeof state !== 'object') return 'default';
  if (state.panning === true) return 'grabbing';
  if (state.apertureHandle === 'resize') return 'nwse-resize';
  if (state.apertureHandle === 'move') return 'move';
  if (state.zoomTool === 'in') return 'zoom-in';
  if (state.zoomTool === 'out') return 'zoom-out';
  if (typeof state.tool !== 'string' || !VALID_MAP2D_TOOLS.has(state.tool)) {
    return 'default';
  }
  if (state.tool !== 'cursor') {
    return state.inMapRect === false ? 'default' : 'crosshair';
  }
  if (state.hoveringMarker === true) return 'pointer';
  if (state.inMapRect === false) return 'default';
  if (state.canPan === true) return 'grab';
  return 'crosshair';
}

export interface CursorSpectraState {
  /** True when hovering or dragging a spectral window / EW integration / velocity brush handle. */
  handleActive?: boolean;
  /** True when actively panning a zoomed spectrum plot. */
  panning?: boolean;
  /** True when a zoomed spectrum plot is ready to pan. */
  canPan?: boolean;
  /** True when hovering a clickable absorption line, marker dot, rail row, or ion header. */
  hoveringMarker?: boolean;
  /** True when pointer is inside an interactive spectrum plot canvas region. */
  inPlot?: boolean;
}

export function resolveSpectraCursor(state: CursorSpectraState): CursorToken {
  if (!state || typeof state !== 'object') return 'default';
  if (state.handleActive === true) return 'col-resize';
  if (state.panning === true) return 'grabbing';
  if (state.hoveringMarker === true) return 'pointer';
  if (state.canPan === true && state.inPlot !== false) return 'grab';
  if (state.inPlot === true) return 'crosshair';
  return 'default';
}

export interface CursorAnalysisState {
  /** True when hovering or dragging a range/window handle. */
  handleActive?: boolean;
  /** True when actively panning a zoomed analysis plot. */
  panning?: boolean;
  /** True when a zoomed analysis plot is ready to pan. */
  canPan?: boolean;
  /** True when hovering a clickable sightline/absorption dot. */
  hoveringClickable?: boolean;
  /** True when hovering an informational observational benchmark point. */
  hoveringInfo?: boolean;
  /** True when pointer is inside an interactive profile/phase plot area. */
  inPlot?: boolean;
}

export function resolveAnalysisCursor(state: CursorAnalysisState): CursorToken {
  if (!state || typeof state !== 'object') return 'default';
  if (state.handleActive === true) return 'col-resize';
  if (state.panning === true) return 'grabbing';
  if (state.hoveringClickable === true) return 'pointer';
  if (state.hoveringInfo === true) return 'help';
  if (state.canPan === true && state.inPlot !== false) return 'grab';
  if (state.inPlot === true) return 'crosshair';
  return 'default';
}

export function resolveSplitterCursor(orientation: 'vertical' | 'horizontal'): CursorToken {
  return orientation === 'horizontal' ? 'row-resize' : 'col-resize';
}

export function resolveModalHeaderCursor(dragging: boolean): CursorToken {
  return dragging === true ? 'grabbing' : 'grab';
}
