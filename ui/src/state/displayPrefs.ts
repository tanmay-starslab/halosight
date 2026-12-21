import type { ColormapId, DustLawId, LayerState, TransferPresetId, TransferState } from '../types';
import { DUST_OPACITY_RANGE, STAR_MU0_RANGE } from '../lib/layerSync';

/**
 * User display settings that must survive an object switch, a scale switch and a reload: star and gas layers,
 * the colour map and transfer parameters, and the 3D render mode. Only an explicit reset clears them.
 * The 3D iframe shares the same key (section `frame`, see portals/shared/js/displayprefs.js).
 */
export const DISPLAY_PREFS_KEY = 'cgs.display.v1';
export const DISPLAY_PREFS_VERSION = 1;

/** Fired by Settings; main.ts resets the store and the 3D view. */
export const RESET_DISPLAY_EVENT = 'cgs:reset-display';

export type Render3dMode = 'clipmap' | 'voronoi' | 'slice';

export const PERSISTED_LAYER_KEYS = ['gas', 'stars', 'starMix', 'starMu0', 'dust', 'dustLaw', 'dustOpacity', 'virialShell', 'boundingBox'] as const;
export const PERSISTED_TRANSFER_KEYS = ['preset', 'densityGain', 'floor', 'gamma', 'shade', 'gmax', 'colormap', 'stretch'] as const;

export interface DisplayPrefs {
  layers?: Partial<LayerState>;
  transfer?: Partial<TransferState>;
  renderMode3d?: Render3dMode;
}

const COLORMAPS: readonly string[] = ['inferno', 'viridis', 'plasma', 'magma', 'cividis', 'tng_dusk', 'ice', 'coolwarm', 'grayscale'];
const PRESETS: readonly string[] = ['ramp', 'thor', 'nelson16', 'iso', 'clouds'];
const DUST_LAWS: readonly string[] = ['skirt', 'temet', 'calzetti', 'cardelli', 'pei'];
const STRETCHES: readonly string[] = ['log', 'asinh', 'linear', 'sqrt'];
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_CLONE_DEPTH = 8;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return !FORBIDDEN_KEYS.has(key) && Object.prototype.hasOwnProperty.call(obj, key);
}

function getOwn(obj: Record<string, unknown>, key: string): unknown {
  return hasOwn(obj, key) ? obj[key] : undefined;
}

function stripForbiddenKeys(value: unknown, seen = new WeakSet<object>(), depth = 0): unknown {
  if (depth > MAX_CLONE_DEPTH) return undefined;
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return undefined;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => stripForbiddenKeys(item, seen, depth + 1));
    }
    const src = value as Record<string, unknown>;
    const clean: Record<string, unknown> = {};
    for (const key of Object.keys(src)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      clean[key] = stripForbiddenKeys(src[key], seen, depth + 1);
    }
    return clean;
  } finally {
    seen.delete(value);
  }
}

function num(v: unknown, lo: number, hi: number): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : undefined;
}

function pick<T extends object>(out: T, key: keyof T, v: unknown): void {
  if (v !== undefined) (out as Record<string, unknown>)[key as string] = v;
}

/** Keep only known keys with valid values (out-of-range numbers are clamped, anything else is dropped). */
export function sanitizeDisplayPrefs(raw: unknown): DisplayPrefs {
  const out: DisplayPrefs = {};
  if (!isRecord(raw)) return out;
  const r = raw;
  // Unversioned files (written before the key was versioned) share this shape; a newer version is not ours to read.
  const rawVersion = getOwn(r, 'v');
  if (rawVersion !== undefined && rawVersion !== DISPLAY_PREFS_VERSION) return out;
  let host: Record<string, unknown>;
  if (hasOwn(r, 'host')) {
    const candidate = r.host;
    if (!isRecord(candidate)) return out;
    host = candidate;
  } else {
    host = r;
  }
  const rawLayers = getOwn(host, 'layers');
  if (isRecord(rawLayers)) {
    const o: Partial<LayerState> = {};
    for (const k of ['gas', 'stars', 'dust', 'virialShell', 'boundingBox'] as const) {
      const v = getOwn(rawLayers, k);
      if (typeof v === 'boolean') o[k] = v;
    }
    pick(o, 'starMix', num(getOwn(rawLayers, 'starMix'), 0, 1));
    pick(o, 'starMu0', num(getOwn(rawLayers, 'starMu0'), STAR_MU0_RANGE[0], STAR_MU0_RANGE[1]));
    pick(o, 'dustOpacity', num(getOwn(rawLayers, 'dustOpacity'), DUST_OPACITY_RANGE[0], DUST_OPACITY_RANGE[1]));
    const dustLaw = getOwn(rawLayers, 'dustLaw');
    if (typeof dustLaw === 'string' && DUST_LAWS.includes(dustLaw)) o.dustLaw = dustLaw as DustLawId;
    if (Object.keys(o).length) out.layers = o;
  }
  const rawTransfer = getOwn(host, 'transfer');
  if (isRecord(rawTransfer)) {
    const o: Partial<TransferState> = {};
    pick(o, 'densityGain', num(getOwn(rawTransfer, 'densityGain'), 0.2, 4));
    pick(o, 'floor', num(getOwn(rawTransfer, 'floor'), 0, 0.6));
    pick(o, 'gamma', num(getOwn(rawTransfer, 'gamma'), 0.4, 2.5));
    pick(o, 'shade', num(getOwn(rawTransfer, 'shade'), 0, 1));
    pick(o, 'gmax', num(getOwn(rawTransfer, 'gmax'), 0.1, 2));
    const colormap = getOwn(rawTransfer, 'colormap');
    const preset = getOwn(rawTransfer, 'preset');
    const stretch = getOwn(rawTransfer, 'stretch');
    if (typeof colormap === 'string' && COLORMAPS.includes(colormap)) o.colormap = colormap as ColormapId;
    if (typeof preset === 'string' && PRESETS.includes(preset)) o.preset = preset as TransferPresetId;
    if (typeof stretch === 'string' && STRETCHES.includes(stretch)) o.stretch = stretch as TransferState['stretch'];
    if (Object.keys(o).length) out.transfer = o;
  }
  const renderMode3d = getOwn(host, 'renderMode3d');
  if (renderMode3d === 'clipmap' || renderMode3d === 'voronoi' || renderMode3d === 'slice') {
    out.renderMode3d = renderMode3d;
  }
  return out;
}

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const s = localStorage;
    return s && typeof s === 'object' ? s : null;
  } catch {
    return null; // blocked storage throws on access
  }
}

export function readDisplayPrefs(): DisplayPrefs {
  try {
    const raw = storage()?.getItem(DISPLAY_PREFS_KEY);
    return typeof raw === 'string' && raw.length > 0 ? sanitizeDisplayPrefs(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

/** Merge `patch` into the saved host section; the iframe's `frame` section is kept. Returns false if storage refused. */
export function writeDisplayPrefs(patch: DisplayPrefs): boolean {
  if (!isRecord(patch)) return false;
  const s = storage();
  if (!s) return false;
  try {
    let prev: Record<string, unknown> = {};
    try {
      const rawPrev = s.getItem(DISPLAY_PREFS_KEY);
      if (typeof rawPrev === 'string' && rawPrev.length > 0) {
        const parsed: unknown = JSON.parse(rawPrev);
        if (isRecord(parsed) && getOwn(parsed, 'v') === DISPLAY_PREFS_VERSION) prev = parsed;
      }
    } catch {
      // corrupt file: start over
    }
    const host = sanitizeDisplayPrefs(prev);
    const cleanPatch = sanitizeDisplayPrefs(patch);
    const nextLayers =
      host.layers || cleanPatch.layers ? { ...host.layers, ...cleanPatch.layers } : undefined;
    const nextTransfer =
      host.transfer || cleanPatch.transfer ? { ...host.transfer, ...cleanPatch.transfer } : undefined;
    const nextRenderMode = cleanPatch.renderMode3d ?? host.renderMode3d;
    const nextHost: DisplayPrefs = {};
    if (nextLayers && Object.keys(nextLayers).length) nextHost.layers = nextLayers;
    if (nextTransfer && Object.keys(nextTransfer).length) nextHost.transfer = nextTransfer;
    if (nextRenderMode !== undefined) nextHost.renderMode3d = nextRenderMode;
    const next: Record<string, unknown> = {};
    for (const key of Object.keys(prev)) {
      if (FORBIDDEN_KEYS.has(key) || key === 'v' || key === 'host') continue;
      next[key] = stripForbiddenKeys(prev[key]);
    }
    next.v = DISPLAY_PREFS_VERSION;
    next.host = nextHost;
    s.setItem(DISPLAY_PREFS_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

export function resetDisplayPrefs(): void {
  try {
    storage()?.removeItem(DISPLAY_PREFS_KEY);
  } catch {
    // blocked storage: nothing was saved
  }
}

interface PrefStore {
  get(): { layers: LayerState; transfer: TransferState };
  updateLayers(p: Partial<LayerState>): void;
  updateTransfer(p: Partial<TransferState>): void;
  subscribe(fn: (state: { layers: LayerState; transfer: TransferState }, changed: Set<string>) => void): () => void;
}

function slice<T extends object>(src: T, keys: readonly (keyof T)[]): Partial<T> {
  const o: Partial<T> = {};
  const rec = src as Record<string, unknown>;
  for (const k of keys) {
    if (hasOwn(rec, String(k)) && src[k] !== undefined) o[k] = src[k];
  }
  return o;
}

/**
 * Load the saved layers and transfer into `store`, then save every later change.
 * Returns `reset()` (back to the defaults seen at bind time, saved file cleared) and `dispose()`.
 */
export function bindDisplayPrefs(store: PrefStore): { reset: () => void; dispose: () => void } {
  const d0 = store.get();
  const defaults = { layers: slice(d0.layers, PERSISTED_LAYER_KEYS), transfer: slice(d0.transfer, PERSISTED_TRANSFER_KEYS) };
  let applying = false;
  const apply = (p: DisplayPrefs) => {
    applying = true;
    try {
      if (p.layers) store.updateLayers(p.layers);
      if (p.transfer) store.updateTransfer(p.transfer);
    } finally {
      applying = false;
    }
  };
  apply(readDisplayPrefs());
  const unsub = store.subscribe((st, changed) => {
    if (applying || (!changed.has('layers') && !changed.has('transfer'))) return;
    writeDisplayPrefs({ layers: slice(st.layers, PERSISTED_LAYER_KEYS), transfer: slice(st.transfer, PERSISTED_TRANSFER_KEYS) });
  });
  return {
    reset: () => {
      resetDisplayPrefs();
      apply(defaults);
    },
    dispose: unsub,
  };
}
