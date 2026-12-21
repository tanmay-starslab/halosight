import type { ScaleId } from '../types';

export interface NavHistoryEntry {
  scale: ScaleId;
  galaxyId: string;
  sightlineIdx?: number;
  label?: string;
  timestamp: number;
}

export type NavHistoryInput = Omit<NavHistoryEntry, 'timestamp'>;

const DEFAULT_MAX_DEPTH = 50;
const MAX_DEPTH_LIMIT = 10_000;

function normalizeMaxDepth(maxDepth: number): number {
  if (typeof maxDepth !== 'number' || !Number.isFinite(maxDepth)) {
    return DEFAULT_MAX_DEPTH;
  }
  return Math.max(1, Math.min(MAX_DEPTH_LIMIT, Math.floor(maxDepth)));
}

function normalizeSightlineIdx(idx: number | undefined): number | undefined {
  if (typeof idx !== 'number' || !Number.isFinite(idx)) return undefined;
  return idx === 0 ? 0 : idx;
}

function cloneEntry(entry: NavHistoryEntry): NavHistoryEntry {
  return { ...entry };
}

function isSameLocation(
  a: NavHistoryEntry,
  scale: ScaleId,
  galaxyId: string,
  sightlineIdx: number | undefined,
): boolean {
  return (
    a.scale === scale &&
    a.galaxyId === galaxyId &&
    normalizeSightlineIdx(a.sightlineIdx) === sightlineIdx
  );
}

/**
 * Bounded browser-style navigation history stack for HaloSight.
 * Tracks scale, halo/object, and optional sightline index with forward-branch
 * truncation, consecutive deduplication, and re-entrant suppression during
 * back/forward restores.
 */
export class NavigationHistory {
  private readonly maxDepth: number;
  private stack: NavHistoryEntry[] = [];
  private index = -1;
  private navigatingDepth = 0;
  private listeners = new Set<() => void>();

  constructor(maxDepth: number = DEFAULT_MAX_DEPTH) {
    this.maxDepth = normalizeMaxDepth(maxDepth);
  }

  isNavigating(): boolean {
    return this.navigatingDepth > 0;
  }

  push(entry: Omit<NavHistoryEntry, 'timestamp'>): void {
    if (this.isNavigating()) return;
    if (!entry || typeof entry !== 'object') return;

    const sightlineIdx = normalizeSightlineIdx(entry.sightlineIdx);
    const cursor = Math.max(-1, Math.min(this.index, this.stack.length - 1));
    const cur = cursor >= 0 ? this.stack[cursor] : null;
    if (cur && isSameLocation(cur, entry.scale, entry.galaxyId, sightlineIdx)) {
      return;
    }

    if (cursor < this.stack.length - 1) {
      this.stack.splice(cursor + 1);
    }

    const next: NavHistoryEntry = Object.freeze({
      scale: entry.scale,
      galaxyId: entry.galaxyId,
      ...(sightlineIdx !== undefined ? { sightlineIdx } : {}),
      ...(entry.label !== undefined ? { label: entry.label } : {}),
      timestamp: Date.now(),
    });

    this.stack.push(next);

    if (this.stack.length > this.maxDepth) {
      const overflow = this.stack.length - this.maxDepth;
      this.stack.splice(0, overflow);
    }

    this.index = this.stack.length - 1;
    this.notify();
  }

  canBack(): boolean {
    return this.index > 0 && this.index < this.stack.length;
  }

  canForward(): boolean {
    return this.index >= 0 && this.index < this.stack.length - 1;
  }

  back(): NavHistoryEntry | null {
    if (!this.canBack()) return null;
    this.index -= 1;
    const entry = this.stack[this.index];
    this.notify();
    return entry ? cloneEntry(entry) : null;
  }

  forward(): NavHistoryEntry | null {
    if (!this.canForward()) return null;
    this.index += 1;
    const entry = this.stack[this.index];
    this.notify();
    return entry ? cloneEntry(entry) : null;
  }

  current(): NavHistoryEntry | null {
    if (this.index < 0 || this.index >= this.stack.length) return null;
    return cloneEntry(this.stack[this.index]);
  }

  peekBack(): NavHistoryEntry | null {
    if (!this.canBack()) return null;
    return cloneEntry(this.stack[this.index - 1]);
  }

  peekForward(): NavHistoryEntry | null {
    if (!this.canForward()) return null;
    return cloneEntry(this.stack[this.index + 1]);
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
    this.navigatingDepth += 1;
    try {
      return await fn();
    } finally {
      this.navigatingDepth = Math.max(0, this.navigatingDepth - 1);
    }
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private notify(): void {
    const snapshot = Array.from(this.listeners);
    for (const fn of snapshot) {
      if (!this.listeners.has(fn)) continue;
      try {
        fn();
      } catch {
        // Keep other subscribers isolated
      }
    }
  }
}

export const navHistory = new NavigationHistory(DEFAULT_MAX_DEPTH);
