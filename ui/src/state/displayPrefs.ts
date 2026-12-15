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

/** Settings, Rendering, Render quality. Full is the Atlas profile (default on desktop). */
export type RenderQuality = 'auto' | 'full' | 'low-power';
export const RENDER_QUALITIES: readonly RenderQuality[] = ['auto', 'full', 'low-power'];

export const PERSISTED_LAYER_KEYS = ['gas', 'stars', 'starMix', 'starMu0', 'dust', 'dustLaw', 'dustOpacity', 'virialShell', 'boundingBox'] as const;
export const PERSISTED_TRANSFER_KEYS = ['preset', 'densityGain', 'floor', 'gamma', 'shade', 'gmax', 'colormap', 'stretch'] as const;

export interface DisplayPrefs {
  layers?: Partial<LayerState>;
  transfer?: Partial<TransferState>;
  renderMode3d?: Render3dMode;
  renderQuality?: RenderQuality;
}

const COLORMAPS: readonly string[] = ['inferno', 'viridis', 'plasma', 'magma', 'cividis', 'tng_dusk', 'ice', 'coolwarm', 'grayscale'];
const PRESETS: readonly string[] = ['ramp', 'thor', 'nelson16', 'iso', 'clouds'];
const DUST_LAWS: readonly string[] = ['skirt', 'temet', 'calzetti', 'cardelli', 'pei'];
const STRETCHES: readonly string[] = ['log', 'asinh', 'linear', 'sqrt'];

function num(v: unknown, lo: number, hi: number): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : undefined;
}

function pick<T extends object>(out: T, key: keyof T, v: unknown): void {
  if (v !== undefined) (out as Record<string, unknown>)[key as string] = v;
}

/** Keep only known keys with valid values (out-of-range numbers are clamped, anything else is dropped). */
export function sanitizeDisplayPrefs(raw: unknown): DisplayPrefs {
  const out: DisplayPrefs = {};
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  // Unversioned files (written before the key was versioned) share this shape; a newer version is not ours to read.
  if (r.v !== undefined && r.v !== DISPLAY_PREFS_VERSION) return out;
  const host = r.host && typeof r.host === 'object' ? (r.host as Record<string, unknown>) : r;
  if (host.layers && typeof host.layers === 'object') {
    const l = host.layers as Record<string, unknown>;
    const o: Partial<LayerState> = {};
    for (const k of ['gas', 'stars', 'dust', 'virialShell', 'boundingBox'] as const) {
      if (typeof l[k] === 'boolean') o[k] = l[k] as boolean;
    }
    pick(o, 'starMix', num(l.starMix, 0, 1));
    pick(o, 'starMu0', num(l.starMu0, STAR_MU0_RANGE[0], STAR_MU0_RANGE[1]));
    pick(o, 'dustOpacity', num(l.dustOpacity, DUST_OPACITY_RANGE[0], DUST_OPACITY_RANGE[1]));
    if (typeof l.dustLaw === 'string' && DUST_LAWS.includes(l.dustLaw)) o.dustLaw = l.dustLaw as DustLawId;
    if (Object.keys(o).length) out.layers = o;
  }
  if (host.transfer && typeof host.transfer === 'object') {
    const t = host.transfer as Record<string, unknown>;
    const o: Partial<TransferState> = {};
    pick(o, 'densityGain', num(t.densityGain, 0.2, 4));
    pick(o, 'floor', num(t.floor, 0, 0.6));
    pick(o, 'gamma', num(t.gamma, 0.4, 2.5));
    pick(o, 'shade', num(t.shade, 0, 1));
    pick(o, 'gmax', num(t.gmax, 0.1, 2));
    if (typeof t.colormap === 'string' && COLORMAPS.includes(t.colormap)) o.colormap = t.colormap as ColormapId;
    if (typeof t.preset === 'string' && PRESETS.includes(t.preset)) o.preset = t.preset as TransferPresetId;
    if (typeof t.stretch === 'string' && STRETCHES.includes(t.stretch)) o.stretch = t.stretch as TransferState['stretch'];
    if (Object.keys(o).length) out.transfer = o;
  }
  if (host.renderMode3d === 'clipmap' || host.renderMode3d === 'voronoi' || host.renderMode3d === 'slice') {
    out.renderMode3d = host.renderMode3d;
  }
  if (RENDER_QUALITIES.includes(host.renderQuality as RenderQuality)) out.renderQuality = host.renderQuality as RenderQuality;
  return out;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // blocked storage throws on access
  }
}

export function readDisplayPrefs(): DisplayPrefs {
  try {
    const raw = storage()?.getItem(DISPLAY_PREFS_KEY);
    return raw ? sanitizeDisplayPrefs(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

/** Merge `patch` into the saved host section; the iframe's `frame` section is kept. Returns false if storage refused. */
export function writeDisplayPrefs(patch: DisplayPrefs): boolean {
  const s = storage();
  if (!s) return false;
  try {
    let prev: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(s.getItem(DISPLAY_PREFS_KEY) ?? '{}');
      if (parsed && typeof parsed === 'object' && parsed.v === DISPLAY_PREFS_VERSION) prev = parsed;
    } catch {
      // corrupt file: start over
    }
    const host = sanitizeDisplayPrefs(prev);
    const next = {
      ...prev,
      v: DISPLAY_PREFS_VERSION,
      host: {
        ...host,
        ...patch,
        layers: { ...host.layers, ...patch.layers },
        transfer: { ...host.transfer, ...patch.transfer },
      },
    };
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
  for (const k of keys) if (src[k] !== undefined) o[k] = src[k];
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
