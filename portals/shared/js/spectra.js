// Spectra stage of the TNG50 explorer (Phase-3 design §6.2, §6.3): one canvas of panels (rows = selected ions in
// registry order, columns = instrument cases), the noiseless model shaded in the ion colour under the degraded data,
// the optional intrinsic overlay and the on-the-fly fit (model, component profiles, ticks), pan and zoom (drag,
// arrow keys, ctrl/cmd+wheel, + and -, Home), the hover readout, and one absolutely positioned hit box per panel.
// The page (app.js) owns the state; this module only reads it through `P` (the provider) and reports view changes.
import {casesFor, minus, nf, fitLoose, pixelRatio} from "./state.js?v=20261124c";

const STRIP_H = 48;                                     // #vaxis height (css)
const LBL_FONT = "600 11px", HDR = 20, PAD_L = 24, PAD_R = 6, AXIS_H = 30, GAP_X = 16, GAP_Y = 12, MIN_ROW = 66, MAX_ROW = 240;
const FIT_FLAG_HOLLOW = 2 | 128;                       // BOUND | BUDGET: hollow ticks (and unconstrained ones, state.js fitLoose)

/* P: {S, reg, data(ion, ci) -> {v, flux, model, dvp, line, vSys} | null, fit(ion, ci) -> result | null,
       quality(comp, ion, result, data) -> {limit, hollow} (app.js compQuality; absent: flags and fitLoose),
       caseRS(ion, ci) -> [R, sn], vmax() -> km/s, color(key) -> css colour, onView({vc, vhw}, why), onReadout(text)} */
export function createSpectra(els, P) {
  const {box, cv, hitboxes, axis, axisCv, more} = els || {};
  const ctx = cv && typeof cv.getContext === "function" ? cv.getContext("2d") : null;
  const actx = axisCv && typeof axisCv.getContext === "function" ? axisCv.getContext("2d") : null;
  const dispCache = new WeakMap();
  let G = null, hoverV = null, hoverP = null, raf = 0, lastMs = 0, nDraw = 0, disposed = false;
  const css = n => {
    if (typeof getComputedStyle !== "function" || typeof document === "undefined" || !document.documentElement) return "";
    return getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  };
  const escAttr = s => String(s ?? "").replace(/[&<>"']/g, ch => (
    ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch === '"' ? "&quot;" : "&#39;"
  ));
  const ionMeta = k => (P && P.reg && P.reg.ION && P.reg.ION[k]) || null;
  const ionLabel = k => { const m = ionMeta(k); return m && m.label != null ? String(m.label) : String(k); };
  const safeCaseRS = (ion, ci) => {
    const rs = P && typeof P.caseRS === "function" ? P.caseRS(ion, ci) : null;
    return Array.isArray(rs) && rs.length >= 2 ? rs : [0, 0];
  };
  const caseNum = x => Number.isFinite(x) ? nf.format(x) : "–";

  function geometry() {
    /* H: the stage height with the axis strip folded back in, so the rows do not change when the strip shows or hides */
    const S = P && P.S ? P.S : {ions: [], layout: "1", vc: 0, vhw: 400};
    const ions = Array.isArray(S.ions) ? S.ions : [];
    const W = Math.max(0, Number.isFinite(box?.clientWidth) ? box.clientWidth : 0);
    const baseH = Math.max(0, Number.isFinite(box?.clientHeight) ? box.clientHeight : 0);
    const stripH = axis && !axis.hidden && Number.isFinite(axis.offsetHeight) ? Math.max(0, axis.offsetHeight) : 0;
    const H = baseH + stripH, cs = casesFor(S.layout), narrow = W < 640;
    const ncol = Math.max(1, narrow && cs.length > 2 ? 2 : cs.length), sub = Math.max(1, Math.ceil(cs.length / ncol)), nI = ions.length;
    const nrows = nI * sub, gx = narrow ? 8 : GAP_X, gy = GAP_Y, blk = sub > 1 ? 10 : 0;
    const pw = Math.max(40, (W - PAD_L - PAD_R - gx * (ncol - 1)) / ncol), minH = narrow ? 64 : MIN_ROW;
    const maxH = narrow ? 170 : MAX_ROW;
    let ph = (H - 2 - AXIS_H - gy * (nrows - 1) - blk * Math.max(0, nI - 1)) / Math.max(1, nrows) - HDR;
    if (ph < minH && nrows > 1) {
      /* B_tune2 M3: the rows overflow. The visible height then holds a whole number of rows (an ion boundary if one is
         within reach), the last of them ending at the bottom of the stage, so no cut strip of a row shows above the
         pinned axis strip (which sits below the stage, not over it) */
      const fill = k => (H - STRIP_H - 6 - (k - 1) * gy - Math.floor((k - 1) / sub) * blk) / k - HDR;
      let k = 1; while (k + 1 < nrows && fill(k + 1) >= minH) k++;
      const kk = Math.floor(k / sub) * sub; if (kk >= 1 && kk < k && fill(kk) <= maxH) k = kk;
      ph = Math.min(maxH, Math.max(minH, fill(k)));
    } else ph = Math.min(maxH, Math.max(minH, Number.isFinite(ph) ? ph : minH));
    const panels = []; let y = 2;
    ions.forEach(ion => { for (let s = 0; s < sub; s++) { for (let c = 0; c < ncol; c++) { const ci = s * ncol + c; if (ci >= cs.length) continue;
      panels.push({ion, ci, col: c, first: c === 0, top: s === 0, x: PAD_L + c * (pw + gx), y: y + HDR, w: pw, h: ph, last: false}); } y += HDR + ph + gy; } y += blk; });
    const bottom = {}; for (const p of panels) if (!bottom[p.col] || p.y > bottom[p.col].y) bottom[p.col] = p;
    for (const p of Object.values(bottom)) p.last = true;
    return {W, H: Math.max(10, Math.round(y - gy - blk + AXIS_H)), panels, cs, ncol, narrow};
  }
  /* tick step: labels at least 40 px apart */
  function tickStep(pw, span) {
    if (!(pw > 0) || !Number.isFinite(pw) || !(span > 0) || !Number.isFinite(span)) return 10000;
    for (let e = -1; e < 6; e++) for (const m of [1, 2, 5]) { const st = m * 10 ** e; if (st * pw / span >= 40) return st; }
    return 10000;
  }

  let lastW = 0, lastH = 0, hbSig = "";
  function draw() {
    if (!ctx || !cv || !P || !P.S) return;
    const t0 = performance.now(), S = P.S;
    G = geometry(); const rawDpr = pixelRatio(), dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;
    if (G.W !== lastW || G.H !== lastH) { cv.style.width = G.W + "px"; cv.style.height = G.H + "px"; lastW = G.W; lastH = G.H; }
    const bw = Math.max(0, Math.round(G.W * dpr)), bh = Math.max(0, Math.round(G.H * dpr)); if (cv.width !== bw || cv.height !== bh) { cv.width = bw; cv.height = bh; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, G.W, G.H);
    const ink = css("--ink"), muted = css("--muted"), grid = css("--grid"), dataC = css("--data"), panelBg = css("--panel"), fitInk = css("--fit") || ink;
    const mono = css("--mono") || "ui-monospace,monospace", sans = css("--sans") || "system-ui", dark = css("--scheme") === "dark";
    const vc = Number.isFinite(S.vc) ? S.vc : 0, vhw = Number.isFinite(S.vhw) && S.vhw > 0 ? S.vhw : 10;
    const v0 = vc - vhw, v1 = vc + vhw, span = v1 - v0, ylo = -0.12, yhi = 1.24;
    if (!(span > 0) || !Number.isFinite(span)) return;
    const step = tickStep(G.panels[0] ? G.panels[0].w : 300, span);
    /* tune1 F6, F13, B_tune2 M1: the case label always keeps its R and S/N prefixes. It reads "R 15,000  S/N 20",
       "R 15k  S/N 20" or, where space is shortest, "R 15k S/N 20", and one format serves the whole grid. Each ion's first
       header also carries its catalogue log N; that note is the first thing dropped when the header is short (the hover
       readout always has it), before the number format shortens */
    const lab = new Map(); let gLvl = 0;
    for (const p of G.panels) { const [R, sn] = safeCaseRS(p.ion, p.ci); let tw = 0, nw = 0, note = "", t = "";
      if (p.first) { ctx.font = `${LBL_FONT} ${sans}`; t = ionLabel(p.ion); tw = ctx.measureText(t).width;
        note = p.top && typeof P.rowNote === "function" ? P.rowNote(p.ion) || "" : ""; ctx.font = `10.5px ${mono}`; nw = note ? ctx.measureText(note).width + 10 : 0; }
      ctx.font = `10.5px ${mono}`;
      const fits = (lvl, withNote) => p.x + p.w - ctx.measureText(caseText(R, sn, lvl)).width >= p.x + (p.first ? tw + 20 + (withNote ? nw : 0) : 0);
      if (note && !fits(1, true)) note = "";               // no room beside the box: the hover readout still carries it
      const lvl = fits(0, !!note) ? 0 : fits(1, !!note) ? 1 : 2; if (lvl > gLvl) gLvl = lvl; lab.set(p, {t, tw, note}); }
    for (const p of G.panels) {
      const [R, sn] = safeCaseRS(p.ion, p.ci), col = typeof P.color === "function" ? P.color(p.ion) : ink;
      const d = typeof P.data === "function" ? P.data(p.ion, p.ci) : null;
      const X = v => p.x + (v - v0) / span * p.w, Y = f => p.y + (yhi - f) / (yhi - ylo) * p.h;
      ctx.save(); ctx.beginPath(); ctx.rect(p.x, p.y, p.w, p.h); ctx.fillStyle = panelBg; ctx.fill(); ctx.clip();
      ctx.lineWidth = 1; ctx.strokeStyle = grid;
      if (step > 0 && Number.isFinite(step)) {
        for (let v = Math.ceil(v0 / step) * step; v <= v1; v += step) { const x = Math.round(X(v)) + .5; ctx.beginPath(); ctx.moveTo(x, p.y); ctx.lineTo(x, p.y + p.h); ctx.stroke(); }
      }
      ctx.beginPath(); ctx.moveTo(p.x, Math.round(Y(0)) + .5); ctx.lineTo(p.x + p.w, Math.round(Y(0)) + .5); ctx.stroke();
      ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(p.x, Math.round(Y(1)) + .5); ctx.lineTo(p.x + p.w, Math.round(Y(1)) + .5); ctx.stroke();
      if (v0 < 0 && v1 > 0) { ctx.setLineDash([2, 4]); ctx.globalAlpha = .7; ctx.beginPath(); ctx.moveTo(Math.round(X(0)) + .5, p.y); ctx.lineTo(Math.round(X(0)) + .5, p.y + p.h); ctx.stroke(); ctx.globalAlpha = 1; }
      ctx.setLineDash([]);
      p.fitR = undefined;
      const n = d && d.v && d.flux && d.model ? Math.min(d.v.length, d.flux.length, d.model.length) : 0;
      const dv = d && Number.isFinite(d.dvp) && d.dvp > 0 ? d.dvp : 0;
      const va = n > 0 && Number.isFinite(d.v[0]) ? d.v[0] : NaN;
      const hasData = n > 0 && dv > 0 && Number.isFinite(va);
      if (!hasData) { ctx.font = `11px ${sans}`; ctx.fillStyle = muted; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(typeof P.missingText === "function" ? P.missingText(p.ion) : "No data", p.x + p.w / 2, p.y + p.h / 2); ctx.textAlign = "left"; }
      else {
        const i0 = Math.max(0, Math.floor((v0 - va) / dv) - 1), i1 = Math.min(n - 1, Math.ceil((v1 - va) / dv) + 1);
        const dens = (span / dv) / Math.max(1, p.w);     // data pixels per screen px
        if (i1 > i0) {
          /* noiseless model, shaded between it and the continuum */
          const ks = Math.max(1, Math.floor(dens / 2));
          let firstX = NaN, lastX = NaN;
          ctx.beginPath();
          for (let i = i0; i <= i1; i += ks) {
            const vi = d.v[i], mi = d.model[i];
            if (!Number.isFinite(vi) || !Number.isFinite(mi)) continue;
            const x = X(vi), y = Y(mi);
            if (!Number.isFinite(firstX)) { firstX = x; ctx.moveTo(x, Y(1)); }
            ctx.lineTo(x, y); lastX = x;
          }
          if (Number.isFinite(d.v[i1]) && Number.isFinite(d.model[i1])) {
            const x = X(d.v[i1]), y = Y(d.model[i1]);
            if (!Number.isFinite(firstX)) { firstX = x; ctx.moveTo(x, Y(1)); }
            ctx.lineTo(x, y); lastX = x;
          }
          if (Number.isFinite(firstX)) {
            ctx.lineTo(lastX, Y(1)); ctx.closePath();
            ctx.globalAlpha = dark ? .24 : .22; ctx.fillStyle = col; ctx.fill(); ctx.globalAlpha = 1;
          }
          /* degraded data: step-drawn pixels, or a per-column min/max envelope when pixels are denser than the screen */
          ctx.strokeStyle = dataC; ctx.lineWidth = dens > 1.2 ? .75 : 1; ctx.globalAlpha = dens > 1.2 ? (S.fit ? .4 : .62) : (S.fit ? .6 : .95); ctx.beginPath();
          if (dens > 1.5) { let cx = null, mn = 0, mx = 0;
            for (let i = i0; i <= i1; i++) {
              const vi = d.v[i], fi = d.flux[i];
              if (!Number.isFinite(vi) || !Number.isFinite(fi)) continue;
              const x = Math.floor(X(vi)) + .5, y = Y(fi);
              if (x !== cx) { if (cx !== null) { ctx.lineTo(cx, mn); ctx.lineTo(cx, mx); } else ctx.moveTo(x, y); cx = x; mn = mx = y; } else { if (y < mn) mn = y; if (y > mx) mx = y; } }
            if (cx !== null) { ctx.lineTo(cx, mn); ctx.lineTo(cx, mx); } }
          else { const hw = dv / 2 * p.w / span; let started = false;
            for (let i = i0; i <= i1; i++) {
              const vi = d.v[i], fi = d.flux[i];
              if (!Number.isFinite(vi) || !Number.isFinite(fi)) continue;
              const x = X(vi), y = Y(fi);
              if (!started) { ctx.moveTo(x - hw, y); started = true; } else ctx.lineTo(x - hw, y);
              ctx.lineTo(x + hw, y); } }
          ctx.stroke(); ctx.globalAlpha = 1;
        }
        if (S.intr && d.line) {
          const L = d.line, ln = L.flux ? Math.min(Number.isFinite(L.n) ? L.n : L.flux.length, L.flux.length) : 0;
          if (ln > 0 && Number.isFinite(L.du) && L.du > 0 && Number.isFinite(L.u0) && Number.isFinite(d.vSys)) {
            const a = L.u0 + d.vSys, j0 = Math.max(0, Math.floor((v0 - a) / L.du) - 1), j1 = Math.min(ln - 1, Math.ceil((v1 - a) / L.du) + 1);
            const ks = Math.max(1, Math.floor((span / L.du) / Math.max(1, p.w) / 2)); ctx.strokeStyle = col; ctx.lineWidth = 1.2; ctx.globalAlpha = .9; ctx.setLineDash([4, 3]); ctx.beginPath();
            /* B_fix m2: dashed, so the intrinsic overlay cannot be mistaken for a fitted component profile (solid, same colour) */
            let started = false;
            for (let j = j0; j <= j1; j += ks) {
              const lf = L.flux[j]; if (!Number.isFinite(lf)) continue;
              const x = X(a + j * L.du), y = Y(lf);
              if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
            }
            ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
          }
        }
        if (S.fit && typeof P.fit === "function") { const r = P.fit(p.ion, p.ci); p.fitR = r;
          const full = !!(r && r.modelFull && r.modelFull.length === n), disp = full ? dispOf(r, d.v, n) : null;
          const mod = r ? (full ? disp.model : r.model) : null;
          if (mod && mod.length === n) {
            /* tune1 F4: the model and the component profiles are drawn only where they absorb (1 − F above EPS), so no bare
               line at F = 1 starts or stops in mid-panel. B_tune2 M2: the fitter also evaluates the components over the whole
               grid (modelFull, profilesFull), so a broad wing runs on past its fit window and tapers into the continuum;
               with only the in-window model a run grows by one sample at each end inside a window */
            const ks = Math.max(1, Math.floor(dens / 2));
            const wins = Array.isArray(r.windows) ? r.windows.filter(w => Array.isArray(w) && w.length >= 2 && Number.isFinite(w[0]) && Number.isFinite(w[1])) : [];
            const inWin = full ? () => true : x => wins.some(([lo, hi]) => x >= lo && x <= hi);
            const cut = eps => full ? .3 * eps : eps;
            const runs = (arr, eps) => { const out = []; let a = -1, e = cut(eps);
              for (let i = i0; i <= i1 + 1; i++) { const ai = i <= i1 ? arr[i] : NaN;
                const on = i <= i1 && Number.isFinite(ai) && 1 - ai > e;
                if (on && a < 0) a = i; else if (!on && a >= 0) { out.push([a > 0 && Number.isFinite(arr[a - 1]) && inWin(d.v[a - 1]) ? a - 1 : a, i < n && Number.isFinite(arr[i]) && inWin(d.v[i]) ? i : i - 1]); a = -1; } }
              return out; };
            /* shallow parts fade: full ink from a depression of 3 EPS, 60 % from 2 EPS, 30 % below, so a broad shallow wing or
               a window edge near the continuum tapers out instead of ending as a hard line */
            /* with the whole-grid model the run continues down to a depression of 0.3 EPS and the ink follows the square of
               the depression (full from 3 EPS, 11 % at EPS, 5 % at the end, in steps of 5 %), so the curve fades into the
               continuum rather than stopping at about 1 − EPS or running on as a visible flat line */
            const lvl = full ? (dep, eps) => Math.max(.05, Math.min(1, Math.ceil((dep / (3 * eps)) ** 2 * 20) / 20)) : (dep, eps) => dep >= 3 * eps ? 1 : dep >= 2 * eps ? .6 : .3;
            const stroke = (arr, eps, a0) => { if (!arr || arr.length !== n) return;
              for (const [a, b] of runs(arr, eps)) { let cur = -1;
                const idx = []; for (let i = a; i < b; i += ks) idx.push(i); idx.push(b);
                for (const i of idx) {
                  const vi = d.v[i], ai = arr[i]; if (!Number.isFinite(vi) || !Number.isFinite(ai)) continue;
                  const x = X(vi), y = Y(ai), l = lvl(1 - ai, eps);
                  if (l !== cur) { if (cur >= 0) { ctx.lineTo(x, y); ctx.stroke(); } ctx.globalAlpha = a0 * l; ctx.beginPath(); ctx.moveTo(x, y); cur = l; }
                  else ctx.lineTo(x, y); }
                if (cur >= 0) ctx.stroke(); } ctx.globalAlpha = 1; };
            /* EPS is a fifth of the per-pixel noise (0.6 to 3 %); with the in-window model only, a shallower depression is not drawn */
            const sg = typeof d.sigma === "number" && Number.isFinite(d.sigma) && d.sigma >= 0 ? d.sigma : 0, eps = Math.min(.03, Math.max(.006, .2 * sg));
            ctx.lineJoin = "round"; ctx.strokeStyle = col; ctx.lineWidth = 1;
            const profList = (full ? disp.profiles : r.profiles) || [];
            if (Array.isArray(profList)) for (const pr of profList) stroke(pr, eps, .5);
            ctx.strokeStyle = fitInk; ctx.lineWidth = 1.5; stroke(mod, eps, 1);
            for (const c of Array.isArray(r.comps) ? r.comps : []) { if (!c || !Number.isFinite(c.v)) continue;
              const x = X(c.v); if (x < p.x - 4 || x > p.x + p.w + 4) continue; const yt = Y(1.05);
              ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.beginPath();
              /* C2 (owner decision 2): a lower limit (saturated or degenerate) gets an upward arrow, the usual mark
                 of a lower limit, never the plain tick of a measurement */
              const q = (typeof P.quality === "function" ? P.quality(c, p.ion, r, d) : null) || {limit: false, hollow: !!(c.flag & FIT_FLAG_HOLLOW) || fitLoose(c)};
              if (q.limit) { ctx.moveTo(x, yt); ctx.lineTo(x, yt - 9); ctx.moveTo(x - 3, yt - 6); ctx.lineTo(x, yt - 9.5); ctx.lineTo(x + 3, yt - 6); ctx.stroke(); }
              else if (q.hollow) { ctx.arc(x, yt - 4, 2.8, 0, 7); ctx.stroke(); } else { ctx.moveTo(x, yt); ctx.lineTo(x, yt - 7); ctx.stroke(); } } } }
      }
      if (hoverV !== null && Number.isFinite(hoverV) && hoverV > v0 && hoverV < v1) { ctx.strokeStyle = muted; ctx.globalAlpha = .55; ctx.lineWidth = 1; ctx.beginPath(); const x = Math.round(X(hoverV)) + .5; ctx.moveTo(x, p.y); ctx.lineTo(x, p.y + p.h); ctx.stroke(); ctx.globalAlpha = 1; }
      ctx.restore();
      /* labels: the ion chip (first column), "R 15,000  S/N 20" at the right, y ticks, velocity ticks under the last row */
      ctx.textBaseline = "middle"; const hy = p.y - 10, L = lab.get(p);
      if (p.first) { ctx.font = `${LBL_FONT} ${sans}`; ctx.strokeStyle = col; ctx.lineWidth = 1.2; roundRect(p.x + .5, hy - 7.5, L.tw + 12, 15, 3); ctx.stroke();
        ctx.fillStyle = col; ctx.fillText(L.t, p.x + 6.5, hy + .5);
        if (L.note) { ctx.font = `10.5px ${mono}`; ctx.fillStyle = muted; ctx.fillText(L.note, p.x + L.tw + 22, hy + .5); } }
      ctx.font = `10.5px ${mono}`; ctx.fillStyle = muted; ctx.textAlign = "right";
      ctx.fillText(caseText(R, sn, gLvl), p.x + p.w, hy + .5); ctx.textAlign = "left";
      if (p.first) { ctx.font = `10px ${mono}`; ctx.fillStyle = muted; ctx.textAlign = "right"; ctx.fillText("1", p.x - 5, Y(1)); ctx.fillText("0", p.x - 5, Y(0));
        /* B_fix m4: the quantities are named on the axes: normalised flux (rotated, left of the 1 and 0 ticks) and the
           velocity relative to systemic */
        if (p.h >= 60) { ctx.save(); ctx.translate(p.x - 17, (Y(1) + Y(0)) / 2); ctx.rotate(-Math.PI / 2); ctx.textAlign = "center"; ctx.font = `9.5px ${sans}`; ctx.fillText("flux", 0, 0); ctx.restore(); }
        ctx.textAlign = "left"; }
      if (p.last) { ctx.font = `10.5px ${mono}`; ctx.fillStyle = muted; ctx.textAlign = "center"; ctx.textBaseline = "top";
        if (step > 0 && Number.isFinite(step)) {
          for (let v = Math.ceil(v0 / step) * step; v <= v1 + 1e-9; v += step) { const x = X(v); if (x < p.x + 10 || x > p.x + p.w - 10) continue; ctx.fillText(minus(Math.round(v)), x, p.y + p.h + 5); }
        }
        ctx.textAlign = "right"; ctx.fillText(axV(p.w), p.x + p.w, p.y + p.h + 18); ctx.textAlign = "left"; ctx.textBaseline = "middle"; }
    }
    const nextHbSig = G.panels.map(p => `${p.ion}:${p.ci}:${p.x}:${p.y}:${p.w}:${p.h}:${safeCaseRS(p.ion, p.ci).join("/")}`).join("|");
    if (hitboxes && nextHbSig !== hbSig) {
      hbSig = nextHbSig;
      hitboxes.innerHTML = G.panels.map(p => { const [R, sn] = safeCaseRS(p.ion, p.ci), snTxt = Number.isFinite(sn) ? sn : "–";
        return `<div class="panel" role="img" data-ion="${escAttr(p.ion)}" data-case="${escAttr(p.ci)}" data-testid="panel-${escAttr(p.ion)}-${escAttr(p.ci)}" aria-label="${escAttr(ionLabel(p.ion))}, R ${escAttr(caseNum(R))}, S/N ${escAttr(snTxt)}" style="left:${p.x}px;top:${p.y}px;width:${p.w}px;height:${p.h}px"></div>`; }).join("");
    }
    axisUpdate();
    lastMs = performance.now() - t0; nDraw++;
    if (typeof P.afterDraw === "function") P.afterDraw(G);
  }
  const kf = x => !Number.isFinite(x) ? "–" : x >= 1000 ? (x % 1000 ? (x / 1000).toFixed(1) : x / 1000) + "k" : String(x);
  const caseText = (R, sn, lvl) => {
    const s = Number.isFinite(sn) ? sn : "–";
    return lvl === 0 ? `R ${caseNum(R)}  S/N ${s}` : lvl === 1 ? `R ${kf(R)}  S/N ${s}` : `R ${kf(R)} S/N ${s}`;
  };
  const axV = w => w >= 360 ? "v (km/s from systemic)" : "km/s";
  /* B_fix m1: inside each fit window the drawn model and profiles are the fitted window model (what was minimised); the
     whole-grid copies (modelFull, profilesFull) are used only outside every window, where they carry the wings down to
     the continuum. Computed once per result. */
  function dispOf(r, v, nLen) {
    const n = Number.isFinite(nLen) ? nLen : (v ? v.length : 0);
    const cached = r && dispCache.get(r);
    if (cached && cached.n === n && cached.v === v) return cached.disp;
    const W = Array.isArray(r && r.windows) ? r.windows.filter(w => Array.isArray(w) && w.length >= 2 && Number.isFinite(w[0]) && Number.isFinite(w[1])) : [];
    const inW = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const vi = v[i];
      for (const [lo, hi] of W) if (vi >= lo && vi <= hi) { inW[i] = 1; break; }
    }
    const mix = (win, full) => {
      if (!full || full.length !== n) return win && win.length === n ? win : new Float32Array(n).fill(1);
      if (!win || win.length !== n) return full;
      const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = inW[i] ? win[i] : full[i]; return o;
    };
    const pf = Array.isArray(r && r.profilesFull) ? r.profilesFull : [], pw = Array.isArray(r && r.profiles) ? r.profiles : [];
    const disp = {model: mix(r && r.model, r && r.modelFull), profiles: pf.map((f, k) => mix(pw[k], f))};
    if (r && typeof r === "object") dispCache.set(r, {n, v, disp});
    return disp;
  }
  function roundRect(x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
  /* tune1 F3, B_tune2 M3: when the rows overflow #spectra (many lines, or a phone in 2x2) the km/s axis of the last row
     is off screen; a strip right under the stage then repeats the velocity ticks of every column, and its pill (inside
     the strip, right-aligned under the ticks) names the lines whose rows lie below (click to scroll). The strip hides
     once the real axis is scrolled into view. */
  let axisSig = "";
  function axisUpdate() {
    if (!axis || !G || !box || !P || !P.S) return;
    const S = P.S, ch = Number.isFinite(box.clientHeight) ? Math.max(0, box.clientHeight) : 0;
    const st = Number.isFinite(box.scrollTop) ? box.scrollTop : 0, below = G.H - (st + ch);
    const stripH = !axis.hidden && Number.isFinite(axis.offsetHeight) ? Math.max(0, axis.offsetHeight) : 0;
    /* overflow is judged against the stage height without the strip, or a shown strip would keep itself shown */
    const show = G.H > ch + stripH + 2 && below > AXIS_H - 6;
    if (!show) { if (!axis.hidden) { axis.hidden = true; axisSig = ""; } return; }
    const hidSet = new Set();
    for (const p of G.panels) if (p.y + p.h > st + ch + 2) hidSet.add(p.ion);
    const names = [];
    for (const k of hidSet) { const m = ionMeta(k); names.push((m && (m.ion || m.label)) || String(k)); }
    const vc = Number.isFinite(S.vc) ? S.vc : 0, vhw = Number.isFinite(S.vhw) && S.vhw > 0 ? S.vhw : 10;
    const sig = [G.W, vc, vhw, S.layout, names.join(","), css("--muted"), css("--scheme")].join("|");
    axis.hidden = false; if (sig === axisSig) return; axisSig = sig;
    if (more) { more.hidden = !names.length;
      if (more.lastChild) more.lastChild.textContent = names.length <= 3 ? `${names.join(", ")} below` : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more below`;
      more.setAttribute?.("aria-label", `Scroll to ${names.join(", ")}`); }
    if (!axisCv || !actx) return;
    const rawDpr = pixelRatio(), dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1, W = G.W, H = 18;
    axisCv.style.width = W + "px"; axisCv.style.height = H + "px";
    const aw = Math.max(0, Math.round(W * dpr)), ah = Math.max(0, Math.round(H * dpr));
    if (axisCv.width !== aw || axisCv.height !== ah) { axisCv.width = aw; axisCv.height = ah; }
    actx.setTransform(dpr, 0, 0, dpr, 0, 0); actx.clearRect(0, 0, W, H);
    const v0 = vc - vhw, span = 2 * vhw; if (!(span > 0) || !Number.isFinite(span)) return;
    const cols = new Map(); for (const p of G.panels) if (!cols.has(p.col)) cols.set(p.col, p);
    const step = tickStep(G.panels[0] ? G.panels[0].w : 300, span), mono = css("--mono") || "ui-monospace,monospace";
    actx.font = `10.5px ${mono}`; actx.fillStyle = css("--muted"); actx.textBaseline = "middle";
    for (const p of cols.values()) { const X = v => p.x + (v - v0) / span * p.w, lw = actx.measureText(axV(p.w)).width + 14; actx.textAlign = "center";
      if (step > 0 && Number.isFinite(step)) {
        for (let v = Math.ceil(v0 / step) * step; v <= v0 + span + 1e-9; v += step) { const x = X(v); if (x < p.x + 10 || x > p.x + p.w - lw) continue; actx.fillText(minus(Math.round(v)), x, H / 2); }
      }
      actx.textAlign = "right"; actx.fillText(axV(p.w), p.x + p.w, H / 2); }
  }
  const onScroll = () => axisUpdate();
  /* the pill scrolls so that the first row not fully shown becomes the top row */
  const onMoreClick = () => {
    if (!box) return;
    const st = Number.isFinite(box.scrollTop) ? box.scrollTop : 0, ch = Number.isFinite(box.clientHeight) ? Math.max(0, box.clientHeight) : 0, g = G || geometry();
    const nx = g.panels.filter(p => p.first && p.y + p.h > st + ch + 2).map(p => p.y - HDR - 2).sort((a, b) => a - b)[0];
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollTo?.({top: nx !== undefined && nx > st ? nx : st + Math.max(60, ch * .8), behavior: reduced ? "auto" : "smooth"});
  };
  box?.addEventListener?.("scroll", onScroll, {passive: true});
  if (more) more.addEventListener?.("click", onMoreClick);
  const schedule = () => {
    if (disposed || raf || typeof requestAnimationFrame !== "function") return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (disposed || !box) return;
      if (box.offsetParent !== null || (typeof box.getClientRects === "function" && box.getClientRects().length)) draw();
    });
  };

  /* ---- pan and zoom (§6.3) ---- */
  const emitReadout = val => { if (P && typeof P.onReadout === "function") P.onReadout(val); };
  const view = (vc, vhw, why) => { if (P && typeof P.onView === "function") P.onView({vc, vhw}, why); };
  function panelAt(x, y) {
    if (!G || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    return G.panels.find(p => x >= p.x && x <= p.x + p.w && y >= p.y - HDR && y <= p.y + p.h) || null;
  }
  const vAt = (p, x) => {
    const vc = Number.isFinite(P?.S?.vc) ? P.S.vc : 0, vhw = Number.isFinite(P?.S?.vhw) && P.S.vhw > 0 ? P.S.vhw : 10;
    const w = p && p.w > 0 ? p.w : 1;
    return vc - vhw + (x - (p ? p.x : 0)) / w * 2 * vhw;
  };
  /* B_fix R3: the state keeps vhw as an integer, so a small wheel or pinch step (|deltaY| of 1 to 5) would round away on
     every event; the wheel zoom keeps its own fractional half-window while the state still matches it */
  let wheelH = null;
  function zoom(f, at, frac) {
    if (!Number.isFinite(f) || !(f > 0) || !P || !P.S) return;
    const S = P.S, curH = Number.isFinite(S.vhw) && S.vhw > 0 ? S.vhw : 10, curC = Number.isFinite(S.vc) ? S.vc : 0;
    const base = frac && wheelH !== null && Number.isFinite(wheelH) && Math.round(wheelH) === curH ? wheelH : curH;
    const rawVm = typeof P.vmax === "function" ? P.vmax() : 1500;
    const vm = Math.max(10, Number.isFinite(rawVm) ? rawVm : 1500), nh = Math.min(vm, Math.max(10, base * f));
    wheelH = frac ? nh : null;
    let vc = curC; if (Number.isFinite(at)) vc = at - (at - curC) * nh / base;
    if (!Number.isFinite(vc)) vc = curC;
    view(vc, nh, "zoom");
  }
  let drag = null;
  const onPointerDown = e => {
    if (!e || e.button !== 0 || !P || !P.S) return;
    const p = panelAt(e.offsetX, e.offsetY); if (!p) return;
    if (Number.isFinite(e.clientX) && p.w > 0) {
      drag = {x: e.clientX, vc: Number.isFinite(P.S.vc) ? P.S.vc : 0, w: p.w, id: e.pointerId};
      try { cv?.setPointerCapture?.(e.pointerId); } catch { /* synthetic events */ }
      box?.classList?.add("dragging");
    }
  };
  const onPointerMove = e => {
    if (!e || !P || !P.S) return;
    if (drag && e.pointerId === drag.id && Number.isFinite(e.clientX) && drag.w > 0) {
      const vhw = Number.isFinite(P.S.vhw) && P.S.vhw > 0 ? P.S.vhw : 10;
      view(drag.vc - (e.clientX - drag.x) * 2 * vhw / drag.w, vhw, "drag");
    }
    const p = panelAt(e.offsetX, e.offsetY);
    if (p && Number.isFinite(e.offsetY) && e.offsetY >= p.y && typeof P.readout === "function") { hoverV = vAt(p, e.offsetX); hoverP = p; emitReadout(P.readout(p, hoverV)); schedule(); }
    else if (hoverV !== null) { hoverV = null; hoverP = null; emitReadout(null); schedule(); }
  };
  const endDrag = () => { if (drag) { drag = null; box?.classList?.remove("dragging"); if (P && typeof P.onView === "function") P.onView(null, "dragend"); } };
  const onPointerLeave = () => { if (hoverV !== null) { hoverV = null; hoverP = null; emitReadout(null); schedule(); } };
  const onWheel = e => {
    if (!e || !(e.ctrlKey || e.metaKey) || !Number.isFinite(e.deltaY)) return;
    e.preventDefault?.();
    const p = panelAt(e.offsetX, e.offsetY), dy = Math.max(-5000, Math.min(5000, e.deltaY));
    const curC = Number.isFinite(P?.S?.vc) ? P.S.vc : 0;
    zoom(Math.exp(dy * 0.004), p ? vAt(p, e.offsetX) : curC, true);
  };
  const onKeyDown = e => {
    if (!e || !P || !P.S) return;
    const k = e.key, S = P.S, vc = Number.isFinite(S.vc) ? S.vc : 0, vhw = Number.isFinite(S.vhw) && S.vhw > 0 ? S.vhw : 10;
    if (k === "ArrowLeft" || k === "ArrowRight") view(vc + (k === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? .5 : .1) * 2 * vhw, vhw, "key");
    else if (k === "+" || k === "=") zoom(1 / 1.25); else if (k === "-" || k === "_") zoom(1.25);
    else if (k === "Home") { if (typeof P.onView === "function") P.onView({reset: true}, "key"); } else return;
    e.preventDefault?.(); e.stopPropagation?.(); keyReadout();
  };
  /* B_fix F10: keyboard (and touch) users get the readout too: after a key pan or zoom it reads the window centre of the
     last hovered panel, or of the first panel in view; it clears when the stage loses focus */
  function keyReadout() {
    if (!G || !G.panels.length || !box || !P || !P.S || typeof P.readout !== "function") return;
    const st = Number.isFinite(box.scrollTop) ? box.scrollTop : 0, ch = Number.isFinite(box.clientHeight) ? Math.max(0, box.clientHeight) : 0;
    const p = hoverP && G.panels.includes(hoverP) ? hoverP : G.panels.find(q => q.y + q.h > st && q.y < st + ch) || G.panels[0];
    hoverP = p; hoverV = Number.isFinite(P.S.vc) ? P.S.vc : 0; emitReadout(P.readout(p, hoverV)); schedule();
  }
  const onBlur = () => {
    let hovered = false; try { hovered = !!(box && typeof box.matches === "function" && box.matches(":hover")); } catch { hovered = false; }
    if (hoverV !== null && !hovered) { hoverV = null; hoverP = null; emitReadout(null); schedule(); }
  };
  const onTouchDown = e => {
    if (!e || e.pointerType !== "touch" || typeof P?.readout !== "function") return;
    const p = panelAt(e.offsetX, e.offsetY);
    if (p && Number.isFinite(e.offsetY) && e.offsetY >= p.y) { hoverV = vAt(p, e.offsetX); hoverP = p; emitReadout(P.readout(p, hoverV)); schedule(); }
  };
  cv?.addEventListener?.("pointerdown", onPointerDown);
  cv?.addEventListener?.("pointermove", onPointerMove);
  cv?.addEventListener?.("pointerup", endDrag);
  cv?.addEventListener?.("pointercancel", endDrag);
  cv?.addEventListener?.("pointerleave", onPointerLeave);
  cv?.addEventListener?.("wheel", onWheel, {passive: false});
  box?.addEventListener?.("keydown", onKeyDown);
  box?.addEventListener?.("blur", onBlur);
  cv?.addEventListener?.("pointerdown", onTouchDown);
  const ro = typeof ResizeObserver === "function" && box ? new ResizeObserver(() => schedule()) : null;
  ro?.observe(box);

  return {draw, schedule, geometry: () => G || geometry(), get lastMs() { return lastMs; }, get nDraw() { return nDraw; },
    dispose() {
      if (disposed) return; disposed = true;
      ro?.disconnect(); if (raf) { if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf); raf = 0; }
      box?.removeEventListener?.("scroll", onScroll);
      more?.removeEventListener?.("click", onMoreClick);
      cv?.removeEventListener?.("pointerdown", onPointerDown);
      cv?.removeEventListener?.("pointermove", onPointerMove);
      cv?.removeEventListener?.("pointerup", endDrag);
      cv?.removeEventListener?.("pointercancel", endDrag);
      cv?.removeEventListener?.("pointerleave", onPointerLeave);
      cv?.removeEventListener?.("wheel", onWheel);
      box?.removeEventListener?.("keydown", onKeyDown);
      box?.removeEventListener?.("blur", onBlur);
      cv?.removeEventListener?.("pointerdown", onTouchDown);
      drag = null;
    },
    refreshReadout() { if (hoverP && hoverV !== null && typeof P?.readout === "function") emitReadout(P.readout(hoverP, hoverV)); },
    panels() { const g = G || geometry();
      const r = cv && typeof cv.getBoundingClientRect === "function" ? cv.getBoundingClientRect() : {left: 0, top: 0};
      const b = box && typeof box.getBoundingClientRect === "function" ? box.getBoundingClientRect() : {top: 0, bottom: 0};
      return g.panels.map(p => ({p, rect: {x: Math.round(r.left + p.x), y: Math.round(r.top + p.y), w: Math.round(p.w), h: Math.round(p.h)}, visible: r.top + p.y + p.h > b.top && r.top + p.y < b.bottom})); }};
}
