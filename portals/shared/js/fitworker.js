// Web Worker wrapper of fit.js (design-3 section 5.5). Start it as a module worker:
//   new Worker("js/fitworker.js", {type: "module"})
// Protocol
//   in  {type: "fit", reqId, req}     -> out {type: "result", reqId, key, result, cached}
//                                         or {type: "error", reqId, key, message}
//   in  {type: "cancel", keys: [...]} drops queued (not yet running) requests with those cache keys
//   in  {type: "clear"}               empties the queue
// Story messages ("How a spectrum is made" v2 dock, B14 explore; the explorer never sends them):
//   in  {type: "story-fit", reqId, req}   same request, queue and cache as "fit"
//                                         -> out {type: "story-result", reqId, key, result: {comps, model, chi2, status}, cached}
//                                            (compact: no per-component profiles; model a transferred Float32Array)
//                                         or {type: "story-error", reqId, key, message}
// Requests run one at a time in FIFO order. Between two fits the worker yields to its message loop, so a cancel or
// clear sent while a fit runs takes effect before the next one starts. Finished results are kept in an LRU of
// FIT_PARAMS.cacheSize entries keyed by cacheKey(req); a repeated request is answered from it without refitting.
// Result arrays are copied before they are transferred, so the cached copy stays intact.
import {fitPanel, cacheKey, FIT_PARAMS} from "./fit.js?v=20261124c";

const MAX_CACHE_LIMIT = 4096;
const DEFAULT_CACHE_LIMIT = 256;
const MAX_CACHE_KEY_LEN = 2048;
const MAX_QUEUE = 128;
const MAX_ARRAY_LEN = 200000;
const MAX_SEEDS = 2048;
const MAX_REGIONS = 2048;
const MAX_COMP_KEYS = 64;
const MAX_CANCEL_KEYS = 4096;
const MAX_IT = 1000;
const MAX_TRIES = 100;
const MAX_PRUNE_PASSES = 500;
const MAX_TIMEOUT_MS = 30000;

const hasOwn = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);
const ownProp = (obj, k) => (hasOwn(obj, k) ? obj[k] : undefined);
const isPlainObject = v => !!v && typeof v === "object" && Object.prototype.toString.call(v) === "[object Object]";
const isIndexableArray = v => Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView));
const safeReqId = v => ((typeof v === "number" && Number.isFinite(v)) || typeof v === "string" ? v : null);
const safeKey = v => (typeof v === "string" && v.length > 0 && v.length <= MAX_CACHE_KEY_LEN ? v : null);
const errMessage = x => {
  try {
    return String((x && typeof x === "object" && "message" in x && x.message) || x);
  } catch {
    return "fit failed";
  }
};
const describeType = t => {
  if (typeof t === "string") return JSON.stringify(t.slice(0, 64));
  try {
    return String(JSON.stringify(t)).slice(0, 64);
  } catch {
    return typeof t;
  }
};

function maxCacheSize() {
  const raw = FIT_PARAMS && typeof FIT_PARAMS === "object" ? FIT_PARAMS.cacheSize : NaN;
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? Math.min(raw, MAX_CACHE_LIMIT) : DEFAULT_CACHE_LIMIT;
}

const cache = new Map();                 // insertion order = LRU order (oldest first)
const queue = [];
let busy = false;
let pumpScheduled = false;

function cacheGet(key) {
  if (!safeKey(key) || !cache.has(key)) return null;
  const v = cache.get(key);
  cache.delete(key);
  cache.set(key, v);
  return v;
}
function cachePut(key, v) {
  const limit = maxCacheSize();
  if (!safeKey(key) || limit === 0) return;
  if (cache.has(key)) cache.delete(key);
  cache.set(key, v);
  while (cache.size > limit) cache.delete(cache.keys().next().value);
}

function send(msg, transfer, story = false) {
  try {
    self.postMessage(msg, transfer || []);
  } catch (err) {
    const reqId = isPlainObject(msg) ? safeReqId(ownProp(msg, "reqId")) : null;
    const key = isPlainObject(msg) ? safeKey(ownProp(msg, "key")) : null;
    try {
      self.postMessage({type: story ? "story-error" : "error", reqId, key, message: `postMessage failed: ${errMessage(err)}`});
    } catch (fallbackErr) {
      if (typeof console !== "undefined" && typeof console.error === "function") {
        console.error("fitworker: failed to post error", fallbackErr);
      }
    }
  }
}

function cloneFloat32(arr, label) {
  if (arr == null) return new Float32Array(0);
  if (!isIndexableArray(arr)) throw new Error(`invalid ${label} buffer`);
  return new Float32Array(arr);
}

function validateFitRequest(req) {
  if (!isPlainObject(req)) return "invalid fit request";
  const R = ownProp(req, "R");
  if (R !== undefined && R !== null && (typeof R !== "number" || Number.isNaN(R) || R < 0)) {
    return "invalid resolving power R";
  }
  const snr = ownProp(req, "snr");
  if (snr !== undefined && snr !== null && (typeof snr !== "number" || Number.isNaN(snr) || snr < 0)) {
    return "invalid snr";
  }
  const atom = ownProp(req, "atom");
  if (!isPlainObject(atom)) return "invalid fit atom";
  const lam0 = ownProp(atom, "lam0_A");
  if (lam0 !== undefined && lam0 !== null && (typeof lam0 !== "number" || !Number.isFinite(lam0) || lam0 <= 0)) {
    return "invalid atom.lam0_A";
  }
  const fOsc = ownProp(atom, "f");
  if (fOsc !== undefined && fOsc !== null && (typeof fOsc !== "number" || !Number.isFinite(fOsc) || fOsc < 0)) {
    return "invalid atom.f";
  }
  const gammaS = ownProp(atom, "gamma_s");
  if (gammaS !== undefined && gammaS !== null && (typeof gammaS !== "number" || !Number.isFinite(gammaS) || gammaS < 0)) {
    return "invalid atom.gamma_s";
  }
  const line = ownProp(req, "line");
  if (!isPlainObject(line)) return "invalid fit line";
  const lineN = ownProp(line, "n");
  if (typeof lineN !== "number" || !Number.isFinite(lineN) || Math.floor(lineN) < 1 || Math.floor(lineN) > MAX_ARRAY_LEN) {
    return `invalid line.n (expected 1..${MAX_ARRAY_LEN})`;
  }
  const u0 = ownProp(line, "u0");
  const du = ownProp(line, "du");
  if (typeof u0 !== "number" || !Number.isFinite(u0) || typeof du !== "number" || !Number.isFinite(du) || du <= 0) {
    return "invalid line grid";
  }
  const lineFlux = ownProp(line, "flux");
  if (!isIndexableArray(lineFlux) || lineFlux.length < 1 || lineFlux.length > MAX_ARRAY_LEN) {
    return "invalid line.flux buffer";
  }
  const vSys = ownProp(req, "vSys");
  if (typeof vSys !== "number" || !Number.isFinite(vSys)) return "invalid vSys";
  const data = ownProp(req, "data");
  if (!isPlainObject(data)) return "invalid fit data";
  const dataV = ownProp(data, "v");
  const dataFlux = ownProp(data, "flux");
  if (!isIndexableArray(dataV) || dataV.length > MAX_ARRAY_LEN) return "invalid data.v buffer";
  if (!isIndexableArray(dataFlux) || dataFlux.length < dataV.length || dataFlux.length > MAX_ARRAY_LEN) {
    return "invalid data.flux buffer";
  }
  const seeds = ownProp(req, "seeds");
  if (seeds !== undefined && seeds !== null && (!Array.isArray(seeds) || seeds.length > MAX_SEEDS)) {
    return "invalid seeds array";
  }
  const regions = ownProp(req, "regions");
  if (regions !== undefined && regions !== null && (!Array.isArray(regions) || regions.length > MAX_REGIONS)) {
    return "invalid regions array";
  }
  const sigma = ownProp(data, "sigma");
  if (sigma !== undefined && sigma !== null) {
    if (typeof sigma !== "number" || !Number.isFinite(sigma) || sigma < 0) return "invalid data.sigma";
    if (sigma === 0 && Array.isArray(seeds) && seeds.length > 0 && Array.isArray(regions) && regions.length > 0) {
      return "invalid data.sigma";
    }
  }
  const compKeys = ownProp(req, "compKeys");
  if (compKeys !== undefined && compKeys !== null && (!Array.isArray(compKeys) || compKeys.length > MAX_COMP_KEYS)) {
    return "invalid compKeys array";
  }
  const params = ownProp(req, "params");
  if (params !== undefined && params !== null) {
    if (!isPlainObject(params)) return "invalid params object";
    const checks = [
      ["maxIt", MAX_IT],
      ["maxItPrune", MAX_IT],
      ["maxTries", MAX_TRIES],
      ["maxPrunePasses", MAX_PRUNE_PASSES],
      ["capMs", MAX_TIMEOUT_MS],
      ["budgetMs", MAX_TIMEOUT_MS],
    ];
    for (const [k, hi] of checks) {
      const val = ownProp(params, k);
      if (val !== undefined && (typeof val !== "number" || !Number.isFinite(val) || val < 0 || val > hi)) {
        return `invalid params.${k}`;
      }
    }
  }
  return null;
}

function normalizeFitResult(result) {
  if (!isPlainObject(result) || !Array.isArray(result.comps) || !Array.isArray(result.windows)) {
    throw new Error("fit returned invalid result");
  }
  const model = cloneFloat32(result.model, "model");
  const profiles = result.profiles == null
    ? []
    : (Array.isArray(result.profiles) ? result.profiles.map((p, i) => cloneFloat32(p, `profiles[${i}]`)) : (() => { throw new Error("invalid profiles array"); })());
  const modelFull = result.modelFull != null ? cloneFloat32(result.modelFull, "modelFull") : null;
  const profilesFull = modelFull
    ? (result.profilesFull == null
      ? []
      : (Array.isArray(result.profilesFull) ? result.profilesFull.map((p, i) => cloneFloat32(p, `profilesFull[${i}]`)) : (() => { throw new Error("invalid profilesFull array"); })()))
    : [];
  const comps = result.comps.map(c => (isPlainObject(c) ? {...c} : (() => { throw new Error("invalid component entry"); })()));
  const windows = result.windows.map(w => (Array.isArray(w) ? w.slice() : (() => { throw new Error("invalid window entry"); })()));
  const out = {...result, comps, windows, model, profiles};
  if (modelFull) {
    out.modelFull = modelFull;
    out.profilesFull = profilesFull;
  }
  return out;
}

function reply(reqId, key, result, cached) {
  const out = normalizeFitResult(result);
  const transfer = [out.model.buffer];
  for (const p of out.profiles) transfer.push(p.buffer);
  if (out.modelFull) {
    transfer.push(out.modelFull.buffer);
    for (const p of out.profilesFull) transfer.push(p.buffer);
  }
  send({type: "result", reqId, key, result: out, cached}, transfer, false);
}

/* story dock answer: compact result, no per-component profiles */
function replyStory(reqId, key, result, cached) {
  if (!isPlainObject(result) || !Array.isArray(result.comps) || !Array.isArray(result.windows)) {
    throw new Error("fit returned invalid result");
  }
  const model = cloneFloat32(result.model, "model");
  const comps = result.comps.map(c => (isPlainObject(c) ? {...c} : (() => { throw new Error("invalid component entry"); })()));
  const out = {comps, model, chi2: result.chi2 ?? null, status: result.status ?? null};
  send({type: "story-result", reqId, key, result: out, cached}, [model.buffer], true);
}

const answer = (job, key, result, cached) => (job.story ? replyStory : reply)(job.reqId, key, result, cached);
const fail = (job, key, message) => send({type: job.story ? "story-error" : "error", reqId: job.reqId, key: safeKey(key), message}, [], job.story);

function answerHit(job, key, hit) {
  try {
    answer(job, key, hit, true);
  } catch (e) {
    cache.delete(key);
    fail(job, key, errMessage(e));
  }
}

function runOne(job) {
  let key = job.key ?? null;
  try {
    key = cacheKey(job.req);
    const hit = cacheGet(key);
    if (hit) {
      answerHit(job, key, hit);
      return;
    }
    const rawResult = fitPanel(job.req);
    if (!isPlainObject(rawResult)) {
      fail(job, key, "fit returned invalid result");
      return;
    }
    if (rawResult.status === "error") {
      fail(job, key, typeof rawResult.message === "string" && rawResult.message ? rawResult.message : "fit failed");
      return;
    }
    const result = normalizeFitResult(rawResult);
    cachePut(key, result);
    answer(job, key, result, false);
  } catch (e) {
    fail(job, key, errMessage(e));
  }
}

function schedulePump() {
  if (pumpScheduled) return;
  pumpScheduled = true;
  setTimeout(pump, 0);
}

function pump() {
  pumpScheduled = false;
  if (busy) return;
  const job = queue.shift();
  if (!job) return;
  busy = true;
  try {
    runOne(job);
  } finally {
    busy = false;
    if (queue.length) schedulePump();
  }
}

self.onmessage = (e) => {
  let reqId = null;
  let story = false;
  let key = null;
  try {
    const m = e && typeof e === "object" ? e.data : null;
    if (!isPlainObject(m)) {
      send({type: "error", reqId: null, key: null, message: "invalid worker message"});
      return;
    }
    reqId = safeReqId(ownProp(m, "reqId"));
    const type = ownProp(m, "type");
    if (type === "fit" || type === "story-fit") {
      story = type === "story-fit";
      const job = {reqId, req: ownProp(m, "req"), key: null, story};
      const invalid = validateFitRequest(job.req);
      if (invalid) {
        fail(job, null, invalid);
        return;
      }
      try {
        key = cacheKey(job.req);
      } catch (keyErr) {
        fail(job, null, errMessage(keyErr));
        return;
      }
      if (!safeKey(key)) {
        key = null;
        fail(job, null, "invalid fit cache key");
        return;
      }
      job.key = key;
      const hit = cacheGet(key);
      if (hit) {
        answerHit(job, key, hit);   // cache hits skip the queue
        return;
      }
      if (queue.length >= MAX_QUEUE) {
        fail(job, key, "fit worker queue full");
        return;
      }
      queue.push(job);
      schedulePump();
    } else if (type === "cancel") {
      const keys = ownProp(m, "keys");
      if (!Array.isArray(keys) || keys.length > MAX_CANCEL_KEYS) {
        send({type: "error", reqId, key: null, message: "invalid cancel keys"});
        return;
      }
      const drop = new Set();
      for (const k of keys) {
        if (typeof k === "string") drop.add(k);
      }
      for (let i = queue.length - 1; i >= 0; i--) {
        if (queue[i].key !== null && drop.has(queue[i].key)) queue.splice(i, 1);
      }
    } else if (type === "clear") {
      queue.length = 0;
    } else {
      send({type: "error", reqId, key: null, message: `unknown message type ${describeType(type)}`});
    }
  } catch (err) {
    fail({reqId, story}, key, errMessage(err));
  }
};
