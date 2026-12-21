// Worker for the viewer's ion-cube display prefilter (vizdata.smoothCube; tune2). In: {id, q, n, vmin, vmax, passes, ch};
// out: {id, q} with the smoothed bytes (both buffers transferred).
import {smoothCube} from "./vizdata.js?v=20261124c";

const MAX_N = 256;
const MAX_CUBE_BYTES = 64 * 1024 * 1024;
const MAX_PASSES = 16;
const MAX_CHANNELS = 4;

const hasOwn = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);
const ownProp = (obj, k) => (hasOwn(obj, k) ? obj[k] : undefined);
const isPlainObject = v => !!v && typeof v === "object" && Object.prototype.toString.call(v) === "[object Object]";
const safeId = v => ((typeof v === "number" && Number.isFinite(v)) || typeof v === "string" ? v : null);
const isTransferableBuffer = b => typeof ArrayBuffer !== "undefined" && b instanceof ArrayBuffer && b.byteLength > 0;
const errMessage = x => {
  try {
    return String((x && typeof x === "object" && "message" in x && x.message) || x);
  } catch {
    return "smoothing failed";
  }
};

function safePost(msg, transfer) {
  try {
    self.postMessage(msg, transfer || []);
  } catch (err) {
    const id = isPlainObject(msg) ? safeId(ownProp(msg, "id")) : null;
    try {
      self.postMessage({id, error: `postMessage failed: ${errMessage(err)}`});
    } catch (fallbackErr) {
      if (typeof console !== "undefined" && typeof console.error === "function") {
        console.error("smooth_worker: failed to post error", fallbackErr);
      }
    }
  }
}

function returnError(id, message, q) {
  if (q instanceof Uint8Array && isTransferableBuffer(q.buffer)) {
    const isFull = q.byteOffset === 0 && q.byteLength === q.buffer.byteLength;
    if (isFull || q.byteLength <= MAX_CUBE_BYTES) {
      const transferable = isFull ? q : q.slice();
      try {
        self.postMessage({id, error: message, q: transferable}, [transferable.buffer]);
        return;
      } catch (err) {
        message = `${message} (buffer return failed: ${errMessage(err)})`;
      }
    }
  }
  safePost({id, error: message});
}

function validateSmoothMessage(data) {
  let id = null;
  let q = null;
  try {
    if (!isPlainObject(data)) return {id: null, q: null, error: "invalid smooth message"};
    id = safeId(ownProp(data, "id"));
    const rawQ = ownProp(data, "q");
    if (!(rawQ instanceof Uint8Array) || !isTransferableBuffer(rawQ.buffer)) {
      return {id, q: null, error: "invalid cube buffer q"};
    }
    q = rawQ;
    const n = ownProp(data, "n");
    if (typeof n !== "number" || !Number.isInteger(n) || n < 2 || n > MAX_N) {
      return {id, q, error: `invalid cube dimension n (expected integer 2..${MAX_N})`};
    }
    const rawCh = ownProp(data, "ch");
    const ch = rawCh === undefined ? 1 : rawCh;
    if (typeof ch !== "number" || !Number.isInteger(ch) || ch < 1 || ch > MAX_CHANNELS) {
      return {id, q, error: `invalid channel count ch (expected integer 1..${MAX_CHANNELS})`};
    }
    const expectedBytes = n * n * n * ch;
    if (!Number.isSafeInteger(expectedBytes) || expectedBytes <= 0 || expectedBytes > MAX_CUBE_BYTES) {
      return {id, q, error: "cube byte length exceeds bounds"};
    }
    if (q.byteLength !== expectedBytes) {
      return {id, q, error: `cube length mismatch (${q.byteLength} != ${expectedBytes})`};
    }
    const vmin = ownProp(data, "vmin");
    const vmax = ownProp(data, "vmax");
    if (typeof vmin !== "number" || !Number.isFinite(vmin) || typeof vmax !== "number" || !Number.isFinite(vmax)) {
      return {id, q, error: "vmin and vmax must be finite numbers"};
    }
    const span = vmax - vmin;
    if (!(span > 0) || !Number.isFinite(span)) {
      return {id, q, error: "vmax must be greater than vmin with finite span"};
    }
    if (!(Math.fround(10 ** (-span)) > 0) || !Number.isFinite(254 / span)) {
      return {id, q, error: "value span exceeds float32 dynamic range"};
    }
    const rawPasses = ownProp(data, "passes");
    const passes = rawPasses === undefined ? 2 : rawPasses;
    if (typeof passes !== "number" || !Number.isInteger(passes) || passes < 0 || passes > MAX_PASSES) {
      return {id, q, error: `invalid passes (expected integer 0..${MAX_PASSES})`};
    }
    return {id, q, n, vmin, vmax, passes, ch, expectedBytes};
  } catch (err) {
    return {id, q, error: errMessage(err)};
  }
}

self.onmessage = ev => {
  let id = null;
  let q = null;
  try {
    const data = ev && typeof ev === "object" ? ev.data : null;
    const job = validateSmoothMessage(data);
    id = job.id;
    q = job.q;
    if (job.error) {
      returnError(id, job.error, q);
      return;
    }
    const rawOut = smoothCube(job.q, job.n, job.vmin, job.vmax, job.passes, job.ch);
    if (!(rawOut instanceof Uint8Array) || !isTransferableBuffer(rawOut.buffer)) {
      returnError(id, "smoothCube returned invalid buffer", q);
      return;
    }
    if (rawOut.byteLength !== job.expectedBytes) {
      returnError(id, `smoothCube length mismatch (${rawOut.byteLength} != ${job.expectedBytes})`, q);
      return;
    }
    const out = rawOut.byteOffset === 0 && rawOut.byteLength === rawOut.buffer.byteLength ? rawOut : rawOut.slice();
    try {
      self.postMessage({id, q: out}, [out.buffer]);
    } catch (postErr) {
      returnError(id, `postMessage failed: ${errMessage(postErr)}`, q);
    }
  } catch (x) {
    returnError(id, errMessage(x), q);
  }
};
