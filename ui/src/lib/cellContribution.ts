/**
 * Cell contribution view: which gas cells of a sightline produce the absorption in a velocity window.
 * Pure helpers (parse, colour, CSV, window rules) for the Spectra pane; the backend is
 * `attribution` on `/api/ray/cast` and `/api/hosted/raycast` (`cgs-core::tau_attribution`).
 */

export interface AttributedCell {
  cellIndex: number;
  /** Path coordinate along the ray from its start [kpc]. */
  sKpc: number;
  vLosKms: number;
  logT: number;
  logNh: number;
  logZ: number;
  tauSum: number;
  /** Share of the window optical depth, 0..1. */
  fraction: number;
  /** This cell's own tau over the window pixels (empty when the server did not send it). */
  profile: number[];
}

export interface CellAttribution {
  vLoKms: number;
  vHiKms: number;
  velocityKms: number[];
  tau: number[];
  tauTotal: number;
  /** Cells with non-zero tau in the window; `cells` holds at most the server cap (largest first). */
  numContributing: number;
  cells: AttributedCell[];
  /** Ray length used for the request [kpc]; the path strip spans 0..rayLengthKpc. */
  rayLengthKpc: number;
}

export type CellColorBy = 'logT' | 'logNh';

const num = (x: unknown): number | null => {
  const v = typeof x === 'number' ? x : Number.NaN;
  return Number.isFinite(v) ? v : null;
};

function numArray(x: unknown): number[] {
  return Array.isArray(x) ? x.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)) : [];
}

function nonNegNumArray(x: unknown): number[] {
  return Array.isArray(x)
    ? x.map((v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0))
    : [];
}

/** Parse the `attribution` object of a ray response; null when absent or malformed. */
export function parseCellAttribution(raw: unknown, rayLengthKpc: number): CellAttribution | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  const rawVLo = num(a.v_lo_kms);
  const rawVHi = num(a.v_hi_kms);
  const tauTotal = num(a.tau_total);
  if (rawVLo === null || rawVHi === null || tauTotal === null || !Array.isArray(a.cells)) return null;
  const vLo = Math.min(rawVLo, rawVHi);
  const vHi = Math.max(rawVLo, rawVHi);
  const safeTauTotal = Math.max(0, tauTotal);
  const safeRayLength = Number.isFinite(rayLengthKpc) && rayLengthKpc > 0 ? rayLengthKpc : 0;
  const velocityKms = numArray(a.velocity_kms);
  const rawTau = nonNegNumArray(a.tau);
  const tau = rawTau.length === velocityKms.length ? rawTau : [];
  const cells: AttributedCell[] = [];
  for (const item of a.cells as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    const sKpcRaw = num(c.s_kpc);
    const fractionRaw = num(c.fraction);
    if (sKpcRaw === null || fractionRaw === null) continue;
    const rawIdx = num(c.cell_index);
    const rawProfile = nonNegNumArray(c.profile);
    cells.push({
      cellIndex: rawIdx !== null && Number.isInteger(rawIdx) && rawIdx >= 0 ? rawIdx : -1,
      sKpc: Math.max(0, sKpcRaw),
      vLosKms: num(c.v_los_kms) ?? 0,
      logT: num(c.log_t) ?? Number.NaN,
      logNh: num(c.log_nh) ?? Number.NaN,
      logZ: num(c.log_z) ?? Number.NaN,
      tauSum: Math.max(0, num(c.tau_sum) ?? 0),
      fraction: Math.max(0, Math.min(1, fractionRaw)),
      profile: rawProfile.length === velocityKms.length ? rawProfile : [],
    });
  }
  const rawNumContrib = num(a.num_contributing);
  return {
    vLoKms: vLo,
    vHiKms: vHi,
    velocityKms,
    tau,
    tauTotal: safeTauTotal,
    numContributing:
      rawNumContrib !== null ? Math.max(cells.length, Math.floor(rawNumContrib)) : cells.length,
    cells,
    rayLengthKpc: safeRayLength,
  };
}

/** Share of the window tau held by the first `n` cells (already sorted largest first). */
export function topShare(cells: readonly AttributedCell[], n: number): number {
  if (!(n > 0) || cells.length === 0) return 0;
  const limit = Math.min(Math.floor(n), cells.length);
  let s = 0;
  for (let i = 0; i < limit; i++) {
    const f = cells[i].fraction;
    if (Number.isFinite(f) && f > 0) s += f;
  }
  return Math.min(1, s);
}

/** 0..1 position of a cell on the ray, for the 3D parcel marker. */
export function pathFraction(sKpc: number, rayLengthKpc: number): number {
  if (!Number.isFinite(rayLengthKpc) || !(rayLengthKpc > 0)) return 0.5;
  if (Number.isNaN(sKpc)) return 0.5;
  return Math.max(0, Math.min(1, sKpc / rayLengthKpc));
}

// Sequential ramp (dark blue to yellow, viridis-like); every stop reads on both Calm Graphite and light surfaces.
const RAMP: readonly (readonly [number, number, number])[] = [
  [68, 1, 84],
  [59, 82, 139],
  [33, 145, 140],
  [94, 201, 98],
  [253, 231, 37],
];

export const CELL_COLOR_RANGE: Record<CellColorBy, readonly [number, number]> = {
  logT: [3.5, 7],
  logNh: [-6, 1],
};

/** Colour of a value on the ramp; neutral grey for non-finite values. */
export function cellRampColor(value: number, by: CellColorBy): string {
  if (!Number.isFinite(value)) return 'rgb(128,128,128)';
  const [lo, hi] = CELL_COLOR_RANGE[by];
  const span = hi - lo;
  if (!(span > 0)) return 'rgb(128,128,128)';
  const f = Math.max(0, Math.min(1, (value - lo) / span));
  const x = f * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(x));
  const t = x - i;
  const c = RAMP[i].map((v, k) => Math.round(v + (RAMP[i + 1][k] - v) * t));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

/** Velocity window around a fitted component: centre +/- 2b, never narrower than 10 km/s each side. */
export function windowFromComponent(v: number, b: number): [number, number] | null {
  if (!Number.isFinite(v)) return null;
  const half = Math.max(10, 2 * (Number.isFinite(b) ? Math.abs(b) : 0));
  const lo = v - half;
  const hi = v + half;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  return [lo, hi];
}

export const CELL_CSV_HEADERS = [
  'cell_index',
  'share',
  'tau_sum',
  'path_kpc',
  'log_t_k',
  'log_nh_cm3',
  'log_z_zsun',
  'v_los_kms',
] as const;

export function cellCsvRows(
  cells: readonly AttributedCell[],
): (string | number)[][] {
  return cells.map((c) => [
    Number.isFinite(c.cellIndex) ? c.cellIndex : -1,
    Number.isFinite(c.fraction) ? c.fraction.toPrecision(6) : '',
    Number.isFinite(c.tauSum) ? c.tauSum.toPrecision(6) : '',
    Number.isFinite(c.sKpc) ? c.sKpc.toFixed(4) : '',
    Number.isFinite(c.logT) ? c.logT.toFixed(3) : '',
    Number.isFinite(c.logNh) ? c.logNh.toFixed(3) : '',
    Number.isFinite(c.logZ) ? c.logZ.toFixed(3) : '',
    Number.isFinite(c.vLosKms) ? c.vLosKms.toFixed(2) : '',
  ]);
}

/** Why a ray has no cell data, or null when attribution can be requested. */
export function cellDataUnavailableReason(s: {
  source: string | null;
  serverSource: string | null;
  serverSynthetic: boolean;
  isCompound: boolean;
  isLocalSnapshot: boolean;
  hasCastParams: boolean;
}): string | null {
  if (s.isCompound) return 'Compound ray has no per-cell record';
  if (s.source !== 'rust-local') return 'Precomputed or preview spectrum has no cell data';
  if (s.serverSynthetic) return 'Procedural stand-in, not simulation cells';
  if (!s.isLocalSnapshot && s.serverSource !== 'hosted_option_b') return 'No gas cells for this ray';
  if (!s.hasCastParams) return 'No gas cells for this ray';
  return null;
}
