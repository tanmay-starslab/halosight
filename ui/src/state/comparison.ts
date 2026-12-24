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

export const MAX_COMPARISON_CATALOG = 10_000;
export const MAX_COMPARISON_SPECTRA = 256;
export const MAX_COMPARISON_FALLBACK_POINTS = 10_000;

let pinnedRef: PinnedComparisonRef | null = null;
let compareMode: ComparisonViewMode = 'overlay';
let blinkSide: BlinkFrameSide = 'active';
let blinkTimer: number | null = null;
const listeners = new Set<PinnedRefListener>();
const modeListeners = new Set<CompareModeListener>();

function isValidCompareMode(mode: unknown): mode is ComparisonViewMode {
  return mode === 'overlay' || mode === 'diff' || mode === 'blink';
}

function cloneRecord<T extends Record<string, unknown>>(rec: T | undefined): T | undefined {
  if (!rec || typeof rec !== 'object') return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = v;
  }
  return out as T;
}

function cloneHostedEntry(entry: HostedSightlineEntry): HostedSightlineEntry {
  const cloned: HostedSightlineEntry = { ...entry };
  if (Array.isArray(entry.lines)) cloned.lines = [...entry.lines];
  if (entry.W_kms) cloned.W_kms = cloneRecord(entry.W_kms);
  if (entry.logN) cloned.logN = cloneRecord(entry.logN);
  if (entry.logN_aod) cloned.logN_aod = cloneRecord(entry.logN_aod);
  if (entry.n_fit) cloned.n_fit = cloneRecord(entry.n_fit);
  if (entry.p0) cloned.p0 = [...entry.p0] as [number, number, number];
  if (entry.p1) cloned.p1 = [...entry.p1] as [number, number, number];
  if (entry.ions && typeof entry.ions === 'object') {
    const ionsCopy: NonNullable<HostedSightlineEntry['ions']> = {};
    for (const [k, v] of Object.entries(entry.ions)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      ionsCopy[k] = v && typeof v === 'object' ? { ...v } : v;
    }
    cloned.ions = ionsCopy;
  }
  return cloned;
}

function normalizeCatalog(catalog: HostedSightlineEntry[] | undefined): HostedSightlineEntry[] {
  if (!Array.isArray(catalog)) return [];
  const seen = new Set<string>();
  const out: HostedSightlineEntry[] = [];
  for (const entry of catalog) {
    if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string') continue;
    const trimmed = entry.id.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    const cloned = cloneHostedEntry(entry);
    cloned.id = trimmed;
    out.push(cloned);
    if (out.length >= MAX_COMPARISON_CATALOG) break;
  }
  return out;
}

function clonePinnedRef(ref: PinnedComparisonRef): PinnedComparisonRef {
  return {
    ...ref,
    id: ref.id.trim(),
    catalog: normalizeCatalog(ref.catalog),
    spectrum: Array.isArray(ref.spectrum)
      ? cloneIonSpectra(ref.spectrum.slice(0, MAX_COMPARISON_SPECTRA))
      : null,
    ...(ref.object ? { object: { ...ref.object } } : {}),
    ...(ref.fallbackRadial
      ? {
          fallbackRadial: {
            ion: ref.fallbackRadial.ion,
            points: Array.isArray(ref.fallbackRadial.points)
              ? ref.fallbackRadial.points
                  .slice(0, MAX_COMPARISON_FALLBACK_POINTS)
                  .map((p) => ({ ...p }))
              : [],
          },
        }
      : {}),
  };
}

function notify(): void {
  for (const fn of listeners) {
    try {
      fn(pinnedRef ? clonePinnedRef(pinnedRef) : null);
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
  if (
    blinkTimer !== null &&
    typeof window !== 'undefined' &&
    typeof window.clearInterval === 'function'
  ) {
    window.clearInterval(blinkTimer);
  }
  blinkTimer = null;
}

function syncBlinkTimer(): void {
  stopBlinkTimer();
  if (
    compareMode !== 'blink' ||
    !pinnedRef ||
    typeof window === 'undefined' ||
    typeof window.setInterval !== 'function'
  ) {
    return;
  }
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
  if (!isValidCompareMode(mode)) return;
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
  return pinnedRef ? clonePinnedRef(pinnedRef) : null;
}

export function setPinnedRef(ref: PinnedComparisonRef | null): void {
  if (ref !== null) {
    if (
      !ref ||
      typeof ref !== 'object' ||
      typeof ref.id !== 'string' ||
      ref.id.trim().length === 0 ||
      !Number.isFinite(ref.pinnedAt)
    ) {
      return;
    }
    pinnedRef = clonePinnedRef(ref);
    syncBlinkTimer();
    notify();
    return;
  }
  pinnedRef = null;
  compareMode = 'overlay';
  blinkSide = 'active';
  stopBlinkTimer();
  notifyMode();
  notify();
}

export function patchPinnedRef(
  expectedPinnedAt: number,
  patch: Partial<PinnedComparisonRef>,
): boolean {
  if (!Number.isFinite(expectedPinnedAt)) return false;
  if (!pinnedRef || pinnedRef.pinnedAt !== expectedPinnedAt) return false;
  if (patch.id !== undefined && (typeof patch.id !== 'string' || patch.id.trim().length === 0)) {
    return false;
  }
  if (patch.pinnedAt !== undefined && !Number.isFinite(patch.pinnedAt)) {
    return false;
  }
  pinnedRef = clonePinnedRef({ ...pinnedRef, ...patch });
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
  if (!Array.isArray(spectra)) return [];
  return spectra.map((s) => ({
    ...s,
    velocity: s.velocity ? new Float32Array(s.velocity) : new Float32Array(0),
    intrinsic: s.intrinsic ? new Float32Array(s.intrinsic) : new Float32Array(0),
    noisy: s.noisy ? new Float32Array(s.noisy) : new Float32Array(0),
    voigtFit: s.voigtFit ? new Float32Array(s.voigtFit) : new Float32Array(0),
    ...(s.fluxErr ? { fluxErr: new Float32Array(s.fluxErr) } : {}),
    ...(s.atom ? { atom: { ...s.atom } } : {}),
    ...(s.line ? { line: s.line } : {}),
    ...(s.bTurbKms !== undefined ? { bTurbKms: s.bTurbKms } : {}),
    components: Array.isArray(s.components) ? s.components.map((c) => ({ ...c })) : [],
  }));
}

/** Produce a compact, legible reference label for toolbar pills and plot legends. */
export function formatShortCompareLabel(
  label: string,
  rayLabel?: string,
  maxLen = 18,
): string {
  const cap = Number.isFinite(maxLen) ? Math.max(4, Math.floor(maxLen)) : 18;
  const safeLabel = typeof label === 'string' ? label : '';
  const cleanName = safeLabel
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  let base = cleanName || safeLabel.trim() || 'Ref';
  if (base.length > cap) {
    const idMatch = base.match(/^(?:Subhalo|Halo|Cluster|Galaxy)\s+([#A-Za-z0-9._-]+)$/i);
    if (idMatch && idMatch[1]) {
      base = idMatch[1];
    }
  }
  const cleanRay = typeof rayLabel === 'string' ? rayLabel.trim() : '';
  const combined =
    cleanRay.length > 0 && base.length + cleanRay.length + 3 <= cap
      ? `${base} (${cleanRay})`
      : base;
  if (combined.length <= cap) return combined;
  return `${combined.slice(0, Math.max(4, cap - 1)).trimEnd()}…`;
}
