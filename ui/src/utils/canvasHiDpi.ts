/**
 * Shared HiDPI canvas sizing, DPR scaling, ResizeObserver, and ImageData guards.
 *
 * - Caps devicePixelRatio at 2 (max 4x pixels, avoiding 9x allocation on 3x screens).
 * - Measures CSS content-box dimensions (subtracting borders and padding from
 *   getBoundingClientRect()) so bordered `height: auto` canvases do not drift in
 *   aspect ratio or trigger ResizeObserver feedback loops, and skips collapsed/hidden
 *   canvases (< minSize px) instead of falling back to already DPR-scaled
 *   canvas.width / canvas.height.
 * - Mutates canvas.width / canvas.height only when target pixel dimensions change.
 * - Always applies ctx.setTransform(dpr, 0, 0, dpr, 0, 0) instead of ctx.scale(dpr, dpr)
 *   so exceptions or repeated same-size redraws cannot compound DPR scaling.
 */

export interface HiDpiCanvasSetup {
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  dpr: number;
}

export interface HiDpiCanvasOptions {
  /** Minimum CSS width/height to consider the canvas laid out (default: 16). */
  minSize?: number;
  /** Optional minimum logical CSS width after rounding. */
  minW?: number;
  /** Optional minimum logical CSS height after rounding. */
  minH?: number;
  /** Optional fixed CSS width fallback when rect is < minSize (never uses canvas.width). */
  fallbackW?: number;
  /** Optional fixed CSS height fallback when rect is < minSize (never uses canvas.height). */
  fallbackH?: number;
}

export function getCappedDpr(): number {
  const raw = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  return Math.min(raw, 2);
}

function getContentBoxSize(
  canvas: HTMLCanvasElement,
  rect: { width: number; height: number },
): { width: number; height: number } {
  let cssW = rect.width;
  let cssH = rect.height;
  if (
    typeof window !== 'undefined' &&
    typeof window.getComputedStyle === 'function' &&
    (typeof Element === 'undefined' || canvas instanceof Element)
  ) {
    try {
      const style = window.getComputedStyle(canvas);
      if (style) {
        const bx =
          (Number.parseFloat(style.borderLeftWidth) || 0) +
          (Number.parseFloat(style.borderRightWidth) || 0) +
          (Number.parseFloat(style.paddingLeft) || 0) +
          (Number.parseFloat(style.paddingRight) || 0);
        const by =
          (Number.parseFloat(style.borderTopWidth) || 0) +
          (Number.parseFloat(style.borderBottomWidth) || 0) +
          (Number.parseFloat(style.paddingTop) || 0) +
          (Number.parseFloat(style.paddingBottom) || 0);
        if (Number.isFinite(bx) && bx > 0) cssW = Math.max(0, cssW - bx);
        if (Number.isFinite(by) && by > 0) cssH = Math.max(0, cssH - by);
      }
    } catch {
      // Ignore environments where getComputedStyle cannot inspect the canvas.
    }
  }
  return { width: cssW, height: cssH };
}

export function prepareHiDpiCanvas(
  canvas: HTMLCanvasElement | null | undefined,
  options: HiDpiCanvasOptions = {},
): HiDpiCanvasSetup | null {
  if (!canvas) return null;
  const minSize = options.minSize ?? 16;
  const rect = canvas.getBoundingClientRect();
  let { width: cssW, height: cssH } = getContentBoxSize(canvas, rect);

  if (!Number.isFinite(cssW) || !Number.isFinite(cssH) || cssW < minSize || cssH < minSize) {
    if (
      options.fallbackW !== undefined &&
      options.fallbackH !== undefined &&
      options.fallbackW > 0 &&
      options.fallbackH > 0
    ) {
      cssW = options.fallbackW;
      cssH = options.fallbackH;
    } else {
      return null;
    }
  }

  const w = Math.max(options.minW ?? 1, Math.round(cssW));
  const h = Math.max(options.minH ?? 1, Math.round(cssH));
  const dpr = getCappedDpr();
  const targetW = Math.round(w * dpr);
  const targetH = Math.round(h * dpr);

  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h, dpr };
}

/**
 * Convenience wrapper around `prepareHiDpiCanvas` for modal/panel canvases that
 * expect non-zero fallback dimensions when laid out inside newly opened modals.
 */
export function setupHiDpiCanvas(
  canvas: HTMLCanvasElement,
  fallbackW = 520,
  fallbackH = 340,
  minW = 240,
  minH = 180,
): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  const setup = prepareHiDpiCanvas(canvas, {
    minW,
    minH,
    fallbackW,
    fallbackH,
  });
  if (!setup) return null;
  return { ctx: setup.ctx, w: setup.w, h: setup.h };
}

/**
 * Guard for offscreen Canvas2D createImageData(w, h) dimensions.
 * Returns true iff w and h are finite positive numbers with floor >= 1.
 */
export function isValidImageDataDimensions(w: number, h: number): boolean {
  return Number.isFinite(w) && Number.isFinite(h) && Math.floor(w) > 0 && Math.floor(h) > 0;
}

/**
 * Safely create and attach a ResizeObserver when available in the runtime.
 * Returns null in non-browser/jsdom environments where ResizeObserver is undefined.
 */
export function observeElementResize(
  target: Element | null | undefined,
  onResize: () => void,
): ResizeObserver | null {
  if (!target || typeof ResizeObserver === 'undefined') return null;
  const ro = new ResizeObserver(() => onResize());
  ro.observe(target);
  return ro;
}

export interface BindHiDpiCanvasResizeOptions {
  /** Optional debounce interval in ms (default: 0 = immediate callback). */
  debounceMs?: number;
}

/**
 * Observe resize events on a canvas (or its parent container) and invoke `onRedraw`,
 * returning a single idempotent cleanup function that disconnects the observer and
 * clears any pending debounce timer.
 */
export function bindHiDpiCanvasResize(
  canvas: HTMLCanvasElement | null | undefined,
  onRedraw: () => void,
  options: BindHiDpiCanvasResizeOptions = {},
): () => void {
  if (!canvas || typeof ResizeObserver === 'undefined') {
    return () => {};
  }
  const debounceMs = Math.max(0, options.debounceMs ?? 0);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = typeof window !== 'undefined' && typeof window.setTimeout === 'function'
    ? window.setTimeout.bind(window)
    : setTimeout;
  const cancel = typeof window !== 'undefined' && typeof window.clearTimeout === 'function'
    ? window.clearTimeout.bind(window)
    : clearTimeout;

  const ro = new ResizeObserver(() => {
    if (debounceMs <= 0) {
      onRedraw();
      return;
    }
    if (timer !== null) cancel(timer);
    timer = schedule(() => {
      timer = null;
      onRedraw();
    }, debounceMs);
  });
  ro.observe(canvas);

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    if (timer !== null) {
      cancel(timer);
      timer = null;
    }
    ro.disconnect();
  };
}
