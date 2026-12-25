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

export type MapMethodChoice = 'auto' | 'column' | 'weighted' | 'slice' | 'maxip' | 'minip' | 'maxip_temet' | 'minip_temet' | 'histo' | 'histo_maxip' | 'histo_minip' | 'voronoi_slice';
export type MapCellSet = 'all' | 'fof' | 'subhalo';
const CELL_SETS: readonly MapCellSet[] = ['all', 'fof', 'subhalo'];
/** Smoothing presets: temet's gas default is 2.5 cell radii. HaloSight uses the recorded kernel of particle data, else 2 cell radii. */
export const HSML_PRESETS: readonly { id: 'halosight' | 'temet'; fac: number }[] = [
  { id: 'halosight', fac: 1 },
  { id: 'temet', fac: 1.25 },
];
/** The preset a factor belongs to, or `custom`. */
export const hsmlPresetOf = (fac: number): 'halosight' | 'temet' | 'custom' =>
  HSML_PRESETS.find((p) => Math.abs(p.fac - fac) < 1e-9)?.id ?? 'custom';
export type MapProjectionUi = 'ortho' | 'equirectangular' | 'mollweide' | 'azimuthal';
export type MapFovUnit = 'rvir' | 'kpc' | 'pc' | 'arcsec' | 'arcmin';
export type MapExportFormat = 'png' | 'fits' | 'npy';
export type MapParticle = 'gas' | 'star' | 'dm';
const PARTICLES: readonly MapParticle[] = ['gas', 'star', 'dm'];
export type AutoRangeMode = 'p1_99' | 'minmax' | 'temet';
const AUTO_RANGES: readonly AutoRangeMode[] = ['p1_99', 'minmax', 'temet'];

const DEPOSITIONS: readonly MapDepositionUi[] = ['fast', 'exact_cubic', 'exact_wendland'];
const METHODS: readonly MapMethodChoice[] = ['auto', 'column', 'weighted', 'slice', 'maxip', 'minip', 'maxip_temet', 'minip_temet', 'histo', 'histo_maxip', 'histo_minip', 'voronoi_slice'];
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
  /** Which cells are mapped; sent only when the server says the loaded data has that set. */
  cellSet: MapCellSet;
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
  cellSet: 'all',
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
  /** Cell sets the loaded data can be cut to (`fof`, `subhalo`); empty when it carries no halo membership. */
  cellSets: MapCellSet[];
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

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Why `id` cannot be mapped now, or null when it can; the words come from the server when it gave any. */
export function particleDisabledReason(lim: MapsLimits, id: MapParticle): string | null {
  if (id === 'gas') return null;
  const types = Array.isArray(lim?.particleTypes) ? lim.particleTypes : [];
  const info = types.find((t) => t && t.id === id);
  if (!info) return 'This server maps gas only';
  if (info.available) return null;
  return typeof info.reason === 'string' && info.reason.trim().length > 0
    ? info.reason
    : 'This snapshot has none';
}

/** Star fields to offer: those the server advertises, in menu order. */
export function starFieldChoices(lim: MapsLimits) {
  const types = Array.isArray(lim?.particleTypes) ? lim.particleTypes : [];
  const rawFields = types.find((t) => t && t.id === 'star')?.fields;
  const have = Array.isArray(rawFields) ? rawFields : [];
  return STAR_MAP_FIELDS.filter((f) => have.includes(f.id));
}

function parseParticleTypes(raw: unknown): ParticleTypeInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: ParticleTypeInfo[] = [];
  for (const t of raw as Record<string, unknown>[]) {
    if (!t || typeof t !== 'object' || Array.isArray(t) || !PARTICLES.includes(t.id as MapParticle)) continue;
    out.push({
      id: t.id as MapParticle,
      label: typeof t.label === 'string' && t.label.trim().length > 0 ? t.label : String(t.id),
      available: t.available === true,
      count: typeof t.count === 'number' && Number.isFinite(t.count) && t.count >= 0 ? Math.floor(t.count) : 0,
      fields: Array.isArray(t.fields) ? t.fields.filter((f): f is string => typeof f === 'string') : [],
      reason: typeof t.reason === 'string' && t.reason.trim().length > 0 ? t.reason : null,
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
  cellSets: [],
};

const strList = (v: unknown, fallback: string[]): string[] =>
  Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && x.length > 0) ? (v as string[]) : fallback;

const safeAngleRange = (range: unknown): [number, number] =>
  Array.isArray(range) &&
  range.length === 2 &&
  typeof range[0] === 'number' &&
  typeof range[1] === 'number' &&
  Number.isFinite(range[0]) &&
  Number.isFinite(range[1]) &&
  range[0] < range[1]
    ? [range[0], range[1]]
    : LEGACY_MAP_LIMITS.angleRange;

const safePixBounds = (lim: Pick<MapsLimits, 'minPix' | 'maxPix'>): [number, number] => {
  const maxPix =
    typeof lim?.maxPix === 'number' && Number.isFinite(lim.maxPix) && lim.maxPix >= MAPS2D_MIN_PIX
      ? Math.floor(lim.maxPix)
      : MAPS2D_DEFAULT_MAX_PIX;
  const minPix =
    typeof lim?.minPix === 'number' && Number.isFinite(lim.minPix) && lim.minPix >= 1
      ? Math.min(Math.floor(lim.minPix), maxPix)
      : Math.min(MAPS2D_MIN_PIX, maxPix);
  return [minPix, maxPix];
};

const safeClampPix = (
  n: number,
  lim: Pick<MapsLimits, 'minPix' | 'maxPix'>,
  fallback: number,
): number => {
  const [minPix, maxPix] = safePixBounds(lim);
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : fallback;
  return Math.min(maxPix, Math.max(minPix, v));
};

const normalizeZero = (n: number): number => (n === 0 ? 0 : n);

/** Limits from untrusted JSON; anything malformed falls back to the legacy value for that key. */
export function parseMapsLimits(raw: unknown): MapsLimits {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return LEGACY_MAP_LIMITS;
  const r = raw as Record<string, unknown>;
  // An object without a numeric pixel limit is not this endpoint's answer.
  if (typeof r.max_pix !== 'number' || !Number.isFinite(r.max_pix)) return LEGACY_MAP_LIMITS;
  const L = LEGACY_MAP_LIMITS;
  const mx = r.max_pix;
  const mn = r.min_pix;
  const caps: Record<string, boolean> = {};
  if (r.capabilities && typeof r.capabilities === 'object' && !Array.isArray(r.capabilities)) {
    for (const [k, v] of Object.entries(r.capabilities as Record<string, unknown>)) {
      if (!FORBIDDEN_KEYS.has(k)) caps[k] = v === true;
    }
  }
  const ranges =
    r.ranges && typeof r.ranges === 'object' && !Array.isArray(r.ranges)
      ? (r.ranges as Record<string, unknown>)
      : {};
  const angle = safeAngleRange(ranges.inclination_deg);
  const jobs =
    r.async_jobs && typeof r.async_jobs === 'object' && !Array.isArray(r.async_jobs)
      ? (r.async_jobs as Record<string, unknown>)
      : {};
  const asyncThreshold =
    typeof jobs.threshold_mpix === 'number' && Number.isFinite(jobs.threshold_mpix) && jobs.threshold_mpix > 0
      ? jobs.threshold_mpix
      : Infinity;
  const maxPix = Number.isSafeInteger(mx) && mx >= MAPS2D_MIN_PIX ? mx : L.maxPix;
  const rawMinPix = typeof mn === 'number' && Number.isSafeInteger(mn) && mn >= 1 ? mn : L.minPix;
  return {
    legacy: false,
    minPix: Math.min(rawMinPix, maxPix),
    maxPix,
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
    cellSets: Array.isArray(r.cell_sets)
      ? CELL_SETS.filter((id) => id !== 'all' && (r.cell_sets as unknown[]).some((c) => c && typeof c === 'object' && (c as Record<string, unknown>).id === id && (c as Record<string, unknown>).available === true))
      : [],
  };
}

/** Limits for a map of the real cells of a hosted object: `hosted_cells.max_pix` is its pixel cap, and there are no halo cell sets (hosted cells carry no halo membership). */
export function hostedMapLimits(lim: MapsLimits): MapsLimits {
  const hostedMax = lim?.hostedCells?.maxPix;
  if (typeof hostedMax === 'number' && Number.isFinite(hostedMax) && hostedMax >= MAPS2D_MIN_PIX) {
    const maxPix = Math.floor(hostedMax);
    const [minPix] = safePixBounds({ minPix: lim.minPix, maxPix });
    return { ...lim, minPix, maxPix, cellSets: [] };
  }
  return { ...lim, cellSets: [] };
}

/** True when this server advertises the capability (never true on a legacy server). */
export const hasCap = (lim: Pick<MapsLimits, 'legacy' | 'caps'>, cap: string): boolean =>
  Boolean(
    lim &&
      !lim.legacy &&
      lim.caps &&
      typeof cap === 'string' &&
      !FORBIDDEN_KEYS.has(cap) &&
      Object.prototype.hasOwnProperty.call(lim.caps, cap) &&
      lim.caps[cap] === true,
  );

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
  if (typeof text !== 'string') return null;
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? normalizeZero(n) : null;
};

/** Integer pixel count within `[16, maxPix]`, or null when the text is not a usable number. */
export function parseNPix(text: string, maxPix = MAPS2D_DEFAULT_MAX_PIX): number | null {
  const n = num(text);
  if (n === null) return null;
  const safeMax = Number.isFinite(maxPix) && maxPix >= MAPS2D_MIN_PIX ? Math.floor(maxPix) : MAPS2D_DEFAULT_MAX_PIX;
  return Math.min(safeMax, Math.max(MAPS2D_MIN_PIX, Math.round(n)));
}

export function parseWidthRvir(text: string): number | null {
  const n = num(text);
  return n === null ? null : Math.min(MAPS2D_WIDTH_MAX, Math.max(MAPS2D_WIDTH_MIN, n));
}

/** Field of view width in the chosen unit: above 0, finite, capped at 1e9; null for anything else. */
export function parseFovWidth(text: string, unit: MapFovUnit): number | null {
  const n = num(text);
  if (n === null || n <= 0) return null;
  return unit === 'rvir' ? Math.min(MAPS2D_WIDTH_MAX, Math.max(MAPS2D_WIDTH_MIN, n)) : Math.min(1e9, Math.max(1e-6, n));
}

/** Smoothing factor above 0. */
export function parseHsmlFac(text: string): number | null {
  const n = num(text);
  return n === null || n <= 0 ? null : Math.min(100, Math.max(0.01, n));
}

/** Gaussian smoothing FWHM in kpc, 0 or more. */
export function parseSmoothFwhm(text: string): number | null {
  const n = num(text);
  return n === null ? null : normalizeZero(Math.min(1e4, Math.max(0, n)));
}

/** Depth in kpc; 0 means the server default. */
export function parseDepthKpc(text: string): number | null {
  const n = num(text);
  return n === null ? null : normalizeZero(Math.min(1e6, Math.max(0, n)));
}

export function parseAngle(text: string, range: readonly [number, number] = [-360, 360]): number | null {
  const n = num(text);
  if (n === null) return null;
  const [lo, hi] = safeAngleRange(range);
  return normalizeZero(Math.min(hi, Math.max(lo, n)));
}

export function parseShift(text: string): number | null {
  const n = num(text);
  return n === null ? null : normalizeZero(Math.min(1e6, Math.max(-1e6, n)));
}

const clampNum = (v: unknown, lo: number, hi: number, d: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? normalizeZero(Math.min(hi, Math.max(lo, v))) : d;
const pick = <T extends string>(v: unknown, allowed: readonly T[], d: T): T =>
  typeof v === 'string' && allowed.includes(v as T) ? (v as T) : d;
const isSafeWeight = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_]{1,32}$/.test(v) && !FORBIDDEN_KEYS.has(v);

/** Validated prefs from untrusted JSON; unknown or out-of-range keys fall back to defaults. */
export function sanitizeMaps2DPrefs(raw: unknown): Maps2DPrefs {
  const d = DEFAULT_MAPS2D_PREFS;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...d };
  const r = raw as Record<string, unknown>;
  const fovUnit = pick(r.fovUnit, FOV_UNITS, d.fovUnit);
  // Version 1 stored the width in Rvir as `widthRvir`.
  const fovRaw = typeof r.fovWidth === 'number' ? r.fovWidth : typeof r.widthRvir === 'number' ? r.widthRvir : d.fovWidth;
  const fovWidth = fovUnit === 'rvir' ? clampNum(fovRaw, MAPS2D_WIDTH_MIN, MAPS2D_WIDTH_MAX, d.fovWidth) : clampNum(fovRaw, 1e-6, 1e9, d.fovWidth);
  const weight = isSafeWeight(r.weight) ? r.weight : d.weight;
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
    cellSet: pick(r.cellSet, CELL_SETS, d.cellSet),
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

const KERNEL_FREE: readonly string[] = ['maxip', 'minip', 'maxip_temet', 'minip_temet', 'histo', 'histo_maxip', 'histo_minip', 'voronoi_slice'];
/** Methods that bin or look up cell centres: no smoothing length at all. */
const NO_HSML: readonly string[] = ['histo', 'histo_maxip', 'histo_minip', 'voronoi_slice'];

/** What a server map says it used, for the badge on the map; nothing for the defaults. */
export function mapOptionTags(resp: { smoothing_preset?: unknown; hsml_fac?: unknown; cell_set_label?: unknown; deposition_reason?: unknown }): string[] {
  const tags: string[] = [];
  // grid cells the server could not draw as their boxes: the map then shows dots with the period of the cells
  if (typeof resp?.deposition_reason === 'string') tags.push('Round kernels');
  if (resp?.smoothing_preset === 'temet') tags.push('temet smoothing');
  else if (resp?.smoothing_preset === 'custom' && typeof resp.hsml_fac === 'number' && Number.isFinite(resp.hsml_fac)) {
    tags.push(`Smoothing ${resp.hsml_fac}`);
  }
  const set = typeof resp?.cell_set_label === 'string' ? resp.cell_set_label.trim() : '';
  if (set && set !== 'All loaded cells' && set.length <= 48) tags.push(set);
  return tags;
}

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
  const sky = projection === 'equirectangular' || projection === 'mollweide' || projection === 'azimuthal';
  return {
    weight: method === 'weighted' || (!sky && method === 'slice'),
    kernel: !KERNEL_FREE.includes(method),
    hsml: !NO_HSML.includes(method),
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
  const bodyNPix =
    typeof body?.n_pix === 'number' && Number.isFinite(body.n_pix)
      ? Math.round(body.n_pix)
      : DEFAULT_MAPS2D_PREFS.nPix;
  if (hasCap(lim, 'rectangular_pixels') && p.rect) {
    out.n_pix_x = safeClampPix(p.nPixX, lim, DEFAULT_MAPS2D_PREFS.nPixX);
    out.n_pix_y = safeClampPix(p.nPixY, lim, DEFAULT_MAPS2D_PREFS.nPixY);
  } else {
    delete out.n_pix_x;
    delete out.n_pix_y;
  }
  out.n_pix = safeClampPix(p.nPix, lim, bodyNPix);
  if (!lim || lim.legacy) return out;

  const proj = pick(p.projection, PROJECTIONS, 'ortho');
  const sky = proj !== 'ortho' && Array.isArray(lim.projections) && lim.projections.includes(proj);
  if (sky) {
    out.projection = proj;
    // Sky maps are column or weighted only.
    if (out.method !== 'column' && out.method !== 'weighted') out.method = 'weighted';
    if (p.method === 'column' || p.method === 'weighted') out.method = p.method;
  } else if (
    p.method !== 'auto' &&
    METHODS.includes(p.method) &&
    Array.isArray(lim.methods) &&
    lim.methods.includes(p.method)
  ) {
    out.method = p.method as MapRenderBody['method'];
  }
  const m = out.method;
  if (m === 'weighted' || m === 'slice') out.weight = isSafeWeight(p.weight) ? p.weight : 'mass';
  if (KERNEL_FREE.includes(m)) delete out.deposition;
  else if (DEPOSITIONS.includes(p.deposition) && p.deposition !== 'fast') out.deposition = p.deposition;
  else delete out.deposition;
  if (
    hasCap(lim, 'hsml_fac') &&
    typeof p.hsmlFac === 'number' &&
    Number.isFinite(p.hsmlFac) &&
    p.hsmlFac > 0 &&
    !NO_HSML.includes(m)
  ) {
    const hsml = Math.min(100, Math.max(0.01, p.hsmlFac));
    if (hsml !== 1) out.hsml_fac = hsml;
    // the factor alone would multiply the recorded kernel of particle data; temet's rule is in cell radii
    if (hasCap(lim, 'smoothing_preset') && hsmlPresetOf(hsml) === 'temet') out.smoothing_preset = 'temet';
  }
  if (
    hasCap(lim, 'smooth_fwhm') &&
    typeof p.smoothFwhmKpc === 'number' &&
    Number.isFinite(p.smoothFwhmKpc) &&
    p.smoothFwhmKpc > 0 &&
    !sky
  ) {
    out.smooth_fwhm_kpc = Math.min(1e4, p.smoothFwhmKpc);
  }
  if (!sky) {
    const fovUnit = pick(p.fovUnit, FOV_UNITS, DEFAULT_MAPS2D_PREFS.fovUnit);
    if (
      hasCap(lim, 'fov_units') &&
      fovUnit !== 'rvir' &&
      Array.isArray(lim.fovUnits) &&
      lim.fovUnits.includes(fovUnit) &&
      typeof p.fovWidth === 'number' &&
      Number.isFinite(p.fovWidth) &&
      p.fovWidth > 0
    ) {
      out.fov_width = Math.min(1e9, Math.max(1e-6, p.fovWidth));
      out.fov_unit = fovUnit;
      delete (out as Partial<MapRenderBody>).width_rvir;
    } else {
      const fallbackWidth = clampNum(body?.width_rvir, MAPS2D_WIDTH_MIN, MAPS2D_WIDTH_MAX, DEFAULT_MAPS2D_PREFS.fovWidth);
      const rawWidth = fovUnit === 'rvir' ? p.fovWidth : body?.width_rvir;
      out.width_rvir = clampNum(rawWidth, MAPS2D_WIDTH_MIN, MAPS2D_WIDTH_MAX, fallbackWidth);
    }
  }
  if (
    hasCap(lim, 'depth') &&
    typeof p.depthKpc === 'number' &&
    Number.isFinite(p.depthKpc) &&
    p.depthKpc > 0 &&
    m !== 'voronoi_slice'
  ) {
    out.depth_kpc = Math.min(1e6, p.depthKpc);
  }
  if (hasCap(lim, 'inclination_azimuth')) {
    const [aLo, aHi] = safeAngleRange(lim.angleRange);
    if (typeof p.inclinationDeg === 'number' && Number.isFinite(p.inclinationDeg) && p.inclinationDeg !== 0) {
      const incl = normalizeZero(Math.min(aHi, Math.max(aLo, p.inclinationDeg)));
      if (incl !== 0) out.inclination_deg = incl;
    }
    if (typeof p.azimuthDeg === 'number' && Number.isFinite(p.azimuthDeg) && p.azimuthDeg !== 0) {
      const azim = normalizeZero(Math.min(aHi, Math.max(aLo, p.azimuthDeg)));
      if (azim !== 0) out.azimuth_deg = azim;
    }
  }
  if (hasCap(lim, 'center_shift')) {
    const sx = clampNum(p.shiftX, -1e6, 1e6, 0);
    const sy = clampNum(p.shiftY, -1e6, 1e6, 0);
    const sz = clampNum(p.shiftZ, -1e6, 1e6, 0);
    if (sx !== 0 || sy !== 0 || sz !== 0) {
      out.center_shift_kpc = sz !== 0 ? [sx, sy, sz] : [sx, sy];
    }
  }
  if (hasCap(lim, 'cell_sets') && p.cellSet !== 'all' && Array.isArray(lim.cellSets) && lim.cellSets.includes(p.cellSet)) {
    out.cell_set = p.cellSet;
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
  delete out.cell_set; // only gas cells carry halo membership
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
  const b = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  const msg = typeof b.error === 'string' && b.error.trim().length > 0 ? b.error.trim() : '';
  if (status === 413) {
    const hasMax = typeof b.max === 'number' && Number.isFinite(b.max);
    const hasReq = typeof b.requested === 'number' && Number.isFinite(b.requested);
    const detail = hasMax ? ` (limit ${b.max}${hasReq ? `, asked ${b.requested}` : ''})` : '';
    return `Map too large${detail}${msg && !detail ? `: ${msg}` : ''}`;
  }
  if (status === 422) return msg || 'The server refused these numbers';
  if (status === 400) return msg || 'The server refused this option';
  if (status === 503) {
    const retry = typeof retryAfter === 'string' ? retryAfter.trim() : '';
    return `Server busy with other large maps${retry ? `, retry in ${retry} s` : ''}`;
  }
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
  const format = pick(p.exportFormat, EXPORT_FORMATS, DEFAULT_MAPS2D_PREFS.exportFormat);
  const body: Record<string, unknown> = { ...render, format };
  const [minPix] = safePixBounds(lim);
  body.n_pix = safeClampPix(render?.n_pix, lim, DEFAULT_MAPS2D_PREFS.nPix);
  if (render?.n_pix_x !== undefined || render?.n_pix_y !== undefined) {
    if (
      typeof render.n_pix_x === 'number' &&
      Number.isFinite(render.n_pix_x) &&
      typeof render.n_pix_y === 'number' &&
      Number.isFinite(render.n_pix_y)
    ) {
      body.n_pix_x = safeClampPix(render.n_pix_x, lim, DEFAULT_MAPS2D_PREFS.nPixX);
      body.n_pix_y = safeClampPix(render.n_pix_y, lim, DEFAULT_MAPS2D_PREFS.nPixY);
    } else {
      delete body.n_pix_x;
      delete body.n_pix_y;
    }
  }
  if (format !== 'png') return body;
  if (
    typeof vmin === 'number' &&
    typeof vmax === 'number' &&
    Number.isFinite(vmin) &&
    Number.isFinite(vmax) &&
    vmin < vmax
  ) {
    body.vmin = normalizeZero(vmin);
    body.vmax = normalizeZero(vmax);
  }
  body.colormap = typeof cmap === 'string' && MAPS2D_SERVER_CMAPS.includes(cmap) ? cmap : 'inferno';
  if (
    typeof p.rasterW === 'number' &&
    typeof p.rasterH === 'number' &&
    Number.isFinite(p.rasterW) &&
    Number.isFinite(p.rasterH) &&
    p.rasterW > 0 &&
    p.rasterH > 0
  ) {
    body.raster_width = safeClampPix(p.rasterW, lim, minPix);
    body.raster_height = safeClampPix(p.rasterH, lim, minPix);
  }
  if (p.resample === 'bilinear') body.resample = 'bilinear';
  return body;
}

/** Note shown when the server returned a different size than asked, never silent. */
export function pixelMismatchNote(requested: number, w: number, h: number, requestedH: number = requested): string {
  if (!Number.isFinite(w) || !Number.isFinite(h)) return 'Server returned unknown size';
  return w === requested && h === requestedH ? '' : `Server returned ${w} by ${h}`;
}

/** Pixel size the request asks for; sky maps pick their own height, so it is null there. */
export function requestedPixels(b: MapRenderBody): [number, number | null] {
  const posFin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
  if (posFin(b?.n_pix_x) && posFin(b?.n_pix_y)) return [b.n_pix_x, b.n_pix_y];
  const nPix = posFin(b?.n_pix) ? b.n_pix : DEFAULT_MAPS2D_PREFS.nPix;
  const isSky = b?.projection === 'equirectangular' || b?.projection === 'mollweide' || b?.projection === 'azimuthal';
  return [nPix, isSky ? null : nPix];
}

/** Histogram of finite values on `[lo, hi]` (log counts are drawn by the caller). */
export function histogramCounts(values: ArrayLike<number | null>, lo: number, hi: number, bins = 64): number[] {
  const safeBins =
    typeof bins === 'number' && Number.isFinite(bins)
      ? Math.min(4096, Math.max(0, Math.floor(bins)))
      : 64;
  if (safeBins === 0) return [];
  const out = Array.from({ length: safeBins }, () => 0);
  if (!values || !Number.isFinite(lo) || !Number.isFinite(hi) || !(hi > lo)) return out;
  const span = hi - lo;
  const useHalfSpan = !Number.isFinite(span) || span <= 0;
  const k = useHalfSpan ? 0 : safeBins / span;
  const useDiv = !useHalfSpan && !Number.isFinite(k);
  const halfLo = lo / 2;
  const halfSpan = useHalfSpan ? hi / 2 - halfLo : 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null || typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) continue;
    const rawIdx = useHalfSpan
      ? ((v / 2 - halfLo) / halfSpan) * safeBins
      : useDiv
        ? ((v - lo) / span) * safeBins
        : (v - lo) * k;
    const idx = Number.isFinite(rawIdx) ? Math.max(0, Math.min(safeBins - 1, Math.floor(rawIdx))) : 0;
    out[idx]++;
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
  if (!p) return null;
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
  const r = typeof dpr === 'number' && Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const [minPix, maxPix] = safePixBounds(lim);
  const clamp = (n: number): number =>
    Math.min(maxPix, Math.max(minPix, typeof n === 'number' && Number.isFinite(n) ? Math.ceil(n * r) : minPix));
  const x = clamp(cssW);
  const y = clamp(cssH);
  const canRect = hasCap(lim, 'rectangular_pixels');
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
  const safeW = typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : 0;
  const safeH = typeof h === 'number' && Number.isFinite(h) && h > 0 ? h : 0;
  const rawMp = (safeW * safeH) / 1e6;
  const mp = Number.isFinite(rawMp) ? rawMp : 0;
  const threshold =
    typeof lim?.asyncThresholdMpix === 'number' && Number.isFinite(lim.asyncThresholdMpix) && lim.asyncThresholdMpix > 0
      ? lim.asyncThresholdMpix
      : Infinity;
  return { megapixels: mp, memoryMb: null, timeS: null, timeBasis: 'Size only, this server gives no time estimate', asyncRecommended: mp >= threshold };
}

/** Estimate from `GET /api/maps/estimate`; null when the answer is not the expected shape. */
export function parseEstimate(raw: unknown): MapEstimate | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const mp = r.megapixels;
  if (typeof mp !== 'number' || !Number.isFinite(mp) || mp <= 0) return null;
  const mb = r.memory_mb;
  const t = r.time_s;
  return {
    megapixels: mp,
    memoryMb: typeof mb === 'number' && Number.isFinite(mb) && mb >= 0 ? mb : null,
    timeS: typeof t === 'number' && Number.isFinite(t) && t >= 0 ? t : null,
    timeBasis: typeof r.time_basis === 'string' ? r.time_basis : '',
    asyncRecommended: r.async_recommended === true,
  };
}

const sig = (n: number): string => {
  if (!Number.isFinite(n) || n < 0) return '0';
  return n >= 100 ? String(Math.round(n)) : n >= 10 ? n.toFixed(0) : n >= 1 ? n.toFixed(1) : n.toFixed(2);
};

/** One line: size, memory, time, and whether it runs as a job. */
export function formatEstimate(e: MapEstimate): string {
  const parts = [`${sig(e?.megapixels)} MPix`];
  if (typeof e?.memoryMb === 'number' && Number.isFinite(e.memoryMb) && e.memoryMb >= 0) {
    parts.push(`${sig(e.memoryMb)} MB memory`);
  }
  if (typeof e?.timeS === 'number' && Number.isFinite(e.timeS) && e.timeS >= 0) {
    parts.push(`about ${sig(e.timeS)} s`);
  }
  if (e?.asyncRecommended) parts.push('runs as a job');
  return parts.join(', ');
}

/** Pixel size a body asks for, null when a sky map picks its own height. */
export function bodyMegapixels(b: { n_pix: number; n_pix_x?: number; n_pix_y?: number }): number {
  const rawW = b?.n_pix_x !== undefined ? b.n_pix_x : b?.n_pix;
  const rawH = b?.n_pix_y !== undefined ? b.n_pix_y : b?.n_pix;
  if (
    typeof rawW !== 'number' ||
    typeof rawH !== 'number' ||
    !Number.isFinite(rawW) ||
    !Number.isFinite(rawH) ||
    rawW <= 0 ||
    rawH <= 0
  ) {
    return 0;
  }
  const mp = (rawW * rawH) / 1e6;
  return Number.isFinite(mp) ? mp : 0;
}

/** True when a map of this size should go through the job endpoint. */
export function shouldUseJob(megapixels: number, lim: MapsLimits): boolean {
  return (
    hasCap(lim, 'async_jobs') &&
    typeof megapixels === 'number' &&
    Number.isFinite(megapixels) &&
    megapixels > 0 &&
    typeof lim?.asyncThresholdMpix === 'number' &&
    Number.isFinite(lim.asyncThresholdMpix) &&
    lim.asyncThresholdMpix > 0 &&
    megapixels >= lim.asyncThresholdMpix
  );
}

function ensureNonDegenerateRange(lo: number, hi: number): [number, number] {
  if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo) {
    return [normalizeZero(lo), normalizeZero(hi)];
  }
  const base = Number.isFinite(lo) ? lo : Number.isFinite(hi) ? hi : 0;
  const bumped = base + 1;
  if (Number.isFinite(bumped) && bumped > base) return [normalizeZero(base), normalizeZero(bumped)];
  const eps = Math.abs(base) * 1e-6;
  const up = base + eps;
  if (Number.isFinite(up) && up > base) return [normalizeZero(base), normalizeZero(up)];
  const down = base - eps;
  if (Number.isFinite(down) && down < base) return [normalizeZero(down), normalizeZero(base)];
  return [0, 1];
}

/** vmin and vmax for an auto mode; temet uses 15 to 99.5 percent, 5 to 99.5 for signed maps. */
export function autoRangeBounds(values: ArrayLike<number | null>, mode: AutoRangeMode, signed = false): [number, number] {
  if (!values) return [0, 1];
  if (mode === 'minmax') {
    const r = computeDataRange(values);
    return ensureNonDegenerateRange(r.min, r.max);
  }
  const [lo, hi] = mode === 'temet' ? computePercentileRange(values, signed ? 5 : 15, 99.5) : computePercentileRange(values, 1, 99);
  return ensureNonDegenerateRange(lo, hi);
}

/** Typed vmin and vmax: both finite and vmin below vmax, else null. */
export function parseRange(loText: string, hiText: string): [number, number] | null {
  if (typeof loText !== 'string' || typeof hiText !== 'string') return null;
  if (loText.trim() === '' || hiText.trim() === '') return null;
  const lo = Number(loText);
  const hi = Number(hiText);
  return Number.isFinite(lo) && Number.isFinite(hi) && lo < hi ? [normalizeZero(lo), normalizeZero(hi)] : null;
}
