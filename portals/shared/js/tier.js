// Device tier (perf R5). The page head (_template.html #tier-gate) sets html[data-tier] = low | mid | high from cheap
// signals before first paint; tierReady() refines it once per session, after first paint and when idle, with the
// explainer's WebGL check (learn/.../js/stage/glcheck.js: software-GL renderer regex, failIfMajorPerformanceCaveat, a
// micro-benchmark). Unlike its probeGL(), the benchmark runs only on a hardware renderer without a caveat: on software GL
// its shader alone takes seconds (31 s measured on a loaded node), and the renderer string already says "stills".
// The check runs in a worker on an OffscreenCanvas where it can (js/tier_worker.js). It is skipped when the tier is
// forced (?tier=), already low, already probed this session, or the page has no gate.
const SAFE_TIERS = new Set(["low", "mid", "high"]);
const readDocTier = (doc = globalThis.document) => {
  try {
    const v = doc?.documentElement?.dataset?.tier;
    return typeof v === "string" && SAFE_TIERS.has(v) ? v : null;
  } catch {
    return null;
  }
};
export const tier = () => readDocTier();
export function probe(mods = {}, doc = globalThis.document) {
  const {SOFTWARE_RE, classify, microBench} = mods && typeof mods === "object" ? mods : {};
  if (!doc || typeof doc.createElement !== "function") return {stills: true, renderer: "", why: "no WebGL2"};
  const mk = () => { const c = doc.createElement("canvas"); c.width = c.height = 256; return c; };
  const tryCtx = opts => { try { return mk()?.getContext?.("webgl2", opts) || null; } catch { return null; } };
  let gl = tryCtx({failIfMajorPerformanceCaveat: true, antialias: false}), caveat = false;
  if (!gl) { gl = tryCtx({antialias: false}); caveat = !!gl; }
  if (!gl) return {stills: true, renderer: "", why: "no WebGL2"};
  let renderer = "", benchMs = NaN;
  try {
    let dbg = null;
    try { dbg = gl.getExtension?.("WEBGL_debug_renderer_info") || null; } catch { dbg = null; }
    try {
      const param = dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      renderer = String(gl.getParameter?.(param) || "");
    } catch { renderer = ""; }
    const isSoftware = typeof SOFTWARE_RE?.test === "function" && SOFTWARE_RE.test(renderer);
    if (!isSoftware && !caveat && typeof microBench === "function") {
      try {
        const ms = Number(microBench(gl));
        benchMs = Number.isFinite(ms) && ms >= 0 ? ms : NaN;
      } catch { benchMs = NaN; }
    }
  } finally {
    try { gl.getExtension?.("WEBGL_lose_context")?.loseContext?.(); } catch { /* context already lost */ }
  }
  if (typeof classify !== "function") return {stills: true, renderer, why: "no classifier"};
  let c;
  try { c = classify({webgl2: true, renderer, caveat, benchMs}); }
  catch { return {stills: true, renderer, why: "classifier error"}; }
  return {stills: !c || c.tier === "stills", renderer, why: String(c?.reason || "")};
}
/* in a module worker (js/tier_worker.js) when it can make a WebGL2 context, else here; a GPU that cannot even answer the
   check within 10 s is taken as stills */
function probeOff() {
  if (typeof Worker !== "function") return Promise.resolve({fallback: true});
  return new Promise(res => {
    let w = null, t = null, settled = false;
    const done = v => {
      if (settled) return;
      settled = true;
      if (t != null) clearTimeout(t);
      if (w) {
        w.onmessage = null; w.onerror = null; w.onmessageerror = null;
        try { w.terminate(); } catch { /* gone */ }
        w = null;
      }
      res(v && typeof v === "object" ? v : {fallback: true});
    };
    try { w = new Worker(new URL("./tier_worker.js", import.meta.url), {type: "module"}); } catch { done({fallback: true}); return; }
    t = setTimeout(() => done({stills: true, renderer: "", why: "WebGL check over 10 s"}), 10000);
    w.onmessage = e => done(e && typeof e.data === "object" && e.data ? e.data : {fallback: true});
    w.onerror = () => done({fallback: true});
    w.onmessageerror = () => done({fallback: true});
  });
}
let P = null;
export function tierReady() {
  const win = globalThis.window;
  const T = win?.tngTier;
  if (!T || T.forced || T.gl || tier() === "low") return Promise.resolve(tier());
  const raf = f => (typeof win.requestAnimationFrame === "function" ? win.requestAnimationFrame(f) : setTimeout(f, 0));
  const idle = f => (typeof win.requestIdleCallback === "function" ? win.requestIdleCallback(f, {timeout: 3000}) : setTimeout(f, 200));
  return P ||= new Promise(r => raf(() => idle(r))).then(probeOff)
    .then(async r => {
      let res = r;
      if (!res || typeof res !== "object" || res.fallback || typeof res.stills !== "boolean") {
        res = probe(await import("../learn/how-a-spectrum-is-made/js/stage/glcheck.js"));
      }
      return typeof T.probed === "function" ? T.probed(res) : tier();
    })
    .catch(() => tier());
}
