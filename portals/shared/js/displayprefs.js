// Display settings of the 3D viewer controls that must survive an object switch (the viewer page reloads), a scale
// switch and a reload: colour map, opacity, gas mix, mode. Same localStorage key as ui/src/state/displayPrefs.ts, which
// owns the `host` section; this module owns `frame`. Only user events are saved, never the page's own programmatic sets.
export const KEY = "cgs.display.v1";
export const VERSION = 1;

const CONTROLS = {
  "v3-cmap": { key: "cmap", event: "change", text: true },
  "v3-op": { key: "op", event: "input" },
  "v3-gasmix": { key: "gasmix", event: "input" },
};

function store(s) { try { return s ?? localStorage; } catch { return null; } }

export function readFrame(storage) {
  try {
    const p = JSON.parse(store(storage)?.getItem(KEY) ?? "null");
    if (!p || typeof p !== "object" || p.v !== VERSION || !p.frame || typeof p.frame !== "object") return {};
    return p.frame;
  } catch { return {}; }
}

export function saveFrame(key, value, storage) {
  const s = store(storage);
  if (!s) return false;
  try {
    let prev = {};
    try { const p = JSON.parse(s.getItem(KEY) ?? "null"); if (p && p.v === VERSION) prev = p; } catch { /* corrupt: start over */ }
    s.setItem(KEY, JSON.stringify({ ...prev, v: VERSION, frame: { ...prev.frame, [key]: value } }));
    return true;
  } catch { return false; }
}

function fire(el, type) { el.dispatchEvent(new Event(type, { bubbles: true })); }

/** Put the saved values back into the controls. Values the new object cannot show (no such colour map, disabled mode) are skipped but stay saved. */
export function restoreFrame(doc, storage) {
  const f = readFrame(storage);
  // Mode first: the viewer keeps colour map and opacity per mode, so they must land in the mode that will be shown.
  if (typeof f.mode === "string") {
    const r = Array.from(doc.querySelectorAll('input[name="v3-mode"]')).find((x) => x.value === f.mode);
    if (r && !r.disabled && !r.checked) { r.checked = true; fire(r, "change"); }
  }
  for (const [id, c] of Object.entries(CONTROLS)) {
    const el = doc.getElementById(id), v = f[c.key];
    if (!el || v === undefined) continue;
    if (c.text) {
      if (typeof v !== "string" || el.disabled || !Array.from(el.options ?? []).some((o) => o.value === v) || el.value === v) continue;
      el.value = v;
    } else {
      const n = Number(v), lo = Number(el.min), hi = Number(el.max);
      if (typeof v !== "number" || !Number.isFinite(n)) continue;
      const next = Math.min(Number.isFinite(hi) ? hi : n, Math.max(Number.isFinite(lo) ? lo : n, n));
      if (Number(el.value) === next) continue;
      el.value = String(next);
    }
    fire(el, c.event);
  }
}

/** Save user changes of the listed controls. `assumeTrusted` is for tests, where synthetic events are not isTrusted. */
export function installFramePrefs(doc, { storage, assumeTrusted = false } = {}) {
  const onEvent = (ev) => {
    if (!ev.isTrusted && !assumeTrusted) return;
    const t = ev.target;
    if (t?.name === "v3-mode" && ev.type === "change" && t.checked) { saveFrame("mode", t.value, storage); return; }
    const c = t?.id && CONTROLS[t.id];
    if (!c || ev.type !== c.event) return;
    saveFrame(c.key, c.text ? t.value : Number(t.value), storage);
  };
  doc.addEventListener("input", onEvent, true);
  doc.addEventListener("change", onEvent, true);
  return () => { doc.removeEventListener("input", onEvent, true); doc.removeEventListener("change", onEvent, true); };
}
