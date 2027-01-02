/**
 * One rule table for which 2D Maps and Spectra controls apply in the current state.
 *
 * Pure functions (type imports only), so the table is unit-tested directly. Each rule maps a control key to the
 * reason it does not apply (shown as its data-tooltip) or null when it applies; the `effective*` helpers return the
 * value that is actually used, so a control left in a state that no longer applies never drives the result or the
 * labels. Surfaces apply the reasons through gateControl (lib/controlGate.ts).
 */
import type { IonSpectrum, ScaleId } from '../types';

export type ControlRules = Record<string, string | null>;

// ---------------------------------------------------------------------------
// 2D Maps
// ---------------------------------------------------------------------------

export type Maps2DMode = 'column' | 'density_weighted' | 'slice' | 'max';

export const NO_MAP_REASON = 'No simulation map loaded';
export const PV_NONE_REASON = 'PV needs a loaded snapshot or IFU cube';
export const FITS_MODE_REASON = 'The loaded FITS image fixes the map mode';
export const COLUMN_INTENSIVE_REASON = 'Column integral is only defined for densities; use Density-Weighted or Slice';
export const SLICE_DEPTH_REASON = 'Depth offset needs a volume cube';
export const FIELD_NEEDS_SNAPSHOT_REASON = 'Needs a loaded snapshot';
export const BLINK_NEEDS_REFERENCE_REASON = 'Blink needs a second real map; change the field or axis first';

export interface Maps2DFacts {
  /** A real simulation or FITS map is shown (not null, not the procedural placeholder). */
  hasRealMap: boolean;
  loadedFits: boolean;
  pvSource: 'snapshot' | 'ifu' | 'hosted-cube' | 'none' | null;
  pvNoneReason?: string | null;
  /** meta.extensive of the selected field (densities and columns). */
  fieldExtensive: boolean;
  hasVolumeCube: boolean;
  /** A previous real map exists to blink against. */
  hasReferenceMap: boolean;
}

export function maps2DControlRules(f: Maps2DFacts): ControlRules {
  const hasRealMap = Boolean(f?.hasRealMap);
  const noMap = hasRealMap ? null : NO_MAP_REASON;
  const pvValid = f?.pvSource === 'snapshot' || f?.pvSource === 'ifu' || f?.pvSource === 'hosted-cube';
  const trimmedPvReason = typeof f?.pvNoneReason === 'string' ? f.pvNoneReason.trim() : '';
  const pvReason = trimmedPvReason.length > 0 ? trimmedPvReason : PV_NONE_REASON;
  return {
    export: noMap,
    regionTools: noMap,
    blink: noMap ?? (f?.hasReferenceMap ? null : BLINK_NEEDS_REFERENCE_REASON),
    pvSlit: noMap ?? (pvValid ? null : pvReason),
    mode: f?.loadedFits ? FITS_MODE_REASON : null,
    'mode:column': f?.fieldExtensive ? null : COLUMN_INTENSIVE_REASON,
    sliceDepth: f?.hasVolumeCube ? null : SLICE_DEPTH_REASON,
  };
}

/** A column (LOS integral) of an intensive field has no meaning, so it falls back to the density-weighted mean. */
export function effectiveMaps2DMode<M extends Maps2DMode>(mode: M, fieldExtensive: boolean): M | 'density_weighted' {
  return mode === 'column' && !fieldExtensive ? 'density_weighted' : mode;
}

/**
 * Reason a 2D field cannot render for the current object, or null. Hosted objects only have volume-cube fields;
 * a loaded snapshot (local file or native) renders every field on the backend.
 */
export function map2DFieldReason(hasVolumeField: boolean, isLocalSnapshot: boolean): string | null {
  return isLocalSnapshot || hasVolumeField ? null : FIELD_NEEDS_SNAPSHOT_REASON;
}

// ---------------------------------------------------------------------------
// Spectra
// ---------------------------------------------------------------------------

export type UvLsfId = 'cos_g130m_lp4' | 'cos_g160m_lp4';
export type SpectraLsfMode = 'instrument' | 'gaussian' | 'none';

export const UV_LSF_NAMES: Readonly<Record<UvLsfId, string>> = {
  cos_g130m_lp4: 'COS G130M',
  cos_g160m_lp4: 'COS G160M',
};

/** Observed wavelengths [A] tabulated in the STScI LP4 LSF files (crates/cgs-core/data/cos_lsf). */
export const COS_GRATING_RANGE_A: Readonly<Record<UvLsfId, readonly [number, number]>> = {
  cos_g130m_lp4: [1134, 1430],
  cos_g160m_lp4: [1420, 1782],
};

/** COS FUVB/FUVA detector segment gaps [A] inside each cenwave's tabulated range. */
export const COS_SEGMENT_GAP_A: Readonly<Record<UvLsfId, readonly [number, number]>> = {
  cos_g130m_lp4: [1274, 1310],
  cos_g160m_lp4: [1580, 1617],
};

/** The tabulated LSF one of these spectra was made with. */
export function drawnCosLsf(spectra: readonly Pick<IonSpectrum, 'lsf'>[]): UvLsfId | undefined {
  return spectra.find((s) => s.lsf?.cos)?.lsf?.cos;
}

/** `#` text for a file: per band, what its lines were made with; line names only where a band is mixed. */
export function drawnLsfText(spectra: readonly Pick<IonSpectrum, 'lsf' | 'band' | 'label'>[]): string {
  const bands = new Map<string, Map<string, string[]>>();
  for (const s of spectra) {
    const made = !s.lsf ? 'not recorded' : s.lsf.cos ? `HST/${UV_LSF_NAMES[s.lsf.cos]} LP4 table` : s.lsf.r > 0 ? String(s.lsf.r) : 'no LSF';
    const band = bands.get(s.band) ?? new Map<string, string[]>();
    bands.set(s.band, band.set(made, [...(band.get(made) ?? []), s.label]));
  }
  return [...bands]
    .map(([name, made]) => `${name} ${[...made].map(([m, lines]) => (made.size > 1 ? `${m} (${lines.join(', ')})` : m)).join(', ')}`)
    .join('; ');
}

const hasOwn = (obj: object, key: string): boolean =>
  typeof key === 'string' && Object.prototype.hasOwnProperty.call(obj, key);

const cosRange = (
  table: Readonly<Record<UvLsfId, readonly [number, number]>>,
  lsf: UvLsfId,
): readonly [number, number] | null => {
  if (!hasOwn(table, lsf)) return null;
  const range = table[lsf];
  if (!range || !Number.isFinite(range[0]) || !Number.isFinite(range[1]) || range[1] < range[0]) {
    return null;
  }
  return range;
};

/** Whether observed wavelength `lambdaObsA` [A] falls inside this COS grating's table. */
export function cosTableCovers(lsf: UvLsfId, lambdaObsA: number): boolean {
  const range = cosRange(COS_GRATING_RANGE_A, lsf);
  if (!range || !Number.isFinite(lambdaObsA)) return false;
  return lambdaObsA >= range[0] && lambdaObsA <= range[1];
}

/** Whether observed wavelength `lambdaObsA` [A] falls inside the COS FUVB/FUVA detector gap. */
export function cosInSegmentGap(lsf: UvLsfId, lambdaObsA: number): boolean {
  const range = cosRange(COS_SEGMENT_GAP_A, lsf);
  if (!range || !Number.isFinite(lambdaObsA)) return false;
  return lambdaObsA > range[0] && lambdaObsA < range[1];
}

export const SALSA_FIXED_REASON = 'Fixed by the SALSA spectrum (instrument, R); Clear to adjust';
export const LSF_OFF_REASON = 'LSF off in Settings';
export const LSF_GAUSSIAN_REASON = 'Settings use a Gaussian LSF';
export const HOSTED_COS_REASON = 'Tabulated COS LSF applies to live casts only';
export const LIBRARY_RAY_REASON = 'Applies to new rays only';
export const NOISE_OFF_REASON = 'Noise layer off';
export const LIBRARY_TURB_REASON = 'Library spectra have thermal widths only; applies to new rays';
export const FRAME_REST_ONLY_REASON = 'Observed frame needs z_obs > 0';

export interface SpectraFacts {
  lsfMode: SpectraLsfMode;
  /** A precomputed SALSA spectrum fixes instrument, R and S/N. */
  salsaFixed: boolean;
  /** Hosted THOR spectra are convolved in the client with a Gaussian of R(UV). */
  hosted: boolean;
  /** A line generated on the fly is on screen (it uses the turbulence setting even beside library lines). */
  generatedLines?: boolean;
  zObs: number;
  showNoise: boolean;
  /** Rest wavelengths [A] of the UV lines in view. */
  uvLinesRestA: readonly number[];
  /** Observatory short name and, per band, whether any line of that band falls in its window at z_obs (absent: unknown). */
  presetName?: string;
  bandObservable?: Readonly<Partial<Record<'UV' | 'EUV' | 'X-ray', boolean>>>;
}

/** Short name of a server estimator id, for the line that says how a sightline was made. */
export function estimatorLabel(id: string | undefined): string {
  if (id === 'kernel_integral') return 'Kernel integral';
  if (id === 'grid_cell_intersection') return 'Grid cells';
  return id?.startsWith('nearest_cell') ? 'Nearest cell' : '';
}

/** Short warning when the star-forming gas rule could not be applied to these cells, else ''. */
export function coldPhaseWarning(rule: string | undefined): string {
  return rule?.startsWith('not applied') ? 'Star-forming gas not corrected' : '';
}

export function cosGratingReason(lsf: UvLsfId, zObs: number, uvLinesRestA: readonly number[]): string | null {
  const range = cosRange(COS_GRATING_RANGE_A, lsf);
  if (!range) return `Unknown COS grating: ${String(lsf ?? '')}`;
  const [lo, hi] = range;
  const z = Number.isFinite(zObs) && zObs > 0 ? zObs : 0;
  const lines = Array.isArray(uvLinesRestA) ? uvLinesRestA : [];
  // No spectra yet: nothing to check against, so the choice stays open until the first cast.
  if (
    lines.length === 0 ||
    lines.some((l) => typeof l === 'number' && Number.isFinite(l) && l > 0 && l * (1 + z) >= lo && l * (1 + z) <= hi)
  ) {
    return null;
  }
  return `No line falls in ${UV_LSF_NAMES[lsf]} (${lo} to ${hi} Å) at z = ${z.toFixed(2)}`;
}

export function spectraControlRules(f: SpectraFacts): ControlRules {
  const safeZ = Number.isFinite(f?.zObs) && f.zObs > 0 ? f.zObs : 0;
  const presetLabel =
    typeof f?.presetName === 'string' && f.presetName.trim().length > 0
      ? f.presetName.trim()
      : 'observatory';
  const salsa = f?.salsaFixed ? SALSA_FIXED_REASON : null;
  const lsfOff = f?.lsfMode === 'none' ? LSF_OFF_REASON : null;
  const uvLsf = salsa ?? lsfOff ?? (f?.hosted ? HOSTED_COS_REASON : null);
  const cos = uvLsf ?? (f?.lsfMode === 'gaussian' ? LSF_GAUSSIAN_REASON : null);
  const rules: ControlRules = {
    preset: salsa,
    uvLsf,
    estimator: salsa ?? (f?.hosted && !f?.generatedLines ? LIBRARY_RAY_REASON : null),
    rUV: salsa ?? lsfOff,
    rEUV: salsa ?? lsfOff,
    rXray: salsa ?? lsfOff,
    bTurb: salsa ?? (f?.hosted && !f?.generatedLines ? LIBRARY_TURB_REASON : null),
    snr: salsa ?? (f?.showNoise ? null : NOISE_OFF_REASON),
    frame: safeZ > 0 ? null : FRAME_REST_ONLY_REASON,
  };
  for (const band of ['UV', 'EUV', 'X-ray'] as const) {
    const seen = f?.bandObservable?.[band];
    rules[`band:${band}`] =
      seen === false ? `No ${band} line falls in the ${presetLabel} window at z = ${safeZ.toFixed(2)}` : null;
  }
  for (const id of Object.keys(COS_GRATING_RANGE_A) as UvLsfId[]) {
    rules[`uvLsf:${id}`] = cos ?? cosGratingReason(id, safeZ, f?.uvLinesRestA ?? []);
  }
  return rules;
}

/** The tabulated UV LSF that is actually applied (undefined: Gaussian R or no LSF). Choosing it selects HST/COS. */
export function effectiveUvLsf(stored: UvLsfId | undefined, presetId: string, f: SpectraFacts): UvLsfId | undefined {
  if (!stored || !hasOwn(COS_GRATING_RANGE_A, stored) || presetId !== 'hst-cos') return undefined;
  return spectraControlRules(f)[`uvLsf:${stored}`] ? undefined : stored;
}

function compactR(r: number): string {
  if (!Number.isFinite(r) || r <= 0) return '—';
  if (r >= 1000) {
    const k = r / 1000;
    return Number.isInteger(k) ? `${k}k` : `${k.toFixed(1)}k`;
  }
  return String(Math.round(r));
}

/** Pill and status-bar label for the LSF of the drawn spectra. `uvLsf`: the tabulated LSF one of them was made with. */
export function spectraLsfLabel(opts: {
  lsfMode: SpectraLsfMode;
  uvLsf: UvLsfId | undefined;
  rActive: number;
  salsa?: { instrument?: string | null; resolutionR?: number | null } | null;
}): string {
  if (opts?.salsa) {
    const r = opts.salsa.resolutionR;
    const rText = typeof r === 'number' && Number.isFinite(r) && r > 0 ? `R ${compactR(r)}` : '';
    const inst =
      typeof opts.salsa.instrument === 'string' && opts.salsa.instrument.trim().length > 0
        ? opts.salsa.instrument.trim()
        : 'SALSA';
    return [inst, rText].filter(Boolean).join(' ');
  }
  if (opts?.lsfMode === 'none') return 'No LSF';
  if (opts?.uvLsf && hasOwn(UV_LSF_NAMES, opts.uvLsf)) return UV_LSF_NAMES[opts.uvLsf];
  return `R ${compactR(opts?.rActive)}`;
}

// ---------------------------------------------------------------------------
// Frame labels per scale
// ---------------------------------------------------------------------------

/** Cosmic-web (IGM) and cluster (ICM) boxes have no host disk, so the ray is described in box-frame terms. */
export function scaleHasDisk(scale: ScaleId): boolean {
  return scale === 'CGM' || scale === 'ISM';
}

export function rayLabels(scale: ScaleId): { impact: string; azimuth: string; inclination: string; mapTag: string } {
  return scaleHasDisk(scale)
    ? { impact: 'Impact b', azimuth: 'Azimuth φ', inclination: 'Inclination θ', mapTag: 'Sightline b' }
    : { impact: 'Offset from centre', azimuth: 'Direction φ', inclination: 'Direction θ', mapTag: 'Sightline offset' };
}

const AXIS_DISK_LABELS: Readonly<Record<'xy' | 'xz' | 'yz', string>> = {
  xy: 'XY (Face-On)',
  xz: 'XZ (Edge-On)',
  yz: 'YZ (Side)',
};

export function axisPlaneLabel(axis: 'xy' | 'xz' | 'yz', scale: ScaleId): string {
  if (scaleHasDisk(scale) && hasOwn(AXIS_DISK_LABELS, axis)) {
    return AXIS_DISK_LABELS[axis];
  }
  return `${String(axis ?? '').toUpperCase()} plane`;
}
