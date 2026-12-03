// Progressive Multi-Resolution 3D LOD Streaming Controller (Wave 85A)
// Google Earth / Google Maps style progressive resolution for HaloSight 3D volumes:
//   Frame 0 (<1 ms): instant coarse analytic/procedural halo prior (gas + stars)
//   Stage 1 (async): 64^3 preview volume hot-swapped in place
//   Stage 2 (async): 256^3 full-resolution volume hot-swapped in place
// Preserves camera orientation, zoom, auto-orbit, transfer function, and overlays.
// Uses monotonic generation tokens + AbortController to discard stale in-flight fetches.

export const LOD_STAGE_INSTANT_PRIOR = "instant_prior";
export const LOD_STAGE_PREVIEW_64 = "preview_64";
export const LOD_STAGE_FULL_256 = "full_256";
export const LOD_STAGE_OFFLINE_FALLBACK = "offline_fallback";

export const LOD_STAGE_ORDER = Object.freeze({
  [LOD_STAGE_INSTANT_PRIOR]: 0,
  [LOD_STAGE_OFFLINE_FALLBACK]: 0,
  [LOD_STAGE_PREVIEW_64]: 1,
  [LOD_STAGE_FULL_256]: 2,
});

function clampByte(v) {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return v | 0;
}

function hashSeed(str) {
  const s = String(str || "halosight");
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function isAbortError(err) {
  if (!err) return false;
  if (err.cancelled === true || err.aborted === true) return true;
  const name = typeof err.name === "string" ? err.name : "";
  return name === "AbortError";
}

/**
 * Synthesize an instant (<1 ms at n=32) coarse 3D halo prior matching the requested
 * dataset/field so Frame 0 is immediately interactive with visible gas + stars.
 *
 * @param {object} [opts]
 * @param {number} [opts.n=32] Grid side length (clamped to [16, 64])
 * @param {string} [opts.field='nH'] Gas field key ('nH', 'T', 'Z', 'OVI', 'HI', etc.)
 * @param {string} [opts.scale='CGM'] Physical scale ('ISM', 'CGM', 'ICM', 'IGM')
 * @param {string|number} [opts.datasetId='default'] Dataset or galaxy identifier for deterministic azimuthal phase
 * @param {boolean} [opts.includeStars=true] Whether to also generate the RGBA stellar prior cube
 */
export function generateInstantHaloPrior(opts = {}) {
  const t0 = typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
  const n = Math.max(16, Math.min(64, Math.round(Number(opts.n) || 32)));
  const field = String(opts.field || "nH");
  const scale = String(opts.scale || "CGM").toUpperCase();
  const includeStars = opts.includeStars !== false;
  const seed = hashSeed(`${opts.datasetId || "default"}:${scale}`);
  const phaseA = ((seed & 0xff) / 255) * Math.PI * 2;
  const phaseB = (((seed >>> 8) & 0xff) / 255) * Math.PI * 2;

  const total = n * n * n;
  const gas = new Uint8Array(total);
  const stars = includeStars ? new Uint8Array(total * 4) : null;

  const invHalf = 2.0 / Math.max(1, n - 1);
  const isTemp = field === "T" || field === "temperature";
  const isWarmIon = /^(OVI|OVII|OVIII|CIV|NV|NeVIII|SiIV|Z|metallicity|P|entropy)$/i.test(field);
  const isCoolIon = /^(HI|MgII|SiII|CII|FeII|H2)$/i.test(field);
  const isIcm = scale === "ICM";
  const isIgm = scale === "IGM";

  let idx = 0;
  let sIdx = 0;
  for (let iz = 0; iz < n; iz++) {
    const z = iz * invHalf - 1.0;
    const z2 = z * z;
    for (let iy = 0; iy < n; iy++) {
      const y = iy * invHalf - 1.0;
      const y2 = y * y;
      for (let ix = 0; ix < n; ix++) {
        const x = ix * invHalf - 1.0;
        const r2 = x * x + y2 + z2;
        const r = Math.sqrt(r2);
        const rDisk = Math.sqrt(x * x + y2);

        // Smooth deterministic filamentary modulation (cheap trig, zero allocations)
        const fil =
          0.5 +
          0.28 * Math.sin(3.1 * x + 2.4 * y + phaseA) * Math.cos(2.7 * z - 1.9 * x + phaseB) +
          0.22 * Math.cos(4.3 * y - 3.6 * z + phaseA);

        let gNorm = 0;
        if (isIgm) {
          // Cosmic web filaments + central node
          const node = Math.exp(-r2 * 4.5);
          const web = Math.pow(Math.max(0, fil), 2.2) * Math.exp(-r2 * 0.75);
          gNorm = Math.min(1, 0.55 * node + 0.65 * web);
        } else if (isTemp) {
          // Hot virialized halo shell with cooler central disk
          const virial = Math.exp(-Math.pow((r - 0.34) / 0.42, 2)) * 0.88;
          const diskCool = Math.exp(-(rDisk * rDisk) * 18.0 - z2 * 95.0) * 0.42;
          gNorm = Math.max(0.05, Math.min(1, virial - diskCool + 0.14 * fil));
        } else if (isWarmIon) {
          // Enriched CGM shell + bipolar outflow cones
          const shell = Math.exp(-Math.pow((r - 0.28) / 0.36, 2)) * 0.82;
          const cone = Math.exp(-rDisk * rDisk * 10.0) * Math.exp(-Math.pow(Math.abs(z) - 0.25, 2) * 10.0) * 0.35;
          gNorm = Math.min(1, (shell + cone) * (0.78 + 0.32 * fil));
        } else if (isCoolIon) {
          // Compact disk + cool CGM clouds
          const disk = Math.exp(-rDisk * 6.5 - Math.abs(z) * 26.0);
          const halo = Math.exp(-r * 2.6) * 0.48 * (0.65 + 0.55 * fil);
          gNorm = Math.min(1, 0.92 * disk + halo);
        } else {
          // Default gas density (nH / ICM beta profile + galactic disk)
          const coreScale = isIcm ? 0.26 : 0.14;
          const beta = 1.0 / Math.pow(1.0 + r2 / (coreScale * coreScale), isIcm ? 0.95 : 1.15);
          const disk = isIcm ? 0.0 : 0.45 * Math.exp(-rDisk * 5.2 - Math.abs(z) * 24.0);
          const env = Math.exp(-r2 * 1.15);
          gNorm = Math.min(1, (0.78 * beta + disk) * (0.82 + 0.26 * fil) * env);
        }

        // Smooth edge taper so the prior cube never shows a hard box boundary
        const edge = Math.max(0, 1.0 - Math.max(Math.abs(x), Math.abs(y), Math.abs(z)));
        const taper = edge < 0.12 ? edge / 0.12 : 1.0;
        gas[idx++] = clampByte(Math.round(gNorm * taper * 255));

        if (stars) {
          // Compact stellar bulge + thin exponential disk in RGB, alpha=255 (no synthetic dust artifact)
          const bulge = Math.exp(-r * 13.5);
          const sDisk = Math.exp(-rDisk * 7.8 - Math.abs(z) * 34.0);
          const arm = 0.78 + 0.22 * Math.cos(2.0 * Math.atan2(y, x) - 6.0 * rDisk + phaseA);
          const lumR = Math.min(1, (1.0 * bulge + 0.72 * sDisk * arm) * taper);
          const lumG = Math.min(1, (0.88 * bulge + 0.78 * sDisk * arm) * taper);
          const lumB = Math.min(1, (0.72 * bulge + 0.94 * sDisk * arm) * taper);
          stars[sIdx++] = clampByte(Math.round(lumR * 255));
          stars[sIdx++] = clampByte(Math.round(lumG * 255));
          stars[sIdx++] = clampByte(Math.round(lumB * 255));
          stars[sIdx++] = 255;
        }
      }
    }
  }

  const t1 = typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
  return {
    stage: LOD_STAGE_INSTANT_PRIOR,
    n,
    field,
    scale,
    gas,
    stars,
    generatedMs: Math.max(0, t1 - t0),
  };
}

/**
 * Format a Calm Graphite status descriptor for a given LOD stage.
 * Avoids middle dots, bullets, raw title attributes, and emojis.
 */
export function formatLodStatusDescriptor(stage, opts = {}) {
  const resolution = Number(opts.resolution) || (stage === LOD_STAGE_FULL_256 ? 256 : stage === LOD_STAGE_PREVIEW_64 ? 64 : 32);
  const progress = Math.max(0, Math.min(1, Number(opts.progress ?? (stage === LOD_STAGE_FULL_256 ? 1 : 0))));
  const pct = Math.round(progress * 100);
  const fieldLabel = opts.fieldLabel ? `${opts.fieldLabel} ` : "";

  if (stage === LOD_STAGE_FULL_256) {
    return {
      stage,
      label: `Full ${resolution}³`,
      detail: `${fieldLabel}full ${resolution}³ volume loaded`,
      tooltip: `Streaming complete: ${fieldLabel}full ${resolution}³ volume active`,
      progress: 1,
      resolution,
      offline: false,
      settled: true,
    };
  }
  if (stage === LOD_STAGE_PREVIEW_64) {
    return {
      stage,
      label: pct > 0 && pct < 100 ? `Refining ${pct}%` : "Refining",
      detail: `${fieldLabel}${resolution}³ preview active, streaming full 256³`,
      tooltip: `Progressive LOD: displaying ${resolution}³ preview while full 256³ streams in background`,
      progress: Math.max(0.25, progress),
      resolution,
      offline: false,
      settled: false,
    };
  }
  if (stage === LOD_STAGE_OFFLINE_FALLBACK) {
    return {
      stage,
      label: "Offline Preview",
      detail: opts.detail || `Remote archive unreachable, showing ${resolution}³ coarse preview`,
      tooltip: opts.tooltip || `Remote volume archive unreachable; interactive ${resolution}³ coarse preview active`,
      progress: 1,
      resolution,
      offline: true,
      settled: true,
    };
  }
  return {
    stage: LOD_STAGE_INSTANT_PRIOR,
    label: pct > 10 && pct < 100 ? `Preview ${pct}%` : "Preview",
    detail: `${fieldLabel}coarse preview active, streaming higher resolution`,
    tooltip: `Progressive LOD: instant ${resolution}³ prior active while higher-resolution volume streams`,
    progress: Math.max(0.08, progress),
    resolution,
    offline: false,
    settled: false,
  };
}

/**
 * Create a Progressive Multi-Resolution 3D LOD Controller.
 *
 * Orchestrates:
 *   1. Instant synchronous Frame 0 prior (<1 ms)
 *   2. Optional async 64^3 preview upgrade
 *   3. Async 256^3 full-resolution upgrade
 *   4. Monotonic generation token + AbortController cancellation on switch
 *   5. Graceful offline fallback when remote archive is unreachable
 *
 * @param {object} config
 * @param {function} config.onApplyVolume (volumePayload, meta) => void
 * @param {function} [config.onStatus] (statusDescriptor) => void
 * @param {function} [config.buildPrior] (request) => priorPayload
 * @param {function} [config.fetchPreview64] (request, { signal, onProgress }) => Promise<payload | null>
 * @param {function} config.fetchFull256 (request, { signal, onProgress }) => Promise<payload>
 * @param {number} [config.priorN=32]
 */
export function createProgressiveLodController(config) {
  if (!config || typeof config.onApplyVolume !== "function") {
    throw new Error("createProgressiveLodController requires onApplyVolume callback");
  }
  if (typeof config.fetchFull256 !== "function") {
    throw new Error("createProgressiveLodController requires fetchFull256 callback");
  }

  const onApplyVolume = config.onApplyVolume;
  const onStatus = typeof config.onStatus === "function" ? config.onStatus : () => {};
  const buildPrior = typeof config.buildPrior === "function"
    ? config.buildPrior
    : (req) => generateInstantHaloPrior({
        n: config.priorN || 32,
        field: req.field || "nH",
        scale: req.scale || "CGM",
        datasetId: req.datasetId || req.snapshotId || "default",
        includeStars: req.includeStars !== false,
      });
  const fetchPreview64 = typeof config.fetchPreview64 === "function" ? config.fetchPreview64 : null;
  const fetchFull256 = config.fetchFull256;

  let generation = 0;
  let activeAbort = null;
  let disposed = false;
  let state = {
    generation: 0,
    request: null,
    stage: null,
    resolution: 0,
    offline: false,
    settled: false,
    progress: 0,
    label: "",
    detail: "",
    tooltip: "",
  };

  function emitStatus(stage, opts = {}) {
    const desc = formatLodStatusDescriptor(stage, opts);
    state = {
      ...state,
      ...desc,
      generation: opts.generation ?? generation,
      request: opts.request !== undefined ? opts.request : state.request,
      error: opts.error ?? null,
    };
    onStatus({ ...state });
  }

  function cancel() {
    generation += 1;
    if (activeAbort) {
      try {
        activeAbort.abort();
      } catch {
        // ignore abort errors
      }
      activeAbort = null;
    }
  }

  function dispose() {
    disposed = true;
    cancel();
  }

  /**
   * Begin progressive multi-resolution load for a dataset/snapshot/field.
   * Synchronously applies Frame 0 instant prior before returning a Promise
   * that resolves when streaming finishes (or is superseded/aborted).
   */
  function load(request = {}) {
    if (disposed) {
      return Promise.resolve({ cancelled: true, generation, stage: state.stage });
    }

    // Cancel any previous in-flight LOD stream
    cancel();
    const gen = generation;
    const ac = new AbortController();
    activeAbort = ac;
    const signal = ac.signal;
    const req = {
      datasetId: request.datasetId ?? "default",
      snapshotId: request.snapshotId ?? "snap0",
      field: request.field ?? "nH",
      fieldLabel: request.fieldLabel ?? "",
      scale: request.scale ?? "CGM",
      includeStars: request.includeStars !== false,
      ...request,
    };

    const isCurrent = () => !disposed && gen === generation && !signal.aborted;

    // ---- Stage 0: Synchronous Instant Prior (<1 ms, Frame 0 never blank) ----
    const prior = buildPrior(req);
    const priorN = Number(prior?.n) || config.priorN || 32;
    let bestStage = LOD_STAGE_INSTANT_PRIOR;
    let bestResolution = priorN;

    onApplyVolume(prior, {
      stage: LOD_STAGE_INSTANT_PRIOR,
      generation: gen,
      request: req,
      preserveViewState: true,
      resolution: priorN,
    });
    emitStatus(LOD_STAGE_INSTANT_PRIOR, {
      generation: gen,
      request: req,
      resolution: priorN,
      progress: 0.08,
      fieldLabel: req.fieldLabel,
    });

    // ---- Stage 1 & 2: Asynchronous Progressive Refinement ----
    const run = (async () => {
      let previewOk = false;
      let lastError = null;

      if (fetchPreview64) {
        try {
          const preview = await fetchPreview64(req, {
            signal,
            onProgress: (frac) => {
              if (!isCurrent()) return;
              const p = 0.08 + 0.37 * Math.max(0, Math.min(1, Number(frac) || 0));
              emitStatus(LOD_STAGE_INSTANT_PRIOR, {
                generation: gen,
                request: req,
                resolution: priorN,
                progress: p,
                fieldLabel: req.fieldLabel,
              });
            },
          });
          if (!isCurrent()) {
            return { cancelled: true, generation: gen, stage: state.stage };
          }
          if (preview) {
            const pN = Number(preview.n) || 64;
            bestStage = LOD_STAGE_PREVIEW_64;
            bestResolution = pN;
            previewOk = true;
            onApplyVolume(preview, {
              stage: LOD_STAGE_PREVIEW_64,
              generation: gen,
              request: req,
              preserveViewState: true,
              resolution: pN,
            });
            emitStatus(LOD_STAGE_PREVIEW_64, {
              generation: gen,
              request: req,
              resolution: pN,
              progress: 0.48,
              fieldLabel: req.fieldLabel,
            });
          }
        } catch (err) {
          if (!isCurrent() || isAbortError(err)) {
            return { cancelled: true, generation: gen, stage: state.stage };
          }
          lastError = err;
          // Preview failed, continue attempting full resolution
        }
      }

      try {
        const full = await fetchFull256(req, {
          signal,
          onProgress: (frac) => {
            if (!isCurrent()) return;
            const base = previewOk ? 0.48 : 0.12;
            const p = base + (0.98 - base) * Math.max(0, Math.min(1, Number(frac) || 0));
            emitStatus(previewOk ? LOD_STAGE_PREVIEW_64 : LOD_STAGE_INSTANT_PRIOR, {
              generation: gen,
              request: req,
              resolution: bestResolution,
              progress: p,
              fieldLabel: req.fieldLabel,
            });
          },
        });
        if (!isCurrent()) {
          return { cancelled: true, generation: gen, stage: state.stage };
        }
        if (full) {
          const fullN = Number(full.n) || 256;
          bestStage = LOD_STAGE_FULL_256;
          bestResolution = fullN;
          onApplyVolume(full, {
            stage: LOD_STAGE_FULL_256,
            generation: gen,
            request: req,
            preserveViewState: true,
            resolution: fullN,
          });
          emitStatus(LOD_STAGE_FULL_256, {
            generation: gen,
            request: req,
            resolution: fullN,
            progress: 1,
            fieldLabel: req.fieldLabel,
          });
          if (activeAbort === ac) activeAbort = null;
          return { cancelled: false, generation: gen, stage: LOD_STAGE_FULL_256, resolution: fullN };
        }
      } catch (err) {
        if (!isCurrent() || isAbortError(err)) {
          return { cancelled: true, generation: gen, stage: state.stage };
        }
        lastError = err;
      }

      // Graceful offline fallback: keep best rendered coarse/preview volume on screen
      if (!isCurrent()) {
        return { cancelled: true, generation: gen, stage: state.stage };
      }
      if (activeAbort === ac) activeAbort = null;
      emitStatus(LOD_STAGE_OFFLINE_FALLBACK, {
        generation: gen,
        request: req,
        resolution: bestResolution,
        progress: 1,
        fieldLabel: req.fieldLabel,
        error: lastError ? String(lastError.message || lastError) : "Remote volume unavailable",
      });
      return {
        cancelled: false,
        offline: true,
        generation: gen,
        stage: LOD_STAGE_OFFLINE_FALLBACK,
        resolution: bestResolution,
        previousStage: bestStage,
        error: lastError,
      };
    })();

    return run;
  }

  return {
    load,
    cancel,
    dispose,
    getGeneration: () => generation,
    getState: () => ({ ...state }),
  };
}
