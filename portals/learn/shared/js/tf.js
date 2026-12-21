// Transfer-function model for the 3D viewer's TF volume mode (THOR-style volume rendering, Byrohl & Nelson 2025, §3.5.3).
// Pure module (no DOM, no three.js), shared by the editor (tfeditor.js / viewer3d.js), the shader (raymarch.js reads the
// texture it builds) and the node tests (tests/js/tf_unit.mjs).
//
// Model. A TF state is
//   {ramp: null | {lo, hi, a}, bands: [{c, w, a, rgb, g}], twoD, shade, emis, gamma, win, gmax}
// with every position in the colour field's own log10 units (dex), so a band stays on its value when the window moves:
//   ramp   today's volume look: alpha = a · clamp((v − lo) / (hi − lo))², colour = colormap at that same x
//   band   a Gaussian peak: alpha = a · exp(−½ ((v − c) / w)²), colour rgb ([r, g, b] 0..255) or null = colormap at v;
//          g = [g0, g1] (normalised gradient magnitude 0..1) limits the band to that gradient range when twoD is on
//   twoD   2D TF: rows of the texture differ by gradient magnitude (else all 64 rows are equal)
//   shade  0..1 headlight shading mix (uShade); emis '' or a field key (the uW* emissivity weight) with exponent gamma
//   win    [lo, hi] TF window (uTFWin) in dex; gmax the gradient normaliser (uGradMax) in dex per voxel
// Combination per texel: alpha = min(1, Σ αᵢ); colour = Σ αᵢ cᵢ / Σ αᵢ (the alpha-weighted mean, so overlapping bands mix;
// texels with no alpha keep the colour of the nearest contribution, so linear filtering never bleeds black).
// Texture: RGBA8, TF_W = 256 (value) × TF_H = 64 (gradient), row-major from row 0 (gradient 0). Texel i of a row is the
// value x = i / 255 of the window, row j the normalised gradient magnitude j / 63; the shader samples at
// ((x·255 + 0.5) / 256, (g·63 + 0.5) / 64), i.e. exactly on texel centres at the ends.

export const TF_W = 256, TF_H = 64, MAX_BANDS = 8;
export const PRESETS = ["ramp", "thor", "nelson16", "iso", "clouds"];
export const PRESET_LABELS = {ramp: "Default ramp", thor: "Gas phases (THOR)", nelson16: "Temperature shells (Nelson+16)", iso: "Iso bands", clouds: "Clouds (2D)"};

/* THOR Fig. 11 / §5.5: three Gaussian peaks in log T at 2×10⁴ K (blue), 10⁵ K (orange) and 3×10⁵ K (red), brightness
   ("emissivity") weighted by gas density. The paper gives no widths or alpha heights, so they are our choice.
   Widths: σ = 0.1 dex for the warm and hot peaks; 0.2 dex for the cold peak, still centred at 2×10⁴ K: TNG's
   photo-heated, H I-bearing CGM gas sits near 10⁴ K (H I-weighted median log T 4.04), which a 0.1 dex peak at 2×10⁴ K
   all but missed (weight 0.09 per cell) while it lit the star-forming disk's effective-EOS gas (log T ≈ 4.35).
   Heights 0.8, 0.3, 0.15: the warm and hot, volume-filling phases are nearly transparent, so the cold clouds and the disk
   stay visible through the halo (with 0.9, 0.6, 0.45 the inner halo's hot gas hid the disk).
   Caveat: the T cube is the mass-weighted mean T per voxel, so a voxel mixing cold and hot gas reads as ~1e5 K; part of
   the 1e5 K and 3e5 K phases is this mixing at cloud edges (THOR_NOTE, shown as the preset's tooltip). */
export const THOR_NOTE = "THOR gas phases (Byrohl & Nelson 2025, arXiv:2507.11603): peaks at 2e4 K (blue), 1e5 K (orange) and 3e5 K (red), "
  + "brightness weighted by n_H. Voxel T is a mass-weighted mean, so the 1e5 and 3e5 K phases include mixing at cloud edges.";
export const THOR = {field: "T", emis: "nH", gamma: 1, win: [3.9, 6.3],
  bands: [{c: Math.log10(2e4), w: 0.2, a: 0.8, rgb: [70, 140, 255]},
          {c: 5.0, w: 0.1, a: 0.3, rgb: [255, 160, 40]},
          {c: Math.log10(3e5), w: 0.1, a: 0.15, rgb: [235, 45, 35]}]};

/* Nelson et al. 2016, MNRAS 460, 2881, Fig. 13 and §5.3 (arXiv:1503.02665): "four narrow alpha-channel gaussians at
   log T_gas [K] = {4.5, 5.0, 5.5, 6.0} with widths of σ = {6, 6, 3, 3} × 10^-3 in log K", bounds 4.4 < log T < 6.3,
   the blue-red colortable of their temperature maps (dark blue near the IGM temperature, light blue 10^5 K, yellow
   10^5.5 K). The paper ray-traces an SPH-interpolated T every 0.25 kpc; our T is a 256³ mass-weighted voxel mean stored
   in 8 bits (~0.015 dex per level) and the TF has 256 texels over the window (0.0075 dex), so the paper's σ would
   render as speckle or nothing: NELSON16.bands keep the paper's σ as w0 and render w = max(w0, NELSON16_WMIN).
   Colours: a blue-red table (dark blue, light blue, yellow, red) read at each centre. Heights are our choice (none
   given): the cool outer shells faint, the hot inner ones stronger, brightness weighted by n_H as THOR, so the shells
   read as nested surfaces and the dense disk stays visible. */
export const NELSON16_WMIN = 0.03;   /* dex: about 4 texels and 2 data levels, the narrowest shell that renders stably */
export const NELSON16_NOTE = "Temperature shells after Nelson et al. 2016 (MNRAS 460, 2881, Fig. 13): 4 Gaussians at 10^4.5, 10^5, "
  + "10^5.5 and 10^6 K, blue to red. Widths widened from the paper's 0.003 to 0.006 dex to " + NELSON16_WMIN + " dex for voxel data.";
export const NELSON16 = {field: "T", emis: "nH", gamma: 1, win: [4.4, 6.3],
  bands: [{c: 4.5, w0: 0.006, a: 0.25, rgb: [35, 65, 175]},
          {c: 5.0, w0: 0.006, a: 0.35, rgb: [100, 185, 255]},
          {c: 5.5, w0: 0.003, a: 0.5, rgb: [255, 215, 50]},
          {c: 6.0, w0: 0.003, a: 0.7, rgb: [225, 45, 35]}].map(b => ({...b, w: Math.max(b.w0, NELSON16_WMIN)}))};

const safeNum = x => {
  if (typeof x === "number") return x;
  if (x == null || typeof x === "boolean" || typeof x === "symbol") return NaN;
  try {
    if (typeof x === "string" && x.trim() === "") return NaN;
    return Number(x);
  } catch {
    return NaN;
  }
};
const toFin = x => {
  const n = safeNum(x);
  return Number.isFinite(n) ? n : NaN;
};
const isFinNum = x => Number.isFinite(safeNum(x));
const clamp01 = x => (x <= 0 || Number.isNaN(x) ? 0 : x >= 1 ? 1 : x);
const clamp255 = x => (x <= 0 || Number.isNaN(x) ? 0 : x >= 255 ? 255 : x);
const norm01 = (v, lo, hi) => {
  const span = hi - lo;
  return Number.isFinite(span)
    ? clamp01((v - lo) / Math.max(span, 1e-9))
    : clamp01((v * 0.5 - lo * 0.5) / Math.max(hi * 0.5 - lo * 0.5, 1e-9));
};

/* band width slider (tfeditor.js): log scale, slider position = log10 w over W_MIN..W_MAX dex; the state keeps w in dex */
export const W_MIN = 0.01, W_MAX = 2;
export const wPos = w => Math.log10(Math.min(W_MAX, Math.max(W_MIN, safeNum(w) || W_MIN)));
export const posW = p => { const x = safeNum(p); return Number.isNaN(x) ? W_MIN : Math.min(W_MAX, Math.max(W_MIN, Math.round(10 ** x * 1000) / 1000)); };
export const fmtW = w => { const x = toFin(w), v = Number.isFinite(x) ? x : W_MIN; return v.toFixed(v < 0.1 ? 3 : 2); };
const sstep = (a, b, x) => { if (!(b > a)) return x < a ? 0 : 1; const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const G_SOFT = 0.04;        /* soft edge of a band's gradient range (normalised units) */

/* gradient mask of a band at normalised gradient magnitude g (1 when the band has no range) */
export function gradMask(band, g) {
  if (!band || !Array.isArray(band.g) || band.g.length < 2) return 1;
  const a = toFin(band.g[0]), b = toFin(band.g[1]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 1;
  const g0 = a <= b ? a : b, g1 = a <= b ? b : a, gn = safeNum(g), gg = Number.isNaN(gn) ? 0 : gn;
  const lo = g0 <= 0 ? 1 : sstep(g0 - G_SOFT, g0 + G_SOFT, gg), hi = g1 >= 1 ? 1 : 1 - sstep(g1 - G_SOFT, g1 + G_SOFT, gg);
  return lo * hi; }

/* colormap colour at x (lut: Uint8Array(256·4) from colormaps.lut, or null = grey ramp) */
function cmapAt(lut, x) { const u = clamp01(x), i = Math.round(u * 255) * 4;
  return lut && lut.length > i + 2
    ? [clamp255(toFin(lut[i])), clamp255(toFin(lut[i + 1])), clamp255(toFin(lut[i + 2]))]
    : [255 * u, 255 * u, 255 * u]; }

/* RGBA (alpha and colour 0..1 / 0..255 floats) of the TF at log value v and normalised gradient g */
export function evalTF(state, v, g = 0, lut = null) {
  const vv = toFin(v);
  if (!state || typeof state !== "object" || !Number.isFinite(vv)) return [0, 0, 0, 0];
  let sa = 0, r = 0, gg = 0, b = 0, wr = 0, nr = 0, ng = 0, nb = 0;
  const add = (al, wt, c) => { sa += al; r += al * c[0]; gg += al * c[1]; b += al * c[2]; wr += wt; nr += wt * c[0]; ng += wt * c[1]; nb += wt * c[2]; };
  const w0 = Array.isArray(state.win) && state.win.length >= 2 ? toFin(state.win[0]) : NaN;
  const w1 = Array.isArray(state.win) && state.win.length >= 2 ? toFin(state.win[1]) : NaN;
  const hasWin = Number.isFinite(w0) && Number.isFinite(w1);
  const winLo = hasWin ? Math.min(w0, w1) : 0;
  const winHi = hasWin ? Math.max(w0, w1) : 0;
  const winSpan = winHi - winLo;
  const minBandW = hasWin ? (Number.isFinite(winSpan) ? 0.6 * winSpan / (TF_W - 1) : 1.2 * (winHi * 0.5 - winLo * 0.5) / (TF_W - 1)) : 0;
  const rp = state.ramp;
  if (rp && typeof rp === "object") {
    const rpa = clamp01(toFin(rp.a)), rlo0 = toFin(rp.lo), rhi0 = toFin(rp.hi);
    if (rpa > 0 && Number.isFinite(rlo0) && Number.isFinite(rhi0)) {
      const lo = Math.min(rlo0, rhi0), hi = Math.max(rlo0, rhi0);
      const x = norm01(vv, lo, hi), gm = state.twoD && rp.g ? gradMask(rp, g) : 1;
      add(rpa * x * x * gm, 1e-9 + x * 1e-6, cmapAt(lut, x)); } }
  for (const bd of Array.isArray(state.bands) ? state.bands : []) {
    if (!bd || typeof bd !== "object") continue;
    const bc = toFin(bd.c);
    if (!Number.isFinite(bc)) continue;
    const ba = clamp01(toFin(bd.a)), bwRaw = toFin(bd.w), bw = Number.isFinite(bwRaw) ? Math.abs(bwRaw) : 0;
    /* a band narrower than ~one texel of the window would alias (or vanish) in the 256-texel bake: σ ≥ 0.6 texel */
    const z = (vv - bc) / Math.max(bw, 1e-6, minBandW), e = Math.exp(-0.5 * z * z), gm = state.twoD ? gradMask(bd, g) : 1;
    const c = Array.isArray(bd.rgb) && bd.rgb.length >= 3
      ? [clamp255(toFin(bd.rgb[0])), clamp255(toFin(bd.rgb[1])), clamp255(toFin(bd.rgb[2]))]
      : cmapAt(lut, hasWin ? norm01(vv, winLo, winHi) : 0.5);
    /* fallback weight for empty texels: the band's Gaussian without its height, floored so the nearest band still wins */
    add(ba * e * gm, Math.max(e, 1e-300) * 1e-6 + Math.exp(-Math.min(Math.abs(z), 700)) * 1e-12, c); }
  if (sa > 1e-7) return [clamp255(r / sa), clamp255(gg / sa), clamp255(b / sa), clamp01(sa)];
  if (wr > 0) return [clamp255(nr / wr), clamp255(ng / wr), clamp255(nb / wr), 0];
  return [0, 0, 0, 0]; }

/* band list -> TF texture bytes (Uint8Array(TF_W·TF_H·4)). win defaults to state.win. A 1D state (twoD false) has
   identical rows; it is built once and copied. */
export function buildTF(state, lut = null, win = state?.win) {
  const out = new Uint8Array(TF_W * TF_H * 4);
  if (!state || typeof state !== "object") return out;
  const rawWin = Array.isArray(win) && win.length >= 2 ? win
    : (Array.isArray(state.win) && state.win.length >= 2 ? state.win : null);
  const w0 = rawWin && isFinNum(rawWin[0]) ? +rawWin[0] : 0;
  const w1 = rawWin && isFinNum(rawWin[1]) ? +rawWin[1] : 1;
  const safeWin = w0 <= w1 ? [w0, w1] : [w1, w0], wSpan = safeWin[1] - safeWin[0];
  const st = {...state, win: safeWin}, rows = state.twoD ? TF_H : 1;
  for (let j = 0; j < rows; j++) {
    const g = j / (TF_H - 1);
    for (let i = 0; i < TF_W; i++) {
      const t = i / (TF_W - 1);
      const v = Number.isFinite(wSpan) ? safeWin[0] + t * wSpan : safeWin[0] * (1 - t) + safeWin[1] * t;
      const c = evalTF(st, v, g, lut), o = (j * TF_W + i) * 4;
      out[o] = Math.round(clamp255(c[0])); out[o + 1] = Math.round(clamp255(c[1])); out[o + 2] = Math.round(clamp255(c[2])); out[o + 3] = Math.round(255 * clamp01(c[3])); } }
  if (rows === 1) for (let j = 1; j < TF_H; j++) out.copyWithin(j * TF_W * 4, 0, TF_W * 4);
  return out; }

/* presets. ctx = {field, vmin, vmax, volWin: [lo, hi] (manifest vol_window), wRef?}; returns a fresh state.
   ramp   the current volume look (ramp over the field's volume window, colormap colours)
   thor   THOR Fig. 11 (switches the colour field to T and the emissivity weight to n_H, γ = 1)
   nelson16 Nelson+16 Fig. 13 temperature shells (T field, n_H emissivity, like thor)
   iso    three narrow colormap bands at ¼, ½, ¾ of the volume window, shaded (0.6) so the iso-surfaces read in 3D
   clouds the ramp restricted to the upper ¾ of the gradient range, with shading: edges of clouds and filaments */
export function preset(name, ctx) {
  const c = ctx && typeof ctx === "object" ? ctx : {};
  const vmin = isFinNum(c.vmin) ? +c.vmin : 0, vmax = isFinNum(c.vmax) ? +c.vmax : 1;
  const win = vmin <= vmax ? [vmin, vmax] : [vmax, vmin];
  const rawVw = Array.isArray(c.volWin) && c.volWin.length >= 2 && isFinNum(c.volWin[0]) && isFinNum(c.volWin[1])
    ? [+c.volWin[0], +c.volWin[1]] : win;
  const vw = rawVw[0] <= rawVw[1] ? rawVw : [rawVw[1], rawVw[0]];
  const base = {twoD: false, shade: 0, emis: "", gamma: 1, win, gmax: GMAX_DEFAULT, bands: [], ramp: null};
  const hiT = isFinNum(c.vmin) && +c.vmin > 5.5;
  if (name === "thor") return hiT
    ? {...base, preset: "thor", field: THOR.field, win: win.slice(), emis: THOR.emis, gamma: THOR.gamma,
       bands: [{c: 7.05, w: 0.18, a: 0.75, rgb: [70, 140, 255]}, {c: 7.52, w: 0.12, a: 0.40, rgb: [255, 160, 40]}, {c: 7.85, w: 0.10, a: 0.35, rgb: [235, 45, 35]}]}
    : {...base, preset: "thor", field: THOR.field, win: THOR.win.slice(), emis: THOR.emis, gamma: THOR.gamma, bands: THOR.bands.map(b => ({...b, rgb: b.rgb.slice()}))};
  if (name === "nelson16") return hiT
    ? {...base, preset: "nelson16", field: NELSON16.field, win: win.slice(), emis: NELSON16.emis, gamma: NELSON16.gamma,
       bands: [{c: 6.85, w: 0.07, a: 0.30, rgb: [35, 65, 175]}, {c: 7.25, w: 0.07, a: 0.45, rgb: [100, 185, 255]}, {c: 7.58, w: 0.06, a: 0.55, rgb: [255, 215, 50]}, {c: 7.88, w: 0.06, a: 0.75, rgb: [225, 45, 35]}]}
    : {...base, preset: "nelson16", field: NELSON16.field, win: NELSON16.win.slice(), emis: NELSON16.emis, gamma: NELSON16.gamma,
       bands: NELSON16.bands.map(({c, w, a, rgb}) => ({c, w, a, rgb: rgb.slice()}))};
  if (name === "iso") { const s = vw[1] - vw[0];
    const isoW = Number.isFinite(s) ? (s > 0 ? 0.025 * s : W_MIN) : W_MAX;
    return {...base, preset: "iso", shade: 0.6, bands: [0.25, 0.5, 0.75].map((f, i) => ({c: Number.isFinite(s) ? vw[0] + f * s : vw[0] * (1 - f) + vw[1] * f, w: isoW, a: [0.5, 0.7, 0.9][i], rgb: null}))}; }
  if (name === "clouds") return {...base, preset: "clouds", twoD: true, shade: 0.6, ramp: {lo: vw[0], hi: vw[1], a: 1, g: [0.25, 1]}};
  return {...base, preset: "ramp", ramp: {lo: vw[0], hi: vw[1], a: 1}}; }
export const GMAX_DEFAULT = 0.5;      /* dex per voxel: |∇ log v| at which the gradient axis saturates */

/* ---- URL encoding (compact; '~' between tokens, '_' inside; all URL-safe) ----
   P<name>        a preset left unchanged (just the name; decoded through preset(name, ctx))
   R<lo>_<hi>_<a>[_<g0>_<g1>]   ramp
   B<c>_<w>_<a>_<hex|m>[_<g0>_<g1>]  band (m = colormap colour)
   D 2D on · S<shade> · E<field>_<gamma> · W<lo>_<hi> · G<gmax> */
const num = x => { const n = toFin(x); return Number.isFinite(n) ? String(+n.toFixed(3)) : "0"; };
const hex = c => c.map(x => Math.round(clamp255(toFin(x))).toString(16).padStart(2, "0")).join("");
export function encodeTF(state, ctx = null) {
  if (!state || typeof state !== "object") return "X";
  if (ctx && typeof state.preset === "string" && PRESETS.includes(state.preset) && sameState(state, preset(state.preset, ctx))) return "P" + state.preset;
  const t = [], gr = o => {
    if (!Array.isArray(o.g) || o.g.length < 2) return "";
    const g0 = toFin(o.g[0]), g1 = toFin(o.g[1]);
    return Number.isFinite(g0) && Number.isFinite(g1) ? `_${num(g0)}_${num(g1)}` : "";
  };
  if (state.ramp && typeof state.ramp === "object") {
    const rlo = toFin(state.ramp.lo), rhi = toFin(state.ramp.hi), ra = toFin(state.ramp.a);
    if (Number.isFinite(rlo) && Number.isFinite(rhi)) {
      t.push(`R${num(rlo)}_${num(rhi)}_${num(clamp01(ra))}${gr(state.ramp)}`);
    }
  }
  for (const b of Array.isArray(state.bands) ? state.bands : []) {
    if (!b || typeof b !== "object") continue;
    const bc = toFin(b.c), bw = toFin(b.w), ba = toFin(b.a);
    if (!Number.isFinite(bc) || !Number.isFinite(bw)) continue;
    const rgbOk = Array.isArray(b.rgb) && b.rgb.length >= 3 && b.rgb.slice(0, 3).every(isFinNum);
    t.push(`B${num(bc)}_${num(bw)}_${num(clamp01(ba))}_${rgbOk ? hex(b.rgb.slice(0, 3)) : "m"}${gr(b)}`);
  }
  if (state.twoD) t.push("D");
  const sh = toFin(state.shade);
  if (Number.isFinite(sh) && sh > 0) t.push("S" + num(clamp01(sh)));
  if (typeof state.emis === "string" && /^[A-Za-z][A-Za-z0-9]*$/.test(state.emis)) {
    const gm = toFin(state.gamma);
    t.push(`E${state.emis}_${num(Number.isFinite(gm) ? Math.max(0, Math.min(4, gm)) : 1)}`);
  }
  if (Array.isArray(state.win) && state.win.length >= 2) {
    const w0 = toFin(state.win[0]), w1 = toFin(state.win[1]);
    if (Number.isFinite(w0) && Number.isFinite(w1) && w1 > w0) {
      t.push(`W${num(w0)}_${num(w1)}`);
    }
  }
  const gx = toFin(state.gmax);
  if (Number.isFinite(gx) && gx > 0 && gx !== GMAX_DEFAULT) t.push("G" + num(gx));
  if (typeof state.field === "string" && /^[A-Za-z][A-Za-z0-9]*$/.test(state.field)) t.push("F" + state.field);
  return t.length ? t.join("~") : "X"; }
/* -> state, or null if s is not a valid encoding. ctx is needed for P tokens and supplies the default window. */
export function decodeTF(s, ctx = null) {
  if (typeof s !== "string" || !s) return null;
  if (s[0] === "P") { const n = s.slice(1); return PRESETS.includes(n) && ctx ? preset(n, ctx) : null; }
  const cvmin = ctx ? toFin(ctx.vmin) : NaN, cvmax = ctx ? toFin(ctx.vmax) : NaN;
  const hasCtx = Number.isFinite(cvmin) && Number.isFinite(cvmax) && cvmax > cvmin;
  const st = {twoD: false, shade: 0, emis: "", gamma: 1, win: hasCtx ? [cvmin, cvmax] : null, gmax: GMAX_DEFAULT, bands: [], ramp: null};
  const F = x => { const v = Number(x); if (x === "" || !Number.isFinite(v)) throw 0; return v; };
  const G = (p, i) => {
    if (p.length < i + 2) return null;
    const a = clamp01(F(p[i])), b = clamp01(F(p[i + 1]));
    return a <= b ? [a, b] : [b, a];
  };
  try {
    for (const tok of s.split("~")) {
      const k = tok[0], p = tok.slice(1).split("_");
      if (k === "X" && tok.length === 1) continue;
      else if (k === "R") {
        let lo = F(p[0]), hi = F(p[1]);
        if (lo > hi) [lo, hi] = [hi, lo];
        st.ramp = {lo, hi, a: clamp01(F(p[2]))};
        const g = G(p, 3); if (g) st.ramp.g = g;
      }
      else if (k === "B") { if (st.bands.length >= MAX_BANDS) continue;
        if (!(p[3] === "m" || /^[0-9a-f]{6}$/i.test(p[3] || ""))) throw 0;
        const b = {c: F(p[0]), w: Math.max(W_MIN, Math.abs(F(p[1]))), a: clamp01(F(p[2])), rgb: p[3] === "m" ? null : [0, 2, 4].map(i => parseInt(p[3].slice(i, i + 2), 16))};
        const g = G(p, 4); if (g) b.g = g; st.bands.push(b); }
      else if (k === "D" && tok.length === 1) st.twoD = true;
      else if (k === "S") st.shade = clamp01(F(p[0]));
      else if (k === "E") { if (!/^[A-Za-z][A-Za-z0-9]*$/.test(p[0] || "")) throw 0; st.emis = p[0]; st.gamma = Math.max(0, Math.min(4, F(p[1]))); }
      else if (k === "W") { const lo = F(p[0]), hi = F(p[1]); if (!(hi > lo)) throw 0; st.win = [lo, hi]; }
      else if (k === "G") { const g = F(p[0]); if (!(g > 0)) throw 0; st.gmax = g; }
      else if (k === "F") { if (!/^[A-Za-z][A-Za-z0-9]*$/.test(p[0] || "")) throw 0; st.field = p[0]; }
      else throw 0; }
  } catch { return null; }
  if (hasCtx) {
    if (st.win) {
      const lo = Math.max(cvmin, Math.min(cvmax, st.win[0]));
      const hi = Math.max(cvmin, Math.min(cvmax, st.win[1]));
      st.win = hi > lo ? [lo, hi] : [cvmin, cvmax];
    }
    if (st.ramp) {
      const lo = Math.max(cvmin, Math.min(cvmax, st.ramp.lo));
      const hi = Math.max(cvmin, Math.min(cvmax, st.ramp.hi));
      st.ramp.lo = Math.min(lo, hi);
      st.ramp.hi = Math.max(lo, hi);
    }
  }
  return st; }
/* sanitize a TF state object (e.g. from setTf API or snapshot): clamps w >= W_MIN, g in [0,1] with g[0] <= g[1],
   non-degenerate win and ramp within [ctx.vmin, ctx.vmax] when ctx is provided. */
export function sanitizeTF(state, ctx = null) {
  const safeState = state && typeof state === "object" && !Array.isArray(state) ? state : {};
  const hasCtx = Boolean(ctx && isFinNum(ctx.vmin) && isFinNum(ctx.vmax) && +ctx.vmax > +ctx.vmin);
  const vmin = hasCtx ? +ctx.vmin : -Infinity, vmax = hasCtx ? +ctx.vmax : Infinity;
  const clampV = x => Math.max(vmin, Math.min(vmax, x));
  const fixG = g => {
    if (!Array.isArray(g) || g.length < 2) return undefined;
    if (!isFinNum(g[0]) || !isFinNum(g[1])) return undefined;
    const c0 = clamp01(+g[0]), c1 = clamp01(+g[1]);
    return c0 <= c1 ? [c0, c1] : [c1, c0];
  };
  let win = hasCtx ? [+ctx.vmin, +ctx.vmax] : [-6, 0];
  if (Array.isArray(safeState.win) && safeState.win.length >= 2 && isFinNum(safeState.win[0]) && isFinNum(safeState.win[1])) {
    let w0 = +safeState.win[0], w1 = +safeState.win[1];
    if (w0 > w1) [w0, w1] = [w1, w0];
    if (hasCtx) { w0 = clampV(w0); w1 = clampV(w1); }
    const minW = hasCtx ? Math.min(0.05, vmax - vmin) : 0.05;
    if (w1 - w0 < minW) {
      w1 = hasCtx ? Math.min(vmax, w0 + minW) : w0 + minW;
      if (w1 - w0 < minW && hasCtx) w0 = Math.max(vmin, w1 - minW);
    }
    win = w1 > w0 ? [w0, w1] : (hasCtx ? [+ctx.vmin, +ctx.vmax] : [w0, w0 + 0.1]);
  }
  let ramp = null;
  if (safeState.ramp && typeof safeState.ramp === "object") {
    let lo = isFinNum(safeState.ramp.lo) ? +safeState.ramp.lo : win[0];
    let hi = isFinNum(safeState.ramp.hi) ? +safeState.ramp.hi : win[1];
    if (lo > hi) [lo, hi] = [hi, lo];
    if (hasCtx) { lo = clampV(lo); hi = clampV(hi); }
    const minR = hasCtx ? Math.min(0.05, vmax - vmin) : 0.05;
    if (hi - lo < minR) {
      hi = hasCtx ? Math.min(vmax, lo + minR) : lo + minR;
      if (hi - lo < minR && hasCtx) lo = Math.max(vmin, hi - minR);
    }
    const g = fixG(safeState.ramp.g);
    ramp = {lo, hi, a: clamp01(isFinNum(safeState.ramp.a) ? +safeState.ramp.a : 1), ...(g ? {g} : {})};
  }
  const bands = Array.isArray(safeState.bands) ? safeState.bands.filter(b => b && typeof b === "object").slice(0, MAX_BANDS).map(b => {
    const c = isFinNum(b.c) ? +b.c : (win[0] + win[1]) * 0.5;
    const w = Math.max(W_MIN, isFinNum(b.w) ? Math.abs(+b.w) : 0.1);
    const a = clamp01(isFinNum(b.a) ? +b.a : 0.8);
    const rgb = Array.isArray(b.rgb) && b.rgb.length >= 3 && b.rgb.slice(0, 3).every(isFinNum)
      ? b.rgb.slice(0, 3).map(n => Math.max(0, Math.min(255, Math.round(+n)))) : null;
    const g = fixG(b.g);
    return {c, w, a, rgb, ...(g ? {g} : {})};
  }) : [];
  return {
    ...safeState,
    twoD: Boolean(safeState.twoD),
    shade: clamp01(isFinNum(safeState.shade) ? +safeState.shade : 0),
    emis: typeof safeState.emis === "string" ? safeState.emis : "",
    gamma: Math.max(0, Math.min(4, isFinNum(safeState.gamma) ? +safeState.gamma : 1)),
    gmax: isFinNum(safeState.gmax) && +safeState.gmax > 0 ? +safeState.gmax : GMAX_DEFAULT,
    win,
    ramp,
    bands,
  };
}
function sameState(a, b) { return encodeTF({...a, preset: null}) === encodeTF({...b, preset: null}); }

/* ---- histograms of a loaded u8 log cube (q 0 = empty, q 1..255 -> log v = vmin + (q − 1)(vmax − vmin)/254) ----
   histogram: counts of the non-empty voxels in `bins` bins over win (values outside win are dropped), plus
   logc = log10(1 + count) / max (0..1, for drawing). stride subsamples voxels (1 = all). */
export function histogram(cube, vmin, vmax, win = [vmin, vmax], bins = 128, stride = 1) {
  const nb = Math.min(65536, Math.max(1, Math.floor(isFinNum(bins) ? +bins : 128)));
  const counts = new Float64Array(nb);
  if (!cube || !cube.length || !isFinNum(vmin) || !isFinNum(vmax) || !Array.isArray(win) || win.length < 2 || !isFinNum(win[0]) || !isFinNum(win[1])) {
    return {counts, logc: normLog(counts)};
  }
  const v0 = +vmin, v1 = +vmax, w0 = +win[0], w1 = +win[1];
  const step = Math.max(1, Math.floor(isFinNum(stride) ? +stride : 1));
  const qc = new Float64Array(256);
  for (let i = 0; i < cube.length; i += step) {
    const q = cube[i];
    if (q >= 1 && q <= 255) qc[q | 0]++;
  }
  const rawS = v1 - v0, s = Number.isFinite(rawS) ? rawS / 254 : (v1 / 254 - v0 / 254);
  const rawWs = w1 - w0, ws = Number.isFinite(rawWs) ? Math.max(rawWs, 1e-9) : Math.max(w1 * 0.5 - w0 * 0.5, 1e-9);
  for (let q = 1; q < 256; q++) { if (!qc[q]) continue;
    const t = (q - 1) / 254;
    const v = Number.isFinite(rawS) ? v0 + (q - 1) * s : v0 * (1 - t) + v1 * t;
    const x = Number.isFinite(rawWs) ? (v - w0) / ws : (v * 0.5 - w0 * 0.5) / ws;
    if (!(x >= 0 && x <= 1)) continue; counts[Math.min(nb - 1, Math.floor(x * nb))] += qc[q]; }
  return {counts, logc: normLog(counts)}; }
function normLog(c) { let m = 0; const o = new Float64Array(c.length);
  for (let i = 0; i < c.length; i++) { o[i] = Math.log10(1 + c[i]); if (o[i] > m) m = o[i]; }
  if (m > 0) for (let i = 0; i < o.length; i++) o[i] /= m; return o; }
/* |∇ log v| by central differences in dex per voxel at voxel (x, y, z) of an n³ cube, or -1 where it or a neighbour
   is empty or at the border (the shader's definition, on the voxel grid) */
export function gradAt(cube, n, vmin, vmax, x, y, z) {
  if (!cube || !Number.isInteger(n) || n < 3 || cube.length < n * n * n || !isFinNum(vmin) || !isFinNum(vmax)) return -1;
  if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) return -1;
  if (x < 1 || y < 1 || z < 1 || x >= n - 1 || y >= n - 1 || z >= n - 1) return -1;
  const i = (z * n + y) * n + x, nb = [i + 1, i - 1, i + n, i - n, i + n * n, i - n * n];
  if (!cube[i]) return -1; for (const j of nb) if (!cube[j]) return -1;
  const rawS = +vmax - +vmin, s = Number.isFinite(rawS) ? rawS / 254 / 2 : (+vmax / 508 - +vmin / 508);
  const gx = (cube[nb[0]] - cube[nb[1]]) * s, gy = (cube[nb[2]] - cube[nb[3]]) * s, gz = (cube[nb[4]] - cube[nb[5]]) * s;
  return Math.hypot(gx, gy, gz); }
/* 2D histogram (value × normalised gradient) for the 2D editor: counts[gb][vb] over win × [0, gmax], logc as above;
   p99 = the 99th percentile of |∇ log v| (a suggested gmax). stride subsamples along each axis. */
export function histogram2D(cube, n, vmin, vmax, win = [vmin, vmax], gmax = GMAX_DEFAULT, vbins = 128, gbins = 32, stride = 2) {
  const vbN = Math.min(2048, Math.max(1, Math.floor(isFinNum(vbins) ? +vbins : 128)));
  const gbN = Math.min(2048, Math.max(1, Math.floor(isFinNum(gbins) ? +gbins : 32)));
  const counts = new Float64Array(vbN * gbN);
  if (!cube || !cube.length || !Number.isInteger(n) || n < 3 || cube.length < n * n * n || !isFinNum(vmin) || !isFinNum(vmax)
    || !Array.isArray(win) || win.length < 2 || !isFinNum(win[0]) || !isFinNum(win[1])) {
    return {counts, logc: normLog(counts), vbins: vbN, gbins: gbN, p99: 0};
  }
  const v0 = +vmin, v1 = +vmax, w0 = +win[0], w1 = +win[1];
  const step = Math.max(1, Math.floor(isFinNum(stride) ? +stride : 2));
  const rawS = v1 - v0, s = Number.isFinite(rawS) ? rawS / 254 : (v1 / 254 - v0 / 254);
  const rawWs = w1 - w0, ws = Number.isFinite(rawWs) ? Math.max(rawWs, 1e-9) : Math.max(w1 * 0.5 - w0 * 0.5, 1e-9);
  const gm = Math.max(isFinNum(gmax) ? +gmax : GMAX_DEFAULT, 1e-9), gh = new Float64Array(1024);
  let ng = 0;
  for (let z = 1; z < n - 1; z += step) for (let y = 1; y < n - 1; y += step) for (let x = 1; x < n - 1; x += step) {
    const g = gradAt(cube, n, v0, v1, x, y, z); if (!(g >= 0) || !Number.isFinite(g)) continue;
    gh[Math.min(1023, Math.floor(g / 4 * 1024))]++; ng++;          /* percentile table over 0..4 dex/voxel */
    const t = (cube[(z * n + y) * n + x] - 1) / 254;
    const v = Number.isFinite(rawS) ? v0 + (cube[(z * n + y) * n + x] - 1) * s : v0 * (1 - t) + v1 * t;
    const xv = Number.isFinite(rawWs) ? (v - w0) / ws : (v * 0.5 - w0 * 0.5) / ws;
    if (!(xv >= 0 && xv <= 1)) continue;
    const vb = Math.min(vbN - 1, Math.floor(xv * vbN)), gb = Math.min(gbN - 1, Math.floor(Math.min(g / gm, 1) * gbN));
    counts[gb * vbN + vb]++; }
  let p99 = 0, acc = 0;
  if (ng > 0) for (let i = 0; i < 1024; i++) { acc += gh[i]; if (acc >= 0.99 * ng) { p99 = (i + 1) / 1024 * 4; break; } }
  return {counts, logc: normLog(counts), vbins: vbN, gbins: gbN, p99}; }

/* plain uniform values for the shader (the viewer copies them into raymarch.js's uniforms; see makeMaterial):
   ctx.wRef = log10 of the emissivity reference w_ref (default: defaultWRef, low in the weight field's volume window). */
export function tfUniforms(state, ctx = {}) {
  const s = state && typeof state === "object" ? state : {};
  const c = ctx && typeof ctx === "object" ? ctx : {};
  const rawWin = Array.isArray(s.win) && s.win.length >= 2 && isFinNum(s.win[0]) && isFinNum(s.win[1])
    ? [+s.win[0], +s.win[1]]
    : (isFinNum(c.vmin) && isFinNum(c.vmax) ? [+c.vmin, +c.vmax] : [0, 1]);
  const uTFWin = rawWin[0] <= rawWin[1] ? rawWin : [rawWin[1], rawWin[0]];
  return {uTFOn: 1, uTFWin, uTF2D: s.twoD ? 1 : 0, uShade: clamp01(isFinNum(s.shade) ? +s.shade : 0),
    uGradMax: isFinNum(s.gmax) && +s.gmax > 0 ? +s.gmax : GMAX_DEFAULT, uTFW: s.emis ? 1 : 0, uGamma: s.emis && isFinNum(s.gamma) ? Math.max(0, +s.gamma) : 0, uWRef: isFinNum(c.wRef) ? +c.wRef : 0}; }
/* default log10 w_ref of an emissivity field: a tenth of the way up its volume window (n_H: −3.92 for [−4.4, 0.4]), so
   the faint, volume-filling CGM (n_H ~ 1e−5 … 1e−3.5) has W ~ 0.1 … 3 and the dense clouds and the disk are brighter
   (the shader's soft knee keeps them from clipping). The middle of the window (n_H: −2.0) left the CGM 100x too dark. */
export const defaultWRef = f => {
  if (!f || !Array.isArray(f.vol_window) || f.vol_window.length < 2) return 0;
  const v0 = toFin(f.vol_window[0]), v1 = toFin(f.vol_window[1]);
  if (!Number.isFinite(v0) || !Number.isFinite(v1)) return 0;
  const span = v1 - v0;
  return Number.isFinite(span) ? v0 + 0.1 * span : 0.9 * v0 + 0.1 * v1;
};
