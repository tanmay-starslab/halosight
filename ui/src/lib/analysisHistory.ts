/**
 * Bounded Undo / Redo view & filter history stack for the Analysis Workspace
 * (`AnalysisView.ts`).
 *
 * Pure, DOM-free module so every state transition, deduplication check,
 * capacity bound, and scoped keyboard shortcut rule is unit-testable in isolation.
 */

import type { AnalysisIonKey, CloudyModelId } from '../types';
import type { AnalysisPhaseColorMode, AnalysisSubMode } from '../components/analysis/analysisTypes';
import type { Colormap2DId } from './colormaps2d';

export const DEFAULT_ANALYSIS_HISTORY_LIMIT = 50;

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
  if (v === null || v === undefined) return null;
  return Number.isFinite(v) ? v : null;
}

function nullableNumClose(a: number | null, b: number | null, eps = 1e-6): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return Math.abs(a - b) <= eps;
}

function numClose(a: number, b: number, eps = 1e-6): boolean {
  if (Number.isNaN(a) && Number.isNaN(b)) return true;
  return Math.abs(a - b) <= eps;
}

export function cloneAnalysisSnapshot(snap: AnalysisHistorySnapshot): AnalysisHistorySnapshot {
  return {
    analysisMode: snap.analysisMode,
    selectedIon: snap.selectedIon,
    selectedIonX: snap.selectedIonX,
    fcThreshold: Number.isFinite(snap.fcThreshold) ? Number(snap.fcThreshold.toFixed(4)) : 13.5,
    phaseColorMode: snap.phaseColorMode,
    phaseColormap: snap.phaseColormap,
    phaseColormapInverted: Boolean(snap.phaseColormapInverted),
    phaseVmin: sanitizeNullableNumber(snap.phaseVmin),
    phaseVmax: sanitizeNullableNumber(snap.phaseVmax),
    showCloudyContours: Boolean(snap.showCloudyContours),
    showCloudyRatio: Boolean(snap.showCloudyRatio),
    selectedCloudyModel: snap.selectedCloudyModel,
    showMapFc: Boolean(snap.showMapFc),
  };
}

export function analysisSnapshotsEqual(
  a: AnalysisHistorySnapshot,
  b: AnalysisHistorySnapshot,
): boolean {
  return (
    a.analysisMode === b.analysisMode &&
    a.selectedIon === b.selectedIon &&
    a.selectedIonX === b.selectedIonX &&
    numClose(a.fcThreshold, b.fcThreshold) &&
    a.phaseColorMode === b.phaseColorMode &&
    a.phaseColormap === b.phaseColormap &&
    Boolean(a.phaseColormapInverted) === Boolean(b.phaseColormapInverted) &&
    nullableNumClose(a.phaseVmin, b.phaseVmin) &&
    nullableNumClose(a.phaseVmax, b.phaseVmax) &&
    Boolean(a.showCloudyContours) === Boolean(b.showCloudyContours) &&
    Boolean(a.showCloudyRatio) === Boolean(b.showCloudyRatio) &&
    a.selectedCloudyModel === b.selectedCloudyModel &&
    Boolean(a.showMapFc) === Boolean(b.showMapFc)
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

  const keyLower = (ev.key || '').toLowerCase();
  const code = ev.code || '';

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
    this._maxSize = Math.max(
      1,
      Math.floor(Number.isFinite(maxSize) ? maxSize : DEFAULT_ANALYSIS_HISTORY_LIMIT),
    );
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
    this.present = prev;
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
    this.present = next;
    return this.current();
  }

  /** Replace the current state and clear both undo and redo stacks. */
  reset(snapshot: AnalysisHistorySnapshot): void {
    this.undoStack = [];
    this.redoStack = [];
    this.present = cloneAnalysisSnapshot(snapshot);
  }
}
