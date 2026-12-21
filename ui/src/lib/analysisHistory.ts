/**
 * Bounded Undo / Redo view & filter history stack for the Analysis Workspace
 * (`AnalysisView.ts`).
 *
 * Pure, DOM-free module so every state transition, deduplication check,
 * capacity bound, and scoped keyboard shortcut rule is unit-testable in isolation.
 */

import type { AnalysisIonKey, CloudyModelId } from '../types';
import type { AnalysisPhaseColorMode, AnalysisSubMode } from '../components/analysis/analysisTypes';
import { isColormap2DId, type Colormap2DId } from './colormaps2d';

export const DEFAULT_ANALYSIS_HISTORY_LIMIT = 50;
const MAX_ANALYSIS_HISTORY_LIMIT = 10_000;

const VALID_ANALYSIS_MODES: ReadonlySet<string> = new Set([
  'radial-phase',
  'fc-ion',
  'los',
  'azimuthal',
  'profiles',
  'map',
]);

const VALID_ANALYSIS_IONS: ReadonlySet<string> = new Set([
  'HI',
  'MgII',
  'SiII',
  'SiIII',
  'CIV',
  'OVI',
  'NeVIII',
  'OVII',
  'OVIII',
  'FeXVII',
]);

const VALID_PHASE_COLOR_MODES: ReadonlySet<string> = new Set([
  'metallicity',
  'phase',
  'fion',
]);

const VALID_CLOUDY_MODELS: ReadonlySet<string> = new Set([
  'c17-fg11',
  'c23-fg20',
]);

function normalizeMaxSize(maxSize: number): number {
  if (typeof maxSize !== 'number' || !Number.isFinite(maxSize)) {
    return DEFAULT_ANALYSIS_HISTORY_LIMIT;
  }
  return Math.min(MAX_ANALYSIS_HISTORY_LIMIT, Math.max(1, Math.floor(maxSize)));
}

function defaultAnalysisSnapshot(): AnalysisHistorySnapshot {
  return {
    analysisMode: 'radial-phase',
    selectedIon: 'OVI',
    selectedIonX: 'HI',
    fcThreshold: 13.5,
    phaseColorMode: 'metallicity',
    phaseColormap: 'viridis',
    phaseColormapInverted: false,
    phaseVmin: null,
    phaseVmax: null,
    showCloudyContours: true,
    showCloudyRatio: true,
    selectedCloudyModel: 'c17-fg11',
    showMapFc: false,
  };
}

export interface AnalysisHistorySnapshot {
  analysisMode: AnalysisSubMode;
  selectedIon: AnalysisIonKey;
  selectedIonX: AnalysisIonKey;
  fcThreshold: number;
  phaseColorMode: AnalysisPhaseColorMode;
  phaseColormap: Colormap2DId;
  phaseColormapInverted: boolean;
  phaseVmin: number | null;
  phaseVmax: number | null;
  showCloudyContours: boolean;
  showCloudyRatio: boolean;
  selectedCloudyModel: CloudyModelId;
  showMapFc: boolean;
}

export interface AnalysisHistoryShortcutKeyLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented?: boolean;
}

export interface AnalysisHistoryShortcutContext {
  isVisible: boolean;
  hasFocusInsidePane: boolean;
  isTextInputTarget: boolean;
  hasOpenModalOverlay: boolean;
}

export type AnalysisHistoryShortcutAction = 'undo' | 'redo';

function sanitizeNullableNumber(v: number | null | undefined): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return v === 0 ? 0 : v;
}

function sanitizeFcThreshold(v: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 13.5;
  const rounded = Number(v.toFixed(4));
  return rounded === 0 ? 0 : rounded;
}

function sanitizeEps(eps: number): number {
  return typeof eps === 'number' && Number.isFinite(eps) && eps >= 0 ? eps : 1e-6;
}

function nullableNumClose(a: number | null | undefined, b: number | null | undefined, eps = 1e-6): boolean {
  const sa = sanitizeNullableNumber(a);
  const sb = sanitizeNullableNumber(b);
  if (sa === null && sb === null) return true;
  if (sa === null || sb === null) return false;
  return Math.abs(sa - sb) <= sanitizeEps(eps);
}

function numClose(a: number, b: number, eps = 1e-6): boolean {
  if (Number.isNaN(a) && Number.isNaN(b)) return true;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return a === b;
  return Math.abs(a - b) <= sanitizeEps(eps);
}

export function cloneAnalysisSnapshot(snap: AnalysisHistorySnapshot): AnalysisHistorySnapshot {
  if (!snap || typeof snap !== 'object') {
    return defaultAnalysisSnapshot();
  }
  const analysisMode =
    typeof snap.analysisMode === 'string' && VALID_ANALYSIS_MODES.has(snap.analysisMode)
      ? snap.analysisMode
      : 'radial-phase';
  const selectedIon =
    typeof snap.selectedIon === 'string' && VALID_ANALYSIS_IONS.has(snap.selectedIon)
      ? snap.selectedIon
      : 'OVI';
  const selectedIonX =
    typeof snap.selectedIonX === 'string' && VALID_ANALYSIS_IONS.has(snap.selectedIonX)
      ? snap.selectedIonX
      : 'HI';
  const phaseColorMode =
    typeof snap.phaseColorMode === 'string' && VALID_PHASE_COLOR_MODES.has(snap.phaseColorMode)
      ? snap.phaseColorMode
      : 'metallicity';
  const phaseColormap =
    typeof snap.phaseColormap === 'string' && isColormap2DId(snap.phaseColormap)
      ? snap.phaseColormap
      : 'viridis';
  const selectedCloudyModel =
    typeof snap.selectedCloudyModel === 'string' && VALID_CLOUDY_MODELS.has(snap.selectedCloudyModel)
      ? snap.selectedCloudyModel
      : 'c17-fg11';
  return {
    analysisMode,
    selectedIon,
    selectedIonX,
    fcThreshold: sanitizeFcThreshold(snap.fcThreshold),
    phaseColorMode,
    phaseColormap,
    phaseColormapInverted: snap.phaseColormapInverted === true,
    phaseVmin: sanitizeNullableNumber(snap.phaseVmin),
    phaseVmax: sanitizeNullableNumber(snap.phaseVmax),
    showCloudyContours: snap.showCloudyContours === true,
    showCloudyRatio: snap.showCloudyRatio === true,
    selectedCloudyModel,
    showMapFc: snap.showMapFc === true,
  };
}

export function analysisSnapshotsEqual(
  a: AnalysisHistorySnapshot,
  b: AnalysisHistorySnapshot,
): boolean {
  if (!a || typeof a !== 'object' || !b || typeof b !== 'object') return false;
  return (
    a.analysisMode === b.analysisMode &&
    a.selectedIon === b.selectedIon &&
    a.selectedIonX === b.selectedIonX &&
    numClose(a.fcThreshold, b.fcThreshold) &&
    a.phaseColorMode === b.phaseColorMode &&
    a.phaseColormap === b.phaseColormap &&
    (a.phaseColormapInverted === true) === (b.phaseColormapInverted === true) &&
    nullableNumClose(a.phaseVmin, b.phaseVmin) &&
    nullableNumClose(a.phaseVmax, b.phaseVmax) &&
    (a.showCloudyContours === true) === (b.showCloudyContours === true) &&
    (a.showCloudyRatio === true) === (b.showCloudyRatio === true) &&
    a.selectedCloudyModel === b.selectedCloudyModel &&
    (a.showMapFc === true) === (b.showMapFc === true)
  );
}

/**
 * Resolve Undo/Redo keyboard shortcuts strictly when the Analysis pane is visible,
 * has focus, no modal overlay is open, and focus is not inside a text/select input.
 *
 * - Undo: `Ctrl+Z` / `Cmd+Z` (without Shift or Alt)
 * - Redo: `Ctrl+Shift+Z` / `Cmd+Shift+Z` (without Alt) or `Ctrl+Y` (without Meta/Shift/Alt)
 */
export function resolveAnalysisHistoryShortcut(
  ev: AnalysisHistoryShortcutKeyLike,
  ctx: AnalysisHistoryShortcutContext,
): AnalysisHistoryShortcutAction | null {
  if (!ev || typeof ev !== 'object' || !ctx || typeof ctx !== 'object') {
    return null;
  }
  if (
    ev.defaultPrevented ||
    !ctx.isVisible ||
    !ctx.hasFocusInsidePane ||
    ctx.isTextInputTarget ||
    ctx.hasOpenModalOverlay
  ) {
    return null;
  }
  if (ev.altKey) return null;

  const hasPrimaryMod = ev.ctrlKey || ev.metaKey;
  if (!hasPrimaryMod) return null;

  const keyLower = typeof ev.key === 'string' ? ev.key.toLowerCase() : '';
  const code = typeof ev.code === 'string' ? ev.code : '';

  if (keyLower === 'z' || code === 'KeyZ') {
    return ev.shiftKey ? 'redo' : 'undo';
  }
  if (ev.ctrlKey && !ev.metaKey && !ev.shiftKey && (keyLower === 'y' || code === 'KeyY')) {
    return 'redo';
  }
  return null;
}

/**
 * Bounded immutable-snapshot Undo/Redo stack for Analysis Workspace state.
 * Deduplicates consecutive identical entries and caps undo history at `maxSize` (default 50).
 */
export class AnalysisHistory {
  private readonly _maxSize: number;
  private undoStack: AnalysisHistorySnapshot[] = [];
  private redoStack: AnalysisHistorySnapshot[] = [];
  private present: AnalysisHistorySnapshot;

  constructor(
    initial: AnalysisHistorySnapshot,
    maxSize = DEFAULT_ANALYSIS_HISTORY_LIMIT,
  ) {
    this._maxSize = normalizeMaxSize(maxSize);
    this.present = cloneAnalysisSnapshot(initial);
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

  current(): AnalysisHistorySnapshot {
    return cloneAnalysisSnapshot(this.present);
  }

  /**
   * Commit a new snapshot. Returns `false` if the snapshot is identical to
   * the current state (preventing duplicate no-op undo entries).
   */
  commit(snapshot: AnalysisHistorySnapshot): boolean {
    const next = cloneAnalysisSnapshot(snapshot);
    if (analysisSnapshotsEqual(this.present, next)) {
      return false;
    }
    this.undoStack.push(cloneAnalysisSnapshot(this.present));
    if (this.undoStack.length > this._maxSize) {
      this.undoStack.splice(0, this.undoStack.length - this._maxSize);
    }
    this.present = next;
    this.redoStack = [];
    return true;
  }

  /** Step backward by one snapshot. Returns the restored snapshot or `null`. */
  undo(): AnalysisHistorySnapshot | null {
    if (this.undoStack.length === 0) return null;
    const prev = this.undoStack.pop()!;
    this.redoStack.push(cloneAnalysisSnapshot(this.present));
    if (this.redoStack.length > this._maxSize) {
      this.redoStack.splice(0, this.redoStack.length - this._maxSize);
    }
    this.present = cloneAnalysisSnapshot(prev);
    return this.current();
  }

  /** Step forward by one snapshot. Returns the restored snapshot or `null`. */
  redo(): AnalysisHistorySnapshot | null {
    if (this.redoStack.length === 0) return null;
    const next = this.redoStack.pop()!;
    this.undoStack.push(cloneAnalysisSnapshot(this.present));
    if (this.undoStack.length > this._maxSize) {
      this.undoStack.splice(0, this.undoStack.length - this._maxSize);
    }
    this.present = cloneAnalysisSnapshot(next);
    return this.current();
  }

  /** Replace the current state and clear both undo and redo stacks. */
  reset(snapshot: AnalysisHistorySnapshot): void {
    this.undoStack = [];
    this.redoStack = [];
    this.present = cloneAnalysisSnapshot(snapshot);
  }
}
