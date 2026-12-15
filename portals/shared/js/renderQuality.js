// Render quality (Settings > Rendering): auto | full | low-power. Full is the Atlas profile: stars on, pixel ratio up to
// min(devicePixelRatio, 2), the Atlas samples per voxel, no tier gate. It is the default on desktop. Saved by the host in
// the display settings file (ui/src/state/displayPrefs.ts, key cgs.display.v1, section host).
export const RQ_KEY = "cgs.display.v1";
export const RQ_MODES = ["auto", "full", "low-power"];
/* GPU names that mean a weak GPU. Apple silicon is not here: a Mac with an "Apple GPU" renderer is a desktop (phones and
   iPads are caught by the handheld test below, not by the GPU name). tier-gate in portals/*\/index.html keeps a copy. */
export const WEAK_GPU_RE = /mali|adreno|powervr|videocore|tegra|intel.*\b(hd|uhd) graphics/i;

export function storedRenderQuality(storage) {
  try {
    const p = JSON.parse((storage ?? localStorage).getItem(RQ_KEY) ?? "null");
    const v = p?.v === 1 ? p.host?.renderQuality : null;
    return RQ_MODES.includes(v) ? v : null;
  } catch { return null; }
}

/* phone or tablet: touch-only pointer, a mobile user-agent, or iPadOS (reports a Mac with touch points). A narrow window is not enough. */
export function isHandheld({ua = "", maxTouchPoints = 0, uaMobile = false, coarse = false, anyFine = true} = {}) {
  return !!uaMobile || /Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1) || (coarse && !anyFine);
}

export function handheldNow() {
  const n = navigator, mm = q => matchMedia(q).matches;
  return isHandheld({ua: n.userAgent || "", maxTouchPoints: n.maxTouchPoints || 0, uaMobile: !!n.userAgentData?.mobile, coarse: mm("(pointer: coarse)"), anyFine: mm("(any-pointer: fine)")});
}

/* the mode in force: the saved choice, else Full on a desktop and Auto on a handheld */
export function renderQualityMode(storage) {
  return storedRenderQuality(storage) ?? (handheldNow() ? "auto" : "full");
}
