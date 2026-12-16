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
  const sh = popoutShare(kind);
  let w = fit(area.width * sh.w, POPOUT_MIN.w, area.width);
  let h = fit(area.height * sh.h, POPOUT_MIN.h, area.height);
  if (saved && Number.isFinite(saved.w) && Number.isFinite(saved.h)) {
    w = fit(saved.w, POPOUT_FLOOR.w, area.width);
    h = fit(saved.h, POPOUT_FLOOR.h, area.height);
  }
  const o = opener ?? area;
  return {
    width: Math.round(w),
    height: Math.round(h),
    left: Math.round(clamp(o.left + (o.width - w) / 2, area.left, area.left + area.width - w)),
    top: Math.round(clamp(o.top + (o.height - h) / 2, area.top, area.top + area.height - h)),
  };
}

function readSizes(): SizeMap {
  try {
    const raw = JSON.parse(window.localStorage.getItem(POPOUT_SIZE_KEY) ?? '{}');
    return raw && typeof raw === 'object' ? (raw as SizeMap) : {};
  } catch {
    return {};
  }
}

export function popoutFeatures(kind: string, keepHandle = false): string {
  const safe = keepHandle ? '' : 'noopener,noreferrer,';
  if (typeof window === 'undefined' || !window.screen) return safe.replace(/,$/, '');
  const s = window.screen as Screen & { availLeft?: number; availTop?: number };
  const area: Area = { left: s.availLeft ?? 0, top: s.availTop ?? 0, width: s.availWidth, height: s.availHeight };
  const opener: Area = { left: window.screenX, top: window.screenY, width: window.outerWidth, height: window.outerHeight };
  const r = computePopoutRect(kind, area, opener, readSizes()[kind]);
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

/** In a pop-out page: store the window size per kind when the user resizes it. */
export function installPopoutSizeMemory(): void {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams(window.location.search);
  if (params.get(POPOUT_MEMORY_PARAM) !== '1') return;
  const kind = popoutKind(window.location.href);
  let timer: ReturnType<typeof setTimeout> | undefined;
  window.addEventListener('resize', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        const sizes = readSizes();
        sizes[kind] = { w: window.outerWidth, h: window.outerHeight };
        window.localStorage.setItem(POPOUT_SIZE_KEY, JSON.stringify(sizes));
      } catch {
        // storage unavailable
      }
    }, 400);
  });
}
