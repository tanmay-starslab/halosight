/* Web worker for the local chat model (docs/tng50/js/chat.js): runs the WebLLM engine off the main thread.
   Loaded only after the user clicks "Load local model". WebLLM is the same pinned, hash-checked bundle as in chat.js
   (importVerified: fetch with Subresource Integrity, then import the verified bytes). MIT. */
import {importVerified, WEBLLM_URL, WEBLLM_SRI} from "./chat.js?v=20261124c";

const MAX_EARLY_MESSAGES = 128;         // cap queued messages while the bundle is being fetched and checked
const MAX_ERROR_LEN = 240;
const SRI_RE = /^sha(?:256|384|512)-[A-Za-z0-9+/=]+$/;

const early = [];                       // messages that arrive while the bundle is still being fetched and checked
let handler = null;
let failed = false;

function stripControlChars(str) {
  let out = "";
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    out += (code < 0x20 || code === 0x7f) ? " " : str[i];
  }
  return out;
}

function sanitizeErrorMessage(err) {
  let raw = "Unknown error";
  try {
    if (err && typeof err === "object" && typeof err.message === "string") {
      raw = err.message;
    } else if (typeof err === "string") {
      raw = err;
    } else if (err !== null && err !== undefined) {
      raw = String(err);
    }
  } catch {
    raw = "Unknown error";
  }
  const cleaned = stripControlChars(raw)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\b(token|api[_-]?key|secret|password|authorization)=[^\s&;]+/gi, "$1=[redacted]")
    .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1[redacted]@")
    .trim();
  if (!cleaned) return "Unknown error";
  return cleaned.length > MAX_ERROR_LEN ? cleaned.slice(0, MAX_ERROR_LEN) + "..." : cleaned;
}

function warnSafe(err) {
  if (typeof console !== "undefined" && typeof console.warn === "function") {
    console.warn("chat_worker message error:", sanitizeErrorMessage(err));
  }
}

function isValidWorkerMessage(msg) {
  if (!msg || typeof msg !== "object" || !("data" in msg)) return false;
  return msg.data !== null && msg.data !== undefined;
}

function isValidBundleUrl(url) {
  if (typeof url !== "string" || !url.trim()) return false;
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function invokeHandler(msg) {
  if (!handler || failed) return;
  try {
    const res = handler.onmessage(msg);
    if (res && typeof res.catch === "function") {
      res.catch(warnSafe);
    }
  } catch (e) {
    warnSafe(e);
  }
}

function onMessage(msg) {
  if (failed || !isValidWorkerMessage(msg)) return;
  if (handler) {
    invokeHandler(msg);
  } else if (early.length < MAX_EARLY_MESSAGES) {
    early.push(msg);
  }
}

if (typeof self !== "undefined") self.onmessage = onMessage;

Promise.resolve()
  .then(() => {
    if (typeof importVerified !== "function") {
      throw new Error("Verified module loader is unavailable");
    }
    if (!isValidBundleUrl(WEBLLM_URL)) {
      throw new Error("Invalid WebLLM bundle URL");
    }
    if (typeof WEBLLM_SRI !== "string" || !SRI_RE.test(WEBLLM_SRI)) {
      throw new Error("Invalid WebLLM integrity hash");
    }
    return importVerified(WEBLLM_URL, WEBLLM_SRI);
  })
  .then(mod => {
    const Ctor = mod && typeof mod === "object" ? mod.WebWorkerMLCEngineHandler : null;
    if (typeof Ctor !== "function") {
      throw new Error("WebLLM handler export is unavailable");
    }
    const nextHandler = new Ctor();
    if (!nextHandler || typeof nextHandler.onmessage !== "function") {
      throw new Error("WebLLM handler is missing onmessage");
    }
    handler = nextHandler;
    const queued = early.splice(0);
    for (let i = 0; i < queued.length; i++) {
      invokeHandler(queued[i]);
    }
  })
  .catch(e => {
    failed = true;
    handler = null;
    early.length = 0;
    if (typeof self !== "undefined") self.onmessage = null;
    const safeMsg = sanitizeErrorMessage(e);
    setTimeout(() => {
      throw new Error("WebLLM failed its integrity check or could not be fetched: " + safeMsg);
    });
  });
