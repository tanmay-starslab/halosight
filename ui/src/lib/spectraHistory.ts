/**
 * Bounded Undo / Redo history stack and pure velocity zoom/pan math for the
 * Spectra Pane (`SpectraPane.ts`).
 *
 * Kept DOM-free so every state transition, deduplication rule, zoom/pan clamp,
 * and keyboard shortcut classification is unit-testable in isolation.
 */

export type SpectraBandFilterValue = 'ALL' | 'UV' | 'EUV' | 'X-ray';
export type SpectraLayoutModeValue = 'grid' | 'stack';

export interface SpectraViewSnapshot {
  /** Lower bound of the visible velocity window (km/s). */
  velMinKms: number;
  /** Upper bound of the visible velocity window (km/s). */
  velMaxKms: number;
  /** Underlying symmetric velocity window half-width from controls (km/s). */
  velWindowKms: number;
  /** Active sightline ID (hosted/local/custom), or null when using free ray sliders. */
  sightlineId: string | null;
  /** Currently inspected/selected ion ID, or null. */
  selectedIonId: string | null;
  /** Active spectral band filter. */
  bandFilter: SpectraBandFilterValue;
  /** Active spectra layout mode. */
  layoutMode: SpectraLayoutModeValue;
}

export interface SpectraShortcutKeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export type SpectraShortcutAction = 'undo' | 'redo' | 'reset-zoom';

export const DEFAULT_SPECTRA_HISTORY_LIMIT = 50;
export const MIN_SPECTRA_VEL_SPAN_KMS = 20;
const FULL_WINDOW_SNAP_EPS_KMS = 1.0;

function numClose(a: number, b: number, eps = 1e-3): boolean {
  if (Number.isNaN(a) && Number.isNaN(b)) return true;
  return Math.abs(a - b) <= eps;
}

export function createDefaultSpectraSnapshot(
  velWindowKms = 600,
  overrides: Partial<SpectraViewSnapshot> = {},
): SpectraViewSnapshot {
  const half = Number.isFinite(velWindowKms) && velWindowKms > 0 ? velWindowKms : 600;
  return normalizeSpectraSnapshot({
    velMinKms: -half,
    velMaxKms: half,
    velWindowKms: half,
    sightlineId: null,
    selectedIonId: null,
    bandFilter: 'ALL',
    layoutMode: 'grid',
    ...overrides,
  });
}

export function normalizeSpectraSnapshot(snap: SpectraViewSnapshot): SpectraViewSnapshot {
  const velWindowKms =
    Number.isFinite(snap.velWindowKms) && snap.velWindowKms > 0 ? snap.velWindowKms : 600;
  const fullMin = -velWindowKms;
  const fullMax = velWindowKms;
  const fullSpan = 2 * velWindowKms;
  const minSpan = Math.min(fullSpan, MIN_SPECTRA_VEL_SPAN_KMS);

  let lo = Number.isFinite(snap.velMinKms) ? snap.velMinKms : fullMin;
  let hi = Number.isFinite(snap.velMaxKms) ? snap.velMaxKms : fullMax;
  if (lo > hi) {
    const tmp = lo;
    lo = hi;
    hi = tmp;
  }

  let span = hi - lo;
  if (span >= fullSpan - FULL_WINDOW_SNAP_EPS_KMS) {
    lo = fullMin;
    hi = fullMax;
  } else {
    if (span < minSpan) {
      const mid = 0.5 * (lo + hi);
      lo = mid - 0.5 * minSpan;
      hi = mid + 0.5 * minSpan;
      span = minSpan;
    }
    if (lo < fullMin) {
      lo = fullMin;
      hi = Math.min(fullMax, fullMin + span);
    }
    if (hi > fullMax) {
      hi = fullMax;
      lo = Math.max(fullMin, fullMax - span);
    }
  }

  return {
    velMinKms: lo,
    velMaxKms: hi,
    velWindowKms,
    sightlineId: snap.sightlineId ?? null,
    selectedIonId: snap.selectedIonId ?? null,
    bandFilter: snap.bandFilter,
    layoutMode: snap.layoutMode,
  };
}

export function spectraSnapshotsEqual(
  a: SpectraViewSnapshot,
  b: SpectraViewSnapshot,
  eps = 1e-3,
): boolean {
  return (
    numClose(a.velMinKms, b.velMinKms, eps) &&
    numClose(a.velMaxKms, b.velMaxKms, eps) &&
    numClose(a.velWindowKms, b.velWindowKms, eps) &&
    a.sightlineId === b.sightlineId &&
    a.selectedIonId === b.selectedIonId &&
    a.bandFilter === b.bandFilter &&
    a.layoutMode === b.layoutMode
  );
}

/**
 * True when the current velocity window is zoomed or panned relative to
 * the symmetric `[-velWindowKms, +velWindowKms]` full span.
 */
export function isSpectraViewZoomed(
  snap: Pick<SpectraViewSnapshot, 'velMinKms' | 'velMaxKms' | 'velWindowKms'>,
  eps = 0.5,
): boolean {
  return (
    Math.abs(snap.velMinKms + snap.velWindowKms) > eps ||
    Math.abs(snap.velMaxKms - snap.velWindowKms) > eps
  );
}

/**
 * Zoom a velocity window `[currentMin, currentMax]` around `anchorVel` by `zoomFactor`.
 * `zoomFactor < 1` zooms in; `zoomFactor > 1` zooms out. Clamps to `[-fullHalfWindow, +fullHalfWindow]`.
 */
export function zoomVelocityWindow(
  currentMin: number,
  currentMax: number,
  fullHalfWindow: number,
  anchorVel: number,
  zoomFactor: number,
  minSpanKms = MIN_SPECTRA_VEL_SPAN_KMS,
): [number, number] {
  const half = Number.isFinite(fullHalfWindow) && fullHalfWindow > 0 ? fullHalfWindow : 600;
  const fullMin = -half;
  const fullMax = half;
  const fullSpan = 2 * half;
  const clampedMinSpan = Math.min(fullSpan, Math.max(1, minSpanKms));

  const lo = Math.max(fullMin, Math.min(fullMax, currentMin));
  const hi = Math.max(lo, Math.min(fullMax, currentMax));
  const curSpan = Math.max(clampedMinSpan, hi - lo);
  const factor = Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1;
  const nextSpan = Math.max(clampedMinSpan, Math.min(fullSpan, curSpan * factor));

  if (nextSpan >= fullSpan - FULL_WINDOW_SNAP_EPS_KMS) {
    return [fullMin, fullMax];
  }

  const anchor = Number.isFinite(anchorVel)
    ? Math.max(lo, Math.min(hi, anchorVel))
    : 0.5 * (lo + hi);
  const anchorFrac = curSpan > 1e-9 ? (anchor - lo) / curSpan : 0.5;
  let nextLo = anchor - anchorFrac * nextSpan;
  let nextHi = nextLo + nextSpan;

  if (nextLo < fullMin) {
    nextLo = fullMin;
    nextHi = fullMin + nextSpan;
  }
  if (nextHi > fullMax) {
    nextHi = fullMax;
    nextLo = fullMax - nextSpan;
  }
  return [nextLo, nextHi];
}

/**
 * Pan a velocity window `[currentMin, currentMax]` by `deltaVelKms`, preserving
 * the exact window span and clamping within `[-fullHalfWindow, +fullHalfWindow]`.
 */
export function panVelocityWindow(
  currentMin: number,
  currentMax: number,
  fullHalfWindow: number,
  deltaVelKms: number,
): [number, number] {
  const half = Number.isFinite(fullHalfWindow) && fullHalfWindow > 0 ? fullHalfWindow : 600;
  const fullMin = -half;
  const fullMax = half;
  const lo = Math.max(fullMin, Math.min(fullMax, currentMin));
  const hi = Math.max(lo, Math.min(fullMax, currentMax));
  const span = hi - lo;
  if (span >= 2 * half - FULL_WINDOW_SNAP_EPS_KMS || !Number.isFinite(deltaVelKms)) {
    return [lo, hi];
  }

  let nextLo = lo + deltaVelKms;
  let nextHi = hi + deltaVelKms;
  if (nextLo < fullMin) {
    nextLo = fullMin;
    nextHi = fullMin + span;
  }
  if (nextHi > fullMax) {
    nextHi = fullMax;
    nextLo = fullMax - span;
  }
  return [nextLo, nextHi];
}

/**
 * Bounded immutable-snapshot Undo/Redo history stack for the Spectra Pane.
 * Deduplicates consecutive identical entries and caps each stack at `maxSize` (default 50).
 */
export class SpectraHistory {
  private readonly _maxSize: number;
  private undoStack: SpectraViewSnapshot[] = [];
  private redoStack: SpectraViewSnapshot[] = [];
  private present: SpectraViewSnapshot;

  constructor(maxSize = DEFAULT_SPECTRA_HISTORY_LIMIT, initial?: SpectraViewSnapshot) {
    this._maxSize = Math.max(
      1,
      Math.floor(Number.isFinite(maxSize) ? maxSize : DEFAULT_SPECTRA_HISTORY_LIMIT),
    );
    this.present = initial
      ? normalizeSpectraSnapshot(initial)
      : createDefaultSpectraSnapshot();
  }

  get maxSize(): number {
    return this._maxSize;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get undoCount(): number {
    return this.undoStack.length;
  }

  get redoCount(): number {
    return this.redoStack.length;
  }

  current(): SpectraViewSnapshot {
    return { ...this.present };
  }

  /**
   * Record a new view snapshot. Returns `false` if the normalized snapshot
   * matches the current state (preventing duplicate no-op undo entries).
   */
  commit(snapshot: SpectraViewSnapshot): boolean {
    const next = normalizeSpectraSnapshot(snapshot);
    if (spectraSnapshotsEqual(this.present, next)) {
      return false;
    }
    this.undoStack.push({ ...this.present });
    if (this.undoStack.length > this._maxSize) {
      this.undoStack.splice(0, this.undoStack.length - this._maxSize);
    }
    this.present = next;
    this.redoStack = [];
    return true;
  }

  /** Step backward one snapshot. Returns the restored snapshot or `null`. */
  undo(): SpectraViewSnapshot | null {
    const prev = this.undoStack.pop();
    if (!prev) return null;
    this.redoStack.push({ ...this.present });
    if (this.redoStack.length > this._maxSize) {
      this.redoStack.splice(0, this.redoStack.length - this._maxSize);
    }
    this.present = { ...prev };
    return this.current();
  }

  /** Step forward one snapshot. Returns the restored snapshot or `null`. */
  redo(): SpectraViewSnapshot | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push({ ...this.present });
    if (this.undoStack.length > this._maxSize) {
      this.undoStack.splice(0, this.undoStack.length - this._maxSize);
    }
    this.present = { ...next };
    return this.current();
  }

  /** Reset present state and clear both undo and redo stacks. */
  reset(initial?: SpectraViewSnapshot): void {
    this.undoStack = [];
    this.redoStack = [];
    this.present = initial
      ? normalizeSpectraSnapshot(initial)
      : createDefaultSpectraSnapshot();
  }
}

/**
 * Pure keyboard shortcut classifier for Spectra zoom/pan history actions.
 * - `Ctrl/Cmd+Z` -> `'undo'`
 * - `Ctrl/Cmd+Shift+Z` or `Ctrl/Cmd+Y` -> `'redo'`
 * - `Ctrl/Cmd+0` -> `'reset-zoom'`
 */
export function matchSpectraHistoryShortcut(
  e: SpectraShortcutKeyLike,
): SpectraShortcutAction | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const key = typeof e.key === 'string' ? e.key : '';
  const lower = key.toLowerCase();
  if (lower === 'z') {
    return e.shiftKey ? 'redo' : 'undo';
  }
  if (lower === 'y' && !e.shiftKey) {
    return 'redo';
  }
  if (key === '0' && !e.shiftKey) {
    return 'reset-zoom';
  }
  return null;
}

/**
 * True when an event target is an editable form control or contenteditable node
 * where Undo/Redo shortcuts must be left to native text editing.
 */
export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: unknown; isContentEditable?: unknown };
  if (el.isContentEditable === true) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}
