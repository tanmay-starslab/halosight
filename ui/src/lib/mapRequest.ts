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
  method: 'column' | 'weighted' | 'slice' | 'maxip' | 'minip' | 'histo' | 'voronoi_slice';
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
  /** CLOUDY grid for ion fields (`c17-fg11` default or `c23-fg20`). */
  model?: string;
  /** `gas` (default) or `star`; star fields are `mass`, `age`, `metallicity`, `luminosity`. */
  particle?: 'gas' | 'star' | 'dm';
  /** `hosted_cells` renders the real cells of `object_id`; absent means the loaded or demo snapshot. */
  source?: 'cube' | 'hosted_cells' | 'auto';
  object_id?: string;
}

/** Server-side map cap, as for projections. */
export const MAX_MAP_PIX = 512;

/** Redshift-dependent units need a redshift above 0. */
export const ANGLE_FOV_UNITS: readonly string[] = ['arcsec', 'arcmin'];

const ION_RE = /^([A-Z][a-z]?)([IVX]+)$/;
const ionLabel = (ion: string): string => ion.replace(ION_RE, '$1 $2');

/** Ionization source of an ion map: the snapshot's x(H I) for H I when present, else the CLOUDY grid. */
export function ionSourceTag(map: { field: string; model?: string; hi_source?: string }): string {
  if (!ION_RE.test(map.field)) return '';
  if (map.field === 'HI' && map.hi_source === 'snapshot_x_HI') return 'snapshot x(H I)';
  if (map.field === 'HI' && map.hi_source === 'eeos_sh03_br06') return 'SH03 eEOS x(H I)';
  if (map.model === 'c23-fg20') return 'CLOUDY c23.01 FG20';
  return map.model === 'c17-fg11' ? 'CLOUDY c17.03 FG11' : '';
}

export function buildMapFields(ions: readonly string[]): MapFieldOption[] {
  const unique = Array.from(new Set(ions));
  return [
    { value: 'nH', label: 'Hydrogen', extensive: true },
    ...unique.map((ion) => ({ value: ion, label: ionLabel(ion), extensive: true })),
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
  const opt = fields.find((f) => f.value === s.field);
  const extensive = opt?.extensive ?? false;
  let method: MapRenderBody['method'] =
    s.method === 'proj' ? (extensive ? 'column' : 'weighted') : s.method;
  // Extreme-value projections of a dispersion are undefined; fall back to the weighted map.
  if (s.field === 'velsigma_los' && (method === 'maxip' || method === 'minip')) method = 'weighted';
  return {
    field: s.field,
    method,
    weight: s.weight,
    view: s.view,
    width_rvir: Math.min(20, Math.max(0.05, s.widthRvir)),
    n_pix: Math.min(MAX_MAP_PIX, Math.max(16, Math.round(s.nPix))),
    ...(s.deposition && s.deposition !== 'fast' ? { deposition: s.deposition } : {}),
    ...(scale ? { scale } : {}),
  };
}

/** Kernel deposition applies to column, weighted and slice maps (not maxip/minip). */
export function depositionApplies(body: MapRenderBody): boolean {
  return !['maxip', 'minip', 'histo', 'voronoi_slice'].includes(body.method);
}

/** Network failures and non-JSON replies (static hosting) mean there is no map server. */
export function mapErrorText(err: unknown): string {
  if (err instanceof TypeError || err instanceof SyntaxError) return 'Maps need the local server';
  return err instanceof Error ? err.message : String(err);
}

/** Weight only changes weighted, slice and dispersion maps. */
export function weightApplies(body: MapRenderBody): boolean {
  return body.method === 'weighted' || body.method === 'slice';
}

/** Byte offset into an RGBA `lut()` table (256 entries) for value `v` on `[lo, hi]`. */
export function lutOffset(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v) || !Number.isFinite(lo) || !Number.isFinite(hi)) return 0;
  const t = hi > lo ? (v - lo) / (hi - lo) : 0;
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.min(255, Math.round(t * 255))) * 4;
}
