// Liquid navbar effect adapted from Nimbus UI Liquid Navbar (Waterline) by guglielmogiannattasio.it
// CSS-only port for the Spectra | 3D tab switch (no WebGL, so it never competes with the 3D ray-marcher for GPU
// memory). A single aria-hidden span behind the tabs is the drop. Its leading edge follows the stiff lead spring
// (k 210, c 25) and its trailing edge the soft tail spring (k 72, c 13, 70 ms late), both as CSS linear() curves in
// page.css, so the drop stretches towards the new tab and gathers up behind it; it squashes vertically while moving
// and leaves a faint ripple ring when it settles. The tabs' own behaviour (app.js showTab, ids, keys) is untouched:
// this module only watches aria-selected and the tab sizes.
// 2026-11: the same drop runs behind the radio segmented controls (initLiquidSeg: Layout, the 3D Field Gas and
// Velocity rows, 3D Render mode, chat Model), and initLiquidButtons gives the top bar's buttons a glossy hover that
// follows the pointer, a small squish on press and a ripple from the press point (CSS custom properties only).

function getDoc(node) {
  if (!node) return typeof document !== "undefined" ? document : null;
  if (node.nodeType === 9) return node;
  return node.ownerDocument || (typeof document !== "undefined" ? document : null);
}

function prefersReducedMotion(doc) {
  try {
    if (doc?.documentElement?.classList?.contains("reduced")) return true;
    const win = doc?.defaultView || (typeof window !== "undefined" ? window : null);
    const mm = typeof win?.matchMedia === "function"
      ? win.matchMedia
      : (typeof matchMedia === "function" ? matchMedia : null);
    return !!(mm && mm.call(win || globalThis, "(prefers-reduced-motion: reduce)")?.matches);
  } catch {
    return false;
  }
}

function cancelRAF(id) {
  if (id && typeof cancelAnimationFrame === "function") cancelAnimationFrame(id);
}

/* the shared drop: `items` lists the options, `isOn` picks the selected one (none selected: the drop fades out) */
function liquify(group, items, isOn) {
  if (!group || !group.children || !group.classList || typeof group.prepend !== "function") return null;
  const doc = getDoc(group);
  if (!doc || typeof doc.createElement !== "function") return null;
  for (const c of group.children) {
    if (c?.classList?.contains("ldrop")) return null;
  }
  const drop = doc.createElement("span");
  drop.className = "ldrop"; drop.setAttribute("aria-hidden", "true");
  group.prepend(drop); group.classList.add("liquid");
  let cur = null, settleT = 0, raf = 0, readyRaf1 = 0, readyRaf2 = 0, ro = null, disposed = false;   // raf: a placement is queued
  const clearMotion = () => {
    if (settleT) { clearTimeout(settleT); settleT = 0; }
    drop.classList.remove("settle", "moving");
  };
  const setPos = t => {
    if (!t || !drop.style) return;
    const left = Number.isFinite(t.offsetLeft) ? t.offsetLeft : 0;
    const width = Number.isFinite(t.offsetWidth) ? t.offsetWidth : 0;
    const gw = Number.isFinite(group.clientWidth) ? group.clientWidth : 0;
    drop.style.setProperty("--dl", left + "px");
    drop.style.setProperty("--dr", (gw - (left + width)) + "px");
  };
  const getItems = () => {
    if (typeof items !== "function") return [];
    const list = items();
    return Array.isArray(list) ? list : [];
  };
  function jump(t) {   // move without the spring (first show, resize, re-appearing after no selection, reduced motion)
    if (disposed || !t) return;
    clearMotion();
    const rd = group.classList.contains("ready");
    group.classList.remove("ready"); setPos(t); void drop.offsetWidth;
    if (rd && !disposed) group.classList.add("ready");
    drop.classList.remove("off"); cur = t;
  }
  function place(animate) {
    if (disposed) return;
    const t = getItems().find(isOn);
    if (!t) { clearMotion(); drop.classList.add("off"); cur = null; return; }
    if (!(t.offsetWidth > 0)) return;                // hidden: the ResizeObserver places it once shown
    if (!animate || !cur || drop.classList.contains("off") || prefersReducedMotion(doc)) { jump(t); return; }
    if (cur !== t) {
      if (group.dataset) group.dataset.dir = (Number.isFinite(t.offsetLeft) ? t.offsetLeft : 0) > (Number.isFinite(cur.offsetLeft) ? cur.offsetLeft : 0) ? "r" : "l";
      clearMotion(); void drop.offsetWidth; drop.classList.add("moving");
      settleT = setTimeout(() => {
        settleT = 0;
        if (disposed) return;
        drop.classList.remove("moving");
        drop.classList.add("settle");
      }, 560);
    }
    setPos(t); cur = t;
  }
  place(false);
  if (typeof requestAnimationFrame === "function") {
    readyRaf1 = requestAnimationFrame(() => {
      readyRaf1 = 0;
      if (disposed) return;
      readyRaf2 = requestAnimationFrame(() => {
        readyRaf2 = 0;
        if (!disposed) group.classList.add("ready");
      });
    });
  } else {
    queueMicrotask(() => { if (!disposed) group.classList.add("ready"); });
  }
  if (typeof ResizeObserver === "function") {
    try {
      ro = new ResizeObserver(() => {
        if (disposed) return;
        const t = getItems().find(isOn);
        if (t && t.offsetWidth > 0) jump(t);
      });
      if (typeof ro.observe === "function") {
        ro.observe(group);
        for (const b of getItems()) {
          if (!b) continue;
          try { ro.observe(b); } catch { /* ignore unobservable child */ }
        }
      }
    } catch {
      ro = null;
    }
  }
  const onAnimEnd = ev => { if (!disposed && ev?.animationName === "ldrop-ripple") drop.classList.remove("settle"); };
  drop.addEventListener("animationend", onAnimEnd);
  // one placement per burst of checked writes (a sync loop over all radios), in a microtask so a busy 3D frame loop cannot delay it
  const kick = () => { if (!raf && !disposed) { raf = 1; queueMicrotask(() => { raf = 0; if (!disposed) place(true); }); } };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    raf = 0;
    cur = null;
    if (settleT) { clearTimeout(settleT); settleT = 0; }
    cancelRAF(readyRaf1); readyRaf1 = 0;
    cancelRAF(readyRaf2); readyRaf2 = 0;
    try { ro?.disconnect?.(); } catch { /* ignore */ }
    ro = null;
    drop.removeEventListener("animationend", onAnimEnd);
    drop.remove();
    group.classList.remove("liquid", "ready");
    if (group.dataset && "dir" in group.dataset) delete group.dataset.dir;
  };
  return {drop, place, kick, dispose};
}

export function initLiquidTabs(list) {
  if (!list || typeof list.querySelectorAll !== "function") return null;
  const L = liquify(list, () => Array.from(list.querySelectorAll("[role=tab]")), b => b?.getAttribute?.("aria-selected") === "true");
  if (!L) return null;
  let mo = null;
  if (typeof MutationObserver === "function") {
    try {
      mo = new MutationObserver(() => L.place(true));
      mo.observe(list, {subtree: true, attributes: true, attributeFilter: ["aria-selected"]});
    } catch {
      mo = null;
    }
  }
  L.drop.dispose = () => {
    try { mo?.disconnect?.(); } catch { /* ignore */ }
    mo = null;
    L.dispose();
  };
  return L.drop;
}

/* Radio segmented controls (<div class="seg"><label><input type="radio"><span>...</span></label>...</div>). The user's
   picks arrive as change events (one document listener: picking a radio of the same name elsewhere, e.g. an ion in
   the 3D Field group, unchecks this row without an event of its own). The page's own syncs set input.checked, so the
   checked setter of every radio sharing a name with the row (within its radiogroup, else the document) is wrapped on
   the instance to nudge the drop. Inputs, names, ids and handlers are untouched. */
const DOC_SEGS = new Map();
const CHECKED_STATE = new WeakMap();
function getCheckedDescriptor(doc) {
  const win = doc?.defaultView || (typeof window !== "undefined" ? window : null);
  const InputCtor = win?.HTMLInputElement || (typeof HTMLInputElement === "function" ? HTMLInputElement : null);
  if (!InputCtor?.prototype) return null;
  const desc = Object.getOwnPropertyDescriptor(InputCtor.prototype, "checked");
  return desc?.get && desc?.set ? desc : null;
}
function watchChecked(i, kick, checkedDesc) {
  if (!i) return false;
  if (!i.__lqKicks) {
    const prevDesc = Object.getOwnPropertyDescriptor(i, "checked");
    if (prevDesc && (!prevDesc.configurable || (!prevDesc.get && !prevDesc.set))) return false;
    const getter = prevDesc?.get || checkedDesc.get;
    const setter = prevDesc?.set || checkedDesc.set;
    const ks = new Set();
    try {
      Object.defineProperty(i, "checked", {
        configurable: true,
        enumerable: true,
        get() { return getter.call(this); },
        set(v) { setter.call(this, v); for (const k of ks) k(); },
      });
    } catch {
      return false;
    }
    CHECKED_STATE.set(i, {prevDesc});
    i.__lqKicks = ks;
  }
  i.__lqKicks.add(kick);
  return true;
}
export function initLiquidSeg(group) {
  if (!group || typeof group.querySelectorAll !== "function") return null;
  const doc = getDoc(group);
  const labels = () => Array.from(group.querySelectorAll(":scope>label"));
  const L = liquify(group, labels, l => { const i = l?.querySelector?.("input"); return !!(i && i.checked); });
  if (!L) return null;
  let segEntry = null;
  if (doc && typeof doc.addEventListener === "function") {
    segEntry = DOC_SEGS.get(doc);
    if (!segEntry) {
      const kicks = new Set();
      const onChange = () => { for (const k of kicks) k(); };
      segEntry = {kicks, onChange};
      DOC_SEGS.set(doc, segEntry);
      doc.addEventListener("change", onChange, true);
    }
    segEntry.kicks.add(L.kick);
  }
  const watchedInputs = [];
  const checkedDesc = getCheckedDescriptor(doc);
  if (checkedDesc) {
    const scope = (typeof group.closest === "function" && group.closest("[role=radiogroup]"))
      || (typeof group.getRootNode === "function" && group.getRootNode())
      || doc;
    const names = new Set();
    for (const i of group.querySelectorAll(":scope>label>input[type=radio]")) {
      if (i?.name) names.add(i.name);
    }
    const seen = new Set();
    const watch = i => {
      if (!i || seen.has(i)) return;
      seen.add(i);
      if (watchChecked(i, L.kick, checkedDesc)) watchedInputs.push(i);
    };
    for (const i of group.querySelectorAll(":scope>label>input")) watch(i);
    if (typeof scope?.querySelectorAll === "function") {
      const hasCssEscape = typeof CSS !== "undefined" && typeof CSS.escape === "function";
      for (const n of names) {
        if (hasCssEscape) {
          for (const i of scope.querySelectorAll(`input[type=radio][name="${CSS.escape(n)}"]`)) watch(i);
        } else {
          for (const i of scope.querySelectorAll("input[type=radio]")) {
            if (i?.name === n) watch(i);
          }
        }
      }
    }
  }
  let segDisposed = false;
  const dispose = () => {
    if (segDisposed) return;
    segDisposed = true;
    if (segEntry) {
      segEntry.kicks.delete(L.kick);
      if (!segEntry.kicks.size && DOC_SEGS.get(doc) === segEntry) {
        if (typeof doc.removeEventListener === "function") {
          doc.removeEventListener("change", segEntry.onChange, true);
        }
        DOC_SEGS.delete(doc);
      }
    }
    for (const i of watchedInputs) {
      const ks = i.__lqKicks;
      if (!ks) continue;
      ks.delete(L.kick);
      if (!ks.size) {
        const st = CHECKED_STATE.get(i);
        CHECKED_STATE.delete(i);
        delete i.__lqKicks;
        if (st) {
          try {
            if (st.prevDesc) Object.defineProperty(i, "checked", st.prevDesc);
            else delete i.checked;
          } catch { /* ignore non-configurable */ }
        }
      }
    }
    watchedInputs.length = 0;
    L.dispose();
  };
  L.drop.dispose = dispose;
  return L.drop;
}

/* Glossy liquid buttons: a soft specular spot follows the pointer (--lx/--ly as percentages, so page zoom does not
   matter; one rAF per frame at most), :active squishes the button (CSS), and a press leaves a ripple from the press
   point (--rx/--ry, class lq-rip). Delegated from the document, so buttons added later (share, keys) and the Ask
   button floating outside the bar on phones are covered. Reduced motion: the CSS keeps a still gloss only. */
export const LIQUID_BTN = "#top .pbtn, #top .ib, #mobslot .pbtn, #mobslot .ib, #dock .pbtn, #chat-open";   /* #mobslot: the phone drawer holds the top bar's groups */
export function initLiquidButtons(root = typeof document !== "undefined" ? document : null) {
  if (!root || typeof root.addEventListener !== "function" || root.__liquidBtns) return;
  root.__liquidBtns = true;
  const doc = getDoc(root);
  let hot = null, pend = null, raf = 0, disposed = false;
  const pct = (b, x, y) => {
    if (!b || typeof b.getBoundingClientRect !== "function" || !Number.isFinite(x) || !Number.isFinite(y)) return ["50%", "0%"];
    const r = b.getBoundingClientRect();
    return r && Number.isFinite(r.width) && r.width > 0 && Number.isFinite(r.height) && r.height > 0
      ? [((x - r.left) / r.width * 100).toFixed(1) + "%", ((y - r.top) / r.height * 100).toFixed(1) + "%"]
      : ["50%", "0%"];
  };
  const cool = () => {
    pend = null;
    if (raf) { cancelRAF(raf); raf = 0; }
    if (hot?.classList) hot.classList.remove("lq-hot");
    hot = null;
  };
  const flush = () => {
    raf = 0;
    const p = pend;
    pend = null;
    if (disposed || !p || p.b !== hot) return;
    if (prefersReducedMotion(doc)) {
      p.b.style?.removeProperty?.("--lx");
      p.b.style?.removeProperty?.("--ly");
      p.b.classList?.add("lq-hot");
      return;
    }
    const [lx, ly] = pct(p.b, p.x, p.y);
    if (p.b.style?.setProperty) {
      p.b.style.setProperty("--lx", lx);
      p.b.style.setProperty("--ly", ly);
    }
    p.b.classList?.add("lq-hot");
  };
  const btnOf = e => (e?.target && typeof e.target.closest === "function" ? e.target.closest(LIQUID_BTN) : null);
  const onPointerMove = e => {
    if (disposed || !e || e.pointerType === "touch") return;
    const b = btnOf(e);
    if (b !== hot) { cool(); hot = b; }
    if (!b) return;
    if (prefersReducedMotion(doc)) {
      b.style?.removeProperty?.("--lx");
      b.style?.removeProperty?.("--ly");
      b.classList?.add("lq-hot");
      return;
    }
    pend = {b, x: e.clientX, y: e.clientY};
    if (!raf) {
      if (typeof requestAnimationFrame === "function") raf = requestAnimationFrame(flush);
      else flush();
    }
  };
  const onPointerOut = e => {
    if (disposed || !hot) return;
    if (!(e?.relatedTarget && typeof hot.contains === "function" && hot.contains(e.relatedTarget))) cool();
  };
  const onPointerCancel = () => { if (!disposed) cool(); };
  const onPointerDown = e => {
    if (disposed || !e) return;
    const b = btnOf(e);
    if (!b || b.disabled) return;
    if (prefersReducedMotion(doc)) {
      b.classList?.remove("lq-rip");
      return;
    }
    const [rx, ry] = pct(b, e.clientX, e.clientY);
    if (b.style?.setProperty) {
      b.style.setProperty("--rx", rx);
      b.style.setProperty("--ry", ry);
    }
    if (b.classList) {
      b.classList.remove("lq-rip");
      void b.offsetWidth;
      b.classList.add("lq-rip");
    }
  };
  const onAnimEnd = e => {
    if (!disposed && e?.animationName === "lq-ripple" && e.target?.classList) e.target.classList.remove("lq-rip");
  };
  root.addEventListener("pointermove", onPointerMove, {passive: true});
  root.addEventListener("pointerout", onPointerOut, {passive: true});
  root.addEventListener("pointercancel", onPointerCancel, {passive: true});
  root.addEventListener("pointerdown", onPointerDown, {passive: true});
  root.addEventListener("animationend", onAnimEnd, true);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cool();
    if (typeof root.removeEventListener === "function") {
      root.removeEventListener("pointermove", onPointerMove, {passive: true});
      root.removeEventListener("pointerout", onPointerOut, {passive: true});
      root.removeEventListener("pointercancel", onPointerCancel, {passive: true});
      root.removeEventListener("pointerdown", onPointerDown, {passive: true});
      root.removeEventListener("animationend", onAnimEnd, true);
    }
    delete root.__liquidBtns;
  };
  return dispose;
}
