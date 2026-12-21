// Pure logic for hand control of the 3D view (headctl.js): hand features from the Gesture Recognizer's 21 landmarks, label
// smoothing with hysteresis, pinch, hold-to-fire with a cooldown, swipe detection, palm motion -> rotation, pinch -> zoom,
// the hand/head arbitration, and the device-capability decisions. No DOM, no three.js: tests/js/handmath_unit.mjs runs it.
//
// Landmarks are MediaPipe's normalised image coordinates (x to the image right, y down) of the unmirrored camera frame,
// so the person's right is the image's left. Everything here works in the person's frame: ux = 1 - x, y down.
import {oneEuro, deadGain} from "./headmath.js?v=20261124c";

/** MediaPipe's canned gesture categories -> the labels used here (anything else, "None" included, is "none"). */
export const LABELS = {Open_Palm: "palm", Closed_Fist: "fist", Thumb_Up: "thumb", Victory: "victory", Pointing_Up: "point"};
/** Hold gestures and what they do. */
export const HOLDS = {thumb: "recentre", victory: "mode", point: "orbit"};

const isObj = x => x !== null && typeof x === "object";
const hasOwn = (obj, k) => typeof k === "string" && Object.hasOwn(obj, k);
const clampNum = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const REQ_LM = [0, 4, 5, 8, 9, 13, 17];
const PALM_LM = [0, 5, 9, 13, 17];
const MAX_SWIPE_HISTORY = 256;

/** {cx, cy} palm centre in the person's frame, size (wrist to middle-finger base, image widths), pinch (thumb tip to index
 *  tip over size). lm: 21 {x, y} points or 63 numbers. */
export function handFeatures(lm) {
  if (!lm || typeof lm !== "object" || typeof lm.length !== "number") return null;
  const flat = typeof lm[0] === "number";
  if (lm.length < (flat ? 54 : 18)) return null;
  const P = i => {
    if (flat) {
      const x = lm[3 * i], y = lm[3 * i + 1];
      return Number.isFinite(x) && Number.isFinite(y) ? {x, y} : null;
    }
    const pt = lm[i];
    return pt && typeof pt === "object" && Number.isFinite(pt.x) && Number.isFinite(pt.y) ? pt : null;
  };
  const pts = Object.create(null);
  for (const i of REQ_LM) {
    const pt = P(i);
    if (!pt) return null;
    pts[i] = pt;
  }
  const d = (a, b) => Math.hypot(pts[a].x - pts[b].x, pts[a].y - pts[b].y);
  let sumX = 0, sumY = 0;
  for (const i of PALM_LM) { sumX += pts[i].x; sumY += pts[i].y; }
  const cx = 1 - sumX / 5, cy = sumY / 5;
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  const rawSize = d(0, 9);
  const size = Number.isFinite(rawSize) && rawSize >= 1e-6 ? rawSize : 1e-6;
  const rawPinch = d(4, 8);
  const pinchRatio = rawPinch / size;
  const pinch = Number.isFinite(pinchRatio) ? pinchRatio : 0;
  return {cx, cy, size, pinch};
}

/** Label hysteresis: a new label replaces the current one only after `enter` consecutive frames of it (score >= minScore,
 *  else the frame counts as "none"), so a one-frame misread never flickers the state. */
export function labelSmoother(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const enter = Number.isFinite(o.enter) && o.enter >= 1 ? Math.floor(o.enter) : 3;
  const minScore = Number.isFinite(o.minScore) && o.minScore >= 0 ? o.minScore : 0.5;
  let cur = "none", cand = null, n = 0;
  return {update(raw, score = 1) {
    const l = Number.isFinite(score) && score >= minScore && typeof raw === "string" && raw ? raw : "none";
    if (l === cur) { cand = null; n = 0; return cur; }
    if (l !== cand) { cand = l; n = 0; }
    if (++n >= enter) { cur = l; cand = null; n = 0; }
    return cur; }, reset() { cur = "none"; cand = null; n = 0; }, get value() { return cur; }};
}

/** Pinch with hysteresis: on below `on`, off above `off` (thumb-to-index distance over hand size). */
export function pinchGate(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const on = Number.isFinite(o.on) && o.on >= 0 ? o.on : 0.3;
  const off = Number.isFinite(o.off) && o.off >= on ? o.off : Math.max(on, 0.45);
  let p = false;
  return {update(r) {
    if (!Number.isFinite(r)) { p = false; return false; }
    p = p ? r < off : r < on; return p;
  }, reset() { p = false; }, get value() { return p; }};
}

/** Hold to fire: a label in HOLDS held for holdMs fires once; it fires again only after the label changes and the cooldown
 *  since the last fire has passed. t in ms. */
export function holdGate(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const holdMs = Number.isFinite(o.holdMs) && o.holdMs >= 0 ? o.holdMs : 500;
  const cooldownMs = Number.isFinite(o.cooldownMs) && o.cooldownMs >= 0 ? o.cooldownMs : 1500;
  let lab = null, since = 0, fired = false, last = -Infinity;
  return {update(l, t) {
    if (!Number.isFinite(t)) return null;
    const key = typeof l === "string" ? l : "none";
    if (key !== lab) { lab = key; since = t; fired = false; }
    if (t < since) since = t;
    if (!hasOwn(HOLDS, key) || fired || t - since < holdMs || t - last < cooldownMs) return null;
    fired = true; last = t; return HOLDS[key]; }, reset() { lab = null; fired = false; }};
}

/** Swipe: the palm centre crossing at least dxMin image widths within windowMs, faster than vMin widths/s and mostly
 *  sideways. Returns "left" | "right" (the person's) once, then waits cooldownMs. */
export function swipeDetector(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const vMin = Number.isFinite(o.vMin) && o.vMin >= 0 ? o.vMin : 1.2;
  const dxMin = Number.isFinite(o.dxMin) && o.dxMin >= 0 ? o.dxMin : 0.18;
  const windowMs = Number.isFinite(o.windowMs) && o.windowMs > 0 ? o.windowMs : 300;
  const cooldownMs = Number.isFinite(o.cooldownMs) && o.cooldownMs >= 0 ? o.cooldownMs : 900;
  let H = [], last = -Infinity;
  return {update(x, y, t) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(t)) return null;
    if (H.length && t < H[H.length - 1].t) H = [];
    H.push({x, y, t});
    while (H.length && t - H[0].t > windowMs) H.shift();
    while (H.length > MAX_SWIPE_HISTORY) H.shift();
    if (t - last < cooldownMs || H.length < 3) return null;
    const a = H[0], dx = x - a.x, dy = y - a.y, dt = (t - a.t) / 1000;
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || !(dt > 0) || !Number.isFinite(dt)) return null;
    if (Math.abs(dx) < dxMin || Math.abs(dx) / dt < vMin || Math.abs(dy) > 0.6 * Math.abs(dx)) return null;
    last = t; H = []; return dx > 0 ? "right" : "left"; }, reset() { H = []; }};
}

/** Palm motion -> a drag of the view, degrees this frame: {yaw > 0 dragged right, pitch > 0 dragged up}. dx, dy: palm
 *  centre change in image widths (person's frame, y down); dt in s. Speeds under `dead` widths/s do nothing, so the view
 *  stops when the hand stops. gain: degrees per image width. */
export function palmRotate(dx, dy, dt, opts = {}) {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dt) || !(dt > 0)) return {yaw: 0, pitch: 0};
  const o = isObj(opts) ? opts : {};
  const gain = Number.isFinite(o.gain) ? o.gain : 220;
  const dead = Number.isFinite(o.dead) && o.dead >= 0 ? o.dead : 0.06;
  const yaw = deadGain(dx / dt, dead, gain) * dt;
  const pitch = deadGain(-dy / dt, dead, gain) * dt;
  return {yaw: Number.isFinite(yaw) ? yaw : 0, pitch: Number.isFinite(pitch) ? pitch : 0};
}

/** Pinch push or pull -> a camera distance factor this frame: the hand growing (pulled toward you) gives < 1, zoom in. */
export function pinchZoom(prev, size, opts = {}) {
  if (!Number.isFinite(prev) || !Number.isFinite(size) || !(prev > 0 && size > 0)) return 1;
  const o = isObj(opts) ? opts : {};
  const gain = Number.isFinite(o.gain) ? o.gain : 2.2;
  const dead = Number.isFinite(o.dead) && o.dead >= 0 ? o.dead : 0.006;
  const lr = Math.log(size / prev);
  if (!Number.isFinite(lr)) return 1;
  return Math.exp(clampNum(-deadGain(lr, dead, gain), -10, 10));
}

/** Hands win: "hand" while a hand is seen and for handbackMs after it leaves, then "head". */
export function arbiter(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const handbackMs = Number.isFinite(o.handbackMs) && o.handbackMs >= 0 ? o.handbackMs : 1000;
  let lastHand = -Infinity;
  return {update(seen, t) {
    if (!Number.isFinite(t)) return "head";
    if (seen) lastHand = t;
    return t - lastHand < handbackMs ? "hand" : "head";
  }, reset() { lastHand = -Infinity; }};
}

/** Which tracker reads camera frame k (0, 1, 2, …). With both face and hands on, an active hand in orbit mode gets every
 *  frame (hands win anyway, so full hand rate); while the head steers (or in window mode, where the head keeps the
 *  perspective), face gets 3 of every 4 frames and hands 1 of 4 as a low-cost probe. */
export function pickJob(T, k, opts = {}) {
  if (!T || !T.hands) return {face: true};
  if (!T.face) return {hands: true};
  const o = isObj(opts) ? opts : {};
  const ctrl = o.ctrl ?? "head", mode = o.mode ?? "orbit";
  const probe = Number.isFinite(o.probe) && o.probe >= 1 ? Math.floor(o.probe) : 4;
  if (ctrl === "hand" && mode === "orbit") return {hands: true};
  const safeK = Number.isFinite(k) && k >= 0 ? Math.floor(k) : 0;
  return safeK % probe === probe - 1 ? {hands: true} : {face: true};
}

/** The whole hand controller, one call per hand result. frame: {lm, g (MediaPipe category), score} or null (no hand).
 *  Returns {state: "none" | "rotate" | "zoom" | "paused" | "hold", yaw, pitch, zoom, action: null | "recentre" | "mode"
 *  | "orbit" | "next" | "prev", sign (the held label while state is "hold")}. A fist pauses everything; a pinch zooms; an open palm drags or swipes; holds fire actions. */
export function handController(o = {}) {
  const opts = isObj(o) ? o : {};
  const lab = labelSmoother(opts.label), pin = pinchGate(opts.pinch), hold = holdGate(opts.hold), sw = swipeDetector(opts.swipe);
  const fx = oneEuro({minCutoff: 2.2, beta: 0.7}), fy = oneEuro({minCutoff: 2.2, beta: 0.7}), fs = oneEuro({minCutoff: 1.8, beta: 0.4});
  const minScore = Number.isFinite(opts.label?.minScore) && opts.label.minScore >= 0 ? opts.label.minScore : 0.5;
  const vMin = Number.isFinite(opts.swipe?.vMin) && opts.swipe.vMin >= 0 ? opts.swipe.vMin : 1.2;
  let prev = null;
  const out = (state, extra = {}) => ({state, yaw: 0, pitch: 0, zoom: 1, action: null, ...extra});
  const reset = () => { lab.reset(); pin.reset(); hold.reset(); sw.reset(); fx.reset(); fy.reset(); fs.reset(); prev = null; };
  return {reset, update(frame, tMs) {
    if (!frame || !frame.lm || !Number.isFinite(tMs)) { reset(); return out("none"); }
    const f = handFeatures(frame.lm);
    if (!f) { reset(); return out("none"); }
    const mappedG = hasOwn(LABELS, frame.g) ? LABELS[frame.g] : "none";
    const score = frame.score == null ? 1 : frame.score;
    const rawL = Number.isFinite(score) && score >= minScore ? mappedG : "none";
    const l = lab.update(mappedG, score), t = tMs / 1000;
    const x = fx.filter(f.cx, t), y = fy.filter(f.cy, t), sz = fs.filter(f.size, t), p = prev; prev = {x, y, size: sz, t};
    if (l === "fist" || rawL === "fist") { pin.reset(); sw.reset(); hold.update(l, tMs); return out("paused"); }
    const action = hold.update(l, tMs);
    if (pin.update(f.pinch) && l !== "victory" && l !== "point") return out("zoom", {zoom: p ? pinchZoom(p.size, sz, opts.zoom) : 1, action});
    if (l !== "palm" && l !== "none") { sw.reset(); return out(hasOwn(HOLDS, l) ? "hold" : "rotate", {action, sign: l}); }   // holding a sign: the view stays
    if (hasOwn(HOLDS, rawL)) { sw.reset(); return out("rotate", {action}); }
    const s = sw.update(f.cx, f.cy, tMs);   // raw positions: the filter would blunt the flick
    if (s) return out("rotate", {action: s === "right" ? "next" : "prev"});
    if (!p || (l !== "palm" && l !== "none")) return out("rotate", {action});
    const dt = t - p.t;
    if (!(dt > 0) || !Number.isFinite(dt)) return out("rotate", {action});
    const vx = Math.abs(x - p.x) / dt, vy = Math.abs(y - p.y) / dt;
    if (vx > 0.95 * vMin && vx > 1.5 * vy) return out("rotate", {action});   // a fast horizontal flick is a swipe in the making, not a drag
    return out("rotate", {...palmRotate(x - p.x, y - p.y, dt, opts.rotate), action});
  }};
}

/* ---- device capability ---- */

/** Step 1, quick signals before any permission: {camera: "ok" | "slow" | "none", def: "camera" | "tilt", hands: bool}.
 *  touch: a coarse-pointer device (it also has tilt); tier: html[data-tier]; cores, mem (GB, may be undefined); hasCam:
 *  a videoinput in enumerateDevices (null while unknown); movingMs: the 3D viewer's measured moving_exact_ms (from
 *  viewer3d.js stats.calibration). On constrained devices (camera === "slow", low tier, <= 4 cores on mid tier, or a heavy
 *  3D frame time > 35 ms) hands defaults to false (Head only) so head steering stays smooth, while the options panel still
 *  lets the visitor turn hands on. */
export function decideQuick(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const {touch = false, tier = "mid", cores = 4, mem, w = 1024, h = 768, hasCam = null, movingMs = 0} = o;
  if (hasCam === false) return {camera: "none", def: touch ? "tilt" : "camera", hands: false};
  const safeCores = Number.isFinite(cores) && cores >= 0 ? cores : 0;
  const memOk4 = mem == null || (Number.isFinite(mem) && mem >= 4);
  const memOk3 = mem == null || (Number.isFinite(mem) && mem >= 3);
  const big = Number.isFinite(w) && Number.isFinite(h) && Math.min(w, h) >= 700;                          // a tablet or larger viewport
  const heavy3d = Number.isFinite(movingMs) ? movingMs > 35 : true;
  const strong = tier === "high" || (tier !== "low" && safeCores >= 6 && memOk4);
  const ok = tier !== "low" && safeCores >= 4 && memOk3 && (!touch || strong || big);
  const hands = ok && !heavy3d && (tier === "high" || (safeCores >= 6 && memOk4));
  return {camera: ok ? "ok" : "slow", def: !touch || ok ? "camera" : "tilt", hands};
}

/** Step 2, after a few tracker frames: the median ms per frame -> a plan. full: both trackers at full rate; reduced: a lower
 *  rate; headOnly: hands are too heavy on a mid-tier desktop/tablet so drop to head-only before dropping to 6 fps; tilt: too
 *  slow, Tilt is the better control (touch) or the lowest rate with a warning (desktop). */
export function decideBench(ms, opts = {}) {
  const o = isObj(opts) ? opts : {};
  const {touch = false, both = true, tier = "mid"} = o;
  const safeMs = Number.isFinite(ms) && ms >= 0 ? ms : Infinity;
  if (safeMs < 30 && tier !== "low") return {plan: "full", fps: 24, hint: "", dropHands: false};
  if (safeMs < 60) return {plan: "reduced", fps: 12, hint: "", dropHands: false};
  if (both && !touch && tier !== "high" && safeMs < 110) return {plan: "headOnly", fps: 15, hint: "Head only (hands off for speed)", dropHands: true};
  return touch ? {plan: "tilt", fps: 6, hint: "Camera control is slow here: Tilt is smoother", dropHands: false}
    : {plan: "reduced", fps: 6, hint: "Camera control may be slow on this device", dropHands: both && tier !== "high"};
}

/** Runtime governor: warm frames give the bench decision, then a running mean of ms per frame steps the rate down
 *  (24 -> 12 -> 6 fps, or drops hands on non-high-tier devices when both trackers are on and frame times stay > 80 ms)
 *  when it stays over budget, and asks for Tilt (touch) when even 6 fps cannot keep up.
 *  update(ms) -> null | {fps, hint, tilt, dropHands, bench}. */
export function governor(opts = {}) {
  const o = isObj(opts) ? opts : {};
  const warm = Number.isFinite(o.warm) && o.warm >= 1 ? Math.floor(o.warm) : 5;
  const {touch = false, both = true, tier = "mid"} = o;
  const W = []; let fps = 24, mean = 0, over = 0, done = false, hasHands = !!both;
  return {get fps() { return fps; }, setBoth(b) { hasHands = !!b; over = 0; }, update(ms) {
    if (!Number.isFinite(ms) || ms < 0) return null;
    if (!done) { W.push(ms); if (W.length < warm) return null; done = true;
      const med = W.slice().sort((a, b) => a - b)[W.length >> 1], d = decideBench(med, {touch, both: hasHands, tier}); fps = d.fps; mean = med;
      if (d.dropHands) hasHands = false;
      return {fps, hint: d.hint, tilt: d.plan === "tilt", dropHands: !!d.dropHands, bench: med}; }
    mean = 0.9 * mean + 0.1 * ms;
    over = mean > Math.min(60, 1000 / fps) ? over + 1 : 0;
    if (over < 20) return null;
    over = 0;
    if (fps > 12) { fps = 12; return {fps, hint: "", tilt: false, dropHands: false}; }
    if (hasHands && !touch && tier !== "high" && mean > 75) { hasHands = false; return {fps: 12, hint: "Head only (hands off for speed)", tilt: false, dropHands: true}; }
    if (fps > 6) { fps = 6; return {fps, hint: "", tilt: false, dropHands: false}; }
    return touch && mean > 120 ? {fps, hint: "Camera control is slow here: Tilt is smoother", tilt: true, dropHands: false} : null; }};
}
