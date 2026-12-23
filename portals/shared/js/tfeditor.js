// Transfer-function editor for the 3D viewer's volume mode (THOR, Byrohl & Nelson 2025, sec. 3.5.3 and Fig. 11).
// A compact card: one canvas with the colour field's histogram (log counts, from the loaded cube) under the transfer
// function (alpha height, colour fill), Gaussian bands (centre, width, height = alpha, colour), presets, a 2D toggle
// (value x gradient magnitude; a band then has a gradient range), shading, and the emissivity field with exponent gamma.
// The model is tf.js (state in the field's own log10 units, bake, presets, URL codec); this module is DOM only, no
// three.js: it edits a state object and reports every change; the viewer bakes the state into uTF and sets uniforms.
//
// createTfEditor({onChange}) -> editor
//   onChange(state, {commit, reason, preset})  every edit; commit = true at the end of a drag and on discrete changes;
//     reason "preset" (with the chosen name) and "reset" ask the viewer for a fresh state (it knows the field)
//   editor.el                          the <section class="v3c-card v3tf" id="v3-tf"> to insert (hidden until shown)
//   editor.set(state, ctx)             show a state; ctx = {lut (colormaps.lut of the field), field (label),
//     hist: Float32Array|null (counts per bin over state.win), hist2: {logc, vbins, gbins}|null (value x gradient),
//     emis: [{value, label}] (density fields offered as emissivity weight)}
//   editor.state                       a copy of the shown state;  editor.select(i) selects band i (-1: the ramp)
// The ramp (Default ramp, Clouds) is an editable item like a band: two handles on the canvas (low end, high end at its
// opacity), the alpha and gradient rows act on it while it is selected, and remove drops it.
import {buildTF, wPos, posW, fmtW, W_MIN, W_MAX, PRESETS, PRESET_LABELS, MAX_BANDS, TF_W, TF_H, THOR_NOTE, NELSON16_NOTE, GMAX_DEFAULT} from "./tf.js?v=20261124c";
import {pixelRatio} from "./state.js?v=20261124c";
import {sfx} from "./uisound.js?v=20261124c";

const fin = (x, fallback = 0) => { const v = Number(x); return Number.isFinite(v) ? v : fallback; };
const clamp = (x, a, b) => {
  const lo = fin(a, 0), hi = Math.max(lo, fin(b, lo)), v = Number(x);
  if (Number.isNaN(v)) return lo;
  return Math.min(hi, Math.max(lo, v));
};
const r3 = x => { const v = Number(x); if (!Number.isFinite(v)) return 0; const y = Math.round(v * 1000) / 1000; return Object.is(y, -0) ? 0 : y; };
const hex = c => {
  const arr = Array.isArray(c) || ArrayBuffer.isView(c) ? c : [143, 168, 255];
  return "#" + [0, 1, 2].map(i => clamp(Math.round(fin(arr[i], 0)), 0, 255).toString(16).padStart(2, "0")).join("");
};
const rgbOf = h => (typeof h === "string" && /^#[0-9a-f]{6}$/i.test(h))
  ? [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16))
  : [143, 168, 255];
const normWin = w => {
  if (!Array.isArray(w) || w.length < 2) return [0, 1];
  const a = fin(w[0], 0), b = fin(w[1], a + 1);
  if (b > a) return [a, b];
  if (a > b) return [b, a];
  return [a, a + 1];
};
const normGrad = g => {
  if (!Array.isArray(g) || g.length < 2) return undefined;
  const a = clamp(fin(g[0], 0), 0, 1), b = clamp(fin(g[1], 1), 0, 1);
  return a <= b ? [a, b] : [b, a];
};
const normRgb = rgb => (Array.isArray(rgb) && rgb.length >= 3)
  ? [0, 1, 2].map(i => clamp(Math.round(fin(rgb[i], 0)), 0, 255))
  : null;
const normRamp = r => {
  if (!r || typeof r !== "object") return null;
  let lo = fin(r.lo, 0), hi = fin(r.hi, lo + 0.05);
  if (hi < lo) { const tmp = lo; lo = hi; hi = tmp; }
  if (hi - lo < 0.05) hi = r3(lo + 0.05);
  const out = {lo, hi, a: clamp(fin(r.a, 0.8), 0, 1)};
  const g = normGrad(r.g);
  if (g) out.g = g;
  return out;
};
const normNum = x => {
  if (typeof x === "number") return Number.isFinite(x) ? x : NaN;
  if (typeof x === "string" && x.trim() !== "") {
    const v = Number(x);
    return Number.isFinite(v) ? v : NaN;
  }
  return NaN;
};
const normBand = b => {
  if (!b || typeof b !== "object") return null;
  const out = {c: fin(b.c, 0), w: clamp(fin(b.w, 0.1), W_MIN, W_MAX), a: clamp(fin(b.a, 0.6), 0, 1), rgb: normRgb(b.rgb)};
  const g = normGrad(b.g);
  if (g) out.g = g;
  const w0 = normNum(b.w0);
  if (Number.isFinite(w0)) out.w0 = w0;
  return out;
};
const normState = s => {
  const src = s && typeof s === "object" && !Array.isArray(s) ? s : {};
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    if (k !== "__proto__" && k !== "constructor" && k !== "prototype") out[k] = v;
  }
  if (typeof src.preset === "string" && src.preset) out.preset = src.preset;
  else delete out.preset;
  if (typeof src.field === "string" && src.field) out.field = src.field;
  else delete out.field;
  const gmax = normNum(src.gmax);
  out.gmax = Number.isFinite(gmax) && gmax > 0 ? gmax : GMAX_DEFAULT;
  out.ramp = normRamp(src.ramp);
  out.bands = Array.isArray(src.bands) ? src.bands.map(normBand).filter(Boolean) : [];
  out.twoD = !!src.twoD;
  out.shade = clamp(fin(src.shade, 0), 0, 1);
  out.emis = typeof src.emis === "string" ? src.emis : "";
  out.gamma = clamp(fin(src.gamma, 1), 0, 4);
  out.win = normWin(src.win);
  return out;
};
const copy = s => {
  try { return JSON.parse(JSON.stringify(normState(s))); }
  catch { return normState(null); }
};

/* histogram helpers for the viewer (cheap enough at cube upload): code counts of a u8 log cube (q 0 = empty), then the
   counts over a window; one code spans (vmax - vmin) / 254 dex and its count is spread over that span, so a narrow
   window shows no comb of empty bins */
export function histCodes(q, stride = 3) {
  const h = new Float64Array(256);
  if (!q || !q.length) return h;
  const step = Number.isFinite(stride) && stride >= 1 ? Math.floor(stride) : 1;
  for (let i = 0; i < q.length; i += step) {
    const v = q[i];
    if (Number.isFinite(v)) h[Math.min(255, Math.max(0, Math.floor(v)))]++;
  }
  return h;
}
export function histWindow(codes, vmin, vmax, lo, hi, nb = 128) {
  const bins = Number.isFinite(nb) && nb >= 1 ? Math.min(4096, Math.floor(nb)) : 0;
  const out = new Float32Array(bins);
  if (!codes || !bins || !Number.isFinite(vmin) || !Number.isFinite(vmax) || !(vmax > vmin) || !Number.isFinite(lo) || !Number.isFinite(hi) || !(hi > lo)) return out;
  const d = (vmax - vmin) / 254, maxQ = Math.min(256, codes.length), inv = bins / (hi - lo);
  for (let qv = 1; qv < maxQ; qv++) {
    const c = codes[qv];
    if (!Number.isFinite(c) || c <= 0) continue;
    for (let s = 0; s < 8; s++) {
      const v = vmin + (qv - 1) * d + ((s + 0.5) / 8 - 0.5) * d, b = Math.floor((v - lo) * inv);
      if (b >= 0 && b < bins) out[b] += c / 8;
    }
  }
  return out;
}

let N = 0;
export function createTfEditor({onChange = () => {}} = {}) {
  const uid = "v3tf" + (++N), el = document.createElement("section");
  el.className = "v3c-card v3tf"; el.dataset.group = "tf"; el.id = "v3-tf"; el.hidden = true;
  el.innerHTML = `<h2 id="${uid}-h">Transfer function</h2>
    <div class="v3c-row"><label for="v3-tf-preset">Preset</label><select id="v3-tf-preset" data-testid="v3-tf-preset" data-tooltip="Starting look: ramp, THOR phases, temperature shells, iso bands or clouds"></select></div>
    <div class="v3tf-plot"><canvas id="v3-tf-cv" data-testid="v3-tf-canvas" tabindex="0" role="application" aria-roledescription="transfer function editor"
      aria-labelledby="${uid}-h" aria-describedby="${uid}-help" data-tooltip="Drag a band to move it, shift-drag for width, double-click adds"></canvas>
      <div class="v3tf-ax" aria-hidden="true"><span class="lo"></span><span class="u"></span><span class="hi"></span></div></div>
    <p class="v3d-sr" id="${uid}-help">Histogram of the field (log counts) under the transfer function: height is opacity, fill is color. Drag a band or a ramp end to move it, shift-drag to change a band's width, double-click to add a band. Keys: left and right move the selected band or ramp, up and down change its opacity, plus and minus its width, page up and page down select another band or the ramp, Insert adds, Delete removes.</p>
    <p class="v3d-sr" id="v3-tf-live" role="status" aria-live="polite"></p>
    <div class="v3c-row" id="v3-tf-w-row"><label for="v3-tf-w">Width</label><input id="v3-tf-w" data-testid="v3-tf-w" type="range" min="${wPos(W_MIN)}" max="${wPos(W_MAX)}" step="0.001" data-tooltip="Width of the selected band: Gaussian sigma in dex, log scale"><output for="v3-tf-w" id="v3-tf-w-o"></output></div>
    <div class="v3c-row"><label for="v3-tf-a">Alpha</label><input id="v3-tf-a" data-testid="v3-tf-a" type="range" min="0" max="1" step="0.01" data-tooltip="Peak opacity of the selected band or ramp"><output for="v3-tf-a" id="v3-tf-a-o"></output></div>
    <div class="v3tf-bands"><input type="color" id="v3-tf-col" aria-label="Band color" data-tooltip="Color of the selected band">
      <button type="button" class="v3c-btn" id="v3-tf-add" data-testid="v3-tf-add" data-tooltip="Add a Gaussian opacity band (Insert in the editor)">+ Band</button>
      <button type="button" class="v3c-btn" id="v3-tf-del" data-testid="v3-tf-del" data-tooltip="Remove the selected band or ramp (Delete in the editor)">Remove</button>
      <button type="button" class="v3c-btn" id="v3-tf-reset" data-testid="v3-tf-reset" data-tooltip="Back to this field's default transfer function">Reset</button></div>
    <div class="v3c-sw"><label><input type="checkbox" id="v3-tf-2d" data-testid="v3-tf-2d" data-tooltip="Opacity also follows the gradient magnitude, picking out cloud edges">2D gradient</label></div>
    <div class="v3c-row" id="v3-tf-g-row" hidden><span class="lab">Gradient</span>
      <span class="v3tf-g"><input id="v3-tf-g0" type="range" min="0" max="1" step="0.01" aria-label="Gradient low" data-tooltip="Lowest gradient the selected item covers: 0 flat, 1 steepest"><input id="v3-tf-g1" type="range" min="0" max="1" step="0.01" aria-label="Gradient high" data-tooltip="Highest gradient the selected item covers: 0 flat, 1 steepest"></span><output id="v3-tf-g-o"></output></div>
    <div class="v3c-row"><label for="v3-tf-shade">Shade</label><input id="v3-tf-shade" data-testid="v3-tf-shade" type="range" min="0" max="1" step="0.05" data-tooltip="Surface shading from the gradient, lit by a headlight"><output for="v3-tf-shade" id="v3-tf-shade-o"></output></div>
    <div class="v3c-row"><label for="v3-tf-emis">Glow</label><select id="v3-tf-emis" data-testid="v3-tf-emis" data-tooltip="Dense gas glows brighter; color still shows the chosen field"></select></div>
    <div class="v3c-row"><label for="v3-tf-gamma" aria-label="gamma"><span class="gam">γ</span></label><input id="v3-tf-gamma" data-testid="v3-tf-gamma" type="range" min="0" max="3" step="0.1" data-tooltip="Brightness ∝ density^γ: 1 traces mass, 2 traces collisional emission"><output for="v3-tf-gamma" id="v3-tf-gamma-o"></output></div>`;
  const q = s => el.querySelector(s), cv = q("#v3-tf-cv"), live = q("#v3-tf-live");
  const presetSel = q("#v3-tf-preset");
  for (const p of PRESETS) { const o = document.createElement("option"); o.value = p; o.textContent = PRESET_LABELS[p] ?? p; presetSel.appendChild(o); }
  { const o = document.createElement("option"); o.value = "custom"; o.textContent = "Custom (full range)"; presetSel.appendChild(o); }
  const ac = new AbortController(), {signal} = ac;
  let disposed = false;
  let st = {preset: "ramp", ramp: null, bands: [], twoD: false, shade: 0, emis: "", gamma: 1, win: [0, 1], gmax: GMAX_DEFAULT}, ctx = {lut: null, hist: null, hist2: null, emis: [], field: ""}, sel = 0, baked = null;
  const ed = {el, get state() { return copy(st); }, set, select, redraw: () => draw()};
  const span = () => Math.max(1e-6, st.win[1] - st.win[0]), nx = v => (fin(v, st.win[0]) - st.win[0]) / span(), vx = x => st.win[0] + fin(x, 0) * span();
  const band = () => (sel >= 0 ? st.bands[sel] : null), ramp = () => (sel < 0 ? st.ramp : null), item = () => band() || ramp();
  /* selectable items: the ramp (sel -1) if any, then the bands; normSel keeps sel on an existing item */
  const items = () => [...(st.ramp ? [-1] : []), ...st.bands.map((_, i) => i)];
  function normSel() { if (sel < 0 && st.ramp) return; sel = st.bands.length ? clamp(sel, 0, st.bands.length - 1) : (st.ramp ? -1 : 0); }
  const bandCol = B => (B.rgb ? B.rgb : (() => { const L = ctx.lut, k = 4 * Math.round(clamp(nx(B.c), 0, 1) * 255); return L && L.length > k + 2 ? [L[k], L[k + 1], L[k + 2]] : [143, 168, 255]; })());

  function emit(commit, reason) {
    if (disposed) return;
    baked = null;
    if (ctx.codes && Number.isFinite(ctx.vmin) && Number.isFinite(ctx.vmax) && ctx.vmax > ctx.vmin) ctx.hist = histWindow(ctx.codes, ctx.vmin, ctx.vmax, st.win[0], st.win[1], 128);
    onChange(copy(st), {commit, reason}); syncInputs(); draw();
  }
  function custom() { st.preset = "custom"; }
  const fullMin = () => Number.isFinite(ctx.vmin) ? Math.min(ctx.vmin, st.win[0]) : st.win[0] - span();
  const fullMax = () => Number.isFinite(ctx.vmax) ? Math.max(ctx.vmax, st.win[1]) : st.win[1] + span();
  function expandToFull() {
    if (Number.isFinite(ctx.vmin) && Number.isFinite(ctx.vmax) && ctx.vmax > ctx.vmin) st.win = [r3(Math.min(st.win[0], ctx.vmin)), r3(Math.max(st.win[1], ctx.vmax))];
  }
  function set(s, c) {
    if (disposed) return;
    st = copy(s);
    if (c && typeof c === "object") ctx = {...ctx, ...c};
    normSel(); baked = null;
    const e = q("#v3-tf-emis"), list = Array.isArray(ctx.emis) ? ctx.emis.filter(o => o && typeof o === "object" && typeof o.value === "string") : [], k = list.map(o => o.value).join();
    if (e.dataset.k !== k) { e.textContent = ""; for (const o of [{value: "", label: "None"}, ...list]) { const x = document.createElement("option"); x.value = o.value; x.textContent = String(o.label ?? o.value); e.appendChild(x); } e.dataset.k = k; }
    syncInputs(); draw();
  }
  function select(i) { const L = items(); if (!L.length) return; sel = L.includes(i) ? i : L[clamp(i, 0, L.length - 1)]; syncInputs(); draw(); say(); }
  const step = d => { const L = items(); if (!L.length) return; select(L[(L.indexOf(sel) + d + L.length) % L.length]); };
  function say() { const B = band(), R = ramp();
    live.textContent = B ? `band ${sel + 1} of ${st.bands.length}: center ${B.c.toFixed(2)}, width ${fmtW(B.w)} dex, opacity ${B.a.toFixed(2)}`
      : R ? `ramp from ${R.lo.toFixed(2)} to ${R.hi.toFixed(2)}, opacity ${R.a.toFixed(2)}${st.twoD && R.g ? `, gradient ${R.g[0].toFixed(2)} to ${R.g[1].toFixed(2)}` : ""}`
      : "empty: double-click or + Band to add a band"; }
  const g2 = x => String(+(+x).toFixed(2));
  function syncInputs() { const B = band(), I = item(), has = !!B, R = !B && !!I;
    const p = q("#v3-tf-preset"); p.value = PRESETS.includes(st.preset) ? st.preset : "custom";
    p.dataset.tooltip = st.preset === "thor" ? "THOR phases: 2×10⁴ K blue, 10⁵ K orange, 3×10⁵ K red"
      : st.preset === "nelson16" ? "Nelson+16 shells: 10^4.5, 10^5, 10^5.5, 10^6 K, blue to red; widened for voxel data"
      : "Starting look: ramp, THOR phases, temperature shells, iso bands or clouds";
    p.setAttribute("aria-description", st.preset === "thor" ? THOR_NOTE : st.preset === "nelson16" ? NELSON16_NOTE : "");
    /* band-only controls (width, colour) are off for the ramp; with nothing selectable, everything but + band is off */
    for (const s of ["#v3-tf-w", "#v3-tf-col"]) q(s).disabled = !has;
    for (const s of ["#v3-tf-a", "#v3-tf-del", "#v3-tf-g0", "#v3-tf-g1"]) q(s).disabled = !I;
    q("#v3-tf-w-row").style.visibility = R ? "hidden" : "";   // space kept: the card keeps its height when the ramp is selected
    q("#v3-tf-add").disabled = st.bands.length >= MAX_BANDS;
    if (has) { q("#v3-tf-w").value = wPos(B.w); q("#v3-tf-col").value = hex(bandCol(B)); }
    if (I) { q("#v3-tf-a").value = I.a; q("#v3-tf-g0").value = I.g?.[0] ?? 0; q("#v3-tf-g1").value = I.g?.[1] ?? 1; }
    q("#v3-tf-w-o").textContent = has ? fmtW(B.w) : ""; q("#v3-tf-a-o").textContent = I ? I.a.toFixed(2) : "";
    q("#v3-tf-w").setAttribute("aria-valuetext", has ? `${fmtW(B.w)} dex` : "");
    q("#v3-tf-g-o").textContent = I ? `${g2(I.g?.[0] ?? 0)}–${g2(I.g?.[1] ?? 1)}` : "";
    q("#v3-tf-2d").checked = !!st.twoD; q("#v3-tf-g-row").hidden = !st.twoD;
    q("#v3-tf-shade").value = st.shade; q("#v3-tf-shade-o").textContent = (+st.shade).toFixed(2);
    q("#v3-tf-emis").value = st.emis || ""; q("#v3-tf-gamma").value = st.gamma; q("#v3-tf-gamma-o").textContent = (+st.gamma).toFixed(1); q("#v3-tf-gamma").disabled = !st.emis;
    for (const i of el.querySelectorAll("input[type=range]")) { const lo = fin(i.min, 0), hi = fin(i.max, 1), d = hi - lo; i.style.setProperty("--pc", (100 * clamp(d > 0 ? (fin(i.value, lo) - lo) / d : 0, 0, 1)).toFixed(2) + "%"); }
    const ax = q(".v3tf-ax"); ax.querySelector(".lo").textContent = (+st.win[0]).toFixed(1); ax.querySelector(".hi").textContent = (+st.win[1]).toFixed(1);
    const fl = ctx.field ? `log ${ctx.field}` : ""; ax.querySelector(".u").textContent = st.twoD ? `${fl}, gradient ↑` : fl; }
  function add(c = null, a = 0.6) { if (disposed || st.bands.length >= MAX_BANDS) return; custom();
    let cv0 = c === null || c === undefined ? NaN : Number(c);
    if (!Number.isFinite(cv0)) { const xs = st.bands.map(b => nx(b.c)).sort((x, y) => x - y), ends = [0, ...xs, 1]; let best = 0.5, gap = -1;
      for (let i = 1; i < ends.length; i++) if (ends[i] - ends[i - 1] > gap) { gap = ends[i] - ends[i - 1]; best = (ends[i] + ends[i - 1]) / 2; } cv0 = vx(best); }
    const B = band(); st.bands.push({c: r3(cv0), w: B ? B.w : r3(clamp(0.03 * span(), 0.02, 0.5)), a: r3(clamp(fin(a, 0.6), 0.02, 1)), rgb: null});
    sel = st.bands.length - 1; emit(true, "add"); say(); }
  function del() { if (disposed || !item()) return; custom(); if (band()) st.bands.splice(sel, 1); else st.ramp = null; sel = Math.max(0, sel - 1); normSel(); emit(true, "remove"); say(); }

  /* ---- canvas: x = value over the window, y = opacity (1D) or gradient magnitude (2D, 0 at the bottom) ---- */
  const PADT = 6, PADB = 1;
  const geom = () => { const r = cv.getBoundingClientRect(); return {w: r.width || 260, h: r.height || 100, l: r.left, t: r.top}; };
  const toY = (y, g) => PADT + (1 - y) * (g.h - PADT - PADB);
  const gmid = o => ((o.g?.[0] ?? 0) + (o.g?.[1] ?? 1)) / 2;
  const handle = B => [nx(B.c), st.twoD ? gmid(B) : B.a];
  /* the ramp's two handles: its low end (at zero opacity) and its high end (at its opacity); in 2D both at the middle of
     its gradient range */
  const rampH = R => [[nx(R.lo), st.twoD ? gmid(R) : 0], [nx(R.hi), st.twoD ? gmid(R) : R.a]];
  /* colours from the theme (canvas needs rgb numbers): resolve any CSS colour through the 2D context */
  const rgbCss = (c, css, dflt) => { c.fillStyle = dflt; c.fillStyle = css || dflt; const v = String(c.fillStyle || dflt);
    if (v[0] === "#") return rgbOf(v); const m = v.match(/[\d.]+/g); return m && m.length >= 3 ? m.slice(0, 3).map(Number) : rgbOf(dflt); };
  let tmp = null;
  function draw() {
    if (disposed || el.hidden || !cv.isConnected) return;
    const g = geom(), dpr = fin(pixelRatio(), 1) || 1, W = Math.round(g.w * dpr), H = Math.round(g.h * dpr);
    if (!W || !H || !Number.isFinite(W) || !Number.isFinite(H)) return;
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const c = cv.getContext("2d"); if (!c) return; c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, g.w, g.h);
    let ink = "#eef0f7", acc = "#8fa8ff";
    try { const cs = getComputedStyle(el); ink = cs.getPropertyValue("--ink").trim() || ink; acc = cs.getPropertyValue("--accent").trim() || acc; } catch { /* detached/headless */ }
    const ik = rgbCss(c, ink, "#eef0f7"), inkA = a => `rgba(${ik[0]},${ik[1]},${ik[2]},${a})`;
    baked ||= buildTF(st, ctx.lut, st.win);
    if (!baked || baked.length < TF_W * TF_H * 4) return;
    if (st.twoD) {
      /* 2D: the value x gradient histogram (theme ink, alpha from the log counts with a gamma stretch) under the table
         (its color at its opacity), both over the card's well (transparent pixels), band boxes on top */
      const h2 = ctx.hist2;
      const hasH2 = !!(h2 && h2.logc && Number.isFinite(h2.vbins) && h2.vbins > 0 && Number.isFinite(h2.gbins) && h2.gbins > 0);
      tmp ||= document.createElement("canvas");
      const tmpCtx = tmp.getContext ? tmp.getContext("2d") : null;
      if (tmpCtx && typeof ImageData === "function") {
        const img = new ImageData(TF_W, TF_H);
        for (let y = 0; y < TF_H; y++) for (let x = 0; x < TF_W; x++) {
          const s = 4 * ((TF_H - 1 - y) * TF_W + x), o = 4 * (y * TF_W + x), a = baked[s + 3] / 255;
          let hv = 0;
          if (hasH2) {
            const idx = Math.min(h2.gbins - 1, Math.floor((TF_H - 1 - y) / TF_H * h2.gbins)) * h2.vbins + Math.min(h2.vbins - 1, Math.floor(x / TF_W * h2.vbins));
            const raw = idx >= 0 && idx < h2.logc.length ? Number(h2.logc[idx]) : 0;
            hv = Number.isFinite(raw) && raw > 0 ? raw : 0;
          }
          const ah = hv > 0 ? 0.08 + 0.5 * Math.pow(hv, 0.6) : 0, A = a + ah * (1 - a);
          for (let k = 0; k < 3; k++) img.data[o + k] = A > 0 ? (a * baked[s + k] + ah * (1 - a) * ik[k]) / A : 0;
          img.data[o + 3] = Math.round(255 * clamp(A, 0, 1));
        }
        tmp.width = TF_W; tmp.height = TF_H; tmpCtx.putImageData(img, 0, 0);
        c.imageSmoothingEnabled = true; c.drawImage(tmp, 0, PADT, g.w, g.h - PADT - PADB);
      }
      st.bands.forEach((B, i) => { c.strokeStyle = i === sel ? acc : inkA(0.6); c.lineWidth = i === sel ? 1.5 : 1;
        const x0 = clamp(nx(B.c - 2 * B.w), 0, 1) * g.w, x1 = clamp(nx(B.c + 2 * B.w), 0, 1) * g.w, y0 = toY(B.g?.[1] ?? 1, g), y1 = toY(B.g?.[0] ?? 0, g);
        c.strokeRect(x0 + 0.5, y0 + 0.5, Math.max(0, x1 - x0 - 1), Math.max(0, y1 - y0 - 1)); });
    } else {
      /* 1D: histogram, then the colour fill under the opacity curve (row 0 of the baked table), then the curve */
      const h = ctx.hist; if (h && h.length) { let m = 0; const L = Array.from(h, v => (Number.isFinite(v) && v > 0 ? Math.log1p(v) : 0)); for (const v of L) m = Math.max(m, v);
        c.fillStyle = inkA(0.16); const bw = g.w / L.length;
        for (let i = 0; i < L.length; i++) if (L[i] > 0) { const y = toY(L[i] / (m || 1), g); c.fillRect(i * bw, y, Math.max(1, bw - 0.4), g.h - PADB - y); } }
      for (let i = 0; i < TF_W; i++) { const o = 4 * i, a = baked[o + 3] / 255; if (a <= 0.002) continue;
        c.fillStyle = `rgba(${baked[o]},${baked[o + 1]},${baked[o + 2]},0.78)`; c.fillRect(i / TF_W * g.w, toY(a, g), g.w / TF_W + 0.6, toY(0, g) - toY(a, g)); }
      c.strokeStyle = ink; c.lineWidth = 1.25; c.beginPath();
      for (let i = 0; i < TF_W; i++) { const x = (i + 0.5) / TF_W * g.w, y = toY(baked[4 * i + 3] / 255, g); if (i) c.lineTo(x, y); else c.moveTo(x, y); } c.stroke(); }
    if (!st.bands.length && !st.ramp) { c.fillStyle = inkA(0.55); c.font = "11px ui-monospace, Menlo, monospace"; c.textAlign = "center"; c.textBaseline = "middle";
      c.fillText("Double-click or + Band", g.w / 2, g.h / 2); }
    if (st.ramp) rampH(st.ramp).forEach(([hx, hy], k) => { if (!Number.isFinite(hx) || !Number.isFinite(hy) || hx < -0.02 || hx > 1.02) return; const on = sel < 0, s = on ? 9 : 7.5;
      const x = clamp(clamp(hx, 0, 1) * g.w, s / 2 + 1, g.w - s / 2 - 1), y = clamp(toY(hy, g), s / 2 + 1, g.h - s / 2 - 1);
      c.fillStyle = k ? inkA(0.95) : inkA(0.45); c.fillRect(x - s / 2, y - s / 2, s, s);
      c.lineWidth = on ? 2 : 1.25; c.strokeStyle = on ? acc : "rgba(10,13,24,0.9)"; c.strokeRect(x - s / 2, y - s / 2, s, s);
      if (on && k && document.activeElement === cv) { c.strokeStyle = acc; c.lineWidth = 1; c.strokeRect(x - 8, y - 8, 16, 16); } });
    st.bands.forEach((B, i) => { const [hx, hy] = handle(B); if (!Number.isFinite(hx) || !Number.isFinite(hy) || hx < -0.02 || hx > 1.02) return; const x = clamp(hx, 0, 1) * g.w, y = toY(hy, g);
      c.beginPath(); c.arc(x, y, i === sel ? 5.5 : 4.5, 0, 2 * Math.PI); c.fillStyle = hex(bandCol(B)); c.fill();
      c.lineWidth = i === sel ? 2 : 1.25; c.strokeStyle = i === sel ? acc : "rgba(10,13,24,0.9)"; c.stroke();
      if (i === sel && document.activeElement === cv) { c.beginPath(); c.arc(x, y, 9, 0, 2 * Math.PI); c.strokeStyle = acc; c.lineWidth = 1; c.stroke(); } });
  }
  /* the item under the pointer: a band index, or -1 for the ramp (with end k 0 low / 1 high), or null */
  function hit(ev) { const g = geom(); let best = null, d0 = 12;
    const at = (hx, hy) => Math.hypot(ev.clientX - g.l - clamp(clamp(hx, 0, 1) * g.w, 5, g.w - 5), ev.clientY - g.t - clamp(toY(hy, g), 5, g.h - 5));
    if (st.ramp) rampH(st.ramp).forEach(([hx, hy], k) => { const d = at(hx, hy); if (d < d0) { d0 = d; best = {i: -1, k}; } });
    st.bands.forEach((B, i) => { const [hx, hy] = handle(B), d = at(hx, hy); if (d < d0) { d0 = d; best = {i, k: 0}; } });
    return best; }
  let drag = null;
  cv.addEventListener("pointerdown", ev => { if (disposed || ev.button !== 0 || !Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return; const h = hit(ev);
    if (!h) {
      drag = {pan: true, pointerId: ev.pointerId, x: ev.clientX, y: ev.clientY, win: st.win.slice(), span: span(), geo: geom(), moved: false};
      try { cv.setPointerCapture(ev.pointerId); } catch { /* synthetic events */ }
      ev.preventDefault(); cv.focus({preventScroll: true}); return;
    }
    sel = h.i; const B = item(); if (!B) return; drag = {pointerId: ev.pointerId, x: ev.clientX, y: ev.clientY, k: h.k, c: B.c, w: B.w, lo: B.lo, hi: B.hi, a: B.a, g: (B.g || [0, 1]).slice(), win: st.win.slice(), span: span(), shift: ev.shiftKey, geo: geom(), moved: false};
    try { cv.setPointerCapture(ev.pointerId); } catch { /* synthetic events */ }
    ev.preventDefault(); cv.focus({preventScroll: true}); syncInputs(); draw(); say(); }, {signal});
  const gShift = (g0, d) => { const a = clamp(Math.min(fin(g0?.[0], 0), fin(g0?.[1], 1)), 0, 1), b = clamp(Math.max(fin(g0?.[0], 0), fin(g0?.[1], 1)), 0, 1), s = b - a, m = clamp((a + b) / 2 + fin(d, 0), s / 2, 1 - s / 2); return [r3(m - s / 2), r3(m + s / 2)]; };
  cv.addEventListener("pointermove", ev => { if (!drag) { cv.style.cursor = hit(ev) ? "grab" : "ew-resize"; return; }
    if (disposed || !Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
    const G = drag.geo, gh = G.h - PADT - PADB; if (!(G.w > 0) || !(gh > 0)) return;
    const dx = (ev.clientX - drag.x) / G.w, dy = -(ev.clientY - drag.y) / gh;
    if (drag.pan) {
      if (Math.abs(ev.clientX - drag.x) < 2) return;
      custom(); drag.moved = true;
      const fmin = fullMin(), fmax = fullMax(), sp = drag.span;
      let w0 = drag.win[0] - dx * sp, w1 = drag.win[1] - dx * sp;
      if (w0 < fmin) { w0 = fmin; w1 = Math.min(fmax, w0 + sp); }
      if (w1 > fmax) { w1 = fmax; w0 = Math.max(fmin, w1 - sp); }
      if (w1 > w0 + 0.1) { st.win = [r3(w0), r3(w1)]; emit(false, "drag"); }
      return;
    }
    const B = item(); if (!B) return; custom(); drag.moved = true;
    const fmin = fullMin(), fmax = fullMax(), sp = drag.span;
    if (ramp()) { /* ramp ends: x moves that end (kept 0.05 dex apart); y: the high end's opacity (1D) or the gradient range (2D) */
      if (drag.k) { B.hi = r3(clamp(drag.hi + dx * sp, B.lo + 0.05, fmax)); if (B.hi > st.win[1]) st.win[1] = r3(Math.min(fmax, B.hi)); }
      else { B.lo = r3(clamp(drag.lo + dx * sp, fmin, B.hi - 0.05)); if (B.lo < st.win[0]) st.win[0] = r3(Math.max(fmin, B.lo)); }
      if (st.twoD) { if (B.g || Math.abs(dy) > 0.01) B.g = gShift(drag.g, dy); } else if (drag.k) B.a = r3(clamp(drag.a + dy, 0, 1)); }
    else if (drag.shift) B.w = r3(clamp(drag.w * Math.exp(3 * dx), 0.01, 2));
    else { B.c = r3(clamp(drag.c + dx * sp, fmin, fmax));
      if (B.c - B.w < st.win[0]) st.win[0] = r3(Math.max(fmin, Math.min(st.win[0], B.c - B.w)));
      if (B.c + B.w > st.win[1]) st.win[1] = r3(Math.min(fmax, Math.max(st.win[1], B.c + B.w)));
      if (st.twoD) B.g = gShift(drag.g, dy);
      else B.a = r3(clamp(drag.a + dy, 0, 1)); }
    emit(false, "drag"); }, {signal});
  cv.addEventListener("wheel", ev => {
    if (disposed || !Number.isFinite(ev.deltaY) || !Number.isFinite(ev.clientX)) return;
    const fmin = fullMin(), fmax = fullMax(), maxSp = Math.max(0.4, fmax - fmin);
    const g = geom(), x = clamp((ev.clientX - g.l) / Math.max(1, g.w), 0, 1), anchor = vx(x);
    const factor = Math.exp(clamp(ev.deltaY, -120, 120) * 0.0025), newSp = clamp(span() * factor, 0.3, maxSp);
    let w0 = anchor - x * newSp, w1 = w0 + newSp;
    if (w0 < fmin) { w0 = fmin; w1 = Math.min(fmax, w0 + newSp); }
    if (w1 > fmax) { w1 = fmax; w0 = Math.max(fmin, w1 - newSp); }
    if (w1 > w0 + 0.1 && (Math.abs(w0 - st.win[0]) > 1e-3 || Math.abs(w1 - st.win[1]) > 1e-3)) {
      ev.preventDefault(); custom(); st.win = [r3(w0), r3(w1)]; emit(true, "wheel");
    }
  }, {passive: false, signal});
  const end = () => { if (!drag) return; const m = drag.moved; drag = null; if (m && !disposed) { emit(true, "drag"); say(); } };
  cv.addEventListener("pointerup", end, {signal}); cv.addEventListener("pointercancel", end, {signal}); cv.addEventListener("lostpointercapture", end, {signal});
  cv.addEventListener("dblclick", ev => { if (disposed || hit(ev)) return; const g = geom(), gh = g.h - PADT - PADB; if (!(g.w > 0) || !(gh > 0)) return;
    const x = clamp((ev.clientX - g.l) / g.w, 0, 1), y = clamp(1 - (ev.clientY - g.t - PADT) / gh, 0, 1);
    add(vx(x), st.twoD ? 0.6 : Math.max(0.1, y)); }, {signal});
  cv.addEventListener("focus", () => { draw(); say(); }, {signal}); cv.addEventListener("blur", () => draw(), {signal});
  cv.addEventListener("keydown", ev => {
    if (disposed || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const k = ev.key, B = item(), R = !!ramp(), dv = (ev.shiftKey ? 0.05 : 0.01) * span();
    if (k === "PageDown" || k === "]") step(1);
    else if (k === "PageUp" || k === "[") step(-1);
    else if (k === "Insert" || k === "n" || k === "N") add();
    else if (!B) { if (k === "Enter" || k === " ") add(); else return; }
    else if (k === "ArrowLeft" || k === "ArrowRight") { custom(); const d = k === "ArrowLeft" ? -dv : dv, fmin = fullMin(), fmax = fullMax();
      if (R) {
        const w = Math.max(0.05, B.hi - B.lo);
        let lo = clamp(B.lo + d, fmin, Math.max(fmin, fmax - w));
        let hi = clamp(lo + w, lo + 0.05, fmax);
        B.lo = r3(lo); B.hi = r3(hi);
        if (B.lo < st.win[0]) st.win[0] = r3(Math.max(fmin, B.lo));
        if (B.hi > st.win[1]) st.win[1] = r3(Math.min(fmax, B.hi));
      } else { B.c = r3(clamp(B.c + d, fmin, fmax));
        if (B.c - B.w < st.win[0]) st.win[0] = r3(Math.max(fmin, B.c - B.w));
        if (B.c + B.w > st.win[1]) st.win[1] = r3(Math.min(fmax, B.c + B.w)); } emit(true, "key"); say(); }
    else if (k === "ArrowUp" || k === "ArrowDown") { custom(); const d = (k === "ArrowUp" ? 1 : -1) * (ev.shiftKey ? 0.1 : 0.05);
      if (st.twoD && ev.shiftKey) B.g = gShift(B.g || [0, 1], d / 2);
      else B.a = r3(clamp(B.a + d, 0, 1)); emit(true, "key"); say(); }
    else if (k === "+" || k === "=" || k === "-" || k === "_") { custom(); const f = k === "+" || k === "=" ? 1.15 : 1 / 1.15;
      if (R) {
        const fmin = fullMin(), fmax = fullMax(), m = (B.lo + B.hi) / 2, maxH = Math.max(0.025, (fmax - fmin) / 2);
        const h = clamp((B.hi - B.lo) / 2 * f, 0.025, maxH);
        let lo = clamp(m - h, fmin, Math.max(fmin, fmax - 0.05));
        let hi = clamp(m + h, Math.min(fmax, lo + 0.05), fmax);
        if (hi - lo < 0.05 && fmax - fmin >= 0.05) { if (hi >= fmax) lo = fmax - 0.05; else hi = lo + 0.05; }
        B.lo = r3(lo); B.hi = r3(hi);
        if (B.lo < st.win[0]) st.win[0] = r3(Math.max(fmin, B.lo));
        if (B.hi > st.win[1]) st.win[1] = r3(Math.min(fmax, B.hi));
      } else B.w = r3(clamp(B.w * f, 0.01, 2));
      emit(true, "key"); say(); }
    else if (k === "Delete" || k === "Backspace") del();
    else return;
    ev.preventDefault(); ev.stopPropagation(); }, {signal});

  /* ---- inputs ---- */
  q("#v3-tf-preset").addEventListener("change", ev => {
    if (disposed) return;
    sfx("select");
    if (ev.target.value === "custom") { custom(); expandToFull(); if (!st.bands.length && !st.ramp) add(); else emit(true, "input"); return; }
    sel = 0; onChange(copy(st), {commit: true, reason: "preset", preset: ev.target.value});
  }, {signal});
  q("#v3-tf-reset").addEventListener("click", () => { if (disposed) return; sel = 0; onChange(copy(st), {commit: true, reason: "reset"}); }, {signal});
  q("#v3-tf-add").addEventListener("click", () => add(), {signal});
  q("#v3-tf-del").addEventListener("click", () => del(), {signal});
  /* bandIn: a band-only control; itemIn: acts on the selected band or the ramp */
  const onIn = (s, get, f) => { q(s).addEventListener("input", ev => { if (disposed) return; const B = get(); if (!B) return; custom(); f(B, ev.target.value); emit(false, "input"); }, {signal});
    q(s).addEventListener("change", () => { if (!disposed && get()) emit(true, "input"); }, {signal}); };
  const bandIn = (s, f) => onIn(s, band, f), itemIn = (s, f) => onIn(s, item, f);
  bandIn("#v3-tf-w", (B, v) => { B.w = posW(fin(v, wPos(B.w))); });
  itemIn("#v3-tf-a", (B, v) => { B.a = r3(clamp(v, 0, 1)); });
  bandIn("#v3-tf-col", (B, v) => { if (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)) B.rgb = rgbOf(v); });
  itemIn("#v3-tf-g0", (B, v) => { const g = B.g || [0, 1]; const g1 = clamp(g[1], 0, 1); B.g = [r3(clamp(Math.min(+v, g1 - 0.02), 0, g1)), r3(g1)]; });
  itemIn("#v3-tf-g1", (B, v) => { const g = B.g || [0, 1]; const g0 = clamp(g[0], 0, 1); B.g = [r3(g0), r3(clamp(Math.max(+v, g0 + 0.02), g0, 1))]; });
  q("#v3-tf-2d").addEventListener("change", ev => { if (disposed) return; st.twoD = ev.target.checked; custom(); emit(true, "2d"); }, {signal});
  q("#v3-tf-shade").addEventListener("input", ev => { if (disposed) return; st.shade = r3(clamp(ev.target.value, 0, 1)); emit(false, "shade"); }, {signal});
  q("#v3-tf-shade").addEventListener("change", () => { if (!disposed) emit(true, "shade"); }, {signal});
  q("#v3-tf-emis").addEventListener("change", ev => { if (disposed) return; st.emis = String(ev.target.value || ""); emit(true, "emis"); }, {signal});
  q("#v3-tf-gamma").addEventListener("input", ev => { if (disposed) return; st.gamma = r3(clamp(ev.target.value, 0, 3)); emit(false, "gamma"); }, {signal});
  q("#v3-tf-gamma").addEventListener("change", () => { if (!disposed) emit(true, "gamma"); }, {signal});
  let ro = null;
  if (globalThis.ResizeObserver) {
    ro = new ResizeObserver(() => draw());
    ro.observe(cv);
  }
  ed.dispose = () => {
    if (disposed) return;
    disposed = true;
    ac.abort();
    ro?.disconnect();
    ro = null;
    if (drag && drag.pointerId != null) {
      try { cv.releasePointerCapture?.(drag.pointerId); } catch { /* not captured */ }
    }
    drag = null;
    baked = null;
    tmp = null;
  };
  return ed;
}
