// Progressive 3D LOD helpers for the HaloSight volume viewer (Wave 85A, revised).
//   Frame 0: a procedural placeholder shape (not simulation data), shown only while the first real level loads.
//   Then each manifest level of the current view is fetched, bound and drawn as it arrives (createLodQueue).
//   The HUD reports the finest real level that is bound and its real grid size (lodProgressState).
// The placeholder is never a terminal state: on success it is dropped, on failure it is unbound and the error shown.

// Stage values are the host protocol (Viewport3D.ts CSS keys on data-stage); "preview_64" and "full_256" are
// historical names: the text shown always comes from the bound manifest level, not from these names.
export const LOD_STAGE_INSTANT_PRIOR = "instant_prior";
export const LOD_STAGE_PREVIEW_64 = "preview_64";
export const LOD_STAGE_FULL_256 = "full_256";
export const LOD_STAGE_PARTIAL = "partial";

function clampByte(v) {
  if (!(v > 0)) return 0;
  if (v >= 255) return 255;
  return v | 0;
}

function safeString(v) {
  if (v == null || typeof v === "symbol") return "";
  try {
    return String(v);
  } catch {
    return "";
  }
}

function parseFiniteNumber(v) {
  if (v == null || typeof v === "boolean" || typeof v === "symbol") return NaN;
  try {
    if (typeof v === "string" && v.trim() === "") return NaN;
    const n = Number(v);
    return Number.isFinite(n) ? n : NaN;
  } catch {
    return NaN;
  }
}

function uniqueTrimmedList(xs) {
  if (!Array.isArray(xs)) return [];
  const seen = new Set();
  const out = [];
  for (const x of xs) {
    const s = safeString(x).trim();
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

function hashSeed(str) {
  const s = safeString(str) || "halosight";
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * Synthesize a coarse procedural halo placeholder (gas + stars) for Frame 0. It contains no simulation data.
 * Cost: a few milliseconds at n=32 (about 5 ms gas only, 10 ms with stars, measured with node on a cluster CPU).
 *
 * @param {object} [opts]
 * @param {number} [opts.n=32] Grid side length (clamped to [16, 64])
 * @param {string} [opts.field='nH'] Gas field key ('nH', 'T', 'Z', 'OVI', 'HI', etc.)
 * @param {string} [opts.scale='CGM'] Physical scale ('ISM', 'CGM', 'ICM', 'IGM')
 * @param {string|number} [opts.datasetId='default'] Dataset or galaxy identifier for deterministic azimuthal phase
 * @param {boolean} [opts.includeStars=true] Whether to also generate the RGBA stellar placeholder cube
 */
export function generateInstantHaloPrior(opts = {}) {
  const now = () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());
  const t0 = now();
  const safeOpts = opts && typeof opts === "object" ? opts : {};
  const rawN = parseFiniteNumber(safeOpts.n);
  const n = Number.isFinite(rawN) && rawN > 0 ? Math.max(16, Math.min(64, Math.round(rawN))) : 32;
  const field = safeString(safeOpts.field).trim() || "nH";
  const scale = (safeString(safeOpts.scale).trim() || "CGM").toUpperCase();
  const includeStars = safeOpts.includeStars !== false;
  const seed = hashSeed(`${safeString(safeOpts.datasetId) || "default"}:${scale}`);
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

  const t1 = now();
  const elapsedMs = t1 - t0;
  return {
    stage: LOD_STAGE_INSTANT_PRIOR,
    n,
    field,
    scale,
    gas,
    stars,
    generatedMs: Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0,
  };
}

/**
 * HUD descriptor for a progressive-LOD stage. No middle dots, bullets, raw title attributes or emoji.
 * opts: {level, resolution (the bound level's real n), progress, fieldLabel, pending: [levels], failed: [levels]}
 */
export function formatLodStatusDescriptor(stage, opts = {}) {
  const safeOpts = opts && typeof opts === "object" ? opts : {};
  const rawN = parseFiniteNumber(safeOpts.resolution);
  const n = Number.isFinite(rawN) && rawN > 0 ? Math.round(rawN) : 0;
  const size = n ? `${n}³` : "";
  const level = safeOpts.level ? safeString(safeOpts.level).trim() : "";
  const shown = [level, size].filter(Boolean).join(" ");
  const rawProgress = parseFiniteNumber(safeOpts.progress);
  const safeProgress = Number.isFinite(rawProgress) ? Math.max(0, Math.min(1, rawProgress)) : 0;
  const pct = Math.round(safeProgress * 100);
  const rawField = safeOpts.fieldLabel ? safeString(safeOpts.fieldLabel).trim() : "";
  const fieldLabel = rawField ? `${rawField} ` : "";
  const list = xs => uniqueTrimmedList(xs).join(", ");
  const base = {stage, level, resolution: n, offline: false};

  if (stage === LOD_STAGE_FULL_256) {
    return {...base, label: shown || "Loaded", detail: shown ? `${fieldLabel}${shown} loaded`.trim() : (rawField ? `${rawField} loaded` : "Loaded"),
      tooltip: `All levels for this view loaded${shown ? `, finest ${shown}` : ""}`, progress: 1, settled: true};
  }
  if (stage === LOD_STAGE_PARTIAL) {
    const bad = list(safeOpts.failed) || "Some levels";
    return {...base, label: "Partial", detail: `${fieldLabel}${bad} failed to load, showing ${shown || "loaded levels"}`.trim(),
      tooltip: `${bad} failed to load; showing ${shown || "the levels already loaded"}`, progress: 1, settled: true};
  }
  if (stage === LOD_STAGE_PREVIEW_64) {
    const next = list(safeOpts.pending) || "finer levels";
    return {...base, label: pct > 0 && pct < 100 ? `Refining ${pct}%` : "Refining",
      detail: shown ? `${fieldLabel}${shown} shown, loading ${next}`.trim() : `${fieldLabel}loading ${next}`.trim(),
      tooltip: shown ? `Showing ${shown}, loading ${next}` : `Loading ${next}`,
      progress: Math.max(0.25, pct / 100), settled: false};
  }
  return {...base, stage: LOD_STAGE_INSTANT_PRIOR, level: "", resolution: 0,
    label: pct > 0 && pct < 100 ? `Loading ${pct}%` : "Loading",
    detail: `${fieldLabel}loading the first level, placeholder shape shown`.trim(),
    tooltip: "Placeholder shape, not simulation data, until the first level loads",
    progress: Math.max(0.08, pct / 100), settled: false};
}

const levelIndex = L => {
  if (typeof L === "number") return Number.isFinite(L) && L >= 0 ? L : -1;
  const m = /^[A-Za-z]?(\d+)$/.exec(safeString(L).trim());
  if (!m) return -1;
  const idx = Number(m[1]);
  return Number.isFinite(idx) && idx >= 0 ? idx : -1;
};

/**
 * Decide the HUD state from the current plan.
 * items: one entry per planned cube, {level, n, real, failed, own}; `own` marks the shown field's own cubes
 * (not stars or weights), whose finest real level is what the HUD reports. Returns null when nothing is bound
 * and nothing is still loading (the caller reports that error itself).
 */
export function lodProgressState(items, progress = 0) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const valid = items.filter(x => x && typeof x === "object");
  if (!valid.length) return null;
  const rawProgress = parseFiniteNumber(progress);
  const safeProgress = Number.isFinite(rawProgress) ? Math.max(0, Math.min(1, rawProgress)) : 0;
  const names = xs => uniqueTrimmedList(xs.map(x => x.level));
  const bound = valid.filter(x => x.own && x.real).sort((a, b) => levelIndex(a.level) - levelIndex(b.level));
  const top = bound[bound.length - 1];
  const pending = valid.filter(x => !x.real && !x.failed), bad = valid.filter(x => x.failed);
  if (!top) return pending.length ? {stage: LOD_STAGE_INSTANT_PRIOR, opts: {progress: safeProgress}} : null;
  const rawN = parseFiniteNumber(top.n);
  const resolution = Number.isFinite(rawN) && rawN > 0 ? Math.round(rawN) : 0;
  const at = {level: safeString(top.level).trim(), resolution};
  if (pending.length) return {stage: LOD_STAGE_PREVIEW_64, opts: {...at, progress: safeProgress, pending: names(pending)}};
  if (bad.length) return {stage: LOD_STAGE_PARTIAL, opts: {...at, failed: names(bad)}};
  return {stage: LOD_STAGE_FULL_256, opts: at};
}

/**
 * The viewer's staged download queue. `plan` = the keys the current view uses, in priority order; first-frame keys
 * always start at once (priority 0), at most `par` background keys download at once, keys a newer plan no longer
 * names are not started, and waiters for them are rejected with {cancelled: true}.
 *
 * cfg: {par, isReady(key), isPending(key), fetch(key, prio) -> Promise, isStopped(), onLoaded(key),
 *       onFailed(key, err), onSettled(), retryDelayMs = 3000, setTimer = setTimeout, clearTimer = clearTimeout}
 * A failed background key is retried twice (retryDelayMs, then 2x later) while it is still failed;
 * a cancelled fetch is never counted as a failure.
 */
export function createLodQueue(cfg) {
  const safeCfg = cfg && typeof cfg === "object" ? cfg : {};
  const isReadyFn = typeof safeCfg.isReady === "function" ? safeCfg.isReady : () => false;
  const isPendingFn = typeof safeCfg.isPending === "function" ? safeCfg.isPending : () => false;
  const fetchFn = typeof safeCfg.fetch === "function" ? safeCfg.fetch : null;
  const isStoppedFn = typeof safeCfg.isStopped === "function" ? safeCfg.isStopped : () => false;
  const onLoadedFn = typeof safeCfg.onLoaded === "function" ? safeCfg.onLoaded : null;
  const onFailedFn = typeof safeCfg.onFailed === "function" ? safeCfg.onFailed : null;
  const onSettledFn = typeof safeCfg.onSettled === "function" ? safeCfg.onSettled : null;
  const rawPar = parseFiniteNumber(safeCfg.par);
  const par = Number.isFinite(rawPar) && rawPar >= 1 ? Math.floor(rawPar) : 1;
  const toDelay = (v, fallback) => {
    const n = parseFiniteNumber(v);
    return n >= 0 ? n : fallback;
  };
  const MAX_TIMER_MS = 2147483647;
  const retryDelayMs = toDelay(safeCfg.retryDelayMs, 3000);
  const cooldownMs = toDelay(safeCfg.cooldownMs, 250);
  const hasCustomTimer = typeof safeCfg.setTimer === "function";
  const setTimer = hasCustomTimer ? safeCfg.setTimer : setTimeout;
  const clearTimer = typeof safeCfg.clearTimer === "function" ? safeCfg.clearTimer : (hasCustomTimer ? null : clearTimeout);
  let plan = [], planSet = new Set(), first = new Set(), active = 0, planEpoch = 0;
  const failed = new Map(), waiters = new Map(), tries = new Map(), cool = new Map(), spins = new Map();
  const timers = new Set();

  function schedule(fn, ms) {
    let done = false;
    const delay = Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_TIMER_MS) : 0;
    let id;
    id = setTimer(() => {
      done = true;
      if (id !== undefined && id !== null) timers.delete(id);
      fn();
    }, delay);
    if (!done && id !== undefined && id !== null) timers.add(id);
    return id;
  }
  function clearScheduledTimers() {
    if (clearTimer) {
      try {
        for (const id of timers) clearTimer(id);
      } finally {
        timers.clear();
      }
      return;
    }
    timers.clear();
  }
  function cancelAllWaiters(reason) {
    const err = Object.assign(new Error(reason), {cancelled: true});
    const pending = Array.from(waiters.values());
    waiters.clear();
    for (const ws of pending) {
      for (const [, rej] of ws) rej(err);
    }
  }
  function stopCleanup() {
    clearScheduledTimers();
    cancelAllWaiters("queue stopped");
  }
  // A fetch that resolves or is cancelled while its key is still not ready must not be re-requested in the same
  // microtask chain: that spun the main thread forever. Two quick re-requests are allowed (a view change can cancel
  // and re-ask), then the key is held out of pump() for a beat.
  function hold(key) {
    if (isStoppedFn() || !planSet.has(key)) return;
    if (isReadyFn(key)) { spins.delete(key); return; }
    const n = (spins.get(key) || 0) + 1; spins.set(key, n);
    if (n <= 2 || cool.has(key)) return;
    const token = {};
    const epoch = planEpoch;
    cool.set(key, token);
    schedule(() => {
      if (cool.get(key) === token) cool.delete(key);
      if (!isStoppedFn() && planEpoch === epoch) pump();
    }, cooldownMs);
  }
  function settle(key, err) {
    const ws = waiters.get(key); if (!ws) return; waiters.delete(key);
    for (const [res, rej] of ws) {
      if (err) rej(err);
      else res();
    }
  }
  function wait(key) {
    if (key == null || (typeof key === "string" && key.trim() === "")) {
      return Promise.reject(Object.assign(new Error("invalid queue key"), {cancelled: true}));
    }
    if (isReadyFn(key)) return Promise.resolve();
    if (failed.has(key)) return Promise.reject(failed.get(key));
    if (isStoppedFn()) {
      stopCleanup();
      return Promise.reject(Object.assign(new Error("queue stopped"), {cancelled: true}));
    }
    return new Promise((res, rej) => { if (!waiters.has(key)) waiters.set(key, []); waiters.get(key).push([res, rej]); });
  }
  function pump() {
    if (isStoppedFn()) { stopCleanup(); return; }
    if (!fetchFn) return;
    const epoch = planEpoch;
    for (const key of plan) {
      if (isStoppedFn()) { stopCleanup(); return; }
      if (epoch !== planEpoch) return;
      if (isReadyFn(key) || isPendingFn(key) || failed.has(key) || cool.has(key)) continue;
      const isFirst = first.has(key); if (!isFirst && active >= par) break;
      active++;
      let req;
      try {
        req = Promise.resolve(fetchFn(key, isFirst ? 0 : 1));
      } catch (err) {
        req = Promise.reject(err);
      }
      req.then(() => {
        if (isStoppedFn()) { stopCleanup(); return; }
        if (!planSet.has(key)) return;
        let loadErr = null;
        if (onLoadedFn) {
          try {
            onLoadedFn(key);
          } catch (err) {
            loadErr = err;
          }
        }
        settle(key, loadErr);
        hold(key);
      }, x => {
        if (isStoppedFn()) { stopCleanup(); return; }
        if (!planSet.has(key)) return;
        if (x?.cancelled) { settle(key, x); hold(key); return; }
        failed.set(key, x);
        if (onFailedFn) {
          try {
            onFailedFn(key, x);
          } catch {
            // Preserve the fetch error for waiters and retry scheduling even if onFailed throws.
          }
        }
        settle(key, x);
        const n = (tries.get(key) || 0) + 1; tries.set(key, n);
        const retryEpoch = planEpoch;
        if (!isFirst && n <= 2) {
          schedule(() => {
            if (!isStoppedFn() && planEpoch === retryEpoch && failed.get(key) === x) {
              failed.delete(key);
              pump();
            }
          }, retryDelayMs * n);
        }
      }).finally(() => {
        active = Math.max(0, active - 1);
        if (isStoppedFn()) { stopCleanup(); return; }
        if (onSettledFn) {
          try {
            onSettledFn();
          } catch {
            // Keep queue pumping if the observer callback throws.
          }
        }
        pump();
      });
    }
  }
  function setPlan(keys, firstKeys = []) {
    const nextPlanSet = new Set();
    const nextPlan = [];
    if (Array.isArray(keys)) {
      for (const k of keys) {
        if (k != null && (typeof k !== "string" || k.trim() !== "") && !nextPlanSet.has(k)) {
          nextPlanSet.add(k);
          nextPlan.push(k);
        }
      }
    }
    const nextFirst = new Set();
    if (Array.isArray(firstKeys)) {
      for (const k of firstKeys) {
        if (nextPlanSet.has(k)) nextFirst.add(k);
      }
    }
    for (const [key, ws] of waiters) if (!nextPlanSet.has(key)) {
      waiters.delete(key);
      for (const w of ws) w[1](Object.assign(new Error("superseded by a newer view"), {cancelled: true}));
    }
    for (const key of tries.keys()) if (!nextPlanSet.has(key)) tries.delete(key);
    clearScheduledTimers();
    planEpoch++;
    plan = nextPlan; planSet = nextPlanSet; first = nextFirst; failed.clear(); cool.clear(); spins.clear(); pump();
  }
  return {setPlan, pump, wait, failed, get plan() { return plan.slice(); }, get active() { return active; }};
}
