// Headless volume core shared by the explainer's 3D stage (explainer v2, U_stage; DESIGN_final §3.4, C_eng P1-3).
// It holds the GPU residency of the explorer's gas cubes (L0 ±400, L1 ±100, optional L2 ±25 kpc; vizload.js loader, same
// manifest, same content-hashed files and CacheStorage as the explorer) and binds them to the uniforms of raymarch.js's
// makeMaterial / makeStoryMaterial. viewer3d.js keeps its own copy of this logic (the explorer is unchanged); this module
// is what the story uses, written so the explorer could adopt it later.
//
// What it adds over viewer3d.js:
// - sliced uploads: a level is allocated with texStorage3D (three: source.dataReady = false) and filled with texSubImage3D
//   (renderer.copyTextureToTexture3D) in batches of `slices` z-slices, at most `budgetMs` per frame in pump(), so a 16.7 MB
//   field (67 MB packed velocity) never makes a long task on the main thread; a level is bound only once complete;
// - priorities and prefetch: request(field, level, prio) is idempotent; lower prio loads and uploads first;
// - the packed velocity cube comes from vizload.packVelocityOffThread (a worker), not the main thread;
// - synthetic levels for tests (setSynthetic), no DOM.
//
// API: createVolCore({T, renderer, manifest, base, fallbackBase, cache, budgetBytes, slices, budgetMs}) -> core
//   core.request(field, level, prio = 1) -> Promise<entry>       field: a manifest gas field key or "vel"
//   core.has(field, level) -> bool (resident and complete)        core.state(field, level) -> "absent"|"loading"|"uploading"|"ready"|"failed"
//   core.pump(nowMs?) -> {uploadedSlices, ms}                     call once per frame before drawing
//   core.bind(U, {color, weight, vel}) -> {color, weight}         sets uGas*/uW*/uVel*, *Have and ranges; returns the levels bound
//   core.field(key) -> manifest field meta                        core.gpuBytes(), core.stats, core.dispose()
//   core.setSynthetic(field, level, Uint8Array, {vmin, vmax})     test hook: a resident level without a network load
//   core.prewarm({r8, rgba, n, yieldFn}) -> Promise                allocate and first-touch a texture pool (behind the gate)
//   core.drop(field, level)                                        release one level (its texture returns to the pool)
import {makeLoader, packVelocityOffThread} from "./vizload.js?v=20261124c";
import {VEL_COMP_KEYS} from "./vizdata.js?v=20261124c";

export const LEVELS = ["L0", "L1", "L2"];
export const SLICES_DEFAULT = 16, BUDGET_MS_DEFAULT = 4;

const validDim = n => Number.isInteger(n) && n >= 1;
const isUint8Array = data => data instanceof Uint8Array || Object.prototype.toString.call(data) === "[object Uint8Array]";
function validateCubeBuffer(n, data, rgba, label) {
  if (!validDim(n)) throw new RangeError(`volcore: invalid ${label} dimension ${n}`);
  if (!isUint8Array(data)) throw new TypeError(`volcore: ${label} buffer must be a Uint8Array`);
  const expected = n * n * n * (rgba ? 4 : 1);
  if (!Number.isSafeInteger(expected) || expected < 1) throw new RangeError(`volcore: ${label} byte size overflow for n=${n}`);
  if (data.length !== expected) throw new RangeError(`volcore: ${label} buffer length ${data.length} !== expected ${expected} (n=${n})`);
}
function sanitizeRange(vmin, vmax, fallbackMin = 0, fallbackMax = 1) {
  const loOk = Number.isFinite(vmin), hiOk = Number.isFinite(vmax);
  let lo = loOk ? vmin : fallbackMin;
  let hi = hiOk ? vmax : fallbackMax;
  if (!loOk && hiOk) lo = hi - 1;
  else if (loOk && !hiOk) hi = lo + 1;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = fallbackMin; hi = fallbackMax; }
  if (hi < lo) { const tmp = lo; lo = hi; hi = tmp; }
  if (!(hi > lo)) {
    const eps = Math.max(1e-6, Math.abs(lo) * 1e-6);
    hi = lo + eps;
    if (!Number.isFinite(hi) || !(hi > lo)) {
      hi = lo;
      lo = hi - eps;
      if (!Number.isFinite(lo) || !(hi > lo)) { lo = fallbackMin; hi = fallbackMax; }
    }
  }
  return {vmin: lo, vmax: hi};
}

export function createVolCore({T, renderer, manifest, base = "", fallbackBase = null, cache = true, budgetBytes = 448e6,
  slices = SLICES_DEFAULT, budgetMs = BUDGET_MS_DEFAULT, loader = null, pool = null, diag = false, fence = false, onQueued = null} = {}) {
  const safeSlices = Number.isFinite(slices) && slices >= 1 ? Math.floor(slices) : SLICES_DEFAULT;
  const safeBudgetMs = Number.isFinite(budgetMs) && budgetMs >= 0 ? budgetMs : BUDGET_MS_DEFAULT;
  const safeBudgetBytes = typeof budgetBytes === "number" && !Number.isNaN(budgetBytes) && budgetBytes >= 0 ? budgetBytes : 448e6;
  const ld = loader || (manifest ? makeLoader({manifest, base, fallbackBase, cache}) : null);
  const E = new Map();               // key "field|L" -> entry
  const stats = {loads: [], uploads: [], maxPumpMs: 0, maxSliceMs: 0};
  const key = (f, L) => `${f}|${L}`;
  const velScale = () => { const v = manifest?.gas?.vectors?.v?.V; return Number.isFinite(v) && v > 0 ? v : 600; };
  const field = k => {
    if (k === "vel") { const v = velScale(); return {vmin: -v, vmax: v}; }
    const raw = manifest?.gas?.fields?.[k] || E.get(key(k, "L0"))?.meta || E.get(key(k, "L1"))?.meta || E.get(key(k, "L2"))?.meta || null;
    if (!raw) return null;
    if (!Number.isFinite(raw.vmin) || !Number.isFinite(raw.vmax) || !(raw.vmax > raw.vmin)) {
      return {...raw, ...sanitizeRange(raw.vmin, raw.vmax)};
    }
    return raw;
  };
  const nOf = L => { const n = manifest?.levels?.[L]?.n; return validDim(n) ? n : 256; };
  let uploadQ = [];                  // entries in state "uploading", ordered by prio then request time
  let seq = 0;
  let disposed = false;

  /* texture pool (S0 finding): the first write into a freshly allocated 3D texture makes the driver zero-initialise all of it
     (ANGLE/Vulkan on an A100: up to 500 ms for a 67 MB RGBA level; SwiftShader ~35 ms for any size), a long task no slicing
     avoids. prewarm() allocates and touches the pool's textures once, behind the gate; later loads reuse a free slot (an
     evicted level's texture goes back to the pool), so no first touch happens in flight. Without a free slot a fresh texture
     is allocated (and pays the first touch). */
  const free = {r8: [], rgba: []}; let poolN = 0;
  function newTex(n, rgba) {
    if (!validDim(n)) throw new RangeError(`volcore: invalid texture dimension ${n}`);
    const dst = new T.Data3DTexture(null, n, n, n);
    dst.format = rgba ? T.RGBAFormat : T.RedFormat; dst.type = T.UnsignedByteType; dst.minFilter = dst.magFilter = T.LinearFilter;
    dst.wrapS = dst.wrapT = dst.wrapR = T.ClampToEdgeWrapping; dst.unpackAlignment = 1; dst.generateMipmaps = false;
    dst.image = {data: null, width: n, height: n, depth: n}; dst.source.dataReady = false; dst.needsUpdate = true;
    renderer.initTexture(dst);                         // texStorage3D only (dataReady false): no upload
    return dst;
  }
  /* write slices z0..z1 of data (n³·c bytes) into tex: raw texSubImage3D on a subarray, bound through three's state tracker;
     the stub renderers of the unit tests (no properties) use copyTextureToTexture3D */
  function putSlices(tex, data, n, c, z0, z1, src) {
    if (!validDim(n) || (c !== 1 && c !== 4) || !Number.isInteger(z0) || !Number.isInteger(z1) || z0 < 0 || z1 > n) {
      throw new RangeError(`volcore: invalid slice upload bounds z=[${z0},${z1}) n=${n} c=${c}`);
    }
    if (z1 <= z0) return;
    if (!isUint8Array(data)) throw new TypeError("volcore: slice buffer must be a Uint8Array");
    const start = z0 * n * n * c, end = z1 * n * n * c;
    if (!Number.isSafeInteger(end) || data.length < end) {
      throw new RangeError(`volcore: truncated slice buffer (${data.length} < ${end} bytes)`);
    }
    const gl = renderer.getContext?.(), wt = gl && renderer.properties?.get(tex).__webglTexture;
    if (!wt) { renderer.copyTextureToTexture3D(src, tex, new T.Box3(new T.Vector3(0, 0, z0), new T.Vector3(n, n, z1)), new T.Vector3(0, 0, z0), 0); return; }
    renderer.state.bindTexture(gl.TEXTURE_3D, wt); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, z0, n, n, z1 - z0, c === 4 ? gl.RGBA : gl.RED, gl.UNSIGNED_BYTE, data.subarray(start, end));
    renderer.state.unbindTexture();
  }
  /* allocate + touch k R8 and m RGBA slots of size n, one per animation frame (yield) */
  async function prewarm({r8 = 0, rgba = 0, n = nOf("L0"), yieldFn = null} = {}) {
    if (!validDim(n)) throw new RangeError(`volcore: invalid prewarm dimension ${n}`);
    const nr8 = Number.isFinite(r8) && r8 > 0 ? Math.floor(r8) : 0;
    const nrgba = Number.isFinite(rgba) && rgba > 0 ? Math.floor(rgba) : 0;
    const t0 = now();
    const zero = {
      r8: nr8 > 0 ? new Uint8Array(n * n) : null,
      rgba: nrgba > 0 ? new Uint8Array(4 * n * n) : null,
    };
    for (const [kind, k] of [["r8", nr8], ["rgba", nrgba]]) for (let i = 0; i < k; i++) {
      if (disposed) return;
      const tex = newTex(n, kind === "rgba"), src = new T.Data3DTexture(zero[kind], n, n, 1); src.format = tex.format; src.unpackAlignment = 1;
      putSlices(tex, zero[kind], n, kind === "rgba" ? 4 : 1, 0, 1, src); src.dispose?.(); tex.userData = {pool: kind, n}; free[kind].push(tex); poolN++;
      if (yieldFn) await yieldFn(); }
    if (disposed) return;
    stats.prewarmMs = Math.round(now() - t0); stats.pool = {r8: free.r8.length, rgba: free.rgba.length};
  }
  function allocate(e, n, data, rgba) {
    validateCubeBuffer(n, data, rgba, key(e.field, e.level));
    const kind = rgba ? "rgba" : "r8", fit = t => t.userData?.pool === kind && t.userData.n === n;
    if (!free[kind].some(fit) && poolN) {            // pool exhausted: recycle the least recently used unpinned level of this kind
      const v = [...E.values()].filter(x => x.state === "ready" && x.tex && fit(x.tex) && !pinned.has(key(x.field, x.level))).sort((a, b) => a.used - b.used)[0];
      if (v) { release(v); E.delete(key(v.field, v.level)); stats.recycled = (stats.recycled || 0) + 1; } }
    const fi = free[kind].findIndex(fit);
    const dst = fi >= 0 ? free[kind].splice(fi, 1)[0] : newTex(n, rgba);
    e.pooled = fi >= 0;
    const src = new T.Data3DTexture(data, n, n, n); src.format = dst.format; src.type = dst.type; src.unpackAlignment = 1;
    Object.assign(e, {tex: dst, src, n, z: 0, bytes: data.length, state: "uploading"});
    uploadQ.push(e); uploadQ.sort((a, b) => a.prio - b.prio || a.seq - b.seq);
    // a level that finishes loading while the host's render loop is idle must wake it, or nobody pumps uploadQ (story review T1)
    if (onQueued) try { onQueued(e); } catch (x) { /* host callback optional */ }
  }

  function request(f, L, prio = 1) {
    if (disposed) return Promise.reject(new Error("volcore disposed"));
    if (typeof f !== "string" || !f || typeof L !== "string" || !L) {
      return Promise.reject(new TypeError("volcore: field and level must be non-empty strings"));
    }
    const safePrio = Number.isFinite(prio) ? prio : 1;
    const k = key(f, L); let e = E.get(k);
    if (e) { if (safePrio < e.prio) { e.prio = safePrio; uploadQ.sort((a, b) => a.prio - b.prio || a.seq - b.seq); } e.used = now(); return e.promise; }
    e = {field: f, level: L, prio: safePrio, seq: seq++, state: "loading", used: now(), meta: null};
    E.set(k, e);
    e.promise = (async () => {
      if (!ld) throw new Error("volcore: no manifest/loader");
      const t0 = now();
      let waitReady;
      if (f === "vel") {
        const rs = await Promise.all(VEL_COMP_KEYS.map(c => ld.load("gas", c, L, {prio: safePrio})));
        if (disposed || E.get(k) !== e) throw new Error("volcore cancelled");
        if (!Array.isArray(rs) || rs.length !== 3 || rs.some(x => !x)) throw new Error("volcore: incomplete velocity component load");
        const n0 = rs[0].n;
        for (let i = 0; i < rs.length; i++) {
          if (rs[i].n !== n0) throw new RangeError(`volcore: velocity component dimension mismatch (${rs[i].n} !== ${n0})`);
          validateCubeBuffer(n0, rs[i].data, false, `${k}.${VEL_COMP_KEYS[i]}`);
        }
        const t1 = now(), packed = await packVelocityOffThread(rs[0].data, rs[1].data, rs[2].data);
        if (disposed || E.get(k) !== e) throw new Error("volcore cancelled");
        validateCubeBuffer(n0, packed, true, `${k}.packed`);
        stats.loads.push({key: k, ms: Math.round(now() - t0), packMs: Math.round(now() - t1), format: rs.map(r => r.format).join(",")});
        waitReady = new Promise((res, rej) => { e.done = res; e.fail = rej; });
        allocate(e, n0, packed, true);
      } else {
        const r = await ld.load("gas", f, L, {prio: safePrio});
        if (disposed || E.get(k) !== e) throw new Error("volcore cancelled");
        if (!r) throw new Error(`volcore: empty loader result for ${k}`);
        validateCubeBuffer(r.n, r.data, false, k);
        stats.loads.push({key: k, ms: Math.round(r.ms), fetchMs: Math.round(r.fetchMs || 0), decodeMs: Math.round(r.decodeMs || 0), format: r.format});
        waitReady = new Promise((res, rej) => { e.done = res; e.fail = rej; });
        allocate(e, r.n, r.data, false);
      }
      return waitReady;
    })().catch(x => { e.state = "failed"; e.error = x; throw x; });
    e.promise.catch(() => {});
    return e.promise;
  }

  function setSynthetic(f, L, data, meta = {}) {
    if (disposed) return Promise.reject(new Error("volcore disposed"));
    if (typeof f !== "string" || !f || typeof L !== "string" || !L) {
      return Promise.reject(new TypeError("volcore: field and level must be non-empty strings"));
    }
    if (!isUint8Array(data)) return Promise.reject(new TypeError("volcore: synthetic buffer must be a Uint8Array"));
    if (data.length < 1) return Promise.reject(new RangeError("volcore: synthetic buffer is empty"));
    const n = Math.round(Math.cbrt(data.length));
    if (!validDim(n) || n * n * n !== data.length) {
      return Promise.reject(new RangeError(`volcore: synthetic buffer length ${data.length} is not a cube (n^3)`));
    }
    const k = key(f, L);
    if (E.has(k)) drop(f, L);
    const mergedMeta = {vmin: 0, vmax: 1, ...(meta && typeof meta === "object" ? meta : {})};
    const safeMeta = {...mergedMeta, ...sanitizeRange(mergedMeta.vmin, mergedMeta.vmax)};
    const e = {field: f, level: L, prio: 0, seq: seq++, used: now(), meta: safeMeta};
    E.set(k, e);
    e.promise = new Promise((res, rej) => { e.done = res; e.fail = rej; });
    e.promise.catch(() => {});
    try {
      allocate(e, n, data, false);
    } catch (x) {
      e.state = "failed"; e.error = x; e.fail?.(x);
    }
    return e.promise;
  }

  /* upload slices of the queued levels, at least one batch, then until budgetMs is spent */
  /* fence gate (S0_freeze, opt-in): ANGLE/Vulkan on the A100 stalled 160-460 ms inside one texSubImage3D batch while the
     stage rendered uncapped (many frames queued). With `fence`, a batch is uploaded only once a fence placed after the
     previous batch has signalled, so the GPU queue holds at most the frames drawn since then; the wait is never on the
     CPU (clientWaitSync timeout 0). Stub renderers (unit tests) have no GL context and skip the gate. */
  let upFence = null, fenceGated = 0; const FENCE_MAX_GATED = 30;
  function fenceOpen(gl) {
    if (!fence || !gl?.fenceSync || !upFence) return true;
    const st = gl.clientWaitSync(upFence, 0, 0);
    if (st === gl.TIMEOUT_EXPIRED && ++fenceGated <= FENCE_MAX_GATED) { stats.fenceWaits = (stats.fenceWaits || 0) + 1; return false; }
    if (st === gl.TIMEOUT_EXPIRED) stats.fenceGiveUps = (stats.fenceGiveUps || 0) + 1;   // never hang: Chrome may not refresh sync status
    gl.deleteSync(upFence); upFence = null; fenceGated = 0; return true;
  }
  function pump() {
    if (disposed) return {uploadedSlices: 0, ms: 0, pending: 0};
    const t0 = now(); let up = 0;
    const gl0 = fence ? renderer.getContext?.() : null;
    if (uploadQ.length && !fenceOpen(gl0)) return {uploadedSlices: 0, ms: now() - t0, pending: uploadQ.length, gated: true};
    while (uploadQ.length) {
      const e = uploadQ[0], z1 = Math.min(e.n, e.z + safeSlices);
      let tf = 0; if (diag) { const g = renderer.getContext?.(), t = now(); g?.finish(); tf = now() - t; }   // diag: drain the GPU queue first
      const ts = now();
      try {
        putSlices(e.tex, e.src?.image?.data, e.n, e.bytes / e.n ** 3, e.z, z1, e.src);
      } catch (err) {
        uploadQ.shift();
        e.src?.dispose?.(); if (e.src) e.src.image = null; e.src = null;
        release(e);
        e.state = "failed"; e.error = err; stats.uploadErrors = (stats.uploadErrors || 0) + 1;
        e.fail?.(err);
        continue;
      }
      const dt = now() - ts; stats.maxSliceMs = Math.max(stats.maxSliceMs, dt);
      if (dt > 20 || tf > 20) (stats.slow ||= []).push({key: key(e.field, e.level), z: e.z, ms: Math.round(dt), finishMs: Math.round(tf), pooled: !!e.pooled, at: Math.round(ts)});
      up += z1 - e.z; e.z = z1;
      if (e.z >= e.n) {
        uploadQ.shift(); e.state = "ready"; e.src?.dispose?.(); if (e.src) e.src.image = null; e.src = null;
        stats.uploads.push({key: key(e.field, e.level), at: Math.round(t0)}); evict(); e.done?.(e);
      }
      if (fence && gl0?.fenceSync) break;                              // one batch per signalled fence
      if (now() - t0 >= safeBudgetMs) break;
    }
    if (fence && gl0?.fenceSync && up > 0) { upFence = gl0.fenceSync(gl0.SYNC_GPU_COMMANDS_COMPLETE, 0); gl0.flush(); }
    const ms = now() - t0; stats.maxPumpMs = Math.max(stats.maxPumpMs, ms);
    return {uploadedSlices: up, ms, pending: uploadQ.length};
  }

  const gpuBytes = () =>
    [...E.values()].reduce((a, e) => a + (e.tex && Number.isFinite(e.bytes) ? e.bytes : 0), 0) +
    free.r8.reduce((a, t) => a + (validDim(t.userData?.n) ? t.userData.n ** 3 : 0), 0) +
    free.rgba.reduce((a, t) => a + (validDim(t.userData?.n) ? 4 * t.userData.n ** 3 : 0), 0);
  const pinned = new Set();
  function evict() {
    let total = gpuBytes(); if (total <= safeBudgetBytes) return;
    for (const [kind, bpp] of [["rgba", 4], ["r8", 1]]) {
      while (total > safeBudgetBytes && free[kind].length > 0) {
        const t = free[kind].pop(), n = validDim(t.userData?.n) ? t.userData.n : nOf("L0");
        t.dispose?.(); poolN = Math.max(0, poolN - 1); total -= bpp * n * n * n;
      }
    }
    if (total <= safeBudgetBytes) return;
    const cand = [...E.values()].filter(e => e.state === "ready" && !pinned.has(key(e.field, e.level))).sort((a, b) => a.used - b.used);
    for (const e of cand) {
      if (total <= safeBudgetBytes) break;
      if (e.tex) {
        if (e.tex.userData?.pool) poolN = Math.max(0, poolN - 1);
        e.tex.dispose?.(); e.tex = null; total -= Number.isFinite(e.bytes) ? e.bytes : 0;
      }
      E.delete(key(e.field, e.level));
    }
  }
  /* a pool texture goes back to its free list (its stale content is overwritten before it is bound again); others are freed */
  function release(e) { if (!e.tex) return; if (e.tex.userData?.pool) free[e.tex.userData.pool].push(e.tex); else e.tex.dispose(); e.tex = null;
  }

  const has = (f, L) => E.get(key(f, L))?.state === "ready";
  const state = (f, L) => E.get(key(f, L))?.state || "absent";

  /* bind: color = the TF colour field (or null), weight = the emissivity/velocity weight field, vel = true for the packed
     velocity cube. Every slot of a level that is not complete is bound to the empty texture with have = 0, so the shader
     falls back to the next coarser resident level (raymarch.js pick). */
  function bind(U, {color = null, weight = null, vel = false, empty1, empty4} = {}) {
    const set = (slots, haveU, f, rgba) => {
      const got = [];
      LEVELS.forEach((L, i) => {
        const e = f && E.get(key(f, L)), ok = e && e.state === "ready";
        U[slots[i]].value = ok ? e.tex : rgba ? empty4 : empty1; haveU.value.setComponent(i, ok ? 1 : 0);
        if (ok) { e.used = now(); got.push(L); }
      });
      return got;
    };
    pinned.clear();
    for (const f of [vel ? "vel" : color, weight]) if (f) for (const L of LEVELS) pinned.add(key(f, L));
    const c = vel ? set(["uVel0", "uVel1", "uVel2"], U.uVelHave, "vel", true) : set(["uGas0", "uGas1", "uGas2"], U.uGasHave, color, false);
    if (vel) set(["uGas0", "uGas1", "uGas2"], U.uGasHave, null, false); else set(["uVel0", "uVel1", "uVel2"], U.uVelHave, null, true);
    const w = set(["uW0", "uW1", "uW2"], U.uWHave, weight, false);
    const fc = color && field(color), fw = weight && field(weight);
    if (fc && !vel) U.uGasRange.value.set(fc.vmin, fc.vmax);
    if (fw) U.uWRange.value.set(fw.vmin, fw.vmax);
    if (vel) U.uVelV.value = velScale();
    /* every level of one manifest has the same n; a synthetic (test) level sets its own */
    const any = [...E.values()].find(e => e.state === "ready" && (e.field === (vel ? "vel" : color) || e.field === weight));
    U.uN.value = any ? any.n : nOf("L0");
    return {color: c, weight: w};
  }

  function dispose() {
    disposed = true;
    if (upFence) { try { renderer.getContext?.()?.deleteSync?.(upFence); } catch { /* ignore */ } upFence = null; fenceGated = 0; }
    for (const e of E.values()) {
      e.src?.dispose?.(); if (e.src) e.src.image = null; e.src = null;
      e.tex?.dispose?.(); e.tex = null;
      if (e.state !== "ready") e.fail?.(new Error("volcore disposed"));
    }
    for (const t of [...free.r8, ...free.rgba]) t.dispose?.();
    E.clear(); uploadQ = []; free.r8 = []; free.rgba = []; poolN = 0;
  }
  /* drop one level (tests, a galaxy switch): its texture returns to the pool */
  function drop(f, L) {
    const e = E.get(key(f, L)); if (!e) return;
    uploadQ = uploadQ.filter(x => x !== e);
    e.src?.dispose?.(); if (e.src) e.src.image = null; e.src = null;
    release(e); E.delete(key(f, L));
    if (e.state !== "ready") e.fail?.(new Error("dropped"));
  }
  return {request, has, state, pump, bind, field, gpuBytes, stats, setSynthetic, dispose, drop, prewarm, pool: free, entries: E, levelHalf: L => {
    const h = manifest?.levels?.[L]?.half_kpc;
    return Number.isFinite(h) && h > 0 ? h : {L0: 400, L1: 100, L2: 25}[L];
  }};
}
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
