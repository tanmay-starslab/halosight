// Hands-free control of the 3D view (head steers, hand gestures act), opt-in and loaded only when a visitor presses the View
// card's Hands-free button. One click starts it (the browser's camera prompt is the consent step); a second click or Esc stops.
// Camera: the vendored MediaPipe Face Landmarker and Gesture Recognizer (../vendor/mediapipe/, Apache-2.0) run in a worker
// (headworker.js) on small frames from the front camera, face and hands on alternate frames. Tilt (touch devices that
// cannot run the camera tracker): DeviceOrientationEvent, no camera. Head and tilt feed headmath.js, hands handmath.js.
// Nothing leaves the device: frames go from the camera to the worker as ImageBitmaps, are read once and closed; no frame
// is stored, uploaded or logged, and every file comes from this site.
//
// Head modes: orbit (head yaw and pitch turn the view about the orbit centre, leaning zooms) and window (head-coupled
// perspective: an asymmetric frustum through the screen's edges as the eye moves). Hands win: while a hand is seen it
// drives rotation and zoom and the head is ignored, until 1 s after it leaves; in window mode the head keeps the
// perspective. A glass pill on the stage says who is in control.
// Touch devices use the camera where the quick signals (tier, cores, memory, viewport, a camera) allow, else Tilt; the first
// tracker frames are timed and the rate follows them; a device that cannot keep up stops with a short message and the next
// click starts Tilt. A small guide card on the stage lists the gestures for 6 s; the pill's "?" brings it back.
// The camera stops on Stop, Esc, leaving the 3D tab, a hidden page, a viewer dispose, or a minute with nobody seen.
// Anything else that moves the camera (a drag, a preset, the orbit button) re-bases the control so it never fights it.
import {poseFromMatrix, oneEuro, orbitMap, windowMap, offAxis, tiltPose, stepToward, D2R} from "./headmath.js?v=20261124c";
import {handController, arbiter, pickJob, decideQuick, governor} from "./handmath.js?v=20261124c";
import {gpuLite} from "./liquidbg.js?v=20261124c";
import {tier} from "./tier.js?v=20261124c";

const mq = q => (typeof matchMedia === "function" ? Boolean(matchMedia(q)?.matches) : false);
export const isTilt = () => mq("(pointer: coarse)") && !mq("(any-pointer: fine)");
const reduced = () => mq("(prefers-reduced-motion: reduce)");
const VENDOR = new URL("../vendor/mediapipe/", import.meta.url).href;
const portalToken = () => (typeof window !== "undefined" && typeof window.__CGS_PORTAL_TOKEN__ === "string" ? window.__CGS_PORTAL_TOKEN__.trim() : "");
const NO_FACE_MS = 60000, CAL_MS = 600, FACE_W = 256, HAND_W = 192;
const POSE_MAX_DEG = 180, POSE_MAX_CM = 200, POSE_MIN_Z = 1, POSE_MAX_Z = 500;
const ORBIT_MAX_DEG = 180, ORBIT_MIN_ZOOM = 0.05, ORBIT_MAX_ZOOM = 20;
const WINDOW_MAX_H = 1.5, WINDOW_MIN_Z = 0.4, WINDOW_MAX_Z = 2.5;
const HAND_MAX_STEP_DEG = 180, HAND_MAX_REM_DEG = 360, HAND_MAX_STEP_LOGZ = 4, HAND_MAX_REM_LOGZ = 8;
const clampFinite = (v, lo, hi, fallback) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const validMatrix16 = m => Array.isArray(m) && m.length === 16 && m.every(Number.isFinite);
function sanitizePose(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (!Number.isFinite(raw.yaw) || !Number.isFinite(raw.pitch) || !Number.isFinite(raw.x) || !Number.isFinite(raw.y) || !Number.isFinite(raw.z)) return null;
  return {
    yaw: Math.min(POSE_MAX_DEG, Math.max(-POSE_MAX_DEG, raw.yaw)),
    pitch: Math.min(POSE_MAX_DEG, Math.max(-POSE_MAX_DEG, raw.pitch)),
    roll: Number.isFinite(raw.roll) ? Math.min(POSE_MAX_DEG, Math.max(-POSE_MAX_DEG, raw.roll)) : 0,
    x: Math.min(POSE_MAX_CM, Math.max(-POSE_MAX_CM, raw.x)),
    y: Math.min(POSE_MAX_CM, Math.max(-POSE_MAX_CM, raw.y)),
    z: Math.min(POSE_MAX_Z, Math.max(POSE_MIN_Z, raw.z)),
  };
}
export const PRIVACY = "Your camera video stays on your device.";
const GUIDE_MS = 6000;
const GUIDE = [["HEAD", "Turn head", "look around"], ["HAND", "Move hand", "rotate"], ["PINCH", "Pinch, pull", "zoom"], ["SWIPE", "Swipe", "next sightline"],
  ["THUMB", "Hold", "recenter"], ["TWO", "Hold", "volume"], ["POINT", "Hold", "orbit"], ["FIST", "Fist", "pause"]];
const TILT_GUIDE = [["TILT", "Tilt", "look around"]];
const MSG = {unsupported: "This browser cannot run camera control", denied: "Camera permission denied", nocam: "No camera found",
  noface: "No face found", nohand: "No hand found", lost: "Stopped: nobody seen for a minute", load: "Tracking failed to load", tiltDenied: "Motion permission denied",
  noTilt: "No tilt sensor found", busy: "Camera could not start", centre: "Look at the centre", tiltCentre: "Hold still", slow: "May be slow on this device",
  toTilt: "Camera too slow here: tap again for Tilt"};
const PILL = {rotate: "Hand rotate", zoom: "Hand zoom", paused: "Hand paused"};
const HOLD = {thumb: "Recenter", victory: "Volume", point: "Orbit"};

/* Stage slots while Hands-free is on: nothing in the page flow changes (the View card gets no new box) and no stage overlay
   moves. The pill sits at the top (top-left at 12px/48px on narrow stages under the scale bar; top-centre at 10px on wide stages
   >= 720 px where the scale bar stays at the bottom), leaving the bottom of the 3D stage (colour key, scale bar, lines key,
   ID badge) completely uncluttered. The gesture guide and the options share one panel slot right below the pill, one at a time;
   while Hands-free is on the transient stage loading message is hidden so it never collides with the top pill. */
const CSS = `.v3d-stage{--hc-h:48px;--hc-b:32px;--hc-top:48px}
@media (pointer:coarse){.v3d-stage{--hc-h:48px;--hc-b:44px}}
@container (min-width:720px){.v3d-stage{--hc-top:10px}}
.v3d-stage:has(.v3d-hc) .v3d-msg[data-prog="1"],.v3d-stage:has(.v3d-hc) .v3d-msg[data-transient="1"],.v3d-stage:has(.v3d-ho:not([hidden])) .v3d-msg{visibility:hidden}
.v3d-stage:has(.v3d-hc) .v3d-msg{top:calc(var(--hc-top) + var(--hc-h) + 8px);max-width:min(340px,calc(100% - 24px))}
.v3d-stage:has(.v3d-msg:not(:empty):not([data-prog="1"]):not([data-transient="1"])) .v3d-hg{visibility:hidden}
#v3-head[aria-pressed=true]{border-color:var(--cgs-gold,#d9a441)}
.v3d-hc,.v3d-hp{position:absolute;left:12px;z-index:3;box-sizing:border-box;color:var(--cgs-ink,#f2f2f3);
  background:var(--cgs-glass-bg-strong,rgba(24,24,27,.92));box-shadow:inset 0 0 0 1px var(--cgs-glass-border,rgba(255,255,255,.12)),var(--cgs-glass-hi,inset 0 1px 0 rgba(255,255,255,.08)),0 8px 24px rgba(0,0,0,.38);
  backdrop-filter:blur(16px) saturate(140%);-webkit-backdrop-filter:blur(16px) saturate(140%);border-radius:12px}
@container (min-width:720px){.v3d-hc,.v3d-hp,.v3d-stage:has(.v3d-hc) .v3d-msg{left:50%;transform:translateX(-50%)}}
@container (min-width:720px) and (max-width:1099px){.v3d-panel .v3d-hc,.v3d-panel .v3d-hp,.v3d-panel .v3d-stage:has(.v3d-hc) .v3d-msg{left:12px;transform:none}}
.v3d-hc{top:var(--hc-top);width:min(286px,calc(100% - 24px));height:var(--hc-h);display:flex;align-items:center;gap:6px;padding:4px 6px 4px 4px;font:600 12px/15px system-ui,sans-serif}
.v3d-hc .hc-cam{flex:none;height:100%;aspect-ratio:4/3;border-radius:8px;overflow:hidden;background:rgba(255,255,255,.06)}
.v3d-hc.tilt .hc-cam{display:none}
.v3d-hc video{width:100%;height:100%;object-fit:cover;transform:scaleX(-1);display:block}
.v3d-hc video[hidden]{display:none}
.v3d-hc .hc-txt{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:1px;padding-left:3px}
.v3d-hc .hc-m{display:flex;align-items:center;gap:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.v3d-hc .hc-m i{width:8px;height:8px;border-radius:50%;background:#5ad19a;box-shadow:0 0 6px rgba(90,209,154,.55);flex:none}
.v3d-hc.off .hc-m i{background:#d9a441;box-shadow:none}
.v3d-hc .hc-st{margin:0;font:500 11px/13px system-ui,sans-serif;color:var(--cgs-muted,#a1a1aa);max-height:26px;overflow:hidden;overflow-wrap:anywhere}
.v3d-hc .hc-st.bad{color:#f87171}
.v3d-hc button{flex:none;width:var(--hc-b);height:var(--hc-b);padding:0;border:1px solid rgba(255,255,255,.08);border-radius:8px;cursor:pointer;display:grid;place-items:center;
  font:600 12px/1 system-ui,sans-serif;color:inherit;background:rgba(255,255,255,.08)}
.v3d-hc button:hover{background:rgba(255,255,255,.16)}
.v3d-hc button svg{width:14px;height:14px}
.v3d-hc button[aria-expanded=true]{background:var(--cgs-gold,#d9a441);color:#141416;border-color:transparent}
.v3d-hc button:focus-visible,.v3d-hp :focus-visible{outline:2px solid var(--cgs-gold,#d9a441);outline-offset:2px}
.v3d-hc.idle button{visibility:hidden}
.v3d-hp{top:calc(var(--hc-top) + var(--hc-h) + 8px);max-width:calc(100% - 24px);max-height:calc(100% - var(--hc-top) - var(--hc-h) - 110px);overflow:auto;padding:10px 14px;font:500 12px/1.35 system-ui,sans-serif;transition:opacity .2s}
.v3d-hp[hidden]{display:block;opacity:0;visibility:hidden;pointer-events:none}
.v3d-hg{pointer-events:none}
.v3d-hg ul{display:grid;grid-template-columns:auto auto;gap:6px 16px;margin:0;padding:0;list-style:none;white-space:nowrap}
.v3d-hg li span{display:inline-block;min-width:3.6em;font:600 9.5px/1.2 ui-monospace,monospace;letter-spacing:.04em;color:var(--cgs-muted,#a1a1aa)}
.v3d-hg li b{font-weight:600}
.v3d-hg p{margin:8px 0 0;font-size:11px;color:var(--cgs-muted,#a1a1aa);text-align:center}
.v3d-ho{width:min(286px,calc(100% - 24px))}
.v3d-ho .hc-row{display:grid;grid-template-columns:auto minmax(0,1fr) 2.8em;align-items:center;gap:10px;min-height:var(--hc-b)}
.v3d-ho label{display:inline-flex;align-items:center;gap:6px;cursor:pointer;white-space:nowrap;min-height:var(--hc-b);color:var(--cgs-ink,#f2f2f3)}
.v3d-ho input[type=range]{-webkit-appearance:none;appearance:none;width:100%;height:20px;margin:0;background:transparent;cursor:pointer;accent-color:var(--cgs-gold,#d9a441);--pc:27.27%}
.v3d-ho input[type=range]::-webkit-slider-runnable-track{height:4px;border-radius:999px;background:linear-gradient(to right,var(--cgs-gold,#d9a441) var(--pc,27.27%),rgba(161,161,170,.26) var(--pc,27.27%))}
.v3d-ho input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:13px;height:13px;border-radius:50%;margin-top:-4.5px;background:#f4f4f5;border:1.5px solid var(--cgs-gold,#d9a441);box-shadow:0 1px 3px rgba(0,0,0,.4)}
.v3d-ho input[type=range]::-moz-range-track{height:4px;border-radius:999px;background:rgba(161,161,170,.26);border:0}
.v3d-ho input[type=range]::-moz-range-progress{height:4px;border-radius:999px;background:var(--cgs-gold,#d9a441)}
.v3d-ho input[type=range]::-moz-range-thumb{width:12px;height:12px;border-radius:50%;background:#f4f4f5;border:1.5px solid var(--cgs-gold,#d9a441);box-shadow:0 1px 3px rgba(0,0,0,.4)}
.v3d-ho input[type=checkbox]{margin:0;accent-color:var(--cgs-gold,#d9a441)}
.v3d-ho output{font:500 11px var(--mono,ui-monospace,monospace);font-variant-numeric:tabular-nums;text-align:right;color:var(--cgs-muted,#a1a1aa)}
.v3d-ho .hc-checks{display:grid;grid-template-columns:1fr 1fr;gap:0 12px}
@container (max-width:479px){.v3d-hc{width:min(264px,calc(100% - 24px))}.v3d-ho{width:min(264px,calc(100% - 24px))}.v3d-ho .hc-row,.v3d-ho label{min-height:30px}.v3d-hp{padding:6px 10px;font-size:11px}.v3d-hg ul{gap:4px 10px}}
@media (prefers-reduced-motion:reduce){.v3d-hp{transition:none}}
.v3d-thumb .v3d-hc,.v3d-thumb .v3d-hp{display:none}`;

let S = null;   // the one live session

let preferTilt = false, pending = false, pendingBtn = null, pendingGen = 0;   // set when the camera proved too slow on a touch device: the next click starts Tilt

/** The View card's Hands-free button was pressed: start at once, or stop. */
export function toggle(viewer, btn) {
  if (!document.getElementById("hc-css") && document.head) { const st = document.createElement("style"); st.id = "hc-css"; st.textContent = CSS; document.head.appendChild(st); }
  if (S || pending) { stop(); return; }
  clearFlash();
  void go(viewer, btn).catch(x => {
    pending = false; pendingBtn = null;
    if (!x?.hc) console.warn("head control:", x);
    btn?.setAttribute?.("aria-pressed", "false");
    flash(viewer, x?.hc || MSG.unsupported);
  });
}

function el(html) { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; }
const ICON_OPT = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M2 4.5h7M12 4.5h2M2 11.5h2M7 11.5h7"/><circle cx="10.5" cy="4.5" r="1.5"/><circle cx="5.5" cy="11.5" r="1.5"/></svg>`;
const ICON_CLOSE = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6"/></svg>`;
function emitState(extra = {}) {
  try {
    const detail = S
      ? {
          active: true,
          starting: !!S.starting,
          status: S.box?.querySelector(".hc-st")?.textContent || "",
          ctrl: pillText(S),
          error: null,
          sensitivity: S.sens,
          mode: S.mode,
          invert: S.invert,
          hands: !!S.T.hands,
          preview: !!S.preview,
          ...extra,
        }
      : { active: false, starting: false, status: "", ctrl: "", error: null, ...extra };
    document.dispatchEvent(new CustomEvent("cgs:headctl-state", { detail }));
  } catch {}
}
/* the stage pill: preview, status dot, who is in control, a status line, and the options, guide and stop buttons */
function makePill(viewer, tilt) {
  const ind = el(`<div class="v3d-hc${tilt ? " tilt" : ""}" role="group" aria-label="Hands-free"><div class="hc-cam"></div><div class="hc-txt"><div class="hc-m"><i></i><span role="status" aria-live="polite"></span></div>
    <p class="hc-st" role="status" aria-live="polite"></p></div><button type="button" class="hc-o" aria-expanded="false" aria-label="Hands-free options" data-tooltip="Window view, sensitivity and preview">${ICON_OPT}</button>
    <button type="button" class="hc-q" aria-expanded="false" aria-label="Show the gestures" data-tooltip="Show the gestures">?</button>
    <button type="button" class="hc-x" aria-label="Stop hands-free tracking" data-tooltip="Stop hands-free (Esc)">${ICON_CLOSE}</button></div>`);
  viewer.el.append(ind); return {ind, off: () => {}};
}
let flashBox = null, flashTimer = 0;
function clearFlash() {
  if (flashTimer) { clearTimeout(flashTimer); flashTimer = 0; }
  if (flashBox) { try { flashBox.off(); } catch {} try { flashBox.ind.remove(); } catch {} flashBox = null; }
}
function flash(viewer, msg) {   // a short message in the stage pill that clears itself (no session: no buttons)
  clearFlash();
  if (!viewer?.el?.isConnected) { emitState({ active: false, starting: false, error: msg, status: msg }); return; }
  const f = flashBox = makePill(viewer, true); f.ind.classList.add("idle", "off"); f.ind.querySelector(".hc-m span").textContent = "Hands-free";
  say(f.ind, msg, true); emitState({ active: false, starting: false, error: msg, status: msg });
  flashTimer = setTimeout(() => { if (flashBox === f) clearFlash(); }, 6000); }
/** Step 1 of the capability check: no permission prompt (enumerateDevices lists kinds even without labels). */
async function quick(viewer) {
  let hasCam = false;
  const md = typeof navigator !== "undefined" ? navigator.mediaDevices : null;
  if (md && typeof md.enumerateDevices === "function") {
    try {
      const L = await md.enumerateDevices();
      hasCam = Array.isArray(L) ? L.some(d => d && d.kind === "videoinput") : null;
    } catch {
      hasCam = null;
    }
  }
  const nav = typeof navigator !== "undefined" ? navigator : {};
  return decideQuick({
    touch: isTilt(),
    tier: tier() || "mid",
    cores: nav.hardwareConcurrency || 4,
    mem: nav.deviceMemory,
    w: typeof innerWidth === "number" ? innerWidth : 1024,
    h: typeof innerHeight === "number" ? innerHeight : 768,
    hasCam,
    movingMs: viewer?.stats?.calibration?.moving_exact_ms || 0,
  });
}

/* touch: Tilt straight from the click when it is the known choice (iOS asks for motion permission only from a tap);
   otherwise the quick signals pick camera or Tilt */
async function go(viewer, btn) {
  if (!viewer?.el) { btn?.setAttribute?.("aria-pressed", "false"); emitState({ active: false, starting: false, error: MSG.unsupported, status: MSG.unsupported }); return; }
  const touch = isTilt();
  if (touch && preferTilt) { await start(viewer, btn, true); return; }
  if (!touch && (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia)) {
    btn?.setAttribute?.("aria-pressed", "false");
    flash(viewer, MSG.unsupported);
    return;
  }
  const gen = ++pendingGen;
  pending = true; pendingBtn = btn;
  btn?.setAttribute?.("aria-pressed", "true");
  emitState({ active: false, starting: true, status: "Starting camera..." });
  let q;
  try { q = await quick(viewer); }
  catch (x) {
    if (pendingGen === gen) { pending = false; pendingBtn = null; }
    if (S || pendingGen !== gen) return;
    btn?.setAttribute?.("aria-pressed", "false");
    flash(viewer, x?.hc || MSG.unsupported);
    return;
  } finally { if (pendingGen === gen) { pending = false; pendingBtn = null; } }
  if (S || pendingGen !== gen) return;
  if (!touch && q.camera === "none") { btn?.setAttribute?.("aria-pressed", "false"); flash(viewer, MSG.nocam); return; }
  const tilt = touch && q.def === "tilt";
  await start(viewer, btn, tilt, q.camera === "slow" && !tilt, !tilt && q.hands !== false);
}

function say(box, t, bad = false) {
  if (!box) return;
  if (S && S.box === box && S.toasting) { S.keep = [t, bad]; return; }   // shown once the toast ends
  const s = box.querySelector(".hc-st"); if (s) { s.textContent = t; s.classList.toggle("bad", bad); } }

async function start(viewer, btn, tilt, slow = false, handsOn = !tilt) {
  btn?.setAttribute?.("aria-pressed", "true"); clearFlash();
  const pl = makePill(viewer, tilt), box = pl.ind;
  const T = tilt ? {face: true, hands: false} : {face: true, hands: !!handsOn};
  const s = {viewer, btn, box, tilt, track: tilt ? "tilt" : T.hands ? "both" : "head", T, slow, mode: "orbit", sens: 1, invert: false, preview: true, ref: null, cal: [], calT: 0, base: null, set: null,
    last: null, lastPoseT: null, lastSeen: performance.now(), filt: ["yaw", "pitch", "x", "y", "z"].map(() => oneEuro(reduced() ? {minCutoff: 0.4, beta: 0.004} : {minCutoff: 0.9, beta: 0.012})),
    hc: handController(), arb: arbiter(), ctrl: T.face ? "head" : "hand", hand: "none", fps: 24, bench: null,
    stream: null, video: null, worker: null, vfcId: 0, camRafId: 0, initTimer: 0, abortInit: null, busy: false, offs: [pl.off]};
  const bg = typeof window !== "undefined" ? window.__liquidBg?.explorer?.handle : null;
  if (bg) { bg.pause("handsfree"); s.offs.push(() => bg.resume("handsfree")); }
  S = s; s.starting = true; ui(s); watch(s); emitState();   // watched while it loads too: leaving the tab mid-start still turns the camera off
  try {
    if (tilt) await startTilt(s);
    else await startCam(s);
    if (S !== s) { release(s); return; }
    s.starting = false;
    if (s.video) { s.video.hidden = !s.preview; box.querySelector(".hc-cam")?.appendChild(s.video); }
  }
  catch (x) { if (S !== s) { release(s); return; } S = null; if (!x?.hc) console.warn("head control:", x); release(s); btn?.setAttribute?.("aria-pressed", "false"); flash(viewer, x?.hc || MSG.unsupported); return; }
  if (!s.ref && !s.slow) say(box, tilt ? MSG.tiltCentre : MSG.centre);
  emitState();
}

/* ---- sources ---- */
/* the tracker on the page itself, for browsers whose workers cannot run it (no OffscreenCanvas: older iOS), at a lower rate */
async function mainTracker() {
  const token = portalToken();
  const add = async (src, auth) => {
    let scriptSrc = src, revoke = null;
    if (auth && token && typeof fetch === "function" && typeof Blob === "function" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      const resp = await fetch(src, {headers: {Authorization: "Bearer " + token}});
      if (!resp.ok) throw {hc: MSG.load};
      const code = await resp.text();
      scriptSrc = revoke = URL.createObjectURL(new Blob([code], {type: "text/javascript"}));
    }
    return new Promise((res, rej) => {
      const e = document.createElement("script");
      e.src = scriptSrc;
      e.onload = () => { if (revoke) URL.revokeObjectURL(revoke); res(); };
      e.onerror = () => { if (revoke) URL.revokeObjectURL(revoke); rej({hc: MSG.load}); };
      document.head.appendChild(e);
    });
  };
  if (!window.Vision) await add(VENDOR + "vision_bundle.js", true);
  if (!window.HeadTrack) await add(new URL("./headworker.js", import.meta.url).href, false);
  const w = {onmessage: null, onerror: null, dead: false, main: true,
    postMessage(d) {
      Promise.resolve()
        .then(() => window.HeadTrack(d))
        .then(
          r => { if (r && !w.dead) w.onmessage?.({data: r}); },
          e => { if (!w.dead) w.onmessage?.({data: {type: "error", message: String(e?.message || e || "Tracking failed")}}); }
        );
    },
    terminate() { w.dead = true; }};
  return w;
}
async function startCam(s) {
  const main = typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined";
  const md = typeof navigator !== "undefined" ? navigator.mediaDevices : null;
  if (!md || typeof md.getUserMedia !== "function" || (!main && typeof createImageBitmap === "undefined")) throw {hc: MSG.unsupported};
  say(s.box, s.slow ? MSG.slow : "Loading");
  s.fps = main ? 10 : gpuLite() ? 18 : 24; s.main = main;
  s.gov = governor({touch: isTilt(), both: s.T.face && s.T.hands, tier: tier() || "mid"});
  let stream;
  try { stream = await md.getUserMedia({audio: false, video: {facingMode: "user", width: {ideal: 320}, height: {ideal: 240}, frameRate: {ideal: s.fps, max: 30}}}); }
  catch (x) {
    const n = x?.name;
    throw {hc: n === "NotAllowedError" || n === "PermissionDeniedError" || n === "SecurityError" ? MSG.denied : n === "NotFoundError" || n === "DevicesNotFoundError" || n === "OverconstrainedError" ? MSG.nocam : MSG.busy};
  }
  if (!stream || typeof stream.getTracks !== "function") throw {hc: MSG.busy};
  if (typeof stream.getVideoTracks === "function" && stream.getVideoTracks().length === 0) {
    for (const t of stream.getTracks()) { try { t.stop(); } catch {} }
    throw {hc: MSG.nocam};
  }
  if (S !== s) {
    for (const t of stream.getTracks()) { try { t.stop(); } catch {} }
    return;
  }
  s.stream = stream;
  const v = s.video = document.createElement("video"); v.muted = true; v.playsInline = true; v.autoplay = true; v.srcObject = s.stream; v.setAttribute("aria-hidden", "true");
  if (typeof v.play === "function") await v.play().catch(() => {});
  if (S !== s) return;
  let w;
  try { w = s.worker = main ? await mainTracker() : new Worker(new URL("./headworker.js", import.meta.url)); }
  catch (x) { throw x?.hc ? x : {hc: MSG.load}; }
  if (S !== s) return;
  await new Promise((res, rej) => {
    let settled = false;
    const finish = (ok, val) => {
      if (settled) return;
      settled = true;
      if (s.initTimer) { clearTimeout(s.initTimer); s.initTimer = 0; }
      s.abortInit = null;
      if (ok) res(val);
      else rej(val);
    };
    s.initTimer = setTimeout(() => finish(false, {hc: MSG.load}), 120000);
    s.abortInit = () => finish(false, {hc: ""});
    w.onmessage = ({data: d}) => {
      if (!d || typeof d !== "object") return;
      if (d.type === "ready") { s.delegate = d.delegate; s.handsReady = !!s.T.hands; finish(true); }
      else if (d.type === "error") { console.warn("head control:", d.message); finish(false, {hc: MSG.load}); }
    };
    w.onerror = e => { console.warn("head control worker:", e?.message || e); finish(false, {hc: MSG.load}); };
    try { w.postMessage({type: "init", base: VENDOR, face: s.T.face, hands: s.T.hands, token: portalToken()}); }
    catch (e) { console.warn("head control worker:", e?.message || e); finish(false, {hc: MSG.load}); }
  });
  if (S !== s) return;
  w.onmessage = ({data: d}) => {
    s.busy = false;
    if (S !== s || !d || typeof d !== "object") return;
    if (d.type === "hands-ready") { s.handsLoading = false; s.handsReady = true; return; }
    if (d.type === "hands-error" || (d.type === "error" && s.handsLoading)) { console.warn("hand control:", d.message); s.handsLoading = false; setHands(s, false); say(s.box, "Head only (hands unavailable)", true); return; }
    if (d.type === "error") { fail(s, MSG.load); return; }
    if (d.type !== "res") return;
    rate(s, d.ms);
    const tMs = Number.isFinite(d.t) ? d.t : performance.now();
    if ("m" in d) {
      const p = d.m ? sanitizePose(poseFromMatrix(d.m)) : null;
      if (p) onPose(s, p, tMs);
      else idle(s);
    }
    if ("hand" in d && !s.fed && s.T.hands) onHand(s, d.hand, tMs);
  };
  w.onerror = () => fail(s, MSG.load);
  let last = 0, k = 0;
  const grab = now => {
    if (S !== s || s.worker !== w || !s.stream) return;
    const tNow = Number.isFinite(now) ? now : performance.now();
    if (s.busy || tNow - last < 1000 / s.fps - 2 || !v.videoWidth || !v.videoHeight) return;
    last = tNow; s.busy = true;
    const job = pickJob(s.handsLoading ? {face: s.T.face, hands: false} : s.T, k++, {ctrl: s.ctrl, mode: s.mode}), cw = job.hands ? HAND_W : FACE_W;
    if (main) {
      try { w.postMessage({type: "frame", bmp: v, t: tNow, ...job}); }
      catch { s.busy = false; }
      return;
    }
    createImageBitmap(v, {resizeWidth: cw, resizeHeight: Math.max(1, Math.round(cw * v.videoHeight / v.videoWidth)), resizeQuality: "low"})
      .then(bmp => {
        if (S === s && s.worker) {
          try { s.worker.postMessage({type: "frame", bmp, t: tNow, ...job}, [bmp]); }
          catch { bmp?.close?.(); s.busy = false; }
        } else {
          bmp?.close?.();
          s.busy = false;
        }
      }).catch(() => { s.busy = false; });
  };
  if (typeof v.requestVideoFrameCallback === "function") {
    const f = now => {
      s.vfcId = 0;
      if (S !== s || !s.stream) return;
      grab(now);
      if (S === s && s.stream) s.vfcId = v.requestVideoFrameCallback(f);
    };
    s.vfcId = v.requestVideoFrameCallback(f);
  } else if (typeof requestAnimationFrame === "function") {
    const f = now => {
      s.camRafId = 0;
      if (S !== s || !s.stream) return;
      grab(now);
      if (S === s && s.stream) s.camRafId = requestAnimationFrame(f);
    };
    s.camRafId = requestAnimationFrame(f);
  }
  if (!s.slow) say(s.box, MSG.centre);
}

function setHands(s, on) {
  on = !!on && !s.tilt; if (s.T.hands === on) return;
  s.T.hands = on; s.track = s.tilt ? "tilt" : on ? "both" : "head"; s.gov?.setBoth(on);
  const cb = s.opts?.querySelector('[data-c="hands"]'); if (cb && cb.checked !== on) cb.checked = on;
  if (on && s.worker && !s.handsReady && !s.handsLoading) {
    s.handsLoading = true;
    try { s.worker.postMessage({type: "hands", base: VENDOR, token: portalToken()}); }
    catch { s.handsLoading = false; setHands(s, false); say(s.box, "Head only (hands unavailable)", true); return; }
  }
  if (!on) { s.hc.reset(); s.arb.reset(); if (s.ctrl === "hand") { s.ctrl = "head"; if (s.mode === "orbit" && s.base && s.ref) rebase(s); } s.hand = "none"; s.sign = null; pill(s); }
}

/* step 2 of the capability check and the runtime governor: the tracker's ms per frame sets the rate; too slow on a touch
   device stops with a short message and the next click starts Tilt (iOS asks for motion permission only from a tap) */
function rate(s, ms) {
  const r = Number.isFinite(ms) && s.gov?.update(ms); if (!r) return;
  if (r.bench != null) s.bench = Math.round(r.bench);
  if (r.tilt && isTilt()) { preferTilt = true; stop(MSG.toTilt); return; }
  if (r.dropHands && s.T.hands) setHands(s, false);
  s.fps = Math.min(s.fps, r.fps); if (r.hint) say(s.box, r.hint);
}

async function startTilt(s) {
  const DOE = typeof window !== "undefined" ? window.DeviceOrientationEvent : null;
  if (!DOE) throw {hc: MSG.noTilt};
  if (typeof DOE.requestPermission === "function") { let r = "denied"; try { r = await DOE.requestPermission(); } catch { /* not from a tap */ } if (r !== "granted") throw {hc: MSG.tiltDenied}; }
  if (S !== s) return;
  await new Promise((res, rej) => {
    let settled = false;
    const h = ev => {
      if (!Number.isFinite(ev?.beta) || !Number.isFinite(ev?.gamma)) return;
      if (!settled) { settled = true; clearTimeout(to); res(); }
      const angle = (typeof screen !== "undefined" ? screen.orientation?.angle : undefined) ?? (typeof window !== "undefined" ? window.orientation : undefined) ?? 0;
      const tMs = Number.isFinite(ev.timeStamp) && ev.timeStamp > 0 ? ev.timeStamp : performance.now();
      if (S === s) onPose(s, tiltPose(ev.beta, ev.gamma, angle), tMs);
    };
    const off = () => {
      clearTimeout(to);
      if (typeof removeEventListener === "function") removeEventListener("deviceorientation", h);
      if (!settled) { settled = true; rej({hc: ""}); }
    };
    const to = setTimeout(() => {
      if (typeof removeEventListener === "function") removeEventListener("deviceorientation", h);
      if (!settled) { settled = true; rej({hc: MSG.noTilt}); }
    }, 2000);
    if (typeof addEventListener === "function") addEventListener("deviceorientation", h);
    s.offs.push(off);
  });
  if (S === s) say(s.box, MSG.tiltCentre);
}

/* ---- pose -> camera ---- */
function seen(s) { s.lastSeen = performance.now(); s.dot?.classList.remove("off"); if (s.lost) { s.lost = false; say(s.box, ""); } }
function onPose(s, raw, tMs) {
  const clean = sanitizePose(raw);
  if (!clean) return;
  const rawT = Number.isFinite(tMs) ? tMs / 1000 : performance.now() / 1000;
  const t = s.lastPoseT != null && rawT > s.lastPoseT && rawT - s.lastPoseT < 1e-4 ? s.lastPoseT : rawT;
  if (s.lastPoseT == null || rawT > s.lastPoseT) s.lastPoseT = t;
  const keys = ["yaw", "pitch", "x", "y", "z"], p = {...clean};
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const fv = s.filt[i].filter(clean[k], t);
    if (!Number.isFinite(fv)) return;
    p[k] = fv;
  }
  const safeP = sanitizePose(p);
  if (!safeP) return;
  seen(s);
  if (!s.ref) { s.cal.push(safeP); s.calT ||= performance.now(); calibrate(s); return; }
  s.pose = safeP;
  if (s.ctrl === "hand" && s.mode === "orbit") return;   // hands win: the head only keeps its pose current for the handback
  apply(s);
}
/* calibration: the mean pose over the first CAL_MS is neutral; also run from the 1 s timer, since a still device may send
   no further orientation events */
function calibrate(s) {
  if (s.ref || !s.cal.length || performance.now() - s.calT < CAL_MS) return;
  const nextRef = {};
  for (const k of ["yaw", "pitch", "x", "y", "z"]) {
    const avg = s.cal.reduce((a, q) => a + q[k], 0) / s.cal.length;
    if (!Number.isFinite(avg)) { s.cal = []; s.calT = 0; return; }
    nextRef[k] = avg;
  }
  s.ref = nextRef; s.cal = [];
  rebase(s); say(s.box, "");
}
/* nothing (face or hand) seen lately: the dot dims after 1.5 s, the camera stops after a minute */
function idle(s) {
  const ago = performance.now() - s.lastSeen;
  if (ago > 1500) s.dot?.classList.add("off");
  if (ago > NO_FACE_MS) { stop(MSG.lost); return; }
  if (ago > 1500 && !s.lost) { s.lost = true; say(s.box, s.T.face ? MSG.noface : MSG.nohand); }
}

/* ---- hand -> camera ---- */
function onHand(s, hand, tMs) {
  const o = s.hc.update(hand, tMs), now = performance.now();
  if (hand) seen(s); else idle(s);
  const ctrl = s.T.face ? s.arb.update(!!hand, now) : "hand";
  if (ctrl !== s.ctrl) { s.ctrl = ctrl; if (s.mode === "orbit" && s.base && s.ref) rebase(s); }   // take over (and hand back) where the view is: no jump
  s.hand = o.state; s.sign = o.sign; pill(s);
  if (o.action) act(s, o.action);
  if (o.state === "paused" || o.state === "hold") s.handRem = null;
  else if (o.yaw || o.pitch || o.zoom !== 1) handMove(s, o);
}
/* turn the base view about the orbit centre like a drag (right: the scene follows the hand right; up: it tips up) and
   scale its distance across 60 fps interpolation frames; the head's window perspective, when on, is applied on top */
function handMove(s, o) {
  if (!o || typeof o !== "object") return;
  const V = s.viewer, c = V?.camera;
  if (!c || (!c.parent && !V.canvas?.isConnected)) { stop(); return; }
  const dy = Number.isFinite(o.yaw) ? Math.min(HAND_MAX_STEP_DEG, Math.max(-HAND_MAX_STEP_DEG, o.yaw)) : 0;
  const dp = Number.isFinite(o.pitch) ? Math.min(HAND_MAX_STEP_DEG, Math.max(-HAND_MAX_STEP_DEG, o.pitch)) : 0;
  const logZ = Number.isFinite(o.zoom) && o.zoom > 0 ? Math.min(HAND_MAX_STEP_LOGZ, Math.max(-HAND_MAX_STEP_LOGZ, Math.log(o.zoom))) : 0;
  if (!dy && !dp && !logZ) return;
  if (!s.base || (s.set && camState(c).some((v, i) => !Number.isFinite(v) || Math.abs(v - s.set[i]) > 1e-6))) rebase(s);
  const k = clampFinite(s.sens, 0.25, 3, 1) * (reduced() ? 0.5 : 1), R = s.handRem ||= {yaw: 0, pitch: 0, logZ: 0};
  R.yaw = Math.min(HAND_MAX_REM_DEG, Math.max(-HAND_MAX_REM_DEG, R.yaw + dy * k));
  R.pitch = Math.min(HAND_MAX_REM_DEG, Math.max(-HAND_MAX_REM_DEG, R.pitch + dp * k));
  R.logZ = Math.min(HAND_MAX_REM_LOGZ, Math.max(-HAND_MAX_REM_LOGZ, R.logZ + logZ));
  apply(s);
}
function stepHandBase(s, dt) {
  const R = s.handRem; if (!R || !s.base) return false;
  if (!Number.isFinite(R.yaw) || !Number.isFinite(R.pitch) || !Number.isFinite(R.logZ)) { s.handRem = null; return false; }
  const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.05, dt) : 1 / 60;
  const st = stepToward({yaw: 0, pitch: 0, logZ: 0}, R, safeDt, {tau: reduced() ? 0.015 : 0.036, snap: 0.008});
  if (!st.val || !Number.isFinite(st.val.yaw) || !Number.isFinite(st.val.pitch) || !Number.isFinite(st.val.logZ)) { s.handRem = null; return false; }
  const dy = R.yaw - st.val.yaw, dp = R.pitch - st.val.pitch, dz = R.logZ - st.val.logZ;
  R.yaw = st.val.yaw; R.pitch = st.val.pitch; R.logZ = st.val.logZ;
  if (!st.moved) s.handRem = null;
  if (!dy && !dp && !dz) return false;
  const V = s.viewer, T = V.THREE, controls = V.controls, B = s.base, off = B.pos.clone().sub(B.target);
  const offLen = off.length();
  if (!Number.isFinite(offLen) || offLen <= 0) return false;
  if (dy) off.applyAxisAngle(B.up, -dy * D2R);
  if (dp) {
    const axis = new T.Vector3().crossVectors(off.clone().negate(), B.up);
    if (axis.length() > 1e-6) {
      axis.normalize();
      const tip = off.clone().applyAxisAngle(axis, dp * D2R), a = tip.angleTo(B.up);
      if (Number.isFinite(a) && a > 0.08 && a < Math.PI - 0.08) off.copy(tip);   // never over the pole
    }
  }
  if (dz) {
    const minD = Number.isFinite(controls?.minDistance) && controls.minDistance > 0 ? controls.minDistance : 1e-4;
    const maxD = Number.isFinite(controls?.maxDistance) && controls.maxDistance >= minD ? controls.maxDistance : Math.max(minD, offLen * 100);
    const nextLen = off.length() * Math.exp(Math.min(HAND_MAX_REM_LOGZ, Math.max(-HAND_MAX_REM_LOGZ, dz)));
    if (Number.isFinite(nextLen)) off.setLength(Math.min(maxD, Math.max(minD, nextLen)));
  }
  if (!Number.isFinite(off.x) || !Number.isFinite(off.y) || !Number.isFinite(off.z)) return false;
  B.pos.copy(B.target).add(off); B.q.setFromRotationMatrix(new T.Matrix4().lookAt(B.pos, B.target, B.up));
  s.last = null; return st.moved;
}
function act(s, a) {
  const V = s.viewer, orb = V.el.querySelector("#v3-orbit");
  if (a === "recentre") { V.setPreset?.("reset"); recentre(s); toast(s, "Recentered"); }
  else if (a === "mode") { const m = V.mode === "volume" ? "integral" : "volume"; toast(s, V.setMode?.(m) ? (m === "volume" ? "Volume" : "Integral") : "No volume view"); }
  else if (a === "orbit") { orb?.click(); toast(s, `Orbit ${orb?.getAttribute("aria-pressed") === "true" ? "on" : "off"}`); }
  else {
    const el = document.getElementById(a);
    if (el) { el.click(); toast(s, a === "next" ? "Next sightline" : "Previous sightline"); }
    else {
      const ev = new CustomEvent("cgs:headctl-action", {detail: {action: a}, cancelable: true});
      if (!document.dispatchEvent(ev) || ev.defaultPrevented) toast(s, a === "next" ? "Next sightline" : "Previous sightline");
    }
  }
}
function recentre(s) { restoreProj(s); s.ref = null; s.cal = []; s.calT = 0; s.base = null; s.set = null; s.pose = null; s.lastPoseT = null; s.smooth = null; s.handRem = null; }
const pillText = s => (s.tilt ? "Tilt" : s.ctrl !== "hand" ? "Head" : s.hand === "hold" && HOLD[s.sign] ? `${HOLD[s.sign]} hold` : PILL[s.hand] || "Hand");
function pill(s) { const t = s.pillT; if (t && t.textContent !== pillText(s)) { t.textContent = pillText(s); emitState(); } }
function toast(s, text) {   // an action's confirmation in the pill's status line for 1.6 s, then the status comes back
  const st = s.box?.querySelector(".hc-st"); if (!st) return; s.lastToast = text;
  if (!s.toasting) s.keep = [st.textContent, st.classList.contains("bad")];
  s.toasting = true; st.textContent = text; st.classList.remove("bad");
  clearTimeout(s.toastT); s.toastT = setTimeout(() => { s.toasting = false; if (s.keep) say(s.box, ...s.keep); }, 1600);
}

const camState = c => [c.position.x, c.position.y, c.position.z, c.up.x, c.up.y, c.up.z, c.quaternion.x, c.quaternion.y, c.quaternion.z, c.quaternion.w];
function rebase(s) {
  const {camera: c, controls} = s.viewer;
  restoreProj(s, !s.set);
  s.base = {pos: c.position.clone(), up: c.up.clone(), q: c.quaternion.clone(), target: controls.target.clone()};
  s.set = null; s.last = null; s.smooth = null; s.handRem = null; if (s.pose) s.ref = {...s.ref, ...pick(s.pose)};
}
const pick = p => ({yaw: p.yaw, pitch: p.pitch, x: p.x, y: p.y, z: p.z});
function drawPose(s, v) {
  if (!v || typeof v !== "object") return;
  const V = s.viewer, c = V?.camera, T = V?.THREE, controls = V?.controls, B = s.base;
  if (!c || !T || !controls || !B) return;
  if (s.mode === "orbit") {
    if (!Number.isFinite(v.yaw) || !Number.isFinite(v.pitch) || !Number.isFinite(v.zoom) || v.zoom <= 0) return;
    const sv = {
      yaw: Math.min(ORBIT_MAX_DEG, Math.max(-ORBIT_MAX_DEG, v.yaw)),
      pitch: Math.min(ORBIT_MAX_DEG, Math.max(-ORBIT_MAX_DEG, v.pitch)),
      zoom: Math.min(ORBIT_MAX_ZOOM, Math.max(ORBIT_MIN_ZOOM, v.zoom)),
    };
    if (s.last && Math.abs(sv.yaw - s.last.yaw) < 0.03 && Math.abs(sv.pitch - s.last.pitch) < 0.03 && Math.abs(sv.zoom / s.last.zoom - 1) < 0.0008) return;
    const off = B.pos.clone().sub(B.target), offLen = off.length();
    if (!Number.isFinite(offLen) || offLen <= 0) return;
    const right = new T.Vector3().crossVectors(off.clone().negate(), B.up);
    if (right.length() > 1e-6) right.normalize();
    else right.crossVectors(Math.abs(B.up.x) < 0.9 ? new T.Vector3(1, 0, 0) : new T.Vector3(0, 0, 1), B.up).normalize();
    const qy = new T.Quaternion().setFromAxisAngle(B.up, sv.yaw * D2R), qp = new T.Quaternion().setFromAxisAngle(right, -sv.pitch * D2R), q = qy.multiply(qp);
    const minD = Number.isFinite(controls.minDistance) && controls.minDistance > 0 ? controls.minDistance : 1e-4;
    const maxD = Number.isFinite(controls.maxDistance) && controls.maxDistance >= minD ? controls.maxDistance : Math.max(minD, offLen * 100);
    const d = Math.min(maxD, Math.max(minD, offLen * sv.zoom));
    if (!Number.isFinite(d)) return;
    off.applyQuaternion(q).setLength(d);
    if (!Number.isFinite(off.x) || !Number.isFinite(off.y) || !Number.isFinite(off.z)) return;
    s.last = sv;
    c.position.copy(B.target).add(off); c.up.copy(B.up).applyQuaternion(q); c.lookAt(B.target);
  } else {
    if (!Number.isFinite(v.ex) || !Number.isFinite(v.ey) || !Number.isFinite(v.ez) || v.ez <= 0) return;
    const sv = {
      ex: Math.min(WINDOW_MAX_H, Math.max(-WINDOW_MAX_H, v.ex)),
      ey: Math.min(WINDOW_MAX_H, Math.max(-WINDOW_MAX_H, v.ey)),
      ez: Math.min(WINDOW_MAX_Z, Math.max(WINDOW_MIN_Z, v.ez)),
    };
    if (s.last && Math.abs(sv.ex - s.last.ex) < 0.0015 && Math.abs(sv.ey - s.last.ey) < 0.0015 && Math.abs(sv.ez - s.last.ez) < 0.0015) return;
    const isPersp = Number.isFinite(c.fov) && c.fov > 0 && c.fov < 180 && Number.isFinite(c.aspect) && c.aspect > 0 && Number.isFinite(c.near) && c.near > 0 && Number.isFinite(c.far) && c.far > c.near;
    if (!isPersp) {
      restoreProj(s, false);
      const rawDist = B.pos.distanceTo(B.target);
      const d = Math.max(1e-3, Number.isFinite(rawDist) ? rawDist : 1);
      const zoom = Number.isFinite(c.zoom) && c.zoom > 0 ? c.zoom : 1;
      const h = Number.isFinite(c.top) && Number.isFinite(c.bottom) && Math.abs(c.top - c.bottom) > 0
        ? Math.abs(c.top - c.bottom) / (2 * zoom) : d * 0.5;
      const delta = new T.Vector3(sv.ex * h, sv.ey * h, 0).applyQuaternion(B.q);
      if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y) || !Number.isFinite(delta.z)) return;
      s.last = sv;
      c.quaternion.copy(B.q); c.up.copy(B.up); c.position.copy(B.pos).add(delta);
      c.updateProjectionMatrix();
    } else {
      const rawDist = B.pos.distanceTo(B.target);
      const d = Math.max(1e-4, Number.isFinite(rawDist) ? rawDist : 1), h = d * Math.tan(c.fov * D2R / 2);
      if (!Number.isFinite(h) || h <= 0) return;
      const r = offAxis({...sv, h, d, aspect: c.aspect, near: c.near, far: c.far});
      if (!validMatrix16(r?.m) || !Array.isArray(r?.eye) || r.eye.length < 3 || !r.eye.every(Number.isFinite)) return;
      const delta = new T.Vector3(r.eye[0], r.eye[1], r.eye[2]).applyQuaternion(B.q);
      if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y) || !Number.isFinite(delta.z)) return;
      s.last = sv;
      c.quaternion.copy(B.q); c.up.copy(B.up); c.position.copy(B.pos).add(delta);
      setProj(s, r.m);
    }
  }
  c.updateMatrixWorld(); s.set = camState(c);
  controls.dispatchEvent?.({type: "change"});   // the viewer's on-demand render: fast frames while it moves, then refine
}
function apply(s) {
  const V = s.viewer, c = V?.camera;
  if (!c || !V.controls) return;
  if (!c.parent && !V.canvas?.isConnected) { stop(); return; }
  if (s.projCam && s.projCam !== c) { rebase(s); return; }
  if (s.set && camState(c).some((v, i) => !Number.isFinite(v) || Math.abs(v - s.set[i]) > 1e-6)) { rebase(s); return; }   // something else moved the camera
  if (!s.base) rebase(s);
  const now = performance.now();
  let rawDt = s.smoothT ? (now - s.smoothT) / 1000 : 0; s.smoothT = now;
  if (!Number.isFinite(rawDt)) rawDt = 0;
  const dt = s.smooth ? Math.min(0.05, Math.max(0, rawDt)) : rawDt;
  const hMoved = stepHandBase(s, dt);
  const k = reduced() ? 0.5 : 1, opts = {sens: clampFinite(s.sens, 0.25, 3, 1) * k, invert: s.invert}, head = !!(s.pose && s.ref);
  const goal = s.mode === "orbit" ? (head && s.ctrl !== "hand" ? orbitMap(s.pose, s.ref, opts) : {yaw: 0, pitch: 0, zoom: 1})
    : (head ? windowMap(s.pose, s.ref, opts) : {ex: 0, ey: 0, ez: 1});
  const st = stepToward(s.smooth, goal, dt, {tau: reduced() ? 0.025 : 0.05, snap: s.mode === "orbit" ? 0.04 : 0.0015});
  if (!st.val || !Object.values(st.val).every(Number.isFinite)) return;
  s.smooth = st.val; drawPose(s, st.val);
  if ((st.moved || hMoved) && !s.raf && typeof requestAnimationFrame === "function") {
    const tick = () => { s.raf = 0; if (S === s && !s.starting && (s.ctrl !== "hand" || s.mode === "window" || s.handRem)) apply(s); };
    s.raf = requestAnimationFrame(tick);
  }
}
/* window mode: the off-axis matrix replaces the symmetric one, and survives the viewer's resize (updateProjectionMatrix) */
function setProj(s, m) {
  if (!validMatrix16(m)) return;
  const c = s.viewer?.camera;
  if (!c) return;
  if (s.projCam && s.projCam !== c) restoreProj(s, false);
  if (!s.origUPM) { s.projCam = c; s.origUPM = c.updateProjectionMatrix; c.updateProjectionMatrix = function () { s.origUPM.call(this); if (validMatrix16(s.proj)) { this.projectionMatrix.fromArray(s.proj); this.projectionMatrixInverse.copy(this.projectionMatrix).invert(); } }; }
  s.proj = m; c.updateProjectionMatrix();
}
function restoreProj(s, back = true) {   // back: return the camera to the window's centre (not after a drag)
  const c = s.projCam || s.viewer.camera; if (!s.origUPM || !c) return;
  if (back && s.base && s.mode === "window" && c === s.viewer.camera) { c.position.copy(s.base.pos); c.quaternion.copy(s.base.q); c.up.copy(s.base.up); }
  s.proj = null; c.updateProjectionMatrix = s.origUPM; s.origUPM = null; s.projCam = null; c.updateProjectionMatrix();
}

/* ---- the stage pill, the options and the guide card (built on the click, before the camera answers) ---- */
function ui(s) {
  const {box: ind, tilt} = s, V = s.viewer;
  s.dot = ind; s.pillT = ind.querySelector(".hc-m span"); pill(s); say(ind, s.slow ? MSG.slow : "Loading");
  const g = s.guide = el(`<div class="v3d-hp v3d-hg" role="note" aria-label="Hands-free gestures" hidden><ul>${(tilt ? TILT_GUIDE : GUIDE).map(([i, a, b]) =>
    `<li><span aria-hidden="true">${i}</span><b>${a}:</b> ${b}</li>`).join("")}</ul><p>${PRIVACY}</p></div>`);
  const o = s.opts = el(`<div class="v3d-hp v3d-ho" role="group" aria-label="Hands-free options" hidden>
    <div class="hc-row"><label for="hc-sens">Sensitivity</label><input id="hc-sens" type="range" min="0.25" max="3" step="0.05" value="1" data-tooltip="How strongly ${tilt ? "tilt" : "motion"} moves the view"><output>1.0x</output></div>
    <div class="hc-checks"><label><input type="checkbox" data-c="window" data-tooltip="The screen becomes a window onto the galaxy">Window</label><label><input type="checkbox" data-c="invert" data-tooltip="Reverse the direction">Invert</label>${tilt ? "" : `<label><input type="checkbox" data-c="hands"${s.T.hands ? " checked" : ""} data-tooltip="Track hand gestures too; uncheck for head only">Hands</label><label><input type="checkbox" data-c="preview" checked data-tooltip="Show the small camera preview">Preview</label>`}</div></div>`);
  o.querySelector('[data-c="window"]').addEventListener("change", ev => { const m = ev.target.checked ? "window" : "orbit"; if (s.mode === m) return;
    restoreProj(s); s.mode = m; s.base = null; s.set = null; s.last = null; s.smooth = null; if (s.pose) s.ref = {...s.ref, ...pick(s.pose)}; emitState(); });
  const sens = o.querySelector("#hc-sens"), syncSens = () => { s.sens = +sens.value; sens.nextElementSibling.textContent = s.sens.toFixed(1) + "x";
    const a = +sens.min || 0, b = +sens.max || 100; sens.style.setProperty("--pc", (b > a ? Math.min(100, Math.max(0, (s.sens - a) / (b - a) * 100)) : 0).toFixed(2) + "%"); };
  s.syncSens = syncSens;
  syncSens(); sens.addEventListener("input", () => { syncSens(); s.last = null; emitState(); });
  o.querySelector('[data-c="invert"]').addEventListener("change", ev => { s.invert = ev.target.checked; s.last = null; emitState(); });
  o.querySelector('[data-c="hands"]')?.addEventListener("change", ev => { setHands(s, ev.target.checked); emitState(); });
  o.querySelector('[data-c="preview"]')?.addEventListener("change", ev => { s.preview = ev.target.checked; if (s.video) s.video.hidden = !s.preview; emitState(); });
  const qb = ind.querySelector(".hc-q"), ob = ind.querySelector(".hc-o"), xb = ind.querySelector(".hc-x");
  /* one panel at a time in the slot below the pill */
  const show = which => { clearTimeout(s.guideT); g.hidden = which !== "guide"; o.hidden = which !== "opts";
    qb.setAttribute("aria-expanded", String(which === "guide")); ob.setAttribute("aria-expanded", String(which === "opts")); V.el.classList.toggle("hc-panel", !!which); };
  qb.addEventListener("click", () => show(g.hidden ? "guide" : null));
  ob.addEventListener("click", () => show(o.hidden ? "opts" : null));
  xb?.addEventListener("click", () => stop());
  V.el.append(g, o);
  show("guide"); s.guideT = setTimeout(() => { if (!g.hidden) show(null); }, GUIDE_MS);
}

function watch(s) {
  const off = () => { if (document.hidden || document.body?.dataset?.tab !== "3d" || s.viewer?.canvas?.isConnected === false || s.viewer?.docked === "thumb") stop(); };
  document.addEventListener("visibilitychange", off); s.offs.push(() => document.removeEventListener("visibilitychange", off));
  if (typeof MutationObserver === "function" && document.body) {
    const mo = new MutationObserver(off); mo.observe(document.body, {attributes: true, attributeFilter: ["data-tab"]}); s.offs.push(() => mo.disconnect());
  }
  const key = ev => { if (ev.key === "Escape") stop(); };
  document.addEventListener("keydown", key, true); s.offs.push(() => document.removeEventListener("keydown", key, true));   // capture: the canvas keeps its own Esc
  const iv = setInterval(() => { off(); if (S !== s || s.starting) return; calibrate(s); if (!s.tilt) idle(s);
    if (s.T.hands && s.T.face && s.ctrl === "hand" && s.arb.update(false, performance.now()) === "head") onHand(s, null, performance.now()); }, 1000);   // hand back even if hand frames stop
  s.offs.push(() => clearInterval(iv));
  const orb = s.viewer?.el?.querySelector?.("#v3-orbit"); if (orb?.getAttribute("aria-pressed") === "true") orb.click();   // no automatic motion underneath
}

function release(s) {
  const offs = s.offs || []; s.offs = [];
  for (const f of offs) { try { f(); } catch {} }
  if (s.initTimer) { clearTimeout(s.initTimer); s.initTimer = 0; }
  if (s.abortInit) { const ab = s.abortInit; s.abortInit = null; try { ab(); } catch {} }
  if (s.raf && typeof cancelAnimationFrame === "function") { cancelAnimationFrame(s.raf); s.raf = 0; }
  if (s.camRafId && typeof cancelAnimationFrame === "function") { cancelAnimationFrame(s.camRafId); s.camRafId = 0; }
  if (s.vfcId && s.video && typeof s.video.cancelVideoFrameCallback === "function") {
    try { s.video.cancelVideoFrameCallback(s.vfcId); } catch {}
  }
  s.vfcId = 0;
  if (s.stream) {
    try { for (const t of s.stream.getTracks()) { try { t.stop(); } catch {} } } catch {}
    s.stream = null;
  }
  if (s.video) {
    try { s.video.pause?.(); } catch {}
    try { s.video.srcObject = null; s.video.remove(); } catch {}
    s.video = null;
  }
  if (s.worker) {
    s.worker.onmessage = null; s.worker.onerror = null;
    try { s.worker.terminate(); } catch {}
    s.worker = null;
  }
  clearTimeout(s.toastT); clearTimeout(s.guideT);
  try { s.box?.remove(); } catch {}
  try { s.guide?.remove(); } catch {}
  try { s.opts?.remove(); } catch {}
  s.box = s.guide = s.opts = s.dot = s.pillT = s.syncSens = null;
  s.viewer?.el?.classList?.remove("hc-panel");
}
function fail(s, msg) { if (S === s) stop(msg); }

/** Stop camera or tilt control: camera tracks stopped, worker ended, projection and pose restored. msg: a reason shown. */
export function stop(msg = "") {
  const wasPending = pending;
  const pBtn = pendingBtn;
  pendingGen++;
  pending = false;
  pendingBtn = null;
  const s = S;
  if (!s) {
    clearFlash();
    if (wasPending) {
      pBtn?.setAttribute?.("aria-pressed", "false");
      emitState({ active: false, starting: false, error: msg || null, status: msg || "" });
    }
    return;
  }
  S = null;   // a start still loading sees S !== s and releases what it opened after this
  try { restoreProj(s); } catch {}
  release(s);
  s.btn?.setAttribute?.("aria-pressed", "false");
  if (msg && s.btn?.isConnected) flash(s.viewer, msg);
  else emitState({ active: false, starting: false, error: msg || null, status: msg || "" });
  s.viewer?.controls?.dispatchEvent?.({type: "change"});
}

/** Update live hands-free parameters from external host UI (e.g. desktop Studio control card). */
export function configure(opts = {}) {
  const s = S; if (!s || !opts || typeof opts !== "object") return false;
  if (typeof opts.sensitivity === "number" && Number.isFinite(opts.sensitivity)) {
    const clamped = Math.min(3, Math.max(0.25, opts.sensitivity));
    const sensEl = s.opts?.querySelector("#hc-sens");
    if (sensEl) { sensEl.value = String(clamped); s.syncSens?.(); }
    else s.sens = clamped;
    s.last = null;
  }
  if (opts.mode === "window" || opts.mode === "orbit") {
    if (s.mode !== opts.mode) {
      restoreProj(s); s.mode = opts.mode; s.base = null; s.set = null; s.last = null; s.smooth = null;
      if (s.pose) s.ref = {...s.ref, ...pick(s.pose)};
      const cb = s.opts?.querySelector('[data-c="window"]'); if (cb) cb.checked = opts.mode === "window";
    }
  }
  if (typeof opts.invert === "boolean") {
    s.invert = opts.invert; s.last = null;
    const cb = s.opts?.querySelector('[data-c="invert"]'); if (cb) cb.checked = opts.invert;
  }
  if (typeof opts.hands === "boolean" && !s.tilt) {
    setHands(s, opts.hands);
  }
  if (typeof opts.preview === "boolean") {
    s.preview = opts.preview;
    if (s.video) s.video.hidden = !s.preview;
    const cb = s.opts?.querySelector('[data-c="preview"]'); if (cb) cb.checked = opts.preview;
  }
  emitState();
  return true;
}

/** Re-center neutral head pose and camera reference. */
export function recenter() {
  const s = S; if (!s) return false;
  recentre(s);
  say(s.box, s.tilt ? MSG.tiltCentre : MSG.centre);
  emitState();
  return true;
}

/** Test and debug view of the live session. */
export const state = () => (S ? {on: !S.starting, starting: !!S.starting, tilt: S.tilt, track: S.track, mode: S.mode, calibrated: !!S.ref || !S.T.face,
  tracks: S.stream?.getTracks ? S.stream.getTracks().filter(t => t.readyState === "live").length : 0, delegate: S.delegate || null, main: !!S.main,
  lastSeenAgoMs: Math.round(performance.now() - S.lastSeen), pose: S.pose ? pick(S.pose) : null, proj: !!S.proj,
  ctrl: S.ctrl, hand: S.hand, pill: S.pillT?.textContent || null, guide: S.guide ? !S.guide.hidden : null, toast: S.lastToast || null, fps: S.fps, bench: S.bench} : {on: false, starting: pending});

if (typeof window !== "undefined") {
  window.__cgsHeadCtl = { toggle, stop, configure, recenter, state };
}
/** Test hook: feed one hand result ({g, score, lm} or null) as if the tracker had sent it; the tracker's own hand results
 *  are ignored from then on in this session. */
export function _hand(h, t = performance.now()) { if (S && !S.starting && !S.tilt) { S.fed = true; onHand(S, h, t); } }
/** Test hook: feed one tracker frame time (ms) to the governor, as the worker's timing does. */
export function _rate(ms) { if (S && !S.starting && !S.tilt) rate(S, ms); }
export const _test = {drawPose, setProj, restoreProj, act, sanitizePose, handMove, stepHandBase, onPose, calibrate, release};
