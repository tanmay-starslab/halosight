/**
 * Publication-grade 2D astronomical colormap library & client-side scaling math.
 * Pure module (zero DOM, zero network) for <16 ms (60 fps) 2D FITS/map re-rendering.
 */

import { ALIASES, STOPS, VEL_STOPS, lut as engineLut } from '../engine/colormaps';

export type Colormap2DCategory = 'perceptual' | 'astronomy' | 'diverging';

export type Colormap2DId =
  // Perceptually uniform
  | 'viridis'
  | 'inferno'
  | 'magma'
  | 'plasma'
  | 'cividis'
  | 'turbo'
  // Astronomy classics
  | 'cubehelix'
  | 'afmhot'
  | 'bone'
  | 'gray'
  | 'gist_heat'
  // Diverging (kinematics / velocity / residuals)
  | 'RdBu'
  | 'coolwarm'
  | 'bwr';

export interface Colormap2DEntry {
  readonly id: Colormap2DId;
  readonly label: string;
  readonly category: Colormap2DCategory;
  readonly diverging?: boolean;
}

export interface Colormap2DCategoryGroup {
  readonly id: Colormap2DCategory;
  readonly label: string;
  readonly maps: readonly Colormap2DEntry[];
}

export const COLORMAP_2D_CATEGORIES: readonly Colormap2DCategoryGroup[] = [
  {
    id: 'perceptual',
    label: 'Perceptually Uniform',
    maps: [
      { id: 'viridis', label: 'viridis', category: 'perceptual' },
      { id: 'inferno', label: 'inferno', category: 'perceptual' },
      { id: 'magma', label: 'magma', category: 'perceptual' },
      { id: 'plasma', label: 'plasma', category: 'perceptual' },
      { id: 'cividis', label: 'cividis', category: 'perceptual' },
      { id: 'turbo', label: 'turbo', category: 'perceptual' },
    ],
  },
  {
    id: 'astronomy',
    label: 'Astronomy Classics',
    maps: [
      { id: 'cubehelix', label: 'cubehelix', category: 'astronomy' },
      { id: 'afmhot', label: 'afmhot', category: 'astronomy' },
      { id: 'bone', label: 'bone', category: 'astronomy' },
      { id: 'gray', label: 'gray', category: 'astronomy' },
      { id: 'gist_heat', label: 'gist_heat', category: 'astronomy' },
    ],
  },
  {
    id: 'diverging',
    label: 'Diverging (Kinematics / Residuals)',
    maps: [
      { id: 'RdBu', label: 'RdBu', category: 'diverging', diverging: true },
      { id: 'coolwarm', label: 'coolwarm', category: 'diverging', diverging: true },
      { id: 'bwr', label: 'bwr', category: 'diverging', diverging: true },
    ],
  },
] as const;

export const COLORMAP_2D_LIST: readonly Colormap2DEntry[] = COLORMAP_2D_CATEGORIES.flatMap(
  (g) => g.maps,
);

const COLORMAP_2D_ID_SET = new Set<string>(COLORMAP_2D_LIST.map((m) => m.id));

const ANALYTICAL_COLORMAP_SET = new Set<string>([
  'cubehelix',
  'afmhot',
  'bone',
  'gist_heat',
  'RdBu',
  'bwr',
]);

function isEngineBackedMap(name: string): boolean {
  if (typeof name !== 'string' || name.length === 0) return false;
  return (
    Object.prototype.hasOwnProperty.call(ALIASES, name) ||
    Object.prototype.hasOwnProperty.call(STOPS, name) ||
    Object.prototype.hasOwnProperty.call(VEL_STOPS, name)
  );
}

function resolveBaseColormapName(base: string): string {
  if (typeof base === 'string' && (ANALYTICAL_COLORMAP_SET.has(base) || isEngineBackedMap(base))) {
    return base;
  }
  return 'inferno';
}

export function isColormap2DId(name: string): name is Colormap2DId {
  return typeof name === 'string' && COLORMAP_2D_ID_SET.has(name);
}

/** Parse optional `_r` suffix and combine with explicit `inverted` flag via XOR. */
export function parseColormap2DSpec(
  name: string,
  inverted = false,
): { base: string; inverted: boolean } {
  const raw = typeof name === 'string' ? name.trim() : '';
  const trimmed = raw || 'inferno';
  if (trimmed.endsWith('_r') && trimmed.length > 2) {
    return { base: trimmed.slice(0, -2), inverted: !inverted };
  }
  return { base: trimmed, inverted: Boolean(inverted) };
}

function clampByte(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(255, Math.round(v * 255)));
}

function clamp01(v: number): number {
  if (Number.isNaN(v)) return 0;
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

type RgbStop = readonly [number, number, number, number]; // [t, r, g, b] with r,g,b in 0..255

function interpolateRgbStops(stops: readonly RgbStop[], n: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n * 4);
  const denom = Math.max(1, n - 1);
  let seg = 0;
  for (let k = 0; k < n; k++) {
    const t = k / denom;
    while (seg < stops.length - 2 && stops[seg + 1][0] < t) seg++;
    const a = stops[seg];
    const b = stops[seg + 1];
    const span = b[0] - a[0];
    const f = span > 0 ? clamp01((t - a[0]) / span) : 0;
    const off = k * 4;
    out[off] = Math.max(0, Math.min(255, Math.round(a[1] + (b[1] - a[1]) * f)));
    out[off + 1] = Math.max(0, Math.min(255, Math.round(a[2] + (b[2] - a[2]) * f)));
    out[off + 2] = Math.max(0, Math.min(255, Math.round(a[3] + (b[3] - a[3]) * f)));
    out[off + 3] = 255;
  }
  return out;
}

/** Exact Dave Green (2011) cubehelix colormap (matplotlib default: start=0.5, rot=-1.5, hue=1.0, gamma=1.0). */
function buildCubehelixLut(n: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n * 4);
  const denom = Math.max(1, n - 1);
  const start = 0.5;
  const rot = -1.5;
  const hue = 1.0;
  for (let k = 0; k < n; k++) {
    const t = k / denom;
    const phi = 2 * Math.PI * (start / 3 + rot * t + 1);
    const amp = (hue * t * (1 - t)) / 2;
    const cosP = Math.cos(phi);
    const sinP = Math.sin(phi);
    const r = t + amp * (-0.14861 * cosP + 1.78277 * sinP);
    const g = t + amp * (-0.29227 * cosP - 0.90649 * sinP);
    const b = t + amp * (1.97294 * cosP);
    const off = k * 4;
    out[off] = clampByte(r);
    out[off + 1] = clampByte(g);
    out[off + 2] = clampByte(b);
    out[off + 3] = 255;
  }
  return out;
}

/** Exact matplotlib `afmhot` piecewise-linear colormap. */
function buildAfmhotLut(n: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n * 4);
  const denom = Math.max(1, n - 1);
  for (let k = 0; k < n; k++) {
    const t = k / denom;
    const off = k * 4;
    out[off] = clampByte(2 * t);
    out[off + 1] = clampByte(2 * t - 0.5);
    out[off + 2] = clampByte(2 * t - 1.0);
    out[off + 3] = 255;
  }
  return out;
}

/** Exact matplotlib `bone` piecewise-linear colormap. */
function buildBoneLut(n: number): Uint8Array<ArrayBuffer> {
  const b1 = 0.36507936507936506; // 23/63
  const b2 = 0.746031746031746; // 47/63
  const out = new Uint8Array(n * 4);
  const denom = Math.max(1, n - 1);
  for (let k = 0; k < n; k++) {
    const t = k / denom;
    let r: number;
    if (t <= b2) {
      r = (7 / 8) * t;
    } else {
      r = (7 / 8) * b2 + ((t - b2) / (1 - b2)) * (1 - (7 / 8) * b2);
    }
    let g: number;
    if (t <= b1) {
      g = (7 / 8) * t;
    } else if (t <= b2) {
      const g1 = (7 / 8) * b1;
      const g2 = (7 / 8) * b2 + 1 / 8;
      g = g1 + ((t - b1) / (b2 - b1)) * (g2 - g1);
    } else {
      const g2 = (7 / 8) * b2 + 1 / 8;
      g = g2 + ((t - b2) / (1 - b2)) * (1 - g2);
    }
    let b: number;
    if (t <= b1) {
      const bb1 = (7 / 8) * b1 + 1 / 8;
      b = (t / b1) * bb1;
    } else {
      const bb1 = (7 / 8) * b1 + 1 / 8;
      b = bb1 + ((t - b1) / (1 - b1)) * (1 - bb1);
    }
    const off = k * 4;
    out[off] = clampByte(r);
    out[off + 1] = clampByte(g);
    out[off + 2] = clampByte(b);
    out[off + 3] = 255;
  }
  return out;
}

/** Exact matplotlib `gist_heat` piecewise-linear colormap. */
function buildGistHeatLut(n: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n * 4);
  const denom = Math.max(1, n - 1);
  for (let k = 0; k < n; k++) {
    const t = k / denom;
    const off = k * 4;
    out[off] = clampByte(1.5 * t);
    out[off + 1] = clampByte(2.0 * t - 1.0);
    out[off + 2] = clampByte(4.0 * t - 3.0);
    out[off + 3] = 255;
  }
  return out;
}

/** Exact ColorBrewer 11-stop `RdBu` diverging colormap (matching matplotlib `RdBu`). */
const RDBU_STOPS: readonly RgbStop[] = [
  [0.0, 103, 0, 31],
  [0.1, 178, 24, 43],
  [0.2, 214, 96, 77],
  [0.3, 244, 165, 130],
  [0.4, 253, 219, 199],
  [0.5, 247, 247, 247],
  [0.6, 209, 229, 240],
  [0.7, 146, 197, 222],
  [0.8, 67, 147, 195],
  [0.9, 33, 102, 172],
  [1.0, 5, 48, 97],
];

/** Exact matplotlib `bwr` diverging Blue-White-Red colormap. */
const BWR_STOPS: readonly RgbStop[] = [
  [0.0, 0, 0, 255],
  [0.5, 255, 255, 255],
  [1.0, 255, 0, 0],
];

const lutCache = new Map<string, Uint8Array<ArrayBuffer>>();

function buildBaseLut(base: string, n: number): Uint8Array<ArrayBuffer> {
  switch (base) {
    case 'cubehelix':
      return buildCubehelixLut(n);
    case 'afmhot':
      return buildAfmhotLut(n);
    case 'bone':
      return buildBoneLut(n);
    case 'gist_heat':
      return buildGistHeatLut(n);
    case 'RdBu':
      return interpolateRgbStops(RDBU_STOPS, n);
    case 'bwr':
      return interpolateRgbStops(BWR_STOPS, n);
    default:
      if (isEngineBackedMap(base)) {
        return engineLut(base, n);
      }
      return engineLut('inferno', n);
  }
}

/**
 * Return a cached `n`-entry RGBA `Uint8Array` (length `n * 4`) for any 2D colormap.
 * Supports both explicit `inverted` flag and `_r` suffix (e.g. `viridis_r`).
 */
export function getColormap2DLut(
  name: string,
  inverted = false,
  n = 256,
): Uint8Array<ArrayBuffer> {
  const count = Number.isFinite(n) ? Math.floor(n) : 0;
  if (count <= 0) return new Uint8Array(0);
  const spec = parseColormap2DSpec(name, inverted);
  const resolvedBase = resolveBaseColormapName(spec.base);
  const cacheKey = `${resolvedBase}|${spec.inverted ? 'r' : 'n'}|${count}`;
  const cached = lutCache.get(cacheKey);
  if (cached) return cached;

  const baseLut = buildBaseLut(resolvedBase, count);
  let result: Uint8Array<ArrayBuffer>;
  if (!spec.inverted) {
    result = baseLut;
  } else {
    result = new Uint8Array(count * 4);
    for (let k = 0; k < count; k++) {
      const src = (count - 1 - k) * 4;
      const dst = k * 4;
      result[dst] = baseLut[src];
      result[dst + 1] = baseLut[src + 1];
      result[dst + 2] = baseLut[src + 2];
      result[dst + 3] = 255;
    }
  }
  lutCache.set(cacheKey, result);
  return result;
}

/** Generate a CSS `linear-gradient(90deg, ...)` string for live mini swatches. */
export function colormap2DCssGradient(name: string, inverted = false, stops = 11): string {
  const count = Number.isFinite(stops) ? Math.max(2, Math.floor(stops)) : 11;
  const table = getColormap2DLut(name, inverted, 256);
  const parts: string[] = [];
  for (let i = 0; i < count; i++) {
    const frac = i / (count - 1);
    const idx = Math.round(frac * 255) * 4;
    parts.push(`rgb(${table[idx]},${table[idx + 1]},${table[idx + 2]}) ${(frac * 100).toFixed(1)}%`);
  }
  return `linear-gradient(90deg, ${parts.join(', ')})`;
}

/** Compute finite min/max data range of a 2D map array in O(N). */
export function computeDataRange(values: ArrayLike<number | null>): {
  min: number;
  max: number;
  finiteCount: number;
} {
  if (!values || !Number.isFinite(values.length) || values.length <= 0) {
    return { min: 0, max: 1, finiteCount: 0 };
  }
  let min = Infinity;
  let max = -Infinity;
  let finiteCount = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null || !Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    finiteCount++;
  }
  if (finiteCount === 0 || !Number.isFinite(min) || !Number.isFinite(max)) {
    return { min: 0, max: 1, finiteCount: 0 };
  }
  return { min, max, finiteCount };
}

/**
 * Compute `[pLo, pHi]` percentile bounds (default 1% to 99%) over finite pixel values.
 * Uses deterministic strided subsampling above 65536 pixels to stay well under 2 ms.
 */
export function computePercentileRange(
  values: ArrayLike<number | null>,
  pLo = 1,
  pHi = 99,
): [number, number] {
  if (!values || !Number.isFinite(values.length) || values.length <= 0) return [0, 1];
  const len = values.length;
  const stride = len > 65536 ? Math.ceil(len / 65536) : 1;
  const sample: number[] = [];
  for (let i = 0; i < len; i += stride) {
    const v = values[i];
    if (v !== null && Number.isFinite(v)) sample.push(v);
  }
  if (sample.length === 0) {
    if (stride > 1) {
      const raw = computeDataRange(values);
      return raw.finiteCount > 0 ? clampVminVmax(raw.min, raw.max, 0, 1) : [0, 1];
    }
    return [0, 1];
  }
  sample.sort((a, b) => a - b);
  const safeLo = Number.isFinite(pLo) ? pLo : 1;
  const safeHi = Number.isFinite(pHi) ? pHi : 99;
  let loFrac = clamp01(safeLo / 100);
  let hiFrac = clamp01(safeHi / 100);
  if (loFrac > hiFrac) {
    const tmp = loFrac;
    loFrac = hiFrac;
    hiFrac = tmp;
  }
  const loIdx = Math.min(sample.length - 1, Math.floor(loFrac * (sample.length - 1)));
  const hiIdx = Math.min(sample.length - 1, Math.ceil(hiFrac * (sample.length - 1)));
  const lo = sample[loIdx];
  const hi = sample[hiIdx];
  if (!(hi > lo)) {
    const raw = computeDataRange(values);
    return clampVminVmax(raw.min, raw.max, 0, 1);
  }
  return [lo, hi];
}

/**
 * Compute symmetric `[-max(|v|), +max(|v|)]` bounds for velocity, kinematic, or residual maps.
 */
export function computeSymmetricMaxRange(values: ArrayLike<number | null>): [number, number] {
  if (!values || !Number.isFinite(values.length) || values.length <= 0) return [-1, 1];
  let maxAbs = 0;
  let hasFinite = false;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null || !Number.isFinite(v)) continue;
    hasFinite = true;
    const a = Math.abs(v);
    if (a > maxAbs) maxAbs = a;
  }
  if (!hasFinite || maxAbs <= 0) return [-1, 1];
  return [-maxAbs, maxAbs];
}

/**
 * Sanitize user-provided `[vmin, vmax]` so both are finite and `vmax > vmin`.
 * If `vmin >= vmax`, swaps if reversed or expands minimally around `vmin`.
 */
export function clampVminVmax(
  vmin: number,
  vmax: number,
  fallbackLo = 0,
  fallbackHi = 1,
): [number, number] {
  const safeFallbackLo = Number.isFinite(fallbackLo) ? fallbackLo : 0;
  let safeFallbackHi = Number.isFinite(fallbackHi) ? fallbackHi : safeFallbackLo + 1;
  if (!Number.isFinite(safeFallbackHi) || !(safeFallbackHi > safeFallbackLo)) {
    const eps = Math.max(Math.abs(safeFallbackLo) * 1e-6, 1e-12);
    const nextHi = safeFallbackLo + eps;
    safeFallbackHi = Number.isFinite(nextHi) && nextHi > safeFallbackLo ? nextHi : safeFallbackLo;
  }

  let lo = Number.isFinite(vmin) ? vmin : safeFallbackLo;
  let hi = Number.isFinite(vmax) ? vmax : safeFallbackHi;

  if (lo > hi) {
    const tmp = lo;
    lo = hi;
    hi = tmp;
  }
  if (!(hi > lo)) {
    const eps = Math.max(Math.abs(lo) * 1e-6, 1e-12);
    const nextHi = lo + eps;
    if (Number.isFinite(nextHi) && nextHi > lo) {
      hi = nextHi;
    } else {
      lo = lo - eps;
    }
  }
  return [lo, hi];
}
