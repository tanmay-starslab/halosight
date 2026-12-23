/**
 * Bounded Undo / Redo history stack and pure velocity zoom/pan math for the
 * Spectra Pane (`SpectraPane.ts`).
 *
 * Kept DOM-free so every state transition, deduplication rule, zoom/pan clamp,
 * and keyboard shortcut classification is unit-testable in isolation.
 */
import { sameLineIds, sanitizeLineIds } from './lineSelection';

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
  /** Picked line ids (`lib/lineSelection.ts`). Absent or null shows every available line. */
  selectedLineIds?: string[] | null;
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
const MAX_SPECTRA_HISTORY_LIMIT = 10_000;
const FULL_WINDOW_SNAP_EPS_KMS = 1.0;

const VALID_BAND_FILTERS: ReadonlySet<string> = new Set(['ALL', 'UV', 'EUV', 'X-ray']);
const VALID_LAYOUT_MODES: ReadonlySet<string> = new Set(['grid', 'stack']);

function normalizeMaxSize(maxSize: number): number {
  if (typeof maxSize !== 'number' || !Number.isFinite(maxSize)) {
    return DEFAULT_SPECTRA_HISTORY_LIMIT;
  }
  return Math.min(MAX_SPECTRA_HISTORY_LIMIT, Math.max(1, Math.floor(maxSize)));
}

function normalizeZero(v: number): number {
  return v === 0 ? 0 : v;
}

function normalizeHalfWindow(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 && Number.isFinite(2 * raw)
    ? normalizeZero(raw)
    : 600;
}

function normalizeNullableId(raw: unknown): string | null {
  return typeof raw === 'string' ? raw : null;
}

function numClose(a: number, b: number, eps = 1e-3): boolean {
  if (Number.isNaN(a) && Number.isNaN(b)) return true;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return a === b;
  const safeEps = typeof eps === 'number' && Number.isFinite(eps) && eps >= 0 ? eps : 1e-3;
  return Math.abs(a - b) <= safeEps;
}

export function createDefaultSpectraSnapshot(
  velWindowKms = 600,
  overrides: Partial<SpectraViewSnapshot> = {},
): SpectraViewSnapshot {
  const half = normalizeHalfWindow(velWindowKms);
  const ov = overrides && typeof overrides === 'object' ? overrides : {};
  const effectiveHalf = ov.velWindowKms !== undefined ? normalizeHalfWindow(ov.velWindowKms) : half;
  return normalizeSpectraSnapshot({
    velMinKms: ov.velMinKms !== undefined ? ov.velMinKms : -effectiveHalf,
    velMaxKms: ov.velMaxKms !== undefined ? ov.velMaxKms : effectiveHalf,
    velWindowKms: effectiveHalf,
    sightlineId: ov.sightlineId !== undefined ? ov.sightlineId : null,
    selectedIonId: ov.selectedIonId !== undefined ? ov.selectedIonId : null,
    bandFilter: ov.bandFilter !== undefined ? ov.bandFilter : 'ALL',
    layoutMode: ov.layoutMode !== undefined ? ov.layoutMode : 'grid',
    selectedLineIds: ov.selectedLineIds,
  });
}

export function normalizeSpectraSnapshot(snap: SpectraViewSnapshot): SpectraViewSnapshot {
  if (!snap || typeof snap !== 'object') {
    return createDefaultSpectraSnapshot();
  }
  const velWindowKms = normalizeHalfWindow(snap.velWindowKms);
  const fullMin = -velWindowKms;
  const fullMax = velWindowKms;
  const fullSpan = 2 * velWindowKms;
  const minSpan = Math.min(fullSpan, MIN_SPECTRA_VEL_SPAN_KMS);

  let lo = typeof snap.velMinKms === 'number' && Number.isFinite(snap.velMinKms) ? snap.velMinKms : fullMin;
  let hi = typeof snap.velMaxKms === 'number' && Number.isFinite(snap.velMaxKms) ? snap.velMaxKms : fullMax;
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
      const mid = lo + 0.5 * (hi - lo);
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

  const bandFilter =
    typeof snap.bandFilter === 'string' && VALID_BAND_FILTERS.has(snap.bandFilter)
      ? snap.bandFilter
      : 'ALL';
  const layoutMode =
    typeof snap.layoutMode === 'string' && VALID_LAYOUT_MODES.has(snap.layoutMode)
      ? snap.layoutMode
      : 'grid';

  const selectedLineIds = sanitizeLineIds(snap.selectedLineIds);

  return {
    velMinKms: normalizeZero(lo),
    velMaxKms: normalizeZero(hi),
    velWindowKms,
    sightlineId: normalizeNullableId(snap.sightlineId),
    selectedIonId: normalizeNullableId(snap.selectedIonId),
    bandFilter,
    layoutMode,
    // Left out when nothing is picked, so snapshots without a selection keep their old shape.
    ...(selectedLineIds ? { selectedLineIds } : {}),
  };
}

export function spectraSnapshotsEqual(
  a: SpectraViewSnapshot,
  b: SpectraViewSnapshot,
  eps = 1e-3,
): boolean {
  if (!a || typeof a !== 'object' || !b || typeof b !== 'object') return false;
  return (
    numClose(a.velMinKms, b.velMinKms, eps) &&
    numClose(a.velMaxKms, b.velMaxKms, eps) &&
    numClose(a.velWindowKms, b.velWindowKms, eps) &&
    a.sightlineId === b.sightlineId &&
    a.selectedIonId === b.selectedIonId &&
    a.bandFilter === b.bandFilter &&
    a.layoutMode === b.layoutMode &&
    sameLineIds(a.selectedLineIds, b.selectedLineIds)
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
  if (!snap || typeof snap !== 'object') return false;
  if (
    typeof snap.velMinKms !== 'number' ||
    typeof snap.velMaxKms !== 'number' ||
    typeof snap.velWindowKms !== 'number' ||
    !Number.isFinite(snap.velMinKms) ||
    !Number.isFinite(snap.velMaxKms) ||
    !Number.isFinite(snap.velWindowKms)
  ) {
    return false;
  }
  const safeEps = typeof eps === 'number' && Number.isFinite(eps) && eps >= 0 ? eps : 0.5;
  return (
    Math.abs(snap.velMinKms + snap.velWindowKms) > safeEps ||
    Math.abs(snap.velMaxKms - snap.velWindowKms) > safeEps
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
  const half = normalizeHalfWindow(fullHalfWindow);
  const fullMin = -half;
  const fullMax = half;
  const fullSpan = 2 * half;
  const safeMinSpan =
    typeof minSpanKms === 'number' && Number.isFinite(minSpanKms) && minSpanKms > 0
      ? minSpanKms
      : MIN_SPECTRA_VEL_SPAN_KMS;
  const clampedMinSpan = Math.min(fullSpan, Math.max(1, safeMinSpan));

  let rawMin = typeof currentMin === 'number' && Number.isFinite(currentMin) ? currentMin : fullMin;
  let rawMax = typeof currentMax === 'number' && Number.isFinite(currentMax) ? currentMax : fullMax;
  if (rawMin > rawMax) {
    const tmp = rawMin;
    rawMin = rawMax;
    rawMax = tmp;
  }

  const lo = Math.max(fullMin, Math.min(fullMax, rawMin));
  const hi = Math.max(lo, Math.min(fullMax, rawMax));
  const curSpan = Math.max(clampedMinSpan, hi - lo);
  const factor = typeof zoomFactor === 'number' && Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1;
  const nextSpan = Math.max(clampedMinSpan, Math.min(fullSpan, curSpan * factor));

  if (nextSpan >= fullSpan - FULL_WINDOW_SNAP_EPS_KMS) {
    return [fullMin, fullMax];
  }

  const anchor = typeof anchorVel === 'number' && Number.isFinite(anchorVel)
    ? Math.max(lo, Math.min(hi, anchorVel))
    : lo + 0.5 * (hi - lo);
  const anchorFrac = curSpan > 1e-9 ? (anchor - lo) / curSpan : 0.5;
  let nextLo = anchor - anchorFrac * nextSpan;
  let nextHi = nextLo + nextSpan;

  if (nextLo < fullMin) {
    nextLo = fullMin;
    nextHi = Math.min(fullMax, fullMin + nextSpan);
  }
  if (nextHi > fullMax) {
    nextHi = fullMax;
    nextLo = Math.max(fullMin, fullMax - nextSpan);
  }
  return [normalizeZero(nextLo), normalizeZero(nextHi)];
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
  const half = normalizeHalfWindow(fullHalfWindow);
  const fullMin = -half;
  const fullMax = half;
  let rawMin = typeof currentMin === 'number' && Number.isFinite(currentMin) ? currentMin : fullMin;
  let rawMax = typeof currentMax === 'number' && Number.isFinite(currentMax) ? currentMax : fullMax;
  if (rawMin > rawMax) {
    const tmp = rawMin;
    rawMin = rawMax;
    rawMax = tmp;
  }
  const lo = Math.max(fullMin, Math.min(fullMax, rawMin));
  const hi = Math.max(lo, Math.min(fullMax, rawMax));
  const span = hi - lo;
  if (
    span >= 2 * half - FULL_WINDOW_SNAP_EPS_KMS ||
    typeof deltaVelKms !== 'number' ||
    !Number.isFinite(deltaVelKms)
  ) {
    return [normalizeZero(lo), normalizeZero(hi)];
  }

  let nextLo = lo + deltaVelKms;
  let nextHi = hi + deltaVelKms;
  if (nextLo < fullMin) {
    nextLo = fullMin;
    nextHi = Math.min(fullMax, fullMin + span);
  }
  if (nextHi > fullMax) {
    nextHi = fullMax;
    nextLo = Math.max(fullMin, fullMax - span);
  }
  return [normalizeZero(nextLo), normalizeZero(nextHi)];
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
    this._maxSize = normalizeMaxSize(maxSize);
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
  if (!e || typeof e !== 'object') return null;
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
