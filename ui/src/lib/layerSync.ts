import type { LayerState } from '../types';

/** Live ranges of the viewer's setStars (portals viewer3d.js); session import and setStarRender clamp to the same. */
export const STAR_MU0_RANGE = [14, 28] as const;
export const DUST_OPACITY_RANGE = [0, 2] as const;

const TOGGLE_KEYS =['gas', 'stars', 'dust', 'dustLaw', 'virialShell', 'sightline'] as const;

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
  const changed = (k: keyof LayerState) => !prev || prev[k] !== next[k];
  const toggles = TOGGLE_KEYS.filter(changed).map((layer) => ({ type: 'cgs-toggle-layer' as const, layer, value: next[layer] }));
  const starRender: NonNullable<LayerSyncPlan['starRender']> = {};
  if (changed('starMix')) starRender.mix = next.starMix;
  if (changed('starMu0')) starRender.mu0 = next.starMu0;
  if (changed('dustOpacity')) starRender.dustStrength = next.dustOpacity;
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
