/**
 * Observatory Presets & Live Cosmological Redshift (z_obs) Simulator
 *
 * Provides realistic spectrograph presets across FUV, Optical, NIR, and X-ray
 * bands together with a lightweight synchronized reactive state store shared
 * across the Detectability view, SpectraPane instrument popover, and
 * IonZoomModal header.
 */

export type ObservatoryBand = 'FUV' | 'Optical' | 'NIR' | 'X-ray' | 'Soft X-ray';

export interface ObservatoryPreset {
  /** Stable identifier (e.g. "hst-cos", "keck-hires"). */
  id: string;
  /** Full display label shown in preset selectors. */
  name: string;
  /** Compact label for badges and pills. */
  shortName: string;
  /** Nominal spectral resolving power R = λ / Δλ. */
  R: number;
  /** Reference continuum S/N per resolution element. */
  snr: number;
  /** Minimum observed wavelength coverage [Å]. */
  lambdaMinA: number;
  /** Maximum observed wavelength coverage [Å]. */
  lambdaMaxA: number;
  /** Astrophysical wavelength regime. */
  band: ObservatoryBand;
  /** Corresponding studio spectrograph channel for R updates. */
  studioBand: 'UV' | 'EUV' | 'X-ray';
}

export const OBSERVATORY_PRESETS: ReadonlyArray<ObservatoryPreset> = [
  {
    id: 'hst-cos',
    name: 'HST/COS (G130M+G160M)',
    shortName: 'HST/COS',
    R: 18000,
    snr: 25,
    lambdaMinA: 1135,
    lambdaMaxA: 1795,
    band: 'FUV',
    studioBand: 'UV',
  },
  {
    id: 'keck-hires',
    name: 'Keck/HIRES',
    shortName: 'Keck/HIRES',
    R: 45000,
    snr: 40,
    lambdaMinA: 3000,
    lambdaMaxA: 10000,
    band: 'Optical',
    studioBand: 'UV',
  },
  {
    id: 'vlt-uves',
    name: 'VLT/UVES',
    shortName: 'VLT/UVES',
    R: 50000,
    snr: 45,
    lambdaMinA: 3050,
    lambdaMaxA: 10400,
    band: 'Optical',
    studioBand: 'UV',
  },
  {
    id: 'jwst-nirspec',
    name: 'JWST/NIRSpec (G235H)',
    shortName: 'JWST/NIRSpec',
    R: 2700,
    snr: 30,
    lambdaMinA: 16600,
    lambdaMaxA: 31700,
    band: 'NIR',
    studioBand: 'UV',
  },
  {
    id: 'athena-xifu',
    name: 'Athena/X-IFU',
    shortName: 'Athena/X-IFU',
    R: 2500,
    snr: 20,
    lambdaMinA: 1.0,
    lambdaMaxA: 62.0,
    band: 'X-ray',
    studioBand: 'X-ray',
  },
  {
    id: 'lem',
    name: 'LEM (2 eV)',
    shortName: 'LEM',
    R: 3000,
    snr: 20,
    lambdaMinA: 6.2,
    lambdaMaxA: 62.0,
    band: 'Soft X-ray',
    studioBand: 'X-ray',
  },
];

export const DEFAULT_OBSERVATORY_ID = 'hst-cos';

export const OBSERVATORY_PRESETS_BY_ID: Readonly<Record<string, ObservatoryPreset>> =
  Object.fromEntries(OBSERVATORY_PRESETS.map((preset) => [preset.id, preset]));

const OBSERVATORY_PRESETS_MAP = new Map<string, ObservatoryPreset>(
  OBSERVATORY_PRESETS.map((preset) => [preset.id, preset]),
);

/** Look up a preset by id, falling back cleanly to the default HST/COS preset. */
export function getObservatoryPreset(id: string): ObservatoryPreset {
  if (typeof id === 'string') {
    const preset = OBSERVATORY_PRESETS_MAP.get(id);
    if (preset) return preset;
  }
  return OBSERVATORY_PRESETS[0];
}

/** Cosmologically redshifted observed wavelength: λ_obs = λ_0 * (1 + z_obs) [Å]. */
export function observedWavelengthA(lambda0A: number, zObs: number): number {
  const lam = Number.isFinite(lambda0A) && lambda0A > 0 ? lambda0A : 0;
  const z = Number.isFinite(zObs) ? Math.max(0, zObs) : 0;
  const obs = lam * (1 + z);
  return Number.isFinite(obs) && obs > 0 ? obs : 0;
}

/** True when λ_obs falls within the inclusive wavelength coverage of `preset`. */
export function isInObservatoryBand(lambdaObsA: number, preset: ObservatoryPreset): boolean {
  if (!preset || typeof preset !== 'object') return false;
  const { lambdaMinA, lambdaMaxA } = preset;
  if (
    !Number.isFinite(lambdaObsA) ||
    lambdaObsA <= 0 ||
    !Number.isFinite(lambdaMinA) ||
    !Number.isFinite(lambdaMaxA) ||
    lambdaMinA <= 0 ||
    lambdaMaxA < lambdaMinA
  ) {
    return false;
  }
  return lambdaObsA >= lambdaMinA && lambdaObsA <= lambdaMaxA;
}

/** Return all observatory presets whose wavelength window covers `lambdaObsA`. */
export function matchingObservatories(lambdaObsA: number): ObservatoryPreset[] {
  if (!Number.isFinite(lambdaObsA) || lambdaObsA <= 0) return [];
  return OBSERVATORY_PRESETS.filter((preset) => isInObservatoryBand(lambdaObsA, preset));
}

/** Format an observed wavelength [Å] compactly for badges and ion rows. */
export function formatObservedWavelengthA(lambdaA: number): string {
  if (!Number.isFinite(lambdaA) || lambdaA <= 0) return '—';
  if (lambdaA >= 1000) return String(Math.round(lambdaA));
  if (lambdaA >= 100) return lambdaA.toFixed(1);
  return lambdaA.toFixed(2);
}

/** Format the active observatory window summary, e.g. `1135–1795 Å, R 18,000`. */
export function formatObservatoryWindow(preset: ObservatoryPreset, includeR = true): string {
  if (
    !preset ||
    typeof preset !== 'object' ||
    !Number.isFinite(preset.lambdaMinA) ||
    !Number.isFinite(preset.lambdaMaxA) ||
    preset.lambdaMinA <= 0 ||
    preset.lambdaMaxA < preset.lambdaMinA
  ) {
    return '—';
  }
  const fmtBound = (v: number) => (v < 100 ? v.toFixed(1) : String(Math.round(v)));
  const span = `${fmtBound(preset.lambdaMinA)}–${fmtBound(preset.lambdaMaxA)} Å`;
  if (!includeR || !Number.isFinite(preset.R) || preset.R <= 0) {
    return span;
  }
  return `${span}, R ${preset.R.toLocaleString('en-US')}`;
}

export interface ObservatoryState {
  presetId: string;
  preset: ObservatoryPreset;
  zObs: number;
}

export type ObservatoryListener = (state: ObservatoryState) => void;

let activeState: ObservatoryState = {
  presetId: DEFAULT_OBSERVATORY_ID,
  preset: getObservatoryPreset(DEFAULT_OBSERVATORY_ID),
  zObs: 0,
};

const listeners = new Set<ObservatoryListener>();

function emit(): void {
  const snapshot: ObservatoryState = { ...activeState };
  for (const fn of listeners) {
    try {
      fn(snapshot);
    } catch {
      // keep other subscribers isolated
    }
  }
}

/** Read the current synchronized observatory preset and observed redshift z_obs. */
export function getObservatoryState(): ObservatoryState {
  return { ...activeState };
}

/** Select an observatory preset by ID and notify all subscribers. */
export function setObservatoryPreset(id: string): ObservatoryState {
  if (typeof id !== 'string') return getObservatoryState();
  const preset = OBSERVATORY_PRESETS_MAP.get(id);
  if (!preset) return getObservatoryState();
  if (activeState.presetId === preset.id) return getObservatoryState();
  activeState = {
    ...activeState,
    presetId: preset.id,
    preset,
  };
  emit();
  return getObservatoryState();
}

/** Update the observed cosmological redshift z_obs and notify all subscribers. */
export function setObservedRedshift(z: number): ObservatoryState {
  const raw = Number.isFinite(z) ? Math.max(0, Math.min(10, z)) : 0;
  const rounded = Math.round(raw * 10000) / 10000;
  const clamped = rounded === 0 ? 0 : rounded;
  if (Math.abs(activeState.zObs - clamped) < 1e-6) return getObservatoryState();
  activeState = {
    ...activeState,
    zObs: clamped,
  };
  emit();
  return getObservatoryState();
}

/** Subscribe to synchronized observatory preset & z_obs updates. */
export function subscribeObservatory(fn: ObservatoryListener): () => void {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
