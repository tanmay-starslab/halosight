import type { LayoutMode, ScaleId, SpectraViewMode } from '../types';

export interface UndoSnapshot {
  scale: ScaleId;
  objectId: string;
  objectLabel: string;
  sightlineIdx?: number;
  sightlineId?: string | null;
  rightTab: SpectraViewMode;
  splitMode: LayoutMode;
  timestamp: number;
}

export type UndoSnapshotInput = Omit<UndoSnapshot, 'timestamp'>;

const DEFAULT_UNDO_MAX_DEPTH = 50;

function normalizeSightlineIdx(idx: number | undefined): number | undefined {
  return typeof idx === 'number' && Number.isFinite(idx) ? Math.trunc(idx) : undefined;
}

function normalizeSightlineId(id: string | null | undefined): string | null {
  return typeof id === 'string' && id.trim().length > 0 ? id.trim() : null;
}

function isSameUndoSnapshot(a: UndoSnapshot, b: UndoSnapshotInput): boolean {
  return (
    a.scale === b.scale &&
    a.objectId === b.objectId &&
    normalizeSightlineIdx(a.sightlineIdx) === normalizeSightlineIdx(b.sightlineIdx) &&
    normalizeSightlineId(a.sightlineId) === normalizeSightlineId(b.sightlineId) &&
    a.rightTab === b.rightTab &&
    a.splitMode === b.splitMode
  );
}

/**
 * Returns true when keyboard focus is inside a text input, textarea, select, or contentEditable
 * region so global Cmd+Z / Ctrl+Z never intercepts native text editing undo.
 */
export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (target.isContentEditable) {
    return true;
  }
  return Boolean(target.closest('[contenteditable="true"], [contenteditable=""]'));
}

/**
 * Bounded Undo / Redo history ring buffer (`maxDepth = 50`) for Cosmic Gas Studio workstation state.
 * Tracks object selection, sightline switches, cosmic scale switches, right-pane tab changes,
 * and split-pane layout changes with consecutive deduplication and re-entrant suppression.
 */
export class UndoHistoryStack {
  private readonly maxDepth: number;
  private stack: UndoSnapshot[] = [];
  private index = -1;
  private restoringDepth = 0;
  private listeners = new Set<() => void>();

  constructor(maxDepth: number = DEFAULT_UNDO_MAX_DEPTH) {
    this.maxDepth = Math.max(2, Math.floor(maxDepth));
  }

  isRestoring(): boolean {
    return this.restoringDepth > 0;
  }

  push(entry: UndoSnapshotInput): void {
    if (this.isRestoring()) return;

    const sightlineIdx = normalizeSightlineIdx(entry.sightlineIdx);
    const sightlineId = normalizeSightlineId(entry.sightlineId);
    const normalized: UndoSnapshotInput = {
      scale: entry.scale,
      objectId: entry.objectId,
      objectLabel: entry.objectLabel,
      ...(sightlineIdx !== undefined ? { sightlineIdx } : {}),
      ...(sightlineId !== null ? { sightlineId } : {}),
      rightTab: entry.rightTab,
      splitMode: entry.splitMode,
    };

    const cur = this.index >= 0 ? this.stack[this.index] : null;
    if (cur && isSameUndoSnapshot(cur, normalized)) {
      return;
    }

    // Truncate any redo branch ahead of current cursor
    if (this.index < this.stack.length - 1) {
      this.stack.splice(this.index + 1);
    }

    this.stack.push({
      ...normalized,
      timestamp: Date.now(),
    });

    if (this.stack.length > this.maxDepth) {
      const overflow = this.stack.length - this.maxDepth;
      this.stack.splice(0, overflow);
    }

    this.index = this.stack.length - 1;
    this.notify();
  }

  canUndo(): boolean {
    return this.index > 0;
  }

  canRedo(): boolean {
    return this.index >= 0 && this.index < this.stack.length - 1;
  }

  undo(): UndoSnapshot | null {
    if (!this.canUndo()) return null;
    this.index -= 1;
    const snap = this.stack[this.index];
    this.notify();
    return { ...snap };
  }

  redo(): UndoSnapshot | null {
    if (!this.canRedo()) return null;
    this.index += 1;
    const snap = this.stack[this.index];
    this.notify();
    return { ...snap };
  }

  current(): UndoSnapshot | null {
    if (this.index < 0 || this.index >= this.stack.length) return null;
    return { ...this.stack[this.index] };
  }

  peekUndo(): UndoSnapshot | null {
    if (!this.canUndo()) return null;
    return { ...this.stack[this.index - 1] };
  }

  peekRedo(): UndoSnapshot | null {
    if (!this.canRedo()) return null;
    return { ...this.stack[this.index + 1] };
  }

  size(): number {
    return this.stack.length;
  }

  clear(): void {
    if (this.stack.length === 0 && this.index === -1) return;
    this.stack = [];
    this.index = -1;
    this.notify();
  }

  async runWithoutRecording<T>(fn: () => Promise<T> | T): Promise<T> {
    this.restoringDepth += 1;
    try {
      return await fn();
    } finally {
      this.restoringDepth = Math.max(0, this.restoringDepth - 1);
    }
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private notify(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        // Keep subscribers isolated
      }
    }
  }
}

export const undoHistory = new UndoHistoryStack(DEFAULT_UNDO_MAX_DEPTH);
