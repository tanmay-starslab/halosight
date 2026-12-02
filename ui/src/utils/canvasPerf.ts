/**
 * Shared Canvas2D performance primitives:
 * - rAF coalescing scheduler for high-frequency pointer/slider interactions
 * - Precomputed 256-entry RGB LUTs (with optional baked-in gamma) for zero-alloc pixel loops
 * - Reusable offscreen raster (HTMLCanvasElement + ImageData) buffers
 * - Offscreen static-layer canvas cache for separating static plots from dynamic hover overlays
 * - MutationObserver-invalidated CSS custom-property palette cache to avoid per-frame getComputedStyle()
 */

export interface RafScheduler {
  schedule(): void;
  cancel(): void;
  isPending(): boolean;
  flush(): void;
}

export function createRafScheduler(callback: () => void): RafScheduler {
  let handle: number | ReturnType<typeof setTimeout> | null = null;
  let usingRaf = false;

  const run = () => {
    handle = null;
    usingRaf = false;
    callback();
  };

  return {
    schedule(): void {
      if (handle !== null) return;
      if (typeof requestAnimationFrame === 'function') {
        usingRaf = true;
        handle = requestAnimationFrame(run);
      } else {
        usingRaf = false;
        handle = setTimeout(run, 16);
      }
    },
    cancel(): void {
      if (handle === null) return;
      if (usingRaf && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(handle as number);
      } else {
        clearTimeout(handle as ReturnType<typeof setTimeout>);
      }
      handle = null;
      usingRaf = false;
    },
    isPending(): boolean {
      return handle !== null;
    },
    flush(): void {
      if (handle === null) return;
      this.cancel();
      callback();
    },
  };
}

/**
 * Build a flat 256 * 3 Uint8ClampedArray RGB lookup table with optional gamma baked in.
 * Indexing: `const o = idx * 3; r = lut[o]; g = lut[o + 1]; b = lut[o + 2];`
 */
export function buildRgbLut256(
  sample: (t: number) => readonly [number, number, number],
  gamma = 1,
): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256 * 3);
  const useGamma = Number.isFinite(gamma) && gamma > 0 && Math.abs(gamma - 1) > 1e-6;
  for (let i = 0; i < 256; i++) {
    const norm = i / 255;
    const t = useGamma ? Math.pow(norm, gamma) : norm;
    const [r, g, b] = sample(t);
    const o = i * 3;
    lut[o] = r;
    lut[o + 1] = g;
    lut[o + 2] = b;
  }
  return lut;
}

export function getCachedRgbLut256<K extends object>(
  cache: WeakMap<K, Map<number, Uint8ClampedArray>>,
  key: K,
  sample: (t: number) => readonly [number, number, number],
  gamma = 1,
): Uint8ClampedArray {
  let byGamma = cache.get(key);
  if (!byGamma) {
    byGamma = new Map<number, Uint8ClampedArray>();
    cache.set(key, byGamma);
  }
  let lut = byGamma.get(gamma);
  if (!lut) {
    lut = buildRgbLut256(sample, gamma);
    byGamma.set(gamma, lut);
  }
  return lut;
}

export interface ReusableRasterBuffer {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  imageData: ImageData;
  width: number;
  height: number;
  cacheKey: string;
}

/**
 * Reuse an offscreen HTMLCanvasElement + ImageData buffer when dimensions match.
 * Only reallocates when width or height changes.
 */
export function ensureRasterBuffer(
  existing: ReusableRasterBuffer | null,
  width: number,
  height: number,
): ReusableRasterBuffer | null {
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;

  if (existing && existing.width === w && existing.height === h) {
    return existing;
  }

  const canvas = existing?.canvas ?? document.createElement('canvas');
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = existing?.ctx ?? canvas.getContext('2d');
  if (!ctx) return null;
  const imageData = ctx.createImageData(w, h);
  return {
    canvas,
    ctx,
    imageData,
    width: w,
    height: h,
    cacheKey: '',
  };
}

export interface OffscreenStaticLayer {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  pxW: number;
  pxH: number;
  cssW: number;
  cssH: number;
  dpr: number;
  key: string;
}

/**
 * Reuse an offscreen HiDPI static-layer canvas for caching unchanging plot backgrounds/curves.
 */
export function ensureStaticLayer(
  existing: OffscreenStaticLayer | null,
  cssW: number,
  cssH: number,
  dpr: number,
): OffscreenStaticLayer | null {
  if (!Number.isFinite(cssW) || !Number.isFinite(cssH) || cssW <= 0 || cssH <= 0) return null;
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const pxW = Math.max(1, Math.round(cssW * safeDpr));
  const pxH = Math.max(1, Math.round(cssH * safeDpr));

  if (existing && existing.pxW === pxW && existing.pxH === pxH && existing.dpr === safeDpr) {
    existing.cssW = cssW;
    existing.cssH = cssH;
    return existing;
  }

  const canvas = existing?.canvas ?? document.createElement('canvas');
  canvas.width = pxW;
  canvas.height = pxH;
  const ctx = existing?.ctx ?? canvas.getContext('2d');
  if (!ctx) return null;
  return {
    canvas,
    ctx,
    pxW,
    pxH,
    cssW,
    cssH,
    dpr: safeDpr,
    key: '',
  };
}

let sharedThemeRevision = 0;
let sharedThemeObserverAttached = false;

function ensureThemeRevisionObserver(): void {
  if (sharedThemeObserverAttached) return;
  if (typeof document === 'undefined' || !document.documentElement) return;
  if (typeof MutationObserver === 'undefined') return;
  sharedThemeObserverAttached = true;
  const mo = new MutationObserver(() => {
    sharedThemeRevision++;
  });
  mo.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'class', 'style'],
  });
}

export function bumpThemePaletteRevision(): void {
  sharedThemeRevision++;
}

export interface CachedThemePalette<T> {
  get(isLight: boolean, colorblindSafe?: boolean): T;
  invalidate(): void;
}

/**
 * Cache a computed CSS-variable palette across frames, invalidating automatically
 * when theme, colorblindSafe, or documentElement theme attributes change.
 */
export function createCachedThemePalette<T>(
  reader: (isLight: boolean, colorblindSafe: boolean) => T,
): CachedThemePalette<T> {
  let cached: T | null = null;
  let cachedKey = '';

  return {
    get(isLight: boolean, colorblindSafe = false): T {
      ensureThemeRevisionObserver();
      const key = `${isLight ? 1 : 0}|${colorblindSafe ? 1 : 0}|${sharedThemeRevision}`;
      if (cached !== null && cachedKey === key) {
        return cached;
      }
      cached = reader(isLight, colorblindSafe);
      cachedKey = key;
      return cached;
    },
    invalidate(): void {
      cached = null;
      cachedKey = '';
    },
  };
}
