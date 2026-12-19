/** Pure helpers for the 2D Maps settings column: pixels, kernel, field of view, overlays, persistence. */
import { computeDataRange, computePercentileRange } from './colormaps2d';
import { errorCodeOf, hostedErrorInfo, parseHostedCellsLimits, type HostedCellsLimits } from './hostedCells';
import type { MapDepositionUi, MapRenderBody } from './mapRequest';

export const MAPS2D_PREFS_KEY = 'cgs.maps2d.v1';
export const MAPS2D_MIN_PIX = 16;
/** Server cap assumed until `GET /api/maps/limits` says otherwise. */
export const MAPS2D_DEFAULT_MAX_PIX = 512;
export const MAPS2D_PIX_PRESETS: readonly number[] = [128, 256, 512, 1024, 2048, 4096];
export const MAPS2D_WIDTH_MIN = 0.01;
export const MAPS2D_WIDTH_MAX = 20;

export type MapMethodChoice = 'auto' | 'column' | 'weighted' | 'slice' | 'maxip' | 'minip' | 'histo' | 'voronoi_slice';
export type MapProjectionUi = 'ortho' | 'equirectangular' | 'mollweide' | 'azimuthal';
export type MapFovUnit = 'rvir' | 'kpc' | 'pc' | 'arcsec' | 'arcmin';
export type MapExportFormat = 'png' | 'fits' | 'npy';
export type MapParticle = 'gas' | 'star' | 'dm';
const PARTICLES: readonly MapParticle[] = ['gas', 'star', 'dm'];
export type AutoRangeMode = 'p1_99' | 'minmax' | 'temet';
const AUTO_RANGES: readonly AutoRangeMode[] = ['p1_99', 'minmax', 'temet'];

const DEPOSITIONS: readonly MapDepositionUi[] = ['fast', 'exact_cubic', 'exact_wendland'];
const METHODS: readonly MapMethodChoice[] = ['auto', 'column', 'weighted', 'slice', 'maxip', 'minip', 'histo', 'voronoi_slice'];
const PROJECTIONS: readonly MapProjectionUi[] = ['ortho', 'equirectangular', 'mollweide', 'azimuthal'];
const FOV_UNITS: readonly MapFovUnit[] = ['rvir', 'kpc', 'pc', 'arcsec', 'arcmin'];
const EXPORT_FORMATS: readonly MapExportFormat[] = ['png', 'fits', 'npy'];
/** Colormaps the server can paint into an exported PNG. */
export const MAPS2D_SERVER_CMAPS: readonly string[] = ['inferno', 'viridis', 'plasma', 'magma', 'cividis', 'coolwarm', 'gray'];

export interface Maps2DPrefs {
  /** Square side, used when `rect` is off. */
  nPix: number;
  rect: boolean;
  nPixX: number;
  nPixY: number;
  method: MapMethodChoice;
  projection: MapProjectionUi;
  /** `mass`, `volume`, `none` or a volume field name. */
  weight: string;
  deposition: MapDepositionUi;
  hsmlFac: number;
  smoothFwhmKpc: number;
  fovWidth: number;
  fovUnit: MapFovUnit;
  /** 0 means the server default depth. */
  depthKpc: number;
  inclinationDeg: number;
  azimuthDeg: number;
  shiftX: number;
  shiftY: number;
  shiftZ: number;
  showSightline: boolean;
  /** Hosted catalog objects: draw the server's demo halo with every option instead of the fixed cube. */
  serverDemo: boolean;
  exportFormat: MapExportFormat;
  /** 0 means the data size. */
  rasterW: number;
  rasterH: number;
  resample: 'nearest' | 'bilinear';
  autoRange: AutoRangeMode;
  showContours: boolean;
  contourCount: number;
  /** Typed levels in displayed units; empty means `contourCount` even levels. */
  contourLevels: string;
  showVectors: boolean;
  /** Which particles are mapped; `gas` keeps the toolbar field. */
  particle: MapParticle;
  /** Field of a star map (`mass`, `age`, `metallicity`, `luminosity`). */
  particleField: string;
}

/** Fields of a star map in menu order, with whether a projection of them is a column (extensive). */
export const STAR_MAP_FIELDS: readonly { id: string; label: string; extensive: boolean; signed?: boolean }[] = [
  { id: 'mass', label: 'Stellar mass', extensive: true },
  { id: 'age', label: 'Age', extensive: false },
  { id: 'metallicity', label: 'Metallicity', extensive: false },
  { id: 'luminosity', label: 'Luminosity', extensive: true },
];
const STAR_FIELD_IDS = STAR_MAP_FIELDS.map((f) => f.id);
/** Weights a star map takes; a gas field has no meaning for a star. */
export const STAR_WEIGHTS: readonly string[] = ['mass', 'volume', 'none'];

export const DEFAULT_MAPS2D_PREFS: Maps2DPrefs = {
  nPix: 256,
  rect: false,
  nPixX: 512,
  nPixY: 256,
  method: 'auto',
  projection: 'ortho',
  weight: 'mass',
  deposition: 'fast',
  hsmlFac: 1,
  smoothFwhmKpc: 0,
  fovWidth: 2,
  fovUnit: 'rvir',
  depthKpc: 0,
  inclinationDeg: 0,
  azimuthDeg: 0,
  shiftX: 0,
  shiftY: 0,
  shiftZ: 0,
  showSightline: true,
  serverDemo: false,
  exportFormat: 'png',
  rasterW: 0,
  rasterH: 0,
  resample: 'nearest',
  autoRange: 'p1_99',
  showContours: false,
  contourCount: 5,
  contourLevels: '',
  showVectors: false,
  particle: 'gas',
  particleField: 'mass',
};

/** What `GET /api/maps/limits` says this server accepts; `legacy` when the endpoint is missing. */
export interface MapsLimits {
  legacy: boolean;
  minPix: number;
  maxPix: number;
  methods: string[];
  depositions: string[];
  projections: string[];
  fovUnits: string[];
  exportFormats: string[];
  caps: Record<string, boolean>;
  angleRange: [number, number];
  /** Megapixels from which a map should run as a job. */
  asyncThresholdMpix: number;
  /** What the server's current snapshot can be mapped as; empty on servers that only map gas. */
  particleTypes: ParticleTypeInfo[];
  /** Real-cell maps of hosted objects; null on servers without them and on the static site. */
  hostedCells: HostedCellsLimits | null;
}

export interface ParticleTypeInfo {
  id: MapParticle;
  label: string;
  available: boolean;
  count: number;
  /** Star fields the snapshot carries, in the server's words. */
  fields: string[];
  reason: string | null;
}

/** Why `id` cannot be mapped now, or null when it can; the words come from the server when it gave any. */
export function particleDisabledReason(lim: MapsLimits, id: MapParticle): string | null {
  if (id === 'gas') return null;
  const info = lim.particleTypes.find((t) => t.id === id);
  if (!info) return 'This server maps gas only';
  return info.available ? null : info.reason ?? 'This snapshot has none';
}

/** Star fields to offer: those the server advertises, in menu order. */
export function starFieldChoices(lim: MapsLimits) {
  const have = lim.particleTypes.find((t) => t.id === 'star')?.fields ?? [];
  return STAR_MAP_FIELDS.filter((f) => have.includes(f.id));
}

function parseParticleTypes(raw: unknown): ParticleTypeInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: ParticleTypeInfo[] = [];
  for (const t of raw as Record<string, unknown>[]) {
    if (!t || typeof t !== 'object' || !PARTICLES.includes(t.id as MapParticle)) continue;
    out.push({
      id: t.id as MapParticle,
      label: typeof t.label === 'string' ? t.label : String(t.id),
      available: t.available === true,
      count: Number.isFinite(Number(t.count)) ? Number(t.count) : 0,
      fields: Array.isArray(t.fields) ? t.fields.filter((f): f is string => typeof f === 'string') : [],
      reason: typeof t.reason === 'string' ? t.reason : null,
    });
  }
  return out;
}

/** Servers without the limits endpoint: square maps, the old methods, nothing else. */
export const LEGACY_MAP_LIMITS: MapsLimits = {
  legacy: true,
  minPix: MAPS2D_MIN_PIX,
  maxPix: MAPS2D_DEFAULT_MAX_PIX,
  methods: ['column', 'weighted', 'slice', 'maxip', 'minip'],
  depositions: [...DEPOSITIONS],
  projections: ['ortho'],
  fovUnits: ['rvir'],
  exportFormats: [],
  caps: {},
  angleRange: [-360, 360],
  asyncThresholdMpix: Infinity,
  particleTypes: [],
  hostedCells: null,
};

const strList = (v: unknown, fallback: string[]): string[] =>
  Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string') ? (v as string[]) : fallback;

/** Limits from untrusted JSON; anything malformed falls back to the legacy value for that key. */
export function parseMapsLimits(raw: unknown): MapsLimits {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return LEGACY_MAP_LIMITS;
  const r = raw as Record<string, unknown>;
  // An object without a pixel limit is not this endpoint's answer.
  if (!Number.isFinite(Number(r.max_pix))) return LEGACY_MAP_LIMITS;
  const L = LEGACY_MAP_LIMITS;
  const mx = Number(r.max_pix);
  const mn = Number(r.min_pix);
  const caps: Record<string, boolean> = {};
  if (r.capabilities && typeof r.capabilities === 'object') {
    for (const [k, v] of Object.entries(r.capabilities as Record<string, unknown>)) caps[k] = v === true;
  }
  const ranges = (r.ranges ?? {}) as Record<string, unknown>;
  const incl = ranges.inclination_deg;
  const angle: [number, number] =
    Array.isArray(incl) && incl.length === 2 && incl.every((x) => Number.isFinite(x)) ? [Number(incl[0]), Number(incl[1])] : L.angleRange;
  const jobs = (r.async_jobs ?? {}) as Record<string, unknown>;
  const asyncThreshold = Number(jobs.threshold_mpix) > 0 ? Number(jobs.threshold_mpix) : Infinity;
  return {
    legacy: false,
    minPix: Number.isInteger(mn) && mn >= 1 ? mn : L.minPix,
    maxPix: Number.isInteger(mx) && mx >= MAPS2D_MIN_PIX ? mx : L.maxPix,
    methods: strList(r.methods, L.methods),
    depositions: strList(r.depositions, L.depositions),
    projections: strList(r.projections, L.projections),
    fovUnits: strList(r.fov_units, L.fovUnits),
    exportFormats: strList(r.export_formats, L.exportFormats),
    caps,
    angleRange: angle,
    asyncThresholdMpix: asyncThreshold,
    particleTypes: parseParticleTypes(r.particle_types),
    hostedCells: caps.hosted_cells === true ? parseHostedCellsLimits(r.hosted_cells, r.async_jobs) : null,
  };
}

/** Limits for a map of the real cells of a hosted object: `hosted_cells.max_pix` is the cap the server advertises for those maps. */
export function hostedMapLimits(lim: MapsLimits): MapsLimits {
  return lim.hostedCells ? { ...lim, maxPix: lim.hostedCells.maxPix } : lim;
}

/** True when this server advertises the capability (never true on a legacy server). */
export const hasCap = (lim: MapsLimits, cap: string): boolean => !lim.legacy && lim.caps[cap] === true;

export async function fetchMapsLimits(apiBase: string, signal?: AbortSignal): Promise<MapsLimits> {
  try {
    const res = await fetch(`${apiBase}/api/maps/limits`, { signal });
    if (!res.ok) return LEGACY_MAP_LIMITS;
    return parseMapsLimits(await res.json());
  } catch {
    return LEGACY_MAP_LIMITS;
  }
}

/** Server pixel cap from `GET /api/maps/limits`; older servers answer 404 and keep 512. */
export async function fetchMapsMaxPix(apiBase: string, signal?: AbortSignal): Promise<number> {
  return (await fetchMapsLimits(apiBase, signal)).maxPix;
}

const num = (text: string): number | null => {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

/** Integer pixel count within `[16, maxPix]`, or null when the text is not a usable number. */
export function parseNPix(text: string, maxPix = MAPS2D_DEFAULT_MAX_PIX): number | null {
  const n = num(text);
  return n === null ? null : Math.min(maxPix, Math.max(MAPS2D_MIN_PIX, Math.round(n)));
}

export function parseWidthRvir(text: string): number | null {
  const n = num(text);
  return n === null ? null : Math.min(MAPS2D_WIDTH_MAX, Math.max(MAPS2D_WIDTH_MIN, n));
}

/** Field of view width in the chosen unit: above 0, finite, capped at 1e9. */
export function parseFovWidth(text: string, unit: MapFovUnit): number | null {
  const n = num(text);
  if (n === null) return null;
  return unit === 'rvir' ? Math.min(MAPS2D_WIDTH_MAX, Math.max(MAPS2D_WIDTH_MIN, n)) : Math.min(1e9, Math.max(1e-6, n));
}

/** Smoothing factor above 0. */
export function parseHsmlFac(text: string): number | null {
  const n = num(text);
  return n === null ? null : Math.min(100, Math.max(0.01, n));
}

/** Gaussian smoothing FWHM in kpc, 0 or more. */
export function parseSmoothFwhm(text: string): number | null {
  const n = num(text);
  return n === null ? null : Math.min(1e4, Math.max(0, n));
}

/** Depth in kpc; 0 means the server default. */
export function parseDepthKpc(text: string): number | null {
  const n = num(text);
  return n === null ? null : Math.min(1e6, Math.max(0, n));
}

export function parseAngle(text: string, range: readonly [number, number] = [-360, 360]): number | null {
  const n = num(text);
  return n === null ? null : Math.min(range[1], Math.max(range[0], n));
}

export function parseShift(text: string): number | null {
  const n = num(text);
  return n === null ? null : Math.min(1e6, Math.max(-1e6, n));
}

const clampNum = (v: unknown, lo: number, hi: number, d: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
const pick = <T extends string>(v: unknown, allowed: readonly T[], d: T): T => (allowed.includes(v as T) ? (v as T) : d);

/** Validated prefs from untrusted JSON; unknown or out-of-range keys fall back to defaults. */
export function sanitizeMaps2DPrefs(raw: unknown): Maps2DPrefs {
  const d = DEFAULT_MAPS2D_PREFS;
  if (!raw || typeof raw !== 'object') return { ...d };
  const r = raw as Record<string, unknown>;
  const fovUnit = pick(r.fovUnit, FOV_UNITS, d.fovUnit);
  // Version 1 stored the width in Rvir as `widthRvir`.
  const fovRaw = typeof r.fovWidth === 'number' ? r.fovWidth : typeof r.widthRvir === 'number' ? r.widthRvir : d.fovWidth;
  const fovWidth = fovUnit === 'rvir' ? clampNum(fovRaw, MAPS2D_WIDTH_MIN, MAPS2D_WIDTH_MAX, d.fovWidth) : clampNum(fovRaw, 1e-6, 1e9, d.fovWidth);
  const weight = typeof r.weight === 'string' && /^[A-Za-z0-9_]{1,32}$/.test(r.weight) ? r.weight : d.weight;
  return {
    nPix: Math.round(clampNum(r.nPix, MAPS2D_MIN_PIX, 16384, d.nPix)),
    rect: r.rect === true,
    nPixX: Math.round(clampNum(r.nPixX, MAPS2D_MIN_PIX, 16384, d.nPixX)),
    nPixY: Math.round(clampNum(r.nPixY, MAPS2D_MIN_PIX, 16384, d.nPixY)),
    method: pick(r.method, METHODS, d.method),
    projection: pick(r.projection, PROJECTIONS, d.projection),
    weight,
    deposition: pick(r.deposition, DEPOSITIONS, d.deposition),
    hsmlFac: clampNum(r.hsmlFac, 0.01, 100, d.hsmlFac),
    smoothFwhmKpc: clampNum(r.smoothFwhmKpc, 0, 1e4, d.smoothFwhmKpc),
    fovWidth,
    fovUnit,
    depthKpc: clampNum(r.depthKpc, 0, 1e6, d.depthKpc),
    inclinationDeg: clampNum(r.inclinationDeg, -360, 360, d.inclinationDeg),
    azimuthDeg: clampNum(r.azimuthDeg, -360, 360, d.azimuthDeg),
    shiftX: clampNum(r.shiftX, -1e6, 1e6, d.shiftX),
    shiftY: clampNum(r.shiftY, -1e6, 1e6, d.shiftY),
    shiftZ: clampNum(r.shiftZ, -1e6, 1e6, d.shiftZ),
    showSightline: typeof r.showSightline === 'boolean' ? r.showSightline : d.showSightline,
    serverDemo: r.serverDemo === true,
    exportFormat: pick(r.exportFormat, EXPORT_FORMATS, d.exportFormat),
    rasterW: Math.round(clampNum(r.rasterW, 0, 16384, d.rasterW)),
    rasterH: Math.round(clampNum(r.rasterH, 0, 16384, d.rasterH)),
    resample: r.resample === 'bilinear' ? 'bilinear' : 'nearest',
    autoRange: pick(r.autoRange, AUTO_RANGES, d.autoRange),
    showContours: r.showContours === true,
    contourCount: Math.round(clampNum(r.contourCount, 1, 12, d.contourCount)),
    contourLevels: typeof r.contourLevels === 'string' && r.contourLevels.length <= 200 ? r.contourLevels : d.contourLevels,
    showVectors: r.showVectors === true,
    particle: pick(r.particle, PARTICLES, d.particle),
    particleField: pick(r.particleField, STAR_FIELD_IDS, d.particleField),
  };
}

export function loadMaps2DPrefs(): Maps2DPrefs {
  try {
    const s = localStorage.getItem(MAPS2D_PREFS_KEY);
    return sanitizeMaps2DPrefs(s ? JSON.parse(s) : null);
  } catch {
    return { ...DEFAULT_MAPS2D_PREFS };
  }
}

export function saveMaps2DPrefs(p: Maps2DPrefs): void {
  try {
    localStorage.setItem(MAPS2D_PREFS_KEY, JSON.stringify(p));
  } catch {
    /* blocked storage: settings still hold for this session */
  }
}

const KERNEL_FREE: readonly string[] = ['maxip', 'minip', 'histo', 'voronoi_slice'];

/** Which controls the chosen method and projection leave in effect. */
export function optionApplicability(method: string, projection: MapProjectionUi): {
  weight: boolean;
  kernel: boolean;
  hsml: boolean;
  smooth: boolean;
  fov: boolean;
  depth: boolean;
  methodChoices: boolean;
} {
  const sky = projection !== 'ortho';
  return {
    weight: method === 'weighted' || (!sky && method === 'slice'),
    kernel: !KERNEL_FREE.includes(method),
    hsml: method !== 'voronoi_slice' && method !== 'histo',
    smooth: !sky,
    fov: !sky,
    depth: method !== 'voronoi_slice',
    methodChoices: !sky,
  };
}

/**
 * Adds every option the server advertises to a render body built by `buildLive2DMapRequest`.
 * Options the server does not list are left out, so an older server still gets a valid request.
 */
export function applyMapOptions(
  body: MapRenderBody,
  p: Maps2DPrefs,
  lim: MapsLimits,
  mode?: 'column' | 'density_weighted' | 'slice' | 'max',
): MapRenderBody {
  const out: MapRenderBody = { ...body };
  const maxPix = lim.maxPix;
  const clampPix = (n: number): number => Math.min(maxPix, Math.max(lim.minPix, Math.round(n)));
  if (hasCap(lim, 'rectangular_pixels') && p.rect) {
    out.n_pix_x = clampPix(p.nPixX);
    out.n_pix_y = clampPix(p.nPixY);
  }
  out.n_pix = clampPix(p.nPix);
  if (lim.legacy) return out;

  const sky = p.projection !== 'ortho' && lim.projections.includes(p.projection);
  if (sky) {
    out.projection = p.projection;
    // Sky maps are column or weighted only.
    if (out.method !== 'column' && out.method !== 'weighted') out.method = 'weighted';
    if (p.method === 'column' || p.method === 'weighted') out.method = p.method;
  } else if (p.method !== 'auto' && lim.methods.includes(p.method)) {
    out.method = p.method as MapRenderBody['method'];
  }
  const m = out.method;
  if (m === 'weighted' || m === 'slice') out.weight = p.weight;
  if (KERNEL_FREE.includes(m)) delete out.deposition;
  else if (p.deposition !== 'fast') out.deposition = p.deposition;
  else delete out.deposition;
  if (hasCap(lim, 'hsml_fac') && p.hsmlFac !== 1 && m !== 'voronoi_slice' && m !== 'histo') out.hsml_fac = p.hsmlFac;
  if (hasCap(lim, 'smooth_fwhm') && p.smoothFwhmKpc > 0 && !sky) out.smooth_fwhm_kpc = p.smoothFwhmKpc;
  if (!sky) {
    if (hasCap(lim, 'fov_units') && p.fovUnit !== 'rvir' && lim.fovUnits.includes(p.fovUnit)) {
      out.fov_width = p.fovWidth;
      out.fov_unit = p.fovUnit;
      delete (out as Partial<MapRenderBody>).width_rvir;
    } else {
      out.width_rvir = Math.min(MAPS2D_WIDTH_MAX, Math.max(MAPS2D_WIDTH_MIN, p.fovUnit === 'rvir' ? p.fovWidth : body.width_rvir));
    }
  }
  if (hasCap(lim, 'depth') && p.depthKpc > 0 && m !== 'voronoi_slice') out.depth_kpc = p.depthKpc;
  if (hasCap(lim, 'inclination_azimuth')) {
    if (p.inclinationDeg !== 0) out.inclination_deg = p.inclinationDeg;
    if (p.azimuthDeg !== 0) out.azimuth_deg = p.azimuthDeg;
  }
  if (hasCap(lim, 'center_shift') && (p.shiftX !== 0 || p.shiftY !== 0 || p.shiftZ !== 0)) {
    out.center_shift_kpc = p.shiftZ !== 0 ? [p.shiftX, p.shiftY, p.shiftZ] : [p.shiftX, p.shiftY];
  }
  return applyParticle(out, p, lim, mode);
}

/** Star maps: the particle type and field replace the toolbar's gas field; the method follows the field. */
function applyParticle(
  out: MapRenderBody,
  p: Maps2DPrefs,
  lim: MapsLimits,
  mode?: 'column' | 'density_weighted' | 'slice' | 'max',
): MapRenderBody {
  if (p.particle !== 'star' || particleDisabledReason(lim, 'star') !== null) return out;
  const choices = starFieldChoices(lim);
  const f = choices.find((c) => c.id === p.particleField) ?? choices[0];
  if (!f) return out;
  out.particle = 'star';
  out.field = f.id;
  if (p.projection === 'ortho' && p.method === 'auto' && (mode === 'column' || mode === 'density_weighted' || mode === undefined)) {
    out.method = mode === 'density_weighted' || !f.extensive ? 'weighted' : 'column';
  } else if (out.method === 'column' && !f.extensive) {
    out.method = 'weighted';
  }
  // The method may have just become weighted, so the weight is set here, and only mass, volume or none apply to stars.
  if (out.method === 'weighted' || out.method === 'slice') out.weight = STAR_WEIGHTS.includes(p.weight) ? p.weight : 'mass';
  return out;
}

/** Plain text for a failed map request, from the status and the JSON body when there is one. */
export function describeMapHttpError(status: number, body: unknown, retryAfter?: string | null): string {
  const coded = errorCodeOf(body);
  const known = coded ? hostedErrorInfo(coded.code, coded.detail) : null;
  if (known) return known.text;
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const msg = typeof b.error === 'string' ? b.error : '';
  if (status === 413) {
    const detail = Number.isFinite(Number(b.max)) ? ` (limit ${b.max}${Number.isFinite(Number(b.requested)) ? `, asked ${b.requested}` : ''})` : '';
    return `Map too large${detail}${msg && !detail ? `: ${msg}` : ''}`;
  }
  if (status === 422) return msg || 'The server refused these numbers';
  if (status === 400) return msg || 'The server refused this option';
  if (status === 503) return `Server busy with other large maps${retryAfter ? `, retry in ${retryAfter} s` : ''}`;
  if (status === 404) return 'Maps need a newer server';
  return msg || `HTTP ${status}`;
}

/** Body for `POST /api/maps/export`: the render body plus the export choices. */
export function buildExportBody(
  render: MapRenderBody,
  p: Maps2DPrefs,
  lim: MapsLimits,
  vmin: number | null,
  vmax: number | null,
  cmap: string,
): Record<string, unknown> {
  const body: Record<string, unknown> = { ...render, format: p.exportFormat };
  if (p.exportFormat !== 'png') return body;
  if (vmin !== null && vmax !== null && Number.isFinite(vmin) && Number.isFinite(vmax) && vmin < vmax) {
    body.vmin = vmin;
    body.vmax = vmax;
  }
  body.colormap = MAPS2D_SERVER_CMAPS.includes(cmap) ? cmap : 'inferno';
  const clampPix = (n: number): number => Math.min(lim.maxPix, Math.max(lim.minPix, Math.round(n)));
  if (p.rasterW > 0 && p.rasterH > 0) {
    body.raster_width = clampPix(p.rasterW);
    body.raster_height = clampPix(p.rasterH);
  }
  if (p.resample === 'bilinear') body.resample = 'bilinear';
  return body;
}

/** Note shown when the server returned a different size than asked, never silent. */
export function pixelMismatchNote(requested: number, w: number, h: number, requestedH: number = requested): string {
  return w === requested && h === requestedH ? '' : `Server returned ${w} by ${h}`;
}

/** Pixel size the request asks for; sky maps pick their own height, so it is null there. */
export function requestedPixels(b: MapRenderBody): [number, number | null] {
  if (b.n_pix_x && b.n_pix_y) return [b.n_pix_x, b.n_pix_y];
  return [b.n_pix, b.projection && b.projection !== 'ortho' ? null : b.n_pix];
}

/** Histogram of finite values on `[lo, hi]` (log counts are drawn by the caller). */
export function histogramCounts(values: ArrayLike<number | null>, lo: number, hi: number, bins = 64): number[] {
  const out = new Array<number>(bins).fill(0);
  if (!(hi > lo)) return out;
  const k = bins / (hi - lo);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null || !Number.isFinite(v) || v < lo || v > hi) continue;
    out[Math.min(bins - 1, Math.floor((v - lo) * k))]++;
  }
  return out;
}

/** Face-on, edge-on and one oblique view as tilt and turn from the chosen base view. */
export const VIEW_PRESETS: Record<'face' | 'edge' | 'oblique', { inclinationDeg: number; azimuthDeg: number }> = {
  face: { inclinationDeg: 0, azimuthDeg: 0 },
  edge: { inclinationDeg: 90, azimuthDeg: 0 },
  oblique: { inclinationDeg: 60, azimuthDeg: 45 },
};

/** Which preset the angles match, or null for custom angles. */
export function activeViewPreset(p: Pick<Maps2DPrefs, 'inclinationDeg' | 'azimuthDeg'>): keyof typeof VIEW_PRESETS | null {
  for (const [k, v] of Object.entries(VIEW_PRESETS)) {
    if (v.inclinationDeg === p.inclinationDeg && v.azimuthDeg === p.azimuthDeg) return k as keyof typeof VIEW_PRESETS;
  }
  return null;
}

/** Pixels that fill the canvas one to one: `ceil(css size x device ratio)`, within the server limits. */
export function matchCanvasPixels(
  cssW: number,
  cssH: number,
  dpr: number,
  lim: Pick<MapsLimits, 'minPix' | 'maxPix' | 'legacy' | 'caps'>,
): Pick<Maps2DPrefs, 'rect' | 'nPix' | 'nPixX' | 'nPixY'> {
  const r = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const clamp = (n: number): number => Math.min(lim.maxPix, Math.max(lim.minPix, Number.isFinite(n) ? Math.ceil(n * r) : lim.minPix));
  const x = clamp(cssW);
  const y = clamp(cssH);
  const canRect = !lim.legacy && lim.caps.rectangular_pixels === true;
  return canRect ? { rect: true, nPix: Math.min(x, y), nPixX: x, nPixY: y } : { rect: false, nPix: Math.min(x, y), nPixX: x, nPixY: y };
}

export interface MapEstimate {
  megapixels: number;
  /** Peak memory in MB, or null when only the local size is known. */
  memoryMb: number | null;
  timeS: number | null;
  timeBasis: string;
  asyncRecommended: boolean;
}

/** Estimate from the pixel count alone, used when the server has no estimate endpoint. */
export function localEstimate(w: number, h: number, lim: Pick<MapsLimits, 'asyncThresholdMpix'>): MapEstimate {
  const mp = (w * h) / 1e6;
  return { megapixels: mp, memoryMb: null, timeS: null, timeBasis: 'Size only, this server gives no time estimate', asyncRecommended: mp >= lim.asyncThresholdMpix };
}

/** Estimate from `GET /api/maps/estimate`; null when the answer is not the expected shape. */
export function parseEstimate(raw: unknown): MapEstimate | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const mp = Number(r.megapixels);
  if (!Number.isFinite(mp) || mp <= 0) return null;
  const mb = Number(r.memory_mb);
  const t = Number(r.time_s);
  return {
    megapixels: mp,
    memoryMb: Number.isFinite(mb) ? mb : null,
    timeS: Number.isFinite(t) ? t : null,
    timeBasis: typeof r.time_basis === 'string' ? r.time_basis : '',
    asyncRecommended: r.async_recommended === true,
  };
}

const sig = (n: number): string => (n >= 100 ? String(Math.round(n)) : n >= 10 ? n.toFixed(0) : n >= 1 ? n.toFixed(1) : n.toFixed(2));

/** One line: size, memory, time, and whether it runs as a job. */
export function formatEstimate(e: MapEstimate): string {
  const parts = [`${sig(e.megapixels)} MPix`];
  if (e.memoryMb !== null) parts.push(`${sig(e.memoryMb)} MB memory`);
  if (e.timeS !== null) parts.push(`about ${sig(e.timeS)} s`);
  if (e.asyncRecommended) parts.push('runs as a job');
  return parts.join(', ');
}

/** Pixel size a body asks for, null when a sky map picks its own height. */
export function bodyMegapixels(b: { n_pix: number; n_pix_x?: number; n_pix_y?: number }): number {
  return ((b.n_pix_x ?? b.n_pix) * (b.n_pix_y ?? b.n_pix)) / 1e6;
}

/** True when a map of this size should go through the job endpoint. */
export function shouldUseJob(megapixels: number, lim: MapsLimits): boolean {
  return hasCap(lim, 'async_jobs') && megapixels >= lim.asyncThresholdMpix;
}

/** vmin and vmax for an auto mode; temet uses 15 to 99.5 percent, 5 to 99.5 for signed maps. */
export function autoRangeBounds(values: ArrayLike<number | null>, mode: AutoRangeMode, signed = false): [number, number] {
  if (mode === 'minmax') {
    const r = computeDataRange(values);
    return r.max > r.min ? [r.min, r.max] : [r.min, r.min + 1];
  }
  return mode === 'temet' ? computePercentileRange(values, signed ? 5 : 15, 99.5) : computePercentileRange(values, 1, 99);
}

/** Typed vmin and vmax: both finite and vmin below vmax, else null. */
export function parseRange(loText: string, hiText: string): [number, number] | null {
  if (loText.trim() === '' || hiText.trim() === '') return null;
  const lo = Number(loText);
  const hi = Number(hiText);
  return Number.isFinite(lo) && Number.isFinite(hi) && lo < hi ? [lo, hi] : null;
}
