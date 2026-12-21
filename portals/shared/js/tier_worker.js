// The device-tier WebGL check (js/tier.js probe) off the main thread, on an OffscreenCanvas: on software GL creating the
// context alone held the main thread for 3 to 4 s. Posts the probe result, or {fallback: true} when this worker cannot
// make a WebGL2 context (no OffscreenCanvas WebGL2), so the page probes on the main thread instead.
import * as G from "../learn/how-a-spectrum-is-made/js/stage/glcheck.js";
import {probe} from "./tier.js?v=20261124c";

const PROBE_SIZE = 256;
const MAX_FIELD_LEN = 256;

function cleanText(val, maxLen = MAX_FIELD_LEN) {
  if (typeof val !== "string") return "";
  let out = "";
  for (let i = 0; i < val.length && out.length < maxLen; i++) {
    const code = val.charCodeAt(i);
    out += (code >= 0x20 && code !== 0x7f) ? val[i] : " ";
  }
  return out.trim();
}

function normalizeProbeResult(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  if (p.why === "no WebGL2") return null;
  if (typeof p.stills !== "boolean") return null;
  return {
    stills: p.stills,
    renderer: cleanText(p.renderer, MAX_FIELD_LEN),
    why: cleanText(p.why, MAX_FIELD_LEN),
  };
}

let r = {fallback: true};
try {
  const hasDeps =
    G &&
    typeof G === "object" &&
    G.SOFTWARE_RE &&
    typeof G.SOFTWARE_RE.test === "function" &&
    typeof G.classify === "function" &&
    typeof G.microBench === "function" &&
    typeof probe === "function";
  if (hasDeps && typeof OffscreenCanvas === "function") {
    const p = probe(G, {createElement: () => new OffscreenCanvas(PROBE_SIZE, PROBE_SIZE)});
    const clean = normalizeProbeResult(p);
    if (clean) r = clean;
  }
} catch { /* fall back to the main thread */ }

const send = typeof postMessage === "function"
  ? msg => postMessage(msg)
  : typeof self !== "undefined" && typeof self.postMessage === "function"
    ? msg => self.postMessage(msg)
    : null;
if (send) {
  try { send(r); }
  catch {
    try { send({fallback: true}); } catch { /* worker detached */ }
  }
}
