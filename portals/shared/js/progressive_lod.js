// Progressive 3D LOD helpers for the HaloSight volume viewer (Wave 85A, revised).
//   Each manifest level of the current view is fetched, bound and drawn as it arrives (createLodQueue). Until the
//   first one is in, the view stays empty: nothing but simulation data is ever drawn.
//   The HUD reports the finest level that is bound and its real grid size (lodProgressState).

// Stage values are the host protocol (Viewport3D.ts CSS keys on data-stage); "instant_prior" (nothing loaded yet),
// "preview_64" and "full_256" are historical names: the text shown always comes from the bound manifest level.
export const LOD_STAGE_INSTANT_PRIOR = "instant_prior";
export const LOD_STAGE_PREVIEW_64 = "preview_64";
export const LOD_STAGE_FULL_256 = "full_256";
export const LOD_STAGE_PARTIAL = "partial";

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
    detail: `${fieldLabel}loading the first level`.trim(),
    tooltip: "Loading the first level",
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
