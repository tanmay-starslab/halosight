import type { LayerState } from '../types';

/** Live ranges of the viewer's setStars (portals viewer3d.js); session import and setStarRender clamp to the same. */
export const STAR_MU0_RANGE = [14, 28] as const;
export const DUST_OPACITY_RANGE = [0, 2] as const;

const TOGGLE_KEYS = ['gas', 'stars', 'dust', 'dustLaw', 'virialShell', 'sightline'] as const;
type ToggleKey = (typeof TOGGLE_KEYS)[number];

const hasOwn = (obj: object, key: PropertyKey): boolean =>
  Object.prototype.hasOwnProperty.call(obj, key);

const sameValue = (a: unknown, b: unknown): boolean =>
  a === b || (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b));

const isFiniteNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

const isValidToggleValue = (layer: ToggleKey, value: unknown): boolean =>
  layer === 'dustLaw'
    ? typeof value === 'string' && value.trim().length > 0
    : typeof value === 'boolean';

export interface LayerSyncPlan {
  toggles: Array<{ type: 'cgs-toggle-layer'; layer: (typeof TOGGLE_KEYS)[number]; value: unknown }>;
  /** cgs:set-star-render fields to send, or null when none changed. */
  starRender: { mix?: number; mu0?: number; dustStrength?: number } | null;
}

/**
 * Iframe messages for the layer keys that differ from what was last sent (`prev`; null = nothing sent yet, send all).
 * Re-posting unchanged keys would overwrite what Explorer layers, the drawer or Render Studio set in the viewer since.
 */
export function layerSyncPlan(prev: LayerState | null, next: LayerState): LayerSyncPlan {
  if (!next || typeof next !== 'object') {
    return { toggles: [], starRender: null };
  }
  const safePrev = prev && typeof prev === 'object' ? prev : null;
  const changed = (k: keyof LayerState) =>
    !safePrev || !hasOwn(safePrev, k) || !sameValue(safePrev[k], next[k]);

  const toggles: LayerSyncPlan['toggles'] = [];
  for (const layer of TOGGLE_KEYS) {
    if (!hasOwn(next, layer)) continue;
    const value = next[layer];
    if (!isValidToggleValue(layer, value)) continue;
    if (changed(layer)) {
      toggles.push({ type: 'cgs-toggle-layer', layer, value });
    }
  }

  const starRender: NonNullable<LayerSyncPlan['starRender']> = {};
  if (hasOwn(next, 'starMix') && isFiniteNumber(next.starMix) && changed('starMix')) {
    starRender.mix = next.starMix;
  }
  if (hasOwn(next, 'starMu0') && isFiniteNumber(next.starMu0) && changed('starMu0')) {
    starRender.mu0 = next.starMu0;
  }
  if (hasOwn(next, 'dustOpacity') && isFiniteNumber(next.dustOpacity) && changed('dustOpacity')) {
    starRender.dustStrength = next.dustOpacity;
  }
  return { toggles, starRender: Object.keys(starRender).length ? starRender : null };
}

let fullResyncRequested = false;
/** The next layers sync posts every key: a restored session must win over whatever the viewer drifted to. */
export function requestLayerResync(): void {
  fullResyncRequested = true;
}
/** True once after requestLayerResync(); Viewport3D then plans against null (send all). */
export function takeLayerResync(): boolean {
  const r = fullResyncRequested;
  fullResyncRequested = false;
  return r;
}
