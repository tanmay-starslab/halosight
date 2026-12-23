/** Request builder for `POST /api/maps/render` (general temet-style field maps). */

export type MapMethodUi = 'proj' | 'slice' | 'maxip' | 'minip';
export type MapWeightUi = 'mass' | 'volume' | 'none';
export type MapViewUi = 'face' | 'edge' | 'xy' | 'xz' | 'yz';
export type MapDepositionUi = 'fast' | 'exact_cubic' | 'exact_wendland';

export interface MapFieldOption {
  value: string;
  label: string;
  /** Density-like: a projection is a column, not a weighted mean. */
  extensive: boolean;
  /** Signed quantity drawn with a diverging colormap. */
  signed?: boolean;
}

export interface MapUiState {
  field: string;
  method: MapMethodUi;
  weight: MapWeightUi;
  view: MapViewUi;
  deposition: MapDepositionUi;
  widthRvir: number;
  nPix: number;
}

export interface MapRenderBody {
  field: string;
  method: 'column' | 'weighted' | 'slice' | 'maxip' | 'minip' | 'maxip_temet' | 'minip_temet' | 'histo' | 'histo_maxip' | 'histo_minip' | 'voronoi_slice';
  /** `mass`, `volume`, `none` or any volume field name. */
  weight: MapWeightUi | string;
  view: MapViewUi;
  width_rvir: number;
  n_pix: number;
  /** Kernel deposition (`fast` default, `exact_cubic`, or `exact_wendland`). */
  deposition?: MapDepositionUi;
  /** Rectangular output; both together, they override `n_pix`. */
  n_pix_x?: number;
  n_pix_y?: number;
  projection?: 'ortho' | 'equirectangular' | 'mollweide' | 'azimuthal';
  hsml_fac?: number;
  smoothing_preset?: 'temet';
  smooth_fwhm_kpc?: number;
  fov_width?: number;
  fov_unit?: 'rvir' | 'kpc' | 'pc' | 'arcsec' | 'arcmin';
  /** Absolute depth or slice thickness; wins over `depth_fac`. */
  depth_kpc?: number;
  inclination_deg?: number;
  azimuth_deg?: number;
  /** `[right, up]` or `[right, up, los]`. */
  center_shift_kpc?: number[];
  /** Selected object's scale; the server picks the matching demo when no snapshot is loaded. */
  scale?: string;
  /** Forces a built-in demo snapshot (`cgm` or `icm`) even if a local HDF5 snapshot is loaded. */
  demo_scale?: string;
  /** CLOUDY grid for ion fields (`c23-fg20` default or `c17-fg11`). */
  model?: string;
  /** `gas` (default) or `star`; star fields are `mass`, `age`, `metallicity`, `luminosity`. */
  particle?: 'gas' | 'star' | 'dm';
  /** `hosted_cells` renders the real cells of `object_id`; absent means the loaded or demo snapshot. */
  source?: 'cube' | 'hosted_cells' | 'auto';
  object_id?: string;
  /** Cells of the FoF halo or bound to the subhalo; absent means every loaded cell. */
  cell_set?: 'fof' | 'subhalo';
}

/** Server-side map cap, as for projections. */
export const MAX_MAP_PIX = 512;

/** Redshift-dependent units need a redshift above 0. */
export const ANGLE_FOV_UNITS: readonly string[] = ['arcsec', 'arcmin'];

const ION_RE = /^([A-Z][a-z]?)([IVX]+)$/;
const FIELD_ID_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAP_METHODS: readonly MapMethodUi[] = ['proj', 'slice', 'maxip', 'minip'];
const MAP_WEIGHTS: readonly MapWeightUi[] = ['mass', 'volume', 'none'];
const MAP_VIEWS: readonly MapViewUi[] = ['face', 'edge', 'xy', 'xz', 'yz'];
const MAP_DEPOSITIONS: readonly MapDepositionUi[] = ['fast', 'exact_cubic', 'exact_wendland'];
const BUILTIN_FIELD_IDS = new Set(['nH', 'T', 'Z', 'K', 'Pth', 'vrad', 'vel_los', 'velsigma_los']);
const hasControlChar = (value: string): boolean => {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};
const ionLabel = (ion: string): string => ion.replace(ION_RE, '$1 $2');

const isSafeFieldId = (value: unknown): value is string =>
  typeof value === 'string' && FIELD_ID_RE.test(value) && !FORBIDDEN_KEYS.has(value);

const pickAllowed = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  typeof value === 'string' && allowed.includes(value as T) ? (value as T) : fallback;

const clampFinite = (value: unknown, lo: number, hi: number, fallback: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.min(hi, Math.max(lo, value));
  return clamped === 0 ? 0 : clamped;
};

/** Ionization source of an ion map: the snapshot's x(H I) for H I when present, else the CLOUDY grid. */
export function ionSourceTag(map: { field: string; model?: string; hi_source?: string }): string {
  if (!map || typeof map.field !== 'string' || !ION_RE.test(map.field)) return '';
  if (map.field === 'HI' && map.hi_source === 'snapshot_x_HI') return 'snapshot x(H I)';
  if (map.field === 'HI' && map.hi_source === 'eeos_sh03_br06') return 'SH03 eEOS x(H I)';
  if (map.model === 'c23-fg20') return 'CLOUDY c23.01 FG20';
  return map.model === 'c17-fg11' ? 'CLOUDY c17.03 FG11' : '';
}

export function buildMapFields(ions: readonly string[]): MapFieldOption[] {
  const seen = new Set<string>(BUILTIN_FIELD_IDS);
  const ionOptions: MapFieldOption[] = [];
  if (ions && typeof ions === 'object' && !(ions instanceof String) && typeof ions[Symbol.iterator] === 'function') {
    for (const raw of ions) {
      if (typeof raw !== 'string') continue;
      const trimmed = raw.trim();
      if (!isSafeFieldId(trimmed) || seen.has(trimmed)) continue;
      seen.add(trimmed);
      ionOptions.push({ value: trimmed, label: ionLabel(trimmed), extensive: true });
    }
  }
  return [
    { value: 'nH', label: 'Hydrogen', extensive: true },
    ...ionOptions,
    { value: 'T', label: 'Temperature', extensive: false },
    { value: 'Z', label: 'Metallicity', extensive: false },
    { value: 'K', label: 'Entropy', extensive: false },
    { value: 'Pth', label: 'Pressure', extensive: false },
    { value: 'vrad', label: 'Radial velocity', extensive: false, signed: true },
    { value: 'vel_los', label: 'LOS velocity', extensive: false, signed: true },
    { value: 'velsigma_los', label: 'LOS dispersion', extensive: false },
  ];
}

export const DEFAULT_MAP_STATE: MapUiState = {
  field: 'nH',
  method: 'proj',
  weight: 'mass',
  view: 'face',
  deposition: 'fast',
  widthRvir: 2,
  nPix: 256,
};

/** `proj` becomes a column for densities and a weighted mean otherwise (temet `sphMap`). */
export function buildMapRequest(
  s: MapUiState,
  fields: readonly MapFieldOption[],
  scale?: string,
): MapRenderBody {
  const state = s ?? DEFAULT_MAP_STATE;
  const fieldCandidate = typeof state.field === 'string' ? state.field.trim() : '';
  const field = isSafeFieldId(fieldCandidate) ? fieldCandidate : DEFAULT_MAP_STATE.field;
  const opt = Array.isArray(fields) ? fields.find((f) => f && f.value === field) : undefined;
  const extensive = opt?.extensive ?? false;
  const uiMethod = pickAllowed(state.method, MAP_METHODS, DEFAULT_MAP_STATE.method);
  const weight = pickAllowed(state.weight, MAP_WEIGHTS, DEFAULT_MAP_STATE.weight);
  const view = pickAllowed(state.view, MAP_VIEWS, DEFAULT_MAP_STATE.view);
  const deposition = pickAllowed(state.deposition, MAP_DEPOSITIONS, 'fast');
  let method: MapRenderBody['method'] =
    uiMethod === 'proj' ? (extensive ? 'column' : 'weighted') : uiMethod;
  // Extreme-value projections of a dispersion are undefined; fall back to the weighted map.
  if (field === 'velsigma_los' && (method === 'maxip' || method === 'minip')) method = 'weighted';
  const body: MapRenderBody = {
    field,
    method,
    weight,
    view,
    width_rvir: clampFinite(state.widthRvir, 0.05, 20, DEFAULT_MAP_STATE.widthRvir),
    n_pix: Math.round(clampFinite(state.nPix, 16, MAX_MAP_PIX, DEFAULT_MAP_STATE.nPix)),
  };
  if (deposition !== 'fast' && depositionApplies(body)) {
    body.deposition = deposition;
  }
  const cleanScale = typeof scale === 'string' ? scale.trim() : '';
  if (cleanScale && !hasControlChar(cleanScale)) {
    body.scale = cleanScale;
  }
  return body;
}

/** Kernel deposition applies to column, weighted and slice maps (not maxip/minip). */
export function depositionApplies(body: MapRenderBody): boolean {
  if (!body || typeof body.method !== 'string') return false;
  return body.method === 'column' || body.method === 'weighted' || body.method === 'slice';
}

/** Network failures and non-JSON replies (static hosting) mean there is no map server. */
export function mapErrorText(err: unknown): string {
  if (err instanceof TypeError || err instanceof SyntaxError) return 'Maps need the local server';
  if (err instanceof Error) return err.message;
  try {
    return String(err);
  } catch {
    return 'Map request failed';
  }
}

/** Weight only changes weighted, slice and dispersion maps. */
export function weightApplies(body: MapRenderBody): boolean {
  if (!body || typeof body.method !== 'string') return false;
  return body.method === 'weighted' || body.method === 'slice';
}

/** Byte offset into an RGBA `lut()` table (256 entries) for value `v` on `[lo, hi]`. */
export function lutOffset(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v) || !Number.isFinite(lo) || !Number.isFinite(hi)) return 0;
  const t = hi > lo ? (v - lo) / (hi - lo) : 0;
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.min(255, Math.round(t * 255))) * 4;
}
