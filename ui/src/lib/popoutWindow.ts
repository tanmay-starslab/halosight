/** One size policy for every pop-out (lab, workspace, docs), in the browser and in the desktop shell. */

export const POPOUT_SIZE_KEY = 'cgs.popout.size.v1';
export const POPOUT_MIN = { w: 1100, h: 760 } as const;
/** A remembered size may be smaller than the default, but never smaller than this. */
export const POPOUT_FLOOR = { w: 720, h: 520 } as const;
export const POPOUT_MEMORY_PARAM = 'pw';

export interface Area {
  left: number;
  top: number;
  width: number;
  height: number;
}
export interface PopoutRect {
  width: number;
  height: number;
  left: number;
  top: number;
}
type SizeMap = Record<string, { w: number; h: number }>;

/** Share of the work area per kind; labs that are naturally wide or large get more than the default. */
const WIDE = ['spectra', 'vpfit', 'voigtfit', 'linetools', 'pyigm', 'rbcodes', 'msaexp', 'prospector', 'ppxf', 'smart'];
const LARGE = ['cgm', 'studio', 'fits', 'halotools', 'pynbody-tangos', 'rockstar', 'galfit'];

export function popoutShare(kind: string): { w: number; h: number } {
  if (WIDE.includes(kind)) return { w: 0.85, h: 0.8 };
  if (LARGE.includes(kind)) return { w: 0.8, h: 0.88 };
  return { w: 0.7, h: 0.8 };
}

export function popoutKind(url: string): string {
  try {
    const u = new URL(url, 'http://localhost/');
    const k = u.searchParams.get('toolkit') ?? u.searchParams.get('workspace');
    if (k) return k.trim().toLowerCase();
    if (u.pathname.startsWith('/docs')) return 'docs';
  } catch {
    // fall through
  }
  return 'default';
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));
// sizes: the work area wins over the minimum
const fit = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

export function computePopoutRect(
  kind: string,
  area: Area,
  opener?: Area,
  saved?: { w: number; h: number } | null,
): PopoutRect {
  const safeArea: Area = {
    left: Number.isFinite(area.left) ? area.left : 0,
    top: Number.isFinite(area.top) ? area.top : 0,
    width: Number.isFinite(area.width) && area.width > 0 ? area.width : 0,
    height: Number.isFinite(area.height) && area.height > 0 ? area.height : 0,
  };
  const sh = popoutShare(kind);
  let w = fit(safeArea.width * sh.w, POPOUT_MIN.w, safeArea.width);
  let h = fit(safeArea.height * sh.h, POPOUT_MIN.h, safeArea.height);
  if (saved && Number.isFinite(saved.w) && saved.w > 0 && Number.isFinite(saved.h) && saved.h > 0) {
    w = fit(saved.w, POPOUT_FLOOR.w, safeArea.width);
    h = fit(saved.h, POPOUT_FLOOR.h, safeArea.height);
  }
  const o: Area =
    opener &&
    Number.isFinite(opener.left) &&
    Number.isFinite(opener.top) &&
    Number.isFinite(opener.width) &&
    opener.width > 0 &&
    Number.isFinite(opener.height) &&
    opener.height > 0
      ? opener
      : safeArea;
  return {
    width: Math.round(w),
    height: Math.round(h),
    left: Math.round(clamp(o.left + (o.width - w) / 2, safeArea.left, safeArea.left + safeArea.width - w)),
    top: Math.round(clamp(o.top + (o.height - h) / 2, safeArea.top, safeArea.top + safeArea.height - h)),
  };
}

function readSizes(): SizeMap {
  try {
    const raw = JSON.parse(window.localStorage.getItem(POPOUT_SIZE_KEY) ?? '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as SizeMap) : {};
  } catch {
    return {};
  }
}

export function popoutFeatures(kind: string, keepHandle = false): string {
  const safe = keepHandle ? '' : 'noopener,noreferrer,';
  if (typeof window === 'undefined' || !window.screen) return safe.replace(/,$/, '');
  const s = window.screen as Screen & { availLeft?: number; availTop?: number };
  if (
    !Number.isFinite(s.availWidth) ||
    s.availWidth <= 0 ||
    !Number.isFinite(s.availHeight) ||
    s.availHeight <= 0
  ) {
    return safe.replace(/,$/, '');
  }
  const area: Area = {
    left: Number.isFinite(s.availLeft) ? (s.availLeft as number) : 0,
    top: Number.isFinite(s.availTop) ? (s.availTop as number) : 0,
    width: s.availWidth,
    height: s.availHeight,
  };
  const hasOpener =
    Number.isFinite(window.screenX) &&
    Number.isFinite(window.screenY) &&
    Number.isFinite(window.outerWidth) &&
    window.outerWidth > 0 &&
    Number.isFinite(window.outerHeight) &&
    window.outerHeight > 0;
  const opener: Area | undefined = hasOpener
    ? { left: window.screenX, top: window.screenY, width: window.outerWidth, height: window.outerHeight }
    : undefined;
  const sizes = readSizes();
  const saved = Object.prototype.hasOwnProperty.call(sizes, kind) ? sizes[kind] : undefined;
  const r = computePopoutRect(kind, area, opener, saved);
  return `${safe}popup=yes,width=${r.width},height=${r.height},left=${r.left},top=${r.top}`;
}

/**
 * Opens a pop-out sized by the policy. The page marks itself so it can remember its own size.
 * keepHandle drops noopener so the caller gets the Window back (it must then null `opener` itself).
 */
export function openPopoutWindow(url: string, keepHandle = false): Window | null {
  if (typeof window === 'undefined' || typeof window.open !== 'function') return null;
  const kind = popoutKind(url);
  let target = url;
  try {
    const u = new URL(url, window.location.href);
    u.searchParams.set(POPOUT_MEMORY_PARAM, '1');
    target = u.toString();
  } catch {
    // keep the raw url
  }
  return window.open(target, '_blank', popoutFeatures(kind, keepHandle));
}

/** In a pop-out page: store the window size per kind when the user resizes it. Returns an idempotent disposer. */
export function installPopoutSizeMemory(): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
  const params = new URLSearchParams(window.location.search);
  if (params.get(POPOUT_MEMORY_PARAM) !== '1') return () => {};
  const kind = popoutKind(window.location.href);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const onResize = () => {
    if (disposed) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (disposed) return;
      const w = window.outerWidth;
      const h = window.outerHeight;
      if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) return;
      try {
        const sizes = readSizes();
        sizes[kind] = { w, h };
        window.localStorage.setItem(POPOUT_SIZE_KEY, JSON.stringify(sizes));
      } catch {
        // storage unavailable
      }
    }, 400);
  };
  window.addEventListener('resize', onResize);
  return () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    timer = undefined;
    if (typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', onResize);
    }
  };
}
