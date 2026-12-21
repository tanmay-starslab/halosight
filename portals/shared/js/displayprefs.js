// Display settings of the 3D viewer controls that must survive an object switch (the viewer page reloads), a scale
// switch and a reload: colour map, opacity, gas mix, mode. Same localStorage key as ui/src/state/displayPrefs.ts, which
// owns the `host` section; this module owns `frame`. Only user events are saved, never the page's own programmatic sets.
export const KEY = "cgs.display.v1";
export const VERSION = 1;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_CLONE_DEPTH = 8;

const CONTROLS = Object.freeze({
  "v3-cmap": Object.freeze({ key: "cmap", event: "change", text: true }),
  "v3-op": Object.freeze({ key: "op", event: "input" }),
  "v3-gasmix": Object.freeze({ key: "gasmix", event: "input" }),
});

function isRecord(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function hasOwn(obj, key) {
  return isRecord(obj) && !FORBIDDEN_KEYS.has(key) && Object.prototype.hasOwnProperty.call(obj, key);
}

function stripForbiddenKeys(value, seen = new WeakSet(), depth = 0) {
  if (depth > MAX_CLONE_DEPTH) return undefined;
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return undefined;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => stripForbiddenKeys(item, seen, depth + 1));
    }
    const clean = {};
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      clean[key] = stripForbiddenKeys(value[key], seen, depth + 1);
    }
    return clean;
  } finally {
    seen.delete(value);
  }
}

function parseBound(raw) {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : NaN;
  if (typeof raw === "string" && raw.trim() !== "") {
    const n = Number(raw);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

function store(s) {
  try {
    if (s !== undefined && s !== null) return typeof s === "object" ? s : null;
    if (typeof localStorage === "undefined") return null;
    return localStorage && typeof localStorage === "object" ? localStorage : null;
  } catch { return null; }
}

export function readFrame(storage) {
  try {
    const s = store(storage);
    if (!s || typeof s.getItem !== "function") return {};
    const raw = s.getItem(KEY);
    if (typeof raw !== "string" || raw.length === 0) return {};
    const p = JSON.parse(raw);
    if (!isRecord(p) || !hasOwn(p, "v") || p.v !== VERSION || !hasOwn(p, "frame") || !isRecord(p.frame)) return {};
    const clean = {};
    for (const k of Object.keys(p.frame)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      clean[k] = stripForbiddenKeys(p.frame[k]);
    }
    return clean;
  } catch { return {}; }
}

export function saveFrame(key, value, storage) {
  if (typeof key !== "string" || key.length === 0 || FORBIDDEN_KEYS.has(key)) return false;
  if (value === undefined || typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") return false;
  if (typeof value === "number" && !Number.isFinite(value)) return false;
  const s = store(storage);
  if (!s || typeof s.setItem !== "function") return false;
  try {
    let prev = {};
    if (typeof s.getItem === "function") {
      try {
        const rawPrev = s.getItem(KEY);
        if (typeof rawPrev === "string" && rawPrev.length > 0) {
          const p = JSON.parse(rawPrev);
          if (isRecord(p) && hasOwn(p, "v") && p.v === VERSION) prev = p;
        }
      } catch { /* corrupt: start over */ }
    }
    const nextFrame = {};
    if (hasOwn(prev, "frame") && isRecord(prev.frame)) {
      for (const k of Object.keys(prev.frame)) {
        if (FORBIDDEN_KEYS.has(k)) continue;
        nextFrame[k] = stripForbiddenKeys(prev.frame[k]);
      }
    }
    const cleanVal = stripForbiddenKeys(value);
    if (cleanVal === undefined) return false;
    nextFrame[key] = cleanVal;
    const next = {};
    for (const k of Object.keys(prev)) {
      if (FORBIDDEN_KEYS.has(k) || k === "v" || k === "frame") continue;
      next[k] = stripForbiddenKeys(prev[k]);
    }
    next.v = VERSION;
    next.frame = nextFrame;
    s.setItem(KEY, JSON.stringify(next));
    return true;
  } catch { return false; }
}

function fire(el, type) {
  if (!el || typeof el.dispatchEvent !== "function" || typeof Event !== "function") return;
  el.dispatchEvent(new Event(type, { bubbles: true }));
}

/** Put the saved values back into the controls. Values the new object cannot show (no such colour map, disabled mode) are skipped but stay saved. */
export function restoreFrame(doc, storage) {
  if (!doc || typeof doc !== "object") return;
  const f = readFrame(storage);
  // Mode first: the viewer keeps colour map and opacity per mode, so they must land in the mode that will be shown.
  if (hasOwn(f, "mode") && typeof f.mode === "string" && typeof doc.querySelectorAll === "function") {
    const r = Array.from(doc.querySelectorAll('input[name="v3-mode"]')).find((x) => x && x.value === f.mode);
    if (r && !r.disabled && !r.checked) { r.checked = true; fire(r, "change"); }
  }
  if (typeof doc.getElementById !== "function") return;
  for (const [id, c] of Object.entries(CONTROLS)) {
    if (!hasOwn(f, c.key)) continue;
    const el = doc.getElementById(id), v = f[c.key];
    if (!el || el.disabled || v === undefined) continue;
    if (c.text) {
      if (typeof v !== "string" || !Array.from(el.options ?? []).some((o) => o && !o.disabled && o.value === v) || el.value === v) continue;
      el.value = v;
    } else {
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      const loRaw = parseBound(el.min), hiRaw = parseBound(el.max);
      const loOk = Number.isFinite(loRaw), hiOk = Number.isFinite(hiRaw);
      const lo = loOk && hiOk ? Math.min(loRaw, hiRaw) : loRaw;
      const hi = loOk && hiOk ? Math.max(loRaw, hiRaw) : hiRaw;
      const next = Math.min(hiOk ? hi : v, Math.max(loOk ? lo : v, v));
      const cur = parseBound(el.value);
      if (Number.isFinite(cur) && cur === next) continue;
      el.value = String(next);
    }
    fire(el, c.event);
  }
}

/** Save user changes of the listed controls. `assumeTrusted` is for tests, where synthetic events are not isTrusted. */
export function installFramePrefs(doc, opts) {
  if (!doc || typeof doc.addEventListener !== "function") return () => {};
  const { storage, assumeTrusted = false } = isRecord(opts) ? opts : {};
  const onEvent = (ev) => {
    if (!ev || (!ev.isTrusted && !assumeTrusted)) return;
    const t = ev.target;
    if (!t || t.disabled) return;
    if (t.name === "v3-mode" && ev.type === "change" && t.checked && typeof t.value === "string" && t.value.length > 0) {
      saveFrame("mode", t.value, storage);
      return;
    }
    if (typeof t.id !== "string" || !hasOwn(CONTROLS, t.id)) return;
    const c = CONTROLS[t.id];
    if (ev.type !== c.event) return;
    if (c.text) {
      if (typeof t.value === "string") saveFrame(c.key, t.value, storage);
      return;
    }
    const n = parseBound(t.value);
    if (Number.isFinite(n)) saveFrame(c.key, n, storage);
  };
  doc.addEventListener("input", onEvent, true);
  doc.addEventListener("change", onEvent, true);
  return () => {
    if (typeof doc.removeEventListener !== "function") return;
    doc.removeEventListener("input", onEvent, true);
    doc.removeEventListener("change", onEvent, true);
  };
}
