// Browser loader for the Phase-2b cubes (design §5.3): WebP atlas parts (createImageBitmap without colour conversion
// -> OffscreenCanvas -> getImageData -> atlasToRaw), SHA-256 against raw_sha256, the .gz fallback, a retry on the
// fallback base, and a CacheStorage cache of the immutable, content-hashed files. Needs a DOM-capable global
// (window or worker); the pure parts live in vizdata.js.
/* fix-ui: every network fetch has a stall timeout (no bytes for stallMs -> abort, slot released; FE-01); a load fails
   with HostError only when every error is a network / HTTP one, otherwise with a plain Error (FE-02); files are cached
   only after their sha256 checked out, a cached copy that fails the check is deleted and refetched once (FE-03), and
   cache.put no longer delays the first display (FE-04); the atlas decode, atlasToRaw and the hash run in a worker when
   one can be started (FE-10); a fallback base that answers 404 for everything is not tried again (FE-15) */
import {atlasToRaw, cubeRef, cubeUrls, gunzipIfNeeded, sha256Hex, packVelocity} from "./vizdata.js?v=20261124c";

const CACHE = "tng50-viz-v3";
export const STALL_MS = 20000;

export class HostError extends Error {
  constructor(message, host) { super(message); this.name = "HostError"; this.host = host; }
}
const isNet = x => !!x && (x.http !== undefined || x.timeout || x.network || x instanceof TypeError);

/* tune2: at most MAX_NET network fetches at once (a cold first load used to start ~24 parts together and each part
   then took minutes); waiters are served in request order, so the first level requested is fetched first */
/* final (cold first load): waiters carry a priority (lower first; FIFO within one priority), so the cube the viewer needs
   to show its first frame is never queued behind background levels that were requested earlier */
const MAX_NET = 4; let netActive = 0; const netQueue = [];
const netSlot = (prio = 1) => new Promise(r => { if (netActive < MAX_NET) { netActive++; r(); return; }
  const w = {prio, r}, i = netQueue.findIndex(x => x.prio > prio); if (i < 0) netQueue.push(w); else netQueue.splice(i, 0, w); });
const netFree = () => { const n = netQueue.shift(); if (n) n.r(); else netActive--; };
async function readBody(r, onChunk, signal) {      // -> Blob; onChunk(bytes) per received chunk
  const type = r.headers.get("Content-Type") || "application/octet-stream";
  if (!r.body?.getReader) return r.blob();
  const rd = r.body.getReader(), chunks = [];
  const stop = () => rd.cancel().catch(() => {}); signal?.addEventListener("abort", stop, {once: true});
  try { for (;;) { const {done, value} = await rd.read(); if (done) break; chunks.push(value); onChunk(value.length); } }
  finally { signal?.removeEventListener("abort", stop); }
  return new Blob(chunks, {type});
}
/* one network fetch, holding a net slot; aborted when no byte arrives for stallMs, or when `parent` aborts */
async function netFetch(url, {onBytes, parent, stallMs = STALL_MS, prio = 1, init = {}} = {}) {
  const name = url.split("/").pop();
  await netSlot(prio);
  const ac = new AbortController(); let timer = 0, timedOut = false;
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => { timedOut = true; ac.abort(); }, stallMs); };
  const onParent = () => ac.abort();
  try {
    if (parent?.aborted) throw Object.assign(new Error(`${name}: cancelled`), {cancelled: true});
    parent?.addEventListener("abort", onParent, {once: true});
    arm();
    const r = await fetch(url, {mode: "cors", credentials: "omit", ...init, signal: ac.signal});
    if (!r.ok) { const e = new Error(`${name}: HTTP ${r.status}`); e.http = r.status; throw e; }
    arm();
    return await readBody(r, n => { arm(); onBytes?.(n); }, ac.signal);
  } catch (x) {
    if (timedOut) throw Object.assign(new Error(`${name}: no data from the host for ${Math.round(stallMs / 1000)} s`), {timeout: true});
    if (parent?.aborted) throw Object.assign(new Error(`${name}: cancelled`), {cancelled: true});
    if (x?.name === "AbortError") throw Object.assign(new Error(`${name}: aborted`), {network: true});
    throw x;
  } finally { clearTimeout(timer); parent?.removeEventListener("abort", onParent); netFree(); }
}

/* final: the manifest fetch for vizdata.loadManifestV2, through netFetch: aborted when no byte arrives for timeoutMs, so a
   hanging ?viz= host ends in a message instead of a blank 3D tab */
export async function fetchText(url, timeoutMs = 10000) {
  const b = await netFetch(url, {stallMs: timeoutMs, prio: 0, init: {cache: "no-cache", credentials: "same-origin"}});
  return b.text();
}

let _gl = null, _glFailed = false;
function getDecodeGL() {
  /* The GL readback is the only lossless decode: the hosted star WebPs keep RGB under alpha = 0, and a 2D canvas
     premultiplies it away. Workers (no document) and software GL must use it too, as the Atlas does. */
  if (_glFailed) return null;
  if (_gl && !_gl.isContextLost?.()) return _gl;
  try {
    const cv = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(1, 1)
      : (typeof document !== "undefined" ? Object.assign(document.createElement("canvas"), {width: 1, height: 1}) : null);
    const gl = cv?.getContext?.("webgl2", {alpha: true, premultipliedAlpha: false, antialias: false, depth: false, stencil: false});
    if (gl && typeof gl.createTexture === "function" && typeof gl.readPixels === "function") { _gl = gl; return _gl; }
  } catch { /* fall back to 2d canvas */ }
  _glFailed = true; return null;
}

export async function imageData(blob) {
  const bmp = await createImageBitmap(blob, {colorSpaceConversion: "none", premultiplyAlpha: "none"});
  const w = bmp.width, h = bmp.height, gl = getDecodeGL();
  if (gl) {
    let tex = null, fb = null;
    try {
      tex = gl.createTexture(); fb = gl.createFramebuffer();
      const out = new Uint8Array(w * h * 4);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE && gl.getError() === gl.NO_ERROR) {
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteTexture(tex); bmp.close?.();
        out.viaGL = true;   // read by decodeAtlas: the render info reports which decode path ran
        return out;
      }
    } catch { /* fall back to 2d canvas below */ }
    try { gl.bindFramebuffer(gl.FRAMEBUFFER, null); if (fb) gl.deleteFramebuffer(fb); if (tex) gl.deleteTexture(tex); } catch { /* ignore */ }
  }
  const cv = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), {width: w, height: h});
  const g = cv.getContext("2d", {willReadFrequently: true});
  g.drawImage(bmp, 0, 0); bmp.close?.();
  return g.getImageData(0, 0, w, h).data;
}
/* 4 WebP part blobs -> {raw, sha} (decode + atlasToRaw + sha256), on the calling thread */
export async function decodeAtlas(blobs, n, kind) {
  const parts = await Promise.all(blobs.map(imageData));
  const raw = atlasToRaw(parts, n, kind);
  return {raw, sha: await sha256Hex(raw), gl: parts.every(p => p.viaGL)};
}
/* FE-10: the same in a 2-worker pool (decode_worker.js), so gas and star cubes decode in parallel off the main thread;
   any worker failure falls back to decodeAtlas on this thread */
const dPool = []; let dN = 0, dBroken = false; const dP = new Map();
function decodeOffThread(blobs, n, kind) {
  if (dBroken || typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined" || typeof document === "undefined") return decodeAtlas(blobs, n, kind);
  try {
    if (dPool.length < 2) {
      const w = new Worker(new URL("./decode_worker.js", import.meta.url), {type: "module"});
      w.onmessage = ev => { const p = dP.get(ev.data.id); dP.delete(ev.data.id); if (!p) return;
        if (ev.data.error) p.reject(Object.assign(new Error(ev.data.error), {decode: true})); else p.resolve({raw: new Uint8Array(ev.data.raw), sha: ev.data.sha, gl: ev.data.gl, worker: true}); };
      w.onerror = ev => { ev.preventDefault?.(); dBroken = true; for (const worker of dPool) worker.terminate(); dPool.length = 0; const ps = [...dP.values()]; dP.clear();
        for (const p of ps) decodeAtlas(p.blobs, p.n, p.kind).then(p.resolve, p.reject); };
      dPool.push(w);
    }
    const id = ++dN, dW = dPool[(id - 1) % dPool.length];
    return new Promise((resolve, reject) => { dP.set(id, {resolve, reject, blobs, n, kind}); dW.postMessage({id, blobs, n, kind}); });
  } catch { dBroken = true; return decodeAtlas(blobs, n, kind); }
}

/* {manifest, base, fallbackBase, cache=true, stallMs, packfile} -> {load(kind, key, level) -> {data, n, bytes, format, base, ms, decodeMs}, prune()} */
export function makeLoader({manifest, base, fallbackBase = null, cache = true, stallMs = STALL_MS, packfile = null}) {
  const useCache = cache && typeof globalThis.caches !== "undefined";
  let fallbackDead = false;      // FE-15: the fallback base answered 404 for every file once: not deployed, skip it
  const packfileSource = packfile ?? globalThis.__CGS_PACKFILE_SOURCE__ ?? null;

  function findPackfileEntry(kind, key, level) {
    if (!packfileSource || !Array.isArray(packfileSource.entries) || packfileSource.entries.length === 0) return null;
    const lvlNum = Number.parseInt(String(level || "").replace(/^[LS]/i, ""), 10);
    if (!Number.isInteger(lvlNum) || lvlNum < 0) return null;
    const candidateFields = kind === "stars"
      ? ["stars", "gri", "rgba"]
      : key === "nH"
        ? ["nH", "density"]
        : key
          ? [key]
          : [];
    if (candidateFields.length === 0) return null;
    let best = null;
    for (const entry of packfileSource.entries) {
      if (!entry || entry.level !== lvlNum) continue;
      const fieldIdx = candidateFields.indexOf(entry.field);
      if (fieldIdx < 0) continue;
      if (!Array.isArray(entry.dims) || entry.dims.length !== 3) continue;
      const [nx, ny, nz] = entry.dims;
      if (!Number.isInteger(nx) || nx < 1 || nx !== ny || ny !== nz) continue;
      const objIdx = typeof entry.objPriority === "number" ? entry.objPriority : 0;
      if (!best || fieldIdx < best.fieldIdx || (fieldIdx === best.fieldIdx && objIdx < best.objIdx)) {
        best = { ...entry, n: nx, fieldIdx, objIdx };
      }
    }
    return best;
  }

  function decodePackfileEntryBytes(buf, entry, kind, cubeMeta, fieldMeta) {
    const n = entry.n;
    const count = n * n * n;
    const dtype = String(entry.dtype || "u8").toLowerCase();
    if (kind === "stars") {
      if (buf.byteLength < count * 4) return null;
      return new Uint8Array(buf, 0, count * 4);
    }
    if (dtype === "u8" || dtype === "bytes") {
      if (buf.byteLength < count) return null;
      return new Uint8Array(buf, 0, count);
    }
    if (dtype === "u16") {
      if (buf.byteLength < count * 2) return null;
      const dv = new DataView(buf);
      const out = new Uint8Array(count);
      for (let i = 0; i < count; i++) {
        const v = dv.getUint16(i * 2, true);
        out[i] = v === 0 ? 0 : Math.max(1, Math.min(255, 1 + Math.round((v / 65535) * 254)));
      }
      return out;
    }
    if (dtype === "f32" || dtype === "f64") {
      const elemBytes = dtype === "f64" ? 8 : 4;
      if (buf.byteLength < count * elemBytes) return null;
      const dv = new DataView(buf);
      const readAt = dtype === "f64" ? (i) => dv.getFloat64(i * 8, true) : (i) => dv.getFloat32(i * 4, true);
      let vmin = Number.isFinite(cubeMeta?.vmin) ? cubeMeta.vmin : Number.isFinite(fieldMeta?.vmin) ? fieldMeta.vmin : Infinity;
      let vmax = Number.isFinite(cubeMeta?.vmax) ? cubeMeta.vmax : Number.isFinite(fieldMeta?.vmax) ? fieldMeta.vmax : -Infinity;
      if (!(vmax > vmin)) {
        vmin = Infinity;
        vmax = -Infinity;
        for (let i = 0; i < count; i++) {
          const val = readAt(i);
          if (Number.isFinite(val)) {
            if (val < vmin) vmin = val;
            if (val > vmax) vmax = val;
          }
        }
      }
      const out = new Uint8Array(count);
      if (!(vmax > vmin)) {
        for (let i = 0; i < count; i++) {
          out[i] = Number.isFinite(readAt(i)) ? 128 : 0;
        }
        return out;
      }
      const invSpan = 254 / (vmax - vmin);
      for (let i = 0; i < count; i++) {
        const val = readAt(i);
        if (!Number.isFinite(val)) {
          out[i] = 0;
        } else {
          const q = 1 + Math.round((val - vmin) * invSpan);
          out[i] = q < 1 ? 1 : q > 255 ? 255 : q;
        }
      }
      return out;
    }
    return null;
  }

  async function tryLoadFromPackfile(kind, key, level, cube, prio, signal) {
    const match = findPackfileEntry(kind, key, level);
    if (!match) return null;
    const t0 = performance.now();
    const params = new URLSearchParams({
      pack: match.pack,
      object_id: match.object_id,
      field: match.field,
      lod: String(match.level),
    });
    const entryUrl = `/api/packfile/entry?${params.toString()}`;
    const blob = await netFetch(entryUrl, {
      prio,
      parent: signal,
      stallMs,
      init: { credentials: "same-origin" },
    });
    const buf = await blob.arrayBuffer();
    if (signal?.aborted) throw Object.assign(new Error("packfile: cancelled"), { cancelled: true });
    const fieldMeta = kind === "stars" ? null : manifest?.gas?.fields?.[key];
    const data = decodePackfileEntryBytes(buf, match, kind, cube, fieldMeta);
    if (!data) return null;
    return {
      data,
      n: match.n,
      format: "cgspack",
      fetchMs: performance.now() - t0,
      decodeMs: 0,
      bytes: buf.byteLength,
      base: "/api/packfile/entry",
    };
  }
  const cacheOpen = () => caches.open(CACHE);
  async function cacheGet(url) { if (!useCache) return null; try { const hit = await (await cacheOpen()).match(url); return hit ? await hit.blob() : null; } catch { return null; } }
  function cachePut(url, blob) {   // FE-04: not awaited, never on the first-display path
    if (!useCache) return; cacheOpen().then(c => c.put(url, new Response(blob, {headers: {"Content-Type": blob.type || "application/octet-stream"}}))).catch(() => { /* quota: ignore */ }); }
  async function cacheDel(urls) { if (!useCache) return; try { const c = await cacheOpen(); await Promise.all(urls.map(u => c.delete(u))); } catch { /* ignore */ } }
  async function get(url, readCache, opts) {
    if (readCache) { const b = await cacheGet(url); if (b) return {blob: b, cached: true}; }
    return {blob: await netFetch(url, {...opts, stallMs}), cached: false};
  }
  async function webpOnce(cube, U, n, kind, readCache, onBytes, prio, signal) {
    if (signal?.aborted) throw Object.assign(new Error("webp: cancelled"), {cancelled: true});
    const ac = new AbortController(), t0 = performance.now();
    const onSig = () => ac.abort();
    signal?.addEventListener("abort", onSig, {once: true});
    let got;
    try {
      got = await Promise.all(U.webp.map(u => get(u, readCache, {onBytes, parent: ac.signal, prio}).catch(x => { ac.abort(); throw x; })));
    } finally {
      signal?.removeEventListener("abort", onSig);
    }
    if (signal?.aborted) throw Object.assign(new Error("webp: cancelled"), {cancelled: true});
    const t1 = performance.now(), cached = got.some(g => g.cached);
    let r;
    try { r = await decodeOffThread(got.map(g => g.blob), n, kind); } catch (x) { throw Object.assign(x, {cached}); }
    if (signal?.aborted) throw Object.assign(new Error("webp: cancelled"), {cancelled: true});
    /* the worker may have no WebGL (WKWebView) and so decoded through the lossy 2D canvas: retry once on this thread, where GL exists */
    if (r.sha !== cube.raw_sha256 && typeof document !== "undefined") {
      try { const m = await decodeAtlas(got.map(g => g.blob), n, kind); if (m.sha === cube.raw_sha256) r = m; else if (m.raw?.length === cube.raw_bytes) r = m; } catch { /* keep the worker result */ }
    }
    if (r.sha !== cube.raw_sha256)
      throw Object.assign(new Error(`WebP decode is not byte-exact (sha256 ${r.sha.slice(0, 12)} ≠ ${cube.raw_sha256.slice(0, 12)})`), {cached, raw: r.raw});
    got.forEach((g, i) => { if (!g.cached) cachePut(U.webp[i], g.blob); });       // FE-03: cache only verified bytes
    return {data: r.raw, format: "webp", decodePath: `webp-${r.worker ? "worker" : "main"}-${r.gl ? "gl" : "2d"}`, fetchMs: t1 - t0, decodeMs: performance.now() - t1, bytes: cube.webp.bytes.reduce((a, x) => a + x, 0)};
  }
  async function gzOnce(cube, U, readCache, prio, signal) {
    if (signal?.aborted) throw Object.assign(new Error("gz: cancelled"), {cancelled: true});
    const t0 = performance.now(), g = await get(U.gz, readCache, {prio, parent: signal}), name = U.gz.split("/").pop();
    if (signal?.aborted) throw Object.assign(new Error(`${name}: cancelled`), {cancelled: true});
    const raw = await gunzipIfNeeded(await g.blob.arrayBuffer());
    if (signal?.aborted) throw Object.assign(new Error(`${name}: cancelled`), {cancelled: true});
    if (raw.length !== cube.raw_bytes) throw Object.assign(new Error(`${name}: ${raw.length} bytes after decoding, expected ${cube.raw_bytes}`), {cached: g.cached});
    if (typeof cube.raw_sha256 === "string" && /^[0-9a-f]{64}$/.test(cube.raw_sha256)) {
      const h = await sha256Hex(raw);
      if (h !== cube.raw_sha256) throw Object.assign(new Error(`${name}: sha256 mismatch`), {cached: g.cached});
    }
    if (!g.cached) cachePut(U.gz, g.blob);
    return {data: raw, format: "gz", decodePath: "gz", fetchMs: performance.now() - t0, decodeMs: 0, bytes: cube.gz.bytes ?? g.blob.size};
  }
  /* run once from the cache (if any); a cached copy that fails decoding or the hash is deleted and refetched once */
  async function verified(fn, urls) {
    try { return await fn(useCache); }
    catch (x) { if (!x.cached) throw x; await cacheDel(urls); return await fn(false); }
  }
  async function fromBase(cube, n, kind, b, onBytes, prio, signal) {
    if (signal?.aborted) throw Object.assign(new Error("fetch cancelled"), {cancelled: true});
    const U = cubeUrls(cube, b), errs = [];
    if (U.webp.length > 0) {
      try { return await verified(rc => webpOnce(cube, U, n, kind, rc, onBytes, prio, signal), U.webp); }     // 1-2: WebP parts, decode, verify
      catch (x) { if (x?.cancelled || signal?.aborted) throw Object.assign(new Error("fetch cancelled"), {cancelled: true}); errs.push(x); }
    }
    if (!errs[0]?.timeout) {                                  // 3: the gzip path (or fallback when webp is absent)
      try { const r = await verified(rc => gzOnce(cube, U, rc, prio, signal), [U.gz]); if (errs[0]) r.webpError = errs[0].message; return r; }
      catch (x) {
        if (x?.cancelled || signal?.aborted) throw Object.assign(new Error("fetch cancelled"), {cancelled: true});
        if (x.http === 404 && errs[0]?.raw?.length === cube.raw_bytes) {
          console.error(`vizload: ${cube.webp?.paths?.[0]}: ${errs[0].message}; no gzip copy hosted, using the INEXACT decode (star colours and dust may be wrong)`);
          return {data: errs[0].raw, format: "webp", decodePath: "canvas2d-inexact", fetchMs: 0, decodeMs: 0, bytes: cube.webp.bytes.reduce((a, v) => a + v, 0), webpError: errs[0].message, inexact: true}; }
        errs.push(x);
      } }
    const e = new Error([...new Set(errs.map(x => x.message))].join("; "));      // final: no "Failed to fetch; Failed to fetch"
    e.network = errs.every(isNet); e.all404 = errs.every(x => x.http === 404); throw e;
  }
  /* opts.onBytes(n): called with each chunk's size while parts download (not for cache hits); opts.prio: network priority
     (0 = the cube the first frame waits for, 1 = background levels); opts.signal: optional AbortSignal to cancel stale fetches */
  async function load(kind, key, level, opts = {}) {
    const signal = opts.signal || null;
    if (signal?.aborted) throw Object.assign(new Error("fetch cancelled"), {cancelled: true});
    const cube = cubeRef(manifest, kind, key, level), n = manifest.levels[level].n, t0 = performance.now();
    try {
      const packHit = await tryLoadFromPackfile(kind, key, level, cube, opts.prio ?? 1, signal);
      if (packHit) {
        return { ...packHit, kind, key, level, ms: performance.now() - t0 };
      }
    } catch (packErr) {
      if (packErr?.cancelled || signal?.aborted) throw Object.assign(new Error("fetch cancelled"), {cancelled: true});
      // Fall through to hosted/cached assets if local CGSPACK1 entry is unavailable
    }
    let r = null, err = null;
    try { r = await fromBase(cube, n, kind, base, opts.onBytes, opts.prio ?? 1, signal); r.base = base; }
    catch (x) {                                              // 4: retry once on the fallback base
      if (x?.cancelled || signal?.aborted) throw Object.assign(new Error("fetch cancelled"), {cancelled: true});
      err = x;
      if (fallbackBase && fallbackBase !== base && !fallbackDead) {
        try { r = await fromBase(cube, n, kind, fallbackBase, undefined, opts.prio ?? 1, signal); r.base = fallbackBase; }
        catch (y) { if (y?.cancelled || signal?.aborted) throw Object.assign(new Error("fetch cancelled"), {cancelled: true});
          if (y.all404) fallbackDead = true;
          else { const m = Object.assign(new Error(x.message === y.message ? x.message : `${x.message} | fallback: ${y.message}`), {network: x.network && y.network}); err = m; } }
      }
    }
    if (!r) {
      if (err?.cancelled || signal?.aborted) throw Object.assign(new Error("fetch cancelled"), {cancelled: true});
      if (!err.network) throw err;                           // FE-02: decode / hash / capability errors are not "unreachable"
      let host = "the data host"; try { host = new URL(base, globalThis.location?.href).host; } catch { /* keep */ }
      throw new HostError(err.message, host);
    }
    return {...r, n, kind, key, level, ms: performance.now() - t0};
  }
  async function prune() {                                   // drop cached files the manifest no longer names
    if (!useCache) return 0;
    const keep = new Set();
    const add = c => { for (const b of [base, fallbackBase].filter(Boolean)) { const U = cubeUrls(c, b); U.webp.forEach(u => keep.add(new URL(u, location.href).href)); keep.add(new URL(U.gz, location.href).href); } };
    for (const f of Object.values(manifest.gas?.fields || {})) for (const c of Object.values(f.cubes || {})) add(c);
    for (const c of Object.values(manifest.stars?.cubes || {})) add(c);
    let n = 0;
    try { const cache = await caches.open(CACHE); for (const req of await cache.keys()) if (!keep.has(req.url)) { await cache.delete(req); n++; } } catch { /* ignore */ }
    return n;
  }
  return {load, prune};
}

/* explainer v2 (U_stage, C_eng P1-3): vizdata.packVelocity in a module worker, so packing the three component cubes into one
   RGBA cube (4 n³ bytes) does not block the main thread. The component buffers are transferred (the caller must not reuse
   them), so a worker that fails mid-job rejects (reload the level); without Worker/Blob it packs on this thread. The explorer does not call this (viewer3d.js packs as before). */
let pW = null, pN = 0, pBroken = false; const pP = new Map();
export function packVelocityOffThread(qx, qy, qz) {
  if (pBroken || typeof Worker === "undefined" || typeof Blob === "undefined" || typeof URL?.createObjectURL !== "function") return Promise.resolve(packVelocity(qx, qy, qz));
  try {
    if (!pW) {
      const src = `import {packVelocity} from ${JSON.stringify(new URL("./vizdata.js", import.meta.url).href)};
        onmessage = ev => { const {id, x, y, z} = ev.data; try { const o = packVelocity(new Uint8Array(x), new Uint8Array(y), new Uint8Array(z));
          postMessage({id, out: o.buffer}, [o.buffer]); } catch (e) { postMessage({id, error: String(e && e.message || e)}); } };`;
      pW = new Worker(URL.createObjectURL(new Blob([src], {type: "text/javascript"})), {type: "module"});
      pW.onmessage = ev => { const p = pP.get(ev.data.id); pP.delete(ev.data.id); if (!p) return;
        if (ev.data.error) p.reject(new Error(ev.data.error)); else p.resolve(new Uint8Array(ev.data.out)); };
      pW.onerror = ev => { ev.preventDefault?.(); pBroken = true; pW = null; const ps = [...pP.values()]; pP.clear();
        for (const p of ps) p.reject(new Error("velocity pack worker failed")); };
    }
    const id = ++pN, cp = a => (a.byteOffset === 0 && a.byteLength === a.buffer.byteLength ? a.buffer : a.slice().buffer);
    const bx = cp(qx), by = cp(qy), bz = cp(qz);
    return new Promise((resolve, reject) => { pP.set(id, {resolve, reject}); pW.postMessage({id, x: bx, y: by, z: bz}, [bx, by, bz]); });
  } catch { pBroken = true; return Promise.resolve(packVelocity(qx, qy, qz)); }
}
