// Instrument and velocity controls of the TNG50 explorer (Phase-3 design §6.1, §6.3, brief C1, C2, C4): one log R
// slider per band present in the selected ions (#R-<band>-0, and #R-<band>-1 in the 2 R and 2x2 layouts), the S/N
// sliders #sn-0 and #sn-1 (log, integers 2 to 100) and the half-window #vhw (log, 10 km/s to vmax).
import {bandsOf, twoR, twoSN, rToT, tToR, snStops, snToT, vToT, tToV, SLIDER_MAX, fmtR} from "./state.js?v=20261124c";

const hasOwn = (obj, key) => obj != null && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key);
const finiteNum = v => {
  if (v === null || v === undefined || v === "" || typeof v === "boolean" || typeof v === "symbol") return null;
  if (typeof v === "object") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/* one line of help per R slider; the EUV band says it is seen only redshifted (its band note) */
function rTip(key, B, k) {
  const label = typeof B?.label === "string" && B.label ? B.label : key;
  return key === "euv" ? `Resolving power${k ? " " + k : ""} R = λ/Δλ for EUV lines, observable only redshifted`
    : `Resolving power${k ? " " + k : ""} R = λ/Δλ for ${label} lines; line-spread FWHM = c/R`;
}

/* els: {rsliders, sn: [input, input], snOut: [out, out], sn1wrap, vhw, vhwOut}; ctx: {S, reg, vmax(), onChange(kind)} */
export function createInstrument(els, ctx) {
  const safeEls = els && typeof els === "object" ? els : {};
  const safeCtx = ctx && typeof ctx === "object" ? ctx : {};
  const reg = safeCtx.reg && typeof safeCtx.reg === "object" ? safeCtx.reg : {};
  const rawMin = finiteNum(reg?.SNR?.min);
  const rawMax = finiteNum(reg?.SNR?.max);
  const snMin = rawMin !== null && rawMin > 0 ? rawMin : 2;
  const snMax = rawMax !== null && rawMax >= snMin ? rawMax : Math.max(snMin, 100);
  const computedStops = snStops(snMin, snMax);
  const STOPS = Array.isArray(computedStops) && computedStops.length > 0 ? computedStops : [Math.round(snMin)];
  const snInputs = Array.isArray(safeEls.sn) ? safeEls.sn : [];
  const snOuts = Array.isArray(safeEls.snOut) ? safeEls.snOut : [];
  const getDoc = () => safeEls.rsliders?.ownerDocument || (typeof document !== "undefined" ? document : null);
  const rListeners = [];
  const staticListeners = [];

  const bind = (list, el, type, fn) => {
    if (!el || typeof el.addEventListener !== "function") return;
    el.addEventListener(type, fn);
    list.push([el, type, fn]);
  };
  const unbindAll = list => {
    while (list.length > 0) {
      const [el, type, fn] = list.pop();
      el?.removeEventListener?.(type, fn);
    }
  };
  const emitChange = kind => {
    if (typeof safeCtx.onChange === "function") safeCtx.onChange(kind);
  };
  const readSlot = inp => {
    if (!inp) return null;
    const ds = inp.dataset;
    let b = ds && typeof ds.band === "string" ? ds.band : "";
    let idxStr = ds && typeof ds.slot === "string" ? ds.slot : "";
    if (!b && typeof inp.id === "string") {
      const m = /^R-(.+)-([01])$/.exec(inp.id);
      if (m) { b = m[1]; idxStr = m[2]; }
    }
    const idx = idxStr === "0" ? 0 : idxStr === "1" ? 1 : -1;
    if (!b || idx < 0) return null;
    if (!hasOwn(reg?.BANDS, b) || !reg.BANDS[b]?.R) return null;
    return {b, idx};
  };
  const rRangeValid = range => {
    const lo = finiteNum(range?.min);
    const hi = finiteNum(range?.max);
    return lo !== null && hi !== null && lo > 0 && hi > lo;
  };
  const fill = inp => {
    if (!inp?.style || typeof inp.style.setProperty !== "function") return;
    const min = finiteNum(inp.min) ?? 0;
    const max = finiteNum(inp.max) ?? 100;
    const val = finiteNum(inp.value);
    const pc = val === null ? 0 : clamp(((val - min) / (max - min || 1)) * 100, 0, 100);
    inp.style.setProperty("--pc", pc + "%");
  };
  /* B_fix F4: each slider announces its value (aria-valuetext), not the slider index */
  const vt = (inp, t) => { if (inp && typeof inp.setAttribute === "function") inp.setAttribute("aria-valuetext", String(t)); };
  const rInputs = () => (safeEls.rsliders && typeof safeEls.rsliders.querySelectorAll === "function"
    ? safeEls.rsliders.querySelectorAll("input") : []);
  let built = "";

  function build() {
    const S = safeCtx.S;
    if (!S || typeof S !== "object") return;
    if (safeEls.rsliders && reg.BANDS) {
      const ions = Array.isArray(S.ions) ? S.ions : [];
      const bands = (Array.isArray(reg.BAND_KEYS) && reg.ION ? bandsOf(reg, ions) : [])
        .filter(b => hasOwn(reg.BANDS, b) && reg.BANDS[b]?.R);
      const two = twoR(S.layout), sig = bands.join(",") + "|" + two;
      if (sig !== built) {
        built = sig;
        unbindAll(rListeners);
        const doc = getDoc();
        safeEls.rsliders.textContent = "";
        if (doc && typeof doc.createElement === "function") {
          for (const b of bands) {
            const B = reg.BANDS[b];
            const bLabel = typeof B.label === "string" && B.label ? B.label : b;
            for (const i of (two ? [0, 1] : [0])) {
              const id = `R-${b}-${i}`;
              const label = doc.createElement("label");
              label.className = "ctl";
              const span = doc.createElement("span");
              span.className = "k";
              span.appendChild(typeof doc.createTextNode === "function" ? doc.createTextNode("R") : "R");
              if (two) {
                const sub = doc.createElement("sub");
                sub.textContent = String(i + 1);
                span.appendChild(sub);
              }
              span.appendChild(typeof doc.createTextNode === "function" ? doc.createTextNode(" ") : " ");
              const em = doc.createElement("em");
              em.textContent = bLabel;
              span.appendChild(em);

              const inp = doc.createElement("input");
              inp.type = "range";
              inp.id = id;
              inp.setAttribute("data-testid", id);
              inp.setAttribute("data-band", b);
              inp.setAttribute("data-slot", String(i));
              if (inp.dataset) {
                inp.dataset.band = b;
                inp.dataset.slot = String(i);
              }
              inp.min = "0";
              inp.max = String(SLIDER_MAX);
              inp.step = "1";
              inp.setAttribute("aria-label", `R ${bLabel}${two ? " " + (i + 1) : ""}`);
              inp.setAttribute("data-tip", rTip(b, B, two ? i + 1 : 0));

              const out = doc.createElement("output");
              out.id = `${id}-out`;
              out.setAttribute("for", id);

              label.appendChild(span);
              label.appendChild(inp);
              label.appendChild(out);
              safeEls.rsliders.appendChild(label);

              bind(rListeners, inp, "input", () => {
                const slot = readSlot(inp);
                const curS = safeCtx.S;
                if (!slot || !hasOwn(curS?.R, slot.b) || !Array.isArray(curS.R[slot.b])) return;
                const range = reg.BANDS[slot.b].R;
                if (!rRangeValid(range)) return;
                const tv = clamp(finiteNum(inp.value) ?? 0, 0, SLIDER_MAX);
                curS.R[slot.b][slot.idx] = tToR(range, tv);
                syncR(inp);
                emitChange("R");
              });
            }
          }
        }
      }
    }
    if (safeEls.sn1wrap) safeEls.sn1wrap.hidden = !twoSN(S.layout);
    sync();
  }

  function syncR(inp) {
    const slot = readSlot(inp);
    const curS = safeCtx.S;
    if (!slot || !hasOwn(curS?.R, slot.b) || !Array.isArray(curS.R[slot.b])) return;
    const val = curS.R[slot.b][slot.idx];
    const t = typeof val === "number" && Number.isFinite(val) ? fmtR(val) : "–";
    const out = getDoc()?.getElementById?.(`${inp.id}-out`);
    if (out) out.textContent = t;
    vt(inp, `R ${t}`);
    fill(inp);
  }

  function sync() {
    const S = safeCtx.S;
    if (!S || typeof S !== "object") return;
    for (const inp of rInputs()) {
      const slot = readSlot(inp);
      if (!slot || !hasOwn(S.R, slot.b) || !Array.isArray(S.R[slot.b])) continue;
      const range = reg.BANDS[slot.b].R;
      const val = S.R[slot.b][slot.idx];
      if (rRangeValid(range) && typeof val === "number" && Number.isFinite(val) && val > 0) {
        inp.value = clamp(rToT(range, val), 0, SLIDER_MAX);
      } else {
        inp.value = 0;
      }
      syncR(inp);
    }
    snInputs.forEach((inp, i) => {
      if (!inp) return;
      const raw = Array.isArray(S.sn) ? S.sn[i] : undefined;
      const snVal = typeof raw === "number" && Number.isFinite(raw) ? raw : STOPS[0];
      const idx = clamp(snToT(STOPS, snVal), 0, STOPS.length - 1);
      inp.value = idx;
      if (snOuts[i]) snOuts[i].textContent = String(snVal);
      vt(inp, `S/N ${snVal}`);
      fill(inp);
    });
    syncV();
  }

  function syncV() {
    if (!safeEls.vhw) return;
    const vm = typeof safeCtx.vmax === "function" ? finiteNum(safeCtx.vmax()) : null;
    if (vm === null || vm <= 0) return;
    const rawV = finiteNum(safeCtx.S?.vhw);
    const vhw = rawV !== null && rawV > 0 ? rawV : 0;
    safeEls.vhw.value = vhw > 0 ? clamp(vToT(vhw, vm), 0, SLIDER_MAX) : 0;
    if (safeEls.vhwOut) safeEls.vhwOut.textContent = "±" + vhw;
    vt(safeEls.vhw, `±${vhw} km/s`);
    fill(safeEls.vhw);
  }

  snInputs.forEach((inp, i) => {
    if (!inp) return;
    inp.min = 0;
    inp.max = STOPS.length - 1;
    inp.step = 1;
    bind(staticListeners, inp, "input", () => {
      const curS = safeCtx.S;
      if (!curS || !Array.isArray(curS.sn)) return;
      const idx = clamp(Math.round(finiteNum(inp.value) ?? 0), 0, STOPS.length - 1);
      const val = STOPS[idx];
      curS.sn[i] = val;
      if (snOuts[i]) snOuts[i].textContent = String(val);
      vt(inp, `S/N ${val}`);
      fill(inp);
      emitChange("sn");
    });
  });

  if (safeEls.vhw) {
    safeEls.vhw.min = 0;
    safeEls.vhw.max = SLIDER_MAX;
    safeEls.vhw.step = 1;
    bind(staticListeners, safeEls.vhw, "input", () => {
      const curS = safeCtx.S;
      const vm = typeof safeCtx.vmax === "function" ? finiteNum(safeCtx.vmax()) : null;
      if (!curS || vm === null || vm <= 0) return;
      const tv = clamp(finiteNum(safeEls.vhw.value) ?? 0, 0, SLIDER_MAX);
      curS.vhw = tToV(tv, vm);
      emitChange("vhw");
    });
  }

  function destroy() {
    unbindAll(rListeners);
    unbindAll(staticListeners);
  }

  return {build, sync, syncV, fill, STOPS, destroy};
}
