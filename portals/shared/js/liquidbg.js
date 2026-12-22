// Liquid metal shader adapted from the owner-supplied LiquidMetalShader component (React/Tailwind/TS original; this is
// a plain-JS, WebGL1 port of its fragment shader). A full-screen quad draws a domain-warped fbm field (hash21 value
// noise, 4 octaves, rotation mat2(0.80,-0.60,0.60,0.80), lacunarity 2.03, two warp passes with a slow drift) and maps
// it black -> base -> metal -> highlight, with a soft reflection band, film grain and a vignette; the pointer pushes the
// field locally (eased). Here the colours are the page theme's (re-coloured live), the contrast is kept low, and a
// "calm" rectangle (the spectra panel) lowers it further so text and spectra stay legible.
//
// GPU budget (the 3D ray-marcher shares the GPU; tablets have lost the WebGL context):
//   - its own small WebGL1 context, created lazily after first paint (idle callback), never before the page is drawn;
//   - drawn at 0.5x CSS pixels (pixel ratio ignored) and upscaled by CSS; at most ~30 frames per second;
//   - paused while the browser tab is hidden, while the canvas is off screen (IntersectionObserver), when the page's
//     showWhen()/pauseWhen() say so (the explorer shows it on the 3D tab, and on Spectra only with SPECTRA_BG), and on
//     request (handle.pause / handle.destroy);
//   - one static frame under prefers-reduced-motion, html.reduced, or the constrained GPU profile (viewer3d.js
//     isMobile(): any device tier below high (js/tier.js), ?gpu=lite); on the low tier no context at all (the CSS gradient);
//   - one static frame when the page's own frames slow down (median rAF interval > 20 ms) or opts.heavy() (the explorer:
//     viewer3d's calibration put the 3D view on its fast path, i.e. its exact moving frame took > 33 ms);
//   - on webglcontextlost the canvas is removed and a static CSS gradient (class lmbg-fallback) takes its place;
//   - ?bg=off creates nothing.
// Debug: window.__liquidBg[name].state() -> {mode, running, paused, fps, frames, theme, w, h, scale}.

import {tier, tierReady} from "./tier.js?v=20261124c";

const MAX_FPS = 30, SCALE = 0.5, SPEED = 0.72, STATIC_T = 23.0, SLOW_MS = 20;

/* Theme palettes (linear-ish sRGB 0..1). low = the "black" end, flat = the colour the contrast is pulled towards (the page
   background), amt = how much of the shaded field survives (1 = the original look), calm = amt inside the calm rect. */
const hex = h => {
  if (typeof h !== "string") return [0, 0, 0];
  const s = h.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16) / 255);
  if (/^#[0-9a-fA-F]{3}$/.test(s)) return [1, 2, 3].map(i => parseInt(s[i] + s[i], 16) / 255);
  return [0, 0, 0];
};
export const hexRGB = hex;
export const PALETTES = {
  dark: {low: hex("#07080b"), base: hex("#0a0b0e"), metal: hex("#2a2f3a"), high: hex("#aab1bf"), flat: hex("#07090f"),
    amt: 0.62, calm: 0.32, band: 0.05, grain: 0.010, vig: 0.75},
  light: {low: hex("#dde1ea"), base: hex("#e7eaf1"), metal: hex("#cfd5e1"), high: hex("#fbfcff"), flat: hex("#eceff5"),
    amt: 0.75, calm: 0.40, band: 0.06, grain: 0.008, vig: 0.45},
};

const VERT = `attribute vec2 aPos; void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }`;
const FRAG = `precision mediump float;
uniform vec2 uRes; uniform float uTime; uniform vec2 uMouse; uniform float uPush;
uniform vec3 uLow, uBase, uMetal, uHigh, uFlat;
uniform float uAmt, uCalmAmt, uBand, uGrain, uVig;
uniform vec4 uCalm;            // calm rect in canvas px (x0, y0, x1, y1), y up; zero size = none
const float SCALE = 0.92, DIST = 0.6;
const mat2 ROT = mat2(0.80, -0.60, 0.60, 0.80);
float hash21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y); }
float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++){ v += a * noise(p); p = ROT * p * 2.03; a *= 0.5; } return v; }
void main(){
  float m = min(uRes.x, uRes.y);
  vec2 uv = gl_FragCoord.xy / uRes, p = (gl_FragCoord.xy - 0.5 * uRes) / m;
  vec2 d = p - (uMouse - 0.5 * uRes) / m; float fall = exp(-dot(d, d) * 7.0);
  p += d * fall * uPush * 0.35;
  float t = uTime; vec2 drift = vec2(t * 0.045, -t * 0.032);
  vec2 q = p * SCALE * 3.2;
  vec2 w1 = vec2(fbm(q + drift), fbm(q + vec2(5.2, 1.3) - drift));
  vec2 w2 = vec2(fbm(q + DIST * 4.0 * w1 + vec2(1.7, 9.2) + drift * 1.3), fbm(q + DIST * 4.0 * w1 + vec2(8.3, 2.8) - drift * 0.7));
  float f = fbm(q + DIST * 4.0 * w2);
  vec3 col = mix(uLow, uBase, smoothstep(0.18, 0.42, f));
  col = mix(col, uMetal, smoothstep(0.38, 0.64, f) * 0.88);
  col = mix(col, uHigh, smoothstep(0.60, 0.82, f) * 0.94);
  float bd = (f - 0.51) / 0.03;
  float band = exp(-bd * bd);
  col += (uHigh - col) * band * uBand;
  col += (hash21(gl_FragCoord.xy + fract(t * 7.13) * 91.0) - 0.5) * uGrain;
  float vig = 1.0 - smoothstep(0.25, 1.15, length((uv - 0.5) * vec2(uRes.x / m, uRes.y / m) * 0.9));
  col = mix(uFlat, col, mix(1.0 - uVig, 1.0, vig));
  vec2 c0 = gl_FragCoord.xy - uCalm.xy, c1 = uCalm.zw - gl_FragCoord.xy;
  float feather = 0.06 * m, inside = smoothstep(0.0, feather, min(min(c0.x, c0.y), min(c1.x, c1.y)));
  if (uCalm.z <= uCalm.x) inside = 0.0;
  col = mix(uFlat, col, mix(uAmt, uCalmAmt, inside));
  gl_FragColor = vec4(col, 1.0);
}`;

const mqMatches = query => {
  try { return typeof matchMedia === "function" && !!matchMedia(query)?.matches; } catch { return false; }
};
const nowMs = () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());
const isVec3 = v => Array.isArray(v) && v.length === 3 && v.every(n => typeof n === "number" && Number.isFinite(n));

const getLoc = () => {
  try { return (typeof window !== "undefined" && window.location) || (typeof location !== "undefined" ? location : null); } catch { return null; }
};

/* the constrained GPU profile; keep in sync with viewer3d.js isMobile() (not imported: that module pulls in the 3D stack).
   With the page's device tier (html[data-tier], js/tier.js) it is every tier below high; without it the old signals */
export function gpuLite() {
  try { const loc = getLoc(); const q = loc ? new URLSearchParams(loc.search).get("gpu") : null; if (q === "full") return false; if (q === "lite") return true; } catch { /* no URL */ }
  const t = tier(); if (t) return t !== "high";
  try {
    const lost = typeof window !== "undefined" && window.tngLost;
    const raw = typeof sessionStorage !== "undefined" ? sessionStorage.getItem("tng50.gpuLite") : null;
    if (lost || raw === "1" || (raw != null && raw !== "" && Date.now() - Number(raw) < 9e5)) return true;
  } catch { /* private mode */ }
  if (mqMatches("(max-width: 720px)")) return true;
  if (mqMatches("(pointer: coarse)") && !mqMatches("(any-pointer: fine)")) return true;
  const nav = typeof navigator !== "undefined" ? navigator : null;
  if (!nav) return false;
  if (nav.userAgentData?.mobile) return true;
  if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(nav.userAgent || "")) return true;
  if (/Macintosh/.test(nav.userAgent || "") && (nav.maxTouchPoints || 0) > 1) return true;
  if ((nav.deviceMemory ?? 8) <= 4) return true;
  return false;
}
export const bgOff = () => { try { const loc = getLoc(); return !!loc && new URLSearchParams(loc.search).get("bg") === "off"; } catch { return false; } };
const prefersReduced = () => mqMatches("(prefers-reduced-motion: reduce)") || !!(typeof document !== "undefined" && document.documentElement?.classList?.contains("reduced"));
const pageTheme = () => {
  const t = typeof document !== "undefined" ? document.documentElement?.dataset?.theme : null;
  return t === "light" || t === "dark" ? t : (mqMatches("(prefers-color-scheme: dark)") ? "dark" : "light");
};

/**
 * Mount the background. opts: {host (element the canvas goes into; default document.body, fixed full screen behind the
 * page), name ("explorer"), theme ("auto" follows the page, or "dark"/"light"), calm (() => Element|null: the region to
 * keep calm), showWhen (() => bool: false hides and stops it), pauseWhen (() => bool: true keeps the frame but stops),
 * both re-checked on every frame, on body[data-tab] and html class/data-theme changes and on kick(); observe (elements
 * whose resizes re-place the calm rect), heavy (() => bool: true holds a static frame), palette (fields overriding the theme's PALETTES entry), before (a child of host to insert the canvas before), className}. Returns a handle
 * {pause(reason), resume(reason), destroy(), state()} or null when switched off.
 */
export function initLiquidBg(opts = {}) {
  const cfg = opts && typeof opts === "object" ? opts : {};
  if (bgOff() || typeof document === "undefined" || typeof document.createElement !== "function") return null;
  const host = cfg.host || document.body;
  if (!host) return null;
  const name = cfg.name || "explorer", fixed = !cfg.host;
  let lite = gpuLite();   // re-read once the device tier is final (start)
  const cv = document.createElement("canvas");
  cv.className = "lmbg" + (cfg.className ? " " + cfg.className : ""); cv.setAttribute("aria-hidden", "true"); cv.dataset.testid = "liquid-bg";
  if (fixed) Object.assign(cv.style, {position: "fixed", inset: "0", width: "100%", height: "100%", zIndex: "-1"});
  else Object.assign(cv.style, {position: "absolute", inset: "0", width: "100%", height: "100%"});
  Object.assign(cv.style, {pointerEvents: "none", display: "block", opacity: "0", transition: prefersReduced() ? "none" : "opacity .9s ease"});
  const S = {mode: "init", running: false, visible: true, slow: false, slowMs: 0, paused: new Set(), fps: 0, frames: 0, theme: null, w: 0, h: 0, scale: SCALE, lite, lost: false, destroyed: false};
  let gl = null, prog = null, buf = null, U = {}, raf = 0, last = 0, lastRaf = 0, t = 0, fpsT = 0, fpsN = 0;
  const mouse = {x: 0, y: 0, tx: 0, ty: 0, push: 0, tpush: 0};
  const snapshot = () => ({...S, paused: Array.from(S.paused)});
  const win = typeof window !== "undefined" ? window : null;
  const reg = win ? (win.__liquidBg = win.__liquidBg || {}) : null;
  if (reg) reg[name] = {state: snapshot, handle: null};

  /* listeners (all removed by destroy or fallback) */
  const offs = [];
  const cleanupListeners = () => { while (offs.length) offs.pop()(); };
  const cancelRaf = () => { if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf); raf = 0; };

  function fallback() {
    S.mode = "fallback"; S.running = false; S.fps = 0; cancelRaf(); cleanupListeners();
    (fixed ? document.documentElement : host)?.classList?.add("lmbg-fallback");
    cv.remove();
  }

  function releaseGl() {
    if (!gl) return;
    try {
      if (!gl.isContextLost?.()) {
        if (buf) gl.deleteBuffer?.(buf);
        if (prog) gl.deleteProgram?.(prog);
      }
    } catch { /* already gone */ }
    buf = null; prog = null; U = {};
  }

  function setup() {
    try { gl = cv.getContext("webgl", {alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: "low-power"}); } catch { gl = null; }
    if (!gl) { fallback(); return false; }
    let vs = null, fs = null;
    const sh = (type, src) => {
      const s = gl.createShader(type);
      if (!s) throw new Error("shader allocation failed");
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const msg = gl.getShaderInfoLog(s) || "shader compile failed";
        gl.deleteShader?.(s);
        throw new Error(msg);
      }
      return s;
    };
    try {
      prog = gl.createProgram();
      if (!prog) throw new Error("program allocation failed");
      vs = sh(gl.VERTEX_SHADER, VERT);
      fs = sh(gl.FRAGMENT_SHADER, FRAG);
      gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || "program link failed");
      gl.deleteShader?.(vs); gl.deleteShader?.(fs); vs = fs = null;
    } catch (x) {
      if (vs) try { gl.deleteShader?.(vs); } catch { /* ignore */ }
      if (fs) try { gl.deleteShader?.(fs); } catch { /* ignore */ }
      if (prog) try { gl.deleteProgram?.(prog); } catch { /* ignore */ }
      prog = null;
      if (!gl.isContextLost?.()) console.warn("liquid background disabled:", x?.message || x);
      gl = null;
      fallback(); return false;
    }
    gl.useProgram(prog);
    buf = gl.createBuffer();
    if (!buf) { releaseGl(); gl = null; fallback(); return false; }
    gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(prog, "aPos");
    if (a < 0) { releaseGl(); gl = null; fallback(); return false; }
    gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    for (const k of ["uRes", "uTime", "uMouse", "uPush", "uLow", "uBase", "uMetal", "uHigh", "uFlat", "uAmt", "uCalmAmt", "uBand", "uGrain", "uVig", "uCalm"]) U[k] = gl.getUniformLocation(prog, k);
    S.theme = null; applyTheme(); size();
    return true;
  }
  function resolvePalette(th) {
    const base = PALETTES[th] || PALETTES.dark;
    const ov = cfg.palette && typeof cfg.palette === "object" ? cfg.palette : {};
    return {
      low: isVec3(ov.low) ? ov.low : base.low,
      base: isVec3(ov.base) ? ov.base : base.base,
      metal: isVec3(ov.metal) ? ov.metal : base.metal,
      high: isVec3(ov.high) ? ov.high : base.high,
      flat: isVec3(ov.flat) ? ov.flat : base.flat,
      amt: typeof ov.amt === "number" && Number.isFinite(ov.amt) ? ov.amt : base.amt,
      calm: typeof ov.calm === "number" && Number.isFinite(ov.calm) ? ov.calm : base.calm,
      band: typeof ov.band === "number" && Number.isFinite(ov.band) ? ov.band : base.band,
      grain: typeof ov.grain === "number" && Number.isFinite(ov.grain) ? ov.grain : base.grain,
      vig: typeof ov.vig === "number" && Number.isFinite(ov.vig) ? ov.vig : base.vig,
    };
  }
  function applyTheme() { const th = cfg.theme && cfg.theme !== "auto" ? cfg.theme : pageTheme(); if (th === S.theme && S.mode !== "init") return; S.theme = th;
    if (!gl || gl.isContextLost?.()) return; const P = resolvePalette(th);
    if (U.uLow != null) gl.uniform3fv(U.uLow, P.low); if (U.uBase != null) gl.uniform3fv(U.uBase, P.base);
    if (U.uMetal != null) gl.uniform3fv(U.uMetal, P.metal); if (U.uHigh != null) gl.uniform3fv(U.uHigh, P.high);
    if (U.uFlat != null) gl.uniform3fv(U.uFlat, P.flat);
    if (U.uAmt != null) gl.uniform1f(U.uAmt, P.amt); if (U.uCalmAmt != null) gl.uniform1f(U.uCalmAmt, P.calm);
    if (U.uBand != null) gl.uniform1f(U.uBand, P.band); if (U.uGrain != null) gl.uniform1f(U.uGrain, P.grain);
    if (U.uVig != null) gl.uniform1f(U.uVig, P.vig); }
  let rect = null;
  function size() {
    const r = typeof cv.getBoundingClientRect === "function" ? cv.getBoundingClientRect() : null;
    rect = r;
    const rw = r && Number.isFinite(r.width) ? r.width : 0, rh = r && Number.isFinite(r.height) ? r.height : 0;
    const w = Math.max(1, Math.round(rw * SCALE)), h = Math.max(1, Math.round(rh * SCALE));
    if (w !== cv.width || h !== cv.height) { cv.width = w; cv.height = h; }
    S.w = w; S.h = h;
    if (gl && !gl.isContextLost?.()) { gl.viewport(0, 0, w, h); if (U.uRes != null) gl.uniform2f(U.uRes, w, h); calm(); }
  }
  function calm() {
    if (!gl || gl.isContextLost?.() || U.uCalm == null) return;
    const el = typeof cfg.calm === "function" ? cfg.calm() : null;
    const cr = (rect = typeof cv.getBoundingClientRect === "function" ? cv.getBoundingClientRect() : null);
    if (!cr || !el || typeof el.getClientRects !== "function" || !el.getClientRects().length || typeof el.getBoundingClientRect !== "function") {
      gl.uniform4f(U.uCalm, 0, 0, 0, 0); return;
    }
    const r = el.getBoundingClientRect(), k = SCALE;
    if (!r || !Number.isFinite(r.left) || !Number.isFinite(r.right) || !Number.isFinite(r.top) || !Number.isFinite(r.bottom)) {
      gl.uniform4f(U.uCalm, 0, 0, 0, 0); return;
    }
    gl.uniform4f(U.uCalm, (r.left - cr.left) * k, (cr.bottom - r.bottom) * k, (r.right - cr.left) * k, (cr.bottom - r.top) * k);
  }
  function draw() { if (!gl || gl.isContextLost?.()) return;
    mouse.x += (mouse.tx - mouse.x) * 0.08; mouse.y += (mouse.ty - mouse.y) * 0.08; mouse.push += (mouse.tpush - mouse.push) * 0.06; mouse.tpush *= 0.96;
    if (U.uTime != null) gl.uniform1f(U.uTime, t); if (U.uMouse != null) gl.uniform2f(U.uMouse, mouse.x, mouse.y); if (U.uPush != null) gl.uniform1f(U.uPush, mouse.push);
    gl.drawArrays(gl.TRIANGLES, 0, 3); S.frames++; if (cv.style.opacity !== "1") cv.style.opacity = "1"; }
  /* frame budget: if the page's own frames slow down (median rAF interval over the last 40 frames > SLOW_MS: the 3D
     ray-marcher or anything else is busy) or the host reports a heavy view (opts.heavy(): the explorer passes the 3D
     view's measured frame time), the background drops to a static frame, so it never competes. Re-armed on a tab change. */
  const IDLE_MS = Math.max(2000, Number(cfg.idleMs) || 12000);
  const ivBuf = new Float64Array(40), ivSort = new Float64Array(40);
  let ivCount = 0, lastActivity = nowMs();
  const animated = () => !lite && !prefersReduced() && !S.slow && !(typeof cfg.heavy === "function" && cfg.heavy()) && typeof requestAnimationFrame === "function";
  const shown = () => typeof cfg.showWhen !== "function" || !!cfg.showWhen();
  const shouldPause = () => { if (document.hidden) S.paused.add("hidden"); else S.paused.delete("hidden");
    if ((typeof cfg.pauseWhen === "function" && cfg.pauseWhen()) || !shown()) S.paused.add("host"); else S.paused.delete("host");
    return S.paused.size > 0; };
  function vis() { const on = shown(); S.visible = on; cv.style.visibility = on ? "visible" : "hidden"; if (on) calm(); return on; }
  function markActive() {
    lastActivity = nowMs();
    if (S.paused.has("idle")) { S.paused.delete("idle"); kick(); }
  }
  function loop(now) { raf = 0; if (S.destroyed || S.mode !== "anim") return;
    if (now - lastActivity >= IDLE_MS) { S.paused.add("idle"); S.running = false; S.fps = 0; return; }
    if (shouldPause()) { S.running = false; S.fps = 0; return; }
    if (lastRaf && Number.isFinite(now)) {
      ivBuf[ivCount++] = now - lastRaf;
      if (ivCount === 40) {
        ivSort.set(ivBuf); ivSort.sort();
        const med = ivSort[20];
        ivCount = 0;
        if (med > SLOW_MS) { S.slow = true; S.slowMs = Math.round(med); }
      }
    }
    if (Number.isFinite(now)) lastRaf = now;
    if (!animated()) { kick(); return; }
    raf = requestAnimationFrame(loop);
    if (now - last < 1000 / MAX_FPS - 1.5) return;
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 0; last = now; t += dt * SPEED;
    draw(); fpsN++; if (now - fpsT >= 1000) { S.fps = Math.round(fpsN * 1000 / (now - fpsT)); fpsN = 0; fpsT = now; } }
  function kick() { if (S.destroyed || S.lost || !gl) return;
    cv.style.transition = prefersReduced() ? "none" : "opacity .9s ease";
    if (!vis()) { cancelRaf(); S.running = false; S.fps = 0; shouldPause(); return; }
    const want = animated() ? "anim" : "static";
    if (want === "static") { cancelRaf(); S.mode = "static"; S.running = false; S.fps = 0; t = STATIC_T; mouse.push = mouse.tpush = 0; draw(); return; }
    if (S.mode === "static") t = Math.max(t, STATIC_T);
    S.mode = "anim"; if (shouldPause()) { cancelRaf(); S.running = false; S.fps = 0; return; }
    if (!raf) { last = 0; lastRaf = 0; ivCount = 0; fpsT = nowMs(); fpsN = 0; S.running = true; raf = requestAnimationFrame(loop); } }
  const redraw = () => { if (S.destroyed || S.lost || !gl || !S.visible) return; if (S.mode === "static") draw(); else kick(); };

  const on = (tgt, ev, f, o) => { if (!tgt || typeof tgt.addEventListener !== "function") return; tgt.addEventListener(ev, f, o); offs.push(() => { if (typeof tgt.removeEventListener === "function") tgt.removeEventListener(ev, f, o); }); };
  const onMQ = (query, f) => {
    if (typeof matchMedia !== "function") return;
    let mql = null;
    try { mql = matchMedia(query); } catch { return; }
    if (!mql) return;
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", f);
      offs.push(() => { if (typeof mql.removeEventListener === "function") mql.removeEventListener("change", f); });
    } else if (typeof mql.addListener === "function") {
      mql.addListener(f);
      offs.push(() => { if (typeof mql.removeListener === "function") mql.removeListener(f); });
    }
  };
  const mo = (tgt, f, o) => { if (!tgt || typeof MutationObserver !== "function") return; const m = new MutationObserver(f); m.observe(tgt, o); offs.push(() => m.disconnect()); };
  function listen() {
    on(document, "visibilitychange", () => { if (!document.hidden) { lastActivity = nowMs(); S.paused.delete("idle"); } kick(); });
    on(cv, "webglcontextlost", e => { if (e && typeof e.preventDefault === "function") e.preventDefault(); S.lost = true; fallback(); });
    if (win) {
      on(win, "scroll", () => { rect = null; markActive(); }, {passive: true});
      on(win, "pointerdown", markActive, {passive: true});
      on(win, "keydown", markActive, {passive: true});
      on(win, "wheel", markActive, {passive: true});
      on(win, "pointermove", e => { markActive(); if (S.mode !== "anim" || !e || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return; const r = rect || (rect = typeof cv.getBoundingClientRect === "function" ? cv.getBoundingClientRect() : null);
        if (!r) return;
        mouse.tx = (e.clientX - r.left) * SCALE; mouse.ty = (r.bottom - e.clientY) * SCALE; mouse.tpush = 1; if (!mouse.seen) { mouse.x = mouse.tx; mouse.y = mouse.ty; mouse.seen = true; } }, {passive: true});
    }
    onMQ("(prefers-reduced-motion: reduce)", kick);
    onMQ("(prefers-color-scheme: dark)", () => { applyTheme(); redraw(); });
    mo(document.documentElement, () => { applyTheme(); kick(); redraw(); }, {attributes: true, attributeFilter: ["data-theme", "class"]});
    mo(document.body, () => { S.slow = false; markActive(); kick(); }, {attributes: true, attributeFilter: ["data-tab"]});
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(() => { if (S.destroyed) return; size(); redraw(); });
      ro.observe(cv);
      const c = typeof cfg.calm === "function" ? cfg.calm() : null;
      if (c && typeof c === "object") ro.observe(c);
      if (Array.isArray(cfg.observe)) { for (const el of cfg.observe) { if (el && typeof el === "object") ro.observe(el); } }
      offs.push(() => ro.disconnect());
    } else if (win) {
      on(win, "resize", () => { size(); redraw(); });
    }
    if (typeof IntersectionObserver === "function") {
      const io = new IntersectionObserver(es => {
        if (S.destroyed) return;
        for (const e of es || []) { if (!e) continue; if (e.isIntersecting) S.paused.delete("offscreen"); else S.paused.add("offscreen"); }
        kick();
      });
      io.observe(cv); offs.push(() => io.disconnect());
    }
  }
  /* "hidden" and "host" are recomputed on every check; "offscreen" (the observer) and pause() reasons persist */
  const H = {
    pause(reason = "api") { if (S.destroyed) return; S.paused.add(reason); cancelRaf(); S.running = false; S.fps = 0; },
    resume(reason = "api") { if (S.destroyed) return; S.paused.delete(reason); kick(); },
    destroy() {
      if (S.destroyed) return;
      S.destroyed = true; S.running = false; S.fps = 0; S.mode = "off";
      cancelRaf(); cleanupListeners();
      releaseGl();
      try { if (gl) gl.getExtension?.("WEBGL_lose_context")?.loseContext?.(); } catch { /* already gone */ }
      gl = null;
      cv.remove();
      if (reg && reg[name]?.handle === H) delete reg[name];
    },
    state: snapshot,
    kick: () => kick(),
    canvas: cv,
  };
  if (reg) reg[name].handle = H;

  /* create lazily, after first paint, when the browser is idle */
  /* not shown yet (the explorer's Spectra tab with SPECTRA_BG off): no context at all until it is wanted */
  const start = () => { if (S.destroyed) return;
    if (tier() === "low") { fallback(); return; }   // perf R5: the low tier keeps the static CSS gradient, no WebGL context
    S.lite = lite = gpuLite();
    if (!shown()) {
      S.visible = false;
      if (typeof MutationObserver === "function" && document.body) {
        const m = new MutationObserver(() => { if (S.destroyed) { m.disconnect(); return; } if (shown()) { m.disconnect(); start(); } });
        m.observe(document.body, {attributes: true, attributeFilter: ["data-tab"]});
        offs.push(() => m.disconnect());
      }
      return;
    }
    if (cfg.before && cfg.before.parentNode === host && typeof host.insertBefore === "function") host.insertBefore(cv, cfg.before);
    else if (typeof host.appendChild === "function") host.appendChild(cv);
    else { fallback(); return; }
    if (!setup()) return;
    listen(); kick();
  };
  const idle = f => {
    if (win && typeof win.requestIdleCallback === "function") {
      const id = win.requestIdleCallback(() => { if (!S.destroyed) f(); }, {timeout: 1200});
      offs.push(() => { if (typeof win.cancelIdleCallback === "function") win.cancelIdleCallback(id); });
    } else {
      const id = setTimeout(() => { if (!S.destroyed) f(); }, 200);
      offs.push(() => clearTimeout(id));
    }
  };
  const afterPaint = () => {
    if (S.destroyed) return;
    const go = () => { const tid = setTimeout(() => { if (!S.destroyed) idle(start); }, 0); offs.push(() => clearTimeout(tid)); };
    if (typeof requestAnimationFrame === "function") {
      const rid = requestAnimationFrame(() => { if (!S.destroyed) go(); });
      offs.push(() => { if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(rid); });
    } else {
      go();
    }
  };
  const ready = () => tierReady().then(afterPaint, afterPaint);
  if (document.readyState === "complete") ready();
  else if (win && typeof win.addEventListener === "function") on(win, "load", ready, {once: true});
  else ready();
  return H;
}
