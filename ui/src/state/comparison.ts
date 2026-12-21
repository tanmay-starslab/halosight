import type { HostedSightlineEntry } from '../api/client';
import type {
  AnalysisIonKey,
  CosmicObject,
  IonSpectrum,
  RadialSightlinePoint,
  ScaleId,
} from '../types';

export interface PinnedComparisonRef {
  id: string;
  label: string;
  suite: string;
  scale: ScaleId;
  bKpc: number;
  rayLabel?: string;
  catalog: HostedSightlineEntry[];
  spectrum: IonSpectrum[] | null;
  pinnedAt: number;
  /** Optional physical length unit of the pinned object. */
  unit?: CosmicObject['unit'];
  /** Optional object metadata for CLOUDY missing-ion estimation on the reference catalog. */
  object?: CosmicObject;
  /** Optional fallback radial sample when the pinned object had no hosted catalog (e.g. local HDF5). */
  fallbackRadial?: {
    ion: AnalysisIonKey;
    points: RadialSightlinePoint[];
  };
}

export type ComparisonViewMode = 'overlay' | 'diff' | 'blink';
export type BlinkFrameSide = 'active' | 'ref';

export type PinnedRefListener = (ref: PinnedComparisonRef | null) => void;
export type CompareModeListener = (mode: ComparisonViewMode, blinkSide: BlinkFrameSide) => void;

let pinnedRef: PinnedComparisonRef | null = null;
let compareMode: ComparisonViewMode = 'overlay';
let blinkSide: BlinkFrameSide = 'active';
let blinkTimer: number | null = null;
const listeners = new Set<PinnedRefListener>();
const modeListeners = new Set<CompareModeListener>();

function notify(): void {
  for (const fn of listeners) {
    try {
      fn(pinnedRef);
    } catch {
      // keep other subscribers isolated
    }
  }
}

function notifyMode(): void {
  for (const fn of modeListeners) {
    try {
      fn(compareMode, blinkSide);
    } catch {
      // keep other subscribers isolated
    }
  }
}

function stopBlinkTimer(): void {
  if (blinkTimer !== null && typeof window !== 'undefined') {
    window.clearInterval(blinkTimer);
    blinkTimer = null;
  }
}

function syncBlinkTimer(): void {
  stopBlinkTimer();
  if (compareMode !== 'blink' || !pinnedRef || typeof window === 'undefined') return;
  let reduced = false;
  if (typeof window.matchMedia === 'function') {
    try {
      reduced = Boolean(window.matchMedia('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
      reduced = false;
    }
  }
  if (reduced) return; // Manual-first when user prefers reduced motion
  blinkTimer = window.setInterval(() => {
    blinkSide = blinkSide === 'active' ? 'ref' : 'active';
    notifyMode();
  }, 950);
}

export function getCompareMode(): ComparisonViewMode {
  return compareMode;
}

export function getBlinkSide(): BlinkFrameSide {
  return blinkSide;
}

export function setCompareMode(mode: ComparisonViewMode): void {
  if (compareMode === mode) return;
  compareMode = mode;
  blinkSide = 'active';
  syncBlinkTimer();
  notifyMode();
}

export function toggleBlinkSide(): BlinkFrameSide {
  blinkSide = blinkSide === 'active' ? 'ref' : 'active';
  notifyMode();
  return blinkSide;
}

export function cycleCompareMode(): ComparisonViewMode {
  const next: ComparisonViewMode =
    compareMode === 'overlay' ? 'diff' : compareMode === 'diff' ? 'blink' : 'overlay';
  setCompareMode(next);
  return next;
}

export function subscribeCompareMode(fn: CompareModeListener): () => void {
  modeListeners.add(fn);
  return () => {
    modeListeners.delete(fn);
  };
}

export function getPinnedRef(): PinnedComparisonRef | null {
  return pinnedRef;
}

export function setPinnedRef(ref: PinnedComparisonRef | null): void {
  pinnedRef = ref;
  if (!ref) {
    compareMode = 'overlay';
    blinkSide = 'active';
    stopBlinkTimer();
    notifyMode();
  } else {
    syncBlinkTimer();
  }
  notify();
}

export function patchPinnedRef(
  expectedPinnedAt: number,
  patch: Partial<PinnedComparisonRef>,
): boolean {
  if (!pinnedRef || pinnedRef.pinnedAt !== expectedPinnedAt) return false;
  pinnedRef = { ...pinnedRef, ...patch };
  notify();
  return true;
}

export function clearPinnedRef(): void {
  if (pinnedRef === null) return;
  pinnedRef = null;
  compareMode = 'overlay';
  blinkSide = 'active';
  stopBlinkTimer();
  notifyMode();
  notify();
}

export function subscribePinnedRef(fn: PinnedRefListener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Deep-clone an IonSpectrum list so subsequent live Voigt refits never mutate a pinned reference. */
export function cloneIonSpectra(spectra: IonSpectrum[]): IonSpectrum[] {
  return spectra.map((s) => ({
    ...s,
    velocity: new Float32Array(s.velocity),
    intrinsic: new Float32Array(s.intrinsic),
    noisy: new Float32Array(s.noisy),
    voigtFit: new Float32Array(s.voigtFit),
    components: s.components.map((c) => ({ ...c })),
  }));
}

/** Produce a compact, legible reference label for toolbar pills and plot legends. */
export function formatShortCompareLabel(
  label: string,
  rayLabel?: string,
  maxLen = 18,
): string {
  const cleanName = label
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  let base = cleanName || label.trim() || 'Ref';
  if (base.length > maxLen) {
    const idMatch = base.match(/^(?:Subhalo|Halo|Cluster|Galaxy)\s+([#A-Za-z0-9._-]+)$/i);
    if (idMatch && idMatch[1]) {
      base = idMatch[1];
    }
  }
  const combined =
    rayLabel && rayLabel.trim().length > 0 && base.length + rayLabel.length + 3 <= maxLen
      ? `${base} (${rayLabel.trim()})`
      : base;
  if (combined.length <= maxLen) return combined;
  return `${combined.slice(0, Math.max(4, maxLen - 1)).trimEnd()}…`;
}
