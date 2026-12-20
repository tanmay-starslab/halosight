// Shared Render Studio, offline movie, cube export, frame capture, and telemetry
// postMessage bridge for hosted 3D iframe shells (portals/local3d/index.html).

export function compositeStageOverlays(baseCanvas, opts = {}) {
  if (!baseCanvas || baseCanvas.width <= 0 || baseCanvas.height <= 0) return baseCanvas;
  const {
    stageEl = null,
    webgpuCtrl = null,
    webgpuActive = undefined,
    astroSplatCtrl = null,
    voronoiCanvas = null,
    voronoiOpacity = 0.85,
    includeVoronoi = true,
  } = opts;

  const isVisibleCanvas = (el) => {
    if (!el || el === baseCanvas) return false;
    if (el.hidden) return false;
    if (el.style?.display === "none") return false;
    return Number(el.width) > 0 && Number(el.height) > 0;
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
    Number(vCanvas.width) > 0 &&
    Number(vCanvas.height) > 0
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
      const blend = wgpuCanvas.style?.mixBlendMode;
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
      const blend = splatCanvas.style?.mixBlendMode;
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
  const emitIntervalMs =
    Number.isFinite(Number(opts.emitIntervalMs)) && Number(opts.emitIntervalMs) > 0
      ? Number(opts.emitIntervalMs)
      : 250;
  const idleGapMs =
    Number.isFinite(Number(opts.idleGapMs)) && Number(opts.idleGapMs) > 0
      ? Number(opts.idleGapMs)
      : 500;
  const windowSize =
    Number.isInteger(opts.windowSize) && opts.windowSize > 0
      ? opts.windowSize
      : 16;
  const nowFn =
    typeof opts.now === "function"
      ? opts.now
      : () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());
  const canEmit = typeof opts.canEmit === "function" ? opts.canEmit : () => true;
  const onEmit = typeof opts.onEmit === "function" ? opts.onEmit : () => {};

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
    if (lastFrameTs > 0) {
      const dt = now - lastFrameTs;
      if (dt >= idleGapMs) {
        // Clear stale sliding-window samples after an idle pause in on-demand rendering.
        deltas = [];
        renderDurations = [];
        lastEmitTs = now;
      } else if (dt > 0.25) {
        deltas.push(dt);
        if (deltas.length > windowSize) deltas.shift();
      }
    }
    lastFrameTs = now;

    if (Number.isFinite(renderMs) && renderMs >= 0 && renderMs < 5000) {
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
    lastEmitTs = nowFn();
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
      lastEmitTs = nowFn();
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

export function createStudioHostBridge(opts = {}) {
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
    exportPrefix = "halosight-3d",
    now = undefined,
  } = opts;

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
      window.__cgsHeadCtl?.configure?.(cfg);
    }
    postToParent({
      type: "cgs-handsfree-state",
      active: Boolean(detail.active),
      starting: Boolean(detail.starting),
      status: typeof detail.status === "string" ? detail.status : "",
      ctrl: typeof detail.ctrl === "string" ? detail.ctrl : "",
      error: typeof detail.error === "string" ? detail.error : null,
      sensitivity: Number.isFinite(Number(detail.sensitivity)) ? Number(detail.sensitivity) : undefined,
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
      ev.preventDefault();
      postToParent({ type: "cgs-step-sightline", delta: action === "next" ? 1 : -1 });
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
    if (typeof document !== "undefined") {
      const headBtn = document.getElementById("v3-head");
      if (headBtn?.getAttribute("aria-pressed") === "true") {
        headBtn.setAttribute("aria-pressed", "false");
      }
    }
  }

  function disposeHandsFree() {
    stopHandsFreeInternal();
    if (hfListenersBound && typeof document !== "undefined") {
      hfListenersBound = false;
      document.removeEventListener("cgs:headctl-state", onHeadCtlState);
      document.removeEventListener("cgs:headctl-action", onHeadCtlAction);
    }
  }

  async function triggerHandsFree() {
    if (typeof document === "undefined") return;
    const headBtn = document.getElementById("v3-head");
    if (!getViewer() || !headBtn) {
      postToParent({
        type: "cgs-handsfree-state",
        active: false,
        starting: false,
        status: "3D stage is still initializing — try Hands-Free in a moment.",
        error: "3D stage is still initializing — try Hands-Free in a moment.",
      });
      return;
    }
    const wasActive = headBtn.getAttribute("aria-pressed") === "true";
    if (wasActive) {
      handsFreeStartGen++;
      window.__cgsHeadCtl?.stop?.();
      if (headBtn.getAttribute("aria-pressed") === "true") headBtn.click();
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
        postToParent({ type: "cgs-handsfree-state", active: false, starting: false, status: msg, error: msg });
        return;
      }
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        if (isCancelled() || gen !== handsFreeStartGen) return;
        const hasCam = Array.isArray(devices) && devices.some((d) => d.kind === "videoinput");
        if (!hasCam) {
          const msg = "No webcam detected — connect a camera to use Hands-Free head and hand tracking.";
          postToParent({ type: "cgs-handsfree-state", active: false, starting: false, status: msg, error: msg });
          return;
        }
      } catch {
        if (isCancelled() || gen !== handsFreeStartGen) return;
        const msg = "Camera access unavailable — allow webcam permissions for Hands-Free tracking.";
        postToParent({ type: "cgs-handsfree-state", active: false, starting: false, status: msg, error: msg });
        return;
      }
    }
    if (isCancelled() || gen !== handsFreeStartGen) return;
    headBtn.click();
  }

  function queryGpuRenderer() {
    if (telemetryCachedRenderer) return telemetryCachedRenderer;
    try {
      const gl = getViewer()?.renderer?.getContext?.();
      if (!gl) return "WebGL2";
      let name = "";
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      if (dbg) {
        const unmasked = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL);
        if (typeof unmasked === "string" && unmasked.trim()) {
          name = unmasked.trim();
        }
      }
      if (!name) {
        const fallback = gl.getParameter(gl.RENDERER);
        if (typeof fallback === "string" && fallback.trim()) {
          name = fallback.trim();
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
      const canvas = viewer?.canvas || stageEl?.querySelector("canvas") || null;
      postToParent({
        type: "cgs:telemetry",
        fps: sample.fps,
        frameMs: sample.frameMs,
        frameIntervalMs: sample.frameIntervalMs,
        renderMs: sample.renderMs,
        continuous: sample.continuous,
        renderer: queryGpuRenderer(),
        width: canvas ? canvas.width : (stageEl?.clientWidth || 0),
        height: canvas ? canvas.height : (stageEl?.clientHeight || 0),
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
    const requestId = msg.requestId ?? null;
    try {
      const viewer = getViewer();
      if (!viewer?.renderMovieFrame) throw new Error("Not available for this scale");
      const w = Math.round(Number(msg.width));
      const h = Math.round(Number(msg.height));
      if (!(w >= 16 && h >= 16 && w <= 3840 && h <= 2160)) {
        throw new Error("Frame size must be within 3840x2160");
      }
      const { canvas: out, dropped } = await viewer.renderMovieFrame(msg.pose, w, h);
      let buf;
      try {
        const blob = await new Promise((resolve, reject) => {
          out.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encoding failed"))), "image/png");
        });
        buf = await blob.arrayBuffer();
      } finally {
        if (out && out !== viewer?.canvas) {
          out.width = 0;
          out.height = 0;
        }
      }
      postToParent(
        {
          type: "cgs:movie-frame-result",
          requestId,
          png: buf,
          width: w,
          height: h,
          dropped,
        },
        [buf],
      );
    } catch (err) {
      postToParent({
        type: "cgs:movie-frame-result",
        requestId,
        error: String(err?.message || err),
      });
    }
  }

  function capture3dFrameToParent(requestId) {
    if (isCancelled()) return;
    const runCapture = () => {
      if (isCancelled()) return;
      const viewer = getViewer();
      const stageEl = getStageEl();
      const canvas = viewer?.canvas || stageEl?.querySelector("canvas") || null;
      if (!canvas || canvas.width <= 0 || canvas.height <= 0) {
        postToParent({
          type: "cgs:capture-frame-result",
          requestId,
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
        let dataUrl = capCanvas.toDataURL("image/png");
        if (typeof beforeCapture === "function") {
          const override = beforeCapture(capCanvas, dataUrl);
          if (typeof override === "string" && override.length > 0) dataUrl = override;
        }
        const uWin = viewer?.uniforms?.uWin?.value;
        const fieldRange =
          uWin && Number.isFinite(uWin.x) && Number.isFinite(uWin.y) && uWin.y > uWin.x
            ? [Number(uWin.x), Number(uWin.y)]
            : undefined;
        postToParent({
          type: "cgs:capture-frame-result",
          requestId,
          dataUrl,
          width: canvas.width,
          height: canvas.height,
          fieldRange,
        });
      } catch (err) {
        console.warn("[studioHostBridge] cgs:capture-frame failed:", err);
        postToParent({
          type: "cgs:capture-frame-result",
          requestId,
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
    return (v !== null && v !== undefined && v !== "" && typeof v !== "boolean" && Number.isFinite(Number(v)))
      ? Number(v)
      : null;
  }

  function syncPerspectiveNearPlane(cam, target) {
    if (!cam || cam.isOrthographicCamera || !cam.position) return;
    const tgt = target || { x: 0, y: 0, z: 0 };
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
    if (!viewer) return false;
    const p = String(rawPreset || "").trim().toLowerCase();
    if (!p) return false;
    if (p === "face-on" || p === "edge-on" || p === "sightline" || p === "reset") {
      viewer.setPreset?.(p);
      postToParent({ type: "cgs:camera-preset-applied", preset: p });
      return true;
    }
    const T = viewer.THREE;
    const cam = viewer.camera;
    const ctrl = viewer.controls;
    if (!T || !cam || !ctrl) return false;
    const lvArr = viewer.frame?.Lhat || viewer.manifest?.galaxy?.Lhat || [0, 0, 1];
    const xvArr = viewer.frame?.xhat || viewer.manifest?.galaxy?.xhat || [1, 0, 0];
    const yvArr = viewer.frame?.yhat || viewer.manifest?.galaxy?.yhat || [0, 1, 0];
    const Lv = new T.Vector3(...lvArr).normalize();
    const Xv = new T.Vector3(...xvArr).normalize();
    const Yv = new T.Vector3(...yvArr).normalize();
    const c0 = ctrl.target.clone();
    const h0 = viewer.manifest?.levels?.L0?.half_kpc || 400;
    const r200c = viewer.frame?.R200c || viewer.manifest?.galaxy?.R200c_kpc || h0 * 0.5;
    let dir = cam.position.clone().sub(c0);
    if (dir.lengthSq() < 1e-6) dir.set(0.3, 0.3, 0.9).normalize();
    else dir.normalize();
    let dist = cam.position.distanceTo(c0);
    let up = cam.up.clone().normalize();
    const orthoBaseTop = Number.isFinite(cam.top) && cam.top > 0 ? cam.top : h0 * 0.5;
    const minZoom = Number.isFinite(ctrl.minZoom) && ctrl.minZoom > 0 ? ctrl.minZoom : 0.05;
    const maxZoom = Number.isFinite(ctrl.maxZoom) && ctrl.maxZoom > 0 ? ctrl.maxZoom : 200;
    if (p === "iso") {
      const elev = (35.264 * Math.PI) / 180;
      const az = (45 * Math.PI) / 180;
      dir = Lv.clone().multiplyScalar(Math.sin(elev))
        .addScaledVector(Xv, Math.cos(elev) * Math.cos(az))
        .addScaledVector(Yv, Math.cos(elev) * Math.sin(az)).normalize();
      up = Lv.clone().addScaledVector(dir, -Lv.dot(dir));
      up = up.lengthSq() > 1e-8 ? up.normalize() : Yv.clone();
    } else if (p === "zoom-core") {
      const coreHalf = viewer.manifest?.levels?.L2?.half_kpc || h0 * 0.0625;
      dist = Math.max(ctrl.minDistance || 0.4, coreHalf * 2.2);
      if (cam.isOrthographicCamera) {
        cam.zoom = Math.max(minZoom, Math.min(maxZoom, orthoBaseTop / Math.max(1e-4, coreHalf * 0.85)));
        cam.updateProjectionMatrix?.();
      }
    } else if (p === "virial-r200c") {
      dist = Math.max(ctrl.minDistance || 0.4, r200c * 2.4);
      if (cam.isOrthographicCamera) {
        cam.zoom = Math.max(minZoom, Math.min(maxZoom, orthoBaseTop / Math.max(1e-4, r200c * 1.1)));
        cam.updateProjectionMatrix?.();
      }
    } else if (p === "wide-halo") {
      dist = Math.max(ctrl.minDistance || 0.4, h0 * 2.6);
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
    ctrl.update();
    viewer.render?.();
    postToParent({ type: "cgs:camera-preset-applied", preset: p });
    postToParent({ type: "cgs:camera-pose-changed", pose: viewer.getCameraPose?.() });
    return true;
  }

  function applyStudioCameraStep(step) {
    const viewer = getViewer();
    if (!step || !viewer || !viewer.THREE || !viewer.camera || !viewer.controls) return false;
    const T = viewer.THREE;
    const cam = viewer.camera;
    const ctrl = viewer.controls;
    const kind = step.kind;
    if (kind !== "orbit" && kind !== "pan" && kind !== "zoom") return false;
    const clampNum = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const off = cam.position.clone().sub(ctrl.target);

    if (kind === "orbit") {
      const dAz = ((Number(step.dAzimuthDeg) || 0) * Math.PI) / 180;
      const dEl = ((Number(step.dElevationDeg) || 0) * Math.PI) / 180;
      const r = off.length();
      if (r > 1e-8) {
        const upAxis = cam.up.lengthSq() > 1e-8 ? cam.up.clone().normalize() : new T.Vector3(0, 1, 0);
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
      const dx = Number(step.dx) || 0;
      const dy = Number(step.dy) || 0;
      const dist = Math.max(1e-3, off.length());
      cam.updateMatrixWorld?.();
      let right = new T.Vector3(1, 0, 0);
      let up = new T.Vector3(0, 1, 0);
      if (cam.matrixWorld?.elements) {
        const e = cam.matrixWorld.elements;
        right.set(e[0], e[1], e[2]).normalize();
        up.set(e[4], e[5], e[6]).normalize();
      }
      const delta = right.multiplyScalar(dx * dist).addScaledVector(up, dy * dist);
      cam.position.addScaledVector(delta, 1);
      ctrl.target.addScaledVector(delta, 1);
    } else if (kind === "zoom") {
      const factor = Number(step.factor);
      if (!Number.isFinite(factor) || factor <= 0) return false;
      if (cam.isOrthographicCamera) {
        const minZoom = Number.isFinite(ctrl.minZoom) && ctrl.minZoom > 0 ? ctrl.minZoom : 0.05;
        const maxZoom = Number.isFinite(ctrl.maxZoom) && ctrl.maxZoom > 0 ? ctrl.maxZoom : 200;
        const curZoom = Number.isFinite(cam.zoom) && cam.zoom > 0 ? cam.zoom : 1;
        cam.zoom = clampNum(curZoom / factor, minZoom, maxZoom);
        cam.updateProjectionMatrix?.();
      } else {
        const minDist = Number.isFinite(ctrl.minDistance) && ctrl.minDistance > 0 ? ctrl.minDistance : 0.1;
        const maxDist = Number.isFinite(ctrl.maxDistance) && ctrl.maxDistance > minDist ? ctrl.maxDistance : 1e6;
        const nextDist = clampNum(off.length() * factor, minDist, maxDist);
        if (off.lengthSq() > 1e-8) {
          off.normalize().multiplyScalar(nextDist);
          cam.position.copy(ctrl.target).addScaledVector(off, 1);
        }
        syncPerspectiveNearPlane(cam, ctrl.target);
      }
    }

    cam.lookAt(ctrl.target);
    ctrl.update();
    viewer.render?.();
    postToParent({ type: "cgs:camera-pose-changed", pose: viewer.getCameraPose?.() });
    return true;
  }

  function handleStudioMessage(msg) {
    if (!msg || typeof msg !== "object" || isCancelled()) return false;
    const viewer = getViewer();

    if (msg.type === "cgs:renderStudio" || msg.type === "cgs:render-studio") {
      if (msg.state && typeof msg.state === "object") {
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
        if (onCameraPreset) onCameraPreset("reset");
        else applyStudioCameraPreset("reset");
      } else if (typeof msg.bookmark === "string" && msg.bookmark) {
        if (onCameraPreset) onCameraPreset(msg.bookmark);
        else applyStudioCameraPreset(msg.bookmark);
      }
      return true;
    }
    if (msg.type === "cgs:camera-preset") {
      if (onCameraPreset) onCameraPreset(msg.preset, msg);
      else applyStudioCameraPreset(msg.preset);
      return true;
    }
    if (msg.type === "cgs:camera-step") {
      return applyStudioCameraStep(msg);
    }
    if (msg.type === "cgs:set-species" && typeof msg.species === "string") {
      const sp = msg.species.trim();
      if (sp && viewer?.setSpecies) void viewer.setSpecies(sp, { nonBlocking: true });
      return true;
    }
    if (msg.type === "cgs:set-star-render") {
      const patch = {};
      if (typeof msg.on === "boolean") patch.on = msg.on;
      if (typeof msg.dust === "boolean") patch.dust = msg.dust;
      if (typeof msg.dustLaw === "string") patch.dustLaw = msg.dustLaw;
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
      const s = Number.isFinite(Number(msg.startFrac)) ? Number(msg.startFrac)
        : Number.isFinite(Number(msg.near)) ? Number(msg.near)
        : Array.isArray(msg.bounds) ? Number(msg.bounds[0]) : 0;
      const e = Number.isFinite(Number(msg.endFrac)) ? Number(msg.endFrac)
        : Number.isFinite(Number(msg.far)) ? Number(msg.far)
        : Array.isArray(msg.bounds) ? Number(msg.bounds[1]) : 1;
      viewer?.setDepthBounds?.(s, e);
      return true;
    }
    if (msg.type === "cgs:set-projection") {
      if (typeof msg.mode === "string") viewer?.setProjectionMode?.(msg.mode);
      if (Number.isFinite(Number(msg.fov))) viewer?.setFov?.(Number(msg.fov));
      return true;
    }
    if (msg.type === "cgs:set-fov") {
      if (Number.isFinite(Number(msg.fov))) viewer?.setFov?.(Number(msg.fov));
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
        const orbBtn = typeof document !== "undefined" ? document.getElementById("v3-orbit") : null;
        if (orbBtn && (orbBtn.getAttribute("aria-pressed") === "true") !== msg.value) orbBtn.click();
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
          if (Number.isFinite(curMix) && curMix > 0) parkedGasMix = curMix;
          viewer?.setStars?.({ gasMix: 0 });
        }
      } else if (msg.layer === "stars" && typeof msg.value === "boolean") {
        viewer?.setStars?.({ on: msg.value });
      } else if (msg.layer === "dust" && typeof msg.value === "boolean") {
        viewer?.setStars?.({ dust: msg.value });
      } else if (msg.layer === "dustLaw" && typeof msg.value === "string") {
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
      postToParent({ type: "cgs:export-cube-result", requestId: msg.requestId ?? null, cube });
      return true;
    }
    if (msg.type === "cgs:camera-pose") {
      let pose = null;
      try { pose = viewer?.getCameraPose ? viewer.getCameraPose() : null; } catch { pose = null; }
      postToParent({ type: "cgs:camera-pose-result", requestId: msg.requestId ?? null, pose });
      return true;
    }
    if (msg.type === "cgs:movie-frame") {
      void renderMovieFrameToParent(msg);
      return true;
    }
    if (msg.type === "cgs:movie-end") {
      try { viewer?.endMovie?.(); } catch (err) { console.warn("[studioHostBridge] cgs:movie-end failed:", err); }
      postToParent({ type: "cgs:movie-end-result", requestId: msg.requestId ?? null });
      return true;
    }
    if (msg.type === "cgs:capture-frame") {
      capture3dFrameToParent(msg.requestId ?? null);
      return true;
    }
    if (msg.type === "cgs:set-adaptive-quality") {
      if (typeof document !== "undefined" && document.documentElement) {
        if (typeof msg.deviceTier === "string" && msg.deviceTier) {
          document.documentElement.dataset.adaptiveTier = msg.deviceTier;
        }
        const tFps = Number(msg.targetFps);
        if (tFps === 24 || tFps === 30 || tFps === 60) {
          document.documentElement.dataset.adaptiveTargetFps = String(tFps);
        }
        if (msg.backend === "webgpu" || msg.backend === "webgl2") {
          document.documentElement.dataset.adaptiveBackend = msg.backend;
        }
      }
      viewer?.setAdaptiveQuality?.(msg);
      onAdaptiveQuality?.(msg);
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
      const cfg = msg.config || msg;
      if (cfg && typeof cfg === "object") {
        pendingHandsFreeConfig = { ...(pendingHandsFreeConfig || {}), ...cfg };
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
      postToParent({ type: "cgs-handsfree-state", active: false, starting: false, status: "", error: null });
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
      if (canvas && canvas.width > 0 && canvas.height > 0) {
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
          const a = document.createElement("a");
          a.href = exportSrc.toDataURL("image/png");
          a.download = `${exportPrefix}-${Date.now()}.png`;
          a.click();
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
  root.innerHTML = "";
  const doc = root.ownerDocument || document;
  const wrap = doc.createElement("div");
  wrap.className = "v3d-empty-state";
  wrap.setAttribute("role", "status");
  wrap.setAttribute("aria-live", "polite");
  wrap.dataset.emptyReason = reason;
  const card = doc.createElement("div");
  card.className = "v3d-empty-card";
  const h = doc.createElement("h2");
  h.className = "v3d-empty-title";
  h.textContent = title;
  const p = doc.createElement("p");
  p.className = "v3d-empty-body";
  p.textContent = body;
  card.append(h, p);
  wrap.appendChild(card);
  root.appendChild(wrap);
}

/**
 * Inspect a mounted viewer and render the portal empty state + parent notification
 * when 3D cannot render (missing WebGL2, dependency load failure, or missing manifest).
 */
export function applyUnified3dEmptyState(viewer, opts = {}) {
  const {
    root = null,
    docEl = typeof document !== "undefined" ? document.documentElement : null,
    isEmbeddedStudio = false,
    mode = "hosted",
    snapshot = "local-hdf5",
    halfKpc = 200,
    postToParent = () => {},
  } = opts;

  const vMessage =
    typeof viewer?.message === "string" && viewer.message.trim() ? viewer.message.trim() : "";

  if (!viewer || viewer.webgl2 === false) {
    const isDependencyFailure =
      viewer?.reason === "dependency-error" ||
      (/three\.js|cdn\.jsdelivr\.net|orbitcontrols/i.test(vMessage) && !/webgl2/i.test(vMessage));

    if (isDependencyFailure) {
      if (docEl) {
        delete docEl.dataset.webglMissing;
        docEl.dataset.viewportEmpty = "1";
      }
      const body =
        vMessage ||
        (isEmbeddedStudio
          ? "Could not load 3D dependencies. Spectra and 2D Maps still work."
          : "Could not load 3D dependencies.");
      renderUnified3dEmptyState(root, "dependency-error", "3D View failed to load", body);
      postToParent({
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
      if (docEl) {
        docEl.dataset.webglMissing = "1";
        delete docEl.dataset.viewportEmpty;
      }
      const body =
        vMessage ||
        (isEmbeddedStudio
          ? "This browser does not provide WebGL2. Spectra and 2D Maps still work."
          : "This browser does not provide WebGL2.");
      renderUnified3dEmptyState(root, "no-webgl", "3D View needs WebGL2", body);
      postToParent({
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

  if (docEl) {
    delete docEl.dataset.webglMissing;
  }
  if (!viewer.manifest) {
    if (docEl) {
      docEl.dataset.viewportEmpty = "1";
    }
    const existingMsg = root?.querySelector?.(".v3d-msg")?.textContent?.trim() || "";
    const body =
      existingMsg ||
      (isEmbeddedStudio
        ? "3D volume data is unavailable for this object. Spectra and 2D Maps still work."
        : "3D volume data is unavailable for this object.");
    renderUnified3dEmptyState(root, "no-data", "No 3D volume data", body);
    postToParent({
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

  if (docEl) {
    delete docEl.dataset.viewportEmpty;
  }
  return false;
}
