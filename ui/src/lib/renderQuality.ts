import { readDisplayPrefs, writeDisplayPrefs, type RenderQuality } from '../state/displayPrefs';

export type { RenderQuality };
/** Fired after the user picks a Render quality; Viewport3D re-classifies the device and tells the 3D view. */
export const RENDER_QUALITY_EVENT = 'cgs:render-quality';

/** Phone or tablet: a mobile user agent, iPadOS (reports a Mac with touch points) or a touch-only pointer. A narrow window is not enough. */
export function isHandheldClient(
  nav: { userAgent?: string; maxTouchPoints?: number; userAgentData?: { mobile?: boolean } } = typeof navigator === 'undefined' ? {} : navigator,
  coarseOnly = false,
): boolean {
  const ua = nav.userAgent ?? '';
  return (
    Boolean(nav.userAgentData?.mobile) ||
    /Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(ua) ||
    (/Macintosh/.test(ua) && (nav.maxTouchPoints ?? 0) > 1) ||
    coarseOnly
  );
}

function coarseOnly(): boolean {
  try {
    return matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
  } catch {
    return false;
  }
}

/** The saved choice, else Full on a desktop and Auto on a handheld. */
export function getRenderQuality(): RenderQuality {
  return readDisplayPrefs().renderQuality ?? (isHandheldClient(undefined, coarseOnly()) ? 'auto' : 'full');
}

export function setRenderQuality(q: RenderQuality): void {
  writeDisplayPrefs({ renderQuality: q });
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(RENDER_QUALITY_EVENT, { detail: q }));
}
