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
const MAX_TIMEOUT_MS = 2147483647;
const DEFAULT_MANIFEST_TIMEOUT_MS = 10000;

export class HostError extends Error {
  constructor(message, host) { super(message); this.name = "HostError"; this.host = host; }
}
const isNet = x => !!x && (typeof x.http === "number" || x.timeout || x.network || x instanceof TypeError);
const safeTimeout = (ms, fallback = STALL_MS) =>
  Number.isFinite(ms) && ms > 0 ? Math.min(MAX_TIMEOUT_MS, Math.floor(ms)) : fallback;
const urlLabel = url => (typeof url === "string" ? (url.split("?")[0].split("#")[0].split("/").pop() || "resource") : "resource");
function hasControlChar(s) {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
function hasCaches() {
  try { return typeof globalThis.caches !== "undefined" && !!globalThis.caches && typeof globalThis.caches.open === "function"; }
  catch { return false; }
}
function isSafeUrl(url) {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed || hasControlChar(trimmed)) return false;
  let locHref = "http://localhost/";
  let locProto = "";
  try {
    if (typeof globalThis.location?.href === "string" && globalThis.location.href) {
      locHref = globalThis.location.href;
      locProto = new URL(locHref).protocol;
    }
  } catch { /* fall back to localhost base */ }
  try {
    const parsed = new URL(trimmed, locHref);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return true;
    if ((locProto === "tauri:" || locProto === "asset:") && parsed.protocol === locProto) return true;
    return false;
  } catch { return false; }
}
const isNonEmptyCleanStr = s => typeof s === "string" && s.length > 0 && !hasControlChar(s);
const isByteBuffer = b => b instanceof ArrayBuffer || (typeof SharedArrayBuffer !== "undefined" && b instanceof SharedArrayBuffer);

/* tune2: at most MAX_NET network fetches at once (a cold first load used to start ~24 parts together and each part
   then took minutes); waiters are served in request order, so the first level requested is fetched first */
/* final (cold first load): waiters carry a priority (lower first; FIFO within one priority), so the cube the viewer needs
   to show its first frame is never queued behind background levels that were requested earlier */
const MAX_NET = 4; let netActive = 0; const netQueue = [];
const netSlot = (prio = 1, parent = null, name = "resource") => new Promise((resolve, reject) => {
  if (parent?.aborted) { reject(Object.assign(new Error(`${name}: cancelled`), {cancelled: true})); return; }
  const p = Number.isFinite(prio) ? prio : 1;
  if (netActive < MAX_NET) { netActive++; resolve(); return; }
  const w = {prio: p, r: null, onAbort: null};
  const cleanup = () => { if (w.onAbort) parent?.removeEventListener("abort", w.onAbort); };
  w.r = () => { cleanup(); resolve(); };
  if (parent && typeof parent.addEventListener === "function") {
    w.onAbort = () => {
      const idx = netQueue.indexOf(w);
      if (idx >= 0) netQueue.splice(idx, 1);
      cleanup();
      reject(Object.assign(new Error(`${name}: cancelled`), {cancelled: true}));
    };
    parent.addEventListener("abort", w.onAbort, {once: true});
  }
  const i = netQueue.findIndex(x => x.prio > p);
  if (i < 0) netQueue.push(w); else netQueue.splice(i, 0, w);
});
const netFree = () => { const n = netQueue.shift(); if (n) n.r(); else if (netActive > 0) netActive--; };
async function readBody(r, onChunk, signal) {      // -> Blob; onChunk(bytes) per received chunk
  const type = r.headers?.get?.("Content-Type") || "application/octet-stream";
  if (!r.body?.getReader) return r.blob();
  const rd = r.body.getReader(), chunks = [];
  const stop = () => rd.cancel().catch(() => {}); signal?.addEventListener("abort", stop, {once: true});
  try {
    for (;;) {
      const {done, value} = await rd.read();
      if (done) break;
      if (value) { chunks.push(value); onChunk(value.byteLength ?? value.length ?? 0); }
    }
    if (signal?.aborted) throw Object.assign(new Error("aborted"), {name: "AbortError"});
  } finally { signal?.removeEventListener("abort", stop); }
  return new Blob(chunks, {type});
}
/* one network fetch, holding a net slot; aborted when no byte arrives for stallMs, or when `parent` aborts */
async function netFetch(url, opts = {}) {
  const {onBytes, parent, stallMs = STALL_MS, prio = 1, init = {}} = opts && typeof opts === "object" ? opts : {};
  const name = urlLabel(url);
  if (!isSafeUrl(url)) throw Object.assign(new Error(`${name}: unsafe or invalid URL`), {network: false});
  if (typeof fetch !== "function") throw Object.assign(new Error(`${name}: fetch unavailable`), {network: true});
  const waitMs = safeTimeout(stallMs, STALL_MS);
  const progress = typeof onBytes === "function" ? onBytes : null;
  const safeInit = init && typeof init === "object" ? init : {};
  await netSlot(prio, parent, name);
  const ac = new AbortController(); let timer = 0, timedOut = false;
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => { timedOut = true; ac.abort(); }, waitMs); };
  const onParent = () => ac.abort();
  try {
    if (parent?.aborted) throw Object.assign(new Error(`${name}: cancelled`), {cancelled: true});
    parent?.addEventListener("abort", onParent, {once: true});
    arm();
    const r = await fetch(url, {mode: "cors", credentials: "omit", ...safeInit, signal: ac.signal});
    if (!r.ok) { const e = new Error(`${name}: HTTP ${r.status}`); e.http = r.status; throw e; }
    arm();
    return await readBody(r, n => { arm(); if (progress) { try { progress(n); } catch { /* ignore observer error */ } } }, ac.signal);
  } catch (x) {
    if (timedOut) throw Object.assign(new Error(`${name}: no data from the host for ${Math.round(waitMs / 1000)} s`), {timeout: true});
    if (parent?.aborted) throw Object.assign(new Error(`${name}: cancelled`), {cancelled: true});
    if (x?.name === "AbortError") throw Object.assign(new Error(`${name}: aborted`), {network: true});
    throw x;
  } finally { clearTimeout(timer); parent?.removeEventListener("abort", onParent); netFree(); }
}

/* final: the manifest fetch for vizdata.loadManifestV2, through netFetch: aborted when no byte arrives for timeoutMs, so a
   hanging ?viz= host ends in a message instead of a blank 3D tab */
export async function fetchText(url, timeoutMs = DEFAULT_MANIFEST_TIMEOUT_MS) {
  const b = await netFetch(url, {stallMs: safeTimeout(timeoutMs, DEFAULT_MANIFEST_TIMEOUT_MS), prio: 0, init: {cache: "no-cache", credentials: "same-origin"}});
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
  if (typeof createImageBitmap !== "function") throw new Error("imageData: createImageBitmap unavailable");
  const bmp = await createImageBitmap(blob, {colorSpaceConversion: "none", premultiplyAlpha: "none"});
  try {
    const w = bmp?.width, h = bmp?.height;
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) {
      throw new RangeError(`imageData: invalid bitmap dimensions ${w}x${h}`);
    }
    const byteLen = w * h * 4;
    if (!Number.isSafeInteger(byteLen) || byteLen < 4) {
      throw new RangeError(`imageData: bitmap byte size overflow for ${w}x${h}`);
    }
    const gl = getDecodeGL();
    if (gl) {
      let tex = null, fb = null;
      try {
        tex = gl.createTexture(); fb = gl.createFramebuffer();
        const out = new Uint8Array(byteLen);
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
          gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteTexture(tex);
          return out;
        }
      } catch { /* fall back to 2d canvas below */ }
      try { gl.bindFramebuffer(gl.FRAMEBUFFER, null); if (fb) gl.deleteFramebuffer(fb); if (tex) gl.deleteTexture(tex); } catch { /* ignore */ }
    }
    const cv = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h)
      : (typeof document !== "undefined" ? Object.assign(document.createElement("canvas"), {width: w, height: h}) : null);
    const g = cv?.getContext?.("2d", {willReadFrequently: true});
    if (!g) throw new Error("imageData: 2D canvas unavailable");
    g.drawImage(bmp, 0, 0);
    return g.getImageData(0, 0, w, h).data;
  } finally {
    bmp?.close?.();
  }
}
/* The same bytes from ImageDecoder, which hands the decoded pixels over without the GL upload and readback of imageData.
   Throws when the browser cannot do it for this file (the caller then uses imageData). */
async function decoderData(blob) {
  const dec = new ImageDecoder({data: await blob.arrayBuffer(), type: "image/webp", colorSpaceConversion: "none"});
  let f = null;
  try {
    f = (await dec.decode()).image;
    const fmt = f.format, {width: w, height: h} = f.visibleRect;
    if (!/^(RGB|BGR)[AX]$/.test(fmt)) throw new Error(`decoderData: pixel format ${fmt}`);
    const out = new Uint8Array(w * h * 4);
    await f.copyTo(out, {layout: [{offset: 0, stride: w * 4}]});      // copies visibleRect only, rows packed
    const bgr = fmt[0] === "B", opaque = fmt[3] === "X" ? 0xff000000 : 0;
    if (bgr || opaque) {
      const u = new Uint32Array(out.buffer);                          // little-endian: 0xAABBGGRR
      for (let i = 0; i < u.length; i++) { const v = u[i]; u[i] = (bgr ? (v & 0xff00ff00) | ((v & 0xff) << 16) | ((v >>> 16) & 0xff) : v) | opaque; }
    }
    return out;
  } finally { f?.close(); dec.close(); }
}
/* asked once per thread: does this browser's ImageDecoder keep the colour under alpha = 0? One that premultiplies would fail
   the hash of every star cube and so decode each of them twice. The probe is one lossless WebP pixel, (251, 247, 238, 0). */
const PROBE = "UklGRhwAAABXRUJQVlA4TBAAAAAvAAAAEAfQ++7XPQIR0f8A"; let decoderOk = null;
const decoderLossless = () => decoderOk ??= (async () => {
  try { return String(await decoderData(new Blob([Uint8Array.from(atob(PROBE), c => c.charCodeAt(0))]))) === "251,247,238,0"; }
  catch { return false; }
})();
/* 4 WebP part blobs -> {raw, sha} (decode + atlasToRaw + sha256), on the calling thread. shipped = true: never ImageDecoder */
export async function decodeAtlas(blobs, n, kind, shipped = false) {
  if (!Array.isArray(blobs) || blobs.length !== 4) throw new Error("decodeAtlas: expected 4 blobs");
  if (!Number.isInteger(n) || n < 1) throw new RangeError(`decodeAtlas: invalid dimension ${n}`);
  const decode = async fn => atlasToRaw(await Promise.all(blobs.map(b => fn(b))), n, kind);
  let raw = null;
  if (!shipped && typeof ImageDecoder === "function" && await decoderLossless()) try { raw = await decode(decoderData); } catch { /* imageData below */ }
  raw ??= await decode(imageData);
  return {raw, sha: await sha256Hex(raw)};
}
/* FE-10: the same in a 2-worker pool (decode_worker.js), so gas and star cubes decode in parallel off the main thread;
   any worker failure falls back to decodeAtlas on this thread */
const dPool = []; let dN = 0, dBroken = false; const dP = new Map();
/* makeLoader calls this too, so the workers' code downloads before the cube files and not behind them. -> false: no workers here */
function startPool() {
  if (dBroken || typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined" || typeof document === "undefined") return false;
  try {
    while (dPool.length < 2) {
      const w = new Worker(new URL("./decode_worker.js", import.meta.url), {type: "module"});
      w.onmessage = ev => {
        const data = ev?.data;
        if (!data || typeof data !== "object") return;
        const p = dP.get(data.id); dP.delete(data.id); if (!p) return;
        if (data.error) p.reject(Object.assign(new Error(String(data.error)), {decode: true}));
        else if (!isByteBuffer(data.raw) && !ArrayBuffer.isView(data.raw)) p.reject(Object.assign(new Error("decode worker returned invalid buffer"), {decode: true}));
        else p.resolve({raw: new Uint8Array(data.raw), sha: typeof data.sha === "string" ? data.sha : ""});
      };
      w.onerror = ev => { ev?.preventDefault?.(); dBroken = true; for (const worker of dPool) worker?.terminate?.(); dPool.length = 0; const ps = Array.from(dP.values()); dP.clear();
        for (const p of ps) decodeAtlas(p.blobs, p.n, p.kind).then(p.resolve, p.reject); };
      dPool.push(w);
    }
    return true;
  } catch { dBroken = true; return false; }
}
function decodeOffThread(blobs, n, kind) {
  if (!startPool()) return decodeAtlas(blobs, n, kind);
  try {
    const id = ++dN, dW = dPool[(id - 1) % dPool.length];
    return new Promise((resolve, reject) => { dP.set(id, {resolve, reject, blobs, n, kind}); dW.postMessage({id, blobs, n, kind}); });
  } catch { dBroken = true; return decodeAtlas(blobs, n, kind); }
}

/* {manifest, base, fallbackBase, cache=true, stallMs, packfile} -> {load(kind, key, level) -> {data, n, bytes, format, base, ms, decodeMs}, prune()} */
export function makeLoader(opts = {}) {
  const {manifest, base, fallbackBase = null, cache = true, stallMs = STALL_MS, packfile = null} = opts && typeof opts === "object" ? opts : {};
  const safeBase = typeof base === "string" ? base : "";
  const safeFallback = typeof fallbackBase === "string" && fallbackBase.length > 0 ? fallbackBase : null;
  const safeStallMs = safeTimeout(stallMs, STALL_MS);
  const useCache = Boolean(cache) && hasCaches();
  let fallbackDead = false;      // FE-15: the fallback base answered 404 for every file once: not deployed, skip it
  const packfileSource = packfile ?? globalThis.__CGS_PACKFILE_SOURCE__ ?? null;
  startPool();

  function findPackfileEntry(kind, key, level) {
    if (!packfileSource || typeof packfileSource !== "object" || !Array.isArray(packfileSource.entries) || packfileSource.entries.length === 0) return null;
    const lvlMatch = /^[LS]?(\d+)$/i.exec(String(level ?? "").trim());
    if (!lvlMatch) return null;
    const lvlNum = Number.parseInt(lvlMatch[1], 10);
    if (!Number.isSafeInteger(lvlNum) || lvlNum < 0) return null;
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
      if (!entry || typeof entry !== "object" || entry.level !== lvlNum) continue;
      if (!isNonEmptyCleanStr(entry.pack) || !isNonEmptyCleanStr(entry.object_id) || !isNonEmptyCleanStr(entry.field)) continue;
      const fieldIdx = candidateFields.indexOf(entry.field);
      if (fieldIdx < 0) continue;
      if (!Array.isArray(entry.dims) || entry.dims.length !== 3) continue;
      const [nx, ny, nz] = entry.dims;
      if (!Number.isInteger(nx) || nx < 1 || nx !== ny || ny !== nz) continue;
      if (!Number.isSafeInteger(nx * nx * nx * 4)) continue;
      const objIdx = typeof entry.objPriority === "number" && Number.isFinite(entry.objPriority) ? entry.objPriority : 0;
      if (!best || fieldIdx < best.fieldIdx || (fieldIdx === best.fieldIdx && objIdx < best.objIdx)) {
        best = { ...entry, n: nx, fieldIdx, objIdx };
      }
    }
    return best;
  }

  function decodePackfileEntryBytes(buf, entry, kind, cubeMeta, fieldMeta) {
    if (!isByteBuffer(buf)) return null;
    const n = entry.n;
    const count = n * n * n;
    if (!Number.isSafeInteger(count) || count < 1) return null;
    const dtype = String(entry.dtype || "u8").toLowerCase();
    if (kind === "stars") {
      if (!Number.isSafeInteger(count * 4) || buf.byteLength < count * 4) return null;
      return new Uint8Array(buf, 0, count * 4);
    }
    if (dtype === "u8" || dtype === "bytes") {
      if (buf.byteLength < count) return null;
      return new Uint8Array(buf, 0, count);
    }
    if (dtype === "u16") {
      if (!Number.isSafeInteger(count * 2) || buf.byteLength < count * 2) return null;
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
      if (!Number.isSafeInteger(count * elemBytes) || buf.byteLength < count * elemBytes) return null;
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
      const halfMin = 0.5 * vmin;
      const halfSpan = 0.5 * vmax - halfMin;
      if (!(vmax > vmin) || !Number.isFinite(halfSpan) || !(halfSpan > 0)) {
        for (let i = 0; i < count; i++) {
          out[i] = Number.isFinite(readAt(i)) ? 128 : 0;
        }
        return out;
      }
      const halfInvSpan = 254 / halfSpan;
      for (let i = 0; i < count; i++) {
        const val = readAt(i);
        if (!Number.isFinite(val)) {
          out[i] = 0;
        } else {
          const q = 1 + Math.round((0.5 * val - halfMin) * halfInvSpan);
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
      stallMs: safeStallMs,
      init: { credentials: "same-origin" },
    });
    if (typeof blob?.arrayBuffer !== "function") return null;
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
  const cacheOpen = () => globalThis.caches.open(CACHE);
  async function cacheGet(url) { if (!useCache || !isSafeUrl(url)) return null; try { const hit = await (await cacheOpen()).match(url); return hit ? await hit.blob() : null; } catch { return null; } }
  function cachePut(url, blob) {   // FE-04: not awaited, never on the first-display path
    if (!useCache || !blob || !isSafeUrl(url) || typeof Response !== "function") return; cacheOpen().then(c => c.put(url, new Response(blob, {headers: {"Content-Type": blob.type || "application/octet-stream"}}))).catch(() => { /* quota: ignore */ }); }
  async function cacheDel(urls) { if (!useCache || !Array.isArray(urls) || urls.length === 0) return; try { const c = await cacheOpen(); await Promise.all(urls.map(u => c.delete(u))); } catch { /* ignore */ } }
  async function get(url, readCache, opts) {
    if (readCache) { const b = await cacheGet(url); if (b) return {blob: b, cached: true}; }
    return {blob: await netFetch(url, {...opts, stallMs: safeStallMs}), cached: false};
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
    /* the worker may have no WebGL (WKWebView) and so decoded through the lossy 2D canvas, or its ImageDecoder gave other bytes:
       retry once on this thread, where GL exists, without ImageDecoder */
    if (r.sha !== cube.raw_sha256 && typeof document !== "undefined") {
      try { const m = await decodeAtlas(got.map(g => g.blob), n, kind, true); if (m.sha === cube.raw_sha256) r = m; else if (m.raw?.length === cube.raw_bytes) r = m; } catch { /* keep the worker result */ }
    }
    if (r.sha !== cube.raw_sha256) {
      const gotSha = typeof r?.sha === "string" ? r.sha.slice(0, 12) : "missing";
      const wantSha = typeof cube?.raw_sha256 === "string" ? cube.raw_sha256.slice(0, 12) : "missing";
      throw Object.assign(new Error(`WebP decode is not byte-exact (sha256 ${gotSha} ≠ ${wantSha})`), {cached, raw: r.raw});
    }
    got.forEach((g, i) => { if (!g.cached) cachePut(U.webp[i], g.blob); });       // FE-03: cache only verified bytes
    const webpBytes = Array.isArray(cube?.webp?.bytes) ? cube.webp.bytes.reduce((a, x) => a + (Number.isFinite(x) ? x : 0), 0) : 0;
    return {data: r.raw, format: "webp", fetchMs: t1 - t0, decodeMs: performance.now() - t1, bytes: webpBytes};
  }
  async function gzOnce(cube, U, readCache, prio, signal) {
    if (signal?.aborted) throw Object.assign(new Error("gz: cancelled"), {cancelled: true});
    const t0 = performance.now(), g = await get(U.gz, readCache, {prio, parent: signal}), name = urlLabel(U.gz);
    if (signal?.aborted) throw Object.assign(new Error(`${name}: cancelled`), {cancelled: true});
    const raw = await gunzipIfNeeded(await g.blob.arrayBuffer());
    if (signal?.aborted) throw Object.assign(new Error(`${name}: cancelled`), {cancelled: true});
    if (raw.length !== cube.raw_bytes) throw Object.assign(new Error(`${name}: ${raw.length} bytes after decoding, expected ${cube.raw_bytes}`), {cached: g.cached});
    if (typeof cube.raw_sha256 === "string" && /^[0-9a-f]{64}$/.test(cube.raw_sha256)) {
      const h = await sha256Hex(raw);
      if (h !== cube.raw_sha256) throw Object.assign(new Error(`${name}: sha256 mismatch`), {cached: g.cached});
    }
    if (!g.cached) cachePut(U.gz, g.blob);
    const gzBytes = Number.isFinite(cube?.gz?.bytes) ? cube.gz.bytes : (Number.isFinite(g.blob?.size) ? g.blob.size : raw.length);
    return {data: raw, format: "gz", fetchMs: performance.now() - t0, decodeMs: 0, bytes: gzBytes};
  }
  /* run once from the cache (if any); a cached copy that fails decoding or the hash is deleted and refetched once */
  async function verified(fn, urls) {
    try { return await fn(useCache); }
    catch (x) { if (!x?.cached) throw x; await cacheDel(urls); return await fn(false); }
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
        if (x?.http === 404 && errs[0]?.raw?.length === cube.raw_bytes) {
          console.error(`vizload: ${cube.webp?.paths?.[0]}: ${errs[0].message}; no gzip copy hosted, using the INEXACT decode (star colours and dust may be wrong)`);
          const webpBytes = Array.isArray(cube?.webp?.bytes) ? cube.webp.bytes.reduce((a, v) => a + (Number.isFinite(v) ? v : 0), 0) : 0;
          return {data: errs[0].raw, format: "webp", fetchMs: 0, decodeMs: 0, bytes: webpBytes, webpError: errs[0].message, inexact: true}; }
        errs.push(x);
      } }
    if (errs.length === 0) {
      const e = new Error("no cube URLs available");
      e.network = false; e.all404 = false; throw e;
    }
    const seenMsgs = new Set();
    const uniqMsgs = [];
    for (const x of errs) {
      const msg = typeof x?.message === "string" ? x.message : String(x);
      if (!seenMsgs.has(msg)) { seenMsgs.add(msg); uniqMsgs.push(msg); }
    }
    const e = new Error(uniqMsgs.join("; "));      // final: no "Failed to fetch; Failed to fetch"
    e.network = errs.every(isNet); e.all404 = errs.every(x => x?.http === 404); throw e;
  }
  /* opts.onBytes(n): called with each chunk's size while parts download (not for cache hits); opts.prio: network priority
     (0 = the cube the first frame waits for, 1 = background levels); opts.signal: optional AbortSignal to cancel stale fetches */
  async function load(kind, key, level, opts = {}) {
    const safeOpts = opts && typeof opts === "object" ? opts : {};
    const signal = safeOpts.signal || null;
    const prio = Number.isFinite(safeOpts.prio) ? safeOpts.prio : 1;
    const onBytes = typeof safeOpts.onBytes === "function" ? safeOpts.onBytes : undefined;
    if (signal?.aborted) throw Object.assign(new Error("fetch cancelled"), {cancelled: true});
    const cube = cubeRef(manifest, kind, key, level);
    const n = manifest?.levels?.[level]?.n;
    if (!Number.isInteger(n) || n < 1) throw new RangeError(`vizload: invalid level dimension for ${level}`);
    const t0 = performance.now();
    try {
      const packHit = await tryLoadFromPackfile(kind, key, level, cube, prio, signal);
      if (packHit) {
        return { ...packHit, kind, key, level, ms: performance.now() - t0 };
      }
    } catch (packErr) {
      if (packErr?.cancelled || signal?.aborted) throw Object.assign(new Error("fetch cancelled"), {cancelled: true});
      // Fall through to hosted/cached assets if local CGSPACK1 entry is unavailable
    }
    let r = null, err = null;
    try { r = await fromBase(cube, n, kind, safeBase, onBytes, prio, signal); r.base = safeBase; }
    catch (x) {                                              // 4: retry once on the fallback base
      if (x?.cancelled || signal?.aborted) throw Object.assign(new Error("fetch cancelled"), {cancelled: true});
      err = x;
      if (safeFallback && safeFallback !== safeBase && !fallbackDead) {
        try { r = await fromBase(cube, n, kind, safeFallback, undefined, prio, signal); r.base = safeFallback; }
        catch (y) { if (y?.cancelled || signal?.aborted) throw Object.assign(new Error("fetch cancelled"), {cancelled: true});
          if (y?.all404) fallbackDead = true;
          else { const m = Object.assign(new Error(x?.message === y?.message ? x?.message : `${x?.message} | fallback: ${y?.message}`), {network: !!(x?.network && y?.network)}); err = m; } }
      }
    }
    if (!r) {
      if (err?.cancelled || signal?.aborted) throw Object.assign(new Error("fetch cancelled"), {cancelled: true});
      if (!err?.network) throw err;                           // FE-02: decode / hash / capability errors are not "unreachable"
      let host = "the data host"; try { host = new URL(safeBase, globalThis.location?.href).host || "the data host"; } catch { /* keep */ }
      throw new HostError(err.message, host);
    }
    return {...r, n, kind, key, level, ms: performance.now() - t0};
  }
  async function prune() {                                   // drop cached files the manifest no longer names
    if (!useCache || !manifest || typeof manifest !== "object") return 0;
    const keep = new Set();
    let unresolved = false;
    const baseHref = typeof globalThis.location?.href === "string" && globalThis.location.href ? globalThis.location.href : undefined;
    const bases = safeFallback && safeFallback !== safeBase ? [safeBase, safeFallback].filter(Boolean) : (safeBase ? [safeBase] : []);
    const addUrl = u => {
      if (typeof u !== "string" || !u) return;
      try { keep.add((baseHref ? new URL(u, baseHref) : new URL(u)).href); }
      catch { unresolved = true; }
    };
    const add = c => {
      if (!c || typeof c !== "object" || typeof c.gz?.path !== "string") return;
      for (const b of bases) {
        const U = cubeUrls(c, b);
        for (const u of U.webp) addUrl(u);
        addUrl(U.gz);
      }
    };
    for (const f of Object.values(manifest.gas?.fields || {})) {
      if (!f || typeof f !== "object") continue;
      for (const c of Object.values(f.cubes || {})) add(c);
    }
    for (const c of Object.values(manifest.stars?.cubes || {})) add(c);
    if (unresolved) return 0;
    let n = 0;
    try { const cStore = await cacheOpen(); for (const req of await cStore.keys()) if (!keep.has(req.url)) { await cStore.delete(req); n++; } } catch { /* ignore */ }
    return n;
  }
  return {load, prune};
}

/* explainer v2 (U_stage, C_eng P1-3): vizdata.packVelocity in a module worker, so packing the three component cubes into one
   RGBA cube (4 n³ bytes) does not block the main thread. The component buffers are transferred (the caller must not reuse
   them), so a worker that fails mid-job rejects (reload the level); without Worker/Blob it packs on this thread. The explorer does not call this (viewer3d.js packs as before). */
let pW = null, pN = 0, pBroken = false, pUrl = null; const pP = new Map();
function revokePackUrl() {
  if (pUrl && typeof URL?.revokeObjectURL === "function") {
    try { URL.revokeObjectURL(pUrl); } catch { /* ignore */ }
  }
  pUrl = null;
}
export function packVelocityOffThread(qx, qy, qz) {
  const canUseWorker = !pBroken
    && qx instanceof Uint8Array && qy instanceof Uint8Array && qz instanceof Uint8Array
    && qx.length === qy.length && qy.length === qz.length
    && typeof Worker !== "undefined" && typeof Blob !== "undefined" && typeof URL?.createObjectURL === "function";
  if (!canUseWorker) {
    try { return Promise.resolve(packVelocity(qx, qy, qz)); }
    catch (err) { return Promise.reject(err); }
  }
  let id = 0;
  try {
    if (!pW) {
      const src = `import {packVelocity} from ${JSON.stringify(new URL("./vizdata.js", import.meta.url).href)};
        onmessage = ev => { const {id, x, y, z} = ev.data; try { const o = packVelocity(new Uint8Array(x), new Uint8Array(y), new Uint8Array(z));
          postMessage({id, out: o.buffer}, [o.buffer]); } catch (e) { postMessage({id, error: String(e && e.message || e)}); } };`;
      pUrl = URL.createObjectURL(new Blob([src], {type: "text/javascript"}));
      pW = new Worker(pUrl, {type: "module"});
      pW.onmessage = ev => {
        revokePackUrl();
        const data = ev?.data;
        if (!data || typeof data !== "object") return;
        const p = pP.get(data.id); pP.delete(data.id); if (!p) return;
        if (data.error) p.reject(new Error(String(data.error)));
        else if (!isByteBuffer(data.out) && !ArrayBuffer.isView(data.out)) p.reject(new Error("velocity pack worker returned invalid buffer"));
        else p.resolve(new Uint8Array(data.out));
      };
      pW.onerror = ev => {
        ev?.preventDefault?.(); pBroken = true; revokePackUrl();
        const dead = pW; pW = null;
        try { dead?.terminate?.(); } catch { /* ignore */ }
        const ps = Array.from(pP.values()); pP.clear();
        for (const p of ps) p.reject(new Error("velocity pack worker failed"));
      };
    }
    id = ++pN;
    const seenBufs = new Set();
    const cp = a => {
      const canTransfer = a.byteOffset === 0 && a.byteLength === a.buffer.byteLength
        && a.buffer instanceof ArrayBuffer && !seenBufs.has(a.buffer);
      const buf = canTransfer ? a.buffer : a.slice().buffer;
      seenBufs.add(buf);
      return buf;
    };
    const bx = cp(qx), by = cp(qy), bz = cp(qz);
    return new Promise((resolve, reject) => {
      pP.set(id, {resolve, reject});
      try { pW.postMessage({id, x: bx, y: by, z: bz}, [bx, by, bz]); }
      catch (err) { pP.delete(id); reject(err); }
    });
  } catch {
    if (id) pP.delete(id);
    pBroken = true; revokePackUrl();
    const dead = pW; pW = null;
    try { dead?.terminate?.(); } catch { /* ignore */ }
    try { return Promise.resolve(packVelocity(qx, qy, qz)); }
    catch (err) { return Promise.reject(err); }
  }
}
