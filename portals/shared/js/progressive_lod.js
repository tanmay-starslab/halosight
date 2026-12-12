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
 * HUD descriptor for a progressive-LOD stage. No middle dots, bullets, raw title attributes or emoji.
 * opts: {level, resolution (the bound level's real n), progress, fieldLabel, pending: [levels], failed: [levels]}
 */
export function formatLodStatusDescriptor(stage, opts = {}) {
  const n = Number(opts.resolution) || 0;
  const size = n ? `${n}³` : "";
  const level = opts.level ? String(opts.level) : "";
  const shown = [level, size].filter(Boolean).join(" ");
  const pct = Math.round(Math.max(0, Math.min(1, Number(opts.progress) || 0)) * 100);
  const fieldLabel = opts.fieldLabel ? `${opts.fieldLabel} ` : "";
  const list = xs => (Array.isArray(xs) && xs.length ? xs.join(", ") : "");
  const base = {stage, level, resolution: n, offline: false};

  if (stage === LOD_STAGE_FULL_256) {
    return {...base, label: shown || "Loaded", detail: `${fieldLabel}${shown} loaded`.trim(),
      tooltip: `All levels for this view loaded${shown ? `, finest ${shown}` : ""}`, progress: 1, settled: true};
  }
  if (stage === LOD_STAGE_PARTIAL) {
    const bad = list(opts.failed) || "Some levels";
    return {...base, label: "Partial", detail: `${fieldLabel}${bad} failed to load, showing ${shown}`.trim(),
      tooltip: `${bad} failed to load; showing ${shown || "the levels already loaded"}`, progress: 1, settled: true};
  }
  if (stage === LOD_STAGE_PREVIEW_64) {
    const next = list(opts.pending) || "finer levels";
    return {...base, label: pct > 0 && pct < 100 ? `Refining ${pct}%` : "Refining",
      detail: `${fieldLabel}${shown} shown, loading ${next}`.trim(), tooltip: `Showing ${shown}, loading ${next}`,
      progress: Math.max(0.25, pct / 100), settled: false};
  }
  return {...base, stage: LOD_STAGE_INSTANT_PRIOR, level: "", resolution: 0,
    label: pct > 0 && pct < 100 ? `Loading ${pct}%` : "Loading",
    detail: `${fieldLabel}loading the first level, placeholder shape shown`.trim(),
    tooltip: "Placeholder shape, not simulation data, until the first level loads",
    progress: Math.max(0.08, pct / 100), settled: false};
}

const levelIndex = L => Number(String(L).slice(1)) || 0;

/**
 * Decide the HUD state from the current plan.
 * items: one entry per planned cube, {level, n, real, failed, own}; `own` marks the shown field's own cubes
 * (not stars or weights), whose finest real level is what the HUD reports. Returns null when nothing is bound
 * and nothing is still loading (the caller reports that error itself).
 */
export function lodProgressState(items, progress = 0) {
  const names = xs => [...new Set(xs.map(x => x.level))];
  const bound = items.filter(x => x.own && x.real).sort((a, b) => levelIndex(a.level) - levelIndex(b.level));
  const top = bound[bound.length - 1];
  const pending = items.filter(x => !x.real && !x.failed), bad = items.filter(x => x.failed);
  if (!top) return pending.length ? {stage: LOD_STAGE_INSTANT_PRIOR, opts: {progress}} : null;
  const at = {level: top.level, resolution: Number(top.n) || 0};
  if (pending.length) return {stage: LOD_STAGE_PREVIEW_64, opts: {...at, progress, pending: names(pending)}};
  if (bad.length) return {stage: LOD_STAGE_PARTIAL, opts: {...at, failed: names(bad)}};
  return {stage: LOD_STAGE_FULL_256, opts: at};
}

/**
 * The viewer's staged download queue. `plan` = the keys the current view uses, in priority order; first-frame keys
 * always start at once (priority 0), at most `par` background keys download at once, keys a newer plan no longer
 * names are not started, and waiters for them are rejected with {cancelled: true}.
 *
 * cfg: {par, isReady(key), isPending(key), fetch(key, prio) -> Promise, isStopped(), onLoaded(key),
 *       onFailed(key, err), onSettled(), retryDelayMs = 3000, setTimer = setTimeout}
 * A failed background key is retried twice (retryDelayMs, then 2x later) while it is still failed;
 * a cancelled fetch is never counted as a failure.
 */
export function createLodQueue(cfg) {
  const {par, isReady, isPending, fetch, isStopped = () => false} = cfg;
  const retryDelayMs = cfg.retryDelayMs ?? 3000, setTimer = cfg.setTimer || setTimeout;
  let plan = [], first = new Set(), active = 0;
  const failed = new Map(), waiters = new Map(), tries = new Map(), cool = new Set(), spins = new Map();
  // A fetch that resolves or is cancelled while its key is still not ready must not be re-requested in the same
  // microtask chain: that spun the main thread forever. Two quick re-requests are allowed (a view change can cancel
  // and re-ask), then the key is held out of pump() for a beat.
  function hold(key) {
    if (isReady(key)) { spins.delete(key); return; }
    const n = (spins.get(key) || 0) + 1; spins.set(key, n);
    if (n <= 2 || cool.has(key)) return; cool.add(key);
    setTimer(() => { cool.delete(key); if (!isStopped()) pump(); }, cfg.cooldownMs ?? 250);
  }
  function settle(key, err) {
    const ws = waiters.get(key); if (!ws) return; waiters.delete(key);
    for (const [res, rej] of ws) (err ? rej(err) : res());
  }
  function wait(key) {
    if (isReady(key)) return Promise.resolve();
    if (failed.has(key)) return Promise.reject(failed.get(key));
    return new Promise((res, rej) => { if (!waiters.has(key)) waiters.set(key, []); waiters.get(key).push([res, rej]); });
  }
  function pump() {
    if (isStopped()) return;
    for (const key of plan) {
      if (isReady(key) || isPending(key) || failed.has(key) || cool.has(key)) continue;
      const isFirst = first.has(key); if (!isFirst && active >= par) break;
      active++;
      Promise.resolve(fetch(key, isFirst ? 0 : 1)).then(() => { cfg.onLoaded?.(key); settle(key, null); hold(key); },
        x => { if (x?.cancelled) { settle(key, x); hold(key); return; }
          failed.set(key, x); cfg.onFailed?.(key, x); settle(key, x);
          const n = (tries.get(key) || 0) + 1; tries.set(key, n);
          if (!isFirst && n <= 2) setTimer(() => { if (!isStopped() && failed.get(key) === x) { failed.delete(key); pump(); } }, retryDelayMs * n); })
        .finally(() => { active--; if (!isStopped()) { cfg.onSettled?.(); pump(); } });
    }
  }
  function setPlan(keys, firstKeys = []) {
    for (const [key, ws] of [...waiters]) if (!keys.includes(key)) {
      waiters.delete(key);
      for (const w of ws) w[1](Object.assign(new Error("superseded by a newer view"), {cancelled: true}));
    }
    plan = keys; first = new Set(firstKeys); failed.clear(); cool.clear(); spins.clear(); pump();
  }
  return {setPlan, pump, wait, failed, get plan() { return plan; }, get active() { return active; }};
}
