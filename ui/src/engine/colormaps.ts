// Canonical colormaps shared with portals/shared/js/colormaps.js (single source of truth).
// Pure module (no DOM).
import {
  ALIASES,
  NAMES,
  STOPS,
  VEL_NAMES,
  VEL_STOPS,
  cssGradient,
  lut as sharedLut,
} from '../../../portals/shared/js/colormaps.js';

export { ALIASES, NAMES, STOPS, VEL_NAMES, VEL_STOPS, cssGradient };

export function lut(name: string, n = 256): Uint8Array<ArrayBuffer> {
  return sharedLut(name, n) as Uint8Array<ArrayBuffer>;
}
