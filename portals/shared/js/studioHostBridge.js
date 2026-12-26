// Shared Render Studio, offline movie, cube export, frame capture, and telemetry
// postMessage bridge for hosted 3D iframe shells (portals/local3d/index.html).

export function compositeStageOverlays(baseCanvas, opts = {}) {
  const bw = Number(baseCanvas?.width);
  const bh = Number(baseCanvas?.height);
  if (!baseCanvas || !Number.isFinite(bw) || !Number.isFinite(bh) || bw <= 0 || bh <= 0) return baseCanvas;
  const safeOpts = opts && typeof opts === "object" ? opts : {};
  const {
    stageEl = null,
    webgpuCtrl = null,
    webgpuActive = undefined,
    astroSplatCtrl = null,
    voronoiCanvas = null,
    voronoiOpacity = 0.85,
    includeVoronoi = true,
  } = safeOpts;

  const isVisibleCanvas = (el) => {
    if (!el || el === baseCanvas) return false;
    if (el.hidden) return false;
    if (el.style?.display === "none") return false;
    const w = Number(el.width);
    const h = Number(el.height);
    return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0;
  };

  const wgpuModeActive = webgpuActive !== undefined
    ? Boolean(webgpuActive)
    : webgpuCtrl
      ? webgpuCtrl.getMode?.() === "webgpu"
      : undefined;
  const wgpuCanvas = wgpuModeActive !== false
    ? (webgpuCtrl?.getCanvas?.() || stageEl?.querySelector?.("#v3d-webgpu-canvas") || null)
    : null;
  const wgpuVisible = (wgpuModeActive !== undefined ? wgpuModeActive : true) && isVisibleCanvas(wgpuCanvas);

  const splatActive = astroSplatCtrl ? Boolean(astroSplatCtrl.isActive?.()) : undefined;
  const splatCanvas = splatActive !== false
    ? (astroSplatCtrl?.getCanvas?.() || stageEl?.querySelector?.("#v3d-astro-splat-canvas") || null)
    : null;
  const splatVisible =
    (splatActive !== undefined
      ? splatActive
      : splatCanvas?.dataset?.splatActive !== "false") &&
    isVisibleCanvas(splatCanvas);

  const vCanvas = includeVoronoi
    ? (voronoiCanvas || stageEl?.querySelector?.("#v3d-voronoi-overlay") || null)
    : null;
  const voronoiVisible = Boolean(
    vCanvas &&
    vCanvas !== baseCanvas &&
    !vCanvas.hidden &&
    vCanvas.style?.display !== "none" &&
    (vCanvas.classList ? vCanvas.classList.contains("visible") : true) &&
    Number.isFinite(Number(vCanvas.width)) && Number(vCanvas.width) > 0 &&
    Number.isFinite(Number(vCanvas.height)) && Number(vCanvas.height) > 0
  );

  if (!wgpuVisible && !splatVisible && !voronoiVisible) {
    return baseCanvas;
  }

  if (wgpuVisible) {
    try { webgpuCtrl?.renderNow?.(); } catch { /* ignore */ }
  }
  if (splatVisible) {
    try { astroSplatCtrl?.renderNow?.(); } catch { /* ignore */ }
  }

  const comp = typeof document !== "undefined" ? document.createElement("canvas") : null;
  if (!comp) return baseCanvas;
  comp.width = baseCanvas.width;
  comp.height = baseCanvas.height;
  const cctx = comp.getContext?.("2d");
  if (!cctx) return baseCanvas;

  try {
    cctx.drawImage(baseCanvas, 0, 0, comp.width, comp.height);
  } catch {
    return baseCanvas;
  }

  if (wgpuVisible) {
    try {
      cctx.save();
      const blend = typeof wgpuCanvas.style?.mixBlendMode === "string" ? wgpuCanvas.style.mixBlendMode.trim() : "";
      cctx.globalCompositeOperation = blend && blend !== "normal" ? blend : "screen";
      const op = Number.parseFloat(wgpuCanvas.style?.opacity || "");
      cctx.globalAlpha = Number.isFinite(op) ? Math.max(0, Math.min(1, op)) : 0.42;
      cctx.drawImage(wgpuCanvas, 0, 0, comp.width, comp.height);
      cctx.restore();
    } catch { /* ignore unready WebGPU canvas */ }
  }

  if (splatVisible) {
    try {
      cctx.save();
      const blend = typeof splatCanvas.style?.mixBlendMode === "string" ? splatCanvas.style.mixBlendMode.trim() : "";
      if (blend && blend !== "normal") {
        cctx.globalCompositeOperation = blend;
      }
      const op = Number.parseFloat(splatCanvas.style?.opacity || "");
      if (Number.isFinite(op)) {
        cctx.globalAlpha = Math.max(0, Math.min(1, op));
      }
      cctx.drawImage(splatCanvas, 0, 0, comp.width, comp.height);
      cctx.restore();
    } catch { /* ignore unready Astro-3DGS canvas */ }
  }

  if (voronoiVisible) {
    try {
      cctx.save();
      cctx.globalAlpha = Number.isFinite(voronoiOpacity) ? Math.max(0, Math.min(1, voronoiOpacity)) : 0.85;
      cctx.drawImage(vCanvas, 0, 0, comp.width, comp.height);
      cctx.restore();
    } catch { /* ignore unready Voronoi overlay */ }
  }

  return comp;
}

export function createTelemetryTracker(opts = {}) {
  const safeOpts = opts && typeof opts === "object" ? opts : {};
  const rawEmit = safeOpts.emitIntervalMs;
  const emitIntervalMs =
    typeof rawEmit !== "boolean" && rawEmit !== null && rawEmit !== "" &&
    Number.isFinite(Number(rawEmit)) && Number(rawEmit) > 0
      ? Number(rawEmit)
      : 250;
  const rawIdle = safeOpts.idleGapMs;
  const idleGapMs =
    typeof rawIdle !== "boolean" && rawIdle !== null && rawIdle !== "" &&
    Number.isFinite(Number(rawIdle)) && Number(rawIdle) > 0
      ? Number(rawIdle)
      : 500;
  const windowSize =
    Number.isInteger(safeOpts.windowSize) && safeOpts.windowSize > 0
      ? Math.min(safeOpts.windowSize, 1024)
      : 16;
  const nowFn =
    typeof safeOpts.now === "function"
      ? safeOpts.now
      : () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());
  const canEmit = typeof safeOpts.canEmit === "function" ? safeOpts.canEmit : () => true;
  const onEmit = typeof safeOpts.onEmit === "function" ? safeOpts.onEmit : () => {};

  let enabled = false;
  let deltas = [];
  let renderDurations = [];
  let lastFrameTs = 0;
  let lastEmitTs = 0;
  let initialEmitted = false;

  function computeSample() {
    let avgMs = 0;
    if (renderDurations.length > 0) {
      let sumMs = 0;
      for (let i = 0; i < renderDurations.length; i++) sumMs += renderDurations[i];
      avgMs = sumMs / renderDurations.length;
    }
    const renderMs = Math.round(avgMs * 10) / 10;

    if (deltas.length > 0) {
      let sumDt = 0;
      for (let i = 0; i < deltas.length; i++) sumDt += deltas[i];
      const avgDt = sumDt / deltas.length;
      const frameIntervalMs = Math.round(avgDt * 10) / 10;
      // WebGL2/WebGPU draws are asynchronous; use the true frame interval when continuous frames are measured.
      const frameMs = Math.round(Math.max(avgMs, avgDt) * 10) / 10;
      const fps = avgDt > 0 ? Math.min(240, Math.round(1000 / avgDt)) : 0;
      return {
        fps,
        frameMs,
        frameIntervalMs,
        renderMs,
        continuous: true,
      };
    }

    const frameMs = renderMs;
    const fps = frameMs > 0 ? Math.min(240, Math.round(1000 / Math.max(frameMs, 16.67))) : 0;
    return {
      fps,
      frameMs,
      frameIntervalMs: 0,
      renderMs,
      continuous: false,
    };
  }

  function emitSample() {
    if (!enabled || !canEmit()) return false;
    onEmit(computeSample());
    return true;
  }

  function recordFrame(renderMs = 0) {
    if (!enabled || !canEmit()) return false;
    const now = nowFn();
    if (!Number.isFinite(now)) return false;
    if (lastFrameTs > 0) {
      const dt = now - lastFrameTs;
      if (dt < 0 || dt >= idleGapMs) {
        // Clear stale sliding-window samples after an idle pause or clock rollback.
        deltas = [];
        renderDurations = [];
        lastEmitTs = now;
      } else if (dt > 0.25) {
        deltas.push(dt);
        if (deltas.length > windowSize) deltas.shift();
      }
    }
    lastFrameTs = now;

    if (typeof renderMs === "number" && Number.isFinite(renderMs) && renderMs >= 0 && renderMs < 5000) {
      renderDurations.push(renderMs);
      if (renderDurations.length > windowSize) renderDurations.shift();
    }

    if (!initialEmitted) {
      initialEmitted = true;
      lastEmitTs = now;
      return emitSample();
    }
    if (now - lastEmitTs >= emitIntervalMs) {
      lastEmitTs = now;
      return emitSample();
    }
    return false;
  }

  function setSubscribed(nextEnabled) {
    const next = Boolean(nextEnabled);
    if (next === enabled) return false;
    enabled = next;
    deltas = [];
    renderDurations = [];
    lastFrameTs = 0;
    const t = nowFn();
    lastEmitTs = Number.isFinite(t) ? t : 0;
    initialEmitted = false;
    if (enabled && canEmit()) {
      initialEmitted = true;
      emitSample();
    }
    return true;
  }

  function onVisibilityHidden() {
    lastFrameTs = 0;
    deltas = [];
    renderDurations = [];
  }

  function notifyUnpaused() {
    if (enabled && canEmit() && !initialEmitted) {
      initialEmitted = true;
      const t = nowFn();
      lastEmitTs = Number.isFinite(t) ? t : 0;
      emitSample();
    }
  }

  return {
    recordFrame,
    emitSample,
    computeSample,
    setSubscribed,
    onVisibilityHidden,
    notifyUnpaused,
    isEnabled: () => enabled,
    hasInitialEmitted: () => initialEmitted,
  };
}

/** The viewer's own canvas while it can draw. null without a viewer, without WebGL, once the GPU context is lost, or before
    the first gas cube is up (`species` is null until then): such a canvas reads back blank or shows an empty scene, and a
    stage overlay's canvas is not the 3D view. */
export const liveViewerCanvas = (viewer) =>
  viewer?.canvas && viewer.species !== null && !viewer.renderer?.getContext?.()?.isContextLost?.() ? viewer.canvas : null;

const NEUTRAL_FX = { exposure: 1, contrast: 1, saturation: 1, toneMapping: "linear", bloomStrength: 0, vignette: 0 };

/**
 * What the frame just drawn shows, sent with its picture. `heightKpc` is the height of the whole frame in the plane through
 * the orbit centre, which is what the viewer's own scale bar uses; it holds at every depth only when `flat`. `field` and `bar`
 * are the legend on screen. `bar` is null when no single bar gives the colours of the picture: a 2D transfer function,
 * changed tones, or another layer drawn over the gas (`overlaid`).
 */
export function frameView(viewer, overlaid = false) {
  const h = 2 * Number(viewer?.hVis?.());
  const view = { heightKpc: h > 0 ? h : null, flat: viewer?.projectionMode === "ortho", field: "", bar: null };
  const leg = viewer?.el?.querySelector?.(".v3d-leg");
  const barEl = leg?.querySelector(".bar");
  const f = viewer?.getFieldLegend?.();
  if (!f || !barEl || leg.hidden || barEl.hidden) return view;
  view.field = (leg.querySelector(".ttl")?.textContent || "").replace(/\s+/g, " ").trim();
  const fx = viewer.getPostFxState?.() || {};
  const recoloured = Object.entries(NEUTRAL_FX).some(([k, v]) => (fx[k] ?? v) !== v);
  if (overlaid || recoloured || viewer.getSceneSnapshot?.()?.transferFunction2dPreset) return view;
  const stops = [...barEl.style.background.matchAll(/rgb\((\d+), ?(\d+), ?(\d+)\) ([\d.]+)%/g)]
    .map(([, r, g, b, pct]) => [pct / 100, `rgb(${r},${g},${b})`]);
  view.bar = { lo: f.lo, hi: f.hi, isLog: Boolean(f.isLog), signed: Boolean(f.signed), stops };
  return view;
}

export function createStudioHostBridge(opts = {}) {
  const safeOpts = opts && typeof opts === "object" ? opts : {};
  const {
    getViewer = () => null,
    getStageEl = () => null,
    postToParent = () => {},
    isCancelled = () => false,
    beforeCapture = null,
    getWebGpuController = null,
    getAstroSplatController = null,
    getVoronoiOpacity = null,
    onCameraPreset = null,
    onAdaptiveQuality = null,
    isAllowedOrigin: isAllowedOriginOpt = null,
    expectedOrigin: expectedOriginOpt = undefined,
    exportPrefix = "halosight-3d",
    now = undefined,
  } = safeOpts;
  const safePost = typeof postToParent === "function" ? postToParent : () => {};
  const safeExportPrefix =
    (typeof exportPrefix === "string" ? exportPrefix : "halosight-3d")
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "halosight-3d";

  function sanitizeRequestId(raw) {
    if (typeof raw === "string") return raw.length <= 256 ? raw : null;
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    return null;
  }

  function isAllowedMessageEvent(ev) {
    if (!ev || typeof ev !== "object") return false;
    if (typeof window !== "undefined") {
      if (ev.source && ev.source !== window.parent && ev.source !== window) return false;
    }
    const origin = typeof ev.origin === "string" ? ev.origin : "";
    if (typeof isAllowedOriginOpt === "function") {
      try { return Boolean(isAllowedOriginOpt(origin, ev)); } catch { return false; }
    }
    if (typeof expectedOriginOpt === "string") {
      return expectedOriginOpt.length > 0 && origin === expectedOriginOpt;
    }
    if (typeof window !== "undefined" && window.location) {
      const expected = window.location.origin;
      if (typeof expected !== "string" || !expected) return false;
      const host = window.location.hostname;
      const isLoopbackHost =
        host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
      const isTauriParentOrigin =
        isLoopbackHost &&
        (origin === "tauri://localhost" ||
          origin === "http://tauri.localhost" ||
          origin === "https://tauri.localhost");
      return expected === "null"
        ? origin === "null"
        : origin === expected || isTauriParentOrigin;
    }
    return false;
  }

  let hostRenderPaused = false;
  let telemetryCachedRenderer = "";
  let parkedGasMix = null;
  let lastNonNoneLines = "all";
  let pendingHandsFreeConfig = null;
  let handsFreeStartGen = 0;
  let hfListenersBound = false;

  const onHeadCtlState = (ev) => {
    if (isCancelled()) return;
    const detail = ev?.detail;
    if (!detail || typeof detail !== "object") return;
    if (detail.active && pendingHandsFreeConfig) {
      const cfg = pendingHandsFreeConfig;
      pendingHandsFreeConfig = null;
      if (typeof window !== "undefined") {
        window.__cgsHeadCtl?.configure?.(cfg);
      }
    }
    const sens = finiteStarNum(detail.sensitivity);
    safePost({
      type: "cgs-handsfree-state",
      active: Boolean(detail.active),
      starting: Boolean(detail.starting),
      status: typeof detail.status === "string" ? detail.status : "",
      ctrl: typeof detail.ctrl === "string" ? detail.ctrl : "",
      error: typeof detail.error === "string" ? detail.error : null,
      sensitivity: sens !== null ? sens : undefined,
      mode: detail.mode === "window" || detail.mode === "orbit" ? detail.mode : undefined,
      invert: typeof detail.invert === "boolean" ? detail.invert : undefined,
      hands: typeof detail.hands === "boolean" ? detail.hands : undefined,
      preview: typeof detail.preview === "boolean" ? detail.preview : undefined,
    });
  };

  const onHeadCtlAction = (ev) => {
    if (isCancelled()) return;
    const action = ev?.detail?.action;
    if (action === "next" || action === "prev") {
      ev.preventDefault?.();
      safePost({ type: "cgs-step-sightline", delta: action === "next" ? 1 : -1 });
    }
  };

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    hfListenersBound = true;
    document.addEventListener("cgs:headctl-state", onHeadCtlState);
    document.addEventListener("cgs:headctl-action", onHeadCtlAction);
  }

  function stopHandsFreeInternal() {
    handsFreeStartGen++;
    pendingHandsFreeConfig = null;
    if (typeof window !== "undefined") {
      window.__cgsHeadCtl?.stop?.();
    }
    if (typeof document !== "undefined" && typeof document.getElementById === "function") {
      const headBtn = document.getElementById("v3-head");
      if (headBtn?.getAttribute?.("aria-pressed") === "true") {
        headBtn.setAttribute?.("aria-pressed", "false");
      }
    }
  }

  function disposeHandsFree() {
    stopHandsFreeInternal();
    if (hfListenersBound && typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      hfListenersBound = false;
      document.removeEventListener("cgs:headctl-state", onHeadCtlState);
      document.removeEventListener("cgs:headctl-action", onHeadCtlAction);
    }
  }

  async function triggerHandsFree() {
    if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
    const headBtn = document.getElementById("v3-head");
    if (!getViewer() || !headBtn) {
      safePost({
        type: "cgs-handsfree-state",
        active: false,
        starting: false,
        status: "3D stage is still initializing — try Hands-Free in a moment.",
        error: "3D stage is still initializing — try Hands-Free in a moment.",
      });
      return;
    }
    const wasActive = headBtn.getAttribute?.("aria-pressed") === "true";
    if (wasActive) {
      handsFreeStartGen++;
      if (typeof window !== "undefined") {
        window.__cgsHeadCtl?.stop?.();
      }
      if (headBtn.getAttribute?.("aria-pressed") === "true") headBtn.click?.();
      return;
    }
    const gen = ++handsFreeStartGen;
    const isTouchOnly =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches &&
      !window.matchMedia("(any-pointer: fine)").matches;
    if (!isTouchOnly) {
      if (typeof navigator === "undefined" || !navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== "function") {
        const msg = "Hands-Free requires webcam access (unavailable in this browser context).";
        safePost({ type: "cgs-handsfree-state", active: false, starting: false, status: msg, error: msg });
        return;
      }
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        if (isCancelled() || gen !== handsFreeStartGen) return;
        const hasCam = Array.isArray(devices) && devices.some((d) => d?.kind === "videoinput");
        if (!hasCam) {
          const msg = "No webcam detected — connect a camera to use Hands-Free head and hand tracking.";
          safePost({ type: "cgs-handsfree-state", active: false, starting: false, status: msg, error: msg });
          return;
        }
      } catch {
        if (isCancelled() || gen !== handsFreeStartGen) return;
        const msg = "Camera access unavailable — allow webcam permissions for Hands-Free tracking.";
        safePost({ type: "cgs-handsfree-state", active: false, starting: false, status: msg, error: msg });
        return;
      }
    }
    if (isCancelled() || gen !== handsFreeStartGen) return;
    headBtn.click?.();
  }

  function stripControlChars(s) {
    let out = "";
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      out += (c <= 0x1f || c === 0x7f) ? " " : s[i];
    }
    return out;
  }

  function hasControlChars(s) {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c <= 0x1f || c === 0x7f) return true;
    }
    return false;
  }

  function queryGpuRenderer() {
    if (telemetryCachedRenderer) return telemetryCachedRenderer;
    try {
      const gl = getViewer()?.renderer?.getContext?.();
      if (!gl || typeof gl.getParameter !== "function") return "WebGL2";
      let name = "";
      const dbg = typeof gl.getExtension === "function" ? gl.getExtension("WEBGL_debug_renderer_info") : null;
      if (dbg) {
        const unmasked = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL);
        if (typeof unmasked === "string" && unmasked.trim()) {
          name = stripControlChars(unmasked).trim().slice(0, 256);
        }
      }
      if (!name) {
        const fallback = gl.getParameter(gl.RENDERER);
        if (typeof fallback === "string" && fallback.trim()) {
          name = stripControlChars(fallback).trim().slice(0, 256);
        }
      }
      if (name) {
        telemetryCachedRenderer = name;
        return name;
      }
    } catch {
      // ignore WebGL renderer query error
    }
    return "WebGL2";
  }

  const telemetryTracker = createTelemetryTracker({
    emitIntervalMs: 250,
    idleGapMs: 500,
    windowSize: 16,
    now,
    canEmit: () =>
      !isCancelled() &&
      !hostRenderPaused &&
      (typeof document === "undefined" || !document.hidden),
    onEmit: (sample) => {
      const viewer = getViewer();
      const stageEl = getStageEl();
      const canvas = viewer?.canvas || stageEl?.querySelector?.("canvas") || null;
      const rawW = canvas ? Number(canvas.width) : Number(stageEl?.clientWidth);
      const rawH = canvas ? Number(canvas.height) : Number(stageEl?.clientHeight);
      safePost({
        type: "cgs:telemetry",
        fps: sample.fps,
        frameMs: sample.frameMs,
        frameIntervalMs: sample.frameIntervalMs,
        renderMs: sample.renderMs,
        continuous: sample.continuous,
        renderer: queryGpuRenderer(),
        width: Number.isFinite(rawW) && rawW >= 0 ? rawW : 0,
        height: Number.isFinite(rawH) && rawH >= 0 ? rawH : 0,
      });
    },
  });

  function emitTelemetrySample() {
    return telemetryTracker.emitSample();
  }

  function recordTelemetryFrame(renderMs = 0) {
    return telemetryTracker.recordFrame(renderMs);
  }

  function setTelemetrySubscribed(enabled) {
    return telemetryTracker.setSubscribed(enabled);
  }

  function onVisibilityChange() {
    if (typeof document !== "undefined" && document.hidden) {
      telemetryTracker.onVisibilityHidden();
    }
  }

  async function renderMovieFrameToParent(msg) {
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
      safePost({
        type: "cgs:movie-frame-result",
        requestId: null,
        error: "Invalid movie frame request",
      });
      return;
    }
    const requestId = sanitizeRequestId(msg.requestId);
    try {
      const viewer = getViewer();
      if (!viewer?.renderMovieFrame) throw new Error("Not available for this scale");
      const rawW = finiteStarNum(msg.width);
      const rawH = finiteStarNum(msg.height);
      const w = rawW !== null ? Math.round(rawW) : NaN;
      const h = rawH !== null ? Math.round(rawH) : NaN;
      if (!(Number.isFinite(w) && Number.isFinite(h) && w >= 16 && h >= 16 && w <= 3840 && h <= 2160)) {
        throw new Error("Frame size must be within 3840x2160");
      }
      if (msg.pose !== undefined && msg.pose !== null && (typeof msg.pose !== "object" || Array.isArray(msg.pose))) {
        throw new Error("Invalid camera pose");
      }
      const res = await viewer.renderMovieFrame(msg.pose, w, h);
      const out = res?.canvas;
      const dropped = res?.dropped;
      let buf;
      try {
        if (!out || typeof out.toBlob !== "function") {
          throw new Error("Movie frame canvas unavailable");
        }
        const blob = await new Promise((resolve, reject) => {
          out.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encoding failed"))), "image/png");
        });
        if (typeof blob?.arrayBuffer !== "function") {
          throw new Error("PNG encoding failed");
        }
        buf = await blob.arrayBuffer();
      } finally {
        if (out && out !== viewer?.canvas) {
          out.width = 0;
          out.height = 0;
        }
      }
      if (isCancelled()) return;
      const payload = {
        type: "cgs:movie-frame-result",
        requestId,
        png: buf,
        width: w,
        height: h,
        dropped,
      };
      if (typeof ArrayBuffer !== "undefined" && buf instanceof ArrayBuffer) {
        safePost(payload, [buf]);
      } else {
        safePost(payload);
      }
    } catch (err) {
      if (isCancelled()) return;
      safePost({
        type: "cgs:movie-frame-result",
        requestId,
        error: String(err?.message || err),
      });
    }
  }

  function capture3dFrameToParent(requestId) {
    if (isCancelled()) return;
    const reqId = sanitizeRequestId(requestId);
    const runCapture = () => {
      if (isCancelled()) return;
      const viewer = getViewer();
      const stageEl = getStageEl();
      const canvas = liveViewerCanvas(viewer);
      const cw = Number(canvas?.width);
      const ch = Number(canvas?.height);
      if (!canvas || !Number.isFinite(cw) || !Number.isFinite(ch) || cw <= 0 || ch <= 0) {
        safePost({
          type: "cgs:capture-frame-result",
          requestId: reqId,
          dataUrl: null,
          width: 0,
          height: 0,
        });
        return;
      }
      try {
        viewer?.drawNow?.();
        const baked =
          typeof viewer?.compositePostFxToCanvas === "function"
            ? viewer.compositePostFxToCanvas(canvas)
            : canvas;
        const vOp = typeof getVoronoiOpacity === "function" ? getVoronoiOpacity() : 0.85;
        const capCanvas = compositeStageOverlays(baked, {
          stageEl,
          webgpuCtrl: typeof getWebGpuController === "function" ? getWebGpuController() : null,
          astroSplatCtrl: typeof getAstroSplatController === "function" ? getAstroSplatController() : null,
          voronoiOpacity: vOp,
        });
        if (typeof capCanvas?.toDataURL !== "function") {
          throw new Error("Canvas export unavailable");
        }
        let dataUrl = capCanvas.toDataURL("image/png");
        if (typeof beforeCapture === "function") {
          const override = beforeCapture(capCanvas, dataUrl);
          if (typeof override === "string" && override.startsWith("data:image/")) dataUrl = override;
        }
        safePost({
          type: "cgs:capture-frame-result",
          requestId: reqId,
          dataUrl,
          width: cw,
          height: ch,
          view: frameView(viewer, capCanvas !== baked),
        });
      } catch (err) {
        console.warn("[studioHostBridge] cgs:capture-frame failed:", err);
        safePost({
          type: "cgs:capture-frame-result",
          requestId: reqId,
          dataUrl: null,
          width: 0,
          height: 0,
        });
      }
    };
    if (typeof setTimeout === "function") setTimeout(runCapture, 0);
    else runCapture();
  }

  function finiteStarNum(v) {
    if (v === null || v === undefined || typeof v === "boolean" || typeof v === "symbol") return null;
    if (typeof v === "object") return null;
    if (typeof v === "string" && v.trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function finiteVec3(arr, fallback) {
    if (
      Array.isArray(arr) &&
      arr.length >= 3 &&
      typeof arr[0] === "number" && Number.isFinite(arr[0]) &&
      typeof arr[1] === "number" && Number.isFinite(arr[1]) &&
      typeof arr[2] === "number" && Number.isFinite(arr[2]) &&
      (arr[0] * arr[0] + arr[1] * arr[1] + arr[2] * arr[2]) > 1e-12
    ) {
      return [arr[0], arr[1], arr[2]];
    }
    return fallback;
  }

  function syncPerspectiveNearPlane(cam, target) {
    if (!cam || cam.isOrthographicCamera || !cam.position) return;
    const tgt = target || { x: 0, y: 0, z: 0 };
    if (
      !Number.isFinite(cam.position.x) || !Number.isFinite(cam.position.y) || !Number.isFinite(cam.position.z) ||
      !Number.isFinite(tgt.x) || !Number.isFinite(tgt.y) || !Number.isFinite(tgt.z)
    ) return;
    const dist = Math.hypot(cam.position.x - tgt.x, cam.position.y - tgt.y, cam.position.z - tgt.z);
    if (!Number.isFinite(dist) || dist <= 0) return;
    if (cam.__baseNear === undefined && Number.isFinite(cam.near) && cam.near > 0) {
      cam.__baseNear = cam.near;
    }
    const baseNear = Number.isFinite(cam.__baseNear) && cam.__baseNear > 0 ? cam.__baseNear : 0.5;
    const farLimit = Math.max(1e-4, (Number.isFinite(cam.far) && cam.far > 0 ? cam.far : 20000) * 1e-4);
    const desiredNear = Math.min(baseNear, Math.max(1e-4, Math.min(farLimit, dist * 1e-3)));
    if (Math.abs((cam.near || 0) - desiredNear) > Math.max(1e-6, desiredNear * 0.05)) {
      cam.near = desiredNear;
      cam.updateProjectionMatrix?.();
    }
  }

  function applyStudioCameraPreset(rawPreset) {
    const viewer = getViewer();
    if (!viewer || typeof rawPreset !== "string") return false;
    const p = rawPreset.trim().toLowerCase();
    if (!p) return false;
    if (p === "face-on" || p === "edge-on" || p === "sightline" || p === "reset") {
      viewer.setPreset?.(p);
      safePost({ type: "cgs:camera-preset-applied", preset: p });
      return true;
    }
    const T = viewer.THREE;
    const cam = viewer.camera;
    const ctrl = viewer.controls;
    if (!T || !cam?.position || !cam?.up || !ctrl?.target) return false;
    const lvArr = finiteVec3(viewer.frame?.Lhat || viewer.manifest?.galaxy?.Lhat, [0, 0, 1]);
    const xvArr = finiteVec3(viewer.frame?.xhat || viewer.manifest?.galaxy?.xhat, [1, 0, 0]);
    const yvArr = finiteVec3(viewer.frame?.yhat || viewer.manifest?.galaxy?.yhat, [0, 1, 0]);
    const Lv = new T.Vector3(...lvArr).normalize();
    const Xv = new T.Vector3(...xvArr).normalize();
    const Yv = new T.Vector3(...yvArr).normalize();
    const c0 = ctrl.target.clone();
    const rawH0 = finiteStarNum(viewer.manifest?.levels?.L0?.half_kpc);
    const h0 = rawH0 !== null && rawH0 > 0 ? rawH0 : 400;
    const rawR200c = finiteStarNum(viewer.frame?.R200c ?? viewer.manifest?.galaxy?.R200c_kpc);
    const r200c = rawR200c !== null && rawR200c > 0 ? rawR200c : h0 * 0.5;
    let dir = cam.position.clone().sub(c0);
    if (!Number.isFinite(dir.lengthSq()) || dir.lengthSq() < 1e-6) dir.set(0.3, 0.3, 0.9).normalize();
    else dir.normalize();
    let dist = cam.position.distanceTo(c0);
    if (!Number.isFinite(dist) || dist <= 0) dist = Math.max(0.4, h0 * 2.0);
    let up = cam.up.clone();
    if (!Number.isFinite(up.lengthSq()) || up.lengthSq() < 1e-12) up.set(0, 1, 0);
    else up.normalize();
    const orthoBaseTop = Number.isFinite(cam.top) && cam.top > 0 ? cam.top : h0 * 0.5;
    const minZoom = Number.isFinite(ctrl.minZoom) && ctrl.minZoom > 0 ? ctrl.minZoom : 0.05;
    const maxZoom = Number.isFinite(ctrl.maxZoom) && ctrl.maxZoom >= minZoom ? ctrl.maxZoom : Math.max(minZoom, 200);
    const minDist = Number.isFinite(ctrl.minDistance) && ctrl.minDistance > 0 ? ctrl.minDistance : 0.4;
    if (p === "iso") {
      const elev = (35.264 * Math.PI) / 180;
      const az = (45 * Math.PI) / 180;
      dir = Lv.clone().multiplyScalar(Math.sin(elev))
        .addScaledVector(Xv, Math.cos(elev) * Math.cos(az))
        .addScaledVector(Yv, Math.cos(elev) * Math.sin(az)).normalize();
      up = Lv.clone().addScaledVector(dir, -Lv.dot(dir));
      up = up.lengthSq() > 1e-8 ? up.normalize() : Yv.clone();
    } else if (p === "zoom-core") {
      const rawCore = finiteStarNum(viewer.manifest?.levels?.L2?.half_kpc);
      const coreHalf = rawCore !== null && rawCore > 0 ? rawCore : h0 * 0.0625;
      dist = Math.max(minDist, coreHalf * 2.2);
      if (cam.isOrthographicCamera) {
        cam.zoom = Math.max(minZoom, Math.min(maxZoom, orthoBaseTop / Math.max(1e-4, coreHalf * 0.85)));
        cam.updateProjectionMatrix?.();
      }
    } else if (p === "virial-r200c") {
      dist = Math.max(minDist, r200c * 2.4);
      if (cam.isOrthographicCamera) {
        cam.zoom = Math.max(minZoom, Math.min(maxZoom, orthoBaseTop / Math.max(1e-4, r200c * 1.1)));
        cam.updateProjectionMatrix?.();
      }
    } else if (p === "wide-halo") {
      dist = Math.max(minDist, h0 * 2.6);
      if (cam.isOrthographicCamera) {
        cam.zoom = Math.max(minZoom, Math.min(maxZoom, orthoBaseTop / Math.max(1e-4, h0 * 1.3)));
        cam.updateProjectionMatrix?.();
      }
    } else {
      return false;
    }
    cam.position.copy(c0).addScaledVector(dir, dist);
    cam.up.copy(up);
    syncPerspectiveNearPlane(cam, c0);
    cam.lookAt(c0);
    ctrl.update?.();
    viewer.render?.();
    safePost({ type: "cgs:camera-preset-applied", preset: p });
    safePost({ type: "cgs:camera-pose-changed", pose: viewer.getCameraPose?.() });
    return true;
  }

  function applyStudioCameraStep(step) {
    const viewer = getViewer();
    if (!step || typeof step !== "object" || !viewer?.THREE || !viewer?.camera?.position || !viewer?.camera?.up || !viewer?.controls?.target) {
      return false;
    }
    const T = viewer.THREE;
    const cam = viewer.camera;
    const ctrl = viewer.controls;
    const kind = step.kind;
    if (kind !== "orbit" && kind !== "pan" && kind !== "zoom") return false;
    const clampNum = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const off = cam.position.clone().sub(ctrl.target);

    if (kind === "orbit") {
      if (step.dAzimuthDeg !== undefined && step.dAzimuthDeg !== null && finiteStarNum(step.dAzimuthDeg) === null) return false;
      if (step.dElevationDeg !== undefined && step.dElevationDeg !== null && finiteStarNum(step.dElevationDeg) === null) return false;
      const dAz = (clampNum(finiteStarNum(step.dAzimuthDeg) ?? 0, -3600, 3600) * Math.PI) / 180;
      const dEl = (clampNum(finiteStarNum(step.dElevationDeg) ?? 0, -3600, 3600) * Math.PI) / 180;
      const r = off.length();
      if (!Number.isFinite(r)) return false;
      if (r > 1e-8) {
        const upAxis = Number.isFinite(cam.up.lengthSq()) && cam.up.lengthSq() > 1e-8 ? cam.up.clone().normalize() : new T.Vector3(0, 1, 0);
        if (dAz !== 0) off.applyAxisAngle(upAxis, -dAz);
        if (dEl !== 0) {
          const offDir = off.clone().multiplyScalar(1 / r);
          const polar = Math.acos(clampNum(offDir.dot(upAxis), -1, 1));
          const nextPolar = clampNum(polar - dEl, 0.02, Math.PI - 0.02);
          const actualEl = polar - nextPolar;
          if (Math.abs(actualEl) > 1e-8) {
            const elevAxis = new T.Vector3().crossVectors(off, upAxis);
            if (elevAxis.lengthSq() < 1e-8) {
              elevAxis.crossVectors(
                upAxis,
                Math.abs(upAxis.x) < 0.9 ? new T.Vector3(1, 0, 0) : new T.Vector3(0, 0, 1),
              );
            }
            elevAxis.normalize();
            off.applyAxisAngle(elevAxis, actualEl);
          }
        }
        cam.position.copy(ctrl.target).add(off);
      }
    } else if (kind === "pan") {
      if (step.dx !== undefined && step.dx !== null && finiteStarNum(step.dx) === null) return false;
      if (step.dy !== undefined && step.dy !== null && finiteStarNum(step.dy) === null) return false;
      const dx = clampNum(finiteStarNum(step.dx) ?? 0, -1e6, 1e6);
      const dy = clampNum(finiteStarNum(step.dy) ?? 0, -1e6, 1e6);
      const len = off.length();
      if (!Number.isFinite(len)) return false;
      const dist = Math.max(1e-3, len);
      cam.updateMatrixWorld?.();
      let right = new T.Vector3(1, 0, 0);
      let up = new T.Vector3(0, 1, 0);
      if (cam.matrixWorld?.elements && cam.matrixWorld.elements.length >= 7) {
        const e = cam.matrixWorld.elements;
        if (Number.isFinite(e[0]) && Number.isFinite(e[1]) && Number.isFinite(e[2])) {
          const rCand = new T.Vector3(e[0], e[1], e[2]);
          if (rCand.lengthSq() > 1e-12) right = rCand.normalize();
        }
        if (Number.isFinite(e[4]) && Number.isFinite(e[5]) && Number.isFinite(e[6])) {
          const uCand = new T.Vector3(e[4], e[5], e[6]);
          if (uCand.lengthSq() > 1e-12) up = uCand.normalize();
        }
      }
      const delta = right.multiplyScalar(dx * dist).addScaledVector(up, dy * dist);
      cam.position.addScaledVector(delta, 1);
      ctrl.target.addScaledVector(delta, 1);
    } else if (kind === "zoom") {
      const factor = finiteStarNum(step.factor);
      if (factor === null || factor <= 0) return false;
      if (cam.isOrthographicCamera) {
        const minZoom = Number.isFinite(ctrl.minZoom) && ctrl.minZoom > 0 ? ctrl.minZoom : 0.05;
        const maxZoom = Number.isFinite(ctrl.maxZoom) && ctrl.maxZoom >= minZoom ? ctrl.maxZoom : Math.max(minZoom, 200);
        const curZoom = Number.isFinite(cam.zoom) && cam.zoom > 0 ? cam.zoom : 1;
        cam.zoom = clampNum(curZoom / factor, minZoom, maxZoom);
        cam.updateProjectionMatrix?.();
      } else {
        const minDist = Number.isFinite(ctrl.minDistance) && ctrl.minDistance > 0 ? ctrl.minDistance : 0.1;
        const maxDist = Number.isFinite(ctrl.maxDistance) && ctrl.maxDistance > minDist ? ctrl.maxDistance : 1e6;
        const len = off.length();
        if (!Number.isFinite(len)) return false;
        const nextDist = clampNum(len * factor, minDist, maxDist);
        if (off.lengthSq() > 1e-8) {
          off.normalize().multiplyScalar(nextDist);
          cam.position.copy(ctrl.target).addScaledVector(off, 1);
        }
        syncPerspectiveNearPlane(cam, ctrl.target);
      }
    }

    cam.lookAt(ctrl.target);
    ctrl.update?.();
    viewer.render?.();
    safePost({ type: "cgs:camera-pose-changed", pose: viewer.getCameraPose?.() });
    return true;
  }

  function handleStudioMessage(msg, ev) {
    if (ev !== undefined && !isAllowedMessageEvent(ev)) return false;
    if (!msg || typeof msg !== "object" || Array.isArray(msg) || typeof msg.type !== "string" || !msg.type || isCancelled()) {
      return false;
    }
    const viewer = getViewer();

    if (msg.type === "cgs:renderStudio" || msg.type === "cgs:render-studio") {
      if (msg.state && typeof msg.state === "object" && !Array.isArray(msg.state)) {
        viewer?.applyRenderStudio?.(msg.state);
      }
      return true;
    }
    if (msg.type === "cgs:set-transfer-function-2d" || msg.type === "cgs:tf2d") {
      viewer?.setTransferFunction2D?.(msg);
      return true;
    }
    if (msg.type === "cgs:postfx" || msg.type === "cgs-unified3d-postfx") {
      viewer?.setPostFx?.(msg);
      return true;
    }
    if (msg.type === "cgs:clip") {
      viewer?.setClipPlanes?.(msg);
      return true;
    }
    if (msg.type === "cgs:camera") {
      viewer?.setCameraControls?.(msg);
      if (msg.reset) {
        if (typeof onCameraPreset === "function") onCameraPreset("reset");
        else applyStudioCameraPreset("reset");
      } else if (typeof msg.bookmark === "string" && msg.bookmark.trim()) {
        if (typeof onCameraPreset === "function") onCameraPreset(msg.bookmark);
        else applyStudioCameraPreset(msg.bookmark);
      }
      return true;
    }
    if (msg.type === "cgs:camera-preset") {
      if (typeof msg.preset === "string" && msg.preset.trim()) {
        if (typeof onCameraPreset === "function") onCameraPreset(msg.preset, msg);
        else applyStudioCameraPreset(msg.preset);
      }
      return true;
    }
    if (msg.type === "cgs:camera-step") {
      return applyStudioCameraStep(msg);
    }
    if (msg.type === "cgs:set-species" && typeof msg.species === "string") {
      const sp = msg.species.trim();
      if (sp && sp.length <= 128 && !hasControlChars(sp) && viewer?.setSpecies) {
        try {
          Promise.resolve(viewer.setSpecies(sp, { nonBlocking: true })).catch(() => {});
        } catch {
          // ignore synchronous setSpecies error
        }
      }
      return true;
    }
    if (msg.type === "cgs:set-star-render") {
      const patch = {};
      if (typeof msg.on === "boolean") patch.on = msg.on;
      if (typeof msg.dust === "boolean") patch.dust = msg.dust;
      if (typeof msg.dustLaw === "string" && msg.dustLaw.length > 0 && msg.dustLaw.length <= 64) {
        patch.dustLaw = msg.dustLaw;
      }
      const dustStrength = finiteStarNum(msg.dustStrength ?? msg.dustOpacity);
      if (dustStrength !== null) patch.dustStrength = dustStrength;
      const mix = finiteStarNum(msg.mix ?? msg.starMix);
      if (mix !== null) patch.mix = mix;
      const gasMix = finiteStarNum(msg.gasMix);
      if (gasMix !== null) patch.gasMix = gasMix;
      const mu0 = finiteStarNum(msg.mu0 ?? msg.starMu0);
      if (mu0 !== null) patch.mu0 = mu0;
      const qVal = finiteStarNum(msg.Q);
      if (qVal !== null) patch.Q = qVal;
      const satVal = finiteStarNum(msg.sat);
      if (satVal !== null) patch.sat = satVal;
      const crispness = finiteStarNum(msg.crispness ?? msg.starCrispness);
      if (crispness !== null) patch.crispness = crispness;
      const pointSize = finiteStarNum(msg.pointSize ?? msg.starPointSize);
      if (pointSize !== null) patch.pointSize = pointSize;
      const bloomStrength = finiteStarNum(msg.bloomStrength ?? msg.starBloom);
      if (bloomStrength !== null) patch.bloomStrength = bloomStrength;
      if (Object.keys(patch).length > 0) viewer?.setStars?.(patch);
      return true;
    }
    if (msg.type === "cgs:set-depth-bounds") {
      const rawS = finiteStarNum(msg.startFrac)
        ?? finiteStarNum(msg.near)
        ?? (Array.isArray(msg.bounds) ? finiteStarNum(msg.bounds[0]) : null)
        ?? 0;
      const rawE = finiteStarNum(msg.endFrac)
        ?? finiteStarNum(msg.far)
        ?? (Array.isArray(msg.bounds) ? finiteStarNum(msg.bounds[1]) : null)
        ?? 1;
      const cs = Math.max(0, Math.min(1, rawS));
      const ce = Math.max(0, Math.min(1, rawE));
      viewer?.setDepthBounds?.(Math.min(cs, ce), Math.max(cs, ce));
      return true;
    }
    if (msg.type === "cgs:set-projection") {
      if (typeof msg.mode === "string" && msg.mode.trim()) viewer?.setProjectionMode?.(msg.mode);
      const fov = finiteStarNum(msg.fov);
      if (fov !== null) viewer?.setFov?.(fov);
      return true;
    }
    if (msg.type === "cgs:set-fov") {
      const fov = finiteStarNum(msg.fov);
      if (fov !== null) viewer?.setFov?.(fov);
      return true;
    }
    if (msg.type === "cgs:colorbar-autorange") {
      viewer?.setColorbarAutoRange?.({
        auto: msg.auto,
        sigmaClip: msg.sigmaClip,
        smooth: msg.smooth,
        snap: msg.snap,
      });
      return true;
    }
    if (msg.type === "cgs-set-orbit" && typeof msg.value === "boolean") {
      if (typeof viewer?.setOrbit === "function") {
        viewer.setOrbit(msg.value);
      } else {
        const orbBtn = typeof document !== "undefined" && typeof document.getElementById === "function"
          ? document.getElementById("v3-orbit")
          : null;
        if (orbBtn && (orbBtn.getAttribute?.("aria-pressed") === "true") !== msg.value) orbBtn.click?.();
      }
      return true;
    }
    if (msg.type === "cgs-toggle-layer") {
      if (msg.layer === "gas" && typeof msg.value === "boolean") {
        if (msg.value) {
          const restoreMix = parkedGasMix !== null && parkedGasMix > 0 ? parkedGasMix : 0.85;
          parkedGasMix = null;
          viewer?.setStars?.({ gasMix: restoreMix });
        } else {
          const curMix = viewer?.getSceneSnapshot?.()?.layers?.gasMix;
          if (typeof curMix === "number" && Number.isFinite(curMix) && curMix > 0) parkedGasMix = curMix;
          viewer?.setStars?.({ gasMix: 0 });
        }
      } else if (msg.layer === "stars" && typeof msg.value === "boolean") {
        viewer?.setStars?.({ on: msg.value });
      } else if (msg.layer === "dust" && typeof msg.value === "boolean") {
        viewer?.setStars?.({ dust: msg.value });
      } else if (msg.layer === "dustLaw" && typeof msg.value === "string" && msg.value.length > 0 && msg.value.length <= 64) {
        viewer?.setStars?.({ dustLaw: msg.value });
      } else if (msg.layer === "dustOpacity" || msg.layer === "dustStrength") {
        const val = finiteStarNum(msg.value);
        if (val !== null) viewer?.setStars?.({ dustStrength: val });
      } else if (msg.layer === "starMix") {
        const val = finiteStarNum(msg.value);
        if (val !== null) viewer?.setStars?.({ mix: val });
      } else if (msg.layer === "starMu0") {
        const val = finiteStarNum(msg.value);
        if (val !== null) viewer?.setStars?.({ mu0: val });
      } else if (msg.layer === "starCrispness") {
        const val = finiteStarNum(msg.value);
        if (val !== null) viewer?.setStars?.({ crispness: val });
      } else if (msg.layer === "starPointSize") {
        const val = finiteStarNum(msg.value);
        if (val !== null) viewer?.setStars?.({ pointSize: val });
      } else if (msg.layer === "starBloom") {
        const val = finiteStarNum(msg.value);
        if (val !== null) viewer?.setStars?.({ bloomStrength: val });
      } else if (msg.layer === "virialShell" && typeof msg.value === "boolean") {
        viewer?.setGuides?.({ ring: msg.value });
      } else if (msg.layer === "sightline" && typeof msg.value === "boolean") {
        if (viewer?.linesMode && viewer.linesMode !== "none") lastNonNoneLines = viewer.linesMode;
        viewer?.setLines?.(msg.value ? lastNonNoneLines : "none");
      }
      return true;
    }
    if (msg.type === "cgs:export-cube") {
      let cube = null;
      try {
        cube = !viewer ? { error: "The 3D view is still loading" }
          : typeof viewer.getExportCube === "function" ? viewer.getExportCube() : { error: "Not available for this scale" };
      } catch (err) {
        cube = { error: String(err?.message || err) };
      }
      safePost({ type: "cgs:export-cube-result", requestId: sanitizeRequestId(msg.requestId), cube });
      return true;
    }
    if (msg.type === "cgs:camera-pose") {
      let pose = null;
      try { pose = viewer?.getCameraPose ? viewer.getCameraPose() : null; } catch { pose = null; }
      safePost({ type: "cgs:camera-pose-result", requestId: sanitizeRequestId(msg.requestId), pose });
      return true;
    }
    if (msg.type === "cgs:movie-frame") {
      void renderMovieFrameToParent(msg);
      return true;
    }
    if (msg.type === "cgs:movie-end") {
      try { viewer?.endMovie?.(); } catch (err) { console.warn("[studioHostBridge] cgs:movie-end failed:", err); }
      safePost({ type: "cgs:movie-end-result", requestId: sanitizeRequestId(msg.requestId) });
      return true;
    }
    if (msg.type === "cgs:capture-frame") {
      capture3dFrameToParent(msg.requestId ?? null);
      return true;
    }
    if (msg.type === "cgs:set-adaptive-quality") {
      if (typeof document !== "undefined" && document.documentElement?.dataset) {
        if (typeof msg.deviceTier === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(msg.deviceTier)) {
          document.documentElement.dataset.adaptiveTier = msg.deviceTier;
        }
        const tFps = finiteStarNum(msg.targetFps);
        if (tFps === 24 || tFps === 30 || tFps === 60) {
          document.documentElement.dataset.adaptiveTargetFps = String(tFps);
        }
        if (msg.backend === "webgpu" || msg.backend === "webgl2") {
          document.documentElement.dataset.adaptiveBackend = msg.backend;
        }
      }
      viewer?.setAdaptiveQuality?.(msg);
      if (typeof onAdaptiveQuality === "function") onAdaptiveQuality(msg);
      return true;
    }
    if (msg.type === "cgs:telemetry-subscribe") {
      setTelemetrySubscribed(Boolean(msg.enabled));
      return true;
    }
    if (msg.type === "cgs-toggle-handsfree") {
      void triggerHandsFree();
      return true;
    }
    if (msg.type === "cgs-handsfree-config") {
      const cfg = msg.config !== undefined ? msg.config : msg;
      if (cfg && typeof cfg === "object" && !Array.isArray(cfg)) {
        const merged = {};
        if (pendingHandsFreeConfig) {
          for (const k of Object.keys(pendingHandsFreeConfig)) {
            merged[k] = pendingHandsFreeConfig[k];
          }
        }
        for (const k of Object.keys(cfg)) {
          if (k === "__proto__" || k === "constructor" || k === "prototype" || k === "type") continue;
          merged[k] = cfg[k];
        }
        pendingHandsFreeConfig = merged;
        if (typeof window !== "undefined") {
          window.__cgsHeadCtl?.configure?.(pendingHandsFreeConfig);
        }
      }
      return true;
    }
    if (msg.type === "cgs-handsfree-recenter") {
      if (typeof window !== "undefined") {
        window.__cgsHeadCtl?.recenter?.();
      }
      viewer?.setPreset?.("reset");
      return true;
    }
    if (msg.type === "cgs-handsfree-stop") {
      stopHandsFreeInternal();
      safePost({ type: "cgs-handsfree-state", active: false, starting: false, status: "", error: null });
      return true;
    }
    if (msg.type === "cgs:set-render-paused") {
      hostRenderPaused = Boolean(msg.paused);
      if (hostRenderPaused) {
        stopHandsFreeInternal();
      }
      try { viewer?.setRenderPaused?.(hostRenderPaused); } catch { /* ignore */ }
      if (!hostRenderPaused) {
        telemetryTracker.notifyUnpaused();
      }
      return true;
    }
    if (msg.type === "cgs-export-png") {
      const stageEl = getStageEl();
      const canvas = viewer?.canvas || stageEl?.querySelector?.("canvas") || null;
      const cw = Number(canvas?.width);
      const ch = Number(canvas?.height);
      if (canvas && Number.isFinite(cw) && Number.isFinite(ch) && cw > 0 && ch > 0 && typeof document !== "undefined" && typeof document.createElement === "function") {
        try {
          viewer?.drawNow?.();
          const baked =
            typeof viewer?.compositePostFxToCanvas === "function"
              ? viewer.compositePostFxToCanvas(canvas)
              : canvas;
          const vOp = typeof getVoronoiOpacity === "function" ? getVoronoiOpacity() : 0.85;
          const exportSrc = compositeStageOverlays(baked, {
            stageEl,
            webgpuCtrl: typeof getWebGpuController === "function" ? getWebGpuController() : null,
            astroSplatCtrl: typeof getAstroSplatController === "function" ? getAstroSplatController() : null,
            voronoiOpacity: vOp,
          });
          if (typeof exportSrc?.toDataURL !== "function") throw new Error("Canvas export unavailable");
          const dataUrl = exportSrc.toDataURL("image/png");
          if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/png;")) {
            throw new Error("Invalid PNG export data URL");
          }
          const a = document.createElement("a");
          a.href = dataUrl;
          a.download = `${safeExportPrefix}-${Date.now()}.png`;
          a.click?.();
        } catch (e) {
          console.warn("PNG export failed:", e);
        }
      }
      return true;
    }
    return false;
  }

  return {
    handleStudioMessage,
    recordTelemetryFrame,
    setTelemetrySubscribed,
    onVisibilityChange,
    capture3dFrameToParent,
    renderMovieFrameToParent,
    emitTelemetrySample,
    disposeHandsFree,
  };
}

export function renderUnified3dEmptyState(root, reason, title, body) {
  if (!root) return;
  root.textContent = "";
  const doc = root.ownerDocument || (typeof document !== "undefined" ? document : null);
  if (!doc || typeof doc.createElement !== "function") return;
  const wrap = doc.createElement("div");
  wrap.className = "v3d-empty-state";
  wrap.setAttribute("role", "status");
  wrap.setAttribute("aria-live", "polite");
  if (wrap.dataset) wrap.dataset.emptyReason = String(reason ?? "");
  const card = doc.createElement("div");
  card.className = "v3d-empty-card";
  const h = doc.createElement("h2");
  h.className = "v3d-empty-title";
  h.textContent = String(title ?? "");
  const p = doc.createElement("p");
  p.className = "v3d-empty-body";
  p.textContent = String(body ?? "");
  if (typeof card.append === "function") {
    card.append(h, p);
  } else {
    card.appendChild(h);
    card.appendChild(p);
  }
  wrap.appendChild(card);
  root.appendChild(wrap);
}

/**
 * Inspect a mounted viewer and render the portal empty state + parent notification
 * when 3D cannot render (missing WebGL2, dependency load failure, or missing manifest).
 */
export function applyUnified3dEmptyState(viewer, opts = {}) {
  const safeOpts = opts && typeof opts === "object" ? opts : {};
  const {
    root = null,
    docEl = typeof document !== "undefined" ? document.documentElement : null,
    isEmbeddedStudio = false,
    mode = "hosted",
    snapshot = "local-hdf5",
    halfKpc = 200,
    postToParent = () => {},
  } = safeOpts;
  const safePost = typeof postToParent === "function" ? postToParent : () => {};

  const vMessage =
    typeof viewer?.message === "string" && viewer.message.trim() ? viewer.message.trim() : "";

  if (!viewer || viewer.webgl2 === false) {
    const isDependencyFailure =
      viewer?.reason === "dependency-error" ||
      (/three\.js|cdn\.jsdelivr\.net|orbitcontrols/i.test(vMessage) && !/webgl2/i.test(vMessage));

    if (isDependencyFailure) {
      if (docEl?.dataset) {
        delete docEl.dataset.webglMissing;
        docEl.dataset.viewportEmpty = "1";
      }
      const body =
        vMessage ||
        (isEmbeddedStudio
          ? "Could not load 3D dependencies. Spectra and 2D Maps still work."
          : "Could not load 3D dependencies.");
      renderUnified3dEmptyState(root, "dependency-error", "3D View failed to load", body);
      safePost({
        type: "cgs-unified3d-ready",
        mode,
        webgl2: true,
        hasVolumeData: false,
        voronoiCapable: false,
        reason: "dependency-error",
        message: body,
        snapshot,
        halfKpc,
      });
    } else {
      if (docEl?.dataset) {
        docEl.dataset.webglMissing = "1";
        delete docEl.dataset.viewportEmpty;
      }
      const body =
        vMessage ||
        (isEmbeddedStudio
          ? "This browser does not provide WebGL2. Spectra and 2D Maps still work."
          : "This browser does not provide WebGL2.");
      renderUnified3dEmptyState(root, "no-webgl", "3D View needs WebGL2", body);
      safePost({
        type: "cgs-unified3d-ready",
        mode,
        webgl2: false,
        hasVolumeData: false,
        voronoiCapable: false,
        reason: "no-webgl",
        message: body,
        snapshot,
        halfKpc,
      });
    }
    return true;
  }

  if (docEl?.dataset) {
    delete docEl.dataset.webglMissing;
  }
  if (!viewer.manifest) {
    if (docEl?.dataset) {
      docEl.dataset.viewportEmpty = "1";
    }
    const rawMsg = root?.querySelector?.(".v3d-msg")?.textContent?.trim() || "";
    // 409: the server holds no opened file (it was restarted since)
    const existingMsg = mode === "local" && /HTTP 409/.test(rawMsg) ? "This file is no longer open. Open it again." : rawMsg;
    const body =
      existingMsg ||
      (isEmbeddedStudio
        ? "3D volume data is unavailable for this object. Spectra and 2D Maps still work."
        : "3D volume data is unavailable for this object.");
    renderUnified3dEmptyState(root, "no-data", "No 3D volume data", body);
    safePost({
      type: "cgs-unified3d-ready",
      mode,
      webgl2: true,
      hasVolumeData: false,
      voronoiCapable: false,
      reason: "no-data",
      message: body,
      snapshot,
      halfKpc,
    });
    return true;
  }

  if (docEl?.dataset) {
    delete docEl.dataset.viewportEmpty;
  }
  return false;
}
