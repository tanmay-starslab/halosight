/** Request builder for `POST /api/maps/render` (general temet-style field maps). */

export type MapMethodUi = 'proj' | 'slice' | 'maxip' | 'minip';
export type MapWeightUi = 'mass' | 'volume' | 'none';
export type MapViewUi = 'face' | 'edge' | 'xy' | 'xz' | 'yz';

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
  widthRvir: number;
  nPix: number;
}

export interface MapRenderBody {
  field: string;
  method: 'column' | 'weighted' | 'slice' | 'maxip' | 'minip';
  weight: MapWeightUi;
  view: MapViewUi;
  width_rvir: number;
  n_pix: number;
}

const ionLabel = (ion: string): string => ion.replace(/^([A-Z][a-z]?)([IVX]+)$/, '$1 $2');

export function buildMapFields(ions: readonly string[]): MapFieldOption[] {
  const unique = Array.from(new Set(ions));
  return [
    { value: 'nH', label: 'Gas', extensive: true },
    ...unique.map((ion) => ({ value: ion, label: ionLabel(ion), extensive: true })),
    { value: 'T', label: 'Temperature', extensive: false },
    { value: 'Z', label: 'Metallicity', extensive: false },
    { value: 'K', label: 'Entropy', extensive: false },
    { value: 'Pth', label: 'Pressure', extensive: false },
    { value: 'vrad', label: 'v_rad', extensive: false, signed: true },
    { value: 'vel_los', label: 'v_los', extensive: false, signed: true },
    { value: 'velsigma_los', label: 'σ_los', extensive: false },
  ];
}

export const DEFAULT_MAP_STATE: MapUiState = {
  field: 'nH',
  method: 'proj',
  weight: 'mass',
  view: 'face',
  widthRvir: 2,
  nPix: 256,
};

/** `proj` becomes a column for densities and a weighted mean otherwise (temet `sphMap`). */
export function buildMapRequest(s: MapUiState, fields: readonly MapFieldOption[]): MapRenderBody {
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
    n_pix: Math.min(1024, Math.max(16, Math.round(s.nPix))),
  };
}

/** Weight only changes weighted, slice and dispersion maps. */
export function weightApplies(body: MapRenderBody): boolean {
  return body.method === 'weighted' || body.method === 'slice';
}

/** Byte offset into an RGBA `lut()` table (256 entries) for value `v` on `[lo, hi]`. */
export function lutOffset(v: number, lo: number, hi: number): number {
  const t = hi > lo ? (v - lo) / (hi - lo) : 0;
  return Math.max(0, Math.min(255, Math.round(t * 255))) * 4;
}
