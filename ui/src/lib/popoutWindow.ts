/** One size policy for every pop-out (lab, workspace, docs), in the browser and in the desktop shell. */

export const POPOUT_SIZE_KEY = 'cgs.popout.size.v1';
export const POPOUT_MIN = { w: 1100, h: 760 } as const;
/** A remembered size may be smaller than the default, but never smaller than this. */
export const POPOUT_FLOOR = { w: 720, h: 520 } as const;
export const POPOUT_MEMORY_PARAM = 'pw';
/** Names the window a pop-out belongs to, so it follows that one and no other tab. */
export const WINDOW_GROUP_PARAM = 'group';
const WINDOW_GROUP_KEY = 'cgs.window-group';
const WINDOW_GROUP_RE = /^cgs-tab-[a-z0-9-]{1,48}$/;

export function newTabId(): string {
  return `cgs-tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * The group from the address (a pop-out), or the one this tab had before a reload, or a new one.
 * It leaves the address, so a copied link does not follow this window. A duplicated tab inherits the
 * storage but is not a reload, so it gets its own.
 */
export function readWindowGroup(): string {
  let group = '';
  try {
    const url = new URL(window.location.href);
    const linked = url.searchParams.get(WINDOW_GROUP_PARAM);
    if (linked !== null) {
      url.searchParams.delete(WINDOW_GROUP_PARAM);
      window.history.replaceState(window.history.state, '', url.toString());
    }
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    group = linked ?? (nav?.type === 'reload' ? window.sessionStorage.getItem(WINDOW_GROUP_KEY) : '') ?? '';
  } catch {
    // no address or storage here
  }
  if (!WINDOW_GROUP_RE.test(group)) group = newTabId();
  try {
    window.sessionStorage.setItem(WINDOW_GROUP_KEY, group);
  } catch {
    // a reload then starts a new group
  }
  return group;
}

/** This window and its pop-outs share one group. */
export const WINDOW_GROUP = readWindowGroup();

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

const SAFE_POPOUT_PROTOCOLS = new Set(['http:', 'https:', 'tauri:']);
const FORBIDDEN_SIZE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isForbiddenSizeKey(key: string): boolean {
  return FORBIDDEN_SIZE_KEYS.has(key);
}

/** Share of the work area per kind; labs that are naturally wide or large get more than the default. */
const WIDE = ['spectra', 'vpfit', 'voigtfit', 'linetools', 'pyigm', 'rbcodes', 'msaexp', 'prospector', 'ppxf', 'smart'];
const LARGE = ['cgm', 'studio', 'fits', 'halotools', 'pynbody-tangos', 'rockstar', 'galfit'];

export function popoutShare(kind: string): { w: number; h: number } {
  if (WIDE.includes(kind)) return { w: 0.85, h: 0.8 };
  if (LARGE.includes(kind)) return { w: 0.8, h: 0.88 };
  return { w: 0.7, h: 0.8 };
}

export function popoutKind(url: string): string {
  if (typeof url !== 'string') return 'default';
  try {
    const u = new URL(url, 'http://localhost/');
    const k = (u.searchParams.get('toolkit') ?? '').trim() || (u.searchParams.get('workspace') ?? '').trim();
    if (k) return k.toLowerCase();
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
  const a = area && typeof area === 'object' ? area : { left: 0, top: 0, width: 0, height: 0 };
  const safeArea: Area = {
    left: Number.isFinite(a.left) ? a.left : 0,
    top: Number.isFinite(a.top) ? a.top : 0,
    width: Number.isFinite(a.width) && a.width > 0 ? a.width : 0,
    height: Number.isFinite(a.height) && a.height > 0 ? a.height : 0,
  };
  const sh = popoutShare(kind);
  let w = fit(safeArea.width * sh.w, POPOUT_MIN.w, safeArea.width);
  let h = fit(safeArea.height * sh.h, POPOUT_MIN.h, safeArea.height);
  if (saved && Number.isFinite(saved.w) && saved.w > 0 && Number.isFinite(saved.h) && saved.h > 0) {
    w = fit(saved.w, POPOUT_FLOOR.w, safeArea.width);
    h = fit(saved.h, POPOUT_FLOOR.h, safeArea.height);
  }
  const width = Math.min(Math.round(w), Math.floor(safeArea.width));
  const height = Math.min(Math.round(h), Math.floor(safeArea.height));
  const o: Area =
    opener &&
    typeof opener === 'object' &&
    Number.isFinite(opener.left) &&
    Number.isFinite(opener.top) &&
    Number.isFinite(opener.width) &&
    opener.width > 0 &&
    Number.isFinite(opener.height) &&
    opener.height > 0
      ? opener
      : safeArea;
  return {
    width,
    height,
    left: Math.round(
      clamp(o.left + (o.width - width) / 2, safeArea.left, safeArea.left + safeArea.width - width),
    ),
    top: Math.round(
      clamp(o.top + (o.height - height) / 2, safeArea.top, safeArea.top + safeArea.height - height),
    ),
  };
}

function readSizes(win: Window = window): SizeMap {
  const out = Object.create(null) as SizeMap;
  try {
    const raw = JSON.parse(win.localStorage.getItem(POPOUT_SIZE_KEY) ?? '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (isForbiddenSizeKey(key) || !value || typeof value !== 'object') continue;
      const w = (value as { w?: unknown }).w;
      const h = (value as { h?: unknown }).h;
      if (typeof w === 'number' && Number.isFinite(w) && w > 0 && typeof h === 'number' && Number.isFinite(h) && h > 0) {
        out[key] = { w, h };
      }
    }
  } catch {
    // storage unavailable or corrupt JSON
  }
  return out;
}

export function popoutFeatures(kind: string, keepHandle = false): string {
  const safe = keepHandle ? '' : 'noopener,noreferrer,';
  const fallback = safe.replace(/,$/, '');
  if (typeof window === 'undefined') return fallback;
  let area: Area;
  let opener: Area | undefined;
  try {
    const s = window.screen as (Screen & { availLeft?: number; availTop?: number }) | undefined;
    if (
      !s ||
      !Number.isFinite(s.availWidth) ||
      s.availWidth <= 0 ||
      !Number.isFinite(s.availHeight) ||
      s.availHeight <= 0
    ) {
      return fallback;
    }
    area = {
      left: Number.isFinite(s.availLeft) ? (s.availLeft as number) : 0,
      top: Number.isFinite(s.availTop) ? (s.availTop as number) : 0,
      width: s.availWidth,
      height: s.availHeight,
    };
  } catch {
    return fallback;
  }
  try {
    const hasOpener =
      Number.isFinite(window.screenX) &&
      Number.isFinite(window.screenY) &&
      Number.isFinite(window.outerWidth) &&
      window.outerWidth > 0 &&
      Number.isFinite(window.outerHeight) &&
      window.outerHeight > 0;
    opener = hasOpener
      ? { left: window.screenX, top: window.screenY, width: window.outerWidth, height: window.outerHeight }
      : undefined;
  } catch {
    opener = undefined;
  }
  const sizes = readSizes(window);
  const saved = Object.prototype.hasOwnProperty.call(sizes, kind) ? sizes[kind] : undefined;
  const r = computePopoutRect(kind, area, opener, saved);
  return `${safe}popup=yes,width=${r.width},height=${r.height},left=${r.left},top=${r.top}`;
}

function isSameOriginPopout(target: URL, base: URL): boolean {
  if (base.origin !== 'null') {
    return target.origin === base.origin;
  }
  return target.protocol === base.protocol && target.host === base.host;
}

/**
 * Opens a pop-out sized by the policy. The page marks itself so it can remember its own size.
 * keepHandle drops noopener so the caller gets the Window back (it must then null `opener` itself).
 */
export function openPopoutWindow(url: string, keepHandle = false): Window | null {
  if (typeof window === 'undefined' || typeof window.open !== 'function') return null;
  if (typeof url !== 'string' || !url.trim()) return null;

  let baseUrl: URL;
  try {
    const baseHref = window.location?.href;
    if (typeof baseHref !== 'string' || !baseHref.trim()) {
      return null;
    }
    baseUrl = new URL(baseHref);
  } catch {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(url, baseUrl.toString());
  } catch {
    return null;
  }
  if (!SAFE_POPOUT_PROTOCOLS.has(parsed.protocol) || parsed.username || parsed.password) {
    return null;
  }
  if (
    baseUrl.href !== 'about:blank' &&
    (!SAFE_POPOUT_PROTOCOLS.has(baseUrl.protocol) || !isSameOriginPopout(parsed, baseUrl))
  ) {
    return null;
  }

  const kind = popoutKind(parsed.toString());
  parsed.searchParams.set(POPOUT_MEMORY_PARAM, '1');
  parsed.searchParams.set(WINDOW_GROUP_PARAM, WINDOW_GROUP);
  // Let window.open() throws propagate so workspaceRouter can distinguish a hard
  // failure from WebView2's synchronous null return on NewWindowRequested deferral.
  const win = window.open(parsed.toString(), '_blank', popoutFeatures(kind, keepHandle));
  if (!win) return null;
  if (!keepHandle) {
    try {
      win.opener = null;
    } catch {
      // ignore restricted opener setter errors
    }
  }
  return win;
}

/** In a pop-out page: store the window size per kind when the user resizes it. Returns an idempotent disposer. */
export function installPopoutSizeMemory(): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
  const win = window;
  let search = '';
  let href = '';
  try {
    search = win.location?.search ?? '';
    href = win.location?.href ?? '';
  } catch {
    return () => {};
  }
  const params = new URLSearchParams(search);
  if (params.get(POPOUT_MEMORY_PARAM) !== '1') return () => {};
  const kind = popoutKind(href);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (typeof win.removeEventListener === 'function') {
      const listeners: ReadonlyArray<readonly [string, EventListener]> = [
        ['resize', onResize],
        ['pagehide', dispose],
        ['beforeunload', dispose],
      ];
      for (const [event, handler] of listeners) {
        try {
          win.removeEventListener(event, handler);
        } catch {
          // ignore listener removal errors during teardown
        }
      }
    }
  };
  const onResize = () => {
    if (disposed) return;
    try {
      if (win.closed) {
        dispose();
        return;
      }
    } catch {
      dispose();
      return;
    }
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (disposed) return;
      try {
        if (win.closed) {
          dispose();
          return;
        }
        const w = win.outerWidth;
        const h = win.outerHeight;
        if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) return;
        if (isForbiddenSizeKey(kind)) return;
        const sizes = readSizes(win);
        sizes[kind] = { w, h };
        win.localStorage.setItem(POPOUT_SIZE_KEY, JSON.stringify(sizes));
      } catch {
        // storage or window metrics unavailable
      }
    }, 400);
  };
  win.addEventListener('resize', onResize);
  try {
    win.addEventListener('pagehide', dispose);
    win.addEventListener('beforeunload', dispose);
  } catch {
    // keep resize listener active even if unload hooks are unavailable
  }
  return dispose;
}
