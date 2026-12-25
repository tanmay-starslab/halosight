/**
 * Phase A3: Orca-Style Floating, Draggable, Resizable, Tileable & Synchronized
 * Pop-Out Window Manager for HaloSight.
 *
 * Capabilities:
 * - Floating in-app workbench windows with drag-by-titlebar and 8-edge/corner resize
 * - Minimize to bottom floating dock pill, maximize/restore, and snap-tile (Left Half / Right Half / 2x2 Grid)
 * - Deterministic monotonic z-index focus stacking and Escape-key dismissal
 * - Full keyboard accessibility (role="dialog", aria-labelledby, Alt+Arrow snapping, Arrow nudging, focus restore)
 * - One-click Pop Out to Separate Window via `window.open` + `BroadcastChannel('halosight-window-sync')`
 *   keeping active object/halo, sightline, colormap, and theme synchronized across companion windows
 * - Singleton `floatingWindowManager` API: openWindow, floatElement, dockWindow, tileAll,
 *   popOutWindow, closeWindow, listWindows
 */

import '../styles/floating-windows.css';
import { API_BASE } from '../api/coreClient';
import { CATALOG_OBJECTS, ensureFullCatalogLoaded } from '../data/catalog';
import {
  fetchBackendsStatus,
  getCachedBackendsStatus,
  resolveToolkitBackendProvenance,
  subscribeBackendsStatus,
} from '../lib/backendProvenance';
import {
  consumeEscapeEvent,
  hasOpenMenuOrNonModalDrawer,
  hasOpenModalOverlay,
} from '../lib/modalOverlayGuard';
import { WINDOW_GROUP, WINDOW_GROUP_PARAM } from '../lib/popoutWindow';
import { isPtyShellTarget } from '../lib/shortcutKeys';
import {
  lockGlobalCursor,
  resolveModalHeaderCursor,
  setElementCursor,
} from '../lib/cursorState';
import { generateCanonicalDeckPreview, getToolkitById } from '../lib/toolkitRegistry';
import { settingsStore } from '../state/settings';
import { isValidScale, store } from '../state/store';
import { sanitizeNativeSnapshot, workspaceRouter } from '../state/workspaceRouter';
import type { ColormapId, CosmicObject, RayGeometry, ScaleId, ThemeMode } from '../types';
import { safeFixed } from '../utils/safeFormat';

export const WINDOW_SYNC_CHANNEL = 'halosight-window-sync' as const;
export const BASE_FLOATING_Z_INDEX = 120;
const MAX_FLOATING_Z_INDEX_SPAN = 50;
const DRAG_UNMAXIMIZE_THRESHOLD_PX = 4;
export const MIN_WINDOW_WIDTH = 300;
export const MIN_WINDOW_HEIGHT = 200;
export const DEFAULT_WINDOW_WIDTH = 560;
export const DEFAULT_WINDOW_HEIGHT = 440;
export const VIEWPORT_SAFE_INSET = 12;
export const DOCK_CLEARANCE_BOTTOM = 56;
export const TITLEBAR_VISIBLE_GRIP = 96;
export const KEYBOARD_NUDGE_STEP = 24;

export type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export type SnapZone =
  | 'left'
  | 'right'
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'
  | 'maximize';
export type TileLayout = 'auto' | 'left-right' | 'grid-2x2';

export const RESIZE_DIRECTIONS: readonly ResizeDirection[] = [
  'n',
  's',
  'e',
  'w',
  'ne',
  'nw',
  'se',
  'sw',
] as const;

export interface FloatingWindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportBounds {
  width: number;
  height: number;
  topInset?: number;
  bottomInset?: number;
  sideInset?: number;
}

export interface WindowSyncState {
  objectId: string;
  nativeSnapshot?: CosmicObject;
  objectName?: string;
  scale?: ScaleId;
  redshift?: number;
  sightline?: RayGeometry;
  colormap?: ColormapId;
  theme?: ThemeMode;
  colorblindSafe?: boolean;
}

export interface WindowSyncMessage {
  channel: typeof WINDOW_SYNC_CHANNEL;
  senderId: string;
  ts: number;
  kind: 'sync' | 'hello' | 'ack' | 'popout-closed';
  windowId?: string;
  state?: Partial<WindowSyncState>;
}

export interface BroadcastChannelLike {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

export type BroadcastChannelFactory = (name: string) => BroadcastChannelLike | null;

export interface OpenFloatingWindowOptions {
  id?: string;
  title: string;
  badge?: string;
  content?: HTMLElement | string;
  width?: number;
  height?: number;
  x?: number;
  y?: number;
  minWidth?: number;
  minHeight?: number;
  flushBody?: boolean;
  toolkitId?: string;
  popOutUrl?: string;
  dismissOnEscape?: boolean;
  onClose?: (id: string) => void;
  onDock?: (id: string) => void;
  onFocus?: (id: string) => void;
  onPopOut?: (id: string, popup: Window | null, opened?: boolean) => void;
}

export interface FloatElementOptions extends Omit<OpenFloatingWindowOptions, 'content'> {
  restoreOnClose?: boolean;
}

export interface PopOutWindowOptions {
  url?: string;
  width?: number;
  height?: number;
  closeFloatingOnSuccess?: boolean;
}

export interface FloatingWindowSnapshot {
  id: string;
  title: string;
  badge?: string;
  toolkitId?: string;
  rect: FloatingWindowRect;
  zIndex: number;
  minimized: boolean;
  maximized: boolean;
  focused: boolean;
  dockedSource: boolean;
  poppedOut: boolean;
}

export interface FloatingWindowHandle {
  readonly id: string;
  readonly el: HTMLElement;
  readonly bodyEl: HTMLElement;
  focus: () => boolean;
  minimize: () => boolean;
  restore: () => boolean;
  toggleMaximize: () => boolean;
  snap: (zone: SnapZone) => FloatingWindowRect | null;
  dock: () => boolean;
  popOut: (opts?: PopOutWindowOptions) => Window | null;
  close: () => boolean;
  getSnapshot: () => FloatingWindowSnapshot | null;
}

export interface FloatingWindowManagerOptions {
  broadcastChannelFactory?: BroadcastChannelFactory;
  windowOpener?: (url: string, target: string, features: string) => Window | null;
  getViewport?: () => ViewportBounds;
  mountContainer?: () => HTMLElement | null;
  syncStore?: boolean;
}

interface InternalFloatingWindow {
  id: string;
  title: string;
  badge?: string;
  toolkitId?: string;
  popOutUrl?: string;
  dismissOnEscape: boolean;
  el: HTMLElement;
  titlebarEl: HTMLElement;
  titleEl: HTMLElement;
  bodyEl: HTMLElement;
  rect: FloatingWindowRect;
  restoreRect: FloatingWindowRect;
  minWidth: number;
  minHeight: number;
  zIndex: number;
  minimized: boolean;
  maximized: boolean;
  poppedOut: boolean;
  popupRef: Window | null;
  floatedEl?: HTMLElement;
  anchorNode?: Comment;
  restoreOnClose: boolean;
  previousFocus: HTMLElement | null;
  onClose?: (id: string) => void;
  onDock?: (id: string) => void;
  onFocus?: (id: string) => void;
  onPopOut?: (id: string, popup: Window | null, opened?: boolean) => void;
  cleanupFns: Array<() => void>;
}

const VALID_COLORMAPS = new Set<ColormapId>([
  'inferno',
  'viridis',
  'plasma',
  'magma',
  'cividis',
  'tng_dusk',
  'ice',
  'coolwarm',
  'grayscale',
]);

function makeSenderId(): string {
  return `fw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeWindowId(rawId?: string): string | null {
  const trimmed = rawId?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/[^a-zA-Z0-9_-]/g, '-');
}

function getDefaultViewport(): ViewportBounds {
  if (typeof window === 'undefined') {
    return {
      width: 1440,
      height: 900,
      topInset: 48,
      bottomInset: DOCK_CLEARANCE_BOTTOM,
      sideInset: VIEWPORT_SAFE_INSET,
    };
  }
  let topInset = 48;
  if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
    const header = document.querySelector('.top-header') as HTMLElement | null;
    if (header && typeof header.getBoundingClientRect === 'function') {
      const rect = header.getBoundingClientRect();
      if (Number.isFinite(rect.bottom) && rect.bottom > 0) {
        topInset = Math.max(48, Math.ceil(rect.bottom));
      }
    }
  }
  const rawW = window.innerWidth;
  const rawH = window.innerHeight;
  return {
    width: Number.isFinite(rawW) && rawW > 0 ? Math.max(1, Math.round(rawW)) : 1440,
    height: Number.isFinite(rawH) && rawH > 0 ? Math.max(1, Math.round(rawH)) : 900,
    topInset,
    bottomInset: DOCK_CLEARANCE_BOTTOM,
    sideInset: VIEWPORT_SAFE_INSET,
  };
}

function normalizeViewport(viewport: ViewportBounds): Required<ViewportBounds> {
  const width =
    Number.isFinite(viewport.width) && viewport.width > 0
      ? Math.max(1, Math.round(viewport.width))
      : 1440;
  const height =
    Number.isFinite(viewport.height) && viewport.height > 0
      ? Math.max(1, Math.round(viewport.height))
      : 900;
  const rawTopInset =
    viewport.topInset !== undefined && Number.isFinite(viewport.topInset)
      ? Math.max(0, Math.round(viewport.topInset))
      : 48;
  const rawBottomInset =
    viewport.bottomInset !== undefined && Number.isFinite(viewport.bottomInset)
      ? Math.max(0, Math.round(viewport.bottomInset))
      : DOCK_CLEARANCE_BOTTOM;
  const rawSideInset =
    viewport.sideInset !== undefined && Number.isFinite(viewport.sideInset)
      ? Math.max(0, Math.round(viewport.sideInset))
      : VIEWPORT_SAFE_INSET;

  const minUsableW = Math.min(width, 40);
  const sideInset = Math.min(rawSideInset, Math.max(0, Math.floor((width - minUsableW) / 2)));

  const minUsableH = Math.min(height, 40);
  const topInset = Math.min(rawTopInset, Math.max(0, height - minUsableH));
  const bottomInset = Math.min(rawBottomInset, Math.max(0, height - topInset - minUsableH));

  return { width, height, topInset, bottomInset, sideInset };
}

function isPopupClosed(popup: Window | null): boolean {
  if (!popup) return true;
  try {
    return popup.closed === true;
  } catch {
    return true;
  }
}

function isRestorableFocusTarget(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected || typeof el.focus !== 'function') return false;
  if ((el as HTMLButtonElement).disabled) return false;
  if (typeof el.closest === 'function' && el.closest('.is-minimized, [hidden], [aria-hidden="true"]')) {
    return false;
  }
  return true;
}

/**
 * Clamp a floating window rectangle so its dimensions respect minimums and
 * viewport bounds, and its titlebar remains reachable inside the viewport.
 */
export function clampWindowRect(
  rect: FloatingWindowRect,
  viewport: ViewportBounds,
  minWidth: number = MIN_WINDOW_WIDTH,
  minHeight: number = MIN_WINDOW_HEIGHT,
): FloatingWindowRect {
  const vp = normalizeViewport(viewport);
  const availableWidth = Math.max(1, vp.width - vp.sideInset * 2);
  const availableHeight = Math.max(1, vp.height - vp.topInset - vp.bottomInset);
  const safeMinWidth =
    Number.isFinite(minWidth) && minWidth > 0 ? minWidth : MIN_WINDOW_WIDTH;
  const safeMinHeight =
    Number.isFinite(minHeight) && minHeight > 0 ? minHeight : MIN_WINDOW_HEIGHT;
  const effectiveMinWidth = Math.min(safeMinWidth, availableWidth);
  const effectiveMinHeight = Math.min(safeMinHeight, availableHeight);

  const rawWidth = Number.isFinite(rect.width) ? rect.width : DEFAULT_WINDOW_WIDTH;
  const rawHeight = Number.isFinite(rect.height) ? rect.height : DEFAULT_WINDOW_HEIGHT;
  const width = Math.round(Math.min(Math.max(rawWidth, effectiveMinWidth), availableWidth));
  const height = Math.round(Math.min(Math.max(rawHeight, effectiveMinHeight), availableHeight));

  const minX = vp.sideInset;
  const maxX = Math.max(vp.sideInset, vp.width - vp.sideInset - width);
  const minY = vp.topInset;
  const maxY = Math.max(vp.topInset, vp.height - vp.bottomInset - Math.min(height, 40));

  const rawX = Number.isFinite(rect.x) ? rect.x : minX;
  const rawY = Number.isFinite(rect.y) ? rect.y : minY;
  const x = Math.round(Math.min(Math.max(rawX, minX), maxX));
  const y = Math.round(Math.min(Math.max(rawY, minY), maxY));

  return { x, y, width, height };
}

/**
 * Compute clamped rect after dragging by `(dx, dy)` from `startRect`.
 */
export function computeDragRect(
  startRect: FloatingWindowRect,
  dx: number,
  dy: number,
  viewport: ViewportBounds,
  minWidth: number = MIN_WINDOW_WIDTH,
  minHeight: number = MIN_WINDOW_HEIGHT,
): FloatingWindowRect {
  const base = clampWindowRect(startRect, viewport, minWidth, minHeight);
  const safeDx = Number.isFinite(dx) ? dx : 0;
  const safeDy = Number.isFinite(dy) ? dy : 0;
  return clampWindowRect(
    {
      x: base.x + safeDx,
      y: base.y + safeDy,
      width: base.width,
      height: base.height,
    },
    viewport,
    minWidth,
    minHeight,
  );
}

/**
 * Compute clamped rect for 8-edge/corner resize (`n`, `s`, `e`, `w`, `ne`, `nw`, `se`, `sw`).
 * Preserves the anchored opposite edge when clamped at minimum size or viewport boundaries.
 */
export function computeResizeRect(
  startRect: FloatingWindowRect,
  direction: ResizeDirection,
  dx: number,
  dy: number,
  viewport: ViewportBounds,
  minWidth: number = MIN_WINDOW_WIDTH,
  minHeight: number = MIN_WINDOW_HEIGHT,
): FloatingWindowRect {
  const vp = normalizeViewport(viewport);
  const availableW = Math.max(1, vp.width - vp.sideInset * 2);
  const availableH = Math.max(1, vp.height - vp.topInset - vp.bottomInset);
  const safeMinW =
    Number.isFinite(minWidth) && minWidth > 0 ? minWidth : MIN_WINDOW_WIDTH;
  const safeMinH =
    Number.isFinite(minHeight) && minHeight > 0 ? minHeight : MIN_WINDOW_HEIGHT;
  const effMinW = Math.min(safeMinW, availableW);
  const effMinH = Math.min(safeMinH, availableH);

  const base = clampWindowRect(startRect, vp, effMinW, effMinH);
  const safeDx = Number.isFinite(dx) ? dx : 0;
  const safeDy = Number.isFinite(dy) ? dy : 0;

  let left = base.x;
  let top = base.y;
  let right = base.x + base.width;
  let bottom = base.y + base.height;

  const minLeft = vp.sideInset;
  const maxRight = vp.width - vp.sideInset;
  const minTop = vp.topInset;
  const maxBottom = vp.height - vp.bottomInset;

  if (direction.includes('e')) {
    right = Math.min(maxRight, Math.max(left + effMinW, right + safeDx));
  }
  if (direction.includes('w')) {
    left = Math.max(minLeft, Math.min(right - effMinW, left + safeDx));
  }
  if (direction.includes('s')) {
    bottom = Math.min(maxBottom, Math.max(top + effMinH, bottom + safeDy));
  }
  if (direction.includes('n')) {
    top = Math.max(minTop, Math.min(bottom - effMinH, top + safeDy));
  }

  return clampWindowRect(
    {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
    },
    vp,
    effMinW,
    effMinH,
  );
}

/**
 * Compute exact snap rectangle for Left Half, Right Half, 2x2 Grid quadrants, or Maximize.
 * Respects minimum window dimensions on narrow/short viewports so JS geometry matches CSS
 * min-width/min-height without overflowing the viewport.
 */
export function computeSnapRect(
  zone: SnapZone,
  viewport: ViewportBounds,
  minWidth: number = MIN_WINDOW_WIDTH,
  minHeight: number = MIN_WINDOW_HEIGHT,
): FloatingWindowRect {
  const vp = normalizeViewport(viewport);
  const gap = 10;
  const x0 = vp.sideInset;
  const y0 = vp.topInset;
  const availableW = Math.max(1, vp.width - vp.sideInset * 2);
  const availableH = Math.max(1, vp.height - vp.topInset - vp.bottomInset);
  const safeMinW =
    Number.isFinite(minWidth) && minWidth > 0 ? minWidth : MIN_WINDOW_WIDTH;
  const safeMinH =
    Number.isFinite(minHeight) && minHeight > 0 ? minHeight : MIN_WINDOW_HEIGHT;
  const effMinW = Math.min(safeMinW, availableW);
  const effMinH = Math.min(safeMinH, availableH);
  const totalW = Math.max(effMinW, availableW);
  const totalH = Math.max(effMinH, availableH);

  const canSplitH = totalW >= effMinW * 2 + gap;
  const leftW = canSplitH ? Math.floor((totalW - gap) / 2) : Math.min(totalW, effMinW);
  const rightW = canSplitH ? totalW - gap - leftW : Math.min(totalW, effMinW);
  const rightX = canSplitH ? x0 + leftW + gap : Math.max(x0, x0 + totalW - rightW);

  const canSplitV = totalH >= effMinH * 2 + gap;
  const topH = canSplitV ? Math.floor((totalH - gap) / 2) : Math.min(totalH, effMinH);
  const bottomH = canSplitV ? totalH - gap - topH : Math.min(totalH, effMinH);
  const bottomY = canSplitV ? y0 + topH + gap : Math.max(y0, y0 + totalH - bottomH);

  switch (zone) {
    case 'maximize':
      return { x: x0, y: y0, width: totalW, height: totalH };
    case 'left':
      return { x: x0, y: y0, width: leftW, height: totalH };
    case 'right':
      return { x: rightX, y: y0, width: rightW, height: totalH };
    case 'top-left':
      return { x: x0, y: y0, width: leftW, height: topH };
    case 'top-right':
      return { x: rightX, y: y0, width: rightW, height: topH };
    case 'bottom-left':
      return { x: x0, y: bottomY, width: leftW, height: bottomH };
    case 'bottom-right':
      return { x: rightX, y: bottomY, width: rightW, height: bottomH };
  }
}

/**
 * Compute tiling rectangles for `count` visible floating windows.
 * - `'auto'`: 1 window -> centered 72%x78%; 2 windows -> Left/Right halves; 3+ -> 2x2 Grid.
 * - `'left-right'`: Left Half / Right Half alternating (or full if 1).
 * - `'grid-2x2'`: 2x2 quadrant grid, cascading gently if > 4 windows.
 */
export function computeTileLayoutRects(
  count: number,
  layout: TileLayout = 'auto',
  viewport: ViewportBounds = getDefaultViewport(),
): FloatingWindowRect[] {
  if (!Number.isFinite(count) || count <= 0) return [];
  const vp = normalizeViewport(viewport);

  const effectiveLayout: Exclude<TileLayout, 'auto'> | 'single' =
    layout === 'auto'
      ? count === 1
        ? 'single'
        : count === 2
          ? 'left-right'
          : 'grid-2x2'
      : layout;

  if (effectiveLayout === 'single') {
    const availableW = Math.max(1, vp.width - vp.sideInset * 2);
    const availableH = Math.max(1, vp.height - vp.topInset - vp.bottomInset);
    const effMinW = Math.min(MIN_WINDOW_WIDTH, availableW);
    const effMinH = Math.min(MIN_WINDOW_HEIGHT, availableH);
    const width = Math.round(Math.max(effMinW, availableW * 0.72));
    const height = Math.round(Math.max(effMinH, availableH * 0.78));
    const x = Math.round(vp.sideInset + (availableW - width) / 2);
    const y = Math.round(vp.topInset + (availableH - height) / 2);
    return [clampWindowRect({ x, y, width, height }, vp)];
  }

  if (effectiveLayout === 'left-right') {
    const left = computeSnapRect('left', vp);
    const right = computeSnapRect('right', vp);
    const rects: FloatingWindowRect[] = [];
    for (let i = 0; i < count; i += 1) {
      const base = i % 2 === 0 ? left : right;
      const layerOffset = Math.floor(i / 2) * 20;
      rects.push(
        clampWindowRect(
          {
            x: base.x + layerOffset,
            y: base.y + layerOffset,
            width: base.width,
            height: base.height,
          },
          vp,
        ),
      );
    }
    return rects;
  }

  const quadrants: SnapZone[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
  const rects: FloatingWindowRect[] = [];
  for (let i = 0; i < count; i += 1) {
    const base = computeSnapRect(quadrants[i % 4], vp);
    const layerOffset = Math.floor(i / 4) * 22;
    rects.push(
      clampWindowRect(
        {
          x: base.x + layerOffset,
          y: base.y + layerOffset,
          width: base.width,
          height: base.height,
        },
        vp,
      ),
    );
  }
  return rects;
}

/**
 * Compute a staggered cascade placement for newly opened floating windows.
 */
export function computeCascadeRect(
  index: number,
  width: number = DEFAULT_WINDOW_WIDTH,
  height: number = DEFAULT_WINDOW_HEIGHT,
  viewport: ViewportBounds = getDefaultViewport(),
): FloatingWindowRect {
  const vp = normalizeViewport(viewport);
  const step = 28;
  const slot = Math.max(0, Number.isFinite(index) ? Math.floor(index) : 0) % 8;
  const x = vp.sideInset + 24 + slot * step;
  const y = vp.topInset + 16 + slot * step;
  return clampWindowRect({ x, y, width, height }, vp);
}

const STRIPPED_POPOUT_QUERY_PARAMS = [
  'live_token',
  'code',
  'token',
  'lab',
  'preset',
  'workflow',
  'step',
  'workspace',
  'ws',
  'tab',
  'popout',
  'window',
  'toolkit',
  'tk',
] as const;

/**
 * Build a synchronized companion window URL for `window.open`.
 */
export function buildPopOutUrl(
  opts: { windowId: string; toolkitId?: string; customUrl?: string; syncState?: WindowSyncState },
  baseHref: string = typeof window !== 'undefined' ? window.location.href : 'http://localhost/',
  apiBase: string = API_BASE,
): string {
  if (opts.customUrl) {
    try {
      const base = new URL(baseHref);
      const parsed = new URL(opts.customUrl, base);
      let allowedOrigin = parsed.origin === base.origin;
      if (!allowedOrigin && apiBase) {
        try {
          allowedOrigin = parsed.origin === new URL(apiBase, base).origin;
        } catch {
          allowedOrigin = false;
        }
      }
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && allowedOrigin) {
        return parsed.toString();
      }
    } catch {
      // Reject malformed custom URLs and fall back to safe same-origin pop-out URL
    }
  }
  try {
    const url = new URL(baseHref);
    for (const key of STRIPPED_POPOUT_QUERY_PARAMS) {
      url.searchParams.delete(key);
    }
    if (opts.toolkitId) {
      url.searchParams.set('toolkit', opts.toolkitId.trim().toLowerCase());
    } else {
      url.searchParams.set('popout', '1');
      url.searchParams.set('window', opts.windowId);
    }
    if (opts.syncState?.theme) {
      url.searchParams.set('theme', opts.syncState.theme);
    }
    if (opts.syncState?.objectId) {
      url.searchParams.set('obj', opts.syncState.objectId);
    }
    return url.toString();
  } catch {
    const query = opts.toolkitId
      ? `toolkit=${encodeURIComponent(opts.toolkitId.trim().toLowerCase())}`
      : `popout=1&window=${encodeURIComponent(opts.windowId)}`;
    return `?${query}`;
  }
}

function captureStoreSyncState(): WindowSyncState {
  const st = store.get();
  const activeIsNative = st.nativeSnapshots.some((o) => o.id === st.activeObject.id);
  return {
    objectId: st.activeObject.id,
    ...(activeIsNative ? { nativeSnapshot: { ...st.activeObject } } : {}),
    objectName: st.activeObject.name,
    scale: st.activeScale,
    redshift: st.activeObject.redshift,
    sightline: { ...st.ray },
    colormap: st.transfer.colormap,
    theme: st.theme,
    colorblindSafe: st.colorblindSafe,
  };
}

function sanitizeSightline(raw: Partial<RayGeometry> | undefined): RayGeometry | null {
  if (!raw || typeof raw !== 'object') return null;
  const impactB = Number(raw.impactB);
  const azimuthDeg = Number(raw.azimuthDeg);
  const inclinationDeg = Number(raw.inclinationDeg);
  if (!Number.isFinite(impactB) || !Number.isFinite(azimuthDeg) || !Number.isFinite(inclinationDeg)) {
    return null;
  }
  return {
    impactB: Math.max(0, Math.min(0.95, impactB)),
    azimuthDeg: ((azimuthDeg % 360) + 360) % 360,
    inclinationDeg: Math.max(0, Math.min(180, inclinationDeg)),
  };
}

function applyIncomingSyncStateToStore(
  state: Partial<WindowSyncState>,
  opts?: {
    applyWithGuard?: (fn: () => void) => void;
    isStaleObjectSync?: () => boolean;
  },
): void {
  const applyScaleIfNeeded = () => {
    const cur = store.get();
    if (state.scale && isValidScale(state.scale) && state.scale !== cur.activeScale) {
      store.patch({ activeScale: state.scale });
    }
  };

  const cleanSnapshot = state.nativeSnapshot ? sanitizeNativeSnapshot(state.nativeSnapshot) : undefined;
  if (cleanSnapshot) {
    const existing = store
      .get()
      .nativeSnapshots.filter((o) => o.id !== cleanSnapshot.id);
    store.patch({ nativeSnapshots: [{ ...cleanSnapshot }, ...existing] });
  }

  const current = store.get();
  const targetId = state.objectId || cleanSnapshot?.id;
  if (targetId && targetId !== current.activeObject.id) {
    const allObjs = [...current.nativeSnapshots, ...CATALOG_OBJECTS];
    const match = allObjs.find((o) => o.id === targetId);
    if (match) {
      store.selectObject(match);
      applyScaleIfNeeded();
    } else {
      applyScaleIfNeeded();
      void ensureFullCatalogLoaded()
        .then(() => {
          if (opts?.isStaleObjectSync?.()) return;
          const late =
            store.get().nativeSnapshots.find((o) => o.id === targetId) ??
            CATALOG_OBJECTS.find((o) => o.id === targetId);
          if (!late) return;
          const run = () => {
            if (store.get().activeObject.id !== late.id) {
              store.selectObject(late);
            }
            applyScaleIfNeeded();
          };
          if (opts?.applyWithGuard) {
            opts.applyWithGuard(run);
          } else {
            run();
          }
        })
        .catch(() => {
          // Ignore catalog hydration errors on remote sync
        });
    }
  } else {
    applyScaleIfNeeded();
  }

  const cleanRay = sanitizeSightline(state.sightline);
  if (cleanRay) {
    const latest = store.get();
    if (
      cleanRay.impactB !== latest.ray.impactB ||
      cleanRay.azimuthDeg !== latest.ray.azimuthDeg ||
      cleanRay.inclinationDeg !== latest.ray.inclinationDeg
    ) {
      store.patch({
        ray: {
          ...latest.ray,
          impactB: cleanRay.impactB,
          azimuthDeg: cleanRay.azimuthDeg,
          inclinationDeg: cleanRay.inclinationDeg,
        },
      });
    }
  }
  if (
    state.colormap &&
    VALID_COLORMAPS.has(state.colormap) &&
    state.colormap !== store.get().transfer.colormap
  ) {
    store.updateTransfer({ colormap: state.colormap });
  }
  if (state.theme && (state.theme === 'dark' || state.theme === 'light') && state.theme !== store.get().theme) {
    store.patch({ theme: state.theme });
  }
  if (typeof state.colorblindSafe === 'boolean' && state.colorblindSafe !== store.get().colorblindSafe) {
    store.patch({ colorblindSafe: state.colorblindSafe });
  }
}

function ctrlSvg(
  kind: 'snap-left' | 'snap-right' | 'tile-grid' | 'popout' | 'minimize' | 'maximize' | 'restore' | 'dock' | 'close',
): string {
  switch (kind) {
    case 'snap-left':
      return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="1.5" stroke="currentColor" stroke-width="1.4"/><rect x="3.5" y="4.5" width="4.5" height="7" rx="0.6" fill="currentColor"/></svg>';
    case 'snap-right':
      return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="1.5" stroke="currentColor" stroke-width="1.4"/><rect x="8" y="4.5" width="4.5" height="7" rx="0.6" fill="currentColor"/></svg>';
    case 'tile-grid':
      return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2.2" y="2.2" width="4.8" height="4.8" rx="1" stroke="currentColor" stroke-width="1.3"/><rect x="9" y="2.2" width="4.8" height="4.8" rx="1" stroke="currentColor" stroke-width="1.3"/><rect x="2.2" y="9" width="4.8" height="4.8" rx="1" stroke="currentColor" stroke-width="1.3"/><rect x="9" y="9" width="4.8" height="4.8" rx="1" stroke="currentColor" stroke-width="1.3"/></svg>';
    case 'popout':
      return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5L7.5 8.5M12.5 9.2v3.3a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h3.3" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    case 'minimize':
      return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 11.5h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
    case 'maximize':
      return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="3" y="3" width="10" height="10" rx="1.4" stroke="currentColor" stroke-width="1.45"/></svg>';
    case 'restore':
      return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2.5" y="5" width="8.5" height="8.5" rx="1.2" stroke="currentColor" stroke-width="1.35"/><path d="M5.5 5V3.5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H11" stroke="currentColor" stroke-width="1.35"/></svg>';
    case 'dock':
      return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 12.5h10M8 3v6.5m0 0L5.2 6.7M8 9.5l2.8-2.8" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    case 'close':
      return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  }
}

export class FloatingWindowManager {
  private readonly windows = new Map<string, InternalFloatingWindow>();
  private readonly senderId = makeSenderId();
  private readonly syncListeners = new Set<(state: Partial<WindowSyncState>, msg: WindowSyncMessage) => void>();
  private readonly broadcastChannelFactory: BroadcastChannelFactory;
  private readonly windowOpener: (url: string, target: string, features: string) => Window | null;
  private readonly hasCustomWindowOpener: boolean;
  private readonly getViewport: () => ViewportBounds;
  private readonly mountContainer: () => HTMLElement | null;
  private readonly shouldSyncStore: boolean;

  private layerEl: HTMLElement | null = null;
  private dockEl: HTMLElement | null = null;
  private dockPillEls = new Map<string, HTMLButtonElement>();
  private dockTileBtn: HTMLButtonElement | null = null;
  private channel: BroadcastChannelLike | null = null;
  private unsubStore: (() => void) | null = null;
  private pagehideHandler: (() => void) | null = null;
  private popoutClosedSent = false;
  private applyingRemoteSync = false;
  private syncObjectSeq = 0;
  private disposed = false;
  private topZIndex = BASE_FLOATING_Z_INDEX;
  private focusedId: string | null = null;
  private idSeq = 0;
  private keydownBound = false;
  private resizeBound = false;
  private activeInteraction: { winId: string; finish: () => void } | null = null;

  private readonly onGlobalKeydown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape') {
      this.handleEscape(ev);
    }
  };

  private readonly onViewportResize = (): void => {
    const vp = this.getViewport();
    for (const win of this.windows.values()) {
      if (win.maximized) {
        win.rect = computeSnapRect('maximize', vp, win.minWidth, win.minHeight);
      } else {
        win.rect = clampWindowRect(win.rect, vp, win.minWidth, win.minHeight);
      }
      this.applyWindowGeometry(win);
    }
  };

  constructor(opts: FloatingWindowManagerOptions = {}) {
    this.broadcastChannelFactory =
      opts.broadcastChannelFactory ??
      ((name: string): BroadcastChannelLike | null => {
        if (typeof BroadcastChannel === 'undefined') return null;
        try {
          return new BroadcastChannel(name) as unknown as BroadcastChannelLike;
        } catch {
          return null;
        }
      });
    this.hasCustomWindowOpener = typeof opts.windowOpener === 'function';
    this.windowOpener =
      opts.windowOpener ??
      ((url: string, target: string, features: string) => {
        if (typeof window === 'undefined' || typeof window.open !== 'function') return null;
        return window.open(url, target, features);
      });
    this.getViewport = opts.getViewport ?? getDefaultViewport;
    this.mountContainer =
      opts.mountContainer ?? (() => (typeof document !== 'undefined' ? document.body : null));
    this.shouldSyncStore = opts.syncStore !== false;
  }

  isApplyingRemoteSync(): boolean {
    return this.applyingRemoteSync || workspaceRouter.isApplyingRemoteSync();
  }

  private runWithRemoteSyncGuard(fn: () => void): void {
    this.applyingRemoteSync = true;
    try {
      workspaceRouter.runWithRemoteSyncSuppression(fn);
    } finally {
      this.applyingRemoteSync = false;
    }
  }

  /**
   * Initialize BroadcastChannel('halosight-window-sync') and store subscription.
   * Safe to call multiple times (idempotent).
   */
  startSync(): void {
    this.disposed = false;
    this.popoutClosedSent = false;
    if (!this.channel) {
      // One channel per window: other tabs are not followed.
      const ch = this.broadcastChannelFactory(`${WINDOW_SYNC_CHANNEL}:${WINDOW_GROUP}`);
      if (ch) {
        ch.onmessage = (event: { data: unknown }) => {
          this.handleIncomingChannelMessage(event?.data);
        };
        this.channel = ch;
        try {
          ch.postMessage({
            channel: WINDOW_SYNC_CHANNEL,
            senderId: this.senderId,
            ts: Date.now(),
            kind: 'hello',
          } satisfies WindowSyncMessage);
        } catch {
          // Ignore closed or restricted channel errors
        }
      }
    }

    if (
      !this.pagehideHandler &&
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function'
    ) {
      this.pagehideHandler = () => {
        if (this.popoutClosedSent) return;
        const closedWindowId = this.resolveCurrentPopoutWindowId();
        if (closedWindowId) {
          this.popoutClosedSent = true;
          this.notifyPopoutClosed(closedWindowId);
        }
      };
      window.addEventListener('pagehide', this.pagehideHandler);
      window.addEventListener('beforeunload', this.pagehideHandler);
    }

    if (this.shouldSyncStore && !this.unsubStore) {
      this.unsubStore = store.subscribe((_state, changed) => {
        if (this.applyingRemoteSync || workspaceRouter.isApplyingRemoteSync()) return;
        if (
          changed.has('activeObject') ||
          changed.has('activeScale') ||
          changed.has('nativeSnapshots') ||
          changed.has('ray') ||
          changed.has('transfer') ||
          changed.has('theme') ||
          changed.has('colorblindSafe')
        ) {
          this.broadcastSyncState();
        }
      });
    }
  }

  private resolveCurrentPopoutWindowId(): string | null {
    if (typeof window === 'undefined' || !window.location?.search) return null;
    try {
      const params = new URLSearchParams(window.location.search);
      const winParam = params.get('window')?.trim();
      if (winParam) {
        return normalizeWindowId(winParam);
      }
      const tk = (params.get('toolkit') ?? params.get('tk'))?.trim().toLowerCase();
      if (tk) {
        return normalizeWindowId(`toolkit-${tk}`);
      }
    } catch {
      // Ignore malformed search parameters
    }
    return null;
  }

  notifyPopoutClosed(windowId: string): boolean {
    const cleanId = normalizeWindowId(windowId);
    if (!cleanId || !this.channel) return false;
    try {
      this.channel.postMessage({
        channel: WINDOW_SYNC_CHANNEL,
        senderId: this.senderId,
        ts: Date.now(),
        kind: 'popout-closed',
        windowId: cleanId,
      } satisfies WindowSyncMessage);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Stop BroadcastChannel and store sync subscriptions.
   */
  stopSync(): void {
    if (
      this.pagehideHandler &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('pagehide', this.pagehideHandler);
      window.removeEventListener('beforeunload', this.pagehideHandler);
      this.pagehideHandler = null;
    }
    if (this.unsubStore) {
      this.unsubStore();
      this.unsubStore = null;
    }
    if (this.channel) {
      try {
        this.channel.onmessage = null;
        this.channel.close();
      } catch {
        // Ignore close errors
      }
      this.channel = null;
    }
  }

  /**
   * Broadcast active object/halo, sightline, colormap, and theme over
   * `BroadcastChannel('halosight-window-sync')`.
   */
  broadcastSyncState(partial?: Partial<WindowSyncState>, windowId?: string): boolean {
    if (!this.channel) {
      this.startSync();
    }
    if (!this.channel) return false;
    const captured = captureStoreSyncState();
    const state: WindowSyncState = {
      ...captured,
      ...(partial ?? {}),
    };
    if (partial?.nativeSnapshot && !partial.objectId) {
      state.objectId = partial.nativeSnapshot.id;
    }
    if (partial?.objectId && partial.objectId !== captured.objectId && !partial.nativeSnapshot) {
      delete state.nativeSnapshot;
    }
    if (state.nativeSnapshot !== undefined) {
      const cleanSnapshot = sanitizeNativeSnapshot(state.nativeSnapshot);
      if (cleanSnapshot) {
        state.nativeSnapshot = cleanSnapshot;
      } else {
        delete state.nativeSnapshot;
      }
    }
    const msg: WindowSyncMessage = {
      channel: WINDOW_SYNC_CHANNEL,
      senderId: this.senderId,
      ts: Date.now(),
      kind: 'sync',
      windowId,
      state,
    };
    try {
      this.channel.postMessage(msg);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Subscribe to incoming `halosight-window-sync` messages from companion windows.
   */
  onSyncMessage(
    listener: (state: Partial<WindowSyncState>, msg: WindowSyncMessage) => void,
  ): () => void {
    this.syncListeners.add(listener);
    return () => {
      this.syncListeners.delete(listener);
    };
  }

  private handleIncomingChannelMessage(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as Partial<WindowSyncMessage>;
    if (msg.channel !== WINDOW_SYNC_CHANNEL) return;
    if (!msg.senderId || msg.senderId === this.senderId) return;

    if (msg.kind === 'hello') {
      // Reply with current authoritative state so newly popped-out windows sync immediately
      if (this.channel) {
        try {
          this.channel.postMessage({
            channel: WINDOW_SYNC_CHANNEL,
            senderId: this.senderId,
            ts: Date.now(),
            kind: 'ack',
            state: captureStoreSyncState(),
          } satisfies WindowSyncMessage);
        } catch {
          // Ignore channel post errors
        }
      }
      return;
    }

    if (msg.kind === 'popout-closed') {
      const targetId = typeof msg.windowId === 'string' ? normalizeWindowId(msg.windowId) : null;
      if (targetId) {
        const directWin = this.windows.get(targetId);
        const toolkitKey = targetId.startsWith('toolkit-') ? targetId.slice('toolkit-'.length) : null;
        if (directWin) {
          directWin.poppedOut = false;
          directWin.popupRef = null;
        } else if (toolkitKey) {
          for (const win of this.windows.values()) {
            if (win.toolkitId === toolkitKey) {
              win.poppedOut = false;
              win.popupRef = null;
            }
          }
        }
      }
      const typedMsg = msg as WindowSyncMessage;
      for (const listener of this.syncListeners) {
        try {
          listener(msg.state ?? {}, typedMsg);
        } catch {
          // Isolate listener failures
        }
      }
      return;
    }

    if ((msg.kind === 'sync' || msg.kind === 'ack') && msg.state && typeof msg.state === 'object') {
      if (this.shouldSyncStore) {
        const objSeq = ++this.syncObjectSeq;
        this.runWithRemoteSyncGuard(() => {
          applyIncomingSyncStateToStore(msg.state!, {
            applyWithGuard: (fn) => this.runWithRemoteSyncGuard(fn),
            isStaleObjectSync: () => this.disposed || objSeq !== this.syncObjectSeq,
          });
        });
      }
      const typedMsg = msg as WindowSyncMessage;
      for (const listener of this.syncListeners) {
        try {
          listener(msg.state, typedMsg);
        } catch {
          // Isolate listener failures
        }
      }
    }
  }

  private ensureDomLayer(): HTMLElement | null {
    const root = this.mountContainer();
    if (!root || typeof document === 'undefined') return null;

    if (!this.layerEl || !this.layerEl.isConnected) {
      const layer = document.createElement('div');
      layer.className = 'cgs-fw-layer';
      layer.id = 'cgs-floating-window-layer';
      layer.setAttribute('data-floating-window-layer', 'true');
      root.appendChild(layer);
      this.layerEl = layer;
    }

    if (!this.dockEl || !this.dockEl.isConnected) {
      const dock = document.createElement('div');
      dock.className = 'cgs-fw-dock';
      dock.id = 'cgs-floating-dock';
      dock.setAttribute('role', 'toolbar');
      dock.setAttribute('aria-label', 'Floating windows dock');
      dock.hidden = true;
      root.appendChild(dock);
      this.dockEl = dock;
    }

    if (!this.keydownBound && typeof document !== 'undefined') {
      document.addEventListener('keydown', this.onGlobalKeydown, false);
      this.keydownBound = true;
    }

    if (!this.resizeBound && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', this.onViewportResize);
      this.resizeBound = true;
    }

    return this.layerEl;
  }

  private renderDock(): void {
    if (!this.dockEl) return;
    const all = Array.from(this.windows.values());
    const minimized = all.filter((w) => w.minimized);
    const visibleCount = all.length - minimized.length;

    if (minimized.length === 0 && visibleCount < 2) {
      this.dockEl.hidden = true;
      this.dockEl.innerHTML = '';
      this.dockPillEls.clear();
      this.dockTileBtn = null;
      return;
    }

    this.dockEl.hidden = false;

    const minimizedIds = new Set(minimized.map((w) => w.id));
    for (const [id, pill] of this.dockPillEls.entries()) {
      if (!minimizedIds.has(id)) {
        pill.remove();
        this.dockPillEls.delete(id);
      }
    }

    if (visibleCount >= 2) {
      if (!this.dockTileBtn) {
        const tileBtn = document.createElement('button');
        tileBtn.type = 'button';
        tileBtn.className = 'cgs-fw-dock-action';
        tileBtn.dataset.action = 'tile-all-windows';
        tileBtn.setAttribute('aria-label', 'Tile all open floating windows');
        tileBtn.setAttribute('data-tooltip', 'Tile all open floating windows side-by-side');
        tileBtn.addEventListener('click', () => {
          this.tileAll('auto');
        });
        this.dockTileBtn = tileBtn;
      }
      const nextTileLabel = visibleCount === 2 ? 'Tile Left / Right' : 'Tile 2x2 Grid';
      if (this.dockTileBtn.textContent !== nextTileLabel) {
        this.dockTileBtn.textContent = nextTileLabel;
      }
      if (this.dockTileBtn.parentNode !== this.dockEl) {
        this.dockEl.appendChild(this.dockTileBtn);
      }
    } else if (this.dockTileBtn) {
      this.dockTileBtn.remove();
      this.dockTileBtn = null;
    }

    for (const win of minimized) {
      let pill = this.dockPillEls.get(win.id);
      if (!pill) {
        pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'cgs-fw-dock-pill';
        pill.dataset.action = 'restore-window';
        pill.dataset.windowId = win.id;
        pill.addEventListener('click', () => {
          this.restoreWindow(win.id);
        });
        this.dockPillEls.set(win.id, pill);
      }
      const ariaLabel = `Restore ${win.title} window`;
      if (pill.getAttribute('aria-label') !== ariaLabel) {
        pill.setAttribute('aria-label', ariaLabel);
      }
      const tooltip = `Restore ${win.title}`;
      if (pill.getAttribute('data-tooltip') !== tooltip) {
        pill.setAttribute('data-tooltip', tooltip);
      }
      if (pill.textContent !== win.title) {
        pill.textContent = win.title;
      }
      if (pill.parentNode !== this.dockEl) {
        if (this.dockTileBtn && this.dockTileBtn.parentNode === this.dockEl && typeof this.dockEl.insertBefore === 'function') {
          this.dockEl.insertBefore(pill, this.dockTileBtn);
        } else {
          this.dockEl.appendChild(pill);
        }
      }
    }
  }

  /**
   * Open a new floating workbench window, or focus and restore it if an open
   * window with the same `id` already exists.
   */
  openWindow(options: OpenFloatingWindowOptions): FloatingWindowHandle {
    const id = normalizeWindowId(options.id) ?? `fw-${++this.idSeq}`;
    const existing = this.windows.get(id);
    if (existing) {
      if (existing.minimized) {
        this.restoreWindow(id);
      } else {
        this.focusWindow(id);
      }
      return this.createHandle(existing);
    }

    this.startSync();
    const layer = this.ensureDomLayer();
    const vp = this.getViewport();
    const minWidth = Math.max(
      240,
      Number.isFinite(options.minWidth) ? options.minWidth! : MIN_WINDOW_WIDTH,
    );
    const minHeight = Math.max(
      160,
      Number.isFinite(options.minHeight) ? options.minHeight! : MIN_WINDOW_HEIGHT,
    );
    const defaultRect = computeCascadeRect(
      this.windows.size,
      options.width ?? DEFAULT_WINDOW_WIDTH,
      options.height ?? DEFAULT_WINDOW_HEIGHT,
      vp,
    );
    const rect = clampWindowRect(
      {
        x: options.x ?? defaultRect.x,
        y: options.y ?? defaultRect.y,
        width: options.width ?? defaultRect.width,
        height: options.height ?? defaultRect.height,
      },
      vp,
      minWidth,
      minHeight,
    );

    const winEl = document.createElement('section');
    winEl.className = 'cgs-fw-window';
    winEl.dataset.floatingWindowId = id;
    if (options.toolkitId) {
      winEl.dataset.toolkitId = options.toolkitId;
    }
    winEl.setAttribute('role', 'dialog');
    winEl.setAttribute('aria-modal', 'false');
    const titleId = `cgs-fw-title-${id}`;
    winEl.setAttribute('aria-labelledby', titleId);
    winEl.tabIndex = -1;

    const titlebarEl = document.createElement('header');
    titlebarEl.className = 'cgs-fw-titlebar';
    setElementCursor(titlebarEl, resolveModalHeaderCursor(false));
    titlebarEl.tabIndex = 0;
    titlebarEl.setAttribute('aria-label', `${options.title} window titlebar`);
    titlebarEl.setAttribute(
      'data-tooltip',
      'Drag to move, double-click to maximize, Alt+Arrows to snap',
    );

    const titleGroup = document.createElement('div');
    titleGroup.className = 'cgs-fw-title-group';

    const titleEl = document.createElement('h2');
    titleEl.id = titleId;
    titleEl.className = 'cgs-fw-title';
    titleEl.textContent = options.title;
    titleGroup.appendChild(titleEl);

    if (options.badge) {
      const badgeEl = document.createElement('span');
      badgeEl.className = 'cgs-fw-badge';
      badgeEl.textContent = options.badge;
      titleGroup.appendChild(badgeEl);
    }

    const controlsEl = document.createElement('div');
    controlsEl.className = 'cgs-fw-controls';

    const makeCtrlBtn = (
      action: string,
      icon: Parameters<typeof ctrlSvg>[0],
      label: string,
      tooltip: string,
      extraClass = '',
    ): HTMLButtonElement => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = extraClass ? `cgs-fw-ctrl-btn ${extraClass}` : 'cgs-fw-ctrl-btn';
      btn.dataset.action = action;
      btn.setAttribute('aria-label', label);
      btn.setAttribute('data-tooltip', tooltip);
      btn.innerHTML = ctrlSvg(icon);
      return btn;
    };

    const snapLeftBtn = makeCtrlBtn('snap-left', 'snap-left', 'Snap Left Half', 'Snap Left Half (Alt+Left)');
    const snapRightBtn = makeCtrlBtn('snap-right', 'snap-right', 'Snap Right Half', 'Snap Right Half (Alt+Right)');
    const tileGridBtn = makeCtrlBtn('tile-grid', 'tile-grid', 'Tile 2x2 Grid', 'Tile all windows into 2x2 Grid');
    const canPopOut = Boolean(options.toolkitId || options.popOutUrl);
    const popOutBtn = canPopOut
      ? makeCtrlBtn(
          'pop-out',
          'popout',
          `Pop out ${options.title} to separate window`,
          'Pop out to synchronized companion browser window',
          'is-popout',
        )
      : null;
    const minBtn = makeCtrlBtn('minimize', 'minimize', `Minimize ${options.title}`, 'Minimize to dock pill');
    const maxBtn = makeCtrlBtn('maximize', 'maximize', `Maximize ${options.title}`, 'Maximize or restore window');
    const closeBtn = makeCtrlBtn(
      'close',
      'close',
      `Close ${options.title}`,
      'Close floating window (Esc)',
      'is-close',
    );

    controlsEl.appendChild(snapLeftBtn);
    controlsEl.appendChild(snapRightBtn);
    controlsEl.appendChild(tileGridBtn);
    if (popOutBtn) {
      controlsEl.appendChild(popOutBtn);
    }
    controlsEl.appendChild(minBtn);
    controlsEl.appendChild(maxBtn);
    controlsEl.appendChild(closeBtn);

    titlebarEl.appendChild(titleGroup);
    titlebarEl.appendChild(controlsEl);

    const bodyEl = document.createElement('div');
    bodyEl.className = options.flushBody ? 'cgs-fw-body is-flush' : 'cgs-fw-body';
    if (typeof options.content === 'string') {
      bodyEl.textContent = options.content;
    } else if (options.content) {
      bodyEl.appendChild(options.content);
    }

    winEl.appendChild(titlebarEl);
    winEl.appendChild(bodyEl);

    const cleanupFns: Array<() => void> = [];

    const internal: InternalFloatingWindow = {
      id,
      title: options.title,
      badge: options.badge,
      toolkitId: options.toolkitId,
      popOutUrl: options.popOutUrl,
      dismissOnEscape: options.dismissOnEscape !== false,
      el: winEl,
      titlebarEl,
      titleEl,
      bodyEl,
      rect,
      restoreRect: { ...rect },
      minWidth,
      minHeight,
      zIndex: ++this.topZIndex,
      minimized: false,
      maximized: false,
      poppedOut: false,
      popupRef: null,
      restoreOnClose: false,
      previousFocus:
        typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null,
      onClose: options.onClose,
      onDock: options.onDock,
      onFocus: options.onFocus,
      onPopOut: options.onPopOut,
      cleanupFns,
    };

    const downEvent = this.usesPointerEvents() ? 'pointerdown' : 'mousedown';

    // 8-edge/corner resize handles
    for (const dir of RESIZE_DIRECTIONS) {
      const handle = document.createElement('div');
      handle.className = `cgs-fw-resize-handle cgs-fw-resize-${dir}`;
      handle.dataset.resizeDir = dir;
      handle.setAttribute('aria-hidden', 'true');
      const onResizeStart = (ev: MouseEvent | PointerEvent) => {
        if ('button' in ev && ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        this.beginResize(internal, dir, ev.clientX, ev.clientY);
      };
      handle.addEventListener(downEvent, onResizeStart as EventListener);
      winEl.appendChild(handle);
    }

    // Focus stacking on pointer down anywhere inside window
    const onWindowPointerDown = (ev: MouseEvent | PointerEvent) => {
      const target = ev.target as HTMLElement | null;
      const isInteractive = Boolean(
        target &&
          typeof target.closest === 'function' &&
          target.closest('button, input, select, textarea, a[href], [tabindex]:not(.cgs-fw-window)'),
      );
      this.focusWindow(id, { focusDom: !isInteractive });
    };
    winEl.addEventListener(downEvent, onWindowPointerDown as EventListener);

    // Drag by titlebar
    const onTitlebarStart = (ev: MouseEvent | PointerEvent) => {
      if ('button' in ev && ev.button !== 0) return;
      const target = ev.target as HTMLElement | null;
      if (target && typeof target.closest === 'function' && target.closest('button')) return;
      ev.preventDefault();
      this.focusWindow(id);
      this.beginDrag(internal, ev.clientX, ev.clientY);
    };
    titlebarEl.addEventListener(downEvent, onTitlebarStart as EventListener);

    // Double-click titlebar to maximize/restore
    titlebarEl.addEventListener('dblclick', (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target && typeof target.closest === 'function' && target.closest('button')) return;
      this.toggleMaximize(id);
    });

    // Keyboard accessibility on titlebar: Alt+Arrows snap/max/min, Arrows nudge
    titlebarEl.addEventListener('keydown', (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target && typeof target.closest === 'function' && target.closest('button')) return;
      if (ev.altKey) {
        if (ev.key === 'ArrowLeft') {
          ev.preventDefault();
          this.snapWindow(id, 'left');
        } else if (ev.key === 'ArrowRight') {
          ev.preventDefault();
          this.snapWindow(id, 'right');
        } else if (ev.key === 'ArrowUp') {
          ev.preventDefault();
          this.toggleMaximize(id);
        } else if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          this.minimizeWindow(id);
        }
        return;
      }

      if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight' || ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
        if (internal.maximized) return;
        ev.preventDefault();
        const step = ev.shiftKey ? KEYBOARD_NUDGE_STEP * 2 : KEYBOARD_NUDGE_STEP;
        const dx = ev.key === 'ArrowLeft' ? -step : ev.key === 'ArrowRight' ? step : 0;
        const dy = ev.key === 'ArrowUp' ? -step : ev.key === 'ArrowDown' ? step : 0;
        internal.rect = computeDragRect(internal.rect, dx, dy, this.getViewport(), internal.minWidth, internal.minHeight);
        internal.restoreRect = { ...internal.rect };
        this.applyWindowGeometry(internal);
      }
    });

    // Titlebar control buttons
    snapLeftBtn.addEventListener('click', () => this.snapWindow(id, 'left'));
    snapRightBtn.addEventListener('click', () => this.snapWindow(id, 'right'));
    tileGridBtn.addEventListener('click', () => this.tileAll('grid-2x2'));
    popOutBtn?.addEventListener('click', () => this.popOutWindow(id));
    minBtn.addEventListener('click', () => this.minimizeWindow(id));
    maxBtn.addEventListener('click', () => this.toggleMaximize(id));
    closeBtn.addEventListener('click', () => this.closeWindow(id));

    this.windows.set(id, internal);
    this.applyWindowGeometry(internal);
    layer?.appendChild(winEl);
    this.focusWindow(id);
    this.renderDock();

    return this.createHandle(internal);
  }

  /**
   * Detach an existing DOM element into a floating window while leaving an
   * anchor comment in its original location so `dockWindow(id)` restores it cleanly.
   */
  floatElement(element: HTMLElement, options: FloatElementOptions): FloatingWindowHandle {
    const existingId = normalizeWindowId(options.id);
    if (existingId && this.windows.has(existingId)) {
      const existing = this.windows.get(existingId)!;
      if (existing.minimized) {
        this.restoreWindow(existingId);
      } else {
        this.focusWindow(existingId);
      }
      return this.createHandle(existing);
    }

    for (const existing of this.windows.values()) {
      if (existing.floatedEl === element) {
        if (existing.minimized) {
          this.restoreWindow(existing.id);
        } else {
          this.focusWindow(existing.id);
        }
        return this.createHandle(existing);
      }
    }

    let anchorNode: Comment | undefined;
    if (typeof document !== 'undefined' && element.parentNode && typeof document.createComment === 'function') {
      anchorNode = document.createComment(`cgs-fw-anchor:${options.id ?? options.title}`);
      element.parentNode.insertBefore(anchorNode, element);
    }

    const handle = this.openWindow({
      ...options,
      content: element,
    });

    const internal = this.windows.get(handle.id);
    if (internal) {
      internal.floatedEl = element;
      internal.anchorNode = anchorNode;
      internal.restoreOnClose = options.restoreOnClose !== false;

      // Add a "Dock Back" control button before Minimize
      const controls = internal.titlebarEl.querySelector('.cgs-fw-controls');
      const minBtn = controls?.querySelector('[data-action="minimize"]') ?? null;
      if (controls) {
        const dockBtn = document.createElement('button');
        dockBtn.type = 'button';
        dockBtn.className = 'cgs-fw-ctrl-btn';
        dockBtn.dataset.action = 'dock';
        dockBtn.setAttribute('aria-label', `Dock ${internal.title} back into workbench`);
        dockBtn.setAttribute('data-tooltip', 'Dock window back to original pane');
        dockBtn.innerHTML = ctrlSvg('dock');
        dockBtn.addEventListener('click', () => this.dockWindow(internal.id));
        if (minBtn && typeof controls.insertBefore === 'function') {
          controls.insertBefore(dockBtn, minBtn);
        } else {
          controls.appendChild(dockBtn);
        }
      }
    }

    return handle;
  }

  /**
   * Dock a floating window back to its original DOM anchor (if floated via
   * `floatElement`) and close the floating shell.
   */
  dockWindow(id: string): boolean {
    const win = this.windows.get(id);
    if (!win) return false;
    this.restoreFloatedElementToAnchor(win);
    win.onDock?.(id);
    return this.closeWindow(id, { skipRestoreElement: true });
  }

  private restoreFloatedElementToAnchor(win: InternalFloatingWindow): void {
    if (!win.floatedEl) return;
    if (win.anchorNode && win.anchorNode.parentNode) {
      win.anchorNode.parentNode.insertBefore(win.floatedEl, win.anchorNode);
      win.anchorNode.parentNode.removeChild(win.anchorNode);
    } else if (win.floatedEl.parentNode === win.bodyEl) {
      win.bodyEl.removeChild(win.floatedEl);
    }
    win.floatedEl = undefined;
    win.anchorNode = undefined;
  }

  /**
   * Tile all non-minimized floating windows into Left/Right halves or a 2x2 Grid.
   */
  tileAll(layout: TileLayout = 'auto'): FloatingWindowRect[] {
    const visible = Array.from(this.windows.values())
      .filter((w) => !w.minimized)
      .sort((a, b) => a.zIndex - b.zIndex);
    if (visible.length === 0) return [];

    const rects = computeTileLayoutRects(visible.length, layout, this.getViewport());
    visible.forEach((win, idx) => {
      const target = rects[idx];
      win.maximized = false;
      win.el.classList.remove('is-maximized');
      win.rect = { ...target };
      win.restoreRect = { ...target };
      this.syncMaximizeButton(win);
      this.applyWindowGeometry(win);
    });
    this.renderDock();
    return rects;
  }

  /**
   * Snap a single window to Left Half, Right Half, 2x2 quadrant, or Maximize.
   */
  snapWindow(id: string, zone: SnapZone): FloatingWindowRect | null {
    const win = this.windows.get(id);
    if (!win) return null;
    if (this.activeInteraction?.winId === id) {
      this.detachActiveInteraction();
    }
    if (win.minimized) {
      win.minimized = false;
      win.el.classList.remove('is-minimized');
    }
    if (!win.maximized && zone === 'maximize') {
      win.restoreRect = { ...win.rect };
    }
    const next = computeSnapRect(zone, this.getViewport(), win.minWidth, win.minHeight);
    win.rect = next;
    win.maximized = zone === 'maximize';
    win.el.classList.toggle('is-maximized', win.maximized);
    if (!win.maximized) {
      win.restoreRect = { ...next };
    }
    this.syncMaximizeButton(win);
    this.applyWindowGeometry(win);
    this.focusWindow(id);
    this.renderDock();
    return { ...next };
  }

  /**
   * Toggle maximize / restore for a floating window.
   */
  toggleMaximize(id: string): boolean {
    const win = this.windows.get(id);
    if (!win) return false;
    if (this.activeInteraction?.winId === id) {
      this.detachActiveInteraction();
    }
    if (win.minimized) {
      win.minimized = false;
      win.el.classList.remove('is-minimized');
    }

    if (win.maximized) {
      win.maximized = false;
      win.rect = clampWindowRect(win.restoreRect, this.getViewport(), win.minWidth, win.minHeight);
      win.el.classList.remove('is-maximized');
    } else {
      win.restoreRect = { ...win.rect };
      win.maximized = true;
      win.rect = computeSnapRect('maximize', this.getViewport(), win.minWidth, win.minHeight);
      win.el.classList.add('is-maximized');
    }

    this.syncMaximizeButton(win);
    this.applyWindowGeometry(win);
    this.focusWindow(id);
    this.renderDock();
    return win.maximized;
  }

  private syncMaximizeButton(win: InternalFloatingWindow): void {
    const maxBtn = win.titlebarEl.querySelector<HTMLButtonElement>('[data-action="maximize"]');
    if (!maxBtn) return;
    maxBtn.innerHTML = ctrlSvg(win.maximized ? 'restore' : 'maximize');
    maxBtn.setAttribute(
      'aria-label',
      win.maximized ? `Restore ${win.title}` : `Maximize ${win.title}`,
    );
    maxBtn.setAttribute(
      'data-tooltip',
      win.maximized ? 'Restore window size' : 'Maximize window',
    );
  }

  /**
   * Minimize a floating window into the bottom floating dock pill bar.
   */
  minimizeWindow(id: string): boolean {
    const win = this.windows.get(id);
    if (!win || win.minimized) return false;
    if (this.activeInteraction?.winId === id) {
      this.detachActiveInteraction();
    }
    win.minimized = true;
    win.el.classList.add('is-minimized');
    win.el.classList.remove('is-focused');
    win.el.dataset.focused = 'false';

    const wasFocused = this.focusedId === id;
    if (wasFocused) {
      this.focusedId = null;
    }

    this.renderDock();

    if (wasFocused) {
      const nextTop = this.findTopVisibleWindow();
      if (nextTop) {
        this.focusWindow(nextTop.id);
      } else {
        const dockPill = this.dockEl?.querySelector<HTMLButtonElement>(
          `[data-action="restore-window"][data-window-id="${id}"]`,
        );
        const fallbackTarget = isRestorableFocusTarget(dockPill ?? null)
          ? dockPill!
          : isRestorableFocusTarget(win.previousFocus)
            ? win.previousFocus
            : null;
        if (fallbackTarget) {
          try {
            fallbackTarget.focus({ preventScroll: true });
          } catch {
            // Ignore focus errors in non-interactive environments
          }
        }
      }
    }
    return true;
  }

  /**
   * Restore a minimized floating window from the bottom dock pill bar.
   */
  restoreWindow(id: string): boolean {
    const win = this.windows.get(id);
    if (!win) return false;
    if (this.activeInteraction?.winId === id) {
      this.detachActiveInteraction();
    }
    win.minimized = false;
    win.el.classList.remove('is-minimized');
    const vp = this.getViewport();
    win.rect = win.maximized
      ? computeSnapRect('maximize', vp, win.minWidth, win.minHeight)
      : clampWindowRect(win.rect, vp, win.minWidth, win.minHeight);
    this.applyWindowGeometry(win);
    this.focusWindow(id);
    this.renderDock();
    return true;
  }

  /**
   * Bring a window to the top of the z-index stack, mark it focused, and
   * transfer DOM focus into the window so keyboard shortcuts work immediately.
   */
  focusWindow(id: string, opts?: { focusDom?: boolean }): boolean {
    const win = this.windows.get(id);
    if (!win || win.minimized) return false;

    for (const other of this.windows.values()) {
      const isTarget = other.id === id;
      other.el.classList.toggle('is-focused', isTarget);
      other.el.dataset.focused = isTarget ? 'true' : 'false';
    }

    if (this.focusedId !== id || win.zIndex < this.topZIndex) {
      win.zIndex = ++this.topZIndex;
      win.el.style.zIndex = String(win.zIndex);
      if (this.topZIndex >= BASE_FLOATING_Z_INDEX + MAX_FLOATING_Z_INDEX_SPAN) {
        this.normalizeZIndices();
      }
    }
    this.focusedId = id;

    if (opts?.focusDom !== false) {
      this.transferDomFocusToWindow(win);
    }

    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('cgs:floating-window-activated', { detail: { id } }));
    }

    win.onFocus?.(id);
    return true;
  }

  private transferDomFocusToWindow(win: InternalFloatingWindow): void {
    if (typeof document === 'undefined') return;
    const active = document.activeElement;
    if (
      active &&
      typeof win.el.contains === 'function' &&
      win.el.contains(active as Node)
    ) {
      return;
    }
    const target = win.titlebarEl.isConnected ? win.titlebarEl : win.el;
    if (typeof target.focus === 'function') {
      try {
        target.focus({ preventScroll: true });
      } catch {
        // Ignore focus errors in non-interactive environments
      }
    }
  }

  /**
   * One-click Pop Out to a separate synchronized browser window using
   * `window.open` + `BroadcastChannel('halosight-window-sync')`.
   */
  popOutWindow(id: string, opts: PopOutWindowOptions = {}): Window | null {
    const win = this.windows.get(id);
    if (!win) return null;

    this.startSync();
    const syncState = captureStoreSyncState();
    const url = buildPopOutUrl({
      windowId: win.id,
      toolkitId: win.toolkitId,
      customUrl: opts.url ?? win.popOutUrl,
      syncState,
    });
    const width = Math.max(640, Math.round(opts.width ?? Math.max(win.rect.width, 960)));
    const height = Math.max(480, Math.round(opts.height ?? Math.max(win.rect.height, 720)));
    const target = `halosight-popout-${win.toolkitId ?? win.id}`;
    // Omit `noopener` from features so popup blockers returning `null` are
    // distinguishable from opened windows and `popupRef.closed` works; sever
    // `popup.opener = null` immediately after opening (matching WorkspaceRouter).
    const features = `popup=yes,width=${width},height=${height},resizable=yes,scrollbars=yes`;

    let opened = false;
    let popup: Window | null = null;
    if (
      this.hasCustomWindowOpener ||
      (typeof window !== 'undefined' && typeof window.open === 'function')
    ) {
      try {
        const own = new URL(url, window.location?.href ?? 'http://localhost/');
        own.searchParams.set(WINDOW_GROUP_PARAM, WINDOW_GROUP);
        popup = this.windowOpener(own.toString(), target, features);
        if (popup && !isPopupClosed(popup)) {
          try {
            popup.opener = null;
          } catch {
            // Ignore restricted opener setter errors
          }
          opened = true;
        } else {
          popup = null;
          opened = false;
        }
      } catch {
        popup = null;
        opened = false;
      }
    }
    if (opened) {
      win.poppedOut = true;
      win.popupRef = popup;
      this.broadcastSyncState(syncState, win.id);
      if (opts.closeFloatingOnSuccess) {
        this.closeWindow(id);
      }
    }
    win.onPopOut?.(id, popup, opened);
    return popup;
  }

  /**
   * Close a floating window, cleaning up listeners and restoring focus if needed.
   */
  closeWindow(id: string, opts?: { skipRestoreElement?: boolean }): boolean {
    const win = this.windows.get(id);
    if (!win) return false;

    if (this.activeInteraction?.winId === id) {
      this.detachActiveInteraction();
    }

    win.poppedOut = false;
    win.popupRef = null;
    const prevFocus = win.previousFocus;
    win.previousFocus = null;

    for (const fn of win.cleanupFns) {
      try {
        fn();
      } catch {
        // Ignore cleanup errors
      }
    }
    win.cleanupFns = [];

    if (!opts?.skipRestoreElement && win.restoreOnClose && win.floatedEl) {
      this.restoreFloatedElementToAnchor(win);
    }

    this.windows.delete(id);
    if (this.windows.size === 0) {
      this.topZIndex = BASE_FLOATING_Z_INDEX;
    }
    if (typeof win.el.remove === 'function') {
      win.el.remove();
    } else if (win.el.parentNode) {
      win.el.parentNode.removeChild(win.el);
    }

    this.renderDock();

    if (this.focusedId === id) {
      this.focusedId = null;
      const nextTop = this.findTopVisibleWindow();
      if (nextTop) {
        this.focusWindow(nextTop.id);
      } else {
        const dockPill = this.dockEl?.querySelector<HTMLButtonElement>(
          '[data-action="restore-window"]',
        );
        const fallback = isRestorableFocusTarget(prevFocus)
          ? prevFocus
          : isRestorableFocusTarget(dockPill ?? null)
            ? dockPill!
            : null;
        if (fallback) {
          try {
            fallback.focus({ preventScroll: true });
          } catch {
            // Ignore focus errors in non-interactive environments
          }
        }
      }
    }

    win.onClose?.(id);
    return true;
  }

  /**
   * Close the topmost focused floating window on Escape.
   * Returns true if a floating window handled and closed on Escape.
   */
  handleEscape(ev?: KeyboardEvent): boolean {
    if (ev?.defaultPrevented) return false;
    if (ev && isPtyShellTarget(ev.target)) return false;
    // Yield to any exclusive modal backdrop, modal dialog, open menu dropdown, or non-modal drawer
    if (hasOpenModalOverlay() || hasOpenMenuOrNonModalDrawer()) {
      return false;
    }

    const top = this.findTopVisibleWindow();
    if (!top || !top.dismissOnEscape) return false;

    if (ev) {
      consumeEscapeEvent(ev);
    }
    return this.closeWindow(top.id);
  }

  /**
   * List snapshots of all active floating windows sorted by z-index ascending.
   */
  listWindows(): FloatingWindowSnapshot[] {
    return Array.from(this.windows.values())
      .sort((a, b) => a.zIndex - b.zIndex)
      .map((w) => this.toSnapshot(w));
  }

  /**
   * Get a single window's snapshot by id.
   */
  getWindow(id: string): FloatingWindowSnapshot | null {
    const win = this.windows.get(id);
    return win ? this.toSnapshot(win) : null;
  }

  /**
   * Close all floating windows.
   */
  closeAll(): number {
    const ids = Array.from(this.windows.keys());
    let closed = 0;
    for (const id of ids) {
      if (this.closeWindow(id)) closed += 1;
    }
    return closed;
  }

  /**
   * Fully dispose manager resources, DOM layers, global listeners, and BroadcastChannel.
   */
  dispose(): void {
    this.disposed = true;
    ++this.syncObjectSeq;
    this.detachActiveInteraction();
    this.closeAll();
    this.stopSync();
    this.syncListeners.clear();
    if (this.keydownBound && typeof document !== 'undefined') {
      document.removeEventListener('keydown', this.onGlobalKeydown, false);
      this.keydownBound = false;
    }
    if (this.resizeBound && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', this.onViewportResize);
      this.resizeBound = false;
    }
    this.dockPillEls.clear();
    this.dockTileBtn = null;
    if (this.layerEl) {
      if (typeof this.layerEl.remove === 'function') this.layerEl.remove();
      this.layerEl = null;
    }
    if (this.dockEl) {
      if (typeof this.dockEl.remove === 'function') this.dockEl.remove();
      this.dockEl = null;
    }
    this.topZIndex = BASE_FLOATING_Z_INDEX;
    this.focusedId = null;
  }

  private findTopVisibleWindow(): InternalFloatingWindow | null {
    let best: InternalFloatingWindow | null = null;
    for (const win of this.windows.values()) {
      if (win.minimized) continue;
      if (!best || win.zIndex > best.zIndex) {
        best = win;
      }
    }
    return best;
  }

  private applyWindowGeometry(win: InternalFloatingWindow): void {
    win.el.style.left = `${win.rect.x}px`;
    win.el.style.top = `${win.rect.y}px`;
    win.el.style.width = `${win.rect.width}px`;
    win.el.style.height = `${win.rect.height}px`;
    win.el.style.zIndex = String(win.zIndex);
  }

  private usesPointerEvents(): boolean {
    return (
      typeof PointerEvent !== 'undefined' ||
      (typeof window !== 'undefined' && 'onpointerdown' in window) ||
      typeof MouseEvent === 'undefined'
    );
  }

  private normalizeZIndices(): void {
    const sorted = Array.from(this.windows.values()).sort((a, b) => a.zIndex - b.zIndex);
    let nextZ = BASE_FLOATING_Z_INDEX;
    for (const win of sorted) {
      win.zIndex = ++nextZ;
      win.el.style.zIndex = String(win.zIndex);
    }
    this.topZIndex = nextZ;
  }

  private detachActiveInteraction(): void {
    const current = this.activeInteraction;
    if (!current) return;
    this.activeInteraction = null;
    current.finish();
  }

  private beginDrag(win: InternalFloatingWindow, startX: number, startY: number): void {
    if (!Number.isFinite(startX) || !Number.isFinite(startY)) return;
    this.detachActiveInteraction();
    let pendingUnmaximize = win.maximized;
    let startRect = { ...win.rect };
    if (!pendingUnmaximize) {
      win.el.classList.add('is-dragging');
      setElementCursor(win.titlebarEl, resolveModalHeaderCursor(true));
      lockGlobalCursor('grabbing');
    }
    const usePointer = this.usesPointerEvents();

    const onMove = (ev: MouseEvent | PointerEvent) => {
      if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (pendingUnmaximize) {
        if (Math.hypot(dx, dy) < DRAG_UNMAXIMIZE_THRESHOLD_PX) {
          return;
        }
        pendingUnmaximize = false;
        win.maximized = false;
        win.el.classList.remove('is-maximized');
        win.el.classList.add('is-dragging');
        setElementCursor(win.titlebarEl, resolveModalHeaderCursor(true));
        lockGlobalCursor('grabbing');
        win.rect = clampWindowRect(
          {
            x: Math.round(startX - win.restoreRect.width / 2),
            y: win.rect.y,
            width: win.restoreRect.width,
            height: win.restoreRect.height,
          },
          this.getViewport(),
          win.minWidth,
          win.minHeight,
        );
        startRect = { ...win.rect };
        this.syncMaximizeButton(win);
        this.applyWindowGeometry(win);
      }
      win.rect = computeDragRect(
        startRect,
        dx,
        dy,
        this.getViewport(),
        win.minWidth,
        win.minHeight,
      );
      win.restoreRect = { ...win.rect };
      this.applyWindowGeometry(win);
    };

    const detach = () => {
      win.el.classList.remove('is-dragging');
      setElementCursor(win.titlebarEl, resolveModalHeaderCursor(false));
      lockGlobalCursor(null);
      if (this.activeInteraction?.finish === detach) {
        this.activeInteraction = null;
      }
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        if (usePointer) {
          window.removeEventListener('pointermove', onMove as EventListener);
          window.removeEventListener('pointerup', detach);
          window.removeEventListener('pointercancel', detach);
        } else {
          window.removeEventListener('mousemove', onMove as EventListener);
          window.removeEventListener('mouseup', detach);
        }
        window.removeEventListener('blur', detach);
      }
      const idx = win.cleanupFns.indexOf(detach);
      if (idx !== -1) win.cleanupFns.splice(idx, 1);
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      if (usePointer) {
        window.addEventListener('pointermove', onMove as EventListener);
        window.addEventListener('pointerup', detach);
        window.addEventListener('pointercancel', detach);
      } else {
        window.addEventListener('mousemove', onMove as EventListener);
        window.addEventListener('mouseup', detach);
      }
      window.addEventListener('blur', detach);
    }
    this.activeInteraction = { winId: win.id, finish: detach };
    win.cleanupFns.push(detach);
  }

  private beginResize(
    win: InternalFloatingWindow,
    direction: ResizeDirection,
    startX: number,
    startY: number,
  ): void {
    if (win.maximized) return;
    if (!Number.isFinite(startX) || !Number.isFinite(startY)) return;
    this.detachActiveInteraction();
    this.focusWindow(win.id);
    const startRect = { ...win.rect };
    win.el.classList.add('is-resizing');
    const usePointer = this.usesPointerEvents();

    const onMove = (ev: MouseEvent | PointerEvent) => {
      if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
      win.rect = computeResizeRect(
        startRect,
        direction,
        ev.clientX - startX,
        ev.clientY - startY,
        this.getViewport(),
        win.minWidth,
        win.minHeight,
      );
      win.restoreRect = { ...win.rect };
      this.applyWindowGeometry(win);
    };

    const detach = () => {
      win.el.classList.remove('is-resizing');
      if (this.activeInteraction?.finish === detach) {
        this.activeInteraction = null;
      }
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        if (usePointer) {
          window.removeEventListener('pointermove', onMove as EventListener);
          window.removeEventListener('pointerup', detach);
          window.removeEventListener('pointercancel', detach);
        } else {
          window.removeEventListener('mousemove', onMove as EventListener);
          window.removeEventListener('mouseup', detach);
        }
        window.removeEventListener('blur', detach);
      }
      const idx = win.cleanupFns.indexOf(detach);
      if (idx !== -1) win.cleanupFns.splice(idx, 1);
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      if (usePointer) {
        window.addEventListener('pointermove', onMove as EventListener);
        window.addEventListener('pointerup', detach);
        window.addEventListener('pointercancel', detach);
      } else {
        window.addEventListener('mousemove', onMove as EventListener);
        window.addEventListener('mouseup', detach);
      }
      window.addEventListener('blur', detach);
    }
    this.activeInteraction = { winId: win.id, finish: detach };
    win.cleanupFns.push(detach);
  }

  private toSnapshot(w: InternalFloatingWindow): FloatingWindowSnapshot {
    if (w.poppedOut && isPopupClosed(w.popupRef)) {
      w.poppedOut = false;
      w.popupRef = null;
    }
    return {
      id: w.id,
      title: w.title,
      badge: w.badge,
      toolkitId: w.toolkitId,
      rect: { ...w.rect },
      zIndex: w.zIndex,
      minimized: w.minimized,
      maximized: w.maximized,
      focused: this.focusedId === w.id && !w.minimized,
      dockedSource: Boolean(w.floatedEl),
      poppedOut: w.poppedOut,
    };
  }

  private createHandle(win: InternalFloatingWindow): FloatingWindowHandle {
    const id = win.id;
    return {
      id,
      el: win.el,
      bodyEl: win.bodyEl,
      focus: () => this.focusWindow(id),
      minimize: () => this.minimizeWindow(id),
      restore: () => this.restoreWindow(id),
      toggleMaximize: () => this.toggleMaximize(id),
      snap: (zone: SnapZone) => this.snapWindow(id, zone),
      dock: () => this.dockWindow(id),
      popOut: (opts?: PopOutWindowOptions) => this.popOutWindow(id, opts),
      close: () => this.closeWindow(id),
      getSnapshot: () => this.getWindow(id),
    };
  }
}

export interface OpenFloatingToolkitOptions {
  onOpenBackendSettings?: (toolkitId: string) => void;
}

/**
 * Open a Dual-Engine Astronomy Toolkit inside a live, store-synchronized
 * floating workbench window so users can float and tile multiple toolkits side-by-side.
 */
export function openFloatingToolkitWindow(
  toolkitId: string,
  manager: FloatingWindowManager = floatingWindowManager,
  opts?: OpenFloatingToolkitOptions,
): FloatingWindowHandle | null {
  const spec = getToolkitById(toolkitId);
  if (!spec) return null;

  const windowId = normalizeWindowId(`toolkit-${spec.id}`) ?? `toolkit-${spec.id}`;
  if (manager.getWindow(windowId)) {
    return manager.openWindow({
      id: windowId,
      title: spec.name,
      badge: spec.externalCodeName,
      toolkitId: spec.id,
    });
  }

  const container = document.createElement('div');
  container.className = 'cgs-fw-toolkit-card';

  const metaEl = document.createElement('div');
  metaEl.className = 'cgs-fw-toolkit-meta';

  const haloKv = document.createElement('div');
  haloKv.className = 'cgs-fw-toolkit-kv';
  const haloLabel = document.createElement('span');
  haloLabel.className = 'cgs-fw-toolkit-kv-label';
  haloLabel.textContent = 'Active Halo';
  const haloValueEl = document.createElement('span');
  haloValueEl.className = 'cgs-fw-toolkit-kv-value';
  haloValueEl.dataset.slot = 'fw-halo';
  haloKv.appendChild(haloLabel);
  haloKv.appendChild(haloValueEl);

  const sightlineKv = document.createElement('div');
  sightlineKv.className = 'cgs-fw-toolkit-kv';
  const sightlineLabel = document.createElement('span');
  sightlineLabel.className = 'cgs-fw-toolkit-kv-label';
  sightlineLabel.textContent = 'Sightline & Colormap';
  const sightlineValueEl = document.createElement('span');
  sightlineValueEl.className = 'cgs-fw-toolkit-kv-value';
  sightlineValueEl.dataset.slot = 'fw-sightline';
  sightlineKv.appendChild(sightlineLabel);
  sightlineKv.appendChild(sightlineValueEl);

  metaEl.appendChild(haloKv);
  metaEl.appendChild(sightlineKv);

  const preEl = document.createElement('pre');
  preEl.className = 'cgs-fw-toolkit-pre';
  preEl.dataset.slot = 'fw-deck';

  const footerEl = document.createElement('div');
  footerEl.className = 'cgs-fw-toolkit-footer';

  const syncBadge = document.createElement('span');
  syncBadge.className = 'cgs-fw-badge';
  const syncDot = document.createElement('span');
  syncDot.className = 'cgs-fw-sync-dot';
  syncDot.setAttribute('aria-hidden', 'true');
  syncBadge.appendChild(syncDot);
  if (typeof document.createTextNode === 'function') {
    syncBadge.appendChild(document.createTextNode('Live Synced'));
  } else {
    syncBadge.textContent = 'Live Synced';
  }

  const engineBadge = document.createElement('span');
  engineBadge.className = 'cgs-fw-badge';
  engineBadge.textContent = spec.nativeEngineLabel;

  const provBtn = document.createElement('button');
  provBtn.type = 'button';
  provBtn.dataset.action = 'open-backend-settings';
  provBtn.dataset.toolkitId = spec.id;
  provBtn.setAttribute('data-action', 'open-backend-settings');
  provBtn.setAttribute('data-toolkit-id', spec.id);

  footerEl.appendChild(syncBadge);
  footerEl.appendChild(engineBadge);
  footerEl.appendChild(provBtn);

  container.appendChild(metaEl);
  container.appendChild(preEl);
  container.appendChild(footerEl);

  const renderContent = () => {
    const st = store.get();
    const obj = st.activeObject;
    const ray = st.ray;
    const deck = generateCanonicalDeckPreview(spec, {
      objectName: obj.name,
      objectId: obj.id,
      scale: st.activeScale,
      redshift: obj.redshift,
      impactB: ray.impactB,
      azimuthDeg: ray.azimuthDeg,
      inclinationDeg: ray.inclinationDeg,
    });
    const prov = resolveToolkitBackendProvenance(
      spec.id,
      getCachedBackendsStatus(),
      settingsStore.get().backendModeByToolkit,
    );
    const provClass = prov.kind === 'native' ? 'is-native' : 'is-preview';

    haloValueEl.textContent = `${obj.name} (z = ${safeFixed(obj.redshift, 2)})`;
    sightlineValueEl.textContent = `b = ${safeFixed(ray.impactB, 1)} ${obj.unit}, ${st.transfer.colormap}`;
    preEl.textContent = deck;

    provBtn.className = `cgs-fw-provenance-pill ${provClass}`;
    provBtn.dataset.provenance = prov.kind;
    provBtn.setAttribute('data-provenance', prov.kind);
    provBtn.setAttribute(
      'aria-label',
      `${spec.name} backend provenance: ${prov.label}. Open Settings Scientific Backends`,
    );
    provBtn.setAttribute('data-tooltip', prov.tooltip);
    provBtn.textContent = prov.label;
  };

  container.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null;
    const btn = target?.closest?.<HTMLButtonElement>('[data-action="open-backend-settings"]');
    if (!btn) return;
    e.stopPropagation();
    opts?.onOpenBackendSettings?.(spec.id);
  });

  renderContent();
  void fetchBackendsStatus();

  const unsub = store.subscribe((_state, changed) => {
    if (
      changed.has('activeObject') ||
      changed.has('activeScale') ||
      changed.has('ray') ||
      changed.has('transfer') ||
      changed.has('theme')
    ) {
      renderContent();
    }
  });
  const unsubBackends = subscribeBackendsStatus(() => {
    renderContent();
  });
  const unsubSettings = settingsStore.subscribe((_next, changed) => {
    if (changed.has('backendModeByToolkit')) {
      renderContent();
    }
  });

  return manager.openWindow({
    id: `toolkit-${spec.id}`,
    title: spec.name,
    badge: spec.externalCodeName,
    toolkitId: spec.id,
    content: container,
    width: 580,
    height: 450,
    onClose: () => {
      unsub();
      unsubBackends();
      unsubSettings();
    },
  });
}

export const floatingWindowManager = new FloatingWindowManager();
