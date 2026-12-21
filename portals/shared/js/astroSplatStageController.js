// Wave 99E: Live Astro-3DGS Viewport Stage Controller
// Lightweight overlay lifecycle controller bridging `cgs:set-splat-render-mode`
// in `portals/unified3d/index.html` to `createAstroSplatBackend` (WebGPU-first
// with automatic WebGL2 fallback) and `/api/splats/{status,prefix}`.
//
// Invariants:
//   - Default `'volume-raymarch'` mode keeps the overlay canvas hidden & inactive
//     with zero GPU allocation, zero dynamic imports, and zero network requests.
//   - Preserves all Wave 85B invariants: never stops active orbit, never enables
//     or modifies user overlays, and keeps 1D spectroscopy strictly on native
//     simulation cells/particles (`scope: '3d-2d-rendering-only'`).
//   - Deterministically disposes GPU resources, cancels pending animation frames,
//     and aborts in-flight progressive prefix requests on mode switch or `dispose()`.

export const ASTRO_SPLAT_ENGINE_MODES = Object.freeze([
  "volume-raymarch",
  "astro-3dgs",
  "hybrid-volume-3dgs",
]);

export const ASTRO_SPLAT_RT_MODES = Object.freeze([
  "optically-thin",
  "beer-lambert",
]);

export const ASTRO_SPLAT_SCOPE = "3d-2d-rendering-only";

export const DEFAULT_PROGRESSIVE_FRACTIONS = Object.freeze([0.1, 0.35, 1.0]);

// Records per `/api/splats/range` request; mirrors `MAX_RANGE_RECORDS` in
// crates/cgs-server/src/splats_api.rs (64 MiB response cap minus the 40-byte header).
export const MAX_RANGE_RECORDS = 1048575;
const PACK_HEADER_BYTES = 40;
const PACK_RECORD_BYTES = 64;

const MIN_VIEWPORT_DIM = 1;
const MAX_DPR = 2.0;
const MAX_PACK_BYTES = 1024 * 1024 * 1024; // 1 GiB cap matching WebGPU maxBufferSize cap
const CGSSPLT_MAGIC = "CGSSPLT1";
const CGSSPLT_VERSION = 1;

let _headerCrc32Table = null;
function computeHeaderCrc32(bytes) {
  if (!_headerCrc32Table) {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let k = 0; k < 8; k += 1) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      tbl[i] = c >>> 0;
    }
    _headerCrc32Table = tbl;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = _headerCrc32Table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Normalize an incoming engineMode value.
 * @param {unknown} value
 * @param {string} [fallback="volume-raymarch"]
 * @returns {'volume-raymarch'|'astro-3dgs'|'hybrid-volume-3dgs'}
 */
export function normalizeEngineMode(value, fallback = "volume-raymarch") {
  if (
    value === "volume-raymarch" ||
    value === "astro-3dgs" ||
    value === "hybrid-volume-3dgs"
  ) {
    return value;
  }
  return fallback;
}

/**
 * Normalize an incoming radiativeTransfer value.
 * @param {unknown} value
 * @param {string} [fallback="optically-thin"]
 * @returns {'optically-thin'|'beer-lambert'}
 */
export function normalizeRadiativeTransfer(value, fallback = "optically-thin") {
  if (value === "optically-thin" || value === "beer-lambert") {
    return value;
  }
  return fallback;
}

/**
 * Extract column-major view/projection matrices and pixel focal lengths
 * from a Three.js PerspectiveCamera or OrthographicCamera (or compatible mock).
 *
 * @param {any} camera
 * @param {number} width
 * @param {number} height
 * @returns {{
 *   viewMatrix: Float32Array,
 *   projMatrix: Float32Array,
 *   viewport: [number, number],
 *   focal: [number, number],
 * } | null}
 */
export function extractCameraFrame(camera, width, height, out = null) {
  if (!camera) return null;
  if (typeof camera.updateMatrixWorld === "function") {
    camera.updateMatrixWorld();
  }
  const viewRaw =
    camera.matrixWorldInverse?.elements ||
    camera.viewMatrix?.elements ||
    camera.viewMatrix;
  const projRaw =
    camera.projectionMatrix?.elements ||
    camera.projMatrix?.elements ||
    camera.projMatrix;

  if (!viewRaw || viewRaw.length < 16 || !projRaw || projRaw.length < 16) {
    return null;
  }

  for (let i = 0; i < 16; i += 1) {
    if (!Number.isFinite(Number(viewRaw[i])) || !Number.isFinite(Number(projRaw[i]))) {
      return null;
    }
  }

  const rawW = Number(width);
  const rawH = Number(height);
  const w = Number.isFinite(rawW) ? Math.max(MIN_VIEWPORT_DIM, Math.round(rawW)) : MIN_VIEWPORT_DIM;
  const h = Number.isFinite(rawH) ? Math.max(MIN_VIEWPORT_DIM, Math.round(rawH)) : MIN_VIEWPORT_DIM;

  let viewMatrix;
  let projMatrix;
  if (out && out.viewMatrix instanceof Float32Array && out.viewMatrix.length >= 16) {
    for (let i = 0; i < 16; i += 1) {
      out.viewMatrix[i] = viewRaw[i];
    }
    viewMatrix = out.viewMatrix.length === 16 ? out.viewMatrix : out.viewMatrix.subarray(0, 16);
  } else if (viewRaw instanceof Float32Array) {
    viewMatrix = viewRaw.length === 16 ? viewRaw : viewRaw.subarray(0, 16);
  } else {
    viewMatrix = new Float32Array(16);
    for (let i = 0; i < 16; i += 1) {
      viewMatrix[i] = viewRaw[i];
    }
  }

  if (out && out.projMatrix instanceof Float32Array && out.projMatrix.length >= 16) {
    for (let i = 0; i < 16; i += 1) {
      out.projMatrix[i] = projRaw[i];
    }
    projMatrix = out.projMatrix.length === 16 ? out.projMatrix : out.projMatrix.subarray(0, 16);
  } else if (projRaw instanceof Float32Array) {
    projMatrix = projRaw.length === 16 ? projRaw : projRaw.subarray(0, 16);
  } else {
    projMatrix = new Float32Array(16);
    for (let i = 0; i < 16; i += 1) {
      projMatrix[i] = projRaw[i];
    }
  }

  // Derive pixel focal lengths directly from the projection matrix diagonal so
  // both PerspectiveCamera (zoom/fov/aspect) and OrthographicCamera stay exact.
  const m00 = Number.isFinite(projMatrix[0]) ? Math.abs(projMatrix[0]) : 0;
  const m11 = Number.isFinite(projMatrix[5]) ? Math.abs(projMatrix[5]) : 0;
  const rawFx = m00 * 0.5 * w;
  const rawFy = m11 * 0.5 * h;
  const fx = Number.isFinite(rawFx) ? Math.max(1.0, rawFx) : 1.0;
  const fy = Number.isFinite(rawFy) ? Math.max(1.0, rawFy) : 1.0;

  if (out) {
    out.viewMatrix = viewMatrix;
    out.projMatrix = projMatrix;
    if (Array.isArray(out.viewport) && out.viewport.length >= 2) {
      out.viewport[0] = w;
      out.viewport[1] = h;
    } else {
      out.viewport = [w, h];
    }
    if (Array.isArray(out.focal) && out.focal.length >= 2) {
      out.focal[0] = fx;
      out.focal[1] = fy;
    } else {
      out.focal = [fx, fy];
    }
    return out;
  }

  return {
    viewMatrix,
    projMatrix,
    viewport: [w, h],
    focal: [fx, fy],
  };
}

/**
 * Normalize an identifier string into lowercase alphanumeric tokens for dataset-to-pack matching.
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeDatasetId(raw) {
  if (raw == null) return "";
  return String(raw)
    .trim()
    .toLowerCase()
    .replace(/\.cgs-splat$/i, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * Select the `.cgs-splat` pack associated with the active dataset.
 * Never picks an arbitrary unrelated pack alphabetically when multiple packs exist
 * or when dataset identity metadata does not match.
 *
 * @param {Array<{ filename?: string, valid?: boolean, splat_count?: number }>} files
 * @param {{
 *   objectId?: string,
 *   subhaloId?: string,
 *   galaxyName?: string,
 *   suite?: string,
 *   loadId?: string|number,
 * } | null | undefined} datasetContext
 * @returns {string | null}
 */
export function selectDatasetPack(files, datasetContext) {
  const validFiles = (Array.isArray(files) ? files : []).filter((f) => {
    if (!f || !f.valid || typeof f.filename !== "string" || f.filename.length === 0) {
      return false;
    }
    const splatCount = Number(f.splat_count);
    return Number.isFinite(splatCount) && splatCount > 0;
  });
  if (validFiles.length === 0) return null;

  const ctx = datasetContext && typeof datasetContext === "object" ? datasetContext : null;
  const primaryIds = new Set();
  const addPrimary = (val) => {
    const norm = normalizeDatasetId(val);
    if (!norm) return;
    primaryIds.add(norm);
    const stripped = norm.replace(/^(ism|cgm|icm|igm)_+/, "");
    if (stripped && stripped !== norm) {
      primaryIds.add(stripped);
    }
  };
  if (ctx) {
    addPrimary(ctx.objectId);
    addPrimary(ctx.subhaloId);
    addPrimary(ctx.galaxyName);
  }

  const loadIdStr = ctx && ctx.loadId != null && String(ctx.loadId).trim() !== "" && String(ctx.loadId).trim() !== "0"
    ? normalizeDatasetId(ctx.loadId)
    : "";
  const suiteNorm = ctx ? normalizeDatasetId(ctx.suite) : "";
  const suiteHead = suiteNorm ? suiteNorm.split("_")[0] : "";

  const hasDatasetContext = primaryIds.size > 0 || Boolean(loadIdStr) || Boolean(suiteNorm);

  if (!hasDatasetContext) {
    return validFiles.length === 1 ? validFiles[0].filename : null;
  }

  let bestFile = null;
  let bestScore = 0;
  let tied = false;

  for (const file of validFiles) {
    const stem = normalizeDatasetId(file.filename);
    if (!stem) continue;
    const stemTokens = new Set(stem.split("_").filter(Boolean));
    let score = 0;

    for (const id of primaryIds) {
      if (stem === id) {
        score = Math.max(score, 100);
      } else if (stemTokens.has(id) || stem.includes(`_${id}_`) || stem.startsWith(`${id}_`) || stem.endsWith(`_${id}`)) {
        score = Math.max(score, 40);
      }
    }

    if (loadIdStr) {
      if (
        stem === `load_${loadIdStr}` ||
        stem.includes(`load_${loadIdStr}_`) ||
        stem.endsWith(`load_${loadIdStr}`) ||
        stemTokens.has(`load${loadIdStr}`)
      ) {
        score += 30;
      }
    }

    if (suiteNorm && (stem.includes(suiteNorm) || (suiteHead && suiteHead.length >= 3 && stemTokens.has(suiteHead)))) {
      score += 10;
    }

    if (score > bestScore) {
      bestScore = score;
      bestFile = file.filename;
      tied = false;
    } else if (score > 0 && score === bestScore) {
      tied = true;
    }
  }

  if (bestScore <= 0 || tied) {
    return null;
  }
  return bestFile;
}

/**
 * Create a lightweight Astro-3DGS overlay controller for the unified 3D stage.
 *
 * @param {object} [options]
 * @param {HTMLCanvasElement|null} [options.canvas] Overlay canvas element
 * @param {HTMLElement|null} [options.stageEl] Stage container used for sizing
 * @param {() => any} [options.getViewer] Returns active Three.js viewer (`{ camera, canvas, ... }`)
 * @param {() => string} [options.getApiBase] Returns API base URL (default `""`)
 * @param {typeof fetch} [options.fetchFn] Optional injected fetch implementation
 * @param {() => Promise<{ createAstroSplatBackend: Function }>} [options.loadBackendModule]
 *   Optional lazy module loader (defaults to `() => import("./gaussianSplatWebGPU.js")`)
 * @param {GPU|null} [options.gpu] Optional injected `navigator.gpu` for testing
 * @param {WebGL2RenderingContext|null} [options.gl] Optional injected WebGL2 context for testing
 * @param {boolean} [options.preferWebGPU=true]
 * @param {number[]} [options.progressiveFractions] Prefix fractions to stream (default `[0.1, 0.35, 1.0]`)
 * @param {number} [options.maxRangeRecords] Records per range request (default `MAX_RANGE_RECORDS`)
 * @param {string|null} [options.pack] Optional explicit `.cgs-splat` pack filename
 * @param {(state: object) => void} [options.onStateChange] Called whenever controller state updates
 * @param {(ms: number, result: object) => void} [options.onRender] Optional render timing callback
 * @param {() => number} [options.getDpr] Optional DPR getter (default `window.devicePixelRatio || 1`)
 * @param {(cb: FrameRequestCallback) => number} [options.raf]
 * @param {(id: number) => void} [options.cancelRaf]
 */
export function createAstroSplatStageController(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  let canvasEl = opts.canvas || null;
  const stageEl = opts.stageEl || null;
  let getViewer = typeof opts.getViewer === "function" ? opts.getViewer : () => null;
  const getApiBase = typeof opts.getApiBase === "function" ? opts.getApiBase : () => "";
  const getDatasetContext =
    typeof opts.getDatasetContext === "function" ? opts.getDatasetContext : null;
  const fetchFn =
    typeof opts.fetchFn === "function"
      ? opts.fetchFn
      : typeof fetch === "function"
        ? (...args) => fetch(...args)
        : null;
  const loadBackendModule =
    typeof opts.loadBackendModule === "function"
      ? opts.loadBackendModule
      : () => import("./gaussianSplatWebGPU.js");
  const getDpr =
    typeof opts.getDpr === "function"
      ? opts.getDpr
      : () =>
          typeof window !== "undefined" && Number.isFinite(window.devicePixelRatio)
            ? window.devicePixelRatio
            : 1;
  const rafFn =
    typeof opts.raf === "function"
      ? opts.raf
      : typeof requestAnimationFrame === "function"
        ? (cb) => requestAnimationFrame(cb)
        : null;
  const cancelRafFn =
    typeof opts.cancelRaf === "function"
      ? opts.cancelRaf
      : typeof cancelAnimationFrame === "function"
        ? (id) => cancelAnimationFrame(id)
        : null;

  const filteredFractions =
    Array.isArray(opts.progressiveFractions) && opts.progressiveFractions.length > 0
      ? opts.progressiveFractions
          .map((v) => Number(v))
          .filter((v) => Number.isFinite(v) && v >= 0.05 && v <= 1.0)
      : [];
  const progressiveFractions =
    filteredFractions.length > 0 ? filteredFractions : [...DEFAULT_PROGRESSIVE_FRACTIONS];

  const maxRangeRecords =
    Number.isInteger(opts.maxRangeRecords) && opts.maxRangeRecords > 0
      ? Math.min(opts.maxRangeRecords, MAX_RANGE_RECORDS)
      : MAX_RANGE_RECORDS;

  let engineMode = "volume-raymarch";
  let radiativeTransfer = "optically-thin";
  let backend = null;
  let backendKind = "none";
  let fallbackReason = null;
  const explicitDefaultPack =
    typeof opts.pack === "string" && opts.pack.trim().length > 0 ? opts.pack : null;
  const badgeEl = opts.badgeEl || null;
  let activePack = explicitDefaultPack;
  let activePackDatasetKey = null;
  let packGen = 0;
  let loadedPack = null;
  let splatCount = 0;
  let progressiveFraction = 0;
  let status = "idle";
  let lastError = null;
  let disposed = false;

  let activationGen = 0;
  let fetchAbort = null;
  let pendingRafId = 0;
  let paceTimerId = 0;
  let lastRenderTs = 0;
  let adaptiveQuality = null;
  let renderCount = 0;

  const setTimerFn =
    typeof opts.setTimer === "function"
      ? opts.setTimer
      : (cb, ms) => setTimeout(cb, ms);
  const clearTimerFn =
    typeof opts.clearTimer === "function"
      ? opts.clearTimer
      : (id) => clearTimeout(id);
  const nowMs = () =>
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();

  function isSplatMode(mode = engineMode) {
    return mode === "astro-3dgs" || mode === "hybrid-volume-3dgs";
  }

  function getActiveCanvas() {
    if (backend && backend.canvas) {
      canvasEl = backend.canvas;
    }
    return canvasEl;
  }

  function applyCanvasPresentation() {
    const active = !disposed && isSplatMode();
    if (badgeEl) {
      if ("hidden" in badgeEl) {
        badgeEl.hidden = !active;
      }
      if (badgeEl.style) {
        badgeEl.style.display = active ? "inline-flex" : "none";
      }
      if (badgeEl.dataset) {
        badgeEl.dataset.splatEngineMode = engineMode;
        badgeEl.dataset.splatRadiativeTransfer = radiativeTransfer;
        badgeEl.dataset.splatActive = active ? "true" : "false";
      }
    }
    const c = getActiveCanvas();
    if (!c) return;
    if ("hidden" in c) {
      c.hidden = !active;
    }
    if (c.style) {
      c.style.display = active ? "block" : "none";
      c.style.pointerEvents = "none";
      if (!active) {
        c.style.background = "";
        c.style.mixBlendMode = "";
      } else if (engineMode === "astro-3dgs" && splatCount > 0) {
        c.style.background = "var(--stage-bg, #070a10)";
        c.style.mixBlendMode = "";
      } else {
        c.style.background = "transparent";
        // Hybrid optically-thin mode composites additively over the WebGL2 volume without occluding it
        c.style.mixBlendMode =
          engineMode === "hybrid-volume-3dgs" && radiativeTransfer === "optically-thin"
            ? "screen"
            : "";
      }
    }
    if (c.dataset) {
      c.dataset.splatEngineMode = engineMode;
      c.dataset.splatRadiativeTransfer = radiativeTransfer;
      c.dataset.splatBackend = backendKind;
      c.dataset.splatActive = active ? "true" : "false";
    }
  }

  function getState() {
    return {
      engineMode,
      radiativeTransfer,
      scope: ASTRO_SPLAT_SCOPE,
      active: !disposed && isSplatMode(),
      backend: backendKind,
      fallbackReason,
      splatCount,
      progressiveFraction,
      pack: activePack,
      status,
      error: lastError,
      disposed,
      renderCount,
    };
  }

  function emitState() {
    if (typeof opts.onStateChange === "function") {
      try {
        opts.onStateChange(getState());
      } catch {
        // isolate listener errors
      }
    }
  }

  function cancelPendingRender() {
    if (pendingRafId && cancelRafFn) {
      const id = pendingRafId;
      pendingRafId = 0;
      try {
        cancelRafFn(id);
      } catch {
        // ignore cancelRaf errors during teardown
      }
    }
    pendingRafId = 0;
    if (paceTimerId) {
      const id = paceTimerId;
      paceTimerId = 0;
      try {
        clearTimerFn(id);
      } catch {
        // ignore timer cancellation errors during teardown
      }
    }
    paceTimerId = 0;
  }

  function abortInFlightFetch() {
    if (fetchAbort) {
      try {
        fetchAbort.abort();
      } catch {
        // ignore abort errors
      }
      fetchAbort = null;
    }
  }

  function releaseBackend() {
    cancelPendingRender();
    abortInFlightFetch();
    if (backend) {
      try {
        backend.dispose();
      } catch {
        // ignore secondary teardown errors
      }
      backend = null;
    }
    backendKind = "none";
    fallbackReason = null;
    splatCount = 0;
    progressiveFraction = 0;
    loadedPack = null;
    activePack = explicitDefaultPack;
    activePackDatasetKey = null;
    packGen += 1;
    status = "idle";
    lastError = null;
  }

  function syncCanvasDimensions() {
    const c = getActiveCanvas();
    if (!c) return { width: 0, height: 0 };
    const viewer = getViewer?.();
    const refEl = stageEl || viewer?.canvas || c;
    const rect =
      refEl && typeof refEl.getBoundingClientRect === "function"
        ? refEl.getBoundingClientRect()
        : null;
    const rawDpr = Number(getDpr());
    const safeDpr = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;
    const dpr = adaptiveQuality && Number.isFinite(adaptiveQuality.dprScale) && adaptiveQuality.dprScale > 0
      ? Math.max(0.5, Math.min(MAX_DPR, safeDpr, adaptiveQuality.dprScale))
      : Math.max(1, Math.min(MAX_DPR, safeDpr));

    let cssW = rect && Number.isFinite(Number(rect.width)) && Number(rect.width) > 0 ? Number(rect.width) : 0;
    let cssH = rect && Number.isFinite(Number(rect.height)) && Number(rect.height) > 0 ? Number(rect.height) : 0;
    const viewerCanvasW = Number(viewer?.canvas?.width);
    const viewerCanvasH = Number(viewer?.canvas?.height);
    if (cssW <= 0 && Number.isFinite(viewerCanvasW) && viewerCanvasW > 0) {
      cssW = viewerCanvasW / dpr;
    }
    if (cssH <= 0 && Number.isFinite(viewerCanvasH) && viewerCanvasH > 0) {
      cssH = viewerCanvasH / dpr;
    }

    const fallbackW = Number(c.width);
    const fallbackH = Number(c.height);
    const targetW = cssW > 0
      ? Math.max(MIN_VIEWPORT_DIM, Math.round(cssW * dpr))
      : (Number.isFinite(fallbackW) ? Math.max(MIN_VIEWPORT_DIM, Math.round(fallbackW)) : MIN_VIEWPORT_DIM);
    const targetH = cssH > 0
      ? Math.max(MIN_VIEWPORT_DIM, Math.round(cssH * dpr))
      : (Number.isFinite(fallbackH) ? Math.max(MIN_VIEWPORT_DIM, Math.round(fallbackH)) : MIN_VIEWPORT_DIM);

    if (c.width !== targetW) c.width = targetW;
    if (c.height !== targetH) c.height = targetH;
    return { width: targetW, height: targetH };
  }

  const cameraFrameScratch = {
    viewMatrix: new Float32Array(16),
    projMatrix: new Float32Array(16),
    viewport: [MIN_VIEWPORT_DIM, MIN_VIEWPORT_DIM],
    focal: [1.0, 1.0],
  };

  function renderNow() {
    if (disposed || !isSplatMode() || !backend || backend.isDisposed?.()) {
      return null;
    }
    if (splatCount <= 0) {
      return null;
    }
    const viewer = getViewer?.();
    const camera = viewer?.camera || null;
    const { width, height } = syncCanvasDimensions();
    const frame = extractCameraFrame(camera, width, height, cameraFrameScratch);
    if (!frame) return null;

    const t0 = typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();

    const clearValue =
      engineMode === "astro-3dgs"
        ? { r: 0.02, g: 0.03, b: 0.05, a: 1.0 }
        : { r: 0.0, g: 0.0, b: 0.0, a: 0.0 };

    const hybridAdditive =
      engineMode === "hybrid-volume-3dgs" && radiativeTransfer === "optically-thin";

    let result;
    try {
      result = backend.render({
        viewMatrix: frame.viewMatrix,
        projMatrix: frame.projMatrix,
        viewport: frame.viewport,
        focal: frame.focal,
        mode: radiativeTransfer,
        clearValue,
        hybridAdditive,
      });
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      status = "error";
      emitState();
      return null;
    }
    renderCount += 1;
    lastRenderTs = nowMs();

    if (status === "error" || lastError !== null) {
      if (status === "error") {
        status = "ready";
      }
      lastError = null;
      emitState();
    }

    const t1 = typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();

    if (typeof opts.onRender === "function") {
      try {
        opts.onRender(Math.max(0, t1 - t0), result);
      } catch {
        // isolate telemetry errors
      }
    }
    return result;
  }

  function scheduleRender() {
    if (disposed || !isSplatMode() || !backend || backend.isDisposed?.() || splatCount <= 0) return;
    if (pendingRafId || paceTimerId) return;
    const targetFps = adaptiveQuality?.targetFps;
    if (targetFps && targetFps < 60 && lastRenderTs > 0) {
      const minDt = 1000 / targetFps - 2;
      const elapsed = nowMs() - lastRenderTs;
      if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < minDt) {
        let inSetTimer = true;
        let firedSync = false;
        const id = setTimerFn(() => {
          paceTimerId = 0;
          if (inSetTimer) {
            firedSync = true;
            return;
          }
          if (!disposed && isSplatMode() && backend && !backend.isDisposed?.() && splatCount > 0) {
            scheduleRender();
          }
        }, Math.max(1, Math.ceil(minDt - elapsed)));
        inSetTimer = false;
        if (!firedSync) {
          if (id) paceTimerId = id;
          return;
        }
        if (disposed || !isSplatMode() || !backend || backend.isDisposed?.() || splatCount <= 0) {
          return;
        }
      }
    }
    if (rafFn) {
      let ranSync = false;
      const id = rafFn(() => {
        ranSync = true;
        pendingRafId = 0;
        renderNow();
      });
      if (!ranSync && id) {
        pendingRafId = id;
      }
    } else {
      renderNow();
    }
  }

  function setAdaptiveQuality(directive) {
    if (disposed || !directive || typeof directive !== "object") return;
    adaptiveQuality = {
      dprScale: Number.isFinite(Number(directive.dprScale)) && Number(directive.dprScale) > 0
        ? Math.max(0.5, Math.min(2.0, Number(directive.dprScale)))
        : (adaptiveQuality?.dprScale ?? null),
      interactiveDprScale: Number.isFinite(Number(directive.interactiveDprScale)) && Number(directive.interactiveDprScale) > 0
        ? Math.max(0.5, Math.min(2.0, Number(directive.interactiveDprScale)))
        : (adaptiveQuality?.interactiveDprScale ?? null),
      raymarchSteps: Number.isFinite(Number(directive.raymarchSteps)) && Number(directive.raymarchSteps) > 0
        ? Math.max(24, Math.min(160, Math.round(Number(directive.raymarchSteps))))
        : (adaptiveQuality?.raymarchSteps ?? null),
      interactiveRaymarchSteps: Number.isFinite(Number(directive.interactiveRaymarchSteps)) && Number(directive.interactiveRaymarchSteps) > 0
        ? Math.max(24, Math.min(160, Math.round(Number(directive.interactiveRaymarchSteps))))
        : (adaptiveQuality?.interactiveRaymarchSteps ?? null),
      targetFps: (Number(directive.targetFps) === 24 || Number(directive.targetFps) === 30 || Number(directive.targetFps) === 60)
        ? Number(directive.targetFps)
        : (adaptiveQuality?.targetFps ?? 60),
    };
    if (isSplatMode() && backend && splatCount > 0) {
      syncCanvasDimensions();
      scheduleRender();
    }
  }

  function getDatasetContextKey(datasetContext) {
    if (!datasetContext || typeof datasetContext !== "object") return "";
    try {
      return JSON.stringify(datasetContext, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    } catch {
      return [
        datasetContext.objectId ?? "",
        datasetContext.subhaloId ?? "",
        datasetContext.galaxyName ?? "",
        datasetContext.suite ?? "",
        datasetContext.loadId ?? "",
      ]
        .map((v) => String(v))
        .join("|");
    }
  }

  function resetPackCache() {
    packGen += 1;
    activePack = explicitDefaultPack;
    activePackDatasetKey = null;
  }

  async function resolvePackName(signal, resolveOpts = {}) {
    const datasetContext = getDatasetContext ? getDatasetContext() : null;
    const datasetKey = getDatasetContextKey(datasetContext);
    const forceRefresh = Boolean(resolveOpts && resolveOpts.refresh);
    const datasetChanged =
      !explicitDefaultPack &&
      activePackDatasetKey !== null &&
      datasetKey !== activePackDatasetKey;

    if (forceRefresh || datasetChanged) {
      packGen += 1;
      activePack = explicitDefaultPack;
      activePackDatasetKey = null;
    }
    if (activePack) return activePack;
    if (!fetchFn) return null;
    const startPackGen = packGen;
    const startActivationGen = activationGen;
    const base = String(getApiBase() || "").replace(/\/+$/, "");
    const resp = await fetchFn(`${base}/api/splats/status`, { signal });
    if (
      signal?.aborted ||
      disposed ||
      packGen !== startPackGen ||
      activationGen !== startActivationGen ||
      activePack !== null
    ) {
      return null;
    }
    if (!resp || !resp.ok) {
      return null;
    }
    const data = await resp.json();
    if (
      signal?.aborted ||
      disposed ||
      packGen !== startPackGen ||
      activationGen !== startActivationGen ||
      activePack !== null
    ) {
      return null;
    }
    const files = Array.isArray(data?.files) ? data.files : [];
    const chosen = selectDatasetPack(files, datasetContext);
    const currentKey = getDatasetContext ? getDatasetContextKey(getDatasetContext()) : "";
    if (!explicitDefaultPack && getDatasetContext && currentKey !== datasetKey) {
      return null;
    }
    activePackDatasetKey = datasetKey;
    if (!chosen) {
      activePack = null;
      return null;
    }
    activePack = chosen;
    return activePack;
  }

  async function streamProgressiveSplats(gen) {
    if (!fetchFn || disposed || gen !== activationGen || !backend) return;

    abortInFlightFetch();
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    fetchAbort = controller;
    const signal = controller ? controller.signal : undefined;

    try {
      const packName = await resolvePackName(signal);
      if (disposed || gen !== activationGen || !backend) return;
      if (!packName) {
        status = "empty";
        applyCanvasPresentation();
        emitState();
        return;
      }

      const base = String(getApiBase() || "").replace(/\/+$/, "");
      const rangeUrl = `${base}/api/splats/range?pack=${encodeURIComponent(packName)}`;
      const stale = () => disposed || gen !== activationGen || !backend;
      // Each response is the pack's verbatim header plus records [start, start + count).
      const fetchRange = async (start, count) => {
        const resp = await fetchFn(`${rangeUrl}&start=${start}&count=${count}`, { signal });
        if (!resp || !resp.ok) {
          throw new Error(`Splat range request failed (${resp?.status ?? "network"})`);
        }
        return new Uint8Array(await resp.arrayBuffer());
      };

      const head = await fetchRange(0, 0);
      if (stale()) return;
      if (head.byteLength !== PACK_HEADER_BYTES) {
        throw new Error(`Splat range header has ${head.byteLength} bytes, expected ${PACK_HEADER_BYTES}`);
      }
      let headMagic = "";
      for (let i = 0; i < 8; i += 1) {
        headMagic += String.fromCharCode(head[i]);
      }
      if (headMagic !== CGSSPLT_MAGIC) {
        throw new Error(`Invalid splat range header magic: expected "${CGSSPLT_MAGIC}", got "${headMagic}"`);
      }
      const headView = new DataView(head.buffer, head.byteOffset, PACK_HEADER_BYTES);
      const version = headView.getUint16(8, true);
      if (version !== CGSSPLT_VERSION) {
        throw new Error(`Unsupported splat range header version: ${version}`);
      }
      const total = headView.getUint32(12, true);
      const recordBytes = headView.getUint32(16, true);
      if (recordBytes !== PACK_RECORD_BYTES) {
        throw new Error(`Unsupported splat record size: ${recordBytes} bytes, expected ${PACK_RECORD_BYTES}`);
      }
      const expectedBytes = PACK_HEADER_BYTES + total * PACK_RECORD_BYTES;
      if (!Number.isSafeInteger(expectedBytes) || expectedBytes > MAX_PACK_BYTES) {
        throw new Error(`Splat pack size ${expectedBytes} bytes exceeds safety cap (${MAX_PACK_BYTES})`);
      }
      const flags = headView.getUint16(10, true);
      if (flags !== 0) {
        throw new Error(`Unsupported splat range header flags: 0x${flags.toString(16)}`);
      }
      const totalWeight = headView.getFloat64(24, true);
      const boundingRadiusKpc = headView.getFloat32(32, true);
      if (!Number.isFinite(totalWeight) || !Number.isFinite(boundingRadiusKpc) || boundingRadiusKpc < 0) {
        throw new Error("Invalid splat range header metadata");
      }
      const headerCrc32 = headView.getUint32(36, true);
      const computedHeaderCrc = computeHeaderCrc32(head.subarray(0, 36));
      if (computedHeaderCrc !== headerCrc32) {
        throw new Error(
          `Splat range header CRC32 mismatch: expected 0x${headerCrc32.toString(16)}, computed 0x${computedHeaderCrc.toString(16)}`,
        );
      }
      // Slices are written behind the original header, so the buffer grows into the exact
      // pack file and the decoder checks the header's payload CRC32 once it is complete.
      const packBytes = new Uint8Array(expectedBytes);
      packBytes.set(head);
      let loaded = 0;
      const publish = () => {
        const decoded = backend.uploadProgressivePrefix(
          packBytes.subarray(0, PACK_HEADER_BYTES + loaded * PACK_RECORD_BYTES),
          1.0,
        );
        loadedPack = packName;
        splatCount = Number(decoded?.count) || backend.getSplatCount?.() || 0;
        progressiveFraction = total > 0 ? loaded / total : 1.0;
        status = loaded >= total ? "ready" : "loading";
        applyCanvasPresentation();
        renderNow();
        emitState();
      };
      if (total === 0) {
        publish();
        return;
      }

      for (const frac of progressiveFractions) {
        const target = frac >= 1.0 ? total : Math.min(total, Math.max(1, Math.ceil(total * frac)));
        while (loaded < target) {
          if (stale()) return;
          const count = Math.min(target - loaded, maxRangeRecords);
          const chunk = await fetchRange(loaded, count);
          if (stale()) return;
          if (chunk.byteLength !== PACK_HEADER_BYTES + count * PACK_RECORD_BYTES) {
            throw new Error(`Splat range ${loaded}+${count} returned ${chunk.byteLength} bytes`);
          }
          for (let i = 0; i < PACK_HEADER_BYTES; i++) {
            if (chunk[i] !== head[i]) throw new Error("Splat pack changed while streaming");
          }
          packBytes.set(chunk.subarray(PACK_HEADER_BYTES), PACK_HEADER_BYTES + loaded * PACK_RECORD_BYTES);
          loaded += count;
          publish();
        }
      }
    } catch (err) {
      if (disposed || gen !== activationGen) return;
      if (err && (err.name === "AbortError" || signal?.aborted)) return;
      lastError = err instanceof Error ? err.message : String(err);
      status = "error";
      emitState();
    } finally {
      if (fetchAbort === controller) {
        fetchAbort = null;
      }
    }
  }

  async function ensureBackendActive(gen) {
    if (backend && !backend.isDisposed?.()) {
      backend.setMode(radiativeTransfer);
      applyCanvasPresentation();
      if (splatCount > 0) {
        renderNow();
      }
      emitState();
      return backend;
    }

    status = "loading";
    lastError = null;
    applyCanvasPresentation();
    syncCanvasDimensions();
    emitState();

    try {
      const mod = await loadBackendModule();
      if (disposed || gen !== activationGen || !isSplatMode()) {
        return null;
      }
      const factory = mod?.createAstroSplatBackend;
      if (typeof factory !== "function") {
        throw new Error("gaussianSplatWebGPU.js missing createAstroSplatBackend export");
      }

      const created = await factory({
        canvas: canvasEl,
        gl: opts.gl || null,
        gpu: opts.gpu,
        preferWebGPU: opts.preferWebGPU !== false,
        mode: radiativeTransfer,
        sigmaRadius: opts.sigmaRadius,
        lowPassVar: opts.lowPassVar,
        powerPreference: opts.powerPreference,
        onFallback: (reason) => {
          if (disposed || gen !== activationGen || !isSplatMode()) return;
          fallbackReason = reason;
          backendKind = "webgl2";
          applyCanvasPresentation();
          syncCanvasDimensions();
          emitState();
          if (splatCount > 0) {
            scheduleRender();
          }
        },
      });

      if (disposed || gen !== activationGen || !isSplatMode()) {
        try {
          created?.dispose?.();
        } catch {
          // ignore teardown on cancelled activation
        }
        return null;
      }

      backend = created;
      backendKind = created.backend || "webgl2";
      fallbackReason = created.fallbackReason || fallbackReason;
      if (created.canvas) {
        canvasEl = created.canvas;
      }
      applyCanvasPresentation();
      emitState();

      await streamProgressiveSplats(gen);
      return backend;
    } catch (err) {
      if (disposed || gen !== activationGen) return null;
      if (backend) {
        try {
          backend.dispose();
        } catch {
          // ignore secondary teardown error
        }
        backend = null;
      }
      lastError = err instanceof Error ? err.message : String(err);
      status = "error";
      backendKind = "none";
      applyCanvasPresentation();
      emitState();
      return null;
    }
  }

  /**
   * Apply a `cgs:set-splat-render-mode` message.
   * Preserves all Wave 85B invariants (never stops orbit, never touches overlays).
   *
   * @param {object} msg
   * @returns {Promise<object>} Current controller state after transition completes
   */
  async function setRenderMode(msg) {
    if (disposed) return getState();
    const prevEngine = engineMode;
    const prevRt = radiativeTransfer;
    const prevPack = activePack;
    let packRequested = false;

    if (msg && typeof msg === "object") {
      engineMode = normalizeEngineMode(msg.engineMode, engineMode);
      radiativeTransfer = normalizeRadiativeTransfer(msg.radiativeTransfer, radiativeTransfer);
      if (typeof msg.pack === "string" && msg.pack.trim().length > 0) {
        activePack = msg.pack;
        activePackDatasetKey = null;
        packGen += 1;
        packRequested = true;
      }
    }

    if (!isSplatMode(engineMode)) {
      activationGen += 1;
      releaseBackend();
      applyCanvasPresentation();
      emitState();
      return getState();
    }

    const packChanged =
      packRequested && (activePack !== prevPack || (loadedPack !== null && activePack !== loadedPack));

    // Already active in a splat mode with a live backend
    if (isSplatMode(prevEngine) && backend && !backend.isDisposed?.()) {
      if (radiativeTransfer !== prevRt) {
        backend.setMode(radiativeTransfer);
      }
      if (packChanged) {
        const gen = ++activationGen;
        cancelPendingRender();
        abortInFlightFetch();
        splatCount = 0;
        progressiveFraction = 0;
        loadedPack = null;
        status = "loading";
        lastError = null;
        applyCanvasPresentation();
        emitState();
        await streamProgressiveSplats(gen);
        return getState();
      }
      applyCanvasPresentation();
      if (splatCount > 0) {
        renderNow();
      }
      emitState();
      return getState();
    }

    // Transitioning from volume-raymarch -> astro-3dgs or hybrid-volume-3dgs
    const gen = ++activationGen;
    await ensureBackendActive(gen);
    return getState();
  }

  /**
   * Upload pre-decoded or raw CGSSPLT1 splat data directly into the active backend
   * (useful for testing or in-memory splat injection without network round-trip).
   */
  function uploadSplats(splatData, fraction = 1.0) {
    if (disposed || !backend || backend.isDisposed?.() || splatData == null) return null;
    const isRaw = splatData instanceof ArrayBuffer || ArrayBuffer.isView(splatData);
    const res = isRaw
      ? backend.uploadProgressivePrefix(splatData, fraction)
      : backend.uploadSplats(splatData);
    const rawFrac = Number(fraction);
    splatCount = Number(res?.count) || backend.getSplatCount?.() || 0;
    progressiveFraction = Number.isFinite(rawFrac) ? Math.max(0, Math.min(1, rawFrac)) : 1.0;
    status = splatCount > 0 ? "ready" : "empty";
    lastError = null;
    applyCanvasPresentation();
    if (splatCount > 0) {
      renderNow();
    }
    emitState();
    return res;
  }

  function attachViewer(viewerRef) {
    if (disposed) return;
    getViewer = typeof viewerRef === "function" ? viewerRef : () => viewerRef;
    if (isSplatMode() && backend && !backend.isDisposed?.() && splatCount > 0) {
      syncCanvasDimensions();
      scheduleRender();
    }
  }

  function handleResize() {
    if (disposed || !isSplatMode()) return;
    syncCanvasDimensions();
    scheduleRender();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    activationGen += 1;
    getViewer = () => null;
    releaseBackend();
    applyCanvasPresentation();
    emitState();
  }

  // Ensure overlay canvas starts hidden and inactive in default volume-raymarch mode
  applyCanvasPresentation();

  // Whether a splat pack matches this dataset, without activating a splat engine (the UI disables splat modes if not).
  async function probePack(probeOpts = {}) {
    try {
      return await resolvePackName(undefined, probeOpts);
    } catch {
      return null;
    }
  }

  return {
    setRenderMode,
    probePack,
    resetPackCache,
    uploadSplats,
    attachViewer,
    scheduleRender,
    renderNow,
    handleResize,
    setAdaptiveQuality,
    getAdaptiveQuality: () => (adaptiveQuality ? { ...adaptiveQuality } : null),
    getState,
    getBackend: () => backend,
    getCanvas: () => getActiveCanvas(),
    isActive: () => !disposed && isSplatMode(),
    isDisposed: () => disposed,
    dispose,
  };
}
