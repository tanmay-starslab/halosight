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

export type PinnedRefListener = (ref: PinnedComparisonRef | null) => void;

let pinnedRef: PinnedComparisonRef | null = null;
const listeners = new Set<PinnedRefListener>();

function notify(): void {
  for (const fn of listeners) {
    try {
      fn(pinnedRef);
    } catch {
      // keep other subscribers isolated
    }
  }
}

export function getPinnedRef(): PinnedComparisonRef | null {
  return pinnedRef;
}

export function setPinnedRef(ref: PinnedComparisonRef | null): void {
  pinnedRef = ref;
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
  const base = cleanName || label.trim() || 'Ref';
  const combined =
    rayLabel && rayLabel.trim().length > 0 && base.length + rayLabel.length + 3 <= maxLen
      ? `${base} / ${rayLabel.trim()}`
      : base;
  if (combined.length <= maxLen) return combined;
  return `${combined.slice(0, Math.max(4, maxLen - 1)).trimEnd()}…`;
}
