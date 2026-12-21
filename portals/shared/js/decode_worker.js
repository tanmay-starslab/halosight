// Worker for the cube loader (fix-ui FE-10): WebP atlas parts -> createImageBitmap -> OffscreenCanvas -> atlasToRaw ->
// sha256, off the main thread. In: {id, blobs, n, kind}; out: {id, raw (ArrayBuffer, transferred), sha} or {id, error}.
import {decodeAtlas} from "./vizload.js?v=20261124c";

const MAX_PARTS = 4;
const MAX_N = 256;
const MAX_RAW_BYTES = 64 * 1024 * 1024;
const MAX_BLOB_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BLOB_BYTES = 128 * 1024 * 1024;
const MAX_QUEUE = 64;
const VALID_KINDS = new Set(["gas", "stars"]);

const hasOwn = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);
const ownProp = (obj, k) => (hasOwn(obj, k) ? obj[k] : undefined);
const isPlainObject = v => !!v && typeof v === "object" && Object.prototype.toString.call(v) === "[object Object]";
const safeId = v => ((typeof v === "number" && Number.isFinite(v)) || typeof v === "string" ? v : null);
const errMessage = x => {
  try {
    return String((x && typeof x === "object" && "message" in x && x.message) || x);
  } catch {
    return "decode failed";
  }
};
const isBlobLike = b => {
  if (!b || typeof b !== "object" || Array.isArray(b) || ArrayBuffer.isView(b) || b instanceof ArrayBuffer) return false;
  if (typeof Blob !== "undefined" && b instanceof Blob) return true;
  return typeof b.arrayBuffer === "function";
};
const isTransferableBuffer = b => typeof ArrayBuffer !== "undefined" && b instanceof ArrayBuffer && b.byteLength > 0;

function post(msg, transfer) {
  try {
    self.postMessage(msg, transfer || []);
  } catch (err) {
    const id = isPlainObject(msg) ? safeId(ownProp(msg, "id")) : null;
    try {
      self.postMessage({id, error: `postMessage failed: ${errMessage(err)}`});
    } catch (fallbackErr) {
      if (typeof console !== "undefined" && typeof console.error === "function") {
        console.error("decode_worker: failed to post error", fallbackErr);
      }
    }
  }
}

function validateDecodeMessage(ev) {
  let id = null;
  try {
    const data = ev && typeof ev === "object" ? ev.data : null;
    if (!isPlainObject(data)) return {id: null, error: "invalid decode message"};
    id = safeId(ownProp(data, "id"));
    const kind = ownProp(data, "kind");
    if (typeof kind !== "string" || !VALID_KINDS.has(kind)) return {id, error: "invalid decode kind"};
    const n = ownProp(data, "n");
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > MAX_N) {
      return {id, error: `invalid cube dimension n (expected integer 1..${MAX_N})`};
    }
    const channels = kind === "stars" ? 4 : 1;
    const expectedBytes = channels * n * n * n;
    if (!Number.isSafeInteger(expectedBytes) || expectedBytes <= 0 || expectedBytes > MAX_RAW_BYTES) {
      return {id, error: "decoded cube size exceeds bounds"};
    }
    const blobs = ownProp(data, "blobs");
    if (!Array.isArray(blobs) || blobs.length !== MAX_PARTS) {
      return {id, error: `expected ${MAX_PARTS} atlas blobs`};
    }
    const jobBlobs = [];
    let totalBytes = 0;
    for (let i = 0; i < MAX_PARTS; i++) {
      const b = blobs[i];
      if (!isBlobLike(b)) return {id, error: `atlas blob ${i} is invalid`};
      const isRealBlob = typeof Blob !== "undefined" && b instanceof Blob;
      if (isRealBlob || "size" in b) {
        const sz = b.size;
        if (typeof sz !== "number" || !Number.isFinite(sz) || sz <= 0 || sz > MAX_BLOB_BYTES) {
          return {id, error: `atlas blob ${i} size out of bounds`};
        }
        totalBytes += sz;
        if (totalBytes > MAX_TOTAL_BLOB_BYTES) {
          return {id, error: "total atlas blob size exceeds bounds"};
        }
      }
      jobBlobs.push(b);
    }
    return {id, blobs: jobBlobs, n, kind, expectedBytes};
  } catch (err) {
    return {id, error: errMessage(err)};
  }
}

let q = Promise.resolve();
let pending = 0;

self.onmessage = ev => {
  try {
    const job = validateDecodeMessage(ev);
    if (job.error) {
      post({id: job.id, error: job.error});
      return;
    }
    if (pending >= MAX_QUEUE) {
      post({id: job.id, error: "decode worker queue full"});
      return;
    }
    pending++;
    q = q.then(async () => {
      try {
        const res = await decodeAtlas(job.blobs, job.n, job.kind);
        if (!res || typeof res !== "object") {
          post({id: job.id, error: "decodeAtlas returned invalid result"});
          return;
        }
        const raw = res.raw;
        const sha = res.sha;
        if (!(raw instanceof Uint8Array) || !isTransferableBuffer(raw.buffer)) {
          post({id: job.id, error: "decodeAtlas returned invalid raw buffer"});
          return;
        }
        if (raw.byteLength !== job.expectedBytes) {
          post({id: job.id, error: `decoded cube length mismatch (${raw.byteLength} != ${job.expectedBytes})`});
          return;
        }
        if (typeof sha !== "string" || sha.length === 0) {
          post({id: job.id, error: "decodeAtlas returned invalid sha"});
          return;
        }
        const buf = raw.byteOffset === 0 && raw.byteLength === raw.buffer.byteLength ? raw.buffer : raw.slice().buffer;
        post({id: job.id, raw: buf, sha}, [buf]);
      } catch (x) {
        post({id: job.id, error: errMessage(x)});
      } finally {
        pending--;
      }
    });
  } catch (x) {
    post({id: null, error: errMessage(x)});
  }
};
