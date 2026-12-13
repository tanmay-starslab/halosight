/** Pure helpers for the 2D Maps settings column: pixels, kernel, field of view, overlays, persistence. */
import type { MapDepositionUi } from './mapRequest';

export const MAPS2D_PREFS_KEY = 'cgs.maps2d.v1';
export const MAPS2D_MIN_PIX = 16;
/** Server cap assumed until `GET /api/maps/limits` says otherwise. */
export const MAPS2D_DEFAULT_MAX_PIX = 512;
export const MAPS2D_PIX_PRESETS: readonly number[] = [128, 256, 512, 1024, 2048, 4096];
export const MAPS2D_WIDTH_MIN = 0.25;
export const MAPS2D_WIDTH_MAX = 20;
const DEPOSITIONS: readonly MapDepositionUi[] = ['fast', 'exact_cubic', 'exact_wendland'];

export interface Maps2DPrefs {
  nPix: number;
  deposition: MapDepositionUi;
  widthRvir: number;
  showSightline: boolean;
}

export const DEFAULT_MAPS2D_PREFS: Maps2DPrefs = {
  nPix: 256,
  deposition: 'fast',
  widthRvir: 2,
  showSightline: true,
};

/** Integer pixel count within `[16, maxPix]`, or null when the text is not a usable number. */
export function parseNPix(text: string, maxPix = MAPS2D_DEFAULT_MAX_PIX): number | null {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return Math.min(maxPix, Math.max(MAPS2D_MIN_PIX, Math.round(n)));
}

export function parseWidthRvir(text: string): number | null {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return Math.min(MAPS2D_WIDTH_MAX, Math.max(MAPS2D_WIDTH_MIN, n));
}

/** Validated prefs from untrusted JSON; unknown or out-of-range keys fall back to defaults. */
export function sanitizeMaps2DPrefs(raw: unknown): Maps2DPrefs {
  const d = DEFAULT_MAPS2D_PREFS;
  if (!raw || typeof raw !== 'object') return { ...d };
  const r = raw as Record<string, unknown>;
  const nPix = typeof r.nPix === 'number' && Number.isFinite(r.nPix) ? Math.round(r.nPix) : d.nPix;
  const w = typeof r.widthRvir === 'number' && Number.isFinite(r.widthRvir) ? r.widthRvir : d.widthRvir;
  return {
    nPix: Math.min(8192, Math.max(MAPS2D_MIN_PIX, nPix)),
    deposition: DEPOSITIONS.includes(r.deposition as MapDepositionUi) ? (r.deposition as MapDepositionUi) : d.deposition,
    widthRvir: Math.min(MAPS2D_WIDTH_MAX, Math.max(MAPS2D_WIDTH_MIN, w)),
    showSightline: typeof r.showSightline === 'boolean' ? r.showSightline : d.showSightline,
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

/** Server pixel cap from `GET /api/maps/limits`; older servers answer 404 and keep 512. */
export async function fetchMapsMaxPix(apiBase: string, signal?: AbortSignal): Promise<number> {
  try {
    const res = await fetch(`${apiBase}/api/maps/limits`, { signal });
    if (!res.ok) return MAPS2D_DEFAULT_MAX_PIX;
    const j = (await res.json()) as { max_pix?: unknown };
    const m = Number(j.max_pix);
    return Number.isInteger(m) && m >= MAPS2D_MIN_PIX ? m : MAPS2D_DEFAULT_MAX_PIX;
  } catch {
    return MAPS2D_DEFAULT_MAX_PIX;
  }
}

/** Note shown when the server returned a different size than asked, never silent. */
export function pixelMismatchNote(requested: number, w: number, h: number): string {
  return w === requested && h === requested ? '' : `Server returned ${w} by ${h}`;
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
